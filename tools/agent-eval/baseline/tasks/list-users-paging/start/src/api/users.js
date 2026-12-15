'use strict';
// Kullanıcı listeleme uç noktası.
// params: { status?, pageToken?, limit? }
// Yanıt: { users, nextPageToken } — limitsiz çağrıda ayrıca total.
const MAX_PAGE = 200;

function listUsers(db, params) {
  const p = params || {};
  // Not: büyük tabloda tek seferde yükleme bildirildi; sayfalama henüz yok.
  const all = db.scan({});
  const users = p.status ? all.filter((u) => u.status === p.status) : all;
  return { users, total: users.length };
}

module.exports = { listUsers, MAX_PAGE };
