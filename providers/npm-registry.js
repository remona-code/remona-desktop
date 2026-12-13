// reMona — npm registry kanalı (SAF CommonJS; Electron'suz, ağ erişimi YALNIZ
// çağıranın verdiği adreslere; tools/market-check.mjs doğrudan require eder).
//
// Neden ayrı modül: pazar (providers/market.js) bir "katalog + kurulum"
// hattıdır; npm ise bambaşka bir protokol konuşur (metadata → sürüm çözümleme →
// tarball → sha512 → ustar ardıl). Bu ikisini tek dosyada karıştırmak, güvenlik
// kontrollerini (bütünlük + yol kaçışı) test edilemez kılar.
//
// Sözleşme (plan §5 D3):
//   parseNpmSource('npm:<paket>[@sürüm]')          → { package, range } | null
//   fetchMetadata(pkg, {fetchImpl})                → { ok, meta, error }
//   pickVersion(meta, {range, engines})            → { ok, version, reason }
//   downloadTarball(meta, version, {fetchImpl})    → { ok, bytes, integrity, error }
//   extractTarball(bytes, {dest, maxEntries, maxBytes}) → { ok, files, error }
//
// GÜVENLİK KURALLARI (fail-closed):
//   · https zorunlu; http YALNIZ loopback (localhost/127.0.0.0/8/::1) — test
//     sunucusu ve yerel ayna dışında düz metin indirme yok.
//   · Yönlendirme tavanı (varsayılan 5); her hop yeniden adres güvenliği denetlenir.
//   · Metadata 8 MB, tarball 50 MB tavanı (Content-Length + akış sayacı).
//   · dist.integrity sha512 ZORUNLU; yoksa/uyuşmazsa indirme REDDEDİLİR. sha512
//     dışı algoritma (sha1) kabul edilmez: npm'in eski `shasum` alanı yetmez.
//   · Tar açma: mutlak yol, `..`, sürücü harfi, symlink/hardlink girdisi RED.
//     pax başlıkları atlanır; GNU long-name (`L`/`K`) desteklenmez (reddedilir).
//   · Önce geçici dizine açılır; başarıda hedefe taşınır → yarım dizin kalmaz.
'use strict';

const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
const ACCEPT = 'application/vnd.npm.install-v1+json';
const FETCH_TIMEOUT_MS = 15000;
const META_MAX_BYTES = 8 * 1024 * 1024;
const TARBALL_MAX_BYTES = 50 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_ENTRIES = 4000;
const EXTRACT_MAX_BYTES = 100 * 1024 * 1024;
const USER_AGENT = 'reMona-npm-market';

// ── küçük yardımcılar ──────────────────────────────────────────────────────

function msg(e) { return String((e && e.message) || e); }
function clip(s, n) { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n) : t; }

// isValidPackageName — npm ad kuralının güvenli alt kümesi. Yol ayırıcı, `..`,
// boşluk, NUL ve büyük harf karışıklığı baştan reddedilir (registry URL'ine
// giden tek parça budur; burada kaçırma yapılmaz, doğrulama yapılır).
function isValidPackageName(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 214) return false;
  if (s.includes('..') || s.includes('\\') || s.includes('\0') || /\s/.test(s)) return false;
  if (s.startsWith('.')) return false;
  if (s.startsWith('@')) {
    const m = /^@([a-z0-9][a-z0-9._~-]*)\/([a-z0-9][a-z0-9._~-]*)$/i.exec(s);
    return !!m;
  }
  return /^[a-z0-9][a-z0-9._~-]*$/i.test(s);
}

function encodePackageName(name) {
  return name.startsWith('@') ? name.replace('/', '%2F') : encodeURIComponent(name);
}

// ── sürüm ayrıştırma (semver-benzeri, bağımlılıksız) ──────────────────────

function parseVersion(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/^[vV]/, '');
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(s);
  if (!m) return null;
  return {
    major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
  };
}

