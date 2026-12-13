#!/usr/bin/env node
// reMona — GÜNCELLEME akışı kontrolü (Electron'suz, AĞSIZ).
//
// Kapsam:
//   A) sürüm karşılaştırması (ön sürüm yayından eskidir)
//   B) manifesto doğrulaması: sha256 ZORUNLU; indirme adresi https + izinli alan
//      adı; .exe; biçimsiz sürüm/boyut reddedilir (uydurma yayın kurulamaz)
//   C) uçtan uca akış (sahte fetch + geçici dizin): denetle → indir (sha256
//      eşleşiyor) → hazır; ikinci indirme diskten karşılanır; zaman aşımı
//      penceresi ağ isteğini tekrarlamaz
//   D) RED yolları: sha256 uyuşmazlığı ve boyut uyuşmazlığı dosyayı bırakmaz
//      (yarım dosya kurulmaz), kurulum paketlenmemiş kopyada çalışmaz
//   E) politika: atlanan sürüm otomatik denetimde yeniden sorulmaz; zorunlu
//      sürüm (minVersion) işaretlenir; otomatik denetim kapatılabilir
//   F) kablolama: main.js IPC uçları, preload köprüsü, panel + kenar çubuğu
//      işaretlemesi ve NSIS sessiz kurulum bayrakları yerinde
//
// Kullanım: node tools/update-check.mjs        (bitince PASS/FAIL)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdtemp } from './tmp.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const updaterModule = require(path.join(ROOT, 'updater.js'));
const { createUpdater, parseManifest, manifestSigningPayload, compareVersions, DEFAULT_RELEASE_PUBLIC_KEY } = updaterModule;
const MANIFEST_URL = updaterModule.DEFAULT_MANIFEST_URL;

const { publicKey: TEST_PUB_KEY, privateKey: TEST_PRIV_KEY } = crypto.generateKeyPairSync('ed25519');
const TEST_PUB_PEM = TEST_PUB_KEY.export({ type: 'spki', format: 'pem' });
const signManifest = (m, privKey = TEST_PRIV_KEY) => {
  const canonical = manifestSigningPayload({
    version: m.version,
    sha256: m.sha256,
    size: m.size,
    url: m.url,
    minVersion: m.minVersion || '',
  });
  return {
    ...m,
    signatureAlg: 'ed25519',
    signature: crypto.sign(null, Buffer.from(canonical, 'utf8'), privKey).toString('base64'),
  };
};

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const check = (name, cond, extra = '') => (cond ? ok : bad)(name, extra);

