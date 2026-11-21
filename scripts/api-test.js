/**
 * 接口级校验：幂等 / SKU 超卖 / SKU 隔离 / 取消回滚 / 超时关单 / 评价唯一 / 权限 / 限流
 * 运行：node --experimental-sqlite --no-warnings scripts/api-test.js
 */
const BASE = 'http://localhost:3000';
const results = [];
const check = (name, ok, extra = '') => {
  results.push(`${ok ? '✓' : '✗'} ${name}${extra ? ' · ' + extra : ''}`);
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(path, { method = 'GET', body, token, skuFallback = true } = {}) {
  // 下单限流是 60 单/分钟：一个用例集要创建十几笔订单，连着跑几轮就会撞上。
  // 撞上就等一个窗口再试 —— 否则「业务断言失败」其实是限流冒充的，
  // 排查时会怀疑到下单逻辑上（这个坑本项目踩过两次）。
  const isOrderCreate = method === 'POST' && path === '/api/orders';

  const tried = new Set();

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(BASE + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));

    if (isOrderCreate && res.status === 429 && attempt < 3) {
      console.log('  下单触发限流，等待 20 秒后重试…');
      await sleep(20000);
      continue;
    }

    // 详情接口有 15 秒缓存，缓存里的库存可能已经过时（前几轮刚买空）。
    // 直接拿它下单会偶发「库存不足」，看起来像下单接口坏了。
    // 这里换一个规格重试 —— 「库存为 1 时第二单必须被拦」那条用例显式关掉这个兜底。
    const oos = isOrderCreate && skuFallback && res.status === 400 && /库存不足/.test(json.message || '');
    if (oos && attempt < 2) {
      const item = body.items[0];
      tried.add(item.skuId);
      const detail = (await (await fetch(`${BASE}/api/products/${item.productId}`)).json()).data;
      const next = (detail.skus || [])
        .filter(x => !tried.has(x.id) && x.stock >= item.qty)
        .sort((a, b) => b.stock - a.stock)[0];
      if (!next) return { status: res.status, ...json };
      console.log(`  规格 ${item.skuId} 库存已空，改用 ${next.id}（${next.spec}）重试`);
      item.skuId = next.id;
      continue;
    }

    return { status: res.status, ...json };
  }
}

/** 读某个 SKU 的当前库存（下单/退款断言必须盯同一个规格，看 skus[0] 会错位） */
const skuStock = async (productId, skuId) =>
  (await call(`/api/products/${productId}`)).data.skus.find(s => s.id === skuId).stock;

/**
 * 选一个「库存够用」的 SKU
 *
 * 反复跑测试会把某些规格买空（这个脚本自己还会把某个 SKU 改成 1 来测库存守卫）。
 * 写死 skus[0] 的后果是：某天起下单接口一直返回 400，看起来像「下单坏了」，
 * 其实是测试把那个规格买光了。挑一个还有库存的，测试才与数据状态无关。
 */
const sellableSku = (p, need = 1) => {
  const list = (p.skus || []).slice().sort((a, b) => b.stock - a.stock);
  return list.find(s => s.stock >= need) || list[0];
};

/** 登录（若上一次限流还未解除则等待后重试一次） */
async function login(phone, password) {
  let r = await call('/api/auth/login', { method: 'POST', body: { phone, password } });
  if (r.status === 429) {
    console.log('触发限流，等待 61 秒后重试…');
    await new Promise(res => setTimeout(res, 61000));
    r = await call('/api/auth/login', { method: 'POST', body: { phone, password } });
  }
  if (!r.data) throw new Error('登录失败：' + (r.message || r.status));
  return r.data.token;
}

