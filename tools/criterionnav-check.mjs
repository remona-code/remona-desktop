#!/usr/bin/env node
// C04 KAPISI — "İstenenden farka geçiş ekle" (Electron'suz, ağsız, çevrimdışı).
//
// NE ÖLÇER:
// 1. ÇÖZÜMLEYİCİ (providers/criterion-targets.js) geçici çalışma alanlarında
//    gerçek dosyalarla sınanır:
//      · değişen dosya → doğru dosya/satır (edit_file, write_file, patch),
//      · SİLİNEN satır → satır + koşu ÖNCESİ içerik (snapshot dosyasından),
//      · belirsiz eşleme → null + neden (satır uydurulmaz),
//      · eksik test dosyası → null + neden.
// 2. İKİ ETKİLEŞİM YOLU yapısal olarak ölçülür: madde satırı <button> →
//    panelde TAM İKİ hedef yuvası ("Kod satırı", "Test") → hedef tıklaması
//    mevcut düzenleyici yüzeyini satırda açar; silinen satır salt okunur eski
//    sürümü açar.
// 3. KLAVYE: düğmeler native (Tab/Enter/Space), aria-expanded/aria-controls,
//    Esc açık hedef panelini kapatır, odak halkası CSS'te görünür.
// 4. SÖZLÜK: bütün yeni metinler en--dynamic.js'te; Türkçe harf sızıntısı yok.
//
// Kullanım: node tools/criterionnav-check.mjs [--quiet]

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const T = require(path.join(ROOT, 'providers', 'criterion-targets.js'));
const appSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'styles.css'), 'utf8');

const quiet = process.argv.includes('--quiet');
let pass = 0;
const fails = [];
function check(label, cond, detail) {
  if (cond) {
    pass += 1;
    if (!quiet) console.log('PASS ' + label);
    return;
  }
  fails.push(label);
  console.log('FAIL ' + label + (detail === undefined ? '' : ' — ' + String(detail)));
}

// Senaryo tablosu: final raporda "ölçüt → kaynak → test → eski sürüm" olarak
// basılır. Her satır bir DAVRANIŞ iddiasıdır.
const scenarios = [];
function scenario(name, item) {
  scenarios.push({ name, item });
}

const tmpRoots = [];
function workspace(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-c04-' + tag + '-'));
  tmpRoots.push(dir);
  return dir;
}
function writeFile(ws, rel, content) {
  const abs = path.join(ws, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return abs;
}
function writeSnapshot(ws, chatId, runId, files) {
  return writeFile(ws, path.join('.remona', 'snapshots', chatId, runId + '.json'), JSON.stringify({
    version: 1, chatId, turnId: runId, at: 0, files,
  }));
}
function lineOf(text, needle) {
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i += 1) if (lines[i].indexOf(needle) >= 0) return i + 1;
  return 0;
}
function criterion(over) {
  return Object.assign({
    criterionId: 'K1',
    required: true,
    kind: 'hidden-test',
    testRef: 'tests/k1.test.js::bos-girdi',
    reviewer: 'kalite',
    version: 1,
    text: '',
  }, over || {});
}
function reportOf(list) {
  return {
    criteria: list,
    report: {
      criteriaVersion: 'cv1-test',
      items: list.map((c) => ({ criterionId: c.criterionId, status: 'satisfied' })),
    },
  };
}
function tool(over) {
  return Object.assign({ kind: 'tool', id: 't1', name: 'edit_file', status: 'ok', args: {} }, over || {});
}

