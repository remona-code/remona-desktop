// reMona — sohbetler arası ARAMA (ana süreç).
//
// SORUN (ölçülen): aynı projedeki diğer sohbetler modele hatırlatma bloğuyla
// dökülüyordu (bkz. renderer/recall.js): en çok 8 konuşma parçasının sorusu +
// cevabı + araç izi, HER TURDA görev metnine konuyordu. Bu, kullanıcının
// sorusundan BAĞIMSIZ bir token vergisidir — "şu dosyayı oku" diyen bir tur
// bile 8 sohbetin cevabını taşır, çoğu ilgisizdir. Projede 26 sohbet
// biriktiğinde bu blok tek başına on binlerce karakterdir ve model onu
// her turda yeniden öder.
//
// ÇÖZÜM: döküm yerine ARA. Hatırlatma katmanı artık yalnız bir İNDEKS
// (kaç sohbet, son birkaç başlık) verir; asıl cevap modelin istediği anda,
// istediği sorguyla `collab action:"search"` çağrısında gelir. Böylece:
//   · token maliyeti soruyla ORANTILI olur (ilgisiz tur hiç ödemez),
//   · model TÜM sohbeti değil, yalnız eşleşen 1-2 parçayı okur,
//   · arama boş dönerse bu dürüst bir sonuçtur ("bu projede bilinmiyor"),
//     sahte bir hatırlatma değil.
//
// KAPSAM: eşleşme YALNIZ proje kimliği (yoksa çalışma alanı yolu) üzerinden —
// renderer/recall.js ile AYNI kural, aynı dışlama (aktif sohbet, alt ajanlar).
// Alt ajan sohbetleri kapsam dışıdır: onların görev zarfları başka sohbetin
// görevine sızmasın.
//
// Saf Node (fs) — Electron'suz sınanır: tools/recall-search-check.mjs.
'use strict';

const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const projectMemory = require('./project-memory');

// D13 — PROJE HAFIZASI ARAMASI. Sohbet aramasıyla AYNI araçtan sunulur:
// "başka yerde yaşayan bilgiyi bul" işi iki katmana bölünmez. Fark: hafıza
// sonuçları kaynak (run/file/user), dal ve son kullanma tarihini TAŞIR;
// öneri/reddedilmiş/süresi dolmuş kayıt ARAMA SONUCUNA GİRMEZ.
const MEMORY_MAX_RESULTS = 5;
const MEMORY_OUTPUT_CHARS = 1600;
// Hafıza dosyası sohbet deposundan küçüktür ama yine de her araç çağrısında
// yeniden ayrıştırılmaz: damga mtime+boyut. Dosya değişince (onay/silme)
// önbellek kendiliğinden düşer.
let memoryCache = null;

function memoryFilePath(workspace) {
  const ws = String(workspace || '').trim();
  return ws ? path.join(ws, '.remona', 'memory.md') : '';
}

// memoryFile — aktif hafıza dosyası yolunu çözer. `opts.memoryFile` test/denetim
// için doğrudan dosya verir; normal yol çalışma alanıdır.
function memoryFile(opts = {}) {
  return String(opts.memoryFile || '') || memoryFilePath(opts.workspace);
}

// readMemory — dosyayı damga denetimiyle okur. Yoksa/bozuksa boş model.
function readMemory(opts = {}) {
  const file = memoryFile(opts);
  if (!file) return projectMemory.parseMemoryFile('');
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return projectMemory.parseMemoryFile('');
    if (memoryCache && memoryCache.file === file && memoryCache.mtimeMs === st.mtimeMs && memoryCache.size === st.size) {
      return memoryCache.data;
    }
    const data = projectMemory.parseMemoryFile(fs.readFileSync(file, 'utf8'));
    memoryCache = { file, mtimeMs: st.mtimeMs, size: st.size, data };
    return data;
  } catch {
    memoryCache = null;
    return projectMemory.parseMemoryFile('');
  }
}

