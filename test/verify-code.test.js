/**
 * 验证码单元测试（纯函数 + 内存后端行为）
 *
 * 不需要 Redis、不需要 MySQL：cache 驱动在 memory 模式下就是一个 Map，
 * 正好可以在测试里直接验证「一次性、失败作废、频控窗口」这些状态机。
 */
const test = require('node:test');
const assert = require('node:assert');

const vc = require('../server/lib/verify-code');
const cache = require('../server/cache');

/* -------------------------------- 纯函数 -------------------------------- */

test('randomText 默认 4 位且只包含字符集内的字符', () => {
  for (let i = 0; i < 50; i++) {
    const t = vc.randomText();
    assert.strictEqual(t.length, 4);
    for (const ch of t) assert.ok(vc.ALPHABET.includes(ch), `意外字符 ${ch}`);
  }
});

test('字符集排除了易混字符（0 O 1 I L S Z）', () => {
  for (const ch of ['0', 'O', '1', 'I', 'L', 'S', 'Z']) {
    assert.ok(!vc.ALPHABET.includes(ch), `字符集不应包含 ${ch}`);
  }
});

test('randomDigits 生成指定长度纯数字', () => {
  const code = vc.randomDigits(6);
  assert.strictEqual(code.length, 6);
  assert.ok(/^\d{6}$/.test(code));
});

test('normalizeCode 忽略大小写、空格与首尾空白', () => {
  assert.strictEqual(vc.normalizeCode(' a b 3 '), 'AB3');
  assert.strictEqual(vc.normalizeCode(null), '');
  assert.strictEqual(vc.normalizeCode(undefined), '');
});

test('captchaSvg 为每个字符生成一个 text 元素', () => {
  const svg = vc.captchaSvg('A3KM');
  const texts = svg.match(/<text /g) || [];
  assert.strictEqual(texts.length, 4);
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('width="132"') && svg.includes('height="44"'));
});

test('captchaSvg 转义 XML 特殊字符（防注入）', () => {
  const svg = vc.captchaSvg('<&"');
  // 每个字符单独渲染，所以分别检查转义结果
  for (const entity of ['&lt;', '&amp;', '&quot;']) {
    assert.ok(svg.includes(entity), `缺少转义 ${entity}`);
  }
  // 不能出现未转义的裸字符（会提前闭合 text 标签、破坏整段 SVG）
  const textParts = [...svg.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map(m => m[1]);
  assert.deepStrictEqual(textParts, ['&lt;', '&amp;', '&quot;']);
});

test('captchaSvg 传入相同 seed 时输出可复现（便于排查）', () => {
  const a = vc.captchaSvg('AB34', { seed: 42 });
  const b = vc.captchaSvg('AB34', { seed: 42 });
  assert.strictEqual(a, b);
  const c = vc.captchaSvg('AB34', { seed: 43 });
  assert.notStrictEqual(a, c);
});

test('maskPhone 只保留前三后四', () => {
  assert.strictEqual(vc.maskPhone('13800138000'), '138****8000');
  assert.strictEqual(vc.maskPhone('abc'), 'abc');
  assert.strictEqual(vc.maskPhone(''), '');
});

test('dayKey / hourKey 为定长数字串', () => {
  const d = new Date(2026, 0, 5, 7, 8, 9);
  assert.strictEqual(vc.dayKey(d), '20260105');
  assert.strictEqual(vc.hourKey(d), '2026010507');
});

test('humanDuration 按秒 / 分钟给出人类可读时长', () => {
  assert.strictEqual(vc.humanDuration(30 * 1000), '30 秒');
  assert.strictEqual(vc.humanDuration(90 * 1000), '2 分钟');
  assert.strictEqual(vc.humanDuration(1000), '1 秒');
});

test('failureMessage 覆盖各类失败原因', () => {
  assert.match(vc.failureMessage({ reason: 'missing' }), /请输入验证码/);
  assert.match(vc.failureMessage({ reason: 'expired' }), /已过期/);
  assert.match(vc.failureMessage({ reason: 'used-up' }), /次数过多/);
  assert.match(vc.failureMessage({ reason: 'mismatch', remaining: 2 }), /还可尝试 2 次/);
  assert.match(vc.failureMessage({ reason: 'unavailable' }), /暂不可用/);
});

/* ------------------------------ 图形验证码 ------------------------------ */

test('图形验证码：签发后可校验通过，且只能用一次', async () => {
  const c = await vc.issueCaptcha({ scene: 'login' });
  assert.ok(c.id && c.svg && c.stored);

  // 从 SVG 里反解出答案（测试专用；也说明自绘图形码能被脚本读取）
  const answer = [...c.svg.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map(m => m[1]).join('');
  assert.strictEqual(answer.length, 4);

  const ok = await vc.checkCaptcha(c.id, answer);
  assert.strictEqual(ok.ok, true);

  const again = await vc.checkCaptcha(c.id, answer);
  assert.strictEqual(again.ok, false);
  assert.strictEqual(again.reason, 'expired');
});

test('图形验证码：输错达到上限后作废，中途可重试', async () => {
  const c = await vc.issueCaptcha();
  const answer = [...c.svg.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map(m => m[1]).join('');
  const wrong = answer === 'AAAA' ? 'BBBB' : 'AAAA';

  const first = await vc.checkCaptcha(c.id, wrong);
  assert.strictEqual(first.ok, false);
  assert.strictEqual(first.reason, 'mismatch');
  assert.strictEqual(first.remaining, 2);

  await vc.checkCaptcha(c.id, wrong);
  const third = await vc.checkCaptcha(c.id, wrong);
  assert.strictEqual(third.reason, 'used-up');

  // 作废后即使输对也不行
  const after = await vc.checkCaptcha(c.id, answer);
  assert.strictEqual(after.ok, false);
});

test('图形验证码：大小写不敏感，空白会被忽略', async () => {
  const c = await vc.issueCaptcha();
  const answer = [...c.svg.matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map(m => m[1]).join('');
  const r = await vc.checkCaptcha(c.id, ` ${answer.toLowerCase()} `);
  assert.strictEqual(r.ok, true);
});

test('图形验证码：不存在的 id 视为过期', async () => {
  const r = await vc.checkCaptcha('not-exist-id', 'ABCD');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'expired');
});

/* ------------------------------ 短信验证码 ------------------------------ */

test('短信验证码：发送后可校验通过，且用后失效', async () => {
  const phone = '13900001001';
  const sent = await vc.sendSmsCode(phone, '10.0.0.1');
  assert.strictEqual(sent.ok, true);
  assert.match(String(sent.devCode), /^\d{6}$/);

  const wrong = sent.devCode === '000000' ? '111111' : '000000';
  const bad = await vc.checkSmsCode(phone, wrong);
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.reason, 'mismatch');

  const ok = await vc.checkSmsCode(phone, sent.devCode);
  assert.strictEqual(ok.ok, true);

  const again = await vc.checkSmsCode(phone, sent.devCode);
  assert.strictEqual(again.ok, false);
  assert.strictEqual(again.reason, 'expired');
});

test('短信验证码：60 秒内重复发送被拒，并给出剩余秒数', async () => {
  const phone = '13900001002';
  const first = await vc.sendSmsCode(phone, '10.0.0.2');
  assert.strictEqual(first.ok, true);

  const second = await vc.sendSmsCode(phone, '10.0.0.2');
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.reason, 'cooldown');
  assert.ok(second.retryAfter > 0 && second.retryAfter <= 60);
});

test('短信验证码：错误 5 次后作废', async () => {
  const phone = '13900001003';
  const sent = await vc.sendSmsCode(phone, '10.0.0.3');
  const wrong = sent.devCode === '000000' ? '111111' : '000000';

  for (let i = 0; i < 4; i++) {
    const r = await vc.checkSmsCode(phone, wrong);
    assert.strictEqual(r.reason, 'mismatch');
  }
  const fifth = await vc.checkSmsCode(phone, wrong);
  assert.strictEqual(fifth.reason, 'used-up');

  const after = await vc.checkSmsCode(phone, sent.devCode);
  assert.strictEqual(after.ok, false);
});

test('短信验证码：每日额度用尽后被拒（不依赖发送次数）', async () => {
  const phone = '13900001004';
  // 直接把当日计数拉到上限，避免真的发 10 条
  await cache.set(`vc:sms:day:${vc.dayKey()}:${phone}`, vc.config.SMS_DAILY_MAX, 24 * 60 * 60 * 1000);
  const r = await vc.sendSmsCode(phone, '10.0.0.4');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'daily-limit');
});

