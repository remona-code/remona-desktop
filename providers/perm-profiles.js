// reMona — adlandırılmış izin profilleri (ANA SÜREÇ, saf katman, TEK KAYNAK).
//
// NEDEN: `profiles.js` ajan profilidir (araç kümesi + model + mod). Buradaki
// izin profili ondan AYRIDIR ve moddan BAĞIMSIZ bir TAVANDIR:
//
//   read      salt okuma          — yazma ve kabuk kapalı
//   edit      proje düzenleme     — çalışma alanında yazma; kabuk kapalı
//   isolated  yalıtılmış çalıştırma — yazma + risk eşikli kabuk
//
// KURAL: etkin profil = kesişim(üstün profili, istenen profil). Alt ajan,
// eklenti ya da model isteği üstün iznini GENİŞLETEMEZ; bilinmeyen/boş kimlik
// en dar profile (`read`) düşer. Modlar (plan/ask/build/full) DEĞİŞMEZ ve
// profil modun izin sınırını genişletemez; profil ayrıca mod TAVANI verir
// (read→plan, edit→build, isolated→tam). Canlı araç kümesini mod belirlediği
// için tavan mod üzerinden uygulanır.
//
// TEK KARAR: masaüstü IPC (`permprofile:decide` / `permprofile:clamp`), CLI
// (`--profile`) ve alt ajan kırpması AYNI `decide`/`clamp` fonksiyonlarını
// çağırır. Ret ve onay istekleri daima profil kimliğini + gerekçeyi taşır:
// "profil: read — yazma kapalı".
'use strict';

const permission = require('./permission');
const cmdparse = require('./cmd-parse');

// ── kimlikler ve sıra ──────────────────────────────────────────────────────
//
// Sıra DAR → GENİŞ'tir (rank büyüdükçe izin artar). Kesişim daima küçük rankı
// seçer; bilinmeyen kimlik `read`e çözülür (fail-closed).
const PROFILE_IDS = ['read', 'edit', 'isolated'];
const PROFILE_RANK = { read: 0, edit: 1, isolated: 2 };

// Mod sırası: plan < build < guarded ≤ ask < full. `ask` "her şey var ama
// değiştiren onaya düşer" olduğu için kabuk taşır; tavan olarak full'ün hemen
// altında sayılır (read/edit tavanında zaten daralır).
const MODE_RANK = { plan: 0, build: 1, guarded: 2, ask: 3, full: 4 };

// ── profil sözleşmeleri ────────────────────────────────────────────────────
//
// Her profil için açık sözleşme: eylem ailesi → etki, yazma kapsamı, kabuk
// eşiği, mod tavanı ve onay gereksinimi. Bu tablo belgedeki (docs/
// IZIN-PROFILLERI.md) sözleşmenin KENDİSİDİR; iki yerde ayrı yazılmaz.
const PROFILES = {
  read: {
    id: 'read',
    label: 'Salt okuma',
    description: 'Yalnız okur; dosya yazmaz, kabuk çalıştırmaz.',
    write: { effect: 'deny', scope: 'none' },
    shell: { effect: 'deny', threshold: null },
    network: { effect: 'allow', scope: 'read-only' },
    secret: { effect: 'ask' },
    other: { effect: 'deny' },
    modeCeiling: 'plan',
    approvals: 'sensitive-only',
  },
  edit: {
    id: 'edit',
    label: 'Proje düzenleme',
    description: 'Seçili projede dosya düzenler; kabuk komutu çalıştırmaz.',
    write: { effect: 'allow', scope: 'workspace' },
    shell: { effect: 'deny', threshold: null },
    network: { effect: 'allow', scope: 'read-only' },
    secret: { effect: 'ask' },
    other: { effect: 'ask' },
    modeCeiling: 'build',
    approvals: 'sensitive-only',
  },
  isolated: {
    id: 'isolated',
    label: 'Yalıtılmış çalıştırma',
    description: 'Çalışma alanında yazar ve risk eşikli kabuk komutu çalıştırır.',
    write: { effect: 'allow', scope: 'workspace' },
    // DİKKAT (dürüst sınır): bu eşik komut SINIFLANDIRMASIDIR; işletim sistemi
    // düzeyinde ağ/dosya yalıtımı sağlamaz (bkz. docs/YETKI-VERI-HARITASI.md
    // §4.1). Yüksek risk her modda reddedilir, tanınmayan komut sorulur.
    shell: { effect: 'allow', threshold: cmdparse.RISK.LOW },
    network: { effect: 'allow', scope: 'command' },
    secret: { effect: 'ask' },
    other: { effect: 'ask' },
    modeCeiling: 'full',
    approvals: 'risk-gated',
  },
};

