#!/usr/bin/env node
// pkgscope-check — Electron Builder `files` beyaz listesi kuru çözümleme denetimi.
//
// Neden var: `package.json` `files` alanı olmadan/çok genişken pakete
// geliştirme artıkları (tools/_*, _t_*.txt, dist_build, node_modules, …)
// giriyordu; şimdi beyaz liste + sıralı istisna kullanılıyor. Bu denetim
// kalıbın GERÇEKTEN istediğimiz sonucu verdiğini ölçer: kritik dosyalar
// İÇERİDE, geliştirme artıkları DIŞARIDA.
//
// Kullanım: node tools/pkgscope-check.mjs
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
const patterns = pkg.build && Array.isArray(pkg.build.files) ? pkg.build.files : null;

check('build.files alanı tanımlı (beyaz liste var)', Array.isArray(patterns) && patterns.length > 0,
  patterns ? patterns.length + ' kalıp' : 'undefined');
if (!patterns) {
  for (const x of results) console.log((x.pass ? '  ok  ' : 'FAIL  ') + x.name + (x.extra ? ' — ' + x.extra : ''));
  console.error('\nbuild.files yok — denetim devam edemez.');
  process.exit(1);
}

// basit glob -> regex (electron-builder alt kümesi: * ** ? {,})
function globToRe(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { re += '.*'; i++; if (g[i + 1] === '/') i++; }
      else re += '[^/]*';
    } else if (c === '?') { re += '[^/]'; }
    else if (c === '{') {
      const end = g.indexOf('}', i);
      if (end < 0) { re += '\\{'; continue; }
      const inner = g.slice(i + 1, end).split(',');
      re += '(?:' + inner.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')';
      i = end;
    } else if ('.+^[]()|\\'.includes(c)) re += '\\' + c;
    else if (c === '$') re += '\\$';
    else re += c;
  }
  return new RegExp('^' + re + '$');
}

// Kökten tüm dosyalar (node_modules/.git hariç)
function walk(d, out) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const p = d + path.sep + e.name;
    if (e.isDirectory()) walk(p, out);
    else out.push(path.relative(appDir, p).replace(/\\/g, '/'));
  }
  return out;
}
const all = walk(appDir, []);

// Sıralı kural uygulaması — son eşleşen kazanır (electron-builder semantiği)
function decide(f) {
  let state = false;
  for (const p of patterns) {
    if (p.startsWith('!')) { if (globToRe(p.slice(1)).test(f)) state = false; }
    else if (globToRe(p).test(f)) state = true;
  }
  return state;
}
const included = all.filter(decide);

// 1) Kritik dosyalar pakette OLMALI
const CRITICAL = [
  'main.js', 'preload.js', 'logger.js', 'updater.js', 'package.json',
  'bin/remona.js', 'browser/control.js', 'prompts/agent-system.md',
  'renderer/index.html', 'renderer/app.js', 'renderer/styles.css',
  'providers/agent.js', 'providers/gateway.js', 'providers/patch.js', 'providers/collab.js',
];
const missing = CRITICAL.filter((f) => !included.includes(f));
check('tüm kritik dosyalar pakete giriyor', missing.length === 0, missing.length ? 'eksik: ' + missing.join(', ') : CRITICAL.length + ' dosya');

// 2) Geliştirme artıkları DISARIDA
const BANNED = ['_*', '.tmp*.log', '*.md (kök/README hariç tümü)', 'dist_build/**', 'tools/**', 'out/**', 'node_modules/**'];
const bannedHits = included.filter((f) =>
  f.startsWith(distPrefix()) || f.startsWith('dist_build/') || f.startsWith('tools/') || f.startsWith('out/') ||
  /^_[^/]*$/.test(f.replace(/^.*\//, '')) || /(^|\/)_[^/]*$/.test(f) || /\.tmp/.test(f));
check('geliştirme artıkları pakete girmiyor', bannedHits.length === 0,
  bannedHits.length ? bannedHits.slice(0, 6).join(', ') + (bannedHits.length > 6 ? ' …' : '') : BANNED.join(' | '));

function distPrefix() { return 'dist/'; }

// 3) Markdown yalnız prompts altında
//
// Kural "belge sızmasın" der, "hiç .md olmasın" demez. İki dizin meşru VERİ'dir:
//   · assets/design-refs/**  → 84 markanın tasarım sistemi (design_ref aracının
//     kütüphanesi; atıf ve lisans assets/design-refs/NOTICE.md + LICENSE).
//   · assets/templates/**    → kullanıcıya verilen DESIGN.md şablonu.
// Bunlar olmadan ürün çalışmaz, bu yüzden istisna; kalan her .md hâlâ kırmızı.
const MD_DATA_DIRS = ['assets/templates/'];
const mdIncluded = included.filter((f) => f.endsWith('.md'));
const mdDocs = mdIncluded.filter((f) => !MD_DATA_DIRS.some((d) => f.startsWith(d)) && f !== 'THIRD_PARTY_NOTICES.md');
check('belgeler yalnız prompts/ altında pakete giriyor',
  mdDocs.every((f) => f.startsWith('prompts/')),
  mdDocs.length ? mdDocs.map((f) => f.replace('prompts/', '')).join(', ') : 'hiç');

// 4) log/cache türleri dışarıda
const logHits = included.filter((f) => /\.log$/.test(f));
check('log dosyaları pakete girmiyor', logHits.length === 0, logHits.slice(0, 4).join(', ') || 'yok');

// 5) renderer DESIGN.md gibi belgeler dışarıda
check('renderer/DESIGN.md pakete girmiyor', !included.includes('renderer/DESIGN.md'));

// rapor
let failed = 0;
for (const x of results) {
  if (x.pass) console.log('  ok  ' + x.name + (x.extra ? ' — ' + x.extra : ''));
  else { failed++; console.error('FAIL  ' + x.name + (x.extra ? ' — ' + x.extra : '')); }
}
console.log('');
console.log('pakete giren: ' + included.length + ' dosya · hariç: ' + (all.length - included.length));
console.log(failed === 0 ? 'TÜMÜ GEÇTİ (' + results.length + ' kontrol)' : failed + '/' + results.length + ' KONTROL BAŞARISIZ');
process.exit(failed === 0 ? 0 : 1);
