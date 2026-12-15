// reMona — D12 bağlam seçimi (SAF KATMAN, bağımlılıksız).
//
// NEDEN: ajan koşusuna giren her dosya/parça görünür olmalı. Kullanıcı
// "bu dosya neden bağlamda?" sorusunu cevaplayabilmeli, tek tek ÇIKARABİLMELİ
// ve SABİTLEYEBİLMELİ. Çıkarılan içerik sonraki turlarda geri gelmemelidir —
// özellikle özet (compaction) turu çıkarılan içeriği yeniden doğurmamalıdır.
//
// SÖZLEŞME:
//   · Öğe modeli: { id, path, kind, reason, source, tokens, pinned, excluded }.
//     kind: file | symbol | snippet | attachment | agents_md | memory.
//   · `applySelection` SAİR: öğeleri kopyalar, seçim bayraklarını yazar;
//     bilinmeyen yol/çift kayıt AYRICA raporlanır (sessiz yutma yok).
//   · `reasonText` her öğe için düz Türkçe gerekçe üretir (UI metni).
//   · `stripExcluded` / `sanitizeMessages` çıkarılan içeriği metinden ve
//     geçmiş/tool-result kopyalarından temizler (ajan.js önce/sonra çalıştırır).
//   · Kalıcılık YENİ BİR DEPO AÇMAZ: mevcut sohbet/ayar deposuna enjekte
//     edilen `{ get(key), set(key, value) }` bağdaştırıcısı kullanılır.
//
// Yan etki yok: dosya okumaz, ağ yok, saat yok.

'use strict';

const KIND = Object.freeze({
  FILE: 'file',
  SYMBOL: 'symbol',
  SNIPPET: 'snippet',
  ATTACHMENT: 'attachment',
  AGENTS_MD: 'agents_md',
  MEMORY: 'memory',
});

const KINDS = Object.freeze([KIND.FILE, KIND.SYMBOL, KIND.SNIPPET, KIND.ATTACHMENT, KIND.AGENTS_MD, KIND.MEMORY]);

// Gerekçe kodları → düz Türkçe. UI bu metinleri aynen gösterir; çeviri
// katmanı (i18n) anahtar olarak bu cümleleri kullanır.
const REASON_TEXT = Object.freeze({
  user_selected: 'Kullanıcı bu dosyayı bağlama ekledi',
  user_attachment: 'Kullanıcı bu ek dosyayı iliştirdi',
  selected_text: 'Kullanıcının seçtiği metin',
  symbol_definition: 'Görevde geçen simgenin tanımı',
  related_file: 'Görevle ilişkili bulundu',
  task_text: 'Görev metninden alındı',
  project_instructions: 'Proje talimatları (AGENTS.md)',
  project_memory: 'Proje hafızası (.remona/memory.md)',
  pinned: 'Kullanıcı bu öğeyi sabitledi',
  unknown: 'Bağlama eklendi (gerekçe kaydı yok)',
});

// ── yol / anahtar yardımcıları ─────────────────────────────────────────────

function normalizePath(value) {
  let s = String(value == null ? '' : value).trim();
  if (!s) return '';
  s = s.replace(/\\/g, '/');
  // Başta gelen "./" ve sondaki "/" tekrarı anlamsızdır.
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/\/+$/, '');
  return s;
}

// pathKey — karşılaştırma anahtarı. Windows yolları büyük/küçük harf duyarsız
// olduğu için küçültülür; gösterimde özgün yol korunur.
function pathKey(value) {
  return normalizePath(value).toLowerCase();
}

// stripRange — "app.js:2-3" → "app.js". Satır aralığı seçim anahtarını bölmez.
function stripRange(value) {
  return String(value == null ? '' : value).replace(/:\d+(?:-\d+)?$/, '');
}

function itemKey(item) {
  if (!item || typeof item !== 'object') return '';
  return String(item.id || item.path || item.name || '');
}

