'use strict';
// Görev CSV.
const { listTasks } = require('../api/tasks');

function tasksCsv(db) {
  return ['id;title;done'].concat(listTasks(db, {}).map((t) => t.id + ';' + t.title + ';' + t.done)).join('\n');
}

module.exports = { tasksCsv };
