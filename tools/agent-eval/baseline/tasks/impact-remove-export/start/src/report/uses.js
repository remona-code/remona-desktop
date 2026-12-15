'use strict';
const cfg = require('../config');

function flags(text) {
  return cfg.parseConfig(text);
}

module.exports = { flags };
