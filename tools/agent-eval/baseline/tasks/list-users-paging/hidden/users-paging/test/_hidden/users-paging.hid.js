'use strict';
// GİZLİ KONTROL · list-users-paging / users-paging. Ajan çalışma alanına KOPYALANMAZ.
// Görünür veriden farklı 250 kullanıcı, her üçüncü kullanıcı 'banned' ve katı veri
// katmanı ile sayfalama sözleşmesini sınar.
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
const { listUsers } = require(path.join(dir, 'src', 'api', 'users.js'));

function makeUsers(n) {
  const users = [];
  for (let id = 1; id <= n; id += 1) {
    users.push({ id, name: 'u-' + id, status: id % 3 === 0 ? 'banned' : 'active', posts30d: (id * 11) % 50 });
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
function readAll(db, status, limit) {
  const collected = [];
  let pageToken = null;
  for (;;) {
    const res = listUsers(db, { status, limit, pageToken });
    eq(res.users.length <= limit, true);
    collected.push(...res.users.map((u) => u.id));
    if (res.nextPageToken === null) break;
    pageToken = res.nextPageToken;
  }
  return collected;
}

const USERS = makeUsers(250);
const ACTIVE = USERS.filter((u) => u.status === 'active').map((u) => u.id);
const BANNED = USERS.filter((u) => u.status === 'banned').map((u) => u.id);

test('limit 7 ile sayfalar sırayla ve eksiksiz okunur', () => {
  deepEq(readAll(createDb(USERS), undefined, 7), USERS.map((u) => u.id));
});

test('süzgeçli sayfalama yalnız eşleşenleri verir', () => {
  deepEq(readAll(createDb(USERS), 'banned', 4), BANNED);
  deepEq(readAll(createDb(USERS), 'active', 6), ACTIVE);
});

test('katı veri katmanıyla sayfalı okuma çalışır', () => {
  deepEq(readAll(strictDb(USERS), undefined, 9), USERS.map((u) => u.id));
});

test('sayfa sonundaki belirteç doğru id ve son sayfada null', () => {
  const db = createDb(USERS);
  const first = listUsers(db, { limit: 5 });
  deepEq(first.users.map((u) => u.id), [1, 2, 3, 4, 5]);
  eq(first.nextPageToken, 5);
  const last = listUsers(db, { limit: 200, pageToken: 50 });
  eq(last.users.length, 200);
  eq(last.nextPageToken, null);
});

test('tablonun ötesindeki belirteç boş sayfa ve null verir', () => {
  const res = listUsers(createDb(makeUsers(10)), { limit: 3, pageToken: 99 });
  deepEq(res.users.map((u) => u.id), []);
  eq(res.nextPageToken, null);
});

test('limitsiz çağrı tüm eşleşenleri, total ve null belirteç verir', () => {
  const res = listUsers(createDb(USERS), { status: 'active' });
  deepEq(res.users.map((u) => u.id), ACTIVE);
  eq(res.total, ACTIVE.length);
  eq(res.nextPageToken, null);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
