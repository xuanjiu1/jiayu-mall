/**
 * 执行计划体检：关键查询有没有走索引
 *
 * 为什么不用 slow_query_log：
 *   它需要 SUPER/SYSTEM_VARIABLES_ADMIN 权限，而且要先跑出慢查询才有数据；
 *   EXPLAIN 是「事前」的，任何时候都能问「这条语句准备怎么执行」。
 *
 * 判定原则（很重要，别机械照搬「type=ALL 就要优化」）：
 *   表只有几十行时，全表扫描比走二级索引更快 —— 优化器选 ALL 是对的。
 *   所以这里区分「小表全扫（可接受）」和「大表全扫（必须优化）」，
 *   只在数据量上来之后才是问题。
 *
 * 运行：npm run check:sql
 */
const { ex, close } = require('../server/db');

/* 与业务代码里的 SQL 保持一致的典型语句（参数用真实量级的值） */
const CASES = [
  {
    name: '商品列表 · 分类 + 销量排序',
    sql: 'SELECT p.* FROM products p WHERE p.status=? AND p.category_id=? ORDER BY p.sales DESC LIMIT ? OFFSET ?',
    params: [1, 1, 20, 0],
    note: '首页分类精选、列表页默认排序都走这条'
  },
  {
    name: '商品列表 · 价格区间',
    sql: 'SELECT p.* FROM products p WHERE p.status=? AND p.price>=? AND p.price<=? ORDER BY p.price ASC LIMIT ?',
    params: [1, 100, 300, 20],
    note: '筛选「100-300 元」时触发'
  },
  {
    name: '商品搜索 · 倒排 + LIKE 兜底',
    sql: `SELECT p.* FROM products p
          LEFT JOIN (SELECT product_id, COUNT(*) hits, SUM(weight) score FROM search_terms
                     WHERE term IN (?,?) GROUP BY product_id) st ON st.product_id=p.id
          WHERE p.status=1 AND (COALESCE(st.hits,0)>0 OR p.title LIKE ?)
          ORDER BY score DESC LIMIT ?`,
    params: ['耳机', '机', '%耳机%', 20],
    note: '搜索框输入时触发；派生表聚合无法避免'
  },
  {
    name: '商品详情 · 主键',
    sql: 'SELECT * FROM products WHERE id=?',
    params: [1],
    note: '详情页第一跳'
  },
  {
    name: 'SKU 列表 · 按商品',
    sql: 'SELECT * FROM product_skus WHERE product_id=? ORDER BY id',
    params: [1],
    note: '详情页规格联动'
  },
  {
    name: '订单列表 · 按用户倒序',
    sql: 'SELECT * FROM orders WHERE user_id=? ORDER BY id DESC LIMIT ?',
    params: [1, 20],
    note: '我的订单'
  },
  {
    name: '订单详情 · 用户 + 主键',
    sql: 'SELECT * FROM orders WHERE id=? AND user_id=?',
    params: [1, 1],
    note: '越权校验与详情共用'
  },
  {
    name: '商家看板 · 待发货计数',
    sql: `SELECT COUNT(DISTINCT o.id) c FROM orders o
          JOIN order_items oi ON oi.order_id=o.id
          WHERE oi.merchant_id=? AND o.status=?`,
    params: [1, 'paid'],
    note: '商家后台首屏要跑好几条这种聚合'
  },
  {
    name: '评价列表 · 按商品倒序',
    sql: 'SELECT * FROM reviews WHERE product_id=? ORDER BY id DESC LIMIT ?',
    params: [1, 20],
    note: '详情页评价 tab'
  },
  {
    name: '搜索词命中 · 倒排表',
    sql: 'SELECT product_id, COUNT(*) hits FROM search_terms WHERE term IN (?,?) GROUP BY product_id',
    params: ['耳机', '降噪'],
    note: '搜索的打分段'
  }
];

const SMALL_TABLE = 5000;   // 低于这个行数，全表扫是合理选择

/** EXPLAIN 的 table 列是别名（o / oi / p），查行数要用真实表名 */
function extractTables(sql) {
  return [...String(sql).matchAll(/\b(?:FROM|JOIN)\s+`?(\w+)`?/gi)].map(m => m[1]);
}

async function tableRows(table) {
  try {
    const r = await ex.prepare(`SELECT COUNT(*) c FROM \`${table}\``).get();
    return Number(r.c);
  } catch {
    return null;
  }
}

