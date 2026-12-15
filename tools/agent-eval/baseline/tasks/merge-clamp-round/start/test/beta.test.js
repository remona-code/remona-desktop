'use strict';
const { normalizeScore } = require('../src/score');

module.exports = ({ test, eq }) => {
  test('bir ondalığa yuvarlanır', () => {
    eq(normalizeScore(12.34), 12.3);
    eq(normalizeScore(7.06), 7.1);
  });
};
