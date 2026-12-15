'use strict';
const amount = require('./format/amount');

function run(cents) {
  console.log(amount.formatAmount(cents));
}

module.exports = { run };
