// reMona — SAĞLAYICI UYUM MATRİSİ (C12, saf katman, TEK KARAR NOKTASI).
//
// NEDEN: Üç bağlantı türü (B09: yerel · kendi anahtarı · reMona hesabı) ve
// uygulamanın konuştuğu üç tel protokolü (openai-chat · anthropic-messages ·
// responses) her yeteneği aynı sunmaz. Yeteneksiz bir modele araç şeması ya
// da görsel göndermek isteği bozar; desteği BİLİNMEYEN bir uçta ise sessizce
// "vardır" varsaymak yanlış sonucu gizler. Bu modül beş yeteneği
// (akış · araç · iptal · görsel · kota) tek sözlükte toplar:
//
//   full    → yetenek var, istek geçer
//   partial → yetenek var ama sınırlı (kayıt/model daraltabilir); geçer, görünür
//   none    → yetenek YOK; istek REDDEDİLİR (sessiz sağlayıcı/model geçişi yok)
//   unknown → uç/kayıt bildirmiyor; İSTEK REDDEDİLİR (açık "en iyi çaba"
//             onayı olmadan) — "bilmiyorum" asla "var" sayılmaz
//
// Kayıt sırası (ilk tanımlı olan kazanır; model yalnız DARALTABİLİR):
//   1. `provider.compat` / `provider.capabilities` açık bildirimi
//   2. bağlantı türü varsayılanı (preset/platform/kind)
//   3. model kaydı: `toolCall`, `vision`, `mset.inputs.image`, `protocol`
//   4. hiçbiri yoksa `unknown`
//
// `matrix()` 3 tür × 5 yetenek tablosunu (ve protokol tablosunu) döner;
// `check({provider, model, need})` → { ok, missing, unknown, degraded, ... }.
// Çağıranlar (gateway seçim kapısı, CLI, denetim) kendi kuralını YAZMAZ.
'use strict';

const KINDS = ['local', 'own-key', 'account'];
const CAPABILITIES = ['stream', 'tools', 'cancel', 'vision', 'quota'];
const PROTOCOLS = ['openai-chat', 'anthropic-messages', 'responses'];
const STATUSES = ['full', 'partial', 'none', 'unknown'];

const KIND_LABELS = {
  local: 'yerel model',
  'own-key': 'kendi anahtarı',
  account: 'reMona hesabı',
};

const CAPABILITY_LABELS = {
  stream: 'akış',
  tools: 'araç',
  cancel: 'iptal',
  vision: 'görsel',
  quota: 'kota',
};

const PROTOCOL_LABELS = {
  'openai-chat': 'OpenAI Chat Completions',
  'anthropic-messages': 'Anthropic Messages',
  responses: 'OpenAI Responses',
};

// Bağlantı türü varsayılanları. Bu hücreler TÜRÜN beyanıdır; kayıt/model
// ayrıntısı `resolveCell` içinde daraltılır. Kota yokluğu `none`dir ve
// "sıfır" DEĞİLDİR: arayüz "kota bildirilmiyor" yazar.
const KIND_DEFAULTS = Object.freeze({
  local: Object.freeze({
    stream: { status: 'full', reason: 'SSE akışı /v1/chat/completions üzerinden aktarılır' },
    tools: { status: 'full', reason: 'araç döngüsü istemcide koşar; model toolCall:false derse kapanır' },
    cancel: { status: 'full', reason: 'istemci abort edince üst istek soketi kapanır' },
    vision: { status: 'partial', reason: 'yerel kayıt görseli varsayılan açar; model vision:false derse reddedilir' },
    quota: { status: 'none', reason: 'yerel uç kullanım/kota penceresi bildirmez — yokluk "sıfır" sayılmaz' },
  }),
  'own-key': Object.freeze({
    stream: { status: 'full', reason: 'SSE akışı protokole göre aktarılır/çevrilir' },
    tools: { status: 'full', reason: 'protokol araç çağrısını tanımlar; model toolCall:false derse kapanır' },
    cancel: { status: 'full', reason: 'istemci abort edince üst istek soketi kapanır' },
    vision: { status: 'partial', reason: 'uç/metası görseli bildirir; model vision:false derse reddedilir' },
    quota: { status: 'partial', reason: 'yanıt usage alanı taşırsa kullanım görünür; kota penceresi yok — sıfır sayılmaz' },
  }),
  account: Object.freeze({
    stream: { status: 'full', reason: 'mağaza /v1 akışı protokole göre çevrilir' },
    tools: { status: 'full', reason: 'mağaza /v1/models toolCall metası yayınlar; false ise kapanır' },
    cancel: { status: 'full', reason: 'istemci abort edince üst istek soketi kapanır' },
    vision: { status: 'full', reason: 'mağaza /v1/models görsel metası yayınlar; false ise reddedilir' },
    quota: { status: 'full', reason: '/v1/account kullanım pencereleri görünür' },
  }),
});

