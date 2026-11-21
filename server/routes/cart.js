/** 购物车（按 SKU 维度） */
const express = require('express');
const { ex } = require('../lib/tx');
const { auth } = require('../lib/auth');
const { ok, bad, wrap, priceOrder } = require('../lib/http');
const { MAX_ITEM_QTY } = require('../lib/constants');
const { invalidate } = require('../lib/cache');
const repo = require('../repo/cart');
const repoProduct = require('../repo/product');
const repoUser = require('../repo/user');

const router = express.Router();
router.use(auth);

/** 找到购物车条目对应的 SKU：优先 sku_id，其次用规格文本回退 */
async function resolveSku(row) {
  if (row.sku_id) {
    const byId = await repoProduct.findSkuById(ex, row.sku_id);
    if (byId) return byId;
  }
  return repoProduct.findSkuBySpec(ex, row.product_id, row.spec);
}

async function cartPayload(userId) {
  const rows = await repo.listWithProduct(ex, userId);

  const items = await Promise.all(rows.map(async r => {
    const sku = await resolveSku(r);
    const seckillLeft = Math.max(0, (r.seckill_stock || 0) - (r.seckill_sold || 0));
    const useSeckill = !!r.seckill_price && seckillLeft > 0;
    const offline = r.status !== 1;
    const stock = sku ? sku.stock : r.stock;
    const invalid = offline || stock <= 0;

    return {
      id: r.id, productId: r.product_id, skuId: sku ? sku.id : null,
      spec: sku ? sku.spec : r.spec,
      qty: r.qty, checked: !!r.checked && !invalid, invalid, offline,
      title: r.title, image: JSON.parse(r.images || '[]')[0], shop: r.shop,
      price: useSeckill ? r.seckill_price : (sku ? sku.price : r.price),
      originalPrice: r.original_price,
      stock: useSeckill ? Math.min(stock, seckillLeft) : stock,
      tags: JSON.parse(r.tags || '[]').slice(0, 1)
    };
  }));

  const valid = items.filter(i => !i.invalid);
  const checked = valid.filter(i => i.checked);
  const goodsAmount = checked.reduce((s, i) => s + i.price * i.qty, 0);
  const sum = priceOrder(goodsAmount);

  return {
    items,
    summary: {
      count: items.reduce((s, i) => s + i.qty, 0),
      checkedCount: checked.reduce((s, i) => s + i.qty, 0),
      goodsAmount: sum.goods,
      discount: sum.discount,
      freight: checked.length ? sum.freight : 0,
      payAmount: checked.length ? sum.pay : 0
    }
  };
}

router.get('/', wrap(async (req, res) => ok(res, await cartPayload(req.user.id))));

router.post('/', wrap(async (req, res) => {
  const productId = Number(req.body?.productId);
  const skuId = req.body?.skuId ? Number(req.body.skuId) : null;
  const qty = Math.max(1, Math.min(MAX_ITEM_QTY, Number(req.body?.qty) || 1));

  const p = await repoProduct.findActiveById(ex, productId);
  if (!p) return bad(res, '商品不存在或已下架');

  // 有 SKU 时以 SKU 为准：规格、价格、库存都看 SKU 维度
  const sku = skuId
    ? await repoProduct.findSkuById(ex, skuId)
    : await repoProduct.findSkuBySpec(ex, productId, req.body?.spec);

  if (!sku || sku.product_id !== p.id) return bad(res, '请选择有效的商品规格');
  if (sku.stock <= 0) return bad(res, '该规格已售罄，换个规格试试');

  const exist = await repo.findByProductSpec(ex, req.user.id, p.id, sku.spec);
  const wanted = (exist ? exist.qty : 0) + qty;
  const nextQty = Math.min(sku.stock, wanted);

  if (exist) {
    await repo.updateQty(ex, exist.id, nextQty, sku.id);
  } else {
    await repo.insert(ex, {
      userId: req.user.id, productId: p.id, skuId: sku.id,
      spec: sku.spec, qty: nextQty, createdAt: new Date().toISOString()
    });
  }

  const count = await repo.countQty(ex, req.user.id);
  ok(res, { count, qty: nextQty, limited: nextQty < wanted }, '已加入购物车');
}));

router.patch('/:id', wrap(async (req, res) => {
  const item = await repo.findByIdAndUser(ex, Number(req.params.id), req.user.id);
  if (!item) return bad(res, '购物车条目不存在', 404);

  const sku = await resolveSku(item);
  const max = Math.min(MAX_ITEM_QTY, sku ? sku.stock : MAX_ITEM_QTY);
  const { qty, checked } = req.body || {};

  if (qty !== undefined) {
    const n = Math.max(1, Math.min(max || 1, Number(qty) || 1));
    await repo.setQty(ex, item.id, n);
  }
  if (checked !== undefined) await repo.setChecked(ex, item.id, checked);
  ok(res);
}));

router.delete('/:id', wrap(async (req, res) => {
  await repo.remove(ex, Number(req.params.id), req.user.id);
  ok(res);
}));

router.post('/check-all', wrap(async (req, res) => {
  await repo.checkAll(ex, req.user.id, req.body?.checked);
  ok(res);
}));

/** 移入收藏 */
router.post('/:id/favorite', wrap(async (req, res) => {
  const item = await repo.findByIdAndUser(ex, Number(req.params.id), req.user.id);
  if (!item) return bad(res, '购物车条目不存在', 404);

  const existFav = await repoUser.findFavorite(ex, req.user.id, item.product_id);
  if (!existFav) {
    await repoUser.addFavorite(ex, req.user.id, item.product_id, new Date().toISOString());
  }
  await repo.remove(ex, item.id, req.user.id);
  await invalidate('home');
  ok(res, { favorited: true }, '已移入收藏');
}));

module.exports = router;
module.exports.cartPayload = cartPayload;
