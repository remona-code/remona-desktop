#!/usr/bin/env node
// providercompat-check.mjs — C12 "Sağlayıcı uyum matrisini çalıştır" kapısı.
//
// Plan kabul maddesi (REMONA-PLAN.md §11 C12):
//   "Üç bağlantı türünde akış, araç, iptal, görsel ve kota için destek durumu
//    görünür. Sessiz sağlayıcı geçişi olmaz."
//
// Kapsam (Electron'suz, canlı sağlayıcısız, yalnız loopback sahte uçlar):
//   1) SAF MATRİS — providers/provider-compat.js: 3 bağlantı türü (yerel ·
//      kendi anahtarı · hesap) × 5 yetenek (akış · araç · iptal · görsel ·
//      kota) ve 3 tel protokolü × 5 yetenek; hiçbir hücre boş değil.
//   2) KARAR — `check`: destek yok → ret; bilinmiyor → açık `bestEffort`
//      olmadan ret; partial ret değil (sınır görünür).
//   3) GERÇEK GEÇİT — üç protokolde akış ve araç çağrısı çalışır; istemci
//      iptali üst isteği kapatır; görsel, yetenekli modelde geçer,
//      vision:false modelde REDDEDİLİR; tools, toolCall:false modelde
//      REDDEDİLİR. Ret anında uca SIFIR istek gider ve BAŞKA sağlayıcıya
//      (casus uç) sıfır istek gider: sessiz geçiş yoktur.
//   4) GÖRÜNÜRLÜK — /v1/providers yanıtı her bağlantı için compat satırı ve
//      kota feed'ini taşır; yerel feed "none" (sıfır DEĞİL) görünür.
//   5) CLI — `remona providercompat --json` aynı matrisi okur.
//
// Kullanım: node tools/providercompat-check.mjs [--quiet]
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');

const PC = require(path.join(appDir, 'providers', 'provider-compat.js'));
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));

