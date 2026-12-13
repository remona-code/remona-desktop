#!/usr/bin/env node
// reMona — model çıktısı eval korpusu koşumcusu (AĞSIZ).
//
// NEDEN: model/prompt değişikliklerinin regresyonu bugün elle fark ediliyor.
// Korpus, gerçek düzenleme görevlerini ve karar noktalarını dosyada tutar;
// koşumcu her fixture'ı geçici bir çalışma kopyasında uygular ve beklenen
// sonuçla karşılaştırır. Ağ, API anahtarı veya canlı model GEREKMEZ: bir
// fixture'ın "model çıktısı" kayıtlı düzenlemedir (edits[]).
//
// KULLANIM
//   node tools/agent-eval/run.mjs            # insan okur özet
//   node tools/agent-eval/run.mjs --json     # yalnız JSON (kapı için)
//   node tools/agent-eval/run.mjs --only js-bugfix
//
// ÇIKTI: out/agent-eval.json  { at, total, passed, failed:[{id,reason}], cases:[…] }
// Çıkış kodu: tüm fixture'lar geçerse 0, değilse 1.

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..', '..');
const FIXTURES = path.join(HERE, 'fixtures');
const OUT_DIR = path.join(ROOT, 'out');
const WORK = path.join(OUT_DIR, 'agent-eval-work');

// ── yardımcılar ─────────────────────────────────────────────────────────────

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function rmrf(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksay */ }
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name);
    const dst = path.join(to, e.name);
    if (e.isDirectory()) copyDir(src, dst);
    else if (e.isFile()) fs.copyFileSync(src, dst);
  }
}

// deepEqual — JSON değerleri için sıra duyarlı, tip duyarlı karşılaştırma.
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (ka.join('\u0000') !== kb.join('\u0000')) return false;
    return ka.every((k) => deepEqual(a[k], b[k]));
  }
  return false;
}

// subset — beklenen nesnenin alanları gerçekte de aynı mı (fazla alan serbest).
function subset(expected, actual) {
  if (expected === null || typeof expected !== 'object') return deepEqual(expected, actual);
  if (actual === null || typeof actual !== 'object') return false;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || expected.length !== actual.length) return false;
    return expected.every((x, i) => subset(x, actual[i]));
  }
  return Object.keys(expected).every((k) => subset(expected[k], actual[k]));
}

// normalize — fixtures'ta CRLF/bom taşınmasın: karşılaştırma LF üzerinden.
function normalizeText(s) {
  return String(s == null ? '' : s).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
}

// ── fixture koşumu ──────────────────────────────────────────────────────────

// runEdit — before/ kopyasını geçici dizine alır, kayıtlı düzenlemeleri
// uygular, beklenen dosya içerikleriyle karşılaştırır.
function runEdit(fx, id) {
  const work = path.join(WORK, id);
  rmrf(work);
  const before = path.join(fx, 'before');
  if (!fs.existsSync(before)) return { ok: false, reason: 'before/ yok' };
  copyDir(before, work);

  const spec = readJson(path.join(fx, 'expect.json'));
  const edits = Array.isArray(spec.edits) ? spec.edits : [];

  for (const [i, e] of edits.entries()) {
    const rel = String(e.path || '');
    if (!rel) return { ok: false, reason: `edit #${i}: path yok` };
    const abs = path.join(work, rel);
    const kind = String(e.op || (e.find == null ? 'write' : 'replace'));

    if (kind === 'delete') {
      if (!fs.existsSync(abs)) return { ok: false, reason: `${rel} silinecek ama yok` };
      fs.unlinkSync(abs);
      continue;
    }
    if (kind === 'write') {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, normalizeText(e.content), 'utf8');
      continue;
    }
    if (kind === 'replace') {
      if (!fs.existsSync(abs)) return { ok: false, reason: `${rel} düzenlenecek ama yok` };
      const body = normalizeText(fs.readFileSync(abs, 'utf8'));
      const find = normalizeText(e.find);
      if (!find) return { ok: false, reason: `${rel}: find boş` };
      const at = body.indexOf(find);
      if (at < 0) return { ok: false, reason: `${rel}: aranan metin bulunamadı` };
      // Tek eşleşme kuralı: çok eşleşmede sessizce ilkini değiştirmek,
      // modelin yaptığı hatayı testin de yapması olurdu.
      if (e.unique !== false && body.indexOf(find, at + find.length) >= 0) {
        return { ok: false, reason: `${rel}: aranan metin birden fazla yerde (unique)` };
      }
      const next = body.slice(0, at) + normalizeText(e.replace) + body.slice(at + find.length);
      fs.writeFileSync(abs, next, 'utf8');
      continue;
    }
    return { ok: false, reason: `${rel}: bilinmeyen op "${kind}"` };
  }

  // Beklenen içerikler.
  const expectFiles = spec.expect && spec.expect.files ? spec.expect.files : {};
  for (const [rel, want] of Object.entries(expectFiles)) {
    const abs = path.join(work, rel);
    if (!fs.existsSync(abs)) return { ok: false, reason: `${rel} bekleniyordu, yok` };
    const got = normalizeText(fs.readFileSync(abs, 'utf8'));
    if (got !== normalizeText(want)) {
      const g = got.split('\n');
      const w = normalizeText(want).split('\n');
      let line = 1;
      while (line <= Math.max(g.length, w.length) && g[line - 1] === w[line - 1]) line++;
      return { ok: false, reason: `${rel}: satır ${line} farklı` };
    }
  }

  // Beklenen yokluk.
  for (const rel of (spec.expect && spec.expect.absent) || []) {
    if (fs.existsSync(path.join(work, rel))) return { ok: false, reason: `${rel} silinmiş olmalıydı` };
  }

  // İçerik parçası denetimleri (opsiyonel).
  for (const c of (spec.expect && spec.expect.contains) || []) {
    const abs = path.join(work, String(c.path || ''));
    if (!fs.existsSync(abs)) return { ok: false, reason: `${c.path} yok (contains)` };
    const body = normalizeText(fs.readFileSync(abs, 'utf8'));
    if (!body.includes(normalizeText(c.text))) return { ok: false, reason: `${c.path}: "${c.text}" yok` };
  }

  return { ok: true, reason: '' };

}

