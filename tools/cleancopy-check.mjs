#!/usr/bin/env node
// C07 — TEMİZ KOPYADA DOĞRULA denetimi (Electron'suz, ağsız, model çağrısız).
//
// Plan kabulü (REMONA-PLAN.md §11 C07): "Aynı yamayı yeni çalışma alanına
// uygulayıp yalnız izinli kontrolleri çalıştırır. Uyumsuz ortam açık sonuç
// verir."
//
// NE ÖLÇER:
//  1. YAMA TEMİZ KOPYAYA UYGULANIR — koşu defterindeki write_file/patch
//     çağrıları taze kopyaya yeniden oynatılır; README yaması tutar.
//  2. KİRLİ KULLANICI DÜZENLEMESİ TAŞINMAZ — özgün çalışma alanında koşudan
//     sonra yapılmış düzenleme kopyada GÖRÜNMEZ (içerik iddiası); koşunun
//     kendi sürümü görünür.
//  3. ORTAM UYUMSUZLUĞU AÇIK — eksik dosya/araç/sürüm `environment_mismatch`
//     nedenleriyle döner; hiçbir komut koşmaz, kanıt üretilmez.
//  4. YALNIZ İZİNLİ KOMUTLAR — sahte çalıştırıcı yalnız verilen listeyi görür;
//     test kimliği (tests/x.js::ad) KOMUTA ÇEVRİLMEZ (`not_a_command`).
//  5. KANIT — dört kapsam özeti (kaynak/yama/test/ortam) ve `valid` durumlu
//     C02 kayıtları üretilir; kayıt `evidence.validate` ile yeniden doğrulanır.
//  6. KARARLILIK — iki koşu aynı sonucu verir; geçici kopya silinir.
//  7. ÖZGÜN ÇALIŞMA ALANI DEĞİŞMEZ — her senaryodan önce/sonra dosya ağacı
//     SHA-256 fotoğrafı BAYT AYNI kalır.
//  8. CLI — `remona verify <runId> --command … --json` uçtan uca çalışır.
//
// Kullanım: node tools/cleancopy-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');

const VC = require(path.join(appDir, 'providers', 'verify-clean.js'));
const E = require(path.join(appDir, 'providers', 'evidence.js'));
const RE = require(path.join(appDir, 'providers', 'run-events.js'));

