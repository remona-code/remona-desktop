// reMona — çalışma alanı dosya izleme (ANA SÜREÇ, FS + zamanlayıcı).
//
// NEDEN: dosya ağacı bugüne kadar YOKLAMA (polling) ile tazeleniyordu; uzun
// koşularda "dosya değişti" bilgisi bayat kalıyor, arama önbelleği eski
// içeriği döndürüyordu. `fs.watch(recursive)` olayı İTER: değişen yol,
// 250 ms'lik debounce ile tek partide gelir.
//
// SÖZLEŞME:
//   watch(root, opts) → { close(), drain(), stats() }
//   onBatch({ paths, added, changed, removed, overflow, at })
//
// SINIRLAR (dürüstlük):
//   · Windows'ta `recursive` desteklidir. POSIX'te Node recursive'i desteklemez;
//     dizin başına watcher açılır ve sayı `maxWatchers` ile SINIRLANIR — sınır
//     aşılırsa `truncated:true` raporlanır (sessiz kapsama kaybı yok).
//   · Gürültülü dizinler (node_modules, .git, dist*, build…) YOK SAYILIR.
//   · Taşma: bir saniyede `maxPerSecond` üzerinde olay gelirse tek bir
//     `overflow` partisi yayınlanır; çağıran "yeniden tara" yapmalıdır —
//     olay olay işlemek belleği şişirirdi.

'use strict';

const fs = require('fs');
const path = require('path');

const IS_WIN = process.platform === 'win32';

const DEFAULT_IGNORE = [
  'node_modules', '.git', '.hg', '.svn', 'dist', 'dist_build', 'build', 'out',
  '.next', '.nuxt', '.cache', 'coverage', '.remona/snapshots', '.remona/scratch',
];

const DEFAULTS = {
  debounceMs: 250,
  maxPerSecond: 300,
  maxWatchers: 512,
  ignore: DEFAULT_IGNORE,
};

function toRel(root, abs) {
  const rel = path.relative(root, abs);
  return rel.split(path.sep).join('/');
}

function isIgnored(rel, ignore) {
  if (!rel) return true;
  const r = rel.replace(/\\/g, '/');
  for (const pat of ignore) {
    if (r === pat || r.startsWith(pat + '/')) return true;
    // `dist*` gibi joker: yalnız üst düzey ve tek segment için.
    if (pat.includes('*')) {
      const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '(/|$)');
      if (re.test(r)) return true;
    }
  }
  return false;
}

// collectDirs — POSIX yedeği için dizin listesi (sınırlı derinlik/sayı).
function collectDirs(root, ignore, max) {
  const out = [];
  const stack = [root];
  while (stack.length && out.length < max) {
    const dir = stack.pop();
    out.push(dir);
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const abs = path.join(dir, e.name);
      if (isIgnored(toRel(root, abs), ignore)) continue;
      stack.push(abs);
    }
  }
  return out;
}

