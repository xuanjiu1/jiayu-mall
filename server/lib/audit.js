/**
 * 操作审计（B7）
 *
 * 只记「有副作用」的动作：改价、发货、退款、审核、封禁、改库存……
 * 记的是「谁、什么时候、对什么、做了什么」，用于事后追责。
 *
 * 两个原则：
 *   1. 审计失败不能影响业务 —— 全程 try/catch，只打日志不抛错。
 *   2. detail 里不放敏感信息（密码、完整手机号），最多 480 字。
 */
const { ex } = require('./tx');
const repo = require('../repo/admin');

/** action → 中文名。新增动作时在这里加一行，日志页才能读得懂 */
const ACTION_TEXT = {
  'product.price': '商品改价',
  'product.status': '商品上下架',
  'product.batch': '商品批量操作',
  'order.ship': '订单发货',
  'order.batchShip': '批量发货',
  'refund.approve': '同意退款',
  'refund.reject': '拒绝退款',
  'merchant.approve': '商家审核通过',
  'merchant.reject': '商家审核驳回',
  'merchant.suspend': '商家停用',
  'merchant.resume': '商家恢复',
  'user.ban': '用户封禁',
  'user.unban': '用户解封',
  'user.resetPassword': '重置用户密码',
  'coupon.create': '新建优惠券',
  'coupon.status': '优惠券停发/恢复',
  'stock.replenish': '库存补货',
  'review.reply': '评价回复',
  'freight.save': '保存运费模板',
  'freight.delete': '删除运费模板'
};

/**
 * 记一条审计。
 * @param {object} req  Express 请求（取当前操作人）
 * @param {object} a    { action, targetType, targetId, detail }
 */
async function audit(req, { action, targetType, targetId, detail }) {
  try {
    await repo.insertAudit(ex, {
      actorId: req.user?.id,
      actorName: req.user?.nickname || '',
      actorRole: req.user?.role || '',
      action,
      actionText: ACTION_TEXT[action] || action,
      targetType: targetType || null,
      targetId: targetId == null ? null : targetId,
      detail: detail ? String(detail).slice(0, 480) : null,
      ip: req.ip || null
    });
  } catch (e) {
    // 审计写失败不能把业务带崩
    console.warn('[audit] 记录失败:', e.message);
  }
}

module.exports = { audit, ACTION_TEXT };
