#!/usr/bin/env node
// Depo haritası (repo map) denetimi (ağsız, Electron'suz).
//
// KAPSAM (B16):
//   · dil tanıma (uzantı → dil) ve atlanan dizinler
//   · dil başına simge çıkarma (js/ts, py, go, rs, md) + satır numarası
//   · bilinmeyen dil → simge YOK (uydurma yok)
//   · tarama determinizmi (aynı ağaç → aynı harita)
//   · referans ağırlığı: KULLANILAN simgenin dosyası, kullanılmayanın önünde
//   · bütçe kırpması: sessiz kırpma yok, `truncated` bildirilir
//   · tavanlar: boyut tavanı aşan dosya simge üretmez
//   · findSymbol / repoMapBlock sözleşmeleri
//
// NEGATİF TESTLER: her "yapmamalı" kuralı ayrı sınanır.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const R = require(path.join(appDir, 'providers', 'repo-map.js'));

const FIXTURE = path.join(appDir, 'tools', 'fixtures', 'repomap');

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. dil tanıma ──────────────────────────────────────────────────────────

check('dil: .js → js', R.langOf('a/b/x.js') === 'js', R.langOf('a/b/x.js'));
check('dil: .mjs → js', R.langOf('x.mjs') === 'js', R.langOf('x.mjs'));
check('dil: .ts → ts', R.langOf('x.ts') === 'ts', R.langOf('x.ts'));
check('dil: .tsx → ts', R.langOf('x.tsx') === 'ts', R.langOf('x.tsx'));
check('dil: .py → py', R.langOf('x.py') === 'py');
check('dil: .go → go', R.langOf('x.go') === 'go');
check('dil: .rs → rs', R.langOf('x.rs') === 'rs');
check('dil: .md → md', R.langOf('x.md') === 'md');
check('dil: bilinmeyen → null', R.langOf('x.weird') === null, R.langOf('x.weird'));

// ── 2. atlanan dizinler ────────────────────────────────────────────────────

check('dizin: node_modules atlanır', R.shouldSkipDir('node_modules') === true);
check('dizin: .git atlanır', R.shouldSkipDir('.git') === true);
check('dizin: dist atlanır', R.shouldSkipDir('dist') === true);
check('dizin: src ATLANMAZ', R.shouldSkipDir('src') === false);

// ── 3. JS simgeleri ────────────────────────────────────────────────────────

{
  const text = [
    "'use strict';",
    'function alpha(a) {',
    '  return a;',
    '}',
    'class Beta {',
    '  gamma() {',
    '    return 1;',
    '  }',
    '}',
    'const delta = (x) => x;',
    'export const EPS = 1e-6;',
  ].join('\n');
  const syms = R.extractSymbols(text, 'js');
  const names = syms.map((s) => s.name);
  const byName = Object.fromEntries(syms.map((s) => [s.name, s]));

  check('js: function bulunur', names.includes('alpha'), names.join(','));
  check('js: class bulunur', names.includes('Beta'), names.join(','));
  check('js: const ok fonksiyonu fn sayılır', byName.delta && byName.delta.kind === 'fn', byName.delta && byName.delta.kind);
  check('js: const sabit const sayılır', byName.EPS && byName.EPS.kind === 'const', byName.EPS && byName.EPS.kind);
  check('js: satır numarası doğru (alpha=2)', byName.alpha && byName.alpha.line === 2, byName.alpha && byName.alpha.line);
  check('js: metot yakalanır', names.includes('gamma'), names.join(','));
  check('js: `use strict` simge değil', !names.includes('strict'), names.join(','));
}

// ── 4. Python simgeleri ────────────────────────────────────────────────────

{
  const syms = R.extractSymbols(['MAX_N = 5', 'def work(x):', '    return x', 'class Box:', '    pass'].join('\n'), 'py');
  const names = syms.map((s) => s.name);
  check('py: def bulunur', names.includes('work'), names.join(','));
  check('py: class bulunur', names.includes('Box'), names.join(','));
  check('py: BÜYÜK sabit bulunur', names.includes('MAX_N'), names.join(','));
}

// ── 5. Go / Rust simgeleri ─────────────────────────────────────────────────

{
  const g = R.extractSymbols(['package p', 'func Do(a int) int {', '}', 'type S struct {', '}'].join('\n'), 'go');
  const gn = g.map((s) => s.name);
  check('go: func bulunur', gn.includes('Do'), gn.join(','));
  check('go: type bulunur', gn.includes('S'), gn.join(','));

  const r = R.extractSymbols(['pub fn go_fast() {', '}', 'struct Thing {', '}'].join('\n'), 'rs');
  const rn = r.map((s) => s.name);
  check('rs: pub fn bulunur', rn.includes('go_fast'), rn.join(','));
  check('rs: struct bulunur', rn.includes('Thing'), rn.join(','));
}

// ── 6. Markdown başlıkları ─────────────────────────────────────────────────

{
  const syms = R.extractSymbols(['# Başlık', '', 'gövde', '## Alt Bölüm'].join('\n'), 'md');
  check('md: 2 başlık', syms.length === 2, syms.length);
  check('md: ad doğru', syms[0].name === 'Başlık', syms[0] && syms[0].name);
  check('md: tür h', syms[0].kind === 'h', syms[0] && syms[0].kind);
  check('md: işaret §', R.KIND_MARK.h === '§', R.KIND_MARK.h);
}

// ── 7. bilinmeyen dil → simge yok ──────────────────────────────────────────

check('bilinmeyen dil: boş dizi', Array.isArray(R.extractSymbols('function x() {}', 'klingon')) && R.extractSymbols('function x() {}', 'klingon').length === 0);
check('boş metin: boş dizi', R.extractSymbols('', 'js').length === 0);
check('null metin: boş dizi', R.extractSymbols(null, 'js').length === 0);

