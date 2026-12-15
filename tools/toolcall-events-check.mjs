#!/usr/bin/env node
// F0 KAPISI — tool-call olay ve araç envanteri sürüklenmesi.
//
// NEDEN: ajan hattının yüzeyi üç ayrı yerde sessizce değişebiliyor:
//   · `agent.js` içine yeni bir `emit('x')` eklenir ama renderer onu tanımaz,
//   · bir moda araç eklenir/çıkarılır ama hiçbir yerde kaydı kalmaz,
//   · bütçe sabitleri (paralellik, çıktı sınırı) değişir.
// Hiçbiri derleme hatası vermez; kullanıcı yalnız "araç görünmüyor" ya da
// "akış boş" olarak görür. Bu kapı ölçülen envanteri (`tools/toolcall-events.json`)
// canlı kodla karşılaştırır: küme eşitliği iki yönlüdür, eksik de fazla da kırmızıdır.
//
// Kullanım:
//   node tools/toolcall-events-check.mjs              → karşılaştır (kapı)
//   node tools/toolcall-events-check.mjs --write       → envanteri yeniden üret
//   node tools/toolcall-events-check.mjs --agent=<yol> → metin denetimleri için başka kaynak
//   node tools/toolcall-events-check.mjs --inventory=<yol>
//
// NOT: araç setleri `require(agent.js)` ile ÖLÇÜLÜR (kopya dosya göreli
// require'ları kırar), bu yüzden `--agent` yalnız METİN denetimlerini
// (olay kümesi, tüketici, sabitler) yönlendirir. Araç seti denetimi her zaman
// gerçek modülden okur.
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const rel = (p) => path.resolve(ROOT, p);

function argOf(name, dflt) {
  const hit = process.argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : dflt;
}

const AGENT = argOf('agent', path.join('providers', 'agent.js'));
const APP = argOf('app', path.join('renderer', 'app.js'));
const CLI = argOf('cli', path.join('cli', 'ui.js'));
const INVENTORY = argOf('inventory', path.join('tools', 'toolcall-events.json'));
const WRITE = process.argv.includes('--write');
const MODES = ['plan', 'build', 'ask', 'full'];
const CONST_NAMES = ['TOOL_PARALLEL_LIMIT', 'BASH_OUTPUT_LIMIT', 'RUN_OUTPUT_BUDGET'];

const results = [];
const pass = (name, extra = '') => results.push({ ok: true, name, extra });
const fail = (name, extra = '') => results.push({ ok: false, name, extra });

// ── ölçüm ──────────────────────────────────────────────────────────────────
const src = fs.readFileSync(rel(AGENT), 'utf8');
const srcLines = src.split(/\r?\n/);
const appSrc = fs.readFileSync(rel(APP), 'utf8');
const cliSrc = fs.existsSync(rel(CLI)) ? fs.readFileSync(rel(CLI), 'utf8') : '';