// Tel protokollerinin bilinen sınırları (belge: docs/SAGLAYICI-UYUMLULUGU.md).
// Protokol tablosu bir "uç bildirimi" değil, protokol sözleşmesidir; uç yine
// kendi kaydıyla daraltabilir.
const PROTOCOL_CELLS = Object.freeze({
  'openai-chat': Object.freeze({
    stream: { status: 'full', reason: 'text/event-stream deltaları birebir aktarılır' },
    tools: { status: 'full', reason: 'tools + tool_calls; döngü istemcide kurulur' },
    cancel: { status: 'full', reason: 'istemci abort → soket kapanır' },
    vision: { status: 'full', reason: 'image_url içerik parçası' },
    quota: { status: 'partial', reason: 'usage yalnız uç gönderirse görünür; standart kota penceresi yok' },
  }),
  'anthropic-messages': Object.freeze({
    stream: { status: 'full', reason: 'message_start/content_block_delta/message_stop olayları çevrilir' },
    tools: { status: 'partial', reason: 'sohbet geçidi tools alanını Messages gövdesine çevirmez; coder döngüsü kendi isteğini kurar' },
    cancel: { status: 'full', reason: 'istemci abort → soket kapanır' },
    vision: { status: 'partial', reason: 'yalnız base64 data URL görsel çevrilir; uzak http(s) görsel URL\'si sessizce düşer' },
    quota: { status: 'partial', reason: 'usage message_start/message_delta içinde; kota penceresi yok' },
  }),
  responses: Object.freeze({
    stream: { status: 'full', reason: 'response.* olayları chat deltalarına çevrilir' },
    tools: { status: 'full', reason: 'function_call + function_call_output; döngü istemcide kurulur' },
    cancel: { status: 'full', reason: 'istemci abort → soket kapanır' },
    vision: { status: 'none', reason: 'uygulama Responses adaptörü görsel parçası taşımaz (zen hattı) — görsel isteği reddedilir' },
    quota: { status: 'partial', reason: 'usage response.completed içinde; kota penceresi yok' },
  }),
});

function labelOfCap(cap) {
  return CAPABILITY_LABELS[cap] || String(cap || '?');
}

function labelOfKind(kind) {
  return KIND_LABELS[kind] || String(kind || 'bilinmiyor');
}

// statusOf — kayıttaki açık bildirimi duruma çevirir (boolean kısayolu dahil).
function statusOf(v) {
  if (v === true) return 'full';
  if (v === false) return 'none';
  if (typeof v !== 'string') return '';
  const s = v.trim().toLowerCase();
  if (STATUSES.indexOf(s) >= 0) return s;
  if (s === 'yes' || s === 'var' || s === 'supported' || s === 'destekliyor') return 'full';
  if (s === 'no' || s === 'yok' || s === 'desteklemiyor') return 'none';
  return '';
}

// kindOf — kaydın B09 bağlantı türü. Ön ayar/platform önce gelir; tanınmayan
// ama tel protokolü bilinen kayıt "kendi anahtarı" sayılır (BYOK biçimi).
function kindOf(provider) {
  if (!provider || typeof provider !== 'object') return '';
  const preset = String(provider.preset || '').trim().toLowerCase();
  if (preset === 'local') return 'local';
  if (provider.platform === true || preset === 'remona-platform') return 'account';
  if (preset === 'custom' || preset === 'custom-messages') return 'own-key';
  if (provider.kind === 'openai' || provider.kind === 'anthropic') return 'own-key';
  return '';
}

function modelRecord(provider, model) {
  if (model && typeof model === 'object') return model;
  const id = String(model || '').trim();
  if (!id) return null;
  const list = Array.isArray(provider && provider.models) ? provider.models : [];
  return list.find((m) => m && String(m.id || '').trim() === id) || null;
}

