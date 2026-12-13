#!/usr/bin/env node
// Model çıktısı eval korpusu denetimi (ağsız, Electron'suz).
//
// KAPSAM (B19):
//   · korpus bütünlüğü: en az 20 fixture, en az 13 düzenleme + 3 karar
//   · her fixture: task.md dolu, expect.json geçerli, kimlik tekrarı yok
//   · düzenleme fixture'ında `find` metni before/ içinde GERÇEKTEN var
//     (kayıtlı çözüm uygulanamaz bir yamaya dönüşmesin)
//   · karar fixture'ında probe modülü/fonksiyonu providers/ altında var
//   · koşumcu AĞ KULLANMAZ (kaynakta ağ çağrısı yok)
//   · koşumcu uçtan uca geçer ve out/agent-eval.json yazar
//
// NEGATİF TEST: `find` metni before/ içinde yoksa düşer; kimlik tekrarı
// varsa düşer; koşumcu bir fixture'ı kaçırırsa (total ≠ fixture sayısı) düşer.

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const FX = path.join(appDir, 'tools', 'agent-eval', 'fixtures');
const RUN = path.join(appDir, 'tools', 'agent-eval', 'run.mjs');
const OUT = path.join(appDir, 'out', 'agent-eval.json');

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. korpus bütünlüğü ─────────────────────────────────────────────────────

