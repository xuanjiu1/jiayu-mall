/**
 * 验证码（图形码 + 短信码）
 *
 * 存哪里：缓存层（memory / redis），不是 MySQL。
 *   - TTL 天然支持过期，不用额外写清理任务
 *   - 多实例部署时必须共享：A 实例发码、B 实例校验，存进程内会直接验不过
 *   - 高频短生命周期数据不该压主库
 *
 * 与缓存层的关系：
 *   普通缓存「丢了就回源」，验证码「丢了就是失效」——
 *   所以这里额外依赖 cache 的原子原语（setNx / incr / ttl），
 *   不能用 get-then-set 拼：并发下会重复发码、限额失效。
 *
 * 安全设计（每条都有对应测试）：
 *   1. 一次性：校验成功后立刻删除，截获的码不能重放
 *   2. 失败计数：图形码错 3 次、短信码错 5 次即作废，防止穷举
 *   3. 分段限额：短信 60 秒 1 条 / 每天 10 条 / 单 IP 每小时 20 条
 *   4. 日志脱敏：手机号只打印 138****8000，避免日志泄露用户信息
 *   5. 枚举防护：发码不区分手机号是否已注册
 */
const crypto = require('crypto');
const cache = require('../cache');
const { sendMail } = require('./mailer');

/* ------------------------------ 可调参数 ------------------------------ */

const envNum = (name, def) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : def;
};

const CAPTCHA_TTL_MS = envNum('CAPTCHA_TTL_MS', 5 * 60 * 1000);
const CAPTCHA_LENGTH = envNum('CAPTCHA_LENGTH', 4);
const CAPTCHA_MAX_FAILS = envNum('CAPTCHA_MAX_FAILS', 3);

const SMS_TTL_MS = envNum('SMS_TTL_MS', 5 * 60 * 1000);
const SMS_INTERVAL_MS = envNum('SMS_INTERVAL_MS', 60 * 1000);
const SMS_DAILY_MAX = envNum('SMS_DAILY_MAX', 10);
const SMS_IP_HOURLY_MAX = envNum('SMS_IP_HOURLY_MAX', 20);
const SMS_MAX_ATTEMPTS = envNum('SMS_MAX_ATTEMPTS', 5);

// 登录挑战模式：off（不要求）| adaptive（失败 N 次后要求）| always（一律要求）
const CAPTCHA_MODE = (process.env.CAPTCHA_MODE || 'adaptive').toLowerCase();
const CAPTCHA_THRESHOLD = envNum('CAPTCHA_THRESHOLD', 3);
const LOGIN_FAIL_WINDOW_MS = envNum('LOGIN_FAIL_WINDOW_MS', 15 * 60 * 1000);

// 非生产环境把短信码回传给前端，方便本机调通链路；生产环境必须关掉
const SMS_ECHO = process.env.SMS_ECHO === '1'
  || (process.env.SMS_ECHO !== '0' && process.env.NODE_ENV !== 'production');

/**
 * 允许回传验证码的手机号白名单（`SMS_ECHO_PHONES=13800138000,139...`）。
 *
 * 为什么要白名单：打开 SMS_ECHO 之后，任何人都能对**任意手机号**要一个验证码并拿到明文，
 * 再用短信登录接口直接登进去 —— 包括管理员账号，等于整套鉴权形同虚设。
 * 配了白名单就只剩名单内的号码会回传，其余号码依然走"验证码已发送"的正常流程。
 * 不配则保持旧行为（只能在内网/本地这么用，公网环境一定要配）。
 */
