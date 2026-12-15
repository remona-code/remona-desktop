#!/usr/bin/env node
// C08 KAPISI — paylaşılabilir kanıt paketi + çevrimdışı okuyucu.
//
// NE ÖLÇER (plan §11 C08 kabulü):
//   1. GİZLİ İÇERİK VARSAYILAN OLARAK DIŞARIDA: çalışma alanına, deftere ve
//      günlüğe ekilen TEKİL sır sentinel'i paketteki HİÇBİR dosyada bulunmaz;
//      `.env*`, anahtar/sertifika ve ek yolları ne içerik ne yol olarak girer.
//   2. DEĞİŞTİRİLMİŞ DOSYA ÖZETİ SAPTANIR: paketlenmiş `patch.diff` bir bayt
//      oynatılınca okuyucu TAM O DOSYAYI tahrif olarak işaretler; eksik dosya
//      da tam yoluyla bildirilir.
//   3. ÇEVRİMDIŞI OKUYUCU MODEL ÇAĞIRMAZ: sahte sağlayıcı/model, `fetch`,
//      http(s)/net/dns casusları ve Module._load tuzağı sıfır çağrı kanıtlar.
//   4. Manifest dosya başına sha256 + zaman damgası içermeyen kararlı paket
//      özeti taşır; aynı girdi aynı özeti verir.
//   5. Bölümler doğru kimlik/sürümle gelir: C01 ölçüt, C02 kanıt, B02 test,
//      C05 harcama, değişen dosya özetleri.
//   6. `--include-raw` VARSAYILAN DEĞİLDİR ve manifest'te etiketlenir.
//
// ÇEVRİMDIŞI, bağımlılıksız, Electron'suz. Kullanım (araç kendi CLI'sıdır):
//   node tools/evidencebundle-check.mjs --build <run> --out <dir> [--dir <ws>]
//                                        [--log <dosya>] [--include-raw] [--json]
//   node tools/evidencebundle-check.mjs --read <dir> [--json]
//
// `remona evidence` kabuğu CLI sahipliği C06'da olduğu için bu iş paketinde
// AÇILMADI; bağlanacak yüzey docs/KANIT-PAKETI.md §6'da yazılıdır.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const appDir = path.resolve(import.meta.dirname, '..');

function argValue(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : '';
}

const B = require(path.join(appDir, 'providers', 'evidence-bundle.js'));
const R = require(path.join(appDir, 'providers', 'evidence-reader.js'));
const C = require(path.join(appDir, 'providers', 'criteria.js'));
const E = require(path.join(appDir, 'providers', 'evidence.js'));
const RE = require(path.join(appDir, 'providers', 'run-events.js'));
const T = require(path.join(appDir, 'providers', 'test-result.js'));

// ── araç CLI'sı (--build / --read) ────────────────────────────────────────
const buildRunArg = argValue('--build');
const readArg = argValue('--read');
const jsonFlag = argv.includes('--json');
const includeRawFlag = argv.includes('--include-raw');

function cliLoadSnapshots(ws, chatId, runId) {
  const dir = path.join(ws, '.remona', 'snapshots', chatId);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  const preferred = names.includes(runId + '.json') ? [runId + '.json'] : names.slice(0, 20);
  const out = [];
  for (const name of preferred) {
    try {
      const got = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (got && got.files && typeof got.files === 'object') out.push(got);
    } catch { /* bozuk anlık görüntü paketi düşürmez */ }
  }
  return out;
}

function cliBuild() {
  const ws = path.resolve(argValue('--dir') || process.cwd());
  const out = argValue('--out');
  if (!out) { console.error('--build için --out <dizin> gerekli'); return 2; }
  const runArg = buildRunArg;
  let file = '';
  try {
    const st = fs.statSync(runArg);
    if (st.isFile()) file = path.resolve(runArg);
  } catch { /* runId olarak arayacağız */ }
  let found = null;
  if (!file) {
    found = RE.findRun(ws, runArg, argValue('--chat'));
    if (!found) { console.error('koşu bulunamadı: ' + runArg); return 2; }
    file = found.file;
  }
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    console.error('defter okunamadı: ' + String((e && e.message) || e));
    return 2;
  }
  const parsed = RE.parseLines(text);
  const first = parsed.events[0] || {};
  const chatId = String(first.chatId || 'genel');
  const runId = String(first.runId || runArg);
  const snapshots = cliLoadSnapshots(ws, chatId, runId);
  let logTail = [];
  const logFile = argValue('--log');
  if (logFile) {
    try {
      logTail = fs.readFileSync(path.resolve(logFile), 'utf8').split(/\r?\n/).filter(Boolean).slice(-200);
    } catch { logTail = []; }
  }
  const res = B.writeBundle({
    events: parsed.events,
    snapshots,
    logTail,
    includeRaw: includeRawFlag,
    outDir: path.resolve(out),
    now: Date.now(),
  });
  if (jsonFlag) console.log(JSON.stringify(res, null, 2));
  if (!res.ok) {
    console.error('paket üretilemedi: ' + res.error);
    return 1;
  }
  if (!jsonFlag) {
    console.log('paket: ' + res.dir);
    console.log('digest: ' + res.digest);
    console.log('dosya: ' + res.files.length + ' · maskeleme: ' + res.redactions);
    console.log('bölümler: ' + res.manifest.files.map((f) => f.path).join(', '));
    console.log('dışarıda: ' + res.manifest.sections.filter((s) => s.included === false).map((s) => s.name).join(', '));
    if (includeRawFlag) console.log('DİKKAT: --include-raw — raw/transcript.json HAM (maskesiz) bölüm taşır.');
  }
  return 0;
}

