/* 应用入口：路由 + 头部交互 + 分类弹层 */
import { api, auth } from './api.js';
import { toast, confirmDialog, refreshCartBadge, $, $$, esc } from './ui.js';
import { groupsOf } from './data/menu.js';
import { CITIES, DEFAULT_CITY, CITY_KEY, nearestCity } from './data/cities.js';

import Home from './views/home.js';
import List from './views/list.js';
import Seckill from './views/seckill.js';
import Detail from './views/detail.js';
import Cart from './views/cart.js';
import Checkout from './views/checkout.js';
import Orders from './views/orders.js';
import User from './views/user.js';
import Login from './views/login.js';
import Coupons from './views/coupons.js';
import Shop from './views/shop.js';
import QrConfirm from './views/qr-confirm.js';
import Channel from './views/channel.js';
import Help from './views/help.js';

/*
 * inner: true = 手机端的「内页」。
 * 这类页面（购物车、订单、个人中心…）不是逛商品的场景，手机上要有返回键 +
 * 标题栏，并且把商城搜索头部收起来 —— 之前进「我的订单」只能靠底部 tab
 * 再点一次「我的」才能回去，等于没有导航。
 */
const routes = [
  { re: /^\/?$/, view: Home, title: '佳屿商城 - 正品好物，次日送达' },
  { re: /^\/list$/, view: List, title: '商品列表' },
  { re: /^\/seckill$/, view: Seckill, title: '限时秒杀' },
  { re: /^\/product\/(\d+)$/, view: Detail, keys: ['id'], title: '商品详情' },
  { re: /^\/shop\/(.+)$/, view: Shop, keys: ['name'], title: '店铺' },
  { re: /^\/cart$/, view: Cart, title: '我的购物车', inner: true },
  { re: /^\/checkout$/, view: Checkout, title: '确认订单', inner: true, back: '#/cart' },
  { re: /^\/orders$/, view: Orders, title: '我的订单', inner: true, back: '#/user' },
  { re: /^\/user$/, view: User, title: '个人中心', inner: true, back: '#/' },
  /* 个人中心的每个功能都是独立地址：手机上点进去就是新页面，可刷新、可分享、有返回 */
  { re: /^\/user\/([a-z]+)$/, view: User, keys: ['sub'], title: '个人中心', inner: true, back: '#/user' },
  { re: /^\/login$/, view: Login, title: '登录 / 注册', inner: true },
  { re: /^\/coupons$/, view: Coupons, title: '领券中心', inner: true },
  { re: /^\/channel\/([a-z]+)$/, view: Channel, keys: ['slug'], title: '频道专区' },
  { re: /^\/help(?:\/([a-z]+))?$/, view: Help, keys: ['slug'], title: '帮助中心', inner: true },
  { re: /^\/qr\/([A-Za-z0-9_-]+)$/, view: QrConfirm, keys: ['ticket'], title: '扫码登录' }
];

let main = document.getElementById('app');
let cleanup = null;
let token = 0;

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [rawPath, qs] = raw.split('?');
  /*
   * 去掉结尾多余的斜杠：#/user/ 和 #/user 应该是同一页。
   * 否则手输地址、或从别处复制来的带斜杠链接会直接掉进 404。
   */
  const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') || '/' : rawPath;
  return { path, query: new URLSearchParams(qs || '') };
}

