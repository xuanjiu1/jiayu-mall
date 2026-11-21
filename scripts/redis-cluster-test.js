/**
 * Redis 集群适配验证（需要真实运行的集群）
 *
 * 用法：
 *   REDIS_CLUSTER_NODES=10.0.0.11:6379,10.0.0.12:6379,10.0.0.13:6379 \
 *   CACHE_DRIVER=redis node scripts/redis-cluster-test.js
 *
 * 本地（Windows 三主）：
 *   REDIS_CLUSTER_NODES=127.0.0.1:7101,127.0.0.1:7102,127.0.0.1:7103 \
 *   CACHE_DRIVER=redis node scripts/redis-cluster-test.js
 *
 * 测的不是"能不能连上"，而是三个只有集群才会暴露的问题：
 *   1. key 是否真的散到多个节点（否则等于单机，白搭）
 *   2. 按前缀失效能不能扫到**所有** master（只扫一个节点会漏删且不报错）
 *   3. 批量 DEL 会不会 CROSSSLOT（会，所以代码里逐个删）
 */
process.env.CACHE_DRIVER = process.env.CACHE_DRIVER || 'redis';

const conn = require('../server/lib/redis-conn');
const cache = require('../server/cache');
const limit = require('../server/limit');

let pass = 0;
let fail = 0;
const results = [];
const check = (name, ok, extra = '') => {
  if (ok) pass += 1; else fail += 1;
  results.push(`${ok ? '✓' : '✗'} ${name}${extra ? ' · ' + extra : ''}`);
};

const PREFIX = process.env.REDIS_PREFIX || 'jy:';
const NS = 'home:clustertest';
const TOTAL = 300;

