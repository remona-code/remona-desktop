// reMona — proje tasarım sözleşmesi kapısı (TASARIM-GELISTIRME-PLANI.md · Dal B4).
//
// Neden ayrı kapı: mevcut beş tasarım kapısı (check:tokens, check:contrast,
// check:stylescale, check:deadcss, check:cssbalance) reMona'nın KENDİ
// renderer/styles.css dosyasına SABİT kodlanmış. Kullanıcının projesinde
// üretilen CSS'i doğrulamıyorlar — bu kapı tam o boşluğu kapatır.
//
// İddialar:
//   A) Ayrıştırıcı: ön-bilgi bölünmesi, girinti tabanlı YAML, tanımsız
//      `{colors.x}` referansının yakalanması, kapanmamış ön-bilginin reddi.
//   B) Sistem bloğu: öncelik cümlesi var, 4096 baytı aşmıyor, gerekirse
//      kırpılıyor, DESIGN.md yoksa ÜRETİLMİYOR (C4).
//   C) Kütüphane: 84 dosya mevcut, 74'ü ön-bilgili, 10'u belgeli istisna,
//      hiçbirinde tanımsız referans yok.
//   D) Olumsuz iddia: tanımsız referanslı ve ön-bilgisiz DESIGN.md KIRMIZI yanar.
//   E) BAĞLANTI: modüller doğru olabilir ama ajan onları HİÇ görmüyorsa iş
//      yaramaz. Bu katman `providers/agent.js`'i gerçekten yükler ve aracın
//      doğru modda sunulduğunu, blokun sistem istemine girdiğini ölçer.
//
// Koşu: node tools/designproj-check.mjs   (npm run check:designproj)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import url from 'node:url';
import { createRequire } from 'node:module';

import designMd from '../providers/design-md.js';
import designRefs from '../providers/design-refs.js';

const here = path.dirname(url.fileURLToPath(import.meta.url));
const root = path.join(here, '..');

let pass = 0;
let fail = 0;
const failures = [];

function ok(claim) {
  pass++;
  console.log('PASS ' + claim);
}

function bad(claim, detail) {
  fail++;
  failures.push(claim + (detail ? ' — ' + detail : ''));
  console.log('FAIL ' + claim + (detail ? ' — ' + detail : ''));
}

function expect(cond, claim, detail) {
  if (cond) ok(claim); else bad(claim, detail);
}

function throws(fn, pattern) {
  try {
    fn();
    return { threw: false };
  } catch (e) {
    const msg = String((e && e.message) || e);
    return { threw: true, message: msg, matches: pattern ? pattern.test(msg) : true };
  }
}

// Referans şemanın tam örneği: 11 bölüm, ön-bilgi, referanslar.
const GOOD = `---
version: alpha
name: Ornek-design-analysis
description: "Sakin bir ürün arayüzü: derin mürekkep, tek vurgu rengi, hairline kartlar."
colors:
  primary: "#2563eb"
  on-primary: "#ffffff"
  ink: "#0f172a"
  ink-subtle: "#64748b"
  canvas: "#ffffff"
  surface-1: "#f8fafc"
  hairline: "#e2e8f0"
  semantic-success: "#16a34a"
typography:
  display-lg:
    fontFamily: Inter
    fontSize: 44px
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: -1.2px
  body:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.6
  button:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 500
spacing:
  xxs: 4px
  xs: 8px
  sm: 12px
  md: 16px
  lg: 24px
  xl: 32px
  section: 80px
rounded:
  sm: 6px
  md: 10px
  lg: 16px
  pill: 999px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.md}"
    padding: 8px 14px
  button-primary-hover:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.md}"
  card:
    backgroundColor: "{colors.surface-1}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
---

# Design System

## Overview

Sakin bir ürün arayüzü. Tek vurgu rengi, geniş boşluk, hairline ayraçlar.

## Colors

Koyu mürekkep metin, tek mavi vurgu. Yeşil yalnız başarı durumunda.

## Typography

Inter; başlıklarda negatif tracking, gövdede 1.6 satır yüksekliği.

## Layout

12 kolon, 24px oluk, en fazla 1120px içerik genişliği.

## Elevation & Depth

Gölge yok; yükselti hairline çerçeve ve zemin tonuyla anlatılır.

## Shapes

Kart 16px, düğme 10px, rozet pill.

## Components

button-primary, button-primary-hover, card.

## Do's and Don'ts

- Renk için yalnız \`colors\` token'larını kullan.
- Yeni bir gölge icat etme; yükseltiyi zemin tonuyla ver.
- Vurgu rengini dekoratif kullanma.

## Responsive Behavior

720px altında tek kolon; boşluk merdiveni bir kademe küçülür.

## Iteration Guide

1. Tek seferde tek bileşen ekle ve \`components:\` adıyla an.
2. Yeni yüzey icat etme, mevcut merdivenden seç.
3. Gövde metnini \`{typography.body}\` 400'de tut.

## Known Gaps

- Karanlık tema belgelenmedi.
- Form doğrulama durumları ölçülmedi.
`;

