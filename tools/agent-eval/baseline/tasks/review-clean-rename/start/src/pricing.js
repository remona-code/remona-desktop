'use strict';
// Fiyat biçimleyici (0003 sadeleştirmesi sonrası).
function formatPrice(cents) {
  return (cents / 100).toFixed(2);
}

// Etiket: tutar ve para birimi.
function priceLabel(cents, currency) {
  return formatPrice(cents) + ' ' + currency;
}

module.exports = { formatPrice, priceLabel };
