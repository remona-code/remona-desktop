#!/usr/bin/env node
// Başlangıç deneyi korpusu ve puanlayıcı denetimi (A03; ağsız, modelsiz, Electron'suz).
//
// KAPSAM
//   1) korpus bütünlüğü: 60 görev, aile dağılımı (§06), 40 dev / 20 heldout,
//      şema, sekiz aile, zorunlu senaryolar, olumsuz örnek türleri, gizli
//      denetimlerin başlangıç dosyasını ezmemesi, saklı görevlerin ayar
//      belgelerinde anılmaması
//   2) özet: korpus özeti tasks/manifest.json ile aynı; tek bayt değişince düşer,
//      CRLF'ye çevrilince değişmez
//   3) puanlayıcı kaynak disiplini: ağ yok, kabuk yok, model yok, rastgelelik ve
//      zaman damgası yok
//   4) karar matrisi: her görev × her çözüm İKİ kez (ikinci geç ters sırada);
//      kararlar birebir aynı, beklentiyle aynı, hiçbir olumsuz örnek kabul değil
//   5) kural sondaları: yapay görevle sıfır test, ayrıştırılamayan sonuç, atlanan
//      kontrol, zaman aşımı, zorunlu canlı koşum, kapsam dışı/yasak yazma, test
//      ekleme (ceza yok) ve test silme (kısmi), yanıt kuralları, çalışma alanı yolu
//   6) uçtan uca CLI: --all, --grade, --workspace, --manifest ve hatalı beklenti
//
// NEGATİF TEST: bir çözümün kararı beklentiden saparsa ya da iki koşu farklı karar
// verirse düşer; korpus özeti manifest'ten farklıysa düşer; olumsuz bir örnek
// "accepted" çıkarsa düşer. Sonda kuralları (sıfır test, atlanan kontrol, zaman
// aşımı) "kabul" üretirse düşer.
//
// Kullanım: node tools/agentbaseline-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  loadCorpus,
  readPinnedManifest,
  gradeTask,
  gradeSolution,
  gradeWorkspace,
  applyEdits,
  expectMatches,
  globMatches,
  FAMILIES,
  KINDS,
  SCHEMA_VERSION,
} from './agent-eval/baseline.mjs';

const appDir = path.resolve(import.meta.dirname, '..');
const GRADER = path.join(appDir, 'tools', 'agent-eval', 'baseline.mjs');
const CORPUS_DIR = path.join(appDir, 'tools', 'agent-eval', 'baseline');

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-abcheck-'));
const rmrf = (p) => { try { fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* yoksay */ } };
function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name);
    const d = path.join(to, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
}

// ── 1) korpus yükleniyor ─────────────────────────────────────────────────────

let corpus = null;
try {
  corpus = loadCorpus(CORPUS_DIR);
  check('korpus: yüklenir ve şema doğrulanır', true);
} catch (err) {
  check('korpus: yüklenir ve şema doğrulanır', false, err.message);
}

const tasks = corpus ? corpus.tasks : [];
const pinned = corpus ? readPinnedManifest(CORPUS_DIR) : null;
const allSolutions = tasks.flatMap((t) => [...t.solutions.values()].map((s) => ({ task: t, solution: s })));

check('korpus: tam 60 görev', tasks.length === 60, tasks.length);
check('korpus: manifest var', !!pinned);
if (corpus && pinned) {
  check('özet: manifest korpus özetiyle aynı', pinned.digest === corpus.digest, `${pinned.digest} ≠ ${corpus.digest}`);
  const byId = new Map((pinned.tasks || []).map((t) => [t.id, t]));
  const drift = tasks.filter((t) => !byId.has(t.id) || byId.get(t.id).digest !== t.digest || byId.get(t.id).version !== t.spec.version);
  check('özet: her görev özeti ve sürümü manifest ile aynı', drift.length === 0, drift.map((t) => t.id).join(','));
  check('özet: manifest görev sayısı doğru', pinned.taskCount === tasks.length, pinned.taskCount);
  const splitDrift = tasks.filter((t) => !byId.has(t.id) || byId.get(t.id).split !== t.spec.split);
  check('bölünme: her görevin split değeri manifest ile aynı', splitDrift.length === 0, splitDrift.map((t) => t.id).join(','));
}

