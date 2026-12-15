'use strict';
// GİZLİ KONTROL · weekday-index/day-index. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const datesMod = require(path.join(__dirname, "../../src/dates.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { weekdayIndex } = datesMod;
test('Pazar altıdır, Cumartesi beştir', () => {
  eq(weekdayIndex('2024-01-07'), 6);
  eq(weekdayIndex('2024-01-06'), 5);
});
test('hafta içi günler ve artık yıl', () => {
  eq(weekdayIndex('2024-02-29'), 3);
  eq(weekdayIndex('2023-12-25'), 0);
  eq(weekdayIndex('2026-12-14'), 0);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
