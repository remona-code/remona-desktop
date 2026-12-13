#!/usr/bin/env node
// check:license-compliance — AÇIK KAYNAK (MIT) LİSANS UYGUNLUK KAPISI.
//
// Doğrulanan sözleşmeler:
//   1. package.json lisansı MIT, LICENSE.txt standart MIT metni taşır.
//   2. THIRD_PARTY_NOTICES.md ve LICENSE.txt paket dosyalarına dahildir.
//   3. Üretim bağımlılıklarında copyleft (A/GPL, LGPL, SSPL, BUSL) yoktur.
//   4. Derlenmiş paket varsa copyleft/lisanssız paket içermez ve Electron/Chromium
//      lisans dosyaları exe yanında bulunur.
//
// Kullanım: node tools/license-compliance-check.mjs [--quiet]

import fs from 'node:fs';
import path from 'node:path';
import { extractFile, listPackage } from '@electron/asar';

const ROOT = path.resolve(import.meta.dirname, '..');
const quiet = process.argv.includes('--quiet');
const passes = [];
const fails = [];
const skips = [];

function ok(label, cond, detail = '') {
  if (cond) passes.push(label);
  else fails.push({ label, detail: String(detail).slice(0, 400) });
  if (!quiet) console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail ? ' — ' + String(detail).slice(0, 240) : ''}`);
}
function skip(label, why) {
  skips.push(label);
  if (!quiet) console.log(`  … SKIP ${label} — ${why}`);
}

// ── 1) Açık kaynak (MIT) lisansı ───────────────────────────────────────────
let pkg = {};
try { pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')); } catch { /* yok */ }
const licField = String(pkg.license || '');
ok('package.json lisansı MIT', licField === 'MIT', licField || 'lisans alanı yok');

const licText = (() => {
  try { return fs.readFileSync(path.join(ROOT, 'LICENSE.txt'), 'utf8'); } catch { return ''; }
})();
ok('LICENSE.txt diskte', licText.length > 200, String(licText.length));
ok('LICENSE.txt standart MIT lisansı içerir', /MIT License/i.test(licText) && /Permission is hereby granted, free of charge/i.test(licText));
ok('LICENSE.txt reMona telif satırı içerir', /reMona/i.test(licText));

const noticesText = (() => {
  try { return fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8'); } catch { return ''; }
})();
ok('THIRD_PARTY_NOTICES.md diskte', noticesText.length > 100, String(noticesText.length));

const files = Array.isArray(pkg.build?.files) ? pkg.build.files : [];
ok('LICENSE.txt paket dosyalarına dahil', files.includes('LICENSE.txt'), files.join(','));
ok('THIRD_PARTY_NOTICES.md paket dosyalarına dahil', files.includes('THIRD_PARTY_NOTICES.md'));
ok('ürün paketi runtime/ ve profile-seed taşımaz', !(pkg.build?.extraResources || []).some((r) => /runtime|profile-seed|seed/i.test(String(r.to || r.from))));
ok('devDependencies içinde LGPL eklenti paketi yok', !(pkg.devDependencies && pkg.devDependencies['rea-agents']));

// ── 2) Bağımlılık grafiği: üretim bağımlılıklarında copyleft yok ───────────
const COPYLEFT_RE = /(^|[^a-z])(A?GPL|LGPL|SSPL|BUSL|CC-BY-NC)/i;
function walkProdDeps(lock) {
  const pkgs = lock.packages || {};
  const byName = new Map();
  for (const key of Object.keys(pkgs)) {
    const m = key.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/);
    if (m && !byName.has(m[1])) byName.set(m[1], pkgs[key]);
  }
  const root = pkgs[''] || {};
  const out = new Map();
  const queue = Object.keys({ ...(root.dependencies || {}), ...(root.optionalDependencies || {}) });
  while (queue.length) {
    const name = queue.pop();
    if (out.has(name)) continue;
    const entry = byName.get(name);
    if (!entry) continue;
    out.set(name, entry);
    for (const dep of Object.keys({ ...(entry.dependencies || {}), ...(entry.optionalDependencies || {}) })) {
      if (!out.has(dep)) queue.push(dep);
    }
  }
  return out;
}
let lock = {};
try { lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')); } catch { /* yok */ }
const prodDeps = walkProdDeps(lock);
const rootProd = Object.keys(lock.packages?.['']?.dependencies || {});
const missingRoot = rootProd.filter((n) => !prodDeps.has(n));
ok('üretim bağımlılık grafiği çıkarıldı', missingRoot.length === 0 && prodDeps.size >= rootProd.length,
  `${prodDeps.size} paket · eksik kök: ${missingRoot.join(',') || 'yok'}`);
const graphCopyleft = [];
for (const [name, entry] of prodDeps) {
  const lic = String(entry.license || '');
  if (COPYLEFT_RE.test(lic)) graphCopyleft.push(`${name} → ${lic}`);
}
ok('üretim bağımlılıklarında copyleft yok', graphCopyleft.length === 0, graphCopyleft.slice(0, 5).join(' | '));

// ── 3) Derlenmiş paket (varsa ve GÜNCELSE) ─────────────────────────────────
const RES = path.join(ROOT, 'dist', 'win-unpacked', 'resources');
const asarPath = path.join(RES, 'app.asar');
const pkgMtime = (() => { try { return fs.statSync(path.join(ROOT, 'package.json')).mtimeMs; } catch { return 0; } })();
const asarMtime = (() => { try { return fs.statSync(asarPath).mtimeMs; } catch { return 0; } })();
if (!fs.existsSync(asarPath)) {
  skip('derlenmiş paket taraması', 'dist/win-unpacked yok (önce paketleme)');
} else if (asarMtime < pkgMtime) {
  skip('derlenmiş paket taraması', 'paket package.json\'dan eski (yeniden paketleme gerekli)');
} else {
  let entries = [];
  try {
    entries = listPackage(asarPath).map((entry) => entry.replace(/\\/g, '/'));
  } catch { /* denetimler boş listeyle başarısız olur */ }

  ok('asar içeriği okundu', entries.length > 100, entries.length + ' girdi');
  ok('ürün lisans metni pakette', entries.includes('/LICENSE.txt'), 'LICENSE.txt asar içinde yok');
  ok('üçüncü taraf bildirimleri pakette', entries.includes('/THIRD_PARTY_NOTICES.md'),
    'THIRD_PARTY_NOTICES.md asar içinde yok');

  const manifests = entries.filter((entry) =>
    /\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(entry));
  const packagedPaths = new Set(manifests);
  const missing = rootProd.filter((name) => !packagedPaths.has('/node_modules/' + name + '/package.json'));
  ok('üretim bağımlılıkları pakette', manifests.length > 0 && missing.length === 0,
    missing.length ? 'eksik: ' + missing.join(', ') : manifests.length + ' paket');

  const copyleft = [];
  const unlicensed = [];
  for (const manifestPath of manifests) {
    const name = manifestPath.slice(1, -'/package.json'.length);
    let j;
    try {
      j = JSON.parse(extractFile(asarPath, path.normalize(manifestPath.slice(1))).toString('utf8'));
    } catch {
      unlicensed.push(name);
      continue;
    }
    const lic = typeof j.license === 'string'
      ? j.license
      : (j.license && j.license.type) || (Array.isArray(j.licenses) ? j.licenses.map((l) => l.type).join(' OR ') : '');
    if (COPYLEFT_RE.test(String(lic))) copyleft.push(`${name} → ${lic}`);
    else if (!lic) unlicensed.push(name);
  }
  ok('dağıtılan bağımlılıklarda copyleft yok', copyleft.length === 0, copyleft.slice(0, 5).join(' | '));
  ok('dağıtılan tüm bağımlılıkların lisansı okunabilir', unlicensed.length === 0, unlicensed.slice(0, 6).join(', '));

  const unpacked = path.dirname(RES);
  ok('Electron lisans dosyası exe yanında', fs.existsSync(path.join(unpacked, 'LICENSE.electron.txt')));
  ok('Chromium bildirimleri exe yanında', fs.existsSync(path.join(unpacked, 'LICENSES.chromium.html')));
}

const total = passes.length + fails.length;
if (!quiet) {
  console.log(`\nlicense-compliance: ${fails.length ? 'FAIL' : 'PASS'} · ${passes.length}/${total} iddia geçti`
    + (skips.length ? `, ${skips.length} atlandı` : ''));
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + f.detail : ''}`);
}
process.exitCode = fails.length ? 1 : 0;
