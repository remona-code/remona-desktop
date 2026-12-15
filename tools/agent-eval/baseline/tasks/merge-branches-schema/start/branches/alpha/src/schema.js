'use strict';
// Kullanıcı kaydı şeması. Alpha dalı: e-posta kırpılır ve küçültülür.
function normalizeUser(raw) {
  const email = String(raw.email || '').trim().toLowerCase();
  return {
    id: Number(raw.id),
    email,
    locale: raw.locale,
    displayName: raw.displayName,
  };
}

module.exports = { normalizeUser };
