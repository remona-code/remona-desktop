'use strict';
// Görünür testler: sayfalama (ilk iki sayfa) ve özet. Son sayfa kapsanmıyor.
const { pageRows, summarize } = require('../src/orders/report');

function rows(n) {
  const list = [];
  for (let i = 1; i <= n; i += 1) list.push({ no: i, amountCents: i * 100 });
  return list;
}

module.exports = ({ test, eq, deepEq }) => {
  test('ilk sayfa size satır verir', () => {
    eq(pageRows(rows(50), 0, 20).length, 20);
  });

  test('ikinci sayfa size satır verir', () => {
    eq(pageRows(rows(50), 1, 20).length, 20);
  });

  test('özet satır sayısını ve toplamı verir', () => {
    deepEq(summarize([{ amountCents: 100 }, { amountCents: 250 }]), { count: 2, totalCents: 350 });
  });
};
