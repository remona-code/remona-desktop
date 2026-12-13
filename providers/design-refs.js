// reMona — `design_ref` aracı: 84 markanın tasarım sistemine istek üzerine erişim.
//
// Neden bir KÜTÜPHANE (prompt'a gömülü metin değil): 84 dosya 2.454 KB.
// Hepsini isteme koymak bağlam bütçesini tek hamlede yakar ve ajan yine de
// hangi kuralın geçerli olduğunu bilemez. s2c'nin `design_system` bloğunun
// tersi bir tercih bu: sistem bloğu PROJENİN kendi DESIGN.md'sinden gelir
// (bkz. providers/design-md.js), marka referansı ise yalnız ARAÇLA, TEK dosya
// olarak ve ajan istediğinde gelir.
//
// Lisans: MIT (VoltAgent/awesome-design-md, commit 3b60532). Atıf ve sınırlar
// assets/design-refs/NOTICE.md içinde; dağıtımda LICENSE dosyası korunur.
//
// Şema notu: 84 dosyanın 10'unda YAML ön-bilgisi YOK (kraken, lamborghini,
// lovable, mastercard, runwayml, sanity, spotify, starbucks, tesla, theverge).
// Bunlar reddedilmez — başlıktan ad, gövdeden açıklama türetilir. Ölçüm:
// reference/awesome-design-md taraması, 2026-10-20.
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const designMd = require('./design-md');

const LIB_DIR = path.join(__dirname, '..', 'assets', 'design-refs');
const MAX_LOAD_BYTES = 48 * 1024;
const DESC_MAX = 150;
const BRAND_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

let cachedIndex = null;

function libDir() {
  return LIB_DIR;
}

function available() {
  try { return fs.statSync(LIB_DIR).isDirectory(); } catch { return false; }
}

