// reMona — bağlam ölçümü ve küçültme planı (ANA SÜREÇ, saf katman).
//
// ajan döngüsü `session/compaction.ts` + `util/token.ts` eşi. Amaç: uzun
// koşuların pencere taşmasıyla ÖLMEK yerine, taşmadan ÖNCE bağlamı özetle
// küçültmek.
//
// Üç parça:
//
//  1) ÖLÇÜM. Tokenizer yok; ajan döngüsü ile aynı sezgisel: `token ≈ karakter/4`
//     (util/token.ts). Gerçek ölçüm (kullanıcı sağlayıcıdan gelen usage)
//     varsa O KULLANILIR, kalan kısım tahminle eklenir (measured + estimated
//     modeli) — böylece tahmin kendi kendini düzeltir.
//
//  2) TAVAN. Pencere bilinmiyorsa taşma bekle (sonsuz küçültme döngüsüne
//     girmesin); biliniyorsa tampon düşülür: max(pencere %14, 16k) — yani
//     tavan pencerenin %86'sıdır (1M → 860k). Küçük pencerelerde 16k taban
//     yalnız pencere yarısını aşmıyorsa devreye girer.
//
//  3) BÖLÜTLEME. Geçmiş, "son N token" ve "daha eskisi" olarak ikiye ayrılır.
//     Kritik kural: **bölme çizgisi bir user mesajına yaslanır** ve takas
//     (değişim) bütünüyle atılır — bir araç çağrısı ile sonucu asla
//     ayrı düşmez (tool_call/tool_result eşleşmesi bozulmaz).
'use strict';

const CHARS_PER_TOKEN = 4;
const KEEP_TOKENS = 15000;          // "son" penceresi TABANI (ajan döngüsü settings.keep)
const RESERVE_MIN = 16000;          // küçük pencerelerde sabit tampon tabanı
const TOOL_OUTPUT_MAX_CHARS = 1250; // son pencerede araç çıktısı tavanı TABANI
const IMAGE_TOKEN_ESTIMATE = 1500;
const PDF_TOKEN_ESTIMATE = 2000;

// ── politika ───────────────────────────────────────────────────────────────
//
// Sıkıştırma YALNIZ pencere gerçekten dolduğunda başlar: tavan pencerenin
// %86'sıdır (1M pencerede 860k). Eskiden tampon %10'du ve daha kötüsü,
// küçültmeden sonra geriye SABİT 15k'lık bir kuyruk kalıyordu — 1M'lik bir
// oturumda bu, bağlamın %98'ini atıp yerine tek bir özet koymak demekti.
// Artık kalan pencere de pencereyle ORANTILI: %40 (tavan 400k).
const COMPACT_AT = 0.86;   // tavan = pencere × 0.86
const KEEP_RATIO = 0.4;    // küçültmeden sonra korunan kuyruk = pencere × 0.40
const KEEP_MAX = 400000;   // kuyruk üst sınırı (token)

// ── ölçüm ──────────────────────────────────────────────────────────────────

function estimateTokens(text) {
  return Math.max(0, Math.round(String(text == null ? '' : text).length / CHARS_PER_TOKEN));
}

// clipToolOutput — araç çıktısı son pencerede tavanlanır; kod noktası sayılır
// (vekil çift bölünmez), kırpma işareti eklenir.
// `max` verilmezse eski taban (1.250) uygulanır: küçük pencerelerde davranış
// birebir korunur, büyük pencerelerde kuyruk oranına göre genişler.
function clipToolOutput(text, max = TOOL_OUTPUT_MAX_CHARS) {
  const s = String(text == null ? '' : text);
  const n = Number(max);
  const cap = Number.isFinite(n) && n > 0 ? Math.floor(n) : TOOL_OUTPUT_MAX_CHARS;
  if (s.length <= cap) return s;
  return Array.from(s).slice(0, cap).join('') + '\n[truncated]';
}

