#!/usr/bin/env node
// İnsan kapıları atama kaydı — A10/C13/D16.
//
// NE YAPAR:
//   `artifacts/atama/ATAMA.csv` içindeki 15 slotu doğrular ve yalnız gerçek
//   isim + kabul tarihi + kapsam taşıyan `atandi` satırlarını sayar. A10 üç
//   ortağı, C13 sekiz rolü ve D16 imza sahibini ayrı raporlar. C13 koşu
//   kaydındaki puanlanmış satır sayısını da (varsa) gösterir.
//
// NE YAPMAZ:
//   Kimseyi atamaz, isim uyduramaz, imza/katılım doğrulamaz, C13 koşusu
//   yürütmez. `atandi` yalnız "kişi bu rolü kabul etti" demektir; A10
//   anlaşması, iki iş, C13 108 koşusu ve D16 imzası ayrı kanıt ister.
//
// KULLANIM:
//   node tools/atama.mjs --status
//   node tools/atama.mjs --validate
//   node tools/atama.mjs --status --json
//   node tools/atama.mjs --file artifacts/atama/ATAMA.csv
//
// ÇIKIŞ: 0 geçerli kayıt (boş şablon dahil) · 1 geçersiz kayıt · 2 kullanım
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv as parseC13Csv, toObjects as toC13Objects, validateRows as validateC13Rows } from './c13-analysis.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_FILE = path.join(ROOT, 'artifacts', 'atama', 'ATAMA.csv');
const C13_CSV = path.join(ROOT, 'artifacts', 'c13', 'KOSU-KAYDI.csv');
const COLUMNS = ['gate', 'slot', 'role', 'name', 'org_ref', 'accepted_at', 'scope', 'status', 'notes'];
const STATUSES = new Set(['bos', 'atandi', 'reddedildi']);
const PLACEHOLDER = /^(—|-|tbd|todo|atanacak|bekliyor|isim|placeholder|n\/a|na|xxx?|\.{2,})$/i;

const SLOTS = [
  { gate: 'a10', slot: 'd1', role: 'design-partner', label: 'A10 tasarım ortağı D1' },
  { gate: 'a10', slot: 'd2', role: 'design-partner', label: 'A10 tasarım ortağı D2' },
  { gate: 'a10', slot: 'd3', role: 'design-partner', label: 'A10 tasarım ortağı D3' },
  { gate: 'a10', slot: 'product-owner', role: 'product-owner', label: 'A10 ürün tarafı anlaşma sahibi' },
  { gate: 'a10', slot: 'coordinator', role: 'coordinator', label: 'A10 koordinatörü' },
  { gate: 'a10', slot: 'verifier', role: 'verifier', label: 'A10 kayıt doğrulayıcı' },
  { gate: 'c13', slot: 'quality-owner', role: 'quality-owner', label: 'C13 kalite sahibi' },
  { gate: 'c13', slot: 'product-owner', role: 'product-owner', label: 'C13 ürün sahibi' },
  { gate: 'c13', slot: 'experience-runner', role: 'experience-runner', label: 'C13 108 koşu yürütücüsü' },
  { gate: 'c13', slot: 'platform', role: 'platform', label: 'C13 platform/sürüm sahibi' },
  { gate: 'c13', slot: 'coordinator', role: 'coordinator', label: 'C13 kör eşleme koordinatörü' },
  { gate: 'c13', slot: 'evaluator1', role: 'evaluator', label: 'C13 kör puanlayıcı 1' },
  { gate: 'c13', slot: 'evaluator2', role: 'evaluator', label: 'C13 kör puanlayıcı 2' },
  { gate: 'c13', slot: 'arbiter', role: 'arbiter', label: 'C13 hakem' },
  { gate: 'd16', slot: 'product-signatory', role: 'product-signatory', label: 'D16 ürün imza sahibi' },
];
const SLOT_KEY = new Map(SLOTS.map((s) => [s.gate + '/' + s.slot, s]));
const PARTNER_KEYS = ['a10/d1', 'a10/d2', 'a10/d3'];
const C13_SCORER_KEYS = ['c13/evaluator1', 'c13/evaluator2', 'c13/arbiter'];

function filled(v) {
  const s = String(v == null ? '' : v).trim();
  return Boolean(s) && !PLACEHOLDER.test(s);
}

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
      } else field += ch;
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
  if (!rows.length) throw new Error('CSV boş');
  const head = rows[0].map((v) => String(v).trim());
  const missing = COLUMNS.filter((c) => !head.includes(c));
  if (missing.length) throw new Error('eksik sütun: ' + missing.join(', '));
  if (new Set(head).size !== head.length) throw new Error('yinelenen sütun başlığı');
  return rows.slice(1).map((cells, i) => {
    const obj = { __line: i + 2 };
    for (const c of COLUMNS) obj[c] = String(cells[head.indexOf(c)] == null ? '' : cells[head.indexOf(c)]).trim();
    return obj;
  });
}

