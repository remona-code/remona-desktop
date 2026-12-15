#!/usr/bin/env node
// Harcama yolları eşleme kapısı (A05) — Electron'suz; ağ yalnız loopback'e
// (sahte fatura ucu). Canlı sağlayıcı ya da ücretli uç çağrılmaz.
//
// Soru: modele giden HER çağrı (ana döngü, ön plan alt ajan, arka plan, tekrar,
// özetleme/küçültme, adım tavanı, başlık, guardian, görsel, görüntü köprüsü,
// sohbet döngüsü) reMona'nın defterine BİR KEZ ve AYNI tutarla düşüyor mu?
//
// Yöntem — sentetik fatura:
//   • Sahte uç her isteği bir FATURA SATIRI olarak kaydeder (F001, F002 …).
//     Kullanım belirleyicidir ve her satırda TEKİLDİR (parmak izi: giriş,
//     önbellek, yazma, çıkış token'ları); fatura satırı ile defter kaydı bu
//     parmak iziyle bire bir eşlenir. Her yanıt tekil bir çağrı kimliği taşır
//     (gövde `id` + `x-request-id`) — reMona bunu defterine taşıyor mu?
//   • DEFTER: koşunun `cost` olayları birikimlidir; ardışık iki olayın farkı =
//     tek çağrının kaydı. `usage` akışı, `done.cost` ve kalıcı koşu defteri
//     (providers/run-events.js) ayrı sayılır. Olaylar ağ geçidinde olduğu gibi
//     YAYIN ANINDA serileştirilir (`cost.tokens` canlı referanstır).
//   • Uzlaşma: (a) her faturalı satır defterde TEK KEZ ve AYNI tutarla, (b)
//     defterde faturası olmayan kayıt yok, (c) toplamlar sente kadar eşit,
//     (d) paralel deney: tek üst bütçe altında eşzamanlı çocuklarda aşım,
//     (e) bilinmeyen fiyat nasıl muhasebeleşiyor.
//
// Bugünkü durum dürüstçe ikiye ayrılır:
//   • UZLAŞAN yollar — sert iddia; bozulursa kapı DÜŞER.
//   • BİLİNEN BOŞLUKLAR — `KNOWN_GAPS`: adıyla listelenir, ölçülen değeri
//     SABİTLENİR (tools/wiring-check.mjs MANUAL listesi felsefesi). Bugün
//     geçer; boşluk iki yönde değişirse (düzelir ya da kötüleşir) kapı düşer:
//     sabit ve docs/HARCAMA-YOLLARI.md birlikte güncellenmek zorundadır.
//     Boşluk gizlenmez — adıyla raporlanır. Üretim kodu bu kapıyla DEĞİŞMEZ.
//
// Arka plan senaryosu bir EMÜLASYONDUR: arka plan alt ajanı masaüstünde ayrı
// bir koşudur (renderer/subagents.js → renderer/app.js runAgent); kapı her
// alt ajanı renderer'ın gönderdiği gövdeyle (aynı genel bütçe) ana süreçte
// ayrı koşu olarak çalıştırır. Renderer kodunun kendisi koşmaz.
//
// Kullanım: node tools/spendmap-check.mjs
// Not: REMONA_AGENT_MAX_STEPS bu süreçte 6'ya sabitlenir (adım tavanı
// senaryosu); diğer senaryolar 5 turun altında kalır.
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── denetim izolasyonu (agentloop-check ile aynı) ──────────────────────────
// Tohumlanmış MCP paketi kapalı; ortam bütçesi kapıyı etkilemesin.
const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-spendmap-iso-'));
process.env.REMONA_SEED_DIR = isoDir;
process.env.REMONA_MCP_HOME = '';
process.env.REMONA_AGENT_MAX_STEPS = '6';
delete process.env.REMONA_RUN_BUDGET_USD;

const A = require(path.join(appDir, 'providers', 'agent.js'));
const SUB = require(path.join(appDir, 'providers', 'subagent-run.js'));
const RUNEV = require(path.join(appDir, 'providers', 'run-events.js'));
const STATS = require(path.join(appDir, 'renderer', 'stats.js'));
const read = (p) => fs.readFileSync(path.join(appDir, p), 'utf8');

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cents = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const near = (a, b) => Math.abs(a - b) < 1e-12;
const usd = (v) => (v == null ? null : Number(Number(v).toFixed(9)));
const ratio2 = (a, b) => Math.round((a / b) * 100) / 100;

// ── fatura tarafı: uygulamadan BAĞIMSIZ aritmetik ──────────────────────────
// Chat Completions: prompt_tokens önbelleği İÇERİR; Messages: input_tokens
// önbelleği İÇERMEZ; Responses: input_tokens önbelleği İÇERİR ve isabet
// `input_tokens_details.cached_tokens` altındadır.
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

const PRICE = { in: 1, cached: 0.1, write: 0, out: 2 };          // mock-model ($/1M)
const CHEAP = { in: 0.2, cached: 0.02, write: 0, out: 0.4 };     // mock-cheap
const TRUE_PRICE = { in: 3, cached: 0.3, write: 0, out: 6 };     // mock-noprice: sağlayıcının gerçek fiyatı; uygulama BİLMİYOR
const PROTO_PRICE = { in: 1, cached: 0.1, write: 1.25, out: 2 }; // Messages/Responses senaryoları
const UNIT = { 'mock-image': 0.04 };                             // görsel: istek başına sabit ücret
const INVOICE_PRICES = { 'mock-model': PRICE, 'mock-cheap': CHEAP, 'mock-noprice': TRUE_PRICE, 'mock-partial': PRICE };

// Kullanım belirleyicidir; n numaralı satırın parmak izi tektir.
const usageOf = (n) => ({ prompt_tokens: 2000 + 37 * n, completion_tokens: 300 + 11 * n, prompt_tokens_details: { cached_tokens: 100 + n } });
const messagesUsageOf = (n) => ({ input_tokens: 1000 + n, cache_read_input_tokens: 500 + n, cache_creation_input_tokens: 10 + n, output_tokens: 200 + 5 * n });
const responsesUsageOf = (n) => ({ input_tokens: 1500 + n, output_tokens: 200 + 5 * n, total_tokens: 1700 + 6 * n, input_tokens_details: { cached_tokens: 500 + n }, output_tokens_details: { reasoning_tokens: 0 } });
const c = (n) => amountOf(tokensOf(usageOf(n)), PRICE);

// ── sahte fatura ucu ───────────────────────────────────────────────────────
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

// plan(ctx) → yanıt planı. ctx = { n, id, url, body, tools }.
//   { text, toolCalls:[{id,name,args}] }   başarılı akış
//   { json:true, text }                    akışsız JSON (guardian/başlık)
//   { status, message }                    HTTP hatası
//   { hang:true }                          yanıt başlığı hiç gelmez (zaman aşımı)
//   { drop:true, text }                    içerik aktıktan sonra soket düşer
//   { image:true }                         /images/generations yanıtı
async function startInvoice(plan, { protocol = 'chat', prices = INVOICE_PRICES, uniform = false } = {}) {
  const lines = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (ck) => { raw += ck; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* boş gövde */ }
      n += 1;
      const id = 'F' + String(n).padStart(3, '0');
      const url = String(req.url || '');
      const kind = /images\/generations/.test(url) ? 'image'
        : protocol === 'messages' ? 'messages'
          : protocol === 'responses' ? 'responses'
            : (body && body.stream === false ? 'chat-json' : 'chat-stream');
      const headers = req.headers || {};
      const h = (k) => (headers[k] != null && String(headers[k]).trim() ? String(headers[k]) : null);
      const b = (k) => (body && body[k] != null && typeof body[k] !== 'object' ? String(body[k]) : null);
      // reMona'ın GÖNDERDİĞİ kimlik var mı? (bilinen istemci kimlik alanları)
      const sentId = h('x-request-id') || h('x-client-request-id') || h('idempotency-key') || h('x-idempotency-key')
        || b('request_id') || b('requestId') || b('idempotency_key') || null;
      const price = prices[body ? body.model : ''] || null;
      // Sağlayıcın VERDİĞİ kimlik: gövde `id` + yanıt başlığı.
      const respId = (protocol === 'messages' ? 'msg_' : protocol === 'responses' ? 'resp_' : 'chatcmpl-') + id;
      const line = { id, kind, model: body ? body.model : null, sentId, respId, status: 200, usage: null, amountUsd: 0, unit: false, uncertain: false, note: '' };
      lines.push(line);
      const tools = body && Array.isArray(body.tools) ? body.tools.map((t) => (t.function ? t.function.name : t.name)) : null;
      line.tools = tools;
      line.text = JSON.stringify((body && body.messages) || []);
      const p = plan({ n, id, url, body, tools }) || {};
      const bill = (usage) => { line.usage = usage; line.amountUsd = price ? (amountOf(tokensOf(usage), price) || 0) : 0; };
      const head = { 'Content-Type': 'text/event-stream', 'x-request-id': 'req-' + id };
      if (p.hang) { line.status = 'hang'; line.uncertain = true; line.note = 'zaman aşımı: yanıt başlığı yok'; return; }
      if (p.status) {
        line.status = p.status; line.note = p.message || '';
        res.writeHead(p.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: p.message || ('hata ' + p.status), type: 'hata' } }));
        return;
      }
      if (p.image) {
        line.unit = true;
        line.amountUsd = UNIT[line.model] || 0;
        line.note = 'birim fiyatlı (istek başına)';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ created: 1, data: [{ b64_json: PNG.toString('base64') }] }));
        return;
      }
      if (p.drop) { line.uncertain = true; line.note = 'akış yarıda koptu (içerik aktı, bitiş gelmedi)'; }
      const usage = protocol === 'messages' ? messagesUsageOf(n)
        : protocol === 'responses' ? responsesUsageOf(uniform ? 1 : n)
          : usageOf(uniform ? 1 : n);
      bill(usage);
      const text = p.text || '';
      const calls = p.toolCalls || [];
      if (p.json) {
        res.writeHead(200, { ...head, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: respId, object: 'chat.completion', model: line.model || '',
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
          usage,
        }));
        return;
      }
      res.writeHead(200, head);
      if (protocol === 'messages') {
        const ev = (o) => res.write('event: ' + o.type + '\ndata: ' + JSON.stringify(o) + '\n\n');
        ev({ type: 'message_start', message: { id: respId, type: 'message', role: 'assistant', usage: { ...messagesUsageOf(n), output_tokens: 1 } } });
        if (calls.length) {
          calls.forEach((tc, i) => {
            ev({ type: 'content_block_start', index: i, content_block: { type: 'tool_use', id: tc.id, name: tc.name, input: {} } });
            ev({ type: 'content_block_delta', index: i, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tc.args || {}) } });
            ev({ type: 'content_block_stop', index: i });
          });
        } else {
          ev({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
          ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
          ev({ type: 'content_block_stop', index: 0 });
        }
        ev({ type: 'message_delta', delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: messagesUsageOf(n).output_tokens } });
        ev({ type: 'message_stop' });
        res.end();
        return;
      }
      if (protocol === 'responses') {
        const d = (o) => res.write(sse(o));
        const output = [];
        for (const tc of calls) {
          d({ type: 'response.output_item.added', output_index: output.length, item: { type: 'function_call', id: 'fc_' + tc.id, call_id: tc.id, name: tc.name, arguments: '' } });
          d({ type: 'response.function_call_arguments.delta', item_id: 'fc_' + tc.id, output_index: 0, delta: JSON.stringify(tc.args || {}) });
          output.push({ type: 'function_call', id: 'fc_' + tc.id, call_id: tc.id, name: tc.name, arguments: JSON.stringify(tc.args || {}) });
        }
        if (!calls.length) {
          d({ type: 'response.output_text.delta', item_id: 'msg_0', output_index: 0, delta: text });
          output.push({ type: 'message', id: 'msg_0', content: [{ type: 'output_text', text }] });
        }
        d({ type: 'response.completed', response: { id: respId, status: 'completed', output, usage: responsesUsageOf(uniform ? 1 : n) } });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      const tcs = calls.map((tc, i) => ({ index: i, id: tc.id, type: 'function', function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) } }));
      if (text || tcs.length) res.write(sse({ id: respId, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { ...(text ? { content: text } : {}), ...(tcs.length ? { tool_calls: tcs } : {}) }, finish_reason: null }] }));
      if (p.drop) { setTimeout(() => { try { res.socket.destroy(); } catch { /* zaten kapandı */ } }, 30); return; }
      res.write(sse({ id: respId, choices: [{ index: 0, delta: {}, finish_reason: tcs.length ? 'tool_calls' : 'stop' }] }));
      res.write(sse({ id: respId, choices: [], usage }));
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

