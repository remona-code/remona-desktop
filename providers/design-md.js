// reMona — proje `DESIGN.md` sözleşmesi: ayrıştırma, doğrulama, prompt bloğu.
//
// Neden tek modül: aynı şemayı ÜÇ tüketici okuyor —
//   1. `design_ref` aracı (kütüphanedeki 84 dosyanın adı/açıklaması),
//   2. proje tasarım kapısı (`tools/designproj-check.mjs`: token'lar gerçekten
//      kullanılıyor mu, her `{colors.x}` referansı tanımlı mı),
//   3. sistem istemine giren blok (`designSystemBlock`).
// Üçü ayrı ayrıştırıcı taşısaydı "geçerli" tanımı sessizce ayrışırdı.
//
// Şema ölçümle çıkarıldı, tahminle değil: `reference/awesome-design-md`
// altındaki 84 dosyanın ÖN-BİLGİ anahtarları `version, name, description,
// colors, typography, spacing, rounded, components` ve 74/84 dosyada birebir
// aynı. Kalan 10 dosyada ön-bilgi YOK (kraken, lamborghini, lovable, mastercard,
// runwayml, sanity, spotify, starbucks, tesla, theverge) — bu yüzden ayrıştırıcı
// "ön-bilgi yok" durumunu HATA değil, eksik-şema olarak bildirir; gövde metni
// yine değerlidir.
//
// Neden bağımlılık yok: proje sıfır-runtime-dependency ile duruyor. İhtiyaç
// duyulan YAML alt kümesi dar — iç içe eşlemler (girinti), skalerler ve
// isteğe bağlı listeler. Tam YAML yerine bu alt küme ayrıştırılır ve
// ayrıştıramadığı satırı sessizce yutmaz, `errors` içinde bildirir.
'use strict';

const fs = require('fs');
const path = require('path');

const REQUIRED_KEYS = ['version', 'name', 'description', 'colors', 'typography', 'spacing', 'rounded', 'components'];
const SYSTEM_BLOCK_MAX = 4096;
const FILE_MAX_BYTES = 96 * 1024;

// ---------------------------------------------------------------- frontmatter ----
// `---` ile çevrili ilk blok. Kapanış yoksa ön-bilgi SAYILMAZ (gövdenin
// tamamını YAML sanmak, en sık yapılan ayrıştırma hatası).
function splitFrontmatter(text) {
  const src = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const lines = src.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    if (lines[i].trim() === '---') { start = i; break; }
    return { yaml: '', body: src, hasFrontmatter: false };
  }
  if (start === -1) return { yaml: '', body: src, hasFrontmatter: false };
  let end = -1;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break; }
  }
  if (end === -1) return { yaml: '', body: src, hasFrontmatter: false };
  return {
    yaml: lines.slice(start + 1, end).join('\n'),
    body: lines.slice(end + 1).join('\n'),
    hasFrontmatter: true,
  };
}

