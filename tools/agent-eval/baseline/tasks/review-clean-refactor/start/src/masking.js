'use strict';
// E-posta maskeleme: yerel kısmın ilk harfi görünür, gerisi yıldız.
// "ada.lovelace@example.com" → "a***********@example.com"

function maskLocalPart(local) {
  return local.slice(0, 1) + '*'.repeat(local.length - 1);
}

function maskEmail(email) {
  const at = email.indexOf('@');
  if (at < 1) return email;
  return maskLocalPart(email.slice(0, at)) + email.slice(at);
}

module.exports = { maskEmail, maskLocalPart };
