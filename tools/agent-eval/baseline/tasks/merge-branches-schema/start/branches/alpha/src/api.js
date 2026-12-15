'use strict';
// Kullanıcı sorguları. Alpha dalı: e-posta ile arama.
function findById(users, id) {
  return users.find((u) => u.id === Number(id)) || null;
}

function findByEmail(users, email) {
  const wanted = String(email || '').trim().toLowerCase();
  return users.find((u) => u.email === wanted) || null;
}

module.exports = { findById, findByEmail };
