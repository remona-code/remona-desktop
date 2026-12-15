#!/usr/bin/env node
// reMona — "Durdur" düğmesi kontrolü (Electron'suz, deterministik).
//
// Durdur yolu üç katmanlıdır ve her katman bir sonrakine "iptal" demeli:
//   renderer  →  main ağ geçidi  →  sağlayıcı ucu
// Katmanlardan biri sessizce yutarsa düğme hiçbir şey yapmıyormuş gibi
// görünür. Bu betik iki kırılma noktasını sabitler:
//
//   A) renderer/sağlayıcı-istemcisi: gatewayFetch kendi zaman aşımı
//      denetleyicisini `signal` ile GEÇİYORSA çağıranın (runChat'in)
//      AbortController'ı hiçbir yere bağlanmaz → akış bitene kadar sürer.
//   B) ana süreç ağ geçidi: istemci akışı kapanınca yukarı akış isteği de
//      kapatılmalı; yoksa uç üretmeye devam eder (jeton/kota yanar).
//
// Kullanım: node tools/stop-check.mjs        (bitince PASS/FAIL)
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── A) renderer gatewayFetch ────────────────────────────────────────────────
// renderer/providers.js `window.RemonaProviders` altında çalışan bir IIFE; düz
// dosya yüklemek için yalnız `window` saati yeter.
globalThis.window = { RemonaMarkdown: { escapeHtml: (s) => String(s) }, remona: {} };
require(path.join(appDir, 'renderer', 'providers.js'));
const P = globalThis.window.RemonaProviders;
P.state.gateway = { base: 'http://127.0.0.1:9', token: 'tok' };

// Sahte fetch: verilen sinyali yakalar, iptal edilince AbortError ile reddeder.
function captureFetch() {
  const real = globalThis.fetch;
  const box = { opts: null };
  globalThis.fetch = (url, opts) => {
    box.opts = opts;
    return new Promise((_resolve, reject) => {
      if (opts.signal.aborted) { reject(abortError()); return; }
      opts.signal.addEventListener('abort', () => reject(abortError()));
    });
  };
  return { box, restore: () => { globalThis.fetch = real; } };
}
function abortError() {
  const e = new Error('aborted');
  e.name = 'AbortError';
  return e;
}

{
  // A1 + A2: Durdur → gerçek fetch sinyali iptal edilir ve istek AbortError
  // ile reddedilir (runChat bu adda "durdu" dalına geçer, hata göstermez).
  const { box, restore } = captureFetch();
  const outer = new AbortController();
  const pending = P.gatewayFetch('p1', '/v1/chat/completions', { method: 'POST', signal: outer.signal }, 0);
  outer.abort('kullanıcı durdurdu');
  let err = null;
  // Sinyal yutulursa istek hiç bitmez; kontrol askıda kalmak yerine
  // zaman aşımıyla düşsün (CI'da asılı kalmak, hızlı FAIL'dan kötüdür).
  try {
    await Promise.race([
      pending,
      sleep(500).then(() => { throw Object.assign(new Error('istek iptal edilmedi'), { name: 'NotAborted' }); }),
    ]);
  } catch (e) { err = e; }
  box.opts && box.opts.signal.aborted
    ? ok('A1 gatewayFetch: çağıranın iptali fetch sinyaline ulaşır')
    : bad('A1 gatewayFetch: çağıranın iptali fetch sinyaline ulaşır', 'fetch sinyali iptal edilmedi');
  err && err.name === 'AbortError'
    ? ok('A2 gatewayFetch: iptal AbortError olarak reddedilir', err.name)
    : bad('A2 gatewayFetch: iptal AbortError olarak reddedilir', err ? String(err.name) : 'reddedilmedi');
  restore();
}

{
  // A3: düğmeye basıldığı anda hâlihazırda iptal edilmiş sinyal — istek
  // açılmaz (fetch bile "anında iptal" görmeli).
  const { box, restore } = captureFetch();
  const dead = new AbortController();
  dead.abort();
  try {
    await Promise.race([
      P.gatewayFetch('p1', '/v1/agent/run', { signal: dead.signal }, 0),
      sleep(500).then(() => { throw new Error('istek iptal edilmedi'); }),
    ]);
  } catch { /* beklenen */ }
  box.opts && box.opts.signal.aborted
    ? ok('A3 gatewayFetch: önceden iptal edilmiş sinyal anında uygulanır')
    : bad('A3 gatewayFetch: önceden iptal edilmiş sinyal anında uygulanır', JSON.stringify(!!box.opts && box.opts.signal.aborted));
  restore();
}

