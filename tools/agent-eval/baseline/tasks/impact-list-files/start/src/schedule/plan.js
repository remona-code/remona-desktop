'use strict';
// buildSchedule — görevleri art arda dizer. Süre çözücü dışarıdan verilir
// (parse parametresi); bu dosya time/duration modülünü doğrudan tanımaz.
function buildSchedule(tasks, parse, startAt) {
  let at = startAt;
  return tasks.map((task) => {
    const row = { title: task.title, at };
    at += parse(task.estimate) * 60000;
    return row;
  });
}

module.exports = { buildSchedule };