function cliRead() {
  const res = R.read(path.resolve(readArg));
  if (jsonFlag) console.log(JSON.stringify(res, null, 2));
  if (!res.ok) {
    console.error('paket okunamadı: ' + res.error);
    return 1;
  }
  if (!jsonFlag) {
    console.log(res.valid ? 'paket: geçerli' : 'paket: GEÇERSİZ');
    if (res.tampered.length) console.log('TAHRİF: ' + res.tampered.join(', '));
    if (res.missing.length) console.log('EKSİK: ' + res.missing.join(', '));
    for (const err of res.errors) {
      if (err.code === 'tampered' || err.code === 'missing') continue;
      console.log('HATA: ' + err.code + (err.path ? ' · ' + err.path : ''));
    }
    for (const warn of res.warnings || []) console.log('UYARI: ' + warn.code + ' · ' + warn.path);
    console.log('paket özeti: ' + (res.digest.valid ? 'doğrulandı' : 'TUTMUYOR') + ' · ' + res.digest.expected);
    const okFiles = res.files.filter((f) => f.ok).length;
    console.log('dosya: ' + okFiles + '/' + res.files.length + ' doğrulandı · maskeleme: '
      + (res.report ? res.report.redactions : 0) + ' · ham: ' + (res.report && res.report.includeRaw ? 'VAR' : 'yok'));
    const rep = res.report || {};
    if (rep.run) console.log('koşu: ' + (rep.run.runId || '?') + ' · durum: ' + (rep.run.state || '?') + ' · olay: ' + (rep.run.events || 0));
    if (rep.criteria) {
      const st = rep.criteria.report && rep.criteria.report.status ? rep.criteria.report.status : '?';
      console.log('ölçütler: ' + (rep.criteria.criteriaVersion || '?') + ' · zorunlu '
        + (rep.criteria.requiredCount || 0) + ' · durum ' + st);
    }
    if (rep.evidence && Array.isArray(rep.evidence.records)) {
      const counts = rep.evidence.counts || {};
      console.log('kanıt: ' + rep.evidence.records.length + ' kayıt · geçerli ' + (counts.valid || 0)
        + ' · eski ' + (counts.stale || 0) + ' · tahrif ' + (counts.tampered || 0));
    }
    if (rep.tests && rep.tests.totals) {
      console.log('testler: pass ' + rep.tests.totals.pass + '/' + rep.tests.totals.results
        + ' · ' + rep.tests.totals.testsRun + ' test');
    }
    if (rep.timings && rep.timings.totals) {
      console.log('maliyet: ' + rep.timings.totals.usd + ' USD · sürüm ' + (rep.timings.totals.priceVersion || '?'));
    }
    if (rep.files && Array.isArray(rep.files.files)) {
      console.log('fark: ' + rep.files.files.length + ' dosya · patch ' + String(rep.patch || '').length + ' bayt');
    }
    const inc = (rep.sections || []).filter((s) => s.included).map((s) => s.name);
    const out = (rep.sections || []).filter((s) => s.included === false).map((s) => s.name);
    console.log('bölümler: ' + inc.join(','));
    console.log('dışarıda: ' + out.join(','));
  }
  return res.valid ? 0 : 1;
}

if (buildRunArg || readArg) {
  process.exit(readArg ? cliRead() : cliBuild());
}

