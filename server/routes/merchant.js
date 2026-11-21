/**
 * 商家端 API（/api/merchant/*）
 *
 * 与平台端的分界线：
 *   平台端 /api/admin/*  看到全站数据，可以改任何商品、审商家、发任何单
 *   商家端 /api/merchant/* 只能看到自己店里的，且所有写操作都在 SQL 里带 merchant_id
 *
 * 这里的每个接口都以 req.merchant.id 作为数据边界，绝不接受前端传 merchantId ——
 * 一旦接受，改个参数就能看别家数据。
 */
const express = require('express');
const { ex, withTransaction } = require('../lib/tx');
const { auth } = require('../lib/auth');
const { ok, bad, wrap, round, cut } = require('../lib/http');
const {
  requireMerchant, canShipOrder, isRefundOwned,
  dayStart, monthStart, daysAgo, placeholderImage, STATUS_TEXT
} = require('../lib/merchant');
const { invalidate } = require('../lib/cache');
const { CARRIERS, createShipment } = require('../lib/logistics');
const { approve, close, view: refundView } = require('../lib/refund');
const { refreshProduct, indexProduct } = require('../lib/search');
const { buildSkus, skuCode } = require('../lib/sku');
const repo = require('../repo/merchant');
const repoAuth = require('../repo/auth');
const repoProduct = require('../repo/product');
const repoCatalog = require('../repo/catalog');
const repoOrder = require('../repo/order');

const router = express.Router();

const safeJson = (text, fallback) => {
  try { return JSON.parse(text ?? '') ?? fallback; } catch { return fallback; }
};

const MERCHANT_STATUS_TEXT = STATUS_TEXT;
const ORDER_STATUS_TEXT = {
  pending: '待付款', paid: '待发货', shipped: '待收货',
  done: '已完成', cancelled: '已取消', refunding: '退款中', refunded: '已退款'
};

/* ------------------------------ 入驻申请 ------------------------------ */
/**
 * 普通用户提交开店申请。通过后 role 变成 merchant，才能进商家后台。
 * 放在 requireMerchant 之前 —— 申请人此时还不是商家。
 */
router.post('/apply', auth, wrap(async (req, res) => {
  const name = cut(req.body?.name, 32);
  const intro = cut(req.body?.intro, 120);
  const contact = cut(req.body?.contact, 32);
  if (name.length < 2) return bad(res, '店铺名称至少 2 个字');

  const exist = await repo.findByUserId(ex, req.user.id);
  if (exist) {
    if (exist.status === 'active') return bad(res, '你已经是商家了，请直接进入商家中心');
    if (exist.status === 'pending') return bad(res, '申请已提交，请等待平台审核');
    // 被驳回 / 被停用：允许重新提交，信息覆盖后回到待审核
    await withTransaction(async tx => {
      await repo.updateProfile(tx, exist.id, { name, intro, contact, logo: '🏪' });
      await repo.setStatus(tx, exist.id, 'pending', { reviewedAt: null });
    });
    return ok(res, { status: 'pending', statusText: MERCHANT_STATUS_TEXT.pending }, '已重新提交，等待审核');
  }

  const now = new Date().toISOString();
  const id = await withTransaction(async tx => {
    const mid = await repo.insert(tx, {
      userId: req.user.id, name, intro, contact, logo: '🏪',
      status: 'pending', createdAt: now
    });
    // 先给 merchant 角色：待审核期间也能登录商家端看到「审核中」，而不是一脸茫然
    await repoAuth.updateRole(tx, req.user.id, 'merchant');
    return mid;
  });

  ok(res, { id, status: 'pending', statusText: MERCHANT_STATUS_TEXT.pending }, '申请已提交，等待平台审核');
}));

/* 以下所有接口都要求：已登录 + 商家角色 + 店铺正常营业 */
router.use(requireMerchant);

/* -------------------------------- 店铺 -------------------------------- */

const shopView = m => ({
  id: m.id,
  name: m.name,
  intro: m.intro || '',
  logo: m.logo || '🏪',
  contact: m.contact || '',
  status: m.status,
  statusText: MERCHANT_STATUS_TEXT[m.status] || m.status,
  createdAt: m.created_at,
  reviewedAt: m.reviewed_at
});

router.get('/profile', wrap(async (req, res) => ok(res, shopView(req.merchant))));

router.patch('/profile', wrap(async (req, res) => {
  const name = req.body?.name !== undefined ? cut(req.body.name, 32) : undefined;
  const intro = req.body?.intro !== undefined ? cut(req.body.intro, 120) : undefined;
  const contact = req.body?.contact !== undefined ? cut(req.body.contact, 32) : undefined;
  const logo = req.body?.logo !== undefined ? cut(req.body.logo, 4) : undefined;

  if (name !== undefined && name.length < 2) return bad(res, '店铺名称至少 2 个字');

  await repo.updateProfile(ex, req.merchant.id, { name, intro, contact, logo });
  // 店铺名会显示在商品卡上，改名后首页缓存要失效
  await invalidate('home');
  ok(res, shopView(await repo.findById(ex, req.merchant.id)), '店铺信息已更新');
}));

