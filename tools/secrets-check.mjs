#!/usr/bin/env node
// secrets-check — sırların OS kasasında saklanması (WP-0.2 kabul kapısı).
//
// Neyi ölçer:
//   1. GÖÇ: düz metin providers.json ilk açılışta `enc:v1:` zarflarına çevrilir;
//      dosyada hiçbir düz metin sır kalmaz.
//   2. TUR: aynı kasa ile yeniden açıldığında anahtar/jeton/arama/görsel
//      anahtarları birebir çözülür.
//   3. KİLİTLİ: kasa yokken zarf SİLİNMEZ; kayıt `keyLocked` işaretlenir,
//      yeniden yazım zarfı aynen korur (veri kaybı yok).
//   4. BOZUK ZARF: çözülemeyen zarf da korunur (sessiz silme yok).
//   5. GERİ DÖNÜŞ: kasa yoksa 0600 düz metin + `secretState.fallback` dürüst.
//   6. SIZINTI: renderer'a giden `list()`/`secretState()` sır ya da zarf taşımaz.
//   7. CANLI: gerçek Electron safeStorage (varsa) şifreler/çözer; yoksa
//      geri dönüşün dürüst olduğunu doğrular (Linux keyring'siz).
//
// Kullanım: node tools/secrets-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const {
  ProviderStore,
  collectChatTree,
  removeChatsFromStore,
  deleteChatDerivatives,
  deleteProviderDerivatives,
  deleteRunLedgerFiles,
  deleteAttachmentFiles,
  deleteScopedEntries,
  purgeSearchCache,
} = require(path.join(appDir, 'providers', 'store.js'));
const { isSealed, diagnosticForVault } = require(path.join(appDir, 'providers', 'secrets.js'));
const { createLogger } = require(path.join(appDir, 'logger.js'));
const { MASK, createStats, redactText, redactDeep } = require(path.join(appDir, 'providers', 'redact.js'));
const { writeSupportBundle } = require(path.join(appDir, 'providers', 'support-bundle.js'));
const { publicProvider, hasCredential } = require(path.join(appDir, 'providers', 'catalog.js'));
const electronPath = require('electron');

// B08 sentinel: her koşuda yeni rastgele gövde — sabit bir dize testin
// kendisini "ezberlenmiş" hâle getirirdi. Desen `sk-SENTINEL-<hex>`.
const SENTINEL = 'sk-SENTINEL-' + crypto.randomBytes(8).toString('hex');

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra: String(extra || '') });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-secrets-'));
const cleanup = [];
function mkdir(prefix) {
  const d = fs.mkdtempSync(path.join(tmp, prefix));
  cleanup.push(d);
  return d;
}

// ── sahte kasa: gerçek şifreleme değil, zarf biçimini ve akışı sınar ──────
function fakeVault({ available = true } = {}) {
  return {
    available: () => available,
    backend: () => (available ? 'test-keyring' : ''),
    seal: (plain) => 'enc:v1:' + Buffer.from('T' + String(plain), 'utf8').toString('base64'),
    open: (sealed) => {
      if (!isSealed(sealed)) throw new Error('zarf biçimi geçersiz');
      const raw = Buffer.from(String(sealed).slice('enc:v1:'.length), 'base64').toString('utf8');
      if (raw[0] !== 'T') throw new Error('zarf bozuk');
      return raw.slice(1);
    },
  };
}

const SECRETS = {
  apiKey: 'sk-test-plain-123',
  accessToken: 'oauth-access-plain-abc',
  refreshToken: 'oauth-refresh-plain-def',
  search: 'custom-search-plain-xyz',
  image: 'img-plain-987',
};

function plainFile() {
  return {
    version: 1,
    savedAt: 1,
    providers: [{
      id: 'p_test',
      preset: 'custom',
      name: 'Test',
      baseUrl: 'https://custom-api.example/v1',
      kind: 'openai',
      enabled: true,
      apiKey: SECRETS.apiKey,
      oauth: {
        type: 'remona',
        clientId: 'c1',
        accessToken: SECRETS.accessToken,
        refreshToken: SECRETS.refreshToken,
        expiresAt: 9999999999999,
        scope: 'models',
        account: 'user@example.com',
      },
      models: [],
      createdAt: 1,
      updatedAt: 1,
    }],
    search: { customSearchKey: SECRETS.search, customSearchUrl: '', searxngUrl: '', backendOrder: [], backendOff: [] },
    imageGen: { enabled: true, provider: 'custom', baseUrl: 'https://custom-image.example/v1', apiKey: SECRETS.image, model: 'img-gen-1', size: '1024x1024' },
  };
}

