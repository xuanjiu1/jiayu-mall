/**
 * 佳屿商城 - 服务入口
 * 只做装配：中间件 → 路由挂载 → 兜底 → 定时任务
 */
const path = require('path');
const express = require('express');
const db = require('./db');
const { expirePendingOrders } = require('./lib/orders');
const { ensureIndex } = require('./lib/search');
const { withPeerFallback } = require('./lib/uploads-serve');
const { createShutdown, attachSignals } = require('./lib/shutdown');
const { AppError, wrap } = require('./lib/http');

const app = express();
const PORT = process.env.PORT || 3000;

app.disable('x-powered-by');
app.set('trust proxy', 1);

/*
 * 请求级「写过库」标记，必须在所有路由之前挂。
 * 作用：同一请求里写过之后再 SELECT 一律走主库，
 * 否则「注册后回读自己那行」会读到复制延迟的从库，拿到 undefined 直接 500。
 * 只挂在 /api 下：静态资源不碰数据库，没必要为每个 .js 请求开作用域。
 */
app.use('/api', db.requestScope());

// 评价带图上传：图片以 data URL 放在 JSON 里，需要更大的体积上限。
// 只对这条路径放宽，其他接口仍是 128kb —— 别为了一个功能把整个攻击面放大。
app.use('/api/reviews', express.json({ limit: '6mb' }));
// 店铺图标同样是 data URL，前端压到 400×400 后约 60~120KB，留 2mb 余量
app.use('/api/merchant/logo', express.json({ limit: '2mb' }));
// 买家头像：同样是 data URL，压到 240×240 后一般 20~60KB，2mb 足够
app.use('/api/auth/avatar', express.json({ limit: '2mb' }));
app.use(express.json({ limit: '128kb' }));

/* 基础安全响应头 */
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Referrer-Policy', 'same-origin');
  next();
});

/* ------------------------------ 静态资源（三端） ------------------------------ */
/**
 * 三个前端各自独立，互不依赖：
 *   /           客户端商城    public/
 *   /merchant/  商家工作台    public/merchant/
 *   /admin/     平台管理端    public/admin/
 *
 * 必须是三个独立目录而不是三个 HTML 文件：
 * 三端各有自己的样式与脚本，混在一个目录里迟早会互相覆盖（比如都叫 app.js）。
 */
const PUBLIC = path.join(__dirname, '..', 'public');
const STATIC_OPTS = { extensions: ['html'], etag: true, maxAge: 0 };

app.use('/merchant', express.static(path.join(PUBLIC, 'merchant'), STATIC_OPTS));
app.use('/admin', express.static(path.join(PUBLIC, 'admin'), STATIC_OPTS));

/*
 * 用户上传的文件（头像 / 店铺图标 / 评价晒图）。
 * 双机形态下两台磁盘不共享，本机没有就向对端要一次，避免「一半概率破图」。
 * 未配置 UPLOADS_PEER 时（单机 / 本地预览）退化为普通静态服务。
 * 必须排在通用静态中间件之前，否则请求会被下面那条直接 404 掉。
 */
app.use('/uploads', withPeerFallback(express.static(path.join(PUBLIC, 'uploads'), STATIC_OPTS)));

app.use(express.static(PUBLIC, STATIC_OPTS));

/* 旧入口兼容：书签和外部链接里还有 /admin.html */
app.get('/admin.html', (req, res) => res.redirect(301, '/admin/'));

/**
 * 商家上新用的占位图（emoji + 色相动态出图）。
 * 走 /img/ 前缀是为了复用 nginx 里那条 30 天缓存的图片规则。
 */
app.get('/img/ph.svg', (req, res) => {
  const { placeholderSvg } = require('./lib/merchant');
  res.type('image/svg+xml')
    .set('Cache-Control', 'public, max-age=604800')
    .send(placeholderSvg(req.query.e, req.query.h));
});

