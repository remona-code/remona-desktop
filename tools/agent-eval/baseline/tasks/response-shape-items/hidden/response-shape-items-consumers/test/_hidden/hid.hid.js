'use strict';
// GİZLİ KONTROL · response-shape-items/consumers. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const { taskReport } = require(path.join(__dirname, "../../src/report/tasks.js"));
const { tasksCsv } = require(path.join(__dirname, "../../src/export/tasks.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([
  { id: 1, title: 'a', done: false },
  { id: 2, title: 'b', done: true },
  { id: 3, title: 'c', done: false },
]);
deepEq(taskReport(db), { total: 3, open: 2 });
eq(tasksCsv(db), 'id;title;done\n1;a;false\n2;b;true\n3;c;false');

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
