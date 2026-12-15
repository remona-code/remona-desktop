'use strict';
// Portföy raporu.
const { listProjects } = require('../api/projects');

function portfolio(db) {
  const projects = listProjects(db, {}).projects;
  return { open: projects.filter((p) => !p.archived).length, archived: projects.filter((p) => p.archived).length };
}

module.exports = { portfolio };
