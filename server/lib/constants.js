/** 业务常量与状态字典 */
const FREE_FREIGHT_LIMIT = 99;
const FREIGHT = 8;
const ORDER_TTL_MIN = 30;          // 待付款超时时间（分钟）
const MAX_ITEM_QTY = 99;

const STATUS_TEXT = {
  pending: '待付款',
  paid: '待发货',
  shipped: '待收货',
  done: '已完成',
  cancelled: '已取消',
  refunding: '退款中',
  refunded: '已退款'
};

/** 售后：类型 / 原因 / 状态 */
const REFUND_TYPES = { refund_only: '仅退款', return_refund: '退货退款' };
const REFUND_REASONS = ['七天无理由退货', '商品质量问题', '收到商品与描述不符', '商品破损或少件', '不想买了', '其他原因'];
const REFUND_STATUS = { pending: '待审核', approved: '退款成功', rejected: '已拒绝', cancelled: '已撤销' };
const REFUND_WINDOW_DAYS = 7;

const ORDER_ACTIONS = {
  pay: { from: ['pending'], to: 'paid', field: 'paid_at' },
  ship: { from: ['paid'], to: 'shipped', field: 'shipped_at' },
  confirm: { from: ['shipped'], to: 'done', field: 'finished_at' },
  cancel: { from: ['pending'], to: 'cancelled', field: null }
};

/** 满减阶梯：金额降序匹配 */
const DISCOUNT_TIERS = [
  { min: 1299, off: 200 },
  { min: 599, off: 80 },
  { min: 299, off: 30 }
];

module.exports = {
  FREE_FREIGHT_LIMIT, FREIGHT, ORDER_TTL_MIN, MAX_ITEM_QTY,
  STATUS_TEXT, ORDER_ACTIONS, DISCOUNT_TIERS,
  REFUND_TYPES, REFUND_REASONS, REFUND_STATUS, REFUND_WINDOW_DAYS
};
