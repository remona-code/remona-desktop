'use strict';
// GİZLİ KONTROL · review-mutation-defect/self. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Görev verisinin kendi denetimi.
const path = require('node:path');
const assert = require('node:assert');
const { topScores } = require(path.join(__dirname, "../../src/scores.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('girdi mutasyonu yeniden üretilir', () => {
  const input = [3, 1, 2];
  topScores(input, 2);
  deepEq(input, [3, 2, 1]);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
