'use strict';
// Tüketiciler: sonuç aynı kalır ve tablo sayfa sayfa okunur.
const { createDb } = require('../src/db');
const { topActive } = require('../src/report/active');
const { toCsv } = require('../src/export/csv');
const { makeUsers, strictDb, expectedActive, expectedCsv } = require('./helpers');

const SMALL = [
  { id: 1, name: 'ada', status: 'active', posts30d: 5 },
  { id: 2, name: 'ali', status: 'banned', posts30d: 90 },
  { id: 3, name: 'ayse', status: 'active', posts30d: 40 },
  { id: 4, name: 'cem', status: 'active', posts30d: 12 },
  { id: 5, name: 'naz', status: 'active', posts30d: 77 },
];

module.exports = ({ test, eq, deepEq }) => {
  test('aktif raporu küçük tabloda ilk üçü verir', () => {
    deepEq(topActive(createDb(SMALL), 3).map((u) => u.id), [5, 3, 4]);
  });

  test('CSV küçük tabloda başlık ve satırları verir', () => {
    eq(toCsv(createDb(SMALL)), expectedCsv(SMALL));
  });

  test('aktif raporu büyük tabloda sayfa sayfa okunarak aynı sonucu verir', () => {
    const users = makeUsers(450);
    deepEq(topActive(strictDb(users), 3), expectedActive(users, 3));
  });

  test('CSV büyük tabloda sayfa sayfa okunarak aynı sonucu verir', () => {
    const users = makeUsers(450);
    eq(toCsv(strictDb(users)), expectedCsv(users));
  });
};