// ── defter yakalama + uzlaşma ──────────────────────────────────────────────
function capture() {
  const events = [];
  const logs = [];
  // Ağ geçidi `send` gibi: olay ANINDA serileştirilir (`cost` olayının
  // `tokens` alanı canlı referanstır; tutulan nesne sonraki turlarla değişir).
  return { events, logs, emit: (ev, payload) => { events.push([ev, JSON.parse(JSON.stringify(payload))]); }, log: (m) => { logs.push(String(m)); } };
}

// ledger — `cost` olayları birikimli: ardışık fark = tek çağrının kaydı.
function ledger(events) {
  const costs = events.filter(([ev]) => ev === 'cost').map(([, p]) => p);
  const entries = [];
  let prev = { usd: 0, tokens: { in: 0, cached: 0, write: 0, out: 0 } };
  for (const cur of costs) {
    const t = cur.tokens || {};
    entries.push({ usd: cur.usd - prev.usd, tokens: { in: t.in - prev.tokens.in, cached: t.cached - prev.tokens.cached, write: t.write - prev.tokens.write, out: t.out - prev.tokens.out } });
    prev = { usd: cur.usd, tokens: { ...t } };
  }
  const dones = events.filter(([ev]) => ev === 'done').map(([, p]) => p);
  return { entries, costs, usageEvents: events.filter(([ev]) => ev === 'usage').map(([, p]) => p), done: dones.pop() || null };
}

// reconcile — fatura satırları ↔ defter girdileri (parmak izi = token vektörü).
function reconcile(lines, led) {
  const out = { once: [], missing: [], duplicated: [], mismatch: [], ledgerExtra: 0, billed: 0, unit: 0, uncertain: 0, invoiceTotal: 0, ledgerTotal: led.done && led.done.cost ? led.done.cost.usd : null };
  const used = new Set();
  for (const l of lines) {
    out.invoiceTotal += l.amountUsd;
    if (l.unit) { out.unit += 1; continue; }
    if (!l.usage) { if (l.uncertain) out.uncertain += 1; continue; }
    out.billed += 1;
    if (l.uncertain) out.uncertain += 1;
    const key = fp(tokensOf(l.usage));
    const hits = [];
    led.entries.forEach((e, i) => { if (fp(e.tokens) === key) hits.push(i); });
    if (!hits.length) out.missing.push(l.id);
    else if (hits.length > 1) { out.duplicated.push(l.id + '×' + hits.length); hits.forEach((i) => used.add(i)); }
    else {
      used.add(hits[0]);
      out.once.push(l.id);
      if (!near(led.entries[hits[0]].usd, l.amountUsd)) out.mismatch.push({ id: l.id, invoice: l.amountUsd, ledger: led.entries[hits[0]].usd });
    }
  }
  out.ledgerExtra = led.entries.length - used.size;
  return out;
}
// positional — fatura satırı ↔ defter girdisi SIRA ile eşlenir (parmak izinin
// bilinçli olarak değiştiği yollar için: Responses önbellek alanı). Yalnız
// sayılar eşitse anlamlıdır; çağıran bunu ayrıca doğrular.
function positional(lines, led) {
  const billed = lines.filter((l) => l.usage);
  const diffs = [];
  billed.forEach((l, i) => {
    const e = led.entries[i];
    if (!e || !near(e.usd, l.amountUsd)) diffs.push({ id: l.id, invoice: l.amountUsd, ledger: e ? e.usd : null });
  });
  return { pairs: billed.length, diffs };
}
// Belirsiz faturalı çağrı için defterde "bekleme" izi var mı? C05'ten sonra
// bekleme kaydı AÇIK bir olaydır: `spend_pending` (requestId + usd:null).
// Genel anahtar taraması yapılmaz: `cost.pending_calls` gibi TOPLAM alanları
// saymak boşluğu olduğundan büyük gösterirdi.
const pendingMarks = (events) => events.filter(([ev]) => ev === 'spend_pending').length;

// ── koşu yardımcıları ──────────────────────────────────────────────────────
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-spendmap-ws-'));
fs.writeFileSync(path.join(ws, 'a.txt'), 'A-içerik\n', 'utf8');
const M = (id, price, extra = {}) => ({ id, ctx: 128000, ...(price ? { price } : {}), ...extra });
const MODELS = [M('mock-model', PRICE), M('mock-cheap', CHEAP)];
const tool = (id, name, args) => ({ toolCalls: [{ id, name, args }] });
const readA = (id) => tool(id, 'read_file', { path: 'a.txt' });
const subFg = (tasks) => ({ toolCalls: [{ id: 'sb', name: 'subagents', args: { background: false, tasks } }] });
const GOOD_SUMMARY = ['## Objective', '- işi yap', '## Requirements', '- (none)', '## Decisions', '- (none)', '## Work State', '### Completed', '- (none)', '### Active', '- devam', '### Blocked', '- (none)', '## Next Move', '1. devam', '## Relevant Files', '- `a.txt`', '## Important Context', '- (none)'].join('\n');
const isSummary = (body) => !Array.isArray(body.tools) && JSON.stringify(body.messages || []).includes('structured summary');
const longHistory = (turns, size = 3000) => {
  const out = [];
  for (let i = 0; i < turns; i++) out.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `${i}. tur — ` + 'x'.repeat(size) });
  return out;
};
const mkProvider = (base, models, protocol, extra = {}) => ({
  id: 'mock', name: 'Sahte uç', kind: protocol === 'messages' ? 'anthropic' : 'openai', baseUrl: base, apiKey: 'sk-test', models, ...extra,
});

// runOnce — tek koşu + sahte fatura; sonucu fatura ve defterle döndürür.
//   run        → runLocalAgent'in ek seçenekleri (nesne ya da base'a göre üreten işlev)
//   beforeRun  → sunucu açıldıktan, koşu başlamadan çağrılır (izleme/kapı için)
async function runOnce({ plan, request = {}, models = MODELS, protocol = 'chat', prices = INVOICE_PRICES, uniform = false, providerExtra = {}, run = {}, signal = null, onEvent = null, beforeRun = null, task = 'işi yap' }) {
  const inv = await startInvoice(plan, { protocol, prices, uniform });
  const cap = capture();
  const emit = onEvent ? (ev, payload) => { cap.emit(ev, payload); onEvent(ev, payload); } : cap.emit;
  let summary = null;
  let threw = null;
  try {
    if (beforeRun) beforeRun(inv);
    summary = await A.runLocalAgent({
      provider: mkProvider(inv.base, models, protocol, providerExtra),
      request: { model: models[0].id, task, workspace: ws, mode: 'full', ...request },
      signal, emit, log: cap.log,
      ...(typeof run === 'function' ? run(inv.base) : run),
    });
  } catch (e) { threw = e; }
  await inv.close();
  const led = ledger(cap.events);
  return { inv, cap, summary, threw, led, rec: reconcile(inv.lines, led) };
}
const count = (r, ev) => r.cap.events.filter(([e]) => e === ev).length;
// Koşu bitiş nedeni (agent.js `summary.reason`: finished / budget / error /
// aborted / max_steps / subagents …). Özet yoksa boş dize.
const reason = (r) => (r && r.summary && typeof r.summary.reason === 'string' ? r.summary.reason : '');
const lastTool = (r, name) => (r.cap.events.filter(([e, p]) => e === 'tool_result' && p.name === name).pop() || [null, null])[1];

