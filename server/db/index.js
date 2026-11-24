/**
 * 数据层入口（MySQL 8.0+）—— 现已支持读写分离
 *
 * 三层结构没变，变的只是 ex 的分发逻辑：
 *   业务代码（routes / lib）→ ex.prepare(sql) → 按 SQL 类型自动选池 → 主库 / 从库
 *
 * 为什么要做「SQL 类型自动判断」而不是让每个 repo 传 read/write：
 *   1. repo 层有 100 多条语句，逐个标注意味着改 12 个文件，且以后新增语句容易忘
 *   2. 写错标记的代价很隐蔽：本该走主库的写走了从库（从库 readonly 会报错），
 *      或者本该读从库的走了主库（不会报错，只是读库白建了，永远发现不了）
 *   3. 判断规则收敛在一个纯函数里，可以单测；repo 一行不改
 *
 * 但自动判断有两个必须显式兜底的地方：
 *   - 加锁读（SELECT ... FOR UPDATE）必须走主库，否则锁的是从库的行，事务保护失效
 *   - 「写后立即读」（下单后马上看订单）可能读到复制延迟的旧数据，需要 ex.primary
 */

const mysql = require('mysql2/promise');
const { AsyncLocalStorage } = require('async_hooks');

/* ------------------------------ 连接配置 ------------------------------ */

const writeCfg = {
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'jiayu',
  password: process.env.MYSQL_PASSWORD || 'jiayu_dev_pwd',
  database: process.env.MYSQL_DATABASE || 'jiayu'
};

/**
 * 读库配置：支持 0 个（读写同库）、1 个、N 个从库。
 *
 *   MYSQL_READ_HOSTS=10.0.0.11:3306,10.0.0.12:3306     ← 一主两从
 *   MYSQL_READ_HOST=10.0.0.11                          ← 单个从库（兼容旧配置）
 *
 * 不配任何一个时从库列表为空 → 读写全部走主库，单机开发无需改动。
 * 这种「可降级为单库」的设计，好处是同一份代码既能本地跑也能上生产。
 */
function parseReplicaSpecs() {
  const specs = [];
  const multi = process.env.MYSQL_READ_HOSTS;

  if (multi && multi.trim()) {
    for (const item of multi.split(',')) {
      const spec = item.trim();
      if (spec) specs.push(spec);
    }
  } else if (process.env.MYSQL_READ_HOST) {
    const host = process.env.MYSQL_READ_HOST;
    const port = process.env.MYSQL_READ_PORT;
    specs.push(port ? `${host}:${port}` : host);
  }

  return specs.map(spec => {
    // 只解析 host / host:port 两种写法；
    // 写成 IPv6 或 redis:// 这类带协议的地址会在这里显式报错，而不是连不上时才发现
    const m = spec.match(/^([^:/\s]+)(?::(\d{1,5}))?$/);
    if (!m) {
      throw new Error(`[db] 从库地址格式不对：${spec}（应为 host 或 host:port）`);
    }
    return { host: m[1], port: Number(m[2] || 3306) };
  });
}

const readCfgs = parseReplicaSpecs().map(({ host, port }) => ({
  host,
  port,
  user: process.env.MYSQL_READ_USER || writeCfg.user,
  password: process.env.MYSQL_READ_PASSWORD || writeCfg.password,
  database: process.env.MYSQL_READ_DATABASE || writeCfg.database
}));

const poolOptions = limit => ({
  waitForConnections: true,
  connectionLimit: limit,
  queueLimit: 0,
  charset: 'utf8mb4',
  timezone: '+08:00',
  // DECIMAL 默认读成字符串，这里转成 number，前端无需改动
  decimalNumbers: true,
  // 一次查多行时避免把 Date 转成宽松格式（本项目时间字段是 VARCHAR，此项仅作保险）
  dateStrings: true,
  namedPlaceholders: false,
  multipleStatements: false
});

const pool = mysql.createPool({
  ...writeCfg,
  ...poolOptions(Number(process.env.MYSQL_POOL || 10))
});

/**
 * 每个从库一个独立连接池 + 一份运行状态。
 *
 * downUntil 是「冷却截止时间」：某个从库报了连接类错误后，冷却期内不再把读发给它。
 * 没有这个冷却，每次读都要先等一遍 TCP 超时（默认可能几秒），
 * 从库慢速劣化时会把整体 P99 拖垮 —— 比直接降级还糟。
 */
