/**
 * Redis 连接工厂：单机 / 哨兵 / 集群 的统一入口
 *
 * 为什么单独抽出来：
 *   缓存（cache/redis.js）和限流（limit/redis.js）各自建连接，但"怎么连"必须一致 ——
 *   否则很容易出现"缓存连上了集群、限流还连单机"这种半截状态，
 *   表现是限流计数全打进一个节点的 slot，报 MOVED 后静默降级。
 *
 * 三种拓扑全收敛在这里，业务侧只看到 `create()`。优先级（配了哪个用哪个）：
 *   REDIS_SENTINELS        → 哨兵，host:port 列表，客户端先问哨兵"谁是主"再连（本项目默认）
 *   REDIS_CLUSTER_NODES    → 集群，host:port 列表，数据分片到多个主
 *   REDIS_URL              → 单机/主从（最后兜底）
 *
 * 哨兵的差异：客户端不能直接连数据节点，必须先问哨兵当前主库地址；
 *   主库挂了、哨兵完成选主之后，客户端要能自动跟到新主 —— 这部分由 createSentinel 负责，
 *   业务侧拿到的对象和普通 client 一样能用命令、scanIterator 和事件（error/ready）。
 *
 * 集群下有两个必须特殊处理的地方（都在本文件里解决）：
 *   1. 没有 scanIterator —— 客户端不在顶层提供，只能逐 master 扫
 *   2. 多 key 命令要求同 slot —— 批量 DEL 会报 CROSSSLOT，必须逐个删
 */
const { createClient, createCluster, createSentinel } = require('redis');

const URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';

/** 数据节点的密码（哨兵模式下用它连主/从；单机模式密码通常写在 URL 里） */
const PASSWORD = process.env.REDIS_PASSWORD || '';
/** 哨兵自身的密码，没单独配就跟数据节点用同一个 */
const SENTINEL_PASSWORD = process.env.REDIS_SENTINEL_PASSWORD || PASSWORD;
/** 哨兵里这套主从叫什么名字，必须和 sentinel.conf 里的 monitor 名一致 */
const SENTINEL_NAME = process.env.REDIS_SENTINEL_NAME || 'mall-master';

/**
 * 解析 host:port 列表（集群与哨兵共用同一套格式）。
 * 格式错误直接抛：静默忽略会变成"配了集群却连了单机"，最难查。
 */
function parseEndpointList(raw, envName) {
  if (!raw || !String(raw).trim()) return [];
  const out = [];
  const seen = new Set();

  for (const item of String(raw).split(',')) {
    const spec = item.trim();
    if (!spec) continue;

    const m = /^(?:rediss?:\/\/)?([\w.\-[\]]+):(\d+)$/.exec(spec);
    if (!m) throw new Error(`${envName} 格式错误：「${spec}」，应为 host:port`);

    const node = { host: m[1], port: Number(m[2]) };
    const key = `${node.host}:${node.port}`;
    if (seen.has(key)) continue;      // 去重：同一个节点写两遍会让客户端重复建连
    seen.add(key);
    out.push(node);
  }
  return out;
}

/**
 * 集群节点列表。返回 `redis://host:port` 字符串数组 —— 这个形状被
 * scripts/redis-cluster-test.js 和健康检查（clusterUrls.length）依赖，不要改。
 */
function parseClusterNodes(raw) {
  return parseEndpointList(raw, 'REDIS_CLUSTER_NODES').map(n => `redis://${n.host}:${n.port}`);
}

/** 哨兵节点列表，返回 { host, port } 数组（createSentinel 要这个形状） */
function parseSentinels(raw) {
  return parseEndpointList(raw, 'REDIS_SENTINELS');
}

const CLUSTER_URLS = parseClusterNodes(process.env.REDIS_CLUSTER_NODES);
const SENTINELS = parseSentinels(process.env.REDIS_SENTINELS);
const isCluster = CLUSTER_URLS.length > 0;
const isSentinel = SENTINELS.length > 0;

const SOCKET_OPTIONS = {
  connectTimeout: 3000,
  // 首次最多重试 3 次就放弃降级，避免启动被拖住
  reconnectStrategy: retries => (retries > 3 ? new Error('重连次数超限') : Math.min(retries * 300, 2000))
};

/** 按环境变量创建客户端（哨兵 / 集群 / 单机），调用方不需要关心区别 */
function create() {
  if (isSentinel) {
    // 哨兵模式：客户端先连哨兵问出当前主库，主从切换后自动跟到新主。
    // 返回对象同样支持命令、scanIterator 与 error/ready 事件，
    // 所以缓存和限流的代码一行都不用改。
    return createSentinel({
      name: SENTINEL_NAME,
      sentinelRootNodes: SENTINELS,
      // 数据节点（主/从）的连接参数
      nodeClientOptions: {
        RESP: 2,
        socket: SOCKET_OPTIONS,
        ...(PASSWORD ? { password: PASSWORD } : {})
      },
      // 哨兵自己也可能设了 requirepass（与数据节点密码可以不同）
      sentinelClientOptions: {
        socket: SOCKET_OPTIONS,
        ...(SENTINEL_PASSWORD ? { password: SENTINEL_PASSWORD } : {})
      }
    });
  }

  if (isCluster) {
    return createCluster({
      rootNodes: CLUSTER_URLS.map(url => ({ url })),
      // 与单机保持一致：Redis 5.x 不支持 RESP3 的 HELLO，锁 RESP2 可兼容 5/6/7
      RESP: 2,
      socket: SOCKET_OPTIONS
    });
  }

  return createClient({ url: URL, RESP: 2, socket: SOCKET_OPTIONS });
}

