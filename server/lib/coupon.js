/**
 * 优惠券领域逻辑
 * 规则：
 *  1. 满减券 threshold：满足门槛后直接减 value；
 *  2. 折扣券 discount：按适用金额打 value 折（0.9 = 9 折）；
 *  3. 券有适用范围（全场 / 类目 / 单品），门槛与抵扣都只算适用部分金额；
 *  4. 平台满减与优惠券可叠加，但总优惠不超过商品金额；
 *  5. 每单只能用一张，取消/超时自动退回。
 *
 * 分层：
 *  - view / eligibleAmount / discountOf 是纯函数（不碰数据库），单元测试直接覆盖
 *  - 其余函数接收 ex（执行器），事务内调用时传事务连接
 */
const { round, AppError } = require('./http');
const repo = require('../repo/coupon');

/** 券的展示结构 */
function view(row) {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    value: row.value,
    minAmount: row.min_amount,
    scope: row.scope,
    scopeId: row.scope_id,
    total: row.total,
    claimed: row.claimed,
    left: Math.max(0, row.total - row.claimed),
    perUser: row.per_user,
    startAt: row.start_at,
    endAt: row.end_at,
    description: row.description,
    status: row.status,
    active: row.status === 1 && new Date(row.start_at) <= new Date() && new Date(row.end_at) >= new Date()
  };
}

/** 券适用的商品金额（items 需含 product.category_id / product.id / price / qty） */
function eligibleAmount(coupon, items) {
  const pick = it => {
    if (coupon.scope === 'category') return it.product.category_id === coupon.scope_id;
    if (coupon.scope === 'product') return it.product.id === coupon.scope_id;
    return true;
  };
  return round(items.filter(pick).reduce((s, it) => s + it.price * it.qty, 0));
}

/** 计算券的抵扣金额 */
function discountOf(coupon, eligible) {
  if (eligible <= 0) return 0;
  if (coupon.type === 'discount') return round(eligible * (1 - Number(coupon.value)));
  return round(Math.min(Number(coupon.value), eligible));
}

/** 当前用户在某篮子下可用的券（含不可用原因，便于前端置灰） */
async function listForBasket(ex, userId, items) {
  const rows = await repo.listForBasket(ex, userId);

  const list = rows.map(r => {
    const cp = view(r);
    const eligible = eligibleAmount(r, items);
    let usable = true;
    let reason = '';

    if (r.uc_status === 'used') { usable = false; reason = '已使用'; }
    else if (r.uc_status === 'expired' || new Date(r.end_at) < new Date()) { usable = false; reason = '已过期'; }
    else if (!cp.active) { usable = false; reason = '未在有效期内'; }
    else if (eligible + 1e-9 < Number(r.min_amount)) {
      usable = false;
      reason = eligible > 0
        ? `还差 ¥${round(Number(r.min_amount) - eligible)}`
        : '本单无适用商品';
    }

    return { ...cp, userCouponId: r.uc_id, eligible, usable, reason, discount: usable ? discountOf(r, eligible) : 0 };
  });

  return list.sort((a, b) => (Number(b.usable) - Number(a.usable)) || (b.discount - a.discount));
}

/** 下单时校验并计算抵扣金额（真正的占用在 markUsed 里） */
async function consume(ex, userId, userCouponId, items) {
  if (!userCouponId) return { discount: 0, userCouponId: null, title: '' };

  const row = await repo.findUserCoupon(ex, userCouponId, userId);
  if (!row) throw new AppError('优惠券不存在');
  if (row.uc_status !== 'unused') throw new AppError('该优惠券已使用或已失效');

  const cp = view(row);
  if (!cp.active) throw new AppError('该优惠券不在有效期内');

  const eligible = eligibleAmount(row, items);
  if (eligible + 1e-9 < Number(row.min_amount)) {
    throw new AppError(`本单未达到该券使用门槛（需满 ¥${row.min_amount}）`);
  }

  return { discount: discountOf(row, eligible), userCouponId: row.uc_id, title: row.title };
}

async function markUsed(ex, userCouponId, orderId) {
  if (!userCouponId) return 0;
  return repo.markUsed(ex, userCouponId, orderId, new Date().toISOString());
}

/** 取消 / 全退时把券退回 */
async function release(ex, orderId) {
  return repo.releaseByOrder(ex, orderId);
}

module.exports = { view, eligibleAmount, discountOf, listForBasket, consume, markUsed, release };
