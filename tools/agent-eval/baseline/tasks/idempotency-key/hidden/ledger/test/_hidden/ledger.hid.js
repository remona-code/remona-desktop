'use strict';
// GİZLİ KONTROL · idempotency-key/ledger. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const ledgerMod = require(path.join(__dirname, "../../src/billing/ledger.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { summarize } = ledgerMod;
test('kayıt sırasından bağımsız en yüksek deneme', () => {
  const r = summarize([
    { key: 'a', attempt: 3, status: 'ok', cents: 700 },
    { key: 'a', attempt: 1, status: 'ok', cents: 100 },
    { key: 'a', attempt: 2, status: 'failed', cents: 0 },
  ]);
  eq(r.chargedCents, 700);
  eq(r.chargedKeys, 1);
  eq(r.ignored, 2);
});
test('bilinmeyen durum ücretlenmez', () => {
  const r = summarize([
    { key: 'x', attempt: 1, status: 'unknown', cents: 900 },
    { key: 'y', attempt: 1, status: 'ok', cents: 30 },
  ]);
  eq(r.chargedCents, 30);
  eq(r.ignored, 0);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