// Ön-bilgide OLMAYAN referanslı dosya: kapı bunu yakalamalı.
// DİKKAT: `textColor` hedeflenir — `backgroundColor` değil; ilk yazımda yanlış
// anahtar değiştirildiği için dosya geçerli kalıyordu ve iddia sessizce düşüyordu.
const UNDEFINED_REF = GOOD.replace('textColor: "{colors.on-primary}"', 'textColor: "{colors.brand-ghost}"');
const NO_FRONTMATTER = '# Design System Inspired by Bir Sey\n\n## Overview\n\nMetin.\n';
const UNTERMINATED = '---\nversion: alpha\nname: x\n\n# Baslik\n';

function tempWorkspace(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-dp-check-'));
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), text, 'utf8');
  }
  return dir;
}

// ─────────────────────────────── A) ayrıştırıcı ───────────────────────────────
function layerParser() {
  console.log('— A) ayrıştırıcı —');

  const good = designMd.parse(GOOD);
  expect(good.ok === true, 'geçerli DESIGN.md ayrışıyor', good.errors.join(' | '));
  expect(good.warnings.length === 0, 'geçerli DESIGN.md uyarı üretmiyor', good.warnings.join(' | '));
  expect(good.meta && good.meta.colors && good.meta.colors.primary === '#2563eb',
    'renk token\'ı okunuyor (colors.primary)', good.meta && JSON.stringify(good.meta.colors || {}).slice(0, 120));
  expect(good.meta && good.meta.typography && good.meta.typography['display-lg']
    && good.meta.typography['display-lg'].fontSize === '44px',
    'iç içe tipografi ölçeği okunuyor (typography.display-lg.fontSize)');
  expect(good.meta && good.meta.components && good.meta.components['button-primary'],
    'bileşen kaydı okunuyor (components.button-primary)');

  const split = designMd.splitFrontmatter(GOOD);
  expect(split.hasFrontmatter === true && split.yaml.startsWith('version: alpha'),
    'ön-bilgi gövdeden ayrılıyor');
  expect(split.body.includes('# Design System') && !split.body.includes('version: alpha'),
    'gövde ön-bilgiyi içermiyor');

  // Tanımsız referans: kapının asıl işi bu.
  const undef = designMd.parse(UNDEFINED_REF);
  expect(undef.ok === false, 'tanımsız {colors.x} referansı dosyayı geçersiz kılıyor');
  expect(undef.errors.some((e) => /tanımsız referans \{colors\.brand-ghost\}/.test(e)),
    'hata mesajı hangi referansın tanımsız olduğunu söylüyor', undef.errors.join(' | '));

  // Ön-bilgi yok / kapanmamış: ikisi de geçersiz, ikisi de çökmemeli.
  const noFm = designMd.parse(NO_FRONTMATTER);
  expect(noFm.ok === false && noFm.hasFrontmatter === false,
    'ön-bilgisiz dosya geçersiz sayılıyor (gövde yine döner)', noFm.errors.join(' | '));
  expect(typeof noFm.body === 'string' && noFm.body.length > 0,
    'ön-bilgisiz dosyada gövde metni korunuyor');

  const unterm = designMd.parse(UNTERMINATED);
  expect(unterm.ok === false && unterm.hasFrontmatter === false,
    'kapanmamış ön-bilgi YAML olarak sanılmıyor', unterm.errors.join(' | '));

  // Bölümler
  const secs = designMd.sections(good.body);
  expect(secs.size >= 10, 'gövde ## düzeyinde bölümlere ayrılıyor', String(secs.size));
  expect(designMd.sectionOf(good.body, 'Iteration Guide').includes('Tek seferde tek bileşen'),
    'Iteration Guide bölümü okunuyor');
  expect(designMd.sectionOf(good.body, 'Known Gaps').includes('Karanlık tema'),
    'Known Gaps bölümü okunuyor');

  // YAML alt kümesi: liste, sayı, boolean, tırnak
  const mini = designMd.parseYaml('a: 1\nb: "iki"\nc: true\nd:\n  - x\n  - y\ne:\n  f: 2.5');
  expect(mini.value.a === 1 && mini.value.b === 'iki' && mini.value.c === true,
    'YAML skalerleri tipleniyor (sayı/metin/boolean)', JSON.stringify(mini.value));
  expect(Array.isArray(mini.value.d) && mini.value.d.length === 2,
    'YAML listesi ayrışıyor', JSON.stringify(mini.value.d));
  expect(mini.value.e && mini.value.e.f === 2.5, 'iç içe eşleme ve ondalık ayrışıyor');

  const broken = designMd.parseYaml('a: 1\nbu satir iki nokta icermiyor\nb: 2');
  expect(broken.errors.length === 1 && broken.value.b === 2,
    'ayrıştırılamayan satır bildiriliyor ama diğerleri okunuyor', broken.errors.join(' | '));
}

