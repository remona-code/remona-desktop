'use strict';
const { formatTotal } = require('../src/money');

module.exports = ({ test, eq }) => {
  test('tam tutar sade yazılır', () => {
    const out = formatTotal(1200);
    eq(out.endsWith('12'), true);
    eq(out.includes('.00'), false);
  });
};