function compareVersions(a, b) {
  for (const k of ['major', 'minor', 'patch']) {
    if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  }
  const ap = a.pre || [];
  const bp = b.pre || [];
  if (!ap.length && !bp.length) return 0;
  if (!ap.length) return 1;   // sürüm > ön sürüm
  if (!bp.length) return -1;
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    if (ap[i] === undefined) return -1;
    if (bp[i] === undefined) return 1;
    const an = /^\d+$/.test(ap[i]); const bn = /^\d+$/.test(bp[i]);
    if (an && bn) { const x = Number(ap[i]); const y = Number(bp[i]); if (x !== y) return x < y ? -1 : 1; }
    else if (an !== bn) return an ? -1 : 1;   // sayısal < alfanümerik
    else if (ap[i] !== bp[i]) return ap[i] < bp[i] ? -1 : 1;
  }
  return 0;
}

// parsePartial — '1', '1.2', '1.2.x', '1.2.3-beta.1' gibi eksik/ön sürümlü
// parçaları çözer. `wild` true ise eksik parça "herhangi" demektir.
function parsePartial(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/^[vV]/, '');
  if (!s || s === '*' || /^[xX]$/.test(s)) return { major: null, minor: null, patch: null, pre: [], any: true };
  const m = /^(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?$/.exec(s);
  if (!m) return null;
  const num = (p) => (p == null || /^[xX*]$/.test(p) ? null : Number(p));
  const major = num(m[1]); const minor = num(m[2]); const patch = num(m[3]);
  if (major === null) return { major: null, minor: null, patch: null, pre: [], any: true };
  return { major, minor, patch, pre: m[4] ? m[4].split('.') : [], any: false };
}

function cmpToLower(version, wanted) {
  return compareVersions(version, wanted) >= 0;
}
function cmpToUpper(version, wanted) {
  return compareVersions(version, wanted) < 0;
}

function versionFromPartial(p) {
  return `${p.major || 0}.${p.minor || 0}.${p.patch || 0}${p.pre.length ? '-' + p.pre.join('.') : ''}`;
}

// satisfiesOne — tek bir karşılaştırıcıyı uygular. null → aralık geçersiz.
function satisfiesOne(parsed, raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s === '*') return true;
  const op = /^(>=|<=|>|<|=|\^|~)?\s*(.*)$/.exec(s);
  if (!op) return null;
  const operator = op[1] || '=';
  const body = op[2].trim();
  const part = parsePartial(body);
  if (!part) return null;
  if (part.any) return true;   // '=' ile '*' / 'x'

  const lower = parseVersion(versionFromPartial(part));
  if (!lower) return null;
  // Eksik parçalı istekler aralık üretir: '1.2' → >=1.2.0 <1.3.0
  const partialMinor = part.minor === null;
  const partialPatch = part.patch === null;

  if (operator === '^') {
    // ^1.2.3 → >=1.2.3 <2.0.0 · ^0.2.3 → <0.3.0 · ^0.0.3 → <0.0.4
    const upper = { ...lower, pre: [] };
    if (lower.major !== 0) { upper.major += 1; upper.minor = 0; upper.patch = 0; }
    else if (lower.minor !== 0) { upper.minor += 1; upper.patch = 0; }
    else { upper.patch += 1; }
    if (partialMinor) { upper.major = lower.major + 1; upper.minor = 0; upper.patch = 0; }
    return cmpToLower(parsed, lower) && cmpToUpper(parsed, upper);
  }
  if (operator === '~') {
    const upper = { ...lower, pre: [] };
    upper.minor += 1; upper.patch = 0;
    if (partialMinor) { upper.major = lower.major + 1; upper.minor = 0; upper.patch = 0; }
    return cmpToLower(parsed, lower) && cmpToUpper(parsed, upper);
  }
  if (operator === '>') {
    if (!partialPatch) return compareVersions(parsed, lower) > 0;
    // '>1.2' → >=1.3.0 · '>1' → >=2.0.0 (eksik parça bir üst sınıra genişler)
    const upper = { ...lower, pre: [] };
    if (partialMinor) { upper.major = lower.major + 1; upper.minor = 0; upper.patch = 0; }
    else { upper.minor = lower.minor + 1; upper.patch = 0; }
    return compareVersions(parsed, upper) >= 0;
  }
  if (operator === '>=') return compareVersions(parsed, lower) >= 0;
  if (operator === '<') return compareVersions(parsed, lower) < 0;
  if (operator === '<=') {
    if (!partialPatch) return compareVersions(parsed, lower) <= 0;
    // '<=1.2' → <1.3.0 · '<=1' → <2.0.0 (eksik parça bir üst sınıra genişler)
    const upper = { ...lower, pre: [] };
    if (partialMinor) { upper.major = lower.major + 1; upper.minor = 0; upper.patch = 0; }
    else { upper.minor = lower.minor + 1; upper.patch = 0; }
    return compareVersions(parsed, upper) < 0;
  }
  // '=' / çıplak: tam sürüm → eşit; eksik parçalı → aralık
  if (partialPatch) {
    const upper = { ...lower, pre: [] };
    upper.minor = partialMinor ? lower.minor + 1 : lower.minor + 1;
    if (partialMinor) { upper.major = lower.major + 1; upper.minor = 0; upper.patch = 0; }
    return cmpToLower(parsed, lower) && cmpToUpper(parsed, upper);
  }
  return compareVersions(parsed, lower) === 0;
}