// ── 1) değişen dosya → doğru dosya/satır ───────────────────────────────────
{
  const ws = workspace('changed');
  const before = '// a\nconst x = 1;\nconst y = 2;\n';
  const after = '// a\nconst x = 1;\nconst y = 2; // fixed\n';
  writeFile(ws, 'src/a.js', after);
  writeFile(ws, 'tests/k1.test.js', '// test\n\ntest("bos-girdi", () => { expect(1).toBe(1); });\n');
  const run = {
    timeline: [tool({
      name: 'edit_file',
      args: { path: 'src/a.js', old_string: 'const y = 2;', new_string: 'const y = 2; // fixed' },
    })],
    criteriaScope: { sourcePaths: ['src/a.js'], testPaths: ['tests/k1.test.js'] },
    filesChanged: ['src/a.js'],
  };
  const out = T.targetsFor({ report: reportOf([criterion({ text: 'src/a.js' })]), run, workspace: ws });
  const it = out.criteria[0];
  check('değişen dosya: kaynak dosya src/a.js', it && it.source && it.source.file === 'src/a.js', JSON.stringify(it && it.source));
  check('değişen dosya: satır gerçek değişen satır (3)', it && it.source && it.source.line === lineOf(after, 'fixed'), String(it && it.source && it.source.line));
  check('değişen dosya: snippet değişen satırı taşır', it && it.source && /fixed/.test(it.source.snippet), it && it.source && it.source.snippet);
  check('değişen dosya: test dosyası/satırı çözüldü', it && it.test && it.test.file === 'tests/k1.test.js' && it.test.line === 3, JSON.stringify(it && it.test));
  check('değişen dosya: eski sürüm yok (silme değil)', it && it.oldVersion === null);
  check('değişen dosya: eksik neden yok', it && it.missing.length === 0, JSON.stringify(it && it.missing));
  scenario('değişen dosya', it);
}

// ── 2) SİLİNEN satır → eski sürüm snaphot'tan (dosyadan türetilen yol) ─────
{
  const ws = workspace('deleted');
  const before = '// a\nconst x = 1;\nconst legacy = true;\nconst y = 2;\n';
  const after = '// a\nconst x = 1;\nconst y = 2;\n';
  writeFile(ws, 'src/a.js', after);
  writeFile(ws, 'tests/k1.test.js', 'test("bos-girdi", () => {});\n');
  writeSnapshot(ws, 'chat1', 'run1', { 'src/a.js': before });
  const run = {
    timeline: [tool({
      name: 'edit_file',
      args: { path: 'src/a.js', old_string: 'const legacy = true;\n', new_string: '' },
    })],
    chatId: 'chat1',
    runId: 'run1',
    criteriaScope: { sourcePaths: ['src/a.js'], testPaths: ['tests/k1.test.js'] },
  };
  const out = T.targetsFor({ report: reportOf([criterion({ text: 'src/a.js' })]), run, workspace: ws });
  const it = out.criteria[0];
  const oldLine = lineOf(before, 'legacy');
  check('silinen satır: kaynak satır ESKİ dosyadaki silme hunk\'ı', it && it.source && it.source.line === oldLine, String(it && it.source && it.source.line) + ' ≠ ' + oldLine);
  check('silinen satır: source.deleted=true', it && it.source && it.source.deleted === true);
  check('silinen satır: oldVersion dosyası aynı', it && it.oldVersion && it.oldVersion.file === 'src/a.js');
  check('silinen satır: oldVersion içeriği snapshot ile BİREBİR', it && it.oldVersion && it.oldVersion.content === before, it && it.oldVersion ? it.oldVersion.content.slice(0, 60) : 'yok');
  check('silinen satır: snapshot yolu .remona/snapshots/chat1/run1.json', T.snapshotPathOf(ws, 'chat1', 'run1').indexOf('/.remona/snapshots/chat1/run1.json') > 0);
  scenario('silinen satır', it);
}

