#!/usr/bin/env node
// i18n kapısı — çok dilli arayüzün sözleşmesini ölçer.
//
// NEDEN KAPI: çeviri sistemi "görünmez" çalışır (kaynak metin koda gömülü,
// sözlük ayrı dosyada). Sözlükte bir yazım hatası olduğunda hiçbir şey kırılmaz,
// yalnız o satır çevrilmez — bu sessiz kayıp ancak ölçümle görülür. Kapı şunları
// zorlar:
//   1. MOTOR: t() geri zinciri (dil → İngilizce → kaynak), dil normalizasyonu,
//      değişken yerleştirme, kaynak dilde (tr) kimlik davranışı.
//   2. KAYIT: her LANGS kodu için sözlük dosyası var; sözlük dosyası olan her
//      kod LANGS'ta; varsayılan dil İngilizce.
//   3. HİJYEN: boş değer yok, kimlik çevirisi yok (değer = anahtar), parçalar
//      arasında çift anahtar yok, İngilizce değerlerde Türkçe harf yok.
//   4. ÇEKİRDEK: CORE listesi her dilde tam (gezinme + ana eylemler çevrilmeli).
//   5. BAYAT ANAHTAR: sözlükteki her anahtar kaynak kodda GEÇMELİ — yazım hatası
//      ya da silinmiş bir arayüz metni burada yakalanır.
//   6. BAĞLANTI: index.html her sözlüğü yükler ve i18n betikleri app.js'ten ÖNCE.
//   7. KAPSAM: İngilizce (ana dil) katalog metinlerinin en az KAPSAM_ESIK'ini
//      çevirir.
//
// Kullanım: node tools/i18n-check.mjs [--quiet]
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { localeCodes, localeFiles, readDict, extract } from './i18n-extract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const I18N = require('../shared/i18n.js');

// İngilizce ana dil olduğu için katalog kapsamı bu eşiğin altına düşemez.
const KAPSAM_ESIK = 70;

// ÇEKİRDEK metinler: her dilde çevrilmiş olmak ZORUNDA. Bunlar gezinme, ana
// eylemler ve durum satırları — kullanıcının ilk 10 saniyede gördüğü metinler.
const CORE = [
  'Vazgeç', 'Gönder', 'Yeni sohbet', 'Ayarlar', 'Görünüm', 'Genel', 'Görevler',
  'Günlük', 'Dosyalar', 'Çıktılar', 'Tarayıcı', 'Ajanlar', 'Sohbet', 'Bellek',
  'Güncelleme', 'İzin modu', 'Çalışma alanı', 'Model ayarları', 'Sağlayıcı ekle',
  'Sağlayıcılar', 'Plan modu', 'Değişiklikten önce sor', 'Otomatik düzenle',
  'Bilgisayar kullanımı', 'Görsel üretimi', 'Kapat (Esc)', 'Yeniden dene',
  'Giriş yap', 'Çıkış yap', 'MCP sunucuları', 'Beceri kitaplığı', 'Alt ajanlar',
  'Terminal takibi', 'Kullanım istatistikleri', 'Mobil uzaktan', 'Kaydet ve kapat',
  'Dışa aktar', 'Yeniden adlandır', 'Arşivle', 'Sohbeti sil', 'İptal et', 'Başla',
  'Daha sonra', 'Önceki', 'Sonraki (Enter)',
  // Dil paneli meta satırı — t() ile çizilir, DOM denetimi göremez (yukarı bak).
  'kaynak dil', 'metin', 'Yakınlaştırmayı sıfırla',
  'Yardım — klavye kısayolları', 'Tam erişim açılsın mı?', 'Sohbet menüsü',
  'Yeni izleme', 'Başlat ve izle', 'Ayarlar (Ctrl+,)', 'Yeni sohbet (Ctrl+N)',
  'yükleniyor…', 'hazır', 'tamamlandı', 'bağlı', 'kapalı', 'açık', 'düşünüyor',
  'çalışıyor', 'Mesaj boş olamaz', 'Bellek kaydedildi', 'Henüz sohbet yok.',
  'Fark yok', 'Sahne boş',
  'Açık dosya yok. Araç kartlarındaki büyüteç ya da metin ekleri buraya sekme açar.',
  'Açık çıktı yok. Ajanın ürettiği planlar, raporlar ve etkileşimli bileşenler burada açılır.',
];

