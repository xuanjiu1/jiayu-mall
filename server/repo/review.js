/**
 * 评价仓储
 */

async function insert(ex, r) {
  const info = await ex.prepare(`INSERT INTO reviews (product_id,user_id,order_id,user_nickname,rating,content,spec,images,created_at)
                           VALUES (?,?,?,?,?,?,?,?,?)`).run(
    Number(r.productId), Number(r.userId), Number(r.orderId),
    r.nickname, r.rating, r.content, r.spec,
    JSON.stringify(Array.isArray(r.images) ? r.images : []), r.createdAt
  );
  return Number(info.lastInsertRowid);
}

/** 某商品的全部评价（详情页展示） */
async function listByProduct(ex, productId) {
  return ex.prepare('SELECT * FROM reviews WHERE product_id=? ORDER BY id DESC').all(Number(productId));
}

/** 某订单里某商品的明细行 */
async function findOrderItem(ex, orderId, productId) {
  return ex.prepare('SELECT * FROM order_items WHERE order_id=? AND product_id=?')
    .get(Number(orderId), Number(productId));
}

module.exports = { insert, listByProduct, findOrderItem };
