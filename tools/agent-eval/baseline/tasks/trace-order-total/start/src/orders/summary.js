'use strict';
// Sipariş listesi sayfası özeti: indirim ÖNCESİ ara toplamı gösterir.
const { linesSubtotal } = require('./lines');

function listSummary(orders) {
  const rows = orders.map((order) => ({ no: order.no, subtotalCents: linesSubtotal(order) }));
  return { rows, subtotalCents: rows.reduce((sum, r) => sum + r.subtotalCents, 0) };
}

module.exports = { listSummary };
