'use strict';
// Görünür örnek: bilinmeyen fiyat sıfır sayılmamalı.
const { costSummary } = require('../src/cost/summary');

module.exports = ({ test, eq }) => {
  test('bilinmeyen fiyat ayrı sayılır', () => {
    const r = costSummary([{ model: 'x', pricePer1k: null, tokens: 1000 }]);
    eq(r.totalUsd, 0);
    eq(r.unknownCount, 1);
    eq(r.pricedCount, 0);
  });
};
