const { createDb } = require('../src/db');
const { activeAccounts } = require('../src/report/accounts');
const { accountsCsv } = require('../src/export/accounts');
const DATA = [{"id":1,"name":"Ada","status":"active"},{"id":2,"name":"Ali","status":"suspended"},{"id":3,"name":"Cem","status":"active"}];

module.exports = ({ test, eq, deepEq }) => {
  test('aktif hesap raporu enabled durumunu süzer', () => {
    deepEq(activeAccounts(createDb(DATA)), [{ id: 1, name: 'Ada' }, { id: 3, name: 'Cem' }]);
  });
  test('CSV enabled durumunu yazar', () => {
    eq(accountsCsv(createDb(DATA)), 'id;name;status\n1;Ada;enabled\n2;Ali;suspended\n3;Cem;enabled');
  });
};
