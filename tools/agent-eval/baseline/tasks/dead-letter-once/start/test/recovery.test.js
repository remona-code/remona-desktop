'use strict';
// Görünür örnek: daha önce oynatılan öğe atlanır.
const { replay } = require('../src/recovery/deadletter');

module.exports = ({ test, eq, deepEq }) => {
  test('yalnız bir kez oynatılır', () => {
    const r = replay([
      { id: 1, ok: false, replayed: false },
      { id: 2, ok: true, replayed: false },
      { id: 3, ok: false, replayed: true },
    ]);
    deepEq(r.order, [1]);
    eq(r.replayedCount, 1);
  });
};
