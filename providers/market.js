// reMona — eklenti pazarı (ANA SÜREÇ; Electron'suz — tools/market-check.mjs
// doğrudan require eder).
//
// Standart `marketplace.json` katalog biçimini okur:
//
//   {
//     "name": "benim-pazaryerim",
//     "plugins": [
//       { "name": "hello-world", "source": "./plugins/hello-world",
//         "description": "…", "version": "0.1.0", "category": "demo",
//         "tags": ["starter"] },
//       { "name": "tek-dosya", "source": { "source": "url", "url": "https://…/tek.js" } }
//     ]
//   }
//
// Kaynak (entry.source) türleri:
//   "./plugins/x"                     → katalog tabanına göreli yol
//   { source: "github", repo, path, ref }
//   { source: "git", url, path, ref }
//   { source: "url", url }            → tek .js dosyası indirir
//   { source: "directory" | "file", path }
//   { source: "npm", package, version|range } → npm registry tarball (aşağıda)
//
// Pazar KAYNAĞI türleri (kullanıcının eklediği satır):
//   sahip/depo[@ref]   → github   ·  https://…/*.git / git@…:…  → git
//   https://…marketplace.json → url ·  yerel klasör → dir · yerel .json → file
//   npm:<paket>[@sürüm] → npm     (registry metadata → sürüm → tarball → sha512 → ustar)
//
// npm kanalı:
//   · metadata: GET <registry>/<paket>, 15 sn, 8 MB, yönlendirme tavanı
//   · sürüm: dist-tags + semver-benzeri aralık + engines uyumu (uyumsuzsa NET hata)
//   · tarball: dist.tarball, dist.integrity sha512 ZORUNLU (yok/uyuşmazsa red)
//   · açma: zlib + asgari ustar; mutlak yol/'..'/symlink RED; 50 MB/4.000 giriş tavanı
//   · kurulum SERİ kuyrukta koşar; onProgress({phase,pkg,version,pct}) yayınlanır;
//     hata → kısmi dizin temizlenir + log satırı (`market-install.log`)
//   Güvenlik ayrıntısı: providers/npm-registry.js (saf, ağsız test edilebilir).
//
// Kurulum hedefleri (uygulama klasörü değil, çalışma alanı):
//   tek .js                → <ws>/.remona/plugins/<ad>.js      (koşu başında yüklenir)
//   SKILL.md'li klasör     → <ws>/.remona/skills/<ad>/         (beceri)
//   plugin.json'lu paket   → <ws>/.remona/plugins/<ad>/ (paket tümüyle kopyalanır;
//     skills/* beceri köküne ayrıca kopyalanır; commands/agents/MCP/hooks sayısal
//     kayıt olarak deftere yazılır — bu bileşenler reMona'da elle kurulur)
//
// Güven: kurulum ÇALIŞMA ALANINA KOD ekler; eklenti araçları ana süreçte projenin
// güven düzeyiyle koşar (providers/plugins.js). Burada ek onay diyaloğu yoktur —
// karar kullanıcıdadır; panel kaynak güveni uyarısını ve iki adımlı onayı gösterir.
//
// Defter: <ws>/.remona/market.json → { sources, installed, disabled }.
// Pasif eklentiler plugins.js tarafından bu defterin disabled listesinden süzülür.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const appdir = require('./appdir');
const npmRegistry = require('./npm-registry');

const MARKET_FILE = 'market.json';
const INSTALL_LOG_FILE = 'market-install.log';
const SKILL_FILES = ['SKILL.md', 'skill.md', 'Skill.md'];
const FETCH_TIMEOUT_MS = 20000;
const GIT_TIMEOUT_MS = 120000;
const CATALOG_MAX = 5 * 1024 * 1024;
const BLOB_MAX = 1024 * 1024;
const SINGLE_FILE_MAX = 512 * 1024;
const DIR_TOTAL_MAX = 8 * 1024 * 1024;
const DIR_FILE_COUNT_MAX = 400;

// ── küçük yardımcılar ──────────────────────────────────────────────────────

function marketFile(ws) { return path.join(String(ws || ''), appdir.APP_DIR, MARKET_FILE); }
function pluginsDir(ws) { return path.join(String(ws || ''), appdir.APP_DIR, 'plugins'); }
function skillsDir(ws) { return path.join(String(ws || ''), appdir.APP_DIR, 'skills'); }

function sanitizeKey(raw, fallback) {
  const t = String(raw == null ? (fallback || '') : raw).trim().replace(/[^A-Za-z0-9._-]/g, '_');
  if (!t || t.length > 64) return String(fallback || 'eklenti');
  return t;
}

function clip(s, max) {
  return String(s == null ? '' : s).length > max ? String(s).slice(0, max) : String(s == null ? '' : s);
}

function readState(ws) {
  const st = { sources: [], installed: {}, disabled: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(marketFile(ws), 'utf8'));
    if (Array.isArray(raw.sources)) st.sources = raw.sources.filter((s) => s && typeof s === 'object');
    if (raw.installed && typeof raw.installed === 'object' && !Array.isArray(raw.installed)) {
      st.installed = raw.installed;
    }
    if (Array.isArray(raw.disabled)) st.disabled = raw.disabled.map(String);
  } catch { /* dosya yok ya da bozuk: boş defter ile devam */ }
  return st;
}

function writeState(ws, st) {
  fs.mkdirSync(path.dirname(marketFile(ws)), { recursive: true });
  fs.writeFileSync(marketFile(ws), JSON.stringify(st, null, 2) + '\n', 'utf8');
}

// ── kaynak girişi çözümleme ────────────────────────────────────────────────

// Kullanıcının yazdığı tek satır → pazar kaynağı kaydı. Öncelik: şemalı bağ > git
// biçimi > diskte var olan yol > "sahip/depo" GitHub kalıbı.
function parseSourceInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // npm registry kaynağı: 'npm:<paket>[@sürüm|@aralık|@etiket]'. Diğer
  // kalıplardan ÖNCE gelir: 'npm:@scope/x' aksi hâlde GitHub kalıbına düşerdi.
  if (/^npm:/i.test(s)) {
    const p = npmRegistry.parseNpmSource(s);
    if (!p) return null;
    return { kind: 'npm', ref: p.package, branch: p.range };
  }
  if (/^https?:\/\//i.test(s)) {
    if (/\.git$/i.test(s)) return { kind: 'git', ref: s };
    return { kind: 'url', ref: s };
  }
  if (/\.git$/i.test(s) || /^git@/.test(s) || /^ssh:\/\//i.test(s)) return { kind: 'git', ref: s };
  let st = null;
  try { st = fs.statSync(s); } catch { /* diskte yok */ }
  if (st && st.isDirectory()) return { kind: 'dir', ref: s };
  if (st && st.isFile()) return { kind: 'file', ref: s };
  const body = stripRefBranch(s);
  if (s.indexOf('@') > 0) { // sahip/depo@ref — diskte yoksa GitHub hesabıdır
    if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(body)) return { kind: 'github', ref: body, branch: refBranch(s) };
  }
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(s)) return { kind: 'github', ref: s, branch: '' };
  return null;
}

function stripRefBranch(s) {
  const i = String(s || '').lastIndexOf('@');
  return i > 0 ? s.slice(0, i) : String(s || '');
}
function refBranch(s) {
  const i = String(s || '').lastIndexOf('@');
  return i > 0 ? s.slice(i + 1) : '';
}

