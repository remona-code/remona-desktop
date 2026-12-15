#!/usr/bin/env node
// startpaths-check.mjs — B09 "Üç başlangıç yolu kur" sözleşme denetimi.
//
// NEDEN: İlk açılışta üç yol (yerel · kendi anahtarı · reMona hesabı) aynı
// örnek göreve çıkmalı; yerel yol HİÇBİR hesap sormamalı; hesap yolu jeton
// yokken sessizce başka sağlayıcıya düşmemelidir. Bu kapı Electron'suz,
// ağsız ve canlı sağlayıcısız ölçer:
//
//   1) SÖZLEŞME: katalogdaki üç yol, onboarding kartları (yerel seçilince
//      hesap adımı yok), i18n anahtarları, klavye yolu, tek çözümleme
//      fonksiyonunun üç yüzeyde bağlı olması (onboarding + Ayarlar + CLI).
//   2) ÇÖZÜMLEME: yerel loopback/anahtarsız; kendi anahtarı kasa yolunda;
//      hesap jetonsuzken `login_required` (başka yola düşmez), jetonla çözer.
//   3) KASA: kendi anahtarı providers.json'a DÜZ METİN yazılmaz (B08).
//   4) GERÇEK DÖNGÜ: yerel çözümle sahte OpenAI ucu + runLocalAgent ile
//      kupon görevi baştan sona koşar; B06 sonuç kartı modeline veri gider.
//   5) CLI: aynı resolveStartPath; `provider add local` ve `account` kapısı.
//
// Hesap yolunun CANLI OAuth girişi bu kapıda doğrulanmaz (ağ/tarayıcı yok).
// Kapı bunu "canlı giriş doğrulanmadı" olarak YAZAR; sahte başarı üretmez.
//
// Kullanım: node tools/startpaths-check.mjs [--quiet]

'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');

// ── denetim izolasyonu (canlı MCP/eklenti katmanı kapalı) ──────────────────
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-startpaths-'));
// Beklenmedik hata/erken çıkışta da geçici ağaç silinir.
process.on('exit', () => {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* kilitli */ }
});
const EMPTY_SEED = path.join(TMP_ROOT, 'empty-seed');
fs.mkdirSync(EMPTY_SEED, { recursive: true });
process.env.REMONA_SEED_DIR = EMPTY_SEED;
process.env.REMONA_MCP_HOME = '';

const CATALOG = require(path.join(ROOT, 'providers', 'catalog.js'));
const AGENT = require(path.join(ROOT, 'providers', 'agent.js'));
const { ProviderStore } = require(path.join(ROOT, 'providers', 'store.js'));
// Arayüz iki İngilizce sözlük yükler (en.js + en--dynamic.js); kapı da aynı
// birleşik sözlüğü okur — "reMona hesabı" gibi çekirdek anahtar en.js'te durur.
const EN_DICT = Object.assign(
  {},
  require(path.join(ROOT, 'shared', 'locales', 'en.js')),
  require(path.join(ROOT, 'shared', 'locales', 'en--dynamic.js')),
);

// ── sayım ──────────────────────────────────────────────────────────────────
let pass = 0;
let fail = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) {
    pass += 1;
    if (!quiet) console.log('  PASS  ' + label);
    return;
  }
  fail += 1;
  failures.push(label + (detail === undefined ? '' : ' — ' + String(detail)));
  console.log('  FAIL  ' + label + (detail === undefined ? '' : ' — ' + String(detail)));
}
function info(line) { if (!quiet) console.log(line); }

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sliceBetween = (src, a, b) => {
  const i = src.indexOf(a);
  if (i < 0) return '';
  const j = src.indexOf(b, i + a.length);
  return j < 0 ? '' : src.slice(i, j);
};

const appSrc = read('renderer/app.js');
const rendererProvSrc = read('renderer/providers.js');
const mainSrc = read('main.js');
const cliCmdSrc = read('cli/commands.js');
const cliIndexSrc = read('cli/index.js');

