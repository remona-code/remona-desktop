const { createDb } = require('../src/db');
const { activeReport } = require('../src/report/active');
const { usersCsv } = require('../src/export/users');
const DATA = [{"id":1,"name":"Ada","status":"active"},{"id":2,"name":"Ali","status":"banned"},{"id":3,"name":"Cem","status":"active"}];

module.exports = ({ test, eq, deepEq }) => {
  test('aktif raporu görünen adı kullanır', () => {
    deepEq(activeReport(createDb(DATA)), [{ id: 1, displayName: 'Ada' }, { id: 3, displayName: 'Cem' }]);
  });
  test('CSV görünen ad sütununu yazar', () => {
    eq(usersCsv(createDb(DATA)), 'id;displayName;status\n1;Ada;active\n2;Ali;banned\n3;Cem;active');
  });
};
