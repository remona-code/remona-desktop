'use strict';
// Kullanıcı kaydı şeması. Beta dalı: eksik yerel ayar ve görünen ad varsayılanı.
function normalizeUser(raw) {
  return {
    id: Number(raw.id),
    email: raw.email,
    locale: raw.locale || 'tr',
    displayName: raw.displayName || '',
  };
}

module.exports = { normalizeUser };
