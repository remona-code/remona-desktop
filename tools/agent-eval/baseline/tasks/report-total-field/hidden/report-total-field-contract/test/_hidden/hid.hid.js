'use strict';
// GİZLİ KONTROL · report-total-field/contract. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const { listOrders } = require(path.join(__dirname, "../../src/api/orders.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const DATA = [];
for (let i = 1; i <= 7; i += 1) DATA.push({ id: i, amountCents: i * 100, status: i % 2 ? 'paid' : 'open' });
const db = createDb(DATA);
const p1 = listOrders(db, { limit: 3 });
deepEq(p1.orders.map((o) => o.id), [1, 2, 3]);
eq(p1.totalCount, 7);
eq(p1.nextPageToken, 3);
const p2 = listOrders(db, { status: 'paid', limit: 2 });
deepEq(p2.orders.map((o) => o.id), [1, 3]);
eq(p2.totalCount, 4);
const p3 = listOrders(db, { limit: 10, pageToken: 0 });
eq(p3.orders.length, 7);
eq(p3.nextPageToken, null);

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
