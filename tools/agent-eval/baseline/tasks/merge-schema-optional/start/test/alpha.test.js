'use strict';
const { normalizeUser } = require('../src/user');

module.exports = ({ test, eq }) => {
  test('e-posta kırpılır ve küçülür', () => {
    eq(normalizeUser({ id: 1, email: ' Ada@Example.COM ' }).email, 'ada@example.com');
  });
};
