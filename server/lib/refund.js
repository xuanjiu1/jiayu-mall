/**
 * 售后（退款）领域逻辑 —— 支持部分退款
 *
 * 金额规则：
 *   行金额       = 单价 × 数量
 *   行优惠       = 整单优惠 × (行金额 / 商品总额)，四舍五入到分
 *   行实付       = 行金额 - 行优惠
 *   本次退款金额 = Σ(行实付 × 本次退款数量 / 该行数量)
 *   若本次退完全部剩余商品 → 退款金额 = 订单实付 - 已退金额（把运费与尾差一并退掉）
 *
 * 状态规则：
 *   申请 → 订单 refunding；同意后
 *     · 退完全部 → refunded（返还优惠券）
 *     · 只退部分 → 恢复原状态，累计 refunded_amount
 *
 * 事务约定：approve / close 内部开事务，事务内的每一次 SQL 都用 tx，
 * 包括 restoreOrderItems 和 coupon.release —— 漏传一层就会在事务外执行。
 */
const crypto = require('crypto');
const { withTransaction, ex } = require('./tx');
const repo = require('../repo/refund');
const repoOrder = require('../repo/order');
const { restoreOrderItems, orderView } = require('./orders');
const coupon = require('./coupon');
const { AppError, round } = require('./http');
const { REFUND_TYPES, REFUND_STATUS, REFUND_WINDOW_DAYS, STATUS_TEXT } = require('./constants');

const REFUNDABLE = ['paid', 'shipped', 'done'];

function newNo() {
  return 'RF' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + crypto.randomInt(100000, 999999);
}

function view(row) {
  if (!row) return null;
  return {
    id: row.id,
    refundNo: row.refund_no,
    orderId: row.order_id,
    type: row.type,
    typeText: REFUND_TYPES[row.type] || row.type,
    reason: row.reason,
    description: row.description,
    amount: round(row.amount),
    status: row.status,
    statusText: REFUND_STATUS[row.status] || row.status,
    adminRemark: row.admin_remark,
    createdAt: row.created_at,
    handledAt: row.handled_at
  };
}

/** 订单里还能退的明细 */
async function refundableItems(tx, orderId) {
  const rows = await repoOrder.listItems(tx, orderId);
  return rows.map(it => ({
    id: it.id,
    productId: it.product_id,
    skuId: it.sku_id,
    title: it.title,
    image: it.image,
    price: it.price,
    spec: it.spec,
    qty: it.qty,
    refundedQty: it.refunded_qty || 0,
    remainQty: Math.max(0, it.qty - (it.refunded_qty || 0))
  }));
}

/**
 * 纯计算：给订单与已选商品，算出本次退款金额与分摊明细（不访问数据库，便于单测）
 * @param order   需含 goods_amount / discount / pay_amount / refunded_amount / freight
 * @param items   refundableItems() 的形式：[{ id, price, qty, refundedQty, remainQty, ... }]
 * @param selections [{ orderItemId, qty }]
 */