const ids = fs.existsSync(FX) ? fs.readdirSync(FX, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
check('korpus: fixtures klasörü var', fs.existsSync(FX));
check('korpus: en az 20 fixture', ids.length >= 20, ids.length);

const cases = [];
const problems = [];
for (const id of ids) {
  const dir = path.join(FX, id);
  const taskFile = path.join(dir, 'task.md');
  const expectFile = path.join(dir, 'expect.json');
  if (!fs.existsSync(taskFile)) { problems.push(`${id}: task.md yok`); continue; }
  if (!fs.existsSync(expectFile)) { problems.push(`${id}: expect.json yok`); continue; }
  const task = fs.readFileSync(taskFile, 'utf8').trim();
  if (task.length < 15) problems.push(`${id}: task.md çok kısa`);
  let spec;
  try { spec = JSON.parse(fs.readFileSync(expectFile, 'utf8')); }
  catch (e) { problems.push(`${id}: expect.json bozuk (${e.message})`); continue; }
  if (spec.kind !== 'edit' && spec.kind !== 'decision') { problems.push(`${id}: kind geçersiz (${spec.kind})`); continue; }
  if (!spec.expect || typeof spec.expect !== 'object') { problems.push(`${id}: expect yok`); continue; }
  cases.push({ id, dir, spec, task });
}
check('korpus: her fixture okunabilir', problems.length === 0, problems.join(' | '));

const dupes = cases.map((c) => c.id).filter((id, i, arr) => arr.indexOf(id) !== i);
check('korpus: kimlik tekrarı yok', dupes.length === 0, dupes.join(','));

const editCases = cases.filter((c) => c.spec.kind === 'edit');
const decisionCases = cases.filter((c) => c.spec.kind === 'decision');
check('korpus: en az 13 düzenleme fixture', editCases.length >= 13, editCases.length);
check('korpus: en az 3 karar fixture', decisionCases.length >= 3, decisionCases.length);

// ── 2. düzenleme fixture'ları tutarlı mı ────────────────────────────────────

const missingFind = [];
const emptyExpect = [];
const noBefore = [];
for (const c of editCases) {
  const beforeDir = path.join(c.dir, 'before');
  if (!fs.existsSync(beforeDir)) { noBefore.push(c.id); continue; }
  const edits = Array.isArray(c.spec.edits) ? c.spec.edits : [];
  if (!edits.length) { emptyExpect.push(`${c.id}: edits boş`); continue; }
  for (const e of edits) {
    if (!e || typeof e.path !== 'string' || !e.path) { emptyExpect.push(`${c.id}: edits.path yok`); continue; }
    const op = e.op || 'replace';
    if (!['replace', 'write', 'delete'].includes(op)) { emptyExpect.push(`${c.id}: op geçersiz (${op})`); continue; }
    if (op !== 'replace') continue;
    if (typeof e.find !== 'string' || !e.find) { emptyExpect.push(`${c.id}: replace.find yok`); continue; }
    const src = path.join(beforeDir, e.path);
    if (!fs.existsSync(src)) { missingFind.push(`${c.id}: ${e.path} before/ içinde yok`); continue; }
    const text = fs.readFileSync(src, 'utf8');
    if (!text.includes(e.find)) missingFind.push(`${c.id}: find metni ${e.path} içinde yok`);
  }
  const files = c.spec.expect && c.spec.expect.files ? c.spec.expect.files : null;
  const absent = c.spec.expect && Array.isArray(c.spec.expect.absent) ? c.spec.expect.absent : [];
  if (!files && !absent.length) emptyExpect.push(`${c.id}: expect.files/absent boş`);
}
check('düzenleme: before/ klasörü var', noBefore.length === 0, noBefore.join(','));
check('düzenleme: expect/edits tutarlı', emptyExpect.length === 0, emptyExpect.join(' | '));
check('düzenleme: find metni kaynakta var', missingFind.length === 0, missingFind.join(' | '));

// ── 3. karar fixture'ları gerçek bir fonksiyona bakıyor mu ──────────────────

const badProbe = [];
for (const c of decisionCases) {
  const p = c.spec.probe || {};
  if (typeof p.module !== 'string' || typeof p.fn !== 'string') { badProbe.push(`${c.id}: probe eksik`); continue; }
  const modPath = path.join(appDir, 'providers', p.module + '.js');
  if (!fs.existsSync(modPath)) { badProbe.push(`${c.id}: providers/${p.module}.js yok`); continue; }
  const mod = require(modPath);
  if (typeof mod[p.fn] !== 'function') { badProbe.push(`${c.id}: ${p.module}.${p.fn} fonksiyon değil`); continue; }
  if (!Array.isArray(p.args)) { badProbe.push(`${c.id}: probe.args dizi değil`); continue; }
  if (!c.spec.expect || c.spec.expect.result === undefined) { badProbe.push(`${c.id}: expect.result yok`); }
}
check('karar: probe gerçek fonksiyona bağlı', badProbe.length === 0, badProbe.join(' | '));

// ── 4. koşumcu ağ kullanmıyor ───────────────────────────────────────────────

const runnerSrc = fs.readFileSync(RUN, 'utf8');
check('koşumcu: yerel node modülleri dışında bağımlılık yok', !/from\s+'node:(https?|dns|net|tls)'/.test(runnerSrc));
check('koşumcu: fetch/axios çağrısı yok', !/\bfetch\s*\(/.test(runnerSrc) && !/require\(['"]axios/.test(runnerSrc));
check('koşumcu: API anahtarı okumaz', !/process\.env\.(?:OPENAI|ANTHROPIC|API|KEY|TOKEN)/i.test(runnerSrc));

// ── 5. uçtan uca koşu ───────────────────────────────────────────────────────

let runOut = '';
let runCode = 0;
try {
  runOut = execFileSync(process.execPath, [RUN, '--json'], { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) {
  runCode = e.status == null ? 1 : e.status;
  runOut = String((e.stdout || '') + (e.stderr || ''));
}

let report = null;
try { report = JSON.parse(runOut.trim().split('\n').pop()); } catch { report = null; }
check('koşum: çıkış kodu 0', runCode === 0, String(runCode));
check('koşum: JSON rapor üretir', !!report, runOut.slice(0, 120));
check('koşum: tüm fixture koşuldu', report && report.total === cases.length, report ? `${report.total} ≠ ${cases.length}` : '');
check('koşum: hepsi geçti', report && report.passed === report.total, report ? `${report.passed}/${report.total}` : '');
check('koşum: disk raporu yazıldı', fs.existsSync(OUT));

if (fs.existsSync(OUT)) {
  const disk = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  check('disk raporu: sayım aynı', disk.total === cases.length, disk.total);
  check('disk raporu: fixture özetleri var', Array.isArray(disk.cases) && disk.cases.length === cases.length);
  check('disk raporu: her kayıtta süre var', Array.isArray(disk.cases) && disk.cases.every((c) => typeof c.ms === 'number'));
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== agenteval-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