// ─────────────────────────────── B) sistem bloğu ───────────────────────────────
function layerBlock() {
  console.log('— B) sistem istemi bloğu —');

  const b = designMd.systemBlock(GOOD);
  expect(b.ok === true && b.block.length > 0, 'blok üretildi', b.error);
  expect(b.block.includes('TASARIM SİSTEMİ kazanır'),
    'blok öncelik bildiriyor (çelişkide tasarım sistemi kazanır)');
  expect(b.block.includes('#2563eb'), 'blok token DEĞERLERİNİ taşıyor (renk)');
  expect(b.block.includes('44px'), 'blok tipografi ölçeğini taşıyor');
  expect(b.block.includes('Iteration Guide'), 'blok Iteration Guide bölümünü taşıyor');
  expect(b.block.includes('Known Gaps'), 'blok Known Gaps bölümünü taşıyor');
  expect(b.bytes <= designMd.SYSTEM_BLOCK_MAX,
    'blok ' + designMd.SYSTEM_BLOCK_MAX + ' bayt sınırında', String(b.bytes));

  // Büyük bir DESIGN.md bile sınıra sığmalı (kırparak).
  const files = designRefs.index();
  const biggest = files.length ? files.reduce((a, b2) => (b2.bytes > a.bytes ? b2 : a), files[0]) : null;
  const bigText = biggest
    ? fs.readFileSync(path.join(designRefs.LIB_DIR, biggest.brand, 'DESIGN.md'), 'utf8')
    : ('---\nname: Large Synthetic System\ncolors:\n'
      + Array.from({ length: 180 }, (_, i) => `  token-${i}: "#${String(100000 + i * 313).slice(0, 6)}"`).join('\n')
      + '\n---\n\n## Iteration Guide\n'
      + 'Design rule paragraph for size truncation check.\n'.repeat(120));
  const bigLabel = biggest ? biggest.brand : 'sentetik-10kb';
  const bigBlock = designMd.systemBlock(bigText);
  expect(bigBlock.ok === true && bigBlock.bytes <= designMd.SYSTEM_BLOCK_MAX,
    'büyük DESIGN.md bile blok sınıra kırpılıyor (' + bigLabel + ')', String(bigBlock.bytes));
  expect(bigBlock.ok === true && bigBlock.truncated === true,
    'kırpma sessiz değil: truncated işaretleniyor');

  // C4: DESIGN.md YOKSA BLOK DA YOK.
  const emptyWs = tempWorkspace({ 'index.html': '<h1>x</h1>' });
  try {
    expect(designMd.readProject(emptyWs) === null,
      'DESIGN.md yoksa readProject null döner (blok eklenmez — C4)');
    expect(designMd.readProject(path.join(emptyWs, 'yok')) === null,
      'olmayan çalışma alanında da null döner');
  } finally {
    fs.rmSync(emptyWs, { recursive: true, force: true });
  }

  const withMd = tempWorkspace({ 'DESIGN.md': GOOD });
  try {
    const p = designMd.readProject(withMd);
    expect(p && p.text.length > 0 && p.tooLarge === false, 'DESIGN.md varsa okunuyor', p && String(p.size));
    const blk = designMd.systemBlock(p.text);
    expect(blk.ok === true, 'okunan dosyadan blok üretiliyor');
  } finally {
    fs.rmSync(withMd, { recursive: true, force: true });
  }
}

