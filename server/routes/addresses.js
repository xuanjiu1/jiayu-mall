/** 收货地址 */
const express = require('express');
const { ex, withTransaction } = require('../lib/tx');
const { auth } = require('../lib/auth');
const { ok, bad, wrap, cut, isPhone } = require('../lib/http');
const repo = require('../repo/user');

const router = express.Router();
router.use(auth);

function readBody(body = {}) {
  return {
    name: cut(body.name, 20),
    phone: String(body.phone || '').trim(),
    region: cut(body.region, 60),
    detail: cut(body.detail, 120),
    isDefault: !!body.isDefault
  };
}

/*
 * 这里全部走主库（ex.primary），不用默认的读写路由。
 *
 * 地址是典型的「写完立刻要看」的数据：保存后前端马上重新拉一次列表，
 * 而那次是**新请求**、没有「本请求写过」的标记，会落到从库上。
 * 从库复制只要慢一点点，用户就会看到「刚填的地址没保存上」。
 * 单个用户的地址最多 10 条，走主库的成本可以忽略。
 */
router.get('/', wrap(async (req, res) => ok(res, await repo.listAddresses(ex.primary, req.user.id))));

router.post('/', wrap(async (req, res) => {
  const b = readBody(req.body);
  if (!b.name) return bad(res, '请填写收货人');
  if (!isPhone(b.phone)) return bad(res, '请输入正确的手机号');
  if (b.region.length < 2) return bad(res, '请填写所在地区');
  if (b.detail.length < 2) return bad(res, '请填写详细地址');

  if ((await repo.countAddresses(ex, req.user.id)) >= 10) return bad(res, '最多保存 10 个收货地址');

  // 「清掉其他默认地址 + 写新地址」必须在同一事务里
  const id = await withTransaction(async tx => {
    if (b.isDefault) await repo.clearDefaultAddress(tx, req.user.id);
    return repo.insertAddress(tx, { ...b, userId: req.user.id });
  });

  ok(res, await repo.getAddressById(ex.primary, id), '地址已保存');
}));

router.patch('/:id', wrap(async (req, res) => {
  const row = await repo.findAddress(ex.primary, req.params.id, req.user.id);
  if (!row) return bad(res, '地址不存在', 404);

  const b = readBody({ ...row, ...req.body, isDefault: req.body?.isDefault ?? row.is_default });
  if (!b.name || !isPhone(b.phone) || b.region.length < 2 || b.detail.length < 2) {
    return bad(res, '请填写完整的收货信息');
  }

  await withTransaction(async tx => {
    if (b.isDefault) await repo.clearDefaultAddress(tx, req.user.id);
    await repo.updateAddress(tx, row.id, b);
  });

  ok(res, await repo.getAddressById(ex.primary, row.id), '地址已更新');
}));

router.delete('/:id', wrap(async (req, res) => {
  await repo.removeAddress(ex, req.params.id, req.user.id);
  ok(res, null, '地址已删除');
}));

module.exports = router;
