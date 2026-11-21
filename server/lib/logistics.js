/**
 * 物流轨迹：发货生成运单与节点，后台可逐步推进（模拟快递公司回调）
 * 节点推进到「已签收」时自动把订单置为已完成
 *
 * 发货 / 推进都会改订单状态与节点表，属于多步写操作，统一走事务。
 */
const crypto = require('crypto');
const { withTransaction, ex } = require('./tx');
const repo = require('../repo/logistics');
const { AppError } = require('./http');

const CARRIERS = [
  { key: 'sf', name: '顺丰速运', prefix: 'SF' },
  { key: 'jd', name: '京东物流', prefix: 'JD' },
  { key: 'zto', name: '中通快递', prefix: 'ZT' },
  { key: 'yto', name: '圆通速递', prefix: 'YT' },
  { key: 'yunda', name: '韵达快递', prefix: 'YD' }
];

const STEPS = [
  { title: '商家已发货', detail: '商品已打包完成，等待快递揽收' },
  { title: '已揽收', detail: '快递员已揽收，包裹即将发出' },
  { title: '运输中', detail: '包裹已到达转运中心，正在发往目的地' },
  { title: '派送中', detail: '快递员正在派送，请保持电话畅通' },
  { title: '已签收', detail: '包裹已签收，感谢使用佳屿商城' }
];

function carrierBy(key) {
  return CARRIERS.find(c => c.key === key || c.name === key) || CARRIERS[0];
}

function newTrackingNo(prefix) {
  return prefix + crypto.randomInt(100000000000, 999999999999);
}

/** 发货：生成运单号并写入前两个节点 */
async function createShipment(order, carrierKey) {
  const carrier = carrierBy(carrierKey);
  const trackingNo = order.tracking_no || newTrackingNo(carrier.prefix);

  await withTransaction(async tx => {
    await repo.setShipped(tx, order.id, {
      carrier: carrier.name, trackingNo, at: new Date().toISOString()
    });

    if ((await repo.countNodes(tx, order.id)) === 0) {
      await repo.insertNode(tx, order.id, { ...STEPS[0], at: new Date().toISOString() });
      await repo.insertNode(tx, order.id, { ...STEPS[1], at: new Date().toISOString() });
    }
  });

  return { carrier: carrier.name, trackingNo };
}

/** 推进到下一节点；签收时自动完成订单 */
async function advance(orderId) {
  const order = await repo.findForTrail(ex, orderId);
  if (!order) throw new AppError('订单不存在', 404);
  if (!order.tracking_no) throw new AppError('该订单还没有发货');
  if (order.status === 'refunded' || order.status === 'cancelled') throw new AppError('订单已结束，无法推进物流');

  return withTransaction(async tx => {
    const count = await repo.countNodes(tx, orderId);
    if (count >= STEPS.length) throw new AppError('包裹已签收，无需继续推进');

    const step = STEPS[count];
    await repo.insertNode(tx, orderId, { ...step, at: new Date().toISOString() });

    const signed = step.title === '已签收';
    if (signed) await repo.setDone(tx, orderId, new Date().toISOString());

    return { title: step.title, signed };
  });
}

/** 轨迹（最新在上） */
async function trail(orderId) {
  const order = await repo.findForTrail(ex, orderId);
  if (!order) return null;
  const nodes = await repo.listNodes(ex, orderId);
  return {
    carrier: order.carrier,
    trackingNo: order.tracking_no,
    status: order.status,
    signed: nodes.some(n => n.title === '已签收'),
    nodes: nodes.map(n => ({ title: n.title, detail: n.detail, at: n.created_at })),
    nextTitle: nodes.length < STEPS.length ? STEPS[nodes.length].title : null
  };
}

/** 用户确认收货时补一条签收节点（如果物流还没推进到） */
async function markSigned(orderId) {
  const order = await repo.findForTrail(ex, orderId);
  if (!order?.tracking_no) return 0;
  if (await repo.findSignedNode(ex, orderId)) return 0;
  return repo.insertNode(ex, orderId, { ...STEPS[4], at: new Date().toISOString() });
}

module.exports = { CARRIERS, STEPS, createShipment, advance, trail, markSigned, carrierBy };
