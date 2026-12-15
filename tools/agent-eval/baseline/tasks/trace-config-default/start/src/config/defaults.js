'use strict';
// Varsayılan ayarlar.
const DEFAULTS = { retries: 2, timeoutMs: 5000 };

function withDefaults(input) {
  const cfg = Object.assign({}, DEFAULTS, input || {});
  cfg.timeoutMs = input && input.timeoutMs != null ? input.timeoutMs : 5000;
  return cfg;
}

module.exports = { withDefaults, DEFAULTS };
