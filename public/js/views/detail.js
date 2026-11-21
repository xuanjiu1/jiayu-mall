/* 商品详情（SKU 维度：规格 → 价格 / 库存 / 售罄态） */
import { api } from '../api.js';
import { productCard, priceParts, toast, requireLogin, refreshCartBadge, $, $$, esc, stars, num, countdown, dt, lightbox } from '../ui.js';

export default async function DetailView(root, params) {
  root.innerHTML = `<div class="page"><div class="detail-top">
    <div class="gallery-main skeleton"></div>
    <div><div class="skeleton" style="height:26px;width:70%"></div>
    <div class="skeleton" style="height:14px;width:40%;margin-top:14px"></div>
    <div class="skeleton" style="height:110px;margin-top:20px;border-radius:12px"></div></div>
  </div></div>`;

  const p = await api.product(params.id);
  const specs = p.specs || [];
  const skus = p.skus || [];
  const chosen = specs.map(s => ({ name: s[0], value: s[1][0] }));
  const dimNames = specs.map(s => s[0]);
  const keyOf = attrs => dimNames.map(n => attrs[n] ?? '').join('|');
  const skuMap = new Map(skus.map(s => [keyOf(s.attrs), s]));

  const currentSku = () => skuMap.get(chosen.map(c => c.value).join('|')) || skus[0] || null;
  const priceOf = sku => (p.seckill && p.seckill.stock > 0 ? p.seckill.price : (sku ? sku.price : p.finalPrice));

  const first = currentSku();
  const price = priceParts(priceOf(first));
  const orig = p.seckill ? p.price : p.originalPrice;
  const save = orig ? Math.max(0, Math.round(orig - priceOf(first))) : 0;

  root.innerHTML = `
  <div class="page page-enter">
    <div class="crumbs">
      <a href="#/">首页</a><span class="sp">/</span>
      <a href="#/list?category=${p.category_id}">${esc(p.categoryName)}</a><span class="sp">/</span>
      <span class="ellipsis" style="max-width:420px">${esc(p.title)}</span>
    </div>

    <div class="detail-top">
      <div>
        <div class="gallery-main"><img id="mainImg" src="${p.images[0]}" alt="${esc(p.title)}"></div>
        <div class="gallery-thumbs">
          ${p.images.map((img, i) => `<button class="${i === 0 ? 'on' : ''}" data-img="${img}"><img src="${img}" alt=""></button>`).join('')}
        </div>
      </div>

      <div>
        <h1 class="d-title">${esc(p.title)}</h1>
        <div class="d-sub">${esc(p.subtitle || '')}</div>

        <div class="price-panel">
          <div class="row1">
            <span class="big">¥<b><span id="pInt">${price.int}</span><i id="pDec">${price.dec}</i></b></span>
            ${orig ? `<del id="pOrig">¥${Number(orig).toFixed(Number.isInteger(orig) ? 0 : 2)}</del>` : ''}
            ${save ? `<span class="save" id="pSave">立省 ¥${save}</span>` : ''}
            ${p.seckill ? `<span class="save" style="background:#ffe3d8">秒杀价 · 距结束 <span id="skCd">00:00:00</span></span>` : ''}
          </div>
          <div class="row2">
            <span>累计销量 <b>${num(p.sales)}</b></span>
            <span>好评率 <b>${p.reviewStats.good}%</b></span>
            <span>库存 <b id="stockTxt">${first ? first.stock : p.stockLeft}</b> 件</span>
          </div>
        </div>

        <div class="promo-row">
          <span class="label">促销</span>
          <span class="promo-tag">满 299 减 30</span>
          <span class="promo-tag">满 599 减 80</span>
          <span class="promo-tag">满 99 包邮</span>
        </div>
        <div class="promo-row">
          <span class="label">服务</span>
          <span style="color:var(--text-2);font-size:12.5px">${(p.tags || []).join(' · ') || '正品保障 · 七天无理由'}</span>
        </div>

        ${specs.map(([name, values], si) => `
          <div class="spec-block">
            <div class="label">${esc(name)}</div>
            <div class="spec-options" data-spec="${si}">
              ${values.map((v, vi) => `<button class="${vi === 0 ? 'on' : ''}" data-value="${esc(v)}">${esc(v)}</button>`).join('')}
            </div>
          </div>`).join('')}

        <div class="spec-block">
          <div class="label">数量 <span id="skuCode" style="color:var(--text-3);font-size:12px;margin-left:8px">${first ? 'SKU ' + esc(first.code || '') : ''}</span></div>
          <div class="qty" data-qty data-min="1" data-max="${first ? first.stock : 0}">
            <button data-step="-1">−</button>
            <input type="number" id="qtyInput" value="1" min="1" max="${first ? first.stock : 0}">
            <button data-step="1">＋</button>
          </div>
        </div>

        <div class="buy-row">
          <button class="btn btn-primary btn-lg" id="buyNow">立即购买</button>
          <button class="btn btn-ghost btn-lg" id="addCart">加入购物车</button>
          <button class="fav-btn ${p.favorited ? 'on' : ''}" id="favBtn" title="收藏">${p.favorited ? '♥' : '♡'}</button>
        </div>

        <div class="shop-line">
          <span class="badge">自营</span>
          <b>${esc(p.shop)}</b>
          <span style="color:var(--text-3)">· 店铺评分 4.9 · 48 小时发货</span>
          <a href="#/shop/${encodeURIComponent(p.shop || '')}" style="margin-left:auto">进入店铺 ›</a>
        </div>
      </div>
    </div>

    <div class="detail-tabs">
      <div class="heads">
        <button class="on" data-tab="detail">商品详情</button>
        <button data-tab="params">规格参数</button>
        <button data-tab="reviews">用户评价 (${p.reviews.length})</button>
      </div>
      <div class="pane" id="tabPane"></div>
    </div>

    <section class="section">
      <div class="section-head"><h2 class="section-title">看了又看 <span>RELATED</span></h2></div>
      <div class="product-grid cols-4">${p.related.map((r, i) => productCard(r, { index: i })).join('')}</div>
    </section>
  </div>`;

  const qtyInput = $('#qtyInput', root);
  const qtyBox = qtyInput.closest('[data-qty]');

  /* 规格切换 → 定位 SKU，联动价格 / 库存 / 可选性 */
  function refreshSku() {
    const sku = currentSku();
    const priceNow = priceParts(priceOf(sku));
    $('#pInt', root).textContent = priceNow.int;
    $('#pDec', root).textContent = priceNow.dec;
    $('#stockTxt', root).textContent = sku ? sku.stock : 0;
    $('#skuCode', root).textContent = sku ? `SKU ${sku.code || sku.id}` : '';
    if (orig) {
      const saveNow = Math.max(0, Math.round(orig - priceOf(sku)));
      const saveEl = $('#pSave', root);
      if (saveEl) saveEl.textContent = `立省 ¥${saveNow}`;
    }

    const soldOut = !sku || sku.stock <= 0;
    const buy = $('#buyNow', root);
    const cart = $('#addCart', root);
    buy.disabled = soldOut;
    cart.disabled = soldOut;
    buy.textContent = soldOut ? '已售罄' : '立即购买';
    qtyBox.dataset.max = sku ? sku.stock : 0;
    qtyInput.max = sku ? sku.stock : 0;
    if (Number(qtyInput.value) > (sku ? sku.stock : 1)) qtyInput.value = Math.max(1, sku ? sku.stock : 1);

    // 某个选项下所有 SKU 都无货时置灰
    root.querySelectorAll('[data-spec]').forEach(box => {
      const si = Number(box.dataset.spec);
      box.querySelectorAll('button[data-value]').forEach(btn => {
        const probe = dimNames.map((n, i) => (i === si ? btn.dataset.value : chosen[i].value));
        const hit = skus.find(s => dimNames.every((n, i) => (s.attrs[n] ?? '') === probe[i]));
        btn.classList.toggle('out', !hit || hit.stock <= 0);
      });
    });
  }

  /* 图片切换 */
  root.querySelector('.gallery-thumbs').addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    $('#mainImg', root).src = btn.dataset.img;
    $$('.gallery-thumbs button', root).forEach(b => b.classList.toggle('on', b === btn));
  });

  /* 规格选择 */
  root.querySelectorAll('[data-spec]').forEach(box => {
    box.addEventListener('click', e => {
      const btn = e.target.closest('button[data-value]');
      if (!btn) return;
      const si = Number(box.dataset.spec);
      chosen[si].value = btn.dataset.value;
      $$('button[data-value]', box).forEach(b => b.classList.toggle('on', b === btn));
      refreshSku();
    });
  });

  /* 数量校验 */
  qtyInput.addEventListener('change', () => {
    const max = Number(qtyBox.dataset.max) || 1;
    qtyInput.value = Math.max(1, Math.min(max, Number(qtyInput.value) || 1));
  });

  /* 收藏 */
  $('#favBtn', root).onclick = async () => {
    if (!requireLogin(`#/product/${p.id}`)) return;
    try {
      const r = await api.toggleFavorite(p.id);
      $('#favBtn', root).classList.toggle('on', r.favorited);
      $('#favBtn', root).textContent = r.favorited ? '♥' : '♡';
      toast(r.favorited ? '已加入收藏' : '已取消收藏', 'ok');
    } catch (err) { toast(err.message, 'err'); }
  };

  /* 加购 */
  $('#addCart', root).onclick = async () => {
    const sku = currentSku();
    if (!sku) return toast('请选择商品规格', 'err');
    if (sku.stock <= 0) return toast('该规格已售罄，换个规格试试', 'err');
    if (!requireLogin(`#/product/${p.id}`)) return;
    try {
      const res = await api.addCart({ productId: p.id, skuId: sku.id, qty: Number(qtyInput.value) });
      toast(res.limited ? '库存有限，已按最大可购数量加入' : '已加入购物车', 'ok');
      refreshCartBadge();
    } catch (err) { toast(err.message, 'err'); }
  };

  /* 立即购买 */
  $('#buyNow', root).onclick = () => {
    const sku = currentSku();
    if (!sku || sku.stock <= 0) return toast('该规格已售罄', 'err');
    if (!requireLogin(`#/product/${p.id}`)) return;
    sessionStorage.removeItem('jy_client_token');
    const qty = Number(qtyInput.value);
    sessionStorage.setItem('jy_checkout', JSON.stringify({
      mode: 'direct',
      items: [{
        productId: p.id, skuId: sku.id, title: p.title, image: p.images[0],
        price: priceOf(sku), qty, spec: sku.spec
      }]
    }));
    location.hash = '#/checkout';
  };

  /* 详情 tab */
  const pane = $('#tabPane', root);
  const renderTab = (tab) => {
    if (tab === 'detail') {
      pane.innerHTML = `<div class="detail-block">
          <h3>商品介绍</h3><p>${esc(p.subtitle || '')}</p>
          <p>${esc(p.title)} 由 ${esc(p.shop)} 官方直供，出库前经过多道质检工序，包装完好送达。</p>
        </div>
        <div class="detail-block"><h3>服务承诺</h3>
          <ul class="promise-list">
            <li>正品保障：官方授权渠道供货，支持专柜验货</li>
            <li>极速退款：符合条件的订单提交后最快 1 分钟到账</li>
            <li>运费险：退换货运费由平台承担</li>
            <li>七天无理由：签收后 7 天内可申请退换</li>
          </ul>
        </div>
        <div class="detail-block"><h3>商品实拍</h3>
          <img src="${p.images[1] || p.images[0]}" alt="" style="width:100%;max-width:560px;border-radius:12px">
        </div>`;
    } else if (tab === 'params') {
      pane.innerHTML = `<table class="param-table">
        ${Object.entries(p.params || {}).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}
        <tr><th>商品编号</th><td>XG${String(p.id).padStart(6, '0')}</td></tr>
      </table>`;
    } else {
      const r = p.reviewStats;
      pane.innerHTML = `
        <div class="review-summary">
          <div><div class="score">${p.rating.toFixed(1)}</div><div class="sub">综合评分</div></div>
          <div class="bars">
            <div class="bar-line"><span>好评</span><span class="track"><i style="width:${r.good}%"></i></span><span>${r.good}%</span></div>
            <div class="bar-line"><span>中评</span><span class="track"><i style="width:${Math.max(0, 100 - r.good - 3)}%;background:#ffb020"></i></span><span>${Math.max(0, 100 - r.good - 3)}%</span></div>
            <div class="bar-line"><span>差评</span><span class="track"><i style="width:3%;background:#c9ced6"></i></span><span>3%</span></div>
          </div>
          <div><div style="font-size:13px;color:var(--text-2)">累计评价</div><div class="sub">${num(r.total)} 条${r.withImage ? ` · 有图 ${r.withImage}` : ''}</div></div>
        </div>
        ${p.reviews.map(v => `
          <div class="review-item">
            <div class="avatar">${esc(v.user_nickname.slice(0, 1))}</div>
            <div class="review-main">
              <div class="review-head">
                <b>${esc(v.user_nickname)}</b>${stars(v.rating)}
                <span style="margin-left:auto">${dt(v.created_at)}</span>
              </div>
              <div class="review-content">${esc(v.content)}</div>
              ${v.images?.length ? `<div class="review-imgs">${v.images.map(src =>
                `<img src="${src}" alt="买家晒图" loading="lazy" data-zoom="${src}">`).join('')}</div>` : ''}
              ${v.spec ? `<div class="review-spec">${esc(v.spec)}</div>` : ''}
            </div>
          </div>`).join('') || '<div class="empty"><p>暂无评价</p></div>'}`;
    }
  };
  renderTab('detail');

  // 评价晒图点击看大图：委托到 tabs 容器，切 tab 后依然有效
  root.querySelector('.detail-tabs').addEventListener('click', e => {
    const img = e.target.closest('img[data-zoom]');
    if (!img) return;
    lightbox(img.dataset.zoom, '买家晒图');
  });

  root.querySelector('.detail-tabs .heads').addEventListener('click', e => {
    const btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    $$('.detail-tabs .heads button', root).forEach(b => b.classList.toggle('on', b === btn));
    renderTab(btn.dataset.tab);
  });

  refreshSku();

  /* 秒杀倒计时 */
  if (p.seckill) {
    const stop = countdown(new Date(new Date().setHours(24, 0, 0, 0)).toISOString(), ({ text }) => {
      const el = document.getElementById('skCd');
      if (el) el.textContent = text;
    });
    return stop;
  }
}
