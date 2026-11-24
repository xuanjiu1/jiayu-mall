/* 商品列表 / 搜索 */
import { api } from '../api.js';
import { productCard, skeletonGrid, $, $$, esc, emptyState } from '../ui.js';

/** 数字兜底：字段缺失时不要打出 NaN / undefined */
const toNum = (v, dft = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : dft;
};

/*
 * 每页 20 件。
 * 以前是 15：手机端两列排下来最后一行只剩一张卡，孤零零挂在左半边；
 * 20 能被 2/4/5 整除，两列、四列、五列的桌面/平板/手机排版都能排满整行。
 */
const PAGE_SIZE = 20;

const SORTS = [
  { key: 'relevance', label: '相关度' },
  { key: 'default', label: '综合' },
  { key: 'sales', label: '销量' },
  { key: 'price_asc', label: '价格 ↑' },
  { key: 'price_desc', label: '价格 ↓' },
  { key: 'new', label: '新品' },
  { key: 'rating', label: '好评' }
];

const PRICE_RANGES = [
  { label: '0-100', min: 0, max: 100 },
  { label: '100-300', min: 100, max: 300 },
  { label: '300-1000', min: 300, max: 1000 },
  { label: '1000-3000', min: 1000, max: 3000 },
  { label: '3000 以上', min: 3000, max: '' }
];

const TAGS = ['自营', '次日达', '包邮', '七天无理由', '礼盒装'];

