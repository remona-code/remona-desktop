'use strict';
// Form doğrulama: hata nesnesi mesaj, ariaInvalid ve errorId taşır.
function validateForm(values) {
  const errors = {};
  if (!String(values.name || '').trim()) errors.name = { message: 'ad gerekli' };
  if (!(Number(values.age) >= 18)) errors.age = { message: 'yaş 18 ya da büyük olmalı' };
  return { valid: Object.keys(errors).length === 0, errors };
}

module.exports = { validateForm };
