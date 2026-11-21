/**
 * 架构约束检查
 *
 * 目的：把「为了换 MySQL 才做的分层」固化成可执行的规则，
 * 否则过几周就会有人在路由里直接写 db.prepare，前面的改造白做。
 *
 * 运行：npm run check:arch
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'server');

let pass = 0;
let fail = 0;
const failures = [];

function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}${detail ? ' · ' + detail : ''}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name}${detail ? ' · ' + detail : ''}`); }
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

const rel = f => path.relative(ROOT, f).replace(/\\/g, '/');

const routes = walk(path.join(SRC, 'routes'));
const libs = walk(path.join(SRC, 'lib'));
const repos = walk(path.join(SRC, 'repo'));

console.log('\n架构约束检查\n');

/* --------------------------- 1. 业务层不写 SQL --------------------------- */
console.log('[分层]');

const SQL_RE = /\b(db|ex)\.(prepare|exec)\s*\(/;
const bizFiles = [...routes, ...libs].filter(f => path.basename(f) !== 'tx.js');

const offenders = [];
for (const f of bizFiles) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
    if (SQL_RE.test(line)) offenders.push(`${rel(f)}:${i + 1}`);
  });
}

check('路由与领域层不含直接 SQL', offenders.length === 0,
  offenders.length ? offenders.slice(0, 5).join(', ') : `${bizFiles.length} 个文件`);

check('存在独立仓储层', repos.length > 0, `${repos.length} 个仓储模块`);

/* --------------------- 2. 仓储函数签名统一（ex 为第一参数） --------------------- */
const badSig = [];
for (const f of repos) {
  const src = fs.readFileSync(f, 'utf8');
  // 形如 async function name(ex, ...) 或 async function name(tx, ...)
  for (const m of src.matchAll(/async function (\w+)\(([^)]*)\)/g)) {
    const [_, name, args] = m;
    const first = args.split(',')[0].trim();
    if (first !== 'ex' && first !== 'tx') badSig.push(`${rel(f)}:${name}(${args.slice(0, 20)})`);
  }
}
check('仓储函数第一参数为 ex/tx', badSig.length === 0,
  badSig.length ? badSig.slice(0, 3).join(', ') : `共 ${repos.length} 个文件`);

/* -------------------- 3. 仓储里的 SQL 调用必须 await -------------------- */
/**
 * 数据访问层异步化后最容易犯的错：把 SQL 调用当成同步的。
 *   const info = ex.prepare(sql).run(...)   → info 是 Promise，info.changes 是 undefined
 *   ex.prepare(sql).run(...)                → 语句发了但没等它执行完，事务可能先提交
 * 后者是我实际踩到的：退券 UPDATE 没 await，事务提交了但更新丢失，券状态卡在「已使用」。
 *
 * 允许 `return ex.prepare(...).get()`（async 函数会自动展开返回的 Promise），
 * 但先赋值再取属性、以及链式 .map()，都必须是 await 过的。
 */
const noAwait = [];
const assignRe = /const\s+\w+\s*=\s*(ex|tx)\.prepare/;
const stmtRe = /^\s+(ex|tx)\.prepare\(/;
// `!!ex.prepare(...).get()` 最隐蔽：!!Promise 恒为 true，
// 会让「手机号是否已注册」永远返回已注册 —— 注册功能直接不可用。
const boolRe = /!!?\s*(ex|tx)\.prepare/;

for (const f of [...repos, ...libs, ...routes]) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (line.trim().startsWith('//') || line.trim().startsWith('*')) return;
    if (line.includes('await')) return;
    if (assignRe.test(line) || stmtRe.test(line) || boolRe.test(line)) {
      noAwait.push(`${rel(f)}:${i + 1}`);
    }
  });
}
check('仓储 SQL 调用都已 await', noAwait.length === 0,
  noAwait.length ? noAwait.slice(0, 4).join(', ') : '已核对');

