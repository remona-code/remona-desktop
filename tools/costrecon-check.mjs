#!/usr/bin/env node
// C05 — MALİYET MUTABAKATI KAPISI (offline).
//
// Plan kabul maddesi (REMONA-PLAN.md §11 C05):
//   "Fiyat sürümü, önbellek ve tekrar görünür. Eksik fiyat ücretsiz sayılmaz.
//    Simüle edilmiş tam kayıtta fark en çok %1 olur."
//
// Bu kapı SENTETİK bir fatura kurar: sahte uç (127.0.0.1) her HTTP isteğini
// bir fatura satırı olarak kaydeder; kullanım belirleyicidir. reMona'nın
// defteri, koşunun `done.cost.calls` dizisidir (C05: her çağrı kendi kaydı).
// Yollar: ana turlar, ön plan çocuk (farklı model), arka plan çocukları,
// tekrar (429 + zaman aşımı), küçültme (taşma + özet), görsel (birim fiyat),
// sohbet başlığı (dış kayıt sözleşmesi), fiyatsız model ve kısmi fiyat.
//
// İddialar:
//   1. Her fiyatlı yolda defter USD'si faturaya ≤ %1 farkla eşit; çağrı
//      sayıları eşit (başarısız denemeler de KAYITLI).
//   2. Grand total (fiyatlı yollar) ≤ %1; fiyatsız çağrılar USD'ye KATILMAZ,
//      SAYILIR ve "$0" diye raporlanmaz (kayıt `unpriced`, USD null).
//   3. Önbellek isabeti `cached` fiyatından; tasarruf görünür ve doğru.
//   4. Her fiyatlı çağrıda `price_version` var ve fiyat tablosundan bağımsız
//      hesapla eşleşiyor (FNV-1a; tablo değişirse sürüm değişir).
//   5. Her çağrıda kimlik: istemci `requestId` (+ sağlayıcı gövde/başlık
//      kimliği model çağrılarında). Tekrar denemeleri AYRI kayıtlardır.
//
// Kullanım: node tools/costrecon-check.mjs
// Not: ağ YALNIZ loopback sahte uca; canlı sağlayıcı, Electron, npm yok.
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── denetim izolasyonu ─────────────────────────────────────────────────────
const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-costrecon-iso-'));
process.env.REMONA_SEED_DIR = isoDir;
process.env.REMONA_MCP_HOME = '';
process.env.REMONA_AGENT_MAX_STEPS = '8';
delete process.env.REMONA_RUN_BUDGET_USD;

