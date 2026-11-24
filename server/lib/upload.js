/**
 * 评价晒图：接收 data URL → 落盘
 *
 * 为什么不用 multer：
 *   项目依赖只有 express / mysql2 / redis，引入 multer 意味着多一个要审计的包。
 *   前端用 canvas 先把图压到 1200px、JPEG q0.82，再以 data URL 提交，
 *   体积可控（单张 < 700KB），用 JSON 传完全够用。
 *
 * 五道校验，少一道都是洞：
 *   1. 数量上限（3 张）—— 防止一次塞几百张把磁盘写满
 *   2. MIME 白名单（jpeg/png/webp）—— 不许 svg（可内嵌脚本）和任意二进制
 *   3. 解码后大小（1.5MB）—— base64 会膨胀 33%，光看字符串长度会被绕过
 *   4. 文件头魔数 —— MIME 是客户端声称的，魔数才是文件真实类型
 *   5. 文件名自己生成 —— 绝不用客户端传来的名字（路径穿越 / 覆盖文件）
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAX_FILES = 3;
const MAX_BYTES = 1.5 * 1024 * 1024;
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'public', 'uploads', 'reviews');
const URL_PREFIX = '/uploads/reviews/';

/* 店铺图标单独一个目录，和买家晒图分开，方便备份与清理策略区分 */
const SHOP_DIR = path.join(__dirname, '..', '..', 'public', 'uploads', 'shops');
const SHOP_PREFIX = '/uploads/shops/';

/* 买家头像单独一个目录：数量和体积都比晒图小，清理策略也不一样 */
const AVATAR_DIR = path.join(__dirname, '..', '..', 'public', 'uploads', 'avatars');
const AVATAR_PREFIX = '/uploads/avatars/';

/** 允许的类型：mime → 扩展名 */
const ALLOWED = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
};

/** 文件头魔数：声称是 jpeg 但内容其实是别的，这里会拦住 */
function sniff(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

/**
 * 解析 `data:image/jpeg;base64,xxxx`
 * @returns {{ ok: true, mime: string, buf: Buffer } | { ok: false, reason: string }}
 */
function parseDataUrl(input) {
  const s = String(input || '');
  const m = s.match(/^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) return { ok: false, reason: 'invalid' };

  const mime = m[1].toLowerCase();
  if (!ALLOWED[mime]) return { ok: false, reason: 'type' };

  let buf;
  try {
    buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (!buf.length) return { ok: false, reason: 'invalid' };
  if (buf.length > MAX_BYTES) return { ok: false, reason: 'size' };

  // 声称的类型和真实内容必须一致，否则按伪造处理
  const real = sniff(buf);
  if (real !== mime) return { ok: false, reason: 'type' };

  return { ok: true, mime, buf };
}

/**
 * 校验 + 落盘。返回可直接存进 reviews.images 的 URL 数组。
 * 任何一张不合格整批失败，并清掉已经写下的文件 —— 不留半套数据。
 */
async function saveReviewImages(list) {
  if (!Array.isArray(list) || !list.length) return { ok: true, urls: [] };
  if (list.length > MAX_FILES) return { ok: false, reason: 'count' };

  const parsed = [];
  for (const item of list) {
    const r = parseDataUrl(item);
    if (!r.ok) return { ok: false, reason: r.reason };
    parsed.push(r);
  }

  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const written = [];
  try {
    for (const p of parsed) {
      const name = `${Date.now().toString(36)}${crypto.randomBytes(6).toString('hex')}.${ALLOWED[p.mime]}`;
      await fs.promises.writeFile(path.join(UPLOAD_DIR, name), p.buf);
      written.push(path.join(UPLOAD_DIR, name));
    }
  } catch (err) {
    // 写盘失败：把写了一半的清掉，不然会留下一堆孤儿文件
    await Promise.all(written.map(f => fs.promises.unlink(f).catch(() => {})));
    throw err;
  }

  return { ok: true, urls: written.map(f => URL_PREFIX + path.basename(f)) };
}

/**
 * 店铺图标上传：单张，落盘到 /uploads/shops。
 *
 * 复用 parseDataUrl 的五道校验（MIME 白名单、解码后大小、文件头魔数），
 * 只是数量固定 1 张 —— 图标是单图位，多传就是覆盖。
 * 文件名自己生成，绝不用客户端传来的名字。
 */
async function saveShopLogo(dataUrl) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  fs.mkdirSync(SHOP_DIR, { recursive: true });
  const name = `shop-${Date.now().toString(36)}${crypto.randomBytes(6).toString('hex')}.${ALLOWED[parsed.mime]}`;
  await fs.promises.writeFile(path.join(SHOP_DIR, name), parsed.buf);
  return { ok: true, url: SHOP_PREFIX + name };
}

/**
 * 买家头像上传：单张，落盘到 /uploads/avatars。
 *
 * 和店铺图标同一套校验（MIME 白名单 / 解码后大小 / 文件头魔数），
 * 只是文件名前缀不同，方便日后按目录做清理和 CDN 规则。
 */
async function saveUserAvatar(dataUrl) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  fs.mkdirSync(AVATAR_DIR, { recursive: true });
  const name = `user-${Date.now().toString(36)}${crypto.randomBytes(6).toString('hex')}.${ALLOWED[parsed.mime]}`;
  await fs.promises.writeFile(path.join(AVATAR_DIR, name), parsed.buf);
  return { ok: true, url: AVATAR_PREFIX + name };
}

/** 校验失败的中文提示（前端直接弹） */
function rejectMessage(reason) {
  switch (reason) {
    case 'count': return `最多上传 ${MAX_FILES} 张图片`;
    case 'type': return '只支持 JPG / PNG / WebP 图片';
    case 'size': return '单张图片不能超过 1.5MB';
    default: return '图片格式不正确，请重新选择';
  }
}

module.exports = {
  MAX_FILES, MAX_BYTES, UPLOAD_DIR, URL_PREFIX, SHOP_DIR, SHOP_PREFIX,
  AVATAR_DIR, AVATAR_PREFIX,
  parseDataUrl, sniff, saveReviewImages, saveShopLogo, saveUserAvatar, rejectMessage
};
