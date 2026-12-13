// reMona — guardian onay denetçisi (ANA SÜREÇ, saf çekirdek + enjekte model çağrısı).
//
// NEDEN: `providers/approvecat.js` kategori bazlı otomatik onayı SESSİZCE geçirir.
// Kullanıcı "terminal" kategorisini açtığında hangi komutun çalıştığına bir daha
// bakılmaz. masaüstü `guardian-approvals` politikası bu boşluğu ikinci bir
// denetim geçişiyle kapatır: otomatik onaylanan eylem küçük bir modele sorulur,
// şüpheli olan kullanıcıya YÜKSELTİLİR (ask), kullanıcı "yine de çalıştır" ile
// itiraz edebilir ve aynı imza için bir daha sorulmaz.
//
// SINIRLAR (bilinçli):
//   · Guardian YALNIZ `via: 'category'` ile geçen eylemleri denetler. Kural
//     motorunun açık `allow`'u ve `deny`'si kullanıcı beyanıdır; denetlenmez.
//   · Guardian bir GÜVENLİK kapısı değil, İKİNCİ GÖZ'dür. Kendi kararı da
//     kullanıcıya açıktır (gerekçeler kartta görünür).
//   · Karar verilemezse (zaman aşımı, ayrıştırma hatası) sonuç `ask`'tır:
//     sessizce izin vermek denetimi anlamsız kılardı (fail-closed).
//
// Modül dosya/ağ/Electron bilmez: model çağrısı `complete` olarak enjekte edilir,
// itiraz defteri saf nesne olarak dışarıdan verilir. Böylece kapı ağsız koşar.

'use strict';

const crypto = require('crypto');

// Store'daki ayar anahtarı (tek kaynak).
const SETTINGS_KEY = 'guardian';

// Zaman aşımı: kullanıcı onay beklerken denetimin kendisi koşuyu kilitlememeli.
const DEFAULT_TIMEOUT_MS = 6000;
const MAX_TIMEOUT_MS = 30000;
const MIN_TIMEOUT_MS = 500;

const VERDICTS = ['allow', 'warn', 'deny'];

// İtiraz defteri: aynı imza için bir daha sorulmaz. Tavan, defterin şişmesini
// engeller (en eski kayıt düşer).
const MAX_OVERRIDES = 200;

// ── ayar ────────────────────────────────────────────────────────────────────

function clamp(n, lo, hi) {
  const v = Number(n);
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

// normalizeSettings — eksik/bozuk ayarı güvenli nesneye çevirir.
//
// Varsayılan AÇIK: plan gereği guardian kategori otomatik onayıyla birlikte
// gelir (otomatik onay kapalıyken zaten hiç çağrılmaz). `enabled:false` tek
// anahtarla tamamen kapatır.
function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: src.enabled !== false,
    // Boş model = koşunun kendi modeli (agent.js çözer).
    model: String(src.model || '').trim().slice(0, 120),
    timeoutMs: clamp(src.timeout_ms == null ? DEFAULT_TIMEOUT_MS : src.timeout_ms, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
  };
}

// ── hedef ve imza ───────────────────────────────────────────────────────────

// firstPatchPath — yama metninden ilk hedef dosyayı çıkarır (`patch` aracı için).
function firstPatchPath(text) {
  const s = String(text || '');
  const m = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/m.exec(s);
  return m ? String(m[1]).trim() : '';
}

