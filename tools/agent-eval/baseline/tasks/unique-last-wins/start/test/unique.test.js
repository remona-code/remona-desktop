'use strict';
// Görünür örnek: son kayıt kazanmalı.
const { uniqueBy } = require('../src/unique');

module.exports = ({ test, deepEq }) => {
  test('aynı kimlikte son kayıt kalır', () => {
    const list = [
      { id: 1, v: 'a' },
      { id: 2, v: 'b' },
      { id: 1, v: 'c' },
    ];
    deepEq(uniqueBy(list, 'id'), [{ id: 2, v: 'b' }, { id: 1, v: 'c' }]);
  });
};
