#!/usr/bin/env node
// settings-check.mjs — Ayarlar ekranının ZCode görsel sözleşmesini doğrular.
//
// Neden ayrı kapı: Ayarlar'ın görünümü iki AYRI CSS katmanına yayılı (iskelet
// ~132k, bileşenler ~169k). İkinci katman dosyada daha sonra yazıldığı için eşit
// özgüllükte kazanır; biri güncellenip diğeri unutulduğunda ekran sessizce eski
// görünüme döner. Bu kapı iki katmanın AYNI sözleşmeyi taşıdığını ölçer.
//
// Sıra tuzağı da kilitlidir: anahtarın `:checked` durumu temel kuraldan ÖNCE
// yazılırsa eşit özgüllükte kaybeder ve anahtar "hep kapalı" görünür — bu,
// yamada gerçekten yaşandı (bkz. ZCODE-KARSILASTIRMA-VE-GELISTIRME-PLANI.md).
//
// Kaynak denetimidir: Electron gerekmez. `--prove` kipi ihlal enjekte edilmiş
// kopyalar üzerinde kapının DÜŞTÜĞÜNÜ kanıtlar (kapı duyarlılığı zorunlu).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cssPath = path.join(root, 'renderer', 'styles.css');
const htmlPath = path.join(root, 'renderer', 'index.html');

let pass = 0;
let fail = 0;
const ok = (cond, msg) => {
  if (cond) { pass++; console.log('  PASS  ' + msg); }
  else { fail++; console.log('  FAIL  ' + msg); }
};

// Bir kural gövdesini bulur: secici + (varsa) gövdede geçmesi gereken ipucu.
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

