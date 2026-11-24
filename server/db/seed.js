/**
 * 种子数据（首次启动时写入）
 * 幂等：products 表非空就直接跳过
 */
const fs = require('fs');
const path = require('path');
const seedData = require('../seed-data');
const { buildSkus, skuCode } = require('../lib/sku');
const { hashPassword } = require('../lib/password');

const IMG_DIR = path.join(__dirname, '..', '..', 'public', 'img', 'products');

/**
 * 商品图路径：优先实拍图（3 个角度），其次脚本生成的 SVG 占位图，
 * 都没有则退回动态占位图接口 —— 保证任何环境下都不会出现裂图。
 */
function imagesOf(p) {
  const exists = ext => fs.existsSync(path.join(IMG_DIR, `p${p.id}-1.${ext}`));
  if (exists('jpg')) return JSON.stringify([1, 2, 3].map(n => `/img/products/p${p.id}-${n}.jpg`));
  if (exists('svg')) return JSON.stringify([1, 2, 3].map(n => `/img/products/p${p.id}-${n}.svg`));
  const ph = `/img/ph.svg?e=${encodeURIComponent(p.emoji || '📦')}&h=${p.hue || 200}`;
  return JSON.stringify([ph]);
}

function buildDetail(p) {
  return `
    <p>${p.st}</p>
    <p>${p.title} 由 ${p.shop} 直供，出厂前经过多道质检工序，${p.st || ''}，满足日常使用场景下的稳定性与体验要求。</p>
    <p>本商品支持 7 天无理由退换、全国联保，下单后由仓库就近发货，大部分地区次日可达。</p>`;
}

