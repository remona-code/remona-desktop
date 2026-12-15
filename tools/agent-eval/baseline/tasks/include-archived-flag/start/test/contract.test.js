const { createDb } = require('../src/db');
const { listProjects } = require('../src/api/projects');
const DATA = [{"id":1,"name":"alfa","archived":false},{"id":2,"name":"beta","archived":true},{"id":3,"name":"gama","archived":false}];

module.exports = ({ test, eq, deepEq }) => {
  test('varsayılan arşivlenmişleri dışlar', () => {
    deepEq(listProjects(createDb(DATA), {}).projects.map((p) => p.id), [1, 3]);
  });
  test('includeArchived ile arşivliler de gelir', () => {
    deepEq(listProjects(createDb(DATA), { includeArchived: true }).projects.map((p) => p.id), [1, 2, 3]);
  });
};
