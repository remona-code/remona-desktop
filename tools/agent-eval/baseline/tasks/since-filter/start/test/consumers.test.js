const { createDb } = require('../src/db');
const { activityReport } = require('../src/report/activity');
const { eventsCsv } = require('../src/export/events');
const DATA = [{"id":1,"at":10,"kind":"open"},{"id":2,"at":50,"kind":"close"},{"id":3,"at":100,"kind":"open"},{"id":4,"at":150,"kind":"close"}];

module.exports = ({ test, eq, deepEq }) => {
  test('aktivite raporu yalnız son olayları sayar', () => {
    deepEq(activityReport(createDb(DATA)), { open: 1, close: 1 });
  });
  test('CSV yalnız son olayları yazar', () => {
    eq(eventsCsv(createDb(DATA)), 'id;at;kind\n3;100;open\n4;150;close');
  });
};
