#!/usr/bin/env node
// a11y-gate.mjs — C11 "Türkçe ve erişilebilirlik geçidi aç" (ÇEVRİMDIŞI).
//
// NEDEN: Erişilebilirlik sessizce bozulur. Bir satır <div>'e dönüşse, Esc
// yolu düşse, durum sözcüğü aria-live dışında kalsa ya da yeni metin İngilizce
// sözlüğe girmezse hiçbir şey "kırılmaz" — yalnız klavye ve ekran okuyucu
// kullanıcısı kaybeder. Bu kapı BEŞ ana yüzeyi kaynak/sözleşme düzeyinde ölçer:
//
//   B09  başlangıç yolları (onboarding kartları + durum satırı)
//   C01/C04 plan/ölçüt paneli (kabul ölçütleri satırı + hedef paneli)
//   B06/C09 sonuç kartı (kanıt satırları + tarayıcı kanıtı)
//   B10  geri alma önizlemesi (şerit + diyalog)
//   C06  dışa giden bağlam raporu (RENDERER YÜZEYİ YOK; CLI raporu — dürüst
//        "N/A" olarak yazılır, sahte bir ARIA yüzeyi uydurulmaz)
//
// İddialar: her etkileşim öğesi native <button>/<a> ya da role+tabindex+Enter/
// Space; ikon-only düğmeler aria-label/title taşır; kaplamalar Esc ile kapanır
// ve odağı geri verir; her yüzey sınıfının görünür odak kuralı vardır; durum
// değişimleri aria-live/role=status ile duyurulur; İngilizce sözlük bu
// yüzeylerin her metnini kapsar; RTL metin dir="auto" taşıyan kaplarda yazılır
// ve kök dir="rtl" ZORLANMAZ; %200 için içerik yazısı göreli birim + kırpmasız
// akar. Gerçek ekran okuyucu ve %200 tarayıcı büyütmesi CANLI koşudur; bu kapı
// onları KOŞMAZ, adlarıyla belgeye bırakır (docs/ERISILEBILIRLIK.md).
//
// Kullanım: node tools/a11y-gate.mjs [--quiet]
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extract, readDict } from './i18n-extract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) {
    pass += 1;
    if (!quiet) console.log('  PASS  ' + label);
    return true;
  }
  fail += 1;
  failures.push(label + (detail === undefined ? '' : ' — ' + String(detail)));
  console.log('  FAIL  ' + label + (detail === undefined ? '' : ' — ' + String(detail)));
  return false;
}
function info(line) { if (!quiet) console.log(line); }

// ── beş yüzeyin durum tablosu ─────────────────────────────────────────────
const SURFACE_KEYS = ['b09', 'crit', 'card', 'rev', 'c06'];
const SURFACE_NAMES = {
  b09: 'Başlangıç yolları (B09)',
  crit: 'Plan/ölçüt paneli (C01/C04)',
  card: 'Sonuç kartı (B06/C09)',
  rev: 'Geri alma önizlemesi (B10)',
  c06: 'Dışa giden rapor (C06)',
};
const surfaceState = {};
for (const k of SURFACE_KEYS) {
  surfaceState[k] = { keyboard: true, aria: true, i18n: true, rtl: true, zoom: true };
}
function okS(surface, dimension, cond, label, detail) {
  if (!cond) surfaceState[surface][dimension] = false;
  return ok(cond, label, detail);
}
function naS(surface, dimension) { surfaceState[surface][dimension] = 'n/a'; }

// ── kaynaklar ─────────────────────────────────────────────────────────────
const appSrc = read('renderer/app.js');
const htmlSrc = read('renderer/index.html');
const cssRaw = read('renderer/styles.css');
const provSrc = read('renderer/providers.js');
const cliSrc = read('cli/commands.js');
const agentSrc = read('providers/agent.js');
const i18nDoc = read('docs/I18N.md');
const outboundDoc = read('docs/OUTBOUND-BAGLAM.md');
const a11yDocPath = path.join(ROOT, 'docs', 'ERISILEBILIRLIK.md');
const a11yDoc = fs.existsSync(a11yDocPath) ? fs.readFileSync(a11yDocPath, 'utf8') : '';

