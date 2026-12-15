'use strict';
// Kullanıcı sorguları.
function findById(users, id) {
  return users.find((u) => u.id === Number(id)) || null;
}

module.exports = { findById };
