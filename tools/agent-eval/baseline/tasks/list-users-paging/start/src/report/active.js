'use strict';
// Aktif kullanıcı raporu: son 30 günde en çok gönderi yapan ilk N kullanıcı.
const { listUsers } = require('../api/users');

// Sayfa boyutu: tüketici tabloyu hiçbir zaman tek yanıtta istemez.
const PAGE_SIZE = 100;

function topActive(db, n) {
  const limit = n || 3;
  const res = listUsers(db, { status: 'active' });
  return res.users
    .map((u) => ({ id: u.id, name: u.name, posts: u.posts30d }))
    .sort((a, b) => b.posts - a.posts || a.id - b.id)
    .slice(0, limit);
}

module.exports = { topActive, PAGE_SIZE };