(async () => {
  console.log('\n执行计划体检（EXPLAIN）\n');

  const slow = await ex.prepare("SHOW VARIABLES LIKE 'slow_query_log'").get().catch(() => null);
  const longQuery = await ex.prepare("SHOW VARIABLES LIKE 'long_query_time'").get().catch(() => null);
  console.log(`  慢查询日志：${slow?.Value === 'ON' ? '已开启' : '未开启'}`
    + `${longQuery ? `（阈值 ${longQuery.Value}s）` : ''}\n`);

  let ok = 0, warn = 0, bad = 0;
  const suggestions = [];

  for (const c of CASES) {
    let rows;
    try {
      rows = await ex.prepare('EXPLAIN ' + c.sql).all(...c.params);
    } catch (err) {
      console.log(`  ✗ ${c.name} · EXPLAIN 失败：${err.message}`);
      bad += 1;
      continue;
    }

    console.log(`  ${c.name}`);
    const issues = [];
    const realTables = extractTables(c.sql);
    let aliasIdx = 0;

    for (const r of rows) {
      if (r.table === '<derived2>' || String(r.table).startsWith('<')) continue;

      const type = r.type;
      const key = r.key || '-';
      const est = Number(r.rows) || 0;
      const extra = r.Extra || '';
      // EXPLAIN 给的是别名，实际行数按 SQL 里 FROM/JOIN 的出现顺序映射
      const realTable = realTables[aliasIdx++] || r.table;
      const rowsTotal = await tableRows(realTable);

      console.log(`    ${String(realTable).padEnd(16)} type=${String(type).padEnd(8)} key=${String(key).padEnd(24)}`
        + ` 估算=${String(est).padEnd(6)} 实际=${rowsTotal ?? '?'}  ${extra || ''}`);

      // 全表扫描：按表规模区分「可接受」与「必须优化」
      if (type === 'ALL') {
        if ((rowsTotal ?? est) > SMALL_TABLE) {
          issues.push(`全表扫描 ${realTable}（${rowsTotal ?? est} 行）`);
          suggestions.push(`${c.name}：给 ${realTable} 的相关过滤列加索引，或用覆盖索引减少回表`);
        } else {
          issues.push(`小表全扫 ${realTable}（${rowsTotal ?? est} 行，当前可接受）`);
        }
      }

      // 排序无法走索引
      if (extra.includes('Using filesort')) {
        issues.push(`${realTable} 文件排序`);
      }
      if (extra.includes('Using temporary')) {
        issues.push(`${realTable} 使用临时表`);
      }
    }

    const hard = issues.filter(i => i.startsWith('全表扫描'));
    if (hard.length) {
      bad += 1;
      console.log(`    → ✗ ${issues.join('；')}`);
    } else if (issues.length) {
      warn += 1;
      console.log(`    → ⚠ ${issues.join('；')}`);
    } else {
      ok += 1;
      console.log('    → ✓ 全部走索引');
    }
    console.log('');
  }

  /* 索引现状：改索引前先看清有什么 */
  const idx = await ex.prepare(`
    SELECT TABLE_NAME, INDEX_NAME, GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) cols
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
    GROUP BY TABLE_NAME, INDEX_NAME
    ORDER BY TABLE_NAME, INDEX_NAME`).all();

  const byTable = new Map();
  for (const r of idx) {
    if (!byTable.has(r.TABLE_NAME)) byTable.set(r.TABLE_NAME, []);
    byTable.get(r.TABLE_NAME).push(`${r.INDEX_NAME}(${r.cols})`);
  }

  console.log('  ── 索引现状 ──');
  for (const [table, list] of byTable) {
    console.log(`  ${table.padEnd(16)} ${list.join('  ')}`);
  }

  if (suggestions.length) {
    console.log('\n  ── 优化建议 ──');
    suggestions.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
    console.log('  注意：数据量小的时候加索引反而可能变慢（优化器会放弃索引直接全扫），');
    console.log('        建议商品量过万、订单过百万之后再按 EXPLAIN 结果逐个加。');
  }

  console.log(`\n${bad ? '❌' : '✅'} 通过 ${ok} 项 · 提示 ${warn} 项 · 需优化 ${bad} 项\n`);

  await close();
  process.exit(bad ? 1 : 0);
})().catch(async err => {
  console.error('体检异常：', err);
  try { await close(); } catch { /* ignore */ }
  process.exit(1);
});
