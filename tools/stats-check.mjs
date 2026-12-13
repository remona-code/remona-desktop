#!/usr/bin/env node
// Kullanım istatistikleri testi (saf; Electron'suz).
//
// renderer/stats.js'in saf dönüşümlerini gerçek sohbet kaydı biçimleriyle
// doğrular: yalnız usage taşıyan asistan mesajları sayılır, sohbet/gün
// kırılımı doğru toplanır, CSV ayraç/tırnak/BOM kurallarına uyar.
//
// Kullanım: node tools/stats-check.mjs       (bitince çıktı: PASS/FAIL)
'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { collectStats, statsCSV, estimateContextTokens, normalizeUsage, messageCost } = require(path.join(appDir, 'renderer', 'stats.js'));

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const check = (name, cond, extra = '') => (cond ? ok : bad)(name, extra);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ───────────────────────────── örnekler ─────────────────────────────

const DAY = 24 * 60 * 60 * 1000;
const T1 = Date.UTC(2026, 9, 1, 12, 0, 0); // 2026-10-01
const T2 = T1 + DAY;                        // 2026-10-02

const chats = [
  {
    id: 'c1', title: 'GLM sohbeti', updatedAt: T2,
    messages: [
      { role: 'user', content: 'selam', ts: T1 },
      { role: 'assistant', content: 'merhaba', meta: { doneAt: T1, usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } } },
      { role: 'user', content: 'devam', ts: T1 },
      { role: 'assistant', content: 'tamam', meta: { doneAt: T1, usage: { prompt_tokens: 200, completion_tokens: 60, total_tokens: 260 } } },
      // usage'sız mesaj sayılmaz
      { role: 'assistant', content: 'ölçüsüz', meta: { doneAt: T1 } },
    ],
  },
  {
    id: 'c2', title: 'kısa', updatedAt: T2,
    messages: [
      { role: 'user', content: 'toparla', ts: T2 },
      // prompt/completion yok: yalnız toplam sayılır
      { role: 'assistant', content: 'özet', meta: { doneAt: T2, usage: { total_tokens: 40 } } },
    ],
  },
  {
    id: 'c3', title: 'kodsuz sohbet', updatedAt: T2,
    messages: [{ role: 'user', content: 'merhaba' }],
  },
];

// ───────────────────────────── toplamlar ─────────────────────────────

{
  const s = collectStats(chats);
  check('toplam: yalnız usage taşıyan yanıtlar', s.totals.messages === 3, `${s.totals.messages}`);
  check('toplam: total_tokens', s.totals.total === 450, `${s.totals.total}`);
  check('toplam: prompt_tokens', s.totals.prompt === 300, `${s.totals.prompt}`);
  check('toplam: completion_tokens', s.totals.completion === 110, `${s.totals.completion}`);
  check('satır sayısı = ölçülen yanıt', s.rows.length === 3, `${s.rows.length}`);
}

{
  const s = collectStats([]);
  check('boş giriş: sıfır toplam', s.totals.total === 0 && s.totals.messages === 0);
  check('boş giriş: kırılım ve satır yok', s.chats.length === 0 && s.days.length === 0 && s.rows.length === 0);
  check('null giriş patlamaz', collectStats(null).totals.total === 0);
  check('bozuk kayıt patlamaz', collectStats([null, 42, {}]).totals.total === 0);
}

{
  const s = collectStats(chats);
  const c1 = s.chats.find((c) => c.id === 'c1');
  const c2 = s.chats.find((c) => c.id === 'c2');
  check('sohbet kırılımı: c1', !!c1 && c1.total === 410 && c1.messages === 2, c1 && JSON.stringify(c1));
  check('sohbet kırılımı: c2 eksik alanlar 0', !!c2 && c2.total === 40 && c2.prompt === 0 && c2.completion === 0);
  check("sohbet kırılımı: usage'sız sohbet listede yok", !s.chats.some((c) => c.id === 'c3'));
  check('sohbet kırılımı: toplamda azalan sıra', eq(s.chats.map((c) => c.id), ['c1', 'c2']), JSON.stringify(s.chats.map((c) => c.id)));
  check('gün kırılımı: iki gün, tarihe göre artan', eq(s.days.map((d) => d.date), ['2026-10-01', '2026-10-02']), JSON.stringify(s.days));
  check('gün kırılımı: 1. gün toplamı', s.days[0].total === 410 && s.days[0].messages === 2);
  check('gün kırılımı: 2. gün toplamı', s.days[1].total === 40 && s.days[1].messages === 1);
}

{
  // Zaman kaynağı sırası: meta.doneAt → ts → chat.updatedAt → şimdi.
  const s = collectStats([
    { id: 'a', title: '', messages: [{ role: 'assistant', meta: { ts: undefined, usage: { total_tokens: 1 } }, ts: T1 }] },
    { id: 'b', title: '', messages: [{ role: 'assistant', meta: { usage: { total_tokens: 1 } }, ts: T2 }] },
    { id: 'c', title: '', messages: [{ role: 'assistant', meta: { usage: { total_tokens: 1 } } }], updatedAt: T2 + DAY },
  ]);
  check('zaman: doneAt öncelikli', s.rows[0].date === '2026-10-01', s.rows[0] && s.rows[0].date);
  check('zaman: ts yedek', s.rows[1].date === '2026-10-02', s.rows[1] && s.rows[1].date);
  check('zaman: updatedAt yedek', s.rows[2].date === '2026-10-03', s.rows[2] && s.rows[2].date);
  check('başlıksız sohbet etiketi', s.rows[0].chat === '(başlıksız)');
}

