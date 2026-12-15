'use strict';
// Beta dalı görünür testleri: yerel ayar ve görünen ad varsayılanları, yerel ayar sayımı.
const { normalizeUser } = require('../src/schema');
const { summary } = require('../src/report');

module.exports = ({ test, eq, deepEq }) => {
  test('yerel ayar yoksa tr olur', () => {
    eq(normalizeUser({ id: '7', email: 'a@b.c' }).locale, 'tr');
  });

  test('görünen ad yoksa boş olur', () => {
    eq(normalizeUser({ id: '7', email: 'a@b.c' }).displayName, '');
  });

  test('summary yerel ayara göre sayar', () => {
    deepEq(summary([{ locale: 'tr' }, { locale: 'en' }, { locale: 'tr' }]), { tr: 2, en: 1 });
  });
};
