'use strict';
// GİZLİ KONTROL · rename-display-name/contract. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const usersMod = require(path.join(__dirname, "../../src/api/users.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const res = usersMod.listUsers(createDb([
  { id: 4, name: 'Deniz', status: 'active' },
  { id: 5, name: 'Ece', status: 'banned' },
  { id: 6, name: 'Fatih', status: 'active' },
]), { status: 'active' });
deepEq(res.users, [{ id: 4, displayName: 'Deniz', status: 'active' }, { id: 6, displayName: 'Fatih', status: 'active' }]);
eq(Object.keys(res.users[0]).sort().join(','), 'displayName,id,status');

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
