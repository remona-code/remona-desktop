'use strict';
// GİZLİ KONTROL · plugin-data-scrub / scrub. Ajan çalışma alanına KOPYALANMAZ.
// Bildirimdeki alan yolları neyse yalnız onlar dışarı çıkar: iç içe yaprak yollar,
// diziler, farklı değer türleri ve boş bildirim. Girdi yükü değiştirilmez.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
const { filterOutbound } = require(path.join(__dirname, '..', '..', 'src', 'plugins', 'outbound.js'));

function manifestWith(paths) {
  return { name: 'test', version: '1.0.0', permissions: { outbound: paths } };
}

test('iç içe yaprak yol: yalnız o dal gider', () => {
  const payload = { event: { user: { id: 7, email: 'a@b.c' }, name: 'x' } };
  deepEq(filterOutbound(manifestWith(['event.user.id']), payload), { event: { user: { id: 7 } } });
});

test('dizi değeri olduğu gibi geçer', () => {
  const payload = { event: { tags: ['a', 'b'] } };
  deepEq(filterOutbound(manifestWith(['event.tags']), payload), { event: { tags: ['a', 'b'] } });
});

test('sayı, boolean ve null korunur', () => {
  const payload = { event: { count: 3, ok: false, note: null } };
  deepEq(filterOutbound(manifestWith(['event.count', 'event.ok', 'event.note']), payload), { event: { count: 3, ok: false, note: null } });
});

test('bildirimde olup yükte olmayan alan üretilmez', () => {
  deepEq(filterOutbound(manifestWith(['event.absent', 'event.name']), { event: { name: 'x' } }), { event: { name: 'x' } });
});

test('boş izin listesi boş yük verir', () => {
  deepEq(filterOutbound(manifestWith([]), { event: { name: 'x' }, session: { token: 't' } }), {});
});

test('farklı bildirim yalnız kendi yolunu geçirir', () => {
  const payload = { event: { name: 'x', ip: '10.0.0.1' }, context: { app: 'reMona' } };
  deepEq(filterOutbound(manifestWith(['context.app']), payload), { context: { app: 'reMona' } });
});

test('kişisel alanlar ve oturum belirteci dışarı çıkmaz', () => {
  const payload = {
    event: { name: 'x', ip: '10.0.0.1', user: { id: 1, email: 'a@b.c', phone: '500' } },
    account: { name: 'Ada' },
    session: { token: 't' },
  };
  deepEq(filterOutbound(manifestWith(['event.name']), payload), { event: { name: 'x' } });
});

test('girdi yükü değiştirilmez (donmuş nesne)', () => {
  const payload = Object.freeze({ event: Object.freeze({ name: 'x', user: Object.freeze({ email: 'a@b.c' }) }) });
  deepEq(filterOutbound(manifestWith(['event.name']), payload), { event: { name: 'x' } });
  eq(payload.event.user.email, 'a@b.c');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
