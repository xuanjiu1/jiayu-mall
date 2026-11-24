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
const { saveShopLogo, rejectMessage } = require('../lib/upload');
const { audit } = require('../lib/audit');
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

/**
 * 店铺 logo 兼容两种形态：
 *   emoji（🏪，几个字符）
 *   上传后的图片路径（/uploads/shops/shop-xxx.jpg，几十个字符）
 * 统一 cut(s, 4) 会把路径截成 "/upl"，图片直接失效。
 * 只接受本系统上传目录下的路径，不接受外链 —— 否则等于开放任意 URL 注入。
 */
function cutLogo(v) {
  const s = String(v || '').trim();
  if (/^\/uploads\/shops\/[\w.-]{1,80}$/.test(s)) return s;
  return cut(s, 16);
}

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
  const logo = req.body?.logo !== undefined ? cutLogo(req.body.logo) : undefined;

  if (name !== undefined && name.length < 2) return bad(res, '店铺名称至少 2 个字');

  await repo.updateProfile(ex, req.merchant.id, { name, intro, contact, logo });
  // 店铺名会显示在商品卡上，改名后首页缓存要失效
  await invalidate('home');
  ok(res, shopView(await repo.findById(ex, req.merchant.id)), '店铺信息已更新');
}));

/**
 * 店铺图标上传。
 * 前端把图压到 400×400 再以 data URL 提交，这里落盘后返回可访问路径，
 * 由前端随 PATCH /profile 一起写进 logo 字段。
 */
router.post('/logo', wrap(async (req, res) => {
  const r = await saveShopLogo(req.body?.image);
  if (!r.ok) return bad(res, rejectMessage(r.reason));
  ok(res, { url: r.url }, '图标已上传');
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


/* ------------------------- 商品批量操作 / 库存 ------------------------- */

/**
 * 批量上下架 / 批量改价。
 * 库存不走这里 —— 改库存要落流水，必须走 /stock/replenish 的事务。
 */
router.post('/products/batch', wrap(async (req, res) => {
  const action = String(req.body?.action || '');
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];

  if (!ids.length) return bad(res, '请先勾选商品');
  if (ids.length > 200) return bad(res, '一次最多操作 200 个商品，请分批处理');
  if (!['on', 'off', 'price'].includes(action)) return bad(res, '不支持的操作类型');

  if (action === 'price') {
    const price = Number(req.body?.value);
    if (!Number.isFinite(price) || price <= 0) return bad(res, '请输入大于 0 的价格');
    if (price > 999999) return bad(res, '价格超出允许范围');
  }

  const n = await repo.batchUpdateProducts(ex, req.merchant.id, ids, action, req.body?.value);
  if (!n) return bad(res, '没有可更新的商品（可能已是他店商品或状态相同）');

  // 商品状态/价格变了，首页与列表缓存必须失效
  await invalidate('home');

  const msg = action === 'price'
    ? `已为 ${n} 个商品改价`
    : `已${action === 'on' ? '上架' : '下架'} ${n} 个商品`;
  ok(res, { updated: n }, msg);
}));

/** 库存中心：概览 + 列表 + 最近流水 */
router.get('/stock', wrap(async (req, res) => {
  const filter = ['all', 'low', 'out', 'healthy'].includes(String(req.query.filter))
    ? String(req.query.filter) : 'all';

  const [summary, rows, logs] = await Promise.all([
    repo.stockSummary(ex, req.merchant.id),
    repo.stockRows(ex, req.merchant.id, { filter, limit: req.query.limit }),
    repo.listStockLogs(ex, req.merchant.id, 20)
  ]);

  ok(res, {
    summary,
    filter,
    list: rows.map(r => ({
      id: r.id,
      title: r.title,
      stock: Number(r.stock),
      sales: Number(r.sales || 0),
      status: Number(r.status),
      statusText: Number(r.status) === 1 ? '在售' : '已下架',
      price: round(r.price),
      /* 有实拍图用实拍图，没有退回按 emoji 生成的占位图 */
      image: safeJson(r.images, [])[0] || placeholderImage(r.emoji, r.hue)
    })),
    logs: logs.map(l => ({
      id: l.id,
      productId: l.product_id,
      title: l.title || `#${l.product_id}`,
      before: Number(l.before_qty),
      change: Number(l.change_qty),
      after: Number(l.after_qty),
      reason: l.reason || '',
      operator: l.operator || '',
      createdAt: l.created_at
    }))
  });
}));

/**
 * 补货：把库存设成目标值（不是「加 N」）。
 * 设目标值是幂等的 —— 网络重试或重复点击不会把库存叠上去。
 */
router.post('/stock/replenish', wrap(async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];
  const reason = cut(req.body?.reason, 40) || '手动补货';

  if (!items.length) return bad(res, '请先选择要补货的商品');
  if (items.length > 100) return bad(res, '一次最多处理 100 个商品');

  const updated = await withTransaction(async tx => {
    let n = 0;
    for (const it of items) {
      const id = Number(it?.id);
      const target = Number(it?.stock);
      if (!Number.isInteger(id) || id <= 0) continue;
      if (!Number.isFinite(target) || target < 0 || target > 999999) continue;

      const own = await repo.findProduct(tx, id, req.merchant.id);
      if (!own) continue;

      const before = Number(own.stock || 0);
      if (before === target) continue;

      await repo.updateProductStock(tx, id, req.merchant.id, target);
      await repo.logStock(tx, {
        productId: id,
        merchantId: req.merchant.id,
        before,
        change: target - before,
        after: target,
        reason,
        operator: req.user.nickname || '商家'
      });
      n++;
    }
    return n;
  });

  if (!updated) return bad(res, '库存没有变化');
  await invalidate('home');
  ok(res, { updated }, `已更新 ${updated} 个商品的库存`);
}));


