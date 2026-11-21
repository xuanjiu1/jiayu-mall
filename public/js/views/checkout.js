/* 结算页：地址 / 商品 / 优惠券 / 支付方式 / 金额明细 */
import { api } from '../api.js';
import { toast, money, modal, $, $$, esc, refreshCartBadge, requireLogin, dt } from '../ui.js';

export default async function CheckoutView(root, params, query) {
  if (!requireLogin('#/cart')) return;

  let payload;
  try { payload = JSON.parse(sessionStorage.getItem('jy_checkout') || 'null'); } catch { payload = null; }
  if (!payload || !payload.items?.length) {
    location.hash = '#/cart';
    return;
  }

  const items = payload.items;
  const reqItems = items.map(i => ({ productId: i.productId, skuId: i.skuId, spec: i.spec, qty: i.qty }));

  // 幂等：同一份结算单重复提交（双击 / 网络重试）只会生成一笔订单
  let clientToken = sessionStorage.getItem('jy_client_token');
  if (!clientToken) {
    clientToken = (crypto.randomUUID?.() || String(Date.now()) + Math.random().toString(16).slice(2));
    sessionStorage.setItem('jy_client_token', clientToken);
  }

  root.innerHTML = `<div class="page"><div class="skeleton" style="height:400px;border-radius:12px"></div></div>`;

  let addresses = await api.addresses();
  let addressId = addresses.find(a => a.is_default)?.id || addresses[0]?.id || null;
  let payMethod = 'wechat';
  let selectedCouponId = null;

  // 金额与可用券全部由服务端计算，避免前后端规则漂移
  let preview;
  try {
    preview = await api.orderPreview({ items: reqItems });
  } catch (err) {
    toast(err.message, 'err');
    location.hash = '#/cart';
    return;
  }

  root.innerHTML = `
  <div class="page page-enter">
    <div class="crumbs"><a href="#/">首页</a><span class="sp">/</span><a href="#/cart">购物车</a><span class="sp">/</span><span>确认订单</span></div>

    <div class="checkout-layout">
      <div>
        <div class="card" style="margin-bottom:14px">
          <div class="card-head"><h3>收货地址</h3><span class="right">共 ${addresses.length} 个地址</span></div>
          <div class="card-body" style="padding-top:16px">
            <div class="addr-grid" id="addrGrid"></div>
          </div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="card-head"><h3>商品清单</h3><span class="right">共 ${items.reduce((n, i) => n + i.qty, 0)} 件</span></div>
          <div class="card-body" id="goodsList"></div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="card-head"><h3>优惠券</h3><span class="right" id="couponTip"></span></div>
          <div class="card-body" style="padding:0 22px">
            <div class="coupon-row" id="couponRow">
              <span class="label">本单可用优惠券</span>
              <span class="value none" id="couponValue">暂无可用</span>
              <span class="coupon-pick">选择 ›</span>
            </div>
          </div>
        </div>

        <div class="card" style="margin-bottom:14px">
          <div class="card-head"><h3>支付方式</h3></div>
          <div class="card-body" style="padding-top:16px">
            <div class="pay-methods" id="payMethods">
              <div class="pay-method on" data-pay="wechat"><span class="pi">💚</span><div>微信支付<small>推荐使用 · 秒到账</small></div></div>
              <div class="pay-method" data-pay="alipay"><span class="pi">💙</span><div>支付宝<small>支持花呗分期</small></div></div>
              <div class="pay-method" data-pay="card"><span class="pi">💳</span><div>银行卡<small>储蓄卡 / 信用卡</small></div></div>
            </div>
            <div class="field" style="margin-top:18px;margin-bottom:0">
              <label>订单备注</label>
              <input id="remark" placeholder="选填，如：工作日送达 / 需要发票" maxlength="60">
            </div>
          </div>
        </div>
      </div>

      <aside class="summary">
        <div class="card">
          <div class="card-head"><h3>订单汇总</h3></div>
          <div class="card-body">
            <div class="sum-row"><span>商品金额</span><b id="sumGoods">—</b></div>
            <div class="sum-row"><span>平台满减</span><b id="sumPlatform" style="color:var(--primary)">—</b></div>
            <div class="sum-row"><span>优惠券</span><b id="sumCoupon" style="color:var(--primary)">—</b></div>
            <div class="sum-row"><span>运费</span><b id="sumFreight">—</b></div>
            <div class="sum-row total"><span>应付总额</span><b id="sumPay">—</b></div>
            <button class="btn btn-primary" id="submitOrder">提交订单</button>
            <div class="tip" style="line-height:1.7">满减与优惠券可叠加，单笔订单限用一张券<br>提交即表示同意《佳屿商城交易服务协议》</div>
          </div>
        </div>
      </aside>
    </div>
  </div>`;

  /* 金额与券状态渲染 */
  function paintSummary() {
    $('#sumGoods', root).textContent = money(preview.goods);
    $('#sumPlatform', root).textContent = preview.platformDiscount ? `-${money(preview.platformDiscount)}` : '—';
    $('#sumCoupon', root).textContent = preview.couponDiscount ? `-${money(preview.couponDiscount)}` : '—';
    $('#sumFreight', root).textContent = preview.freight ? money(preview.freight) : '免运费';
    $('#sumPay', root).textContent = money(preview.pay);

    const usable = preview.coupons.filter(c => c.usable);
    const valueEl = $('#couponValue', root);
    if (preview.couponDiscount > 0) {
      valueEl.className = 'value';
      valueEl.textContent = `已减 ${money(preview.couponDiscount)}`;
    } else {
      valueEl.className = 'value none';
      valueEl.textContent = usable.length ? `${usable.length} 张可用` : '暂无可用';
    }
    $('#couponTip', root).textContent = preview.coupons.length
      ? `券包 ${preview.coupons.length} 张 · 可用 ${usable.length} 张`
      : '暂无优惠券，去领券中心看看';
  }

  async function refreshPreview() {
    try {
      preview = await api.orderPreview({ items: reqItems, userCouponId: selectedCouponId });
      if (selectedCouponId && !preview.selectedCouponId) {
        selectedCouponId = null;              // 选中的券本单不可用，自动取消
        toast('所选优惠券本单不可用，已取消选择', 'err');
      }
      paintSummary();
    } catch (err) { toast(err.message, 'err'); }
  }

  /* 地址 */
  function paintAddress() {
    const grid = $('#addrGrid', root);
    grid.innerHTML = `
      ${addresses.map(a => `
        <div class="addr-card ${a.id === addressId ? 'on' : ''}" data-addr="${a.id}">
          <div class="addr-actions">
            <a href="javascript:;" data-edit="${a.id}">编辑</a>
            <a href="javascript:;" data-remove="${a.id}">删除</a>
          </div>
          <div class="n">${esc(a.name)} <span>${esc(a.phone)}</span>
            ${a.is_default ? '<span class="default-tag">默认</span>' : ''}</div>
          <div class="a">${esc(a.region)} ${esc(a.detail)}</div>
        </div>`).join('')}
      <div class="addr-card add" id="addAddr">＋ 新增收货地址</div>`;
  }
  paintAddress();

  /* 商品清单 */
  $('#goodsList', root).innerHTML = items.map(i => `
    <div class="od-item">
      <img src="${i.image}" alt="">
      <div class="info">
        <div class="t ellipsis">${esc(i.title)}</div>
        <div class="s">${esc(i.spec || '')}</div>
      </div>
      <div class="pr"><b>${money(i.price)}</b><span>× ${i.qty}</span></div>
    </div>`).join('');

  /* 地址交互 */
  $('#addrGrid', root).addEventListener('click', async e => {
    const card = e.target.closest('[data-addr]');
    const edit = e.target.closest('[data-edit]');
    const remove = e.target.closest('[data-remove]');

    if (e.target.closest('#addAddr')) return openAddressModal();
    if (edit) { e.stopPropagation(); return openAddressModal(addresses.find(a => a.id === Number(edit.dataset.edit))); }
    if (remove) {
      e.stopPropagation();
      const a = addresses.find(x => x.id === Number(remove.dataset.remove));
      return modal({
        title: '删除地址', width: 420,
        body: `<p style="color:var(--text-2)">确定删除「${esc(a.name)} · ${esc(a.region)}」这个收货地址吗？</p>`,
        footer: `<button class="btn btn-plain btn-sm" data-c>取消</button><button class="btn btn-primary btn-sm" data-ok>删除</button>`,
        onMount(el, close) {
          el.querySelector('[data-c]').onclick = close;
          el.querySelector('[data-ok]').onclick = async () => {
            await api.removeAddress(a.id); close(); toast('已删除', 'ok');
            addresses = await api.addresses();
            if (!addresses.find(x => x.id === addressId)) addressId = addresses[0]?.id || null;
            paintAddress();
          };
        }
      });
    }
    if (card) { addressId = Number(card.dataset.addr); paintAddress(); }
  });

  /* 新增 / 编辑地址 */
  function openAddressModal(addr = null) {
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
            const saved = addr ? await api.updateAddress(addr.id, body) : await api.addAddress(body);
            addresses = await api.addresses();
            addressId = addr ? addr.id : saved.id;
            paintAddress(); close(); toast('地址已保存', 'ok');
          } catch (err) { toast(err.message, 'err'); }
        };
      }
    });
  }

  /* 选券 */
  $('#couponRow', root).onclick = () => {
    if (!preview.coupons.length) {
      return modal({
        title: '优惠券', width: 420,
        body: `<div class="empty" style="padding:36px 0"><div class="ico">🎫</div><p>券包里还没有优惠券</p>
               <a class="btn btn-primary btn-sm" style="margin-top:16px" href="#/coupons">去领券中心</a></div>`,
        footer: `<button class="btn btn-plain btn-sm" data-c>关闭</button>`,
        onMount(el, close) { el.querySelector('[data-c]').onclick = close; }
      });
    }

    const rows = [
      `<div class="coupon-option ${selectedCouponId ? '' : 'on'}" data-pick="0">
         <div class="co-amt" style="font-size:14px;color:var(--text-2)">不使用</div>
         <div class="co-info"><div class="co-title">不使用优惠券</div>
           <div class="co-sub">保留券给下次使用</div></div>
         <div style="color:var(--primary);font-weight:700">${selectedCouponId ? '' : '✓'}</div>
       </div>`,
      ...preview.coupons.map(c => `
        <div class="coupon-option ${c.usable ? '' : 'disabled'} ${selectedCouponId === c.userCouponId ? 'on' : ''}"
             data-pick="${c.userCouponId}" data-usable="${c.usable ? 1 : 0}">
          <div class="co-amt">${c.type === 'discount' ? `${(c.value * 10).toFixed(1).replace('.0', '')}折` : `¥${c.value}`}</div>
          <div class="co-info">
            <div class="co-title">${esc(c.title)}</div>
            <div class="co-sub">${c.usable
              ? `本单可减 ¥${c.discount} · ${dt(c.endAt)} 前有效`
              : `${esc(c.reason)} · 满 ${c.minAmount} 可用`}</div>
          </div>
        </div>`)
    ];

    modal({
      title: `选择优惠券（${preview.coupons.filter(c => c.usable).length} 张可用）`, width: 500,
      body: `<div id="couponPicker">${rows.join('')}</div>`,
      footer: `<button class="btn btn-plain btn-sm" data-c>关闭</button>`,
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        el.addEventListener('click', async ev => {
          const opt = ev.target.closest('[data-pick]');
          if (!opt || opt.dataset.usable === '0') return;
          selectedCouponId = Number(opt.dataset.pick) || null;
          close();
          await refreshPreview();
        });
      }
    });
  };

  /* 支付方式 */
  $('#payMethods', root).addEventListener('click', e => {
    const m = e.target.closest('[data-pay]');
    if (!m) return;
    payMethod = m.dataset.pay;
    $$('.pay-method', root).forEach(x => x.classList.toggle('on', x === m));
  });

  /* 提交订单 */
  $('#submitOrder', root).onclick = async (e) => {
    const btn = e.currentTarget;
    if (!addressId) return toast('请先添加收货地址', 'err');
    btn.disabled = true; btn.textContent = '正在提交…';
    try {
      const res = await api.createOrder({
        items: reqItems,
        addressId,
        fromCart: payload.mode === 'cart',
        remark: $('#remark', root).value.trim(),
        clientToken,
        userCouponId: selectedCouponId
      });
      sessionStorage.removeItem('jy_checkout');
      sessionStorage.removeItem('jy_client_token');
      refreshCartBadge();
      showPayModal(res);
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false; btn.textContent = '提交订单';
    }
  };

  function showPayModal(res) {
    const payName = { wechat: '微信支付', alipay: '支付宝', card: '银行卡' }[payMethod];
    modal({
      title: '收银台', width: 460,
      body: `
        <div class="pay-success">
          <div class="ico">¥</div>
          <p style="color:var(--text-2);font-size:13px">订单 ${res.orderNo} 已创建，请在 30 分钟内完成支付</p>
          <div class="pay-amount">${money(res.payAmount)}</div>
          ${res.couponDiscount ? `<p style="color:var(--primary);font-size:12px">已用券「${esc(res.couponTitle || '')}」抵扣 ${money(res.couponDiscount)}</p>` : ''}
          <p style="margin-top:6px">支付方式：${payName}</p>
        </div>`,
      footer: `<button class="btn btn-plain btn-sm" data-later>稍后支付</button>
               <button class="btn btn-primary btn-sm" data-paynow>确认支付</button>`,
      onMount(el, close) {
        el.querySelector('[data-later]').onclick = () => { close(); location.hash = '#/orders'; };
        el.querySelector('[data-paynow]').onclick = async (ev) => {
          const b = ev.currentTarget; b.disabled = true; b.textContent = '支付中…';
          try {
            await api.orderAction(res.orderId, 'pay');
            close();
            modal({
              title: '支付成功', width: 440,
              body: `<div class="pay-success"><div class="ico">✓</div><h3>支付成功</h3>
                <p>商家将尽快为你发货，可在「我的订单」查看物流状态</p></div>`,
              footer: `<button class="btn btn-primary btn-sm" data-go>查看订单</button>`,
              onMount(m, c) { m.querySelector('[data-go]').onclick = () => { c(); location.hash = '#/orders'; }; }
            });
          } catch (err) {
            toast(err.message, 'err'); b.disabled = false; b.textContent = '确认支付';
          }
        };
      }
    });
  }

  paintSummary();
  /* 默认自动选中最优券，减少用户操作 */
  const best = preview.coupons.find(c => c.usable);
  if (best) {
    selectedCouponId = best.userCouponId;
    await refreshPreview();
  }
}
