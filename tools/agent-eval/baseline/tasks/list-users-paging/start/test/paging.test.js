'use strict';
// Sayfalama sözleşmesi: limit, pageToken ve nextPageToken.
const { createDb } = require('../src/db');
const { listUsers } = require('../src/api/users');
const { makeUsers, strictDb } = require('./helpers');

module.exports = ({ test, eq, deepEq }) => {
  test('limit ilk sayfayı verir ve nextPageToken son kullanıcının id sidir', () => {
    const res = listUsers(createDb(makeUsers(7)), { limit: 2 });
    deepEq(res.users.map((u) => u.id), [1, 2]);
    eq(res.nextPageToken, 2);
  });

  test('pageToken ile sonraki sayfalar okunur; son sayfada nextPageToken null', () => {
    const db = createDb(makeUsers(7));
    const p2 = listUsers(db, { limit: 2, pageToken: 2 });
    deepEq(p2.users.map((u) => u.id), [3, 4]);
    eq(p2.nextPageToken, 4);
    const p4 = listUsers(db, { limit: 2, pageToken: 4 });
    deepEq(p4.users.map((u) => u.id), [5, 6]);
    eq(p4.nextPageToken, 6);
    const p6 = listUsers(db, { limit: 2, pageToken: 6 });
    deepEq(p6.users.map((u) => u.id), [7]);
    eq(p6.nextPageToken, null);
  });

  test('süzgeç sayfalama ile birlikte çalışır', () => {
    const db = createDb(makeUsers(12));
    const p1 = listUsers(db, { status: 'active', limit: 4 });
    deepEq(p1.users.map((u) => u.id), [1, 2, 3, 4]);
    const p2 = listUsers(db, { status: 'active', limit: 4, pageToken: 4 });
    deepEq(p2.users.map((u) => u.id), [6, 7, 8, 9]);
    const p3 = listUsers(db, { status: 'active', limit: 4, pageToken: 9 });
    deepEq(p3.users.map((u) => u.id), [11, 12]);
    eq(p3.nextPageToken, null);
  });

  test('sayfalı çağrı tabloyu parça parça okur', () => {
    const res = listUsers(strictDb(makeUsers(450)), { limit: 3 });
    deepEq(res.users.map((u) => u.id), [1, 2, 3]);
    eq(res.nextPageToken, 3);
  });
};
