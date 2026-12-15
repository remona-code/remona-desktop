// reMona — D13 proje hafızası: kaynak, dal ve ömür (SAF KATMAN, bağımlılıksız).
//
// NEDEN: `.remona/memory.md` bugüne kadar yalnız serbest metindi. Modelin
// yazdığı bir not HANGİ kaynaktan geldi, HANGİ dal için geçerli ve NE ZAMAN
// eskiyecek bilgisi yoktu; kullanıcı öneriyi onaylamadan not kalıcı oluyor,
// silinen not ise özet (compaction) kopyasından geri dönebiliyordu.
//
// SÖZLEŞME:
//   · Girdi modeli:
//       { id, text,
//         source: { kind: 'run' | 'file' | 'user', ref, runId?, sourceHash? },
//         branch, createdAt, expiresAt,
//         status: 'proposed' | 'approved' | 'rejected' | 'expired',
//         approvedBy? }
//   · `propose` YALNIZ öneri üretir: status 'proposed'. Onaylanmadan
//     `activeEntries` içine GİRMEZ; bağlama enjekte edilmez, aranmaz.
//   · `approve` yalnız 'proposed' ve süresi GEÇMEMİŞ kaydı onaylar. Süresi
//     geçmiş öneri onaylanamaz; durum 'expired' olur.
//   · `reject` öneriyi reddeder. `expire(now)` saati verilen anla süresi
//     dolmuş 'proposed'/'approved' kayıtları 'expired' yapar.
//   · AKTİF = status 'approved' VE expiresAt > now. Aktif olmayan kayıt
//     enjeksiyona, aramaya ve UI'ın "onaylı" listesine girmez.
//   · Eksik/geçersiz kaynak ya da son kullanma tarihi öneriyi GEÇERSİZ kılar
//     (ok:false, kayıt yazılmaz). Çift kimlik reddedilir.
//   · Kalıcılık: aynı `.remona/memory.md` dosyası. Kayıtlar tek satırlık
//     HTML yorumudur (`<!-- remona:memory:v1 <base64-json> -->`), böylece
//     mevcut serbest notlar ve `memory` aracı AYNEN çalışmaya devam eder.
//     Serbest metin ajan istemine girer; KAYIT SATIRLARI girmez (öneri
//     metni base64 olduğu için ham dosyada da görünmez).
//   · Silme TÜREVLERİ kapsar: kayıt store'dan düşer, geride yalnız SATIR
//     HASH'LERİNDEN oluşan mezar taşı (tombstone) kalır. `scrubText` bu
//     hash'lerle özet/geçmiş kopyalarındaki satırları temizler — silinen
//     metin düz metin olarak diskte KALMAZ.
//
// Bağımlılık yok: `fs` ve saat DIŞARIDAN verilir (`createProjectMemory`).
// Test: tools/projectmemory-check.mjs.

'use strict';

const STATUS = Object.freeze({
  PROPOSED: 'proposed',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
});

const SOURCE_KINDS = Object.freeze(['run', 'file', 'user']);
const DEFAULT_BRANCH = 'main';
const DAY_MS = 24 * 60 * 60 * 1000;
const RECORD_TAG = 'remona:memory:v1';
const TOMBSTONE_TAG = 'remona:memory-tombstone:v1';
const RECORD_RE = /^\s*<!--\s*remona:memory:v1\s+([A-Za-z0-9+/=]+)\s*-->\s*$/;
const TOMBSTONE_RE = /^\s*<!--\s*remona:memory-tombstone:v1\s+([A-Za-z0-9+/=]+)\s*-->\s*$/;
const MIN_HASH_LINE = 8;

// ── küçük yardımcılar ──────────────────────────────────────────────────────

// fnv1a32 — bağımlılıksız, deterministik satır parmak izi. Tombstone'a düz
// metin değil YALNIZ bu hash yazılır; silinen içerik diskte geri okunamaz.
function fnv1a32(value) {
  const text = String(value == null ? '' : value);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ('00000000' + h.toString(16)).slice(-8);
}

