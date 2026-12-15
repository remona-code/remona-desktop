'use strict';
// GİZLİ KONTROL · report-total-field/consumers. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const { orderSummary } = require(path.join(__dirname, "../../src/report/summary.js"));
const { ordersCsv } = require(path.join(__dirname, "../../src/export/orders.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const DATA = [];
for (let i = 1; i <= 6; i += 1) DATA.push({ id: i, amountCents: 100, status: 'paid' });
const db = createDb(DATA);
deepEq(orderSummary(db), { count: 6, amountCents: 600 });
const lines = ordersCsv(db).split('\n');
eq(lines.length, 7);
eq(lines[6], '6;100;paid');

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