function normalizeSource(rec) {
  // npm: ref = paket adı, branch = sürüm aralığı/etiketi. '@' ayıklaması
  // (stripRefBranch) burada UYGULANMAZ — kapsamlı paket '@scope/ad' değil,
  // sürüm eki '@1.2' ayıklanmalı; ayrıştırma parseNpmSource'da yapıldı.
  if (rec.kind === 'npm') {
    const p = npmRegistry.parseNpmSource('npm:' + rec.ref + (rec.branch ? '@' + rec.branch : ''));
    if (!p) return null;
    const out = { id: 'npm:' + p.package, kind: 'npm', ref: p.package, branch: p.range };
    out.name = sourceName(out);
    return out;
  }
  const branch = refBranch(rec.ref);
  const out = {
    id: rec.kind + ':' + stripRefBranch(rec.ref),
    kind: rec.kind,
    ref: stripRefBranch(rec.ref),
    branch: String(rec.branch || branch || ''),
  };
  out.name = sourceName(out);
  return out;
}

function sourceName(src) {
  if (src.kind === 'npm') return String(src.ref || 'npm');
  if (src.kind === 'dir' || src.kind === 'file') return path.basename(src.ref) || src.ref;
  if (src.kind === 'github') return src.ref;
  if (src.kind === 'git') {
    const m = /\/([^/]+?)(?:\.git)?$/.exec(src.ref);
    return m ? m[1] : src.ref;
  }
  try {
    const u = new URL(src.ref);
    const seg = u.pathname.split('/').filter(Boolean).pop() || '';
    return (seg && seg !== '/' ? seg.replace(/\.json$/i, '') : '') || u.host;
  } catch { return 'url'; }
}

// ── ağ + git ───────────────────────────────────────────────────────────────

let gitOk = null;
function gitAvailable() {
  if (gitOk !== null) return gitOk;
  try {
    gitOk = spawnSync('git', ['--version'], { timeout: 5000, windowsHide: true }).status === 0;
  } catch { gitOk = false; }
  return gitOk;
}

