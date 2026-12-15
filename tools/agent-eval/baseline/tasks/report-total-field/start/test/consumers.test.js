const { createDb } = require('../src/db');
const { orderSummary } = require('../src/report/summary');
const { ordersCsv } = require('../src/export/orders');
const DATA = [{"id":1,"amountCents":1000,"status":"paid"},{"id":2,"amountCents":2500,"status":"open"},{"id":3,"amountCents":500,"status":"paid"},{"id":4,"amountCents":700,"status":"open"},{"id":5,"amountCents":300,"status":"paid"}];

module.exports = ({ test, eq, deepEq }) => {
  test('özet toplam sayıyı ve tutarı verir', () => {
    deepEq(orderSummary(createDb(DATA)), { count: 5, amountCents: 5000 });
  });
  test('CSV bütün siparişleri yazar', () => {
    eq(ordersCsv(createDb(DATA)).split('\n').length, 6);
    eq(ordersCsv(createDb(DATA)).split('\n')[5], '5;300;paid');
  });
};
