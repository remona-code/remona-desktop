// reMona — sorgu planı (yeniden yazma + alt sorgular).
//
// Neden ayrı dosya: `search()` bugüne kadar kullanıcının yazdığı metni (400
// karaktere kırpıp) DOĞRUDAN arka uca gönderiyordu. Uzun bir soru iki farklı
// bilgiyi aynı aramada yarıştırır: "Electron 44'te contextBridge hatası
// alıyorum, sürüm uyumu nasıl?" cümlesinde hata metni ile sürüm bilgisi tek
// sorguda gider ve ikisi de zayıf sonuçlanır. Perplexica, Morphic, Scira ve
// GPT Researcher bu adımı AYRI tutar: önce plan, sonra arama.
//
// İlke: **LLM'siz varsayılan.** Buradaki planlayıcı saf ve deterministiktir;
// ağa çıkmaz, rastgelelik yoktur, aynı girdi her zaman aynı çıktıyı verir.
// Model yolu (`planWithLlm`) İSTEĞE BAĞLIDIR ve hata/zaman aşımında sessizce
// heuristiğe düşer — arama asla plan yüzünden bloklanmaz.
//
// Sözleşme: `plan(query, opts)` →
//   { rewritten, subQueries[], intents[], language, empty }
//   • en çok 4 sorgu (1 ana + 3 alt), her biri ≤ 120 karakter, tekilleştirilmiş
//   • `intents` sabit sırada (determinizm)
//   • `language`: 'tr' | 'en' (arka uçlara `language` alanı olarak geçer)
//
// TÜRKÇE TUZAĞI (bu dosyada ölçülen kusur): `\bhata\b` "hatası"nı YAKALAMAZ —
// Türkçe ek alır ve `ı` bir kelime karakteridir. Bu yüzden hata sözcükleri
// `\w*` ile yazılır. Aynı sebeple "46 karakter" gibi bir sayı sürüm sanılmasın
// diye sürüm tespiti bilinçli olarak dardır (aşağıda `versionOf`).

'use strict';

const MAX_QUERY_CHARS = 120; // plandaki her sorgunun tavanı
const MAX_SUB_QUERIES = 3;   // ana sorgu + 3 alt = 4
const LLM_TIMEOUT_MS = 2000; // plan madde 2: "tek tur, araçsız, ≤ 2 sn"

const TURKISH_RE = /[çğıöşü]/i;

// Nezaket ve dolgu kalıpları: arama motoru için sinyal taşımaz, bütçe yer.
// Liste KASITLI olarak dar tutulur: "yardım dosyası" gibi anlamlı kullanımları
// silmemek için yalnız kalıp ifadeler (öbeğin tamamı) eşleşir.
const FILLER_PATTERNS = [
  /\blütfen\b/gi,
  /\bplease\b/gi,
  /\bkindly\b/gi,
  /\bacil(en)?\b/gi,
  /\burgent(ly)?\b/gi,
  /\byardım ed(er|in)\s*(misin|misiniz)?\b/gi,
  /\bhelp me\b/gi,
  /\bbana (bir )?yardımcı ol\w*\b/gi,
];
const POLITE_TAIL =
  /\s*[,.!]?\s*(teşekkür(ler| ederim)?|sağ ?ol(un)?|thanks|thank you|cheers)[.!]*\s*$/i;

// ── sinyal kalıpları ────────────────────────────────────────────────────────
// Sıra `intents` dizisinin sırasıdır (determinizm).

// Hata sözcükleri EK ALIR ("hata" → "hatası/hataları"): `\w*` zorunlu.
const ERROR_WORD_RE =
  /\b(error\w*|exception\w*|traceback|stack ?trace\w*|hata\w*|typeerror|referenceerror|syntaxerror|rangeerror|importerror|modulenotfounderror|segmentation fault|panic:)\b/i;