// uzlaşan yol iddiası: (a) her satır tek kez + aynı tutar, (b) faturasız defter
// kaydı yok, (c) toplamlar sente kadar eşit.
function assertReconciled(label, r, extraChecks = []) {
  const { rec } = r;
  check(`${label}: koşu hatasız bitti`, !r.threw && !!r.summary, r.threw ? String(r.threw.message || r.threw) : JSON.stringify(r.summary));
  check(`${label}: (a) her faturalı satır defterde TEK KEZ`, rec.billed > 0 && rec.once.length === rec.billed && rec.missing.length === 0 && rec.duplicated.length === 0,
    `faturalı=${rec.billed} tek=${rec.once.length} eksik=${JSON.stringify(rec.missing)} çift=${JSON.stringify(rec.duplicated)}`);
  check(`${label}: (a) tutarlar aynı`, rec.mismatch.length === 0, JSON.stringify(rec.mismatch));
  check(`${label}: (b) faturasız defter kaydı yok`, rec.ledgerExtra === 0, `fazla=${rec.ledgerExtra}`);
  check(`${label}: (c) toplamlar sente kadar eşit`, rec.ledgerTotal != null && cents(rec.ledgerTotal) === cents(rec.invoiceTotal) && near(rec.ledgerTotal, rec.invoiceTotal),
    `fatura=${usd(rec.invoiceTotal)} defter=${usd(rec.ledgerTotal)}`);
  for (const [name, cond, extra] of extraChecks) check(`${label}: ${name}`, cond, extra);
}

// ── bilinen boşluklar ──────────────────────────────────────────────────────
const measured = new Map();   // kimlik → ölçülen değer
const GAP_NAMES = {
  'G-1': 'çağrı kimliği: istemci requestId GİDER, sağlayıcı gövde/başlık kimliği deftere yazılır (C05)',
  'G-2': 'bütçe rezervasyonu (B03): tek koşu ve eşzamanlı çocuklarda aşım 0 (kimliksiz doğrudan çağrı eski kapı)',
  'G-3': 'arka plan koşuları kök defteri paylaşınca ortak tavan tutuyor (renderer root_run_id göndermeli)',
  'G-4': 'belirsiz faturalı çağrılar bekleme kaydıyla görünür (C05; çocuk kayıtları kendi defterinde)',
  'G-5': 'küçültme: NUDGE/boş özet kullanımı kayboluyor, kapı küçültme sonrası çalışmıyor',
  'G-6': 'guardian çağrısı kullanımıyla deftere işlenir (C05)',
  'G-7': 'sohbet başlığı çağrısı defter dışı',
  'G-8': '"bu arada" sorusu defter dışı (kaynak okuması)',
  'G-9': 'görsel birim ücreti done.cost kaydında görünür (C05); araç sözleşmesi hâlâ ok/isError karışık',
  'G-10': 'görüntü köprüsü kullanımı defter dışı',
  'G-11': 'sohbet yollarında USD ve bütçe yok',
  'G-12': 'ön plan çocuk KENDİ modelinin fiyatıyla ücretlenir (C05)',
  'G-13': 'Responses önbellek isabeti indirgenir (C05)',
  'G-14': 'bilinmeyen/kısmi/birim fiyat ayrı sayılır; tavan varsa çağrı HİÇ başlamaz',
  'G-15': 'istatistik defteri (renderer) son turu çift, senkron sonrası eksik sayıyor',
  'G-16': 'kalıcı defterde cost satırı DELTA + çağrı kimliği taşır (C05); usage hâlâ geçici',
  'G-17': 'renderer yeniden denemesinde önceki denemenin meta.cost\'ü eziliyor (kaynak okuması)',
  'G-18': 'usage olayı alt ajan ve küçültme turlarını taşımıyor',
};
// SABİTLER — docs/HARCAMA-YOLLARI.md ile aynı ölçümler (14 Aralık 2026 · Node
// 24.16.0 · Windows). Değerler koşudan ÖLÇÜLEREK yazıldı; değişirlerse kapı düşer.
const KNOWN_GAPS = {
  // C05 sonrası ölçülen değerler (14 Aralık 2026): kimlik, önbellek, çocuk
  // fiyatı ve bekleme kaydı boşlukları kapandı; sabitler YENİ değerlerle
  // yazıldı. Değişirlerse (iyileşme ya da kötüleşme) kapı düşer.
  'G-1': { gonderilenKimlik: 86, kimlikTasiyanKayit: 91, sunulanKimlik: 21 },
  'G-2': {
    tekKosu: { cagri: 6, oran: 0.04, reason: 'finished' },
    paralel: { cagri: 4, oran: 0.02, asimUsd: -0.514179, over: 0, reason: 'finished' },
  },
  'G-3': { kosu: 5, cagri: 4, oran: 0.02, cocukBasinaTur: 1, cocukReason: 'budget,finished,finished' },
  'G-4': { kopanAkis: 1, zamanAsimi: 1, iptaldeSurmakta: 8, defterBeklemeKaydi: 10, cocukDefterBekleme: 8 },
  'G-5': { nudgeKayip: 1, bosOzetKayip: 2, kapininSonrasi: { cagri: 2, oran: 4.05, over: 2, reason: 'finished' } },
  'G-6': { fatura: 1, defter: 1, guardianCagrisi: 1 },
  'G-7': { fatura: 1, usageLog: 0, baslikYazildi: true },
  'G-8': { usageOkunuyor: false, akissiz: true },
  'G-9': { birimSatir: 1, tutarUsd: 0.04, defter: 0, aracHatadi: true, dosyaYazildi: true, maliyetKaydi: 1 },
  'G-10': { kopruCagrisi: 1, bildirilenUsage: 1, defter: 0 },
  'G-11': { aramaDongusu: { fatura: 2, costOlayi: 0, usageOlayi: 2, butceAlani: false }, sohbetGovdesindeButce: 0, modelSinamaUsage: 0 },
  'G-12': { uyumsuz: 0, faturaUsd: 0.00577764, defterUsd: 0.00577764 },
  'G-13': { uyumsuz: 0, faturaUsd: 0.0029303, defterUsd: 0.0029303 },
  'G-14': {
    bilinmeyen: { priced: false, usd: 0, cagri: 0, buteUygun: true, faturaUsd: 0, reason: 'unpriced', kayit: 'unpriced' },
    kismi: { priced: false, uyumsuz: 0, faturaUsd: 0, defterUsd: 0, reason: 'partial_price', eksik: 'cached|write|out' },
    birimKayit: { priced: false, oranlar: '0|0|0|0', reason: 'unit_price', eksik: 'in|cached|write|out', surumVar: true },
  },
  'G-15': { faturaSatiri: 3, canli: { kayit: 4, tutarUsd: 0.0105629 }, senkronSonrasi: { kayit: 2, tutarUsd: 0.0053686 } },
  'G-16': { faturaliCagri: 3, costSatiri: 3, usageSatiri: 0, kimlikliCostSatiri: 3, metaCostCalls: 3 },
  'G-17': { metaCostEziliyor: true },
  'G-18': { onPlanCocuk: '2/4', kucultme: '1/2' },
};

const all = [];   // tüm senaryolar (kimlik taraması için: inv + cap)

// ═══ 1) saf parçalar (ağ yok) ═══════════════════════════════════════════════
let unitPriceRec = null;
let unitFacts = null;
{
  // Üç kullanım biçimi tek sözleşmeye iner mi? Chat, Messages ve Responses
  // (C05/G-13: Responses önbellek isabeti artık `input_tokens_details`ten okunur).
  const chat = A.usageTokens(usageOf(7));
  const msg = A.usageTokens(messagesUsageOf(7));
  const resp = A.usageTokens(responsesUsageOf(7));
  check('birim: Chat kullanımı faturayla aynı', fp(chat) === fp(tokensOf(usageOf(7))), fp(chat));
  check('birim: Messages kullanımı faturayla aynı (önbellek girdiye eklenmez)', fp(msg) === fp(tokensOf(messagesUsageOf(7))), fp(msg));
  check('birim: Responses ham kullanımında önbellek OKUNUYOR (G-13 düzeldi; cached=507)', resp.cached === 507 && tokensOf(responsesUsageOf(7)).cached === 507, JSON.stringify(resp));
  check('birim: ön plan çocuk isteği bütçe taşımıyor (budget_usd: 0)', SUB.childRequestFor({ request: { chat_id: 'c', run_id: 'r', budget_usd: 5 }, task: { task: 'x' }, index: 0, model: 'mock-model', mode: 'full', depth: 1 }).budget_usd === 0);
  check('birim: fiyatsız model priced=false (uydurma sayı yok)', A.priceOf({ models: [{ id: 'x' }] }, 'x') === null && A.costOfTokens(tokensOf(usageOf(1)), null) === null);
  // Kısmi fiyat: eksik alan 0 sayılır (mevcut sözleşme — cost-check da böyle);
  // birim fiyatlı kayıt (metin) dört sıfır orana iner → priced=true, usd=0.
  const partial = A.priceOf({ models: [{ id: 'x', price: { in: 1 } }] }, 'x');
  unitPriceRec = A.priceOf({ models: [{ id: 'y', price: { unit: 'istek', value: '$0.04' } }] }, 'y');
  unitFacts = A.priceFactsOf({ models: [{ id: 'y', price: { unit: 'istek', value: '$0.04' } }] }, 'y');
  check('birim: kısmi fiyat eksik alanı 0 sayıyor (cached/write/out)', partial.in === 1 && partial.out === 0 && partial.cached === 0, JSON.stringify(partial));
  // C05: muhasebe fiyatın güvenilirliğini ayrı söyler — birim kayıt token
  // fiyatı taşımaz, `priced:false` + eksik dört boyut (G-14).
  check('birim: birim kayıtlı model muhasebede priced=false, dört boyut eksik', unitFacts.priced === false && unitFacts.reason === 'unit_price' && unitFacts.missing.length === 4, JSON.stringify(unitFacts));
}

