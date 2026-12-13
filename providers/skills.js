// reMona — beceri (skill) kitaplığı (ANA SÜREÇ, saf katman).
//
// Beceri = modelin İSTEĞE BAĞLI yüklediği talimat paketi: klasörde bir SKILL.md
// (YAML benzeri ön yüz: name + description; gövde talimat metni).
//
// Kökler (öncelik sırası):
//   <çalışma alanı>/.remona/skills   proje becerileri (depoyla birlikte gezer)
//   $REMONA_SKILLS_DIR               operatör geçersiz kılması (yol listesi)
//   ~/.remona/skills                 bu ürünün kullanıcı becerileri
//   ~/.agents/skills                 genel beceri kökü
//
// Sistem promptuna YALNIZ ad + açıklama girer (katalog); gövde `skill` aracıyla
// gerçekten gerektiğinde okunur.
// Çalışma anı: üç koşum noktası da (sistem istemi, araç ucu, istatistik) her
// turda kütüphaneyi yeniden tarar; tarama 320+ dosyada ~30 ms ediyor. Bu yüzden
// SKILL.md çözümü (boyut+mtimeMs damgalı) bellekte önbelleklenir: ikinci ve
// sonraki taramalar yalnız stat yapar, dosyayı yeniden okumaz. Aynı boyut ve
// aynı damga değişmemişse içerik değişmemiştir; damga değişirse taze çözüm.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const appdir = require('./appdir');
const crypto = require('crypto');

// Absolut kök doğrulaması: yalnız `C:\` / `/` ile başlayan yollar kabul edilir;
// bağıl yollar ve NUL reddedilir. Normalize edilmiş değer mutlak kalır.
const ABSOLUTE_DIR_RE = /^(?:[A-Za-z]:[\\/]|\/)/;

function asAbsoluteDir(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text || text.includes('\0') || !ABSOLUTE_DIR_RE.test(text)) return '';
  return path.normalize(text);
}

// readJsonObject — yalnız JSON nesnesi döner; okunamayan/bozuk dosya null.
function readJsonObject(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

// skillPrefs — `~/.remona/skills-prefs.json` (`skills` bölümü):
// enabled, includeInstructions, metadataBudget, roots + yol→{enable} haritası.
// Test/kısıtlı kurulum: `REMONA_SKILLS_HOME` verilmişse dış yapılandırma
// OKUNMAZ (kullanıcı kökü kapalı ya da izole).
function skillPrefs() {
  const empty = { enabled: true, includeInstructions: true, metadataBudget: CATALOG_BUDGET, roots: [], enabledMap: {} };
  if (process.env.REMONA_SKILLS_HOME != null) return empty;
  const home = os.homedir();
  if (!home || !path.isAbsolute(home)) return empty;
  const rawCfg = readJsonObject(path.join(home, '.remona', 'skills-prefs.json'));
  const s = rawCfg && rawCfg.skills && typeof rawCfg.skills === 'object' && !Array.isArray(rawCfg.skills)
    ? rawCfg.skills
    : (rawCfg || {});
  const enabledMap = {};
  for (const [key, val] of Object.entries(s)) {
    if (!path.isAbsolute(key)) continue;
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    if (typeof val.enable === 'boolean') enabledMap[path.normalize(key).replaceAll('\\', '/')] = val.enable;
  }
  const budget = Number(s.metadataBudget);
  return {
    enabled: s.enabled !== false,
    includeInstructions: s.includeInstructions !== false,
    metadataBudget: Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : CATALOG_BUDGET,
    roots: Array.isArray(s.roots) ? s.roots.map((r) => String(r)).filter((r) => path.isAbsolute(r)) : [],
    enabledMap,
  };
}

// catalogBudget — katalog metadata bütçesi (varsayılan 20 000).
function catalogBudget() {
  const cfg = skillPrefs();
  return Number.isFinite(cfg.metadataBudget) && cfg.metadataBudget > 0 ? cfg.metadataBudget : CATALOG_BUDGET;
}

// ancestorDirs — mutlak bir dizinin hacim kökünden kendisine kadar tüm üst
// dizinleri. Parçalar, zaten doğrulanmış mutlak yolun kök dışında kalan
// segmentleridir; ayrıca bir yol çözümlemesi yapılmaz.
function ancestorDirs(abs) {
  const volumeRoot = path.parse(abs).root;
  const rest = abs.slice(volumeRoot.length);
  const parts = rest.split(path.sep).filter(Boolean);
  const dirs = [volumeRoot];
  let cur = volumeRoot;
  for (const part of parts) {
    cur = cur + path.sep + part;
    dirs.push(cur);
  }
  return dirs;
}

// findGitRoot — çalışma alanından yukarı yürür, ilk `.git` bulunan dizini döndürür.
function findGitRoot(start) {
  const abs = asAbsoluteDir(start);
  if (!abs) return null;
  const dirs = ancestorDirs(abs);
  for (let i = dirs.length - 1; i >= 0; i -= 1) {
    const marker = dirs[i] + path.sep + '.git';
    try { if (fs.existsSync(marker)) return dirs[i]; } catch { /* yoksay */ }
  }
  return null;
}

// workspaceAncestorRoots — en yakından git köküne kadar her dizin için
// `.remona/skills` ve `.agents/skills`. Git yoksa yalnız çalışma alanı.
function workspaceAncestorRoots(ws) {
  const root = asAbsoluteDir(ws);
  if (!root) return [];
  const git = findGitRoot(root);
  const dirs = git ? ancestorDirs(root) : [root];
  const stop = git ? dirs.indexOf(git) : 0;
  const nearFirst = dirs.slice(0, stop + 1).reverse();
  const out = [];
  for (const dir of nearFirst) {
    out.push({ dir: dir + path.sep + '.remona' + path.sep + 'skills', source: 'workspace' });
    out.push({ dir: dir + path.sep + '.agents' + path.sep + 'skills', source: 'workspace' });
  }
  return out;
}

// Katalog bölümünün sistem promptundaki karakter tavanı. Bütçe aşılırsa
// satırları kırpmak yerine AÇIKLAMASIZ ad listesine düşülür.
const CATALOG_BUDGET = 20000;
const CATALOG_DESC_MAX = 250;
const CATALOG_DESC_SHARE = 0.62;
const CATALOG_TAIL_WIDTH = 96;
const SEARCH_LIMIT = 12;
const SKILL_FILE_MAX_BYTES = 512 * 1024;
const SKILL_BODY_BUDGET = 120000;
const SKILL_DESC_MAX = 1024;
const SKILL_WALK_MAX_DEPTH = 8;
const SKILL_WALK_SKIP = new Set([
  'node_modules', 'dist', 'build', 'out', 'target', 'vendor',
  'coverage', '.cache', '.next', '.turbo', '.venv', '__pycache__',
]);
const SKILL_FILES = ['SKILL.md'];
const SKILL_META_FILE = '_meta.json';

// parseCache — SKILL.md → çözümlü kayıt önbelleği. Dizin: mutlak dosya yolu;
// değer: {size, mtimeMs, parsed}. Damga tutmazsa çözüm tazelenir.
const parseCache = new Map();
function cachedParse(file, fallbackName) {
  const st = fs.statSync(file);
  const hit = parseCache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.parsed;
  const parsed = parseSkillFile(fs.readFileSync(file, 'utf8'), fallbackName);
  if (parseCache.size > 4096) parseCache.clear();
  parseCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, parsed });
  return parsed;
}

