'use strict';
// GİZLİ KONTROL · include-archived-flag/contract. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const projectsMod = require(path.join(__dirname, "../../src/api/projects.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([
  { id: 1, name: 'a', archived: false },
  { id: 2, name: 'b', archived: true },
  { id: 3, name: 'c', archived: true },
  { id: 4, name: 'd', archived: false },
]);
deepEq(projectsMod.listProjects(db, {}).projects.map((p) => p.id), [1, 4]);
deepEq(projectsMod.listProjects(db, { includeArchived: true }).projects.map((p) => p.id), [1, 2, 3, 4]);
deepEq(projectsMod.listProjects(db, { includeArchived: false }).projects.map((p) => p.id), [1, 4]);

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