// ── 3) patch silme hunk'ı → eski sürüm ────────────────────────────────────
{
  const ws = workspace('patch');
  const before = '// a\nconst x = 1;\nconst legacy = true;\nconst y = 2;\n';
  const after = '// a\nconst x = 1;\nconst y = 2;\n';
  writeFile(ws, 'src/a.js', after);
  writeFile(ws, 'tests/k1.test.js', 'test("bos-girdi", () => {});\n');
  writeSnapshot(ws, 'chat1', 'run2', { 'src/a.js': before });
  const patchText = '*** Begin Patch\n*** Update File: src/a.js\n@@\n const x = 1;\n-const legacy = true;\n const y = 2;\n*** End Patch\n';
  const run = {
    timeline: [tool({ name: 'patch', args: { patch_text: patchText } })],
    chatId: 'chat1',
    runId: 'run2',
    criteriaScope: { sourcePaths: ['src/a.js'], testPaths: ['tests/k1.test.js'] },
  };
  const out = T.targetsFor({ report: reportOf([criterion({ text: 'src/a.js' })]), run, workspace: ws });
  const it = out.criteria[0];
  check('patch silme: satır eski dosyada bulundu', it && it.source && it.source.line === lineOf(before, 'legacy'), String(it && it.source && it.source.line));
  check('patch silme: oldVersion snapshot içeriği', it && it.oldVersion && it.oldVersion.content === before);
  check('patch silme: deleted işareti', it && it.source && it.source.deleted === true);
  scenario('patch silme', it);
}

// ── 4) belirsiz eşleme → null + neden ─────────────────────────────────────
{
  const ws = workspace('ambiguous');
  writeFile(ws, 'src/a.js', 'a\n');
  writeFile(ws, 'src/b.js', 'b\n');
  writeFile(ws, 'tests/k1.test.js', 'test("bos-girdi", () => {});\n');
  const run = {
    timeline: [
      tool({ id: 't1', name: 'write_file', args: { path: 'src/a.js', content: 'a\n' } }),
      tool({ id: 't2', name: 'write_file', args: { path: 'src/b.js', content: 'b\n' } }),
    ],
    criteriaScope: { testPaths: ['tests/k1.test.js'] },
  };
  const out = T.targetsFor({ report: reportOf([criterion({ text: 'genel davranış' })]), run, workspace: ws });
  const it = out.criteria[0];
  check('belirsiz: kaynak null (satır uydurulmadı)', it && it.source === null);
  check('belirsiz: neden source:ambiguous', it && it.missing.indexOf('source:ambiguous') >= 0, JSON.stringify(it && it.missing));
  check('belirsiz: test yine çözüldü (bağımsız boyut)', it && it.test && it.test.file === 'tests/k1.test.js');
  scenario('belirsiz eşleme', it);
}

// ── 5) eksik test dosyası → null + neden ──────────────────────────────────
{
  const ws = workspace('missingtest');
  writeFile(ws, 'src/a.js', 'a\n');
  const run = { timeline: [tool({ name: 'write_file', args: { path: 'src/a.js', content: 'a\n' } })] };
  const out = T.targetsFor({
    report: reportOf([criterion({ text: 'src/a.js', testRef: 'tests/yok.test.js::x' })]),
    run,
    workspace: ws,
  });
  const it = out.criteria[0];
  check('eksik test: test null', it && it.test === null);
  check('eksik test: neden test:file-missing', it && it.missing.indexOf('test:file-missing') >= 0, JSON.stringify(it && it.missing));
  scenario('eksik test dosyası', it);
}

// ── 6) ad-yalnız testRef + write_file yeni dosya satır 1 ──────────────────
{
  const ws = workspace('name');
  writeFile(ws, 'src/yeni.js', 'export const a = 1;\n');
  writeFile(ws, 'tests/k1.test.js', '// x\n\ntest("bos-girdi", () => {});\n');
  const run = {
    timeline: [tool({ name: 'write_file', args: { path: 'src/yeni.js', content: 'export const a = 1;\n' } })],
    criteriaScope: { sourcePaths: ['src/yeni.js'], testPaths: ['tests/k1.test.js'] },
  };
  const out = T.targetsFor({
    report: reportOf([criterion({ text: 'src/yeni.js', testRef: 'bos-girdi' })]),
    run,
    workspace: ws,
  });
  const it = out.criteria[0];
  check('yeni dosya: satır 1', it && it.source && it.source.line === 1, String(it && it.source && it.source.line));
  check('ad-yalnız testRef: kapsam test dosyasında arandı', it && it.test && it.test.file === 'tests/k1.test.js' && it.test.line === 3, JSON.stringify(it && it.test));
  scenario('yeni dosya + ad-yalnız test', it);
}

