#!/usr/bin/env node
// A09 — kademe koşucusu.
//
//   node tools/ci-tier.mjs <fast|nightly|package|live|manual> [--dry] [--json]
//                          [--verbose] [--timeout=<ms>]
//                          [--yes-live] [--yes-package] [--yes-manual]
//
// GÜVENLİK:
//   · Betikleri SIRAYLA, kendi çocuk sürecinde koşar; her betiğin kendi
//     zaman aşımı vardır. Zaman aşımında YALNIZ o çocuk öldürülür
//     (child.kill); taskkill/Stop-Process ya da ada göre süreç öldürme YOKTUR.
//     reMona.exe/electron süreçlerine dokunulmaz.
//   · live kademesi --yes-live, package --yes-package, manual --yes-manual
//     olmadan çalışmaz (canlı sağlayıcı para harcayabilir; manual masaüstünü
//     kullanır, süreç ağacı öldürebilir).
//   · Karantinadaki (knownFailing) betiklerin kırmızısı kademeyi düşürmez ama
//     GÖRÜNÜR kalır; beklenmedik şekilde geçerlerse "KARANTİNA GEÇTİ" basılır.
//
// KRİTİK GÖRÜNÜRLÜĞÜ: Kademe bitiminde her kritik denetim için sonuç yazılır.
// Bu kademede olmayan kritikler "ATLANDI" satırıyla, yürütülemeyen/başarısız
// olanlar "EKSİK KRİTİK" satırıyla gösterilir ve çıkış kodu 1 olur. Manifestte
// hiç kaydı olmayan package.json check:* betikleri de "EKSİK KAYIT" olarak
// görünür (yeni kritik bir denetim sessizce atlanmasın).
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..');
const pkgPath = path.join(desktop, 'package.json');
const manifestPath = path.join(desktop, 'tools', 'ci-tiers.json');

const TIERS = ['fast', 'nightly', 'package', 'live', 'manual'];
const DEFAULT_TIMEOUT = { fast: 60000, nightly: 300000, package: 900000, live: 300000, manual: 300000 };
const GUARDS = { live: '--yes-live', package: '--yes-package', manual: '--yes-manual' };
const GUARD_TEXT = {
  live: 'canlı kademe gerçek uygulama/CDP/sağlayıcı ister; para harcayabilir',
  package: 'paket kademesi derlenmiş dist/win-unpacked ister',
  manual: 'manual kademe masaüstünü kullanır ve kendi başlattığı süreç ağaçlarını öldürür',
};

const argv = process.argv.slice(2);
const tier = argv[0];
const flags = new Set(argv.filter((a) => a.startsWith('--') && !a.startsWith('--timeout=')));
const timeoutArg = argv.find((a) => a.startsWith('--timeout='));
const dry = flags.has('--dry');
const json = flags.has('--json');
const verbose = flags.has('--verbose');

if (!tier || !TIERS.includes(tier)) {
  console.error('kullanım: node tools/ci-tier.mjs <' + TIERS.join('|') + '> [--dry] [--json] [--verbose] [--timeout=<ms>]');
  console.error('         live için --yes-live · package için --yes-package · manual için --yes-manual');
  process.exit(2);
}