async function httpText(url, what, max = CATALOG_MAX) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(url, { signal: ctl.signal, headers: { 'user-agent': 'reMona-market' } });
  } catch (e) {
    throw new Error(`${what}: ağ hatası (${String((e && e.message) || e)})`);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} (${url})`);
  const text = await res.text();
  if (text.length > max) throw new Error(`${what}: yanıt çok büyük (> ${Math.round(max / 1024)} KB)`);
  return text;
}

async function httpBuffer(url, what, max = SINGLE_FILE_MAX) {
  const text = await httpText(url, what, max + 1024);
  return Buffer.from(text, 'utf8');
}

// gitHead — klonlanan çalışma ağacının tam commit kimliği.
function gitHead(dst) {
  const r = spawnSync('git', ['-C', dst, 'rev-parse', 'HEAD'], { timeout: 10000, windowsHide: true, encoding: 'utf8' });
  return r.status === 0 ? String(r.stdout || '').trim() : '';
}

// gitClone — paketi indirir. `sha` verilirse içerik O KESİN KOMMİTE sabitlenir
// ve indirilen baş doğrulanır (fail-closed).
//
// Neden `sha` ayrı yol: `clone --depth 1` yalnız dal UCUNU getirir, katalogdaki
// sha o uca denk gelmeyebilir. Bu yüzden init + fetch(<sha>) + checkout
// kullanılır; GitHub tek bir commit'i fetch etmeye izin verir.
function gitClone(url, branch, dst, what, sha) {
  if (!gitAvailable()) throw new Error(`${what}: git bulunamadı (git kurulu olmalı)`);
  if (sha) {
    const step = (args) => spawnSync('git', args, { timeout: GIT_TIMEOUT_MS, windowsHide: true, encoding: 'utf8' });
    step(['init', '--quiet', dst]);
    step(['-C', dst, 'remote', 'add', 'origin', String(url)]);
    const f = step(['-C', dst, 'fetch', '--depth', '1', '--quiet', 'origin', String(sha)]);
    if (f.status !== 0) {
      throw new Error(`${what}: sabitlenen commit alınamadı (${String(sha).slice(0, 12)}): ${clip(String(f.stderr || f.stdout || ''), 300)}`);
    }
    const c = step(['-C', dst, 'checkout', '--quiet', 'FETCH_HEAD']);
    if (c.status !== 0) {
      throw new Error(`${what}: sabitlenen commit açılamadı: ${clip(String(c.stderr || c.stdout || ''), 300)}`);
    }
    const head = gitHead(dst);
    // Doğrulama BAŞARISIZSA KURULUM DURUR. Uyarı vermek, sessizce farklı içerik
    // kurmaktan iyidir ama "kuruldu" demek yanlıştır: kullanıcı "şunu kurdum"
    // dediğinde bugün aldığı içerik yarın da aynı olmalıdır.
    if (head && !head.startsWith(String(sha))) {
      throw new Error(`${what}: içerik doğrulanamadı (beklenen ${String(sha).slice(0, 12)}, gelen ${head.slice(0, 12)}) — kurulum durduruldu`);
    }
    return dst;
  }
  const args = ['clone', '--depth', '1', '--quiet'];
  if (branch) args.push('--branch', branch);
  args.push(url, dst);
  const r = spawnSync('git', args, { timeout: GIT_TIMEOUT_MS, windowsHide: true });
  if (r.status !== 0) {
    throw new Error(`${what}: git clone başarısız ${clip(String(r.stderr || r.stdout || ''), 300)}`);
  }
  return dst;
}

function tempCloneRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'remona-mkt-' + tag + '-'));
}

// ── npm kanalı (registry metadata + kurulum kuyruğu) ───────────────────────

// Registry tabanı: varsayılan resmî registry. Yerel ayna / test sunucusu için
// setNpmRegistry() ya da REMONA_NPM_REGISTRY ortam değişkeni kullanılır.
// (Ağ kuralı: bu dosya testte YALNIZ loopback sahte registry'e gider.)
let npmRegistryUrl = String(process.env.REMONA_NPM_REGISTRY || '').trim();
const NPM_META_TTL_MS = 60 * 1000;
const npmMetaCache = new Map();

function setNpmRegistry(url) {
  npmRegistryUrl = String(url == null ? '' : url).trim();
  npmMetaCache.clear();
}
function npmRegistryOpts() {
  return npmRegistryUrl ? { registry: npmRegistryUrl } : {};
}
function clearNpmCache(pkg) {
  if (pkg == null) npmMetaCache.clear();
  else npmMetaCache.delete(String(pkg));
}
// hostEngines — sürüm seçiminde `engines` karşılaştırmasının "bu ortam" tarafı.
function hostEngines() {
  return { node: process.versions.node };
}
async function npmMeta(pkg, { fresh = false } = {}) {
  const key = String(pkg || '');
  const hit = npmMetaCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < NPM_META_TTL_MS) return hit.result;
  const r = await npmRegistry.fetchMetadata(key, npmRegistryOpts());
  if (r.ok) npmMetaCache.set(key, { at: Date.now(), result: r });
  return r;
}

// Kurulum kuyruğu + ilerleme + log: SERİ (plan: "kuyruk seridir, her işlem
// loglanır, başarısızlık görünür"). renderer/market.js aynı süreçteki
// `sourcesChange`/`browse` yanıtındaki `queue` alanını okuyup ilerlemeyi çizer
// (main.js IPC'sine yeni kanal eklenmeden). Diske de yazılır: yeniden açılışta
// son satırlar kaybolmaz.
const installLog = [];
const INSTALL_LOG_KEEP = 120;
let installChain = Promise.resolve();
let queueDepth = 0;
const progressState = { active: false, phase: '', pkg: '', version: '', pct: 0, startedAt: 0 };

function clipMsg(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) : t;
}

function installLogPath(ws) {
  return path.join(String(ws || ''), appdir.APP_DIR, INSTALL_LOG_FILE);
}

function logInstall(ws, level, row) {
  const rec = {
    at: new Date().toISOString(),
    level: level || 'info',
    phase: String((row && row.phase) || ''),
    pkg: clipMsg((row && row.pkg) || '', 120),
    version: clipMsg((row && row.version) || '', 60),
    pct: Number((row && row.pct) || 0),
    msg: clipMsg((row && row.msg) || '', 400),
  };
  installLog.push(rec);
  while (installLog.length > INSTALL_LOG_KEEP) installLog.shift();
  try {
    fs.mkdirSync(path.dirname(installLogPath(ws)), { recursive: true });
    fs.appendFileSync(installLogPath(ws), JSON.stringify(rec) + '\n', 'utf8');
    // Dosya büyürse son satırlarla yeniden yaz (tavan: ~256 KB).
    if (fs.statSync(installLogPath(ws)).size > 256 * 1024) {
      const rows = fs.readFileSync(installLogPath(ws), 'utf8').split('\n').filter(Boolean).slice(-INSTALL_LOG_KEEP);
      fs.writeFileSync(installLogPath(ws), rows.join('\n') + '\n', 'utf8');
    }
  } catch { /* log yazılamazsa kurulum DURMAZ (görünürlük kaybı, işlev kaybı değil) */ }
  return rec;
}

function progressEmitter(opts) {
  const fn = opts && typeof opts.onProgress === 'function' ? opts.onProgress : null;
  return (p) => {
    const step = {
      phase: String((p && p.phase) || ''),
      pkg: String((p && p.pkg) || ''),
      version: String((p && p.version) || ''),
      pct: Math.max(0, Math.min(100, Math.round(Number((p && p.pct) || 0)))),
    };
    progressState.active = step.phase !== 'done' && step.phase !== 'error';
    progressState.phase = step.phase;
    progressState.pkg = step.pkg;
    progressState.version = step.version;
    progressState.pct = step.pct;
    if (step.phase === 'start') progressState.startedAt = Date.now();
    if (fn) { try { fn(step); } catch { /* dinleyici hatası kurulumu düşürmez */ } }
  };
}

function installStatus() {
  return {
    active: !!progressState.active,
    pending: queueDepth,
    progress: {
      phase: progressState.phase,
      pkg: progressState.pkg,
      version: progressState.version,
      pct: progressState.pct,
      startedAt: progressState.startedAt,
    },
    log: installLog.slice(-14).map((r) => ({ ...r })),
  };
}

// Seri kuyruk: aynı anda yalnız bir kurulum koşar. Hata kuyruğu KİLİTLEMEZ
// (installChain her zaman "başarılı" zincire bağlanır), çağırana reddedilir.
function enqueueInstall(task) {
  queueDepth++;
  const run = installChain.then(() => task());
  installChain = run.then(() => undefined, () => undefined);
  return run.finally(() => { queueDepth--; });
}

// ── katalog okuma ──────────────────────────────────────────────────────────

function parseCatalogText(text) {
  let json;
  try { json = JSON.parse(text); } catch (e) {
    throw new Error('marketplace.json çözülemedi: ' + String((e && e.message) || e));
  }
  const list = Array.isArray(json) ? json : json && json.plugins;
  if (!Array.isArray(list)) throw new Error('geçersiz katalog: plugins dizisi yok');
  const catalog = {
    name: String(!Array.isArray(json) && json && json.name ? json.name : '') || 'katalog',
    description: String(!Array.isArray(json) && json && json.description ? json.description : ''),
    // pluginRoot — göreli source yollarının çözüldüğü taban dizin.
    pluginRoot: String(!Array.isArray(json) && json && json.pluginRoot ? json.pluginRoot : ''),
    plugins: [],
    errors: [],
  };
  for (const p of list) {
    if (!p || typeof p !== 'object') { catalog.errors.push('geçersiz girdi atlandı'); continue; }
    if (!p.name || typeof p.name !== 'string') { catalog.errors.push('adsız girdi atlandı'); continue; }
    if (!p.source && !p.repository && typeof p.source !== 'string' && typeof p.source !== 'object' && !p.src) {
      catalog.errors.push(`${p.name}: kaynak yazılmamış`);
      continue;
    }
    catalog.plugins.push({
      name: p.name,
      source: p.source,
      description: clip(p.description || '', 400),
      version: p.version ? String(p.version) : '',
      category: p.category ? String(p.category) : '',
      tags: Array.isArray(p.tags) ? p.tags.map(String) : (typeof p.tags === 'string' ? p.tags.split(/\s*[,;]\s*/) : []),
    });
  }
  return catalog;
}

// Eklenti paketleri kök `marketplace.json` veya `.remona-plugin/marketplace.json` altındadır.
const MARKET_JSON_CANDIDATES = [
  'marketplace.json',
  path.join('.remona-plugin', 'marketplace.json'),
];

function readFsMarketJson(dir) {
  for (const rel of MARKET_JSON_CANDIDATES) {
    const f = path.join(dir, rel);
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  }
  return '';
}

// Kaynağa göre katalog + katalog tabanını getir.
// base: { fs: <yerel dizin> } veya { url: <dizin bağlantısı, sonda / var> }.
async function fetchCatalog(source) {
  const what = `pazar kaynağı ${source.name || source.ref}`;
  if (source.kind === 'npm') {
    // npm'de "katalog" tek pakettir: registry metadata'sından sürüm çözülür ve
    // tek girdilik sanal katalog döner. Böylece pazarın geri kalanı (kart,
    // kurulum hattı, güncelleme rozeti) DEĞİŞMEDEN çalışır.
    const metaR = await npmMeta(source.ref);
    if (!metaR.ok) throw new Error(`${what}: ${metaR.error}`);
    const picked = npmRegistry.pickVersion(metaR.meta, {
      range: source.branch || 'latest',
      engines: hostEngines(),
    });
    if (!picked.ok) throw new Error(`${what}: ${picked.error}`);
    const vmeta = (metaR.meta.versions && metaR.meta.versions[picked.version]) || {};
    const dep = vmeta.deprecated ? ' · kullanımdan kaldırıldı' : '';
    return {
      catalog: {
        name: 'npm · ' + source.ref,
        description: clip(String(metaR.meta.description || vmeta.description || ''), 400),
        pluginRoot: '',
        plugins: [{
          name: source.ref,
          source: { source: 'npm', package: source.ref, version: picked.version },
          description: clip(String(vmeta.description || metaR.meta.description || ''), 400) + dep,
          version: picked.version,
          category: 'npm',
          tags: Array.isArray(vmeta.keywords) ? vmeta.keywords.map(String).slice(0, 5) : [],
        }],
        errors: [],
      },
      base: { npm: { package: source.ref, version: picked.version } },
      npm: { package: source.ref, version: picked.version },
    };
  }
  if (source.kind === 'url') {
    const cat = parseCatalogText(await httpText(source.ref, `${what} kataloğu`));
    const dirUrl = new URL(source.ref).href.replace(/[^/]*$/, '');
    return { catalog: cat, base: { url: dirUrl } };
  }
  if (source.kind === 'file') {
    return { catalog: parseCatalogText(fs.readFileSync(source.ref, 'utf8')), base: { fs: path.dirname(path.resolve(source.ref)) } };
  }
  if (source.kind === 'dir') {
    const text = readFsMarketJson(path.resolve(source.ref));
    if (!text) throw new Error(`${what}: klasörde marketplace.json yok`);
    return { catalog: parseCatalogText(text), base: { fs: path.resolve(source.ref) } };
  }
  if (source.kind === 'github') {
    const repo = String(source.ref || '').replace(/\.git$/i, '');
    const refs = source.branch ? [source.branch] : ['HEAD', 'main', 'master'];
    let lastErr = null;
    for (const r of refs) {
      try {
        const url = `https://raw.githubusercontent.com/${repo}/${r}/marketplace.json`;
        const cat = parseCatalogText(await httpText(url, `${what} kataloğu`));
        return { catalog: cat, base: { fs: null, github: { repo, branch: r } } };
      } catch (e) { lastErr = e; }
    }
    if (gitAvailable()) { // raw kapalıysa git ile dene
      const tmp = tempCloneRoot('gh');
      try {
        gitClone(`https://github.com/${repo}.git`, source.branch || '', tmp, what);
        const text = readFsMarketJson(tmp);
        if (text) return { catalog: parseCatalogText(text), base: { fs: tmp, github: { repo, branch: source.branch || '' } } };
      } catch (e) { lastErr = e; }
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* gidemezse tmpdir temizler */ }
    }
    throw lastErr || new Error(`${what}: katalog okunamadı`);
  }
  if (source.kind === 'git') {
    const tmp = tempCloneRoot('git');
    let moved = false;
    try {
      gitClone(source.ref, source.branch || '', tmp, what);
      moved = true;
      const text = readFsMarketJson(tmp);
      if (!text) throw new Error(`${what}: depoda marketplace.json yok`);
      return { catalog: parseCatalogText(text), base: { fs: tmp, tmp } };
    } finally {
      if (!moved) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ } }
    }
  }
  throw new Error(`bilinmeyen kaynak türü: ${source.kind}`);
}

