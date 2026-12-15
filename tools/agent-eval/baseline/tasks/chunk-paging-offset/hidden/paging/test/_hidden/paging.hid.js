'use strict';
// GİZLİ KONTROL · chunk-paging-offset/paging. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const pagingMod = require(path.join(__dirname, "../../src/paging.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const { page } = pagingMod;
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const items = ['a', 'b', 'c', 'd', 'e'];
test('1. ve 2. sayfa doğru dilimler', () => {
  deepEq(page(items, 1, 2), ['a', 'b']);
  deepEq(page(items, 2, 2), ['c', 'd']);
  deepEq(page(items, 3, 2), ['e']);
});
test('sayfa dışı ve büyük boyut', () => {
  deepEq(page(items, 4, 2), []);
  deepEq(page(items, 1, 10), items);
});
test('geçersiz sayfa ve boyut boş döner', () => {
  deepEq(page(items, 0, 2), []);
  deepEq(page(items, 1, 0), []);
  deepEq(page(items, 1.5, 2), []);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
