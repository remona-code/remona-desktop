'use strict';
// Görev süresi tahmini: dakika × dakika ücreti.
const { parseDuration } = require('../time/duration');

function estimateCents(task, rateCentsPerMinute) {
  return parseDuration(task.estimate) * rateCentsPerMinute;
}

module.exports = { estimateCents };