// messageText — tek bir Chat Completions biçimi mesajı düz metne çevirir (ajan döngüsü
// messageToText eşi). Tool çağrısı/sonucu ETİKETLİ yazılır ki özet okuyan
// ajan ne olduğunu anlasın.
function messageText(m) {
  if (!m || typeof m !== 'object') return '';
  const role = m.role;
  if (role === 'user') {
    const t = typeof m.content === 'string' ? m.content : contentToText(m.content);
    return t ? `[User]: ${t}` : '';
  }
  if (role === 'assistant') {
    const parts = [];
    if (m.reasoning_content) parts.push(`[Assistant reasoning]: ${m.reasoning_content}`);
    const t = typeof m.content === 'string' ? m.content : contentToText(m.content);
    if (t) parts.push(`[Assistant]: ${t}`);
    for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
      const fn = (tc && tc.function) || {};
      const name = String((fn && fn.name) || (tc && tc.name) || '');
      const args = String((fn && fn.arguments) || '{}');
      parts.push(`[Assistant tool call]: ${name}(${args})`);
    }
    return parts.join('\n');
  }
  if (role === 'tool') {
    const name = String(m.name || '');
    const body = typeof m.content === 'string' ? m.content : contentToText(m.content);
    return `[${m.is_error ? 'Tool error' : 'Tool result'}]: ${name ? name + ' → ' : ''}${body}`;
  }
  if (role === 'system') {
    // Sistem turu (steer, todo hatırlatması) modele gitti: özette de yer alır.
    const t = typeof m.content === 'string' ? m.content : contentToText(m.content);
    return t ? `[System note]: ${t}` : '';
  }
  return '';
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const out = [];
  for (const p of content) {
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'text' || p.type === 'input_text') out.push(String(p.text || ''));
    else if (p.type === 'image_url' || p.type === 'image') out.push('[image]');
  }
  return out.join('\n');
}

function estimateMessage(m) {
  let n = estimateTokens(messageText(m));
  for (const tc of Array.isArray(m && m.tool_calls) ? m.tool_calls : []) {
    n += estimateTokens(JSON.stringify(tc));
  }
  return n;
}

// estimateMessages — mesaj dizisinin tahmini büyüklüğü (görsel öğeler
// görsel başına sabit token sayılır).
function estimateMessages(messages) {
  let n = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    const c = m && m.content;
    if (Array.isArray(c)) {
      for (const p of c) {
        if (p && (p.type === 'image_url' || p.type === 'image')) n += IMAGE_TOKEN_ESTIMATE;
        else n += estimateTokens(p && p.text);
      }
    }
    n += estimateTokens(messageText(m));
    for (const tc of Array.isArray(m && m.tool_calls) ? m.tool_calls : []) n += estimateTokens(JSON.stringify(tc));
  }
  return n;
}

// estimateTools — araç şemalarının isteme eklediği yaklaşık maliyet.
function estimateTools(schemas) {
  let n = 0;
  for (const t of Array.isArray(schemas) ? schemas : []) {
    if (!t) continue;
    n += estimateTokens(String(t.name || '') + String(t.description || '') + JSON.stringify(t.parameters || {}));
  }
  return n;
}

// ── tavan ──────────────────────────────────────────────────────────────────

// contextCeiling — küçültme eşiği. Pencere bilinmiyorsa Infinity: yalnız
// sağlayıcının "too long" reddi tetikler (tahmine dayalı taşma çılgınlığı yok).
function contextCeiling(window, buffer) {
  const w = Number(window) || 0;
  if (w <= 0) return Number.POSITIVE_INFINITY;
  // Tampon yalnız anlamlıysa (pozitif sayı) uygulanır; negatif/hatalı değer
  // "buffer yok" sayılır — tavan yanlışlıkla büyütülmez.
  if (Number(buffer) > 0) return Math.max(0, w - Number(buffer));
  // Tampon pencerenin %14'ü; 16k taban yalnız pencere yarısını aşmıyorsa
  // devreye girer (8k pencerede tavan 0'a düşmesin).
  const ratio = Math.floor(w * (1 - COMPACT_AT));
  const floor = w >= 2 * RESERVE_MIN ? RESERVE_MIN : 0;
  return Math.max(0, w - Math.max(ratio, floor));
}