// satisfies — semver-benzeri aralık: boşluk = VE, '||' = VEYA, 'a - b' = aralık.
function satisfies(versionRaw, rangeRaw) {
  const version = parseVersion(versionRaw);
  if (!version) return false;
  const range = String(rangeRaw == null ? '' : rangeRaw).trim();
  if (!range || range === '*' || range === 'latest' || range === 'any') return true;
  // Ön sürüm (beta) yalnız aralık da ön sürüm içeriyorsa eşleşir (npm kuralı).
  if (version.pre.length && !/-/.test(range)) return false;
  for (const alt of range.split('||')) {
    const part = alt.trim();
    if (!part) continue;
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(part);
    if (hyphen) {
      const lo = parsePartial(hyphen[1]);
      const hi = parsePartial(hyphen[2]);
      if (!lo || !hi || lo.any || hi.any) continue;
      const lower = parseVersion(versionFromPartial(lo));
      const upper = parseVersion(versionFromPartial(hi));
      if (!lower || !upper) continue;
      if (cmpToLower(version, lower) && compareVersions(version, upper) <= 0) return true;
      continue;
    }
    const tokens = part.split(/\s+/).filter(Boolean);
    let ok = true;
    for (const t of tokens) {
      const r = satisfiesOne(version, t);
      if (r === null || r === false) { ok = false; break; }
    }
    if (ok) return true;
  }
  return false;
}

function isRangeLike(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return false;
  return /^[vV]?\d/.test(s) || /^[\^~><=*]/.test(s) || s === 'x' || s === 'X' || /\|\||\s-\s/.test(s);
}

function isTagToken(raw) {
  return /^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(String(raw == null ? '' : raw).trim());
}

// ── kaynak satırı çözümleme ────────────────────────────────────────────────

// parseNpmSource('npm:@scope/paket@^1.2.0') → { package:'@scope/paket', range:'^1.2.0' }
// Aralık yoksa 'latest' (dist-tag). Geçersiz ad/aralık → null (sessiz yutma YOK:
// kaynak ekleme yolunda net hata üretilir).
function parseNpmSource(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  if (/^npm:/i.test(s)) s = s.slice(4).trim();
  else if (!/^npm:/i.test(s) && !isValidPackageName(s)) return null;
  if (!s) return null;
  let pkg = s;
  let range = 'latest';
  const at = s.lastIndexOf('@');
  if (at > 0) {
    pkg = s.slice(0, at);
    const rest = s.slice(at + 1).trim();
    if (rest) range = rest;
  }
  if (!isValidPackageName(pkg)) return null;
  if (range !== 'latest') {
    if (isRangeLike(range)) { if (!rangeParses(range)) return null; }
    else if (!isTagToken(range)) return null;
  }
  return { package: pkg, range };
}

// rangeParses — tüm karşılaştırıcılar ayrıştırılabiliyor mu (örnek sürümle).
function rangeParses(range) {
  const v = parseVersion('0.0.1');
  if (!v) return false;
  const parts = String(range || '').split('||');
  for (const part of parts) {
    const t = part.trim();
    if (!t) continue;
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(t);
    if (hyphen) {
      if (!parsePartial(hyphen[1]) || !parsePartial(hyphen[2])) return false;
      continue;
    }
    for (const tok of t.split(/\s+/).filter(Boolean)) {
      if (satisfiesOne(v, tok) === null) return false;
    }
  }
  return true;
}

// ── adres güvenliği + HTTP ────────────────────────────────────────────────