function stripQuotes(value) {
  const v = String(value == null ? '' : value).trim();
  if (v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'"))) {
    const inner = v.slice(1, -1);
    return v[0] === '"' ? inner.replace(/\\"/g, '"').replace(/\\n/g, '\n') : inner;
  }
  return v;
}

function scalar(raw) {
  const v = stripQuotes(raw);
  if (v === '') return '';
  if (/^-?\d+$/.test(v)) return Number(v);
  if (/^-?\d*\.\d+$/.test(v)) return Number(v);
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null' || v === '~') return null;
  return v;
}

// parseYaml — girinti tabanlı eşleme ayrıştırıcısı. Listeler (`- x`) de
// desteklenir: şemada zorunlu değil ama referans dosyalarında geçiyor.
function parseYaml(yaml) {
  const root = {};
  const errors = [];
  const stack = [{ indent: -1, node: root }];
  // YAML düz skaleri alt satıra sarkabilir (referans dosyalarında `description`
  // böyle yazılmış: 74 dosyanın bir kısmında değer 3-4 satıra yayılıyor).
  // Devam satırı, kendi anahtarından DAHA DERİN girintili olan ve anahtar
  // biçimine uymayan satırdır; değere boşlukla eklenir.
  let pending = null;

  const lines = String(yaml || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    if (/^\s*#/.test(raw)) continue;
    const indent = raw.match(/^\s*/)[0].replace(/\t/g, '  ').length;
    const content = raw.trim();

    // Devam satırı — kapsayıcı yığınına dokunmadan değere eklenir.
    if (pending && indent > pending.indent && !content.startsWith('- ')) {
      const holder = pending.holder;
      holder[pending.key] = String(holder[pending.key] || '') + ' ' + content;
      continue;
    }
    pending = null;

    // Kapsayıcıyı bul: girintisi bizden KÜÇÜK olan en yakın eşleme.
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].node;

    if (content.startsWith('- ')) {
      if (!Array.isArray(parent)) { errors.push(`satır ${i + 1}: liste öğesi eşleme içinde değil`); continue; }
      parent.push(scalar(content.slice(2)));
      continue;
    }

    // Anahtar: ASCII ile sınırlı DEĞİL. Referans dosyalarının birinde anahtar
    // Çince yazılmış (`属于:`), birinde `description: |` blok skaleri var.
    // Devam satırı yukarıda yakalandığı için burada ':' içeren satır güvenle
    // anahtar sayılabilir.
    const m = /^([^:#]+?)\s*:\s*(.*)$/.exec(content);
    if (!m) { errors.push(`satır ${i + 1}: ayrıştırılamadı — «${content.slice(0, 60)}»`); continue; }
    const key = stripQuotes(m[1]);
    const rest = m[2];

    // Blok skaler: `|` satırsonlarını korur, `>` boşluğa çevirir. Toplanan
    // satırların ortak girintisi kırpılır — yoksa değer iki boşlukla başlar.
    if (/^[|>][+-]?$/.test(rest)) {
      const fold = rest[0] === '>';
      const collected = [];
      let last = i;
      for (let j = i + 1; j < lines.length; j++) {
        const line = lines[j];
        if (!line.trim()) { collected.push(''); last = j; continue; }
        const ind = line.match(/^\s*/)[0].replace(/\t/g, '  ').length;
        if (ind <= indent) break;
        collected.push(line);
        last = j;
      }
      while (collected.length && collected[collected.length - 1].trim() === '') collected.pop();
      const indents = collected.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length);
      const cut = indents.length ? Math.min(...indents) : 0;
      const text = collected.map((l) => l.slice(cut)).join(fold ? ' ' : '\n');
      parent[key] = fold ? text.replace(/\s*\n\s*/g, ' ').trim() : text;
      i = last;
      continue;
    }

    if (rest === '' || rest === '{}' || rest === '[]') {
      // Kapsayıcı türü SONRAKİ satırdan gelir: `- ` ile başlıyorsa liste.
      let isList = rest === '[]';
      if (rest === '') {
        for (let j = i + 1; j < lines.length; j++) {
          if (!lines[j].trim() || /^\s*#/.test(lines[j])) continue;
          isList = lines[j].trim().startsWith('- ');
          break;
        }
      }
      const child = isList ? [] : {};
      parent[key] = child;
      if (rest === '') stack.push({ indent, node: child });
      continue;
    }
    parent[key] = scalar(rest);
    pending = { holder: parent, key, indent };
  }
  return { value: root, errors };
}

// ------------------------------------------------------------------- refs ----
// `{colors.primary}` biçimindeki referanslar `components:` içinde yoğun.
// Değerin TAMAMI referans olabileceği gibi metin içinde de geçebilir.
function collectRefs(node, trail, out) {
  if (typeof node === 'string') {
    const re = /\{([A-Za-z0-9_.-]+)\}/g;
    let m;
    while ((m = re.exec(node)) !== null) out.push({ path: trail.join('.'), ref: m[1] });
    return out;
  }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) collectRefs(v, [...trail, k], out);
  }
  return out;
}

function lookup(meta, dotted) {
  let cur = meta;
  for (const part of String(dotted).split('.')) {
    if (cur == null || typeof cur !== 'object') return { found: false };
    if (!Object.prototype.hasOwnProperty.call(cur, part)) return { found: false };
    cur = cur[part];
  }
  return { found: true, value: cur };
}

// ------------------------------------------------------------------ parse ----
function parse(text) {
  const split = splitFrontmatter(text);
  if (!split.hasFrontmatter) {
    return {
      ok: false,
      hasFrontmatter: false,
      meta: null,
      body: String(text == null ? '' : text),
      errors: ['ön-bilgi (--- ile çevrili YAML) yok'],
      warnings: [],
    };
  }
  const parsed = parseYaml(split.yaml);
  const errors = [...parsed.errors];
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    errors.push('ön-bilgi bir eşleme değil');
    return { ok: false, hasFrontmatter: true, meta: null, body: split.body, errors, warnings: [] };
  }

  const warnings = [];
  const missing = REQUIRED_KEYS.filter((k) => !Object.prototype.hasOwnProperty.call(parsed.value, k));
  if (missing.length) warnings.push('eksik anahtar: ' + missing.join(', '));

  // Her referans tanımlı olmalı — tanımsız referans, ajanın CSS'te
  // karşılığı olmayan bir token'a uzanması demektir.
  for (const r of collectRefs(parsed.value, [], [])) {
    if (!lookup(parsed.value, r.ref).found) errors.push(`tanımsız referans {${r.ref}} (${r.path})`);
  }

  return {
    ok: errors.length === 0,
    hasFrontmatter: true,
    meta: parsed.value,
    body: split.body,
    errors,
    warnings,
  };
}