// keepFor — küçültmeden sonra korunacak "son pencere" (token). Pencere
// bilinmiyorsa eski taban döner: ölçüsüz bir tahminle bağlamı şişirmeyiz.
function keepFor(window) {
  const w = Number(window) || 0;
  if (!(w > 0)) return KEEP_TOKENS;
  const floor = Math.min(KEEP_TOKENS, Math.floor(w / 2));
  return Math.max(floor, Math.min(KEEP_MAX, Math.round(w * KEEP_RATIO)));
}

// toolCharCap — son pencerede TEK araç çıktısının karakter tavanı, kuyrukla
// orantılı. Sabit 1.250 karakter küçük pencerelerde doğruydu; 400k'lık bir
// kuyrukta okuma çıktılarını anlamsız kılıyordu (32k'ya kadar çıkar).
function toolCharCap(keepTokens) {
  const k = Number(keepTokens) || 0;
  if (!(k > 0)) return TOOL_OUTPUT_MAX_CHARS;
  const scaled = Math.round(k * (TOOL_OUTPUT_MAX_CHARS / KEEP_TOKENS));
  return Math.max(TOOL_OUTPUT_MAX_CHARS, Math.min(32000, scaled));
}

// contextSize — measured + estimated. `measured`: sağlayıcının gerçekten
// bildirdiği son istem token'ı (girdi + önbellek okuma + yazma); `messages`
// o ölçümden SONRA eklenenler (tahmin edilir); `overhead` sistem istemi +
// araç şemaları (yalnız ölçüm yokken sayılır, ölçüm varsa zaten içinde).
function contextSize({ measured = 0, messages = [], overhead = 0 } = {}) {
  const m = Math.max(0, Number(measured) || 0);
  if (!m) return estimateMessages(messages) + Math.max(0, Number(overhead) || 0);
  return m + estimateMessages(messages);
}

// ── bölütleme ──────────────────────────────────────────────────────────────

// oldestToDrop — sağdan sola açgözlü paketleme: bütçeye sığan en yeni
// öğeleri tutar, ilk sığmayandan başa kadar atar.
function oldestToDrop(items, sizeOf, budget) {
  let total = 0;
  let start = items.length;
  while (start > 0) {
    const next = total + sizeOf(items[start - 1]);
    if (next > budget) break;
    total = next;
    start--;
  }
  return start;
}

