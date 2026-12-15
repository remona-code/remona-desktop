'use strict';
// Sipariş özeti.
const { listOrders } = require('../api/orders');

function orderSummary(db) {
  const res = listOrders(db, {});
  return { count: res.orders.length, amountCents: res.orders.reduce((s, o) => s + o.amountCents, 0) };
}

module.exports = { orderSummary };
