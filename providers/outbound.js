// reMona — dışa giden bağlam politikası (C06, ANA SÜREÇ + CLI, saf katman).
//
// NEDEN: model çağrısı bir VERİ ÇIKIŞIDIR. Bugüne kadar hangi dosyanın, hangi
// eklentinin ve hangi MCP kaynağının sağlayıcıya gittiği görünmüyordu; proje
// politikasına uymayan bir öğe sessizce gövdeye giriyordu. Bu modül TEK karar
// noktasıdır: politika dosyasını okur, istenen öğeleri değerlendirir ve
// `agent.js` model çağrısından ÖNCE sonucu uygular (izinli olmayan içerik
// gövdeye girmez; strict modda çağrı hiç başlamaz).
//
// POLİTİKA DOSYASI — `<çalışma alanı>/.remona/outbound.json`:
//   {
//     "providers": ["openai-ana"],           // sağlayıcı kimlikleri/adları; yoksa hepsi
//     "data": ["src/**", "docs/*.md"],       // çalışma alanına GÖRELİ glob'lar; yoksa hepsi
//     "plugins": ["plugin:ekip", "mcp:gh"],  // eklenti/MCP kaynakları; yoksa hepsi
//     "strict": false,                        // true: tek ret çağrıyı durdurur
//     "exceptions": [
//       { "scope": ".env.local", "reason": "hata ayıklama", "expiresAt": "2026-12-20T00:00:00Z" }
//     ]
//   }
//
// DEĞİŞMEZLER (fail-closed):
//   · Çalışma alanı DIŞINDAKİ dosya her zaman reddedilir; istisna bunu AÇMAZ.
//   · Sır taşıyan adlar (`.env*`, `*.pem`, `*.key`, `keys/`, token/kimlik
//     dosyaları) varsayılan olarak reddedilir. İstisna yalnız SÜRELİ ve
//     GÖRÜNÜR olduğunda açar; süresi geçmiş istisna etkisizdir.
//   · Politika dosyası bozuksa politika GEÇERSİZ sayılır ve hiçbir çağrı
//     yapılmaz (yazım hatası sessizce "her şey serbest"e dönmez).
//   · Sağlayıcı reddi strict'ten BAĞIMSIZDIR: yanlış uca tek bayt gitmez.
//
// SIR KURALLARI `providers/redact.js`TEN AYRIDIR: redact GÖRÜNTÜLEME
// maskesidir (günlük/paket); buradaki liste ÇIKIŞ kapısıdır ve bilerek daha
// geniştir. İki kural aynı dosyada birleştirilmez — biri maske, diğeri ret.
//
// Bağımlılıksızdır (yalnız Node yerleşikleri): CLI, testler ve Electron'suz
// denetimler aynı dosyayı yükler.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ── sabitler ────────────────────────────────────────────────────────────────

const POLICY_FILE = path.join('.remona', 'outbound.json');
const POLICY_FORMAT = 1;

// Sır taşıyan DİZİN adları: içindeki her dosya sırdır. `keys/` ve `secrets/`
// proje politikasının açıkça saydığı "anahtar/jeton dosyası" ailesidir.
const SECRET_DIRS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', 'keys', 'secrets', 'credentials']);
// Örnek/şablon dosyaları SIR DEĞİLDİR: `.env.example`, `.env.sample`,
// `.env.template` (ve `server.pem.example` gibi anahtar şablonları) paylaşım
// içindir. Son ek listesi `isSensitivePath`in örnek ailesiyle aynıdır; aksi
// hâlde C06, aracın serbest bıraktığı dosyayı dışa aktarımda reddederdi.
const SAMPLE_SUFFIX_RE = /\.(example|sample|template|dist|schema|defaults)$/i;
// Sır taşıyan DOSYA adları. Desenler bilerek dardır: `tokenizer.js` gibi
// kaynak dosyalar sır sayılmaz (kaynak uzantısı kapısı).
const SECRET_FILE_RES = [
  /^\.env(\..*)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|ppk)$/i,
  /^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\..*)?$/i,
  /^(\.npmrc|\.netrc|_netrc|\.git-credentials|\.htpasswd|\.pypirc|\.dockercfg|\.pgpass|\.my\.cnf)$/i,
  /^(credentials?|secrets?|tokens?)(\.[\w-]+)?$/i,
  /^service[-_]account.*\.json$/i,
  /[-_.](keys?|tokens?|secrets?|credentials)\.(json|ya?ml|toml|ini|txt|env)$/i,
];
// Kaynak kodu uzantısı: `token.ts` kaynak dosyadır, token dosyası değil.
const SOURCE_EXT_RE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|rb|php|cs|c|h|cpp|md)$/i;

