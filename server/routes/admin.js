/** 后台管理：数据看板 / 商品管理 / 订单发货 / 售后 / 优惠券 */
const express = require('express');
const { ex, withTransaction } = require('../lib/tx');
const { requireAdmin } = require('../lib/auth');
const { ok, bad, wrap, round, cut, escapeLike } = require('../lib/http');
const { invalidate } = require('../lib/cache');
const { orderView } = require('../lib/orders');
const { approve, close, view: refundView } = require('../lib/refund');
const { CARRIERS, createShipment, advance, trail } = require('../lib/logistics');
const { view: couponView } = require('../lib/coupon');
const { refreshProduct } = require('../lib/search');
const { STATUS_TEXT } = require('../lib/constants');
const repo = require('../repo/admin');
const repoRefund = require('../repo/refund');
const repoProduct = require('../repo/product');
const repoOrder = require('../repo/order');
const repoCoupon = require('../repo/coupon');
const repoMerchant = require('../repo/merchant');
const { STATUS_TEXT: MERCHANT_STATUS_TEXT } = require('../lib/merchant');

const router = express.Router();
router.use(requireAdmin);

/* -------------------------------- 数据看板 -------------------------------- */

router.get('/stats', wrap(async (req, res) => {
  const [kpi, trend, topProducts, categoryShare] = await Promise.all([
    repo.kpi(ex),
    repo.dailyTrend(ex, 7),
    repo.topProducts(ex, 5),
    repo.categoryShare(ex)
  ]);

  ok(res, {
    kpi: {
      ...kpi,
      todaySales: round(kpi.today.s),
      todayOrders: Number(kpi.today.c),
      totalGmv: round(kpi.total.s),
      paidOrders: Number(kpi.total.c)
    },
    trend: trend.map(t => ({ ...t, amount: round(t.amount) })),
    topProducts: topProducts.map(r => ({ ...r, revenue: round(r.revenue) })),
    categoryShare: categoryShare.map(r => ({ ...r, amount: round(r.amount) }))
  });
}));

/* -------------------------------- 商品管理 -------------------------------- */

router.get('/products', wrap(async (req, res) => {
  const { q = '', status = 'all', page = 1, size = 10, merchantId } = req.query;
  const p = Math.max(1, Number(page) || 1);
  const s = Math.min(50, Math.max(1, Number(size) || 10));

  const { total, list } = await repo.listProducts(ex, {
    status,
    keyword: q ? escapeLike(cut(q, 30)) : '',
    merchantId: merchantId ? Number(merchantId) : null,
    limit: s,
    offset: (p - 1) * s
  });

  ok(res, {
    list: list.map(r => ({
      ...r,
      image: JSON.parse(r.images || '[]')[0],
      merchantName: r.merchant_name || r.shop
    })),
    total, page: p, pages: Math.ceil(total / s) || 1
  });
}));

/* -------------------------------- 商家管理 -------------------------------- */

/**
 * 平台侧对商家的管理：审核入驻、停用/恢复。
 * 三端分离后，商家数据归商家自己管，平台只保留「准入」和「处置」两件事。
 */
router.get('/merchants', wrap(async (req, res) => {
  const { status = 'all', q = '', page = 1, size = 10 } = req.query;
  const p = Math.max(1, Number(page) || 1);
  const s = Math.min(50, Math.max(1, Number(size) || 10));
  const keyword = q ? cut(q, 30) : '';

  const [total, rows, counts] = await Promise.all([
    repoMerchant.countAll(ex, { status, keyword }),
    repoMerchant.listAll(ex, { status, keyword, limit: s, offset: (p - 1) * s }),
    repoMerchant.countByStatus(ex)
  ]);

  ok(res, {
    list: rows.map(m => ({
      id: m.id,
      userId: m.user_id,
      name: m.name,
      intro: m.intro || '',
      logo: m.logo || '🏪',
      contact: m.contact || '',
      phone: m.phone,
      status: m.status,
      statusText: MERCHANT_STATUS_TEXT[m.status] || m.status,
      rejectReason: m.reject_reason || '',
      productCount: Number(m.product_count || 0),
      createdAt: m.created_at,
      reviewedAt: m.reviewed_at
    })),
    total, page: p, pages: Math.ceil(total / s) || 1, counts
  });
}));