const tmp = [];
function tempDir() {
  const dir = mkdtemp('remona-update-check-');
  tmp.push(dir);
  return dir;
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── A. sürüm karşılaştırması ────────────────────────────────────────────────
check('aynı sürüm = 0', compareVersions('0.8.8', '0.8.8') === 0);
check('yama artışı yeni sürümdür', compareVersions('0.8.9', '0.8.8') === 1);
check('sayısal karşılaştırma (0.8.10 > 0.8.9)', compareVersions('0.8.10', '0.8.9') === 1);
check('minör/major doğru sıralanır', compareVersions('1.0.0', '0.99.99') === 1 && compareVersions('0.9.0', '0.10.0') === -1);
check('ön sürüm yayından ESKİdir', compareVersions('1.0.0-beta.1', '1.0.0') === -1);
check('geçersiz sürüm en eski sayılır', compareVersions('x.y', '0.0.1') === -1);

// ── B. manifesto doğrulaması ────────────────────────────────────────────────
const HASH = 'a'.repeat(64);
const goodManifest = (patch = {}) => ({
  ok: true,
  version: '0.9.0',
  file: 'reMona-Setup-0.9.0.exe',
  url: 'https://remona.net/download/reMona-Setup-0.9.0.exe',
  size: 128 * 1024 * 1024,
  sha256: HASH,
  notes: 'deneme',
  mandatory: false,
  minVersion: '',
  ...patch,
});
const manifestUrl = MANIFEST_URL;
const parseSigned = (m, opts = {}) => parseManifest(signManifest(m), { manifestUrl, publicKeyPem: TEST_PUB_PEM, ...opts });

{
  const r = parseSigned(goodManifest());
  check('geçerli Ed25519 imzalı manifesto kabul edilir', r.ok === true && r.value.version === '0.9.0' && r.value.sha256 === HASH);
  check('dosya adı adresten türetilir', r.ok && r.value.file === 'reMona-Setup-0.9.0.exe');
}
check('Ed25519 imzası eksikse reddedilir', parseManifest(goodManifest(), { manifestUrl, publicKeyPem: TEST_PUB_PEM }).ok === false);
{
  const wrongKey = crypto.generateKeyPairSync('ed25519').privateKey;
  check('yanlış Ed25519 anahtarı reddedilir', parseManifest(signManifest(goodManifest(), wrongKey), { manifestUrl, publicKeyPem: TEST_PUB_PEM }).ok === false);
  const tampered = signManifest(goodManifest());
  tampered.sha256 = 'b'.repeat(64);
  check('imzadan sonra değiştirilmiş sha256 reddedilir', parseManifest(tampered, { manifestUrl, publicKeyPem: TEST_PUB_PEM }).ok === false);
}
check('sha256 eksikse reddedilir', parseManifest(goodManifest({ sha256: '' }), { manifestUrl, publicKeyPem: TEST_PUB_PEM }).ok === false);
check('sha256 biçimsizse reddedilir', parseManifest(goodManifest({ sha256: 'zz' }), { manifestUrl, publicKeyPem: TEST_PUB_PEM }).ok === false);
check('biçimsiz sürüm reddedilir', parseSigned(goodManifest({ version: 'v0.9' })).ok === false);
check('sıfır/absürt boyut reddedilir', parseSigned(goodManifest({ size: 12 })).ok === false);
check('yabancı alan adı reddedilir',
  parseSigned(goodManifest({ url: 'https://kotu.example.com/download/reMona-Setup-0.9.0.exe' })).ok === false);
check('https olmayan indirme reddedilir',
  parseSigned(goodManifest({ url: 'http://kotu.example.com/download/reMona-Setup-0.9.0.exe' })).ok === false);
check('.exe olmayan dosya reddedilir',
  parseSigned(goodManifest({ url: 'https://remona.net/download/reMona-Setup-0.9.0.zip' })).ok === false);
check('ok:false manifesto reddedilir', parseManifest({ ok: false, error: 'yayın yok' }, { manifestUrl, publicKeyPem: TEST_PUB_PEM }).ok === false);
check('paketlenmiş kurulumda 127.0.0.1 http adresi reddedilir',
  parseManifest(signManifest(goodManifest({ url: 'http://127.0.0.1:8111/download/reMona-Setup-0.9.0.exe' })), {
    manifestUrl: 'http://127.0.0.1:8111/api/desktop/latest', packaged: true, publicKeyPem: TEST_PUB_PEM,
  }).ok === false);
check('paketlenmemiş yerel test adresi (127.0.0.1) http olabilir',
  parseManifest(signManifest(goodManifest({ url: 'http://127.0.0.1:8111/download/reMona-Setup-0.9.0.exe' })), {
    manifestUrl: 'http://127.0.0.1:8111/api/desktop/latest', packaged: false, publicKeyPem: TEST_PUB_PEM,
  }).ok === true);

// ── Sahte fetch: manifest + parçalı kurulum dosyası + yönlendirmeler ────────
function fakeFetchFactory({ manifest, bytes, sha256, sizeOverride, failDownload, redirectTo, redirectHops }) {
  const calls = [];
  let hop = 0;
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), redirect: opts.redirect || '' });
    if (String(url).includes('/api/desktop/latest')) {
      if (manifest === 'throw') throw new Error('ağ yok');
      if (manifest === '404') return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => (manifest && manifest._raw ? manifest._raw : signManifest(manifest)),
      };
    }
    if (redirectHops && hop < redirectHops) {
      hop++;
      return { ok: false, status: 302, headers: { get: (k) => (String(k).toLowerCase() === 'location' ? `https://www.remona.net/download/hop-${hop}.exe` : null) } };
    }
    if (redirectTo && hop === 0) {
      hop++;
      return { ok: false, status: 302, headers: { get: (k) => (String(k).toLowerCase() === 'location' ? redirectTo : null) } };
    }
    if (failDownload) return { ok: false, status: 500, headers: { get: () => null }, body: null };
    const total = bytes.length;
    return {
      ok: true,
      status: 200,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-length' ? String(sizeOverride || total) : null) },
      body: (async function* chunked() {
        const CHUNK = 64 * 1024;
        for (let i = 0; i < bytes.length; i += CHUNK) yield bytes.subarray(i, i + CHUNK);
      })(),
      _sha: sha256,
    };
  };
  return { fetchImpl, calls };
}