const A = require(path.join(appDir, 'providers', 'agent.js'));
const RUNEV = require(path.join(appDir, 'providers', 'run-events.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const near = (a, b, eps = 1e-12) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const usd = (v) => (v == null ? null : Number(Number(v).toFixed(9)));
const fmt = (v) => (v == null ? '—' : '$' + Number(v).toFixed(9));

// ── fatura tarafı: uygulamadan BAĞIMSIZ aritmetik ──────────────────────────
function tokensOf(u) {
  if (!u || typeof u !== 'object') return null;
  const det = (u.prompt_tokens_details || u.input_tokens_details || {});
  const responses = !!(u.input_tokens_details && u.input_tokens_details.cached_tokens != null);
  const cached = Number(u.cache_read_input_tokens) || Number(det.cached_tokens) || 0;
  const write = Number(u.cache_creation_input_tokens) || 0;
  const pin = Number(u.prompt_tokens) || Number(u.input_tokens) || 0;
  const out = Number(u.completion_tokens) || Number(u.output_tokens) || 0;
  if (!pin && !out && !cached && !write) return null;
  const messages = u.input_tokens != null && !responses;
  return { in: messages ? pin : Math.max(0, pin - cached), cached, write, out };
}
const amountOf = (t, p) => (t && p ? (t.in * p.in + t.cached * p.cached + t.write * p.write + t.out * p.out) / 1e6 : null);
const fp = (t) => (t ? [t.in, t.cached, t.write, t.out].join('|') : '');

// Fiyat tabloları ($/1M). `mock-noprice`: sağlayıcının GERÇEK fiyatı; uygulama
// BİLMİYOR (kayıt `unpriced` olmalı, USD 0 değil).
const PRICE = { in: 1, cached: 0.1, write: 0, out: 2 };
const CHEAP = { in: 0.2, cached: 0.02, write: 0, out: 0.4 };
const TRUE_PRICE = { in: 3, cached: 0.3, write: 0, out: 6 };
const UNIT = { 'mock-image': 0.04 };
const INVOICE_PRICES = { 'mock-model': PRICE, 'mock-cheap': CHEAP, 'mock-noprice': TRUE_PRICE, 'mock-partial': PRICE };
const usageOf = (n) => ({ prompt_tokens: 2000 + 37 * n, completion_tokens: 300 + 11 * n, prompt_tokens_details: { cached_tokens: 100 + n } });

// Bağımsız fiyat sürümü: agent.js `priceVersionOf` ile AYNI kural (FNV-1a).
function expectedVersion(price) {
  if (!price) return null;
  const parts = [];
  for (const k of ['in', 'cached', 'write', 'out']) {
    if (price[k] == null) continue;
    parts.push(k + '=' + String(Number(price[k])));
  }
  if (typeof price.unit === 'string' && price.unit.trim()) parts.push('unit=' + price.unit.trim());
  if (typeof price.value === 'string' && price.value.trim()) parts.push('value=' + price.value.trim());
  if (!parts.length) return null;
  const text = 'remona-price-v1;' + parts.join(';');
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return 'pv1-' + ('00000000' + h.toString(16)).slice(-8);
}

// ── sahte fatura ucu ───────────────────────────────────────────────────────
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
async function startInvoice(plan, { prices = INVOICE_PRICES } = {}) {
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
      const url = String(req.url || '');
      const kind = /images\/generations/.test(url) ? 'image' : (body && body.stream === false ? 'json' : 'chat');
      const b = (k) => (body && body[k] != null && typeof body[k] !== 'object' ? String(body[k]) : null);
      const h = (k) => (req.headers && req.headers[k] != null ? String(req.headers[k]) : null);
      const price = prices[body ? body.model : ''] || null;
      const line = {
        id, kind, model: body ? body.model : null,
        sentId: h('x-request-id') || h('x-client-request-id') || b('request_id') || b('requestId'),
        respId: 'chatcmpl-' + id, status: 200, usage: null, amountUsd: 0, unit: false, uncertain: false,
      };
      lines.push(line);
      const tools = body && Array.isArray(body.tools) ? body.tools.map((t) => (t.function ? t.function.name : t.name)) : null;
      const text = JSON.stringify((body && body.messages) || []);
      const p = plan({ n, id, url, body, tools, text }) || {};
      if (p.hang) { line.status = 'hang'; line.uncertain = true; return; }
      if (p.status) {
        line.status = p.status;
        res.writeHead(p.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: p.message || 'hata' } }));
        return;
      }
      if (p.image) {
        line.unit = true;
        line.amountUsd = UNIT[line.model] || 0;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ created: 1, data: [{ b64_json: PNG.toString('base64') }] }));
        return;
      }
      const usage = p.usage || usageOf(n);
      line.usage = usage;
      line.amountUsd = price ? (amountOf(tokensOf(usage), price) || 0) : 0;
      const head = { 'Content-Type': 'text/event-stream', 'x-request-id': 'req-' + id };
      if (p.json) {
        res.writeHead(200, { ...head, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: line.respId, object: 'chat.completion', model: line.model || '', choices: [{ index: 0, message: { role: 'assistant', content: p.text || '' }, finish_reason: 'stop' }], usage }));
        return;
      }
      res.writeHead(200, head);
      const tcs = (p.toolCalls || []).map((tc, i) => ({ index: i, id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) } }));
      if ((p.text || '').length || tcs.length) res.write(sse({ id: line.respId, choices: [{ index: 0, delta: { ...(p.text ? { content: p.text } : {}), ...(tcs.length ? { tool_calls: tcs } : {}) }, finish_reason: null }] }));
      res.write(sse({ id: line.respId, choices: [{ index: 0, delta: {}, finish_reason: tcs.length ? 'tool_calls' : 'stop' }] }));
      res.write(sse({ id: line.respId, choices: [], usage }));
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    lines,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
}

