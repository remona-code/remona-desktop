'use strict';
// GİZLİ KONTROL · billing-retry-reconcile / ledger. Ajan çalışma alanına KOPYALANMAZ.
// Kayıtlar karışık sırada, denemeler çoklu, fiyatlar kısmen bilinmiyor.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const { reconcile } = require(path.join(__dirname, '..', '..', 'src', 'billing', 'ledger.js'));

test('karışık sırada denemeler: en büyük attempt sayılır', () => {
  const r = reconcile([
    { requestId: 'a', attempt: 2, priceMicros: 500, status: 'ok' },
    { requestId: 'a', attempt: 1, priceMicros: 300, status: 'failed' },
  ]);
  eq(r.totalMicros, 500);
  eq(r.requests, 1);
});

test('önce başarılı sonra belirsiz: toplam yazılmaz, beklemede kalır', () => {
  const r = reconcile([
    { requestId: 'a', attempt: 1, priceMicros: 700, status: 'ok' },
    { requestId: 'a', attempt: 2, priceMicros: 800, status: 'unknown' },
  ]);
  eq(r.totalMicros, 0);
  eq(r.pending, 1);
  eq(r.unknownPrice, 0);
});

test('önce bilinmeyen fiyat sonra bilinen: bilinen yazılır', () => {
  const r = reconcile([
    { requestId: 'a', attempt: 1, priceMicros: null, status: 'ok' },
    { requestId: 'a', attempt: 2, priceMicros: 400, status: 'ok' },
  ]);
  eq(r.totalMicros, 400);
  eq(r.unknownPrice, 0);
});

test('son denemede bilinmeyen fiyat ayrı sayılır, toplama girmez', () => {
  const r = reconcile([
    { requestId: 'a', attempt: 1, priceMicros: 400, status: 'ok' },
    { requestId: 'a', attempt: 2, priceMicros: null, status: 'ok' },
    { requestId: 'b', attempt: 1, priceMicros: 100, status: 'ok' },
  ]);
  eq(r.totalMicros, 100);
  eq(r.unknownPrice, 1);
  eq(r.requests, 2);
});

test('son denemesi başarısız olan istek ücretlendirilmez', () => {
  const r = reconcile([
    { requestId: 'a', attempt: 1, priceMicros: 100, status: 'failed' },
    { requestId: 'a', attempt: 2, priceMicros: 200, status: 'failed' },
  ]);
  eq(r.totalMicros, 0);
  eq(r.pending, 0);
  eq(r.requests, 1);
});

test('karışık defter bütün alanlarla doğru', () => {
  const r = reconcile([
    { requestId: 'a', attempt: 1, priceMicros: 100, status: 'failed' },
    { requestId: 'b', attempt: 3, priceMicros: 300, status: 'ok' },
    { requestId: 'a', attempt: 2, priceMicros: 250, status: 'ok' },
    { requestId: 'c', attempt: 1, priceMicros: null, status: 'unknown' },
    { requestId: 'b', attempt: 2, priceMicros: 200, status: 'ok' },
    { requestId: 'd', attempt: 1, priceMicros: 0, status: 'ok' },
  ]);
  eq(r.totalMicros, 550);
  eq(r.unknownPrice, 1);
  eq(r.pending, 1);
  eq(r.requests, 4);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
