/* 佳屿商家 · 商家工作台
 *
 * 与平台端的差别不只是配色：
 *   1. 数据边界 —— 所有请求打到 /api/merchant/*，后端用 req.merchant.id 过滤
 *   2. 能做的事更少 —— 不能审商家、不能发别家的货、不能碰跨店订单
 *   3. 令牌与商城共用（同域 localStorage），在商城登录过的商家进来免登录
 */
/*
 * 商家端用自己的会话键。
 *
 * 之前和管理端共用 jy_token：在管理端登录后点侧边栏「商家工作台」，
 * 商家端读到同一个 token 就直接进工作台，等于跨端免密。
 * 三个端（商城 / 商家 / 平台）本该各自独立登录，共用 key 就串了。
 */
import { trendChartBox as trendChart, mountTrendChart } from '/js/chart.js';

const TOKEN_KEY = 'jy_merchant_token';
const USER_KEY = 'jy_merchant_user';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => `¥${Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const dt = iso => {
  if (!iso) return '—';
  const d = new Date(iso), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const day = iso => {
  if (!iso) return '—';
  const d = new Date(iso), p = n => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const ORDER_STATUS = {
  pending: '待付款', paid: '待发货', shipped: '待收货',
  done: '已完成', cancelled: '已取消', refunding: '退款中', refunded: '已退款'
};

/* --------------------------------- 请求 --------------------------------- */
async function req(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem(TOKEN_KEY) || ''}` },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));

  if (res.status === 401) { logout(); throw new Error(json.message || '登录已失效'); }
  if (res.status === 403) {
    const e = new Error(json.message || '无商家权限');
    // 店铺状态相关的 403 要转成「审核中/已停用」提示页，而不是弹一个 toast 就完事
    e.merchantStatus = json.merchantStatus || null;
    throw e;
  }
  if (!res.ok || json.code !== 0) throw new Error(json.message || '请求失败');
  return json.data;
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toastRoot').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = '.25s'; setTimeout(() => el.remove(), 260); }, 2200);
}

function modal({ title, body, footer = '', onMount }) {
  const mask = document.createElement('div');
  mask.className = 'modal-mask';
  mask.innerHTML = `<div class="modal">
    <div class="modal-head"><h3>${esc(title)}</h3><button class="x">✕</button></div>
    <div class="modal-body">${body}</div>
    ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
  </div>`;
  $('#modalRoot').appendChild(mask);
  const close = () => mask.remove();
  mask.querySelector('.x').onclick = close;
  mask.addEventListener('click', e => { if (e.target === mask) close(); });
  onMount?.(mask, close);
}

/* --------------------------------- 登录态 --------------------------------- */
let shop = null;

/* ---------------------------- 数据兜底工具 ---------------------------- */

/**
 * 分页数据规范化。
 *
 * 后端约定返回 { list, total, page, pages }，但只要有一个接口漏字段，
 * 模板里的 `${d.page} / ${d.pages}` 就会把 "undefined / undefined" 打到页面上，
 * 而且 `d.page - 1` 会算成 NaN，翻页按钮直接失效。
 * 在数据入口统一补一次，下游就不用到处写 `|| 1`。
 */
function normPager(d, countKeys = []) {
  const out = (d && typeof d === 'object') ? d : {};
  out.list = Array.isArray(out.list) ? out.list : [];
  out.total = Number(out.total) || out.list.length;
  out.page = Number(out.page) || 1;
  out.pages = Math.max(1, Number(out.pages) || Math.ceil(out.total / 10) || 1);
  const c = (out.counts && typeof out.counts === 'object') ? out.counts : {};
  countKeys.forEach(k => { c[k] = Number(c[k]) || 0; });
  out.counts = c;
  return out;
}

/** 数字兜底：字段缺失时不要打出 undefined / NaN */
function num(v, dft = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : dft;
}

function currentUser() {
  try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch { return null; }
}

function logout() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  shop = null;
  showScreen('gate');
}

/** gate / join / blocked / app 四选一 */
/**
 * 清空登录门里的账号密码。
 *
 * 浏览器密码管理器会按 domain 记住上次登录的凭据，即使写了
 * autocomplete="off" 也会强行回填（同域的商城前台登录过 jiayu，
 * 后台打开就自带 jiayu/123456，看着像代码写死的）。
 * 每次显示登录门时主动清一次，用户看到的永远是空表单。
 */
function clearGateInputs() {
  const u = $('#gPhone');
  const p2 = $('#gPass');
  if (u) u.value = '';
  if (p2) p2.value = '';
}

function showScreen(name) {
  ['gate', 'join', 'blocked', 'app'].forEach(k => { $('#' + k).hidden = k !== name; });
  if (name === 'gate') clearGateInputs();
}

const BLOCKED_TEXT = {
  pending: { icon: '⏳', title: '店铺审核中', text: '平台正在审核你的入驻申请，通常 1 个工作日内完成。审核通过后重新登录即可进入工作台。' },
  rejected: { icon: '🚫', title: '入驻申请未通过', text: '请根据平台反馈补充资料后重新提交申请。' },
  suspended: { icon: '⏸', title: '店铺已停用', text: '店铺被平台停用，暂时无法经营。如有疑问请联系平台运营。' }
};

function showBlocked(status) {
  const cfg = BLOCKED_TEXT[status] || BLOCKED_TEXT.pending;
  $('#bIcon').textContent = cfg.icon;
  $('#bTitle').textContent = cfg.title;
  $('#bText').textContent = cfg.text;
  showScreen('blocked');
}

async function boot() {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    if (location.hash === '#/join') showScreen('join');
    else showScreen('gate');
    return;
  }

  /*
   * 有商城登录态不等于能进商家后台。
   * 之前只判断「有没有 token」，普通买家账号（role=consumer）也会被放进来
   * 看到一个空工作台；现在先按角色拦一道，接口那边还有第二道校验。
   */
  const me = currentUser();
  if (me && me.role !== 'merchant' && me.role !== 'admin') {
    showScreen('gate');
    const err = $('#gErr');
    if (err) { err.textContent = '当前账号不是商家，请先用商家账号登录或申请入驻'; err.hidden = false; }
    return;
  }

  try {
    shop = await req('/api/merchant/profile');
  } catch (e) {
    if (e.merchantStatus) return showBlocked(e.merchantStatus);
    // 不是商家：把本地会话清掉，避免商城账号在这里反复 403
    if (/不是商家|未找到店铺/.test(e.message)) {
      showScreen('gate');
      $('#gErr').textContent = '当前账号还不是商家，请先申请入驻';
      $('#gErr').hidden = false;
      return;
    }
    return logout();
  }

  showScreen('app');
  $('#shopName').textContent = shop.name;
  $('#whoName').textContent = shop.name;
  $('#whoLogo').innerHTML = logoInner(shop.logo);
  $('#todayTip').textContent = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
  route();
}

/* 登录表单 */
$('#gateForm').addEventListener('submit', async e => {
  e.preventDefault();
  const phone = $('#gPhone').value.trim();
  const password = $('#gPass').value.trim();
  const err = $('#gErr');
  err.hidden = true;
  const btn = $('#gBtn');
  btn.disabled = true; btn.textContent = '登录中…';
  try {
    const data = await req('/api/auth/login', { method: 'POST', body: { phone, password } });
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    if (data.user.role !== 'merchant' && data.user.role !== 'admin') {
      throw new Error('该账号不是商家账号，请先申请入驻');
    }
    toast('登录成功', 'ok');
    location.hash = '#/dashboard';
    await boot();
  } catch (e2) {
    err.textContent = e2.message;
    err.hidden = false;
  } finally {
    btn.disabled = false; btn.textContent = '登 录';
  }
});

$('#logout').onclick = logout;
$('#bLogout').onclick = logout;
$('#joinLink').onclick = e => { e.preventDefault(); showScreen('join'); };
$('#toLogin').onclick = e => { e.preventDefault(); showScreen('gate'); };

/* 入驻申请 */
$('#joinForm').addEventListener('submit', async e => {
  e.preventDefault();
  const err = $('#jErr');
  err.hidden = true;
  const btn = $('#jBtn');
  btn.disabled = true; btn.textContent = '提交中…';
  try {
    if (!localStorage.getItem(TOKEN_KEY)) throw new Error('请先在商城登录，再回来提交入驻申请');
    const r = await req('/api/merchant/apply', {
      method: 'POST',
      body: { name: $('#jName').value.trim(), intro: $('#jIntro').value.trim(), contact: $('#jPhone').value.trim() }
    });
    showBlocked(r.status);
  } catch (e2) {
    err.textContent = e2.message;
    err.hidden = false;
  } finally {
    btn.disabled = false; btn.textContent = '提交申请';
  }
});

/* --------------------------------- 路由 --------------------------------- */
const TITLES = {
  dashboard: '经营概况', analytics: '经营分析', products: '商品管理', stock: '库存中心',
  orders: '订单发货', refunds: '售后处理', reviews: '评价管理', settlements: '结算账单',
  freight: '运费模板', shop: '店铺设置'
};
const VIEWS = {
  dashboard: viewDashboard, analytics: viewAnalytics, products: viewProducts, stock: viewStock,
  orders: viewOrders, refunds: viewRefunds, reviews: viewReviews, settlements: viewSettlements,
  freight: viewFreight, shop: viewShop
};

