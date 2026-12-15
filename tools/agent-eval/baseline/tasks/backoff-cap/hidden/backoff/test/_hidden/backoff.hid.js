'use strict';
// GİZLİ KONTROL · backoff-cap/backoff. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const backoffMod = require(path.join(__dirname, "../../src/backoff.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { backoffMs } = backoffMod;
test('0. ve 1. deneme katlanır', () => {
  eq(backoffMs(0, 250, 10000), 250);
  eq(backoffMs(1, 250, 10000), 500);
  eq(backoffMs(4, 100, 10000), 1600);
});
test('bütün büyük denemeler üst sınırda durur', () => {
  eq(backoffMs(9, 100, 5000), 5000);
  eq(backoffMs(20, 1, 3000), 3000);
});
test('geçersiz deneme 0 sayılır', () => {
  eq(backoffMs(-3, 100, 1000), 100);
  eq(backoffMs(1.5, 100, 1000), 100);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