/** 审核入驻：通过后商家才能进商家后台 */
router.post('/merchants/:id/review', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const m = await repoMerchant.findById(ex, id);
  if (!m) return bad(res, '商家不存在', 404);
  if (m.status !== 'pending') return bad(res, `当前状态（${MERCHANT_STATUS_TEXT[m.status] || m.status}）不可审核`);

  const action = String(req.body?.action || '');
  const now = new Date().toISOString();

  if (action === 'approve') {
    await repoMerchant.setStatus(ex, id, 'active', { reviewedAt: now, reason: null });
    return ok(res, { status: 'active', statusText: MERCHANT_STATUS_TEXT.active }, '已通过审核');
  }

  if (action === 'reject') {
    const reason = cut(req.body?.reason, 120);
    if (!reason) return bad(res, '请填写驳回原因');
    await repoMerchant.setStatus(ex, id, 'rejected', { reviewedAt: now, reason });
    return ok(res, { status: 'rejected', statusText: MERCHANT_STATUS_TEXT.rejected }, '已驳回');
  }

  bad(res, '未知操作');
}));

/** 停用 / 恢复营业 */
router.post('/merchants/:id/suspend', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const m = await repoMerchant.findById(ex, id);
  if (!m) return bad(res, '商家不存在', 404);
  if (m.status !== 'active') return bad(res, '只有正常营业的店铺可以停用');

  await repoMerchant.setStatus(ex, id, 'suspended');
  ok(res, { status: 'suspended', statusText: MERCHANT_STATUS_TEXT.suspended }, '店铺已停用');
}));

router.post('/merchants/:id/resume', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const m = await repoMerchant.findById(ex, id);
  if (!m) return bad(res, '商家不存在', 404);
  if (m.status !== 'suspended') return bad(res, '只有被停用的店铺可以恢复');

  await repoMerchant.setStatus(ex, id, 'active');
  ok(res, { status: 'active', statusText: MERCHANT_STATUS_TEXT.active }, '店铺已恢复营业');
}));

/** 商品详情（含 SKU，用于后台编辑弹窗） */
router.get('/products/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const row = await repoProduct.findById(ex, id);
  if (!row) return bad(res, '商品不存在', 404);

  const skus = (await repoProduct.listSkus(ex, id))
    .map(s => ({ id: s.id, spec: s.spec, attrs: JSON.parse(s.attrs || '{}'), price: s.price, stock: s.stock, sku_code: s.sku_code }));

  ok(res, {
    id: row.id, title: row.title, price: row.price, stock: row.stock, status: row.status,
    image: JSON.parse(row.images || '[]')[0], shop: row.shop, skus
  });
}));

/**
 * 改商品：价格会同步到全部 SKU；库存按总量平均分配到各 SKU
 * 精细调整请用 PATCH /api/admin/skus/:id
 */
