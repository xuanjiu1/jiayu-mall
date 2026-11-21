/**
 * 商品仓储
 *
 * 约定（全项目一致）：
 *   1. 每个函数第一个参数是 ex（executor）。SQLite 下是 db 对象，MySQL 下是事务连接。
 *      这样事务里调用时能保证「同一条连接」，避免语句跑到事务外。
 *   2. 函数只做「拼 SQL、传参、返回结果」，不做业务判断（业务判断留在 lib/ 里）。
 *   3. SQL 原样保留、不做抽象，换库时逐条对照方言即可。
 *   4. 返回基本类型（数字/对象/数组），不返回驱动的原始结果，
 *      避免 SQLite 的 {changes,lastInsertRowid} 与 MySQL 的 {affectedRows,insertId} 差异外溢。
 */

/** 上架中的商品（下单、加购都要校验这个） */
async function findActiveById(ex, id) {
  return ex.prepare('SELECT * FROM products WHERE id=? AND status=1').get(Number(id));
}

async function findById(ex, id) {
  return ex.prepare('SELECT * FROM products WHERE id=?').get(Number(id));
}

async function findManyById(ex, ids) {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  return ex.prepare(`SELECT * FROM products WHERE id IN (${marks})`).all(...ids);
}

/** 索引维护用：全部商品 id / 总数 / 已建索引的商品数 */
async function listAllIds(ex) {
  const rows = await ex.prepare('SELECT id FROM products').all();
  return rows.map(r => r.id);
}

async function countAll(ex) {
  return Number((await ex.prepare('SELECT COUNT(*) c FROM products').get()).c);
}

async function countIndexed(ex) {
  return Number((await ex.prepare('SELECT COUNT(DISTINCT product_id) c FROM search_terms').get()).c);
}

/* --------------------------------- SKU --------------------------------- */

async function findSkuById(ex, skuId) {
  return ex.prepare('SELECT * FROM product_skus WHERE id=?').get(Number(skuId));
}

/** 下单选 SKU：优先 skuId，否则按规格文本回退 */
async function findSkuBySpec(ex, productId, spec) {
  return ex.prepare('SELECT * FROM product_skus WHERE product_id=? AND spec=?')
    .get(Number(productId), String(spec ?? ''));
}

async function listSkus(ex, productId) {
  return ex.prepare('SELECT * FROM product_skus WHERE product_id=? ORDER BY id').all(Number(productId));
}

async function insertSku(ex, { productId, spec, attrs, price, stock, skuCode }) {
  const info = await ex.prepare(`INSERT INTO product_skus (product_id,spec,attrs,price,stock,sku_code)
                           VALUES (?,?,?,?,?,?)`)
    .run(productId, spec, JSON.stringify(attrs || {}), price, stock, skuCode);
  return Number(info.lastInsertRowid);
}

/* -------------------------------- 库存 --------------------------------- */

/**
 * 原子扣减 SKU 库存。
 * 返回实际影响行数：0 表示库存不足（调用方据此抛错回滚）。
 * 绝对不能改成「先查库存再扣」——那在并发下会超卖。
 */
async function deductSkuStock(ex, skuId, qty) {
  const info = await ex.prepare('UPDATE product_skus SET stock = stock - ? WHERE id = ? AND stock >= ?')
    .run(qty, Number(skuId), qty);
  return Number(info.changes);
}

async function addSkuStock(ex, skuId, qty) {
  const info = await ex.prepare('UPDATE product_skus SET stock = stock + ? WHERE id=?').run(qty, Number(skuId));
  return Number(info.changes);
}

/** 没有 SKU 的历史数据回退用 */
/**
 * 商品总库存增减（下单扣、退单加）
 *
 * 必须用增量而不是 syncStock：后者是 `UPDATE products SET stock=(SELECT SUM(...))`，
 * 写语句里的子查询会对 product_skus 扫到的行加共享锁 ——
 * 同一商品的两个 SKU 被两个事务同时下单时，双方各持自己的 SKU 排他锁、又去要对方的共享锁，
 * 直接死锁（压测里 806 次 500 就是这么来的）。增量只锁 products 一行。
 */
