/**
 * 压测 / 容量基线
 *
 * 目的不是刷一个好看的数字，而是回答三个部署前必须回答的问题：
 *   1. 单实例能扛多少 QPS（在 P99 不崩的前提下）？
 *   2. 瓶颈在框架、缓存还是数据库？
 *   3. 加到多少并发之后 QPS 不再涨、延迟开始爆炸（拐点在哪）？
 *
 * 实现说明：
 *   - 零依赖，只用 node 内置 http + keep-alive 连接池。压测工具本身的开销必须小到可忽略，
 *     用 request-per-connection 会把 3 次握手的时间算进服务延迟，测出来的数是假的。
 *   - 闭环（closed-loop）模型：固定 N 个并发 worker 各自「发一个 → 等回来 → 再发下一个」，
 *     这是最接近真实用户的模型，也便于直接观察拐点。
 *   - 每个场景先热身再计时：首批请求要吃建连、JIT、查询缓存未命中的成本，混进去会污染 P99。
 *
 * 用法：
 *   npm run load                                  # 三个场景，并发 50，各跑 10 秒
 *   npm run load -- --concurrency=100 --duration=15
 *   npm run load -- --sweep=10,50,100,200         # 单场景扫并发，找拐点
 *   npm run load -- --spawn                       # 自带一个专用实例（3103，走 Redis）
 *   npm run load -- --json                        # 输出机器可读结果（给 CI 存基线）
 *
 * 注意：客户端和服务端同机时，两者抢 CPU，绝对值会偏低；横向对比与拐点判断仍然有效。
 */
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');

/* ------------------------------- 参数解析 ------------------------------- */
const argv = process.argv.slice(2);
const arg = (name, def) => {
  const hit = argv.find(a => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  const eq = hit.indexOf('=');
  return eq === -1 ? true : hit.slice(eq + 1);
};
const num = (name, def) => {
  const v = Number(arg(name, def));
  return Number.isFinite(v) && v > 0 ? v : def;
};

const BASE = String(arg('base', 'http://127.0.0.1:3000')).replace(/\/$/, '');
/** 实际压测目标：--spawn 时会被替换成专用实例地址 */
let TARGET = BASE;
const CONCURRENCY = num('concurrency', 50);
const DURATION = num('duration', 10);          // 秒
const WARMUP = num('warmup', 2);               // 秒
const TIMEOUT = num('timeout', 10000);         // 单请求超时（毫秒）

/**
 * Git Bash / MSYS 会把 `--path=/api/home` 这类参数当成路径，改写成 `D:/.../api/home`。
 * 这里把被污染的值还原回真正的接口路径。
 */
const normalizePath = v => {
  if (typeof v !== 'string') return v;
  const m = v.match(/(\/api\/[^\\]*)$/);
  if (m) return m[1];
  return v.startsWith('/') ? v : '/' + v;
};

const ONLY = normalizePath(arg('path', null));
const SWEEP = arg('sweep', null);
const SPAWN = !!arg('spawn', false);
const JSON_OUT = !!arg('json', false);

const SCENARIOS = [
  { key: 'health', name: '健康检查', path: '/api/health', note: '纯框架开销，不碰库' },
  { key: 'home', name: '首页聚合', path: '/api/home', note: 'Redis 缓存 15s，命中即回' },
  { key: 'list', name: '商品列表', path: '/api/products?page=1&size=20', note: '分页查询 + 计数' },
  { key: 'detail', name: '商品详情', path: '/api/products/1', note: '详情 + SKU + 评价 + 关联' },
  { key: 'search', name: '关键词搜索', path: '/api/products?q=' + encodeURIComponent('手机'), note: 'search_terms 2-gram 倒排' }
];

/* ------------------------------- 单次请求 ------------------------------- */
const sweepValues = SWEEP ? String(SWEEP).split(',').map(Number).filter(n => Number.isFinite(n) && n > 0) : [];
const agent = new http.Agent({
  keepAlive: true,
  maxSockets: Math.max(CONCURRENCY, ...sweepValues, 10),
  maxFreeSockets: 200
});

function once(url) {
  return new Promise(resolve => {
    const t0 = process.hrtime.bigint();
    const req = http.request(url, { agent, method: 'GET' }, res => {
      // 必须把响应体读完，否则连接无法复用，测出来的是「新建连接」的成本
      res.resume();
      res.on('end', () => resolve({
        ms: Number(process.hrtime.bigint() - t0) / 1e6,
        status: res.statusCode
      }));
      res.on('error', e => resolve({ ms: Number(process.hrtime.bigint() - t0) / 1e6, status: 0, error: e.code || e.message }));
    });
    req.setTimeout(TIMEOUT, () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', e => resolve({ ms: Number(process.hrtime.bigint() - t0) / 1e6, status: 0, error: e.code || e.message }));
    req.end();
  });
}

/* ------------------------------- 统计工具 ------------------------------- */
const pct = (sorted, p) => {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
};
const fmt = n => (n >= 1000 ? n.toFixed(0) : n.toFixed(1));

function summarize(latencies, statuses, elapsedMs) {
  const sorted = [...latencies].sort((a, b) => a - b);
  const total = sorted.length;
  const sum = sorted.reduce((s, v) => s + v, 0);
  const errs = statuses.filter(s => s.status === 0 || s.status >= 500);

  return {
    total,
    qps: total / (elapsedMs / 1000),
    avg: total ? sum / total : 0,
    p50: pct(sorted, 50),
    p90: pct(sorted, 90),
    p95: pct(sorted, 95),
    p99: pct(sorted, 99),
    max: sorted[total - 1] || 0,
    errors: errs.length,
    errorRate: total ? (errs.length / total) * 100 : 0,
    errorSamples: [...new Set(errs.map(e => (e.status ? `HTTP ${e.status}` : e.error)))].slice(0, 3)
  };
}

/* ------------------------------- 压测主体 ------------------------------- */
async function runScenario(scenario, concurrency, durationSec) {
  const url = TARGET + scenario.path;

  // 热身：让连接池、JIT、查询缓存都进入稳定态，再开始计时
  if (WARMUP > 0) {
    const until = Date.now() + WARMUP * 1000;
    await Promise.all(Array.from({ length: Math.min(concurrency, 10) }, async () => {
      while (Date.now() < until) await once(url);
    }));
  }

  const latencies = [];
  const statuses = [];
  const deadline = Date.now() + durationSec * 1000;
  const start = process.hrtime.bigint();

  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (Date.now() < deadline) {
      const r = await once(url);
      latencies.push(r.ms);
      statuses.push(r);
    }
  }));

  const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
  return summarize(latencies, statuses, elapsedMs);
}