function setActiveNav(path) {
  const map = { '/': '#/', '/seckill': '#/seckill', '/list': '#/list' };
  $$('.nav-links a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === (map[path] || '')));
  // 移动端底部 tab：用前缀匹配，详情页归到首页、结算页归到购物车、个人中心子页归到「我的」
  const tab = path.startsWith('/product') ? '/'
    : path.startsWith('/checkout') ? '/cart'
      : path.startsWith('/user') ? '/user'
        : path;
  $$('#mTabbar a').forEach(a => a.classList.toggle('on', a.dataset.tab === tab));
}

/* ---------------------- 移动端内页顶栏 ---------------------- */

const M_BAR_Q = '(max-width: 768px)';
let navHops = 0;          // 站内跳转次数：≤1 说明是直接打开，返回只能回首页
let activeRoute = null;   // 记住当前路由，窗口尺寸变化时要重算
let activePath = '';

/* 个人中心子页在顶栏上的标题：不能一律叫「个人中心」，否则用户不知道自己在哪 */
const USER_SUB_TITLE = {
  fav: '我的收藏',
  coupons: '我的优惠券',
  address: '收货地址',
  profile: '账户资料'
};

function barTitleFor(path, route) {
  const m = String(path || '').match(/^\/user\/([a-z]+)$/);
  if (m && USER_SUB_TITLE[m[1]]) return USER_SUB_TITLE[m[1]];
  return (route && route.title) || '页面';
}

/**
 * 内页（购物车/订单/个人中心/领券/帮助/登录）在手机上显示「‹ 标题」顶栏，
 * 同时把商城搜索头部收起来。
 * 用 class 而不是 hidden 属性：CSS 里 .m-page-bar.is-on 的 display:flex
 * 会盖掉 UA 的 [hidden]{display:none}，两者混用必然有一个不生效。
 */
function syncMobileBar(route, path) {
  const bar = document.getElementById('mPageBar');
  if (!bar) return;

  const on = !!(route && route.inner) && window.matchMedia(M_BAR_Q).matches;
  document.body.classList.toggle('is-inner', on);
  bar.classList.toggle('is-on', on);
  bar.hidden = !on;      // 视觉由 .is-on 控制，hidden 只负责无障碍语义，两者保持一致

  if (on) {
    const t = document.getElementById('mpbTitle');
    if (t) t.textContent = barTitleFor(path, route);
  }
}

document.getElementById('mpbBack')?.addEventListener('click', () => {
  /*
   * 有站内历史就返回上一页；直接打开（例如把 #/user/profile 收藏后进来）
   * 则回到这页约定的上级：个人中心子页 → #/user，订单 → #/user，其余 → 首页。
   * 统一回首页会把「账户资料」的返回变成跳出个人中心，很反直觉。
   */
  if (navHops > 1) history.back();
  else location.hash = (activeRoute && activeRoute.back) || '#/';
});

window.addEventListener('resize', () => syncMobileBar(activeRoute, activePath), { passive: true });

async function render() {
  syncHeader();               // 每次切页同步登录态/角标，登录后头部即时更新
  const { path, query } = parseHash();
  const route = routes.find(r => r.re.test(path));
  const myToken = ++token;

  /*
   * 把当前路由挂到 body 上，CSS 才有办法按页面调整整体框架。
   * 最典型的用法：手机端的「我的」是 App 内页，不该顶着商城的搜索栏，
   * 而首页 / 列表 / 详情又必须留着它 —— 这只能按路由区分，不能一刀切。
   */
  document.body.dataset.route = path;

  activeRoute = route;
  activePath = path;
  navHops += 1;
  syncMobileBar(route, path);

  cleanup?.(); cleanup = null;

  /*
   * 换一个全新的空 #app 节点再渲染。
   *
   * 旧视图如果还有请求在飞（网速慢时很常见），它手里拿的 root 是已经脱离文档的
   * 旧节点，await 回来写 innerHTML 也只写进旧节点 —— 不会把用户刚点开的新页面覆盖掉。
   * 顺带解决「事件委托绑在 main 上、每次进页面又绑一遍」的累积问题：
   * 节点换了，旧监听随旧节点一起消失。
   */
  const fresh = main.cloneNode(false);
  main.replaceWith(fresh);
  main = fresh;

  window.scrollTo({ top: 0 });
  hideMega();

  if (!route) {
    main.innerHTML = `<div class="page"><div class="card" style="margin:60px 0"><div class="empty">
      <div class="ico">🧭</div><p>页面走丢了</p>
      <a class="btn btn-primary btn-sm" style="margin-top:18px" href="#/">回到首页</a></div></div></div>`;
    document.title = '页面不存在 - 佳屿商城';
    return;
  }

  const match = path.match(route.re);
  const params = {};
  (route.keys || []).forEach((k, i) => { params[k] = match[i + 1]; });

  main.innerHTML = `<div class="page" style="padding:60px 0;display:flex;justify-content:center">
    <div class="skeleton" style="width:54px;height:54px;border-radius:50%"></div></div>`;

  try {
    const ret = await route.view(main, params, query);
    if (myToken !== token) return;      // 已切换到新路由，丢弃过期视图
    if (typeof ret === 'function') cleanup = ret;
    // 个人中心子页用「我的收藏」这类具体标题，别一律叫「个人中心」
    // 首页标题本身已经是「佳屿商城 - …」，再拼一次就成了「… - 佳屿商城 - 佳屿商城」
    const pageTitle = barTitleFor(path, route);
    document.title = pageTitle.includes('佳屿商城') ? pageTitle : `${pageTitle} - 佳屿商城`;
    setActiveNav(path);
    syncHeaderWidth();
    /*
     * 渲染完成后再复位一次滚动。
     * 开头那次 scrollTo 发生时 #app 还是骨架屏（很矮），浏览器会把 scrollY 夹到 0；
     * 但真机上从页脚位置点底部导航时，新页面渲染完成前的滚动位置会被保留，
     * 结果人停在页脚看着「购物指南 / 购物流程」，以为跳错页了。
     */
    window.scrollTo(0, 0);
  } catch (err) {
    if (myToken !== token) return;
    console.error(err);
    main.innerHTML = `<div class="page"><div class="card" style="margin:60px 0"><div class="empty">
      <div class="ico">⚠️</div><p>${esc(err.message || '页面加载失败')}</p>
      <button class="btn btn-ghost btn-sm" style="margin-top:18px" onclick="location.reload()">重新加载</button>
    </div></div></div>`;
  }
}

/* ------------------------------ 头部状态同步 ------------------------------ */
function syncHeader() {
  const topAdmin = document.getElementById('topAdmin');
  const topAdminSep = document.getElementById('topAdminSep');
  const isAdmin = auth.isLogin && auth.user?.role === 'admin';
  topAdmin.hidden = !isAdmin;
  topAdminSep.hidden = !isAdmin;

  // 商家入口：待审核的商家也显示，点进去能看到「审核中」而不是一脸茫然
  const topMerchant = document.getElementById('topMerchant');
  const topMerchantSep = document.getElementById('topMerchantSep');
  const isMerchant = auth.isLogin && auth.user?.role === 'merchant';
  if (topMerchant) topMerchant.hidden = !isMerchant;
  if (topMerchantSep) topMerchantSep.hidden = !isMerchant;

  const topLogin = document.getElementById('topLogin');
  const topRegister = document.getElementById('topRegister');
  const topLogout = document.getElementById('topLogout');

  if (auth.isLogin && auth.user) {
    topLogin.textContent = `Hi，${auth.user.nickname}`;
    topLogin.href = '#/user';
    topLogin.classList.add('is-in');
    // 已登录就不该再出现「免费注册」，同时把退出入口放到这一排
    if (topRegister) topRegister.hidden = true;
    if (topLogout) topLogout.hidden = false;
  } else {
    topLogin.textContent = '亲，请登录';
    topLogin.href = '#/login';
    topLogin.classList.remove('is-in');
    if (topRegister) topRegister.hidden = false;
    if (topLogout) topLogout.hidden = true;
  }
  /*
   * 「新人专享 188 元券包」这张卡原来写死 href="#/login"，
   * 于是已登录的用户点它也会被送到登录页，看起来就是「明明登录了还让我登录」。
   * 这里按登录态分流：已登录直接去领券中心，未登录先去登录、登录后回到领券中心。
   */
  const promo = document.getElementById('promoNewcomer');
  if (promo) {
    promo.setAttribute('href', auth.isLogin
      ? '#/coupons'
      : `#/login?redirect=${encodeURIComponent('#/coupons')}`);
  }

  refreshCartBadge();
}

/* --------------------- 搜索区与导航栏两端对齐 --------------------- */

/**
 * 搜索区的宽度 = 导航栏从「佳屿自营」左缘到「超级立减」右缘。
 *
 * 导航栏 8 个频道和搜索区都是居中的（center / left:50%），
 * 中心线一致 + 宽度一致，两端的对齐就是算出来的必然结果，不用再对齐偏移。
 *
 * 为什么必须用 JS 量宽度：
 *   8 个中文标签 + 固定 gap + emoji 图标的实际排版宽度随字体渲染浮动，
 *   CSS 无法得知。
 *
 * 为什么不会死循环：
 *   --search-w 只作用于 .search-wrap 的宽度，不改变导航栏自身排版，
 *   量一次即收敛。
 */
function syncHeaderWidth() {
  const header = document.querySelector('.header-inner');
  const inner = document.querySelector('.channel-inner');
  if (!header || !inner) return;

  /* 8 个频道的总宽（排除绝对定位的「全部分类」） */
  const items = [...inner.querySelectorAll('.ch-item:not(.ch-all)')];
  if (items.length < 2) return;

  const first = items[0].getBoundingClientRect();
  const last = items[items.length - 1].getBoundingClientRect();
  const navW = Math.round(last.right - first.left);
  if (navW < 200) return;

  /*
   * 居中之后要保证右端不压到红包卡：
   * 搜索区右端 = 容器宽/2 + 宽/2，必须 ≤ 容器宽 - 红包卡宽 - 间距，
   * 也就是 宽 ≤ 容器宽 - 2 × (红包卡宽 + 间距)。
   * 容器不够宽时只能让搜索区比导航栏窄一点，宁可差几像素也不能重叠。
   */
  const cw = header.getBoundingClientRect().width;
  const promo = header.querySelector('.promo-card');
  const promoVisible = promo && promo.offsetParent !== null;
  const reserve = promoVisible ? promo.getBoundingClientRect().width + 20 : 20;
  const maxW = cw - 2 * reserve;

  const w = Math.max(320, Math.min(navW, maxW));
  document.documentElement.style.setProperty('--search-w', `${w}px`);

  /*
   * logo 区宽度 = 搜索栏左边缘 − 0.5cm（19px）。
   * 搜索栏水平居中，左边缘 = (容器宽 − 搜索栏宽) / 2。
   */
  const HALF_CM = 19;
  const searchLeft = (cw - w) / 2;
  const logoBox = Math.max(140, Math.round(searchLeft - HALF_CM));
  document.documentElement.style.setProperty('--logo-box', `${logoBox}px`);
}

window.addEventListener('resize', syncHeaderWidth, { passive: true });
if (document.fonts?.ready) document.fonts.ready.then(syncHeaderWidth);

/* ------------------------------ 滚动吸顶 ------------------------------ */

/*
 * 滚过首屏后给 body 加 is-scrolled，CSS 把头部收成一条悬浮搜索栏。
 * 用 rAF 节流：scroll 事件每帧都可能触发，直接读 scrollY 改 class 会反复强制回流。
 */
const STICK_ENTER = 320;   // 滚过这里才收起
const STICK_EXIT = 90;     // 回到这里才展开
let headerStuck = false;
let scrollTicking = false;

/*
 * 为什么用双阈值而不是「scrollY > 260 就切换」：
 * 头部从 165px 收到 76px，文档总高跟着少 89px。
 * 如果用户本来就滚到了接近底部，收缩后浏览器会把 scrollY 夹到更小的值，
 * 低于阈值 → 展开 → 文档又变长、可以继续滚 → 再次超过阈值 → 再收缩……
 * 一秒钟能来回几十次，表现就是「疯狂闪烁」。
 * 中间留 90~320 这段死区、并记住当前状态，就不会来回翻。
 */
function onScroll() {
  if (scrollTicking) return;
  scrollTicking = true;
  requestAnimationFrame(() => {
    scrollTicking = false;

    /*
     * 内页（手机上头部已收起）不需要吸顶状态。
     * 否则滚过 320px 时仍会切 is-scrolled、让整条头部高度从 164 变 76，
     * 文档高度跟着少 88px —— 手机上表现就是「滑动时页面猛地闪一下」。
     */
    if (document.body.classList.contains('is-inner')) {
      if (headerStuck) {
        headerStuck = false;
        document.body.classList.remove('is-scrolled');
      }
      return;
    }

    const y = window.scrollY;

    if (!headerStuck && y > STICK_ENTER) {
      headerStuck = true;
      document.body.classList.add('is-scrolled');
    } else if (headerStuck && y < STICK_EXIT) {
      headerStuck = false;
      document.body.classList.remove('is-scrolled');
    }
  });
}
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

/* ------------------------------- 分类弹层 ------------------------------- */

const megaWrap = document.getElementById('megaWrap');
const catTrigger = document.getElementById('catTrigger');
let hideTimer = null;

function showMega() {
  clearTimeout(hideTimer);
  if (!megaWrap.hidden) return;
  megaWrap.hidden = false;
  catTrigger.setAttribute('aria-expanded', 'true');
}

/** 切换弹层里的一级分类面板；fromRail=true 时收掉左列（左栏本身就是分类） */
function activateMegaPanel(idx, fromRail = false) {
  const menu = document.getElementById('megaMenu');
  if (!menu) return;
  const n = Number(idx);
  if (!Number.isFinite(n)) return;

  megaWrap.classList.toggle('in-hero', !!fromRail);
  menu.querySelectorAll('.mega-cat').forEach(a => a.classList.toggle('on', a.dataset.idx === String(n)));
  menu.querySelectorAll('.mega-panel').forEach(p => { p.hidden = p.dataset.panel !== String(n); });
}

function hideMega() {
  clearTimeout(hideTimer);
  megaWrap.hidden = true;
  catTrigger.setAttribute('aria-expanded', 'false');
}

/** 鼠标离开后给 160ms 宽限：从触发条移到面板要跨过一点空隙，立即隐藏会闪 */
function scheduleHide() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(hideMega, 260);
}