const SMS_ECHO_PHONES = new Set(
  String(process.env.SMS_ECHO_PHONES || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
);

/** 这个号码能不能把验证码回传给前端（纯函数，便于单测） */
function echoAllowed(echo, phones, phone) {
  if (!echo) return false;
  if (!phones || phones.size === 0) return true;
  return phones.has(String(phone || '').trim());
}

function canEchoCode(phone) {
  return echoAllowed(SMS_ECHO, SMS_ECHO_PHONES, phone);
}

/**
 * 去掉容易看错的字符：0/O、1/I/l、2/Z、5/S 这类在干扰线下极易输错，
 * 而验证码输错一次的代价是重新拿一张图 —— 这是最常见的体验问题。
 */
const ALPHABET = '346789ABCDEFGHJKMNPQRTUVWXY';

/* ------------------------------- 纯函数 ------------------------------- */
/* 放在文件上半部分：不依赖缓存，单测可以直接跑，不需要起 Redis */

function randomIndex(max) {
  // crypto.randomInt 是无偏的整数采样，Math.random 在高频调用下有可预测性
  return crypto.randomInt(0, max);
}

/** 生成验证码文本（默认 4 位） */
function randomText(len = CAPTCHA_LENGTH, alphabet = ALPHABET) {
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[randomIndex(alphabet.length)];
  return out;
}

/** 生成 n 位纯数字（短信码用） */
function randomDigits(len = 6) {
  let out = '';
  for (let i = 0; i < len; i++) out += String(randomIndex(10));
  return out;
}

/** 校验时统一大小写与空白，避免「明明输对了却不过」 */
const normalizeCode = input => String(input ?? '').trim().toUpperCase().replace(/\s+/g, '');

const escapeXml = s => String(s).replace(/[<>&'"]/g, c => ({
  '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;'
}[c]));

/**
 * 生成图形验证码（内联 SVG，黑白线稿风格）
 *
 * 为什么自己画 SVG 而不引 canvas / 第三方服务：
 *   - 零依赖、零外部请求，离线部署也能用
 *   - 体积 ~1KB，比 PNG 小一个数量级
 *   - 不需要装 libvips / cairo 这类系统库（容器镜像不用变大）
 *
 * 干扰元素是「够用就好」：2 条干扰线 + 20 个噪点 + 字符随机旋转。
 * 真要做强防护（防 OCR）应该上第三方行为验证码（极验 / 腾讯验证码），
 * 自绘图形码只能拦住脚本小子，拦不住专业打码平台 —— 这点必须诚实。
 */
function captchaSvg(text, {
  width = 132,
  height = 44,
  lines = 2,
  dots = 20,
  seed = null
} = {}) {
  const chars = String(text).slice(0, 8).split('');
  const n = chars.length || 1;
  const step = width / (n + 1);

  // 传入 seed 便于测试复现；正常调用走随机
  const rnd = seed === null ? null : mulberry32(seed);
  const rand = (min, max) => (rnd ? rnd() : Math.random()) * (max - min) + min;

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="图形验证码">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`
  ];

  // 干扰线：浅灰细线，穿过字符但不遮挡识别
  for (let i = 0; i < lines; i++) {
    const y1 = rand(6, height - 6);
    const y2 = rand(6, height - 6);
    parts.push(`<path d="M0 ${y1.toFixed(1)} Q ${(width / 2).toFixed(1)} ${rand(0, height).toFixed(1)} ${width} ${y2.toFixed(1)}"`
      + ` fill="none" stroke="#c9ced6" stroke-width="1.2"/>`);
  }

  // 噪点
  for (let i = 0; i < dots; i++) {
    parts.push(`<circle cx="${rand(2, width - 2).toFixed(1)}" cy="${rand(2, height - 2).toFixed(1)}"`
      + ` r="${rand(0.6, 1.5).toFixed(1)}" fill="#d5dae1"/>`);
  }

  // 字符：逐个轻微旋转与上下浮动，字距等分
  chars.forEach((ch, i) => {
    const x = step * (i + 1);
    const y = height / 2 + rand(-2.5, 2.5);
    const rotate = rand(-16, 16);
    const size = rand(23, 28);
    parts.push(`<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" transform="rotate(${rotate.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})"`
      + ` font-family="ui-monospace, Menlo, Consolas, monospace" font-size="${size.toFixed(1)}"`
      + ` font-weight="600" fill="#111418" text-anchor="middle" dominant-baseline="middle">${escapeXml(ch)}</text>`);
  });

  parts.push('</svg>');
  return parts.join('');
}