function makeUpdater({
  dir, current = '0.8.8', manifest, bytes, sha256, packaged = true,
  sizeOverride, failDownload, redirectTo, redirectHops, auto = true,
  onState = () => {}, verifyAuthenticode = null,
}) {
  const { fetchImpl, calls } = fakeFetchFactory({ manifest, bytes, sha256, sizeOverride, failDownload, redirectTo, redirectHops });
  const updater = createUpdater({
    dir,
    current,
    packaged,
    publicKeyPem: TEST_PUB_PEM,
    verifyAuthenticode,
    // Windows yolu (NSIS sessiz .exe) HER platformda sınanabilsin diye kabiliyet
    // açıkça açılır; aksi halde bu denetim macOS koşumunda hep yeşil kalırdı
    // çünkü akış orada kapalıdır (aşağıdaki "kapı" bloğu bunu sınar).
    supported: true,
    manifestUrl: packaged ? MANIFEST_URL : 'http://127.0.0.1:8111/api/desktop/latest',
    fetchImpl,
    log: () => {},
    onState,
    quit: () => {},
  });
  updater.load();
  if (!auto) updater.setAuto(false);
  return { updater, calls };
}

const payload = crypto.randomBytes(3 * 1024 * 1024 + 1234);   // ~3 MB (parçalı akış)
const payloadSha = crypto.createHash('sha256').update(payload).digest('hex');
const localManifest = (patch = {}) => ({
  ok: true,
  version: '0.9.0',
  file: 'reMona-Setup-0.9.0.exe',
  url: 'https://remona.net/download/reMona-Setup-0.9.0.exe',
  size: payload.length,
  sha256: payloadSha,
  notes: 'parçalı akış denemesi',
  mandatory: false,
  minVersion: '',
  ...patch,
});