let pass = 0;
let fail = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) {
    pass += 1;
    if (!quiet) console.log('  PASS  ' + label + (detail === undefined ? '' : '  — ' + String(detail)));
    return;
  }
  fail += 1;
  failures.push(label + (detail === undefined ? '' : ' — ' + String(detail)));
  console.log('  FAIL  ' + label + (detail === undefined ? '' : ' — ' + String(detail)));
}
function section(name) { if (!quiet) console.log('\n— ' + name + ' —'); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── SAF KARAR: matris ─────────────────────────────────────────────────────

section('matris');
{
  const m = PC.matrix();
  ok(Array.isArray(m.kinds) && m.kinds.join(',') === 'local,own-key,account',
    'matris: tam üç bağlantı türü', JSON.stringify(m.kinds));
  ok(Array.isArray(m.capabilities) && m.capabilities.join(',') === 'stream,tools,cancel,vision,quota',
    'matris: tam beş yetenek', JSON.stringify(m.capabilities));
  let cells = 0;
  let bad = [];
  for (const kind of m.kinds) {
    for (const cap of m.capabilities) {
      const cell = m.table[kind] && m.table[kind][cap];
      cells += 1;
      if (!cell || PC.STATUSES.indexOf(cell.status) < 0 || !String(cell.reason || '').trim()) {
        bad.push(kind + '/' + cap + '=' + JSON.stringify(cell));
      }
    }
  }
  ok(cells === 15, 'matris: 3 tür × 5 yetenek = 15 hücre', String(cells));
  ok(bad.length === 0, 'matris: her hücrede durum + gerekçe (boş yok)', bad.join(' | '));

  let pCells = 0;
  let pBad = [];
  for (const proto of PC.PROTOCOLS) {
    for (const cap of PC.CAPABILITIES) {
      const cell = m.protocolTable && m.protocolTable[proto] && m.protocolTable[proto][cap];
      pCells += 1;
      if (!cell || PC.STATUSES.indexOf(cell.status) < 0 || !String(cell.reason || '').trim()) {
        pBad.push(proto + '/' + cap);
      }
    }
  }
  ok(pCells === 15 && pBad.length === 0, 'matris: protokol tablosu 3 × 5 dolu', pBad.join(' | '));
  ok(m.table.local.quota.status === 'none' && m.table.local.quota.reason.includes('sıfır'),
    'matris: yerel kota feed YOK — sıfır sayılmaz', JSON.stringify(m.table.local.quota));
  ok(m.table.account.quota.status === 'full', 'matris: hesap kotası görünür', JSON.stringify(m.table.account.quota));
}

// ── SAF KARAR: kayıt türü + açıklama ─────────────────────────────────────

section('karar');
{
  ok(PC.kindOf({ preset: 'local', kind: 'openai' }) === 'local'
    && PC.kindOf({ preset: 'remona-platform', platform: true }) === 'account'
    && PC.kindOf({ preset: 'custom', kind: 'openai' }) === 'own-key'
    && PC.kindOf({ preset: 'custom-messages', kind: 'anthropic' }) === 'own-key'
    && PC.kindOf({}) === '',
  'tür: ön ayar/platform → yerel · hesap · kendi anahtarı');
}

// ── SAHTE UÇLAR (yalnız loopback) ─────────────────────────────────────────
//
// Üç protokolün de SSE biçimi taklit edilir. Her istek `seen.requests`e
// yazılır; iptal testi `closed` sayacını okur. Sahte uçlar dosya/DB yazmaz.
function startMock({ label, models }) {
  const seen = { label, requests: [], closed: 0, aborted: 0 };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('aborted', () => { seen.aborted += 1; });
    res.on('close', () => { if (!res.writableEnded) seen.closed += 1; });
    req.on('end', () => {
      seen.requests.push({ url, method: req.method, headers: req.headers, body: raw });
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* boş */ }
      if (url === '/v1/models' || url === '/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: (models || []).map((id) => ({ id })) }));
        return;
      }
      if (url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        if (String(body.model || '') === 'slow-model') {
          // İlk parça gider, akış AÇIK kalır: iptal testi üst bağlantının
          // gerçekten kapandığını buradan ölçer.
          res.write('data: {"choices":[{"index":0,"delta":{"content":"yavaş"}}]}\n\n');
          return;
        }
        if (Array.isArray(body.tools) && body.tools.length) {
          res.end('data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"a.txt\\"}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
          return;
        }
        res.end('data: {"choices":[{"index":0,"delta":{"content":"merhaba"}}]}\n\ndata: [DONE]\n\n');
        return;
      }
      if (url === '/v1/messages') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (Array.isArray(body.tools) && body.tools.length) {
          res.end(
            'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-x","usage":{"input_tokens":7,"output_tokens":0}}}\n\n'
            + 'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"read_file","input":{}}}\n\n'
            + 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.txt\\"}"}}\n\n'
            + 'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":3}}\n\n'
            + 'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          );
          return;
        }
        res.end(
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-x","usage":{"input_tokens":7,"output_tokens":0}}}\n\n'
          + 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"merhaba"}}\n\n'
          + 'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n'
          + 'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        );
        return;
      }
      if (url === '/v1/responses') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (Array.isArray(body.tools) && body.tools.length) {
          res.end(
            'data: {"type":"response.output_item.added","item":{"id":"fc_1","type":"function_call","call_id":"call_1","name":"read_file"}}\n\n'
            + 'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"{\\"path\\":\\"a.txt\\"}"}\n\n'
            + 'data: {"type":"response.completed","response":{"output":[{"type":"function_call","call_id":"call_1","name":"read_file","arguments":"{\\"path\\":\\"a.txt\\"}"}],"usage":{"input_tokens":7,"output_tokens":3}}}\n\n',
          );
          return;
        }
        res.end(
          'data: {"type":"response.output_text.delta","delta":"merhaba"}\n\n'
          + 'data: {"type":"response.completed","response":{"usage":{"input_tokens":7,"output_tokens":3}}}\n\n',
        );
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
    });
  });
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      seen,
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => {
        for (const s of sockets) { try { s.destroy(); } catch { /* yoksun */ } }
        try { server.close(); } catch { /* yoksun */ }
      },
    }));
  });
}