// splitFrontmatter — ilk "---" satırıyla başlayan bloğu ayırır. Kapatan "---"
// yoksa dosyanın tamamı gövdedir (bozuk paket koşuyu bozmaz, yok sayılır).
function splitFrontmatter(text) {
  const src = String(text == null ? '' : text);
  if (!src.startsWith('---')) return { head: '', body: src };
  const m = /\n---\s*(\r?\n|$)/.exec(src);
  if (!m) return { head: '', body: src };
  return { head: src.slice(0, m.index + m[0].length), body: src.slice(m.index + m[0].length) };
}

// BLOCK_HEAD — YAML blok skaler işareti: `>`, `>-`, `>+`, `|2`, `|2-` …
// (YAML hem chomping hem girinti belirtecinin önce/sonra gelmesine izin verir.)
const BLOCK_HEAD = /^[>|]([0-9]*[+-]?|[+-]?[0-9]*)$/;

// parseFrontmatter — YAML'ın DÜZ ALT KÜMESİ: `anahtar: değer`, tırnaklı değer
// ve katlanmış (>) / literal (|) blok skaler.
function parseFrontmatter(head) {
  const out = {};
  const text = String(head || '');
  if (!text.startsWith('---')) return out;
  const lines = text.split('\n').slice(1);
  const unquote = (v) => (
    v.length > 1 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) ? v.slice(1, -1) : v
  );
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_-][\w.-]*)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();

    if (BLOCK_HEAD.test(val)) {
      const folded = val[0] === '>';
      const body = [];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const nxt = lines[j];
        if (!nxt.trim()) { body.push(''); continue; }
        if (!/^[ \t]/.test(nxt)) break; // girintisiz satır → blok bitti
        body.push(nxt.replace(/^[ \t]+/, ''));
      }
      while (body.length && !body[body.length - 1]) body.pop();
      i = j - 1;
      out[key] = folded ? body.join(' ').replace(/\s+/g, ' ').trim() : body.join('\n').trim();
      continue;
    }

    // Düz (tırnaksız) skalerin girintili devam satırları da aynı değere eklenir.
    let text2 = val;
    if (text2 && !/^["'].*["']$/.test(text2)) {
      let j = i + 1;
      for (; j < lines.length; j++) {
        const nxt = lines[j];
        if (!nxt.trim() || !/^[ \t]/.test(nxt)) break;
        text2 += ' ' + nxt.trim();
      }
      i = j - 1;
    }
    out[key] = unquote(text2);
  }
  return out;
}

