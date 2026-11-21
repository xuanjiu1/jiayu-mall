/* 我的订单：状态筛选 / 支付倒计时 / 评价 / 状态流转 */
import { api } from '../api.js';
import { toast, money, modal, requireLogin, $, $$, esc, emptyState, confirmDialog, refreshCartBadge, dt, compressImage } from '../ui.js';

const TABS = [
  { key: 'all', label: '全部订单' },
  { key: 'pending', label: '待付款' },
  { key: 'paid', label: '待发货' },
  { key: 'shipped', label: '待收货' },
  { key: 'done', label: '已完成' }
];

export default async function OrdersView(root, params, query) {
  if (!requireLogin('#/orders')) return;
  let status = query.get('status') || 'all';
  let orders = [];
  let timer = null;

  root.innerHTML = `<div class="page page-enter">
    <div class="crumbs"><a href="#/">首页</a><span class="sp">/</span><span>我的订单</span></div>
    <div class="order-tabs" id="orderTabs">
      ${TABS.map(t => `<button data-status="${t.key}" class="${t.key === status ? 'on' : ''}">${t.label}</button>`).join('')}
    </div>
    <div id="orderList"><div class="skeleton" style="height:180px;border-radius:12px"></div></div>
  </div>`;

  const listEl = $('#orderList', root);

  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  function startTimer() {
    stopTimer();
    const nodes = $$('[data-expire]', root);
    if (!nodes.length) return;
    const tick = () => {
      nodes.forEach(el => {
        const left = new Date(el.dataset.expire).getTime() - Date.now();
        if (left <= 0) {
          el.textContent = '已超时';
          stopTimer();
          load();
          return;
        }
        const m = Math.floor(left / 60000);
        const s = Math.floor((left % 60000) / 1000);
        el.textContent = `剩 ${m}:${String(s).padStart(2, '0')} 自动关闭`;
      });
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  async function load() {
    stopTimer();
    listEl.innerHTML = `<div class="skeleton" style="height:180px;border-radius:12px;margin-bottom:14px"></div>`;
    orders = await api.orders(status);

    if (!orders.length) {
      listEl.innerHTML = `<div class="card">${emptyState({
        icon: '🧾', text: '暂无相关订单',
        action: '<a class="btn btn-primary btn-sm" href="#/list">去逛逛</a>'
      })}</div>`;
      return;
    }

    listEl.innerHTML = orders.map(o => `
      <div class="order-card" data-order="${o.id}">
        <div class="order-head">
          <span>下单时间 ${dt(o.created_at, true)}</span>
          <span class="no">订单号 ${o.order_no}</span>
          ${o.status === 'pending' && o.expire_at ? `<span class="expire-tip" data-expire="${o.expire_at}"></span>` : ''}
          <span class="st ${o.status}">${o.statusText}</span>
        </div>
        <div class="order-body">
          ${o.items.map(it => `
            <div class="order-prod">
              <a href="#/product/${it.product_id}"><img src="${it.image}" alt=""></a>
              <div>
                <a class="t" href="#/product/${it.product_id}">${esc(it.title)}</a>
                ${it.spec ? `<div class="spec">${esc(it.spec)}</div>` : ''}
                ${o.status === 'done' ? `<button class="review-link" data-review="${it.product_id}" data-order="${o.id}">
                  ${it.reviewed ? '已评价' : '★ 评价商品'}</button>` : ''}
              </div>
              <div class="p">${money(it.price)} × ${it.qty}</div>
            </div>`).join('')}
        </div>
        <div class="order-foot">
          <span>收货人：${esc(o.address.name)} ${esc(o.address.phone)}</span>
          <span class="amount">实付 <b>${money(o.pay_amount)}</b></span>
          ${o.status === 'pending' ? `
            <button class="btn btn-plain btn-sm" data-act="cancel" data-id="${o.id}">取消订单</button>
            <button class="btn btn-primary btn-sm" data-act="pay" data-id="${o.id}">去支付</button>` : ''}
          ${o.status === 'paid' ? '<span class="foot-hint">商家备货中，预计 48 小时内发出</span>' : ''}
          ${o.status === 'shipped' ? `<button class="btn btn-primary btn-sm" data-act="confirm" data-id="${o.id}">确认收货</button>` : ''}
          ${o.status === 'done' ? `<a class="btn btn-plain btn-sm" href="#/product/${o.items[0]?.product_id || 1}">再次购买</a>` : ''}
          ${['paid', 'shipped', 'done'].includes(o.status) && o.refundableAmount > 0.01 ? `<button class="btn btn-plain btn-sm" data-act="refund" data-id="${o.id}">申请退款</button>` : ''}
          ${o.status === 'refunding' ? `<span class="foot-hint">退款审核中，商家会尽快处理</span>
            <button class="btn btn-plain btn-sm" data-act="cancelRefund" data-refund="${o.refund?.id}">撤销申请</button>` : ''}
          ${['shipped', 'done'].includes(o.status) && o.tracking_no ? `<button class="btn btn-plain btn-sm" data-act="logistics" data-id="${o.id}">查看物流</button>` : ''}
          ${o.refunded_amount > 0 && o.status !== 'refunded' ? `<span class="foot-hint">已退款 ${money(o.refunded_amount)}</span>` : ''}
          ${o.status === 'refunded' ? `<span class="foot-hint">已退款 ${o.refund ? money(o.refund.amount) : ''} · ${o.refunded_at ? dt(o.refunded_at, true) : ''}</span>` : ''}
          ${o.status === 'cancelled' ? `<span class="foot-hint">${esc(o.cancel_reason || '订单已取消')}</span>` : ''}
        </div>
      </div>`).join('');

    startTimer();
  }

  /* 发表评价 */
  function openReview(orderId, productId) {
    const order = orders.find(o => o.id === orderId);
    const item = order?.items.find(i => i.product_id === productId);
    if (!item) return;
    if (item.reviewed) return toast('这件商品已经评价过啦');

    let rating = 5;
    modal({
      title: '发表评价', width: 480,
      body: `
        <div style="display:flex;gap:10px;align-items:center;background:#fafbfc;border-radius:10px;padding:10px 12px;margin-bottom:16px">
          <img src="${item.image}" style="width:44px;height:44px;border-radius:8px" alt="">
          <div style="font-size:13px;min-width:0;flex:1">
            <div class="ellipsis">${esc(item.title)}</div>
            <div style="color:var(--text-3);font-size:12px">${esc(item.spec || '')}</div>
          </div>
        </div>
        <div class="field"><label>总体评分</label>
          <div class="rate-picker" id="ratePicker">
            ${[1, 2, 3, 4, 5].map(n => `<button type="button" data-rate="${n}" class="on">★</button>`).join('')}
            <span class="rate-text" id="rateText">非常满意</span>
          </div>
        </div>
        <div class="field"><label>评价内容</label>
          <textarea id="reviewText" rows="4" maxlength="300" placeholder="说说商品的使用感受，至少 5 个字"></textarea>
          <div class="form-tip" style="text-align:right"><span id="textCount">0</span>/300</div>
        </div>
        <div class="field"><label>上传图片（选填，最多 3 张）</label>
          <div class="review-upload" id="upl">
            <button type="button" class="upl-add" id="uplAdd" title="添加图片">＋</button>
          </div>
          <input type="file" id="uplInput" accept="image/jpeg,image/png,image/webp" multiple hidden>
          <div class="form-tip">自动压缩到最长边 1200px，支持 JPG / PNG / WebP</div>
        </div>`,
      footer: `<button class="btn btn-plain btn-sm" data-c>再想想</button>
               <button class="btn btn-primary btn-sm" data-ok>发布评价</button>`,
      onMount(el, close) {
        const texts = { 1: '很不满意', 2: '不太满意', 3: '一般', 4: '比较满意', 5: '非常满意' };
        el.querySelector('#ratePicker').addEventListener('click', e => {
          const b = e.target.closest('[data-rate]');
          if (!b) return;
          rating = Number(b.dataset.rate);
          el.querySelectorAll('[data-rate]').forEach(x => x.classList.toggle('on', Number(x.dataset.rate) <= rating));
          el.querySelector('#rateText').textContent = texts[rating];
        });
        const ta = el.querySelector('#reviewText');
        ta.addEventListener('input', () => { el.querySelector('#textCount').textContent = ta.value.length; });

        /* 晒图：选图 → 客户端压缩 → 预览 → 提交时带 data URL */
        const images = [];
        const upl = el.querySelector('#upl');
        const input = el.querySelector('#uplInput');

        const renderThumbs = () => {
          upl.querySelectorAll('.upl-item').forEach(n => n.remove());
          images.forEach((src, i) => {
            const d = document.createElement('div');
            d.className = 'upl-item';
            d.innerHTML = `<img src="${src}" alt=""><button type="button" data-del="${i}" aria-label="删除">×</button>`;
            upl.insertBefore(d, el.querySelector('#uplAdd'));
          });
          el.querySelector('#uplAdd').style.display = images.length >= 3 ? 'none' : '';
        };

        el.querySelector('#uplAdd').onclick = () => input.click();

        input.onchange = async () => {
          const files = [...input.files].slice(0, 3 - images.length);
          if (input.files.length + images.length > 3) toast('最多上传 3 张', 'err');
          for (const f of files) {
            try {
              images.push(await compressImage(f));
            } catch (err) {
              toast(err.message, 'err');
            }
          }
          input.value = '';
          renderThumbs();
        };

        upl.addEventListener('click', e => {
          const del = e.target.closest('[data-del]');
          if (!del) return;
          images.splice(Number(del.dataset.del), 1);
          renderThumbs();
        });
        el.querySelector('[data-c]').onclick = close;
        el.querySelector('[data-ok]').onclick = async (ev) => {
          const btn = ev.currentTarget;
          if (ta.value.trim().length < 5) return toast('评价内容至少 5 个字', 'err');
          btn.disabled = true; btn.textContent = '提交中…';
          try {
            await api.addReview({ orderId, productId, rating, content: ta.value.trim(), images });
            close(); toast('评价成功，感谢你的反馈', 'ok'); load();
          } catch (err) {
            toast(err.message, 'err');
            btn.disabled = false; btn.textContent = '发布评价';
          }
        };
      }
    });
  }

  /* 申请退款（支持按商品部分退款） */
  let refundOptions = null;
  async function openRefund(order) {
    if (!refundOptions) {
      try { refundOptions = await api.refundOptions(); }
      catch (err) { return toast(err.message, 'err'); }
    }

    const items = (order.items || []).filter(i => (i.remain_qty ?? i.qty) > 0);
    if (!items.length) return toast('该订单商品已全部退款', 'err');

    const picked = new Map(items.map(i => [i.id, i.remain_qty ?? i.qty]));
    let type = order.status === 'paid' ? 'refund_only' : 'return_refund';
    let approved = null;

    const payload = () => [...picked.entries()].map(([orderItemId, qty]) => ({ orderItemId, qty }));

    modal({
      title: '申请退款', width: 560,
      body: `
        <div class="refund-items" id="rfItems">
          ${items.map(i => {
            const remain = i.remain_qty ?? i.qty;
            return `
            <div class="refund-item on" data-item="${i.id}" data-max="${remain}">
              <button class="check on" data-toggle>✓</button>
              <img src="${i.image}" alt="">
              <div class="ri-info">
                <div class="ri-title">${esc(i.title)}</div>
                <div class="ri-sub">${esc(i.spec || '')}</div>
                <div class="ri-sub">可退 ${remain} 件 / 共 ${i.qty} 件</div>
              </div>
              <div class="ri-qty">
                <div class="qty" data-qty data-min="1" data-max="${remain}" style="height:32px">
                  <button data-step="-1" style="width:28px">−</button>
                  <input class="ri-input" type="number" value="${remain}" min="1" max="${remain}" style="width:40px">
                  <button data-step="1" style="width:28px">＋</button>
                </div>
              </div>
            </div>`;
          }).join('')}
        </div>

        <div class="field" style="margin-top:14px"><label>售后类型</label>
          <div class="spec-options" id="refundType">
            ${refundOptions.types.map(t => `<button type="button" data-type="${t.key}" class="${t.key === type ? 'on' : ''}">${t.label}</button>`).join('')}
          </div>
        </div>
        <div class="field"><label>退款原因</label>
          <select id="refundReason">${refundOptions.reasons.map(r => `<option>${r}</option>`).join('')}</select>
        </div>
        <div class="field"><label>问题描述</label>
          <textarea id="refundDesc" rows="2" maxlength="300" placeholder="补充说明有助于商家更快处理（选填）"></textarea>
        </div>

        <div class="refund-amount">预计退款 <b id="rfAmount">—</b><span id="rfTip">按商品实付比例计算</span></div>
        <div class="refund-note">· 优惠按商品金额比例分摊，退完全部商品时一并退还运费<br>· 退款成功后库存释放；全部退款会返还优惠券</div>`,
      footer: `<button class="btn btn-plain btn-sm" data-c>取消</button>
               <button class="btn btn-primary btn-sm" data-ok>提交申请</button>`,
      onMount(el, close) {
        const refresh = async () => {
          if (!picked.size) {
            el.querySelector('#rfAmount').textContent = '¥0';
            el.querySelector('#rfTip').textContent = '请至少选择一件商品';
            return;
          }
          try {
            const p = await api.refundPreview({ orderId: order.id, items: payload() });
            approved = p;
            el.querySelector('#rfAmount').textContent = money(p.amount);
            el.querySelector('#rfTip').textContent = p.fully ? '含运费，全额退款' : '按商品实付比例计算';
          } catch (err) {
            el.querySelector('#rfTip').textContent = err.message;
          }
        };

        el.querySelector('#rfItems').addEventListener('click', async e => {
          const row = e.target.closest('.refund-item');
          if (!row) return;
          const id = Number(row.dataset.item);

          if (e.target.closest('[data-toggle]')) {
            const btn = row.querySelector('[data-toggle]');
            const on = !btn.classList.contains('on');
            btn.classList.toggle('on', on);
            row.classList.toggle('on', on);
            if (on) picked.set(id, Number(row.dataset.max));
            else picked.delete(id);
            return refresh();
          }
          if (e.target.closest('[data-step]')) {
            const input = row.querySelector('.ri-input');
            const max = Number(row.dataset.max);
            const step = Number(e.target.closest('[data-step]').dataset.step);
            const next = Math.max(1, Math.min(max, Number(input.value || 1) + step));
            input.value = next;
            if (row.querySelector('[data-toggle]').classList.contains('on')) picked.set(id, next);
            return refresh();
          }
        });

        el.querySelector('#rfItems').addEventListener('change', e => {
          const input = e.target.closest('.ri-input');
          if (!input) return;
          const row = input.closest('.refund-item');
          const max = Number(row.dataset.max);
          input.value = Math.max(1, Math.min(max, Number(input.value) || 1));
          if (row.querySelector('[data-toggle]').classList.contains('on')) picked.set(Number(row.dataset.item), Number(input.value));
          refresh();
        });

        el.querySelector('#refundType').addEventListener('click', e => {
          const b = e.target.closest('[data-type]');
          if (!b) return;
          type = b.dataset.type;
          el.querySelectorAll('#refundType button').forEach(x => x.classList.toggle('on', x === b));
        });

        el.querySelector('[data-c]').onclick = close;
        el.querySelector('[data-ok]').onclick = async (ev) => {
          if (!picked.size) return toast('请选择要退款的商品', 'err');
          const btn = ev.currentTarget;
          btn.disabled = true; btn.textContent = '提交中…';
          try {
            await api.createRefund({
              orderId: order.id,
              type,
              reason: el.querySelector('#refundReason').value,
              description: el.querySelector('#refundDesc').value.trim(),
              items: payload()
            });
            close();
            toast(approved?.fully ? '退款申请已提交（整单）' : '部分退款申请已提交', 'ok');
            load();
          } catch (err) {
            toast(err.message, 'err');
            btn.disabled = false; btn.textContent = '提交申请';
          }
        };

        refresh();
      }
    });
  }

  /* 支付 */
  function openPay(order) {
    modal({
      title: '收银台', width: 440,
      body: `<div class="pay-success"><div class="ico">¥</div><p>请确认支付金额</p>
        <div class="pay-amount">${money(order.pay_amount)}</div>
        <p style="color:var(--text-3);font-size:12px">订单 ${order.order_no}</p></div>`,
      footer: `<button class="btn btn-plain btn-sm" data-c>取消</button>
               <button class="btn btn-primary btn-sm" data-ok>确认支付</button>`,
      onMount(el, close) {
        el.querySelector('[data-c]').onclick = close;
        el.querySelector('[data-ok]').onclick = async (ev) => {
          ev.currentTarget.disabled = true;
          try {
            await api.orderAction(order.id, 'pay');
            close(); toast('支付成功', 'ok'); load(); refreshCartBadge();
          } catch (err) { toast(err.message, 'err'); }
        };
      }
    });
  }

  $('#orderTabs', root).addEventListener('click', e => {
    const btn = e.target.closest('button[data-status]');
    if (!btn) return;
    status = btn.dataset.status;
    $$('#orderTabs button', root).forEach(b => b.classList.toggle('on', b === btn));
    history.replaceState(null, '', `#/orders${status === 'all' ? '' : '?status=' + status}`);
    load();
  });

  listEl.addEventListener('click', async e => {
    const reviewBtn = e.target.closest('[data-review]');
    if (reviewBtn) {
      if (reviewBtn.textContent.trim() === '已评价') return toast('这件商品已经评价过啦');
      return openReview(Number(reviewBtn.dataset.order), Number(reviewBtn.dataset.review));
    }

    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const act = btn.dataset.act;

    if (act === 'pay') return openPay(orders.find(o => o.id === id));

    if (act === 'refund') return openRefund(orders.find(o => o.id === id));

    if (act === 'logistics') {
      try {
        const t = await api.logistics(id);
        modal({
          title: '物流轨迹', width: 480,
          body: `
            <div style="display:flex;align-items:center;gap:10px;background:#fafbfc;border-radius:10px;padding:12px 14px;margin-bottom:14px">
              <span style="font-size:20px">🚚</span>
              <div style="font-size:12.5px;color:var(--text-2)">
                <div style="color:var(--text);font-weight:600">${esc(t.carrier || '快递')} ${esc(t.trackingNo || '')}</div>
                <div>${t.signed ? '包裹已签收' : '运输中，请耐心等待'}</div>
              </div>
            </div>
            <div class="logi-line">
              ${t.nodes.map((n, i) => `
                <div class="logi-node ${i === 0 ? 'on' : ''}">
                  <div class="logi-dot"></div>
                  <div class="logi-title">${esc(n.title)}</div>
                  <div class="logi-detail">${esc(n.detail || '')}</div>
                  <div class="logi-time">${dt(n.at, true)}</div>
                </div>`).join('') || '<div class="muted">暂无物流信息</div>'}
            </div>`,
          footer: `<button class="btn btn-primary btn-sm" data-c>知道了</button>`,
          onMount(el, close) { el.querySelector('[data-c]').onclick = close; }
        });
      } catch (err) { toast(err.message, 'err'); }
      return;
    }

    if (act === 'cancelRefund') {
      const refundId = Number(btn.dataset.refund);
      return confirmDialog({
        title: '撤销退款申请', message: '撤销后订单将恢复为退款前的状态，确定撤销吗？', okText: '撤销申请',
        onOk: async () => {
          try { await api.cancelRefund(refundId); toast('已撤销退款申请', 'ok'); load(); }
          catch (err) { toast(err.message, 'err'); }
        }
      });
    }

    if (act === 'cancel') {
      return confirmDialog({
        title: '取消订单', message: '取消后商品库存将释放，确定取消该订单吗？', okText: '确定取消',
        onOk: async () => {
          try { await api.orderAction(id, 'cancel'); toast('订单已取消', 'ok'); load(); }
          catch (err) { toast(err.message, 'err'); }
        }
      });
    }

    if (act === 'confirm') {
      return confirmDialog({
        title: '确认收货', message: '确认已收到商品？确认后订单将标记为已完成，可以发表评价。', okText: '确认收货',
        onOk: async () => {
          try { await api.orderAction(id, 'confirm'); toast('交易完成，感谢惠顾', 'ok'); load(); }
          catch (err) { toast(err.message, 'err'); }
        }
      });
    }
  });

  await load();
  return stopTimer;
}
