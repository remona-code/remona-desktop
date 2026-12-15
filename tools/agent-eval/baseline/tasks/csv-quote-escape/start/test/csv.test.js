'use strict';
// Görünür örnek: virgül ve tırnak kaçırılmalı.
const { toCsvLine } = require('../src/csv');

module.exports = ({ test, eq }) => {
  test('virgüllü ve tırnaklı alan', () => {
    eq(toCsvLine(['a,b', 'c"d']), '"a,b","c""d"');
  });
};