// ── 8. walk: node_modules taranmaz ─────────────────────────────────────────

{
  const { files } = R.walk(FIXTURE);
  const rels = files.map((f) => f.rel);
  check('walk: fixture dosyaları var', rels.length >= 5, rels.length);
  check('walk: node_modules YOK', !rels.some((r) => r.includes('node_modules')), rels.join(','));
  check('walk: yol ayırıcı /', rels.every((r) => !r.includes('\\')), rels.join(','));
  check('walk: app.js bulundu', rels.includes('app.js'), rels.join(','));
  check('walk: lib/use.js bulundu', rels.includes('lib/use.js'), rels.join(','));
}

// ── 9. scan: referans ağırlığı ─────────────────────────────────────────────

const map = R.scan(FIXTURE);
{
  const byRel = Object.fromEntries(map.files.map((f) => [f.rel, f]));
  check('scan: usedSymbol 2 dosyada', (map.refs.get('usedSymbol') || 0) === 2, map.refs.get('usedSymbol'));
  check('scan: SharedStore 2 dosyada', (map.refs.get('SharedStore') || 0) === 2, map.refs.get('SharedStore'));
  check('scan: neverUsedAnywhere 1 dosyada', (map.refs.get('neverUsedAnywhere') || 0) === 1, map.refs.get('neverUsedAnywhere'));
  check('scan: app.js skoru > unused.js', byRel['app.js'].score > byRel['lib/unused.js'].score,
    `${byRel['app.js'].score} vs ${byRel['lib/unused.js'].score}`);
  check('scan: unused.js skoru <= 0', byRel['lib/unused.js'].score <= 0, byRel['lib/unused.js'].score);
  check('scan: py simgesi var', (byRel['py/tool.py'].symbols || []).some((s) => s.name === 'compute_total'));
  check('scan: go simgesi var', (byRel['go/server.go'].symbols || []).some((s) => s.name === 'Handler'));
  check('scan: node_modules simgesi YOK', !map.files.some((f) => f.rel.includes('node_modules')));
  check('scan: idents sayıya indirildi', typeof byRel['app.js'].idents === 'number', typeof byRel['app.js'].idents);
}

// ── 10. determinizm ────────────────────────────────────────────────────────

{
  const a = R.scan(FIXTURE);
  const proj = (m) => JSON.stringify(m.files.map((f) => ({ r: f.rel, s: f.score, y: f.symbols.map((x) => [x.name, x.kind, x.line]) })));
  check('determinizm: iki tarama aynı', proj(map) === proj(a));
}

// ── 11. bütçe kırpması ─────────────────────────────────────────────────────

{
  const small = R.render(map, { budget: 20 });
  check('bütçe: küçük bütçe kırpar', small.truncated === true, JSON.stringify({ inc: small.included, total: small.total }));
  check('bütçe: küçük bütçe az dosya alır', small.included < small.total, `${small.included}/${small.total}`);

  const big = R.render(map, { budget: 100000 });
  check('bütçe: büyük bütçe hepsini alır', big.included === big.total, `${big.included}/${big.total}`);
  check('bütçe: büyük bütçe kırpmaz', big.truncated === false, big.truncated);
  check('bütçe: token > 0', big.tokens > 0, big.tokens);
  check('bütçe: metin boş değil', big.text.length > 0);
}

// ── 12. sıralama: en yüksek skor önce ──────────────────────────────────────

{
  const r = R.render(map, { budget: 100000 });
  const first = r.text.split('\n')[0];
  check('sıra: ilk dosya en yüksek skorlu', first.startsWith('app.js'), first);
}

// ── 13. findSymbol ─────────────────────────────────────────────────────────

{
  const hits = R.findSymbol(map, 'handler');
  check('findSymbol: büyük/küçük harf duyarsız', hits.length === 1 && hits[0].name === 'Handler', JSON.stringify(hits));
  check('findSymbol: yol doğru', hits[0] && hits[0].rel === 'go/server.go', hits[0] && hits[0].rel);
  check('findSymbol: boş sorgu → boş', R.findSymbol(map, '').length === 0);
  check('findSymbol: yok → boş', R.findSymbol(map, 'zzzYokBoyle').length === 0);
}

// ── 14. repoMapBlock ───────────────────────────────────────────────────────

{
  const empty = { files: [], stats: {} };
  check('blok: boş harita → boş metin', R.repoMapBlock(empty) === '', JSON.stringify(R.repoMapBlock(empty)));
  const blk = R.repoMapBlock(map, { budget: 100000 });
  check('blok: başlık var', blk.includes('## Depo haritası'), blk.slice(0, 40));
  check('blok: dosya adı var', blk.includes('app.js'));
}

// ── 15. tavanlar ───────────────────────────────────────────────────────────

{
  const { files, stats } = R.walk(FIXTURE, { limits: { maxFileBytes: 100 } });
  const rels = files.map((f) => f.rel);
  check('tavan: 100B üstü dosya listeye girmez', !rels.includes('app.js'), rels.join(','));
  check('tavan: tooBig sayılır', stats.tooBig > 0, stats.tooBig);
}

// ── 16. simge türü işaretleri tam ──────────────────────────────────────────

{
  const kinds = new Set();
  for (const f of map.files) for (const s of f.symbols || []) kinds.add(s.kind);
  const missing = [...kinds].filter((k) => !R.KIND_MARK[k]);
  check('işaret: her simge türünün işareti var', missing.length === 0, missing.join(','));
}

// ── rapor ──────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log(`\n=== repomap-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
