#!/usr/bin/env node
// reMona — ORTAK BÜTÇE REZERVASYONU KAPISI (B03) — Electron'suz, ağ YALNIZ
// loopback sahte uca (canlı sağlayıcı/ücretli çağrı yok).
//
// Plan kabul maddesi (REMONA-PLAN.md §11 B03):
//   "50 eşzamanlı sahte istekte kabul edilen üst sınırlar toplamı kalan bütçeyi
//    aşmaz. İptal çift iade doğurmaz."
//
// Kapı üç katmanı sınar:
//   1. SAF DEFTER: atomik check+insert, kalan = tavan − kesinleşen − açık
//      rezervasyon; settle/cancel durum makinesi (çift iade yok, geç fatura
//      kaybolmaz, belirsiz iptal rezervasyonu TUTAR).
//   2. 50 EŞZAMANLI İSTEK: her kabul, karar anındaki kalandan küçük/eşit;
//      kabul edilen üst sınırların toplamı tavanı aşmaz; ölçülen aşım 0.
//   3. UÇTAN UCA (sahte uç): bilinmeyen/kısmi fiyat + tavan → çağrı HİÇ
//      başlamaz; kapsam penceresi yoksa aynı; ön plan çocuk AYNI kök defterden
//      rezerve eder; 429 yeniden denemesi YENİ kimlik alır.
//
// Kullanım: node tools/budgetres-check.mjs
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const L = require(path.join(appDir, 'providers', 'spend-ledger.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, eps = 1e-12) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const usd = (v) => (v == null ? '—' : '$' + Number(v).toFixed(9));
const stateOf = (root) => L.state(root);

// ── sahte uç ───────────────────────────────────────────────────────────────
const PRICE = { in: 10, cached: 10, write: 10, out: 10 };   // $/1M — tek biçim
const UNIFORM = { prompt_tokens: 500, completion_tokens: 500 }; // 1000 token = $0.010
const MAX_COST = 1.0; // ctx 100000 × $10/1M

const sse = (frames) => frames.map((f) => (typeof f === 'string' ? f : 'data: ' + JSON.stringify(f) + '\n\n')).join('');

function startMock(plan) {
  const lines = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* boş gövde */ }
      n += 1;
      const id = 'F' + String(n).padStart(3, '0');
      const tools = body && Array.isArray(body.tools) ? body.tools.map((t) => (t.function ? t.function.name : t.name)) : null;
      const text = JSON.stringify((body && body.messages) || []);
      const line = { id, n, model: body ? body.model : '', tools, text, status: 200 };
      lines.push(line);
      const p = plan({ n, id, body, tools, text }) || {};
      if (p.status) {
        line.status = p.status;
        res.writeHead(p.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: p.message || 'hata', type: 'hata' } }));
        return;
      }
      const usage = p.usage || UNIFORM;
      const calls = p.toolCalls || [];
      const tcs = calls.map((tc, i) => ({ index: i, id: tc.id || 'c' + i, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) } }));
      const frames = [];
      if (p.text || tcs.length) {
        frames.push({ id: 'chatcmpl-' + id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(p.text ? { content: p.text } : {}), ...(tcs.length ? { tool_calls: tcs } : {}) }, finish_reason: null }] });
      }
      frames.push({ id: 'chatcmpl-' + id, choices: [{ index: 0, delta: {}, finish_reason: tcs.length ? 'tool_calls' : 'stop' }] });
      frames.push({ id: 'chatcmpl-' + id, choices: [], usage });
      frames.push('data: [DONE]\n\n');
      const send = () => {
        try {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'x-request-id': 'req-' + id });
          res.end(sse(frames));
        } catch { /* soket kapandı */ }
      };
      // Eşzamanlı çocukların hepsi rezervasyonlarını YAPSIN diye yanıt gecikir.
      if (p.delayMs) setTimeout(send, p.delayMs); else send();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    lines,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  })));
}