async function seedProducts(tx) {
  const exists = await tx.prepare('SELECT COUNT(*) c FROM products').get();
  if (Number(exists.c) > 0) return 0;

  const now = new Date().toISOString();

  for (let i = 0; i < seedData.categories.length; i++) {
    const c = seedData.categories[i];
    await tx.prepare('INSERT INTO categories (id,name,icon,hue,subs,sort) VALUES (?,?,?,?,?,?)')
      .run(c.id, c.name, c.icon, c.hue, JSON.stringify(c.subs), i);
  }

  let skuTotal = 0;

  for (const p of seedData.products) {
    const images = imagesOf(p);

    // 显式写入 id：种子数据里的 p.id 被前端图片路径与演示脚本引用，不能依赖自增顺序
    await tx.prepare(`
      INSERT INTO products
        (id,title,subtitle,category_id,price,original_price,sales,rating,rating_count,stock,shop,
         tags,specs,params,images,emoji,hue,seckill_price,seckill_stock,seckill_sold,status,created_at)
      VALUES (?,?,?,?,?,?,?,5,0,?,?,?,?,?,?,?,?,?,?,?,1,?)`).run(
      p.id, p.t, p.st, p.cat, p.price, p.op, p.sales,
      p.stock, p.shop,
      JSON.stringify(p.tags), JSON.stringify(p.specs), JSON.stringify(p.params),
      images, p.emoji, p.hue,
      p.seckill ? p.seckill.price : null,
      p.seckill ? p.seckill.stock : null,
      p.seckill ? p.seckill.sold : null,
      p.created_at
    );

    // 规格 → SKU
    const skus = buildSkus({ price: p.price, stock: p.stock, specs: p.specs });
    for (let idx = 0; idx < skus.length; idx++) {
      const s = skus[idx];
      await tx.prepare('INSERT INTO product_skus (product_id,spec,attrs,price,stock,sku_code) VALUES (?,?,?,?,?,?)')
        .run(p.id, s.spec, JSON.stringify(s.attrs), s.price, s.stock, skuCode(p.id, idx));
      skuTotal++;
    }

    // 每个商品 3~5 条评价（含少量中评，让评分有区分度）
    const n = 3 + (p.id % 3);
    for (let i = 0; i < n; i++) {
      const useMid = p.id % 7 === 0 && i === n - 1;
      const tpl = useMid
        ? { r: 3, c: '{t}收到用了几天，功能正常，但包装有点压痕，客服处理还算及时，给个中评。' }
        : seedData.reviewTemplates[(p.id + i) % seedData.reviewTemplates.length];

      const content = tpl.c
        .replace('{t}', p.t.length > 14 ? p.t.slice(0, 14) : p.t)
        .replace('{price}', String(p.price));
      const specText = p.specs[0]
        ? `${p.specs[0][0]}：${p.specs[0][1][i % p.specs[0][1].length]}`
        : '';

      // 晒图率：约 2/3 的评价带图（真实电商大致如此），图用商品自己的细节图/场景图
      const imgCount = i % 3 === 0 ? 2 : (i % 3 === 1 ? 1 : 0);
      const reviewImages = JSON.stringify(
        Array.from({ length: imgCount }, (_, k) => `/img/products/p${p.id}-${k === 0 ? 2 : 1}.jpg`)
      );

      await tx.prepare(`INSERT INTO reviews (product_id,user_id,order_id,user_nickname,rating,content,spec,images,created_at)
                        VALUES (?,NULL,NULL,?,?,?,?,?,?)`).run(
        p.id,
        seedData.reviewUsers[(p.id + i) % seedData.reviewUsers.length],
        tpl.r, content, specText, reviewImages,
        new Date(Date.now() - (i + 1) * 86400e3 * 3).toISOString()
      );
    }

    await refreshRating(tx, p.id);
  }

  // 演示账号：13800138000 / 123456
  const u = await tx.prepare('INSERT INTO users (phone,password,nickname,avatar,role,created_at) VALUES (?,?,?,?,?,?)')
    .run('13800138000', hashPassword('123456'), '佳屿体验官', '🛍️', 'consumer', now);
  const uid = u.lastInsertRowid;

  await tx.prepare('INSERT INTO addresses (user_id,name,phone,region,detail,is_default) VALUES (?,?,?,?,?,1)')
    .run(uid, '张小星', '13800138000', '浙江省 杭州市 西湖区', '文三路 100 号 佳屿大厦 12 层');
  await tx.prepare('INSERT INTO addresses (user_id,name,phone,region,detail,is_default) VALUES (?,?,?,?,?,0)')
    .run(uid, '张小星', '13900139000', '上海市 浦东新区 张江镇', '科苑路 88 号 6 号楼 302');

  // 运营账号：18800000000 / admin888
  await tx.prepare('INSERT INTO users (phone,password,nickname,avatar,role,created_at) VALUES (?,?,?,?,?,?)')
    .run('18800000000', hashPassword('admin888'), '运营小助手', '🧑‍💼', 'admin', now);

  /*
   * 三端通用测试账号：jiayu / 123456
   *   - 前台买家：下单、购物车不受 role 限制
   *   - 商家端：role=admin 能通过角色校验，再给一条 active 的店铺记录就能进工作台
   *   - 管理端：role=admin
   * 用户名不是手机号，只有种子数据能创建（注册接口仍强制 11 位手机号）。
   */
  const demo = await tx.prepare('INSERT INTO users (phone,password,nickname,avatar,role,created_at) VALUES (?,?,?,?,?,?)')
    .run('jiayu', hashPassword('123456'), '佳屿运营', '', 'admin', now);

  const shop = await tx.prepare(`INSERT INTO merchants (user_id,name,intro,logo,contact,status,created_at,reviewed_at)
                    VALUES (?,?,?,?,?,?,?,?)`)
    .run(demo.lastInsertRowid, '佳屿自营旗舰店', '官方自营店铺，全类目经营', '🏪', '400-888-6688', 'active', now, now);

  /*
   * 把种子商品归到这个店铺名下。
   *
   * 商品在函数开头就插完了，那时还没有店铺，merchant_id 全是 NULL；
   * 而商家端的 /products、/orders、/dashboard 都按 merchant_id 过滤，
   * 不补这一句，jiayu 账号进商家后台会看到「0 个商品、0 笔订单」，
   * 像是数据没灌进去。
   */
  await tx.prepare('UPDATE products SET merchant_id=?').run(shop.lastInsertRowid);

  // 演示订单 / 售后 / 待审核商家：让三端一登录就有数据可操作
  const orderCount = await seedDemoOrders(tx, uid, shop.lastInsertRowid);
  await seedExtraMerchants(tx, now);

  return { products: seedData.products.length, skus: skuTotal, orders: orderCount };
}


