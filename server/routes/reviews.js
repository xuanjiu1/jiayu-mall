/** 商品评价：仅已完成订单可评价，每件商品每单一次 */
const express = require('express');
const { ex, withTransaction } = require('../lib/tx');
const { auth } = require('../lib/auth');
const { ok, bad, wrap, cut } = require('../lib/http');
const { invalidate } = require('../lib/cache');
const { saveReviewImages, rejectMessage } = require('../lib/upload');
const repoReview = require('../repo/review');
const repoOrder = require('../repo/order');
const repoProduct = require('../repo/product');

const router = express.Router();

router.post('/', auth, wrap(async (req, res) => {
  const orderId = Number(req.body?.orderId);
  const productId = Number(req.body?.productId);
  const rating = Math.max(1, Math.min(5, Number(req.body?.rating) || 5));
  const content = cut(req.body?.content, 300);

  const order = await repoOrder.findByIdAndUser(ex, orderId, req.user.id);
  if (!order) return bad(res, '订单不存在', 404);
  if (order.status !== 'done') return bad(res, '订单完成后才能评价');

  const item = await repoReview.findOrderItem(ex, orderId, productId);
  if (!item) return bad(res, '该订单不包含此商品', 404);
  if (item.reviewed) return bad(res, '这件商品已经评价过啦');
  if (content.length < 5) return bad(res, '评价内容至少 5 个字');

  // 先落图片再开事务：写盘是慢操作，不该占着数据库事务和连接
  const upload = await saveReviewImages(req.body?.images);
  if (!upload.ok) return bad(res, rejectMessage(upload.reason));

  await withTransaction(async tx => {
    await repoReview.insert(tx, {
      productId, userId: req.user.id, orderId,
      nickname: req.user.nickname, rating, content,
      spec: item.spec || '', images: upload.urls,
      createdAt: new Date().toISOString()
    });
    await repoOrder.markReviewed(tx, item.id);
    // 评分重算也在同一事务内，保证评价与分数一致
    await repoProduct.refreshRating(tx, productId);
  });

  await invalidate('home');
  ok(res, { productId, rating, images: upload.urls }, '评价成功，感谢你的反馈');
}));

module.exports = router;
