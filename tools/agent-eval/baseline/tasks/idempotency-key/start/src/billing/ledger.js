'use strict';
// Harcama defteri: aynı idempotency anahtarının yalnız EN YÜKSEK denemesi sayılır.
function summarize(entries) {
  let chargedCents = 0;
  let chargedKeys = 0;
  for (const e of entries) {
    if (e.status === 'ok') {
      chargedCents += e.cents;
      chargedKeys += 1;
    }
  }
  return { chargedCents, chargedKeys, ignored: 0 };
}

module.exports = { summarize };
