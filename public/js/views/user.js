/* 个人中心：概览 / 地址 / 收藏 / 资料 */
import { api, auth } from '../api.js';
import { toast, money, modal, productCard, requireLogin, $, $$, esc, emptyState, confirmDialog, refreshCartBadge, dt, compressImage } from '../ui.js';
import { couponCard } from './coupons.js';

const MENU = [
  { key: 'overview', label: '账户概览', icon: '🏠' },
  { key: 'orders', label: '我的订单', icon: '📋', href: '#/orders' },
  { key: 'fav', label: '我的收藏', icon: '❤' },
  { key: 'coupons', label: '我的优惠券', icon: '🎫' },
  { key: 'address', label: '收货地址', icon: '📍' },
  { key: 'profile', label: '账户资料', icon: '⚙' }
];

/* 内置头像：一组 emoji，够用又不占体积；想用自己的照片就在资料页上传 */
const AVATAR_PRESETS = ['🙂', '🐱', '🐶', '🐼', '🦊', '🐰', '🐻', '🐯', '🦁', '🐸', '🐷', '🌸'];

/** 头像是内置 emoji 还是上传的图片？两种都要能显示 */
const isImgAvatar = v => /^data:image\//.test(String(v || '')) || /^\/uploads\//.test(String(v || ''));

function avatarBox(v, cls = 'big-avatar') {
  return isImgAvatar(v)
    ? `<div class="${cls} has-img"><img src="${esc(v)}" alt="头像"></div>`
    : `<div class="${cls}">${esc(v || '🙂')}</div>`;
}

/** 注册日期：接口给的是 ISO 字符串，只取年月日 */
const regDate = iso => (iso ? dt(iso).slice(0, 10) : '—');