// planCompaction — geçmişi ikiye ayırır.
// Döner: {older, pinned, recent, keepFrom} — older: küçültülecek mesajlar (dizi),
// pinned: keep_first ile KORUNAN ilk turlar (özetlenmez, aynen kalır),
// recent: son pencerenin DÜZ METNİ (kullanıcı/yardımcı turundan başlar),
// keepFrom: kesme indeksi. `keepFrom >= messages.length` ise küçültme yok.
//
// keepFirst (B8): asıl GÖREV TANIMI ilk kullanıcı turundadır. Sıkıştırma onu
// özete gömünce sonraki ajan "ne yapıyordum" bilgisini bir özetin yorumundan
// okumak zorunda kalıyordu; özet yanlışsa görev kayıyor. keep_first o turu
// özetin DIŞINDA tutar. Varsayılan 0 = kapalı (geriye uyum: bugünkü davranış).
function planCompaction(messages, { keep = KEEP_TOKENS, keepFirst = 0, toolChars = TOOL_OUTPUT_MAX_CHARS } = {}) {
  const all = Array.isArray(messages) ? messages : [];
  // Metni olan mesajlar (boş olanlar bölütleme dışında: takas sistem turları).
  const entries = [];
  all.forEach((m, index) => {
    const text = messageText(m);
    if (text) entries.push({ m, text, index, role: m && m.role });
  });
  if (!entries.length) return null;

  // "Son" penceresi: bütçeye sığan en yeni mesajlar.
  let drop = oldestToDrop(entries, (e) => estimateTokens(e.text), keep);
  // Kısıt: en az SON kullanıcı turu kalsın (yoksa iş iletişi yok).
  if (drop > 0 && entries[entries.length - 1].role !== 'user') {
    const lastUser = entries.findLastIndex((e) => e.role === 'user');
    if (lastUser >= 0) drop = Math.min(drop, lastUser + 1);
    else drop = entries.length; // hiç user yok → hepsini özetle
  }
  // Bölme çizgisi bir USER turuna yaslansın: asistanın araç çağrıları ile
  // sonuçları birlikte kalsın ya da birlikte düşsün.
  if (drop > 0) {
    let boundary = -1;
    for (let i = Math.min(drop, entries.length) - 1; i >= 0; i--) {
      if (entries[i].role === 'user') { boundary = i; break; }
    }
    if (boundary > 0) drop = boundary;
  }
  const keepFrom = drop >= entries.length ? all.length : entries[drop].index;
  // keep_first: ilk N kullanıcı turu özetlenMEZ. Yalnız gerçekten düşecekse
  // (drop içinde kalıyorsa) anlamlıdır; zaten son pencerede duran tura
  // dokunulmaz — "sabit" sayısı yanıltıcı olmasın.
  const want = keepFirst === true ? 1 : Math.max(0, Math.floor(Number(keepFirst) || 0));
  let pinEnd = 0;
  if (want > 0 && drop > 0) {
    let seen = 0;
    for (let i = 0; i < entries.length && i < drop; i++) {
      if (entries[i].role !== 'user') continue;
      seen++;
      pinEnd = i + 1;
      if (seen >= want) break;
    }
  }
  const pinned = pinEnd > 0 ? entries.slice(0, pinEnd).map((e) => e.m) : [];
  // older, pinned bölgesinden SONRA başlar: sabitlenen tur özete gömülmez.
  const olderFrom = pinEnd > 0 ? entries[pinEnd - 1].index + 1 : 0;
  return {
    older: all.slice(olderFrom, keepFrom),
    pinned,
    recent: entries.slice(drop).map((e) => (e.role === 'tool' ? clipToolOutput(e.text, toolChars) : e.text)).join('\n\n'),
    keepFrom,
  };
}

// projectBudget — sıkıştırma KARARINDAN ÖNCE bütçe görünümü (B8). Ajan döngüsü
// ve arayüz "ne kadar yer kaldı, sıkıştırma gerekecek mi" sorusunu tek yerden
// yanıtlar. `source` alanı önemli: sağlayıcı gerçek token sayısını bildirdiyse
// tahmin yürütmek yanıltıcı olur, ölçüm varsa ona güvenilir.
function projectBudget({ window = 0, buffer = 0, measured = 0, messages = [], overhead = 0, keep = 0, keepFirst = 0 } = {}) {
  const ceiling = contextCeiling(window, buffer);
  const used = contextSize({ measured, messages, overhead });
  const finite = Number.isFinite(ceiling);
  const list = Array.isArray(messages) ? messages : [];
  // keep verilmezse pencereye göre türetilir: sıkıştırma sonrası kuyruk ile
  // karar aynı politikadan çıksın (panel/araç çıktısı da aynı sayıyı görür).
  const keepTokens = Number(keep) > 0 ? Number(keep) : keepFor(window);
  const plan = planCompaction(list, { keep: keepTokens, keepFirst, toolChars: toolCharCap(keepTokens) });
  return {
    ceiling,
    used,
    keep: keepTokens,
    free: finite ? Math.max(0, ceiling - used) : Number.POSITIVE_INFINITY,
    percent: finite && ceiling > 0 ? Math.min(100, Math.round((used / ceiling) * 100)) : 0,
    source: Number(measured) > 0 ? 'measured' : 'estimate',
    needsCompaction: finite && used > ceiling && !!plan && plan.keepFrom < list.length,
    over: finite ? Math.max(0, used - ceiling) : 0,
    pinned: plan ? plan.pinned.length : 0,
    plan,
  };
}