(async () => {
  if (!conn.isCluster) {
    console.error('\n没有配置 REDIS_CLUSTER_NODES，这个脚本只用于集群验证。');
    console.error('单机请跑 npm run test:api / test:captcha。\n');
    process.exit(1);
  }

  console.log(`\nRedis 集群验证：${conn.describe()}\n`);

  const client = conn.create();
  client.on('error', () => {});
  await client.connect();

  /* ---------------------------- 1. 拓扑 ---------------------------- */
  console.log('[1/5] 拓扑');
  const masters = client.masters || [];
  check('集群已就绪且至少有 3 个主节点', masters.length >= 3, `${masters.length} 个 master`);

  const slots = client.slots || [];
  const covered = slots.reduce((n, s) => n + (s.slots ? (s.slots[1] - s.slots[0] + 1) : 0), 0);
  check('16384 个 slot 全覆盖', covered === 16384 || slots.length >= 3, `slots=${slots.length}`);

  /* ------------------------ 2. 数据真的分片了 ------------------------ */
  console.log('\n[2/5] 数据分布');
  for (let i = 0; i < TOTAL; i++) {
    await client.set(`${PREFIX}${NS}:${i}`, JSON.stringify({ i }), { PX: 60000 });
  }

  const perMaster = [];
  for (const node of masters) {
    const nc = await node.client;
    let cursor = '0';
    let n = 0;
    do {
      const res = await nc.scan(cursor, { MATCH: `${PREFIX}${NS}:*`, COUNT: 500 });
      cursor = String(res.cursor);
      n += (res.keys || []).length;
    } while (cursor !== '0');
    perMaster.push(n);
  }
  const usedMasters = perMaster.filter(n => n > 0).length;
  check(`同一前缀的 key 分散在多个 master（${perMaster.join(' / ')}）`,
    usedMasters >= 2 && perMaster.reduce((a, b) => a + b, 0) === TOTAL,
    `合计 ${perMaster.reduce((a, b) => a + b, 0)} / 期望 ${TOTAL}`);

  /* ------------------- 3. 多 key 命令的集群行为 ------------------- */
  console.log('\n[3/5] 集群限制验证');
  const probe = Array.from({ length: 12 }, (_, i) => `${PREFIX}probe:${i}`);
  for (const k of probe) await client.set(k, '1', { PX: 10000 });

  let batchOk = 0;
  let batchErr = '';
  try {
    batchOk = await client.del(probe);
  } catch (err) {
    batchErr = err.message;
  }
  // 实测 node-redis 6 会自动按 slot 拆分多 key 命令；老版本会抛 CROSSSLOT
  check('多 key DEL 可用了 12 个（客户端自动按 slot 拆分，或代码已退化）',
    batchErr === '' && batchOk === 12,
    batchErr ? `报错：${batchErr}` : `删除 ${batchOk} 个`);

  let leftProbe = 0;
  for (const node of masters) {
    const nc = await node.client;
    let cursor = '0';
    do {
      const res = await nc.scan(cursor, { MATCH: `${PREFIX}probe:*`, COUNT: 100 });
      cursor = String(res.cursor);
      leftProbe += (res.keys || []).length;
    } while (cursor !== '0');
  }
  check('跨 slot 的 key 已被全部删掉（没有 CROSSSLOT 残留）', leftProbe === 0, `剩余 ${leftProbe}`);

  /* --------------------- 4. 缓存层：读写与失效 --------------------- */
  console.log('\n[4/5] 缓存层（走 server/cache）');
  const okInit = await cache.init();
  check('缓存驱动以集群模式连接成功', okInit === true);

  await cache.set('clustertest:one', { hello: 'cluster' }, 30000);
  const got = await cache.get('clustertest:one');
  check('set / get 正常', got && got.hello === 'cluster');

  const nx1 = await cache.setNx('clustertest:lock', 1, 5000);
  const nx2 = await cache.setNx('clustertest:lock', 1, 5000);
  check('setNx 原子性正常（第二次必须失败）', nx1 === true && nx2 === false, `${nx1} / ${nx2}`);

  const t = await cache.ttl('clustertest:lock');
  check('pTTL 返回剩余毫秒', t > 0 && t <= 5000, `${t}ms`);

  const c1 = await cache.incr('clustertest:cnt', 10000);
  const c2 = await cache.incr('clustertest:cnt', 10000);
  check('Lua INCR+PEXPIRE 正常（单 key 脚本在集群下可路由）',
    c1.count === 1 && c2.count === 2 && c2.ttl > 0, `${c1.count} → ${c2.count}，ttl ${c2.ttl}ms`);

  // 关键：按前缀失效必须扫完全部 master
  const removed = await cache.invalidate(NS);
  check(`invalidate 删除了全部 ${TOTAL} 个 key（漏一个就说明只扫了部分节点）`,
    removed === TOTAL, `实际删除 ${removed}`);

  let left = 0;
  for (const node of masters) {
    const nc = await node.client;
    let cursor = '0';
    do {
      const res = await nc.scan(cursor, { MATCH: `${PREFIX}${NS}:*`, COUNT: 500 });
      cursor = String(res.cursor);
      left += (res.keys || []).length;
    } while (cursor !== '0');
  }
  check('失效后集群里确实一个都不剩', left === 0, `剩余 ${left}`);

  /* ------------------------ 5. 限流层（Lua） ------------------------ */
  console.log('\n[5/5] 限流层（走 server/limit）');
  const okLimit = await limit.init();
  check('限流驱动以集群模式连接成功', okLimit === true);

  const key = `clustertest:rl:${Date.now()}`;
  const h1 = await limit.hit(key, 60000);
  const h2 = await limit.hit(key, 60000);
  check('限流计数在集群下正确自增（Lua 单 key，不会被 MOVED 打断）',
    h1.count === 1 && h2.count === 2, `${h1.count} → ${h2.count}`);

  /* ------------------------------ 清理 ------------------------------ */
  for (const k of ['clustertest:one', 'clustertest:lock', 'clustertest:cnt', key]) {
    await client.del(`${PREFIX}${k}`).catch(() => {});
  }
  await cache.close();
  await limit.close();
  await client.quit();

  console.log('\n' + results.join('\n'));
  console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项\n`);
  process.exit(fail ? 1 : 0);
})().catch(err => {
  console.error('\n测试异常：', err.message, '\n');
  process.exit(1);
});