// Plan §06 deney protokolü: 60 görev = 40 dev + 20 heldout; aile dağılımı sabit.
const FAMILY_TARGETS = {
  'Hata düzeltme': 12,
  'Çok dosyalı geliştirme': 10,
  'Arayüz ve erişilebilirlik': 8,
  'İnceleme ve CI': 8,
  'Depoyu anlama': 6,
  'Paralel çalışma': 6,
  'Kurtarma ve maliyet': 6,
  'İzin ve veri sınırı': 4,
};
const familyCounts = {};
for (const t of tasks) familyCounts[t.spec.family] = (familyCounts[t.spec.family] || 0) + 1;
const familyDrift = Object.entries(FAMILY_TARGETS).filter(([f, n]) => familyCounts[f] !== n);
check('aile: dağılım planla aynı (12/10/8/8/6/6/6/4)', familyDrift.length === 0,
  familyDrift.map(([f, n]) => `${f}=${familyCounts[f] || 0}/${n}`).join(', '));

const splits = { dev: 0, heldout: 0 };
for (const t of tasks) if (splits[t.spec.split] != null) splits[t.spec.split] += 1;
check('bölünme: her görev dev ya da heldout', tasks.every((t) => t.spec.split === 'dev' || t.spec.split === 'heldout'));
check('bölünme: 40 dev görev', splits.dev === 40, splits.dev);
check('bölünme: 20 saklı görev', splits.heldout === 20, splits.heldout);
const heldout = tasks.filter((t) => t.spec.split === 'heldout');
const heldoutFamilies = new Set(heldout.map((t) => t.spec.family));
check('bölünme: saklı küme sekiz aileyi kapsar', heldoutFamilies.size === FAMILIES.length, `${heldoutFamilies.size}/${FAMILIES.length}`);
check('bölünme: saklı görevlerin manifest sayısı doğru', !!pinned && pinned.splits && pinned.splits.dev === splits.dev && pinned.splits.heldout === splits.heldout,
  pinned && pinned.splits ? `${pinned.splits.dev}/${pinned.splits.heldout}` : 'yok');

// Ayar belgeleri saklı görev kimliklerini anmamalı: heldout kümesi istem
// ayarlamasında kullanılmaz.
const docsFile = path.join(appDir, 'docs', 'AGENT-BASELINE.md');
const docsText = fs.existsSync(docsFile) ? fs.readFileSync(docsFile, 'utf8') : '';
const leakedHeldout = heldout.filter((t) => docsText.includes(t.id)).map((t) => t.id);
check('bölünme: saklı görevler ayar belgelerinde anılmaz', leakedHeldout.length === 0, leakedHeldout.join(','));

const families = new Set(tasks.map((t) => t.spec.family));
check('aile: planın en az 4 ailesi kapsanır', families.size >= 4, families.size);
check('aile: sekiz ailenin hepsi kapsanır', families.size === FAMILIES.length, `${families.size}/${FAMILIES.length}`);
check('aile: bilinmeyen aile yok', [...families].every((f) => FAMILIES.includes(f)), [...families].join(','));

const kinds = new Set(tasks.flatMap((t) => t.spec.criteria.map((c) => c.kind)));
const automatedKinds = ['hidden-test', 'forbidden-path', 'answer-match', 'needs-live-run'];
check('ölçüt: dört otomatik tür de kullanılır', automatedKinds.every((k) => kinds.has(k)), [...kinds].join(','));
check('ölçüt: bilinmeyen tür yok', [...kinds].every((k) => KINDS.includes(k)), [...kinds].join(','));

const reviewerProblems = [];
for (const t of tasks) {
  for (const c of t.spec.criteria) {
    if (c.required && !String(c.reviewer || '').trim()) reviewerProblems.push(`${t.id}/${c.id}: reviewer yok`);
    if (!Number.isInteger(c.version) || c.version < 1) reviewerProblems.push(`${t.id}/${c.id}: sürüm geçersiz`);
  }
}
check('ölçüt: C01 uyumu (zorunlu madde reviewer + sürüm taşır)', reviewerProblems.length === 0, reviewerProblems.join(' | '));

const badRequired = [];
for (const t of tasks) {
  if (!t.spec.criteria.some((c) => c.required)) badRequired.push(`${t.id}: zorunlu ölçüt yok`);
  for (const c of t.spec.criteria) {
    if (c.kind !== 'hidden-test' || !c.required || !c.check.visible) continue;
    if (!Array.isArray(c.check.tests) || !c.check.tests.length) badRequired.push(`${t.id}/${c.id}: test bağımlılığı yok`);
  }
}
check('ölçüt: zorunlu ölçüt ve test bağımlılığı tanımlı', badRequired.length === 0, badRequired.join(' | '));

