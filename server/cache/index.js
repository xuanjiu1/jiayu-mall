/**
 * 缓存入口：按环境变量选择驱动
 *
 *   CACHE_DRIVER=memory（默认）  单进程内存，重启即失效
 *   CACHE_DRIVER=redis           多实例共享；连不上会自动降级，不影响可用性
 *   REDIS_URL=redis://host:6379
 *
 * 业务代码只 import 这里，不关心底层是内存还是 Redis。
 */
const useRedis = (process.env.CACHE_DRIVER || 'memory').toLowerCase() === 'redis';
const driver = useRedis ? require('./redis') : require('./memory');

const init = driver.init || (async () => true);
const get = driver.get;
const set = driver.set;
const del = driver.del;
const cachedAsync = driver.cachedAsync;
const invalidate = driver.invalidate;
const close = driver.close;

/**
 * 验证码需要的三个原子原语。
 * 放在缓存层而不是验证码模块里：它们本质是「带过期的状态存储」，
 * 而且必须和缓存走同一个驱动，否则多实例部署时会出现 A 发码 B 验不了。
 */
const setNx = driver.setNx;
const ttl = driver.ttl;
const incr = driver.incr;
const healthy = driver.healthy || (() => true);

module.exports = {
  init, get, set, del, cachedAsync, invalidate, close,
  setNx, ttl, incr, healthy,
  driver: driver.driver
};