const quiet = process.argv.includes('--quiet');
const fails = [];
const passes = [];
function ok(label, cond, detail) {
  if (cond) passes.push(label);
  else fails.push({ label, detail: detail === undefined ? '' : String(detail) });
  if (!quiet) console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? ' — ' + detail : ''}`);
}
function info(line) { if (!quiet) console.log(line); }

// ── Sözlükleri yükle ────────────────────────────────────────────────────────
const codes = localeCodes();
const dicts = {};
for (const code of codes) {
  try { dicts[code] = readDict(code) || {}; }
  catch (e) { dicts[code] = null; fails.push({ label: `${code}.js okunamadı`, detail: e.message }); }
}

// Motorun kendi deposuna yaz (Node'da global; tarayıcıda script sırası yapar).
for (const [code, dict] of Object.entries(dicts)) if (dict) I18N.merge(code, dict);

// ── 1. Kayıt ────────────────────────────────────────────────────────────────
info('i18n kapısı · kayıt');
const langs = I18N.LANGS.map((l) => l.code);
ok('dil kaydı boş değil', langs.length >= 8, `${langs.length} dil`);
ok('varsayılan dil İngilizce', I18N.DEFAULT_LANG === 'en', I18N.DEFAULT_LANG);
ok('İngilizce kayıtta', langs.includes('en'));
ok('kaynak dil (tr) kayıtta', langs.includes('tr'));
for (const code of langs) {
  if (code === 'tr') continue;
  ok(`sözlük var: ${code}`, !!dicts[code] && Object.keys(dicts[code]).length > 0,
    dicts[code] ? 'boş' : 'dosya yok');
}
for (const code of codes) {
  ok(`sözlük kayıtta: ${code}`, langs.includes(code), 'shared/locales' + code + ' ama LANGS’ta yok');
}

// ── 2. Hijyen ───────────────────────────────────────────────────────────────
info('i18n kapısı · sözlük hijyeni');
const TR_ONLY = /[çğıöşÇĞİÖŞ]/;
for (const code of codes) {
  const dict = dicts[code];
  if (!dict) continue;
  const keys = Object.keys(dict).filter((k) => k[0] !== '@');
  ok(`${code}: anahtar var`, keys.length > 0);
  const empty = keys.filter((k) => !String(dict[k] || '').trim());
  ok(`${code}: boş değer yok`, empty.length === 0, empty.slice(0, 3).join(' | '));
  // Kimlik çevirisi (değer = anahtar) YALNIZ Türkçe harf içermeyen metinlerde
  // meşrudur: ürün adları ve iki dilde aynı yazılan sözcükler ("Model", "Git",
  // "reMona Platform"). Türkçe harf taşıyan bir anahtarın
  // değeri kendisiyse o satır ÇEVRİLMEMİŞ demektir.
  const ident = keys.filter((k) => String(dict[k]) === k && /[çğıöşüÇĞİÖŞ]/.test(k));
  ok(`${code}: çevrilmemiş kimlik yok`, ident.length === 0, ident.slice(0, 3).join(' | '));

  // Parçalar arasında çakışan anahtar: sonra yüklenen sessizce kazanır, yani
  // bir çeviri kaybolur — bunu görmek için dosyaları ayrı ayrı okuyoruz.
  const seen = new Map();
  for (const f of localeFiles(code)) {
    const src = fs.readFileSync(path.join(ROOT, 'shared', 'locales', f), 'utf8');
    const mod = { exports: {} };
    try {
      const one = new Function('module', 'exports', 'globalThis', src + '\n;return module.exports;')(mod, mod.exports, globalThis);
      for (const k of Object.keys(one || {})) {
        if (k[0] === '@') continue;
        if (seen.has(k)) fails.push({ label: `${code}: çift anahtar`, detail: `${k} (${seen.get(k)} + ${f})` });
        else seen.set(k, f);
      }
    } catch (e) { fails.push({ label: `${code}: ${f} ayrıştırılamadı`, detail: e.message }); }
  }
  if (code === 'en') {
    const tr = keys.filter((k) => TR_ONLY.test(String(dict[k])));
    ok('en: değerlerde Türkçe harf yok (çevrilmemiş satır)', tr.length === 0, tr.slice(0, 4).join(' | '));
  }
}

// ── 3. Çekirdek ─────────────────────────────────────────────────────────────
info('i18n kapısı · çekirdek metinler');
for (const k of CORE) ok(`en çekirdekte: ${k.slice(0, 26)}`, !!dicts.en && k in dicts.en);
for (const code of codes) {
  if (code === 'tr' || !dicts[code]) continue;
  const missing = CORE.filter((k) => !(k in dicts[code]));
  ok(`${code}: çekirdek tam (${CORE.length - missing.length}/${CORE.length})`, missing.length === 0,
    missing.slice(0, 4).join(' | '));
}

// ── 4. Bayat anahtarlar ─────────────────────────────────────────────────────
// Anahtar, kaynak kodda GEÇMEK zorunda. Bayat anahtar = yazım hatası ya da
// silinmiş arayüz metni; ikisi de sessizce ölü çeviri bırakır.
info('i18n kapısı · bayat anahtarlar');
const hay = [];
const push = (rel) => { try { hay.push(fs.readFileSync(path.join(ROOT, rel), 'utf8')); } catch { /* yok */ } };
push('renderer/index.html');
for (const f of fs.readdirSync(path.join(ROOT, 'renderer'))) if (f.endsWith('.js')) push('renderer/' + f);
push('main.js');
push('shared/i18n.js');
push('shared/remona-api.js');
const raw = hay.join('\n');
const collapsed = raw.replace(/\s+/g, ' ');
// Katalog da sayılır: JS dize sabitlerindeki kaçışlar (commit\'le) ve HTML
// varlıkları (&amp;) ham kaynakta birebir görünmez, katalogda çözülmüş hâliyle
// durur. Sınır: bir anahtar yalnız YORUMDA geçiyorsa bayat sayılmaz — kapı
// yazım hatasını yakalamayı hedefler, kullanılmayan çeviriyi değil.
let catalogKeys = new Set();
try { catalogKeys = new Set(extract().keys()); } catch { /* katalog yoksa ham tarama yeter */ }
const present = (key) => raw.includes(key) || collapsed.includes(key)
  || raw.includes(key.replace(/&/g, '&amp;')) || catalogKeys.has(key);

let staleTotal = 0;
for (const code of codes) {
  const dict = dicts[code];
  if (!dict) continue;
  const stale = Object.keys(dict).filter((k) => k[0] !== '@' && !present(k));
  staleTotal += stale.length;
  ok(`${code}: bayat anahtar yok`, stale.length === 0, stale.slice(0, 5).join(' | '));
}

// ── 5. index.html bağlantısı ────────────────────────────────────────────────
info('i18n kapısı · index.html bağlantısı');
const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
const appAt = html.indexOf('src="app.js"');
ok('app.js betiği bulundu', appAt > 0);
const tagAt = (src) => html.indexOf(`src="${src}"`);
for (const src of ['../shared/i18n.js', 'i18n-panel.js']) {
  const at = tagAt(src);
  ok(`yükleniyor: ${src}`, at > 0);
  ok(`app.js'ten önce: ${src}`, at > 0 && appAt > 0 && at < appAt);
}
const localeDir = path.join(ROOT, 'shared', 'locales');
for (const f of fs.readdirSync(localeDir).filter((f) => f.endsWith('.js'))) {
  ok(`yükleniyor: locales/${f}`, tagAt('../shared/locales/' + f) > 0);
}