async function buildMegaMenu() {
  const menu = document.getElementById('megaMenu');
  menu.innerHTML = `<div class="mega-loading">加载分类…</div>`;
  try {
    const cats = await api.categories();
    menu.innerHTML = `
      <div class="mega-side">
        ${cats.map((c, i) => `
          <a class="mega-cat ${i === 0 ? 'on' : ''}" data-idx="${i}" href="#/list?category=${c.id}">
            <span class="mc-ico">${c.icon || '📦'}</span>
            <span class="mc-name">${esc(c.name)}</span>
            <span class="mc-arrow">›</span>
          </a>`).join('')}
      </div>
      <div class="mega-body">
        ${cats.map((c, i) => `
          <div class="mega-panel" data-panel="${i}" ${i === 0 ? '' : 'hidden'}>
            <div class="mp-head">
              <a class="mp-title" href="#/list?category=${c.id}">${esc(c.name)}</a>
              <a class="mp-more" href="#/list?category=${c.id}">全部 ${c.count || 0} 件 ›</a>
            </div>
            ${groupsOf(c).map(g => `
              <div class="mp-row">
                <div class="mp-group">${esc(g.title)}</div>
                <div class="mp-items">
                  ${g.items.map(t => `<a href="#/list?q=${encodeURIComponent(t)}">${esc(t)}</a>`).join('')}
                </div>
              </div>`).join('')}
          </div>`).join('')}
      </div>`;
    megaWrap.dataset.ready = '1';

    // hover 左列切面板：委托到容器上，比给每项挂监听省内存也好维护
    $('.mega-side', menu).addEventListener('mouseover', e => {
      const item = e.target.closest('.mega-cat');
      if (!item) return;
      activateMegaPanel(item.dataset.idx, false);
    });
  } catch {
    menu.innerHTML = `<div class="mega-loading">分类加载失败，<a href="#/list">直接去看全部商品 ›</a></div>`;
  }
}