export default async function UserView(root, params, query) {
  /*
   * 个人中心是一个「父页面 + 若干子页面」的结构：
   *   #/user            概览（头像卡 + 功能网格 + 概览）
   *   #/user/fav        我的收藏
   *   #/user/coupons    我的优惠券
   *   #/user/address    收货地址
   *   #/user/profile    账户资料
   * 每个功能都是独立地址，手机上点进去就是新页面：可刷新、可分享、有返回。
   * 之前全挤在 #/user?tab=xxx，URL 不变、顶栏标题不变，看起来就像「没跳转」。
   */
  if (!requireLogin()) return;

  const sub = params?.sub || '';
  // 兼容老链接 #/user?tab=fav（页头「收藏夹」曾经用这种写法）
  const legacy = query.get('tab');
  const raw = sub || (legacy && legacy !== 'overview' ? legacy : '');
  // 未知的 sub（手工改地址栏）一律回落到概览，而不是把内容区晾成骨架
  const tab = ['fav', 'coupons', 'address', 'profile'].includes(raw) ? raw : 'overview';

  const user = await api.me();
  auth.user = user;

  root.innerHTML = `
  <div class="page page-enter">
    <div class="crumbs"><a href="#/">首页</a><span class="sp">/</span><span>个人中心</span></div>
    <div class="user-layout ${tab === 'overview' ? '' : 'sub-only'}">
      <aside class="user-aside">
        <div class="user-profile">
          ${avatarBox(user.avatar)}
          <div class="name">${esc(user.nickname)}</div>
          <div class="phone">${esc(user.phone.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2'))}</div>
          <div class="since">${regDate(user.created_at)} 注册</div>
        </div>
        <nav class="user-menu">
          ${MENU.map(m => {
            const href = m.href || (m.key === 'overview' ? '#/user' : `#/user/${m.key}`);
            return `<a href="${href}" class="${tab === m.key ? 'on' : ''}"><span>${m.icon}</span>${m.label}</a>`;
          }).join('')}
          <button id="logoutBtn"><span>⏻</span>退出登录</button>
        </nav>
      </aside>
      <div id="userMain"><div class="skeleton" style="height:260px;border-radius:12px"></div></div>
    </div>
  </div>`;

  const main = $('#userMain', root);

  $('#logoutBtn', root).onclick = () => {
    confirmDialog({
      title: '退出登录', message: '确定要退出当前账号吗？', okText: '退出',
      onOk: () => {
        auth.clear(); refreshCartBadge();
        toast('已退出登录', 'ok');
        location.hash = '#/';
      }
    });
  };

  /*
   * 概览以外的功能都有自己的地址（#/user/fav 等），进入时整页重建，
   * 不需要再手动把内容区滚上来 —— 之前那套 revealMain 就是为「同页切换」打的补丁。
   */
  const renderTabView = { address: renderAddress, fav: renderFav, coupons: renderCoupons, profile: renderProfile }[tab];
  // 未知的 tab 参数（手工改地址栏、旧链接）回落到概览，别把骨架屏晾在那里
  if (!renderTabView) return renderOverview();

  await renderTabView();

  /* ------------------------------- 账户概览 ------------------------------- */
  async function renderOverview() {
    main.innerHTML = `<div class="skeleton" style="height:200px;border-radius:12px"></div>`;
    const [rawOrders, rawFavs] = await Promise.all([api.orders('all'), api.favorites()]);
    /*
     * 接口约定返回数组，但历史上出过「返回 {list,total} 对象」的情况，
     * 直接 .filter 会抛 orders.filter is not a function 把整页打挂。
     * 这里统一收口成数组。
     */
    const orders = Array.isArray(rawOrders) ? rawOrders : (rawOrders?.list || []);
    const favs = Array.isArray(rawFavs) ? rawFavs : (rawFavs?.list || []);
    const spent = orders.filter(o => o.status !== 'cancelled').reduce((s, o) => s + o.pay_amount, 0);
    const pending = orders.filter(o => o.status === 'pending').length;
    const recent = orders.slice(0, 3);

    main.innerHTML = `
      <div class="user-meta">
        <span>账号 ${esc(user.phone)}</span>
        <span>注册于 ${regDate(user.created_at)}</span>
        <span>UID ${esc(String(user.id || '—'))}</span>
      </div>

      <div class="stat-grid" style="margin-bottom:14px">
        <div class="stat-box"><b>${orders.length}</b><span>累计订单</span></div>
        <div class="stat-box"><b>${pending}</b><span>待付款订单</span></div>
        <div class="stat-box"><b>${favs.length}</b><span>收藏商品</span></div>
      </div>
      <div class="card" style="margin-bottom:14px">
        <div class="card-head"><h3>消费概览</h3><span class="right">仅统计未取消订单</span></div>
        <div class="card-body" style="display:flex;gap:40px;padding:20px 22px 24px;flex-wrap:wrap">
          <div><div class="muted" style="font-size:12.5px">累计消费</div>
            <div style="font-size:28px;font-weight:800;color:var(--primary)">${money(spent)}</div></div>
          <div><div class="muted" style="font-size:12.5px">已完成订单</div>
            <div style="font-size:28px;font-weight:800">${orders.filter(o => o.status === 'done').length}</div></div>
          <div><div class="muted" style="font-size:12.5px">收货中</div>
            <div style="font-size:28px;font-weight:800">${orders.filter(o => o.status === 'shipped').length}</div></div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>最近订单</h3><a class="right" style="color:var(--primary)" href="#/orders">查看全部 ›</a></div>
        <div class="card-body">
          ${recent.length ? recent.map(o => `
            <div class="order-prod" style="align-items:center">
              <img src="${o.items[0]?.image || ''}" alt="">
              <div>
                <div class="t">${esc(o.items[0]?.title || '')}${o.items.length > 1 ? ` 等 ${o.items.length} 件` : ''}</div>
                <div class="spec">${dt(o.created_at, true)} · ${o.statusText}</div>
              </div>
              <div class="p" style="font-weight:700;color:var(--primary)">${money(o.pay_amount)}</div>
            </div>`).join('')
            : `<div class="empty" style="padding:36px 0"><p>还没有订单，去挑点好东西吧</p>
               <a class="btn btn-primary btn-sm" href="#/list" style="margin-top:14px">去逛逛</a></div>`}
        </div>
      </div>`;
  }

  /* ------------------------------- 收货地址 ------------------------------- */
  async function renderAddress() {
    main.innerHTML = `<div class="skeleton" style="height:200px;border-radius:12px"></div>`;
    let list = await api.addresses();

    function paint() {
      main.innerHTML = `
        <div class="card">
          <div class="card-head"><h3>收货地址</h3>
            <button class="btn btn-primary btn-sm" id="newAddr" style="margin-left:auto">+ 新增地址</button></div>
          <div class="card-body" style="padding-top:16px">
            <div class="addr-grid" id="addrGrid"></div>
          </div>
        </div>`;
      const grid = $('#addrGrid', main);
      grid.innerHTML = list.length ? list.map(a => `
        <div class="addr-card">
          <div class="addr-actions">
            <a href="javascript:;" data-edit="${a.id}">编辑</a>
            <a href="javascript:;" data-del="${a.id}">删除</a>
          </div>
          <div class="n">${esc(a.name)} <span>${esc(a.phone)}</span>
            ${a.is_default ? '<span class="default-tag">默认</span>' : ''}</div>
          <div class="a">${esc(a.region)} ${esc(a.detail)}</div>
        </div>`).join('') : `<div class="muted" style="padding:20px 0">还没有收货地址</div>`;

      $('#newAddr', main).onclick = () => openForm();

      grid.addEventListener('click', async e => {
        const edit = e.target.closest('[data-edit]');
        const del = e.target.closest('[data-del]');
        if (edit) openForm(list.find(a => a.id === Number(edit.dataset.edit)));
        if (del) {
          const a = list.find(x => x.id === Number(del.dataset.del));
          confirmDialog({
            title: '删除地址', message: `确定删除「${a.name} · ${a.region}」吗？`, okText: '删除',
            onOk: async () => { await api.removeAddress(a.id); list = await api.addresses(); paint(); toast('已删除', 'ok'); }
          });
        }
      });
    }

    function openForm(addr = null) {
      modal({
        title: addr ? '编辑收货地址' : '新增收货地址', width: 520,
        body: `
          <div class="field-row">
            <div class="field"><label>收货人</label><input id="aName" value="${addr ? esc(addr.name) : ''}" placeholder="请输入姓名"></div>
            <div class="field"><label>手机号</label><input id="aPhone" value="${addr ? esc(addr.phone) : ''}" placeholder="11 位手机号" maxlength="11"></div>
          </div>
          <div class="field"><label>所在地区</label><input id="aRegion" value="${addr ? esc(addr.region) : ''}" placeholder="如：浙江省 杭州市 西湖区"></div>
          <div class="field"><label>详细地址</label><input id="aDetail" value="${addr ? esc(addr.detail) : ''}" placeholder="街道、门牌号、楼层等"></div>
          <label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-2)">
            <input type="checkbox" id="aDefault" ${addr?.is_default ? 'checked' : ''}> 设为默认收货地址
          </label>`,
        footer: `<button class="btn btn-plain btn-sm" data-c>取消</button><button class="btn btn-primary btn-sm" data-ok>保存</button>`,
        onMount(el, close) {
          el.querySelector('[data-c]').onclick = close;
          el.querySelector('[data-ok]').onclick = async () => {
            const body = {
              name: el.querySelector('#aName').value.trim(),
              phone: el.querySelector('#aPhone').value.trim(),
              region: el.querySelector('#aRegion').value.trim(),
              detail: el.querySelector('#aDetail').value.trim(),
              isDefault: el.querySelector('#aDefault').checked
            };
            if (!body.name || !/^1[3-9]\d{9}$/.test(body.phone) || !body.region || !body.detail) {
              return toast('请填写完整的收货信息', 'err');
            }
            try {
              if (addr) await api.updateAddress(addr.id, body); else await api.addAddress(body);
              list = await api.addresses(); paint(); close(); toast('地址已保存', 'ok');
            } catch (err) { toast(err.message, 'err'); }
          };
        }
      });
    }

    paint();
  }

  /* -------------------------------- 我的收藏 ------------------------------- */
  async function renderFav() {
    main.innerHTML = `<div class="skeleton" style="height:220px;border-radius:12px"></div>`;
    const favs = await api.favorites();
    main.innerHTML = `
      <div class="card">
        <div class="card-head"><h3>我的收藏</h3><span class="right">共 ${favs.length} 件</span></div>
        <div class="card-body" style="padding:16px 22px 22px">
          ${favs.length
            ? `<div class="product-grid cols-4">${favs.map((p, i) => productCard(p, { index: i })).join('')}</div>`
            : emptyState({ icon: '♡', text: '还没有收藏的商品', action: '<a class="btn btn-primary btn-sm" href="#/list">去逛逛</a>' })}
        </div>
      </div>`;
  }

  /* ------------------------------ 我的优惠券 ------------------------------ */
  async function renderCoupons() {
    main.innerHTML = `<div class="skeleton" style="height:220px;border-radius:12px"></div>`;
    let status = 'unused';

    async function paint() {
      const data = await api.myCoupons(status);
      const counts = data.counts || { unused: 0, used: 0, expired: 0 };
      main.innerHTML = `
        <div class="card">
          <div class="card-head"><h3>我的优惠券</h3>
            <a class="right" style="color:var(--primary)" href="#/coupons">去领券中心 ›</a></div>
          <div class="card-body" style="padding:16px 22px 24px">
            <div class="order-tabs" style="box-shadow:none;padding:0 0 14px;background:transparent" id="cpTabs">
              ${[['unused', `未使用 ${counts.unused}`], ['used', `已使用 ${counts.used}`], ['expired', `已过期 ${counts.expired}`]]
                .map(([k, l]) => `<button data-cs="${k}" class="${status === k ? 'on' : ''}">${l}</button>`).join('')}
            </div>
            ${data.list.length
              ? `<div class="coupon-grid">${data.list.map(c => couponCard(c, { mode: 'mine' })).join('')}</div>`
              : emptyState({ icon: '🎫', text: status === 'unused' ? '还没有可用的优惠券' : '这里空空如也',
                  action: status === 'unused' ? '<a class="btn btn-primary btn-sm" href="#/coupons">去领券</a>' : '' })}
          </div>
        </div>`;

      $('#cpTabs', main).addEventListener('click', e => {
        const b = e.target.closest('[data-cs]');
        if (!b) return;
        status = b.dataset.cs;
        paint();
      });
      $$('[data-use]', main).forEach(b => b.onclick = () => { location.hash = '#/list'; });
    }
    await paint();
  }

  /* -------------------------------- 账户资料 ------------------------------- */
  async function renderProfile() {
    let picked = user.avatar || '🙂';       // 当前选中的头像：emoji 或图片地址

    main.innerHTML = `
      <div class="card" style="max-width:680px">
        <div class="card-head"><h3>账户资料</h3></div>
        <div class="card-body" style="padding:20px 22px 24px">

          <div class="avatar-edit">
            <div class="ae-preview" id="avPreview">${avatarBox(picked, 'ae-img')}</div>
            <div class="ae-side">
              <button type="button" class="btn btn-plain btn-sm" id="avUpload">上传照片</button>
              <span class="ae-tip">JPG / PNG / WebP，自动压到 240×240</span>
            </div>
            <input type="file" id="avFile" accept="image/jpeg,image/png,image/webp" hidden>
          </div>

          <div class="field">
            <label>或选一个内置头像</label>
            <div class="avatar-presets" id="avPresets">
              ${AVATAR_PRESETS.map(p => `<button type="button" data-av="${p}" class="${picked === p ? 'on' : ''}">${p}</button>`).join('')}
            </div>
          </div>

          <div class="field"><label>昵称</label><input id="nickname" value="${esc(user.nickname)}" maxlength="16"></div>

          <div class="field-row">
            <div class="field"><label>手机号</label>
              <input value="${esc(user.phone)}" disabled style="background:#f7f8fa;color:var(--text-3)"></div>
            <div class="field"><label>注册时间</label>
              <input value="${esc(dt(user.created_at))}" disabled style="background:#f7f8fa;color:var(--text-3)"></div>
          </div>

          <button class="btn btn-primary btn-sm" id="saveProfile">保存修改</button>
        </div>
      </div>`;

    const preview = $('#avPreview', main);
    const paintPreview = () => { preview.innerHTML = avatarBox(picked, 'ae-img'); };

    /* 内置头像：点一下即预览，真正生效要等「保存修改」 */
    $('#avPresets', main).addEventListener('click', e => {
      const b = e.target.closest('[data-av]');
      if (!b) return;
      picked = b.dataset.av;
      $$('#avPresets button', main).forEach(x => x.classList.toggle('on', x === b));
      paintPreview();
    });

    $('#avUpload', main).onclick = () => $('#avFile', main).click();

    $('#avFile', main).onchange = async e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';                 // 允许连续选同一个文件
      if (!f) return;

      try {
        // 头像最大只显示 96px，压到 240×240 足够清晰，体积也就几十 KB
        const dataUrl = await compressImage(f, { maxSize: 240, quality: 0.86 });
        const r = await api.uploadAvatar(dataUrl);
        picked = r.url;
        paintPreview();
        $$('#avPresets button', main).forEach(x => x.classList.remove('on'));
        toast('头像已上传，点「保存修改」后生效', 'ok');
      } catch (err) { toast(err.message, 'err'); }
    };

    $('#saveProfile', main).onclick = async () => {
      const btn = $('#saveProfile', main);
      btn.disabled = true;
      btn.textContent = '保存中…';
      try {
        const updated = await api.updateMe({
          nickname: $('#nickname', main).value.trim(),
          avatar: picked
        });
        auth.user = { ...auth.user, ...updated };
        toast('资料已更新', 'ok');
        // 头部头像/昵称在页面骨架里，重载一次最省事，也不会残留旧值
        setTimeout(() => location.reload(), 450);
      } catch (err) {
        toast(err.message, 'err');
        btn.disabled = false;
        btn.textContent = '保存修改';
      }
    };
  }
}
