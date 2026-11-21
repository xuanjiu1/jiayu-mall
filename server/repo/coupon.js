/**
 * 优惠券仓储
 */

/* -------------------------------- 券模板 -------------------------------- */

async function listActive(ex) {
  return ex.prepare('SELECT * FROM coupons WHERE status=1 ORDER BY min_amount ASC, id ASC').all();
}

async function listAll(ex) {
  return ex.prepare('SELECT * FROM coupons ORDER BY status DESC, id DESC').all();
}

async function findActiveById(ex, id) {
  return ex.prepare('SELECT * FROM coupons WHERE id=? AND status=1').get(Number(id));
}

async function findById(ex, id) {
  return ex.prepare('SELECT * FROM coupons WHERE id=?').get(Number(id));
}

/**
 * 原子占用一个领取名额。
 * 返回 0 表示已领完 —— 用条件更新而不是「先查再改」，否则并发下会超发。
 */
async function takeQuota(ex, id) {
  const info = await ex.prepare('UPDATE coupons SET claimed = claimed + 1 WHERE id=? AND claimed < total').run(Number(id));
  return Number(info.changes);
}

async function insertCoupon(ex, c) {
  const info = await ex.prepare(`INSERT INTO coupons
    (title,type,value,min_amount,scope,scope_id,total,claimed,per_user,start_at,end_at,status,description)
    VALUES (?,?,?,?,?,?,?,0,?,?,?,1,?)`).run(
    c.title, c.type, c.value, c.minAmount, c.scope, c.scopeId,
    c.total, c.perUser, c.startAt, c.endAt, c.description
  );
  return Number(info.lastInsertRowid);
}

async function updateSettings(ex, id, { status, total, endAt }) {
  const info = await ex.prepare('UPDATE coupons SET status=?, total=?, end_at=? WHERE id=?')
    .run(status, total, endAt, Number(id));
  return Number(info.changes);
}

/* ------------------------------- 用户券 ------------------------------- */

async function listUserCoupons(ex, userId) {
  return ex.prepare(`
    SELECT uc.id AS uc_id, uc.status AS uc_status, uc.claimed_at, uc.used_at, uc.order_id, c.*
    FROM user_coupons uc JOIN coupons c ON c.id = uc.coupon_id
    WHERE uc.user_id = ? ORDER BY uc.id DESC`).all(Number(userId));
}

/** 下单结算用：带上用户券状态 */
async function listForBasket(ex, userId) {
  return ex.prepare(`
    SELECT uc.id AS uc_id, uc.status AS uc_status, uc.used_at, c.*
    FROM user_coupons uc JOIN coupons c ON c.id = uc.coupon_id
    WHERE uc.user_id = ? ORDER BY uc.id DESC`).all(Number(userId));
}

async function findUserCoupon(ex, userCouponId, userId) {
  return ex.prepare(`
    SELECT uc.id AS uc_id, uc.status AS uc_status, c.*
    FROM user_coupons uc JOIN coupons c ON c.id = uc.coupon_id
    WHERE uc.id = ? AND uc.user_id = ?`).get(Number(userCouponId), Number(userId));
}

async function claimedCouponIds(ex, userId) {
  const rows = await ex.prepare('SELECT coupon_id FROM user_coupons WHERE user_id=?').all(Number(userId));
  return rows.map(r => r.coupon_id);
}

async function findUserCouponRow(ex, userId, couponId) {
  return ex.prepare('SELECT id FROM user_coupons WHERE user_id=? AND coupon_id=?')
    .get(Number(userId), Number(couponId));
}

async function insertUserCoupon(ex, userId, couponId, claimedAt) {
  const info = await ex.prepare('INSERT INTO user_coupons (user_id,coupon_id,status,claimed_at) VALUES (?,?,?,?)')
    .run(Number(userId), Number(couponId), 'unused', claimedAt);
  return Number(info.lastInsertRowid);
}

async function markUsed(ex, userCouponId, orderId, usedAt) {
  const info = await ex.prepare("UPDATE user_coupons SET status='used', order_id=?, used_at=? WHERE id=?")
    .run(Number(orderId), usedAt, Number(userCouponId));
  return Number(info.changes);
}

/** 取消 / 全退时把券退回 */
async function releaseByOrder(ex, orderId) {
  const uc = await ex.prepare("SELECT id FROM user_coupons WHERE order_id=? AND status='used'").get(Number(orderId));
  if (!uc) return 0;
  await ex.prepare("UPDATE user_coupons SET status='unused', order_id=NULL, used_at=NULL WHERE id=?").run(uc.id);
  return 1;
}

/** 后台统计：某张券的核销量与领取人数 */
async function statsUsed(ex, couponId) {
  return Number(ex.prepare("SELECT COUNT(*) c FROM user_coupons WHERE coupon_id=? AND status='used'")
    .get(Number(couponId)).c);
}

async function statsClaimed(ex, couponId) {
  return Number(ex.prepare('SELECT COUNT(*) c FROM user_coupons WHERE coupon_id=?')
    .get(Number(couponId)).c);
}

module.exports = {
  listActive, listAll, findActiveById, findById,
  takeQuota, insertCoupon, updateSettings,
  listUserCoupons, listForBasket, findUserCoupon, claimedCouponIds, findUserCouponRow,
  insertUserCoupon, markUsed, releaseByOrder,
  statsUsed, statsClaimed
};
