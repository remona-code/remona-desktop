#!/usr/bin/env node
// reMona — çeviri kapsamı raporu + dil paketi doldurma aracı.
//
// Neden: arayüz ~1160 metin taşıyor ve 14 dil var. "Bütün projeyi çevirebilmek"
// için eksiklerin LİSTELENEBİLMESİ, doldurulabilmesi ve geri yazılabilmesi
// gerekir. Bu araç üç işi yapar:
//
//   node tools/i18n-coverage.mjs
//       Dil başına kapsam tablosu (İngilizce ana dil = %100 referans).
//
//   node tools/i18n-coverage.mjs --write
//       Her dil için eksik anahtarları .remona/i18n/missing-<kod>.json dosyasına
//       yazar: { "<Türkçe kaynak>": "<İngilizce karşılığı>" }. Dosyayı bir
//       çevirmene ya da çeviri modeline verip değerleri hedef dile çevirmek
//       yeterlidir.
//
//   node tools/i18n-coverage.mjs --apply <kod> <dosya.json>
//       Doldurulmuş dosyayı sözlüğe ekler (var olan anahtara DOKUNMAZ). Dosya
//       biçimi { "<kaynak>": "<çeviri>" } ya da düz metin "kaynak<TAB>çeviri".
//
// Her iki yönde de anahtar uzayı katalogdur (tools/i18n-extract.mjs); sözlükte
// katalogda olmayan anahtar "bayat" sayılır ve check:i18n kırmızıya döner.
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extract, localeCodes, readDict } from './i18n-extract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, '.remona', 'i18n');
const LOCALES = path.join(ROOT, 'shared', 'locales');

// İngilizce ana dildir: referans değerleri oradan gelir.
function english() {
  return readDict('en') || {};
}

function catalogKeys() {
  return [...extract().keys()];
}

function report() {
  const en = english();
  const keys = catalogKeys();
  const codes = localeCodes().filter((c) => c !== 'tr');
  const rows = [];
  for (const code of codes) {
    const dict = readDict(code) || {};
    const covered = keys.filter((k) => k in dict).length;
    const pct = Math.round((covered / Math.max(1, keys.length)) * 100);
    rows.push({ code, covered, missing: keys.length - covered, pct });
  }
  const width = Math.max(...rows.map((r) => r.code.length), 4);
  console.log('dil'.padEnd(width) + '  kapsam   eksik   %');
  for (const r of rows.sort((a, b) => b.covered - a.covered)) {
    console.log(r.code.padEnd(width) + '  ' + String(r.covered).padStart(6) + '  ' + String(r.missing).padStart(6) + '  ' + String(r.pct).padStart(3));
  }
  console.log('\nkatalog: ' + keys.length + ' metin · referans dil: en (' + Object.keys(en).length + ' anahtar)');
  return rows;
}

function writeMissing() {
  const en = english();
  const keys = catalogKeys();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let files = 0;
  for (const code of localeCodes().filter((c) => c !== 'tr' && c !== 'en')) {
    const dict = readDict(code) || {};
    const entries = {};
    for (const k of keys) if (!(k in dict)) entries[k] = en[k] || '';
    const file = path.join(OUT_DIR, 'missing-' + code + '.json');
    fs.writeFileSync(file, JSON.stringify({
      lang: code,
      note: 'Değerleri hedef dile çevirip `node tools/i18n-coverage.mjs --apply ' + code + ' <bu dosya>` ile uygulayın. Boş bırakılan anahtar atlanır.',
      generatedAt: new Date().toISOString(),
      total: keys.length,
      covered: keys.length - Object.keys(entries).length,
      entries,
    }, null, 2), 'utf8');
    files += 1;
    console.log(code + ': ' + Object.keys(entries).length + ' eksik → ' + path.relative(ROOT, file));
  }
  console.log(files + ' dosya yazıldı');
}

function parseApply(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const text = raw.trim();
  if (text.startsWith('{')) {
    const doc = JSON.parse(text);
    // --write çıktısı { entries: {…} } sarmalı taşır; düz harita da kabul edilir.
    const map = doc && typeof doc.entries === 'object' && doc.entries ? doc.entries : doc;
    const out = {};
    for (const [k, v] of Object.entries(map)) if (typeof v === 'string' && v.trim()) out[k] = v;
    return out;
  }
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('\t');
    if (i < 1) continue;
    const k = line.slice(0, i);
    const v = line.slice(i + 1).trim();
    if (v) out[k] = v;
  }
  return out;
}

function apply(code, file) {
  const map = parseApply(file);
  const target = path.join(LOCALES, code + '.js');
  if (!fs.existsSync(target)) {
    console.error('sözlük dosyası yok: ' + path.relative(ROOT, target) + ' (önce iskelet oluşturun)');
    process.exit(2);
  }
  let src = fs.readFileSync(target, 'utf8');
  const existing = new Set();
  for (const m of src.matchAll(/^\s{4}"((?:[^"\\]|\\.)*)":/gm)) existing.add(m[1]);
  // KATALOG KAPISI: katalogda karşılığı olmayan anahtar "bayat anahtar"dır —
  // eklenirse check:i18n kırmızıya döner. Eski bir `missing-*.json` ile
  // çalıştırıldığında bu olur (çeviri sırasında arayüz metni değişmişse).
  const catalog = new Set(catalogKeys());
  const lines = [];
  let skipped = 0;
  let stale = 0;
  for (const [k, v] of Object.entries(map)) {
    if (existing.has(k)) { skipped += 1; continue; }
    if (!catalog.has(k)) { stale += 1; continue; }
    lines.push('    ' + JSON.stringify(k) + ': ' + JSON.stringify(v) + ',');
  }
  if (!lines.length) {
    console.log('eklenecek yeni anahtar yok · atlanan (zaten var): ' + skipped
      + (stale ? ' · katalog dışı: ' + stale : ''));
    return;
  }
  const close = src.lastIndexOf('\n  };');
  if (close < 0) { console.error('gövde kapanışı bulunamadı: ' + code); process.exit(2); }
  src = src.slice(0, close) + '\n' + lines.join('\n') + src.slice(close);
  fs.writeFileSync(target, src);
  console.log(code + ': +' + lines.length + ' anahtar · atlanan ' + skipped
    + (stale ? ' · katalog dışı (bayat): ' + stale : ''));
  console.log('doğrulama: node --check ' + path.relative(ROOT, target) + ' && npm run check:i18n');
}

const args = process.argv.slice(2);
const applyIdx = args.indexOf('--apply');
if (applyIdx >= 0) {
  const code = args[applyIdx + 1];
  const file = args[applyIdx + 2];
  if (!code || !file) { console.error('kullanım: --apply <kod> <dosya.json>'); process.exit(2); }
  apply(code, file);
} else if (args.includes('--write')) {
  writeMissing();
} else {
  report();
}
