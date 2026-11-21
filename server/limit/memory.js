/**
 * 内存限流（默认驱动）
 * 单实例有效；多实例部署时每个进程各算各的，需切到 Redis 驱动。
 */
const buckets = new Map();

/**
 * 记一次访问
 * @returns {{count:number, ttl:number}} ttl 为当前窗口剩余毫秒
 */
function hit(key, windowMs) {
  const now = Date.now();
  const item = buckets.get(key);

  if (!item || now - item.start > windowMs) {
    buckets.set(key, { start: now, count: 1 });
    return { count: 1, ttl: windowMs };
  }

  item.count += 1;
  return { count: item.count, ttl: Math.max(0, item.start + windowMs - now) };
}

/** 定期清理过期桶，避免长时间运行内存增长 */
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of buckets) if (now - v.start > 600000) buckets.delete(k);
}, 600000).unref();

module.exports = { hit, driver: 'memory' };
