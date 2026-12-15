'use strict';
// Fatura raporu. Para birimi parametresi alınır ama biçimleyiciye geçirilmiyor.
const { createDb } = require('../db');
const { formatAmount } = require('../format/money');

function invoiceReport(db, currency) {
  const total = db.scan({}).reduce((s, x) => s + x.amountCents, 0);
  return 'Toplam: ' + formatAmount(total);
}

module.exports = { invoiceReport };