// searchMemory — YALNIZ onaylı ve süresi dolmamış kayıtlar. Saat çağırandan
// gelebilir (`opts.now`); varsayılan gerçek saattir.
function searchMemory(query, opts = {}) {
  const now = opts.now == null ? Date.now() : Number(opts.now);
  const state = readMemory(opts);
  const limit = Number(opts.limit) > 0 ? Math.min(Math.round(Number(opts.limit)), MEMORY_MAX_RESULTS) : MEMORY_MAX_RESULTS;
  const rows = projectMemory.searchEntries(state.entries, query, { now, limit });
  return {
    ok: true,
    count: rows.length,
    results: rows.map((row) => ({
      id: row.entry.id,
      text: row.entry.text,
      source: row.entry.source,
      sourceText: projectMemory.sourceLabel(row.entry.source),
      branch: row.entry.branch,
      expiresAt: row.entry.expiresAt,
      expiresText: projectMemory.dateText(row.entry.expiresAt),
      state: 'approved',
    })),
  };
}

// memoryIndex — sorgusuz çağrı için ince özet: kaç AKTİF kayıt var.
function memoryIndex(opts = {}) {
  const now = opts.now == null ? Date.now() : Number(opts.now);
  const active = projectMemory.activeEntries(readMemory(opts).entries, now);
  return { count: active.length };
}

// formatMemory — modele verilen blok. Her satır kaynak + dal + son kullanma
// taşır; toplam MEMORY_OUTPUT_CHARS'ı aşmaz.
function formatMemory(results) {
  const list = Array.isArray(results) ? results : [];
  if (!list.length) return '';
  const lines = [];
  let used = 0;
  for (const r of list) {
    const line = `- [hafıza] ${oneLine(r.text, SNIPPET_CHARS)} (dal: ${r.branch} · kaynak: ${r.sourceText} · son kullanma: ${r.expiresText})`;
    if (used + line.length > MEMORY_OUTPUT_CHARS && lines.length) break;
    used += line.length;
    lines.push(line);
  }
  return lines.join('\n');
}

function dropMemoryCache() { memoryCache = null; }

// D13: store silmesi arama önbelleğini ANINDA düşürür (mtime/boyut damgasına
// ek olarak). project-memory recall-search'ü tanımaz; kayıt bu yöndedir.
projectMemory.registerDerivativeHook(() => dropMemoryCache());

// ── tavanlar ────────────────────────────────────────────────────────────────
// Bunlar MODELİN SÖZLEŞMESİ: ne kadar isterse istesin dönen metin bu
// tavanı aşmaz. Arama aracı "bütün sohbeti oku" değil, "eşleşenleri getir"
// işidir; tavanı aşmak o sözleşmeyi ihlal ederdi.
const MAX_RESULTS = 5;         // en çok kaç konuşma parçası
const SNIPPET_CHARS = 320;     // parça başına cevap önizlemesi
const QUERY_CHARS = 160;       // parça başına soru önizlemesi
const OUTPUT_CHARS = 4000;     // araç çıktısının tamamı için tavan

// messageText — bir mesajın metin aynası. renderer/recall.js ile AYNI kural:
// content doluysa o, değilse zaman çizelgesindeki metin parçaları (durdurulan
// turda content boş kalır). İki kopyanın ayrışması "hatırlattım" ile "aradım"
// arasındaki cevabı farklılaştırırdı.
function messageText(m) {
  if (!m) return '';
  const direct = Array.isArray(m.content)
    ? m.content.map((p) => (p && typeof p === 'object' ? (p.text || '') : String(p || ''))).join('\n')
    : String(m.content == null ? '' : m.content);
  if (direct.trim()) return direct;
  return ((m.timeline) || [])
    .filter((x) => x && x.kind === 'text' && x.text)
    .map((x) => x.text).join('\n\n');
}

// internalUser — iç (sentetik) kullanıcı mesajı mı? Alt ajan raporu zarfı,
// tüketilmiş ayna kopya ve gizli rapor mesajları taranmaz: bunlar başka
// sohbetin görevine sızarsa model onları kendi görevi sanar.
function internalUser(m) {
  const meta = (m && m.meta) || {};
  return !!(meta.subResults || meta.subReport || meta.consumed);
}

