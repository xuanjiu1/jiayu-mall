/**
 * 数据库初始化：建表 → 种子 → 兜底补齐
 * 幂等：重复启动不会重复写入
 */
const { ex, beginTransaction, ping } = require('./index');
const { TABLES } = require('./schema');
const { seedProducts, seedCoupons } = require('./seed');
const { seedMerchants } = require('./seed-merchants');
const { buildSkus, skuCode } = require('../lib/sku');

async function createTables() {
  for (const sql of TABLES) {
    await ex.query(sql);
  }
}

/**
 * 老库升级：给已有表补列 / 补索引。
 *
 * 为什么需要：CREATE TABLE IF NOT EXISTS 只在表不存在时生效，
 * 表已经在了就什么都不做。加一个字段如果只改 schema.js，
 * 本机能跑（重置过库），线上老库会在 SELECT 时直接报「未知列」。
 */
async function ensureColumn(table, column, ddl) {
  const row = await ex.prepare(`
    SELECT COUNT(*) c FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?`).get(table, column);
  if (Number(row.c) > 0) return false;
  await ex.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${ddl}`);
  console.log(`[db] 已补列 ${table}.${column}`);
  return true;
}

async function ensureIndex(table, index, ddl) {
  const row = await ex.prepare(`
    SELECT COUNT(*) c FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=?`).get(table, index);
  if (Number(row.c) > 0) return false;
  await ex.query(`ALTER TABLE \`${table}\` ADD INDEX \`${index}\` ${ddl}`);
  console.log(`[db] 已补索引 ${table}.${index}`);
  return true;
}

/**
 * 店铺 logo 放宽 + 用户封禁状态。
 *
 * logo 原来只有 16 个字符，只够存 emoji；支持上传图片后要存
 * /uploads/shops/xxxx.jpg 这样的路径，必须放宽到 255。
 * MODIFY COLUMN 是幂等的，反复执行没有副作用。
 */
async function migrateShopLogo() {
  const row = await ex.prepare(`
    SELECT CHARACTER_MAXIMUM_LENGTH len FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='merchants' AND COLUMN_NAME='logo'`).get();
  if (row && Number(row.len) < 255) {
    await ex.query('ALTER TABLE `merchants` MODIFY COLUMN `logo` VARCHAR(255) DEFAULT NULL');
    console.log('[db] merchants.logo 已放宽到 255');
  }
  await ensureColumn('users', 'status', "VARCHAR(16) NOT NULL DEFAULT 'active'");

  /*
   * 买家头像从「只能存 emoji」放宽到「也能存上传路径」。
   * VARCHAR(16) 装不下 /uploads/avatars/user-xxxxxxxx.jpg（38 个字符），
   * 不放宽的话用户一换上传头像，MySQL 严格模式直接报「Data too long」。
   */
  const av = await ex.prepare(`
    SELECT CHARACTER_MAXIMUM_LENGTH len FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='avatar'`).get();
  if (av && Number(av.len) < 255) {
    await ex.query('ALTER TABLE `users` MODIFY COLUMN `avatar` VARCHAR(255) DEFAULT NULL');
    console.log('[db] users.avatar 已放宽到 255');
  }
}

/** 评价回复：老库补两列（新库由 schema 直接建） */
async function migrateReviewReply() {
  await ensureColumn('reviews', 'merchant_reply', 'VARCHAR(500) DEFAULT NULL');
  await ensureColumn('reviews', 'replied_at', 'VARCHAR(32) DEFAULT NULL');
}

/** 多商家相关的老库迁移：商品归属、订单行项归属 */
async function migrateMerchant() {
  await ensureColumn('products', 'merchant_id', 'INT DEFAULT NULL');
  await ensureColumn('order_items', 'merchant_id', 'INT DEFAULT NULL');
  await ensureIndex('products', 'idx_products_merchant', '(`merchant_id`)');
  await ensureIndex('order_items', 'idx_order_items_merchant', '(`merchant_id`)');
}

/**
 * 评价晒图（老库补列 + 回填）
 *
 * 回填规则只作用于 images IS NULL 的行，反复启动不会覆盖掉真实买家上传的图。
 * 晒图率按 2/3 条有图来造（真实电商大概这个量级），用商品自己的细节图/场景图，
 * 比随便找网图更贴题 —— 买家晒的就是这件东西。
 */
