/**
 * 备份可用性校验：把备份真正恢复到临时库，再和备份清单比对
 *
 * 为什么必须做这件事：
 *   「备份文件存在」和「备份能恢复」是两件事。常见的失败模式有：
 *     - dump 中途断开，gz 是截断的（文件看着有，解压一半就报错）
 *     - 备份时漏了某张表（比如新加的表还在用旧脚本）
 *     - 恢复后行数看着差不多，实际部分行导入失败
 *     - 数据能导入，但内部关系已经断了（孤儿行项、库存对不上）
 *     - 数据库恢复了，uploads 没备 —— 所有晒图 404
 *   这些只有真恢复一次才会暴露。没演练过的备份，出事时等于没有。
 *
 * 比对基准是 manifest.json（备份那一刻采集），不是「现在的线上库」：
 *   备份之后业务还在写，拿现在的库去比必然对不上，天天误报等于没有校验。
 *   行数是单边判定 —— 恢复后**不得少于**清单，多了是备份期间的新写入。
 *
 * 怎么保证不碰生产库：
 *   1. dump 里第一行是 CREATE DATABASE `jiayu` / USE `jiayu`，
 *      流式改写成本脚本自己的临时库名（jiayu_verify），其余内容一个字不动
 *   2. 校验完立刻 DROP DATABASE，再查一次 information_schema 确认真的没了
 *   3. 启动前断言目标库名不等于源库名，相等直接退出
 *
 * 用法：
 *   npm run backup:verify                     # 校验最新的备份
 *   npm run backup:verify -- --dir=backups/2026-11-14T12-15-32
 *   MYSQL_ADMIN_USER=root MYSQL_ADMIN_PASSWORD=*** npm run backup:verify
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const readline = require('readline');
const mysql = require('mysql2/promise');

const ROOT = path.join(__dirname, '..');
const arg = (name, def) => {
  const hit = process.argv.slice(2).find(a => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : def;
};

const BACKUP_ROOT = path.join(ROOT, 'backups');
const UPLOAD_DIR = path.join(ROOT, 'public', 'uploads');

const cfg = {
  host: process.env.MYSQL_HOST || '127.0.0.1',
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || 'jiayu',
  password: process.env.MYSQL_PASSWORD || 'jiayu_dev_pwd',
  database: process.env.MYSQL_DATABASE || 'jiayu'
};

/**
 * 临时库名固定：每次先 DROP 再建，跑多少遍都不会堆垃圾库
 *
 * 建库 / 删库需要「实例级」权限，而业务账号通常只有自己那个库的权限
 * （这是对的，不该为了跑校验给应用账号加权限）。所以允许用另一组凭据：
 *   MYSQL_ADMIN_USER=root MYSQL_ADMIN_PASSWORD=*** npm run backup:verify
 * 不配就用业务账号，权限不足时会打印需要执行的 GRANT 语句。
 */
const VERIFY_DB = `${cfg.database}_verify`;

const adminCfg = {
  user: process.env.MYSQL_ADMIN_USER || cfg.user,
  password: process.env.MYSQL_ADMIN_PASSWORD ?? cfg.password
};

let pass = 0;
let fail = 0;
const problems = [];

function check(label, ok, detail = '') {
  if (ok) { pass += 1; console.log(`  ✓ ${label}${detail ? `  ${detail}` : ''}`); }
  else { fail += 1; problems.push(`${label}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${label}${detail ? `  ${detail}` : ''}`); }
}

const info = msg => console.log(`  · ${msg}`);
const money = v => Number(v || 0).toFixed(2);

/** 找 mysql 客户端：环境变量 → 常见免安装路径 → PATH */
function findClient(bin) {
  const env = process.env[bin.toUpperCase()];
  if (env && fs.existsSync(env)) return env;
  const candidates = [
    `C:/Users/wjl/.local/mysql-8.4.3-winx64/bin/${bin}.exe`,
    `/usr/bin/${bin}`,
    `/usr/local/bin/${bin}`,
    `/usr/local/mysql/bin/${bin}`
  ];
  return candidates.find(p => fs.existsSync(p)) || bin;
}