const READ_COOLDOWN_MS = Number(process.env.MYSQL_READ_COOLDOWN_MS || 5000);
const READ_POOL_LIMIT = Number(process.env.MYSQL_READ_POOL || 10);

const replicas = readCfgs.map(cfg => ({
  cfg,
  pool: mysql.createPool({ ...cfg, ...poolOptions(READ_POOL_LIMIT) }),
  queries: 0,
  errors: 0,
  downUntil: 0,
  lastError: null
}));

const splitEnabled = replicas.length > 0;

// 兼容旧引用：readPool 指向第一个从库池（无从库时就是主库池）
const readPool = splitEnabled ? replicas[0].pool : pool;

/** 轮询游标：让读请求在多个从库间均匀分布，而不是永远打第一个 */
let cursor = 0;

/**
 * 选一个可用的从库，全部处于冷却期时返回 null（本次读降级主库）。
 * 冷却时间一到自动重新参与轮询，不需要人工介入或重启。
 */
function pickReplica() {
  const now = Date.now();
  for (let i = 0; i < replicas.length; i++) {
    const idx = (cursor + i) % replicas.length;
    if (replicas[idx].downUntil <= now) {
      cursor = (idx + 1) % replicas.length;
      return replicas[idx];
    }
  }
  return null;
}

/* ---------------------------- 读写判定（纯函数） ---------------------------- */

// 只有这些开头才可能是只读语句
const READ_START = /^\s*(?:select|show|describe|desc|explain)\b/i;

// 看着像 SELECT，其实必须走主库：加锁读、导出文件
const PRIMARY_HINT = /\b(?:for\s+update|for\s+share|lock\s+in\s+share\s+mode|into\s+outfile|into\s+dumpfile)\b/i;

/**
 * 这条 SQL 能不能发给从库？
 * 注意：带 CTE 的 `WITH ... SELECT` 目前一律判为写（走主库），
 * 因为无法可靠判断 CTE 内部是否包含 INSERT/UPDATE。项目里没有 CTE，先按保守处理。
 */
function isReadOnly(sql) {
  const s = String(sql || '').trim();
  if (!READ_START.test(s)) return false;
  return !PRIMARY_HINT.test(s);
}

/* ------------------------ 请求级「已写过」标记 ------------------------ */

/**
 * 为什么需要它：
 *
 * 读写分离下「写主库、读从库」有两个层次的问题。
 *   - 第一条容易发现：加锁读、事务必须走主库；
 *   - 第二条很难发现：**同一请求里写完立刻回读**。主库提交了，从库的 binlog
 *     还没应用，SELECT 拿回来是 undefined，然后在 `user.id` 上抛 TypeError，
 *     变成 500「服务器开小差了」——可实际上写是成功的。
 *       · 注册：INSERT 后回读自己那行去签 token
 *       · 地址：INSERT 后回读，把新建的地址返回给前端
 *     这一类问题在本地单库环境永远复现不了，一上双机就随机出现。
 *
 * 做法：用 AsyncLocalStorage 给每个 HTTP 请求开一个作用域，
 * 只要该请求内发生过任何写（含开启事务），后续 SELECT 一律走主库。
 *
 * 为什么不用「在 repo 里逐个标注 ex.primary」：
 *   现在 12 个仓储文件、100 多条语句，靠人记必然漏；
 *   而这个判断本身就属于数据层的职责，收敛在这里才不会被新接口绕过。
 *   ex.primary 仍然保留，用于「跨请求也要强一致」的少数场景（如地址列表）。
 */
const writeCtx = new AsyncLocalStorage();

/** 标记当前请求已经写过库（不在请求作用域内时静默忽略，比如种子脚本） */
function markWrote() {
  const store = writeCtx.getStore();
  if (store) store.wrote = true;
}

/** 当前请求是否已经写过库 */
function hasWrote() {
  const store = writeCtx.getStore();
  return !!(store && store.wrote);
}

/** express 中间件：为每个请求开一个独立标记（必须挂在路由之前） */
function requestScope() {
  return (req, res, next) => writeCtx.run({ wrote: false }, next);
}

/* ------------------------------- 执行器 ------------------------------- */

