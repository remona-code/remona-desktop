'use strict';
// Zaman planı girişi: süre çözücüyü buildSchedule'a aktarır.
const { parseDuration } = require('../time/duration');
const { buildSchedule } = require('./plan');

function planla(tasks, startAt) {
  return buildSchedule(tasks, parseDuration, startAt);
}

module.exports = { planla };
