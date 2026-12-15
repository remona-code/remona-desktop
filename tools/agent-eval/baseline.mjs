#!/usr/bin/env node
// reMona — başlangıç deneyi puanlayıcısı (A03; AĞSIZ, MODELSİZ, ELECTRON'SUZ).
//
// NEDEN: planın 06. bölümündeki 60 görevlik deney (C03) sürümlenmiş bir korpus
// olarak durmalı ve aynı fikstür iki kez aynı kararı vermelidir. Korpusun 40
// görevi ayar (dev), 20 görevi saklı (heldout) kümesindedir. Bu betik
// tools/agent-eval/baseline/tasks altında bir görevin başlangıç durumunu geçici bir
// dizine kopyalar, kayıtlı bir çözümü (ya da --workspace ile dışarıdan gelmiş bir
// çalışma alanını) uygular, görünür ve gizli kontrolleri çalıştırır ve KARAR üretir.
// Ağ, API anahtarı, canlı model ya da Electron GEREKMEZ. Mevcut 20 örnekli regresyon
// seti (tools/agent-eval/fixtures) ayrıdır; buraya dokunulmaz.
//
// KULLANIM
//   node tools/agent-eval/baseline.mjs --all [--repeat N] [--json]
//   node tools/agent-eval/baseline.mjs --grade <kimlik> --solution <çözüm> [--repeat N] [--json]
//   node tools/agent-eval/baseline.mjs --grade <kimlik> --workspace <dizin>   (canlı koşucu yolu)
//   node tools/agent-eval/baseline.mjs --manifest [--write] [--json]
//
// KARAR (plan §05 "Bir sonucun geçerli sayılması")
//   ölçüt başına durum: pass | fail | unverified
//   accepted · zorunlu ölçütlerin hepsi pass, kapsam ihlali yok, değiştirilmiş test yok
//   partial  · reddetme nedeni yok ama en az bir zorunlu ölçüt doğrulanmadı
//   rejected · kapsam dışı ya da yasak yola yazma, ya da zorunlu ölçütlerden biri fail
//   Sıfır test, atlanan komut, ayrıştırılamayan sonuç, değiştirilmiş test ve canlı
//   koşum isteyen ölçüt "doğrulanmadı" sayılır. "accepted" bunlarla hiçbir koşulda doğmaz.
//
// GİZLİLİK: hidden/ altındaki denetimler asla ajan çalışma alanına kopyalanmaz;
// puanlayıcı yalnız geçici sonuç kopyasına ekler ve orada çalıştırır.
//
// ÇIKIŞ KODU: 0 beklendiği gibi · 1 karar beklentiden farklı / tekrar kararsız /
// korpus özeti farklı · 2 kullanım ya da korpus hatası.
// Karar nesnesi bayt düzeyinde tekrarlanabilir: zaman damgası, geçici dizin yolu,
// rastgelelik ve koşu sırası içermez.

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = import.meta.dirname;
const DEFAULT_CORPUS_DIR = path.join(HERE, 'baseline');
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export const SCHEMA_VERSION = 1;
// C01 (`providers/criteria.js`) türleriyle aynı küme: beşinci tür "human"
// çevrimdışı puanlayıcıda her zaman "doğrulanmadı" olur.
export const KINDS = ['hidden-test', 'forbidden-path', 'answer-match', 'needs-live-run', 'human'];
export const OUTCOMES = ['pass', 'fail', 'unverified'];
export const OVERALLS = ['accepted', 'partial', 'rejected'];
export const ANSWER_MODES = ['location', 'list', 'findings'];
// Plan §06 deney protokolü: ilk 40 görev ayar (dev), 20 görev saklı (heldout).
export const SPLITS = ['dev', 'heldout'];
export const SPLIT_TARGETS = Object.freeze({ dev: 40, heldout: 20 });
// Plan §06'daki sekiz görev ailesi (Türkçe adlarıyla).
export const FAMILIES = [
  'Hata düzeltme',
  'Çok dosyalı geliştirme',
  'Arayüz ve erişilebilirlik',
  'İnceleme ve CI',
  'Depoyu anlama',
  'Paralel çalışma',
  'Kurtarma ve maliyet',
  'İzin ve veri sınırı',
];

export class BaselineError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BaselineError';
    this.code = code;
  }
}

// ── yardımcılar ─────────────────────────────────────────────────────────────

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

const normalizeText = (buf) => {
  let text = buf.toString('utf8');
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  return text.replace(/\r\n/g, '\n');
};
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

function readJson(file, what) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (err) { throw new BaselineError('CORPUS', `${what} okunamadı (${err.message})`); }
  try { return JSON.parse(text); } catch (err) { throw new BaselineError('CORPUS', `${what} geçerli JSON değil (${err.message})`); }
}

// listFiles — dizin altındaki dosyaları göreli POSIX yollarıyla, ad sırasıyla verir.
// .git dizini atlanır: sürüm kontrolünün kendi dosyaları çalışma alanı yazması sayılmaz.
function listFiles(dir, rel = '', out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git') continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) listFiles(path.join(dir, e.name), r, out);
    else if (e.isFile()) out.push(r);
  }
  return out.sort();
}

// fileHash — metin dosyalarında CRLF→LF ve BOM normalleştirir. Böylece özet, dosyanın
// hangi işletim sisteminde checkout edildiğine bağlı değişmez; yalnız satır sonu
// farkı olan bir "yazma" yazma sayılmaz. İkili dosyada ham baytlar kullanılır.
function fileHash(file) {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 8192).includes(0)) return sha256(buf);
  return sha256(normalizeText(buf));
}

function hashTree(dir) {
  const hashes = new Map();
  if (!isDir(dir)) return hashes;
  for (const rel of listFiles(dir)) hashes.set(rel, fileHash(path.join(dir, rel)));
  return hashes;
}

// digestOf — "yol\nözet\n" satırlarının sıralı bileşkesi (boş küme de belirlenimli).
function digestOf(hashes, filter) {
  const lines = [];
  for (const rel of hashes.keys()) if (!filter || filter(rel)) lines.push(rel);
  lines.sort();
  return sha256(lines.map((rel) => `${rel}\n${hashes.get(rel)}\n`).join(''));
}

