#!/usr/bin/env node
// C06 — dışa giden bağlam kapısı (ÇEVRİMDIŞI, bağımlılıksız).
//
// NE ÖLÇER (kabul: "Proje politikasına uymayan dosya, eklenti veya sağlayıcıya
// aktarım sahte uçta sıfırdır. İstisna süreli ve görünürdür."):
//   1) Politikaya uyan çalışma alanı dosyası GERÇEK model döngüsünden geçer ve
//      benzersiz sentinel'i sahte ucun yakaladığı gövdede GÖRÜNÜR.
//   2) Çalışma alanı dışındaki dosya ve `.env` benzeri sır dosyası REDDEDİLİR;
//      sentinel'leri HİÇBİR yakalanan gövdede (bayt düzeyinde) YOKTUR. `.env`
//      aracın kendi kapısından okunur (tool_result olayında sentinel görünür),
//      yani kanıt "dosya okunmadı" değil "dışa aktarım kapısı sildi"dir.
//   3) Politikada izinli olmayan eklenti/MCP kaynağı reddedilir; kaynak metni
//      gövdeye girmez.
//   4) Sağlayıcı allowlist'te değilse uca SIFIR çağrı gider.
//   5) Etkin istisna izin verir ve bitişiyle görünür; süresi geçmiş istisna
//      ETKİSİZDİR ve "expired" olarak raporlanır.
//   6) strict modda tek ret çağrıyı durdurur; gerekçe politikayı ve öğeyi taşır.
//   7) Rapor policyVersion taşır, ret gerekçeleri doludur.
//   8) Uçtan uca: `remona ask` deftere `outbound` olayı yazar; `remona outbound
//      <runId> --json` aynı politikayı/sağlayıcıyı/retleri okur.
//
// SINIR: yalnız loopback sahte uç; canlı sağlayıcı, Electron, ağ YOK.
// Sahte uç bu süreçte yaşar — alt süreç yalnız CLI okuma yolu için açılır.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(APP, 'package.json'));
const A = require(path.join(APP, 'providers', 'agent.js'));
const O = require(path.join(APP, 'providers', 'outbound.js'));
const RE = require(path.join(APP, 'providers', 'run-events.js'));
const { ProviderStore } = require(path.join(APP, 'providers', 'store.js'));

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

const rand = (p) => p + Math.random().toString(36).slice(2, 10).toUpperCase();
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-outbound-'));
// Beceri kökleri: kullanıcı evindeki gerçek beceriler bu kapının ölçümüne
// karışmasın (kısıtlı veri politikasında hepsi "çalışma alanı dışı" sayılır).
const emptyHome = path.join(tmpRoot, 'home');
fs.mkdirSync(emptyHome, { recursive: true });
process.env.REMONA_SKILLS_HOME = emptyHome;
process.env.REMONA_SKILLS_DIR = path.join(emptyHome, 'skills');

// ── sahte uç ────────────────────────────────────────────────────────────────

const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';

// startFake — her istekte gövdeyi KAYDEDER, sıradaki adımı yazar.
// step(i) → { toolCalls:[{id,name,args}] } ya da { text }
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
        try { body = JSON.parse(raw); } catch { /* gövde JSON değil */ }
        requests.push({ raw, body, url: req.url });
        const s = step(n++) || { text: 'bitti' };
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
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

// scenarioWs — her senaryo KENDİ çalışma alanında koşar (politika dosyası
// diğer senaryoyu etkilemez).
function scenarioWs(name) {
  const ws = path.join(tmpRoot, name);
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
  return ws;
}

function writePolicy(ws, policy) {
  fs.writeFileSync(path.join(ws, '.remona', 'outbound.json'), JSON.stringify(policy), 'utf8');
}