async function migrateReviewImages() {
  const added = await ensureColumn('reviews', 'images', 'TEXT');

  const rows = await ex.prepare(`
    SELECT r.id, r.product_id FROM reviews r
    WHERE r.images IS NULL ORDER BY r.id`).all();
  if (!rows.length) return added;

  const { tx, commit, rollback } = await beginTransaction();
  try {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const count = i % 3 === 0 ? 2 : (i % 3 === 1 ? 1 : 0);
      const imgs = Array.from({ length: count }, (_, k) => `/img/products/p${r.product_id}-${k === 0 ? 2 : 1}.jpg`);
      await tx.prepare('UPDATE reviews SET images=? WHERE id=?').run(JSON.stringify(imgs), r.id);
    }
    await commit();
  } catch (err) {
    await rollback();
    throw err;
  }
  console.log(`[db] 已为 ${rows.length} 条历史评价补齐晒图字段`);
  return added;
}

/**
 * 历史订单的行项没有商家归属，按商品当前所属商家回填。
 * 只用 merchant_id IS NULL 过滤，反复执行不会改动已归属的行。
 */
async function backfillOrderItems() {
  const info = await ex.prepare(`
    UPDATE order_items oi JOIN products p ON p.id = oi.product_id
    SET oi.merchant_id = p.merchant_id
    WHERE oi.merchant_id IS NULL AND p.merchant_id IS NOT NULL`).run();
  return Number(info.changes);
}


/** 为没有 SKU 的历史商品补数据（新库不会有，属于升级兜底） */
async function ensureSkus() {
  const rows = await ex.prepare(`
    SELECT p.* FROM products p
    WHERE NOT EXISTS (SELECT 1 FROM product_skus s WHERE s.product_id = p.id)`).all();
  if (!rows.length) return 0;

  const { tx, commit, rollback } = await beginTransaction();
  try {
    for (const row of rows) {
      const specs = JSON.parse(row.specs || '[]');
      const skus = buildSkus({ price: row.price, stock: row.stock, specs });
      for (let i = 0; i < skus.length; i++) {
        const s = skus[i];
        await tx.prepare('INSERT INTO product_skus (product_id,spec,attrs,price,stock,sku_code) VALUES (?,?,?,?,?,?)')
          .run(row.id, s.spec, JSON.stringify(s.attrs), s.price, s.stock, skuCode(row.id, i));
      }
    }
    await commit();
  } catch (err) {
    await rollback();
    throw err;
  }
  return rows.length;
}

/**
 * 初始化数据库
 * @returns {Promise<{products:number, skus:number, coupons:number, filled:number}>}
 */
async function init({ quiet = false } = {}) {
  await ping();
  await createTables();
  await migrateMerchant();
  await migrateReviewImages();
  await migrateShopLogo();
  await migrateReviewReply();

  let seeded = { products: 0, skus: 0 };
  let coupons = 0;
  let merchants = { merchants: 0, linked: 0 };

  // 种子写入放一个事务：中途失败就整体回滚，不会留下半套数据
  const { tx, commit, rollback } = await beginTransaction();
  try {
    seeded = await seedProducts(tx);
    coupons = await seedCoupons(tx);
    merchants = await seedMerchants(tx);
    await commit();
  } catch (err) {
    await rollback();
    throw err;
  }

  const filled = await ensureSkus();
  const linked = await backfillOrderItems();

  if (!quiet) {
    if (seeded.products) console.log(`[db] 种子数据写入完成：${seeded.products} 件商品 / ${seeded.skus} 个 SKU`);
    if (coupons) console.log(`[db] 已写入 ${coupons} 张券模板`);
    if (filled) console.log(`[db] 已为 ${filled} 件商品补齐 SKU`);
    if (merchants.merchants) console.log(`[db] 已写入 ${merchants.merchants} 个商家账号，绑定 ${merchants.linked} 件商品`);
    if (linked) console.log(`[db] 已回填 ${linked} 条历史订单行项的商家归属`);
  }

  return { ...seeded, coupons, filled, merchants: merchants.merchants, linked };
}

module.exports = { init, createTables, ensureSkus, migrateMerchant, migrateReviewImages, migrateShopLogo, migrateReviewReply, backfillOrderItems };
