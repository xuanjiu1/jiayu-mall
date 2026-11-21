/**
 * 物流仓储
 */

async function insertNode(ex, orderId, { title, detail, at }) {
  const info = await ex.prepare('INSERT INTO logistics_nodes (order_id,title,detail,created_at) VALUES (?,?,?,?)')
    .run(Number(orderId), title, detail, at);
  return Number(info.lastInsertRowid);
}

async function listNodes(ex, orderId) {
  return ex.prepare('SELECT * FROM logistics_nodes WHERE order_id=? ORDER BY id DESC').all(Number(orderId));
}

async function countNodes(ex, orderId) {
  const row = await ex.prepare('SELECT COUNT(*) c FROM logistics_nodes WHERE order_id=?').get(Number(orderId));
  return Number(row?.c || 0);
}

async function findSignedNode(ex, orderId) {
  return ex.prepare("SELECT id FROM logistics_nodes WHERE order_id=? AND title='已签收'").get(Number(orderId));
}

/** 发货：写状态 + 运单号 */
async function setShipped(ex, orderId, { carrier, trackingNo, at }) {
  const info = await ex.prepare("UPDATE orders SET status='shipped', shipped_at=?, carrier=?, tracking_no=? WHERE id=?")
    .run(at, carrier, trackingNo, Number(orderId));
  return Number(info.changes);
}

async function setDone(ex, orderId, at) {
  const info = await ex.prepare("UPDATE orders SET status='done', finished_at=COALESCE(finished_at, ?) WHERE id=?")
    .run(at, Number(orderId));
  return Number(info.changes);
}

/** 物流轨迹头部需要的订单字段 */
async function findForTrail(ex, orderId) {
  return ex.prepare('SELECT id,carrier,tracking_no,status FROM orders WHERE id=?').get(Number(orderId));
}

module.exports = { insertNode, listNodes, countNodes, findSignedNode, setShipped, setDone, findForTrail };