// foldTr — Türkçe küçük harf + ASCII katlama. Arama ve satır hash'i AYNI
// normalizasyonu kullanır: "İ/ı" farkı yüzünden silinen satır kaçmaz.
function foldTr(value) {
  return String(value == null ? '' : value)
    .toLocaleLowerCase('tr')
    .replace(/[çÇ]/g, 'c').replace(/[ğĞ]/g, 'g').replace(/[ıİ]/g, 'i')
    .replace(/[öÖ]/g, 'o').replace(/[şŞ]/g, 's').replace(/[üÜ]/g, 'u');
}

function normLine(value) {
  return foldTr(value).replace(/\s+/g, ' ').trim();
}

function toMs(value) {
  if (value == null || value === '') return NaN;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const n = Date.parse(String(value));
  return Number.isFinite(n) ? n : NaN;
}

function dateText(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return '—';
  try { return new Date(n).toISOString().slice(0, 10); } catch { return '—'; }
}

function trimText(value) {
  return String(value == null ? '' : value).trim();
}

function cloneEntry(entry) {
  return {
    ...entry,
    source: entry && entry.source && typeof entry.source === 'object' ? { ...entry.source } : entry && entry.source,
  };
}

// ── kaynak doğrulama ───────────────────────────────────────────────────────

// normalizeSource — kaynak ZORUNLUDUR: tür `run|file|user`, `ref` boş olamaz.
// `runId`/`sourceHash` isteğe bağlıdır ama verildiyse metin olmalıdır.
function normalizeSource(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = String(raw.kind == null ? '' : raw.kind).trim().toLowerCase();
  if (!SOURCE_KINDS.includes(kind)) return null;
  const ref = trimText(raw.ref);
  if (!ref) return null;
  const out = { kind, ref };
  const runId = trimText(raw.runId);
  if (runId) out.runId = runId;
  const sourceHash = trimText(raw.sourceHash);
  if (sourceHash) out.sourceHash = sourceHash;
  return out;
}

function sourceLabel(source) {
  const src = normalizeSource(source);
  if (!src) return '—';
  if (src.kind === 'run') return `koşu:${src.runId || src.ref}`;
  if (src.kind === 'file') return `dosya:${src.ref}`;
  return `kullanıcı:${src.ref}`;
}

// ── kayıt modeli / doğrulama ───────────────────────────────────────────────

// validateEntry — ham kaydı modele çevirir. Hata kodları KARARLIDIR (test ve
// UI bunları okur): text-empty, source-invalid, expires-at-missing,
// expires-at-invalid, expiry-before-created, id-empty, id-duplicate.
function validateEntry(raw, opts = {}) {
  const errors = [];
  const src = raw && typeof raw === 'object' ? raw : {};
  const id = trimText(src.id);
  if (!id) errors.push({ code: 'id-empty', message: 'kimlik zorunlu' });
  if (!trimText(src.text)) errors.push({ code: 'text-empty', message: 'not metni zorunlu' });

  const source = normalizeSource(src.source);
  if (!source) errors.push({ code: 'source-invalid', message: 'kaynak zorunlu (kind: run|file|user, ref)' });

  if (src.expiresAt == null || src.expiresAt === '') {
    errors.push({ code: 'expires-at-missing', message: 'son kullanma tarihi zorunlu' });
  }
  const createdAt = toMs(src.createdAt);
  if (!Number.isFinite(createdAt)) errors.push({ code: 'created-at-invalid', message: 'oluşturma zamanı geçersiz' });
  const expiresAt = toMs(src.expiresAt);
  if (src.expiresAt != null && src.expiresAt !== '' && !Number.isFinite(expiresAt)) {
    errors.push({ code: 'expires-at-invalid', message: 'son kullanma tarihi geçersiz' });
  }
  if (Number.isFinite(createdAt) && Number.isFinite(expiresAt) && expiresAt <= createdAt) {
    errors.push({ code: 'expiry-before-created', message: 'son kullanma oluşturmadan sonra olmalı' });
  }

  const status = String(src.status == null ? STATUS.PROPOSED : src.status).toLowerCase();
  if (!Object.values(STATUS).includes(status)) {
    errors.push({ code: 'status-invalid', message: 'durum geçersiz' });
  }

  const existingIds = Array.isArray(opts.existingIds) ? opts.existingIds.map(String) : null;
  if (existingIds && id && existingIds.includes(id)) {
    errors.push({ code: 'id-duplicate', message: 'kimlik zaten kayıtlı' });
  }

  if (errors.length) return { ok: false, errors, entry: null };
  const branch = trimText(src.branch) || trimText(opts.branch) || DEFAULT_BRANCH;
  const entry = {
    id,
    text: trimText(src.text),
    source,
    branch,
    createdAt,
    expiresAt,
    status,
  };
  const approvedBy = trimText(src.approvedBy);
  if (approvedBy) entry.approvedBy = approvedBy;
  return { ok: true, errors: [], entry };
}