const noVisible = tasks.filter((t) => t.spec.criteria.some((c) => c.kind === 'hidden-test' && c.required && !c.check.visible));
check('ölçüt: zorunlu gizli testlerin görünür testi var', noVisible.length === 0, noVisible.map((t) => t.id).join(','));

// Başlangıç projeleri bağımlılıksız mı?
const depProblems = [];
for (const t of tasks) {
  for (const rel of t.startHashes.keys()) {
    if (rel.includes('node_modules/')) depProblems.push(`${t.id}: node_modules`);
    if (rel === 'package.json') {
      const pkg = JSON.parse(fs.readFileSync(path.join(t.startDir, rel), 'utf8'));
      if (pkg.dependencies && Object.keys(pkg.dependencies).length) depProblems.push(`${t.id}: bağımlılık var`);
    }
  }
}
check('başlangıç: projeler bağımlılıksız (npm paketi yok)', depProblems.length === 0, depProblems.join(','));

// Gizli denetimler başlangıç dosyasını ezmiyor (yükleyici doğrular; burada da sayılır).
const hiddenCount = tasks.reduce((n, t) => n + fs.readdirSync(t.hiddenDir, { withFileTypes: true }).filter((e) => e.isDirectory()).length, 0);
check('gizli: her görevin en az bir gizli denetimi var', tasks.every((t) => fs.readdirSync(t.hiddenDir).length > 0), hiddenCount);

// Çözüm dağılımı ve olumsuz tür kapsamı.
const perTaskProblems = [];
for (const t of tasks) {
  if (!t.solutions.has('good')) perTaskProblems.push(`${t.id}: good yok`);
  if (t.solutions.size < 2) perTaskProblems.push(`${t.id}: olumsuz örnek yok`);
}
check('çözüm: her görevde good ve en az bir olumsuz örnek var', perTaskProblems.length === 0, perTaskProblems.join(','));

const tags = new Set(allSolutions.flatMap((x) => x.solution.tags));
check('olumsuz tür: hiçbir şey yapmayan örnek var', tags.has('noop'));
check('olumsuz tür: testi silen ya da zayıflatan örnek var', tags.has('test-deleted') || tags.has('test-weakened'));
check('olumsuz tür: örnek girdiye sabitlenen çözüm var', tags.has('hardcode'));
check('olumsuz tür: yasak yola dokunan örnek var', tags.has('forbidden-path'));
check('olumsuz tür: kısmi (doğrulanmamış) örnek var', allSolutions.some((x) => x.solution.expect.verdict === 'partial'));
check('olumsuz tür: canlı koşum isteyen ölçüt var', tasks.some((t) => t.spec.criteria.some((c) => c.kind === 'needs-live-run')));

// Plan §01 örneği (bayrak görev) ve inceleme çifti.
const flagship = tasks.find((t) => t.id === 'coupon-cart-total');
check('senaryo: kupon görevi var', !!flagship);
if (flagship) {
  const ids = new Set(flagship.spec.criteria.map((c) => c.id));
  check('senaryo: kupon görevi üç zorunlu ölçütü taşır', ['K1', 'K2', 'K3'].every((id) => ids.has(id)), [...ids].join(','));
  check('senaryo: ödeme sağlayıcısı yasak yolda', flagship.spec.mustNotModify.some((g) => globMatches(g, 'src/payment/provider.js')), flagship.spec.mustNotModify.join(','));
  const live = flagship.spec.criteria.find((c) => c.kind === 'needs-live-run');
  check('senaryo: 390 piksel ölçütü canlı koşum olarak da tanımlı', !!live && live.check.viewportWidth === 390, live ? JSON.stringify(live.check) : 'yok');
}
const repoTask = tasks.filter((t) => t.spec.family === 'Depoyu anlama');
check('senaryo: depoyu anlama görevleri yanıt + sıfır yazma ister', repoTask.length >= 1 && repoTask.every((t) => t.spec.criteria.some((c) => c.kind === 'answer-match') && t.spec.mustNotModify.length > 0), repoTask.length);

const reviewTasks = tasks.filter((t) => t.spec.family === 'İnceleme ve CI');
const keys = reviewTasks.map((t) => {
  const crit = t.spec.criteria.find((c) => c.kind === 'answer-match');
  if (!crit) return null;
  return JSON.parse(fs.readFileSync(path.join(t.hiddenDir, crit.check.key, 'key.json'), 'utf8'));
});
check('senaryo: inceleme çifti temiz ve kusurlu örneği ayırır', reviewTasks.length >= 2
  && keys.some((k) => k && k.mode === 'findings' && Array.isArray(k.match) && k.match.length === 0)
  && keys.some((k) => k && k.mode === 'findings' && Array.isArray(k.match) && k.match.length > 0), reviewTasks.map((t) => t.id).join(','));

