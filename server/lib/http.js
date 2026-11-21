/** HTTP 响应与金额计算工具 */
const { DISCOUNT_TIERS, FREE_FREIGHT_LIMIT, FREIGHT } = require('./constants');

class AppError extends Error {
  constructor(message, code = 400) {
    super(message);
    this.code = code;
  }
}

const ok = (res, data = null, message = 'ok') => res.json({ code: 0, message, data });
const bad = (res, message, code = 400) => res.status(code).json({ code, message });

/**
 * 包装 async 路由。
 * Express 4 不会捕获 async 函数 reject 的 Promise，不包的话请求会一直挂着不返回。
 * 有了它，async 路由里抛的 AppError 会走到统一错误中间件。
 */
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * 金额四舍五入到分
 * 直接用 Math.round(n * 100) 会被浮点表示坑到：1.005 实际存成 1.00499999…，
 * 乘 100 后是 100.4999…，四舍五入成 100 → 1.00（少一分钱）。
 * 先用 toFixed(6) 把二进制尾差规整掉再取整，金额量级下足够稳。
 */
function round(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  const scaled = Number((v * 100).toFixed(6));
  return Math.round(scaled) / 100;
}

function calcDiscount(amount) {
  const tier = DISCOUNT_TIERS.find(t => amount >= t.min);
  return tier ? tier.off : 0;
}

/**
 * 金额汇总（购物车 / 结算 / 下单共用同一套规则）
 * 优惠顺序：平台满减（自动）→ 优惠券（可叠加）→ 运费
 */
function priceOrder(goodsAmount, couponOff = 0) {
  // 上游都会校验，这里再兜一层：脏数据不能变成 NaN 或负数一路流到订单表
  const goods = Math.max(0, round(goodsAmount));
  const platformDiscount = calcDiscount(goods);
  const room = Math.max(0, goods - platformDiscount);
  const couponDiscount = round(Math.min(Math.max(0, Number(couponOff) || 0), room));
  const discount = round(platformDiscount + couponDiscount);
  const freight = goods >= FREE_FREIGHT_LIMIT ? 0 : FREIGHT;
  return {
    goods,
    platformDiscount,
    couponDiscount,
    discount,
    freight,
    pay: round(Math.max(0, goods - discount) + freight)
  };
}

/** 字符串裁剪，防止超长字段写库 */
const cut = (str, len) => String(str ?? '').trim().slice(0, len);

const isPhone = v => /^1[3-9]\d{9}$/.test(String(v || ''));

/** LIKE 通配符转义，避免用户输入 % / _ 时匹配全表 */
const escapeLike = s => String(s).replace(/[\\%_]/g, m => '\\' + m);

module.exports = { AppError, ok, bad, wrap, round, calcDiscount, priceOrder, cut, isPhone, escapeLike };
