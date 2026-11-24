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



/* ------------------------------ 数据报表（B4） ------------------------------ */

/** 全站按天：成交额、订单数、退款额 */
async function reportDaily(ex, fromISO, toISO) {
  return ex.prepare(`
    SELECT LEFT(o.created_at,10) d,
           COALESCE(SUM(CASE WHEN o.status IN ('paid','shipped','done') THEN o.pay_amount ELSE 0 END),0) amount,
           COUNT(CASE WHEN o.status IN ('paid','shipped','done') THEN 1 END) orders,
           COALESCE(SUM(CASE WHEN o.status='refunded' THEN o.refunded_amount ELSE 0 END),0) refund
    FROM orders o
    WHERE o.created_at>=? AND o.created_at<?
    GROUP BY LEFT(o.created_at,10)
    ORDER BY d`).all(fromISO, toISO);
}

/** 类目成交占比 */
async function reportCategories(ex, fromISO, toISO) {
  return ex.prepare(`
    SELECT c.name,
           COALESCE(SUM(CASE WHEN o.status IN ('paid','shipped','done') THEN oi.price*oi.qty ELSE 0 END),0) amount,
           SUM(CASE WHEN o.status IN ('paid','shipped','done') THEN oi.qty ELSE 0 END) qty
    FROM order_items oi
    JOIN orders o ON o.id=oi.order_id
    JOIN products p ON p.id=oi.product_id
    LEFT JOIN categories c ON c.id=p.category_id
    WHERE o.created_at>=? AND o.created_at<?
    GROUP BY c.id, c.name
    ORDER BY amount DESC`).all(fromISO, toISO);
}

/** 商家排行 */
async function reportMerchants(ex, fromISO, toISO, limit = 10) {
  return ex.prepare(`
    SELECT m.id, m.name, m.logo,
           COALESCE(SUM(CASE WHEN o.status IN ('paid','shipped','done') THEN oi.price*oi.qty ELSE 0 END),0) amount,
           COUNT(DISTINCT CASE WHEN o.status IN ('paid','shipped','done') THEN o.id END) orders
    FROM order_items oi
    JOIN orders o ON o.id=oi.order_id
    JOIN merchants m ON m.id=oi.merchant_id
    WHERE o.created_at>=? AND o.created_at<?
    GROUP BY m.id, m.name, m.logo
    ORDER BY amount DESC LIMIT ?`).all(fromISO, toISO, Math.min(50, Number(limit) || 10));
}

/** 退款率等比率指标 */
async function reportRatios(ex, fromISO, toISO) {
  const row = await ex.prepare(`
    SELECT COUNT(*) total_orders,
           SUM(CASE WHEN status='refunded' THEN 1 ELSE 0 END) refund_orders,
           SUM(CASE WHEN status IN ('paid','shipped','done') THEN 1 ELSE 0 END) paid_orders,
           SUM(CASE WHEN status IN ('paid','shipped','done') THEN pay_amount ELSE 0 END) gmv
    FROM orders WHERE created_at>=? AND created_at<?`).get(fromISO, toISO);

  const total = Number(row.total_orders || 0);
  return {
    orders: total,
    paidOrders: Number(row.paid_orders || 0),
    refundOrders: Number(row.refund_orders || 0),
    gmv: Number(row.gmv || 0),
    refundRate: total ? Math.round(Number(row.refund_orders || 0) / total * 1000) / 10 : 0
  };
}

/* ------------------------------ 审计日志（B7） ------------------------------ */

async function insertAudit(ex, a) {
  await ex.prepare(`
    INSERT INTO audit_logs (actor_id,actor_name,actor_role,action,action_text,target_type,target_id,detail,ip,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    a.actorId == null ? null : Number(a.actorId),
    a.actorName || null, a.actorRole || null,
    a.action, a.actionText || a.action,
    a.targetType || null, a.targetId == null ? null : Number(a.targetId),
    a.detail || null, a.ip || null, new Date().toISOString()
  );
}

async function listAudit(ex, { action = 'all', keyword = '', limit = 20, offset = 0 } = {}) {
  const where = [];
  const params = [];

  if (action !== 'all') {
    where.push('action LIKE ?');
    params.push(`${action}.%`);
  }
  if (keyword) {
    where.push('(actor_name LIKE ? OR detail LIKE ? OR target_id = ?)');
    params.push(`%${keyword}%`, `%${keyword}%`, Number(keyword) || -1);
  }
  const cond = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = await ex.prepare(`SELECT COUNT(*) c FROM audit_logs ${cond}`).get(...params);
  const rows = await ex.prepare(`SELECT * FROM audit_logs ${cond} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, Number(limit), Number(offset));

  return { total: Number(totalRow.c || 0), list: rows };
}

