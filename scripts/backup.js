/**
 * 备份：数据库全量 + 用户上传文件
 *
 * 为什么两样都要备：
 *   数据库里有订单和商品，丢了业务就停了；
 *   public/uploads 里是买家晒图，数据库里只存路径 —— 只备库不备文件，
 *   恢复后所有评价图都是 404，而且没法从任何地方再生成。
 *
 * 为什么用 --single-transaction：
 *   InnoDB 下它会开一个一致性快照读，备份期间不锁表，业务可以继续写。
 *   不加这个参数（或用 --lock-tables）会在备份时把表锁住，线上等于短暂停服。
 *
 * 用法：
 *   node scripts/backup.js                 # 备份到 backups/<时间戳>/
 *   node scripts/backup.js --keep=14       # 保留 14 天（默认 7）
 *   node scripts/backup.js --dir=D:/bak    # 指定备份根目录
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '..');
const arg = (name, def) => {
  const hit = process.argv.slice(2).find(a => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : def;
};

const KEEP_DAYS = Number(arg('keep', 7));
const BACKUP_ROOT = path.resolve(arg('dir', path.join(ROOT, 'backups')));
const UPLOAD_DIR = path.join(ROOT, 'public', 'uploads');

const cfg = {
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: process.env.MYSQL_PORT || '3306',
  user: process.env.MYSQL_USER || 'jiayu',
  password: process.env.MYSQL_PASSWORD || 'jiayu_dev_pwd',
  database: process.env.MYSQL_DATABASE || 'jiayu'
};

/** 找 mysqldump：优先环境变量，其次 PATH，最后常见的免安装路径 */
function findMysqldump() {
  if (process.env.MYSQLDUMP && fs.existsSync(process.env.MYSQLDUMP)) return process.env.MYSQLDUMP;
  const candidates = [
    'C:/Users/wjl/.local/mysql-8.4.3-winx64/bin/mysqldump.exe',
    '/usr/bin/mysqldump',
    '/usr/local/bin/mysqldump',
    '/usr/local/mysql/bin/mysqldump'
  ];
  return candidates.find(p => fs.existsSync(p)) || 'mysqldump';
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const human = bytes => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/**
 * 备份清单：在 dump **之前**采集当前库的行数与金额汇总
 *
 * 为什么要有这份清单：
 *   「备份能恢复」需要一个比对基准。拿恢复结果和「现在的线上库」比是错的 ——
 *   备份之后业务还在写，行数必然对不上，天天误报，最后没人看这个校验。
 *   正确的基准是「备份那一刻的数据状态」。
 *
 * 为什么在 dump 之前取：
 *   mysqldump 的快照是「开始 dump 那一刻」，采集在前 → 快照只会包含更多写入。
 *   于是判定规则变成单边的：恢复后行数 **不得少于** 清单，多了是备份期间有新写入（正常）。
 *   反过来（dump 后再采集）就分不清「少了行」是正常回退还是数据丢失。
 *
 * 也顺便记录 dump 的 sha256：备份文件被人替换、复制不完整（大小对但内容坏）能查出来。
 */
async function collectManifest() {
  const conn = await mysql.createConnection({
    host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, database: cfg.database
  });
  try {
    const [tables] = await conn.query(
      'SELECT table_name tn FROM information_schema.tables WHERE table_schema=? AND table_type=? ORDER BY table_name',
      [cfg.database, 'BASE TABLE']
    );
    const counts = {};
    for (const t of tables) {
      const [r] = await conn.query(`SELECT COUNT(*) n FROM \`${t.tn}\``);
      counts[t.tn] = Number(r[0].n);
    }

    const [[sum]] = await conn.query(`
      SELECT (SELECT COALESCE(SUM(stock),0) FROM products) productStock,
             (SELECT COALESCE(SUM(stock),0) FROM product_skus) skuStock,
             (SELECT COALESCE(SUM(pay_amount),0) FROM orders) gmv,
             (SELECT COALESCE(SUM(price*qty),0) FROM order_items) itemAmount,
             (SELECT COALESCE(SUM(amount),0) FROM refunds) refundAmount`);

    return {
      createdAt: new Date().toISOString(),
      database: cfg.database,
      source: `${cfg.host}:${cfg.port}`,
      tables: counts,
      sums: {
        productStock: Number(sum.productStock),
        skuStock: Number(sum.skuStock),
        gmv: Number(sum.gmv),
        itemAmount: Number(sum.itemAmount),
        refundAmount: Number(sum.refundAmount)
      }
    };
  } finally {
    await conn.end().catch(() => {});
  }
}

/** 大文件 sha256：流式计算，不把整个备份读进内存 */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', chunk => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

async function dumpDatabase(outFile) {
  const dump = findMysqldump();
  const args = [
    `--host=${cfg.host}`, `--port=${cfg.port}`, `--user=${cfg.user}`,
    '--single-transaction',      // 一致性快照，不锁表
    '--quick',                   // 逐行取，不把整表塞进内存
    '--routines', '--events',    // 存储过程/事件（本项目没有，但模板要通用）
    '--default-character-set=utf8mb4',
    '--databases', cfg.database
  ];

  const child = spawn(dump, args, {
    env: { ...process.env, MYSQL_PWD: cfg.password },  // 用环境变量传密码，避免出现在 ps 里
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });

  const gzip = zlib.createGzip({ level: 9 });
  const out = fs.createWriteStream(outFile);

  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`mysqldump 退出码 ${code}：${stderr.slice(0, 300)}`));
    });
  });

  await Promise.all([pipeline(child.stdout, gzip, out), done]);
  return outFile;
}

