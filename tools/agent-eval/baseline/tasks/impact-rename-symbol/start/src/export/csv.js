'use strict';
const { formatAmount } = require('../format/amount');

function csvAmounts(rows) {
  return rows.map((r) => r.cents).map(formatAmount).join(';');
}

module.exports = { csvAmounts };