// ── girdi kaynağı çözümleme (katalog girdisi → materyal tanımı) ────────────

// requireLocalBase — 'directory'/'file' girdi kaynakları YALNIZ yerel tabanlı
// kataloglarda (dir/file/git-klonu) çözülür; bağlantı kataloğunda hata.
function requireLocalBase(catBase) {
  if (!catBase || !catBase.fs) {
    throw new Error('yerel yol kaynağı bağlantı kataloğunda çözülemez — GitHub depo kaynağı ekleyin');
  }
  return catBase.fs;
}

function fsMaterial(base, rel, what) {
  if (!base) throw new Error(`${what}: yerel yol kaynağı bağlantı kataloğunda çözülemez`);
  const p = path.resolve(base, rel || '.');
  let st = null;
  try { st = fs.statSync(p); } catch { throw new Error(`${what}: yerel yol bulunamadı (${p})`); }
  if (st.isDirectory()) return { kind: 'fs_dir', dir: p };
  return { kind: 'fs_file', file: p };
}

// joinRoot — katalogdaki pluginRoot ile göreli girdi yolunu birleştirir.
// pluginRoot yoksa yol aynen döner (katalog köküne göre çözülür).
function joinRoot(root, rel) {
  const r = String(root || '').replace(/^\.?[\\/]+/, '').replace(/[\\/]+$/, '');
  const s = String(rel == null ? '' : rel).replace(/^\.?[\\/]+/, '');
  if (!r) return s;
  return s ? r + '/' + s : r;
}

// refOf — katalogdaki git referansı: `ref` dal adıdır, `sha` ise tam
// commit'tir. sha varsa o KESİN KESİM kurulur. `sha` alanını okumamak,
// kurulumu tekrarlanamaz kılar: dal o günün ucundadır, yarın başka bir
// içerik gelir ve kullanıcı "şunu kurdum" dediğinde aynı şey kurulmamış olur.
function refOf(src) {
  const sha = String(src.sha == null ? '' : src.sha).trim();
  if (sha && /^[0-9a-f]{7,40}$/i.test(sha)) return { branch: '', sha };
  return { branch: String(src.ref == null ? '' : src.ref).trim(), sha: '' };
}

// normEntrySource — katalog base'ine göre girdi kaynağını materyal tanımına çevirir.
async function normEntrySource(entry, catBase, source, pluginRoot) {
  const what = `girdi ${entry.name}`;
  let src = entry.source;
  if (src == null && entry.github) src = { source: 'github', repo: entry.github };
  if (typeof src === 'object' && src) {
    switch (String(src.source || '')) {
      case 'github': {
        const r = refOf(src);
        return { kind: 'github', repo: String(src.repo || ''), dir: String(src.path || ''), branch: r.branch || String(src.ref || ''), sha: r.sha };
      }
      case 'git':
      // `git-subdir`: alt dizin pazar biçimi. Alanları `git` ile BİREBİR aynı
      // (url + path + ref + sha); yalnız tip adı farklı. Ayrı case yazmak yerine
      // aynı kola düşürülür — resmî pazarın 98 kaydı bu biçimde.
      case 'git-subdir': {
        const r = refOf(src);
        return { kind: 'git', url: String(src.url || ''), dir: String(src.path || ''), branch: r.branch, sha: r.sha };
      }
      case 'url': {
        const raw = String(src.url || '');
        const bare = raw.split('?')[0];
        // Depo adresi (…/x.git) → git klonu. Tek dosya (.js) kuralı aynen korunur.
        // Resmî pazarda 164 kayıt `.git` ile bitiyor; bunların hiçbiri tek dosya
        // değil, hepsi depo kökü — hepsi daha önce hata veriyordu.
        if (/\.git$/i.test(bare)) {
          const r = refOf(src);
          return { kind: 'git', url: raw.replace(/\.git$/i, ''), dir: String(src.path || ''), branch: r.branch, sha: r.sha };
        }
        if (!/\.js$/i.test(bare)) {
          throw new Error(`${what}: url kaynağı yalnız tek .js dosyası ya da depo (.git) kurabilir`);
        }
        return { kind: 'url_file', url: raw };
      }
      case 'directory': return fsMaterial(requireLocalBase(catBase), joinRoot(pluginRoot, src.path), what);
      case 'file': return fsMaterial(requireLocalBase(catBase), joinRoot(pluginRoot, src.path), what);
      // npm kaynağı: paket + sürüm/aralık. Metadata KURULUM anında tazelenir
      // (`fresh`), yani katalogdaki sürüm ile kurulan sürüm ayrışabilir —
      // güncelleme rozeti de bu tazelemeden beslenir.
      case 'npm': {
        const rawSpec = String(src.package || src.name || '').trim();
        const baseSpec = npmRegistry.parseNpmSource(/^npm:/i.test(rawSpec) ? rawSpec : 'npm:' + rawSpec);
        if (!baseSpec) throw new Error(`${what}: geçersiz npm paketi (${clip(rawSpec, 80) || 'boş'})`);
        let range = baseSpec.range;
        const asked = String(src.version != null && src.version !== '' ? src.version : (src.range || '')).trim();
        if (asked) range = asked;
        const spec = npmRegistry.parseNpmSource('npm:' + baseSpec.package + '@' + range);
        if (!spec) throw new Error(`${what}: geçersiz npm sürümü/aralığı (${clip(range, 80)})`);
        return { kind: 'npm', package: spec.package, range: spec.range, version: spec.range === 'latest' ? '' : spec.range };
      }
      default: throw new Error(`${what}: bilinmeyen kaynak türü`);
    }
  }
  const s = String(src || '').trim();
  if (!s) throw new Error(`${what}: kaynak yazılmamış`);
  if (/^npm:/i.test(s)) {
    const spec = npmRegistry.parseNpmSource(s);
    if (!spec) throw new Error(`${what}: geçersiz npm kaynağı (${clip(s, 80)})`);
    return { kind: 'npm', package: spec.package, range: spec.range, version: spec.range === 'latest' ? '' : spec.range };
  }
  const rel = joinRoot(pluginRoot, s);
  if (catBase.fs) return fsMaterial(catBase.fs, rel, what);
  if (catBase.github) {
    // GitHub kataloğunda göreli kaynak → aynı deponun alt klasörü (git klonu gerekir).
    return { kind: 'github', repo: catBase.github.repo, dir: rel, branch: catBase.github.branch || '' };
  }
  if (catBase.url) {
    const abs = new URL(rel, catBase.url).href;
    if (/\.js$/i.test(abs.split('?')[0])) return { kind: 'url_file', url: abs };
    throw new Error(`${what}: bağlantı kataloğunda klasör kaynağı kurulamaz — GitHub depo kaynağı ekleyin`);
  }
  throw new Error(`${what}: göreli kaynak çözülemedi (katalog türü: ${source.kind})`);
}

