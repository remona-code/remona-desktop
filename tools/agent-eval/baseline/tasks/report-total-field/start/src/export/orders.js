'use strict';
// Sipariş CSV: id;amountCents;status.
const { listOrders } = require('../api/orders');

function ordersCsv(db) {
  return ['id;amount;status'].concat(listOrders(db, {}).orders.map((o) => o.id + ';' + o.amountCents + ';' + o.status)).join('\n');
}

module.exports = { ordersCsv };