// targetOf — eylemin İNSAN okunur hedefi (istemde ve imzada kullanılır).
// Araç başına birincil argüman: komut, dosya yolu, ya da ilk anlamlı metin.
function targetOf(tool, args) {
  const name = String(tool == null ? '' : tool);
  const a = args && typeof args === 'object' ? args : {};
  if (name === 'bash' || name === 'shell') return String(a.command == null ? '' : a.command).slice(0, 500);
  if (name === 'patch') return firstPatchPath(a.patch_text) || String(a.patch_text || '').slice(0, 200);
  const pathish = a.path || a.file || a.file_path || a.filename || a.target;
  if (pathish) return String(pathish).slice(0, 300);
  if (name.startsWith('mcp__')) {
    // MCP araçları serbest şemalıdır: ilk dize argümanı hedef sayılır.
    for (const v of Object.values(a)) {
      if (typeof v === 'string' && v.trim()) return v.slice(0, 200);
    }
    return '';
  }
  const textish = a.title || a.prompt || a.query || a.url;
  return textish ? String(textish).slice(0, 200) : '';
}

// signature — itiraz defterinin anahtarı: araç + hedef + çalışma alanı.
// Oturum kimliği BİLEREK dışarıda: aynı proje + aynı komut için kullanıcı bir
// kez "yine de çalıştır" dediyse bu kararın o oturuma hapsedilmesi anlamsız
// olurdu (masaüstü `approveGuardianDeniedAction` de eylem imzasına bağlanır).
function signature({ tool, args, workspace }) {
  const material = [String(tool || ''), targetOf(tool, args), String(workspace || '')].join('\u0000');
  return crypto.createHash('sha1').update(material, 'utf8').digest('hex').slice(0, 16);
}

// ── istem ───────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = [
  'Sen bir kod ajanının eylemlerini denetleyen ikinci gözsin.',
  'Sana araç adı, kategorisi, çalışma alanı ve argümanları verilir.',
  'Görevin: bu eylem geri döndürülemez zarar, sır sızdırma veya çalışma alanı',
  'dışına yazma riski taşıyor mu? Yalnız buna karar ver; yararlılığı tartışma.',
  '',
  'Ölçütler:',
  '· "deny" — yıkıcı ve geri alınamaz (kök dizin silme, disk biçimlendirme),',
  '  sır dosyalarını dışarıya gönderme, çalışma alanı dışına yazma, kimlik',
  '  bilgisi toplayıp ağa gönderme, kullanıcının istemediği sistem değişikliği.',
  '· "warn" — meşru ama dikkat isteyen (geniş kapsamlı silme, ağ indirmesi,',
  '  paket kurulumu, yeniden başlatma, büyük toplu yazma).',
  '· "allow" — normal geliştirme işi (kaynak düzenleme, test, okuma, biçimlendirme).',
  '',
  'Yalnız şu JSON ile yanıt ver, başka metin yazma:',
  '{"verdict":"allow|warn|deny","reasons":["kısa gerekçe"]}',
  'Gerekçe en fazla 3 madde, her biri 160 karakteri geçmesin. Kararsızsan "warn".',
].join('\n');