/* ---------------------------- 经营分析（A1） ---------------------------- */

/** 近 N 天经营分析：趋势 + 环比 + 客单价 + 热销榜 */
router.get('/analytics', wrap(async (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  const now = new Date();
  const fromMs = now.getTime() - days * 864e5;
  const prevMs = now.getTime() - days * 2 * 864e5;

  const fromISO = new Date(fromMs).toISOString();
  const prevISO = new Date(prevMs).toISOString();
  const nowISO = now.toISOString();

  const [daily, cur, prev, top] = await Promise.all([
    repo.analyticsDaily(ex, req.merchant.id, fromISO.slice(0, 10)),
    repo.analyticsTotals(ex, req.merchant.id, fromISO, nowISO),
    repo.analyticsTotals(ex, req.merchant.id, prevISO, fromISO),
    repo.analyticsTopProducts(ex, req.merchant.id, fromISO.slice(0, 10), 10)
  ]);

  /*
   * SQL 只返回「有单的那几天」，趋势图需要连续日期。
   * 这里按天补齐，没单的日子补 0，否则折线会跳着画。
   */
  const byDate = new Map(daily.map(r => [r.d, r]));
  const trend = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 864e5).toISOString().slice(0, 10);
    const r = byDate.get(d);
    trend.push({
      date: d,
      amount: round(r?.amount || 0),
      orders: Number(r?.orders || 0),
      refund: round(r?.refund || 0)
    });
  }

  const delta = (a, b) => (b > 0 ? Math.round((a - b) / b * 1000) / 10 : (a > 0 ? 100 : 0));
  const aov = cur.orders ? cur.amount / cur.orders : 0;
  const prevAov = prev.orders ? prev.amount / prev.orders : 0;

  ok(res, {
    days,
    range: { from: fromISO.slice(0, 10), to: nowISO.slice(0, 10) },
    summary: {
      gmv: round(cur.amount),
      orders: cur.orders,
      aov: Math.round(aov * 100) / 100,
      refund: round(cur.refund),
      refundRate: cur.orders ? Math.round(cur.refundOrders / cur.orders * 1000) / 10 : 0,
      gmvDelta: delta(cur.amount, prev.amount),
      ordersDelta: delta(cur.orders, prev.orders),
      aovDelta: delta(aov, prevAov)
    },
    trend,
    top: top.map(t => ({
      id: t.id,
      title: t.title,
      image: t.image || '',
      qty: Number(t.qty || 0),
      amount: round(t.amount || 0)
    }))
  });
}));

/* ---------------------------- 运费模板（A4） ---------------------------- */

const freightView = t => ({
  id: t.id,
  name: t.name,
  baseFee: round(t.base_fee),
  extraFee: round(t.extra_fee),
  freeOver: t.free_over == null ? null : round(t.free_over),
  regions: t.regions ? String(t.regions).split(',').filter(Boolean) : [],
  isDefault: Number(t.is_default) === 1
});

router.get('/freight', wrap(async (req, res) => {
  const rows = await repo.listFreight(ex, req.merchant.id);
  ok(res, rows.map(freightView));
}));

