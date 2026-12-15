const { createDb } = require('../src/db');
const { listProducts } = require('../src/api/products');

const DATA = [
  { id: 1, name: 'kalem', stock: 10 },
  { id: 2, name: 'defter', stock: 3 },
  { id: 3, name: 'silgi', stock: 8 },
  { id: 4, name: 'cetvel', stock: 1 },
  { id: 5, name: 'kalemtiras', stock: 6 },
];

module.exports = ({ test, eq, deepEq, throws }) => {
  test('limit ilk sayfayı verir', () => {
    const res = listProducts(createDb(DATA), { limit: 2 });
    deepEq(res.products.map((p) => p.id), [1, 2]);
    eq(res.nextPageToken, 2);
  });
  test('pageToken sonraki sayfaya geçer', () => {
    const res = listProducts(createDb(DATA), { limit: 2, pageToken: 2 });
    deepEq(res.products.map((p) => p.id), [3, 4]);
    eq(res.nextPageToken, 4);
  });
  test('limit zorunlu ve sınırlı', () => {
    throws(() => listProducts(createDb(DATA), {}));
    throws(() => listProducts(createDb(DATA), { limit: 0 }));
  });
};