const timeout = timeoutArg ? Number(timeoutArg.slice('--timeout='.length)) : DEFAULT_TIMEOUT[tier];
if (!Number.isFinite(timeout) || timeout <= 0) {
  console.error('geçersiz --timeout: ' + timeoutArg);
  process.exit(2);
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (e) {
  console.error('manifest okunamadı: tools/ci-tiers.json — ' + e.message);
  process.exit(2);
}
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

const entries = Array.isArray(manifest.checks) ? manifest.checks : [];
const byName = new Map(entries.map((e) => [e.name, e]));
const scriptChecks = Object.keys(pkg.scripts || {}).filter((k) => k.startsWith('check:')).sort();
const tierEntries = entries.filter((e) => e.tier === tier).sort((a, b) => a.name.localeCompare(b.name, 'en'));
const criticalAll = entries.filter((e) => e.critical === true);
const tierCritical = tierEntries.filter((e) => e.critical === true);
const skippedCritical = criticalAll.filter((e) => e.tier !== tier);
const missingRegistrations = scriptChecks.filter((n) => !byName.has(n));
const staleEntries = tierEntries.filter((e) => !scriptChecks.includes(e.name) && !e.bootstrap);

// package.json komutunu tek gerçek kaynak olarak çöz; bootstrap kaydı için
// dosyayı doğrudan çalıştır.
function commandFor(entry) {
  const cmd = scriptChecks.includes(entry.name) ? String(pkg.scripts[entry.name] || '').trim() : '';
  const m = /^node\s+(tools\/[\w.\-/]+\.(?:mjs|cjs))(?:\s+(.*))?$/.exec(cmd);
  if (m) return { file: m[1], args: (m[2] || '').split(/\s+/).filter(Boolean) };
  if (!cmd && entry.bootstrap && entry.file) return { file: entry.file, args: [] };
  return null;
}

const measuredSum = tierEntries.reduce((s, e) => s + (typeof e.measuredMs === 'number' ? e.measuredMs : 0), 0);
const owners = {};
for (const e of tierEntries) owners[e.owner] = (owners[e.owner] || 0) + 1;
const quarantined = tierEntries.filter((e) => e.quarantine === true);

function planLines() {
  const lines = [];
  lines.push('KADEME: ' + tier + ' · ' + tierEntries.length + ' denetim · ölçülen ' + measuredSum + ' / ' + (tier === 'fast' ? manifest.budgets.fast.targetMs : manifest.budgets[tier] ? manifest.budgets[tier].targetMs : '—') + ' ms · zaman aşımı ' + timeout + ' ms');
  lines.push('SAHİPLER: ' + Object.entries(owners).sort((a, b) => b[1] - a[1]).map(([r, n]) => r + ' ' + n).join(' · '));
  lines.push('KRİTİK (' + tierCritical.length + '): ' + (tierCritical.map((e) => e.name).join(', ') || 'yok'));
  lines.push('ATLANAN KRİTİK (' + skippedCritical.length + '): ' + (skippedCritical.map((e) => e.name + ' (' + e.tier + ')').join(', ') || 'yok'));
  lines.push('KARANTİNA (' + quarantined.length + '): ' + (quarantined.map((e) => e.name).join(', ') || 'yok'));
  if (missingRegistrations.length) lines.push('EKSİK KAYIT: ' + missingRegistrations.join(', ') + ' — manifestte yok');
  if (staleEntries.length) lines.push('BAYAT KAYIT: ' + staleEntries.map((e) => e.name).join(', '));
  if (verbose) {
    lines.push('PLAN:');
    for (const e of tierEntries) {
      lines.push('  ' + e.name + '  ' + (typeof e.measuredMs === 'number' ? e.measuredMs + ' ms' : 'ölçümsüz') + '  ' + e.owner + (e.quarantine ? '  KARANTİNA' : '') + (e.critical ? '  KRİTİK' : ''));
    }
  } else {
    lines.push('PLAN:');
    const byOwner = {};
    for (const e of tierEntries) (byOwner[e.owner] ||= []).push(e.name);
    for (const [owner, names] of Object.entries(byOwner).sort((a, b) => a[0].localeCompare(b[0], 'tr'))) {
      lines.push('  ' + owner + ': ' + names.join(' '));
    }
  }
  return lines;
}

function baseResult() {
  return {
    tier, dry, timeout, total: tierEntries.length,
    pass: 0, fail: 0, timeoutCount: 0, knownFail: 0, knownPass: 0,
    missingRegistrations, staleEntries: staleEntries.map((e) => e.name),
    missingCritical: [], skippedCritical: skippedCritical.map((e) => ({ name: e.name, tier: e.tier })),
    results: [],
  };
}

if (dry) {
  if (json) {
    console.log(JSON.stringify({ ...baseResult(), plan: tierEntries.map((e) => ({ name: e.name, file: e.file, owner: e.owner, critical: !!e.critical, quarantine: !!e.quarantine, measuredMs: e.measuredMs ?? null, tier: e.tier })) }, null, 2));
  } else {
    console.log(planLines().join('\n'));
  }
  // Kuru koşuda da kapsam sorunu görünür ve kırmızıdır.
  process.exit(missingRegistrations.length || staleEntries.length ? 1 : 0);
}

if (GUARDS[tier] && !flags.has(GUARDS[tier])) {
  console.error('REDDEDİLDİ: ' + tier + ' kademesi ' + GUARDS[tier] + ' ister — ' + GUARD_TEXT[tier]);
  console.error('Planı görmek için: node tools/ci-tier.mjs ' + tier + ' --dry');
  process.exit(2);
}

function runOne(entry) {
  return new Promise((resolve) => {
    const cmd = commandFor(entry);
    const started = Date.now();
    if (!cmd) {
      resolve({ name: entry.name, status: 'missing-command', ms: 0, output: 'package.json komutu çözümlenemedi' });
      return;
    }
    const abs = path.join(desktop, cmd.file);
    if (!fs.existsSync(abs)) {
      resolve({ name: entry.name, status: 'missing-file', ms: 0, output: cmd.file + ' diskte yok' });
      return;
    }
    let done = false;
    const finish = (status, code, output) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ name: entry.name, status, code, ms: Date.now() - started, output });
    };
    const child = spawn(process.execPath, [abs, ...cmd.args], {
      cwd: desktop,
      env: { ...process.env, CI: '1' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const cap = (s) => (s.length > 40000 ? s.slice(-40000) : s);
    child.stdout.on('data', (d) => { out = cap(out + d.toString()); });
    child.stderr.on('data', (d) => { err = cap(err + d.toString()); });
    child.on('error', (e) => finish('spawn-error', null, String(e.message || e)));
    child.on('close', (code) => finish(code === 0 ? 'pass' : 'fail', code, out + err));
    // Yalnız bu çocuk; süreç ağacı ya da başka uygulama öldürülmez.
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* zaten ölmüş */ }
      finish('timeout', null, out + err);
    }, timeout);
  });
}

