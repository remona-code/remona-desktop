'use strict';
// GİZLİ KONTROL · api-page-size/contract. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const apiMod = require(path.join(__dirname, "../../src/api/products.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { listProducts } = apiMod;
const DATA = [
  { id: 1, name: 'a', stock: 4 },
  { id: 2, name: 'b', stock: 9 },
  { id: 3, name: 'c', stock: 2 },
  { id: 4, name: 'd', stock: 7 },
  { id: 5, name: 'e', stock: 1 },
  { id: 6, name: 'f', stock: 5 },
  { id: 7, name: 'g', stock: 0 },
];
const db = createDb(DATA);
test('üçlü sayfalar ve token zinciri', () => {
  const p1 = listProducts(db, { limit: 3 });
  deepEq(p1.products.map((x) => x.id), [1, 2, 3]);
  eq(p1.nextPageToken, 3);
  const p2 = listProducts(db, { limit: 3, pageToken: p1.nextPageToken });
  deepEq(p2.products.map((x) => x.id), [4, 5, 6]);
  eq(p2.nextPageToken, 6);
  const p3 = listProducts(db, { limit: 3, pageToken: p2.nextPageToken });
  deepEq(p3.products.map((x) => x.id), [7]);
  eq(p3.nextPageToken, null);
});
test('limit zorunlu, aralık dışı reddedilir', () => {
  let threw = 0;
  for (const limit of [undefined, 0, -1, 101, 1.5]) {
    try { listProducts(db, limit === undefined ? {} : { limit }); } catch (err) { threw += 1; }
  }
  eq(threw, 5);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