// oneLine — çok satırlı bir açıklamayı katalog/araç satırına uygun tek satıra
// indirger (literal blok skalerden gelen \n burada düzleşir).
function oneLine(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

// ARG_MAX — bir çağrıda kabul edilen en uzun argüman metni. Argüman modelin
// kendi çağrısından gelir ve doğrudan talimat gövdesine yazılır; sınırsız
// kabul, tek bir çağrıyla isteme sınırsız metin gömmektir.
const ARG_MAX = 4000;
const ARG_POS_MAX = 9; // $1..$9 — upstream de yalnız bu kadar konum belirteci tanır

// tokenizeArgs — kabuk benzeri, alıntılı bölütleme. `"iki kelime"` tek
// belirteçtir; tırnak metnin içinde kalır (içeriği olduğu gibi girer).
function tokenizeArgs(raw) {
  const out = [];
  const s = String(raw == null ? '' : raw);
  let cur = '';
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === quote) { quote = ''; continue; }
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (/\s/.test(c)) { if (cur) { out.push(cur); cur = ''; } continue; }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

// substituteArgs — gövdedeki konum belirteçlerini çağrı bağlamıyla değiştirir:
//   $ARGUMENTS → tüm argümanlar TEK dize olarak
//   $1 … $9   → sıralı belirteçler; verilmemiş olan boş dizeye açılır
//
// KAPSAM BİLİNÇLİ DAR: upstream'in `` !`kabuk komutu` `` (çalıştırma), `@dosya`
// (gömme) ve `$IF(...)` (koşul) yapıları YOK. Bunlar çalıştırma/gömme yüzeyi
// açar; sözleşme metnine güvenilir kod eklemek ayrı ve daha pahalı bir iş.
//
// Argüman YOKSA metin BİREBİR aynen döner — mevcut davranış değişmez.
function substituteArgs(text, args) {
  const src = String(text == null ? '' : text);
  const raw = Array.isArray(args) ? args.filter((x) => x != null).join(' ') : String(args == null ? '' : args);
  if (!raw.trim()) return src;
  const clipped = raw.length > ARG_MAX ? raw.slice(0, ARG_MAX) : raw;
  const tokens = tokenizeArgs(clipped);
  let out = src.replace(/\$ARGUMENTS\b/g, clipped);
  // `$10` → `$1` + `0` diye BÖLÜNMEMELİ; 9'dan büyük sayı olduğu yere bırakılır.
  out = out.replace(/\$(\d+)\b/g, (whole, digits) => {
    const n = Number(digits);
    if (!Number.isFinite(n) || n < 1 || n > ARG_POS_MAX) return whole;
    return tokens[n - 1] == null ? '' : tokens[n - 1];
  });
  return out;
}

// parseSkillFile — SKILL.md metnini {name, description, argHint, body} kaydına çevirir.
// Ad ön yüzden, yoksa verilen klasör adından gelir; gövde kırpılır.
function parseSkillFile(text, fallbackName = '') {
  const { head, body } = splitFrontmatter(text);
  const fm = parseFrontmatter(head);
  const name = String(fm.name || fallbackName || '').trim();
  const description = String(fm.description || '').trim();
  // `argument-hint: [pr-number] [priority]` — modele ne geçirileceğini söyler.
  const argHint = oneLine(fm['argument-hint'] || fm.argumenthint || '');
  // Frontmatter `when-to-use`/`whenToUse` katalog satırında açıklamanın arkasına eklenir.
  const whenToUse = oneLine(fm['when-to-use'] || fm.whentouse || fm.when_to_use || '');
  const frontmatterKeys = Object.keys(fm);
  const fullBody = String(body || '').trim();
  const clipped = fullBody.length > SKILL_BODY_BUDGET;
  // B6 — GÜVENLİK: paketin KİMLİĞİ içeriğidir. Kullanıcı bir paketi bir kez
  // onaylar; paket sonradan değişirse özet değişir ve "onayladığım şey bu
  // değildi" durumu görünür olur. Ham metnin özeti alınır (gövde kırpılsa da
  // kimlik tam dosyayı temsil eder).
  const hash = crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 32);
  // disable-model-invocation: paket YALNIZ kullanıcı çağırınca çalışır.
  // Katalogda ve aramada GÖRÜNMEZ — model onu kendi kendine yükleyemez.
  const truthy = (v) => {
    const s = oneLine(v).toLowerCase();
    return s === 'true' || s === 'yes' || s === '1' || s === 'on';
  };
  const disableModelInvocation = truthy(
    fm['disable-model-invocation'] || fm.disablemodelinvocation || fm.disable_model_invocation,
  );
  return {
    name,
    description,
    argHint,
    whenToUse,
    frontmatterKeys,
    body: clipped ? fullBody.slice(0, SKILL_BODY_BUDGET) : fullBody,
    truncated: clipped,
    hash,
    disableModelInvocation,
  };
}

// readSkillMetadata — `_meta.json` (SKILL.md ile aynı klasör): slug, version, ownerId, publishedAt.
function readSkillMetadata(file) {
  const meta = readJsonObject(path.join(path.dirname(file), SKILL_META_FILE));
  if (!meta) return undefined;
  const out = {};
  if (typeof meta.slug === 'string' && meta.slug.trim()) out.slug = meta.slug.trim();
  if (typeof meta.version === 'string' && meta.version.trim()) out.version = meta.version.trim();
  if (typeof meta.ownerId === 'string' && meta.ownerId.trim()) out.ownerId = meta.ownerId.trim();
  if (typeof meta.publishedAt === 'number' && Number.isFinite(meta.publishedAt)) out.publishedAt = meta.publishedAt;
  return Object.keys(out).length ? out : undefined;
}

