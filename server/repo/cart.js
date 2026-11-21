/**
 * 购物车仓储（按 SKU 维度）
 */

/** 购物车条目 + 商品快照，一次查完避免 N+1 */
async function listWithProduct(ex, userId) {
  return ex.prepare(`
    SELECT c.id, c.product_id, c.sku_id, c.spec, c.qty, c.checked,
           p.title, p.images, p.price, p.original_price, p.stock, p.shop, p.tags, p.status,
           p.seckill_price, p.seckill_stock, p.seckill_sold
    FROM cart_items c JOIN products p ON p.id = c.product_id
    WHERE c.user_id = ? ORDER BY c.created_at DESC`).all(Number(userId));
}

async function findByIdAndUser(ex, id, userId) {
  return ex.prepare('SELECT * FROM cart_items WHERE id=? AND user_id=?').get(Number(id), Number(userId));
}

/** 同一商品同一规格视为同一条 */
async function findByProductSpec(ex, userId, productId, spec) {
  return ex.prepare('SELECT * FROM cart_items WHERE user_id=? AND product_id=? AND spec=?')
    .get(Number(userId), Number(productId), String(spec ?? ''));
}

async function insert(ex, { userId, productId, skuId, spec, qty, createdAt }) {
  const info = await ex.prepare(
    'INSERT INTO cart_items (user_id,product_id,sku_id,spec,qty,checked,created_at) VALUES (?,?,?,?,?,1,?)'
  ).run(Number(userId), Number(productId), skuId, spec, qty, createdAt);
  return Number(info.lastInsertRowid);
}

async function updateQty(ex, id, qty, skuId) {
  const info = await ex.prepare('UPDATE cart_items SET qty=?, checked=1, sku_id=? WHERE id=?')
    .run(qty, skuId, Number(id));
  return Number(info.changes);
}

async function setQty(ex, id, qty) {
  const info = await ex.prepare('UPDATE cart_items SET qty=? WHERE id=?').run(qty, Number(id));
  return Number(info.changes);
}

async function setChecked(ex, id, checked) {
  const info = await ex.prepare('UPDATE cart_items SET checked=? WHERE id=?').run(checked ? 1 : 0, Number(id));
  return Number(info.changes);
}

async function checkAll(ex, userId, checked) {
  const info = await ex.prepare('UPDATE cart_items SET checked=? WHERE user_id=?')
    .run(checked ? 1 : 0, Number(userId));
  return Number(info.changes);
}

async function remove(ex, id, userId) {
  const info = await ex.prepare('DELETE FROM cart_items WHERE id=? AND user_id=?').run(Number(id), Number(userId));
  return Number(info.changes);
}

/** 下单后清掉对应商品行（fromCart 场景） */
async function removeByProductSpec(ex, userId, productId, spec) {
  const info = await ex.prepare('DELETE FROM cart_items WHERE user_id=? AND product_id=? AND spec=?')
    .run(Number(userId), Number(productId), String(spec ?? ''));
  return Number(info.changes);
}

async function countQty(ex, userId) {
  const row = await ex.prepare('SELECT SUM(qty) c FROM cart_items WHERE user_id=?').get(Number(userId));
  return Number(row?.c || 0);
}

module.exports = {
  listWithProduct, findByIdAndUser, findByProductSpec,
  insert, updateQty, setQty, setChecked, checkAll, remove, removeByProductSpec, countQty
};
