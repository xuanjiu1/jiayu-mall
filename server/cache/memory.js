/**
 * 内存缓存驱动（默认）
 * 单机够用；多实例部署时各进程各一份，会出现缓存不一致 —— 那种场景换 Redis。
 */
const store = new Map();
const inflight = new Map();

async function get(key) {
  const hit = store.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= hit.ttl) {
    store.delete(key);
    return null;
  }
  return hit.value;
}

async function set(key, value, ttlMs) {
  store.set(key, { at: Date.now(), value, ttl: ttlMs });
}

/** 带 inflight 去重的读穿：并发请求只打一次源 */
async function cachedAsync(key, ttlMs, producer) {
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
  store.delete(key);
}

/* --------------------------- 验证码需要的原子原语 --------------------------- */
/* 内存驱动天然没有并发写竞争（单线程），所以这几件事都只是简单的 Map 操作。
 * 接口签名与 Redis 驱动保持一致，业务层才不用关心底下是哪个。 */

let writes = 0;

/** 仅当不存在时写入，成功返回 true */
async function setNx(key, value, ttlMs) {
  const hit = await get(key);
  if (hit !== null) return false;
  store.set(key, { at: Date.now(), value, ttl: ttlMs });
  return true;
}

/** 剩余有效期（毫秒），0 表示已失效 */
async function ttl(key) {
  const hit = store.get(key);
  if (!hit) return 0;
  const left = hit.ttl - (Date.now() - hit.at);
  if (left <= 0) { store.delete(key); return 0; }
  return left;
}

/**
 * 固定窗口计数，首次写入时设定窗口长度。
 * 值直接存成数字（不是对象），这样 get(key) 读到的就是计数本身 ——
 * 与 Redis 的 INCR 语义一致（INCR 后再 GET 拿到的就是整数值）。
 * 两边不一致的话，同一段业务代码在 memory 和 redis 下行为会不同，最难查。
 */
async function incr(key, windowMs) {
  const now = Date.now();
  const hit = store.get(key);

  // 每写 5000 次扫一遍过期项，避免长期运行后 Map 无限增长（O(n) 摊薄到 5000 次里）
  if (++writes > 5000) {
    writes = 0;
    for (const [k, v] of store) if (now - v.at >= v.ttl) store.delete(k);
  }

  if (!hit || now - hit.at >= hit.ttl) {
    store.set(key, { at: now, value: 1, ttl: windowMs });
    return { count: 1, ttl: windowMs };
  }

  hit.value = Number(hit.value) + 1;
  return { count: hit.value, ttl: Math.max(0, hit.ttl - (now - hit.at)) };
}

/** 内存驱动永远「可用」 */
const healthy = () => true;

/** 按前缀失效（首页聚合改一处就能整体失效） */
async function invalidate(prefix) {
  if (!prefix) { store.clear(); return 0; }
  let n = 0;
  for (const k of [...store.keys()]) {
    if (k.startsWith(prefix)) { store.delete(k); n++; }
  }
  return n;
}

async function close() { /* 内存驱动无需关闭 */ }

module.exports = {
  get, set, cachedAsync, del, invalidate, close,
  setNx, ttl, incr, healthy,
  driver: 'memory'
};
