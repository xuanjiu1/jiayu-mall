/* 领券中心 */
import { api, auth } from '../api.js';
import { toast, requireLogin, refreshCartBadge, $, esc, dt } from '../ui.js';

const faceOf = c => (c.type === 'discount'
  ? `${(c.value * 10).toFixed(1).replace('.0', '')}折`
  : String(c.value));

const condOf = c => (c.minAmount > 0 ? `满 ${c.minAmount} 可用` : '无门槛');

const scopeOf = c => {
  if (c.scope === 'category') return '限指定类目';
  if (c.scope === 'product') return '限指定商品';
  return '全场通用';
};

/** 券卡片（领券中心与我的券共用） */
export function couponCard(c, { mode = 'claim', onClaim, onUse } = {}) {
  const isDiscount = c.type === 'discount';
  const dim = mode === 'mine' && (c.ucStatus === 'used' || c.expired);

  return `
  <div class="coupon-card ${dim ? 'used' : ''}" data-coupon="${c.id}">
    <div class="cc-left">
      <div class="cc-value">${isDiscount ? `<i>${faceOf(c)}</i>` : `<small>¥</small>${faceOf(c)}`}</div>
      <div class="cc-min">${condOf(c)}</div>
    </div>
    <div class="cc-right">
      <div class="cc-title">${esc(c.title)}</div>
      <div class="cc-desc">${esc(c.description || scopeOf(c))}</div>
      <div class="cc-time">${dt(c.endAt)} 前有效${mode === 'claim' && c.left < 200 ? ` · 仅剩 ${c.left} 张` : ''}</div>
      ${mode === 'claim'
        ? `<button class="cc-btn" data-claim="${c.id}" ${c.claimed || c.soldOut || !c.active ? 'disabled' : ''}>
             ${c.claimed ? '已领取' : (c.soldOut ? '已抢完' : '立即领取')}</button>`
        : (c.ucStatus === 'used'
            ? '<button class="cc-btn" disabled>已使用</button>'
            : c.expired
              ? '<button class="cc-btn" disabled>已过期</button>'
              : '<button class="cc-btn" data-use="1">去使用</button>')}
    </div>
  </div>`;
}

export default async function CouponsView(root) {
  root.innerHTML = `<div class="page page-enter"><div class="skeleton" style="height:220px;border-radius:14px"></div></div>`;

  const list = await api.coupons();
  const mineCount = auth.isLogin ? (await api.myCoupons('unused')).list.length : 0;
  const canClaim = list.filter(c => !c.claimed && !c.soldOut && c.active);

  root.innerHTML = `
  <div class="page page-enter">
    <div class="crumbs"><a href="#/">首页</a><span class="sp">/</span><span>领券中心</span></div>

    <div class="coupon-page-head">
      <div>
        <h2>🎫 领券中心</h2>
        <p>满减券与平台满减活动可叠加使用，单笔订单限用一张</p>
      </div>
      <div class="stat">
        <b>${auth.isLogin ? canClaim.length : list.length}</b>
        张可领取${auth.isLogin ? ` · 我的券包 ${mineCount} 张` : ''}
      </div>
    </div>

    <div class="coupon-grid" id="couponGrid">
      ${list.map(c => couponCard(c)).join('')}
    </div>

    <div class="muted" style="font-size:12.5px;text-align:center;margin-top:22px">
      券的使用范围、门槛与有效期以券面说明为准，退款/取消订单后券将自动退回
    </div>
  </div>`;

  $('#couponGrid', root).addEventListener('click', async e => {
    const btn = e.target.closest('[data-claim]');
    if (!btn || btn.disabled) return;
    if (!requireLogin('#/coupons')) return;

    btn.disabled = true;
    btn.textContent = '领取中…';
    try {
      const r = await api.claimCoupon(Number(btn.dataset.claim));
      btn.textContent = '已领取';
      toast(r.title ? `已领取「${r.title}」` : '领取成功', 'ok');
      refreshCartBadge();
      setTimeout(CouponsView.bind(null, root), 600);
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
      btn.textContent = '立即领取';
    }
  });
}
