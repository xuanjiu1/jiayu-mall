/* 通用 UI 工具：价格、轻提示、弹窗、商品卡、倒计时 */
import { auth, api } from './api.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(str = '') {
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 价格拆分：12.9 -> { int: '12', dec: '.90' } */
export function priceParts(n) {
  const num = Number(n) || 0;
  const fixed = Number.isInteger(num) ? String(num) : num.toFixed(2);
  const [int, dec] = fixed.split('.');
  return { int, dec: dec ? `.${dec}` : '' };
}

export function money(n) {
  const { int, dec } = priceParts(n);
  return `¥${int}${dec}`;
}

export function num(n) {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return String(n);
}

/** 本地时间格式化：dt(iso) → 2026-11-10；dt(iso, true) → 2026-11-10 23:26 */
export function dt(iso, withTime = false) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
    (withTime ? ` ${p(d.getHours())}:${p(d.getMinutes())}` : '');
}

export function toast(message, type = '') {
  const root = document.getElementById('toastRoot');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `${type === 'ok' ? '✓' : type === 'err' ? '!' : 'ℹ'} <span>${esc(message)}</span>`;
  root.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s, transform .25s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(-8px)';
    setTimeout(() => el.remove(), 260);
  }, 2200);
}

/** 通用弹窗：{ title, body(html), footer(html), onMount(el, close) } */
export function modal({ title, body, footer = '', onMount, width }) {
  const root = document.getElementById('modalRoot');
  const mask = document.createElement('div');
  mask.className = 'modal-mask';
  mask.innerHTML = `
    <div class="modal" style="${width ? `width:min(${width}px,100%)` : ''}">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="x" aria-label="关闭">✕</button></div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;
  root.appendChild(mask);
  const close = () => {
    // 必须解绑：只在按 Esc 时移除的话，每开关一次弹窗就多留一个监听器
    document.removeEventListener('keydown', onKey);
    mask.style.opacity = '0';
    setTimeout(() => mask.remove(), 180);
  };
  function onKey(e) {
    if (e.key === 'Escape') close();
  }

  mask.querySelector('.x').onclick = close;
  mask.addEventListener('click', e => { if (e.target === mask) close(); });
  document.addEventListener('keydown', onKey);
  onMount?.(mask, close);
  return close;
}

export function confirmDialog({ title = '提示', message = '', okText = '确定', onOk }) {
  modal({
    title, width: 420,
    body: `<p style="color:var(--text-2);line-height:1.9;padding-bottom:6px">${esc(message)}</p>`,
    footer: `<button class="btn btn-plain btn-sm" data-cancel>取消</button><button class="btn btn-primary btn-sm" data-ok>${esc(okText)}</button>`,
    onMount(el, close) {
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-ok]').onclick = async () => { close(); await onOk?.(); };
    }
  });
}

/**
 * 列表用小图：卡片最多 260px 宽，900px 原图纯属浪费。
 * 命名约定 p{id}-1.jpg → p{id}-t.jpg，由 scripts/prepare-product-images.py 生成。
 */
const thumbOf = src => String(src || '').replace(/-1\.jpg$/, '-t.jpg');
export { thumbOf };

/**
 * 图片压缩：读文件 → canvas 缩放 → JPEG data URL
 *
 * 在客户端压比在服务端压划算：上传体积小一个数量级（手机原图 3~8MB → 200KB），
 * 服务端也不用装 sharp/libvips 这类带原生依赖的库。
 * 白底填充是必须的：PNG 的透明区域转 JPEG 会变成黑块。
 */
export function compressImage(file, { maxSize = 1200, quality = 0.82 } = {}) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) {
      return reject(new Error('只支持 JPG / PNG / WebP 图片'));
    }
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片读取失败，换一张试试')); };
    img.src = url;
  });
}

/** 点击看大图（评价晒图、参数图都用它） */
export function lightbox(src, alt = '') {
  const el = document.createElement('div');
  el.className = 'lightbox';
  el.innerHTML = `<img src="${esc(src)}" alt="${esc(alt)}"><button class="lightbox-close" aria-label="关闭">✕</button>`;
  document.body.appendChild(el);

  const close = () => {
    el.classList.remove('on');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => el.remove(), 220);
  };
  const onKey = e => { if (e.key === 'Escape') close(); };

  el.addEventListener('click', e => {
    if (e.target === el || e.target.classList.contains('lightbox-close')) close();
  });
  document.addEventListener('keydown', onKey);
  requestAnimationFrame(() => el.classList.add('on'));
}

/** 商品卡 */
export function productCard(p, { seckill = false, index = 0 } = {}) {
  const price = priceParts(seckill && p.seckill ? p.seckill.price : p.finalPrice ?? p.price);
  const orig = seckill && p.seckill ? p.price : p.originalPrice;
  const tags = (p.tags || []).slice(0, 2)
    .map(t => `<span class="p-tag ${t === '自营' ? '' : 'gray'}">${esc(t)}</span>`).join('');
  const progress = seckill && p.seckill
    ? (() => {
        const pct = Math.min(98, Math.round((p.seckill.sold / Math.max(1, p.seckill.sold + p.seckill.stock)) * 100));
        return `<div class="seckill-progress">
          <div class="bar"><i style="width:${pct}%"></i></div>
          <div class="txt"><span>已抢 ${pct}%</span><span>剩 ${p.seckill.stock} 件</span></div>
        </div>`;
      })()
    : '';

  const rating = Number(p.rating || 0);
  const sold = Number(p.sales || 0);

  return `
  <a class="p-card ${seckill ? 'seckill-card-item' : ''}" href="#/product/${p.id}" style="animation-delay:${index * 18}ms">
    <div class="p-thumb">
      <img src="${thumbOf(p.images?.[0])}" alt="${esc(p.title)}" loading="lazy">
      <div class="p-tags">${seckill ? '<span class="seckill-flag">限时秒杀</span>' : tags}</div>
    </div>
    <div class="p-body">
      <div class="p-price">
        <span class="cur">¥</span><span class="num">${price.int}<i>${price.dec}</i></span>
        ${orig ? `<del>¥${Number(orig).toFixed(Number.isInteger(orig) ? 0 : 2)}</del>` : ''}
        <span class="p-sold">${num(sold)}人付款</span>
      </div>
      <div class="p-title clamp-2">${esc(p.title)}</div>
      <div class="p-service">
        <span>包邮</span><span>七天无理由</span>${(p.tags || []).includes('次日达') ? '<span>次日达</span>' : ''}
      </div>
      ${progress}
      <div class="p-meta">
        <span class="shop">🏪 ${esc(p.shop || '')}</span>
        <span class="rating">${rating > 0 ? `★ ${rating.toFixed(1)}` : ''}</span>
      </div>
    </div>
  </a>`;
}

export function skeletonGrid(count = 10) {
  return `<div class="product-grid">${Array.from({ length: count }, () => `
    <div class="sk-card"><div class="sk-img skeleton"></div>
      <div class="sk-line skeleton" style="width:50%"></div>
      <div class="sk-line skeleton"></div>
      <div class="sk-line skeleton" style="width:70%"></div>
    </div>`).join('')}</div>`;
}

export function emptyState({ icon = '📦', text = '这里空空如也', action = '' } = {}) {
  return `<div class="empty"><div class="ico">${icon}</div><p>${esc(text)}</p>${action}</div>`;
}

export function stars(rating) {
  const full = Math.round(rating);
  return `<span class="stars">${'★'.repeat(full)}${'☆'.repeat(5 - full)}</span>`;
}

/** 倒计时：target 为 ISO 字符串 */
export function countdown(target, onTick) {
  const end = new Date(target).getTime();
  const tick = () => {
    let left = Math.max(0, end - Date.now());
    const h = Math.floor(left / 36e5);
    const m = Math.floor((left % 36e5) / 6e4);
    const s = Math.floor((left % 6e4) / 1000);
    onTick({ h, m, s, text: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`, done: left === 0 });
    if (left === 0) clearInterval(timer);
  };
  tick();
  const timer = setInterval(tick, 1000);
  return () => clearInterval(timer);
}