let pass = 0;
const fails = [];
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}`); return; }
  fails.push(name);
  console.log(`FAIL ${name}${detail ? ' — ' + String(detail).slice(0, 600) : ''}`);
};
const section = (t) => console.log(`— ${t} —`);

// Senaryo tablosu (son raporda "değişiklik → sonuç → özgün alan korundu mu").
const scenarios = [];
const scenario = (change, result, untouched) => scenarios.push({ change, result, untouched });

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// snapshotTree — çalışma alanının dosya listesi + içerik özetleri. `.remona`
// DAHİL: defter/anlık görüntü de salt okunmalıdır.
function snapshotTree(root, rel = '', out = {}) {
  let entries = [];
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? rel + '/' + e.name : e.name;
    const abs = path.join(root, r);
    if (e.isDirectory()) snapshotTree(root, r, out);
    else if (e.isFile()) out[r] = sha256(fs.readFileSync(abs));
  }
  return out;
}
const sameTree = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── geçici alan ────────────────────────────────────────────────────────────
const scratchBase = path.join(os.tmpdir(), 'remona-plan-C07');
fs.mkdirSync(scratchBase, { recursive: true });
const TMP = fs.mkdtempSync(path.join(scratchBase, 'run-'));
const WS = path.join(TMP, 'ws');
const WS2 = path.join(TMP, 'ws-acik');
const USER_ROOT = path.join(TMP, 'user-data');

const RUN_ID = 'run-c07';
const CHAT_ID = 'sohbet-c07';
const OLD_APP = 'export const value = 1;\n';
const NEW_APP = 'export const value = 2;\n';
const DIRTY_APP = 'KULLANICI KİRLİ DÜZENLEMESİ — kopyaya taşınmamalı\n';
const OLD_README = 'Eski başlık\nikinci satır\n';
const DIRTY_README = 'KULLANICI README KİRLİ — yama bunu görmemeli\n';
const NEW_README = 'Yeni başlık\nikinci satır\n';

function writeFixture(root, readme) {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'app.js'), OLD_APP, 'utf8');
  fs.writeFileSync(path.join(root, 'src', 'keep.txt'), 'kullanıcı dosyası\n', 'utf8');
  fs.writeFileSync(path.join(root, 'README.md'), readme, 'utf8');
  // Gerçek ama küçük kontrol: içerik doğruysa 1 test geçer. Ağ yoktur.
  fs.writeFileSync(path.join(root, 'tests', 'run.js'), [
    "'use strict';",
    "const fs = require('fs');",
    "const t = fs.readFileSync('src/app.js', 'utf8');",
    "const ok = t.includes('value = 2');",
    "console.log('ℹ tests 1');",
    "console.log('ℹ pass ' + (ok ? 1 : 0));",
    "console.log('ℹ fail ' + (ok ? 0 : 1));",
    "process.exit(ok ? 0 : 1);",
  ].join('\n'), 'utf8');
}

writeFixture(WS, OLD_README);
writeFixture(WS2, OLD_README);

// ── koşu defteri + anlık görüntü (GERÇEK dosyalar; readRun varsayılanı) ─────
const ledger = RE.createLedger({ root: WS, chatId: CHAT_ID, runId: RUN_ID, now: () => 1 });
ledger.emit('tool_call', {
  id: 't1',
  name: 'write_file',
  arguments: JSON.stringify({ path: 'src/app.js', content: NEW_APP }),
});
ledger.emit('tool_result', { id: 't1', is_error: false });
ledger.emit('tool_call', {
  id: 't2',
  name: 'patch',
  arguments: JSON.stringify({
    patch_text: '*** Begin Patch\n*** Update File: README.md\n@@\n-Eski başlık\n+Yeni başlık\n*** End Patch\n',
  }),
});
ledger.emit('tool_result', { id: 't2', is_error: false });
ledger.emit('tool_call', {
  id: 't3',
  name: 'write_file',
  arguments: JSON.stringify({ path: 'src/new.js', content: 'yeni dosya\n' }),
});
ledger.emit('tool_result', { id: 't3', is_error: false });
ledger.emit('criteria', {
  criteriaVersion: 'cv1-test',
  criteria: [{ criterionId: 'K1', required: true, kind: 'needs-live-run', testRef: 'node tests/run.js', reviewer: 'Kalite', version: 1 }],
  retiredIds: [],
});
ledger.emit('criteria_scope', { criteriaVersion: 'cv1-test', testPaths: ['tests/run.js'], sourcePaths: ['src/app.js'], patchPaths: ['README.md'] });
ledger.emit('done', { reason: 'finished', files_changed: ['src/app.js', 'README.md', 'src/new.js'] });

const snapDir = path.join(WS, '.remona', 'snapshots', CHAT_ID);
fs.mkdirSync(snapDir, { recursive: true });
fs.writeFileSync(path.join(snapDir, RUN_ID + '.json'), JSON.stringify({
  version: 1,
  chatId: CHAT_ID,
  turnId: RUN_ID,
  at: 1,
  // Koşu ÖNCESİ içerikler: kopya buradan başlar, sonra yama yeniden uygulanır.
  files: { 'src/app.js': OLD_APP, 'README.md': OLD_README, 'src/new.js': null },
}), 'utf8');

// Kullanıcı koşudan SONRA iki dosyayı kirletir: ikisi de kopyaya taşınmamalı.
fs.writeFileSync(path.join(WS, 'src', 'app.js'), DIRTY_APP, 'utf8');
fs.writeFileSync(path.join(WS, 'README.md'), DIRTY_README, 'utf8');

const BEFORE = snapshotTree(WS);
let wsUntouched = true;

// ═══ 1) koşu yaması + kirli düzenleme ═════════════════════════════════════
section('1) koşu yaması taze kopyaya uygulanır, kirli düzenleme taşınmaz');
const r1 = VC.verifyClean({
  workspace: WS,
  runId: RUN_ID,
  chatId: CHAT_ID,
  keep: true,
  tmpdir: TMP,
  require: {
    files: ['src/app.js', 'README.md', 'src/new.js', 'tests/run.js'],
    tools: ['node'],
    environment: { platform: process.platform },
  },
});

check('koşu: rapor yeşil (ok)', r1.ok === true, r1.reason + ' · ' + JSON.stringify(r1.environment.mismatches));
check('koşu: ortam uyumlu', r1.environment.mismatches.length === 0 && /^env1-/.test(r1.environment.digest), JSON.stringify(r1.environment.mismatches));
check('koşu: tek izinli kontrol koştu', r1.results.length === 1 && r1.results[0].command === 'node tests/run.js', JSON.stringify(r1.results));
check('koşu: kontrol geçti (çıkış 0 + test kanıtı)',
  r1.results[0] && r1.results[0].exitCode === 0
  && r1.results[0].testResult && r1.results[0].testResult.evidence === 'pass', JSON.stringify(r1.results[0]));
check('koşu: defterdeki 3 değişiklik listelendi',
  JSON.stringify(r1.changes.files) === JSON.stringify(['README.md', 'src/app.js', 'src/new.js']), JSON.stringify(r1.changes.files));
check('koşu: yeniden kurulamayan değişiklik yok', r1.changes.unreconstructed.length === 0 && r1.changes.errors.length === 0,
  JSON.stringify({ e: r1.changes.errors, u: r1.changes.unreconstructed }));

const copyApp = fs.readFileSync(path.join(r1.workspace.copy, 'src', 'app.js'), 'utf8');
const copyReadme = fs.readFileSync(path.join(r1.workspace.copy, 'README.md'), 'utf8');
const copyNew = fs.readFileSync(path.join(r1.workspace.copy, 'src', 'new.js'), 'utf8');
check('kopya: write_file koşunun sürümünü taşır (kirli düzenleme DEĞİL)', copyApp === NEW_APP, JSON.stringify(copyApp));
check('kopya: yama temiz tabana uygulandı (kirli README değil)', copyReadme === NEW_README, JSON.stringify(copyReadme));
check('kopya: koşunun yeni dosyası var', copyNew === 'yeni dosya\n', JSON.stringify(copyNew));
check('kopya: dokunulmayan dosya aynen kopyalandı',
  fs.readFileSync(path.join(r1.workspace.copy, 'src', 'keep.txt'), 'utf8') === 'kullanıcı dosyası\n');
check('kopya: --keep korur', r1.workspace.kept === true && fs.existsSync(r1.workspace.copy));

// Kanıt: dört özet + doğrulanabilir kayıt
const ev1 = r1.evidence[0];
check('kanıt: tek kayıt üretildi', r1.evidence.length === 1 && !!ev1, JSON.stringify(r1.evidence));
check('kanıt: dört kapsam özeti dolu',
  !!ev1 && /^src1-/.test(ev1.sourceHash) && /^patch1-/.test(ev1.patchHash)
  && /^env1-/.test(ev1.environmentHash) && /^test1-/.test(ev1.testHash),
  JSON.stringify(ev1));
check('kanıt: kayıt yeniden doğrulanır (tahrif yok)', !!ev1 && E.validate(ev1).ok === true, ev1 && E.validate(ev1).error);
const cmp1 = ev1 ? E.compare(ev1, {
  sourceHash: ev1.sourceHash, patchHash: ev1.patchHash,
  environmentHash: ev1.environmentHash, testHash: ev1.testHash,
}) : { ok: false };
check('kanıt: güncel kapsamla durum valid', cmp1.ok === true && cmp1.status === 'valid', JSON.stringify(cmp1));
check('kanıt: sonuç kaydı passed + ölçüt bağlı',
  !!ev1 && ev1.result === 'passed' && ev1.criterionId === 'K1' && r1.results[0].evidenceStatus === 'valid',
  JSON.stringify(ev1));

wsUntouched = sameTree(BEFORE, snapshotTree(WS));
check('özgün çalışma alanı: koşudan sonra DEĞİŞMEDİ', wsUntouched);
scenario('koşu yaması (write+patch) taze kopyaya uygulandı', 'ok · kanıt valid', wsUntouched ? 'evet' : 'HAYIR');

// ═══ 2) kararlılık + temizlik ════════════════════════════════════════════
section('2) iki koşu aynı sonucu verir; geçici kopya silinir');
const before2 = snapshotTree(WS);
const baseInput = {
  workspace: WS,
  runId: RUN_ID,
  chatId: CHAT_ID,
  tmpdir: TMP,
  require: { files: ['src/app.js', 'README.md', 'src/new.js', 'tests/run.js'], tools: ['node'] },
};
const r2a = VC.verifyClean(baseInput);
const r2b = VC.verifyClean(baseInput);
const pick = (r) => JSON.stringify({
  ok: r.ok,
  reason: r.reason,
  environment: r.environment,
  changes: {
    files: r.changes.files, applied: r.changes.applied,
    errors: r.changes.errors, unreconstructed: r.changes.unreconstructed,
  },
  results: r.results,
  evidence: r.evidence,
});
check('kararlılık: aynı girdi aynı sonuç', pick(r2a) === pick(r2b));
check('temizlik: geçici kopya silindi', r2a.workspace.cleaned === true && fs.existsSync(r2a.workspace.copy) === false,
  r2a.workspace.copy);
check('temizlik: iki koşunun geçici yolu ayrı', r2a.workspace.copy !== r2b.workspace.copy);
wsUntouched = wsUntouched && sameTree(before2, snapshotTree(WS));
scenario('aynı doğrulama iki kez', 'aynı sonuç', sameTree(before2, snapshotTree(WS)) ? 'evet' : 'HAYIR');

// ═══ 3) yalnız izinli komutlar ═══════════════════════════════════════════
section('3) yalnız izinli komutlar koşar; test kimliği komuta çevrilmez');
const seen = [];
const fakeRunner = (cmd) => {
  seen.push(cmd);
  return { status: 0, stdout: 'ℹ tests 1\nℹ pass 1\nℹ fail 0\n', stderr: '' };
};
const allowed = ['node tests/run.js', 'node araclar/ek-kontrol.js'];
const r3 = VC.verifyClean({
  workspace: WS,
  runId: RUN_ID,
  chatId: CHAT_ID,
  commands: allowed,
  tmpdir: TMP,
}, { runCommand: fakeRunner });
check('komut: yalnız verilen liste koştu',
  JSON.stringify(seen) === JSON.stringify(allowed.slice().sort()), JSON.stringify(seen));
check('komut: raporda iki kontrol var',
  r3.results.length === 2 && r3.results.every((r) => r.exitCode === 0), JSON.stringify(r3.results));

const seen2 = [];
const criteriaMeta = {
  criteria: {
    criteria: [
      { criterionId: 'K1', required: true, kind: 'needs-live-run', testRef: 'node tests/run.js', version: 1 },
      { criterionId: 'H1', required: true, kind: 'hidden-test', testRef: 'tests/run.js::bir-kontrol', version: 1 },
    ],
  },
};
const r3b = VC.verifyClean({
  workspace: WS,
  changes: [{ path: 'src/app.js', content: NEW_APP }],
  meta: criteriaMeta,
  tmpdir: TMP,
}, { runCommand: (cmd) => { seen2.push(cmd); return { status: 0, stdout: 'ℹ tests 1\nℹ pass 1\nℹ fail 0\n' }; } });
const skippedH1 = r3b.results.find((r) => r.criterionId === 'H1');
check('komut: test kimliği KOMUT sayılmadı (not_a_command)',
  !!skippedH1 && skippedH1.skipped === true && skippedH1.reason === 'not_a_command', JSON.stringify(skippedH1));
check('komut: yalnız komut olabilen testRef koştu',
  JSON.stringify(seen2) === JSON.stringify(['node tests/run.js']), JSON.stringify(seen2));
check('komut: atlanan zorunlu ölçüt raporu yeşile çeviremez',
  r3b.ok === false && r3b.reason === 'incomplete', r3b.reason);
scenario('test kimliği testRef (`tests/x.js::ad`)', 'not_a_command · ok:false', 'evet');

// ═══ 4) uyumsuz ortam açık sonuç ════════════════════════════════════════
section('4) eksik dosya/araç/sürüm environment_mismatch verir');
const seen4 = [];
const before4 = snapshotTree(WS);
const r4 = VC.verifyClean({
  workspace: WS,
  runId: RUN_ID,
  chatId: CHAT_ID,
  commands: ['node tests/run.js'],
  tmpdir: TMP,
  require: {
    files: ['tests/run.js', 'yok/gerekli-dosya.js'],
    tools: ['node', 'remona-olmayan-arac'],
    environment: { platform: 'baska-platform' },
  },
}, {
  runCommand: (cmd) => { seen4.push(cmd); return { status: 0, stdout: '' }; },
  which: (name) => (name === 'node' ? process.execPath : ''),
});
const codes = r4.environment.mismatches.map((m) => m.code).sort();
check('ortam: ok DEĞİL', r4.ok === false && r4.reason === 'environment_mismatch', r4.reason);
check('ortam: eksik dosya kodu',
  codes.indexOf('file_missing') >= 0, JSON.stringify(r4.environment.mismatches));
check('ortam: eksik araç kodu',
  codes.indexOf('tool_missing') >= 0, JSON.stringify(r4.environment.mismatches));
check('ortam: sürüm uyuşmazlığı kodu',
  codes.indexOf('environment_mismatch') >= 0, JSON.stringify(r4.environment.mismatches));
check('ortam: hiçbir komut koşmadı', seen4.length === 0, JSON.stringify(seen4));
check('ortam: her kontrol atlandı + kanıt yok',
  r4.results.length === 1 && r4.results[0].skipped === true
  && r4.results[0].reason === 'environment_mismatch' && r4.evidence.length === 0,
  JSON.stringify({ r: r4.results, e: r4.evidence }));
check('ortam: geçici kopya yine silindi', r4.workspace.cleaned === true && fs.existsSync(r4.workspace.copy) === false);
wsUntouched = wsUntouched && sameTree(before4, snapshotTree(WS));
scenario('eksik dosya + araç + sürüm', 'environment_mismatch · komut koşmadı', sameTree(before4, snapshotTree(WS)) ? 'evet' : 'HAYIR');

// ═══ 5) açık yama temiz kopyada ═════════════════════════════════════════
section('5) açık yama (*** Begin Patch) temiz kopyada uygulanır');
const patchText = [
  '*** Begin Patch',
  '*** Update File: README.md',
  '@@',
  '-Eski başlık',
  '+Başlık 2',
  '*** Add File: notlar/yeni.txt',
  '+merhaba',
  '*** End Patch',
].join('\n');
const seen5 = [];
const r5 = VC.verifyClean({
  workspace: WS2,
  patch: patchText,
  commands: ['node tests/run.js'],
  keep: true,
  tmpdir: TMP,
}, { runCommand: (cmd) => { seen5.push(cmd); return { status: 0, stdout: 'ℹ tests 1\nℹ pass 1\nℹ fail 0\n' }; } });
check('açık yama: rapor yeşil', r5.ok === true, r5.reason + ' ' + JSON.stringify(r5.changes.errors));
check('açık yama: README güncellendi',
  fs.readFileSync(path.join(r5.workspace.copy, 'README.md'), 'utf8') === 'Başlık 2\nikinci satır\n');
check('açık yama: yeni dosya açıldı',
  fs.readFileSync(path.join(r5.workspace.copy, 'notlar', 'yeni.txt'), 'utf8') === 'merhaba\n');
check('açık yama: yalnız izinli komut koştu', JSON.stringify(seen5) === JSON.stringify(['node tests/run.js']));
scenario('açık yama + yeni dosya', 'ok', 'evet');

// ═══ 6) uygulanamayan yama fail-closed ══════════════════════════════════
section('6) uygulanamayan yama fail-closed');
const seen6 = [];
const r6 = VC.verifyClean({
  workspace: WS2,
  patch: '*** Begin Patch\n*** Update File: README.md\n@@\n-BÖYLE BİR SATIR YOK\n+X\n*** End Patch\n',
  commands: ['node tests/run.js'],
  tmpdir: TMP,
}, { runCommand: (cmd) => { seen6.push(cmd); return { status: 0 }; } });
check('yama hatası: ok DEĞİL (apply_failed)', r6.ok === false && r6.reason === 'apply_failed', r6.reason);
check('yama hatası: komut koşmadı + kanıt yok',
  seen6.length === 0 && r6.evidence.length === 0 && r6.results[0] && r6.results[0].skipped === true,
  JSON.stringify({ seen: seen6, r: r6.results, e: r6.evidence }));
check('yama hatası: neden açık', r6.changes.errors.length === 1 && /uyuşmadı/.test(r6.changes.errors[0].error),
  JSON.stringify(r6.changes.errors));
scenario('uygulanamayan yama', 'apply_failed · komut koşmadı', 'evet');

// ═══ 7) test komutu: sıfır test yeşil değildir ══════════════════════════
section('7) test komutu sıfır test bildirirse yeşil yok');
const r7 = VC.verifyClean({
  workspace: WS,
  runId: RUN_ID,
  chatId: CHAT_ID,
  commands: ['node tests/run.js'],
  tmpdir: TMP,
}, { runCommand: () => ({ status: 0, stdout: 'ℹ tests 0\nℹ pass 0\nℹ fail 0\n', stderr: '' }) });
check('sıfır test: çıkış 0 olsa da ok DEĞİL', r7.ok === false && r7.reason === 'check_failed', r7.reason);
check('sıfır test: B02 kanıtı unverified (uydurma pass yok)',
  r7.results[0] && r7.results[0].testResult && r7.results[0].testResult.evidence === 'unverified',
  JSON.stringify(r7.results[0] && r7.results[0].testResult));
check('sıfır test: kanıt kaydı unknown (pass değil)', r7.evidence.length === 1 && r7.evidence[0].result === 'unknown',
  JSON.stringify(r7.evidence));
scenario('test komutu sıfır test', 'check_failed · unknown', 'evet');

// ═══ 8) CLI uçtan uca ═══════════════════════════════════════════════════
section('8) CLI: remona verify <runId> --command … --json');
const bin = path.join(appDir, 'bin', 'remona.js');
const cliEnv = { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: USER_ROOT, NO_COLOR: '1' };
const cliRun = spawnSync(process.execPath, [
  bin, 'verify', RUN_ID,
  '--dir', WS,
  '--command', 'node tests/run.js',
  '--json',
  '--keep',
], { encoding: 'utf8', timeout: 120000, windowsHide: true, env: cliEnv });
let cliReport = null;
try { cliReport = JSON.parse(String(cliRun.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || ''); } catch { cliReport = null; }
check('CLI: çıkış kodu 0', cliRun.status === 0, String(cliRun.stderr || '').slice(0, 300));
check('CLI: JSON raporu parse edildi', !!cliReport && cliReport.ok === true && cliReport.results.length === 1,
  String(cliRun.stdout || '').slice(0, 300));
check('CLI: kritik alanlar',
  !!cliReport && cliReport.results[0].command === 'node tests/run.js'
  && cliReport.results[0].evidenceStatus === 'valid'
  && /^ev1-/.test(cliReport.results[0].evidenceId),
  JSON.stringify(cliReport && cliReport.results[0]));
if (cliReport && cliReport.workspace && cliReport.workspace.copy) {
  try { fs.rmSync(cliReport.workspace.copy, { recursive: true, force: true }); } catch { /* yoksay */ }
}
const helpRun = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8', timeout: 30000, windowsHide: true, env: cliEnv });
const helpText = String(helpRun.stdout || '');
check('CLI: yardım metni verify komutunu ve --command bayrağını taşır',
  /verify <runId>/.test(helpText) && /--command <komut>/.test(helpText) && /--keep/.test(helpText),
  helpText.split(/\r?\n/).filter((l) => /verify|--command|--keep/.test(l)).join(' | '));
wsUntouched = wsUntouched && sameTree(BEFORE, snapshotTree(WS));
scenario('CLI uçtan uca (--json --keep)', 'ok · evidenceStatus valid', sameTree(BEFORE, snapshotTree(WS)) ? 'evet' : 'HAYIR');

// ═══ özgün çalışma alanı son fotoğraf ═══════════════════════════════════
section('özgün çalışma alanı');
check('özgün çalışma alanı: TÜM senaryolar boyunca bayt aynı', wsUntouched);
check('özgün çalışma alanı: kirli kullanıcı düzenlemesi hâlâ yerinde',
  fs.readFileSync(path.join(WS, 'src', 'app.js'), 'utf8') === DIRTY_APP
  && fs.readFileSync(path.join(WS, 'README.md'), 'utf8') === DIRTY_README);

// ── temizlik ──────────────────────────────────────────────────────────────
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* yoksay */ }
try { fs.rmSync(scratchBase, { recursive: true, force: true }); } catch { /* yoksay */ }

// ── senaryo tablosu + özet ────────────────────────────────────────────────
console.log('');
console.log('— senaryolar (değişiklik → sonuç → özgün alan korundu mu) —');
for (const s of scenarios) {
  console.log(`  ${s.change} → ${s.result} → ${s.untouched}`);
}

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
