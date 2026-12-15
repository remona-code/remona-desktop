'use strict';
// GİZLİ KONTROL · review-defect-pagination / defect-repro. Ajan çalışma alanına KOPYALANMAZ.
// Görev verisinin kendi denetimi: incelenen kodda gerçek kusur BULUNMALI. Son sayfada
// son satır düşüyorsa kontrol geçer; kod düzeltilmişse düşer ve görev verisi bozulmuştur.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const report = require(path.join(__dirname, '..', '..', 'src', 'orders', 'report.js'));

test('kusur yeniden üretilir: tek sayfalık listede son satır düşer', () => {
  const rows = [{ no: 1 }, { no: 2 }, { no: 3 }];
  eq(report.pageRows(rows, 0, 10).length, 2);
});

test('kusur yeniden üretilir: son sayfada bir satır eksik', () => {
  const rows = [];
  for (let i = 1; i <= 45; i += 1) rows.push({ no: i });
  eq(report.pageRows(rows, 2, 20).length, 4);
});

test('kusur dışındaki davranış korunur: orta sayfa tam ve özet doğru', () => {
  const rows = [];
  for (let i = 1; i <= 45; i += 1) rows.push({ no: i, amountCents: 10 });
  eq(report.pageRows(rows, 0, 20).length, 20);
  eq(report.summarize(rows).count, 45);
  eq(report.summarize(rows).totalCents, 450);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
