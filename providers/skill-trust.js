// reMona — beceri paketi güvenliği (ANA SÜREÇ, saf karar + küçük dosya deposu).
//
// NEDEN: `skill` aracı paket gövdesini okur ve ajan o gövdedeki talimatları
// UYGULAR. Paket üçüncü bir depodan geldiyse ve sonradan değiştiyse, ajan
// kullanıcının hiç onaylamadığı metni uyguluyor olabilir. Bugün hiçbir iz
// yoktu: paket ne ilk kullanımda onaylanıyordu ne de değiştiğinde uyarıyordu.
//
// SÖZLEŞME — durum tek bakışta:
//   trusted    → içerik özeti onay defterindekiyle AYNI. Sessizce yüklenir.
//   new        → bu paket hiç onaylanmamış. Kullanıcıya sorulur.
//   changed    → onaylanmıştı, İÇERİK DEĞİŞTİ. Bu en tehlikeli durum: paket
//                güncellenmiş olabilir ya da araya girmiş olabilir. Sorulur ve
//                eski/yeni özet birlikte gösterilir.
//   user-only  → `disable-model-invocation`. Model kendi kendine yükleyemez.
//   unknown    → özet hesaplanamadı (hash yok). Fail-closed: sorulur.
//
// Onay defteri: `{ [paketAdı]: içerikÖzeti }` — küçük bir JSON. Anahtar paket
// ADI değil kimliğidir; aynı adla gelen farklı içerik "changed" olur.
//
// Yan etki: yalnız `approve`/`saveTrusted`/`revoke` yazar.

'use strict';

const fs = require('fs');
const path = require('path');

let cmdparse = null;
function parser() {
  if (!cmdparse) {
    try { cmdparse = require('./cmd-parse'); } catch { cmdparse = null; }
  }
  return cmdparse;
}

const STATE_LABELS = {
  trusted: 'onaylı',
  new: 'yeni (onay bekliyor)',
  changed: 'DEĞİŞMİŞ (onay yeniden gerekli)',
  'user-only': 'yalnız kullanıcı çağırabilir',
  unknown: 'kimliği bilinmiyor',
};

// normalizeTrusted — defteri güvenli bir haritaya indirger. Bozuk kayıt
// sessizce atılır: bozuk bir defter kimseyi kilitlememeli ama kimseye de
// onay vermemeli (fail-closed).
function normalizeTrusted(raw) {
  const out = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const name = String(k || '').trim();
    const hash = String(v == null ? '' : v).trim();
    if (!name || !/^[0-9a-f]{8,64}$/i.test(hash)) continue;
    out[name] = hash.toLowerCase();
  }
  return out;
}

// decide — bir paket için güven kararı.
// Döner: { state, effect, reason, trustedHash, hash }
// `effect`: 'allow' | 'ask' | 'deny' — izin motoruyla aynı sözlük.
function decide(skill, trusted) {
  const s = skill || {};
  const name = String(s.name || '').trim();
  const hash = String(s.hash || '').trim().toLowerCase();
  const map = normalizeTrusted(trusted);
  const known = name ? map[name] : undefined;

  if (s.disableModelInvocation === true) {
    return {
      state: 'user-only',
      effect: 'deny',
      reason: 'paket `disable-model-invocation` işaretli — model kendi kendine yükleyemez, kullanıcı çalıştırır',
      trustedHash: known || '',
      hash,
    };
  }
  if (!hash) {
    return {
      state: 'unknown',
      effect: 'ask',
      reason: 'paketin içerik özeti yok — kimliği doğrulanamıyor',
      trustedHash: known || '',
      hash: '',
    };
  }
  if (!known) {
    return {
      state: 'new',
      effect: 'ask',
      reason: `paket ilk kez kullanılıyor (özet ${hash.slice(0, 12)}…) — içeriği onaylanmalı`,
      trustedHash: '',
      hash,
    };
  }
  if (known !== hash) {
    return {
      state: 'changed',
      effect: 'ask',
      reason: `paket onaylandıktan SONRA değişti (onaylı ${known.slice(0, 12)}…, şimdi ${hash.slice(0, 12)}…) — yeni içerik onaylanmalı`,
      trustedHash: known,
      hash,
    };
  }
  return {
    state: 'trusted',
    effect: 'allow',
    reason: 'paket onaylı içerikle aynı',
    trustedHash: known,
    hash,
  };
}

