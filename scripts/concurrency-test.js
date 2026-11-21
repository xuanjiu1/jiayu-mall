/**
 * 并发一致性验证
 *
 * 为什么必须有这一层：
 *   前面换 MySQL 时最担心的不是 SQL 报错（报错反而好查），而是「事务静默失效」——
 *   事务内某条语句漏传 tx，跑到连接池另一条连接上执行，事务回滚时它不回滚。
 *   这种问题在串行测试里几乎发现不了，必须用真并发 + 不变量断言。
 *
 * 验证两个不变量：
 *   1. 超卖：N 件库存收到 M 个并发下单，成功数必须恰好 = N，库存归零不为负
 *   2. 守恒：下单前后「SKU 库存 + 该商品已下单件数」保持恒定
 *
 * 运行：npm run test:concurrency（需先启动服务）
 */
const BASE = 'http://localhost:3000';

let pass = 0;
let fail = 0;

function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}${detail ? ' · ' + detail : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' · ' + detail : ''}`); }
}

async function call(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, ...(await r.json()) };
}

(async () => {
  console.log('\n并发一致性验证\n');

  const user = (await call('/api/auth/login', {
    method: 'POST', body: { phone: '13800138000', password: '123456' }
  })).data;
  const admin = (await call('/api/auth/login', {
    method: 'POST', body: { phone: '18800000000', password: 'admin888' }
  })).data;

  if (!user || !admin) throw new Error('登录失败，检查演示账号');

  const { ex, close } = require('../server/db');

  /**
   * 抢购用多个买家账号。
   * 同一账号并发会被「下单限流（60 次/分钟）」挡住，测出来的是限流而不是超卖；
   * 而且真实抢购本来就是多个用户同时下单。
   */
  async function ensureBuyers(n) {
    const buyers = [];
    for (let i = 0; i < n; i++) {
      const phone = `1990000${String(1000 + i).padStart(4, '0')}`;
      let r = await call('/api/auth/login', { method: 'POST', body: { phone, password: 'test123456' } });
      if (r.code !== 0) {
        r = await call('/api/auth/register', {
          method: 'POST', body: { phone, password: 'test123456', nickname: `抢购${i}` }
        });
      }
      if (r.code !== 0 || !r.data) continue;

      const token = r.data.token;

      // 复用已有地址：每个用户最多存 10 个地址，反复跑测试时再新建会被拒，
      // 表现出来是「抢购买家就绪 0 个账号」——很像接口坏了，其实是测试自己把额度用满了。
      let addressId = null;
      const mine = await call('/api/addresses', { token });
      if (mine.code === 0 && mine.data?.length) {
        addressId = mine.data[0].id;
      } else {
        const addr = await call('/api/addresses', {
          method: 'POST', token,
          body: { name: `抢购${i}`, phone, region: '浙江省 杭州市 西湖区', detail: `测试路 ${i} 号`, isDefault: true }
        });
        if (addr.code !== 0) continue;
        addressId = addr.data.id;
      }
      buyers.push({ token, addressId });
    }
    return buyers;
  }

  /* ---------------- 1. 超卖：库存 5，并发 30 单 ---------------- */
  const p = (await call('/api/products/8')).data;
  const sku = p.skus[0];
  const STOCK = 5;
  const CONCURRENCY = 30;
  const buyers = await ensureBuyers(CONCURRENCY);
  check('抢购买家就绪', buyers.length === CONCURRENCY, `${buyers.length} 个账号`);

  // 记录基线：库里可能已有历史订单，守恒断言只能看增量
  const soldBefore = Number((await ex.prepare(`
    SELECT COALESCE(SUM(oi.qty),0) q FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE oi.sku_id = ? AND o.status <> 'cancelled'`).get(sku.id)).q);

  await call(`/api/admin/skus/${sku.id}`, { method: 'PATCH', body: { price: sku.price, stock: STOCK }, token: admin.token });

  const afterReset = (await call('/api/products/8')).data.skus.find(s => s.id === sku.id).stock;
  check('库存已重置', afterReset === STOCK, `${sku.spec} 库存 ${afterReset}`);

  // 并发下单：同一用户，避免收益于不同账号的限流桶
  const results = await Promise.all(
    buyers.map(b =>
      call('/api/orders', {
        method: 'POST',
        body: { items: [{ productId: 8, skuId: sku.id, qty: 1 }], addressId: b.addressId },
        token: b.token
      }).catch(e => ({ code: -1, message: String(e.message) }))
    )
  );

  const okCount = results.filter(r => r.code === 0).length;
  const soldOut = results.filter(r => r.code !== 0 && /库存不足|售罄/.test(r.message || '')).length;
  const other = results.filter(r => r.code !== 0 && !/库存不足|售罄/.test(r.message || ''));

  check('成功订单数恰好等于库存', okCount === STOCK, `成功 ${okCount} / 库存 ${STOCK}`);
  check('其余请求被库存拦截', soldOut === CONCURRENCY - STOCK, `拦截 ${soldOut} / 预期 ${CONCURRENCY - STOCK}`);

  if (other.length) {
    console.log('    其他失败原因：' + [...new Set(other.map(o => o.message))].slice(0, 3).join(' | '));
  }

  const finalStock = (await call('/api/products/8')).data.skus.find(s => s.id === sku.id).stock;
  check('库存归零且不为负', finalStock === 0, `剩余 ${finalStock}`);

  /* ---------------- 2. 守恒：下单件数 = 库存消耗 ---------------- */
  const soldAfter = Number((await ex.prepare(`
    SELECT COALESCE(SUM(oi.qty),0) q
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE oi.sku_id = ? AND o.status <> 'cancelled'`).get(sku.id)).q);
  const restored = Number((await ex.prepare('SELECT stock FROM product_skus WHERE id=?').get(sku.id)).stock);

  check('本次售出 = 库存消耗（守恒）', soldAfter - soldBefore + restored === STOCK,
    `本次售出 ${soldAfter - soldBefore} + 剩余 ${restored} = ${(soldAfter - soldBefore) + restored}`);

  const negative = Number((await ex.prepare('SELECT COUNT(*) c FROM product_skus WHERE stock < 0').get()).c);
  check('全库无负库存', negative === 0, `${negative} 个 SKU 为负`);

  /* ---------------- 3. 取消后库存守恒 ---------------- */
  const cancelledIdx = results.map((r, i) => (r.code === 0 ? i : -1)).filter(i => i >= 0).slice(0, 2);
  for (const i of cancelledIdx) {
    await call(`/api/orders/${results[i].data.orderId}/cancel`, { method: 'POST', token: buyers[i].token });
  }
  const afterCancel = (await call('/api/products/8')).data.skus.find(s => s.id === sku.id).stock;
  check('取消 2 单后库存回到 2', afterCancel === 2, `剩余 ${afterCancel}`);

  const totalStock = Number((await ex.prepare(
    'SELECT COALESCE(SUM(stock),0) s FROM product_skus WHERE product_id=8'
  ).get()).s);
  const productStock = Number((await ex.prepare('SELECT stock FROM products WHERE id=8').get()).stock);
  check('商品总库存 = 各 SKU 之和', totalStock === productStock, `${productStock} vs ${totalStock}`);

  await close();

  console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项\n`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(async err => {
  console.error('测试异常：', err);
  process.exit(1);
});
