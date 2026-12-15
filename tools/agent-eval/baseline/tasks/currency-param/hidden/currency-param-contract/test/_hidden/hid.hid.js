'use strict';
// GİZLİ KONTROL · currency-param/contract. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { formatAmount } = require(path.join(__dirname, "../../src/format/money.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

eq(formatAmount(5, 'TRY'), '₺0.05');
eq(formatAmount(999, 'USD'), '$9.99');
eq(formatAmount(100000, 'EUR'), '€1000.00');
let threw = 0;
try { formatAmount(1, 'JPY'); } catch (err) { threw = 1; }
eq(threw, 1);

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
