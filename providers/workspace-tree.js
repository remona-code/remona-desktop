// reMona — çalışma tezgâhı dosya ağacı (ANA SÜREÇ; saf Node — Electron'suz).
//
// Neden: sağ yan panelde dosya AĞACI yoktu; dock yalnız tarayıcı, araç çıktısı
// önizlemesi, ajan defteri ve git tutuyordu. Ağaç, ajan araçlarının (glob/grep)
// yerine geçmez: panel her açılımda hızlı, salt-okunur ve SINIRLI bir dizin
// listesi ister; dosya İÇERİĞİ burada okunmaz (içerik `file:read`in kendi
// güvenlik kapısından geçer).
//
// GÜVENLİK SÖZLEŞMESİ (bu modülün varlık sebebi):
//   · Mutlak yol, `..` parçası ve NUL içeren yol REDDEDİLİR.
//   · Çözümlenen GERÇEK yol kökün içinde kalmalı (realpath): sembolik bağ ya da
//     junction üzerinden çalışma alanı dışına ÇIKILAMAZ.
//   · Sembolik bağlar İZLENMEZ (lstat): bağ kaydı `link` olarak listelenir,
//     hedefi okunmaz ve açılmaz.
//   · `node_modules` / `.git` varsayılan GİZLİ (`showHidden` ile açılır).
//   · Derinlik 1–4, dizin başına 500 giriş, toplam 4000 giriş tavanı; tavan
//     aşılırsa `truncated:true` + `warnings` döner — sessiz eksik liste YOK.
//   · Git renk etiketi SAF fonksiyonla `git status --porcelain` metninden ya da
//     yapısal dosya listesinden türetilir; bu modül git ÇAĞIRMAZ (git okuması
//     tek kapı olarak main.js'teki `git.status`tır).
'use strict';

const fs = require('fs');
const path = require('path');

const MAX_DEPTH = 4;          // istek başına en çok 4 seviye
const MAX_PER_DIR = 500;      // tek dizinde listelenen giriş tavanı
const MAX_TOTAL = 4000;       // çağrı başına toplam giriş tavanı
const MAX_MS = 2500;          // senkron tarama süre bütçesi (ana süreç bloke olmasın)
// Varsayılan gizli adlar (küçük harfe çevrilerek karşılaştırılır): gürültü ve
// devasa dizinler; kullanıcı "Gizliler" düğmesiyle açar.
const HIDDEN_DEFAULT = new Set(['node_modules', '.git']);

const hasNul = (s) => String(s || '').includes('\0');

function isAbs(p) {
  return /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(String(p || ''));
}

// insideRoot — `target`, `root`un İÇİNDE mi (kökün kendisi dahil)?
// Windows'ta büyük/küçük harf duyarsız karşılaştırılır (C:\Foo ile c:\foo
// aynı dizindir); `path.relative` tek başına bunu garanti etmez.
function normPath(p) {
  const s = path.resolve(String(p || ''));
  return process.platform === 'win32' ? s.toLowerCase() : s;
}
function insideRoot(root, target) {
  const r = normPath(root);
  const t = normPath(target);
  if (t === r) return true;
  const rel = path.relative(r, t);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// normalizeRel — istemciden gelen göreli yolu tek biçime getirir.
//   { ok:true, rel:'a/b' }      — güvenli göreli yol (kök için '')
//   { ok:false, error, message } — mutlak / '..' / NUL / sürücü-göreli
function normalizeRel(input) {
  const raw = String(input == null ? '' : input);
  if (hasNul(raw)) return { ok: false, error: 'nul', message: 'Yol NUL karakteri taşıyamaz' };
  let s = raw.trim();
  if (!s) return { ok: true, rel: '' };
  // Sürücü-göreli yollar (C:foo) mutlak sayılmasa da çalışma dizinine göre
  // çözülür: kök dışına taşabilir. Açıkça reddet.
  if (isAbs(s) || /^[A-Za-z]:/.test(s)) return { ok: false, error: 'abs', message: 'Mutlak yol reddedildi' };
  s = s.replace(/\\/g, '/');
  if (s.startsWith('/')) return { ok: false, error: 'abs', message: 'Mutlak yol reddedildi' };
  const parts = s.split('/');
  const clean = [];
  for (const raw2 of parts) {
    const part = raw2;
    if (!part || part === '.') continue;
    if (part === '..') return { ok: false, error: 'outside', message: 'Üst dizin ("..") reddedildi' };
    clean.push(part);
  }
  return { ok: true, rel: clean.join('/') };
}

// ── git renk etiketi (SAF) ───────────────────────────────────────────────────

// describeCode — iki harfli porcelain kodunu tek gösterim koduna indirger.
// Çalışma ağacı kodu önceliklidir (kullanıcı dosyayı en son orada değiştirdi);
// yoksa sahne kodu. `??` izlenmeyen, `!!` yok sayılan, çakışma `U`.
function describeCode(index, worktree) {
  const x = String(index || ' ');
  const y = String(worktree || ' ');
  if (x === '?' && y === '?') return '??';
  if (x === '!' && y === '!') return '!!';
  if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'U';
  if (y !== ' ' && y !== '?') return y;
  if (x !== ' ' && x !== '?') return x;
  return '';
}

// parsePorcelain — `git status --porcelain=v1 -z` metnini yol eşlemesine çevirir.
// -z kipinde kayıtlar NUL ile ayrılır, adlar KAÇIŞLANMAZ (Türkçe/boşluklu ad
// olduğu gibi gelir) ve yeniden adlandırmada iki kayıt gelir (hedef, kaynak).
// Saf fonksiyon: git çalıştırmaz, yalnız metni yorumlar.
function parsePorcelain(text) {
  const src = String(text == null ? '' : text);
  if (!src) return [];
  const parts = src.split('\0');
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec || rec.length < 4) continue;
    if (rec.startsWith('## ')) continue;                 // dal başlığı
    const x = rec[0];
    const y = rec[1];
    if (x === '!' && y === '!') continue;                // yok sayılan
    let p = rec.slice(3);
    let orig = '';
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      orig = parts[i + 1] || '';
      i += 1;
    }
    // Kabuk satır-sonlu metin de gelebilir (elle beslenen testler): son kaydın
    // sonunda \n varsa temizle.
    p = p.replace(/\r?\n$/, '');
    if (!p) continue;
    const code = describeCode(x, y);
    if (!code) continue;
    out.push({ path: p, orig, index: x, worktree: y, code, untracked: code === '??' });
  }
  return out;
}

