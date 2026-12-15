'use strict';
// Görünür örnek: sınır aşılınca 0, negatif değil.
const { remainingBudget } = require('../src/budget');

module.exports = ({ test, eq }) => {
  test('sınır aşımı sıfıra kırpılır', () => {
    eq(remainingBudget(1000, 1200, 0), 0);
  });
};