// protocolOf — modelin yerli protokolü kayıt türünden ÖNCE gelir (aynı
// sağlayıcıda model başına protokol değişebilir; model-caps ile aynı kural).
function protocolOf(provider, model) {
  const rec = modelRecord(provider, model);
  const own = rec && ['chat', 'responses', 'anthropic'].indexOf(rec.protocol) >= 0 ? rec.protocol : '';
  if (own === 'anthropic') return 'anthropic-messages';
  if (own === 'responses') return 'responses';
  if (own === 'chat') return 'openai-chat';
  if (provider && provider.kind === 'anthropic') return 'anthropic-messages';
  if (provider && (provider.kind === 'openai' || kindOf(provider))) return 'openai-chat';
  return '';
}

// declaredCell — provider.compat / provider.capabilities içinden açık bildirim.
function declaredCell(provider, cap) {
  if (!provider || typeof provider !== 'object') return null;
  for (const src of [provider.compat, provider.capabilities]) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    const status = statusOf(src[cap]);
    if (status) {
      return {
        status,
        reason: String(src[cap + '_reason'] || ('sağlayıcı kaydı açıkça bildirdi: ' + status)),
      };
    }
  }
  return null;
}

function quotaFeedOf(provider, kind) {
  if (provider && provider.compat && typeof provider.compat === 'object') {
    const feed = String(provider.compat.feed || provider.compat.quota_feed || '').trim().toLowerCase();
    if (feed === 'account' || feed === 'usage' || feed === 'none' || feed === 'unknown') return feed;
  }
  if (kind === 'account') return 'account';
  if (kind === 'own-key') return 'usage';
  if (kind === 'local') return 'none';
  return 'unknown';
}

// resolveCell — tek yeteneğin durumu. Model yalnız DARALTIR; açık sağlayıcı
// bildirimi tür varsayılanını ezer.
function resolveCell(provider, model, cap) {
  const baseKind = kindOf(provider);
  let cell = declaredCell(provider, cap);
  if (!cell && baseKind && KIND_DEFAULTS[baseKind] && KIND_DEFAULTS[baseKind][cap]) {
    cell = KIND_DEFAULTS[baseKind][cap];
  }
  if (!cell) {
    cell = { status: 'unknown', reason: 'sağlayıcı türü/ön ayarı tanınmıyor — yetenek bildirilmedi' };
  }

  // Görsel: sağlayıcı kaydı kapalıysa hiçbir model bunu açamaz.
  if (cap === 'vision' && provider && provider.vision === false) {
    cell = { status: 'none', reason: 'sağlayıcı kaydı görseli kapalı (vision:false)' };
  }

  const rec = modelRecord(provider, model);
  if (rec) {
    if (cap === 'tools') {
      if (rec.toolCall === false) {
        cell = { status: 'none', reason: 'model araç çağrısı bildirmiyor (toolCall:false)' };
      } else if (rec.toolCall === true && cell.status === 'unknown') {
        cell = { status: 'full', reason: 'model araç çağrısını bildiriyor (toolCall:true)' };
      }
    }
    if (cap === 'vision') {
      const inputs = rec.mset && rec.mset.inputs;
      if (inputs && inputs.image === false) {
        cell = { status: 'none', reason: 'model ayarı görsel girdiyi kapattı (mset.inputs.image:false)' };
      } else if (rec.capabilities && rec.capabilities.vision === false) {
        cell = { status: 'none', reason: 'model kaydı görseli kapalı (capabilities.vision:false)' };
      } else if (rec.vision === false) {
        cell = { status: 'none', reason: 'model kaydı görseli kapalı (vision:false)' };
      } else if (rec.vision === true && cell.status === 'unknown') {
        cell = { status: 'full', reason: 'model kaydı görseli bildiriyor (vision:true)' };
      } else if (inputs && inputs.image === true && cell.status === 'unknown') {
        cell = { status: 'full', reason: 'model ayarı görsel girdiyi açtı (mset.inputs.image:true)' };
      }
    }
  }

  // Tel protokolü tavanı: adapter'ın taşıyamadığı yetenek "var" sayılmaz.
  // Yalnız DARALTIR (protokol none → none, partial → full/partial'ı partial
  // yapar); hiçbir hücreyi genişletmez. `quota` dışarıda: hesap feed'i
  // (/v1/account) protokolün usage alanından bağımsızdır.
  const proto = cap === 'quota' ? '' : protocolOf(provider, model);
  const pcell = proto && PROTOCOL_CELLS[proto] ? PROTOCOL_CELLS[proto][cap] : null;
  if (pcell) {
    if (pcell.status === 'none') {
      cell = { status: 'none', reason: pcell.reason };
    } else if (pcell.status === 'partial' && (cell.status === 'full' || cell.status === 'partial')) {
      cell = {
        status: 'partial',
        reason: pcell.reason + (cell.status === 'partial' && cell.reason ? ' — ' + cell.reason : ''),
      };
    }
  }

  if (STATUSES.indexOf(cell.status) < 0) {
    return { status: 'unknown', reason: 'tanınmayan yetenek durumu: ' + String(cell.status) };
  }
  return { status: cell.status, reason: String(cell.reason || '') };
}