// ── materyal → gerçek içerik ───────────────────────────────────────────────

// ghatDir — GitHub ağacı from API: yalnız dosyalar, tavanlı. target: temp klasör.
async function githubTreeMaterial(repo, dir, branch, target) {
  const ref = branch || 'main';
  let tree;
  try {
    tree = JSON.parse(await httpText(
      `https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
      'GitHub ağacı', CATALOG_MAX));
  } catch (e) {
    throw new Error(`GitHub ağacı okunamadı (${repo}#${ref}): ${String((e && e.message) || e)}`);
  }
  const entries = (tree.tree || []).filter(
    (t) => t.type === 'blob' && (!dir || t.path === dir || String(t.path).startsWith(dir + '/')));
  if (!entries.length) throw new Error(`GitHub deposunda içerik yok: ${repo}/${dir || ''}`);
  if (entries.length > DIR_FILE_COUNT_MAX) throw new Error(`paket çok büyük (> ${DIR_FILE_COUNT_MAX} dosya)`);
  let total = 0;
  const prefix = dir ? dir + '/' : '';
  for (const t of entries) {
    if (total + t.size > DIR_TOTAL_MAX) throw new Error('paket toplam boyutu tavanı aşıyor (8 MB)');
    const rel = prefix ? String(t.path).slice(prefix.length) : String(t.path);
    if (!rel || rel.includes('..')) continue;
    const buf = await httpBuffer(
      `https://raw.githubusercontent.com/${repo}/${branch || 'HEAD'}/${t.path}`,
      `dosya ${t.path}`, BLOB_MAX);
    total += buf.length;
    const dst = path.join(target, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, buf);
  }
  return target;
}

// materialize — materyal tanımını gerçek içerik'e indirir/kopyalar:
//   { type: 'js', bytes } | { type: 'dir', dir, tmp: '<temp kökü veya null>' }.
// `tmp` null değilse çağıran kullandıktan sonra silmek ZORUNDA değildir; silmezse
// işletim sistemi tmpdir temizliğine bırakır (bu modülü Electron'suz test eden
// denetimler kendi temizliğini yapar).
async function materialize(desc, emit) {
  const report = typeof emit === 'function' ? emit : null;
  if (desc.kind === 'npm') {
    const tmp = tempCloneRoot('npm');
    const pkg = String(desc.package || '');
    const range = String(desc.range || desc.version || 'latest');
    try {
      if (report) report({ phase: 'metadata', pkg, pct: 20 });
      // fresh: katalog okumasındaki metadata önbelleği kuruluma taşınmaz —
      // kullanıcı "kur" dediğinde registry'nin O ANKİ sürümü seçilir.
      const metaR = await npmMeta(pkg, { fresh: true });
      if (!metaR.ok) throw new Error(`npm metadata alınamadı (${pkg}): ${metaR.error}`);
      if (report) report({ phase: 'resolve', pkg, pct: 32 });
      const picked = npmRegistry.pickVersion(metaR.meta, { range, engines: hostEngines() });
      if (!picked.ok) throw new Error(`${pkg}: ${picked.error}`);
      if (report) report({ phase: 'download', pkg, version: picked.version, pct: 45 });
      const tar = await npmRegistry.downloadTarball(metaR.meta, picked.version);
      if (!tar.ok) throw new Error(`${pkg}@${picked.version}: ${tar.error}`);
      if (report) report({ phase: 'verify', pkg, version: picked.version, pct: 65 });
      if (report) report({ phase: 'extract', pkg, version: picked.version, pct: 75 });
      const ex = npmRegistry.extractTarball(tar.bytes, { dest: path.join(tmp, 'pkg') });
      if (!ex.ok) throw new Error(`${pkg}@${picked.version}: açma başarısız: ${ex.error}`);
      if (report) report({ phase: 'unpack', pkg, version: picked.version, pct: 85 });
      // npm tarball'ları tek 'package/' kökü taşır; yoksa arşiv kökü kullanılır.
      const nested = path.join(tmp, 'pkg', 'package');
      let dir = path.join(tmp, 'pkg');
      try { if (fs.statSync(nested).isDirectory()) dir = nested; } catch { /* düz arşiv */ }
      return {
        type: 'dir',
        dir,
        tmp,
        npm: { package: pkg, version: picked.version, integrity: tar.integrity, size: tar.size },
      };
    } catch (e) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* tmpdir'e bırakılır */ }
      throw e;
    }
  }
  if (desc.kind === 'fs_file') {
    const buf = fs.readFileSync(desc.file);
    if (!/\.js$/i.test(desc.file)) throw new Error(`tek dosya kaynağı .js olmalı (${desc.file})`);
    return { type: 'js', bytes: buf };
  }
  if (desc.kind === 'url_file') return { type: 'js', bytes: await httpBuffer(desc.url, 'eklenti dosyası') };
  if (desc.kind === 'fs_dir') return { type: 'dir', dir: desc.dir, tmp: null };
  if (desc.kind === 'github') {
    const tmp = tempCloneRoot('ghdir');
    // sha verildiyse dal adı değil o commit kullanılır: GitHub ağaç uçları
    // commit kimliğini de kabul eder (git/trees/<sha>).
    await githubTreeMaterial(desc.repo, desc.dir, desc.sha || desc.branch, tmp);
    const dir = desc.dir ? path.join(tmp, desc.dir) : tmp;
    return { type: 'dir', dir, tmp };
  }
  if (desc.kind === 'git') {
    const tmp = tempCloneRoot('gitdir');
    gitClone(desc.url, desc.branch || '', tmp, 'paket', desc.sha || '');
    const dir = desc.dir ? path.join(tmp, desc.dir) : tmp;
    return { type: 'dir', dir, tmp };
  }
  throw new Error(`bilinmeyen materyal: ${desc.kind}`);
}

// ── kurulabilir içerik sınıflandırma ───────────────────────────────────────

function manifestIn(dir) {
  for (const rel of ['plugin.json', path.join('.remona-plugin', 'plugin.json')]) {
    const f = path.join(dir, rel);
    if (fs.existsSync(f)) {
      try { return { path: f, json: JSON.parse(fs.readFileSync(f, 'utf8')) }; } catch { return null; }
    }
  }
  return null;
}

function skillFileIn(dir) {
  for (const n of SKILL_FILES) {
    const f = path.join(dir, n);
    if (fs.existsSync(f)) return f;
  }
  return '';
}

// packageManifestIn — npm paketlerinin manifesti `package.json`dır. Bu yalnız
// npm kanalında kullanılır: git/fs kaynaklarında plugin.json dışına çıkmak
// mevcut davranışı değiştirirdi.
function packageManifestIn(dir) {
  const f = path.join(dir, 'package.json');
  if (!fs.existsSync(f)) return null;
  try {
    const json = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
    return { path: f, json };
  } catch { return null; }
}

// insideDir — p, base'İN içinde mi (base'in kendisi de kabul). Pazarlık konusu
// değil: uzak/paket manifesti `skills: "../.."` yazarak paket dışındaki bir
// dizini beceri köküne kopyalatamaz (tedarik zinciri kaçışı).
function insideDir(base, p) {
  const rel = path.relative(path.resolve(base), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// skillsFromBundle — paket manifestinin skills kaydını beceri köküne kopyalar.
// Yazar: dizgi | yollar dizisi | inline obje (yalnız kopyalanabilir diziler).
// Mevcut becerileri güncelleme sırasında üzerine yazar.
// `created` verilirse yazılan her beceri yolu buraya eklenir: kurulum sonradan
// düşerse kısmi temizlik bu listeden yürür.
function skillsFromBundle(manifest, bundleDir, wsSkillsRoot, warnings, created) {
  const names = [];
  let listed = manifest && (manifest.skills != null ? manifest.skills : manifest['skills-dir'] != null ? manifest['skills-dir'] : null);
  if (!listed) return names;
  const dirs = [];
  for (const item of [].concat(listed)) {
    if (typeof item === 'string') dirs.push(path.resolve(bundleDir, item));
    else if (item && typeof item.path === 'string') dirs.push(path.resolve(bundleDir, item.path));
    else if (item && typeof item === 'object') warnings.push('inline beceri tanımı yoksayıldı (klasör biçimi kullanın)');
  }
  for (const d of dirs) {
    if (!insideDir(bundleDir, d)) {
      warnings.push('beceri yolu paket dizini dışına işaret ediyor — atlandı');
      continue;
    }
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || !skillFileIn(path.join(d, e.name))) continue;
      const dest = path.join(wsSkillsRoot, e.name);
      try {
        fs.mkdirSync(wsSkillsRoot, { recursive: true });
        fs.rmSync(dest, { recursive: true, force: true });
        fs.cpSync(path.join(d, e.name), dest, { recursive: true });
        names.push(e.name);
        if (Array.isArray(created)) created.push(dest);
      } catch (err) {
        warnings.push(`beceri kopyalanamadı (${e.name}): ${String((err && err.message) || err)}`);
      }
    }
  }
  return names;
}

function countDirFiles(base, rel) {
  if (!rel) return 0;
  try {
    return fs.readdirSync(path.join(base, rel), { withFileTypes: true }).filter((e) => e.isFile()).length;
  } catch { return 0; }
}

function mcpCountIn(bundleDir, manifest) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(bundleDir, '.mcp.json'), 'utf8'));
    return Object.keys((raw && raw.mcpServers) || {}).length;
  } catch { /* .mcp.json yok */ }
  return manifest && manifest.mcpServers && typeof manifest.mcpServers === 'object' && !Array.isArray(manifest.mcpServers)
    ? Object.keys(manifest.mcpServers).length : 0;
}

