/**
 * 商家种子数据
 *
 * 现有 40 件商品本来就带 shop 文本（8 个店铺、每家 5 件），
 * 但 shop 只是个字符串，谁都能往上写、也没法回答「这件商品归谁管」。
 * 这里把 shop 升级成真正的商家主体：
 *
 *   users(role=merchant)  ←→  merchants(店铺)  ←  products.merchant_id
 *
 * 幂等：merchants 表已有数据就直接返回，不重复插入。
 */
const { hashPassword } = require('../lib/password');

/** 演示商家密码（与 README、后台提示保持一致） */
const MERCHANT_PASSWORD = 'merchant888';

/** 按店铺名给一个贴合的 emoji，纯粹为了列表好认 */
const LOGOS = {
  星耀官方旗舰店: '📱',
  素界服饰旗舰店: '👗',
  花漾美妆自营: '💄',
  云岭生鲜自营: '🥬',
  简造家居旗舰店: '🪑',
  疾风运动自营: '🏃',
  童趣母婴旗舰店: '🍼',
  博文图书专营店: '📚'
};

const INTROS = {
  星耀官方旗舰店: '星耀品牌官方直营，手机数码全系在售，全国联保',
  素界服饰旗舰店: '基础款服饰工厂直供，七天无理由退换',
  花漾美妆自营: '自营美妆个护，正品保障，专柜同源',
  云岭生鲜自营: '产地直发冷链，坏果包赔',
  简造家居旗舰店: '极简家居好物，质保三年',
  疾风运动自营: '专业运动装备，跑鞋/健身/户外',
  童趣母婴旗舰店: '母婴用品严选，A 类材质标准',
  博文图书专营店: '正版图书专营，满 99 包邮'
};

let seq = 0;
/** 演示商家手机号：13900000001 ~ 13900000008 */
const merchantPhone = i => `13900000${String(i).padStart(3, '0')}`;

/**
 * @param {object} tx 事务执行器
 * @returns {Promise<{merchants:number, linked:number}>}
 */
async function seedMerchants(tx) {
  const exist = await tx.prepare('SELECT COUNT(*) c FROM merchants').get();
  if (Number(exist.c) > 0) return { merchants: 0, linked: 0 };

  const now = new Date().toISOString();
  const shops = await tx.prepare(`
    SELECT shop, COUNT(*) c FROM products
    WHERE shop IS NOT NULL AND merchant_id IS NULL
    GROUP BY shop ORDER BY MIN(id)`).all();

  let linked = 0;
  for (const row of shops) {
    const name = row.shop;
    seq += 1;
    const phone = merchantPhone(seq);

    const info = await tx.prepare(
      'INSERT INTO users (phone,password,nickname,avatar,role,created_at) VALUES (?,?,?,?,?,?)'
    ).run(phone, hashPassword(MERCHANT_PASSWORD), `${name}掌柜`, LOGOS[name] || '🏪', 'merchant', now);
    const userId = Number(info.lastInsertRowid);

    const m = await tx.prepare(`
      INSERT INTO merchants (user_id,name,intro,logo,contact,status,created_at,reviewed_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(
      userId, name, INTROS[name] || `${name}，欢迎光临`, LOGOS[name] || '🏪',
      phone, 'active', now, now
    );
    const merchantId = Number(m.lastInsertRowid);

    const up = await tx.prepare('UPDATE products SET merchant_id=? WHERE shop=? AND merchant_id IS NULL')
      .run(merchantId, name);
    linked += Number(up.changes);
  }

  /**
   * 再留一个「待审核」的申请，用于演示平台端的审核流程。
   * 它没有商品，商家端登录后会看到「审核中」而不是空白后台。
   */
  seq += 1;
  const pendingPhone = merchantPhone(seq);
  const info = await tx.prepare(
    'INSERT INTO users (phone,password,nickname,avatar,role,created_at) VALUES (?,?,?,?,?,?)'
  ).run(pendingPhone, hashPassword(MERCHANT_PASSWORD), '拾光杂货铺掌柜', '🏪', 'merchant', now);
  await tx.prepare(`
    INSERT INTO merchants (user_id,name,intro,logo,contact,status,created_at)
    VALUES (?,?,?,?,?,?,?)`).run(
    Number(info.lastInsertRowid), '拾光杂货铺', '新入驻店铺，主营日式杂货与文具', '🏪', pendingPhone, 'pending', now
  );

  return { merchants: shops.length + 1, linked };
}

module.exports = { seedMerchants, MERCHANT_PASSWORD, LOGOS, INTROS };