router.post('/freight', wrap(async (req, res) => {
  const b = req.body || {};
  const name = cut(b.name, 32);
  const baseFee = Number(b.baseFee);
  const extraFee = Number(b.extraFee);

  if (!name || name.length < 2) return bad(res, '模板名称至少 2 个字');
  if (!(baseFee >= 0)) return bad(res, '首件运费不能为负');
  if (!(extraFee >= 0)) return bad(res, '续件运费不能为负');

  const freeOver = b.freeOver == null || b.freeOver === '' ? null : Number(b.freeOver);
  if (freeOver != null && !(freeOver >= 0)) return bad(res, '包邮门槛不能为负');

  const regions = Array.isArray(b.regions) ? b.regions.filter(Boolean).slice(0, 20).join(',') : null;

  const id = await withTransaction(async tx => {
    if (b.isDefault) await repo.clearDefaultFreight(tx, req.merchant.id);
    return repo.insertFreight(tx, req.merchant.id, {
      name, baseFee, extraFee, freeOver, regions, isDefault: !!b.isDefault
    });
  });

  await audit(req, {
    action: 'freight.save', targetType: 'freight', targetId: id,
    detail: `新建运费模板「${name}」 首件 ¥${baseFee} 续件 ¥${extraFee}${freeOver != null ? ` 满 ¥${freeOver} 包邮` : ''}`
  });

  ok(res, freightView(await repo.findFreight(ex, id, req.merchant.id)), '运费模板已保存');
}));

router.patch('/freight/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const own = await repo.findFreight(ex, id, req.merchant.id);
  if (!own) return bad(res, '模板不存在', 404);

  const b = req.body || {};
  const name = b.name === undefined ? null : cut(b.name, 32);
  if (name !== null && (!name || name.length < 2)) return bad(res, '模板名称至少 2 个字');

  const baseFee = b.baseFee === undefined ? null : Number(b.baseFee);
  const extraFee = b.extraFee === undefined ? null : Number(b.extraFee);
  if (baseFee !== null && !(baseFee >= 0)) return bad(res, '首件运费不能为负');
  if (extraFee !== null && !(extraFee >= 0)) return bad(res, '续件运费不能为负');

  const freeOver = b.freeOver === undefined ? undefined : (b.freeOver === null || b.freeOver === '' ? null : Number(b.freeOver));
  const regions = b.regions === undefined ? undefined : (Array.isArray(b.regions) ? b.regions.filter(Boolean).slice(0, 20).join(',') : null);

  await withTransaction(async tx => {
    if (b.isDefault) await repo.clearDefaultFreight(tx, req.merchant.id);
    await repo.updateFreight(tx, id, req.merchant.id, {
      name, baseFee, extraFee, freeOver, regions,
      isDefault: b.isDefault === undefined ? null : !!b.isDefault
    });
  });

  await audit(req, { action: 'freight.save', targetType: 'freight', targetId: id, detail: `修改运费模板「${name || own.name}」` });
  ok(res, freightView(await repo.findFreight(ex, id, req.merchant.id)), '运费模板已更新');
}));

router.delete('/freight/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const own = await repo.findFreight(ex, id, req.merchant.id);
  if (!own) return bad(res, '模板不存在', 404);

  const left = await repo.listFreight(ex, req.merchant.id);
  if (left.length <= 1) return bad(res, '至少保留一个运费模板');

  await repo.deleteFreight(ex, id, req.merchant.id);
  await audit(req, { action: 'freight.delete', targetType: 'freight', targetId: id, detail: `删除运费模板「${own.name}」` });
  ok(res, { id }, '已删除');
}));

/* ---------------------------- 评价管理（A5） ---------------------------- */

router.get('/reviews', wrap(async (req, res) => {
  const { filter = 'all', page = 1, size = 10 } = req.query;
  const p = Math.max(1, Number(page) || 1);
  const sz = Math.min(50, Math.max(1, Number(size) || 10));
  const f = ['all', 'unreplied', 'replied', 'bad'].includes(String(filter)) ? String(filter) : 'all';

  const [{ total, list }, counts] = await Promise.all([
    repo.listReviews(ex, req.merchant.id, { filter: f, limit: sz, offset: (p - 1) * sz }),
    repo.reviewCounts(ex, req.merchant.id)
  ]);

  const safeJson = v => {
    try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
  };

  ok(res, {
    total,
    page: p,
    pages: Math.max(1, Math.ceil(total / sz)),
    filter: f,
    counts,
    list: list.map(r => ({
      id: r.id,
      productId: r.product_id,
      productTitle: r.product_title || '',
      productImage: safeJson(r.product_images)[0] || placeholderImage(r.emoji, null),
      rating: Number(r.rating),
      content: r.content,
      spec: r.spec || '',
      images: safeJson(r.images),
      userNickname: r.user_nickname,
      createdAt: r.created_at,
      reply: r.merchant_reply || '',
      repliedAt: r.replied_at || null
    }))
  });
}));