/**
 * 上传目录：直接递归复制，不打包
 *
 * 试过 tar 但放弃：Node 的 spawn 在 Windows 上走系统 PATH，找不到 Git Bash 里的 tar；
 * 而调用 C://Windows//System32//tar.exe 又会在别的机器上失效。
 * 上传文件本来就不大（每张 100~300KB），复制比「引入压缩依赖」更省事，
 * 恢复时也是直接 cp 回去，少一步解压。
 */
async function copyUploads(destDir) {
  if (!fs.existsSync(UPLOAD_DIR)) return 0;
  let count = 0;
  let bytes = 0;
  const walk = dir => {
    for (const name of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, name.name);
      if (name.isDirectory()) { walk(full); continue; }
      count += 1;
      bytes += fs.statSync(full).size;
    }
  };
  walk(UPLOAD_DIR);
  if (!count) return 0;

  // 不用 fs.cpSync：在 Node 22 + Windows 上实测会让进程直接以 127 退出（无任何报错），
  // 手动递归复制虽然笨，但行为可预期，跨平台也稳
  const copyDir = (src, dst) => {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      const from = path.join(src, e.name);
      const to = path.join(dst, e.name);
      if (e.isDirectory()) copyDir(from, to);
      else fs.copyFileSync(from, to);
    }
  };
  copyDir(UPLOAD_DIR, destDir);
  return { count, bytes };
}

/** 清理过期备份目录 */
function prune() {
  if (!fs.existsSync(BACKUP_ROOT)) return [];
  const deadline = Date.now() - KEEP_DAYS * 86400e3;
  const removed = [];
  for (const name of fs.readdirSync(BACKUP_ROOT)) {
    const dir = path.join(BACKUP_ROOT, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    if (fs.statSync(dir).mtimeMs < deadline) {
      fs.rmSync(dir, { recursive: true, force: true });
      removed.push(name);
    }
  }
  return removed;
}

(async () => {
  const started = Date.now();
  const dir = path.join(BACKUP_ROOT, stamp());
  fs.mkdirSync(dir, { recursive: true });

  console.log(`\n备份 → ${dir}\n`);

  // 清单必须在 dump 之前取，语义见 collectManifest() 注释
  const manifest = await collectManifest();
  const totalRows = Object.values(manifest.tables).reduce((a, b) => a + b, 0);
  console.log(`  · 清单 ${Object.keys(manifest.tables).length} 张表 / ${totalRows} 行（恢复演练的比对基准）`);

  const sql = await dumpDatabase(path.join(dir, 'database.sql.gz'));
  console.log(`  ✓ 数据库 ${cfg.database} → ${path.basename(sql)}（${human(fs.statSync(sql).size)}）`);

  manifest.dump = {
    file: 'database.sql.gz',
    bytes: fs.statSync(sql).size,
    sha256: await sha256File(sql)
  };

  const up = await copyUploads(path.join(dir, 'uploads'));
  manifest.uploads = up ? { count: up.count, bytes: up.bytes } : { count: 0, bytes: 0 };
  if (up) console.log(`  ✓ 上传文件 → uploads/（${up.count} 个，${human(up.bytes)}）`);
  else console.log('  · 没有上传文件，跳过');

  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`  ✓ 清单与校验和 → manifest.json（sha256 ${manifest.dump.sha256.slice(0, 12)}…）`);

  const removed = prune();
  if (removed.length) console.log(`  · 清理过期备份 ${removed.length} 个（保留 ${KEEP_DAYS} 天）`);

  console.log(`\n✅ 完成，用时 ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
  console.log('下一步：npm run backup:verify —— 真正恢复到临时库，比对行数与数据不变量');
  console.log('恢复步骤（务必先在空库演练一遍，别等真出事才第一次用）：');
  console.log(`  gunzip -c ${path.join(dir, 'database.sql.gz')} | MYSQL_PWD=*** mysql -h${cfg.host} -u${cfg.user} ${cfg.database}`);
  console.log(`  cp -r ${path.join(dir, 'uploads')} public/     # 上传文件（先确保目录存在）\n`);
})().catch(err => {
  console.error('\n备份失败：', err.message, '\n');
  process.exit(1);
});
