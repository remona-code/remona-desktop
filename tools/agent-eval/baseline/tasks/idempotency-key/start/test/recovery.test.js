'use strict';
// Görünür örnek: son denemesi başarısız istek ücretlenmemeli.
const { summarize } = require('../src/billing/ledger');

module.exports = ({ test, eq }) => {
  test('tekil etki ve en yüksek deneme', () => {
    const r = summarize([
      { key: 'a', attempt: 1, status: 'ok', cents: 500 },
      { key: 'a', attempt: 2, status: 'failed', cents: 0 },
      { key: 'b', attempt: 1, status: 'ok', cents: 250 },
    ]);
    eq(r.chargedCents, 250);
    eq(r.chargedKeys, 1);
    eq(r.ignored, 1);
  });
};