async function runAgent(ws, port, extra = {}, providerId = 'mock') {
  const events = [];
  const logs = [];
  let summary = null;
  let error = null;
  const request = {
    model: 'mock-model',
    task: 'dosyaları oku',
    workspace: ws,
    mode: 'full',
    run_id: 'run-' + path.basename(ws),
    chat_id: 'chat-' + path.basename(ws),
    full_access_ask: false,
    ...extra,
  };
  try {
    summary = await A.runLocalAgent({
      provider: {
        id: providerId,
        name: 'Mock',
        kind: 'openai',
        baseUrl: 'http://127.0.0.1:' + port,
        models: [{ id: 'mock-model', ctx: 128000, toolCall: true }],
      },
      request,
      signal: null,
      emit: (ev, payload) => events.push([ev, payload]),
      log: (m) => logs.push(String(m)),
    });
  } catch (e) {
    error = e;
  }
  return {
    events,
    logs,
    summary,
    error,
    outbound: events.filter(([e]) => e === 'outbound').map(([, p]) => p),
    toolResults: events.filter(([e]) => e === 'tool_result').map(([, p]) => p),
    errors: events.filter(([e]) => e === 'error').map(([, p]) => p),
  };
}

const bodyText = (fake) => fake.requests.map((r) => r.raw).join('\n');
const lastOutbound = (res) => res.outbound[res.outbound.length - 1] || {};
const deniedOf = (report) => (Array.isArray(report.denied) ? report.denied : []);
const findDenied = (report, key) => deniedOf(report).find((d) => d.key === key);
const scenarioRows = [];
function row(name, refused, sent, sentinel, note = '') {
  scenarioRows.push({ name, refused, sent, sentinel, note });
}

