'use strict';
// GİZLİ KONTROL · review-clean-refactor / mask-equivalence. Ajan çalışma alanına KOPYALANMAZ.
// Görev verisinin kendi denetimi: incelenen değişiklik davranışı DEĞİŞTİRMEMELİ.
// Değişiklikten önceki uygulama burada bağımsız bir kopya olarak durur; yeni kod
// her girdide onunla aynı sonucu vermek zorundadır. Bu kontrol geçmezse örnek
// "temiz değişiklik" değildir ve görev verisi bozulmuştur.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const dir = path.join(__dirname, '..', '..');
const { maskEmail } = require(path.join(dir, 'src', 'masking.js'));

// Değişiklikten önceki uygulama (görev verisinin kopyası).
function beforeMaskEmail(email) {
  const at = email.indexOf('@');
  if (at < 1) return email;
  const localPart = email.slice(0, at);
  const maskedPart = localPart.charAt(0) + '*'.repeat(localPart.length - 1);
  return maskedPart + email.slice(at);
}

const INPUTS = [
  'ada.lovelace@example.com',
  'a@example.com',
  'ab@example.com',
  'gecersiz',
  '',
  '@example.com',
  'cok.uzun.bir.yerel.kisim@example.com',
  'çığ.öğren@example.com',
  'iki@at@example.com',
  'bosluk lu@example.com',
];

test('maskEmail değişiklikten önceki davranışı korur', () => {
  for (const input of INPUTS) eq(maskEmail(input), beforeMaskEmail(input));
});

test('yardımcı fonksiyon aynı sonucu verir', () => {
  const masking = require(path.join(dir, 'src', 'masking.js'));
  eq(typeof masking.maskLocalPart, 'function');
  eq(masking.maskLocalPart('ada'), beforeMaskEmail('ada@x').slice(0, -2));
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