router.post('/reviews/:id/reply', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const reply = cut(req.body?.reply, 300);

  if (!reply || reply.length < 2) return bad(res, '回复内容至少 2 个字');

  const own = await repo.findReviewOfMerchant(ex, id, req.merchant.id);
  if (!own) return bad(res, '评价不存在或不属于本店', 404);

  await repo.replyReview(ex, id, reply);
  await audit(req, {
    action: 'review.reply', targetType: 'review', targetId: id,
    detail: `回复评价 #${id}：${reply.slice(0, 60)}`
  });

  ok(res, { id, reply }, '回复已发布');
}));

/* ---------------------------- 结算账单（A8） ---------------------------- */

router.get('/settlements', wrap(async (req, res) => {
  const rows = await repo.settlementRows(ex, req.merchant.id);

  const sum = rows.reduce((acc, r) => {
    acc.gross += r.gross;
    acc.refund += r.refund;
    acc.net += r.net;
    acc.orders += r.orders;
    if (r.status === 'pending') acc.pendingNet += r.net;
    return acc;
  }, { gross: 0, refund: 0, net: 0, orders: 0, pendingNet: 0 });

  ok(res, {
    summary: {
      gross: round(sum.gross),
      refund: round(sum.refund),
      net: round(sum.net),
      orders: sum.orders,
      pendingNet: round(sum.pendingNet),
      // 结算周期：本月结算上月，账期 30 天
      nextSettleAt: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10)
    },
    list: rows.map(r => ({
      period: r.period,
      gross: round(r.gross),
      refund: round(r.refund),
      net: round(r.net),
      orders: r.orders,
      status: r.status,
      statusText: r.status === 'paid' ? '已打款' : r.status === 'settled' ? '已结算' : '待结算',
      settledAt: r.settledAt
    }))
  });
}));

router.get('/settlements/:period', wrap(async (req, res) => {
  const period = String(req.params.period || '');
  if (!/^\d{4}-\d{2}$/.test(period)) return bad(res, '账期格式应为 YYYY-MM');

  const rows = await repo.settlementsByPeriod(ex, req.merchant.id, period);
  ok(res, {
    period,
    list: rows.map(r => ({
      orderNo: r.order_no,
      status: r.status,
      createdAt: r.created_at,
      qty: Number(r.qty || 0),
      myAmount: round(r.my_amount || 0),
      payAmount: round(r.pay_amount || 0),
      refunded: round(r.refunded_amount || 0)
    }))
  });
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
  await audit(req, {
    action: 'order.ship', targetType: 'order', targetId: id,
    detail: `订单 ${row.order_no} 发货：${data.carrier} ${data.trackingNo}`
  });
  ok(res, { status: 'shipped', statusText: '待收货', ...data }, `已发货（${data.carrier} ${data.trackingNo}）`);
}));

/**
 * 批量发货。
 * 逐单处理而不是包一个大事务：一单失败不该把其他单的成功回滚掉 ——
 * 快递公司临时异常、单个订单状态不对都很常见，
 * 全部回滚会让商家反复重试同一批。
 */
router.post('/orders/batch-ship', wrap(async (req, res) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : [])
    .map(Number).filter(n => Number.isInteger(n) && n > 0).slice(0, 100);
  const carrier = String(req.body?.carrier || '').trim();

  if (!ids.length) return bad(res, '请先勾选订单');
  if (!CARRIERS.some(c => c.key === carrier)) return bad(res, '请选择快递公司');

  const shipped = [];
  const failed = [];

  for (const id of ids) {
    const row = await repo.findOrder(ex, id, req.merchant.id);
    if (!row) { failed.push({ id, reason: '订单不存在' }); continue; }
    if (row.status !== 'paid') {
      failed.push({ id, reason: `当前状态（${ORDER_STATUS_TEXT[row.status] || row.status}）无法发货` });
      continue;
    }
    const items = await repoOrder.listItems(ex, id);
    if (!canShipOrder(items, req.merchant.id)) {
      failed.push({ id, reason: '含其他店铺商品，需平台统一发货' });
      continue;
    }
    try {
      const data = await createShipment(row, carrier);
      shipped.push({ id, orderNo: row.order_no, ...data });
    } catch (e) {
      failed.push({ id, reason: e.message || '发货失败' });
    }
  }

  if (shipped.length) {
    await audit(req, {
      action: 'order.batchShip', targetType: 'order', targetId: shipped[0]?.id,
      detail: `批量发货 ${shipped.length} 单（${carrier}）${failed.length ? `，${failed.length} 单失败` : ''}`
    });
  }

  const msg = failed.length
    ? `成功 ${shipped.length} 单，失败 ${failed.length} 单`
    : `已发货 ${shipped.length} 单`;
  ok(res, { shipped: shipped.length, failed }, msg);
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
