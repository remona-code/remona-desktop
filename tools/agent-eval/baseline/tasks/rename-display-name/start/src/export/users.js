'use strict';
// Kullanıcı CSV: id;name;status.
const { listUsers } = require('../api/users');

function usersCsv(db) {
  return ['id;name;status'].concat(listUsers(db, {}).users.map((u) => u.id + ';' + u.name + ';' + u.status)).join('\n');
}

module.exports = { usersCsv };