/** 选备份目录：--dir 直接指定；否则取 backups/ 下最新的一个 */
function pickBackup() {
  const explicit = arg('dir', null);
  const valid = d => fs.existsSync(path.join(d, 'database.sql.gz'));
  if (explicit) {
    const dir = path.resolve(explicit);
    return valid(dir) ? dir : null;
  }
  if (!fs.existsSync(BACKUP_ROOT)) return null;
  const dirs = fs.readdirSync(BACKUP_ROOT)
    .map(n => path.join(BACKUP_ROOT, n))
    .filter(d => fs.statSync(d).isDirectory() && valid(d))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return dirs[0] || null;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', c => hash.update(c))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * 建临时库并导入备份
 *
 * 流式改写而不是「解压到磁盘再 sed」：几十 MB 的 SQL 解压后可能上百 MB，
 * 而 gzip → 改写 → mysql 三段管道可以边解边导，内存占用与文件大小无关。
 */
async function restoreInto(verifyDb, dumpFile) {
  const client = findClient('mysql');

  const child = spawn(client, [
    `--host=${cfg.host}`, `--port=${cfg.port}`, `--user=${adminCfg.user}`,
    '--default-character-set=utf8mb4'
  ], {
    env: { ...process.env, MYSQL_PWD: adminCfg.password },  // 用环境变量传密码，避免出现在 ps 里
    stdio: ['pipe', 'ignore', 'pipe']
  });

  let stderr = '';
  child.stderr.on('data', d => { stderr += d.toString(); });
  // 导入失败时 mysql 会提前退出，此时继续写 stdin 会抛 EPIPE —— 吞掉它，
  // 真正的错误信息由 close 事件的退出码 + stderr 给出
  child.stdin.on('error', () => {});

  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => (code === 0 ? resolve() : reject(new Error(`mysql 导入失败（退出码 ${code}）：${stderr.slice(0, 400)}`))));
  });

  const gunzip = fs.createReadStream(dumpFile).pipe(zlib.createGunzip());
  const rl = readline.createInterface({ input: gunzip, crlfDelay: Infinity });

  const srcToken = `\`${cfg.database}\``;
  const dstToken = `\`${verifyDb}\``;

  let n = 0;
  for await (const line of rl) {
    // 只改写 CREATE DATABASE / USE 这两类行，正文里的字符串一个字不动 ——
    // 全局替换库名会把商品标题、评价内容里出现的同名文字一起改掉
    let out = line;
    if (/^CREATE DATABASE/i.test(line)) out = line.split(srcToken).join(dstToken);
    else if (/^USE `/.test(line)) out = `USE ${dstToken};`;

    // 写不进去时等 drain：几十 MB 的 dump 不能一口气塞进管道
    if (!child.stdin.write(`${out}\n`)) {
      await new Promise(r => child.stdin.once('drain', r));
    }
    if (++n % 500 === 0) await new Promise(r => setImmediate(r));
  }

  child.stdin.end();
  await done;
}

/**
 * 数据不变量：恢复后数据必须自洽
 *
 * 行数对得上不代表数据是对的 —— 外键顺序错、部分行被截断、字段默认值填错，
 * 都可能让行数一致但关系断裂。以下每条都为 0 才通过。
 */
const INVARIANTS = [
  { name: '库存守恒：商品总库存 = 各 SKU 库存之和', sql: 'SELECT COUNT(*) n FROM products p WHERE p.stock <> COALESCE((SELECT SUM(s.stock) FROM product_skus s WHERE s.product_id=p.id),0)' },
  { name: 'SKU 库存无负值', sql: 'SELECT COUNT(*) n FROM product_skus WHERE stock<0' },
  { name: '订单行项都有主（无孤儿）', sql: 'SELECT COUNT(*) n FROM order_items oi LEFT JOIN orders o ON o.id=oi.order_id WHERE o.id IS NULL' },
  { name: '售后行项都指向存在的订单行项', sql: 'SELECT COUNT(*) n FROM refund_items ri LEFT JOIN order_items oi ON oi.id=ri.order_item_id WHERE oi.id IS NULL' },
  { name: '退款金额不超过订单实付', sql: 'SELECT COUNT(*) n FROM refunds r JOIN orders o ON o.id=r.order_id WHERE r.amount>o.pay_amount' },
  { name: '领券记录都指向存在的券模板', sql: 'SELECT COUNT(*) n FROM user_coupons uc LEFT JOIN coupons c ON c.id=uc.coupon_id WHERE c.id IS NULL' },
  { name: '评价都指向存在的商品', sql: 'SELECT COUNT(*) n FROM reviews r LEFT JOIN products p ON p.id=r.product_id WHERE p.id IS NULL' },
  { name: '物流节点都挂在存在的订单上', sql: 'SELECT COUNT(*) n FROM logistics_nodes ln LEFT JOIN orders o ON o.id=ln.order_id WHERE o.id IS NULL' },
  { name: '订单行项都有商家归属（多租户隔离的前提）', sql: 'SELECT COUNT(*) n FROM order_items WHERE merchant_id IS NULL' },
  { name: '商品都有商家归属', sql: 'SELECT COUNT(*) n FROM products WHERE merchant_id IS NULL' }
];

/** 递归收集目录下的文件（返回相对路径集合） */
function listFiles(dir, base = dir, acc = new Set()) {
  if (!fs.existsSync(dir)) return acc;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) listFiles(full, base, acc);
    else acc.add(path.relative(base, full).split(path.sep).join('/'));
  }
  return acc;
}

(async () => {
  const started = Date.now();
  const dir = pickBackup();

  console.log('\n备份可用性校验\n');

  if (!dir) {
    console.error('找不到备份。先跑 npm run backup 生成一份，再回来校验。\n');
    process.exit(1);
  }

  const dumpFile = path.join(dir, 'database.sql.gz');
  const manifestFile = path.join(dir, 'manifest.json');

  if (!fs.existsSync(manifestFile)) {
    console.error(`备份目录缺少 manifest.json：${dir}`);
    console.error('这是旧版本脚本生成的备份，没有比对基准。重新跑一次 npm run backup 即可。\n');
    process.exit(1);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  console.log(`  备份目录：${dir}`);
  console.log(`  备份时间：${manifest.createdAt}`);
  console.log(`  dump 大小：${(fs.statSync(dumpFile).size / 1024 / 1024).toFixed(2)} MB`);

  /* 安全断言：任何情况下都不能把「恢复」打到源库上 */
  if (VERIFY_DB === cfg.database) {
    console.error('\n临时库名与源库同名，拒绝执行（会覆盖生产数据）\n');
    process.exit(1);
  }

  const admin = await mysql.createConnection({
    host: cfg.host, port: cfg.port, user: adminCfg.user, password: adminCfg.password
  });

  console.log('\n[1/5] 校验备份文件完整性');
  const actualSha = await sha256File(dumpFile);
  check('dump 的 sha256 与备份清单一致（文件没被截断/替换）',
    actualSha === manifest.dump.sha256,
    actualSha === manifest.dump.sha256 ? `sha256 ${actualSha.slice(0, 12)}…` : `清单 ${manifest.dump.sha256.slice(0, 12)}… ≠ 实际 ${actualSha.slice(0, 12)}…`);

  console.log('\n[2/5] 准备临时库');
  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${VERIFY_DB}\``);
    await admin.query(`CREATE DATABASE \`${VERIFY_DB}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci`);
  } catch (err) {
    if (/ACCESS_DENIED|DBACCESS_DENIED|SPECIFIC_ACCESS_DENIED/.test(String(err.code))) {
      console.error(`账号 ${adminCfg.user} 没有创建临时库的权限（${err.code}）。\n`);
      console.error('两种解法，任选一种：\n');
      console.error('  A. 用管理账号跑这一次校验（不改任何账号权限，推荐）：');
      console.error('     MYSQL_ADMIN_USER=root MYSQL_ADMIN_PASSWORD=*** npm run backup:verify\n');
      console.error('  B. 给业务账号开这个临时库的权限（只在恢复演练需要的机器上做）：');
      console.error(`     GRANT ALL PRIVILEGES ON \`${cfg.database}\\_verify\`.* TO '${adminCfg.user}'@'%';`);
      console.error('     FLUSH PRIVILEGES;\n');
      await admin.end().catch(() => {});
      process.exit(2);
    }
    throw err;
  }
  check(`临时库 ${VERIFY_DB} 已创建且不等于源库 ${cfg.database}`, true);

  console.log('\n[3/5] 恢复备份');
  const t0 = Date.now();
  const conn = await mysql.createConnection({
    host: cfg.host, port: cfg.port, user: adminCfg.user, password: adminCfg.password, database: VERIFY_DB
  });

  try {
    await restoreInto(VERIFY_DB, dumpFile);
    check('dump 解压并导入成功（无截断、无报错）', true, `${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    check('dump 解压并导入成功', false, err.message);
    await conn.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS \`${VERIFY_DB}\``).catch(() => {});
    await admin.end().catch(() => {});
    console.error('\n❌ 备份无法恢复，这份备份等于没有\n');
    process.exit(1);
  }

  console.log('\n[4/5] 与备份清单比对');
  const [rows] = await conn.query(
    'SELECT table_name tn FROM information_schema.tables WHERE table_schema=? AND table_type=?',
    [VERIFY_DB, 'BASE TABLE']
  );
  const restoredTables = rows.map(r => r.tn);
  const expectedTables = Object.keys(manifest.tables);
  const missingTables = expectedTables.filter(t => !restoredTables.includes(t));
  const extraTables = restoredTables.filter(t => !expectedTables.includes(t));

  check(`表结构完整（清单 ${expectedTables.length} 张 / 恢复 ${restoredTables.length} 张）`,
    missingTables.length === 0 && extraTables.length === 0,
    missingTables.length || extraTables.length ? `缺 ${missingTables.join(',') || '-'} / 多 ${extraTables.join(',') || '-'}` : '');

  // 逐表比对：恢复后行数不得少于备份时（多出来 = 备份期间有新写入，正常）
  let lessTables = 0;
  let driftTables = 0;
  for (const t of expectedTables) {
    if (!restoredTables.includes(t)) continue;
    const [[row]] = await conn.query(`SELECT COUNT(*) n FROM \`${t}\``);
    const got = Number(row.n);
    const want = Number(manifest.tables[t]);
    if (got < want) {
      lessTables += 1;
      console.log(`  ✗ ${t.padEnd(16)} ${String(got).padStart(5)} 行 · 少于备份时的 ${want} 行（丢了 ${want - got} 行）`);
    } else if (got > want) {
      driftTables += 1;
      console.log(`  · ${t.padEnd(16)} ${String(got).padStart(5)} 行 · 比备份时多 ${got - want} 行（备份期间的新写入，正常）`);
    } else {
      console.log(`  ✓ ${t.padEnd(16)} ${String(got).padStart(5)} 行`);
    }
  }
  check(`所有表的行数都不少于备份时（${expectedTables.length} 张）`,
    lessTables === 0,
    lessTables ? `${lessTables} 张表少了行，见上面标 ✗ 的项` : '');
  if (driftTables) info(`${driftTables} 张表在备份期间有新写入（不影响可恢复性）`);

  // 金额汇总：只能增不能减，减了说明行被丢或字段被截断
  const [[sum]] = await conn.query(`
    SELECT (SELECT COALESCE(SUM(stock),0) FROM products) productStock,
           (SELECT COALESCE(SUM(stock),0) FROM product_skus) skuStock,
           (SELECT COALESCE(SUM(pay_amount),0) FROM orders) gmv,
           (SELECT COALESCE(SUM(price*qty),0) FROM order_items) itemAmount,
           (SELECT COALESCE(SUM(amount),0) FROM refunds) refundAmount`);

  const grew = (a, b) => Number(a) + 0.005 >= Number(b);
  check('累计成交额不低于备份时', grew(sum.gmv, manifest.sums.gmv),
    `恢复 ${money(sum.gmv)} / 备份 ${money(manifest.sums.gmv)}`);
  check('行项金额合计不低于备份时', grew(sum.itemAmount, manifest.sums.itemAmount),
    `恢复 ${money(sum.itemAmount)} / 备份 ${money(manifest.sums.itemAmount)}`);
  check('退款金额合计不低于备份时', grew(sum.refundAmount, manifest.sums.refundAmount),
    `恢复 ${money(sum.refundAmount)} / 备份 ${money(manifest.sums.refundAmount)}`);

  // 库存会因下单减少、退款增加，方向不固定，只报告不算失败
  const stockDiff = Number(sum.skuStock) - Number(manifest.sums.skuStock);
  info(`库存合计 ${sum.skuStock}（备份时 ${manifest.sums.skuStock}，差 ${stockDiff >= 0 ? '+' : ''}${stockDiff}，下单/退款会双向变动）`);

  console.log('\n  数据自洽性（不变量，每项都必须为 0）');
  for (const inv of INVARIANTS) {
    let bad = 0;
    try {
      const [[r]] = await conn.query(inv.sql);
      bad = Number(r.n);
    } catch (err) {
      check(inv.name, false, `查询失败：${err.code || err.message}`);
      continue;
    }
    if (bad === 0) console.log(`  ✓ ${inv.name}`);
    else check(inv.name, false, `${bad} 行违反`);
  }

  console.log('\n[5/5] 上传文件完整性');
  const backupFiles = listFiles(path.join(dir, 'uploads'));
  const liveFiles = listFiles(UPLOAD_DIR);
  const claimed = Number(manifest.uploads?.count || 0);

  check(`备份里的上传文件数与清单一致（清单 ${claimed} 个 / 实际 ${backupFiles.size} 个）`,
    claimed === backupFiles.size,
    claimed === backupFiles.size ? '' : `差 ${backupFiles.size - claimed} 个`);

  if (liveFiles.size && backupFiles.size < liveFiles.size) {
    info(`线上现有 ${liveFiles.size} 个上传文件，备份时是 ${backupFiles.size} 个 —— 备份后新传的图不在里面（正常）`);
  }

  // 数据库里引用的图片必须能在备份里找到 —— 这是「只备库不备文件」才会暴露的问题
  if (backupFiles.size) {
    const [rows2] = await conn.query("SELECT images FROM reviews WHERE images IS NOT NULL AND images <> ''");
    const referenced = new Set();
    for (const row of rows2) {
      let list = [];
      try { list = JSON.parse(row.images) || []; } catch { /* 脏数据跳过 */ }
      for (const src of list) {
        if (typeof src === 'string' && src.startsWith('/uploads/')) referenced.add(src.slice('/uploads/'.length));
      }
    }
    const lost = [...referenced].filter(p => !backupFiles.has(p));
    check(`数据库引用的晒图都能在备份中找到（${referenced.size} 张）`,
      lost.length === 0,
      lost.length ? `缺 ${lost.length} 张，恢复后会是 404：${lost.slice(0, 3).join(', ')}` : '');
  }

  /* 收尾：删临时库，不留垃圾 */
  await conn.end();
  await admin.query(`DROP DATABASE IF EXISTS \`${VERIFY_DB}\``);
  const [left] = await admin.query(
    'SELECT COUNT(*) n FROM information_schema.schemata WHERE schema_name=?', [VERIFY_DB]
  );
  check('临时库已清理（不会在实例上堆积）', Number(left[0].n) === 0);
  await admin.end();

  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项，用时 ${secs}s`);
  if (fail) {
    console.log('\n失败项：');
    problems.forEach(p => console.log(`  · ${p}`));
    console.log('\n这份备份不能用于恢复，先查清原因再重新备份。\n');
  } else {
    console.log('\n这份备份可以恢复。恢复顺序：先导库，再把 uploads/ 拷回 public/。\n');
  }
  process.exit(fail === 0 ? 0 : 1);
})().catch(err => {
  console.error('\n校验异常：', err.message, '\n');
  process.exit(1);
});
