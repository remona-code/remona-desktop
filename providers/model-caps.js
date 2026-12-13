// reMona — ETKİN MODEL SINIRLARI (ANA SÜREÇ, saf katman, TEK KARAR NOKTASI).
//
// Tavan TEK yerde çözülür ve önceliği veridir:
//   1. kullanıcı (mset.maxOut)                   — elle yazılan değer her şeyi ezer,
//   2. kural (optionSpecs.maxOutputTokens.max)   — modelin belgelenmiş tavanı,
//   3. uç metası (rec.maxOutput)                 — /v1/models ne diyorsa,
//   4. hiçbiri → null                            — uç kendi varsayılanını uygular.
//
// `defaultLevel` de buradadır: modelin kendi varsayılan efor seviyesi.
// Boş = "Otomatik" hiçbir efor alanı göndermez.
'use strict';

const modelRules = require('./model-rules');

// Protokol tavanları: adaptörlerin kendi sabitleriyle AYNI olmak zorunda
// (Messages.js MAX_MAX_TOKENS, responses.js MAX_OUTPUT_TOKENS). Birini
// değiştiren ötekini de değiştirir; kapı (check:modelcaps) ikisini karşılaştırır.
const PROTOCOL_CAP = Object.freeze({
  'anthropic-messages': 64000,
  'openai-responses': 64000,
  'openai-chat-completions': 2000000,
});

const MIN_TOKENS = 256;

function recordFor(provider, model) {
  const id = String(model || '').trim();
  const list = Array.isArray(provider && provider.models) ? provider.models : [];
  return list.find((m) => m && String(m.id || '').trim() === id) || null;
}

// apiTypeOf — kural katmanıyla AYNI protokol çıkarımı. Ücretsiz hatta modelin
// kayıtlı yerli protokolü (chat/responses/Messages) açık alandan önce gelir:
// aynı sağlayıcı içinde model başına protokol değişebiliyor.
function apiTypeOf(provider, model) {
  const rec = recordFor(provider, model);
  const own = rec && ['chat', 'responses', 'anthropic'].includes(rec.protocol) ? rec.protocol : '';
  if (own === 'anthropic') return 'anthropic-messages';
  if (own === 'responses') return 'openai-responses';
  if (own === 'chat') return 'openai-chat-completions';
  // Sağlayıcı TÜRÜ kural katmanının görmediği bir alandır: `kind: "Messages"`
  // kayıtta açık `apiType` değildir ve taban adres `/api/Messages` içermeyebilir
  // (api.Messages.com). Ajan döngüsü protokolü bu alandan çözdüğü için
  // (agent.js: provider.kind) burada da önce o okunur.
  if (provider && provider.kind === 'anthropic') return 'anthropic-messages';
  return modelRules.apiTypeFor(provider);
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= MIN_TOKENS ? Math.round(n) : 0;
}

// outputCeiling — { max, source, protocol } ya da null.
//   source: 'user' | 'rule' | 'endpoint'
// Tavan protokole göre KIRPILIR: kullanıcı 128K yazsa da Messages isteği
// 64000'i aşmaz (uç aşan değeri 400 ile reddediyor).
function outputCeiling(provider, model) {
  const rec = recordFor(provider, model);
  const ms = (rec && rec.mset) || {};
  const protocol = apiTypeOf(provider, model);
  const cap = PROTOCOL_CAP[protocol] || PROTOCOL_CAP['openai-chat-completions'];
  const spec = modelRules.resolveModelSpec(provider, String(model || ''));

  const candidates = [
    ['user', num(ms.maxOut)],
    ['rule', num(modelRules.maxOutputTokensOf(spec))],
    ['endpoint', num(rec && rec.maxOutput)],
  ];
  for (const [source, value] of candidates) {
    if (!value) continue;
    const max = Math.min(value, cap);
    if (max < MIN_TOKENS) continue;
    return { max, source, protocol };
  }
  return null;
}

// defaultLevel — modelin varsayılan efor seviyesi (küçük harf). Boş = yok.
// Kural ilan edilen seviyeler dışındaki bir varsayılan SESSİZCE kullanılmaz:
// uç o seviyeyi tanımıyorsa 400 riski doğar.
function defaultLevel(provider, model) {
  const rec = recordFor(provider, model);
  const ms = (rec && rec.mset) || {};
  const raw = String(ms.defaultLevel || '').trim().toLowerCase().slice(0, 24);
  if (!raw) return '';
  const spec = modelRules.resolveModelSpec(provider, String(model || ''));
  const levels = modelRules.effortValues(spec);
  // Kural seviye ilan etmiyorsa (null = "uç yayınlamıyor") engellemeyiz:
  // kullanıcı kendi modeli için bilinçli yazmıştır.
  if (levels.length && !levels.includes(raw)) return '';
  return raw;
}

// userMaxTokens — YALNIZ kullanıcının elle yazdığı tavan (0 = yok).
// Üç adaptör de istek gövdesini ayrı kurduğu için (chat `max_tokens`,
// responses `max_output_tokens`, Messages `max_tokens`) sayı tek yerden
// okunur, alan adını çağıran yazar.
function userMaxTokens(provider, model) {
  const ceiling = outputCeiling(provider, model);
  return ceiling && ceiling.source === 'user' ? ceiling.max : 0;
}

// applyToChatBody — chat.completions gövdesine tavanı yazar. Yalnız KULLANICI
// kaynaklı değer yazılır: kural/meta tavanı bir üst sınırdır, kendiliğinden
// istek alanına dönüşmez (uç varsayılanını değiştirmek davranış değişikliği
// olurdu). Dönüş: yazıldı mı.
function applyToChatBody(body, provider, model) {
  if (!body || typeof body !== 'object') return false;
  if (apiTypeOf(provider, model) !== 'openai-chat-completions') return false;
  // Gövde zaten bir tavan taşıyorsa (çağıran bilinçli yazdıysa) dokunmayız.
  if (Number(body.max_tokens) > 0 || Number(body.max_completion_tokens) > 0) return false;
  const max = userMaxTokens(provider, model);
  if (!max) return false;
  body.max_tokens = max;
  return true;
}

module.exports = {
  PROTOCOL_CAP,
  MIN_TOKENS,
  apiTypeOf,
  outputCeiling,
  userMaxTokens,
  defaultLevel,
  applyToChatBody,
};
