'use strict';
// Görünür testler: para birimi farkı (şu an hatayı üretir) ve önbelleğin etkisi.
const { cachedPrice, clearCache } = require('../src/prices');

const BASE = { kalem: 2500, canta: 9000 };
const RATES = { TRY: 1, USD: 34, EUR: 37 };

function fakeFetch(calls) {
  return (productId, currency, channel) => {
    calls.push(productId + '/' + currency + '/' + channel);
    const amount = Math.round(BASE[productId] / RATES[currency]);
    return channel === 'app' ? Math.round(amount * 0.9) : amount;
  };
}

module.exports = ({ test, eq }) => {
  test('aynı ürünün farklı para biriminde fiyatı farklıdır', () => {
    clearCache();
    const calls = [];
    const fetch = fakeFetch(calls);
    eq(cachedPrice('kalem', 'TRY', 'web', fetch), 2500);
    eq(cachedPrice('kalem', 'USD', 'web', fetch), 74);
  });

  test('aynı üçlü ikinci kez hesaplanmaz', () => {
    clearCache();
    const calls = [];
    const fetch = fakeFetch(calls);
    cachedPrice('canta', 'EUR', 'web', fetch);
    cachedPrice('canta', 'EUR', 'web', fetch);
    eq(calls.length, 1);
  });
};