// budgetNote — tek satırlık Türkçe özet (panel/araç çıktısı).
function budgetNote(p) {
  if (!p) return '';
  const k = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('tr-TR') : '∞');
  if (!Number.isFinite(p.ceiling)) return `Bağlam: ${k(p.used)} token · pencere bilinmiyor (sıkıştırma yok)`;
  const tail = p.needsCompaction
    ? `sıkıştırma GEREKLİ (${k(p.over)} token aşılıyor)`
    : (p.percent >= 80 ? 'sınıra yakın' : 'yer var');
  const pin = p.pinned ? ` · ${p.pinned} tur sabit` : '';
  return `Bağlam: %${p.percent} · ${k(p.used)}/${k(p.ceiling)} token · ${tail}${pin}`;
}

// ── özet istemi ────────────────────────────────────────────────────────────

// SUMMARY_TEMPLATE — ajan döngüsü 8 bölümlü şablonu. Bölüm başlıkları bir
// sonraki ajanın eline geçen asıl sözleşme; doğrulama yapısal (herhangi bir
// `##` başlığı yeterli) ama şablonu modele aynen veriyoruz.
const SUMMARY_TEMPLATE = `You MUST use this format for your response (you may omit sections that aren't applicable). Do not include the <template> tags in your response.
<template>
## Objective
- [one or two brief sentences describing what the user is trying to accomplish]

## Requirements
- [constraints, preferences, requirements, and scope boundaries stated by the user, or "(none)"]

## Decisions
- [decisions already made and why, or "(none)"]

## Work State
Break the objective into smaller goals and report which are completed, which are being worked on, and which are blocked.
### Completed
- [goals that have been completed; otherwise "(none)"]

### Active
- [goals currently being worked on; otherwise "(none)"]

### Blocked
- [anything blocking progress, and why; otherwise "(none)"]

## Next Move
1. [ordered list of next actions, or "(none)"]

## Relevant Files
List the files and directories, other than the current working directory, that another agent would need to open to continue this work. Include at most 15, most important first. Do not list every file that was read or changed. Include paths outside the current working directory when relevant. If none, write "(none)".
- \`[file or directory path]\`: [brief reason it matters]

## Important Context
- [facts the next agent cannot continue without and cannot easily find on its own; or "(none)"]
</template>`;

const SUMMARY_RULES = `Rules:
- Keep each section concise. Use terse, single-line bullets, not prose paragraphs or nested lists.
- Prefer short references over detailed restatement. It is fine to leave out information the next agent can recover from the code or the files listed above.
- Preserve exact file paths, symbols, commands, error strings, URLs, and identifiers.
- Carry forward only user questions or requests that remain unanswered or require further action. Do not repeat ones that newer history has answered or resolved. Preserve exact wording when carrying one forward.
- Preserve consequential workflow state, including whether changes are uncommitted, committed, pushed, under review, or merged.
- Do not mention the summary process or that context was compacted.`;

// buildSummaryPrompt(update) — update=true ise mevcut özet tazelenir.
function buildSummaryPrompt(update) {
  const shared = [
    'Summarize only what the user and the assistant said and did. Leave out instructions and setup the assistant was given rather than told by the user: repository conventions, instruction files such as AGENTS.md, and environment details like the session ID. The next agent receives current versions of all of these separately.',
    SUMMARY_TEMPLATE,
    SUMMARY_RULES,
    'Do not continue the task or call tools.',
    'Return only the structured summary in the requested format. Do not include a preamble, explanation, or other commentary.',
  ];
  if (!update) {
    return [
      'You MUST summarize the conversation above into a structured summary that will be given to another agent to resume the work.',
      ...shared,
    ].join('\n\n');
  }
  return [
    'Update the existing checkpoint in the conversation above into one consolidated summary.',
    'Newer history always takes precedence over the existing checkpoint. Preserve previous information unless newer history clearly contradicts, supersedes, resolves, or makes it stale. If something is no longer relevant to continuing the work, you may remove it.',
    'Incorporate newer requirements, decisions, progress, and context. Reconcile Work State and Next Move: move completed work out of Active, remove resolved blockers and answered questions, and preserve unresolved or pending work.',
    'Return only the updated Markdown sections. Do not reproduce the wrapper tags from the previous checkpoint.',
    ...shared,
  ].join('\n\n');
}

