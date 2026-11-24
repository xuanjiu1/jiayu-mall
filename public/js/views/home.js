/* 首页：四列首屏 → 圆形分类导航 → 服务条 → 限时秒杀 → 猜你喜欢 */
import { api, auth } from '../api.js';
import { productCard, countdown, skeletonGrid, $, $$, esc, priceParts, thumbOf } from '../ui.js';
import { railLabels, railIcon } from '../data/menu.js';

/** 橙色价格签（图7）：橙底白字，比黄底更贴近淘宝百亿补贴 */
const priceTag = (p) => {
  const v = priceParts(p.finalPrice ?? p.price);
  return `<em class="ptag"><i>¥</i>${v.int}${v.dec}</em>`;
};

/** 线框图标集：右侧卡用统一线性图标，emoji 在不同系统里样式不一且偏卡通 */
const ICON = {
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c0-4.1 3.4-7.5 7.5-7.5s7.5 3.4 7.5 7.5"/></svg>',
  order: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M3.5 8.2L12 4l8.5 4.2v7.6L12 20l-8.5-4.2z"/><path d="M3.5 8.2L12 12.4l8.5-4.2M12 12.4V20"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M12 4.2l2.5 5.1 5.6.8-4.1 4 1 5.6-5-2.7-5 2.7 1-5.6-4.1-4 5.6-.8z"/></svg>',
  shop: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M4 9l1.8-4.5h12.4L20 9"/><path d="M4.5 9h15v10.5h-15z"/><path d="M9.5 19.5V14h5v5.5"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 7.8v4.4l3 1.8"/></svg>',
  cart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5h2.2l2.3 10h10.4L20 7.2H6"/><circle cx="9.4" cy="18.6" r="1.4"/><circle cx="17" cy="18.6" r="1.4"/></svg>',
  ticket: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="3" y="7.5" width="18" height="9" rx="1.5"/><path d="M9 7.5v9"/></svg>'
};

/** 右侧登录卡 */
function userCard(recs) {
  const fill = (recs || []).slice(0, 3);
  const fillBlock = fill.length ? `
    <div class="hu-fill">
      <div class="hf-head"><b>今日推荐</b><a href="#/list">更多 ›</a></div>
      <div class="hf-grid">
        ${fill.map(p => `<a href="#/product/${p.id}" title="${esc(p.title)}">
          <img src="${thumbOf(p.images?.[0])}" alt="${esc(p.title)}" title="${esc(p.title)}" loading="lazy">
          <em>¥${p.finalPrice ?? p.price}</em>
        </a>`).join('')}
      </div>
    </div>` : '';

  if (auth.isLogin && auth.user) {
    const u = auth.user;
    return `
    <div class="hero-user is-in">
      <div class="hu-head">
        <span class="hu-avatar">${u.avatar ? `<img src="${esc(u.avatar)}" alt="">` : ICON.user}</span>
        <div class="hu-meta">
          <b>${esc(u.nickname || '佳屿用户')}</b>
          <span>欢迎回来</span>
        </div>
        <a class="hu-login" href="#/user">个人中心 ›</a>
      </div>
      <a class="hu-btn" href="#/orders">查看我的订单</a>
      <div class="hu-icons">
        <a href="#/orders"><i>${ICON.order}</i>待收货</a>
        <a href="#/user/fav"><i>${ICON.star}</i>收藏</a>
        <a href="#/cart"><i>${ICON.cart}</i>购物车</a>
        <a href="#/coupons"><i>${ICON.ticket}</i>优惠券</a>
      </div>
      ${fillBlock}
      <div class="hu-coin">
        <b>佳屿金币</b>
        <div class="hc-foot">
          <span>下单可抵现金</span>
          <em>1000 金币</em>
        </div>
      </div>
    </div>`;
  }
  return `
  <div class="hero-user">
    <div class="hu-head">
      <span class="hu-avatar">${ICON.user}</span>
      <div class="hu-meta">
        <b>晚上好</b>
        <span class="hu-reg">
          <a href="#/login?mode=register">注册</a>
          <a href="/merchant/">开店</a>
        </span>
      </div>
    </div>
    <p class="hu-slogan">登录佳屿后更多精彩</p>
    <p class="hu-tip">嗨～更多个性化推荐，使用更便捷的搜索</p>
    <a class="hu-btn" href="#/login">立即登录</a>
    <div class="hu-icons">
      <a href="#/orders" data-need-login><i>${ICON.order}</i>已买到的</a>
      <a href="#/user/fav" data-need-login><i>${ICON.star}</i>收藏夹</a>
      <a href="#/list"><i>${ICON.shop}</i>买过的店</a>
      <a href="#/user" data-need-login><i>${ICON.clock}</i>足迹</a>
    </div>
    ${fillBlock}
    <div class="hu-coin">
      <b>佳屿金币购物抵钱用</b>
      <div class="hc-foot">
        <span>100 金币抵 1 元</span>
        <em>立即领取</em>
      </div>
    </div>
  </div>`;
}

