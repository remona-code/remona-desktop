#!/usr/bin/env node
// check:c13analysis — C13 analiz aracının sözleşmesi.
//
// Bu kapı GERÇEK ölçüm sonucu üretmez: 108 koşuluk sentetik kayıtla analizin
// kapsam, Wilson aralığı, desteklenmeyen iş, yanlış başarı ve eşlenik sayımları
// doğru hesapladığını; eksik/çelişkili kaydı reddettiğini ölçer. Girdi
// `artifacts/c13/` durumuna dokunmaz.
'use strict';

import {
  TASKS,
  PRODUCTS,
  REPEATS,
  templateCsv,
  parseCsv,
  toObjects,
  validateRows,
  analyze,
  renderReport,
} from './c13-analysis.mjs';

let pass = 0;
let fail = 0;
const failures = [];
const check = (name, ok, detail) => {
  if (ok) {
    pass++;
    console.log('  ok  ' + name + (detail ? '  — ' + detail : ''));
  } else {
    fail++;
    failures.push(name + (detail ? ' — ' + detail : ''));
    console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
  }
};

const LABEL = { R: 'A', A: 'B', B: 'C' };
const clone = (x) => JSON.parse(JSON.stringify(x));

function completeRows() {
  const rows = [];
  TASKS.forEach((task, ti) => {
    for (const repeat of REPEATS) {
      for (const product of PRODUCTS) {
        const rec = {
          task_id: task.id,
          family: task.family,
          product,
          repeat: String(repeat),
          blind_label: LABEL[product],
          accepted: '0',
          false_success: '0',
          human_time_sec: String(600 + ti * 10 + repeat * 5),
          cost_usd: String(1 + ti * 0.1),
          supported: '1',
          unsupported_reason: '',
          evaluator1: 'E1',
          evaluator2: 'E2',
          arbiter: '',
          evidence_ref: `ev-${task.id}-${product}-${repeat}`,
          browser_before: 'dar.png',
          browser_after: 'genis.png',
          notes: '',
        };
        let accepted = 0;
        if (product === 'R') accepted = repeat <= 2 || (repeat === 3 && ti < 6) ? 1 : 0;
        if (product === 'A') accepted = repeat === 1 && ti < 6 ? 1 : 0;
        if (product === 'B') accepted = repeat === 1 ? 1 : 0;
        // R · ilk görev · ilk tekrar: yanlış başarı (testler yeşil, sonuç yanlış).
        if (product === 'R' && task.id === 'coupon-cart-total' && repeat === 1) {
          accepted = 0;
          rec.false_success = '1';
        }
        rec.accepted = String(accepted);
        // A · impact-list-files · tekrar 3 desteklenmiyor.
        if (product === 'A' && task.id === 'impact-list-files' && repeat === 3) {
          rec.supported = '0';
          rec.unsupported_reason = 'sürümde bu özellik yok';
          rec.accepted = '';
          rec.false_success = '';
          rec.human_time_sec = '';
          rec.cost_usd = '';
          rec.evidence_ref = '';
        }
        // B · plugin-data-scrub · tekrar 3 henüz puanlanmadı.
        if (product === 'B' && task.id === 'plugin-data-scrub' && repeat === 3) {
          rec.accepted = '';
          rec.false_success = '';
          rec.human_time_sec = '';
          rec.cost_usd = '';
          rec.evidence_ref = '';
        }
        rows.push(rec);
      }
    }
  });
  return rows;
}

const errCodes = (v) => v.errors.map((e) => e.code);

// ── 1. şablon ve ayrıştırma ─────────────────────────────────────────────────
{
  const csv = templateCsv();
  const parsed = toObjects(parseCsv(csv));
  check('şablon 108 koşu üretir', parsed.length === 108, String(parsed.length));
  check('şablon ürün/tekrar dengesi (36 × 3)', parsed.filter((r) => r.product === 'R').length === 36 &&
    parsed.filter((r) => r.repeat === '1').length === 36);
  const v = validateRows(parsed);
  check('boş şablon geçerli ama TAM değil', v.ok && v.rows.length === 108 && v.rows.every((r) => r.scored === false));
  const a = analyze(v);
  check('boş şablonda oran üretilmez', a.products.R.rate === null && a.products.R.n === 0);
  check('boş şablonda durum EKSİK', a.complete === false);
  const q = parseCsv('a,b\n"x,y","tırnak ""ç"" içerir"\n');
  check('CSV tırnak/kaçış ayrıştırır', q[1][0] === 'x,y' && q[1][1] === 'tırnak "ç" içerir');
}