// gitMapFrom — yapısal dosya listesini (providers/git.js `status.files[i]` ya da
// parsePorcelain çıktısı) path → { code, untracked, staged, label } eşlemesine
// çevirir. Saf fonksiyon.
const CODE_LABEL = {
  M: 'değişti', A: 'eklendi', D: 'silindi', R: 'adı değişti',
  C: 'kopyalandı', U: 'çakışma', T: 'tür değişti', '??': 'izlenmeyen',
};
function gitMapFrom(files) {
  const map = new Map();
  for (const f of Array.isArray(files) ? files : []) {
    if (!f) continue;
    const p = String(f.path || '').replace(/\\/g, '/');
    if (!p) continue;
    const code = f.code ? String(f.code)
      : (f.untracked ? '??' : describeCode(f.index, f.worktree));
    if (!code) continue;
    map.set(p, {
      code,
      label: CODE_LABEL[code] || 'değişti',
      untracked: code === '??',
      staged: f.staged === true,
      conflict: code === 'U',
    });
  }
  return map;
}

// buildGitMap — ana süreçten gelen `opts.git` değerini eşlemeye çevirir:
// metin (porcelain -z), yapısal dizi ya da { files:[…] } kabul edilir.
function buildGitMap(src) {
  if (!src) return new Map();
  if (typeof src === 'string') return gitMapFrom(parsePorcelain(src));
  if (Array.isArray(src)) return gitMapFrom(src);
  if (src && Array.isArray(src.files)) return gitMapFrom(src.files);
  return new Map();
}

// dirGitMap — değişen dosyaların ÜST dizinlerine de etiket taşır: kapalı bir
// dizin değişiklik içeriyorsa ağaçta nokta görünür (lazy yüklemede çocuklar
// henüz okunmamış olsa bile). Saf fonksiyon.
function dirGitMap(map) {
  const dirs = new Map();
  for (const [p, v] of map) {
    const parts = p.split('/');
    parts.pop();
    let acc = '';
    for (const seg of parts) {
      acc = acc ? acc + '/' + seg : seg;
      if (!dirs.has(acc)) dirs.set(acc, v);
    }
  }
  return dirs;
}

// ── listeleme ───────────────────────────────────────────────────────────────

function fail(error, message) {
  const warnings = message ? [String(message)] : [];
  return { ok: false, error, message: String(message || error), path: '', entries: [], truncated: false, warnings };
}

