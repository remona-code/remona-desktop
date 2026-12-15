#!/usr/bin/env node
// resultcard-check.mjs — B06 "Sonuç kartını göster" sözleşme denetimi.
//
// NEDEN: Sonuç kartı çalışma anında DOM'a yazılır; hiçbir şey kırılmadan da
// "test kanıtı yok" satırı yeşil görünebilir, klavye yolu düşebilir ya da
// kullanıcıya giden yeni bir metin sözlüğün dışında kalabilir. Bu kapı kartı
// KAYNAK + DAVRANIŞ düzeyinde ölçer (ağ, Electron, canlı CDP yok):
//
//   1) `renderer/app.js` içindeki resultcard-model aralığı vm'de GERÇEK
//      fonksiyonlar olarak çalıştırılır (model + HTML + imza).
//   2) testResult (B02) ile süre/harcama (meta.agent/meta.cost) alanları
//      modelde doğru karşılık bulur.
//   3) Kanıtı 'pass' olmayan satır YEŞİL sınıf ve ✓ simgesi ALMAZ; durum
//      sözcüğü (doğrulanmadı/başarısız) yazıyla da vardır.
//   4) Test kanıtı hiç yoksa kart AÇIKÇA "test kanıtı yok" der.
//   5) Klavye/sözleşme: satırlar <button>, aria-expanded/aria-controls,
//      Enter/Space (native) + Esc yolu, görünür odak CSS'i bağlıdır.
//   6) Sözlük akışı: yeni metinler en--dynamic.js'te çevrilidir; blokta
//      sözlük dışı İNGİLİZCE kullanıcı metni yoktur.
//
// Kullanım: node tools/resultcard-check.mjs [--quiet]

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');
let pass = 0;
let fail = 0;
function ok(cond, label, detail) {
  if (cond) { pass += 1; if (!quiet) console.log('  PASS  ' + label); return; }
  fail += 1;
  console.log('  FAIL  ' + label + (detail === undefined ? '' : ' — ' + String(detail)));
}

const appSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'styles.css'), 'utf8');

// ── 1) model aralığını çıkar + vm'de çalıştır ───────────────────────────────
const START = '// >>> resultcard-model';
const END = '// <<< resultcard-model';
const a = appSrc.indexOf(START);
const b = appSrc.indexOf(END);
ok(a >= 0, 'app.js: resultcard-model başlangıç işareti var');
ok(b > a, 'app.js: resultcard-model bitiş işareti var');
// Başlangıç işaretinin SATIR SONUNDAN kes: işaretin arkasındaki açıklama
// yorumun parçasıdır, vm'e ham metin olarak sızmamalı.
const lineEnd = a >= 0 ? appSrc.indexOf('\n', a) : -1;
const block = a >= 0 && b > a && lineEnd > a ? appSrc.slice(lineEnd + 1, b) : '';
ok(block.includes('function resultCardModel('), 'blok resultCardModel taşıyor');
ok(block.includes('function resultCardHTML('), 'blok resultCardHTML taşıyor');

// app.js'teki saf yardımcıların AYNI davranışı (kopya bilinçli: kapı app.js'in
// diğer bölümlerini yüklemez; davranış farkı olursa burada görünür).
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function fmtSecs(ms) {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return s + ' sn';
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? m + ' dk ' + r + ' sn' : m + ' dk';
}
function diffChipHTML(diff) {
  if (!diff) return '';
  const add = diff.adds > 0 ? `<span class="dc-add">+${diff.adds}</span>` : '';
  const del = diff.dels > 0 ? `<span class="dc-del">-${diff.dels}</span>` : '';
  return add || del ? `<span class="tool-diffchip">${add}${del}</span>` : '';
}
function rfStatChip(st) {
  if (!st || (!st.add && !st.del)) return '';
  const add = st.add > 0 ? `<span class="dc-add">+${st.add}</span>` : '';
  const del = st.del > 0 ? `<span class="dc-del">-${st.del}</span>` : '';
  return `<span class="tool-diffchip">${add}${del}</span>`;
}

