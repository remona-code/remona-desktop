#!/usr/bin/env node
// i18n kataloğu çıkarıcısı — arayüzde GÖRÜNEN Türkçe metinleri toplar.
//
// Ne yapar: renderer/index.html'in metin düğümlerini ve görünen özniteliklerini
// (title, aria-label, placeholder, alt…) + renderer/*.js içindeki dize
// sabitlerini tarar; Türkçe harf içeren (çğıöşüÇĞİÖŞÜ) ya da bilinen arayüz
// sözcüklerinden oluşan dizeleri kataloğa yazar. Çıktı, sözlük dosyalarının
// (shared/locales/*.js) ANAHTAR UZAYINI tanımlar: sözlükte olup katalogda
// olmayan anahtar "bayat" sayılır (tools/i18n-check.mjs bunu kırmızıya çevirir).
//
// Kullanım:
//   node tools/i18n-extract.mjs            → özet (dil başına kapsam)
//   node tools/i18n-extract.mjs --write    → .remona/i18n/catalog.json yazar
//   node tools/i18n-extract.mjs --todo tr  → eksik anahtarları listeler
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, '.remona', 'i18n');
const CATALOG = path.join(OUT_DIR, 'catalog.json');

const TR_CHARS = /[çğıöşüÇĞİÖŞÜ]/;
// Büyük harfle başlayan tek sözcük ("Yenile", "Kaydet", "Eklentiler"): düğme/sekme
// etiketidir, kimlik değil. Kimlikler ya küçük harflidir (div, svg) ya da sayı/
// nokta taşır (utf8, v1.2), bu yüzden bu kalıp onları dışarıda bırakır.
const CAP_WORD = /^[\p{Lu}][\p{Ll}\p{L}]{2,}[….:!?]?$/u;
const LETTER = /\p{L}/u;
// Kod gibi görünen dizeler arayüz metni değildir: yol, seçici, kimlik, regex…
const CODEY = /[\\{}<>$`]|=>|::|\bpx\b|\bvar\(|\b--[a-z]/;
// Atama/karşılaştırma gibi görünen dizeler kod sayılır; ama "Boş = eşleme yok."
// gibi cümleler arayüz metnidir (ölçüldü: bu ayrım yokken katalog eksikti).
const ASSIGN = /^[\w.$]+\s*=[^=]|\s[=!]==?\s|\binstanceof\b/;
// Yorum/kod kalıntısı: şablon dizeleri ve uzun yorumlar taranırken cümle
// parçaları kataloğa sızıyordu ("… // anahtarı) main süreçteki …"). Bunlar
// arayüzde HİÇ görünmez; kapsam yüzdesini yanlış aşağı çekerler.
const NOISE = /\/\/|\/\*|\*\/|\$\{|\breturn\b|\bfunction\b|\bconst\b|\blet\b/;
// SVG yol verisi (`M14 2H6a2 2 0 0 0-2 2v16`, `M 0 1.5 L 8 5`): metin değil.
const SVG_PATH = /^[MLCZHVAQSTmlczhvaqst\d\s.,+-]+$/;
// Arayüzde görünmeyen dizeler (bkz. looksLikeUiText): bunlar çeviri kapsamına
// girmez, çünkü hiçbir kullanıcı onları bir ekranda okumaz.
const NON_UI = [
  /^Mozilla\//,                                  // UA imzası
  /^\([^)]*\|[^)]*\)$/,                          // (a|b|c) düzenli ifade
  /^\(\?(?:i|m|s)?[:(]/,                         // (?i … ) düzenli ifade
  /^\d{3}\s+[a-z_]+$/,                           // 402 payment_required
  /^(Pixel|Galaxy|iPhone|iPad)\b[^]{0,40}·/,     // cihaz profili "Pixel 5 · 393×851"
  /^\[(Devam|Onay|Ayarlar|icons|settings|terminal izleme|bu projedeki|araçlar|tarayıcı seçici)\b/i,
  /^#{1,2}\s/,                                   // markdown başlığı (istem gövdesi)
  /^You are\b/,                                  // İngilizce sistem istemi
  /^(Cascadia|Consolas|JetBrains Mono|Fira Code)\b/,
  /\bdigital art$/i,                             // görsel üretim istemi
  /\.\*|\?\)/,                                   // düzenli ifade metakarakteri
  /^\.[\s(]/,                                    // istem gövdesinden düşen cümle kırıntısı
  /prefers-color-scheme/,                        // CSS ortam sorgusu
  /Alt ajanlar paralel koşar/,                   // ajan istemi
  /jeton her çağrıda doğrulanır/,                // köprü istemi
];
// Çevrilmeyen TEKNİK BELİRTEÇLER. Bunlar kullanıcıya görünse bile hedef dilde
// AYNI yazımla görünür: klavye tuş adları (tarayıcı `e.key`/`e.code` değerleri),
// protokol sözcükleri, aygıt kimlikleri. Sözlüğe girmeleri sahte bir çeviri işi
// yaratır ve "eksik çeviri" sayısını şişirir; çevirmen bunlara karşılık
// uydurmak zorunda kalır. Ölçüldü (2026-10-21): katalogun eksik 139 metninin
// 86'sı bu sınıftaydı (tuş adları, sağlayıcı/model adları, çözünürlük kodları).
const KEY_TOKEN = /^(?:Esc(?:ape)?|Enter|Tab|Insert|Delete|Backspace|Home|End|Page(?:Up|Down)|Arrow(?:Up|Down|Left|Right)|Up|Down|Left|Right|POST|GET|PUT|PATCH|HTTP|WSL|DOMContentLoaded|AbortError|Worker|Key[A-Z])$/;
const TECH_TOKEN = new Set([
  'Coder', 'Video', 'DevTools', 'Application', 'Widget', 'Free', 'Bearer',
  'Vision', 'OAuth', 'FPS', 'GIF', 'PDF', 'Bash', 'PowerShell', 'Add',
  'MCP:', 'reMona Platform', 'localhost:5173 (Vite)',
  // Ortam/çözünürlük kodları: sayı + birim, çevrilecek sözcük yok.
  'H.264 · MP4', 'VP9 · WebM', '720p · HD', '1080p · Full HD',
  '1440p · QHD', '2160p · 4K',
  // Arama ve standart teknik etiketler.
  'SearXNG', 'Wikipedia', 'StackExchange',
  'Chat Completions', 'Messages API',
]);
const KNOWN_UI = new Set([
  'Model', 'Terminal', 'Commit', 'Git', 'Full access', 'Plan', 'Bellek', 'MCP',
  'Ajan', 'Ajanlar', 'Sohbet', 'Dosyalar', 'Tarayıcı', 'Ayarlar', 'Görev',
  'Beceri', 'Eklenti', 'Görünüm', 'Genel', 'Log', 'Belge', 'Tablo', 'Grafik',
]);

// HTML varlıkları: &amp; gibi kaçışlar sözlük anahtarında ham metin olarak durur.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»', times: '×', middot: '·', rarr: '→', larr: '←', hellip: '…' };
function decode(s) {
  return String(s).replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, body) => {
    if (body[0] === '#') {
      const n = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    const v = ENTITIES[body.toLowerCase()];
    return v === undefined ? m : v;
  });
}

function looksLikeUiText(raw, opts) {
  const s = String(raw).replace(/\s+/g, ' ').trim();
  if (s.length < 2 || s.length > 240) return false;
  if (!LETTER.test(s)) return false;
  if (CODEY.test(s)) return false;
  // Arayüzde HİÇ görünmeyen dizeler: tarayıcı UA imzaları, düzenli ifadeler,
  // ajan/sistem istemleri, cihaz ve font adları. Katalogda kalırlarsa kapsam
  // yüzdesini yanlış aşağı çekerler (ölçüldü: İngilizce %98'de takılıyordu).
  // Bu kontrol TR_CHARS'tan ÖNCE gelir: "[Devam] …" gibi istemler Türkçe
  // harf taşıdığı için aksi hâlde arayüz metni sayılıyordu.
  if (NON_UI.some((re) => re.test(s))) return false;
  if (TECH_TOKEN.has(s) || KEY_TOKEN.test(s)) return false;
  if (ASSIGN.test(s) && !/[.!?…][")']?\s*$/.test(s)) return false;
  if (NOISE.test(s)) return false;
  if (SVG_PATH.test(s) && /^[Mm]/.test(s)) return false;
  if (TR_CHARS.test(s)) return true;
  if (KNOWN_UI.has(s)) return true;
  // Tek sözcüklü etiket ("Yenile"): kimlik filtresinden ÖNCE kabul edilir.
  if (CAP_WORD.test(s)) return true;
  if (/^[\w./@-]+$/.test(s) && !TR_CHARS.test(s) && !KNOWN_UI.has(s)) return false; // tek sözcük kimlik
  // HTML yüzeyi (metin düğümü ya da görünen öznitelik) ekranda GÖRÜNÜR: küçük
  // harfli etiketler de arayüz metnidir ("kaynak yok", "kurulum gerekmez").
  if (opts && opts.isHtml && / /.test(s)) return true;
  // Türkçe harf yok ama cümle/etiket gibi: boşluk var, küçük harfle başlamıyor
  return / /.test(s) && /^[A-ZÇĞİÖŞÜ0-9(]/.test(s);
}

const found = new Map(); // metin → { files:Set, count }

// looksLikeMarkupText — şablon HTML parçası gerçekten görünen METİN mi?
// Operatör/ifade artıkları elenir; harf içermeyen parçalar da metin değildir.
function looksLikeMarkupText(s) {
  if (!s) return false;
  if (/[=+&|{}\[\]<>\\]/.test(s)) return false;      // birleştirme/ifade artığı
  if (/^['"/]/.test(s)) return false;                 // tırnak/regex kalıntısı
  if (!/\p{L}/u.test(s)) return false;                // hiç harf yok
  return true;
}

function add(text, file, where) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  // `html-string`: innerHTML şablonundan gelen metin PARÇASI da arayüz metnidir.
  // Aksi hâlde `<b>` sonrası küçük harfle başlayan ASCII parçalar ("ile kendi…
  // ekleyebilirsiniz") kataloğa hiç girmiyor ve hiçbir dile çevrilemiyordu.
  // Parça ÖNCE insan metni olmalı: şablon birleştirmesinin kod artıkları
  // ("' + ICON('check') + '", "= 0 && p", "/g, '&gt;').replace(/") katalog
  // metni değildir — kapsamı şişirip çevrilmesi imkânsız anahtarlar üretirler.
  if (where === 'html-string' && !looksLikeMarkupText(s)) return;
  const isHtml = where === 'text' || where === 'html-string' || ATTRS.includes(where);
  if (!looksLikeUiText(s, { isHtml })) return;
  const rec = found.get(s) || { files: new Set(), count: 0, where: new Set() };
  rec.files.add(file);
  rec.where.add(where);
  rec.count += 1;
  found.set(s, rec);
}

// ── HTML ────────────────────────────────────────────────────────────────────
const ATTRS = ['title', 'aria-label', 'placeholder', 'alt', 'data-tip', 'data-confirm', 'data-label'];

function scanHtml(file) {
  const raw = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const html = raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ');
  // metin düğümleri. Kapsayıcı etiket önemli: <code>/<pre> içeriği örnek kod ve
  // dosya yoludur — çevrilmez, kataloğa da girmez.
  const CODE_TAGS = /^(code|pre|kbd|samp|script|style|textarea)$/;
  const tagBefore = (idx) => {
    const lt = html.lastIndexOf('<', idx);
    if (lt < 0) return '';
    const gt = html.indexOf('>', lt);
    const body = html.slice(lt + 1, gt > -1 ? gt : lt + 60);
    const mm = /^\/?\s*([a-zA-Z0-9-]+)/.exec(body);
    return mm ? mm[1].toLowerCase() : '';
  };
  const re = />([^<>]+)</g;
  let m;
  while ((m = re.exec(html))) {
    if (CODE_TAGS.test(tagBefore(m.index))) continue;
    add(decode(m[1]), file, 'text');
  }
  // görünen öznitelikler
  const attrRe = new RegExp(`\\b(${ATTRS.join('|')})="([^"]*)"`, 'g');
  while ((m = attrRe.exec(html))) add(decode(m[2]), file, m[1]);
  // <option> ve <button> metinleri metin düğümü olarak zaten yakalandı.
}