// itemMatchKeys — eşleştirmede kullanılan tüm adlar. `id` tür öneki taşır
// ("file:src/a.js"), kullanıcı seçimi ise yalnız yolu yazar; ikisi de denenir.
function itemMatchKeys(item) {
  if (!item || typeof item !== 'object') return [];
  return [item.path, item.name, item.id].map((x) => String(x == null ? '' : x)).filter(Boolean);
}

function basename(value) {
  const s = normalizePath(value);
  const i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}

// keyMatches — iki yol/anahtar aynı öğeyi mi gösteriyor?
// Satır aralığı yok sayılır; bir taraf yalnız dosya adıysa (ekler böyledir)
// taban ad eşleşmesi de kabul edilir.
function keyMatches(a, b) {
  const ka = pathKey(stripRange(a));
  const kb = pathKey(stripRange(b));
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  if (basename(ka) === basename(kb) && (!ka.includes('/') || !kb.includes('/'))) return true;
  return false;
}

function estimateTokens(text) {
  const n = String(text == null ? '' : text).length;
  return n ? Math.ceil(n / 4) : 0;
}

// ── seçim normalizasyonu ───────────────────────────────────────────────────

function uniqueStrings(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) continue;
    const k = pathKey(s);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

// normalizeSelection — `{excluded[], pinned[]}` alanlarını doğrular, tekrarları
// atar (ilk görülen yazım korunur). Bozuk/eksik girdi boş seçim sayılır.
function normalizeSelection(selection) {
  const src = selection && typeof selection === 'object' ? selection : {};
  return {
    excluded: uniqueStrings(src.excluded),
    pinned: uniqueStrings(src.pinned),
  };
}

// ── öğe modeli + doğrulama ────────────────────────────────────────────────

function inferKind(raw) {
  const kind = String(raw && raw.kind || '').toLowerCase();
  if (KINDS.includes(kind)) return kind;
  if (!raw) return '';
  if (raw.name && !raw.path) return KIND.ATTACHMENT;
  if (raw.path) return KIND.FILE;
  if (raw.symbol) return KIND.SYMBOL;
  return '';
}

// makeItem — ham kaydı öğe modeline çevirir. Anahtarı (id/path) olmayan
// kayıt REDDEDİLİR (null).
function makeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = inferKind(raw);
  if (!kind) return null;
  const pathValue = normalizePath(raw.path || raw.rel || '');
  const name = String(raw.name || '').trim();
  const id = String(raw.id || '').trim()
    || (pathValue ? `${kind}:${pathValue}` : (name ? `${kind}:${name}` : ''));
  if (!id && !pathValue && !name) return null;
  const text = raw.text == null ? '' : String(raw.text);
  const tokens = Number.isFinite(Number(raw.tokens)) && Number(raw.tokens) >= 0
    ? Math.floor(Number(raw.tokens))
    : estimateTokens(text);
  return {
    id: id || pathValue || name,
    ...(pathValue ? { path: pathValue } : {}),
    ...(name ? { name } : {}),
    kind,
    reason: String(raw.reason || 'unknown'),
    source: String(raw.source || ''),
    tokens,
    pinned: raw.pinned === true,
    excluded: raw.excluded === true,
    ...(text ? { text } : {}),
  };
}

// validateItems — öğe listesini doğrular: bilinmeyen tür, anahtarsız kayıt ve
// aynı anahtarı iki kez taşıyan kayıtlar hata olarak döner.
function validateItems(items) {
  const list = Array.isArray(items) ? items : [];
  const errors = [];
  const duplicates = [];
  const seen = new Set();
  const valid = [];
  list.forEach((raw, i) => {
    const item = makeItem(raw);
    if (!item) {
      errors.push({ index: i, reason: 'öğe kimliği ya da türü eksik' });
      return;
    }
    const k = pathKey(stripRange(itemKey(item)));
    if (seen.has(k)) duplicates.push(itemKey(item));
    else seen.add(k);
    valid.push(item);
  });
  return { ok: errors.length === 0 && duplicates.length === 0, items: valid, errors, duplicates };
}

