#!/usr/bin/env node
// Kod tabanı aracı denetimi (ağsız, Electron'suz).
//
// KAPSAM (B16 + B22 köprüsü):
//   · map: sıralı harita metni, dosya/simge sayısı, BÜTÇE tavanı ve `truncated`
//   · search: anlamsal eşleşme (compute total → compute_total), top_k sınırı,
//     yol öneki süzgeci, SIFIR SKORLU sonuç sızmaz
//   · symbols: ada göre tanım; bulunamazsa dürüst "yok"
//   · bilinmeyen eylem / boş sorgu → hata (çökme yok)
//   · önbellek: aynı kök aynı bundle; refresh ve invalidate tazeler
//   · YAZMA YOK: tarama çalışma alanını değiştirmez (mtime sabit)
//   · BAĞLANTI: şema tanımlı, üç modda sunulur, izin ailesi okuma,
//     yürütücüde dağıtım dalı var, plan modunda diagnostics ile AYNI davranış
//
// NEGATİF TESTLER: sıfır skorlu sonuç sızarsa, bütçe aşılırsa, araç yazma
// ailesine düşerse bu kapı kırmızıya döner.

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const RT = require(path.join(appDir, 'providers', 'repo-tools.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));
const P = require(path.join(appDir, 'providers', 'permission.js'));
const PR = require(path.join(appDir, 'providers', 'presets.js'));

const FIXTURE = path.join(appDir, 'tools', 'fixtures', 'repomap');

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. map ─────────────────────────────────────────────────────────────────

{
  const r = RT.run(FIXTURE, { action: 'map', refresh: true });
  check('map: ok', r.ok === true, JSON.stringify(r).slice(0, 120));
  check('map: eylem adı', r.action === 'map');
  check('map: dosya sayısı > 0', r.files > 0, r.files);
  check('map: simge sayısı > 0', r.symbols > 0, r.symbols);
  check('map: metin dosya adı taşır', r.text.indexOf('app.js') >= 0, r.text.slice(0, 80));
  check('map: metin simge adı taşır', r.text.indexOf('usedSymbol') >= 0, r.text.slice(0, 120));
  check('map: node_modules SIZMAZ', r.text.indexOf('node_modules') === -1, r.text.slice(0, 200));
  check('map: token tahmini > 0', r.tokens > 0, r.tokens);

  const tight = RT.run(FIXTURE, { action: 'map', budget_tokens: 200 });
  check('map: bütçe tavanı uygulanır', tight.tokens <= 200 || tight.truncated === true, `${tight.tokens} / ${tight.truncated}`);
  check('map: kırpma BİLDİRİLİR (sessiz değil)', typeof tight.truncated === 'boolean');

  const dflt = RT.run(FIXTURE, { action: 'map' });
  check('map: varsayılan bütçe sınırı', dflt.tokens <= RT.LIMITS.mapTokens + 40, dflt.tokens);
  check('map: aşırı bütçe kırpılır', RT.run(FIXTURE, { action: 'map', budget_tokens: 999999 }).tokens <= RT.LIMITS.mapTokensMax + 40);
}

// ── 2. search ──────────────────────────────────────────────────────────────

{
  const bob = RT.run(FIXTURE, { action: 'search', query: '' });
  check('search: boş sorgu reddedilir', bob.ok === false && /query/.test(bob.error), JSON.stringify(bob));

  const r = RT.run(FIXTURE, { action: 'search', query: 'compute total' });
  check('search: ok', r.ok === true);
  check('search: sonuç var', r.count > 0, r.count);
  check('search: en iyi sonuç compute_total',
    r.hits.length > 0 && r.hits[0].name === 'compute_total', JSON.stringify(r.hits[0] || {}));
  check('search: dosya yolu bildirilir', r.hits.length > 0 && /tool\.py$/.test(r.hits[0].file), r.hits.length ? r.hits[0].file : '');
  check('search: satır numarası var', r.hits.length > 0 && r.hits[0].line > 0, r.hits.length ? r.hits[0].line : '');

  const zero = r.hits.filter((h) => !(h.score > 0));
  check('search: SIFIR SKORLU sonuç sızmaz', zero.length === 0, JSON.stringify(zero));

  const one = RT.run(FIXTURE, { action: 'search', query: 'compute total', top_k: 1 });
  check('search: top_k sınırı', one.count === 1, one.count);
  check('search: aşırı top_k kırpılır', RT.run(FIXTURE, { action: 'search', query: 'compute total', top_k: 9999 }).count <= RT.LIMITS.topKMax);

  const pref = RT.run(FIXTURE, { action: 'search', query: 'compute total', path_prefix: 'go/' });
  check('search: yol öneki süzgeci', pref.hits.every((h) => String(h.file).indexOf('go/') === 0), JSON.stringify(pref.hits.map((h) => h.file)));

  const none = RT.run(FIXTURE, { action: 'search', query: 'zzzqqqxyz' });
  check('search: alakasız sorguda dürüst boş', none.ok === true && none.count === 0, none.count);
  check('search: boş sonuç metni yönlendirici', /bulunamadı/.test(RT.format(none)), RT.format(none));

  // TABAN GÜRÜLTÜSÜ: hash-vektör alakasız sorguda 0.1–0.25 skorla onlarca parça
  // döndürüyordu. Üç ayrı anlamsız sorguda da boş dönmeli.
  for (const q of ['asdfgh', 'qqqq', 'zzzqqqxyz']) {
    const g = RT.run(FIXTURE, { action: 'search', query: q });
    check(`search: gürültü sızmaz ("${q}")`, g.count === 0, JSON.stringify(g.hits.slice(0, 3)));
  }

  // Gürültü süzgeci GERÇEK sonucu yutmamalı: her anlamlı sorgu en az bir isabet
  // üretir ve ilk isabet adı sorguyla eşleşir.
  for (const [q, name] of [['used symbol', 'usedSymbol'], ['shared store', 'SharedStore'], ['max retries', 'MAX_RETRIES'], ['run', 'run']]) {
    const g = RT.run(FIXTURE, { action: 'search', query: q });
    check(`search: "${q}" → ${name}`, g.count > 0 && g.hits[0].name === name, JSON.stringify(g.hits[0] || {}));
  }
}

// ── 3. symbols ─────────────────────────────────────────────────────────────

{
  const r = RT.run(FIXTURE, { action: 'symbols', name: 'Shared' });
  check('symbols: kısmi ad eşleşir', r.ok === true && r.count === 1, JSON.stringify(r.hits));
  check('symbols: ad ve tür döner', r.hits.length > 0 && r.hits[0].name === 'SharedStore' && r.hits[0].kind === 'class', JSON.stringify(r.hits[0] || {}));
  check('symbols: dosya ve satır döner', r.hits.length > 0 && r.hits[0].file === 'app.js' && r.hits[0].line > 0);

  const none = RT.run(FIXTURE, { action: 'symbols', name: 'zzzYok' });
  check('symbols: bulunamazsa dürüst', none.ok === true && none.count === 0);
  check('symbols: bulunamadı metni', /simge yok/.test(RT.format(none)), RT.format(none));

  const bo = RT.run(FIXTURE, { action: 'symbols', name: '' });
  check('symbols: boş ad reddedilir', bo.ok === false && /name/.test(bo.error), JSON.stringify(bo));
}

// ── 4. hata yolları ────────────────────────────────────────────────────────

{
  const bad = RT.run(FIXTURE, { action: 'zzz' });
  check('eylem: bilinmeyen → ok:false', bad.ok === false);
  check('eylem: seçenekler yazılır', /map \| search \| symbols/.test(bad.error), bad.error);
  check('format: hata metni', /^codebase: /.test(RT.format(bad)), RT.format(bad));
  check('format: null güvenli', /^codebase: /.test(RT.format(null)));

  const noArgs = RT.run(FIXTURE, {});
  check('eylem: varsayılan map', noArgs.ok === true && noArgs.action === 'map', noArgs.action);

  const nil = RT.run(null, { action: 'map' });
  check('kök yoksa çökmez', typeof nil === 'object' && nil !== null, JSON.stringify(nil).slice(0, 80));
}

// ── 5. önbellek ────────────────────────────────────────────────────────────

{
  RT.invalidate();
  const a = RT.bundle(FIXTURE, { refresh: true });
  const b = RT.bundle(FIXTURE, {});
  check('önbellek: aynı kök aynı bundle', a === b);
  const c = RT.bundle(FIXTURE, { refresh: true });
  check('önbellek: refresh yeni bundle', a !== c);
  check('önbellek: invalidate düşürür',
    (() => { RT.invalidate(FIXTURE); return RT.bundle(FIXTURE, {}) !== c; })());
  check('önbellek: TTL pozitif sabit', RT.DEFAULT_TTL_MS > 0, RT.DEFAULT_TTL_MS);
}

// ── 6. salt okuma kanıtı ───────────────────────────────────────────────────

{
  const target = path.join(FIXTURE, 'app.js');
  const before = fs.statSync(target).mtimeMs;
  const sizeBefore = fs.statSync(target).size;
  RT.run(FIXTURE, { action: 'map', refresh: true });
  RT.run(FIXTURE, { action: 'search', query: 'used symbol' });
  const after = fs.statSync(target).mtimeMs;
  check('salt okuma: dosya mtime değişmedi', before === after, `${before} → ${after}`);
  check('salt okuma: dosya boyutu değişmedi', sizeBefore === fs.statSync(target).size);
}

// ── 7. bağlantı (şema + mod + izin + dağıtım) ──────────────────────────────

{
  const schemas = A.schemasForMode('build');
  const cb = schemas.find((s) => s.name === 'codebase');
  check('şema: codebase tanımlı', !!cb);
  check('şema: action zorunlu', cb && Array.isArray(cb.parameters.required) && cb.parameters.required.indexOf('action') >= 0);
  check('şema: action enum üç değer',
    cb && JSON.stringify(cb.parameters.properties.action.enum) === JSON.stringify(['map', 'search', 'symbols']),
    cb && JSON.stringify(cb.parameters.properties.action.enum));
  check('şema: açıklama okuma olduğunu söyler', cb && /Read-only/.test(cb.description), cb && cb.description.slice(-40));

  for (const m of ['plan', 'build', 'ask', 'full']) {
    check(`mod ${m}: codebase sunulur`, A.toolNamesForMode(m).indexOf('codebase') >= 0, A.toolNamesForMode(m).join(','));
    check(`mod ${m}: şema listesinde`, A.schemasForMode(m).some((s) => s.name === 'codebase'));
  }

  check('izin: okuma ailesinde', P.READ_ACTIONS.indexOf('codebase') >= 0, P.READ_ACTIONS.join(','));
  check('izin: actionForTool → read', P.actionForTool('codebase') === 'read', P.actionForTool('codebase'));
  check('izin: YAZAN ailede DEĞİL', P.WRITE_ACTIONS.indexOf('codebase') < 0, P.WRITE_ACTIONS.join(','));
  check('presets: yazan sayısı hâlâ 3', PR.writesForMode('build').length === 3, PR.writesForMode('build').join(','));

  const planCb = P.decide({ tool: 'codebase', args: { action: 'map' }, mode: 'plan', rules: P.rulesForMode('plan') });
  const planDiag = P.decide({ tool: 'diagnostics', args: {}, mode: 'plan', rules: P.rulesForMode('plan') });
  check('plan: diagnostics ile AYNI karar', planCb.effect === planDiag.effect, `${planCb.effect} / ${planDiag.effect}`);

  const src = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  check('dağıtım: case codebase var', /case 'codebase': \{/.test(src));
  check('dağıtım: repo-tools require edilir', /require\('\.\/repo-tools'\)/.test(src));
  check('dağıtım: format kullanılır', /repoTools\.format\(/.test(src));
}

// ── rapor ──────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== repotools-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