// ── JS ──────────────────────────────────────────────────────────────────────
// Dize sabitleri: tek/çift tırnak ve şablon dizeleri. Kaçışları koruyoruz;
// şablon dizelerindeki ${…} ifadeleri anahtar olarak anlamsızdır — ifade
// içeren dizeler yalnız TAM metin olarak eşleşecek biçimde tutulur ve sözlük
// anahtarı olarak KULLANILMAZ (bkz. isTemplate).
function scanJs(file) {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const n = src.length;

  const emit = (body) => {
    if (!body) return;
    // Şablon ifadesi (${…}) tam dizeyi anahtar olmaktan çıkarır; ama ifade
    // içermeyen STATİK parçalar hâlâ arayüz metnidir.
    const dynamic = /\$\{/.test(body);
    if (!dynamic && body.length <= 240) add(body.replace(/\\(['"`\\])/g, '$1'), file, 'string');
    // Şablon HTML (innerHTML): metin parçaları ayrı metin düğümleri olur, bu
    // yüzden PARÇA anahtarları gerekir. Etiketleri atıp parçaları ekle.
    if (/[<>]/.test(body)) {
      for (const piece of body.split(/<[^>]*>/)) {
        if (dynamic && /\$\{/.test(piece)) continue;
        add(piece, file, 'html-string');
      }
    }
  };

  // Regex literali mi? Bir '/' hem bölme hem regex olabilir; önceki anlamlı
  // karaktere bakılır (klasik yaklaşım).
  const regexAllowedAfter = (ch) => ch === '' || /[(,=:[!&|?{};+\-*%~^<>]/.test(ch);

  let i = 0;
  let prev = '';
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (c === '/' && regexAllowedAfter(prev)) {
      i += 1;
      let inClass = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) { i += 1; break; }
        else if (src[i] === '\n') break;
        i += 1;
      }
      prev = '/';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === quote) break;
        j += 1;
      }
      emit(src.slice(i + 1, j));
      i = j + 1;
      prev = quote;
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i += 1;
  }
}

// ── Sağlayıcı kataloğu ──────────────────────────────────────────────────────
// `providers/catalog.js` ALAN ALAN taranır. Dosyadaki her dize arayüz metni
// değildir: model ADLARI (`fallbackModels[].name` — "Claude Sonnet 5", "Big
// Pickle") ve `id`/`baseUrl` koddur. Görünen alanlar `label` (sağlayıcı adı),
// `hint` (alt satır), `keyHint` (anahtar alanının yer tutucusu), `keyLabel`
// (alan etiketi) ve `note` (açıklama). Model adları eskiden buraya sızıyordu
// ve "çevrilmemiş" gibi sayılıyordu: ölçüldü (2026-10-21), 40'tan fazla özel
// ad eksik listesindeydi. Sağlayıcı `label`larının çoğu da özel addır; onlar
// TECH_TOKEN'da elenir, Türkçe olanlar ("Özel uç nokta", "Ollama (yerel)")
// kataloğa girer ve çevrilir.
// Uzun `note` alanları 240 karakteri aşar; add() bunları bütün olarak reddeder,
// bu yüzden not ÖNCE <b> etiketlerinden parçalanır (DOM'da da ayrı düğümlerdir).
const CATALOG_TEXT_FIELDS = /^\s{2,6}(label|hint|keyHint|keyLabel|note)\s*:\s*'((?:[^'\\]|\\.){1,4000})'/gm;

function scanProviderCatalog(file) {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  for (const m of src.matchAll(CATALOG_TEXT_FIELDS)) {
    const body = m[2].replace(/\\(['"`\\])/g, '$1');
    const pieces = /[<>]/.test(body) ? body.split(/<[^>]*>/) : [body];
    for (const piece of pieces) add(piece, file, m[1] === 'note' ? 'catalog-html' : 'catalog-' + m[1]);
  }
}

// ── Sözlükler ───────────────────────────────────────────────────────────────
// Adlandırma: `shared/locales/<kod>.js` çekirdek, `shared/locales/<kod>--<parça>.js`
// ek parça (ör. en--dynamic.js). Parçalar aynı dil koduna BİRLEŞTİRİLİR; böylece
// büyük bir dil tek dev dosyaya sıkışmaz ve parçalar ayrı ayrı gözden geçirilir.
const LOCALE_FILE = /^([a-z]{2}(?:-[A-Za-z]{2,4})?)(?:--[\w.-]+)?\.js$/;

export function localeCodes() {
  const dir = path.join(ROOT, 'shared', 'locales');
  if (!fs.existsSync(dir)) return [];
  const codes = new Set();
  for (const f of fs.readdirSync(dir)) {
    const m = LOCALE_FILE.exec(f);
    if (m) codes.add(m[1]);
  }
  return [...codes].sort();
}

export function localeFiles(code) {
  const dir = path.join(ROOT, 'shared', 'locales');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => { const m = LOCALE_FILE.exec(f); return m && m[1] === code; })
    .sort();
}

export function readDict(code) {
  const files = localeFiles(code);
  if (!files.length) return null;
  const out = {};
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, 'shared', 'locales', f), 'utf8');
    // Dosya UMD: TEK bir nesne döndürür (`module.exports = {…}`). Değerlendirmek
    // için CommonJS sarmalayıcı kullanılır; parçalar sırayla birleştirilir.
    const mod = { exports: {} };
    const fn = new Function('module', 'exports', 'globalThis', src + '\n;return module.exports;');
    const dict = fn(mod, mod.exports, globalThis);
    if (!dict || typeof dict !== 'object') continue;
    // '@patterns' DİZİDİR: düz Object.assign son gelen dosyanın listesini
    // bırakır ve öncekini SESSİZCE siler (aynı tuzak motorun merge()'inde de
    // ölçülmüştü). en.js + en--dynamic.js ayrı listeler taşıdığı için burada
    // birleştirilmezse kapı, motorda ÇALIŞAN desenleri göremez.
    const pats = Array.isArray(out['@patterns']) ? out['@patterns'].slice() : [];
    Object.assign(out, dict);
    if (Array.isArray(dict['@patterns'])) {
      const seen = new Set(pats.map((p) => String(p && p[0])));
      for (const p of dict['@patterns']) {
        if (!Array.isArray(p) || p.length !== 2) continue;
        const k = String(p[0]);
        if (seen.has(k)) continue;
        seen.add(k);
        pats.push(p);
      }
      out['@patterns'] = pats;
    }
  }
  return out;
}