// Yorumları çıkar: statik iddialar ÇALIŞAN kodu ölçer, açıklamayı değil.
function stripJsComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"\\])\/\/[^\n]*/g, '$1');
}
function stripCssComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}
const appCode = stripJsComments(appSrc);
const htmlCode = htmlSrc.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
const cssCode = stripCssComments(cssRaw);

function sliceBetween(src, a, b) {
  const i = src.indexOf(a);
  if (i < 0) return '';
  const j = src.indexOf(b, i + a.length);
  return j < 0 ? '' : src.slice(i, j);
}
const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

// ── 1) yüzeylerin kaynak aralıkları ──────────────────────────────────────
info('a11y · yüzey kaynak aralıkları');

const b09App = sliceBetween(appSrc, '// ── ilk açılış sihirbazı', 'function wireParityExtras');
const b09Prov = sliceBetween(provSrc, 'const START_REASON_TEXT', 'async function startPath');
const b09Html = sliceBetween(htmlSrc, '<div id="modalOnboard"', '<!-- ───────────────────── plan kapısı');
const critConst = sliceBetween(appSrc, 'const RC_CRITERIA_STATUS', 'function rcCriteriaMeta');
const critTarget = sliceBetween(appSrc, 'const RC_TARGET_OLD', '// Test kaydı SÜZÜLÜR');
const critRows = sliceBetween(appSrc, "let criteriaRow = '';", '// C09 — tarayıcı kanıtı satırı');
const cardBlock = sliceBetween(appSrc, 'const RC_EVIDENCE', '// <<< resultcard-model');
const revBlock = sliceBetween(appSrc, 'function revertStripHTML', 'function applyRevert');
const oldFileBlock = sliceBetween(appSrc, 'body.dataset.oldVersion', 'function closeFileModal');

ok(!!b09App && !!b09Prov && !!b09Html, 'B09 kaynak aralıkları bulundu');
ok(!!critConst && !!critTarget && !!critRows, 'C01/C04 kaynak aralıkları bulundu');
ok(!!cardBlock && cardBlock.includes('function resultCardHTML('), 'B06/C09 sonuç kartı bloğu bulundu');
ok(!!revBlock && revBlock.includes('function revertPreviewHTML('), 'B10 geri alma bloğu bulundu');

// ── 2) klavye ve ARIA sözleşmesi ─────────────────────────────────────────
info('a11y · klavye / ARIA');

// B09 — üç kart native <button>, aria-pressed, ok tuşları, durum canlı bölge.
okS('b09', 'keyboard',
  (b09App.match(/<button type="button" class="ob-job" data-obpath=/g) || []).length === 3,
  'B09: üç başlangıç yolu kartı native <button type="button">');
okS('b09', 'keyboard', /aria-pressed=/.test(b09App) && /ArrowUp/.test(b09App) && /ArrowDown/.test(b09App),
  'B09: kartlarda aria-pressed + ok tuşlarıyla odak taşıma');
okS('b09', 'keyboard', /detail\.querySelector\('input, button'\)/.test(b09App),
  'B09: yol seçilince odak ayrıntıdaki ilk alana gider');
okS('b09', 'keyboard', /role="group" aria-label="Başlangıç yolları"/.test(b09App),
  'B09: kart grubu role="group" + erişilebilir ad');
okS('b09', 'aria', /id="obPathStatus"[^>]*role="status" aria-live="polite"/.test(b09App),
  'B09: durum satırı role="status" aria-live="polite"');
okS('b09', 'aria', /role="dialog" aria-modal="true" aria-labelledby="obTitle"/.test(b09Html),
  'B09: sihirbaz role="dialog" aria-modal + aria-labelledby');