// brands — kütüphanedeki dizin adları (dosyası olanlar).
function brands() {
  try {
    return fs.readdirSync(LIB_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .filter((n) => {
        try { return fs.statSync(path.join(LIB_DIR, n, 'DESIGN.md')).isFile(); } catch { return false; }
      })
      .sort();
  } catch {
    return [];
  }
}

function firstSentence(text, max) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^["']|["']$/g, '')
    .trim();
  if (!clean) return '';
  const cut = clean.search(/\.\s/);
  const one = cut > 20 ? clean.slice(0, cut + 1) : clean;
  return one.length > max ? one.slice(0, max - 1).trimEnd() + '…' : one;
}

function titleFromBody(body) {
  const m = /^#\s+(.+)$/m.exec(String(body || ''));
  if (!m) return '';
  return m[1].replace(/^Design System Inspired by\s+/i, '').trim();
}

// entryFor — bir markanın dizin kaydı. Ön-bilgi varsa oradan, yoksa gövdeden
// türetilir; iki durum da AYNI alanları döndürür ki liste tutarlı kalsın.
function entryFor(brand) {
  const file = path.join(LIB_DIR, brand, 'DESIGN.md');
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const parsed = designMd.parse(text);
  const meta = parsed.meta || {};
  const name = String(meta.name || '').trim() || titleFromBody(parsed.body) || brand;
  const desc = String(meta.description || '').trim()
    || firstSentence(designMd.sectionOf(parsed.body, 'Overview'), DESC_MAX)
    || '';
  return {
    brand,
    name,
    description: firstSentence(desc, DESC_MAX),
    hasFrontmatter: parsed.hasFrontmatter === true && !!parsed.meta,
    colors: meta.colors && typeof meta.colors === 'object' ? Object.keys(meta.colors).length : 0,
    components: meta.components && typeof meta.components === 'object' ? Object.keys(meta.components).length : 0,
    bytes: Buffer.byteLength(text, 'utf8'),
  };
}

// index — 84 dosya bir kez ayrıştırılır; her `list` çağrısında 2,4 MB
// yeniden okumak gereksiz maliyet (ve disk gürültüsü).
function index(force) {
  if (cachedIndex && !force) return cachedIndex;
  const out = [];
  for (const brand of brands()) {
    const e = entryFor(brand);
    if (e) out.push(e);
  }
  cachedIndex = out;
  return out;
}

function resetCache() {
  cachedIndex = null;
}

// list — marka + tek satır açıklama. Prompt'a girecek kadar kısa.
function list() {
  return index().map((e) => ({
    brand: e.brand,
    name: e.name,
    description: e.description,
    hasFrontmatter: e.hasFrontmatter,
  }));
}

// search — yalnız ad/açıklama içinde arar. Gövde metninde aramak, "hangi
// referans bana uygun" sorusunu 84 tam metin taramasına çevirirdi.
function search(query) {
  const q = String(query == null ? '' : query).trim().toLowerCase();
  if (!q) return list();
  return index()
    .filter((e) => e.brand.toLowerCase().includes(q)
      || e.name.toLowerCase().includes(q)
      || e.description.toLowerCase().includes(q))
    .map((e) => ({ brand: e.brand, name: e.name, description: e.description }));
}

// safeFile — marka adı bir DİZİN adıdır: kaçış ve mutlak yol reddedilir.
function safeFile(brand) {
  const b = String(brand == null ? '' : brand).trim().toLowerCase();
  if (!BRAND_RE.test(b)) throw new Error(`geçersiz marka adı: «${b}»`);
  const dir = path.join(LIB_DIR, b);
  const file = path.join(dir, 'DESIGN.md');
  // Sözlü denetim yeterli değil: gerçek yolu da kök altında olmalı.
  const realRoot = (() => { try { return fs.realpathSync(LIB_DIR); } catch { return LIB_DIR; } })();
  let realFile = file;
  try { realFile = fs.realpathSync(file); } catch { throw new Error(`referans yok: ${b}`); }
  const below = realFile.toLowerCase().startsWith(realRoot.toLowerCase() + path.sep);
  if (!below) throw new Error(`yol kütüphanenin dışına çıkıyor: ${b}`);
  return { brand: b, file: realFile };
}

// load — TEK markanın sistemi. `section` verilirse yalnız o bölüm döner
// (ör. "Iteration Guide"), böylece ajan dosyanın tamamını bağlama almaz.
function load(brand, opts = {}) {
  const { brand: b, file } = safeFile(brand);
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    throw new Error(`okunamadı (${b}): ${String((e && e.message) || e)}`);
  }
  const parsed = designMd.parse(text);
  const wantSection = String(opts.section || '').trim();

  if (wantSection) {
    const sec = designMd.sectionOf(parsed.body, wantSection);
    if (!sec) {
      const have = Array.from(designMd.sections(parsed.body).keys());
      throw new Error(`«${wantSection}» bölümü yok (${b}). Mevcut bölümler: ${have.join(', ') || '(yok)'}`);
    }
    return {
      ok: true,
      brand: b,
      section: wantSection,
      text: sec,
      bytes: Buffer.byteLength(sec, 'utf8'),
      hasFrontmatter: parsed.hasFrontmatter === true && !!parsed.meta,
      sections: Array.from(designMd.sections(parsed.body).keys()),
    };
  }

  const bytes = Buffer.byteLength(text, 'utf8');
  const truncated = bytes > MAX_LOAD_BYTES;
  const body = truncated
    ? text.slice(0, MAX_LOAD_BYTES) + '\n\n> (kırpıldı — dosya ' + Math.round(bytes / 1024) + ' KB; bölüm seçerek daha fazlasını alabilirsin)'
    : text;

  // Ayrıştırma uyarıları ajana GÖRÜNÜR olmalı: sessiz yutulan bozuk YAML,
  // ajanın token'ları yanlış okumasına yol açar.
  return {
    ok: true,
    brand: b,
    text: body,
    bytes: Buffer.byteLength(body, 'utf8'),
    truncated,
    hasFrontmatter: parsed.hasFrontmatter === true && !!parsed.meta,
    sections: Array.from(designMd.sections(parsed.body).keys()),
    parseErrors: parsed.errors,
    parseWarnings: parsed.warnings,
  };
}

// stats — kütüphanenin durumu (kapı ve teşhis için).
function stats() {
  const all = index();
  const withFm = all.filter((e) => e.hasFrontmatter);
  const withoutFm = all.filter((e) => !e.hasFrontmatter).map((e) => e.brand);
  return {
    dir: LIB_DIR,
    available: available(),
    files: all.length,
    withFrontmatter: withFm.length,
    withoutFrontmatter: withoutFm,
    totalBytes: all.reduce((n, e) => n + e.bytes, 0),
  };
}

module.exports = {
  LIB_DIR,
  MAX_LOAD_BYTES,
  available,
  brands,
  index,
  resetCache,
  list,
  search,
  load,
  stats,
  safeFile,
};
