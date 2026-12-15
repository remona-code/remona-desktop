'use strict';
// Görünür örnek: üst dizine çıkma reddedilmeli.
const { guardPath } = require('../src/sandbox/guard');

module.exports = ({ test, eq }) => {
  test('../ yolu kök dışına çıkar', () => {
    eq(guardPath('../secret.txt').ok, false);
  });
};