// ── 6. Motor davranışı ──────────────────────────────────────────────────────
info('i18n kapısı · motor');
const enDict = dicts.en || {};
const deDict = dicts.de || {};
const deOnlyMissing = Object.keys(enDict).find((k) => k[0] !== '@' && !(k in deDict) && String(enDict[k]) !== k);
const coreKey = 'Ayarlar';

I18N.setLang('en', { persist: false });
ok('en: t(Ayarlar) = Settings', I18N.t(coreKey) === 'Settings', I18N.t(coreKey));
I18N.setLang('tr', { persist: false });
ok('tr: kaynak metin aynen döner', I18N.t(coreKey) === coreKey, I18N.t(coreKey));
ok('tr: bilinmeyen metin bozulmaz', I18N.t('Bilinmeyen metin') === 'Bilinmeyen metin');
I18N.setLang('de', { persist: false });
ok('de: t(Ayarlar) = Einstellungen', I18N.t(coreKey) === 'Einstellungen', I18N.t(coreKey));
if (deOnlyMissing) {
  ok('de: eksik anahtar İngilizceye düşer',
    I18N.t(deOnlyMissing) === enDict[deOnlyMissing], `${deOnlyMissing} → ${I18N.t(deOnlyMissing)}`);
} else {
  ok('de: eksik anahtar İngilizceye düşer', false, 'de sözlüğünde eksik anahtar yok (test edilemedi)');
}
ok('bilinmeyen dil varsayılana düşer', I18N.normLang('xx-YY') === '', I18N.normLang('xx-YY'));
ok('bölge eki normalize: pt → pt-BR', I18N.normLang('pt') === 'pt-BR', I18N.normLang('pt'));
ok('bölge eki normalize: zh → zh-CN', I18N.normLang('zh') === 'zh-CN', I18N.normLang('zh'));
ok('bölge eki normalize: de-AT → de', I18N.normLang('de-AT') === 'de', I18N.normLang('de-AT'));
ok('değişken yerleştirme {0}', I18N.t('{0} sn', [5]) === '5 sn', I18N.t('{0} sn', [5]));
ok('değişken yerleştirme {ad}', I18N.t('Merhaba {ad}', { ad: 'A' }) === 'Merhaba A', I18N.t('Merhaba {ad}', { ad: 'A' }));
ok('has(): çeviri var', I18N.has(coreKey, 'en') === true);
ok('has(): kaynak dilde çeviri yok', I18N.has(coreKey, 'tr') === false);
I18N.setLang('en', { persist: false });

