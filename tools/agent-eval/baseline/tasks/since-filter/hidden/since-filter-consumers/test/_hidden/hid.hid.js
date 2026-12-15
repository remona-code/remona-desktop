'use strict';
// GİZLİ KONTROL · since-filter/consumers. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const { activityReport } = require(path.join(__dirname, "../../src/report/activity.js"));
const { eventsCsv } = require(path.join(__dirname, "../../src/export/events.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([
  { id: 1, at: 1, kind: 'open' },
  { id: 2, at: 100, kind: 'close' },
  { id: 3, at: 120, kind: 'open' },
  { id: 4, at: 130, kind: 'close' },
]);
deepEq(activityReport(db), { open: 1, close: 2 });
eq(eventsCsv(db), 'id;at;kind\n2;100;close\n3;120;open\n4;130;close');

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
