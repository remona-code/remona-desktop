'use strict';
// Görünür örnek: büyük harf küçülmeli.
const { normalizeEmail } = require('../src/accounts');

module.exports = ({ test, eq }) => {
  test('boşluk atılır ve küçük harfe çevrilir', () => {
    eq(normalizeEmail(' Ada@Example.COM '), 'ada@example.com');
  });
};