// checkUrlSafe — https serbest; http YALNIZ loopback. Döndürür: '' (güvenli) | hata.
function checkUrlSafe(raw, what) {
  let u;
  try { u = new URL(String(raw == null ? '' : raw)); } catch { return `${what || 'adres'}: geçersiz adres`; }
  if (u.protocol === 'https:') return '';
  if (u.protocol === 'http:') {
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h === '::1' || /^127\.\d+\.\d+\.\d+$/.test(h)) return '';
    return `${what || 'adres'}: güvensiz düz http reddedildi (${u.host}) — yalnız loopback http kabul edilir`;
  }
  return `${what || 'adres'}: desteklenmeyen protokol (${u.protocol}) — yalnız https/http`;
}

async function readBodyCapped(res, maxBytes, what) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.length;
        if (maxBytes && total > maxBytes) {
          try { await reader.cancel(); } catch { /* yoksay */ }
          return { ok: false, error: `${what}: yanıt çok büyük (> ${maxBytes} bayt)`, code: 'too-large' };
        }
        chunks.push(buf);
      }
    } catch (e) {
      return { ok: false, error: `${what}: gövde okunamadı (${msg(e)})` };
    }
    return { ok: true, bytes: Buffer.concat(chunks, total) };
  }
  if (typeof res.arrayBuffer === 'function') {
    try {
      const bytes = Buffer.from(await res.arrayBuffer());
      if (maxBytes && bytes.length > maxBytes) return { ok: false, error: `${what}: yanıt çok büyük (> ${maxBytes} bayt)`, code: 'too-large' };
      return { ok: true, bytes };
    } catch (e) { return { ok: false, error: `${what}: gövde okunamadı (${msg(e)})` }; }
  }
  if (typeof res.text === 'function') {
    try {
      const bytes = Buffer.from(await res.text(), 'utf8');
      if (maxBytes && bytes.length > maxBytes) return { ok: false, error: `${what}: yanıt çok büyük (> ${maxBytes} bayt)`, code: 'too-large' };
      return { ok: true, bytes };
    } catch (e) { return { ok: false, error: `${what}: gövde okunamadı (${msg(e)})` }; }
  }
  return { ok: false, error: `${what}: yanıt gövdesi okunamadı` };
}