/** 可复现的伪随机（仅测试用） */
function mulberry32(a) {
  return function next() {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 138****8000：日志与返回体里都不该出现完整手机号 */
const maskPhone = phone => String(phone || '').replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2');

/** YYYYMMDD / YYYYMMDDHH，用于日限与小时限的 key 分段 */
const pad2 = n => String(n).padStart(2, '0');
function dayKey(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}
function hourKey(d = new Date()) {
  return `${dayKey(d)}${pad2(d.getHours())}`;
}

/** 毫秒 → 「59 秒」「3 分钟」 */
function humanDuration(ms) {
  const sec = Math.max(1, Math.ceil(ms / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.ceil(sec / 60);
  return `${min} 分钟`;
}

/** 校验失败的统一文案（前端直接用，避免各页面自己拼） */
function failureMessage(result) {
  switch (result.reason) {
    case 'missing': return '请输入验证码';
    case 'expired': return '验证码已过期，请重新获取';
    case 'used-up': return '验证码错误次数过多，请重新获取';
    case 'mismatch':
      return result.remaining > 0
        ? `验证码不正确，还可尝试 ${result.remaining} 次`
        : '验证码不正确，请重新获取';
    case 'unavailable': return '验证服务暂不可用，请稍后再试';
    default: return '验证失败，请重试';
  }
}

/* ------------------------------ 存储 key ------------------------------ */

const K = {
  captcha: id => `vc:captcha:${id}`,
  sms: phone => `vc:sms:${phone}`,
  smsLock: phone => `vc:sms:lock:${phone}`,
  smsDaily: phone => `vc:sms:day:${dayKey()}:${phone}`,
  smsIp: ip => `vc:sms:ip:${hourKey()}:${ip}`,
  loginFail: (ip, phone) => `vc:login:fail:${ip}|${phone}`
};

/* ------------------------------ 图形验证码 ------------------------------ */

/**
 * 签发一张图形验证码。
 * @returns {{id:string, svg:string, expiresIn:number, stored:boolean}}
 *   stored=false 表示存储不可用（Redis 挂了），调用方应提示「稍后再试」
 */
async function issueCaptcha({ scene = 'login' } = {}) {
  const text = randomText(CAPTCHA_LENGTH);
  const id = crypto.randomBytes(12).toString('hex');
  const now = Date.now();

  await cache.set(K.captcha(id), {
    text,
    scene: String(scene).slice(0, 20),
    expireAt: now + CAPTCHA_TTL_MS,
    fails: 0
  }, CAPTCHA_TTL_MS);

  return {
    id,
    svg: captchaSvg(text),
    length: text.length,
    expiresIn: Math.round(CAPTCHA_TTL_MS / 1000),
    stored: cache.healthy() && (await cache.get(K.captcha(id))) !== null
  };
}

/**
 * 校验图形验证码。
 *
 * 正确 → 立即删除（一次性）
 * 错误 → 计数 +1，达到上限就删；未达上限则保留原剩余有效期重写
 *        （不能因为输错就续命，否则一直错一直有效，等于没有 TTL）
 */
async function checkCaptcha(id, input) {
  if (!cache.healthy()) return { ok: false, reason: 'unavailable' };
  if (!id || !normalizeCode(input)) return { ok: false, reason: 'missing' };

  const key = K.captcha(String(id));
  const rec = await cache.get(key);
  if (!rec) return { ok: false, reason: 'expired' };

  if (normalizeCode(input) === normalizeCode(rec.text)) {
    await cache.del(key);
    return { ok: true };
  }

  const fails = Number(rec.fails || 0) + 1;
  if (fails >= CAPTCHA_MAX_FAILS) {
    await cache.del(key);
    return { ok: false, reason: 'used-up' };
  }

  const left = Math.max(1000, Number(rec.expireAt || 0) - Date.now());
  await cache.set(key, { ...rec, fails }, left);
  return { ok: false, reason: 'mismatch', remaining: CAPTCHA_MAX_FAILS - fails };
}

/* ------------------------------- 短信验证码 ------------------------------- */

/**
 * 投递通道：邮件优先，未配置时退回日志。
 *
 * 为什么用邮件而不是短信：国内短信通道要企业实名 + 签名 + 模板报备，个人申请不到；
 * 邮件只要一个能开 SMTP 的邮箱（QQ/163/企业邮箱都行），零成本、真能收到。
 *
 * 收件人由 SMS_MAIL_TO 指定（可逗号分隔多个），内容里带着手机号后四位，
 * 方便一个邮箱收多个演示账号的码。
 *
 * 接真实短信时，把 sendMail 换成服务商 API 即可，业务层（限额、校验）不用动。
 */
const SMTP = {
  host: process.env.SMTP_HOST || '',
  port: Number(process.env.SMTP_PORT || (process.env.SMTP_SECURE === '0' ? 587 : 465)),
  secure: process.env.SMTP_SECURE !== '0',
  user: process.env.SMTP_USER || '',
  pass: process.env.SMTP_PASS || '',
  from: process.env.SMTP_FROM || process.env.SMTP_USER || ''
};
const MAIL_TO = String(process.env.SMS_MAIL_TO || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
/** 配了 SMTP_HOST 和收件人才真正发邮件，否则只打日志（本地开发零配置） */
const MAIL_ON = !!(SMTP.host && MAIL_TO.length);

async function deliver(phone, code) {
  const text = `【佳屿商城】您的验证码是 ${code}，${Math.round(SMS_TTL_MS / 60000)} 分钟内有效。请勿泄露给他人。`;

  if (MAIL_ON) {
    try {
      await sendMail(SMTP, {
        to: MAIL_TO,
        subject: `【佳屿商城】验证码 ${code}（${maskPhone(phone)}）`,
        text
      });
      console.log(`[sms] 邮件已发送 → ${MAIL_TO.join(', ')}（账号 ${maskPhone(phone)}）`);
      return;
    } catch (err) {
      // 邮件挂了不能把登录整体打死：退回日志，运维仍能从 docker logs 里捞到码
      console.error(`[sms] 邮件发送失败（${err.message}），本次改为写日志`);
    }
  }

  console.log(`[sms] → ${maskPhone(phone)}：${text}`);
}

/**
 * 发送短信验证码（三层限额）
 *
 * 顺序很重要：
 *   ① 先抢 60 秒锁（原子 SETNX）—— 防并发重复发送
 *   ② 再查每日 / IP 额度 —— 失败时不会白白消耗计数
 *   ③ 最后写码 + 加计数
 *
 * 反例：先查额度再发码最后加计数，两个并发请求会同时通过额度检查。
 * 60 秒锁把同一手机号的请求串行化了，这条竞态才被真正堵住。
 */
async function sendSmsCode(phone, ip) {
  if (!cache.healthy()) return { ok: false, reason: 'unavailable' };

  const locked = await cache.setNx(K.smsLock(phone), Date.now(), SMS_INTERVAL_MS);
  if (!locked) {
    const left = await cache.ttl(K.smsLock(phone));
    return { ok: false, reason: 'cooldown', retryAfter: Math.max(1, Math.ceil(left / 1000)) };
  }

  const dailyUsed = Number(await cache.get(K.smsDaily(phone)) || 0);
  if (dailyUsed >= SMS_DAILY_MAX) {
    return { ok: false, reason: 'daily-limit', limit: SMS_DAILY_MAX };
  }

  const ipUsed = Number(await cache.get(K.smsIp(ip)) || 0);
  if (ipUsed >= SMS_IP_HOURLY_MAX) {
    return { ok: false, reason: 'ip-limit', limit: SMS_IP_HOURLY_MAX };
  }

  const code = randomDigits(6);
  await cache.set(K.sms(phone), {
    code,
    expireAt: Date.now() + SMS_TTL_MS,
    fails: 0
  }, SMS_TTL_MS);

  // 计数的窗口长度：日限按 24 小时滚动，IP 限按 1 小时
  await cache.incr(K.smsDaily(phone), 24 * 60 * 60 * 1000);
  if (ip) await cache.incr(K.smsIp(ip), 60 * 60 * 1000);

  await deliver(phone, code);

  return {
    ok: true,
    ttl: Math.round(SMS_TTL_MS / 1000),
    interval: Math.round(SMS_INTERVAL_MS / 1000),
    dailyLeft: Math.max(0, SMS_DAILY_MAX - dailyUsed - 1),
    // 只有白名单内的号码才回传，前端据此决定是否显示（关闭时前端拿不到，自然不显示）
    devCode: canEchoCode(phone) ? code : undefined
  };
}

/** 校验短信验证码：成功即删除（防重放），错误 5 次作废 */
async function checkSmsCode(phone, input) {
  if (!cache.healthy()) return { ok: false, reason: 'unavailable' };

  const code = normalizeCode(input);
  if (!code) return { ok: false, reason: 'missing' };

  const key = K.sms(phone);
  const rec = await cache.get(key);
  if (!rec) return { ok: false, reason: 'expired' };

  if (code === normalizeCode(rec.code)) {
    await cache.del(key);
    await cache.del(K.smsLock(phone));   // 登录成功后允许立刻再发（换设备场景）
    return { ok: true };
  }

  const fails = Number(rec.fails || 0) + 1;
  if (fails >= SMS_MAX_ATTEMPTS) {
    await cache.del(key);
    return { ok: false, reason: 'used-up' };
  }

  const left = Math.max(1000, Number(rec.expireAt || 0) - Date.now());
  await cache.set(key, { ...rec, fails }, left);
  return { ok: false, reason: 'mismatch', remaining: SMS_MAX_ATTEMPTS - fails };
}

/* ---------------------------- 登录失败挑战 ---------------------------- */

/**
 * 是否需要图形验证码。
 * adaptive 模式下按「IP + 手机号」累计失败次数：
 * 只按 IP 会误伤同一出口 IP 下的其他用户（公司网络、校园网），
 * 只按手机号则会让攻击者换账号绕过。
 */
async function needCaptcha(ip, phone) {
  if (CAPTCHA_MODE === 'off') return false;
  if (CAPTCHA_MODE === 'always') return true;
  if (!cache.healthy()) return false;      // 存储不可用时放行，靠限流兜底

  const fails = Number(await cache.get(K.loginFail(ip, phone)) || 0);
  return fails >= CAPTCHA_THRESHOLD;
}

/** 记录一次密码错误，返回累计次数（存储不可用时返回 0） */
async function noteLoginFail(ip, phone) {
  const r = await cache.incr(K.loginFail(ip, phone), LOGIN_FAIL_WINDOW_MS);
  return r?.count || 0;
}

/** 登录成功后清零，避免「很久以前失败过」导致下次登录还要验证码 */
async function clearLoginFail(ip, phone) {
  await cache.del(K.loginFail(ip, phone));
}

module.exports = {
  // 纯函数（单测直接调用，不碰缓存）
  ALPHABET,
  randomText,
  randomDigits,
  captchaSvg,
  normalizeCode,
  maskPhone,
  dayKey,
  hourKey,
  humanDuration,
  failureMessage,
  canEchoCode,
  echoAllowed,

  // 业务能力
  issueCaptcha,
  checkCaptcha,
  sendSmsCode,
  checkSmsCode,
  needCaptcha,
  noteLoginFail,
  clearLoginFail,

  config: {
    CAPTCHA_MODE,
    CAPTCHA_THRESHOLD,
    CAPTCHA_TTL_MS,
    CAPTCHA_MAX_FAILS,
    SMS_TTL_MS,
    SMS_INTERVAL_MS,
    SMS_DAILY_MAX,
    SMS_IP_HOURLY_MAX,
    SMS_MAX_ATTEMPTS,
    SMS_ECHO
  }
};