const sandbox = {
  window: {},
  ICON: (name) => `<svg data-icon="${name}"></svg>`,
  esc,
  fmtSecs,
  diffChipHTML,
  rfStatChip,
};
vm.createContext(sandbox);
try {
  vm.runInContext(
    block + '\n;globalThis.__rc = { resultCardModel, resultCardHTML, resultCardSig, rcTestRecord, rcDenialOf, rcBrowserEvidenceMeta, rcVisualEvidenceMeta, RC_EVIDENCE, RC_VERDICT, RC_REASONS };',
    sandbox,
    { filename: 'renderer/app.js#resultcard-model' },
  );
} catch (e) {
  console.log('  FAIL  blok vm\'de çalıştı — ' + String((e && e.message) || e));
  console.log('\nresultcard: FAIL ' + pass + '/' + (pass + fail + 1));
  process.exit(1);
}
const RC = sandbox.__rc;

// ── 2) örnek kayıtlar ───────────────────────────────────────────────────────
function testResult(over) {
  return Object.assign({
    kind: 'test', runner: 'npm', testsRun: 5, passed: 5, failed: 0, skipped: 0,
    parseable: true, exitCode: 0, evidence: 'pass', reason: 'ok',
  }, over || {});
}
function tool(over) {
  return Object.assign({
    kind: 'tool', id: 't1', name: 'bash', status: 'ok', display: 'bash · kod 0',
    output: 'testler: 5 geçti · 0 başarısız · 0 atlandı → doğrulandı',
    testResult: testResult(),
  }, over || {});
}
function makeMsg(timeline, metaOver) {
  return {
    role: 'assistant',
    meta: Object.assign({
      agent: { mode: 'build', reason: 'done', steps: 3, tool_calls: 2, duration_ms: 125000 },
      cost: { usd: 0.0123, priced: true, tokens: { in: 1000, cached: 200, write: 0, out: 500, total: 1700 } },
    }, metaOver || {}),
    timeline: timeline || [tool()],
  };
}
const files = ['src/a.js', 'src/b.js'];
const stats = { 'src/a.js': { add: 12, del: 4 }, 'src/b.js': { add: 3, del: 0 } };
const ui = { closed: false, rows: new Set() };
const rowOf = (html, key) => {
  const m = new RegExp('<div class="rc-rowwrap"><button[^>]*data-rc-row="' + key + '"[^>]*>[\\s\\S]*?</button>').exec(html);
  return m ? m[0] : '';
};
const headOf = (html) => {
  const m = /<button[^>]*data-rc-toggle[\s\S]*?<\/button>/.exec(html);
  return m ? m[0] : '';
};

// ── 3) geçen koşu: tüm alanlar kaynaktan ────────────────────────────────────
const passMsg = makeMsg();
const passModel = RC.resultCardModel(passMsg, files, stats);
ok(passModel.status === 'pass', 'geçen koşu: genel karar pass', passModel.status);
ok(passModel.testEvidence === 'pass', 'geçen koşu: test kanıtı pass', passModel.testEvidence);
ok(passModel.tests.length === 1 && passModel.tests[0].testsRun === 5 && passModel.tests[0].passed === 5,
  'testResult sayımları modele taşındı', JSON.stringify(passModel.tests[0] || {}));

// B09 bulgusu: agent.js normal bitişi `finished` yayar; kart bunu da "normal"
// saymalı — yoksa kanıt geçse de karar `partial` kalıyordu.
const finishedMsg = makeMsg(undefined, { agent: { mode: 'build', reason: 'finished', steps: 3, tool_calls: 2, duration_ms: 125000 } });
const finishedModel = RC.resultCardModel(finishedMsg, files, stats);
ok(finishedModel.status === 'pass', 'finished bitişi: kanıt geçince karar pass (partial değil)', finishedModel.status);
ok(passModel.durationMs === 125000, 'süre meta.agent.duration_ms\'ten okundu', passModel.durationMs);
ok(passModel.spend && passModel.spend.usd === 0.0123 && passModel.spend.tokens.total === 1700,
  'harcama meta.cost\'tan okundu', JSON.stringify(passModel.spend));
