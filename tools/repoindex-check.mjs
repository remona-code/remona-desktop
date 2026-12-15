#!/usr/bin/env node
// reMona — artımlı depo indeksi denetimi (D10, ağsız, Electron'suz).
//
// KAPSAM:
//   1) ekleme / değişiklik / silme / taşıma partileri
//   2) silinen ve taşınan yolun ESKİ SATIR döndürmemesi (findSymbol + files)
//   3) generation monotonluğu ve `stale_generation` reddi
//   4) branchSwitch: eski dala ait hiçbir satır dönmez; rebuild:false boş indeks
//   5) determinizm: artımlı sonuç == tam `scan` projeksiyonu
//   6) dokunulmayan girdilerin KİMLİKLE yeniden kullanımı (reused sayacı)
//   7) 10 bin dosyalık sentetik depoda tam kurulum / tek işlem / parti / dal
//      süreleri (deterministik içerik, geçici klasör, ağ YOK)
//
// NEGATİF TESTLER: silinen dosyanın satırını döndüren, taşımada eski yolu
// bırakan, nesli artırmayan, eski nesli reddetmeyen ya da küçük partide tam
// yeniden tarama yapan uygulama bu kapıyı DÜŞÜRÜR.
//
// Kullanım: node tools/repoindex-check.mjs

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const RM = require(path.join(appDir, 'providers', 'repo-map.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
const now = () => performance.now();
const round = (n) => Math.round(n * 100) / 100;
const pad2 = (n) => String(n).padStart(2, '0');
const median = (arr) => {
  const a = arr.slice().sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const WRITE = (root, rel, text) => {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text);
};
const DEL = (root, rel) => {
  try { fs.rmSync(path.join(root, rel)); } catch { /* yoksa yoksay */ }
};

// Tam `scan` ve snapshot AYNI projeksiyonu vermeli: yol, skor, simgeler,
// satırlar, tanıtıcı sayısı.
const proj = (files) => JSON.stringify(files.map((f) => ({
  r: f.rel,
  s: f.score,
  y: f.symbols.map((x) => [x.name, x.kind, x.line]),
  i: f.idents,
})));

const scenario = [];
const base = path.join(os.tmpdir(), 'remona-plan-D10');
fs.mkdirSync(base, { recursive: true });
const run = fs.mkdtempSync(path.join(base, 'run-'));
let bench = null;

try {
  // ── 0. yol güvenliği (saf) ───────────────────────────────────────────────
  {
    check('yol: safeRel göreli normalleştirir', RM.safeRel('./a/b.js') === 'a/b.js' && RM.safeRel('a\\b.js') === 'a/b.js', `${RM.safeRel('./a/b.js')}|${RM.safeRel('a\\b.js')}`);
    check('yol: safeRel `..` reddeder', RM.safeRel('../x.js') === '' && RM.safeRel('a/../b.js') === '', `${RM.safeRel('../x.js')}|${RM.safeRel('a/../b.js')}`);
    check('yol: safeRel mutlak reddeder', RM.safeRel('/etc/passwd') === '' && RM.safeRel('C:\\x.js') === '', `${RM.safeRel('/etc/passwd')}|${RM.safeRel('C:\\x.js')}`);
    check('yol: atlanan dizin tanınır', RM.ignoredRel('node_modules/x.js') === true && RM.ignoredRel('src/x.js') === false, `${RM.ignoredRel('node_modules/x.js')}|${RM.ignoredRel('src/x.js')}`);
  }

  // ── 1. kurulum ──────────────────────────────────────────────────────────
  const repo = path.join(run, 'repo');
  WRITE(repo, 'app.js', 'function alpha() { return 1; }\nfunction beta() { return alpha(); }\n');
  WRITE(repo, 'lib/util.js', 'function helper() { return 2; }\nclass Box {\n  get() {\n    return 3;\n  }\n}\n');
  WRITE(repo, 'volatile.js', 'function vanish() { return 9; }\n');
  WRITE(repo, 'old/moved.js', 'function mobile() { return 4; }\n');
  WRITE(repo, 'gone.js', 'function ghost() { return 5; }\n');

  const idx = RM.createIncrementalIndex(repo);
  const b1 = idx.build();
  const utilRef = idx.entry('lib/util.js');

  check('kurulum: 5 dosya', idx.stats().files === 5, idx.stats().files);
  check('kurulum: nesil 1', b1.generation === 1 && idx.generation() === 1, b1.generation);
  check('kurulum: sürüm yazılı', idx.version === RM.INDEX_VERSION && idx.stats().version === RM.INDEX_VERSION, idx.version);
  check('kurulum: simgeler çıkarıldı', idx.stats().symbols >= 8, idx.stats().symbols);
  check('kurulum: sorgular nesil taşır', idx.files().generation === 1 && idx.findSymbol('alpha').generation === 1);

  const alpha1 = idx.findSymbol('alpha');
  check('kurulum: alpha app.js:1', alpha1.results.length === 1 && alpha1.results[0].rel === 'app.js' && alpha1.results[0].line === 1, JSON.stringify(alpha1.results));

  const rend = idx.render({ budget: 100000 });
  check('render: nesil + içerik', rend.generation === 1 && rend.text.includes('app.js'), `gen=${rend.generation}`);

  // ── 2. değişiklik: eski satır dönmez ─────────────────────────────────────
  WRITE(repo, 'app.js', '// a\n// b\n// c\nfunction alpha() { return 10; }\nfunction beta() { return alpha(); }\n');
  const c1 = idx.applyBatch({ changed: ['app.js'] });

  check('değişim: nesil 2', c1.generation === 2 && idx.generation() === 2, c1.generation);
  check('değişim: bir dosya tazelendi', c1.changed === 1 && c1.reindexed === 1, JSON.stringify({ changed: c1.changed, reindexed: c1.reindexed }));
  check('değişim: 4 girdi kimlikle korundu', c1.reused === 4 && idx.entry('lib/util.js') === utilRef, `reused=${c1.reused}`);

  const alpha2 = idx.findSymbol('alpha');
  check('değişim: yeni satır 4', alpha2.results.length === 1 && alpha2.results[0].line === 4, JSON.stringify(alpha2.results));
  check('değişim: ESKİ satır 1 DÖNMEDİ', !alpha2.results.some((h) => h.rel === 'app.js' && h.line === 1), JSON.stringify(alpha2.results));

  const stale1 = idx.findSymbol('alpha', { expectedGeneration: 1 });
  check('değişim: eski nesil stale_generation', stale1.stale_generation === true && stale1.generation === 2 && stale1.expected === 1 && stale1.results.length === 0, JSON.stringify(stale1));
  check('değişim: files eski nesli reddeder', idx.files({ expectedGeneration: 1 }).stale_generation === true);
  check('değişim: render eski nesli reddeder', idx.render({ expectedGeneration: 1 }).stale_generation === true);
  scenario.push({ op: 'changed app.js', gen: c1.generation, stale: 'hayır', note: 'alpha 1→4; nesil 1 reddedildi' });

  // ── 3. değişiklikte simge silinmesi ──────────────────────────────────────
  WRITE(repo, 'volatile.js', 'function other() { return 8; }\n');
  const c2 = idx.applyBatch({ changed: ['volatile.js'] });
  check('simge silme: nesil 3', c2.generation === 3, c2.generation);
  check('simge silme: vanish satırı DÖNMEDİ', idx.findSymbol('vanish').results.length === 0, JSON.stringify(idx.findSymbol('vanish').results));
  check('simge silme: other var', idx.findSymbol('other').results.length === 1);
  scenario.push({ op: 'changed volatile.js (simge silindi)', gen: c2.generation, stale: 'hayır', note: 'vanish yok' });

  // ── 4. ekleme ───────────────────────────────────────────────────────────
  WRITE(repo, 'new.js', 'function neon() { return 7; }\n');
  const c3 = idx.applyBatch({ added: ['new.js'] });
  const neon = idx.findSymbol('neon');
  check('ekleme: nesil 4', c3.generation === 4 && c3.added === 1, JSON.stringify({ gen: c3.generation, added: c3.added }));
  check('ekleme: neon new.js:1', neon.results.length === 1 && neon.results[0].rel === 'new.js' && neon.results[0].line === 1, JSON.stringify(neon.results));
  check('ekleme: dosya listesinde', idx.files().results.includes('new.js'));
  scenario.push({ op: 'added new.js', gen: c3.generation, stale: 'hayır', note: 'neon new.js:1' });

  // ── 5. silme: tombstone, eski satır yok ─────────────────────────────────
  DEL(repo, 'gone.js');
  const c4 = idx.applyBatch({ removed: ['gone.js'] });
  check('silme: nesil 5', c4.generation === 5 && c4.removed === 1, JSON.stringify({ gen: c4.generation, removed: c4.removed }));
  check('silme: files gone.js YOK', !idx.files().results.includes('gone.js') && idx.files().count === 5, JSON.stringify(idx.files().results));
  check('silme: ghost satırı DÖNMEDİ', idx.findSymbol('ghost').results.length === 0, JSON.stringify(idx.findSymbol('ghost').results));
  check('silme: tombstone işaretli', idx.isTombstoned('gone.js') === true && idx.entry('gone.js') === null);
  check('silme: eski nesil reddedildi', idx.files({ expectedGeneration: 4 }).stale_generation === true);
  scenario.push({ op: 'removed gone.js', gen: c4.generation, stale: 'hayır', note: 'ghost yok; tombstone' });

  // ── 6. taşıma: yalnız yeni yol ──────────────────────────────────────────
  fs.mkdirSync(path.join(repo, 'new'), { recursive: true });
  fs.renameSync(path.join(repo, 'old/moved.js'), path.join(repo, 'new/moved.js'));
  const c5 = idx.applyBatch({ moved: [{ from: 'old/moved.js', to: 'new/moved.js' }] });
  const mobile = idx.findSymbol('mobile');
  check('taşıma: nesil 6', c5.generation === 6 && c5.moved === 1, JSON.stringify({ gen: c5.generation, moved: c5.moved }));
  check('taşıma: yeni yolda satır', mobile.results.length === 1 && mobile.results[0].rel === 'new/moved.js' && mobile.results[0].line === 1, JSON.stringify(mobile.results));
  check('taşıma: ESKİ yol DÖNMEDİ', !mobile.results.some((h) => h.rel === 'old/moved.js') && !idx.files().results.includes('old/moved.js'), JSON.stringify(mobile.results));
  check('taşıma: eski yol tombstone', idx.isTombstoned('old/moved.js') === true && idx.entry('old/moved.js') === null);
  check('taşıma: eski nesil reddedildi', idx.findSymbol('mobile', { expectedGeneration: 5 }).stale_generation === true);
  scenario.push({ op: 'moved old/moved.js → new/moved.js', gen: c5.generation, stale: 'hayır', note: 'yalnız yeni yol' });

  // ── 7. determinizm: artımlı == tam tarama ───────────────────────────────
  const full = RM.scan(repo);
  const snap = idx.snapshot();
  check('determinizm: artımlı == tam scan', proj(full.files) === proj(snap.map.files), `${full.files.length}/${snap.map.files.length} dosya`);
  check('determinizm: snapshot nesli taşır', snap.generation === idx.generation(), snap.generation);

  const beforeRepeat = proj(idx.snapshot().map.files);
  const c6 = idx.applyBatch({ changed: ['app.js'] });
  check('determinizm: aynı parti aynı sonuç', beforeRepeat === proj(idx.snapshot().map.files), `gen=${c6.generation}`);
  check('determinizm: nesil arttı', c6.generation === 7 && idx.generation() === 7, c6.generation);

  // ── 8. güvenlik: atlanan dizin / kök dışı / taşma ───────────────────────
  WRITE(repo, 'node_modules/x.js', 'function noise() { return 1; }\n');
  const c7 = idx.applyBatch({ added: ['node_modules/x.js'] });
  check('güvenlik: node_modules yok sayıldı', c7.generation === 8 && c7.ignored === 1 && !idx.files().results.some((r) => r.includes('node_modules')), JSON.stringify(c7));

  const c8 = idx.applyBatch({ added: ['../evil.js'], changed: ['a/../b.js'], removed: ['/abs.js'] });
  check('güvenlik: kök dışı yollar reddedildi', c8.rejected === 3 && c8.generation === 8, JSON.stringify({ rejected: c8.rejected, gen: c8.generation }));
  check('güvenlik: reddedilen parti nesil artırmaz', idx.generation() === 8);

  const c9 = idx.applyBatch({ overflow: true });
  check('taşma: tam tarama istenir', c9.ok === false && c9.full_rebuild_required === true && idx.generation() === 8, JSON.stringify(c9));

  // ── 9. yeniden ekleme: tombstone temizlenir, eski satır dönmez ──────────
  WRITE(repo, 'gone.js', 'function reborn() { return 2; }\n');
  const c10 = idx.applyBatch({ added: ['gone.js'] });
  check('geri ekleme: nesil 9', c10.generation === 9 && c10.added === 1, JSON.stringify({ gen: c10.generation, added: c10.added }));
  check('geri ekleme: tombstone temizlendi', idx.isTombstoned('gone.js') === false && idx.files().results.includes('gone.js'));
  check('geri ekleme: eski ghost DÖNMEDİ', idx.findSymbol('ghost').results.length === 0 && idx.findSymbol('reborn').results.length === 1);
  scenario.push({ op: 're-added gone.js', gen: c10.generation, stale: 'hayır', note: 'ghost yok; reborn var' });

  // ── 10. dal değişimi: tam geçersiz kılma ────────────────────────────────
  const beforeBranch = idx.generation();
  WRITE(repo, 'app.js', 'function alpha() { return 99; }\nfunction branchOnly() { return 1; }\n');
  DEL(repo, 'new/moved.js');
  const br = idx.branchSwitch({ from: 'main', to: 'feature', generation: 42 });

  check('dal: nesil 42', br.generation === 42 && idx.generation() === 42, br.generation);
  check('dal: yeniden kuruldu', br.rebuilt === true && idx.stats().files === 5, `${idx.stats().files} dosya`);
  check('dal: branch etiketi', idx.stats().branch.from === 'main' && idx.stats().branch.to === 'feature', JSON.stringify(idx.stats().branch));

  const alphaB = idx.findSymbol('alpha');
  check('dal: yeni satır 1', alphaB.results.length === 1 && alphaB.results[0].line === 1, JSON.stringify(alphaB.results));
  check('dal: ESKİ satır 4 DÖNMEDİ', !alphaB.results.some((h) => h.rel === 'app.js' && h.line === 4), JSON.stringify(alphaB.results));
  check('dal: eski dala özgü mobile YOK', idx.findSymbol('mobile').results.length === 0 && !idx.files().results.includes('new/moved.js'));
  check('dal: eski nesil reddedildi', idx.findSymbol('alpha', { expectedGeneration: beforeBranch }).stale_generation === true);
  check('dal: artımlı == tam scan', proj(RM.scan(repo).files) === proj(idx.snapshot().map.files));
  scenario.push({ op: 'branchSwitch main → feature', gen: br.generation, stale: 'hayır', note: 'alpha 4→1; mobile yok' });

  const br2 = idx.branchSwitch({ from: 'feature', to: 'main', rebuild: false, generation: 41 });
  check('dal: rebuild:false boş indeks', br2.rebuilt === false && br2.generation === 43 && idx.stats().files === 0, JSON.stringify({ gen: br2.generation, files: idx.stats().files }));
  check('dal: boş indeks eski satır döndürmez', idx.findSymbol('alpha').results.length === 0 && idx.files().count === 0);
  const b2 = idx.build();
  check('dal: build nesli artırır', b2.generation === 44 && idx.stats().files === 5, `${b2.generation} / ${idx.stats().files} dosya`);
  scenario.push({ op: 'branchSwitch rebuild:false', gen: br2.generation, stale: 'hayır', note: 'indeks boş' });

  // ── 11. 10 bin dosyalık sentetik depo ───────────────────────────────────
  const repo10k = path.join(run, 'repo10k');
  const COUNT = 10000;
  const DIRS = 100;
  const PER = 100;
  const fileContent = (k) => [
    `// dosya ${k}`,
    `function fn_${k}(x) {`,
    `  return x + ${k % 97};`,
    '}',
    `class C_${k} {`,
    '  m() {',
    `    return ${k % 31};`,
    '  }',
    '}',
    `const K_${k} = ${k % 17};`,
    '',
  ].join('\n');

  const setup0 = now();
  for (let d = 0; d < DIRS; d += 1) {
    const dir = path.join(repo10k, `d${pad2(d)}`);
    fs.mkdirSync(dir, { recursive: true });
    for (let f = 0; f < PER; f += 1) {
      fs.writeFileSync(path.join(dir, `f${pad2(f)}.js`), fileContent(d * PER + f));
    }
  }
  const setupMs = now() - setup0;

  const idx10k = RM.createIncrementalIndex(repo10k, {
    limits: { maxFiles: COUNT + 1000, maxTotalBytes: 64 * 1024 * 1024 },
  });
  const build0 = now();
  const buildRes = idx10k.build();
  const buildMs = now() - build0;

  check('10k: tam kurulum 10000 dosya', idx10k.stats().files === COUNT && buildRes.files === COUNT, idx10k.stats().files);
  check('10k: tam kurulum ≤ 15000 ms', buildMs <= 15000, `${round(buildMs)} ms`);

  const untouchedRef = idx10k.entry('d50/f50.js');

  // Tek dosya değişim: 5 örnek, medyan.
  const changeTimes = [];
  let lastChange = null;
  for (let k = 0; k < 5; k += 1) {
    const rel = `d10/f${pad2(k)}.js`;
    WRITE(repo10k, rel, `${fileContent(1000 + k)}function chg_${k}() { return ${k}; }\n`);
    const t = now();
    lastChange = idx10k.applyBatch({ changed: [rel] });
    changeTimes.push(now() - t);
  }
  const singleChangeMs = median(changeTimes);

  check('10k: tek değişim nesli artırır', lastChange.generation === buildRes.generation + 5, lastChange.generation);
  check('10k: tek değişim dokunulmayanları korur', lastChange.reused === COUNT - 1, `reused=${lastChange.reused}`);
  check('10k: tek değişim kimliği korur', idx10k.entry('d50/f50.js') === untouchedRef);
  check('10k: tek değişim medyanı ≤ 250 ms', singleChangeMs <= 250, `${round(singleChangeMs)} ms`);

  // Tek dosya ekleme.
  const addRel = 'd10/extra-add.js';
  WRITE(repo10k, addRel, 'function extraAdd() { return 1; }\n');
  const add0 = now();
  const addRes = idx10k.applyBatch({ added: [addRel] });
  const addMs = now() - add0;
  check('10k: tek ekleme', addRes.added === 1 && idx10k.stats().files === COUNT + 1, `${addRes.added}/${idx10k.stats().files}`);
  check('10k: tek ekleme ≤ 250 ms', addMs <= 250, `${round(addMs)} ms`);

  // Tek dosya silme.
  const remRel = 'd11/f00.js';
  DEL(repo10k, remRel);
  const rem0 = now();
  const remRes = idx10k.applyBatch({ removed: [remRel] });
  const remMs = now() - rem0;
  check('10k: tek silme', remRes.removed === 1 && idx10k.stats().files === COUNT, `${remRes.removed}/${idx10k.stats().files}`);
  check('10k: tek silme ≤ 250 ms', remMs <= 250, `${round(remMs)} ms`);

  // 5 dosyalık parti: 3 örnek, medyan. Ölçü: parti ≤ 5× tek dosya medyanı
  // (25 ms taban, kronometre gürültüsüne karşı belgelenmiş taban).
  const batchTimes = [];
  for (let b = 0; b < 3; b += 1) {
    const rels = [];
    for (let k = 0; k < 5; k += 1) {
      const rel = `d12/f${b}${k}.js`;
      WRITE(repo10k, rel, `${fileContent(2000 + b * 10 + k)}function batch_${b}_${k}() { return ${k}; }\n`);
      rels.push(rel);
    }
    const t = now();
    idx10k.applyBatch({ changed: rels });
    batchTimes.push(now() - t);
  }
  const batchMs = median(batchTimes);
  const ratio = singleChangeMs > 0 ? batchMs / singleChangeMs : 0;
  const batchBudget = Math.max(singleChangeMs * 5, 25);
  check('10k: 5 dosyalık parti ≤ 5× tek dosya medyanı', batchMs <= batchBudget, `${round(batchMs)} ≤ ${round(batchBudget)} ms (${round(ratio)}×)`);
  check('10k: parti tam kurulumdan ucuz', batchMs < buildMs, `${round(batchMs)} < ${round(buildMs)} ms`);

  // Dal değişimi: dosya içeriği değişir + bir dosya silinir; nesil sıçrar.
  const preBranch = idx10k.generation();
  const fn0Before = idx10k.findSymbol('fn_0');
  check('10k: dal öncesi fn_0 var', fn0Before.results.length === 1 && fn0Before.results[0].rel === 'd00/f00.js' && fn0Before.results[0].line === 2, JSON.stringify(fn0Before.results));

  WRITE(repo10k, 'd00/f00.js', 'function branchOnly() { return 7; }\nfunction branchHelper() { return branchOnly(); }\n');
  DEL(repo10k, 'd99/f99.js');
  const branch0 = now();
  const br10 = idx10k.branchSwitch({ from: 'main', to: 'feature', generation: 500000 });
  const branchMs = now() - branch0;

  check('10k: dal nesli sıçratır', br10.generation === 500000 && idx10k.generation() === 500000, br10.generation);
  check('10k: dal yeniden kurulumu 9999 dosya', idx10k.stats().files === COUNT - 1, idx10k.stats().files);

  const fn0After = idx10k.findSymbol('fn_0');
  check('10k: dal ESKİ satırı DÖNMEDİ', fn0After.results.length === 0 && !fn0After.results.some((h) => h.rel === 'd00/f00.js' && h.line === 2), JSON.stringify(fn0After.results));
  const brOnly = idx10k.findSymbol('branchOnly');
  check('10k: dal yeni satırı döndürür', brOnly.results.length === 1 && brOnly.results[0].rel === 'd00/f00.js' && brOnly.results[0].line === 1, JSON.stringify(brOnly.results));
  check('10k: dal silinen dosyayı döndürmez', idx10k.findSymbol('fn_9999').results.length === 0 && !idx10k.files().results.includes('d99/f99.js'));
  check('10k: dal eski nesli reddeder', idx10k.findSymbol('fn_0', { expectedGeneration: preBranch }).stale_generation === true);
  check('10k: dal süresi ≤ 20000 ms', branchMs <= 20000, `${round(branchMs)} ms`);

  bench = {
    setupMs, buildMs, singleChangeMs, addMs, remMs, batchMs, branchMs, ratio,
    changeTimes, batchTimes,
  };
} finally {
  try { fs.rmSync(run, { recursive: true, force: true }); } catch { /* yoksay */ }
  try { fs.rmdirSync(base); } catch { /* doluysa kalsın */ }
}

// ── rapor ──────────────────────────────────────────────────────────────────
let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}

// Senaryo tablosu: her işlemden sonra nesil ve eski satır döndü mü?
console.log('\n── senaryo tablosu (D10) ──');
console.log('işlem                                    nesil   eski satır döndü?   not');
for (const s of scenario) {
  const op = s.op.padEnd(40);
  const gen = String(s.gen).padStart(5);
  console.log(`${op} ${gen}   ${s.stale.padEnd(19)} ${s.note}`);
}

// 10k ölçüm tablosu.
if (bench) {
  console.log('\n── 10 bin dosya ölçümü (ms) ──');
  console.log(`kurulum (10k dosya yazımı)      ${String(round(bench.setupMs)).padStart(10)}`);
  console.log(`tam kurulum                     ${String(round(bench.buildMs)).padStart(10)}`);
  console.log(`tek dosya değişim (medyan 5)    ${String(round(bench.singleChangeMs)).padStart(10)}   [${bench.changeTimes.map(round).join(', ')}]`);
  console.log(`tek dosya ekleme                ${String(round(bench.addMs)).padStart(10)}`);
  console.log(`tek dosya silme                 ${String(round(bench.remMs)).padStart(10)}`);
  console.log(`5 dosyalık parti (medyan 3)     ${String(round(bench.batchMs)).padStart(10)}   [${bench.batchTimes.map(round).join(', ')}] (${round(bench.ratio)}× tek dosya)`);
  console.log(`dal değişimi (tam yeniden)      ${String(round(bench.branchMs)).padStart(10)}`);
}

console.log(`\n=== repoindex-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
