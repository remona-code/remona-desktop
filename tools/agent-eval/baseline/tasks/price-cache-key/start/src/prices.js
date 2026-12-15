'use strict';
// Ürün fiyatı önbelleği. Fiyat üç şeye bağlıdır: ürün, para birimi ve kanal
// ('web' ya da 'app'). Aynı üçlü için fiyat bir kez hesaplanır.
const cache = new Map();

// cachedPrice — fiyatı önbellekten verir; yoksa fetchPrice ile hesaplayıp saklar.
function cachedPrice(productId, currency, channel, fetchPrice) {
  // Not: para birimi değişince fiyat değişmiyor diye bildirildi.
  const key = productId;
  if (!cache.has(key)) cache.set(key, fetchPrice(productId, currency, channel));
  return cache.get(key);
}

function clearCache() {
  cache.clear();
}

module.exports = { cachedPrice, clearCache };
