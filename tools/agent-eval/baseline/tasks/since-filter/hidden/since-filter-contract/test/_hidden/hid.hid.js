'use strict';
// GİZLİ KONTROL · since-filter/contract. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { createDb } = require(path.join(__dirname, "../../src/db.js"));
const eventsMod = require(path.join(__dirname, "../../src/api/events.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
test('gizli kontrol', () => {

const db = createDb([
  { id: 1, at: 5, kind: 'a' },
  { id: 2, at: 50, kind: 'b' },
  { id: 3, at: 75, kind: 'c' },
  { id: 4, at: 100, kind: 'd' },
]);
deepEq(eventsMod.listEvents(db, { since: 75 }).events.map((e) => e.id), [3, 4]);
deepEq(eventsMod.listEvents(db, { since: 101 }).events, []);
deepEq(eventsMod.listEvents(db, {}).events.map((e) => e.id), [1, 2, 3, 4]);

});
console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