/**
 * 把连接（池或事务连接）包成固定执行器 —— 事务用这个，不参与路由。
 *
 * 用 query 而不是 execute：
 *   execute 走服务端预处理，语句会被缓存（默认上限 16000）。
 *   本项目的 SQL 大量按条件动态拼接（列表、报表），缓存会迅速膨胀，
 *   而 query 同样是参数化转义、能防注入，更适合这种场景。
 */
function wrap(conn) {
  const run = async (sql, params) => {
    const [result] = await conn.query(sql, params);
    return result;
  };

  return {
    prepare(sql) {
      return {
        async get(...params) {
          const rows = await run(sql, params);
          return Array.isArray(rows) ? rows[0] : undefined;
        },
        async all(...params) {
          const rows = await run(sql, params);
          return Array.isArray(rows) ? rows : [];
        },
        async run(...params) {
          const r = await run(sql, params);
          // UPDATE / DELETE / INSERT 返回 ResultSetHeader
          if (Array.isArray(r)) return { changes: 0, lastInsertRowid: 0 };
          return { changes: Number(r.affectedRows || 0), lastInsertRowid: Number(r.insertId || 0) };
        }
      };
    },
    /** 直接拿原始结果，DDL 与多语句场景用 */
    async query(sql, params = []) {
      return run(sql, params);
    }
  };
}

/** 这些错误码说明「从库本身不可用」，可以降级到主库；其他错误（语法、约束）必须抛出去 */
const REPLICA_DOWN = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'PROTOCOL_CONNECTION_LOST',
  'ER_CON_COUNT_ERROR',
  'ENOTFOUND'
]);

const used = { primary: 0, replica: 0, fallback: 0 };

/**
 * 生成本项目的默认执行器：读走从库、写与加锁读走主库。
 *
 * 从库选择顺序：
 *   1. 轮询下一个可用从库（跳过冷却中的）
 *   2. 该从库报连接类错误 → 标记冷却、本次降级主库
 *   3. 所有从库都在冷却 → 直接降级主库，不试探（避免每次读都等超时）
 */
function buildRouter() {
  const exec = async (sql, params, forcePrimary) => {
    const readOnly = isReadOnly(sql);

    // 写语句本身走主库，同时给「本请求」打上标记：
    // 之后同一请求里的 SELECT 一律走主库，避免读到尚未同步的从库
    if (!readOnly) markWrote();

    const wantReplica = splitEnabled && !forcePrimary && readOnly && !hasWrote();

    if (wantReplica) {
      const node = pickReplica();

      if (node) {
        try {
          const [rows] = await node.pool.query(sql, params);
          node.queries += 1;
          used.replica += 1;
          return rows;
        } catch (err) {
          node.errors += 1;

          // 语法错、约束错必须原样抛出；只有「库不可用」才降级，
          // 否则一条写错的 SQL 会静默变成「主库也能跑」的假象
          if (!REPLICA_DOWN.has(err.code)) throw err;

          node.downUntil = Date.now() + READ_COOLDOWN_MS;
          node.lastError = err.code;
          used.fallback += 1;
          console.warn(`[db] 从库 ${node.cfg.host}:${node.cfg.port} 不可用（${err.code}），`
            + `${READ_COOLDOWN_MS / 1000}s 内不再分配给读请求，本次降级主库`);
        }
      } else {
        used.fallback += 1;
      }
    }

    used.primary += 1;
    const [rows] = await pool.query(sql, params);
    return rows;
  };

  const build = forcePrimary => {
    const mk = (sql, force) => ({
      async get(...params) {
        const rows = await exec(sql, params, force);
        return Array.isArray(rows) ? rows[0] : undefined;
      },
      async all(...params) {
        const rows = await exec(sql, params, force);
        return Array.isArray(rows) ? rows : [];
      },
      async run(...params) {
        const r = await exec(sql, params, force);
        if (Array.isArray(r)) return { changes: 0, lastInsertRowid: 0 };
        return { changes: Number(r.affectedRows || 0), lastInsertRowid: Number(r.insertId || 0) };
      }
    });

    return {
      prepare: (sql, opts = {}) => mk(sql, forcePrimary || !!opts.primary),
      query: (sql, params = []) => exec(sql, params, true)
    };
  };

  const api = build(false);
  // 显式走主库的入口：写后立即读、报表类强一致查询用 ex.primary.prepare(...)
  api.primary = build(true);
  return api;
}