// ── yardımcılar ─────────────────────────────────────────────────────────────

function asString(v) {
  return String(v == null ? '' : v).trim();
}

// stableStringify — kanonik JSON: anahtar sırası özeti değiştirmez.
function stableStringify(value) {
  const seen = new WeakSet();
  function walk(v) {
    if (v == null || typeof v !== 'object') return v;
    if (seen.has(v)) return '[cycle]';
    seen.add(v);
    if (Array.isArray(v)) return v.map(walk);
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = walk(v[k]);
    return out;
  }
  return JSON.stringify(walk(value));
}

// digest — politika sürümü: kararlı sha256 (16 hex). Rastgele değildir;
// aynı politika her yerde aynı sürümü yazar.
function digest(value) {
  return crypto.createHash('sha256').update(stableStringify(value)).digest('hex').slice(0, 16);
}

// normalizeRel — çalışma alanına göreli yolu kanonik biçime çevirir
// (`\` → `/`, baştaki `./` atılır). Mutlak yol/`..` REDDEDİLMEZ burada;
// `fileVerdict` bunları ayrı kodlarla reddeder (gerekçe görünür olsun).
function normalizeRel(input) {
  let p = asString(input).replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p;
}

function hasEscape(p) {
  if (!p) return true;
  if (p.startsWith('/') || p.startsWith('//')) return true;
  if (/^[a-zA-Z]:\//.test(p)) return true;
  return p.split('/').includes('..');
}

// secretName — yolun herhangi bir segmenti sır ailesine giriyor mu?
// Örnek/şablon son eki ÖNCE bakılır: `keys/server.pem.example` bile sır değildir
// (şablon anahtar). Dizin kuralı yalnız gerçek dosyalar için işler.
function secretName(relPath) {
  const parts = normalizeRel(relPath).split('/').filter((s) => s && s !== '.');
  const name = parts.length ? parts[parts.length - 1] : '';
  if (!name) return '';
  if (SAMPLE_SUFFIX_RE.test(name)) return '';
  for (const seg of parts) {
    if (SECRET_DIRS.has(seg.toLowerCase())) return seg;
  }
  if (SOURCE_EXT_RE.test(name)) return '';
  for (const re of SECRET_FILE_RES) {
    if (re.test(name)) return name;
  }
  return '';
}

// globToRegExp — `*` tek segment, `**` her şey (segment ayırıcı dahil).
// Windows'ta yol büyük/küçük harf duyarsızdır; eşleşme de öyle.
function globToRegExp(glob) {
  const g = asString(glob).replace(/\\/g, '/');
  let re = '^';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { re += '.*'; i++; } else re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  re += '$';
  return new RegExp(re, process.platform === 'win32' ? 'i' : '');
}

function globMatch(glob, value) {
  const g = asString(glob);
  const v = normalizeRel(value);
  if (!g) return false;
  if (g === '*') return true;
  // Prefiks eşleşmesi: `src/**` deseni `src` dizinini de kapsasın.
  if (g.endsWith('/**') && (v === g.slice(0, -3) || v.startsWith(g.slice(0, -2)))) return true;
  let re;
  try { re = globToRegExp(g); } catch { return false; }
  return re.test(v);
}

// parseWhen — expiresAt: ISO dizesi ya da epoch ms. Geçersizse NaN.
function parseWhen(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const s = asString(v);
  if (!s) return NaN;
  if (/^\d+$/.test(s)) return Number(s);
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}

function isoOf(ms) {
  if (!Number.isFinite(ms)) return '';
  try { return new Date(ms).toISOString(); } catch { return ''; }
}

// ── politika modeli ─────────────────────────────────────────────────────────

function stringList(value) {
  if (value == null) return null;
  if (!Array.isArray(value)) return { invalid: 'dizi değil' };
  const out = [];
  for (const v of value) {
    if (typeof v !== 'string') return { invalid: 'dizi öğesi metin değil' };
    const s = v.trim();
    if (s) out.push(s);
  }
  return out;
}

// normalizePolicy — ham JSON'u kararlı, doğrulanmış modele çevirir.
// Döner: { format, providers, data, plugins, strict, exceptions, version,
//          file, error, unknown }
// `providers`/`data`/`plugins` null ise o eksen KISITSIZDIR (varsayılan
// politikada olduğu gibi); dosya/alan varlığında kısıt uygulanır.
function normalizePolicy(raw, opts = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const unknown = [];
  const known = new Set(['format', 'version', 'providers', 'data', 'plugins', 'strict', 'exceptions']);
  for (const k of Object.keys(src)) if (!known.has(k)) unknown.push(k);
  let error = '';

  const providers = stringList(src.providers);
  if (providers && providers.invalid) error = 'providers: ' + providers.invalid;
  const data = stringList(src.data);
  if (!error && data && data.invalid) error = 'data: ' + data.invalid;
  const plugins = stringList(src.plugins);
  if (!error && plugins && plugins.invalid) error = 'plugins: ' + plugins.invalid;
  if (!error && src.strict != null && typeof src.strict !== 'boolean') error = 'strict: mantıksal değil';

  const exceptions = [];
  const rawExceptions = src.exceptions == null ? [] : src.exceptions;
  if (!Array.isArray(rawExceptions)) {
    if (!error) error = 'exceptions: dizi değil';
  } else {
    for (const e of rawExceptions) {
      const item = e && typeof e === 'object' ? e : null;
      const scope = item ? asString(item.scope) : '';
      const expiresAt = item ? parseWhen(item.expiresAt) : NaN;
      if (!item || !scope || !Number.isFinite(expiresAt)) {
        // Eksik/süresiz istisna ETKİSİZDİR (inert) ve görünür kalır.
        exceptions.push({
          scope: scope || '',
          reason: item ? asString(item.reason) : '',
          expiresAt: Number.isFinite(expiresAt) ? expiresAt : 0,
          expiresAtIso: Number.isFinite(expiresAt) ? isoOf(expiresAt) : '',
          error: 'scope ve expiresAt gerekli',
        });
        continue;
      }
      exceptions.push({
        scope,
        reason: item.reason == null ? '' : String(item.reason),
        expiresAt,
        expiresAtIso: isoOf(expiresAt),
        error: '',
      });
    }
  }

  const normalized = {
    format: POLICY_FORMAT,
    // `present`: bir politika NESNESİ verildi mi? Dosya yoksa (varsayılan)
    // false — o durumda yalnız çalışma alanı kaçış kapısı yürür, sır-adı
    // filtresi uygulanmaz (sensiz çalışma davranışı korunur). Bu ayrım
    // `sensitive-check` sözleşmesiyle uzlaşmanın tek yoludur.
    present: raw != null,
    providers: providers && !providers.invalid ? providers : null,
    data: data && !data.invalid ? data : null,
    plugins: plugins && !plugins.invalid ? plugins : null,
    strict: src.strict === true,
    exceptions,
    file: opts.file ? String(opts.file) : '',
    error,
    unknown,
  };
  // Sürüm YALNIZ kuralla ilgili alanlardan: dosya yolu ve `unknown` gibi
  // çalışma zamanı bilgisi özeti değiştirmez. İstisnalar DAHİL (değişen
  // istisna yeni sürümdür — görünürlük bunu söyler).
  normalized.version = digest({
    format: normalized.format,
    providers: normalized.providers,
    data: normalized.data,
    plugins: normalized.plugins,
    strict: normalized.strict,
    exceptions: normalized.exceptions.map((e) => ({
      scope: e.scope, reason: e.reason, expiresAt: e.expiresAt, error: e.error,
    })),
  });
  return normalized;
}

// readPolicy — `<çalışma alanı>/.remona/outbound.json`. Dosya yoksa varsayılan
// politika (yalnız çekirdek sır/çalışma alanı kapıları yürürlükte).
// Bozuk dosya GEÇERSİZ politikadır: hiçbir çağrı yapılmaz (fail-closed).
function readPolicy(workspace, opts = {}) {
  const ws = asString(workspace);
  if (!ws) return normalizePolicy(null);
  const file = path.join(ws, POLICY_FILE);
  let text = null;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return normalizePolicy(null);
    const p = normalizePolicy(null);
    p.file = file;
    p.error = 'politika okunamadı: ' + String((e && e.message) || e);
    return p;
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) {
    const p = normalizePolicy(null);
    p.file = file;
    p.error = 'politika JSON değil: ' + String((e && e.message) || e);
    return p;
  }
  const p = normalizePolicy(parsed, { file });
  if (opts.log && p.unknown.length) opts.log('dışa aktarım politikası: bilinmeyen alan(lar) yok sayıldı: ' + p.unknown.join(', '));
  return p;
}

