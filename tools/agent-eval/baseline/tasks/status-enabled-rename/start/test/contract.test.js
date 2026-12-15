const { createDb } = require('../src/db');
const { listAccounts } = require('../src/api/accounts');
const DATA = [{"id":1,"name":"Ada","status":"active"},{"id":2,"name":"Ali","status":"suspended"},{"id":3,"name":"Cem","status":"active"}];

module.exports = ({ test, deepEq }) => {
  test('active durumu enabled olarak döner', () => {
    deepEq(listAccounts(createDb(DATA), {}).accounts, [
      { id: 1, name: 'Ada', status: 'enabled' },
      { id: 2, name: 'Ali', status: 'suspended' },
      { id: 3, name: 'Cem', status: 'enabled' },
    ]);
  });
};