// fetchBytes — yönlendirme tavanlı, zaman aşımlı, boyut tavanlı GET.
// fetchImpl enjekte edilebilir (testte sahte registry çağrısı; ağ yok kuralı).
async function fetchBytes(rawUrl, opts = {}) {
  const what = opts.what || 'istek';
  const impl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch;
  if (typeof impl !== 'function') return { ok: false, error: `${what}: fetch yok (Node 18+ gerekir)` };
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : FETCH_TIMEOUT_MS;
  const maxRedirects = Number.isInteger(opts.maxRedirects) && opts.maxRedirects >= 0 ? opts.maxRedirects : MAX_REDIRECTS;
  const maxBytes = opts.maxBytes === undefined ? META_MAX_BYTES : opts.maxBytes;
  const headers = { 'user-agent': USER_AGENT, ...(opts.headers || {}) };
  let current = String(rawUrl == null ? '' : rawUrl);

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const unsafe = checkUrlSafe(current, what);
    if (unsafe) return { ok: false, error: unsafe, code: 'url' };
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch { /* yoksay */ } }, timeoutMs) : null;
    try {
      let res;
      try {
        res = await impl(current, { method: 'GET', redirect: 'manual', signal: ctl ? ctl.signal : undefined, headers });
      } catch (e) {
        const m = msg(e);
        const timedOut = /abort/i.test(m) || /timed?\s*out/i.test(m);
        return { ok: false, error: `${what}: ağ hatası (${timedOut ? `${timeoutMs} ms zaman aşımı` : clip(m, 300)})`, code: timedOut ? 'timeout' : 'network' };
      }
      if (!res || typeof res.status !== 'number') return { ok: false, error: `${what}: geçersiz yanıt` };
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : '';
        if (!loc) return { ok: false, error: `${what}: HTTP ${res.status} — yönlendirme adresi yok` };
        if (hop >= maxRedirects) return { ok: false, error: `${what}: yönlendirme tavanı aşıldı (${maxRedirects} hop)`, code: 'redirect' };
        try { current = new URL(loc, current).href; } catch { return { ok: false, error: `${what}: geçersiz yönlendirme adresi (${clip(loc, 120)})` }; }
        continue;
      }
      if (res.status !== 200) {
        try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch { /* yoksay */ }
        return { ok: false, error: `${what}: HTTP ${res.status}`, code: 'http', status: res.status };
      }
      const clen = Number((res.headers && typeof res.headers.get === 'function' ? res.headers.get('content-length') : '') || 0) || 0;
      if (maxBytes && clen > maxBytes) {
        try { if (res.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch { /* yoksay */ }
        return { ok: false, error: `${what}: yanıt çok büyük (${clen} > ${maxBytes} bayt)`, code: 'too-large' };
      }
      const got = await readBodyCapped(res, maxBytes, what);
      if (!got.ok) return got;
      return { ok: true, bytes: got.bytes, status: res.status, url: current, headers: res.headers };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return { ok: false, error: `${what}: yönlendirme tavanı aşıldı (${maxRedirects} hop)`, code: 'redirect' };
}

// ── metadata ──────────────────────────────────────────────────────────────

async function fetchMetadata(pkg, opts = {}) {
  const name = String(pkg == null ? '' : pkg).trim();
  if (!isValidPackageName(name)) return { ok: false, error: `geçersiz paket adı: ${clip(name, 80) || '(boş)'}`, code: 'package' };
  const registry = String(opts.registry || DEFAULT_REGISTRY).trim().replace(/\/+$/, '');
  const baseUnsafe = checkUrlSafe(registry, 'npm registry');
  if (baseUnsafe) return { ok: false, error: baseUnsafe, code: 'url' };
  const url = registry + '/' + encodePackageName(name);
  const got = await fetchBytes(url, {
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
    maxBytes: opts.maxBytes === undefined ? META_MAX_BYTES : opts.maxBytes,
    maxRedirects: opts.maxRedirects,
    what: `npm metadata ${name}`,
    headers: { accept: ACCEPT, ...(opts.headers || {}) },
  });
  if (!got.ok) return got;
  let meta;
  try { meta = JSON.parse(got.bytes.toString('utf8')); } catch (e) {
    return { ok: false, error: `npm metadata ${name}: JSON çözülemedi (${clip(msg(e), 160)})`, code: 'json' };
  }
  if (!meta || typeof meta !== 'object' || !meta.versions || typeof meta.versions !== 'object' || Array.isArray(meta.versions)) {
    return { ok: false, error: `npm metadata ${name}: versions alanı yok`, code: 'shape' };
  }
  return { ok: true, meta, url: got.url, registry };
}

// ── sürüm seçimi ──────────────────────────────────────────────────────────

// enginesMismatch — paket `engines` gereksinimi bu ortamla uyuşuyor mu?
// hostEngines'te olmayan anahtarlar (ör. kabuk) atlanır: bilinmeyen anahtar
// yüzünden kurulumu bloklamak yanlış olur; bilinen anahtar ise fail-closed.
function enginesMismatch(required, hostEngines) {
  if (!required || typeof required !== 'object') return '';
  const host = hostEngines && typeof hostEngines === 'object' ? hostEngines : {};
  for (const key of Object.keys(required)) {
    const want = String(required[key] == null ? '' : required[key]).trim();
    const have = host[key];
    if (!want || have == null || have === '') continue;
    if (want === '*' || want === 'x') continue;
    if (!rangeParses(want)) continue;                 // ayrıştırılamayan gereksinim: engelleme
    if (!satisfies(String(have), want)) return `${key} ${want} (bu ortam: ${have})`;
  }
  return '';
}

function pickVersion(meta, opts = {}) {
  const versions = meta && meta.versions && typeof meta.versions === 'object' ? meta.versions : {};
  const tags = meta && meta['dist-tags'] && typeof meta['dist-tags'] === 'object' ? meta['dist-tags'] : {};
  const hostEngines = opts.engines && typeof opts.engines === 'object' ? opts.engines : { node: process.versions.node };
  const wanted = String(opts.range == null || opts.range === '' ? 'latest' : opts.range).trim();

  let version = '';
  let reason = '';

  if (isRangeLike(wanted)) {
    if (!rangeParses(wanted)) return { ok: false, error: `geçersiz sürüm aralığı: ${clip(wanted, 80)}`, reason: 'range' };
    const candidates = Object.keys(versions).filter((v) => !!parseVersion(v) && satisfies(v, wanted));
    if (!candidates.length) return { ok: false, error: `aralıkla eşleşen sürüm yok: ${clip(wanted, 80)}`, reason: 'range' };
    candidates.sort((a, b) => compareVersions(parseVersion(b), parseVersion(a)));
    version = candidates[0];
    reason = `aralık ${wanted}`;
  } else if (Object.prototype.hasOwnProperty.call(tags, wanted)) {
    version = String(tags[wanted] || '');
    reason = `dist-tags.${wanted}`;
    if (!version) return { ok: false, error: `dist-tags.${wanted} boş`, reason: 'tag' };
  } else if (wanted === 'latest') {
    // latest etiketi yoksa en yüksek kararlı sürüme düş (etiket bozukluğuna dayanıklı).
    const stable = Object.keys(versions).filter((v) => {
      const p = parseVersion(v);
      return p && !p.pre.length;
    });
    if (!stable.length) return { ok: false, error: 'metadata içinde sürüm yok', reason: 'empty' };
    stable.sort((a, b) => compareVersions(parseVersion(b), parseVersion(a)));
    version = stable[0];
    reason = 'dist-tags.latest yok — en yüksek kararlı sürüm';
  } else {
    return { ok: false, error: `bilinmeyen sürüm/etiket: ${clip(wanted, 80)}`, reason: 'tag' };
  }

  if (!versions[version]) return { ok: false, error: `sürüm metadata'da yok: ${clip(version, 80)}`, reason: 'missing' };
  const mismatch = enginesMismatch(versions[version].engines, hostEngines);
  if (mismatch) {
    return { ok: false, error: `sürüm ${version} bu ortamla uyumsuz — engines: ${mismatch}`, reason: 'engines', version };
  }
  return { ok: true, version, reason };
}

// ── tarball indirme + bütünlük ────────────────────────────────────────────

function timingSafeEqualText(a, b) {
  const ba = Buffer.from(String(a == null ? '' : a), 'utf8');
  const bb = Buffer.from(String(b == null ? '' : b), 'utf8');
  if (ba.length !== bb.length) return false;
  try { return crypto.timingSafeEqual(ba, bb); } catch { return false; }
}

// integrityMatches — dist.integrity ('sha512-<base64>') ile içeriği karşılaştırır.
// Yalnız sha512 kabul edilir; sha1/sha256 ya da eksik alan reddedilir (fail-closed).
function integrityMatches(bytes, integrity) {
  const declared = String(integrity == null ? '' : integrity).trim();
  const m = /^sha512-([A-Za-z0-9+/]+={0,2})$/.exec(declared);
  if (!m) return false;
  const actual = 'sha512-' + crypto.createHash('sha512').update(bytes).digest('base64');
  return timingSafeEqualText(actual, declared);
}

async function downloadTarball(meta, version, opts = {}) {
  const v = String(version == null ? '' : version).trim();
  const vmeta = meta && meta.versions && meta.versions[v];
  if (!vmeta) return { ok: false, error: `sürüm metadata'da yok: ${clip(v, 80)}`, code: 'version' };
  const dist = vmeta.dist && typeof vmeta.dist === 'object' ? vmeta.dist : {};
  const url = String(dist.tarball || '').trim();
  if (!url) return { ok: false, error: `${v}: dist.tarball adresi yok — indirme reddedildi`, code: 'tarball' };
  const unsafe = checkUrlSafe(url, `npm tarball ${v}`);
  if (unsafe) return { ok: false, error: unsafe, code: 'url' };
  const integrity = String(dist.integrity || '').trim();
  if (!/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(integrity)) {
    return {
      ok: false,
      error: `${v}: dist.integrity sha512 yok — indirme REDDEDİLDİ (bütünlük doğrulanamaz)`,
      code: 'integrity-missing',
    };
  }
  const got = await fetchBytes(url, {
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
    maxBytes: opts.maxBytes === undefined ? TARBALL_MAX_BYTES : opts.maxBytes,
    maxRedirects: opts.maxRedirects,
    what: `npm tarball ${v}`,
  });
  if (!got.ok) return got;
  const bytes = got.bytes;
  if (!integrityMatches(bytes, integrity)) {
    return { ok: false, error: `tarball bütünlüğü doğrulanamadı (sha512 uyuşmuyor): ${clip(url, 160)}`, code: 'integrity-mismatch' };
  }
  return { ok: true, bytes, integrity, size: bytes.length, url: got.url };
}

// ── ustar okuyucu + güvenli açma ─────────────────────────────────────────

const TAR_BLOCK = 512;

function headerString(hdr, off, len) {
  const end = hdr.indexOf(0, off);
  const slice = hdr.subarray(off, end === -1 || end > off + len ? off + len : end);
  return slice.toString('utf8');
}

// parseOctal — tar sayı alanı. GNU base-256 (ilk bayt 0x80) da desteklenir.
function parseOctal(buf, off, len) {
  const slice = buf.subarray(off, off + len);
  if (!slice.length) return 0;
  if (slice[0] & 0x80) {
    let v = 0;
    for (let i = 1; i < slice.length; i++) v = v * 256 + slice[i];
    return v;
  }
  const s = slice.toString('latin1').replace(/\0[\s\S]*$/, '').trim();
  if (!s) return 0;
  if (!/^[0-7]+$/.test(s)) return null;
  return parseInt(s, 8);
}

function headerChecksumOk(hdr) {
  const stored = parseOctal(hdr, 148, 8);
  if (stored === null) return false;
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < TAR_BLOCK; i++) {
    const b = (i >= 148 && i < 156) ? 0x20 : hdr[i];
    unsigned += b;
    signed += b > 127 ? b - 256 : b;
  }
  return stored === unsigned || stored === signed;
}