function normPath(p) {
  return String(p == null ? '' : p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function fold(s) {
  return String(s == null ? '' : s)
    .toLocaleLowerCase('tr')
    .replace(/[çÇ]/g, 'c').replace(/[ğĞ]/g, 'g').replace(/[ıİ]/g, 'i')
    .replace(/[öÖ]/g, 'o').replace(/[şŞ]/g, 'u').replace(/[üÜ]/g, 'u')
    .replace(/[^a-z0-9_]+/g, ' ');
}

const SUFFIXES = [
  'lerinden', 'lerine', 'larindan', 'lardan', 'lerin', 'larin', 'lerden',
  'lerden', 'larda', 'lerde', 'lari', 'leri', 'lar', 'ler',
  'nin', 'sun', 'dan', 'tan', 'den', 'ten', 'un',
  'de', 'da', 'in', 'ye', 'ya', 'yi', 'li', 'lu', 'si', 'su', 'ca', 'ce',
  'e', 'a',
];

// stem — Türkçe/İngilizce için basit kök indirgeme ("sorguları" → "sorgu").
// EKLER ASCII İLE YAZILIR ve fold() SONRASI uygulanır; Türkçe harfli ek
// ("ları") fold'dan sonra metinde bulunamazdı.
function stem(word) {
  let w = word;
  if (w.length <= 4) return w;
  for (const suf of SUFFIXES) {
    if (w.length - suf.length >= 3 && w.endsWith(suf)) { w = w.slice(0, -suf.length); break; }
  }
  return w;
}

// STOPWORDS — aramayı boğan yaygın kelimeler. Ölçülen olay: "bulunmayan bir
// konu" sorgusu, "bir" terimi "birleştirmek" cevabına alt dize olarak takılıp
// ALAKASIZ bir sohbeti eşleşme sayıyordu. Kısa ve sık kelimeler (bağlaç,
// edat, zamir) sıralamayı bozduğu için baştan çıkarılır: kullanıcı bunları
// aramaz, onlar her metinde bulunur. Eşleşme YALNIZ anlamlı terimlerle kurulur.
const STOPWORDS = new Set([
  'bir', 'iki', 'bir', 'bu', 'su', 'se', 'da', 'de', 've', 'ile', 'icin', 'için',
  'ile', 'gibi', 'daha', 'cok', 'çok', 'en', 'her', 'hic', 'hiç', 'yok', 'var',
  'ne', 'nasil', 'nasıl', 'neden', 'hangi', 'kadar', 'mi', 'mı', 'mu', 'mü',
  'sen', 'ben', 'biz', 'siz', 'onlar', 'onu', 'bunu', 'bunlar', 'bir', 'kez',
  'yeni', 'eski', 'iyi', 'kotu', 'kötü', 'sonra', 'once', 'önce', 'son',
  'gibi', 'kadar', 'sadece', 'yalniz', 'yalnız', 'bile', 'ise', 'artik', 'artık',
]);

function tokenize(text) {
  const out = [];
  for (const raw of fold(text).split(' ')) {
    if (!raw || raw.length < 2) continue;
    const s = stem(raw);
    // Kök de durakel ise at: "birleş" gibi gövdelere de uygulanır.
    if (!STOPWORDS.has(s) && s.length >= 3) out.push(s);
    if (raw !== s && raw.length >= 3 && !STOPWORDS.has(raw)) out.push(raw);
  }
  return out;
}

function queryTerms(query) {
  const seen = new Set();
  const out = [];
  for (const t of tokenize(query)) {
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= 24) break;
  }
  return out;
}

// segments — sohbeti aranabilir parçalara böler: her kullanıcı sorusu bir
// birim, yanındaki asistan cevabı ve araç iziyle birlikte. Uzun bir sohbetin
// ortasından tek satır bağlam çıkarmak yerine soru/cevap çifti taşınır.
function segments(chat) {
  const out = [];
  const msgs = Array.isArray(chat && chat.messages) ? chat.messages : [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m || m.role !== 'user' || internalUser(m)) continue;
    const q = messageText(m);
    if (!q.trim()) continue;
    const seg = {
      chatId: String(chat.id || ''),
      title: String(chat.title || '(başlıksız)'),
      ts: Number(m.ts) || Number(chat.createdAt) || 0,
      updatedAt: Number(chat.updatedAt) || Number(chat.createdAt) || 0,
      q,
      a: '',
      tools: '',
    };
    for (let j = i + 1; j < msgs.length; j++) {
      const n = msgs[j];
      if (!n || n.role === 'user') break;
      if (n.role === 'assistant') {
        seg.a = messageText(n);
        seg.tools = toolLine(n);
        break;
      }
    }
    out.push(seg);
  }
  return out;
}