function payloadKeys(lineIdx) {
  // emit('ad', { ... }) → nesnenin üst düzey anahtar adları (dengeli kapsam).
  const blob = srcLines.slice(lineIdx, Math.min(lineIdx + 40, srcLines.length)).join('\n');
  const start = blob.indexOf('{');
  if (start < 0) return [];
  let depth = 0;
  let end = blob.length;
  for (let i = start; i < blob.length; i++) {
    const ch = blob[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  const body = blob.slice(start + 1, end)
    // Yorumlar anahtar SAYILMAZ: gövdeye düşen "// B02: …" satırı sahte
    // anahtar üretiyordu (B02/B07 emit'lerinde görüldü).
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
  const keys = [];
  depth = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if ('{[('.includes(ch)) depth++;
    else if ('}])'.includes(ch)) depth--;
    else if (depth === 0) {
      const m = /^([A-Za-z_$][\w$]*)\s*:/.exec(body.slice(i));
      if (m) { keys.push(m[1]); i += m[0].length - 1; }
    }
  }
  return [...new Set(keys)];
}

function measure() {
  const events = {};
  srcLines.forEach((line, i) => {
    for (const hit of line.match(/emit\(\s*'([a-z_]+)'/g) || []) {
      const ev = hit.match(/'([a-z_]+)'/)[1];
      if (!events[ev]) events[ev] = { sites: [], keys: [] };
      events[ev].sites.push(i + 1);
    }
  });
  const outEvents = {};
  for (const ev of Object.keys(events).sort()) {
    const consumer = new RegExp("case\\s+'" + ev + "'\\s*:").test(appSrc)
      ? 'renderer'
      : cliSrc.includes("'" + ev + "'")
        ? 'cli'
        : 'none';
    outEvents[ev] = {
      consumer,
      callSites: events[ev].sites.length,
      payloadKeys: payloadKeys(events[ev].sites[0] - 1),
    };
  }

  const constants = {};
  for (const n of CONST_NAMES) {
    const m = src.match(new RegExp(`const\\s+${n}\\s*=\\s*([0-9_]+)`));
    constants[n] = m ? Number(m[1].replace(/_/g, '')) : null;
  }

  const agent = require(rel(path.join('providers', 'agent.js')));
  const inv = JSON.parse(fs.readFileSync(rel(INVENTORY), 'utf8'));
  const profiles = (inv.tools && inv.tools.profiles) || { plain: {} };
  const sets = {};
  const finishLast = {};
  for (const [pname, opts] of Object.entries(profiles)) {
    sets[pname] = {};
    for (const mode of MODES) {
      const raw = agent.toolNamesForMode(mode, opts) || [];
      sets[pname][mode] = raw.slice().sort();
      finishLast[pname + '.' + mode] = raw.length ? raw[raw.length - 1] === 'finish' : null;
    }
  }
  return { events: outEvents, constants, profiles, sets, finishLast };
}

const now = measure();

// ── --write: envanteri yeniden üret ────────────────────────────────────────
if (WRITE) {
  const inv = JSON.parse(fs.readFileSync(rel(INVENTORY), 'utf8'));
  const before = JSON.stringify({ e: inv.events, c: inv.constants, t: inv.tools.sets });
  inv.events = now.events;
  inv.constants = now.constants;
  inv.eventCount = Object.keys(now.events).length;
  inv.tools = { profiles: now.profiles, sets: now.sets, finishLast: now.finishLast };
  const after = JSON.stringify({ e: inv.events, c: inv.constants, t: inv.tools.sets });
  fs.writeFileSync(rel(INVENTORY), JSON.stringify(inv, null, 2) + '\n', 'utf8');
  console.log(before === after ? 'değişiklik yok' : 'envanter güncellendi');
  console.log(`olay ${Object.keys(now.events).length} · ${AGENT}`);
  process.exit(0);
}

// ── karşılaştırma ──────────────────────────────────────────────────────────
const inv = JSON.parse(fs.readFileSync(rel(INVENTORY), 'utf8'));
if (inv.schema !== 'toolcall-events/1') fail('envanter şeması', `beklenen toolcall-events/1, bulunan ${inv.schema}`);

// 1) olay kümesi — iki yönlü
const codeEvents = Object.keys(now.events);
const invEvents = Object.keys(inv.events || {});
const missing = codeEvents.filter((e) => !invEvents.includes(e));
const extra = invEvents.filter((e) => !codeEvents.includes(e));
if (missing.length || extra.length) {
  fail(
    'olay kümesi',
    `${codeEvents.length} kodda / ${invEvents.length} envanterde` +
      (missing.length ? ` · envanterde YOK: ${missing.join(', ')}` : '') +
      (extra.length ? ` · kodda YOK: ${extra.join(', ')}` : ''),
  );
} else {
  pass('olay kümesi', `${codeEvents.length} olay iki yönde eşit`);
}

// 2) tüketici eşlemesi — olay yayınlanıyor ama kimse dinlemiyorsa görünmez
const consumerDrift = [];
const orphans = [];
for (const ev of codeEvents) {
  const want = (inv.events || {})[ev];
  if (!want) continue;
  if (want.consumer !== now.events[ev].consumer) consumerDrift.push(`${ev}: ${want.consumer}→${now.events[ev].consumer}`);
  if (now.events[ev].consumer === 'none') orphans.push(ev);
}
if (consumerDrift.length) fail('olay tüketicisi', consumerDrift.join(' · '));
else pass('olay tüketicisi', `${codeEvents.length} olayın tüketicisi kayıtla aynı`);
// Tüketicisiz olaylar SIFIR olmak zorunda değil: bazıları yalnız tanılama/iz
// için yayınlanır (F3 defteri hepsini tüketir). Kapı, kabul edilmiş listeyi
// tutar: yeni ölü olay da, artık tüketilen ama listede kalan da kırmızıdır —
// böylece liste kendiliğinden bayatlamaz.
const allowedOrphans = (Array.isArray(inv.orphansAllowed) ? inv.orphansAllowed : []).slice().sort();
const newOrphans = orphans.filter((o) => !allowedOrphans.includes(o));
const staleAllowed = allowedOrphans.filter((o) => !orphans.includes(o));
if (newOrphans.length) fail('tüketicisiz olay', `YENİ ölü olay: ${newOrphans.join(', ')} — ya tüketici yazın ya da orphansAllowed'a gerekçesiyle ekleyin`);
else if (staleAllowed.length) fail('tüketicisiz olay', `artık tüketiliyor, kayıttan çıkarın: ${staleAllowed.join(', ')}`);
else pass('tüketicisiz olay', allowedOrphans.length ? `${allowedOrphans.length} bilinen (gerekçeli): ${allowedOrphans.join(', ')}` : 'yok');

// 3) sabitler
const constDrift = CONST_NAMES.filter((n) => inv.constants && inv.constants[n] !== now.constants[n]).map(
  (n) => `${n}: ${inv.constants[n]}→${now.constants[n]}`,
);
if (constDrift.length) fail('bütçe sabitleri', constDrift.join(' · '));
else pass('bütçe sabitleri', CONST_NAMES.map((n) => `${n}=${now.constants[n]}`).join(' '));

// 4) araç setleri — profil × mod küme eşitliği
const setDrift = [];
let compared = 0;
for (const pname of Object.keys(now.sets)) {
  for (const mode of MODES) {
    const want = ((inv.tools || {}).sets || {})[pname] && ((inv.tools || {}).sets || {})[pname][mode];
    if (!want) { setDrift.push(`${pname}.${mode}: envanterde YOK`); continue; }
    compared++;
    const a = want;
    const b = now.sets[pname][mode];
    const add = b.filter((t) => !a.includes(t));
    const del = a.filter((t) => !b.includes(t));
    if (add.length || del.length) {
      setDrift.push(`${pname}.${mode}` + (add.length ? ` +${add.join('+')}` : '') + (del.length ? ` -${del.join('-')}` : ''));
    }
  }
}
if (setDrift.length) fail('araç setleri', setDrift.join(' · '));
else pass('araç setleri', `${compared} profil×mod kümesi eşit (${MODES.map((m) => m + '=' + now.sets.plain[m].length).join(' ')})`);

// 5) finish her modda son sırada — araç listesinin sözleşmesi
const notLast = Object.entries(now.finishLast)
  .filter(([, v]) => v === false)
  .map(([k]) => k);
if (notLast.length) fail('finish son sırada', notLast.join(', '));
else pass('finish son sırada', Object.keys(now.finishLast).length + ' kümede doğrulandı');

// ── rapor ──────────────────────────────────────────────────────────────────
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
const okCount = results.filter((r) => r.ok).length;
console.log(`\n${okCount}/${results.length} geçti`);
process.exit(okCount === results.length ? 0 : 1);
