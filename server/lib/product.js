/** 商品序列化：把库里的下划线字段整理成前端可用结构 */
function parseProduct(row) {
  if (!row) return null;
  const seckillLeft = Math.max(0, (row.seckill_stock || 0) - (row.seckill_sold || 0));
  const p = {
    ...row,
    originalPrice: row.original_price,
    ratingCount: row.rating_count,
    tags: safeJson(row.tags, []),
    specs: safeJson(row.specs, []),
    params: safeJson(row.params, {}),
    images: safeJson(row.images, [])
  };
  p.seckill = row.seckill_price
    ? { price: row.seckill_price, stock: seckillLeft, sold: row.seckill_sold || 0, total: row.seckill_stock || 0 }
    : null;
  p.finalPrice = p.seckill && seckillLeft > 0 ? p.seckill.price : p.price;
  p.stockLeft = p.seckill && seckillLeft > 0 ? seckillLeft : row.stock;
  p.soldOut = p.stockLeft <= 0;
  return p;
}

function safeJson(text, fallback) {
  try {
    const v = JSON.parse(text ?? '');
    return v ?? fallback;
  } catch { return fallback; }
}

module.exports = { parseProduct, safeJson };
