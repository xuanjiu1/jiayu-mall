/**
 * 部署配置自检
 *
 * 为什么要有这一层：
 *  - 配置分散在 Dockerfile / docker-compose.yml / nginx.conf / .env.example 四个文件，
 *    真正的事故是「改了一处忘了另一处」（比如 compose 改了容器内端口，nginx 还指向老端口）。
 *    这类错误 docker build 能通过，要等运行时才炸，静态对齐检查跑得又快又准。
 *
 * 运行：npm run check:deploy
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const exists = f => fs.existsSync(path.join(ROOT, f));

let pass = 0;
let fail = 0;
const failures = [];

function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}${detail ? ' · ' + detail : ''}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name}${detail ? ' · ' + detail : ''}`); }
}

console.log('\n部署配置自检\n');

/* ------------------------------ 文件存在性 ------------------------------ */
console.log('[文件]');
for (const f of ['Dockerfile', '.dockerignore', 'docker-compose.yml', 'deploy/nginx.conf',
                 'deploy/upstream.conf', 'deploy/nginx/docker-compose.yml', 'deploy/nginx/.env.example',
                 'deploy/jiayu.service', '.env.example', 'package-lock.json']) {
  check(`${f} 存在`, exists(f));
}

const dockerfile = read('Dockerfile');
const compose = read('docker-compose.yml');
const nginx = read('deploy/nginx.conf');
const upstream = read('deploy/upstream.conf');
const envExample = read('.env.example');
const gitignore = read('.gitignore');
const pkg = JSON.parse(read('package.json'));

/* --------------------------- Dockerfile 可构建性 --------------------------- */
console.log('\n[Dockerfile]');

const copyLines = [...dockerfile.matchAll(/^COPY\s+(.+?)\s+\S+\s*$/gm)].map(m => m[1].trim());
for (const src of copyLines) {
  if (src.includes('*')) {
    const pattern = new RegExp('^' + src.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');
    const hit = fs.readdirSync(ROOT).filter(f => pattern.test(f));
    check(`COPY ${src} 能匹配到文件`, hit.length > 0, hit.join(', ') || '无匹配');
  } else {
    check(`COPY ${src} 存在`, exists(src));
  }
}

const cmdMatch = dockerfile.match(/CMD\s+\[(.+)\]/);
const entry = cmdMatch ? JSON.parse(`[${cmdMatch[1]}]`).pop() : '';
check('CMD 入口文件存在', entry && exists(entry), entry);
check('使用 npm ci 安装依赖', dockerfile.includes('npm ci'));
check('以非 root 用户运行', /^USER\s+(?!root)/m.test(dockerfile),
  (dockerfile.match(/^USER\s+(\S+)/m) || [])[1] || '未设置');
check('CMD 直接用 node 启动（信号可达）', /CMD\s+\["node"/.test(dockerfile));

// 依赖必须真的在 package.json 里，否则容器里 require 会失败
for (const dep of ['mysql2', 'redis', 'express']) {
  check(`package.json 含依赖 ${dep}`, !!pkg.dependencies?.[dep], pkg.dependencies?.[dep] || '缺失');
}

/* ------------------------------ compose 结构 ------------------------------ */
console.log('\n[compose]');

const dPort = (dockerfile.match(/PORT=(\d+)/) || [])[1];
const services = [...compose.matchAll(/^ {2}([a-z][\w-]*):$/gm)].map(m => m[1]);
for (const s of ['mysql', 'redis', 'app']) {
  check(`存在 ${s} 服务`, services.includes(s), services.join(', '));
}
// 入口层已拆为独立编排，应用编排里不该再有 nginx
check('入口层不在应用编排中（已拆分）', !services.includes('nginx'), services.join(', '));

/** 取出某个服务的配置块（用行扫描，正则容易被嵌套缩进坑到） */
function serviceBlock(name) {
  const lines = compose.split('\n');
  const start = lines.findIndex(l => l === `  ${name}:`);
  if (start < 0) return '';
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[a-z][\w-]*:$/.test(lines[i]) || lines[i] === 'volumes:') { end = i; break; }
  }
  return lines.slice(start, end).join('\n');
}
const appBlock = serviceBlock('app');
check('app 依赖 mysql 与 redis 健康', /mysql:\s*\n\s*condition:\s*service_healthy/.test(appBlock) &&
  /redis:\s*\n\s*condition:\s*service_healthy/.test(appBlock));