function makeId(text, source, nowMs) {
  const src = normalizeSource(source);
  const seed = trimText(text) + '|' + (src ? src.kind + ':' + src.ref : '') + '|' + String(nowMs);
  return 'mem-' + fnv1a32(seed);
}

// ── durum / ömür ───────────────────────────────────────────────────────────

// isExpired — son kullanma ANI dahil: now >= expiresAt ise süresi dolmuştur.
function isExpired(entry, now) {
  const n = now == null ? Date.now() : Number(now);
  const at = toMs(entry && entry.expiresAt);
  return !Number.isFinite(at) || at <= Number(n);
}

// stateOf — UI/arama durumu. 'expired' ZAMANDAN TÜRETİLİR: dosyada status
// 'approved' kalmış olsa bile saat geçtiyse aktif değildir.
function stateOf(entry, now) {
  if (!entry || typeof entry !== 'object') return STATUS.REJECTED;
  if (entry.status === STATUS.REJECTED) return STATUS.REJECTED;
  if (isExpired(entry, now)) return STATUS.EXPIRED;
  return entry.status === STATUS.APPROVED ? STATUS.APPROVED : STATUS.PROPOSED;
}

// isActive — yalnız onaylı VE süresi dolmamış kayıt bağlama/aramaya girer.
function isActive(entry, now) {
  return !!entry && entry.status === STATUS.APPROVED && !isExpired(entry, now);
}

function activeEntries(entries, now) {
  return (Array.isArray(entries) ? entries : []).filter((e) => isActive(e, now));
}

// expireEntries — SAF: saati verilen anla süresi dolmuş öneri/onayları
// 'expired' yapar; dosyaya yazmaz (çağıran store.expire kalıcılaştırır).
function expireEntries(entries, now) {
  const n = now == null ? Date.now() : Number(now);
  const expired = [];
  const out = (Array.isArray(entries) ? entries : []).map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    const st = entry.status;
    if ((st === STATUS.PROPOSED || st === STATUS.APPROVED) && isExpired(entry, n)) {
      expired.push(entry.id);
      return { ...entry, status: STATUS.EXPIRED };
    }
    return entry;
  });
  return { entries: out, expired };
}

// ── dosya biçimi ───────────────────────────────────────────────────────────

function encodeJson(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
}

function decodeJson(value) {
  return JSON.parse(Buffer.from(String(value || ''), 'base64').toString('utf8'));
}

function recordLine(entry) {
  return `<!-- ${RECORD_TAG} ${encodeJson(entry)} -->`;
}

function tombstoneLine(tomb) {
  return `<!-- ${TOMBSTONE_TAG} ${encodeJson(tomb)} -->`;
}