catTrigger.addEventListener('mouseenter', () => {
  showMega();
  megaWrap.classList.remove('in-hero');   // 从按钮进来时回到带左列的全宽面板
});
catTrigger.addEventListener('click', e => {
  e.preventDefault();
  // 触屏没有 hover：点击开合抽屉；桌面端点击直接去看全部商品
  if (window.matchMedia('(hover: none)').matches) {
    megaWrap.hidden ? showMega() : hideMega();
  } else {
    location.hash = '#/list';
  }
});
megaWrap.addEventListener('mouseenter', () => clearTimeout(hideTimer));
megaWrap.addEventListener('mouseleave', scheduleHide);
// 移动端抽屉：点遮罩（wrap 自身）关闭
megaWrap.addEventListener('click', e => { if (e.target === megaWrap) hideMega(); });
document.addEventListener('click', e => {
  if (!e.target.closest('#megaWrap') && !e.target.closest('#catTrigger')) hideMega();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') hideMega(); });

/* -------------------------------- 搜索 -------------------------------- */

/* 搜索历史 + 联想面板 */
const HISTORY_KEY = 'jy_search_history';
const PLACEHOLDER = {
  product: '搜索 降噪耳机 / 羽绒服 / 车厘子',
  shop: '搜索 店铺名，如「星耀官方旗舰店」'
};
let scope = 'product';

function readHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch { return []; }
}

function pushHistory(kw) {
  if (!kw) return;
  const list = [kw, ...readHistory().filter(k => k !== kw)].slice(0, 8);
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list));
}