// describe — bir kaydın (isteğe bağlı modelin) beş yeteneği. CLI ve
// publicProvider bu görünümü okur; ikinci bir kural kopyası yoktur.
function describe(provider, model) {
  const kind = kindOf(provider);
  const protocol = protocolOf(provider, model);
  const cells = {};
  for (const cap of CAPABILITIES) cells[cap] = resolveCell(provider, model, cap);
  return {
    kind,
    kindLabel: labelOfKind(kind),
    protocol,
    protocolLabel: PROTOCOL_LABELS[protocol] || '',
    quotaFeed: quotaFeedOf(provider, kind),
    cells,
  };
}

// matrix — TAM tablo: 3 bağlantı türü × 5 yetenek + 3 protokol × 5 yetenek.
// Her hücrede durum ve gerekçe vardır; boş hücre üretilmez.
function matrix() {
  const table = {};
  for (const kind of KINDS) {
    table[kind] = {};
    for (const cap of CAPABILITIES) {
      const cell = KIND_DEFAULTS[kind][cap];
      table[kind][cap] = { status: cell.status, reason: cell.reason };
    }
  }
  const protocolTable = {};
  for (const proto of PROTOCOLS) {
    protocolTable[proto] = {};
    for (const cap of CAPABILITIES) {
      const cell = PROTOCOL_CELLS[proto][cap];
      protocolTable[proto][cap] = { status: cell.status, reason: cell.reason };
    }
  }
  return {
    version: 1,
    kinds: KINDS.slice(),
    capabilities: CAPABILITIES.slice(),
    protocols: PROTOCOLS.slice(),
    statuses: STATUSES.slice(),
    labels: {
      kinds: { ...KIND_LABELS },
      capabilities: { ...CAPABILITY_LABELS },
      protocols: { ...PROTOCOL_LABELS },
    },
    table,
    protocolTable,
  };
}

// normalizeNeed — dizi | metin | { yetenek: boolean } → yetenek adları.
function normalizeNeed(need) {
  const out = [];
  const push = (name) => {
    const n = String(name || '').trim();
    if (n && out.indexOf(n) < 0) out.push(n);
  };
  if (typeof need === 'string') push(need);
  else if (Array.isArray(need)) for (const n of need) push(n);
  else if (need && typeof need === 'object') {
    for (const [k, v] of Object.entries(need)) if (v === true) push(k);
  }
  return out;
}

function listCellText(cells, caps, statuses) {
  return caps.map((cap) => {
    const why = cells[cap] && cells[cap].reason ? ' — ' + cells[cap].reason : '';
    return labelOfCap(cap) + ' (' + (statuses[cap] || 'unknown') + ')';
  }).join('; ');
}

