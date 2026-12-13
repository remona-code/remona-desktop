// reMona — güncelleme (updater).
//
// Akış (hepsi ANA SÜREÇTE; renderer yalnız durumu gösterir ve düğmelere basar):
//   1) DENETLE  → https://remona.net/api/desktop/latest manifestosu okunur
//   2) İNDİR    → kurulum dosyası userData/updates/ altına akıtılır (ilerleme)
//   3) DOĞRULA  → sha256 + boyut manifestodakiyle birebir karşılaştır
//   4) KUR      → NSIS sessiz kurulum: `reMona-Setup-<sürüm>.exe /S --force-run`
//   5) Uygulama kapanır, kurulum dosyaları değiştirir ve --force-run ile
//      uygulamayı yeniden başlatır (kurulum dizini kayıt defterinden okunur).
//
// PLATFORM: bu akış WINDOWS'A ÖZGÜDÜR (NSIS + .exe). macOS'ta .dmg imzası,
// notarizasyonu ve Finder'da "Applications'a sürükle" adımı gerekir; bunlar
// bu akışta YOKTUR. Bu yüzden mac'ta akış KAPALI başlar: kullanıcıya yanlış
// platformda kurulum dosyası (Windows .exe) indirilip çalıştırılmaz, panel
// "otomatik güncelleme yok · indirme sayfası" der. Kabiliyet `supported`
// bağımlılığıyla enjekte edilebilir; denetimler `supported: true` vererek
// Windows yolunu HER platformda sınar.
//
// Neden electron-updater değil: bu depoda çalışma zamanı bağımlılığı YOK ve
// yayın akışı FTPS + iisnode. Kurulum dosyasının gerçeği sunucudaki dosyadır
// (`download/reMona-Setup-<sürüm>.exe`); manifesto ondan türetilir. Buradaki
// istemci yalnız o sözleşmeyi tüketir: sürüm karşılaştırması, https + alan adı
// kısıtı, ZORUNLU sha256 doğrulaması ve sessiz kurulum.
//
// Modül BİLEREK electron'a bağımlı DEĞİLDİR (app/quit dışarıdan enjekte edilir):
// tools/update-check.mjs aynı kodu Electron'suz koşar. Fetch ve dosya sistemi
// de enjekte edilebilir (test).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

// Manifesto adresi; geliştirme modunda REMONA_UPDATE_URL ile değiştirilebilir
// (paketlenmiş kurulumda çevre değişkeni görmezden gelinir).
const DEFAULT_MANIFEST_URL = 'https://remona.net/api/desktop/latest';
// İndirme adresi bu alan adlarından birinde olmalı. Manifesto taklit edilse bile
// kurulum başka bir sunucudan çekilemez ve imzasız manifesto çalıştırılamaz.
const ALLOWED_DOWNLOAD_HOSTS = ['remona.net', 'www.remona.net'];
// Yayın imzalama anahtarı (Ed25519 SPKI PEM, çevrimdışı sürüm anahtarı).
const DEFAULT_RELEASE_PUBLIC_KEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAdnjAUeAecITkgKBktydJtIRItd8NvR8RD5sZLf42T6U=',
  '-----END PUBLIC KEY-----',
].join('\n');
const MAX_REDIRECTS = 3;
// Otomatik denetim aralığı: açılışta bir kez + en çok 6 saatte bir.
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 20000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** Sürümü karşılaştırma anahtarına çevirir (yoksa null). */
function versionParts(version) {
  const m = VERSION_RE.exec(String(version || '').trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    // Sürüm adayı (1.0.0-beta.1) yayından ÖNCE gelir: sonek yoksa 1, varsa 0.
    release: m[4] ? 0 : 1,
    pre: m[4] || '',
  };
}

/** compareVersions(a, b) → a<b: -1, a==b: 0, a>b: 1 (geçersiz sürüm en eski). */
function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (const key of ['major', 'minor', 'patch', 'release']) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  if (pa.pre === pb.pre) return 0;
  return pa.pre < pb.pre ? -1 : 1;
}

/**
 * manifestSigningPayload — Ed25519 imza doğrulaması için kanonik metin.
 * Sunucu (`desktop-release.mjs`) ve CI aracı bu biçimle imzalar.
 */