/**
 * 演示订单与售后。
 *
 * 商家端和平台端的列表都靠 order_items.merchant_id 关联，
 * 只灌商品不灌订单的话，jiayu 登录进去订单/售后全是空列表，
 * 发货、同意退款这些操作根本没法试。
 * 这里造 5 笔订单（待发货 2、待收货 1、已完成 2）和 2 张待处理售后。
 */
async function seedDemoOrders(tx, userId, merchantId) {
  const exists = await tx.prepare('SELECT COUNT(*) c FROM orders').get();
  if (Number(exists.c) > 0) return 0;

  const nowMs = Date.now();
  const ago = h => new Date(nowMs - h * 36e5).toISOString();
  const addr = JSON.stringify({
    name: '张小星', phone: '13800138000',
    region: '浙江省 杭州市 西湖区', detail: '文三路 100 号 佳屿大厦 12 层'
  });
  const picks = seedData.products.slice(0, 5);

  const plans = [
    { status: 'paid', hours: 2, qty: 1, remark: '请尽快发货，工作日白天没人在家' },
    { status: 'paid', hours: 9, qty: 2, remark: null },
    { status: 'shipped', hours: 28, qty: 1, remark: null },
    { status: 'done', hours: 52, qty: 1, remark: null },
    { status: 'done', hours: 78, qty: 3, remark: null }
  ];

  const orders = [];

  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i];
    const p = picks[i] || picks[0];
    const goods = Math.round(Number(p.price) * plan.qty * 100) / 100;
    const createdAt = ago(plan.hours);
    const paidAt = ago(Math.max(0, plan.hours - 0.05));
    const shippedAt = ['shipped', 'done'].includes(plan.status) ? ago(Math.max(0, plan.hours - 1)) : null;
    const finishedAt = plan.status === 'done' ? ago(Math.max(0, plan.hours - 20)) : null;

    const r = await tx.prepare(`
      INSERT INTO orders (order_no,user_id,goods_amount,freight,discount,pay_amount,status,
                          address_json,remark,created_at,paid_at,shipped_at,finished_at,carrier,tracking_no)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'JY' + String(20261123100 + i), userId, goods, 0, 0, goods, plan.status,
      addr, plan.remark, createdAt, paidAt, shippedAt, finishedAt,
      shippedAt ? '顺丰速运' : null,
      shippedAt ? 'SF' + String(7100000000 + i) : null
    );

    orders.push({ id: r.lastInsertRowid, status: plan.status, product: p, qty: plan.qty, amount: goods });
  }

  let images = [];
  try { images = JSON.parse(imagesOf(picks[0]) || '[]'); } catch { images = []; }
  const fallbackImg = images[0] || '';

  for (const o of orders) {
    let imgs = [];
    try { imgs = JSON.parse(imagesOf(o.product) || '[]'); } catch { imgs = []; }
    await tx.prepare(`
      INSERT INTO order_items (order_id,product_id,title,image,price,qty,spec,merchant_id)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      o.id, o.product.id, o.product.title, imgs[0] || fallbackImg,
      o.product.price, o.qty, '经典黑 / 标准版', merchantId
    );
  }

  const doneOrders = orders.filter(o => o.status === 'done');
  for (let i = 0; i < doneOrders.length; i++) {
    const o = doneOrders[i];
    const item = await tx.prepare('SELECT id FROM order_items WHERE order_id=? LIMIT 1').get(o.id);
    if (!item) continue;

    const rf = await tx.prepare(`
      INSERT INTO refunds (refund_no,order_id,user_id,type,reason,description,amount,status,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
      'RF' + String(20261123200 + i), o.id, userId,
      i === 0 ? 'refund' : 'return',
      i === 0 ? '不想要了' : '尺码不合适',
      '已经和客服沟通过，希望尽快处理，谢谢。',
      o.amount, 'pending', ago(6 - i * 2)
    );

    await tx.prepare(`
      INSERT INTO refund_items (refund_id,order_item_id,product_id,title,qty,amount)
      VALUES (?,?,?,?,?,?)`).run(
      rf.lastInsertRowid, item.id, o.product.id, o.product.title, o.qty, o.amount
    );
  }

  return orders.length;
}

/**
 * 额外的商家记录：一个待审核、一个已停用。
 * 平台端「商家管理」只有一条营业中的店铺时，审核 / 停用这些动作没东西可点。
 */
async function seedExtraMerchants(tx, now) {
  const row = await tx.prepare('SELECT COUNT(*) c FROM merchants').get();
  if (Number(row.c) > 1) return 0;

  const list = [
    { phone: '13900000002', name: '果乐生鲜', intro: '产地直发时令水果', logo: '🍎', role: 'merchant', status: 'pending' },
    { phone: '13900000003', name: '轻野户外', intro: '露营与徒步装备', logo: '⛺', role: 'merchant', status: 'suspended' }
  ];

  let n = 0;
  for (const m of list) {
    const exists = await tx.prepare('SELECT id FROM users WHERE phone=?').get(m.phone);
    let uid = exists?.id;
    if (!uid) {
      const u = await tx.prepare('INSERT INTO users (phone,password,nickname,avatar,role,created_at) VALUES (?,?,?,?,?,?)')
        .run(m.phone, hashPassword('merchant888'), m.name, m.logo, m.role, now);
      uid = u.lastInsertRowid;
    }
    await tx.prepare(`INSERT INTO merchants (user_id,name,intro,logo,contact,status,created_at,reviewed_at)
                      VALUES (?,?,?,?,?,?,?,?)`)
      .run(uid, m.name, m.intro, m.logo, m.phone, m.status, now, m.status === 'suspended' ? now : null);
    n++;
  }
  return n;
}

/** 按真实评价重算评分 */
async function refreshRating(tx, productId) {
  const stat = await tx.prepare('SELECT COUNT(*) c, AVG(rating) a FROM reviews WHERE product_id=?').get(productId);
  const count = Number(stat.c || 0);
  const avg = count ? Math.round(Number(stat.a) * 10) / 10 : 5.0;
  await tx.prepare('UPDATE products SET rating=?, rating_count=? WHERE id=?').run(avg, count, productId);
}

/** 券模板入库（幂等：券表非空则跳过） */
async function seedCoupons(tx) {
  const row = await tx.prepare('SELECT COUNT(*) c FROM coupons').get();
  if (Number(row.c) > 0) return 0;

  const now = Date.now();
  for (const c of seedData.coupons) {
    await tx.prepare(`INSERT INTO coupons
      (title,type,value,min_amount,scope,scope_id,total,claimed,per_user,start_at,end_at,status,description)
      VALUES (?,?,?,?,?,?,?,0,?,?,?,1,?)`).run(
      c.title, c.type, c.value, c.min_amount, c.scope, c.scope_id, c.total, c.per_user,
      new Date(now - 864e5).toISOString(),
      new Date(now + c.days * 864e5).toISOString(),
      c.desc
    );
  }
  return seedData.coupons.length;
}

module.exports = { seedProducts, seedCoupons, refreshRating, buildDetail };