// parseMemoryFile — dosyayı üç parçaya ayırır: yapısal kayıtlar, mezar
// taşları ve GERÇEK serbest metin. Bozuk kayıt satırı serbest metne DÜŞMEZ
// (öneri metni base64 olduğundan zaten görünmez) ve `invalid` olarak raporlanır.
function parseMemoryFile(text) {
  const entries = [];
  const tombstones = [];
  const legacy = [];
  const invalid = [];
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  for (const line of lines) {
    let m = RECORD_RE.exec(line);
    if (m) {
      try {
        const raw = decodeJson(m[1]);
        const v = validateEntry(raw, { allowExpired: true });
        if (v.ok) entries.push(v.entry);
        else invalid.push({ kind: 'entry', errors: v.errors });
      } catch (e) {
        invalid.push({ kind: 'entry', errors: [{ code: 'decode', message: String((e && e.message) || e) }] });
      }
      continue;
    }
    m = TOMBSTONE_RE.exec(line);
    if (m) {
      try {
        const raw = decodeJson(m[1]);
        const id = trimText(raw && raw.id);
        const hashes = Array.isArray(raw && raw.hashes) ? raw.hashes.map((h) => trimText(h)).filter(Boolean) : [];
        const tokens = Array.isArray(raw && raw.tokens) ? raw.tokens.map((h) => trimText(h)).filter(Boolean) : [];
        if (id && (hashes.length || tokens.length)) tombstones.push({ id, hashes, tokens, deletedAt: toMs(raw.deletedAt) || 0 });
        else invalid.push({ kind: 'tombstone', errors: [{ code: 'tombstone-invalid' }] });
      } catch (e) {
        invalid.push({ kind: 'tombstone', errors: [{ code: 'decode', message: String((e && e.message) || e) }] });
      }
      continue;
    }
    legacy.push(line);
  }
  return {
    entries,
    tombstones,
    legacy: legacy.join('\n').replace(/\s+$/, ''),
    invalid,
  };
}

// serializeMemoryFile — yapısal satırları serbest metinden AYIRIP sona ekler.
// Serbest metinde kalmış eski kayıt/mezar satırları tekrar yazılmaz (çift
// kayıt olmaz). Çıktı deterministiktir: aynı girdi → aynı dosya.
function serializeMemoryFile(legacyText, entries, tombstones) {
  const legacy = String(legacyText == null ? '' : legacyText)
    .split(/\r?\n/)
    .filter((line) => !RECORD_RE.test(line) && !TOMBSTONE_RE.test(line))
    .join('\n')
    .replace(/\s+$/, '');
  const parts = [];
  if (legacy.trim()) parts.push(legacy.trim());
  for (const entry of Array.isArray(entries) ? entries : []) parts.push(recordLine(entry));
  for (const tomb of Array.isArray(tombstones) ? tombstones : []) parts.push(tombstoneLine(tomb));
  return parts.length ? parts.join('\n') + '\n' : '';
}

// readMemoryFile — fs okuma hatasını boş durum sayar (koşu durmaz).
function readMemoryFile(fsImpl, file) {
  if (!fsImpl || !file) return parseMemoryFile('');
  try {
    const st = fsImpl.statSync ? fsImpl.statSync(file) : null;
    if (st && typeof st.isFile === 'function' && !st.isFile()) return parseMemoryFile('');
    return parseMemoryFile(fsImpl.readFileSync(file, 'utf8'));
  } catch {
    return parseMemoryFile('');
  }
}

// ── metin biçimi ───────────────────────────────────────────────────────────

function entryMetaText(entry) {
  const e = entry || {};
  return `dal: ${trimText(e.branch) || DEFAULT_BRANCH} · kaynak: ${sourceLabel(e.source)} · son kullanma: ${dateText(e.expiresAt)}`;
}

function renderEntryLine(entry) {
  return `- ${trimText(entry && entry.text)} (${entryMetaText(entry)})`;
}

