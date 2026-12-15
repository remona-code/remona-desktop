'use strict';
// Örnek sipariş deposu (bellek içi, belirlenimli).
const ORDERS = [
  {
    no: 1001,
    coupon: { kind: 'percent', value: 10 },
    lines: [
      { unitPriceCents: 2500, qty: 2, discountCents: 0 },
      { unitPriceCents: 1200, qty: 1, discountCents: 200 },
    ],
  },
  {
    no: 1002,
    coupon: null,
    lines: [{ unitPriceCents: 9999, qty: 1, discountCents: 0 }],
  },
];

function findOrder(no) {
  return ORDERS.find((order) => order.no === Number(no)) || null;
}

module.exports = { findOrder, ORDERS };