function tableHeader() {
  console.log('  ' + ['场景', '并发', '请求数', 'QPS', 'P50', 'P90', 'P95', 'P99', '最大', '错误']
    .map((h, i) => pad(h, [16, 5, 8, 9, 8, 8, 8, 8, 8, 6][i])).join(''));
}
const pad = (s, w) => {
  const str = String(s);
  // 中文字符占两列宽，简单按码点粗算，够用
  const width = [...str].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0);
  return str + ' '.repeat(Math.max(0, w - width));
};
function tableRow(name, conc, r) {
  console.log('  ' + [
    name, conc, r.total.toLocaleString(), fmt(r.qps),
    fmt(r.p50), fmt(r.p90), fmt(r.p95), fmt(r.p99), fmt(r.max),
    r.errors ? `${r.errors}` : '0'
  ].map((v, i) => pad(v, [16, 5, 8, 9, 8, 8, 8, 8, 8, 6][i])).join('') +
    (r.errorRate > 0 ? `  ← ${r.errorRate.toFixed(1)}% 失败（${r.errorSamples.join(', ')}）` : ''));
}

/* ------------------------------ 自带实例 ----------------------------- */
let child = null;
async function startDedicated(port = 3103) {
  child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      CACHE_DRIVER: 'redis',
      REDIS_URL: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
      MALL_SECRET: process.env.MALL_SECRET || 'load-test-secret'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', d => { log += d.toString(); });
  child.stderr.on('data', d => { log += d.toString(); });

  const target = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(target + '/api/health/ready');
      if (r.ok) return target;
    } catch { /* 启动中 */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('专用实例启动超时\n' + log);
}

(async () => {
  if (SPAWN) {
    if (!JSON_OUT) console.log('\n  启动专用压测实例（CACHE_DRIVER=redis）…');
    TARGET = await startDedicated(3103);
    if (!JSON_OUT) console.log('  实例就绪：' + TARGET);
  }

  const base = TARGET;

  if (SWEEP) {
    const concs = String(SWEEP).split(',').map(Number).filter(n => n > 0 && Number.isFinite(n));
    const scenario = ONLY
      ? { name: ONLY, path: ONLY }
      : SCENARIOS.find(s => s.key === 'home');

    if (!JSON_OUT) {
      console.log(`\n并发扫描 · ${scenario.path} · 每个并发跑 ${DURATION}s\n`);
      tableHeader();
    }
    const rows = [];
    for (const c of concs) {
      const r = await runScenario(scenario, c, DURATION);
      rows.push({ concurrency: c, ...r });
      if (!JSON_OUT) tableRow(scenario.name, c, r);
    }
    if (JSON_OUT) console.log(JSON.stringify({ base, scenario: scenario.path, rows }, null, 2));
    return;
  }

  const list = ONLY
    ? [{ name: ONLY, path: ONLY }]
    : SCENARIOS;

  if (!JSON_OUT) {
    console.log(`\n压测目标 ${base}`);
    console.log(`并发 ${CONCURRENCY} · 每场景 ${DURATION}s（含 ${WARMUP}s 热身）\n`);
    tableHeader();
  }

  const results = [];
  for (const s of list) {
    const r = await runScenario(s, CONCURRENCY, DURATION);
    results.push({ scenario: s.name, path: s.path, concurrency: CONCURRENCY, ...r });
    if (!JSON_OUT) tableRow(s.name, CONCURRENCY, r);
  }

  if (JSON_OUT) {
    console.log(JSON.stringify({ base, results }, null, 2));
  } else {
    const worst = results.reduce((a, b) => (b.p99 > a.p99 ? b : a));
    console.log(`\n  最慢场景：${worst.scenario}（P99 ${worst.p99.toFixed(1)}ms）`);
    console.log('  说明：客户端与服务端同机运行，绝对值偏低；看场景之间的相对差距与拐点更有意义。\n');
  }
})().catch(err => {
  console.error('\n压测异常：', err.message);
  process.exitCode = 1;
}).finally(() => {
  agent.destroy();
  if (child) { try { child.kill(); } catch { /* 已退出 */ } }
  // 给子进程一点退出时间，避免端口占用导致下次启动失败
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});

process.on('SIGINT', () => {
  if (child) { try { child.kill(); } catch { /* ignore */ } }
  process.exit(130);
});