// renderPromptText — modele giden gövde: YALNIZ aktif kayıtlar + serbest
// metin. Öneri/reddedilmiş/süresi dolmuş kaydın metni buradan sızamaz.
function renderPromptText(parsedOrEntries, opts = {}) {
  const parsed = Array.isArray(parsedOrEntries)
    ? { entries: parsedOrEntries, legacy: String(opts.legacy || '') }
    : (parsedOrEntries && typeof parsedOrEntries === 'object' ? parsedOrEntries : {});
  const now = opts.now == null ? Date.now() : Number(opts.now);
  const active = activeEntries(parsed.entries, now);
  const lines = active.map(renderEntryLine);
  const legacy = String(parsed.legacy == null ? '' : parsed.legacy).trim();
  const body = [lines.join('\n'), legacy].filter((s) => s.trim()).join('\n');
  return body;
}

// ── türev kancaları ────────────────────────────────────────────────────────
//
// Silme TÜREVLERİ de kapsar. Arama katmanı (`recall-search.js`) kendi
// önbelleğini bu kancaya bağlar; `delete` başarılı yazmadan sonra kancayı
// çağırır. Böylece "store silindi ama arama önbelleği eski kaydı döndürdü"
// durumu oluşamaz. Döngü YOK: project-memory recall-search'ü tanımaz.
const derivativeHooks = new Set();

function registerDerivativeHook(fn) {
  if (typeof fn !== 'function') return false;
  derivativeHooks.add(fn);
  return true;
}

function notifyDerivatives(info) {
  for (const fn of derivativeHooks) {
    try { fn(info); } catch { /* türev kancası kararı bozmaz */ }
  }
}

// ── mezar taşı / türev temizliği ───────────────────────────────────────────

// hashesForText — silinen metnin YALNIZ normalizasyon sonrası satır
// hash'leri. Metin geri okunamaz; satır eşleşmesi özet kopyasını yakalar.
function hashesForText(text) {
  const out = new Set();
  const body = String(text == null ? '' : text);
  const full = normLine(body);
  if (full.length >= MIN_HASH_LINE) out.add(fnv1a32(full));
  for (const line of body.split(/\r?\n/)) {
    const n = normLine(line);
    if (n.length >= MIN_HASH_LINE) out.add(fnv1a32(n));
  }
  return [...out].sort();
}

// tokenHashes — satır içine gömülü kopyayı yakalamak için AYIRT EDİCİ
// belirteçlerin hash'leri (>= 12 karakter). Daha kısa sözcükler BİLEREK
// dışarıda: `read_file` gibi araç adları ortak geçer ve yanlış yere metin
// silinmesine yol açardı. Tam satır eşleşmesi zaten `hashes` içindedir.
function tokenHashes(text) {
  const out = new Set();
  for (const raw of foldTr(text).split(/[^a-z0-9_]+/)) {
    if (raw.length < 12) continue;
    out.add(fnv1a32(raw));
  }
  return [...out].sort();
}

function tombstoneFor(entry, now) {
  return {
    id: trimText(entry && entry.id),
    hashes: hashesForText(entry && entry.text),
    tokens: tokenHashes(entry && entry.text),
    deletedAt: now == null ? Date.now() : Number(now),
  };
}

function tombstoneSet(tombstones) {
  const set = new Set();
  for (const t of Array.isArray(tombstones) ? tombstones : []) {
    if (!t) continue;
    if (Array.isArray(t.hashes)) for (const h of t.hashes) if (h) set.add(String(h));
    if (Array.isArray(t.tokens)) for (const h of t.tokens) if (h) set.add(String(h));
  }
  return set;
}

function lineHit(line, set) {
  const n = normLine(line);
  if (n.length >= MIN_HASH_LINE && set.has(fnv1a32(n))) return true;
  for (const raw of foldTr(line).split(/[^a-z0-9_]+/)) {
    if (raw.length < 12) continue;
    if (set.has(fnv1a32(raw))) return true;
  }
  return false;
}

