/**
 * 提交信息规范（Conventional Commits 的裁剪版）
 *
 * 为什么要有这条约束：
 *   `git log` 是团队唯一长期有效的变更记录。写到「fix bug」「修改」「更新」这种，
 *   半年后排查线上问题，只能一条条点开 diff 猜。规范化的提交信息能直接回答三个问题：
 *   这次改的是功能还是修复、影响哪个模块、要不要发版。
 *
 * 格式：
 *   <type>(<scope>): <subject>
 *   <空行>
 *   正文（为什么改，而不是改了什么——改了什么 diff 里已经写着）
 *
 * 例：
 *   feat(merchant): 新增店铺停用与恢复
 *   fix(order): 跨店订单禁止商家单方发货
 *   ci: 增加提交信息校验
 */
const TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'];

const TYPE_TEXT = {
  feat: '新功能',
  fix: '缺陷修复',
  docs: '文档',
  style: '格式（不影响逻辑）',
  refactor: '重构（不改行为）',
  perf: '性能优化',
  test: '测试',
  build: '构建/依赖',
  ci: 'CI 配置',
  chore: '杂项',
  revert: '回滚'
};

/** 这些是 git 自己生成的提交，不套规范 */
const BYPASS = [
  /^Merge (branch|remote-tracking|pull request|tag)/i,
  /^Revert "/,
  /^(fixup|squash)! /i
];

const HEAD_RE = /^([a-z]+)(?:\(([^)]+)\))?(!)?: (.+)$/;
const MAX_SUBJECT = 50;

/**
 * @param {string} subject 提交信息第一行
 * @returns {{ok:boolean, reason?:string, hint?:string, type?:string, scope?:string}}
 */
function validate(subject) {
  const line = String(subject || '').trim();

  if (!line) return { ok: false, reason: '提交信息为空' };
  if (BYPASS.some(re => re.test(line))) return { ok: true };

  const m = line.match(HEAD_RE);
  if (!m) {
    return {
      ok: false,
      reason: '格式不符：应为「type(scope): 描述」',
      hint: '例如：feat(merchant): 新增店铺停用与恢复'
    };
  }

  const [, type, scope, bang, text] = m;

  if (!TYPES.includes(type)) {
    return {
      ok: false,
      reason: `未知的 type「${type}」`,
      hint: `可用：${TYPES.join(' / ')}（${TYPES.map(t => TYPE_TEXT[t]).join('、')}）`
    };
  }

  if (!text || text.trim().length < 2) {
    return { ok: false, reason: '描述太短，至少 2 个字' };
  }

  if (text.length > MAX_SUBJECT) {
    return {
      ok: false,
      reason: `描述 ${text.length} 字，超过 ${MAX_SUBJECT} 字上限`,
      hint: '把细节移到正文（空一行再写），标题只留一句话结论'
    };
  }

  if (/[。.]$/.test(text)) {
    return { ok: false, reason: '标题末尾不要加句号', hint: '例如：fix(order): 修复重复发货' };
  }

  if (scope && !/^[a-z0-9][a-z0-9\-/]*$/.test(scope)) {
    return {
      ok: false,
      reason: `scope「${scope}」只能用小写字母、数字、- 和 /`,
      hint: '例如：merchant / order / db / public-merchant'
    };
  }

  return { ok: true, type, scope: scope || '', bang: !!bang };
}

module.exports = { validate, TYPES, TYPE_TEXT, MAX_SUBJECT, BYPASS };