/* -------------------------------- 看板 -------------------------------- */

router.get('/dashboard', wrap(async (req, res) => {
  const mid = req.merchant.id;
  const since = daysAgo(6);

  const [stats, trend, low, recent] = await Promise.all([
    repo.stats(ex, mid, { todayStart: dayStart(), monthStart: monthStart() }),
    repo.salesTrend(ex, mid, { since }),
    repo.lowStock(ex, mid, 10, 6),
    repo.listOrders(ex, mid, { status: 'all', limit: 5, offset: 0 })
  ]);

  // 补齐 7 天的空档：图表不能因为某天没单就断掉
  const map = new Map(trend.map(r => [r.d, r]));
  const series = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const hit = map.get(key);
    series.push({
      date: key,
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      amount: round(hit ? hit.amount : 0),
      orders: hit ? Number(hit.orders) : 0
    });
  }

  ok(res, {
    shop: shopView(req.merchant),
    stats,
    trend: series,
    lowStock: low.map(p => ({ id: p.id, title: p.title, stock: Number(p.stock), emoji: p.emoji })),
    todo: {
      pendingShip: stats.pendingShip,
      pendingRefund: stats.refunds.pending,
      lowStock: stats.products.low
    },
    recentOrders: recent.map(orderRowView)
  });
}));

/* -------------------------------- 商品 -------------------------------- */

function productView(row) {
  const images = safeJson(row.images, []);
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle || '',
    price: round(row.price),
    stock: Number(row.stock),
    sales: Number(row.sales || 0),
    status: Number(row.status),
    statusText: Number(row.status) === 1 ? '在售' : '已下架',
    categoryId: row.category_id,
    categoryName: row.category_name || '未分类',
    emoji: row.emoji || '📦',
    hue: row.hue == null ? 200 : Number(row.hue),
    image: images[0] || placeholderImage(row.emoji, row.hue),
    skuCount: row.sku_count == null ? undefined : Number(row.sku_count),
    lowStock: Number(row.stock) <= 10
  };
}

router.get('/products', wrap(async (req, res) => {
  const { q = '', status = 'all', page = 1, size = 10 } = req.query;
  const p = Math.max(1, Number(page) || 1);
  const s = Math.min(50, Math.max(1, Number(size) || 10));
  const keyword = q ? cut(q, 30) : '';

  const [total, rows] = await Promise.all([
    repo.countProducts(ex, req.merchant.id, { status, keyword }),
    repo.listProducts(ex, req.merchant.id, { status, keyword, limit: s, offset: (p - 1) * s })
  ]);

  ok(res, {
    list: rows.map(productView),
    total,
    page: p,
    pages: Math.ceil(total / s) || 1
  });
}));

router.get('/products/:id', wrap(async (req, res) => {
  const row = await repo.findProduct(ex, Number(req.params.id), req.merchant.id);
  if (!row) return bad(res, '商品不存在或不属于本店', 404);

  const skus = await repoProduct.listSkus(ex, row.id);
  ok(res, {
    ...productView(row),
    originalPrice: row.original_price == null ? null : round(row.original_price),
    tags: safeJson(row.tags, []),
    specs: safeJson(row.specs, []),
    skus: skus.map(s => ({ id: s.id, spec: s.spec, price: round(s.price), stock: Number(s.stock), code: s.sku_code }))
  });
}));