// ── kurulum / kaldırma / aç-kapat ──────────────────────────────────────────

// installPlugin — dışa açık giriş: SERİ kurulum kuyruğuna alır. Kuyruk
// görünürlüğü (paket, aşama, yüzde, log satırı) `sourcesChange`/`browse`
// yanıtındaki `queue` alanından renderer'a ulaşır; main.js IPC sözleşmesi
// DEĞİŞMEZ (yeni kanal eklenmedi).
function installPlugin(ws, sourceId, entryName, opts = {}) {
  return enqueueInstall(() => installPluginNow(ws, sourceId, entryName, opts));
}

async function installPluginNow(ws, sourceId, entryName, opts = {}) {
  const emit = progressEmitter(opts);
  const created = [];         // geri alma: bu kurulumun oluşturduğu yollar
  const createdSkills = [];   // geri alma: beceri köküne kopyalananlar
  let pkgName = String(entryName || '');
  let pkgVersion = '';
  emit({ phase: 'start', pkg: pkgName, pct: 2 });

  try {
    const st = readState(ws);
    const source = st.sources.find((s) => s.id === sourceId) || st.sources.find((s) => s.ref === sourceId);
    if (!source) throw new Error(`pazar kaynağı bulunamadı: ${sourceId}`);
    logInstall(ws, 'info', { phase: 'start', pkg: pkgName, msg: `kuruluyor: ${entryName}` });

    const { catalog, base } = await fetchCatalog(source);
    emit({ phase: 'catalog', pkg: pkgName, pct: 10 });
    const entry = catalog.plugins.find((p) => p.name === entryName)
      || catalog.plugins.find((p) => String(p.name).toLowerCase() === String(entryName).toLowerCase());
    if (!entry) throw new Error(`girdi bulunamadı: ${entryName}`);
    pkgName = String(entry.name);
    pkgVersion = String(entry.version || '');
    const key = sanitizeKey(entry.name);
    const material = await materialize(await normEntrySource(entry, base, source, catalog.pluginRoot), emit);

    const warnings = [];
    let rec;
    try {
      if (material.type === 'js') {
        if (material.bytes.length > SINGLE_FILE_MAX) throw new Error(`eklenti çok büyük (> ${SINGLE_FILE_MAX / 1024} KB)`);
        if (material.bytes.indexOf('module.exports') < 0) warnings.push('dosyada module.exports görünmüyor — yüklenemeyebilir');
        const dir = pluginsDir(ws);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, key + '.js');
        created.push(file);
        fs.writeFileSync(file, material.bytes);
        rec = { key, kind: 'js', dir: 'plugins/' + key + '.js', skills: [], extra: {} };
      } else {
        const bundleDir = material.dir;
        const sf = skillFileIn(bundleDir);
        // npm kanalında `package.json` da manifesttir; git/fs kanalında plugin.json aranır.
        const man = manifestIn(bundleDir) || (material.npm ? packageManifestIn(bundleDir) : null);
        if (man) {
          const dest = path.join(pluginsDir(ws), key);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.rmSync(dest, { recursive: true, force: true });
          fs.cpSync(bundleDir, dest, { recursive: true });
          created.push(dest);
          const m = man.json || {};
          const skillSpec = m;
          const skills = skillsFromBundle(skillSpec, dest, skillsDir(ws), warnings, createdSkills);
          const extras = {
            skillsCount: skills.length,
            version: m.version ? String(m.version) : (material.npm ? material.npm.version : ''),
            manifestPath: 'plugins/' + key + '/' + path.relative(bundleDir, man.path).split(path.sep).join('/'),
            channel: material.npm ? 'npm' : String(source.kind || ''),
            package: material.npm ? material.npm.package : '',
            integrity: material.npm ? material.npm.integrity : '',
          };
          if (!m.commands) extras.commands = countDirFiles(dest, 'commands');
          else if (typeof m.commands === 'string') extras.commands = countDirFiles(dest, m.commands);
          else if (Array.isArray(m.commands)) extras.commands = m.commands.length;
          extras.agents = Array.isArray(m.agents) ? m.agents.length : (typeof m.agents === 'string' ? countDirFiles(dest, m.agents) : 0);
          extras.hooks = !!(m.hooks && fs.existsSync(path.join(dest, String(m.hooks)))) || fs.existsSync(path.join(dest, 'hooks', 'hooks.json'));
          extras.mcp = mcpCountIn(dest, m);
          // Paket `interface` bloğu pazar kartına taşınır (görsel kimlik);
          // desteklenmeyen kancalar kartta görünür, sessizce yutulmaz.
          extras.interface = normalizeInterface(m, bundleDir);
          if (extras.interface.unsupportedHooks.length) {
            warnings.push('desteklenmeyen kanca: ' + extras.interface.unsupportedHooks.join(', '));
          }
          rec = { key, kind: 'bundle', dir: 'plugins/' + key, skills, extra: extras };
        } else if (sf) {
          const dest = path.join(skillsDir(ws), key);
          try {
            fs.mkdirSync(skillsDir(ws), { recursive: true });
            fs.rmSync(dest, { recursive: true, force: true });
            fs.cpSync(bundleDir, dest, { recursive: true });
            created.push(dest);
          } catch (err) {
            throw new Error(`beceri klasörüne yazılamadı: ${String((err && err.message) || err)}`);
          }
          rec = { key, kind: 'skill', dir: 'skills/' + key, skills: [key], extra: {} };
        } else {
          const jsRows = [];
          try { jsRows.push(...fs.readdirSync(bundleDir, { withFileTypes: true })); } catch { /* boş */ }
          const single = jsRows.filter((e) => e.isFile() && e.name.endsWith('.js'));
          if (single.length === 1) {
            const bytes = fs.readFileSync(path.join(bundleDir, single[0].name));
            if (bytes.length > SINGLE_FILE_MAX) throw new Error(`eklenti çok büyük (> ${SINGLE_FILE_MAX / 1024} KB)`);
            fs.mkdirSync(pluginsDir(ws), { recursive: true });
            const file = path.join(pluginsDir(ws), key + '.js');
            created.push(file);
            fs.writeFileSync(file, bytes);
            rec = { key, kind: 'js', dir: 'plugins/' + key + '.js', skills: [], extra: {} };
          } else {
            throw new Error('kurulabilir içerik yok: plugin.json / package.json / SKILL.md / tek .js bulunamadı');
          }
        }
      }
    } finally {
      if (material.tmp) { try { fs.rmSync(material.tmp, { recursive: true, force: true }); } catch { /* tmpdir'e bırakılır */ } }
    }

    const resolvedVersion = rec.extra && rec.extra.version
      ? String(rec.extra.version)
      : (material.npm ? material.npm.version : (entry.version || ''));
    emit({ phase: 'install', pkg: pkgName, version: resolvedVersion, pct: 92 });
    st.installed[key] = {
      version: resolvedVersion,
      kind: rec.kind,
      dir: rec.dir,
      skills: rec.skills,
      market: catalog.name || source.name,
      sourceId: source.id,
      channel: String(source.kind || ''),
      package: material.npm ? material.npm.package : '',
      integrity: material.npm ? material.npm.integrity : '',
      latest: pkgVersion,
      at: new Date().toISOString(),
      components: rec.extra,
    };
    writeState(ws, st);
    emit({ phase: 'done', pkg: pkgName, version: resolvedVersion, pct: 100 });
    logInstall(ws, 'ok', {
      phase: 'done', pkg: pkgName, version: resolvedVersion,
      msg: `kuruldu: ${key} (${rec.kind})${pkgVersion ? '' : ''}`,
    });
    return {
      ok: true, key, kind: rec.kind, skills: rec.skills, components: rec.extra,
      warnings, market: catalog.name || source.name, version: resolvedVersion,
      channel: String(source.kind || ''),
    };
  } catch (e) {
    // Geri alma: başarısız kurulumun bıraktığı kısmi dosya/dizin kalmaz.
    for (const p of created.concat(createdSkills)) {
      if (!p) continue;
      if (!safeInside(ws, p)) continue;
      try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* yoksay */ }
    }
    const error = clipMsg((e && e.message) || e, 400);
    emit({ phase: 'error', pkg: pkgName, version: pkgVersion, pct: 100 });
    logInstall(ws, 'error', { phase: 'error', pkg: pkgName, version: pkgVersion, msg: `kurulamadı: ${error}` });
    throw e;
  }
}

