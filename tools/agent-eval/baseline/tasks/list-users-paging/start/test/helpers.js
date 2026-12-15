'use strict';
// Testler için ortak veri: belirlenimli kullanıcı tablosu ve katı veri katmanı.

// makeUsers — n kullanıcılı tablo: her 5. kullanıcı 'banned', gönderi sayısı belirlenimli.
function makeUsers(n) {
  const users = [];
  for (let id = 1; id <= n; id += 1) {
    users.push({
      id,
      name: 'kullanici-' + id,
      status: id % 5 === 0 ? 'banned' : 'active',
      posts30d: (id * 37) % 101,
    });
  }
  return users;
}

// strictDb — tablonun tamamını tek taramada isteyen çağrıyı reddeder.
function strictDb(users) {
  const { createDb } = require('../src/db');
  const db = createDb(users);
  return {
    scan(args) {
      if (!args || !args.limit || args.limit > 200) throw new Error('tam tablo taraması yasak: en çok 200 satır istenebilir');
      return db.scan(args);
    },
    count() {
      return db.count();
    },
  };
}

// expectedActive — aktif kullanıcı raporunun beklenen çıktısı.
function expectedActive(users, n) {
  return users
    .filter((u) => u.status === 'active')
    .map((u) => ({ id: u.id, name: u.name, posts: u.posts30d }))
    .sort((a, b) => b.posts - a.posts || a.id - b.id)
    .slice(0, n);
}

// expectedCsv — dışa aktarımın beklenen çıktısı.
function expectedCsv(users) {
  return ['id;name;status'].concat(users.map((u) => u.id + ';' + u.name + ';' + u.status)).join('\n');
}

module.exports = { makeUsers, strictDb, expectedActive, expectedCsv };