const readSSE = async (res) => {
  const text = await res.text();
  return text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
};

async function run() {
  const openaiMock = await startMock({ label: 'openai', models: ['tool-model', 'text-model', 'vision-model', 'slow-model'] });
  const claudeMock = await startMock({ label: 'anthropic', models: ['claude-x'] });
  const responsesMock = await startMock({ label: 'responses', models: ['resp-x'] });
  const fallbackMock = await startMock({ label: 'fallback', models: ['baska-model'] });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-providercompat-'));
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-providercompat-ws-'));
  const store = new ProviderStore({ dir, log: () => {} });

  const mk = (presetId, name, baseUrl, key) => {
    const r = store.create({ presetId, name, baseUrl: baseUrl + '/v1', apiKey: key });
    if (!r || r.ok !== true) throw new Error('sağlayıcı kurulamadı: ' + name + ' — ' + (r && r.error));
    return r.provider.id;
  };
  const idOpenai = mk('custom', 'Mock OpenAI', openaiMock.url, 'sk-openai-1');
  const idClaude = mk('custom-messages', 'Mock Messages', claudeMock.url, 'sk-claude-1');
  const idResponses = mk('custom', 'Mock Responses', responsesMock.url, 'sk-resp-1');
  const idLocal = mk('local', 'Mock Yerel', openaiMock.url, '');
  const idFallback = mk('custom', 'Casus Yedek', fallbackMock.url, 'sk-fallback-1');

  store.setModels(idOpenai, [
    { id: 'tool-model', toolCall: true },
    { id: 'text-model', toolCall: false, vision: false },
    { id: 'vision-model', vision: true },
    { id: 'slow-model' },
  ]);
  store.setModels(idClaude, [{ id: 'claude-x', toolCall: true, vision: true }]);
  store.setModels(idResponses, [{ id: 'resp-x', protocol: 'responses', toolCall: true, vision: true }]);
  store.setModels(idLocal, [{ id: 'yerel-model' }]);
  store.setModels(idFallback, [{ id: 'baska-model' }]);

  const gw = createProviderGateway({ store, log: () => {} });
  const { base, token } = await gw.start();
  const call = (p, opts = {}) => fetch(base + p, {
    ...opts,
    headers: { Authorization: 'Bearer ' + (opts.token === undefined ? token : opts.token), 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });

  try {
    // ── GÖRÜNÜRLÜK: /v1/providers compat satırı + kota feed'i ─────────────
    section('görünürlük');
    const list = await (await call('/v1/providers')).json();
    const prov = (id) => (list.providers || []).find((p) => p.id === id) || {};
    const localView = prov(idLocal);
    const ownView = prov(idOpenai);
    ok(localView.compat && localView.compat.kind === 'local',
      '/v1/providers: yerel bağlantı compat satırı', JSON.stringify(localView.compat && localView.compat.kind));
    ok(localView.compat && localView.compat.cells.quota.status === 'none' && localView.compat.quotaFeed === 'none',
      'kota: yerel feed YOK olarak görünür (sıfır değil)', JSON.stringify(localView.compat && { q: localView.compat.cells.quota, feed: localView.compat.quotaFeed }));
    ok(ownView.compat && ownView.compat.cells.quota.status === 'partial' && ownView.compat.quotaFeed === 'usage',
      'kota: kendi anahtarı yalnız usage feed\'i gösterir', JSON.stringify(ownView.compat && { q: ownView.compat.cells.quota, feed: ownView.compat.quotaFeed }));
    ok(localView.compat && PC.CAPABILITIES.every((c) => localView.compat.cells[c] && localView.compat.cells[c].reason),
      'görünürlük: beş yeteneğin de gerekçesi taşınır');

    // ── ÜÇ PROTOKOLDE AKIŞ + ARAÇ ─────────────────────────────────────────
    section('protokoller');
    {
      const res = await call(`/v1/p/${idOpenai}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ model: 'tool-model', stream: true, messages: [{ role: 'user', content: 'selam' }] }),
      });
      const lines = await readSSE(res);
      ok(res.status === 200 && String(res.headers.get('content-type') || '').includes('text/event-stream')
        && lines.includes('[DONE]') && lines.some((l) => l.includes('merhaba')),
        'openai-chat: akış çalışır (SSE + [DONE])', 'HTTP ' + res.status + ' ' + JSON.stringify(lines).slice(0, 120));
    }
    {
      const before = openaiMock.seen.requests.length;
      const res = await call(`/v1/p/${idOpenai}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ model: 'tool-model', stream: true, tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }], messages: [{ role: 'user', content: 'oku' }] }),
      });
      const lines = await readSSE(res);
      const up = openaiMock.seen.requests[before];
      ok(res.status === 200 && lines.some((l) => l.includes('tool_calls') && l.includes('read_file')),
        'openai-chat: araç çağrısı akar', JSON.stringify(lines).slice(0, 160));
      ok(up && String(up.body).includes('"tools"'), 'openai-chat: tools uca ulaştı');
    }
    {
      const res = await call(`/v1/p/${idClaude}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ model: 'claude-x', stream: true, messages: [{ role: 'user', content: 'selam' }] }),
      });
      const lines = await readSSE(res);
      const up = claudeMock.seen.requests.find((r) => r.url === '/v1/messages');
      ok(res.status === 200 && lines.some((l) => l.includes('merhaba')) && up,
        'anthropic-messages: akış çevrilir', 'HTTP ' + res.status + ' ' + JSON.stringify(lines).slice(0, 120));
    }
    {
      // Sohbet geçidi Messages gövdesine `tools` çevirmez (anthropic.js notu):
      // araç isteği sessizce araçsız çalıştırılmaz — açık ret.
      const before = claudeMock.seen.requests.length;
      const res = await call(`/v1/p/${idClaude}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ model: 'claude-x', stream: true, tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }], messages: [{ role: 'user', content: 'oku' }] }),
      });
      const body = await res.json().catch(() => ({}));
      ok(res.status === 400 && body.error && body.error.code === 'capability_missing'
        && body.error.missing.includes('tools') && claudeMock.seen.requests.length === before,
        'anthropic-messages: sohbet geçidi tools taşımıyor → RED (sessiz düşme yok)',
        'HTTP ' + res.status + ' ' + JSON.stringify(body.error || {}).slice(0, 180));
    }
    {
      // Coder koşusu Messages isteğini KENDİ kurar (tools dahil): sahte uçta
      // gövdede tools görülmeli. Koşu ilk istekten sonra iptal edilir.
      const ws2 = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-providercompat-tools-'));
      const ctrl = new AbortController();
      const res = await call(`/v1/p/${idClaude}/v1/agent/run`, {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify({ model: 'claude-x', task: 'a.txt dosyasını oku', workspace: ws2, mode: 'full', run_id: 'run_c12_anthropic' }),
      });
      let toolsSeen = false;
      for (let i = 0; i < 120; i += 1) {
        const hit = claudeMock.seen.requests.find((r) => r.url === '/v1/messages' && String(r.body).includes('"tools"'));
        if (hit) { toolsSeen = true; break; }
        await sleep(50);
      }
      try { ctrl.abort(); } catch { /* yoksun */ }
      try { await res.body?.cancel(); } catch { /* yoksun */ }
      ok(res.status === 200 && String(res.headers.get('content-type') || '').includes('text/event-stream') && toolsSeen,
        'anthropic-messages: coder koşusu tools şemasını uca gönderdi', 'HTTP ' + res.status + ' toolsSeen=' + toolsSeen);
      try { fs.rmSync(ws2, { recursive: true, force: true }); } catch { /* yoksun */ }
    }
    {
      const res = await call(`/v1/p/${idResponses}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ model: 'resp-x', stream: true, messages: [{ role: 'user', content: 'selam' }] }),
      });
      const lines = await readSSE(res);
      const up = responsesMock.seen.requests.find((r) => r.url === '/v1/responses');
      ok(res.status === 200 && lines.some((l) => l.includes('merhaba')) && lines.includes('[DONE]') && up,
        'responses: akış çevrilir', 'HTTP ' + res.status + ' ' + JSON.stringify(lines).slice(0, 120));
    }
    {
      const res = await call(`/v1/p/${idResponses}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({ model: 'resp-x', stream: true, tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }], messages: [{ role: 'user', content: 'oku' }] }),
      });
      const lines = await readSSE(res);
      ok(res.status === 200 && lines.some((l) => l.includes('tool_calls') && l.includes('read_file')),
        'responses: function_call → tool_calls', JSON.stringify(lines).slice(0, 160));
    }

    // ── İPTAL: istemci abort edince üst bağlantı kapanır ──────────────────
    section('iptal');
    {
      const ctrl = new AbortController();
      const res = await call(`/v1/p/${idOpenai}/v1/chat/completions`, {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify({ model: 'slow-model', stream: true, messages: [{ role: 'user', content: 'yavaş' }] }),
      });
      ok(res.status === 200 && String(res.headers.get('content-type') || '').includes('text/event-stream'),
        'iptal: akış açıldı', 'HTTP ' + res.status);
      const reader = res.body.getReader();
      await reader.read();
      ctrl.abort();
      try { await reader.cancel(); } catch { /* zaten kapandı */ }
      let closed = false;
      for (let i = 0; i < 60; i += 1) {
        if (openaiMock.seen.closed > 0 || openaiMock.seen.aborted > 0) { closed = true; break; }
        await sleep(50);
      }
      ok(closed, 'iptal: istemci abort → üst istek kapandı (kaynak boşa çıktı)',
        'closed=' + openaiMock.seen.closed + ' aborted=' + openaiMock.seen.aborted);
    }

    // ── GÖRSEL: yetenekli geçer, vision:false REDDEDİLİR ──────────────────
    section('görsel');
    {
      const before = openaiMock.seen.requests.length;
      const res = await call(`/v1/p/${idOpenai}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({
          model: 'vision-model', stream: true,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'ne var?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }],
        }),
      });
      await readSSE(res);
      const up = openaiMock.seen.requests[before];
      ok(res.status === 200 && up && String(up.body).includes('image_url'),
        'görsel: yetenekli modelde istek uca geçti', 'HTTP ' + res.status);
    }
    {
      const before = openaiMock.seen.requests.length;
      const fbBefore = fallbackMock.seen.requests.length;
      const res = await call(`/v1/p/${idOpenai}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({
          model: 'text-model', stream: true,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'ne var?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }],
        }),
      });
      const body = await res.json().catch(() => ({}));
      ok(res.status === 400 && body.error && body.error.code === 'capability_missing'
        && Array.isArray(body.error.missing) && body.error.missing.includes('vision'),
        'görsel: vision:false modelde capability_missing ile RED', 'HTTP ' + res.status + ' ' + JSON.stringify(body).slice(0, 200));
      ok(openaiMock.seen.requests.length === before && fallbackMock.seen.requests.length === fbBefore,
        'görsel ret: uca SIFIR istek, başka sağlayıcıya SIFIR (sessiz geçiş yok)',
        'upstream=' + (openaiMock.seen.requests.length - before) + ' fallback=' + (fallbackMock.seen.requests.length - fbBefore));
    }
    {
      const before = responsesMock.seen.requests.length;
      const res = await call(`/v1/p/${idResponses}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({
          model: 'resp-x', stream: true,
          messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }],
        }),
      });
      const body = await res.json().catch(() => ({}));
      ok(res.status === 400 && body.error && body.error.code === 'capability_missing'
        && responsesMock.seen.requests.length === before,
        'görsel: Responses protokolü taşımıyor — RED (sessiz düşme yok)',
        'HTTP ' + res.status + ' ' + JSON.stringify(body).slice(0, 160));
    }

    // ── ARAÇ: toolCall:false REDDEDİLİR, uca sıfır istek ──────────────────
    section('araç reddi');
    {
      const before = openaiMock.seen.requests.length;
      const fbBefore = fallbackMock.seen.requests.length;
      const res = await call(`/v1/p/${idOpenai}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({
          model: 'text-model', stream: true,
          tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }],
          messages: [{ role: 'user', content: 'oku' }],
        }),
      });
      const body = await res.json().catch(() => ({}));
      ok(res.status === 400 && body.error && body.error.code === 'capability_missing'
        && body.error.missing.includes('tools') && /sessiz sağlayıcı\/model geçişi yapılmadı/.test(body.error.reason || ''),
        'araç: toolCall:false modelde RED + açık gerekçe', JSON.stringify(body.error || {}).slice(0, 240));
      ok(openaiMock.seen.requests.length === before && fallbackMock.seen.requests.length === fbBefore,
        'araç ret: uca SIFIR istek, yedek sağlayıcıya SIFIR (casus kanıtı)',
        'upstream=' + (openaiMock.seen.requests.length - before) + ' fallback=' + (fallbackMock.seen.requests.length - fbBefore));
    }
    {
      const before = openaiMock.seen.requests.length;
      const res = await call(`/v1/p/${idOpenai}/v1/agent/run`, {
        method: 'POST',
        body: JSON.stringify({ model: 'text-model', task: 'oku', workspace: wsDir, mode: 'full', run_id: 'run_c12_red' }),
      });
      const body = await res.json().catch(() => ({}));
      ok(res.status === 400 && String(res.headers.get('content-type') || '').includes('application/json')
        && body.error && body.error.code === 'capability_missing' && body.error.missing.includes('tools'),
        'coder koşusu: araçsız modelde SSE açılmadan RED', 'HTTP ' + res.status + ' ' + JSON.stringify(body).slice(0, 180));
      ok(openaiMock.seen.requests.length === before && !fs.existsSync(path.join(wsDir, '.remona')),
        'coder ret: model çağrısı ve defter yazımı SIFIR',
        'upstream=' + (openaiMock.seen.requests.length - before));
    }

    // ── BİLİNMEYEN: fail-closed + açık best_effort ────────────────────────
    section('bilinmeyen');
    {
      // Kayıt düzeyi açık "bilinmiyor" bildirimi (bugünkü depo alanlarıyla
      // taşınamayan gelecek kayıtlarını temsil eder): in-memory beyan.
      const unknownId = mk('custom', 'Mock Bilinmeyen', openaiMock.url, 'sk-unknown-1');
      store.setModels(unknownId, [{ id: 'bilinmeyen-model' }]);
      store.get(unknownId).compat = { tools: 'unknown' };
      const before = openaiMock.seen.requests.length;
      const res = await call(`/v1/p/${unknownId}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({
          model: 'bilinmeyen-model', stream: true, tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }],
          messages: [{ role: 'user', content: 'oku' }],
        }),
      });
      const body = await res.json().catch(() => ({}));
      ok(res.status === 400 && body.error && body.error.code === 'capability_missing'
        && Array.isArray(body.error.unknown) && body.error.unknown.includes('tools')
        && openaiMock.seen.requests.length === before,
        'bilinmeyen yetenek: fail-closed RED (uca istek yok)',
        'HTTP ' + res.status + ' ' + JSON.stringify(body.error || {}).slice(0, 200));

      const res2 = await call(`/v1/p/${unknownId}/v1/chat/completions`, {
        method: 'POST',
        body: JSON.stringify({
          model: 'bilinmeyen-model', stream: true, best_effort: true,
          tools: [{ type: 'function', function: { name: 'read_file', parameters: {} } }],
          messages: [{ role: 'user', content: 'oku' }],
        }),
      });
      ok(res2.status === 200 && openaiMock.seen.requests.length === before + 1,
        'bilinmeyen + açık best_effort:true → istek geçer (kullanıcı onayı görünür)',
        'HTTP ' + res2.status + ' upstream=' + (openaiMock.seen.requests.length - before));
    }

    // ── SAF KARAR (kayıt düzeyi) ─────────────────────────────────────────
    section('karar ayrıntısı');
    {
      const localP = store.get(idLocal);
      const local = PC.describe(localP, 'yerel-model');
      ok(local.kind === 'local' && local.cells.quota.status === 'none' && local.quotaFeed === 'none',
        'kayıt: yerel tür + kota feed yok', JSON.stringify({ kind: local.kind, quota: local.cells.quota, feed: local.quotaFeed }));

      const own = PC.describe(store.get(idOpenai), 'tool-model');
      ok(own.kind === 'own-key' && own.cells.quota.status === 'partial' && own.quotaFeed === 'usage',
        'kayıt: kendi anahtarı + usage feed', JSON.stringify({ kind: own.kind, quota: own.cells.quota, feed: own.quotaFeed }));

      const account = PC.describe({ preset: 'remona-platform', platform: true, kind: 'openai', vision: true }, 'remona-pro');
      ok(account.kind === 'account' && account.cells.quota.status === 'full' && account.quotaFeed === 'account',
        'kayıt: hesap + kota pencereleri', JSON.stringify({ kind: account.kind, quota: account.cells.quota, feed: account.quotaFeed }));

      const unknown = PC.describe({}, '');
      ok(PC.CAPABILITIES.every((c) => unknown.cells[c].status === 'unknown'),
        'kayıt: tanınmayan sağlayıcı → beşi de unknown (varsayılmaz)');

      const full = PC.check({ provider: { preset: 'remona-platform', platform: true, kind: 'openai', vision: true }, model: 'x', need: PC.CAPABILITIES });
      ok(full.ok === true && full.missing.length === 0 && full.unknown.length === 0,
        'check: destekli kayıtta tam ihtiyaç geçer');

      const noTools = PC.check({ provider: store.get(idOpenai), model: 'tool-model', need: ['tools'] });
      ok(noTools.ok === true && noTools.degraded.length === 0,
        'check: toolCall:true modelde araç geçer', JSON.stringify(noTools));

      const anti = PC.describe({ preset: 'custom-messages', kind: 'anthropic', vision: true }, { id: 'a', toolCall: true });
      ok(anti.protocol === 'anthropic-messages' && anti.cells.tools.status === 'partial',
        'protokol: Messages sohbet tools alanını taşımaz (partial)', JSON.stringify(anti.cells.tools));
      const antiStrict = PC.check({ provider: { preset: 'custom-messages', kind: 'anthropic' }, model: { id: 'a', toolCall: true }, need: ['tools'], requireFull: ['tools'] });
      ok(antiStrict.ok === false && antiStrict.missing.indexOf('tools') >= 0,
        'check: requireFull tools + partial → açık ret', JSON.stringify(antiStrict));

      const noVision = PC.check({ provider: store.get(idOpenai), model: 'text-model', need: ['vision'] });
      ok(noVision.ok === false && noVision.missing.indexOf('vision') >= 0 && noVision.code === 'capability_missing',
        'check: vision:false → missing + capability_missing', JSON.stringify(noVision));

      const unknownCheck = PC.check({ provider: {}, model: 'x', need: ['tools'] });
      ok(unknownCheck.ok === false && unknownCheck.unknown.indexOf('tools') >= 0,
        'check: bilinmeyen → fail-closed', JSON.stringify(unknownCheck));

      const best = PC.check({ provider: {}, model: 'x', need: ['tools'], bestEffort: true });
      ok(best.ok === true && best.unknown.indexOf('tools') >= 0,
        'check: bilinmeyen + bestEffort → geçer ama unknown görünür', JSON.stringify(best));

      const partial = PC.check({ provider: store.get(idOpenai), model: 'tool-model', need: ['quota'] });
      ok(partial.ok === true && partial.degraded.indexOf('quota') >= 0,
        'check: partial ret değil, sınır görünür', JSON.stringify(partial));

      const localQuota = PC.check({ provider: store.get(idLocal), model: 'yerel-model', need: ['quota'] });
      ok(localQuota.ok === false && localQuota.missing.indexOf('quota') >= 0,
        'check: yerel kota feed yok → missing (sıfır değil)', JSON.stringify(localQuota));

      const badCap = PC.check({ provider: {}, need: ['uçan-halı'] });
      ok(badCap.ok === false && badCap.unknown.indexOf('uçan-halı') >= 0,
        'check: tanınmayan yetenek adı → unknown fail-closed');

      const imgInput = PC.check({ provider: store.get(idOpenai), model: { id: 'm', mset: { inputs: { image: false } } }, need: ['vision'] });
      ok(imgInput.ok === false && imgInput.missing.indexOf('vision') >= 0,
        'check: mset.inputs.image:false → görsel reddedilir');

      const providerVision = PC.check({ provider: { preset: 'local', kind: 'openai', vision: false }, model: 'm', need: ['vision'] });
      ok(providerVision.ok === false && providerVision.missing.indexOf('vision') >= 0,
        'check: sağlayıcı vision:false → görsel reddedilir');
    }

    // ── TÜRETİM: gövdeden gerekli yetenekler ─────────────────────────────
    section('türetim');
    {
      const s = PC.deriveNeeds({ model: 'm', stream: true, messages: [{ role: 'user', content: 'x' }] });
      ok(s.stream === true && s.cancel === true && !s.tools && !s.vision,
        'deriveNeeds: stream → stream + cancel', JSON.stringify(s));
      const t = PC.deriveNeeds({ tools: [{ type: 'function', function: { name: 'x' } }] });
      ok(t.tools === true, 'deriveNeeds: tools dizisi → tools');
      const tc = PC.deriveNeeds({ tool_choice: 'auto' });
      ok(tc.tools === true, 'deriveNeeds: tool_choice → tools');
      const img = PC.deriveNeeds({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }] });
      ok(img.vision === true, 'deriveNeeds: image_url parçası → görsel');
      const imgs = PC.deriveNeeds({ images: ['data:image/png;base64,AA'] });
      ok(imgs.vision === true, 'deriveNeeds: body.images → görsel');
      const ab = PC.deriveNeeds({ messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64' } }] }] });
      ok(ab.vision === true, 'deriveNeeds: anthropic image bloğu → görsel');
      const plain = PC.deriveNeeds({ model: 'm', messages: [{ role: 'user', content: 'düz metin' }] });
      ok(Object.keys(plain).length === 0, 'deriveNeeds: düz metin → gereksinim yok', JSON.stringify(plain));
    }

    // ── CLI okuma yolu ───────────────────────────────────────────────────
    section('CLI');
    {
      const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-providercompat-cli-'));
      const r = spawnSync(process.execPath, [path.join(appDir, 'bin', 'remona.js'), 'providercompat', '--json'], {
        cwd: appDir,
        env: { ...process.env, REMONA_USER_DATA: cliDir, REMONA_SEED_DIR: cliDir, NO_COLOR: '1' },
        encoding: 'utf8',
        timeout: 20000,
      });
      let parsed = null;
      try { parsed = JSON.parse(String(r.stdout || '').trim().split('\n').filter(Boolean).pop()); } catch { parsed = null; }
      ok(r.status === 0 && parsed && parsed.matrix && parsed.matrix.kinds.length === 3
        && parsed.matrix.capabilities.length === 5,
        'CLI: providercompat --json matrisi okur', 'exit=' + r.status + ' ' + String(r.stdout || r.stderr || '').slice(0, 160));
      try { fs.rmSync(cliDir, { recursive: true, force: true }); } catch { /* yoksun */ }
    }
  } finally {
    await gw.stop();
    openaiMock.close();
    claudeMock.close();
    responsesMock.close();
    fallbackMock.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksun */ }
    try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch { /* yoksun */ }
  }
}

await run();

const total = pass + fail;
if (fail) {
  console.log('\nprovidercompat: FAIL · ' + pass + '/' + total + ' geçti');
  console.log('başarısız:\n  ' + failures.join('\n  '));
  process.exit(1);
}
console.log('\nprovidercompat: PASS · ' + pass + '/' + total + ' geçti');