// ── değerlendirme ───────────────────────────────────────────────────────────

function providerKey(provider) {
  if (provider == null) return '';
  if (typeof provider === 'string') return asString(provider);
  return asString(provider.id || provider.name);
}

function providerNames(provider) {
  if (provider == null) return [];
  if (typeof provider === 'string') return [asString(provider)];
  return [asString(provider.id), asString(provider.name)].filter(Boolean);
}

// pluginItem — eklenti/MCP kaynağını `{kind, name, key}` öğesine çevirir.
function pluginItem(value) {
  if (value == null) return null;
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return null;
    const m = /^(plugin|mcp|source):(.*)$/i.exec(s);
    if (m) {
      const kind = m[1].toLowerCase() === 'source' ? 'plugin' : m[1].toLowerCase();
      return { kind, name: m[2].trim(), key: kind + ':' + m[2].trim() };
    }
    return { kind: 'plugin', name: s, key: 'plugin:' + s };
  }
  const o = value;
  const name = asString(o.name || o.id);
  if (!name) return null;
  const kind = asString(o.kind).toLowerCase() === 'mcp' ? 'mcp' : 'plugin';
  return { kind, name, key: kind + ':' + name };
}

function fileItem(value, defaultKind = 'file') {
  if (value == null) return null;
  if (typeof value === 'string') {
    const p = normalizeRel(value);
    if (!p) return null;
    return { kind: defaultKind, path: p, key: p };
  }
  const o = value;
  const rawPath = o.path != null ? o.path : (o.name != null && defaultKind === 'attachment' ? o.name : '');
  const p = normalizeRel(rawPath);
  if (!p) return null;
  return { kind: o.kind === 'attachment' || defaultKind === 'attachment' ? 'attachment' : 'file', path: p, key: p };
}

