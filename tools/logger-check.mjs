#!/usr/bin/env node
// Kalıcı günlük kontrolü: satır biçimi, boyut rotasyonu, dosya saklama
// sınırı ve bozuk dizinde uygulamayı düşürmeme.
//
// Kullanım: node tools/logger-check.mjs        (bitince PASS/FAIL)

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { createLogger } = require(path.join(appDir, 'logger.js'));

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });

// ── 1) satır biçimi + kapsam etiketi ─────────────────────────────────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-log-'));
  const lg = createLogger({ dir });
  lg.line('tokenswap', 'varsayılan token DB güncellendi');
  lg.line('main', 'satır1\nsatır2');
  const files = fs.readdirSync(dir);
  const text = fs.readFileSync(path.join(dir, files[0]), 'utf8');
  /\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} \[tokenswap\] varsayılan token DB güncellendi/.test(text)
    ? ok('zaman damgası + kapsam + mesaj yazıldı')
    : bad('satır biçimi: ' + JSON.stringify(text.slice(0, 120)));
  text.includes('satır1 ⏎ satır2')
    ? ok('çok satırlı mesaj tek satıra katlandı')
    : bad('çok satır katlanmadı');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 2) boyut rotasyonu ───────────────────────────────────────────────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-log-'));
  const lg = createLogger({ dir, maxBytes: 200 });
  for (let i = 0; i < 30; i++) lg.line('sw', 'satır ' + i + ' ' + 'x'.repeat(40));
  const files = fs.readdirSync(dir);
  files.length > 1 ? ok(`boyut sınırında parçalandı (${files.length} dosya)`) : bad('rotasyon olmadı: ' + files);
  // Parça sınırı aşılınca yeni dosyaya geçilir; en fazla bir satır taşar.
  let maxPart = 0;
  for (const f of files) maxPart = Math.max(maxPart, fs.statSync(path.join(dir, f)).size);
  maxPart <= 200 + 120 ? ok(`parça boyutları sınırda (en büyük ${maxPart} bayt)`) : bad('parça çok büyük: ' + maxPart + ' bayt');
  new Set(files).size === files.length ? ok('parça adları benzersiz') : bad('parça adı çakıştı: ' + files.join(','));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 3) dosya saklama sınırı ──────────────────────────────────────────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-log-'));
  for (let i = 0; i < 8; i++) fs.writeFileSync(path.join(dir, `desktop-2026-01-0${i + 1}.log`), 'eski');
  const lg = createLogger({ dir, keepFiles: 3, maxBytes: 10 });
  lg.line('sw', 'yeni satır');
  const files = fs.readdirSync(dir).sort();
  files.length <= 3 ? ok(`eski günlükler kırpıldı (${files.length} dosya kaldı)`) : bad('kırpma olmadı: ' + files.join(','));
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 4) yazılamayan dizin: hata fırlatmaz ─────────────────────────────────
{
  const dir = path.join(os.tmpdir(), 'remona-log-yok-' + Date.now(), 'alt', 'logs');
  const lg = createLogger({ dir });
  let threw = false;
  try { lg.line('sw', 'deneme'); } catch { threw = true; }
  !threw ? ok('bozuk yolda sessiz kaldı (uygulama düşmez)') : bad('logger istisna fırlattı');
  fs.rmSync(path.dirname(path.dirname(dir)), { recursive: true, force: true });
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} geçti`);
process.exit(passed === results.length ? 0 : 1);