// ── koşu yardımcıları ──────────────────────────────────────────────────────
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-costrecon-ws-'));
fs.writeFileSync(path.join(ws, 'a.txt'), 'A-içerik\n', 'utf8');
const M = (id, price, extra = {}) => ({ id, ctx: 128000, ...(price ? { price } : {}), ...extra });
const MODELS = [M('mock-model', PRICE), M('mock-cheap', CHEAP)];
const readA = (id) => ({ toolCalls: [{ id, name: 'read_file', args: { path: 'a.txt' } }] });
const GOOD_SUMMARY = ['## Objective', '- işi yap', '## Requirements', '- (none)', '## Decisions', '- (none)', '## Work State', '### Completed', '- (none)', '### Active', '- devam', '### Blocked', '- (none)', '## Next Move', '1. devam', '## Relevant Files', '- `a.txt`', '## Important Context', '- (none)'].join('\n');
const isSummary = (body) => !Array.isArray(body.tools) && JSON.stringify(body.messages || []).includes('structured summary');
const longHistory = (turns, size = 3000) => {
  const out = [];
  for (let i = 0; i < turns; i++) out.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `${i}. tur — ` + 'x'.repeat(size) });
  return out;
};
const providerFor = (base, models, extra = {}) => ({ id: 'mock', name: 'Sahte uç', kind: 'openai', baseUrl: base, apiKey: 'sk-test', models, ...extra });

async function runOnce({ plan, models = MODELS, request = {}, prices = INVOICE_PRICES, providerExtra = {}, run = {}, signal = null, task = 'işi yap' }) {
  const inv = await startInvoice(plan, { prices });
  const events = [];
  let summary = null;
  let threw = null;
  try {
    summary = await A.runLocalAgent({
      provider: providerFor(inv.base, models, providerExtra),
      request: { model: models[0].id, task, workspace: ws, mode: 'full', ...request },
      signal, emit: (ev, payload) => { try { events.push([ev, JSON.parse(JSON.stringify(payload))]); } catch { events.push([ev, payload]); } }, log: () => {},
      ...(typeof run === 'function' ? run(inv.base) : run),
    });
  } catch (e) { threw = e; }
  await inv.close();
  const done = events.filter(([ev]) => ev === 'done').map(([, p]) => p).pop() || {};
  return { inv, events, summary, threw, done, cost: done.cost || null };
}

// callsOf — defter: koşunun çağrı kayıtları (refused = çağrı hiç başlamadı;
// fatura satırı YOK, sayılmaz).
const callsOf = (r) => (r.cost && Array.isArray(r.cost.calls) ? r.cost.calls : []).filter((c) => c.status !== 'refused');
const settledOf = (r) => callsOf(r).filter((c) => c.status === 'settled');
const ledgerUsdOf = (r) => settledOf(r).reduce((a, c) => a + (c.priced === true && Number.isFinite(c.usd) ? c.usd : 0), 0);
const invoiceUsdOf = (inv) => inv.lines.reduce((a, l) => a + (Number(l.amountUsd) || 0), 0);
const billedLines = (inv) => inv.lines.filter((l) => l.usage || l.unit);