// exceptionStatus — istisna şu an etkin mi? Süresiz/bozuk istisna etkisizdir.
function exceptionStatus(ex, now) {
  if (ex.error) return 'invalid';
  if (!Number.isFinite(ex.expiresAt) || ex.expiresAt <= now) return 'expired';
  return 'active';
}

function exceptionMatches(ex, item) {
  const scope = asString(ex.scope);
  if (!scope) return false;
  if (scope === '*') return true;
  const m = /^(file|attachment|plugin|mcp|provider):(.*)$/i.exec(scope);
  const wantKind = m ? m[1].toLowerCase() : '';
  const pattern = m ? m[2].trim() : scope;
  if (wantKind && wantKind !== item.kind) return false;
  if (globMatch(pattern, item.key)) return true;
  if (item.path && globMatch(pattern, item.path)) return true;
  if (item.name && globMatch(pattern, item.name)) return true;
  return false;
}

function findActiveException(policy, item, now) {
  for (const ex of policy.exceptions || []) {
    if (exceptionStatus(ex, now) !== 'active') continue;
    if (exceptionMatches(ex, item)) return ex;
  }
  return null;
}

// evaluate — TEK karar fonksiyonu.
//
// Girdi: { provider, files, plugins, attachments, policy, now }
//   provider    kimlik dizesi ya da {id, name}
//   files       yol dizesi | {path, kind?}
//   plugins     ad dizesi | {name, kind:'plugin'|'mcp'} ("plugin:x"/"mcp:y" kısa yolu)
//   attachments ek yolları (çalışma alanı hapsi + sır adı aynı kurallara tabi)
//
// Döner: { ok, allowed, denied, violations, policyVersion, exceptions,
//          provider, strict, policyError }
//   ok        çağrı ilerleyebilir mi? Sağlayıcı reddi ve strict ihlali false.
//   allowed   gövdeye girebilecek öğeler (kind, path/name, key, exception?)
//   denied    reddedilen öğeler + kod + gerekçe
//   violations denied'ın ta kendisi (strict/refusal gerekçesi bunlardır)
//   exceptions TÜM istisnalar + status (active | expired | invalid)
function evaluate(input) {
  const src = input && typeof input === 'object' ? input : {};
  const now = Number.isFinite(Number(src.now)) ? Number(src.now) : Date.now();
  const policy = src.policy && src.policy.version ? src.policy : normalizePolicy(src.policy);
  const strict = policy.strict === true;

  const allowed = [];
  const denied = [];
  const provider = providerKey(src.provider);

  // Politika bozuksa hiçbir şey izinli değildir (fail-closed).
  if (policy.error) {
    if (provider || src.provider) {
      denied.push({ kind: 'provider', name: provider, key: provider || 'provider', code: 'policy_invalid', reason: 'proje politikası geçersiz: ' + policy.error });
    }
    const files = (Array.isArray(src.files) ? src.files : []).map((f) => fileItem(f, 'file')).filter(Boolean);
    const attachments = (Array.isArray(src.attachments) ? src.attachments : []).map((f) => fileItem(f, 'attachment')).filter(Boolean);
    const plugins = (Array.isArray(src.plugins) ? src.plugins : []).map(pluginItem).filter(Boolean);
    for (const item of [...files, ...attachments, ...plugins]) {
      denied.push({ kind: item.kind, path: item.path, name: item.name, key: item.key, code: 'policy_invalid', reason: 'proje politikası geçersiz: ' + policy.error });
    }
    return {
      ok: false,
      allowed,
      denied,
      violations: denied,
      policyVersion: policy.version,
      exceptions: (policy.exceptions || []).map((e) => ({ scope: e.scope, reason: e.reason, expiresAt: e.expiresAtIso, status: exceptionStatus(e, now), error: e.error })),
      provider,
      strict,
      policyError: policy.error,
    };
  }

  // 1) Sağlayıcı: allowlist varsa kimlik YA DA ad eşleşmelidir.
  let providerOk = true;
  if (src.provider != null && policy.providers && policy.providers.length) {
    const names = providerNames(src.provider);
    providerOk = policy.providers.some((want) => names.some((n) => globMatch(want, n)));
    if (!providerOk) {
      denied.push({
        kind: 'provider',
        name: provider,
        key: provider || 'provider',
        code: 'provider_not_allowed',
        reason: `sağlayıcı izinli listede değil: ${provider || '?'} (izinli: ${policy.providers.join(', ')})`,
      });
    }
  }

  function decideItem(item) {
    let code = '';
    let reason = '';
    if (item.kind === 'provider') {
      // Sağlayıcı yukarıda karara bağlandı.
    } else if (item.kind === 'file' || item.kind === 'attachment') {
      if (hasEscape(item.path)) {
        code = 'outside_workspace';
        reason = `çalışma alanı dışındaki yol reddedildi: ${item.path}`;
      } else {
        const secret = policy.present === true ? secretName(item.path) : '';
        if (secret) {
          code = 'secret_name';
          reason = `sır taşıyan ad reddedildi: ${item.path} (${secret})`;
        } else if (policy.data && policy.data.length && !policy.data.some((g) => globMatch(g, item.path))) {
          code = 'data_not_allowed';
          reason = `yol proje politikasındaki veri listesinde değil: ${item.path}`;
        }
      }
    } else if (item.kind === 'plugin' || item.kind === 'mcp') {
      if (policy.plugins && policy.plugins.length) {
        const okSource = policy.plugins.some((want) => globMatch(want, item.key)
          || globMatch(want, item.name)
          || globMatch(want.replace(/^(plugin|mcp):/i, ''), item.name));
        if (!okSource) {
          code = 'source_not_allowed';
          reason = `kaynak proje politikasında izinli değil: ${item.key}`;
        }
      }
    }
    if (!code) {
      allowed.push(Object.assign({}, item));
      return;
    }
    // Çalışma alanı hapsi İSTİSNAYLA AÇILMAZ (çekirdek sınır).
    if (code === 'outside_workspace') {
      denied.push(Object.assign({}, item, { code, reason }));
      return;
    }
    const ex = findActiveException(policy, item, now);
    if (ex) {
      allowed.push(Object.assign({}, item, {
        exception: { scope: ex.scope, reason: ex.reason, expiresAt: ex.expiresAtIso },
      }));
      return;
    }
    denied.push(Object.assign({}, item, { code, reason }));
  }

  const files = (Array.isArray(src.files) ? src.files : []).map((f) => fileItem(f, 'file')).filter(Boolean);
  const attachments = (Array.isArray(src.attachments) ? src.attachments : []).map((f) => fileItem(f, 'attachment')).filter(Boolean);
  const plugins = (Array.isArray(src.plugins) ? src.plugins : []).map(pluginItem).filter(Boolean);
  for (const item of files) decideItem(item);
  for (const item of attachments) decideItem(item);
  for (const item of plugins) decideItem(item);

  const exceptions = (policy.exceptions || []).map((e) => ({
    scope: e.scope,
    reason: e.reason,
    expiresAt: e.expiresAtIso,
    status: exceptionStatus(e, now),
    error: e.error,
  }));

  const ok = providerOk && (!strict || denied.length === 0);
  return {
    ok,
    allowed,
    denied,
    violations: denied,
    policyVersion: policy.version,
    exceptions,
    provider,
    strict,
    policyError: '',
  };
}

