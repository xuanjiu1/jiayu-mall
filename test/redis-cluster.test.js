/**
 * Redis 集群适配层单测（纯逻辑，不连真实集群）
 *
 * 测的是「集群下最容易写错的两件事」，因为它们都不报错、只表现为"缓存不生效"：
 *   1. 只扫一个节点 → 另外两片的 key 永远删不掉
 *   2. 批量 DEL → CROSSSLOT，异常被 catch 掉后静默失败
 */
const test = require('node:test');
const assert = require('node:assert');

const conn = require('../server/lib/redis-conn');

/* ------------------------------ 节点解析 ------------------------------ */

test('解析集群节点列表：host:port 与 redis:// 前缀都支持', () => {
  const list = conn.parseClusterNodes('10.0.0.11:6379,redis://10.0.0.12:6379');
  assert.deepStrictEqual(list, ['redis://10.0.0.11:6379', 'redis://10.0.0.12:6379']);
});

test('解析时会去空格、去重、忽略空项', () => {
  const list = conn.parseClusterNodes(' 10.0.0.11:6379 , ,10.0.0.11:6379, 10.0.0.12:6379 ');
  assert.strictEqual(list.length, 2);
});

test('空值返回空数组（表示走单机模式）', () => {
  assert.deepStrictEqual(conn.parseClusterNodes(''), []);
  assert.deepStrictEqual(conn.parseClusterNodes(undefined), []);
  assert.deepStrictEqual(conn.parseClusterNodes('   '), []);
});

test('格式错误直接抛错（静默忽略会变成"配了集群却连单机"）', () => {
  assert.throws(() => conn.parseClusterNodes('10.0.0.11'), /格式错误/);
  assert.throws(() => conn.parseClusterNodes('10.0.0.11:abc'), /格式错误/);
});

/* ------------------------------ scanKeys ------------------------------ */

const fakeMaster = batches => {
  const calls = [];
  const client = {
    async scan(cursor, opts) {
      calls.push({ cursor, ...opts });
      const next = Number(cursor) + 1;
      const keys = batches[Number(cursor)] || [];
      return { cursor: next >= batches.length ? '0' : String(next), keys };
    }
  };
  return { node: { client }, calls };
};

test('集群模式：逐 master 扫描，不会被"只扫第一个节点"骗过去', async () => {
  const m1 = fakeMaster([['jy:home:a']]);
  const m2 = fakeMaster([['jy:home:b', 'jy:home:c']]);
  const m3 = fakeMaster([['jy:home:d']]);

  const got = [];
  await conn.scanKeys({ masters: [m1.node, m2.node, m3.node] }, 'jy:home:*', async keys => {
    got.push(...keys);
  }, { cluster: true });

  assert.deepStrictEqual(got.sort(), ['jy:home:a', 'jy:home:b', 'jy:home:c', 'jy:home:d']);
  assert.strictEqual(m1.calls.length, 1);
  assert.strictEqual(m2.calls.length, 1);
  assert.strictEqual(m3.calls.length, 1);
});

test('集群模式：master.client 是 Promise 时也能用（不同版本行为不同）', async () => {
  const m = fakeMaster([['jy:home:x']]);
  const got = [];
  await conn.scanKeys({ masters: [{ client: Promise.resolve(m.node.client) }] }, 'jy:home:*', async keys => {
    got.push(...keys);
  }, { cluster: true });
  assert.deepStrictEqual(got, ['jy:home:x']);
});

test('集群模式：拓扑未就绪时抛错，而不是悄悄返回 0', async () => {
  await assert.rejects(
    () => conn.scanKeys({ masters: [] }, 'jy:*', async () => {}, { cluster: true }),
    /拓扑尚未就绪/
  );
});

test('单机模式：走 scanIterator，且正确处理"每次 yield 一批"', async () => {
  const fake = {
    async *scanIterator() {
      yield ['jy:home:1', 'jy:home:2'];
      yield ['jy:home:3'];
    }
  };
  const got = [];
  await conn.scanKeys(fake, 'jy:home:*', async keys => { got.push(...keys); }, { cluster: false });
  assert.deepStrictEqual(got, ['jy:home:1', 'jy:home:2', 'jy:home:3']);
});

