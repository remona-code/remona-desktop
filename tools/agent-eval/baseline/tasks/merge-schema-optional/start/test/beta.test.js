'use strict';
const { normalizeUser } = require('../src/user');

module.exports = ({ test, eq }) => {
  test('yerel ayar varsayılanı', () => {
    eq(normalizeUser({ id: 1 }).locale, 'tr');
  });
};