/** 圆形分类导航（图4） */
function catNav(categories) {
  const tone = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'];
  const items = [
    ...categories.map((c, i) => ({
      icon: c.icon,
      name: c.name,
      sub: (c.subs || []).slice(0, 2).join(' '),
      href: `#/list?category=${c.id}`,
      tone: tone[i % 10]
    })),
    { icon: '⚡', name: '限时秒杀', sub: '每天 0 点上新', href: '#/seckill', tone: 't9' },
    { icon: '🎟️', name: '领券中心', sub: '满减券天天领', href: '#/coupons', tone: 't10' }
  ];
  return `<section class="cat-nav"><div class="cn-grid">
    ${items.map(i => `
      <a class="cn-item" href="${i.href}">
        <span class="cn-ico ${i.tone}">${i.icon}</span>
        <b>${esc(i.name)}</b>
        <em>${esc(i.sub)}</em>
      </a>`).join('')}
  </div></section>`;
}

export default async function HomeView(root) {
  root.innerHTML = `<div class="page">
    <div class="hero"><div class="cat-rail skeleton"></div>
      <div class="hero-col"><div class="skeleton" style="border-radius:10px"></div></div>
      <div class="hero-col"><div class="skeleton" style="border-radius:10px"></div></div>
    </div>
    <div class="section">${skeletonGrid(10)}</div>
  </div>`;

  const data = await api.home();
  const { banners, categories, seckill, recommend, fresh } = data;

  const subsidy = recommend.slice(0, 4);
  const couponPick = fresh[0] || recommend[0];
  const statePick = fresh[1] || recommend[1];
  const seckillPick = seckill.items[0];
  const liveA = recommend[4] || recommend[0];
  const liveB = recommend[5] || recommend[1];

  /*
   * 猜你喜欢：截到 10 的倍数。
   * 桌面 5 列、手机 2 列，10 是两者公倍数 —— 这样最后一排永远是满的，
   * 不会出现「5 列 12 个商品，最后一排只剩 2 个」那种参差感。
   */
  const feedPool = [...recommend, ...fresh].filter((p, i, arr) => arr.findIndex(x => x.id === p.id) === i);
  const feedPicks = feedPool.slice(0, Math.floor(Math.min(feedPool.length, 20) / 10) * 10);
  const fillPicks = [fresh[2], fresh[3], fresh[4]].filter(Boolean);

  root.innerHTML = `
  <div class="page page-home page-enter">
    <div class="home-head">
    <!-- ===== 首屏：四列 ===== -->
    <section class="hero">
      <div class="cat-rail">
        <a href="#/seckill" class="cr-pin">
          <span class="pin-ico">${railIcon(0)}</span>
          <span class="pin-copy">超级立减 / 抢省钱补贴</span>
        </a>
        ${categories.map(c => `
          <a href="#/list?category=${c.id}" class="cr-item">
            <span class="ico">${railIcon(c.id)}</span>
            <span class="cr-name"><em class="rn-long">${esc(railLabels[c.id] || c.name)}</em><em class="rn-short">${esc(c.name)}</em></span>
          </a>`).join('')}
        <div class="cr-tabs">
          <a href="#/" class="on">猜你喜欢</a>
          <a href="#/list?category=6">运动户外</a>
        </div>
      </div>

      <div class="hero-col">
        <div class="carousel" id="carousel">
          <div class="carousel-track">
            ${banners.map(b => `
              <a class="carousel-slide" href="${b.link}">
                <img src="${b.img}" alt="${esc(b.title)}">
                <div class="slide-copy">
                  <span class="slide-kicker">佳屿商城 · 聚划算</span>
                  <h3>${esc(b.title)}</h3>
                  <p>${esc(b.subtitle)}</p>
                  <span class="slide-cta">${esc(b.cta)} ›</span>
                </div>
              </a>`).join('')}
          </div>
          <button class="carousel-arrow prev" aria-label="上一张">‹</button>
          <button class="carousel-arrow next" aria-label="下一张">›</button>
          <div class="carousel-dots">
            ${banners.map((_, i) => `<button data-idx="${i}" class="${i === 0 ? 'on' : ''}" aria-label="第 ${i + 1} 张"></button>`).join('')}
          </div>
        </div>

        <div class="hb-pair">
          <a class="mini-card" href="#/coupons">
            <div class="mc-head"><b>领券中心</b></div>
            <div class="mc-body">
              <img src="${thumbOf(couponPick?.images?.[0])}" alt="" title="${esc(couponPick?.title || '领券中心')}">
              ${couponPick ? priceTag(couponPick) : ''}
            </div>
          </a>
          <a class="mini-card" href="#/seckill">
            <div class="mc-head"><b>佳屿直播</b><em class="live">红包雨</em></div>
            <div class="live-pair">
              <div class="live-item">
                <img src="${thumbOf(liveA?.images?.[0])}" alt="" title="${esc(liveA?.title || '直播好物')}" loading="lazy">
                <i>直播</i><span>超级时刻 · 上新季</span>
              </div>
              <div class="live-item">
                <img src="${thumbOf(liveB?.images?.[0])}" alt="" title="${esc(liveB?.title || '直播好物')}" loading="lazy">
                <i>直播</i><span>COCO 皮草</span>
              </div>
            </div>
          </a>
        </div>
      </div>

      <div class="hero-col">
        <div class="subsidy">
          <div class="hs-head">
            <b>百亿补贴</b>
            <span>· 买贵必赔</span>
            <em>新人</em>
          </div>
          <div class="hs-grid">
            ${subsidy.map(p => `
              <a class="hs-item" href="#/product/${p.id}" title="${esc(p.title)}">
                <img src="${thumbOf(p.images?.[0])}" alt="${esc(p.title)}" loading="lazy">
                ${priceTag(p)}
              </a>`).join('')}
          </div>
        </div>

        <div class="hb-pair">
          <a class="mini-card" href="#/list">
            <div class="mc-head"><b>国家补贴</b><em class="gov">国</em></div>
            <div class="mc-body">
              <img src="${thumbOf(statePick?.images?.[0])}" alt="" title="${esc(statePick?.title || '国家补贴好物')}">
              ${statePick ? priceTag(statePick) : ''}
            </div>
          </a>
          <a class="mini-card" href="#/seckill">
            <div class="mc-head"><b>佳屿秒杀</b><em class="rush">超低价</em></div>
            <div class="mc-body">
              <img src="${thumbOf(seckillPick?.images?.[0])}" alt="" title="${esc(seckillPick?.title || '秒杀好物')}">
              ${seckillPick ? priceTag(seckillPick) : ''}
            </div>
          </a>
        </div>
      </div>

      ${userCard(fillPicks)}
    </section>

    <!-- ===== 圆形分类导航 ===== -->
    ${catNav(categories)}

    <!-- ===== 服务承诺 ===== -->
    <div class="service-strip">
      <div class="service-item"><span class="si">🛡️</span><div><b>正品保障</b><span>官方授权 · 假一赔十</span></div></div>
      <div class="service-item"><span class="si">⚡</span><div><b>极速退款</b><span>审核通过秒到账</span></div></div>
      <div class="service-item"><span class="si">🚚</span><div><b>满 99 包邮</b><span>自营仓配 211 限时达</span></div></div>
      <div class="service-item"><span class="si">↩️</span><div><b>七天无理由</b><span>退换货运费险</span></div></div>
    </div>
    </div>

    <!-- ===== 限时秒杀（5 个商品） ===== -->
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

    <!-- ===== 猜你喜欢 ===== -->
    <section class="section">
      <div class="section-head">
        <h2 class="section-title">猜你喜欢 <span>FOR YOU</span></h2>
        <a class="more" href="#/list">查看全部商品 ›</a>
      </div>
      <div class="product-grid" id="recGrid">
        ${feedPicks.map((p, i) => productCard(p, { index: i })).join('')}
      </div>
    </section>
  </div>`;

  /* 轮播 */
  const carousel = $('#carousel', root);
  let stopCarousel = () => {};
  if (banners.length > 1) {
    const track = $('.carousel-track', carousel);
    const dots = $$('.carousel-dots button', carousel);
    let idx = 0, timer = null;
    const go = (i) => {
      idx = (i + banners.length) % banners.length;
      track.style.transform = `translateX(-${idx * 100}%)`;
      dots.forEach((d, k) => d.classList.toggle('on', k === idx));
    };
    const stop = () => timer && clearInterval(timer);
    const play = () => { stop(); timer = setInterval(() => go(idx + 1), 5200); };
    $('.prev', carousel).onclick = () => { go(idx - 1); play(); };
    $('.next', carousel).onclick = () => { go(idx + 1); play(); };
    dots.forEach(d => d.onclick = () => { go(Number(d.dataset.idx)); play(); });
    carousel.addEventListener('mouseenter', stop);
    carousel.addEventListener('mouseleave', play);
    play();
    stopCarousel = stop;
  }

  /* 左栏分类不做弹层：悬停只变色，点击直接进对应分类的列表页。
     弹层只保留在导航右侧的「全部分类」入口上。 */

  /* 秒杀倒计时 */
  const stopCd = countdown(seckill.endAt, ({ h, m, s }) => {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v).padStart(2, '0'); };
    set('cdH', h); set('cdM', m); set('cdS', s);
  });

  return () => { stopCarousel(); stopCd(); };
}
