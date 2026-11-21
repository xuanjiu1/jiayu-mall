/**
 * 轻量中文搜索：2-gram 倒排索引 + 同义词扩展
 * 解决 LIKE 全表扫描无法处理「降噪耳机」匹配「主动降噪蓝牙耳机」的问题
 */
const { withTransaction, ex } = require('./tx');
const repoProduct = require('../repo/product');

/** 同义词 / 近义词扩展（可继续补充） */
const SYNONYMS = {
  手机: ['5g', '手机', '智能机'],
  笔记本: ['笔记本', '电脑', '轻薄本'],
  电脑: ['电脑', '笔记本', '办公'],
  耳机: ['耳机', '降噪', '蓝牙'],
  降噪: ['降噪', '耳机'],
  鞋: ['鞋', '跑鞋', '运动鞋'],
  羽绒服: ['羽绒服', '羽绒', '保暖'],
  咖啡: ['咖啡', '挂耳', '冷萃'],
  苹果: ['苹果', '水果', '生鲜'],
  零食: ['零食', '食品', '生鲜'],
  口红: ['口红', '彩妆', '唇'],
  电视: ['电视', '智屏', '影音'],
  冰箱: ['冰箱', '家电'],
  露营: ['露营', '户外', '帐篷'],
  玩具: ['玩具', '积木', '益智'],
  书: ['书', '图书', '图书文娱']
};

const STOP_GRAMS = new Set(['的', '了', '和', '与', '款', '式', '一个', '我们']);

/**
 * 切词：
 *  - 英文/数字按整词
 *  - 中文按 2-gram（同时保留单字，用于「鞋」这类单字查询）
 */
function tokenize(text, { singles = false } = {}) {
  const clean = String(text || '')
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ')
    .trim();
  const out = new Set();

  for (const seg of clean.split(' ').filter(Boolean)) {
    if (/^[a-z0-9]+$/.test(seg)) {
      if (seg.length >= 2) out.add(seg);
      continue;
    }
    if (seg.length === 1) { out.add(seg); continue; }
    for (let i = 0; i + 2 <= seg.length; i++) {
      const g = seg.slice(i, i + 2);
      if (!STOP_GRAMS.has(g)) out.add(g);
    }
    // 单字仅在建索引时保留（权重会被压到最低），查询时不使用，避免「机」匹配一大片
    if (singles && seg.length <= 4) for (const ch of seg) out.add(ch);
  }
  return [...out];
}

/** 查询扩展：原文 + 同义词（不做单字扩展） */
function expandQuery(keyword) {
  const raw = String(keyword || '').trim().toLowerCase();
  const terms = new Set(tokenize(raw));

  // 单字查询（如「鞋」）需要单字匹配
  if (raw.length === 1) terms.add(raw);

  for (const [key, list] of Object.entries(SYNONYMS)) {
    if (raw.includes(key)) {
      list.forEach(word => tokenize(word).forEach(t => { if (t.length > 1) terms.add(t); }));
    }
  }
  return [...terms];
}

/** 重建某个商品的索引（必须在事务内调用，避免删了旧词还没写新词的空窗） */
async function indexProduct(tx, productId) {
  const p = await tx.prepare('SELECT * FROM products WHERE id=?').get(Number(productId));
  if (!p) return 0;

  const cat = await tx.prepare('SELECT name FROM categories WHERE id=?').get(p.category_id);
  const tags = (() => { try { return JSON.parse(p.tags || '[]').join(' '); } catch { return ''; } })();

  const sources = [
    { text: p.title, weight: 5 },
    { text: p.subtitle, weight: 3 },
    { text: p.shop, weight: 2 },
    { text: cat ? cat.name : '', weight: 2 },
    { text: tags, weight: 1 }
  ];

  const best = new Map();
  for (const s of sources) {
    for (const term of tokenize(s.text, { singles: true })) {
      // 单字权重压到 1，避免「机」这类字把无关商品顶上来
      const w = term.length === 1 ? 1 : s.weight;
      best.set(term, Math.max(best.get(term) || 0, w));
    }
  }

  await tx.prepare('DELETE FROM search_terms WHERE product_id=?').run(p.id);
  for (const [term, weight] of best) {
    await tx.prepare('REPLACE INTO search_terms (product_id,term,weight) VALUES (?,?,?)')
      .run(p.id, term, weight);
  }
  return best.size;
}

/** 单独重建一个商品（后台改商品后调用） */
async function refreshProduct(productId) {
  return withTransaction(tx => indexProduct(tx, productId));
}

/** 全量重建（启动时按需调用） */
async function rebuildAll() {
  const ids = await repoProduct.listAllIds(ex);
  await withTransaction(async tx => {
    await tx.prepare('DELETE FROM search_terms').run();
    for (const id of ids) await indexProduct(tx, id);
  });
  return ids.length;
}

/** 确保索引与商品数量一致，否则重建 */
async function ensureIndex() {
  const products = await repoProduct.countAll(ex);
  const indexed = await repoProduct.countIndexed(ex);
  if (products !== indexed) return rebuildAll();
  return 0;
}

module.exports = { tokenize, expandQuery, indexProduct, refreshProduct, rebuildAll, ensureIndex, SYNONYMS };
