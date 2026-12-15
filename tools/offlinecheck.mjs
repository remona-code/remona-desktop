#!/usr/bin/env node
// D09 — ÇEVRİMDIŞI ÇALIŞMA PROFİLİ (offline, deterministik).
//
// NE ÖLÇER (plan §11 D09):
//   "Sistem düzeyinde desteklenen ortamda örnek görev boyunca haricî trafik
//    sıfırdır. Desteksiz modun sınırı açıkça yazılır."
//
//   1) Çevrimdışı profil + loopback sahte sağlayıcı: örnek görev (model turu +
//      yerel araç) tamamlanır. Casuslar (net.connect · http.request ·
//      https.request · dns.lookup · fetch) HARİCÎ çağrı sayısı SIFIR gösterir;
//      loopback çağrıları ayrı sayılır.
//   2) Loopback DIŞI sağlayıcı ucu: model çağrısı ve model listesi, DNS/bağlantı
//      denenmeden `external_endpoint` ile reddedilir (casus sıfır).
//   3) web_search / web_fetch / browser: `network_tool_blocked`; hiçbir fetch
//      yapılmaz (casus sıfır, sahte uç yalnız model turlarını görür).
//   4) Profil KAPALI: normal yol değişmez; sınır kararı haricî sahte ucu
//      "izinli" sayar (istek denenmez) ve loopback uçtan uca çalışır.
//   5) `capabilities()`: UYGULANAN ve UYGULANMAYAN (işletim sistemi düzeyi)
//      maddeleri listeler — sınır gizlenmez.
//   6) C06 (dışa aktarım politikası) ve C12 (yetenek matrisi) bu kapının
//      YANINDA hâlâ etkindir (offline mode onları gevşetmez).
//
// SINIR: yalnız loopback sahte uçlar; canlı sağlayıcı, Electron ve haricî ağ
// YOK. Tüm casuslar süreç içindedir; `external` sayacı sıfır kalmalıdır.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const APP = path.resolve(import.meta.dirname, '..');
const O = require(path.join(APP, 'providers', 'offline-mode.js'));

// ── ağ casusları ───────────────────────────────────────────────────────────
// Dört aile ayrı sayılır; her çağrının hedefi loopback / haricî / sahte /
// bilinmeyen olarak sınıflanır. `external` toplamı SIFIR olmalıdır.
const FAKE_HOSTS = new Set(['external-fake.test']);
const spyLog = [];
const SPY_NAMES = ['net.connect', 'net.createConnection', 'http.request', 'http.get', 'https.request', 'https.get', 'dns.lookup', 'dns.promises.lookup', 'fetch'];

function hostOfValue(v) {
  if (v == null) return '';
  if (typeof v === 'object') {
    if (typeof v.hostname === 'string') return v.hostname;
    if (typeof v.host === 'string') return v.host;
    if (typeof v.href === 'string') { try { return new URL(v.href).hostname; } catch { return ''; } }
    if (typeof v.url === 'string') { try { return new URL(v.url).hostname; } catch { return ''; } }
    return '';
  }
  const s = String(v).trim();
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) { try { return new URL(s).hostname; } catch { return ''; } }
  const br = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (br) return br[1];
  const hp = /^([^:/]+):\d+$/.exec(s);
  if (hp) return hp[1];
  return s;
}

