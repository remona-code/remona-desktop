'use strict';
// Sözleşme: limitsiz çağrı geriye uyumludur (eski çağıranlar aynı listeyi alır).
const { createDb } = require('../src/db');
const { listUsers } = require('../src/api/users');
const { makeUsers } = require('./helpers');

module.exports = ({ test, eq, deepEq }) => {
  test('limitsiz çağrı tüm kullanıcıları id sırasıyla verir', () => {
    const res = listUsers(createDb(makeUsers(7)), {});
    deepEq(res.users.map((u) => u.id), [1, 2, 3, 4, 5, 6, 7]);
    eq(res.total, 7);
  });

  test('status süzgeci uygulanır', () => {
    const res = listUsers(createDb(makeUsers(7)), { status: 'banned' });
    deepEq(res.users.map((u) => u.id), [5]);
    eq(res.total, 1);
  });

  test('limitsiz çağrıda nextPageToken null olur', () => {
    eq(listUsers(createDb(makeUsers(7)), {}).nextPageToken, null);
  });
};
