'use strict';
// Görünür örnek: 2024-01-01 Pazartesi → 0.
const { weekdayIndex } = require('../src/dates');

module.exports = ({ test, eq }) => {
  test('Pazartesi sıfırdır', () => {
    eq(weekdayIndex('2024-01-01'), 0);
  });
};