// ══════════════════════════════════════════════════════════════════════════
// 1) KAYNAK SÖZLEŞMESİ
// ══════════════════════════════════════════════════════════════════════════
info('startpaths · kaynak sözleşmesi');

ok(Array.isArray(CATALOG.START_PATHS) && CATALOG.START_PATHS.length === 3,
  'katalog: tam üç başlangıç yolu', JSON.stringify(CATALOG.START_PATHS));
ok(CATALOG.START_PATHS.map((p) => p.id).join(',') === 'local,own-key,account',
  'katalog: yollar yerel · kendi anahtarı · hesap sırasıyla',
  CATALOG.START_PATHS.map((p) => p.id).join(','));
ok(typeof CATALOG.resolveStartPath === 'function', 'katalog: resolveStartPath dışa açık');
ok(CATALOG.START_PATHS.find((p) => p.id === 'local').accountRequired === false,
  'katalog: yerel yol hesap istemez');
ok(CATALOG.START_PATHS.find((p) => p.id === 'account').accountRequired === true,
  'katalog: hesap yolu hesap ister');

const cards = [...appSrc.matchAll(/data-obpath="([a-z-]+)"/g)].map((m) => m[1]);
ok(cards.length === 3 && cards.join(',') === 'local,own-key,account',
  'onboarding: tam üç yol kartı (data-obpath)', cards.join(','));
ok(/Hesap gerekmez — bu makinedeki uyumlu sunucuya bağlanır\./.test(appSrc),
  'onboarding: yerel kartı tek satırda hesapsızlığı söyler');
ok(/Adres ve API anahtarınızı girin; anahtar kasada saklanır\./.test(appSrc),
  'onboarding: kendi anahtarı kartı kasa sözünü taşır');
ok(/reMona hesabınızla tarayıcıda giriş yapın; anahtar gerekmez\./.test(appSrc),
  'onboarding: hesap kartı tarayıcı girişini söyler');

const localDetail = sliceBetween(appSrc, 'data-obpath-detail="local"', 'data-obpath-detail="own-key"');
ok(!!localDetail, 'onboarding: yerel ayrıntı bloğu var');
ok(!!localDetail && !/accountLogin|obLogin|giriş yap/i.test(localDetail),
  'onboarding: yerel ayrıntıda hesap/giriş adımı YOK');
ok(/accDetail\.appendChild\(login\)/.test(appSrc),
  'onboarding: hesap düğmesi yalnız hesap ayrıntısına taşınır');
ok(/d\.hidden = d\.dataset\.obpathDetail !== obPath/.test(appSrc),
  'onboarding: yerel seçilince hesap ayrıntısı gizli kalır');
ok(/aria-pressed/.test(appSrc) && /ArrowDown/.test(appSrc) && /ArrowUp/.test(appSrc),
  'onboarding: kartlarda klavye yolu (aria-pressed + ok tuşları)');
ok(/detail\.querySelector\('input, button'\)/.test(appSrc),
  'onboarding: yol seçilince odak ayrıntıya taşınır');

const i18nKeys = [
  'Nasıl bağlanmak istersiniz?',
  'Yerel model',
  'Kendi anahtarım',
  'reMona hesabı',
  'Hesap gerekmez — bu makinedeki uyumlu sunucuya bağlanır.',
  'Adres ve API anahtarınızı girin; anahtar kasada saklanır.',
  'reMona hesabınızla tarayıcıda giriş yapın; anahtar gerekmez.',
  'Yerel sunucu adresi',
  'Bağlan ve örnek göreve başla',
  'Anahtarı kaydet ve örnek göreve başla',
  'Hesap adımı yalnız bu yolda görünür. Tarayıcıda onay verirsiniz; uygulama anahtar istemez.',
  'Giriş gerekli — reMona hesabı bağlı değil',
];
for (const k of i18nKeys) {
  ok(typeof EN_DICT[k] === 'string' && EN_DICT[k] !== k && !/[çğıöşüÇĞİÖŞÜ]/.test(EN_DICT[k]),
    'i18n en: ' + k.slice(0, 44), EN_DICT[k]);
}

