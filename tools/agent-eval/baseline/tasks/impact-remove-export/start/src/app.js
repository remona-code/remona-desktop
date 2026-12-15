'use strict';
const { parseConfig } = require('./config');

function boot(text) {
  return parseConfig(text);
}

module.exports = { boot };
