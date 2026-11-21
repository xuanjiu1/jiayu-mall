/** 收藏 */
const express = require('express');
const { ex } = require('../lib/tx');
const { auth } = require('../lib/auth');
const { ok, bad, wrap } = require('../lib/http');
const { invalidate } = require('../lib/cache');
const { parseProduct } = require('../lib/product');
const repo = require('../repo/user');

const router = express.Router();
router.use(auth);

router.get('/', wrap(async (req, res) => {
  const rows = await repo.listFavorites(ex, req.user.id);
  ok(res, rows.map(parseProduct));
}));

/** 切换收藏（已收藏则取消） */
router.post('/:productId', wrap(async (req, res) => {
  const pid = Number(req.params.productId);
  if (!(await repo.productExists(ex, pid))) return bad(res, '商品不存在', 404);

  const exist = await repo.findFavorite(ex, req.user.id, pid);
  if (exist) {
    await repo.removeFavorite(ex, exist.id);
    await invalidate('home');
    return ok(res, { favorited: false }, '已取消收藏');
  }

  await repo.addFavorite(ex, req.user.id, pid, new Date().toISOString());
  await invalidate('home');
  ok(res, { favorited: true }, '收藏成功');
}));

module.exports = router;
