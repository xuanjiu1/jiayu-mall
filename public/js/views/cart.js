/* 购物车 */
import { api } from '../api.js';
import { auth } from '../api.js';
import { toast, money, $, $$, esc, confirmDialog, refreshCartBadge, emptyState, bindQty } from '../ui.js';

export default async function CartView(root) {
  if (!auth.isLogin) {
    root.innerHTML = `<div class="page page-enter"><div class="card" style="max-width:520px;margin:60px auto">
      <div class="card-body" style="padding:44px 30px;text-align:center">
        <div style="font-size:46px">🔐</div>
        <h3 style="margin-top:12px">登录后查看购物车</h3>
        <p class="muted" style="margin:8px 0 20px">登录即可同步购物车、订单与收货地址</p>
        <a class="btn btn-primary" href="#/login?redirect=%23%2Fcart">立即登录</a>
      </div></div></div>`;
    return;
  }

  root.innerHTML = `<div class="page page-enter">
    <div class="crumbs"><a href="#/">首页</a><span class="sp">/</span><span>我的购物车</span></div>
    <div class="cart-layout">
      <div>
        <div class="card">
          <div class="card-head"><h3>我的购物车</h3><span class="right" id="cartCountTxt"></span></div>
          <div class="card-body" id="cartList"><div class="skeleton" style="height:110px;margin:16px 0;border-radius:8px"></div></div>
        </div>
        <div class="cart-bar" id="cartBar" hidden>
          <button class="check" id="checkAll">✓</button>
          <span>全选</span>
          <button class="link" id="delChecked">删除选中</button>
          <div class="right">
            <span class="total">已选 <b id="selCount">0</b> 件</span>
            <a class="btn btn-primary" id="goCheckout" href="javascript:;">去结算</a>
          </div>
        </div>
      </div>
      <aside class="summary">
        <div class="card">
          <div class="card-head"><h3>结算明细</h3></div>
          <div class="card-body" id="summary"></div>
        </div>
      </aside>
    </div>
  </div>`;

  const listEl = $('#cartList', root);
  let data = null;

  const calc = (items) => {
    const checked = items.filter(i => i.checked);
    const goods = checked.reduce((s, i) => s + i.price * i.qty, 0);
    const discount = goods >= 1299 ? 200 : goods >= 599 ? 80 : goods >= 299 ? 30 : 0;
    const freight = checked.length === 0 ? 0 : (goods >= 99 ? 0 : 8);
    const pay = Math.max(0, goods - discount) + freight;
    return { checked, goods, discount, freight, pay, count: items.reduce((s, i) => s + i.qty, 0) };
  };

  function paint() {
    const items = data.items;
    $('#cartCountTxt', root).textContent = `共 ${items.length} 件商品`;

    if (!items.length) {
      listEl.innerHTML = emptyState({
        icon: '🛒', text: '购物车还是空的，去挑点好东西吧',
        action: '<a class="btn btn-primary btn-sm" href="#/list">去逛逛</a>'
      });
      $('#cartBar', root).hidden = true;
      $('#summary', root).innerHTML = `<div class="sum-row"><span>商品金额</span><b>¥0</b></div>
        <div class="sum-row total"><span>应付</span><b>¥0</b></div>
        <button class="btn btn-primary" disabled>去结算</button>`;
      return;
    }

    $('#cartBar', root).hidden = false;
    listEl.innerHTML = `
      <div class="cart-head-row">
        <span></span><span>商品信息</span><span>单价</span><span>数量</span><span>小计</span><span>操作</span>
      </div>
      ${items.map(it => `
        <div class="cart-row ${it.invalid ? 'invalid' : ''}" data-id="${it.id}">
          <button class="check ${it.checked ? 'on' : ''}" data-check ${it.invalid ? 'disabled' : ''}>✓</button>
          <div class="cart-prod">
            <a href="#/product/${it.productId}"><img src="${it.image}" alt="${esc(it.title)}"></a>
            <div style="min-width:0">
              <a class="t clamp-2" href="#/product/${it.productId}">${esc(it.title)}</a>
              ${it.invalid ? `<span class="badge-invalid">${it.offline ? '已下架' : '已售罄'}</span>` : ''}
              ${it.spec ? `<div class="s">${esc(it.spec)}</div>` : ''}
              <div style="font-size:11.5px;color:var(--text-3);margin-top:6px">${esc(it.shop || '')}</div>
            </div>
          </div>
          <div class="cart-price">${money(it.price)}</div>
          <div class="qty" data-qty data-min="1" data-max="99" style="height:34px">
            <button data-step="-1" style="width:30px">−</button>
            <input class="cart-qty" type="number" value="${it.qty}" style="width:42px">
            <button data-step="1" style="width:30px">＋</button>
          </div>
          <div class="cart-sub">${money(it.price * it.qty)}</div>
          <div class="cart-ops">
            <button data-fav>移入收藏</button>
            <button class="cart-del" data-del>删除</button>
          </div>
        </div>`).join('')}`;

    const s = calc(items);
    const allChecked = items.every(i => i.checked);
    $('#checkAll', root).classList.toggle('on', allChecked);
    $('#selCount', root).textContent = s.checked.reduce((n, i) => n + i.qty, 0);

    const nextTier = s.goods < 299 ? 299 : s.goods < 599 ? 599 : s.goods < 1299 ? 1299 : 0;
    const hint = nextTier
      ? `再买 <b>${money(nextTier - s.goods)}</b> 可享 ${nextTier === 299 ? '减 30' : nextTier === 599 ? '减 80' : '减 200'}`
      : '已享最高满减优惠 🎉';

    $('#summary', root).innerHTML = `
      <div class="sum-row"><span>商品金额（${s.checked.length} 种）</span><b>${money(s.goods)}</b></div>
      <div class="sum-row"><span>活动优惠</span><b style="color:var(--primary)">-${money(s.discount)}</b></div>
      <div class="sum-row"><span>运费</span><b>${s.freight ? money(s.freight) : '免运费'}</b></div>
      <div class="discount-hint">${hint}</div>
      <div class="sum-row total"><span>应付总额</span><b>${money(s.pay)}</b></div>
      <button class="btn btn-primary" id="payBtn" ${s.checked.length ? '' : 'disabled'}>去结算（${s.checked.reduce((n, i) => n + i.qty, 0)}）</button>
      <div class="tip">支持 7 天无理由退换 · 满 99 免运费 · 优惠券结算时自动抵扣</div>`;

    $('#payBtn', root).onclick = () => goCheckout();
  }

  async function load() {
    data = await api.cart();
    paint();
    refreshCartBadge();
  }

  function goCheckout() {
    sessionStorage.removeItem('jy_client_token');
    const { checked } = calc(data.items);
    if (!checked.length) return toast('请先选择要结算的商品', 'err');
    sessionStorage.setItem('jy_checkout', JSON.stringify({
      mode: 'cart',
      items: checked.map(i => ({
        productId: i.productId, skuId: i.skuId, title: i.title, image: i.image,
        price: i.price, qty: i.qty, spec: i.spec
      }))
    }));
    location.hash = '#/checkout';
  }

  bindQty(root);

  listEl.addEventListener('click', async (e) => {
    const row = e.target.closest('.cart-row');
    if (!row) return;
    const id = Number(row.dataset.id);

    if (e.target.closest('[data-check]')) {
      const item = data.items.find(i => i.id === id);
      await api.updateCart(id, { checked: !item.checked });
      await load();
    }
    if (e.target.closest('[data-fav]')) {
      try {
        await api.moveCartToFavorite(id);
        await load();
        toast('已移入收藏', 'ok');
      } catch (err) { toast(err.message, 'err'); }
    }
    if (e.target.closest('[data-del]')) {
      confirmDialog({
        title: '删除商品', message: '确定要从购物车移除这件商品吗？', okText: '删除',
        onOk: async () => { await api.removeCart(id); await load(); toast('已删除', 'ok'); }
      });
    }
  });

  listEl.addEventListener('change', async (e) => {
    const input = e.target.closest('.cart-qty');
    if (!input) return;
    const row = input.closest('.cart-row');
    await api.updateCart(Number(row.dataset.id), { qty: Number(input.value) });
    await load();
  });

  $('#checkAll', root).onclick = async () => {
    const all = data.items.every(i => i.checked);
    await api.checkAllCart(!all);
    await load();
  };

  $('#delChecked', root).onclick = () => {
    const checked = data.items.filter(i => i.checked);
    if (!checked.length) return toast('请先选择商品', 'err');
    confirmDialog({
      title: '删除选中商品', message: `确定删除选中的 ${checked.length} 件商品吗？`, okText: '删除',
      onOk: async () => {
        for (const it of checked) await api.removeCart(it.id);
        await load(); toast('已删除', 'ok');
      }
    });
  };

  $('#goCheckout', root).onclick = (e) => { e.preventDefault(); goCheckout(); };

  await load();
}
