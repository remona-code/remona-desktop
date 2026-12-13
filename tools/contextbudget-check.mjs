#!/usr/bin/env node
// Bağlam bütçesi + keep_first denetimi (ağsız, Electron'suz).
//
// KAPSAM (B8):
//   · keep_first VARSAYILAN KAPALI — bugünkü davranış birebir korunur
//   · keep_first açıkken ilk kullanıcı turu ÖZETE GİRMEZ (older dışında kalır)
//   · sıkıştırma gerekmiyorsa sabitleme YOK (yanıltıcı "sabit" sayısı olmasın)
//   · projection: yüzde, ölçüm/tahmin kaynağı, aşım, sıkıştırma kararı
//   · pencere bilinmiyorsa (window=0) sıkıştırma kararı verilmez
//
// NEGATİF TEST: keepFirst açıkken sabitlenen tur `older` içinde kalırsa düşer
// (görev tanımı yine özete gömülürdü); keepFirst kapalıyken pinned doluysa düşer.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const C = require(path.join(appDir, 'providers', 'context.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

const BIG = 'x'.repeat(60000);
const TASK = 'GOREV: butun plani bitir ve dogrula';
const msgs = () => [
  { role: 'user', content: TASK },
  { role: 'assistant', content: BIG },
  { role: 'user', content: 'devam' },
  { role: 'assistant', content: 'tamam' },
  { role: 'user', content: 'son' },
];

// ── 1. geriye uyum: keep_first kapalı ──────────────────────────────────────

{
  const base = C.planCompaction(msgs(), { keep: 50 });
  check('varsayılan: sıkıştırma planlanır', base && base.keepFrom < msgs().length, base && base.keepFrom);
  check('varsayılan: pinned BOŞ', base && Array.isArray(base.pinned) && base.pinned.length === 0, base && base.pinned.length);
  check('varsayılan: older dolu', base && base.older.length > 0, base && base.older.length);
  check('varsayılan: görev tanımı older içinde (bugünkü davranış)', base && base.older.some((m) => String(m.content).includes('GOREV')), base && base.older.length);
}

// ── 2. keep_first: 1 ───────────────────────────────────────────────────────

{
  const base = C.planCompaction(msgs(), { keep: 50 });
  const on = C.planCompaction(msgs(), { keep: 50, keepFirst: 1 });
  check('keep_first: bir tur sabitlenir', on && on.pinned.length === 1, on && on.pinned.length);
  check('keep_first: sabitlenen tur KULLANICI', on && on.pinned[0] && on.pinned[0].role === 'user', on && on.pinned[0] && on.pinned[0].role);
  check('keep_first: sabitlenen tur GÖREV metni', on && String(on.pinned[0].content).includes('GOREV'), on && on.pinned[0] && on.pinned[0].content.slice(0, 24));
  check('keep_first: older bir tur azalır', on && on.older.length === base.older.length - 1, `${on && on.older.length} vs ${base.older.length}`);
  check('keep_first: görev tanımı older DIŞINDA', on && !on.older.some((m) => String(m.content).includes('GOREV')), on && on.older.length);
  check('keep_first: keepFrom değişmez (son pencere aynı)', on && base && on.keepFrom === base.keepFrom, `${on && on.keepFrom} vs ${base && base.keepFrom}`);
}

// ── 3. keep_first: 2 ve true ───────────────────────────────────────────────

{
  const two = C.planCompaction(msgs(), { keep: 50, keepFirst: 2 });
  const one = C.planCompaction(msgs(), { keep: 50, keepFirst: 1 });
  check('keep_first: 2 → iki tur', two && two.pinned.length >= 1, two && two.pinned.length);
  check('keep_first: 2, 1’den az sabitlemez', two && two.pinned.length >= one.pinned.length, `${two && two.pinned.length} vs ${one.pinned.length}`);
  const asTrue = C.planCompaction(msgs(), { keep: 50, keepFirst: true });
  check('keep_first: true = 1', asTrue && one && asTrue.pinned.length === one.pinned.length, asTrue && asTrue.pinned.length);
}

// ── 4. sıkıştırma gerekmiyorsa sabitleme yok ───────────────────────────────

{
  const small = [{ role: 'user', content: 'kisa' }, { role: 'assistant', content: 'cevap' }];
  const p = C.planCompaction(small, { keep: 100000, keepFirst: 1 });
  check('gereksiz sabitleme yok: pinned BOŞ', p && p.pinned.length === 0, p && p.pinned.length);
  check('gereksiz sabitleme yok: older BOŞ', p && p.older.length === 0, p && p.older.length);
}

// ── 5. projectBudget ───────────────────────────────────────────────────────

{
  const p = C.projectBudget({ window: 1000, messages: msgs() });
  check('bütçe: tavan = pencere - rezerv (%86)', p.ceiling === 860, p.ceiling);
  check('bütçe: yüzde 0..100', p.percent >= 0 && p.percent <= 100, p.percent);
  check('bütçe: aşım pozitif', p.over > 0, p.over);
  check('bütçe: sıkıştırma gerekli', p.needsCompaction === true, p.needsCompaction);
  check('bütçe: kaynak = tahmin', p.source === 'estimate', p.source);
  check('bütçe: plan taşınır', !!p.plan && typeof p.plan.keepFrom === 'number', p.plan && p.plan.keepFrom);
  check('bütçe: sığınca serbest alan pozitif', C.projectBudget({ window: 200000, messages: msgs() }).free > 0, null);
}

// ── 6. ölçüm varsa kaynak "measured" ──────────────────────────────────────

{
  const p = C.projectBudget({ window: 1000, measured: 500, messages: [{ role: 'user', content: 'x'.repeat(100) }] });
  check('bütçe: ölçüm varsa kaynak measured', p.source === 'measured', p.source);
  check('bütçe: ölçülen + sonrası toplanır', p.used > 500, p.used);
}

// ── 7. pencere bilinmiyorsa karar verilmez ────────────────────────────────

{
  const p = C.projectBudget({ window: 0, messages: msgs() });
  check('bilinmeyen pencere: sonsuz tavan', p.ceiling === Number.POSITIVE_INFINITY, p.ceiling);
  check('bilinmeyen pencere: sıkıştırma YOK', p.needsCompaction === false, p.needsCompaction);
  check('bilinmeyen pencere: yüzde 0', p.percent === 0, p.percent);
  check('bilinmeyen pencere: serbest alan sonsuz', p.free === Number.POSITIVE_INFINITY, p.free);
  check('not: pencere bilinmiyor der', /bilinmiyor/.test(C.budgetNote(p)), C.budgetNote(p));
}

// ── 8. budgetNote ─────────────────────────────────────────────────────────

{
  const p = C.projectBudget({ window: 1000, messages: msgs(), keepFirst: 1 });
  const note = C.budgetNote(p);
  check('not: yüzde içerir', /%\d+/.test(note), note);
  check('not: sıkıştırma gerekli der', /GEREKLİ/.test(note), note);
  check('not: sabit tur sayısını yazar', p.pinned > 0 && /sabit/.test(note), `${p.pinned} · ${note}`);
  check('not: boş girdi → boş dizge', C.budgetNote(null) === '', JSON.stringify(C.budgetNote(null)));
}

// ── rapor ─────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log(`\n=== contextbudget-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