// NUDGE — ilk yanıt şablonu doldurmadıysa bir kez hatırlatılır.
const NUDGE = 'The previous response did not fill in the required summary template. Do not call tools. Return the summary as text using the exact section headings from the template.';

const HEADINGS = SUMMARY_TEMPLATE.split('\n').filter((l) => l.startsWith('##'));

// validateSummary — YAPISAL doğrulama: şablondaki en az bir `##` başlığı
// birebir geçiyor mu (ajan döngüsü filled() eşi). Anlam denetimi yapılmaz.
function validateSummary(text) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return false;
  return s.split('\n').some((line) => HEADINGS.includes(line.trim()));
}

// CHECKPOINT_PREFIX — geçmişin yerine geçen tek kullanıcı turu. ajan döngüsü
// <conversation-checkpoint> sarmalı: "tarihsel bağlam, yeni talimat değil".
function checkpointMessage(summary, recent) {
  return [
    '<conversation-checkpoint>',
    'The following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.',
    '',
    `<summary>\n${String(summary || '').trim()}\n</summary>`,
    ...(recent ? ['', `<recent-context>\n${recent}\n</recent-context>`] : []),
    '</conversation-checkpoint>',
  ].join('\n');
}

// ── taşma kurtarma ─────────────────────────────────────────────────────────
//
// Küçültme, geçmiş PENCEREYİ AŞTIĞI için başlar; o anda özet isteğinin kendisi
// de aynı duvara çarpar. Üç yardımcı bunu kapatır: özet girdisi bütçelenir,
// hâlâ taşarsa bütçe yarıya iner ve son çare olarak modelden yardım almadan
// eski turların İÇERİĞİ boşaltılır (yapı korunur).

// summaryInputCap — özet isteğinin kendi girdi bütçesi (token). Pencere
// biliniyorsa yarısı (60k tavan), bilinmiyorsa muhafazakâr 24k. Her başarısız
// denemede yarıya iner: asgari 4k'ya kadar.
function summaryInputCap(window, attempt = 1) {
  const w = Number(window) || 0;
  // Girdi bütçesi pencereyle ORANTILI: 60k'ya kadar eski tavan korunur, büyük
  // pencerelerde 200k'ya çıkar. Sabit 60k, 1M'lik geçmişin yalnız ~%7'sini
  // özetlemek demekti (özet kalitesi düşüyordu).
  const base = w > 0
    ? Math.min(Math.floor(w * 0.5), Math.max(60000, Math.min(200000, Math.round(w * 0.25))))
    : 24000;
  const step = Math.max(1, Math.floor(Number(attempt) || 1));
  return Math.max(4000, Math.floor(base / 2 ** (step - 1)));
}

// trimTranscript — düz metin dökümünü token bütçesine indirir. EN YENİ kısım
// korunur (özet için son turlar daha değerlidir), düşen kısım tek satırlık
// işaretle bildirilir. Kesim kod noktasına yaslanır (vekil çifti bölünmez).
function trimTranscript(text, budgetTokens) {
  const str = String(text == null ? '' : text);
  const budgetChars = Math.floor(Math.max(0, Number(budgetTokens) || 0) * CHARS_PER_TOKEN);
  if (!budgetChars || str.length <= budgetChars) return str;
  const tail = Array.from(str).slice(-budgetChars).join('');
  const dropped = str.length - tail.length;
  return '[transcript trimmed for context overflow: ' + dropped + ' chars dropped from the oldest end]\n\n' + tail;
}

