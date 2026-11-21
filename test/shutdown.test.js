/**
 * 单元测试：优雅退出逻辑
 * 必须断开与 db 的耦合，否则测不了「先关监听、再关库、最后退出」的顺序。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const { createShutdown, attachSignals } = require('../server/lib/shutdown');

/** 造一个假的 http.Server，close() 时按指定方式回调 */
function fakeServer({ error = null, hang = false } = {}) {
  return {
    closed: false,
    close(cb) {
      this.closed = true;
      if (hang) return;                     // 模拟有请求卡住，永不回调
      setImmediate(() => cb(error));
    }
  };
}

function harness(opts = {}) {
  const logs = [];
  const calls = [];
  const server = opts.server || fakeServer();
  const shutdown = createShutdown({
    server,
    closeDb: () => calls.push('closeDb'),
    exit: code => calls.push(`exit:${code}`),
    log: msg => logs.push(msg),
    timeoutMs: opts.timeoutMs ?? 50
  });
  return { shutdown, server, logs, calls };
}

test('shutdown 停止监听 → 关闭数据库 → 退出 0', async () => {
  const { shutdown, server, calls } = harness();
  assert.equal(shutdown('SIGTERM'), true);
  assert.equal(server.closed, true, '应当先关闭监听');

  await new Promise(r => setImmediate(r));
  assert.deepEqual(calls, ['closeDb', 'exit:0']);
});

test('shutdown 是幂等的，重复信号不会重复关闭', () => {
  const { shutdown, calls, logs } = harness();
  assert.equal(shutdown('SIGTERM'), true);
  assert.equal(shutdown('SIGINT'), false);
  assert.equal(shutdown('SIGTERM'), false);
  // 后续只应该有第一次触发的两条
  assert.ok(logs.some(l => l.includes('已经在退出中')));
});

test('shutdown 在关闭监听报错时仍会关库并退出', async () => {
  const { shutdown, calls, logs } = harness({ server: fakeServer({ error: new Error('boom') }) });
  shutdown('SIGTERM');
  await new Promise(r => setImmediate(r));

  assert.ok(logs.some(l => l.includes('关闭监听失败')));
  assert.deepEqual(calls, ['closeDb', 'exit:0']);
});

test('shutdown 在关库抛错时仍退出，不会卡住', async () => {
  const logs = [];
  const calls = [];
  const shutdown = createShutdown({
    server: fakeServer(),
    closeDb: () => { throw new Error('db locked'); },
    exit: c => calls.push(`exit:${c}`),
    log: m => logs.push(m),
    timeoutMs: 50
  });
  shutdown('SIGTERM');
  await new Promise(r => setImmediate(r));

  assert.ok(logs.some(l => l.includes('关闭数据库失败')));
  assert.deepEqual(calls, ['exit:0']);
});

test('shutdown 超时兜底：请求卡死时强制退出 1', async () => {
  const { shutdown, calls, logs } = harness({ server: fakeServer({ hang: true }), timeoutMs: 20 });
  shutdown('SIGTERM');

  await new Promise(r => setTimeout(r, 60));
  assert.ok(logs.some(l => l.includes('等待超时')));
  assert.deepEqual(calls, ['exit:1']);
});

test('attachSignals 按平台挂载信号', () => {
  const registered = [];
  const target = { on: (sig) => registered.push(sig) };
  const sigs = attachSignals(() => {}, target);

  assert.deepEqual(registered, sigs);
  if (process.platform === 'win32') {
    assert.ok(sigs.includes('SIGBREAK'), 'Windows 需要额外接 Ctrl+Break');
  } else {
    assert.ok(sigs.includes('SIGTERM') && sigs.includes('SIGINT'));
  }
});

test('attachSignals 触发时把信号名传给 shutdown', () => {
  const got = [];
  const handlers = {};
  attachSignals(sig => got.push(sig), { on: (sig, fn) => { handlers[sig] = fn; } });

  handlers.SIGTERM();
  assert.deepEqual(got, ['SIGTERM']);
});

test('closeDb 是异步的，会等它完成后才退出', async () => {
  const order = [];
  const shutdown = createShutdown({
    server: { close: cb => setImmediate(() => cb(null)) },
    closeDb: async () => {
      await new Promise(r => setTimeout(r, 20));
      order.push('db-closed');
    },
    exit: code => order.push(`exit:${code}`),
    log: () => {},
    timeoutMs: 500
  });
  shutdown('SIGTERM');

  await new Promise(r => setTimeout(r, 80));
  // 退出必须排在关库之后，否则连接池可能还在提交
  assert.deepEqual(order, ['db-closed', 'exit:0']);
});