// scrubText — silinmiş hafıza satırlarını metinden çıkarır. Satır bazındadır:
// özet modelinin AYNEN kopyaladığı satır (ya da satıra gömülü uzun belirteç)
// yakalanır; birebir olmayan bir yeniden ifade (paraphrase) yakalanamaz — bu
// sınır dokümanda yazılıdır.
function scrubText(text, tombstones) {
  const src = String(text == null ? '' : text);
  const set = tombstoneSet(tombstones);
  if (!set.size || !src) return src;
  const full = normLine(src);
  if (full.length >= MIN_HASH_LINE && set.has(fnv1a32(full))) return '[silindi]';
  return src.split(/\r?\n/).map((line) => (lineHit(line, set) ? '[silindi]' : line)).join('\n');
}

function scrubAny(value, set) {
  if (typeof value === 'string') {
    const n = normLine(value);
    if (n.length >= MIN_HASH_LINE && set.has(fnv1a32(n))) return '[silindi]';
    return value.split(/\r?\n/).map((line) => (lineHit(line, set) ? '[silindi]' : line)).join('\n');
  }
  if (Array.isArray(value)) return value.map((v) => scrubAny(v, set));
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) out[k] = scrubAny(value[k], set);
    return out;
  }
  return value;
}

// scrubMessages — geçmiş/tool-result kopyalarındaki silinmiş satırları
// temizler. Girdi DEĞİŞMEZ; temiz gerekiyorsa kopya döner.
function scrubMessages(messages, tombstones) {
  const list = Array.isArray(messages) ? messages : [];
  const set = tombstoneSet(tombstones);
  if (!set.size) return list;
  return list.map((m) => {
    if (!m || typeof m !== 'object') return m;
    const copy = { ...m };
    if (typeof copy.content === 'string') copy.content = scrubAny(copy.content, set);
    else if (Array.isArray(copy.content)) {
      copy.content = copy.content.map((part) => (part && typeof part === 'object' && typeof part.text === 'string'
        ? { ...part, text: scrubAny(part.text, set) }
        : part));
    }
    if (typeof copy.reasoning_content === 'string') copy.reasoning_content = scrubAny(copy.reasoning_content, set);
    if (Array.isArray(copy.tool_calls)) {
      copy.tool_calls = copy.tool_calls.map((tc) => {
        const fn = tc && tc.function;
        if (!fn || typeof fn.arguments !== 'string') return tc;
        let next = fn.arguments;
        try {
          const j = JSON.parse(fn.arguments);
          const scrubbed = JSON.stringify(scrubAny(j, set));
          next = scrubbed === JSON.stringify(j) ? fn.arguments : scrubbed;
        } catch {
          next = scrubAny(fn.arguments, set);
        }
        return next === fn.arguments ? tc : { ...tc, function: { ...fn, arguments: next } };
      });
    }
    return copy;
  });
}

// ── arama ──────────────────────────────────────────────────────────────────

