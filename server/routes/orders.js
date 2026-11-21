/** 订单：下单 / 列表 / 支付 / 取消 / 确认收货 */
const express = require('express');
const { ex } = require('../lib/tx');
const { auth } = require('../lib/auth');
const { ok, bad, wrap, AppError } = require('../lib/http');
const { createOrder, previewOrder, cancelOrder } = require('../lib/orders');
const { withRefund } = require('../lib/refund');
const { trail, markSigned } = require('../lib/logistics');
const { invalidate } = require('../lib/cache');
const { STATUS_TEXT, ORDER_ACTIONS } = require('../lib/constants');
const { rateLimit } = require('../lib/rate-limit');
const repoOrder = require('../repo/order');

const router = express.Router();
router.use(auth);

/** 结算预览：金额明细 + 可用优惠券（不落单、不扣库存） */
router.post('/preview', rateLimit({ max: 120, message: '操作过于频繁', keyOf: req => `u${req.user.id}` }), wrap(async (req, res) => {
  const data = await previewOrder({
    userId: req.user.id,
    items: req.body?.items,
    userCouponId: req.body?.userCouponId
  });
  ok(res, data);
}));

router.post('/', rateLimit({ max: 60, message: '下单过于频繁，请稍后再试', keyOf: req => `u${req.user.id}` }), wrap(async (req, res) => {
  const result = await createOrder({
    userId: req.user.id,
    items: req.body?.items,
    addressId: req.body?.addressId,
    remark: req.body?.remark,
    fromCart: !!req.body?.fromCart,
    clientToken: req.body?.clientToken,
    userCouponId: req.body?.userCouponId
  });
  await invalidate('home');
  ok(res, result, result.duplicated ? '订单已创建，请勿重复提交' : '下单成功');
}));

/**
 * 订单列表 / 详情走主库（ex.primary）：
 * 下单后前端会立刻跳转到订单页，如果读从库，复制延迟那几百毫秒里
 * 用户会看到"刚下的单不见了"，这是最容易被投诉的体验问题。
 * 订单类查询是个人维度、QPS 不高，压在主库上可以接受。
 */
router.get('/', wrap(async (req, res) => {
  const rows = await repoOrder.listByUser(ex.primary, req.user.id, req.query.status);
  ok(res, await Promise.all(rows.map(withRefund)));
}));

router.get('/:id/logistics', wrap(async (req, res) => {
  const row = await repoOrder.findByIdAndUser(ex, Number(req.params.id), req.user.id);
  if (!row) return bad(res, '订单不存在', 404);
  ok(res, await trail(row.id));
}));

router.get('/:id', wrap(async (req, res) => {
  const row = await repoOrder.findByIdAndUser(ex.primary, Number(req.params.id), req.user.id);
  if (!row) return bad(res, '订单不存在', 404);
  ok(res, await withRefund(row));
}));

/**
 * 订单动作：pay / cancel / confirm
 * 发货（ship）属于商家行为，只在后台接口开放
 */
const USER_ACTIONS = ['pay', 'cancel', 'confirm'];

router.post('/:id/:action', wrap(async (req, res) => {
  const { action } = req.params;
  if (!USER_ACTIONS.includes(action)) return bad(res, '不支持的操作');

  // 动作前的状态校验必须读主库：读到从库的旧状态会导致重复支付/重复取消
  const order = await repoOrder.findByIdAndUser(ex.primary, Number(req.params.id), req.user.id);
  if (!order) return bad(res, '订单不存在', 404);

  const conf = ORDER_ACTIONS[action];
  if (!conf.from.includes(order.status)) {
    return bad(res, `当前状态（${STATUS_TEXT[order.status] || order.status}）无法执行该操作`);
  }

  if (action === 'cancel') {
    await cancelOrder(order.id, '用户主动取消');
  } else {
    if (action === 'pay' && order.expire_at && new Date(order.expire_at) < new Date()) {
      await cancelOrder(order.id, '超时未支付，系统自动取消');
      return bad(res, '订单已超时取消，请重新下单');
    }
    await repoOrder.setStatus(ex, order.id, conf.to, conf.field, new Date().toISOString());
    if (action === 'confirm') await markSigned(order.id);
  }

  await invalidate('home');
  ok(res, { status: conf.to, statusText: STATUS_TEXT[conf.to] }, action === 'cancel' ? '订单已取消' : '操作成功');
}));

module.exports = router;
