#!/usr/bin/env node
// reMona — özellik bayrakları / bellek modu / tarayıcı politikası kapısı (Faz 8).
//
// KAPSAM:
//   1) bayrak normalizasyonu: yalnız boolean, tanımsız bayrak YOK SAYILIR ve
//      `unknown` listesinde DÖNER (sessiz yutma yok), varsayılanlar KAPALI
//   2) bayrak dosyası bozuk/eksikse çökmez, varsayılana döner
//   3) bellek modu: full | session | off — araç görünürlüğü ve yazma hedefi
//   4) tarayıcı politikası: onay modu kümesi, CDP/webmcp varsayılanı KAPALI,
//      kurumsal kilit
//   5) kablolama: agent.js bayrakları okur, bellek aracı moda uyar, koşu
//      bağlamı memoryMode/browserPolicy taşır, şema kapalı aracı sunmaz
//
// NEGATİF TEST: bilinmeyen bayrağı sessizce yutan, varsayılanı AÇIK yapan,
// `off` modunda belleği yine sunan ya da kurumsal kilidi yok sayan uygulama
// bu kapıyı DÜŞÜRÜR.
//
// Kullanım: node tools/flags-check.mjs

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const F = require(path.join(appDir, 'providers', 'flags.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });

const src = (rel) => fs.readFileSync(path.join(appDir, rel), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-flags-'));

// ── 1. bayraklar ────────────────────────────────────────────────────────────

{
  const defs = F.flagDefaults();
  // Sözleşme: bayraklar KILL-SWITCH'tir. Yaşayan yetenekler (dosya izleme,
  // guardian, dallandırma…) AÇIK doğar — kapalı doğurup onları kapatmak
  // kullanıcının çalışan bir özelliğini sessizce almak olurdu. YENİ/deneysel
  // yetenekler (eklenti paylaşımı, uzak beceri) KAPALI doğar.
  check('bayrak: her varsayılan boolean', Object.values(defs).every((v) => typeof v === 'boolean'), JSON.stringify(defs));
  check('bayrak: deneysel bayraklar KAPALI doğar',
    defs.pluginShare === false && defs.remoteSkills === false,
    JSON.stringify({ pluginShare: defs.pluginShare, remoteSkills: defs.remoteSkills }));
  check('bayrak: yaşayan yetenek bayrakları AÇIK doğar',
    defs.fswatch === true && defs.guardian === true && defs.forkChat === true,
    JSON.stringify({ fswatch: defs.fswatch, guardian: defs.guardian, forkChat: defs.forkChat }));
  check('bayrak: tanımlı liste dolu', Array.isArray(F.listFlags()) && F.listFlags().length >= 3, F.listFlags().length);

  const n = F.normalizeFlags({ flags: { fswatch: true, reviewMode: 'evet', yok: true } });
  check('bayrak: true kabul', n.values.fswatch === true);
  check('bayrak: boolean olmayan YOK SAYILIR (varsayılan korunur)',
    n.values.reviewMode === defs.reviewMode, `${n.values.reviewMode} / varsayılan ${defs.reviewMode}`);
  check('bayrak: boolean olmayan coerced listesinde', n.coerced.indexOf('reviewMode') >= 0, n.coerced.join(','));
  check('bayrak: tanımsız bayrak unknown listesinde', n.unknown.includes('yok'), n.unknown.join(','));
  check('bayrak: tanımsız bayrak değere GİRMEZ', !('yok' in n.values));

  const empty = F.normalizeFlags(null);
  check('bayrak: boş girdi varsayılana döner',
    JSON.stringify(empty.values) === JSON.stringify(defs) && empty.unknown.length === 0);
  const junk = F.normalizeFlags('bozuk');
  check('bayrak: bozuk girdi çökmez', junk.values && typeof junk.values === 'object');
}

{
  const ws = path.join(tmp, 'ws1');
  fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.remona', 'flags.json'), JSON.stringify({ flags: { fswatch: true, uydurma: true } }));
  const r = F.readFlags(ws);
  check('bayrak: dosyadan okunur', r.values.fswatch === true, JSON.stringify(r.values));
  check('bayrak: dosyadaki uydurma bayrak raporlanır', r.unknown.includes('uydurma'), r.unknown.join(','));
  check('bayrak: flagEnabled doğru cevap',
    F.flagEnabled(ws, 'fswatch') === true && F.flagEnabled(ws, 'pluginShare') === false);

  const wsBad = path.join(tmp, 'ws2');
  fs.mkdirSync(path.join(wsBad, '.remona'), { recursive: true });
  fs.writeFileSync(path.join(wsBad, '.remona', 'flags.json'), '{bozuk json');
  const rb = F.readFlags(wsBad);
  check('bayrak: bozuk dosya varsayılana döner',
    JSON.stringify(rb.values) === JSON.stringify(F.flagDefaults()));
}

// ── 2. bellek modu ──────────────────────────────────────────────────────────

{
  check('bellek: geçerli modlar', F.MEMORY_MODES.join(',') === 'full,session,off', F.MEMORY_MODES.join(','));
  check('bellek: bilinmeyen mod → full', F.normalizeMemoryMode('abc') === 'full', F.normalizeMemoryMode('abc'));
  check('bellek: boş mod → full', F.normalizeMemoryMode('') === 'full');
  check('bellek: büyük harf normalleşir', F.normalizeMemoryMode('SESSION') === 'session');
  check('bellek: off → araç GÖRÜNMEZ', F.memoryToolVisible('off') === false);
  check('bellek: session → araç görünür', F.memoryToolVisible('session') === true);
  check('bellek: off → hedef none', F.memoryTarget('off') === 'none');
  check('bellek: session → hedef session', F.memoryTarget('session') === 'session');
  check('bellek: full → hedef disk', F.memoryTarget('full') === 'disk');
}

// ── 3. tarayıcı politikası ──────────────────────────────────────────────────

{
  const d = F.normalizeBrowserPolicy(null);
  check('tarayıcı: onay varsayılanı ask', d.approvalMode === 'ask', d.approvalMode);
  check('tarayıcı: CDP varsayılanı KAPALI', d.fullCdpAccess === false);
  check('tarayıcı: webmcp varsayılanı KAPALI', d.webmcp === false);
  check('tarayıcı: geçersiz onay modu ask olur', F.normalizeBrowserPolicy({ approvalMode: 'hersey' }).approvalMode === 'ask');
  check('tarayıcı: geçerli onay modu korunur', F.normalizeBrowserPolicy({ approvalMode: 'never' }).approvalMode === 'never');

  const ws = path.join(tmp, 'ws3');
  fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.remona', 'browser.json'), JSON.stringify({ approvalMode: 'auto', enterpriseLock: true, fullCdpAccess: true }));
  const p = F.readBrowserPolicy(ws);
  check('tarayıcı: dosyadan okunur', p.approvalMode === 'auto' && p.fullCdpAccess === true, JSON.stringify(p));
  check('tarayıcı: kurumsal kilit okunur', F.browserControlsLocked(ws) === true);
  const wsNo = path.join(tmp, 'ws4');
  fs.mkdirSync(wsNo, { recursive: true });
  check('tarayıcı: kilit yoksa serbest', F.browserControlsLocked(wsNo) === false);
}

// ── 4. kablolama ────────────────────────────────────────────────────────────

{
  const agent = src('providers/agent.js');
  check('kablolama: agent bayrak katmanını yükler', /const flagsLib = require\('\.\/flags'\)/.test(agent));
  check('kablolama: koşu bayrakları okur', /flagsLib\.readFlags\(sandbox\.root\)/.test(agent));
  check('kablolama: bellek modu istekten/ayardan gelir', /request\.memory_mode != null \? request\.memory_mode : flagsCfg\.values\.memory_mode/.test(agent));
  check('kablolama: bilinmeyen bayrak günlüğe düşer', /bilinmeyen bayrak\(lar\) yok sayıldı/.test(agent));
  check('kablolama: tarayıcı politikası koşuda okunur', /flagsLib\.readBrowserPolicy\(sandbox\.root\)/.test(agent));
  check('kablolama: bellek aracı moda uyar', /flagsLib\.memoryTarget\(ctx\.memoryMode\)/.test(agent));
  check('kablolama: kapalı bellek okuma/yazmayı reddeder', /Bellek kapalı \(memory_mode=off\)/.test(agent));
  check('kablolama: oturum belleği DİSKE yazmaz', /memory_mode=session\): içerik DİSKE YAZILMAZ/.test(agent));
  check('kablolama: şema kapalı aracı sunmaz', /flagsLib\.memoryToolVisible\(opts\.memoryMode\)/.test(agent));
  check('kablolama: koşu bağlamı memoryMode taşır', /memoryMode,\n\s+browserPolicy,/.test(agent));
}

// ── rapor ───────────────────────────────────────────────────────────────────

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
