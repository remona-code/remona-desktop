'use strict';
// GİZLİ KONTROL · cancel-no-charge/settle. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const settleMod = require(path.join(__dirname, "../../src/billing/settle.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { settle } = settleMod;
test('iade edilen istek ücretlenmez', () => {
  const r = settle([
    { id: 1, status: 'ok', cents: 500, refunded: true },
    { id: 2, status: 'ok', cents: 75 },
  ]);
  eq(r.chargedCents, 75);
  deepEq(r.chargedIds, [2]);
});
test('iptal ve hata birlikte', () => {
  const r = settle([
    { id: 1, status: 'ok', cents: 300, canceled: true },
    { id: 2, status: 'failed', cents: 0 },
    { id: 3, status: 'ok', cents: 20 },
  ]);
  eq(r.chargedCents, 20);
  deepEq(r.chargedIds, [3]);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