// ── 2. tam sentetik kayıt ───────────────────────────────────────────────────
const rows = completeRows();
const v = validateRows(rows);
const a = analyze(v);
{
  check('tam kayıt hatasız', v.ok, errCodes(v).join(','));
  check('108 satır', a.rows === 108, String(a.rows));
  check('R: 36 puanlı, 29 kabul', a.products.R.n === 36 && a.products.R.accepted === 29,
    `n=${a.products.R.n} k=${a.products.R.accepted}`);
  check('R oranı 29/36', Math.abs(a.products.R.rate - 29 / 36) < 1e-4, String(a.products.R.rate));
  check('R Wilson %95 sınırları', a.products.R.wilson95 &&
    Math.abs(a.products.R.wilson95.low - 0.6497) < 0.002 &&
    Math.abs(a.products.R.wilson95.high - 0.9025) < 0.002,
    JSON.stringify(a.products.R.wilson95));
  check('A: desteklenmeyen iş paydadan çıkar (35)', a.products.A.n === 35 && a.products.A.accepted === 6);
  check('A Wilson %95 sınırları', a.products.A.wilson95 &&
    Math.abs(a.products.A.wilson95.low - 0.0810) < 0.002 &&
    Math.abs(a.products.A.wilson95.high - 0.3268) < 0.002,
    JSON.stringify(a.products.A.wilson95));
  check('B: puanlanmamış satır paydadan çıkar (35)', a.products.B.n === 35 && a.products.B.accepted === 12);
  check('desteklenmeyen iş gerekçesiyle listelenir', a.unsupported === 1 &&
    a.products.A.unsupported.length === 1 &&
    /özellik yok/.test(a.products.A.unsupported[0].reason));
  check('yanlış başarı ayrı sayılır', a.falseSuccesses.length === 1 &&
    a.falseSuccesses[0].task === 'coupon-cart-total');
  check('puanlanmamış satır sayılır', a.unscored === 1);
  check('kısmi kayıt TAM değil', a.complete === false);
  check('eşlenik R–A: 11 kazanç, 1 eksik', a.paired.A.win === 11 && a.paired.A.incomplete === 1,
    JSON.stringify({ win: a.paired.A.win, loss: a.paired.A.loss, tie: a.paired.A.tie, incomplete: a.paired.A.incomplete }));
  check('eşlenik R–B: 11 kazanç, 1 eksik', a.paired.B.win === 11 && a.paired.B.incomplete === 1);
  const report = renderReport(a);
  check('rapor Wilson ve dürüst sınırı yazar', /Wilson/.test(report) && /Dürüst sınır/.test(report) && /TAM değildir/.test(report));
  check('rapor eşlenik özeti doğru', /R–A \*\*11 kazanç \/ 0 kayıp \/ 0 berabere \/ 1 eksik\*\*/.test(report), report.split('\n').find((l) => l.startsWith('Eşlenik özet')) || '');
}

// ── 3. geçersiz kayıtlar reddedilir ─────────────────────────────────────────
{
  const missing = clone(rows).slice(0, -1);
  check('eksik satır reddedilir', errCodes(validateRows(missing)).includes('E_COVERAGE'));

  const dup = clone(rows);
  dup[1] = clone(dup[0]);
  check('yinelenen koşu reddedilir', errCodes(validateRows(dup)).includes('E_DUPLICATE'));

  const noReason = clone(rows);
  const u = noReason.find((r) => r.supported === '0');
  u.unsupported_reason = '';
  check('desteklenmeyen işte gerekçe zorunlu', errCodes(validateRows(noReason)).includes('E_NO_REASON'));

  const contradiction = clone(rows);
  const f = contradiction.find((r) => r.product === 'R' && r.false_success === '1');
  f.accepted = '1';
  check('yanlış başarı + kabul çelişkisi reddedilir', errCodes(validateRows(contradiction)).includes('E_FALSE_SUCCESS'));

  const noEval = clone(rows);
  const s = noEval.find((r) => r.accepted === '1');
  s.evaluator1 = '';
  check('puanlayıcı kimliği zorunlu', errCodes(validateRows(noEval)).includes('E_EVALUATORS'));

  const noEv = clone(rows);
  const e = noEv.find((r) => r.accepted === '1');
  e.evidence_ref = '';
  check('kanıt referansı zorunlu', errCodes(validateRows(noEv)).includes('E_EVIDENCE'));

  const noBrowser = clone(rows);
  const b = noBrowser.find((r) => r.task_id === 'combobox-aria-expanded' && r.product === 'R' && r.accepted === '1');
  b.browser_before = '';
  check('arayüz kabulünde iki genişlik kanıtı zorunlu', errCodes(validateRows(noBrowser)).includes('E_BROWSER'));

  const badMap = clone(rows);
  const m = badMap.find((r) => r.product === 'R');
  m.blind_label = 'Z';
  check('ürün→kör etiket eşlemesi tutarlı olmalı', errCodes(validateRows(badMap)).includes('E_BLIND_MAP'));

  const badBool = clone(rows);
  badBool[0].accepted = '2';
  check('kabul alanı 0/1', errCodes(validateRows(badBool)).includes('E_BOOL'));

  const unsupportedScored = clone(rows);
  const us = unsupportedScored.find((r) => r.supported === '0');
  us.human_time_sec = '12';
  check('desteklenmeyen işe süre yazılamaz', errCodes(validateRows(unsupportedScored)).includes('E_UNSUPPORTED_SCORED'));

  const unknown = clone(rows);
  unknown[0].task_id = 'bilinmeyen-gorev';
  check('bilinmeyen görev reddedilir', errCodes(validateRows(unknown)).includes('E_TASK'));

  const badFamily = clone(rows);
  badFamily[0].family = 'Yanlış aile';
  check('aile uyuşmazlığı reddedilir', errCodes(validateRows(badFamily)).includes('E_FAMILY'));
}

// ── 4. tam (108/108 puanlı) kayıt TAM olur ──────────────────────────────────
{
  const full = clone(rows);
  const b = full.find((r) => r.product === 'B' && r.task_id === 'plugin-data-scrub' && r.repeat === '3');
  b.accepted = '0';
  b.false_success = '0';
  b.human_time_sec = '900';
  b.cost_usd = '1.5';
  b.evidence_ref = 'ev-plugin-3';
  const a2 = analyze(validateRows(full));
  check('tüm satırlar puanlanınca TAM', a2.complete === true && a2.products.B.n === 36, JSON.stringify({ complete: a2.complete, n: a2.products.B.n }));
}

console.log('\n' + pass + '/' + (pass + fail) + ' denetim geçti');
if (fail) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
