/**
 * 商品目录仓储：首页聚合、列表搜索、详情
 *
 * 列表查询的 where / 排序是动态拼的，但仍然集中在这里 ——
 * 换 MySQL 时只需要看这一个文件里的 SQL 方言。
 */
const { escapeLike } = require('../lib/http');
const { expandQuery } = require('../lib/search');

/* -------------------------------- 分类 -------------------------------- */

async function listCategories(ex) {
  return ex.prepare('SELECT * FROM categories ORDER BY sort').all();
}

async function categoryProductCount(ex, categoryId) {
  const row = await ex.prepare('SELECT COUNT(*) c FROM products WHERE category_id=? AND status=1').get(Number(categoryId));
  return Number(row?.c || 0);
}

async function categoryName(ex, categoryId) {
  const row = await ex.prepare('SELECT name FROM categories WHERE id=?').get(Number(categoryId));
  return row ? row.name : '';
}

/* ------------------------------ 首页聚合 ------------------------------ */

async function seckillProducts(ex, limit = 4) {
  return ex.prepare(`SELECT * FROM products
    WHERE status=1 AND seckill_price IS NOT NULL AND seckill_stock > seckill_sold
    ORDER BY (seckill_stock - seckill_sold) ASC LIMIT ?`).all(limit);
}

async function topSalesProducts(ex, limit = 12) {
  return ex.prepare('SELECT * FROM products WHERE status=1 ORDER BY sales DESC LIMIT ?').all(limit);
}

async function newestProducts(ex, limit = 8) {
  return ex.prepare('SELECT * FROM products WHERE status=1 ORDER BY created_at DESC LIMIT ?').all(limit);
}

async function relatedProducts(ex, categoryId, excludeId, limit = 4) {
  return ex.prepare('SELECT * FROM products WHERE category_id=? AND id<>? AND status=1 ORDER BY sales DESC LIMIT ?')
    .all(Number(categoryId), Number(excludeId), limit);
}

/* ------------------------------- 列表搜索 ------------------------------- */

const ORDER_BY = {
  relevance: 'COALESCE(st.hits,0) DESC, COALESCE(st.score,0) DESC, p.sales DESC',
  default: 'p.sales DESC, p.rating DESC',
  sales: 'p.sales DESC',
  price_asc: 'p.price ASC',
  price_desc: 'p.price DESC',
  new: 'p.created_at DESC',
  rating: 'p.rating DESC'
};

/**
 * 店铺主页数据：店铺名 → 简介、在售数、累计销量、评分、类目分布、热销 Top
 *
 * 店铺在库里的形态是「商品上的 shop 文本 + merchant_id」，没有独立的 storefront 表，
 * 所以这里以商品聚合为准；merchant 表只用来补充简介/图标。
 */
async function shopProfile(ex, name) {
  const qProducts = () => ex.prepare(`
    SELECT COUNT(*) total,
           COALESCE(SUM(sales),0) sales,
           COALESCE(SUM(stock),0) stock,
           COALESCE(AVG(NULLIF(rating,0)),0) rating,
           MIN(price) min_price,
           MAX(price) max_price
    FROM products WHERE shop=? AND status=1`).get(name);

  const qTop = () => ex.prepare(`
    SELECT * FROM products WHERE shop=? AND status=1 ORDER BY sales DESC LIMIT 4`).all(name);

  const qCats = () => ex.prepare(`
    SELECT c.id, c.name, COUNT(*) n FROM products p JOIN categories c ON c.id=p.category_id
    WHERE p.shop=? AND p.status=1 GROUP BY c.id, c.name ORDER BY n DESC`).all(name);

  const qMerchant = () => ex.prepare(`
    SELECT m.name, m.intro, m.logo FROM merchants m
    JOIN products p ON p.merchant_id=m.id
    WHERE p.shop=? LIMIT 1`).get(name);

  const [stat, top, cats, merchant] = await Promise.all([qProducts(), qTop(), qCats(), qMerchant()]);
  if (!stat || !Number(stat.total)) return null;

  return {
    name,
    intro: merchant?.intro || `${name} · 官方授权店铺，正品保障，48 小时内发货。`,
    logo: merchant?.logo || '🏪',
    stats: {
      products: Number(stat.total),
      sales: Number(stat.sales),
      stock: Number(stat.stock),
      rating: Math.round(Number(stat.rating) * 10) / 10,
      minPrice: Number(stat.min_price),
      maxPrice: Number(stat.max_price)
    },
    categories: cats.map(c => ({ id: c.id, name: c.name, count: Number(c.n) })),
    top
  };
}

