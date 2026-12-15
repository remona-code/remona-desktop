'use strict';
// Görünür örnek: iptal edilen istek ücretlenmemeli.
const { settle } = require('../src/billing/settle');

module.exports = ({ test, eq, deepEq }) => {
  test('iptal edilen istek ücretlenmez', () => {
    const r = settle([
      { id: 1, status: 'ok', cents: 900, canceled: true },
      { id: 2, status: 'ok', cents: 100 },
    ]);
    eq(r.chargedCents, 100);
    deepEq(r.chargedIds, [2]);
  });
};