const mkProvider = (base, models) => ({ id: 'mock', name: 'Sahte uç', kind: 'openai', baseUrl: base, apiKey: 'sk-test', models });
const M = (id, { price = PRICE, ctx = 100000, extra = {} } = {}) => ({ id, ...(price ? { price } : {}), ...(ctx ? { ctx } : {}), ...extra });
const toolCall = (name, args, id = 'tc1') => ({ toolCalls: [{ id, name, args }] });

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-budgetres-'));
fs.writeFileSync(path.join(ws, 'a.txt'), 'A-içerik\n', 'utf8');

async function runAgent(mock, models, request, extra = {}) {
  const events = [];
  const summary = await A.runLocalAgent({
    provider: mkProvider(mock.base, models),
    request: { model: models[0].id, workspace: ws, mode: 'full', task: 'işi yap', ...request },
    signal: null,
    emit: (ev, payload) => { try { events.push([ev, JSON.parse(JSON.stringify(payload))]); } catch { events.push([ev, payload]); } },
    log: () => {},
    ...extra,
  });
  return { summary, events };
}
const errPayload = (events) => (events.filter(([ev]) => ev === 'error').pop() || [null, null])[1];

// ═══ 1) SAF DEFTER: formül + durum makinesi ════════════════════════════════
{
  L._reset();
  const root = 'r-math';
  L.open({ rootRunId: root, capUsd: 1 });
  const a = L.reserve(root, 'a', 0.6);
  check('defter: ilk rezervasyon kabul, kalan 0.4', a.ok && near(a.remaining, 0.4), JSON.stringify(a));
  const bRef = L.reserve(root, 'b', 0.5);
  check('defter: kalanı aşan rezervasyon REDDEDİLİR', bRef.ok === false && bRef.reason === 'insufficient' && near(bRef.remaining, 0.4), JSON.stringify(bRef));
  const sa = L.settle(root, 'a', 0.35);
  check('defter: settle gerçek ücreti yazar, kalan 0.65', sa.ok && near(sa.remaining, 0.65), JSON.stringify(sa));
  const b = L.reserve(root, 'b', 0.5);
  check('defter: iade edilen fark yeniden dağıtılır', b.ok && near(b.remaining, 0.15), JSON.stringify(b));
  const sb = L.settle(root, 'b', 0.4);
  check('defter: ikinci settle kalanı 0.25 yapar', sb.ok && near(sb.remaining, 0.25), JSON.stringify(sb));
  const again = L.settle(root, 'b', 0.4);
  check('defter: aynı isteğe ikinci settle ÇİFT SAYMAZ', again.ok === false && again.reason === 'already_settled' && near(again.remaining, 0.25), JSON.stringify(again));
  const st = stateOf(root);
  check('defter: özet tavan/kesinleşen/rezerve tutarlı', near(st.capUsd, 1) && near(st.settledUsd, 0.75) && near(st.reservedUsd, 0) && near(st.remainingUsd, 0.25), JSON.stringify(st));
}

