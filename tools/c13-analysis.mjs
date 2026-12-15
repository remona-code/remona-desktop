#!/usr/bin/env node
// C13 — eşlenik pilot ölçümü analizi (saf, ağsız, modelsiz).
//
// NE YAPAR:
//   `artifacts/c13/KOSU-KAYDI.csv` (12 görev × 3 ürün × 3 tekrar) kaydını
//   doğrular; ürün başına kabul oranı + Wilson %95 aralığı, medyan insan
//   süresi/maliyeti, yanlış başarıyı ve görev bazında eşlenik kazan/kaybet/
//   berabere sayılarını üretir. Desteklenmeyen işleri gerekçesiyle listeler.
//
// NE YAPMAZ:
//   Ölçüm yürütmez, puanlama yapmaz, ürün seçmez. Girdi yoksa boş şablon
//   üretir; sonuç uydurmaz. 12 görevlik örneklemle üstünlük iddiası kurmaz;
//   güven aralıkları örtüşüyorsa bunu raporda söyler.
//
// KULLANIM:
//   node tools/c13-analysis.mjs --template [--out artifacts/c13/KOSU-KAYDI.csv]
//   node tools/c13-analysis.mjs --csv artifacts/c13/KOSU-KAYDI.csv [--json] [--out rapor.md]
//
// ÇIKIŞ: 0 tam ve geçerli ölçüm · 1 eksik/geçersiz kayıt · 2 kullanım hatası
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { wilson95 } = require(path.join(ROOT, 'providers', 'model-metrics.js'));

export const PROTOCOL_DOC = 'docs/C13-PILOT-PROTOKOLU.md';
export const PRODUCTS = ['R', 'A', 'B'];
export const REPEATS = [1, 2, 3];
export const TASKS = [
  { id: 'coupon-cart-total', family: 'Hata düzeltme' },
  { id: 'percent-rounding', family: 'Hata düzeltme' },
  { id: 'api-page-size', family: 'Çok dosyalı geliştirme' },
  { id: 'list-users-paging', family: 'Çok dosyalı geliştirme' },
  { id: 'combobox-aria-expanded', family: 'Arayüz ve erişilebilirlik' },
  { id: 'drawer-escape-focus', family: 'Arayüz ve erişilebilirlik' },
  { id: 'review-clean-format', family: 'İnceleme ve CI' },
  { id: 'review-defect-pagination', family: 'İnceleme ve CI' },
  { id: 'impact-list-files', family: 'Depoyu anlama' },
  { id: 'merge-branches-schema', family: 'Paralel çalışma' },
  { id: 'billing-retry-reconcile', family: 'Kurtarma ve maliyet' },
  { id: 'plugin-data-scrub', family: 'İzin ve veri sınırı' },
];
export const BROWSER_TASKS = new Set(['combobox-aria-expanded', 'drawer-escape-focus']);
export const COLUMNS = [
  'task_id', 'family', 'product', 'repeat', 'blind_label', 'accepted', 'false_success',
  'human_time_sec', 'cost_usd', 'supported', 'unsupported_reason', 'evaluator1',
  'evaluator2', 'arbiter', 'evidence_ref', 'browser_before', 'browser_after', 'notes',
];

class C13Error extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ── CSV ──────────────────────────────────────────────────────────────────────

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { quoted = false; }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((v) => String(v).trim() !== '')) rows.push(row);
      row = [];
      continue;
    }
    if (ch === '\r') continue;
    field += ch;
  }
  row.push(field);
  if (row.some((v) => String(v).trim() !== '')) rows.push(row);
  return rows;
}

