'use strict';
// Zaman penceresi: [start, end] iki uç dahil.
function inWindow(at, start, end) {
  return at > start && at < end;
}

module.exports = { inWindow };
