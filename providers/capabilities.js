// reMona — model yetenek bayrakları (ANA SÜREÇ, saf katman).
//
// NEDEN: reMona modelin NE YAPABİLDİĞİNİ bilmeden araç şeması gönderiyordu.
// `toolCall === false` olan bir modele 20 araç şeması göndermek isteği
// bozuyor (bazı uçlar 400 veriyor), görsel desteklemeyen modele ek göndermek
// ise sessizce yok sayılıyordu. İkisi de modelin hatası gibi görünüyordu.
//
// SÖZLEŞME (üç durumlu — "bilmiyorum" DİYE BİR ŞEY VAR):
//   true  → yetenek VAR, istemci kısıtlamaz
//   false → yetenek YOK, istemci kapıyı kapatır
//   null  → uç yayınlamıyor; İSTEMCİ KARAR VERMEZ (bugünkü davranış korunur)
//
// `null` bilinçli olarak "yok" DEĞİLDİR: bilinmeyen bir uçta araçları
// kapatmak, çalışan bir kurulumu bozmak olurdu.
//
// Kaynak sırası (ilk tanımlı olan kazanır):
//   1. `model.capabilities` nesnesi        (kanonik, en açık bildirim)
//   2. model düzeyi bayraklar              (toolCall / vision / reasoning / ctx)
//   3. MODEL KURALI                        (providers/model-rules.js çözümü:
//      `supportsToolCall`, `inputFormat.supportsImage`, `contextWindow`,
//      `optionSpecs.reasoningLevel.values`) — reMona declarative yetenek
//      katmanı. Elle yazılmış kural burada devreye girer; arayüz ayarları
//      (`mset`) ana süreçte `manual-provider-model` kuralına dönüştüğü için
//      aynı kanaldan okunur.
//   4. sağlayıcı varsayılanı               (opts.providerDefaults)
//   5. null                                (bilinmiyor)

'use strict';

const FLAGS = ['tools', 'vision', 'fim', 'context', 'reasoning', 'pdf', 'video'];

function bool(v) {
  return typeof v === 'boolean' ? v : null;
}

function pick(...vals) {
  for (const v of vals) {
    const b = bool(v);
    if (b !== null) return b;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

// normalizeCapabilities — model kaydını kanonik yetenek nesnesine çevirir.
//
// Döner: { tools, vision, fim, pdf, video, reasoning: boolean|null, context }
//   context sayıdır (token), diğerleri üç durumlu bayrak.
//
// `ruleSpec` üçüncü kaynaktır (KURAL) ve VERİLMESE de (eski çağrılar, testler)
// davranış öncekiyle aynıdır — bu, katmanın geriye dönük güvencesidir.
function normalizeCapabilities(model, providerDefaults, ruleSpec) {
  const m = model && typeof model === 'object' ? model : {};
  const c = (m.capabilities && typeof m.capabilities === 'object' && !Array.isArray(m.capabilities))
    ? m.capabilities : {};
  const d = (providerDefaults && typeof providerDefaults === 'object') ? providerDefaults : {};
  const r = (ruleSpec && typeof ruleSpec === 'object') ? ruleSpec : {};
  const rc = (r.properties && typeof r.properties === 'object') ? r.properties : {};
  const rf = (rc.inputFormat && typeof rc.inputFormat === 'object') ? rc.inputFormat : {};
  const no = (r.optionSpecs && typeof r.optionSpecs === 'object') ? r.optionSpecs : {};

  // tools: `capabilities.tools` → `toolCall` → kural → sağlayıcı varsayılanı.
  // `toolCall:false` coder koşusunu zaten engelliyor (store.js); burada aynı
  // bilgi İSTEM tarafında da okunur — iki tüketici tek kaynak.
  const tools = pick(c.tools, c.toolCall, m.toolCall, rc.supportsToolCall, d.tools, d.toolCall);
  const vision = pick(c.vision, m.vision, rf.supportsImage, d.vision);
  const fim = pick(c.fim, m.fim, d.fim);
  const pdf = pick(c.pdf, m.pdf, rf.supportsPdf, d.pdf);
  const video = pick(c.video, m.video, rf.supportsVideo, d.video);
  // reasoning: kural YALNIZ seviye ilan ettiyse "var" der (levels boşsa susar:
  // "efor yok" demek değildir, bilgi yoktur).
  const reasoning = pick(c.reasoning, m.reasoning, ruleReasoning(no), d.reasoning);

  // context: sayı (token). 0/negatif anlamsız → null.
  let context = null;
  for (const v of [c.context, m.ctx, m.context, rc.contextWindow, d.context]) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 1024) { context = Math.round(n); break; }
  }

  return {
    tools: bool(tools),
    vision: bool(vision),
    fim: bool(fim),
    pdf: bool(pdf),
    video: bool(video),
    context,
    reasoning: bool(reasoning),
  };
}

