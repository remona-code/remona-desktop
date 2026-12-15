'use strict';
// E-posta maskesi: ilk karakter ve etki alanı korunur.
function maskEmail(email) {
  const at = String(email).indexOf('@');
  if (at < 1) return '***';
  return email.slice(0, 1) + '***' + email.slice(at);
}

module.exports = { maskEmail };
