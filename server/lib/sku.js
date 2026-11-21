/**
 * SKU 生成（纯函数，不碰数据库，便于单测）
 *
 * 按规格笛卡尔积展开，库存按份数均分、余数给前面的。
 * 没有规格时生成一个「默认规格」，保证任何商品都有可下单单元。
 */
function buildSkus(p) {
  const specs = p.specs || [];
  if (!specs.length) {
    return [{ attrs: {}, spec: '默认规格', price: p.price, stock: p.stock }];
  }

  let combos = [{}];
  for (const [name, values] of specs) {
    const next = [];
    for (const combo of combos) for (const v of values) next.push({ ...combo, [name]: v });
    combos = next;
  }

  const n = combos.length;
  const base = Math.floor(p.stock / n);
  const rem = p.stock - base * n;

  return combos.map((attrs, i) => ({
    attrs,
    spec: Object.entries(attrs).map(([k, v]) => `${k}：${v}`).join(' / '),
    price: p.price,
    stock: base + (i < rem ? 1 : 0)
  }));
}

/** SKU 编码：XG + 4 位商品号 + 序号 */
const skuCode = (productId, index) => `XG${String(productId).padStart(4, '0')}-${index + 1}`;

module.exports = { buildSkus, skuCode };
