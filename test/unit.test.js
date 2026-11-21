/**
 * 单元测试：纯逻辑层（不启服务、不发请求）
 * 运行：npm run test:unit        （node --test）
 *
 * 与另外两层的分工：
 *   unit  —— 金额/分摊/分词等纯函数，毫秒级，改代码即跑
 *   api   —— scripts/api-test.js，真实 HTTP，覆盖事务与权限
 *   e2e   —— scripts/e2e.js，真实浏览器，覆盖渲染与交互
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

process.env.MALL_SECRET = 'unit-test-secret';

const { round, calcDiscount, priceOrder, cut, isPhone, escapeLike } = require('../server/lib/http');
const { tokenize, expandQuery } = require('../server/lib/search');
const { eligibleAmount, discountOf } = require('../server/lib/coupon');
const { allocateRefund } = require('../server/lib/refund');
const { buildSkus } = require('../server/lib/sku');
const { DISCOUNT_TIERS, FREE_FREIGHT_LIMIT, FREIGHT } = require('../server/lib/constants');

/* ------------------------------ 金额：满减档位 ------------------------------ */

test('calcDiscount 命中各档位', () => {
  assert.equal(calcDiscount(299), 30);
  assert.equal(calcDiscount(599), 80);
  assert.equal(calcDiscount(1299), 200);
});

test('calcDiscount 未达门槛不打折', () => {
  assert.equal(calcDiscount(0), 0);
  assert.equal(calcDiscount(298.99), 0);
  assert.equal(calcDiscount(598.99), 30);   // 只命中第一档
  assert.equal(calcDiscount(1298.99), 80);  // 只命中第二档
});

test('calcDiscount 取满足条件的最高档（档位顺序无关）', () => {
  const sorted = [...DISCOUNT_TIERS].sort((a, b) => a.min - b.min);
  const highest = sorted[sorted.length - 1];
  assert.equal(calcDiscount(highest.min * 2), highest.off);
});

/* ------------------------------ 金额：运费与应付 ------------------------------ */

test('priceOrder 满 99 免运费，否则 8 元', () => {
  assert.equal(priceOrder(FREE_FREIGHT_LIMIT).freight, 0);
  assert.equal(priceOrder(FREE_FREIGHT_LIMIT - 0.01).freight, FREIGHT);
});

test('priceOrder 应付 = 商品 - 满减 - 券 + 运费', () => {
  const r = priceOrder(598, 30);
  assert.equal(r.goods, 598);
  assert.equal(r.platformDiscount, 30);
  assert.equal(r.couponDiscount, 30);
  assert.equal(r.discount, 60);
  assert.equal(r.freight, 0);
  assert.equal(r.pay, 538);
});

test('priceOrder 券抵扣不能超过商品余额', () => {
  const r = priceOrder(50, 999);          // 未满 99，需付运费
  assert.equal(r.platformDiscount, 0);
  assert.equal(r.couponDiscount, 50);     // 券最多抵到 0，不会倒贴
  assert.equal(r.pay, FREIGHT);           // 只剩运费
  assert.equal(priceOrder(100, 999).pay, 0);   // 100 已免运费，券抵完为 0
  assert.equal(priceOrder(299, 999).pay, 0);   // 满减 30 后 269，券最多抵 269
});

test('priceOrder 异常入参不产生负数或 NaN', () => {
  for (const v of [0, -10, NaN, null, undefined]) {
    const r = priceOrder(v, 0);
    assert.ok(Number.isFinite(r.pay) && r.pay >= 0, `入参 ${v} 时 pay=${r.pay}`);
  }
});

test('round 保留两位小数不产生浮点尾巴', () => {
  assert.equal(round(0.1 + 0.2), 0.3);
  assert.equal(round(263.425), 263.43);
  assert.equal(round(1.005), 1.01);
});

/* ------------------------------ 入参清洗 ------------------------------ */

test('escapeLike 转义 LIKE 通配符', () => {
  assert.equal(escapeLike('100%'), '100\\%');
  assert.equal(escapeLike('a_b'), 'a\\_b');
  assert.equal(escapeLike('c\\d'), 'c\\\\d');
  assert.equal(escapeLike('正常'), '正常');
});

test('cut 截断超长字段并去空白', () => {
  assert.equal(cut('  abc  ', 10), 'abc');
  assert.equal(cut('abcdef', 3), 'abc');
  assert.equal(cut(null, 5), '');
  assert.equal(cut(undefined, 5), '');
  assert.equal(cut('中文测试', 2), '中文');
});

test('isPhone 校验手机号', () => {
  for (const ok of ['13800138000', '19912345678', '15500001111']) assert.equal(isPhone(ok), true, ok);
  for (const bad of ['12345678901', '1380013800', '138001380001', 'abcdefghijk', '', null]) {
    assert.equal(isPhone(bad), false, String(bad));
  }
});