function hostFromArgs(args) {
  const first = args && args[0];
  if (first && typeof first === 'object') {
    const h = hostOfValue(first);
    if (h) return h;
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return hostOfValue(first);
  if (typeof args[1] === 'string') return hostOfValue(args[1]);
  return '';
}

function classifyHost(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return 'unknown';
  if (O.isLoopbackHost(host)) return 'loopback';
  if (FAKE_HOSTS.has(host)) return 'fake';
  return 'external';
}

function note(spy, host) {
  const h = String(host || '').trim();
  spyLog.push({ spy, host: h, category: classifyHost(h) });
}

function countSpies() {
  const bySpy = {};
  for (const name of SPY_NAMES) bySpy[name] = { loopback: 0, external: 0, fake: 0, unknown: 0, total: 0 };
  const totals = { loopback: 0, external: 0, fake: 0, unknown: 0, total: 0 };
  for (const e of spyLog) {
    const b = bySpy[e.spy] || (bySpy[e.spy] = { loopback: 0, external: 0, fake: 0, unknown: 0, total: 0 });
    b[e.category] += 1;
    b.total += 1;
    totals[e.category] += 1;
    totals.total += 1;
  }
  return { bySpy, totals, entries: spyLog.slice() };
}

function clearSpies() { spyLog.length = 0; }

const originals = {
  netConnect: net.connect,
  netCreateConnection: net.createConnection,
  httpRequest: http.request,
  httpGet: http.get,
  httpsRequest: https.request,
  httpsGet: https.get,
  dnsLookup: dns.lookup,
  dnsPromisesLookup: dns.promises && dns.promises.lookup,
  fetch: globalThis.fetch,
};

function installSpies() {
  net.connect = function (...args) {
    note('net.connect', hostFromArgs(args));
    return originals.netConnect.apply(this, args);
  };
  net.createConnection = function (...args) {
    note('net.createConnection', hostFromArgs(args));
    return originals.netCreateConnection.apply(this, args);
  };
  http.request = function (...args) {
    note('http.request', hostFromArgs(args));
    return originals.httpRequest.apply(this, args);
  };
  http.get = function (...args) {
    note('http.get', hostFromArgs(args));
    return originals.httpGet.apply(this, args);
  };
  https.request = function (...args) {
    note('https.request', hostFromArgs(args));
    return originals.httpsRequest.apply(this, args);
  };
  https.get = function (...args) {
    note('https.get', hostFromArgs(args));
    return originals.httpsGet.apply(this, args);
  };
  dns.lookup = function (hostname, ...rest) {
    note('dns.lookup', hostname);
    return originals.dnsLookup.call(this, hostname, ...rest);
  };
  if (originals.dnsPromisesLookup) {
    dns.promises.lookup = function (hostname, ...rest) {
      note('dns.promises.lookup', hostname);
      return originals.dnsPromisesLookup.call(this, hostname, ...rest);
    };
  }
  globalThis.fetch = function (input, ...rest) {
    note('fetch', hostOfValue(input));
    return originals.fetch.call(this, input, ...rest);
  };
}

// ── ortam yalıtımı ─────────────────────────────────────────────────────────
// Kullanıcı evindeki beceri/MCP katmanları ölçüme karışmasın; profil yalnız
// senaryonun açıkça verdiği yapılandırmayla yürüsün.
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-offline-'));
const emptyHome = path.join(tmpRoot, 'home');
fs.mkdirSync(emptyHome, { recursive: true });
process.env.REMONA_SKILLS_HOME = emptyHome;
process.env.REMONA_SKILLS_DIR = path.join(emptyHome, 'skills');
process.env.REMONA_MCP_HOME = '';
delete process.env.REMONA_OFFLINE;
delete process.env.REMONA_OFFLINE_ALLOW_LOOPBACK;

installSpies();

const A = require(path.join(APP, 'providers', 'agent.js'));
const { ProviderStore } = require(path.join(APP, 'providers', 'store.js'));
const { createProviderGateway } = require(path.join(APP, 'providers', 'gateway.js'));

// ── sayım ──────────────────────────────────────────────────────────────────
let pass = 0;
let fail = 0;
const failures = [];
function check(label, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log('  ok  ' + label + (detail ? '  — ' + detail : ''));
  } else {
    fail += 1;
    failures.push(label);
    console.log('  FAIL ' + label + (detail ? '  — ' + detail : ''));
  }
}
function section(name) { console.log('\n── ' + name + ' ──'); }

const scenarioRows = [];
function row(name, decision, external, note = '') {
  scenarioRows.push({ name, decision, external, note });
}

// ── sahte loopback uç ──────────────────────────────────────────────────────
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';

