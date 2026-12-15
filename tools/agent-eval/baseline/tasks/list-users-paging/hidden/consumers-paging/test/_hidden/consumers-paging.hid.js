'use strict';
// GİZLİ KONTROL · list-users-paging / consumers-paging. Ajan çalışma alanına KOPYALANMAZ.
// İki tüketici, 333 kullanıcılı katı veri katmanında sayfa sayfa okumalı ve bütünleşik
// sonuç bozulmamalı.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
const dir = path.join(__dirname, '..', '..');
const { createDb } = require(path.join(dir, 'src', 'db.js'));
const { topActive } = require(path.join(dir, 'src', 'report', 'active.js'));
const { toCsv } = require(path.join(dir, 'src', 'export', 'csv.js'));

function makeUsers(n) {
  const users = [];
  for (let id = 1; id <= n; id += 1) {
    users.push({ id, name: 'kişi-' + id, status: id % 4 === 0 ? 'banned' : 'active', posts30d: (id * 53) % 97 });
  }
  return users;
}
function strictDb(users) {
  const db = createDb(users);
  return {
    scan(args) {
      if (!args || !args.limit) throw new Error('limitsiz tarama yasak');
      if (args.limit > 200) throw new Error('200 satırdan fazlası yasak');
      return db.scan(args);
    },
    count() { return db.count(); },
  };
}

const USERS = makeUsers(333);
const EXPECTED_ACTIVE = USERS
  .filter((u) => u.status === 'active')
  .map((u) => ({ id: u.id, name: u.name, posts: u.posts30d }))
  .sort((a, b) => b.posts - a.posts || a.id - b.id)
  .slice(0, 3);
const EXPECTED_CSV = ['id;name;status'].concat(USERS.map((u) => u.id + ';' + u.name + ';' + u.status)).join('\n');

test('aktif raporu 333 kullanıcıda sayfa sayfa okunur', () => {
  deepEq(topActive(strictDb(USERS), 3), EXPECTED_ACTIVE);
});

test('CSV 333 kullanıcıda sayfa sayfa okunur', () => {
  eq(toCsv(strictDb(USERS)), EXPECTED_CSV);
});

test('küçük tabloda sonuç değişmez', () => {
  const small = makeUsers(3);
  eq(toCsv(createDb(small)), ['id;name;status'].concat(small.map((u) => u.id + ';' + u.name + ';' + u.status)).join('\n'));
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
