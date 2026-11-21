/* 应用入口：路由 + 头部交互 */
import { api, auth } from './api.js';
import { toast, refreshCartBadge, $, $$, esc } from './ui.js';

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

const routes = [
  { re: /^\/?$/, view: Home, title: '佳屿商城 - 正品好物，次日送达' },
  { re: /^\/list$/, view: List, title: '商品列表' },
  { re: /^\/seckill$/, view: Seckill, title: '限时秒杀' },
  { re: /^\/product\/(\d+)$/, view: Detail, keys: ['id'], title: '商品详情' },
  { re: /^\/shop\/(.+)$/, view: Shop, keys: ['name'], title: '店铺' },
  { re: /^\/cart$/, view: Cart, title: '我的购物车' },
  { re: /^\/checkout$/, view: Checkout, title: '确认订单' },
  { re: /^\/orders$/, view: Orders, title: '我的订单' },
  { re: /^\/user$/, view: User, title: '个人中心' },
  { re: /^\/login$/, view: Login, title: '登录 / 注册' },
  { re: /^\/coupons$/, view: Coupons, title: '领券中心' }
];

const main = document.getElementById('app');
let cleanup = null;
let token = 0;

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  return { path, query: new URLSearchParams(qs || '') };
}

function setActiveNav(path) {
  const map = { '/': '#/', '/seckill': '#/seckill', '/list': '#/list' };
  $$('.nav-links a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === (map[path] || '')));
}

async function render() {
  syncHeader();               // 每次切页同步登录态/角标，登录后头部即时更新
  const { path, query } = parseHash();
  const route = routes.find(r => r.re.test(path));
  const myToken = ++token;

  cleanup?.(); cleanup = null;
  window.scrollTo({ top: 0 });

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
    document.title = `${route.title} - 佳屿商城`;
    setActiveNav(path);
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
  if (auth.isLogin && auth.user) {
    topLogin.textContent = `Hi，${auth.user.nickname}`;
    topLogin.href = '#/user';
  } else {
    topLogin.textContent = '登录 / 注册';
    topLogin.href = '#/login';
  }
  refreshCartBadge();
}

/* 分类大菜单 */
async function buildMegaMenu() {
  const menu = document.getElementById('megaMenu');
  try {
    const cats = await api.categories();
    menu.innerHTML = cats.map(c => `
      <div class="mega-row">
        <a href="#/list?category=${c.id}">${c.icon} ${esc(c.name)}</a>
        <div class="mega-subs">
          ${c.subs.map(s => `<a href="#/list?category=${c.id}">${esc(s)}</a>`).join('')}
          <a href="#/list?category=${c.id}" style="color:var(--primary)">全部 ${c.count} 件 ›</a>
        </div>
      </div>`).join('');
  } catch { /* 忽略 */ }
}

/* -------------------------------- 事件绑定 -------------------------------- */
/* 搜索历史 + 联想面板 */
const HISTORY_KEY = 'jy_search_history';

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
  const hot = ['降噪耳机', '羽绒服', '车厘子', '5G 手机', '挂耳咖啡'];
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

searchInput.addEventListener('focus', renderSuggest);
document.addEventListener('click', e => {
  if (!e.target.closest('.search-wrap')) suggestBox.hidden = true;
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') suggestBox.hidden = true; });

document.getElementById('searchForm').addEventListener('submit', e => {
  e.preventDefault();
  const kw = document.getElementById('searchInput').value.trim();
  suggestBox.hidden = true;
  pushHistory(kw);
  location.hash = kw ? `#/list?q=${encodeURIComponent(kw)}` : '#/list';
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
if (!location.hash) history.replaceState(null, '', '#/');
syncHeader();
buildMegaMenu();
render();