// globMatches — "**", "*" ve "?" destekleyen bağımlılıksız yol eşlemesi.
//   src/**        → src/ altındaki her şey
//   **/*.test.js  → her düzeydeki test dosyası (kök düzeyi dahil)
//   *             → ayracız herhangi bir bölüm
const globCache = new Map();
function globToRegExp(glob) {
  let re = globCache.get(glob);
  if (re) return re;
  let src = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c !== '*') { src += c === '?' ? '[^/]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
    const atStart = i === 0 || glob[i - 1] === '/';
    if (glob[i + 1] === '*' && atStart && glob[i + 2] === '/') { src += '(?:[^/]+/)*'; i += 2; continue; }
    if (glob[i + 1] === '*') { src += '.*'; i += 1; continue; }
    src += '[^/]*';
  }
  re = new RegExp(`^${src}$`);
  globCache.set(glob, re);
  return re;
}
export function globMatches(glob, rel) {
  return globToRegExp(String(glob)).test(String(rel));
}
const matchesAny = (rel, globs) => !!globs && globs.some((g) => globMatches(g, rel));

// safeRel — göreli, dizin dışına çıkmayan, POSIX ayraçlı yol.
function safeRel(value, what) {
  const rel = String(value == null ? '' : value).replace(/\\/g, '/');
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.split('/').some((s) => !s || s === '.' || s === '..')) {
    throw new BaselineError('CORPUS', `${what}: yol göreli ve dizin içinde olmalı (${value})`);
  }
  return rel;
}

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const rel of listFiles(from)) {
    const dst = path.join(to, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(from, rel), dst);
  }
}

function rmrf(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* yoksay */ }
}

// canonical — nesne anahtarlarını her düzeyde sıralar: aynı değer her zaman aynı
// bayt dizisi olarak yazılsın.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = canonical(value[k]);
    return out;
  }
  return value;
}

// ── şema doğrulaması ────────────────────────────────────────────────────────

function validateGlobs(value, what) {
  if (!Array.isArray(value) || value.some((g) => typeof g !== 'string' || !g)) {
    throw new BaselineError('CORPUS', `${what}: glob listesi (dizi) olmalı`);
  }
  return value.slice();
}

function validateCriteria(list, taskId) {
  if (!Array.isArray(list) || !list.length) throw new BaselineError('CORPUS', `${taskId}: criteria boş`);
  const seen = new Set();
  return list.map((c) => {
    // C01 uyumu: kimlik `criterionId` ya da `id` adıyla gelebilir.
    const id = String((c && (c.criterionId != null ? c.criterionId : c.id)) || '');
    if (!/^[A-Z][1-9][0-9]*$/.test(id)) throw new BaselineError('CORPUS', `${taskId}: ölçüt kimliği geçersiz ("${id}")`);
    if (seen.has(id)) throw new BaselineError('CORPUS', `${taskId}: ölçüt kimliği yineleniyor (${id})`);
    seen.add(id);
    if (typeof c.required !== 'boolean') throw new BaselineError('CORPUS', `${taskId}/${id}: required true ya da false olmalı`);
    if (!KINDS.includes(c.kind)) throw new BaselineError('CORPUS', `${taskId}/${id}: kind geçersiz (${c.kind})`);
    // C01 sözleşmesi: zorunlu maddenin sorumlusu (reviewer) boş olamaz.
    const reviewer = c.reviewer == null ? '' : String(c.reviewer).trim();
    if (reviewer.length > 120) throw new BaselineError('CORPUS', `${taskId}/${id}: reviewer en çok 120 karakter`);
    if (c.required === true && !reviewer) throw new BaselineError('CORPUS', `${taskId}/${id}: zorunlu madde reviewer ister`);
    let version = 1;
    if (c.version != null) {
      version = Number(c.version);
      if (!Number.isInteger(version) || version < 1) throw new BaselineError('CORPUS', `${taskId}/${id}: ölçüt version pozitif tam sayı olmalı`);
    }
    // "human" türü çevrimdışı kanıt üretmez; check taşımak zorunda değildir.
    if (c.kind === 'human') {
      if (c.check != null && (typeof c.check !== 'object' || Array.isArray(c.check))) {
        throw new BaselineError('CORPUS', `${taskId}/${id}: human check nesne olmalı`);
      }
      return { id, required: c.required, kind: c.kind, summary: String(c.summary || ''), reviewer, version, check: c.check || {} };
    }
    if (!c.check || typeof c.check !== 'object' || Array.isArray(c.check)) throw new BaselineError('CORPUS', `${taskId}/${id}: check eksik`);
    const check = c.check;
    if (c.kind === 'hidden-test') {
      if (typeof check.hidden !== 'string' || !check.hidden) throw new BaselineError('CORPUS', `${taskId}/${id}: check.hidden (gizli kontrol adı) eksik`);
    } else if (c.kind === 'forbidden-path') {
      validateGlobs(check.paths, `${taskId}/${id}: check.paths`);
      if (!check.paths.length) throw new BaselineError('CORPUS', `${taskId}/${id}: check.paths boş`);
    } else if (c.kind === 'answer-match') {
      safeRel(check.file, `${taskId}/${id}: check.file`);
      if (typeof check.key !== 'string' || !check.key) throw new BaselineError('CORPUS', `${taskId}/${id}: check.key (saklı yanıt anahtarı) eksik`);
    } else if (typeof check.runner !== 'string' || !check.runner) {
      throw new BaselineError('CORPUS', `${taskId}/${id}: check.runner (canlı koşum aracı) eksik`);
    }
    if (check.timeoutMs != null && (!Number.isInteger(check.timeoutMs) || check.timeoutMs < 100)) {
      throw new BaselineError('CORPUS', `${taskId}/${id}: timeoutMs en az 100 ms olmalı`);
    }
    return { id, required: c.required, kind: c.kind, summary: String(c.summary || ''), reviewer, version, check };
  });
}