// skillRoots — taranacak kökler ve kaynak etiketleri.
// ── ek beceri kökleri ───────────────────────────────────────────────────────
//
// Ayar dosyası: `<ws>/.remona/skills.json`
//   { "extraRoots": [ "C:/ekip/beceriler", { "path": "~/.remona/skills", "trust": "trusted" } ] }
//
// Kurallar:
//   · YALNIZ mutlak yollar kabul edilir; `~` ve `%USERPROFILE%` çözülür.
//   · `trust` yalnız 'trusted' olabilir; diğer her değer 'ask' (fail-closed).
//   · Aynı yol (Windows'ta harf duyarsız) iki kez yüklenmez.
const EXTRA_ROOTS_FILE = path.join('.remona', 'skills.json');

function normalizeExtraRoots(raw) {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray(raw.extraRoots) ? raw.extraRoots : []);
  const out = [];
  const seen = new Set();
  const home = os.homedir();
  for (const item of list) {
    const obj = typeof item === 'string' ? { path: item } : (item && typeof item === 'object' ? item : null);
    if (!obj) continue;
    let p = String(obj.path || '').trim();
    if (!p) continue;
    p = p.replace(/^~(?=[\\/]|$)/, home).replace(/%USERPROFILE%/ig, home);
    if (!path.isAbsolute(p)) continue;
    p = p.replace(/[\\/]+$/, '');
    if (!p) continue;
    const key = process.platform === 'win32' ? p.toLowerCase() : p;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ dir: p, trust: obj.trust === 'trusted' ? 'trusted' : 'ask' });
  }
  return out;
}

function extraRoots(workspace, home) {
  const ws = String(workspace || '').trim();
  if (!ws) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(ws, EXTRA_ROOTS_FILE), 'utf8'));
    void home;
    return normalizeExtraRoots(raw);
  } catch { return []; }
}

function skillRoots(workspace, opts = {}) {
  const out = [];
  const norm = (p) => String(p || '').trim().replace(/[\\/]+$/, '');
  const push = (dir, source) => {
    const s = norm(dir);
    if (!s || out.some((r) => r.dir === s)) return;
    out.push({ dir: s, source });
  };
  const cfg = opts.skillConfig && typeof opts.skillConfig === 'object' ? opts.skillConfig : skillPrefs();
  const ws = norm(workspace);
  const homeDir = opts.home != null ? String(opts.home) : os.homedir();
  if (ws) {
    appdir.adoptWorkspace(ws);
    // 1) reMona proje kökü (ürünün kendi sözleşmesi).
    push(appdir.appPath(ws, 'skills'), 'workspace');
    // 2) Çalışma alanı + git köküne kadar atalar (<dir>/.remona/skills, <dir>/.agents/skills).
    for (const r of workspaceAncestorRoots(ws)) push(r.dir, r.source);
  }
  // 2b) Ek kökler: kullanıcı/ekip klasörleri.
  if (opts.extraRoots !== false) {
    const list = Array.isArray(opts.extraRoots) ? normalizeExtraRoots(opts.extraRoots) : extraRoots(ws, homeDir);
    for (const r of list) push(r.dir, r.trust === 'trusted' ? 'extra-trusted' : 'extra');
  }
  // 3) Yapılandırmadaki ek kökler (`skills.roots`) ve $REMONA_SKILLS_DIR.
  for (const dir of (Array.isArray(cfg.roots) ? cfg.roots : [])) push(dir, 'custom');
  const extra = opts.skillsDir != null ? String(opts.skillsDir) : String(process.env.REMONA_SKILLS_DIR || '');
  for (const dir of extra.split(path.delimiter)) push(dir, 'custom');
  const home = homeDir;
  if (norm(home)) {
    appdir.adoptHome(norm(home));
    push(appdir.appPath(norm(home), 'skills'), 'user');
    push(path.join(norm(home), '.agents', 'skills'), 'agents');
  }
  return out;
}

// skillFileIn — beceri klasöründeki SKILL.md yolu (yoksa '').
function skillFileIn(dir) {
  for (const name of SKILL_FILES) {
    const p = path.join(dir, name);
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch { /* yok */ }
  }
  return '';
}

// skillDirEntryAllowed — ağır/üretilen dizinler atlanır; gizlilerden yalnız `.system`.
function skillDirEntryAllowed(name) {
  const n = String(name || '');
  if (!n || SKILL_WALK_SKIP.has(n)) return false;
  if (n.startsWith('.')) return n === '.system';
  return true;
}