function renderSuggest() {
  const box = document.getElementById('searchSuggest');
  const history = readHistory();
  /*
   * 热门词要跟着搜索范围走。
   * 选了「店铺」还推「降噪耳机」，点下去会被当成店名，直接进「店铺不存在」。
   */
  const hot = scope === 'shop'
    ? ['星耀官方旗舰店', '素界服饰旗舰店', '花漾美妆自营', '简造家居旗舰店', '云岭生鲜自营']
    : ['降噪耳机', '羽绒服', '车厘子', '5G 手机', '挂耳咖啡'];
  box.innerHTML = `
    <div class="suggest-head">搜索历史
      ${history.length ? '<button type="button" id="clearHistory">清空</button>' : ''}
    </div>
    ${history.length
      ? `<div class="suggest-tags">${history.map(k => `<button type="button" data-kw="${esc(k)}">${esc(k)}</button>`).join('')}</div>`
      : '<div class="suggest-empty">还没有搜索记录，试试下面的热门关键词</div>'}
    <div class="suggest-head" style="margin-top:14px">热门搜索</div>
    <div class="suggest-tags">${hot.map(k => `<button type="button" data-kw="${esc(k)}">${esc(k)}</button>`).join('')}</div>`;
  box.hidden = false;

  box.querySelector('#clearHistory')?.addEventListener('click', () => {
    localStorage.removeItem(HISTORY_KEY);
    renderSuggest();
  });
  box.querySelectorAll('[data-kw]').forEach(b => b.addEventListener('click', () => {
    document.getElementById('searchInput').value = b.dataset.kw;
    document.getElementById('searchForm').requestSubmit();
  }));
}