// ═══ 2) İPTAL / İADE MATRİSİ ═══════════════════════════════════════════════
{
  L._reset();
  const root = 'r-cancel';
  L.open({ rootRunId: root, capUsd: 1 });

  // (a) bir kez iptal iade eder; ikinci iptal no-op.
  L.reserve(root, 'c1', 0.4);
  const c1 = L.cancel(root, 'c1');
  const c1b = L.cancel(root, 'c1');
  check('iptal: bir kez iade eder', c1.ok && c1.refunded === true && near(c1.remaining, 1), JSON.stringify(c1));
  check('iptal: İKİNCİ iptal çift iade doğurmaz', c1b.ok && c1b.refunded === false && near(c1b.remaining, 1), JSON.stringify(c1b));

  // (b) settle sonrası iptal iade ETMEZ.
  L.reserve(root, 'c2', 0.3);
  L.settle(root, 'c2', 0.2);
  const c2 = L.cancel(root, 'c2');
  check('iptal: settle sonrası iade yok', c2.ok && c2.refunded === false && near(c2.remaining, 0.8), JSON.stringify(c2));

  // (c) rezervasyonu aşan gerçek ücret: kalan negatife düşer, iptal düzeltmez.
  L.reserve(root, 'c3', 0.2);
  const s3 = L.settle(root, 'c3', 1.2);
  const c3 = L.cancel(root, 'c3');
  check('aşım: gerçek ücret rezervasyonu aşınca kalan NEGATİF ve görünür',
    s3.ok && s3.remaining < 0 && s3.overReserved === true && near(s3.remaining, -0.4), JSON.stringify(s3));
  check('aşım: sonradan iptal iade etmez', c3.refunded === false && near(c3.remaining, -0.4), JSON.stringify(c3));

  // (d) belirsiz iptal rezervasyonu TUTAR; mutabakat (settle) kapatır.
  L.open({ rootRunId: root, capUsd: 1 }); // temiz bütçe dönemi
  L.reserve(root, 'c4', 0.4);
  const amb = L.cancel(root, 'c4', { ambiguous: true });
  const amb2 = L.cancel(root, 'c4');
  check('belirsiz iptal: rezervasyon TUTULUR (iade yok)', amb.ok && amb.refunded === false && near(amb.remaining, 0.6), JSON.stringify(amb));
  check('belirsiz iptal: ikinci iptal no-op (hâlâ rezerve)', amb2.refunded === false && near(amb2.remaining, 0.6), JSON.stringify(amb2));
  const rec = L.settle(root, 'c4', 0.25);
  check('belirsiz iptal: mutabakat gerçek ücreti yazar (0.4 bırakılır, 0.25 yazılır)',
    rec.ok && near(rec.remaining, 0.75), JSON.stringify(rec));

  // (e) ücretsiz iptal sonrası geç fatura: rezervasyon zaten bırakıldı, ücret yine yazılır.
  L.reserve(root, 'c5', 0.4);
  L.cancel(root, 'c5');
  const late = L.settle(root, 'c5', 0.3);
  check('geç fatura: ücretsiz iptal sonrası settle ücreti kaydeder (çift iade yok)',
    late.ok && near(late.remaining, 0.45), JSON.stringify(late));

  // (f) yeniden deneme kimlikleri AYRI: önceki iptal kaydı silinmez.
  const retryA = L.reserve(root, 'retry-1', 0.1);
  L.cancel(root, 'retry-1');
  const retryB = L.reserve(root, 'retry-2', 0.1);
  const ls = L.list(root);
  const ids = ls.map((e) => e.requestId);
  check('tekrar: deneme kimlikleri AYRI ve ikisi de defterde',
    retryA.ok && retryB.ok && new Set(ids).size === ids.length && ids.includes('retry-1') && ids.includes('retry-2'), JSON.stringify(ids));
  check('tekrar: önceki deneme iptal, yenisi açık', ls.find((e) => e.requestId === 'retry-1').state === 'cancelled_unbilled'
    && ls.find((e) => e.requestId === 'retry-2').state === 'open', JSON.stringify(ls));
}

