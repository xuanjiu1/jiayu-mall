/**
 * 订单仓储
 * 只写 SQL，不做业务判断。事务由 lib/tx.js 的 withTransaction 提供 ex。
 */

/** 允许按动作更新的时间字段白名单 —— 字段名要拼进 SQL，必须卡死 */
const TIME_FIELDS = new Set(['paid_at', 'shipped_at', 'finished_at', 'cancelled_at', 'refunded_at']);

async function findById(ex, id) {
  return ex.prepare('SELECT * FROM orders WHERE id=?').get(Number(id));
}

async function findByIdAndUser(ex, id, userId) {
  return ex.prepare('SELECT * FROM orders WHERE id=? AND user_id=?').get(Number(id), Number(userId));
}

/** 幂等：同一 clientToken 只生成一笔 */
async function findByClientToken(ex, userId, token) {
  return ex.prepare('SELECT id,order_no,pay_amount,expire_at FROM orders WHERE user_id=? AND client_token=?')
    .get(Number(userId), token);
}

async function listByUser(ex, userId, status) {
  return status && status !== 'all'
    ? ex.prepare('SELECT * FROM orders WHERE user_id=? AND status=? ORDER BY id DESC').all(Number(userId), status)
    : ex.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY id DESC').all(Number(userId));
}

/** 超时未支付的订单（定时任务用） */
async function listExpiredPending(ex, nowIso) {
  return ex.prepare(
    "SELECT id FROM orders WHERE status='pending' AND expire_at IS NOT NULL AND expire_at <= ?"
  ).all(nowIso);
}

async function insert(ex, o) {
  const info = await ex.prepare(`
    INSERT INTO orders (order_no,user_id,goods_amount,freight,discount,pay_amount,status,address_json,remark,
                        client_token,expire_at,created_at,user_coupon_id,coupon_discount)
    VALUES (?,?,?,?,?,?,'pending',?,?,?,?,?,?,?)`).run(
    o.orderNo, Number(o.userId), o.goods, o.freight, o.discount, o.pay,
    o.addressJson, o.remark, o.clientToken || null, o.expireAt, o.createdAt,
    o.userCouponId, o.couponDiscount
  );
  return Number(info.lastInsertRowid);
}

async function getOrderNo(ex, id) {
  const row = await ex.prepare('SELECT order_no FROM orders WHERE id=?').get(Number(id));
  return row ? row.order_no : null;
}

/** 订单状态 + 对应时间字段。field 必须在白名单内 */
async function setStatus(ex, orderId, status, field, at) {
  if (field && !TIME_FIELDS.has(field)) throw new Error(`非法的时间字段：${field}`);
  const sql = field
    ? `UPDATE orders SET status=?, ${field}=? WHERE id=?`
    : 'UPDATE orders SET status=? WHERE id=?';
  const args = field ? [status, at, Number(orderId)] : [status, Number(orderId)];
  const info = await ex.prepare(sql).run(...args);
  return Number(info.changes);
}

/** 取消订单（带原因） */
async function setCancelled(ex, orderId, reason) {
  const info = await ex.prepare("UPDATE orders SET status='cancelled', cancel_reason=? WHERE id=?")
    .run(reason, Number(orderId));
  return Number(info.changes);
}

/** 申请售后时记录原状态，便于拒绝/撤销后恢复 */
async function setRefunding(ex, orderId, beforeStatus) {
  const info = await ex.prepare("UPDATE orders SET status='refunding', status_before_refund=? WHERE id=?")
    .run(beforeStatus, Number(orderId));
  return Number(info.changes);
}

/** 退款完成后回写累计退款金额与最终状态 */
async function setRefunded(ex, orderId, { refundedAmount, status, refundedAt }) {
  const info = await ex.prepare(
    'UPDATE orders SET refunded_amount=?, status=?, status_before_refund=NULL, refunded_at=? WHERE id=?'
  ).run(refundedAmount, status, refundedAt, Number(orderId));
  return Number(info.changes);
}

/** 拒绝或撤销售后：恢复原状态 */
async function restoreStatus(ex, orderId, status) {
  const info = await ex.prepare('UPDATE orders SET status=?, status_before_refund=NULL WHERE id=?')
    .run(status, Number(orderId));
  return Number(info.changes);
}

/* ------------------------------ 订单明细 ------------------------------ */

async function insertItem(ex, it) {
  const info = await ex.prepare(`INSERT INTO order_items (order_id,product_id,sku_id,title,image,price,qty,spec,is_seckill,merchant_id)
                           VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    Number(it.orderId), Number(it.productId), it.skuId, it.title, it.image,
    it.price, it.qty, it.spec, it.isSeckill ? 1 : 0, it.merchantId == null ? null : Number(it.merchantId)
  );
  return Number(info.lastInsertRowid);
}

async function listItems(ex, orderId) {
  return ex.prepare('SELECT * FROM order_items WHERE order_id=? ORDER BY id').all(Number(orderId));
}

async function findItemById(ex, itemId) {
  return ex.prepare('SELECT * FROM order_items WHERE id=?').get(Number(itemId));
}

/** 累计已退数量，不超过该行数量 */
async function addRefundedQty(ex, itemId, qty) {
  const info = await ex.prepare('UPDATE order_items SET refunded_qty = LEAST(qty, refunded_qty + ?) WHERE id=?')
    .run(qty, Number(itemId));
  return Number(info.changes);
}

async function markReviewed(ex, itemId) {
  const info = await ex.prepare('UPDATE order_items SET reviewed=1 WHERE id=?').run(Number(itemId));
  return Number(info.changes);
}

module.exports = {
  findById, findByIdAndUser, findByClientToken, listByUser, listExpiredPending,
  insert, getOrderNo,
  setStatus, setCancelled, setRefunding, setRefunded, restoreStatus,
  insertItem, listItems, findItemById, addRefundedQty, markReviewed,
  TIME_FIELDS
};
