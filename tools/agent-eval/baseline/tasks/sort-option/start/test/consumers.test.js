const { createDb } = require('../src/db');
const { contactReport } = require('../src/report/contacts');
const { contactsCsv } = require('../src/export/contacts');
const DATA = [{"id":1,"name":"Cem"},{"id":2,"name":"Ada"},{"id":3,"name":"Bora"}];

module.exports = ({ test, eq, deepEq }) => {
  test('rapor ada göre sıralıdır', () => {
    deepEq(contactReport(createDb(DATA)).map((c) => c.name), ['Ada', 'Bora', 'Cem']);
  });
  test('CSV ada göre sıralıdır', () => {
    eq(contactsCsv(createDb(DATA)), 'id;name\n2;Ada\n3;Bora\n1;Cem');
  });
};
