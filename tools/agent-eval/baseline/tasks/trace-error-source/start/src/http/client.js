'use strict';
// HTTP istemcisi. Boş URL istemci tarafında reddedilir.
function request(url) {
  if (!url) {
    throw new Error('URL gerekli');
  }
  return { url };
}

module.exports = { request };
