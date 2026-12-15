'use strict';
const { withDefaults } = require('./config/defaults');

function buildConfig(env) {
  return withDefaults({ retries: Number(env.RETRIES) || 2 });
}

module.exports = { buildConfig };