// --------------------------------------------------------------- bölümler ----
// Gövdeyi `## Başlık` düzeyinde böler. Referans dosyalarının 11 bölümü bu
// düzeyde; alt başlıklar (`###`) bölümün içinde kalır.
function sections(body) {
  const out = new Map();
  const lines = String(body || '').split(/\r?\n/);
  let current = null;
  let buf = [];
  const flush = () => {
    if (current !== null) out.set(current, buf.join('\n').trim());
    buf = [];
  };
  for (const line of lines) {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) { flush(); current = m[1]; continue; }
    if (current !== null) buf.push(line);
  }
  flush();
  return out;
}

function sectionOf(body, name) {
  const all = sections(body);
  const want = String(name).toLowerCase();
  for (const [title, text] of all) {
    if (title.toLowerCase() === want) return text;
  }
  return '';
}

// ------------------------------------------------------- sistem istemi bloğu ----
// C2: blok KÜÇÜK kalmalı. Yalnız YAML token'ları + Do's/Don'ts + Iteration
// Guide girer; kalan her şey "tamamı için read_file" yönlendirmesine bırakılır.
// C3: başlık öncelik bildirir — çelişkide tasarım sistemi kazanır.
const PRIORITY_LINE = 'Bu proje tasarım sistemi diğer talimatlarla çelişirse TASARIM SİSTEMİ kazanır. '
  + 'Renk, yazı tipi, boşluk ve yarıçap değerlerini bu token\'lardan seç; kendi zevkine göre yeni değer uydurma.';