okS('b09', 'aria', /enterModal\(\$\('#modalOnboard'\)\)/.test(appCode),
  'B09: sihirbaz açılışında odak tuzağı (enterModal)');

// C01/C04 — ölçüt satırı ve hedef paneli native düğme, aria durumu eşli.
okS('crit', 'keyboard', /<button type="button" class="rc-test rc-crit/.test(critRows),
  'C01/C04: kabul ölçütü satırı native <button>');
okS('crit', 'keyboard', /aria-expanded="false" aria-controls="\$\{tid\}"/.test(critRows),
  'C01/C04: ölçüt satırı aria-expanded + aria-controls taşır');
okS('crit', 'keyboard', /<button type="button" class="rc-target" data-rc-target=/.test(critTarget),
  'C04: hedef yuvası gerçek hedefte native <button>');
okS('crit', 'keyboard', /data-rc-target="\$\{kind\}" role="note"/.test(critTarget),
  'C04: çözülemeyen hedef tıklanabilir DEĞİL, role="note" ile neden yazar');
okS('crit', 'keyboard', /resultCardEscape\(cardEl\)/.test(appCode) && /\[data-rc-crit\]\[aria-expanded="true"\]/.test(appCode),
  'C04: Esc önce açık hedef panelini kapatır');
okS('crit', 'aria', /aria-label="Plan geri bildirimi" dir="auto"/.test(appCode),
  'C01: plan geri bildirimi alanı adlandırılmış ve dir="auto"');
okS('crit', 'keyboard', /<button class="ac-btn primary" data-plan-approve="1">/.test(appCode),
  'C01: plan onayı native <button>');

// B06/C09 — kart başlığı/satırları düğme, durum sözcükleri ve canlı akış.
okS('card', 'keyboard', /<button type="button" class="rc-row" data-rc-row=/.test(cardBlock),
  'B06: sonuç kartı satırları native <button>');
okS('card', 'keyboard', /<button type="button" class="rc-head" data-rc-toggle="1"/.test(cardBlock),
  'B06: kart başlığı native <button> + aria-expanded/aria-controls');
okS('card', 'keyboard', /resultCardEscape\(cardEl\)/.test(appCode),
  'B06: kart içinde Esc yolu bağlı');
okS('card', 'aria', /id="messages" class="messages" role="log" aria-live="polite" aria-relevant="additions text"/.test(htmlCode),
  'B06/C09: #messages role="log" aria-live="polite" (durum değişimleri duyurulur)');
okS('card', 'aria', /RC_EVIDENCE = \{[^}]*doğrulanmadı/.test(cardBlock) && /RC_VERDICT = \{[^}]*kısmi/.test(cardBlock),
  'B06: test kararı renk dışında sözcükle de yazılır (doğrulanmadı/kısmi)');
okS('card', 'aria', /'İzin reddi'/.test(cardBlock) && /'eski kanıt'/.test(cardBlock),
  'B06: izin reddi ve eski kanıt durum sözcükleri var');
okS('card', 'aria', /alt="\$\{v\.width\} px \$\{esc\(label\)\} görüntüsü"/.test(cardBlock),
  'C09: tarayıcı kanıtı görüntüleri alt metni taşır');
okS('card', 'aria', /role="status"/.test(sliceBetween(appSrc, 'function partHTML', 'function msgTailHTML')),
  'B06: araç toplu sonuç şeridi role="status"');

// B10 — şerit canlı durum, önizleme diyaloğu Esc + odak iadesi.
okS('rev', 'keyboard', /<div class="rv-strip" data-revert-strip role="status">/.test(revBlock),
  'B10: geri alma şeridi role="status"');
okS('rev', 'keyboard', /<button class="rv-btn" data-revert-redo="1" type="button"/.test(revBlock),
  'B10: Yinele native <button>');