export default async function ListView(root, params, query) {
  const state = {
    category: query.get('category') || '',
    q: query.get('q') || '',
    sort: query.get('sort') || (query.get('q') ? 'relevance' : 'default'),
    min: query.get('min') || '',
    max: query.get('max') || '',
    tag: query.get('tag') || '',
    shop: query.get('shop') || '',
    page: Number(query.get('page') || 1)
  };

  const cats = await api.categories();
  const currentCat = cats.find(c => String(c.id) === String(state.category));

  const heading = state.shop
    ? `店铺：${esc(state.shop)}`
    : state.q
      ? `搜索“${esc(state.q)}”`
      : state.tag ? `${esc(state.tag)}商品` : currentCat ? esc(currentCat.name) : '全部商品';

  root.innerHTML = `
  <div class="page page-enter">
    <div class="crumbs">
      <a href="#/">首页</a><span class="sp">/</span>
      ${(state.q || state.tag) && currentCat ? `<a href="#/list?category=${currentCat.id}">${esc(currentCat.name)}</a><span class="sp">/</span>` : ''}
      <span>${heading}</span>
    </div>

    <div class="filter-panel">
      <div class="filter-row">
        <div class="fl">分类</div>
        <div class="fr" id="fCat">
          <span class="chip ${!state.category ? 'on' : ''}" data-cat="">全部</span>
          ${cats.map(c => `<span class="chip ${String(c.id) === String(state.category) ? 'on' : ''}" data-cat="${c.id}">${esc(c.name)}</span>`).join('')}
        </div>
      </div>
      <div class="filter-row">
        <div class="fl">价格</div>
        <div class="fr">
          ${PRICE_RANGES.map(r => {
            const on = String(state.min) === String(r.min) && String(state.max) === String(r.max);
            return `<span class="chip ${on ? 'on' : ''}" data-min="${r.min}" data-max="${r.max}">${r.label}</span>`;
          }).join('')}
          <div class="price-range">
            <input type="number" id="pMin" placeholder="最低价" value="${esc(state.min)}">
            <span class="muted">—</span>
            <input type="number" id="pMax" placeholder="最高价" value="${esc(state.max)}">
            <button id="pApply">确定</button>
          </div>
        </div>
      </div>
      <div class="filter-row">
        <div class="fl">服务</div>
        <div class="fr" id="fTag">
          <span class="chip ${!state.tag ? 'on' : ''}" data-tag="">全部</span>
          ${TAGS.map(t => `<span class="chip ${state.tag === t ? 'on' : ''}" data-tag="${t}">${t}</span>`).join('')}
        </div>
      </div>
    </div>

    <div class="sort-bar">
      ${SORTS.filter(s => s.key !== 'relevance' || state.q)
        .map(s => `<button data-sort="${s.key}" class="${state.sort === s.key ? 'on' : ''}">${s.label}</button>`).join('')}
      <span class="count" id="resultCount">共 <b>—</b> 件商品</span>
    </div>

    <div id="listArea">${skeletonGrid(10)}</div>
    <div id="pager"></div>
  </div>`;

  const area = $('#listArea', root);
  const pager = $('#pager', root);

  function syncUrl() {
    const qs = new URLSearchParams();
    Object.entries(state).forEach(([k, v]) => { if (v !== '' && v != null && !(k === 'page' && v === 1)) qs.set(k, v); });
    history.replaceState(null, '', `#/list${qs.toString() ? '?' + qs : ''}`);
  }

  async function load() {
    area.innerHTML = skeletonGrid(10);
    pager.innerHTML = '';
    const res = await api.products({ ...state, size: PAGE_SIZE });
    $('#resultCount', root).innerHTML = `共 <b>${res.total}</b> 件商品`;

    if (!res.list.length) {
      area.innerHTML = emptyState({
        icon: '🔍', text: '没有找到相关商品，换个关键词试试',
        action: '<a class="btn btn-ghost btn-sm" href="#/list">查看全部商品</a>'
      });
      return;
    }
    area.innerHTML = `<div class="product-grid">${res.list.map((p, i) => productCard(p, { index: i })).join('')}</div>`;

    /*
     * 页数兜底：接口没给 pages 时自己算。
     * 之前在只返回 { list, total } 的环境里，pages 是 undefined，
     * 页码按钮一个都渲染不出来 —— 页面上只剩「上一页 / 下一页」。
     */
    const total = toNum(res.total, res.list.length);
    const pages = Math.max(1, toNum(res.pages) || Math.ceil(total / PAGE_SIZE));
    const cur = Math.min(pages, Math.max(1, toNum(res.page) || state.page || 1));

    const around = [];
    for (let i = 1; i <= pages; i++) {
      if (i === 1 || i === pages || Math.abs(i - cur) <= 1) around.push(i);
      else if (around[around.length - 1] !== '...') around.push('...');
    }

    pager.innerHTML = `<div class="pagination">
      <button data-page="${cur - 1}" ${cur <= 1 ? 'disabled' : ''}>上一页</button>
      ${around.map(n => n === '...'
        ? '<button disabled class="pg-gap">…</button>'
        : `<button data-page="${n}" class="${n === cur ? 'on' : ''}">${n}</button>`).join('')}
      <button data-page="${cur + 1}" ${cur >= pages ? 'disabled' : ''}>下一页</button>
      <span class="pg-info">第 <b>${cur}</b> / ${pages} 页</span>
    </div>`;
  }

  /* 分类 */
  $('#fCat', root).addEventListener('click', e => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.category = chip.dataset.cat; state.page = 1;
    $$('#fCat .chip', root).forEach(c => c.classList.toggle('on', c === chip));
    syncUrl(); load();
  });

  /* 服务标签 */
  $('#fTag', root).addEventListener('click', e => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.tag = chip.dataset.tag; state.page = 1;
    $$('#fTag .chip', root).forEach(c => c.classList.toggle('on', c === chip));
    syncUrl(); load();
  });

  /* 价格区间 */
  root.querySelectorAll('.filter-row .fr .chip[data-min]').forEach(chip => {
    chip.addEventListener('click', () => {
      state.min = chip.dataset.min; state.max = chip.dataset.max; state.page = 1;
      root.querySelectorAll('.chip[data-min]').forEach(c => c.classList.toggle('on', c === chip));
      $('#pMin', root).value = state.min; $('#pMax', root).value = state.max;
      syncUrl(); load();
    });
  });

  $('#pApply', root).onclick = () => {
    state.min = $('#pMin', root).value.trim();
    state.max = $('#pMax', root).value.trim();
    state.page = 1;
    root.querySelectorAll('.chip[data-min]').forEach(c => c.classList.remove('on'));
    syncUrl(); load();
  };

  /* 排序 */
  root.querySelector('.sort-bar').addEventListener('click', e => {
    const btn = e.target.closest('button[data-sort]');
    if (!btn) return;
    state.sort = btn.dataset.sort; state.page = 1;
    $$('.sort-bar button', root).forEach(b => b.classList.toggle('on', b === btn));
    syncUrl(); load();
  });

  /* 分页 */
  pager.addEventListener('click', e => {
    const btn = e.target.closest('button[data-page]');
    if (!btn || btn.disabled) return;
    state.page = Number(btn.dataset.page);
    syncUrl(); load();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  await load();
}