// ═══ 3) 50 EŞZAMANLI İSTEK: kabul edilen üst sınırlar toplamı ≤ tavan ═════
{
  L._reset();
  const root = 'r-50';
  const CAP = 1;
  L.open({ rootRunId: root, capUsd: CAP });
  const maxima = Array.from({ length: 50 }, (_, i) => 0.01 + (i % 7) * 0.005);
  const admittedIds = [];
  let admittedSum = 0;
  let violations = 0;
  let refusalViolations = 0;
  await Promise.all(maxima.map((max, i) => new Promise((resolve) => {
    setTimeout(() => {
      const before = L.remaining(root);
      const r = L.reserve(root, 'i' + i, max);
      if (r.ok) {
        admittedIds.push({ id: 'i' + i, max });
        admittedSum += max;
        if (max > before + 1e-12) violations += 1;
        if (!near(r.before, before)) violations += 1;
      } else if (r.reason === 'insufficient' && max <= before + 1e-12) {
        // Reddedilmesi gerekmeyen istek reddedildi mi?
        refusalViolations += 1;
      }
      resolve();
    }, 0);
  })));
  const capNow = L.state(root).capUsd;
  check('50 istek: hiçbir kabul karar anındaki kalanı aşmadı',
    violations === 0 && admittedIds.length > 0, `ihlal=${violations} kabul=${admittedIds.length}`);
  check('50 istek: kabul edilen üst sınırların toplamı tavanı AŞMAZ',
    admittedSum <= CAP + 1e-12 && near(capNow, CAP), `kabul toplamı=${usd(admittedSum)} tavan=${usd(CAP)}`);
  check('50 istek: reddedilmesi gerekmeyen istek reddedilmedi', refusalViolations === 0, `gereksiz ret=${refusalViolations}`);
  // Kesinleşen tutar üst sınırın %60'ı: toplam gerçek de tavanı aşmamalı.
  for (const x of admittedIds) L.settle(root, x.id, x.max * 0.6);
  const after = L.state(root);
  const actual = admittedIds.reduce((a, x) => a + x.max * 0.6, 0);
  check('50 istek: kesinleşen toplam da tavanı aşmaz, kalan doğru',
    near(after.settledUsd, actual) && near(after.remainingUsd, CAP - actual) && actual <= CAP + 1e-12,
    `kesinleşen=${usd(after.settledUsd)} kalan=${usd(after.remainingUsd)}`);
  console.log(`50 eşzamanlı istek: kabul ${admittedIds.length}/50 · kabul edilen üst sınır toplamı ${usd(admittedSum)} ≤ tavan ${usd(CAP)} · aşım ${usd(admittedSum - CAP)}`);
}

// ═══ 4) BİLİNMEYEN / KISMİ FİYAT + TAVAN → ÇAĞRI BAŞLAMAZ ═════════════════
{
  L._reset();
  const mock = await startMock(() => ({ text: 'olmamalı' }));
  const r = await runAgent(mock, [M('m1', { price: null, ctx: 128000 })], { run_id: 'r-unpriced', budget_usd: 1 });
  const err = errPayload(r.events);
  await mock.close();
  check('bilinmeyen fiyat + tavan: HİÇBİR çağrı gitmedi', mock.lines.length === 0, `istek=${mock.lines.length}`);
  check('bilinmeyen fiyat + tavan: koşu budget ile durdu, neden görünür',
    r.summary.reason === 'budget' && err && err.budget_stop === true && err.budget_refusal === 'unpriced'
      && /fiyat[ıi] bilinmiyor/i.test(err.message), JSON.stringify({ reason: r.summary.reason, err }));
}
{
  L._reset();
  const mock = await startMock(() => ({ text: 'olmamalı' }));
  const r = await runAgent(mock, [M('m1', { price: { in: 10 }, ctx: 128000 })], { run_id: 'r-partial', budget_usd: 1 });
  const err = errPayload(r.events);
  await mock.close();
  check('kısmi fiyat + tavan: sıfır sayılmaz, çağrı başlamaz',
    mock.lines.length === 0 && r.summary.reason === 'budget' && err.budget_refusal === 'partial_price', JSON.stringify({ lines: mock.lines.length, err }));
}
{
  L._reset();
  const mock = await startMock(() => ({ text: 'olmamalı' }));
  const r = await runAgent(mock, [M('m1', { price: PRICE, ctx: null })], { run_id: 'r-noctx', budget_usd: 1 });
  const err = errPayload(r.events);
  await mock.close();
  check('kapsam penceresi yok + tavan: en yüksek bedel hesaplanamaz, çağrı başlamaz',
    mock.lines.length === 0 && r.summary.reason === 'budget' && err.budget_refusal === 'no_max', JSON.stringify({ lines: mock.lines.length, err }));
}

