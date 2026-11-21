/**
 * 生成演示数据（购物车 + 各状态订单），用于界面验收
 * 用法：node scripts/demo-data.js
 * 说明：加购/下单以 SKU 为单位，先取商品详情拿 skuId
 */
const BASE = 'http://localhost:3000';

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json();
  if (json.code !== 0) throw new Error(`${path} → ${json.message}`);
  return json.data;
}

/** 取商品第一个（或匹配规格关键词的）SKU */
async function pickSku(productId, keyword) {
  const d = await call(`/api/products/${productId}`);
  const sku = keyword ? d.skus.find(s => s.spec.includes(keyword)) : null;
  return sku || d.skus[0];
}

(async () => {
  const { token } = await call('/api/auth/login', { method: 'POST', body: { phone: '13800138000', password: '123456' } });
  const { token: adminToken } = await call('/api/auth/login', { method: 'POST', body: { phone: '18800000000', password: 'admin888' } });
  const ship = (orderId) => call(`/api/admin/orders/${orderId}/ship`, { method: 'POST', token: adminToken });

  /* 购物车 */
  const cartPicks = [
    { productId: 2, keyword: '云雾白', qty: 1 },
    { productId: 6, keyword: '雾霾蓝', qty: 1 },
    { productId: 16, keyword: '80mm', qty: 2 }
  ];
  const existing = await call('/api/cart', { token });
  for (const it of cartPicks) {
    const sku = await pickSku(it.productId, it.keyword);
    if (existing.items.some(x => x.skuId === sku.id)) continue;
    await call('/api/cart', { method: 'POST', body: { productId: it.productId, skuId: sku.id, qty: it.qty }, token });
  }

  /* 领券：给演示账号备两张券，方便结算页演示 */
  const couponList = await call('/api/coupons', { token });
  for (const c of couponList.filter(x => !x.claimed && x.type === 'threshold').slice(0, 2)) {
    try { await call(`/api/coupons/${c.id}/claim`, { method: 'POST', token }); } catch { /* 忽略重复领取 */ }
  }

  /* 订单：覆盖各状态（幂等：已有订单则跳过） */
  const existOrders = await call('/api/orders', { token });
  if (existOrders.length >= 4) {
    console.log('已有演示订单，跳过订单创建');
    return console.log('演示数据就绪（跳过）');
  }

  const mk = async (picks) => {
    const items = [];
    for (const pk of picks) {
      const sku = await pickSku(pk.productId, pk.keyword);
      items.push({ productId: pk.productId, skuId: sku.id, qty: pk.qty });
    }
    return call('/api/orders', { method: 'POST', body: { items, addressId: 1, fromCart: false }, token });
  };

  const o1 = await mk([{ productId: 11, qty: 1 }]);                          // 待付款
  const o2 = await mk([{ productId: 1, qty: 1 }]);                           // 待发货
  await call(`/api/orders/${o2.orderId}/pay`, { method: 'POST', token });

  const o3 = await mk([{ productId: 26, qty: 1 }]);                          // 已完成
  await call(`/api/orders/${o3.orderId}/pay`, { method: 'POST', token });
  await ship(o3.orderId);
  await call(`/api/orders/${o3.orderId}/confirm`, { method: 'POST', token });

  const o4 = await mk([{ productId: 4, qty: 1 }, { productId: 22, qty: 2 }]); // 待收货
  await call(`/api/orders/${o4.orderId}/pay`, { method: 'POST', token });
  await ship(o4.orderId);

  /* 售后：造一笔待审核退款，方便后台演示 */
  try {
    const o5 = await mk([{ productId: 16, qty: 2 }]);
    await call(`/api/orders/${o5.orderId}/pay`, { method: 'POST', token });
    await call('/api/refunds', {
      method: 'POST', token,
      body: { orderId: o5.orderId, type: 'refund_only', reason: '不想买了', description: '下单后发现买重了，申请退款' }
    });
  } catch (e) { /* 已存在售后单则跳过 */ }

  /* 收藏（幂等） */
  const existFav = new Set((await call('/api/favorites', { token })).map(p => p.id));
  for (const pid of [2, 13, 31]) {
    if (!existFav.has(pid)) await call(`/api/favorites/${pid}`, { method: 'POST', token });
  }

  console.log(`演示数据就绪：购物车 ${cartPicks.length} 项，订单`, o1.orderNo, o2.orderNo, o3.orderNo, o4.orderNo, '（含一笔待审核退款）');
})().catch(err => { console.error(err.message); process.exit(1); });