// validateSelection — seçim anahtarlarını öğe listesine göre doğrular:
//   · unknownExcluded / unknownPinned: hiçbir öğeyle eşleşmeyen anahtarlar
//   · duplicates: aynı anahtarı iki kez taşıyan listeler
function validateSelection(items, selection) {
  const list = (Array.isArray(items) ? items : []).map(makeItem).filter(Boolean);
  const raw = selection && typeof selection === 'object' ? selection : {};
  const rawExcluded = Array.isArray(raw.excluded) ? raw.excluded.map(String) : [];
  const rawPinned = Array.isArray(raw.pinned) ? raw.pinned.map(String) : [];
  const sel = normalizeSelection(selection);
  const known = (key) => list.some((it) => itemMatchKeys(it).some((c) => keyMatches(c, key)));
  const unknownExcluded = sel.excluded.filter((k) => !known(k));
  const unknownPinned = sel.pinned.filter((k) => !known(k));
  const dupes = (arr) => {
    const seen = new Set();
    const out = [];
    for (const k of arr) {
      const n = pathKey(k);
      if (seen.has(n)) out.push(String(k));
      else seen.add(n);
    }
    return out;
  };
  const duplicates = [...new Set([...dupes(rawExcluded), ...dupes(rawPinned)])];
  return {
    ok: unknownExcluded.length === 0 && unknownPinned.length === 0 && duplicates.length === 0,
    unknownExcluded,
    unknownPinned,
    duplicates,
  };
}

// applySelection — SAF: öğe kopyalarına pinned/excluded bayraklarını yazar.
// Kural: ÇIKARMA sabitlemeyi EZER (aynı öğe hem çıkarılmış hem sabit olamaz).
// Dönen `unknown*` alanları kullanıcıya "bu yol artık listede yok" demek içindir.
function applySelection(items, selection) {
  const list = Array.isArray(items) ? items : [];
  const rawSelection = selection && typeof selection === 'object' ? selection : {};
  const sel = normalizeSelection(selection);
  const out = list.map((raw) => {
    const item = makeItem(raw);
    if (!item) return null;
    const names = itemMatchKeys(item);
    const excluded = sel.excluded.some((k) => names.some((c) => keyMatches(c, k)));
    const pinned = !excluded && sel.pinned.some((k) => names.some((c) => keyMatches(c, k)));
    return { ...item, excluded, pinned };
  }).filter(Boolean);
  // Rapor HAM seçimden üretilir: normalizeSelection tekrarları atar, ama
  // kullanıcıya "aynı anahtarı iki kez verdiniz" bilgisi yine gösterilmeli.
  const report = validateSelection(out, rawSelection);
  return {
    items: out,
    excluded: sel.excluded,
    pinned: sel.pinned,
    unknownExcluded: report.unknownExcluded,
    unknownPinned: report.unknownPinned,
    duplicates: report.duplicates,
  };
}

// reasonText — öğenin neden bağlamda olduğunu DÜZ Türkçe anlatır. Gerekçe kodu
// tanınmıyorsa kayıtlı cümle (boşluk içeriyorsa) aynen döner; hiçbiri yoksa
// dürüst bir varsayılan yazılır — boş gerekçe gösterilmez.
function reasonText(item) {
  const raw = item && item.reason != null ? String(item.reason) : '';
  if (REASON_TEXT[raw]) return REASON_TEXT[raw];
  if (raw && /\s/.test(raw) && !raw.includes('_')) return raw;
  return REASON_TEXT.unknown;
}

// ── kalıcılık (mevcut depoya enjekte edilen bağdaştırıcı) ─────────────────

const STORE_PREFIX = 'ctx-selection:';

function selectionKey(chatId) {
  return STORE_PREFIX + String(chatId == null ? '' : chatId);
}

