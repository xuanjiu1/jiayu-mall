/**
 * 商家仓储
 *
 * 这一层唯一的职责：把「商家只能看到自己的数据」写进 SQL 的 WHERE 里。
 * 越权不是靠路由里 if 判断拦住的 —— 只要有一条查询忘了带 merchant_id，
 * 商家就能看到别人的订单。所以凡是商家视角的查询，第一个参数永远是 merchantId。
 */

/* -------------------------------- 店铺 -------------------------------- */

async function findById(ex, id) {
  return ex.prepare('SELECT * FROM merchants WHERE id=?').get(Number(id));
}

async function findByUserId(ex, userId) {
  return ex.prepare('SELECT * FROM merchants WHERE user_id=?').get(Number(userId));
}

async function insert(ex, m) {
  const info = await ex.prepare(`
    INSERT INTO merchants (user_id,name,intro,logo,contact,status,created_at,reviewed_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    Number(m.userId), m.name, m.intro || null, m.logo || '🏪', m.contact || null,
    m.status || 'pending', m.createdAt, m.reviewedAt || null
  );
  return Number(info.lastInsertRowid);
}

async function updateProfile(ex, id, { name, intro, logo, contact }) {
  const info = await ex.prepare(`
    UPDATE merchants
    SET name=COALESCE(?,name), intro=COALESCE(?,intro), logo=COALESCE(?,logo), contact=COALESCE(?,contact)
    WHERE id=?`).run(name || null, intro || null, logo || null, contact || null, Number(id));
  return Number(info.changes);
}

async function setStatus(ex, id, status, { reason = null, reviewedAt = null } = {}) {
  const info = await ex.prepare(`
    UPDATE merchants SET status=?, reject_reason=?, reviewed_at=COALESCE(?,reviewed_at) WHERE id=?`)
    .run(status, reason, reviewedAt, Number(id));
  return Number(info.changes);
}

async function listAll(ex, { status = 'all', keyword = '', limit = 20, offset = 0 } = {}) {
  const where = [];
  const args = [];
  if (status !== 'all') { where.push('m.status=?'); args.push(status); }
  if (keyword) { where.push('(m.name LIKE ? OR u.phone LIKE ?)'); args.push(`%${keyword}%`, `%${keyword}%`); }
  const clause = where.length ? 'WHERE ' + where.join(' AND ') : '';

  return ex.prepare(`
    SELECT m.*, u.phone, u.nickname,
           (SELECT COUNT(*) FROM products p WHERE p.merchant_id=m.id) product_count
    FROM merchants m JOIN users u ON u.id=m.user_id
    ${clause}
    ORDER BY FIELD(m.status,'pending','active','suspended','rejected'), m.id DESC
    LIMIT ? OFFSET ?`).all(...args, Number(limit), Number(offset));
}

async function countAll(ex, { status = 'all', keyword = '' } = {}) {
  const where = [];
  const args = [];
  if (status !== 'all') { where.push('m.status=?'); args.push(status); }
  if (keyword) { where.push('(m.name LIKE ? OR u.phone LIKE ?)'); args.push(`%${keyword}%`, `%${keyword}%`); }
  const clause = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const row = await ex.prepare(`
    SELECT COUNT(*) c FROM merchants m JOIN users u ON u.id=m.user_id ${clause}`).get(...args);
  return Number(row.c);
}

/** 各状态商家数，平台看板用 */
async function countByStatus(ex) {
  const rows = await ex.prepare('SELECT status, COUNT(*) c FROM merchants GROUP BY status').all();
  const out = { pending: 0, active: 0, suspended: 0, rejected: 0 };
  for (const r of rows) out[r.status] = Number(r.c);
  return out;
}

/* -------------------------------- 商品 -------------------------------- */

async function listProducts(ex, merchantId, { status = 'all', keyword = '', limit = 10, offset = 0 } = {}) {
  const where = ['p.merchant_id=?'];
  const args = [Number(merchantId)];
  if (status === 'on') where.push('p.status=1');
  if (status === 'off') where.push('p.status=0');
  if (status === 'low') where.push('p.stock <= 10');
  if (keyword) { where.push('p.title LIKE ?'); args.push(`%${keyword}%`); }

  return ex.prepare(`
    SELECT p.id,p.title,p.subtitle,p.price,p.stock,p.sales,p.status,p.emoji,p.hue,p.images,
           p.category_id,c.name category_name,
           (SELECT COUNT(*) FROM product_skus s WHERE s.product_id=p.id) sku_count
    FROM products p LEFT JOIN categories c ON c.id=p.category_id
    WHERE ${where.join(' AND ')}
    ORDER BY p.id DESC LIMIT ? OFFSET ?`).all(...args, Number(limit), Number(offset));
}

async function countProducts(ex, merchantId, { status = 'all', keyword = '' } = {}) {
  const where = ['merchant_id=?'];
  const args = [Number(merchantId)];
  if (status === 'on') where.push('status=1');
  if (status === 'off') where.push('status=0');
  if (status === 'low') where.push('stock <= 10');
  if (keyword) { where.push('title LIKE ?'); args.push(`%${keyword}%`); }
  const row = await ex.prepare(`SELECT COUNT(*) c FROM products WHERE ${where.join(' AND ')}`).get(...args);
  return Number(row.c);
}

/** 带归属查询：不是本店的商品直接查不到（路由层再转成 404） */
async function findProduct(ex, id, merchantId) {
  return ex.prepare(`
    SELECT p.*, c.name category_name FROM products p
    LEFT JOIN categories c ON c.id=p.category_id
    WHERE p.id=? AND p.merchant_id=?`).get(Number(id), Number(merchantId));
}

async function insertProduct(ex, p) {
  const info = await ex.prepare(`
    INSERT INTO products
      (title,subtitle,category_id,price,original_price,sales,rating,rating_count,stock,shop,
       merchant_id,tags,specs,params,images,emoji,hue,status,created_at)
    VALUES (?,?,?,?,?,0,5.0,0,?,?,?,?,?,?,?,?,?,?,?)`).run(
    p.title, p.subtitle || null, Number(p.categoryId), p.price, p.originalPrice || null,
    p.stock, p.shop, Number(p.merchantId), JSON.stringify(p.tags || []),
    JSON.stringify(p.specs || []), JSON.stringify(p.params || {}),
    JSON.stringify(p.images || []), p.emoji || '📦', p.hue == null ? 200 : p.hue,
    p.status == null ? 1 : p.status, p.createdAt
  );
  return Number(info.lastInsertRowid);
}

/** 改价 / 上下架 / 改标题副标题，一律带 merchant_id 条件 */
async function updateProduct(ex, id, merchantId, { title, subtitle, price, status }) {
  const info = await ex.prepare(`
    UPDATE products SET
      title=COALESCE(?,title), subtitle=COALESCE(?,subtitle),
      price=COALESCE(?,price), status=COALESCE(?,status)
    WHERE id=? AND merchant_id=?`).run(
    title || null, subtitle || null, price == null ? null : price,
    status == null ? null : status, Number(id), Number(merchantId)
  );
  return Number(info.changes);
}

/** 库存按 SKU 均分（与平台端同一套规则），只对本店商品生效 */
async function updateProductStock(ex, id, merchantId, total) {
  const own = await findProduct(ex, id, merchantId);
  if (!own) return 0;
  const skus = await ex.prepare('SELECT * FROM product_skus WHERE product_id=? ORDER BY id').all(Number(id));
  if (!skus.length) {
    const info = await ex.prepare('UPDATE products SET stock=? WHERE id=? AND merchant_id=?')
      .run(Number(total), Number(id), Number(merchantId));
    return Number(info.changes);
  }
  const base = Math.floor(total / skus.length);
  const rem = total - base * skus.length;
  for (let i = 0; i < skus.length; i++) {
    await ex.prepare('UPDATE product_skus SET stock=? WHERE id=?').run(base + (i < rem ? 1 : 0), skus[i].id);
  }
  const info = await ex.prepare('UPDATE products SET stock=? WHERE id=? AND merchant_id=?')
    .run(Number(total), Number(id), Number(merchantId));
  return Number(info.changes);
}

/** 低库存预警（商家最常用的一个报表） */
async function lowStock(ex, merchantId, threshold = 10, limit = 8) {
  return ex.prepare(`
    SELECT id,title,stock,emoji FROM products
    WHERE merchant_id=? AND status=1 AND stock<=? ORDER BY stock ASC LIMIT ?`)
    .all(Number(merchantId), Number(threshold), Number(limit));
}

/** 商家新增商品后重建索引用 */
async function touchProductIndex(ex, id) {
  return ex.prepare('SELECT id FROM products WHERE id=?').get(Number(id));
}


/* --------------------------- 批量操作与库存 --------------------------- */

/**
 * 批量更新本店商品。
 *
 * 只允许改「状态」和「价格」两个字段，每个分支都是白名单 SQL，
 * 不接受前端拼字段名。WHERE 里永远带 merchant_id ——
 * 前端传进来的 ids 可能混入别家商品，靠这一条保证改不到别人的数据。
 *
 * @returns {number} 实际影响行数
 */
async function batchUpdateProducts(ex, merchantId, ids, action, value) {
  const list = (Array.isArray(ids) ? ids : [])
    .map(Number)
    .filter(n => Number.isInteger(n) && n > 0)
    .slice(0, 200);
  if (!list.length) return 0;

  const marks = list.map(() => '?').join(',');
  const scope = [Number(merchantId), ...list];

  if (action === 'on' || action === 'off') {
    const info = await ex.prepare(`UPDATE products SET status=? WHERE merchant_id=? AND id IN (${marks})`)
      .run(action === 'on' ? 1 : 0, ...scope);
    return Number(info.changes);
  }

  if (action === 'price') {
    const price = Math.round(Number(value) * 100) / 100;
    if (!(price > 0) || price > 999999) return 0;
    const info = await ex.prepare(`UPDATE products SET price=? WHERE merchant_id=? AND id IN (${marks})`)
      .run(price, ...scope);
    return Number(info.changes);
  }

  return 0;
}

/**
 * 库存列表按状态筛选。
 * 低库存判定与看板一致（<=10），保证两个页面看到的数字对得上。
 */
async function stockRows(ex, merchantId, { filter = 'all', limit = 100 } = {}) {
  const where = ['p.merchant_id=?'];
  const args = [Number(merchantId)];

  if (filter === 'low') where.push('p.stock > 0 AND p.stock <= 10');
  else if (filter === 'out') where.push('p.stock = 0');
  else if (filter === 'healthy') where.push('p.stock > 10');

  return ex.prepare(`
    SELECT p.id,p.title,p.stock,p.sales,p.status,p.emoji,p.images,p.price,p.hue
    FROM products p
    WHERE ${where.join(' AND ')}
    ORDER BY p.stock ASC, p.id DESC
    LIMIT ?`).all(...args, Math.min(500, Math.max(1, Number(limit) || 100)));
}

/** 库存概览：总数 / 缺货 / 低库存，一次查完 */
async function stockSummary(ex, merchantId) {
  const row = await ex.prepare(`
    SELECT COUNT(*) total,
           SUM(CASE WHEN stock=0 THEN 1 ELSE 0 END) out_qty,
           SUM(CASE WHEN stock>0 AND stock<=10 THEN 1 ELSE 0 END) low_qty,
           COALESCE(SUM(stock),0) stock_total
    FROM products WHERE merchant_id=?`).get(Number(merchantId));
  return {
    total: Number(row.total || 0),
    out: Number(row.out_qty || 0),
    low: Number(row.low_qty || 0),
    stockTotal: Number(row.stock_total || 0)
  };
}

/** 写一条库存流水（由调用方放进事务里） */
async function logStock(ex, { productId, merchantId, before, change, after, reason, operator }) {
  await ex.prepare(`
    INSERT INTO stock_logs (product_id,merchant_id,before_qty,change_qty,after_qty,reason,operator,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    Number(productId), Number(merchantId), Number(before), Number(change), Number(after),
    reason || '手动调整', operator || '商家', new Date().toISOString()
  );
}

/** 最近库存变动，按时间倒序 */
async function listStockLogs(ex, merchantId, limit = 20) {
  return ex.prepare(`
    SELECT l.id,l.product_id,l.before_qty,l.change_qty,l.after_qty,l.reason,l.operator,l.created_at,
           p.title
    FROM stock_logs l LEFT JOIN products p ON p.id=l.product_id
    WHERE l.merchant_id=?
    ORDER BY l.id DESC LIMIT ?`).all(Number(merchantId), Math.min(100, Math.max(1, Number(limit) || 20)));
}


/* ------------------------- 经营分析（A1） ------------------------- */

/** 按天聚合：成交额、订单数、退款额 */
async function analyticsDaily(ex, merchantId, fromISO) {
  return ex.prepare(`
    SELECT LEFT(o.created_at,10) d,
           COALESCE(SUM(CASE WHEN o.status IN ('paid','shipped','done') THEN oi.price*oi.qty ELSE 0 END),0) amount,
           COUNT(DISTINCT CASE WHEN o.status IN ('paid','shipped','done') THEN o.id END) orders,
           COALESCE(SUM(CASE WHEN o.status='refunded' THEN oi.price*oi.qty ELSE 0 END),0) refund
    FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE oi.merchant_id=? AND o.created_at>=?
    GROUP BY LEFT(o.created_at,10)
    ORDER BY d`).all(Number(merchantId), fromISO);
}

/** 区间汇总：用于算环比 */
async function analyticsTotals(ex, merchantId, fromISO, toISO) {
  const row = await ex.prepare(`
    SELECT COALESCE(SUM(CASE WHEN o.status IN ('paid','shipped','done') THEN oi.price*oi.qty ELSE 0 END),0) amount,
           COUNT(DISTINCT CASE WHEN o.status IN ('paid','shipped','done') THEN o.id END) orders,
           COALESCE(SUM(CASE WHEN o.status='refunded' THEN oi.price*oi.qty ELSE 0 END),0) refund,
           COUNT(DISTINCT CASE WHEN o.status='refunded' THEN o.id END) refund_orders
    FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE oi.merchant_id=? AND o.created_at>=? AND o.created_at<?`).get(Number(merchantId), fromISO, toISO);
  return {
    amount: Number(row.amount || 0),
    orders: Number(row.orders || 0),
    refund: Number(row.refund || 0),
    refundOrders: Number(row.refund_orders || 0)
  };
}

/** 区间热销 Top N（按成交额） */
async function analyticsTopProducts(ex, merchantId, fromISO, limit = 10) {
  return ex.prepare(`
    SELECT oi.product_id id, MAX(oi.title) title, MAX(oi.image) image,
           SUM(oi.qty) qty, SUM(oi.price*oi.qty) amount
    FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE oi.merchant_id=? AND o.created_at>=? AND o.status IN ('paid','shipped','done')
    GROUP BY oi.product_id
    ORDER BY amount DESC LIMIT ?`).all(Number(merchantId), fromISO, Math.min(50, Number(limit) || 10));
}

/* ------------------------- 运费模板（A4） ------------------------- */

async function listFreight(ex, merchantId) {
  return ex.prepare(`
    SELECT * FROM freight_templates WHERE merchant_id=? ORDER BY is_default DESC, id ASC`)
    .all(Number(merchantId));
}

async function findFreight(ex, id, merchantId) {
  return ex.prepare('SELECT * FROM freight_templates WHERE id=? AND merchant_id=?')
    .get(Number(id), Number(merchantId));
}

async function defaultFreightOf(ex, merchantId) {
  return ex.prepare(`
    SELECT * FROM freight_templates WHERE merchant_id=?
    ORDER BY is_default DESC, id ASC LIMIT 1`).get(Number(merchantId));
}

async function insertFreight(ex, merchantId, t) {
  const info = await ex.prepare(`
    INSERT INTO freight_templates (merchant_id,name,base_fee,extra_fee,free_over,regions,is_default,created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    Number(merchantId), t.name, t.baseFee, t.extraFee,
    t.freeOver == null ? null : t.freeOver, t.regions || null,
    t.isDefault ? 1 : 0, new Date().toISOString()
  );
  return Number(info.lastInsertRowid);
}

async function updateFreight(ex, id, merchantId, t) {
  const info = await ex.prepare(`
    UPDATE freight_templates SET
      name=COALESCE(?,name), base_fee=COALESCE(?,base_fee), extra_fee=COALESCE(?,extra_fee),
      free_over=?, regions=?, is_default=COALESCE(?,is_default)
    WHERE id=? AND merchant_id=?`).run(
    t.name || null, t.baseFee == null ? null : t.baseFee, t.extraFee == null ? null : t.extraFee,
    t.freeOver === undefined ? null : t.freeOver, t.regions === undefined ? null : t.regions,
    t.isDefault == null ? null : (t.isDefault ? 1 : 0),
    Number(id), Number(merchantId)
  );
  return Number(info.changes);
}

async function deleteFreight(ex, id, merchantId) {
  const info = await ex.prepare('DELETE FROM freight_templates WHERE id=? AND merchant_id=?')
    .run(Number(id), Number(merchantId));
  return Number(info.changes);
}

/** 默认模板全局唯一：设新的之前先把旧的清掉 */
async function clearDefaultFreight(ex, merchantId) {
  await ex.prepare('UPDATE freight_templates SET is_default=0 WHERE merchant_id=?').run(Number(merchantId));
}

/* ------------------------- 评价管理（A5） ------------------------- */

async function listReviews(ex, merchantId, { filter = 'all', limit = 10, offset = 0 } = {}) {
  const where = ['p.merchant_id=?'];
  const args = [Number(merchantId)];

  if (filter === 'unreplied') where.push('r.merchant_reply IS NULL');
  else if (filter === 'replied') where.push('r.merchant_reply IS NOT NULL');
  else if (filter === 'bad') where.push('r.rating <= 3');

  const cond = where.join(' AND ');
  const totalRow = await ex.prepare(
    `SELECT COUNT(*) c FROM reviews r JOIN products p ON p.id=r.product_id WHERE ${cond}`
  ).get(...args);

  const rows = await ex.prepare(`
    SELECT r.*, p.title product_title, p.emoji, p.images product_images
    FROM reviews r JOIN products p ON p.id=r.product_id
    WHERE ${cond}
    ORDER BY r.id DESC LIMIT ? OFFSET ?`).all(...args, Number(limit), Number(offset));

  return { total: Number(totalRow.c || 0), list: rows };
}

async function reviewCounts(ex, merchantId) {
  const row = await ex.prepare(`
    SELECT COUNT(*) all_qty,
           SUM(CASE WHEN r.merchant_reply IS NULL THEN 1 ELSE 0 END) unreplied,
           SUM(CASE WHEN r.rating <= 3 THEN 1 ELSE 0 END) bad,
           AVG(r.rating) avg_rating
    FROM reviews r JOIN products p ON p.id=r.product_id
    WHERE p.merchant_id=?`).get(Number(merchantId));
  return {
    all: Number(row.all_qty || 0),
    unreplied: Number(row.unreplied || 0),
    bad: Number(row.bad || 0),
    avgRating: Number(row.avg_rating || 0)
  };
}

async function findReviewOfMerchant(ex, id, merchantId) {
  return ex.prepare(`
    SELECT r.* FROM reviews r JOIN products p ON p.id=r.product_id
    WHERE r.id=? AND p.merchant_id=?`).get(Number(id), Number(merchantId));
}

async function replyReview(ex, id, reply) {
  const info = await ex.prepare('UPDATE reviews SET merchant_reply=?, replied_at=? WHERE id=?')
    .run(String(reply), new Date().toISOString(), Number(id));
  return Number(info.changes);
}

/* ------------------------- 结算账单（A8） ------------------------- */

/** 按月聚合：成交、退款、佣金、应结 */
async function settlementRows(ex, merchantId) {
  const rows = await ex.prepare(`
    SELECT LEFT(o.created_at,7) period,
           COALESCE(SUM(CASE WHEN o.status IN ('paid','shipped','done') THEN oi.price*oi.qty ELSE 0 END),0) gross,
           COALESCE(SUM(CASE WHEN o.status='refunded' THEN oi.price*oi.qty ELSE 0 END),0) refund,
           COUNT(DISTINCT CASE WHEN o.status IN ('paid','shipped','done') THEN o.id END) orders
    FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE oi.merchant_id=?
    GROUP BY LEFT(o.created_at,7)
    ORDER BY period DESC
    LIMIT 24`).all(Number(merchantId));

  const marks = await ex.prepare('SELECT * FROM settlements WHERE merchant_id=?').all(Number(merchantId));
  const markOf = new Map(marks.map(m => [m.period, m]));

  return rows.map(r => {
    const m = markOf.get(r.period);
    return {
      period: r.period,
      gross: Number(r.gross),
      refund: Number(r.refund),
      commission: 0,
      net: Number(r.gross) - Number(r.refund),
      orders: Number(r.orders),
      status: m ? m.status : 'pending',
      settledAt: m ? m.settled_at : null
    };
  });
}

async function settlementsByPeriod(ex, merchantId, period) {
  return ex.prepare(`
    SELECT o.order_no, o.status, o.created_at, o.pay_amount, o.refunded_amount,
           SUM(oi.qty) qty, SUM(oi.price*oi.qty) my_amount
    FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE oi.merchant_id=? AND LEFT(o.created_at,7)=?
    GROUP BY o.id
    ORDER BY o.id DESC LIMIT 200`).all(Number(merchantId), String(period));
}

/* -------------------------------- 订单 -------------------------------- */

/**
 * 商家订单列表：只返回「含有本店商品」的订单，并附带本店那部分的小计。
 * merchant_count 用来识别跨店订单 —— 1 表示整单都属于本店，可以自己发货。
 */
async function listOrders(ex, merchantId, { status = 'all', limit = 10, offset = 0 } = {}) {
  const args = [Number(merchantId)];
  let statusSql = '';
  if (status !== 'all') { statusSql = 'AND o.status=?'; args.push(status); }

  return ex.prepare(`
    SELECT o.id,o.order_no,o.status,o.pay_amount,o.goods_amount,o.created_at,o.paid_at,o.shipped_at,
           o.address_json,o.remark,
           SUM(oi.qty) my_qty, SUM(oi.price*oi.qty) my_amount,
           COUNT(DISTINCT oi.merchant_id) merchant_count
    FROM orders o JOIN order_items oi ON oi.order_id=o.id
    WHERE oi.merchant_id=? ${statusSql}
    GROUP BY o.id
    ORDER BY o.id DESC LIMIT ? OFFSET ?`).all(...args, Number(limit), Number(offset));
}

async function countOrders(ex, merchantId, { status = 'all' } = {}) {
  const args = [Number(merchantId)];
  let statusSql = '';
  if (status !== 'all') { statusSql = 'AND o.status=?'; args.push(status); }
  const row = await ex.prepare(`
    SELECT COUNT(DISTINCT o.id) c FROM orders o JOIN order_items oi ON oi.order_id=o.id
    WHERE oi.merchant_id=? ${statusSql}`).get(...args);
  return Number(row.c);
}

async function findOrder(ex, orderId, merchantId) {
  return ex.prepare(`
    SELECT o.*, SUM(oi.qty) my_qty, SUM(oi.price*oi.qty) my_amount,
           COUNT(DISTINCT oi.merchant_id) merchant_count
    FROM orders o JOIN order_items oi ON oi.order_id=o.id
    WHERE o.id=? AND oi.merchant_id=?
    GROUP BY o.id`).get(Number(orderId), Number(merchantId));
}

/** 本店在某个订单里的行项 */
async function orderItems(ex, orderId, merchantId) {
  return ex.prepare(`
    SELECT * FROM order_items WHERE order_id=? AND merchant_id=? ORDER BY id`)
    .all(Number(orderId), Number(merchantId));
}

/* -------------------------------- 售后 -------------------------------- */

/**
 * 商家售后列表。
 *
 * 过滤条件用的是「退款行项归属本店」，而不是「订单里有本店商品」：
 * 一个跨店订单可能只退别家那件，商家不该看到一张与自己无关的退款单。
 */
async function listRefunds(ex, merchantId, { status = 'all', limit = 10, offset = 0 } = {}) {
  const mid = Number(merchantId);
  // 占位符顺序：SELECT 里两个子查询 → EXISTS → status → limit/offset
  const args = [mid, mid, mid];
  let statusSql = '';
  if (status !== 'all') { statusSql = 'AND r.status=?'; args.push(status); }

  return ex.prepare(`
    SELECT r.*, MIN(o.order_no) order_no,
           (SELECT COALESCE(SUM(ri.amount),0) FROM refund_items ri
             JOIN order_items oi ON oi.id=ri.order_item_id
             WHERE ri.refund_id=r.id AND oi.merchant_id=?) my_amount,
           (SELECT COUNT(*) FROM refund_items ri
             JOIN order_items oi ON oi.id=ri.order_item_id
             WHERE ri.refund_id=r.id AND oi.merchant_id=?) my_items,
           (SELECT COUNT(*) FROM refund_items ri WHERE ri.refund_id=r.id) total_items
    FROM refunds r
    JOIN orders o ON o.id=r.order_id
    WHERE EXISTS (
      SELECT 1 FROM refund_items ri JOIN order_items oi ON oi.id=ri.order_item_id
      WHERE ri.refund_id=r.id AND oi.merchant_id=?
    ) ${statusSql}
    GROUP BY r.id
    ORDER BY r.id DESC LIMIT ? OFFSET ?`).all(...args, Number(limit), Number(offset));
}

async function countRefunds(ex, merchantId, { status = 'all' } = {}) {
  const mid = Number(merchantId);
  let statusSql = '';
  if (status !== 'all') statusSql = 'AND r.status=?';
  const args = [mid];
  if (status !== 'all') args.push(status);

  const row = await ex.prepare(`
    SELECT COUNT(*) c FROM refunds r
    WHERE EXISTS (
      SELECT 1 FROM refund_items ri JOIN order_items oi ON oi.id=ri.order_item_id
      WHERE ri.refund_id=r.id AND oi.merchant_id=?
    ) ${statusSql}`).get(...args);
  return Number(row.c);
}

async function findRefund(ex, refundId, merchantId) {
  return ex.prepare(`
    SELECT r.*, o.order_no FROM refunds r
    JOIN orders o ON o.id=r.order_id
    WHERE r.id=? AND EXISTS (
      SELECT 1 FROM refund_items ri JOIN order_items oi ON oi.id=ri.order_item_id
      WHERE ri.refund_id=r.id AND oi.merchant_id=?
    )
    LIMIT 1`).get(Number(refundId), Number(merchantId));
}

/**
 * 退款单里有多少行项属于本店、总共多少行项。
 * 只有 全部 = 本店 时商家才能处理，否则要平台介入（跨店退款不能由单方决定）。
 */
async function refundOwnership(ex, refundId, merchantId) {
  const row = await ex.prepare(`
    SELECT COUNT(*) total, COALESCE(SUM(oi.merchant_id=?),0) mine
    FROM refund_items ri JOIN order_items oi ON oi.id=ri.order_item_id
    WHERE ri.refund_id=?`).get(Number(merchantId), Number(refundId));
  return { total: Number(row.total), mine: Number(row.mine) };
}

/* -------------------------------- 看板 -------------------------------- */

/**
 * 商家看板：所有金额都按「本店行项小计」算，不是整单金额。
 * 跨店订单如果按整单算，商家会看到不属于自己的营业额。
 */
async function stats(ex, merchantId, { todayStart, monthStart }) {
  const mid = Number(merchantId);

  // 包成箭头函数再放进 Promise.all：并行执行，且每条语句都能被架构检查（必须 await）识别
  const qProducts = () => ex.prepare(`
      SELECT COUNT(*) total,
             COALESCE(SUM(status=1),0) on_sale,
             COALESCE(SUM(stock),0) stock,
             COALESCE(SUM(status=1 AND stock<=10),0) low
      FROM products WHERE merchant_id=?`).get(mid);

  const qOrders = () => ex.prepare(`
      SELECT COUNT(DISTINCT o.id) total,
             COUNT(DISTINCT CASE WHEN o.created_at>=? THEN o.id END) today
      FROM orders o JOIN order_items oi ON oi.order_id=o.id
      WHERE oi.merchant_id=?`).get(todayStart, mid);

  const qPendingShip = () => ex.prepare(`
      SELECT COUNT(DISTINCT o.id) c FROM orders o JOIN order_items oi ON oi.order_id=o.id
      WHERE oi.merchant_id=? AND o.status='paid'`).get(mid);

  const qRefunds = () => ex.prepare(`
      SELECT COUNT(DISTINCT r.id) total,
             COUNT(DISTINCT CASE WHEN r.status='pending' THEN r.id END) pending
      FROM refunds r JOIN order_items oi ON oi.order_id=r.order_id
      WHERE oi.merchant_id=?`).get(mid);

  const qSales = () => ex.prepare(`
      SELECT COALESCE(SUM(oi.price*oi.qty),0) total,
             COALESCE(SUM(CASE WHEN o.created_at>=? THEN oi.price*oi.qty ELSE 0 END),0) month,
             COALESCE(SUM(CASE WHEN o.created_at>=? THEN oi.price*oi.qty ELSE 0 END),0) today
      FROM order_items oi JOIN orders o ON o.id=oi.order_id
      WHERE oi.merchant_id=? AND o.status IN ('paid','shipped','done')`).get(monthStart, todayStart, mid);

  const [products, orders, pendingShip, refunds, sales] = await Promise.all([
    qProducts(), qOrders(), qPendingShip(), qRefunds(), qSales()
  ]);

  return {
    products: {
      total: Number(products.total),
      onSale: Number(products.on_sale),
      stock: Number(products.stock),
      low: Number(products.low)
    },
    orders: { total: Number(orders.total), today: Number(orders.today) },
    pendingShip: Number(pendingShip.c),
    refunds: { total: Number(refunds.total), pending: Number(refunds.pending) },
    sales: {
      total: Number(sales.total),
      month: Number(sales.month),
      today: Number(sales.today)
    }
  };
}

/** 近 N 天销售趋势（按下单日期汇总本店行项金额） */
async function salesTrend(ex, merchantId, { since }) {
  return ex.prepare(`
    SELECT LEFT(o.created_at,10) d, COALESCE(SUM(oi.price*oi.qty),0) amount, COUNT(DISTINCT o.id) orders
    FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE oi.merchant_id=? AND o.created_at>=? AND o.status IN ('paid','shipped','done')
    GROUP BY LEFT(o.created_at,10) ORDER BY d`).all(Number(merchantId), since);
}

module.exports = {
  findById, findByUserId, insert, updateProfile, setStatus,
  listAll, countAll, countByStatus,
  listProducts, countProducts, findProduct, insertProduct, updateProduct, updateProductStock,
  batchUpdateProducts, stockRows, stockSummary, logStock, listStockLogs,
  lowStock, touchProductIndex,
  listOrders, countOrders, findOrder, orderItems,
  listRefunds, countRefunds, findRefund, refundOwnership,
  stats, salesTrend,
  analyticsDaily, analyticsTotals, analyticsTopProducts,
  listFreight, findFreight, defaultFreightOf, insertFreight, updateFreight, deleteFreight, clearDefaultFreight,
  listReviews, reviewCounts, findReviewOfMerchant, replyReview,
  settlementRows, settlementsByPeriod
};