// ── 6b. DOM: metin değişimi ve dil değişimi ──────────────────────
// İki sessiz arıza yalnız DOM'ı ölçerek görülür:
//   a) aynı düğüme app.js YENİ metin yazarsa (ör. durum "hazır" → "tamamlandı")
//      önbellekteki eski kaynak kullanılmamalı — yoksa yeni metin eski çeviriyle örtülür.
//   b) dil değişince TÜM düğümler kaynaktan yeniden çevrilmeli — çevrilmiş değer
//      "bizim yazdığımız değer" sanılıp atlanırsa arayüz eski dilde kalır.
// Gerçek tarayıcı açmadan, motorun walk() sözleşmesi (nodeType/firstChild/
// nextSibling + hasAttribute/matches) kadarı taklit edilir.
function fakeRoot() {
  const root = {
    nodeType: 1, tagName: 'DIV', attrs: {}, firstChild: null, nextSibling: null, parentElement: null,
    hasAttribute() { return false; }, getAttribute() { return null; },
    setAttribute() {}, matches() { return false; },
  };
  const t1 = { nodeType: 3, nodeValue: 'hazır', parentElement: root, nextSibling: null };
  const t2 = { nodeType: 3, nodeValue: 'tamamlandı', parentElement: root, nextSibling: null };
  t1.nextSibling = t2;
  root.firstChild = t1;
  return { root, t1, t2 };
}

