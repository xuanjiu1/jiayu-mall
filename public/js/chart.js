/**
 * 通用成交趋势图（零依赖手绘 SVG）
 *
 * 商家端「经营分析」和平台端「数据报表」用的是同一套图，
 * 所以抽成一个模块 —— 之前两边各写一份，改了一家忘了另一家，
 * 于是商家端修好了、平台端还是那根被拉变形的折线。
 *
 * 这里解决的几个具体问题：
 *   1. viewBox 宽高 = 容器真实像素（1:1 绘制），不用 preserveAspectRatio="none" 硬拉。
 *      否则容器一宽，文字横向变胖、圆点变椭圆、线宽忽粗忽细。
 *   2. 有 Y 轴：1/2/2.5/5×10ⁿ 的整刻度 + 万/亿缩写，格子数能直接读。
 *   3. 折线走单调三次插值（Fritsch–Carlson），平滑但不会冲出零点。
 *   4. 悬停：折线给竖向指示线 + 实心点，柱状给高亮 + 其余柱淡出，都有浮层。
 *   5. 图形跟着数据量走：≤10 个点用柱状（7 天只有 6 段线，铺满整幅就是一根
 *      又长又平的斜线，图很大、信息很少），>10 个点才用折线，高度也随点数收放。
 */

let chartSeq = 0;

const num = (v, dft = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : dft;
};

/** 把最大值抬到「好看的刻度」上：1/2/2.5/5 × 10ⁿ 为一格，返回 { max, step } */
function niceScale(rawMax, ticks = 4) {
  if (!(rawMax > 0)) return { max: ticks, step: 1 };
  const rough = rawMax / ticks;
  const exp = Math.pow(10, Math.floor(Math.log10(rough)));
  const f = rough / exp;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
  return { max: step * ticks, step };
}

/** 坐标轴数字：金额用「万/亿」缩写，否则太长的数字会把左侧留白吃掉 */
function axisText(v, unit) {
  const n = num(v);
  const cut = (x, d = 1) => String(Number(x.toFixed(d)));
  const body = n >= 1e8 ? `${cut(n / 1e8)}亿`
    : n >= 1e4 ? `${cut(n / 1e4, n >= 1e5 ? 0 : 1)}万`
      : cut(n, n % 1 ? 1 : 0);
  return unit === '¥' ? `¥${body}` : body;
}

/**
 * 单调三次插值 → 一段 path。
 * 每段用两个控制点，斜率做单调性约束，保证曲线始终落在相邻两点之间。
 */
function smoothPath(pts) {
  const n = pts.length;
  if (!n) return '';
  if (n === 1) return `M ${pts[0][0]} ${pts[0][1]}`;
  if (n === 2) return `M ${pts[0][0]} ${pts[0][1]} L ${pts[1][0]} ${pts[1][1]}`;

  const dx = [];
  const m = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1][0] - pts[i][0] || 1e-6;
    m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i];
  }

  const t = new Array(n);
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (m[i - 1] * m[i] <= 0) {
      t[i] = 0;                                  // 拐点处拉平，避免过冲
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      t[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
    }
  }

  let d = `M ${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    const c1x = pts[i][0] + h;
    const c1y = pts[i][1] + t[i] * h;
    const c2x = pts[i + 1][0] - h;
    const c2y = pts[i + 1][1] - t[i + 1] * h;
    d += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)},`
      + ` ${pts[i + 1][0].toFixed(2)} ${pts[i + 1][1].toFixed(2)}`;
  }
  return d;
}

/** 图表高度跟着数据量和屏宽走：点少别占太高，点多别挤太扁 */
function chartHeightFor(n, w) {
  if (w < 640) return n <= 10 ? 176 : 220;
  if (n <= 10) return 236;
  if (n <= 14) return 252;
  return 300;
}

/** 图表外壳：SVG 由 mountTrendChart 按真实宽度画进去，这里只给容器 */
export function trendChartBox() {
  return `<div class="trend-chart">
    <div class="trend-tip" hidden></div>
  </div>`;
}

/**
 * 把趋势数据画进容器，并在尺寸变化时重画。
 * 用 ResizeObserver 而不是 window.resize：面板折叠、侧栏收起也会改变宽度。
 */