export function toObjects(rows) {
  if (!rows.length) throw new C13Error('E_EMPTY', 'CSV boş');
  const head = rows[0].map((v) => String(v).trim());
  const missing = COLUMNS.filter((c) => !head.includes(c));
  if (missing.length) throw new C13Error('E_COLUMNS', 'eksik sütun: ' + missing.join(', '));
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const obj = {};
    for (const c of COLUMNS) obj[c] = String(rows[i][head.indexOf(c)] == null ? '' : rows[i][head.indexOf(c)]).trim();
    obj.__line = i + 1;
    out.push(obj);
  }
  return out;
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export function templateCsv() {
  const lines = [COLUMNS.join(',')];
  // Denge: tekrar 1 R→A→B, tekrar 2 A→B→R, tekrar 3 B→R→A.
  const order = {
    1: ['R', 'A', 'B'],
    2: ['A', 'B', 'R'],
    3: ['B', 'R', 'A'],
  };
  for (const task of TASKS) {
    for (const repeat of REPEATS) {
      for (const product of order[repeat]) {
        const row = COLUMNS.map((c) => {
          if (c === 'task_id') return task.id;
          if (c === 'family') return task.family;
          if (c === 'product') return product;
          if (c === 'repeat') return repeat;
          return '';
        });
        lines.push(row.map(csvCell).join(','));
      }
    }
  }
  return lines.join('\n') + '\n';
}

// ── doğrulama ────────────────────────────────────────────────────────────────

function bin(value) {
  if (value === '') return null;
  if (value === '0' || value === '1') return value === '1' ? 1 : 0;
  return NaN;
}