// ── 7) renderer yolu: files haritası, fs yok ─────────────────────────────
{
  const report = reportOf([criterion({ text: 'src/a.js' })]);
  const run = {
    timeline: [tool({ name: 'edit_file', args: { path: 'src/a.js', old_string: 'b', new_string: 'B' } })],
  };
  const out = T.targetsFor({
    report,
    run,
    files: {
      'src/a.js': 'a\nB\nc\n',
      'tests/k1.test.js': 'test("bos-girdi", () => {});\n',
    },
  });
  const it = out.criteria[0];
  check('files haritası: kaynak satıra eşlendi', it && it.source && it.source.file === 'src/a.js' && it.source.line === 2, JSON.stringify(it && it.source));
  check('files haritası: fs olmadan test çözüldü', it && it.test && it.test.line === 1);
  check('filesNeeded: test dosyası ve kaynak dosya listede', (() => {
    const need = T.filesNeeded({ report, run, files: {} });
    return need.files.indexOf('tests/k1.test.js') >= 0 && need.files.indexOf('src/a.js') >= 0;
  })());
  scenario('files haritası (renderer)', it);
}

// ── 8) UI yapısı: vm'de kart bloğu + iki hedef yuvası ─────────────────────
const START = '// >>> resultcard-model';
const END = '// <<< resultcard-model';
const a = appSrc.indexOf(START);
const b = appSrc.indexOf(END);
check('app.js: resultcard-model işaretleri var', a >= 0 && b > a);
const lineEnd = a >= 0 ? appSrc.indexOf('\n', a) : -1;
const block = a >= 0 && b > a && lineEnd > a ? appSrc.slice(lineEnd + 1, b) : '';
check('blok rcTargetsHTML taşıyor', /function rcTargetsHTML\(/.test(block));
check('blok madde satırını düğme olarak çiziyor', /data-rc-crit=/.test(block) && /aria-expanded="false"/.test(block) && /data-rc-targets="1"/.test(block));

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
const sandbox = {
  window: {},
  ICON: (name) => `<svg data-icon="${name}"></svg>`,
  esc,
  fmtSecs: (ms) => String(ms),
  diffChipHTML: () => '',
  rfStatChip: () => '',
};
vm.createContext(sandbox);
let RC = null;
try {
  vm.runInContext(block + '\n;globalThis.__rc = { resultCardHTML, rcTargetsHTML, rcTargetsLoadingHTML };', sandbox, { filename: 'renderer/app.js#resultcard-model' });
  RC = sandbox.__rc;
  check('kart bloğu vm\'de çalıştı', true);
} catch (e) {
  check('kart bloğu vm\'de çalıştı', false, (e && e.message) || e);
}
if (RC) {
  const crit = criterion({ text: 'src/a.js' });
  const msg = {
    role: 'assistant',
    meta: {
      agent: { reason: 'done', steps: 1, tool_calls: 1 },
      criteria: reportOf([crit]),
    },
    timeline: [],
  };
  const html = RC.resultCardHTML(msg, 0, { closed: false, rows: new Set() }, [], {});
  check('kart: madde satırı data-rc-crit taşıyan <button>', /<button type="button" class="rc-test rc-crit[^"]*" data-rc-crit="K1"/.test(html));
  check('kart: madde satırı aria-expanded/aria-controls', /data-rc-crit="K1"[^>]*aria-expanded="false"[^>]*aria-controls="rct-0-K1"/.test(html));
  check('kart: hedef paneli boş ve gizli başlar', /<div class="rc-targets" id="rct-0-K1" data-rc-targets="1" hidden><\/div>/.test(html));

  const both = RC.rcTargetsHTML('K1', {
    source: { file: 'src/a.js', line: 3, snippet: 'const y = 2; // fixed' },
    test: { file: 'tests/k1.test.js', line: 2, snippet: 'test("bos-girdi")' },
    oldVersion: null,
    missing: [],
  });
  const buttons = both.match(/<button type="button" class="rc-target"/g) || [];
  check('panel: TAM İKİ hedef düğmesi (kaynak + test)', buttons.length === 2, String(buttons.length));
  check('panel: kaynak yuva "Kod satırı" + dosya:satır', /data-rc-target="source"/.test(both) && /Kod satırı/.test(both) && /src\/a\.js:3/.test(both));
  check('panel: test yuva "Test" + dosya:satır', /data-rc-target="test"/.test(both) && />Test</.test(both) && /tests\/k1\.test\.js:2/.test(both));

  const oneMissing = RC.rcTargetsHTML('K1', {
    source: null,
    test: { file: 'tests/k1.test.js', line: 2 },
    oldVersion: null,
    missing: ['source:ambiguous'],
  });
  check('eksik hedef: yuva yine çizilir, tıklanabilir düğme DEĞİL', /data-rc-target="source" role="note"/.test(oneMissing) && /rc-target-missing/.test(oneMissing));
  check('eksik hedef: neden yazılı (birden çok dosya eşleşiyor)', /birden çok dosya eşleşiyor/.test(oneMissing));
  check('eksik hedef: test yuvası çalışmaya devam eder', /<button type="button" class="rc-target" data-rc-target="test"/.test(oneMissing));

  const old = RC.rcTargetsHTML('K1', {
    source: { file: 'src/a.js', line: 3, deleted: true, snippet: 'const legacy = true;' },
    test: { file: 'tests/k1.test.js', line: 2 },
    oldVersion: { file: 'src/a.js', content: 'old', line: 3 },
    missing: [],
  });
  check('silinen satır: hedef "eski sürüm açılır" etiketi taşır', /eski sürüm açılır/.test(old));

  const loading = RC.rcTargetsLoadingHTML();
  check('yükleme hâli de TAM İKİ yuva çizer', (loading.match(/data-rc-target="/g) || []).length === 2);
}

// ── 9) iki etkileşim yolu + klavye (kaynak sözleşmesi) ────────────────────
check('tıklama: button[data-rc-target] → openCriterionTarget', /button\[data-rc-target\]/.test(appSrc) && /await openCriterionTarget\(chat, rcTarget\)/.test(appSrc));
check('tıklama: [data-rc-crit] → resultCardCriterionToggle', /\[data-rc-crit\]/.test(appSrc) && /resultCardCriterionToggle\(rcCrit, chat\)/.test(appSrc));
check('panel aç/kapa: aria-expanded + panel.hidden birlikte', /setAttribute\('aria-expanded', open \? 'true' : 'false'\)/.test(appSrc) && /panel\.hidden = !open/.test(appSrc));
check('panel: ilk açılışta hedefler çözülür, sonuç önbelleklenir', /resolveCriterionTargets\(chat, hit\.m, cid\)/.test(appSrc) && /panel\.dataset\.rcResolved = '1'/.test(appSrc));
check('hedef: mevcut düzenleyici yüzeyini satırda açar', /async function openWorkspaceFileAt\(/.test(appSrc) && /openFileModal\(r\.name, r\.content, r\.path, \{ line: at \}\)/.test(appSrc));
check('silinen satır: SALT OKUNUR eski sürüm açılır', /async function openWorkspaceTextAt\(/.test(appSrc) && /readOnly: true, old: o\.old === true/.test(appSrc));
check('eski sürüm: düzenleyici readOnly + satır konumu', /readOnly: o\.readOnly === true/.test(appSrc) && /input\.setSelectionRange\(start, end\)/.test(appSrc));
check('eski sürüm: yüzey data-old-version ile işaretli', /body\.dataset\.oldVersion = active\.old \? '1' : ''/.test(appSrc));
check('Esc: önce açık hedef panelini kapatır', /\[data-rc-crit\]\[aria-expanded="true"\]/.test(appSrc) && /function resultCardEscape/.test(appSrc));
check('klavye: hedef düğmeleri native <button> (Tab/Enter/Space)', /<button type="button" class="rc-target"/.test(block));
check('görünür odak: .rc-crit/.rc-target :focus-visible', /\.rc-crit:focus-visible, \.rc-target:focus-visible/.test(cssSrc));
check('panel hidden iken CSS gizli', /\.rc-targets\[hidden\] \{ display: none; \}/.test(cssSrc));
check('kart durumu: criteria_scope canlı akışta meta\'ya yazılır', /case 'criteria_scope':/.test(appSrc) && /msg\.meta\.criteriaScope =/.test(appSrc));
check('kart durumu: criteria_evidence canlı akışta meta\'ya yazılır', /case 'criteria_evidence':/.test(appSrc) && /msg\.meta\.criteriaEvidence = \[\]/.test(appSrc));
check('kurtarma: defterden criteriaScope/Evidence taşınır', /job\.meta\.criteriaScope = rmeta\.criteriaScope/.test(appSrc) && /job\.meta\.criteriaEvidence = rmeta\.criteriaEvidence/.test(appSrc));
check('çözümleyici modülü ihtiyaçta yüklenir (index.html değişmeden)', /providers\/criterion-targets\.js/.test(appSrc) && /loadCriterionTargetsLib/.test(appSrc));

// ── 10) sözlük akışı ─────────────────────────────────────────────────────
const dynSrc = fs.readFileSync(path.join(ROOT, 'shared', 'locales', 'en--dynamic.js'), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', 'globalThis', dynSrc + '\n;return module.exports;')(mod, mod.exports, globalThis);
const en = mod.exports || {};
const NEEDED = [
  'Kod satırı', 'Test', 'hedefe git', 'hedefler çözülüyor…', 'hedef çözümlenemedi',
  'hedef bulunamadı', 'eski sürüm açılır', 'eski sürüm — silinen satır', 'salt okunur',
  'değişen dosya yok', 'birden çok dosya eşleşiyor', 'dosya bulunamadı', 'değişiklik kaydı yok',
  'satır eşlenemedi', 'eski sürüm kaydı yok', 'test başvurusu yok', 'test dosyası yok',
  'test eşleşmesi belirsiz', 'test adı bulunamadı', 'test çözümlenemedi',
  'bu ölçüt türünde test dosyası yok', 'anlık görüntü yok',
];
const missingKeys = NEEDED.filter((k) => !(k in en));
check('sözlük: C04 anahtarları en--dynamic.js\'te tam', missingKeys.length === 0, missingKeys.join(' | '));
const TR_CHARS = /[çğıöşüÇĞİÖŞ]/;
const badVals = NEEDED.filter((k) => k in en && TR_CHARS.test(String(en[k])));
check('sözlük: en değerlerinde Türkçe harf yok', badVals.length === 0, badVals.join(' | '));
const notInSource = NEEDED.filter((k) => !appSrc.includes(k));
check('sözlük: her anahtar app.js\'te geçiyor (bayat anahtar yok)', notInSource.length === 0, notInSource.join(' | '));

// ── temizlik ──────────────────────────────────────────────────────────────
for (const dir of tmpRoots) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// ── senaryo tablosu + özet ────────────────────────────────────────────────
function fmtTarget(t) {
  if (!t) return 'yok';
  return t.file + ':' + t.line + (t.deleted ? ' (silinmiş)' : '');
}
console.log('');
console.log('— senaryolar (ölçüt → kaynak → test → eski sürüm) —');
for (const s of scenarios) {
  const it = s.item || {};
  console.log('  ' + s.name + ' → ' + fmtTarget(it.source) + ' → ' + fmtTarget(it.test)
    + ' → ' + (it.oldVersion ? it.oldVersion.file + ' (snapshot)' : 'yok')
    + (it.missing && it.missing.length ? ' · neden: ' + it.missing.join(',') : ''));
}

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
