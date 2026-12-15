'use strict';
// Görünür testler: yeniden deneme tek etki, bilinmeyen fiyat ayrı, belirsiz sonuç beklemede.
const { reconcile } = require('../src/billing/ledger');

const RECORDS = [
  { requestId: 'r1', attempt: 1, priceMicros: 1200, status: 'failed' },
  { requestId: 'r1', attempt: 2, priceMicros: 1800, status: 'ok' },
  { requestId: 'r2', attempt: 1, priceMicros: null, status: 'ok' },
  { requestId: 'r3', attempt: 1, priceMicros: 900, status: 'unknown' },
];

module.exports = ({ test, eq }) => {
  test('yeniden deneme tek istek sayılır ve yalnız son deneme ücreti yazılır', () => {
    const r = reconcile(RECORDS);
    eq(r.requests, 3);
    eq(r.totalMicros, 1800);
  });

  test('fiyatı bilinmeyen istek sıfır sayılmaz, ayrı sayılır', () => {
    eq(reconcile(RECORDS).unknownPrice, 1);
  });

  test('sonucu belirsiz istek beklemeye alınır', () => {
    eq(reconcile(RECORDS).pending, 1);
  });

  test('boş defter sıfırlarla döner', () => {
    eq(JSON.stringify(reconcile([])), JSON.stringify({ totalMicros: 0, unknownPrice: 0, pending: 0, requests: 0 }));
  });
};