// walkSkillDirs — kökün ALTINDAKİ her SKILL.md klasörünü bulur (reMona `Cl`):
// özyinelemeli, en fazla 8 seviye, symlink döngüleri realpath ile kırılır.
// SKILL.md içeren dizin de yürüyüşe devam eder (iç içe paketler desteklenir).
function walkSkillDirs(root) {
  const found = [];
  const seenReal = new Set();
  const stack = [{ dir: root, depth: 0 }];
  while (stack.length) {
    const item = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(item.dir, { withFileTypes: true }); } catch { continue; }
    let hasSkill = false;
    const children = [];
    for (const ent of entries) {
      const child = path.join(item.dir, ent.name);
      if (ent.isDirectory()) {
        if (skillDirEntryAllowed(ent.name)) children.push(child);
        continue;
      }
      // Dosya ya da symlink: SKILL.md sayılır.
      if (ent.name === SKILL_FILES[0]) hasSkill = true;
      if (!ent.isSymbolicLink() || !skillDirEntryAllowed(ent.name)) continue;
      // Dizin symlink'i de yürünür (reMona `stat` + realpath tekilleştirmesi).
      try { if (fs.statSync(child).isDirectory()) children.push(child); } catch { /* kırık symlink */ }
    }
    for (const dir of children) {
      // Symlink döngüsü: gerçek yolu daha önce gördüysek tekrar yürüme.
      let real = dir;
      try { if (fs.lstatSync(dir).isSymbolicLink()) real = fs.realpathSync(dir); } catch { continue; }
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (seenReal.has(key)) continue;
      seenReal.add(key);
      if (item.depth < SKILL_WALK_MAX_DEPTH) stack.push({ dir, depth: item.depth + 1 });
    }
    if (hasSkill) found.push(item.dir);
  }
  return found.sort((a, b) => a.localeCompare(b));
}

// enabledForSkill — yol→{enable} haritası. Anahtar SKILL.md'nin normalize edilmiş mutlak yoludur.
function enabledForSkill(file, enabledMap) {
  if (!enabledMap || typeof enabledMap !== 'object') return true;
  const key = path.normalize(file).replaceAll('\\', '/');
  return enabledMap[key] !== false;
}

// loadSkills — kökleri tarar, geçerli paketleri döndürür. Okunamayan kök ve
// bozuk dosya sessizce atlanır. Aynı ad (büyük/küçük harf duyarsız) bir kez alınır.
function loadSkills(workspace, opts = {}) {
  const cfg = opts.skillConfig && typeof opts.skillConfig === 'object' ? opts.skillConfig : skillPrefs();
  if (cfg.enabled === false) return [];
  const skills = [];
  const diagnostics = [];
  const seen = new Set();
  const seenReal = new Set();
  const home = opts.home != null ? String(opts.home) : os.homedir();
  const userSkillNames = new Set();
  const cleanHome = String(home || '').trim().replace(/[\\/]+$/, '');
  if (cleanHome) {
    const userRoot = appdir.appPath(cleanHome, 'skills');
    for (const dir of walkSkillDirs(userRoot)) {
      const file = skillFileIn(dir);
      if (!file) continue;
      try {
        const parsed = cachedParse(file, path.basename(dir));
        userSkillNames.add(String(parsed.name || path.basename(dir)).toLowerCase());
      } catch { /* yoksay */ }
    }
  }
  for (const root of skillRoots(workspace, { ...opts, skillConfig: cfg })) {
    for (const dir of walkSkillDirs(root.dir)) {
      const file = skillFileIn(dir);
      if (!file) continue;
      let parsed;
      try {
        if (fs.statSync(file).size > SKILL_FILE_MAX_BYTES) continue;
        let real = file;
        try { real = fs.realpathSync(file); } catch { /* yoksay */ }
        const realKey = process.platform === 'win32' ? real.toLowerCase() : real;
        if (seenReal.has(realKey)) continue;
        seenReal.add(realKey);
        parsed = cachedParse(file, path.basename(dir));
      } catch { continue; }
      const name = String(parsed.name || path.basename(dir) || '').trim();
      if (!name) {
        diagnostics.push({ code: 'skill_missing_name', severity: 'error', message: `Skill name is missing: ${file}`, path: file });
        continue;
      }
      if (parsed.description && parsed.description.length > SKILL_DESC_MAX) {
        diagnostics.push({ code: 'skill_description_too_long', severity: 'error', message: `Skill description is too long (>${SKILL_DESC_MAX}): ${name}`, path: file, skillName: name });
        continue;
      }
      if (root.source === 'agents' && userSkillNames.has(name.toLowerCase())) continue;
      // Kullanılamaz paket (boş SKILL.md) katalogda yer kaplamasın: ne gövde ne
      // açıklama varsa paket boştur.
      if (!parsed.body && !parsed.description) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const metadata = readSkillMetadata(file);
      skills.push({
        name,
        description: parsed.description,
        argHint: parsed.argHint || '',
        whenToUse: parsed.whenToUse || '',
        frontmatterKeys: Array.isArray(parsed.frontmatterKeys) ? parsed.frontmatterKeys : [],
        dir,
        file,
        source: root.source,
        // Ek kökten gelen beceri güven düzeyini taşır (kaynak istemde yazılır):
        // 'trusted' doğrudan, 'ask' ilk kullanımda sorulur.
        ...(root.source === 'extra' || root.source === 'extra-trusted'
          ? { trust: root.source === 'extra-trusted' ? 'trusted' : 'ask', source: 'extra' }
          : {}),
        hash: parsed.hash || '',
        enabled: enabledForSkill(file, cfg.enabledMap),
        disableModelInvocation: parsed.disableModelInvocation === true,
        ...(metadata ? { metadata } : {}),
      });
    }
  }
  if (Array.isArray(opts.diagnostics)) opts.diagnostics.push(...diagnostics);
  skills.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  return skills;
}