ok(passModel.files.length === 2 && passModel.adds === 15 && passModel.dels === 4,
  'değişen dosyalar + / − sayıları', JSON.stringify({ n: passModel.files.length, adds: passModel.adds, dels: passModel.dels }));
const passHTML = RC.resultCardHTML(passMsg, 0, ui, files, stats);
ok(/data-resultcard="0"/.test(passHTML), 'kart kökü data-resultcard taşıyor');
ok(/rc-tone-ok/.test(headOf(passHTML)) && /data-icon="check"/.test(headOf(passHTML)),
  'geçen koşuda karar rozeti yeşil + ✓');
ok(/data-rc-row="tests"/.test(passHTML) && /rc-tone-ok/.test(rowOf(passHTML, 'tests')),
  'geçen test satırı yeşil tonda');
ok(passModel.unverified.length === 0, 'geçen koşuda kanıtlanmamış öğe yok');

// ── C09: done → meta.browserEvidence sanitize + kart satırı ─────────────────
{
  const shot = (ref) => ({ sha256: 'a'.repeat(64), mime: 'image/png', ref });
  const c09Record = {
    evidenceId: 'bev1-0123456789abcdef', runId: 'r1', chatId: 'c1', url: 'http://x.test/',
    viewports: [
      { width: 390, before: shot('390-b'), after: shot('390-a') },
      { width: 1280, before: shot('1280-b'), after: shot('1280-a') },
    ],
    steps: [{ action: 'click', target: '#b' }], verdict: 'pass',
    sourceHash: 'src1-0123456789abcdef', recordedAt: 1,
  };
  const c09Images = {
    '390:before': 'data:image/png;base64,AA', '390:after': 'data:image/png;base64,AB',
    '1280:before': 'data:image/png;base64,AC', '1280:after': 'data:image/png;base64,AD',
    'evil:key': 'data:image/png;base64,ZZ',
  };
  const c09Meta = RC.rcBrowserEvidenceMeta({ record: c09Record, status: 'valid', verdict: 'pass', reasons: [], images: c09Images });
  ok(Array.isArray(c09Meta) && c09Meta.length === 1, 'C09: meta tek kayıt taşır');
  ok(c09Meta && Object.keys(c09Meta[0].images).length === 4 && !('evil:key' in c09Meta[0].images),
    'C09: yalnız dört görüntü anahtarı + data:image/png kabul', JSON.stringify(c09Meta && Object.keys(c09Meta[0].images || {})));
  ok(RC.rcBrowserEvidenceMeta({ status: 'valid' }) === null, 'C09: recordsuz payload kart meta üretmez');
  const c09Msg = makeMsg(undefined, { browserEvidence: c09Meta });
  const c09Model = RC.resultCardModel(c09Msg, files, stats);
  ok(c09Model.browser.length === 1 && c09Model.browser[0].display === 'pass',
    'C09: kart modeli pass kanıtı okur', JSON.stringify(c09Model.browser[0] && c09Model.browser[0].display));
  ok(c09Model.browser[0].views.length === 2 && c09Model.browser[0].views.every((v) => v.before && v.after),
    'C09: iki genişlik + önce/sonra yuvaları');
  const c09HTML = RC.resultCardHTML(c09Msg, 0, ui, files, stats);
  ok(/data-rc-row="browser"/.test(c09HTML) && (c09HTML.match(/<img /g) || []).length === 4,
    'C09: satır + dört görüntü çizildi');
  ok(/Tarayıcı kanıtı/.test(c09HTML), 'C09: satır etiketi görünür');
  const staleMeta = RC.rcBrowserEvidenceMeta({ record: c09Record, status: 'stale', reasons: ['source_changed'] });
  const staleModel = RC.resultCardModel(makeMsg(undefined, { browserEvidence: staleMeta }), files, stats);
  ok(staleModel.browser[0].display === 'stale', 'C09: eski kayıt stale görünür', staleModel.browser[0].display);
  const staleHTML = RC.resultCardHTML(makeMsg(undefined, { browserEvidence: staleMeta }), 0, ui, files, stats);
  ok(!/rc-tone-ok/.test(rowOf(staleHTML, 'browser')) && /eski kanıt/.test(staleHTML),
    'C09: stale satır YEŞİL değil, "eski kanıt" yazılı');
  ok(appSrc.includes('rcBrowserEvidenceMeta(j.browserEvidence)') && appSrc.includes('msg.meta.browserEvidence = browserEvidence'),
    'C09: done olayı kanıtı meta.browserEvidence\'a kopyalıyor');

  // E13 — görsel regresyon meta + üç genişlik + a11y farkı.
  const vrec = {
    visualId: 'vreg1-0123456789abcdef', runId: 'r1', url: 'http://x.test/',
    widths: [390, 768, 1280].map((width) => ({
      width,
      beforeRef: `.remona/visual-regression/r1/${width}-before.png`,
      afterRef: `.remona/visual-regression/r1/${width}-after.png`,
      regions: [{ x: 16, y: 8, w: 32, h: 16, cells: 2 }],
      changedPixels: 120, totalPixels: width * 800,
    })),
    a11y: {
      added: [{ key: 'b', role: 'textbox', name: 'Yeni alan' }],
      removed: [{ key: 'c', role: 'link', name: 'Eski bağ' }],
      changed: [{ key: 'a', fields: ['name'], before: { name: 'A' }, after: { name: 'B' } }],
      counts: { added: 1, removed: 1, changed: 1 },
    },
  };
  const vImages = {};
  for (const width of [390, 768, 1280]) {
    for (const phase of ['before', 'after']) vImages[width + ':' + phase] = 'data:image/png;base64,AA';
  }
  vImages['evil:key'] = 'data:image/png;base64,ZZ';
  const vMeta = RC.rcVisualEvidenceMeta({ record: vrec, images: vImages });
  ok(Array.isArray(vMeta) && vMeta.length === 1, 'E13: meta kayıt taşır');
  ok(vMeta && Object.keys(vMeta[0].images).length === 6 && !('evil:key' in vMeta[0].images),
    'E13: yalnız altı görüntü anahtarı + data:image/png', JSON.stringify(vMeta && Object.keys(vMeta[0].images || {})));
  ok(RC.rcVisualEvidenceMeta({ status: 'x' }) === null, 'E13: recordsuz payload kart meta üretmez');
  const vMsg = makeMsg(undefined, { visualRegression: vMeta });
  const vModel = RC.resultCardModel(vMsg, files, stats);
  ok(vModel.visual.length === 1 && vModel.visual[0].views.length === 3,
    'E13: kart modeli üç genişlik okur', JSON.stringify(vModel.visual[0] && vModel.visual[0].views.length));
  ok(vModel.visual[0].changedPixels === 360 && vModel.visual[0].a11y.counts.added === 1,
    'E13: değişen piksel + a11y sayıları', JSON.stringify({ px: vModel.visual[0].changedPixels, a11y: vModel.visual[0].a11y.counts }));
  const vHTML = RC.resultCardHTML(vMsg, 0, ui, files, stats);
  ok(/data-rc-row="visual"/.test(vHTML) && (vHTML.match(/<img /g) || []).length === 6,
    'E13: satır + altı görüntü çizildi');
  ok(/Görsel regresyon/.test(vHTML) && /erişilebilirlik farkı/.test(vHTML) && /değişen bölge|16,8/.test(vHTML),
    'E13: satır etiketi + a11y farkı + bölge görünür');
  ok(!/rc-tone-ok/.test(rowOf(vHTML, 'visual')), 'E13: görsel fark satırı YEŞİL değil');
  ok(appSrc.includes('rcVisualEvidenceMeta(j.visualRegression)') && appSrc.includes('msg.meta.visualRegression = visualRegression'),
    'E13: done olayı görsel kaydı meta.visualRegression\'a kopyalıyor');
}