router.patch('/products/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const row = await repoProduct.findById(ex, id);
  if (!row) return bad(res, '商品不存在', 404);

  const price = req.body?.price !== undefined ? Number(req.body.price) : row.price;
  const status = req.body?.status !== undefined ? Number(req.body.status) : row.status;

  if (!(price > 0)) return bad(res, '价格必须大于 0');
  if (![0, 1].includes(status)) return bad(res, '状态只能是上架或下架');

  // 改库存要动多行 SKU + 汇总，放一个事务里
  await withTransaction(async tx => {
    await repoProduct.updatePriceAndStatus(tx, id, { price: round(price), status });
    if (req.body?.price !== undefined) await repoProduct.updateAllSkuPrice(tx, id, round(price));

    if (req.body?.stock !== undefined) {
      const total = Number(req.body.stock);
      const skus = await repoProduct.listSkus(tx, id);
      if (skus.length) {
        const base = Math.floor(total / skus.length);
        const rem = total - base * skus.length;
        for (let i = 0; i < skus.length; i++) {
          await repoProduct.updateSku(tx, skus[i].id, {
            price: req.body?.price !== undefined ? round(price) : skus[i].price,
            stock: base + (i < rem ? 1 : 0)
          });
        }
      } else {
        await repoProduct.setProductStock(tx, id, total);
      }
      await repoProduct.syncStock(tx, id);
    }
  });

  await refreshProduct(id);    // 商品信息变化后重建该商品搜索索引
  await invalidate('home');
  const fresh = await repoProduct.findById(ex, id);
  ok(res, { id, price: round(price), status, stock: fresh.stock }, '商品已更新');
}));

/** 单个 SKU 改价 / 改库存 */
router.patch('/skus/:id', wrap(async (req, res) => {
  const sku = await repoProduct.findSkuById(ex, req.params.id);
  if (!sku) return bad(res, 'SKU 不存在', 404);

  const price = req.body?.price !== undefined ? Number(req.body.price) : sku.price;
  const stock = req.body?.stock !== undefined ? Number(req.body.stock) : sku.stock;
  if (!(price > 0)) return bad(res, '价格必须大于 0');
  if (!(stock >= 0) || !Number.isInteger(stock)) return bad(res, '库存必须是非负整数');

  await withTransaction(async tx => {
    await repoProduct.updateSku(tx, sku.id, { price: round(price), stock });
    await repoProduct.syncStock(tx, sku.product_id);
  });

  await invalidate('home');
  ok(res, { id: sku.id, price: round(price), stock }, '规格已更新');
}));

/* -------------------------------- 订单管理 -------------------------------- */

router.get('/orders', wrap(async (req, res) => {
  const { status = 'all', q = '', page = 1, size = 10 } = req.query;
  if (status === 'refund') return ok(res, { list: [], total: 0, page: 1, pages: 1 });

  const p = Math.max(1, Number(page) || 1);
  const s = Math.min(50, Math.max(1, Number(size) || 10));
  const { total, rows } = await repo.listOrders(ex, {
    status, keyword: q ? cut(q, 20) : '', limit: s, offset: (p - 1) * s
  });

  const list = await Promise.all(rows.map(async r => ({
    ...(await orderView(r)),
    nickname: r.nickname,
    phone: r.phone
  })));

  ok(res, { list, total, page: p, pages: Math.ceil(total / s) || 1 });
}));

/** 快递公司选项 */
router.get('/carriers', (req, res) => ok(res, CARRIERS));

router.post('/orders/:id/ship', wrap(async (req, res) => {
  const o = await repoOrder.findById(ex, Number(req.params.id));
  if (!o) return bad(res, '订单不存在', 404);
  if (o.status !== 'paid') return bad(res, `当前状态（${STATUS_TEXT[o.status] || o.status}）无法发货`);

  const data = await createShipment(o, req.body?.carrier);
  ok(res, { status: 'shipped', statusText: '待收货', ...data }, `已发货（${data.carrier} ${data.trackingNo}）`);
}));

/** 推进物流节点（模拟快递公司回传） */
router.post('/orders/:id/logistics/advance', wrap(async (req, res) => {
  const data = await advance(Number(req.params.id));
  ok(res, data, data.signed ? '包裹已签收，订单已完成' : `物流已更新：${data.title}`);
}));

router.get('/orders/:id/logistics', wrap(async (req, res) => ok(res, await trail(Number(req.params.id)))));

/* -------------------------------- 售后管理 -------------------------------- */

