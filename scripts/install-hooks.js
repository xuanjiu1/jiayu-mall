/**
 * 启用仓库自带的 git hooks
 *
 * 由 npm 的 prepare 钩子自动执行（npm install / npm ci 之后），
 * 这样新人 clone 下来装完依赖，提交规范就已经生效，不需要额外记一条命令。
 *
 * 实现方式用 core.hooksPath 指向版本化的 .githooks 目录，
 * 而不是往 .git/hooks 里拷文件 —— 拷进去的文件不会随仓库更新，改一次规范要通知全组手动替换。
 */
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HOOKS = path.join(ROOT, '.githooks');

function isGitRepo() {
  try {
    return execSync('git rev-parse --is-inside-work-tree', { cwd: ROOT, stdio: 'pipe' })
      .toString().trim() === 'true';
  } catch {
    return false;
  }
}

if (!isGitRepo()) {
  console.log('[hooks] 当前目录不是 git 仓库（可能是解压的源码包），跳过');
  process.exit(0);
}

if (!fs.existsSync(HOOKS)) {
  console.log('[hooks] 未找到 .githooks 目录，跳过');
  process.exit(0);
}

try {
  execSync('git config core.hooksPath .githooks', { cwd: ROOT, stdio: 'pipe' });

  // Windows 没有可执行位；Linux / macOS 上不加会报 "hook is not executable"
  if (process.platform !== 'win32') {
    for (const name of fs.readdirSync(HOOKS)) {
      const p = path.join(HOOKS, name);
      if (fs.statSync(p).isFile()) fs.chmodSync(p, 0o755);
    }
  }

  console.log('[hooks] 已启用 .githooks/（提交信息会按 CONTRIBUTING.md 的规范校验）');
} catch (err) {
  // 装 hooks 失败不该阻断依赖安装
  console.warn('[hooks] 启用失败（不影响开发）：' + err.message);
}