/** 当前拓扑：sentinel / cluster / single —— 健康检查按这个上报 */
const topology = () => (isSentinel ? 'sentinel' : isCluster ? 'cluster' : 'single');

/** 日志用：显示连的是哪种拓扑、几个节点，排障时一眼看出 */
const describe = () => {
  if (isSentinel) {
    return `哨兵 ${SENTINELS.length} 个（${SENTINELS.map(n => `${n.host}:${n.port}`).join(', ')}）监控 ${SENTINEL_NAME}`;
  }
  if (isCluster) {
    return `集群 ${CLUSTER_URLS.length} 节点（${CLUSTER_URLS.map(u => u.replace('redis://', '')).join(', ')}）`;
  }
  return URL;
};

/**
 * 按 pattern 扫描并逐批交给回调。
 *
 * 单机：直接用 scanIterator（它 yield 的是一批 key 的数组，不是单个 key）。
 * 集群：客户端顶层**没有** scanIterator，必须拿每个 master 的内部连接各扫一遍；
 *       只扫一个节点会漏掉另外两片的数据 —— 失效不干净，且不报错。
 */
async function scanKeys(client, pattern, onBatch, { cluster = isCluster } = {}) {
  // 攒到 500 个就交出去：批量太小往返多，太大占内存且拉长单次阻塞
  const FLUSH_AT = 500;
  let batch = [];

  const push = async keys => {
    for (const key of keys) {
      batch.push(key);
      if (batch.length >= FLUSH_AT) {
        const chunk = batch;
        batch = [];
        await onBatch(chunk);
      }
    }
  };

  if (!cluster) {
    for await (const keys of client.scanIterator({ MATCH: pattern, COUNT: 200 })) {
      await push(keys);
    }
    if (batch.length) await onBatch(batch);
    return;
  }

  let masters = [];
  try { masters = client.masters || []; } catch { masters = []; }
  if (!masters.length) throw new Error('集群拓扑尚未就绪（client.masters 为空），本次失效跳过');

  for (const node of masters) {
    // master.client 可能是 client 实例，也可能是 Promise（不同版本行为不同）
    const nc = await node.client;
    if (!nc || typeof nc.scan !== 'function') continue;

    let cursor = '0';
    do {
      const res = await nc.scan(cursor, { MATCH: pattern, COUNT: 200 });
      cursor = String(res.cursor);
      await push(res.keys || []);
    } while (cursor !== '0');
  }

  if (batch.length) await onBatch(batch);
}

let fallbackWarned = false;

/**
 * 删除一批 key。
 *
 * 关键实测结论（node-redis 6.3 + Redis 5 三主集群）：
 *   集群客户端会**自动按 hash slot 拆分**多 key 命令（DEL / MGET / MSET），
 *   再把各分片的结果合并返回。所以这里不需要手写"逐个删"，
 *   一次 `del(keys)` 传数组就行 —— 500 个 key 只产生「slot 数量」次往返，而不是 500 次。
 *
 * 但仍然保留退化路径：这个能力依赖客户端版本，老版本会直接抛
 * CROSSSLOT（多 key 必须同 slot）。抓到它再逐个删，代价只发生在首次。
 * 不写 try/catch 的话，换客户端版本会变成"缓存失效静默失败"——
 * 用户继续看到旧价格，日志里只有一行 warn。
 */
async function delKeys(client, keys, { cluster = isCluster } = {}) {
  if (!keys.length) return 0;

  try {
    return Number(await client.del(keys)) || 0;
  } catch (err) {
    const crossSlot = /CROSSSLOT|same slot/i.test(String(err.message));
    if (!cluster || !crossSlot) throw err;

    if (!fallbackWarned) {
      fallbackWarned = true;
      console.warn('[redis] 集群客户端未自动拆分多 key 命令，退化为逐个删除');
    }

    const CONCURRENCY = 32;
    let removed = 0;
    for (let i = 0; i < keys.length; i += CONCURRENCY) {
      const slice = keys.slice(i, i + CONCURRENCY);
      const results = await Promise.all(slice.map(k => client.del(k).catch(() => 0)));
      for (const n of results) removed += Number(n) || 0;
    }
    return removed;
  }
}

module.exports = {
  create,
  describe,
  topology,
  parseClusterNodes,
  parseSentinels,
  scanKeys,
  delKeys,
  isCluster,
  isSentinel,
  clusterUrls: CLUSTER_URLS,
  sentinels: SENTINELS,
  sentinelName: SENTINEL_NAME
};
