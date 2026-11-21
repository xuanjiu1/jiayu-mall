/**
 * 商家域纯函数单测
 *
 * 为什么要单独测：多商家最容易出的事故是「归属判断写反了」——
 * 把 every 写成 some，一个跨店订单就被当成自己家的货发出去了，
 * 而且功能测试点一遍全是 200，看不出问题。这里直接喂边界。
 */
const test = require('node:test');
const assert = require('node:assert');

const {
  canShipOrder, isRefundOwned, dayStart, monthStart, daysAgo,
  placeholderImage, placeholderSvg
} = require('../server/lib/merchant');

/* ------------------------------ 整单归属 ------------------------------ */

test('canShipOrder：全部行项属于本店才可发货', () => {
  const items = [{ merchant_id: 1 }, { merchant_id: 1 }];
  assert.equal(canShipOrder(items, 1), true);
});

test('canShipOrder：混入一件别家商品就不可发', () => {
  const items = [{ merchant_id: 1 }, { merchant_id: 2 }];
  assert.equal(canShipOrder(items, 1), false);
});

test('canShipOrder：一件都不是自己的也不可发', () => {
  assert.equal(canShipOrder([{ merchant_id: 2 }], 1), false);
});

test('canShipOrder：空数组不可发（不能把空单当成功）', () => {
  assert.equal(canShipOrder([], 1), false);
  assert.equal(canShipOrder(null, 1), false);
  assert.equal(canShipOrder(undefined, 1), false);
});

test('canShipOrder：数据库返回字符串 id 时也要判对', () => {
  assert.equal(canShipOrder([{ merchant_id: '7' }, { merchant_id: 7 }], 7), true);
});

test('canShipOrder：merchant_id 为 null（历史脏数据）不算本店', () => {
  assert.equal(canShipOrder([{ merchant_id: null }], 1), false);
});

/* ------------------------------ 退款归属 ------------------------------ */

test('isRefundOwned：全部行项属于本店', () => {
  assert.equal(isRefundOwned({ total: 3, mine: 3 }), true);
});

test('isRefundOwned：跨店退款不可由单方处理', () => {
  assert.equal(isRefundOwned({ total: 3, mine: 1 }), false);
});

test('isRefundOwned：没有行项时不可处理', () => {
  assert.equal(isRefundOwned({ total: 0, mine: 0 }), false);
});

test('isRefundOwned：字符串入参也能判断', () => {
  assert.equal(isRefundOwned({ total: '2', mine: '2' }), true);
});

/* ------------------------------ 时间边界 ------------------------------ */

test('dayStart 落在当天 00:00:00.000', () => {
  const d = new Date(dayStart(new Date('2026-11-12T15:30:00')));
  assert.equal(d.getHours(), 0);
  assert.equal(d.getMinutes(), 0);
  assert.equal(d.getSeconds(), 0);
  assert.equal(d.getMilliseconds(), 0);
});

test('monthStart 落在当月 1 日 00:00', () => {
  const d = new Date(monthStart(new Date('2026-11-12T15:30:00')));
  assert.equal(d.getDate(), 1);
  assert.equal(d.getHours(), 0);
});

test('daysAgo(6) 比今天早 6 天', () => {
  const now = new Date('2026-11-12T15:30:00');
  const d = new Date(daysAgo(6, now));
  assert.equal(d.getDate(), 6);
  assert.equal(d.getMonth(), 10); // 11 月
});

/* ------------------------------ 占位图 ------------------------------ */

test('placeholderImage 返回短 URL（不能是 data URI，会撑爆订单表的 image 列）', () => {
  const url = placeholderImage('🧪', 160);
  assert.match(url, /^\/img\/ph\.svg\?e=/);
  assert.ok(url.length < 80, `长度 ${url.length} 应远小于 255`);
  assert.ok(url.includes('h=160'));
});

test('placeholderImage 对 emoji 做 URL 编码', () => {
  const url = placeholderImage('📦', 200);
  assert.ok(!url.includes('📦'));
  assert.ok(url.includes('%'));
});

test('placeholderSvg 输出合法 SVG 且带上色相', () => {
  const svg = placeholderSvg('📦', 120);
  assert.ok(svg.startsWith('<svg'));
  assert.ok(svg.includes('hsl(120'));
  assert.ok(svg.includes('</svg>'));
});

test('placeholderSvg 会转义 XML 特殊字符（防止注入）', () => {
  // 注意 emoji 参数只取前 4 个字符，这里正好把四个特殊字符都喂进去
  const svg = placeholderSvg('<a&"', 10);
  assert.ok(svg.includes('&lt;a'));
  assert.ok(!svg.includes('<a&'));
  assert.ok(svg.includes('&amp;'));
});