/* ------------------------ 4. async handler 必须包 wrap ------------------------ */
const unwrapped = [];
for (const f of routes) {
  const src = fs.readFileSync(f, 'utf8');
  // 找 router.xxx(..., async (req, res) =>  且同一行没有 wrap(
  const lines = src.split('\n');
  lines.forEach((line, i) => {
    if (!/router\.(get|post|patch|delete|put|use)\s*\(/.test(line)) return;
    if (!/async\s*\(\s*req/.test(line)) return;
    if (/wrap\s*\(/.test(line)) return;
    unwrapped.push(`${rel(f)}:${i + 1}`);
  });
}
check('async 路由都包了 wrap（否则错误会让请求挂起）', unwrapped.length === 0,
  unwrapped.length ? unwrapped.slice(0, 4).join(', ') : '全部已包装');

/* ---------------------- 5. 事务内不出现裸 db（应用 tx） ---------------------- */
const txMisuse = [];
for (const f of [...libs, ...routes]) {
  const src = fs.readFileSync(f, 'utf8');
  // 粗粒度检查：withTransaction 的回调里若出现 db.prepare 就有问题（已被第 1 条覆盖）
  // 这里检查更容易漏的：回调用参数名不是 tx 又去查库
  const blocks = src.matchAll(/withTransaction\(\s*async\s*\((\w+)\)\s*=>\s*\{([\s\S]{0,600}?)\n\s*\}\)/g);
  for (const [_, arg, body] of blocks) {
    if (arg !== 'tx' && /\bex\./.test(body)) {
      txMisuse.push(`${rel(f)}: 事务回调参数叫 ${arg}，但内部用了 ex`);
    }
  }
}
check('事务回调内使用的是事务执行器', txMisuse.length === 0, txMisuse.join('; ') || '未发现混用');

/* ------------------------- 6. 循环依赖与导出完整性 ------------------------- */
const missing = [];
for (const f of [...routes, ...libs, ...repos]) {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(/const\s*\{([^}]+)\}\s*=\s*require\((['"])(\.[^'"]+)\2\)/g)) {
    const [_, names, , mod] = m;
    const target = path.resolve(path.dirname(f), mod);
    const cand = fs.existsSync(target + '.js') ? target + '.js'
      : fs.existsSync(path.join(target, 'index.js')) ? path.join(target, 'index.js')
      : null;
    if (!cand) { missing.push(`${rel(f)} → ${mod} 不存在`); continue; }

    const tsrc = fs.readFileSync(cand, 'utf8');
    // 收集模块导出的符号：module.exports = { a, b: c } 与 exports.x = / module.exports.x =
    const exported = new Set();
    const block = tsrc.match(/module\.exports\s*=\s*\{([^{}]*)\}/);
    if (block) {
      for (const part of block[1].split(',')) {
        const key = part.split(':')[0].trim();
        if (/^\w+$/.test(key)) exported.add(key);
      }
    }
    for (const m2 of tsrc.matchAll(/module\.exports\.(\w+)\s*=/g)) exported.add(m2[1]);
    for (const m2 of tsrc.matchAll(/^exports\.(\w+)\s*=/gm)) exported.add(m2[1]);

    // 导入语句里 `view: refundView` 表示「导入 view，本地叫 refundView」，校验的是导出名 view
    for (const raw of names.split(',')) {
      const name = raw.trim();
      if (!name) continue;
      const imported = name.includes(':') ? name.split(':')[0].trim() : name;
      if (!exported.has(imported)) missing.push(`${rel(f)} 从 ${mod} 导入 ${imported} 但未被导出`);
    }
  }
}
check('跨模块导入的符号都有导出', missing.length === 0,
  missing.length ? missing.slice(0, 3).join('; ') : '已核对');

console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项\n`);
if (fail) {
  console.log('失败项：');
  failures.forEach(f => console.log('  - ' + f));
  console.log('');
}
process.exit(fail === 0 ? 0 : 1);
