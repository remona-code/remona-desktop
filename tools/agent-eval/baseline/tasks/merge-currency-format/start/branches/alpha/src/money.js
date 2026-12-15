'use strict';
// alpha dalı: para birimi simgesi.
const SYMBOLS = { TRY: '₺', USD: '$', EUR: '€' };

function formatTotal(cents, currency) {
  return SYMBOLS[currency || 'TRY'] + (cents / 100).toFixed(2);
}

module.exports = { formatTotal };