// ═══ 2) ana döngü (Chat Completions) ═══════════════════════════════════════
{
  const r = await runOnce({ plan: ({ n }) => (n <= 2 ? readA('c' + n) : { text: 'bitti' }) });
  all.push(r);
  assertReconciled('ana döngü', r, [
    ['usage olayı her turda bir kez', r.led.usageEvents.length === 3, String(r.led.usageEvents.length)],
    ['reason finished', reason(r) === 'finished', reason(r)],
  ]);
}

// ═══ 3) Messages protokolü ══════════════════════════════════════════════════
{
  const r = await runOnce({ protocol: 'messages', models: [M('mock-model', PROTO_PRICE)], prices: { 'mock-model': PROTO_PRICE }, plan: ({ n }) => (n === 1 ? readA('c1') : { text: 'bitti' }) });
  all.push(r);
  assertReconciled('Messages protokolü', r);
}

// ═══ 4) Responses protokolü (G-13 — C05 ile düzeldi) ═══════════════════════
{
  const r = await runOnce({ protocol: 'responses', models: [M('mock-model', PROTO_PRICE, { protocol: 'responses' })], prices: { 'mock-model': PROTO_PRICE }, plan: ({ n }) => (n === 1 ? readA('c1') : { text: 'bitti' }) });
  all.push(r);
  check('Responses: iki çağrı koşudu, koşu bitti', r.rec.billed === 2 && !!r.summary && reason(r) === 'finished', JSON.stringify(r.rec));
  check('Responses: her çağrı için BİR defter kaydı (kayıp/çift yok)', r.led.entries.length === r.rec.billed, `${r.led.entries.length}/${r.rec.billed}`);
  check('Responses: defterde önbellek OKUNUYOR (fatura 1003 token bildirdi)', r.led.done.cost.tokens.cached === 1003, String(r.led.done.cost.tokens.cached));
  // C05: önbellek `cached` fiyatından; satırlar artık tutarlı ve uzlaşıyor.
  assertReconciled('Responses protokolü', r, [
    ['önbellek indirgenmiş: iki satır da aynı tutar', r.rec.mismatch.length === 0, JSON.stringify(r.rec.mismatch)],
  ]);
  measured.set('G-13', { uyumsuz: r.rec.mismatch.length, faturaUsd: usd(r.rec.invoiceTotal), defterUsd: usd(r.rec.ledgerTotal) });
}

// ═══ 5) tekrar: 429 / 503 / zaman aşımı / kopan akış ════════════════════════
const uncertain = { kopan: 0, zamanAsimi: 0, pending: 0 };
{
  const r429 = await runOnce({ plan: ({ n }) => (n === 1 ? { status: 429, message: 'rate limit exceeded' } : { text: 'bitti' }) });
  all.push(r429);
  assertReconciled('tekrar 429', r429, [
    ['retry olayı bir kez', count(r429, 'retry') === 1, String(count(r429, 'retry'))],
    ['başarısız deneme faturada $0 ve belirsiz değil', r429.inv.lines[0].amountUsd === 0 && r429.inv.lines[0].uncertain === false],
  ]);
  const r503 = await runOnce({ plan: ({ n }) => (n === 1 ? { status: 503, message: 'geçici arıza' } : { text: 'bitti' }) });
  all.push(r503);
  assertReconciled('tekrar 503', r503, [['retry olayı bir kez', count(r503, 'retry') === 1, String(count(r503, 'retry'))]]);
  // Zaman aşımı: yanıt başlığı hiç gelmez (sağlayıcı kaydı 1 sn); deneme sonra başarı.
  const rTo = await runOnce({ providerExtra: { headerTimeoutMs: 1000 }, plan: ({ n }) => (n === 1 ? { hang: true } : { text: 'bitti' }) });
  all.push(rTo);
  assertReconciled('tekrar zaman aşımı', rTo, [
    ['retry olayı bir kez', count(rTo, 'retry') === 1, String(count(rTo, 'retry'))],
    ['zaman aşan deneme faturada belirsiz', rTo.inv.lines[0].status === 'hang' && rTo.inv.lines[0].uncertain === true],
  ]);
  uncertain.zamanAsimi = rTo.rec.uncertain;
  uncertain.pending += pendingMarks(rTo.cap.events);
  // Kopan akış: içerik aktı, bitiş işareti gelmeden soket düştü → devam notuyla tekrar.
  const rDrop = await runOnce({ plan: ({ n }) => (n === 1 ? { drop: true, text: 'yarım' } : { text: 'bitti' }) });
  all.push(rDrop);
  check('kopan akış: tamamlanan çağrı defterde tek kez, kayıt fazlası yok', rDrop.rec.once.length === 1 && rDrop.rec.ledgerExtra === 0 && !!rDrop.summary && reason(rDrop) === 'finished', JSON.stringify(rDrop.rec));
  check('kopan akış: retry olayı bir kez, yarım metin + devam notu ikinci istekte', count(rDrop, 'retry') === 1
    && rDrop.inv.lines[1].text.includes('yarım') && rDrop.inv.lines[1].text.includes(A.CONTINUE_AFTER_INCOMPLETE_STREAM.slice(0, 40)),
    String(count(rDrop, 'retry')));
  uncertain.kopan = rDrop.rec.missing.length;
  uncertain.pending += pendingMarks(rDrop.cap.events);
}

// ═══ 6) ön plan çocuk ═══════════════════════════════════════════════════════
{
  // Aynı model: üst tur → çocuk (araç + final) → üst final.
  const r = await runOnce({ request: { allow_subagents: true, chat_id: 'c1', run_id: 'r1' }, plan: ({ n }) => (n === 1 ? subFg([{ task: 'a.txt oku', title: 'A' }]) : n === 2 ? readA('c2') : n === 3 ? { text: 'ÇOCUK RAPORU' } : { text: 'üst final' }) });
  all.push(r);
  assertReconciled('ön plan çocuk (aynı model)', r, [
    ['dört çağrı: üst + iki çocuk + üst', r.rec.billed === 4, String(r.rec.billed)],
    ['koşu aynı turda sürdü (finished)', reason(r) === 'finished', reason(r)],
  ]);
  measured.set('G-18', { onPlanCocuk: `${r.led.usageEvents.length}/${r.rec.billed}` });
  // Çocuk hata verirse: tamamlanan turlar defterde kalır, hatalı çağrı $0.
  // Rotalama ARAÇ LİSTESİNDEN: çocuk istekleri `subagents` aracını TAŞIMAZ
  // (derinlik tavanı). Görev metniyle rotalamak yanıltırdı — ebeveynin kendi
  // araç çağrısı argümanları da çocuğun görev metnini taşır.
  let parentTurns = 0;
  const re = await runOnce({ request: { allow_subagents: true }, plan: ({ body, tools }) => {
    if (!(Array.isArray(tools) && tools.includes('subagents'))) {
      const text = JSON.stringify(body.messages || []);
      return text.includes('A-içerik') ? { status: 400, message: 'kötü istek' } : readA('c1');
    }
    parentTurns += 1;
    return parentTurns === 1 ? subFg([{ task: 'çocuk görevi' }]) : { text: 'üst final' };
  } });
  all.push(re);
  assertReconciled('ön plan çocuk (çocuk 400 verdi)', re, [
    ['üç faturalı satır: üst + çocuk turu + üst; hatalı çağrı $0', re.rec.billed === 3 && re.inv.lines.filter((l) => l.status === 400).length === 1, String(re.rec.billed)],
  ]);
  // Farklı model: çocuk ucuz modelde koşuyor, defter ÜST modelin fiyatıyla yazar (G-12).
  const rc = await runOnce({ request: { allow_subagents: true }, plan: ({ n }) => (n === 1 ? subFg([{ task: 'a.txt oku', model: 'mock-cheap' }]) : n === 2 ? { text: 'ÇOCUK RAPORU' } : { text: 'üst final' }) });
  all.push(rc);
  check('ön plan çocuk (mock-cheap): çocuk isteği ucuz modele gitti', rc.inv.lines.filter((l) => l.model === 'mock-cheap').length === 1);
  check('ön plan çocuk (mock-cheap): (b) faturasız defter kaydı yok', rc.rec.ledgerExtra === 0, `fazla=${rc.rec.ledgerExtra}`);
  // C05/G-12: çocuk kendi modelinin fiyatıyla ücretlenir (üst fiyatı DEĞİL).
  const childCall = (rc.led.done.cost.calls || []).find((c) => c.model === 'mock-cheap');
  check('ön plan çocuk (mock-cheap): çocuk çağrısı KENDİ modelinin fiyatıyla (0.00052524)', !!childCall && childCall.priced === true && near(childCall.usd, 0.00052524), JSON.stringify(childCall));
  measured.set('G-12', { uyumsuz: rc.rec.mismatch.length, faturaUsd: usd(rc.rec.invoiceTotal), defterUsd: usd(rc.rec.ledgerTotal) });
}

