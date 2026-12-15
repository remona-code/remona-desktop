'use strict';
// alpha dalı: puanı 0..100 aralığına kırpar.
function normalizeScore(value) {
  return Math.max(0, Math.min(100, value));
}

module.exports = { normalizeScore };
