#!/usr/bin/env node
// Tam araç çıktısı dökümü denetimi (opencode tool-output eşi; Electron'suz, ağsız).
//
// providers/agent.js: 'bash' çıktısı gösterim tavanını (BASH_OUTPUT_LIMIT)
// aştığında çıktı KAYBOLMAZ — `.remona/tool-output/` altına yazılır, modele
// "tam çıktı: <yol> — read_file ile oku" notu döner ve sonuçta `outputFile`
// taşınır. Dökümler 7 günden sonra, bir SONRAKİ yazımın başında silinir.
//
// Kullanım: node tools/tooloutput-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-toolout-'));
const ws = path.join(tmp, 'ws');
fs.mkdirSync(ws, { recursive: true });

const sandbox = new A.Sandbox(ws);
const dumpDir = path.join(ws, '.remona', 'tool-output');

// testCtx — executeTool'un bash dalının istediği en az bağlam. İzin modu 'full'
// (kapı yok); koordinasyon kapısı boş yöneticiyle geçilir.
function testCtx(extra = {}) {
  return {
    sandbox,
    mode: 'full',
    allowed: new Set(['bash', 'read_file']),
    log: () => {},
    runState: {},
    ...extra,
  };
}

const runBash = (command, ctx) => A.executeTool('bash', { command }, ctx || testCtx());

console.log('— döküm: kırpılan çıktı diske yazılır —');
{
  // ~128 KiB gösterim tavanını aşan çıktı: 6000 satır × ~44 bayt ≈ 260 KiB.
  const big = "node -e \"for(let i=0;i<6000;i++)console.log('satir-'+i+'-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx')\"";
  const r = await runBash(big);
  const okResult = r && r.isError === false;
  check('bash: büyük çıktı koşar', okResult, r && r.display);
  check('bash: çıktı gösterim tavanında kırpılır', okResult && String(r.output).length < 200 * 1024,
    `gösterilen=${okResult ? String(r.output).length : '-'}`);
  check('bash: modele döküm yolu bildirilir (read_file ile oku)',
    okResult && /tam çıktı diske yazıldı: \.remona\/tool-output\/bash-[^ ]+\.log/.test(String(r.output)));
  check('bash: sonuç outputFile taşır (arayüz/kapı görebilir)',
    okResult && typeof r.outputFile === 'string' && r.outputFile.startsWith('.remona/tool-output/bash-'));

  const dumped = okResult && r.outputFile ? path.join(ws, r.outputFile) : '';
  check('döküm dosyası gerçekten var', !!dumped && fs.existsSync(dumped));
  if (dumped && fs.existsSync(dumped)) {
    const body = fs.readFileSync(dumped, 'utf8');
    // TAM çıktı: ilk ve son satır ikisi de dökümde olmalı (kırpma dosyaya yansımaz).
    check('döküm TAM çıktıyı taşır (ilk satır)', body.includes('satir-0-'));
    check('döküm TAM çıktıyı taşır (son satır)', body.includes('satir-5999-'));
    check('döküm gösterilen metinden büyük', body.length > String(r.output).length);
  }
}

console.log('— küçük çıktı: gereksiz dosya yazılmaz —');
{
  const before = fs.existsSync(dumpDir) ? fs.readdirSync(dumpDir).length : 0;
  const r = await runBash("node -e \"console.log('kucuk')\"");
  const after = fs.existsSync(dumpDir) ? fs.readdirSync(dumpDir).length : 0;
  check('küçük çıktı kırpılmaz', String(r.output).includes('kucuk') && !r.outputFile);
  check('küçük çıktı için döküm dosyası YAZILMAZ', after === before, `${before} → ${after}`);
}

console.log('— temizlik: 7 günden bayat döküm silinir —');
{
  // Bayat dosyayı elle kur: mtime'ı 8 gün geriye çek, sonra yeni bir yazım
  // tetikle (prune yazım başında koşar).
  const stale = path.join(dumpDir, 'bash-1970-01-01T00-00-00-000Z-11.log');
  fs.mkdirSync(dumpDir, { recursive: true });
  fs.writeFileSync(stale, 'bayat');
  const old = (Date.now() - 8 * 24 * 60 * 60 * 1000) / 1000;
  fs.utimesSync(stale, old, old);
  check('bayat döküm kuruldu', fs.existsSync(stale));

  const big = "node -e \"for(let i=0;i<6000;i++)console.log('satir-'+i+'-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyy')\"";
  const r = await runBash(big);
  check('yeni yazım tetiklendi', !!r.outputFile);
  check('7 günden bayat döküm SİLİNİR', !fs.existsSync(stale));
  check('taze döküm duruyor', !!r.outputFile && fs.existsSync(path.join(ws, r.outputFile)));
}

console.log('— tavan: 32 MiB döküm sınırı notu doğru söyler —');
{
  // Döküm tavanını aşan çıktı: 32 MiB'ın üstü. Bu üretimi yavaşlatmasın diye
  // tavan sabitinin varlığı ve notun metni KAYNAK üzerinden doğrulanır.
  const src = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  check('döküm tavanı sabiti tanımlı', /const BASH_DUMP_HARD_CAP = 32 \* 1024 \* 1024;/.test(src));
  check('tavan aşılınca not "kısaldı" der (tam sözü verilmez)',
    /döküm de \$\{Math\.round\(BASH_DUMP_HARD_CAP \/ 1048576\)\} MiB'de kısaldı/.test(src));
  check('kırpma notu read_file yönlendirmesi taşır',
    /tam çıktı diske yazıldı: \$\{sink\} — read_file ile oku/.test(src));
}

console.log('— koşu bütçesi: kırpma da döküme bağlı —');
{
  const src = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  check('bütçe kırpması araç dökümü yoksa KENDİ dökümünü yazar',
    /if \(!file\) \{[\s\S]{0,200}toolOutputDump\(\{ sandbox \}, out\)/.test(src));
  check('bütçe notu yolu taşır', /koşu çıktı bütçesi doldu[\s\S]{0,160}tam çıktı: \$\{file\} \(read_file ile oku\)/.test(src));
  check('eski yanıltıcı "kalanı atıldı" notu kırpma yolunda KALMADI',
    !/çıktı kırpıldı; tam çıktı diske yazıldı[\s\S]{0,80}kalanı atıldı/.test(src));
}

fs.rmSync(tmp, { recursive: true, force: true });

// ── rapor ──
console.log('');
let pass = 0;
let fail = 0;
for (const r of results) {
  if (r.pass) { pass++; console.log('  PASS  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
  else { fail++; console.log('  FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
console.log(fail ? `BAŞARISIZ — ${pass} geçti, ${fail} kaldı` : `TÜM TESTLER GEÇTİ — ${pass} geçti, 0 kaldı`);
process.exit(fail ? 1 : 0);
