'use strict';
// GİZLİ KONTROL · sort-option/consumers. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const { contactReport } = require(path.join(__dirname, "../../src/report/contacts.js"));
const { contactsCsv } = require(path.join(__dirname, "../../src/export/contacts.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([{ id: 1, name: 'Cem' }, { id: 2, name: 'Ada' }, { id: 3, name: 'Bora' }]);
deepEq(contactReport(db), [{ id: 2, name: 'Ada' }, { id: 3, name: 'Bora' }, { id: 1, name: 'Cem' }]);
eq(contactsCsv(db), 'id;name\n2;Ada\n3;Bora\n1;Cem');

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
