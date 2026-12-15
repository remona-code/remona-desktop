#!/usr/bin/env node
// C09 KAPISI — tarayıcı kanıtını bağla (Electron'suz, ağsız, saf Node).
//
// NE ÖLÇER:
// 1. KAYIT — iki ZORUNLU genişlik (390 + 1280), her genişlikte önce+sonra,
//    en az bir etkileşim adımı. Eksik/fazla genişlik, eksik görüntü, boş adım
//    kaydı `unverified` yapar; ASLA `pass` değil.
// 2. ÖZET — görüntünün sha256'sı baytlardan hesaplanır; diskten okurken
//    YENİDEN denetlenir. Oynanmış görüntü `invalid` (pass değil).
// 3. KİMLİK — `evidenceId` içerikten türetilir; yan dosya elle düzenlenirse
//    `tampered` → `invalid`.
// 4. BAĞ — kayıt `runId` + `sourceHash`e bağlıdır. Kaynak değişince C02
//    `compare` kararı `stale` verir; kayıt geçerli sayılmaz.
// 5. DEPOLAMA — <workspace>/.remona/evidence/browser/<runId>/<width>-before|
//    after.png + JSON yan dosya; fs ENJEKTE edilir (bellek fs'i de sınanır).
// 6. OKUMA — readRun/readEvidence/listRuns kararı+gerekçeleri döndürür;
//    iki koşu aynı görüntülerle FARKLI kimlik üretir.
// 7. CLI — `remona browserevidence <runId>` karar + gerekçe basar (--json).
// 8. SIFIR AĞ/MODEL — fetch casusu 0 çağrı; modül yalnız yerleşik modüller ve
//    C02'yi yükler.
// 9. ARAYÜZ SÖZLEŞMESİ — sonuç kartında tarayıcı kanıtı satırı: iki genişlik,
//    önce/sonra yuvaları, adım listesi, karar sözcüğü; geçmeyen kayıt yeşil/✓
//    değil; klavye erişimi <button> satırıyla.
//
// Tarayıcı ÇALIŞTIRILMAZ: görüntüler sentetik PNG baytlarıdır.
// Kullanım: node tools/browserevidence-check.mjs [--quiet]

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');

const B = require(path.join(ROOT, 'providers', 'browser-evidence.js'));
const E = require(path.join(ROOT, 'providers', 'evidence.js'));

let pass = 0;
const fails = [];
function ok(cond, label, detail) {
  if (cond) {
    pass += 1;
    if (!quiet) console.log('  PASS  ' + label);
    return;
  }
  fails.push(label);
  console.log('  FAIL  ' + label + (detail === undefined ? '' : ' — ' + String(detail)));
}

// Senaryo tablosu: rapordaki "senaryo → karar/gerekçe" satırları.
const scenarios = [];
const scenario = (name, expected, actual) => scenarios.push({ name, expected, actual });