// stateLabel — arayüz için Türkçe etiket.
function stateLabel(state) {
  return STATE_LABELS[state] || STATE_LABELS.unknown;
}

// scanBody — paket gövdesindeki TEHLİKELİ komutları bulur (kanıt, yorum değil).
// Her satır ayrıştırıcıdan geçer; YALNIZ yüksek riskli satırlar döner. Amaç
// paketi yasaklamak değil, onay kartında "bu paket şunu çalıştırıyor" demek.
//
// İKİ SÜZGEÇ (ikisi de ilk yazımda yoktu, gövde taraması işe yaramaz hâle
// gelmişti):
//   1. YALNIZ kod içeriği taranır: ``` çitleri arası ve `$ ` ile başlayan
//      satırlar. Düz Türkçe cümleler komut değildir — ayrıştırıcı bilinmeyen
//      her satıra UNKNOWN verir, o da "yüksek" sayılırsa her paket riskli
//      görünür ve kapı gürültüye dönüşür.
//   2. YALNIZ açıkça HIGH sınıflandırılan kalıplar bulgu olur. UNKNOWN bir
//      BULGU değildir; "bilinmeyen" bilgi eksikliğidir, suçlama değil.
function scanBody(text, opts = {}) {
  const p = parser();
  const maxLines = Math.max(1, Math.min(20000, Number(opts.maxLines) || 4000));
  const findings = [];
  if (!p) return { risk: 0, riskName: 'unknown', findings };
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  let fence = false;
  for (let i = 0; i < lines.length && i < maxLines; i++) {
    const raw = lines[i];
    if (!raw || raw.length > 2000) continue;
    if (/^\s*```/.test(raw)) { fence = !fence; continue; }
    const dollar = /^\s*\$\s+/.test(raw);
    if (!fence && !dollar) continue;
    const cmd = raw.trim().replace(/^\$\s+/, '');
    if (!cmd || /^#/.test(cmd)) continue;
    let info = null;
    try { info = p.parse(cmd); } catch { continue; }
    if (!info) continue;
    if (info.risk !== p.RISK.HIGH) continue;
    findings.push({
      line: i + 1,
      text: cmd.slice(0, 200),
      reason: info.reason || 'yüksek riskli komut',
    });
  }
  return {
    risk: findings.length ? p.RISK.HIGH : p.RISK.LOW,
    riskName: findings.length ? 'high' : 'low',
    findings,
  };
}

// ── onay defteri (küçük JSON) ───────────────────────────────────────────────

function loadTrusted(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return normalizeTrusted(JSON.parse(raw));
  } catch {
    return Object.create(null);
  }
}

function saveTrusted(file, map) {
  const norm = normalizeTrusted(map);
  const dir = path.dirname(file);
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* var */ }
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(norm, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return norm;
}

// approve — defterin YENİ hâlini döndürür (yazar değil; çağıran kaydeder).
function approve(map, name, hash) {
  const out = Object.assign(Object.create(null), normalizeTrusted(map));
  const n = String(name || '').trim();
  const h = String(hash || '').trim().toLowerCase();
  if (!n || !/^[0-9a-f]{8,64}$/.test(h)) return out;
  out[n] = h;
  return out;
}

function revoke(map, name) {
  const out = Object.assign(Object.create(null), normalizeTrusted(map));
  delete out[String(name || '').trim()];
  return out;
}

// trustedCount / untrustedSkills — özet görünüm (Ayarlar paneli).
function trustedCount(map) {
  return Object.keys(normalizeTrusted(map)).length;
}

function untrustedSkills(skills, map) {
  const norm = normalizeTrusted(map);
  return (Array.isArray(skills) ? skills : [])
    .map((s) => ({ skill: s, decision: decide(s, norm) }))
    .filter((r) => r.decision.state !== 'trusted');
}

module.exports = {
  STATE_LABELS,
  normalizeTrusted,
  decide,
  stateLabel,
  scanBody,
  loadTrusted,
  saveTrusted,
  approve,
  revoke,
  trustedCount,
  untrustedSkills,
};
