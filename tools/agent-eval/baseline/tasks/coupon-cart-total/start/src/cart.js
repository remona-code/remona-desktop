'use strict';
// Sepet hesabı. Paralar kuruş (tam sayı) olarak tutulur. Kupon yüzdesi
// uygulandığı andaki ara toplama göre hesaplanır ve sepete yazılır.
function createCart() {
  return { items: [], coupon: null, discountCents: 0 };
}

function subtotalCents(cart) {
  return cart.items.reduce((sum, item) => sum + item.unitPriceCents * item.qty, 0);
}

function addItem(cart, item) {
  cart.items.push({ productId: item.productId, unitPriceCents: item.unitPriceCents, qty: item.qty });
  return cart;
}

function applyCoupon(cart, code, percent) {
  cart.coupon = { code: code, percent: percent };
  cart.discountCents = Math.round(subtotalCents(cart) * percent / 100);
  return cart;
}

// Kuponu kaldırır. Ara toplam değişmez; yalnız indirim ortadan kalkar.
function removeCoupon(cart) {
  cart.coupon = null;
  return cart;
}

function totalCents(cart) {
  return subtotalCents(cart) - cart.discountCents;
}

module.exports = { createCart, addItem, applyCoupon, removeCoupon, subtotalCents, totalCents };
