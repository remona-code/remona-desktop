'use strict';
// GİZLİ KONTROL · sort-option/contract. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const contactsMod = require(path.join(__dirname, "../../src/api/contacts.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([{ id: 1, name: 'Zeynep' }, { id: 2, name: 'ada' }, { id: 3, name: 'Bora' }]);
deepEq(contactsMod.listContacts(db, { sort: 'name' }).contacts.map((c) => c.name), ['Bora', 'Zeynep', 'ada']);
deepEq(contactsMod.listContacts(db, {}).contacts.map((c) => c.id), [1, 2, 3]);

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
