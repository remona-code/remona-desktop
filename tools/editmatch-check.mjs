#!/usr/bin/env node
// edit_file eşleştirme merdiveni denetimi (ağsız, Electron'suz).
//
// KAPSAM (B7):
//   · basamak sırası: düz → satır sonu (CRLF/LF) → tipografik normalize →
//     satır sonu boşluğu → ÇAPA
//   · çapa basamağı YALNIZ ortadaki satırlar farklıyken devreye girer
//   · çapa REDDETME kuralları (yanlış yere yazma riski):
//       – ilk/son satır dosyada benzersiz olmalı
//       – aralık uzunluğu needle'a yakın olmalı
//       – aralığın en az %60'ı needle satırlarıyla aynı olmalı
//       – 2 satırlık needle'da çapa = düz eşleşme, o yüzden denenmez
//   · çapa sonucu ARALIĞIN TAMAMINI kapsar (geri yazım güvenli)
//
// NEGATİF TEST: her ret kuralı ayrı ayrı sınanır — kural gevşetilirse bu kapı
// kırmızıya düşer. Bu, "yanlış yere yazmak yazmamaktan kötüdür" ilkesinin
// makineyle korunmasıdır.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

const find = A.findInContent;
const anchors = A.matchByAnchors;

// ── 1. düz eşleşme ──────────────────────────────────────────────────────────

{
  const c = 'alpha\nbeta\ngamma\n';
  const h = find(c, 'beta');
  check('düz: bulunur', h && h.how === 'exact', h && h.how);
  check('düz: ofset doğru', h && c.slice(h.index, h.index + h.length) === 'beta', h && h.index);
}

// ── 2. satır sonu basamağı (CRLF dosya, LF needle) ──────────────────────────

{
  const c = 'a\r\nb\r\nc\r\n';
  const h = find(c, 'a\nb');
  check('satır sonu: CRLF dosyada LF needle bulunur', h && h.how === 'crlf', h && h.how);
  check('satır sonu: alternatif gövdede işaretlenir', h && h.onAlt === true, h && h.onAlt);
}

// ── 3. tipografik normalize ─────────────────────────────────────────────────

{
  const c = 'const s = \u201Chi\u201D;\n';
  const h = find(c, 'const s = "hi";');
  check('normalize: kıvrık tırnak düz tırnağa eşlenir', h && h.how === 'normalize', h && h.how);
}

// ── 4. satır sonu boşluğu ───────────────────────────────────────────────────

{
  const c = 'foo   \nbar\n';
  const h = find(c, 'foo\nbar');
  check('boşluk: sondaki boşluk yok sayılır', h && h.how === 'trailing', h && h.how);
}

// ── 5. ÇAPA: orta satır farklı ──────────────────────────────────────────────

const FILE = [
  'function a() {',
  '  const x = 1;',
  '  const y = 2;',
  '  return x;',
  '}',
  '',
  'function b() {',
  '  return 0;',
  '}',
  '',
].join('\n');

{
  const needle = ['function a() {', '  const x = 1;', '  return x;', '}'].join('\n');
  const h = find(FILE, needle);
  check('çapa: ara satır eksikken bulunur', h && h.how === 'anchor', h && h.how);
  const got = h ? FILE.slice(h.index, h.index + h.length) : '';
  check('çapa: aralık ilk satırla başlar', got.startsWith('function a() {'), got.split('\n')[0]);
  check('çapa: aralık son satırı kapsar', got.trimEnd().endsWith('}'), JSON.stringify(got.slice(-4)));
  check('çapa: aralık fazladan satırı da alır (tam bölge)', got.includes('const y = 2;'), got.replace(/\n/g, '|'));
  check('çapa: aralık dosya sonuna taşmaz', h && h.index + h.length <= FILE.length);
}

// ── 6. çapa RET: ilk satır benzersiz değil ─────────────────────────────────

{
  const c = 'function a() {\n  return 1;\n}\nfunction a() {\n  return 2;\n}\n';
  const needle = 'function a() {\n  return 9;\n}';
  check('ret: başlık çapası benzersiz değilse eşleşmez', anchors(c, needle) === null);
}

// ── 7. çapa RET: son satır benzersiz değil ─────────────────────────────────

{
  const c = 'head {\n  a\n}\nhead {\n  b\n}\n';
  const needle = 'head {\n  z\n  q\n}';
  check('ret: kuyruk çapası benzersiz değilse eşleşmez', anchors(c, needle) === null);
}

// ── 8. çapa RET: aralık needle'a göre çok uzun ─────────────────────────────

{
  const mid = Array.from({ length: 30 }, (_, i) => `  satir${i}`).join('\n');
  const c = `UNIQUE_HEAD\n${mid}\nUNIQUE_TAIL\n`;
  const needle = 'UNIQUE_HEAD\n  satir0\n  satir1\nUNIQUE_TAIL';
  check('ret: aralık çok uzunsa eşleşmez', anchors(c, needle) === null);
}

// ── 9. çapa RET: benzerlik eşiğin altında ──────────────────────────────────

{
  const c = [
    'START_TOKEN',
    '  tamamen farkli 1',
    '  tamamen farkli 2',
    '  tamamen farkli 3',
    'END_TOKEN',
  ].join('\n');
  const needle = ['START_TOKEN', '  beklenen 1', '  beklenen 2', '  beklenen 3', 'END_TOKEN'].join('\n');
  check('ret: benzerlik %60 altındaysa eşleşmez', anchors(c, needle) === null);
}

// ── 10. çapa RET: 2 satırlık needle (çapa anlamsız) ────────────────────────

{
  const c = 'aaa\nbbb\nccc\n';
  check('ret: 2 satırlık needle çapa denemez', anchors(c, 'zzz\nbbb') === null && anchors(c, 'aaa\nzzz') === null);
}

// ── 11. çapa kazancı: düz eşleşme kaçarken çapa bulur (merdiven kanıtı) ────

{
  const needle = ['function a() {', '  const x = 1;', '  return x;', '}'].join('\n');
  check('merdiven: düz eşleşme başarısız', FILE.indexOf(needle) === -1);
  const h = find(FILE, needle);
  check('merdiven: aynı needle çapayla bulunur', h && h.how === 'anchor', h && h.how);
}

// ── 12. çapa, tam eşleşmeyi EZMEZ ──────────────────────────────────────────

{
  const needle = ['function b() {', '  return 0;', '}'].join('\n');
  const h = find(FILE, needle);
  check('öncelik: tam eşleşme çapadan önce gelir', h && h.how === 'exact', h && h.how);
}

// ── rapor ──────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log(`\n=== editmatch-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