{
  // A4: dış sinyal yokken zaman aşımı yolu eskisi gibi çalışır (Durdur
  // değişikliği zaman aşımını bozmamalı).
  const { box, restore } = captureFetch();
  let err = null;
  try { await P.gatewayFetch('p1', '/v1/providers', { method: 'GET' }, 5); } catch (e) { err = e; }
  box.opts && box.opts.signal && err
    ? ok('A4 gatewayFetch: dış sinyal yokken zaman aşımı iptal eder', err.name)
    : bad('A4 gatewayFetch: dış sinyal yokken zaman aşımı iptal eder', err ? String(err.name) : 'zaman aşımı çalışmadı');
  restore();
}

// ── B) ana süreç ağ geçidi: istemci kapanınca yukarı akış da kapanır ────────

// Yavaş akan sahte uç: "üretim" sürer, istemci gidince kapanır.
function startSlowUpstream() {
  const seen = { closed: false, chunks: 0 };
  const server = http.createServer((req, res) => {
    if (!String(req.url || '').includes('chat/completions')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"üretiliyor"}}]}\n\n');
    const t = setInterval(() => {
      seen.chunks++;
      res.write('data: {"choices":[{"delta":{"content":"."}}]}\n\n');
    }, 10);
    res.on('close', () => { seen.closed = true; clearInterval(t); });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      seen,
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => server.close(),
    }));
  });
}

async function run() {
  const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
  const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));

  const up = await startSlowUpstream();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-stop-check-'));
  const store = new ProviderStore({ dir, log: () => {} });
  const rec = store.create({ presetId: 'custom', name: 'Yavaş uç', baseUrl: `${up.url}/v1`, apiKey: 'sk-test' });
  if (!rec.ok) { bad('B kurulumu: sağlayıcı kaydı', rec.error); up.close(); fs.rmSync(dir, { recursive: true, force: true }); return; }

  const gw = createProviderGateway({ store, log: () => {} });
  const { base, token } = await gw.start();
  try {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/v1/p/${rec.provider.id}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'mock-1', stream: true, messages: [{ role: 'user', content: 'çok konuş' }] }),
      signal: ctrl.signal,
    });
    const reader = res.body.getReader();
    const first = await reader.read(); // ilk parça: akış başladı
    const firstText = new TextDecoder().decode(first.value || new Uint8Array());
    /üretiliyor/.test(firstText)
      ? ok('B1 ağ geçidi: akış yukarı akıştan birebir gelir')
      : bad('B1 ağ geçidi: akış yukarı akıştan birebir gelir', JSON.stringify(firstText.slice(0, 80)));
    await sleep(40); // "üretim" sürerken bekle
    up.seen.chunks > 0
      ? ok('B2 ağ geçidi: yukarı akış akış hâlinde üretiyor', up.seen.chunks + ' parça')
      : bad('B2 ağ geçidi: yukarı akış akış hâlinde üretiyor', 'parça gelmedi');

    ctrl.abort(); // kullanıcı "Durdur" dedi
    try { await reader.read(); } catch { /* beklenen */ }
    for (let i = 0; i < 30 && !up.seen.closed; i++) await sleep(10);
    up.seen.closed
      ? ok('B3 ağ geçidi: istemci kapanınca yukarı akış da kapanır')
      : bad('B3 ağ geçidi: istemci kapanınca yukarı akış da kapanır', 'yukarı akış hâlâ üretiyor: ' + up.seen.chunks + ' parça');
  } finally {
    await gw.stop();
    up.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
}

await run();

const failed = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '  ok  ' : ' FAIL '} ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
// Windows/Node kapanış yarışı: kapanmakta olan soket tutamaçları `process.exit`
// ile aynı anda kapanınca libuv UV_HANDLE_CLOSING iddiası düşüyor (bu, dondurulmuş
// temel ağaçta da görüldü — regresyon değil). Kısa gecikme kapanışların
// boşalmasına izin verir; sonuç kodu YİNE iddialardan gelir.
setTimeout(() => process.exit(failed.length ? 1 : 0), 150).unref();