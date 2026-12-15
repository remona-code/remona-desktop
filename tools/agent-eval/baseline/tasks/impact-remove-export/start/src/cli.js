'use strict';
const { parseConfig } = require('./config/parse');

function main(text) {
  return parseConfig(text);
}

module.exports = { main };
