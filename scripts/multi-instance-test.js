/**
 * 多实例（水平扩容）验证
 *
 * 为什么单实例测不出来：
 *   单机跑一万次，缓存命中率、限流计数、登录态都「看起来正常」——
 *   因为它们都活在一个进程里。一旦挂到 nginx 后面起两个实例，
 *   没有共享存储的状态会立刻暴露：刷新几次被踢下线、限流形同虚设、
 *   后台改了价格前台一直看到旧数据。
 *
 * 这个脚本自动拉起两个真进程（3101 / 3102），共用同一套 MySQL + Redis，
 * 逐条验证以下三件事是否真的跨实例生效：
 *
 *   1. 会话共享      A 签发的令牌，B 直接认（不查库、不落盘，纯 HMAC）
 *   2. 缓存失效共享  A 改价后，B 立刻读到新价（invalidate 打到同一个 Redis）
 *   3. 限流计数共享  13 次登录打散到两个实例，第 13 次必须被拦（计数器在 Redis）
 *
 * 运行：npm run test:multi（需本机 MySQL + Redis 已启动）
 */
const path = require('path');
const { spawn } = require('child_process');
const { createClient } = require('redis');

const ROOT = path.join(__dirname, '..');
const PORT_A = 3101;
const PORT_B = 3102;
const A = `http://127.0.0.1:${PORT_A}`;
const B = `http://127.0.0.1:${PORT_B}`;
const SECRET = 'multi-instance-test-secret-do-not-use-in-prod';

let pass = 0;
let fail = 0;
const children = [];
/** 测试中途失败时也要把改过的数据还原，避免污染演示环境 */
let rollback = async () => {};