// lastUserIndex — son kullanıcı turu (aktif istek). Seyreltmede asla düşmez.
function lastUserIndex(list) {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i] && list[i].role === 'user') return i;
  }
  return -1;
}

// elideOldContext — modelden yardım ALMADAN bağlamı seyreltir (son çare).
// Eski turlar DÜŞÜRÜLMEZ, içerikleri boşaltılır: rol sırası ve araç çağrısı /
// sonuç eşleşmesi korunur (Messages ardışık iki user turunu 400 ile reddeder;
// tool_call ile tool_result ayrı düşerse istek geçersiz olur). Görseller metin
// yer tutucusuna iner, düşünme yankısı boşaltılır (alan silinmez: akıl yürütme modeli
// ailesi araç turunda alanı ŞART koşar). Görev turu (ilk user) ve son
// keepTokens'luk kuyruk dokunulmaz kalır.
//
// Döner: { messages, elided, savedTokens } — elided 0 ise seyreltilecek bir
// şey yoktu (çağıran aynı isteği tekrar göndermemeli).
function elideOldContext(messages, { keepTokens = KEEP_TOKENS } = {}) {
  const all = Array.isArray(messages) ? messages : [];
  const budget = Math.max(0, Number(keepTokens) || 0);
  const lastUser = lastUserIndex(all);
  const taskIndex = all.findIndex((m) => m && m.role === 'user');
  // Kuyruk: son mesajdan geriye, bütçe dolana kadar (en az son mesaj kalır).
  let acc = 0;
  let from = all.length;
  while (from > 0 && from > lastUser) {
    const next = acc + estimateMessage(all[from - 1]);
    if (next > budget && from < all.length) break;
    acc = next;
    from--;
  }
  if (from <= 0) return { messages: all, elided: 0, savedTokens: 0 };
  const out = [];
  let elided = 0;
  let savedTokens = 0;
  all.forEach((m, i) => {
    const keepIt = i >= from || i === taskIndex || !m || m.role === 'system';
    if (keepIt) { out.push(m); return; }
    const beforeTokens = estimateMessage(m);
    const copy = { ...m };
    if (Array.isArray(copy.content)) {
      copy.content = '[content elided for context overflow recovery: ' + contentToText(m.content).length + ' chars]';
    } else if (m.role === 'tool') {
      const body = String(m.content == null ? '' : m.content);
      copy.content = '[tool output elided for context overflow recovery: ' + body.length + ' chars]\n'
        + clipToolOutput(body).slice(0, 200);
    } else if (typeof copy.content === 'string') {
      copy.content = '[message elided for context overflow recovery: ' + copy.content.length + ' chars]';
    }
    if (typeof copy.reasoning_content === 'string') copy.reasoning_content = '';
    const afterTokens = estimateMessage(copy);
    if (afterTokens < beforeTokens) {
      elided++;
      savedTokens += beforeTokens - afterTokens;
    }
    out.push(copy);
  });
  return { messages: out, elided, savedTokens };
}


module.exports = {
  CHARS_PER_TOKEN,
  KEEP_TOKENS,
  RESERVE_MIN,
  TOOL_OUTPUT_MAX_CHARS,
  COMPACT_AT,
  KEEP_RATIO,
  KEEP_MAX,
  estimateTokens,
  estimateMessages,
  estimateTools,
  estimateMessage,
  messageText,
  contentToText,
  clipToolOutput,
  contextCeiling,
  contextSize,
  keepFor,
  toolCharCap,
  summaryInputCap,
  trimTranscript,
  elideOldContext,
  lastUserIndex,
  oldestToDrop,
  planCompaction,
  projectBudget,
  budgetNote,
  buildSummaryPrompt,
  validateSummary,
  checkpointMessage,
  SUMMARY_TEMPLATE,
  NUDGE,
};