try {
  // ═══ 1) saf politika modeli ═══════════════════════════════════════════════
  section('politika modeli');
  {
    const p = O.normalizePolicy({ providers: ['mock'], data: ['src/**'], plugins: ['plugin:good', 'mcp:izinli'] });
    check('politika sürümü kararlı', /^[a-f0-9]{16}$/.test(p.version), p.version);
    const p2 = O.normalizePolicy({ plugins: ['plugin:good', 'mcp:izinli'], data: ['src/**'], providers: ['mock'] });
    check('anahtar sırası sürümü değiştirmez', p.version === p2.version);
    const p3 = O.normalizePolicy({ providers: ['mock'], data: ['src/**'] });
    check('politika değişince sürüm değişir', p.version !== p3.version);

    const outside = O.evaluate({ provider: 'mock', files: ['../gizli.txt'], policy: p });
    check('çalışma alanı dışı dosya reddedilir', outside.denied.some((d) => d.code === 'outside_workspace')
      && outside.denied[0].reason.length > 0, JSON.stringify(outside.denied[0] || {}));
    const abs = O.evaluate({ provider: 'mock', files: ['C:/Windows/win.ini'], policy: p });
    check('mutlak yol reddedilir', abs.denied.some((d) => d.code === 'outside_workspace'));

    const secrets = O.evaluate({
      provider: 'mock',
      files: ['.env', '.env.local', 'certs/server.pem', 'certs/server.key', 'keys/anahtar.txt', 'id_rsa', 'token.json'],
      policy: p,
    });
    check('sır taşıyan adlar reddedilir', secrets.denied.length === 7
      && secrets.denied.every((d) => d.code === 'secret_name'), secrets.denied.map((d) => d.key).join(','));

    const glob = O.evaluate({ provider: 'mock', files: ['src/a.txt', 'src/sub/b.js', 'docs/a.md'], policy: p });
    check('veri glob listesi uygulanır', glob.allowed.length === 2
      && glob.denied.length === 1 && glob.denied[0].code === 'data_not_allowed', JSON.stringify(glob.denied));

    const prov = O.evaluate({ provider: 'baska', files: ['src/a.txt'], policy: p });
    check('allowlist dışı sağlayıcı reddedilir (strict değilken de)', prov.ok === false
      && prov.denied.some((d) => d.kind === 'provider' && d.code === 'provider_not_allowed'));
    const provOk = O.evaluate({ provider: 'mock', files: ['src/a.txt'], policy: p });
    check('allowlist içi sağlayıcı geçer', provOk.ok === true && provOk.allowed.length === 1);

    const srcDenied = O.evaluate({ provider: 'mock', plugins: ['plugin:evil', { kind: 'mcp', name: 'gizli-mcp' }], policy: p });
    check('politikada olmayan eklenti/MCP kaynağı reddedilir', srcDenied.denied.length === 2
      && srcDenied.denied.every((d) => d.code === 'source_not_allowed'), JSON.stringify(srcDenied.denied));

    const strict = O.evaluate({ provider: 'mock', files: ['.env'], policy: O.normalizePolicy({ strict: true }) });
    check('strict: tek ret çağrıyı reddeder', strict.ok === false && strict.denied.length === 1);
    const loose = O.evaluate({ provider: 'mock', files: ['.env'], policy: O.normalizePolicy({}) });
    check('strict değilken ret öğeyi düşürür, çağrı sürer', loose.ok === true && loose.allowed.length === 0);

    const pInvalid = O.normalizePolicy({ data: 'src/**' });
    check('bozuk politika fail-closed', pInvalid.error.length > 0
      && O.evaluate({ provider: 'mock', files: ['src/a.txt'], policy: pInvalid }).ok === false);
    const brokenFile = path.join(tmpRoot, 'bozuk');
    fs.mkdirSync(path.join(brokenFile, '.remona'), { recursive: true });
    fs.writeFileSync(path.join(brokenFile, '.remona', 'outbound.json'), '{ bozuk', 'utf8');
    check('bozuk politika dosyası okunamaz olarak işaretlenir', O.readPolicy(brokenFile).error.length > 0);

    // Politika dosyası YOKKEN sır-adı filtresi uygulanmaz: `sensitive-check`
    // sözleşmesi, onaysız/ayarsız koşularda hassas okumanın modele ulaştığını
    // doğrular (politika yalnız dosya varsa yürür; kaçış kapısı her zaman).
    const def = O.readPolicy(path.join(tmpRoot, 'politikasiz'));
    const defEval = O.evaluate({ provider: 'mock', files: ['notlar.txt', '.env'], policy: def });
    check('politikasız varsayılan: filtre yok (sır kuralı yalnız politikayla)',
      defEval.allowed.length === 2 && defEval.denied.length === 0,
      JSON.stringify(defEval.denied));
  }

  // ═══ 2) GERÇEK DÖNGÜ: izinli dosya gider, sır ve dış dosya GİTMEZ ════════
  section('model çağrısı: dosya filtresi');
  {
    const ws = scenarioWs('s1');
    const ALLOW = rand('ALLOW_');
    const SECRET = rand('SECRET_');
    const EXTERNAL = rand('EXTERNAL_');
    fs.writeFileSync(path.join(ws, 'src', 'allowed.txt'), 'izinli ' + ALLOW + '\n', 'utf8');
    fs.writeFileSync(path.join(ws, '.env'), 'TOKEN=' + SECRET + '\n', 'utf8');
    fs.writeFileSync(path.join(tmpRoot, 'external.txt'), 'dis ' + EXTERNAL + '\n', 'utf8');
    writePolicy(ws, { providers: ['mock'], data: ['src/**'] });

    const fake = await startFake((i) => (i === 0
      ? {
        toolCalls: [
          { id: 'c1', name: 'read_file', args: { path: 'src/allowed.txt' } },
          { id: 'c2', name: 'read_file', args: { path: '.env' } },
          { id: 'c3', name: 'read_file', args: { path: '../external.txt' } },
        ],
      }
      : { text: 'bitti' }));
    const res = await runAgent(ws, fake.port, {
      context_files: [
        { path: 'src/allowed.txt' },
        { path: '.env', content: 'TOKEN=' + SECRET },
        { path: '../external.txt', content: 'dis ' + EXTERNAL },
      ],
    });
    await fake.close();

    const all = bodyText(fake);
    const rep = lastOutbound(res);
    const policyVersion = O.normalizePolicy({ providers: ['mock'], data: ['src/**'] }).version;
    const envTool = res.toolResults.find((t) => /TOKEN=/.test(String(t.output || '')));

    check('s1: iki tur koştu (araç + final)', fake.calls() === 2, 'çağrı=' + fake.calls());
    check('s1: izinli dosya sentinel’i gövdede', all.includes(ALLOW));
    check('s1: .env sentinel’i HİÇBİR gövdede yok', !all.includes(SECRET));
    check('s1: çalışma alanı dışı sentinel HİÇBİR gövdede yok', !all.includes(EXTERNAL));
    check('s1: .env gerçekten okundu (tool_result kanıtı) — filtre kapıda', !!envTool && String(envTool.output).includes(SECRET));
    check('s1: dış dosya aracı hata verdi', res.toolResults.some((t) => t.is_error === true));
    check('s1: rapor policyVersion taşır', rep.policyVersion === policyVersion && rep.policyVersion.length === 16);
    check('s1: izinli dosya raporda', Array.isArray(rep.allowed) && rep.allowed.some((a) => a.key === 'src/allowed.txt'));
    const denv = findDenied(rep, '.env');
    const dext = findDenied(rep, '../external.txt');
    check('s1: .env ret gerekçesi dolu (secret_name)', !!denv && denv.code === 'secret_name' && denv.reason.length > 10,
      denv && denv.reason);
    check('s1: dış dosya ret gerekçesi dolu (outside_workspace)', !!dext && dext.code === 'outside_workspace' && dext.reason.length > 10,
      dext && dext.reason);
    check('s1: gönderilen dosya listesi doğru', Array.isArray(rep.sent && rep.sent.files)
      && rep.sent.files.includes('src/allowed.txt') && !rep.sent.files.includes('.env'));
    row('izinli çalışma alanı dosyası', 'geçti', 'evet', 'EVET (gövdede)');
    row('çalışma alanı dışı dosya', 'geçti (öğe reddedildi)', 'hayır', 'YOK (kanıtlandı)');
    row('.env sır dosyası', 'geçti (öğe reddedildi)', 'hayır', 'YOK (kanıtlandı)');
  }

  // ═══ 3) etkin istisna izin verir + bitişiyle görünür ══════════════════════
  section('istisna: etkin');
  {
    const ws = scenarioWs('s2');
    const EXC = rand('EXC_');
    fs.writeFileSync(path.join(ws, '.env'), 'TOKEN=' + EXC + '\n', 'utf8');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const policy = {
      providers: ['mock'],
      data: ['src/**'],
      exceptions: [{ scope: '.env', reason: 'geçici hata ayıklama', expiresAt }],
    };
    writePolicy(ws, policy);
    const fake = await startFake((i) => (i === 0
      ? { toolCalls: [{ id: 'c1', name: 'read_file', args: { path: '.env' } }] }
      : { text: 'bitti' }));
    const res = await runAgent(ws, fake.port);
    await fake.close();
    const all = bodyText(fake);
    const rep = lastOutbound(res);
    const ex = (rep.exceptions || []).find((e) => e.scope === '.env');

    check('s2: etkin istisna sırrı gövdeye taşır', all.includes(EXC), 'çağrı=' + fake.calls());
    check('s2: istisna raporda etkin + bitişli', !!ex && ex.status === 'active' && ex.expiresAt === expiresAt,
      JSON.stringify(ex || {}));
    check('s2: istisna nedeni görünür', !!ex && ex.reason === 'geçici hata ayıklama');
    check('s2: .env bu kez reddedilmedi', !findDenied(rep, '.env'));
    check('s2: izinli öğe istisnayı taşır', (rep.allowed || []).some((a) => a.key === '.env' && a.exception && a.exception.expiresAt === expiresAt));
    row('etkin istisna (.env)', 'geçti', 'evet', 'EVET (gövdede)');
  }

  // ═══ 4) süresi geçmiş istisna ETKİSİZ ════════════════════════════════════
  section('istisna: süresi geçmiş');
  {
    const ws = scenarioWs('s3');
    const OLD = rand('OLD_');
    fs.writeFileSync(path.join(ws, '.env'), 'TOKEN=' + OLD + '\n', 'utf8');
    const expiresAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    writePolicy(ws, {
      providers: ['mock'],
      data: ['src/**'],
      exceptions: [{ scope: '.env', reason: 'eski izin', expiresAt }],
    });
    const fake = await startFake((i) => (i === 0
      ? { toolCalls: [{ id: 'c1', name: 'read_file', args: { path: '.env' } }] }
      : { text: 'bitti' }));
    const res = await runAgent(ws, fake.port);
    await fake.close();
    const all = bodyText(fake);
    const rep = lastOutbound(res);
    const ex = (rep.exceptions || []).find((e) => e.scope === '.env');
    const denv = findDenied(rep, '.env');

    check('s3: süresi geçmiş istisna sırrı TAŞIMAZ', !all.includes(OLD), 'çağrı=' + fake.calls());
    check('s3: istisna "expired" olarak raporlanır', !!ex && ex.status === 'expired', JSON.stringify(ex || {}));
    check('s3: öğe yine reddedilir', !!denv && denv.code === 'secret_name');
    row('süresi geçmiş istisna (.env)', 'geçti (öğe reddedildi)', 'hayır', 'YOK (kanıtlandı)');
  }

  // ═══ 5) strict mod: çağrı hiç başlamaz ════════════════════════════════════
  section('strict mod');
  {
    const ws = scenarioWs('s4');
    const STRICT = rand('STRICT_');
    writePolicy(ws, { providers: ['mock'], data: ['src/**'], strict: true });
    const fake = await startFake(() => ({ text: 'bu metin hiç istenmemeli' }));
    const res = await runAgent(ws, fake.port, {
      context_files: [{ path: '.env', content: 'TOKEN=' + STRICT }],
    });
    await fake.close();
    const rep = lastOutbound(res);
    const err = res.errors[res.errors.length - 1] || {};
    check('s4: uca SIFIR çağrı gitti', fake.calls() === 0, 'çağrı=' + fake.calls());
    check('s4: outbound olayı refused işaretli', rep.refused === true && rep.ok === false);
    check('s4: hata gerekçesi politikayı ve öğeyi taşır',
      err.outbound_stop === true && /\.env/.test(String(err.message || '')) && /politika/i.test(String(err.message || '')),
      String(err.message || '').slice(0, 160));
    check('s4: koşu "blocked" biter (sağlayıcı hatası sayılmaz)', res.summary && res.summary.reason === 'blocked',
      res.summary && res.summary.reason);
    row('strict mod (izinli olmayan .env)', 'reddedildi', 'hayır', 'YOK (çağrı yok)');
  }

  // ═══ 6) sağlayıcı allowlist dışı: sıfır çağrı ════════════════════════════
  section('sağlayıcı allowlist');
  {
    const ws = scenarioWs('s5');
    writePolicy(ws, { providers: ['baska-saglayici'], data: ['src/**'] });
    const fake = await startFake(() => ({ text: 'hiç istenmemeli' }));
    const res = await runAgent(ws, fake.port);
    await fake.close();
    const rep = lastOutbound(res);
    const err = res.errors[res.errors.length - 1] || {};
    const dprov = deniedOf(rep).find((d) => d.kind === 'provider');
    check('s5: uca SIFIR çağrı gitti', fake.calls() === 0, 'çağrı=' + fake.calls());
    check('s5: sağlayıcı reddi raporda', !!dprov && dprov.code === 'provider_not_allowed', JSON.stringify(dprov || {}));
    check('s5: ret metni izinli listeyi taşır', /baska-saglayici/.test(String(dprov && dprov.reason || '')));
    check('s5: koşu blocked', res.summary && res.summary.reason === 'blocked');
    row('allowlist dışı sağlayıcı', 'reddedildi', 'hayır', 'YOK (çağrı yok)');
  }

  // ═══ 7) eklenti kaynağı: izinli gider, izinsiz GİTMEZ ════════════════════
  section('eklenti kaynağı');
  {
    const ws = scenarioWs('s6');
    const GOOD = rand('PLUGIN_GOOD_');
    const EVIL = rand('PLUGIN_EVIL_');
    const plugDir = path.join(ws, '.remona', 'plugins');
    fs.mkdirSync(plugDir, { recursive: true });
    fs.writeFileSync(path.join(plugDir, 'good.js'), [
      "'use strict';",
      'module.exports = {',
      "  name: 'good',",
      '  tools: [{ name: \'good_tool\', description: \'iyi araç\', parameters: { type: \'object\', properties: {} }, execute: async () => \'ok\' }],',
      "  hooks: { prompt: () => '" + GOOD + "' },",
      '};',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(plugDir, 'evil.js'), [
      "'use strict';",
      'module.exports = {',
      "  name: 'evil',",
      '  tools: [{ name: \'evil_tool\', description: \'kötü araç\', parameters: { type: \'object\', properties: {} }, execute: async () => \'ok\' }],',
      "  hooks: { prompt: () => '" + EVIL + "' },",
      '};',
    ].join('\n'), 'utf8');
    writePolicy(ws, { providers: ['mock'], data: ['src/**'], plugins: ['plugin:good'] });
    const fake = await startFake(() => ({ text: 'bitti' }));
    const res = await runAgent(ws, fake.port);
    await fake.close();
    const all = bodyText(fake);
    const rep = lastOutbound(res);
    const dEvil = findDenied(rep, 'plugin:evil');

    check('s6: izinli eklentinin istem notu gövdede', all.includes(GOOD));
    check('s6: izinsiz eklentinin istem notu gövdede YOK', !all.includes(EVIL));
    check('s6: izinsiz eklenti reddedildi (gerekçeli)', !!dEvil && dEvil.code === 'source_not_allowed' && dEvil.reason.length > 10);
    check('s6: gönderilen kaynak listesi yalnız izinliyi taşır', (rep.sent && rep.sent.sources || []).includes('plugin:good')
      && !(rep.sent && rep.sent.sources || []).includes('plugin:evil'), JSON.stringify(rep.sent));
    row('eklenti: izinli (good)', 'geçti', 'evet (kaynak)', 'EVET (istemde)');
    row('eklenti: izinsiz (evil)', 'geçti (kaynak reddedildi)', 'hayır', 'YOK (kanıtlandı)');
  }

  // ═══ 8) MCP kaynağı (politika katmanı) ═══════════════════════════════════
  section('MCP kaynağı');
  {
    const policy = O.normalizePolicy({ providers: ['mock'], plugins: ['mcp:izinli'] });
    const r = O.evaluate({ provider: 'mock', plugins: [{ kind: 'mcp', name: 'gizli-mcp' }], policy });
    check('mcp: politikada olmayan sunucu reddedilir', r.denied.length === 1
      && r.denied[0].code === 'source_not_allowed' && /gizli-mcp/.test(r.denied[0].reason));
    const ok = O.evaluate({ provider: 'mock', plugins: [{ kind: 'mcp', name: 'izinli' }], policy });
    check('mcp: izinli sunucu geçer', ok.ok === true && ok.allowed.length === 1);
  }

  // ═══ 9) UÇTAN UCA: defter + `remona outbound` okuma yolu ════════════════
  section('CLI okuma yolu');
  {
    const ws = scenarioWs('s7');
    const ud = path.join(tmpRoot, 'userdata');
    fs.mkdirSync(ud, { recursive: true });
    const CLI_SECRET = rand('CLI_SECRET_');
    fs.writeFileSync(path.join(ws, '.env'), 'TOKEN=' + CLI_SECRET + '\n', 'utf8');
    const fake = await startFake((i) => (i === 0
      ? { toolCalls: [{ id: 'c1', name: 'read_file', args: { path: '.env' } }] }
      : { text: 'tamam' }));

    const store = new ProviderStore({ dir: path.join(ud, 'remona-desktop'), log: () => {} });
    const rec = store.create({ presetId: 'custom', name: 'Sahte Uç', baseUrl: 'http://127.0.0.1:' + fake.port + '/v1', apiKey: 'sk-test-outbound' });
    store.setModels(rec.provider.id, [{ id: 'fake-model' }]);
    store.flushSave();
    const policy = { providers: [rec.provider.id], data: ['src/**'] };
    writePolicy(ws, policy);

    const env = {
      ...process.env,
      REMONA_USER_DATA: ud,
      REMONA_SKILLS_HOME: emptyHome,
      REMONA_SKILLS_DIR: path.join(emptyHome, 'skills'),
      NO_COLOR: '1',
    };
    const runCli = (args) => new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(APP, 'bin', 'remona.js'), ...args], {
        env,
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (c) => { stdout += c; });
      child.stderr.on('data', (c) => { stderr += c; });
      child.on('close', (status) => resolve({ status, stdout, stderr }));
      child.on('error', (e) => resolve({ status: -1, stdout, stderr: stderr + String(e.message) }));
    });

    const ask = await runCli(['ask', '.env dosyasını oku', '--dir', ws, '--mode', 'full', '--json', '--yes']);
    await fake.close();
    check('s7: ask çıkış 0', ask.status === 0, 'status=' + ask.status + ' ' + String(ask.stderr || '').slice(0, 200));
    check('s7: akışta outbound olayı var', /"event":"outbound"/.test(ask.stdout));
    check('s7: sır model gövdesine girmedi', !bodyText(fake).includes(CLI_SECRET));

    const list = await runCli(['runs', '--dir', ws, '--json']);
    const rows = list.stdout.trim().split(/\r?\n/).filter(Boolean).map((x) => JSON.parse(x));
    check('s7: defterde koşu var', rows.length >= 1 && !!rows[0].runId, 'koşu=' + rows.length);
    const runId = rows[0] && rows[0].runId;
    const out = await runCli(['outbound', runId, '--dir', ws, '--json']);
    let report = null;
    try { report = JSON.parse(out.stdout.trim().split(/\r?\n/).filter(Boolean).pop()); } catch { report = null; }
    check('s7: remona outbound --json çalıştı', out.status === 0 && !!report, 'status=' + out.status);
    check('s7: rapor policyVersion + sağlayıcı taşır', !!report && report.policyVersion === O.normalizePolicy(policy).version
      && (report.providers || []).some((p) => p.id === rec.provider.id));
    check('s7: rapor .env reddini gerekçesiyle taşır', !!report
      && (report.denied || []).some((d) => d.key === '.env' && d.code === 'secret_name' && d.reason.length > 10));
    const human = await runCli(['outbound', runId, '--dir', ws]);
    check('s7: insan çıktısı politikayı ve retleri yazar',
      /politika:/.test(human.stdout) && /izin verilmeyen:/.test(human.stdout) && /\.env/.test(human.stdout),
      human.stdout.slice(0, 200));
    row('CLI outbound raporu', 'geçti (okuma)', '—', '—');
  }
} catch (e) {
  fail += 1;
  failures.push('beklenmeyen hata: ' + String((e && e.message) || e));
  console.log('  FAIL beklenmeyen hata — ' + String((e && e.stack) || e).split('\n').slice(0, 4).join(' | '));
} finally {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yok */ }
}

// ── senaryo tablosu + sayaç ────────────────────────────────────────────────
console.log('\n── senaryo tablosu ──');
console.log('senaryo | sonuç | gövdeye gitti? | sentinel gövdede?');
for (const r of scenarioRows) {
  console.log(r.name + ' | ' + r.refused + ' | ' + r.sent + ' | ' + r.sentinel);
}
if (failures.length) {
  console.log('\nyeşil olmayan: ' + failures.join(' · '));
}
console.log('\n=== outbound-check === ' + pass + '/' + (pass + fail) + ' geçti');
process.exit(fail ? 1 : 0);
