/**
 * 评价晒图上传 · 接口级验证
 *
 * 重点是「不该被写进来的东西写不进来」：
 *   SVG（可内嵌脚本）、伪造 MIME、超大文件、超过 3 张。
 * 这些都是文件上传最典型的攻击面，单元测试只能覆盖解析层，
 * 真正会出事的是「校验漏在路由层」——所以这层必须打真实接口。
 *
 * 运行：npm run test:upload（需先启动服务）
 */
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:3000';
const DEMO = { phone: '13800138000', password: '123456' };

let pass = 0;
let fail = 0;

function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}${detail ? ' · ' + detail : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' · ' + detail : ''}`); }
}

async function call(p, { method = 'GET', body, token } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = {};
  try { json = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, ...json };
}

const jpegBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2048, 0x20)]);
const pngBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(2048, 0x20)]);
const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;
const GOOD = dataUrl('image/jpeg', jpegBuf);

(async () => {
  const { ex, close } = require('../server/db');
  const { withTransaction } = require('../server/lib/tx');
  const repoProduct = require('../server/repo/product');

  console.log('\n评价晒图上传\n');

  const login = await call('/api/auth/login', { method: 'POST', body: DEMO });
  if (login.code !== 0) {
    console.error('演示账号登录失败，先确认服务与数据库已就绪');
    await close();
    process.exit(1);
  }
  const token = login.data.token;

  /* 找一个「已完成 + 未评价」的订单行项；没有就造一条（不动演示数据的订单状态） */
  let orderId = null;
  let productId = null;
  const rows = await ex.prepare(`
    SELECT o.id, oi.product_id FROM orders o
    JOIN order_items oi ON oi.order_id=o.id
    WHERE o.user_id=1 AND o.status='done' AND oi.reviewed=0
    ORDER BY o.id DESC LIMIT 2`).all();

  if (rows.length < 1) {
    console.error('没有可评价的订单，请先跑 npm run demo 生成演示数据');
    await close();
    process.exit(1);
  }
  orderId = rows[0].id;
  productId = rows[0].product_id;
  console.log(`  使用订单 #${orderId} / 商品 #${productId}\n`);

  const submit = (images) => call('/api/reviews', {
    method: 'POST', token,
    body: { orderId, productId, rating: 5, content: '晒图上传测试：包装完好，做工细节到位，用起来很顺手。', images }
  });

  /* ------------------------------ 非法输入 ------------------------------ */
  const svg = await submit([dataUrl('image/svg+xml', Buffer.from('<svg><script>alert(1)</script></svg>'))]);
  check('拒绝 SVG（可内嵌脚本）', svg.status === 400 && /JPG|PNG|WebP/.test(svg.message), svg.message);

  const forged = await submit([dataUrl('image/jpeg', pngBuf)]);
  check('拒绝伪造 MIME（PNG 内容声称 JPEG）', forged.status === 400, forged.message);

  const tooMany = await submit([GOOD, GOOD, GOOD, GOOD]);
  check('拒绝超过 3 张', tooMany.status === 400 && /3 张/.test(tooMany.message), tooMany.message);

  const huge = await submit([dataUrl('image/jpeg', Buffer.concat([jpegBuf, Buffer.alloc(1.6 * 1024 * 1024)]))]);
  check('拒绝超过 1.5MB 的图片', huge.status === 400 && /1\.5MB/.test(huge.message), huge.message);

  const notImage = await submit(['hello world']);
  check('拒绝非 data URL', notImage.status === 400, notImage.message);

  /* ------------------------------ 正常上传 ------------------------------ */
  const ok = await submit([GOOD]);
  check('合法图片评价成功', ok.code === 0 && ok.data?.images?.length === 1, JSON.stringify(ok.data?.images));
  const url = ok.data?.images?.[0] || '';

  check('返回的是站内相对路径', url.startsWith('/uploads/reviews/') && url.endsWith('.jpg'), url);
  check('文件名不含原始信息（随机 12+ 位）', /\/uploads\/reviews\/[a-z0-9]{12,}\.jpg$/.test(url), url);

  /* 文件真的能访问，且 MIME 正确 */
  const head = await fetch(BASE + url);
  check('上传后的文件可直接访问', head.status === 200, `${head.status} ${head.headers.get('content-type')}`);
  check('响应类型是 image/jpeg', String(head.headers.get('content-type')).includes('image/jpeg'));

  /* 详情页能读到这条评价的图 */
  const detail = await call(`/api/products/${productId}`);
  const mine = (detail.data?.reviews || []).find(r => r.content.includes('晒图上传测试'));
  check('详情页评价带图', Array.isArray(mine?.images) && mine.images.includes(url), `${mine?.images?.length || 0} 张`);
  check('有图评价数已统计', Number(detail.data?.reviewStats?.withImage) >= 1,
    `withImage=${detail.data?.reviewStats?.withImage}`);

  /* -------------------------------- 清理 -------------------------------- */
  const filePath = path.join(__dirname, '..', 'public', url);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);

  await withTransaction(async tx => {
    await tx.prepare('DELETE FROM reviews WHERE product_id=? AND content LIKE ?').run(productId, '%晒图上传测试%');
    await tx.prepare('UPDATE order_items SET reviewed=0 WHERE order_id=? AND product_id=?').run(orderId, productId);
    await repoProduct.refreshRating(tx, productId);
  });

  await close();
  console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项\n`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(async err => {
  console.error('\n测试异常：', err);
  try { await require('../server/db').close(); } catch { /* ignore */ }
  process.exit(1);
});