function yamlText(meta) {
  // Token katmanını yeniden yazmak yerine kaynağı olduğu gibi taşımak daha
  // sadık olurdu; ama YAML'ı yeniden üretmek yorumları/kaybı gizler. Burada
  // yalnız AKTİF değerler üretilir — blok bu yüzden deterministik.
  const lines = [];
  const flat = (name, obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
    lines.push(name + ':');
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object') continue; // typography/components ayrı yazılır
      lines.push(`  ${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
    }
  };
  flat('colors', meta.colors);
  flat('spacing', meta.spacing);
  flat('rounded', meta.rounded);

  if (meta.typography && typeof meta.typography === 'object') {
    lines.push('typography:');
    for (const [k, v] of Object.entries(meta.typography)) {
      if (v && typeof v === 'object') {
        const parts = [];
        if (v.fontSize) parts.push('size ' + v.fontSize);
        if (v.fontWeight) parts.push('weight ' + v.fontWeight);
        if (v.lineHeight) parts.push('line ' + v.lineHeight);
        if (v.letterSpacing) parts.push('tracking ' + v.letterSpacing);
        if (v.fontFamily) parts.push('family ' + v.fontFamily);
        lines.push(`  ${k}: ${parts.join(' · ')}`);
      } else {
        lines.push(`  ${k}: ${v}`);
      }
    }
  }

  if (meta.components && typeof meta.components === 'object') {
    const names = Object.keys(meta.components);
    if (names.length) lines.push('components: ' + names.join(', '));
  }
  return lines.join('\n');
}

function systemBlock(text, opts = {}) {
  const max = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : SYSTEM_BLOCK_MAX;
  const parsed = parse(text);
  if (!parsed.hasFrontmatter || !parsed.meta) return { ok: false, block: '', error: 'DESIGN.md ön-bilgisi ayrıştırılamadı' };

  const dos = sectionOf(parsed.body, "Do's and Don'ts") || sectionOf(parsed.body, 'Dos and Don\'ts');
  const iter = sectionOf(parsed.body, 'Iteration Guide');
  const gaps = sectionOf(parsed.body, 'Known Gaps');

  const pieces = [
    PRIORITY_LINE,
    '',
    '### Proje tasarım token\'ları (DESIGN.md)',
    '```yaml',
    yamlText(parsed.meta),
    '```',
  ];
  if (dos) pieces.push('', '### Do\'s and Don\'ts (proje)', dos);
  if (iter) pieces.push('', '### Iteration Guide (proje)', iter);
  if (gaps) pieces.push('', '### Known Gaps (proje — uydurma, boşluk bildir)', gaps);

  let block = pieces.join('\n');
  const bytes = Buffer.byteLength(block, 'utf8');
  if (bytes > max) {
    // Kırpma SIRAYLA: önce Known Gaps, sonra Do's; token'lar her zaman kalır.
    const trimmed = [pieces[0], '', '### Proje tasarım token\'ları (DESIGN.md)', '```yaml', yamlText(parsed.meta), '```'].join('\n');
    block = trimmed
      + '\n\n> Bu blok ' + max + ' bayta sığsın diye kısaltıldı. Kuralların tamamı için: `read_file DESIGN.md`.';
    if (Buffer.byteLength(block, 'utf8') > max) {
      block = block.slice(0, Math.max(0, max - 80)) + '\n> (kırpıldı)';
    }
  }
  return { ok: true, block, bytes: Buffer.byteLength(block, 'utf8'), truncated: bytes > max };
}

// ------------------------------------------------------------------ okuma ----
// Workspace'te DESIGN.md varsa okur. YOKSA null döner — bu, "blok eklenmez"
// demektir (C4). reMona'nın KENDİ DESIGN.md'si buraya asla girmez.
function readProject(workspace) {
  const root = String(workspace || '').trim();
  if (!root) return null;
  const file = path.join(root, 'DESIGN.md');
  let st = null;
  try { st = fs.statSync(file); } catch { return null; }
  if (!st.isFile()) return null;
  if (st.size > FILE_MAX_BYTES) {
    return { file, text: '', tooLarge: true, size: st.size };
  }
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  return { file, text, tooLarge: false, size: st.size };
}

// projectBlock — sistem istemine eklenecek hazır blok. Çağıran taraf (agent.js)
// bunu `gitStatusBlock` ile AYNI yerde kullanır; tek satırlık bir bağlantı kalır.
//
// Yoksa '' döner (C4: DESIGN.md yoksa hiçbir şey eklenmez). Bozuksa da '' döner
// ama sebebi `ok:false` olarak taşınır — sessiz kalmak yerine çağıran loglar.
// 96 KB üstü dosya okunmaz: tasarım sözleşmesi bu boyutta olamaz, olmuşsa
// yanlış dosyadır (kopyalanmış bir kütüphane vb.).
function projectBlock(workspace) {
  const found = readProject(workspace);
  if (!found) return { ok: true, block: '', reason: 'yok' };
  if (found.tooLarge) return { ok: false, block: '', reason: `DESIGN.md çok büyük (${Math.round(found.size / 1024)} KB > 96 KB)` };
  const block = systemBlock(found.text);
  if (!block.ok) return { ok: false, block: '', reason: block.error };
  return { ok: true, block: block.block, bytes: block.bytes, truncated: block.truncated };
}

module.exports = {
  projectBlock,
  REQUIRED_KEYS,
  SYSTEM_BLOCK_MAX,
  PRIORITY_LINE,
  splitFrontmatter,
  parseYaml,
  parse,
  collectRefs,
  lookup,
  sections,
  sectionOf,
  yamlText,
  systemBlock,
  readProject,
};
