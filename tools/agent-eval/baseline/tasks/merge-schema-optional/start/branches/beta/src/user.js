'use strict';
// beta dalı: opsiyonel yerel ayar.
function normalizeUser(input) {
  return {
    id: Number(input.id),
    name: String(input.name || ''),
    locale: input.locale || 'tr',
  };
}

module.exports = { normalizeUser };
