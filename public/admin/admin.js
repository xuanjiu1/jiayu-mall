/* 佳屿后台 · 管理端逻辑 */
/*
 * 平台端用自己的会话键，不与管理端/商城共用。
 * 共用会让「管理端登录 → 打开商家工作台」变成免密进入。
 */
import { trendChartBox as trendChart, mountTrendChart } from '/js/chart.js';

const TOKEN_KEY = 'jy_admin_token';
const USER_KEY = 'jy_admin_user';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => `¥${Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

/** 店铺 logo：可能是 emoji，也可能是商家上传的图片路径 */
function logoHtml(v) {
  const s = String(v || '🏪');
  return /^\/uploads\//.test(s) ? `<img src="${esc(s)}" alt="店铺图标">` : esc(s);
}
const dt = iso => {
  if (!iso) return '—';
  const d = new Date(iso), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const STATUS = { pending: '待付款', paid: '待发货', shipped: '待收货', done: '已完成', cancelled: '已取消', refunding: '退款中', refunded: '已退款' };

/* --------------------------------- 请求 --------------------------------- */
async function req(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem(TOKEN_KEY) || ''}` },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) {
    if (res.status === 403) throw new Error(json.message || '无后台管理权限');
    logout();
    throw new Error(json.message || '登录已失效');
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

/* --------------------------------- 登录 --------------------------------- */
function logout() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  $('#app').hidden = true;
  $('#gate').hidden = false;
}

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

/**
 * 清空登录门里的账号密码。
 *
 * 浏览器密码管理器按 domain 记住上次成功的凭据，autocomplete="off"
 * 并不能阻止它回填（同域登录过商城前台 jiayu，后台一打开就自动带上
 * jiayu/123456，看起来像把密码写死在页面里）。
 * 显示登录门时主动清一次。
 */
function clearGateInputs() {
  const u = $('#gPhone');
  const p2 = $('#gPass');
  if (u) u.value = '';
  if (p2) p2.value = '';
}

function boot() {
  const user = currentUser();
  if (!localStorage.getItem(TOKEN_KEY) || user?.role !== 'admin') {
    $('#gate').hidden = false;
    $('#app').hidden = true;
    clearGateInputs();
    return;
  }
  $('#gate').hidden = true;
  $('#app').hidden = false;
  $('#whoName').textContent = user.nickname || '管理员';
  $('#todayTip').textContent = new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
  route();
  refreshNavDots();
}

/** 侧边栏红点：有待审核商家时提醒运营去处理 */
async function refreshNavDots() {
  try {
    const d = await req('/api/admin/stats');
    const dot = $('#merchantDot');
    if (dot) dot.hidden = !(Number(d.kpi.pendingMerchants) > 0);
  } catch { /* 红点拿不到不影响主流程 */ }
}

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
    if (data.user.role !== 'admin') throw new Error('该账号没有后台管理权限');
    localStorage.setItem(TOKEN_KEY, data.token);
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
    toast('登录成功', 'ok');
    boot();
  } catch (e2) {
    err.textContent = e2.message;
    err.hidden = false;
  } finally {
    btn.disabled = false; btn.textContent = '登 录';
  }
});

$('#logout').onclick = logout;

/* --------------------------------- 路由 --------------------------------- */
const TITLES = {
  dashboard: '平台看板', reports: '数据报表', users: '用户管理', merchants: '商家管理',
  products: '商品管理', orders: '订单管理', refunds: '售后管理', coupons: '优惠券运营', audit: '操作日志'
};

