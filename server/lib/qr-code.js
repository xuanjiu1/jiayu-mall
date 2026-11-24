/**
 * 零依赖二维码编码器（Byte 模式 · ECC M · 版本 1~10）
 *
 * 为什么自己写、不装 qrcode 包：
 *   1. 项目只有 express / mysql2 / redis 三个依赖，加一个只为画二维码的包，
 *      要连带改 package-lock 和 Docker 构建层，成本高于实现本身
 *   2. 容器可离线部署，前端不引 CDN —— 和图形验证码手绘 SVG 是同一个取舍
 *   3. 扫码登录的二维码内容固定（一个 URL），只需要覆盖版本 1~10 就够，
 *      不需要支持汉字混合模式、结构化追加这些冷门特性
 *
 * 不支持的：Kanji 模式、ECI、结构化追加、版本 11 以上。
 * 超过 213 字节的文本会直接抛错，而不是悄悄生成一个扫不出来的码。
 *
 * 算法参考 ISO/IEC 18004，实现顺序：
 *   UTF-8 字节 → 数据码字 → 分块 RS 纠错 → 交织 → 矩阵放置 → 掩码择优 → SVG
 */

/* ------------------------------ GF(256) 伽罗华域 ------------------------------ */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);

(function initGF() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;    // 本原多项式 x^8+x^4+x^3+x^2+1
  }
  // 表扩到 512：乘法要查 LOG[a]+LOG[b]，最大 508，不做取模判断更快
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

const gmul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function polyMul(a, b) {
  const out = new Array(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i++) {
    if (!a[i]) continue;
    for (let j = 0; j < b.length; j++) out[i + j] ^= gmul(a[i], b[j]);
  }
  return out;
}

/** 生成多项式 g(x) = ∏(x - α^i)，GF(2) 下减等于加 */
function genPoly(degree) {
  let g = [1];
  for (let i = 0; i < degree; i++) g = polyMul(g, [1, EXP[i]]);
  return g;
}

/** 对一个数据块算 ecLen 个纠错码字（余数法） */
function rsEncode(bytes, ecLen) {
  const gen = genPoly(ecLen);
  const buf = bytes.concat(new Array(ecLen).fill(0));
  for (let i = 0; i < bytes.length; i++) {
    const factor = buf[i];
    if (!factor) continue;
    for (let j = 0; j < gen.length; j++) buf[i + j] ^= gmul(gen[j], factor);
  }
  return buf.slice(bytes.length);
}

/* -------------------------------- 版本参数表 -------------------------------- */

/**
 * ECC M 的 RS 分块表：[每块纠错码字数, [[块数, 每块数据码字数], ...]]
 * 数据来自 ISO/IEC 18004 表 9。写死是刻意的——这些数字是标准的一部分，不会变。
 */
const RS_BLOCKS = {
  1: { ec: 10, blocks: [[1, 16]] },
  2: { ec: 16, blocks: [[1, 28]] },
  3: { ec: 26, blocks: [[1, 44]] },
  4: { ec: 18, blocks: [[2, 32]] },
  5: { ec: 24, blocks: [[2, 43]] },
  6: { ec: 16, blocks: [[4, 27]] },
  7: { ec: 18, blocks: [[4, 31]] },
  8: { ec: 22, blocks: [[2, 38], [2, 39]] },
  9: { ec: 22, blocks: [[3, 36], [2, 37]] },
  10: { ec: 26, blocks: [[4, 43], [1, 44]] }
};

/** Byte 模式可容纳的字节数（ECC M） */
const CAPACITY = { 1: 14, 2: 26, 3: 42, 4: 62, 5: 84, 6: 106, 7: 122, 8: 152, 9: 180, 10: 213 };

/** 对齐图案中心坐标（版本 1 没有） */
const ALIGN_POS = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
  6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
};

const MAX_VERSION = 10;

/* -------------------------------- 数据编码 -------------------------------- */

function pickVersion(byteLength) {
  for (let v = 1; v <= MAX_VERSION; v++) {
    if (byteLength <= CAPACITY[v]) return v;
  }
  throw new Error(`二维码内容过长：${byteLength} 字节，最多支持 ${CAPACITY[MAX_VERSION]} 字节`);
}

/**
 * 编码成最终码字序列（数据块交织 + 纠错块交织）
 */
