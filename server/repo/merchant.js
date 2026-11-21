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
  lowStock, touchProductIndex,
  listOrders, countOrders, findOrder, orderItems,
  listRefunds, countRefunds, findRefund, refundOwnership,
  stats, salesTrend
};