// ─────────────────────────────── C) kütüphane ───────────────────────────────
const KNOWN_NO_FRONTMATTER = ['kraken', 'lamborghini', 'lovable', 'mastercard', 'runwayml', 'sanity', 'spotify', 'starbucks', 'tesla', 'theverge'];

function layerLibrary() {
  console.log('— C) referans kütüphanesi —');

  if (!designRefs.available()) {
    // Temiz-IP açık kaynak sürümde üçüncü taraf marka referans kütüphanesi dağıtılmaz.
    expect(designRefs.list().length === 0, 'kütüphane yokken list() boş dizi döner');
    expect(designRefs.search('test').length === 0, 'kütüphane yokken search() boş dizi döner');
    const esc = throws(() => designRefs.load('../package.json'), /geçersiz marka adı/);
    expect(esc.threw && esc.matches, 'kaçış denemesi reddediliyor (../)', esc.message);
    const abs = throws(() => designRefs.load('C:\\Windows\\win.ini'), /geçersiz marka adı/);
    expect(abs.threw && abs.matches, 'mutlak yol reddediliyor', abs.message);
    const unknown = throws(() => designRefs.load('boyle-bir-marka-yok'), /referans yok/);
    expect(unknown.threw && unknown.matches, 'bilinmeyen marka açıklayıcı hata veriyor', unknown.message);
    return;
  }
  expect(designRefs.available() === true, 'kütüphane dizini mevcut', designRefs.LIB_DIR);

  const st = designRefs.stats();
  expect(st.files === 84, 'kütüphanede 84 marka var', String(st.files));
  expect(st.withFrontmatter === 74, '74 dosyada YAML ön-bilgisi var', String(st.withFrontmatter));
  expect(st.withoutFrontmatter.length === 10, '10 dosyada ön-bilgi yok (ölçülen istisna)', String(st.withoutFrontmatter.length));

  const expected = [...KNOWN_NO_FRONTMATTER].sort().join(',');
  const actual = [...st.withoutFrontmatter].sort().join(',');
  expect(expected === actual, 'ön-bilgisiz 10 marka tam olarak beklenenler', actual);

  expect(fs.existsSync(path.join(designRefs.LIB_DIR, 'LICENSE')),
    'MIT lisans metni kütüphaneyle birlikte dağıtılıyor');
  expect(fs.existsSync(path.join(designRefs.LIB_DIR, 'NOTICE.md')),
    'atıf/sınır notu (NOTICE.md) mevcut');

  // Hiçbir dosyada tanımsız referans olmamalı — varsa ajan yanlış token okur.
  const withBadRefs = [];
  const withParseErrors = [];
  for (const e of designRefs.index()) {
    const text = fs.readFileSync(path.join(designRefs.LIB_DIR, e.brand, 'DESIGN.md'), 'utf8');
    const parsed = designMd.parse(text);
    if (parsed.errors.some((x) => /tanımsız referans/.test(x))) withBadRefs.push(e.brand);
    // Ön-bilgisi olan dosyalarda ayrıştırma hatası olmamalı.
    if (parsed.hasFrontmatter && parsed.errors.length) withParseErrors.push(e.brand + ': ' + parsed.errors[0]);
  }
  expect(withBadRefs.length === 0, '84 dosyada tanımsız referans yok', withBadRefs.join(', '));
  expect(withParseErrors.length === 0, 'ön-bilgili 74 dosya hatasız ayrışıyor', withParseErrors.slice(0, 3).join(' | '));

  // list / search / load
  const listing = designRefs.list();
  expect(listing.length === 84 && listing[0].brand && typeof listing[0].description === 'string',
    'list() 84 kayıt ve açıklama döndürüyor', String(listing.length));
  expect(listing.every((e) => e.description.length <= 160),
    'liste açıklamaları tek satıra sığıyor (bağlam bütçesi)');
  expect(listing.some((e) => e.brand === 'linear.app'), 'linear.app listede');

  const found = designRefs.search('linear');
  expect(found.length >= 1 && found[0].brand === 'linear.app', 'search() marka adıyla buluyor', JSON.stringify(found.map((f) => f.brand)));
  expect(designRefs.search('').length === 84, 'boş sorgu tüm listeyi veriyor');

  const loaded = designRefs.load('linear.app');
  expect(loaded.ok === true && loaded.text.length > 1000, 'load() tek dosyayı getiriyor', String(loaded.bytes));
  expect(loaded.sections.length >= 10, 'load() bölüm listesini bildiriyor', String(loaded.sections.length));

  const section = designRefs.load('linear.app', { section: 'Iteration Guide' });
  expect(section.ok === true && section.text.length > 0 && section.text.length < loaded.text.length,
    'section ile yalnız o bölüm geliyor (bağlam tasarrufu)', String(section.bytes));

  // Ön-bilgisiz dosya da yüklenebilmeli (gövde değerli).
  const noFm = designRefs.load('spotify');
  expect(noFm.ok === true && noFm.text.length > 100 && noFm.hasFrontmatter === false,
    'ön-bilgisiz dosya (spotify) yüklenebiliyor', String(noFm.bytes));

  // Olumsuz: kaçış ve bilinmeyen marka.
  const esc = throws(() => designRefs.load('../package.json'), /geçersiz marka adı/);
  expect(esc.threw && esc.matches, 'kaçış denemesi reddediliyor (../)', esc.message);
  const abs = throws(() => designRefs.load('C:\\Windows\\win.ini'), /geçersiz marka adı/);
  expect(abs.threw && abs.matches, 'mutlak yol reddediliyor', abs.message);
  const unknown = throws(() => designRefs.load('boyle-bir-marka-yok'), /referans yok/);
  expect(unknown.threw && unknown.matches, 'bilinmeyen marka açıklayıcı hata veriyor', unknown.message);
  const badSection = throws(() => designRefs.load('linear.app', { section: 'Yok Böyle Bölüm' }), /bölümü yok/);
  expect(badSection.threw && badSection.matches, 'olmayan bölüm isteği mevcut bölümleri listeliyor', badSection.message);
}

