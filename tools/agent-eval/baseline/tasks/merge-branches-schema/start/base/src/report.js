'use strict';
// Kullanıcı listesi raporu.
function countActive(users) {
  return users.filter((u) => u.status === 'active').length;
}

module.exports = { countActive };