// ── 4) atlanan test (unverified): YEŞİL DEĞİL, sözcük var ───────────────────
const skipMsg = makeMsg([tool({ testResult: testResult({ testsRun: 12, passed: 11, skipped: 1, evidence: 'unverified', reason: 'skipped' }) })]);
const skipModel = RC.resultCardModel(skipMsg, files, stats);
ok(skipModel.status === 'partial', 'atlanan test: karar kısmi (yeşil değil)', skipModel.status);
ok(skipModel.testEvidence === 'unverified', 'atlanan test: kanıt unverified', skipModel.testEvidence);
ok(skipModel.unverified.length === 1 && skipModel.unverified[0].label === 'doğrulanmadı',
  'atlanan test kanıtlanmamış listesine girdi', JSON.stringify(skipModel.unverified));
const skipHTML = RC.resultCardHTML(skipMsg, 0, ui, files, stats);
const skipRow = rowOf(skipHTML, 'tests');
ok(skipRow.length > 0, 'atlanan testte test satırı çizildi');
ok(!/rc-tone-ok/.test(skipRow), 'atlanan test satırı YEŞİL SINIF taşımıyor');
ok(!/data-icon="check"/.test(skipRow), 'atlanan test satırı ✓ simgesi taşımıyor');
ok(/rc-tone-warn/.test(skipRow) && /doğrulanmadı/.test(skipRow),
  'atlanan test satırı uyarı tonunda + "doğrulanmadı" yazılı');
