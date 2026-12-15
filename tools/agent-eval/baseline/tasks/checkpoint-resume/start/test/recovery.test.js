'use strict';
// Görünür örnek: checkpoint partisi atlanır.
const { remaining } = require('../src/recovery/checkpoint');

module.exports = ({ test, deepEq }) => {
  test('checkpoint sonrası devam', () => {
    const batches = [
      { id: 1, items: ['a'] },
      { id: 2, items: ['b', 'c'] },
      { id: 3, items: ['d'] },
    ];
    deepEq(remaining(batches, 1), ['b', 'c', 'd']);
  });
};