function route() {
  if (!shop) return;
  const name = (location.hash.replace(/^#\//, '') || 'dashboard').split('?')[0];
  const key = TITLES[name] ? name : 'dashboard';
  $('#pageTitle').textContent = TITLES[key];
  $$('#sideNav a').forEach(a => a.classList.toggle('on', a.dataset.view === key));
  $('#view').innerHTML = '<div class="skeleton" style="height:280px;margin-top:8px"></div>';
  VIEWS[key]();
}

window.addEventListener('hashchange', route);

/* -------------------------------- 经营概况 -------------------------------- */
async function viewDashboard() {
  const raw = await req('/api/merchant/dashboard');
  /*
   * 看板字段层级深（stats.sales.month 这种），少一层就是
   * "Cannot read properties of undefined"，整页白屏。
   * 统一补成安全结构再渲染。
   */
  const s = {
    sales: { month: num(raw?.stats?.sales?.month), total: num(raw?.stats?.sales?.total) },
    orders: { today: num(raw?.stats?.orders?.today), total: num(raw?.stats?.orders?.total) },
    pendingShip: num(raw?.stats?.pendingShip),
    products: {
      onSale: num(raw?.stats?.products?.onSale),
      total: num(raw?.stats?.products?.total),
      low: num(raw?.stats?.products?.low)
    },
    refunds: { pending: num(raw?.stats?.refunds?.pending) }
  };
  const d = {
    ...raw,
    trend: Array.isArray(raw?.trend) ? raw.trend : [],
    lowStock: Array.isArray(raw?.lowStock) ? raw.lowStock : [],
    recentOrders: Array.isArray(raw?.recentOrders) ? raw.recentOrders : []
  };
  const max = Math.max(1, ...d.trend.map(t => num(t.amount)));

  $('#orderDot').hidden = !(s.pendingShip > 0);
  $('#refundDot').hidden = !(s.refunds.pending > 0);

  $('#view').innerHTML = `
    <div class="grid-kpi">
      <div class="kpi accent">
        <div class="label">💰 本月销售额</div>
        <div class="val"><small>¥</small>${s.sales.month.toLocaleString('zh-CN')}</div>
        <div class="sub">累计 ${money(s.sales.total)}</div>
      </div>
      <div class="kpi">
        <div class="label">🧾 今日订单</div>
        <div class="val">${s.orders.today}</div>
        <div class="sub">累计 ${s.orders.total} 单</div>
      </div>
      <div class="kpi">
        <div class="label">🚚 待发货</div>
        <div class="val">${s.pendingShip}</div>
        <div class="sub">${s.pendingShip ? '尽快处理，超时会影响评分' : '全部发货完成'}</div>
      </div>
      <div class="kpi">
        <div class="label">📦 在售商品</div>
        <div class="val">${s.products.onSale}<span style="font-size:14px;color:var(--text-3)"> / ${s.products.total}</span></div>
        <div class="sub">${s.products.low} 款库存 ≤ 10</div>
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-head"><h3>近 7 日成交</h3><span class="right">按本店行项金额</span></div>
        <div class="panel-body">
          <div class="chart">
            ${d.trend.every(t => t.amount === 0)
              ? '<div class="empty"><div class="ico">📈</div><p>近 7 日暂无成交</p></div>'
              : d.trend.map(t => `
                <div class="col">
                  <div class="bar ${t.amount === 0 ? 'zero' : ''}" style="height:${Math.max(3, (t.amount / max) * 100)}%">
                    <span class="tip">${money(t.amount)} · ${t.orders} 单</span>
                  </div>
                  <div class="date">${t.label}</div>
                </div>`).join('')}
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>待办事项</h3></div>
        <div class="panel-body">
          <div class="rank-row"><span style="font-size:16px">🚚</span><span class="rank-title">待发货订单</span><b class="rank-val">${d.todo.pendingShip} 笔</b></div>
          <div class="rank-row"><span style="font-size:16px">↩️</span><span class="rank-title">待处理售后</span><b class="rank-val">${d.todo.pendingRefund} 笔</b></div>
          <div class="rank-row"><span style="font-size:16px">⚠️</span><span class="rank-title">低库存商品</span><b class="rank-val">${d.todo.lowStock} 款</b></div>
          <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">
            <a class="btn btn-plain btn-sm" href="#/orders">去发货</a>
            <a class="btn btn-plain btn-sm" href="#/products">管理商品</a>
          </div>
        </div>
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-head"><h3>低库存预警</h3><span class="right">库存 ≤ 10</span></div>
        <div class="panel-body">
          ${d.lowStock.length ? d.lowStock.map(p => `
            <div class="rank-row">
              <span style="font-size:16px">${esc(p.emoji)}</span>
              <span class="rank-title" title="${esc(p.title)}">${esc(p.title)}</span>
              <b class="rank-val" style="color:var(--warn)">剩 ${p.stock}</b>
            </div>`).join('') : '<div class="empty" style="padding:30px 0"><p>库存充足</p></div>'}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>最近订单</h3><a class="right" href="#/orders">查看全部 →</a></div>
        <div class="panel-body">
          ${d.recentOrders.length ? d.recentOrders.map(o => `
            <div class="rank-row">
              <span class="rank-title" style="font-family:ui-monospace,monospace;font-size:12px">${esc(o.orderNo)}</span>
              <span class="muted" style="font-size:12px">${day(o.createdAt)}</span>
              <span class="badge ${o.status}">${esc(o.statusText)}</span>
              <b class="rank-val">${money(o.myAmount)}</b>
            </div>`).join('') : '<div class="empty" style="padding:30px 0"><p>还没有订单</p></div>'}
        </div>
      </div>
    </div>`;
}

/* -------------------------------- 商品管理 -------------------------------- */
let prodQuery = { q: '', status: 'all', page: 1 };

/*
 * 勾选状态不持久化：每次重新渲染（翻页、换筛选、改完刷新）都清空。
 * 否则会出现「上一页勾了 3 个看不见的商品，这页点批量下架把它们也下了」。
 */
let prodSelected = new Set();

async function viewProducts() {
  const d = normPager(await req(`/api/merchant/products?${new URLSearchParams(prodQuery)}`));
  prodSelected = new Set();

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <input type="text" id="pq" placeholder="搜索本店商品" value="${esc(prodQuery.q)}">
        <div class="seg" id="pseg">
          ${[['all', '全部'], ['on', '在售'], ['off', '已下架'], ['low', '低库存']]
            .map(([v, l]) => `<button data-status="${v}" class="${prodQuery.status === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <span class="spacer">共 ${d.total} 件</span>
        <button class="btn btn-primary btn-sm" id="newProd">+ 发布商品</button>
      </div>

      <div class="bulk-bar" id="bulkBar" hidden>
        <span class="bulk-count">已选 <b id="bulkCount">0</b> 项</span>
        <button type="button" class="btn btn-plain btn-sm" data-bulk="on">批量上架</button>
        <button type="button" class="btn btn-plain btn-sm" data-bulk="off">批量下架</button>
        <button type="button" class="btn btn-plain btn-sm" data-bulk="price">批量改价</button>
        <button type="button" class="bulk-clear" data-bulk="clear">取消选择</button>
      </div>

      <table class="list">
        <thead><tr>
          <th style="width:40px"><input type="checkbox" id="checkAll" aria-label="全选"></th>
          <th style="width:38%">商品</th><th>价格</th><th>库存</th><th>销量</th><th>状态</th><th style="width:140px">操作</th>
        </tr></thead>
        <tbody>
          ${d.list.map(p => `
            <tr>
              <td><input type="checkbox" class="row-check" data-id="${p.id}" aria-label="选择 ${esc(p.title)}"></td>
              <td>
                <div class="prod-cell">
                  <img src="${p.image}" alt="">
                  <div style="min-width:0">
                    <div class="t" title="${esc(p.title)}">${esc(p.title)}</div>
                    <div class="s">#${p.id} · ${esc(p.categoryName)}${p.skuCount ? ` · ${p.skuCount} 个规格` : ''}</div>
                  </div>
                </div>
              </td>
              <td class="price">${money(p.price)}</td>
              <td class="${p.stock <= 10 ? 'stock-low' : ''}">${p.stock}</td>
              <td>${p.sales}</td>
              <td><span class="badge ${p.status ? 'on' : 'off'}">${p.statusText}</span></td>
              <td class="row-actions">
                <button data-edit="${p.id}">编辑</button>
                <button data-toggle="${p.id}" class="${p.status ? 'danger' : ''}">${p.status ? '下架' : '上架'}</button>
              </td>
            </tr>`).join('') || '<tr><td colspan="7"><div class="empty"><p>本店还没有商品，点右上角发布一个</p></div></td></tr>'}
        </tbody>
      </table>
      <div class="pager">
        <span>第 <b>${d.page}</b> / ${d.pages} 页</span>
        <button data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

  /* ---------------- 勾选与批量条 ---------------- */
  const bulkBar = $('#bulkBar');
  const bulkCount = $('#bulkCount');
  const checkAll = $('#checkAll');

  const syncBulk = () => {
    const n = prodSelected.size;
    bulkCount.textContent = String(n);
    bulkBar.hidden = n === 0;

    const boxes = $$('.row-check');
    boxes.forEach(b => { b.checked = prodSelected.has(Number(b.dataset.id)); });
    if (checkAll) {
      checkAll.checked = boxes.length > 0 && n === boxes.length;
      checkAll.indeterminate = n > 0 && n < boxes.length;
    }
  };

  $$('.row-check').forEach(box => {
    box.onchange = () => {
      const id = Number(box.dataset.id);
      box.checked ? prodSelected.add(id) : prodSelected.delete(id);
      syncBulk();
    };
  });

  checkAll?.addEventListener('change', () => {
    if (checkAll.checked) $$('.row-check').forEach(b => prodSelected.add(Number(b.dataset.id)));
    else prodSelected.clear();
    syncBulk();
  });

  const runBatch = async (action, value) => {
    const ids = [...prodSelected];
    if (!ids.length) return toast('请先勾选商品', 'err');
    try {
      const r = await req('/api/merchant/products/batch', { method: 'POST', body: { ids, action, value } });
      const n = Number(r?.updated || ids.length);
      toast(action === 'price' ? `已为 ${n} 个商品改价`
        : `已${action === 'on' ? '上架' : '下架'} ${n} 个商品`, 'ok');
      viewProducts();
    } catch (e) {
      toast(e.message, 'err');
    }
  };

  bulkBar?.addEventListener('click', e => {
    const b = e.target.closest('button[data-bulk]');
    if (!b) return;
    const kind = b.dataset.bulk;

    if (kind === 'clear') {
      prodSelected.clear();
      syncBulk();
      return;
    }
    if (kind === 'on' || kind === 'off') {
      runBatch(kind);
      return;
    }
    if (kind === 'price') {
      modal({
        title: `批量改价（已选 ${prodSelected.size} 个商品）`,
        body: `
          <div class="field"><label>新的售价（元）</label>
            <input id="bulkPrice" type="number" min="0.01" step="0.01" placeholder="例如 99">
          </div>
          <div class="form-tip">会把所选商品统一改成这个价格，包括它们的所有规格。此操作不可撤销，请确认后再提交。</div>`,
        footer: '<button class="btn btn-plain" data-c>取消</button><button class="btn btn-primary" data-ok>确认改价</button>',
        onMount(el, close) {
          el.querySelector('[data-c]').onclick = close;
          el.querySelector('#bulkPrice').focus();
          el.querySelector('[data-ok]').onclick = async ev => {
            const v = Number(el.querySelector('#bulkPrice').value);
            if (!(v > 0)) return toast('请输入大于 0 的价格', 'err');
            ev.currentTarget.disabled = true;
            close();
            await runBatch('price', v);
          };
        }
      });
    }
  });

  $('#pq').addEventListener('keydown', e => {
    if (e.key === 'Enter') { prodQuery.q = e.target.value.trim(); prodQuery.page = 1; viewProducts(); }
  });
  $('#pseg').addEventListener('click', e => {
    const b = e.target.closest('button[data-status]');
    if (!b) return;
    prodQuery.status = b.dataset.status; prodQuery.page = 1; viewProducts();
  });
  $$('.pager button[data-page]').forEach(b => b.onclick = () => {
    prodQuery.page = Number(b.dataset.page); viewProducts();
  });
  $('#newProd').onclick = () => editProduct(null);

  $$('[data-edit]').forEach(b => b.onclick = async () => {
    const detail = await req(`/api/merchant/products/${b.dataset.edit}`);
    editProduct(detail);
  });

  $$('[data-toggle]').forEach(b => b.onclick = async () => {
    const p = d.list.find(x => x.id === Number(b.dataset.toggle));
    b.disabled = true;
    try {
      await req(`/api/merchant/products/${p.id}`, { method: 'PATCH', body: { status: p.status ? 0 : 1 } });
      toast(p.status ? '已下架' : '已上架', 'ok');
      viewProducts();
    } catch (e) { toast(e.message, 'err'); b.disabled = false; }
  });
}

/** 新增 / 编辑商品（新增时 p 为 null） */
async function editProduct(p) {
  const isNew = !p;
  let categories = [];
  try { categories = await req('/api/categories'); } catch { categories = []; }

  const body = `
    <div class="field"><label>商品标题</label><input id="fTitle" maxlength="120" value="${esc(p?.title || '')}" placeholder="例如：轻量透气跑步鞋"></div>
    <div class="field"><label>副标题（卖点）</label><input id="fSub" maxlength="200" value="${esc(p?.subtitle || '')}" placeholder="例如：回弹中底 · 单只 218g"></div>
    ${isNew ? `
    <div class="field"><label>所属分类</label>
      <select id="fCat" class="sku-input" style="width:100%">
        ${categories.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
      </select>
    </div>` : `<div class="field"><label>所属分类</label><input value="${esc(p.categoryName)}" disabled></div>`}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div class="field"><label>售价（元）</label><input id="fPrice" type="number" min="0.01" step="0.01" value="${p?.price ?? ''}"></div>
      <div class="field"><label>划线价（可选）</label><input id="fOrig" type="number" min="0" step="0.01" value="${p?.originalPrice ?? ''}"></div>
    </div>
    <div class="field"><label>库存（按规格均分）</label><input id="fStock" type="number" min="0" step="1" value="${p?.stock ?? ''}"></div>
    ${isNew ? `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div class="field"><label>商品图标（emoji）</label><input id="fEmoji" maxlength="4" value="📦"></div>
      <div class="field"><label>色调（0-360）</label><input id="fHue" type="number" min="0" max="360" value="200"></div>
    </div>
    <div class="field"><label>规格（选填）</label>
      <input id="fSpecName" maxlength="16" placeholder="规格名，如：颜色">
      <input id="fSpecValues" maxlength="120" placeholder="规格值，逗号分隔，如：曜石黑,云雾白" style="margin-top:8px">
    </div>
    <div class="field"><label>标签（选填）</label><input id="fTags" maxlength="40" placeholder="逗号分隔，如：自营,包邮"></div>
    <div class="form-tip">新商品会自动生成一张 emoji 占位图，上架后立刻出现在商城列表里。</div>
    ` : `<div class="form-tip">改价会同步到本商品的全部规格；库存按规格均分。</div>`}
  `;

  modal({
    title: isNew ? '发布新商品' : `编辑商品 #${p.id}`,
    body,
    footer: '<button class="btn btn-plain" data-c>取消</button><button class="btn btn-primary" data-ok>保存</button>',
    onMount(el, close) {
      el.querySelector('[data-c]').onclick = close;
      el.querySelector('[data-ok]').onclick = async ev => {
        const btn = ev.currentTarget;
        btn.disabled = true; btn.textContent = '保存中…';
        try {
          const payload = {
            title: el.querySelector('#fTitle').value.trim(),
            subtitle: el.querySelector('#fSub').value.trim(),
            price: Number(el.querySelector('#fPrice').value),
            stock: Number(el.querySelector('#fStock').value),
            originalPrice: el.querySelector('#fOrig').value === '' ? undefined : Number(el.querySelector('#fOrig').value)
          };
          if (isNew) {
            payload.categoryId = Number(el.querySelector('#fCat').value);
            payload.emoji = el.querySelector('#fEmoji').value.trim() || '📦';
            payload.hue = Number(el.querySelector('#fHue').value) || 200;
            payload.tags = el.querySelector('#fTags').value.trim();
            const specName = el.querySelector('#fSpecName').value.trim();
            const specValues = el.querySelector('#fSpecValues').value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
            if (specName && specValues.length) payload.specs = [[specName, specValues]];
            await req('/api/merchant/products', { method: 'POST', body: payload });
          } else {
            await req(`/api/merchant/products/${p.id}`, { method: 'PATCH', body: payload });
          }
          close();
          toast(isNew ? '商品已上架' : '已保存', 'ok');
          viewProducts();
        } catch (e) {
          toast(e.message, 'err');
          btn.disabled = false; btn.textContent = '保存';
        }
      };
    }
  });
}

/* -------------------------------- 订单发货 -------------------------------- */
let orderQuery = { status: 'all', page: 1 };

async function viewOrders() {
  const d = normPager(await req(`/api/merchant/orders?${new URLSearchParams(orderQuery)}`), ['all', 'paid', 'shipped', 'done']);
  const c = d.counts;

  let carriers = [];
  try { carriers = await req('/api/merchant/carriers'); } catch { carriers = [{ key: 'sf', name: '顺丰速运' }]; }

  /* 只有「待发货且不含他店商品」的订单才能批量发 */
  const shippable = o => o.status === 'paid' && !o.crossShop;
  const picked = new Set();

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div class="seg" id="oseg">
          ${[['all', `全部 ${c.all}`], ['paid', `待发货 ${c.paid}`], ['shipped', `待收货 ${c.shipped}`], ['done', `已完成 ${c.done}`]]
            .map(([v, l]) => `<button data-status="${v}" class="${orderQuery.status === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <span class="spacer">共 ${d.total} 笔</span>
      </div>

      <div class="bulk-bar" id="ordBulk" hidden>
        <span class="bulk-count">已选 <b id="ordCount">0</b> 单</span>
        <select id="ordCarrier" class="sku-input" style="height:30px;padding:0 8px;width:auto">
          ${carriers.map(x => `<option value="${esc(x.key)}">${esc(x.name)}</option>`).join('')}
        </select>
        <button type="button" class="btn btn-primary btn-sm" id="ordShip">批量发货</button>
        <button type="button" class="bulk-clear" id="ordClear">取消选择</button>
      </div>

      <table class="list">
        <thead><tr>
          <th style="width:40px"><input type="checkbox" id="ordAll" aria-label="全选可发货订单"></th>
          <th style="width:24%">订单号</th><th>下单时间</th><th>收货人</th><th>本店金额</th><th>状态</th><th style="width:150px">操作</th>
        </tr></thead>
        <tbody>
          ${d.list.map(o => `
            <tr>
              <td>
                ${shippable(o)
                  ? `<input type="checkbox" class="ord-check" data-id="${o.id}" aria-label="选择订单 ${esc(o.orderNo)}">`
                  : '<span class="muted" title="只有待发货且不含他店商品的订单可以批量发货">—</span>'}
              </td>
              <td>
                <div style="font-family:ui-monospace,monospace;font-size:12.5px">${esc(o.orderNo)}</div>
                ${o.crossShop ? '<div class="s" style="color:var(--warn);font-size:11.5px">含其他店铺商品</div>' : ''}
              </td>
              <td class="muted">${dt(o.createdAt)}</td>
              <td>${esc(o.buyer || '—')}</td>
              <td class="price">${money(o.myAmount)}<div class="s">${o.myQty} 件</div></td>
              <td><span class="badge ${o.status}">${esc(o.statusText)}</span></td>
              <td class="row-actions">
                <button data-detail="${o.id}">详情</button>
                ${shippable(o) ? `<button data-ship="${o.id}">发货</button>` : ''}
              </td>
            </tr>`).join('') || '<tr><td colspan="7"><div class="empty"><p>暂无订单</p></div></td></tr>'}
        </tbody>
      </table>
      <div class="pager">
        <span>第 <b>${d.page}</b> / ${d.pages} 页</span>
        <button data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

  /* ---------------- 批量发货 ---------------- */
  const bulkBar = $('#ordBulk');
  const bulkCount = $('#ordCount');
  const ordAll = $('#ordAll');

  const syncBulk = () => {
    const n = picked.size;
    bulkCount.textContent = String(n);
    bulkBar.hidden = n === 0;

    const boxes = $$('.ord-check');
    boxes.forEach(b => { b.checked = picked.has(Number(b.dataset.id)); });
    if (ordAll) {
      ordAll.checked = boxes.length > 0 && n === boxes.length;
      ordAll.indeterminate = n > 0 && n < boxes.length;
    }
  };

  $$('.ord-check').forEach(box => {
    box.onchange = () => {
      const id = Number(box.dataset.id);
      box.checked ? picked.add(id) : picked.delete(id);
      syncBulk();
    };
  });

  ordAll?.addEventListener('change', () => {
    if (ordAll.checked) $$('.ord-check').forEach(b => picked.add(Number(b.dataset.id)));
    else picked.clear();
    syncBulk();
  });

  $('#ordClear').onclick = () => { picked.clear(); syncBulk(); };

  $('#ordShip').onclick = async ev => {
    const ids = [...picked];
    if (!ids.length) return toast('请先勾选订单', 'err');

    const btn = ev.currentTarget;
    const carrier = $('#ordCarrier').value;
    btn.disabled = true;
    btn.textContent = `发货中（${ids.length}）…`;

    try {
      const r = await req('/api/merchant/orders/batch-ship', { method: 'POST', body: { ids, carrier } });
      const okN = Number(r?.shipped || 0);
      const fail = Array.isArray(r?.failed) ? r.failed : [];

      if (fail.length) {
        toast(`成功 ${okN} 单，失败 ${fail.length} 单`, 'err');
        // 把失败原因摊开，否则商家不知道哪单卡住了
        modal({
          title: '部分订单发货失败',
          body: `<div style="font-size:13px;line-height:1.9;color:var(--text-2)">成功 ${okN} 单。以下订单未能发货：</div>
            <ul style="margin:10px 0 0;padding-left:18px;font-size:12.5px;line-height:2;color:var(--text-2)">
              ${fail.slice(0, 20).map(f => `<li>订单 #${f.id}：${esc(f.reason || '未知原因')}</li>`).join('')}
            </ul>`,
          footer: '<button class="btn btn-primary btn-sm" data-c>知道了</button>',
          onMount(el, close) { el.querySelector('[data-c]').onclick = close; }
        });
      } else {
        toast(`已发货 ${okN} 单`, 'ok');
      }
      viewOrders();
    } catch (e) {
      toast(e.message, 'err');
      btn.disabled = false;
      btn.textContent = '批量发货';
    }
  };

  /* ---------------- 原有交互 ---------------- */
  $('#oseg').addEventListener('click', e => {
    const b = e.target.closest('button[data-status]');
    if (!b) return;
    orderQuery.status = b.dataset.status; orderQuery.page = 1; viewOrders();
  });
  $$('.pager button[data-page]').forEach(b => b.onclick = () => {
    orderQuery.page = Number(b.dataset.page); viewOrders();
  });
  $$('[data-detail]').forEach(b => b.onclick = async () => orderDetail(Number(b.dataset.detail)));
  $$('[data-ship]').forEach(b => b.onclick = async () => shipOrder(Number(b.dataset.ship)));
}

async function orderDetail(id) {
  const o = await req(`/api/merchant/orders/${id}`);
  const addr = o.receiver || {};

  modal({
    title: `订单 ${o.orderNo}`,
    body: `
      <div style="display:flex;gap:10px;align-items:center;margin-bottom:14px">
        <span class="badge ${o.status}">${esc(o.statusText)}</span>
        <span class="muted" style="font-size:12.5px">下单于 ${dt(o.createdAt)}</span>
        ${o.crossShop ? '<span class="badge pending">含其他店铺商品，需平台发货</span>' : ''}
      </div>
      <div style="font-size:13px;color:var(--text-2);margin-bottom:14px;line-height:1.8">
        收货人：${esc(addr.name || '—')} ${esc(addr.phone || '')}<br>
        地址:${esc((addr.region || '') + ' ' + (addr.detail || ''))}<br>
        ${o.remark ? `买家备注：${esc(o.remark)}` : ''}
      </div>
      <table class="list">
        <thead><tr><th>商品</th><th>单价</th><th>数量</th><th>小计</th></tr></thead>
        <tbody>
          ${o.items.map(i => `
            <tr>
              <td><div class="prod-cell"><img src="${i.image || ''}" alt=""><div><div class="t">${esc(i.title)}</div><div class="s">${esc(i.spec || '')}${i.refundedQty ? ` · 已退 ${i.refundedQty}` : ''}</div></div></div></td>
              <td>${money(i.price)}</td>
              <td>${i.qty}</td>
              <td class="price">${money(i.price * i.qty)}</td>
            </tr>`).join('')}
        </tbody>
      </table>
      <div style="text-align:right;margin-top:12px;font-size:13px">
        本店小计：<b style="font-size:17px;color:var(--primary)">${money(o.myAmount)}</b>
      </div>`,
    footer: `${o.canShip ? '<button class="btn btn-primary" data-ship>立即发货</button>' : ''}
             <button class="btn btn-plain" data-c>关闭</button>`,
    onMount(el, close) {
      el.querySelector('[data-c]').onclick = close;
      const btn = el.querySelector('[data-ship]');
      if (btn) btn.onclick = () => { close(); shipOrder(id); };
    }
  });
}

async function shipOrder(id) {
  let carriers = [];
  try { carriers = await req('/api/merchant/carriers'); } catch { carriers = [{ key: 'sf', name: '顺丰速运' }]; }

  modal({
    title: '确认发货',
    body: `
      <div class="field"><label>快递公司</label>
        <select id="shipCarrier" class="sku-input" style="width:100%">
          ${carriers.map(c => `<option value="${c.key}">${c.name}</option>`).join('')}
        </select>
      </div>
      <div class="form-tip">确认后自动生成运单号，并写入「已发货 / 已揽收」两个物流节点。</div>`,
    footer: '<button class="btn btn-plain" data-c>取消</button><button class="btn btn-primary" data-ok>确认发货</button>',
    onMount(el, close) {
      el.querySelector('[data-c]').onclick = close;
      el.querySelector('[data-ok]').onclick = async ev => {
        const btn = ev.currentTarget;
        btn.disabled = true; btn.textContent = '发货中…';
        try {
          const r = await req(`/api/merchant/orders/${id}/ship`, {
            method: 'POST', body: { carrier: el.querySelector('#shipCarrier').value }
          });
          close();
          toast(`已发货（${r.carrier} ${r.trackingNo}）`, 'ok');
          viewOrders();
        } catch (e) {
          toast(e.message, 'err');
          btn.disabled = false; btn.textContent = '确认发货';
        }
      };
    }
  });
}

/* -------------------------------- 售后处理 -------------------------------- */
let refundQuery = { status: 'all', page: 1 };

async function viewRefunds() {
  const d = normPager(await req(`/api/merchant/refunds?${new URLSearchParams(refundQuery)}`), ['pending', 'approved', 'rejected', 'all']);
  const c = d.counts;

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div class="seg" id="rseg">
          ${[['pending', `待处理 ${c.pending}`], ['approved', `已同意 ${c.approved}`], ['rejected', `已拒绝 ${c.rejected}`], ['all', '全部']]
            .map(([v, l]) => `<button data-status="${v}" class="${refundQuery.status === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <span class="spacer">共 ${d.total} 笔</span>
      </div>
      <table class="list">
        <thead><tr>
          <th style="width:24%">退款单号</th><th>关联订单</th><th>类型 / 原因</th><th>金额</th><th>状态</th><th style="width:150px">操作</th>
        </tr></thead>
        <tbody>
          ${d.list.map(r => `
            <tr>
              <td>
                <div style="font-family:ui-monospace,monospace;font-size:12.5px">${esc(r.refundNo)}</div>
                <div class="s">${dt(r.createdAt)}</div>
              </td>
              <td style="font-size:12.5px">${esc(r.orderNo || '—')}</td>
              <td>
                <div>${esc(r.typeText)}</div>
                <div class="s" title="${esc(r.description || '')}">${esc(r.reason)}</div>
              </td>
              <td class="price">${money(r.myAmount)}
                ${r.crossShop ? '<div class="s" style="color:var(--warn);font-size:11px">含其他店铺</div>' : ''}
              </td>
              <td><span class="badge ${r.status === 'pending' ? 'pending' : r.status === 'approved' ? 'on' : 'off'}">${esc(r.statusText)}</span></td>
              <td class="row-actions">
                ${r.status === 'pending' && !r.crossShop
                  ? `<button data-ok="${r.id}">同意</button><button data-no="${r.id}">拒绝</button>`
                  : r.status === 'pending' ? '<span class="muted" style="font-size:12px">需平台处理</span>'
                  : `<span class="muted" style="font-size:12px">${esc(r.adminRemark || '已处理')}</span>`}
              </td>
            </tr>`).join('') || '<tr><td colspan="6"><div class="empty"><p>暂无售后申请</p></div></td></tr>'}
        </tbody>
      </table>
      <div class="pager">
        <span>第 <b>${d.page}</b> / ${d.pages} 页</span>
        <button data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

  $('#rseg').addEventListener('click', e => {
    const b = e.target.closest('button[data-status]');
    if (!b) return;
    refundQuery.status = b.dataset.status; refundQuery.page = 1; viewRefunds();
  });
  $$('.pager button[data-page]').forEach(b => b.onclick = () => {
    refundQuery.page = Number(b.dataset.page); viewRefunds();
  });

  $$('[data-ok]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try {
      await req(`/api/merchant/refunds/${b.dataset.ok}/approve`, { method: 'POST', body: { remark: '商家已同意' } });
      toast('已同意退款，款项将退回买家', 'ok');
      viewRefunds();
    } catch (e) { toast(e.message, 'err'); b.disabled = false; }
  });

  $$('[data-no]').forEach(b => b.onclick = () => {
    const id = b.dataset.no;
    modal({
      title: '拒绝退款申请',
      body: '<div class="field"><label>拒绝原因（买家可见）</label><textarea id="rr" rows="3" placeholder="例如：商品已签收且无质量问题"></textarea></div>',
      footer: '<button class="btn btn-plain" data-c>取消</button><button class="btn btn-primary" data-ok>确认拒绝</button>',
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        el.querySelector('[data-ok]').onclick = async ev => {
          const reason = el.querySelector('#rr').value.trim();
          if (!reason) return toast('请填写拒绝原因', 'err');
          const btn = ev.currentTarget;
          btn.disabled = true;
          try {
            await req(`/api/merchant/refunds/${id}/reject`, { method: 'POST', body: { remark: reason } });
            close(); toast('已拒绝', 'ok'); viewRefunds();
          } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
        };
      }
    });
  });
}


/* -------------------------------- 库存中心 -------------------------------- */

let stockFilter = 'all';
let stockSelected = new Set();

async function viewStock() {
  const d = await req(`/api/merchant/stock?filter=${encodeURIComponent(stockFilter)}`);
  const summary = d?.summary || {};
  const list = Array.isArray(d?.list) ? d.list : [];
  const logs = Array.isArray(d?.logs) ? d.logs : [];
  stockSelected = new Set();

  const low = num(summary.low);
  const out = num(summary.out);
  const total = num(summary.total);
  const stockTotal = num(summary.stockTotal);

  $('#view').innerHTML = `
    <div class="grid-kpi">
      <div class="kpi accent">
        <div class="label">📦 商品总数</div>
        <div class="val">${total}</div>
        <div class="sub">在售 ${total - out} 个</div>
      </div>
      <div class="kpi">
        <div class="label">⚠️ 低库存</div>
        <div class="val" style="color:var(--warn)">${low}</div>
        <div class="sub">库存 ≤ 10，建议尽快补货</div>
      </div>
      <div class="kpi">
        <div class="label">🚫 已缺货</div>
        <div class="val" style="color:var(--danger)">${out}</div>
        <div class="sub">买家已无法下单</div>
      </div>
      <div class="kpi">
        <div class="label">🧮 库存总量</div>
        <div class="val">${stockTotal.toLocaleString('zh-CN')}</div>
        <div class="sub">全部商品可售件数之和</div>
      </div>
    </div>

    <div class="panel">
      <div class="toolbar">
        <div class="seg" id="stkseg">
          ${[['all', `全部 ${total}`], ['low', `低库存 ${low}`], ['out', `缺货 ${out}`], ['healthy', '库存健康']]
            .map(([v, l]) => `<button data-filter="${v}" class="${stockFilter === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <span class="spacer">共 ${list.length} 个</span>
      </div>

      <div class="bulk-bar" id="stkBulk" hidden>
        <span class="bulk-count">已选 <b id="stkCount">0</b> 项</span>
        <button type="button" class="btn btn-primary btn-sm" id="stkReplenish">批量补货</button>
        <button type="button" class="bulk-clear" id="stkClear">取消选择</button>
      </div>

      <table class="list">
        <thead><tr>
          <th style="width:40px"><input type="checkbox" id="stkAll" aria-label="全选"></th>
          <th style="width:46%">商品</th><th>当前库存</th><th>销量</th><th>状态</th><th style="width:110px">操作</th>
        </tr></thead>
        <tbody>
          ${list.map(p => `
            <tr>
              <td><input type="checkbox" class="stk-check" data-id="${p.id}" aria-label="选择 ${esc(p.title)}"></td>
              <td>
                <div class="prod-cell">
                  <img src="${p.image}" alt="">
                  <div style="min-width:0">
                    <div class="t" title="${esc(p.title)}">${esc(p.title)}</div>
                    <div class="s">#${p.id} · ${money(p.price)}</div>
                  </div>
                </div>
              </td>
              <td class="${p.stock === 0 ? 'stock-out' : p.stock <= 10 ? 'stock-low' : ''}">
                ${p.stock === 0 ? '缺货' : p.stock}
              </td>
              <td>${p.sales}</td>
              <td><span class="badge ${p.status ? 'on' : 'off'}">${esc(p.statusText)}</span></td>
              <td class="row-actions"><button data-replenish="${p.id}">补货</button></td>
            </tr>`).join('') || '<tr><td colspan="6"><div class="empty"><p>这个筛选下没有商品</p></div></td></tr>'}
        </tbody>
      </table>
    </div>

    <div class="panel" style="margin-top:16px">
      <div class="panel-head"><h3>最近库存变动</h3><span class="right">最多显示 20 条</span></div>
      <div class="panel-body">
        ${logs.length ? `
          <table class="list">
            <thead><tr><th style="width:38%">商品</th><th>变动</th><th>变动后</th><th>原因</th><th>操作人</th><th>时间</th></tr></thead>
            <tbody>
              ${logs.map(l => `
                <tr>
                  <td><div class="t" title="${esc(l.title)}" style="max-width:280px">${esc(l.title)}</div>
                      <div class="s">#${l.productId}</div></td>
                  <td class="${l.change > 0 ? 'flow-up' : 'flow-down'}">${l.change > 0 ? '+' : ''}${l.change}</td>
                  <td>${l.after}</td>
                  <td class="muted">${esc(l.reason || '—')}</td>
                  <td class="muted">${esc(l.operator || '—')}</td>
                  <td class="muted" style="font-size:12.5px">${dt(l.createdAt)}</td>
                </tr>`).join('')}
            </tbody>
          </table>` : '<div class="empty" style="padding:26px 0"><p>还没有库存变动记录，补货后会出现在这里</p></div>'}
      </div>
    </div>`;

  /* ---------------- 勾选 ---------------- */
  const bulk = $('#stkBulk');
  const countEl = $('#stkCount');
  const allBox = $('#stkAll');

  const syncBulk = () => {
    const n = stockSelected.size;
    countEl.textContent = String(n);
    bulk.hidden = n === 0;
    const boxes = $$('.stk-check');
    boxes.forEach(b => { b.checked = stockSelected.has(Number(b.dataset.id)); });
    if (allBox) {
      allBox.checked = boxes.length > 0 && n === boxes.length;
      allBox.indeterminate = n > 0 && n < boxes.length;
    }
  };

  $$('.stk-check').forEach(box => {
    box.onchange = () => {
      const id = Number(box.dataset.id);
      box.checked ? stockSelected.add(id) : stockSelected.delete(id);
      syncBulk();
    };
  });

  allBox?.addEventListener('change', () => {
    if (allBox.checked) $$('.stk-check').forEach(b => stockSelected.add(Number(b.dataset.id)));
    else stockSelected.clear();
    syncBulk();
  });

  $('#stkClear').onclick = () => { stockSelected.clear(); syncBulk(); };

  /* ---------------- 补货 ---------------- */
  const openReplenish = (items, title) => {
    if (!items.length) return toast('请先勾选商品', 'err');

    const first = items[0];
    const suggest = first.stock === 0 ? 50 : first.stock + 50;

    modal({
      title,
      body: `
        <div style="font-size:13px;color:var(--text-2);margin-bottom:14px;line-height:1.8">
          将 <b>${items.length}</b> 个商品的库存设为下面的值${items.length === 1 ? `（当前 ${first.stock}）` : ''}。
        </div>
        <div class="field"><label>目标库存</label>
          <input id="repStock" type="number" min="0" max="999999" step="1" value="${suggest}">
        </div>
        <div class="field"><label>补货原因（选填）</label>
          <input id="repReason" maxlength="40" placeholder="如：供应商到货 / 盘点修正">
        </div>
        <div class="form-tip">设置的是目标值而不是增量，重复提交不会把库存叠加。</div>
        <div style="display:flex;gap:8px;margin-top:10px">
          ${[50, 100, 200].map(v => `<button type="button" class="btn btn-plain btn-sm" data-quick="${v}">设为 ${v}</button>`).join('')}
        </div>`,
      footer: '<button class="btn btn-plain" data-c>取消</button><button class="btn btn-primary" data-ok>确认补货</button>',
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        const input = el.querySelector('#repStock');
        input.focus();
        input.select();
        el.querySelectorAll('[data-quick]').forEach(b => {
          b.onclick = () => { input.value = b.dataset.quick; };
        });
        el.querySelector('[data-ok]').onclick = async ev => {
          const target = Number(input.value);
          if (!Number.isFinite(target) || target < 0) return toast('请输入有效库存', 'err');
          ev.currentTarget.disabled = true;
          try {
            const r = await req('/api/merchant/stock/replenish', {
              method: 'POST',
              body: {
                items: items.map(it => ({ id: it.id, stock: target })),
                reason: el.querySelector('#repReason').value.trim() || '手动补货'
              }
            });
            close();
            toast(`已更新 ${r?.updated || items.length} 个商品的库存`, 'ok');
            viewStock();
          } catch (e) {
            toast(e.message, 'err');
            ev.currentTarget.disabled = false;
          }
        };
      }
    });
  };

  $$('[data-replenish]').forEach(b => {
    b.onclick = () => {
      const p = list.find(x => x.id === Number(b.dataset.replenish));
      if (p) openReplenish([p], `补货 · ${p.title}`);
    };
  });

  $('#stkReplenish').onclick = () => {
    const items = list.filter(p => stockSelected.has(p.id));
    openReplenish(items, `批量补货（已选 ${items.length} 个）`);
  };

  $('#stkseg').addEventListener('click', e => {
    const b = e.target.closest('button[data-filter]');
    if (!b) return;
    stockFilter = b.dataset.filter;
    viewStock();
  });
}


/* 趋势图实现已抽到 /js/chart.js，商家端与平台端共用一份 */

/* ------------------------------ 经营分析（A1） ------------------------------ */

let analyticsDays = 30;
let analyticsTrendKey = 'amount';

async function viewAnalytics() {
  const d = await req(`/api/merchant/analytics?days=${analyticsDays}`);
  const s = d?.summary || {};
  const trend = Array.isArray(d?.trend) ? d.trend : [];
  const topList = Array.isArray(d?.top) ? d.top : [];

  /*
   * 图表标题旁那句「日均」。
   * 光有一根曲线，商家还是得自己估一个数 —— 直接把日均算给他。
   * 没有数据时给 null，模板里就不渲染，避免出现「日均 ¥0」误导。
   */
  const trendsAvg = trend.length
    ? trend.reduce((n, t) => n + num(t[analyticsTrendKey]), 0) / trend.length
    : null;

  const deltaHtml = v => {
    const n = num(v);
    const cls = n > 0 ? 'up' : n < 0 ? 'down' : 'flat';
    const sign = n > 0 ? '+' : '';
    return `<span class="delta ${cls}">${sign}${n}%</span>`;
  };

  const kpi = [
    { label: '💰 成交额', val: `¥${num(s.gmv).toLocaleString('zh-CN')}`, sub: '较上一周期', delta: s.gmvDelta },
    { label: '🧾 订单数', val: num(s.orders).toLocaleString('zh-CN'), sub: '较上一周期', delta: s.ordersDelta },
    { label: '🛒 客单价', val: `¥${num(s.aov).toFixed(2)}`, sub: '较上一周期', delta: s.aovDelta },
    { label: '↩️ 退款率', val: `${num(s.refundRate)}%`, sub: `退款 ¥${num(s.refund).toLocaleString('zh-CN')}`, delta: null }
  ];

  $('#view').innerHTML = `
    <div class="toolbar" style="margin-bottom:12px;padding:0;border:0;background:none">
      <div class="seg" id="anseg">
        ${[7, 30, 90].map(v => `<button data-days="${v}" class="${analyticsDays === v ? 'on' : ''}">近 ${v} 天</button>`).join('')}
      </div>
      <span class="spacer">${esc(d?.range?.from || '')} ~ ${esc(d?.range?.to || '')}</span>
    </div>

    <div class="grid-kpi">
      ${kpi.map(k => `
        <div class="kpi">
          <div class="label">${k.label}</div>
          <div class="val">${k.val}</div>
          <div class="sub">${k.delta == null ? '' : deltaHtml(k.delta) + ' '}${esc(k.sub)}</div>
        </div>`).join('')}
    </div>

    <div class="panel" style="margin-top:16px">
      <div class="panel-head">
        <h3>成交趋势</h3>
        <span class="chart-sub">${
          trendsAvg === null ? ''
            : (analyticsTrendKey === 'amount'
              ? `日均 ¥${Math.round(trendsAvg).toLocaleString('zh-CN')}`
              : `日均 ${trendsAvg.toFixed(1)} 单`)
        }</span>
        <div class="seg" id="antrend" style="margin-left:auto">
          <button data-key="amount" class="${analyticsTrendKey === 'amount' ? 'on' : ''}">成交额</button>
          <button data-key="orders" class="${analyticsTrendKey === 'orders' ? 'on' : ''}">订单数</button>
        </div>
      </div>
      <div class="panel-body">
        ${trend.length
          ? trendChart()
          : '<div class="empty" style="padding:40px 0"><p>这段时间还没有成交</p></div>'}
      </div>
    </div>

    <div class="panel" style="margin-top:16px">
      <div class="panel-head"><h3>热销 Top ${topList.length || 10}</h3><span class="right">按成交额排序（近 ${analyticsDays} 天）</span></div>
      <div class="panel-body">
        ${topList.length ? `
          <table class="list">
            <thead><tr><th style="width:52%">商品</th><th>销量</th><th>成交额</th><th style="width:180px">占比</th></tr></thead>
            <tbody>
              ${topList.map((t, i) => {
                const totalAmt = topList.reduce((n2, x) => n2 + num(x.amount), 0) || 1;
                const pct = Math.round(num(t.amount) / totalAmt * 100);
                return `<tr>
                  <td><div class="prod-cell">
                    <span class="rank-no">${i + 1}</span>
                    <img src="${esc(t.image || '')}" alt="">
                    <div style="min-width:0"><div class="t" title="${esc(t.title)}">${esc(t.title)}</div>
                    <div class="s">#${t.id}</div></div>
                  </div></td>
                  <td>${num(t.qty)}</td>
                  <td class="price">${money(t.amount)}</td>
                  <td><div class="share-bar"><i style="width:${pct}%"></i></div><div class="s">${pct}%</div></td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>` : '<div class="empty" style="padding:34px 0"><p>还没有成交数据</p></div>'}
      </div>
    </div>`;

  if (trend.length) {
    mountTrendChart($('.trend-chart'), trend, {
      valueKey: analyticsTrendKey,
      unit: analyticsTrendKey === 'amount' ? '¥' : ''
    });
  }

  $('#anseg').addEventListener('click', e => {
    const b = e.target.closest('button[data-days]');
    if (!b) return;
    analyticsDays = Number(b.dataset.days);
    viewAnalytics();
  });
  $('#antrend').addEventListener('click', e => {
    const b = e.target.closest('button[data-key]');
    if (!b) return;
    analyticsTrendKey = b.dataset.key;
    viewAnalytics();
  });
}

/* ------------------------------ 评价管理（A5） ------------------------------ */

let reviewQuery = { filter: 'all', page: 1 };

async function viewReviews() {
  const d = normPager(await req(`/api/merchant/reviews?${new URLSearchParams(reviewQuery)}`));
  const c = d.counts || {};
  const stars = n => '★★★★★'.slice(0, num(n)) + '☆☆☆☆☆'.slice(0, 5 - num(n));

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div class="seg" id="rvseg">
          ${[['all', `全部 ${num(c.all)}`], ['unreplied', `待回复 ${num(c.unreplied)}`],
             ['replied', '已回复'], ['bad', `差评 ${num(c.bad)}`]]
            .map(([v, l]) => `<button data-filter="${v}" class="${reviewQuery.filter === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <span class="spacer">平均 ${num(c.avgRating).toFixed(1)} 分 · 共 ${d.total} 条</span>
      </div>

      <div class="rv-list">
        ${d.list.map(r => `
          <div class="rv-item">
            <div class="rv-head">
              <span class="rv-user">${esc(r.userNickname || '匿名买家')}</span>
              <span class="rv-stars" title="${r.rating} 分">${stars(r.rating)}</span>
              <span class="rv-time">${dt(r.createdAt)}</span>
            </div>
            <div class="rv-body">
              <div class="rv-prod">
                <img src="${esc(r.productImage || '')}" alt="">
                <span>${esc(r.productTitle)}${r.spec ? ` · ${esc(r.spec)}` : ''}</span>
              </div>
              <p class="rv-content">${esc(r.content)}</p>
              ${r.images && r.images.length ? `<div class="rv-imgs">${r.images.map(u => `<img src="${esc(u)}" alt="">`).join('')}</div>` : ''}
              ${r.reply
                ? `<div class="rv-reply"><b>商家回复</b><span>${esc(r.reply)}</span><em>${dt(r.repliedAt)}</em></div>`
                : `<button class="btn btn-plain btn-sm" data-reply="${r.id}">回复</button>`}
            </div>
          </div>`).join('') || '<div class="empty" style="padding:40px 0"><p>这个筛选下没有评价</p></div>'}
      </div>

      <div class="pager">
        <span>第 <b>${d.page}</b> / ${d.pages} 页</span>
        <button data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

  $('#rvseg').addEventListener('click', e => {
    const b = e.target.closest('button[data-filter]');
    if (!b) return;
    reviewQuery.filter = b.dataset.filter;
    reviewQuery.page = 1;
    viewReviews();
  });

  $$('.pager button[data-page]').forEach(b => b.onclick = () => {
    reviewQuery.page = Number(b.dataset.page);
    viewReviews();
  });

  $$('[data-reply]').forEach(b => b.onclick = () => {
    const id = Number(b.dataset.reply);
    const r = d.list.find(x => x.id === id);
    modal({
      title: '回复买家评价',
      body: `
        <div class="rv-quote">${esc(r?.content || '')}</div>
        <div class="field"><label>回复内容（买家可见）</label>
          <textarea id="rvReply" rows="4" maxlength="300" placeholder="例如：感谢支持，已为您备注加急发货～"></textarea>
        </div>
        <div class="form-tip">回复会公开显示在商品详情页的评价下方，请避免泄露个人信息。</div>`,
      footer: '<button class="btn btn-plain" data-c>取消</button><button class="btn btn-primary" data-ok>发布回复</button>',
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        const ta = el.querySelector('#rvReply');
        ta.focus();
        el.querySelector('[data-ok]').onclick = async ev => {
          const text = ta.value.trim();
          if (text.length < 2) return toast('回复内容至少 2 个字', 'err');
          ev.currentTarget.disabled = true;
          try {
            await req(`/api/merchant/reviews/${id}/reply`, { method: 'POST', body: { reply: text } });
            close();
            toast('回复已发布', 'ok');
            viewReviews();
          } catch (e) {
            toast(e.message, 'err');
            ev.currentTarget.disabled = false;
          }
        };
      }
    });
  });
}


/* ------------------------------ 结算账单（A8） ------------------------------ */

async function viewSettlements() {
  const d = await req('/api/merchant/settlements');
  const s = d?.summary || {};
  const list = Array.isArray(d?.list) ? d.list : [];

  $('#view').innerHTML = `
    <div class="grid-kpi">
      <div class="kpi accent">
        <div class="label">💰 累计成交</div>
        <div class="val"><small>¥</small>${num(s.gross).toLocaleString('zh-CN')}</div>
        <div class="sub">共 ${num(s.orders)} 笔有效订单</div>
      </div>
      <div class="kpi">
        <div class="label">↩️ 累计退款</div>
        <div class="val" style="color:var(--danger)"><small>¥</small>${num(s.refund).toLocaleString('zh-CN')}</div>
        <div class="sub">已从应结金额中扣除</div>
      </div>
      <div class="kpi">
        <div class="label">🧾 应结总额</div>
        <div class="val"><small>¥</small>${num(s.net).toLocaleString('zh-CN')}</div>
        <div class="sub">成交额 − 退款</div>
      </div>
      <div class="kpi">
        <div class="label">⏳ 待结算</div>
        <div class="val" style="color:var(--warn)"><small>¥</small>${num(s.pendingNet).toLocaleString('zh-CN')}</div>
        <div class="sub">预计 ${esc(s.nextSettleAt || '—')} 出账</div>
      </div>
    </div>

    <div class="panel" style="margin-top:16px">
      <div class="panel-head"><h3>月度账单</h3><span class="right">按订单创建月份归集</span></div>
      <div class="panel-body">
        ${list.length ? `
          <table class="list">
            <thead><tr>
              <th>账期</th><th>成交额</th><th>退款</th><th>应结</th><th>订单数</th><th>状态</th><th style="width:110px">操作</th>
            </tr></thead>
            <tbody>
              ${list.map(r => `
                <tr>
                  <td><b>${esc(r.period)}</b></td>
                  <td>${money(r.gross)}</td>
                  <td class="${r.refund > 0 ? 'stock-low' : ''}">${money(r.refund)}</td>
                  <td class="price">${money(r.net)}</td>
                  <td>${num(r.orders)}</td>
                  <td><span class="badge ${r.status === 'pending' ? 'pending' : 'on'}">${esc(r.statusText)}</span></td>
                  <td class="row-actions"><button data-detail="${esc(r.period)}">明细</button></td>
                </tr>`).join('')}
            </tbody>
          </table>` : '<div class="empty" style="padding:40px 0"><p>还没有可结算的订单</p></div>'}
        <div class="form-tip" style="margin-top:12px">
          结算规则：买家确认收货或系统自动确认后计入应结；退款从当月应结中直接扣除。
          账期按自然月划分，出账后 3 个工作日内打款至结算账户。
        </div>
      </div>
    </div>`;

  $$('[data-detail]').forEach(b => b.onclick = async () => {
    const period = b.dataset.detail;
    b.disabled = true;
    try {
      const r = await req(`/api/merchant/settlements/${encodeURIComponent(period)}`);
      const rows = Array.isArray(r?.list) ? r.list : [];
      modal({
        title: `${period} 账单明细`,
        width: 720,
        body: rows.length ? `
          <table class="list" style="font-size:12.5px">
            <thead><tr><th>订单号</th><th>下单时间</th><th>件数</th><th>本店金额</th><th>退款</th><th>状态</th></tr></thead>
            <tbody>
              ${rows.map(x => `<tr>
                <td style="font-family:ui-monospace,monospace">${esc(x.orderNo)}</td>
                <td class="muted">${dt(x.createdAt)}</td>
                <td>${num(x.qty)}</td>
                <td class="price">${money(x.myAmount)}</td>
                <td class="${x.refunded > 0 ? 'stock-low' : 'muted'}">${x.refunded > 0 ? money(x.refunded) : '—'}</td>
                <td><span class="badge ${x.status === 'refunded' ? 'off' : x.status === 'done' ? 'on' : 'pending'}">${esc(ORDER_TEXT[x.status] || x.status)}</span></td>
              </tr>`).join('')}
            </tbody>
          </table>` : '<div class="empty" style="padding:30px 0"><p>该账期没有订单</p></div>',
        footer: '<button class="btn btn-primary btn-sm" data-c>关闭</button>',
        onMount(el, close) { el.querySelector('[data-c]').onclick = close; }
      });
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      b.disabled = false;
    }
  });
}

const ORDER_TEXT = { pending: '待付款', paid: '待发货', shipped: '待收货', done: '已完成', cancelled: '已取消', refunding: '退款中', refunded: '已退款' };

/* ------------------------------ 运费模板（A4） ------------------------------ */

async function viewFreight() {
  const list = await req('/api/merchant/freight');
  const rows = Array.isArray(list) ? list : [];

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div style="font-size:13px;color:var(--text-2)">
          共 <b>${rows.length}</b> 个模板 · 买家下单时按默认模板计算运费
        </div>
        <button class="btn btn-primary btn-sm" id="newFreight" style="margin-left:auto">+ 新建模板</button>
      </div>
      <div class="panel-body">
        ${rows.length ? `
          <table class="list">
            <thead><tr>
              <th style="width:26%">模板名称</th><th>首件</th><th>续件</th><th>包邮门槛</th><th>适用地区</th><th>默认</th><th style="width:170px">操作</th>
            </tr></thead>
            <tbody>
              ${rows.map(t => `
                <tr>
                  <td><b>${esc(t.name)}</b>${t.isDefault ? ' <span class="badge on">默认</span>' : ''}</td>
                  <td>¥${num(t.baseFee)}</td>
                  <td>¥${num(t.extraFee)}</td>
                  <td>${t.freeOver == null ? '<span class="muted">不包邮</span>' : `满 ¥${num(t.freeOver)}`}</td>
                  <td class="muted" style="font-size:12.5px">${t.regions.length ? esc(t.regions.join('、')) : '全国'}</td>
                  <td>${t.isDefault ? '✓' : '—'}</td>
                  <td class="row-actions">
                    <button data-edit="${t.id}">编辑</button>
                    <button data-default="${t.id}" ${t.isDefault ? 'disabled' : ''}>设为默认</button>
                    <button data-del="${t.id}" class="danger">删除</button>
                  </td>
                </tr>`).join('')}
            </tbody>
          </table>` : '<div class="empty" style="padding:40px 0"><p>还没有运费模板，新建一个才能按规则计运费</p></div>'}
        <div class="form-tip" style="margin-top:12px">
          运费 = 首件费用 +（件数 − 1）× 续件费用；达到包邮门槛则免运费。
          下单时取本店默认模板；没有模板则沿用平台统一的满 ¥99 包邮规则。
        </div>
      </div>
    </div>`;

  const openForm = (t) => {
    const isNew = !t;
    modal({
      title: isNew ? '新建运费模板' : `编辑「${t.name}」`,
      body: `
        <div class="field"><label>模板名称</label>
          <input id="ftName" maxlength="32" value="${esc(t?.name || '')}" placeholder="如：全国包邮 / 偏远地区加价">
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
          <div class="field"><label>首件运费（元）</label>
            <input id="ftBase" type="number" min="0" step="0.01" value="${t ? num(t.baseFee) : 8}">
          </div>
          <div class="field"><label>续件运费（元/件）</label>
            <input id="ftExtra" type="number" min="0" step="0.01" value="${t ? num(t.extraFee) : 3}">
          </div>
        </div>
        <div class="field"><label>包邮门槛（元，留空表示不包邮）</label>
          <input id="ftFree" type="number" min="0" step="0.01" value="${t && t.freeOver != null ? num(t.freeOver) : 99}">
        </div>
        <div class="field"><label>适用地区（逗号分隔，留空表示全国）</label>
          <input id="ftRegions" maxlength="200" value="${esc(t ? t.regions.join(',') : '')}" placeholder="如：江浙沪,广东">
        </div>
        <label class="chk-row"><input type="checkbox" id="ftDefault" ${t?.isDefault ? 'checked' : ''}> 设为默认模板</label>`,
      footer: '<button class="btn btn-plain" data-c>取消</button><button class="btn btn-primary" data-ok>保存</button>',
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        el.querySelector('[data-ok]').onclick = async ev => {
          const name = el.querySelector('#ftName').value.trim();
          if (name.length < 2) return toast('模板名称至少 2 个字', 'err');

          const freeRaw = el.querySelector('#ftFree').value.trim();
          const body = {
            name,
            baseFee: Number(el.querySelector('#ftBase').value) || 0,
            extraFee: Number(el.querySelector('#ftExtra').value) || 0,
            freeOver: freeRaw === '' ? null : Number(freeRaw),
            regions: el.querySelector('#ftRegions').value.split(/[,，]/).map(x => x.trim()).filter(Boolean),
            isDefault: el.querySelector('#ftDefault').checked
          };

          ev.currentTarget.disabled = true;
          try {
            if (isNew) await req('/api/merchant/freight', { method: 'POST', body });
            else await req(`/api/merchant/freight/${t.id}`, { method: 'PATCH', body });
            close();
            toast(isNew ? '模板已创建' : '模板已更新', 'ok');
            viewFreight();
          } catch (e) {
            toast(e.message, 'err');
            ev.currentTarget.disabled = false;
          }
        };
      }
    });
  };

  $('#newFreight').onclick = () => openForm(null);

  const find = id => rows.find(x => x.id === Number(id));

  $$('[data-edit]').forEach(b => b.onclick = () => openForm(find(b.dataset.edit)));

  $$('[data-default]').forEach(b => b.onclick = async () => {
    const t = find(b.dataset.default);
    if (!t) return;
    b.disabled = true;
    try {
      await req(`/api/merchant/freight/${t.id}`, { method: 'PATCH', body: { isDefault: true } });
      toast(`「${t.name}」已设为默认`, 'ok');
      viewFreight();
    } catch (e) {
      toast(e.message, 'err');
      b.disabled = false;
    }
  });

  $$('[data-del]').forEach(b => b.onclick = () => {
    const t = find(b.dataset.del);
    if (!t) return;
    modal({
      title: `删除「${t.name}」`,
      body: '<div style="font-size:13px;color:var(--text-2);line-height:1.9">删除后无法恢复。已产生的订单运费不受影响。</div>',
      footer: '<button class="btn btn-plain" data-c>取消</button><button class="btn btn-primary" data-ok>确认删除</button>',
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        el.querySelector('[data-ok]').onclick = async () => {
          close();
          try {
            await req(`/api/merchant/freight/${t.id}`, { method: 'DELETE' });
            toast('已删除', 'ok');
            viewFreight();
          } catch (e) {
            toast(e.message, 'err');
          }
        };
      }
    });
  });
}

/* -------------------------------- 店铺设置 -------------------------------- */

/**
 * 预置店铺图标。
 * 之前只有一个 emoji 输入框，商家在 Windows 上根本敲不出 emoji，
 * 实际等于只能用默认的 🏪。改成点选。
 */
const SHOP_LOGOS = [
  '🏪', '🛍️', '🛒', '📱', '💻', '⌚', '💄', '👗', '👟', '👜',
  '🍎', '🥬', '☕', '🍜', '🍰', '🛋️', '🪑', '📚', '🧸', '⛺',
  '🎁', '🎨', '🐱', '🌿', '🔧', '🎵', '⚽', '🧴'
];


/** 店铺图标内联渲染：图片路径出 <img>，其余当 emoji 文本 */
function logoInner(v) {
  const s = String(v || '🏪');
  return /^\/uploads\//.test(s) ? `<img src="${s}" alt="店铺图标">` : esc(s);
}

/**
 * 压缩图片到指定边长，输出 JPEG data URL。
 * 用 canvas 而不是直接读原图：手机拍的图 4000px、5MB 起，
 * base64 之后会超过接口的请求体上限。
 */
function compressImage(file, maxSide = 400) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      return reject(new Error('只支持 JPG / PNG / WebP 格式'));
    }
    if (file.size > 8 * 1024 * 1024) {
      return reject(new Error('原图不能超过 8MB'));
    }

    const img = new Image();
    const url = URL.createObjectURL(file);

    img.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      // 透明 PNG 转 JPEG 会变黑底，先铺白
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('图片解析失败，请换一张试试'));
    };
    img.src = url;
  });
}