// ── ortak girdiler ─────────────────────────────────────────────────────────
// 1×1 PNG (geçerli bayt) + sonuna eklenen im: her görüntü farklı özet verir.
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const png = (tag) => Buffer.concat([PNG_1PX, Buffer.from('\u0000' + tag)]);
const SRC_A = E.hashSource([{ path: 'src/cart.js', content: 'export const total = 1;\n' }]).hash;
const SRC_B = E.hashSource([{ path: 'src/cart.js', content: 'export const total = 2;\n' }]).hash;
const STEPS = [
  { action: 'goto', target: 'http://localhost:3000/cart' },
  { action: 'click', target: '#remove-coupon' },
  { action: 'assert', target: 'total', value: '₺100' },
];
function shots(tag) {
  const out = {};
  for (const w of [390, 1280]) {
    out[w + ':before'] = png(tag + '-' + w + '-before');
    out[w + ':after'] = png(tag + '-' + w + '-after');
  }
  return out;
}
function rawRecord(over) {
  return Object.assign({
    runId: 'run-c09',
    chatId: 'chat-c09',
    url: 'http://localhost:3000/cart',
    steps: STEPS,
    verdict: 'pass',
    sourceHash: SRC_A,
    criterionId: 'K1',
    recordedAt: 1700000000000,
  }, over || {});
}
// viewports — verilen baytlardan ÖZETLİ kayıt (saveEvidence'ın yaptığı iş).
function viewportsFrom(images) {
  return [390, 1280].map((width) => {
    const shot = (phase) => {
      const bytes = images[width + ':' + phase];
      if (!bytes) return null;
      return {
        sha256: B.sha256(bytes),
        mime: 'image/png',
        ref: '.remona/evidence/browser/run-c09/' + width + '-' + phase + '.png',
      };
    };
    return { width, before: shot('before'), after: shot('after') };
  });
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-c09-'));
const ws = path.join(tmpRoot, 'ws');
fs.mkdirSync(ws, { recursive: true });
const userRoot = path.join(tmpRoot, 'ud');
fs.mkdirSync(userRoot, { recursive: true });

// ── 1) tam kayıt → valid/pass ──────────────────────────────────────────────
const IMG = shots('a');
const fullRaw = rawRecord({ viewports: viewportsFrom(IMG) });
const full = B.makeRecord(fullRaw);
ok(full.ok === true, 'tam kayıt: makeRecord başarılı', full.error);
ok(full.ok && full.verdict === 'pass', 'tam kayıt: karar pass', full.verdict);
ok(full.ok && full.reasons.length === 0, 'tam kayıt: gerekçe yok', JSON.stringify(full.reasons));
ok(full.ok && full.record.runId === 'run-c09' && full.record.chatId === 'chat-c09',
  'tam kayıt: runId + chatId taşınıyor');
ok(full.ok && full.record.viewports.length === 2
  && full.record.viewports[0].width === 390 && full.record.viewports[1].width === 1280,
  'tam kayıt: TAM İKİ genişlik (390, 1280) ve sıralı');
ok(full.ok && full.record.steps.length === 3 && full.record.steps[2].value === '₺100',
  'tam kayıt: etkileşim adımları değeriyle korunuyor');
ok(full.ok && /^bev1-[0-9a-f]{16}$/.test(full.record.evidenceId),
  'tam kayıt: evidenceId bev1- biçiminde', full.record && full.record.evidenceId);
const fullVerify = B.verifyRecord(full.record, { images: IMG });
ok(fullVerify.ok && fullVerify.status === 'valid' && fullVerify.verdict === 'pass' && fullVerify.valid === true,
  'tam kayıt: doğrulama valid/pass', JSON.stringify(fullVerify));
ok(fullVerify.checked === 4, 'tam kayıt: DÖRT görüntü özeti denetlendi', fullVerify.checked);
const fullEval = B.evaluate(full.record, { sourceHash: SRC_A }, { runId: 'run-c09', images: IMG });
ok(fullEval.status === 'valid' && fullEval.valid === true && fullEval.stale === false,
  'tam kayıt: koşu + kaynak bağına uygun (valid)', JSON.stringify(fullEval));
scenario('tam kayıt (390+1280, önce+sonra, 3 adım)', 'pass', 'pass · valid · 4/4 özet');

// Özetsiz bayt verilmezse kayıt valid SAYILMAZ (sha denetlenmedi).
const noBytes = B.verifyRecord(full.record, {});
ok(noBytes.status === 'unverified' && noBytes.verdict === 'unverified'
  && noBytes.reasons.some((r) => /^sha_unchecked:/.test(r)),
  'bayt verilmeyen görüntü: valid değil (sha_unchecked)', JSON.stringify(noBytes.reasons));

// ── 2) eksik/fazla genişlik → unverified ──────────────────────────────────
const only390 = B.makeRecord(rawRecord({ viewports: viewportsFrom(IMG).filter((v) => v.width === 390) }));
ok(only390.ok && only390.verdict === 'unverified', 'eksik genişlik: pass DEĞİL', only390.verdict);
ok(only390.ok && only390.reasons.indexOf('width_missing:1280') >= 0,
  'eksik genişlik: gerekçe width_missing:1280', JSON.stringify(only390.reasons));
const only390Verify = B.verifyRecord(only390.record, { images: IMG });
ok(only390Verify.status === 'unverified' && only390Verify.verdict === 'unverified',
  'eksik genişlik: doğrulama unverified', only390Verify.status);
scenario('eksik genişlik (yalnız 390)', 'unverified · width_missing:1280',
  only390.verdict + ' · ' + only390.reasons.join('+'));

const vp = viewportsFrom(IMG);
vp.push({ width: 1440, before: vp[0].before, after: vp[0].after });
const extra = B.makeRecord(rawRecord({ viewports: vp }));
ok(extra.ok && extra.verdict === 'unverified' && extra.reasons.indexOf('width_extra:1440') >= 0,
  'fazladan genişlik: unverified · width_extra:1440', JSON.stringify(extra.reasons));
scenario('fazladan genişlik (1440)', 'unverified · width_extra:1440',
  extra.verdict + ' · ' + extra.reasons.join('+'));

// ── 3) eksik after görüntüsü → unverified ─────────────────────────────────
const noAfter = {};
for (const k of Object.keys(IMG)) if (!k.startsWith('390:after')) noAfter[k] = IMG[k];
const missingAfter = B.makeRecord(rawRecord({ viewports: viewportsFrom(noAfter) }));
ok(missingAfter.ok && missingAfter.verdict === 'unverified',
  'eksik after: pass DEĞİL', missingAfter.verdict);
ok(missingAfter.ok && missingAfter.reasons.indexOf('after_missing:390') >= 0,
  'eksik after: gerekçe after_missing:390', JSON.stringify(missingAfter.reasons));
scenario('eksik sonra görüntüsü (390)', 'unverified · after_missing:390',
  missingAfter.verdict + ' · ' + missingAfter.reasons.join('+'));

// Eksik görüntülü save de unverified YAZAR (hata değil, sessiz pass yok).
const saveNoAfter = B.saveEvidence({
  fs, workspace: ws, images: noAfter, ...rawRecord({ runId: 'run-noafter' }),
});
ok(saveNoAfter.ok && saveNoAfter.verdict === 'unverified',
  'eksik after: depoya unverified yazıldı', JSON.stringify(saveNoAfter));
ok(saveNoAfter.ok && saveNoAfter.files.length === 3,
  'eksik after: yalnız 3 görüntü dosyası yazıldı', saveNoAfter.files && saveNoAfter.files.length);

// ── 4) boş adımlar → unverified ───────────────────────────────────────────
const noSteps = B.makeRecord(rawRecord({ viewports: viewportsFrom(IMG), steps: [] }));
ok(noSteps.ok && noSteps.verdict === 'unverified' && noSteps.reasons.indexOf('steps_empty') >= 0,
  'boş adım: unverified · steps_empty', JSON.stringify(noSteps.reasons));
scenario('boş etkileşim adımı', 'unverified · steps_empty',
  noSteps.verdict + ' · ' + noSteps.reasons.join('+'));

// Kaynak bağı yoksa da pass yoktur (fail-closed).
const noSource = B.makeRecord(rawRecord({ viewports: viewportsFrom(IMG), sourceHash: '' }));
ok(noSource.ok && noSource.verdict === 'unverified' && noSource.reasons.indexOf('source_unbound') >= 0,
  'kaynaksız kayıt: unverified · source_unbound', JSON.stringify(noSource.reasons));

// ── 5) depolama yolu + kapalı fs (gerçek disk) ────────────────────────────
const writes = [];
const fsSpy = {
  mkdirSync: (p, o) => fs.mkdirSync(p, o),
  writeFileSync: (p, data, enc) => { writes.push(path.resolve(String(p))); return fs.writeFileSync(p, data, enc); },
  readFileSync: (p, enc) => fs.readFileSync(p, enc),
  readdirSync: (p, o) => fs.readdirSync(p, o),
  existsSync: (p) => fs.existsSync(p),
};
const saved = B.saveEvidence({ fs: fsSpy, workspace: ws, images: IMG, ...fullRaw });
ok(saved.ok === true, 'save: başarılı', JSON.stringify(saved));
ok(saved.ok && saved.verdict === 'pass' && saved.reasons.length === 0,
  'save: pass yazıldı', saved.verdict + ' · ' + JSON.stringify(saved.reasons));
const dir = path.join(ws, '.remona', 'evidence', 'browser', 'run-c09');
ok(fs.existsSync(path.join(dir, '390-before.png')) && fs.existsSync(path.join(dir, '390-after.png'))
  && fs.existsSync(path.join(dir, '1280-before.png')) && fs.existsSync(path.join(dir, '1280-after.png')),
  'save: dört görüntü tam yolda (<runId>/<width>-before|after.png)');
ok(saved.ok && fs.existsSync(path.join(dir, saved.record.evidenceId + '.json')),
  'save: JSON yan dosya <evidenceId>.json');
ok(saved.ok && saved.record.viewports.every((v) => v.before.ref === '.remona/evidence/browser/run-c09/' + v.width + '-before.png'
  && v.after.ref === '.remona/evidence/browser/run-c09/' + v.width + '-after.png'),
  'save: kayıttaki ref yolları göreli ve koşuya bağlı');
ok(writes.length === 5 && writes.every((p) => p.startsWith(dir + path.sep)),
  'save: yalnız koşu klasörüne yazıldı (5 dosya)', writes.length + ' → ' + writes.join(' | ').slice(0, 160));

// Aynı koşuda ikinci FARKLI kayıt sessizce eski görüntüleri ezemez.
const second = B.saveEvidence({
  fs, workspace: ws, runId: 'run-c09', url: fullRaw.url, steps: [{ action: 'click', target: '#other' }],
  verdict: 'pass', sourceHash: SRC_A, images: shots('b'),
});
ok(second.ok === false && second.error === 'evidence_exists',
  'save: aynı koşuda ikinci kayıt REDDEDİLDİ (evidence_exists)', JSON.stringify(second));

// fs enjeksiyonu: tamamen bellek içi fs ile de çalışır (disk yok).
function memFs() {
  const files = new Map();
  const dirs = new Set();
  return {
    mkdirSync(p) { dirs.add(String(p)); },
    writeFileSync(p, data) { files.set(String(p), Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')); },
    readFileSync(p) {
      const k = String(p);
      if (!files.has(k)) { const e = new Error('ENOENT: ' + k); e.code = 'ENOENT'; throw e; }
      return files.get(k);
    },
    readdirSync(p) {
      const pre = String(p).endsWith(path.sep) ? String(p) : String(p) + path.sep;
      const names = new Set();
      for (const k of files.keys()) if (k.startsWith(pre)) names.add(k.slice(pre.length).split(path.sep)[0]);
      for (const d of dirs) {
        if (d.startsWith(pre) && d.length > pre.length) names.add(d.slice(pre.length).split(path.sep)[0]);
      }
      return Array.from(names);
    },
  };
}
const mfs = memFs();
const memSave = B.saveEvidence({ fs: mfs, workspace: 'C:\\bellek', images: IMG, ...rawRecord({ runId: 'run-mem' }) });
const memRead = memSave.ok ? B.readRun({ fs: mfs, workspace: 'C:\\bellek', runId: 'run-mem' }) : memSave;
ok(memSave.ok && memSave.verdict === 'pass', 'enjekte fs: bellek içi save pass', JSON.stringify(memSave).slice(0, 120));
ok(memRead && memRead.ok && memRead.total === 1 && memRead.items[0].status === 'valid'
  && memRead.items[0].verdict === 'pass',
  'enjekte fs: bellek içi okuma valid/pass', JSON.stringify(memRead && memRead.counts));
// Kaynak kapsamı C02'den: `source` verilince özet evidence.hashSource ile kurulur.
const scopeSave = B.saveEvidence({
  fs: mfs, workspace: 'C:\\bellek', images: IMG,
  ...rawRecord({ runId: 'run-scope', sourceHash: undefined, source: [{ path: 'src/cart.js', content: 'export const total = 1;\n' }] }),
});
ok(scopeSave.ok && scopeSave.record.sourceHash === SRC_A,
  'kaynak kapsamı: evidence.js hashSource ile hesaplandı', scopeSave.record && scopeSave.record.sourceHash);

// ── 6) sha256 oynama (görüntü) → invalid ──────────────────────────────────
const imageTampered = Buffer.concat([PNG_1PX, Buffer.from('oynanmış')]);
fs.writeFileSync(path.join(dir, '390-before.png'), imageTampered);
const readTampered = B.readRun({ fs, workspace: ws, runId: 'run-c09' });
const tamperedItem = readTampered.items[0];
ok(tamperedItem.status === 'invalid' && tamperedItem.verdict === 'invalid' && tamperedItem.valid === false,
  'görüntü oynandı: invalid (pass DEĞİL)', tamperedItem.status + ' · ' + tamperedItem.verdict);
ok(tamperedItem.reasons.indexOf('sha256_mismatch:390:before') >= 0,
  'görüntü oynandı: gerekçe sha256_mismatch:390:before', JSON.stringify(tamperedItem.reasons));
scenario('görüntü baytı oynandı (390-before)', 'invalid · sha256_mismatch:390:before',
  tamperedItem.verdict + ' · ' + tamperedItem.reasons.join('+'));
// Doğru bayt geri konunca kayıt yine geçerlidir (hasar kalıcı değil).
fs.writeFileSync(path.join(dir, '390-before.png'), IMG['390:before']);
const healed = B.readRun({ fs, workspace: ws, runId: 'run-c09' });
ok(healed.items[0].status === 'valid' && healed.items[0].verdict === 'pass',
  'görüntü geri kondu: yeniden valid/pass', healed.items[0].status);

// ── 7) yan dosya oynama → tampered/invalid ────────────────────────────────
const sidecar = path.join(dir, full.record.evidenceId + '.json');
const recJson = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
recJson.steps[0].target = '#baska-hedef';
fs.writeFileSync(sidecar, JSON.stringify(recJson));
const readRecTampered = B.readRun({ fs, workspace: ws, runId: 'run-c09' });
ok(readRecTampered.items[0].status === 'invalid' && readRecTampered.items[0].verdict === 'invalid'
  && readRecTampered.items[0].reasons.indexOf('tampered') >= 0,
  'yan dosya oynandı: tampered → invalid', JSON.stringify(readRecTampered.items[0].reasons));
scenario('yan dosya oynandı (adım hedefi)', 'invalid · tampered',
  readRecTampered.items[0].verdict + ' · ' + readRecTampered.items[0].reasons.join('+'));
fs.writeFileSync(sidecar, JSON.stringify(full.record, null, 2));

// ── 8) kaynak değişti → stale (C02 compare) ───────────────────────────────
const staleEval = B.evaluate(full.record, { sourceHash: SRC_B }, { runId: 'run-c09', images: IMG });
ok(staleEval.ok && staleEval.status === 'stale' && staleEval.stale === true && staleEval.valid === false,
  'kaynak değişti: stale (geçerli sayılmaz)', JSON.stringify(staleEval));
ok(staleEval.reasons.indexOf('source_changed') >= 0,
  'kaynak değişti: gerekçe source_changed', JSON.stringify(staleEval.reasons));
scenario('kaynak sürümü değişti (src1-…)', 'stale · source_changed',
  staleEval.status + ' · ' + staleEval.reasons.join('+'));
const runStale = B.readRun({ fs, workspace: ws, runId: 'run-c09', currentSourceHash: SRC_B });
ok(runStale.items[0].status === 'stale' && runStale.items[0].stale === true,
  'okuyucu güncel kaynakla: stale', runStale.items[0].status);
const runFresh = B.readRun({ fs, workspace: ws, runId: 'run-c09', currentSourceHash: SRC_A });
ok(runFresh.items[0].status === 'valid' && runFresh.items[0].stale === false,
  'okuyucu aynı kaynakla: valid', runFresh.items[0].status);
// Yanlış koşuya taşınan kayıt invalid.
const wrongRun = B.evaluate(full.record, { sourceHash: SRC_A }, { runId: 'run-baska', images: IMG });
ok(wrongRun.status === 'invalid' && wrongRun.reasons.indexOf('run_mismatch') >= 0,
  'başka koşu: invalid · run_mismatch', JSON.stringify(wrongRun.reasons));

// ── 9) iki koşu aynı görüntüler → farklı kimlik ───────────────────────────
const s1 = B.saveEvidence({ fs, workspace: ws, images: IMG, ...rawRecord({ runId: 'run-a' }) });
const s2 = B.saveEvidence({ fs, workspace: ws, images: IMG, ...rawRecord({ runId: 'run-b' }) });
ok(s1.ok && s2.ok && s1.record.evidenceId !== s2.record.evidenceId,
  'iki koşu, aynı görüntüler: kimlikler FARKLI',
  (s1.record && s1.record.evidenceId) + ' / ' + (s2.record && s2.record.evidenceId));
ok(s1.ok && s2.ok && s1.record.viewports[0].before.sha256 === s2.record.viewports[0].before.sha256,
  'iki koşu: görüntü özetleri AYNI (kimlik yine ayrı)');
scenario('iki koşu aynı görüntülerle', 'farklı evidenceId',
  (s1.record && s1.record.evidenceId) + ' ≠ ' + (s2.record && s2.record.evidenceId));

// ── 10) okuyucu listesi + inline görüntü + yanlış kimlik ──────────────────
const listed = B.readRun({ fs, workspace: ws, runId: 'run-a', inline: true });
ok(listed.ok && listed.total === 1, 'okuyucu: run-a tek kayıt listeledi', listed.total);
ok(listed.items[0].evidenceId === s1.record.evidenceId
  && listed.items[0].url === fullRaw.url
  && listed.items[0].criterionId === 'K1',
  'okuyucu: kimlik/adres/ölçüt alanları doğru');
ok(listed.items[0].record.steps.length === 3, 'okuyucu: adım listesi kayıttan geldi');
ok(typeof listed.items[0].images['390:before'] === 'string'
  && listed.items[0].images['390:before'].startsWith('data:image/png;base64,'),
  'okuyucu: inline görüntü data: URL');
ok(listed.counts.valid === 1 && listed.counts.pass === 1,
  'okuyucu: sayaçlar (valid/pass) doğru', JSON.stringify(listed.counts));
const one = B.readEvidence({ fs, workspace: ws, runId: 'run-a', evidenceId: s1.record.evidenceId });
ok(one && one.evidenceId === s1.record.evidenceId && one.status === 'valid',
  'okuyucu: readEvidence kimlikle tek kayıt');
const nope = B.readEvidence({ fs, workspace: ws, runId: 'run-a', evidenceId: 'bev1-0000000000000000' });
ok(nope.ok === false && nope.error === 'evidence_not_found',
  'okuyucu: olmayan kimlik evidence_not_found', JSON.stringify(nope));
const runs = B.listRuns({ fs, workspace: ws });
ok(runs.ok && runs.runs.indexOf('run-a') >= 0 && runs.runs.indexOf('run-b') >= 0,
  'okuyucu: listRuns koşuları saydı', JSON.stringify(runs.runs));
scenario('okuyucu listesi (run-a)', '1 kayıt · valid · pass · inline görüntü',
  listed.total + ' · ' + listed.items[0].status + ' · ' + listed.items[0].verdict);

// ── 11) girdi doğrulama (yapısal) ─────────────────────────────────────────
ok(B.makeRecord(rawRecord({ runId: '../kacis' })).error === 'bad_run_id',
  'girdi: yol kaçışlı runId reddedildi');
ok(B.makeRecord(rawRecord({ viewports: viewportsFrom(IMG), steps: [{ action: '', target: '#x' }] })).error === 'bad_step_action',
  'girdi: boş action reddedildi');
ok(B.saveEvidence({ fs, workspace: ws, runId: 'run-png', images: { '390:before': Buffer.from('png değil') }, ...rawRecord({ runId: 'run-png' }) }).error === 'not_png',
  'girdi: PNG imzası olmayan bayt reddedildi');
ok(B.saveEvidence({ fs, workspace: ws, runId: 'run-extra', images: { '1440:before': png('x'), '390:before': png('y') }, ...rawRecord({ runId: 'run-extra' }) }).error === 'unsupported_width',
  'girdi: 390/1280 dışı genişlik reddedildi');

// ── 12) CLI (salt okuma + karar/gerekçe) ──────────────────────────────────
function runCli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'remona.js'), ...args], {
      env: {
        ...process.env,
        REMONA_USER_DATA: userRoot,
        REMONA_UI_SURFACE: 'classic',
        NO_COLOR: '1',
      },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* çıktı */ } }, 30000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ status: -1, stdout, stderr: stderr + String(e.message) }); });
  });
}
function lastJson(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(lines[i]); } catch { /* sonraki */ }
  }
  return null;
}
const cliPass = await runCli(['browserevidence', 'run-a', '--dir', ws, '--json']);
const cliPassJson = lastJson(cliPass.stdout);
ok(cliPass.status === 0, 'CLI: çıkış 0', cliPass.status + ' ' + cliPass.stderr.slice(0, 120));
ok(cliPassJson && cliPassJson.total === 1 && cliPassJson.items[0].verdict === 'pass'
  && cliPassJson.items[0].status === 'valid',
  'CLI --json: verdict pass + status valid', cliPassJson && JSON.stringify(cliPassJson.counts));