export function mountTrendChart(box, trend, { valueKey = 'amount', unit = '¥' } = {}) {
  if (!box || !trend.length) return;
  const tip = box.querySelector('.trend-tip');
  const id = `tf${++chartSeq}`;
  let lastW = 0;

  function draw() {
    const w = Math.round(box.clientWidth || 0);
    if (w < 80) return;                       // 还没布局完，等下一次观察

    const n = trend.length;
    const barMode = n <= 10;
    const h = chartHeightFor(n, w);

    const padL = w < 640 ? 46 : 62;
    const padR = w < 640 ? 12 : 20;
    const padT = barMode ? 26 : 14;           // 柱状要在柱顶留出数值标签的位置
    const padB = w < 640 ? 26 : 32;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;

    const values = trend.map(t => num(t[valueKey]));
    const peak = Math.max(...values, 0);
    const flat = peak <= 0;                   // 整段都是 0：只留网格，别标 ¥0~¥4 这种傻刻度
    const { max, step } = niceScale(flat ? 0 : peak * 1.12, 4);
    const yOf = v => padT + innerH - (num(v) / max) * innerH;
    const xOf = i => (n > 1 ? padL + (innerW * i) / (n - 1) : padL + innerW / 2);

    /* --- 横向网格 + Y 轴刻度：4 格，格子值相等，方便心算 --- */
    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const v = step * i;
      const y = yOf(v);
      grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" `
        + `stroke="currentColor" stroke-opacity="${i === 0 ? '.16' : '.07'}" stroke-width="1"/>`;
      grid += `<text x="${padL - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="${w < 640 ? 11 : 12}" `
        + `fill="currentColor" fill-opacity=".45">${flat ? '' : axisText(v, unit)}</text>`;
    }

    /* --- X 轴：柱状每根都标；折线按宽度抽稀，末尾一定是最后一天 --- */
    const xLabels = barMode
      ? values.map((v, i) => `<text x="${(padL + (innerW / n) * (i + 0.5)).toFixed(1)}" y="${h - 8}" `
        + `text-anchor="middle" font-size="${w < 640 ? 10 : 11}" fill="currentColor" fill-opacity=".42">`
        + `${trend[i].date.slice(5)}</text>`).join('')
      : (() => {
        const want = w < 480 ? 3 : w < 760 ? 4 : 6;
        const gap = Math.max(1, Math.ceil((n - 1) / Math.max(1, want - 1)));
        const idx = [];
        for (let i = 0; i < n; i += gap) idx.push(i);
        if (idx[idx.length - 1] !== n - 1) {
          if (n - 1 - idx[idx.length - 1] < gap * 0.6) idx.pop();   // 太挤就不标倒数第二个
          idx.push(n - 1);
        }
        return idx.map((i, k) => {
          const anchor = k === 0 ? 'start' : (k === idx.length - 1 ? 'end' : 'middle');
          return `<text x="${xOf(i).toFixed(1)}" y="${h - 8}" text-anchor="${anchor}" font-size="${w < 640 ? 11 : 12}" `
            + `fill="currentColor" fill-opacity=".42">${trend[i].date.slice(5)}</text>`;
        }).join('');
      })();

    /* --- 主体：柱状 / 折线 --- */
    let marks = '';
    if (barMode) {
      const slot = innerW / n;
      const bw = Math.min(w < 640 ? 26 : 56, slot * 0.54);
      const topLabels = [];
      marks = values.map((v, i) => {
        const cx = padL + slot * (i + 0.5);
        const bh = Math.max(2, (num(v) / max) * innerH);
        const x = cx - bw / 2;
        const y = padT + innerH - bh;
        const r = Math.min(5, bw / 2, bh);

        if (num(v) > 0) {
          topLabels.push(`<text x="${cx.toFixed(1)}" y="${(y - 8).toFixed(1)}" text-anchor="middle" `
            + `font-size="${w < 640 ? 10 : 11}" fill="currentColor" fill-opacity=".5">${axisText(v, unit)}</text>`);
        }

        // 只圆上面两个角，柱子才站得稳
        const d = `M ${x.toFixed(1)} ${(y + bh).toFixed(1)}`
          + ` L ${x.toFixed(1)} ${(y + r).toFixed(1)}`
          + ` Q ${x.toFixed(1)} ${y.toFixed(1)} ${(x + r).toFixed(1)} ${y.toFixed(1)}`
          + ` L ${(x + bw - r).toFixed(1)} ${y.toFixed(1)}`
          + ` Q ${(x + bw).toFixed(1)} ${y.toFixed(1)} ${(x + bw).toFixed(1)} ${(y + r).toFixed(1)}`
          + ` L ${(x + bw).toFixed(1)} ${(y + bh).toFixed(1)} Z`;
        return `<path class="trend-bar" d="${d}" fill="url(#${id}-bar)"/>`;
      }).join('');
      marks += topLabels.join('');
    } else {
      const pts = values.map((v, i) => [xOf(i), yOf(v)]);
      const line = smoothPath(pts);
      const area = `${line} L ${pts[n - 1][0].toFixed(2)} ${(padT + innerH).toFixed(2)} `
        + `L ${pts[0][0].toFixed(2)} ${(padT + innerH).toFixed(2)} Z`;

      /* 只在点数不多时打点：31 个点以上每点都画会糊成一条粗线 */
      const dots = n <= 31
        ? pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${w < 640 ? 2.4 : 3}" `
          + `fill="#fff" stroke="var(--primary)" stroke-width="1.8"/>`).join('')
        : '';

      marks = `
        <path d="${area}" fill="url(#${id})"/>
        <path d="${line}" fill="none" stroke="var(--primary)" stroke-width="2.4"
              stroke-linejoin="round" stroke-linecap="round"/>
        ${dots}`;
    }

    box.querySelector('svg')?.remove();
    box.insertAdjacentHTML('afterbegin', `
      <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img"
           aria-label="成交趋势" style="display:block">
        <defs>
          <linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--primary)" stop-opacity=".22"/>
            <stop offset="70%" stop-color="var(--primary)" stop-opacity=".05"/>
            <stop offset="100%" stop-color="var(--primary)" stop-opacity="0"/>
          </linearGradient>
          <linearGradient id="${id}-bar" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--primary)" stop-opacity=".95"/>
            <stop offset="100%" stop-color="var(--primary)" stop-opacity=".45"/>
          </linearGradient>
        </defs>
        ${grid}
        ${marks}
        ${barMode ? '' : `
        <g class="trend-focus" opacity="0">
          <line y1="${padT}" y2="${(padT + innerH).toFixed(1)}" stroke="var(--primary)"
                stroke-opacity=".35" stroke-width="1" stroke-dasharray="3 3"/>
          <circle r="${w < 640 ? 4 : 5}" fill="var(--primary)" stroke="#fff" stroke-width="2"/>
        </g>`}
        <rect class="trend-hit" x="${padL}" y="${padT}" width="${innerW}" height="${innerH}"
              fill="transparent" style="cursor:${barMode ? 'pointer' : 'crosshair'}"/>
        ${xLabels}
      </svg>`);

    lastW = w;

    /* --- 悬停：柱状按「落进哪一格」，折线按最近的点 --- */
    const svg = box.querySelector('svg');
    const focus = svg.querySelector('.trend-focus');
    const focusLine = focus?.querySelector('line');
    const focusDot = focus?.querySelector('circle');
    const hit = svg.querySelector('.trend-hit');
    const bars = [...svg.querySelectorAll('.trend-bar')];

    const move = e => {
      const rect = svg.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * w;
      const slotW = barMode ? innerW / n : innerW / Math.max(1, n - 1);
      let i = barMode ? Math.floor((x - padL) / slotW) : Math.round((x - padL) / slotW);
      i = Math.max(0, Math.min(n - 1, i));

      const px = barMode ? padL + slotW * (i + 0.5) : xOf(i);
      const py = yOf(values[i]);

      if (barMode) {
        bars.forEach((b, k) => b.setAttribute('opacity', k === i ? '1' : '.45'));
      } else if (focus) {
        focusLine.setAttribute('x1', px.toFixed(1));
        focusLine.setAttribute('x2', px.toFixed(1));
        focusDot.setAttribute('cx', px.toFixed(1));
        focusDot.setAttribute('cy', py.toFixed(1));
        focus.setAttribute('opacity', '1');
      }

      if (tip) {
        const val = unit === '¥'
          ? `¥${num(values[i]).toLocaleString('zh-CN')}`
          : `${num(values[i]).toLocaleString('zh-CN')} 单`;
        tip.innerHTML = `<i>${trend[i].date}</i><b>${val}</b>`;
        tip.hidden = false;
        const tw = tip.offsetWidth || 110;
        // 贴近右边缘时浮层翻到左边，避免被面板裁掉
        const left = Math.min(Math.max(6, (px / w) * box.clientWidth - tw / 2), box.clientWidth - tw - 6);
        tip.style.left = `${left}px`;
        tip.style.top = `${Math.max(0, (py / h) * (box.clientHeight || h) - 58)}px`;
      }
    };

    const leave = () => {
      if (focus) focus.setAttribute('opacity', '0');
      bars.forEach(b => b.setAttribute('opacity', '1'));
      if (tip) tip.hidden = true;
    };

    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerleave', leave);
    hit.addEventListener('pointerdown', move);
  }

  draw();
  const ro = new ResizeObserver(() => {
    if (!document.body.contains(box)) { ro.disconnect(); return; }
    if (Math.abs(box.clientWidth - lastW) > 1) draw();
  });
  ro.observe(box);
}