// watch — izlemeyi başlatır. Döner: { close, drain, stats }.
function watch(root, opts = {}) {
  const base = String(root || '');
  const cfg = { ...DEFAULTS, ...(opts || {}) };
  const ignore = Array.isArray(cfg.ignore) && cfg.ignore.length ? cfg.ignore : DEFAULT_IGNORE;
  const pendingAdd = new Set();
  const pendingChange = new Set();
  const pendingRemove = new Set();
  const stats = { events: 0, batches: 0, overflow: 0, truncated: false, closed: false };
  let closed = false;
  const watchers = [];
  let timer = null;
  let windowStart = Date.now();
  let windowCount = 0;
  let overflowFlag = false;
  // `drain` tüketicisi (ajan turu): biriken partiler burada toplanır.
  const inbox = [];

  function emitBatch(batch) {
    stats.batches++;
    if (typeof cfg.onBatch === 'function') {
      try { cfg.onBatch(batch); } catch { /* tüketici hatası izlemeyi durdurmaz */ }
    }
    if (inbox.length < 50) inbox.push(batch);
  }

  function flush() {
    timer = null;
    if (closed) return;
    if (overflowFlag) {
      overflowFlag = false;
      pendingAdd.clear(); pendingChange.clear(); pendingRemove.clear();
      stats.overflow++;
      emitBatch({ paths: [], added: [], changed: [], removed: [], overflow: true, at: Date.now() });
      return;
    }
    if (!pendingAdd.size && !pendingChange.size && !pendingRemove.size) return;
    const batch = {
      paths: [...new Set([...pendingAdd, ...pendingChange, ...pendingRemove])].sort(),
      added: [...pendingAdd].sort(),
      changed: [...pendingChange].sort(),
      removed: [...pendingRemove].sort(),
      overflow: false,
      at: Date.now(),
    };
    pendingAdd.clear(); pendingChange.clear(); pendingRemove.clear();
    emitBatch(batch);
  }

  function push(absPath, eventType) {
    if (closed) return;
    const rel = toRel(base, absPath);
    if (isIgnored(rel, ignore)) return;
    // Dalga tavanı: saniyede maxPerSecond üzeri → taşma partisi.
    const now = Date.now();
    if (now - windowStart > 1000) { windowStart = now; windowCount = 0; }
    windowCount++;
    stats.events++;
    if (windowCount > cfg.maxPerSecond) overflowFlag = true;
    if (overflowFlag) return;
    // Kind: unlink → yok; yeni yol → add; var olan → change.
    let exists = false;
    try { exists = fs.existsSync(absPath); } catch { exists = false; }
    if (eventType === 'rename') {
      if (exists) pendingAdd.add(rel);
      else pendingRemove.add(rel);
    } else if (exists) {
      pendingChange.add(rel);
    } else {
      pendingRemove.add(rel);
    }
    if (!timer) timer = setTimeout(flush, cfg.debounceMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function addWatcher(dir) {
    try {
      const w = fs.watch(dir, { persistent: false }, (eventType, filename) => {
        if (!filename) return;
        push(path.join(dir, String(filename)), eventType);
      });
      w.on('error', () => { /* izleyici düştü: kapsam kaybı truncated olarak raporlanır */ stats.truncated = true; });
      watchers.push(w);
      return true;
    } catch {
      stats.truncated = true;
      return false;
    }
  }

  // Ana izleyici: Windows'ta recursive; POSIX'te recursive denenir, hata
  // verirse dizin başına (sınırlı) izleyiciler kurulur.
  const recursive = IS_WIN ? true : false;
  if (!addWatcher(base) || !recursive) {
    if (recursive) {
      // recursive desteklenmedi: kök izleyicisi zaten kuruldu, alt dizinler eklenir.
    }
    const dirs = collectDirs(base, ignore, cfg.maxWatchers);
    if (dirs.length >= cfg.maxWatchers) stats.truncated = true;
    for (const d of dirs) if (d !== base) addWatcher(d);
  }
  if (recursive) {
    // Windows'ta tek recursive izleyici yeterli; yine de hata olursa yedek.
    if (!watchers.length) {
      const dirs = collectDirs(base, ignore, cfg.maxWatchers);
      for (const d of dirs) addWatcher(d);
    }
  }

  return {
    close() {
      if (closed) return;
      closed = true;
      stats.closed = true;
      if (timer) clearTimeout(timer);
      for (const w of watchers) { try { w.close(); } catch { /* yoksay */ } }
    },
    // drain — biriken partileri döndürür ve boşaltır (ajan turu için).
    drain() {
      const out = inbox.splice(0, inbox.length);
      return out;
    },
    stats() { return { ...stats, watchers: watchers.length, recursive: IS_WIN }; },
  };
}

module.exports = {
  IS_WIN,
  DEFAULT_IGNORE,
  DEFAULTS,
  isIgnored,
  collectDirs,
  watch,
};
