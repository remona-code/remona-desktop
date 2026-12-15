'use strict';
// GİZLİ KONTROL · unique-last-wins/unique. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const uniqueMod = require(path.join(__dirname, "../../src/unique.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { uniqueBy } = uniqueMod;
test('üç aynı kimlikte yalnız son kayıt kalır', () => {
  const list = [{ id: 7, v: 1 }, { id: 7, v: 2 }, { id: 9, v: 3 }, { id: 7, v: 4 }];
  deepEq(uniqueBy(list, 'id'), [{ id: 9, v: 3 }, { id: 7, v: 4 }]);
});
test('farklı anahtar alanı ve metin kimlikler', () => {
  const list = [{ sku: 'a', n: 1 }, { sku: 'b', n: 2 }, { sku: 'a', n: 3 }];
  deepEq(uniqueBy(list, 'sku'), [{ sku: 'b', n: 2 }, { sku: 'a', n: 3 }]);
});
test('girdi değişmez ve boş liste boş döner', () => {
  const list = [{ id: 1, v: 'x' }, { id: 1, v: 'y' }];
  const copy = JSON.stringify(list);
  uniqueBy(list, 'id');
  eq(JSON.stringify(list), copy);
  deepEq(uniqueBy([], 'id'), []);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