// selectionFromStore — mevcut sohbet/ayar deposundan bu sohbetin seçimini
// okur. Depo yoksa/bozuksa boş seçim döner (koşu durmaz).
function selectionFromStore(store, chatId) {
  try {
    const raw = store && typeof store.get === 'function' ? store.get(selectionKey(chatId)) : null;
    return normalizeSelection(raw);
  } catch {
    return normalizeSelection(null);
  }
}

// saveSelection — seçimi aynı depoya yazar. Depo yoksa sessizce false döner;
// yazma hatası çağıranın kararıdır (ajan koşusu bu yüzden durmaz).
function saveSelection(store, chatId, selection) {
  if (!store || typeof store.set !== 'function') return false;
  try {
    store.set(selectionKey(chatId), normalizeSelection(selection));
    return true;
  } catch {
    return false;
  }
}

// ── çıkarılan içeriğin temizlenmesi ────────────────────────────────────────

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeMatcher(selection) {
  const sel = normalizeSelection(selection);
  if (!sel.excluded.length) return () => false;
  return (candidate) => sel.excluded.some((k) => keyMatches(candidate, k));
}

// stripLegacyContext — eski biçim "# Selected context files" bloğundaki
// `## yol` bölümlerini çıkarır. Yeni biçim işaretlidir; bu yol eski geçmişi
// (D12 öncesi turlar) de kapsar.
function stripLegacyContext(text, isExcluded) {
  const lines = String(text).split('\n');
  const out = [];
  let inBlock = false;
  let skip = false;
  for (const line of lines) {
    if (/^#\s+Selected context files\b/.test(line)) {
      inBlock = true;
      skip = false;
      out.push(line);
      continue;
    }
    if (!inBlock) { out.push(line); continue; }
    // Yeni üst düzey başlık bloğu bitirir (## alt başlıkları bitirmez).
    if (/^#\s+/.test(line) && !/^##\s/.test(line)) {
      inBlock = false;
      skip = false;
      out.push(line);
      continue;
    }
    const head = /^##\s+(.+?)\s*$/.exec(line);
    if (head) {
      skip = isExcluded(head[1]);
      if (!skip) out.push(line);
      continue;
    }
    if (!skip) out.push(line);
  }
  return out.join('\n');
}

// stripExcluded — çıkarılan yolların ve içeriklerin metinden temizlenmesi.
// Sıra önemlidir: önce yapısal bloklar (işaretli / eski / [Ek:]), sonra yol
// anmaları, en son bilinen içerik satırları. `opts.items` çıkarılan öğelerin
// (text taşıyan) içerik parmak izlerini verir; özetin bu satırları geri
// getirmesi bu adımda engellenir.
function stripExcluded(text, selection, opts = {}) {
  let out = String(text == null ? '' : text);
  const isExcluded = makeMatcher(selection);
  const sel = normalizeSelection(selection);
  if (!sel.excluded.length) return out;

  // 1) Yeni biçim: <!-- remona:ctx:begin path="..." --> ... end
  out = out.replace(
    /<!--\s*remona:ctx:begin\s+path="([^"]*)"\s*-->[\s\S]*?<!--\s*remona:ctx:end\s*-->/g,
    (m, p) => (isExcluded(p) ? '' : m),
  );

  // 2) Eski biçim: "# Selected context files" altındaki "## yol" bölümleri.
  out = stripLegacyContext(out, isExcluded);

  // 3) Renderer'ın metin eki biçimi: [Ek: ad] + kod çiti.
  out = out.replace(
    /\[Ek:\s*([^\]\n]+)\s*\]\s*\n```[^\n]*\n[\s\S]*?\n```/g,
    (m, name) => (isExcluded(name) ? '' : m),
  );

  // 4) Yol anmaları: çıkarılan yol gövdede düz metin olarak da kalmaz.
  const keys = sel.excluded.slice().sort((a, b) => String(b).length - String(a).length);
  for (const key of keys) {
    const path = normalizePath(stripRange(key));
    if (!path) continue;
    out = out.replace(new RegExp(escapeRegExp(path), 'gi'), '[çıkarıldı]');
    const base = basename(path);
    if (base && base !== path && base.length >= 3) {
      out = out.replace(new RegExp('(^|[^\\w./-])' + escapeRegExp(base) + '(?=$|[^\\w./-])', 'gi'), '$1[çıkarıldı]');
    }
  }

  // 5) Bilinen içerik: tam gövde ve ayırt edici satırlar.
  const items = Array.isArray(opts.items) ? opts.items : [];
  for (const item of items) {
    const body = String(item && item.text || '');
    if (!body.trim()) continue;
    if (body.length >= 8 && out.includes(body)) out = out.split(body).join('[çıkarıldı]');
    const lines = new Set(
      body.split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 8 && s.length <= 300),
    );
    for (const line of lines) {
      if (out.includes(line)) out = out.split(line).join('[çıkarıldı]');
    }
  }

  return out;
}

