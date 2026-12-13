#!/usr/bin/env node
// reMona — sandbox uyumlu preload üreteci.
//
// Neden: ana pencere `sandbox: true` ile açılır. Sandbox'lı preload'da yerel
// `require` yoktur; yalnız `electron` ve birkaç Node çekirdeği yüklenebilir.
// Yüzey tablosu bu yüzden preload.js'e GÖMÜLÜR. Tek kaynak yine
// shared/remona-api.js'tir: bu betik tabloyu oradan okur, şablonu doldurur.
//
// Kullanım:
//   node tools/build-preload.mjs           # preload.js'i yaz
//   node tools/build-preload.mjs --check   # yalnız karşılaştır (bayatsa 1)
//
// `check:sandboxwindow` --check modunu çağırır: tablo değişip preload
// yenilenmezse kapı kırmızı olur.
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const apiPath = path.join(appDir, 'shared', 'remona-api.js');
const templatePath = path.join(appDir, 'tools', 'preload.template.js');
const outPath = path.join(appDir, 'preload.js');

const API_MARK = '/*__REMONA_API_TABLE__*/';
const PACK_MARK = '/*__REMONA_PACK_ARGS__*/';

function fail(msg) {
  console.error('preload üretimi: ' + msg);
  process.exit(1);
}

function build() {
  const api = require(apiPath);
  const { methods, events, packArgs } = api || {};
  if (!methods || typeof methods !== 'object') fail('shared/remona-api.js methods dışa aktarmıyor');
  if (!events || typeof events !== 'object') fail('shared/remona-api.js events dışa aktarmıyor');
  if (typeof packArgs !== 'function') fail('shared/remona-api.js packArgs dışa aktarmıyor');

  // Tablo JSON'a serileşebilir kalmalı (taşıyıcı sözleşmesi): fonksiyon,
  // undefined veya döngü varsa burada yakalanır — sessizce kaybolmaz.
  for (const [kind, table] of [['methods', methods], ['events', events]]) {
    for (const [name, spec] of Object.entries(table)) {
      if (!spec || typeof spec !== 'object') fail(`${kind}.${name} nesne değil`);
      if (!spec.channel || typeof spec.channel !== 'string') fail(`${kind}.${name} kanal taşımıyor`);
      for (const [k, v] of Object.entries(spec)) {
        if (typeof v === 'function') fail(`${kind}.${name}.${k} fonksiyon — tablo serileşemez`);
      }
    }
  }

  const template = fs.readFileSync(templatePath, 'utf8');
  if (!template.includes(API_MARK)) fail('şablonda API yer tutucusu yok');
  if (!template.includes(PACK_MARK)) fail('şablonda packArgs yer tutucusu yok');

  const apiJson = JSON.stringify({ methods, events }, null, 2);
  // Fonksiyon gövdesi kaynaktan birebir alınır: tablo ile taşıyıcı ayrışamaz.
  const packSrc = packArgs.toString();
  const header =
    '// ÜRETİLDİ — elle düzenlemeyin. Kaynak: shared/remona-api.js\n' +
    '// Yenile: node tools/build-preload.mjs · Denetim: npm run check:sandboxwindow\n' +
    '// Kaynak özeti (sha256): ' +
    crypto.createHash('sha256').update(fs.readFileSync(apiPath)).digest('hex') + '\n';

  const body = template.replace(API_MARK, apiJson).replace(PACK_MARK, packSrc);
  return header + body;
}

let generated;
try {
  generated = build();
} catch (e) {
  fail(String((e && e.stack) || e));
}

const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';

if (process.argv.includes('--check')) {
  if (current === generated) {
    console.log('preload.js güncel (shared/remona-api.js ile birebir)');
    process.exit(0);
  }
  const a = current.split('\n');
  const b = generated.split('\n');
  let line = 0;
  while (line < a.length && line < b.length && a[line] === b[line]) line++;
  console.error('preload.js BAYAT — node tools/build-preload.mjs ile yenileyin');
  console.error(`  ilk fark: satır ${line + 1}`);
  console.error('  dosyada: ' + String(a[line] === undefined ? '<yok>' : a[line]).slice(0, 160));
  console.error('  beklenen: ' + String(b[line] === undefined ? '<yok>' : b[line]).slice(0, 160));
  process.exit(1);
}

// Aynı içerik yeniden yazılmaz: `npm start` her seferinde dosyanın mtime'ını
// değiştirip çalışma ağacını kirletmesin.
if (current === generated) {
  console.log('preload.js güncel (yazılmadı)');
  process.exit(0);
}
fs.writeFileSync(outPath, generated);
console.log('preload.js yazıldı (' + generated.length + ' bayt)');
