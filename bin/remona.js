#!/usr/bin/env node
// reMona — komut satırı girişi.
//
// Bu dosya `package.json`ın `bin` alanına bağlıdır; npm/pnpm global kurulumda
// `remona` adıyla bir sarmalayıcı üretir. Shebang `node` arar — Windows'ta
// npm bunu .cmd/.ps1 sarmalayıcılarına çevirir, macOS/Linux'ta doğrudan
// çalıştırılabilir dosya kalır.
//
// Bu katman BİLEREK boştur: tüm mantık cli/index.js'de (ve denetlenebilir
// test orada) yaşar. Buradaki tek görev, süreç çıkış kodunu olduğu gibi
// aktarmaktır — komut 1 döndürdüyse kabuk da 1 görür (betikler buna bakar).
'use strict';

const { main } = require('../cli/index');

main(process.argv.slice(2))
  .then((code) => { process.exitCode = typeof code === 'number' ? code : 0; })
  .catch((e) => {
    process.stderr.write('hata: ' + String((e && e.message) || e) + '\n');
    process.exitCode = 1;
  });