// ═══ 5) ÖN PLAN ÇOCUK: AYNI KÖK DEFTER, EŞZAMANLI TAVAN ════════════════════
{
  L._reset();
  const counts = new Map();
  let parentTurns = 0;
  const mock = await startMock(({ body, tools }) => {
    const text = JSON.stringify(body.messages || []);
    // Çocuk rotası: `subagents` aracı sunulmaz (derinlik tavanı).
    if (!(Array.isArray(tools) && tools.includes('subagents'))) {
      const t = (/GOREV-(\d)/.exec(text) || [])[1] || '?';
      counts.set(t, (counts.get(t) || 0) + 1);
      return { text: 'ÇOCUK-RAPOR-' + t, delayMs: 80 };
    }
    parentTurns += 1;
    if (parentTurns === 1) {
      return { toolCalls: [{ id: 'sb', name: 'subagents', args: { background: false, tasks: [1, 2, 3].map((i) => ({ task: 'GOREV-' + i + ' işi', title: 'T' + i })) } }] };
    }
    return { text: 'üst final' };
  });
  const budget = 2.05 * MAX_COST; // ana tur 1.0 + iki çocuk 1.0; üçüncü çocuk sığmaz
  const r = await runAgent(mock, [M('m1')], { run_id: 'r-root', allow_subagents: true, budget_usd: budget });
  await mock.close();
  const st = stateOf('r-root');
  const refusedChild = counts.size < 3;
  check('çocuk paylaşımı: üç çocuktan biri rezervasyon reddiyle HİÇ çağrı yapmadı',
    counts.size === 2 && [...counts.values()].every((v) => v === 1), JSON.stringify([...counts.entries()]));
  check('çocuk paylaşımı: ana + iki çocuk + üst final koştu (4 satır)',
    mock.lines.length === 4 && r.summary.reason === 'finished', `satır=${mock.lines.length} reason=${r.summary.reason}`);
  check('çocuk paylaşımı: kök defterde 4 AYRI rezervasyon (ana 2 + çocuk 2)',
    st && st.list.length === 4 && new Set(st.list.map((e) => e.requestId)).size === 4, JSON.stringify(st && st.list.map((e) => e.requestId)));
  check('çocuk paylaşımı: bütün çağrılar kesinleşti, açık rezervasyon yok',
    st && near(st.reservedUsd, 0) && st.list.every((e) => e.state === 'settled'), JSON.stringify(st && st.list.map((e) => e.state)));
  check('çocuk paylaşımı: kesinleşen toplam tavanı aşmaz', st && st.settledUsd <= budget + 1e-12 && near(st.settledUsd, 0.04),
    st && `kesinleşen=${usd(st.settledUsd)} tavan=${usd(budget)}`);
  const subResult = (r.events.filter(([ev]) => ev === 'tool_result').pop() || [null, null])[1];
  check('çocuk paylaşımı: reddedilen çocuk raporu gerekçeyi taşır, ikisi tamam',
    !!subResult && /Bütçe rezervasyonu reddedildi/.test(String(subResult.output || ''))
      && (String(subResult.output || '').match(/state="completed"/g) || []).length === 2
      && (String(subResult.output || '').match(/state="error"/g) || []).length === 1,
    String(subResult && subResult.output || '').slice(0, 300));
}

// ═══ 6) YENİDEN DENEME: YENİ KİMLİK, ÖNCEKİ KAYIT SİLİNMEZ ════════════════
{
  L._reset();
  const mock = await startMock(({ n }) => (n === 1 ? { status: 429, message: 'rate limit' } : { text: 'bitti' }));
  const r = await runAgent(mock, [M('m1')], { run_id: 'r-retry', budget_usd: 3 * MAX_COST });
  await mock.close();
  const st = stateOf('r-retry');
  const ids = st ? st.list.map((e) => e.requestId) : [];
  const canceled = st ? st.list.find((e) => e.state === 'cancelled_unbilled') : null;
  const settled = st ? st.list.find((e) => e.state === 'settled') : null;
  check('tekrar: iki HTTP denemesi, koşu bitti', mock.lines.length === 2 && r.summary.reason === 'finished', `${mock.lines.length}/${r.summary.reason}`);
  check('tekrar: deneme kimlikleri AYRI', st && ids.length === 2 && new Set(ids).size === 2 && near(st.reservedUsd, 0), JSON.stringify(ids));
  check('tekrar: 429 denemesi ÜCRETSİZ iptal, başarılı deneme kesinleşti',
    !!canceled && !!settled && near(st.settledUsd, 0.01), JSON.stringify(st && st.list.map((e) => ({ id: e.requestId, state: e.state }))));
}