// pathRecon — tek yolun fotografi; dönen satır rapora girer.
function pathRecon(name, runs, invoice) {
  const calls = runs.flatMap((r) => callsOf(r));
  const settled = calls.filter((c) => c.status === 'settled');
  const invoiceUsd = invoice.reduce((a, inv) => a + invoiceUsdOf(inv), 0);
  const ledgerUsd = settled.reduce((a, c) => a + (c.priced === true && Number.isFinite(c.usd) ? c.usd : 0), 0);
  const unpricedCalls = settled.filter((c) => c.priced !== true).length;
  const pricedCalls = settled.filter((c) => c.priced === true);
  const lines = invoice.flatMap((inv) => inv.lines);
  const callCount = runs.flatMap((r) => r.cost && r.cost.calls ? r.cost.calls : []).filter((c) => c.status !== 'refused').length;
  const diffPct = invoiceUsd > 0 ? Math.abs(invoiceUsd - ledgerUsd) / invoiceUsd * 100 : 0;
  const cacheSaved = settled.reduce((a, c) => a + (c.cache && Number.isFinite(c.cache.saved_usd) ? c.cache.saved_usd : 0), 0);
  const cacheUsdWrong = settled.filter((c) => c.cache && c.tokens && c.tokens.cached > 0 && c.priced === true)
    .filter((c) => {
      const price = c.model === 'mock-cheap' ? CHEAP : (c.model === 'mock-noprice' ? TRUE_PRICE : PRICE);
      return !near(c.cache.cached_usd, (c.tokens.cached * price.cached) / 1e6);
    }).length;
  return { name, calls, settled, pricedCalls, unpricedCalls, lines, invoiceUsd, ledgerUsd, diffPct, cacheSaved, cacheUsdWrong, callCount, lineCount: lines.length };
}
function assertPath(p, { expectCalls = null, allowUnpriced = false } = {}) {
  check(`${p.name}: çağrı sayıları eşit (${p.callCount}/${p.lineCount})`, p.callCount === p.lineCount && (expectCalls == null || p.lineCount === expectCalls),
    `defter=${p.callCount} fatura=${p.lineCount}`);
  if (!allowUnpriced) {
    check(`${p.name}: fark ≤ %1 (fatura ${fmt(p.invoiceUsd)} · defter ${fmt(p.ledgerUsd)})`, p.diffPct <= 1, `fark=${p.diffPct.toFixed(6)}%`);
  }
  check(`${p.name}: önbellek isabeti "cached" fiyatından`, p.cacheUsdWrong === 0, `yanlış=${p.cacheUsdWrong}`);
  // Her fiyatlı çağrıda fiyat sürümü var ve tablodan bağımsız hesapla eşit.
  const badVersion = p.pricedCalls.filter((c) => {
    const table = c.unit ? { unit: c.unit.unit, value: c.unit.value } : (c.model === 'mock-cheap' ? CHEAP : (c.model === 'mock-noprice' ? TRUE_PRICE : PRICE));
    return !c.price_version || c.price_version !== expectedVersion(table);
  }).length;
  check(`${p.name}: her fiyatlı çağrıda price_version doğru`, p.pricedCalls.length > 0 && badVersion === 0, `kötü=${badVersion}/${p.pricedCalls.length}`);
  // Kimlik: requestId her çağrıda; model çağrılarında sağlayıcı kimliği de var.
  const noReq = p.calls.filter((c) => !c.requestId).length;
  const noProvider = p.calls.filter((c) => !c.unit && c.status === 'settled' && !c.provider_request_id).length;
  check(`${p.name}: her çağrıda requestId + sağlayıcı kimliği`, noReq === 0 && noProvider === 0, `kimliksiz=${noReq} sağlayıcısız=${noProvider}`);
}

const rows = [];
const addRow = (p, note = '') => { p.note = note; rows.push(p); return p; };

// ═══ 1) ANA TURLAR ══════════════════════════════════════════════════════════
{
  const r = await runOnce({ request: { run_id: 'r-main', chat_id: 'c-main' }, plan: ({ n }) => (n <= 2 ? readA('c' + n) : { text: 'bitti' }) });
  check('ana turlar: üç çağrı koştu, koşu bitti', r.inv.lines.length === 3 && r.summary && r.summary.reason === 'finished', `${r.inv.lines.length}/${r.summary && r.summary.reason}`);
  const p = addRow(pathRecon('ana turlar', [r], [r.inv]), '3 tur');
  assertPath(p, { expectCalls: 3 });
}

// ═══ 2) ÖN PLAN ÇOCUK (farklı model) ════════════════════════════════════════
{
  const r = await runOnce({
    request: { allow_subagents: true, chat_id: 'c1', run_id: 'r-fg' },
    plan: ({ n, tools, body }) => {
      if (!(Array.isArray(tools) && tools.includes('subagents'))) return { text: 'ÇOCUK RAPORU' };
      const text = JSON.stringify(body.messages || []);
      if (n === 1 && !text.includes('ÇOCUK RAPORU')) return { toolCalls: [{ id: 'sb', name: 'subagents', args: { background: false, tasks: [{ task: 'a.txt oku', model: 'mock-cheap' }] } }] };
      return { text: 'üst final' };
    },
  });
  const child = (r.cost && r.cost.calls || []).find((c) => c.model === 'mock-cheap');
  check('ön plan çocuk: çocuk çağrısı ucuz modelde ve KENDİ fiyatıyla', !!child && child.priced === true && near(child.usd, 0.00052524), JSON.stringify(child));
  const p = addRow(pathRecon('ön plan çocuk', [r], [r.inv]), 'çocuk modeli mock-cheap');
  assertPath(p, { expectCalls: 3 });
}

