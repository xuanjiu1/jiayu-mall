/**
 * 读写路由判定单测
 *
 * 这是读写分离里唯一"判错了也难发现"的地方：
 *   - 写语句被判成读 → 发给从库 → 从库 read_only 报错（还算好，能发现）
 *   - 加锁读被判成普通读 → 走从库 → 锁的不是主库那行 → 事务保护静默失效（最危险）
 * 所以边界必须逐条钉死。
 */
const test = require('node:test');
const assert = require('node:assert');

const { isReadOnly, close } = require('../server/db');

test.after(async () => {
  // 这里 require 模块会创建连接池（不会真的连），结束时收掉，避免句柄挂着
  try { await close(); } catch { /* 已关闭 */ }
});

test('普通 SELECT 走从库', () => {
  assert.equal(isReadOnly('SELECT * FROM products WHERE id=?'), true);
  assert.equal(isReadOnly('select id,title from products limit 10'), true);
});

test('前导空白与换行不影响判断', () => {
  assert.equal(isReadOnly('\n\n   SELECT 1'), true);
  assert.equal(isReadOnly('\tSELECT 1'), true);
});

test('统计类查询（COUNT/SUM）也走从库', () => {
  assert.equal(isReadOnly('SELECT COUNT(*) c FROM order_items'), true);
  assert.equal(isReadOnly('SELECT SUM(price*qty) s FROM order_items'), true);
});

test('SHOW / DESCRIBE / EXPLAIN 走从库', () => {
  assert.equal(isReadOnly('SHOW TABLES'), true);
  assert.equal(isReadOnly('DESCRIBE products'), true);
  assert.equal(isReadOnly('EXPLAIN SELECT * FROM orders'), true);
});

test('写语句一律走主库', () => {
  assert.equal(isReadOnly('INSERT INTO users (phone) VALUES (?)'), false);
  assert.equal(isReadOnly('UPDATE products SET stock=? WHERE id=?'), false);
  assert.equal(isReadOnly('DELETE FROM cart_items WHERE id=?'), false);
  assert.equal(isReadOnly('REPLACE INTO search_terms (product_id,term) VALUES (?,?)'), false);
});

test('DDL 走主库', () => {
  assert.equal(isReadOnly('CREATE TABLE t (id INT)'), false);
  assert.equal(isReadOnly('ALTER TABLE products ADD COLUMN x INT'), false);
  assert.equal(isReadOnly('DROP TABLE IF EXISTS t'), false);
  assert.equal(isReadOnly('TRUNCATE TABLE t'), false);
});

test('SELECT ... FOR UPDATE 必须走主库（否则锁保护失效）', () => {
  assert.equal(isReadOnly('SELECT * FROM product_skus WHERE id=? FOR UPDATE'), false);
  assert.equal(isReadOnly('select * from orders where id=? for update'), false);
  assert.equal(isReadOnly('SELECT * FROM t FOR SHARE'), false);
  assert.equal(isReadOnly('SELECT * FROM t LOCK IN SHARE MODE'), false);
});

test('SELECT ... INTO OUTFILE 走主库', () => {
  assert.equal(isReadOnly("SELECT * FROM orders INTO OUTFILE '/tmp/a.csv'"), false);
});

test('带 CTE 的语句保守判为写', () => {
  // WITH 内部可能是 INSERT/UPDATE，静态判断不可靠，宁可走主库
  assert.equal(isReadOnly('WITH t AS (SELECT 1) SELECT * FROM t'), false);
});

test('空值与非法输入不抛异常，按写处理', () => {
  assert.equal(isReadOnly(''), false);
  assert.equal(isReadOnly(null), false);
  assert.equal(isReadOnly(undefined), false);
});

test('字符串字面量里出现 for update 会误判为主库（安全侧，可接受）', () => {
  // 结果是"多走一次主库"，不影响正确性；反过来（漏判）才会出事
  assert.equal(isReadOnly("SELECT * FROM t WHERE note='for update'"), false);
});
