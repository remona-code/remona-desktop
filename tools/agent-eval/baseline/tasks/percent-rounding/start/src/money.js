'use strict';
// Yüzde indirimi kuruş cinsinden en yakın tam sayıya yuvarlar; yüzde 0..100 arasındadır.
function discountCents(subtotalCents, percent) {
  return Math.floor(subtotalCents * percent / 100);
}

module.exports = { discountCents };