async function searchProducts(ex, { category, q, sort = 'default', min, max, tag, shop, limit, offset }) {
  const where = ['p.status = 1'];
  const joinParams = [];
  const whereParams = [];
  let scoreJoin = '';
  let searched = false;

  if (q) {
    // 倒排索引打分：命中词数优先，其次权重（标题 > 副标题 > 店铺/类目）
    const terms = expandQuery(q).slice(0, 24);
    if (terms.length) {
      scoreJoin = `LEFT JOIN (
        SELECT product_id, COUNT(*) hits, SUM(weight) score
        FROM search_terms WHERE term IN (${terms.map(() => '?').join(',')})
        GROUP BY product_id
      ) st ON st.product_id = p.id`;
      joinParams.push(...terms);
      searched = true;
    }
    const like = `%${escapeLike(String(q).slice(0, 40))}%`;
    // MySQL 的 LIKE 默认把反斜杠当转义符，不需要 ESCAPE 子句
    // （SQLite 需要 ESCAPE '\'，但那个语法在 MySQL 里会因反斜杠转义而报错）
    where.push('(COALESCE(st.hits,0) > 0 OR p.title LIKE ? OR p.subtitle LIKE ? OR p.shop LIKE ?)');
    whereParams.push(like, like, like);
  }
  if (category) { where.push('p.category_id = ?'); whereParams.push(Number(category)); }
  if (min) { where.push('p.price >= ?'); whereParams.push(Number(min)); }
  if (max) { where.push('p.price <= ?'); whereParams.push(Number(max)); }
  if (tag) { where.push('p.tags LIKE ?'); whereParams.push(`%${escapeLike(String(tag))}%`); }
  // 店铺页：精确匹配店铺名，不能走关键词搜索 —— 否则搜「星耀官方旗舰店」会把别家带「星」的商品也带出来
  if (shop) { where.push('p.shop = ?'); whereParams.push(String(shop)); }

  const effectiveSort = (sort === 'default' || sort === 'relevance') && searched ? 'relevance' : sort;
  const orderBy = ORDER_BY[effectiveSort] || ORDER_BY.default;

  const cond = where.join(' AND ');
  const params = [...joinParams, ...whereParams];

  const total = Number((await ex.prepare(
    `SELECT COUNT(*) c FROM products p ${scoreJoin} WHERE ${cond}`
  ).get(...params)).c);

  const rows = await ex.prepare(
    `SELECT p.* FROM products p ${scoreJoin} WHERE ${cond} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
  ).all(...params, limit, offset);

  return { total, rows, sort: effectiveSort };
}

/* -------------------------------- 详情 -------------------------------- */

async function reviewsForProduct(ex, productId, limit = 20) {
  return ex.prepare('SELECT * FROM reviews WHERE product_id=? ORDER BY created_at DESC LIMIT ?')
    .all(Number(productId), limit);
}

async function findFavorite(ex, userId, productId) {
  return ex.prepare('SELECT id FROM favorites WHERE user_id=? AND product_id=?')
    .get(Number(userId), Number(productId));
}

module.exports = {
  listCategories, categoryProductCount, categoryName,
  seckillProducts, topSalesProducts, newestProducts, relatedProducts,
  searchProducts, shopProfile, reviewsForProduct, findFavorite, ORDER_BY
};
