'use strict';
// Görünür örnek: ad hatası ariaInvalid ve errorId taşımalı.
const { validateForm } = require('../src/ui/form');

module.exports = ({ test, eq }) => {
  test('ad hatası erişilebilirlik alanlarını taşır', () => {
    const r = validateForm({ name: '  ', age: 20 });
    eq(r.valid, false);
    eq(r.errors.name.ariaInvalid, true);
    eq(r.errors.name.errorId, 'name-error');
  });
};