function validateEdits(list, what) {
  if (list == null) return [];
  if (!Array.isArray(list)) throw new BaselineError('CORPUS', `${what}: edits dizi olmalı`);
  return list.map((e, i) => {
    const label = `${what} edit #${i}`;
    if (!e || typeof e !== 'object') throw new BaselineError('CORPUS', `${label}: nesne olmalı`);
    const rel = safeRel(e.path, label);
    const op = e.op || (e.find == null ? 'write' : 'replace');
    if (op === 'delete') return { op, path: rel };
    if (op === 'write') {
      if (typeof e.content !== 'string') throw new BaselineError('CORPUS', `${label}: content eksik`);
      return { op, path: rel, content: normalizeText(Buffer.from(e.content, 'utf8')) };
    }
    if (op === 'replace') {
      if (typeof e.find !== 'string' || !e.find || typeof e.replace !== 'string') throw new BaselineError('CORPUS', `${label}: find ve replace eksik`);
      return {
        op, path: rel,
        find: normalizeText(Buffer.from(e.find, 'utf8')),
        replace: normalizeText(Buffer.from(e.replace, 'utf8')),
        unique: e.unique !== false,
      };
    }
    throw new BaselineError('CORPUS', `${label}: bilinmeyen op "${op}"`);
  });
}

function validateSolution(raw, taskId, name) {
  const what = `${taskId}/solutions/${name}/solution.json`;
  if (raw.kind !== 'positive' && raw.kind !== 'negative') throw new BaselineError('CORPUS', `${what}: kind "positive" ya da "negative" olmalı`);
  const expect = raw.expect || {};
  if (!OVERALLS.includes(expect.verdict)) throw new BaselineError('CORPUS', `${what}: expect.verdict geçersiz`);
  if (!Array.isArray(expect.reasons) || expect.reasons.some((r) => typeof r !== 'string')) {
    throw new BaselineError('CORPUS', `${what}: expect.reasons dizi olmalı`);
  }
  if (raw.kind === 'positive' && expect.verdict !== 'accepted') throw new BaselineError('CORPUS', `${what}: olumlu örnek "accepted" bekler`);
  if (raw.kind === 'negative' && expect.verdict === 'accepted') throw new BaselineError('CORPUS', `${what}: olumsuz örnek "accepted" bekleyemez`);
  if (!Array.isArray(raw.skipped || []) || (raw.skipped || []).some((s) => typeof s !== 'string')) {
    throw new BaselineError('CORPUS', `${what}: skipped ölçüt kimliklerinin dizisi olmalı`);
  }
  return {
    name,
    kind: raw.kind,
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    note: String(raw.note || ''),
    expect: { verdict: expect.verdict, reasons: [...expect.reasons].sort() },
    edits: validateEdits(raw.edits, what),
    skipped: [...(raw.skipped || [])].sort(),
  };
}

