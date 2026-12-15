'use strict';
// GİZLİ KONTROL · response-shape-items/contract. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const tasksMod = require(path.join(__dirname, "../../src/api/tasks.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([
  { id: 1, title: 'a', done: true },
  { id: 2, title: 'b', done: false },
  { id: 3, title: 'c', done: false },
  { id: 4, title: 'd', done: true },
]);
deepEq(tasksMod.listTasks(db, {}).items.map((t) => t.id), [1, 2, 3, 4]);
eq(tasksMod.listTasks(db, {}).total, 4);
deepEq(tasksMod.listTasks(db, { done: true }).items.map((t) => t.id), [1, 4]);
eq(tasksMod.listTasks(db, { done: true }).total, 2);

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
