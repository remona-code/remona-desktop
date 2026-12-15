'use strict';
// Fatura CSV. Para birimi parametresi alınır ama biçimleyiciye geçirilmiyor.
const { formatAmount } = require('../format/money');

function invoiceCsv(db, currency) {
  return ['id;amount'].concat(db.scan({}).map((x) => x.id + ';' + formatAmount(x.amountCents))).join('\n');
}

module.exports = { invoiceCsv };
