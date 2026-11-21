/**
 * 事务封装
 *
 * MySQL 版本：从连接池取一条专用连接开事务，事务内所有语句必须用 tx。
 * 与 SQLite 版本的关键差异：
 *   - SQLite 是单连接 + 全局事务状态，必须用锁串行化；
 *   - MySQL 每条连接独立事务，并发由 InnoDB 行锁保证，不需要全局锁。
 *
 * 最容易踩的坑：事务内漏传 tx、改用 ex，那条语句会跑到池里另一条连接上，
 * 在事务之外执行 —— 而且连接池经常"碰巧"把同一条连接给它，本地测试发现不了。
 */
const { AsyncLocalStorage } = require('async_hooks');
const { ex, beginTransaction } = require('./../db');

const als = new AsyncLocalStorage();

/**
 * 在一个事务里执行 fn
 * @param {(tx: object) => Promise<any>} fn  tx 是事务执行器，接口与 ex 一致
 * @returns {Promise<any>} fn 的返回值
 */
async function withTransaction(fn) {
  if (als.getStore()?.inTx) {
    // 显式报错好过静默的嵌套失败：MySQL 不支持真正的嵌套事务
    throw new Error('不支持嵌套事务：请把外层 withTransaction 的 tx 继续往下传');
  }

  const { tx, commit, rollback } = await beginTransaction();

  try {
    const result = await als.run({ inTx: true }, () => fn(tx));
    await commit();
    return result;
  } catch (err) {
    await rollback();
    throw err;
  }
}

module.exports = { withTransaction, ex };