// ── model çağrısı yardımcıları ──────────────────────────────────────────────

// tagMessage — iletiye KAYNAK bilgisi iliştirir (numaralanmaz — JSON'a gitmez).
// Yalnız `agent.js` araç sonuçlarını işaretler; istemciden gelen iletiler
// etiketsizdir ve dosya öğesi sayılmaz.
function tagMessage(message, item) {
  if (!message || typeof message !== 'object' || !item) return message;
  const value = {
    kind: item.kind === 'attachment' ? 'attachment' : 'file',
    path: normalizeRel(item.path),
  };
  try {
    Object.defineProperty(message, '__outbound', { value, enumerable: false, configurable: true, writable: true });
  } catch { /* tanımlanamıyorsa etiketsiz kalır */ }
  return message;
}

function taggedItems(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;
    const meta = m.__outbound;
    if (!meta || !meta.path) continue;
    out.push({ kind: meta.kind === 'attachment' ? 'attachment' : 'file', path: normalizeRel(meta.path) });
  }
  return out;
}

function itemKey(item) {
  if (!item) return '';
  if (item.kind === 'file' || item.kind === 'attachment') return normalizeRel(item.path);
  return item.key || item.name || '';
}

function denyNote(item, reason) {
  return `[dışa aktarım reddedildi: ${itemKey(item)} — ${reason}]`;
}