// ═══ 7) küçültme / özetleme (G-5) ═══════════════════════════════════════════
{
  // Taşma → özetle küçült → devam.
  const r = await runOnce({ request: { history: longHistory(30) }, plan: ({ n, body }) => (n === 1 ? { status: 400, message: 'maximum context length exceeded' } : isSummary(body) ? { text: GOOD_SUMMARY } : { text: 'final' }) });
  all.push(r);
  assertReconciled('taşma küçültmesi', r, [['compaction olayı (overflow)', r.cap.events.some(([e, p]) => e === 'compaction' && p.reason === 'overflow')]]);
  measured.set('G-18', Object.assign({}, measured.get('G-18'), { kucultme: `${r.led.usageEvents.length}/${r.rec.billed}` }));
  // NUDGE: ilk özet şablonu doldurmuyor → ikinci çağrı; İLKİNİN kullanımı yere düşer.
  const rn = await runOnce({ request: { history: longHistory(30) }, plan: ({ n, body }) => (n === 1 ? { status: 400, message: 'maximum context length exceeded' } : isSummary(body) ? (n === 2 ? { text: 'şablon yok' } : { text: GOOD_SUMMARY }) : { text: 'final' }) });
  all.push(rn);
  check('küçültme+NUDGE: dört çağrı koşudu (taşma, özet, özet, final)', rn.inv.lines.length === 4 && !!rn.summary && reason(rn) === 'finished', String(rn.inv.lines.length));
  check('küçültme+NUDGE: (b) faturasız defter kaydı yok', rn.rec.ledgerExtra === 0, `fazla=${rn.rec.ledgerExtra}`);
  const nudgeLost = rn.rec.missing.length;
  // Boş özet: usage var, metin yok → NUDGE de boş → iki çağrı da kaybolur; tur seyreltilerek sürer.
  const re = await runOnce({ request: { history: longHistory(30) }, plan: ({ n, body }) => (n === 1 ? { status: 400, message: 'maximum context length exceeded' } : isSummary(body) ? { text: '' } : { text: 'final' }) });
  all.push(re);
  check('boş özet: dört çağrı koşudu, koşu seyreltilerek bitti', re.inv.lines.length === 4 && !!re.summary && reason(re) === 'finished'
    && re.cap.events.some(([e, p]) => e === 'compaction' && p.reason === 'overflow-shrink'), String(re.inv.lines.length));
  check('boş özet: (b) faturasız defter kaydı yok', re.rec.ledgerExtra === 0, `fazla=${re.rec.ledgerExtra}`);
  const emptyLost = re.rec.missing.length;
  // Proaktif küçültme + bütçe: kapı tur başında; küçültme turu tek başına
  // bütçeyi aşsa da ana tur yine koşuyor ve koşu 'finished' ile bitiyor.
  const B = 0.5 * c(1);
  const rg = await runOnce({ models: [M('mock-model', PRICE, { ctx: 32000 })], request: { history: longHistory(40), budget_usd: B }, plan: ({ body }) => (isSummary(body) ? { text: GOOD_SUMMARY } : { text: 'final' }) });
  all.push(rg);
  check('küçültme sonrası kapı: özet turu bütçeyi aştı, ana tur yine koştu', rg.inv.lines.length === 2 && rg.led.costs.length === 2 && rg.led.costs[0].usd >= B,
    `özet=${usd(rg.led.costs[0] && rg.led.costs[0].usd)} bütçe=${usd(B)}`);
  measured.set('G-5', {
    nudgeKayip: nudgeLost,
    bosOzetKayip: emptyLost,
    kapininSonrasi: { cagri: rg.inv.lines.length, oran: ratio2(rg.rec.ledgerTotal, B), over: rg.led.costs.filter((x) => x.over === true).length, reason: reason(rg) },
  });
}

// ═══ 8) adım tavanı final turu ══════════════════════════════════════════════
{
  const r = await runOnce({ plan: ({ tools, n }) => (Array.isArray(tools) ? readA('c' + n) : { text: 'araçsız final' }) });
  all.push(r);
  assertReconciled('adım tavanı final turu', r, [
    ['altı araç turu + araçsız final (7 çağrı, max_steps)', r.rec.billed === 7 && reason(r) === 'max_steps', `${r.rec.billed}/${reason(r)}`],
    ['son istek araçsız', !Array.isArray(r.inv.lines[r.inv.lines.length - 1].tools)],
  ]);
}

// ═══ 9) guardian (G-6): kategori otomatik onayı → akışsız ikinci model çağrısı
{
  const r = await runOnce({
    request: { mode: 'ask', auto_approve: { edits: true }, guardian: { enabled: true } },
    plan: ({ body, n }) => (body && body.stream === false ? { json: true, text: '{"verdict":"allow","reasons":["ok"]}' } : n === 1 ? tool('w1', 'write_file', { path: 'not.txt', content: 'merhaba' }) : { text: 'final' }),
  });
  all.push(r);
  const json = r.inv.lines.filter((l) => l.kind === 'chat-json');
  check('guardian: bir akışsız guardian çağrısı + iki üst tur (3 satır)', json.length === 1 && r.inv.lines.length === 3, r.inv.lines.map((l) => l.kind).join(','));
  check('guardian: çağrı gerçekten denetçiye gitti ve eylem çalıştı', count(r, 'guardian_completed') === 1 && !!lastTool(r, 'write_file') && lastTool(r, 'write_file').is_error === false, `guardian_completed=${count(r, 'guardian_completed')}`);
  check('guardian: (b) faturasız defter kaydı yok', r.rec.ledgerExtra === 0, `fazla=${r.rec.ledgerExtra}`);
  measured.set('G-6', {
    fatura: json.length,
    defter: json.filter((l) => r.rec.once.includes(l.id)).length,
    guardianCagrisi: count(r, 'guardian_completed'),
  });
}

// ═══ 10) görsel üretim (G-9): birim fiyatlı satır ══════════════════════════
{
  const saved = path.join(ws, 'uretilen.png');
  const r = await runOnce({
    task: 'görsel üret',
    plan: ({ url, n }) => (/images\/generations/.test(url) ? { image: true } : n === 1 ? tool('g1', 'generate_image', { prompt: 'kırmızı kare', save_path: 'uretilen.png' }) : { text: 'final' }),
    run: (base) => ({ imageGenEnabled: true, imageGenConfig: { enabled: true, provider: 'custom', baseUrl: base + '/v1', apiKey: 'x', model: 'mock-image' } }),
  });
  all.push(r);
  const unitLines = r.inv.lines.filter((l) => l.unit);
  check('görsel: bir görsel çağrısı faturalandı (isteği başına $0.04)', unitLines.length === 1 && near(unitLines[0].amountUsd, UNIT['mock-image']), JSON.stringify(unitLines.map((l) => [l.kind, l.amountUsd])));
  check('görsel: iki sohbet turu defterde tek kez', r.rec.billed === 2 && r.rec.once.length === 2 && r.rec.ledgerExtra === 0, JSON.stringify(r.rec));
  check('görsel: birim ücret defterin DIŞINDA (defter = yalnız sohbet turları)', near(r.rec.ledgerTotal, r.rec.invoiceTotal - UNIT['mock-image']), `fatura=${usd(r.rec.invoiceTotal)} defter=${usd(r.rec.ledgerTotal)}`);
  const tr = lastTool(r, 'generate_image');
  const imageCall = (r.led.done.cost.calls || []).find((c) => c.kind === 'image');
  // C05: birim çağrı `done.cost`ta GÖRÜNÜR; yapılandırmada sayısal birim ücret
  // olmadığı için `unpriced` + eksik token boyutları taşır (asla "$0" değil).
  check('görsel: birim çağrı maliyet kaydında unpriced + eksik boyutlar görünür',
    !!imageCall && imageCall.priced === false && imageCall.priced_reason === 'unit_price'
      && imageCall.usd === null && Array.isArray(imageCall.missing) && imageCall.missing.length === 4,
    JSON.stringify(imageCall));
  measured.set('G-9', {
    birimSatir: unitLines.length,
    tutarUsd: usd(unitLines[0] ? unitLines[0].amountUsd : 0),
    // Birim satırın cost OLAYI akışındaki karşılığı = sohbet satırlarına
    // eşleşmeyen defter girdisi (C05 birim kaydı done.cost'a yazar, olaya değil).
    defter: r.led.entries.length - r.rec.once.length,
    aracHatadi: !!(tr && tr.is_error === true),
    dosyaYazildi: fs.existsSync(saved),
    maliyetKaydi: (r.led.done.cost.calls || []).filter((c) => c.kind === 'image').length,
  });
  try { fs.rmSync(saved, { force: true }); } catch { /* yoksay */ }
}

// ═══ 11) görüntü köprüsü (G-10): görsel almayan model + read_file(png) ═════
{
  fs.writeFileSync(path.join(ws, 'shot.png'), PNG);
  const bridge = { calls: 0, usageReported: 0 };
  const bridgeUsage = { prompt_tokens: 5000, completion_tokens: 900 };
  const r = await runOnce({
    models: [M('mock-model', PRICE, { mset: { inputs: { image: false } } })],
    plan: ({ n }) => (n === 1 ? tool('r1', 'read_file', { path: 'shot.png' }) : { text: 'final' }),
    run: {
      visionBridge: {
        config: { enabled: true, provider: 'mock', model: 'mock-vision' },
        // Sahte vizyon sağlayıcı: kanıt metni + KULLANIM döner (gerçek uç gibi).
        call: async () => {
          bridge.calls += 1;
          bridge.usageReported += 1;
          return { text: JSON.stringify({ fullText: 'KANIT-METNI', layout: [], entities: [], uncertainty: [] }), usage: bridgeUsage };
        },
        log: () => {},
      },
    },
  });
  all.push(r);
  assertReconciled('görüntü köprüsü (iki sohbet turu)', r, [
    ['köprü gerçekten çağrıldı ve kanıt üretildi', bridge.calls === 1 && String((lastTool(r, 'read_file') || {}).output || '').includes('<vision-evidence'), String(bridge.calls)],
  ]);
  const key = fp(tokensOf(bridgeUsage));
  measured.set('G-10', {
    kopruCagrisi: bridge.calls,
    bildirilenUsage: bridge.usageReported,
    defter: r.led.entries.filter((e) => fp(e.tokens) === key).length + r.led.usageEvents.filter((u) => fp(A.usageTokens(u)) === key).length,
  });
  fs.rmSync(path.join(ws, 'shot.png'), { force: true });
}

