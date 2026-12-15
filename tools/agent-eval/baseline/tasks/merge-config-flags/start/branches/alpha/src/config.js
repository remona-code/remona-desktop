'use strict';
// alpha dalı: arama bayrağı varsayılanı.
const DEFAULTS = { theme: 'light', featureSearch: true };

function buildConfig(overrides) {
  return Object.assign({}, DEFAULTS, overrides || {});
}

module.exports = { buildConfig, DEFAULTS };