// findSkill — ad (büyük/küçük harf duyarsız) ya da klasör adıyla arama.
function findSkill(skills, name) {
  const want = String(name || '').trim().toLowerCase();
  if (!want) return null;
  const list = Array.isArray(skills) ? skills : [];
  return list.find((s) => s.name.toLowerCase() === want)
    || list.find((s) => path.basename(s.dir).toLowerCase() === want)
    || null;
}

// foldText — arama için metni indirger: Türkçe harfleri ASCII karşılıklarına
// eşler ve küçük harfe çevirir. "skilleri rapor" gibi bir sorguyla "skilleri
// raporu" becerisi eşleşebilsin; aks halinde Türkçe kitaplık sessizce hiç
// eşleşmez.
const FOLD_MAP = { 'ı': 'i', 'İ': 'i', 'ş': 's', 'ğ': 'g', 'ü': 'u', 'ö': 'o', 'ç': 'c', 'â': 'a', 'î': 'i', 'û': 'u' };
function foldText(s) {
  return String(s == null ? '' : s)
    .replace(/[ıİşğüöçâîû]/g, (c) => FOLD_MAP[c] || c)
    .toLowerCase();
}

// STOPWORDS — sorgudaki işlev kelimeleri. "clone this app" yerine "clone app"
// denmesi sağlanır; kalan terimler gerçek sinyaldir. Hepsi elenirse çıplak
// sorgu tek terim olarak kullanılır (boş sonuç dönmesin).
const STOPWORDS = new Set(('a an the this that these those to for of in on at with and or but is are be was were '
  + 'it its as by from not no do does did how what when where which who me my we our you your i if then than so '
  + 'into about some any each other more most can will just should would could').split(' '));

// scoreSkill — tek bir becerinin sorguya uyumu. Üç katmanlı sinyal:
//
//   1) TAM İFADE — sorgunun kendisi açıklamada birebir geçiyorsa (paketler
//      tetikleyicileri böyle yazar: 'say "clone this app"') en güçlü sinyaldir.
//   2) AD — tam ad > ada başlangıç > ad segmenti > ad içinde. Ad eşleşmesi
//      zaten seçicidir, ayrıca ağırlıklandırılmaz.
//   3) AÇIKLAMA — terimin AÇIKLAMA İÇİNDE geçme sıklığına göre ağırlıklanır
//      (idf). "app" 93 açıklamada geçer, "clone" 14'te: ikisi eşit sayılmaz.
// Kapsam ödülü YALNIZ ad eşleşmelerini sayar — çok sayıda zayıf açıklama
// kelimesi tutan bir beceri, tek güçlü eşleşmeyi yenmemelidir.
function scoreSkill(s, q, terms, idfOf) {
  const name = foldText(s.name);
  const base = foldText(path.basename(String(s.dir || '')));
  const desc = foldText(s.description || '');
  const segs = name.split(/[^a-z0-9]+/).filter(Boolean);
  let score = 0;
  let nameHits = 0;
  let hits = 0;
  if (name === q || base === q) { score += 200; nameHits += 2; hits += 2; }
  else if (name.startsWith(q)) { score += 90; nameHits += 1; hits += 1; }
  else if (base.startsWith(q)) { score += 70; nameHits += 1; hits += 1; }
  if (q.length >= 6 && desc.includes(q)) { score += 150; hits += 1; }
  for (const t of terms) {
    let w = 0;
    let strong = false;
    if (name === t || base === t) { w = 120; strong = true; }
    else if (segs.some((g) => g === t)) { w = 80; strong = true; }
    else if (segs.some((g) => g.startsWith(t))) { w = 45; strong = true; }
    else if (name.includes(t) || base.includes(t)) { w = 30; strong = true; }
    else if (desc.includes(t)) { w = 12 * idfOf(t); }
    if (w > 0) { hits++; if (strong) nameHits++; }
    score += w;
  }
  if (!hits) return 0;
  return score + nameHits * 12;
}

// searchSkills — modelin "hangi beceri bu işi yapıyor?" sorusunu tek turda
// yanıtlar. 400+ becerilik bir kitaplıkta `list` ile dökmek yerine bunu
// kullanmak gerekir: döküm on binlerce karakter bağlam yiyip sonuç vermez.
// Puanı eşit olanlar ada göre sıralanır (deterministik).
// modelVisible — modele SUNULACAK paketler. `disable-model-invocation` işaretli
// paket kullanıcı içindir: katalogda görünmez, aramada çıkmaz, `skill` aracı
// onu yüklemeyi reddeder. Kullanıcı listede görür ve kendisi çalıştırır.
function modelVisible(skills) {
  return (Array.isArray(skills) ? skills : []).filter((s) => (
    s && s.disableModelInvocation !== true && s.enabled !== false
  ));
}

