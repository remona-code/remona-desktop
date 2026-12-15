'use strict';
// Alpha dalı görünür testleri: e-posta normalleştirme ve e-posta ile arama.
const { normalizeUser } = require('../src/schema');
const { findByEmail } = require('../src/api');

module.exports = ({ test, eq }) => {
  test('e-posta kırpılır ve küçültülür', () => {
    const user = normalizeUser({ id: '7', email: '  Ada@Example.COM ', locale: 'tr', displayName: 'Ada' });
    eq(user.email, 'ada@example.com');
    eq(user.id, 7);
  });

  test('findByEmail büyük/küçük harf duyarsız bulur', () => {
    const users = [{ id: 1, email: 'ada@example.com' }];
    eq(findByEmail(users, ' ADA@Example.com ').id, 1);
    eq(findByEmail(users, 'yok@example.com'), null);
  });
};