function searchTerms(query) {
  const out = [];
  const seen = new Set();
  for (const raw of foldTr(query).replace(/[^a-z0-9_]+/g, ' ').split(' ')) {
    if (raw.length < 3 || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
    if (out.length >= 16) break;
  }
  return out;
}

// searchEntries — YALNIZ aktif kayıtlar aranır. Sonuç her kaydın kaynak,
// dal ve son kullanma bilgisini taşır; sıralama deterministiktir.
function searchEntries(entries, query, opts = {}) {
  const now = opts.now == null ? Date.now() : Number(opts.now);
  const limit = Number(opts.limit) > 0 ? Math.min(Math.round(Number(opts.limit)), 20) : 5;
  const terms = searchTerms(query);
  const rows = [];
  for (const entry of activeEntries(entries, now)) {
    const text = foldTr(entry.text);
    const meta = foldTr(`${entry.branch || ''} ${sourceLabel(entry.source)} ${entry.id}`);
    let score = 0;
    let hits = 0;
    for (const t of terms) {
      let w = 0;
      if (text.includes(t)) w += 3;
      if (meta.includes(t)) w += 1;
      if (w) { hits++; score += w; }
    }
    if (terms.length && !hits) continue;
    if (!terms.length) score = 1;
    rows.push({ entry: cloneEntry(entry), score, state: STATUS.APPROVED });
  }
  rows.sort((a, b) => (b.score - a.score) || (a.entry.expiresAt - b.entry.expiresAt) || String(a.entry.id).localeCompare(String(b.entry.id)));
  return rows.slice(0, limit);
}

// ── store (fs + saat DIŞARIDAN) ────────────────────────────────────────────

// createProjectMemory — dosya üzerinde öneri/onay/red/expire/silme işlemleri.
// `fs` verilmezse Node'un fs'i, `clock` verilmezse Date.now kullanılır; test
// ikisini de enjekte eder. Her işlem dosyayı YENİDEN okur: ajan `memory`
// aracı aynı dosyaya yazarken store bayat kalmaz.
function createProjectMemory(options = {}) {
  const fsImpl = options.fs || require('fs');
  const pathLib = require('path');
  const file = String(options.file || '');
  const branch = trimText(options.branch) || DEFAULT_BRANCH;
  const clock = typeof options.clock === 'function'
    ? options.clock
    : (options.clock && typeof options.clock.now === 'function' ? () => options.clock.now() : () => Date.now());
  const onDelete = typeof options.onDelete === 'function' ? options.onDelete : null;
  const nowMs = () => {
    const n = Number(clock());
    return Number.isFinite(n) ? n : Date.now();
  };

  function read() {
    return readMemoryFile(fsImpl, file);
  }

  function write(state) {
    if (!file) return false;
    const body = serializeMemoryFile(state.legacy, state.entries, state.tombstones);
    try {
      if (fsImpl.mkdirSync) fsImpl.mkdirSync(pathLib.dirname(file), { recursive: true });
      fsImpl.writeFileSync(file, body, 'utf8');
      // Her başarılı yazma türev (arama) önbelleğini düşürür: onay/expire de
      // arama sonucunu değiştirir; bayat önbellek eski durumu gösteremez.
      notifyDerivatives({ reason: 'write', file });
      return true;
    } catch {
      return false;
    }
  }

  function list(opts = {}) {
    const now = opts.now == null ? nowMs() : Number(opts.now);
    const state = read();
    const rows = state.entries.map((entry) => ({ ...cloneEntry(entry), state: stateOf(entry, now), active: isActive(entry, now) }));
    return opts.activeOnly ? rows.filter((r) => r.active) : rows;
  }

  function get(id) {
    const wanted = trimText(id);
    const entry = read().entries.find((e) => e.id === wanted);
    return entry ? { ...cloneEntry(entry), state: stateOf(entry, nowMs()), active: isActive(entry, nowMs()) } : null;
  }

  function propose(input) {
    const now = nowMs();
    const raw = input && typeof input === 'object' ? input : {};
    const src = normalizeSource(raw.source);
    let expiresAt = raw.expiresAt;
    if (expiresAt == null && raw.ttlDays != null) expiresAt = now + Number(raw.ttlDays) * DAY_MS;
    if (expiresAt == null && raw.ttlMs != null) expiresAt = now + Number(raw.ttlMs);
    const candidate = {
      id: trimText(raw.id) || makeId(raw.text, src, now),
      text: raw.text,
      source: raw.source,
      branch: raw.branch || branch,
      createdAt: raw.createdAt == null ? now : raw.createdAt,
      expiresAt,
      status: STATUS.PROPOSED,
    };
    const state = read();
    const v = validateEntry(candidate, { existingIds: state.entries.map((e) => e.id), branch });
    if (!v.ok) return { ok: false, error: v.errors[0].code, errors: v.errors, entry: null, persisted: false };
    state.entries.push(v.entry);
    const persisted = write(state);
    return { ok: true, error: null, errors: [], entry: cloneEntry(v.entry), persisted };
  }

  function approve(id, by) {
    const state = read();
    const wanted = trimText(id);
    const i = state.entries.findIndex((e) => e.id === wanted);
    if (i < 0) return { ok: false, error: 'not-found', entry: null };
    const entry = state.entries[i];
    if (entry.status !== STATUS.PROPOSED) return { ok: false, error: 'not-proposed', entry: cloneEntry(entry) };
    const now = nowMs();
    if (isExpired(entry, now)) {
      state.entries[i] = { ...entry, status: STATUS.EXPIRED };
      write(state);
      return { ok: false, error: 'expired', entry: cloneEntry(state.entries[i]) };
    }
    const approvedBy = trimText(by && typeof by === 'object' ? by.by : by) || 'user';
    state.entries[i] = { ...entry, status: STATUS.APPROVED, approvedBy };
    write(state);
    return { ok: true, error: null, entry: cloneEntry(state.entries[i]) };
  }

  function reject(id, by) {
    const state = read();
    const wanted = trimText(id);
    const i = state.entries.findIndex((e) => e.id === wanted);
    if (i < 0) return { ok: false, error: 'not-found', entry: null };
    const entry = state.entries[i];
    if (entry.status !== STATUS.PROPOSED) return { ok: false, error: 'not-proposed', entry: cloneEntry(entry) };
    const rejectedBy = trimText(by && typeof by === 'object' ? by.by : by);
    state.entries[i] = { ...entry, status: STATUS.REJECTED, ...(rejectedBy ? { approvedBy: rejectedBy } : {}) };
    write(state);
    return { ok: true, error: null, entry: cloneEntry(state.entries[i]) };
  }

  function expire(at) {
    const state = read();
    const now = at == null ? nowMs() : (typeof at === 'number' ? at : toMs(at));
    const res = expireEntries(state.entries, now);
    if (res.expired.length) {
      state.entries = res.entries;
      write(state);
    }
    return { ok: true, expired: res.expired, changed: res.expired.length, entryCount: state.entries.length };
  }

  // delete — kaydı store'dan düşürür; geride yalnız satır hash'leri kalır.
  // `onDelete` kancası çağıranın arama/önbelleğini düşürmesi içindir.
  function remove(id) {
    const state = read();
    const wanted = trimText(id);
    const i = state.entries.findIndex((e) => e.id === wanted);
    if (i < 0) return { ok: false, error: 'not-found', entry: null, tombstone: null, persisted: false };
    const entry = state.entries[i];
    const tombstone = tombstoneFor(entry, nowMs());
    state.entries.splice(i, 1);
    state.tombstones.push(tombstone);
    const persisted = write(state);
    if (onDelete) {
      try { onDelete({ entry: cloneEntry(entry), tombstone, persisted }); } catch { /* kanca kararı bozmaz */ }
    }
    return { ok: true, error: null, entry: cloneEntry(entry), tombstone, persisted };
  }

  function active(at) {
    const now = at == null ? nowMs() : Number(at);
    return activeEntries(read().entries, now).map(cloneEntry);
  }

  function render(at) {
    const now = at == null ? nowMs() : Number(at);
    const state = read();
    return renderPromptText(state, { now });
  }

  function search(query, opts = {}) {
    const now = opts.now == null ? nowMs() : Number(opts.now);
    const rows = searchEntries(read().entries, query, { ...opts, now });
    return rows;
  }

  return {
    file,
    branch,
    load: read,
    list,
    get,
    propose,
    approve,
    reject,
    expire,
    delete: remove,
    active,
    render,
    search,
    now: nowMs,
  };
}

module.exports = {
  STATUS,
  SOURCE_KINDS,
  DEFAULT_BRANCH,
  DAY_MS,
  RECORD_TAG,
  TOMBSTONE_TAG,
  fnv1a32,
  foldTr,
  isExpired,
  stateOf,
  isActive,
  activeEntries,
  expireEntries,
  normalizeSource,
  sourceLabel,
  validateEntry,
  makeId,
  parseMemoryFile,
  serializeMemoryFile,
  readMemoryFile,
  entryMetaText,
  renderEntryLine,
  renderPromptText,
  hashesForText,
  tokenHashes,
  tombstoneFor,
  scrubText,
  scrubMessages,
  searchTerms,
  searchEntries,
  createProjectMemory,
  dateText,
  registerDerivativeHook,
  notifyDerivatives,
};
