/**
 * 写链路压测：POST /api/orders
 *
 * 为什么单独压写：下单要开事务、扣 SKU 库存、写订单 + 行项、核销优惠券，
 * 一次请求的数据库开销是「查商品列表」的十几倍。读链路 2400 QPS 不代表下单也能扛住，
 * 这两件事必须分开量。
 *
 * 用法：
 *   node scripts/order-load.js                      # 默认 60 买家 / 并发 20 / 10 秒
 *   node scripts/order-load.js --buyers=120 --concurrency=30 --duration=15
 *   node scripts/order-load.js --keep               # 保留测试订单（默认会清理）
 *
 * 需要先启动服务。测试结束后会自动删除本次订单并把库存改回原值。
 */
const { ex, close } = require('../server/db');

const BASE = 'http://localhost:3000';
const arg = (name, def) => {
  const hit = process.argv.slice(2).find(a => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : def;
};

const BUYERS = Number(arg('buyers', 60));
const CONCURRENCY = Number(arg('concurrency', 20));
const DURATION = Number(arg('duration', 10));
const KEEP = process.argv.includes('--keep');
// 打散到 N 个商品：用来验证「瓶颈是热点行锁」还是「事务本身慢」
const SPREAD = Number(arg('spread', 1));
// 每个买家在本次压测里的下单次数上限。下单接口限流是 60 单/分钟/用户，
// 给每个买家 8 次既能测满吞吐，又不会把失败率污染成「限流」。
const QUOTA = Number(arg('quota', 8));
const PHONE_PREFIX = arg('prefix', '1990000'); // 7 位前缀 + 4 位序号 = 11 位手机号
const PHONE_BASE = Number(arg('base', 2000));  // 从 2000 起，与并发正确性测试（1000 起）错开

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(path, { method = 'GET', body, token } = {}) {
  const started = process.hrtime.bigint();
  let r;
  try {
    r = await fetch(BASE + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (err) {
    return { ms: Number(process.hrtime.bigint() - started) / 1e6, status: 0, code: -1, message: err.message };
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  let json = {};
  try { json = await r.json(); } catch { /* 非 JSON */ }
  return { ms, status: r.status, ...json };
}

const pct = (arr, p) => {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[i];
};

const status = async name => {
  const row = await ex.prepare('SHOW GLOBAL STATUS LIKE ?').get(name);
  return row ? Number(row.Value) : 0;
};

/** 准备买家：登录 → 复用地址（每用户最多 10 个，不能每次都新建） */
async function prepareBuyers(n) {
  const buyers = [];
  for (let i = 0; i < n; i++) {
    const phone = `${PHONE_PREFIX}${String(PHONE_BASE + i).padStart(4, '0')}`;
    let r = await call('/api/auth/login', { method: 'POST', body: { phone, password: 'test123456' } });
    if (r.code !== 0) {
      await call('/api/auth/register', { method: 'POST', body: { phone, password: 'test123456', nickname: `压测${i}` } });
      r = await call('/api/auth/login', { method: 'POST', body: { phone, password: 'test123456' } });
    }
    if (r.code !== 0) continue;

    const token = r.data.token;
    let addressId = null;
    const mine = await call('/api/addresses', { token });
    if (mine.code === 0 && mine.data?.length) {
      addressId = mine.data[0].id;
    } else {
      const addr = await call('/api/addresses', {
        method: 'POST', token,
        body: { name: `压测${i}`, phone, region: '浙江省 杭州市 西湖区', detail: `压测路 ${i} 号`, isDefault: true }
      });
      if (addr.code !== 0) continue;
      addressId = addr.data.id;
    }
    buyers.push({ token, addressId });
  }
  return buyers;
}

(async () => {
  console.log('\n写链路压测 · POST /api/orders\n');

  /* 1. 选品：库存充足、非秒杀，避免压测本身被库存拦掉 */
  const targets = await ex.prepare(`
    SELECT p.id, p.title, p.stock, s.id sku_id, s.spec, s.stock sku_stock
    FROM products p JOIN product_skus s ON s.product_id = p.id
    WHERE p.status = 1 AND p.seckill_price IS NULL AND s.stock > 500
    ORDER BY s.stock DESC LIMIT ?`).all(SPREAD);

  if (!targets.length) {
    console.error('找不到库存 > 500 的商品，先跑 npm run reset && node scripts/demo-data.js');
    await close();
    process.exit(1);
  }

  const useTargets = targets.length;
  if (useTargets === 1) {
    console.log(`  商品 #${targets[0].id} ${targets[0].title}（${targets[0].spec}）库存 ${targets[0].sku_stock}`);
  } else {
    console.log(`  ${useTargets} 个商品各取 1 个 SKU（库存 ${targets[0].sku_stock} ~ ${targets[useTargets - 1].sku_stock}）`);
  }
  console.log(`  买家 ${BUYERS} 个 · 并发 ${CONCURRENCY} · 时长 ${DURATION}s${useTargets > 1 ? ' · 请求打散到多个 SKU' : ''}\n`);

  const buyers = await prepareBuyers(BUYERS);
  if (buyers.length < 5) {
    console.error(`只准备好 ${buyers.length} 个买家，无法压测`);
    await close();
    process.exit(1);
  }
  console.log(`  买家就绪 ${buyers.length} 个`);

  const before = {
    commit: await status('Com_commit'),
    insert: await status('Com_insert'),
    update: await status('Com_update'),
    lockWaits: await status('Innodb_row_lock_waits'),
    lockTime: await status('Innodb_row_lock_time'),
    deadlocks: await status('Innodb_deadlocks')
  };
  const stockBefore = targets.map(t => ({ productId: t.id, productStock: t.stock, skuId: t.sku_id, skuStock: t.sku_stock }));

  /* 2. 并发下单：每个 worker 循环直到时间到，买家轮转以摊薄「60 次/分钟」的用户级限流 */
  const samples = [];
  const errors = new Map();
  const createdOrders = [];
  const deadline = Date.now() + DURATION * 1000;
  let sent = 0;
  let targetCursor = 0;

  /**
   * 预生成请求队列：每个买家 QUOTA 次，打乱顺序。
   *
   * 不这么做的后果已经实测过：worker 无脑轮询会把同一个买家在几秒内打到 60 单/分钟，
   * 后面全是 429 —— 压出来的是限流器的性能，不是下单链路。
   */
  const queue = [];
  for (let i = 0; i < QUOTA; i++) queue.push(...buyers);
  for (let i = queue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }

  async function worker() {
    while (Date.now() < deadline) {
      const buyer = queue.pop();
      if (!buyer) return;                 // 队列见底：所有买家的额度都用完了
      const t = targets[targetCursor++ % useTargets];
      const r = await call('/api/orders', {
        method: 'POST',
        token: buyer.token,
        body: { items: [{ productId: t.id, skuId: t.sku_id, qty: 1 }], addressId: buyer.addressId }
      });
      sent += 1;
      samples.push(r.ms);
      if (r.code === 0) {
        if (r.data?.orderId) createdOrders.push(r.data.orderId);
      } else {
        const key = `${r.status} ${r.message || 'unknown'}`;
        errors.set(key, (errors.get(key) || 0) + 1);
      }
    }
  }

  const startedAt = Date.now();
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const elapsed = (Date.now() - startedAt) / 1000;

  const after = {
    commit: await status('Com_commit'),
    insert: await status('Com_insert'),
    update: await status('Com_update'),
    lockWaits: await status('Innodb_row_lock_waits'),
    lockTime: await status('Innodb_row_lock_time'),
    deadlocks: await status('Innodb_deadlocks')
  };

  /* 3. 报告 */
  const ok = createdOrders.length;
  const failCount = sent - ok;
  const rateLimited = [...errors.entries()]
    .filter(([k]) => k.startsWith('429'))
    .reduce((n, [, v]) => n + v, 0);

  console.log('\n  ── 结果 ──');
  console.log(`  请求数 ${sent} · 成功 ${ok} · 失败 ${failCount}（${(failCount / sent * 100).toFixed(2)}%）`);
  console.log(`  QPS ${(ok / elapsed).toFixed(1)}（按成功单算）· 吞吐 ${(sent / elapsed).toFixed(1)} req/s`);
  console.log(`  P50 ${pct(samples, 0.50).toFixed(0)}ms · P95 ${pct(samples, 0.95).toFixed(0)}ms`
    + ` · P99 ${pct(samples, 0.99).toFixed(0)}ms · max ${Math.max(...samples).toFixed(0)}ms`);

  if (errors.size) {
    console.log('\n  失败原因：');
    for (const [msg, n] of [...errors.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`    ${n} × ${msg}`);
    }
    if (rateLimited) {
      console.log(`    其中 ${rateLimited} 次是用户级限流（60 单/分钟），属于保护性拒绝，不是容量上限`);
    }
  }

  console.log('\n  ── 数据库侧（区间差值）──');
  const commitDelta = after.commit - before.commit;
  const lockWaits = after.lockWaits - before.lockWaits;
  const lockTime = after.lockTime - before.lockTime;
  console.log(`  事务提交 +${commitDelta}（${(commitDelta / elapsed).toFixed(1)} TPS）`);
  console.log(`  写入行 +${after.insert - before.insert} · 更新行 +${after.update - before.update}`);
  console.log(`  行锁等待 +${lockWaits} 次${lockWaits ? `，平均 ${(lockTime / lockWaits).toFixed(1)}ms` : ''}`);
  console.log(`  死锁 +${after.deadlocks - before.deadlocks}`);

  /* 4. 清理：删订单 + 恢复库存（--keep 时跳过） */
  if (KEEP) {
    console.log('\n  已保留测试订单（--keep）');
  } else {
    if (createdOrders.length) {
      const ids = createdOrders.join(',');
      await ex.query(`DELETE FROM order_items WHERE order_id IN (${ids})`);
      await ex.query(`DELETE FROM orders WHERE id IN (${ids})`);
    }
    for (const s0 of stockBefore) {
      await ex.prepare('UPDATE product_skus SET stock=? WHERE id=?').run(s0.skuStock, s0.skuId);
      await ex.prepare('UPDATE products SET stock=? WHERE id=?').run(s0.productStock, s0.productId);
    }
    console.log(`\n  已清理 ${createdOrders.length} 笔测试订单，${stockBefore.length} 个 SKU 库存已复原`);
  }

  await close();
})().catch(async err => {
  console.error('压测异常：', err);
  try { await close(); } catch { /* ignore */ }
  process.exit(1);
});