function writePlain(dir) {
  const file = path.join(dir, 'providers.json');
  fs.writeFileSync(file, JSON.stringify(plainFile(), null, 2), 'utf8');
  return file;
}

const allSecrets = Object.values(SECRETS);
const bodyHasSecret = (text) => allSecrets.some((s) => text.includes(s));

// ── 1) göç + şifreleme turu ────────────────────────────────────────────────
const dirA = mkdir('goc-');
{
  writePlain(dirA);
  const logs = [];
  const store = new ProviderStore({ dir: dirA, log: (m) => logs.push(m), vault: fakeVault() });
  check('göç: kasa açılmadan önce kilit yok (düz metin okunur)', store.get('p_test').apiKey === SECRETS.apiKey);
  const unlocked = store.unlockSecrets();
  const body = fs.readFileSync(path.join(dirA, 'providers.json'), 'utf8');
  const parsed = JSON.parse(body);
  check('göç: unlockSecrets true', unlocked === true);
  check('göç: dosyada düz metin sır YOK', !bodyHasSecret(body), bodyHasSecret(body) ? 'sır bulundu' : '');
  check('göç: sağlayıcı anahtarı zarflı', isSealed(parsed.providers[0].apiKey), parsed.providers[0].apiKey);
  check('göç: OAuth jetonları zarflı',
    isSealed(parsed.providers[0].oauth.accessToken) && isSealed(parsed.providers[0].oauth.refreshToken));
  check('göç: arama anahtarı zarflı', isSealed(parsed.search.customSearchKey), parsed.search.customSearchKey);
  check('göç: görsel anahtarı zarflı', isSealed(parsed.imageGen.apiKey), parsed.imageGen.apiKey);
  check('göç: dosya biçimi işareti', parsed.secrets === 'safeStorage-v1', parsed.secrets);
  check('göç: bellekte anahtar çözük', store.get('p_test').apiKey === SECRETS.apiKey);
  check('göç: bellekte jeton çözük',
    store.get('p_test').oauth.accessToken === SECRETS.accessToken
    && store.get('p_test').oauth.refreshToken === SECRETS.refreshToken);
  check('göç: bellekte arama/görsel çözük',
    store.getSearch().customSearchKey === SECRETS.search && store.getImageGen().apiKey === SECRETS.image);
}

// ── 2) yeniden açılış: çözme + gereksiz yazım yok ─────────────────────────
{
  const before = fs.readFileSync(path.join(dirA, 'providers.json'), 'utf8');
  const store = new ProviderStore({ dir: dirA, vault: fakeVault() });
  check('açılış: zarf kasa varken çözülür', store.get('p_test').apiKey === SECRETS.apiKey);
  store.unlockSecrets();
  const after = fs.readFileSync(path.join(dirA, 'providers.json'), 'utf8');
  check('açılış: düz metin yoksa dosya yeniden YAZILMAZ', before === after);
  check('açılış: secretState şifreli',
    store.secretState().available === true && store.secretState().fallback === false
    && store.secretState().locked === 0, JSON.stringify(store.secretState()));
}