function encodeCodewords(bytes, version) {
  const spec = RS_BLOCKS[version];
  const totalData = spec.blocks.reduce((sum, [n, d]) => sum + n * d, 0);

  const bits = [];
  const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };

  push(0b0100, 4);                                  // Byte 模式标识
  push(bytes.length, version >= 10 ? 16 : 8);       // 字符计数（v10 起 16 位）
  bytes.forEach(b => push(b, 8));

  const cap = totalData * 8;
  // 终止符最多 4 个 0，不够就少放
  for (let i = 0; i < 4 && bits.length < cap; i++) bits.push(0);
  // 补齐到整字节
  while (bits.length % 8) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    data.push(b);
  }
  // 标准填充码字交替 0xEC / 0x11
  for (let i = 0; data.length < totalData; i++) data.push(i % 2 === 0 ? 0xec : 0x11);

  // 分块算纠错
  const dataBlocks = [];
  const ecBlocks = [];
  let off = 0;
  for (const [count, dlen] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const chunk = data.slice(off, off + dlen);
      off += dlen;
      dataBlocks.push(chunk);
      ecBlocks.push(rsEncode(chunk, spec.ec));
    }
  }

  // 交织：先按列取所有数据块，再按列取所有纠错块
  const out = [];
  const maxDataLen = Math.max(...dataBlocks.map(b => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const b of dataBlocks) if (i < b.length) out.push(b[i]);
  }
  for (let i = 0; i < spec.ec; i++) {
    for (const b of ecBlocks) out.push(b[i]);
  }
  return out;
}

/* -------------------------------- 矩阵构建 -------------------------------- */

/** 8 种掩码，返回 true 表示该格需要翻转 */
const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r, c) => r % 2 === 0,
  (r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

function blank(size) {
  return Array.from({ length: size }, () => new Array(size).fill(null));
}

/** 定位图案 7×7 + 外圈分隔符（1 格白边） */
function placeFinder(m, row, col) {
  const size = m.length;
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      const rr = row + r;
      const cc = col + c;
      if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
      const inCore = r >= 0 && r <= 6 && c >= 0 && c <= 6;
      const onRing = r === 0 || r === 6 || c === 0 || c === 6;
      const inCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      m[rr][cc] = inCore && (onRing || inCenter) ? 1 : 0;
    }
  }
}

function placeTiming(m) {
  const size = m.length;
  for (let i = 8; i < size - 8; i++) {
    const bit = i % 2 === 0 ? 1 : 0;
    m[6][i] = bit;
    m[i][6] = bit;
  }
}

function placeAlignment(m, version) {
  const pos = ALIGN_POS[version];
  if (!pos.length) return;
  const last = pos[pos.length - 1];
  for (const r of pos) {
    for (const c of pos) {
      // 与三个定位图案重叠的位置要跳过
      if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const ring = Math.max(Math.abs(dr), Math.abs(dc));
          m[r + dr][c + dc] = ring === 1 ? 0 : 1;   // 外框黑、次圈白、中心黑
        }
      }
    }
  }
}

/** 格式信息：5 位数据（2 位纠错等级 + 3 位掩码）经 BCH(15,5) 后异或 0x5412 */
function placeFormat(m, mask) {
  const size = m.length;
  const data = (0b00 << 3) | mask;              // ECC M = 0b00
  let bch = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((bch >>> i) & 1) bch ^= 0x537 << (i - 10);
  }
  const bits = ((data << 10) | bch) ^ 0x5412;

  for (let i = 0; i < 15; i++) {
    const bit = (bits >>> i) & 1;
    // 左上竖排（跳过第 6 行时序）
    if (i < 6) m[i][8] = bit;
    else if (i < 8) m[i + 1][8] = bit;
    else m[size - 15 + i][8] = bit;
    // 左上横排（跳过第 6 列时序）
    if (i < 8) m[8][size - i - 1] = bit;
    else if (i < 9) m[8][15 - i] = bit;
    else m[8][14 - i] = bit;
  }
  m[size - 8][8] = 1;                            // 固定的暗模块
}

/** 版本信息：仅版本 ≥7 需要，BCH(18,6)，生成多项式 0x1F25 */
function placeVersion(m, version) {
  if (version < 7) return;
  const size = m.length;
  let bch = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((bch >>> i) & 1) bch ^= 0x1f25 << (i - 12);
  }
  const bits = (version << 12) | bch;
  for (let i = 0; i < 18; i++) {
    const bit = (bits >>> i) & 1;
    m[Math.floor(i / 3)][(i % 3) + size - 11] = bit;
    m[(i % 3) + size - 11][Math.floor(i / 3)] = bit;
  }
}

/** 数据填充：从右下角起，两列一组蛇形向上，跳过功能区与第 6 列 */
function placeData(m, codewords, mask) {
  const size = m.length;
  const maskFn = MASKS[mask];
  let byteIndex = 0;
  let bitIndex = 7;
  let row = size - 1;
  let dir = -1;                                  // -1 向上，+1 向下

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;                        // 第 6 列是竖直时序图案，整列跳过
    for (;;) {
      for (let c = 0; c < 2; c++) {
        const cc = col - c;
        if (m[row][cc] !== null) continue;
        let bit = 0;
        if (byteIndex < codewords.length) bit = (codewords[byteIndex] >>> bitIndex) & 1;
        if (maskFn(row, cc)) bit ^= 1;
        m[row][cc] = bit;
        bitIndex--;
        if (bitIndex < 0) { byteIndex++; bitIndex = 7; }
      }
      row += dir;
      if (row < 0 || row >= size) { row -= dir; dir = -dir; break; }
    }
  }
}