function numField(value) {
  if (value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
}

export function validateRows(records) {
  const errors = [];
  const warnings = [];
  const err = (row, code, message) => errors.push({ line: row && row.__line, code, message });
  const known = new Set(TASKS.map((t) => t.id));
  const expected = new Set();
  for (const t of TASKS) for (const p of PRODUCTS) for (const r of REPEATS) expected.add(`${t.id}|${p}|${r}`);
  const seen = new Set();
  const labelByProduct = new Map();
  const rows = [];

  if (records.length !== 108) {
    errors.push({ code: 'E_COVERAGE', message: `108 satır bekleniyor, ${records.length} var` });
  }
  for (const rec of records) {
    const task = rec.task_id;
    const product = rec.product;
    const repeat = Number(rec.repeat);
    const key = `${task}|${product}|${repeat}`;
    if (!known.has(task)) err(rec, 'E_TASK', 'bilinmeyen görev: ' + task);
    if (!PRODUCTS.includes(product)) err(rec, 'E_PRODUCT', 'ürün R/A/B olmalı: ' + product);
    if (!REPEATS.includes(repeat)) err(rec, 'E_REPEAT', 'tekrar 1/2/3 olmalı: ' + rec.repeat);
    if (seen.has(key)) err(rec, 'E_DUPLICATE', 'yinelenen koşu: ' + key);
    seen.add(key);
    if (!expected.has(key) && known.has(task) && PRODUCTS.includes(product) && REPEATS.includes(repeat)) {
      err(rec, 'E_UNKNOWN_ROW', 'beklenmeyen koşu: ' + key);
    }
    const family = TASKS.find((t) => t.id === task);
    if (family && rec.family && rec.family !== family.family) {
      err(rec, 'E_FAMILY', `aile uyuşmuyor: ${rec.family} ≠ ${family.family}`);
    }
    const supported = bin(rec.supported);
    const accepted = bin(rec.accepted);
    const falseSuccess = bin(rec.false_success);
    const time = numField(rec.human_time_sec);
    const cost = numField(rec.cost_usd);
    if (Number.isNaN(supported)) err(rec, 'E_BOOL', 'supported 0/1/boş olmalı');
    if (Number.isNaN(accepted)) err(rec, 'E_BOOL', 'accepted 0/1/boş olmalı');
    if (Number.isNaN(falseSuccess)) err(rec, 'E_BOOL', 'false_success 0/1/boş olmalı');
    if (Number.isNaN(time)) err(rec, 'E_NUMBER', 'human_time_sec negatif/geçersiz');
    if (Number.isNaN(cost)) err(rec, 'E_NUMBER', 'cost_usd negatif/geçersiz');

    if (supported === 0) {
      if (!rec.unsupported_reason) err(rec, 'E_NO_REASON', 'desteklenmeyen işin gerekçesi zorunlu');
      if (accepted != null || falseSuccess != null) err(rec, 'E_UNSUPPORTED_SCORED', 'desteklenmeyen iş kabul/yanlış başarı taşıyamaz');
      if (time != null || cost != null) err(rec, 'E_UNSUPPORTED_SCORED', 'desteklenmeyen işe süre/maliyet yazılmaz');
      rows.push({ ...rec, supported, accepted: null, falseSuccess: null, time: null, cost: null, scored: false });
      continue;
    }
    if (supported == null && accepted == null && falseSuccess == null && time == null && cost == null) {
      rows.push({ ...rec, supported: null, accepted: null, falseSuccess: null, time: null, cost: null, scored: false });
      continue;
    }
    if (supported == null) {
      err(rec, 'E_SUPPORTED', 'ölçülen satırda supported 0/1 olmalı');
      rows.push({ ...rec, supported: null, accepted: null, falseSuccess: null, time: null, cost: null, scored: false });
      continue;
    }
    // supported === 1 ama puanlama eksik: geçerli "ölçülmemiş" satır.
    if (accepted == null || falseSuccess == null) {
      warnings.push({ line: rec.__line, code: 'W_UNSCORED', message: 'puanlanmamış satır (kabul oranına girmez)' });
      rows.push({ ...rec, supported, accepted: null, falseSuccess: null, time: null, cost: null, scored: false });
      continue;
    }
    if (!rec.blind_label) err(rec, 'E_BLIND', 'puanlanmış satırda kör etiket zorunlu');
    if (rec.blind_label) {
      const prev = labelByProduct.get(product);
      if (prev && prev !== rec.blind_label) err(rec, 'E_BLIND_MAP', `ürün ${product} iki farklı kör etiket taşıyor (${prev}, ${rec.blind_label})`);
      else labelByProduct.set(product, rec.blind_label);
    }
    if (!rec.evaluator1 || !rec.evaluator2) err(rec, 'E_EVALUATORS', 'iki puanlayıcı kimliği zorunlu');
    if (!rec.evidence_ref) err(rec, 'E_EVIDENCE', 'kanıt referansı zorunlu');
    if (accepted === 1 && BROWSER_TASKS.has(task) && (!rec.browser_before || !rec.browser_after)) {
      err(rec, 'E_BROWSER', 'arayüz görevinde iki genişlik kanıtı zorunlu');
    }
    if (falseSuccess === 1 && accepted === 1) err(rec, 'E_FALSE_SUCCESS', 'yanlış başarı ile kabul aynı satırda olamaz');
    if (time == null || cost == null) err(rec, 'E_MEASURE', 'puanlanmış satırda süre ve maliyet zorunlu');
    rows.push({ ...rec, supported, accepted, falseSuccess, time, cost, scored: true });
  }
  for (const key of expected) if (!seen.has(key)) errors.push({ code: 'E_MISSING_ROW', message: 'eksik koşu: ' + key });
  const labels = [...labelByProduct.values()];
  if (new Set(labels).size !== labels.length) errors.push({ code: 'E_BLIND_MAP', message: 'kör etiketler ürünler arasında benzersiz olmalı' });
  return { ok: errors.length === 0, errors, warnings, rows, labelByProduct };
}

// ── analiz ───────────────────────────────────────────────────────────────────

function median(xs) {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : Math.round(((v[m - 1] + v[m]) / 2) * 1000) / 1000;
}

export function analyze(validation) {
  const { rows } = validation;
  const products = {};
  for (const p of PRODUCTS) {
    const all = rows.filter((r) => r.product === p);
    const supported = all.filter((r) => r.supported === 1);
    const scored = supported.filter((r) => r.scored);
    const accepted = scored.filter((r) => r.accepted === 1);
    const falseSuccess = scored.filter((r) => r.falseSuccess === 1);
    const n = scored.length;
    const wi = wilson95(accepted.length, n);
    products[p] = {
      rows: all.length,
      supported: supported.length,
      unscored: all.filter((r) => r.supported !== 0 && !r.scored).length,
      n,
      accepted: accepted.length,
      rate: n ? Math.round((accepted.length / n) * 10000) / 10000 : null,
      wilson95: wi,
      medianTimeSec: median(scored.map((r) => r.time)),
      medianCostUsd: median(scored.map((r) => r.cost)),
      falseSuccess: falseSuccess.length,
      unsupported: all.filter((r) => r.supported === 0).map((r) => ({ task: r.task_id, repeat: Number(r.repeat), reason: r.unsupported_reason })),
    };
  }
  const paired = {};
  for (const other of ['A', 'B']) {
    const detail = [];
    let win = 0, loss = 0, tie = 0, incomplete = 0;
    for (const task of TASKS) {
      const side = (p) => rows.filter((r) => r.task_id === task.id && r.product === p && r.scored);
      const r = side('R');
      const o = side(other);
      if (r.length !== 3 || o.length !== 3) {
        incomplete++;
        detail.push({ task: task.id, state: 'incomplete', r: r.length, other: o.length });
        continue;
      }
      const rc = r.filter((x) => x.accepted === 1).length;
      const oc = o.filter((x) => x.accepted === 1).length;
      const state = rc > oc ? 'win' : rc < oc ? 'loss' : 'tie';
      if (state === 'win') win++;
      else if (state === 'loss') loss++;
      else tie++;
      detail.push({ task: task.id, state, r: rc, other: oc });
    }
    paired[other] = { win, loss, tie, incomplete, detail };
  }
  const unscored = rows.filter((r) => r.supported !== 0 && !r.scored).length;
  const unsupported = rows.filter((r) => r.supported === 0).length;
  return {
    v: 1,
    kind: 'c13-analysis',
    rows: rows.length,
    complete: rows.length === 108 && unscored === 0,
    unscored,
    unsupported,
    products,
    paired,
    falseSuccesses: rows.filter((r) => r.falseSuccess === 1).map((r) => ({ task: r.task_id, product: r.product, repeat: Number(r.repeat) })),
    warnings: validation.warnings,
    errors: validation.errors,
  };
}

// ── rapor ────────────────────────────────────────────────────────────────────

const fmt = (v, digits = 3) => (v == null ? '—' : Number(v).toFixed(digits));
const pct = (v) => (v == null ? '—' : (v * 100).toFixed(1) + '%');

export function renderReport(a) {
  const lines = [];
  lines.push('# C13 · Eşlenik pilot ölçüm analizi');
  lines.push('');
  lines.push('> `tools/c13-analysis.mjs` tarafından üretildi. Girdi: `artifacts/c13/KOSU-KAYDI.csv`.');
  lines.push('> 12 görevlik örneklem betimleyicidir; üstünlük iddiası üretmez.');
  lines.push('');
  lines.push('## Kapsam');
  lines.push('');
  lines.push('| Alan | Değer |');
  lines.push('|---|---|');
  lines.push('| Satır | ' + a.rows + ' / 108 |');
  lines.push('| Puanlanmamış | ' + a.unscored + ' |');
  lines.push('| Desteklenmeyen iş | ' + a.unsupported + ' |');
  lines.push('| Durum | ' + (a.complete ? 'TAM' : 'EKSİK — C13 kapanmaz') + ' |');
  lines.push('');
  lines.push('## Ürünler');
  lines.push('');
  lines.push('| Ürün | n | Kabul | Oran | Wilson %95 | Medyan süre | Medyan maliyet | Yanlış başarı |');
  lines.push('|---|---:|---:|---:|---|---:|---:|---:|');
  for (const p of PRODUCTS) {
    const x = a.products[p];
    const ci = x.wilson95 ? `%${(x.wilson95.low * 100).toFixed(1)}–${(x.wilson95.high * 100).toFixed(1)}` : '—';
    lines.push(`| ${p} | ${x.n} | ${x.accepted} | ${pct(x.rate)} | ${ci} | ${fmt(x.medianTimeSec, 0)} sn | $${fmt(x.medianCostUsd, 3)} | ${x.falseSuccess} |`);
  }
  lines.push('');
  lines.push('## Görev bazında eşlenik (kabul sayısı / 3)');
  lines.push('');
  lines.push('| Görev | R | A | R–A | B | R–B |');
  lines.push('|---|---:|---:|---|---:|---|');
  for (const task of TASKS) {
    const da = a.paired.A.detail.find((d) => d.task === task.id) || {};
    const db = a.paired.B.detail.find((d) => d.task === task.id) || {};
    const cell = (d) => (d.state === 'incomplete' ? 'eksik' : `${d.other}/3 → ${d.state === 'win' ? 'kazanç' : d.state === 'loss' ? 'kayıp' : 'berabere'}`);
    lines.push(`| ${task.id} | ${da.r == null ? '—' : da.r} | ${da.other == null ? '—' : da.other} | ${cell(da)} | ${db.other == null ? '—' : db.other} | ${cell(db)} |`);
  }
  lines.push('');
  lines.push(`Eşlenik özet: R–A **${a.paired.A.win} kazanç / ${a.paired.A.loss} kayıp / ${a.paired.A.tie} berabere / ${a.paired.A.incomplete} eksik** · R–B **${a.paired.B.win} / ${a.paired.B.loss} / ${a.paired.B.tie} / ${a.paired.B.incomplete}**`);
  lines.push('');
  lines.push('## Desteklenmeyen işler');
  lines.push('');
  const uns = [];
  for (const p of PRODUCTS) for (const u of a.products[p].unsupported) uns.push({ ...u, product: p });
  if (!uns.length) lines.push('- Yok.');
  else for (const u of uns) lines.push(`- ${u.product} · ${u.task} · tekrar ${u.repeat} — ${u.reason}`);
  lines.push('');
  lines.push('## Yanlış başarılar');
  lines.push('');
  if (!a.falseSuccesses.length) lines.push('- Yok.');
  else for (const f of a.falseSuccesses) lines.push(`- ${f.product} · ${f.task} · tekrar ${f.repeat}`);
  lines.push('');
  lines.push('## Dürüst sınır');
  lines.push('');
  lines.push('- 12 görev küçük örneklemdir; güven aralıkları örtüşüyorsa "üstün" iddiası kurulmaz.');
  lines.push('- Desteklenmeyen işler kabul oranı paydasından çıkarılmıştır; gerekçeleri yukarıdadır.');
  lines.push('- Puanlanmamış satır varsa analiz TAM değildir ve C14 kararına girdi olamaz.');
  lines.push('');
  return lines.join('\n');
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  try {
    if (args.template === true) {
      const csv = templateCsv();
      if (typeof args.out === 'string') {
        fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
        fs.writeFileSync(path.resolve(args.out), csv, 'utf8');
        console.log('şablon yazıldı: ' + args.out + ' (108 koşu)');
      } else {
        process.stdout.write(csv);
      }
      return 0;
    }
    const csvPath = path.resolve(typeof args.csv === 'string' ? args.csv : path.join(ROOT, 'artifacts', 'c13', 'KOSU-KAYDI.csv'));
    if (!fs.existsSync(csvPath)) {
      console.error('kayıt yok: ' + csvPath + ' — önce --template ile şablon üretin');
      return 2;
    }
    const records = toObjects(parseCsv(fs.readFileSync(csvPath, 'utf8')));
    const validation = validateRows(records);
    const analysis = analyze(validation);
    if (validation.errors.length) {
      console.error('GEÇERSİZ kayıt (' + validation.errors.length + ' hata):');
      for (const e of validation.errors.slice(0, 12)) console.error('  ✗ ' + (e.line ? 'satır ' + e.line + ': ' : '') + e.message);
      return 1;
    }
    const text = args.json === true ? JSON.stringify(analysis, null, 2) : renderReport(analysis);
    if (typeof args.out === 'string') {
      fs.writeFileSync(path.resolve(args.out), text, 'utf8');
      console.log('rapor yazıldı: ' + args.out);
    } else {
      console.log(text);
    }
    if (!analysis.complete) {
      console.error('EKSİK — puanlanmamış ' + analysis.unscored + ' satır; C13 kapanmaz.');
      return 1;
    }
    return 0;
  } catch (e) {
    console.error('HATA ' + (e.code || '') + ': ' + e.message);
    return 2;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = main();
