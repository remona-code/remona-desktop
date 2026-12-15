'use strict';
// GİZLİ KONTROL · percent-rounding/money. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const moneyMod = require(path.join(__dirname, "../../src/money.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { discountCents } = moneyMod;
test('yarım kuruş yukarı yuvarlanır', () => {
  eq(discountCents(250, 1), 3);
  eq(discountCents(1050, 15), 158);
});
test('tam ve sıfır yüzdeler', () => {
  eq(discountCents(2500, 20), 500);
  eq(discountCents(999, 0), 0);
  eq(discountCents(100, 100), 100);
});
test('yüzde 0..100 aralığına kırpılır', () => {
  eq(discountCents(1000, 150), 1000);
  eq(discountCents(1000, -20), 0);
  eq(discountCents(1000, '10'), 100);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
