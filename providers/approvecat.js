// reMona — onay kategorisi bazlı otomatik onay (ANA SÜREÇ, saf katman).
//
// NEDEN: bugün her `ask` kararı tek tek kart açar. Uzun bir oturumda kullanıcı
// aynı kategoriyi (ör. yalnız düzenlemeler) onlarca kez onaylar. Bu modül
// kategori başına TEK bir anahtar tanımlar; anahtar açıkken o kategorideki
// `ask` kararı sorulmadan geçer.
//
// SINIR (bilinçli): buradaki hiçbir kural GÜVENLİK kapılarını kapatmaz.
//   · DENY kuralları her zaman kazanır (deny → deny).
//   · Hassas dosya hedefi (`sensitiveTarget`) her modda onaya bağlı kalır.
//   · Plan modunda yazan kategoriler zaten reddedilir; burada da ask kalır.
//
// Modül saftır: dosya/ağ/Electron yok. Karar girdisi çağırandan gelir.

'use strict';

// Kategoriler — kullanıcıya görünen üç başlık (V9).
const CATEGORIES = ['edits', 'terminal', 'mcp'];

const LABELS = {
  edits: 'Düzenlemeler',
  terminal: 'Terminal',
  mcp: 'MCP sunucuları',
};

const DESCRIPTIONS = {
  edits: 'Dosya yazma, düzenleme, yama, diyagram ve görsel üretimi onay sormadan çalışır.',
  terminal: 'Kabuk komutları onay sormadan çalışır (tehlikeli komut listesi yine reddeder).',
  mcp: 'MCP araç çağrıları onay sormadan çalışır (okuma/gözlem araçları zaten sormaz).',
};

// Araç → kategori. Listeler permission.js'teki kaynak listeleriyle aynı
// ailedendir; orada değişirse burada da değişmeli (kapı bunu denetler).
const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'patch', 'generate_image', 'diagram']);
const TERMINAL_TOOLS = new Set(['bash', 'shell']);

// MCP araçları `mcp__sunucu__araç` biçiminde gelir.
const MCP_PREFIX = /^mcp__/;

// ── ayar ────────────────────────────────────────────────────────────────────

// normalizeSettings — eksik/bozuk ayarı üç anahtarlı güvenli nesneye çevirir.
// Varsayılan KAPALI: otomatik onay yalnız açıkça `true` ile açılır.
function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of CATEGORIES) out[key] = src[key] === true;
  return out;
}

// enabledCount — kaç kategori açık (UI rozeti ve kapı için).
function enabledCount(settings) {
  const s = normalizeSettings(settings);
  return CATEGORIES.filter((key) => s[key]).length;
}

// describe — UI satırları: { key, label, description, enabled }.
function describe(settings) {
  const s = normalizeSettings(settings);
  return CATEGORIES.map((key) => ({
    key,
    label: LABELS[key],
    description: DESCRIPTIONS[key],
    enabled: s[key] === true,
  }));
}

// ── kategori çözümleme ──────────────────────────────────────────────────────

// categoryForTool — aracın kategorisi; hiçbirine girmiyorsa null.
// Sıra önemli: MCP öneki her şeyden önce gelir (bir MCP aracı `patch`
// çağırsa bile kategori mcp'dir, edits değil).
function categoryForTool(tool) {
  const name = String(tool == null ? '' : tool);
  if (!name) return null;
  if (MCP_PREFIX.test(name)) return 'mcp';
  if (TERMINAL_TOOLS.has(name)) return 'terminal';
  if (EDIT_TOOLS.has(name)) return 'edits';
  return null;
}

// ── karar ───────────────────────────────────────────────────────────────────

// autoApprove — izin motorunun kararını kategori ayarıyla süz.
//
// Girdi:
//   { tool, effect, denyRules, sensitive, mode, settings }
//     effect    : izin motorundan gelen 'allow' | 'ask' | 'deny'
//     denyRules : eşleşen DENY kuralları (dolu ise dokunulmaz)
//     sensitive : hassas hedef metni (boş değilse dokunulmaz)
//     mode      : 'plan' | 'ask' | 'build' | 'full'
// Döner: { effect, category, auto, reason }
//   via: kararın KAYNAĞI — 'rule' (kural motoru/kesin karar) ya da 'category'
//   (kategori otomatik onayı). Guardian yalnız `via:'category'` olanı denetler;
//   kullanıcının açık `allow`/`deny` kararı ikinci bir göze sorulmaz.
function autoApprove(input) {
  const src = input && typeof input === 'object' ? input : {};
  const effect = String(src.effect || 'ask');
  const category = categoryForTool(src.tool);
  const mode = String(src.mode || 'ask');
  const settings = normalizeSettings(src.settings);

  // `allow` ve `deny` zaten kesindir: kategori onları değiştirmez.
  if (effect === 'allow') return { effect, category, auto: false, via: 'rule', reason: 'zaten izinli' };
  if (effect === 'deny') return { effect, category, auto: false, via: 'rule', reason: 'ret kararı' };

  if (!category) return { effect: 'ask', category: null, auto: false, via: 'rule', reason: 'kategori yok' };
  if (!settings[category]) return { effect: 'ask', category, auto: false, via: 'rule', reason: 'kategori kapalı' };

  // DENY kuralları her zaman kazanır (kategori açık olsa bile).
  if (Array.isArray(src.denyRules) && src.denyRules.length) {
    return { effect: 'ask', category, auto: false, via: 'rule', reason: 'ret kuralı eşleşti' };
  }

  // Hassas dosya kapısı: her izin modunda kullanıcı onayına bağlıdır.
  const sensitive = String(src.sensitive == null ? '' : src.sensitive);
  if (sensitive) return { effect: 'ask', category, auto: false, via: 'rule', reason: 'hassas dosya: ' + sensitive };

  // Plan modu yazan kategoriyi çalıştırmaz: araç kapısı reddeder, burada da
  // otomatik onay verilmez (iki katman aynı şeyi söylesin).
  if (mode === 'plan' && category === 'edits') {
    return { effect: 'ask', category, auto: false, via: 'rule', reason: 'plan modunda düzenleme' };
  }

  return { effect: 'allow', category, auto: true, via: 'category', reason: 'kategori otomatik onayı: ' + LABELS[category] };
}

// ── ayar yüzeyi ─────────────────────────────────────────────────────────────

// SETTINGS_KEY — store'daki ayar anahtarı (tek kaynak).
const SETTINGS_KEY = 'auto_approve';

// toStorePatch — UI'dan gelen anahtar/değer çiftini store yamasına çevirir.
// Yalnız bilinen kategoriler ve yalnız boolean kabul edilir.
function toStorePatch(key, value) {
  if (!CATEGORIES.includes(String(key))) return null;
  if (typeof value !== 'boolean') return null;
  return { [SETTINGS_KEY]: { [key]: value } };
}

module.exports = {
  CATEGORIES,
  LABELS,
  DESCRIPTIONS,
  SETTINGS_KEY,
  EDIT_TOOLS,
  TERMINAL_TOOLS,
  normalizeSettings,
  enabledCount,
  describe,
  categoryForTool,
  autoApprove,
  toStorePatch,
};