test('单机模式：超过 500 个 key 会分多批回调', async () => {
  const all = Array.from({ length: 1200 }, (_, i) => `jy:home:${i}`);
  const fake = {
    async *scanIterator() {
      for (let i = 0; i < all.length; i += 200) yield all.slice(i, i + 200);
    }
  };
  const batches = [];
  await conn.scanKeys(fake, 'jy:home:*', async keys => { batches.push(keys.length); }, { cluster: false });
  assert.deepStrictEqual(batches, [500, 500, 200]);
});

/* ------------------------------ delKeys ------------------------------ */

test('集群模式：批量 DEL 一次发出，由客户端按 slot 拆分（实测 node-redis 6 支持）', async () => {
  const calls = [];
  const fake = { async del(arg) { calls.push(arg); return Array.isArray(arg) ? arg.length : 1; } };

  const n = await conn.delKeys(fake, ['jy:a', 'jy:b', 'jy:c'], { cluster: true });

  assert.strictEqual(n, 3);
  assert.strictEqual(calls.length, 1, '应该只发一次命令，而不是逐个发');
  assert.ok(Array.isArray(calls[0]), '参数应为数组');
});

test('集群模式：客户端报 CROSSSLOT 时退化为逐个删（兼容老版本客户端）', async () => {
  const calls = [];
  const fake = {
    async del(arg) {
      calls.push(arg);
      if (Array.isArray(arg)) {
        const e = new Error("CROSSSLOT Keys in request don't hash to the same slot");
        throw e;
      }
      return 1;
    }
  };

  const n = await conn.delKeys(fake, ['jy:a', 'jy:b', 'jy:c'], { cluster: true });

  assert.strictEqual(n, 3);
  assert.strictEqual(calls.length, 4, '1 次批量失败 + 3 次单个成功');
  assert.ok(calls.slice(1).every(c => typeof c === 'string'));
});

test('集群模式：退化路径里单个删失败不影响其他 key，计数准确', async () => {
  const fake = {
    async del(arg) {
      if (Array.isArray(arg)) throw new Error('CROSSSLOT ... same slot');
      if (arg === 'jy:bad') throw new Error('boom');
      return 1;
    }
  };
  const n = await conn.delKeys(fake, ['jy:ok1', 'jy:bad', 'jy:ok2'], { cluster: true });
  assert.strictEqual(n, 2);
});

test('非 CROSSSLOT 的异常必须原样抛出（不能被"退化"掩盖）', async () => {
  const fake = { async del() { throw new Error('connection lost'); } };
  await assert.rejects(
    () => conn.delKeys(fake, ['jy:a'], { cluster: true }),
    /connection lost/
  );
});

test('单机模式：一次 DEL 传数组', async () => {
  let passed = null;
  const fake = { async del(arg) { passed = arg; return arg.length; } };
  const n = await conn.delKeys(fake, ['jy:a', 'jy:b'], { cluster: false });
  assert.deepStrictEqual(passed, ['jy:a', 'jy:b']);
  assert.strictEqual(n, 2);
});

test('空数组不发起任何命令', async () => {
  let called = false;
  const fake = { async del() { called = true; return 0; } };
  assert.strictEqual(await conn.delKeys(fake, [], { cluster: true }), 0);
  assert.strictEqual(called, false);
});

test('退化路径并发有上限（避免把连接池打满）', async () => {
  let peak = 0;
  let running = 0;
  const fake = {
    async del(arg) {
      if (Array.isArray(arg)) throw new Error('CROSSSLOT');
      running += 1;
      peak = Math.max(peak, running);
      await new Promise(r => setTimeout(r, 1));
      running -= 1;
      return 1;
    }
  };
  const keys = Array.from({ length: 100 }, (_, i) => `jy:k:${i}`);
  const n = await conn.delKeys(fake, keys, { cluster: true });
  assert.strictEqual(n, 100);
  assert.ok(peak <= 32, `并发峰值 ${peak} 超过了 32`);
});
