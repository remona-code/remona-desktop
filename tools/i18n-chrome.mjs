#!/usr/bin/env node
// reMona — "sabit kabuk" çeviri kapsamı.
//
// NEDEN AYRI ÖLÇÜ: `i18n:coverage` tüm katalogu sayar; katalogun büyük kısmı
// ajan istemleri, regex desenleri ve user-agent dizeleridir — onlar hiçbir
// kullanıcıya görünmez. Kullanıcının İLK EKRANDA gördüğü metin `index.html`
// içindeki gerçek metin düğümleri (ve title/placeholder/aria-label) ile
// sınırlıdır. Bir dilin "çevrilmiş görünüp görünmediği" bu oranla ölçülür.
//
// Kullanım:
//   node tools/i18n-chrome.mjs
//
// Çıktı: dil · çevrilen/kabuk · yüzde. İngilizce referans %100 olmalıdır.
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extract, localeCodes, readDict } from './i18n-extract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Kabuk metni = metin düğümü ya da görünen öznitelik değeri.
function visible(k) {
  if (new RegExp('>\\s*' + esc(k) + '\\s*<').test(html)) return true;
  return new RegExp('(?:title|placeholder|aria-label)="' + esc(k) + '"').test(html);
}

const en = readDict('en') || {};
// İngilizce karşılığı kaynakla aynı olan metinler (marka/teknik ad) zaten
// doğru görünür; kapsam hesabına girmezler.
const shell = [...extract().keys()].filter((k) => en[k] && en[k] !== k && visible(k));

console.log('sabit kabuk metni:', shell.length);

const rows = [];
for (const code of localeCodes().filter((c) => c !== 'tr')) {
  const dict = readDict(code) || {};
  const done = shell.filter((k) => k in dict).length;
  rows.push({ code, done, pct: Math.round((done / shell.length) * 100) });
}
rows.sort((a, b) => b.done - a.done || a.code.localeCompare(b.code));
for (const r of rows) {
  console.log(r.code.padEnd(8), String(r.done).padStart(4) + '/' + shell.length, ' %' + r.pct);
}

// Kapı değil: ölçüm aracı. Eksik listesi için `npm run i18n:missing <kod>`.
