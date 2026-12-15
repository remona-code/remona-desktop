'use strict';
// Görev raporu.
const { listTasks } = require('../api/tasks');

function taskReport(db) {
  const tasks = listTasks(db, {});
  return { total: tasks.length, open: tasks.filter((t) => !t.done).length };
}

module.exports = { taskReport };
