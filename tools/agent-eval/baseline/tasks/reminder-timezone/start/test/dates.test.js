'use strict';
// Görünür testler: Istanbul için gün hesabı (şu an hatayı üretir) ve UTC'de bozulmama.
const { dayKey, isSameDay } = require('../src/dates');

module.exports = ({ test, eq }) => {
  test('Istanbul için gün: UTC 21:30 yerel 00:30, ertesi gün', () => {
    eq(dayKey('2026-03-29T21:30:00Z', 180), '2026-03-30');
  });

  test('aynı gün karşılaştırması saat dilimi farkıyla yapılır', () => {
    eq(isSameDay('2026-03-29T22:10:00Z', '2026-03-30T01:00:00Z', 180), true);
  });

  test('UTC sıfır farkında gün değişmez', () => {
    eq(dayKey('2026-03-29T21:30:00Z', 0), '2026-03-29');
  });
};