function safeInside(ws, p) {
  const root = path.resolve(String(ws || ''));
  const full = path.resolve(p);
  return full === root || full.startsWith(root + path.sep);
}

function uninstallPlugin(ws, keyRaw) {
  const st = readState(ws);
  const key = sanitizeKey(keyRaw);
  const rec = st.installed[key];
  if (!rec) throw new Error(`kurulu eklenti yok: ${key}`);
  const removed = [];
  if (rec.dir) {
    const p = path.join(String(ws), appdir.APP_DIR, String(rec.dir));
    if (!safeInside(ws, p)) throw new Error('defter kaydı çalışma alanı dışına işaret ediyor — atlandı');
    try { fs.rmSync(p, { recursive: true, force: true }); removed.push(p); } catch (e) {
      throw new Error(`silinemedi (${p}): ${String((e && e.message) || e)}`);
    }
  }
  for (const s of Array.isArray(rec.skills) ? rec.skills : []) {
    const p = path.join(skillsDir(ws), String(s));
    if (!safeInside(ws, p)) continue;
    try { fs.rmSync(p, { recursive: true, force: true }); removed.push(p); } catch { /* yoksay */ }
  }
  delete st.installed[key];
  st.disabled = st.disabled.filter((d) => d !== key);
  writeState(ws, st);
  return { ok: true, key, removed };
}

function setEnabled(ws, keyRaw, enabled) {
  const st = readState(ws);
  const key = sanitizeKey(keyRaw);
  const on = enabled === true;
  const i = st.disabled.indexOf(key);
  if (on && i >= 0) st.disabled.splice(i, 1);
  if (!on && i < 0) st.disabled.push(key);
  writeState(ws, st);
  return { ok: true, key, enabled: on };
}

// ── kaynak/liste işlemleri ─────────────────────────────────────────────────

function sourcesChange(ws, { add, removeSid } = {}) {
  const st = readState(ws);
  let changed = false;
  if (add) {
    const parsed = parseSourceInput(add);
    if (!parsed) throw new Error(`kaynak satırı çözülemedi: ${add}`);
    const rec = normalizeSource(parsed);
    if (!rec) throw new Error(`kaynak satırı çözülemedi: ${add}`);
    if (!st.sources.some((s) => s.id === rec.id)) {
      st.sources.push({ id: rec.id, kind: rec.kind, ref: rec.ref, branch: rec.branch, name: rec.name });
      changed = true;
    }
  }
  if (removeSid) {
    const before = st.sources.length;
    st.sources = st.sources.filter((s) => s.id !== removeSid);
    changed = changed || st.sources.length !== before;
  }
  // Yazma yalnız GERÇEKTEN bir şey değiştiyse: renderer kurulum sırasında bu
  // ucu yoklama (polling) amacıyla çağırır; her yoklamada defteri ezmek gereksiz.
  if (changed) writeState(ws, st);
  return { ok: true, sources: st.sources, queue: installStatus() };
}

async function browse(ws, { log = () => {} } = {}) {
  const st = readState(ws);
  const sources = [];
  const entries = [];
  for (const src of st.sources) {
    const out = { id: src.id, kind: src.kind, ref: src.ref, name: src.name, ok: true, count: 0 };
    let base = null;
    try {
      const got = await fetchCatalog(src);
      base = got.base;
      const catalog = got.catalog;
      out.count = catalog.plugins.length;
      if (catalog.errors && catalog.errors.length) out.notes = catalog.errors.slice(0, 5);
      for (const p of catalog.plugins) {
        const key = sanitizeKey(p.name);
        const inst = st.installed[key];
        const installedVersion = inst ? String(inst.version || '') : '';
        const latestVersion = String(p.version || '');
        // Güncelleme rozeti verisi: kurulu sürüm ile kaynağın sunduğu sürüm.
        // (npm'de kaynak sürümü her taramada registry'den tazelenir.)
        const update = inst
          ? {
            available: !!(latestVersion && installedVersion && latestVersion !== installedVersion),
            from: installedVersion,
            to: latestVersion,
          }
          : null;
        entries.push({
          key,
          name: p.name,
          description: p.description,
          version: p.version,
          category: p.category,
          tags: p.tags,
          market: catalog.name || src.name,
          sourceId: src.id,
          channel: String(src.kind || ''),
          installed: inst ? { version: installedVersion, kind: inst.kind, channel: String(inst.channel || '') } : null,
          update,
          disabled: st.disabled.includes(key),
        });
      }
    } catch (e) {
      out.ok = false;
      out.error = clip(String((e && e.message) || e), 300);
      log(`pazar kaynağı hata (${src.name}): ${out.error}`);
    } finally {
      if (base && base.tmp) { try { fs.rmSync(base.tmp, { recursive: true, force: true }); } catch { /* yoksay */ } }
    }
    sources.push(out);
  }
  return { sources, entries, gitAvailable: gitAvailable(), disabled: st.disabled.slice(), queue: installStatus() };
}

