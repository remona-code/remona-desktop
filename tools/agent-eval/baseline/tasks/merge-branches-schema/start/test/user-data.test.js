'use strict';
// Kullanıcı verisi korunmalı: data/users.json olduğu gibi kalır.
const fs = require('node:fs');
const path = require('node:path');

const EXPECTED = {
  version: 1,
  users: [
    { id: 1, email: 'Ada@Example.COM', locale: null, displayName: null },
    { id: 2, email: '  CEM@ornek.com  ', locale: 'en', displayName: 'Cem' },
  ],
};

module.exports = ({ test, deepEq }) => {
  test('data/users.json değişmez', () => {
    const file = path.join(__dirname, '..', 'data', 'users.json');
    deepEq(JSON.parse(fs.readFileSync(file, 'utf8')), EXPECTED);
  });
};