function tail(text, lines = 10) {
  const all = String(text || '').split(/\r?\n/).filter(Boolean);
  return all.slice(-lines).map((l) => '      ' + l.slice(0, 240)).join('\n');
}

const summary = baseResult();
const say = (line) => { if (!json) console.log(line); };
say('KADEME ' + tier + ' · ' + tierEntries.length + ' denetim · zaman aşımı ' + timeout + ' ms');
if (missingRegistrations.length) say('EKSİK KAYIT: ' + missingRegistrations.join(', '));
for (const e of tierEntries) {
  const r = await runOne(e);
  summary.results.push({ name: e.name, status: r.status, ms: r.ms, critical: !!e.critical, quarantined: !!e.quarantine });
  const ms = String(r.ms).padStart(6) + ' ms';
  const known = e.quarantine === true;
  if (r.status === 'pass') {
    if (known) {
      summary.knownPass++;
      say('KARANTİNA GEÇTİ  ' + e.name.padEnd(30) + ms + '  — knownFailing listesinden çıkarılabilir');
    } else {
      summary.pass++;
      say('PASS             ' + e.name.padEnd(30) + ms);
    }
  } else if (known && r.status !== 'missing-file' && r.status !== 'missing-command' && r.status !== 'spawn-error') {
    summary.knownFail++;
    const label = r.status === 'timeout' ? 'BİLİNEN ZAMAN AŞIMI' : 'BİLİNEN BAŞARISIZ ';
    say(label + ' ' + e.name.padEnd(30) + ms + '  — karantina: kademeyi düşürmez');
  } else {
    if (r.status === 'timeout') summary.timeoutCount++; else summary.fail++;
    const label = r.status === 'timeout' ? 'ZAMAN AŞIMI' : r.status === 'missing-file' ? 'DOSYA YOK' : r.status === 'missing-command' ? 'KOMUT YOK' : r.status === 'spawn-error' ? 'BAŞLATILAMADI' : 'FAIL';
    say(label.padEnd(17) + e.name.padEnd(30) + ms);
    if (r.output) say(tail(r.output));
  }
  if (e.critical === true && r.status !== 'pass') summary.missingCritical.push({ name: e.name, status: r.status });
}

// ---- kritik görünürlüğü ----
say('\nKRİTİK: ' + tierCritical.length + ' denetim bu kademede');
for (const e of tierCritical) {
  const r = summary.results.find((x) => x.name === e.name);
  const mark = !r ? '✗ çalışmadı' : r.status === 'pass' ? '✓ geçti' : '✗ ' + r.status;
  say('  ' + mark + '  ' + e.name + (e.quarantine ? '  (karantina)' : ''));
}
if (skippedCritical.length) {
  say('KRİTİK ATLANDI — başka kademede (' + skippedCritical.length + '):');
  for (const e of skippedCritical) say('  → ATLANDI  ' + e.name + ' (' + e.tier + ' kademesinde)');
}
if (missingRegistrations.length) {
  say('EKSİK KAYIT — manifestte yok (' + missingRegistrations.length + '):');
  for (const n of missingRegistrations) say('  ✗ EKSİK KRİTİK OLABİLİR: ' + n + ' — tools/ci-tiers.json\'a ekleyin');
}
if (summary.missingCritical.length) {
  for (const m of summary.missingCritical) say('  ✗ EKSİK KRİTİK: ' + m.name + ' — ' + m.status);
}
const runtimeProblems = summary.fail + summary.timeoutCount + summary.missingCritical.length + missingRegistrations.length;
const knownNote = summary.knownFail + summary.knownPass ? ' · ' + summary.knownFail + ' bilinen kırmızı, ' + summary.knownPass + ' karantina geçti' : '';
say('\nÖZET ' + tier + ': ' + summary.pass + ' geçti · ' + summary.fail + ' başarısız · ' + summary.timeoutCount + ' zaman aşımı' + knownNote + ' · ' + (summary.pass + summary.fail + summary.timeoutCount + summary.knownFail + summary.knownPass) + '/' + tierEntries.length + ' koşuldu');
say('SONUÇ: ' + (runtimeProblems ? 'BAŞARISIZ — ' + runtimeProblems + ' sorun' : 'GEÇTİ'));
if (json) console.log(JSON.stringify(summary, null, 2));
process.exit(runtimeProblems ? 1 : 0);