// ── C. uçtan uca akış ───────────────────────────────────────────────────────
{
  const dir = tempDir();
  const progress = [];
  const { updater, calls } = makeUpdater({
    dir, manifest: localManifest(), bytes: payload, sha256: payloadSha,
    onState: (s) => { if (s.progress) progress.push(s.progress.percent); },
  });
  const s1 = await updater.check({ force: true, reason: 'check' });
  check('denetim: yeni sürüm bulundu', s1.status === 'available' && s1.updateAvailable === true, `${s1.status} / v${s1.latest && s1.latest.version}`);
  const callsAfterCheck = calls.length;
  await updater.check({ force: false });
  check('zaman penceresi: otomatik denetim ağı tekrarlamaz', calls.length === callsAfterCheck, `${callsAfterCheck} → ${calls.length} istek`);

  const d = await updater.download();
  const file = path.join(dir, 'updates', 'reMona-Setup-0.9.0.exe');
  check('indirme: dosya oluştu', d.ok === true && fs.existsSync(file), d.error || file);
  check('indirme: ilerleme bildirildi ve %100 ile bitti', progress.length > 0 && progress[progress.length - 1] === 100,
    `${progress.length} bildirim, son %${progress[progress.length - 1]}`);
  check('indirme: sha256 doğrulandı (durum ready)',
    updater.state().status === 'ready' && updater.state().readyFile === file);
  const diskHash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  check('indirme: diskteki içerik manifestoyla birebir', diskHash === payloadSha);
  check('indirme: .part artığı kalmadı', !fs.readdirSync(path.join(dir, 'updates')).some((f) => f.endsWith('.part')));

  const s2 = await updater.check({ force: true });
  check('yeniden denetim "hazır" durumunu düşürmez', s2.status === 'ready' && fs.existsSync(file));
  const d2 = await updater.download();
  check('ikinci indirme diskten karşılanır', d2.ok === true && d2.cached === true);

  // Yeniden başlatma benzetimi: yeni örnek, aynı dizin → indirilen sürüm hatırlanır.
  const { updater: fresh } = makeUpdater({ dir, manifest: localManifest(), bytes: payload, sha256: payloadSha });
  const s3 = await fresh.check({ force: true });
  check('oturumlar arası: indirilen sürüm hatırlanır', s3.status === 'ready', s3.status);
}