ok(/atlanan test var/.test(skipHTML), 'gerekçe (atlanan test var) kartta yazılı');
ok(!/rc-tone-ok/.test(headOf(skipHTML)), 'kısmi karar rozeti yeşil değil');

// ── 5) düşen test: kırmızı + "başarısız", ✓ yok ─────────────────────────────
const failMsg = makeMsg([tool({ testResult: testResult({ testsRun: 5, passed: 4, failed: 1, evidence: 'fail', reason: 'failed' }) })]);
const failModel = RC.resultCardModel(failMsg, files, stats);
ok(failModel.status === 'fail', 'düşen test: karar fail', failModel.status);
const failHTML = RC.resultCardHTML(failMsg, 0, ui, files, stats);
const failRow = rowOf(failHTML, 'tests');
ok(/rc-tone-err/.test(failRow) && /başarısız/.test(failRow), 'düşen test satırı kırmızı + "başarısız"');
ok(!/data-icon="check"/.test(failRow) && !/rc-tone-ok/.test(failRow), 'düşen test satırı ✓/yeşil taşımıyor');
const canceledFail = makeMsg([tool({ testResult: testResult({ testsRun: 5, passed: 4, failed: 1, evidence: 'fail', reason: 'failed' }) })], { agent: { mode: 'build', reason: 'canceled', steps: 2, tool_calls: 1, duration_ms: 9000 } });
ok(RC.resultCardModel(canceledFail, files, stats).status === 'fail',
  'iptal + düşen test: kanıtlı başarısızlık "durduruldu"ya ezilmez');

// ── 6) test kanıtı YOK: açık mesaj, yeşil değil ─────────────────────────────
const emptyMsg = makeMsg([tool({ testResult: undefined, display: 'bash · kod 0', output: 'dosyalar yazıldı' })]);
const emptyModel = RC.resultCardModel(emptyMsg, files, stats);
ok(emptyModel.status === 'none', 'kanıtsız koşu: karar none', emptyModel.status);
ok(emptyModel.tests.length === 0, 'kanıtsız koşuda test kaydı yok');
ok(emptyModel.unverified.some((u) => u.label === 'test kanıtı yok'), 'kanıtsız koşuda "test kanıtı yok" öğesi var');
const emptyHTML = RC.resultCardHTML(emptyMsg, 0, ui, files, stats);
ok(/test kanıtı yok/.test(emptyHTML), 'kanıtsız kart "test kanıtı yok" YAZIYOR');
ok(!/data-icon="check"/.test(headOf(emptyHTML)) && !/rc-tone-ok/.test(headOf(emptyHTML)),
  'kanıtsız kart yeşil/✓ görünmüyor');