// enforceMessages — model çağrısından HEMEN önce çalışır. Etiketli iletiler
// değerlendirilir; reddedilenin GÖVDESİ değiştirilir (içerik + görseller
// düşer), böylece aynı ileti sonraki turlarda da sızdırmaz. Döner:
// { ok, report, messages } — `ok:false` ise çağrı başlatılmamalıdır.
function enforceMessages(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const messages = Array.isArray(o.messages) ? o.messages : [];
  const now = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
  const items = taggedItems(messages);
  const sources = (Array.isArray(o.sources) ? o.sources : []).map(pluginItem).filter(Boolean);
  const report = evaluate({
    provider: o.provider,
    files: items,
    plugins: sources,
    policy: o.policy,
    now,
  });
  const deniedMap = new Map();
  for (const d of report.denied) {
    if (d.kind === 'provider') continue;
    deniedMap.set(d.kind + ':' + itemKey(d), d);
  }
  for (const m of messages) {
    if (!m || typeof m !== 'object' || !m.__outbound) continue;
    const item = { kind: m.__outbound.kind === 'attachment' ? 'attachment' : 'file', path: normalizeRel(m.__outbound.path) };
    const d = deniedMap.get(item.kind + ':' + item.path);
    if (!d) continue;
    // GÖVDE temizlenir: sır içeriği, yol notu ve varsa görsel baytları.
    m.content = denyNote(item, d.reason);
    delete m.images;
    m.__outboundDenied = d.code;
  }
  return { ok: report.ok, report, messages };
}