ok(/api\.providersCatalog\(\{ resolveStart: choice \|\| \{\} \}\)/.test(rendererProvSrc),
  'renderer: çözümleme main IPC üzerinden (resolveStart)');
ok(/async function startPath\(/.test(rendererProvSrc) && /resolveStart, startPath, startReasonText/.test(rendererProvSrc),
  'renderer: startPath tek kaydı üretir ve Ayarlar ile paylaşılır');
ok(/pre\.platform === true \|\| pre\.id === 'local'/.test(rendererProvSrc),
  'Ayarlar: yerel ve hesap yolu aynı startPath çözümlemesini kullanır');
ok(/opts\.resolveStart/.test(mainSrc) && /resolveStartPath\(\{/.test(mainSrc),
  'main: resolveStart isteği resolveStartPath\'e gider');
ok(/providerStore\.listRaw\(\)\.find\(\(p\) => p && p\.platform === true\)/.test(mainSrc),
  'main: hesap bağlamı istemciden değil depodan okunur');

ok(/resolveStartPath/.test(cliCmdSrc) && /startPathId\(flags\.path \|\| presetId\)/.test(cliCmdSrc),
  'CLI: provider add aynı resolveStartPath çözümlemesini çağırır');
ok(/'base-url'/.test(cliIndexSrc) && /'path'/.test(cliIndexSrc),
  'CLI: --path ve --base-url bayrakları tanınıyor');

ok(/const START_SAMPLE_TASK = \{/.test(appSrc) && /id: 'coupon-cart-total'/.test(appSrc),
  'örnek görev: kupon sepeti toplamı sabiti');
ok(/beginStartPath\('local'/.test(appSrc) && /beginStartPath\('own-key'/.test(appSrc) && /beginStartPath\('account'/.test(appSrc),
  'örnek görev: üç yol da beginStartPath üzerinden gider');
ok(/finishOnboard\(START_SAMPLE_TASK\)/.test(appSrc),
  'örnek görev: üç yol da AYNI örnek istemi besteciye bırakır');

// ══════════════════════════════════════════════════════════════════════════
// 2) ÇÖZÜMLEME (saf fonksiyon)
// ══════════════════════════════════════════════════════════════════════════
info('startpaths · çözümleme');

const localDefault = CATALOG.resolveStartPath({ path: 'local' });
ok(localDefault.ok === true && localDefault.provider.baseUrl === 'http://127.0.0.1:11434/v1',
  'yerel: varsayılan Ollama ucu', localDefault.provider && localDefault.provider.baseUrl);
ok(localDefault.provider.auth === 'none' && localDefault.provider.apiKey === '',
  'yerel: auth none + boş anahtar');
ok(localDefault.accountRequired === false, 'yerel: hesap gerekmez');

const localLmStudio = CATALOG.resolveStartPath({ path: 'local', baseUrl: 'http://localhost:1234/v1' });
ok(localLmStudio.ok === true && localLmStudio.provider.baseUrl === 'http://localhost:1234/v1',
  'yerel: LM Studio loopback ucu kabul');

const localRemote = CATALOG.resolveStartPath({ path: 'local', baseUrl: 'http://192.168.1.5:11434/v1' });
ok(localRemote.ok === false && localRemote.reasonCode === 'not_loopback',
  'yerel: ağdaki uç reddedilir (sessiz genişleme yok)', localRemote.reasonCode);

const ownKey = CATALOG.resolveStartPath({
  path: 'own-key', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test-secret',
});
ok(ownKey.ok === true && ownKey.provider.baseUrl === 'https://api.example.com/v1'
  && ownKey.provider.apiKey === 'sk-test-secret' && ownKey.provider.auth === 'bearer',
  'kendi anahtarı: https adres + anahtar çözülür');
ok(ownKey.accountRequired === false, 'kendi anahtarı: hesap gerekmez');

const ownKeyNoKey = CATALOG.resolveStartPath({ path: 'own-key', baseUrl: 'https://api.example.com/v1' });
ok(ownKeyNoKey.ok === false && ownKeyNoKey.reasonCode === 'key_required',
  'kendi anahtarı: anahtarsız ret', ownKeyNoKey.reasonCode);

const ownKeyPlain = CATALOG.resolveStartPath({
  path: 'own-key', baseUrl: 'http://api.example.com/v1', apiKey: 'sk-test-secret',
});
ok(ownKeyPlain.ok === false && ownKeyPlain.reasonCode === 'plain_http',
  'kendi anahtarı: uzak düz http ret', ownKeyPlain.reasonCode);

const ownKeyLoop = CATALOG.resolveStartPath({
  path: 'own-key', baseUrl: 'http://127.0.0.1:8080/v1', apiKey: 'sk-local',
});
ok(ownKeyLoop.ok === true, 'kendi anahtarı: loopback http kabul');

const accountNoToken = CATALOG.resolveStartPath({ path: 'account' });
ok(accountNoToken.ok === false && accountNoToken.reasonCode === 'login_required'
  && accountNoToken.accountRequired === true,
  'hesap: jetonsuz ret + hesap gerekli', accountNoToken.reasonCode);
ok(/giriş gerekli/i.test(accountNoToken.reason), 'hesap: ret nedeni "giriş gerekli"', accountNoToken.reason);
ok(accountNoToken.provider === null && accountNoToken.path === 'account',
  'hesap: BAŞKA yola düşmez (provider null, path account)');

const accountToken = CATALOG.resolveStartPath({
  path: 'account', account: { connected: true }, existingProviderId: 'p_platform',
});
ok(accountToken.ok === true && accountToken.provider.platform === true
  && accountToken.provider.baseUrl === 'https://remona.net/v1',
  'hesap: bağlı jetonla çözülür');
ok(accountToken.existingProviderId === 'p_platform', 'hesap: mevcut kayıt kimliği korunur');

const unknown = CATALOG.resolveStartPath({ path: 'bilinmeyen' });
ok(unknown.ok === false && unknown.reasonCode === 'unknown_path',
  'bilinmeyen yol reddedilir');

// Bash tablosu: yol → çözümleme → hesap? → örnek görev
const tableRows = [
  ['yerel', localDefault.ok ? 'ok · ' + localDefault.provider.baseUrl + ' · anahtarsız' : 'ret',
    'hayır', 'evet (sahte uç, gerçek döngü)'],
  ['kendi anahtarı', ownKey.ok ? 'ok · https + kasa anahtarı' : 'ret', 'hayır', 'evet (sahte uç + sahte anahtar)'],
  ['reMona hesabı', accountNoToken.ok ? 'ok' : 'ret · giriş gerekli (jeton yok)', 'evet', 'hayır (canlı giriş doğrulanmadı)'],
  ['reMona hesabı', accountToken.ok ? 'ok · bağlı jeton' : 'ret', 'evet', 'evet (çözüm; canlı koşu yok)'],
];

// ══════════════════════════════════════════════════════════════════════════
// 3) KASA (B08): kendi anahtarı düz metin yazılmaz
// ══════════════════════════════════════════════════════════════════════════
info('startpaths · kasa');
const vaultDir = path.join(TMP_ROOT, 'vault-store');
fs.mkdirSync(vaultDir, { recursive: true });
const fakeVault = {
  available: () => true,
  backend: () => 'check-vault',
  seal: (s) => 'enc:v1:' + Buffer.from(String(s), 'utf8').toString('base64'),
  open: (s) => Buffer.from(String(s).slice('enc:v1:'.length), 'base64').toString('utf8'),
};
const store = new ProviderStore({ dir: vaultDir, log: () => {}, vault: fakeVault });
const made = store.create({
  presetId: ownKey.provider.preset,
  name: ownKey.provider.name,
  baseUrl: ownKey.provider.baseUrl,
  apiKey: ownKey.provider.apiKey,
});
const vaultDisk = fs.readFileSync(path.join(vaultDir, 'providers.json'), 'utf8');
ok(made && made.ok === true, 'kasa: kendi anahtarı sağlayıcısı oluştu');
ok(vaultDisk.includes('enc:v1:') && !vaultDisk.includes('sk-test-secret'),
  'kasa: anahtar providers.json\'a düz metin YAZILMADI');

// ══════════════════════════════════════════════════════════════════════════
// 4) GERÇEK DÖNGÜ: yerel çözüm + sahte OpenAI ucu
// ══════════════════════════════════════════════════════════════════════════
info('startpaths · yerel sahte-provider koşusu');

const FIXTURE = path.join(ROOT, 'tools', 'agent-eval', 'baseline', 'tasks', 'coupon-cart-total', 'start');
const workspace = path.join(TMP_ROOT, 'coupon-workspace');
fs.cpSync(FIXTURE, workspace, { recursive: true });

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const textFrame = (t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
const toolFrame = (id, name, args) => ({
  choices: [{
    index: 0,
    delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
    finish_reason: 'tool_calls',
  }],
});

const CART_OLD = 'function removeCoupon(cart) {\n  cart.coupon = null;\n  return cart;\n}';
const CART_NEW = 'function removeCoupon(cart) {\n  cart.coupon = null;\n  cart.discountCents = 0;\n  return cart;\n}';
const RECEIPT_OLD = "  // Not: 390 pikselde satır taşıyor diye bildirildi. Görünüm genişliği parametresi\n  // henüz kullanılmıyor.\n  return 'Toplam (vergiler dahil, kargo ve hizmet bedeli hariç): ' + formatAmount(totalCentsOf(cart)) + ' TL';";
const RECEIPT_NEW = "  const amount = formatAmount(totalCentsOf(cart));\n  const full = 'Toplam (vergiler dahil, kargo ve hizmet bedeli hariç): ' + amount + ' TL';\n  if (measure(full) > availableWidth(viewportWidth)) return 'Toplam: ' + amount + ' TL';\n  return full;";

const script = [
  { frame: sse(toolFrame('b09_call_1', 'edit_file', { path: 'src/cart.js', old_string: CART_OLD, new_string: CART_NEW })) },
  { frame: sse(toolFrame('b09_call_2', 'edit_file', { path: 'src/ui/receipt.js', old_string: RECEIPT_OLD, new_string: RECEIPT_NEW })) },
  { frame: sse(toolFrame('b09_call_3', 'bash', { command: 'node test/run.js', timeout_s: 60 })) },
  { frame: sse(textFrame('Kupon toplamı düzeltildi; görünür testler geçti.')) },
];

// openFakeEndpoint — loopback'te sahte OpenAI SSE ucu. Her isteği kaydeder;
// kimlik başlıkları yerel (anahtarsız) ve anahtarlı yol ayrımını kanıtlar.
async function openFakeEndpoint(steps) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* boş gövde */ }
      const step = steps[Math.min(requests.length, steps.length - 1)];
      requests.push({
        url: req.url,
        authorization: req.headers.authorization || '',
        apiKeyHeader: req.headers['x-api-key'] || '',
        body: parsed,
      });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(step.frame);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    requests,
    base: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// runFakeProvider — GERÇEK runLocalAgent döngüsü, sahte uca karşı (model yok).
async function runFakeProvider({ provider, ws, model, task, runId }) {
  const events = [];
  const summary = await AGENT.runLocalAgent({
    provider: { ...provider, id: 'p_' + runId },
    request: {
      model,
      task,
      workspace: ws,
      mode: 'full',
      run_id: runId,
      chat_id: runId + '-chat',
    },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  const done = events.filter(([ev]) => ev === 'done').map(([, p]) => p).pop() || null;
  const toolResults = events.filter(([ev]) => ev === 'tool_result').map(([, p]) => p);
  return { summary, events, done, toolResults };
}

const SAMPLE_TASK_TEXT = 'Sepette kupon kaldırıldığında toplam yanlış kalıyor. Mobil görünümü de doğrula. Ödeme sağlayıcısına dokunma.';
let localEndpoint = null;
let ownEndpoint = null;
try {
  localEndpoint = await openFakeEndpoint(script);
  const resolved = CATALOG.resolveStartPath({
    path: 'local', baseUrl: localEndpoint.base + '/v1', model: 'local-test',
  });
  ok(resolved.ok === true && resolved.provider.baseUrl === localEndpoint.base + '/v1',
    'yerel: sahte uç loopback olarak çözüldü', resolved.provider && resolved.provider.baseUrl);

  const localRun = await runFakeProvider({
    provider: resolved.provider,
    ws: workspace,
    model: 'local-test',
    task: SAMPLE_TASK_TEXT,
    runId: 'b09-local-run',
  });
  const summary = localRun.summary;
  const done = localRun.done;
  const toolResults = localRun.toolResults;
  const requests = localEndpoint.requests;
  const bashResult = toolResults.find((r) => r && r.name === 'bash') || null;

  ok(summary && summary.reason === 'finished', 'yerel koşu: finished', summary && summary.reason);
  ok(summary && summary.steps >= 3, 'yerel koşu: en az üç adım', summary && summary.steps);
  ok(requests.length >= 4, 'yerel koşu: dört tur isteği', requests.length);
  ok(requests.every((r) => !r.authorization && !r.apiKeyHeader),
    'yerel koşu: HİÇBİR istekte kimlik başlığı yok (hesap/anahtar sorulmadı)',
    requests.map((r) => r.authorization || r.apiKeyHeader || '-').join(','));
  ok(!!done && done.reason === 'finished', 'yerel koşu: done olayı geldi', done && done.reason);
  ok(!!bashResult && bashResult.testResult && bashResult.testResult.evidence === 'pass',
    'yerel koşu: test kanıtı pass (B02)', bashResult && bashResult.testResult && bashResult.testResult.evidence);
  ok(!!done && Array.isArray(done.files_changed)
    && done.files_changed.includes('src/cart.js') && done.files_changed.includes('src/ui/receipt.js'),
    'yerel koşu: değişen dosyalar bildirildi', done && JSON.stringify(done.files_changed));

  // Bağımsız doğrulama: koşudan SONRA fixture testleri gerçekten geçiyor mu?
  const rerun = spawnSync(process.execPath, ['test/run.js'], { cwd: workspace, encoding: 'utf8', timeout: 60000 });
  const rerunLine = String(rerun.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
  let rerunJson = null;
  try { rerunJson = JSON.parse(rerunLine); } catch { rerunJson = null; }
  ok(rerun.status === 0 && rerunJson && rerunJson.failed === 0 && rerunJson.passed >= 3,
    'örnek görev: düzeltmeden sonra 3/3 test geçti', rerunLine.slice(0, 180));

  // ── Kendi anahtarı yolu da AYNI örnek göreve koşar (sahte anahtar) ───────
  const workspaceOwn = path.join(TMP_ROOT, 'coupon-workspace-own');
  fs.cpSync(FIXTURE, workspaceOwn, { recursive: true });
  ownEndpoint = await openFakeEndpoint(script);
  const ownResolved = CATALOG.resolveStartPath({
    path: 'own-key',
    baseUrl: ownEndpoint.base + '/v1',
    apiKey: 'sk-own-key-check',
    model: 'own-key-test',
  });
  ok(ownResolved.ok === true && ownResolved.provider.auth === 'bearer'
    && ownResolved.provider.apiKey === 'sk-own-key-check',
    'kendi anahtarı: sahte uç + anahtar çözüldü');
  const ownRun = await runFakeProvider({
    provider: ownResolved.provider,
    ws: workspaceOwn,
    model: 'own-key-test',
    task: SAMPLE_TASK_TEXT,
    runId: 'b09-own-key-run',
  });
  const ownBash = ownRun.toolResults.find((r) => r && r.name === 'bash') || null;
  ok(ownRun.summary && ownRun.summary.reason === 'finished',
    'kendi anahtarı koşusu: finished (hesap sorulmadı)', ownRun.summary && ownRun.summary.reason);
  ok(ownEndpoint.requests.length >= 4
    && ownEndpoint.requests.every((r) => r.authorization === 'Bearer sk-own-key-check'),
    'kendi anahtarı koşusu: anahtar her istekte taşındı', ownEndpoint.requests.length);
  ok(!!ownBash && ownBash.testResult && ownBash.testResult.evidence === 'pass',
    'kendi anahtarı koşusu: aynı örnek testler geçti',
    ownBash && ownBash.testResult && ownBash.testResult.evidence);

  // ── B06 sonuç kartı veri yolu: gerçek koşu olaylarından mesaj kurulur ────
  const START_MARK = '// >>> resultcard-model';
  const END_MARK = '// <<< resultcard-model';
  const markAt = appSrc.indexOf(START_MARK);
  const endAt = appSrc.indexOf(END_MARK);
  const lineEnd = markAt >= 0 ? appSrc.indexOf('\n', markAt) : -1;
  const rcBlock = markAt >= 0 && endAt > markAt && lineEnd > markAt
    ? appSrc.slice(lineEnd + 1, endAt)
    : '';
  const sandbox = {
    window: {},
    ICON: () => '<svg></svg>',
    esc: (s) => String(s == null ? '' : s),
    fmtSecs: () => '',
    diffChipHTML: () => '',
    rfStatChip: () => '',
  };
  vm.createContext(sandbox);
  let cardModel = null;
  try {
    vm.runInContext(rcBlock + '\n;globalThis.__startpaths_rc = { resultCardModel };', sandbox, {
      filename: 'renderer/app.js#resultcard-model',
    });
    const timeline = toolResults.map((r) => ({
      kind: 'tool',
      name: r.name,
      status: r.is_error === true ? 'error' : 'ok',
      display: r.display || '',
      output: r.output || '',
      testResult: r.testResult || null,
    }));
    const msg = {
      role: 'assistant',
      meta: {
        agent: {
          mode: 'full',
          reason: done ? done.reason : '',
          steps: done ? done.steps : 0,
          tool_calls: done ? done.tool_calls : 0,
          duration_ms: done ? done.duration_ms : 0,
        },
        cost: done && done.cost ? done.cost : null,
      },
      timeline,
    };
    cardModel = sandbox.__startpaths_rc.resultCardModel(msg, done && done.files_changed, done && done.files_diff);
  } catch (e) {
    cardModel = null;
    ok(false, 'B06 kart modeli çalıştı', e && e.message);
  }
  ok(!!cardModel && cardModel.tests.length >= 1 && cardModel.testEvidence === 'pass',
    'B06 kartı: test kaydı modelde (kanıt pass)', cardModel && (cardModel.testEvidence + '/' + cardModel.tests.length));
  ok(!!cardModel && cardModel.passed === 3 && cardModel.failed === 0,
    'B06 kartı: 3 geçti · 0 başarısız', cardModel && (cardModel.passed + ' geçti · ' + cardModel.failed + ' başarısız'));
  ok(!!cardModel && cardModel.files.length >= 2,
    'B06 kartı: iki değişen dosya satırı', cardModel && cardModel.files.length);

  info('  yerel sağlayıcı kanıtı: koşu ' + (summary && summary.reason)
    + ' · adım ' + (summary && summary.steps)
    + ' · istek ' + requests.length
    + ' · kimlik başlığı yok'
    + ' · test kanıtı ' + (cardModel && cardModel.testEvidence)
    + ' · kart durumu ' + (cardModel && cardModel.status)
    + ' · değişen ' + (cardModel && cardModel.files.length) + ' dosya');
  info('  kendi anahtarı kanıtı: koşu ' + (ownRun.summary && ownRun.summary.reason)
    + ' · istek ' + ownEndpoint.requests.length
    + ' · Authorization: Bearer <anahtar> her istekte'
    + ' · test kanıtı ' + (ownBash && ownBash.testResult && ownBash.testResult.evidence));
} finally {
  if (localEndpoint) await localEndpoint.close();
  if (ownEndpoint) await ownEndpoint.close();
}

// ══════════════════════════════════════════════════════════════════════════
// 5) CLI PARİTESİ (aynı çözümleme, gerçek süreç)
// ══════════════════════════════════════════════════════════════════════════
info('startpaths · CLI');
function runCli(args, dataDir) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'remona.js'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 90000,
    env: {
      ...process.env,
      REMONA_USER_DATA: dataDir,
      REMONA_MCP_HOME: '',
      REMONA_NO_UPDATE_CHECK: '1',
    },
  });
  return { status: r.status, out: String(r.stdout || ''), err: String(r.stderr || '') };
}

const cliLocalDir = path.join(TMP_ROOT, 'cli-local');
const cliLocal = runCli(['provider', 'add', 'local', '--url', 'http://127.0.0.1:11434/v1'], cliLocalDir);
ok(cliLocal.status === 0 && /eklendi:/.test(cliLocal.out),
  'CLI: provider add local yerel çözümle', (cliLocal.out + cliLocal.err).trim().slice(0, 180));
ok(cliLocal.out.includes('hesap istenmez') || cliLocal.err.includes('hesap istenmez'),
  'CLI: yerel yol hesap istemediğini yazar', (cliLocal.out + cliLocal.err).trim().slice(0, 180));

const cliAccountDir = path.join(TMP_ROOT, 'cli-account');
const cliAccount = runCli(['provider', 'add', 'account'], cliAccountDir);
const accountText = (cliAccount.out + cliAccount.err).trim();
ok(cliAccount.status !== 0 && /giriş gerekli/i.test(accountText),
  'CLI: provider add account jetonsuzken açık ret', accountText.slice(0, 180));
ok(/remona login/.test(accountText), 'CLI: ret çözümü `remona login` olarak söylenir', accountText.slice(0, 180));

// ══════════════════════════════════════════════════════════════════════════
// TABLO + SONUÇ
// ══════════════════════════════════════════════════════════════════════════
const widths = [
  16,
  Math.max(...tableRows.map((r) => r[1].length)) + 2,
  9,
];
console.log('\nBaşlangıç yolu tablosu');
console.log('  ' + 'yol'.padEnd(widths[0]) + 'çözümleme'.padEnd(widths[1]) + 'hesap?'.padEnd(widths[2]) + 'örnek görev');
for (const row of tableRows) {
  console.log('  ' + row[0].padEnd(widths[0]) + row[1].padEnd(widths[1]) + row[2].padEnd(widths[2]) + row[3]);
}

const total = pass + fail;
console.log(`\nstartpaths: ${fail ? 'FAIL' : 'PASS'} · ${pass}/${total} geçti`);
if (fail) {
  for (const f of failures) console.log('  ✗ ' + f);
}

// Geçici ağaç temizliği (başarısızken de). Süreç AÇIKÇA kapatılır: ajan
// koşusundan kalan izleyici/zamanlayıcı tutamaçları kapıyı asılı bırakmasın.
try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* kilitli */ }
process.exit(fail ? 1 : 0);
