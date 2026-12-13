#!/usr/bin/env node
// attachui-check.mjs — Sohbet ek/görsel yüzeyinin ZCode görsel sözleşmesini
// doğrular: composer ek şeridi, gönderilen mesajdaki ek karoları, görsel
// önizleme diyaloğu ve yetenek (eklenti/bağlam) çipleri.
//
// Neden kapı: bu yüzeyin sözleşmesi ZCode'un composer'ından sınıf sınıf
// çıkarıldı (48px karo / 14px hover rozeti / 80px sohbet karosu / hap çip).
// Ölçüler "yaklaşık" değil; biri değiştiğinde ekran sessizce ZCode'dan uzaklaşır
// ve bunu yalnızca gözle fark etmek mümkün olurdu.
//
// Kaynak denetimidir: Electron gerekmez. `--prove` kipi ihlal enjekte edilmiş
// kopyalar üzerinde kapının DÜŞTÜĞÜNÜ kanıtlar (kapı duyarlılığı zorunlu).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cssPath = path.join(root, 'renderer', 'styles.css');
const htmlPath = path.join(root, 'renderer', 'index.html');
const jsPath = path.join(root, 'renderer', 'app.js');

let pass = 0;
let fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass++; console.log('  PASS  ' + msg); }
  else { fail++; console.log('  FAIL  ' + msg); }
};

// Bir kural gövdesini bulur: secici + gövdede geçmesi gereken ipucu.
// Aynı secici dosyada birden çok kez geçebildiği için ipucu ZORUNLUDUR.
function block(css, selector, hint) {
  const needle = selector + ' {';
  const hits = [];
  let i = -1;
  while ((i = css.indexOf(needle, i + 1)) !== -1) {
    const end = css.indexOf('}', i);
    if (end === -1) continue;
    const body = css.slice(i, end);
    if (!hint || body.indexOf(hint) !== -1) hits.push(body);
  }
  return hits.length === 1 ? hits[0] : null;
}

function has(body, re) {
  return !!body && re.test(body);
}

