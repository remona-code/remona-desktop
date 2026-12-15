const { createDb } = require('../src/db');
const { listOrders } = require('../src/api/orders');
const DATA = [{"id":1,"amountCents":1000,"status":"paid"},{"id":2,"amountCents":2500,"status":"open"},{"id":3,"amountCents":500,"status":"paid"},{"id":4,"amountCents":700,"status":"open"},{"id":5,"amountCents":300,"status":"paid"}];

module.exports = ({ test, eq, deepEq, throws }) => {
  test('sayfa ve toplam birlikte döner', () => {
    const res = listOrders(createDb(DATA), { limit: 2 });
    deepEq(res.orders.map((o) => o.id), [1, 2]);
    eq(res.totalCount, 5);
    eq(res.nextPageToken, 2);
  });
  test('süzgeçli toplam bütün eşleşmeleri sayar', () => {
    const res = listOrders(createDb(DATA), { status: 'paid', limit: 2 });
    deepEq(res.orders.map((o) => o.id), [1, 3]);
    eq(res.totalCount, 3);
  });
  test('limit zorunlu', () => {
    throws(() => listOrders(createDb(DATA), {}));
  });
};
