/**
 * 售后仓储
 */

async function insertRefund(ex, r) {
  const info = await ex.prepare(`INSERT INTO refunds
    (refund_no,order_id,user_id,type,reason,description,amount,status,created_at)
    VALUES (?,?,?,?,?,?,?,'pending',?)`).run(
    r.refundNo, Number(r.orderId), Number(r.userId), r.type,
    r.reason, r.description, r.amount, r.createdAt
  );
  return Number(info.lastInsertRowid);
}

async function insertRefundItem(ex, l) {
  const info = await ex.prepare(`INSERT INTO refund_items (refund_id,order_item_id,product_id,sku_id,title,qty,amount)
                           VALUES (?,?,?,?,?,?,?)`).run(
    Number(l.refundId), Number(l.orderItemId), Number(l.productId),
    l.skuId, l.title, l.qty, l.amount
  );
  return Number(info.lastInsertRowid);
}

async function findById(ex, id) {
  return ex.prepare('SELECT * FROM refunds WHERE id=?').get(Number(id));
}

/** 同一订单同时只允许一笔进行中的售后 */
async function findOngoingByOrder(ex, orderId) {
  return ex.prepare("SELECT * FROM refunds WHERE order_id=? AND status='pending'").get(Number(orderId));
}

async function findLatestByOrder(ex, orderId) {
  return ex.prepare('SELECT * FROM refunds WHERE order_id=? ORDER BY id DESC LIMIT 1').get(Number(orderId));
}

async function listRefundItems(ex, refundId) {
  return ex.prepare('SELECT * FROM refund_items WHERE refund_id=?').all(Number(refundId));
}

async function setStatus(ex, id, status, handledAt, remark) {
  const info = await ex.prepare('UPDATE refunds SET status=?, handled_at=?, admin_remark=? WHERE id=?')
    .run(status, handledAt, String(remark || '').slice(0, 200), Number(id));
  return Number(info.changes);
}

async function listByUser(ex, userId, status = 'all') {
  return status === 'all'
    ? ex.prepare('SELECT * FROM refunds WHERE user_id=? ORDER BY id DESC').all(Number(userId))
    : ex.prepare('SELECT * FROM refunds WHERE user_id=? AND status=? ORDER BY id DESC').all(Number(userId), status);
}

/* ------------------------------ 后台列表 ------------------------------ */

async function listForAdmin(ex, { status, limit, offset }) {
  const cond = status === 'all' ? '' : 'WHERE r.status = ?';
  const params = status === 'all' ? [] : [status];
  return ex.prepare(`SELECT r.*, o.order_no, o.status AS order_status, o.pay_amount, o.user_id,
      u.nickname, u.phone
    FROM refunds r JOIN orders o ON o.id = r.order_id JOIN users u ON u.id = r.user_id
    ${cond} ORDER BY r.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
}

async function countForAdmin(ex, status) {
  const cond = status === 'all' ? '' : 'WHERE status = ?';
  const params = status === 'all' ? [] : [status];
  const row = await ex.prepare(`SELECT COUNT(*) c FROM refunds ${cond}`).get(...params);
  return Number(row?.c || 0);
}

async function countPending(ex) {
  const row = await ex.prepare("SELECT COUNT(*) c FROM refunds WHERE status='pending'").get();
  return Number(row?.c || 0);
}

module.exports = {
  insertRefund, insertRefundItem, findById, findOngoingByOrder, findLatestByOrder,
  listRefundItems, setStatus, listByUser, listForAdmin, countForAdmin, countPending
};
