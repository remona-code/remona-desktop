#!/usr/bin/env node
// Talimat dosyası zinciri denetimi (ağsız, Electron'suz).
//
// KAPSAM (B9):
//   · öncelik: AGENTS.md > REMONA.md > .rules — İLK EŞLEŞEN kazanır
//   · kaynak adı istemde YAZILIR
//   · kullanılmayan dosyalar SESSİZCE kaybolmaz (ignored listesi)
//   · boyut tavanı (64 KiB) + kesildiği bildirilir
//   · talimat yoksa istem bölümü '' (istem değişmez)
//
// NEGATİF TEST: iki dosya varken düşük öncelikli kazanırsa düşer; ikinci
// dosyanın adı raporlanmazsa düşer.

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const I = require(path.join(appDir, 'providers', 'instructions.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// Geçici çalışma alanı: tools/fixtures altına YAZMAYIZ (orayı başka ajan
// tutuyor); os.tmpdir altında kurup sonunda siliyoruz.
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-instr-'));
let seq = 0;
function ws(files) {
  const dir = path.join(base, 'ws' + (++seq));
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), text, 'utf8');
  }
  return dir;
}

try {
  // ── 1. talimat yok ───────────────────────────────────────────────────────
  {
    const dir = ws({ 'package.json': '{}' });
    const r = I.readInstructions(dir);
    check('yok: found false', r.found === false, String(r.found));
    check('yok: dosya listesi boş', r.files.length === 0, r.files.length);
    check('yok: istem bölümü boş', I.instructionsBlock(dir) === '', JSON.stringify(I.instructionsBlock(dir)));
    check('yok: özet metni', I.instructionsSummary(dir) === 'talimat dosyası yok', I.instructionsSummary(dir));
  }

  // ── 2. tek dosya ─────────────────────────────────────────────────────────
  {
    const dir = ws({ 'AGENTS.md': '# Kurallar\nTürkçe yaz.' });
    const r = I.readInstructions(dir);
    check('tek: bulundu', r.found === true);
    check('tek: AGENTS.md kazanır', r.name === 'AGENTS.md', r.name);
    check('tek: metin okunur', /Türkçe yaz/.test(r.text), r.text);
    check('tek: kaynak adı var', r.source === 'reMona / Agents', r.source);
    const block = I.instructionsBlock(dir);
    check('tek: istemde kaynak yazılır', /Talimat kaynağı: AGENTS\.md/.test(block), block.split('\n')[2]);
    check('tek: istemde metin var', /Türkçe yaz/.test(block));
  }

  // ── 3. öncelik (NEGATİF TEST) ────────────────────────────────────────────
  {
    const dir = ws({
      '.rules': 'genel kural',
      'AGENTS.md': 'agents kuralı',
      'REMONA.md': 'remona kuralı',
    });
    const r = I.readInstructions(dir);
    check('öncelik: AGENTS.md kazanır', r.name === 'AGENTS.md', r.name);
    check('öncelik: metin AGENTS.md', /agents kuralı/.test(r.text), r.text);
    check('öncelik: yok sayılanlar listelenir', r.ignored.length === 2, r.ignored.join(','));
    check('öncelik: ignored REMONA.md içerir', r.ignored.includes('REMONA.md'), r.ignored.join(','));
    check('öncelik: ignored .rules içerir', r.ignored.includes('.rules'), r.ignored.join(','));
    check('öncelik: toplam bulunan 3', r.files.length === 3, r.files.length);

    const block = I.instructionsBlock(dir);
    check('öncelik: istem yok sayılanları yazar', /Yok sayılan/.test(block), block.split('\n').slice(0, 5).join(' / '));
    check('öncelik: özet tek satırda', /AGENTS\.md kullanılıyor/.test(I.instructionsSummary(dir)), I.instructionsSummary(dir));
  }

  // ── 4. talimat dosyaları teker teker tanınır ─────────────────────────────
  {
    const cases = [
      ['AGENTS.md', 'reMona / Agents'],
      ['REMONA.md', 'reMona Project Instructions'],
      ['.rules', 'Workspace Rules (.rules)'],
    ];
    for (const [name, source] of cases) {
      const dir = ws({ [name]: 'kural' });
      const r = I.readInstructions(dir);
      check(`dosya: ${name} bulunur`, r.found === true && r.name === name, r.name);
      check(`dosya: ${name} kaynağı ${source}`, r.source === source, r.source);
    }
  }

  // ── 5. sıra: REMONA.md > .rules ──────────────────────────────────────────
  {
    const dir = ws({ '.rules': 'genel', 'REMONA.md': 'remona' });
    const r = I.readInstructions(dir);
    check('sıra: REMONA.md .rules\'i yener', r.name === 'REMONA.md', r.name);
  }

  // ── 6. boyut tavanı ─────────────────────────────────────────────────────
  {
    const big = 'x'.repeat(I.MAX_BYTES + 5000);
    const dir = ws({ 'AGENTS.md': big });
    const r = I.readInstructions(dir);
    check('tavan: truncated true', r.truncated === true, String(r.truncated));
    check('tavan: metin sınırda kesilir', r.text.length === I.MAX_BYTES, r.text.length);
    const block = I.instructionsBlock(dir);
    check('tavan: istem kesildiğini söyler', /kesildi/.test(block), block.split('\n').find((l) => /kesildi/.test(l)) || 'yok');
  }

  // ── 7. dizin (dosya değil) talimat sayılmaz ─────────────────────────────
  {
    const dir = ws({});
    fs.mkdirSync(path.join(dir, 'AGENTS.md'));
    const r = I.readInstructions(dir);
    check('dizin: AGENTS.md dizinse yok sayılır', r.found === false, String(r.found));
  }

  // ── 8. yol yok / boş ────────────────────────────────────────────────────
  {
    check('boş: null yol → yok', I.readInstructions(null).found === false);
    check('boş: olmayan dizin → yok', I.readInstructions(path.join(base, 'nope')).found === false);
    check('boş: boş yol → liste boş', I.listInstructionFiles('').length === 0);
  }
} finally {
  try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== instructions-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
