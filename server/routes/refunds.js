/** 售后：用户申请 / 我的售后 / 撤销 */
const express = require('express');
const { ex } = require('../lib/tx');
const { auth } = require('../lib/auth');
const { ok, bad, wrap } = require('../lib/http');
const { create, close, view, preview, refundableItems } = require('../lib/refund');
const { REFUND_TYPES, REFUND_REASONS, REFUND_STATUS } = require('../lib/constants');
const repoRefund = require('../repo/refund');
const repoOrder = require('../repo/order');

const router = express.Router();

/** 售后可选类型与原因（前端渲染用） */
router.get('/options', (req, res) => {
  ok(res, {
    types: Object.entries(REFUND_TYPES).map(([k, v]) => ({ key: k, label: v })),
    reasons: REFUND_REASONS
  });
});

// 售后列表走主库：刚提交的申请要能立刻看到（同订单列表的理由）
router.get('/', auth, wrap(async (req, res) => {
  const rows = await repoRefund.listByUser(ex.primary, req.user.id, req.query.status || 'all');

  ok(res, await Promise.all(rows.map(async r => {
    const order = await repoOrder.findById(ex.primary, r.order_id);
    return {
      ...view(r),
      order: order ? { id: order.id, orderNo: order.order_no, payAmount: order.pay_amount } : null,
      items: await repoOrder.listItems(ex, r.order_id)
    };
  })));
}));

/** 退款预览：选择商品后实时计算可退金额 */
router.post('/preview', auth, wrap(async (req, res) => {
  ok(res, await preview({ userId: req.user.id, orderId: req.body?.orderId, items: req.body?.items }));
}));

/** 订单可退明细 */
router.get('/order/:orderId/items', auth, wrap(async (req, res) => {
  const order = await repoOrder.findByIdAndUser(ex, req.params.orderId, req.user.id);
  if (!order) return bad(res, '订单不存在', 404);
  ok(res, await refundableItems(ex, order.id));
}));

router.post('/', auth, wrap(async (req, res) => {
  const data = await create({
    userId: req.user.id,
    orderId: req.body?.orderId,
    type: req.body?.type,
    reason: req.body?.reason,
    description: req.body?.description,
    items: req.body?.items
  });
  ok(res, data, '退款申请已提交，等待商家审核');
}));

router.post('/:id/cancel', auth, wrap(async (req, res) => {
  ok(res, await close(Number(req.params.id), 'cancelled', '用户撤销', req.user.id), '已撤销退款申请');
}));

router.get('/status-map', (req, res) => ok(res, REFUND_STATUS));

module.exports = router;