function toolLine(m) {
  return ((m && m.timeline) || [])
    .filter((x) => x && x.kind === 'tool' && x.name)
    .map((x) => {
      let a = x.args;
      if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = null; } }
      const pick = a && typeof a === 'object' ? (a.path || a.file_path || a.command || a.pattern || a.query || a.glob || '') : '';
      return x.name + (pick ? ' ' + String(pick) : '');
    })
    .join(' · ');
}

// scoreSeg — sorgu terimleriyle örtüşme. Başlık/araç yolu eşleşmesi metinden
// güçlü: dosya yolu hatırlamak için sorgulanır. Tüm terimler geçerse puan
// katlanır (hem "deneme" hem "hata" arayan bir sorgu ilk sırayı alır).
function scoreSeg(seg, terms) {
  if (!terms.length) return 0;
  const qT = fold(seg.q), aT = fold(seg.a), toolT = fold(seg.tools), titleT = fold(seg.title);
  let hits = 0, weighted = 0;
  for (const t of terms) {
    let w = 0;
    if (toolT.includes(t)) w += 3;
    if (titleT.includes(t)) w += 2;
    if (qT.includes(t)) w += 2;
    if (aT.includes(t)) w += 1;
    if (w > 0) { hits++; weighted += w; }
  }
  if (!hits) return 0;
  const cover = hits / terms.length;
  return weighted * (1 + cover) * (1 + cover);
}

// projectScope — hangi sohbetler "aynı proje" sayılır? renderer/recall.js ile
// aynı üç kural: projeId > çalışma alanı yolu > hepsi; alt ajanlar ve
// dışlanan (aktif) sohbet kapsam dışı.
function projectScope(chats, opts) {
  const o = opts || {};
  const skip = String(o.exclude || '');
  const list = Array.isArray(chats) ? chats.filter((c) => c && !c.sub && (!skip || String(c.id) !== skip)) : [];
  const projectId = String(o.projectId || '');
  if (projectId) return list.filter((c) => String(c.projectId || '') === projectId);
  const ws = normPath(o.workspace);
  if (ws) return list.filter((c) => normPath(c.workspace) === ws);
  return list;
}

// search — proje kapsamındaki konuşma parçalarını sorguya göre sıralar.
// Sorgu boşsa en yeni konuşmalar döner ("bu projede ne yapılmış?").
function search(chats, query, opts) {
  const o = opts || {};
  const limit = Number(o.limit) > 0 ? Math.min(Math.round(Number(o.limit)), MAX_RESULTS) : MAX_RESULTS;
  const scope = projectScope(chats, o);
  const terms = queryTerms(query);
  const all = [];
  for (const c of scope) {
    const titleTerms = queryTerms(c.title || '');
    for (const seg of segments(c)) {
      let sc = scoreSeg(seg, terms);
      // Arama terimleri sohbet BAŞLIĞINDA geçiyorsa tüm sohbet öne kalkar.
      if (terms.length && titleTerms.some((t) => terms.includes(t))) sc += 2;
      if (sc > 0 || !terms.length) all.push(Object.assign({}, seg, { score: sc }));
    }
  }
  all.sort((a, b) => (b.score - a.score) || (b.updatedAt - a.updatedAt) || (b.ts - a.ts));
  return all.slice(0, limit);
}

function oneLine(s, max) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

// format — modele verilen metin. Her satır: sohbet başlığı + tarih, soru
// (kısa), cevap (kısa), araç izi. Tam çevki tıklama/okuma YAPILMAZ: model
// gerçekten bir sohbeti derinleşmek isterse kullanıcı o sohbeti açar.
function format(results) {
  const list = Array.isArray(results) ? results : [];
  if (!list.length) return 'Bu projedeki diğer sohbetlerde eşleşme yok.';
  const lines = [];
  let used = 0;
  for (const r of list) {
    const date = new Date(r.updatedAt || r.ts || Date.now()).toLocaleDateString('tr-TR');
    let block = `- "${oneLine(r.title, 60)}" (${date}) soru: ${oneLine(r.q, QUERY_CHARS) || '—'}`;
    if (r.a) block += `\n  cevap: ${oneLine(r.a, SNIPPET_CHARS)}`;
    if (r.tools) block += `\n  araçlar: ${oneLine(r.tools, 160)}`;
    if (used + block.length > OUTPUT_CHARS && lines.length) break;
    used += block.length;
    lines.push(block);
  }
  return lines.join('\n');
}