function route() {
  const view = (location.hash.replace(/^#\//, '') || 'dashboard').split('?')[0];
  const name = TITLES[view] ? view : 'dashboard';
  $('#pageTitle').textContent = TITLES[name];
  $$('#sideNav a').forEach(a => a.classList.toggle('on', a.dataset.view === name));
  $('#view').innerHTML = `<div class="skeleton" style="height:280px;margin-top:8px"></div>`;
  ({ dashboard: viewDashboard, reports: viewReports, users: viewUsers, merchants: viewMerchants, products: viewProducts, orders: viewOrders, refunds: viewRefunds, coupons: viewCoupons, audit: viewAudit })[name]();
}

window.addEventListener('hashchange', route);

/* -------------------------------- 数据看板 -------------------------------- */
async function viewDashboard() {
  const raw = await req('/api/admin/stats');
  /*
   * 看板是所有后台页里最容易白屏的一页：kpi 少一个字段，
   * `k.todaySales.toLocaleString()` 就抛错，整页留白。
   * 这里把用到的结构全部补成安全值。
   */
  const k = {
    todaySales: num(raw?.kpi?.todaySales),
    todayOrders: num(raw?.kpi?.todayOrders),
    pendingShip: num(raw?.kpi?.pendingShip),
    totalGmv: num(raw?.kpi?.totalGmv),
    paidOrders: num(raw?.kpi?.paidOrders),
    activeProducts: num(raw?.kpi?.activeProducts),
    products: num(raw?.kpi?.products),
    lowStock: num(raw?.kpi?.lowStock),
    pendingMerchants: num(raw?.kpi?.pendingMerchants),
    users: num(raw?.kpi?.users),
    merchants: num(raw?.kpi?.merchants)
  };
  const d = {
    kpi: k,
    trend: Array.isArray(raw?.trend) ? raw.trend : [],
    categoryShare: Array.isArray(raw?.categoryShare) ? raw.categoryShare : [],
    topProducts: Array.isArray(raw?.topProducts) ? raw.topProducts : []
  };
  const max = Math.max(1, ...d.trend.map(t => num(t.amount)));
  const totalShare = Math.max(1, d.categoryShare.reduce((s2, c) => s2 + num(c.amount), 0));

  $('#view').innerHTML = `
    <div class="grid-kpi">
      <div class="kpi accent">
        <div class="label">💰 今日销售额</div>
        <div class="val"><small>¥</small>${k.todaySales.toLocaleString('zh-CN')}</div>
        <div class="sub">今日成交 ${k.todayOrders} 单</div>
      </div>
      <div class="kpi">
        <div class="label">📦 待发货</div>
        <div class="val">${k.pendingShip}</div>
        <div class="sub">需要尽快处理</div>
      </div>
      <div class="kpi">
        <div class="label">🧾 累计成交</div>
        <div class="val"><small>¥</small>${k.totalGmv.toLocaleString('zh-CN')}</div>
        <div class="sub">有效订单 ${k.paidOrders} 笔</div>
      </div>
      <div class="kpi">
        <div class="label">🛒 在售商品</div>
        <div class="val">${k.activeProducts}<span style="font-size:14px;color:var(--text-3)"> / ${k.products}</span></div>
        <div class="sub">${k.lowStock} 款库存低于 30</div>
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-head"><h3>近 7 日成交趋势</h3><span class="right">按支付时间统计</span></div>
        <div class="panel-body">
          <div class="chart">
            ${d.trend.every(t => t.amount === 0)
              ? '<div class="empty"><div class="ico">📈</div><p>近 7 日暂无成交</p></div>'
              : d.trend.map(t => `
                <div class="col">
                  <div class="bar ${t.amount === 0 ? 'zero' : ''}" style="height:${Math.max(3, (t.amount / max) * 100)}%">
                    <span class="tip">${money(t.amount)} · ${t.orders} 单</span>
                  </div>
                  <div class="date">${t.date}</div>
                </div>`).join('')}
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>热销商品 Top 5</h3><span class="right">按销售额</span></div>
        <div class="panel-body">
          ${d.topProducts.length ? d.topProducts.map((p, i) => `
            <div class="rank-row">
              <span class="rank-no">${i + 1}</span>
              <span class="rank-title" title="${esc(p.title)}">${esc(p.title)}</span>
              <span class="muted" style="font-size:12px">${p.qty} 件</span>
              <span class="rank-val">${money(p.revenue)}</span>
            </div>`).join('') : '<div class="empty" style="padding:36px 0"><p>暂无销售数据</p></div>'}
        </div>
      </div>
    </div>

    <div class="two-col">
      <div class="panel">
        <div class="panel-head"><h3>成交类目占比</h3></div>
        <div class="panel-body">
          ${d.categoryShare.length ? d.categoryShare.map(c => `
            <div class="share-row">
              <div class="share-top"><span>${esc(c.name)}</span><b>${money(c.amount)}</b></div>
              <div class="share-bar"><i style="width:${Math.max(2, (c.amount / totalShare) * 100)}%"></i></div>
            </div>`).join('') : '<div class="empty" style="padding:30px 0"><p>暂无成交数据</p></div>'}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>运营提醒</h3></div>
        <div class="panel-body">
          <div class="rank-row"><span style="font-size:16px">🚚</span><span class="rank-title">待发货订单</span><b class="rank-val">${k.pendingShip} 笔</b></div>
          <div class="rank-row"><span style="font-size:16px">⚠️</span><span class="rank-title">低库存商品（<30 件）</span><b class="rank-val">${k.lowStock || 0} 款</b></div>
          <div class="rank-row"><span style="font-size:16px">🏪</span><span class="rank-title">入驻商家</span><b class="rank-val">${k.merchants || 0} 家${k.pendingMerchants ? ` · <span style="color:#b26a00">${k.pendingMerchants} 家待审核</span>` : ''}</b></div>
          <div class="rank-row"><span style="font-size:16px">👥</span><span class="rank-title">注册用户</span><b class="rank-val">${k.users || 0} 人</b></div>
          <div style="margin-top:14px;display:flex;gap:8px">
            <a class="btn btn-plain btn-sm" href="#/orders?status=paid">去发货</a>
            <a class="btn btn-plain btn-sm" href="#/products">管理商品</a>
            ${k.pendingMerchants ? '<a class="btn btn-plain btn-sm" href="#/merchants">审核商家</a>' : ''}
          </div>
        </div>
      </div>
    </div>`;
}



/* 趋势图与商家端共用 /js/chart.js，避免两边各写一份、改一家忘一家 */

/* ------------------------------ 数据报表（B4） ------------------------------ */

let reportRange = { from: '', to: '' };

function dateNDaysAgo(n) {
  return new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
}

async function viewReports() {
  if (!reportRange.to) reportRange.to = new Date().toISOString().slice(0, 10);
  if (!reportRange.from) reportRange.from = dateNDaysAgo(29);

  const qs = new URLSearchParams({ from: reportRange.from, to: reportRange.to });
  const d = await req(`/api/admin/reports?${qs}`);
  const s = d?.summary || {};
  const trend = Array.isArray(d?.trend) ? d.trend : [];
  const cats = Array.isArray(d?.categories) ? d.categories : [];
  const shops = Array.isArray(d?.merchants) ? d.merchants : [];

  $('#view').innerHTML = `
    <div class="toolbar" style="margin-bottom:12px">
      <div class="seg" id="rptQuick">
        ${[['7', '近 7 天'], ['30', '近 30 天'], ['m', '本月']].map(([v, l]) => `<button data-quick="${v}">${l}</button>`).join('')}
      </div>
      <input type="date" id="rptFrom" value="${esc(reportRange.from)}" style="width:auto">
      <span class="muted">至</span>
      <input type="date" id="rptTo" value="${esc(reportRange.to)}" style="width:auto">
      <button class="btn btn-primary btn-sm" id="rptGo">查询</button>
      <button class="btn btn-plain btn-sm" id="rptExport" style="margin-left:auto">导出 CSV</button>
    </div>

    <div class="grid-kpi">
      <div class="kpi accent">
        <div class="label">💰 成交额 GMV</div>
        <div class="val"><small>¥</small>${num(s.gmv).toLocaleString('zh-CN')}</div>
        <div class="sub">覆盖 ${num(d?.range?.days)} 天</div>
      </div>
      <div class="kpi">
        <div class="label">🧾 有效订单</div>
        <div class="val">${num(s.paidOrders).toLocaleString('zh-CN')}</div>
        <div class="sub">全部订单 ${num(s.orders)} 笔</div>
      </div>
      <div class="kpi">
        <div class="label">🛒 客单价</div>
        <div class="val"><small>¥</small>${num(s.aov).toFixed(2)}</div>
        <div class="sub">GMV ÷ 有效订单</div>
      </div>
      <div class="kpi">
        <div class="label">↩️ 退款率</div>
        <div class="val" style="color:${num(s.refundRate) > 5 ? 'var(--danger)' : 'var(--ok)'}">${num(s.refundRate)}%</div>
        <div class="sub">${num(s.refundOrders)} 笔退款</div>
      </div>
    </div>

    <div class="panel" style="margin-top:16px">
      <div class="panel-head"><h3>成交趋势</h3><span class="right">${esc(reportRange.from)} ~ ${esc(reportRange.to)}</span></div>
      <div class="panel-body">
        ${trend.length ? trendChart() : '<div class="empty" style="padding:40px 0"><p>所选区间没有成交</p></div>'}
      </div>
    </div>

    <div class="two-col" style="margin-top:16px">
      <div class="panel">
        <div class="panel-head"><h3>类目占比</h3><span class="right">按成交额</span></div>
        <div class="panel-body">
          ${cats.length ? cats.map(c => `
            <div class="cat-row">
              <span class="cat-name">${esc(c.name)}</span>
              <div class="share-bar"><i style="width:${Math.min(100, c.share)}%"></i></div>
              <span class="cat-val">${money(c.amount)}</span>
              <span class="cat-pct">${c.share}%</span>
            </div>`).join('') : '<div class="empty" style="padding:30px 0"><p>暂无数据</p></div>'}
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>商家排行</h3><span class="right">Top ${shops.length || 10}</span></div>
        <div class="panel-body">
          ${shops.length ? `
            <table class="list" style="font-size:12.5px">
              <thead><tr><th style="width:46%">店铺</th><th>成交额</th><th>订单</th></tr></thead>
              <tbody>
                ${shops.map((m, i) => `<tr>
                  <td><div class="prod-cell">
                    <span class="rank-no">${i + 1}</span>
                    <span class="shop-logo" style="width:28px;height:28px;font-size:15px">${logoHtml(m.logo)}</span>
                    <div class="t">${esc(m.name)}</div>
                  </div></td>
                  <td class="price">${money(m.amount)}</td>
                  <td>${num(m.orders)}</td>
                </tr>`).join('')}
              </tbody>
            </table>` : '<div class="empty" style="padding:30px 0"><p>暂无数据</p></div>'}
        </div>
      </div>
    </div>`;

  // 图表按容器真实宽度绘制，必须等 DOM 落地后再挂
  if (trend.length) {
    mountTrendChart($('.trend-chart'), trend, { valueKey: 'amount', unit: '¥' });
  }

  const reload = () => {
    reportRange.from = $('#rptFrom').value || dateNDaysAgo(29);
    reportRange.to = $('#rptTo').value || new Date().toISOString().slice(0, 10);
    viewReports();
  };

  $('#rptGo').onclick = reload;
  $('#rptFrom').onchange = reload;
  $('#rptTo').onchange = reload;

  $('#rptQuick').addEventListener('click', e => {
    const b = e.target.closest('button[data-quick]');
    if (!b) return;
    const v = b.dataset.quick;
    if (v === 'm') {
      const now = new Date();
      reportRange.from = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
      reportRange.to = now.toISOString().slice(0, 10);
    } else {
      reportRange.to = new Date().toISOString().slice(0, 10);
      reportRange.from = dateNDaysAgo(Number(v) - 1);
    }
    viewReports();
  });

  /* 导出：把趋势、类目、商家三段拼进一个 CSV，Excel 能直接打开 */
  $('#rptExport').onclick = () => {
    const lines = [];
    const q = v => `"${String(v).replace(/"/g, '""')}"`;

    lines.push(`报表区间,${q(reportRange.from)},${q(reportRange.to)}`);
    lines.push('');
    lines.push('日期,成交额,订单数,退款额');
    trend.forEach(t => lines.push([t.date, t.amount, t.orders, t.refund].join(',')));
    lines.push('');
    lines.push('类目,成交额,占比%');
    cats.forEach(c => lines.push([q(c.name), c.amount, c.share].join(',')));
    lines.push('');
    lines.push('店铺,成交额,订单数');
    shops.forEach(m => lines.push([q(m.name), m.amount, m.orders].join(',')));

    // \ufeff 是 BOM，不加的话 Excel 打开中文会乱码
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `佳屿报表_${reportRange.from}_${reportRange.to}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    toast('报表已导出', 'ok');
  };
}

/* ------------------------------ 操作日志（B7） ------------------------------ */

let auditQuery = { action: 'all', q: '', page: 1 };

const AUDIT_GROUPS = [
  ['all', '全部'],
  ['product', '商品'],
  ['order', '订单'],
  ['refund', '售后'],
  ['merchant', '商家'],
  ['user', '用户'],
  ['coupon', '优惠券'],
  ['stock', '库存'],
  ['freight', '运费'],
  ['review', '评价']
];

const ROLE_TEXT = { admin: '平台', merchant: '商家', consumer: '买家' };

async function viewAudit() {
  const d = normPager(await req(`/api/admin/audit?${new URLSearchParams(auditQuery)}`));
  const g = d.groups || {};

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <input type="text" id="aq" placeholder="搜索操作人 / 内容 / 对象 ID" value="${esc(auditQuery.q)}">
        <div class="seg" id="aseg">
          ${AUDIT_GROUPS.map(([v, l]) => {
            const n = v === 'all' ? num(g.all ?? d.total) : num(g[v]);
            return `<button data-action="${v}" class="${auditQuery.action === v ? 'on' : ''}">${l}${n ? ` ${n}` : ''}</button>`;
          }).join('')}
        </div>
        <span class="spacer">共 ${d.total} 条</span>
      </div>

      <table class="list">
        <thead><tr>
          <th style="width:150px">时间</th><th style="width:150px">操作人</th><th style="width:110px">动作</th>
          <th>对象</th><th style="width:40%">详情</th><th style="width:120px">IP</th>
        </tr></thead>
        <tbody>
          ${d.list.map(a => `
            <tr>
              <td class="muted" style="font-size:12.5px">${dt(a.createdAt)}</td>
              <td>
                <div style="font-size:12.5px">${esc(a.actorName)}</div>
                <div class="s">${esc(ROLE_TEXT[a.actorRole] || a.actorRole || '—')}</div>
              </td>
              <td><span class="audit-tag ${esc(String(a.action).split('.')[0])}">${esc(a.actionText)}</span></td>
              <td class="muted" style="font-size:12.5px">
                ${a.targetType ? `${esc(a.targetType)}${a.targetId != null ? ` #${a.targetId}` : ''}` : '—'}
              </td>
              <td style="font-size:12.5px;line-height:1.7">${esc(a.detail || '—')}</td>
              <td class="muted" style="font-size:12px;font-family:ui-monospace,monospace">${esc(a.ip || '—')}</td>
            </tr>`).join('') || '<tr><td colspan="6"><div class="empty"><p>还没有操作记录</p></div></td></tr>'}
        </tbody>
      </table>

      <div class="pager">
        <span>第 <b>${d.page}</b> / ${d.pages} 页</span>
        <button data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

  $('#aq').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      auditQuery.q = e.target.value.trim();
      auditQuery.page = 1;
      viewAudit();
    }
  });

  $('#aseg').addEventListener('click', e => {
    const b = e.target.closest('button[data-action]');
    if (!b) return;
    auditQuery.action = b.dataset.action;
    auditQuery.page = 1;
    viewAudit();
  });

  $$('.pager button[data-page]').forEach(b => b.onclick = () => {
    auditQuery.page = Number(b.dataset.page);
    viewAudit();
  });
}

/* -------------------------------- 用户管理 -------------------------------- */

let userQuery = { role: 'all', status: 'all', q: '', page: 1 };

async function viewUsers() {
  const d = normPager(await req(`/api/admin/users?${new URLSearchParams(userQuery)}`));
  const c = d.counts || {};

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <input type="text" id="uq" placeholder="搜索昵称或手机号" value="${esc(userQuery.q)}">
        <div class="seg" id="useg">
          ${[['all', `全部 ${num(c.all)}`], ['consumer', `买家 ${num(c.consumer)}`],
             ['merchant', `商家 ${num(c.merchant)}`], ['admin', `管理员 ${num(c.admin)}`]]
            .map(([v, l]) => `<button data-role="${v}" class="${userQuery.role === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <div class="seg" id="useg2">
          ${[['all', '不限状态'], ['active', `正常 ${num(c.active)}`], ['banned', `已封禁 ${num(c.banned)}`]]
            .map(([v, l]) => `<button data-status="${v}" class="${userQuery.status === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
      </div>

      <table class="list">
        <thead><tr>
          <th style="width:26%">用户</th><th>手机号</th><th>角色</th><th>订单 / 消费</th><th>状态</th><th>注册时间</th><th style="width:160px">操作</th>
        </tr></thead>
        <tbody>
          ${d.list.map(u => `
            <tr>
              <td>
                <div class="prod-cell">
                  <span class="shop-logo">${u.avatar ? esc(u.avatar) : '👤'}</span>
                  <div style="min-width:0">
                    <div class="t" title="${esc(u.nickname)}">${esc(u.nickname)}</div>
                    <div class="s">#${u.id}${u.shopName ? ` · ${esc(u.shopName)}` : ''}</div>
                  </div>
                </div>
              </td>
              <td style="font-family:ui-monospace,monospace;font-size:12.5px">${esc(u.phone)}</td>
              <td><span class="badge ${u.role === 'admin' ? 'on' : u.role === 'merchant' ? 'pending' : 'off'}">${esc(u.roleText)}</span></td>
              <td>
                <div style="font-size:12.5px">${num(u.orderCount)} 单</div>
                <div class="s">${money(num(u.spend))}</div>
              </td>
              <td><span class="badge ${u.banned ? 'off' : 'on'}">${u.banned ? '已封禁' : '正常'}</span></td>
              <td class="muted" style="font-size:12.5px">${dt(u.createdAt)}</td>
              <td class="row-actions">
                <button data-reset="${u.id}">重置密码</button>
                ${u.banned
                  ? `<button data-unban="${u.id}">解封</button>`
                  : `<button data-ban="${u.id}" class="danger">封禁</button>`}
              </td>
            </tr>`).join('') || '<tr><td colspan="7"><div class="empty"><p>没有匹配的用户</p></div></td></tr>'}
        </tbody>
      </table>
      <div class="pager">
        <span>第 <b>${d.page}</b> / ${d.pages} 页</span>
        <button data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

  const find = id => d.list.find(x => x.id === Number(id));

  $('#uq').addEventListener('keydown', e => {
    if (e.key === 'Enter') { userQuery.q = e.target.value.trim(); userQuery.page = 1; viewUsers(); }
  });
  $('#useg').addEventListener('click', e => {
    const b = e.target.closest('button[data-role]');
    if (!b) return;
    userQuery.role = b.dataset.role; userQuery.page = 1; viewUsers();
  });
  $('#useg2').addEventListener('click', e => {
    const b = e.target.closest('button[data-status]');
    if (!b) return;
    userQuery.status = b.dataset.status; userQuery.page = 1; viewUsers();
  });
  $$('.pager button[data-page]').forEach(b => b.onclick = () => {
    userQuery.page = Number(b.dataset.page); viewUsers();
  });

  const setStatus = async (u, status) => {
    try {
      await req(`/api/admin/users/${u.id}/status`, { method: 'POST', body: { status } });
      toast(status === 'banned' ? `已封禁「${u.nickname}」` : `已解封「${u.nickname}」`, 'ok');
      viewUsers();
    } catch (e) { toast(e.message, 'err'); }
  };

  $$('[data-ban]').forEach(b => b.onclick = () => {
    const u = find(b.dataset.ban);
    if (!u) return;
    modal({
      title: `封禁「${u.nickname}」`,
      body: `
        <div style="font-size:13px;color:var(--text-2);line-height:1.9">
          封禁后该账号立即无法登录，已登录的会话也会失效；其历史订单与数据不受影响，可随时解封。
        </div>`,
      footer: '<button class="btn btn-plain" data-c>取消</button><button class="btn btn-primary" data-ok>确认封禁</button>',
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        el.querySelector('[data-ok]').onclick = () => { close(); setStatus(u, 'banned'); };
      }
    });
  });

  $$('[data-unban]').forEach(b => b.onclick = () => {
    const u = find(b.dataset.unban);
    if (u) setStatus(u, 'active');
  });

  $$('[data-reset]').forEach(b => b.onclick = async () => {
    const u = find(b.dataset.reset);
    if (!u) return;
    b.disabled = true;
    try {
      const r = await req(`/api/admin/users/${u.id}/reset-password`, { method: 'POST' });
      modal({
        title: `「${u.nickname}」的新密码`,
        body: `
          <div style="font-size:13px;color:var(--text-2);line-height:1.9;margin-bottom:14px">
            密码已重置。这串密码只显示这一次，请立即复制并转告用户。
          </div>
          <div class="new-pwd">${esc(r.password)}</div>
          <div class="form-tip" style="margin-top:12px">
            用户下次登录后建议自行修改密码；此操作不会影响其历史订单与数据。
          </div>`,
        footer: '<button class="btn btn-primary btn-sm" data-c>我已记下</button>',
        onMount(el, close) { el.querySelector('[data-c]').onclick = close; }
      });
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      b.disabled = false;
    }
  });
}

/* -------------------------------- 商家管理 -------------------------------- */
let merQuery = { q: '', status: 'all', page: 1 };
const MERCHANT_BADGE = { pending: 'pending', active: 'on', suspended: 'off', rejected: 'off' };

async function viewMerchants() {
  const d = normPager(await req(`/api/admin/merchants?${new URLSearchParams(merQuery)}`));
  const c = d.counts || {};

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <input type="text" id="mq" placeholder="搜索店铺名 / 手机号" value="${esc(merQuery.q)}">
        <div class="seg" id="mseg">
          ${[['all', `全部 ${d.total}`], ['pending', `待审核 ${c.pending || 0}`], ['active', `营业中 ${c.active || 0}`],
             ['suspended', `已停用 ${c.suspended || 0}`], ['rejected', `已驳回 ${c.rejected || 0}`]]
            .map(([v, l]) => `<button data-status="${v}" class="${merQuery.status === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
      </div>
      <table class="list">
        <thead><tr>
          <th style="width:40%">店铺</th><th>联系手机</th><th>商品数</th><th>状态</th><th>入驻时间</th><th style="width:150px">操作</th>
        </tr></thead>
        <tbody>
          ${d.list.map(m => `
            <tr>
              <td>
                <div class="prod-cell">
                  <span class="shop-logo">${logoHtml(m.logo)}</span>
                  <div style="min-width:0">
                    <div class="t" title="${esc(m.name)}">${esc(m.name)}</div>
                    <div class="s">#${m.id} · ${esc(m.intro || '暂无简介')}</div>
                  </div>
                </div>
              </td>
              <td>${esc(m.phone)}</td>
              <td>${m.productCount}</td>
              <td><span class="badge ${MERCHANT_BADGE[m.status] || 'off'}">${esc(m.statusText)}</span></td>
              <td class="muted">${dt(m.createdAt)}</td>
              <td class="row-actions">
                ${m.status === 'pending' ? `<button data-approve="${m.id}">通过</button><button data-reject="${m.id}">驳回</button>` : ''}
                ${m.status === 'active' ? `<button data-suspend="${m.id}">停用</button>` : ''}
                ${m.status === 'suspended' ? `<button data-resume="${m.id}">恢复</button>` : ''}
                ${m.status === 'rejected' ? `<span class="muted" style="font-size:12px" title="${esc(m.rejectReason)}">${esc(m.rejectReason || '已驳回')}</span>` : ''}
              </td>
            </tr>`).join('') || '<tr><td colspan="6"><div class="empty"><p>没有匹配的商家</p></div></td></tr>'}
        </tbody>
      </table>
      <div class="pager">
        <span>第 <b>${d.page}</b> / ${d.pages} 页</span>
        <button data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

  $('#mq').addEventListener('keydown', e => {
    if (e.key === 'Enter') { merQuery.q = e.target.value.trim(); merQuery.page = 1; viewMerchants(); }
  });
  $('#mseg').addEventListener('click', e => {
    const b = e.target.closest('button[data-status]');
    if (!b) return;
    merQuery.status = b.dataset.status; merQuery.page = 1; viewMerchants();
  });
  $$('.pager button[data-page]').forEach(b => b.onclick = () => {
    merQuery.page = Number(b.dataset.page); viewMerchants();
  });

  const find = id => d.list.find(x => x.id === Number(id));

  $$('[data-approve]').forEach(b => b.onclick = async () => {
    const m = find(b.dataset.approve);
    b.disabled = true; b.textContent = '处理中…';
    try {
      await req(`/api/admin/merchants/${m.id}/review`, { method: 'POST', body: { action: 'approve' } });
      toast(`「${m.name}」已通过审核`, 'ok');
      viewMerchants();
    } catch (e) { toast(e.message, 'err'); b.disabled = false; b.textContent = '通过'; }
  });

  $$('[data-reject]').forEach(b => b.onclick = () => rejectMerchant(find(b.dataset.reject)));

  $$('[data-suspend]').forEach(b => b.onclick = async () => {
    const m = find(b.dataset.suspend);
    b.disabled = true;
    try {
      await req(`/api/admin/merchants/${m.id}/suspend`, { method: 'POST' });
      toast(`「${m.name}」已停用`, 'ok');
      viewMerchants();
    } catch (e) { toast(e.message, 'err'); b.disabled = false; }
  });

  $$('[data-resume]').forEach(b => b.onclick = async () => {
    const m = find(b.dataset.resume);
    b.disabled = true;
    try {
      await req(`/api/admin/merchants/${m.id}/resume`, { method: 'POST' });
      toast(`「${m.name}」已恢复营业`, 'ok');
      viewMerchants();
    } catch (e) { toast(e.message, 'err'); b.disabled = false; }
  });
}

function rejectMerchant(m) {
  modal({
    title: `驳回「${m.name}」的入驻申请`,
    body: `<div class="field"><label>驳回原因（商家在商家端能看到）</label>
      <textarea id="mr" rows="3" placeholder="例如：店铺资质不完整，请补充营业执照后重新提交"></textarea></div>`,
    footer: '<button class="btn btn-plain" data-x>取消</button><button class="btn btn-primary" id="mrOk">确认驳回</button>',
    onMount(mask, close) {
      mask.querySelector('[data-x]').onclick = close;
      mask.querySelector('#mrOk').onclick = async () => {
        const reason = mask.querySelector('#mr').value.trim();
        if (!reason) return toast('请填写驳回原因', 'err');
        try {
          await req(`/api/admin/merchants/${m.id}/review`, { method: 'POST', body: { action: 'reject', reason } });
          close(); toast('已驳回', 'ok'); viewMerchants();
        } catch (e) { toast(e.message, 'err'); }
      };
    }
  });
}

/* -------------------------------- 商品管理 -------------------------------- */
let prodQuery = { q: '', status: 'all', page: 1 };

async function viewProducts() {
  const d = normPager(await req(`/api/admin/products?${new URLSearchParams(prodQuery)}`));
  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <input type="text" id="pq" placeholder="搜索商品名称 / 店铺" value="${esc(prodQuery.q)}">
        <div class="seg" id="pseg">
          ${[['all', '全部'], ['1', '在售'], ['0', '已下架']].map(([v, l]) =>
            `<button data-status="${v}" class="${prodQuery.status === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <span class="spacer">共 ${d.total} 件商品</span>
      </div>
      <table class="list">
        <thead><tr>
          <th style="width:38%">商品</th><th>价格</th><th>库存</th><th>销量</th><th>状态</th><th style="width:110px">操作</th>
        </tr></thead>
        <tbody>
          ${d.list.map(p => `
            <tr>
              <td>
                <div class="prod-cell">
                  <img src="${p.image}" alt="">
                  <div style="min-width:0">
                    <div class="t" title="${esc(p.title)}">${esc(p.title)}</div>
                    <div class="s">#${p.id} · ${esc(p.merchantName || p.shop || '未归属商家')}</div>
                  </div>
                </div>
              </td>
              <td class="price">${money(p.price)}</td>
              <td class="${p.stock < 30 ? 'stock-low' : ''}">${p.stock}</td>
              <td>${p.sales}</td>
              <td><span class="badge ${p.status ? 'on' : 'off'}">${p.status ? '在售' : '已下架'}</span></td>
              <td class="row-actions"><button data-edit="${p.id}">编辑</button></td>
            </tr>`).join('') || '<tr><td colspan="6"><div class="empty"><p>没有匹配的商品</p></div></td></tr>'}
        </tbody>
      </table>
      <div class="pager">
        <span>第 <b>${d.page}</b> / ${d.pages} 页</span>
        <button data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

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
  $$('[data-edit]').forEach(b => b.onclick = () => {
    const p = d.list.find(x => x.id === Number(b.dataset.edit));
    editProduct(p);
  });
}

async function editProduct(row) {
  let d;
  try { d = await req(`/api/admin/products/${row.id}`); }
  catch (e) { return toast(e.message, 'err'); }

  modal({
    title: '编辑商品',
    body: `
      <div class="prod-cell" style="margin-bottom:14px">
        <img src="${d.image}" alt="">
        <div><div class="t">${esc(d.title)}</div><div class="s">#${d.id} · ${esc(d.shop || '')}</div></div>
      </div>
      <div class="field"><label>上架状态</label>
        <select id="eStatus" class="sku-input" style="width:100%">
          <option value="1" ${d.status ? 'selected' : ''}>在售</option>
          <option value="0" ${d.status ? '' : 'selected'}>已下架</option>
        </select>
      </div>
      <div style="font-size:12.5px;color:var(--text-3);margin:14px 0 8px">规格明细（价格与库存按 SKU 生效）</div>
      <table class="list sku-table" style="font-size:12.5px">
        <thead><tr><th>规格</th><th style="width:104px">价格</th><th style="width:92px">库存</th></tr></thead>
        <tbody>
          ${d.skus.map(s => `
            <tr data-sku="${s.id}">
              <td>${esc(s.spec)}<div style="color:#9aa1ab;font-size:11px">${esc(s.sku_code || '')}</div></td>
              <td><input class="sku-input sku-price" type="number" min="0.01" step="0.01" value="${s.price}"></td>
              <td><input class="sku-input sku-stock" type="number" min="0" step="1" value="${s.stock}"></td>
            </tr>`).join('')}
        </tbody>
      </table>
      <div style="font-size:11.5px;color:var(--text-3);margin-top:8px">库存合计 <b id="skuTotal">${d.skus.reduce((n, s) => n + s.stock, 0)}</b> 件</div>`,
    footer: `<button class="btn btn-plain btn-sm" data-c>取消</button>
             <button class="btn btn-primary btn-sm" data-ok>保存</button>`,
    onMount(el, close) {
      const rows = [...el.querySelectorAll('tbody tr')];
      el.querySelector('[data-c]').onclick = close;
      el.querySelector('[data-ok]').onclick = async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true; btn.textContent = '保存中…';
        try {
          await req(`/api/admin/products/${d.id}`, { method: 'PATCH', body: { status: Number(el.querySelector('#eStatus').value) } });
          for (const tr of rows) {
            const price = Number(tr.querySelector('.sku-price').value);
            const stock = Number(tr.querySelector('.sku-stock').value);
            await req(`/api/admin/skus/${tr.dataset.sku}`, { method: 'PATCH', body: { price, stock } });
          }
          close(); toast('商品与规格已更新', 'ok'); viewProducts();
        } catch (e) {
          toast(e.message, 'err');
          btn.disabled = false; btn.textContent = '保存';
        }
      };
    }
  });
}

/* -------------------------------- 订单管理 -------------------------------- */
let orderQuery = { status: 'all', q: '', page: 1 };

async function viewOrders() {
  const d = normPager(await req(`/api/admin/orders?${new URLSearchParams(orderQuery)}`));
  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div class="seg" id="oseg">
          ${[['all', '全部'], ['pending', '待付款'], ['paid', '待发货'], ['shipped', '待收货'], ['done', '已完成'], ['cancelled', '已取消']]
            .map(([v, l]) => `<button data-status="${v}" class="${orderQuery.status === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <input type="text" id="oq" placeholder="搜索订单号 / 手机号" value="${esc(orderQuery.q)}">
        <span class="spacer">共 ${d.total} 笔</span>
      </div>
      <table class="list">
        <thead><tr><th>订单</th><th>用户</th><th>商品</th><th>金额</th><th>状态</th><th>下单时间</th><th style="width:110px">操作</th></tr></thead>
        <tbody>
          ${d.list.map(o => `
            <tr>
              <td><div style="font-size:12.5px">${esc(o.order_no)}</div><div class="s" style="font-size:11.5px;color:var(--text-3)">#${o.id}</div></td>
              <td><div style="font-size:12.5px">${esc(o.nickname)}</div><div style="font-size:11.5px;color:var(--text-3)">${esc(o.phone)}</div></td>
              <td><div style="font-size:12.5px;max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(o.items[0]?.title || '')}</div>
                  <div style="font-size:11.5px;color:var(--text-3)">共 ${o.items.reduce((n, i) => n + i.qty, 0)} 件</div></td>
              <td class="price">${money(o.pay_amount)}</td>
              <td><span class="badge ${o.status}">${STATUS[o.status] || o.status}</span></td>
              <td style="font-size:12.5px;color:var(--text-2)">${dt(o.created_at)}</td>
              <td class="row-actions">
                <button data-detail="${o.id}">详情</button>
                ${o.status === 'paid' ? `<button data-ship="${o.id}">发货</button>` : ''}
                ${['shipped', 'done'].includes(o.status) && o.tracking_no ? `<button data-logi="${o.id}">物流</button>` : ''}
              </td>
            </tr>`).join('') || '<tr><td colspan="7"><div class="empty"><p>没有匹配的订单</p></div></td></tr>'}
        </tbody>
      </table>
      <div class="pager">
        <span>第 <b>${d.page}</b> / ${d.pages} 页</span>
        <button data-page="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>上一页</button>
        <button data-page="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

  $('#oseg').addEventListener('click', e => {
    const b = e.target.closest('button[data-status]');
    if (!b) return;
    orderQuery.status = b.dataset.status; orderQuery.page = 1; viewOrders();
  });
  $('#oq').addEventListener('keydown', e => {
    if (e.key === 'Enter') { orderQuery.q = e.target.value.trim(); orderQuery.page = 1; viewOrders(); }
  });
  $$('.pager button[data-page]').forEach(b => b.onclick = () => {
    orderQuery.page = Number(b.dataset.page); viewOrders();
  });
  $$('[data-ship]').forEach(b => b.onclick = async () => {
    const o = d.list.find(x => x.id === Number(b.dataset.ship));
    let carriers = [];
    try { carriers = await req('/api/admin/carriers'); } catch { carriers = [{ key: 'sf', name: '顺丰速运' }]; }

    modal({
      title: `发货 · 订单 ${o.order_no}`,
      body: `
        <div style="font-size:13px;color:var(--text-2);margin-bottom:14px">
          收货人：${esc(o.address.name)} ${esc(o.address.phone)}<br>
          地址：${esc(o.address.region)} ${esc(o.address.detail)}
        </div>
        <div class="field"><label>快递公司</label>
          <select id="shipCarrier" class="sku-input" style="width:100%">
            ${carriers.map(c => `<option value="${c.key}">${c.name}</option>`).join('')}
          </select>
        </div>
        <div class="form-tip">确认后自动生成运单号，并写入「商家已发货 / 已揽收」两个节点</div>`,
      footer: `<button class="btn btn-plain btn-sm" data-c>取消</button>
               <button class="btn btn-primary btn-sm" data-ok>确认发货</button>`,
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        el.querySelector('[data-ok]').onclick = async (ev) => {
          const btn = ev.currentTarget;
          btn.disabled = true; btn.textContent = '发货中…';
          try {
            const r = await req(`/api/admin/orders/${o.id}/ship`, { method: 'POST', body: { carrier: el.querySelector('#shipCarrier').value } });
            close(); toast(`已发货：${r.carrier} ${r.trackingNo}`, 'ok'); viewOrders();
          } catch (e) {
            toast(e.message, 'err'); btn.disabled = false; btn.textContent = '确认发货';
          }
        };
      }
    });
  });

  $$('[data-logi]').forEach(b => b.onclick = async () => {
    const orderId = Number(b.dataset.logi);
    let t;
    try { t = await req(`/api/admin/orders/${orderId}/logistics`); }
    catch (e) { return toast(e.message, 'err'); }

    const render = (data) => `
      <div style="font-size:12.5px;color:var(--text-2);margin-bottom:12px">
        运单：<b>${esc(data.carrier || '-')}</b> ${esc(data.trackingNo || '')}
      </div>
      <div class="logi-line">
        ${data.nodes.map((n, i) => `
          <div class="logi-node ${i === 0 ? 'on' : ''}">
            <div class="logi-dot"></div>
            <div class="logi-body">
              <div class="logi-title">${esc(n.title)}</div>
              <div class="logi-detail">${esc(n.detail || '')}</div>
              <div class="logi-time">${dt(n.at)}</div>
            </div>
          </div>`).join('')}
      </div>`;

    const open = (data) => {
      modal({
        title: `物流轨迹 · ${data.trackingNo || ''}`,
        body: render(data),
        footer: `${data.nextTitle ? `<button class="btn btn-primary btn-sm" data-adv>模拟推进：${data.nextTitle}</button>` : '<span class="muted" style="font-size:12.5px">包裹已签收</span>'}
                 <button class="btn btn-plain btn-sm" data-c>关闭</button>`,
        onMount(el, close) {
          el.querySelector('[data-c]').onclick = close;
          const adv = el.querySelector('[data-adv]');
          if (adv) adv.onclick = async () => {
            adv.disabled = true;
            try {
              const r = await req(`/api/admin/orders/${orderId}/logistics/advance`, { method: 'POST' });
              toast(r.signed ? '已签收，订单完成' : `已更新：${r.title}`, 'ok');
              close(); viewOrders();
            } catch (e) { toast(e.message, 'err'); adv.disabled = false; }
          };
        }
      });
    };
    open(t);
  });
  $$('[data-detail]').forEach(b => b.onclick = () => {
    const o = d.list.find(x => x.id === Number(b.dataset.detail));
    modal({
      title: `订单 ${o.order_no}`,
      body: `
        <div style="font-size:12.5px;color:var(--text-2);line-height:1.9;margin-bottom:12px">
          <div>状态：<span class="badge ${o.status}">${STATUS[o.status]}</span></div>
          <div>收货人：${esc(o.address.name)} ${esc(o.address.phone)}</div>
          <div>地址：${esc(o.address.region)} ${esc(o.address.detail)}</div>
          <div>备注：${esc(o.remark || '无')}</div>
          <div>下单：${dt(o.created_at)} ｜ 支付：${dt(o.paid_at)}</div>
        </div>
        <table class="list" style="font-size:12.5px">
          ${o.items.map(i => `<tr><td>${esc(i.title)}<div style="color:var(--text-3);font-size:11.5px">${esc(i.spec || '')}</div></td>
            <td style="text-align:right">${money(i.price)} × ${i.qty}</td></tr>`).join('')}
          <tr><td style="color:var(--text-3)">商品金额 / 优惠 / 运费</td>
              <td style="text-align:right">${money(o.goods_amount)} / -${money(o.discount)} / ${o.freight ? money(o.freight) : '免运费'}</td></tr>
          <tr><td><b>实付</b></td><td style="text-align:right" class="price"><b>${money(o.pay_amount)}</b></td></tr>
        </table>`,
      footer: `<button class="btn btn-primary btn-sm" data-c>关闭</button>`,
      onMount(el, close) { el.querySelector('[data-c]').onclick = close; }
    });
  });
}

/* -------------------------------- 售后管理 -------------------------------- */
let refundQuery = { status: 'pending', page: 1 };

async function viewRefunds() {
  const d = normPager(await req(`/api/admin/refunds?${new URLSearchParams(refundQuery)}`));
  const dot = document.querySelector('#refundDot');
  if (dot) dot.hidden = !(d.counts?.pending > 0);

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div class="seg" id="rseg">
          ${[['pending', '待审核'], ['approved', '已退款'], ['rejected', '已拒绝'], ['cancelled', '已撤销'], ['all', '全部']]
            .map(([v, l]) => `<button data-status="${v}" class="${refundQuery.status === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <span class="spacer">共 ${d.total} 笔售后${d.counts?.pending ? ` · 待审核 ${d.counts.pending}` : ''}</span>
      </div>
      <table class="list">
        <thead><tr>
          <th>售后单</th><th>订单 / 用户</th><th>商品</th><th>类型 / 原因</th><th>退款金额</th><th>状态</th><th>申请时间</th><th style="width:120px">操作</th>
        </tr></thead>
        <tbody>
          ${d.list.map(r => `
            <tr>
              <td><div style="font-size:12.5px">${esc(r.refundNo)}</div>
                  <div style="font-size:11.5px;color:var(--text-3)">#${r.id}</div></td>
              <td><div style="font-size:12.5px">${esc(r.orderNo)}</div>
                  <div style="font-size:11.5px;color:var(--text-3)">${esc(r.nickname)} · ${esc(r.phone)}</div></td>
              <td><div class="prod-cell">
                    <img src="${r.items[0]?.image || ''}" alt="">
                    <div><div class="t" style="max-width:180px">${esc(r.items[0]?.title || '')}</div>
                    <div class="s">共 ${r.items.reduce((n, i) => n + i.qty, 0)} 件</div></div>
                  </div></td>
              <td><div style="font-size:12.5px">${esc(r.typeText)}</div>
                  <div style="font-size:11.5px;color:var(--text-3)">${esc(r.reason)}</div>
                  ${r.description ? `<div style="font-size:11.5px;color:var(--text-3)" title="${esc(r.description)}">${esc(r.description.slice(0, 16))}…</div>` : ''}</td>
              <td class="price">${money(r.amount)}</td>
              <td><span class="badge ${r.status === 'pending' ? 'refunding' : r.status}">${r.statusText}</span></td>
              <td style="font-size:12.5px;color:var(--text-2)">${dt(r.createdAt)}</td>
              <td class="row-actions">
                ${r.status === 'pending'
                  ? `<button data-approve="${r.id}">同意</button><button class="danger" data-reject="${r.id}">拒绝</button>`
                  : `<button data-detail="${r.id}">详情</button>`}
              </td>
            </tr>`).join('') || '<tr><td colspan="8"><div class="empty"><p>没有待处理的售后单</p></div></td></tr>'}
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

  const handle = (id, kind) => {
    const r = d.list.find(x => x.id === id);
    modal({
      title: kind === 'approve' ? '同意退款' : '拒绝退款',
      body: `
        <div style="font-size:13px;color:var(--text-2);line-height:1.9;margin-bottom:12px">
          售后单 ${esc(r.refundNo)} · ${esc(r.typeText)} · 退款金额 <b class="price">${money(r.amount)}</b>
        </div>
        <div class="field"><label>${kind === 'approve' ? '处理备注（选填）' : '拒绝理由（必填，用户可见）'}</label>
          <textarea id="rfRemark" rows="3" maxlength="200" placeholder="${kind === 'approve' ? '如：已确认，全额退款' : '如：商品已使用，不符合七天无理由条件'}"></textarea>
        </div>
        ${kind === 'approve' ? '<div class="form-tip">同意后：款项原路退回，SKU 库存与销量回滚，优惠券自动返还</div>' : ''}`,
      footer: `<button class="btn btn-plain btn-sm" data-c>取消</button>
               <button class="btn ${kind === 'approve' ? 'btn-primary' : 'btn-plain'} btn-sm" data-ok>${kind === 'approve' ? '确认退款' : '确认拒绝'}</button>`,
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        el.querySelector('[data-ok]').onclick = async (ev) => {
          const btn = ev.currentTarget;
          const remark = el.querySelector('#rfRemark').value.trim();
          if (kind === 'reject' && remark.length < 4) return toast('请填写拒绝理由', 'err');
          btn.disabled = true; btn.textContent = '处理中…';
          try {
            await req(`/api/admin/refunds/${r.id}/${kind}`, { method: 'POST', body: { remark } });
            close(); toast(kind === 'approve' ? '已退款' : '已拒绝', 'ok'); viewRefunds();
          } catch (e) {
            toast(e.message, 'err'); btn.disabled = false; btn.textContent = kind === 'approve' ? '确认退款' : '确认拒绝';
          }
        };
      }
    });
  };

  $$('[data-approve]').forEach(b => b.onclick = () => handle(Number(b.dataset.approve), 'approve'));
  $$('[data-reject]').forEach(b => b.onclick = () => handle(Number(b.dataset.reject), 'reject'));
  $$('[data-detail]').forEach(b => b.onclick = () => {
    const r = d.list.find(x => x.id === Number(b.dataset.detail));
    modal({
      title: `售后单 ${r.refundNo}`,
      body: `<div style="font-size:12.5px;color:var(--text-2);line-height:2">
        <div>类型：${esc(r.typeText)} ｜ 原因：${esc(r.reason)}</div>
        <div>说明：${esc(r.description || '无')}</div>
        <div>金额：<b class="price">${money(r.amount)}</b> ｜ 订单：${esc(r.orderNo)}</div>
        <div>状态：${esc(r.statusText)} ｜ 申请：${dt(r.createdAt)} ｜ 处理：${dt(r.handledAt)}</div>
        <div>处理备注：${esc(r.adminRemark || '无')}</div>
      </div>`,
      footer: `<button class="btn btn-primary btn-sm" data-c>关闭</button>`,
      onMount(el, close) { el.querySelector('[data-c]').onclick = close; }
    });
  });
}

/* ------------------------------- 优惠券运营 ------------------------------- */
async function viewCoupons() {
  const raw = await req('/api/admin/coupons');
  /*
   * 后端约定返回数组，但历史上出现过「包一层 {list,total}」的情况。
   * 直接 list.reduce 会抛 "reduce is not a function"，整页白屏 ——
   * 用户看到的就是「优惠券模块打不开」。
   */
  const list = Array.isArray(raw) ? raw : (raw?.list || []);
  const totalClaimed = list.reduce((n, c) => n + num(c.claimed), 0);
  const totalUsed = list.reduce((n, c) => n + num(c.used), 0);

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div style="font-size:13px;color:var(--text-2)">
          共 <b>${list.length}</b> 张券 · 累计领取 <b>${totalClaimed}</b> 张 · 已核销 <b>${totalUsed}</b> 张
          · 核销率 <b>${totalClaimed ? Math.round(totalUsed / totalClaimed * 100) : 0}%</b>
        </div>
        <button class="btn btn-primary btn-sm" id="newCoupon" style="margin-left:auto">+ 新建优惠券</button>
      </div>
      <table class="list">
        <thead><tr>
          <th>券名称</th><th>类型 / 面额</th><th>使用门槛</th><th>适用范围</th>
          <th>已领 / 总量</th><th>已核销</th><th>有效期至</th><th>状态</th><th style="width:80px">操作</th>
        </tr></thead>
        <tbody>
          ${list.map(c => `
            <tr>
              <td><div style="font-size:13px;font-weight:600">${esc(c.title)}</div>
                  <div style="font-size:11.5px;color:var(--text-3)">${esc(c.description || '')}</div></td>
              <td><span class="price">${c.type === 'discount' ? `${(c.value * 10).toFixed(1).replace('.0', '')}折` : '¥' + c.value}</span>
                  <span style="font-size:11.5px;color:var(--text-3)">${c.type === 'discount' ? '折扣券' : '满减券'}</span></td>
              <td>${c.minAmount > 0 ? `满 ¥${c.minAmount}` : '无门槛'}</td>
              <td style="font-size:12.5px">${c.scope === 'category' ? '指定类目' : '全场通用'}</td>
              <td>${c.claimed} / ${c.total}
                  <div class="share-bar" style="margin-top:4px"><i style="width:${Math.min(100, Math.round(c.claimed / Math.max(1, c.total) * 100))}%"></i></div></td>
              <td>${c.used}</td>
              <td style="font-size:12.5px;color:var(--text-2)">${dt(c.endAt).slice(0, 10)}</td>
              <td><span class="badge ${c.status === 1 ? 'on' : 'off'}">${c.status === 1 ? '发放中' : '已停发'}</span></td>
              <td class="row-actions"><button data-toggle="${c.id}">${c.status === 1 ? '停发' : '恢复'}</button></td>
            </tr>`).join('') || '<tr><td colspan="9"><div class="empty"><p>还没有优惠券</p></div></td></tr>'}
        </tbody>
      </table>
    </div>`;

  $('#newCoupon', root0()).onclick = () => openCouponForm();
  $$('[data-toggle]').forEach(b => b.onclick = async () => {
    const c = list.find(x => x.id === Number(b.dataset.toggle));
    try {
      await req(`/api/admin/coupons/${c.id}`, { method: 'PATCH', body: { status: c.status === 1 ? 0 : 1 } });
      toast(c.status === 1 ? '已停发，买家端不再展示' : '已恢复发放', 'ok');
      viewCoupons();
    } catch (e) { toast(e.message, 'err'); }
  });

  function root0() { return document; }
}

function openCouponForm() {
  modal({
    title: '新建优惠券', width: 520,
    body: `
      <div class="field"><label>券名称</label><input id="cTitle" class="sku-input" placeholder="如：双 11 专享券" maxlength="20"></div>
      <div class="form-row">
        <div class="field"><label>类型</label>
          <select id="cType" class="sku-input">
            <option value="threshold">满减券（减固定金额）</option>
            <option value="discount">折扣券（如 0.9 = 9 折）</option>
          </select>
        </div>
        <div class="field"><label>面额 / 折扣率</label><input id="cValue" class="sku-input" type="number" step="0.01" min="0.01" placeholder="30 或 0.9"></div>
      </div>
      <div class="form-row">
        <div class="field"><label>使用门槛（元）</label><input id="cMin" class="sku-input" type="number" min="0" value="0"></div>
        <div class="field"><label>发放总量</label><input id="cTotal" class="sku-input" type="number" min="1" value="200"></div>
      </div>
      <div class="form-row">
        <div class="field"><label>有效期（天）</label><input id="cDays" class="sku-input" type="number" min="1" value="30"></div>
        <div class="field"><label>适用范围</label>
          <select id="cScope" class="sku-input">
            <option value="all">全场通用</option>
            <option value="category">指定类目</option>
          </select>
        </div>
      </div>
      <div class="field" id="cCatWrap" hidden><label>适用类目</label>
        <select id="cScopeId" class="sku-input">
          <option value="1">数码家电</option><option value="2">服饰鞋包</option><option value="3">美妆个护</option>
          <option value="4">食品生鲜</option><option value="5">家居日用</option><option value="6">运动户外</option>
          <option value="7">母婴玩具</option><option value="8">图书文娱</option>
        </select>
      </div>
      <div class="field"><label>券面说明</label><input id="cDesc" class="sku-input" placeholder="如：全场可用，可与平台满减叠加" maxlength="60"></div>`,
    footer: `<button class="btn btn-plain btn-sm" data-c>取消</button>
             <button class="btn btn-primary btn-sm" data-ok>创建并发放</button>`,
    onMount(el, close) {
      el.querySelector('#cScope').onchange = e => { el.querySelector('#cCatWrap').hidden = e.target.value !== 'category'; };
      el.querySelector('[data-c]').onclick = close;
      el.querySelector('[data-ok]').onclick = async (ev) => {
        const btn = ev.currentTarget;
        const body = {
          title: el.querySelector('#cTitle').value.trim(),
          type: el.querySelector('#cType').value,
          value: Number(el.querySelector('#cValue').value),
          min_amount: Number(el.querySelector('#cMin').value) || 0,
          total: Number(el.querySelector('#cTotal').value) || 100,
          days: Number(el.querySelector('#cDays').value) || 30,
          scope: el.querySelector('#cScope').value,
          scope_id: Number(el.querySelector('#cScopeId').value),
          description: el.querySelector('#cDesc').value.trim()
        };
        btn.disabled = true; btn.textContent = '创建中…';
        try {
          await req('/api/admin/coupons', { method: 'POST', body });
          close(); toast('优惠券已创建', 'ok'); viewCoupons();
        } catch (e) {
          toast(e.message, 'err'); btn.disabled = false; btn.textContent = '创建并发放';
        }
      };
    }
  });
}

/* --------------------------------- 启动 --------------------------------- */
boot();
