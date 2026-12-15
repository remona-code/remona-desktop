'use strict';
// Kullanıcı dışa aktarımı: her satır "id;name;status", id sırasıyla.
const { listUsers } = require('../api/users');

const PAGE_SIZE = 100;

function toCsv(db) {
  const res = listUsers(db, {});
  const lines = ['id;name;status'];
  for (const u of res.users) lines.push(u.id + ';' + u.name + ';' + u.status);
  return lines.join('\n');
}

module.exports = { toCsv, PAGE_SIZE };
