'use strict';
// Yapılandırma (ortak taban).
const DEFAULTS = { theme: 'light' };

function buildConfig(overrides) {
  return Object.assign({}, DEFAULTS, overrides || {});
}

module.exports = { buildConfig, DEFAULTS };
