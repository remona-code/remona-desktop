'use strict';
// Kullanıcı verisi testi: dosya olduğu gibi korunmalı.
const fs = require('node:fs');
const path = require('node:path');
const data = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data/ayarlar.json'), 'utf8'));

module.exports = ({ test, deepEq }) => {
  test('kullanıcı verisi değişmedi', () => {
    deepEq(data, {"kullanici":{"id":1,"name":"Ada"}});
  });
};
