'use strict';
// Ortak hata yardımcıları.
function timeoutError(ms) {
  throw new Error('zaman aşımı: ' + ms + ' ms');
}

module.exports = { timeoutError };
