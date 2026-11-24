/* 限时秒杀专场 */
import { api } from '../api.js';
import { productCard, countdown, priceParts, money, $, esc, num, skeletonGrid } from '../ui.js';

export default async function SeckillView(root) {
  root.innerHTML = `<div class="page">${skeletonGrid(4)}</div>`;
  const home = await api.home();
  // 后端理论上一定带 seckill 字段，但接口一改版这里就会白屏，取值统一兜一层
  const items = home?.seckill?.items || [];
  const endAt = home?.seckill?.endAt || null;

  root.innerHTML = `
  <div class="page page-enter">
    <div class="crumbs"><a href="#/">首页</a><span class="sp">/</span><span>限时秒杀</span></div>

    <div class="seckill-band" style="padding:0;overflow:hidden">
      <div style="background:linear-gradient(120deg,#ff6a3d,#d92a12);color:#fff;padding:26px 30px;display:flex;align-items:center;gap:24px;flex-wrap:wrap">
        <div>
          <h2 style="font-size:26px;letter-spacing:1px">⚡ 限时秒杀专场</h2>
          <p style="opacity:.9;font-size:13px;margin-top:6px">每日 0 点更新 · 售完即止 · 每人限购 5 件</p>
        </div>
        <div style="margin-left:auto;text-align:right">
          <div style="font-size:12px;opacity:.85;margin-bottom:6px">距本场结束</div>
          <div style="display:flex;gap:6px;font-size:24px;font-weight:800;font-variant-numeric:tabular-nums">
            <b id="sH" style="background:rgba(0,0,0,.25);border-radius:8px;padding:4px 12px">00</b>
            <b id="sM" style="background:rgba(0,0,0,.25);border-radius:8px;padding:4px 12px">00</b>
            <b id="sS" style="background:rgba(0,0,0,.25);border-radius:8px;padding:4px 12px">00</b>
          </div>
        </div>
      </div>
      <div style="padding:18px">
        <div class="product-grid" style="grid-template-columns:repeat(4,minmax(0,1fr))">
          ${items.map((p, i) => productCard(p, { seckill: true, index: i })).join('')}
        </div>
      </div>
    </div>

    <section class="section">
      <div class="section-head"><h2 class="section-title">全场好物 <span>MORE DEALS</span></h2>
        <a class="more" href="#/list">查看全部 ›</a></div>
      <div class="product-grid" id="moreGrid">${skeletonGrid(10)}</div>
    </section>
  </div>`;

  const stop = countdown(endAt, ({ h, m, s }) => {
    const put = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v).padStart(2, '0'); };
    put('sH', h); put('sM', m); put('sS', s);
  });

  const more = await api.products({ sort: 'sales', size: 10 });
  $('#moreGrid', root).innerHTML = more.list.map((p, i) => productCard(p, { index: i })).join('');

  return stop;
}