// ── denetim koşumu ────────────────────────────────────────────────────────
let pass = 0;
const fails = [];
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}`); return; }
  fails.push(name);
  console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
};
const section = (t) => console.log(`— ${t} —`);
const scenarios = [];
const scenario = (change, expected, actual) => scenarios.push({ change, expected, actual });
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}
function bytesOf(text) {
  return Buffer.byteLength(String(text), 'utf8');
}
function walk(root) {
  const out = [];
  const visit = (dir, relBase) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = relBase ? relBase + '/' + e.name : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) visit(full, rel);
      else if (e.isFile()) out.push(rel);
    }
  };
  visit(root, '');
  return out.sort();
}
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function copyDir(from, to) {
  fs.cpSync(from, to, { recursive: true });
}

// ── ortak fixture: koşu defteri + anlık görüntü + günlük ─────────────────
const SENTINEL = 'sk-SENTINEL-c08-a1b2c3d4e5f6c7';
// `.env` değeri bilinçli olarak sır DESENİ taşımaz: pakette görünmemesi
// redaksiyona değil, dosya yolu/blok dışlamasına bağlı olsun.
const ENV_MARKER = 'PLAIN_C08_ENV_VALUE_9f8e7d6c';
const FIXED_NOW = 1700000000000;

const K1 = {
  criterionId: 'K1',
  required: true,
  kind: 'hidden-test',
  testRef: 'tests/a.test.js::bos-girdi',
  reviewer: 'kalite',
  text: 'Boş girdi hata vermeli',
};
const SET = C.defineSet([K1]).set;
const SCOPE = E.hashScope({
  source: [{ path: 'src/a.js', content: 'export const a = 1;\n' }],
  patch: 'diff --git a/src/a.js b/src/a.js\n+export const a = 1;\n',
  tests: [{ path: 'tests/a.test.js', content: 'test("x", () => {});\n' }],
  environment: { node: 'v24.0.0', platform: 'win32', model: 'test-model' },
});
const REC = E.makeRecord({
  criterionId: 'K1',
  criterionVersion: 1,
  ...SCOPE.hashes,
  result: 'passed',
  testsRun: 2,
  parseable: true,
  artifactRef: 'artifact.txt',
  recordedAt: FIXED_NOW,
}).record;
const APPROVAL = {
  criteriaVersion: SET.criteriaVersion,
  approvedBy: 'kalite',
  approvedAt: FIXED_NOW,
};
const TEST_RESULT = T.classify({
  command: 'node --test',
  exitCode: 0,
  stdout: 'ℹ tests 2\nℹ pass 2\nℹ fail 0\n',
});
const BEFORE = 'eski içerik\n' + SENTINEL + '\n';
const AFTER = 'yeni içerik\n' + SENTINEL + '\nexport const b = 2;\n';
const PATCH_TEXT = [
  '*** Begin Patch',
  '*** Update File: src/a.js',
  '@@',
  '-eski satır ' + SENTINEL,
  '+yeni satır ' + SENTINEL,
  '*** Add File: .env',
  '+' + ENV_MARKER,
  '*** End Patch',
].join('\n');

const EVENTS = [
  {
    runId: 'run-c08', chatId: 'sohbet-c08', taskId: 'gorev-c08', rootRunId: 'run-c08',
    parentRunId: '', attempt: 1, seq: 1, type: 'criteria',
    payload: {
      criteriaVersion: SET.criteriaVersion,
      criteria: SET.criteria,
      retiredIds: [],
      report: C.report(SET, { K1: REC }, { approval: APPROVAL, evidenceStatus: { K1: 'valid' } }),
    },
  },
  { seq: 2, type: 'criteria_approval', payload: APPROVAL },
  {
    seq: 3, type: 'criteria_scope',
    payload: {
      criteriaVersion: SET.criteriaVersion,
      sourcePaths: SCOPE.paths.sourcePaths,
      testPaths: SCOPE.paths.testPaths,
      patchPaths: SCOPE.paths.patchPaths,
      environment: SCOPE.environment,
      digests: SCOPE.digests,
      ...SCOPE.hashes,
    },
  },
  { seq: 4, type: 'criteria_evidence', payload: { ...REC, evidenceStatus: 'valid', staleReasons: [] } },
  { seq: 5, type: 'assistant_text', payload: { text: 'inceleme notu · token: ' + SENTINEL } },
  {
    seq: 6, type: 'tool_call',
    payload: { id: 'tc-write', name: 'write_file', arguments: JSON.stringify({ path: 'src/a.js', content: AFTER }) },
  },
  { seq: 7, type: 'tool_result', payload: { id: 'tc-write', name: 'write_file', output: 'yazıldı: src/a.js' } },
  {
    seq: 8, type: 'tool_call',
    payload: {
      id: 'tc-patch', name: 'patch',
      arguments: JSON.stringify({ patch_text: PATCH_TEXT }),
    },
  },
  { seq: 9, type: 'tool_result', payload: { id: 'tc-patch', name: 'patch', output: '2 dosya' } },
  {
    seq: 10, type: 'tool_call',
    payload: { id: 'tc-test', name: 'bash', arguments: JSON.stringify({ command: 'node --test' }) },
  },
  {
    seq: 11, type: 'tool_result',
    payload: {
      id: 'tc-test', name: 'bash', is_error: false,
      output: 'ℹ tests 2\nℹ pass 2\nℹ fail 0\napiKey: ' + SENTINEL,
      testResult: TEST_RESULT,
    },
  },
  {
    seq: 12, type: 'cost',
    payload: {
      usd: 0.01,
      tokens: { input: 10, output: 5 },
      priced: true,
      price_version: 'p1',
      call: {
        requestId: 'req-c08-1',
        provider_request_id: 'pr-1',
        model: 'test-model',
        price_version: 'p1',
        priced: true,
        usd: 0.01,
        status: 'settled',
      },
      calls_total: 1,
      unpriced_calls: 0,
      pending_calls: 0,
      budget_usd: 1,
      over: false,
    },
  },
  { seq: 13, type: 'done', payload: { reason: 'finished', steps: 4, tool_calls: 3, duration_ms: 4321 } },
];

const SNAPSHOTS = [{
  version: 1,
  chatId: 'sohbet-c08',
  turnId: 'run-c08',
  at: FIXED_NOW,
  files: {
    'src/a.js': BEFORE,
    '.env': ENV_MARKER + '\n',
    'attachments/logo.bin': '\u0000\u0001\u0002binary',
    'docs/blob.bin': '\u0000\u0001\u0002binary',
    'docs/not.md': 'not\n',
  },
}];
const LOG_TAIL = ['[main] istek token: ' + SENTINEL, 'normal satır'];

function makeInput(overrides) {
  return Object.assign({
    events: EVENTS,
    snapshots: SNAPSHOTS,
    logTail: LOG_TAIL,
    includeRaw: false,
    now: FIXED_NOW,
  }, overrides || {});
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-c08-'));
const dirA = path.join(tmpRoot, 'bundle-a');
const dirB = path.join(tmpRoot, 'bundle-b');
const dirC = path.join(tmpRoot, 'bundle-c');

// ── 1) paket üretimi ──────────────────────────────────────────────────────
section('paket üretimi');
const builtA = B.writeBundle(makeInput(), { outDir: dirA });
check('writeBundle paketi üretir + sha256 özeti döner',
  builtA.ok === true && /^sha256-[0-9a-f]{64}$/.test(builtA.digest),
  builtA.ok ? builtA.digest : builtA.error);
const manifestA = readJson(path.join(dirA, 'manifest.json'));
check('manifest: biçim/sürüm + dosya kayıtları',
  manifestA.format === B.FORMAT && manifestA.version === B.VERSION
  && Array.isArray(manifestA.files) && manifestA.files.length >= 7,
  manifestA.format + '/' + manifestA.version + '/' + (manifestA.files || []).length);
const pathsSorted = manifestA.files.map((f) => f.path);
check('manifest dosya kayıtları yola göre SIRALI',
  same(pathsSorted, pathsSorted.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))),
  pathsSorted.join(','));
check('bölümler: criteria/evidence/files/patch/tests/timings/run dosyada var',
  ['criteria.json', 'evidence.json', 'files.json', 'patch.diff', 'tests.json', 'timings.json', 'run.json']
    .every((p) => fs.existsSync(path.join(dirA, p))),
  walk(dirA).join(','));

// ── 2) gizli içerik varsayılan olarak dışarıda ───────────────────────────
section('gizli içerik');
const allFiles = walk(dirA);
const leaks = [];
for (const rel of allFiles) {
  const text = fs.readFileSync(path.join(dirA, rel), 'utf8');
  if (text.includes(SENTINEL)) leaks.push(rel + ':sentinel');
  if (text.includes(ENV_MARKER)) leaks.push(rel + ':env');
}
check(`sır sentinel + .env değeri HİÇBİR paket dosyasında yok (${allFiles.length} dosya)`,
  leaks.length === 0, leaks.join(','));
const filesSection = readJson(path.join(dirA, 'files.json'));
check('.env yolu dosya listesinde yok (içerik de yok)',
  !(filesSection.files || []).some((f) => /(?:^|\/)\.env(?:\.|$)/i.test(f.path) || f.path === '.env')
  && !(filesSection.snapshots || []).some((f) => /(?:^|\/)\.env(?:\.|$)/i.test(f.path)),
  JSON.stringify((filesSection.files || []).map((f) => f.path)));
check('ek/ikili yolları pakete girmez; dışlama sayaçları görünür',
  filesSection.excluded.secretFiles >= 1 && filesSection.excluded.binaryFiles >= 1
  && filesSection.excluded.attachmentFiles >= 1 && filesSection.excluded.secretPatchBlocks >= 1,
  JSON.stringify(filesSection.excluded));
check('manifest.redactions > 0 (maskeleme yapıldı)',
  Number(manifestA.redactions) > 0, String(manifestA.redactions));
check('manifest.sections: prompts/answers/attachments/secretFiles DIŞARIDA',
  ['prompts', 'answers', 'attachments', 'secretFiles'].every((name) => {
    const s = (manifestA.sections || []).find((x) => x.name === name);
    return !!s && s.included === false;
  })
  && ((manifestA.sections || []).find((x) => x.name === 'answers') || {}).redacted === true,
  JSON.stringify((manifestA.sections || []).map((s) => s.name + ':' + (s.included ? 'in' : 'out'))));
check('günlük bölümü maskeli olarak girdi (sentinel yok)',
  fs.existsSync(path.join(dirA, 'logs.json'))
  && !fs.readFileSync(path.join(dirA, 'logs.json'), 'utf8').includes(SENTINEL));
scenario('varsayılan paket (workspace+defter+günlük sentinel)',
  'sentinel ve .env değeri her dosyada YOK', leaks.length ? 'SIZINTI: ' + leaks.join(',') : '0 sızıntı · ' + allFiles.length + ' dosya');

// ── 3) manifest özeti + determinizm ──────────────────────────────────────
section('manifest ve özet');
let hashOk = true;
let byteOk = true;
for (const rec of manifestA.files) {
  const text = fs.readFileSync(path.join(dirA, ...rec.path.split('/')), 'utf8');
  if (sha256(text) !== rec.sha256) hashOk = false;
  if (bytesOf(text) !== rec.bytes) byteOk = false;
}
check('dosya başına sha256 ve bayt sayısı yeniden hesaplandığında tutar',
  hashOk && byteOk, hashOk ? 'bayt uyuşmuyor' : 'sha uyuşmuyor');
const sortedRecs = manifestA.files.slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
const basis = sortedRecs.map((f) => [f.path, String(f.bytes), f.sha256].join('\u0000')).join('\n');
const recomputedDigest = 'sha256-' + sha256(basis);
check('paket özeti manifestten AYNI kuralla yeniden hesaplanır',
  recomputedDigest === manifestA.bundleDigest,
  recomputedDigest + ' / ' + manifestA.bundleDigest);

const builtB = B.writeBundle(makeInput(), { outDir: dirB });
const filesA = walk(dirA).filter((p) => p !== 'manifest.json');
const filesB = walk(dirB).filter((p) => p !== 'manifest.json');
let identical = builtB.ok && same(filesA, filesB);
if (identical) {
  for (const rel of filesA) {
    if (fs.readFileSync(path.join(dirA, rel), 'utf8') !== fs.readFileSync(path.join(dirB, rel), 'utf8')) identical = false;
  }
}
check('aynı girdi iki kez → AYNI paket özeti ve aynı bölüm baytları',
  builtB.ok && builtB.digest === builtA.digest && identical,
  builtB.ok ? builtB.digest : builtB.error);
const builtC = B.writeBundle(makeInput({ now: FIXED_NOW + 999999 }), { outDir: dirC });
check('zaman damgası paket özetine GİRMEZ (farklı now → aynı digest)',
  builtC.ok && builtC.digest === builtA.digest,
  builtC.ok ? builtC.digest : builtC.error);
scenario('aynı girdi iki kez', 'aynı digest + aynı baytlar',
  builtB.ok && builtB.digest === builtA.digest && identical ? 'aynı' : 'FARKLI');

// ── 4) bölümler: kimlik ve sürümler ──────────────────────────────────────
section('bölümler');
const criteriaA = readJson(path.join(dirA, 'criteria.json'));
check('criteria: C01 küme sürümü + K1 madde v1 + onay geçerli',
  criteriaA.criteriaVersion === SET.criteriaVersion
  && criteriaA.criteria.length === 1 && criteriaA.criteria[0].criterionId === 'K1'
  && criteriaA.criteria[0].version === 1
  && criteriaA.approvalCheck.valid === true
  && criteriaA.report.status === 'accepted',
  criteriaA.criteriaVersion + '/' + (criteriaA.report ? criteriaA.report.status : '?'));
const evidenceA = readJson(path.join(dirA, 'evidence.json'));
check('evidence: C02 kayıt evidenceId + criterionVersion + dört özet',
  evidenceA.records.length === 1
  && evidenceA.records[0].evidenceId === REC.evidenceId
  && evidenceA.records[0].criterionVersion === 1
  && evidenceA.hashes.sourceHash === SCOPE.hashes.sourceHash
  && evidenceA.hashes.patchHash === SCOPE.hashes.patchHash
  && evidenceA.hashes.environmentHash === SCOPE.hashes.environmentHash
  && evidenceA.hashes.testHash === SCOPE.hashes.testHash,
  evidenceA.records[0] ? evidenceA.records[0].evidenceId : 'kayıt yok');
check('evidence: durum listesi valid + path listeleri',
  evidenceA.statuses.length === 1 && evidenceA.statuses[0].statusText === 'valid'
  && same(evidenceA.paths.sourcePaths, ['src/a.js']),
  JSON.stringify(evidenceA.statuses));
const testsA = readJson(path.join(dirA, 'tests.json'));
check('tests: B02 testResult (pass/2 test) + komut + kırpılmış çıktı',
  testsA.results.length === 1
  && testsA.results[0].testResult.evidence === 'pass'
  && testsA.results[0].testResult.testsRun === 2
  && testsA.results[0].command === 'node --test'
  && testsA.totals.pass === 1,
  JSON.stringify(testsA.totals));
check('tests çıktısı maskeli (sentinel yok, [MASKED] var)',
  testsA.results[0].output.includes('[MASKED]') && !testsA.results[0].output.includes(SENTINEL),
  testsA.results[0].output.slice(-60));
const timingsA = readJson(path.join(dirA, 'timings.json'));
check('timings: süre/sayaç + C05 harcama alanları (requestId/price_version/usd)',
  timingsA.done && timingsA.done.durationMs === 4321
  && timingsA.done.steps === 4 && timingsA.done.toolCalls === 3
  && timingsA.costs.length === 1
  && timingsA.costs[0].call.requestId === 'req-c08-1'
  && timingsA.costs[0].price_version === 'p1'
  && timingsA.totals.usd === 0.01,
  JSON.stringify(timingsA.totals));
const changeEntry = (filesSection.files || []).find((f) => f.path === 'src/a.js');
check('files: değişen dosya önce/sonra sha256 + +/- sayaçları',
  !!changeEntry && changeEntry.status === 'modified'
  && /^[0-9a-f]{64}$/.test(changeEntry.beforeSha256)
  && /^[0-9a-f]{64}$/.test(changeEntry.afterSha256)
  && changeEntry.adds > 0 && changeEntry.dels > 0,
  changeEntry ? JSON.stringify({ status: changeEntry.status, adds: changeEntry.adds, dels: changeEntry.dels }) : 'yok');
const runA = readJson(path.join(dirA, 'run.json'));
check('run: koşu kimliği + durum + sayaçlar',
  runA.runId === 'run-c08' && runA.chatId === 'sohbet-c08'
  && runA.state === 'in_review' && runA.events === EVENTS.length,
  JSON.stringify(runA));

// ── 5) okuyucu: sağlam / tahrif / eksik ──────────────────────────────────
section('okuyucu');
const readA = R.read(dirA);
check('sağlam paket: geçerli, tahrif/eksik yok, özet doğrulandı',
  readA.ok && readA.valid === true && readA.tampered.length === 0
  && readA.missing.length === 0 && readA.digest.valid === true,
  readA.ok ? String(readA.valid) : readA.error);
const dirT = path.join(tmpRoot, 'bundle-tamper');
copyDir(dirA, dirT);
{
  const patchFile = path.join(dirT, 'patch.diff');
  const raw = fs.readFileSync(patchFile, 'utf8');
  fs.writeFileSync(patchFile, (raw[0] === '-' ? '+' : '-') + raw.slice(1), 'utf8');
}
const readT = R.read(dirT);
check('patch.diff bir bayt oynatıldı → okuyucu TAM o dosyayı tahrif işaretler',
  readT.ok && readT.valid === false && same(readT.tampered, ['patch.diff'])
  && readT.missing.length === 0
  && readT.errors.some((e) => e.code === 'tampered' && e.path === 'patch.diff'),
  JSON.stringify({ tampered: readT.tampered, missing: readT.missing }));
scenario('paketlenmiş patch.diff bir bayt oynatıldı', 'tampered = [patch.diff]', JSON.stringify(readT.tampered));
const dirM = path.join(tmpRoot, 'bundle-missing');
copyDir(dirA, dirM);
fs.unlinkSync(path.join(dirM, 'tests.json'));
const readM = R.read(dirM);
check('eksik bölüm dosyası TAM yoluyla bildirilir',
  readM.ok && readM.valid === false && same(readM.missing, ['tests.json'])
  && readM.tampered.length === 0
  && readM.errors.some((e) => e.code === 'missing' && e.path === 'tests.json'),
  JSON.stringify(readM.missing));
scenario('tests.json silindi', 'missing = [tests.json]', JSON.stringify(readM.missing));
const dirU = path.join(tmpRoot, 'bundle-unexpected');
copyDir(dirA, dirU);
fs.writeFileSync(path.join(dirU, 'fazladan.txt'), 'x');
const readU = R.read(dirU);
check('manifest dışı dosya sessiz kalmaz (uyarı, bütünlük bozulmaz)',
  readU.ok && readU.valid === true && same(readU.unexpected, ['fazladan.txt']),
  JSON.stringify(readU.unexpected));

const builtSingle = B.buildBundle(makeInput());
const singlePath = path.join(tmpRoot, 'bundle.json');
fs.writeFileSync(singlePath, JSON.stringify(B.bundleToJson(builtSingle)), 'utf8');
const readSingle = R.read(singlePath);
check('TEK JSON paket biçimi de çevrimdışı okunur',
  readSingle.ok && readSingle.valid === true
  && readSingle.report.criteria.criteriaVersion === SET.criteriaVersion,
  readSingle.ok ? String(readSingle.valid) : readSingle.error);

// ── 6) çevrimdışı: model/ağ çağrısı YOK ──────────────────────────────────
section('çevrimdışı');
const readerPath = path.join(appDir, 'providers', 'evidence-reader.js');
const bundlePath = path.join(appDir, 'providers', 'evidence-bundle.js');
const readerSrc = fs.readFileSync(readerPath, 'utf8');
const bundleSrc = fs.readFileSync(bundlePath, 'utf8');
check('okuyucu kaynağı: sağlayıcı/ajan/ağ geçidi importu yok',
  !/providers\/(?:agent|gateway|outbound)/.test(readerSrc)
  && !/require\(['"](?:node:)?(?:http|https|net|tls|dns|undici)['"]\)/.test(readerSrc)
  && !/\bfetch\s*\(/.test(readerSrc));
check('üretici kaynağı: TEK redaksiyon + C01/C02/defter modülleri, sağlayıcı yok',
  /require\('\.\/redact'\)/.test(bundleSrc) && /require\('\.\/criteria'\)/.test(bundleSrc)
  && /require\('\.\/evidence'\)/.test(bundleSrc) && /require\('\.\/run-events'\)/.test(bundleSrc)
  && !/providers\/(?:agent|gateway|outbound)/.test(bundleSrc)
  && !/\bfetch\s*\(/.test(bundleSrc));

const spy = {
  fetch: 0, http: 0, https: 0, net: 0, dns: 0,
  provider: 0, model: 0, forbiddenLoads: 0,
};
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const dns = require('node:dns');
const Module = require('node:module');
const original = {
  fetch: globalThis.fetch,
  httpRequest: http.request, httpGet: http.get,
  httpsRequest: https.request, httpsGet: https.get,
  netConnect: net.connect, netCreate: net.createConnection,
  dnsLookup: dns.lookup,
  load: Module._load,
};
const providerSpy = {
  chat() { spy.provider += 1; return 'model cevabı'; },
  complete() { spy.provider += 1; return 'model cevabı'; },
};
const modelSpy = () => { spy.model += 1; return 'model cevabı'; };
let freshRead = null;
try {
  globalThis.fetch = () => { spy.fetch += 1; throw new Error('ağ yok'); };
  http.request = () => { spy.http += 1; throw new Error('ağ yok'); };
  http.get = () => { spy.http += 1; throw new Error('ağ yok'); };
  https.request = () => { spy.https += 1; throw new Error('ağ yok'); };
  https.get = () => { spy.https += 1; throw new Error('ağ yok'); };
  net.connect = () => { spy.net += 1; throw new Error('ağ yok'); };
  net.createConnection = () => { spy.net += 1; throw new Error('ağ yok'); };
  dns.lookup = () => { spy.dns += 1; throw new Error('ağ yok'); };
  Module._load = function patchedLoad(request, parent, isMain) {
    const name = String(request);
    if (/providers[\\/](?:agent|gateway|outbound|anthropic|responses)\.js$/.test(name)
      || /^(?:node:)?(?:http|https|net|tls|dns|undici)$/.test(name)) {
      spy.forbiddenLoads += 1;
      throw new Error('çevrimdışı okuyucu yasak modül yükledi: ' + name);
    }
    return original.load.apply(this, arguments);
  };
  const resolved = require.resolve(readerPath);
  delete require.cache[resolved];
  const freshReader = require(readerPath);
  freshRead = freshReader.read(dirA, { provider: providerSpy, model: modelSpy, fs, path });
} catch (e) {
  freshRead = { ok: false, error: String((e && e.message) || e) };
} finally {
  globalThis.fetch = original.fetch;
  http.request = original.httpRequest;
  http.get = original.httpGet;
  https.request = original.httpsRequest;
  https.get = original.httpsGet;
  net.connect = original.netConnect;
  net.createConnection = original.netCreate;
  dns.lookup = original.dnsLookup;
  Module._load = original.load;
}
check('sahte sağlayıcı/model/fetch/http(s)/net/dns casusları: SIFIR çağrı',
  freshRead && freshRead.ok && freshRead.valid === true
  && spy.fetch === 0 && spy.http === 0 && spy.https === 0 && spy.net === 0
  && spy.dns === 0 && spy.provider === 0 && spy.model === 0 && spy.forbiddenLoads === 0,
  JSON.stringify(spy));
check('okuyucu çağrıya sağlayıcı/model verilse de onları KULLANMAZ',
  freshRead && freshRead.ok && freshRead.valid === true && spy.provider === 0 && spy.model === 0,
  freshRead && freshRead.ok ? 'geçerli · sağlayıcı 0' : String(freshRead && freshRead.error));
scenario('çevrimdışı okuyucu (sağlayıcı+ağ casusu)',
  'model/ağ çağrısı 0', JSON.stringify(spy));

// ── 7) --include-raw: varsayılan DEĞİL, manifest etiketli ────────────────
section('include-raw');
check('varsayılan manifest: includeRaw=false, raw bölümü DOSYADA yok',
  manifestA.includeRaw === false
  && !fs.existsSync(path.join(dirA, 'raw', 'transcript.json'))
  && !(manifestA.sections || []).some((s) => s.name === 'raw' && s.included === true));
const dirRaw = path.join(tmpRoot, 'bundle-raw');
const builtRaw = B.writeBundle(makeInput({ includeRaw: true }), { outDir: dirRaw });
const manifestRaw = builtRaw.ok ? readJson(path.join(dirRaw, 'manifest.json')) : null;
const rawSection = manifestRaw ? (manifestRaw.sections || []).find((s) => s.name === 'raw') : null;
check('--include-raw manifestte etiketlenir (raw: redacted=false)',
  !!builtRaw.ok && manifestRaw.includeRaw === true
  && !!rawSection && rawSection.included === true && rawSection.redacted === false
  && /HAM/.test(String(rawSection.label || '')),
  rawSection ? JSON.stringify(rawSection) : 'raw bölümü yok');
const rawDoc = builtRaw.ok ? readJson(path.join(dirRaw, 'raw', 'transcript.json')) : null;
check('--include-raw HAM cevabı taşır (düşünce/cevap metni)',
  !!rawDoc && rawDoc.format === B.RAW_FORMAT
  && JSON.stringify(rawDoc).includes(SENTINEL),
  rawDoc ? String(rawDoc.events.length) + ' olay' : 'yok');
check('--include-raw sır DOSYALARINI yine dışarıda tutar (.env değeri yok)',
  builtRaw.ok && walk(dirRaw).every((rel) => !fs.readFileSync(path.join(dirRaw, rel), 'utf8').includes(ENV_MARKER)),
  'env sızıntısı');
scenario('--include-raw', 'manifest raw: redacted=false · HAM metin var',
  builtRaw.ok ? 'etiketli' : builtRaw.error);

// ── 8) CLI: --build / --read ─────────────────────────────────────────────
section('CLI');
const ws = path.join(tmpRoot, 'ws');
const chatId = 'sohbet-c08-cli';
const runId = 'run-c08-cli';
fs.mkdirSync(path.join(ws, '.remona', 'runs', chatId), { recursive: true });
const ledger = RE.createLedger({ root: ws, chatId, runId, taskId: 'gorev-c08' });
for (const ev of EVENTS) ledger.emit(ev.type, ev.payload);
fs.mkdirSync(path.join(ws, '.remona', 'snapshots', chatId), { recursive: true });
fs.writeFileSync(
  path.join(ws, '.remona', 'snapshots', chatId, runId + '.json'),
  JSON.stringify({ ...SNAPSHOTS[0], chatId, turnId: runId }),
  'utf8',
);
const logFile = path.join(tmpRoot, 'app.log');
fs.writeFileSync(logFile, LOG_TAIL.join('\n') + '\n', 'utf8');
const cliOut = path.join(tmpRoot, 'bundle-cli');
function runCli(args) {
  return spawnSync(process.execPath, [import.meta.filename, ...args], {
    encoding: 'utf8',
    timeout: 60000,
    windowsHide: true,
    env: { ...process.env, NO_COLOR: '1' },
  });
}
const cliBuildRes = runCli(['--build', runId, '--dir', ws, '--out', cliOut, '--log', logFile]);
check('CLI --build: defterden paket üretir (digest + dosya sayısı)',
  cliBuildRes.status === 0 && /paket: /.test(cliBuildRes.stdout)
  && /digest: sha256-[0-9a-f]{64}/.test(cliBuildRes.stdout)
  && /maskeleme: [1-9]/.test(cliBuildRes.stdout),
  (cliBuildRes.stdout + cliBuildRes.stderr).split(/\r?\n/).slice(0, 4).join(' | '));
const cliReadRes = runCli(['--read', cliOut]);
check('CLI --read: çevrimdışı rapor (geçerli · ölçüt · test · maliyet)',
  cliReadRes.status === 0 && /paket: geçerli/.test(cliReadRes.stdout)
  && /ölçütler: cv1-/.test(cliReadRes.stdout)
  && /testler: pass 1\/1/.test(cliReadRes.stdout)
  && /maliyet: 0\.01 USD/.test(cliReadRes.stdout),
  cliReadRes.stdout.split(/\r?\n/).slice(0, 7).join(' | '));
const cliTamperDir = path.join(tmpRoot, 'bundle-cli-tamper');
copyDir(cliOut, cliTamperDir);
{
  const pf = path.join(cliTamperDir, 'patch.diff');
  const raw = fs.readFileSync(pf, 'utf8');
  fs.writeFileSync(pf, (raw[0] === '-' ? '+' : '-') + raw.slice(1), 'utf8');
}
const cliTamperRes = runCli(['--read', cliTamperDir]);
check('CLI --read tahrifatta exit 1 + TAHRİF: patch.diff',
  cliTamperRes.status === 1 && /paket: GEÇERSİZ/.test(cliTamperRes.stdout)
  && /TAHRİF: patch\.diff/.test(cliTamperRes.stdout),
  (cliTamperRes.stdout + cliTamperRes.stderr).split(/\r?\n/).slice(0, 3).join(' | '));
scenario('CLI --build/--read', 'build=0 · read=0 · tahrif read=1',
  'build=' + cliBuildRes.status + ' · read=' + cliReadRes.status + ' · tamper=' + cliTamperRes.status);

// ── 9) sözleşme: belge + CLI bağlama notu ────────────────────────────────
section('sözleşme');
const docPath = path.join(appDir, 'docs', 'KANIT-PAKETI.md');
check('docs/KANIT-PAKETI.md var; --include-raw ve remona evidence yazılı',
  fs.existsSync(docPath)
  && /--include-raw/.test(fs.readFileSync(docPath, 'utf8'))
  && /remona evidence/.test(fs.readFileSync(docPath, 'utf8')));
check('manifest notes: paket çevrimdışı + özet imza değil uyarısı',
  (manifestA.notes || []).some((n) => /çevrimdışı/i.test(n))
  && (manifestA.notes || []).some((n) => /imza/i.test(n)));
check('CLI sahipliği notu: `remona evidence` bu iş paketinde AÇILMADI',
  !fs.existsSync(path.join(appDir, 'cli', 'evidence.js'))
  || !/evidencebundle|evidence-bundle/.test(fs.readFileSync(path.join(appDir, 'cli', 'commands.js'), 'utf8')));

// ── temizlik ─────────────────────────────────────────────────────────────
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yoksay */ }

// ── senaryo tablosu + özet ───────────────────────────────────────────────
console.log('');
console.log('— senaryolar (durum → beklenen → gerçek) —');
for (const s of scenarios) {
  console.log(`  ${s.change} → ${s.expected} → ${s.actual}`);
}

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