function allocateRefund(order, items, selections) {
  const byId = new Map(items.map(i => [i.id, i]));
  const picked = [];

  for (const sel of selections) {
    const item = byId.get(Number(sel.orderItemId));
    if (!item) throw new AppError('退款商品不属于该订单');
    const qty = Math.max(1, Math.min(item.remainQty, Number(sel.qty) || 0));
    if (item.remainQty <= 0) throw new AppError(`「${item.title}」已全部退款`);
    picked.push({ item, qty });
  }
  if (!picked.length) throw new AppError('请选择要退款的商品');

  const goods = order.goods_amount || 0;
  const discount = order.discount || 0;

  const lines = picked.map(({ item, qty }) => {
    const lineTotal = round(item.price * item.qty);
    const lineDiscount = goods > 0 ? round(discount * lineTotal / goods) : 0;
    const lineNet = round(Math.max(0, lineTotal - lineDiscount));
    const amount = round(lineNet * qty / item.qty);
    return {
      orderItemId: item.id, productId: item.productId, skuId: item.skuId,
      title: item.title, qty, totalQty: item.qty, amount,
      lineNet, lineDiscount
    };
  });

  // 退完之后是否已无剩余商品
  const allQty = items.reduce((n, i) => n + i.qty, 0);
  const refundedQtyAfter = items.reduce(
    (n, i) => n + (i.qty - i.remainQty) + (picked.find(p => p.item.id === i.id)?.qty || 0), 0
  );
  const fully = refundedQtyAfter >= allQty;

  let amount = round(lines.reduce((s, l) => s + l.amount, 0));
  if (fully) {
    // 全额退款：以订单实付为准，含运费与四舍五入尾差
    amount = round(Math.max(0, order.pay_amount - (order.refunded_amount || 0)));
  }
  amount = round(Math.min(amount, Math.max(0, order.pay_amount - (order.refunded_amount || 0))));

  return { lines, amount, fully, goods, discount, freight: order.freight };
}

/** 计算某次退款的金额与明细（查库取可退明细后交给纯函数） */
async function computeRefund(tx, order, selections) {
  return allocateRefund(order, await refundableItems(tx, order.id), selections);
}

/** 退款预览（用户端选择商品时实时算金额） */
async function preview({ userId, orderId, items }) {
  const order = await repoOrder.findByIdAndUser(ex, orderId, userId);
  if (!order) throw new AppError('订单不存在', 404);
  if (!REFUNDABLE.includes(order.status)) {
    throw new AppError(`当前状态（${STATUS_TEXT[order.status] || order.status}）不可申请退款`);
  }

  const selections = Array.isArray(items) && items.length
    ? items
    : (await refundableItems(ex, order.id)).filter(i => i.remainQty > 0)
        .map(i => ({ orderItemId: i.id, qty: i.remainQty }));

  const result = allocateRefund(order, await refundableItems(ex, order.id), selections);
  return { ...result, totalRefunded: order.refunded_amount || 0, payAmount: order.pay_amount };
}

/** 用户申请售后 */
async function create({ userId, orderId, type, reason, description = '', items }) {
  const order = await repoOrder.findByIdAndUser(ex, orderId, userId);
  if (!order) throw new AppError('订单不存在', 404);
  if (!REFUND_TYPES[type]) throw new AppError('请选择售后类型');
  if (!REFUNDABLE.includes(order.status)) {
    throw new AppError(`当前状态（${STATUS_TEXT[order.status] || order.status}）不可申请退款`);
  }
  if (order.status === 'done' && order.finished_at) {
    const days = (Date.now() - new Date(order.finished_at).getTime()) / 864e5;
    if (days > REFUND_WINDOW_DAYS) throw new AppError(`已超过 ${REFUND_WINDOW_DAYS} 天售后期限`);
  }

  if (await repo.findOngoingByOrder(ex, order.id)) throw new AppError('该订单已有进行中的售后申请');
  if ((order.refunded_amount || 0) >= order.pay_amount - 0.01) throw new AppError('该订单已全部退款');

  const selections = Array.isArray(items) && items.length
    ? items
    : (await refundableItems(ex, order.id)).filter(i => i.remainQty > 0)
        .map(i => ({ orderItemId: i.id, qty: i.remainQty }));

  return withTransaction(async tx => {
    const calc = await computeRefund(tx, order, selections);
    const now = new Date().toISOString();

    const refundId = await repo.insertRefund(tx, {
      refundNo: newNo(), orderId: order.id, userId, type,
      reason: String(reason).slice(0, 40),
      description: String(description).slice(0, 300),
      amount: calc.amount, createdAt: now
    });

    for (const l of calc.lines) {
      await repo.insertRefundItem(tx, {
        refundId, orderItemId: l.orderItemId, productId: l.productId,
        skuId: l.skuId, title: l.title, qty: l.qty, amount: l.amount
      });
    }

    await repoOrder.setRefunding(tx, order.id, order.status);

    return {
      refundId, amount: calc.amount, full: calc.fully,
      status: 'pending', statusText: REFUND_STATUS.pending
    };
  });
}