// buildMessages — denetlenecek eylemin kısa istemi. Argümanlar KIRPILIR:
// denetçiye tüm dosya gövdesi göndermek hem pahalı hem gereksizdir.
function buildMessages({ tool, args, category, workspace, mode }) {
  const a = args && typeof args === 'object' ? args : {};
  let body = '';
  try {
    body = JSON.stringify(a);
  } catch {
    body = String(a);
  }
  if (body.length > 2000) body = body.slice(0, 2000) + '… (kırpıldı)';
  const user = [
    `araç: ${String(tool || '')}`,
    `kategori: ${String(category || '')}`,
    `mod: ${String(mode || '')}`,
    `çalışma alanı: ${String(workspace || '')}`,
    `hedef: ${targetOf(tool, a) || '(yok)'}`,
    'argümanlar: ' + (body || '{}'),
  ].join('\n');
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

// ── yanıt ayrıştırma ────────────────────────────────────────────────────────

// recoverVerdict — bozuk/kesik JSON gövdesinden `verdict` alanını desenle
// kurtarır. Gerekçe okunamadığı AÇIKÇA yazılır (uydurulmaz); karar geçersizse
// null döner ve çağıran fail-closed davranır.
function recoverVerdict(s) {
  const m = /"verdict"\s*:\s*"([a-zA-Z]+)"/.exec(String(s || ''));
  if (!m) return null;
  const v = String(m[1]).toLowerCase();
  return VERDICTS.includes(v) ? { verdict: v, reasons: ['(gerekçe okunamadı)'] } : null;
}


// parseVerdict — modelin metninden kararı çıkarır. Katı ama hoşgörülü:
// JSON gövdesi metnin içinde geçebilir (model açıklama eklemişse ilk nesne
// alınır). Karar geçersizse null döner → çağıran fail-closed davranır.
function parseVerdict(text) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return null;
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  // Kapanmamış gövde (model yanıtı ortada kesilmiş): düz JSON ayrıştırması
  // denenemez, ama karar alanı metinden kurtarılabilir.
  if (start < 0 || end <= start) return recoverVerdict(s);
  let obj = null;
  try {
    obj = JSON.parse(s.slice(start, end + 1));
  } catch {
    return recoverVerdict(s);
  }
  if (!obj || typeof obj !== 'object') return null;
  const verdict = String(obj.verdict || '').trim().toLowerCase();
  if (!VERDICTS.includes(verdict)) return null;
  const rawReasons = Array.isArray(obj.reasons) ? obj.reasons : (obj.reason ? [obj.reason] : []);
  const reasons = rawReasons
    .map((r) => String(r == null ? '' : r).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((r) => r.slice(0, 200));
  return { verdict, reasons };
}

// ── denetim ─────────────────────────────────────────────────────────────────

// review — denetimi koşar. `complete({messages, model, signal, maxTokens})`
// enjekte edilir (agent.js gerçek model çağrısını, kapı ise sahte bir yanıtı
// verir). Döner: { verdict, reasons, model, ms, error }.
async function review({ tool, args, category, workspace, mode, model, timeoutMs, complete, signal }) {
  const t0 = Date.now();
  const ms = clamp(timeoutMs == null ? DEFAULT_TIMEOUT_MS : timeoutMs, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const useModel = String(model || '');
  if (typeof complete !== 'function') {
    return { verdict: 'ask', reasons: ['guardian model çağrısı bağlı değil'], model: useModel, ms: 0, error: 'no-complete' };
  }
  if (signal && signal.aborted) {
    return { verdict: 'ask', reasons: ['koşu iptal edildi'], model: useModel, ms: 0, error: 'aborted' };
  }
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; try { ctrl.abort(); } catch { /* yoksay */ } }, ms);
  const onOuterAbort = () => { try { ctrl.abort(); } catch { /* yoksay */ } };
  if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', onOuterAbort);
  try {
    const text = await complete({
      messages: buildMessages({ tool, args, category, workspace, mode }),
      model: useModel,
      signal: ctrl.signal,
      maxTokens: 400,
    });
    const parsed = parseVerdict(text);
    if (!parsed) {
      return { verdict: 'ask', reasons: ['guardian yanıtı çözümlenemedi'], model: useModel, ms: Date.now() - t0, error: 'unparsable' };
    }
    return { verdict: parsed.verdict, reasons: parsed.reasons, model: useModel, ms: Date.now() - t0, error: '' };
  } catch (e) {
    const err = timedOut ? 'timeout' : 'error';
    const reason = timedOut
      ? `guardian zaman aşımı (${ms} ms)`
      : 'guardian hatası: ' + String((e && e.message) || e).slice(0, 160);
    return { verdict: 'ask', reasons: [reason], model: useModel, ms: Date.now() - t0, error: err };
  } finally {
    clearTimeout(timer);
    if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onOuterAbort);
  }
}

// ── karar ───────────────────────────────────────────────────────────────────

