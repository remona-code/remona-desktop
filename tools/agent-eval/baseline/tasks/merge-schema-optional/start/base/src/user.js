'use strict';
// Kullanıcı normalizasyonu (ortak taban).
function normalizeUser(input) {
  return { id: Number(input.id), name: String(input.name || '') };
}

module.exports = { normalizeUser };