/** 上新：商品 + SKU + 搜索索引，一个事务里做完 */
router.post('/products', wrap(async (req, res) => {
  const title = cut(req.body?.title, 120);
  const subtitle = cut(req.body?.subtitle, 200);
  const categoryId = Number(req.body?.categoryId);
  const price = round(req.body?.price);
  const originalPrice = req.body?.originalPrice === undefined || req.body?.originalPrice === ''
    ? null : round(req.body.originalPrice);
  const stock = Number(req.body?.stock);
  const emoji = cut(req.body?.emoji, 4) || '📦';
  const hue = Number(req.body?.hue) || 200;

  if (title.length < 2) return bad(res, '商品标题至少 2 个字');
  if (!(price > 0)) return bad(res, '价格必须大于 0');
  if (!Number.isInteger(stock) || stock < 0) return bad(res, '库存必须是非负整数');
  if (originalPrice !== null && originalPrice < price) return bad(res, '划线价不能低于售价');

  const categoryName = categoryId ? await repoCatalog.categoryName(ex, categoryId) : null;
  if (!categoryName) return bad(res, '请选择有效的商品分类');

  // 规格形如 [["颜色",["黑","白"]],["尺码",["38","39"]]]；不传就生成一个默认规格
  let specs = [];
  if (Array.isArray(req.body?.specs) && req.body.specs.length) {
    specs = req.body.specs
      .filter(s => Array.isArray(s) && s.length === 2 && s[0] && Array.isArray(s[1]))
      .map(([name, values]) => [cut(name, 16), values.map(v => cut(v, 24)).filter(Boolean)])
      .filter(([, values]) => values.length)
      .slice(0, 3);
  }

  const tags = (Array.isArray(req.body?.tags) ? req.body.tags : String(req.body?.tags || '').split(/[,，\s]+/))
    .map(t => cut(t, 8)).filter(Boolean).slice(0, 4);

  const images = [placeholderImage(emoji, hue)];
  const now = new Date().toISOString();

  const id = await withTransaction(async tx => {
    const pid = await repo.insertProduct(tx, {
      title, subtitle, categoryId, price,
      originalPrice, stock, shop: req.merchant.name,
      merchantId: req.merchant.id, tags, specs,
      params: {}, images, emoji, hue, status: 1, createdAt: now
    });

    const skus = buildSkus({ price, stock, specs });
    for (let i = 0; i < skus.length; i++) {
      const s = skus[i];
      await repoProduct.insertSku(tx, {
        productId: pid, spec: s.spec, attrs: JSON.stringify(s.attrs),
        price: s.price, stock: s.stock, skuCode: skuCode(pid, i)
      });
    }

    await indexProduct(tx, pid);   // 不上索引的话新商品搜不到
    return pid;
  });

  await invalidate('home');
  ok(res, { id }, '商品已上架');
}));

router.patch('/products/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const own = await repo.findProduct(ex, id, req.merchant.id);
  if (!own) return bad(res, '商品不存在或不属于本店', 404);

  const patch = {};
  if (req.body?.title !== undefined) {
    patch.title = cut(req.body.title, 120);
    if (patch.title.length < 2) return bad(res, '商品标题至少 2 个字');
  }
  if (req.body?.subtitle !== undefined) patch.subtitle = cut(req.body.subtitle, 200);
  if (req.body?.status !== undefined) {
    const s = Number(req.body.status);
    if (![0, 1].includes(s)) return bad(res, '状态只能是上架或下架');
    patch.status = s;
  }
  if (req.body?.price !== undefined) {
    const price = round(req.body.price);
    if (!(price > 0)) return bad(res, '价格必须大于 0');
    patch.price = price;
  }
  const stock = req.body?.stock === undefined ? null : Number(req.body.stock);
  if (stock !== null && (!Number.isInteger(stock) || stock < 0)) return bad(res, '库存必须是非负整数');

  await withTransaction(async tx => {
    await repo.updateProduct(tx, id, req.merchant.id, patch);
    if (patch.price !== undefined) await repoProduct.updateAllSkuPrice(tx, id, patch.price);
    if (stock !== null) await repo.updateProductStock(tx, id, req.merchant.id, stock);
    await repoProduct.syncStock(tx, id);
  });

  await refreshProduct(id);      // 标题改了要重建搜索词
  await invalidate('home');
  ok(res, productView(await repo.findProduct(ex, id, req.merchant.id)), '已保存');
}));

/* -------------------------------- 订单 -------------------------------- */

const addressOf = row => safeJson(row.address_json, {});

function orderRowView(row) {
  return {
    id: row.id,
    orderNo: row.order_no,
    status: row.status,
    statusText: ORDER_STATUS_TEXT[row.status] || row.status,
    createdAt: row.created_at,
    myQty: Number(row.my_qty ?? 0),
    myAmount: round(row.my_amount ?? 0),
    payAmount: round(row.pay_amount),
    crossShop: Number(row.merchant_count || 1) > 1,
    buyer: addressOf(row).name || '',
    receiver: addressOf(row)
  };
}

router.get('/orders', wrap(async (req, res) => {
  const { status = 'all', page = 1, size = 10 } = req.query;
  const p = Math.max(1, Number(page) || 1);
  const s = Math.min(50, Math.max(1, Number(size) || 10));

  const [total, rows] = await Promise.all([
    repo.countOrders(ex, req.merchant.id, { status }),
    repo.listOrders(ex, req.merchant.id, { status, limit: s, offset: (p - 1) * s })
  ]);

  ok(res, {
    list: rows.map(orderRowView),
    total,
    page: p,
    pages: Math.ceil(total / s) || 1,
    counts: {
      all: await repo.countOrders(ex, req.merchant.id, { status: 'all' }),
      paid: await repo.countOrders(ex, req.merchant.id, { status: 'paid' }),
      shipped: await repo.countOrders(ex, req.merchant.id, { status: 'shipped' }),
      done: await repo.countOrders(ex, req.merchant.id, { status: 'done' })
    }
  });
}));