info('i18n kapısı · dom');
const dom = fakeRoot();
globalThis.document = {
  body: dom.root,
  documentElement: { lang: '', setAttribute(k, v) { this[k] = v; } },
};
try {
  I18N.setLang('en', { persist: false });
  I18N.translateTree(dom.root);
  ok('DOM: metin çevrildi', dom.t1.nodeValue === 'ready', dom.t1.nodeValue);

  // app.js aynı düğüme yeni kaynak metin yazar.
  dom.t1.nodeValue = 'tamamlandı';
  I18N.translateTree(dom.root);
  ok('DOM: değişen metin YENİ kaynakla çevrildi', dom.t1.nodeValue === 'completed', dom.t1.nodeValue);

  // Dil değişimi: refresh() tüm belgeyi kaynaktan yeniden çevirir.
  I18N.setLang('de', { persist: false });
  const expected = deDict['tamamlandı'] || enDict['tamamlandı'];
  ok('DOM: dil değişince metin yeniden çevrildi', dom.t1.nodeValue === expected, dom.t1.nodeValue + ' ≠ ' + expected);
  ok('DOM: belge lang özniteliği = de', globalThis.document.documentElement.lang === 'de', globalThis.document.documentElement.lang);
  // TEXTAREA: içerik KORUNUR (kullanıcı metni), placeholder ÇEVRİLİR (arayüz
  // metni). Ölçülmüş hata: composer ipucu İngilizce arayüzde Türkçe kalıyordu —
  // SKIP_TAGS textarea'yı atlıyor, walk() de atlanan düğümün özniteliklerini
  // hiç çevirmiyordu.
  const ta = {
    nodeType: 1, tagName: 'TEXTAREA', isContentEditable: false,
    attrs: { placeholder: 'Ayarlar' }, firstChild: null, nextSibling: null, parentElement: null,
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
    getAttribute(k) { return this.hasAttribute(k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = v; },
    matches() { return false; },
  };
  const taText = { nodeType: 3, nodeValue: 'Ayarlar', parentElement: ta, nextSibling: null };
  ta.firstChild = taText;
  I18N.setLang('de', { persist: false });
  I18N.translateTree(ta);
  ok('DOM: textarea placeholder çevrildi', ta.attrs.placeholder === 'Einstellungen', ta.attrs.placeholder);
  ok('DOM: textarea İÇERİĞİ çevrilmedi', taText.nodeValue === 'Ayarlar', taText.nodeValue);
  // Çok satırlı metin düğümü: HTML kaynağı uzun paragraflarda satır sonu +
  // girinti bırakır ("... ve coder\n   koşularında ..."). Arama iç boşlukları
  // sadeleştirmezse anahtar eşleşmez (canlı ölçüm: 44 Türkçe kalıntı).
  dom.t1.nodeValue = 'Yeni\n    sohbet';
  I18N.translateTree(dom.root);

  const multilineWant = I18N.t('Yeni sohbet');
  ok('DOM: çok satırlı metin çevrildi', dom.t1.nodeValue.trim() === multilineWant, JSON.stringify(dom.t1.nodeValue) + ' ≠ ' + JSON.stringify(multilineWant));
  // BİLEŞİK ETİKET: "ad · durum" runtime birleşimidir; tam hâli sözlükte
  // olmaz. Parçalar ayrı çevrilmezse İngilizce arayüzde "… · Kapalı" kalır.
  dom.t1.nodeValue = 'Ayarlar · Ajanlar';
  I18N.translateTree(dom.root);
  const compWant = I18N.t('Ayarlar') + ' · ' + I18N.t('Ajanlar');
  ok('DOM: bileşik etiket parçaları çevrildi', dom.t1.nodeValue.trim() === compWant, JSON.stringify(dom.t1.nodeValue) + ' ≠ ' + JSON.stringify(compWant));
  // UZUN PARAGRAF: yardım metinleri 240 karakteri aşar. Sınır düşükken bu
  // düğümler hiç çevrilmiyordu — "Görevler" açıklaması 13 dilde Türkçe kaldı.
  const longSrc = 'Zamanı gelince yeni bir sohbet/coder görevi açıp istemi kendiliğinden gönderen\n              zamanlanmış istemler. Her görev bir projeye bağlıdır; koşusu o projenin\n              klasöründe yapılır ve açılan görev o projenin altında görünür.';
  const longWant = I18N.t(longSrc.replace(/\s+/g, ' '));
  ok('uzun paragraf düğümü eski 240 sınırının üstünde (iddia duyarlı)', longSrc.length > 240, 'uzunluk ' + longSrc.length);
  ok('uzun paragraf çevrilebiliyor (sözlükte var)', longWant !== longSrc, String(longWant).slice(0, 40));
  dom.t1.nodeValue = longSrc;
  I18N.translateTree(dom.root);
  ok('DOM: 240+ karakterlik paragraf çevrildi', dom.t1.nodeValue === longWant, String(dom.t1.nodeValue).slice(0, 40));

  // ÖZNİTELİK KAYNAĞI: app.js bir özniteliği (composer ipucu) DEĞİŞTİRDİĞİNDE
  // önbellekteki eski kaynak kullanılmamalı. Ölçülen arıza (2026-10-20): koşu
  // başlayınca ipucu "A run is in progress…" yerine boşta ipucuna geri
  // dönüyordu — çünkü yeni metin çevrilebilir olduğu sürece kaynak tazelenmiyor,
  // düğüme ESKİ kaynağın çevirisi yazılıyordu.
  const BUSY_PROMPT = 'Koşu sürüyor — yazdığınız mesaj kuyruğa alınır (Enter) ya da koşuya iletilir';
  const IDLE_PROMPT = "reMona'ya bir şey sor…   (@ bağlam · / komutlar · $ beceriler)";
  const inp = {
    nodeType: 1, tagName: 'TEXTAREA', isContentEditable: false,
    attrs: { placeholder: IDLE_PROMPT }, firstChild: null, nextSibling: null, parentElement: null,
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
    getAttribute(k) { return this.hasAttribute(k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = v; },
    matches() { return false; },
  };
  I18N.setLang('en', { persist: false });
  I18N.translateTree(inp);
  const idleEn = inp.attrs.placeholder;
  // Beklenen metin sözlük anahtarıyla KARŞILAŞTIRILMAZ: HTML kaynağı üç boşluk
  // taşır, motor boşlukları sadeleştirerek çevirir — bu yüzden birebir eşitlik
  // yanlış kırmızı verir. Ölçüt: Türkçe kaynaktan farklı + Türkçe harf yok.
  ok('DOM: boşta ipucu çevrildi',
    idleEn !== IDLE_PROMPT && /^Ask reMona/.test(idleEn) && !/[çğıöşüÇĞİÖŞÜ]/.test(idleEn),
    idleEn);
  inp.attrs.placeholder = BUSY_PROMPT;
  I18N.translateTree(inp);
  ok('DOM: koşu ipucu YENİ kaynakla çevrildi',
    inp.attrs.placeholder === enDict[BUSY_PROMPT] && inp.attrs.placeholder !== idleEn,
    inp.attrs.placeholder);
  inp.attrs.placeholder = IDLE_PROMPT;
  I18N.translateTree(inp);
  ok('DOM: koşu bitince ipucu boşta metnine döndü', inp.attrs.placeholder === idleEn, inp.attrs.placeholder);

  // KUYRUK ŞERİDİ: koşu sırasında sohbet kutusunda görünen metinler. Ölçülen
  // arıza: "Koşu sürüyor — tur bitince sırayla gönderilir" ve "Koşu bekleniyor"
  // sözlükte HİÇ yoktu; İngilizce arayüzde Türkçe kalıyordu.
  const QUEUE_KEYS = [
    'Koşu sürüyor — tur bitince sırayla gönderilir',
    'Koşu bekleniyor',
    'Önce',
    'Gönderim zamanı (tur bitince mi, dakika sonra mı)',
    'Kuyruktan çıkar',
    'Kuyruğa geri koy',
  ];
  for (const code of codes.filter((c) => c !== 'tr')) {
    // Dilin KENDİ sözlüğüne bakılır: has() İngilizce'ye düştüğü için, o dilde
    // çeviri silinse bile "var" derdi (ölçüldü: enjeksiyon kapıyı düşürmüyordu).
    const own = dicts[code] || {};
    const missing = QUEUE_KEYS.filter((k) => !Object.prototype.hasOwnProperty.call(own, k));
    ok(`${code}: kuyruk şeridi metinleri çevrili`, missing.length === 0, missing.slice(0, 3).join(' | '));
  }
  // Sayısal bileşik etiket ("2 kuyrukta · 1 öncelikli"): desenle çözülür, tam
  // anahtar yoktur. Desen listesi kırılırsa rozet Türkçe kalır.
  I18N.setLang('en', { persist: false });
  dom.t1.nodeValue = '2 kuyrukta · 1 öncelikli';
  I18N.translateTree(dom.root);
  ok('DOM: kuyruk sayısal etiketi desenle çevrildi',
    /2 in the queue/.test(dom.t1.nodeValue) && /1 priority/.test(dom.t1.nodeValue),
    dom.t1.nodeValue);
} finally {
  delete globalThis.document;
  I18N.setLang('en', { persist: false });
}

// ── 6c. YÖN (RTL) ─────────────────────────────────────────────────────────
// Ölçülen arıza: motor yalnız lang/data-lang yazıyordu, dir yazmıyordu —
// Arapça arayüz LTR akışta kalıp sola yaslanıyordu. Yön dile bağlıdır;
// kullanıcıya ayrı ayar sunulmaz.
{
  const attrs = new Map();
  globalThis.document = {
    documentElement: {
      setAttribute: (k, v) => { attrs.set(k, String(v)); },
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    },
  };
  try {
    ok('motor yön yardımcısını dışa aktarıyor', typeof I18N.applyDirection === 'function');
    ok('RTL dil listesi Arapçayı içeriyor', Array.isArray(I18N.RTL_LANGS) && I18N.RTL_LANGS.includes('ar'),
      JSON.stringify(I18N.RTL_LANGS));
    for (const [code, want] of [['ar', 'rtl'], ['en', 'ltr'], ['de', 'ltr'], ['ja', 'ltr'], ['hi', 'ltr']]) {
      I18N.setLang(code, { persist: false });
      I18N.applyDirection();
      ok(
        'yön ' + code + ' → ' + want,
        attrs.get('dir') === want && attrs.get('data-dir') === want,
        'dir=' + attrs.get('dir') + ' data-dir=' + attrs.get('data-dir'),
      );
    }
  } finally {
    delete globalThis.document;
    I18N.setLang('en', { persist: false });
  }
}

// ── 7. Kapsam ───────────────────────────────────────────────────────────────
info('i18n kapısı · kapsam');
let catalogSize = 0;
try {
  const cat = extract();
  catalogSize = cat.size;
  const translated = [...cat.keys()].filter((t) => I18N.has(t, 'en')).length;
  const pct = catalogSize ? Math.round((translated / catalogSize) * 100) : 0;
  ok(`İngilizce katalog kapsamı ≥ %${KAPSAM_ESIK} (${translated}/${catalogSize} = %${pct})`, pct >= KAPSAM_ESIK);
} catch (e) {
  ok('katalog çıkarılabildi', false, e.message);
}

// ── 8. Sessiz sözlük hataları ───────────────────────────────────────────────
info('i18n kapısı · sessiz sözlük hataları');

// 8a. Çalışma anında kurulan güncelleme satırı: 13 dilde de çevrilmeli.
// Kuyruk ("· güncel") desende kapsanmazsa Türkçe kalır; tam eşleşmeyle
// yakalanamadığı için canlı denetimde de gözden kaçıyordu.
{
  const line = 'kurulu: reMona v0.9.13 · son denetim: 20.10.2026 21:20 · güncel';
  for (const code of I18N.LANGS.map((l) => l.code)) {
    if (code === 'tr') continue;
    I18N.setLang(code, { persist: false });
    const got = I18N.t(line);
    ok(code + ': güncelleme satırı çevrildi (kuyruk dahil)',
      got !== line && !/kurulu|son denetim|güncel/.test(got), got);
  }
  I18N.setLang('en', { persist: false });
}

// 8b. Aynı dilin parçalı dosyaları '@patterns' listelerini BİRLEŞTİRMELİ.
// (en.js + en--dynamic.js: düz atama son gelenin listesini bırakıyordu.)
{
  const probe = 'zz';
  I18N.merge(probe, { '@patterns': [['^a$', 'A']] });
  I18N.merge(probe, { '@patterns': [['^b$', 'B']] });
  const merged = (I18N.dictOf(probe)['@patterns'] || []).map((p) => p[0]).join(',');
  ok('parçalı sözlükte @patterns listeleri birleşiyor', merged === '^a$,^b$', merged);
  delete I18N.dictOf(probe);
}

// 8c. Yinelenen anahtar yok (varsa ilk çeviri sessizce kaybolur).
// 8d. Yapı bütünlüğü: dosyadaki üst düzey anahtar satırı = yüklenen anahtar.
{
  const dir = path.join(ROOT, 'shared', 'locales');
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.js')) continue;
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const seen = new Set();
    const dup = [];
    let declared = 0;
    for (const ln of src.split(/\r?\n/)) {
      const m = /^ {4}"((?:[^"\\]|\\.)*)":/.exec(ln);
      if (!m) continue;
      declared += 1;
      let key;
      try { key = JSON.parse('"' + m[1] + '"'); } catch { continue; }
      if (seen.has(key)) dup.push(key);
      else seen.add(key);
    }
    ok(f + ': yinelenen anahtar yok', dup.length === 0, dup.slice(0, 2).join(' | '));
    let loaded = 0;
    try { loaded = Object.keys(require(path.join(dir, f))).length; } catch { loaded = -1; }
    ok(f + ': yapı bütünlüğü (satır = anahtar)', declared === loaded, declared + ' ≠ ' + loaded);
  }
}

// ── Rapor ───────────────────────────────────────────────────────────────────
if (!quiet) {
  console.log('');
  console.log('  dil      anahtar   çekirdek');
  for (const code of codes) {
    const d = dicts[code];
    const n = d ? Object.keys(d).filter((k) => k[0] !== '@').length : 0;
    const core = (code === 'tr' || !d) ? '—' : `${CORE.filter((k) => k in d).length}/${CORE.length}`;
    console.log(`  ${code.padEnd(7)} ${String(n).padStart(7)}   ${core}`);
  }
  console.log('');
}
const total = passes.length + fails.length;
if (fails.length) {
  console.log(`i18n: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + f.detail : ''}`);
  process.exit(1);
}
console.log(`i18n: PASS · ${total}/${total} iddia · ${catalogSize} katalog metni · ${staleTotal} bayat anahtar`);