okS('rev', 'keyboard', /<button class="icon-btn rv-x" data-revert-keep="1" type="button"[^>]*aria-label="Şeridi kapat"/.test(revBlock),
  'B10: şerit kapat ikon düğmesi aria-label taşır');
okS('rev', 'keyboard', /<div class="modal wide rvp-modal" role="dialog" aria-modal="true" aria-labelledby="rvpTitle">/.test(revBlock),
  'B10: önizleme role="dialog" aria-modal + aria-labelledby');
okS('rev', 'keyboard', /closeRevertPreview\(\)/.test(appCode) && /rvpMask && !rvpMask\.classList\.contains\('hidden'\)/.test(appCode),
  'B10: Esc önizlemeyi kapatır (global Esc zinciri)');
okS('rev', 'keyboard', /function exitModal\(mask\)[\s\S]*?prev\.focus\(\)/.test(appCode),
  'B10: kapanışta odak açan öğeye döner (exitModal)');
okS('rev', 'keyboard', /function trapModalTab\(e\)/.test(appCode),
  'B10: açık modalda Tab içeride döner');
okS('rev', 'keyboard', /<label class="rvp-row rvp-\$\{statusClass\(f\)\}">/.test(revBlock),
  'B10: onay kutuları erişilebilir <label> içinde');

// İkon-only düğme taraması: beş yüzeyin ürettiği HTML'de görünür metni
// olmayan her <button> aria-label ya da title taşımalı.
function iconOnlyMissing(text, tag) {
  const out = [];
  const re = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
  let m;
  while ((m = re.exec(text))) {
    const attrs = m[1];
    let inner = m[2]
      .replace(/\$\{ICON\([^}]*\)\}/g, '')
      .replace(/<[^>]+>/g, '');
    inner = inner.replace(/\$\{[^}]*\}/g, 'X').trim();
    if (inner) continue; // görünür metin (ya da dinamik etiket) var
    if (/\baria-label=/.test(attrs) || /\btitle=/.test(attrs)) continue;
    out.push(tag + ': ' + norm(attrs).slice(0, 80));
  }
  return out;
}
const iconMiss = [
  ...iconOnlyMissing(b09App, 'B09'),
  ...iconOnlyMissing(critRows + critTarget, 'C01/C04'),
  ...iconOnlyMissing(cardBlock, 'B06'),
  ...iconOnlyMissing(revBlock, 'B10'),
];
okS('b09', 'aria', !iconMiss.some((x) => x.startsWith('B09:')), 'B09: ikon-only düğmeler etiketli', iconMiss.join(' | '));
okS('crit', 'aria', !iconMiss.some((x) => x.startsWith('C01/C04:')), 'C01/C04: ikon-only düğmeler etiketli', iconMiss.join(' | '));
okS('card', 'aria', !iconMiss.some((x) => x.startsWith('B06:')), 'B06: ikon-only düğmeler etiketli', iconMiss.join(' | '));
okS('rev', 'aria', !iconMiss.some((x) => x.startsWith('B10:')), 'B10: ikon-only düğmeler etiketli', iconMiss.join(' | '));

// role="button" taşıyan öğe native düğme değilse tabindex + Enter/Space yolu
// gerekir. Beş yüzeyde böyle bir öğe OLMAMALI (hepsi native).
function customRole(text) {
  return [...text.matchAll(/<([a-z0-9]+)([^>]*\brole="(?:button|tab|switch)"[^>]*)>/gi)]
    .filter((m) => !/^(button|a)$/i.test(m[1]));
}
const custom = [
  ...customRole(b09App), ...customRole(critRows), ...customRole(cardBlock), ...customRole(revBlock),
];
okS('b09', 'keyboard', custom.length === 0, 'B09: role=button taklidi yok (native düğme)', custom.map((m) => m[0]).join(' | '));
okS('crit', 'keyboard', custom.length === 0, 'C01/C04: role=button taklidi yok', custom.map((m) => m[0]).join(' | '));
okS('card', 'keyboard', custom.length === 0, 'B06: role=button taklidi yok', custom.map((m) => m[0]).join(' | '));
okS('rev', 'keyboard', custom.length === 0, 'B10: role=button taklidi yok', custom.map((m) => m[0]).join(' | '));

