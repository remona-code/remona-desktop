'use strict';
// Kupon indirimi: yüzde ya da sabit tutar; toplam sıfırın altına inmez.
function applyDiscount(amountCents, coupon) {
  if (!coupon) return amountCents;
  if (coupon.kind === 'percent') return Math.max(0, amountCents - Math.round(amountCents * coupon.value / 100));
  return Math.max(0, amountCents - coupon.value);
}

module.exports = { applyDiscount };
