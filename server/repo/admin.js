/**
 * 后台报表与列表查询
 *
 * 这里的 SQL 是「报表型」的（聚合、分组、按天统计），不适合拆成细粒度仓储函数，
 * 集中放在一起反而更清楚。
 *
 * 日期聚合用 MySQL 函数：DATE(paid_at) 与 CURDATE()。
 * 时间是 VARCHAR 存的 ISO 8601（形如 2026-11-11T20:00:00.000Z），
 * 所以 DATE() 会按字符串前 10 位取日期；若以后改成 DATETIME 列，
 * 这里要换成 DATE(CONVERT_TZ(paid_at,'+00:00','+08:00')) 才是正确时区。
 */

const PAID = "('paid','shipped','done')";

/** 看板 KPI */
async function kpi(ex) {
  const one = async sql => Number((await ex.prepare(sql).get()).c || 0);

  return {
    products: await one('SELECT COUNT(*) c FROM products'),
    activeProducts: await one('SELECT COUNT(*) c FROM products WHERE status=1'),
    orders: await one('SELECT COUNT(*) c FROM orders'),
    pendingShip: await one("SELECT COUNT(*) c FROM orders WHERE status='paid'"),
    users: await one("SELECT COUNT(*) c FROM users WHERE role='consumer'"),
    merchants: await one("SELECT COUNT(*) c FROM merchants WHERE status='active'"),
    pendingMerchants: await one("SELECT COUNT(*) c FROM merchants WHERE status='pending'"),
    lowStock: await one('SELECT COUNT(*) c FROM products WHERE stock < 30 AND status=1'),
    today: await ex.prepare(`SELECT COUNT(*) c, COALESCE(SUM(pay_amount),0) s FROM orders
      WHERE status IN ${PAID} AND DATE(paid_at) = CURDATE()`).get(),
    total: await ex.prepare(`SELECT COUNT(*) c, COALESCE(SUM(pay_amount),0) s FROM orders
      WHERE status IN ${PAID}`).get()
  };
}

/** 近 N 天成交（默认 7 天） */
async function dailyTrend(ex, days = 7) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const row = await ex.prepare(`SELECT COUNT(*) c, COALESCE(SUM(pay_amount),0) s FROM orders
      WHERE status IN ${PAID} AND DATE(paid_at) = DATE_SUB(CURDATE(), INTERVAL ? DAY)`).get(i);
    const d = new Date(Date.now() - i * 864e5);
    out.push({
      date: `${d.getMonth() + 1}/${d.getDate()}`,
      orders: Number(row.c),
      amount: Number(row.s)
    });
  }
  return out;
}

async function topProducts(ex, limit = 5) {
  return ex.prepare(`SELECT p.id, p.title, p.emoji, p.hue,
      SUM(oi.qty) qty, SUM(oi.qty * oi.price) revenue
    FROM order_items oi
    JOIN products p ON p.id = oi.product_id
    JOIN orders o ON o.id = oi.order_id
    WHERE o.status IN ${PAID}
    GROUP BY p.id ORDER BY revenue DESC LIMIT ?`).all(limit);
}

async function categoryShare(ex) {
  return ex.prepare(`SELECT c.name, SUM(oi.qty * oi.price) amount
    FROM order_items oi
    JOIN products p ON p.id = oi.product_id
    JOIN categories c ON c.id = p.category_id
    JOIN orders o ON o.id = oi.order_id
    WHERE o.status IN ${PAID}
    GROUP BY c.id ORDER BY amount DESC`).all();
}

/* ------------------------------ 商品列表 ------------------------------ */

async function listProducts(ex, { status, keyword, merchantId, limit, offset }) {
  const where = [];
  const params = [];
  if (status === '1' || status === '0') { where.push('p.status = ?'); params.push(Number(status)); }
  if (keyword) { where.push('(p.title LIKE ? OR p.shop LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
  if (merchantId) { where.push('p.merchant_id = ?'); params.push(Number(merchantId)); }
  const cond = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = Number((await ex.prepare(`SELECT COUNT(*) c FROM products p ${cond}`).get(...params)).c);
  const list = await ex.prepare(`SELECT p.id,p.title,p.shop,p.price,p.stock,p.sales,p.status,p.emoji,p.images,
      p.seckill_price,p.seckill_stock,p.seckill_sold,p.merchant_id,m.name merchant_name
    FROM products p LEFT JOIN merchants m ON m.id=p.merchant_id
    ${cond} ORDER BY p.id ASC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  return { total, list };
}

/* ------------------------------ 订单列表 ------------------------------ */

async function listOrders(ex, { status, keyword, limit, offset }) {
  const where = [];
  const params = [];
  if (status !== 'all') { where.push('o.status = ?'); params.push(status); }
  if (keyword) { where.push('(o.order_no LIKE ? OR u.phone LIKE ?)'); params.push(`%${keyword}%`, `%${keyword}%`); }
  const cond = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = Number((await ex.prepare(
    `SELECT COUNT(*) c FROM orders o JOIN users u ON u.id=o.user_id ${cond}`
  ).get(...params)).c);

  const rows = await ex.prepare(`SELECT o.*, u.nickname, u.phone FROM orders o JOIN users u ON u.id=o.user_id
    ${cond} ORDER BY o.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);

  return { total, rows };
}

/* ---------------------------- 其他小查询 ---------------------------- */

async function countCategory(ex, id) {
  return !!(await ex.prepare('SELECT id FROM categories WHERE id=?').get(Number(id)));
}

module.exports = { kpi, dailyTrend, topProducts, categoryShare, listProducts, listOrders, countCategory, PAID };