function inspect(css, html) {
  const res = [];
  const check = (cond, msg) => res.push({ ok: !!cond, msg });

  // ── iskelet katmanı ──────────────────────────────────────────────────────
  const nav = block(css, '.set-nav', '268px');
  check(nav, '.set-nav tanımlı');
  check(has(nav, /width:\s*268px/), 'gezinme sütunu 268px (ZCode lg ölçüsü)');
  check(has(nav, /flex:\s*0 0 268px/), 'gezinme sütunu esnemez');

  for (const w of [['@media (max-width: 900px)', /\.set-nav\s*\{\s*width:\s*232px/]]) {
    check(new RegExp(w[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\s\\S]{0,120}' + w[1].source).test(css),
      'sağlayıcı: ' + w[0] + ' altında gezinme daralır (232px)');
  }

  const group = block(css, '.set-group');
  check(has(group, /text-transform:\s*none/), 'bölüm başlığı BÜYÜK HARF değil (ZCode sentence-case)');
  check(has(group, /font-size:\s*12px/), 'bölüm başlığı 12px (ZCode text-ui-sm)');
  check(has(group, /letter-spacing:\s*0/), 'bölüm başlığında harf aralığı yok');

  const item = block(css, '.set-item', 'height: 32px');
  check(item, '.set-item gövdesi bulundu');
  check(has(item, /height:\s*32px/), 'gezinme satırı 32px (ZCode h-8)');
  check(has(item, /border-radius:\s*var\(--r-4\)/), 'gezinme satırı yarıçapı 12px (ZCode rounded-xl)');
  check(has(item, /padding:\s*0 var\(--sp-5\)/), 'gezinme satırı yatay dolgusu 10px (px-2.5)');

  const active = block(css, '.set-item.active', 'background: var(--hover-2)');
  check(active, 'aktif gezinme satırı düz zemin kullanır');
  check(has(active, /color:\s*var\(--strong\)/), 'aktif satır metni --strong');
  check(!has(active, /accent/), 'aktif satırda vurgu rengi yok (ZCode düz seçim)');
  const bar = block(css, '.set-item.active::before');
  check(has(bar, /content:\s*none/), 'aktif satırın solundaki vurgu çubuğu kaldırıldı');

  const page = block(css, '.set-page', 'max-width: 896px');
  check(has(page, /max-width:\s*896px/), 'içerik kolonu 896px (ZCode max-w-4xl)');
  check(has(page, /padding:\s*32px var\(--set-pad-x\) 0/), 'içerik üst boşluğu 32px');

  const head = block(css, '.set-head', 'border-bottom: 0');
  check(head, 'sayfa başlığı çerçevesiz');
  check(has(head, /margin-bottom:\s*var\(--sp-12\)/), 'başlık ile kartlar arası 24px');

  // ── kart ─────────────────────────────────────────────────────────────────
  const card = block(css, '.msec', 'overflow: hidden');
  check(card, '.msec kartı bulundu');
  check(has(card, /padding:\s*0/), 'kartın iç dolgusu YOK (boşluk satırlardan gelir)');
  check(has(card, /border-radius:\s*var\(--r-4\)/), 'kart yarıçapı 12px');
  check(has(card, /overflow:\s*hidden/), 'kart taşan içeriği kırpar');
  check(has(card, /border:\s*1px solid var\(--border\)/), 'kart 1px çerçeveli');

  const cardHead = block(css, '.msec h3', 'text-transform: none');
  check(cardHead, 'kart başlığı gövdesi bulundu');
  check(has(cardHead, /padding:\s*var\(--sp-6\) var\(--sp-8\)/), 'kart başlığı dolgusu 12/16px (py-3 px-4)');
  check(has(cardHead, /font-size:\s*14\.2px/), 'kart başlığı 14.2px (text-ui-base)');
  check(has(cardHead, /font-weight:\s*500/), 'kart başlığı medium (font-medium)');
  check(has(cardHead, /text-transform:\s*none/), 'kart başlığı BÜYÜK HARF değil');
  check(has(cardHead, /border-bottom:\s*1px solid var\(--hairline\)/), 'kart başlığının altında 1px ayraç');
  const dot = block(css, '.msec h3::before');
  check(has(dot, /content:\s*none/), 'kart başlığındaki süs noktası kaldırıldı');

  // ── iki sütunlu satır ────────────────────────────────────────────────────
  const field = block(css, '.msec > .field', 'grid-template-columns');
  check(field, 'ayar satırı (.msec > .field) bulundu');
  check(has(field, /display:\s*grid/), 'ayar satırı ızgara');
  check(has(field, /grid-template-columns:\s*minmax\(0,\s*1fr\) minmax\(0,\s*280px\)/), 'etiket solda, denetim 280px sağda');
  check(has(field, /border-top:\s*1px solid var\(--hairline\)/), 'satırlar 1px ayraçla bölünür');

  const wider = block(css, '.msec > .field:has(.input-row)', '420px');
  check(has(wider, /420px/), 'ikili denetim satırı daha geniş kolon alır (420px)');

  const label = block(css, '.msec > .field > span:first-child');
  check(has(label, /font-size:\s*14\.2px/), 'satır etiketi 14.2px');
  check(has(label, /font-weight:\s*500/), 'satır etiketi medium');

  const noFirst = css.indexOf('.msec > h3 + .field');
  check(noFirst !== -1, 'kartın ilk satırında üst ayraç yok');

  // ── anahtar satırı (bileşen katmanı) ─────────────────────────────────────
  const step = block(css, '.set-panel .steps-label', 'justify-content: space-between');
  check(step, 'anahtar satırı bulundu');
  check(has(step, /display:\s*flex/), 'anahtar satırı akışta (çip değil)');
  check(has(step, /justify-content:\s*space-between/), 'metin solda, anahtar sağda');
  check(has(step, /background:\s*transparent/), 'anahtar satırının zemini yok');
  check(has(step, /border-radius:\s*0/), 'anahtar satırı yuvarlatılmamış');

  const stepHover = block(css, '.set-panel .steps-label:hover');
  check(has(stepHover, /background:\s*transparent/), 'satır hover\'ında zemin değişmez');

  const stepOn = block(css, '.set-panel .steps-label:has(input:checked)');
  check(has(stepOn, /background:\s*transparent/), 'seçili satır vurgu rengiyle boyanmaz');

  const note = block(css, '.set-panel .note', 'border-top: 1px solid var(--hairline)');
  check(note, 'not satırı kart içinde satır olarak tanımlı');
  check(has(note, /border-left:\s*0/), 'notun sol vurgu çizgisi kaldırıldı');

  // ── anahtar gövdesi + durum sırası ───────────────────────────────────────
  const sw = block(css, '.set-panel .steps-label input[type="checkbox"]', 'order: 2');
  check(sw, 'anahtar gövdesi bulundu');
  check(has(sw, /width:\s*36px/), 'anahtar genişliği 36px (w-9)');
  check(has(sw, /height:\s*20px/), 'anahtar yüksekliği 20px (h-5)');
  check(has(sw, /border-radius:\s*999px/), 'anahtar tam yuvarlak');
  check(has(sw, /order:\s*2/), 'anahtar satırın sonuna taşınır (order: 2)');
  check(has(sw, /box-shadow:\s*inset 0 0 0 1px var\(--border-2\)/), 'kapalı anahtarın rayı ince halkayla görünür');

  const thumb = block(css, '.set-panel .steps-label input[type="checkbox"]::after');
  check(has(thumb, /width:\s*14px/), 'topuz 14px (size-3.5)');
  check(has(thumb, /border-radius:\s*50%/), 'topuz yuvarlak');

  const checked = block(css, '.set-panel .steps-label input[type="checkbox"]:checked', 'background: var(--strong)');
  check(checked, 'açık anahtarın zemini --strong');
  const checkedThumb = block(css, '.set-panel .steps-label input[type="checkbox"]:checked::after', 'translateX(16px)');
  check(checkedThumb, 'açık anahtarın topuzu sağa kayar (16px)');

  // SIRA: durum kuralı temel kuraldan SONRA yazılmalı, yoksa eşit özgüllükte
  // temel gövde kazanır ve anahtar hep kapalı görünür.
  const baseAt = css.indexOf('.set-panel .steps-label input[type="checkbox"] {');
  const onAt = css.indexOf('.set-panel .steps-label input[type="checkbox"]:checked {');
  check(baseAt !== -1 && onAt > baseAt, 'anahtarın :checked kuralı temel kuraldan SONRA yazılı');

  // ── HTML: bölümler yerinde mi ────────────────────────────────────────────
  check(/id="settingsScreen"/.test(html), '#settingsScreen var');
  check(/<nav class="set-nav">/.test(html), 'gezinme sütunu markup\'ta');
  check(/<div class="set-main">/.test(html), 'içerik sütunu markup\'ta');
  const panels = (html.match(/class="set-panel"/g) || []).length;
  const cards = (html.match(/class="msec"/g) || []).length;
  check(panels >= 12, 'bölüm panelleri korunmuş (' + panels + ')');
  check(cards >= 20, 'ayar kartları korunmuş (' + cards + ')');

  return res;
}

const css = fs.readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const html = fs.readFileSync(htmlPath, 'utf8');

console.log('— Ayarlar görsel sözleşmesi (ZCode) —');
const results = inspect(css, html);
for (const r of results) ok(r.ok, r.msg);

// ── kapı duyarlılığı: ihlal enjekte edilmiş kopyalarda DÜŞMELİ ───────────────
if (process.argv.includes('--prove')) {
  console.log('\n— kapı duyarlılığı (ihlal enjeksiyonu) —');
  const NL = String.fromCharCode(10);
  const mutations = [
    // Her giriş [etiket, aria metni, eklenecek metin] — DÜZ metin, tam bir kez geçer.
    ['gezinme 268px → 288px', 'width: 268px', 'width: 288px'],
    ['anahtar 36px → 22px', 'width: 36px; height: 20px;'+NL+'  flex: 0 0 auto; margin: 0;'+NL+'  order: 2;', 'width: 22px; height: 20px;'+NL+'  flex: 0 0 auto; margin: 0;'+NL+'  order: 2;'],
    ['anahtar halkası kaldırıldı', 'box-shadow: inset 0 0 0 1px var(--border-2);', ''],
    ['kart dolgusu geri geldi', 'padding: 0;\n  margin-bottom: var(--sp-12);', 'padding: 20px 22px;\n  margin-bottom: var(--sp-12);'],
    ['bölüm başlığı yeniden BÜYÜK HARF', 'font-size: 12px; font-weight: 500; letter-spacing: 0;\n  text-transform: none;', 'font-size: 12px; font-weight: 500; letter-spacing: 0.08em;\n  text-transform: uppercase;'],
    ['süs noktası geri geldi', '.msec h3::before {\n  content: none;\n}', '.msec h3::before {\n  content: \'\';\n}'],
    ['anahtar durum kuralı temel kuralın ÖNÜNE taşındı', '.set-panel .steps-label input[type="checkbox"]:checked {', 'XLATE'] 
  ];
  // Son mutasyon sıra kontrolünü sınar: :checked kuralını temel kuraldan önceye taşı.
  mutations.pop();
  for (const [label, from, to] of mutations) {
    const at = css.indexOf(from);
    const unique = at !== -1 && css.indexOf(from, at + 1) === -1;
    const mutated = unique ? css.slice(0, at) + to + css.slice(at + from.length) : css;
    const res = inspect(mutated, html);
    const failures = res.filter((r) => !r.ok).length;
    ok(unique && failures > 0, 'ihlal yakalandı: ' + label + ' (' + failures + ' iddia düştü)');
  }

  // Sıra tuzağı: :checked kuralını temel kuralın ÖNÜNE kopyalayıp eskisini
  // silersek kapı DÜŞMELİ — "hep kapalı anahtar" hatası böyle doğuyordu.
  const checkedRule = '.set-panel .steps-label input[type="checkbox"]:checked {\n  background: var(--strong);\n  border-color: var(--strong);\n}';
  const baseRule = '.set-panel .steps-label input[type="checkbox"] {';
  if (css.indexOf(checkedRule) !== -1 && css.indexOf(baseRule) !== -1) {
    const without = css.replace(checkedRule, '');
    const baseAt = without.indexOf(baseRule);
    const moved = without.slice(0, baseAt) + checkedRule + '\n' + without.slice(baseAt);
    const res = inspect(moved, html);
    const failures = res.filter((r) => !r.ok).length;
    ok(failures > 0, 'sıra tuzağı yakalandı: :checked temel kuraldan önce (' + failures + ' iddia düştü)');
  } else {
    ok(false, 'sıra tuzağı sınanamadı (kural metni bulunamadı)');
  }
}

console.log('\n' + (fail ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);