async function viewShop() {
  const d = await req('/api/merchant/profile');

  /*
   * 字段兜底。
   * 之前本地预览的 profile 只回了 name/logo/intro/status，
   * 「店铺 ID」那行直接渲染成 #undefined，经营状态与入驻时间也一起空着。
   * 接口已经补齐，但前端不该假设每个字段一定存在。
   */
  const STATUS_TEXT = { active: '营业中', pending: '待审核', suspended: '已停用', rejected: '已驳回' };
  const status = d.status || 'active';
  const statusText = d.statusText || STATUS_TEXT[status] || '—';
  const shopId = d.id != null ? `#${d.id}` : '—';
  const rating = Number(d.rating || 0);
  let picked = d.logo || '🏪';

  $('#view').innerHTML = `
    <div class="two-col">
      <div class="panel">
        <div class="panel-head"><h3>店铺资料</h3><span class="right">买家在商品卡与详情页看到的就是这些</span></div>
        <div class="panel-body">
          <div class="field">
            <label>店铺图标</label>
            <div class="logo-picker" id="logoPicker">
              ${SHOP_LOGOS.map(e => `<button type="button" class="logo-opt${e === picked ? ' on' : ''}" data-logo="${e}" title="使用 ${e}">${e}</button>`).join('')}
            </div>
            <div class="logo-now">
              <span class="logo-preview" id="logoPreview">${logoInner(picked)}</span>
              <span class="logo-actions">
                <button type="button" class="btn btn-plain btn-sm" id="uploadLogo">上传图片</button>
                <input type="file" id="logoFile" accept="image/jpeg,image/png,image/webp" hidden>
              </span>
              <span class="muted">点上方图标，或上传 400×400 的图片</span>
            </div>
          </div>
          <div class="field"><label>店铺名称</label><input id="sName" maxlength="32" value="${esc(d.name || '')}" placeholder="2~32 个字"></div>
          <div class="field"><label>店铺简介</label><textarea id="sIntro" rows="3" maxlength="120" placeholder="一句话说清主营什么">${esc(d.intro || '')}</textarea></div>
          <div class="field"><label>联系电话</label><input id="sContact" maxlength="32" value="${esc(d.contact || '')}" placeholder="客服电话或手机号"></div>
          <button class="btn btn-primary" id="saveShop">保存修改</button>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>入驻信息</h3></div>
        <div class="panel-body">
          <div class="rank-row"><span class="rank-title">店铺 ID</span><b>${shopId}</b></div>
          <div class="rank-row">
            <span class="rank-title">经营状态</span>
            <b><span class="badge ${status === 'active' ? 'on' : 'off'}">${esc(statusText)}</span></b>
          </div>
          <div class="rank-row">
            <span class="rank-title">店铺评分</span>
            <b>${rating > 0 ? rating.toFixed(1) + ' 分' : '暂无评分'}</b>
          </div>
          <div class="rank-row"><span class="rank-title">入驻时间</span><b>${dt(d.createdAt)}</b></div>
          <div class="rank-row"><span class="rank-title">审核时间</span><b>${dt(d.reviewedAt)}</b></div>
          <div class="form-tip" style="margin-top:12px">
            经营状态由平台管理。需要停业、变更经营主体或修改结算信息，请联系平台运营。
          </div>
        </div>
      </div>
    </div>`;

  $('#logoPicker').addEventListener('click', e => {
    const b = e.target.closest('button[data-logo]');
    if (!b) return;
    picked = b.dataset.logo;
    $$('#logoPicker .logo-opt').forEach(x => x.classList.toggle('on', x === b));
    $('#logoPreview').innerHTML = logoInner(picked);
  });

  /* 上传图片：先本地压到 400×400，再随保存一起提交 ——
     不压的话手机原图动辄 5MB，base64 后能到 7MB，直接被请求体上限拦掉。 */
  $('#uploadLogo').onclick = () => $('#logoFile').click();

  $('#logoFile').onchange = async ev => {
    const file = ev.target.files?.[0];
    ev.target.value = '';           // 允许连续选同一张
    if (!file) return;

    try {
      const dataUrl = await compressImage(file, 400);
      picked = dataUrl;             // 保存时再换成服务器地址
      $$('#logoPicker .logo-opt').forEach(x => x.classList.remove('on'));
      $('#logoPreview').innerHTML = `<img src="${dataUrl}" alt="店铺图标预览">`;
      toast('图片已就绪，点「保存修改」后生效', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  };

  $('#saveShop').onclick = async ev => {
    const btn = ev.currentTarget;
    btn.disabled = true; btn.textContent = '保存中…';
    try {
      /* 图标是刚上传的 data URL，先落盘换成服务器路径，再写进店铺档案 */
      let logo = picked;
      if (String(logo).startsWith('data:')) {
        const up = await req('/api/merchant/logo', { method: 'POST', body: { image: logo } });
        logo = up.url;
      }

      shop = await req('/api/merchant/profile', {
        method: 'PATCH',
        body: {
          logo,
          name: $('#sName').value.trim(),
          intro: $('#sIntro').value.trim(),
          contact: $('#sContact').value.trim()
        }
      });
      $('#shopName').textContent = shop.name;
      $('#whoName').textContent = shop.name;
      $('#whoLogo').innerHTML = logoInner(shop.logo);
      toast('店铺信息已更新', 'ok');
      viewShop();
    } catch (e) {
      toast(e.message, 'err');
      btn.disabled = false; btn.textContent = '保存修改';
    }
  };
}

/* --------------------------------- 启动 --------------------------------- */
boot();
