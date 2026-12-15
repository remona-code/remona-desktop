'use strict';
// Uç nokta. Sonuç ekranı tüm tabloyu tek yanıtta istememeli.
const MAX_PAGE = 100;

// params: { limit?, pageToken? } — sayfalama henüz yok; bütün satırlar döner.
function listProducts(db, params) {
  const p = params || {};
  const all = db.scan({});
  return { products: all, nextPageToken: null };
}

module.exports = { listProducts, MAX_PAGE };
