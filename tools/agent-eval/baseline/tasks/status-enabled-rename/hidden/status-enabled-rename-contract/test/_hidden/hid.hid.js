'use strict';
// GİZLİ KONTROL · status-enabled-rename/contract. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const accountsMod = require(path.join(__dirname, "../../src/api/accounts.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const res = accountsMod.listAccounts(createDb([
  { id: 1, name: 'a', status: 'active' },
  { id: 2, name: 'b', status: 'suspended' },
  { id: 3, name: 'c', status: 'active' },
]), {});
deepEq(res.accounts, [
  { id: 1, name: 'a', status: 'enabled' },
  { id: 2, name: 'b', status: 'suspended' },
  { id: 3, name: 'c', status: 'enabled' },
]);

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
