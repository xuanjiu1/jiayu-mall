/** 注册 / 登录 / 验证码 / 账户资料 */
const crypto = require('crypto');
const express = require('express');
const { ex } = require('../lib/tx');
const { hashPassword, verifyPassword } = require('../lib/password');
const { auth, sign } = require('../lib/auth');
const { ok, bad, wrap, cut, isPhone } = require('../lib/http');
const { rateLimit } = require('../lib/rate-limit');
const vc = require('../lib/verify-code');
const repo = require('../repo/auth');
const { saveUserAvatar, rejectMessage } = require('../lib/upload');

const router = express.Router();

const publicUser = row => ({
  id: row.id, phone: row.phone, nickname: row.nickname, avatar: row.avatar,
  role: row.role || 'consumer', created_at: row.created_at
});

/**
 * 头像兼容两种形态：内置 emoji（🙂🐱…，几个字符）和上传后的图片路径
 * （/uploads/avatars/user-xxxx.jpg，约 38 个字符）。
 * 原来一刀切 cut(s, 4)，路径会被截成 "/upl"，图片直接失效。
 * 只接受本系统上传目录下的路径，不接受外链 —— 否则等于开放任意 URL 注入。
 */
function cutAvatar(v) {
  const s = String(v || '').trim();
  if (/^\/uploads\/avatars\/[\w.-]{1,80}$/.test(s)) return s;
  /*
   * 按码点截断，不能直接 slice：
   * 组合 emoji（👨‍👩‍👧 由三个字符 + 连接符组成）被 slice 会切出半个，
   * 存进库再读出来就是「�」。内置头像最多 4 个码点已经够用。
   */
  return [...s].slice(0, 4).join('');
}

/* ------------------------------ 图形验证码 ------------------------------ */

/**
 * 签发图形验证码。答案只存在服务端（缓存），响应里只有 SVG。
 *
 * 注意 SVG 里本身画着答案 —— 前端看得见，脚本也能正则提取。
 * 这是自绘图形码的固有限制；真正的防刷要靠行为验证码或风控，
 * 而不是继续往图上堆噪点。本项目保留自绘是出于「零依赖、可离线部署」的取舍。
 */
router.get('/captcha', rateLimit({ max: 40, message: '验证码获取过于频繁，请稍后再试' }), wrap(async (req, res) => {
  const c = await vc.issueCaptcha({ scene: cut(req.query.scene, 20) || 'login' });
  if (!c.stored) {
    // 存储不可用时明确失败，而不是发一张「永远校验不过」的图 —— 后者只会让用户反复重试
    return bad(res, '验证服务暂不可用，请稍后再试', 503);
  }
  ok(res, { id: c.id, svg: c.svg, length: c.length, expiresIn: c.expiresIn });
}));

/* ------------------------------ 短信验证码 ------------------------------ */

/** 发送短信验证码（60 秒 1 条 / 每天 10 条 / 单 IP 每小时 20 条） */
router.post('/sms-code', rateLimit({
  max: 5,
  message: '获取验证码过于频繁，请稍后再试',
  keyOf: req => `${req.ip}|${req.body?.phone || ''}`
}), wrap(async (req, res) => {
  const phone = String(req.body?.phone || '');
  if (!isPhone(phone)) return bad(res, '请输入正确的手机号');

  const r = await vc.sendSmsCode(phone, req.ip);

  if (!r.ok) {
    if (r.reason === 'cooldown') {
      res.set('Retry-After', String(r.retryAfter));
      return bad(res, `发送太频繁，请 ${r.retryAfter} 秒后再试`, 429);
    }
    if (r.reason === 'daily-limit') return bad(res, `该手机号今日发送次数已达上限（${r.limit} 条）`, 429);
    if (r.reason === 'ip-limit') return bad(res, '当前网络发送次数过多，请稍后再试', 429);
    return bad(res, '验证服务暂不可用，请稍后再试', 503);
  }

  // 不暴露手机号是否已注册（否则可用来枚举用户）
  ok(res, {
    ttl: r.ttl,
    interval: r.interval,
    dailyLeft: r.dailyLeft,
    devCode: r.devCode
  }, '验证码已发送');
}));

/**
 * 短信验证码登录。
 * 未注册的手机号直接完成注册 —— 验证码已经证明了手机号归属，
 * 这与「实名开户第一步」是同一类信任，不需要再让用户填一遍密码。
 */
router.post('/login-sms', rateLimit({
  max: 10,
  message: '尝试过于频繁，请稍后再试',
  keyOf: req => `${req.ip}|${req.body?.phone || ''}`
}), wrap(async (req, res) => {
  const phone = String(req.body?.phone || '');
  if (!isPhone(phone)) return bad(res, '请输入正确的手机号');

  const r = await vc.checkSmsCode(phone, req.body?.code);
  if (!r.ok) {
    return bad(res,
      r.reason === 'unavailable' ? '验证服务暂不可用，请稍后再试' : vc.failureMessage(r),
      r.reason === 'unavailable' ? 503 : 400);
  }

  let row = await repo.findByPhone(ex, phone);
  let isNew = false;

  if (!row) {
    if (process.env.SMS_AUTO_REGISTER === '0') {
      return bad(res, '该手机号还未注册，请先用密码注册', 404);
    }
    // 随机密码：用户后续仍可用短信登录，也可以走「忘记密码」重设
    const id = await repo.insert(ex, {
      phone,
      password: hashPassword(crypto.randomBytes(18).toString('hex')),
      nickname: `佳屿用户${phone.slice(-4)}`,
      avatar: '🙂',
      role: 'consumer',
      createdAt: new Date().toISOString()
    });
    row = await repo.findById(ex, id);
    isNew = true;
  }

  await vc.clearLoginFail(req.ip, phone);
  ok(res, { token: sign({ uid: row.id }), user: publicUser(row), isNew },
    isNew ? '注册成功' : '登录成功');
}));