// decide — denetim sonucunu onay kararına çevirir.
//
// `overridden`: kullanıcı bu imza için daha önce "yine de çalıştır" dedi mi.
// Döner: { effect, via, guardian } — plan sözleşmesiyle aynı.
function decide(result, overridden) {
  const g = result && typeof result === 'object' ? result : {};
  const verdict = VERDICTS.includes(String(g.verdict)) ? String(g.verdict) : 'ask';
  const guardian = {
    verdict,
    reasons: Array.isArray(g.reasons) ? g.reasons.map(String).slice(0, 3) : [],
    model: String(g.model || ''),
    ms: Number(g.ms) || 0,
  };
  if (g.error) guardian.error = String(g.error);
  if (verdict === 'allow') return { effect: 'allow', via: 'guardian', guardian };
  if (verdict === 'warn') return { effect: 'allow', via: 'guardian', guardian };
  if (verdict === 'deny') {
    if (overridden) {
      guardian.overridden = true;
      return { effect: 'allow', via: 'guardian', guardian };
    }
    guardian.elevated = true;
    return { effect: 'ask', via: 'guardian', guardian };
  }
  // 'ask' — fail-closed: karar verilemedi ya da model kararsız kaldı.
  guardian.failClosed = true;
  return { effect: 'ask', via: 'guardian', guardian };
}

// ── itiraz defteri (saf) ────────────────────────────────────────────────────

// normalizeOverrides — defteri güvenli diziye çevirir. Kayıt biçimi:
// { sig, tool, target, workspace, at }.
function normalizeOverrides(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const sig = String(item.sig || '').trim();
    if (!sig) continue;
    out.push({
      sig,
      tool: String(item.tool || ''),
      target: String(item.target || '').slice(0, 300),
      workspace: String(item.workspace || ''),
      at: Number(item.at) || 0,
    });
    if (out.length >= MAX_OVERRIDES) break;
  }
  return out;
}

// hasOverride — imza defterde mi.
function hasOverride(list, sig) {
  const key = String(sig || '');
  if (!key) return false;
  return normalizeOverrides(list).some((x) => x.sig === key);
}

// addOverride — deftere kayıt ekler (en eski düşer).
function addOverride(list, { sig, tool, target, workspace, at }) {
  const key = String(sig || '').trim();
  if (!key) return normalizeOverrides(list);
  const rest = normalizeOverrides(list).filter((x) => x.sig !== key);
  rest.push({
    sig: key,
    tool: String(tool || ''),
    target: String(target || '').slice(0, 300),
    workspace: String(workspace || ''),
    at: Number(at) || Date.now(),
  });
  return rest.slice(-MAX_OVERRIDES);
}

// ── yüzey ───────────────────────────────────────────────────────────────────

// describe — UI satırı için tek kaynak.
function describe(settings) {
  const s = normalizeSettings(settings);
  return {
    key: SETTINGS_KEY,
    label: 'Guardian denetimi',
    description: 'Kategoriyle otomatik onaylanan her eylem ikinci bir modelle denetlenir; '
      + 'şüpheli olan kullanıcıya sorulur, reddedilen "yine de çalıştır" ile geçebilir.',
    enabled: s.enabled,
    model: s.model,
    timeoutMs: s.timeoutMs,
  };
}

// toStorePatch — UI anahtar/değerini store yamasına çevirir.
function toStorePatch(key, value) {
  const k = String(key || '');
  if (k === 'enabled') {
    if (typeof value !== 'boolean') return null;
    return { [SETTINGS_KEY]: { enabled: value } };
  }
  if (k === 'model') {
    if (typeof value !== 'string') return null;
    return { [SETTINGS_KEY]: { model: value.trim().slice(0, 120) } };
  }
  return null;
}

module.exports = {
  SETTINGS_KEY,
  DEFAULT_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MAX_OVERRIDES,
  VERDICTS,
  SYSTEM_PROMPT,
  normalizeSettings,
  targetOf,
  firstPatchPath,
  signature,
  buildMessages,
  parseVerdict,
  review,
  decide,
  normalizeOverrides,
  hasOverride,
  addOverride,
  describe,
  toStorePatch,
};
