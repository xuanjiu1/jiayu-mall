/**
 * 端到端自检：用 Chrome DevTools Protocol 打开页面、点击交互、收集 JS 异常
 * 运行：node scripts/e2e.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

/**
 * Chrome 路径不要写死。
 * 之前只写了 Windows 的默认安装路径，本地能跑，但 CI（Linux 容器）上根本启动不了 ——
 * 那种失败会伪装成「页面没渲染」，排查很久才发现是浏览器都没起来。
 * 优先读 CHROME_PATH，再按平台常见路径逐个探测。
 */
const CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean).find(p => { try { return fs.existsSync(p); } catch { return false; } });

const PORT = 9333;
const BASE = 'http://localhost:3000';
const PROFILE = path.join(__dirname, '..', '.chrome-e2e');

const sleep = ms => new Promise(r => setTimeout(r, ms));

if (!CHROME) {
  console.error('未找到 Chrome。请安装 Chrome/Chromium，或用 CHROME_PATH 指定可执行文件路径。');
  process.exit(1);
}

(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    // 容器里通常以 root 运行、/dev/shm 只有 64MB，不加这两个参数会直接崩
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, '--window-size=1440,1000',
    'about:blank'
  ], { stdio: 'ignore' });

  let target = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find(t => t.type === 'page');
      if (target) break;
    } catch { /* 等待启动 */ }
    await sleep(250);
  }
  if (!target) { console.error('无法连接 Chrome'); chrome.kill(); process.exit(1); }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  let seq = 0;
  const errors = [];

  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('EXCEPTION: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push('CONSOLE: ' + msg.params.args.map(a => a.value ?? a.description).join(' '));
    }
  });
  await new Promise(r => ws.addEventListener('open', r));

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, m => m.error ? reject(new Error(method + ': ' + m.error.message)) : resolve(m.result));
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(method + ' timeout')); } }, 15000);
  });

  await send('Runtime.enable');
  await send('Page.enable');

  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  };

  const goto = async (hash, wait = 900) => {
    await send('Page.navigate', { url: BASE + '/' + hash });
    await sleep(wait);
  };

  const log = [];
  const check = (name, ok, extra = '') => {
    log.push(`${ok ? '✓' : '✗'} ${name}${extra ? ' · ' + extra : ''}`);
  };

  // 1. 首页
  await goto('#/');
  const home = await evaluate(`(() => ({
    cards: document.querySelectorAll('.p-card').length,
    slides: document.querySelectorAll('.carousel-slide').length,
    seckill: document.querySelectorAll('.seckill-card-item').length,
    title: document.title
  }))()`);
  check('首页渲染', home.cards >= 15 && home.slides === 3 && home.seckill === 4,
    `商品卡 ${home.cards} / 轮播 ${home.slides} / 秒杀 ${home.seckill}`);

  // 2. 搜索
  await evaluate(`(() => { const i = document.querySelector('#searchInput'); i.value='耳机'; document.querySelector('#searchForm').dispatchEvent(new Event('submit',{cancelable:true,bubbles:true})); })()`);
  await sleep(1200);
  const search = await evaluate(`(() => ({
    hash: location.hash,
    count: document.querySelectorAll('.p-card').length,
    title: document.querySelector('.crumbs span:last-child')?.textContent
  }))()`);
  check('搜索「耳机」', search.hash.includes('q=') && search.count > 0, `${search.count} 个结果`);

  // 3. 列表筛选 + 排序 + 分页
  await goto('#/list?category=1');
  await evaluate(`document.querySelector('[data-sort="price_asc"]').click()`);
  await sleep(900);
  const sorted = await evaluate(`(() => [...document.querySelectorAll('.p-price .num')].map(e => parseFloat(e.textContent)))()`);
  const asc = sorted.every((v, i) => i === 0 || sorted[i - 1] <= v);
  check('价格升序排序', asc, sorted.slice(0, 5).join(', '));

  await goto('#/list');
  await evaluate(`document.querySelector('.pagination button[data-page="2"]').click()`);
  await sleep(1000);
  const pager = await evaluate(`(() => ({
    page: document.querySelector('.pagination button.on')?.textContent,
    items: document.querySelectorAll('.p-card').length,
    total: document.querySelector('#resultCount b')?.textContent
  }))()`);
  check('分页跳转', pager.page === '2' && pager.items > 0, `第 ${pager.page} 页 / 共 ${pager.total} 件`);

  // 4. 商品详情 → 加入购物车（未登录应跳登录）
  await goto('#/product/2');
  const detail = await evaluate(`(() => ({
    title: document.querySelector('.d-title')?.textContent,
    orig: !!document.querySelector('.price-panel del'),
    specs: document.querySelectorAll('.spec-options').length,
    tabs: document.querySelectorAll('.detail-tabs .heads button').length
  }))()`);
  check('详情页渲染', !!detail.title && detail.orig && detail.specs >= 1 && detail.tabs === 3,
    `${detail.title} · 划线价 ${detail.orig ? '有' : '无'} · 规格 ${detail.specs}`);

  await evaluate(`document.querySelector('#addCart').click()`);
  await sleep(800);
  const redirect = await evaluate(`location.hash`);
  check('未登录加购跳登录', redirect.startsWith('#/login'), redirect);

  // 4.1 短信登录入口（只验证 UI 结构；发码与登录链路由 test:captcha 覆盖，
  //     避免 e2e 受 60 秒重发间隔影响而变得不稳定）
  const ways = await evaluate(`(() => ({
    tabs: [...document.querySelectorAll('#wayTabs button')].map(b => b.textContent.trim()),
    pwdVisible: !document.querySelector('#passwordField').hidden,
    smsVisible: !document.querySelector('#smsField').hidden
  }))()`);
  check('登录页有短信验证码入口', ways.tabs.length === 2 && ways.pwdVisible && !ways.smsVisible,
    ways.tabs.join(' / '));

  await evaluate(`document.querySelector('#wayTabs button[data-way="sms"]').click()`);
  await sleep(300);
  const smsUi = await evaluate(`(() => ({
    pwdHidden: document.querySelector('#passwordField').hidden,
    smsVisible: !document.querySelector('#smsField').hidden,
    send: document.querySelector('#smsBtn')?.textContent.trim(),
    submit: document.querySelector('#submitBtn').textContent.trim()
  }))()`);
  check('切到短信登录后隐藏密码框、出现获取按钮',
    smsUi.pwdHidden && smsUi.smsVisible && /获取验证码/.test(smsUi.send) && /短信/.test(smsUi.submit),
    `${smsUi.send} / ${smsUi.submit}`);

  // 4.2 图形验证码挑战：先失败 2 次（接口直调），第 3 次走表单 → 应弹出验证码行
  const challengePhone = '137' + String(Date.now()).slice(-8);
  await evaluate(`(async () => {
    for (let i = 0; i < 2; i++) {
      await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: '${challengePhone}', password: 'wrong-pass' })
      });
    }
  })()`);
  await evaluate(`(() => {
    document.querySelector('#wayTabs button[data-way="password"]').click();
    document.querySelector('#phone').value = '${challengePhone}';
    document.querySelector('#password').value = 'wrong-pass';
    document.querySelector('#authForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  })()`);
  await sleep(1800);
  const captchaUi = await evaluate(`(() => ({
    shown: !document.querySelector('#captchaRow').hidden,
    hasSvg: !!document.querySelector('#captchaImg svg'),
    chars: document.querySelectorAll('#captchaImg svg text').length,
    input: !!document.querySelector('#captchaCode')
  }))()`);
  check('连续失败 3 次后弹出图形验证码',
    captchaUi.shown && captchaUi.hasSvg && captchaUi.chars === 4 && captchaUi.input,
    `${captchaUi.chars} 个字符`);

  // 5. 登录
  await evaluate(`(() => { document.querySelector('#phone').value='13800138000'; document.querySelector('#password').value='123456'; document.querySelector('#authForm').dispatchEvent(new Event('submit',{cancelable:true,bubbles:true})); })()`);
  await sleep(1500);
  const logged = await evaluate(`(() => ({ token: !!localStorage.getItem('jy_token'), hash: location.hash, badge: document.querySelector('#cartBadge')?.textContent }))()`);
  check('演示账号登录', logged.token, `跳转 ${logged.hash} / 角标 ${logged.badge}`);

  // 6. 加购
  await goto('#/product/2');
  await evaluate(`document.querySelector('[data-spec="0"] button:nth-child(2)').click(); document.querySelector('#addCart').click()`);
  await sleep(1200);
  const badge = await evaluate(`document.querySelector('#cartBadge')?.textContent`);
  check('加入购物车', Number(badge) > 0, `购物车角标 ${badge}`);

  // 7. 购物车 → 结算
  await goto('#/cart');
  const cart = await evaluate(`(async () => {
    const r = await fetch('/api/cart', { headers: { Authorization: 'Bearer ' + localStorage.getItem('jy_token') } });
    const d = (await r.json()).data;
    return {
      rows: document.querySelectorAll('.cart-row').length,
      serverRows: d.items.length,
      total: document.querySelector('.summary .total b')?.textContent,
      checked: document.querySelectorAll('.cart-row .check.on').length
    };
  })()`);
  check('购物车页', cart.rows > 0 && cart.checked === cart.rows && cart.rows === cart.serverRows,
    `DOM ${cart.rows} 行 / 接口 ${cart.serverRows} 行 / 应付 ${cart.total}`);

  await evaluate(`document.querySelector('#payBtn').click()`);
  await sleep(1200);
  const checkout = await evaluate(`(() => ({
    hash: location.hash,
    addrs: document.querySelectorAll('.addr-card[data-addr]').length,
    total: document.querySelector('.summary .total b')?.textContent
  }))()`);
  check('进入结算页', checkout.hash === '#/checkout' && checkout.addrs > 0, `地址 ${checkout.addrs} 个 / 应付 ${checkout.total}`);

  // 8. 提交订单 → 支付
  await evaluate(`document.querySelector('#submitOrder').click()`);
  await sleep(1500);
  const payModal = await evaluate(`(() => ({
    modal: !!document.querySelector('.modal'),
    amount: document.querySelector('.pay-amount')?.textContent
  }))()`);
  check('提交订单弹收银台', payModal.modal, `金额 ${payModal.amount}`);

  await evaluate(`document.querySelector('[data-paynow]').click()`);
  await sleep(1600);
  const paid = await evaluate(`document.querySelector('.pay-success h3')?.textContent`);
  check('模拟支付', paid === '支付成功', paid);

  // 9. 订单页
  await evaluate(`document.querySelector('[data-go]').click()`);
  await sleep(1300);
  const orders = await evaluate(`(() => ({
    hash: location.hash,
    cards: document.querySelectorAll('.order-card').length,
    first: document.querySelector('.order-head .st')?.textContent
  }))()`);
  check('订单列表', orders.hash === '#/orders' && orders.cards > 0, `${orders.cards} 单 / 首单状态 ${orders.first}`);

  // 10. 个人中心
  await goto('#/user');
  const user = await evaluate(`(() => ({
    stats: document.querySelectorAll('.stat-box').length,
    name: document.querySelector('.user-profile .name')?.textContent
  }))()`);
  check('个人中心', user.stats === 3, `${user.name}`);

  // 11. 收藏页
  await goto('#/user?tab=fav');
  const fav = await evaluate(`document.querySelectorAll('.p-card').length`);
  check('收藏列表', fav >= 1, `${fav} 件`);

  // 12. 移动端布局
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await goto('#/');
  const mobile = await evaluate(`(() => {
    const grid = getComputedStyle(document.querySelector('.product-grid')).gridTemplateColumns.split(' ').length;
    const overflow = document.documentElement.scrollWidth > window.innerWidth + 2;
    return { cols: grid, overflow, w: window.innerWidth, sw: document.documentElement.scrollWidth };
  })()`);
  check('移动端布局', mobile.cols === 2 && !mobile.overflow, `${mobile.cols} 列 / 横向溢出 ${mobile.overflow ? '有' : '无'}`);
  await send('Emulation.clearDeviceMetricsOverride');

  /* ---------------- 13. 平台端（/admin/） ---------------- */
  await send('Page.navigate', { url: BASE + '/admin/' });
  await sleep(1300);
  const adminGate = await evaluate(`(() => ({
    gate: !document.querySelector('#gate')?.hidden,
    title: document.title
  }))()`);
  check('平台端登录门禁', adminGate.gate && adminGate.title.includes('佳屿平台'), adminGate.title);

  await evaluate(`(() => {
    document.querySelector('#gPhone').value = '18800000000';
    document.querySelector('#gPass').value = 'admin888';
    document.querySelector('#gateForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  })()`);
  await sleep(2000);
  const adminApp = await evaluate(`(() => ({
    app: !document.querySelector('#app')?.hidden,
    nav: [...document.querySelectorAll('#sideNav a')].map(a => a.textContent.replace(/\\s+/g, ' ').trim())
  }))()`);
  check('平台端登录进入看板', adminApp.app && adminApp.nav.length === 6, `${adminApp.nav.length} 个菜单`);

  await evaluate(`location.hash = '#/merchants'`);
  await sleep(1400);
  const adminMer = await evaluate(`(() => ({
    rows: document.querySelectorAll('.list tbody tr').length,
    title: document.querySelector('#pageTitle')?.textContent,
    first: document.querySelector('.list tbody .t')?.textContent
  }))()`);
  check('平台端商家管理列表', adminMer.rows >= 8 && adminMer.title === '商家管理',
    `${adminMer.rows} 家 / 首家 ${adminMer.first}`);

  /* ---------------- 14. 商家端（/merchant/） ---------------- */
  await send('Page.navigate', { url: BASE + '/merchant/' });
  await sleep(1300);
  const merGate = await evaluate(`(() => ({
    gate: !document.querySelector('#gate')?.hidden,
    title: document.title
  }))()`);
  check('商家端登录门禁（管理员令牌进不来）', merGate.gate && merGate.title.includes('佳屿商家'), merGate.title);

  await evaluate(`(() => {
    document.querySelector('#gPhone').value = '13900000001';
    document.querySelector('#gPass').value = 'merchant888';
    document.querySelector('#gateForm').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  })()`);
  await sleep(2600);
  const merApp = await evaluate(`(() => ({
    app: !document.querySelector('#app')?.hidden,
    shop: document.querySelector('#shopName')?.textContent,
    kpis: document.querySelectorAll('.kpi').length,
    nav: document.querySelectorAll('#sideNav a').length,
    bars: document.querySelectorAll('.chart .col').length
  }))()`);
  check('商家端进入经营概况', merApp.app && merApp.kpis === 4 && merApp.bars === 7,
    `${merApp.shop} · ${merApp.kpis} 个指标 / ${merApp.bars} 天趋势`);

  await evaluate(`location.hash = '#/products'`);
  await sleep(1400);
  const merProducts = await evaluate(`(() => ({
    rows: document.querySelectorAll('.list tbody tr').length,
    total: document.querySelector('.toolbar .spacer')?.textContent
  }))()`);
  check('商家端商品列表只显示本店 5 件', merProducts.rows === 5, merProducts.total);

  await evaluate(`location.hash = '#/orders'`);
  await sleep(1400);
  const merOrders = await evaluate(`(() => ({
    rows: document.querySelectorAll('.list tbody tr').length,
    tabs: document.querySelectorAll('#oseg button').length
  }))()`);
  check('商家端订单列表', merOrders.rows >= 1 && merOrders.tabs === 4, `${merOrders.rows} 笔 / ${merOrders.tabs} 个状态页`);

  await evaluate(`location.hash = '#/refunds'`);
  await sleep(1400);
  const merRefunds = await evaluate(`(() => ({
    title: document.querySelector('#pageTitle')?.textContent,
    tabs: document.querySelectorAll('#rseg button').length
  }))()`);
  check('商家端售后页', merRefunds.title === '售后处理' && merRefunds.tabs === 4, `${merRefunds.tabs} 个筛选项`);

  await evaluate(`location.hash = '#/shop'`);
  await sleep(1400);
  const merShop = await evaluate(`(() => ({
    name: document.querySelector('#sName')?.value,
    logo: document.querySelector('#sLogo')?.value
  }))()`);
  check('商家端店铺设置', merShop.name === '星耀官方旗舰店', `${merShop.logo} ${merShop.name}`);

  // 清掉本地会话，避免影响后续手工调试
  await evaluate(`localStorage.removeItem('jy_token'); localStorage.removeItem('jy_user');`);

  console.log('\n' + log.join('\n'));
  if (errors.length) {
    console.log('\n运行时错误：');
    [...new Set(errors)].forEach(e => console.log('  ! ' + e));
  } else {
    console.log('\n无 JS 运行时错误');
  }

  ws.close();
  chrome.kill();
  fs.rmSync(PROFILE, { recursive: true, force: true });
  process.exit(errors.length ? 2 : 0);
})().catch(err => {
  console.error('E2E 失败：', err.message);
  process.exit(1);
});