// ═══ 3) ARKA PLAN ÇOCUKLARI (ayrı koşular, kök paylaşımı) ═══════════════════
{
  const inv = await startInvoice(({ body, tools }) => {
    const text = JSON.stringify(body.messages || []);
    if (text.includes('ARKA-COCUK-')) return { text: 'C-SONUC' };
    if (Array.isArray(tools) && tools.includes('subagents')) {
      return { toolCalls: [{ id: 'sb', name: 'subagents', args: { tasks: [1, 2].map((i) => ({ task: 'ARKA-COCUK-' + i, title: 'C' + i })) } }] };
    }
    return { text: 'sentez' };
  });
  const run = async (request) => {
    const events = [];
    const summary = await A.runLocalAgent({
      provider: providerFor(inv.base, [MODELS[0]]),
      request: { model: 'mock-model', workspace: ws, mode: 'full', ...request },
      signal: null, emit: (ev, payload) => { try { events.push([ev, JSON.parse(JSON.stringify(payload))]); } catch { events.push([ev, payload]); } }, log: () => {},
    });
    const done = events.filter(([ev]) => ev === 'done').map(([, p]) => p).pop() || {};
    return { summary, done, cost: done.cost || null };
  };
  const parent = await run({ task: 'paralel yap', allow_subagents: true, chat_id: 'c1', run_id: 'r-bg' });
  // Görev listesi `subagents` olayındadır; emülasyonda iki çocuk sabit koşulur
  // (üst koşu `subagents` nedenini ürettiyse rota doğrudur).
  check('arka plan: üst koşu devirde bitti', parent && parent.summary && parent.summary.reason === 'subagents', parent && parent.summary && parent.summary.reason);
  const kids = await Promise.all([1, 2].map((i) => run({
    task: 'ARKA-COCUK-' + i, chat_id: `c1#sub${i}`, run_id: `r-bg:sub${i}`, agent_kind: 'subagent', agent_parent: 'c1', root_run_id: 'r-bg',
  })));
  const syn = await run({ task: 'rapor', chat_id: 'c1', run_id: 'r-syn', root_run_id: 'r-bg' });
  await inv.close();
  const p = addRow(pathRecon('arka plan çocuk', [parent, ...kids, syn], [inv]), 'üst + 2 çocuk + sentez');
  assertPath(p, { expectCalls: 4 });
}

// ═══ 4) TEKRAR (429 + zaman aşımı) ═════════════════════════════════════════
{
  const r429 = await runOnce({ request: { run_id: 'r-429' }, plan: ({ n }) => (n === 1 ? { status: 429, message: 'rate limit' } : { text: 'bitti' }) });
  const p1 = addRow(pathRecon('tekrar 429', [r429], [r429.inv]), 'bir başarısız + bir başarılı deneme');
  assertPath(p1, { expectCalls: 2 });
  check('tekrar 429: başarısız deneme AYRI kayıt (USD null, cancelled_unbilled)',
    p1.calls[0] && p1.calls[0].status === 'cancelled_unbilled' && p1.calls[0].usd === null && p1.calls[0].requestId !== p1.calls[1].requestId,
    JSON.stringify(p1.calls.map((c) => ({ id: c.requestId, status: c.status, usd: c.usd }))));

  const rTo = await runOnce({ request: { run_id: 'r-to' }, providerExtra: { headerTimeoutMs: 1000 }, plan: ({ n }) => (n === 1 ? { hang: true } : { text: 'bitti' }) });
  const p2 = addRow(pathRecon('tekrar zaman aşımı', [rTo], [rTo.inv]), 'belirsiz deneme pending');
  assertPath(p2, { expectCalls: 2 });
  const pending = p2.calls.find((c) => c.status === 'pending');
  check('tekrar zaman aşımı: belirsiz deneme pending + spend_pending olayı',
    !!pending && pending.usd === null && rTo.events.some(([ev]) => ev === 'spend_pending'), JSON.stringify(pending));
}

