/**
 * 限流门面：转发到 server/limit/ 下的具体驱动
 *
 * 保留这个文件是为了不改动已有 import（routes 里统一 require('../lib/rate-limit')）。
 * 真正的实现见：
 *   server/limit/memory.js  进程内计数（默认）
 *   server/limit/redis.js   多实例共享，Redis 不可用时退回内存
 */
const limit = require('../limit');

module.exports = {
  rateLimit: limit.rateLimit,
  init: limit.init,
  close: limit.close,
  driver: limit.driver
};
