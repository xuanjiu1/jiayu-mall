/**
 * Redis 限流
 *
 * 为什么必须用 Lua：
 *   INCR 和 PEXPIRE 是两条命令，如果中间进程崩了或网络断了，
 *   key 会永远不过期 —— 那个 IP 就被永久封禁了。
 *   用脚本把两步包成一次原子操作，Redis 保证脚本执行期间不被其他命令打断。
 *
 * 降级策略：
 *   Redis 不可用时**退回进程内限流**，而不是放行。
 *   放行意味着登录接口在 Redis 挂掉时完全失去保护（可被爆破）；
 *   退回内存虽然多实例下不精确，但单实例仍然有效，是更好的折中。
 */
const conn = require('../lib/redis-conn');
const memory = require('./memory');

const PREFIX = process.env.REDIS_PREFIX || 'jy:';

// KEYS[1]=计数键  ARGV[1]=窗口毫秒
// 返回 {当前计数, 剩余毫秒}
const SCRIPT = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  -- 极端情况：key 没有过期时间（例如上次写入被中断），补一个窗口
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {c, ttl}
`;

let client = null;
let connecting = null;
let degraded = false;
let lastRetry = 0;
const RETRY_INTERVAL = 30000;

const fullKey = key => PREFIX + 'rl:' + key;

async function connect() {
  if (client?.isReady) return client;
  if (connecting) return connecting;

  if (client) {
    try { await client.disconnect(); } catch { /* 已断开 */ }
    client = null;
  }

  connecting = (async () => {
    // 与缓存驱动共用同一个工厂：集群/单机由环境变量决定，这里不需要判断
    const c = conn.create();
    c.on('error', () => { degraded = true; });
    c.on('ready', () => { degraded = false; });
    await c.connect();
    client = c;
    return c;
  })();

  try {
    return await connecting;
  } catch {
    degraded = true;
    throw new Error('redis unavailable');
  } finally {
    connecting = null;
  }
}

async function init() {
  try {
    const ok = await Promise.race([
      (async () => { const c = await connect(); await c.ping(); return true; })(),
      new Promise(r => setTimeout(() => r('timeout'), 3000))
    ]);
    if (ok === true) {
      console.log(`[limit] Redis 限流已启用：${conn.describe()}`);
      return true;
    }
    degraded = true;
    return false;
  } catch {
    degraded = true;
    console.warn(`[limit] Redis 不可用（${conn.describe()}），限流降级为进程内计数`);
    return false;
  }
}

async function tryRecover() {
  const now = Date.now();
  if (now - lastRetry < RETRY_INTERVAL) return false;
  lastRetry = now;
  try {
    const c = await connect();
    await c.ping();
    degraded = false;
    console.log('[limit] Redis 限流已恢复');
    return true;
  } catch {
    return false;
  }
}

async function hit(key, windowMs) {
  if (degraded) {
    await tryRecover();
    if (degraded) return memory.hit(key, windowMs);
  }

  try {
    const c = await connect();
    const [count, ttl] = await c.eval(SCRIPT, {
      keys: [fullKey(key)],
      arguments: [String(windowMs)]
    });
    return { count: Number(count), ttl: Number(ttl) };
  } catch {
    degraded = true;
    console.warn('[limit] Redis 计数失败，本次降级为进程内限流');
    return memory.hit(key, windowMs);
  }
}

async function close() {
  if (!client) return;
  try { await client.quit(); } catch { /* ignore */ }
  client = null;
}

module.exports = { init, hit, close, driver: 'redis' };
