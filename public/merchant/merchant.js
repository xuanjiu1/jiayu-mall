/* 佳屿商家 · 商家工作台
 *
 * 与平台端的差别不只是配色：
 *   1. 数据边界 —— 所有请求打到 /api/merchant/*，后端用 req.merchant.id 过滤
 *   2. 能做的事更少 —— 不能审商家、不能发别家的货、不能碰跨店订单
 *   3. 令牌与商城共用（同域 localStorage），在商城登录过的商家进来免登录
 */
const TOKEN_KEY = 'jy_token';
const USER_KEY = 'jy_user';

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
function showScreen(name) {
  ['gate', 'join', 'blocked', 'app'].forEach(k => { $('#' + k).hidden = k !== name; });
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
  $('#whoLogo').textContent = shop.logo || '🏪';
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

$('#gFill').onclick = () => { $('#gPhone').value = '13900000001'; $('#gPass').value = 'merchant888'; };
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
const TITLES = { dashboard: '经营概况', products: '商品管理', orders: '订单发货', refunds: '售后处理', shop: '店铺设置' };
const VIEWS = { dashboard: viewDashboard, products: viewProducts, orders: viewOrders, refunds: viewRefunds, shop: viewShop };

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
  const d = await req('/api/merchant/dashboard');
  const s = d.stats;
  const max = Math.max(1, ...d.trend.map(t => t.amount));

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

async function viewProducts() {
  const d = await req(`/api/merchant/products?${new URLSearchParams(prodQuery)}`);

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
      <table class="list">
        <thead><tr>
          <th style="width:42%">商品</th><th>价格</th><th>库存</th><th>销量</th><th>状态</th><th style="width:140px">操作</th>
        </tr></thead>
        <tbody>
          ${d.list.map(p => `
            <tr>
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
                <button data-toggle="${p.id}">${p.status ? '下架' : '上架'}</button>
              </td>
            </tr>`).join('') || '<tr><td colspan="6"><div class="empty"><p>本店还没有商品，点右上角发布一个</p></div></td></tr>'}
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
  const d = await req(`/api/merchant/orders?${new URLSearchParams(orderQuery)}`);
  const c = d.counts;

  $('#view').innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <div class="seg" id="oseg">
          ${[['all', `全部 ${c.all}`], ['paid', `待发货 ${c.paid}`], ['shipped', `待收货 ${c.shipped}`], ['done', `已完成 ${c.done}`]]
            .map(([v, l]) => `<button data-status="${v}" class="${orderQuery.status === v ? 'on' : ''}">${l}</button>`).join('')}
        </div>
        <span class="spacer">共 ${d.total} 笔</span>
      </div>
      <table class="list">
        <thead><tr>
          <th style="width:26%">订单号</th><th>下单时间</th><th>收货人</th><th>本店金额</th><th>状态</th><th style="width:150px">操作</th>
        </tr></thead>
        <tbody>
          ${d.list.map(o => `
            <tr>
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
                ${o.status === 'paid' && !o.crossShop ? `<button data-ship="${o.id}">发货</button>` : ''}
              </td>
            </tr>`).join('') || '<tr><td colspan="6"><div class="empty"><p>暂无订单</p></div></td></tr>'}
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
  const d = await req(`/api/merchant/refunds?${new URLSearchParams(refundQuery)}`);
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

/* -------------------------------- 店铺设置 -------------------------------- */
async function viewShop() {
  const d = await req('/api/merchant/profile');

  $('#view').innerHTML = `
    <div class="two-col">
      <div class="panel">
        <div class="panel-head"><h3>店铺资料</h3></div>
        <div class="panel-body">
          <div class="field"><label>店铺图标（emoji）</label><input id="sLogo" maxlength="4" value="${esc(d.logo)}"></div>
          <div class="field"><label>店铺名称</label><input id="sName" maxlength="32" value="${esc(d.name)}"></div>
          <div class="field"><label>店铺简介</label><textarea id="sIntro" rows="3" maxlength="120">${esc(d.intro)}</textarea></div>
          <div class="field"><label>联系电话</label><input id="sContact" maxlength="11" value="${esc(d.contact)}"></div>
          <button class="btn btn-primary" id="saveShop">保存修改</button>
          <div class="form-tip">店铺名会显示在商城的商品卡与详情页上，改名后首页缓存会立即刷新。</div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>入驻信息</h3></div>
        <div class="panel-body">
          <div class="rank-row"><span class="rank-title">店铺 ID</span><b>#${d.id}</b></div>
          <div class="rank-row"><span class="rank-title">经营状态</span><b style="color:var(--ok)">${esc(d.statusText)}</b></div>
          <div class="rank-row"><span class="rank-title">入驻时间</span><b>${dt(d.createdAt)}</b></div>
          <div class="rank-row"><span class="rank-title">审核时间</span><b>${dt(d.reviewedAt)}</b></div>
          <div style="margin-top:14px;display:flex;gap:8px">
            <a class="btn btn-plain btn-sm" href="/" target="_blank">看我的店铺在商城的样子 ↗</a>
          </div>
          <div class="form-tip" style="margin-top:12px">经营状态由平台管理，如需停业或变更主体请联系平台运营。</div>
        </div>
      </div>
    </div>`;

  $('#saveShop').onclick = async ev => {
    const btn = ev.currentTarget;
    btn.disabled = true; btn.textContent = '保存中…';
    try {
      shop = await req('/api/merchant/profile', {
        method: 'PATCH',
        body: {
          logo: $('#sLogo').value.trim(),
          name: $('#sName').value.trim(),
          intro: $('#sIntro').value.trim(),
          contact: $('#sContact').value.trim()
        }
      });
      $('#shopName').textContent = shop.name;
      $('#whoName').textContent = shop.name;
      $('#whoLogo').textContent = shop.logo;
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