/* -------------------------------- 注册登录 -------------------------------- */

router.post('/register', rateLimit({ max: 8, message: '注册过于频繁，请稍后再试', keyOf: req => `${req.ip}|${req.body?.phone || ''}` }), wrap(async (req, res) => {
  const phone = String(req.body?.phone || '');
  const password = String(req.body?.password || '');
  const nickname = cut(req.body?.nickname, 16);
  const ip = req.ip;

  if (!isPhone(phone)) return bad(res, '请输入正确的手机号');
  if (password.length < 6) return bad(res, '密码至少 6 位');
  if (password.length > 32) return bad(res, '密码最多 32 位');

  /*
   * 人机校验：和登录用同一套策略。
   * 之前注册接口完全不校验验证码，等于给「批量注册」留了个后门 ——
   * 同一 IP 换手机号就能一直建号，连图形码都不用过。
   * 现在 CAPTCHA_MODE=always 或该 IP 失败次数超阈值时，注册同样要过图形验证码。
   */
  const need = await vc.needCaptcha(ip, phone);
  if (need) {
    const check = await vc.checkCaptcha(req.body?.captchaId, req.body?.captchaCode);
    // 存储不可用时放行（与登录一致），兜底靠接口限流
    if (!check.ok && check.reason !== 'unavailable') {
      return res.status(428).json({
        code: 428,
        message: vc.failureMessage(check),
        needCaptcha: true
      });
    }
  }

  if (await repo.existsPhone(ex, phone)) return bad(res, '该手机号已注册');

  const id = await repo.insert(ex, {
    phone,
    password: hashPassword(password),
    nickname: nickname || `佳屿用户${phone.slice(-4)}`,
    avatar: '',
    role: 'consumer',
    createdAt: new Date().toISOString()
  });

  // 回读自己刚插入的行必须走主库：从库可能还没应用这条 binlog，
  // 拿到 undefined 就会在下一行 user.id 上抛 TypeError（表现为 500，但账号其实建成了）
  const user = await repo.findById(ex.primary, id);
  ok(res, { token: sign({ uid: user.id }), user: publicUser(user) }, '注册成功');
}));

/**
 * 密码登录（自适应人机校验）
 *
 * 不是一上来就要求验证码：正常用户零成本，只有连续失败才升级为「密码 + 图形码」。
 * 这样既不牺牲体验，又让撞库的成本从「每次一个请求」变成「每次还要过一张图」。
 * 阈值和模式都能用环境变量调（CAPTCHA_MODE=off|adaptive|always）。
 */
router.post('/login', rateLimit({ max: 12, message: '登录尝试过于频繁，请 1 分钟后再试', keyOf: req => `${req.ip}|${req.body?.phone || ''}` }), wrap(async (req, res) => {
  const phone = String(req.body?.phone || '');
  const password = String(req.body?.password || '');
  const ip = req.ip;

  const need = await vc.needCaptcha(ip, phone);
  if (need) {
    const check = await vc.checkCaptcha(req.body?.captchaId, req.body?.captchaCode);

    if (!check.ok) {
      if (check.reason === 'unavailable') {
        // 缓存挂了就没地方存答案：此时宁可放行也不能让登录整体不可用。
        // 兜底还在 —— 接口限流 12 次/分钟 + 账号失败计数仍然生效。
        console.warn('[auth] 验证码存储不可用，本次登录挑战降级放行');
      } else {
        return res.status(428).json({
          code: 428,
          message: vc.failureMessage(check),
          needCaptcha: true
        });
      }
    }
  }

  const row = await repo.findByPhone(ex, phone);

  if (!row || !verifyPassword(password, row.password)) {
    const fails = await vc.noteLoginFail(ip, phone);
    return res.status(400).json({
      code: 400,
      message: '手机号或密码错误',
      needCaptcha: fails >= vc.config.CAPTCHA_THRESHOLD || need
    });
  }

  if (row.status === 'banned') {
    return res.status(403).json({ code: 403, message: '账号已被封禁，请联系客服' });
  }

  await vc.clearLoginFail(ip, phone);
  ok(res, { token: sign({ uid: row.id }), user: publicUser(row) });
}));

router.get('/me', auth, (req, res) => ok(res, req.user));

router.patch('/me', auth, wrap(async (req, res) => {
  const nickname = cut(req.body?.nickname, 16);
  const avatar = req.body?.avatar !== undefined ? cutAvatar(req.body.avatar) : undefined;
  if (nickname && nickname.length < 2) return bad(res, '昵称至少 2 个字符');

  await repo.updateProfile(ex, req.user.id, { nickname, avatar });
  ok(res, await repo.findById(ex.primary, req.user.id), '资料已更新');
}));

/**
 * 头像上传：前端用 canvas 压到 240×240 再以 data URL 提交。
 * 返回的是可直接存进 users.avatar 的路径，由前端在「保存」时一并提交。
 */
router.post('/avatar', auth, rateLimit({ max: 20, message: '上传过于频繁，请稍后再试', keyOf: req => `u${req.user.id}` }), wrap(async (req, res) => {
  const r = await saveUserAvatar(req.body?.image);
  if (!r.ok) return bad(res, rejectMessage(r.reason));
  ok(res, { url: r.url }, '头像已上传');
}));

module.exports = router;