async function auditActions(ex) {
  return ex.prepare(`
    SELECT action, action_text, COUNT(*) c FROM audit_logs
    GROUP BY action, action_text ORDER BY c DESC LIMIT 30`).all();
}

/* ------------------------------ 用户列表 ------------------------------ */

/**
 * 平台用户列表。
 * 带上订单数、累计消费、店铺名 —— 运营判断「这个人值不值得封」靠这些数字，
 * 只有昵称和手机号看不出问题账号。
 */
async function listUsers(ex, { role = 'all', status = 'all', keyword = '', limit = 10, offset = 0 } = {}) {
  const where = [];
  const params = [];

  if (role !== 'all') { where.push('u.role = ?'); params.push(role); }
  if (status !== 'all') { where.push("COALESCE(u.status,'active') = ?"); params.push(status); }
  if (keyword) {
    where.push('(u.nickname LIKE ? OR u.phone LIKE ?)');
    params.push(`%${keyword}%`, `%${keyword}%`);
  }
  const cond = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = Number((await ex.prepare(`SELECT COUNT(*) c FROM users u ${cond}`).get(...params)).c);

  const list = await ex.prepare(`
    SELECT u.id,u.phone,u.nickname,u.avatar,u.role,COALESCE(u.status,'active') status,u.created_at,
           (SELECT COUNT(*) FROM orders o WHERE o.user_id=u.id) order_count,
           (SELECT COALESCE(SUM(o.pay_amount),0) FROM orders o
             WHERE o.user_id=u.id AND o.status IN ('paid','shipped','done')) spend,
           (SELECT m.name FROM merchants m WHERE m.user_id=u.id LIMIT 1) shop_name
    FROM users u ${cond}
    ORDER BY u.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);

  return { total, list };
}

/** 用户按角色/状态的分组计数，用于 tab 上的数字 */
async function userCounts(ex) {
  const rows = await ex.prepare(`
    SELECT COALESCE(status,'active') status, role, COUNT(*) c FROM users GROUP BY status, role`).all();
  const out = { all: 0, active: 0, banned: 0, consumer: 0, merchant: 0, admin: 0 };
  for (const r of rows) {
    const n = Number(r.c);
    out.all += n;
    if (out[r.status] != null) out[r.status] += n;
    if (out[r.role] != null) out[r.role] += n;
  }
  return out;
}

async function findUser(ex, id) {
  return ex.prepare('SELECT id,phone,nickname,role,COALESCE(status,\'active\') status FROM users WHERE id=?').get(Number(id));
}

async function setUserStatus(ex, id, status) {
  const info = await ex.prepare('UPDATE users SET status=? WHERE id=?').run(String(status), Number(id));
  return Number(info.changes);
}

/** 还有几个能用的管理员：封禁前用来兜底，避免把最后一个超管锁在门外 */
async function countActiveAdmins(ex) {
  const row = await ex.prepare(
    "SELECT COUNT(*) c FROM users WHERE role='admin' AND COALESCE(status,'active')='active'"
  ).get();
  return Number(row.c || 0);
}

async function updateUserPassword(ex, id, hashed) {
  const info = await ex.prepare('UPDATE users SET password=? WHERE id=?').run(String(hashed), Number(id));
  return Number(info.changes);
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

module.exports = {
  kpi, dailyTrend, topProducts, categoryShare, listProducts, listOrders, countCategory, PAID,
  listUsers, userCounts, findUser, setUserStatus, updateUserPassword, countActiveAdmins,
  reportDaily, reportCategories, reportMerchants, reportRatios,
  insertAudit, listAudit, auditActions
};