/* ---------------------------------- 路由 ---------------------------------- */
app.use('/api/auth', require('./routes/auth'));
app.use('/api/qr', require('./routes/qr'));          // 扫码登录
app.use('/api/cart', require('./routes/cart'));
app.use('/api/addresses', require('./routes/addresses'));
app.use('/api/orders', require('./routes/orders'));
app.use('/api/favorites', require('./routes/user'));
app.use('/api/coupons', require('./routes/coupons'));
app.use('/api/refunds', require('./routes/refunds'));
app.use('/api/reviews', require('./routes/reviews'));
app.use('/api/merchant', require('./routes/merchant'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api', require('./routes/catalog'));      // /home /categories /products

/* -------------------------------- 健康检查 -------------------------------- */
/**
 * 给容器编排 / 负载均衡用：
 *   存活探针（liveness）只关心进程是否活着 → /api/health
 *   就绪探针（readiness）还要确认数据库可读写 → /api/health/ready
 * 探针不打日志、不进限流，避免刷屏和误伤。
 */
app.get('/api/health', (req, res) => {
  res.json({ code: 0, status: 'ok', uptime: Math.round(process.uptime()) });
});

/**
 * 就绪探针：主库可读写才算 ready。
 * 从库状态只上报、不参与判定 —— 从库挂了读会自动降级主库，服务仍然可用，
 * 此时把自己从 LB 摘掉只会扩大故障面。这条区分是"存活 vs 就绪"的典型考点。
 */
app.get('/api/health/ready', wrap(async (req, res) => {
  try {
    const { ex, replicaPing, stats } = require('./db');
    const cache = require('./cache');
    const redisConn = require('./lib/redis-conn');
    const [row, replica] = await Promise.all([
      ex.prepare('SELECT COUNT(*) c FROM products').get(),
      replicaPing()
    ]);
    res.json({
      code: 0,
      status: 'ready',
      products: Number(row.c),
      db: 'ok',
      replica: replica.enabled ? (replica.ok ? 'ok' : 'down') : 'disabled',
      replicaUp: replica.enabled ? `${replica.up}/${replica.total}` : '0/0',
      replicas: replica.nodes,
      routing: stats(),
      // 缓存驱动与健康度：多实例部署时一眼看出有没有人忘了设 CACHE_DRIVER=redis，
      // 以及 Redis 是否已经降级（降级时功能正常，但会话/限流不再共享）。
      // topology 用来区分单机 / 哨兵 / 集群：后两者下"连上了但有节点掉线"是需要单独查的，
      // 只看 healthy=true 会漏掉。
      cache: {
        driver: cache.driver,
        healthy: cache.healthy(),
        ...(cache.driver === 'redis'
          ? {
            topology: redisConn.topology(),
            // 集群上报主节点数、哨兵上报哨兵个数、单机就是 1
            nodes: redisConn.isCluster
              ? redisConn.clusterUrls.length
              : redisConn.isSentinel ? redisConn.sentinels.length : 1
          }
          : {})
      }
    });
  } catch (err) {
    console.error('[health] 就绪检查失败', err);
    res.status(503).json({ code: 503, status: 'unavailable', db: 'error' });
  }
}));

/* -------------------------------- SPA 兜底 -------------------------------- */
/**
 * 三端各自兜底到自己的 index.html。
 * 不能一律回商城首页 —— 那样在 /admin/orders 刷新会掉到客户端商城，
 * 用户会以为"后台丢了"。哈希路由虽然不产生这种路径，但直接输网址、刷新、
 * 从外部链接进来都可能命中这里。
 */
const SPA_ENTRY = {
  admin: path.join(PUBLIC, 'admin', 'index.html'),
  merchant: path.join(PUBLIC, 'merchant', 'index.html'),
  mall: path.join(PUBLIC, 'index.html')
};

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  if (req.path === '/admin' || req.path.startsWith('/admin/')) return res.sendFile(SPA_ENTRY.admin);
  if (req.path === '/merchant' || req.path.startsWith('/merchant/')) return res.sendFile(SPA_ENTRY.merchant);
  res.sendFile(SPA_ENTRY.mall);
});

app.use((req, res) => res.status(404).json({ code: 404, message: '接口不存在' }));

app.use((err, req, res, next) => {
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ code: 400, message: '请求体格式错误' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ code: 413, message: '请求内容过大' });

  // async 路由抛出的业务错误（AppError）直接透出，不当作 500
  if (err instanceof AppError) return res.status(err.code).json({ code: err.code, message: err.message });

  console.error('[server]', err);
  res.status(500).json({ code: 500, message: '服务器开小差了' });
});

/* ------------------------------- 定时任务 --------------------------------- */
// 超时关单现在是异步的，必须自己兜住错误，否则会变成 unhandled rejection 把进程带崩
/**
 * 启动流程：先连库并初始化，再开始收流量。
 * 顺序不能反 —— 库没准备好就 listen，第一批请求会全部 500。
 */
async function bootstrap() {
  const { init } = require('./db/init');
  const { close } = require('./db');
  const cache = require('./lib/cache');

  try {
    await init();
  } catch (err) {
    console.error('\n[db] 数据库初始化失败：' + err.message + '\n');
    process.exit(1);
  }

  // 缓存与限流都是「连不上就降级」，不阻塞启动
  try {
    await cache.init();
  } catch { /* 已在驱动内告警 */ }

  try {
    await require('./lib/rate-limit').init();
  } catch { /* 已在驱动内降级为进程内计数 */ }

  const sweepExpired = () => Promise.resolve()
    .then(expirePendingOrders)
    .catch(err => console.error('[order] 超时关单失败', err));

  sweepExpired();
  setInterval(sweepExpired, 60000).unref();

  ensureIndex()
    .then(n => { if (n) console.log(`[search] 已重建索引：${n} 件商品`); })
    .catch(err => console.error('[search] 索引重建失败', err));

  const server = app.listen(PORT, () => {
    const { cfg, readCfgs } = require('./db');
    console.log(`\n  佳屿商城已启动`);
    console.log(`  ├ 客户端商城  →  http://localhost:${PORT}/`);
    console.log(`  ├ 商家工作台  →  http://localhost:${PORT}/merchant/`);
    console.log(`  └ 平台管理端  →  http://localhost:${PORT}/admin/`);
    if (readCfgs.length) {
      const list = readCfgs.map(c => `${c.host}:${c.port}`).join(', ');
      console.log(`\n  数据库：写 ${cfg.host}:${cfg.port} / 读 ${readCfgs.length} 个从库（轮询）：${list}`);
    } else {
      console.log(`\n  数据库：单库 ${cfg.host}:${cfg.port}（未配置 MYSQL_READ_HOST(S)，读写同库）`);
    }
    console.log('');
    if (!process.env.MALL_SECRET) {
      console.warn('  ⚠ 未设置 MALL_SECRET，正在使用开发默认密钥，线上部署务必覆盖\n');
    }
  });

  /**
   * 优雅退出：先停止接新连接，等在途请求跑完再关连接池。
   * 直接 kill 会打断正在提交的事务，留下未完成的事务。
   */
  const shutdown = createShutdown({
    server,
    closeDb: async () => {
      await require('./lib/cache').close();
      await require('./lib/rate-limit').close();
      await close();
    },
    timeoutMs: 10000
  });
  attachSignals(shutdown);

  return server;
}

bootstrap();

module.exports = app;
