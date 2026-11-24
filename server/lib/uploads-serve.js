/**
 * 上传文件的读取兜底 —— 解决「双机上传目录不共享」的 404
 *
 * 背景：
 *   头像 / 店铺图标 / 评价晒图落在各台机器自己的 public/uploads（双机形态是 /data/uploads），
 *   两台之间没有共享存储。而 nginx 的 upstream 是两台 app 轮询，于是：
 *
 *     上传 → 请求落到 node1 → 文件写进 node1 的磁盘
 *     刷新 → 图片请求轮到 node2 → node2 上没有这个文件 → 404（用户看到破图）
 *
 *   表现是「头像第一次能看，刷新后就没了」，概率大约一半，非常像随机 bug。
 *
 * 做法：
 *   本机没有这个文件时，向对端要一次（UPLOADS_PEER=http://<另一台内网 IP>:3000），
 *   拿到就直接回给浏览器。
 *
 * 为什么这样是安全的：
 *   上传文件名由服务端随机生成（user-xxx.jpg / shop-xxx.jpg / 时间戳），写完就不再修改，
 *   所以「谁写的」不影响内容，两边永远不会出现同一个文件不同内容的情况。
 *
 * 为什么不直接用 nginx 把 /uploads 固定反代到某一台：
 *   那样会把上传变成单点：那台机器挂了，另一台的图全部 404，
 *   等于为了让图片一致而牺牲了双机的意义。
 *
 * 没配 UPLOADS_PEER 时（单机开发、本地预览）这个中间件是空操作，行为与现在完全一致。
 */
const PEER = String(process.env.UPLOADS_PEER || '').trim().replace(/\/+$/, '');
const TIMEOUT_MS = Number(process.env.UPLOADS_PEER_TIMEOUT_MS || 2500);

/** 只放行形如 /uploads/avatars/user-abc.jpg 的路径，杜绝 ../ 穿越到别的目录 */
function isSafeUploadUrl(u) {
  return /^\/uploads\/[\w][\w./-]*$/.test(u) && !u.includes('..') && !u.includes('//');
}

/**
 * 包一层 express.static：本机命中就正常返回，未命中再问对端。
 * @param {import('express').RequestHandler} staticMw express.static 实例
 */
function withPeerFallback(staticMw) {
  return function uploadsServe(req, res, next) {
    staticMw(req, res, err => {
      if (err) return next(err);

      // 走到这里说明本机磁盘上没有这个文件（命中时 static 已经把响应结束了）
      if (!PEER) return next();
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();

      const url = String(req.originalUrl || '').split('?')[0];
      if (!isSafeUploadUrl(url)) return next();

      let settled = false;
      const done = fn => { if (!settled) { settled = true; fn(); } };

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);

      fetch(PEER + url, { method: req.method, signal: ctrl.signal })
        .then(async r => {
          if (!r.ok) return done(next);           // 对端也没有 → 正常 404
          const buf = Buffer.from(await r.arrayBuffer());
          done(() => {
            res.set('Content-Type', r.headers.get('content-type') || 'application/octet-stream');
            // 文件名唯一且内容不变，可以长缓存
            res.set('Cache-Control', 'public, max-age=2592000');
            res.set('X-Uploads-From', 'peer');
            res.end(buf);
          });
        })
        .catch(() => done(next))                  // 超时/连不上 → 退回 404，不影响其它请求
        .finally(() => clearTimeout(timer));
    });
  };
}

module.exports = { withPeerFallback, isSafeUploadUrl, PEER };
