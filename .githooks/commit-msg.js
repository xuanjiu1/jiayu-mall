/**
 * commit-msg hook：提交信息不合规范直接拒绝本次提交
 *
 * 为什么卡在本地而不是只在 CI 检查：
 *   CI 报错时提交已经在分支上了，改起来要 rebase（团队里新人最容易卡在这一步）。
 *   本地拦下来，编辑器里改一行就行。CI 那层保留，是防 --no-verify 和网页端提交。
 *
 * 临时绕过：git commit --no-verify（合并冲突、紧急修复时用，事后别忘改）
 */
const fs = require('fs');
const path = require('path');
const { validate } = require(path.join(__dirname, '..', 'scripts', 'commit-rules'));

const file = process.argv[2];
if (!file) process.exit(0);

const raw = fs.readFileSync(file, 'utf8');
// git 会在模板里塞注释行（以 # 开头），不是用户写的内容
const firstLine = raw.split('\n').find(line => line.trim() && !line.trim().startsWith('#')) || '';

const result = validate(firstLine);
if (result.ok) process.exit(0);

const red = s => `\u001b[31m${s}\u001b[0m`;
const dim = s => `\u001b[2m${s}\u001b[0m`;
const bold = s => `\u001b[1m${s}\u001b[0m`;

console.error('');
console.error(red('✖ 提交信息不符合规范，本次提交已取消'));
console.error('');
console.error(`  原因：${bold(result.reason)}`);
if (result.hint) console.error(`  提示：${result.hint}`);
console.error(`  当前：${dim(firstLine || '(空)')}`);
console.error('');
console.error('  正确格式：<type>(<scope>): <描述>');
console.error(dim('    feat(merchant): 新增店铺停用与恢复'));
console.error(dim('    fix(order): 跨店订单禁止商家单方发货'));
console.error(dim('    docs: 补充研发流程说明'));
console.error('');
console.error(dim('  详见 CONTRIBUTING.md；确需绕过：git commit --no-verify'));
console.error('');
process.exit(1);
