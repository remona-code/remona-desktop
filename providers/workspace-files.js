// reMona — çalışma alanı dosya dizini (ANA SÜREÇ; saf Node — Electron'suz).
//
// Neden: bestecinin "+" paleti "Eklentiler · Dosyalar · Sohbetler"
// arasında tek aramayla gezdirir. Dosya araması için ajan araçlarını çağırmak
// (glob/grep) yanlış katmandır: palet her açılışta hızlı, salt-okunur ve
// SINIRLI bir liste ister. Bu modül derinlik/süre/sayı bütçeli bir dizin
// taraması yapar; dosya İÇERİĞİ okumaz.
//
// Sözleşme:
//   · Yalnız verilen kökün altı; bağıl yollar `/` ile döner.
//   · Sembolik bağlar izlenmez (döngü ve kök dışına çıkış olmasın).
//   · Gizli dizinler, bağımlılık/derleme dizinleri ve HASSAS dosyalar
//     (providers/security.js → isSensitiveAbsolute) listelenmez.
//   · Bütçe aşılırsa `truncated: true` döner — sessizce eksik liste yok.
'use strict';

const fs = require('fs');
const path = require('path');
const security = require('./security');

const MAX_FILES = 4000;
const MAX_DEPTH = 8;
const MAX_MS = 1500;

// Taranmayan dizinler: palet için gürültü; ajan araçları (glob/grep) bunları
// gerektiğinde kendi kurallarıyla okur.
const SKIP_DIRS = new Set([
  'node_modules', 'bower_components', '.git', '.hg', '.svn',
  '.remona', '.cache', '.next', '.nuxt', '.svelte-kit',
  'dist', 'build', 'out', 'coverage', '.venv', 'venv', '__pycache__',
  '.idea', '.vscode', '.gradle', '.terraform',
]);

function isAbs(p) {
  return /^(?:[A-Za-z]:[\\/]|\/)/.test(String(p || ''));
}

// listWorkspaceFiles — kök altındaki dosyaların bağıl yolları (sıralı).
function listWorkspaceFiles(workspace, opts = {}) {
  const root = String(workspace || '').trim();
  if (!root || !isAbs(root)) return { ok: false, error: 'geçerli bir çalışma alanı yolu yok', files: [], truncated: false };
  let resolved;
  try {
    resolved = fs.realpathSync(root);
    if (!fs.statSync(resolved).isDirectory()) return { ok: false, error: 'çalışma alanı dizin değil', files: [], truncated: false };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), files: [], truncated: false };
  }

  const maxFiles = Math.max(1, Math.min(MAX_FILES, Number(opts.limit) || MAX_FILES));
  const maxDepth = Math.max(1, Math.min(MAX_DEPTH, Number(opts.depth) || MAX_DEPTH));
  const started = Date.now();
  const out = [];
  let truncated = false;
  const stack = [{ dir: resolved, depth: 0 }];
  while (stack.length) {
    if (out.length >= maxFiles || Date.now() - started > MAX_MS) { truncated = true; break; }
    const { dir, depth } = stack.pop();
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (out.length >= maxFiles) { truncated = true; break; }
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (depth >= maxDepth) continue;
        if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
        stack.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
        continue;
      }
      if (!ent.isFile()) continue;
      const abs = path.join(dir, ent.name);
      if (security.isSensitiveAbsolute(abs)) continue;
      out.push(path.relative(resolved, abs).split(path.sep).join('/'));
    }
  }
  out.sort((a, b) => a.localeCompare(b));
  return {
    ok: true,
    root: resolved,
    files: out,
    truncated,
    ...(truncated ? { note: `liste bütçesi doldu (${out.length} dosya)` } : {}),
  };
}

module.exports = { listWorkspaceFiles, MAX_FILES, MAX_DEPTH, SKIP_DIRS };