/* ------------------------------ 优惠券 ------------------------------ */

const basket = [
  { product: { id: 1, category_id: 1 }, price: 299, qty: 2 },   // 598
  { product: { id: 16, category_id: 1 }, price: 1899, qty: 1 }, // 1899
  { product: { id: 5, category_id: 2 }, price: 100, qty: 3 }    // 300
];

test('eligibleAmount 全场券按全部商品金额', () => {
  assert.equal(eligibleAmount({ scope: 'all' }, basket), 2797);
});

test('eligibleAmount 类目券只算该类目', () => {
  assert.equal(eligibleAmount({ scope: 'category', scope_id: 2 }, basket), 300);
  assert.equal(eligibleAmount({ scope: 'category', scope_id: 99 }, basket), 0);
});

test('eligibleAmount 单品券只算该商品', () => {
  assert.equal(eligibleAmount({ scope: 'product', scope_id: 1 }, basket), 598);
});

test('discountOf 满减券取面额与适用金额较小值', () => {
  assert.equal(discountOf({ type: 'threshold', value: 30 }, 598), 30);
  assert.equal(discountOf({ type: 'threshold', value: 500 }, 300), 300);  // 不会倒贴
  assert.equal(discountOf({ type: 'threshold', value: 30 }, 0), 0);
});

test('discountOf 折扣券按比例计算', () => {
  assert.equal(discountOf({ type: 'discount', value: 0.9 }, 600), 60);
  assert.equal(discountOf({ type: 'discount', value: 0.85 }, 333), 49.95);
  assert.equal(discountOf({ type: 'discount', value: 1 }, 600), 0);       // 不打折
});

/* ------------------------------ 搜索分词 ------------------------------ */

test('tokenize 中文按 2-gram 切分', () => {
  const t = tokenize('降噪耳机');
  assert.ok(t.includes('降噪'));
  assert.ok(t.includes('噪耳'));
  assert.ok(t.includes('耳机'));
  assert.equal(t.length, 3);           // 4 字 → 3 个 gram
  assert.ok(!t.includes('降'));        // 查询时不含单字
});

test('tokenize 英文数字按整词', () => {
  const t = tokenize('5G 手机 iPhone15');
  assert.ok(t.includes('5g'));
  assert.ok(t.includes('iphone15'));
  assert.ok(!t.includes('5'));          // 英文数字不做单字
});

test('tokenize 建索引时保留单字，查询时不保留', () => {
  assert.ok(tokenize('跑鞋', { singles: true }).includes('鞋'));
  assert.ok(!tokenize('跑鞋').includes('鞋'));
});

test('tokenize 单字查询仍可命中', () => {
  assert.deepEqual(tokenize('鞋'), ['鞋']);
});

test('tokenize 过滤标点与停用词组', () => {
  const t = tokenize('好用的 耳机!!!');
  assert.ok(!t.includes('的'));
  assert.ok(t.includes('耳机'));
  for (const g of t) assert.ok(!/[^\u4e00-\u9fa5a-z0-9]/.test(g), g);
});

test('expandQuery 展开同义词但不引入单字噪音', () => {
  const terms = expandQuery('手机');
  assert.ok(terms.includes('手机'));
  assert.ok(terms.includes('5g'));
  for (const t of terms) assert.ok(t.length > 1, `出现单字 ${t}`);

  const earphone = expandQuery('耳机');
  assert.ok(earphone.includes('降噪'));
  assert.ok(earphone.includes('蓝牙'));
});

test('expandQuery 空输入返回空数组', () => {
  assert.deepEqual(expandQuery(''), []);
  assert.deepEqual(expandQuery('   '), []);
  assert.deepEqual(expandQuery(null), []);
});

/* ------------------------------ SKU 生成 ------------------------------ */

test('buildSkus 按规格笛卡尔积展开', () => {
  const skus = buildSkus({
    price: 3999, stock: 12,
    specs: [['颜色', ['黑', '白']], ['存储', ['256GB', '512GB', '1TB']]]
  }, 1);
  assert.equal(skus.length, 6);          // 2 × 3
  assert.equal(skus[0].spec, '颜色：黑 / 存储：256GB');
  assert.ok(skus.every(s => s.price === 3999));
});

test('buildSkus 库存均分且总数不变', () => {
  const skus = buildSkus({
    price: 100, stock: 10,
    specs: [['颜色', ['黑', '白', '蓝']]]
  }, 1);
  assert.equal(skus.reduce((n, s) => n + s.stock, 0), 10);
  assert.deepEqual(skus.map(s => s.stock), [4, 3, 3]);   // 余数给前面的
});