// ═══ 5) KÜÇÜLTME (taşma → özet → final) ════════════════════════════════════
{
  const r = await runOnce({
    request: { run_id: 'r-compact', history: longHistory(30) },
    plan: ({ n, body }) => (n === 1 ? { status: 400, message: 'maximum context length exceeded' } : isSummary(body) ? { text: GOOD_SUMMARY } : { text: 'final' }),
  });
  check('küçültme: taşma + özet + final üç satır', r.inv.lines.length === 3 && r.summary && r.summary.reason === 'finished', String(r.inv.lines.length));
  const p = addRow(pathRecon('küçültme', [r], [r.inv]), 'özet çağrısı da fiyatlı');
  assertPath(p, { expectCalls: 3 });
}

// ═══ 6) GÖRSEL (birim fiyat) ═══════════════════════════════════════════════
{
  const saved = path.join(ws, 'c05.png');
  const r = await runOnce({
    task: 'görsel üret',
    plan: ({ url, n }) => (/images\/generations/.test(url) ? { image: true } : n === 1 ? { toolCalls: [{ id: 'g1', name: 'generate_image', args: { prompt: 'kırmızı kare', save_path: 'c05.png' } }] } : { text: 'final' }),
    run: (base) => ({ imageGenEnabled: true, imageGenConfig: { enabled: true, provider: 'custom', baseUrl: base + '/v1', apiKey: 'x', model: 'mock-image', unitPriceUsd: 0.04 } }),
  });
  const imageCall = (r.cost && r.cost.calls || []).find((c) => c.kind === 'image');
  check('görsel: birim çağrı kaydı priced=true, unit usd=0.04, eksik token boyutları görünür',
    !!imageCall && imageCall.priced === true && near(imageCall.usd, 0.04) && imageCall.unit && imageCall.unit.unit === 'istek' && imageCall.missing.length === 4,
    JSON.stringify(imageCall));
  const p = addRow(pathRecon('görsel', [r], [r.inv]), 'birim fiyat $0.04');
  assertPath(p, { expectCalls: 3 });
  void saved;
}

// ═══ 7) SOHBET BAŞLIĞI (dış kayıt sözleşmesi) ══════════════════════════════
{
  // Renderer başlık çağrısı app.js'te (CLI değil); kayıt sözleşmesi burada
  // `externalCallRecord` ile ÜRETİM fonksiyonundan alınır. Gerçek HTTP isteği
  // atılır, yanıtın `usage`/`id`'si kayda girer.
  const inv = await startInvoice(() => ({ json: true, text: 'Fatura uzlaşması' }));
  const res = await fetch(inv.base + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-request-id': 'title-1' },
    body: JSON.stringify({ model: 'mock-model', stream: false, messages: [{ role: 'user', content: 'başlık üret' }] }),
  });
  const j = await res.json();
  await inv.close();
  const rec = A.externalCallRecord({
    model: 'mock-model', usage: j.usage, price: PRICE, requestId: 'title-1', kind: 'title',
    providerRequestId: j.id, status: 'settled',
  });
  const invoiceUsd = invoiceUsdOf(inv);
  const p = addRow({
    name: 'sohbet başlığı', calls: [rec], settled: [rec], pricedCalls: [rec], unpricedCalls: 0,
    lines: inv.lines, invoiceUsd, ledgerUsd: rec.usd, diffPct: invoiceUsd ? Math.abs(invoiceUsd - rec.usd) / invoiceUsd * 100 : 0,
    cacheSaved: rec.cache && rec.cache.saved_usd ? rec.cache.saved_usd : 0, cacheUsdWrong: 0, callCount: 1, lineCount: inv.lines.length,
  }, 'dış kayıt (renderer bağlanmalı)');
  assertPath(p, { expectCalls: 1 });
}

