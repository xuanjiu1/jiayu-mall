/* 店铺主页：店招 + 店铺指标 + 热销 + 全部商品 */
import { api } from '../api.js';
import { productCard, skeletonGrid, num, $, $$, esc, emptyState } from '../ui.js';

/**
 * 店铺 logo 渲染。
 * 商家可以在工作台上传自定义图标，存的是 /uploads/shops/xxx.jpg；
 * 没上传时仍是 emoji。直接 esc 输出会把路径当成文字显示出来。
 */
function logoHtml(v) {
  const s = String(v || '🏪');
  return /^\/uploads\//.test(s) ? `<img src="${esc(s)}" alt="店铺图标">` : esc(s);
}

export default async function ShopView(root, params, query) {
  const name = decodeURIComponent(params.name || '');
  const cat = query.get('category') || '';

  root.innerHTML = `<div class="page"><div class="section">${skeletonGrid(8)}</div></div>`;

  let data;
  try {
    data = await api.shop(name);
  } catch (err) {
    root.innerHTML = `<div class="page">${emptyState({
      icon: '🏪', text: err.message || '店铺不存在',
      action: '<a class="btn btn-ghost btn-sm" href="#/list">去逛逛其他商品</a>'
    })}</div>`;
    return;
  }

  const { stats, categories, top } = data;
  // 店招背景用该店热销商品的场景图模糊处理，比纯色更有店铺感
  const cover = top[0]?.images?.[2] || top[0]?.images?.[0] || '';

  root.innerHTML = `
  <div class="page page-enter">
    <div class="crumbs">
      <a href="#/">首页</a><span class="sp">/</span>
      <a href="#/list?shop=${encodeURIComponent(name)}">店铺</a><span class="sp">/</span>
      <span>${esc(name)}</span>
    </div>

    <section class="shop-hero"${cover ? ` style="--cover:url('${cover}')"` : ''}>
      <div class="shop-hero-inner">
        <div class="shop-avatar">${logoHtml(data.logo)}</div>
        <div class="shop-main">
          <h1>${esc(name)} <span class="shop-badge">官方旗舰店</span></h1>
          <p class="shop-intro">${esc(data.intro)}</p>
          <div class="shop-tags">
            <span>✅ 正品保障</span><span>🚚 48 小时发货</span><span>↩️ 七天无理由</span>
          </div>
        </div>
        <div class="shop-score">
          <b>${stats.rating.toFixed(1)}</b>
          <span>店铺评分</span>
        </div>
      </div>
      <div class="shop-metrics">
        <div><b>${stats.products}</b><span>在售商品</span></div>
        <div><b>${num(stats.sales)}</b><span>累计销量</span></div>
        <div><b>${num(stats.stock)}</b><span>库存件数</span></div>
        <div><b>¥${stats.minPrice}${stats.maxPrice > stats.minPrice ? ` - ${stats.maxPrice}` : ''}</b><span>价格区间</span></div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <h2 class="section-title">本店热销 <span>TOP SELLING</span></h2>
        <a class="more" href="#/list?shop=${encodeURIComponent(name)}&sort=sales">查看更多 ›</a>
      </div>
      <div class="product-grid shop-top">${top.map((p, i) => productCard(p, { index: i })).join('')}</div>
    </section>

    <section class="section">
      <div class="section-head">
        <h2 class="section-title">全部商品 <span>ALL ITEMS</span></h2>
        <div class="tab-bar" id="shopCats">
          <button data-cat="" class="${!cat ? 'on' : ''}">全部</button>
          ${categories.map(c => `<button data-cat="${c.id}" class="${String(cat) === String(c.id) ? 'on' : ''}">${esc(c.name)} ${c.count}</button>`).join('')}
        </div>
      </div>
      <div class="product-grid" id="shopGrid">${skeletonGrid(8)}</div>
    </section>
  </div>`;

  const grid = $('#shopGrid', root);

  async function load(category = '') {
    grid.innerHTML = skeletonGrid(8);
    const res = await api.products({ shop: name, category, size: 20 });
    grid.innerHTML = res.list.length
      ? res.list.map((p, i) => productCard(p, { index: i })).join('')
      : emptyState({ icon: '📦', text: '该分类下暂无商品' });
  }

  $('#shopCats', root).addEventListener('click', e => {
    const btn = e.target.closest('button[data-cat]');
    if (!btn) return;
    $$('#shopCats button', root).forEach(b => b.classList.toggle('on', b === btn));
    const next = btn.dataset.cat;
    history.replaceState(null, '', `#/shop/${encodeURIComponent(name)}${next ? `?category=${next}` : ''}`);
    load(next);
  });

  load(cat);
}
