'use strict';
// GİZLİ KONTROL · cost-unknown-price/cost. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const costMod = require(path.join(__dirname, "../../src/cost/summary.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { costSummary } = costMod;
test('bilinen, sıfır ve bilinmeyen fiyat birlikte', () => {
  const r = costSummary([
    { model: 'a', pricePer1k: 2.5, tokens: 2000 },
    { model: 'b', pricePer1k: 0, tokens: 1000 },
    { model: 'c', pricePer1k: null, tokens: 5000 },
  ]);
  eq(r.totalUsd, 5);
  eq(r.unknownCount, 1);
  eq(r.pricedCount, 2);
});
test('toplam iki ondalığa yuvarlanır', () => {
  eq(costSummary([{ pricePer1k: 1.111, tokens: 1000 }]).totalUsd, 1.11);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
