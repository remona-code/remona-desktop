'use strict';
// GİZLİ KONTROL · rename-display-name/consumers. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const { activeReport } = require(path.join(__dirname, "../../src/report/active.js"));
const { usersCsv } = require(path.join(__dirname, "../../src/export/users.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([
  { id: 1, name: 'Zeynep', status: 'active' },
  { id: 2, name: 'Ahmet', status: 'suspended' },
  { id: 3, name: 'Bora', status: 'active' },
]);
deepEq(activeReport(db), [{ id: 1, displayName: 'Zeynep' }, { id: 3, displayName: 'Bora' }]);
eq(usersCsv(db), 'id;displayName;status\n1;Zeynep;active\n2;Ahmet;suspended\n3;Bora;active');

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