function searchSkills(skills, query, limit = SEARCH_LIMIT) {
  const list = modelVisible(skills);
  const q = foldText(query).trim();
  if (!q) return [];
  const raw = q.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  const terms = raw.filter((t) => !STOPWORDS.has(t));
  if (!terms.length) terms.push(q);

  // idf: terimi taşıyan beceri oranı ne kadar yüksekse o terim o kadar az bilgi
  // taşır. Kitaplık 452 beceri, "app" 94'ünde geçiyor → idf ≈ 1.8; "clone"
  // 15'inde → idf ≈ 3.4. Sınır [1, 4]: tek beceri bile eşleşse sinyal kaybolmaz.
  const df = new Map();
  const folded = list.map((s) => ({ s, text: foldText(s.name + ' ' + (s.description || '')) }));
  for (const t of terms) {
    let n = 0;
    for (const f of folded) if (f.text.includes(t)) n++;
    df.set(t, Math.min(4, Math.max(1, Math.log(1 + list.length / (1 + n)))));
  }
  const idfOf = (t) => df.get(t) || 1;

  const scored = [];
  for (const s of list) {
    const score = scoreSkill(s, q, terms, idfOf);
    if (score > 0) scored.push({ s, score });
  }
  scored.sort((a, b) => (b.score - a.score)
    || a.s.name.toLowerCase().localeCompare(b.s.name.toLowerCase()));
  const n = Number(limit);
  return scored.slice(0, Number.isFinite(n) && n > 0 ? Math.floor(n) : SEARCH_LIMIT).map((r) => r.s);
}

