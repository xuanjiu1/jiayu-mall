/**
 * 订单号生成与冲突重试
 *
 * 这组用例不是「锦上添花」，而是压测里真实炸出来的缺陷：
 * 6 位随机在 1030 单里碰撞了 2 次，接口直接 500。
 * 唯一索引只是兜底，能自救的逻辑才叫可靠。
 */
const test = require('node:test');
const assert = require('node:assert');

const { newOrderNo, withOrderNoRetry } = require('../server/lib/orders');

test('订单号格式：XG + 8 位日期 + 9 位随机', () => {
  const no = newOrderNo();
  assert.match(no, /^XG\d{8}\d{9}$/);
  assert.strictEqual(no.length, 2 + 8 + 9);
});

test('订单号日期部分取当天', () => {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  assert.ok(newOrderNo().startsWith('XG' + today));
});

test('批量生成的重复率极低（2 万个样本）', () => {
  const N = 20000;
  const set = new Set();
  for (let i = 0; i < N; i++) set.add(newOrderNo());

  // 9 位随机 = 9 亿空间，按生日悖论 2 万样本约有 20% 概率撞 1 次 ——
  // 这是概率的必然，不是缺陷：真实单日单量远小于 2 万，且撞了还有
  // 「唯一索引 + 事务重试」兜底。这里只拦住「随机位数被改小」这类回归
  // （改回 6 位时 2 万样本会撞几十个，直接失败）。
  const dups = N - set.size;
  assert.ok(dups <= 3, `2 万个里重复了 ${dups} 个，随机位数可能被改小了`);
});

test('订单号冲突时自动重试，最终成功', async () => {
  let calls = 0;
  const result = await withOrderNoRetry(async () => {
    calls += 1;
    if (calls < 3) {
      const e = new Error("Duplicate entry 'XG20261114123456789' for key 'orders.uk_orders_no'");
      e.code = 'ER_DUP_ENTRY';
      throw e;
    }
    return 'ok';
  });
  assert.strictEqual(result, 'ok');
  assert.strictEqual(calls, 3);
});

test('业务错误不重试（直接抛出）', async () => {
  let calls = 0;
  await assert.rejects(
    () => withOrderNoRetry(async () => {
      calls += 1;
      const e = new Error('库存不足');
      e.code = 'ER_BAD_FIELD_ERROR';
      throw e;
    }),
    /库存不足/
  );
  assert.strictEqual(calls, 1);
});

test('死锁会被重试（InnoDB 主动回滚，重跑即可）', async () => {
  let calls = 0;
  const r = await withOrderNoRetry(async () => {
    calls += 1;
    if (calls === 1) {
      const e = new Error('Deadlock found when trying to get lock; try restarting transaction');
      e.code = 'ER_LOCK_DEADLOCK';
      throw e;
    }
    return 'done';
  });
  assert.strictEqual(r, 'done');
  assert.strictEqual(calls, 2);
});

test('锁等待超时同样会重试', async () => {
  let calls = 0;
  const r = await withOrderNoRetry(async () => {
    calls += 1;
    if (calls < 3) {
      const e = new Error('Lock wait timeout exceeded');
      e.code = 'ER_LOCK_WAIT_TIMEOUT';
      throw e;
    }
    return 'done';
  });
  assert.strictEqual(r, 'done');
  assert.strictEqual(calls, 3);
});

test('重试达到上限后抛出，不会无限循环', async () => {
  let calls = 0;
  await assert.rejects(
    () => withOrderNoRetry(async () => {
      calls += 1;
      const e = new Error("Duplicate entry 'X' for key 'orders.uk_orders_no'");
      e.code = 'ER_DUP_ENTRY';
      throw e;
    }, 3),
    /Duplicate entry/
  );
  assert.strictEqual(calls, 3);
});

test('非固定状态的错误（比如网络错误）不触发重试', async () => {
  let calls = 0;
  await assert.rejects(
    () => withOrderNoRetry(async () => {
      calls += 1;
      const e = new Error('PROTOCOL_CONNECTION_LOST');
      e.code = 'PROTOCOL_CONNECTION_LOST';
      throw e;
    }),
    /PROTOCOL_CONNECTION_LOST/
  );
  assert.strictEqual(calls, 1);
});

/* lib/orders 顶层会带进连接池，跑完关掉，避免 node --test 等句柄超时 */
test.after(async () => {
  try { await require('../server/db').close(); } catch { /* 没连过就算了 */ }
});