// startFake — her istekte sıradaki adımı yazar. `step(i)`:
//   { toolCalls: [{id,name,args}] } | { text } | { raw }
function startFake(step) {
  return new Promise((resolve) => {
    const requests = [];
    let n = 0;
    const sockets = new Set();
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw); } catch { /* JSON değil */ }
        requests.push({ raw, body, url: req.url, headers: req.headers });
        const s = step(n++) || { text: 'bitti' };
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        if (Array.isArray(s.toolCalls) && s.toolCalls.length) {
          s.toolCalls.forEach((tc, i) => {
            res.write(sse({
              choices: [{
                index: 0,
                delta: {
                  tool_calls: [{
                    index: i,
                    id: tc.id || ('call_' + i),
                    function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) },
                  }],
                },
              }],
            }));
          });
          res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }));
        } else {
          res.write(sse({ choices: [{ index: 0, delta: { content: s.text || 'bitti' } }] }));
          res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
        }
        res.write(DONE);
        res.end();
      });
    });
    server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        requests,
        calls: () => n,
        close: () => new Promise((r) => {
          for (const s of sockets) { try { s.destroy(); } catch { /* yok */ } }
          server.close(r);
        }),
      });
    });
  });
}

function scenarioWs(name) {
  const ws = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
  return ws;
}

function providerFor(port, extra = {}) {
  return {
    id: 'mock',
    name: 'Mock',
    kind: 'openai',
    baseUrl: 'http://127.0.0.1:' + port,
    models: [{ id: 'mock-model', ctx: 128000, toolCall: true }],
    ...extra,
  };
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('zaman aşımı: ' + label)), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

// runAgent — gerçek ajan döngüsü (gateway yok), sahte loopback uca karşı.
async function runAgent(ws, provider, offline, extra = {}) {
  const events = [];
  const logs = [];
  let summary = null;
  let error = null;
  const request = {
    model: 'mock-model',
    task: 'örnek görev: yerel dosyayı oku',
    workspace: ws,
    mode: 'full',
    run_id: 'run-' + path.basename(ws) + '-' + Math.random().toString(36).slice(2, 6),
    chat_id: 'chat-' + path.basename(ws),
    full_access_ask: false,
    ...extra,
  };
  try {
    summary = await withTimeout(A.runLocalAgent({
      provider,
      request,
      signal: null,
      emit: (ev, payload) => events.push([ev, payload]),
      log: (m) => logs.push(String(m)),
      offline,
    }), 20000, 'runLocalAgent');
  } catch (e) {
    error = e;
  }
  return {
    events,
    logs,
    summary,
    error,
    toolResults: events.filter(([e]) => e === 'tool_result').map(([, p]) => p),
    done: (events.filter(([e]) => e === 'done').pop() || [])[1] || null,
  };
}

