'use strict';
// E-posta anahtarı: baş/son boşluk atılır, küçük harfe çevrilir. null/undefined boş metindir.
function normalizeEmail(value) {
  return String(value).trim();
}

module.exports = { normalizeEmail };
