'use strict';
// Görünür örnek: verilmeyen yazma yetkisi reddedilmeli.
const { authorize } = require('../src/plugins/authorize');
const manifest = { permissions: ['read:profile'] };

module.exports = ({ test, eq }) => {
  test('verilmeyen yetki reddedilir', () => {
    eq(authorize(manifest, 'write:profile').allowed, false);
  });
};