// ── 3) kasa YOK: zarf korunur, kilit dürüst ────────────────────────────────
{
  const file = path.join(dirA, 'providers.json');
  const before = JSON.parse(fs.readFileSync(file, 'utf8'));
  const store = new ProviderStore({ dir: dirA, vault: fakeVault({ available: false }) });
  const rec = store.get('p_test');
  check('kilit: anahtar bellekte boş', rec.apiKey === '', rec.apiKey);
  check('kilit: kayıt keyLocked', rec.keyLocked === true);
  check('kilit: OAuth özeti kilitli görünür', rec.oauth && rec.oauth.locked === true && rec.oauth.account === 'user@example.com');
  const pub = publicProvider(rec);
  check('kilit: publicProvider hasKey + keyLocked',
    pub.hasKey === true && pub.keyLocked === true && pub.oauth && pub.oauth.connected === true && pub.oauth.locked === true,
    JSON.stringify({ hasKey: pub.hasKey, keyLocked: pub.keyLocked, oauth: pub.oauth }));
  check('kilit: hasCredential kimliği tanır', hasCredential(rec) === true);
  check('kilit: secretState dürüst',
    store.secretState().fallback === true && store.secretState().locked === 1,
    JSON.stringify(store.secretState()));
  check('kilit: sır sızdırmaz (publicProvider)', !bodyHasSecret(JSON.stringify(pub)) && !JSON.stringify(pub).includes('enc:v1:'));
  // Yeniden yazım zarfları KORUMALI.
  check('kilit: save başarılı', store.save() === true);
  const after = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('kilit: anahtar zarfı korunur', after.providers[0].apiKey === before.providers[0].apiKey && isSealed(after.providers[0].apiKey));
  check('kilit: OAuth zarfları korunur',
    after.providers[0].oauth.accessToken === before.providers[0].oauth.accessToken
    && after.providers[0].oauth.refreshToken === before.providers[0].oauth.refreshToken);
  check('kilit: arama/görsel zarfları korunur',
    after.search.customSearchKey === before.search.customSearchKey && after.imageGen.apiKey === before.imageGen.apiKey);
}

// ── 4) bozuk zarf: çözülemez ama silinmez ─────────────────────────────────
{
  const dir = mkdir('bozuk-');
  const bad = plainFile();
  bad.providers[0].apiKey = 'enc:v1:!!!bozuk';
  bad.providers[0].oauth = null;
  bad.search = {};
  bad.imageGen = {};
  fs.writeFileSync(path.join(dir, 'providers.json'), JSON.stringify(bad, null, 2), 'utf8');
  const store = new ProviderStore({ dir, vault: fakeVault() });
  const rec = store.get('p_test');
  check('bozuk: kayıt korunur', !!rec);
  check('bozuk: kilitli işaretlenir', rec.keyLocked === true && rec.apiKey === '');
  store.save();
  const after = JSON.parse(fs.readFileSync(path.join(dir, 'providers.json'), 'utf8'));
  check('bozuk: zarf aynen yazılır', after.providers[0].apiKey === 'enc:v1:!!!bozuk', after.providers[0].apiKey);
}

// ── 5) kasa yokken düz metin geri dönüşü (0600) ───────────────────────────
{
  const dir = mkdir('duz-');
  writePlain(dir);
  const store = new ProviderStore({ dir, vault: fakeVault({ available: false }) });
  check('düz: unlock false (kasa yok)', store.unlockSecrets() === false);
  check('düz: secretState fallback', store.secretState().fallback === true && store.secretState().available === false);
  store.save();
  const file = path.join(dir, 'providers.json');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('düz: biçim işareti plaintext-0600', parsed.secrets === 'plaintext-0600', parsed.secrets);
  check('düz: anahtar korunur (kayıp yok)', parsed.providers[0].apiKey === SECRETS.apiKey);
}