// ═══ 12) sohbet arama döngüsü (G-11): gateway → runLocalChatSearch ═════════
const chat = { fatura: 0, cost: 0, usage: 0, butce: false };
{
  const inv = await startInvoice(({ n }) => (n === 1 ? tool('x1', 'bash', { command: 'x' }) : { text: 'cevap' }));
  const cap = capture();
  const s = await A.runLocalChatSearch({
    provider: mkProvider(inv.base, MODELS, 'chat'),
    request: { model: 'mock-model', messages: [{ role: 'user', content: 'soru' }], nativeSearch: false },
    signal: null, emit: cap.emit, log: cap.log,
  });
  await inv.close();
  all.push({ inv, cap });
  const led = ledger(cap.events);
  check('sohbet araması: araç turu + final (2 çağrı; sohbette kabuk yok, araç çalıştırılmadı)', inv.lines.length === 2 && s.turns === 2 && !cap.events.some(([e]) => e === 'tool_result'), JSON.stringify({ turns: s.turns, lines: inv.lines.length }));
  const fn = read('providers/agent.js');
  const i = fn.indexOf('async function runLocalChatSearch(');
  const src = i >= 0 ? fn.slice(i, fn.indexOf('\n}\n', i)) : '';
  check('sohbet araması: işlev kaynaktan okundu', src.length > 1000, String(src.length));
  chat.fatura = inv.lines.length;
  chat.cost = led.costs.length;
  chat.usage = led.usageEvents.length;
  chat.butce = /budget/i.test(src) || led.costs.length > 0;
}

// ═══ 13) iptal: sekiz ön plan çocuk sürerken durdurma (G-4) ═════════════════
{
  const counts = new Map();
  let parentTurns = 0;
  const ctrl = new AbortController();
  const r = await runOnce({
    signal: ctrl.signal,
    request: { allow_subagents: true, chat_id: 'c1', run_id: 'r1' },
    beforeRun: (inv) => {
      (async () => {
        const t0 = Date.now();
        while (inv.lines.length < 17 && Date.now() - t0 < 10000) await sleep(10);
        await sleep(120);
        ctrl.abort();
      })();
    },
    plan: ({ n, body, tools }) => {
      const text = JSON.stringify(body.messages || []);
      // Çocuk rotası: `subagents` aracı sunulmadı (derinlik tavanı).
      if (!(Array.isArray(tools) && tools.includes('subagents'))) {
        const i = Number((/GOREV-(\d)/.exec(text) || [])[1]);
        counts.set(i, (counts.get(i) || 0) + 1);
        return counts.get(i) === 1 ? readA('c' + n) : { hang: true };
      }
      parentTurns += 1;
      return parentTurns === 1 ? { toolCalls: [4, 8].map((end, k) => ({
        id: 'sb' + k, name: 'subagents',
        args: { background: false, tasks: Array.from({ length: 4 }, (_, j) => ({ task: `GOREV-${end - 3 + j} işi yap`, title: 'T' + (end - 3 + j) })) },
      })) } : { text: 'üst final' };
    },
  });
  all.push(r);
  uncertain.pending += pendingMarks(r.cap.events);
  // C05: çocuk koşuların `spend_pending` kayıtları KENDİ kalıcı defterlerine
  // yazılır (çocuk olayları ana SSE'ye karışmaz). Kayıt gerçekten var mı?
  let childPending = 0;
  try {
    const root = path.join(ws, '.remona', 'runs');
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.isFile() && p.endsWith('.jsonl')) {
          for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
            if (line.includes('"type":"spend_pending"')) childPending += 1;
          }
        }
      }
    };
    walk(root);
  } catch { /* defter yoksa 0 */ }
  check('iptal: süren çocuk çağrıları için kalıcı defterde bekleme kaydı var', childPending === 8, `çocuk bekleme=${childPending}`);
  check('iptal: sekiz çocuğun ilk turu bitti, ikinci istekleri sürerken durdu', r.inv.lines.length === 17 && counts.size === 8 && !!r.summary && reason(r) === 'aborted', `satır=${r.inv.lines.length} çocuk=${counts.size} reason=${r.summary && reason(r)}`);
  check('iptal: tamamlanan dokuz çağrı defterde tek kez, kayıt fazlası yok', r.rec.once.length === 9 && r.rec.ledgerExtra === 0 && r.rec.missing.length === 0, JSON.stringify(r.rec));
  measured.set('G-4', { kopanAkis: uncertain.kopan, zamanAsimi: uncertain.zamanAsimi, iptaldeSurmakta: r.rec.uncertain, defterBeklemeKaydi: uncertain.pending + childPending, cocukDefterBekleme: childPending });
}

// ═══ 14) bütçe kapısı: tek koşu ve paralel çocuklar (G-2) ═══════════════════
{
  // En yüksek tek çağrı bedeli = bağlam penceresi × en pahalı oran (B03
  // rezervasyon üst sınırı, agent.js ile AYNI kaynak).
  const maxCall = A.maxCallCostUsd({ models: MODELS }, 'mock-model');
  // Tek koşu: kök kimliği + gerçekçi tavan (1,5 × en yüksek çağrı). İlk iki
  // çağrı sığar; üçüncü rezervasyon REDDEDİLİR ve HİÇ başlamaz.
  const B1 = 1.5 * maxCall;
  const r1 = await runOnce({ request: { run_id: 'r-tek', budget_usd: B1 }, plan: ({ n }) => (n <= 5 ? readA('c' + n) : { text: 'final' }) });
  all.push(r1);
  assertReconciled('tek koşu bütçesi', r1, [
    ['tavan aşılmadı, koşu doğal bitti', reason(r1) === 'finished' && r1.rec.ledgerTotal <= B1 + 1e-12, reason(r1)],
    ['aşım yok: defter toplamı tavanı aşmadı', r1.rec.ledgerTotal <= B1 + 1e-12, `defter=${usd(r1.rec.ledgerTotal)} tavan=${usd(B1)}`],
  ]);
  // Paralel: aynı üst turda İKİ subagents çağrısı (4'er görev) → 8 eşzamanlı
  // çocuk. Tavan 2,05 çağrılık: ana tur + iki çocuk rezervasyonu sığar,
  // üçüncü çocuk REDDEDİLİR (çağrı yapmadan). Sekiz çocuk artık 16,7× değil.
  const B2 = 2.05 * maxCall;
  const counts = new Map();
  let parentTurns = 0;
  const r2 = await runOnce({
    request: { allow_subagents: true, chat_id: 'c1', run_id: 'r1', budget_usd: B2 },
    plan: ({ n, body, tools }) => {
      const text = JSON.stringify(body.messages || []);
      // Çocuk rotası: `subagents` aracı sunulmadı (derinlik tavanı). Tek tur:
      // rezervasyon çekişmesini (kaç çocuk kabul edildi) ölçmek için yeterli.
      if (!(Array.isArray(tools) && tools.includes('subagents'))) {
        const i = Number((/GOREV-(\d)/.exec(text) || [])[1]);
        counts.set(i, (counts.get(i) || 0) + 1);
        return { text: 'RAPOR-' + i };
      }
      parentTurns += 1;
      return parentTurns === 1 ? { toolCalls: [4, 8].map((end, k) => ({
        id: 'sb' + k, name: 'subagents',
        args: { background: false, tasks: Array.from({ length: 4 }, (_, j) => ({ task: `GOREV-${end - 3 + j} işi yap`, title: 'T' + (end - 3 + j) })) },
      })) } : { text: 'üst final' };
    },
  });
  all.push(r2);
  assertReconciled('paralel 8 çocuk', r2, [
    ['8 çocuktan yalnız İKİSİ rezerve edilebildi; reddedilenler HİÇ çağrı yapmadı', counts.size === 2 && [...counts.values()].every((v) => v === 1), `çağrı=${r2.rec.billed} çocuk=${JSON.stringify([...counts.values()])}`],
    ['aşım yok: koşu tavanı aşmadan bitti', reason(r2) === 'finished' && r2.rec.ledgerTotal <= B2 + 1e-12, `${reason(r2)} defter=${usd(r2.rec.ledgerTotal)} tavan=${usd(B2)}`],
  ]);
  measured.set('G-2', {
    tekKosu: { cagri: r1.rec.billed, oran: ratio2(r1.rec.ledgerTotal, B1), reason: reason(r1) },
    paralel: { cagri: r2.rec.billed, oran: ratio2(r2.rec.ledgerTotal, B2), asimUsd: usd(r2.rec.ledgerTotal - B2), over: r2.led.costs.filter((x) => x.over === true).length, reason: reason(r2) },
  });
}

