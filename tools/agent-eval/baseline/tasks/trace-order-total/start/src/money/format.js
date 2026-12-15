'use strict';
// Kuruşu "1.234,56 TL" biçimine çevirir.
function formatCents(cents) {
  const lira = Math.floor(cents / 100);
  const kurus = String(cents % 100).padStart(2, '0');
  return String(lira).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + kurus + ' TL';
}

module.exports = { formatCents };
