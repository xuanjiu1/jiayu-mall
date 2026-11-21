/**
 * 哨兵拓扑的解析与优先级
 *
 * 逻辑很简单，但错一处就会变成"配了哨兵却连了单机"，最难查 —— 所以单独钉住。
 * 这里只测纯函数和模块级判定，不连真哨兵（真集群/真哨兵的验证在 scripts/ 里）。
 */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const CONN_PATH = path.resolve(__dirname, '../server/lib/redis-conn.js');

const KEYS = [
  'REDIS_URL', 'REDIS_SENTINELS', 'REDIS_CLUSTER_NODES',
  'REDIS_SENTINEL_NAME', 'REDIS_PASSWORD', 'REDIS_SENTINEL_PASSWORD'
];

/** 用指定环境重新加载模块（redis-conn 在 require 时就把拓扑判定算好了） */
function loadWith(env) {
  const saved = {};
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, env);

  delete require.cache[require.resolve(CONN_PATH)];
  const conn = require(CONN_PATH);

  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  return conn;
}

test('parseSentinels：正常列表解析成 { host, port }', () => {
  const conn = loadWith({});
  const list = conn.parseSentinels('10.0.0.11:26379,10.0.0.12:26379');
  assert.deepStrictEqual(list, [
    { host: '10.0.0.11', port: 26379 },
    { host: '10.0.0.12', port: 26379 }
  ]);
});

test('parseSentinels：允许带 redis:// 前缀', () => {
  const conn = loadWith({});
  assert.deepStrictEqual(conn.parseSentinels('redis://10.0.0.11:26379'), [
    { host: '10.0.0.11', port: 26379 }
  ]);
});

test('parseSentinels：去重与空白容错', () => {
  const conn = loadWith({});
  const list = conn.parseSentinels(' 10.0.0.11:26379 , ,10.0.0.11:26379, 10.0.0.12:26379 ');
  assert.strictEqual(list.length, 2);
});

test('parseSentinels：空值返回空数组', () => {
  const conn = loadWith({});
  assert.deepStrictEqual(conn.parseSentinels(''), []);
  assert.deepStrictEqual(conn.parseSentinels(undefined), []);
  assert.deepStrictEqual(conn.parseSentinels('   '), []);
});

test('parseSentinels：格式错误直接抛，且错误信息带变量名', () => {
  const conn = loadWith({});
  assert.throws(() => conn.parseSentinels('10.0.0.11'), /REDIS_SENTINELS 格式错误/);
  assert.throws(() => conn.parseSentinels('10.0.0.11:abc'), /REDIS_SENTINELS 格式错误/);
});

test('parseClusterNodes 的返回形状没被重构改坏（字符串 URL 数组）', () => {
  const conn = loadWith({});
  assert.deepStrictEqual(conn.parseClusterNodes('10.0.0.11:6379,10.0.0.12:6379'), [
    'redis://10.0.0.11:6379',
    'redis://10.0.0.12:6379'
  ]);
});

test('拓扑优先级：哨兵 > 集群 > 单机', () => {
  const both = loadWith({
    REDIS_SENTINELS: '10.0.0.11:26379',
    REDIS_CLUSTER_NODES: '10.0.0.11:6379'
  });
  assert.strictEqual(both.topology(), 'sentinel');
  assert.strictEqual(both.isSentinel, true);
  assert.strictEqual(both.isCluster, true);   // 两个标记都为真，但 create() 先看哨兵

  const clusterOnly = loadWith({ REDIS_CLUSTER_NODES: '10.0.0.11:6379' });
  assert.strictEqual(clusterOnly.topology(), 'cluster');
  assert.strictEqual(clusterOnly.isSentinel, false);

  const single = loadWith({ REDIS_URL: 'redis://127.0.0.1:6379' });
  assert.strictEqual(single.topology(), 'single');
});

test('哨兵名字默认 mall-master，可用环境变量覆盖', () => {
  assert.strictEqual(loadWith({ REDIS_SENTINELS: '10.0.0.11:26379' }).sentinelName, 'mall-master');
  assert.strictEqual(
    loadWith({ REDIS_SENTINELS: '10.0.0.11:26379', REDIS_SENTINEL_NAME: 'jy-master' }).sentinelName,
    'jy-master'
  );
});

test('describe() 能区分三种拓扑', () => {
  assert.match(loadWith({ REDIS_SENTINELS: '10.0.0.11:26379' }).describe(), /哨兵 1 个/);
  assert.match(loadWith({ REDIS_CLUSTER_NODES: '10.0.0.11:6379' }).describe(), /集群 1 节点/);
  assert.match(loadWith({ REDIS_URL: 'redis://1.2.3.4:6379' }).describe(), /1\.2\.3\.4:6379/);
});