// ═══ 15) arka plan emülasyonu (G-3): üst biter, N bağımsız çocuk, sentez ═══
{
  // Tavan 2,05 × en yüksek çağrı: üst + iki çocuk sığar, üçüncü çocuk reddedilir.
  const maxCall = A.maxCallCostUsd({ models: [MODELS[0]] }, 'mock-model');
  const B = 2.05 * maxCall;
  // Ücret tek biçimli: her çağrı aynı tutar → sonuç istek sırasından bağımsız.
  const inv = await startInvoice(({ body }) => {
    const text = JSON.stringify(body.messages || []);
    // Çocuk: tek turda biter (rezervasyon çekişmesi ölçülür; çok turlu çocuk
    // davranışı budgetres-check'te sınanır).
    if (text.includes('ARKA-COCUK-')) return { text: 'C-SONUC' };
    if (Array.isArray(body.tools) && body.tools.some((t) => t.function && t.function.name === 'subagents')) {
      return { toolCalls: [{ id: 'sb', name: 'subagents', args: { tasks: [1, 2, 3].map((i) => ({ task: 'ARKA-COCUK-' + i, title: 'C' + i })) } }] };
    }
    return { text: 'sentez' };
  }, { uniform: true });
  const run = async (request) => {
    const cap = capture();
    const s = await A.runLocalAgent({ provider: mkProvider(inv.base, [MODELS[0]], 'chat'), request: { model: 'mock-model', workspace: ws, mode: 'full', ...request }, signal: null, emit: cap.emit, log: cap.log });
    return { s, cap, led: ledger(cap.events) };
  };
  // Üst koşu: bütçeyle başlar, `subagents` denetim çağrısında biter.
  const parent = await run({ task: 'paralel yap', allow_subagents: true, chat_id: 'c1', run_id: 'r1', budget_usd: B });
  const tasks = ((parent.cap.events.find(([e]) => e === 'subagents') || [null, { tasks: [] }])[1]).tasks;
  // Çocuklar: renderer her alt ajanı aynı genel bütçeyle AYRI koşu olarak,
  // eşzamanlı yollar (renderer/subagents.js spawn → runAgent). B03: `root_run_id`
  // verilirse çocuk AYNI kök defteri paylaşır (bugünkü renderer bu alanı
  // GÖNDERMİYOR — düzeltme docs/HARCAMA-YOLLARI.md'de raporlandı).
  const kids = await Promise.all(tasks.map((t, i) => run({
    task: t.task, mode: t.mode, chat_id: `c1#sub${i + 1}`, run_id: `r1:sub${i + 1}`,
    agent_kind: 'subagent', agent_parent: 'c1', budget_usd: B, root_run_id: 'r1',
  })));
  const syn = await run({ task: 'rapor', chat_id: 'c1', run_id: 'r2', budget_usd: B, root_run_id: 'r1' });
  await inv.close();
  const total = [parent, ...kids, syn].reduce((a, k) => a + (k.led.done && k.led.done.cost ? k.led.done.cost.usd : 0), 0);
  const invoice = inv.lines.reduce((a, l) => a + l.amountUsd, 0);
  check('arka plan: üst koşu devirde bitti, üç çocuk doğdu', parent.s.reason === 'subagents' && tasks.length === 3, `${parent.s.reason}/${tasks.length}`);
  check('arka plan: kök defter paylaşıldı — bir çocuk rezervasyon reddiyle HİÇ çağrı yapmadı, ikisi tamamlandı',
    kids.length === 3 && kids.filter((k) => k.s.reason === 'budget').length === 1
      && kids.filter((k) => k.s.reason === 'finished').length === 2
      && kids.filter((k) => k.s.reason === 'budget').every((k) => count(k, 'cost') === 0),
    kids.map((k) => `${k.s.reason}:${count(k, 'cost')}`).join(','));
  check('arka plan: defter toplamı faturaya eşit (kayıp/çift yok)', near(total, invoice), `fatura=${usd(invoice)} defter=${usd(total)}`);
  check('arka plan: aşım yok — toplam tavanı aşmadı', total <= B + 1e-12, `defter=${usd(total)} tavan=${usd(B)}`);
  measured.set('G-3', {
    kosu: 1 + kids.length + 1,
    cagri: inv.lines.length,
    oran: ratio2(total, B),
    cocukBasinaTur: kids.length ? Math.max(...kids.map((k) => count(k, 'cost'))) : 0,
    cocukReason: kids.map((k) => k.s.reason).sort().join(','),
  });
}

// ═══ 16) bilinmeyen / kısmi fiyat (G-14) ════════════════════════════════════
let priceGap = null;
{
  // Uygulama fiyatı bilmiyor; B03: tavan istenirse çağrı HİÇ başlamaz.
  const ru = await runOnce({
    models: [M('mock-noprice')], request: { run_id: 'r-noprice', budget_usd: 0.000001 },
    plan: ({ n }) => (n <= 2 ? readA('c' + n) : { text: 'bitti' }),
  });
  all.push(ru);
  check('bilinmeyen fiyat + tavan: çağrı HİÇ başlamadı', ru.rec.billed === 0 && reason(ru) === 'budget', `${ru.rec.billed}/${reason(ru)}`);
  check('bilinmeyen fiyat: priced=false, usd=0, token 0', ru.led.done.cost.priced === false && ru.led.done.cost.usd === 0 && ru.led.done.cost.tokens.total === 0, JSON.stringify(ru.led.done.cost));
  // Kısmi fiyat: dört orandan biri eksik → "en yüksek bedel" güvenilmez; tavan
  // varsa çağrı başlamaz (eksik alan 0 SAYILMAZ).
  const rp = await runOnce({
    models: [M('mock-partial', { in: 1 })], request: { run_id: 'r-partial', budget_usd: 0.000001 },
    plan: ({ n }) => (n <= 1 ? readA('c1') : { text: 'bitti' }),
  });
  all.push(rp);
  check('kısmi fiyat + tavan: çağrı HİÇ başlamadı (priced bayrağı true kalsa da)',
    rp.rec.billed === 0 && reason(rp) === 'budget' && rp.led.done.cost.usd === 0, `${rp.rec.billed}/${reason(rp)}`);
  priceGap = {
    bilinmeyen: {
      priced: ru.led.done.cost.priced, usd: ru.led.done.cost.usd, cagri: ru.rec.billed,
      buteUygun: reason(ru) !== 'finished', faturaUsd: usd(ru.rec.invoiceTotal),
      reason: ru.led.done.cost.priced_reason, kayit: ru.led.done.cost.priced ? 'priced' : 'unpriced',
    },
    kismi: {
      priced: rp.led.done.cost.priced, uyumsuz: rp.rec.mismatch.length,
      faturaUsd: usd(rp.rec.invoiceTotal), defterUsd: usd(rp.rec.ledgerTotal),
      reason: rp.led.done.cost.priced_reason, eksik: (rp.led.done.cost.missing || []).join('|'),
    },
    birimKayit: { priced: unitFacts.priced, reason: unitFacts.reason, eksik: unitFacts.missing.join('|'), surumVar: !!unitFacts.version, oranlar: [unitPriceRec.in, unitPriceRec.cached, unitPriceRec.write, unitPriceRec.out].join('|') },
  };
}

// ═══ 17) kalıcı koşu defteri (G-16): run-events ════════════════════════════
let persist = null;
let persistedText = '';
{
  const file = path.join(ws, '.remona', 'runs', 'c1', 'r-ledger.jsonl');
  const book = { emit: null };
  const r = await runOnce({
    request: { chat_id: 'c1', run_id: 'r-ledger' },
    plan: ({ n }) => (n <= 2 ? readA('c' + n) : { text: 'bitti' }),
    beforeRun: () => { book.emit = RUNEV.createLedger({ root: ws, chatId: 'c1', runId: 'r-ledger', file }).emit; },
    onEvent: (ev, payload) => { if (book.emit) book.emit(ev, payload); },
  });
  all.push(r);
  assertReconciled('kalıcı defter senaryosu (üç tur)', r);
  const rep = RUNEV.replay({ file });
  const types = {};
  for (const e of rep.events) types[e.type] = (types[e.type] || 0) + 1;
  const proj = RUNEV.project(rep.events);
  check('kalıcı defter: son cost kaydı defter toplamıyla aynı', types.cost === 3 && near(proj.meta.cost.usd, r.rec.ledgerTotal), JSON.stringify(proj.meta.cost));
  // C05: her cost satırı DELTA çağrı kimliği + fiyat sürümü taşır (G-16 kimlik).
  const costRows = rep.events.filter((e) => e.type === 'cost');
  const identRows = costRows.filter((e) => e.payload && e.payload.call
    && String(e.payload.call.requestId || '') && String(e.payload.call.provider_request_id || '')
    && String(e.payload.call.price_version || ''));
  check('kalıcı defter: üç cost satırı da çağrı kimliği + fiyat sürümü taşır', identRows.length === costRows.length && costRows.length === 3, `${identRows.length}/${costRows.length}`);
  check('kalıcı defter: meta.costCalls çağrı kimliklerini taşır', Array.isArray(proj.meta.costCalls) && proj.meta.costCalls.length === 3
    && proj.meta.costCalls.every((c) => c.requestId && c.price_version), JSON.stringify(proj.meta.costCalls));
  persist = {
    faturaliCagri: r.rec.billed,
    costSatiri: types.cost || 0,
    usageSatiri: types.usage || 0,
    kimlikliCostSatiri: identRows.length,
    metaCostCalls: Array.isArray(proj.meta.costCalls) ? proj.meta.costCalls.length : 0,
  };
  persistedText = rep.events.map((e) => JSON.stringify(e)).join('\n');
  try { fs.rmSync(file, { force: true }); } catch { /* yoksay */ }
}