const FRAME_RE = /^\s*at\s+[^\n]{0,120}$/gm;             // yığın izi karesi
// Satır İÇİ yığın izleri: araç çıktıları hatayı tek satırda verebilir
// ("... at renderList (app.js:42:18) at main (app.js:12:3)"). Kalıp DOSYA:satır
// rakamı şart koşar; yoksa "at the moment" gibi düz metin yanlışlıkla silinirdi.
const FRAME_INLINE_RE = /\s+at\s+[^\s(]{0,120}:\d+(?::\d+)?/g;
const FRAME_INLINE_PAREN_RE = /\s+at\s+[^\s(]{0,120}\s*\([^)]{0,120}:\d+(?::\d+)?\)/g;
// Kanonik hata ifadeleri: TEK BAŞINA imzadır. Türkçe cümle kalıbı olmadıkları
// için "alıyorum" gibi sözde-imza üretmezler ve arama motorunda çok güçlüdürler.
const CANONICAL_ERROR_RE =
  /\b(permission denied|no such file or directory|address already in use|connection refused|connection reset|command not found|cannot find module|module not found|is not a function|is not defined|is not a constructor|cannot read propert(?:y|ies) of|undefined is not|null is not|out of memory|EACCES|ENOENT|ECONNREFUSED|EADDRINUSE|EPERM|ETIMEDOUT|segmentation fault)\b/i;
const HEX_RE = /\b0x[0-9a-f]{4,}\b/i;
// Tırnaklı hata mesajı: AYNI tırnak ailesiyle eşleşmeli. Tek bir "tırnak
// karakteri" sınıfı kullanmak yanlıştı: `44'te` içindeki kesme işareti açılış
// sanılıp imza, bir sonraki ÇİFT tırnağa kadar olan çöp dilim oluyordu
// ("te contextBridge hatası alıyorum:"). Düz kesme işareti ayrıca sözcük
// içinde geçebildiği için yalnız boşluk/sınır komşuluğunda kabul edilir.
const QUOTED_RES = [
  /"([^"\n]{8,120})"/,
  /“([^”\n]{8,120})”/,
  /‘([^’\n]{8,120})’/,
  /(?:^|[\s([{<])\s*'([^'\n]{8,120})'\s*(?=$|[\s)\]}>.,;:!?])/,
];
const FILE_RE = /\b[\w.-]+\.(js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|cs|php|swift|dart|sh)\b(:|\s|$)/i;
// Noktalı sürüm: "1.2", "v2.0.1" (plan madde 1).
const VERSION_DOTTED_RE = /\b(v?\d+\.\d+(?:\.\d+)?)\b/;
// Ürün adı + ÇIPLAK ana sürüm: "Electron 44", "Node 20", "React v19".
// İki basamak (ya da `v` öneki) şartı, "Bölüm 4" gibi sıradan sayıları eler.
const VERSION_PRODUCT_RE = /\b([A-Za-z][A-Za-z0-9.+#-]{1,30})\s+v?(\d{2,3}|v\d{1,3})\b/;
const VERSION_WORD_RE = /\b(sürüm\w*|version\w*|uyumluluk)\b/i;
const COMPARE_RE = /\s+(?:vs\.?|versus|yerine|instead of|farkı|farkları|arasındaki fark|karşılaştır)\s+/i;
const DOCS_RE = /\b(doküman(tasyon)?|belge(leme)?|docs?|documentation|api referans\w*|kılavuz|guide|readme)\b/i;
const REPO_RE = /\b(github|gitlab|repo(sitory)?|kütüphane|library|paket|package|npm|pip|cargo|modül|module)\b/i;
const ACADEMIC_RE = /\b(arxiv|makale|paper|tez|thesis|literatür|literature|dergi|journal|study|çalışma)\b/i;
const SITE_RE = /\bsite:\s*([a-z0-9.-]+)/i;

/** tidy — silinen parçaların bıraktığı noktalama artıklarını temizler. */
function tidy(s) {
  return String(s || '')
    .replace(/\s+([,.;:!?])/g, '$1')       // boşluk + noktalama
    .replace(/^[\s,.;:!?]+/, '')            // baştaki artık
    .replace(/[\s,.;:!?]+$/, '')            // sondaki artık (", !" dâhil)
    .replace(/\s+/g, ' ')
    .trim();
}

/** clean — sorguyu arama motoruna uygun hâle getirir; bilgi ATMAZ, gürültü atar. */
function clean(input) {
  let s = String(input == null ? '' : input);
  s = s.replace(/```[\s\S]*?```/g, ' '); // gömülü kod bloğu: tek satıra sığmaz
  s = s.replace(FRAME_RE, ' ');          // "at fn (file:1:2)" kareleri aramada işe yaramaz
  s = s.replace(FRAME_INLINE_PAREN_RE, ' ').replace(FRAME_INLINE_RE, ' ');
  s = s.replace(POLITE_TAIL, ' ');
  for (const re of FILLER_PATTERNS) s = s.replace(re, ' ');
  return tidy(s);
}

/** detectLanguage — Türkçe'ye özgü karakter varsa 'tr', yoksa 'en'. */
function detectLanguage(s) {
  return TURKISH_RE.test(String(s || '')) ? 'tr' : 'en';
}

/**
 * versionOf — sorgudaki sürüm sabiti.
 * Noktalı sürüm her yerde geçerlidir; çıplak sayı YALNIZ ürün adına bitişikse
 * sürüm sayılır ("Electron 44" evet, "Bölüm 4"/"3 sonuç" hayır).
 */
function versionOf(s) {
  const q = String(s || '');
  const dotted = VERSION_DOTTED_RE.exec(q);
  if (dotted) return dotted[1];
  const prod = VERSION_PRODUCT_RE.exec(q);
  if (prod) return `${prod[1]} ${prod[2]}`;
  return '';
}

/** detectIntents — sabit sırada, tekrarsız niyet listesi (determinizm). */
function detectIntents(s) {
  const q = String(s || '');
  const out = [];
  // Kanonik ifadeler ("permission denied") ve satır içi yığın izleri de hata
  // sinyalidir: niyet listesine girmeseler, imza çıkarılsa bile alt sorgu
  // üretilmezdi.
  if (ERROR_WORD_RE.test(q) || CANONICAL_ERROR_RE.test(q) || HEX_RE.test(q) || FRAME_RE.test(q) || FRAME_INLINE_RE.test(q) || FILE_RE.test(q)) out.push('error');
  if (versionOf(q) || VERSION_WORD_RE.test(q)) out.push('version');
  if (COMPARE_RE.test(q)) out.push('compare');
  if (SITE_RE.test(q)) out.push('site');
  if (DOCS_RE.test(q)) out.push('docs');
  if (REPO_RE.test(q)) out.push('repo');
  if (ACADEMIC_RE.test(q)) out.push('academic');
  return out;
}

/**
 * errorSignature — aramada aranabilir hata imzası.
 *
 * Neden gerekli: yığın izi ("at renderList (app.js:42:18)") arama motoru için
 * anlamsızdır; aranabilir olan HATA METNİdir ve tam ifade olarak ("...")
 * aranmalıdır ki eşleşme korunsun.
 *
 * Neden DAR: "hatası alıyorum" gibi cümle parçaları da `: ` sonrasına düşer.
 * Onları imza saymak aramayı anlamsızlaştırır ("alıyorum" aranmaz). Bu yüzden
 * yalnız GÜÇLÜ kalıplar kabul edilir: CamelCase hata tipi (`TypeError: …`,
 * `panic:`) ya da iki nokta ile açıkça ayrılmış mesaj.
 */
function errorSignature(s) {
  const q = String(s || '');
  // Tırnaklı mesaj ilk tercihtir: kullanıcı onu zaten "tam ifade" olarak
  // işaretlemiştir ve motor tırnaklı öbeği tek parça arar.
  for (const re of QUOTED_RES) {
    const m = re.exec(q);
    if (m && m[1] && m[1].trim()) return m[1].trim();
  }
  const m = /(?:[A-Z][a-zA-Z]*(?:Error|Exception)|panic:)\s*:?\s*([^\n;]{8,140})/.exec(q)
    || /\b(?:error\w*|exception\w*|hata\w*)\s*:\s*([^\n;]{8,140})/i.exec(q);
  if (m) {
    const rest = tidy(m[1].split(/\s{2,}|[,;]|\bama\b|\bbut\b|\bçünkü\b|\bbecause\b/i)[0]);
    // Cümle parçası koruması: teknik bir işaret yoksa imza değildir.
    if (rest.length >= 8 && /[A-Z_"'()[\].:-]|\d/.test(rest)) return rest;
  }
  // Kanonik ifade SON çaredir (CamelCase mesajı ondan daha bilgilidir): kendisi
  // zaten aranabilir bir terimdir, bu yüzden tırnaklanınca çok güçlüdür.
  const can = CANONICAL_ERROR_RE.exec(q);
  return can ? tidy(can[0]) : '';
}

/** coreOf — alt sorgu kurarken imzayı ve hedefleme sözcüğünü tekrar etmemek için. */
function coreOf(s, language, stripRe) {
  let core = String(s || '');
  const sig = errorSignature(core);
  if (sig) core = core.replace(sig, ' ');
  if (stripRe) core = core.replace(stripRe, ' ');
  core = tidy(core);
  return core || (language === 'tr' ? 'hata çözümü' : 'error fix');
}

function clip(s) {
  const t = tidy(s);
  return t.length <= MAX_QUERY_CHARS ? t : tidy(t.slice(0, MAX_QUERY_CHARS));
}

/**
 * plan — deterministik sorgu planı. Saf fonksiyon: saat/ağ/rastgelelik yok.
 */
function plan(query, opts = {}) {
  const raw = String(query == null ? '' : query).trim();
  const cleaned = clean(raw);
  if (!cleaned) {
    return { rewritten: '', subQueries: [], intents: [], language: 'en', empty: true };
  }
  const language = detectLanguage(cleaned);
  const intents = detectIntents(cleaned);
  const rewritten = clip(cleaned);

  const subs = [];
  const add = (candidate) => {
    const t = clip(candidate);
    if (!t || subs.length >= MAX_SUB_QUERIES) return;
    const key = t.toLowerCase();
    if (key === rewritten.toLowerCase()) return;
    if (subs.some((x) => x.toLowerCase() === key)) return;
    subs.push(t);
  };

  const sig = intents.includes('error') ? errorSignature(cleaned) : '';
  const ver = versionOf(cleaned);
  const site = (SITE_RE.exec(cleaned) || [])[1] || '';

  // 1) Hata imzası: TIRNAKLI tam ifade. Motor bunu tek öbek sanar, sıralamayı
  //    doğru yapar (tırnaksız hata metni kelimelere dağılır ve kaybolur).
  if (sig) add(`"${sig}"`);
  // 2) Hata + sürüm: ikisi birlikte aranınca "hangi sürümde kırıldı" sorusu
  //    ayrı bir sonuç kümesi verir.
  if (sig && ver) add(`"${sig}" ${ver}`);
  // 3) Sürüm: hata imzası yoksa doğrudan uyumluluk bilgisi aranır. Ürün adı
  //    varsa ("Electron 44") kısa sorgu kurulur; yoksa temizlenmiş sorgu temel
  //    alınır (kırpma sorgunun başını korur, bilgi kaybı olmaz).
  if (!sig && ver) {
    add(`${ver} ${language === 'tr' ? 'sürüm uyumluluk' : 'version compatibility'}`);
  } else if (!sig && !ver && VERSION_WORD_RE.test(cleaned)) {
    add(`${coreOf(cleaned, language)} ${language === 'tr' ? 'sürüm uyumluluk' : 'version compatibility'}`);
  }
  // 4) Kaynak türü hedeflemesi (Scira'nın "kaynak türü" fikri): sorgunun işaret
  //    ettiği tür neyse ona yönlendirilir; en fazla BİR tanesi eklenir.
  //    Hedefleme sözcüğü gövdeden ÇIKARILIR (aksi hâlde "site:github.com … github"
  //    gibi kendini tekrar eden sorgu çıkar).
  if (site) {
    const rest = coreOf(cleaned, language, SITE_RE);
    add(`${rest} site:${site}`);
  } else if (intents.includes('docs')) {
    add(`${coreOf(cleaned, language, DOCS_RE)} ${language === 'tr' ? 'dokümantasyon' : 'documentation'}`);
  } else if (intents.includes('academic')) {
    add(`site:arxiv.org ${coreOf(cleaned, language, ACADEMIC_RE)}`);
  } else if (intents.includes('repo')) {
    add(`site:github.com ${coreOf(cleaned, language, REPO_RE)}`);
  }
  // 5) Karşılaştırma: "A vs B" iki tarafı AYIRIR — tek sorguda iki taraf
  //    birbirini bastırır, ayrı sorguda her iki taraf da kendi sonuçlarını getirir.
  if (intents.includes('compare')) {
    const m = COMPARE_RE.exec(cleaned);
    if (m) {
      const a = tidy(cleaned.slice(0, m.index));
      const b = tidy(cleaned.slice(m.index + m[0].length).split(/[,;.]|\bbut\b|\bama\b/i)[0]);
      if (a && b) add(`${a} vs ${b}`);
    }
  }

  return { rewritten, subQueries: subs, intents, language, empty: false };
}

// ── İsteğe bağlı LLM yolu ───────────────────────────────────────────────────

/**
 * parseLlmPlan — model çıktısını DOĞRULAR. Model güvenilmez girdidir:
 *   • JSON dizi ya da satır satır metin kabul edilir,
 *   • her öğe boş olamaz, ≤120 karakter olmalı,
 *   • **URL uydurma reddedilir** (model `http(s)://` yazarsa öğe atılır;
 *     zaten ağ katmanı ayrıca `safeHttpUrl`+SSRF'den geçirir),
 *   • en çok 3 öğe alınır; kalanı atılır.
 */
function parseLlmPlan(text) {
  let items = [];
  if (Array.isArray(text)) {
    // Çağıran model METNİ yerine zaten ayrıştırılmış bir dizi de verebilir.
    // Bunu metne çevirmek tek elemanlı dev sorgu üretirdi ("ek bir,ek iki,ek uc").
    items = text.map((x) => (typeof x === 'string' ? x : (x && (x.query || x.q)) || ''));
  } else {
    const s = String(text == null ? '' : text).trim();
    if (!s) return [];
    if (s.startsWith('[')) {
      try {
        const arr = JSON.parse(s);
        if (Array.isArray(arr)) items = arr.map((x) => (typeof x === 'string' ? x : (x && (x.query || x.q)) || ''));
      } catch { items = []; }
    }
    if (!items.length) {
      items = s
        .replace(/^```[a-z]*|```$/gi, '')
        .split(/\r?\n|^\s*[-*\d.]+\s*/gm)
        .map((x) => String(x || '').trim());
    }
  }
  const out = [];
  for (const it of items) {
    if (/^https?:\/\//i.test(it)) continue;           // uydurulmuş URL: kabul edilmez
    const t = clip(it.replace(/^["']|["']$/g, ''));
    if (!t) continue;
    if (out.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
    out.push(t);
    if (out.length >= MAX_SUB_QUERIES) break;
  }
  return out;
}

/** withTimeout — süre dolunca reddeder; asılı kalan LLM turu aramayı bekletmesin. */
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('plan zaman aşımı')), ms);
    Promise.resolve(promise).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

/**
 * planWithLlm — heuristik planın ÜSTÜNE model önerilerini ekler.
 * Hata/zaman aşımı/geçersiz çıktı durumunda heuristik plan AYNEN döner
 * (`fallback:true`); arama akışı hiçbir durumda bloklanmaz.
 */
async function planWithLlm(query, opts = {}) {
  const base = plan(query, opts);
  if (base.empty || typeof opts.llm !== 'function') return base;
  const budget = Math.max(200, Math.min(LLM_TIMEOUT_MS, Number(opts.llmTimeoutMs) || LLM_TIMEOUT_MS));
  try {
    const raw = await withTimeout(opts.llm({ query: base.rewritten, heuristics: base }), budget);
    const extra = parseLlmPlan(raw);
    const subQueries = base.subQueries.slice();
    for (const q of extra) {
      if (subQueries.length >= MAX_SUB_QUERIES) break;
      if (subQueries.some((x) => x.toLowerCase() === q.toLowerCase())) continue;
      if (q.toLowerCase() === base.rewritten.toLowerCase()) continue;
      subQueries.push(q);
    }
    return { ...base, subQueries, llm: extra.length > 0 };
  } catch {
    return { ...base, fallback: true };
  }
}

/** queriesOf — plan + ana sorguyu tek listede verir (en çok 4, tekrarsız). */
function queriesOf(queryOrPlan, opts = {}) {
  const p = queryOrPlan && typeof queryOrPlan === 'object' && !Array.isArray(queryOrPlan)
    ? queryOrPlan
    : plan(queryOrPlan, opts);
  if (p.empty) return [];
  const out = [p.rewritten];
  for (const q of p.subQueries || []) {
    if (out.length >= MAX_SUB_QUERIES + 1) break;
    if (!q || out.some((x) => x.toLowerCase() === String(q).toLowerCase())) continue;
    out.push(q);
  }
  return out;
}

module.exports = {
  plan,
  planWithLlm,
  parseLlmPlan,
  queriesOf,
  clean,
  tidy,
  detectIntents,
  detectLanguage,
  errorSignature,
  versionOf,
  clip,
  MAX_QUERY_CHARS,
  MAX_SUB_QUERIES,
  LLM_TIMEOUT_MS,
};
