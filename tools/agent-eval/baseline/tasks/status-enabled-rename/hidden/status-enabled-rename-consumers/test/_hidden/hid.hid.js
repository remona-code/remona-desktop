'use strict';
// GİZLİ KONTROL · status-enabled-rename/consumers. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const { activeAccounts } = require(path.join(__dirname, "../../src/report/accounts.js"));
const { accountsCsv } = require(path.join(__dirname, "../../src/export/accounts.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([
  { id: 1, name: 'a', status: 'active' },
  { id: 2, name: 'b', status: 'suspended' },
  { id: 3, name: 'c', status: 'active' },
]);
deepEq(activeAccounts(db), [{ id: 1, name: 'a' }, { id: 3, name: 'c' }]);
eq(accountsCsv(db).split('\n')[1], '1;a;enabled');

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