export function extract() {
  // index.html + renderer modülleri (vendor ve vendor benzeri üçüncü parti hariç)
  const rendererDir = path.join(ROOT, 'renderer');
  const htmlFiles = ['renderer/index.html'];
  const jsFiles = fs.readdirSync(rendererDir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => 'renderer/' + f);
  for (const f of htmlFiles) scanHtml(f);
  for (const f of jsFiles) scanJs(f);
  // Sağlayıcı kataloğu: `hint`/`keyLabel`/`note` alanları Ayarlar → Model
  // ayarları panelinde AYNEN görünür. Taranmazsa İngilizce arayüzde Türkçe
  // ipucu satırı kalır ve sözlüğe çevirisi eklenemez (bayat anahtar sayılır).
  // Yalnız bu alanlar taranır — gerekçesi scanProviderCatalog'da.
  scanProviderCatalog('providers/catalog.js');
  return found;
}

function coverage(dict, catalog) {
  const keys = Object.keys(dict);
  if (!keys.length) return { keys: 0, pct: 0 };
  let hit = 0;
  for (const k of keys) if (catalog.has(k)) hit += 1;
  return { keys: keys.length, pct: Math.round((hit / keys.length) * 100), stale: keys.filter((k) => !catalog.has(k)) };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = process.argv.slice(2);
  const foundMap = extract();
  const catalog = new Map([...foundMap.entries()].sort((a, b) => b[1].count - a[1].count));

  if (args.includes('--write')) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const doc = {
      generatedAt: new Date().toISOString(),
      note: 'Arayüzde görünen Türkçe kaynak metinler. Sözlük anahtarları bu metinlerdir.',
      total: catalog.size,
      strings: [...catalog.entries()].map(([text, rec]) => ({
        text, count: rec.count, files: [...rec.files].sort(), where: [...rec.where].sort(),
      })),
    };
    fs.writeFileSync(CATALOG, JSON.stringify(doc, null, 2), 'utf8');
    console.log(`katalog yazıldı: ${path.relative(ROOT, CATALOG)} · ${catalog.size} metin`);
  }

  const todoIdx = args.indexOf('--todo');
  if (todoIdx >= 0) {
    const code = args[todoIdx + 1];
    const dict = readDict(code);
    if (!dict) { console.error('sözlük yok:', code); process.exit(2); }
    const missing = [...catalog.keys()].filter((k) => !(k in dict));
    console.log(missing.join('\n'));
    process.exit(0);
  }

  console.log(`katalog: ${catalog.size} benzersiz arayüz metni`);
  const byFile = new Map();
  for (const [, rec] of catalog) for (const f of rec.files) byFile.set(f, (byFile.get(f) || 0) + 1);
  for (const [f, n] of [...byFile.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${f}`);
  console.log('');
  for (const code of localeCodes()) {
    const dict = readDict(code) || {};
    const cov = coverage(dict, catalog);
    const extra = cov.stale && cov.stale.length ? ` · bayat ${cov.stale.length}` : '';
    console.log(`  ${code.padEnd(6)} ${String(cov.keys).padStart(5)} anahtar · katalogda karşılığı %${cov.pct}${extra}`);
  }
  if (!args.includes('--write')) console.log('\n(kataloğu yazmak için: --write)');
}