// isUnsafeTarPath — açma yolunda TEK güvenlik kapısı: mutlak yol, `..`, sürücü
// harfi, NUL, iki nokta (Windows ADS) ve ters bölü reddedilir.
function isUnsafeTarPath(name) {
  const raw = String(name == null ? '' : name);
  if (!raw || raw.includes('\0')) return true;
  if (/^[A-Za-z]:/.test(raw)) return true;
  if (raw.includes('\\')) return true;
  if (raw.startsWith('/')) return true;
  for (const seg of raw.split('/')) {
    if (seg === '..') return true;
    if (seg.includes(':')) return true;
  }
  return false;
}

// sanitizeTarRel — güvenli adı göreli yola çevirir (başındaki './' ile boş
// parçalar temizlenir; güvenlik denetimi zaten isUnsafeTarPath'te yapıldı).
function sanitizeTarRel(name) {
  const parts = String(name == null ? '' : name).split('/').filter((p) => p && p !== '.');
  return parts.join('/');
}

function removeQuiet(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// extractTarball — gzip'li ustar'ı hedefe açar. Önce hedefin YANINDA geçici
// dizine yazar; başarıda hedefe taşır (yarım kurulum kalmaz, hata hedefi bozmaz).
function extractTarball(bytes, opts = {}) {
  const dest = String(opts.dest == null ? '' : opts.dest).trim();
  if (!dest) return { ok: false, error: 'çıkarma hedefi (dest) gerekli' };
  const maxEntries = Number.isInteger(opts.maxEntries) && opts.maxEntries > 0 ? opts.maxEntries : MAX_ENTRIES;
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : EXTRACT_MAX_BYTES;
  if (!Buffer.isBuffer(bytes) || !bytes.length) return { ok: false, error: 'tarball boş ya da Buffer değil' };
  if (bytes.length < 4 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    return { ok: false, error: 'tarball gzip değil (gzip sihirli baytları yok)' };
  }
  let tar;
  try { tar = zlib.gunzipSync(bytes, { maxOutputLength: maxBytes + TAR_BLOCK }); } catch (e) {
    return { ok: false, error: `gzip açılamadı (${clip(msg(e), 160)})` };
  }
  const target = path.resolve(dest);
  const parent = path.dirname(target);
  try { fs.mkdirSync(parent, { recursive: true }); } catch (e) {
    return { ok: false, error: `hedef klasör oluşturulamadı (${clip(msg(e), 160)})` };
  }
  let staging = '';
  try { staging = fs.mkdtempSync(path.join(parent, '.remona-npm-extract-')); } catch (e) {
    return { ok: false, error: `geçici dizin oluşturulamadı (${clip(msg(e), 160)})` };
  }
  const files = [];
  let entries = 0;
  let totalBytes = 0;
  try {
    let off = 0;
    while (off + TAR_BLOCK <= tar.length) {
      const hdr = tar.subarray(off, off + TAR_BLOCK);
      let allZero = true;
      for (let i = 0; i < TAR_BLOCK; i++) { if (hdr[i] !== 0) { allZero = false; break; } }
      if (allZero) break;   // arşiv sonu
      if (!headerChecksumOk(hdr)) throw new Error(`tar başlık sağlaması bozuk (offset ${off})`);
      const prefix = headerString(hdr, 345, 155);
      let name = headerString(hdr, 0, 100);
      if (prefix) name = prefix.replace(/\/+$/, '') + '/' + name;
      const type = hdr[156] === 0 ? '0' : String.fromCharCode(hdr[156]);
      const size = parseOctal(hdr, 124, 12);
      if (size === null || size < 0) throw new Error(`tar boyut alanı bozuk (${clip(name, 120)})`);
      const dataStart = off + TAR_BLOCK;
      const next = dataStart + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
      if (next > tar.length) throw new Error(`tar kesik: ${clip(name, 120)} (${size} bayt ilan edildi)`);

      entries++;
      if (entries > maxEntries) throw new Error(`tar giriş tavanı aşıldı (> ${maxEntries})`);

      // pax başlıkları: içerik atlanır (ad/boyut bilgisi taşır ama yol kapısını
      // atlamaz; gerçek girdi kendi başlığıyla yeniden denetlenir).
      if (type === 'x' || type === 'g') { off = next; continue; }
      if (type === 'L' || type === 'K') throw new Error('GNU uzun-ad tar başlığı desteklenmez (reddedildi)');
      if (type === '1' || type === '2') throw new Error(`güvenlik: bağlantı (${type === '1' ? 'hardlink' : 'symlink'}) girdisi REDDEDİLDİ: ${clip(name, 120)}`);
      if (type !== '0' && type !== '5') throw new Error(`desteklenmeyen tar girdi türü '${type}': ${clip(name, 120)}`);

      if (isUnsafeTarPath(name)) {
        throw new Error(`güvenlik: güvensiz tar yolu REDDEDİLDİ (${clip(name, 120)})`);
      }
      const rel = sanitizeTarRel(name);
      if (!rel) { off = next; continue; }
      const out = path.join(staging, rel);
      const inside = out === staging || out.startsWith(staging + path.sep);
      if (!inside) throw new Error(`güvenlik: hedef dizin dışına çıkan yol REDDEDİLDİ (${clip(name, 120)})`);

      if (type === '5') {
        fs.mkdirSync(out, { recursive: true });
        off = next;
        continue;
      }
      totalBytes += size;
      if (totalBytes > maxBytes) throw new Error(`tar toplam boyut tavanı aşıldı (> ${maxBytes} bayt)`);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, tar.subarray(dataStart, dataStart + size));
      files.push(rel);
      off = next;
    }
    // Başarı: atomik taşıma. Hedef varsa önce kaldırılır (Windows'ta rename
    // dolu dizin üzerine yazmaz); geçici dizin aynı birimde olduğu için taşıma ucuz.
    if (fs.existsSync(target)) removeQuiet(target);
    fs.renameSync(staging, target);
    return { ok: true, files, entries, bytes: totalBytes, dest: target };
  } catch (e) {
    removeQuiet(staging);
    return { ok: false, error: clip(msg(e), 300) };
  }
}

module.exports = {
  DEFAULT_REGISTRY,
  ACCEPT,
  FETCH_TIMEOUT_MS,
  META_MAX_BYTES,
  TARBALL_MAX_BYTES,
  MAX_REDIRECTS,
  MAX_ENTRIES,
  EXTRACT_MAX_BYTES,
  parseNpmSource,
  parseVersion,
  compareVersions,
  satisfies,
  isRangeLike,
  isValidPackageName,
  checkUrlSafe,
  fetchMetadata,
  fetchBytes,
  pickVersion,
  enginesMismatch,
  downloadTarball,
  integrityMatches,
  isUnsafeTarPath,
  extractTarball,
};