/** 不在事务里的默认执行器（自动读写路由） */
const ex = buildRouter();

/**
 * 取一条专用连接执行事务。
 * 事务一律走主库 —— 从库是只读的，写进事务里必然失败。
 * 注意：事务内所有语句必须用这里返回的 tx，不能用 ex，
 * 否则会跑到池里另一条连接上，那条语句就在事务之外执行，事务保护等于没做。
 */
async function beginTransaction() {
  // 事务只可能用于写（从库是只读的，写进去必然失败），
  // 所以开事务等同于「本请求写过」，之后用 ex 做的读要走主库 ——
  // 否则「事务里 INSERT + 事务外 SELECT 刚插的行」会读到从库的旧快照。
  markWrote();

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
  } catch (err) {
    conn.release();
    throw err;
  }
  return {
    tx: wrap(conn),
    async commit() { await conn.commit(); conn.release(); },
    async rollback() { try { await conn.rollback(); } finally { conn.release(); } }
  };
}

async function close() {
  await pool.end();
  // 池是一个个独立创建的，必须逐个关闭，否则进程退出时连接还挂着（数据库端看到幽灵连接）
  await Promise.all(replicas.map(r => r.pool.end().catch(() => {})));
}

/** 连不上库时给出可操作的提示，而不是一堆驱动堆栈 */
async function ping() {
  try {
    const [rows] = await pool.query('SELECT 1 AS ok');
    return rows[0].ok === 1;
  } catch (err) {
    const hint = err.code === 'ECONNREFUSED'
      ? `无法连接 MySQL（${writeCfg.host}:${writeCfg.port}）。请先启动数据库，或检查 MYSQL_HOST / MYSQL_PORT。`
      : err.code === 'ER_ACCESS_DENIED_ERROR'
        ? `MySQL 账号或密码错误（${writeCfg.user}）。请检查 MYSQL_USER / MYSQL_PASSWORD。`
        : err.code === 'ER_BAD_DB_ERROR'
          ? `数据库 ${writeCfg.database} 不存在，请先创建：CREATE DATABASE ${writeCfg.database} DEFAULT CHARSET utf8mb4;`
          : err.message;
    const e = new Error(hint);
    e.cause = err;
    throw e;
  }
}

/**
 * 从库健康检查（逐个探测）。注意它「不参与就绪判定」：
 * 从库短暂不可用时，读会自动降级主库，服务仍是可用的，
 * 此时把 Pod 从 LB 摘掉反而扩大故障面。
 *
 * 探测成功会顺手解除该节点的冷却 —— 比死等冷却到期恢复得更快，
 * 也解释了为什么「从库恢复后读流量会自己回来」。
 */
async function replicaPing() {
  if (!splitEnabled) return { enabled: false, ok: true, total: 0, up: 0, nodes: [] };

  const nodes = await Promise.all(replicas.map(async r => {
    const started = Date.now();
    try {
      const [rows] = await r.pool.query('SELECT 1 AS ok');
      const healthy = rows[0].ok === 1;
      if (healthy) r.downUntil = 0;
      return {
        host: r.cfg.host, port: r.cfg.port, ok: healthy,
        latencyMs: Date.now() - started, queries: r.queries, errors: r.errors
      };
    } catch (err) {
      return {
        host: r.cfg.host, port: r.cfg.port, ok: false,
        error: err.code || err.message, queries: r.queries, errors: r.errors
      };
    }
  }));

  const up = nodes.filter(n => n.ok).length;
  return { enabled: true, ok: up > 0, total: nodes.length, up, nodes };
}

/** 读写分流计数，健康检查与压测时观察实际分布 */
const stats = () => ({
  ...used,
  split: splitEnabled,
  replicas: replicas.map(r => ({
    host: r.cfg.host,
    port: r.cfg.port,
    available: r.downUntil <= Date.now(),
    queries: r.queries,
    errors: r.errors,
    lastError: r.lastError
  }))
});

module.exports = {
  pool,
  readPool,
  replicas,
  ex,
  wrap,
  beginTransaction,
  close,
  ping,
  replicaPing,
  stats,
  isReadOnly,
  requestScope,
  markWrote,
  hasWrote,
  cfg: writeCfg,
  readCfgs,
  readCfg: readCfgs[0] || null
};