router.get('/orders/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const row = await repo.findOrder(ex, id, req.merchant.id);
  if (!row) return bad(res, '订单不存在或不含本店商品', 404);

  const items = await repo.orderItems(ex, id, req.merchant.id);
  const all = await repoOrder.listItems(ex, id);

  ok(res, {
    ...orderRowView(row),
    items: items.map(i => ({
      id: i.id, productId: i.product_id, title: i.title, image: i.image,
      price: round(i.price), qty: Number(i.qty), spec: i.spec,
      refundedQty: Number(i.refunded_qty || 0)
    })),
    canShip: row.status === 'paid' && canShipOrder(all, req.merchant.id),
    crossShop: canShipOrder(all, req.merchant.id) ? false : true,
    remark: row.remark || ''
  });
}));

/**
 * 发货。只有「整单都属于本店」才能发 —— 跨店订单由平台统一处理。
 * 让商家发别人的货是权限错误，让商家只发一半会让订单状态失真。
 */
router.post('/orders/:id/ship', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const row = await repo.findOrder(ex, id, req.merchant.id);
  if (!row) return bad(res, '订单不存在或不含本店商品', 404);
  if (row.status !== 'paid') return bad(res, `当前状态（${ORDER_STATUS_TEXT[row.status] || row.status}）无法发货`);

  const all = await repoOrder.listItems(ex, id);
  if (!canShipOrder(all, req.merchant.id)) {
    return bad(res, '该订单含其他店铺的商品，需由平台统一发货', 403);
  }

  const data = await createShipment(row, req.body?.carrier);
  ok(res, { status: 'shipped', statusText: '待收货', ...data }, `已发货（${data.carrier} ${data.trackingNo}）`);
}));

/* -------------------------------- 售后 -------------------------------- */

router.get('/refunds', wrap(async (req, res) => {
  const { status = 'all', page = 1, size = 10 } = req.query;
  const p = Math.max(1, Number(page) || 1);
  const s = Math.min(50, Math.max(1, Number(size) || 10));

  const [total, rows] = await Promise.all([
    repo.countRefunds(ex, req.merchant.id, { status }),
    repo.listRefunds(ex, req.merchant.id, { status, limit: s, offset: (p - 1) * s })
  ]);

  ok(res, {
    list: rows.map(r => ({
      ...refundView(r),
      myAmount: round(r.my_amount ?? r.amount),
      orderNo: r.order_no,
      // 只看「是否混入了别家的行项」，不能用金额比较：部分退、运费、优惠都会让金额对不上
      crossShop: Number(r.my_items || 0) < Number(r.total_items || 0)
    })),
    total,
    page: p,
    pages: Math.ceil(total / s) || 1,
    counts: {
      pending: await repo.countRefunds(ex, req.merchant.id, { status: 'pending' }),
      approved: await repo.countRefunds(ex, req.merchant.id, { status: 'approved' }),
      rejected: await repo.countRefunds(ex, req.merchant.id, { status: 'rejected' })
    }
  });
}));

/** 处理售后前必须确认整张退款单都属于本店 */
async function ownedRefund(req, res) {
  const id = Number(req.params.id);
  const row = await repo.findRefund(ex, id, req.merchant.id);
  if (!row) { bad(res, '退款单不存在或与本店无关', 404); return null; }

  const { total, mine } = await repo.refundOwnership(ex, id, req.merchant.id);
  if (!isRefundOwned({ total, mine })) {
    bad(res, '该退款单含其他店铺的商品，需由平台处理', 403);
    return null;
  }
  return row;
}

router.post('/refunds/:id/approve', wrap(async (req, res) => {
  const row = await ownedRefund(req, res);
  if (!row) return;
  if (row.status !== 'pending') return bad(res, '该售后已处理');

  const data = await approve(row.id, cut(req.body?.remark, 120) || '商家已同意');
  ok(res, data, '已同意退款');
}));

router.post('/refunds/:id/reject', wrap(async (req, res) => {
  const row = await ownedRefund(req, res);
  if (!row) return;
  if (row.status !== 'pending') return bad(res, '该售后已处理');

  const remark = cut(req.body?.remark, 120);
  if (!remark) return bad(res, '请填写拒绝原因');

  const data = await close(row.id, 'rejected', remark);
  ok(res, data, '已拒绝退款');
}));

/* ------------------------------ 快递公司 ------------------------------ */

router.get('/carriers', wrap(async (req, res) => ok(res, CARRIERS)));

module.exports = router;