const emptyRow = rowOf(emptyHTML, 'tests');
ok(emptyRow && !/data-icon="check"/.test(emptyRow) && !/rc-tone-ok/.test(emptyRow),
  'kanıtsız test satırı yeşil/✓ görünmüyor');

// ── 7) non_test kaydı kanıt sayılmaz + bozuk kanıt 'pass' olamaz ────────────
const nonTestMsg = makeMsg([tool({ testResult: testResult({ kind: 'non_test', runner: '', evidence: 'unverified', reason: 'non-test', passed: 0, testsRun: 0 }) })]);
const nonTestModel = RC.resultCardModel(nonTestMsg, files, stats);
ok(nonTestModel.testEvidence === 'none', 'non_test kaydı test kanıtı sayılmadı', nonTestModel.testEvidence);
const bogus = RC.rcTestRecord({ evidence: 'PASS', passed: 99, failed: -3, testsRun: 'x' });
ok(bogus && bogus.evidence === 'unverified' && bogus.failed === 0 && bogus.testsRun === 0,
  'bozuk/yazım hatalı kanıt unverified\'a düşer', JSON.stringify(bogus));
// B02 `pass` değişmezleri tüketicide de doğrulanır: sıfır testli ya da düşen
// testli bir kayıt "pass" dese bile kabul edilmez (yeşil gösteremez).
const fakePassZero = RC.rcTestRecord({ kind: 'test', evidence: 'pass', reason: 'ok', parseable: true, exitCode: 0, testsRun: 0, passed: 0, failed: 0, skipped: 0 });
ok(fakePassZero.evidence === 'unverified', 'sıfır testli sahte pass kabul edilmedi', fakePassZero.evidence);
const fakePassDirty = RC.rcTestRecord({ kind: 'test', evidence: 'pass', reason: 'ok', parseable: true, exitCode: 0, testsRun: 3, passed: 2, failed: 1, skipped: 0 });
ok(fakePassDirty.evidence === 'unverified', 'düşen testli sahte pass kabul edilmedi', fakePassDirty.evidence);
const fakePassExit = RC.rcTestRecord({ kind: 'test', evidence: 'pass', reason: 'ok', parseable: true, exitCode: 1, testsRun: 3, passed: 3, failed: 0, skipped: 0 });
ok(fakePassExit.evidence === 'unverified', 'çıkışı 0 olmayan sahte pass kabul edilmedi', fakePassExit.evidence);

// ── 8) izin reddi (B04) karta girer, karar kısmiye iner ────────────────────
const denialMsg = makeMsg([
  tool({ id: 'd1', status: 'err', name: 'bash', display: 'bash — izin profili: edit', output: 'İZİN VERİLMEDİ (profil: edit — kabuk kapalı). Bu çağrı ÇALIŞTIRILMADI.', testResult: undefined }),
]);
const denialModel = RC.resultCardModel(denialMsg, files, stats);
ok(denialModel.denials.length === 1 && denialModel.denials[0].profile === 'edit',
  'profil reddi karta taşındı', JSON.stringify(denialModel.denials));
ok(denialModel.status === 'partial', 'red varken karar kısmi (yeşil değil)', denialModel.status);
const denialHTML = RC.resultCardHTML(denialMsg, 0, ui, files, stats);
ok(/data-rc-row="denials"/.test(denialHTML) && /İzin reddi/.test(denialHTML), 'izin reddi satırı çizildi');

// ── 9) süre/harcama yoksa uydurma yok ──────────────────────────────────────
const bareMsg = makeMsg([tool({ testResult: undefined })], { agent: { mode: 'build', reason: 'done', steps: 1, tool_calls: 1 }, cost: null });
const bareModel = RC.resultCardModel(bareMsg, [], {});
ok(bareModel.durationMs === null && bareModel.spend === null, 'süre/harcama kaydı yoksa null');
const bareHTML = RC.resultCardHTML(bareMsg, 0, ui, [], {});
ok(/süre kaydı yok/.test(bareHTML) && /maliyet bilgisi yok/.test(bareHTML),
  'eksik süre/harcama "kayıt yok" der (uydurma sayı yok)');