router.get('/refunds', wrap(async (req, res) => {
  const { status = 'pending', page = 1, size = 10 } = req.query;
  const p = Math.max(1, Number(page) || 1);
  const s = Math.min(50, Math.max(1, Number(size) || 10));

  const [total, rows, pending] = await Promise.all([
    repoRefund.countForAdmin(ex, status),
    repoRefund.listForAdmin(ex, { status, limit: s, offset: (p - 1) * s }),
    repoRefund.countPending(ex)
  ]);

  ok(res, {
    list: await Promise.all(rows.map(async r => ({
      ...refundView(r),
      orderNo: r.order_no,
      orderStatus: r.order_status,
      nickname: r.nickname,
      phone: r.phone,
      items: await repoOrder.listItems(ex, r.order_id)
    }))),
    total, page: p, pages: Math.ceil(total / s) || 1,
    counts: { pending }
  });
}));

router.post('/refunds/:id/approve', wrap(async (req, res) => {
  const data = await approve(Number(req.params.id), req.body?.remark);
  ok(res, data, `已同意退款，金额 ¥${data.amount}`);
}));

router.post('/refunds/:id/reject', wrap(async (req, res) => {
  const data = await close(Number(req.params.id), 'rejected', req.body?.remark || '不符合退款条件');
  ok(res, data, '已拒绝该售后申请');
}));

/* ------------------------------ 优惠券运营 ------------------------------ */

router.get('/coupons', wrap(async (req, res) => {
  const rows = await repoCoupon.listAll(ex);
  ok(res, await Promise.all(rows.map(async r => ({
    ...couponView(r),
    used: await repoCoupon.statsUsed(ex, r.id),
    claimedUsers: await repoCoupon.statsClaimed(ex, r.id),
    offline: r.status !== 1
  }))));
}));

router.post('/coupons', wrap(async (req, res) => {
  const b = req.body || {};
  const title = cut(b.title, 20);
  const type = b.type === 'discount' ? 'discount' : 'threshold';
  const value = Number(b.value);
  const minAmount = Math.max(0, Number(b.min_amount) || 0);
  const total = Math.max(1, Number(b.total) || 100);
  const days = Math.max(1, Math.min(365, Number(b.days) || 30));
  const scope = ['all', 'category'].includes(b.scope) ? b.scope : 'all';
  const scopeId = scope === 'category' ? Number(b.scope_id) : null;

  if (!title || title.length < 2) return bad(res, '请填写券名称（至少 2 个字）');
  if (!(value > 0)) return bad(res, '请填写有效的面额');
  if (type === 'discount' && (value <= 0 || value >= 1)) return bad(res, '折扣券需填写 0-1 之间的折扣率');
  if (scope === 'category' && !(await repo.countCategory(ex, scopeId))) return bad(res, '请选择有效的适用类目');

  const now = Date.now();
  const id = await repoCoupon.insertCoupon(ex, {
    title, type, value, minAmount, scope, scopeId, total, perUser: 1,
    startAt: new Date(now).toISOString(),
    endAt: new Date(now + days * 864e5).toISOString(),
    description: cut(b.description, 60)
  });

  await invalidate('home');
  ok(res, couponView(await repoCoupon.findById(ex, id)), '优惠券已创建');
}));

router.patch('/coupons/:id', wrap(async (req, res) => {
  const c = await repoCoupon.findById(ex, req.params.id);
  if (!c) return bad(res, '优惠券不存在', 404);

  const status = req.body?.status !== undefined ? Number(req.body.status) : c.status;
  const total = req.body?.total !== undefined ? Number(req.body.total) : c.total;
  const days = req.body?.days !== undefined ? Number(req.body.days) : null;

  if (![0, 1].includes(status)) return bad(res, '状态只能是启用或停发');
  if (!(total >= c.claimed)) return bad(res, `总量不能小于已领取数（${c.claimed}）`);

  await repoCoupon.updateSettings(ex, c.id, {
    status, total,
    endAt: days ? new Date(Date.now() + days * 864e5).toISOString() : c.end_at
  });

  await invalidate('home');
  ok(res, couponView(await repoCoupon.findById(ex, c.id)), '优惠券已更新');
}));

module.exports = router;