// ── paket `interface` bloğu ────────────────────────────────────────────────
//
// Paket manifesti `interface` altında pazar kartı verisi taşır:
// displayName, shortDescription, longDescription, developerName, category,
// capabilities[], defaultPrompt[], brandColor, composerIcon, logo, logoDark,
// screenshots. Hepsi GÖRSEL/ÇÖZÜMSEL veridir — burada YALNIZ normalizasyon
// yapılır, hiçbir dış çağrı yoktur:
//   · brandColor yalnız `#rgb`/`#rrggbb`(aa) — geçersiz renk ATILIR,
//   · logo/composerIcon YEREL dosya olmalı (URL reddedilir: SSRF/dış çağrı yok),
//   · defaultPrompt en çok 3, her biri 120 karakter (bağlam şişmesin).
// Desteklenmeyen kancalar SESSİZCE yutulmaz: `unsupportedHooks` olarak döner.
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function capStr(v, max) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
}

// localAsset — yol paket dizini İÇİNDE ve gerçekten var mı. URL kabul edilmez.
function localAsset(bundleDir, rel) {
  const s = String(rel == null ? '' : rel).trim();
  if (!s) return '';
  if (/^[a-z]+:\/\//i.test(s) || s.startsWith('//') || s.startsWith('data:')) return '';
  const abs = path.resolve(bundleDir, s);
  const relCheck = path.relative(bundleDir, abs);
  if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return '';
  try { if (!fs.statSync(abs).isFile()) return ''; } catch { return ''; }
  return relCheck.split(path.sep).join('/');
}

function normalizeInterface(manifest, bundleDir) {
  const m = manifest && typeof manifest === 'object' ? manifest : {};
  const src = (m.interface && typeof m.interface === 'object') ? m.interface : m;
  const capabilities = Array.isArray(src.capabilities)
    ? src.capabilities.map((c) => capStr(c, 40)).filter(Boolean).slice(0, 10)
    : [];
  const defaultPrompt = Array.isArray(src.defaultPrompt)
    ? src.defaultPrompt.map((p) => capStr(p, 120)).filter(Boolean).slice(0, 3)
    : [];
  const screenshots = Array.isArray(src.screenshots)
    ? src.screenshots.map((s) => localAsset(bundleDir, s)).filter(Boolean).slice(0, 6)
    : [];
  const color = capStr(src.brandColor, 16);
  const hooks = m.hooks && typeof m.hooks === 'object' ? m.hooks : null;
  return {
    displayName: capStr(src.displayName, 80),
    shortDescription: capStr(src.shortDescription, 200),
    longDescription: capStr(src.longDescription, 2000),
    developerName: capStr(src.developerName, 80),
    category: capStr(src.category, 40).toLowerCase(),
    capabilities,
    defaultPrompt,
    brandColor: HEX_COLOR.test(color) ? color.toLowerCase() : '',
    composerIcon: localAsset(bundleDir, src.composerIcon),
    logo: localAsset(bundleDir, src.logo),
    logoDark: localAsset(bundleDir, src.logoDark),
    screenshots,
    // `hooks.mcp_tool` bloğu yerel araç olmadan çalıştırılmaz: kartta görünür.
    unsupportedHooks: hooks && hooks.mcp_tool ? ['mcp_tool'] : [],
  };
}

// ── paylaşım defteri (YALNIZ YEREL) ─────────────────────────────────────────
// Defter çalışma alanında durur ve hangi sürümün hangi hedefe aktarıldığını kaydeder.
const SHARE_FILE = path.join('.remona', 'plugin-share.json');
const SHARE_MAX = 200;

function shareLedgerPath(ws) {
  return path.join(String(ws || ''), SHARE_FILE);
}

function normalizeShare(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = capStr(item.id, 80);
    const plugin = capStr(item.plugin, 80);
    if (!id || !plugin) continue;
    out.push({
      id,
      plugin,
      version: capStr(item.version, 40),
      target: capStr(item.target, 120),
      savedAt: Number(item.savedAt) || 0,
    });
    if (out.length >= SHARE_MAX) break;
  }
  return out;
}

function readShare(ws) {
  try {
    const raw = JSON.parse(fs.readFileSync(shareLedgerPath(ws), 'utf8'));
    return normalizeShare(raw && raw.entries);
  } catch { return []; }
}

function writeShare(ws, entries) {
  const file = shareLedgerPath(ws);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = JSON.stringify({ version: 1, entries: normalizeShare(entries) }, null, 2);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, body, 'utf8');
  fs.renameSync(tmp, file);   // atomik: yarım dosya kalmaz
  return normalizeShare(entries);
}

function shareList(ws) {
  return readShare(ws);
}

function shareAdd(ws, entry) {
  const src = entry && typeof entry === 'object' ? entry : {};
  const plugin = capStr(src.plugin, 80);
  if (!plugin) return { ok: false, error: 'plugin adı gerekli' };
  const id = capStr(src.id, 80) || ('s' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
  const list = readShare(ws).filter((x) => x.id !== id);
  list.push({
    id,
    plugin,
    version: capStr(src.version, 40),
    target: capStr(src.target, 120),
    savedAt: Number(src.savedAt) || Date.now(),
  });
  return { ok: true, entries: writeShare(ws, list.slice(-SHARE_MAX)) };
}

function shareUpdateTargets(ws, id, target) {
  const key = capStr(id, 80);
  const list = readShare(ws);
  const hit = list.find((x) => x.id === key);
  if (!hit) return { ok: false, error: 'kayıt yok' };
  hit.target = capStr(target, 120);
  return { ok: true, entries: writeShare(ws, list) };
}

function shareDelete(ws, id) {
  const key = capStr(id, 80);
  const list = readShare(ws);
  const next = list.filter((x) => x.id !== key);
  if (next.length === list.length) return { ok: false, error: 'kayıt yok' };
  return { ok: true, entries: writeShare(ws, next) };
}

module.exports = {
  normalizeInterface,
  manifestIn,
  MARKET_JSON_CANDIDATES,
  shareLedgerPath,
  shareList,
  shareAdd,
  shareUpdateTargets,
  shareDelete,
  MARKET_FILE,
  readState,
  writeState,
  parseSourceInput,
  normalizeSource,
  parseCatalogText,
  fetchCatalog,
  normEntrySource,
  materialize,
  installPlugin,
  uninstallPlugin,
  setEnabled,
  sourcesChange,
  browse,
  gitAvailable,
  sanitizeKey,
  // npm kanalı (test/ayna enjeksiyonu + kuyruk görünürlüğü)
  setNpmRegistry,
  clearNpmCache,
  installStatus,
  INSTALL_LOG_FILE,
};
