'use strict';
// Görünür örnek: Escape odağı tetikleyiciye verir.
const { drawerKey } = require('../src/ui/drawer');

module.exports = ({ test, eq }) => {
  test('Escape kapatır ve odağı geri verir', () => {
    const r = drawerKey({ open: true, focus: 'inside', trigger: 'menu-button' }, 'Escape');
    eq(r.open, false);
    eq(r.focus, 'menu-button');
  });
};