test('短信验证码：空验证码直接判缺失', async () => {
  const r = await vc.checkSmsCode('13900001005', '   ');
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'missing');
});

/* ---------------------------- 登录失败挑战 ---------------------------- */

test('登录失败挑战：连续 3 次后要求验证码，登录成功后清零', async () => {
  const ip = '10.9.9.9';
  const phone = '13900001006';

  assert.strictEqual(await vc.needCaptcha(ip, phone), false);

  await vc.noteLoginFail(ip, phone);
  await vc.noteLoginFail(ip, phone);
  assert.strictEqual(await vc.needCaptcha(ip, phone), false);

  await vc.noteLoginFail(ip, phone);
  assert.strictEqual(await vc.needCaptcha(ip, phone), true);

  await vc.clearLoginFail(ip, phone);
  assert.strictEqual(await vc.needCaptcha(ip, phone), false);
});

test('登录失败计数按 IP + 手机号隔离（不串号）', async () => {
  const phone = '13900001007';
  await vc.noteLoginFail('10.1.1.1', phone);
  await vc.noteLoginFail('10.1.1.1', phone);
  await vc.noteLoginFail('10.1.1.1', phone);
  assert.strictEqual(await vc.needCaptcha('10.1.1.1', phone), true);
  assert.strictEqual(await vc.needCaptcha('10.2.2.2', phone), false);
});

/* ---------------- 验证码回传白名单 ---------------- */

const { echoAllowed } = require('../server/lib/verify-code');

test('开关关闭时任何号码都不回传', () => {
  assert.equal(echoAllowed(false, new Set(['13800138000']), '13800138000'), false);
  assert.equal(echoAllowed(false, new Set(), '13800138000'), false);
});

test('未配白名单时（仅限内网）所有号码都回传', () => {
  assert.equal(echoAllowed(true, new Set(), '13512345678'), true);
});

test('配了白名单只回传名单内的号码', () => {
  const wl = new Set(['13800138000', '13900139000']);
  assert.equal(echoAllowed(true, wl, '13800138000'), true);
  assert.equal(echoAllowed(true, wl, '13900139000'), true);
  // 管理员账号等不在名单里 —— 这是防止任意账号被接管的关键
  assert.equal(echoAllowed(true, wl, '18800000000'), false);
  assert.equal(echoAllowed(true, wl, ''), false);
  assert.equal(echoAllowed(true, wl, null), false);
});
