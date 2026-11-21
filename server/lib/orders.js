/**
 * 订单领域逻辑（SKU 维度 + 优惠券）
 *  1. 扣减 SKU 库存用条件更新（stock >= qty），并发下不会超卖；
 *  2. 商品总库存 = SKU 库存之和，下单后即时同步；
 *  3. 秒杀名额独立原子扣减，售完自动回落到 SKU 原价；
 *  4. clientToken 幂等，重复提交返回同一笔订单；
 *  5. 取消 / 超时统一回滚库存、秒杀名额与优惠券。
 *
 * 事务约定（换 MySQL 的关键）：
 *   事务内的每一步都必须把 tx 往下传，用 tx 而不是全局 db 执行 SQL。
 *   漏传一层，那条语句就会跑到事务外 —— 库存扣了但订单没写，且本地测试常常发现不了。
 */
const crypto = require('crypto');
const { withTransaction, ex } = require('./tx');
const repoProduct = require('../repo/product');
const repoOrder = require('../repo/order');
const repoCart = require('../repo/cart');
const repoUser = require('../repo/user');
const { AppError, round, priceOrder } = require('./http');
const { STATUS_TEXT, ORDER_TTL_MIN, MAX_ITEM_QTY } = require('./constants');
const coupon = require('./coupon');

/**
 * 订单号：XG + 年月日 + 9 位随机
 *
 * 早期是 6 位随机（90 万种），单看「不会重复」，但同一天内下单量上千时
 * 按生日悖论碰撞概率已经很高 —— 压测 1030 单就撞了 2 次，表现为 500。
 * 9 位随机（9 亿种）把概率压到可忽略，另外还有唯一索引兜底 + 重试。
 */
function newOrderNo() {
  return 'XG' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + crypto.randomInt(100000000, 999999999);
}

/**
 * 可重试的数据库错误
 *
 * InnoDB 检测到死锁时会主动回滚其中一个事务（ER_LOCK_DEADLOCK），
 * 这不是 bug，是并发控制的正常结果 —— 应用侧的正确动作是重试。
 * 锁等待超时同理。其余错误（语法、约束、连接断开）重试没有意义，必须原样抛出。
 */
const RETRYABLE_DB = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

/**
 * 事务重试：订单号冲突 / 死锁 / 锁等待超时
 *
 * 两者都是「重来一次就会成功」的情况：
 *   - 订单号撞唯一索引：换一个随机数
 *   - 死锁被 InnoDB 回滚：重跑整个事务
 * 退避 25ms×n 是必要的 —— 多个事务同时失败、同时立刻重试，会再次撞在一起。
 */
async function withTxRetry(fn, maxAttempts = 3) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const code = err?.code;
      const dupOrderNo = code === 'ER_DUP_ENTRY' && /uk_orders_no/.test(String(err.message));
      if ((!dupOrderNo && !RETRYABLE_DB.has(code)) || attempt >= maxAttempts) throw err;

      console.warn(`[order] ${code}${dupOrderNo ? '（订单号冲突）' : '（死锁/锁等待）'}，第 ${attempt} 次重试`);
      await new Promise(r => setTimeout(r, 25 * attempt));
    }
  }
}

/** 旧名字保留：语义上是「订单号冲突重试」，现在扩展成了通用事务重试 */
const withOrderNoRetry = withTxRetry;

function safeJson(text, fallback) {
  try { return JSON.parse(text) ?? fallback; } catch { return fallback; }
}

/** 订单展示结构。仓储是异步的，所以这里也是 async */
async function orderView(row) {
  if (!row) return null;
  return {
    ...row,
    address: safeJson(row.address_json, {}),
    statusText: STATUS_TEXT[row.status] || row.status,
    items: await repoOrder.listItems(ex, row.id),
    canReview: row.status === 'done'
  };
}

/**
 * 解析下单条目（校验商品与 SKU，不扣库存）
 * @param tx 执行器：结算预览传 ex，下单传事务连接
 */
async function resolveItems(tx, items) {
  if (!Array.isArray(items) || items.length === 0) throw new AppError('请选择要购买的商品');
  if (items.length > 50) throw new AppError('单次下单商品种类过多');

  const prepared = [];
  for (const raw of items) {
    const productId = Number(raw.productId);
    const qty = Math.max(1, Math.min(MAX_ITEM_QTY, Number(raw.qty) || 1));

    const p = await repoProduct.findActiveById(tx, productId);
    if (!p) throw new AppError('商品已下架，请刷新后重试');

    const sku = raw.skuId
      ? await repoProduct.findSkuById(tx, Number(raw.skuId))
      : await repoProduct.findSkuBySpec(tx, productId, raw.spec);
    if (!sku || sku.product_id !== p.id) throw new AppError(`「${p.title}」请选择有效的规格`);

    const seckillLeft = Math.max(0, (p.seckill_stock || 0) - (p.seckill_sold || 0));
    const useSeckill = !!p.seckill_price && seckillLeft > 0;

    prepared.push({
      product: p, sku, qty,
      price: useSeckill ? p.seckill_price : sku.price,
      useSeckill,
      image: safeJson(p.images, [])[0] || ''
    });
  }
  return prepared;
}

/** 结算预览：金额明细 + 可用券列表（不落单、不扣库存） */
async function previewOrder({ userId, items, userCouponId }) {
  const prepared = await resolveItems(ex, items);
  const coupons = await coupon.listForBasket(ex, userId, prepared);
  const picked = userCouponId ? coupons.find(c => c.userCouponId === Number(userCouponId)) : null;
  const couponOff = picked && picked.usable ? picked.discount : 0;

  const goodsAmount = prepared.reduce((s, i) => s + i.price * i.qty, 0);
  const sum = priceOrder(goodsAmount, couponOff);

  return {
    ...sum,
    coupons,
    selectedCouponId: couponOff > 0 ? picked.userCouponId : null,
    couponTitle: couponOff > 0 ? picked.title : ''
  };
}