function manifestSigningPayload(m) {
  return [
    'remona-desktop-release-v1',
    `version=${String((m && m.version) || '')}`,
    `sha256=${String((m && m.sha256) || '').toLowerCase()}`,
    `size=${Number((m && m.size) || 0)}`,
    `url=${String((m && m.url) || '')}`,
    `minVersion=${String((m && m.minVersion) || '')}`,
  ].join('\n');
}

function verifyManifestSignature(value, raw, { publicKeyPem = DEFAULT_RELEASE_PUBLIC_KEY, requireSignature = true } = {}) {
  if (!requireSignature) return { ok: true };
  const alg = String((raw && (raw.signatureAlg || raw.sigAlg)) || 'ed25519').toLowerCase();
  if (alg !== 'ed25519') return { ok: false, error: 'desteklenmeyen imza algoritması: ' + alg };
  const sigB64 = String((raw && raw.signature) || '').trim();
  if (!sigB64) return { ok: false, error: 'manifesto Ed25519 imzası eksik' };
  let sigBuf;
  try { sigBuf = Buffer.from(sigB64, 'base64'); } catch {
    return { ok: false, error: 'manifesto imza biçimi bozuk' };
  }
  if (!sigBuf || sigBuf.length !== 64) return { ok: false, error: 'manifesto Ed25519 imza uzunluğu geçersiz' };
  try {
    const ok = crypto.verify(
      null,
      Buffer.from(manifestSigningPayload(value), 'utf8'),
      publicKeyPem || DEFAULT_RELEASE_PUBLIC_KEY,
      sigBuf
    );
    return ok ? { ok: true } : { ok: false, error: 'manifesto Ed25519 imzası doğrulanamadı' };
  } catch {
    return { ok: false, error: 'manifesto Ed25519 imzası doğrulanamadı' };
  }
}

function isLocalLoopbackHttp(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'http:') return false;
    const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1';
  } catch { return false; }
}

/**
 * parseManifest — sunucudan gelen manifestoyu doğrular.
 * Zorunlu alanlar: ok, version, url, sha256 (64 hex), size, Ed25519 signature.
 * İndirme adresi https olmalı (yalnız paketlenmemiş yerel testlerde loopback
 * http kabul edilir) ve izinli alan adlarından birinde olmalıdır.
 */
function parseManifest(raw, {
  manifestUrl = DEFAULT_MANIFEST_URL,
  allowedHosts = ALLOWED_DOWNLOAD_HOSTS,
  packaged = true,
  publicKeyPem = DEFAULT_RELEASE_PUBLIC_KEY,
  requireSignature = true,
} = {}) {
  const bad = (error) => ({ ok: false, error });
  if (!raw || typeof raw !== 'object') return bad('manifesto okunamadı');
  if (raw.ok !== true) return bad(String(raw.error || 'manifesto ok:true değil'));
  const parts = versionParts(raw.version);
  if (!parts) return bad('geçersiz sürüm: ' + String(raw.version || '—'));
  if (!/^[a-f0-9]{64}$/i.test(String(raw.sha256 || ''))) return bad('sha256 eksik/biçimsiz (zorunlu)');
  const size = Number(raw.size);
  if (!Number.isFinite(size) || size < 1024) return bad('boyut geçersiz: ' + String(raw.size));
  let url;
  let manifestHost = '';
  try { manifestHost = new URL(manifestUrl).host.toLowerCase(); } catch { /* varsayılan kalır */ }
  try { url = new URL(String(raw.url || '')); } catch { return bad('indirme adresi geçersiz: ' + String(raw.url || '—')); }
  if (url.username || url.password) return bad('indirme adresi kullanıcı bilgisi içeremez');
  const host = url.host.toLowerCase();
  const allowLocalHttp = packaged !== true && isLocalLoopbackHttp(manifestUrl);
  const hostOk = allowedHosts.map((h) => String(h).toLowerCase()).includes(host)
    || (allowLocalHttp && host === manifestHost);
  if (!hostOk) return bad('indirme alan adı izinli değil: ' + host);
  if (url.protocol !== 'https:' && !(allowLocalHttp && url.protocol === 'http:')) {
    return bad('indirme adresi https olmalı: ' + url.protocol);
  }
  const file = path.basename(decodeURIComponent(url.pathname));
  if (!/\.exe$/i.test(file)) return bad('indirme dosyası .exe değil: ' + file);
  if (!/^[A-Za-z0-9._-]+$/.test(file)) return bad('dosya adı güvenli değil: ' + file);
  const value = {
    version: String(raw.version),
    file,
    url: url.toString(),
    size,
    sha256: String(raw.sha256).toLowerCase(),
    notes: String(raw.notes || '').slice(0, 400),
    minVersion: versionParts(raw.minVersion) ? String(raw.minVersion) : '',
    mandatory: raw.mandatory === true,
    publishedAt: String(raw.publishedAt || ''),
  };
  const sig = verifyManifestSignature(value, raw, { publicKeyPem, requireSignature });
  if (!sig.ok) return bad(sig.error);
  return { ok: true, value };
}