/** 后台同意退款：按明细回滚库存，累计已退金额，决定订单最终状态 */
async function approve(refundId, adminRemark = '') {
  const refund = await repo.findById(ex, refundId);
  if (!refund) throw new AppError('售后单不存在', 404);
  if (refund.status !== 'pending') throw new AppError('该售后单已处理');

  const order = await repoOrder.findById(ex, refund.order_id);
  if (!order) throw new AppError('订单不存在', 404);

  const ritems = await repo.listRefundItems(ex, refund.id);

  return withTransaction(async tx => {
    const lines = ritems.length
      ? ritems
      : (await repoOrder.listItems(tx, order.id)).map(it => ({ order_item_id: it.id, qty: it.qty }));  // 兼容无明细的历史售后单

    // 1. 按明细回滚库存与销量（必须传 tx，否则语句跑到事务外）
    const restoreList = [];
    for (const l of lines) {
      const oi = await repoOrder.findItemById(tx, l.order_item_id);
      restoreList.push({ ...oi, qty: l.qty });
    }
    await restoreOrderItems(tx, restoreList);

    // 2. 累计每行已退数量
    for (const l of lines) {
      await repoOrder.addRefundedQty(tx, l.order_item_id, l.qty);
    }

    // 3. 累计订单已退金额，判断是否退完
    const totalRefunded = round((order.refunded_amount || 0) + refund.amount);
    const fully = totalRefunded >= order.pay_amount - 0.01;
    const nextStatus = fully ? 'refunded' : (order.status_before_refund || 'paid');
    const now = new Date().toISOString();

    await repoOrder.setRefunded(tx, order.id, {
      refundedAmount: totalRefunded,
      status: nextStatus,
      refundedAt: fully ? now : null
    });

    // 4. 只有全部退回才返还优惠券（部分退款券视为已使用）
    if (fully) await coupon.release(tx, order.id);

    await repo.setStatus(tx, refund.id, 'approved', now, adminRemark);

    return {
      status: 'approved', statusText: REFUND_STATUS.approved,
      amount: round(refund.amount), fully, orderStatus: nextStatus
    };
  });
}

/** 拒绝 / 撤销：订单恢复原状态（库存未动，无需回滚） */
async function close(refundId, status, remark, userId = null) {
  const refund = await repo.findById(ex, refundId);
  if (!refund) throw new AppError('售后单不存在', 404);
  if (userId && refund.user_id !== userId) throw new AppError('无权操作该售后单', 403);
  if (refund.status !== 'pending') throw new AppError('该售后单已处理');

  const order = await repoOrder.findById(ex, refund.order_id);
  const back = order?.status_before_refund || 'paid';
  const now = new Date().toISOString();

  return withTransaction(async tx => {
    await repoOrder.restoreStatus(tx, refund.order_id, back);
    await repo.setStatus(tx, refund.id, status, now, remark);
    return { status, statusText: REFUND_STATUS[status] || status };
  });
}

async function ongoingForOrder(orderId) {
  return view(await repo.findOngoingByOrder(ex, orderId));
}

/** 订单 + 最近一笔售后 + 可退明细 */
async function withRefund(order) {
  const row = await repo.findLatestByOrder(ex, order.id);
  const base = await orderView(order);
  const items = base.items.map(it => ({
    ...it,
    refunded_qty: it.refunded_qty || 0,
    remain_qty: Math.max(0, it.qty - (it.refunded_qty || 0))
  }));
  return {
    ...base,
    items,
    refund: row ? view(row) : null,
    refundableAmount: round(Math.max(0, order.pay_amount - (order.refunded_amount || 0)))
  };
}

module.exports = {
  create, approve, close, preview, view, ongoingForOrder, withRefund,
  refundableItems, computeRefund, allocateRefund, REFUNDABLE
};