/**
 * 创建订单
 * @param items [{ productId, skuId?, spec?, qty }]
 */
async function createOrder({ userId, items, addressId, remark = '', fromCart = false, clientToken = '', userCouponId = null }) {
  const address = await repoUser.findAddress(ex, addressId, userId);
  if (!address) throw new AppError('请选择收货地址');

  // 幂等：挡在事务外，重复提交直接返回原单
  const token = String(clientToken || '').slice(0, 64);
  if (token) {
    const exist = await repoOrder.findByClientToken(ex, userId, token);
    if (exist) {
      return {
        orderId: exist.id, orderNo: exist.order_no, payAmount: exist.pay_amount,
        expireAt: exist.expire_at, duplicated: true
      };
    }
  }

  const prepared = await resolveItems(ex, items);
  const goodsAmount = prepared.reduce((s, i) => s + i.price * i.qty, 0);
  const used = await coupon.consume(ex, userId, userCouponId, prepared);
  const { goods, discount, freight, pay, couponDiscount } = priceOrder(goodsAmount, used.discount);

  const now = new Date();
  const expireAt = new Date(now.getTime() + ORDER_TTL_MIN * 60000).toISOString();

  return withTxRetry(() => withTransaction(async tx => {
    // 1. 原子扣库存：changes=0 说明被人抢先买走，抛错整体回滚
    for (const i of prepared) {
      const changed = await repoProduct.deductSkuStock(tx, i.sku.id, i.qty);
      if (changed === 0) throw new AppError(`「${i.product.title} · ${i.sku.spec}」库存不足`);

      if (i.useSeckill) {
        const got = await repoProduct.deductSeckillQuota(tx, i.product.id, i.qty);
        if (got === 0) throw new AppError(`「${i.product.title}」秒杀名额已抢完`);
      }
    }

    // 2. 写订单
    const orderId = await repoOrder.insert(tx, {
      orderNo: newOrderNo(), userId, goods, freight, discount, pay,
      addressJson: JSON.stringify(address),
      remark: String(remark || '').slice(0, 200),
      clientToken: token, expireAt, createdAt: now.toISOString(),
      userCouponId: used.userCouponId, couponDiscount
    });

    // 3. 写明细、累加销量、同步总库存、清购物车
    for (const i of prepared) {
      await repoOrder.insertItem(tx, {
        orderId, productId: i.product.id, skuId: i.sku.id,
        title: i.product.title, image: i.image, price: i.price,
        qty: i.qty, spec: i.sku.spec, isSeckill: i.useSeckill,
        // 商家归属在「下单那一刻」快照下来：商品以后换商家，历史订单不该跟着变
        merchantId: i.product.merchant_id
      });
      await repoProduct.addSales(tx, i.product.id, i.qty);
      // 增量扣总库存：syncStock 的 SUM 子查询会引入额外共享锁，多 SKU 并发下会死锁
      await repoProduct.addProductStock(tx, i.product.id, -i.qty);
      if (fromCart) await repoCart.removeByProductSpec(tx, userId, i.product.id, i.sku.spec);
    }

    // 4. 锁定优惠券（同样必须用 tx）
    await coupon.markUsed(tx, used.userCouponId, orderId);

    return {
      orderId,
      orderNo: await repoOrder.getOrderNo(tx, orderId),
      payAmount: pay,
      expireAt,
      couponDiscount,
      couponTitle: used.title
    };
  }));
}

/** 按明细回滚库存（部分退款也复用），items 需含 qty/sku_id/product_id/is_seckill */
async function restoreOrderItems(tx, items) {
  const touched = new Set();

  for (const it of items) {
    if (it.sku_id) await repoProduct.addSkuStock(tx, it.sku_id, it.qty);
    else await repoProduct.addProductStock(tx, it.product_id, it.qty);

    await repoProduct.subtractSales(tx, it.product_id, it.qty);
    if (it.is_seckill) await repoProduct.releaseSeckillQuota(tx, it.product_id, it.qty);
    touched.add(it.product_id);
  }
  for (const id of touched) await repoProduct.syncStock(tx, id);
}

/** 回滚整单（取消订单 / 超时关单） */
async function restoreStock(tx, orderId) {
  await restoreOrderItems(tx, await repoOrder.listItems(tx, orderId));
}

async function cancelOrder(orderId, reason = '用户取消') {
  const o = await repoOrder.findById(ex, orderId);
  if (!o) throw new AppError('订单不存在', 404);
  if (o.status !== 'pending') throw new AppError(`当前状态（${STATUS_TEXT[o.status] || o.status}）无法取消`);

  return withTransaction(async tx => {
    await restoreStock(tx, orderId);
    await coupon.release(tx, orderId);
    await repoOrder.setCancelled(tx, orderId, reason);
  });
}

/** 超时未支付自动取消（服务启动时 + 每分钟） */
async function expirePendingOrders() {
  const rows = await repoOrder.listExpiredPending(ex, new Date().toISOString());
  let n = 0;
  for (const r of rows) {
    try {
      await cancelOrder(r.id, '超时未支付，系统自动取消');
      n++;
    } catch { /* 并发下可能已被处理 */ }
  }
  if (n) console.log(`[order] 自动取消超时订单 ${n} 笔`);
  return n;
}

module.exports = {
  createOrder, previewOrder, cancelOrder, expirePendingOrders,
  orderView, restoreStock, restoreOrderItems, safeJson, resolveItems,
  newOrderNo, withTxRetry, withOrderNoRetry
};
