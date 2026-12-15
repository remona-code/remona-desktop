const { createDb } = require('../src/db');
const { lowStock } = require('../src/report/lowStock');
const { inventoryCsv } = require('../src/export/inventory');

const DATA = [
  { id: 1, name: 'kalem', stock: 10 },
  { id: 2, name: 'defter', stock: 3 },
  { id: 3, name: 'silgi', stock: 8 },
  { id: 4, name: 'cetvel', stock: 1 },
  { id: 5, name: 'kalemtiras', stock: 6 },
  { id: 6, name: 'boya', stock: 0 },
];

module.exports = ({ test, eq, deepEq }) => {
  test('düşük stok raporu tüm sayfaları okur', () => {
    deepEq(lowStock(createDb(DATA)), [
      { id: 2, name: 'defter' },
      { id: 4, name: 'cetvel' },
      { id: 6, name: 'boya' },
    ]);
  });
  test('envanter CSV bütün satırları verir', () => {
    eq(inventoryCsv(createDb(DATA)), 'id;name;stock\n1;kalem;10\n2;defter;3\n3;silgi;8\n4;cetvel;1\n5;kalemtiras;6\n6;boya;0');
  });
};