function inspect(css, html, js) {
  const res = [];
  const check = (cond, msg) => res.push({ ok: !!cond, msg });

  // ── composer ek satırı ───────────────────────────────────────────────────
  const strip = block(css, '.att-strip', 'flex-wrap');
  check(strip, '.att-strip tanımlı');
  check(has(strip, /gap:\s*8px/), 'ek satırı boşluğu 8px (ZCode gap-2)');
  check(has(strip, /max-width:\s*100%/), 'ek satırı genişliği sınırlı (max-w-full)');

  // ── görsel karosu: 48px kare, 8px yarıçap ────────────────────────────────
  const thumb = block(css, '.att-thumb', 'object-fit');
  check(thumb, '.att-thumb tanımlı');
  check(has(thumb, /width:\s*48px/), 'composer görsel karosu 48px (ZCode size-12)');
  check(has(thumb, /height:\s*48px/), 'composer görsel karosu yüksekliği 48px');
  check(has(thumb, /border-radius:\s*var\(--r-2\)/), 'karo yarıçapı 8px (ZCode rounded-lg)');
  check(has(thumb, /box-shadow:\s*inset 0 0 0 1px var\(--border\)/), 'karo çerçevesi inset hairline (ZCode after:border)');
  check(!has(thumb, /border:\s*1px solid/), 'karo çerçevesi layout tüketen border DEĞİL');

  // ── kaldır rozeti: 14px, köşede, hover'da çıkar, hedef alanı 24px ────────
  const rm = block(css, '.att-rm', 'position: absolute');
  check(rm, '.att-rm tanımlı');
  check(has(rm, /width:\s*24px/) && has(rm, /height:\s*24px/), 'kaldır rozeti hedefi 24px (WCAG 2.5.8)');
  check(has(rm, /top:\s*-3px;\s*right:\s*-3px/), 'rozet kutusu köşeden 3px dışarı (görsel 2px içeride)');
  check(has(rm, /z-index:\s*var\(--z-flow-up\)/), 'rozet z-index token\'lı (--z-flow-up)');
  check(has(rm, /opacity:\s*0/), 'rozet varsayılan olarak gizli (ZCode opacity-0)');
  const rmDot = block(css, '.att-rm::before', 'border-radius');
  check(rmDot && has(rmDot, /width:\s*14px/) && has(rmDot, /height:\s*14px/), 'rozet dairesi 14px görsel (ZCode size-3.5)');
  check(rmDot && has(rmDot, /background:\s*var\(--text\)/), 'rozet dolu zemin (ZCode bg-primary)');
  check(/\.att-rm svg\s*\{[^}]*width:\s*10px/.test(css), 'rozet ikonu 10px (14px daireye sığar)');
  check(/\.att-item:hover \.att-rm[^{]*\{[^}]*opacity:\s*1/.test(css), 'hover\'da rozet görünür (ZCode group-hover)');
  check(/@media \(hover: none\)\s*\{\s*\.att-rm\s*\{\s*opacity:\s*1/.test(css), 'dokunmatikte rozet her zaman görünür');

  // ── dosya çipi: 48px yükseklik, ikon kutusu, ad + meta ──────────────────
  const chip = block(css, '.att-item.ctx', 'height');
  check(chip, '.att-item.ctx tanımlı');
  check(has(chip, /height:\s*48px/), 'dosya çipi 48px yüksekliğinde (ZCode h-12)');
  check(has(chip, /padding:\s*6px 24px 6px 6px/), 'çip dolgusu 6px, sağda rozete 24px yer');
  check(has(chip, /border-radius:\s*var\(--r-2\)/), 'çip yarıçapı 8px');
  check(has(chip, /border:\s*1px solid var\(--border\)/), 'çip hairline çerçeveli');
  const ico = block(css, '.att-item.ctx .att-ico', 'width');
  check(ico && has(ico, /width:\s*36px/) && has(ico, /height:\s*36px/), 'çip ikon kutusu 36px (ZCode size-9)');
  check(ico && has(ico, /border-radius:\s*var\(--r-1\)/), 'ikon kutusu 6px yarıçaplı (ZCode rounded-md)');
  const meta = block(css, '.att-item.ctx .att-meta', 'font-size');
  check(meta, 'çip ikinci satırı (.att-meta) var');
  check(has(meta, /font-size:\s*11px/), 'meta satırı 11px (ZCode text-ui-sm)');

  // ── gönderilen mesajdaki ekler ──────────────────────────────────────────
  const sentThumb = block(css, '.msg.user .att-thumb', 'width');
  check(sentThumb, 'gönderilen görsel karosu tanımlı');
  check(has(sentThumb, /width:\s*80px/), 'sohbet tarafı görsel karosu 80px (ZCode size-20)');
  check(has(sentThumb, /border-radius:\s*var\(--r-4\)/), 'sohbet karosu 12px yarıçaplı (ZCode rounded-xl)');
  const pill = block(css, '.msg-atts .att-file', 'border-radius');
  check(pill, 'gönderilen dosya eki hapı tanımlı');
  check(has(pill, /border-radius:\s*999px/), 'dosya eki hap biçiminde (ZCode rounded-full)');
  check(has(pill, /border:\s*0/), 'dosya eki çerçevesiz (ZCode border-0)');
  check(has(pill, /height:\s*30px/), 'hap yüksekliği 30px (px-3 py-1.5 + 13px metin)');

  // ── görsel önizleme diyaloğu (ZCode JV) ────────────────────────────────
  check(block(css, '.lb-card', 'flex-direction'), '.lb-card (diyalog kartı) tanımlı');
  check(block(css, '.lb-head', 'border-bottom'), '.lb-head (başlık şeridi) tanımlı');
  const body = block(css, '.lb-body', 'min-height');
  check(body, '.lb-body (gövde) tanımlı');
  check(has(body, /max-height:\s*72vh/), 'gövde yüksekliği 72vh (ZCode max-h-[72vh])');
  check(has(body, /min-height:\s*256px/), 'gövde asgari yüksekliği 256px (ZCode min-h-64)');
  const lbImg = block(css, '.lb-body img', 'object-fit');
  check(lbImg && has(lbImg, /object-fit:\s*contain/), 'görsel object-fit: contain (ZCode)');
  check(lbImg && has(lbImg, /max-height:\s*calc\(72vh - 2rem\)/), 'görsel yüksekliği calc(72vh - 2rem) (ZCode)');
  check(block(css, '.lb-nav', 'position'), '.lb-nav (galeri oku) tanımlı');
  check(!/\.lb-bar\s*\{/.test(css) && !/class="lb-bar"/.test(html), 'eski yüzen çubuk (.lb-bar) kaldırılmış');
  check(/aria-labelledby="imgLightboxName"/.test(html), 'önizleme diyaloğu başlığa bağlı (aria-labelledby)');

  // ── diyalog işaretlemesi ────────────────────────────────────────────────
  for (const id of ['imgLightbox', 'imgLightboxImg', 'imgLightboxName', 'imgLightboxSub', 'imgLightboxClose', 'imgLightboxPrev', 'imgLightboxNext']) {
    check(new RegExp('id="' + id + '"').test(html), 'html: #' + id + ' var');
  }
  check(/id="imgLightboxPrev"[^>]*data-icon="chevron"/.test(html), 'html: önceki oku ikonlu');
  check(/\.lb-nav\.prev svg\s*\{[^}]*rotate\(180deg\)/.test(css), 'html: önceki oku 180° döndürülür');

  // ── yetenek (eklenti/bağlam) çipi — ZCode lT ───────────────────────────
  const cap = block(css, '.cap-chip', 'height');
  check(cap, '.cap-chip tanımlı');
  check(has(cap, /height:\s*32px/), 'yetenek çipi 32px hap (ZCode h-8)');
  check(has(cap, /border-radius:\s*999px/), 'yetenek çipi tam yuvarlak (ZCode rounded-full)');
  check(has(cap, /border:\s*0/), 'yetenek çipi çerçevesiz (ZCode border-0)');
  check(has(cap, /padding:\s*0 6px 0 12px/), 'çip dolgusu 12px/6px (ZCode pl-3 pr-1.5)');
  const capLy = block(css, '.cap-logo' === null ? '' : '.cap-chip .cap-logo', 'width');
  check(capLy && has(capLy, /width:\s*16px/), 'çip ikonu 16px (ZCode size-4)');
  const capRm = block(css, '.cap-rm', 'width: 20px');
  check(capRm && has(capRm, /width:\s*20px/) && has(capRm, /height:\s*20px/), 'çip kaldır düğmesi 20px (ZCode size-5)');
  check(capRm && has(capRm, /opacity:\s*0/), 'çip kaldır düğmesi varsayılan gizli');
  check(/\.cap-chip:hover \.cap-rm[^{]*\{[^}]*opacity:\s*1/.test(css), 'çip kaldır düğmesi hover\'da görünür');

  // ── app.js: davranış sözleşmesi ────────────────────────────────────────
  check(/function attMeta\(/.test(js), 'js: attMeta (TÜR · boyut) yardımcısı var');
  check(/function openGallery\(/.test(js), 'js: galeri açıcı var');
  check(/function lbStep\(/.test(js), 'js: galeri adımı var');
  check(/lbItems\.length > 1/.test(js), 'js: tek görselde oklar gizlenir');
  check(/data-att-rm/.test(js) && /att-item ctx/.test(js), 'js: şerit hem görsel hem dosya çipi üretir');
  check(/att-ico/.test(js) && /att-main/.test(js) && /att-meta/.test(js), 'js: dosya çipi ikon kutusu + iki satır metin');
  check(/openGallery\(items, at\)/.test(js), 'js: mesaj/şerit görseli galeriyi açar');
  check(/ArrowLeft' \|\| e\.key === 'ArrowRight'/.test(js), 'js: ← → galeride gezinir');
  check(/#imgLightboxPrev/.test(js) && /#imgLightboxNext/.test(js), 'js: ok düğmeleri bağlı');
  check(/a\.kind === 'text'/.test(js), 'js: gönderilen ekte metin eki ayrılır');
  check(/class="att-file"/.test(js), 'js: gönderilen metin eki hap olarak çizilir');
  check(/ICON\('x', 10\)/.test(js), 'js: karo kaldır ikonu 10px (14px rozete sığar)');

  return res;
}

const cssRaw = fs.readFileSync(cssPath, 'utf8');
const css = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '');
const html = fs.readFileSync(htmlPath, 'utf8');
const js = fs.readFileSync(jsPath, 'utf8');

console.log('— Sohbet ek/görsel yüzeyi (ZCode sözleşmesi) —');
const results = inspect(css, html, js);
for (const r of results) ok(r.ok, r.msg);

// ── kapı duyarlılığı: ihlal enjekte edilmiş kopyalarda DÜŞMELİ ───────────────
if (process.argv.includes('--prove')) {
  console.log('\n— kapı duyarlılığı (ihlal enjeksiyonu) —');
  const mutations = [
    ['composer karosu 48 → 62px', 'width: 48px; height: 48px;', 'width: 62px; height: 62px;'],
    ['karo yarıçapı 8 → 10px', 'border-radius: var(--r-2); background: var(--bg-2);', 'border-radius: var(--r-3); background: var(--bg-2);'],
    ['rozet dairesi 14 → 20px', 'content: ""; position: absolute; width: 14px; height: 14px;', 'content: ""; position: absolute; width: 20px; height: 20px;'],
    ['rozet hep görünür (hover kuralı silindi)', '.att-item:hover .att-rm, .att-item:focus-within .att-rm, .att-rm:focus-visible { opacity: 1; }', ''],
    ['rozet hedefi 24 → 14px', 'width: 24px; height: 24px; padding: 0; border: 0; background: none;', 'width: 14px; height: 14px; padding: 0; border: 0; background: none;'],
    ['dosya çipi 48 → 26px', 'height: 48px; max-width: 100%; padding: 6px 24px 6px 6px;', 'height: 26px; max-width: 100%; padding: 6px 24px 6px 6px;'],
    ['sohbet karosu 80 → 148px', 'width: 80px; height: 80px; border-radius: var(--r-4);', 'width: 148px; height: 148px; border-radius: var(--r-4);'],
    ['dosya eki hapı çerçeveli kutuya döndü', 'height: 30px; padding: 0 12px; border: 0; border-radius: 999px;', 'height: 30px; padding: 0 12px; border: 1px solid var(--border); border-radius: var(--r-2);'],
    ['önizleme gövdesi 72vh → 84vh', 'padding: 16px; min-height: 256px; max-height: 72vh;', 'padding: 16px; min-height: 256px; max-height: 84vh;'],
    ['yetenek çipi 32 → 26px', 'height: 32px; padding: 0 6px 0 12px;', 'height: 26px; padding: 0 6px 0 12px;'],
    ['çip kaldır düğmesi hover kuralı silindi', '.cap-chip:hover .cap-rm, .cap-rm:focus-visible { opacity: 1; }', ''],
  ];
  for (const [label, from, to] of mutations) {
    const at = css.indexOf(from);
    const unique = at !== -1 && css.indexOf(from, at + 1) === -1;
    const mutated = unique ? css.slice(0, at) + to + css.slice(at + from.length) : css;
    const res = inspect(mutated, html, js);
    const failures = res.filter((r) => !r.ok).length;
    ok(unique && failures > 0, 'ihlal yakalandı: ' + label + ' (' + failures + ' iddia düştü)');
  }

  // Davranış sözleşmesi: app.js'ten galeri adımını sil → kapı DÜŞMELİ.
  const step = 'function lbStep(d) {';
  const noStep = js.indexOf(step) !== -1 ? js.replace(step, 'function lbStepXX(d) {') : js;
  const resJs = inspect(css, html, noStep);
  ok(noStep !== js && resJs.filter((r) => !r.ok).length > 0,
    'ihlal yakalandı: galeri adımı (lbStep) kaldırıldı (' + resJs.filter((r) => !r.ok).length + ' iddia düştü)');
}

console.log('\n' + (fail ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);