// ruleReasoning — kuralın `reasoningLevel.values` dizisi boş değilse true,
// aksi hâlde null (bilgi yok). reMona `reasoning` bir seviye listesidir;
// bizde bayrağa indirgenir çünkü bu modülün tüketicisi yalnız "düşünür mü".
function ruleReasoning(optionSpecs) {
  const lv = optionSpecs && typeof optionSpecs === 'object' ? optionSpecs.reasoningLevel : null;
  if (!lv || typeof lv !== 'object') return null;
  // BOŞ liste "düşünmez" DEMEK DEĞİLDİR: uç hiçbir seviye ilan etmemiştir ve
  // menü kısıtlanmaz (bkz. model-rules.js `effortOptionSupported` sözleşmesi).
  // Burada false dönmek, susan bir kuralı "reasoning yok" diye okumak olurdu.
  if (!Array.isArray(lv.values)) return null;
  return lv.values.length > 0 ? true : null;
}

// toolsAllowed — araç şeması gönderilsin mi? null → EVET (bilinmiyor, kısıtlama yok).
function toolsAllowed(caps) {
  return !(caps && caps.tools === false);
}

// acceptsImages — görsel ek kabul edilir mi? null → EVET.
function acceptsImages(caps) {
  return !(caps && caps.vision === false);
}

// capabilitiesText — sistem istemine girecek tek satır. Yalnız KISITLAR yazılır;
// her şey serbestse boş döner (istem şişmez).
function capabilitiesText(caps) {
  if (!caps) return '';
  const lines = [];
  if (caps.tools === false) {
    lines.push('- Bu model ARAÇ ÇAĞIRAMAZ: araç şeması gönderilmedi. Yapılacak işi düz metin olarak, adım adım ve tam komutlarıyla anlat; "yaptım/çalıştırdım" deme.');
  }
  if (caps.vision === false) {
    lines.push('- Bu model GÖRSEL OKUYAMAZ: ek/görsel gönderilmez. Görsel içerik gerekiyorsa kullanıcıdan yazılı tarif iste.');
  }
  if (caps.pdf === false) {
    lines.push('- Bu model PDF okuyamaz: PDF içeriğini metne çevirip gönder.');
  }
  if (caps.reasoning === false) {
    lines.push('- Bu model "düşünme" turu üretmez; uzun iç muhakeme bekleme, doğrudan sonuca git.');
  }
  if (caps.context) {
    lines.push(`- Bağlam penceresi ~${Math.round(caps.context / 1000)}k token: uzun dosyaları parça parça oku.`);
  }
  return lines.join('\n');
}

// capabilityChips — model seçicide gösterilecek rozetler (yalnız KISITLAR ve
// olumlu özel yetenekler). Boş dizi → rozet yok.
function capabilityChips(caps) {
  if (!caps) return [];
  const out = [];
  if (caps.tools === false) out.push({ kind: 'no-tools', label: 'araç yok' });
  if (caps.vision === false) out.push({ kind: 'no-vision', label: 'görsel yok' });
  if (caps.vision === true) out.push({ kind: 'vision', label: 'görsel' });
  if (caps.fim === true) out.push({ kind: 'fim', label: 'FIM' });
  if (caps.reasoning === true) out.push({ kind: 'reasoning', label: 'düşünür' });
  if (caps.pdf === true) out.push({ kind: 'pdf', label: 'PDF' });
  return out;
}

module.exports = {
  FLAGS,
  normalizeCapabilities,
  ruleReasoning,
  toolsAllowed,
  acceptsImages,
  capabilitiesText,
  capabilityChips,
};
