// reMona — SIR REDAKSİYONU (TEK uygulama).
//
// Neden tek modül: günlük (logger.js) ve redakte destek paketi
// (providers/support-bundle.js) aynı sırları farklı kurallarla maskelerse iki
// kural zamanla ayrışır ve biri sızdırır. Burada iki kural yok: metin ve nesne
// redaksiyonu aynı desen ailesinden gelir.
//
// İLKE: şüphede maskele. Sır olmayanı yanlış maskelemek yalnız bir günlük
// satırını bozar; sırrı kaçırmak geri alınamaz. Buna karşın sıradan metin
// korunur: `sk-learn`, `task-123`, `Bearer token` gibi dizeler kısa/desen dışı
// olduğu için DEĞİŞMEZ.
//
// Bağımlılıksızdır (yalnız JS yerleşikleri) — CLI, testler ve Electron'suz
// denetimler aynı dosyayı yükler.
'use strict';

const MASK = '[MASKED]';

// Sır ADI taşıyan alanlar (metin içi `ad: değer` ve nesne anahtarı için ortak).
// `key` bilerek YOK: `key: değer` not defteri satırı olabilir; sır alanlarının
// adları burada açıkça sayılır.
const SENSITIVE_KEY_RE = /^(?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|authorization|auth|token|secret|client[_-]?secret|password|passwd|pwd|customsearchkey|private[_-]?key|session[_-]?key|oauth)$/i;

const FIELD_KEY = 'api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|passwd|pwd|customsearchkey|private[_-]?key|session[_-]?key';

// `ad: değer`, `ad=değer`, `"ad": "değer"`. Değer tırnaklıysa boşluk
// taşıyabilir; tırnaksızsa boşluğa kadar okunur. `[MASKED]` ve `Bearer`
// değerleri ATLANIR: önceki bir kural zaten maskelemiştir, sayaç şişmesin.
// Kapanış tırnağı AYRI yakalanır: JSON günlüğünde `"token": "…"` biçiminde
// anahtardan sonra tırnak gelir. Tırnak korunur, değer maskelenir.
const FIELD_RE = new RegExp(
  '\\b(' + FIELD_KEY + ')\\b(["\']?)(\\s*[:=]\\s*)'
  + '(?:"([^"\\r\\n]{3,})"|\'([^\'\\r\\n]{3,})\'|([^\\s"\',;]{3,}))',
  'gi'
);

// Bilinen sır biçimleri. Desenler KASITLI olarak dardır: kısa/ilgisiz dizeleri
// (sk-learn, monkey, risk-averse) maskelemek günlüğü okunamaz yapardı.
const PATTERNS = [
  // Sağlayıcı zarfları: `enc:v1:<base64>` (OS kasasının şifreli değeri).
  { re: /\benc:v1:[A-Za-z0-9+/_=-]{4,}/g, to: 'enc:v1:' + MASK },
  // OpenAI/Anthropic benzeri anahtarlar: bilinen önekler + uzun rastgele gövde.
  { re: /\bsk-(?:ant|proj|live|test|rmn|or|svc|sentinel)-[A-Za-z0-9_-]{4,}/gi, to: 'sk-' + MASK },
  { re: /\bsk-[A-Za-z0-9]{20,}\b/g, to: 'sk-' + MASK },
  // Diğer yaygın sağlayıcı biçimleri.
  { re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, to: 'ghp_' + MASK },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, to: 'xox-' + MASK },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, to: MASK },
  { re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, to: MASK },
  { re: /\bsk_live_[A-Za-z0-9]{10,}\b/g, to: 'sk_live_' + MASK },
  // URL içine gömülü parola: https://kullanıcı:parola@host
  { re: /\b(https?:\/\/[^\s/:@]+):[^\s/@]+@/gi, to: '$1:' + MASK + '@' },
];

function bump(stats, n) {
  if (!stats || typeof stats !== 'object') return;
  stats.redactions = (Number(stats.redactions) || 0) + (Number(n) || 1);
}

function createStats() {
  return { redactions: 0 };
}

// redactText — günlüğe/pakete giden HER serbest metin buradan geçer.
// `stats` verilirse eşleşme sayısı oraya eklenir (paketin `redactions` alanı).
function redactText(value, stats) {
  let out = String(value == null ? '' : value);
  if (!out) return out;

  // Özel anahtar blokları: çok satırlıdır, diğer desenlerden ÖNCE alınır.
  out = out.replace(/-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----[\s\S]*?-----END \1PRIVATE KEY-----/g, (m) => {
    if (m.includes(MASK)) return m;
    bump(stats);
    return '-----BEGIN PRIVATE KEY-----' + MASK + '-----END PRIVATE KEY-----';
  });

  // Authorization başlığı: değerin TAMAMI (Bearer/Basic/Token …) maskelenir.
  out = out.replace(/\b(authorization)\b\s*[:=]\s*[^\r\n]+/gi, (m, key) => {
    if (m.includes(MASK)) return m;
    bump(stats);
    return key + ': ' + MASK;
  });

  // `ad: değer` / `ad=değer` alanları.
  out = out.replace(FIELD_RE, (m, key, quote, sep, dq, sq, bare) => {
    const val = dq !== undefined ? dq : (sq !== undefined ? sq : bare);
    if (!val || val.includes(MASK)) return m;
    // `token: Bearer …` / `token: Basic …`: şema kelimesi tek başına sır
    // değildir; jetonu bir sonraki Bearer kuralı maskeler.
    if (/^(?:Bearer|Basic)$/i.test(val)) return m;
    bump(stats);
    return key + quote + sep + MASK;
  });

  // Bearer jetonu (Authorization başlığı dışında da geçebilir).
  out = out.replace(/\bBearer\s+([A-Za-z0-9._~+/=-]{8,})/gi, (m, tok) => {
    if (tok.includes(MASK)) return m;
    bump(stats);
    return 'Bearer ' + MASK;
  });

  for (const p of PATTERNS) {
    out = out.replace(p.re, (m, ...groups) => {
      if (m.includes(MASK)) return m;
      bump(stats);
      // `$1` taşıyan desenler (URL kimlik bilgisi) için grup korunur.
      if (p.to.indexOf('$1') >= 0 && groups.length && typeof groups[0] === 'string') {
        return p.to.replace('$1', groups[0]);
      }
      return p.to;
    });
  }

  return out;
}

// redactDeep — nesne/ağaç redaksiyonu (destek paketinin config ve sağlayıcı
// envanteri). Sır ADI taşıyan anahtarın değeri ne olursa olsun maskelenir:
// `apiKey` bir nesne/array olsa bile pakete içeriği girmez.
function redactDeep(input, stats) {
  const seen = new WeakSet();
  function walk(v, depth) {
    if (depth > 8) return MASK;
    if (typeof v === 'string') return redactText(v, stats);
    if (v == null || typeof v !== 'object') return v;
    if (seen.has(v)) return MASK;
    seen.add(v);
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    const out = {};
    for (const k of Object.keys(v)) {
      const val = v[k];
      if (SENSITIVE_KEY_RE.test(k)) {
        if (val === '' || val == null) out[k] = val;
        else {
          bump(stats);
          out[k] = MASK;
        }
        continue;
      }
      out[k] = walk(val, depth + 1);
    }
    return out;
  }
  return walk(input, 0);
}

module.exports = {
  MASK,
  SENSITIVE_KEY_RE,
  createStats,
  redactText,
  redactDeep,
};