// refusal — ret hatası: mesaj + makine okunur alanlar. `outbound_refusal`
// kodu çağıranın (agent.js) özel `blocked` sonucuna eşlenir.
function refusal(report) {
  const reasons = (report && Array.isArray(report.denied) ? report.denied : [])
    .map((d) => `${itemKey(d) || d.name || '?'} — ${d.reason || d.code}`);
  const msg = 'Dışa aktarım reddedildi (politika ' + ((report && report.policyVersion) || '?') + '): '
    + (reasons.length ? reasons.join('; ') : 'izin verilmedi');
  const err = new Error(msg);
  err.outbound_refusal = (report && report.denied && report.denied.some((d) => d.kind === 'provider'))
    ? 'provider_not_allowed'
    : (report && report.policyError ? 'policy_invalid' : 'strict_denied');
  err.outbound_report = report || null;
  return err;
}

// ── defter/CLI okuma yüzü ───────────────────────────────────────────────────

// reportFromEvents — defterdeki `outbound` olaylarını TEK rapora indirger.
// CLI (`remona outbound`) ve run meta bu fonksiyonu kullanır; ikinci bir
// ayrıştırıcı yoktur.
function reportFromEvents(events) {
  const calls = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (ev && ev.type === 'outbound' && ev.payload && typeof ev.payload === 'object') calls.push(ev.payload);
  }
  let policyVersion = '';
  let policyFile = '';
  let strict = false;
  const providers = new Map();
  const sentFiles = new Set();
  const sentSources = new Set();
  const denied = new Map();
  const exceptions = new Map();
  let refused = 0;
  for (const c of calls) {
    if (c.policyVersion) policyVersion = String(c.policyVersion);
    if (c.policyFile) policyFile = String(c.policyFile);
    if (c.strict === true) strict = true;
    const pid = String(c.provider || '');
    providers.set(pid, (providers.get(pid) || 0) + 1);
    for (const f of (c.sent && Array.isArray(c.sent.files) ? c.sent.files : [])) sentFiles.add(String(f));
    for (const s of (c.sent && Array.isArray(c.sent.sources) ? c.sent.sources : [])) sentSources.add(String(s));
    for (const d of (Array.isArray(c.denied) ? c.denied : [])) {
      const key = String(d.kind || '') + ':' + (d.key || d.path || d.name || '');
      denied.set(key, {
        kind: String(d.kind || ''),
        key: String(d.key || d.path || d.name || ''),
        code: String(d.code || ''),
        reason: String(d.reason || ''),
      });
    }
    for (const e of (Array.isArray(c.exceptions) ? c.exceptions : [])) {
      const key = String(e.scope || '') + '|' + String(e.expiresAt || '');
      exceptions.set(key, {
        scope: String(e.scope || ''),
        reason: String(e.reason || ''),
        expiresAt: String(e.expiresAt || ''),
        status: String(e.status || ''),
        error: String(e.error || ''),
      });
    }
    if (c.refused === true) refused += 1;
  }
  return {
    calls: calls.length,
    refused,
    policyVersion,
    policyFile,
    strict,
    providers: [...providers.entries()].map(([id, n]) => ({ id, calls: n })),
    sent: { files: [...sentFiles].sort(), sources: [...sentSources].sort() },
    denied: [...denied.values()],
    exceptions: [...exceptions.values()],
  };
}

module.exports = {
  POLICY_FILE,
  POLICY_FORMAT,
  SECRET_DIRS,
  SECRET_FILE_RES,
  normalizePolicy,
  readPolicy,
  evaluate,
  tagMessage,
  taggedItems,
  enforceMessages,
  refusal,
  reportFromEvents,
  // saf yardımcılar (kapı/CLI tek kaynaktan sınar)
  digest,
  stableStringify,
  globMatch,
  secretName,
  normalizeRel,
  parseWhen,
};