// Görünür odak: global kural + yüzeye özel kurallar.
okS('card', 'keyboard', /button:focus-visible, \[role="button"\]:focus-visible/.test(cssCode),
  'genel görünür odak kuralı (button/role=button)');
okS('card', 'keyboard', /\.rc-head:focus-visible, \.rc-row:focus-visible/.test(cssCode),
  'B06: .rc-head/.rc-row görünür odak halkası');
okS('crit', 'keyboard', /\.rc-crit:focus-visible, \.rc-target:focus-visible/.test(cssCode),
  'C04: .rc-crit/.rc-target görünür odak halkası');
okS('rev', 'keyboard', /input\[type="checkbox"\]:focus-visible/.test(cssCode),
  'B10: onay kutusu görünür odak halkası');
okS('b09', 'keyboard', /\.ob-job:hover/.test(cssCode) && /button:focus-visible/.test(cssCode),
  'B09: .ob-job düğmeleri global odak halkasını alır');

// ── 3) RTL: içerik kapları dir="auto", kök LTR ───────────────────────────
info('a11y · RTL');

okS('b09', 'rtl', /<input id="obLocalUrl"[^>]*dir="ltr"/.test(b09App)
  && /<input id="obOwnUrl"[^>]*dir="ltr"/.test(b09App)
  && /<input id="obOwnKey"[^>]*dir="ltr"/.test(b09App),
  'B09: URL/anahtar alanları teknik içerik olarak dir="ltr"');
okS('crit', 'rtl', (norm(critRows).match(/dir="auto"/g) || []).length >= 2,
  'C01/C04: ölçüt satırı ve hedef önizlemesi dir="auto"');
okS('card', 'rtl', /class="rc-burl"[^>]*dir="auto"/.test(cardBlock)
  && /<ol class="rc-bsteps" dir="auto">/.test(cardBlock),
  'C09: tarayıcı adresi ve adım listesi dir="auto"');
okS('rev', 'rtl', (revBlock.match(/dir="auto"/g) || []).length >= 4,
  'B10: şerit gövdesi + önizleme satırları/farkları dir="auto"');
const msgBodies = (norm(appSrc).match(/class="msg-body[^"]*"[^>]*dir="auto"/g) || []).length;
okS('card', 'rtl', msgBodies >= 4, 'içerik kapları: kullanıcı/model metni dir="auto"', msgBodies + ' kap');
okS('card', 'rtl', /<textarea id="input"[^>]*dir="auto"/.test(htmlCode),
  'besteci (görev/istek metni) dir="auto"');

okS('card', 'rtl', !/<html\b[^>]*\bdir=/.test(htmlCode),
  'index.html kökte dir ZORLAMAZ (varsayılan LTR)');
okS('card', 'rtl', /function enforceLtrRoot\(\)/.test(appCode)
  && /setAttribute\('dir', 'ltr'\)/.test(appCode)
  && /RemonaI18N\.onChange\(enforceLtrRoot\)/.test(appCode)
  && /attributeFilter: \['dir'\]/.test(appCode),
  'renderer kökü LTR sabitler (I18N.md: yerleşim aynalanmaz)');
okS('card', 'rtl', !/(?:setAttribute\(['"]dir['"],\s*['"]rtl['"]\)|\.dir\s*=\s*['"]rtl['"]|"rtl")/.test(
  stripJsComments(htmlSrc) + stripJsComments(appSrc) + stripCssComments(cssRaw)),
  'renderer kaynakları dir="rtl" yazmaz');
ok(/değiştirilmez/.test(i18nDoc) && /yerleşim aynalanmaz/.test(i18nDoc),
  'docs/I18N.md: dir değiştirilmez, yerleşim aynalanmaz (politika yazılı)');

// ── 4) %200 büyütme: göreli yazı + kırpmasız akış ────────────────────────
info('a11y · %200 büyütme (statik)');

function cssRules(src) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    const sel = norm(m[1]);
    if (!sel || sel.startsWith('@')) continue;
    out.push({ sel, body: m[2] });
  }
  return out;
}
function decls(body) {
  return body.split(';').map((x) => x.trim()).filter(Boolean).map((x) => {
    const i = x.indexOf(':');
    return i < 0 ? { prop: x, value: '' } : { prop: norm(x.slice(0, i)), value: norm(x.slice(i + 1)) };
  });
}
const CSS_RULES = cssRules(cssCode);
const rulesFor = (sel) => CSS_RULES.filter((r) => r.sel === sel);

