/**
 * 商家域：准入控制 + 归属判定 + 几个纯函数
 *
 * 三端分离后权限模型是三层：
 *   1. 登录（auth）           —— 你是谁
 *   2. 角色（consumer/merchant/admin）—— 你能进哪个端
 *   3. 归属（merchant_id）    —— 你只能动自己的数据
 *
 * 第 3 层最容易被忽略：角色对了不代表数据对了。
 * 商家 A 拿着合法的商家令牌去改商家 B 的商品，如果只校验角色就放行了。
 * 所以所有写操作都必须在 SQL 里带 merchant_id 条件，而不是先查再判断。
 */
const STATUS_TEXT = {
  pending: '待审核',
  active: '正常营业',
  rejected: '已驳回',
  suspended: '已停用'
};

/**
 * 商家端准入：必须是 merchant 角色，且店铺状态为 active。
 * 待审核 / 被驳回 / 被停用的商家能登录商城，但进不了商家后台。
 *
 * 依赖延迟 require：这个模块同时被单元测试直接引用（测纯函数），
 * 顶层就 require ./tx 会把数据库连接池一起拖进来，纯函数测试没必要连库。
 */
function requireMerchant(req, res, next) {
  const { auth } = require('./auth');
  const { ex } = require('./tx');
  const repoMerchant = require('../repo/merchant');

  auth(req, res, async err => {
    if (err) return next(err);
    try {
      if (req.user.role !== 'merchant' && req.user.role !== 'admin') {
        return res.status(403).json({ code: 403, message: '当前账号不是商家，请先申请入驻' });
      }

      const merchant = await repoMerchant.findByUserId(ex, req.user.id);
      if (!merchant) return res.status(403).json({ code: 403, message: '未找到店铺信息，请先申请入驻' });

      if (merchant.status !== 'active') {
        return res.status(403).json({
          code: 403,
          merchantStatus: merchant.status,
          message: `店铺${STATUS_TEXT[merchant.status] || merchant.status}，暂时无法进入商家后台`
        });
      }

      req.merchant = merchant;
      next();
    } catch (e) {
      next(e);
    }
  });
}

/**
 * 订单是否整单都属于本店。
 *
 * 不拆子单的代价：一个订单里可能有多个店铺的商品。
 * 这种单只能由平台统一发货 —— 让某个商家发别人的货是错的，
 * 让商家只发一半又会让订单状态失真。所以规则是「整单归属才可操作」。
 */
function canShipOrder(items, merchantId) {
  if (!Array.isArray(items) || items.length === 0) return false;
  return items.every(i => Number(i.merchant_id) === Number(merchantId));
}

/** 退款单是否整单都属于本店（total = 全部行项数，mine = 本店行项数） */
function isRefundOwned({ total, mine }) {
  return total > 0 && Number(total) === Number(mine);
}

/** 本地时区当天的 00:00，转成与库里一致的 ISO 字符串（时间字段是 VARCHAR 的 ISO 文本） */
function dayStart(date = new Date()) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function monthStart(date = new Date()) {
  const d = new Date(date);
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function daysAgo(n, date = new Date()) {
  const d = new Date(date);
  d.setDate(d.getDate() - n);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/**
 * 商家上新时的占位图：返回一个**短 URL**，由 /img/ph.svg 动态出图。
 *
 * 为什么不直接把 SVG 编成 data URI 塞进 images：
 *   data URI 动辄 300-400 字符，而 order_items.image 是 VARCHAR(255)，
 *   一进订单表就 "Data too long"。短 URL 既省列宽，又能被 nginx / 浏览器缓存。
 */
function placeholderImage(emoji = '📦', hue = 200) {
  const ch = String(emoji || '📦').slice(0, 4);
  return `/img/ph.svg?e=${encodeURIComponent(ch)}&h=${Number(hue) || 200}`;
}

/** 真正生成占位图 SVG（服务端 /img/ph.svg 用） */
function placeholderSvg(emoji = '📦', hue = 200) {
  const xml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const h = Number(hue) || 200;
  const ch = xml(String(emoji || '📦').slice(0, 4));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">`
    + `<rect width="400" height="400" fill="hsl(${h},70%,94%)"/>`
    + `<circle cx="200" cy="200" r="132" fill="hsl(${h},45%,42%)" fill-opacity="0.12"/>`
    + `<text x="200" y="196" font-size="150" text-anchor="middle" dominant-baseline="central">${ch}</text>`
    + `</svg>`;
}

module.exports = {
  STATUS_TEXT,
  requireMerchant,
  canShipOrder,
  isRefundOwned,
  dayStart,
  monthStart,
  daysAgo,
  placeholderImage,
  placeholderSvg
};
