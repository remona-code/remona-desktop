'use strict';
const { normalizeScore } = require('../src/score');

module.exports = ({ test, eq }) => {
  test('aralık kırpılır', () => {
    eq(normalizeScore(150), 100);
    eq(normalizeScore(-5), 0);
  });
};