function clampInt(v, min, max, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function sortEntries(a, b) {
  const da = a.type === 'dir' ? 0 : 1;
  const db = b.type === 'dir' ? 0 : 1;
  if (da !== db) return da - db;
  return a.name.localeCompare(b.name, 'tr');
}

// listTree — kökün (ya da alt dizininin) güvenli, bütçeli listesi.
//
//   listTree(workspace, relPath='', { depth=1, showHidden=false, git })
//     → { ok, path, entries:[{name,path,type,size,mtime,git}], truncated, warnings }
//
// `entries[i].path` çalışma alanına GÖRELİ ve `/` ayraçlıdır (istemci bunu
// doğrudan `file:read`/`openFile` yoluna verebilir). Hata hâlinde bile aynı
// zarf döner (`ok:false`); istisna fırlatmaz — arayüz fail-open çizer.
function listTree(workspace, relPath, opts = {}) {
  const o = (opts && typeof opts === 'object') ? opts : {};
  const wsRaw = String(workspace == null ? '' : workspace).trim();
  if (!wsRaw) return fail('nows', 'Çalışma alanı seçilmedi');
  if (!isAbs(wsRaw)) return fail('badws', 'Çalışma alanı mutlak bir yol olmalı');
  let realRoot;
  try {
    realRoot = fs.realpathSync(wsRaw);
    if (!fs.statSync(realRoot).isDirectory()) return fail('notdir', 'Çalışma alanı dizin değil');
  } catch {
    return fail('nows', 'Çalışma alanı bulunamadı');
  }

  const rel = normalizeRel(relPath);
  if (!rel.ok) return fail(rel.error, rel.message);
  const abs = rel.rel ? path.join(realRoot, ...rel.rel.split('/')) : realRoot;

  // 1) yolun KENDİSİ: lstat (bağ izlenmez) + realpath (kök içinde mi).
  let st;
  try { st = fs.lstatSync(abs); } catch { return fail('notfound', 'Dizin bulunamadı'); }
  if (st.isSymbolicLink()) return fail('symlink', 'Sembolik bağ izlenmez');
  if (!st.isDirectory()) return fail('notdir', 'Yol dizin değil');
  let real;
  try { real = fs.realpathSync(abs); } catch { return fail('notfound', 'Dizin bulunamadı'); }
  if (!insideRoot(realRoot, real)) return fail('outside', 'Çalışma alanı dışına çıkan yol reddedildi');

  const depth = clampInt(o.depth, 1, MAX_DEPTH, 1);
  const showHidden = o.showHidden === true;
  const gitMap = buildGitMap(o.git);
  const dirMap = dirGitMap(gitMap);
  const started = Date.now();

  const entries = [];
  const warnings = [];
  let truncated = false;

  const queue = [{ dir: real, relBase: rel.rel, level: 1 }];
  while (queue.length) {
    if (Date.now() - started > MAX_MS) {
      truncated = true;
      warnings.push('süre bütçesi doldu (' + MAX_MS + ' ms)');
      break;
    }
    const { dir, relBase, level } = queue.shift();
    let dirents;
    try { dirents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
      warnings.push(relBase + ': okunamadı (' + String((e && e.code) || e) + ')');
      continue;
    }
    // Gizliler elenince tavan SAYILAN giriş sayısı da yalnız görünürleri sayar.
    const visible = showHidden ? dirents : dirents.filter((d) => !HIDDEN_DEFAULT.has(String(d.name).toLowerCase()));
    // Dizinler önce (ağaç okunur kalsın), sonra Türkçe ad sırası. Sembolik bağ
    // dizin GİBİ sıralanmaz: izlenmeyen bir bağ "klasör" izlenimi vermesin —
    // ayrı `link` türü olarak dosyalarla birlikte listelenir.
    visible.sort((a, b) => {
      const ad = a.isDirectory() && !a.isSymbolicLink() ? 0 : 1;
      const bd = b.isDirectory() && !b.isSymbolicLink() ? 0 : 1;
      if (ad !== bd) return ad - bd;
      return String(a.name).localeCompare(String(b.name), 'tr');
    });
    let perDir = 0;
    for (const ent of visible) {
      if (entries.length >= MAX_TOTAL) {
        truncated = true;
        warnings.push('toplam giriş tavanı (' + MAX_TOTAL + ') doldu');
        break;
      }
      if (perDir >= MAX_PER_DIR) {
        truncated = true;
        warnings.push(relBase + ': dizin başına tavan (' + MAX_PER_DIR + ') doldu');
        break;
      }
      perDir += 1;
      const name = String(ent.name);
      const childRel = relBase ? relBase + '/' + name : name;
      let lst;
      try { lst = fs.lstatSync(path.join(dir, name)); } catch {
        warnings.push(childRel + ': okunamadı');
        continue;
      }
      const isLink = lst.isSymbolicLink();
      const type = isLink ? 'link' : (lst.isDirectory() ? 'dir' : (lst.isFile() ? 'file' : 'other'));
      const hit = gitMap.get(childRel);
      entries.push({
        name,
        path: childRel,
        type,
        size: type === 'file' ? Number(lst.size) || 0 : 0,
        mtime: Math.round(Number(lst.mtimeMs) || 0),
        git: hit ? hit.code : (type === 'dir' && dirMap.has(childRel) ? dirMap.get(childRel).code : ''),
      });
      if (type === 'dir' && level < depth) queue.push({ dir: path.join(dir, name), relBase: childRel, level: level + 1 });
    }
    if (entries.length >= MAX_TOTAL) { truncated = true; break; }
  }

  return {
    ok: true,
    path: rel.rel,
    depth,
    entries,
    truncated,
    warnings,
  };
}

module.exports = {
  listTree,
  normalizeRel,
  parsePorcelain,
  gitMapFrom,
  dirGitMap,
  describeCode,
  insideRoot,
  // Sınırlar: testler ve ana süreç doğrulaması aynı sabitleri okur.
  MAX_DEPTH,
  MAX_PER_DIR,
  MAX_TOTAL,
  HIDDEN_DEFAULT,
};
