// reMona — ajan profilleri (ANA SÜREÇ, saf katman).
//
// NEDEN: bugün iki ayrı eksen var — izin modu (plan/ask/build/full) ve ön ayar
// araç kümesi (presets.js). Kullanıcı "kod yazan ajan", "yalnız soran ajan",
// "en dar ajan" arasında geçiş yapmak istiyor ama mod seçimi bunu tek başına
// anlatmıyor: `build` ile `ask` arasındaki fark araç kümesi değil, onay
// davranışı.
//
// Profil, üçünü TEK kayıtta birleştirir:
//   { id, name, model, tools, mcp, mode }
// ve hem ARAÇ ŞEMASINI hem SİSTEM İSTEMİNDEKİ araç bölümünü birlikte belirler
// (ikisi ayrı yerlerden hesaplanınca modele "yapamayacağı" araç anlatılıyordu).
//
// Kural: profil, modun izin sınırını GENİŞLETEMEZ. `tools` yalnız daraltır;
// mod kapısı (presets.toolAllowedInMode) son sözü söyler.

'use strict';

const presets = require('./presets');

// Yerleşik üç profil. `tools: null` = modun tüm araçları.
const BUILTIN = [
  {
    id: 'write',
    name: 'Yaz',
    // Kod yazan ajan: dosya araçları var, kabuk yok (build sözleşmesi).
    mode: 'build',
    model: null,
    tools: null,
    mcp: true,
    description: 'Dosyaları düzenler ve yazar; kabuk komutu çalıştırmaz.',
  },
  {
    id: 'ask',
    name: 'Sor',
    // Değişiklikten önce soran ajan: tüm araçlar, yazma onaya düşer.
    mode: 'ask',
    model: null,
    tools: null,
    mcp: true,
    description: 'Tüm araçlar açık; her yazma ve kabuk komutu onay ister.',
  },
  {
    id: 'minimal',
    name: 'Minimal',
    // En dar ajan: yalnız okuma. MCP kapalı, kabuk yok, yazma yok.
    mode: 'plan',
    model: null,
    tools: ['read_file', 'glob', 'grep', 'list_dir', 'todo', 'question', 'diagnostics'],
    mcp: false,
    description: 'Yalnız okur; dosya değiştirmez, kabuk koşmaz, MCP kullanmaz.',
  },
];

const DEFAULT_ID = 'write';

// ── temel erişim ────────────────────────────────────────────────────────────

function cloneProfile(p) {
  return {
    id: String(p.id),
    name: String(p.name || p.id),
    mode: String(p.mode || 'plan'),
    model: p.model ? String(p.model) : null,
    tools: Array.isArray(p.tools) ? p.tools.slice() : null,
    mcp: p.mcp !== false,
    description: String(p.description || ''),
  };
}

// list — yerleşik profillerin kopyaları (çağıran değiştiremez).
function list() {
  return BUILTIN.map(cloneProfile);
}

// byId — kimlikle profil; bilinmeyen kimlik null (sessizce başka profile
// düşmek, kullanıcının seçtiği kısıtı gizlice kaldırmak olurdu).
function byId(id) {
  const key = String(id == null ? '' : id).trim().toLowerCase();
  const hit = BUILTIN.find((p) => p.id === key);
  return hit ? cloneProfile(hit) : null;
}

// resolve — kimlik → profil; boş/bilinmeyen kimlikte varsayılan.
function resolve(id) {
  return byId(id) || byId(DEFAULT_ID);
}

// ids — UI listesi için sıralı kimlikler.
function ids() {
  return BUILTIN.map((p) => p.id);
}

// ── normalizasyon (kayıtlı/kullanıcı profili) ───────────────────────────────

// normalize — dışarıdan gelen ham profili güvenli kayda çevirir.
// Kural: bilinmeyen mod `plan`a düşer (dar taraf), `tools` listesi mod kapısına
// göre SÜZÜLÜR, `mcp` yalnız açıkça `true` ise açılır.
function normalize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = presets.normalizeMode(src.mode);
  const allowed = new Set(presets.toolsForMode(mode));
  let tools = null;
  if (Array.isArray(src.tools)) {
    const seen = new Set();
    tools = [];
    for (const t of src.tools) {
      const name = String(t == null ? '' : t);
      if (!name || seen.has(name)) continue;
      // Mod kapısı izin vermiyorsa profil onu diriltemez.
      if (name.startsWith('mcp__')) continue;
      if (!allowed.has(name)) continue;
      seen.add(name);
      tools.push(name);
    }
  }
  return {
    id: String(src.id || DEFAULT_ID),
    name: String(src.name || src.id || DEFAULT_ID),
    mode,
    model: src.model ? String(src.model) : null,
    tools,
    mcp: src.mcp === true,
    description: String(src.description || ''),
  };
}