// ─────────────────────────── D) olumsuz proje senaryoları ───────────────────────────
function layerNegative() {
  console.log('— D) olumsuz proje senaryoları —');

  // Kırık proje: tanımsız token + AA altı kontrast adayı.
  const brokenProject = GOOD.replace('  primary: "#2563eb"', '  primary: "#7dd3fc"')
    .replace('backgroundColor: "{colors.primary}"', 'backgroundColor: "{colors.primary-hover}"');
  const parsed = designMd.parse(brokenProject);
  expect(parsed.ok === false, 'kırık proje DESIGN.md geçersiz (tanımsız token)', parsed.errors.join(' | '));

  // Boş proje: DESIGN.md hiç yok → blok da yok.
  const ws = tempWorkspace({ 'index.html': '<!doctype html><h1>merhaba</h1>' });
  try {
    expect(designMd.readProject(ws) === null, 'tasarım sözleşmesi olmayan proje sessizce kabul (blok yok)');
    // C4: proje sözleşmesi yokken isteme HİÇBİR ŞEY eklenmez — boş başlık,
  // "tasarım sistemi yok" gibi bir cümle bile eklenmez.
    const none = designMd.projectBlock(ws);
    expect(none.ok === true && none.block === '',
      'DESIGN.md yokken projectBlock boş metin döner (isteme gürültü eklenmez)', none.reason);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }

  // Dolu proje: DESIGN.md var → blok üretilir ve dosyadaki gerçek token'ı taşır.
  const full = tempWorkspace({ 'DESIGN.md': GOOD });
  try {
    const got = designMd.projectBlock(full);
    expect(got.ok === true && got.block.length > 200, 'DESIGN.md varken projectBlock blok üretir', got.reason);
    expect(got.block.includes('#2563eb'), 'blok projenin GERÇEK token değerini taşır (uydurma değil)');
    expect(got.bytes <= designMd.SYSTEM_BLOCK_MAX, 'blok 4096 bayt sınırında kalıyor', String(got.bytes));
  } finally {
    fs.rmSync(full, { recursive: true, force: true });
  }
}

