'use strict';
// Fiyat önbelleği: anahtar fiyat kimliğini taşır.
const cache = new Map();

function cacheKey(priceId, currency) {
  return 'price:' + priceId;
}

function getPrice(priceId, currency, fetchPrice) {
  const key = cacheKey(priceId, currency);
  if (!cache.has(key)) cache.set(key, fetchPrice(priceId, currency));
  return cache.get(key);
}

function __clear() {
  cache.clear();
}

module.exports = { cacheKey, getPrice, __clear };
