/**
 * 密码哈希：scrypt + 随机盐
 * 拆成独立模块，这样单元测试不需要连数据库。
 */
const crypto = require('crypto');

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(8).toString('hex');
  const h = crypto.scryptSync(String(password), s, 32).toString('hex');
  return `${s}:${h}`;
}

function verifyPassword(password, stored) {
  const [salt] = String(stored || '').split(':');
  if (!salt) return false;
  const expected = hashPassword(password, salt);
  // 定长比较，避免时序侧信道
  if (expected.length !== String(stored).length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(stored)));
}

module.exports = { hashPassword, verifyPassword };