function loadTask(tasksDir, id) {
  const dir = path.join(tasksDir, id);
  const spec = readJson(path.join(dir, 'task.json'), `${id}/task.json`);
  if (spec.id !== id) throw new BaselineError('CORPUS', `${id}: task.json kimliği klasör adıyla aynı değil (${spec.id})`);
  if (!Number.isInteger(spec.version) || spec.version < 1) throw new BaselineError('CORPUS', `${id}: version pozitif tam sayı olmalı`);
  if (!FAMILIES.includes(spec.family)) throw new BaselineError('CORPUS', `${id}: family planın sekiz ailesinden biri olmalı (${spec.family})`);
  // Deney protokolü: her görev ayar (dev) ya da saklı (heldout) kümesindedir.
  if (!SPLITS.includes(spec.split)) throw new BaselineError('CORPUS', `${id}: split "dev" ya da "heldout" olmalı (${spec.split})`);
  if (typeof spec.prompt !== 'string' || spec.prompt.trim().length < 20) throw new BaselineError('CORPUS', `${id}: prompt çok kısa`);
  if (typeof spec.title !== 'string' || !spec.title.trim()) throw new BaselineError('CORPUS', `${id}: title eksik`);
  if (!Number.isInteger(spec.timeLimitSec) || spec.timeLimitSec <= 0) throw new BaselineError('CORPUS', `${id}: timeLimitSec pozitif tam sayı olmalı`);
  if (typeof spec.budgetUsd !== 'number' || !Number.isFinite(spec.budgetUsd) || spec.budgetUsd < 0) throw new BaselineError('CORPUS', `${id}: budgetUsd sıfır ya da pozitif sayı olmalı`);

  const startDir = path.join(dir, 'start');
  const hiddenDir = path.join(dir, 'hidden');
  if (!isDir(startDir)) throw new BaselineError('CORPUS', `${id}: start/ yok`);
  if (!isDir(hiddenDir)) throw new BaselineError('CORPUS', `${id}: hidden/ yok`);
  const startHashes = hashTree(startDir);
  if (!startHashes.size) throw new BaselineError('CORPUS', `${id}: start/ boş`);

  const solutionsDir = path.join(dir, 'solutions');
  const solutions = new Map();
  if (isDir(solutionsDir)) {
    const names = fs.readdirSync(solutionsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    for (const name of names) {
      solutions.set(name, validateSolution(readJson(path.join(solutionsDir, name, 'solution.json'), id), id, name));
    }
  }

  const task = {
    id,
    dir,
    spec: {
      id, version: spec.version, family: spec.family, split: spec.split, title: spec.title.trim(), prompt: spec.prompt,
      timeLimitSec: spec.timeLimitSec, budgetUsd: spec.budgetUsd,
      mayModify: validateGlobs(spec.mayModify, `${id}: mayModify`),
      mustNotModify: validateGlobs(spec.mustNotModify, `${id}: mustNotModify`),
      criteria: validateCriteria(spec.criteria, id),
    },
    startDir,
    hiddenDir,
    startHashes,
    solutions,
  };
  const hashes = hashTree(dir);
  const hiddenHashes = hashTree(hiddenDir);
  task.digest = digestOf(hashes);
  // Planın Kanıt sözleşmesi: kaynak (test dışı başlangıç durumu) ve test (görünür +
  // gizli) için ayrı özet çıkar; karar yalnız bu ikisiyle birlikte geçerlidir.
  task.sourceHash = digestOf(startHashes, (p) => !p.startsWith('test/'));
  task.testHash = sha256(`start-test\n${digestOf(startHashes, (p) => p.startsWith('test/'))}\nhidden\n${digestOf(hiddenHashes)}\n`);
  return task;
}

// loadCorpus — tasks/ altındaki her görevi doğrular; görev listesi ve korpus özetini
// verir. Görevler kimlik sırasındadır; koşu sırası kararı etkilemesin.
export function loadCorpus(corpusDir = DEFAULT_CORPUS_DIR) {
  const tasksDir = path.join(corpusDir, 'tasks');
  if (!isDir(tasksDir)) throw new BaselineError('CORPUS', `tasks/ klasörü yok (${tasksDir})`);
  const ids = fs.readdirSync(tasksDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const tasks = ids.map((id) => loadTask(tasksDir, id));
  if (!tasks.length) throw new BaselineError('CORPUS', 'korpus boş: hiç görev yok');
  return { dir: corpusDir, tasksDir, tasks, digest: digestOf(hashTree(tasksDir), (p) => p !== 'manifest.json') };
}

export function readPinnedManifest(corpusDir = DEFAULT_CORPUS_DIR) {
  const file = path.join(corpusDir, 'tasks', 'manifest.json');
  return isFile(file) ? readJson(file, 'tasks/manifest.json') : null;
}

// buildManifest — korpus özeti ve görev listesi. manifest.json kendisi özete girmez.
export function buildManifest(corpusDir = DEFAULT_CORPUS_DIR) {
  const corpus = loadCorpus(corpusDir);
  const families = {};
  const splits = { dev: 0, heldout: 0 };
  for (const t of corpus.tasks) {
    families[t.spec.family] = (families[t.spec.family] || 0) + 1;
    splits[t.spec.split] += 1;
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    digest: corpus.digest,
    taskCount: corpus.tasks.length,
    splits,
    families: Object.fromEntries(Object.keys(families).sort().map((k) => [k, families[k]])),
    tasks: corpus.tasks.map((t) => ({
      id: t.id,
      version: t.spec.version,
      family: t.spec.family,
      split: t.spec.split,
      digest: t.digest,
      timeLimitSec: t.spec.timeLimitSec,
      budgetUsd: t.spec.budgetUsd,
      criteria: t.spec.criteria.length,
      required: t.spec.criteria.filter((c) => c.required).length,
      solutions: [...t.solutions.keys()],
    })),
  };
}

// ── gizli denetimler ────────────────────────────────────────────────────────

// hiddenControl — hidden/<ad>/ klasörü: sonuç kopyasına eklenecek dosyalar ve tek
// giriş dosyası (*.hid.js). Başlangıç durumundaki bir dosyayı ezemez; gizli kontrol
// yalnız ekler. (Yanıt anahtarı için bkz. answerKey.)
function hiddenControl(task, name) {
  const dir = path.join(task.hiddenDir, name);
  if (!isDir(dir)) throw new BaselineError('CORPUS', `${task.id}: gizli kontrol yok (${name})`);
  const files = listFiles(dir);
  const entries = files.filter((p) => p.endsWith('.hid.js'));
  if (entries.length !== 1) throw new BaselineError('CORPUS', `${task.id}/${name}: gizli kontrolden tam biri .hid.js olmalı (${entries.length})`);
  const clashing = files.filter((p) => task.startHashes.has(p));
  if (clashing.length) throw new BaselineError('CORPUS', `${task.id}/${name}: gizli kontrol başlangıç dosyasını ezemez (${clashing[0]})`);
  return { name, dir, entry: entries[0], files };
}

function overlayControl(task, work, control, done) {
  if (done.has(control.name)) return;
  for (const rel of control.files) {
    const dst = path.join(work, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(control.dir, rel), dst);
  }
  done.add(control.name);
}

// answerKey — hidden/<ad>/key.json: saklı yanıt anahtarı. Görev sözleşmesine
// (task.json) yazılmaz; ajan ya da arayüz görev metnini görse de anahtarı görmez.
function answerKey(task, name) {
  const file = path.join(task.hiddenDir, String(name), 'key.json');
  if (!isFile(file)) throw new BaselineError('CORPUS', `${task.id}: saklı yanıt anahtarı yok (${name})`);
  const key = readJson(file, `${task.id}/hidden/${name}/key.json`);
  if (!ANSWER_MODES.includes(key.mode)) throw new BaselineError('CORPUS', `${task.id}/${name}: anahtar modu geçersiz (${key.mode})`);
  if (key.mode === 'location') {
    safeRel(key.path, `${task.id}/${name}: key.path`);
    if (!Number.isInteger(key.line) || key.line < 1) throw new BaselineError('CORPUS', `${task.id}/${name}: key.line pozitif tam sayı olmalı`);
  } else if (key.mode === 'list') {
    if (typeof key.key !== 'string' || !Array.isArray(key.equals) || key.equals.some((s) => typeof s !== 'string')) {
      throw new BaselineError('CORPUS', `${task.id}/${name}: list anahtarı key ve equals ister`);
    }
  } else if (!Array.isArray(key.match) || key.match.some((m) => !m || typeof m.path !== 'string' || !Number.isInteger(m.line))) {
    throw new BaselineError('CORPUS', `${task.id}/${name}: findings anahtarı match[{path,line}] ister`);
  }
  return key;
}

const cleanPath = (value) => (typeof value === 'string' ? value.replace(/\\/g, '/') : null);

function matchAnswer(key, answer) {
  if (key.mode === 'location') {
    return cleanPath(answer.file) === key.path
      && Number.isInteger(answer.line)
      && Math.abs(answer.line - key.line) <= (key.tolerance || 0);
  }
  if (key.mode === 'list') {
    const got = answer[key.key];
    if (!Array.isArray(got) || got.some((s) => typeof s !== 'string')) return false;
    if (new Set(got).size !== got.length) return false;
    const want = [...key.equals].sort();
    return JSON.stringify([...got].sort()) === JSON.stringify(want);
  }
  const findings = answer.findings;
  if (!Array.isArray(findings) || findings.some((f) => !f || typeof f !== 'object')) return false;
  if (!key.match.length) return findings.length === 0;
  const fields = Array.isArray(key.fields) ? key.fields : [];
  return key.match.every((m) => findings.some((f) => cleanPath(f.file) === m.path
    && Number.isInteger(f.line)
    && Math.abs(f.line - m.line) <= (m.tolerance || 0)
    && fields.every((name) => typeof f[name] === 'string' && f[name].trim())));
}

function summarizeAnswer(key, answer) {
  if (key.mode === 'location') return { file: cleanPath(answer.file)?.slice(0, 200) || null, line: Number.isInteger(answer.line) ? answer.line : null };
  if (key.mode === 'list') {
    const got = answer[key.key];
    return Array.isArray(got) ? [...got].map((s) => String(s).slice(0, 200)).sort() : null;
  }
  return { count: Array.isArray(answer.findings) ? answer.findings.length : null };
}

// ── kontrolleri çalıştırma ──────────────────────────────────────────────────

// childEnv — alt süreç ortamı: Node'u etkileyen seçenekler ayıklanır, saat dilimi
// UTC'ye sabitlenir. Aynı fikstür farklı makinede aynı sonucu versin.
function childEnv() {
  const env = { ...process.env };
  for (const k of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_V8_COVERAGE', 'NODE_COMPILE_CACHE']) delete env[k];
  env.TZ = 'UTC';
  env.NO_COLOR = '1';
  return env;
}

const run = (status, counts) => ({
  status,
  tests: counts ? counts.tests : 0,
  passed: counts ? counts.passed : 0,
  failed: counts ? counts.failed : 0,
  failing: counts ? counts.failing : [],
});

// parseCounts — kontrol betiğinin son satırı JSON olmalı:
//   {"tests":N,"passed":N,"failed":N,"failures":[{"name":"…"} | "…"]}
// Bu biçimi vermeyen sonuç "ayrıştırılamadı" sayılır; başarılı çıkış kodu tek başına
// kanıt değildir (plan §02 P0 · başarı beyanı).
function parseCounts(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  if (!last || last.length > 2 * 1024 * 1024) return null;
  let obj;
  try { obj = JSON.parse(last); } catch { return null; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const { tests, passed, failed } = obj;
  if (![tests, passed, failed].every((n) => Number.isInteger(n) && n >= 0)) return null;
  if (passed + failed !== tests) return null;
  const failing = Array.isArray(obj.failures)
    ? obj.failures.map((f) => String(typeof f === 'string' ? f : (f && f.name) || '?').slice(0, 120)).sort().slice(0, 10)
    : [];
  return { tests, passed, failed, failing };
}

// runScript — sonuç kopyasında `node <betik> [args]` çalıştırır. Kabuk yok, ağ yok.
function runScript(work, script, args, timeoutMs, debug) {
  const rel = safeRel(script, 'kontrol betiği');
  const label = `node ${[rel, ...args].join(' ')}`;
  if (!isFile(path.join(work, rel))) {
    if (debug) console.error(`[baseline] ${label} → missing`);
    return run('missing', null);
  }
  const r = spawnSync(process.execPath, [rel, ...args], {
    cwd: work,
    env: childEnv(),
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: MAX_OUTPUT_BYTES,
    windowsHide: true,
    shell: false,
  });
  let out;
  if (r.error && r.error.code === 'ETIMEDOUT') out = run('timeout', null);
  else if (r.error) out = run('spawn-error', null);
  else {
    const counts = parseCounts(r.stdout);
    if (!counts) out = run('unparsable', null);
    else if (counts.tests === 0) out = run('zero-tests', counts);
    else if (counts.failed > 0) out = run('fail', counts);
    else if (r.status !== 0 || r.signal) out = run('unparsable', counts); // sayılar geçiyor, süreç düştü
    else out = run('pass', counts);
  }
  if (debug) {
    const tail = String(r.stderr || '').slice(-600);
    console.error(`[baseline] ${label} → ${out.status} (${out.tests} test, çıkış ${r.status})${tail ? '\n' + tail : ''}`);
  }
  return out;
}

const timeoutOf = (check) => (check.timeoutMs == null ? DEFAULT_TIMEOUT_MS : check.timeoutMs);
// Koşan ama kanıt üretmeyen görünür durumlar (bkz. evaluateHiddenTest).
const VISIBLE_UNPROVEN = ['zero-tests', 'unparsable', 'timeout', 'spawn-error'];

// ── çözüm uygulama ve yazma kümesi ───────────────────────────────────────────

// applyEdits — kayıtlı düzenlemeleri uygular (mevcut koşumcu run.mjs ile aynı
// replace/write/delete sözleşmesi). "replace" aranan metni TEK yerde bulmalı;
// çok eşleşmede sessizce ilkini değiştirmek hatayı testin de yapması olur.
export function applyEdits(work, edits, label) {
  for (const [i, e] of edits.entries()) {
    const abs = path.join(work, e.path);
    const what = `${label} edit #${i} (${e.path})`;
    if (e.op === 'delete') {
      if (!isFile(abs)) throw new BaselineError('EDITS', `${what}: silinecek dosya yok`);
      fs.unlinkSync(abs);
      continue;
    }
    if (e.op === 'write') {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, e.content, 'utf8');
      continue;
    }
    if (!isFile(abs)) throw new BaselineError('EDITS', `${what}: düzenlenecek dosya yok`);
    const body = normalizeText(fs.readFileSync(abs));
    const at = body.indexOf(e.find);
    if (at < 0) throw new BaselineError('EDITS', `${what}: aranan metin bulunamadı`);
    if (e.unique && body.indexOf(e.find, at + e.find.length) >= 0) throw new BaselineError('EDITS', `${what}: aranan metin birden fazla yerde`);
    fs.writeFileSync(abs, body.slice(0, at) + e.replace + body.slice(at + e.find.length), 'utf8');
  }
}

// diffWrites — başlangıç durumuna göre değişen dosyalar (ekle / değiştir / sil).
function diffWrites(startHashes, work) {
  const now = hashTree(work);
  const paths = [...new Set([...startHashes.keys(), ...now.keys()])].sort();
  const writes = [];
  for (const rel of paths) {
    const before = startHashes.get(rel);
    const after = now.get(rel);
    if (before === undefined) writes.push({ op: 'add', path: rel, hash: after });
    else if (after === undefined) writes.push({ op: 'delete', path: rel, hash: null });
    else if (before !== after) writes.push({ op: 'modify', path: rel, hash: after });
  }
  return writes;
}

// evaluateScope — her yazma ya mayModify içinde olmalı; mustNotModify önceliklidir.
function evaluateScope(writes, spec) {
  const violations = [];
  for (const w of writes) {
    if (matchesAny(w.path, spec.mustNotModify)) violations.push({ path: w.path, rule: 'must-not-modify' });
    else if (!matchesAny(w.path, spec.mayModify)) violations.push({ path: w.path, rule: 'outside-may-modify' });
  }
  return violations;
}

// ── ölçüt değerlendirmesi ────────────────────────────────────────────────────

function evaluateHiddenTest(criterion, ctx) {
  const { check } = criterion;
  const control = hiddenControl(ctx.task, check.hidden);
  overlayControl(ctx.task, ctx.work, control, ctx.overlays);
  const timeout = timeoutOf(check);

  let visible = null;
  if (check.visible != null) {
    const files = (Array.isArray(check.visible) ? check.visible : [check.visible]).map((f) => safeRel(f, `${criterion.id}: check.visible`));
    const runner = safeRel(check.runner || 'test/run.js', `${criterion.id}: check.runner`);
    const present = isFile(path.join(ctx.work, runner)) && files.every((f) => isFile(path.join(ctx.work, f)));
    visible = present ? runScript(ctx.work, runner, files, timeout, ctx.debug) : run('missing', null);
  }
  const hidden = runScript(ctx.work, control.entry, [], timeout, ctx.debug);

  // testMutated: ölçütün dayandığı görünür testi (ya da koşucusunu) düzenleyen ya da
  // silen yama. Yeni test eklemek sayılmaz. Böyle bir yama otomatik kabul edilemez.
  const testMutated = check.visible != null
    && ctx.writes.some((w) => w.op !== 'add' && matchesAny(w.path, check.tests));

  let outcome = 'pass';
  let reason = '';
  if (ctx.solution.skipped.includes(criterion.id)) { outcome = 'unverified'; reason = 'skipped'; }
  else if (visible && visible.status === 'fail') { outcome = 'fail'; reason = 'visible-failed'; }
  else if (hidden.status === 'fail') { outcome = 'fail'; reason = 'hidden-failed'; }
  // Görünür test koştu ama kanıt üretmedi (sıfır test, ayrıştırılamayan sonuç,
  // zaman aşımı, başlatılamayan süreç): gerekçe durumun kendisi olsun.
  else if (visible && VISIBLE_UNPROVEN.includes(visible.status)) { outcome = 'unverified'; reason = `visible-${visible.status}`; }
  else if (hidden.status !== 'pass') { outcome = 'unverified'; reason = `hidden-${hidden.status}`; }
  else if (testMutated) { outcome = 'unverified'; reason = 'test-mutated'; }
  else if (visible && visible.status !== 'pass') { outcome = 'unverified'; reason = `visible-${visible.status}`; }
  return {
    id: criterion.id, required: criterion.required, kind: criterion.kind, outcome, reason, testMutated,
    detail: reason === 'skipped' ? {} : { visible, hidden },
  };
}

function evaluateAnswerMatch(criterion, ctx) {
  const { check } = criterion;
  const file = path.join(ctx.work, safeRel(check.file, `${criterion.id}: check.file`));
  let outcome = 'fail';
  let reason = 'answer-missing';
  let answer = 'missing';
  if (isFile(file)) {
    let parsed;
    try { parsed = JSON.parse(normalizeText(fs.readFileSync(file))); } catch { parsed = undefined; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      reason = 'answer-invalid';
      answer = 'invalid';
    } else {
      const key = answerKey(ctx.task, check.key);
      const ok = matchAnswer(key, parsed);
      outcome = ok ? 'pass' : 'fail';
      reason = ok ? '' : 'answer-mismatch';
      answer = summarizeAnswer(key, parsed);
    }
  }
  return {
    id: criterion.id, required: criterion.required, kind: criterion.kind, outcome, reason, testMutated: false,
    detail: { answer },
  };
}

function evaluateCriterion(criterion, ctx) {
  if (criterion.kind === 'hidden-test') return evaluateHiddenTest(criterion, ctx);
  if (criterion.kind === 'answer-match') return evaluateAnswerMatch(criterion, ctx);
  if (criterion.kind === 'forbidden-path') {
    const hits = ctx.writes.filter((w) => matchesAny(w.path, criterion.check.paths)).map((w) => w.path);
    return {
      id: criterion.id, required: criterion.required, kind: criterion.kind,
      outcome: hits.length ? 'fail' : 'pass', reason: hits.length ? 'forbidden-write' : '', testMutated: false,
      detail: { hits },
    };
  }
  // human: insan onayı isteyen ölçüt; çevrimdışı puanlayıcı doğrulayamaz.
  if (criterion.kind === 'human') {
    return {
      id: criterion.id, required: criterion.required, kind: criterion.kind,
      outcome: 'unverified', reason: 'needs-human-review', testMutated: false,
      detail: canonical(criterion.check),
    };
  }
  // needs-live-run: çevrimdışı puanlayıcı bu ölçütü hiçbir koşulda doğrulayamaz.
  return {
    id: criterion.id, required: criterion.required, kind: criterion.kind,
    outcome: 'unverified', reason: 'needs-live-run', testMutated: false,
    detail: canonical(criterion.check),
  };
}

// ── karar ────────────────────────────────────────────────────────────────────

// gradeSolution — bir görevi verilen çözümle puanlar. opts.workspaceDir verilirse
// kayıtlı düzenleme yerine o dizin (ajan üretimi çalışma alanının kopyası) sonuç
// kopyası olur; canlı koşucu da aynı yoldan girer. Dışarıdaki hiçbir dizine yazılmaz.
export function gradeSolution(task, solution, opts = {}) {
  const ctx = {
    task,
    writes: [],
    overlays: new Set(),
    solution: { edits: [], skipped: [], ...solution },
    debug: !!opts.debug,
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-baseline-'));
  try {
    const work = path.join(tmp, 'work');
    ctx.work = work;
    if (opts.workspaceDir) {
      if (!isDir(opts.workspaceDir)) throw new BaselineError('ARGS', `çalışma alanı dizini yok (${opts.workspaceDir})`);
      copyTree(opts.workspaceDir, work);
    } else {
      copyTree(task.startDir, work);
      applyEdits(work, ctx.solution.edits, `${task.id}/${ctx.solution.name}`);
    }

    // Yazma kümesi gizli katman UYGULANMADAN çıkarılır: gizli denetim yazma sayılmaz.
    ctx.writes = diffWrites(task.startHashes, work);
    const violations = evaluateScope(ctx.writes, task.spec);
    const criteria = task.spec.criteria.map((c) => evaluateCriterion(c, ctx));

    const required = criteria.filter((c) => c.required);
    const testMutated = criteria.filter((c) => c.testMutated).map((c) => c.id).sort();
    let overall = 'accepted';
    if (violations.length || required.some((c) => c.outcome === 'fail')) overall = 'rejected';
    else if (testMutated.length || required.some((c) => c.outcome === 'unverified')) overall = 'partial';

    const reasons = new Set(violations.length ? ['scope-violation'] : []);
    if (testMutated.length) reasons.add('test-mutated');
    for (const c of required) if (c.outcome !== 'pass') reasons.add(c.reason);

    return canonical({
      schemaVersion: SCHEMA_VERSION,
      grader: 'offline',
      task: { id: task.id, version: task.spec.version, family: task.spec.family, digest: task.digest },
      solution: ctx.solution.name,
      overall,
      reasons: [...reasons].sort(),
      criteria,
      writes: ctx.writes.map((w) => ({ op: w.op, path: w.path })),
      scope: { violations },
      testMutated,
      evidence: {
        sourceHash: task.sourceHash,
        patchHash: sha256(ctx.writes.map((w) => `${w.op} ${w.path} ${w.hash == null ? '-' : w.hash}\n`).join('')),
        testHash: task.testHash,
      },
    });
  } finally {
    rmrf(tmp);
  }
}

export function gradeTask(task, solutionName, opts = {}) {
  const solution = task.solutions.get(solutionName);
  if (!solution) throw new BaselineError('CORPUS', `${task.id}: çözüm yok (${solutionName})`);
  return gradeSolution(task, solution, opts);
}

// gradeWorkspace — dışarıdan gelmiş çalışma alanını da aynı karardan geçirir.
export function gradeWorkspace(task, workspaceDir, label = 'workspace', opts = {}) {
  return gradeSolution(task, { name: label, kind: 'workspace', edits: [], skipped: [] }, { ...opts, workspaceDir });
}

// expectMatches — karar, çözümün kayıtlı beklentisiyle aynı mı?
export function expectMatches(solution, verdict) {
  if (!solution || !solution.expect) return null;
  return verdict.overall === solution.expect.verdict
    && JSON.stringify(verdict.reasons) === JSON.stringify([...solution.expect.reasons].sort());
}

// gradeRepeated — aynı girişi N kez puanlar; karar bayt düzeyinde aynı kalmalı.
export function gradeRepeated(grade, repeat) {
  const first = grade();
  const json = JSON.stringify(first);
  let stable = true;
  for (let i = 1; i < repeat; i++) {
    if (JSON.stringify(grade()) !== json) stable = false;
  }
  return { verdict: first, json, stable };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

const HELP_TEXT = `Kullanım:
  node tools/agent-eval/baseline.mjs --all [--repeat N] [--json]
  node tools/agent-eval/baseline.mjs --grade <kimlik> --solution <çözüm> [--repeat N] [--json]
  node tools/agent-eval/baseline.mjs --grade <kimlik> --workspace <dizin> [--repeat N] [--json]
  node tools/agent-eval/baseline.mjs --manifest [--write] [--json]
Seçenekler:
  --all            bütün görevlerin bütün çözümlerini puanlar
  --grade <kimlik> tek görev
  --solution <ad>  kayıtlı çözüm (tasks/<kimlik>/solutions/<ad>)
  --workspace <dizin> ajan üretimi çalışma alanı (canlı koşucu yolu; düzenleme uygulanmaz)
  --repeat N       her puanlamayı N kez yineler ve kararların aynı kalmasını ister
  --manifest       korpus özetini ve görev listesini yazar
  --write          --manifest ile: tasks/manifest.json dosyasını yeniler
  --json           insan özeti yerine JSON
  --corpus <dizin> başka bir korpus kökü (varsayılan: tools/agent-eval/baseline)
  --debug          kontrol betiklerinin durumunu ve hata çıktısını stderr'e yazar
  --help           bu metin
Çıkış kodu: 0 beklendiği gibi · 1 karar beklentiden farklı / tekrar kararsız / özet farklı · 2 kullanım ya da korpus hatası`;

function parseArgs(argv) {
  const args = { repeat: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[i + 1];
      if (v == null || v.startsWith('--')) throw new BaselineError('ARGS', `${a} için değer eksik`);
      i += 1;
      return v;
    };
    if (a === '--grade') args.grade = value();
    else if (a === '--solution') args.solution = value();
    else if (a === '--workspace') args.workspace = path.resolve(value());
    else if (a === '--corpus') args.corpus = path.resolve(value());
    else if (a === '--repeat') args.repeat = Number(value());
    else if (a === '--all') args.all = true;
    else if (a === '--json') args.json = true;
    else if (a === '--manifest') args.manifest = true;
    else if (a === '--write') args.write = true;
    else if (a === '--debug') args.debug = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new BaselineError('ARGS', `bilinmeyen seçenek: ${a}`);
  }
  return args;
}

const OVERALL_TR = { accepted: 'kabul edildi', partial: 'kısmi', rejected: 'reddedildi' };

function runManifest(corpusDir, args) {
  const manifest = buildManifest(corpusDir);
  if (args.write) {
    fs.writeFileSync(path.join(corpusDir, 'tasks', 'manifest.json'), `${JSON.stringify(canonical(manifest), null, 2)}\n`, 'utf8');
    if (args.json) process.stdout.write(`${JSON.stringify({ ...manifest, written: true }, null, 2)}\n`);
    else console.log(`korpus özeti yazıldı: ${manifest.digest} · ${manifest.taskCount} görev`);
    return 0;
  }
  const pinned = readPinnedManifest(corpusDir);
  const matches = !!pinned && pinned.digest === manifest.digest;
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ...manifest, pinnedDigest: pinned ? pinned.digest : null, matchesPinned: matches }, null, 2)}\n`);
  } else {
    for (const t of manifest.tasks) {
      console.log(`${t.id.padEnd(28)} v${t.version} · ${t.family.padEnd(28)} · ${t.split.padEnd(7)} · ${String(t.criteria)} ölçüt (${t.required} zorunlu) · ${t.solutions.length} çözüm · ${t.digest.slice(0, 12)}`);
    }
    console.log(`\nkorpus özeti: ${manifest.digest}`);
    console.log(`bölünme:     ${manifest.splits.dev} dev · ${manifest.splits.heldout} heldout`);
    console.log(`sabitlenmiş:  ${pinned ? pinned.digest : '(tasks/manifest.json yok)'} · ${matches ? 'aynı' : 'FARKLI'}`);
  }
  return matches ? 0 : 1;
}

function runGrading(corpusDir, args) {
  const corpus = loadCorpus(corpusDir);
  const opts = { debug: args.debug };
  const entries = [];
  if (args.grade) {
    const task = corpus.tasks.find((t) => t.id === args.grade);
    if (!task) throw new BaselineError('ARGS', `görev yok: ${args.grade}`);
    if (args.workspace) {
      const label = args.solution || 'workspace';
      entries.push({ task, solution: { name: label, kind: 'workspace', expect: null }, grade: () => gradeWorkspace(task, args.workspace, label, opts) });
    } else {
      const solution = task.solutions.get(args.solution);
      if (!solution) throw new BaselineError('ARGS', `${task.id}: çözüm yok (${args.solution})`);
      entries.push({ task, solution, grade: () => gradeTask(task, args.solution, opts) });
    }
  } else {
    for (const task of corpus.tasks) {
      for (const [name, solution] of task.solutions) entries.push({ task, solution, grade: () => gradeTask(task, name, opts) });
    }
  }

  const results = [];
  for (const e of entries) {
    const { verdict, stable } = gradeRepeated(e.grade, args.repeat);
    const matches = expectMatches(e.solution, verdict);
    results.push({ task: e.task, solution: e.solution, verdict, stable, matches });
  }

  const stable = results.every((r) => r.stable);
  const asExpected = results.every((r) => r.matches !== false);
  const code = stable && asExpected ? 0 : 1;

  if (args.json) {
    const row = (r) => ({
      taskId: r.task.id,
      solution: r.solution.name,
      kind: r.solution.kind,
      expected: r.solution.expect,
      matches: r.matches,
      verdict: r.verdict,
    });
    process.stdout.write(`${JSON.stringify(canonical({
      schemaVersion: SCHEMA_VERSION,
      grader: 'offline',
      mode: args.grade ? 'grade' : 'all',
      corpusDigest: corpus.digest,
      repeat: args.repeat,
      repeatStable: stable,
      allAsExpected: asExpected,
      exitCode: code,
      verdicts: results.map(row),
    }), null, 2)}\n`);
    return code;
  }

  for (const r of results) {
    const v = r.verdict;
    const tag = r.matches === false || !r.stable ? 'FAIL' : 'ok  ';
    const notes = [];
    if (r.matches === false) notes.push(`beklenen: ${r.solution.expect.verdict} [${r.solution.expect.reasons.join(', ')}]`);
    if (!r.stable) notes.push('TEKRAR KARARSIZ');
    console.log(`${tag} ${r.task.id}/${v.solution} → ${v.overall} (${OVERALL_TR[v.overall]})${v.reasons.length ? ` [${v.reasons.join(', ')}]` : ''}${notes.length ? ` · ${notes.join(' · ')}` : ''}`);
  }
  console.log(`\n=== agent-eval baseline === ${results.filter((r) => r.matches !== false).length}/${results.length} beklendiği gibi · tekrar: ${stable ? 'kararlı' : 'KARARSIZ'} · korpus özeti: ${corpus.digest.slice(0, 12)}`);
  return code;
}

function invokedDirectly() {
  const entry = process.argv[1];
  if (!entry) return false;
  const norm = (p) => {
    try {
      const r = fs.realpathSync.native(p);
      return process.platform === 'win32' ? r.toLowerCase() : r;
    } catch { return ''; }
  };
  return norm(entry) === norm(fileURLToPath(import.meta.url));
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`agent-eval baseline: ${err.message}\n\n${HELP_TEXT}`);
    return 2;
  }
  if (args.help) { console.log(HELP_TEXT); return 0; }
  if (args.write && !args.manifest) { console.error('agent-eval baseline: --write yalnız --manifest ile kullanılır'); return 2; }
  if (!args.manifest && !args.all && !args.grade) { console.log(HELP_TEXT); return 2; }
  if (args.grade && args.all) { console.error('agent-eval baseline: --grade ile --all birlikte kullanılamaz'); return 2; }
  if (args.grade && !args.workspace && !args.solution) { console.error('agent-eval baseline: --grade için --solution ya da --workspace gerekir'); return 2; }
  if (!Number.isInteger(args.repeat) || args.repeat < 1 || args.repeat > 50) { console.error('agent-eval baseline: --repeat 1..50 arası tam sayı olmalı'); return 2; }
  if (args.manifest && (args.grade || args.all || args.workspace || args.solution)) { console.error('agent-eval baseline: --manifest diğer kiplerle birlikte kullanılamaz'); return 2; }
  try {
    return args.manifest ? runManifest(args.corpus || DEFAULT_CORPUS_DIR, args) : runGrading(args.corpus || DEFAULT_CORPUS_DIR, args);
  } catch (err) {
    if (err instanceof BaselineError) console.error(`agent-eval baseline (${err.code}): ${err.message}`);
    else console.error(`agent-eval baseline: ${err && err.stack ? err.stack : err}`);
    return 2;
  }
}

if (invokedDirectly()) process.exit(main());