ok(/değişiklik yok/.test(bareHTML), 'dosya değişmediyse "değişiklik yok"');

// ── 10) katlanmış kart + açık satır durumu HTML'e yansır ──────────────────
const uiOpen = { closed: true, rows: new Set(['tests']) };
const openHTML = RC.resultCardHTML(skipMsg, 3, uiOpen, files, stats);
ok(/data-rc-closed="1"/.test(openHTML), 'kapalı kart data-rc-closed=1 taşıyor');
ok(/data-rc-toggle="1" aria-expanded="false"/.test(openHTML), 'kapalı kartın başlığı aria-expanded=false');
ok(/data-rc-row="tests"[^>]*aria-expanded="true"/.test(openHTML), 'açık satır aria-expanded=true');
ok(/id="rcp-3-tests"/.test(openHTML), 'satır paneli aria-controls ile eşleşiyor');

// ── 11) imza: kanıt/harcama değişince farklı (bayat kart yok) ──────────────
const sigA = RC.resultCardSig(passMsg);
const sigB = RC.resultCardSig(skipMsg);
ok(sigA !== sigB, 'kanıt değişince kart imzası değişir');
const sigC = RC.resultCardSig(makeMsg([tool()], { cost: { usd: 0.5, priced: true, tokens: { total: 9 } } }));
ok(sigA !== sigC, 'harcama değişince kart imzası değişir');

// ── 12) klavye + bağlantı sözleşmesi (kaynak) ──────────────────────────────
ok(/<button type="button" class="rc-row" data-rc-row=/.test(appSrc), 'satırlar <button> (native Tab/Enter/Space)');
ok(/data-rc-toggle="1" aria-expanded=/.test(appSrc), 'kart başlığı aria-expanded taşıyan <button>');
ok(/aria-controls="\$\{pid\}"/.test(appSrc), 'satır aria-controls ile paneli işaret ediyor');
ok(/resultCardEscape\(cardEl\)/.test(appSrc) && /e\.key === 'Escape'/.test(appSrc),
  '#messages Esc yolunu resultCardEscape\'e bağlıyor');
ok(/\[data-resultcard\]/.test(appSrc) && /e\.stopPropagation\(\)/.test(appSrc),
  'Esc yalnız kart içinde çalışır ve global dinleyicilere sızmaz');
ok(/\[data-rc-row\]/.test(appSrc) && /resultCardToggleRow\(rcRow, chat\)/.test(appSrc),
  'satır tıklaması delege edilmiş');
ok(/\[data-rc-toggle\]/.test(appSrc) && /resultCardToggle\(rcToggle, chat\)/.test(appSrc),
  'kart başlığı tıklaması delege edilmiş');
ok(/\.rc-head:focus-visible, \.rc-row:focus-visible/.test(cssSrc), 'görünür odak halkası CSS\'te');
ok(/\.rc-panel\[hidden\] \{ display: none; \}/.test(cssSrc), 'panel hidden iken gizli (aria ile tutarlı)');
ok(/\.rc-card\[data-rc-closed="1"\] \.rc-body \{ display: none; \}/.test(cssSrc), 'kapalı kart gövdesi CSS ile gizli');
ok(/resultCardHTML\(m, idx, rcUiOf\(m\), runChangedFiles\(m\), runFileStats\(m\)\)/.test(appSrc),
  'kart messageHTML\'e mevcut dosya/süre kaynağıyla bağlı');
ok(/card\.testResult = rec/.test(appSrc), 'testResult tool_result yolunda karta iliştiriliyor');
ok(/'C' \+ SIG_SEP \+ resultCardSig\(m\)/.test(appSrc), 'kart imzası kabuk imzasına girdi');

