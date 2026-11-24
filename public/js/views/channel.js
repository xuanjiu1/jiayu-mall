/* 频道落地页：直播 / 国家补贴 / 企业采购 / 佳屿超市 / 次日达 共用一套模板 */
import { api } from '../api.js';
import { productCard, skeletonGrid, emptyState, esc, $ } from '../ui.js';
import { CHANNELS } from '../data/channels.js';

export default async function ChannelView(root, params) {
  const ch = CHANNELS[params.slug];

  // 手改 URL 进到不存在的频道，给个明确出口而不是白屏
  if (!ch) {
    root.innerHTML = `<div class="page">${emptyState({
      icon: '🧭',
      text: '这个频道还没上线'
    })}<div class="ch-back"><a class="btn btn-primary btn-sm" href="#/">回首页逛逛</a></div></div>`;
    return;
  }

  root.innerHTML = `
  <div class="page">
    <section class="ch-hero" style="--tone:${ch.tone}">
      <div class="ch-hero-main">
        <span class="ch-ico" aria-hidden="true">${ch.icon}</span>
        <div class="ch-copy">
          <h1>${esc(ch.name)}</h1>
          <p class="ch-slogan">${esc(ch.slogan)}</p>
          <p class="ch-desc">${esc(ch.desc)}</p>
        </div>
      </div>
      <div class="ch-badges">
        ${ch.badges.map(b => `<span>${esc(b)}</span>`).join('')}
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div>
          <h2>${esc(ch.name)}热卖</h2>
          <p class="ch-sub">按销量排序，价格随活动浮动</p>
        </div>
        <a class="muted" href="#/list">看全部商品 ›</a>
      </div>
      <div class="product-grid" id="chGrid">${skeletonGrid(10)}</div>
    </section>
  </div>`;

  const grid = $('#chGrid', root);

  try {
    /*
     * 一次拉全量再在前端筛：商品只有 40 个，比给后端加多类目查询参数简单得多，
     * 也不会因为某个频道筛完只剩一两个商品而反复调接口。
     */
    const { list } = await api.products({ size: 40 });
    const picked = (list || [])
      .filter(ch.match)
      .sort((a, b) => (b.sales || 0) - (a.sales || 0))
      .slice(0, 20);

    grid.innerHTML = picked.length
      ? picked.map((p, i) => productCard(p, { index: i })).join('')
      : emptyState({ icon: '📦', text: '这个频道暂时没有商品' });
  } catch (err) {
    console.error(err);
    grid.innerHTML = emptyState({ icon: '⚠️', text: '加载失败，请稍后再试' });
  }
}