// ── araç kümesi ─────────────────────────────────────────────────────────────

// toolNames — profilin NİHAİ araç listesi.
//
// Sıra: modun araçları → profilin `tools` daraltması → MCP süzgeci.
// `mcp: false` iken `mcp__*` araçları düşer. `question` her profilde kalır:
// ajan yön kararı için kullanıcıya sorabilmeli (yalnız sorar, değiştirmez).
function toolNames(profile, opts) {
  const p = profile && typeof profile === 'object'
    ? { ...normalize(profile), ...profile, mode: presets.normalizeMode(profile.mode) }
    : resolve();
  const extra = opts && Array.isArray(opts.extraTools) ? opts.extraTools : [];
  const all = presets.toolsForMode(p.mode);

  let names = all;
  if (Array.isArray(p.tools)) names = names.filter((t) => p.tools.includes(t));
  // Modda olmayan ama çağıranın eklediği MCP araçları.
  for (const t of extra) if (!names.includes(t)) names.push(t);

  if (p.mcp === false) names = names.filter((t) => !String(t).startsWith('mcp__'));
  if (!names.includes('question') && all.includes('question')) names.push('question');
  return names;
}

// isToolAllowed — tek araç kapısı.
function isToolAllowed(profile, tool) {
  return toolNames(profile).includes(String(tool == null ? '' : tool));
}

// resolveModel — profilin modeli varsa o, yoksa sohbet modeli.
function resolveModel(profile, chatModel) {
  const p = profile && typeof profile === 'object' ? profile : {};
  if (p.model) return String(p.model);
  return chatModel ? String(chatModel) : '';
}

// ── sistem istemi bölümü ────────────────────────────────────────────────────

// systemSection — sistem istemine eklenecek Türkçe blok. ARAÇ listesiyle
// AYNI kaynaktan üretilir; modele çalıştıramayacağı araç anlatılmaz.
// Boş metin dönerse isteme hiçbir şey eklenmez.
function systemSection(profile) {
  const p = profile && typeof profile === 'object' ? profile : resolve();
  const name = String(p.name || p.id || 'varsayılan');
  const names = toolNames(p);
  const writes = names.filter((t) => presets.WRITE_CORE.includes(t));
  const shell = names.includes('bash');
  const bits = [];

  bits.push('## Ajan profili: ' + name);
  if (p.description) bits.push(p.description);
  bits.push('Kullanılabilir araçlar (' + names.length + '): ' + names.join(', ') + '.');
  // Kısıtları AÇIKÇA yaz: modelin "keşfetme" turu bütçe yakar.
  const limits = [];
  if (!writes.length) limits.push('dosya değiştirme YOK');
  if (!shell) limits.push('kabuk komutu YOK');
  if (p.mcp === false) limits.push('MCP araçları kapalı');
  if (limits.length) {
    bits.push('Bu profilde ' + limits.join('; ') + '. Bu işler gerekiyorsa kullanıcıdan profili değiştirmesini isteyin; araç uydurmayın.');
  }
  return bits.join('\n');
}

// ── UI ──────────────────────────────────────────────────────────────────────

// describe — seçici satırları: { id, name, mode, description, toolCount, mcp }.
function describe() {
  return list().map((p) => ({
    id: p.id,
    name: p.name,
    mode: p.mode,
    description: p.description,
    toolCount: toolNames(p).length,
    mcp: p.mcp !== false,
  }));
}

// modeLabel — profilin izin modunun insan etiketi (UI ikinci satırı).
const MODE_LABELS = {
  plan: 'Yalnız plan',
  ask: 'Değişiklikten önce sor',
  build: 'Otomatik düzenle',
  full: 'Full access',
};

function modeLabel(mode) {
  return MODE_LABELS[presets.normalizeMode(mode)] || MODE_LABELS.plan;
}

module.exports = {
  BUILTIN,
  DEFAULT_ID,
  MODE_LABELS,
  list,
  byId,
  resolve,
  ids,
  normalize,
  toolNames,
  isToolAllowed,
  resolveModel,
  systemSection,
  describe,
  modeLabel,
};
