'use strict';
// Kullanıcı kaydı şeması.
function normalizeUser(raw) {
  return {
    id: Number(raw.id),
    email: raw.email,
    locale: raw.locale,
    displayName: raw.displayName,
  };
}

module.exports = { normalizeUser };