test('buildSkus 无规格时生成默认 SKU', () => {
  const skus = buildSkus({ price: 88, stock: 5, specs: [] }, 9);
  assert.equal(skus.length, 1);
  assert.equal(skus[0].spec, '默认规格');
  assert.equal(skus[0].stock, 5);
});

test('buildSkus 库存小于组合数时不留负数', () => {
  const skus = buildSkus({
    price: 10, stock: 2,
    specs: [['尺寸', ['S', 'M', 'L', 'XL']]]
  }, 1);
  assert.equal(skus.length, 4);
  assert.ok(skus.every(s => s.stock >= 0));
  assert.equal(skus.reduce((n, s) => n + s.stock, 0), 2);
});

/* ------------------------------ 退款分摊 ------------------------------ */

const mkItems = () => ([
  // 行合计 598（299×2），行合计 600（200×3），商品总额 1198
  { id: 11, price: 299, qty: 2, refundedQty: 0, remainQty: 2, title: '耳机' },
  { id: 12, price: 200, qty: 3, refundedQty: 0, remainQty: 3, title: '衬衫' }
]);

const mkOrder = (over = {}) => ({
  goods_amount: 1198, discount: 108, freight: 0, pay_amount: 1090, refunded_amount: 0, ...over
});

test('allocateRefund 单行全退：按行实付比例分摊优惠', () => {
  const r = allocateRefund(mkOrder(), mkItems(), [{ orderItemId: 11, qty: 2 }]);
  // 行优惠 = 108 × 598/1198 = 53.9105… → 53.91
  assert.equal(r.lines[0].lineDiscount, 53.91);
  assert.equal(r.lines[0].amount, 544.09);
  assert.equal(r.amount, 544.09);
  assert.equal(r.fully, false);        // 还有商品没退
});

test('allocateRefund 部分数量：按件数均摊该行实付', () => {
  const r = allocateRefund(mkOrder(), mkItems(), [{ orderItemId: 11, qty: 1 }]);
  assert.equal(r.amount, 272.05);      // 544.1 / 2
  assert.equal(r.fully, false);
});

test('allocateRefund 多行合计等于各行之和', () => {
  const r = allocateRefund(mkOrder(), mkItems(), [
    { orderItemId: 11, qty: 1 },
    { orderItemId: 12, qty: 2 }
  ]);
  const sum = round(r.lines.reduce((s, l) => s + l.amount, 0));
  assert.equal(r.amount, sum);
});

test('allocateRefund 退完全部商品：金额以订单实付为准（含运费与尾差）', () => {
  const order = mkOrder({ goods_amount: 100, discount: 0, freight: 8, pay_amount: 108 });
  const items = [{ id: 21, price: 33.33, qty: 3, refundedQty: 0, remainQty: 3, title: '分三件' }];
  const r = allocateRefund(order, items, [{ orderItemId: 21, qty: 3 }]);
  assert.equal(r.fully, true);
  assert.equal(r.amount, 108);         // 不是 99.99，而是实付
});

test('allocateRefund 二次退款只退剩余数量', () => {
  const items = mkItems();
  items[0].refundedQty = 1;
  items[0].remainQty = 1;

  const r = allocateRefund(mkOrder({ refunded_amount: 272.05 }), items, [{ orderItemId: 11, qty: 1 }]);
  assert.equal(r.amount, 272.05);
  // 累计不得超过实付
  assert.ok(272.05 + r.amount <= 1090 + 1e-9);
});

test('allocateRefund 已退完的行不可再退', () => {
  const items = mkItems();
  items[0].refundedQty = 2;
  items[0].remainQty = 0;
  assert.throws(
    () => allocateRefund(mkOrder(), items, [{ orderItemId: 11, qty: 1 }]),
    /已全部退款/
  );
});

test('allocateRefund 选择数量超过剩余时收敛到剩余数', () => {
  const r = allocateRefund(mkOrder(), mkItems(), [{ orderItemId: 11, qty: 99 }]);
  assert.equal(r.lines[0].qty, 2);
  assert.equal(r.fully, false);
});

test('allocateRefund 传空选择报错', () => {
  assert.throws(() => allocateRefund(mkOrder(), mkItems(), []), /请选择要退款的商品/);
});

test('allocateRefund 拒绝不属于该订单的商品', () => {
  assert.throws(
    () => allocateRefund(mkOrder(), mkItems(), [{ orderItemId: 999, qty: 1 }]),
    /不属于该订单/
  );
});

test('allocateRefund 累计退款不超过订单实付', () => {
  // 已退 1080，只剩 10 可退
  const order = mkOrder({ pay_amount: 1090, refunded_amount: 1080 });
  const r = allocateRefund(order, mkItems(), [{ orderItemId: 11, qty: 2 }]);
  assert.ok(r.amount <= 10 + 1e-9, `实际 ${r.amount}`);
});
