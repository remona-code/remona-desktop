'use strict';
// Uç nokta. Sonuç ekranı tüm tabloyu tek yanıtta istememeli.
const MAX_PAGE = 100;

// params: { status?, limit?, pageToken? } — toplam ve sayfalama henüz yok.
function listOrders(db, params) {
  const p = params || {};
  const all = db.scan({}).filter((o) => (p.status ? o.status === p.status : true));
  return { orders: all, nextPageToken: null };
}

module.exports = { listOrders, MAX_PAGE };
