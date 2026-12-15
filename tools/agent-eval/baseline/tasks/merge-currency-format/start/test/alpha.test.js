'use strict';
const { formatTotal } = require('../src/money');

module.exports = ({ test, eq }) => {
  test('para birimi simgesi', () => {
    eq(formatTotal(1234, 'USD'), '$12.34');
  });
};
