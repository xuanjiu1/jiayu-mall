/**
 * 用户域仓储：收货地址 / 收藏
 */

/* -------------------------------- 地址 -------------------------------- */

async function listAddresses(ex, userId) {
  return ex.prepare('SELECT * FROM addresses WHERE user_id=? ORDER BY is_default DESC, id DESC').all(Number(userId));
}

async function findAddress(ex, id, userId) {
  return ex.prepare('SELECT * FROM addresses WHERE id=? AND user_id=?').get(Number(id), Number(userId));
}

async function countAddresses(ex, userId) {
  const row = await ex.prepare('SELECT COUNT(*) c FROM addresses WHERE user_id=?').get(Number(userId));
  return Number(row?.c || 0);
}

async function clearDefaultAddress(ex, userId) {
  const info = await ex.prepare('UPDATE addresses SET is_default=0 WHERE user_id=?').run(Number(userId));
  return Number(info.changes);
}

async function insertAddress(ex, a) {
  const info = await ex.prepare(
    'INSERT INTO addresses (user_id,name,phone,region,detail,is_default) VALUES (?,?,?,?,?,?)'
  ).run(Number(a.userId), a.name, a.phone, a.region, a.detail, a.isDefault ? 1 : 0);
  return Number(info.lastInsertRowid);
}

async function getAddressById(ex, id) {
  return ex.prepare('SELECT * FROM addresses WHERE id=?').get(Number(id));
}

async function updateAddress(ex, id, a) {
  const info = await ex.prepare('UPDATE addresses SET name=?,phone=?,region=?,detail=?,is_default=? WHERE id=?')
    .run(a.name, a.phone, a.region, a.detail, a.isDefault ? 1 : 0, Number(id));
  return Number(info.changes);
}

async function removeAddress(ex, id, userId) {
  const info = await ex.prepare('DELETE FROM addresses WHERE id=? AND user_id=?').run(Number(id), Number(userId));
  return Number(info.changes);
}

/* -------------------------------- 收藏 -------------------------------- */

async function listFavorites(ex, userId) {
  return ex.prepare(`SELECT p.* FROM favorites f JOIN products p ON p.id=f.product_id
                     WHERE f.user_id=? ORDER BY f.id DESC`).all(Number(userId));
}

async function findFavorite(ex, userId, productId) {
  return ex.prepare('SELECT id FROM favorites WHERE user_id=? AND product_id=?')
    .get(Number(userId), Number(productId));
}

async function addFavorite(ex, userId, productId, createdAt) {
  const info = await ex.prepare('INSERT INTO favorites (user_id,product_id,created_at) VALUES (?,?,?)')
    .run(Number(userId), Number(productId), createdAt);
  return Number(info.lastInsertRowid);
}

async function removeFavorite(ex, favoriteId) {
  const info = await ex.prepare('DELETE FROM favorites WHERE id=?').run(Number(favoriteId));
  return Number(info.changes);
}

async function productExists(ex, productId) {
  return !!(await ex.prepare('SELECT id FROM products WHERE id=?').get(Number(productId)));
}

module.exports = {
  listAddresses, findAddress, countAddresses, clearDefaultAddress,
  insertAddress, getAddressById, updateAddress, removeAddress,
  listFavorites, findFavorite, addFavorite, removeFavorite, productExists
};
