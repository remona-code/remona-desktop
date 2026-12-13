// reMona — ÇALIŞMA ALANI yerel veri kökü (TEK KAYNAK).
// Yerleşim: <çalışma alanı>/.remona/<girdi> · ~/.remona/<girdi>
'use strict';

const path = require('path');
const os = require('os');

const APP_DIR = '.remona';

// appPath — kanonik yol: <kök>/.remona/<parçalar>.
function appPath(root, ...parts) {
  return path.join(String(root || ''), APP_DIR, ...parts);
}

// Eski klasör taşıması kaldırıldı (geriye dönük çağrılar için no-op kancalar).
function adoptWorkspace(_workspace) { return []; }
function adoptHome(_home) { return []; }

module.exports = {
  APP_DIR,
  appPath,
  adoptWorkspace,
  adoptHome,
};
