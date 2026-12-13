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
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
const { isSealed, diagnosticForVault } = require(path.join(appDir, 'providers', 'secrets.js'));
const { publicProvider, hasCredential } = require(path.join(appDir, 'providers', 'catalog.js'));
const electronPath = require('electron');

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