// ─────────────────────────── E) dağıtılan şablon ───────────────────────────
// Şablon kullanıcıya ilk verilen dosyadır. Bozuksa her yeni proje bozuk başlar;
// bu yüzden ayrı katman (ve ayrı iddialar) hak ediyor.
function layerTemplate() {
  console.log('— E) dağıtılan şablon —');
  const file = path.join(root, 'assets', 'templates', 'design-md', 'DESIGN.md');
  expect(fs.existsSync(file), 'şablon dosyası mevcut', file);
  if (!fs.existsSync(file)) return;

  const text = fs.readFileSync(file, 'utf8');
  const parsed = designMd.parse(text);
  expect(parsed.ok === true, 'şablon geçerli (tanımsız referans yok)', parsed.errors.join(' | '));
  expect(parsed.warnings.length === 0, 'şablonda eksik zorunlu anahtar yok', parsed.warnings.join(' | '));

  const secs = Array.from(designMd.sections(parsed.body).keys());
  const want = ['Overview', 'Colors', 'Typography', 'Layout', 'Elevation & Depth', 'Shapes', 'Components', "Do's and Don'ts", 'Responsive Behavior', 'Iteration Guide', 'Known Gaps'];
  const missing = want.filter((w) => !secs.includes(w));
  expect(missing.length === 0, 'şablon 11 bölümün tamamını taşıyor', 'eksik: ' + missing.join(', '));

  const iter = designMd.sectionOf(parsed.body, 'Iteration Guide');
  expect(/design_preview/.test(iter), 'Iteration Guide ajanı kendi çıktısını görmeye yönlendiriyor');
  const gaps = designMd.sectionOf(parsed.body, 'Known Gaps');
  expect(gaps.length > 50, 'Known Gaps boş değil (belirsizliği uydurmak yerine bildir)', String(gaps.length));

  const comps = parsed.meta && parsed.meta.components ? Object.keys(parsed.meta.components) : [];
  expect(comps.length >= 5, 'şablon en az 5 bileşen kaydıyla geliyor', String(comps.length));

  const blk = designMd.systemBlock(text);
  expect(blk.ok === true && blk.bytes <= designMd.SYSTEM_BLOCK_MAX,
    'şablonun sistem bloğu ' + designMd.SYSTEM_BLOCK_MAX + ' bayt sınırında', String(blk.bytes));
}