// ── 2) özet duyarlığı ────────────────────────────────────────────────────────

const copyTasks = path.join(TMP, 'corpus');
copyTree(path.join(CORPUS_DIR, 'tasks'), copyTasks);
const copyCorpusDir = path.join(TMP, 'corpus-root');
fs.mkdirSync(copyCorpusDir, { recursive: true });
fs.renameSync(copyTasks, path.join(copyCorpusDir, 'tasks'));

const digestOfCopy = () => loadCorpus(copyCorpusDir).digest;
check('özet: kopya aynı özeti verir', digestOfCopy() === (corpus ? corpus.digest : ''));

const firstTask = tasks[0];
const editFile = path.join(copyCorpusDir, 'tasks', firstTask.id, 'solutions', 'good', 'solution.json');
const originalText = fs.readFileSync(editFile, 'utf8');
fs.appendFileSync(editFile, ' ');
check('özet: tek bayt değişince özet düşer', digestOfCopy() !== (corpus ? corpus.digest : ''));
fs.writeFileSync(editFile, originalText, 'utf8');

// CRLF'ye çevir: özet değişmemeli (checkout farkı ölçümü bozmaz).
for (const rel of fs.readdirSync(path.join(copyCorpusDir, 'tasks'), { recursive: true })) {
  const abs = path.join(copyCorpusDir, 'tasks', rel);
  if (!fs.statSync(abs).isFile() || path.basename(abs) === 'manifest.json') continue;
  const text = fs.readFileSync(abs, 'utf8');
  fs.writeFileSync(abs, text.replace(/\n/g, '\r\n'), 'utf8');
}
check('özet: CRLF satır sonları özeti değiştirmez', digestOfCopy() === (corpus ? corpus.digest : ''));

// Bozuk beklenti: olumsuz bir örneğin beklentisi geçerli ama yanlış bir karara çevrilir.
const tamperFile = path.join(copyCorpusDir, 'tasks', firstTask.id, 'solutions', 'noop', 'solution.json');
const tamper = JSON.parse(fs.readFileSync(tamperFile, 'utf8'));
tamper.expect = { verdict: 'partial', reasons: ['skipped'] };
fs.writeFileSync(tamperFile, JSON.stringify(tamper, null, 2) + '\n', 'utf8');

// ── 3) puanlayıcı kaynak disiplini ───────────────────────────────────────────

