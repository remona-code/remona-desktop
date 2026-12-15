'use strict';
// Tutar biçimleyici: kuruşu ondalığa çevirir. Para birimi parametresi henüz kullanılmıyor.
const SYMBOLS = { TRY: '₺', USD: '$', EUR: '€' };

function formatAmount(cents, currency) {
  return (cents / 100).toFixed(2) + ' TL';
}

module.exports = { formatAmount, SYMBOLS };
