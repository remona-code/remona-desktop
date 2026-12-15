const { createDb } = require('../src/db');
const { listUsers } = require('../src/api/users');
const DATA = [{"id":1,"name":"Ada","status":"active"},{"id":2,"name":"Ali","status":"banned"},{"id":3,"name":"Cem","status":"active"}];

module.exports = ({ test, eq, deepEq }) => {
  test('kullanıcı görünen adı displayName alanında döner', () => {
    const res = listUsers(createDb(DATA), {});
    deepEq(res.users, [
      { id: 1, displayName: 'Ada', status: 'active' },
      { id: 2, displayName: 'Ali', status: 'banned' },
      { id: 3, displayName: 'Cem', status: 'active' },
    ]);
    eq(Object.prototype.hasOwnProperty.call(res.users[0], 'name'), false);
  });
  test('durum süzgeci korunur', () => {
    const res = listUsers(createDb(DATA), { status: 'active' });
    deepEq(res.users.map((u) => u.id), [1, 3]);
  });
};