const ZOOM_SELECTORS = {
  b09: ['.ob-page p', '.ob-job'],
  crit: ['.rc-crit', '.rc-target', '.rc-target-snip', '.rc-target-go',
    '.approval-card .ac-main b', '.approval-card .ac-main small',
    '.approval-card .ac-feedback textarea', '.approval-card .ac-btn', '.approval-card .ac-state'],
  card: ['.rc-head', '.rc-row', '.rc-note', '.rc-test, .rc-unv', '.rc-meta-line',
    '.rc-browser-head', '.rc-burl', '.rc-bview-w', '.rc-bshot figcaption', '.rc-bmiss',
    '.rc-bref', '.rc-bsteps', '.rc-breason', '.msg-body', '.msg-body h3', '.msg-body h4',
    '.msg-body h5, .msg-body h6', '.msg-body code.inline', '.msg-body table', '.msg-body th',
    '.composer-box textarea'],
  rev: ['.rv-strip', '.rv-file', '.rv-note', '.rv-btn', '.rvp-lead', '.rvp-empty', '.rvp-h',
    '.rvp-row', '.rvp-path', '.rvp-tag', '.rvp-diff', '.rvp-hint', '.rvp-foot-note'],
};
for (const [surface, sels] of Object.entries(ZOOM_SELECTORS)) {
  for (const sel of sels) {
    const rules = rulesFor(sel);
    okS(surface, 'zoom', rules.length > 0, 'CSS kuralı var: ' + sel);
    for (const r of rules) {
      const px = decls(r.body).filter((d) => d.prop === 'font-size' && /^-?[\d.]+px$/i.test(d.value));
      okS(surface, 'zoom', px.length === 0, 'göreli yazı boyu: ' + sel, px.map((d) => d.prop + ':' + d.value).join(','));
    }
  }
}

// Metin kapları sabit yükseklikle kesilmez; tek satır kırpma yalnız tam değeri
// title ile taşıyan teknik çiplerde kabul edilir.
const TEXT_CONTAINERS = [
  '.rc-head', '.rc-row', '.rc-note', '.rc-test, .rc-unv', '.rc-meta-line', '.rc-browser-head',
  '.rc-bsteps', '.rc-crit', '.rc-target', '.rv-strip', '.rvp-row', '.rvp-path', '.rvp-hint',
  '.rvp-foot-note', '.msg-body', '.composer-box textarea', '.ob-page p', '.ob-job',
  '.approval-card .ac-main small', '.approval-card.plan-card .ac-main small',
];
for (const sel of TEXT_CONTAINERS) {
  for (const r of rulesFor(sel)) {
    const ds = decls(r.body);
    const fixed = ds.filter((d) => d.prop === 'height' && !/^(auto|100%|inherit)$/i.test(d.value));
    okS(sel.startsWith('.rv') ? 'rev' : sel.startsWith('.ob') ? 'b09' : sel.startsWith('.approval') ? 'crit' : 'card',
      'zoom', fixed.length === 0, 'sabit yükseklik yok: ' + sel, fixed.map((d) => d.value).join(','));
    const clip = ds.some((d) => d.prop === 'overflow' && /hidden/.test(d.value))
      && ds.some((d) => d.prop === 'white-space' && /nowrap/.test(d.value));
    okS(sel.startsWith('.rv') ? 'rev' : sel.startsWith('.ob') ? 'b09' : sel.startsWith('.approval') ? 'crit' : 'card',
      'zoom', !clip, 'metin kırpılmaz (overflow:hidden + nowrap yok): ' + sel);
  }
}
for (const sel of ['.rc-burl', '.rc-target-snip', '.rvp-path']) {
  const clip = rulesFor(sel).some((r) => {
    const ds = decls(r.body);
    return ds.some((d) => d.prop === 'overflow' && /hidden/.test(d.value))
      && ds.some((d) => d.prop === 'white-space' && /nowrap/.test(d.value));
  });
  okS(sel === '.rvp-path' ? 'rev' : 'card', 'zoom', !clip, 'uzun metin sarar: ' + sel);
}
okS('card', 'zoom', /overflow-y: auto/.test((rulesFor('.composer-box textarea')[0] || {}).body || ''),
  'besteci metni taşınca kaydırılır (kırpılmaz)');