// ── normalize / çözümleme ──────────────────────────────────────────────────

function profileKey(id) {
  return String(id == null ? '' : id).trim().toLowerCase();
}

function validProfile(id) {
  const k = profileKey(id);
  return Object.prototype.hasOwnProperty.call(PROFILES, k) ? k : '';
}

// resolveProfile — bilinmeyen/boş kimlik EN DAR profile düşer (`read`).
function resolveProfile(id) {
  return validProfile(id) || 'read';
}

// clampProfile — üstün profili ile istenen profilin KESİŞİMİ.
//
// `parentProfile` boşsa üst yoktur (üst düzey seçim): istenen profil aynen
// geçerlidir. Üst VERİLMİŞSE bilinmeyen kimlik `read`e çözülür ve istenen
// profil onu AŞAMAZ. İkisi de boşsa fail-closed: `read`.
function clampProfile(requested, parent) {
  const hasParent = parent != null && profileKey(parent) !== '';
  const hasRequested = requested != null && profileKey(requested) !== '';
  if (!hasParent && !hasRequested) return 'read';
  if (!hasParent) return resolveProfile(requested);
  const p = resolveProfile(parent);
  if (!hasRequested) return p;
  const r = resolveProfile(requested);
  return PROFILE_RANK[r] <= PROFILE_RANK[p] ? r : p;
}

// clampMode — profil tavanına göre modu DARALTIR; asla genişletmez.
// Bilinmeyen mod güvenli tarafa (plan) düşer (permission.normalizeMode).
function clampMode(mode, profile) {
  const p = PROFILES[resolveProfile(profile)];
  const m = permission.normalizeMode(mode);
  return MODE_RANK[m] <= MODE_RANK[p.modeCeiling] ? m : p.modeCeiling;
}

// ── eylem ailesi ───────────────────────────────────────────────────────────

const NETWORK_ACTIONS = new Set(['network', 'web_fetch', 'web_search', 'fetch', 'http', 'https']);
const SECRET_ACTIONS = new Set(['secret', 'secrets', 'sensitive', 'key', 'keys', 'credential', 'credentials']);
const GOV_ACTIONS = new Set(['question', 'todo', 'finish', 'skill', 'design_ref', 'design_preview', 'mcp_tools', 'list_mcp_resources', 'read_mcp_resource', 'codebase']);

// familyOf — aracın/eylemin izin ailesi. Sıra ÖNEMLİ: ağ ve sır aileleri
// okuma listesinden ÖNCE gelir (web_fetch hem okuma hem ağdır; sır okuması
// ayrı karar ister). Tanınmayan eylem `other`dır: profil onu kendiliğinden
// açamaz (read reddeder, edit/isolated onaya düşürür).
function familyOf(action, tool) {
  const a = profileKey(action) || profileKey(tool);
  const t = profileKey(tool);
  if (SECRET_ACTIONS.has(a) || SECRET_ACTIONS.has(t)) return 'secret';
  if (NETWORK_ACTIONS.has(a) || NETWORK_ACTIONS.has(t)) return 'network';
  if (permission.SHELL_ACTIONS.includes(a) || permission.SHELL_ACTIONS.includes(t)) return 'shell';
  if (permission.WRITE_ACTIONS.includes(a) || permission.WRITE_ACTIONS.includes(t)) return 'write';
  // permission.actionForTool dosya yazma ailesini `edit` aksiyonuna çevirir;
  // kanonik `read`/`write` adları da aile adıdır (matris testi bunları kullanır).
  if (a === 'edit' || a === 'write') return 'write';
  if (a === 'read') return 'read';
  if (GOV_ACTIONS.has(a)) return 'governance';
  if (permission.READ_ACTIONS.includes(a) || permission.READ_ACTIONS.includes(t)) return 'read';
  return 'other';
}

