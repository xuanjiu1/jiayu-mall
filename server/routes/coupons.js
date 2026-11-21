/** 优惠券：券中心 / 我的券 / 领取 */
const express = require('express');
const { ex, withTransaction } = require('../lib/tx');
const { auth, optionalUserId } = require('../lib/auth');
const { ok, bad, wrap, round } = require('../lib/http');
const { view } = require('../lib/coupon');
const repo = require('../repo/coupon');

const router = express.Router();

/** 券中心：可领取的券（登录后返回是否已领） */
router.get('/', wrap(async (req, res) => {
  const uid = optionalUserId(req);
  const rows = await repo.listActive(ex);
  const mine = uid ? new Set(await repo.claimedCouponIds(ex, uid)) : new Set();

  ok(res, rows.map(r => ({
    ...view(r),
    claimed: mine.has(r.id),
    soldOut: r.claimed >= r.total
  })));
}));

/** 我的券包 */
router.get('/mine', auth, wrap(async (req, res) => {
  const status = req.query.status || 'unused';
  const rows = await repo.listUserCoupons(ex, req.user.id);

  const list = rows.map(r => ({
    ...view(r),
    userCouponId: r.uc_id,
    ucStatus: r.uc_status,
    claimedAt: r.claimed_at,
    usedAt: r.used_at,
    orderId: r.order_id,
    expired: r.uc_status === 'expired' || new Date(r.end_at) < new Date()
  }));

  const filtered = status === 'all'
    ? list
    : list.filter(c => (status === 'unused' ? c.ucStatus === 'unused' && !c.expired : c.ucStatus === status));

  ok(res, {
    list: filtered,
    counts: {
      unused: list.filter(c => c.ucStatus === 'unused' && !c.expired).length,
      used: list.filter(c => c.ucStatus === 'used').length,
      expired: list.filter(c => c.ucStatus === 'expired' || c.expired).length
    }
  });
}));

/** 领券 */
router.post('/:id/claim', auth, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const c = await repo.findActiveById(ex, id);
  if (!c) return bad(res, '优惠券不存在', 404);
  if (new Date(c.end_at) < new Date()) return bad(res, '优惠券已过期');
  if (c.claimed >= c.total) return bad(res, '优惠券已被领完');

  if (await repo.findUserCouponRow(ex, req.user.id, id)) return bad(res, '你已经领过这张券了');

  try {
    await withTransaction(async tx => {
      // 条件更新防超发：changes=0 说明刚好被别人领完
      if ((await repo.takeQuota(tx, id)) === 0) throw new Error('EMPTY');
      await repo.insertUserCoupon(tx, req.user.id, id, new Date().toISOString());
    });
  } catch (err) {
    if (err.message === 'EMPTY') return bad(res, '优惠券已被领完');
    if (String(err.message).includes('UNIQUE')) return bad(res, '你已经领过这张券了');
    throw err;
  }

  ok(res, { couponId: id, title: c.title }, '领取成功，可在「我的优惠券」查看');
}));

/** 券面额展示辅助（前端也可自行格式化，这里保持一致口径） */
router.get('/:id', wrap(async (req, res) => {
  const c = await repo.findById(ex, req.params.id);
  if (!c) return bad(res, '优惠券不存在', 404);
  ok(res, { ...view(c), faceValue: c.type === 'discount' ? round((1 - c.value) * 100) : c.value });
}));

module.exports = router;