// ═══ 7) KÜÇÜLTME/ÖZET ÇAĞRISI DA REZERVE EDİLİR ═══════════════════════════
{
  L._reset();
  const GOOD = ['## Objective', '- işi yap', '## Requirements', '- (none)', '## Decisions', '- (none)', '## Work State', '### Completed', '- (none)', '### Active', '- devam', '### Blocked', '- (none)', '## Next Move', '1. devam', '## Relevant Files', '- `a.txt`', '## Important Context', '- (none)'].join('\n');
  const isSummary = (body) => !Array.isArray(body.tools) && JSON.stringify(body.messages || []).includes('structured summary');
  const history = [];
  for (let i = 0; i < 40; i++) history.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `${i}. tur — ` + 'x'.repeat(3000) });
  const mock = await startMock(({ body }) => (isSummary(body) ? { text: GOOD } : { text: 'final' }));
  const r = await runAgent(mock, [M('m1', { ctx: 32000 })], { run_id: 'r-compact', budget_usd: 2 * MAX_COST, history });
  await mock.close();
  const st = stateOf('r-compact');
  const kinds = st ? st.list.map((e) => e.requestId) : [];
  check('küçültme: özet turu AYRI rezervasyon aldı (kind=final)', kinds.some((id) => /:final$/.test(id)), JSON.stringify(kinds));
  check('küçültme: özet + ana tur ikisi de kesinleşti', st && st.list.length >= 2 && st.list.every((e) => e.state === 'settled')
    && near(st.settledUsd, st.list.length * 0.01), JSON.stringify(st && { entries: st.list.length, settled: st.settledUsd }));
}

// ── 9. geç fatura + boş üst sınır (B11 negatif setinin bulduğu hatalar) ────
{
  L._reset();
  L.open({ rootRunId: 'r-late', capUsd: 1 });
  // Bilinmeyen kimlikle gelen geç fatura: tutar KAYBOLMAMALI. Eski kod
  // `state:settled` ile kayıt kurup `already_settled` dönüyor, ücreti
  // yazmıyordu; kayıt artık `open` kurulur ve aşağıdaki settle yolu yazar.
  const late = L.settle('r-late', 'gec-fatura', 0.4);
  check('geç fatura: bilinmeyen kimlik GERÇEK tutarı yazar',
    late.ok === true && late.unknown === true && near(late.remaining, 0.6), JSON.stringify(late));
  check('geç fatura: defter settled tutarı 0.4',
    near(L.state('r-late').settledUsd, 0.4), JSON.stringify(L.state('r-late')));
  // Number(null)===0 tuzağı: boş üst sınır sıfır maliyetli rezervasyon olamaz.
  const nullMax = L.reserve('r-late', 'y', null);
  check('boş üst sınır: null → bad_max (sıfır maliyet sayılmaz)',
    nullMax.ok === false && nullMax.reason === 'bad_max', JSON.stringify(nullMax));
  const undefMax = L.reserve('r-late', 'z', undefined);
  check('boş üst sınır: undefined → bad_max',
    undefMax.ok === false && undefMax.reason === 'bad_max', JSON.stringify(undefMax));
  L._reset();
}

// ── temizlik ───────────────────────────────────────────────────────────────
try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* yoksay */ }

// ── rapor ──────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.pass);
console.log(`\n— bütçe rezervasyonu kapısı — ${results.length - failed.length}/${results.length} geçti`);
for (const r of results) if (!r.pass) console.log('  FAIL ' + r.name + (r.extra ? ' — ' + r.extra : ''));
if (failed.length) { console.log(`\nFAIL ${failed.length} iddia düştü`); process.exitCode = 1; }
else console.log('\nPASS — rezervasyon atomik, iade tek, ortak tavan korunuyor');
setTimeout(() => process.exit(process.exitCode || 0), 250).unref();
