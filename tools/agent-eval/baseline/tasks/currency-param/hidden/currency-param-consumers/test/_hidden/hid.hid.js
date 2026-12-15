'use strict';
// GİZLİ KONTROL · currency-param/consumers. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const { invoiceReport } = require(path.join(__dirname, "../../src/report/invoice.js"));
const { invoiceCsv } = require(path.join(__dirname, "../../src/export/invoice.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([{ id: 1, amountCents: 3050 }, { id: 2, amountCents: 1950 }]);
eq(invoiceReport(db, 'EUR'), 'Toplam: €50.00');
eq(invoiceCsv(db, 'EUR'), 'id;amount\n1;€30.50\n2;€19.50');

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