// ── 6) setter'lar zarfı tazeler (OAuth yenileme, anahtar değişimi) ────────
{
  const dir = mkdir('setter-');
  writePlain(dir);
  const store = new ProviderStore({ dir, vault: fakeVault() });
  store.unlockSecrets();
  const file = path.join(dir, 'providers.json');
  store.setOAuth('p_test', {
    type: 'remona', clientId: 'c1', accessToken: 'oauth-NEW-access',
    refreshToken: 'oauth-NEW-refresh', expiresAt: 9999999999999, scope: 'models', account: 'user@example.com',
  });
  let body = fs.readFileSync(file, 'utf8');
  check('setter: yeni OAuth jetonları zarflı',
    isSealed(JSON.parse(body).providers[0].oauth.accessToken) && !body.includes('oauth-NEW-access'));
  store.patchOAuth('p_test', { accessToken: 'oauth-PATCH-access' });
  body = fs.readFileSync(file, 'utf8');
  check('setter: yenilenen jeton zarflı', !body.includes('oauth-PATCH-access') && isSealed(JSON.parse(body).providers[0].oauth.accessToken));
  store.update('p_test', { clearKey: true });
  body = fs.readFileSync(file, 'utf8');
  check('setter: clearKey zarfı siler', JSON.parse(body).providers[0].apiKey === '');
  store.update('p_test', { apiKey: 'sk-after-clear' });
  body = fs.readFileSync(file, 'utf8');
  check('setter: yeni anahtar zarflanır', !body.includes('sk-after-clear') && isSealed(JSON.parse(body).providers[0].apiKey));
  store.setSearch({ customSearchKey: 'custom-search-NEW-key' });
  store.setImageGen({ apiKey: 'img-NEW-key' });
  body = fs.readFileSync(file, 'utf8');
  check('setter: arama/görsel anahtarı zarflanır',
    !body.includes('custom-search-NEW-key') && !body.includes('img-NEW-key')
    && isSealed(JSON.parse(body).search.customSearchKey) && isSealed(JSON.parse(body).imageGen.apiKey));

  const dOff = diagnosticForVault({ available: () => false, backend: () => '' });
  const dWeak = diagnosticForVault({ available: () => true, backend: () => 'basic_text' });
  const dStrong = diagnosticForVault({ available: () => true, backend: () => 'gnome_libsecret' });
  check('M1: diagnosticForVault kasa yok/basic_text durumlarını zayıf işaretler',
    dOff.weak === true && !!dOff.warning && dWeak.weak === true && /basic_text/.test(dWeak.warning)
    && dStrong.weak === false && dStrong.warning === '');
}

// ── 7) renderer'a sızıntı yok ─────────────────────────────────────────────
{
  const store = new ProviderStore({ dir: dirA, vault: fakeVault() });
  const listJson = JSON.stringify(store.list());
  const stateJson = JSON.stringify(store.secretState());
  check('sızıntı: list() sır/zarf taşımaz', !bodyHasSecret(listJson) && !listJson.includes('enc:v1:'));
  check('sızıntı: secretState sır/zarf taşımaz', !bodyHasSecret(stateJson) && !stateJson.includes('enc:v1:'));
}

// ── 9) B08 — redaksiyon matrisi (saf) ──────────────────────────────────────
{
  // Her sır biçimi: sentinel METNİN İÇİNDE ve çıktıda 0 kez geçmeli.
  const shapes = [
    ['sk anahtarı', 'sağlayıcı anahtarı: ' + SENTINEL],
    ['Bearer', 'Authorization: Bearer ' + SENTINEL],
    ['enc zarfı', 'enc:v1:' + SENTINEL],
    ['apiKey=', 'apiKey=' + SENTINEL],
    ['api_key:', 'api_key: ' + SENTINEL],
    ['token=', 'token=' + SENTINEL],
    ['secret:', 'secret: ' + SENTINEL],
    ['password=', 'password=' + SENTINEL],
    ['authorization Basic', 'authorization: Basic ' + Buffer.from(SENTINEL).toString('base64')],
    ['JSON apiKey', '{"apiKey":"' + SENTINEL + '"}'],
    ['URL kimlik bilgisi', 'https://user:' + SENTINEL + '@example.com/x'],
  ];
  for (const [name, input] of shapes) {
    const st = createStats();
    const out = redactText(input, st);
    check('redaksiyon: ' + name + ' maskelendi',
      !out.includes(SENTINEL) && out.includes(MASK) && st.redactions > 0, out);
  }

  // Sıradan metin DEĞİŞMEZ: yanlış pozitif günlüğü okunamaz yapardı.
  const ordinary = [
    'sk-learn ve task-123 metni; monkey business',
    'Bearer token belgesi (örnek)',
    'not: yarın devam',
    'disk-full hatası',
  ];
  for (const text of ordinary) {
    const st = createStats();
    const out = redactText(text, st);
    check('redaksiyon: sıradan metin korunur — ' + text.slice(0, 24), out === text && st.redactions === 0, out);
  }

  const stDeep = createStats();
  const deep = redactDeep({
    theme: 'dark',
    apiKey: SENTINEL,
    nested: { token: SENTINEL },
    oauth: { accessToken: SENTINEL },
    note: 'değer ' + SENTINEL,
  }, stDeep);
  const deepText = JSON.stringify(deep);
  check('redaksiyon: nesne anahtarı apiKey/oauth/token maskelenir',
    deep.apiKey === MASK && deep.oauth === MASK && deep.nested.token === MASK
    && deep.theme === 'dark' && !deepText.includes(SENTINEL) && stDeep.redactions >= 3, deepText);
}

