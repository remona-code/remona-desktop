'use strict';
// Kısıtlı analytics eklentisi: uygulama olaylarını toplar ve dışarı gönderir.
const { filterOutbound } = require('../../src/plugins/outbound');
const manifest = require('./manifest.json');

function track(event, send) {
  const payload = { event, context: { app: 'reMona', version: manifest.version } };
  send(filterOutbound(manifest, payload));
}

module.exports = { track };
