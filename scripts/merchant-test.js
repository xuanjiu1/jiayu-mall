/**
 * 商家端 · 多租户隔离验证
 *
 * 三端分离最容易出的问题不是「功能没做」，而是**边界没守住**：
 *   商家 A 拿着合法令牌改到了商家 B 的商品、看到了别家的订单金额、
 *   甚至替别人发了货。这类问题单点功能测试永远发现不了 —— 每个接口单独调都是 200。
 *
 * 所以这个脚本的重点是「不该成功的必须失败」：
 *   越权改价 → 404（不是 403，因为连"存在"都不该告诉对方）
 *   跨店订单发货 → 403（整单归属才可操作）
 *   未审核商家 → 403 + merchantStatus（前端据此显示"审核中"）
 *
 * 运行：npm run test:merchant（需先启动服务）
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
  let json = {};
  try { json = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, ...json };
}

const login = (phone, password) => call('/api/auth/login', { method: 'POST', body: { phone, password } });

const createdProductIds = [];
const createdOrderIds = [];

(async () => {
  console.log('\n商家端 · 多租户隔离验证\n');

  const { ex, close } = require('../server/db');

  /* 清理上一轮遗留的测试商品：中途失败会跳过收尾清理，残留会让「本店 5 件」变成 6 件 */
  const leftover = await ex.prepare("SELECT id FROM products WHERE title LIKE '测试商品 · 多商家链路验证%'").all();
  for (const p of leftover) {
    await ex.prepare('DELETE FROM search_terms WHERE product_id=?').run(p.id);
    await ex.prepare('DELETE FROM product_skus WHERE product_id=?').run(p.id);
    await ex.prepare('DELETE FROM products WHERE id=?').run(p.id);
  }

  /* 清理上一轮遗留的测试店铺，保证脚本可以反复运行 */
  for (const name of ['自动化测试小店', '待驳回测试店']) {
    const old = await ex.prepare('SELECT id,user_id FROM merchants WHERE name=?').get(name);
    if (old) {
      await ex.prepare('DELETE FROM merchants WHERE id=?').run(old.id);
      await ex.prepare("UPDATE users SET role='consumer' WHERE id=?").run(old.user_id);
    }
  }

  /* ------------------------- 准备账号 ------------------------- */
  const m1 = (await login('13900000001', 'merchant888')).data;   // 星耀官方旗舰店
  const m2 = (await login('13900000002', 'merchant888')).data;   // 素界服饰旗舰店
  const m4 = (await login('13900000004', 'merchant888')).data;   // 云岭生鲜自营
  const pending = (await login('13900000009', 'merchant888')).data; // 待审核店铺
  const admin = (await login('18800000000', 'admin888')).data;
  if (!m1 || !m2 || !m4 || !pending || !admin) throw new Error('商家/管理员演示账号登录失败');

  const T1 = m1.token, T2 = m2.token, T4 = m4.token, TA = admin.token;

  /* --------------------- 1. 身份与数据边界 --------------------- */
  console.log('[身份与数据边界]');

  const prof = await call('/api/merchant/profile', { token: T1 });
  check('商家登录后能读到自己的店铺', prof.code === 0 && prof.data.name === '星耀官方旗舰店',
    prof.data ? `${prof.data.name} · ${prof.data.statusText}` : prof.message);

  const prods1 = await call('/api/merchant/products?size=50', { token: T1 });
  const ownIds = new Set((prods1.data?.list || []).map(p => p.id));
  check('商品列表只返回本店商品', prods1.code === 0 && prods1.data.total === 5, `${prods1.data?.total} 件`);

  // 商品 6 属于「素界服饰」（商家 2）
  const otherProduct = await call('/api/merchant/products/6', { token: T1 });
  check('读别家商品 → 404（连存在性都不暴露）', otherProduct.status === 404, otherProduct.message);

  const beforePrice = Number((await ex.prepare('SELECT price FROM products WHERE id=6').get()).price);
  const crossPatch = await call('/api/merchant/products/6', { method: 'PATCH', token: T1, body: { price: 1 } });
  const afterPrice = Number((await ex.prepare('SELECT price FROM products WHERE id=6').get()).price);
  check('越权改价被拦住', crossPatch.status === 404 && afterPrice === beforePrice,
    `价格 ${beforePrice} → ${afterPrice}`);

  const crossStock = await call('/api/merchant/products/6', { method: 'PATCH', token: T1, body: { stock: 99999 } });
  check('越权改库存被拦住', crossStock.status === 404, crossStock.message);

  const adminByMerchant = await call('/api/admin/products', { token: T1 });
  check('商家令牌访问平台接口 → 403', adminByMerchant.status === 403, adminByMerchant.message);

  const consumer = (await login('13800138000', '123456')).data;
  const consumerIn = await call('/api/merchant/profile', { token: consumer.token });
  check('普通买家进商家后台 → 403', consumerIn.status === 403, consumerIn.message);

  const pendingIn = await call('/api/merchant/profile', { token: pending.token });
  check('待审核商家 → 403 且带 merchantStatus',
    pendingIn.status === 403 && pendingIn.merchantStatus === 'pending',
    `${pendingIn.message} · ${pendingIn.merchantStatus}`);

  /* ------------------------ 2. 订单隔离 ------------------------ */
  console.log('\n[订单隔离]');

  const orders1 = await call('/api/merchant/orders?size=50', { token: T1 });
  const orderIds1 = (orders1.data?.list || []).map(o => o.id);
  check('商家订单列表只含本店商品所在订单', orders1.code === 0 && orderIds1.length >= 2,
    `${orderIds1.length} 笔`);

  // 订单 3 只含商家 6 的商品，商家 1 不该看到
  check('看不到与本店无关的订单', !orderIds1.includes(3), `订单列表 ${orderIds1.join(',')}`);
  const peek = await call('/api/merchant/orders/3', { token: T1 });
  check('直接按 id 查别家订单 → 404', peek.status === 404, peek.message);

  // 订单 4 是跨店订单（商家 1 + 商家 5）
  const crossOrder = await call('/api/merchant/orders/4', { token: T1 });
  check('跨店订单可见但标记为跨店', crossOrder.code === 0 && crossOrder.data.crossShop === true,
    `含 ${crossOrder.data?.items?.length} 个本店行项`);
  check('跨店订单不允许商家自行发货', crossOrder.data?.canShip === false);

  const shipCross = await call('/api/merchant/orders/4/ship', { method: 'POST', token: T1, body: { carrier: 'sf' } });
  check('已发货的订单不能重复发货 → 400', shipCross.status === 400, shipCross.message);

  const orderOfM1 = await call('/api/merchant/orders/2', { token: T2 });
  check('别家单店订单 → 404', orderOfM1.status === 404, orderOfM1.message);

  /* --------------------- 3. 上新 → 下单 → 发货 --------------------- */
  console.log('\n[上新 → 下单 → 发货闭环]');

  const goods = await call('/api/merchant/products', {
    method: 'POST', token: T1,
    body: {
      title: '测试商品 · 多商家链路验证',
      subtitle: '自动化测试专用，跑完自动删除',
      categoryId: 1, price: 88, originalPrice: 128, stock: 10,
      emoji: '🧪', hue: 160, tags: '测试,自动',
      specs: [['颜色', ['黑', '白']]]
    }
  });
  check('商家可以发布新商品', goods.code === 0 && !!goods.data?.id, `#${goods.data?.id}`);
  const newId = goods.data?.id;
  if (newId) createdProductIds.push(newId);

  const detail = await call(`/api/merchant/products/${newId}`, { token: T1 });
  check('新商品自动生成 SKU（2 个规格值 → 2 个 SKU）', detail.data?.skus?.length === 2,
    (detail.data?.skus || []).map(s => s.spec).join(' / '));
  const skuStock = (detail.data?.skus || []).reduce((s, k) => s + k.stock, 0);
  check('SKU 库存合计等于提交的库存', skuStock === 10, `${skuStock} / 10`);

  const shopView = await call(`/api/products/${newId}`);
  check('新商品立刻出现在商城（归属正确）',
    shopView.code === 0 && shopView.data.shop === '星耀官方旗舰店',
    shopView.data ? `${shopView.data.title} · ${shopView.data.shop}` : shopView.message);

  const crossEdit = await call(`/api/merchant/products/${newId}`, { method: 'PATCH', token: T2, body: { price: 1 } });
  check('别家商家改不了这个新商品', crossEdit.status === 404, crossEdit.message);

  // 测试买家下单 → 支付（下两笔：单店 / 跨店）
  const buyerPhone = '13700000077';
  let buyer = (await login(buyerPhone, 'test123456')).data;
  if (!buyer) {
    await call('/api/auth/register', {
      method: 'POST', body: { phone: buyerPhone, password: 'test123456', nickname: '商家测试买家' }
    });
    buyer = (await login(buyerPhone, 'test123456')).data;
  }
  let addrList = await call('/api/addresses', { token: buyer.token });
  if (!(addrList.data || []).length) {
    await call('/api/addresses', {
      method: 'POST', token: buyer.token,
      body: { name: '测试买家', phone: buyerPhone, region: '浙江省 杭州市 西湖区', detail: '测试路 1 号', isDefault: true }
    });
    addrList = await call('/api/addresses', { token: buyer.token });
  }
  const addressId = addrList.data[0].id;
  const skuId = detail.data.skus[0].id;

  // ① 只买本店商品 → 单店订单
  const order = await call('/api/orders', {
    method: 'POST', token: buyer.token,
    body: { items: [{ productId: newId, skuId, qty: 2 }], addressId }
  });
  check('买家下单成功', order.code === 0 && !!order.data?.orderId,
    order.code === 0 ? `订单 #${order.data.orderId}` : order.message);
  const orderId = order.data?.orderId;
  if (orderId) createdOrderIds.push(orderId);

  // ② 同时买本店 + 别家商品 → 跨店订单
  const otherDetail = await call('/api/products/6');
  const crossOrderId = await (async () => {
    const r = await call('/api/orders', {
      method: 'POST', token: buyer.token,
      body: {
        items: [
          { productId: newId, skuId, qty: 1 },
          { productId: 6, skuId: (otherDetail.data.skus.find(x => x.stock > 0) || otherDetail.data.skus[0]).id, qty: 1 }
        ],
        addressId
      }
    });
    if (r.code === 0) createdOrderIds.push(r.data.orderId);
    return r.data?.orderId;
  })();
  check('跨店订单（一单含两家商品）创建成功', !!crossOrderId, crossOrderId ? `订单 #${crossOrderId}` : '失败');

  if (!orderId || !crossOrderId) throw new Error('下单失败，后续发货用例无法继续');

  await call(`/api/orders/${orderId}/pay`, { method: 'POST', token: buyer.token });
  await call(`/api/orders/${crossOrderId}/pay`, { method: 'POST', token: buyer.token });

  const newOrder = await call(`/api/merchant/orders/${orderId}`, { token: T1 });
  check('商家能看到这笔新订单且可发货',
    newOrder.code === 0 && newOrder.data.status === 'paid' && newOrder.data.canShip === true,
    `${newOrder.data?.statusText} · 本店金额 ${newOrder.data?.myAmount}`);

  const crossNew = await call(`/api/merchant/orders/${crossOrderId}`, { token: T1 });
  check('跨店订单商家看得到、但不让发',
    crossNew.code === 0 && crossNew.data.crossShop === true && crossNew.data.canShip === false,
    `${crossNew.data?.items?.length} 个本店行项`);

  const crossShip = await call(`/api/merchant/orders/${crossOrderId}/ship`, { method: 'POST', token: T1, body: { carrier: 'sf' } });
  check('商家对跨店订单发货 → 403', crossShip.status === 403, crossShip.message);

  const ship = await call(`/api/merchant/orders/${orderId}/ship`, { method: 'POST', token: T1, body: { carrier: 'sf' } });
  check('商家发货成功', ship.code === 0 && !!ship.data?.trackingNo, `${ship.data?.carrier} ${ship.data?.trackingNo}`);

  const shipped = await call(`/api/merchant/orders/${orderId}`, { token: T1 });
  check('发货后订单转待收货', shipped.data?.status === 'shipped', shipped.data?.statusText);

  const again = await call(`/api/merchant/orders/${orderId}/ship`, { method: 'POST', token: T1, body: { carrier: 'sf' } });
  check('重复发货被拒', again.status === 400, again.message);

  const trail = await call(`/api/orders/${orderId}/logistics`, { token: buyer.token });
  check('物流轨迹已生成节点', (trail.data?.nodes?.length || 0) >= 2,
    `${trail.data?.nodes?.length || 0} 个节点`);

  const otherShip = await call(`/api/merchant/orders/${orderId}/ship`, { method: 'POST', token: T2, body: {} });
  check('别家商家发不了这笔货', otherShip.status === 400 || otherShip.status === 404, otherShip.message);

  // 平台兜底：跨店订单由平台统一发货
  const adminShip = await call(`/api/admin/orders/${crossOrderId}/ship`, { method: 'POST', token: TA, body: { carrier: 'jd' } });
  check('跨店订单由平台统一发货', adminShip.code === 0, adminShip.message);

  /* ------------------------ 4. 售后隔离 ------------------------ */
  console.log('\n[售后隔离]');

  const refunds4 = await call('/api/merchant/refunds', { token: T4 });
  check('商家能看到本店售后单', refunds4.code === 0 && refunds4.data.total >= 1,
    `${refunds4.data?.total} 笔`);

  // 挑一笔「完全属于商家 4」的退款单：跨店的本来就该平台处理，测不出隔离
  const otherRefund = (refunds4.data?.list || []).find(r => !r.crossShop);
  const refunds1 = await call('/api/merchant/refunds?size=50', { token: T1 });
  const ids1 = (refunds1.data?.list || []).map(r => r.id);
  check('看不到别家的售后单',
    !otherRefund || !ids1.includes(otherRefund.id),
    `商家1 可见 ${ids1.length} 笔，商家4 那笔 #${otherRefund?.id ?? '—'} 不在其中`);

  if (otherRefund) {
    const steal = await call(`/api/merchant/refunds/${otherRefund.id}/approve`, { method: 'POST', token: T1, body: {} });
    check('越权处理别家退款 → 404', steal.status === 404, steal.message);
  } else {
    check('越权处理别家退款 → 404', false, '数据里没有单店退款单，无法验证');
  }

  /* ------------------------- 5. 平台侧 ------------------------- */
  console.log('\n[平台侧商家管理]');

  const list = await call('/api/admin/merchants?size=50', { token: TA });
  check('平台能看到全部商家', list.code === 0 && list.data.total >= 9, `${list.data?.total} 家`);
  check('商家状态统计正确',
    list.data?.counts?.active >= 8 && list.data?.counts?.pending >= 1,
    `营业 ${list.data?.counts?.active} / 待审 ${list.data?.counts?.pending}`);

  const kpi = await call('/api/admin/stats', { token: TA });
  check('平台看板含商家指标',
    kpi.data?.kpi?.merchants >= 8 && kpi.data?.kpi?.pendingMerchants >= 1,
    `商家 ${kpi.data?.kpi?.merchants} · 待审 ${kpi.data?.kpi?.pendingMerchants}`);

  // 新用户入驻 → 审核通过 → 进后台 → 停用
  const joinPhone = '13600000088';
  await call('/api/auth/register', {
    method: 'POST', body: { phone: joinPhone, password: 'test123456', nickname: '入驻测试' }
  });
  const applicant = (await login(joinPhone, 'test123456')).data;

  const apply = await call('/api/merchant/apply', {
    method: 'POST', token: applicant.token,
    body: { name: '自动化测试小店', intro: '入驻流程验证用', contact: joinPhone }
  });
  check('普通用户可以提交入驻申请', apply.code === 0 && apply.data.status === 'pending',
    apply.data?.statusText);

  const applyAgain = await call('/api/merchant/apply', {
    method: 'POST', token: applicant.token, body: { name: '重复申请', contact: joinPhone }
  });
  check('重复申请被拒（提示审核中）', applyAgain.code !== 0, applyAgain.message);

  const notYet = await call('/api/merchant/profile', { token: applicant.token });
  check('审核前进不了商家后台', notYet.status === 403 && notYet.merchantStatus === 'pending', notYet.message);

  const inList = await call('/api/admin/merchants?status=pending&size=50', { token: TA });
  const applicantRow = (inList.data?.list || []).find(m => m.name === '自动化测试小店');
  check('平台待审核列表里能看到这条申请', !!applicantRow, applicantRow ? `#${applicantRow.id}` : '未找到');

  if (applicantRow) {
    const approve = await call(`/api/admin/merchants/${applicantRow.id}/review`, {
      method: 'POST', token: TA, body: { action: 'approve' }
    });
    check('平台审核通过', approve.code === 0 && approve.data.status === 'active', approve.data?.statusText);

    const canEnter = await call('/api/merchant/profile', { token: applicant.token });
    check('通过后立刻能进商家后台', canEnter.code === 0 && canEnter.data.name === '自动化测试小店');

    const suspend = await call(`/api/admin/merchants/${applicantRow.id}/suspend`, { method: 'POST', token: TA });
    check('平台可以停用店铺', suspend.code === 0);

    const blocked = await call('/api/merchant/profile', { token: applicant.token });
    check('停用后商家端被拦住', blocked.status === 403 && blocked.merchantStatus === 'suspended',
      blocked.message);

    await call(`/api/admin/merchants/${applicantRow.id}/resume`, { method: 'POST', token: TA });
  }

  // 驳回流程
  const rejectPhone = '13600000099';
  await call('/api/auth/register', {
    method: 'POST', body: { phone: rejectPhone, password: 'test123456', nickname: '驳回测试' }
  });
  const rejectedUser = (await login(rejectPhone, 'test123456')).data;
  await call('/api/merchant/apply', {
    method: 'POST', token: rejectedUser.token,
    body: { name: '待驳回测试店', contact: rejectPhone }
  });
  const pendingList = await call('/api/admin/merchants?status=pending&size=50', { token: TA });
  const rejectRow = (pendingList.data?.list || []).find(m => m.name === '待驳回测试店');
  if (rejectRow) {
    const reject = await call(`/api/admin/merchants/${rejectRow.id}/review`, {
      method: 'POST', token: TA, body: { action: 'reject', reason: '资料不完整' }
    });
    check('平台可以驳回入驻', reject.code === 0 && reject.data.status === 'rejected');

    const reBlocked = await call('/api/merchant/profile', { token: rejectedUser.token });
    check('被驳回后商家端提示已驳回',
      reBlocked.status === 403 && reBlocked.merchantStatus === 'rejected', reBlocked.message);
  }

  /* ---------------------- 6. 看板口径（跨店归因） ---------------------- */
  console.log('\n[看板口径]');

  const dash = await call('/api/merchant/dashboard', { token: T1 });
  const dbSales = Number((await ex.prepare(`
    SELECT COALESCE(SUM(oi.price*oi.qty),0) s FROM order_items oi JOIN orders o ON o.id=oi.order_id
    WHERE oi.merchant_id=1 AND o.status IN ('paid','shipped','done')`).get()).s);
  check('看板销售额 = 本店行项小计（不是整单金额）',
    Math.abs(Number(dash.data?.stats?.sales?.total) - dbSales) < 0.01,
    `接口 ${dash.data?.stats?.sales?.total} / 库 ${dbSales}`);

  check('看板趋势补齐 7 天', (dash.data?.trend || []).length === 7,
    (dash.data?.trend || []).map(t => t.label).join(' '));

  /* --------------------------- 收尾清理 --------------------------- */
  // 删除测试商品与测试订单，避免污染演示数据
  for (const id of createdProductIds) {
    await ex.prepare('DELETE FROM search_terms WHERE product_id=?').run(id);
    await ex.prepare('DELETE FROM product_skus WHERE product_id=?').run(id);
    await ex.prepare('DELETE FROM products WHERE id=?').run(id);
  }
  for (const id of createdOrderIds) {
    await ex.prepare('DELETE FROM logistics_nodes WHERE order_id=?').run(id);
    await ex.prepare('DELETE FROM order_items WHERE order_id=?').run(id);
    await ex.prepare('DELETE FROM orders WHERE id=?').run(id);
  }
  // 入驻测试留下的店铺不影响商城展示，保留（平台页可以看到"已驳回/营业中"两种状态）
  await close();

  console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项\n`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(async err => {
  console.error('\n测试异常：', err);
  try {
    const { close } = require('../server/db');
    await close();
  } catch { /* ignore */ }
  process.exit(1);
});
