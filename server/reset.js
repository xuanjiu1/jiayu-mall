/**
 * 重置数据库：删表重建 + 灌种子
 * 用法：npm run reset
 */
const { pool, ex, close } = require('./db');
const { TABLES } = require('./db/schema');
const { init } = require('./db/init');

(async () => {
  console.log('[reset] 正在删除旧表…');

  // 按建表的反序删除：子表在前、父表在后，就不会踩到外键约束。
  // （不要用 SET FOREIGN_KEY_CHECKS=0 —— 那是会话级变量，
  //   经连接池执行时每条语句可能在别的连接上，设置不生效）
  for (const sql of TABLES.slice().reverse()) {
    const name = (sql.match(/CREATE TABLE IF NOT EXISTS (\w+)/) || [])[1];
    if (name) await ex.query(`DROP TABLE IF EXISTS ${name}`);
  }

  console.log('[reset] 正在重建并写入种子数据…');
  const r = await init({ quiet: true });
  console.log(`[reset] 完成：${r.products} 件商品 / ${r.skus} 个 SKU / ${r.coupons} 张券模板`);

  /**
   * 搜索索引（search_terms 表）也要一起重建。
   * 服务启动时 ensureIndex() 会发现「商品数 ≠ 索引数」并自动重建，
   * 但那是下次启动的事 —— 重置完不重启的话，搜索会一直是空的。
   */
  const { rebuildAll } = require('./lib/search');
  const indexed = await rebuildAll();
  console.log(`[reset] 搜索索引已重建：${indexed} 件商品`);

  await close();
  process.exit(0);
})().catch(async err => {
  console.error('[reset] 失败：', err.message);
  try { await close(); } catch { /* ignore */ }
  process.exit(1);
});