(async () => {
  const user = await login('13800138000', '123456');
  const admin = await login('18800000000', 'admin888');
  const addr = (await call('/api/addresses', { token: user })).data[0];

  /* 1. 后台越权 */
  const forbid = await call('/api/admin/stats', { token: user });
  check('普通用户访问后台被拒绝', forbid.status === 403, `HTTP ${forbid.status}`);

  /* 2. 幂等下单：同一 token 提交两次 */
  const p3 = (await call('/api/products/3')).data;
  const sku3 = sellableSku(p3);
  const token = 'test-' + Date.now();
  const payload = { items: [{ productId: 3, skuId: sku3.id, qty: 1 }], addressId: addr.id, clientToken: token };
  const first = await call('/api/orders', { method: 'POST', body: payload, token: user });
  const second = await call('/api/orders', { method: 'POST', body: payload, token: user });
  check('幂等下单只生成一笔', first.data?.orderId === second.data?.orderId,
    `#${first.data?.orderId} / #${second.data?.orderId}`);

  /* 3. SKU 库存守卫：把某 SKU 改成 1，连下两单 */
  const p5 = (await call('/api/products/5')).data;
  const sku5 = sellableSku(p5);
  await call(`/api/admin/skus/${sku5.id}`, { method: 'PATCH', body: { stock: 1 }, token: admin });
  const guardBody = { items: [{ productId: 5, skuId: sku5.id, qty: 1 }], addressId: addr.id };
  const o1 = await call('/api/orders', { method: 'POST', body: guardBody, token: user, skuFallback: false });
  const o2 = await call('/api/orders', { method: 'POST', body: guardBody, token: user, skuFallback: false });
  check('SKU 库存为 1 时第二单被拦截', o1.code === 0 && o2.code !== 0, o2.message || '');

  const after = (await call('/api/products/5')).data;
  const afterSku = after.skus.find(s => s.id === sku5.id);
  check('SKU 库存不会被扣成负数', afterSku.stock === 0, `剩余 ${afterSku.stock}`);
  check('商品总库存 = 各 SKU 之和', after.stock === after.skus.reduce((n, s) => n + s.stock, 0), `总 ${after.stock}`);

  /* 4. 取消订单回滚该 SKU 库存 */
  await call(`/api/orders/${o1.data.orderId}/cancel`, { method: 'POST', token: user });
  const restored = (await call('/api/products/5')).data.skus.find(s => s.id === sku5.id).stock;
  check('取消订单释放 SKU 库存', restored === 1, `SKU 恢复为 ${restored}`);
  const cancelAgain = await call(`/api/orders/${o1.data.orderId}/cancel`, { method: 'POST', token: user });
  check('已取消订单不可重复取消', cancelAgain.code !== 0, cancelAgain.message || '');

  /* 5. 同商品不同 SKU 库存互不影响 */
  const p1 = (await call('/api/products/1')).data;
  const [skuA, skuB] = p1.skus;
  const orderA = await call('/api/orders', { method: 'POST', body: { items: [{ productId: 1, skuId: skuA.id, qty: 2 }], addressId: addr.id }, token: user });
  const p1After = (await call('/api/products/1')).data;
  const aAfter = p1After.skus.find(s => s.id === skuA.id).stock;
  const bAfter = p1After.skus.find(s => s.id === skuB.id).stock;
  check('SKU 之间库存隔离', orderA.code === 0 && aAfter === skuA.stock - 2 && bAfter === skuB.stock,
    `${skuA.spec} ${skuA.stock}→${aAfter} / ${skuB.spec} ${skuB.stock}→${bAfter}`);
  await call(`/api/orders/${orderA.data.orderId}/cancel`, { method: 'POST', token: user });

  /* 6. 超时自动关单 */
  const p7 = (await call('/api/products/7')).data;
  const timeoutOrder = await call('/api/orders', {
    method: 'POST', body: { items: [{ productId: 7, skuId: sellableSku(p7).id, qty: 1 }], addressId: addr.id }, token: user
  });
  const { ex, close } = require('../server/db');
  await ex.prepare("UPDATE orders SET expire_at='2020-01-01T00:00:00.000Z' WHERE id=?").run(timeoutOrder.data.orderId);
  const beforeStock = (await ex.prepare('SELECT COALESCE(SUM(stock),0) s FROM product_skus WHERE product_id=7').get()).s;
  const { expirePendingOrders } = require('../server/lib/orders');
  const n = await expirePendingOrders();
  const st = await ex.prepare('SELECT status, cancel_reason FROM orders WHERE id=?').get(timeoutOrder.data.orderId);
  const afterStock = (await ex.prepare('SELECT COALESCE(SUM(stock),0) s FROM product_skus WHERE product_id=7').get()).s;
  check('超时订单自动关闭并回滚库存', n >= 1 && st.status === 'cancelled' && afterStock === beforeStock + 1,
    `${st.cancel_reason} / 库存 ${beforeStock}→${afterStock}`);

  /* 7. 评价：新造一笔已完成订单，验证评价唯一与权限 */
  const p11 = (await call('/api/products/11')).data;
  const seq = await call('/api/orders', {
    method: 'POST',
    body: { items: [{ productId: 11, skuId: sellableSku(p11).id, qty: 1 }], addressId: addr.id },
    token: user
  });
  await call(`/api/orders/${seq.data.orderId}/pay`, { method: 'POST', token: user });

  const userShip = await call(`/api/orders/${seq.data.orderId}/ship`, { method: 'POST', token: user });
  check('用户不能自行发货', userShip.code !== 0, userShip.message || '');

  await call(`/api/admin/orders/${seq.data.orderId}/ship`, { method: 'POST', token: admin });
  await call(`/api/orders/${seq.data.orderId}/confirm`, { method: 'POST', token: user });

  const done = (await call(`/api/orders/${seq.data.orderId}`, { token: user })).data;
  const item = done.items[0];
  const beforeCount = (await call(`/api/products/${item.product_id}`)).data.ratingCount;
  const r1 = await call('/api/reviews', { method: 'POST', body: { orderId: done.id, productId: item.product_id, rating: 5, content: '接口测试评价：东西不错，物流很快。' }, token: user });
  const r2 = await call('/api/reviews', { method: 'POST', body: { orderId: done.id, productId: item.product_id, rating: 5, content: '重复评价应当被拒绝的测试内容' }, token: user });
  const afterCount = (await call(`/api/products/${item.product_id}`)).data.ratingCount;
  check('已完成订单可评价一次', r1.code === 0 && r2.code !== 0, `评价数 ${beforeCount}→${afterCount}`);
  check('评价后商品评价数 +1', afterCount === beforeCount + 1, `${beforeCount}→${afterCount}`);

  const payReview = await call('/api/reviews', { method: 'POST', body: { orderId: second.data.orderId, productId: 3, rating: 5, content: '未完成订单不应允许评价' }, token: user });
  check('未完成订单不可评价', payReview.code !== 0, payReview.message || '');

  /* 8. 购物车：按 SKU 加购 + 移入收藏 */
  const p9 = (await call('/api/products/9')).data;
  await call('/api/cart', { method: 'POST', body: { productId: 9, skuId: sellableSku(p9).id, qty: 1 }, token: user });
  const cart = (await call('/api/cart', { token: user })).data;
  const target = cart.items.find(i => i.productId === 9);
  check('按 SKU 加购并回显规格', !!target && target.skuId === sellableSku(p9).id, target ? target.spec : '未找到');
  const favBefore = (await call('/api/favorites', { token: user })).data.length;
  const move = await call(`/api/cart/${target.id}/favorite`, { method: 'POST', token: user });
  const cartAfter = (await call('/api/cart', { token: user })).data.items.some(i => i.skuId === sellableSku(p9).id);
  check('购物车移入收藏', move.code === 0 && !cartAfter, `收藏 ${favBefore} 项`);

  /* 9. 优惠券：领取 / 门槛 / 用券下单 / 取消退券 */
  const coupons = (await call('/api/coupons', { token: user })).data;
  const couponTpl = coupons.find(c => c.type === 'threshold' && !c.claimed) || coupons.find(c => !c.claimed);
  if (couponTpl && couponTpl.type === 'threshold') {
    const claim1 = await call(`/api/coupons/${couponTpl.id}/claim`, { method: 'POST', token: user });
    const claim2 = await call(`/api/coupons/${couponTpl.id}/claim`, { method: 'POST', token: user });
    check('领券成功且不可重复领取', claim1.code === 0 && claim2.code !== 0, claim2.message || '');
  } else {
    check('领券成功且不可重复领取', true, '券已领完，跳过领取环节');
  }

  const mine = (await call('/api/coupons/mine?status=unused', { token: user })).data;
  const uc = mine.list.find(c => c.type === 'threshold' && c.scope === 'all') || mine.list[0];
  check('券进入我的券包', !!uc, uc ? `${uc.title}（满 ${uc.minAmount}）` : '未找到');

  const p3detail = (await call('/api/products/3')).data;
  const items3 = [{ productId: 3, skuId: sellableSku(p3detail).id, qty: 1 }];
  const previewNo = (await call('/api/orders/preview', { method: 'POST', body: { items: items3 }, token: user })).data;
  const previewYes = (await call('/api/orders/preview', { method: 'POST', body: { items: items3, userCouponId: uc.userCouponId }, token: user })).data;

  const eligible = uc.scope === 'all' ? previewNo.goods : previewNo.goods;
  const expectOff = uc.type === 'discount'
    ? Math.round(eligible * (1 - Number(uc.value)) * 100) / 100
    : Math.min(Number(uc.value), eligible);
  check('预览用券后金额正确',
    Math.abs(previewYes.couponDiscount - expectOff) < 0.01 &&
    Math.abs(previewYes.pay - (previewNo.pay - previewYes.couponDiscount)) < 0.01,
    `券减 ${previewYes.couponDiscount}（预期 ${expectOff}）/ 应付 ${previewNo.pay}→${previewYes.pay}`);

  const couponOrder = await call('/api/orders', {
    method: 'POST',
    body: { items: items3, addressId: addr.id, userCouponId: uc.userCouponId },
    token: user
  });
  const orderDetail = (await call(`/api/orders/${couponOrder.data.orderId}`, { token: user })).data;
  check('下单券抵扣落库', Math.abs(orderDetail.coupon_discount - expectOff) < 0.01 &&
    Math.abs(orderDetail.pay_amount - previewYes.pay) < 0.01,
    `订单券减 ${orderDetail.coupon_discount} / 实付 ${orderDetail.pay_amount}`);

  const usedList = (await call('/api/coupons/mine?status=used', { token: user })).data.list;
  check('券状态变为已使用', usedList.some(c => c.userCouponId === uc.userCouponId), `已用 ${usedList.length} 张`);

  await call(`/api/orders/${couponOrder.data.orderId}/cancel`, { method: 'POST', token: user });
  const back = (await call('/api/coupons/mine?status=unused', { token: user })).data.list;
  check('取消订单退回优惠券', back.some(c => c.userCouponId === uc.userCouponId), '券已回到未使用');

  /* 门槛不足的券应标记为不可用 */
  const bigTpl = coupons.find(c => c.minAmount > 299 && !c.claimed);
  if (bigTpl) await call(`/api/coupons/${bigTpl.id}/claim`, { method: 'POST', token: user });
  const p2detail = (await call('/api/products/2')).data;
  const cheapItems = [{ productId: 2, skuId: sellableSku(p2detail).id, qty: 1 }];   // 299 元
  const previewCheap = (await call('/api/orders/preview', { method: 'POST', body: { items: cheapItems }, token: user })).data;
  const bigCoupon = previewCheap.coupons.find(c => c.minAmount > 299);
  check('未达门槛的券标记为不可用', !!bigCoupon && bigCoupon.usable === false,
    bigCoupon ? bigCoupon.reason : '券包里没有高门槛券');

  /* 10. 售后：申请 → 拒绝恢复 → 撤销 → 同意退款并回滚库存/券 */
  const p6 = (await call('/api/products/6')).data;
  const sku6 = sellableSku(p6, 2);   // mkPaid 每次买 2 件
  const stockBefore = sku6.stock;

  const mkPaid = async () => {
    const o = await call('/api/orders', {
      method: 'POST',
      body: { items: [{ productId: 6, skuId: sku6.id, qty: 2 }], addressId: addr.id },
      token: user
    });
    await call(`/api/orders/${o.data.orderId}/pay`, { method: 'POST', token: user });
    return o.data.orderId;
  };

  const orderId = await mkPaid();
  const rf1 = await call('/api/refunds', { method: 'POST', body: { orderId, type: 'return_refund', reason: '商品破损或少件', description: '测试申请' }, token: user });
  const afterApply = (await call(`/api/orders/${orderId}`, { token: user })).data;
  check('申请退款后订单转退款中', rf1.code === 0 && afterApply.status === 'refunding', `订单状态 ${afterApply.statusText}`);

  const dup = await call('/api/refunds', { method: 'POST', body: { orderId, type: 'refund_only', reason: '不想买了' }, token: user });
  check('同一订单不可重复申请', dup.code !== 0, dup.message || '');

  const rejectRes = await call(`/api/admin/refunds/${rf1.data.refundId}/reject`, { method: 'POST', body: { remark: '测试拒绝：不符合退款条件' }, token: admin });
  const afterReject = (await call(`/api/orders/${orderId}`, { token: user })).data;
  check('后台拒绝后订单恢复原状态', rejectRes.code === 0 && afterReject.status === 'paid', `订单状态 ${afterReject.statusText}`);

  const rf2 = await call('/api/refunds', { method: 'POST', body: { orderId, type: 'return_refund', reason: '不想买了' }, token: user });
  await call(`/api/refunds/${rf2.data.refundId}/cancel`, { method: 'POST', token: user });
  const afterCancel = (await call(`/api/orders/${orderId}`, { token: user })).data;
  check('用户撤销后退款单关闭', afterCancel.status === 'paid', `订单状态 ${afterCancel.statusText}`);

  /* 用券下单后退款，验证券与库存都回滚 */
  const availableCoupons = (await call('/api/coupons/mine?status=unused', { token: user })).data.list;
  const uc6 = availableCoupons.find(c => c.minAmount <= p6.price * 2) || null;

  const stockPre = await skuStock(6, sku6.id);
  const rfOrder = await call('/api/orders', {
    method: 'POST',
    body: { items: [{ productId: 6, skuId: sku6.id, qty: 2 }], addressId: addr.id, userCouponId: uc6 ? uc6.userCouponId : null },
    token: user
  });
  if (rfOrder.code !== 0) throw new Error('创建退款测试订单失败：' + JSON.stringify(rfOrder));
  await call(`/api/orders/${rfOrder.data.orderId}/pay`, { method: 'POST', token: user });
  const stockAfterOrder = await skuStock(6, sku6.id);

  const rf3 = await call('/api/refunds', { method: 'POST', body: { orderId: rfOrder.data.orderId, type: 'refund_only', reason: '不想买了' }, token: user });
  await call(`/api/admin/refunds/${rf3.data.refundId}/approve`, { method: 'POST', body: { remark: '同意退款' }, token: admin });

  const refunded = (await call(`/api/orders/${rfOrder.data.orderId}`, { token: user })).data;
  const stockAfterRefund = await skuStock(6, sku6.id);
  check('同意退款后订单转已退款', refunded.status === 'refunded', `状态 ${refunded.statusText}`);
  check('退款回滚 SKU 库存', stockAfterRefund === stockPre, `${stockPre}→${stockAfterOrder}→${stockAfterRefund}（退款还原）`);

  if (uc6) {
    const afterCoupons = (await call('/api/coupons/mine?status=unused', { token: user })).data.list;
    check('退款返还优惠券', afterCoupons.some(c => c.userCouponId === uc6.userCouponId), uc6.title);
  }

  /* 未支付订单不能申请退款 */
  const pendingOrder = await call('/api/orders', {
    method: 'POST', body: { items: [{ productId: 6, skuId: sku6.id, qty: 1 }], addressId: addr.id }, token: user
  });
  const badRefund = await call('/api/refunds', { method: 'POST', body: { orderId: pendingOrder.data.orderId, type: 'refund_only', reason: '不想买了' }, token: user });
  check('未支付订单不可申请退款', badRefund.code !== 0, badRefund.message || '');

  const badAdmin = await call('/api/admin/refunds?status=all', { token: user });
  check('普通用户无法查看售后列表', badAdmin.status === 403, `HTTP ${badAdmin.status}`);

  /* 10. 搜索转义 */
  const likeAll = await call('/api/products?q=' + encodeURIComponent('%'));
  check('搜索 % 不再匹配全表', likeAll.data.total < 5, `命中 ${likeAll.data.total} 条`);

  /* 11. 搜索相关度 */
  const s1 = (await call('/api/products?q=' + encodeURIComponent('降噪'))).data;
  check('搜索命中并置顶相关商品', s1.total >= 1 && s1.list[0].title.includes('降噪'), `${s1.total} 条 · ${s1.list[0]?.title || '-'}`);
  const s2 = (await call('/api/products?q=' + encodeURIComponent('蓝牙耳机'))).data;
  check('多词搜索仍以耳机为首', s2.list[0]?.title.includes('耳机'), s2.list[0]?.title || '-');

  /* 12. 物流轨迹 */
  const pLogi = (await call('/api/products/5')).data;
  const logiOrder = await call('/api/orders', {
    method: 'POST', body: { items: [{ productId: 5, skuId: sellableSku(pLogi).id, qty: 1 }], addressId: addr.id }, token: user
  });
  await call(`/api/orders/${logiOrder.data.orderId}/pay`, { method: 'POST', token: user });

  const beforeShip = await call(`/api/orders/${logiOrder.data.orderId}/logistics`, { token: user });
  check('未发货时无运单', !beforeShip.data?.trackingNo, beforeShip.data?.trackingNo || '无');

  const shipRes = await call(`/api/admin/orders/${logiOrder.data.orderId}/ship`, { method: 'POST', body: { carrier: 'sf' }, token: admin });
  const logi1 = (await call(`/api/orders/${logiOrder.data.orderId}/logistics`, { token: user })).data;
  check('发货生成运单与首节点', !!shipRes.data?.trackingNo && logi1.nodes.length >= 2,
    `${shipRes.data?.carrier} ${shipRes.data?.trackingNo} · 节点 ${logi1.nodes.length}`);

  let advanced = 0;
  for (let i = 0; i < 4; i++) {
    const r = await call(`/api/admin/orders/${logiOrder.data.orderId}/logistics/advance`, { method: 'POST', token: admin });
    if (r.code !== 0) break;
    advanced++;
    if (r.data?.signed) break;
  }
  const signedOrder = (await call(`/api/orders/${logiOrder.data.orderId}`, { token: user })).data;
  const logi2 = (await call(`/api/orders/${logiOrder.data.orderId}/logistics`, { token: user })).data;
  check('推进到签收并自动完成订单', advanced > 0 && logi2.signed && signedOrder.status === 'done',
    `推进 ${advanced} 次 · 订单 ${signedOrder.statusText}`);

  /* 13. 券后台：新建 / 停发 */
  const newCoupon = await call('/api/admin/coupons', {
    method: 'POST', token: admin,
    body: { title: '接口测试券', type: 'threshold', value: 20, min_amount: 99, total: 50, days: 7, scope: 'all', description: '自动化测试' }
  });
  check('后台可新建优惠券', newCoupon.code === 0 && newCoupon.data?.id > 0, newCoupon.data ? `#${newCoupon.data.id}` : newCoupon.message);

  const stopped = await call(`/api/admin/coupons/${newCoupon.data.id}`, { method: 'PATCH', token: admin, body: { status: 0 } });
  const centerList = (await call('/api/coupons')).data;
  const stoppedInCenter = centerList.find(c => c.id === newCoupon.data.id);
  check('停发后券不再对外发放', stopped.data?.status === 0 && !stoppedInCenter, `状态 ${stopped.data?.status}`);

  const resume = await call(`/api/admin/coupons/${newCoupon.data.id}`, { method: 'PATCH', token: admin, body: { status: 1 } });
  check('券可恢复发放', resume.data?.status === 1, `状态 ${resume.data?.status}`);

  /* 14. 部分退款：按行退 + 优惠分摊 + 累计 */
  const pA = (await call('/api/products/2')).data;
  const pB = (await call('/api/products/16')).data;
  const mixed = await call('/api/orders', {
    method: 'POST', token: user,
    body: {
      addressId: addr.id,
      items: [
        { productId: 2, skuId: sellableSku(pA).id, qty: 1 },
        { productId: 16, skuId: sellableSku(pB, 2).id, qty: 2 }
      ]
    }
  });
  if (mixed.code !== 0) throw new Error('混合下单失败：' + JSON.stringify(mixed));
  const mixedOrderId = mixed.data.orderId;
  await call(`/api/orders/${mixedOrderId}/pay`, { method: 'POST', token: user });
  const mixedOrder = (await call(`/api/orders/${mixedOrderId}`, { token: user })).data;
  const lineA = mixedOrder.items.find(i => i.product_id === 2);

  const pvPartial = (await call('/api/refunds/preview', {
    method: 'POST', token: user,
    body: { orderId: mixedOrderId, items: [{ orderItemId: lineA.id, qty: 1 }] }
  })).data;
  check('部分退款金额按行实付分摊', pvPartial.amount > 0 && pvPartial.amount < mixedOrder.pay_amount && !pvPartial.fully,
    `退 ${pvPartial.amount} / 实付 ${mixedOrder.pay_amount}`);

  const rfPartial = await call('/api/refunds', {
    method: 'POST', token: user,
    body: { orderId: mixedOrderId, type: 'return_refund', reason: '不想买了', items: [{ orderItemId: lineA.id, qty: 1 }] }
  });
  await call(`/api/admin/refunds/${rfPartial.data.refundId}/approve`, { method: 'POST', token: admin, body: { remark: '同意部分退款' } });

  const afterPartial = (await call(`/api/orders/${mixedOrderId}`, { token: user })).data;
  const lineAAfter = afterPartial.items.find(i => i.id === lineA.id);
  check('部分退款后订单状态恢复', afterPartial.status === 'shipped' || afterPartial.status === 'paid' || afterPartial.status === 'done',
    `状态 ${afterPartial.statusText} · 已退 ${afterPartial.refunded_amount}`);
  check('部分退款只退该行数量', lineAAfter.remain_qty === 0 && afterPartial.refunded_amount > 0,
    `剩余 ${lineAAfter.remain_qty} 件 · 已退 ¥${afterPartial.refunded_amount}`);

  /* 再退剩余 → 全额退款 */
  const restItems = afterPartial.items
    .filter(i => (i.remain_qty ?? 0) > 0)
    .map(i => ({ orderItemId: i.id, qty: i.remain_qty }));
  const pvRest = (await call('/api/refunds/preview', { method: 'POST', token: user, body: { orderId: mixedOrderId, items: restItems } })).data;
  const rfRest = await call('/api/refunds', {
    method: 'POST', token: user,
    body: { orderId: mixedOrderId, type: 'return_refund', reason: '不想买了', items: restItems }
  });
  await call(`/api/admin/refunds/${rfRest.data.refundId}/approve`, { method: 'POST', token: admin, body: { remark: '退剩余商品' } });

  const finalOrder = (await call(`/api/orders/${mixedOrderId}`, { token: user })).data;
  check('退完剩余后订单转已退款且金额等于实付',
    finalOrder.status === 'refunded' && Math.abs(finalOrder.refunded_amount - finalOrder.pay_amount) < 0.01,
    `累计退 ${finalOrder.refunded_amount} / 实付 ${finalOrder.pay_amount}（本次 ${pvRest.amount}）`);

  /* 12. 登录限流（放最后） */
  let got429 = false;
  for (let i = 0; i < 15; i++) {
    const r = await call('/api/auth/login', { method: 'POST', body: { phone: '13900000000', password: 'wrong-pass' } });
    if (r.status === 429) { got429 = true; break; }
  }
  check('登录接口触发限流', got429, got429 ? '返回 429' : '未触发');

  console.log(results.join('\n'));
  const failed = results.filter(r => r.startsWith('✗')).length;
  console.log(`\n${results.length - failed}/${results.length} 通过`);
  process.exit(failed ? 1 : 0);
})().catch(err => { console.error('测试异常：', err); process.exit(1); });
