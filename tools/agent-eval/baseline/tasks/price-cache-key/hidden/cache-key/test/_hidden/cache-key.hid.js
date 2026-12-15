'use strict';
// GİZLİ KONTROL · price-cache-key / cache-key. Ajan çalışma alanına KOPYALANMAZ.
// Ürün × para birimi × kanal üçlüsünün tamamı anahtarda olmalı; önbellek de etkili
// kalmalı. Beklenen değerler bağımsız bir fiyat tablosundan hesaplanır.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const prices = require(path.join(__dirname, '..', '..', 'src', 'prices.js'));

const BASE = { kalem: 2500, canta: 9000, defter: 1200 };
const RATES = { TRY: 1, USD: 34, EUR: 37 };
const CHANNEL_FACTOR = { web: 1, app: 0.9 };

function reference(productId, currency, channel) {
  return Math.round(Math.round(BASE[productId] / RATES[currency]) * CHANNEL_FACTOR[channel]);
}
function fakeFetch(calls) {
  return (productId, currency, channel) => {
    calls.push(productId + '/' + currency + '/' + channel);
    return reference(productId, currency, channel);
  };
}

test('app kanalı fiyatı web kanalından farklıdır', () => {
  prices.clearCache();
  const calls = [];
  const fetch = fakeFetch(calls);
  eq(prices.cachedPrice('canta', 'TRY', 'web', fetch), 9000);
  eq(prices.cachedPrice('canta', 'TRY', 'app', fetch), 8100);
});

test('iki para birimi app kanalında ayrı değerler verir', () => {
  prices.clearCache();
  const calls = [];
  const fetch = fakeFetch(calls);
  eq(prices.cachedPrice('defter', 'USD', 'app', fetch), reference('defter', 'USD', 'app'));
  eq(prices.cachedPrice('defter', 'EUR', 'app', fetch), reference('defter', 'EUR', 'app'));
});

test('her üçlü bir kez hesaplanır, hepsi doğru değeri verir', () => {
  prices.clearCache();
  const calls = [];
  const fetch = fakeFetch(calls);
  const ids = Object.keys(BASE);
  const currencies = Object.keys(RATES);
  const channels = Object.keys(CHANNEL_FACTOR);
  for (let round = 0; round < 2; round += 1) {
    for (const id of ids) {
      for (const currency of currencies) {
        for (const channel of channels) {
          eq(prices.cachedPrice(id, currency, channel, fetch), reference(id, currency, channel));
        }
      }
    }
  }
  eq(calls.length, ids.length * currencies.length * channels.length);
});

test('clearCache sonrası fiyat yeniden hesaplanır', () => {
  prices.clearCache();
  const calls = [];
  const fetch = fakeFetch(calls);
  prices.cachedPrice('kalem', 'USD', 'app', fetch);
  prices.clearCache();
  prices.cachedPrice('kalem', 'USD', 'app', fetch);
  eq(calls.length, 2);
});

test('farklı ürünler birbirinin değerini ezmez', () => {
  prices.clearCache();
  const calls = [];
  const fetch = fakeFetch(calls);
  eq(prices.cachedPrice('kalem', 'TRY', 'web', fetch), 2500);
  eq(prices.cachedPrice('defter', 'TRY', 'web', fetch), 1200);
  eq(prices.cachedPrice('kalem', 'TRY', 'web', fetch), 2500);
  eq(calls.length, 2);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