// readChats — sohbet deposunu okur. Aynı kapı main.js'in kullandığı
// store-cache'dir (damga mtime+boyut): 50+ MB'lık bir depoyu her araç
// çağrısında yeniden ayrıştırmak ana iş parçacığını saniyelerce durdururdu.
// Bu modül Electron'suz çalıştığı için Electron'un userData yolu değil,
// paths.js'in saf karşılığı (REMONA_USER_DATA kancası) kullanılır — ikisi
// aynı kökü gösterir.
let cache = null;
function chatStore() {
  const f = paths.all().store;
  try {
    const st = fs.statSync(f);
    if (cache && cache.mtimeMs === st.mtimeMs && cache.size === st.size) return cache.data;
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    cache = { data, mtimeMs: st.mtimeMs, size: st.size };
    return data;
  } catch {
    cache = null;
    return null;
  }
}

function dropCache() { cache = null; }

// index — araç çağrısı YAPMADAN önce modele verilecek ince özet: kaç sohbet
// var ve son birkaçı neydi. İçerik YOK; amaç "aranacak bir şey var mı" sorusunu
// ucuzca yanıtlamak. (Hatırlatma katmanı renderer'da aynı bilgiyi verir; bu
// yol, katmanın devre dışı olduğu ya da ajan modunda görev notu üretilmediği
// durumlar için aynı cevabı ana süreçten verir.)
function index(opts = {}) {
  const data = opts.read ? opts.read() : chatStore();
  const chats = data && Array.isArray(data.chats) ? data.chats : [];
  const scope = projectScope(chats, opts);
  const rows = scope
    .slice()
    .sort((a, b) => (Number(b.updatedAt) - Number(a.updatedAt)))
    .slice(0, 5)
    .map((c) => oneLine(c.title || '(başlıksız)', 50));
  const turns = scope.reduce((n, c) => n + (Array.isArray(c.messages)
    ? c.messages.filter((m) => m && m.role === 'user' && !internalUser(m)).length : 0), 0);
  const memory = memoryIndex(opts);
  return { chats: scope.length, turns, recent: rows, memory: memory.count };
}

// searchChats — aracın giriş noktası: depoyu okur, sorguyu uygular, metni
// döndürür. `read()` verilirse (test/denetim) o veri kullanılır. D13: aynı
// sorgu için proje hafızası da taranır; hafıza bloğu ayrı ve etiketlidir.
function searchChats(query, opts = {}) {
  const data = opts.read ? opts.read() : chatStore();
  const chats = data && Array.isArray(data.chats) ? data.chats : [];
  const memory = searchMemory(query, opts);
  const memoryText = formatMemory(memory.results);
  if (!chats.length) {
    if (memory.count) {
      return {
        ok: true,
        results: [],
        memory: memory.results,
        count: 0,
        text: `${memoryText}\n\n(Proje hafızasında ${memory.count} eşleşme; geçmiş sohbet deposu okunamadı ya da boş.)`,
      };
    }
    return { ok: false, results: [], memory: [], text: 'Sohbet deposu okunamadı ya da boş — bu projede aranacak geçmiş sohbet yok.' };
  }
  const results = search(chats, query, opts);
  const chatText = format(results);
  const text = memoryText
    ? `${memoryText}\n\n---\n\n${chatText}`
    : chatText;
  return { ok: true, results, memory: memory.results, count: results.length, text };
}

module.exports = {
  MAX_RESULTS,
  SNIPPET_CHARS,
  OUTPUT_CHARS,
  MEMORY_MAX_RESULTS,
  MEMORY_OUTPUT_CHARS,
  fold,
  stem,
  tokenize,
  queryTerms,
  messageText,
  toolLine,
  oneLine,
  normPath,
  internalUser,
  segments,
  scoreSeg,
  projectScope,
  search,
  format,
  index,
  searchChats,
  memoryFilePath,
  memoryFile,
  readMemory,
  searchMemory,
  memoryIndex,
  formatMemory,
  dropMemoryCache,
  chatStore,
  dropCache,
};