/** 首页聚合 / 分类 / 商品列表与详情 */
const express = require('express');
const { ex } = require('../lib/tx');
const { ok, bad, wrap, cut } = require('../lib/http');
const { optionalUserId } = require('../lib/auth');
const { cachedAsync } = require('../lib/cache');
const { parseProduct, safeJson } = require('../lib/product');
const { expandQuery } = require('../lib/search');
const repo = require('../repo/catalog');
const repoProduct = require('../repo/product');
const seedData = require('../seed-data');

const router = express.Router();

router.get('/home', wrap(async (req, res) => {
  const data = await cachedAsync('home', 15000, async () => {
    const cats = await repo.listCategories(ex);
    const categories = await Promise.all(cats.map(async c => ({
      ...c,
      subs: JSON.parse(c.subs || '[]'),
      count: await repo.categoryProductCount(ex, c.id)
    })));

    const [seckillRows, recommend, fresh] = await Promise.all([
      repo.seckillProducts(ex, 5),
      repo.topSalesProducts(ex, 20),   // 20 = 5 列 ×4 排 / 2 列 ×10 排，两种网格都能整除
      repo.newestProducts(ex, 8)
    ]);

    return {
      banners: seedData.banners,
      categories,
      hotWords: ['手机', '羽绒服', '车厘子', '耳机', '跑鞋', '咖啡'],
      seckill: {
        endAt: new Date(new Date().setHours(24, 0, 0, 0)).toISOString(),
        items: seckillRows.map(parseProduct)
      },
      recommend: recommend.map(parseProduct),
      fresh: fresh.map(parseProduct)
    };
  });

  ok(res, data);
}));

router.get('/categories', wrap(async (req, res) => {
  const rows = await repo.listCategories(ex);
  ok(res, await Promise.all(rows.map(async c => ({
    ...c,
    subs: JSON.parse(c.subs || '[]'),
    count: await repo.categoryProductCount(ex, c.id)
  }))));
}));

router.get('/products', wrap(async (req, res) => {
  const { category, q, sort = 'default', min, max, tag, shop, page = 1, size = 12 } = req.query;

  const p = Math.max(1, Number(page) || 1);
  const s = Math.min(60, Math.max(1, Number(size) || 12));

  const { total, rows, sort: effectiveSort } = await repo.searchProducts(ex, {
    category, q, sort, min, max, tag,
    shop: shop ? cut(shop, 40) : '',
    limit: s, offset: (p - 1) * s
  });

  ok(res, {
    list: rows.map(parseProduct),
    total, page: p, size: s,
    pages: Math.ceil(total / s) || 1,
    sort: effectiveSort,
    facets: q ? { terms: expandQuery(q).length } : null
  });
}));

/**
 * 店铺主页。店铺名是中文，必须 decodeURIComponent；
 * 未找到返回 404 而不是空店铺 —— 空店铺页会让用户以为店铺被封了。
 */
router.get('/shops/:name', wrap(async (req, res) => {
  const name = cut(decodeURIComponent(req.params.name || ''), 64);
  if (!name) return bad(res, '店铺名不能为空');

  const profile = await repo.shopProfile(ex, name);
  if (!profile) return bad(res, '店铺不存在或已下线', 404);

  ok(res, { ...profile, top: profile.top.map(parseProduct) });
}));

router.get('/products/:id', wrap(async (req, res) => {
  const row = await repoProduct.findById(ex, req.params.id);
  if (!row) return bad(res, '商品不存在', 404);

  const product = parseProduct(row);
  const skuRows = await repoProduct.listSkus(ex, row.id);
  const skus = skuRows.map(s => ({
    id: s.id, spec: s.spec, code: s.sku_code,
    attrs: JSON.parse(s.attrs || '{}'),
    price: s.price, stock: s.stock
  }));

  const skuStock = skus.reduce((n, s) => n + s.stock, 0);
  product.stockLeft = product.seckill && product.seckill.stock > 0 ? product.seckill.stock : skuStock;
  product.soldOut = skuStock <= 0;
  product.priceRange = skus.length
    ? { min: Math.min(...skus.map(s => s.price)), max: Math.max(...skus.map(s => s.price)) }
    : { min: row.price, max: row.price };

  const [reviews, relatedRows, name] = await Promise.all([
    repo.reviewsForProduct(ex, row.id, 20),
    repo.relatedProducts(ex, row.category_id, row.id, 4),
    repo.categoryName(ex, row.category_id)
  ]);

  const uid = optionalUserId(req);
  const favorited = uid ? !!(await repo.findFavorite(ex, uid, row.id)) : false;

  // images 是 TEXT 里的 JSON，不解析前端会拿到字符串；withImage 也要按真实数据算
  const reviewList = reviews.map(r => ({ ...r, images: safeJson(r.images, []) }));
  const good = reviewList.filter(r => r.rating >= 4).length;
  const withImage = reviewList.filter(r => r.images.length > 0).length;

  ok(res, {
    ...product,
    favorited,
    skus,
    categoryName: name || '',
    reviews: reviewList,
    reviewStats: {
      total: row.rating_count,
      good: reviewList.length ? Math.round((good / reviewList.length) * 100) : 100,
      withImage
    },
    related: relatedRows.map(parseProduct)
  });
}));

module.exports = router;
