/* 首页 */
import { api } from '../api.js';
import { productCard, countdown, skeletonGrid, $, $$, esc } from '../ui.js';

export default async function HomeView(root) {
  root.innerHTML = `<div class="page">
    <div class="hero"><div class="cat-rail skeleton" style="border-radius:14px"></div>
      <div class="carousel skeleton"></div><div class="hero-side"></div></div>
    <div class="section">${skeletonGrid(10)}</div>
  </div>`;

  const data = await api.home();
  const { banners, categories, seckill, recommend, fresh } = data;

  root.innerHTML = `
  <div class="page page-enter">
    <section class="hero">
      <div class="cat-rail">
        ${categories.map(c => `
          <a href="#/list?category=${c.id}">
            <span class="ico">${c.icon}</span>${esc(c.name)}
            <span class="arrow">›</span>
          </a>`).join('')}
      </div>

      <div class="carousel" id="carousel">
        <div class="carousel-track">
          ${banners.map(b => `
            <a class="carousel-slide" href="${b.link}">
              <img src="${b.img}" alt="${esc(b.title)}">
              <div class="slide-copy">
                <span class="slide-kicker">JIAYU MALL 精选</span>
                <h3>${esc(b.title)}</h3>
                <p>${esc(b.subtitle)}</p>
                <span class="slide-cta">${esc(b.cta)} ›</span>
              </div>
            </a>`).join('')}
        </div>
        <button class="carousel-arrow prev" aria-label="上一张">‹</button>
        <button class="carousel-arrow next" aria-label="下一张">›</button>
        <div class="carousel-dots">
          ${banners.map((_, i) => `<button data-idx="${i}" class="${i === 0 ? 'on' : ''}"></button>`).join('')}
        </div>
      </div>

      <div class="hero-side">
        <div class="side-card seckill-card">
          <div>
            <h4>⏰ 限时秒杀</h4>
            <p>每日 0 点更新 · 抢完即止</p>
            <div class="mini-count"><b id="miniH">00</b><b id="miniM">00</b><b id="miniS">00</b></div>
          </div>
          <a class="side-link" href="#/seckill">马上抢 →</a>
          <span class="deco">⚡</span>
        </div>
        <div class="side-card newcomer">
          <div>
            <h4>🎁 新人专享礼包</h4>
            <p>注册即领 188 元优惠券包</p>
          </div>
          <a class="side-link" href="#/login">立即领取 →</a>
          <span class="deco">🎉</span>
        </div>
      </div>
    </section>

    <section class="quick-grid">
      ${categories.map(c => `
        <a class="qg-item" href="#/list?category=${c.id}">
          <span class="qg-ico">${c.icon}</span>
          <b>${esc(c.name)}</b>
          <em>${esc((c.subs || []).slice(0, 2).join(' '))}</em>
        </a>`).join('')}
      <a class="qg-item" href="#/seckill">
        <span class="qg-ico">⚡</span><b>限时秒杀</b><em>每天 0 点上新</em>
      </a>
      <a class="qg-item" href="#/coupons">
        <span class="qg-ico">🎟️</span><b>领券中心</b><em>满减券天天领</em>
      </a>
    </section>

    <div class="service-strip">
      <div class="service-item"><span class="si">🛡️</span><div><b>正品保障</b><span>官方授权 · 假一赔十</span></div></div>
      <div class="service-item"><span class="si">⚡</span><div><b>极速退款</b><span>审核通过秒到账</span></div></div>
      <div class="service-item"><span class="si">🚚</span><div><b>满 99 包邮</b><span>自营仓配 211 限时达</span></div></div>
      <div class="service-item"><span class="si">↩️</span><div><b>七天无理由</b><span>退换货运费险</span></div></div>
    </div>

    <section class="section">
      <div class="seckill-band">
        <div class="section-head">
          <h2 class="section-title">⚡ 限时秒杀 <span>FLASH SALE</span></h2>
          <div class="countdown">距结束 <b id="cdH">00</b>:<b id="cdM">00</b>:<b id="cdS">00</b></div>
          <a class="more" href="#/seckill">更多秒杀 ›</a>
        </div>
        <div class="product-grid">
          ${seckill.items.map((p, i) => productCard(p, { seckill: true, index: i })).join('')}
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <h2 class="section-title">分类精选 <span>CATEGORY PICKS</span></h2>
        <div class="tab-bar" id="catTabs">
          ${categories.map((c, i) => `<button data-cat="${c.id}" class="${i === 0 ? 'on' : ''}">${c.icon} ${esc(c.name)}</button>`).join('')}
        </div>
      </div>
      <div class="product-grid" id="catGrid">${skeletonGrid(5)}</div>
    </section>

    <section class="section">
      <div class="section-head">
        <h2 class="section-title">猜你喜欢 <span>FOR YOU</span></h2>
        <a class="more" href="#/list">查看全部商品 ›</a>
      </div>
      <div class="product-grid" id="recGrid">
        ${[...recommend, ...fresh].filter((p, i, arr) => arr.findIndex(x => x.id === p.id) === i)
          .slice(0, 15).map((p, i) => productCard(p, { index: i })).join('')}
      </div>
    </section>
  </div>`;

  /* 轮播 */
  const carousel = $('#carousel', root);
  const track = $('.carousel-track', carousel);
  const dots = $$('.carousel-dots button', carousel);
  let idx = 0, timer = null;
  const go = (i) => {
    idx = (i + banners.length) % banners.length;
    track.style.transform = `translateX(-${idx * 100}%)`;
    dots.forEach((d, k) => d.classList.toggle('on', k === idx));
  };
  const play = () => { stop(); timer = setInterval(() => go(idx + 1), 5000); };
  const stop = () => timer && clearInterval(timer);
  $('.prev', carousel).onclick = () => { go(idx - 1); play(); };
  $('.next', carousel).onclick = () => { go(idx + 1); play(); };
  dots.forEach(d => d.onclick = () => { go(Number(d.dataset.idx)); play(); });
  carousel.addEventListener('mouseenter', stop);
  carousel.addEventListener('mouseleave', play);
  play();

  /* 倒计时 */
  const stopCd = countdown(seckill.endAt, ({ h, m, s }) => {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v).padStart(2, '0'); };
    set('cdH', h); set('cdM', m); set('cdS', s);
    set('miniH', h); set('miniM', m); set('miniS', s);
  });

  /* 分类精选 */
  const catGrid = $('#catGrid', root);
  const loadCat = async (id) => {
    catGrid.innerHTML = skeletonGrid(5);
    const res = await api.products({ category: id, size: 10, sort: 'sales' });
    catGrid.innerHTML = res.list.map((p, i) => productCard(p, { index: i })).join('');
  };
  $('#catTabs', root).addEventListener('click', e => {
    const btn = e.target.closest('button[data-cat]');
    if (!btn) return;
    $$('#catTabs button', root).forEach(b => b.classList.toggle('on', b === btn));
    loadCat(btn.dataset.cat);
  });
  loadCat(categories[0].id);

  return () => { stop(); stopCd(); };
}