async function addProductStock(ex, productId, qty) {
  const info = await ex.prepare('UPDATE products SET stock = GREATEST(0, stock + ?) WHERE id=?')
    .run(Number(qty), Number(productId));
  return Number(info.changes);
}

/**
 * 原子扣减秒杀名额。返回 0 表示名额已抢完。
 */
async function deductSeckillQuota(ex, productId, qty) {
  const info = await ex.prepare(`UPDATE products SET seckill_sold = seckill_sold + ?
                           WHERE id = ? AND seckill_stock - seckill_sold >= ?`)
    .run(qty, Number(productId), qty);
  return Number(info.changes);
}

async function releaseSeckillQuota(ex, productId, qty) {
  const info = await ex.prepare('UPDATE products SET seckill_sold = GREATEST(0, seckill_sold - ?) WHERE id=?')
    .run(qty, Number(productId));
  return Number(info.changes);
}

async function syncStock(ex, productId) {
  const info = await ex.prepare(
    'UPDATE products SET stock = COALESCE((SELECT SUM(stock) FROM product_skus WHERE product_id=?), 0) WHERE id=?'
  ).run(Number(productId), Number(productId));
  return Number(info.changes);
}

async function updateSku(ex, skuId, { price, stock }) {
  const info = await ex.prepare('UPDATE product_skus SET price=?, stock=? WHERE id=?').run(price, stock, Number(skuId));
  return Number(info.changes);
}

/* -------------------------------- 销量 --------------------------------- */

async function addSales(ex, productId, qty) {
  const info = await ex.prepare('UPDATE products SET sales = sales + ? WHERE id=?').run(qty, Number(productId));
  return Number(info.changes);
}

async function subtractSales(ex, productId, qty) {
  const info = await ex.prepare('UPDATE products SET sales = GREATEST(0, sales - ?) WHERE id=?').run(qty, Number(productId));
  return Number(info.changes);
}

/* -------------------------------- 评价分 -------------------------------- */

/** 按真实评价重算评分与评价数 */
async function refreshRating(ex, productId) {
  const stat = await ex.prepare('SELECT COUNT(*) c, AVG(rating) a FROM reviews WHERE product_id=?').get(Number(productId));
  const count = Number(stat?.c || 0);
  const avg = stat?.a ? Math.round(Number(stat.a) * 10) / 10 : 5.0;
  await ex.prepare('UPDATE products SET rating=?, rating_count=? WHERE id=?').run(avg, count, Number(productId));
  return { rating: avg, ratingCount: count };
}

/* ------------------------------ 后台维护 ------------------------------ */

async function updatePriceAndStatus(ex, productId, { price, status }) {
  const info = await ex.prepare('UPDATE products SET price=?, status=? WHERE id=?')
    .run(price, status, Number(productId));
  return Number(info.changes);
}

async function updateAllSkuPrice(ex, productId, price) {
  const info = await ex.prepare('UPDATE product_skus SET price=? WHERE product_id=?').run(price, Number(productId));
  return Number(info.changes);
}

async function setProductStock(ex, productId, stock) {
  const info = await ex.prepare('UPDATE products SET stock=? WHERE id=?').run(stock, Number(productId));
  return Number(info.changes);
}

module.exports = {
  findActiveById, findById, findManyById, listAllIds, countAll, countIndexed,
  findSkuById, findSkuBySpec, listSkus, insertSku,
  deductSkuStock, addSkuStock, addProductStock,
  deductSeckillQuota, releaseSeckillQuota, syncStock, updateSku,
  addSales, subtractSales,
  refreshRating,
  updatePriceAndStatus, updateAllSkuPrice, setProductStock
};
