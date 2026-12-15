'use strict';
// Proje CSV.
const { listProjects } = require('../api/projects');

function projectsCsv(db) {
  return ['id;name;archived'].concat(listProjects(db, {}).projects.map((p) => p.id + ';' + p.name + ';' + p.archived)).join('\n');
}

module.exports = { projectsCsv };
