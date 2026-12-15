'use strict';
// GİZLİ KONTROL · dead-letter-once/deadletter. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const dlMod = require(path.join(__dirname, "../../src/recovery/deadletter.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { replay } = dlMod;
test('özgün sıra korunur, oynatılanlar atlanır', () => {
  const r = replay([
    { id: 5, ok: false, replayed: false },
    { id: 2, ok: false, replayed: true },
    { id: 9, ok: true, replayed: false },
    { id: 4, ok: false, replayed: false },
  ]);
  deepEq(r.order, [5, 4]);
  eq(r.replayedCount, 2);
});
test('boş ve tümü oynatılmış liste', () => {
  eq(replay([]).replayedCount, 0);
  eq(replay([{ id: 1, ok: false, replayed: true }]).replayedCount, 0);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
