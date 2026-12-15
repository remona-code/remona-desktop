'use strict';
// Aktif kullanıcı raporu.
const { listUsers } = require('../api/users');

function activeReport(db) {
  return listUsers(db, { status: 'active' }).users.map((u) => ({ id: u.id, name: u.name }));
}

module.exports = { activeReport };