// ── D. red yolları ──────────────────────────────────────────────────────────
{
  const dir = tempDir();
  const badHash = 'b'.repeat(64);
  const { updater } = makeUpdater({ dir, manifest: localManifest({ sha256: badHash }), bytes: payload, sha256: payloadSha });
  await updater.check({ force: true });
  const r = await updater.download();
  const files = fs.existsSync(path.join(dir, 'updates')) ? fs.readdirSync(path.join(dir, 'updates')) : [];
  check('sha256 uyuşmazlığında indirme reddedilir', r.ok === false && /sha256/i.test(String(r.error)), String(r.error));
  check('bozuk indirme diskte bırakılmaz', files.filter((f) => f.endsWith('.exe')).length === 0 && files.filter((f) => f.endsWith('.part')).length === 0, files.join(','));
  check('bozuk indirme sonrası durum "available" (yeniden denenebilir)', updater.state().status === 'available');
}
{
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, manifest: localManifest({ size: payload.length + 4096 }), bytes: payload, sha256: payloadSha });
  await updater.check({ force: true });
  const r = await updater.download();
  check('boyut uyuşmazlığı reddedilir', r.ok === false && /boyut/i.test(String(r.error)), String(r.error));
}
{
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, packaged: false, manifest: localManifest({ url: 'http://127.0.0.1:8111/download/reMona-Setup-0.9.0.exe' }), bytes: payload, sha256: payloadSha });
  await updater.check({ force: true });
  await updater.download();
  const r = await updater.install();
  check('paketlenmemiş kopyada kurulum çalışmaz', r.ok === false && /paketlenmiş/i.test(String(r.error)), String(r.error));
  check('kurulum denemesi durumu bozmaz', updater.state().status === 'ready');
}
{
  // İndirme başarısız (HTTP 500): durum available kalır, yarım dosya yok.
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, manifest: localManifest(), bytes: payload, sha256: payloadSha, failDownload: true });
  await updater.check({ force: true });
  const r = await updater.download();
  check('HTTP hatasında indirme başarısız ve dosya bırakılmaz', r.ok === false && updater.state().status === 'available' &&
    !fs.existsSync(path.join(dir, 'updates', 'reMona-Setup-0.9.0.exe')));
}
// ── D2. C5: yönlendirme, REMONA_UPDATE_URL kilidi ve imzasız reddi ──────────
{
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, manifest: { _raw: localManifest() }, bytes: payload, sha256: payloadSha });
  const s = await updater.check({ force: true });
  check('imzasız manifesto check() aşamasında reddedilir', s.updateAvailable === false && /imzası/i.test(s.error), s.error);
}
{
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, manifest: localManifest(), bytes: payload, sha256: payloadSha, redirectTo: 'https://kotu.example/x.exe' });
  await updater.check({ force: true });
  const r = await updater.download();
  check('yabancı yönlendirme (302) reddedilir', r.ok === false && /izinli değil/.test(r.error), r.error);
}
{
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, manifest: localManifest(), bytes: payload, sha256: payloadSha, redirectTo: 'http://remona.net/download/x.exe' });
  await updater.check({ force: true });
  const r = await updater.download();
  check('HTTP downgrade yönlendirme (302 → http:) reddedilir', r.ok === false && /protokolü/.test(r.error), r.error);
}
{
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, manifest: localManifest(), bytes: payload, sha256: payloadSha, redirectHops: 5 });
  await updater.check({ force: true });
  const r = await updater.download();
  check('4+ ardışık yönlendirme reddedilir', r.ok === false && /çok fazla yönlendirme/.test(r.error), r.error);
}
{
  const dir = tempDir();
  const { updater, calls } = makeUpdater({ dir, manifest: localManifest(), bytes: payload, sha256: payloadSha, redirectTo: 'https://www.remona.net/download/reMona-Setup-0.9.0.exe' });
  await updater.check({ force: true });
  const r = await updater.download();
  check('izinli HTTPS yönlendirme (remona.net → www.remona.net) kabul edilir', r.ok === true && calls.every((c) => c.redirect === 'manual'));
}
{
  const prev = process.env.REMONA_UPDATE_URL;
  process.env.REMONA_UPDATE_URL = 'http://127.0.0.1:9999/evil';
  try {
    const pkgUp = createUpdater({ dir: tempDir(), packaged: true, supported: true });
    const devUp = createUpdater({ dir: tempDir(), packaged: false, supported: true });
    check('paketlenmiş kurulumda REMONA_UPDATE_URL yoksayılır', pkgUp.manifestUrl === MANIFEST_URL, pkgUp.manifestUrl);
    check('geliştirme kurulumunda REMONA_UPDATE_URL çalışır', devUp.manifestUrl === 'http://127.0.0.1:9999/evil', devUp.manifestUrl);
  } finally {
    if (prev === undefined) delete process.env.REMONA_UPDATE_URL;
    else process.env.REMONA_UPDATE_URL = prev;
  }
}
{
  check('sabitlenen yayın açık anahtarı (Ed25519 SPKI PEM) tanımlı',
    DEFAULT_RELEASE_PUBLIC_KEY.includes('MCowBQYDK2VwAyEAdnjAUeAecITkgKBktydJtIRItd8NvR8RD5sZLf42T6U='));
  const dir = tempDir();
  const { updater } = makeUpdater({
    dir,
    packaged: true,
    manifest: localManifest(),
    bytes: payload,
    sha256: payloadSha,
    verifyAuthenticode: async () => ({ ok: false, error: 'Authenticode yayıncı imzası yok' }),
  });
  await updater.check({ force: true });
  await updater.download();
  const ins = await updater.install();
  check('verifyAuthenticode reddi kurulumu spawn öncesi durdurur', ins.ok === false && /Authenticode/.test(ins.error));
}