const cliPlain = await runCli(['browserevidence', 'run-noafter', '--dir', ws]);
ok(cliPlain.status === 0, 'CLI düz: çıkış 0', cliPlain.status + ' ' + cliPlain.stderr.slice(0, 120));
ok(/karar: doğrulanmadı/.test(cliPlain.stdout) && /390 px — sonra görüntüsü yok/.test(cliPlain.stdout),
  'CLI: unverified kararı + "390 px — sonra görüntüsü yok" gerekçesi yazılı',
  cliPlain.stdout.split(/\r?\n/).filter((l) => /karar|px/.test(l)).join(' | ').slice(0, 200));
scenario('CLI (run-noafter)', 'karar: doğrulanmadı · after_missing:390',
  /karar: doğrulanmadı/.test(cliPlain.stdout) ? 'doğrulanmadı · 390 px sonra görüntüsü yok' : 'görülmedi');

// ── 13) sıfır ağ/model çağrısı ────────────────────────────────────────────
let netCalls = 0;
const origFetch = globalThis.fetch;
globalThis.fetch = () => { netCalls += 1; throw new Error('ağ kapalı (kapı)'); };
try {
  // Modül yüzeyini bir kez daha dolaş: hiçbiri fetch/ağ açmamalı.
  B.makeRecord(rawRecord({ viewports: viewportsFrom(IMG) }));
  B.verifyRecord(full.record, { images: IMG });
  B.evaluate(full.record, { sourceHash: SRC_B }, { runId: 'run-c09', images: IMG });
  B.readRun({ fs, workspace: ws, runId: 'run-a' });
} finally {
  globalThis.fetch = origFetch;
}
ok(netCalls === 0, 'sıfır ağ: fetch casusu hiç çağrılmadı', netCalls);
const bevSrc = fs.readFileSync(path.join(ROOT, 'providers', 'browser-evidence.js'), 'utf8');
const badRequire = /require\(\s*['"](?:node:)?(?:http|https|net|tls|dgram|dns|electron|child_process)['"]\s*\)/.test(bevSrc);
ok(!badRequire, 'kaynak: ağ/Electron/alt süreç modülü require ETMİYOR');
ok(!/\bfetch\s*\(/.test(bevSrc), 'kaynak: fetch çağrısı yok');
ok(!/require\(\s*['"][^'"]*(?:providers\/agent|gateway)/.test(bevSrc),
  'kaynak: model/geçit modülüne bağlanmıyor');
const reqList = Array.from(bevSrc.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)).map((m) => m[1]);
ok(reqList.every((id) => id === 'crypto' || id === 'fs' || id === 'path' || id === './evidence'),
  'kaynak: yalnız yerleşik modüller + C02 (evidence.js)', reqList.join(', '));

// ── 14) arayüz sözleşmesi (sonuç kartı) ───────────────────────────────────
const appSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'styles.css'), 'utf8');
const dynSrc = fs.readFileSync(path.join(ROOT, 'shared', 'locales', 'en--dynamic.js'), 'utf8');
ok(/const RC_BROWSER_WIDTHS = \[390, 1280\];/.test(appSrc),
  'kart: iki genişlik sabiti (390, 1280)');
ok(/RC_BROWSER_VERDICT = \{[\s\S]*?pass: 'doğrulandı'[\s\S]*?fail: 'başarısız'[\s\S]*?unverified: 'doğrulanmadı'[\s\S]*?invalid: 'geçersiz'[\s\S]*?stale: 'eski kanıt'/.test(appSrc),
  'kart: karar sözcükleri (pass/fail/unverified/invalid/stale) kaynakta');
ok(/function rcBrowserHTML\(/.test(appSrc) && /data-rc-width="\$\{v\.width\}"/.test(appSrc),
  'kart: panel iki genişlik yuvası çiziyor');
ok(/shot\('before', 'önce'/.test(appSrc) && /shot\('after', 'sonra'/.test(appSrc)
  && /<img src="\$\{esc\(raw\.src\)\}"/.test(appSrc),
  'kart: önce/sonra görüntü yuvaları (<img>)');
ok(/function rcBrowserTone\(/.test(appSrc) && /v === 'pass' \? 'ok' : v === 'fail' \|\| v === 'invalid' \? 'err' : 'warn'/.test(appSrc),
  'kart: geçmeyen kayıt ok tonu ALMIYOR (warn/err)');
ok(/function rcBrowserIcon\(/.test(appSrc) && /v === 'pass' \? ICON\('check', size\)/.test(appSrc),
  'kart: ✓ yalnız pass');
ok(/rcRowHTML\(idx, 'browser', ICON\('globe', 13\), 'Tarayıcı kanıtı'/.test(appSrc),
  'kart: satır <button> olarak rcRowHTML ile çiziliyor (Tab/Enter/Space)');
ok(/browserRow = rcRowHTML\(idx, 'browser'/.test(appSrc) && /browserRow,\n/.test(appSrc),
  'kart: tarayıcı satırı gövdeye eklendi');
ok(/const browser = rcBrowserOf\(meta\);/.test(appSrc) && /criteria, browser,/.test(appSrc),
  'kart: model meta.browserEvidence veri yolunu taşıyor');
ok(/const bSig = rcBrowserOf\(m && m\.meta\)/.test(appSrc),
  'kart: kanıt değişince imza değişiyor (bayat panel yok)');
ok(/\.rc-browser \{/.test(cssSrc) && /\.rc-bshot img \{/.test(cssSrc) && /\.rc-bmiss \{/.test(cssSrc),
  'CSS: panel/görüntü/eksik-görüntü stilleri bağlı');
ok(/\.rc-head:focus-visible, \.rc-row:focus-visible/.test(cssSrc),
  'CSS: satır odak halkası görünür');
const NEEDED_KEYS = [
  'Tarayıcı kanıtı', 'sonra', 'görüntü yok', 'etkileşim adımı yok', 'kanıt eksik',
  'kaynak değişti', 'başka koşuya ait', 'kayıt oynanmış', 'görüntü özeti tutmuyor',
  'genişlik eksik', 'fazladan genişlik', 'önce görüntüsü yok', 'sonra görüntüsü yok',
];
const missingKeys = NEEDED_KEYS.filter((k) => !new RegExp('"' + k + '":').test(dynSrc));
ok(missingKeys.length === 0, 'i18n: yeni anahtarlar en--dynamic.js\'te', missingKeys.join(' | '));
const TR = /[çğıöşüÇĞİÖŞ]/;
const mod = { exports: {} };
new Function('module', 'exports', 'globalThis', dynSrc + '\n;return module.exports;')(mod, mod.exports, globalThis);
const en = mod.exports || {};
ok(NEEDED_KEYS.every((k) => k in en && !TR.test(String(en[k])) && String(en[k]) !== k),
  'i18n: İngilizce değerler çevrilmiş (Türkçe harf/kimlik yok)');
ok(NEEDED_KEYS.every((k) => appSrc.includes(k)),
  'i18n: anahtarlar app.js metninde geçiyor (bayat anahtar yok)');

// ── 14b) kart DAVRANIŞI (resultcard-model vm'de çalıştırılır) ────────────
const RC_START = '// >>> resultcard-model';
const RC_END = '// <<< resultcard-model';
const rcA = appSrc.indexOf(RC_START);
const rcB = appSrc.indexOf(RC_END);
const rcLineEnd = rcA >= 0 ? appSrc.indexOf('\n', rcA) : -1;
const rcBlock = rcA >= 0 && rcB > rcA && rcLineEnd > rcA ? appSrc.slice(rcLineEnd + 1, rcB) : '';
ok(rcBlock.includes('function rcBrowserHTML(') && rcBlock.includes('function resultCardHTML('),
  'kart: resultcard-model aralığı tarayıcı panelini taşıyor');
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
  vm.runInContext(
    rcBlock + '\n;globalThis.__rc = { resultCardModel, resultCardHTML };',
    sandbox,
    { filename: 'renderer/app.js#resultcard-model' },
  );
  RC = sandbox.__rc;
} catch (e) {
  ok(false, 'kart: resultcard-model vm\'de çalıştı', String((e && e.message) || e));
}
if (RC) {
  const browserMsg = (entry) => ({
    role: 'assistant',
    meta: { agent: { mode: 'build', reason: 'finished', steps: 1, tool_calls: 1, duration_ms: 1000 }, browserEvidence: entry },
    timeline: [],
  });
  const dataImg = 'data:image/png;base64,iVBORw0KGgo=';
  const inline = {
    '390:before': dataImg, '390:after': dataImg,
    '1280:before': dataImg, '1280:after': dataImg,
  };
  const passMsg = browserMsg({ record: full.record, status: 'valid', verdict: 'pass', reasons: [], images: inline });
  const passModel = RC.resultCardModel(passMsg, [], {});
  ok(passModel.browser.length === 1 && passModel.browser[0].views.length === 2
    && passModel.browser[0].views[0].width === 390 && passModel.browser[0].views[1].width === 1280,
    'kart modeli: iki genişlik yuvası (390, 1280)', JSON.stringify(passModel.browser.map((e) => e.views.map((v) => v.width))));
  ok(passModel.browser[0].steps.length === 3 && passModel.browser[0].display === 'pass',
    'kart modeli: adımlar + pass kararı');
  const passCardHTML = RC.resultCardHTML(passMsg, 0, { closed: false, rows: new Set() }, [], {});
  const rowOf = (html, key) => {
    const m = new RegExp('<div class="rc-rowwrap"><button[^>]*data-rc-row="' + key + '"[^>]*>[\\s\\S]*?</button>').exec(html);
    return m ? m[0] : '';
  };
  const passRow = rowOf(passCardHTML, 'browser');
  ok(/data-rc-row="browser"/.test(passCardHTML), 'kart HTML: tarayıcı satırı çizildi');
  ok((passCardHTML.match(/data-rc-width="(?:390|1280)"/g) || []).length === 2,
    'kart HTML: TAM İKİ genişlik yuvası');
  ok((passCardHTML.match(/<img src="data:image\/png/g) || []).length === 4,
    'kart HTML: dört önce/sonra küçük görüntüsü');
  ok(/rc-tone-ok/.test(passRow) && /data-icon="check"/.test(passRow) && /doğrulandı/.test(passRow),
    'kart HTML: pass satırı yeşil + ✓ + sözcük');

  const missingShot = {
    record: Object.assign({}, full.record, {
      verdict: 'unverified',
      viewports: full.record.viewports.map((v) => (v.width === 390 ? Object.assign({}, v, { after: null }) : v)),
    }),
    status: 'unverified',
    verdict: 'unverified',
    reasons: ['after_missing:390', 'steps_empty'],
  };
  const badMsg = browserMsg(missingShot);
  const badModel = RC.resultCardModel(badMsg, [], {});
  ok(badModel.browser[0].display === 'unverified', 'kart modeli: eksik kanıt unverified');
  const badHTML = RC.resultCardHTML(badMsg, 0, { closed: false, rows: new Set() }, [], {});
  const badRow = rowOf(badHTML, 'browser');
  ok(!/data-icon="check"/.test(badRow) && !/rc-tone-ok/.test(badRow),
    'kart HTML: doğrulanmamış satır YEŞİL/✓ DEĞİL');
  ok(/rc-tone-warn/.test(badRow) && /doğrulanmadı/.test(badRow), 'kart HTML: doğrulanmamış sözcükle yazılı');
  ok(/görüntü yok/.test(badHTML), 'kart HTML: eksik görüntü "görüntü yok" der');
  ok(/390 px · sonra görüntüsü yok/.test(badHTML) && /etkileşim adımı yok/.test(badHTML),
    'kart HTML: gerekçeler sözcükle (sonra görüntüsü yok · adım yok)');

  const staleMsg = browserMsg({ record: full.record, status: 'stale', verdict: 'pass', reasons: ['source_changed'], images: inline });
  const staleHTML = RC.resultCardHTML(staleMsg, 0, { closed: false, rows: new Set() }, [], {});
  const staleRow = rowOf(staleHTML, 'browser');
  ok(!/data-icon="check"/.test(staleRow) && !/rc-tone-ok/.test(staleRow) && /eski kanıt/.test(staleRow),
    'kart HTML: eski kanıt YEŞİL/✓ DEĞİL, "eski kanıt" yazar');
  ok(/kaynak değişti/.test(staleHTML), 'kart HTML: eski kanıt gerekçesi yazılı');
  ok(!/data-rc-row="browser"/.test(RC.resultCardHTML(browserMsg(null), 1, { closed: false, rows: new Set() }, [], {})),
    'kart HTML: kanıt yoksa satır çizilmez');
}

// ── 15) belge ─────────────────────────────────────────────────────────────
const docPath = path.join(ROOT, 'docs', 'TARAYICI-KANITI.md');
ok(fs.existsSync(docPath), 'belge: docs/TARAYICI-KANITI.md var');
if (fs.existsSync(docPath)) {
  const doc = fs.readFileSync(docPath, 'utf8');
  ok(/390/.test(doc) && /1280/.test(doc) && /sourceHash/.test(doc) && /stale/.test(doc),
    'belge: genişlikler + kaynak bağı + eski kararı yazılı');
}

// ── temizlik ──────────────────────────────────────────────────────────────
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yoksay */ }

// ── senaryo tablosu + özet ────────────────────────────────────────────────
console.log('');
console.log('— senaryolar (senaryo → beklenen → gerçek) —');
for (const s of scenarios) console.log(`  ${s.name} → ${s.expected} → ${s.actual}`);

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