// ═══ 18) sohbet başlığı (G-7): renderer/app.js aiTitleFor KAYNAKTAN ═════════
const app = read('renderer/app.js');
const sliceFrom = (src, start, end) => {
  const i = src.indexOf(start);
  if (i < 0) throw new Error('kaynak dilimi bulunamadı: ' + start);
  const j = src.indexOf(end, i);
  if (j < 0) throw new Error('kaynak dilimi kapanamadı: ' + start);
  return src.slice(i, j + end.length);
};
let titleGap = null;
{
  const iSys = app.indexOf('const TITLE_SYSTEM =');
  const src = (iSys < 0 ? '' : app.slice(iSys, app.indexOf('\n', iSys)))
    + '\n' + sliceFrom(app, 'function cleanChatTitle(', '\n  }\n')
    + '\n' + sliceFrom(app, 'async function aiTitleFor(', '\n  }\n');
  check('başlık: renderer işlevi kaynaktan okundu (TITLE_SYSTEM + cleanChatTitle + aiTitleFor)', src.length > 3000, String(src.length));
  const inv = await startInvoice(() => ({ json: true, text: 'Fatura uzlaşması' }));
  const chatT = { id: 'cT', title: 'yer tutucu', titleAuto: true, messages: [
    { role: 'user', content: 'faturayı uzlaştır' },
    { role: 'assistant', content: 'uzlaşmış görünüyor', meta: {} },
  ] };
  chatT.usageLog = [];
  let aiTitleFor = null;
  try {
    aiTitleFor = new Function('pFetch', 'PROV', 'pickModel', 'contentText', 'saveDebounced', 'renderChatList', 'renderChat', 'state', 'toast', 'providerOf',
      src + '\nreturn aiTitleFor;')(
      async (p, url, opts) => fetch(inv.base + url, opts),
      () => ({ split: () => ({ model: 'mock-model' }) }), () => 'mock-model',
      (ct) => (typeof ct === 'string' ? ct : ''), () => {}, () => {}, () => {}, { activeId: 'x' }, () => {}, () => ({}),
    );
  } catch (e) { check('başlık: işlev değerlendirildi', false, String(e.message || e)); }
  if (aiTitleFor) await aiTitleFor(chatT);
  await inv.close();
  all.push({ inv, cap: capture() });
  check('başlık: sahte uca bir akışsız istek gitti ve başlık yazıldı', inv.lines.length === 1 && inv.lines[0].kind === 'chat-json' && chatT.title === 'Fatura uzlaşması', `${inv.lines.length}/${inv.lines[0] && inv.lines[0].kind}/${chatT.title}`);
  titleGap = { fatura: inv.lines.length, usageLog: chatT.usageLog.length, metaUsage: chatT.messages[1].meta.usage, baslikYazildi: chatT.title === 'Fatura uzlaşması' };
}

// ═══ 19) istatistik defteri (G-15): renderer kullanım işleyicisi + stats.js ═
let statsGap = null;
{
  const pushSrc = sliceFrom(app, 'function pushUsage(', '\n  }\n');
  const syncSrc = sliceFrom(app, 'function syncUsageLog(', '\n  }\n');
  const coderSrc = sliceFrom(app, 'function coderUsageAll(', '\n  }\n');
  const caseSrc = sliceFrom(app, "case 'usage': {", 'break;').slice("case 'usage': {".length, -'break;'.length);
  const state = { chats: [] };
  const api = new Function('state', 'saveDebounced', pushSrc + '\n' + syncSrc + '\n' + coderSrc + '\nreturn { pushUsage, syncUsageLog, coderUsageAll };')(state, () => {});
  const chatS = { id: 'c1', title: 't', model: 'mock-model', messages: [] };
  const msg = { role: 'assistant', content: '', meta: {} };
  chatS.messages.push({ role: 'user', content: 'işi yap', ts: 1 }, msg);
  state.chats.push(chatS);
  const onUsage = new Function('j', 'msg', 'chat', 'pushUsage', 'scheduleCtxUsage', caseSrc);
  const r = await runOnce({
    request: { chat_id: 'c1', run_id: 'r1' },
    plan: ({ n }) => (n <= 2 ? readA('c' + n) : { text: 'bitti' }),
    onEvent: (ev, payload) => { if (ev === 'usage') onUsage(payload, msg, chatS, api.pushUsage, () => {}); },
  });
  all.push(r);
  assertReconciled('istatistik senaryosu (üç tur)', r);
  const priceOf = () => PRICE;
  const live = STATS.collectStats(state.chats, priceOf, api.coderUsageAll());
  api.syncUsageLog(chatS);
  const after = STATS.collectStats(state.chats, priceOf, api.coderUsageAll());
  check('istatistik: canlıda son tur İKİ KEZ sayıldı (mesaj + usageLog)', live.totals.messages === r.rec.billed + 1, `${live.totals.messages}/${r.rec.billed}`);
  statsGap = {
    faturaSatiri: r.rec.billed,
    canli: { kayit: live.totals.messages, tutarUsd: usd(live.totals.costUsd) },
    senkronSonrasi: { kayit: after.totals.messages, tutarUsd: usd(after.totals.costUsd) },
  };
}

// ═══ 20) kaynak okuması (Electron/DOM gerektiren yollar) ═══════════════════
let staticGap = null;
{
  // "Bu arada" sorusu: akışsız sohbet isteği, kullanım hiç okunmaz.
  const btw = sliceFrom(app, 'async function askBtwQuestion(', '\n  }\n');
  check('bu arada: işlev sohbet ucuna akışsız istek atıyor', /pFetch\(p, '\/v1\/chat\/completions'/.test(btw) && /stream: false/.test(btw), String(btw.length));
  // Sohbet modu (runChat): kullanım yalnız token olarak kaydedilir; bütçe yok.
  const runChat = sliceFrom(app, 'async function runChat(', 'async function runAgent(');
  check('sohbet modu: kullanım msg.meta.usage + usageLog\'a yazılıyor (USD yok)', /msg\.meta\.usage = j\.usage; pushUsage\(chat, Object\.assign\(\{\}, j\.usage, \{ _scope: 'chat' \}\)\)/.test(runChat));
  const gw = read('providers/gateway.js');
  const test = sliceFrom(gw, 'async function testModel(', '\n  }\n') + sliceFrom(gw, 'async function readFirstDelta(', '\n  }\n');
  staticGap = {
    G8: { usageOkunuyor: /usage/.test(btw), akissiz: /stream: false/.test(btw) },
    G11: { sohbetGovdesindeButce: (runChat.match(/budget/gi) || []).length, modelSinamaUsage: (test.match(/usage/g) || []).length },
    G17: { metaCostEziliyor: /if \(j\.cost && typeof j\.cost === 'object'\) \{\s*msg\.meta\.cost = \{/.test(app) },
  };
}

// ── ölçümleri sabitle ──────────────────────────────────────────────────────
measured.set('G-8', staticGap.G8);
measured.set('G-11', Object.assign({ aramaDongusu: { fatura: chat.fatura, costOlayi: chat.cost, usageOlayi: chat.usage, butceAlani: chat.butce } }, staticGap.G11));
measured.set('G-14', priceGap);
measured.set('G-15', statsGap);
measured.set('G-16', persist);
measured.set('G-17', staticGap.G17);
measured.set('G-7', titleGap);
{
  // G-1: hiçbir senaryoda gönderilen/alınan kimlik deftere taşınmadı mı?
  const lines = all.flatMap((x) => x.inv.lines);
  const events = all.flatMap((x) => x.cap.events);
  const ids = [...new Set(lines.map((l) => l.respId).filter(Boolean))];
  const carry = (text) => ids.some((id) => text.includes(id));
  measured.set('G-1', {
    gonderilenKimlik: lines.filter((l) => l.sentId != null).length,
    kimlikTasiyanKayit: events.filter(([, p]) => carry(JSON.stringify(p))).length + (carry(persistedText) ? 1 : 0),
    sunulanKimlik: ids.length,
  });
}

// ── temizlik ───────────────────────────────────────────────────────────────
for (let i = 0; i < 5; i++) { try { fs.rmSync(ws, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); break; } catch { await sleep(300); } }
for (let i = 0; i < 4; i++) { try { fs.rmSync(isoDir, { recursive: true, force: true }); break; } catch { await sleep(200); } }

// ── bilinen boşluklar: sabitle karşılaştır ──────────────────────────────────
const round = (v) => {
  if (typeof v === 'number') return Math.round(v * 1e9) / 1e9;
  if (Array.isArray(v)) return v.map(round);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, round(v[k])]));
  return v;
};
const same = (a, b) => JSON.stringify(round(a)) === JSON.stringify(round(b));
let gapFail = 0;
console.log('— bilinen boşluklar —');
for (const id of [...new Set([...Object.keys(KNOWN_GAPS), ...measured.keys()])].sort()) {
  const got = measured.get(id);
  const pinned = KNOWN_GAPS[id];
  const ok = got !== undefined && pinned !== undefined && same(got, pinned);
  if (!ok) gapFail++;
  const state = got === undefined ? 'ÖLÇÜLEMEDİ' : pinned === undefined ? 'SABİTSİZ' : 'DEĞİŞTİ';
  console.log(`  ${ok ? 'sabit' : state} ${id} ${GAP_NAMES[id] || ''}`);
  console.log(`      ölçülen=${JSON.stringify(got === undefined ? null : round(got))}`);
  if (!ok) console.log(`      sabit  =${JSON.stringify(pinned === undefined ? null : round(pinned))}`);
}
const unlisted = [...measured.keys()].filter((id) => !(id in KNOWN_GAPS));
check('bilinen boşluklar sabit (iki yönde değişim kapıyı düşürür)', gapFail === 0 && unlisted.length === 0, `değişen=${gapFail} sabitsiz=${JSON.stringify(unlisted)}`);

// ── rapor ──────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.pass);
console.log(`\n— harcama yolları kapısı — ${results.length - failed.length}/${results.length} geçti`);
for (const r of results) if (!r.pass) console.log('  FAIL ' + r.name + (r.extra ? ' — ' + r.extra : ''));
if (failed.length) { console.log(`\nFAIL ${failed.length} iddia düştü`); process.exitCode = 1; }
else console.log('\nPASS — uzlaşan yollar bire bir, bilinen boşluklar adıyla sabit');
setTimeout(() => process.exit(process.exitCode || 0), 250).unref();