// ── E. politika ─────────────────────────────────────────────────────────────
{
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, manifest: localManifest(), bytes: payload, sha256: payloadSha });
  await updater.check({ force: true });
  const s = updater.skip('0.9.0');
  check('atla: sürüm atlandı olarak işaretlenir', s.skipped === true && s.status === 'idle');
  // Yeni oturum: atlanan sürüm otomatik denetimde sükûnetle geçilir.
  const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'updates.json'), 'utf8'));
  persisted.lastCheckAt = 0;                       // pencereyi sıfırla
  fs.writeFileSync(path.join(dir, 'updates.json'), JSON.stringify(persisted));
  const { updater: again } = makeUpdater({ dir, manifest: localManifest(), bytes: payload, sha256: payloadSha });
  const s2 = await again.check({ force: false });
  check('atlanan sürüm otomatik denetimde yeniden sorulmaz', s2.status === 'idle' && s2.skipped === true, `${s2.status}/${s2.notice}`);
  const s3 = await again.check({ force: true });
  check('elle denetimde atlanan sürüm yine gösterilir', s3.status === 'available' && s3.updateAvailable === true);
}
{
  const dir = tempDir();
  const { updater, calls } = makeUpdater({ dir, manifest: localManifest(), bytes: payload, sha256: payloadSha, auto: false });
  const s = await updater.check({ force: false });
  check('otomatik denetim kapalıyken ağa çıkılmaz', calls.length === 0 && s.status === 'idle');
  const s2 = await updater.check({ force: true });
  check('elle denetim otomatik kapalıyken de çalışır', s2.status === 'available');
}
{
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, current: '0.8.0', manifest: localManifest({ minVersion: '0.9.0' }), bytes: payload, sha256: payloadSha });
  const s = await updater.check({ force: true });
  check('minVersion: altındaki sürümde güncelleme zorunlu', s.updateAvailable === true && s.mandatory === true);
  const dir2 = tempDir();
  const { updater: u2 } = makeUpdater({ dir: dir2, current: '0.9.0', manifest: localManifest({ version: '0.9.0' }), bytes: payload, sha256: payloadSha });
  const s2 = await u2.check({ force: true });
  check('aynı sürüm: güncel sayılır', s2.updateAvailable === false && s2.status === 'idle' && s2.notice === 'güncel', s2.notice);
}
{
  const dir = tempDir();
  const { updater } = makeUpdater({ dir, manifest: '404', bytes: payload, sha256: payloadSha });
  const s = await updater.check({ force: true });
  check('yayın yok (404) hata değil bilgidir', s.status === 'idle' && s.error === '' && /yayınlanmış sürüm yok/.test(s.notice), s.notice);
  const dir2 = tempDir();
  const { updater: u2 } = makeUpdater({ dir: dir2, manifest: 'throw', bytes: payload, sha256: payloadSha });
  const s2 = await u2.check({ force: true });
  // Başarısız denetim zaman penceresini BAŞLATMAZ: çevrimdışı açılan uygulama
  // çevrimiçi olunca 6 saat beklemeden yeniden dener (elle denetim zaten zorlar).
  check('ağ hatası durumu düşürmez ve pencereyi kilitlemez',
    s2.status === 'idle' && /ağ yok/.test(s2.error) && s2.lastCheckAt === 0, `${s2.status} / ${s2.error}`);
}

// ── E2. platform kapısı (macOS/Linux) ───────────────────────────────────────
// Kurulum dosyası NSIS sessiz .exe ile Windows'a özgüdür; mac'ta .dmg imzası,
// notarizasyonu ve Finder'da taşıma adımı gerekir. Kapı kapalıyken ağa
// çıkılmaz, güncelleme "varmış" GÖRÜNMEZ ve indirme/kurulum net bir sebeple
// reddedilir — kullanıcıya yanlış platformda kurulum dosyası gitmez.
{
  const dir = tempDir();
  const { fetchImpl, calls } = fakeFetchFactory({ manifest: localManifest(), bytes: payload, sha256: payloadSha });
  const updater = createUpdater({
    dir,
    current: '0.8.8',
    packaged: true,
    platform: 'darwin',
    manifestUrl: 'http://127.0.0.1:8111/api/desktop/latest',
    fetchImpl,
    log: () => {},
    onState: () => {},
    quit: () => {},
  });
  updater.load();
  const s = await updater.check({ force: true, reason: 'check' });
  check('mac: otomatik güncelleme desteklenmiyor olarak işaretlenir',
    s.supported === false && s.updateAvailable === false && s.status === 'idle',
    `${s.status} / supported=${s.supported}`);
  check('mac: denetim ağa çıkmaz', calls.length === 0, `${calls.length} istek`);
  check('mac: panel sebebi bildirir', /otomatik güncelleme yok/.test(String(s.notice)), s.notice);
  const d = await updater.download();
  const ins = await updater.install();
  check('mac: indirme ve kurulum reddedilir',
    d.ok === false && ins.ok === false && /otomatik güncelleme yok/.test(String(d.error)),
    `${d.error} / ${ins.error}`);
  check('mac: hiçbir kurulum dosyası diske inmez',
    !fs.existsSync(path.join(dir, 'updates')) || fs.readdirSync(path.join(dir, 'updates')).length === 0);
}