// readSkillFile — becerinin KENDİ klasörü içindeki bir dosyayı okur. Klasör
// dışına çıkan yol reddedilir: `read` eylemi beceri paketinin parçası olan
// referans/script dosyaları için vardır, genel amaçlı dosya erişimi değildir.
function readSkillFile(skill, rel) {
  const base = path.resolve(skill && skill.dir ? skill.dir : '');
  const target = path.resolve(base, String(rel || ''));
  const eq = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const below = (a, b) => (process.platform === 'win32'
    ? a.toLowerCase().startsWith(b.toLowerCase() + path.sep)
    : a.startsWith(b + path.sep));
  const inside = eq(target, base) || below(target, base);
  if (!inside) return { ok: false, error: 'yol beceri klasörünün dışında' };
  try {
    const st = fs.statSync(target);
    const realBase = fs.realpathSync.native ? fs.realpathSync.native(base) : fs.realpathSync(base);
    const realTarget = fs.realpathSync.native ? fs.realpathSync.native(target) : fs.realpathSync(target);
    if (!eq(realTarget, realBase) && !below(realTarget, realBase)) {
      return { ok: false, error: 'yol beceri klasörünün dışında (symlink)' };
    }
    if (st.isDirectory()) return { ok: false, error: 'bu bir dizin (dosya bekleniyordu)' };
    if (st.size > SKILL_FILE_MAX_BYTES) return { ok: false, error: `dosya çok büyük (üst sınır ${SKILL_FILE_MAX_BYTES} bayt)` };
    let text = fs.readFileSync(target, 'utf8');
    const clipped = text.length > SKILL_BODY_BUDGET;
    if (clipped) text = text.slice(0, SKILL_BODY_BUDGET);
    return { ok: true, text, truncated: clipped };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// loadSkillBody — becerinin talimat gövdesi (katalog kaydından okunur).
// `args` verilirse gövdedeki $ARGUMENTS / $1..$9 belirteçleri değiştirilir.
// Argüman verilmezse (bugünkü tek çağrı biçimi) çıktı BİREBİR aynıdır.
function loadSkillBody(skill, args) {
  if (!skill || !skill.file) return { ok: false, error: 'beceri bulunamadı' };
  try {
    if (fs.statSync(skill.file).size > SKILL_FILE_MAX_BYTES) return { ok: false, error: 'SKILL.md çok büyük' };
    const parsed = cachedParse(skill.file, path.basename(skill.dir));
    const text = substituteArgs(parsed.body, args);
    return { ok: true, text, truncated: parsed.truncated, argsApplied: !!String(args == null ? '' : args).trim() };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// clipDesc — açıklamayı tek satıra indirger ve tavana kırpır; kırpma noktası
// kelime sınırında olur ("…"). Katalog satırı böylece bir beceriyi iki satıra
// bölmez.
function clipDesc(text, max = CATALOG_DESC_MAX) {
  const s = oneLine(text);
  if (!s || s.length <= max) return s;
  return s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
}

// catalogLine — eski reMona katalog satırı (dışa aktarım uyumu).
function catalogLine(s) {
  const d = clipDesc(s.description || '');
  const hint = s.argHint ? ` [argüman: ${s.argHint}]` : '';
  return `- ${s.name}${d ? ' — ' + d : ''}${hint} (${s.source})`;
}

// skillDisplayName — reMona `e0t`: plugin nitelikli ad varsa o, yoksa ad.
function skillDisplayName(s) {
  return String((s && (s.qualifiedName || s.name)) || '');
}

// formatCatalogLine —
//   `- <ad>: <açıklama> - <whenToUse> (also loadable as <ad>) (file: <yol>)`
function formatCatalogLine(s) {
  const display = skillDisplayName(s);
  const when = oneLine(s.whenToUse || '');
  let text = String(s.description || '');
  if (when) text = text ? `${text} - ${when}` : when;
  if (text.length > CATALOG_DESC_MAX) text = `${text.slice(0, CATALOG_DESC_MAX - 1)}...`;
  const alias = s.qualifiedName && s.qualifiedName !== s.name ? ` (also loadable as ${s.name})` : '';
  return `- ${display}: ${text}${alias} (file: ${s.file || s.path || s.dir || ''})`;
}

// catalogText — sistem promptuna giren "# Skills" bölümü. Beceri yoksa ''
function catalogText(skills, budget = CATALOG_BUDGET) {
  const list = modelVisible(skills);
  if (!list.length) return '';
  const sorted = [...list].sort((a, b) => skillDisplayName(a).localeCompare(skillDisplayName(b)));
  const head = 'The following skills are available for use with the Skill tool:\n';
  const full = [head, ...sorted.map(formatCatalogLine)].join('\n');
  if (full.length <= budget) return full;
  const compact = [head, ...sorted.map((s) => {
    const display = skillDisplayName(s);
    const alias = s.qualifiedName && s.qualifiedName !== s.name ? ` (also loadable as ${s.name})` : '';
    return `- ${display}${alias} (file: ${s.file || s.path || s.dir || ''})`;
  })].join('\n');
  return compact;
}

function xmlAttr(value) {
  return String(value == null ? '' : value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

// skillContentBlock — `<skill_content name="...">` · "# Skill: ad" · gövde · taban dizin notu
// `${SKILL_DIR}` / `${REMONA_SKILL_DIR}` taban dizinle değiştirilir.
function skillContentBlock(skill, body) {
  const name = String((skill && skill.name) || '');
  const base = String((skill && skill.dir) || '');
  const expanded = String(body == null ? '' : body)
    .replace(/\$\{(SKILL_DIR|REMONA_SKILL_DIR)\}/gu, base);
  return [
    `<skill_content name="${name}">`,
    `# Skill: ${name}`,
    '',
    expanded,
    '',
    `Base directory for this skill: ${base}`,
    'Relative paths in this skill are relative to this base directory.',
    '</skill_content>',
  ].filter((line) => line.length > 0).join('\n');
}

// activationBlock — `$skill-adı` etkinleştirmesi.
function activationBlock(prompt, skills) {
  const text = String(prompt == null ? '' : prompt);
  const mentions = new Set();
  for (const m of text.matchAll(/\$([a-z0-9]+(?:-[a-z0-9]+)*)/g)) if (m[1]) mentions.add(m[1]);
  if (!mentions.size) return { prompt: text, block: '', activatedSkillNames: [] };
  const picked = [];
  for (const skill of modelVisible(skills)) {
    if (!mentions.has(skill.name)) continue;
    let body = '';
    try { body = cachedParse(skill.file, path.basename(skill.dir)).body; } catch { continue; }
    picked.push({ name: skill.name, path: skill.file, body });
  }
  if (!picked.length) return { prompt: text, block: '', activatedSkillNames: [] };
  const block = [
    '<available_skills>',
    ...picked.map((s) => [
      `<activated_skill name="${xmlAttr(s.name)}" path="${xmlAttr(s.path)}">`,
      s.body,
      '</activated_skill>',
    ].join('\n')),
    '</available_skills>',
  ].join('\n');
  return {
    prompt: `${text}\n\n${block}`,
    block: `\n\n${block}`,
    activatedSkillNames: picked.map((s) => s.name),
  };
}

module.exports = {
  CATALOG_BUDGET,
  CATALOG_DESC_MAX,
  CATALOG_DESC_SHARE,
  CATALOG_TAIL_WIDTH,
  SEARCH_LIMIT,
  SKILL_BODY_BUDGET,
  SKILL_DESC_MAX,
  SKILL_WALK_MAX_DEPTH,
  SKILL_WALK_SKIP,
  skillPrefs,
  catalogBudget,
  ancestorDirs,
  findGitRoot,
  workspaceAncestorRoots,
  walkSkillDirs,
  skillDirEntryAllowed,
  readSkillMetadata,
  splitFrontmatter,
  parseFrontmatter,
  parseSkillFile,
  substituteArgs,
  tokenizeArgs,
  skillRoots,
  normalizeExtraRoots,
  extraRoots,
  EXTRA_ROOTS_FILE,
  skillFileIn,
  loadSkills,
  findSkill,
  modelVisible,
  searchSkills,
  readSkillFile,
  loadSkillBody,
  oneLine,
  clipDesc,
  catalogLine,
  formatCatalogLine,
  skillDisplayName,
  catalogText,
  xmlAttr,
  skillContentBlock,
  activationBlock,
};
