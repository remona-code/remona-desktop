'use strict';
// Yeniden deneme sarmalayıcısı.
function withRetry(fn) {
  return fn();
}

module.exports = { withRetry };
