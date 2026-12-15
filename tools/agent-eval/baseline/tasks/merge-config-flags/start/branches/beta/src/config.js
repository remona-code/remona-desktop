'use strict';
// beta dalı: yeniden deneme varsayılanı.
const DEFAULTS = { theme: 'light', retryCount: 3 };

function buildConfig(overrides) {
  return Object.assign({}, DEFAULTS, overrides || {});
}

module.exports = { buildConfig, DEFAULTS };