export function validate(records) {
  const errors = [];
  const byKey = new Map();
  for (const rec of records) {
    const key = rec.gate + '/' + rec.slot;
    if (byKey.has(key)) errors.push({ line: rec.__line, message: 'yinelenen slot: ' + key });
    else byKey.set(key, rec);
    if (!SLOT_KEY.has(key)) errors.push({ line: rec.__line, message: 'bilinmeyen slot: ' + key });
  }
  for (const slot of SLOTS) {
    const key = slot.gate + '/' + slot.slot;
    const rec = byKey.get(key);
    if (!rec) { errors.push({ message: 'eksik slot: ' + key }); continue; }
    if (rec.role !== slot.role) errors.push({ line: rec.__line, message: `${key}: rol '${slot.role}' olmalı, '${rec.role}' var` });
    const status = rec.status.toLowerCase();
    if (!STATUSES.has(status)) {
      errors.push({ line: rec.__line, message: `${key}: durum bos/atandi/reddedildi olmalı` });
      continue;
    }
    if (status === 'atandi') {
      if (!filled(rec.name)) errors.push({ line: rec.__line, message: `${key}: 'atandi' için gerçek isim gerekli` });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rec.accepted_at) || Number.isNaN(Date.parse(rec.accepted_at))) {
        errors.push({ line: rec.__line, message: `${key}: kabul tarihi YYYY-AA-GG olmalı` });
      }
      if (!filled(rec.scope)) errors.push({ line: rec.__line, message: `${key}: 'atandi' için kapsam gerekli` });
    } else if (status === 'bos') {
      if (filled(rec.name) || filled(rec.accepted_at) || filled(rec.scope)) {
        errors.push({ line: rec.__line, message: `${key}: 'bos' satırda isim/tarih/kapsam olamaz` });
      }
    } else if (!filled(rec.notes)) {
      errors.push({ line: rec.__line, message: `${key}: 'reddedildi' için gerekçe (notes) gerekli` });
    }
  }
  const assignedNames = (keys) => keys.map((k) => byKey.get(k)).filter((r) => r && r.status.toLowerCase() === 'atandi').map((r) => r.name.trim());
  const partners = assignedNames(PARTNER_KEYS);
  if (new Set(partners).size !== partners.length) errors.push({ message: 'A10 ortakları farklı kişiler olmalı' });
  const scorers = assignedNames(C13_SCORER_KEYS);
  if (new Set(scorers).size !== scorers.length) errors.push({ message: 'C13 puanlayıcı 1/2 ve hakem farklı kişiler olmalı' });
  return { errors, byKey };
}

export function summarize(byKey) {
  const count = (keys) => keys.filter((k) => byKey.get(k) && byKey.get(k).status.toLowerCase() === 'atandi').length;
  const a10Partners = count(PARTNER_KEYS);
  const a10Internal = count(['a10/product-owner', 'a10/coordinator', 'a10/verifier']);
  const c13Roles = count(SLOTS.filter((s) => s.gate === 'c13').map((s) => 'c13/' + s.slot));
  const d16Signatory = count(['d16/product-signatory']);
  return {
    a10Partners, a10Internal, a10Staffed: a10Partners === 3 && a10Internal === 3,
    c13Roles, c13Staffed: c13Roles === 8,
    d16Signatory, d16Staffed: d16Signatory === 1,
    total: a10Partners + a10Internal + c13Roles + d16Signatory,
    slots: SLOTS.length,
  };
}

function c13Measured() {
  if (!fs.existsSync(C13_CSV)) return null;
  try {
    const rows = toC13Objects(parseC13Csv(fs.readFileSync(C13_CSV, 'utf8')));
    const v = validateC13Rows(rows);
    return { measured: v.rows.filter((r) => r.scored).length, rows: v.rows.length };
  } catch {
    return { measured: 0, rows: 0, error: true };
  }
}

export function statusText(summary, c13) {
  const lines = [];
  lines.push('— atama durumu (yalnız gerçek isim + kabul + kapsam sayılır) —');
  lines.push(`A10 ortak: ${summary.a10Partners}/3 · iç rol: ${summary.a10Internal}/3 — ${summary.a10Staffed ? 'KADRO HAZIR (imza + 2 iş/ortak ayrıca)' : 'KAPI KAPALI'}`);
  lines.push(`C13 rol: ${summary.c13Roles}/8 — ${summary.c13Staffed ? 'KADRO HAZIR (108 koşu + puanlama ayrıca)' : 'KAPI KAPALI'}`);
  lines.push(`D16 imza sahibi: ${summary.d16Signatory}/1 — ${summary.d16Staffed ? 'ATANDI (imza ayrıca doğrulanır)' : 'ERTELENDİ'}`);
  if (c13) lines.push(`C13 puanlanmış koşu: ${c13.measured}/108 · kayıt satırı: ${c13.rows}${c13.error ? ' (kayıt okunamadı)' : ''}`);
  lines.push(`Toplam doğrulanmış atama: ${summary.total}/${summary.slots}`);
  return lines.join('\n');
}

export function main(argv = process.argv.slice(2)) {
  let file = DEFAULT_FILE;
  let json = false;
  let validateOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      console.log('kullanım: node tools/atama.mjs [--status|--validate] [--file ATAMA.csv] [--json]');
      return 0;
    }
    if (a === '--status') continue;
    if (a === '--validate') { validateOnly = true; continue; }
    if (a === '--json') { json = true; continue; }
    if (a === '--file') { file = path.resolve(String(argv[++i] || '')); continue; }
    console.error('bilinmeyen argüman: ' + a);
    return 2;
  }
  if (!fs.existsSync(file)) {
    console.error('kayıt yok: ' + file + ' — artifacts/atama/ATAMA.csv şablonunu kullanın');
    return 2;
  }
  let records;
  try {
    records = toObjects(parseCsv(fs.readFileSync(file, 'utf8')));
  } catch (e) {
    console.error('GEÇERSİZ CSV: ' + e.message);
    return 1;
  }
  const { errors, byKey } = validate(records);
  const summary = summarize(byKey);
  const c13 = c13Measured();
  if (json) {
    console.log(JSON.stringify({ ok: errors.length === 0, summary, c13, errors }, null, 2));
  } else {
    console.log(statusText(summary, c13));
    if (errors.length) {
      console.error('\nGEÇERSİZ kayıt (' + errors.length + ' hata):');
      for (const e of errors) console.error('  ✗ ' + (e.line ? 'satır ' + e.line + ': ' : '') + e.message);
    }
  }
  if (validateOnly && errors.length) return 1;
  return errors.length ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = main();
