/**
 * Redis 缓存驱动
 *
 * 设计原则：缓存是加速层，不是关键路径。
 *   Redis 连不上时不能让整个商城挂掉 —— 这里降级为「直接查源、不缓存」，
 *   并每 10 秒尝试重连，恢复后自动回到缓存模式。
 *
 * Key 约定：jy:<业务>:<维度>，用 SCAN 按前缀失效，不用 KEYS（会阻塞 Redis）。
 *
 * 拓扑：单机 / 集群都支持。连接方式统一由 lib/redis-conn 决定，
 * 本文件只处理缓存的读写与失效语义（集群下失效要逐 master 扫、逐 key 删）。
 */
const conn = require('../lib/redis-conn');

const PREFIX = process.env.REDIS_PREFIX || 'jy:';

let client = null;
let connecting = null;
let degraded = false;
let lastWarn = 0;

const inflight = new Map();
const fullKey = key => PREFIX + key;

function warnOnce(msg) {
  const now = Date.now();
  if (now - lastWarn < 60000) return;   // 每分钟最多告警一次，避免刷屏
  lastWarn = now;
  console.warn(`[cache] ${msg}，已降级为直连数据库（不影响功能，只是慢一些）`);
}

async function connect() {
  if (client?.isReady) return client;
  if (connecting) return connecting;

  // 上次断线留下的 client 已不可用，必须丢弃重建，
  // 否则会一直复用一个已关闭的连接，缓存永远恢复不了。
  if (client) {
    try { await client.disconnect(); } catch { /* 已断开 */ }
    client = null;
  }

  connecting = (async () => {
    const c = conn.create();
    c.on('error', err => {
      degraded = true;
      warnOnce(`Redis 错误：${err.message}`);
    });
    c.on('ready', () => {
      if (degraded) console.log('[cache] Redis 已恢复，重新启用缓存');
      degraded = false;
    });
    await c.connect();
    client = c;
    return c;
  })();

  try {
    return await connecting;
  } catch (err) {
    degraded = true;
    warnOnce(`Redis 连接失败（${conn.describe()}）：${err.message}`);
    throw err;
  } finally {
    connecting = null;
  }
}

/**
 * 启动时尝试连接。
 * 最多等 3 秒：Redis 挂了不能拖住整个服务启动，降级即可。
 */
async function init() {
  try {
    const ok = await Promise.race([
      (async () => { const c = await connect(); await c.ping(); return true; })(),
      new Promise(resolve => setTimeout(() => resolve('timeout'), 3000))
    ]);
    if (ok === true) {
      console.log(`[cache] Redis 已连接：${conn.describe()}`);
      return true;
    }
    degraded = true;
    warnOnce('Redis 连接超时');
    return false;
  } catch {
    degraded = true;
    return false;
  }
}

async function get(key) {
  if (degraded) return null;
  try {
    const c = await connect();
    const raw = await c.get(fullKey(key));
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

async function set(key, value, ttlMs) {
  if (degraded) return;
  try {
    const c = await connect();
    await c.set(fullKey(key), JSON.stringify(value), { PX: Math.max(1000, ttlMs) });
  } catch { /* 缓存写失败不影响主流程 */ }
}

const RETRY_INTERVAL = 30000;
let lastRetry = 0;

/**
 * 降级期间定期重试。
 * 没有这一步的话，Redis 重启后应用会一直停留在「直连数据库」，
 * 看起来能用但性能再也回不到缓存状态 —— 线上很难发现。
 */
async function tryRecover() {
  const now = Date.now();
  if (now - lastRetry < RETRY_INTERVAL) return false;
  lastRetry = now;
  try {
    const c = await connect();
    await c.ping();
    degraded = false;
    console.log('[cache] Redis 已恢复，重新启用缓存');
    return true;
  } catch {
    return false;
  }
}

/** 读穿 + inflight 去重：同一 key 并发只有一次回源 */
async function cachedAsync(key, ttlMs, producer) {
  if (degraded) {
    await tryRecover();
    if (degraded) return producer();
  }

  const hit = await get(key);
  if (hit !== null) return hit;

  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    try {
      const value = await producer();
      await set(key, value, ttlMs);
      return value;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, task);
  return task;
}

async function del(key) {
  if (degraded) return 0;
  try {
    const c = await connect();
    return await c.del(fullKey(key));
  } catch {
    return 0;
  }
}

/**
 * 按前缀失效。
 * 用 SCAN 而不是 KEYS：KEYS 会遍历整个 keyspace 并阻塞 Redis，
 * 生产环境一次 KEYS * 就可能让整个实例卡住几百毫秒。
 *
 * 集群下有两处必须走 redis-conn 的封装（原因见那里）：
 *   1. 客户端顶层没有 scanIterator，要逐 master 扫（只扫一个节点会漏删，且不报错）
 *   2. 批量 DEL 由客户端按 slot 拆分；老版本客户端会报 CROSSSLOT，封装里有退化路径
 */
async function invalidate(prefix) {
  if (degraded) return 0;
  try {
    const c = await connect();
    const pattern = fullKey(prefix || '') + '*';

    let total = 0;
    await conn.scanKeys(c, pattern, async batch => {
      total += await conn.delKeys(c, batch);
    });
    return total;
  } catch (err) {
    // 失效失败不能静默：否则会长时间给用户看旧价格
    console.warn('[cache] 缓存失效失败：', err.message);
    return 0;
  }
}

/**
 * 原子计数：INCR + PEXPIRE 一次执行完。
 *
 * 为什么不用「先 get 再 set」：两步之间进程崩了或网络断了，
 * key 会永远不过期 —— 短信验证码的日限额就变成永久封禁。
 */
const INCR_SCRIPT = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {c, ttl}
`;

/** 原子「仅当不存在时写入」：短信 60 秒间隔锁靠它，避免并发重复发送 */
async function setNx(key, value, ttlMs) {
  if (degraded) return false;
  try {
    const c = await connect();
    const r = await c.set(fullKey(key), JSON.stringify(value), {
      NX: true,
      PX: Math.max(1000, ttlMs)
    });
    return r === 'OK';
  } catch {
    return false;
  }
}

/** 剩余有效期（毫秒）：-2 不存在 / -1 无过期时间，这里统一转成 0 表示「已失效」 */
async function ttl(key) {
  if (degraded) return 0;
  try {
    const c = await connect();
    const ms = await c.pTTL(fullKey(key));
    return ms > 0 ? ms : 0;
  } catch {
    return 0;
  }
}

async function incr(key, windowMs) {
  if (degraded) await tryRecover();
  if (degraded) return null;

  try {
    const c = await connect();
    const [count, ms] = await c.eval(INCR_SCRIPT, {
      keys: [fullKey(key)],
      arguments: [String(windowMs)]
    });
    return { count: Number(count), ttl: Number(ms) };
  } catch {
    degraded = true;
    return null;
  }
}

/** 缓存后端是否可用。验证码要靠它决定「降级放行」还是「直接拒绝」 */
const healthy = () => !degraded;

async function close() {
  if (!client) return;
  try { await client.quit(); } catch { /* 已断开 */ }
  client = null;
}

module.exports = {
  init, get, set, del, cachedAsync, invalidate, close,
  setNx, ttl, incr, healthy,
  driver: 'redis'
};