okS('card', 'zoom', /class="rv-file" title=/.test(revBlock) && /class="rc-bref" title=/.test(cardBlock),
  'tek satır kırpılan teknik çipler tam değeri title ile taşır');

// ── 5) i18n: İngilizce ana dil her yüzey metnini kapsar ──────────────────
info('a11y · i18n kapsamı');

const catalog = extract();
const EN = readDict('en') || {};
function surfaceParts(parts) {
  // YORUMLAR ARAYÜZ DEĞİLDİR: kaynak kodun tamamı taranırken yorum satırları
  // katalog anahtarlarının alt dizesini taşıyabiliyor ("görüntü: her mesaj…",
  // "etiket + değer"). Bu, gerçek bir çeviri eksiği değildir; kısa anahtarlar
  // için yanlış kırmızı üretir. Yalnız tam-satır yorumları ve satır başındaki
  // blok yorumlarını at — dize içindeki `https://` gibi metin korunur.
  const text = parts
    .map((x) => (typeof x === 'string' ? x : ''))
    .join('\n')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/^\s*\/\*[\s\S]*?\*\/\s*$/gm, '')
    .replace(/^\s*\*.*$/gm, '');
  return norm(text);
}
const I18N_PARTS = {
  b09: [b09App, b09Prov, b09Html],
  crit: [critConst, critTarget, critRows, oldFileBlock, sliceBetween(appSrc, '// Plan onayı — reMona', 'const metaBits = [];')],
  card: [cardBlock],
  rev: [revBlock],
};
const I18N_MIN = { b09: 100, crit: 35, card: 80, rev: 45 };
const i18nTable = [];
for (const key of ['b09', 'crit', 'card', 'rev']) {
  const text = surfaceParts(I18N_PARTS[key]);
  const keys = [...catalog.keys()].filter((k) => k[0] !== '@' && text.includes(k));
  const missing = keys.filter((k) => !Object.prototype.hasOwnProperty.call(EN, k));
  okS(key, 'i18n', keys.length >= I18N_MIN[key], `${SURFACE_NAMES[key]}: yüzey metni kataloğa girdi (${keys.length})`);
  okS(key, 'i18n', missing.length === 0, `${SURFACE_NAMES[key]}: eksik EN anahtarı yok`, missing.slice(0, 6).join(' | '));
  i18nTable.push(`${SURFACE_NAMES[key]}: ${keys.length - missing.length}/${keys.length}`);
}
ok(!fs.existsSync(path.join(ROOT, 'shared', 'locales', 'tr.js')),
  'TR kaynak dildir: ayrı sözlük yok (kaynak metin = anahtar)');
ok(/<html lang="tr">/.test(htmlCode), 'index.html kaynak dili tr olarak işaretli');
ok(/Ana dil İngilizce/.test(i18nDoc) && /kaynak dil\s+Türkçe/.test(i18nDoc),
  'docs/I18N.md: ana dil İngilizce, kaynak dil Türkçe');
