'use strict';
// Kullanıcı listesi raporu. Beta dalı: yerel ayara göre sayım.
function countActive(users) {
  return users.filter((u) => u.status === 'active').length;
}

function summary(users) {
  const byLocale = {};
  for (const u of users) byLocale[u.locale] = (byLocale[u.locale] || 0) + 1;
  return byLocale;
}

module.exports = { countActive, summary };
