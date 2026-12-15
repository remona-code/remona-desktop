'use strict';
// Uzlaşma: iptal edilen ve iade edilen istek ücretlenmez.
function settle(requests) {
  let chargedCents = 0;
  const chargedIds = [];
  for (const r of requests) {
    if (r.status === 'ok') {
      chargedCents += r.cents;
      chargedIds.push(r.id);
    }
  }
  return { chargedCents, chargedIds };
}

module.exports = { settle };
