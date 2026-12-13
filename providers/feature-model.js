// reMona — özellik başına model seçimi (ANA SÜREÇ, saf katman).
//
// NEDEN: bugün TEK model her işi yapıyor — sohbet, başlık üretimi, bağlam
// sıkıştırma, alt ajan, commit mesajı. Oysa bunların maliyet/gecikme profili
// çok farklı: başlık üretimi için büyük modeli çağırmak para ve saniye yakar;
// sıkıştırmayı küçük modelle yapmak ise bağlamı bozar. Kullanıcı "sohbet
// modelim X, sıkıştırma Y olsun" diyebilmeli.
//
// SÖZLEŞME:
//   · `featureModels` boş/eksik alan = SOHBET MODELİNİ kullan (geriye uyum:
//     ayar yapılmamış kurulum bugünküyle birebir aynı davranır).
//   · Tanınmayan özellik adı → sohbet modeli (sessizce düşer, hata vermez).
//   · Seçilen model KAYITTA YOKSA (silinmiş/erişilemez) → sohbet modeli;
//     böylece silinmiş bir model kimseyi kilitlemez.
//
// Yan etki YOK — depo erişimi çağıranda.

'use strict';

// FEATURES — sabit liste. Sırası arayüzdeki satır sırasıdır.
const FEATURES = ['chat', 'title', 'compact', 'subagent', 'commit'];

const FEATURE_LABELS = {
  chat: 'Sohbet',
  title: 'Sohbet başlığı',
  compact: 'Bağlam sıkıştırma',
  subagent: 'Alt ajan',
  commit: 'Commit mesajı',
};

const FEATURE_HINTS = {
  chat: 'Ana konuşma ve kod yazma.',
  title: 'Kısa başlık üretimi — küçük/hızlı model yeter.',
  compact: 'Uzun bağlamı özetler — kaliteli model bağlamı korur.',
  subagent: 'Paralel alt ajanların varsayılan modeli.',
  commit: 'Diff\'ten commit mesajı — küçük/hızlı model yeter.',
};

function isFeature(f) {
  return FEATURES.includes(String(f == null ? '' : f).trim().toLowerCase());
}

// normalizeFeatureModels — depodan gelen ham ayarı temizler.
// Yalnız bilinen özellikler, yalnız boş olmayan metin değerleri.
function normalizeFeatureModels(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const f of FEATURES) {
    const v = src[f];
    const s = String(v == null ? '' : v).trim();
    if (s) out[f] = s.slice(0, 200);
  }
  return out;
}

// resolveFeatureModel — bir özellik için kullanılacak model kimliği.
//
// Döner: { feature, model, source: 'feature'|'chat'|'fallback', reason }
//   reason yalnız 'fallback' iken dolu (kullanıcıya gösterilebilir).
function resolveFeatureModel(feature, chatModel, featureModels, opts = {}) {
  const f = String(feature == null ? '' : feature).trim().toLowerCase();
  const chat = String(chatModel == null ? '' : chatModel).trim();
  const map = normalizeFeatureModels(featureModels);

  if (f === 'chat') return { feature: 'chat', model: chat, source: 'chat', reason: '' };
  if (!isFeature(f)) return { feature: f, model: chat, source: 'chat', reason: '' };

  const chosen = map[f];
  if (!chosen) return { feature: f, model: chat, source: 'chat', reason: '' };

  // Model katalogda yok mu? `knownModels` verilmediyse doğrulama yapılmaz
  // (çağıran bilmiyorsa varsayım üretmeyiz).
  const known = Array.isArray(opts.knownModels) ? opts.knownModels : null;
  if (known && !known.includes(chosen)) {
    return {
      feature: f,
      model: chat,
      source: 'fallback',
      reason: `${FEATURE_LABELS[f] || f} için seçilen "${chosen}" artık kullanılamıyor; sohbet modeline dönüldü`,
    };
  }

  return { feature: f, model: chosen, source: 'feature', reason: '' };
}

// featureRows — Ayarlar → Özellik modelleri tablosunun satırları.
// `chatModel` her satırın "boş = sohbet modeli" ipucunu yazmak için.
function featureRows(chatModel, featureModels) {
  const map = normalizeFeatureModels(featureModels);
  return FEATURES.map((f) => ({
    feature: f,
    label: FEATURE_LABELS[f],
    hint: FEATURE_HINTS[f],
    value: map[f] || '',
    inherited: !map[f],
    defaultModel: String(chatModel == null ? '' : chatModel),
  }));
}

// featuresUsing — bir modeli kullanan özellikler (model silinirken uyarmak için).
function featuresUsing(modelId, featureModels) {
  const id = String(modelId == null ? '' : modelId).trim();
  if (!id) return [];
  const map = normalizeFeatureModels(featureModels);
  return FEATURES.filter((f) => map[f] === id);
}

// ── alt ajan model/efor çözümleme (V11) ─────────────────────────────────────

// normalizeEffort — efor adını doğrular. `levels` verilmezse kısıt yok
// (bilinmeyen modelde seviye uydurmayız). Boş ad → null (devral).
function normalizeEffort(raw, levels) {
  const e = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!e) return { effort: null, reason: '' };
  const list = Array.isArray(levels) ? levels.map((x) => String(x).toLowerCase()) : null;
  if (list && list.length && !list.includes(e)) {
    return { effort: null, reason: `efor "${e}" bu modelde yok (geçerli: ${list.join(', ')})` };
  }
  return { effort: e, reason: '' };
}

// resolveSubagentModel — alt ajan koşusunun modeli ve eforu.
//
// Öncelik: profil modeli → Özellik modelleri ("subagent") → sohbet modeli.
// Efor: profil eforu → devral (null). Profilin modeli katalogdan düşmüşse
// koşu ÖLMEZ: yedek zincire inilir ve gerekçe döner (UI gösterebilsin).
//
// Girdi: profile { model, effort }, ctx { chatModel, featureModels,
//        knownModels, effortLevels }
// Döner: { model, source, effort, effortSource, reason }
function resolveSubagentModel(profile, ctx) {
  const p = profile && typeof profile === 'object' ? profile : {};
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const base = resolveFeatureModel('subagent', c.chatModel, c.featureModels, { knownModels: c.knownModels });

  const wanted = String(p.model == null ? '' : p.model).trim();
  const known = Array.isArray(c.knownModels) ? c.knownModels : null;

  let model = base.model;
  let source = base.source;
  let reason = base.reason;

  if (wanted) {
    if (known && !known.includes(wanted)) {
      reason = `profilin modeli "${wanted}" artık kullanılamıyor; ${model ? 'yedek zincire' : 'sohbet modeline'} dönüldü`;
    } else {
      model = wanted;
      source = 'profile';
      reason = '';
    }
  }

  const eff = normalizeEffort(p.effort, c.effortLevels);
  return {
    model,
    source,
    effort: eff.effort,
    effortSource: eff.effort ? 'profile' : 'inherit',
    reason: reason || eff.reason,
  };
}

module.exports = {
  FEATURES,
  FEATURE_LABELS,
  FEATURE_HINTS,
  isFeature,
  normalizeFeatureModels,
  resolveFeatureModel,
  featureRows,
  featuresUsing,
  normalizeEffort,
  resolveSubagentModel,
};
