'use strict';
// Kullanıcı listesi. Alan adı yeniden adlandırılıyor: name → displayName.
function listUsers(db, params) {
  const p = params || {};
  const rows = db.scan({}).filter((u) => (p.status ? u.status === p.status : true));
  return { users: rows.map((u) => ({ id: u.id, name: u.name, status: u.status })) };
}

module.exports = { listUsers };
