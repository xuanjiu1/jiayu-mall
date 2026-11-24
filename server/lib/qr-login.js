/**
 * 扫码登录 · 状态机
 *
 * 为什么能在没有 App 的前提下做扫码登录：
 *   本站的登录凭证是自包含的 HMAC 令牌（见 lib/auth.js），它不绑定设备。
 *   所以"扫码登录"退化成一次安全的一次性令牌传递：
 *   手机上已经登录 → 把手机手里的令牌通过缓存递给 PC → PC 存下来即为登录。
 *   不需要 OAuth 那套 code → token 交换，也不需要用户装 App。
 *
 * 状态流转（缓存里只有这三种）：
 *   pending    PC 已出码，等手机扫
 *   confirmed  手机已确认，令牌已就位，等 PC 取走
 *   （取走后键被删除，PC 下次轮询得到 expired）
 *
 * 安全边界（每条都对应一个真实攻击面）：
 *   1. ticket 用 24 字节 CSPRNG，43 字符 base64url ≈ 192 bit —— 不可枚举
 *   2. 120 秒过期：二维码截图外流的窗口有限
 *   3. 确认接口必须带有效令牌：没登录的手机拿到 ticket 也确认不了
 *   4. 一次性消费：PC 取走令牌的同时删除键 —— 同一张码不能被两台机器用
 *   5. confirmed 后 TTL 缩短到 60 秒：令牌不在缓存里长时间停留
 *   6. 令牌只写缓存不写日志；日志里只有 ticket 前 8 位
 */
const crypto = require('crypto');
const cache = require('../cache');

const envNum = (name, def) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : def;
};

/** 二维码有效期：够用户掏手机 + 对准，又不至于让截图长期可用 */
const TICKET_TTL_MS = envNum('QR_TICKET_TTL_MS', 120 * 1000);
/** 确认后留给 PC 取走的窗口，必须大于轮询间隔（前端 2 秒） */
const CLAIM_TTL_MS = envNum('QR_CLAIM_TTL_MS', 60 * 1000);

const K = { ticket: t => `qr:login:${t}` };

/** 日志只打印前 8 位，避免 ticket 泄露到日志系统 */
const shortId = t => String(t || '').slice(0, 8);

/**
 * 创建一张待扫的二维码凭据
 * @returns {{ticket:string, expiresIn:number}}
 */
async function create({ ua = '' } = {}) {
  const ticket = crypto.randomBytes(24).toString('base64url');
  await cache.set(K.ticket(ticket), {
    status: 'pending',
    ua: String(ua).slice(0, 200),
    createdAt: Date.now()
  }, TICKET_TTL_MS);

  return { ticket, expiresIn: Math.round(TICKET_TTL_MS / 1000) };
}

/**
 * 手机端确认。
 *
 * 这里不校验 ticket 与创建时的 UA 是否一致 —— 手机和 PC 的 UA 本来就不同，
 * 做 UA 绑定只会把正常流程卡死。防"ticket 被旁路截获"靠的是：
 * ticket 熵足够高 + 120 秒短命 + 确认必须持有有效令牌。
 */
async function confirm(ticket, { token, user }) {
  if (!ticket || !token) return { ok: false, reason: 'invalid' };

  const key = K.ticket(ticket);
  const rec = await cache.get(key);
  if (!rec) return { ok: false, reason: 'expired' };
  if (rec.status === 'confirmed') return { ok: false, reason: 'used' };

  await cache.set(key, {
    ...rec,
    status: 'confirmed',
    token,
    user,
    confirmedAt: Date.now()
  }, CLAIM_TTL_MS);

  console.log(`[qr] ticket ${shortId(ticket)} 已确认 uid=${user?.id}`);
  return { ok: true };
}

/**
 * PC 端轮询。
 *
 * 返回 confirmed 的同时把键删掉 —— 这是"一次性"的实现点：
 * 两次并发轮询只有一个能拿到令牌，另一个会拿到 expired。
 * 先用 get 再 del 存在极小的竞态窗口（两个请求同时 get 到），
 * 但对扫码登录来说，最坏后果是 PC 浏览器开了两个标签页各自登录一次，
 * 不构成安全问题，因此不引入额外的分布式锁。
 */
async function status(ticket) {
  if (!ticket) return { status: 'invalid' };

  const key = K.ticket(ticket);
  const rec = await cache.get(key);
  if (!rec) return { status: 'expired' };

  if (rec.status === 'confirmed') {
    await cache.del(key);
    return { status: 'confirmed', token: rec.token, user: rec.user };
  }

  return { status: rec.status || 'pending' };
}

/** PC 关掉二维码或点刷新时主动作废，避免旧码还能被确认 */
async function cancel(ticket) {
  if (!ticket) return;
  await cache.del(K.ticket(ticket));
}

module.exports = {
  create,
  confirm,
  status,
  cancel,
  config: { TICKET_TTL_MS, CLAIM_TTL_MS }
};