// ───────────────────────────── CSV ─────────────────────────────

{
  const s = collectStats(chats);
  const csv = statsCSV(s);
  check('csv: BOM ile başlar', csv.charCodeAt(0) === 0xfeff);
  const lines = csv.slice(1).split('\r\n');
  check('csv: başlık satırı', lines[0] === 'tarih;sohbet;kimlik;model;girdi_token;cache_okuma;cache_yazma;çıktı_token;toplam_token;maliyet_usd;cache_tasarrufu', lines[0]);
  check('csv: satır sayısı', lines.length === 1 + s.rows.length, `${lines.length}`);
  check('csv: ayraç noktalı virgül', lines[1].split(';').length === 11, lines[1]);
  check('csv: örnek satır değerleri', lines[1] === '2026-10-01;GLM sohbeti;c1;;100;0;0;50;150;0;0', lines[1]);
}

{
  // Kaçış: ayraç/tırnak/satır sonu içeren sohbet adı çift tırnağa alınır,
  // tırnak ikiye katlanır.
  const s = collectStats([{
    id: 'cx', title: 'a;b "c"\nd', messages: [
      { role: 'assistant', meta: { usage: { total_tokens: 7 } }, ts: T1 },
    ],
  }]);
  const csv = statsCSV(s);
  const line = csv.slice(1).split('\r\n')[1];
  check('csv: özel karakterli ad tırnaklanır', line === '2026-10-01;"a;b ""c""\nd";cx;;0;0;0;0;7;0;0', line);
}

{
  check('csv: boş istatistik yalnız başlık', statsCSV(collectStats([])) === '\ufefftarih;sohbet;kimlik;model;girdi_token;cache_okuma;cache_yazma;çıktı_token;toplam_token;maliyet_usd;cache_tasarrufu');
  check('csv: null girdi patlamaz', statsCSV(null).split('\r\n').length === 1);
}

// ───────────────────────────── bağlam tahmini ─────────────────────────────

{
  // usage yoksa: karakter sayımından ~4 karakter/token.
  const msgs = [
    { role: 'user', content: 'x'.repeat(400) },
    { role: 'assistant', content: 'y'.repeat(800) },
  ];
  const est = estimateContextTokens(msgs, 'z'.repeat(80));
  check('tahmin: ölçüsüz sohbet', !est.measured && est.base === 300, JSON.stringify(est));
  check('tahmin: taslak eklenir', est.draft === 20 && est.total === 320);
  // usage varsa: son turun girdi bütçesi taban; önceki turlar sayılmaz.
  const measured = [
    { role: 'user', content: 'a'.repeat(10000) },
    { role: 'assistant', content: 'b', meta: { usage: { prompt_tokens: 5000, total_tokens: 6000 } } },
    { role: 'assistant', content: 'c'.repeat(9999), meta: { usage: { prompt_tokens: 7000, total_tokens: 7100 } } },
  ];
  const est2 = estimateContextTokens(measured, '');
  check('tahmin: gerçek usage tabanı (en büyük prompt)', est2.measured && est2.base === 7000, JSON.stringify(est2));
  check('tahmin: prompt yoksa total kullanılır', estimateContextTokens([
    { role: 'assistant', content: '', meta: { usage: { total_tokens: 1234 } } },
  ], '').base === 1234);
  check('tahmin: boş girişler', estimateContextTokens([], '').total === 0 && !estimateContextTokens(null, null).measured);
}

// ───────────────────────── usage normalizasyonu ─────────────────────────

{
  // OpenAI: cached ⊂ prompt → faturalanabilir girdi = prompt − cached.
  const o = normalizeUsage({ prompt_tokens: 300, completion_tokens: 50, total_tokens: 350,
    prompt_tokens_details: { cached_tokens: 200 } });
  check('normalize: OpenAI cached alt küme', !!o && o.prompt === 300 && o.cached === 200 && o.uncached === 100,
    JSON.stringify(o));
  check('normalize: toplam alanlar', !!o && o.completion === 50 && o.total === 350);

  // Anthropic: input_tokens cache'i DIŞLAR; total_tokens YOKTUR (bayat gate
  // bugında bu kayıtlar istatistikten düşüyordu).
  const a = normalizeUsage({ input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 200 });
  check('normalize: Anthropic usage kabul edilir', !!a, JSON.stringify(a));
  check('normalize: Anthropic uncached = input_tokens', !!a && a.uncached === 100 && a.cached === 200);
  check('normalize: Anthropic toplam türetilir', !!a && a.total === 340, a && String(a.total));

  // DeepSeek alanı + yalnız total_tokens (c2 biçimi).
  check('normalize: DeepSeek cache alanı', (() => {
    const d = normalizeUsage({ prompt_tokens: 100, prompt_cache_hit_tokens: 60, completion_tokens: 10 });
    return !!d && d.cached === 60 && d.uncached === 40;
  })());
  check('normalize: usage yoksa null', normalizeUsage(null) === null && normalizeUsage({}) === null);
}