const searchInput = document.getElementById('searchInput');
const suggestBox = document.getElementById('searchSuggest');

/* --------------------- 搜索框内的滚动推荐词 --------------------- */

/*
 * 滚动词要短。前面会拼上「搜索 」两个字，手机端输入区只有约 260px，
 * 一句 12 个字就会被 ellipsis 截掉半句，看起来像排版坏了。
 * 控制在 6 个字以内（含「搜索 」共 9 字 ≈ 120px），一行完整显示。
 */
const PH_WORDS = {
  product: ['降噪耳机', '羽绒服', '车厘子', '5G 手机', '冷萃咖啡', '缓震跑鞋', '空气炸锅', '实木餐桌'],
  // 必须是店铺表里真实存在的名字，否则点推荐词进去就是「店铺不存在」
  shop: ['星耀官方旗舰店', '素界服饰旗舰店', '花漾美妆自营', '简造家居旗舰店', '云岭生鲜自营']
};

/*
 * 每条滚动词的高度：不再写死 40。
 * 桌面搜索框 44px（内容 40），手机 36px（内容 32），
 * 写死常量在手机端就会每条错 8px，滚几轮就整体跑偏甚至滚出可视区。
 * 这里改成每次从实际 DOM 量。
 */
const phItemHeight = track => track?.firstElementChild?.offsetHeight || 40;
let phTimer = null;
let phIdx = 0;

/** 重设滚动词（切换宝贝/店铺时调用） */
function setPhRoll(kind = 'product') {
  const roll = document.getElementById('phRoll');
  if (!roll) return;
  const track = roll.querySelector('.ph-track');
  const words = PH_WORDS[kind] || PH_WORDS.product;
  track.innerHTML = words.map(w => `<span>搜索 ${esc(w)}</span>`).join('')
    + `<span>搜索 ${esc(words[0])}</span>`;   // 末尾补第一项，滚到底时无缝回环
  track.style.transition = 'none';
  track.style.transform = 'translateY(0)';
  phIdx = 0;
  startPhRoll(track, words.length + 1);
}

function startPhRoll(track, total) {
  clearInterval(phTimer);
  phTimer = setInterval(() => {
    if (!document.body.contains(track)) { clearInterval(phTimer); return; }
    phIdx += 1;
    track.style.transition = 'transform .5s cubic-bezier(.4,0,.2,1)';
    track.style.transform = `translateY(-${phIdx * phItemHeight(track)}px)`;

    if (phIdx >= total - 1) {
      // 滚到克隆项后瞬间复位，肉眼看不到跳变
      setTimeout(() => {
        if (!document.body.contains(track)) return;
        track.style.transition = 'none';
        track.style.transform = 'translateY(0)';
        phIdx = 0;
      }, 520);
    }
  }, 2600);
}

setPhRoll('product');

