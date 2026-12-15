const { createDb } = require('../src/db');
const { taskReport } = require('../src/report/tasks');
const { tasksCsv } = require('../src/export/tasks');
const DATA = [{"id":1,"title":"tasarla","done":false},{"id":2,"title":"yaz","done":true},{"id":3,"title":"test","done":false}];

module.exports = ({ test, eq, deepEq }) => {
  test('görev raporu toplamı ve açık sayısını verir', () => {
    deepEq(taskReport(createDb(DATA)), { total: 3, open: 2 });
  });
  test('CSV bütün görevleri yazar', () => {
    eq(tasksCsv(createDb(DATA)), 'id;title;done\n1;tasarla;false\n2;yaz;true\n3;test;false');
  });
};