function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}${detail ? ' · ' + detail : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' · ' + detail : ''}`); }
}

async function call(base, p, { method = 'GET', body, token } = {}) {
  const r = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = {};
  try { json = await r.json(); } catch { /* 非 JSON 响应 */ }
  return { status: r.status, ...json };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 起一个实例，等它自己报健康 */
function startInstance(port, label) {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      CACHE_DRIVER: 'redis',
      REDIS_URL: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
      MALL_SECRET: SECRET,
      NODE_ENV: 'test'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  children.push(child);

  let log = '';
  child.stdout.on('data', d => { log += d.toString(); });
  child.stderr.on('data', d => { log += d.toString(); });
  child.on('exit', code => {
    if (code !== 0 && code !== null) console.log(`  [${label}] 进程退出 code=${code}\n${log}`);
  });

  return { child, getLog: () => log };
}

async function waitReady(base, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await call(base, '/api/health/ready');
      if (r.code === 0) return true;
    } catch { /* 还没起来 */ }
    await sleep(250);
  }
  throw new Error(`${label} (${base}) 在 ${timeoutMs}ms 内未就绪`);
}

function killAll() {
  for (const c of children) {
    try { c.kill(); } catch { /* 已退出 */ }
  }
}

(async () => {
  console.log('\n多实例（水平扩容）验证\n');

  /* ---- 前置：Redis 必须可用，否则测的是降级路径 ---- */
  const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  const redis = createClient({ url: redisUrl, RESP: 2 });
  try {
    await redis.connect();
    await redis.ping();
  } catch (err) {
    console.log('  ✗ Redis 不可用，无法验证共享状态：' + err.message);
    console.log('    请先启动 Redis（本机默认 redis://127.0.0.1:6379）\n');
    process.exit(1);
  }
  check('Redis 可用', true, redisUrl);

  /* ---- 1. 拉起两个实例 ---- */
  startInstance(PORT_A, 'A');
  await waitReady(A, '实例 A');
  startInstance(PORT_B, 'B');
  await waitReady(B, '实例 B');
  check('两个实例同时就绪', true, `${PORT_A} + ${PORT_B}`);

  // 清理上一轮可能残留的限流键，保证计数从 0 开始
  // 注意：scanIterator 每次 yield 的是「一批 key 的数组」，不是单个 key
  const prefix = process.env.REDIS_PREFIX || 'jy:';
  const collect = async match => {
    const keys = [];
    for await (const batch of redis.scanIterator({ MATCH: match, COUNT: 100 })) {
      keys.push(...(Array.isArray(batch) ? batch : [batch]));
    }
    return keys;
  };

  const staleKeys = await collect(`${prefix}rl:*`);
  if (staleKeys.length) await redis.del(staleKeys);

  const healthA = await call(A, '/api/health/ready');
  const healthB = await call(B, '/api/health/ready');
  check('两实例连的是同一个库', healthA.products === healthB.products,
    `商品数 ${healthA.products} = ${healthB.products}`);

  /* ---- 2. 会话共享：A 登录，B 认令牌 ---- */
  const login = await call(A, '/api/auth/login', {
    method: 'POST', body: { phone: '13800138000', password: '123456' }
  });
  const token = login.data?.token;
  check('实例 A 登录成功', !!token);

  const meB = await call(B, '/api/auth/me', { token });
  check('A 签发的令牌在 B 上有效', meB.code === 0 && meB.data?.phone === '13800138000',
    meB.data ? `uid=${meB.data.id}` : `code=${meB.code}`);

  const adminLogin = await call(A, '/api/auth/login', {
    method: 'POST', body: { phone: '18800000000', password: 'admin888' }
  });
  const adminToken = adminLogin.data?.token;
  const adminMeB = await call(B, '/api/auth/me', { token: adminToken });
  check('管理员权限跨实例一致', adminMeB.data?.role === 'admin', `role=${adminMeB.data?.role}`);

  /* ---- 3. 业务数据跨实例：A 加购，B 立刻可见 ---- */
  const detail = await call(A, '/api/products/1');
  const sku = detail.data?.skus?.[0];
  check('商品详情可读', !!sku, sku ? `${detail.data.title} / ${sku.spec}` : '无 SKU');

  const beforeCart = await call(B, '/api/cart', { token });
  const beforeQty = (beforeCart.data?.items || []).find(i => i.skuId === sku.id)?.qty || 0;

  await call(A, '/api/cart', { method: 'POST', token, body: { productId: 1, skuId: sku.id, qty: 1 } });
  const afterCartB = await call(B, '/api/cart', { token });
  const itemB = (afterCartB.data?.items || []).find(i => i.skuId === sku.id);
  const afterQty = itemB?.qty || 0;
  check('A 加购后 B 立即可见', afterQty === beforeQty + 1, `数量 ${beforeQty} → ${afterQty}`);

  // 复原，避免污染购物车（删除用购物车条目 id，不是 skuId）
  if (itemB) {
    await call(B, `/api/cart/${itemB.id}`, { method: 'DELETE', token });
  }

  /* ---- 4. 缓存失效共享：B 缓存了首页，A 改价后 B 必须看到新价 ---- */
  const homeB1 = await call(B, '/api/home');
  check('实例 B 首页可读', homeB1.code === 0, `推荐 ${homeB1.data?.recommend?.length} 件`);

  const homeProduct = homeB1.data?.recommend?.[0] || homeB1.data?.fresh?.[0];
  const origin = await call(A, `/api/admin/products/${homeProduct.id}`, { token: adminToken });
  const oldPrice = origin.data.price;

  // 用 B 先把首页读进缓存（A 上一步已读过，这里确保缓存里是旧价）
  await call(B, '/api/home');

  const newPrice = Number((oldPrice + 10).toFixed(2));
  rollback = () => call(A, `/api/admin/products/${homeProduct.id}`, {
    method: 'PATCH', token: adminToken, body: { price: oldPrice }
  }).catch(() => {});
  const patch = await call(A, `/api/admin/products/${homeProduct.id}`, {
    method: 'PATCH', token: adminToken, body: { price: newPrice }
  });
  check('实例 A 改价成功', patch.code === 0, `${oldPrice} → ${newPrice}`);

  const homeB2 = await call(B, '/api/home');
  const seen = [...(homeB2.data?.recommend || []), ...(homeB2.data?.fresh || []), ...(homeB2.data?.seckill?.items || [])]
    .find(p => p.id === homeProduct.id);
  check('B 的首页缓存被 A 的写入击穿', seen && Number(seen.price) === newPrice,
    seen ? `B 看到 ${seen.price}，期望 ${newPrice}` : 'B 首页未包含该商品');

  /* ---- 5. 限流计数共享：13 次登录打散到两个实例 ---- */
  const FILLER = { phone: '13000000001', password: 'wrong-password' };
  const statuses = [];
  for (let i = 0; i < 13; i++) {
    const target = i % 2 === 0 ? A : B;
    const r = await call(target, '/api/auth/login', { method: 'POST', body: FILLER });
    statuses.push({ status: r.status, target: i % 2 === 0 ? 'A' : 'B' });
  }
  const blocked = statuses.filter(s => s.status === 429).length;
  const firstBlockedAt = statuses.findIndex(s => s.status === 429) + 1;

  check('限流阈值 12 次/分钟在两实例间共享', firstBlockedAt === 13, `第 ${firstBlockedAt || '—'} 次开始被拦`);
  check('打散的请求全部命中同一个计数器', blocked === 1, `被拦 ${blocked} 次（期望 1）`);

  const rlKeys = await collect(`${prefix}rl:*`);
  const sharedKey = rlKeys.find(k => k.includes('13000000001'));
  check('计数键确实落在 Redis 而非进程内存', !!sharedKey, sharedKey || '未找到');
  if (sharedKey) {
    const ttl = await redis.pTTL(sharedKey);
    check('计数键带过期时间（不会永久封禁）', ttl > 0 && ttl <= 60000, `TTL ${ttl}ms`);
  }

  /* ---- 收尾：复原商品价格 ---- */
  await rollback();

  await redis.quit();
  console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项\n`);
  killAll();
  process.exit(fail === 0 ? 0 : 1);
})().catch(async err => {
  console.error('\n测试异常：', err.message);
  await rollback();
  killAll();
  process.exit(1);
});

// 被 Ctrl+C 打断时也要把子进程收掉，否则 3101/3102 会残留在后台
process.on('SIGINT', () => { killAll(); process.exit(130); });
process.on('SIGTERM', () => { killAll(); process.exit(143); });