// ── F. kablolama (kod kapıları) ─────────────────────────────────────────────
const updaterSrc = read('updater.js');
const mainSrc = read('main.js');
// Yüzey shared/remona-api.js'te tanımlanır, preload yalnız taşır.
const preloadSrc = read('preload.js') + read('shared/remona-api.js');
const htmlSrc = read(path.join('renderer', 'index.html'));
const appSrc = read(path.join('renderer', 'app.js'));
const uiSrc = read(path.join('renderer', 'updater.js'));

check('updater.js electron\'a bağımlı DEĞİL (başsız koşar)', !/require\(\s*['"]electron['"]\s*\)/.test(updaterSrc));
check('kurulum sessiz NSIS bayraklarıyla başlar', /spawn\(file,\s*\['\/S',\s*'--force-run'\]/.test(updaterSrc));
check('manifesto adresi remona.net', /DEFAULT_MANIFEST_URL\s*=\s*'https:\/\/remona\.net\/api\/desktop\/latest'/.test(updaterSrc));
for (const ch of ['updater:state', 'updater:check', 'updater:download', 'updater:install', 'updater:cancel', 'updater:skip', 'updater:auto']) {
  check(`main.js IPC: ${ch}`, mainSrc.includes(`ipcMain.handle('${ch}'`));
}
check('main.js updater logger ve quit bağlar', /log:\s*\(m\)\s*=>\s*appLogLine\('updater'/.test(mainSrc) && /quit:\s*\(\)\s*=>\s*app\.quit\(\)/.test(mainSrc));
check('main.js açılışta denetim planlar', /updater\.check\(\{\s*reason:\s*'boot'\s*\}\)/.test(mainSrc));
for (const m of ['updaterState', 'updaterCheck', 'updaterDownload', 'updaterInstall', 'updaterSkip', 'updaterAuto', 'onUpdaterState']) {
  check(`preload köprüsü: ${m}`, preloadSrc.includes(`${m}:`));
}
check('ayarlar menüsünde Güncelleme bölümü', htmlSrc.includes('data-spanel="guncelleme"'));
check('panel durum kutusu işaretlemesi', htmlSrc.includes('id="updStatus"') && htmlSrc.includes('id="btnUpdCheck"') && htmlSrc.includes('id="updAuto"'));
check('kenar çubuğu güncelleme satırı', htmlSrc.includes('id="updRow"') && htmlSrc.includes('id="updRowTitle"'));
check('renderer/updater.js app.js\'ten ÖNCE yüklenir',
  htmlSrc.indexOf('src="updater.js"') > 0 && htmlSrc.indexOf('src="updater.js"') < htmlSrc.indexOf('src="app.js"'));
check('app.js toast + ayarlar açıcısını enjekte eder', /RemonaUpdater\.init\(\{\s*toast,\s*openSettings\s*\}\)/.test(appSrc));
check('ayarlar sekmesi güncelleme durumunu tazeler', /settingsTab === 'guncelleme'\s*&&\s*window\.RemonaUpdater/.test(appSrc));
check('panel çizimi durum bildirimine abone', /onUpdaterState/.test(uiSrc) && /updaterState\(\)/.test(uiSrc));

// ── temizlik + özet ─────────────────────────────────────────────────────────
for (const dir of tmp) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksay */ }
}

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} geçti`);
process.exit(passed === results.length ? 0 : 1);