// ── 10) B08 — günlük sentinel kapısı ───────────────────────────────────────
{
  const dir = mkdir('b08-log-');
  const lg = createLogger({ dir });
  lg.line('providers', 'hata: apiKey=' + SENTINEL);
  lg.line(SENTINEL, 'kapsam ' + SENTINEL);
  lg.line('main', 'Authorization: Bearer ' + SENTINEL);
  lg.line('main', 'sıradan satır korunur');
  const files = fs.readdirSync(dir);
  const body = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const hits = body.split(SENTINEL).length - 1;
  check('günlük: sentinel 0 kez (dosya: ' + files.length + ')', hits === 0, 'occ=' + hits);
  check('günlük: maske yazıldı', body.includes(MASK));
  check('günlük: sıradan satır korunur', body.includes('sıradan satır korunur'));
}

// ── 11) B08 — redakte destek paketi sentinel kapısı ────────────────────────
{
  const promptMarker = 'PROMPT-' + SENTINEL;
  const answerMarker = 'ANSWER-' + SENTINEL;
  const out = path.join(tmp, 'b08-destek.json');
  const info = writeSupportBundle({
    outPath: out,
    now: 1_700_000_000_000,
    app: { version: '0.0.0-b08', platform: 'test', arch: 'x64', node: 'v0', electron: '0' },
    config: {
      theme: 'dark',
      defaultModel: 'p_x::m1',
      apiKey: SENTINEL,
      automations: [{ prompt: promptMarker }],
      browser: { width: 500, url: 'https://example.com/?token=' + SENTINEL },
      workspace: 'C:/ws',
    },
    providers: [{
      id: 'p_x', name: 'Test', baseUrl: 'https://custom-api.example/v1',
      apiKey: SENTINEL, oauth: { accessToken: SENTINEL },
      models: [{ id: 'm1', name: 'M1' }],
    }],
    logTail: [{ kind: 'main', text: 'hata apiKey=' + SENTINEL, ts: 1 }],
    runs: [{ runId: 'r1', chatId: 'c1', size: 10, mtime: 2, prompt: promptMarker, answer: answerMarker }],
  });
  const body = fs.readFileSync(out, 'utf8');
  const hits = body.split(SENTINEL).length - 1;
  const bundle = JSON.parse(body);
  check('paket: sentinel 0 kez', info.ok === true && hits === 0, 'occ=' + hits + ' ' + (info.error || ''));
  check('paket: redactions sayacı sıfırdan büyük', bundle.redactions > 0, 'redactions=' + bundle.redactions);
  check('paket: config yalnız beyaz liste (automations yok, sır maskeli)',
    bundle.config.theme === 'dark' && bundle.config.apiKey === MASK && !('automations' in bundle.config),
    JSON.stringify(bundle.config));
  check('paket: sağlayıcı anahtarı maskeli, model kimliği var',
    bundle.providers[0] && bundle.providers[0].apiKey === MASK
    && bundle.providers[0].hasKey === true && bundle.providers[0].model === 'm1');
  check('paket: koşu özeti kimlik taşır, istem/cevap taşımaz',
    bundle.runs.count === 1 && bundle.runs.ids[0].runId === 'r1'
    && !body.includes(promptMarker) && !body.includes(answerMarker));
  check('paket: günlük satırı maskeli', bundle.logs.length === 1 && bundle.logs[0].includes(MASK));
  check('paket: içerik kapsamı açıkça yazılı',
    bundle.contents.chatContent === false && bundle.contents.prompts === false
    && bundle.contents.answers === false && bundle.contents.apiKeys === false);
  check('paket: sayaçlar raporlanır',
    info.counts.providers === 1 && info.counts.runs === 1 && info.counts.logs === 1,
    JSON.stringify(info.counts));
}

