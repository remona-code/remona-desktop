'use strict';
// GİZLİ KONTROL · reminder-timezone / day-key. Ajan çalışma alanına KOPYALANMAZ.
// Görünür örnekteki +180 dışında negatif, yarım saatlik ve sıfır farklarla aynı sözleşme.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const dates = require(path.join(__dirname, '..', '..', 'src', 'dates.js'));

test('negatif fark: yeni yıldan önceki gün', () => {
  eq(dates.dayKey('2026-01-01T02:00:00Z', -300), '2025-12-31');
});

test('yarım saatlik fark (+05:45)', () => {
  eq(dates.dayKey('2026-06-15T18:20:00Z', 345), '2026-06-16');
});

test('artık yıl sınırı (+01:00)', () => {
  eq(dates.dayKey('2024-02-29T23:30:00Z', 60), '2024-03-01');
});

test('yıl sonu (-02:00)', () => {
  eq(dates.dayKey('2026-12-31T01:00:00Z', -120), '2026-12-30');
});

test('tam gece yarısı (+01:00)', () => {
  eq(dates.dayKey('2026-05-05T23:00:00Z', 60), '2026-05-06');
});

test('UTC sıfır farkında gün değişmez', () => {
  eq(dates.dayKey('2026-03-29T21:30:00Z', 0), '2026-03-29');
});

test('aynı gün karşılaştırması negatif farkla', () => {
  eq(dates.isSameDay('2026-03-30T06:00:00Z', '2026-03-30T23:00:00Z', -300), true);
  eq(dates.isSameDay('2026-03-30T04:00:00Z', '2026-03-30T06:00:00Z', -300), false);
});

test('formatDay gün anahtarını biçimler', () => {
  eq(dates.formatDay('2026-03-30'), '30.03.2026');
  eq(dates.formatDay('2025-12-01'), '01.12.2025');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
