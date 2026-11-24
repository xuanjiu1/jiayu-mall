/** 无状态令牌鉴权：HMAC-SHA256(payload).签名 */
const crypto = require('crypto');
const { ex } = require('./tx');
const repoAuth = require('../repo/auth');

const SECRET = process.env.MALL_SECRET || 'jiayu-mall-dev-secret';
const TTL = 7 * 864e5;

/*
 * 兜底密钥只允许出现在本地开发环境。
 * 生产环境漏配 MALL_SECRET 时，任何人都能用这个公开的字符串伪造任意用户令牌 ——
 * 与其带着一个"能跑但谁都能登"的系统上线，不如直接拒绝启动。
 * （compose 里的 ${MALL_SECRET:?} 已经拦了一层，这里是第二层。）
 */
if (process.env.NODE_ENV === 'production' && SECRET === 'jiayu-mall-dev-secret') {
  console.error('[auth] 生产环境未设置 MALL_SECRET，令牌可被任意伪造，拒绝启动。');
  process.exit(1);
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + TTL })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expect = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  // 定长比较，避免时序侧信道
  if (sig.length !== expect.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch { return null; }
}

const readToken = req => (req.headers.authorization || '').replace(/^Bearer\s+/i, '');

/**
 * 鉴权中间件。
 * 查用户要读库，换 MySQL 后这一步就是异步的，所以中间件本身写成 async。
 * Express 4 不会捕获 async 中间件的 reject，内部必须自己 catch 并交给 next(err)。
 */
async function auth(req, res, next) {
  try {
    const payload = verify(readToken(req));
    if (!payload) return res.status(401).json({ code: 401, message: '登录已失效，请重新登录' });

    const user = await repoAuth.findById(ex, payload.uid);
    if (!user) return res.status(401).json({ code: 401, message: '账号不存在' });

    /*
     * 封禁要立刻生效。
     * 令牌是无状态的、有效期 7 天，只靠登录接口拦是不够的 ——
     * 已被封的账号拿着旧 token 还能继续下单。
     */
    if (user.status === 'banned') {
      return res.status(403).json({ code: 403, message: '账号已被封禁，请联系客服' });
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

/** 后台接口：需要 admin 角色 */
function requireAdmin(req, res, next) {
  auth(req, res, err => {
    if (err) return next(err);
    if (req.user.role !== 'admin') return res.status(403).json({ code: 403, message: '无后台管理权限' });
    next();
  });
}

/** 可选鉴权：有 token 则解析出用户，无 token 不拦截（不查库，只用令牌里的 uid） */
function optionalUserId(req) {
  const payload = verify(readToken(req));
  return payload ? payload.uid : null;
}

module.exports = { sign, verify, auth, requireAdmin, optionalUserId };