check('MySQL 使用数据卷', /mysql-data:\/var\/lib\/mysql/.test(compose));
check('Redis 使用数据卷', /redis-data:\/data/.test(compose));
check('MySQL 不暴露到宿主机', !/^ {4}ports:/m.test(serviceBlock('mysql')), '只 expose，走容器网络');
check('Redis 不暴露到宿主机', !/^ {4}ports:/m.test(serviceBlock('redis')), '只 expose，走容器网络');

const appPort = (appBlock.match(/expose:\s*\n\s*-\s*"(\d+)"/) || [])[1];
check('应用端口一致', dPort === appPort, `Dockerfile=${dPort} compose=${appPort}`);

/* --------------------------- 环境变量完整性 --------------------------- */
console.log('\n[环境变量]');

const appEnv = appBlock;
for (const key of ['MYSQL_HOST', 'MYSQL_DATABASE', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MALL_SECRET']) {
  check(`app 注入了 ${key}`, appEnv.includes(key));
}

check('MALL_SECRET 缺失时启动失败', /\$\{MALL_SECRET:\?/.test(compose), '用 ${VAR:?} 语法');
check('MYSQL_PASSWORD 缺失时启动失败', /\$\{MYSQL_PASSWORD:\?/.test(compose));
check('.env.example 说明了 MALL_SECRET', envExample.includes('MALL_SECRET'));
check('.env.example 说明了 MYSQL_PASSWORD', envExample.includes('MYSQL_PASSWORD'));

// 用了 redis 驱动就必须给 REDIS_URL，否则会静默降级成直连数据库
const cacheDriver = (compose.match(/CACHE_DRIVER:\s*(\w+)/) || [])[1];
check('CACHE_DRIVER 与 REDIS_URL 配套',
  cacheDriver !== 'redis' || /REDIS_URL:\s*redis:\/\//.test(appEnv),
  `driver=${cacheDriver}`);

/* ---------------------------- nginx ↔ compose ---------------------------- */
console.log('\n[nginx]');

const upstreamServer = (upstream.match(/upstream\s+\w+\s*\{[^}]*server\s+([\w-]+):(\d+)/s) || []);
check('nginx upstream 指向 compose 中的服务', services.includes(upstreamServer[1]),
  `${upstreamServer[1]} ∈ [${services.join(', ')}]`);
check('nginx 反代端口 = 应用端口', upstreamServer[2] === dPort, `${upstreamServer[2]} vs ${dPort}`);

const nginxCompose = read('deploy/nginx/docker-compose.yml');
check('入口层独立编排含 nginx 服务', /^ {2}nginx:$/m.test(nginxCompose));

const nginxMount = (nginxCompose.match(/- (\.\.\/nginx\.conf):([^:\s]+):ro/) || []);
check('入口层挂载 nginx.conf', !!nginxMount[1], nginxMount[1] || '未挂载');
check('nginx.conf 挂载到 conf.d', (nginxMount[2] || '').includes('/etc/nginx/conf.d/'));

// upstream 由变量选择：双机用 ha/upstream.conf，单机用 upstream.conf
const upstreamMount = (nginxCompose.match(/\$\{UPSTREAM_FILE[^}]*\}[^:]*:([^:\s]+):ro/) || []);
check('upstream 单独挂载且排在 nginx.conf 之前', !!upstreamMount[1] && /00-/.test(upstreamMount[1] || ''),
  upstreamMount[1] || '未挂载（conf.d 按文件名顺序加载，upstream 必须先定义）');
check('入口层 upstream 可切换（双机/单机）',
  /UPSTREAM_FILE/.test(nginxCompose) && /UPSTREAM_FILE/.test(read('deploy/nginx/.env.example')));
check('单机 upstream 里不再写死端口魔法数', upstreamServer[2] === String(dPort));

/* -------------------------------- 限流 -------------------------------- */
console.log('\n[限流]');

const limitIndex = read('server/limit/index.js');
const limitRedis = read('server/limit/redis.js');
const limitMemory = read('server/limit/memory.js');

check('限流按 CACHE_DRIVER 选驱动', limitIndex.includes('CACHE_DRIVER'),
  '缓存在哪、限流就在哪，少一个开关少一处配错');
check('Redis 限流用 Lua 保证 INCR+PEXPIRE 原子',
  limitRedis.includes('redis.call') && limitRedis.includes('PEXPIRE'),
  '分两条命令执行会漏设过期时间，那个 IP 就被永久封禁');
check('Redis 不可用时降级为进程内限流（而非放行）',
  limitRedis.includes('memory.hit'),
  '放行会让登录接口在 Redis 挂掉时失去保护');
check('内存驱动可用作降级后备', limitMemory.includes('module.exports'));

/* --------------------------- 健康检查路径真实存在 --------------------------- */
console.log('\n[健康检查]');
const serverSrc = read('server/index.js');
for (const p of ['/api/health', '/api/health/ready']) {
  check(`${p} 在服务端注册`, serverSrc.includes(`'${p}'`));
  check(`${p} 在 nginx 放行（不限流）`, nginx.includes(`location = ${p}`));
}

const hcPath = (compose.match(/fetch\('http:\/\/127\.0\.0\.1:(\d+)(\/[^']+)'/) || []);
check('compose 健康检查路径有效', !!hcPath[2] && serverSrc.includes(`'${hcPath[2]}'`), hcPath[2] || '');
check('compose 健康检查端口 = 应用端口', hcPath[1] === dPort, `${hcPath[1]} vs ${dPort}`);

/* --------------------------- 只在部署后暴露的问题 --------------------------- */
console.log('\n[部署期陷阱]');

check('应用端口未映射到宿主机', !/^ {2}app:[\s\S]*?\n {4}ports:/m.test(appBlock),
  '只 expose 不 ports，避免绕过 nginx 与伪造 X-Forwarded-For');
check('nginx 限流返回 JSON', /error_page 429/.test(nginx) && /"code":429/.test(nginx));
check('upstream keepalive 与 Connection 头匹配',
  !/keepalive\s+\d+/.test(upstream) || /proxy_set_header Connection ""/.test(nginx));
check('HTML 不被长缓存', /location \/\s*\{[^}]*expires -1/s.test(nginx));
check('Redis 设置了内存上限', /maxmemory/.test(compose), '避免撑爆宿主机');
check('已接入优雅退出', serverSrc.includes('attachSignals') && exists('server/lib/shutdown.js'));

/* ------------------------------ 密钥不入库 ------------------------------ */
console.log('\n[安全]');
check('.gitignore 忽略 .env', /^\.env$/m.test(gitignore));
check('.dockerignore 排除 .env', /(^|\r?\n)\.env(\r?\n|$)/.test(read('.dockerignore')));
check('.dockerignore 排除 node_modules', read('.dockerignore').includes('node_modules'));
check('未设置密钥时启动会告警', serverSrc.includes('未设置 MALL_SECRET'));

/* ------------------------------ 三端分离 ------------------------------ */
/**
 * 三端拆开之后最容易漏的是「只改了目录，没改挂载」：
 * 页面挪到 public/admin/ 了，但 Express 还从 public/ 找 index.html，
 * 或者 SPA 兜底一律回商城首页 —— 刷新后台直接掉到买家页面。
 * 这组检查把「目录 → 静态挂载 → 兜底 → 旧入口」这条链子对齐。
 */
console.log('\n[三端分离]');

const ENTRIES = {
  mall: 'public/index.html',
  merchant: 'public/merchant/index.html',
  admin: 'public/admin/index.html'
};
for (const [name, f] of Object.entries(ENTRIES)) {
  check(`${name} 端入口存在`, exists(f), f);
}

check('平台端资源与入口同目录（独立部署单元）',
  exists('public/admin/admin.js') && exists('public/admin/admin.css'));
check('商家端资源与入口同目录（独立部署单元）',
  exists('public/merchant/merchant.js') && exists('public/merchant/merchant.css'));
check('商家端入口引用自己的资源路径',
  read('public/merchant/index.html').includes('/merchant/merchant.js') &&
  read('public/merchant/index.html').includes('/merchant/merchant.css'));
check('平台端入口引用自己的资源路径',
  read('public/admin/index.html').includes('/admin/admin.js') &&
  read('public/admin/index.html').includes('/admin/admin.css'));
check('旧后台文件已移走（不允许两份 HTML 并存）',
  !exists('public/admin.html') && !exists('public/js/admin.js') && !exists('public/css/admin.css'));

check('/api/merchant 已在服务端注册', serverSrc.includes("'/api/merchant'"));
check('三端静态目录分别挂载',
  serverSrc.includes("express.static(path.join(PUBLIC, 'merchant')") &&
  serverSrc.includes("express.static(path.join(PUBLIC, 'admin')"));
check('SPA 兜底按端分流（不是一律回商城首页）',
  /SPA_ENTRY/.test(serverSrc) && /admin/.test(serverSrc) && /merchant/.test(serverSrc));
check('旧书签 /admin.html 有跳转', /admin\.html/.test(serverSrc) && /redirect\(301/.test(serverSrc));
check('商家上新占位图路由存在', serverSrc.includes("'/img/ph.svg'"));

const pkgJson = JSON.parse(read('package.json'));
check('存在 test:merchant 脚本', !!pkgJson.scripts['test:merchant']);
check('verify 覆盖商家端隔离测试', /test:merchant/.test(pkgJson.scripts.verify || ''));
check('多商家数据模型有建表语句', read('server/db/schema.js').includes('CREATE TABLE IF NOT EXISTS merchants'));
check('商品与订单行项都有商家归属列',
  read('server/db/schema.js').includes('merchant_id INT DEFAULT NULL'));

/* ------------------------------ 读写分离 ------------------------------ */
/**
 * 读写分离的坑不在"接没接从库"，而在几个静默失效点：
 *   - 加锁读跑了从库 → 锁的不是主库那行，事务保护形同虚设
 *   - 事务用了路由执行器 → 一半语句在主库、一半在从库，回滚不了
 *   - 从库挂了没有降级 → 读请求全部 500
 * 这几条只有代码层面能查出来。
 */
console.log('\n[读写分离]');

const dbSrc = read('server/db/index.js');
check('存在独立的读库连接池', dbSrc.includes('readPool'));
check('未配置读库时退化为单库', dbSrc.includes('MYSQL_READ_HOST') && dbSrc.includes('splitEnabled'));
check('读写判定是纯函数（可单测）', /function isReadOnly\(sql\)/.test(dbSrc));
check('加锁读被排除在只读之外', dbSrc.includes('PRIMARY_HINT') && /for\\s\+update/.test(dbSrc));
// 窗口给到 400：函数开头可能有说明性注释，150 字符会把注释算进去导致误报
check('事务固定使用主库连接池',
  /async function beginTransaction[\s\S]{0,400}?pool\.getConnection/.test(dbSrc)
  // 同时确认事务路径里没有出现从库（写了 replica 就说明连接选错了池）
  && !/async function beginTransaction[\s\S]{0,400}?replica/i.test(dbSrc));
check('从库故障时读降级主库', dbSrc.includes('REPLICA_DOWN') && dbSrc.includes('fallback'));
check('就绪探针只上报从库状态、不参与判定',
  read('server/index.js').includes('replicaPing') && !/replica\.ok\s*\?\s*200/.test(read('server/index.js')));
check('订单读接口显式走主库（避免读己之写）',
  read('server/routes/orders.js').includes('ex.primary'));
check('.env.example 含读库配置与只读账号说明',
  envExample.includes('MYSQL_READ_HOST') && envExample.includes('MYSQL_READ_USER'));

/* 一主多从：轮询、故障冷却、逐节点探活 —— 少一个就会出现
 * 「第二个从库永远没流量」或「一个从库挂了把整体 P99 拖垮」 */
console.log('\n[多从库]');
check('支持多从库地址（MYSQL_READ_HOSTS）', dbSrc.includes('MYSQL_READ_HOSTS'));
check('从库列表解析失败会明确报错（不静默忽略）',
  /从库地址格式不对/.test(dbSrc));
check('读请求按轮询分发', dbSrc.includes('pickReplica') && dbSrc.includes('cursor'));
check('故障从库有冷却期，冷却期内跳过',
  dbSrc.includes('READ_COOLDOWN_MS') && dbSrc.includes('downUntil'));
check('冷却到期自动重新参与（无需重启）', /downUntil\s*<=\s*now/.test(dbSrc));
check('探活逐个节点返回（不只报一个整体状态）',
  dbSrc.includes('replicaPing') && /nodes/.test(dbSrc) && /up:\s*up|up,/.test(dbSrc));
check('探活成功会解除冷却（比死等更快恢复）', /downUntil\s*=\s*0/.test(dbSrc));
check('关闭服务时逐个池都 end（避免留下幽灵连接）',
  /replicas\.map\(r\s*=>\s*r\.pool\.end\(\)/.test(dbSrc));
check('.env.example 说明多从库写法与冷却参数',
  envExample.includes('MYSQL_READ_HOSTS') && envExample.includes('MYSQL_READ_COOLDOWN_MS'));

/* -------------------------------- 验证码 -------------------------------- */
/**
 * 验证码的关键不是"能不能生成图"，而是几条容易被改坏的性质：
 *   一次性、失败上限、频控原子性、存储降级策略。
 * 这些一旦退化，功能测试仍然全绿，但防刷能力实际已经没了。
 */
console.log('\n[验证码]');

const vcSrc = read('server/lib/verify-code.js');

check('图形码与短信码统一在 lib/verify-code.js', vcSrc.includes('issueCaptcha') && vcSrc.includes('sendSmsCode'));
check('验证码存缓存层（多实例共享），不落 MySQL',
  vcSrc.includes("require('../cache')") && !vcSrc.includes("require('../db')"));
check('字符集排除易混字符（0/O/1/I/L/S/Z）',
  vcSrc.includes('ALPHABET') && !/ALPHABET\s*=\s*'[^']*[01OIL SZ]/.test(vcSrc));
check('图形码为重绘 SVG（零外部依赖）', vcSrc.includes('captchaSvg') && vcSrc.includes('<svg'));
check('校验成功后立即删除（一次性，防重放）',
  /if\s*\(normalizeCode\(input\)\s*===\s*normalizeCode\(rec\.text\)\)\s*\{\s*await cache\.del/.test(vcSrc));
check('输错达上限即作废', vcSrc.includes('CAPTCHA_MAX_FAILS') && vcSrc.includes("reason: 'used-up'"));
check('重写计数时保留原剩余有效期（不因输错而续命）',
  /const left = Math\.max\(1000/.test(vcSrc));
check('短信 60 秒间隔用 SETNX 原子锁（防并发重复发送）',
  vcSrc.includes('setNx') && vcSrc.includes('SMS_INTERVAL_MS'));
check('短信有每日与单 IP 双层额度', vcSrc.includes('SMS_DAILY_MAX') && vcSrc.includes('SMS_IP_HOURLY_MAX'));
check('日志里的手机号脱敏', vcSrc.includes('maskPhone') && /\[sms\].*maskPhone/.test(vcSrc));
check('生产环境不下发验证码（SMS_ECHO 受 NODE_ENV 约束）',
  /SMS_ECHO/.test(vcSrc) && /NODE_ENV !== 'production'/.test(vcSrc));
check('存储不可用时不放行密码爆破（登录挑战降级有日志）',
  /验证码存储不可用/.test(read('server/routes/auth.js')));
check('缓存驱动补齐了原子原语（setNx / incr / ttl）',
  read('server/cache/index.js').includes('setNx') && read('server/cache/redis.js').includes('INCR'));
check('Redis 计数用 Lua 保证 INCR+PEXPIRE 原子',
  read('server/cache/redis.js').includes('INCR_SCRIPT') && /redis\.call\('INCR'/.test(read('server/cache/redis.js')));
check('内存驱动与 Redis 的计数语义一致（值即可计数）',
  /hit\.value\s*=\s*Number\(hit\.value\)\s*\+\s*1/.test(read('server/cache/memory.js')));
check('.env.example 含验证码全部可调项',
  envExample.includes('CAPTCHA_MODE') && envExample.includes('SMS_DAILY_MAX') && envExample.includes('SMS_ECHO'));

/* -------------------------------- 上传 -------------------------------- */
/**
 * 文件上传的安全点几乎全在「有没有校验」，而不是「能不能传」：
 * 少一道魔数校验，就能把 .html/.svg 传成图片；少一个体积上限，磁盘半天就满。
 */
console.log('\n[上传]');

const uploadSrc = read('server/lib/upload.js');
const reviewRoute = read('server/routes/reviews.js');

check('晒图接口存在且接入了保存逻辑',
  reviewRoute.includes('saveReviewImages') && uploadSrc.includes('async function saveReviewImages'));
check('限制单次最多 3 张', uploadSrc.includes('MAX_FILES') && /MAX_FILES\s*=\s*3/.test(uploadSrc));
check('MIME 白名单只有 jpeg/png/webp（不含 svg）',
  uploadSrc.includes("'image/jpeg'") && uploadSrc.includes("'image/webp'") && !/ALLOWED[^}]*svg/i.test(uploadSrc));
check('校验文件头魔数（不只看 MIME）',
  uploadSrc.includes('function sniff') && /0xff.*0xd8.*0xff/.test(uploadSrc));
check('限制解码后大小（不是 base64 字符串长度）',
  /buf\.length > MAX_BYTES/.test(uploadSrc));
check('文件名服务端随机生成（不用客户端名字）',
  uploadSrc.includes('crypto.randomBytes') && !/originalname|filename/.test(uploadSrc));
check('写盘失败会清理已写入的文件',
  /unlink/.test(uploadSrc) && /written\.map/.test(uploadSrc));
check('只有评价接口放宽 body 上限（其余仍 128kb）',
  read('server/index.js').includes("app.use('/api/reviews', express.json({ limit: '6mb' }))")
  && read('server/index.js').includes("express.json({ limit: '128kb' })"));
check('上传目录已加入 .gitignore', read('.gitignore').includes('public/uploads'));
check('存在 test:upload 脚本且纳入 verify',
  !!pkg.scripts['test:upload'] && /test:upload/.test(pkg.scripts.verify || ''));

/* ------------------------------ 运维脚本 ------------------------------ */
console.log('\n[运维脚本]');

check('写链路压测脚本存在且在 npm scripts 里',
  exists('scripts/order-load.js') && !!pkg.scripts['load:order']);
check('压测会清理测试订单并恢复库存（不留脏数据）',
  /UPDATE product_skus SET stock=\?/.test(read('scripts/order-load.js')));
check('索引体检覆盖关键查询（≥8 条）',
  (read('scripts/explain-check.js').match(/name: '/g) || []).length >= 8);
check('索引体检区分「小表全扫」与「大表全扫」',
  read('scripts/explain-check.js').includes('SMALL_TABLE'));
check('备份脚本用 --single-transaction（不锁表）',
  read('scripts/backup.js').includes('--single-transaction'));
check('备份包含用户上传文件（否则恢复后晒图全 404）',
  read('scripts/backup.js').includes('UPLOAD_DIR') && read('scripts/backup.js').includes('copyUploads'));
check('备份目录已加入 .gitignore', read('.gitignore').includes('backups/'));
check('verify 里跑索引体检', /check:sql/.test(pkg.scripts.verify || ''));

/* ------------------------------ 备份校验 ------------------------------ */
/**
 * 恢复演练脚本最危险的地方是「把恢复打到生产库上」——那不是演练，是事故。
 * 所以这里的检查重点不是「有没有这个脚本」，而是几条防呆：
 * 临时库名断言、只改写 CREATE/USE 行、结束必删临时库。
 */
console.log('\n[备份校验]');

const bkVerify = exists('scripts/backup-verify.js') ? read('scripts/backup-verify.js') : '';

check('存在备份校验脚本且已注册到 npm scripts', !!bkVerify && !!pkg.scripts['backup:verify']);
check('临时库名由源库派生（不会写死成生产库名）',
  /VERIFY_DB\s*=\s*`\$\{cfg\.database\}_verify`/.test(bkVerify));
check('恢复前断言临时库 ≠ 源库（防误删生产库）',
  /VERIFY_DB === cfg\.database/.test(bkVerify) && /拒绝执行|process\.exit\(1\)/.test(bkVerify));
check('只改写 CREATE DATABASE / USE 行（不全局替换库名）',
  /CREATE DATABASE/i.test(bkVerify) && /USE `/.test(bkVerify) && !/replace\(\/jiayu/g.test(bkVerify));
check('校验结束会 DROP 临时库', /DROP DATABASE IF EXISTS/.test(bkVerify));
check('比对不只行数，还比金额汇总', /SUM\(pay_amount\)/.test(bkVerify) && /SUM\(price\*qty\)/.test(bkVerify));
check('校验上传文件与库内引用是否对得上', /public.*uploads|UPLOAD_DIR/.test(bkVerify) && /referenced/.test(bkVerify));
check('权限不足时给出 GRANT 提示（不是裸报 Access denied）',
  /GRANT ALL PRIVILEGES ON/.test(bkVerify));
check('支持用独立管理账号建临时库（MYSQL_ADMIN_USER）',
  /MYSQL_ADMIN_USER/.test(bkVerify));
check('.env.example 说明校验用的管理账号', envExample.includes('MYSQL_ADMIN_USER'));

const bkSrc = read('scripts/backup.js');
check('备份时生成 manifest.json（恢复演练的比对基准）',
  /manifest\.json/.test(bkSrc) && /JSON\.stringify\(manifest/.test(bkSrc));
check('清单在 dump 之前采集（否则分不清「少了行」是回退还是丢失）',
  bkSrc.indexOf('collectManifest()') > -1
  && bkSrc.indexOf('collectManifest()') < bkSrc.indexOf('dumpDatabase('));
check('清单记录 dump 的 sha256（能发现文件被替换/复制不完整）',
  /sha256:\s*await sha256File/.test(bkSrc) && /sha256File/.test(bkVerify));
check('恢复校验以清单为基准，不拿线上库比对（避免备份后有写入就误报）',
  /manifest\.tables/.test(bkVerify) && /manifest\.sums/.test(bkVerify));
check('行数是单边判定：不得少于清单，多出来算备份期间新写入',
  /少于备份时/.test(bkVerify) && /比备份时多/.test(bkVerify));
check('恢复后跑数据不变量检查（≥8 条：孤儿行、库存守恒、退款不超额等）',
  /INVARIANTS/.test(bkVerify) && (bkVerify.match(/sql: '/g) || []).length >= 8);
check('备份后提示跑恢复演练', /backup:verify/.test(bkSrc));

/* ------------------------------ 双机高可用 ------------------------------ */
/**
 * keepalived 的配置错误几乎都是「静默」的：
 * 两台 virtual_router_id 不一致 → 永远不切换，日志却一切正常；
 * priority 写成一样 → 谁先起谁当主，重启一次就换人；
 * 忘了 unicast_peer → 云上收不到通告，两台都自称 MASTER（脑裂）。
 * 这些都没法靠"跑一下"发现，只能静态比对两份配置。
 */
console.log('\n[双机高可用]');

const kaMaster = exists('deploy/ha/keepalived-master.conf') ? read('deploy/ha/keepalived-master.conf') : '';
const kaBackup = exists('deploy/ha/keepalived-backup.conf') ? read('deploy/ha/keepalived-backup.conf') : '';
const chkScript = exists('deploy/ha/chk_mall.sh') ? read('deploy/ha/chk_mall.sh') : '';
const haCompose = exists('deploy/ha/docker-compose.ha.yml') ? read('deploy/ha/docker-compose.ha.yml') : '';
const haUpstream = exists('deploy/ha/upstream.conf') ? read('deploy/ha/upstream.conf') : '';

const grab = (src, re) => (src.match(re) || [])[1] || '';

check('两份 keepalived 配置都存在', !!kaMaster && !!kaBackup);
check('virtual_router_id 一致（不一致就永远不切换）',
  grab(kaMaster, /virtual_router_id\s+(\d+)/) === grab(kaBackup, /virtual_router_id\s+(\d+)/)
  && !!grab(kaMaster, /virtual_router_id\s+(\d+)/),
  `${grab(kaMaster, /virtual_router_id\s+(\d+)/)} / ${grab(kaBackup, /virtual_router_id\s+(\d+)/)}`);
check('priority 不同（相同会导致谁先起谁是主，重启就换人）',
  grab(kaMaster, /priority\s+(\d+)/) !== grab(kaBackup, /priority\s+(\d+)/),
  `${grab(kaMaster, /priority\s+(\d+)/)} vs ${grab(kaBackup, /priority\s+(\d+)/)}`);
check('两台都配置了 unicast（云 VPC 禁组播，多播模式收不到通告）',
  /unicast_src_ip/.test(kaMaster) && /unicast_src_ip/.test(kaBackup)
  && /unicast_peer/.test(kaMaster) && /unicast_peer/.test(kaBackup));
check('单播地址互为对方（写反了就是自己发给自己）',
  grab(kaMaster, /unicast_src_ip\s+([\d.]+)/) === grab(kaBackup, /unicast_peer\s*\{\s*([\d.]+)/)
  && grab(kaBackup, /unicast_src_ip\s+([\d.]+)/) === grab(kaMaster, /unicast_peer\s*\{\s*([\d.]+)/),
  `${grab(kaMaster, /unicast_src_ip\s+([\d.]+)/)} ⇄ ${grab(kaBackup, /unicast_src_ip\s+([\d.]+)/)}`);
check('VIP 在两份配置里相同',
  grab(kaMaster, /virtual_ipaddress\s*\{\s*([\d.]+)/) === grab(kaBackup, /virtual_ipaddress\s*\{\s*([\d.]+)/));
check('都配置了 nopreempt（避免主机恢复后来回抖动）',
  /nopreempt/.test(kaMaster) && /nopreempt/.test(kaBackup));
check('健康检查挂了 track_script 且有 fall 计数',
  /track_script/.test(kaMaster) && /fall\s+\d+/.test(kaMaster) && /weight\s+-\d+/.test(kaMaster));
check('健康检查脚本给 curl 设了超时（否则会超过 keepalived timeout 被杀）',
  /curl[^\n]*-m\s+\d/.test(chkScript));
check('503 判健康、502 判死（数据库全局故障时不该切 VIP）',
  /503/.test(chkScript) && /502/.test(chkScript));
check('切换会写状态日志（RTO 的证据来源）',
  exists('deploy/ha/notify.sh') && /notify_master/.test(kaMaster));

check('HA 覆盖层把 app 端口绑到内网 IP，不绑 0.0.0.0（3000 无鉴权，不能碰公网）',
  /\$\{PRIVATE_IP[^}]*\}:3000:3000/.test(haCompose),
  '需要 export PRIVATE_IP=本机内网 IP');
check('HA upstream 配了两台 app 且带被动健康检查',
  (haUpstream.match(/server\s+[\d.]+:3000/g) || []).length === 2 && /max_fails/.test(haUpstream));

/* ------------------------- 阿里云 HaVip 专有检查 ------------------------- */
// HAVIP 的行为和自建 VIP 不一样：ARP 由平台终结、映射由平台维护、只支持单播、
// 必须同交换机、公网要单独绑 EIP。这些前置漏一个，配置再对也不通，
// 而且现场很难看出来 —— 所以把文档里的前置条件也纳入检查。
const haReadme = exists('deploy/ha/README.md') ? read('deploy/ha/README.md') : '';

check('两份配置都带官方示例的 garp 参数（不同 keepalived 版本行为不一致）',
  /garp_master_delay/.test(kaMaster) && /garp_master_delay/.test(kaBackup)
  && /garp_master_refresh/.test(kaMaster));
check('两份配置都 track_interface 盯住网卡（网卡掉了应立刻让出）',
  /track_interface/.test(kaMaster) && /track_interface/.test(kaBackup));
check('配置说明 HaVip 由平台维护映射，不靠自己发 ARP',
  /平台/.test(kaMaster) && /映射/.test(kaMaster),
  '写清了才不会去机房经验里找答案');
check('文档覆盖 HaVip 前置：配额申请 / 同交换机 / EIP',
  /配额/.test(haReadme) && /同一交换机|同交换机/.test(haReadme) && /EIP/.test(haReadme));
check('文档说明 HaVip 只支持单播（不支持广播/组播）',
  /单播/.test(haReadme) && /组播|广播/.test(haReadme));
check('文档给了「切不动」的排查顺序',
  /排查顺序|切不动/.test(haReadme));

/* ------------------------------ Redis 集群 ------------------------------ */
/**
 * 集群改造的风险点全是"静默"的：
 *   只扫一个 master → 另两片的缓存永远删不掉，用户看旧价；
 *   多 key DEL 跨 slot   → 报错被 catch 掉，日志一行 warn 就过去了。
 * 这些跑单机测试永远发现不了，所以把关键实现点做成静态检查。
 */
console.log('\n[Redis 集群]');

const redisConn = exists('server/lib/redis-conn.js') ? read('server/lib/redis-conn.js') : '';
const cacheSrc = read('server/cache/redis.js');
const limitSrc = read('server/limit/redis.js');
const haIndexSrc = read('server/index.js');

check('存在统一的 Redis 连接工厂（单机/集群同一入口）', !!redisConn);
check('缓存与限流都走 conn.create()，不再各自 createClient',
  /conn\.create\(\)/.test(cacheSrc) && /conn\.create\(\)/.test(limitSrc)
  && !/createClient/.test(cacheSrc) && !/createClient/.test(limitSrc));
check('集群下逐个 master 扫描（只扫一个节点会漏删且不报错）',
  /client\.masters/.test(redisConn) && /node\.client/.test(redisConn));
check('多 key 删除有 CROSSSLOT 退化路径（兼容老版本客户端）',
  /CROSSSLOT|same slot/i.test(redisConn));
check('集群节点地址格式错误会直接抛错（静默忽略会变成连单机）',
  /格式错误/.test(redisConn));
check('.env.example 说明 REDIS_CLUSTER_NODES', envExample.includes('REDIS_CLUSTER_NODES'));
check('健康检查暴露 cache.topology（区分单机/哨兵/集群）',
  /topology/.test(haIndexSrc) && /redisConn\.isCluster/.test(haIndexSrc));
check('存在集群集成验证脚本且已登记 npm script',
  exists('scripts/redis-cluster-test.js') && !!pkg.scripts['test:cluster']);
check('集群适配层有单测并纳入 test:unit',
  exists('test/redis-cluster.test.js') && /redis-cluster\.test\.js/.test(pkg.scripts['test:unit'] || ''));
check('.env.example 说明 REDIS_SENTINELS（哨兵是默认方案）',
  envExample.includes('REDIS_SENTINELS') && envExample.includes('REDIS_SENTINEL_NAME'));
check('连接工厂支持哨兵拓扑（createSentinel）',
  /createSentinel/.test(redisConn) && /isSentinel/.test(redisConn));
check('哨兵解析与优先级有单测并纳入 test:unit',
  exists('test/redis-sentinel.test.js') && /redis-sentinel\.test\.js/.test(pkg.scripts['test:unit'] || ''));

/* -------------------------------- 结果 -------------------------------- */
console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项\n`);
if (fail) {
  console.log('失败项：');
  failures.forEach(f => console.log('  - ' + f));
  console.log('');
}
process.exit(fail === 0 ? 0 : 1);