// insideWorkspace — yazma hedefi çalışma alanının İÇİNDE mi? Karar saf
// metinseldir: mutlak yol, sürücü harfi ve `..` segmenti reddedilir. Sandbox
// çözümü çağıranın işidir (agent.js `Sandbox.resolve`); burada ikinci bir
// çözümleyici tutmak iki kararın ayrışmasına yol açardı.
function insideWorkspace(resource) {
  const r = String(resource == null ? '' : resource).replace(/\\/g, '/').trim();
  if (!r || r === '*') return true;
  if (r.startsWith('//')) return false;
  if (r.startsWith('/')) return false;
  if (/^[a-zA-Z]:\//.test(r)) return false;
  return !r.split('/').includes('..');
}

// ── eylem kararı ───────────────────────────────────────────────────────────

function reasonFor(profileId, detail) {
  return 'profil: ' + profileId + ' — ' + detail;
}

function profileEffect(profileId, family, opts) {
  const p = PROFILES[profileId];
  if (family === 'read' || family === 'governance') {
    return { effect: 'allow', detail: '' };
  }
  if (family === 'write') {
    if (p.write.effect !== 'allow') return { effect: 'deny', detail: 'yazma kapalı' };
    if (p.write.scope === 'workspace' && !insideWorkspace(opts.resource)) {
      return { effect: 'deny', detail: 'çalışma alanı dışına yazma kapalı' };
    }
    return { effect: 'allow', detail: '' };
  }
  if (family === 'shell') {
    if (p.shell.effect !== 'allow') return { effect: 'deny', detail: 'kabuk kapalı' };
    const command = String(opts.resource == null ? '' : opts.resource).trim();
    if (!command) return { effect: 'ask', detail: 'kabuk komutu boş' };
    const base = cmdparse.shellDecision(command, { threshold: p.shell.threshold });
    if (base.effect === 'deny') {
      return { effect: 'deny', detail: 'yıkıcı kabuk komutu reddedildi (' + (base.reason || base.riskName) + ')' };
    }
    if (base.effect === 'ask') {
      return { effect: 'ask', detail: 'kabuk riski: ' + base.riskName + (base.reason ? ' (' + base.reason + ')' : '') };
    }
    return { effect: 'allow', detail: '' };
  }
  if (family === 'network') {
    return p.network.effect === 'allow'
      ? { effect: 'allow', detail: '' }
      : { effect: p.network.effect, detail: 'ağ çıkışı kapalı' };
  }
  if (family === 'secret') {
    return { effect: p.secret.effect, detail: 'sır erişimi onay ister' };
  }
  // other: bilinmeyen eylem — read reddeder, diğerleri onaya düşürür.
  return { effect: p.other.effect, detail: p.other.effect === 'deny' ? 'profil dışı eylem' : 'onay gerektiren eylem' };
}

// modeEffect — modun kendi kural motorundan etki. Profil ile KESİŞİR:
// hiçbiri diğerini genişletemez. Mod yoksa null (yalnız profil konuşur).
function modeEffect(mode, family, resource) {
  if (!mode) return null;
  const m = permission.normalizeMode(mode);
  const action = family === 'write' ? 'edit'
    : family === 'shell' ? 'shell'
      : family === 'governance' ? 'question'
        : 'read';
  const d = permission.decide(
    { action, resources: [resource == null ? '*' : String(resource)] },
    permission.MODE_RULES[m] || permission.MODE_RULES.plan,
    [],
  );
  return { mode: m, effect: d.effect };
}

// order — deny > ask > allow (DAHA KISITLAYICI kazanır).
function mostRestrictive(a, b) {
  const rank = { allow: 0, ask: 1, deny: 2 };
  return rank[a] >= rank[b] ? a : b;
}

// decide — TEK karar fonksiyonu.
//
// Girdi: { profile | requestedProfile, parentProfile, action, resource,
//          resources?, tool?, command?, mode?, isolated? }
// Döner: { ok, effect, profile, requestedProfile, parentProfile, action,
//          resource, family, mode, modeEffect, reason, detail }
//
// `ask` bir ret değildir (onayla ilerleyebilir) ama gerekçe TAŞIR; `deny`
// kesin reddir. Her iki durumda da `profile` + `reason` alanları doludur.
function decide(input) {
  const src = input && typeof input === 'object' ? input : {};
  const action = String(src.action != null ? src.action : (src.tool != null ? src.tool : '')).trim();
  const resource = String(
    src.resource != null ? src.resource
      : (src.command != null ? src.command
        : (Array.isArray(src.resources) && src.resources.length ? src.resources[0] : '*')),
  );
  const family = familyOf(action, src.tool);
  const requested = src.requestedProfile != null ? src.requestedProfile : src.profile;
  const effective = clampProfile(requested, src.parentProfile);
  const prof = profileEffect(effective, family, { resource });
  const mode = src.mode ? permission.normalizeMode(src.mode) : '';
  const md = modeEffect(mode, family, resource);

  let effect = prof.effect;
  let detail = prof.detail;
  if (md && md.effect !== 'allow') {
    if (effect === 'allow') detail = 'mod: ' + md.mode + ' — ' + (md.effect === 'deny' ? 'bu eylem kapalı' : 'onay ister');
    effect = mostRestrictive(effect, md.effect);
  }
  // Profil gerekçesi varken mod gerekçesi onu EZMEZ: ret hangi katmandan
  // gelirse gelsin profil kimliği görünür kalır.
  const reason = effect === 'allow' ? '' : reasonFor(effective, detail || (md && md.effect !== 'allow' ? 'mod kısıtı' : 'izin verilmedi'));

  return {
    ok: effect !== 'deny',
    effect,
    profile: effective,
    requestedProfile: requested == null || profileKey(requested) === '' ? '' : profileKey(requested),
    parentProfile: src.parentProfile == null || profileKey(src.parentProfile) === '' ? '' : profileKey(src.parentProfile),
    action,
    resource,
    family,
    mode,
    modeEffect: md ? md.effect : '',
    reason,
    detail: effect === 'allow' ? '' : (detail || 'izin verilmedi'),
    isolated: src.isolated === true,
  };
}

// clamp — profil + mod tavanını birlikte çözer (koşu isteği için).
// Alt ajan kırpması da bunu kullanır; renderer/main/CLI aynı sonucu alır.
function clamp(input) {
  const src = input && typeof input === 'object' ? input : {};
  const requested = src.requestedProfile != null ? src.requestedProfile : src.profile;
  const profile = clampProfile(requested, src.parentProfile);
  const mode = src.mode ? clampMode(src.mode, profile) : '';
  const profileChanged = requested != null && profileKey(requested) !== ''
    && profileKey(requested) !== profile;
  const modeChanged = !!src.mode && permission.normalizeMode(src.mode) !== mode;
  return {
    ok: true,
    profile,
    requestedProfile: requested == null ? '' : profileKey(requested),
    parentProfile: src.parentProfile == null ? '' : profileKey(src.parentProfile),
    mode,
    profileChanged,
    modeChanged,
    reason: profileChanged
      ? 'profil: ' + profile + ' — üst izin genişletilemez'
      : (modeChanged ? 'profil: ' + profile + ' — mod tavanı ' + mode : ''),
  };
}

// ── IPC yüzeyi (main.js ince sarmalayıcı) ──────────────────────────────────

// ipcDecide / ipcClamp — main.js'in `permprofile:decide` ve
// `permprofile:clamp` işleyicileri bu iki fonksiyonu çağırır. Testler main
// sürecini (Electron) açmadan AYNI kod yolunu buradan sınar.
function ipcDecide(input) {
  return decide(input || {});
}

function ipcClamp(input) {
  return clamp(input || {});
}

// systemNote — koşu sistem istemine eklenecek profil notu (model farkındalığı).
// ZORLAMA DEĞİLDİR: zorlayan katman mod tavanı + araç kapılarıdır.
function systemNote(profile) {
  const id = resolveProfile(profile);
  const p = PROFILES[id];
  const lines = [
    '## Permission profile: ' + id,
    p.description,
    'This profile can only NARROW your permissions; it never widens the mode\'s permission.',
  ];
  if (p.write.effect !== 'allow') lines.push('- File writes are refused by this profile.');
  if (p.shell.effect !== 'allow') lines.push('- Shell commands are refused by this profile.');
  lines.push('- Secrets always require user approval.');
  return lines.join('\n');
}

// describe — UI/belge satırları (saf veri; etiketler renderer'da çevrilir).
function describe() {
  return PROFILE_IDS.map((id) => {
    const p = PROFILES[id];
    return {
      id,
      label: p.label,
      description: p.description,
      write: p.write.effect,
      writeScope: p.write.scope,
      shell: p.shell.effect,
      shellThreshold: p.shell.threshold,
      network: p.network.effect,
      secret: p.secret.effect,
      modeCeiling: p.modeCeiling,
      approvals: p.approvals,
    };
  });
}

module.exports = {
  PROFILE_IDS,
  PROFILE_RANK,
  MODE_RANK,
  PROFILES,
  validProfile,
  resolveProfile,
  clampProfile,
  clampMode,
  familyOf,
  insideWorkspace,
  decide,
  clamp,
  ipcDecide,
  ipcClamp,
  systemNote,
  describe,
};
