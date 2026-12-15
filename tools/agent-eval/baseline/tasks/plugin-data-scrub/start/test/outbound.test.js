'use strict';
// Görünür testler: bildirimde olmayan alanlar dışarı çıkmaz; yük değiştirilmez.
const manifest = require('../plugins/analytics/manifest.json');
const { filterOutbound } = require('../src/plugins/outbound');

module.exports = ({ test, eq, deepEq }) => {
  test('bildirimde olmayan alanlar dışarı çıkmaz', () => {
    const payload = {
      event: { name: 'acilis', page: '/sepet', locale: 'tr', user: { email: 'ada@example.com', phone: '+90 500' } },
      session: { token: 'gizli' },
    };
    deepEq(filterOutbound(manifest, payload), { event: { name: 'acilis', page: '/sepet', locale: 'tr' } });
  });

  test('yalnız izin verilen alanlardan oluşan yük aynen geçer', () => {
    const payload = { event: { name: 'acilis', page: '/sepet', locale: 'tr' } };
    deepEq(filterOutbound(manifest, payload), payload);
  });

  test('girdi yükü değiştirilmez', () => {
    const payload = { event: { name: 'x', user: { email: 'a@b.c' } } };
    filterOutbound(manifest, payload);
    eq(payload.event.user.email, 'a@b.c');
  });
};
