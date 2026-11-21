/**
 * CI 侧提交信息校验：把分支上所有提交都过一遍
 *
 * 与本地 hook 的关系：
 *   hook 保证「正常提交流程」不会写歪；这个脚本保证「绕过 hook 的提交」也进不了主干
 *   （--no-verify、网页端直接编辑、从别的仓库 cherry-pick 过来的提交都拦得住）。
 *
 * 用法：
 *   node scripts/check-commit.js                 # 自动猜 base：origin/main → main → HEAD~5
 *   node scripts/check-commit.js main..HEAD      # 指定范围
 *   COMMIT_RANGE=origin/main..HEAD node scripts/check-commit.js
 */
const { execSync } = require('child_process');
const { validate } = require('./commit-rules');

const git = cmd => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function resolveRange() {
  const explicit = process.env.COMMIT_RANGE || process.argv[2];
  if (explicit) return explicit;

  // 在主干上跑（本地自检、或主干被直接 push）：只看最新一条，
  // 否则 main..HEAD 是空范围，等于什么都没检查
  let branch = '';
  try { branch = git('git rev-parse --abbrev-ref HEAD'); } catch { /* 游离 HEAD */ }
  if (branch === 'main' || branch === 'master') {
    // 只有一条提交（仓库刚初始化）时没有 HEAD~1，退回检查 HEAD 本身
    try {
      git('git rev-parse --verify HEAD~1');
      return 'HEAD~1..HEAD';
    } catch {
      return 'HEAD';
    }
  }

  for (const base of ['origin/main', 'origin/master', 'main', 'master']) {
    try {
      git(`git rev-parse --verify ${base}`);
      return `${base}..HEAD`;
    } catch { /* 继续试下一个 */ }
  }
  return 'HEAD';
}

let range;
try {
  range = resolveRange();
} catch {
  range = 'HEAD~5..HEAD';
}

let raw = '';
try {
  raw = git(`git log --format=%h%x09%s ${range}`);
} catch (err) {
  console.log(`[commit] 无法读取范围 ${range}，跳过（通常是浅克隆或首个提交）`);
  process.exit(0);
}

const rows = raw.split('\n').filter(Boolean).map(line => {
  const [hash, ...rest] = line.split('\t');
  return { hash, subject: rest.join('\t') };
});

console.log(`\n提交信息校验 · 范围 ${range}\n`);

if (!rows.length) {
  console.log('  范围内没有提交，跳过\n');
  process.exit(0);
}

const failed = [];
for (const row of rows) {
  const r = validate(row.subject);
  console.log(`  ${r.ok ? '✓' : '✗'} ${row.hash}  ${row.subject}${r.ok ? '' : `  ← ${r.reason}`}`);
  if (!r.ok) failed.push({ ...row, reason: r.reason, hint: r.hint });
}

if (failed.length) {
  console.log(`\n❌ ${failed.length} / ${rows.length} 条提交不符合规范\n`);
  for (const f of failed) {
    console.log(`  ${f.hash}  ${f.subject}`);
    console.log(`    ${f.reason}`);
    if (f.hint) console.log(`    ${f.hint}`);
  }
  console.log('\n  修改最近一条：git commit --amend');
  console.log('  修改更早的：git rebase -i <base>  (把 pick 改成 reword)');
  console.log('  规范见 CONTRIBUTING.md\n');
  process.exit(1);
}

console.log(`\n✅ ${rows.length} 条提交全部符合规范\n`);
