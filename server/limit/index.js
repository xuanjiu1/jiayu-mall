/**
 * 限流入口：按环境变量选择驱动
 *
 *   CACHE_DRIVER=memory（默认）  进程内计数，单实例有效
 *   CACHE_DRIVER=redis           多实例共享计数；Redis 不可用时退回进程内限流
 *
 * 复用 CACHE_DRIVER 而不是单独加一个开关：
 * 缓存在哪、限流就该在哪，两者共用同一个 Redis 连接配置，少一个变量少一处配错。
 */
const useRedis = (process.env.CACHE_DRIVER || 'memory').toLowerCase() === 'redis';
const driver = useRedis ? require('./redis') : require('./memory');

const init = driver.init || (async () => true);
const close = driver.close || (async () => {});

/**
 * 生成限流中间件
 * @param {object}   opts
 * @param {number}   [opts.windowMs] 窗口长度
 * @param {number}   [opts.max]      窗口内允许次数
 * @param {string}   [opts.message]  超限提示
 * @param {Function} [opts.keyOf]    自定义限流维度（默认 IP）
 */
function rateLimit({ windowMs = 60000, max = 30, message = '操作过于频繁，请稍后再试', keyOf } = {}) {
  return async (req, res, next) => {
    try {
      // keyOf 可把维度细化到账号，避免同一出口 IP 下不同账号互相影响
      const key = `${keyOf ? keyOf(req) : req.ip}|${req.baseUrl}${req.path}`;
      const { count, ttl } = await driver.hit(key, windowMs);

      if (count > max) {
        res.set('Retry-After', String(Math.max(1, Math.ceil(ttl / 1000))));
        return res.status(429).json({ code: 429, message });
      }
      next();
    } catch (err) {
      // 限流器自身故障不能拖垮业务：记日志后放行
      console.error('[limit] 计数失败，本次放行', err.message);
      next();
    }
  };
}

// hit 透传出来是给测试与运维脚本用的：验证"计数是否真的在共享 Redis 上"
module.exports = { rateLimit, init, close, hit: driver.hit, driver: driver.driver };