searchInput.addEventListener('focus', renderSuggest);
document.addEventListener('click', e => {
  if (!e.target.closest('.search-wrap')) suggestBox.hidden = true;
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') suggestBox.hidden = true; });

// 宝贝 / 店铺 切换：只影响提交参数与占位文案，不做两套搜索实现
const scopeToggle = document.querySelector('#searchTabs > button[data-scope]');
const scopeMenu = document.getElementById('scopeMenu');

scopeToggle?.addEventListener('click', e => {
  e.stopPropagation();
  if (scopeMenu) scopeMenu.hidden = !scopeMenu.hidden;
});

scopeMenu?.addEventListener('click', e => {
  const btn = e.target.closest('button[data-scope]');
  if (!btn) return;
  scope = btn.dataset.scope;
  scopeToggle.dataset.scope = scope;
  scopeToggle.innerHTML = `${btn.textContent} <i>▾</i>`;
  scopeMenu.hidden = true;
  setPhRoll(scope);
  searchInput.focus();
});

document.addEventListener('click', e => {
  if (scopeMenu && !e.target.closest('.search-scope')) scopeMenu.hidden = true;
});

document.getElementById('searchForm').addEventListener('submit', e => {
  e.preventDefault();
  const kw = document.getElementById('searchInput').value.trim();
  suggestBox.hidden = true;
  pushHistory(kw);
  if (!kw) { location.hash = '#/list'; return; }

  /*
   * 「店铺」范围直接进店铺主页。
   * 商品接口的 q 只搜商品标题，拿店名去搜必然是 0 结果 ——
   * 之前就是这么写的，选「店铺」搜任何名字都只会得到空列表。
   * 店铺名对不上时，店铺页会给出「店铺不存在」和去逛逛的出口。
   */
  if (scope === 'shop') {
    location.hash = `#/shop/${encodeURIComponent(kw)}`;
    return;
  }
  location.hash = `#/list?q=${encodeURIComponent(kw)}`;
});

document.getElementById('topService').addEventListener('click', e => {
  e.preventDefault();
  toast('客服热线 400-888-6688（9:00-22:00）');
});

window.addEventListener('hashchange', render);

window.addEventListener('scroll', () => {
  document.querySelector('.site-header').classList.toggle('scrolled', window.scrollY > 8);
}, { passive: true });

window.addEventListener('auth:expired', () => {
  syncHeader();
  toast('登录已失效，请重新登录', 'err');
});

/* --------------------------------- 启动 ---------------------------------- */
/* ---------------------------- 商家入驻入口 ---------------------------- */

/*
 * 之前顶栏「商家入驻」直接 <a href="/merchant/">，
 * 未登录也会跳进商家后台的登录门，等于绕过商城登录态。
 * 现在按状态分流：未登录先去商城登录，已登录直接进入驻申请。
 */
document.addEventListener('click', e => {
  const link = e.target.closest('a[href="/merchant/"]');
  if (!link) return;
  // 顶栏那个「商家中心」（已登录商家专用）不拦
  if (link.id === 'topMerchant') return;

  e.preventDefault();
  if (!auth.isLogin) {
    toast('请先登录商城账号，再申请入驻', 'ok');
    location.hash = '#/login';
    return;
  }
  if (auth.user?.role === 'merchant') { location.href = '/merchant/'; return; }
  location.href = '/merchant/#/join';
});

/* ------------------------------ 收货地区 ------------------------------ */

function initLocation() {
  const btn = document.getElementById('topLoc');
  const panel = document.getElementById('locPanel');
  const grid = document.getElementById('locGrid');
  const nameEl = document.getElementById('topLocName');
  const tip = document.getElementById('locTip');
  const autoBtn = document.getElementById('locAuto');
  if (!btn || !panel || !grid || !nameEl) return;

  const search = document.getElementById('locSearch');

  // 港澳台在按钮上去掉「中国」前缀只为紧凑，存进去的仍是全称
  const renderGrid = (keyword = '') => {
    const kw = keyword.trim();
    const list = kw
      ? CITIES.filter(c => c.name.includes(kw) || c.name.replace(/^中国/, '').includes(kw))
      : CITIES;
    grid.innerHTML = list.length
      ? list.map(c => `<button type="button" data-city="${c.name}">${c.name.replace(/^中国/, '')}</button>`).join('')
      : '<p class="loc-tip" style="grid-column:1/-1;margin:0">没有匹配的城市，试试输入两个字</p>';
  };
  renderGrid();

  const close = () => { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  const open = () => { panel.hidden = false; btn.setAttribute('aria-expanded', 'true'); };

  const setCity = (name, distance) => {
    nameEl.textContent = name;
    try { localStorage.setItem(CITY_KEY, name); } catch { /* 隐私模式下写不进去，不影响使用 */ }
    close();
    toast(distance != null ? `收货地区：${name}（距您约 ${distance} 公里）` : `收货地区已切换为 ${name}`, 'ok');
  };

  nameEl.textContent = (() => {
    try { return localStorage.getItem(CITY_KEY) || DEFAULT_CITY; } catch { return DEFAULT_CITY; }
  })();

  btn.addEventListener('click', e => {
    e.stopPropagation();
    if (panel.hidden) {
      open();
      if (search) { search.value = ''; renderGrid(); search.focus(); }
    } else {
      close();
    }
  });

  // 城市多到 70 个，不让搜就只能滚
  search?.addEventListener('input', () => renderGrid(search.value));
  panel.addEventListener('click', e => e.stopPropagation());
  document.addEventListener('click', close);

  grid.addEventListener('click', e => {
    const b = e.target.closest('button[data-city]');
    if (b) setCity(b.dataset.city);
  });

  /*
   * 自动定位走浏览器 Geolocation，拿经纬度在本地城市表里找最近的。
   * 不接第三方 IP 库：那样要么花钱、要么在离线/内网环境直接不可用。
   */
  autoBtn?.addEventListener('click', () => {
    if (!navigator.geolocation) {
      if (tip) tip.textContent = '当前浏览器不支持定位，请手动选择';
      return;
    }
    if (tip) tip.textContent = '正在定位…';

    navigator.geolocation.getCurrentPosition(
      pos => {
        const c = nearestCity(pos.coords.latitude, pos.coords.longitude);
        if (!c) {
          if (tip) tip.textContent = '没能匹配到城市，请手动选择';
          return;
        }
        /*
         * 地级市粒度最多差几十公里。超过 120 公里说明用户在偏远地区，
         * 最近的城市也不对，这时候不能替他做决定，只能提示手动选。
         */
        if (c.distance > 120) {
          if (tip) tip.textContent = `最近的已覆盖城市是${c.name}（约 ${c.distance} 公里），建议手动选择`;
          return;
        }
        if (tip) tip.textContent = '选择后会影响商品库存与配送时效的判断';
        setCity(c.name, c.distance);
      },
      err => {
        if (tip) {
          tip.textContent = err.code === 1
            ? '定位权限被拒绝，请手动选择城市'
            : '定位失败，请手动选择城市';
        }
      },
      { timeout: 10000, maximumAge: 600000, enableHighAccuracy: true }
    );
  });
}

/* 顶部「退出」：和「个人中心」里那个退出走同一套清理逻辑 */
document.getElementById('topLogout')?.addEventListener('click', e => {
  e.preventDefault();
  confirmDialog({
    title: '退出登录',
    message: '确定要退出当前账号吗？',
    okText: '退出',
    onOk: () => {
      auth.clear();
      refreshCartBadge();
      syncHeader();
      toast('已退出登录', 'ok');

      /*
       * 需要登录的页面直接回首页；其他页面原地重渲染。
       * 只清 token 不重渲染的话，首页右侧那张「晚上好 / 个人中心」的卡
       * 还是退出前那次渲染的结果，看起来像没退成功。
       */
      if (/^#\/(user|orders|cart|checkout)/.test(location.hash)) location.hash = '#/';
      else render();
    }
  });
});

/* ------------------------- 移动端底部导航 ------------------------- */

/*
 * 两个真机上的老问题：
 *
 * 1) 点当前 tab 没反应 —— hash 没变就不会触发 hashchange，用户以为卡住了。
 *    这里补一个「已在当前页就滚回顶部」。
 *
 * 2) 点一次不跳、要点第二次 —— 手指刚离开滚动惯性时，第一次 tap 被浏览器
 *    当成「停下来别滚了」，click 事件被吞掉。
 *    触摸设备改成 pointerup 主动导航（带位移阈值，滑动时不误触）。
 */
$$('#mTabbar a').forEach(a => {
  a.addEventListener('click', e => {
    const href = a.getAttribute('href');
    if (!href) return;
    const atRoot = href === '#/' && (location.hash === '' || location.hash === '#/' || location.hash === '#');
    if (location.hash === href || atRoot) {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  });

  let start = null;
  a.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse') return;
    start = { x: e.clientX, y: e.clientY };
  });
  a.addEventListener('pointerup', e => {
    if (e.pointerType === 'mouse' || !start) return;
    const moved = Math.hypot(e.clientX - start.x, e.clientY - start.y);
    start = null;
    if (moved > 12) return;                    // 手指在导航条上滑，当成滚动手势

    const href = a.getAttribute('href');
    const atRoot = href === '#/' && (location.hash === '' || location.hash === '#/' || location.hash === '#');
    if (!href || location.hash === href || atRoot) return;
    location.hash = href;                      // 一次点按即生效
  });
});

if (!location.hash) history.replaceState(null, '', '#/');
initLocation();
syncHeader();
buildMegaMenu();     // 左栏 hover 会用到，提前建好，避免第一次悬停时面板还是空的
syncHeaderWidth();   // 首屏就把搜索区宽度对齐到导航栏
render();
