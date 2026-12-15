'use strict';
// GİZLİ KONTROL · retry-budget-reset/budget. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const budgetMod = require(path.join(__dirname, "../../src/budget.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { remainingBudget } = budgetMod;
test('iade kalana eklenir', () => {
  eq(remainingBudget(1000, 1200, 300), 100);
  eq(remainingBudget(500, 100, 25), 425);
});
test('bilinmeyen harcama null döner, sıfır sayılmaz', () => {
  eq(remainingBudget(1000, null, 0), null);
  eq(remainingBudget(1000, undefined, 50), null);
});
test('tam sınır ve sıfır limit', () => {
  eq(remainingBudget(1000, 1000, 0), 0);
  eq(remainingBudget(0, 0, 0), 0);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
