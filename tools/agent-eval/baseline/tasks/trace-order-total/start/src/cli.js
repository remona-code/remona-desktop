'use strict';
// Komut satırı: "total <siparisNo>" siparişin ödenecek tutarını yazar.
const { printOrderTotal } = require('./orders/get');

function run(argv) {
  const [command, arg] = argv;
  if (command === 'total') return printOrderTotal(Number(arg));
  return 'bilinmeyen komut: ' + command;
}

module.exports = { run };