// toolArgPath — tool_call argümanlarından yol alanını çıkarır (JSON ya da
// nesne). Yol yoksa boş dize döner.
function toolArgPath(tc) {
  const fn = tc && (tc.function || tc);
  const raw = fn && (fn.arguments != null ? fn.arguments : fn.args);
  if (raw == null) return '';
  try {
    const j = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!j || typeof j !== 'object') return '';
    return normalizePath(j.path || j.file || j.file_path || j.rel || '');
  } catch {
    return '';
  }
}

// sanitizeMessages — model çağrısından ÖNCE geçmişin kopyasını temizler:
//   · çıkarılan dosyayı okuyan tool_call'ın argümanı boşaltılır,
//   · eşleşen tool_result içeriği sabit bir notla değiştirilir,
//   · tüm metin/akıl yürütme alanları `stripExcluded`'dan geçer.
// Girdi dizisi DEĞİŞTİRİLMEZ (ajan geçmişi ham kalır; her tur yeniden süzülür).
function sanitizeMessages(messages, selection, opts = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const sel = normalizeSelection(selection);
  if (!sel.excluded.length) return list;
  const isExcluded = makeMatcher(sel);
  const excludedCallIds = new Set();
  for (const m of list) {
    for (const tc of Array.isArray(m && m.tool_calls) ? m.tool_calls : []) {
      if (isExcluded(toolArgPath(tc))) excludedCallIds.add(String(tc && tc.id || ''));
    }
  }
  const clean = (value) => stripExcluded(value, sel, opts);
  return list.map((m) => {
    if (!m || typeof m !== 'object') return m;
    if (m.role === 'tool' && excludedCallIds.has(String(m.tool_call_id || ''))) {
      return { ...m, content: '[içerik bağlamdan çıkarıldı]' };
    }
    const copy = { ...m };
    if (typeof copy.content === 'string') copy.content = clean(copy.content);
    else if (Array.isArray(copy.content)) {
      copy.content = copy.content.map((part) => {
        if (part && typeof part === 'object' && typeof part.text === 'string') {
          return { ...part, text: clean(part.text) };
        }
        return part;
      });
    }
    if (typeof copy.reasoning_content === 'string') copy.reasoning_content = clean(copy.reasoning_content);
    if (Array.isArray(copy.tool_calls)) {
      copy.tool_calls = copy.tool_calls.map((tc) => {
        if (!isExcluded(toolArgPath(tc))) return tc;
        const fn = tc && (tc.function || tc) || {};
        const args = '{}';
        return tc && tc.function
          ? { ...tc, function: { ...fn, arguments: args } }
          : { ...tc, arguments: args };
      });
    }
    return copy;
  });
}

module.exports = {
  KIND,
  KINDS,
  REASON_TEXT,
  normalizePath,
  pathKey,
  stripRange,
  itemKey,
  keyMatches,
  estimateTokens,
  normalizeSelection,
  makeItem,
  validateItems,
  validateSelection,
  applySelection,
  reasonText,
  selectionKey,
  selectionFromStore,
  saveSelection,
  stripExcluded,
  sanitizeMessages,
};
