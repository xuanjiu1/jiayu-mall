/**
 * 兜底：生成 SVG 商品图 / 轮播图（无实拍图时使用）
 *
 * 现在商品图是 public/img/products 下的实拍 jpg（p{id}-1/2/3/t.jpg），
 * seed 会优先用 jpg；只有缺图时才回退到这里生成的 SVG，再没有则退回 /img/ph.svg 动态占位。
 * 保留这个脚本是为了「clone 下来没有图片资源也能跑起来」。
 *
 * 运行：npm run images
 */
const fs = require('fs');
const path = require('path');
const { products, banners } = require('../server/seed-data');

const OUT_PRODUCTS = path.join(__dirname, '..', 'public', 'img', 'products');
const OUT_BANNERS = path.join(__dirname, '..', 'public', 'img', 'banners');
[OUT_PRODUCTS, OUT_BANNERS].forEach(d => fs.existsSync(d) || fs.mkdirSync(d, { recursive: true }));

const hsl = (h, s, l) => `hsl(${h} ${s}% ${l}%)`;

function productSvg(p, variant) {
  const h = p.hue;
  const angle = [135, 45, 160][variant - 1];
  const cx = [400, 520, 300][variant - 1];
  const cy = [360, 430, 330][variant - 1];
  const r = [300, 340, 280][variant - 1];
  const emojiSize = [360, 400, 320][variant - 1];
  const rot = [-8, 6, 0][variant - 1];

  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1" gradientTransform="rotate(${angle} .5 .5)">
      <stop offset="0%" stop-color="${hsl(h, 78, 97)}"/>
      <stop offset="55%" stop-color="${hsl(h, 62, 92)}"/>
      <stop offset="100%" stop-color="${hsl(h, 55, 86)}"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="45%" r="55%">
      <stop offset="0%" stop-color="hsl(${h} 90% 99%)" stop-opacity=".95"/>
      <stop offset="100%" stop-color="hsl(${h} 70% 92%)" stop-opacity="0"/>
    </radialGradient>
    <filter id="soft" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="18"/>
    </filter>
  </defs>
  <rect width="800" height="800" fill="url(#bg)"/>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#glow)"/>
  <g opacity=".28" stroke="${hsl(h, 60, 70)}" stroke-width="1.2">
    ${Array.from({ length: 10 }, (_, i) => `<line x1="0" y1="${i * 80}" x2="800" y2="${i * 80}"/>`).join('')}
    ${Array.from({ length: 10 }, (_, i) => `<line x1="${i * 80}" y1="0" x2="${i * 80}" y2="800"/>`).join('')}
  </g>
  <circle cx="${cx}" cy="${cy + 150}" r="120" fill="${hsl(h, 45, 68)}" opacity=".35" filter="url(#soft)"/>
  <text x="${cx}" y="${cy + 60}" font-size="${emojiSize}" text-anchor="middle"
        transform="rotate(${rot} ${cx} ${cy})"
        font-family="Segoe UI Emoji, Apple Color Emoji, Noto Color Emoji, sans-serif">${p.emoji}</text>
  <circle cx="120" cy="120" r="46" fill="#ffffff" opacity=".55"/>
  <circle cx="120" cy="120" r="26" fill="${hsl(h, 65, 62)}" opacity=".55"/>
  <rect x="640" y="660" width="120" height="8" rx="4" fill="${hsl(h, 45, 55)}" opacity=".35"/>
</svg>`;
}

function bannerSvg(b, idx) {
  const h = b.hue;
  const shapes = [
    `<circle cx="820" cy="120" r="170" fill="#ffffff" opacity=".14"/>
     <circle cx="930" cy="400" r="130" fill="#ffffff" opacity=".1"/>
     <rect x="700" y="250" width="210" height="210" rx="46" fill="#ffffff" opacity=".12"/>`,
    `<rect x="760" y="-70" width="250" height="250" rx="62" fill="#ffffff" opacity=".13" transform="rotate(18 885 55)"/>
     <circle cx="900" cy="400" r="160" fill="#ffffff" opacity=".1"/>
     <circle cx="700" cy="420" r="62" fill="#ffffff" opacity=".12"/>`,
    `<circle cx="800" cy="380" r="210" fill="#ffffff" opacity=".12"/>
     <circle cx="960" cy="110" r="110" fill="#ffffff" opacity=".14"/>
     <rect x="700" y="60" width="120" height="120" rx="30" fill="#ffffff" opacity=".1"/>`
  ][idx];

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="560" viewBox="0 0 1000 560">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${hsl(h, 82, 58)}"/>
      <stop offset="55%" stop-color="${hsl(h, 78, 48)}"/>
      <stop offset="100%" stop-color="${hsl(h + 14, 72, 38)}"/>
    </linearGradient>
  </defs>
  <rect width="1000" height="560" fill="url(#bg)"/>
  ${shapes}
  <g opacity=".14" stroke="#ffffff" stroke-width="1">
    ${Array.from({ length: 14 }, (_, i) => `<line x1="0" y1="${i * 40}" x2="1000" y2="${i * 40}"/>`).join('')}
  </g>
  <text x="64" y="210" font-size="60" font-weight="800" fill="#ffffff"
        font-family="'Microsoft YaHei', 'PingFang SC', sans-serif">${b.title}</text>
  <text x="66" y="266" font-size="23" fill="#ffffff" opacity=".92"
        font-family="'Microsoft YaHei', 'PingFang SC', sans-serif">${b.subtitle}</text>
  <rect x="64" y="316" width="180" height="54" rx="27" fill="#ffffff"/>
  <text x="154" y="352" font-size="23" font-weight="700" fill="${hsl(h, 78, 44)}" text-anchor="middle"
        font-family="'Microsoft YaHei', 'PingFang SC', sans-serif">${b.cta}</text>
</svg>`;
}

let n = 0;
for (const p of products) {
  for (let v = 1; v <= 3; v++) {
    fs.writeFileSync(path.join(OUT_PRODUCTS, `p${p.id}-${v}.svg`), productSvg(p, v), 'utf8');
    n++;
  }
}
banners.forEach((b, i) => fs.writeFileSync(path.join(OUT_BANNERS, `b${b.id}.svg`), bannerSvg(b, i), 'utf8'));

console.log(`[images] 生成商品图 ${n} 张、轮播图 ${banners.length} 张`);
