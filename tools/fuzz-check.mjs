#!/usr/bin/env node
// fuzz-check — araç ayrıştırıcılarını rastgele bozulmuş girdilerle sınar.
//
// Neden var: Model çıktısı ağ kopması, jeton tavanı ya da süslü tırnak
// normalizasyonu yüzünden yarım kalabilir. Ayrıştırıcı (renderer/toolparse.js)
// yaşayan akışta kendini kaybetmemeli: ya geçerli parça üretmeli ya da
// ham metin olarak güvenle bırakmalı. Asla istisna atmamalı.
//
// Kullanım: node tools/fuzz-check.mjs [turun]
'use strict';

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const T = require(path.join(here, '..', 'renderer', 'toolparse.js'));

const runs = Number(process.argv[2] || 2000);
const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

// ── tohum: gerçekçi kalıplar ──────────────────────────────────────────────
const SEEDS = [
  'merhaba dünya',
  '<<<TOOL_CALL>>>\n{"name":"read_file","arguments":{"path":"a.js"}}\n<<<END_TOOL_CALL>>>',
  '<<<TOOL_CALL>>>\n{"name":"edit_file","arguments":{"path":"x.txt","old_string":"a\\nb","new_string":"c"}}\n<<<END_TOOL_CALL>>>',
  '<<<TOOL_CALL>>>\n{"name":"finish","arguments":{"summary":"bitti: üç dosya okundu."}}\n<<<END_TOOL_CALL>>>',
  '```tool\n{"name":"bash","arguments":{"command":"echo hi"}}\n```',
  'konuş metni “süslü tırnaklı” ve — tire ile',
  '{"name":"subagents","arguments":{"tasks":[{"id":"1"},{"id":"2"}]}}',
];

// rastgele bozucular: kırp, bayt at, karakter çoğalt, kontrol karakteri ekle
function corrupt(s, rng) {
  let out = String(s);
  const n = 1 + Math.floor(rng() * 4);
  for (let k = 0; k < n; k++) {
    const op = Math.floor(rng() * 6);
    if (op === 0 && out.length > 1) { // kırp
      const cut = Math.floor(rng() * out.length);
      out = out.slice(0, cut);
    } else if (op === 1) { // rastgele bayt/karakter at
      const at = Math.floor(rng() * out.length);
      out = out.slice(0, at) + out.slice(at + 1);
    } else if (op === 2) { // karakter çoğalt
      const at = Math.floor(rng() * out.length);
      out = out.slice(0, at) + out[at] + out[at] + out.slice(at + 1);
    } else if (op === 3) { // kontrol karakteri
      const c = String.fromCharCode(Math.floor(rng() * 32));
      out += c;
    } else if (op === 4) { // araya taze bir parça
      out += SEEDS[Math.floor(rng() * SEEDS.length)];
    } else { // bozuk UTF-8 benzeri yüksek karakter
      out += String.fromCharCode(0xD800 + Math.floor(rng() * 0x400));
    }
  }
  return out;
}

// deterministik LCG (aynı tur → aynı sonuç)
let seed = 0x2545F491;
const rng = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

let exceptions = 0;
let badSegments = 0;
let nonStringText = 0;
let incompleteHandled = 0;
const sampleErrors = [];

for (let i = 0; i < runs; i++) {
  const base = SEEDS[Math.floor(rng() * SEEDS.length)];
  const input = corrupt(base, rng);
  try {
    const segs = T.splitEnvelopes(input);
    if (!Array.isArray(segs)) { badSegments++; if (sampleErrors.length < 5) sampleErrors.push('dizi dönmeyen: ' + JSON.stringify(input.slice(0, 80))); continue; }
    for (const s of segs) {
      if (!s || typeof s !== 'object' || typeof s.kind !== 'string') { badSegments++; break; }
      if (s.kind === 'text' && typeof s.text !== 'string') { nonStringText++; break; }
      // SÖZLEŞME: tool parçasında `name` string, `args` JSON METNİ (string) —
      // ayrıştırıcı argümanları bilinçli olarak seri metin olarak taşır.
      if (s.kind === 'tool' && (typeof s.name !== 'string' || typeof s.args !== 'string')) { badSegments++; break; }
    }
    // absorbTimeline / normalizeControlCards de bozuk dizide çalışmalı
    T.absorbTimeline([{ kind: 'text', text: input }, ...segs.map((s) => s.kind === 'text' ? s : { kind: 'tool', name: s.name, args: s.args })]);
    T.normalizeControlCards(segs.map((s) => s.kind === 'tool' ? { kind: 'tool', name: s.name, args: s.args } : { kind: 'text', text: s.text }));
    if (!/<</.test(input) && input.length) incompleteHandled++;
  } catch (e) {
    exceptions++;
    if (sampleErrors.length < 5) sampleErrors.push(String(e && e.message).slice(0, 120) + ' || girdi: ' + JSON.stringify(input.slice(0, 80)));
  }
}

check('hiçbir girişte istisna atılmadı (' + runs + ' tur)', exceptions === 0, exceptions + ' istisna');
check('parça şekli her zaman geçerli', badSegments === 0, badSegments + ' bozuk parça');
check('metin parçaları her zaman string', nonStringText === 0, nonStringText + ' bozuk metin');
check('örnek hatalar yok (doğrulama için)', sampleErrors.length === 0, sampleErrors.join('\n      '));

// ── partialArgString fuzz'u ───────────────────────────────────────────────
{
  const argsSeeds = [
    '{"path":"a.js","old_string":"x\\ny","new_string":"z"}',
    '{"command":"echo \\"hi\\" && dir","timeout":30}',
    '{"nested":{"a":[1,2,{"b":"c"}]},"none":null,"bool":true}',
    '{"esc":"satır1\\nsatır2\\tsekme","q":"sözde\\"tırnak\\""}',
    '{"broken":"kapanmamış',
    '{"num":123,"str":"456"}',
  ];
  let pExc = 0; let pBad = 0; let okCount = 0; let incomplete = 0;
  const perr = [];
  for (let i = 0; i < runs; i++) {
    const base = argsSeeds[Math.floor(rng() * argsSeeds.length)];
    const input = corrupt(base, rng);
    const keys = ['path', 'command', 'none', 'num', 'str', 'esc', 'q', 'missing'];
    try {
      for (const k of keys) {
        const r = T.partialArgString(input, k);
        if (!r || typeof r.value !== 'string' || typeof r.found !== 'boolean' || typeof r.complete !== 'boolean') { pBad++; break; }
        if (r.found) { if (r.complete) okCount++; else incomplete++; }
      }
    } catch (e) { pExc++; if (perr.length < 5) perr.push(String(e && e.message).slice(0, 100)); }
  }
  check('partialArgString: istisna yok', pExc === 0, pExc + ' istisna · ' + perr.join(' | '));
  check('partialArgString: dönüş şekli geçerli', pBad === 0, pBad + ' bozuk');
  check('partialArgString: hem tam hem kısmi değer üretildi', okCount > 0 && incomplete > 0,
    'tam=' + okCount + ' kısmi=' + incomplete);
}

// rapor
let failed = 0;
for (const x of results) {
  if (x.pass) console.log('  ok  ' + x.name + (x.extra ? ' — ' + x.extra : ''));
  else { failed++; console.error('FAIL  ' + x.name + (x.extra ? '\n      ' + x.extra : '')); }
}
console.log('');
console.log(failed === 0 ? 'TÜMÜ GEÇTİ (' + results.length + ' kontrol, ' + runs + ' tur)' : failed + '/' + results.length + ' KONTROL BAŞARISIZ');
process.exit(failed === 0 ? 0 : 1);