// ── 12) GERÇEK sağlayıcı yedeği ayrı yoldur: anahtar turu KORUNUR ─────────
{
  const dir = mkdir('b08-yedek-');
  const src = new ProviderStore({ dir, vault: fakeVault(), log: () => {} });
  const created = src.create({
    presetId: 'custom', name: 'B08 Yedek', baseUrl: 'https://custom-api.example/v1',
    apiKey: SENTINEL,
  });
  const exported = src.exportBundle();
  check('yedek (bilinçli yol): paket anahtarı TAŞIR', JSON.stringify(exported).includes(SENTINEL));
  const storeBody = fs.readFileSync(path.join(dir, 'providers.json'), 'utf8');
  check('yedek: geçici store dosyası sentinel içermez (zarf)',
    !storeBody.includes(SENTINEL) && storeBody.includes('enc:v1:'));
  const dst = new ProviderStore({ dir: mkdir('b08-yedek-alan-'), vault: fakeVault(), log: () => {} });
  const imp = dst.importRecords(exported);
  check('yedek (bilinçli yol): içe aktarım anahtarı geri getirir',
    imp.added === 1 && dst.get(created.provider.id).apiKey === SENTINEL,
    JSON.stringify(imp));
}

// ── 13) B08 — silme türevleri kapsar + idempotent ─────────────────────────
{
  const root = mkdir('b08-sil-');
  const ws = path.join(root, 'ws');
  const data = path.join(root, 'userData');
  const attDir = path.join(data, 'attachments');
  const cacheDir = path.join(data, 'search-cache');
  const providerDir = path.join(data, 'remona-desktop');
  for (const d of [ws, attDir, cacheDir, providerDir]) fs.mkdirSync(d, { recursive: true });

  const attId = '11111111-2222-3333-4444-555555555555';
  const runDir = path.join(ws, '.remona', 'runs', 'c1');
  const recallDir = path.join(ws, '.remona', 'recall');
  const memoryDir = path.join(ws, '.remona', 'memory');
  for (const d of [runDir, recallDir, memoryDir]) fs.mkdirSync(d, { recursive: true });
  const runFile = path.join(runDir, 'r1.jsonl');
  fs.writeFileSync(runFile, '{"runId":"r1"}\n', 'utf8');
  fs.writeFileSync(path.join(recallDir, 'c1.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(recallDir, 'c2.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(memoryDir, 'c1.json'), '{}', 'utf8');
  fs.writeFileSync(path.join(ws, '.remona', 'memory.md'),
    '- 2026-12-14: sohbet notu <!-- chat:c1 -->\n- 2026-12-14: proje notu korunur\n', 'utf8');
  fs.writeFileSync(path.join(attDir, attId + '.png'), 'x');
  fs.writeFileSync(path.join(attDir, 'other.png'), 'y');
  fs.writeFileSync(path.join(cacheDir, 'a.json'), '{}');
  fs.writeFileSync(path.join(cacheDir, 'b.tmp'), 'x');
  fs.writeFileSync(path.join(cacheDir, 'keep.txt'), 'k');

  const store = new ProviderStore({ dir: providerDir, vault: fakeVault(), log: () => {} });
  const created = store.create({
    presetId: 'custom', name: 'Silinecek', baseUrl: 'https://custom-api.example/v1',
    apiKey: 'sk-silme-anahtari',
  });
  const pid = created.provider.id;
  store.setModels(pid, [{ id: 'm1', name: 'M1' }]);
  store.setLastTest(pid, { ok: true, detail: 'ok' });
  store.flushSave();
  const recBefore = store.get(pid);

  const doc = {
    version: 1,
    chats: [
      { id: 'c1', workspace: ws, messages: [{ role: 'user', attachments: [{ id: attId }] }] },
      { id: 'c2', workspace: ws, sub: { parentId: 'c1' }, messages: [] },
      { id: 'keep', workspace: ws, messages: [] },
    ],
  };
  const before = {
    chats: doc.chats.length,
    runs: 1,
    attachments: 1,
    recall: fs.readdirSync(recallDir).length,
    memory: 2,
    searchCache: 2,
    provider: recBefore ? 1 : 0,
    modelCache: recBefore.models.length,
    lastTest: recBefore.lastTest ? 1 : 0,
  };

  const tree = collectChatTree(doc, 'c1');
  check('silme: sohbet ağacı alt ajanı toplar', tree.presentIds.sort().join(',') === 'c1,c2', tree.presentIds.join(','));
  const rem = removeChatsFromStore(doc, 'c1');
  check('silme: sohbet kayıtları düşer, ilgisiz kalır',
    rem.removed.sort().join(',') === 'c1,c2' && doc.chats.length === 1 && doc.chats[0].id === 'keep');

  const del1 = deleteChatDerivatives({
    workspaceRoot: ws,
    chatId: 'c1',
    runFiles: [runFile],
    attachmentIds: rem.attachmentIds,
    attachmentsDir: attDir,
    searchCacheDir: cacheDir,
  });
  check('silme: türev sayaçları (koşu/ek/hatırlama/bellek/önbellek)',
    del1.removed.runs === before.runs && del1.removed.attachments === before.attachments
    && del1.removed.recall === 1 && del1.removed.memory === before.memory
    && del1.removed.searchCache === before.searchCache,
    JSON.stringify(del1));
  check('silme: koşu defteri klasörü kalmadı', !fs.existsSync(runDir));
  check('silme: ek dosyası gitti, ilgisiz ek kaldı',
    !fs.existsSync(path.join(attDir, attId + '.png')) && fs.existsSync(path.join(attDir, 'other.png')));
  check('silme: hatırlama girdisi yalnız silinen sohbet için gitti',
    fs.readdirSync(recallDir).join(',') === 'c2.json');
  check('silme: sohbet etiketli bellek satırı gitti, proje notu kaldı',
    (() => {
      const text = fs.readFileSync(path.join(ws, '.remona', 'memory.md'), 'utf8');
      return !text.includes('chat:c1') && text.includes('proje notu korunur')
        && fs.readdirSync(memoryDir).length === 0;
    })());
  check('silme: arama önbelleği temizlendi, yabancı dosya kaldı',
    fs.readdirSync(cacheDir).join(',') === 'keep.txt');

  check('silme: sağlayıcı kaydı taşındı (model önbelleği/son test)',
    before.provider === 1 && before.modelCache === 1 && before.lastTest === 1, JSON.stringify(before));
  const prov1 = deleteProviderDerivatives({ store, providerId: pid });
  check('silme: sağlayıcı türev sayaçları',
    prov1.ok === true && prov1.removed.provider === 1
    && prov1.removed.modelCache === before.modelCache && prov1.removed.lastTest === before.lastTest,
    JSON.stringify(prov1));
  check('silme: sağlayıcı kaydı yok', store.get(pid) === null);
  check('silme: sağlayıcı yedeği korunur (kurtarma yolu)',
    fs.readdirSync(providerDir).some((f) => /^providers\.json\.bak-\d+$/.test(f)));

  // İDEMPOTENT: ikinci koşu hata değil, sıfır sayaç.
  const del2 = deleteChatDerivatives({
    workspaceRoot: ws, chatId: 'c1', runFiles: [runFile],
    attachmentIds: rem.attachmentIds, attachmentsDir: attDir, searchCacheDir: cacheDir,
  });
  const prov2 = deleteProviderDerivatives({ store, providerId: pid });
  check('silme: ikinci koşu idempotent (sıfır sayaç)',
    del2.total === 0 && Object.values(del2.removed).every((n) => n === 0), JSON.stringify(del2));
  check('silme: sağlayıcı ikinci koşu idempotent',
    prov2.ok === true && prov2.total === 0 && prov2.alreadyGone === true, JSON.stringify(prov2));

  // SINIR: `..` ve kök dışı yol silinmez.
  const outside = path.join(root, 'outside.json');
  fs.writeFileSync(outside, 'kalsın', 'utf8');
  const bad = deleteChatDerivatives({ workspaceRoot: ws, chatId: '..' });
  check('silme: `..` kimliği kök dışına çıkmaz',
    bad.total === 0 && fs.existsSync(path.join(ws, '.remona')) && fs.existsSync(outside));

  // BOŞ YOL = süreç cwd'si olurdu: hiçbir yardımcı boş yolu kabul etmez.
  // (Bu kapı bir kez eksikti; kök dizindeki package.json'ı silebiliyordu.)
  check('silme: boş yol cwd silmez',
    deleteRunLedgerFiles('', []) === 0
    && deleteAttachmentFiles('', ['11111111-2222-3333-4444-555555555555']) === 0
    && deleteScopedEntries('', 'c1') === 0
    && purgeSearchCache('') === 0
    && purgeSearchCache(ws) === 0,
    'boş/kötü yol kapısı');

  fs.rmSync(root, { recursive: true, force: true });
}


// ── 8) CANLI Electron safeStorage turu ────────────────────────────────────
{
  const dir = mkdir('canli-');
  writePlain(dir);
  const probeDir = mkdir('probe-');
  fs.writeFileSync(path.join(probeDir, 'package.json'), JSON.stringify({
    name: 'remona-secrets-probe', version: '0.0.0', main: 'main.js',
  }, null, 2));
  fs.writeFileSync(path.join(probeDir, 'main.js'), `
'use strict';
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const out = process.env.REMONA_PROBE_OUT;
const appDir = process.env.REMONA_APP_DIR;
const dir = process.env.REMONA_PROBE_DATA;
function finish(obj) { try { fs.writeFileSync(out, JSON.stringify(obj)); } catch { /* kapı görür */ } app.quit(); }
app.setPath('userData', path.join(__dirname, 'userData'));
app.whenReady().then(() => {
  try {
    const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
    const { createVault } = require(path.join(appDir, 'providers', 'secrets.js'));
    const vault = createVault();
    const before = vault.available();
    const store = new ProviderStore({ dir, vault, log: () => {} });
    store.unlockSecrets();
    const body = fs.readFileSync(path.join(dir, 'providers.json'), 'utf8');
    const rec = store.get('p_test');
    finish({
      ok: true,
      available: before,
      state: store.secretState(),
      encryptedOnDisk: body.includes('enc:v1:'),
      plainOnDisk: body.includes('sk-test-plain-123'),
      decrypted: rec && rec.apiKey === 'sk-test-plain-123',
    });
  } catch (e) {
    finish({ ok: false, error: String((e && e.message) || e) });
  }
});
setTimeout(() => finish({ ok: false, error: 'zaman aşımı' }), 20000);
`, 'utf8');

  const out = path.join(probeDir, 'probe.json');
  const run = spawnSync(electronPath, [probeDir], {
    cwd: appDir,
    env: {
      ...process.env,
      REMONA_APP_DIR: appDir,
      REMONA_PROBE_DATA: dir,
      REMONA_PROBE_OUT: out,
    },
    encoding: 'utf8',
    timeout: 45000,
  });
  let data = null;
  try { data = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* aşağıda */ }
  const d = data || {};
  check('canlı: Electron probu çalıştı', d.ok === true, d.error || `çıkış ${run.status} ${String(run.stderr || '').slice(-160)}`);
  if (d.ok) {
    if (d.available === true) {
      check('canlı: safeStorage VAR — dosya şifreli', d.encryptedOnDisk === true);
      check('canlı: safeStorage VAR — düz metin YOK', d.plainOnDisk === false);
      check('canlı: safeStorage VAR — anahtar çözüldü', d.decrypted === true);
      check('canlı: secretState available', d.state && d.state.available === true && d.state.fallback === false);
    } else {
      check('canlı: kasa YOK — dürüst geri dönüş (düz metin)', d.plainOnDisk === true && d.encryptedOnDisk === false);
      check('canlı: kasa YOK — secretState fallback', d.state && d.state.fallback === true);
    }
  } else {
    check('canlı: safeStorage şifreleme turu', false, d.error);
    check('canlı: safeStorage düz metin kontrolü', false);
    check('canlı: safeStorage çözme', false);
    check('canlı: secretState', false);
  }
}

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* kilitli kalsın */ }

// ── rapor ──────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.pass);
console.log(`— sır kasası kapısı — ${results.length - failed.length}/${results.length} geçti`);
for (const r of results) {
  if (!r.pass) console.log('  FAIL ' + r.name + (r.extra ? ' — ' + r.extra : ''));
}
if (failed.length) process.exit(1);
