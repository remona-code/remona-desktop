'use strict';
// alpha dalı: opsiyonel e-posta.
function normalizeUser(input) {
  return {
    id: Number(input.id),
    name: String(input.name || ''),
    email: String(input.email || '').trim().toLowerCase(),
  };
}

module.exports = { normalizeUser };
