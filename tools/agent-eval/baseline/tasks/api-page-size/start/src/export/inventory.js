'use strict';
// Envanter dışa aktarımı: id;name;stock.
const { listProducts } = require('../api/products');

function inventoryCsv(db) {
  const res = listProducts(db, {});
  return ['id;name;stock'].concat(res.products.map((p) => p.id + ';' + p.name + ';' + p.stock)).join('\n');
}

module.exports = { inventoryCsv };