/** sha256File — dosyanın sha256'sı (parça parça; 120 MB dosya belleğe sığmaz). */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * createUpdater — güncelleme durum makinesi.
 *
 * deps:
 *   dir         — kalıcı veri dizini (updates.json + updates/ buraya)
 *   current     — çalışan sürüm (app.getVersion())
 *   packaged    — paketlenmiş kurulum mu (kurulum yalnız paketlide çalışır)
 *   log         — (satır) => {} kalıcı günlük
 *   onState     — (snapshot) => {} her değişimde (renderer'a iletilir)
 *   quit        — uygulamayı kapat (kurulumdan hemen önce)
 *   fetchImpl   — fetch (test enjeksiyonu)
 *   manifestUrl — manifesto adresi (varsayılan remona.net)
 */
function createUpdater(deps = {}) {
  const dir = deps.dir || process.cwd();
  const current = String(deps.current || '0.0.0');
  const packaged = deps.packaged === true;
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const onState = typeof deps.onState === 'function' ? deps.onState : () => {};
  const quit = typeof deps.quit === 'function' ? deps.quit : () => {};
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  // Paketlenmiş kurulumda REMONA_UPDATE_URL çevre değişkeni görmezden gelinir;
  // aksi halde saldırgan yerel ortam değişkeniyle sahte güncelleme sunucusu verebilirdi.
  const manifestUrl = deps.manifestUrl || (packaged ? DEFAULT_MANIFEST_URL : (process.env.REMONA_UPDATE_URL || DEFAULT_MANIFEST_URL));
  const publicKeyPem = deps.publicKeyPem || DEFAULT_RELEASE_PUBLIC_KEY;
  const requireSignature = packaged ? true : (deps.requireSignature !== false);
  const allowLocalHttp = !packaged && isLocalLoopbackHttp(manifestUrl);
  let manifestHost = '';
  try { manifestHost = new URL(manifestUrl).host.toLowerCase(); } catch { /* varsayılan */ }
  const allowedHosts = allowLocalHttp && manifestHost
    ? [...ALLOWED_DOWNLOAD_HOSTS, manifestHost]
    : ALLOWED_DOWNLOAD_HOSTS;
  const verifyAuthenticode = typeof deps.verifyAuthenticode === 'function' ? deps.verifyAuthenticode : null;
  const platform = deps.platform || process.platform;
  // Otomatik güncelleme yalnız Windows'ta (NSIS sessiz .exe) çalışır; mac'ta
  // kurulum dosyası .exe olacağı için akış KAPALI başlar. `deps.supported`
  // verilirse o esas alınır: denetimler Windows yolunu her platformda sınar.
  const supported = deps.supported !== undefined ? deps.supported === true : platform === 'win32';
  const UNSUPPORTED_NOTICE = 'bu platformda otomatik güncelleme yok — yeni sürümü indirme sayfasından kurun';
  const stateFile = path.join(dir, 'updates.json');
  const updatesDir = path.join(dir, 'updates');

  const state = {
    current,
    packaged,
    supported,
    status: 'idle',          // idle | checking | available | downloading | ready | installing | error
    latest: null,            // doğrulanmış manifesto özeti
    updateAvailable: false,
    mandatory: false,
    skipped: false,
    error: '',
    notice: '',
    progress: null,          // { received, total, percent }
    readyFile: '',
    lastCheckAt: 0,          // son denetim denemesi (başarılı/başarısız)
    auto: true,
    manifestUrl,
  };

  let controller = null;     // süren indirme/denetim iptal kolu
  let busy = false;

  // Yönlendirmeler otomatik takip edilmez: her sıçrama https:// ve izinli
  // alan adı (remona.net) içinde kalmalı, en fazla MAX_REDIRECTS adım sürer.
  async function fetchSafe(startUrl, fetchOpts = {}) {
    let cur = String(startUrl);
    const allowed = allowedHosts.map((h) => String(h).toLowerCase());
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetchImpl(cur, { ...fetchOpts, redirect: 'manual' });
      if (!res || Number(res.status) < 300 || Number(res.status) >= 400) return res;
      const loc = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : '';
      if (!loc) throw new Error('yönlendirme hedefi eksik (HTTP ' + String(res.status) + ')');
      let next;
      try { next = new URL(loc, cur); } catch {
        throw new Error('geçersiz yönlendirme adresi: ' + String(loc));
      }
      if (next.username || next.password) throw new Error('yönlendirmede kullanıcı bilgisi reddedildi');
      const host = next.host.toLowerCase();
      const isLocal = isLocalLoopbackHttp(next.toString());
      if (next.protocol !== 'https:' && !(allowLocalHttp && isLocal)) {
        throw new Error('güvensiz yönlendirme protokolü: ' + next.protocol);
      }
      if (!allowed.includes(host)) {
        throw new Error('yönlendirme alan adı izinli değil: ' + host);
      }
      cur = next.toString();
    }
    throw new Error('çok fazla yönlendirme (>' + MAX_REDIRECTS + ')');
  }

  function snapshot() {
    return {
      current: state.current,
      packaged: state.packaged,
      supported: state.supported,
      status: state.status,
      latest: state.latest ? { ...state.latest } : null,
      updateAvailable: state.updateAvailable,
      mandatory: state.mandatory,
      skipped: state.skipped,
      error: state.error,
      notice: state.notice,
      progress: state.progress ? { ...state.progress } : null,
      readyFile: state.readyFile,
      lastCheckAt: state.lastCheckAt,
      auto: state.auto,
    };
  }

  function emit() {
    try { onState(snapshot()); } catch { /* arayüz hatası güncellemeyi durdurmaz */ }
  }

  function load() {
    try {
      const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (data && typeof data === 'object') {
        state.auto = data.auto !== false;
        state.lastCheckAt = Number(data.lastCheckAt) || 0;
        state.skippedVersion = typeof data.skippedVersion === 'string' ? data.skippedVersion : '';
        state.downloadedVersion = typeof data.downloadedVersion === 'string' ? data.downloadedVersion : '';
      }
    } catch { /* ilk çalıştırma */ }
    // Yarım kalan indirme artıkları temizlenir (.part).
    try {
      for (const f of fs.readdirSync(updatesDir)) {
        if (f.endsWith('.part')) fs.unlinkSync(path.join(updatesDir, f));
      }
    } catch { /* dizin yok */ }
    // Önceki oturumda indirilmiş sürüm diskte duruyorsa yeniden indirilmez:
    // dosya, indirildiği anda sha256 ile doğrulanmıştı ve kurulumdan önce
    // yeniden doğrulanır (install() → sha256File).
    if (state.downloadedVersion) {
      try {
        const hit = fs.readdirSync(updatesDir)
          .find((f) => /\.exe$/i.test(f) && f.includes(state.downloadedVersion));
        if (hit) state.readyFile = path.join(updatesDir, hit);
      } catch { /* dizin yok */ }
    }
  }

  function save() {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const data = {
        auto: state.auto,
        lastCheckAt: state.lastCheckAt,
        skippedVersion: state.skippedVersion || '',
        downloadedVersion: state.downloadedVersion || '',
      };
      const tmp = stateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, stateFile);
    } catch (err) {
      log('güncelleme durumu yazılamadı: ' + String((err && err.message) || err));
    }
  }

  function installerPath(version, file) {
    const name = file && /^[A-Za-z0-9._-]+\.exe$/i.test(file) ? file : `reMona-Setup-${version}.exe`;
    return path.join(updatesDir, name);
  }

  /** İndirilmiş dosya diskte ve beklenen boyutta mı (hash kurulumdan önce ayrıca sınanır). */
  function hasVerified(file, latest) {
    try {
      return fs.statSync(file).size === latest.size;
    } catch {
      return false;
    }
  }

  function setError(message) {
    state.status = 'error';
    state.error = String(message || 'bilinmeyen hata');
    log('güncelleme: ' + state.error);
    emit();
  }

  // ── denetle ────────────────────────────────────────────────────────────────

  async function check({ force = false, reason = 'auto' } = {}) {
    if (busy) return snapshot();
    if (state.status === 'installing') return snapshot();
    // Desteklenmeyen platformda ağa çıkılmaz: kullanıcıya yanlış işletim
    // sistemine ait kurulum dosyası (Windows .exe) gösterilmez.
    if (!supported) {
      state.status = 'idle';
      state.notice = UNSUPPORTED_NOTICE;
      state.latest = null;
      state.updateAvailable = false;
      state.mandatory = false;
      return snapshot();
    }
    if (!force) {
      if (!state.auto) return snapshot();
      if (state.lastCheckAt && Date.now() - state.lastCheckAt < CHECK_INTERVAL_MS) return snapshot();
    }
    busy = true;
    controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeout = setTimeout(() => { try { controller && controller.abort(); } catch { /* yoksay */ } }, FETCH_TIMEOUT_MS);
    state.status = 'checking';
    state.error = '';
    state.notice = '';
    emit();
    try {
      const res = await fetchSafe(manifestUrl, {
        headers: {
          accept: 'application/json',
          'user-agent': `reMona-desktop/${current} (${platform}; ${reason})`,
        },
        signal: controller ? controller.signal : undefined,
      });
      state.lastCheckAt = Date.now();
      save();
      if (!res || !res.ok) {
        // 404: henüz yayınlanmış sürüm yok — hata değil, bilgi.
        if (res && res.status === 404) {
          state.status = 'idle';
          state.notice = 'yayınlanmış sürüm yok';
          state.latest = null;
          state.updateAvailable = false;
          state.mandatory = false;
          emit();
          return snapshot();
        }
        throw new Error('manifesto: HTTP ' + String((res && res.status) || '—'));
      }
      const raw = await res.json();
      const parsed = parseManifest(raw, { manifestUrl, allowedHosts, packaged, publicKeyPem, requireSignature });
      if (!parsed.ok) throw new Error(parsed.error);
      const latest = parsed.value;
      state.latest = latest;
      state.mandatory = latest.mandatory ||
        (!!latest.minVersion && compareVersions(current, latest.minVersion) < 0);
      // Aynı sürüm yeniden indirilmişse "hazır" durumu korunur (denetim onu düşürmez).
      const file = installerPath(latest.version, latest.file);
      const newer = compareVersions(latest.version, current) > 0;
      state.updateAvailable = newer;
      if (!newer) {
        state.status = 'idle';
        state.notice = 'güncel';
        state.progress = null;
        log(`güncelleme denetimi: güncel (${current})`);
      } else if (hasVerified(file, latest) && state.downloadedVersion === latest.version) {
        state.status = 'ready';
        state.readyFile = file;
        state.progress = null;
        log(`güncelleme zaten indirilmiş: ${latest.version}`);
      } else if (!force && state.skippedVersion === latest.version) {
        state.status = 'idle';
        state.skipped = true;
        state.notice = 'bu sürüm atlandı';
        log(`güncelleme denetimi: ${latest.version} kullanıcı tarafından atlandı`);
      } else {
        state.status = 'available';
        state.skipped = false;
        state.notice = '';
        log(`güncelleme var: ${current} → ${latest.version}${state.mandatory ? ' (zorunlu)' : ''}`);
      }
      emit();
      return snapshot();
    } catch (err) {
      const msg = String((err && err.message) || err);
      // Ağ hatası gürültü yapmaz: günlüğe düşer, arayüz "güncel" görünümünde kalır.
      state.status = state.updateAvailable ? 'available' : 'idle';
      state.error = /abort/i.test(msg) ? 'zaman aşımı' : msg;
      log('güncelleme denetimi başarısız: ' + state.error);
      emit();
      return snapshot();
    } finally {
      clearTimeout(timeout);
      controller = null;
      busy = false;
    }
  }

  // ── indir ──────────────────────────────────────────────────────────────────

  async function download() {
    if (busy || state.status === 'installing') return { ok: false, error: 'başka bir işlem sürüyor' };
    if (!supported) return { ok: false, error: UNSUPPORTED_NOTICE };
    const latest = state.latest;
    if (!latest || !state.updateAvailable) return { ok: false, error: 'güncelleme yok' };
    const target = installerPath(latest.version, latest.file);
    if (hasVerified(target, latest) && state.downloadedVersion === latest.version) {
      state.status = 'ready';
      state.readyFile = target;
      emit();
      return { ok: true, file: target, cached: true };
    }
    busy = true;
    controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeout = setTimeout(() => { try { controller && controller.abort(); } catch { /* yoksay */ } }, DOWNLOAD_TIMEOUT_MS);
    const part = target + '.part';
    try {
      fs.mkdirSync(updatesDir, { recursive: true });
      state.status = 'downloading';
      state.error = '';
      state.progress = { received: 0, total: latest.size, percent: 0 };
      emit();
      log(`güncelleme indiriliyor: ${latest.version} (${(latest.size / 1048576).toFixed(1)} MB)`);
      const res = await fetchSafe(latest.url, {
        headers: { 'user-agent': `reMona-desktop/${current} (${platform})` },
        signal: controller ? controller.signal : undefined,
      });
      if (!res || !res.ok || !res.body) throw new Error('indirme: HTTP ' + String((res && res.status) || '—'));
      const total = Number(res.headers && res.headers.get && res.headers.get('content-length')) || latest.size;
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(part);
      let received = 0;
      let lastEmit = 0;
      await new Promise((resolve, reject) => {
        out.on('error', reject);
        // Node akışı bittiğinde close beklenir: rename yalnız dosya kapandıktan sonra.
        out.on('close', resolve);
        (async () => {
          try {
            for await (const chunk of res.body) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              hash.update(buf);
              received += buf.length;
              if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
              const now = Date.now();
              if (now - lastEmit > 250) {
                lastEmit = now;
                state.progress = { received, total, percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0 };
                emit();
              }
            }
            out.end();
          } catch (err) {
            out.destroy();
            reject(err);
          }
        })();
      });
      const hex = hash.digest('hex');
      if (received !== latest.size) {
        throw new Error(`boyut uyuşmadı: ${received} bayt (beklenen ${latest.size})`);
      }
      if (hex !== latest.sha256) {
        throw new Error('sha256 uyuşmadı — indirme bozuk, yeniden deneyin');
      }
      fs.renameSync(part, target);
      // Eski sürümlerin indirmeleri diskte birikmesin (yalnız bu sürüm kalır).
      try {
        for (const f of fs.readdirSync(updatesDir)) {
          if (!/\.exe$/i.test(f) || f === path.basename(target)) continue;
          fs.unlinkSync(path.join(updatesDir, f));
        }
      } catch { /* temizlik başarısızsa indirme yine hazır */ }
      state.downloadedVersion = latest.version;
      state.readyFile = target;
      state.status = 'ready';
      state.progress = { received, total, percent: 100 };
      save();
      log(`güncelleme hazır: ${target} (sha256 doğrulandı)`);
      emit();
      return { ok: true, file: target };
    } catch (err) {
      try { fs.unlinkSync(part); } catch { /* yok */ }
      // İndirme kesilirse güncelleme hâlâ "mevcut" kalır: kullanıcı yeniden deneyebilir.
      state.status = 'available';
      state.progress = null;
      state.error = String((err && err.message) || err);
      log('güncelleme indirilemedi: ' + state.error);
      emit();
      return { ok: false, error: state.error };
    } finally {
      clearTimeout(timeout);
      controller = null;
      busy = false;
    }
  }

  /** cancel — süren indirmeyi iptal eder (denetimi değil). */
  function cancel() {
    if (state.status !== 'downloading') return { ok: false, error: 'indirme sürmüyor' };
    try { controller && controller.abort(); } catch { /* yoksay */ }
    return { ok: true };
  }

  // ── kur ────────────────────────────────────────────────────────────────────

  async function install() {
    if (state.status === 'installing') return { ok: false, error: 'kurulum zaten başladı' };
    if (!supported) return { ok: false, error: UNSUPPORTED_NOTICE };
    if (!packaged) return { ok: false, error: 'kurulum yalnız paketlenmiş uygulamada çalışır' };
    const latest = state.latest;
    const file = state.readyFile || (latest ? installerPath(latest.version, latest.file) : '');
    if (!latest || !file || !fs.existsSync(file)) return { ok: false, error: 'önce güncellemeyi indirin' };
    // Çalıştırmadan ÖNCE son bir bütünlük kontrolü: diskteki dosya manifestodan
    // sapmışsa (yarım kopya, bozulma) kurulum başlatılmaz.
    try {
      const st = fs.statSync(file);
      if (st.size !== latest.size || (await sha256File(file)) !== latest.sha256) {
        return { ok: false, error: 'indirilen dosya bozuk — yeniden indirin' };
      }
      if (verifyAuthenticode) {
        const ac = await verifyAuthenticode(file, latest);
        if (!ac || ac.ok !== true) {
          return { ok: false, error: String((ac && ac.error) || 'kurulum dosyası Authenticode imzası doğrulanamadı') };
        }
      }
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
    state.status = 'installing';
    state.error = '';
    emit();
    log('güncelleme kuruluyor (sessiz NSIS): ' + path.basename(file));
    try {
      // /S: sessiz kurulum. --force-run: kurulum bitince uygulamayı yeniden
      // başlat (assisted installer bunu yalnız sessiz kurulumda dikkate alır).
      // Kurulum dizini kayıt defterinden (HKCU InstallLocation) okunur: özel
      // dizine kurulmuş olsa bile yerinde güncellenir.
      const child = spawn(file, ['/S', '--force-run'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.on('error', (err) => log('kurulum başlatılamadı: ' + String((err && err.message) || err)));
      child.unref();
    } catch (err) {
      state.status = 'ready';
      state.error = String((err && err.message) || err);
      log('kurulum başlatılamadı: ' + state.error);
      emit();
      return { ok: false, error: state.error };
    }
    // Kurulum kopyalamaya başlamadan önce çıkılır; kurulum kendisi bekleyen
    // örneği kapatır (electron-builder NSIS). Kapanış yolu (ağ geçidi durur,
    // depo diske iner) çalışsın diye kısa bir pay bırakılır.
    setTimeout(() => { try { quit(); } catch { /* yoksay */ } }, 600);
    return { ok: true };
  }

  // ── politika ───────────────────────────────────────────────────────────────

  function skip(version) {
    const v = String(version || (state.latest && state.latest.version) || '');
    if (!v) return snapshot();
    state.skippedVersion = v;
    state.skipped = true;
    state.status = state.updateAvailable ? 'idle' : state.status;
    state.notice = 'bu sürüm atlandı';
    save();
    log('güncelleme atlandı: ' + v);
    emit();
    return snapshot();
  }

  function setAuto(on) {
    state.auto = on !== false;
    save();
    emit();
    return snapshot();
  }

  return {
    load,
    state: snapshot,
    check,
    download,
    cancel,
    install,
    skip,
    setAuto,
    manifestUrl,
  };
}

module.exports = {
  createUpdater,
  parseManifest,
  manifestSigningPayload,
  verifyManifestSignature,
  compareVersions,
  sha256File,
  DEFAULT_MANIFEST_URL,
  DEFAULT_RELEASE_PUBLIC_KEY,
  ALLOWED_DOWNLOAD_HOSTS,
  CHECK_INTERVAL_MS,
};
