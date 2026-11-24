/**
 * 账号仓储
 */

async function findByPhone(ex, phone) {
  return ex.prepare('SELECT * FROM users WHERE phone=?').get(String(phone));
}

async function findById(ex, id) {
  return ex.prepare("SELECT id,phone,nickname,avatar,role,COALESCE(status,'active') status,created_at FROM users WHERE id=?").get(Number(id));
}

async function existsPhone(ex, phone) {
  return !!(await ex.prepare('SELECT id FROM users WHERE phone=?').get(String(phone)));
}

async function insert(ex, u) {
  const info = await ex.prepare('INSERT INTO users (phone,password,nickname,avatar,role,created_at) VALUES (?,?,?,?,?,?)')
    .run(u.phone, u.password, u.nickname, u.avatar, u.role, u.createdAt);
  return Number(info.lastInsertRowid);
}

async function updateProfile(ex, id, { nickname, avatar }) {
  const info = await ex.prepare('UPDATE users SET nickname=COALESCE(?,nickname), avatar=COALESCE(?,avatar) WHERE id=?')
    .run(nickname || null, avatar || null, Number(id));
  return Number(info.changes);
}

/** 改角色（入驻申请通过后 consumer → merchant） */
async function updateRole(ex, id, role) {
  const info = await ex.prepare('UPDATE users SET role=? WHERE id=?').run(String(role), Number(id));
  return Number(info.changes);
}

module.exports = { findByPhone, findById, existsPhone, insert, updateProfile, updateRole };