// ═══ 8) FİYATSIZ MODEL (asla "$0" değil) ═══════════════════════════════════
{
  const r = await runOnce({
    models: [M('mock-noprice')], request: { run_id: 'r-noprice' },
    plan: ({ n }) => (n <= 1 ? readA('c1') : { text: 'bitti' }),
  });
  const p = addRow(pathRecon('fiyatsız model', [r], [r.inv]), 'USD dışı, token sayılır');
  check('fiyatsız model: iki çağrı faturada ve defterde', p.lineCount === 2 && p.callCount === 2, `${p.callCount}/${p.lineCount}`);
  check('fiyatsız model: kayıtlar unpriced, USD null (0 DEĞİL), token sayılır', p.settled.length === 2
    && p.settled.every((c) => c.priced === false && c.priced_reason === 'unpriced' && c.usd === null && c.tokens && c.tokens.total > 0));
  check('fiyatsız model: done.cost priced=false + reason=unpriced + unpriced_calls=2', r.cost
    && r.cost.priced === false && r.cost.priced_reason === 'unpriced' && r.cost.unpriced_calls === 2 && r.cost.usd === 0);
  // Token parmak izleri faturayla aynı: "sayıldı" kanıtı.
  const invoiceFp = fp(tokensOf(r.inv.lines[0].usage));
  check('fiyatsız model: token sayımı fatura ile aynı', fp({ ...p.settled[0].tokens }) === invoiceFp, `${fp({ ...p.settled[0].tokens })} vs ${invoiceFp}`);
  check('fiyatsız model: defter USD toplamına KATILMADI', p.ledgerUsd === 0 && p.unpricedCalls === 2);
  p.note = `unpriced: ${p.unpricedCalls} çağrı · fatura karşılığı ${fmt(p.invoiceUsd)}`;
  p.exposureUsd = p.invoiceUsd;
}

// ═══ 9) KISMİ FİYAT (eksik boyutlar görünür) ═══════════════════════════════
{
  const r = await runOnce({
    models: [M('mock-partial', { in: 1 })], request: { run_id: 'r-partial' },
    plan: () => ({ text: 'bitti' }),
  });
  const rec = (r.cost && r.cost.calls || [])[0];
  check('kısmi fiyat: kayıt priced=false, reason=partial_price, eksik cached|write|out',
    !!rec && rec.priced === false && rec.priced_reason === 'partial_price' && rec.missing.join('|') === 'cached|write|out' && rec.usd === null,
    JSON.stringify(rec));
  check('kısmi fiyat: fiyat sürümü yine de kayıtlı (tablo kimliği)', !!rec && !!rec.price_version);
  const p = addRow(pathRecon('kısmi fiyat', [r], [r.inv]), 'eksik boyutlar görünür; USD dışı');
  check('kısmi fiyat: çağrı sayıları eşit', p.callCount === p.lineCount && p.lineCount === 1, `${p.callCount}/${p.lineCount}`);
  p.exposureUsd = p.invoiceUsd;
}

// ═══ 10) ÖZET: yol tablosu + grand total ═══════════════════════════════════
const pricedRows = rows.filter((p) => p.name !== 'fiyatsız model' && p.name !== 'kısmi fiyat');
const allInvoiceUsd = pricedRows.reduce((a, p) => a + p.invoiceUsd, 0);
const allLedgerUsd = pricedRows.reduce((a, p) => a + p.ledgerUsd, 0);
const grandDiffPct = allInvoiceUsd > 0 ? Math.abs(allInvoiceUsd - allLedgerUsd) / allInvoiceUsd * 100 : 0;
const allCalls = pricedRows.reduce((a, p) => a + p.callCount, 0);
const allLines = pricedRows.reduce((a, p) => a + p.lineCount, 0);
check('grand total: fiyatlı yollarda fark ≤ %1', grandDiffPct <= 1, `fark=${grandDiffPct.toFixed(6)}%`);
check('grand total: çağrı sayıları eşit', allCalls === allLines, `defter=${allCalls} fatura=${allLines}`);
check('grand total: her yol ≤ %1', pricedRows.every((p) => p.diffPct <= 1), pricedRows.map((p) => `${p.name}:${p.diffPct.toFixed(4)}%`).join(' '));
const savedTotal = rows.reduce((a, p) => a + p.cacheSaved, 0);
check('önbellek tasarrufu görünür ve pozitif', savedTotal > 0, `tasarruf=${fmt(savedTotal)}`);
const unpricedRows = rows.filter((p) => p.exposureUsd != null);
check('fiyatsız/kısmi satırlar USD grand totaline katılmadı',
  unpricedRows.length === 2 && unpricedRows.every((p) => p.ledgerUsd === 0 && p.unpricedCalls > 0)
    && !pricedRows.includes(unpricedRows[0]) && !pricedRows.includes(unpricedRows[1]),
  JSON.stringify(unpricedRows.map((p) => ({ name: p.name, ledger: p.ledgerUsd, unpriced: p.unpricedCalls, priced: pricedRows.includes(p) }))));