const i18nAt = htmlCode.indexOf('../shared/i18n.js');
const enAt = htmlCode.indexOf('../shared/locales/en.js');
const dynAt = htmlCode.indexOf('../shared/locales/en--dynamic.js');
const appAt = htmlCode.indexOf('<script src="app.js"></script>');
ok(i18nAt >= 0 && enAt > i18nAt && dynAt > enAt && appAt > dynAt,
  'index.html: i18n motoru + en/en--dynamic app.js\'ten ÖNCE yüklenir');

// ── 6) C06 dışa giden rapor: renderer yüzeyi YOK — dürüst N/A ────────────
info('a11y · C06 dışa giden bağlam');
ok(!/outbound/i.test(appSrc) && !/outbound/i.test(htmlSrc),
  'C06: renderer\'da dışa aktarım yüzeyi YOK (UI kartı eklenmemiş)');
ok(/Renderer kartı bu pakette yoktur/.test(outboundDoc),
  'docs/OUTBOUND-BAGLAM.md: renderer kartı yokluğu yazılı');
ok(/commands\.outbound = async/.test(cliSrc) && /izin verilmeyen:/.test(cliSrc),
  'C06: rapor CLI\'da (remona outbound) reddedilenleri yazar');
ok(/c\.denials\.length/.test(cardBlock) && /'İzin reddi'/.test(cardBlock),
  'C06: canlı arayüzde dışa aktarım/izin reddi karşılığı sonuç kartındaki "İzin reddi" satırı');
ok(/unknown_outcome/.test(agentSrc) && /blocked/.test(agentSrc),
  'B07/C06: blocked/unknown sonucu koşu hatası olarak taşınır (mesaj günlüğü duyurur)');
naS('c06', 'keyboard'); naS('c06', 'aria'); naS('c06', 'i18n'); naS('c06', 'rtl'); naS('c06', 'zoom');

// ── 7) belge: yol haritası + dürüst CANLI boşluklar ─────────────────────
info('a11y · belge');
ok(!!a11yDoc, 'docs/ERISILEBILIRLIK.md var');
for (const [label, re] of [
  ['beş yüzey tablosu', /Beş yüzey/],
  ['klavye haritası', /Klavye haritası/],
  ['ARIA / canlı durum kuralları', /aria-live/],
  ['RTL politikası', /RTL politikası/],
  ['%200 politikası', /%200 büyütme politikası/],
  ['CANLI boşluk listesi', /CANLI boşluk/],
  ['ekran okuyucu boşluğu', /ekran okuyucu/],
  ['gerçek %200 koşusu boşluğu', /gerçek %200/],
  ['en yakın canlı kapı adı', /check:i18n-live/],
]) {
  ok(re.test(a11yDoc), 'belge: ' + label);
}
ok(/C06/.test(a11yDoc) && /CLI/.test(a11yDoc), 'belge: C06 CLI karşılığı yazılı');

// ── özet + beş yüzey tablosu ──────────────────────────────────────────────
const total = pass + fail;
console.log('');
console.log('— i18n kapsamı —');
for (const line of i18nTable) console.log('  ' + line);
console.log('');
console.log('— beş yüzey (klavye · ARIA · i18n · RTL · zoom) —');
const cell = (v) => (v === 'n/a' ? 'N/A' : v === true ? 'geçti' : 'KIRMIZI');
for (const k of SURFACE_KEYS) {
  const s = surfaceState[k];
  console.log('  ' + SURFACE_NAMES[k].padEnd(34) + ' '
    + cell(s.keyboard).padEnd(8) + cell(s.aria).padEnd(8) + cell(s.i18n).padEnd(8)
    + cell(s.rtl).padEnd(8) + cell(s.zoom));
}
console.log('');
if (fail) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${failures.slice(0, 8).join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