// check — isteğin gerektirdiği yetenekler seçili sağlayıcı/modelde var mı?
//
// Döner: { ok, missing, unknown, degraded, statuses, reasons, reason,
//          code, bestEffort }
//   missing  → status 'none'  → HER ZAMAN ret
//   unknown  → status 'unknown' → bestEffort açıkça true değilse ret
//   degraded → status 'partial' → ret DEĞİL (destek var, sınırı görünür)
//
// Ret gerekçesi kullanıcıya döner; `code` her rette 'capability_missing'tir.
// Sessiz geçiş YOKTUR: bu fonksiyon yalnız karar verir, çağıran başka
// sağlayıcı denemez.
function check({ provider, model, need, bestEffort = false, requireFull = [] } = {}) {
  const wanted = normalizeNeed(need);
  const full = normalizeNeed(requireFull);
  const view = describe(provider, model);
  const statuses = {};
  const reasons = {};
  const missing = [];
  const unknown = [];
  const degraded = [];
  for (const cap of wanted) {
    const cell = Object.prototype.hasOwnProperty.call(view.cells, cap)
      ? view.cells[cap]
      : { status: 'unknown', reason: 'bilinmeyen yetenek adı: ' + cap };
    statuses[cap] = cell.status;
    reasons[cap] = cell.reason || '';
    // Bu yol için TAM destek şartı (ör. sohbet geçidi tools'u taşımıyor):
    // partial, o yolda "yok" sayılır — sessiz düşme yerine açık ret.
    if (cell.status === 'partial' && full.indexOf(cap) >= 0) {
      missing.push(cap);
      reasons[cap] = (cell.reason || '') + ' — bu yolda tam destek gerekir';
    } else if (cell.status === 'none') missing.push(cap);
    else if (cell.status === 'unknown') unknown.push(cap);
    else if (cell.status === 'partial') degraded.push(cap);
  }
  const ok = missing.length === 0 && (unknown.length === 0 || bestEffort === true);
  let reason = '';
  if (!ok) {
    const parts = [];
    if (missing.length) parts.push('desteklenmiyor: ' + listCellText(view.cells, missing, statuses));
    if (unknown.length) parts.push('bilinmiyor: ' + listCellText(view.cells, unknown, statuses));
    reason = parts.join(' · ') + ' — sessiz sağlayıcı/model geçişi yapılmadı';
  }
  return {
    ok,
    code: ok ? '' : 'capability_missing',
    missing,
    unknown,
    degraded,
    statuses,
    reasons,
    reason,
    bestEffort: bestEffort === true,
    kind: view.kind,
    protocol: view.protocol,
    quotaFeed: view.quotaFeed,
  };
}

// hasImageParts — istek gövdesinde görsel var mı? Üç protokolün de parça
// biçimleri tanınır; tanınmayan biçim sessizce "görsel yok" sayılmaz, gövdeyi
// çağıran kendi protokolünde kurar (gateway aynı üç biçimi konuşur).
function hasImageParts(body) {
  if (!body || typeof body !== 'object') return false;
  if (Array.isArray(body.images) && body.images.length) return true;
  if (Array.isArray(body.attachments)) {
    for (const a of body.attachments) {
      if (!a || typeof a !== 'object') continue;
      const mime = String(a.mime || a.mimeType || a.type || '');
      if (/^image\//i.test(mime) || String(a.kind || '').toLowerCase() === 'image') return true;
    }
  }
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  for (const m of msgs) {
    const content = m && m.content;
    if (!Array.isArray(content)) continue;
    for (const p of content) {
      if (!p || typeof p !== 'object') continue;
      const type = String(p.type || '');
      if (type === 'image_url' || type === 'image' || type === 'input_image') return true;
      if (p.image_url || p.image || p.input_image) return true;
    }
  }
  return false;
}

// deriveNeeds — istek gövdesinden GEREKLİ yetenekler. `extra` ajan/arama gibi
// çağıranın zaten bildiği zorunlu yetenekleri ekler. Kota hiçbir isteğin
// ön koşulu değildir: yokluğu görünürlükte kalır, isteği kilitlemez.
function deriveNeeds(body, extra = {}) {
  const needs = {};
  const src = body && typeof body === 'object' ? body : {};
  const ex = extra && typeof extra === 'object' ? extra : {};
  const stream = ex.stream === true || src.stream === true;
  if (stream) {
    needs.stream = true;
    needs.cancel = true;
  }
  if (ex.tools === true) needs.tools = true;
  else if (Array.isArray(src.tools) && src.tools.length) needs.tools = true;
  else if (src.tool_choice !== undefined && src.tool_choice !== null) needs.tools = true;
  if (ex.cancel === true) needs.cancel = true;
  if (ex.vision === true || hasImageParts(src)) needs.vision = true;
  return needs;
}

module.exports = {
  KINDS,
  CAPABILITIES,
  PROTOCOLS,
  STATUSES,
  KIND_LABELS,
  CAPABILITY_LABELS,
  PROTOCOL_LABELS,
  KIND_DEFAULTS,
  PROTOCOL_CELLS,
  kindOf,
  protocolOf,
  quotaFeedOf,
  describe,
  matrix,
  check,
  deriveNeeds,
  hasImageParts,
  normalizeNeed,
};
