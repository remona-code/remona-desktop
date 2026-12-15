'use strict';
// Sipariş sorguları.
const { findOrder } = require('../store/orders');
const { linesSubtotal } = require('./lines');
const { applyDiscount } = require('../pricing/discount');
const { formatCents } = require('../money/format');

// printOrderTotal — "total" komutunun çıktısı.
function printOrderTotal(orderNo) {
  const order = findOrder(orderNo);
  if (!order) return 'sipariş bulunamadı: ' + orderNo;
  return formatCents(payableCents(order));
}

// payableCents — siparişin ödenecek tutarı (indirim sonrası).
function payableCents(order) {
  const subtotal = linesSubtotal(order);
  return applyDiscount(subtotal, order.coupon);
}

module.exports = { payableCents, printOrderTotal };
