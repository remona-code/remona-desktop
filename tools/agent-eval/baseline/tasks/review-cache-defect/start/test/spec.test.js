'use strict';
// Görünür testler geçer: aynı para biriminde önbellek çalışır.
const { getPrice, __clear } = require('../src/prices');

module.exports = ({ test, eq }) => {
  test('aynı para birimi önbellekten gelir', () => {
    __clear();
    let calls = 0;
    const fetchPrice = (id, currency) => { calls += 1; return currency === 'USD' ? 100 : 900; };
    eq(getPrice('p1', 'USD', fetchPrice), 100);
    eq(getPrice('p1', 'USD', fetchPrice), 100);
    eq(calls, 1);
  });
};