/** 数量步进器（需配合 data-qty 容器使用） */
/**
 * 数量控件的「− / ＋」。
 *
 * 这里必须做「同一个 root 只绑一次」：
 * 购物车把 main 当 root 传进来，而路由切换只替换 main 的子节点、main 本身不销毁，
 * 每进一次购物车就 addEventListener 一次 —— 进过两回之后点一下「＋」会加 2，
 * 用户看到的就是「数量默认 +2」。
 *
 * 不用委托到 document：商品详情页有自己的 step 处理，
 * 全局再绑一次会和它叠加，详情页也会变成 +2。
 */
const qtyBoundRoots = new WeakSet();

export function bindQty(root) {
  if (!root || qtyBoundRoots.has(root)) return;
  qtyBoundRoots.add(root);

  root.addEventListener('click', e => {
    const btn = e.target.closest('[data-step]');
    if (!btn) return;
    const box = btn.closest('[data-qty]');
    const input = box.querySelector('input');
    const min = Number(box.dataset.min || 1);
    const max = Number(box.dataset.max || 99);
    const next = Math.max(min, Math.min(max, Number(input.value || 1) + Number(btn.dataset.step)));
    input.value = next;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** 未登录拦截，返回 true 表示已登录 */
export function requireLogin(redirect = location.hash) {
  if (auth.isLogin) return true;
  location.hash = `#/login?redirect=${encodeURIComponent(redirect)}`;
  toast('请先登录后继续', 'err');
  return false;
}

/** 刷新头部购物车角标 */
export async function refreshCartBadge() {
  const badge = document.getElementById('cartBadge');
  if (!badge) return;
  if (!auth.isLogin) { badge.hidden = true; return; }
  try {
    const { summary } = await api.cart();
    badge.textContent = summary.count > 99 ? '99+' : summary.count;
    badge.hidden = summary.count === 0;
  } catch { badge.hidden = true; }
}