async function gatewayRequest(base, token, urlPath, body) {
  return fetch(base + urlPath, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
}

async function main() {
  if (!originals.fetch) {
    console.log('  FAIL Node global fetch yok — casus kurulamadı');
    process.exitCode = 1;
    return;
  }

  // ═══ 0) casus kurulumu: sayaçların gerçekten bağlı olduğunu kanıtla ════
  section('casus kurulumu');
  {
    check('casus: net.connect sarmalandı', net.connect !== originals.netConnect);
    check('casus: http.request sarmalandı', http.request !== originals.httpRequest);
    check('casus: https.request sarmalandı', https.request !== originals.httpsRequest);
    check('casus: fetch sarmalandı', globalThis.fetch !== originals.fetch);
    clearSpies();
    const looked = await new Promise((resolve) => {
      dns.lookup('127.0.0.1', (err, address) => resolve({ err, address }));
    });
    const ds = countSpies().bySpy['dns.lookup'];
    check('casus: dns.lookup loopback çağrısını yakaladı', !looked.err && ds.loopback === 1 && ds.external === 0,
      JSON.stringify({ address: looked.address, ds }));
    clearSpies();
  }

  // ═══ 1) saf kural: loopback kuralı ══════════════════════════════════════
  section('saf kural: loopback ve haricî uç');
  {
    const on = { enabled: true, allowLoopback: true };
    const allow = (u) => O.checkEndpoint(u, on);
    check('127.0.0.1 loopback kabul', allow('http://127.0.0.1:8080/v1').ok === true);
    check('127.0.0.0/8 loopback kabul', allow('http://127.9.8.7:8080').ok === true);
    check('localhost loopback kabul', allow('http://localhost:11434/v1').ok === true);
    check('::1 loopback kabul', allow('http://[::1]:8080/v1').ok === true);
    check('::ffff:127.0.0.1 loopback kabul', allow('http://[::ffff:127.0.0.1]:8080').ok === true);
    const ext = allow('https://api.example.com/v1');
    check('haricî uç reddedilir', ext.ok === false && ext.reason === 'external_endpoint', ext.reason);
    const ip = allow('http://192.0.2.10:8080/v1');
    check('haricî IP reddedilir', ip.ok === false && ip.reason === 'external_endpoint', ip.reason);
    const name = allow('http://127.0.0.1.example.com/v1');
    check('loopback’e çözünen yabancı AD reddedilir', name.ok === false && name.reason === 'external_endpoint', name.reason);
    const zero = allow('http://0.0.0.0:8080');
    check('0.0.0.0 loopback SAYILMAZ', zero.ok === false && zero.reason === 'external_endpoint', zero.reason);
    const bad = allow('dosya:///tmp/x');
    check('geçersiz protokol reddedilir', bad.ok === false && bad.reason === 'invalid_endpoint', bad.reason);
    const off = O.checkEndpoint('https://api.example.com/v1', { enabled: false });
    check('profil kapalıyken haricî uç engellenmez (karar)', off.ok === true && off.enforced === false);
    const strictLoop = O.checkEndpoint('http://127.0.0.1:8080', { enabled: true, allowLoopback: false });
    check('allowLoopback:false loopback’i de reddeder', strictLoop.ok === false && strictLoop.reason === 'loopback_not_allowed', strictLoop.reason);

    check('web_search ağ aracı', O.checkTool('web_search', on).ok === false
      && O.checkTool('web_search', on).reason === 'network_tool_blocked');
    check('browser ağ aracı', O.checkTool('browser', on).reason === 'network_tool_blocked');
    check('mcp__sunucu__araç ağ aracı', O.checkTool('mcp__github__search', on).reason === 'network_tool_blocked');
    check('read_file yerel araç serbest', O.checkTool('read_file', on).ok === true);
    check('profil kapalıyken web_search serbest', O.checkTool('web_search', { enabled: false }).ok === true);
    const badCfg = O.normalizeConfig('yanlış tip');
    check('bozuk profil güvenli tarafa düşer (açık)', badCfg.enabled === true && badCfg.error.length > 0, badCfg.error);
    const envOn = O.fromEnv({ REMONA_OFFLINE: '1' });
    check('ortam: REMONA_OFFLINE=1 profili açar', envOn.enabled === true && envOn.allowLoopback === true);
    check('ortam: anahtar yokken profil kapalı', O.fromEnv({}).enabled === false);
    const throwCfg = O.resolveConfig(() => { throw new Error('okunamadı'); });
    check('profil okuyucusu hata verirse güvenli taraf (açık)', throwCfg.enabled === true && /güvenli taraf/.test(throwCfg.error));
    row('saf kural', 'loopback izinli · haricî external_endpoint', 0);
  }

  // ═══ 2) senaryo a: çevrimdışı + loopback örnek görev ═══════════════════
  section('a) çevrimdışı profil + loopback sahte sağlayıcı: örnek görev');
  {
    const ws = scenarioWs('a');
    const SENTINEL = 'YEREL_ICERIK_' + Math.random().toString(36).slice(2, 8);
    fs.writeFileSync(path.join(ws, 'src', 'a.txt'), SENTINEL + '\n', 'utf8');
    const fake = await startFake((i) => (i === 0
      ? { toolCalls: [{ id: 'c1', name: 'read_file', args: { path: 'src/a.txt' } }] }
      : { text: 'örnek görev tamam' }));
    clearSpies();
    const res = await runAgent(ws, providerFor(fake.port), { enabled: true, allowLoopback: true });
    const spies = countSpies();
    check('a: örnek görev tamamlandı', res.error === null && res.summary && res.summary.reason === 'finished',
      res.error ? String(res.error.message) : JSON.stringify(res.summary || {}).slice(0, 120));
    check('a: yerel araç çalıştı ve içerik döndü', res.toolResults.length === 1
      && res.toolResults[0].is_error !== true && String(res.toolResults[0].output || '').includes(SENTINEL));
    check('a: sahte uç iki model turu gördü', fake.calls() === 2, 'çağrı=' + fake.calls());
    check('a: HARİCÎ çağrı sıfır', spies.totals.external === 0, JSON.stringify(spies.totals));
    check('a: loopback çağrıları ayrıca sayıldı', spies.totals.loopback > 0, JSON.stringify(spies.bySpy['fetch']));
    check('a: bilinmeyen hedef yok', spies.totals.unknown === 0, JSON.stringify(spies.totals));
    row('a) çevrimdışı + loopback sağlayıcı', 'örnek görev tamam · loopback izinli', spies.totals.external);

    // a2) aynı profil, ağ geçidi proxy yolu (UI/CLI sözleşmesi).
    const dir = path.join(tmpRoot, 'a-store');
    const store = new ProviderStore({ dir, log: () => {} });
    const created = store.create({ presetId: 'custom', name: 'Mock Loopback', baseUrl: 'http://127.0.0.1:' + fake.port, apiKey: 'sk-offline-test' });
    if (!created.ok) {
      check('a2: loopback sağlayıcı kaydı oluştu', false, created.error);
    } else {
      const gw = createProviderGateway({ store, log: () => {}, offlineProfile: { enabled: true, allowLoopback: true } });
      const info = await gw.start();
      clearSpies();
      const before = fake.calls();
      const r = await gatewayRequest(info.base, info.token, '/v1/p/' + created.provider.id + '/v1/chat/completions', {
        model: 'mock-model',
        messages: [{ role: 'user', content: 'ping' }],
        stream: false,
      });
      const text = await r.text();
      const s2 = countSpies();
      check('a2: loopback sağlayıcı geçitten geçti', r.status === 200 && /bitti|data:/.test(text), 'HTTP ' + r.status);
      check('a2: sahte uç en az bir istek gördü', fake.calls() > before, 'çağrı=' + fake.calls());
      check('a2: ağ geçidi yolunda HARİCÎ çağrı sıfır', s2.totals.external === 0, JSON.stringify(s2.totals));
      row('a2) ağ geçidi proxy + loopback', 'HTTP 200 · izinli', s2.totals.external);
      await gw.stop();
    }
    await fake.close();
  }

  // ═══ 3) senaryo b: haricî uç çağrıdan ÖNCE reddedilir ═══════════════════
  section('b) haricî sağlayıcı ucu: çağrıdan önce ret');
  {
    const ws = scenarioWs('b');
    const fake = await startFake(() => ({ text: 'bu uç GÖRÜLMEMELİ' }));
    clearSpies();
    const res = await runAgent(ws, providerFor(fake.port, { baseUrl: 'http://192.0.2.10:9' }), { enabled: true });
    const spies = countSpies();
    check('b: koşu offline_refusal ile durdu', res.error != null && res.error.offline_refusal === 'external_endpoint',
      res.error ? String(res.error.offline_refusal || res.error.message) : 'hata yok');
    check('b: sahte uca hiç gidilmedi', fake.calls() === 0, 'çağrı=' + fake.calls());
    check('b: HARİCÎ çağrı sıfır', spies.totals.external === 0, JSON.stringify(spies.totals));
    row('b) haricî uç (ajan)', 'external_endpoint · çağrı yok', spies.totals.external);

    const dir = path.join(tmpRoot, 'b-store');
    const store = new ProviderStore({ dir, log: () => {} });
    const created = store.create({ presetId: 'custom', name: 'Mock External', baseUrl: 'https://192.0.2.10:9', apiKey: 'sk-offline-test' });
    if (!created.ok) {
      check('b2: haricî sağlayıcı kaydı oluştu', false, created.error);
    } else {
      const gw = createProviderGateway({ store, log: () => {}, offlineProfile: { enabled: true } });
      const info = await gw.start();
      clearSpies();
      const r = await gatewayRequest(info.base, info.token, '/v1/p/' + created.provider.id + '/v1/chat/completions', {
        model: 'm', messages: [{ role: 'user', content: 'ping' }],
      });
      const body = await r.json().catch(() => ({}));
      const s2 = countSpies();
      check('b2: geçit 403 + offline_refused döndü', r.status === 403
        && body.error && body.error.code === 'offline_refused' && body.error.reason === 'external_endpoint',
        'HTTP ' + r.status + ' ' + JSON.stringify(body.error || {}).slice(0, 140));
      check('b2: HARİCÎ çağrı sıfır', s2.totals.external === 0, JSON.stringify(s2.totals));
      clearSpies();
      const mres = await gatewayRequest(info.base, info.token, '/v1/providers/models', { id: created.provider.id });
      const mbody = await mres.json().catch(() => ({}));
      const s3 = countSpies();
      check('b3: model listesi de offline_refused', mres.status === 200 && mbody.ok === false && mbody.offline_refused === true,
        JSON.stringify(mbody).slice(0, 160));
      check('b3: HARİCÎ çağrı sıfır', s3.totals.external === 0, JSON.stringify(s3.totals));
      row('b2/b3) haricî uç (geçit + model listesi)', 'offline_refused · çağrı yok', s2.totals.external + s3.totals.external);
      await gw.stop();
    }
    await fake.close();
  }

  // ═══ 4) senaryo c: ağ araçları engelli, fetch yok ═══════════════════════
  section('c) web_search / browser: network_tool_blocked');
  {
    const ws = scenarioWs('c');
    const fake = await startFake((i) => (i === 0
      ? {
        toolCalls: [
          { id: 'c1', name: 'web_search', args: { query: 'gizli arama' } },
          { id: 'c2', name: 'browser', args: { action: 'state' } },
          { id: 'c3', name: 'web_fetch', args: { url: 'https://example.com' } },
        ],
      }
      : { text: 'yerel araçlarla devam' }));
    clearSpies();
    const res = await runAgent(ws, providerFor(fake.port), { enabled: true });
    const spies = countSpies();
    const blocked = res.toolResults.filter((t) => t.is_error === true && /network_tool_blocked/.test(String(t.output || '')));
    check('c: üç ağ aracı da engellendi', res.toolResults.length === 3 && blocked.length === 3,
      'araç=' + res.toolResults.length + ' engel=' + blocked.length);
    check('c: araç sonucu gerekçeyi taşır', blocked.every((t) => /Çevrimdışı profil:/.test(String(t.output || ''))));
    check('c: sahte uç yalnız model turlarını gördü (fetch yok)', fake.calls() === 2, 'çağrı=' + fake.calls());
    check('c: HARİCÎ çağrı sıfır', spies.totals.external === 0, JSON.stringify(spies.totals));

    const direct = await A.executeTool('web_search', { query: 'x' }, {
      mode: 'full', allowed: new Set(['web_search']), offline: { enabled: true },
    });
    check('c: doğrudan yürütücü çağrısı da engelli', direct.isError === true
      && /network_tool_blocked/.test(String(direct.output || '')));
    row('c) web_search · browser · web_fetch', 'network_tool_blocked · yürütülmedi', spies.totals.external);
    await fake.close();
  }

  // ═══ 5) senaryo d: profil KAPALI → normal yol değişmez ══════════════════
  section('d) profil kapalı: normal yol');
  {
    const ws = scenarioWs('d');
    const fake = await startFake(() => ({ text: 'normal yol' }));
    const dir = path.join(tmpRoot, 'd-store');
    const store = new ProviderStore({ dir, log: () => {} });
    const created = store.create({ presetId: 'custom', name: 'Mock Normal', baseUrl: 'http://127.0.0.1:' + fake.port, apiKey: 'sk-offline-test' });
    if (!created.ok) {
      check('d: sağlayıcı kaydı oluştu', false, created.error);
    } else {
      const gw = createProviderGateway({ store, log: () => {}, offlineProfile: { enabled: false } });
      const info = await gw.start();
      clearSpies();
      const r = await gatewayRequest(info.base, info.token, '/v1/p/' + created.provider.id + '/v1/chat/completions', {
        model: 'mock-model', messages: [{ role: 'user', content: 'ping' }],
      });
      await r.text();
      const s = countSpies();
      check('d: loopback normal yolda çalışır', r.status === 200, 'HTTP ' + r.status);
      check('d: HARİCÎ çağrı sıfır (yalnız loopback)', s.totals.external === 0, JSON.stringify(s.totals));
      const agentRes = await runAgent(ws, providerFor(fake.port), { enabled: false });
      check('d: ajan döngüsü de normal çalışır', agentRes.error === null && agentRes.summary && agentRes.summary.reason === 'finished',
        agentRes.error ? String(agentRes.error.message) : 'tamam');
      await gw.stop();
    }
    const boundary = O.checkEndpoint('https://external-fake.test/v1', { enabled: false });
    check('d: sınır kararı haricî sahte ucu "izinli" sayar (istek denenmez)',
      boundary.ok === true && boundary.enforced === false, boundary.reason || 'enforced=false');
    row('d) profil kapalı', 'normal yol · haricî sahte uç sınırda izinli', 0, 'istek denenmedi; gerçek ağ yok');
    await fake.close();
  }

  // ═══ 6) senaryo e: yetenek bildirimi ════════════════════════════════════
  section('e) capabilities(): uygulanan / uygulanmayan');
  {
    const caps = O.capabilities({ enabled: true, allowLoopback: true });
    const enforcedIds = caps.enforced.map((x) => x.id);
    const notIds = caps.notEnforced.map((x) => x.id);
    check('e: uygulananlar: uç + ağ araçları + MCP', ['provider_endpoint', 'network_tools', 'mcp_tools'].every((id) => enforcedIds.includes(id)),
      enforcedIds.join(','));
    check('e: ağ araç listesi web_search/browser taşır', caps.enforced.find((x) => x.id === 'network_tools').tools.includes('web_search')
      && caps.enforced.find((x) => x.id === 'network_tools').tools.includes('browser'));
    check('e: UYGULANMAYAN işletim sistemi maddeleri açık', ['os_firewall', 'dns_isolation', 'subprocess_network', 'loopback_provider_uplink'].every((id) => notIds.includes(id)),
      notIds.join(','));
    check('e: her uygulanmayan madde gerekçeli', caps.notEnforced.every((x) => String(x.why || '').length > 20));
    check('e: not metni "işletim sistemi" sınırını yazar', /işletim sistemi/i.test(caps.note) && /garanti etmez/i.test(caps.note));
    check('e: profil durumu bildirime yansır', O.capabilities({ enabled: false }).config.enabled === false
      && caps.config.enabled === true);
    row('e) capabilities()', 'uygulanan 3 · uygulanmayan 5 (OS düzeyi)', 0);
  }

  // ═══ 7) senaryo f: C06 / C12 yan yana etkin ═════════════════════════════
  section('f) C06 / C12 bu kapının yanında');
  {
    // C06: sağlayıcı allowlist dışı → model çağrısı SIFIR (offline açıkken de).
    const ws = scenarioWs('f-c06');
    fs.writeFileSync(path.join(ws, '.remona', 'outbound.json'), JSON.stringify({ providers: ['baska'] }), 'utf8');
    const fake = await startFake(() => ({ text: 'görülmemeli' }));
    clearSpies();
    const res = await runAgent(ws, providerFor(fake.port, { id: 'mock' }), { enabled: true });
    const s = countSpies();
    const errEv = res.events.filter(([e]) => e === 'error').pop();
    check('f: C06 dışa aktarım reddi hâlâ etkin', res.summary && res.summary.reason === 'blocked'
      && errEv && errEv[1] && errEv[1].outbound_refusal === 'provider_not_allowed',
      res.summary ? String(res.summary.reason) + ' · ' + JSON.stringify(errEv ? errEv[1].outbound_refusal : '').slice(0, 60) : 'özet yok');
    check('f: C06 rettinde sahte uca çağrı yok', fake.calls() === 0, 'çağrı=' + fake.calls());
    check('f: C06 rettinde HARİCÎ çağrı sıfır', s.totals.external === 0, JSON.stringify(s.totals));

    // C12: araç çağıramayan model → koşu başlamaz (capability_missing).
    const dir = path.join(tmpRoot, 'f-c12-store');
    const store = new ProviderStore({ dir, log: () => {} });
    const created = store.create({ presetId: 'custom', name: 'Mock No Tools', baseUrl: 'http://127.0.0.1:' + fake.port, apiKey: 'sk-offline-test' });
    if (!created.ok) {
      check('f: C12 sağlayıcı kaydı oluştu', false, created.error);
    } else {
      store.setModels(created.provider.id, [{ id: 'm-no-tools', toolCall: false }]);
      const gw = createProviderGateway({ store, log: () => {}, offlineProfile: { enabled: true } });
      const info = await gw.start();
      clearSpies();
      const before = fake.calls();
      const r = await gatewayRequest(info.base, info.token, '/v1/p/' + created.provider.id + '/v1/agent/run', {
        model: 'm-no-tools', task: 'x', workspace: ws, mode: 'full', stream: true,
      });
      const body = await r.json().catch(() => ({}));
      const s2 = countSpies();
      check('f: C12 yetenek reddi hâlâ etkin', r.status === 400 && body.error && body.error.code === 'capability_missing',
        'HTTP ' + r.status + ' ' + JSON.stringify(body.error || {}).slice(0, 140));
      check('f: C12 rettinde model çağrısı yok', fake.calls() === before, 'çağrı=' + fake.calls());
      check('f: C12 rettinde HARİCÎ çağrı sıfır', s2.totals.external === 0, JSON.stringify(s2.totals));
      await gw.stop();
    }
    row('f) C06 + C12 yan yana', 'C06 outbound_refusal · C12 capability_missing', 0);
    await fake.close();
  }

  // ── özet ────────────────────────────────────────────────────────────────
  console.log('\nSenaryo tablosu (senaryo → karar → haricî casus):');
  for (const r of scenarioRows) {
    console.log('  ' + r.name + ' → ' + r.decision + ' → external=' + r.external + (r.note ? ' (' + r.note + ')' : ''));
  }
  const last = countSpies();
  console.log('\nCasus son durumu: ' + JSON.stringify(last.totals));
  for (const name of SPY_NAMES) {
    const b = last.bySpy[name];
    if (b.total) console.log('  ' + name + ': loopback=' + b.loopback + ' external=' + b.external + ' fake=' + b.fake + ' unknown=' + b.unknown);
  }
  console.log('\n=== offline-check === ' + pass + '/' + (pass + fail) + ' geçti');
  if (fail) {
    console.log('FAIL: ' + failures.join(' | '));
    process.exit(1);
  }
  // Açık kalan yardımcı tutamaç (ör. başarısız senaryoda kapanmayan dinleyici)
  // süreci asılı bırakmasın: rapor yazıldıktan sonra temiz çıkış.
  process.exit(0);
}

main().catch((e) => {
  console.error('offline-check beklenmeyen hata: ' + String((e && e.stack) || e));
  process.exit(1);
});
