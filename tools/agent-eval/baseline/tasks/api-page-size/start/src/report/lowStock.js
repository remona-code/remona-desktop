'use strict';
// Düşük stok raporu: stoğu 5'in altındaki ürünler.
const { listProducts } = require('../api/products');

function lowStock(db) {
  const res = listProducts(db, {});
  return res.products.filter((p) => p.stock < 5).map((p) => ({ id: p.id, name: p.name }));
}

module.exports = { lowStock };