/* -------------------------------- 掩码评分 -------------------------------- */

function penalty(m) {
  const size = m.length;
  let score = 0;

  // 规则 1：同色连续 ≥5，罚 3 + (长度-5)
  const runScore = len => (len >= 5 ? 3 + (len - 5) : 0);
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (m[r][c] === m[r][c - 1]) run++;
      else { score += runScore(run); run = 1; }
    }
    score += runScore(run);
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (m[r][c] === m[r - 1][c]) run++;
      else { score += runScore(run); run = 1; }
    }
    score += runScore(run);
  }

  // 规则 2：2×2 同色块，每块罚 3
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  }

  // 规则 3：出现类似定位图案的 1:1:3:1:1 序列，每个罚 40
  const P1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const P2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matchAt = (get, start) => {
    let a = true;
    let b = true;
    for (let k = 0; k < 11; k++) {
      const v = get(start + k);
      if (v !== P1[k]) a = false;
      if (v !== P2[k]) b = false;
      if (!a && !b) return false;
    }
    return a || b;
  };
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      if (matchAt(i => m[r][i], c)) score += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r <= size - 11; r++) {
      if (matchAt(i => m[i][c], r)) score += 40;
    }
  }

  // 规则 4：暗色占比每偏离 50% 达 5%，罚 10
  // 取整方式要和标准一致：k = |ceil(pct/5) - 10|。
  // 用 floor(|pct-50|/5) 在 pct>50 时会少算一档，导致选出与标准不同的掩码。
  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (m[r][c]) dark++;
  const pct = (dark * 100) / (size * size);
  score += Math.abs(Math.ceil(pct / 5) - 10) * 10;

  return score;
}

/* --------------------------------- 对外接口 --------------------------------- */

function buildMatrix(version, codewords, mask) {
  const size = 17 + 4 * version;
  const m = blank(size);
  placeFinder(m, 0, 0);
  placeFinder(m, 0, size - 7);
  placeFinder(m, size - 7, 0);
  placeTiming(m);
  placeAlignment(m, version);
  placeFormat(m, mask);
  placeVersion(m, version);
  placeData(m, codewords, mask);
  return m;
}

/**
 * 编码文本为二维码矩阵
 * @param {string} text
 * @param {{version?:number, mask?:number}} opts
 *   version 固定版本（默认按长度自适应）；mask 固定掩码（默认 8 选 1 择优，主要给测试用）
 * @returns {{version:number, size:number, mask:number, matrix:number[][]}}
 */
function encode(text, { version, mask: fixedMask } = {}) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  const v = version || pickVersion(bytes.length);
  if (v < 1 || v > MAX_VERSION) throw new Error('不支持的二维码版本');
  if (bytes.length > CAPACITY[v]) throw new Error('内容超出所选版本容量');

  const codewords = encodeCodewords(bytes, v);

  if (fixedMask != null) {
    if (fixedMask < 0 || fixedMask > 7) throw new Error('掩码必须是 0~7');
    const matrix = buildMatrix(v, codewords, fixedMask);
    return { version: v, size: matrix.length, mask: fixedMask, matrix };
  }

  // 8 种掩码全试一遍，取罚分最低的（避免大面积同色块导致识别率下降）
  let best = { mask: 0, score: Infinity, matrix: null };
  for (let m = 0; m < 8; m++) {
    const matrix = buildMatrix(v, codewords, m);
    const score = penalty(matrix);
    if (score < best.score) best = { mask: m, score, matrix };
  }

  return { version: v, size: best.matrix.length, mask: best.mask, matrix: best.matrix };
}

/**
 * 矩阵转 SVG。
 * 用 path 拼所有黑块而不是 rect 循环：同样的图案，DOM 节点数少两个数量级。
 */
function toSvg(matrix, { scale = 8, margin = 4, dark = '#000', light = '#fff' } = {}) {
  const size = matrix.length;
  const dim = (size + margin * 2) * scale;
  let path = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!matrix[r][c]) continue;
      path += `M${(c + margin) * scale} ${(r + margin) * scale}h${scale}v${scale}h-${scale}z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" `
    + `viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="登录二维码">`
    + `<rect width="${dim}" height="${dim}" fill="${light}"/>`
    + `<path d="${path}" fill="${dark}"/></svg>`;
}

/** 一步到位：文本 → SVG */
function svgOf(text, opts = {}) {
  return toSvg(encode(text, opts).matrix, opts);
}

module.exports = {
  encode,
  toSvg,
  svgOf,
  CAPACITY,
  MAX_VERSION,
  // 导出给单测用
  pickVersion,
  encodeCodewords,
  penalty
};
