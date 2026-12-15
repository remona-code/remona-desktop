'use strict';
// GİZLİ KONTROL · api-page-size/consumers. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const { lowStock } = require(path.join(__dirname, "../../src/report/lowStock.js"));
const { inventoryCsv } = require(path.join(__dirname, "../../src/export/inventory.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const DATA = [];
for (let i = 1; i <= 9; i += 1) DATA.push({ id: i, name: 'u' + i, stock: i % 3 === 0 ? 0 : 9 });
const db = createDb(DATA);
deepEq(lowStock(db), [{ id: 3, name: 'u3' }, { id: 6, name: 'u6' }, { id: 9, name: 'u9' }]);
eq(inventoryCsv(db).split('\n').length, 10);
eq(inventoryCsv(db).split('\n')[9], '9;u9;0');

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