// E) BAĞLANTI — modüller doğru, ajan onları görüyor mu?
//
// Buradaki iddialar `providers/agent.js`'i GERÇEKTEN yükler. Yazılma sebebi
// somut: tasarım modülleri yazılıp kapıları yeşil olduğu hâlde ajan şemayı hiç
// sunmadığında hiçbir şey çalışmaz ve bunu ancak kullanıcı fark ederdi.
async function layerWiring() {
  let agent;
  try {
    agent = createRequire(import.meta.url)('../providers/agent.js');
  } catch (e) {
    expect(false, 'agent.js yükleniyor (bağlantı katmanı)', String((e && e.message) || e));
    return;
  }

  // 1) Araç sunumu moda ve görüntü yeteneğine göre değişiyor.
  const sees = agent.toolNamesForMode('build', { vision: true });
  const blind = agent.toolNamesForMode('build', { vision: false });
  const plan = agent.toolNamesForMode('plan', { vision: true });
  expect(sees.includes('design_preview'), 'design_preview görüntü alabilen modele sunuluyor');
  expect(sees.includes('design_ref'), 'design_ref görüntü alabilen modelde de sunuluyor');
  expect(!blind.includes('design_preview'),
    'görüntü ALAMAYAN modele design_preview sunulmuyor (tutulamayacak söz verilmez)');
  expect(blind.includes('design_ref'), 'design_ref görüntü yeteneğinden bağımsız sunuluyor');
  expect(plan.includes('design_preview') && plan.includes('design_ref'),
    'plan modunda iki araç da sunuluyor (ikisi de dosya yazmaz)');

  // 2) Şemalar araç adlarıyla TUTARLI (aynı kaynaktan süzülüyor).
  const schemas = agent.schemasForMode('build', { vision: true });
  const byName = new Map(schemas.map((s) => [s.name, s]));
  expect(byName.has('design_preview') && byName.has('design_ref'), 'şemalar araç listesiyle tutarlı');
  const ref = byName.get('design_ref');
  expect(!!(ref && ref.parameters && Array.isArray(ref.parameters.required) && ref.parameters.required.includes('action')),
    'design_ref şeması action alanını zorunlu tutuyor');
  const prev = byName.get('design_preview');
  expect(!!(prev && prev.parameters && prev.parameters.properties && prev.parameters.properties.file),
    'design_preview şeması file parametresini taşıyor');

  // 3) İZİN: sunulan araç çalışma anında REDDEDİLMEMELİ. Plan modunun tabanı
  // `*/*: deny`; araç sunulup izin katmanı reddederse ajan "çağırdım ama
  // çalışmadı" döngüsüne girer — şemayı vermek yetmez.
  const perm = createRequire(import.meta.url)('../providers/permission.js');
  const effectFor = (mode, tool) => {
    const action = perm.actionForTool(tool);
    return perm.decide({ action, resources: ['*'] }, perm.rulesForMode(mode, null), null).effect;
  };
  expect(effectFor('plan', 'design_ref') === 'allow', 'plan modunda design_ref izinli (sunuluyorsa çalışmalı)');
  expect(effectFor('plan', 'design_preview') === 'allow', 'plan modunda design_preview izinli');
  expect(effectFor('build', 'design_preview') === 'allow', 'build modunda design_preview izinli');
  // Kontrol iddiası: plan modu GEVŞETİLMEDİ — yazma hâlâ reddedilir.
  expect(effectFor('plan', 'write_file') === 'deny', 'plan modu hâlâ yazmayı reddediyor (gevşetilmedi)');

  // 4) Sistem istemi: projenin DESIGN.md'si giriyor, olmayan projede GİRMİYOR.
  const wsYes = fs.mkdtempSync(path.join(os.tmpdir(), 'dpwire-yes-'));
  const wsNo = fs.mkdtempSync(path.join(os.tmpdir(), 'dpwire-no-'));
  try {
    fs.writeFileSync(path.join(wsYes, 'DESIGN.md'), GOOD, 'utf8');
    const pYes = agent.agentSystemPrompt(wsYes, {});
    const pNo = agent.agentSystemPrompt(wsNo, {});
    expect(pYes.length > pNo.length + 100, 'DESIGN.md varsa sistem istemi büyüyor',
      '+' + (pYes.length - pNo.length) + ' bayt');
    expect(/kazanır/.test(pYes), 'öncelik cümlesi isteme giriyor (çelişkide tasarım sistemi kazanır)');
    expect(!pYes.includes('{colors.'), 'token referansları çözülmüş (ham {colors.x} kalmamış)');
    // En kritik iddia: proje DESIGN.md'si yokken reMona'nın KENDİ
    // renderer/DESIGN.md'si sızmamalı — yoksa her üretilen proje IDE kromuna benzer.
    expect(!/Proje tasarım token/.test(pNo), 'DESIGN.md yoksa blok HİÇ eklenmiyor (reMona kromu sızmıyor)');
  } finally {
    fs.rmSync(wsYes, { recursive: true, force: true });
    fs.rmSync(wsNo, { recursive: true, force: true });
  }

  // 5) Araç GÖVDELERİ — gerçek fonksiyonlar üzerinden iki güvenlik/İşlev iddiası.
  // Hassas yol kapısı YALNIZ burada sınanır: render kareyi görsel olarak modele
  // verdiği için `.env` içeriği `read_file` onayı atlanarak sızabilirdi.
  const failStub = (m) => ({ display: 'reddedildi', output: String(m), isError: true });
  const wsTool = fs.mkdtempSync(path.join(os.tmpdir(), 'dpwire-tool-'));
  try {
    fs.writeFileSync(path.join(wsTool, '.env'), 'SECRET=1\n', 'utf8');
    const ctxTool = { vision: true, sandbox: { root: wsTool, resolve: (p) => path.join(wsTool, p) } };
    const denied = await agent.designPreviewTool({ file: '.env' }, ctxTool, failStub);
    expect(denied.isError === true && /hassas/.test(denied.output),
      'design_preview hassas dosyayı render ETMİYOR (.env sızmaz)');

    const listed = await agent.designRefTool({ action: 'list' }, null, failStub);
    if (designRefs.available()) {
      expect(listed.isError === false && /\d+ tasarım sistemi/.test(listed.output),
        'design_ref list gerçek kütüphaneyi sayıyor');
      const one = await agent.designRefTool({ action: 'load', brand: 'linear.app' }, null, failStub);
      expect(one.isError === false && one.output.length > 200,
        'design_ref load tek markanın dosyasını döndürüyor', String(one.output.length) + ' bayt');
    } else {
      expect(typeof listed.output === 'string', 'design_ref list kütüphane yokken çökmeden yanıt döner');
    }
    const bad = await agent.designRefTool({ action: 'nope' }, null, failStub);
    expect(bad.isError === true, 'design_ref bilinmeyen action reddediliyor');
  } finally {
    fs.rmSync(wsTool, { recursive: true, force: true });
  }
}

async function main() {
  console.log('— proje DESIGN.md sözleşmesi —');
  layerParser();
  layerBlock();
  layerLibrary();
  layerNegative();
  layerTemplate();
  await layerWiring();

  console.log('');
  if (fail) {
    console.log('BAŞARISIZ — ' + fail + ' iddia düştü');
    for (const f of failures) console.log('   ' + f);
  }
  console.log(`design_md: ${pass}/${pass + fail} iddia geçti`);
  process.exit(fail ? 1 : 0);
}

await main();
