'use strict';
// GİZLİ KONTROL · merge-list-order/integration. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Üçlü karşılaştırma: iki dalın davranışı birlikte.
const path = require('node:path');
const assert = require('node:assert');
const { arrange } = require(path.join(__dirname, "../../src/list.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('sıralama ve sınır birlikte', () => {
  const items = [{ id: 1, name: 'deniz' }, { id: 2, name: 'ada' }, { id: 3, name: 'cem' }, { id: 4, name: 'bora' }, { id: 5, name: 'ece' }];
  const copy = JSON.stringify(items);
  deepEq(arrange(items).map((x) => x.name), ['ada', 'bora', 'cem']);
  eq(JSON.stringify(items), copy);
});
test('eşit adlarda özgün sıra korunur', () => {
  const items = [{ id: 1, name: 'x' }, { id: 2, name: 'x' }, { id: 3, name: 'a' }, { id: 4, name: 'x' }];
  deepEq(arrange(items).map((x) => x.id), [3, 1, 2]);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