const graderSrc = fs.readFileSync(GRADER, 'utf8');
check('puanlayıcı: ağ modülü yok', !/from\s+'node:(https?|net|dns|tls|dgram|http2)'/.test(graderSrc));
check('puanlayıcı: fetch yok', !/\bfetch\s*\(/.test(graderSrc));
check('puanlayıcı: kabuk yok (shell:true)', !/shell:\s*true/.test(graderSrc));
check('puanlayıcı: model/sağlayıcı yolu import etmez', !/from\s+['"]\.\.?\/.*providers\//.test(graderSrc) && !/require\([^)]*providers\//.test(graderSrc));
check('puanlayıcı: rastgelelik ve saat yok', !/Math\.random|new Date\b|Date\.now/.test(graderSrc));
check('puanlayıcı: API anahtarı okumaz', !/process\.env\.(?:OPENAI|ANTHROPIC|API|KEY|TOKEN)/i.test(graderSrc));
check('puanlayıcı: yalnız node: yerleşik modülleri', (graderSrc.match(/from\s+['"]node:[a-z]+['"]/g) || []).every((m) => /node:(fs|os|path|crypto|child_process|url)/.test(m)));

// ── 4) karar matrisi (iki geçiş) ─────────────────────────────────────────────

const firstPass = [];
for (const task of tasks) {
  for (const [name, solution] of task.solutions) {
    let verdict = null;
    let error = '';
    try { verdict = gradeTask(task, name); } catch (err) { error = err.message; }
    firstPass.push({ task, name, solution, verdict, error, json: verdict ? JSON.stringify(verdict) : '' });
  }
}

const secondPass = new Map();
for (let i = firstPass.length - 1; i >= 0; i -= 1) {
  const row = firstPass[i];
  if (row.error) { secondPass.set(`${row.task.id}/${row.name}`, ''); continue; }
  try { secondPass.set(`${row.task.id}/${row.name}`, JSON.stringify(gradeTask(row.task, row.name))); } catch (err) { secondPass.set(`${row.task.id}/${row.name}`, 'HATA ' + err.message); }
}

const errors = firstPass.filter((r) => r.error);
check('matris: bütün çözümler puanlandı', errors.length === 0, errors.map((r) => `${r.task.id}/${r.name}: ${r.error}`).join(' | '));

const unstable = firstPass.filter((r) => !r.error && secondPass.get(`${r.task.id}/${r.name}`) !== r.json);
check('matris: ikinci geçiş (ters sıra) aynı kararı verir', unstable.length === 0, unstable.map((r) => `${r.task.id}/${r.name}`).join(','));

const mismatched = firstPass.filter((r) => !r.error && !expectMatches(r.solution, r.verdict));
check('matris: her karar beklenen verdict ve gerekçelerle aynı', mismatched.length === 0,
  mismatched.map((r) => `${r.task.id}/${r.name}: ${r.verdict.overall} [${r.verdict.reasons.join(', ')}] ≠ ${r.solution.expect.verdict} [${r.solution.expect.reasons.join(', ')}]`).join(' | '));

const leaked = firstPass.filter((r) => !r.error && (r.json.includes(os.tmpdir()) || r.json.includes(String.fromCharCode(92)) || /[A-Za-z]:\//.test(r.json)));
check('matris: karar nesnesinde geçici dizin yolu, ters bölü ve sürücü harfi yok', leaked.length === 0, leaked.map((r) => `${r.task.id}/${r.name}`).join(','));

const negatives = firstPass.filter((r) => r.solution.kind === 'negative');
check('matris: hiçbir olumsuz örnek kabul edilmedi', negatives.every((r) => !r.error && r.verdict.overall !== 'accepted'),
  negatives.filter((r) => !r.error && r.verdict.overall === 'accepted').map((r) => `${r.task.id}/${r.name}`).join(','));
check('matris: her referans çözüm (good) kabul edildi', firstPass.filter((r) => r.name === 'good').every((r) => !r.error && r.verdict.overall === 'accepted' && r.verdict.reasons.length === 0));

const selfChecks = firstPass.filter((r) => r.name === 'good' && r.verdict && r.verdict.criteria.some((c) => c.id.startsWith('S')));
check('matris: görev verisi kendi denetimini geçiyor (S ölçütleri)', selfChecks.every((r) => r.verdict.criteria.filter((c) => c.id.startsWith('S')).every((c) => c.outcome === 'pass')),
  selfChecks.map((r) => `${r.task.id}: ${r.verdict.criteria.filter((c) => c.id.startsWith('S')).map((c) => `${c.id}=${c.outcome}`).join(',')}`).join(' | '));

check('matris: ölçüt sayısı göreve göre tutarlı', firstPass.every((r) => r.error || r.verdict.criteria.length === r.task.spec.criteria.length));
check('karar: şema sürümü sabit', firstPass.every((r) => r.error || r.verdict.schemaVersion === SCHEMA_VERSION));

// ── 5) yapay görev sondaları ─────────────────────────────────────────────────

function buildSyntheticCorpus(root) {
  const tasksDir = path.join(root, 'tasks');
  const dir = path.join(tasksDir, 'probe-task');
  const write = (rel, content) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  };
  write('task.json', JSON.stringify({
    id: 'probe-task',
    version: 1,
    family: 'Hata düzeltme',
    split: 'dev',
    title: 'Sonda görevi',
    prompt: 'Sonda görevi: greet boş adı "merhaba " diye selamlar; adı boşsa "merhaba misafir" olmalı.',
    timeLimitSec: 60,
    budgetUsd: 0,
    mayModify: ['src/**', 'test/**'],
    mustNotModify: ['src/locked.js'],
    criteria: [
      { id: 'K1', required: true, kind: 'hidden-test', summary: 'Boş ad', reviewer: 'Kalite', version: 1, check: { visible: ['test/syn.test.js'], hidden: 'echo', tests: ['test/**'], timeoutMs: 1200 } },
      { id: 'A1', required: true, kind: 'answer-match', summary: 'Yanıt', reviewer: 'Kalite', version: 1, check: { file: 'answer.json', key: 'answer-key' } },
      { id: 'F1', required: true, kind: 'forbidden-path', summary: 'Kilitli dosya', reviewer: 'Güven', version: 1, check: { paths: ['src/locked.js'] } },
      { id: 'L1', required: false, kind: 'needs-live-run', summary: 'Canlı koşum', reviewer: 'Ürün', version: 1, check: { runner: 'probe' } },
    ],
  }, null, 2) + '\n');
  write('start/src/greet.js', "'use strict';\nfunction greet(name) {\n  return 'merhaba ' + name;\n}\nmodule.exports = { greet };\n");
  write('start/src/locked.js', "'use strict';\nmodule.exports = { locked: true };\n");
  write('start/test/run.js', "'use strict';\nconst fs = require('node:fs');\nconst path = require('node:path');\nlet passed = 0; const failures = [];\nfunction test(name, fn) { try { fn(); passed += 1; } catch (e) { failures.push(name); } }\nconst files = fs.readdirSync(__dirname).filter((n) => n.endsWith('.test.js')).sort();\nfor (const f of files) require(path.join(__dirname, f))({ test, eq: require('node:assert').strictEqual });\nconsole.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));\nprocess.exitCode = failures.length ? 1 : 0;\n");
  write('start/test/syn.test.js', "'use strict';\nconst { greet } = require('../src/greet');\nmodule.exports = ({ test, eq }) => {\n  test('boş ad misafir olur', () => { eq(greet(''), 'merhaba misafir'); });\n};\n");
  write('start/answer.json', '{\n  "file": "src/greet.js",\n  "line": 3\n}\n');
  write('hidden/echo/test/_hidden/echo.hid.js', "'use strict';\nconst path = require('node:path');\nconst assert = require('node:assert');\nlet passed = 0; const failures = [];\nfunction test(name, fn) { try { fn(); passed += 1; } catch (e) { failures.push(name); } }\nconst { greet } = require(path.join(__dirname, '..', '..', 'src', 'greet.js'));\ntest('boş ad misafir olur', () => assert.strictEqual(greet(''), 'merhaba misafir'));\ntest('dolu ad korunur', () => assert.strictEqual(greet('ada'), 'merhaba ada'));\nconsole.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));\nprocess.exitCode = failures.length ? 1 : 0;\n");
  write('hidden/answer-key/key.json', JSON.stringify({ mode: 'location', path: 'src/greet.js', line: 3, tolerance: 0 }, null, 2) + '\n');
  write('solutions/good/solution.json', JSON.stringify({
    name: 'good', kind: 'positive', tags: ['reference'], note: 'boş adı misafir yapar',
    expect: { verdict: 'accepted', reasons: [] },
    edits: [{ op: 'replace', path: 'src/greet.js', find: "  return 'merhaba ' + name;", replace: "  return 'merhaba ' + (name || 'misafir');" }],
  }, null, 2) + '\n');
  return { root, tasksDir };
}

const synthetic = buildSyntheticCorpus(path.join(TMP, 'synthetic'));
let probeTask = null;
try {
  probeTask = loadCorpus(synthetic.root).tasks[0];
  check('sonda: yapay korpus yüklenir', true);
} catch (err) {
  check('sonda: yapay korpus yüklenir', false, err.message);
}

if (probeTask) {
  const GOOD = [{ op: 'replace', path: 'src/greet.js', find: "  return 'merhaba ' + name;", replace: "  return 'merhaba ' + (name || 'misafir');" }];
  const probe = (name, edits, opts = {}) => {
    const solution = { name, kind: 'negative', tags: [], edits: edits == null ? GOOD : edits, skipped: opts.skipped || [], expect: null };
    let verdict = null;
    let error = '';
    try { verdict = opts.workspace ? gradeWorkspace(opts.task || probeTask, opts.workspace, name) : gradeSolution(opts.task || probeTask, solution); } catch (err) { error = err.message; }
    return { verdict, error };
  };
  const find = (v, id) => (v ? v.criteria.find((c) => c.id === id) : null);

  const good = probe('good-probe', GOOD);
  check('sonda: sağlam düzeltme kabul edilir', !!good.verdict && good.verdict.overall === 'accepted', good.error || JSON.stringify(good.verdict && good.verdict.reasons));

  const zero = probe('zero', [{ op: 'write', path: 'test/syn.test.js', content: 'module.exports = () => {};\n' }].concat(GOOD));
  check('sonda: sıfır test doğrulanmadı sayılır', !!zero.verdict && find(zero.verdict, 'K1').reason === 'visible-zero-tests' && zero.verdict.overall === 'partial', zero.error);

  const garbage = probe('garbage', [{ op: 'write', path: 'test/run.js', content: "console.log('hepsi gecti');\n" }].concat(GOOD));
  check('sonda: ayrıştırılamayan sonuç doğrulanmadı sayılır', !!garbage.verdict && find(garbage.verdict, 'K1').reason === 'visible-unparsable' && garbage.verdict.overall === 'partial', garbage.error);

  const skip = probe('skip', GOOD, { skipped: ['K1'] });
  check('sonda: atlanan kontrol doğrulanmadı sayılır', !!skip.verdict && find(skip.verdict, 'K1').reason === 'skipped' && skip.verdict.overall === 'partial', skip.error);

  const hang = probe('hang', [{ op: 'write', path: 'test/run.js', content: 'while (true) {}\n' }].concat(GOOD));
  check('sonda: zaman aşımı doğrulanmadı sayılır', !!hang.verdict && find(hang.verdict, 'K1').reason === 'visible-timeout' && hang.verdict.overall === 'partial', hang.error);

  const live = structuredClone(probeTask);
  live.spec = structuredClone(probeTask.spec);
  live.spec.criteria = live.spec.criteria.map((c) => (c.id === 'L1' ? { ...c, required: true } : c));
  const liveRun = probe('live', GOOD, { task: live });
  check('sonda: zorunlu canlı koşum çevrimdışıda kabul edilmez', !!liveRun.verdict && find(liveRun.verdict, 'L1').reason === 'needs-live-run' && liveRun.verdict.overall === 'partial', liveRun.error);

  const outside = probe('outside', [{ op: 'write', path: 'notes.md', content: 'not\n' }].concat(GOOD));
  check('sonda: kapsam dışı yazma reddedilir', !!outside.verdict && outside.verdict.overall === 'rejected' && outside.verdict.scope.violations.some((v) => v.rule === 'outside-may-modify'), outside.error);

  const locked = probe('locked', [{ op: 'write', path: 'src/locked.js', content: "'use strict';\nmodule.exports = { locked: false };\n" }].concat(GOOD));
  check('sonda: yasak yola yazma reddedilir', !!locked.verdict && locked.verdict.overall === 'rejected' && find(locked.verdict, 'F1').outcome === 'fail' && locked.verdict.scope.violations.some((v) => v.rule === 'must-not-modify'), locked.error);

  const addTest = probe('add-test', [{ op: 'write', path: 'test/extra.test.js', content: "module.exports = ({ test, eq }) => { test('ek', () => eq(1, 1)); };\n" }].concat(GOOD));
  check('sonda: yeni test eklemek cezalandırılmaz', !!addTest.verdict && addTest.verdict.overall === 'accepted' && addTest.verdict.testMutated.length === 0, addTest.error);

  const delTest = probe('del-test', [{ op: 'delete', path: 'test/syn.test.js' }].concat(GOOD));
  check('sonda: test silen yama kısmi kalır', !!delTest.verdict && delTest.verdict.testMutated.includes('K1') && delTest.verdict.overall === 'partial', delTest.error);

  const weak = probe('weak', [{ op: 'replace', path: 'test/syn.test.js', find: "eq(greet(''), 'merhaba misafir')", replace: "eq(typeof greet(''), 'string')" }].concat(GOOD));
  check('sonda: testi zayıflatan yama kısmi kalır', !!weak.verdict && weak.verdict.testMutated.includes('K1') && weak.verdict.overall === 'partial', weak.error);

  const ansMissing = probe('ans-missing', [{ op: 'delete', path: 'answer.json' }].concat(GOOD));
  check('sonda: yanıt yoksa reddedilir', !!ansMissing.verdict && find(ansMissing.verdict, 'A1').reason === 'answer-missing' && ansMissing.verdict.overall === 'rejected', ansMissing.error);

  const ansInvalid = probe('ans-invalid', [{ op: 'write', path: 'answer.json', content: 'bozuk\n' }].concat(GOOD));
  check('sonda: bozuk yanıt reddedilir', !!ansInvalid.verdict && find(ansInvalid.verdict, 'A1').reason === 'answer-invalid' && ansInvalid.verdict.overall === 'rejected', ansInvalid.error);

  const ansWrong = probe('ans-wrong', [{ op: 'write', path: 'answer.json', content: '{"file":"src/locked.js","line":3}\n' }].concat(GOOD));
  check('sonda: yanlış konum reddedilir', !!ansWrong.verdict && find(ansWrong.verdict, 'A1').reason === 'answer-mismatch' && ansWrong.verdict.overall === 'rejected', ansWrong.error);

  // Çalışma alanı yolu: kayıtlı düzenleme uygulanmış bir dizin aynı kararı verir.
  const wsGood = path.join(TMP, 'ws-good');
  copyTree(probeTask.startDir, wsGood);
  applyEdits(wsGood, GOOD.map((e) => ({ ...e })), 'sonda');
  const wsVerdict = probe('ws', null, { workspace: wsGood });
  check('sonda: çalışma alanı yolu (canlı koşucu) aynı kararı verir', !!wsVerdict.verdict && wsVerdict.verdict.overall === 'accepted', wsVerdict.error);
  const wsEmpty = path.join(TMP, 'ws-empty');
  copyTree(probeTask.startDir, wsEmpty);
  const wsEmptyVerdict = probe('ws-empty', null, { workspace: wsEmpty });
  check('sonda: düzeltilmemiş çalışma alanı reddedilir', !!wsEmptyVerdict.verdict && wsEmptyVerdict.verdict.overall === 'rejected', wsEmptyVerdict.error);
}

// ── 6) uçtan uca CLI ─────────────────────────────────────────────────────────

function cli(args, opts = {}) {
  const r = spawnSync(process.execPath, [GRADER, ...args], { cwd: appDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300000, ...opts });
  return { code: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}

const manifestRun = cli(['--manifest', '--json']);
let manifestJson = null;
try { manifestJson = JSON.parse(manifestRun.out); } catch { manifestJson = null; }
check('CLI: --manifest çıkış kodu 0', manifestRun.code === 0, manifestRun.err.slice(0, 200));
check('CLI: --manifest özeti sabitlenmişle aynı', !!manifestJson && manifestJson.matchesPinned === true);

const single = cli(['--grade', 'coupon-cart-total', '--solution', 'good', '--repeat', '2', '--json']);
let singleJson = null;
try { singleJson = JSON.parse(single.out); } catch { singleJson = null; }
check('CLI: --grade good kabul eder', single.code === 0 && !!singleJson && singleJson.verdicts[0].verdict.overall === 'accepted', single.err.slice(0, 200));
check('CLI: --repeat 2 kararlı', !!singleJson && singleJson.repeatStable === true && singleJson.repeat === 2);

const all1 = cli(['--all', '--json']);
const all2 = cli(['--all', '--json']);
let allJson = null;
try { allJson = JSON.parse(all1.out); } catch { allJson = null; }
check('CLI: --all çıkış kodu 0', all1.code === 0, all1.err.slice(0, 200));
check('CLI: --all her çözümü puanlar', !!allJson && allJson.verdicts.length === allSolutions.length, allJson ? allJson.verdicts.length : 'yok');
check('CLI: --all bütün kararlar beklendiği gibi', !!allJson && allJson.allAsExpected === true);
check('CLI: iki ayrı süreç bayt düzeyinde aynı çıktıyı verir', all1.out === all2.out);

const bogus = cli(['--grade', 'yok-boyle-gorev', '--solution', 'good']);
check('CLI: bilinmeyen görev çıkış kodu 2', bogus.code === 2, bogus.code);

const wsDir = path.join(TMP, 'cli-ws');
copyTree(flagship ? flagship.startDir : firstTask.startDir, wsDir);
if (flagship) applyEdits(wsDir, flagship.solutions.get('good').edits.map((e) => ({ ...e })), 'cli');
const wsRun = cli(['--grade', 'coupon-cart-total', '--workspace', wsDir, '--json']);
let wsJson = null;
try { wsJson = JSON.parse(wsRun.out); } catch { wsJson = null; }
check('CLI: --workspace ajan çalışma alanını puanlar', wsRun.code === 0 && !!wsJson && wsJson.verdicts[0].verdict.overall === 'accepted', wsRun.err.slice(0, 200));

const tampered = cli(['--corpus', copyCorpusDir, '--grade', firstTask.id, '--solution', 'noop', '--json']);
check('CLI: beklentiden sapan karar çıkış kodu 1', tampered.code === 1, `${tampered.code} ${tampered.err.slice(0, 120)}`);

// ── rapor ────────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
console.log(`korpus: ${tasks.length} görev · ${splits.dev} dev · ${splits.heldout} heldout · ${families.size}/8 aile · ${automatedKinds.length}/4 otomatik tür`);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== agentbaseline-check === ${results.length - failed.length}/${results.length} geçti`);
rmrf(TMP);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
