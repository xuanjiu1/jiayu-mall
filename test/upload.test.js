/**
 * 晒图上传的纯函数测试
 *
 * 这一层的重点是「看起来是图片」和「实际是图片」的区别：
 * MIME 由客户端声称，文件头才是事实。只查 MIME 等于把安全交给攻击者。
 */
const test = require('node:test');
const assert = require('node:assert');

const { parseDataUrl, sniff, rejectMessage, MAX_BYTES, MAX_FILES } = require('../server/lib/upload');

/* 最小合法文件头（不需要真的能解码，校验只看头几个字节） */
const jpegBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 0)]);
const pngBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 0)]);
const webpBuf = Buffer.concat([
  Buffer.from('RIFF', 'ascii'), Buffer.from([0x20, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'), Buffer.alloc(64, 0)
]);
const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const toDataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;

test('sniff 能识别 JPEG / PNG / WebP', () => {
  assert.strictEqual(sniff(jpegBuf), 'image/jpeg');
  assert.strictEqual(sniff(pngBuf), 'image/png');
  assert.strictEqual(sniff(webpBuf), 'image/webp');
});

test('sniff 对短数据和未知格式返回 null', () => {
  assert.strictEqual(sniff(Buffer.from([0xff, 0xd8])), null);
  assert.strictEqual(sniff(Buffer.alloc(0)), null);
  assert.strictEqual(sniff(Buffer.from('GIF89a......', 'ascii')), null);
});

test('parseDataUrl 接受合法 JPEG', () => {
  const r = parseDataUrl(toDataUrl('image/jpeg', jpegBuf));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.mime, 'image/jpeg');
  assert.ok(r.buf.length >= jpegBuf.length);
});

test('parseDataUrl 拒绝 SVG（可内嵌脚本）', () => {
  const r = parseDataUrl(toDataUrl('image/svg+xml', svgBuf));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'type');
});

test('parseDataUrl 拒绝非 data URL 字符串', () => {
  for (const bad of ['', 'hello', 'http://a.com/x.jpg', 'data:image/jpeg;utf8,abc', null, undefined]) {
    assert.strictEqual(parseDataUrl(bad).ok, false, String(bad));
  }
});

test('parseDataUrl 拒绝「声称 JPEG、实际是 PNG」的伪造', () => {
  const forged = toDataUrl('image/jpeg', pngBuf);
  const r = parseDataUrl(forged);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'type');
});

test('parseDataUrl 拒绝超过 1.5MB 的图片', () => {
  const big = Buffer.concat([jpegBuf, Buffer.alloc(MAX_BYTES)]);
  const r = parseDataUrl(toDataUrl('image/jpeg', big));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, 'size');
});

test('parseDataUrl 允许 base64 中的换行（某些客户端会折行）', () => {
  const b64 = jpegBuf.toString('base64').replace(/(.{20})/g, '$1\n');
  const r = parseDataUrl(`data:image/jpeg;base64,${b64}`);
  assert.strictEqual(r.ok, true);
});

test('rejectMessage 给出可读文案', () => {
  assert.match(rejectMessage('count'), new RegExp(`最多上传 ${MAX_FILES} 张`));
  assert.match(rejectMessage('type'), /JPG \/ PNG \/ WebP/);
  assert.match(rejectMessage('size'), /1\.5MB/);
  assert.match(rejectMessage('invalid'), /格式不正确/);
});

test('上限常量合理（防误改）', () => {
  assert.strictEqual(MAX_FILES, 3);
  assert.strictEqual(MAX_BYTES, 1.5 * 1024 * 1024);
});

/* ---------------- 上传文件读取兜底的路径校验 ---------------- */

const { isSafeUploadUrl } = require('../server/lib/uploads-serve');

test('放行正常的上传路径', () => {
  assert.equal(isSafeUploadUrl('/uploads/avatars/user-3f2a1b.jpg'), true);
  assert.equal(isSafeUploadUrl('/uploads/shops/shop-20261125.png'), true);
  assert.equal(isSafeUploadUrl('/uploads/reviews/1730000000000-1.webp'), true);
});

test('拦掉目录穿越与非上传前缀', () => {
  assert.equal(isSafeUploadUrl('/uploads/../../etc/passwd'), false);
  assert.equal(isSafeUploadUrl('/uploads/avatars/../../server/index.js'), false);
  assert.equal(isSafeUploadUrl('/api/health/ready'), false);
  assert.equal(isSafeUploadUrl('/uploads/'), false);
});

test('拦掉可疑协议与双斜杠', () => {
  assert.equal(isSafeUploadUrl('//evil.com/a.jpg'), false);
  assert.equal(isSafeUploadUrl('/uploads//a.jpg'), false);
  assert.equal(isSafeUploadUrl('/uploads/a b.jpg'), false);
});
