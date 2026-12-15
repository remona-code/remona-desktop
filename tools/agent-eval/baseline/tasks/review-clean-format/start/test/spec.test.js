'use strict';
// Görünür testler geçer: maske davranışı aynı.
const { maskEmail } = require('../src/masking');

module.exports = ({ test, eq }) => {
  test('maske korunur', () => {
    eq(maskEmail('ada@example.com'), 'a***@example.com');
    eq(maskEmail('bozuk'), '***');
  });
};
