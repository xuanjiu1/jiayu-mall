/**
 * 扫码登录接口
 *
 *   POST /api/qr/ticket    出码（返回 ticket、扫码 URL、二维码 SVG）
 *   GET  /api/qr/status    PC 轮询（pending / confirmed / expired）
 *   POST /api/qr/confirm   手机确认（必须带有效令牌）
 *   POST /api/qr/cancel    作废当前码
 *
 * 二维码 SVG 在服务端生成：前端零依赖，不引 CDN，离线部署也能用。
 * 把 SVG 直接内联进页面还有一个好处——扫码内容不会出现在 DOM 属性里被爬虫批量抓取。
 */
const express = require('express');
const { auth } = require('../lib/auth');
const { ok, bad, wrap, cut } = require('../lib/http');
const { rateLimit } = require('../lib/rate-limit');
const qrLogin = require('../lib/qr-login');
const qrCode = require('../lib/qr-code');

const router = express.Router();

const publicUser = row => ({
  id: row.id, phone: row.phone, nickname: row.nickname, avatar: row.avatar, role: row.role || 'consumer'
});

const readToken = req => String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');

/**
 * 扫码地址。
 * 生产环境必须走 https，否则手机端打开会提示不安全；
 * 反代后面靠 trust proxy 取 X-Forwarded-Proto（index.js 已设置）。
 * 允许用 PUBLIC_ORIGIN 覆盖，用于本机调试或域名切换过渡期。
 */
function originOf(req) {
  const fixed = process.env.PUBLIC_ORIGIN;
  if (fixed) return fixed.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

/* --------------------------------- 出码 --------------------------------- */

router.post('/ticket', rateLimit({ max: 20, message: '二维码获取过于频繁，请稍后再试' }), wrap(async (req, res) => {
  const { ticket, expiresIn } = await qrLogin.create({ ua: req.headers['user-agent'] || '' });
  const url = `${originOf(req)}/#/qr/${ticket}`;

  // scale 6 + margin 3：37×37 的码渲染成 258px，手机在 30cm 外也能一次扫上
  const svg = qrCode.svgOf(url, { scale: 6, margin: 3 });

  ok(res, { ticket, url, svg, expiresIn });
}));

/* -------------------------------- 轮询 -------------------------------- */

router.get('/status', rateLimit({ max: 200, message: '轮询过于频繁' }), wrap(async (req, res) => {
  const ticket = cut(req.query.ticket, 64);
  if (!ticket) return bad(res, '缺少 ticket');

  const result = await qrLogin.status(ticket);
  // 取走令牌的瞬间键就被删了，前端下次轮询会自然拿到 expired
  ok(res, result);
}));

/* -------------------------------- 确认 -------------------------------- */

router.post('/confirm', auth, rateLimit({ max: 30, message: '操作过于频繁', keyOf: req => `u${req.user.id}` }), wrap(async (req, res) => {
  const ticket = cut(req.body?.ticket, 64);
  if (!ticket) return bad(res, '缺少 ticket');

  const r = await qrLogin.confirm(ticket, {
    token: readToken(req),
    user: publicUser(req.user)
  });

  if (!r.ok) {
    const message = r.reason === 'expired'
      ? '二维码已失效，请在电脑上刷新后重试'
      : r.reason === 'used'
        ? '该二维码已被使用，请刷新后重试'
        : '确认失败，请重试';
    return bad(res, message);
  }

  ok(res, { confirmed: true }, '已确认登录');
}));

/* -------------------------------- 作废 -------------------------------- */

router.post('/cancel', rateLimit({ max: 60, message: '操作过于频繁' }), wrap(async (req, res) => {
  await qrLogin.cancel(cut(req.body?.ticket, 64));
  ok(res, null, '已作废');
}));

module.exports = router;
