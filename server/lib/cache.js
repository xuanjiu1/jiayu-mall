/**
 * 缓存门面：转发到 server/cache/ 下的具体驱动
 *
 * 保留这个文件是为了不改动已有 import（routes 里统一 require('../lib/cache')）。
 * 真正的实现见：
 *   server/cache/memory.js  单机内存（默认）
 *   server/cache/redis.js   多实例共享，连不上自动降级
 */
const cache = require('../cache');

module.exports = {
  init: cache.init,
  get: cache.get,
  set: cache.set,
  del: cache.del,
  cachedAsync: cache.cachedAsync,
  invalidate: cache.invalidate,
  close: cache.close,
  driver: cache.driver
};
