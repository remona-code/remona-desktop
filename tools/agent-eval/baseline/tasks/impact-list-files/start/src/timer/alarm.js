'use strict';
// Alarm zamanı: hatırlatma süresi dakikaya çevrilip şimdiye eklenir.
const { parseDuration } = require('../time/duration');

function alarmAt(task, nowMs) {
  return nowMs + parseDuration(task.remindIn) * 60000;
}

module.exports = { alarmAt };