// Fiyat sürümü her fiyatlı çağrıda: toplam sayı rapora dökülür.
const versioned = pricedRows.reduce((a, p) => a + p.pricedCalls.filter((c) => c.price_version).length, 0);
const pricedTotal = pricedRows.reduce((a, p) => a + p.pricedCalls.length, 0);
check('price_version kapsaması: her fiyatlı çağrı', versioned === pricedTotal && pricedTotal > 0, `${versioned}/${pricedTotal}`);

// ── eşik kanıtı: %1 sınırı iki yönde de çalışıyor mu? ─────────────────────
const diffOf = (invoice, ledger) => (invoice > 0 ? Math.abs(invoice - ledger) / invoice * 100 : 0);
check('eşik: %0,5 fark kabul · %1,5 fark RET (≤ %1 gerçekten uygulanıyor)',
  diffOf(10, 9.95) <= 1 && diffOf(10, 9.85) > 1, `${diffOf(10, 9.95).toFixed(3)}% / ${diffOf(10, 9.85).toFixed(3)}%`);
// Fiyat sürümü duyarlılığı: aynı tablo aynı sürüm, değişen oran farklı sürüm.
check('fiyat sürümü: tablo sabitken sabit, oran değişince değişir',
  expectedVersion(PRICE) === expectedVersion({ in: 1, cached: 0.1, write: 0, out: 2 })
    && expectedVersion(PRICE) !== expectedVersion({ ...PRICE, in: 1.01 }));

// ── rapor ─────────────────────────────────────────────────────────────────
console.log('\n— maliyet mutabakatı: yol tablosu —');
console.log('yol                     fatura        defter       fark      çağrı(fatura/defter)  not');
for (const p of rows) {
  const unpricedRow = p.exposureUsd != null;
  const diff = unpricedRow ? 'unpriced' : p.diffPct.toFixed(4) + '%';
  // Fiyatsız/kısmi satırda USD KOLONU "$0" YAZMAZ: "unpriced" + token sayısı.
  const ledgerText = unpricedRow ? `unpriced (${p.unpricedCalls} çağrı)` : fmt(p.ledgerUsd);
  console.log(`${p.name.padEnd(22)} ${fmt(p.invoiceUsd).padEnd(13)} ${ledgerText.padEnd(22)} ${diff.padEnd(9)} ${String(p.lineCount).padStart(6)} / ${String(p.callCount).padEnd(6)} ${p.note}`);
}
console.log(`\nGRAND TOTAL (fiyatlı)  ${fmt(allInvoiceUsd).padEnd(13)} ${fmt(allLedgerUsd).padEnd(13)} ${grandDiffPct.toFixed(6)}%  ${allLines} / ${allCalls}`);
console.log(`önbellek tasarrufu: ${fmt(savedTotal)} · fiyatsız/kısmi USD'ye katılmadı`);

// ── temizlik ───────────────────────────────────────────────────────────────
for (let i = 0; i < 5; i++) { try { fs.rmSync(ws, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); break; } catch { await new Promise((r) => setTimeout(r, 300)); } }
for (let i = 0; i < 4; i++) { try { fs.rmSync(isoDir, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }

const failed = results.filter((r) => !r.pass);
console.log(`\n— maliyet mutabakatı kapısı — ${results.length - failed.length}/${results.length} geçti`);
for (const r of failed) console.log('  FAIL ' + r.name + (r.extra ? ' — ' + r.extra : ''));
if (failed.length) { console.log(`\nFAIL ${failed.length} iddia düştü`); process.exitCode = 1; }
else console.log('\nPASS — fiyat sürümü, önbellek ve tekrar görünür; fiyatsız "$0" değil; fark ≤ %1');
setTimeout(() => process.exit(process.exitCode || 0), 250).unref();