// ── 13) sözlük akışı: yeni metinler + İngilizce sızıntı yok ────────────────
const dynSrc = fs.readFileSync(path.join(ROOT, 'shared', 'locales', 'en--dynamic.js'), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', 'globalThis', dynSrc + '\n;return module.exports;')(mod, mod.exports, globalThis);
const en = mod.exports || {};
const NEEDED = [
  'Koşu sonucu', 'Değişiklik', 'Testler', 'Kanıtlanmamış', 'Süre', 'Harcama', 'İzin reddi',
  'test kanıtı yok', 'doğrulandı', 'doğrulanmadı', 'kısmi', 'durduruldu', 'geçti', 'yok',
  'dosya', 'token', 'fiyat yok', 'maliyet bilgisi yok', 'süre kaydı yok', 'girdi', 'önbellek', 'çıktı',
  'sıfır test', 'yalnız atlanan test', 'atlanan test var', 'geçen test yok', 'ayrıştırılamadı',
  'çıkış kodu ≠ 0', 'çıkış kodu bilinmiyor', 'test düştü',
];
const TR = /[çğıöşüÇĞİÖŞ]/;
const missing = NEEDED.filter((k) => !(k in en));
ok(missing.length === 0, 'en--dynamic.js: sonuç kartı anahtarları tam', missing.join(' | '));
const badValues = NEEDED.filter((k) => k in en && (String(en[k]) === k && TR.test(k) || TR.test(String(en[k]))));
ok(badValues.length === 0, 'en değerleri çevrilmiş (Türkçe harf/kimlik yok)', badValues.join(' | '));
const notInSource = NEEDED.filter((k) => !appSrc.includes(k));
ok(notInSource.length === 0, 'kaynak metinler app.js\'te geçiyor (bayat anahtar yok)', notInSource.join(' | '));

// Blokta sözlük dışı İNGİLİZCE kullanıcı metni aranmaz: yalnız tanımlayıcı
// (kanıt kodu, sınıf adı, ikon adı) İngilizce olabilir. İki ölçüm:
//   a) kaynakta ÇOK SÖZCÜKLÜ İngilizce arayüz cümlesi (tek sözcükler durum
//      kodu/anahtar olabilir: 'pass', 'partial', 'changes' …),
//   b) üretilen HTML'in GÖRÜNEN metninde İngilizce arayüz sözcüğü.
const BANNED_PHRASES = [
  'run result', 'no test evidence', 'no changes', 'not verified', 'zero tests',
  'no passing tests', 'could not be parsed', 'exit code', 'test failed',
  'no cost data', 'no price', 'no duration data', 'permission denial',
  'some tests skipped', 'skipped-only tests',
];
const literals = [];
for (const m of block.matchAll(/(['"])((?:\\.|(?!\1)[^\\\r\n])*)\1/g)) literals.push(m[2]);
const leaked = literals.filter((s) => BANNED_PHRASES.includes(s.trim().toLowerCase()));
ok(leaked.length === 0, 'kaynakta İngilizce arayüz cümlesi yok', leaked.join(' | '));

// Görünen metin: etiketler sökülür, ardından İngilizce arayüz sözcükleri
// aranır. 'token' teknik terimdir ve sözlükte karşılığı vardır (girdi).
const BANNED_WORDS = new Set([
  'changes', 'duration', 'spend', 'verified', 'unverified', 'partial', 'stopped',
  'passed', 'skipped', 'failed', 'file', 'files', 'none', 'cached', 'input', 'output',
]);
function visibleText(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();
}
const visibleSamples = [passHTML, skipHTML, failHTML, emptyHTML, denialHTML, bareHTML].map(visibleText).join(' ');
const visibleLeak = [...BANNED_WORDS].filter((w) => new RegExp('\\b' + w + '\\b', 'i').test(visibleSamples));
ok(visibleLeak.length === 0, 'kartın görünen metninde İngilizce arayüz sözcüğü yok', visibleLeak.join(' | '));

// ── özet ────────────────────────────────────────────────────────────────────
const total = pass + fail;
if (fail) {
  console.log('\nresultcard: FAIL ' + pass + '/' + total);
  process.exit(1);
}
console.log('\nresultcard: PASS ' + pass + '/' + total);