// ───────────────────────── maliyet aritmetiği ─────────────────────────

{
  const PRICE = { in: 0.15, cached: 0.03, write: 0.6, out: 0.6 };   // reMona fixture
  const n = { prompt: 300, completion: 50, total: 350, cached: 200, write: 0, uncached: 100 };
  const c = messageCost(n, PRICE);
  // 100/1M × 0.15 + 200/1M × 0.03 + 0 + 50/1M × 0.6 = 0.000015 + 0.000006 + 0.00003
  check('maliyet: formül (in/cached/out)', c.priced && Math.abs(c.costUsd - (0.000015 + 0.000006 + 0.00003)) < 1e-12,
    String(c && c.costUsd));
  check('maliyet: cache tasarrufu (in − cached)', Math.abs(c.savedUsd - (200 / 1e6) * (0.15 - 0.03)) < 1e-12,
    String(c && c.savedUsd));
  // Cache yazma oranı da fiyatlanır.
  const w = messageCost({ prompt: 0, completion: 0, total: 0, cached: 0, write: 1000, uncached: 0 }, PRICE);
  check('maliyet: cache yazma oranı', Math.abs(w.costUsd - (1000 / 1e6) * 0.6) < 1e-12, String(w && w.costUsd));
  // Fiyatsız model: token sayılır, maliyet 0 ve işaretli.
  const f = messageCost(n, null);
  check('maliyet: fiyatsız model işaretli', !f.priced && f.costUsd === 0 && f.savedUsd === 0);
}

// ───────────────────────── fiyatlı toplama + coder ─────────────────────────

{
  // Anthropic biçimli mesaj artık İSTATİSTİĞE GİRER (total_tokens yokluğu
  // onu düşürüyordu) ve model fiyatıyla ücretlenir.
  const anth = [{
    id: 'cA', title: 'Anthropic', updatedAt: T2,
    model: 'claude-sonnet-5',
    messages: [{ role: 'assistant', meta: { doneAt: T1, usage: { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 200 } } }],
  }];
  const priceOf = (id) => (id === 'claude-sonnet-5' ? { in: 2, cached: 0.2, write: 0, out: 10 } : null);
  const s = collectStats(anth, priceOf);
  check('Anthropic usage istatistikte sayılır', s.totals.messages === 1 && s.totals.total === 340,
    JSON.stringify(s.totals));
  // 100/1M×2 + 200/1M×0.2 + 40/1M×10 = 0.00064
  check('Anthropic maliyet doğru', Math.abs(s.totals.costUsd - 0.00064) < 1e-12, String(s.totals.costUsd));
  check('Anthropic cache tasarrufu', Math.abs(s.totals.savedUsd - (200 / 1e6) * 1.8) < 1e-12, String(s.totals.savedUsd));
  check('fiyatsız model maliyeti 0 ama kayıt sayılır', (() => {
    const s2 = collectStats(anth, () => null);
    return s2.totals.messages === 1 && s2.totals.costUsd === 0;
  })());
}

{
  // Coder koşuları: usageLog kayıtları (_scope: 'coder') toplanır — eski
  // "coder ölçülmedi" kısıtı kalktı.
  const coder = [
    { model: 'glm-5.3-flash', _scope: 'coder', ts: T1, prompt_tokens: 1000, completion_tokens: 500 },
    { model: 'glm-5.3-flash', _scope: 'coder', ts: T1, usage: { prompt_tokens: 2000, completion_tokens: 250 } },
  ];
  const s = collectStats([], (id) => (id === 'glm-5.3-flash' ? { in: 0.078, cached: 0, write: 0, out: 0.26 } : null), coder);
  check('coder: iki tur sayılır', s.totals.messages === 2, JSON.stringify(s.totals));
  check('coder: token toplamı', s.totals.prompt === 3000 && s.totals.completion === 750);
  // 1000/1M×0.078 + 500/1M×0.26 + 2000/1M×0.078 + 250/1M×0.26
  const expected = (1000 * 0.078 + 500 * 0.26 + 2000 * 0.078 + 250 * 0.26) / 1e6;
  check('coder: maliyet toplanır', Math.abs(s.totals.costUsd - expected) < 1e-12, String(s.totals.costUsd));
  check('coder: gün kırılımına girer', s.days.length === 1 && s.days[0].messages === 2);
}

// ───────────────────────────── sonuç ─────────────────────────────

const failed = results.filter((r) => !r.pass);
for (const r of results) {
  console.log((r.pass ? '  ✓ ' : '  ✗ ') + r.name + (r.pass && r.extra ? '  [' + r.extra + ']' : r.extra ? '  [' + r.extra + ']' : ''));
}
console.log(failed.length ? `FAIL ${failed.length}/${results.length}` : `PASS ${results.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
