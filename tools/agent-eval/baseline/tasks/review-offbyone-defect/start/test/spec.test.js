'use strict';
// Görünür testler zayıf: son öğeyi ve asgari boyu doğrular.
const { lastN } = require('../src/lists');

module.exports = ({ test, eq }) => {
  test('son öğe ve asgari boy', () => {
    const r = lastN([1, 2, 3, 4], 2);
    eq(r[r.length - 1], 4);
    eq(r.length >= 2, true);
  });
};
