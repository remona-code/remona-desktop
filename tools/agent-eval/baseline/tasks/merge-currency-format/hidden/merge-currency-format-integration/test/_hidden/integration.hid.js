'use strict';
// GİZLİ KONTROL · merge-currency-format/integration. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Üçlü karşılaştırma: iki dalın davranışı birlikte.
const path = require('node:path');
const assert = require('node:assert');
const { formatTotal } = require(path.join(__dirname, "../../src/money.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('simge ve sade ondalık birlikte', () => {
  eq(formatTotal(1200, 'TRY'), '₺12');
  eq(formatTotal(1234, 'USD'), '$12.34');
  eq(formatTotal(50, 'EUR'), '€0.50');
  eq(formatTotal(0), '₺0');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