// runDecision — saf modül kararını beklenen sonuçla karşılaştırır. Model
// çıktısı gerektirmez: güvenlik/izin kurallarının regresyon ağıdır.
function runDecision(fx, id) {
  const spec = readJson(path.join(fx, 'expect.json'));
  const probe = spec.probe || {};
  const modName = String(probe.module || '');
  const fnName = String(probe.fn || '');
  if (!modName || !fnName) return { ok: false, reason: 'probe.module/fn yok' };

  let mod;
  try {
    mod = require(path.join(ROOT, 'providers', modName + '.js'));
  } catch (err) {
    return { ok: false, reason: `modül yüklenemedi: ${modName} (${err.message})` };
  }
  const fn = mod[fnName];
  if (typeof fn !== 'function') return { ok: false, reason: `${modName}.${fnName} fonksiyon değil` };

  let got;
  try {
    got = fn(...(Array.isArray(probe.args) ? probe.args : []));
  } catch (err) {
    return { ok: false, reason: `çağrı düştü: ${err.message}` };
  }

  const want = spec.expect && spec.expect.result;
  if (want === undefined) return { ok: false, reason: 'expect.result yok' };
  // Dizi/sayı/boolean: tam eşitlik. Nesne: beklenen alt küme yeterli
  // (modül yeni alan eklerse fixture kırılmasın).
  const pass = Array.isArray(want) || typeof want !== 'object' || want === null
    ? deepEqual(want, got)
    : subset(want, got);
  if (!pass) {
    return { ok: false, reason: `beklenen ${JSON.stringify(want)} · gelen ${JSON.stringify(got).slice(0, 220)}` };
  }
  return { ok: true, reason: '' };
}

// ── ana akış ────────────────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const jsonOnly = argv.includes('--json');
const onlyAt = argv.indexOf('--only');
const only = onlyAt >= 0 ? String(argv[onlyAt + 1] || '') : '';

function main() {
  if (!fs.existsSync(FIXTURES)) {
    console.error('fixtures/ yok: ' + FIXTURES);
    process.exit(1);
  }
  rmrf(WORK);
  fs.mkdirSync(WORK, { recursive: true });

  const ids = fs.readdirSync(FIXTURES, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort();

  const cases = [];
  for (const id of ids) {
    if (only && id !== only) continue;
    const fx = path.join(FIXTURES, id);
    let spec;
    try {
      spec = readJson(path.join(fx, 'expect.json'));
    } catch (err) {
      cases.push({ id, ok: false, reason: 'expect.json okunamadı: ' + err.message });
      continue;
    }
    const kind = String(spec.kind || 'edit');
    const started = Date.now();
    let res;
    try {
      res = kind === 'decision' ? runDecision(fx, id) : runEdit(fx, id);
    } catch (err) {
      res = { ok: false, reason: 'koşum hatası: ' + err.message };
    }
    cases.push({ id, kind, ok: !!res.ok, reason: res.reason || '', ms: Date.now() - started });
  }

  const failed = cases.filter((c) => !c.ok);
  const report = {
    at: new Date().toISOString(),
    total: cases.length,
    passed: cases.length - failed.length,
    failed: failed.map((c) => ({ id: c.id, reason: c.reason })),
    cases,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'agent-eval.json'), JSON.stringify(report, null, 2), 'utf8');

  if (jsonOnly) {
    process.stdout.write(JSON.stringify(report));
  } else {
    for (const c of cases) {
      if (!c.ok) console.log(`FAIL ${c.id}${c.reason ? ' → ' + c.reason : ''}`);
    }
    console.log(`\n=== agent-eval === ${report.passed}/${report.total} geçti · out/agent-eval.json`);
  }
  process.exit(failed.length ? 1 : 0);
}

main();
