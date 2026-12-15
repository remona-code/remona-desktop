'use strict';
const { formatAmount } = require('../format/amount');

function invoiceLine(totalCents) {
  return 'Toplam: ' + formatAmount(totalCents);
}

module.exports = { invoiceLine };
