// reMona — sağlayıcı deposu (ANA SÜREÇ).
//
// Neden ayrı dosya: API anahtarları renderer'a HİÇ gitmez ve store.json'da
// (sohbetlerle birlikte, renderer'ın okuyabildiği yerde) durmaz. Kayıtlar
// userData/remona-desktop/providers.json içinde tutulur; renderer yalnız
// `publicProvider` görünümünü (anahtarsız) alır, istekleri de ana süreçteki
// sağlayıcı ağ geçidi üzerinden yapar.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { preset, createProvider, publicProvider, hasCredential } = require('./catalog');
const { isSealed, createVault } = require('./secrets');

const FILE_VERSION = 1;

// Model listesi önbelleğinin ömrü. Uç katalogları nadiren değişir; günde bir
// tazeleme her sağlayıcı için tek istek demek, ama süresiz önbellek yeni
// modellerin seçicide hiç görünmemesi demekti (açılış yalnız BOŞ listeyi
// çekiyordu). Ölçüt `modelsFetchedAt` damgasıdır.
const MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function isLoopbackUrl(raw) {
  try {
    const u = new URL(String(raw));
    const h = u.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

// dupKey — içe aktarmada çift kopyayı yakalayan anahtar: aynı ön ayar, aynı
// adres ve aynı ada sahip kayıt ikinci kez eklenmez.
function dupKey(p) {
  return [p.preset, p.baseUrl, p.name].map((s) => String(s || '').toLowerCase()).join('|');
}

// normalizeBaseUrl — kullanıcı adresi sonundaki "/" fazlalıkları ve boşlukları
// temizler; şema http/https olmalı (dosya/veri şemaları reddedilir).
function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  return s;
}

// keyOverPlainHttpAllowed — anahtar http üzerinden YALNIZCA bu makinedeki bir
// uca gönderilebilir (yerel vLLM/yerel sunucu gibi). Uzak bir http host'a
// anahtar yazmak istemeyiz: ağdaki biri okuyabilir.
function checkBaseForKey(baseUrl, hasKey) {
  if (!hasKey) return true;
  try {
    const u = new URL(baseUrl);
    if (u.protocol === 'https:') return true;
    return isLoopbackUrl(baseUrl);
  } catch {
    return false;
  }
}

// sanitizeMSet — model başına kullanıcı ayarları (Ayarlar → Model listesi →
// kalem). Bilinmeyen alan taşınmaz; sayılar sınırlanır, seviye listesi
// kısaltılır, eşleme JSON'u METİN olarak saklanır (çözümleme renderer'da:
// istek gövdesini renderer kurar).
const MSET_INPUTS = ['text', 'image', 'video', 'pdf'];
const MSET_CAPS = ['structured', 'webSearch', 'midSystem'];
function sanitizeMSet(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  if (raw.smart === false) out.smart = false;
  // Kullanıcının elle verdiği bağlam penceresi (akıllı yapılandırma kapalıyken).
  // Etkin değer model kaydındaki ctx'tir; buradaki değer "sağlayıcı meta'sını
  // ez" işaretidir ve model listesi tazelenirken geri uygulanır.
  const uctx = Number(raw.ctx);
  if (Number.isFinite(uctx) && uctx >= 1024 && uctx <= 1e9) out.ctx = Math.round(uctx);
  const maxOut = Number(raw.maxOut);
  if (Number.isFinite(maxOut) && maxOut > 0) out.maxOut = Math.min(Math.round(maxOut), 2e6);
  if (raw.inputs && typeof raw.inputs === 'object') {
    const inp = {};
    for (const k of MSET_INPUTS) if (typeof raw.inputs[k] === 'boolean') inp[k] = raw.inputs[k];
    if (Object.keys(inp).length) out.inputs = inp;
  }
  if (raw.caps && typeof raw.caps === 'object') {
    const caps = {};
    for (const k of MSET_CAPS) if (raw.caps[k] === true) caps[k] = true;
    if (Object.keys(caps).length) out.caps = caps;
  }
  if (Array.isArray(raw.levels)) {
    const seen = new Set();
    const lv = [];
    for (const v of raw.levels) {
      // Jeton sohbet tarafıyla AYNI biçime indirilir (app.js normEffort /
      // gateway effortLevels: boşluk at, küçük harfe indir, 24 karakter).
      // Aksi halde kayıtta "High" kalır, diyalog onu ham gösterir ama sohbet
      // 'high' okur — iki ekran aynı modelde farklı seviye listesi gösterir.
      const s = String(v == null ? '' : v).trim().toLowerCase().slice(0, 24);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      lv.push(s);
      if (lv.length >= 12) break;
    }
    if (lv.length) out.levels = lv;
  }
  if (typeof raw.mapping === 'string' && raw.mapping.trim()) out.mapping = raw.mapping.trim().slice(0, 2000);
  // Modelin kendi varsayılan efor seviyesi: kullanıcı
  // "Otomatik"te bıraktığında gönderilecek seviye. Boş = eski sözleşme
  // (hiçbir efor alanı gönderilmez). Jeton sohbet tarafıyla aynı biçime iner.
  const def = String(raw.defaultLevel == null ? '' : raw.defaultLevel).trim().toLowerCase().slice(0, 24);
  if (def) out.defaultLevel = def;
  return Object.keys(out).length ? out : null;
}

// SEARCH_KEY_FIELDS — uygulama web aramasının isteğe bağlı API anahtarı.
const SEARCH_KEY_FIELDS = ['customSearchKey'];

// SEARCH_URL_FIELDS — arama katmanının SIR OLMAYAN adres alanları.
// `searxngUrl`: kullanıcının kendi meta-arama sunucusu (ör. `http://127.0.0.1:8080`).
// `customSearchUrl`: kullanıcının kendi özel JSON/MCP arama ucu.
// Anahtarlardan farkı: değeri renderer'a GİDER (kullanıcı Ayarlar'da görüp
// düzenler); yalnız doğrulanır ve kimlik bilgisi/parametre parçaları atılır.
const SEARCH_URL_FIELDS = ['searxngUrl', 'customSearchUrl'];

// SEARCH_LIST_FIELDS — kimlik listesi tutan alanlar (S2).
//   `backendOrder`: kullanıcının tercih ettiği deneme sırası (alt küme olabilir;
//     verilmeyen kimlikler bugünkü yerini korur),
//   `backendOff`: hiç denenmeyecek arka uçlar.
// Değerler kısa kimliklerdir (`custom`, `searxng`, `wikipedia`, `stackexchange`);
// bilinmeyen kimliği ARAMA katmanı atar ve kullanıcıya söyler (depo sözlüğü bilmez).
const SEARCH_LIST_FIELDS = ['backendOrder', 'backendOff'];

// sanitizeBackendIds — kimlik listesi: küçük harf, güvenli karakter, tekilleştir,
// en çok 16 öğe. Bozuk/nesne girdiler sessizce değil, ATILARAK temizlenir.
function sanitizeBackendIds(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const v of raw) {
    const id = String(v == null ? '' : v).trim().toLowerCase();
    if (!/^[a-z0-9-]{1,24}$/.test(id)) continue;
    if (!out.includes(id)) out.push(id);
    if (out.length >= 16) break;
  }
  return out;
}

// sanitizeSearchUrl — adresi normalize eder: http/https zorunlu, kullanıcı adı
// ve parola ATILIR (URL içine gömülü sır diske yazılmasın), sorgu/çapa atılır,
// sondaki eğik çizgi kırpılır. Geçersizse '' döner (alan boş kalır).
function sanitizeSearchUrl(raw) {
  const s = String(raw == null ? '' : raw).trim().slice(0, 300);
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (!u.hostname) return '';
  const clean = new URL(u.origin + u.pathname.replace(/\/+$/, ''));
  return clean.href.replace(/\/+$/, '');
}

// sanitizeSearch — uygulama kendi web aramasının anahtarları. Sağlayıcı API
// anahtarıyla AYNI semantik: renderer'a sızmaz (yalnız "anahtar var mı" bilgisi
// gider), yalnız ana süreçteki arama modülü okur. Tanımsız/boş anahtar
// saklanmaz; uzunluk sınırlıdır.
function sanitizeSearch(raw) {
  const out = {};
  for (const f of SEARCH_KEY_FIELDS) out[f] = '';
  for (const f of SEARCH_URL_FIELDS) out[f] = '';
  for (const f of SEARCH_LIST_FIELDS) out[f] = [];
  if (!raw || typeof raw !== 'object') return out;
  for (const k of SEARCH_KEY_FIELDS) {
    if (typeof raw[k] === 'string' && raw[k].trim()) out[k] = raw[k].trim().slice(0, 300);
  }
  for (const k of SEARCH_URL_FIELDS) out[k] = sanitizeSearchUrl(raw[k]);
  for (const k of SEARCH_LIST_FIELDS) out[k] = sanitizeBackendIds(raw[k]);
  return out;
}

// publicSearch — renderer'a gösterilecek arama ayarı özeti: anahtarların DEĞERİ
// değil, yalnız "girilmiş mi" bilgisi. (Anahtar sızması olmasın.) Adres alanları
// sır olmadığı için DEĞERİYLE geçer.
function publicSearch(s) {
  const cur = s || {};
  const out = {};
  for (const f of SEARCH_KEY_FIELDS) out[f.replace(/Key$/, '')] = !!String(cur[f] || '').trim();
  for (const f of SEARCH_URL_FIELDS) out[f] = String(cur[f] || '');
  for (const f of SEARCH_LIST_FIELDS) out[f] = sanitizeBackendIds(cur[f]);
  return out;
}

const IMAGE_PROVIDERS = ['custom', 'mcp'];
const IMAGE_SIZES = ['1024x1024', '1536x1024', '1024x1536', '512x512'];

// sanitizeImageGen — görsel üretim modeli yapılandırması ve API anahtarı.
// Anahtar semantiği sağlayıcı/arama anahtarıyla AYNI: renderer'a sızmaz, yalnız
// ana süreçteki görsel üretim modülü (providers/imagegen.js) okur.
function sanitizeImageGen(raw) {
  const out = {
    enabled: false,
    provider: 'custom',
    baseUrl: '',
    apiKey: '',
    model: '',
    size: '1024x1024',
  };
  if (!raw || typeof raw !== 'object') return out;
  out.enabled = raw.enabled === true;
  if (typeof raw.provider === 'string' && IMAGE_PROVIDERS.includes(raw.provider.trim())) {
    out.provider = raw.provider.trim();
  }
  if (typeof raw.baseUrl === 'string' && raw.baseUrl.trim()) {
    out.baseUrl = normalizeBaseUrl(raw.baseUrl);
  }
  if (typeof raw.apiKey === 'string' && raw.apiKey.trim()) {
    out.apiKey = raw.apiKey.trim().slice(0, 400);
  }
  if (typeof raw.model === 'string' && raw.model.trim()) {
    out.model = raw.model.trim().slice(0, 200);
  }
  if (typeof raw.size === 'string' && IMAGE_SIZES.includes(raw.size.trim())) {
    out.size = raw.size.trim();
  }
  return out;
}

// publicImageGen — renderer'a gösterilecek görsel üretim ayarı özeti:
// API anahtarının DEĞERİ değil, yalnız `hasKey` (girilmiş mi) bilgisi döner.
function publicImageGen(ig) {
  const cur = sanitizeImageGen(ig);
  const keyOptional = cur.provider === 'mcp';
  const hasKey = Boolean(cur.apiKey);
  return {
    enabled: cur.enabled,
    provider: cur.provider,
    baseUrl: cur.baseUrl,
    model: cur.model,
    size: cur.size,
    hasKey,
    keyOptional,
    ready: Boolean(cur.enabled && (hasKey || keyOptional || (cur.provider === 'custom' && isLoopbackUrl(cur.baseUrl)))),
  };
}

// sanitizeOAuth — OAuth oturum kaydı. Jetonlar API anahtarı gibi yalnız ana
// süreçte durur (publicProvider yalnız özetini verir). Alan adları remona.net
// OAuth uçlarıyla birebir aynıdır.
function sanitizeOAuth(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const accessToken = typeof raw.accessToken === 'string' ? raw.accessToken.slice(0, 400) : '';
  if (!accessToken) return null;
  return {
    type: String(raw.type || 'remona').slice(0, 40),
    clientId: String(raw.clientId || '').slice(0, 60),
    accessToken,
    refreshToken: typeof raw.refreshToken === 'string' ? raw.refreshToken.slice(0, 400) : '',
    expiresAt: Number(raw.expiresAt) || 0,
    scope: String(raw.scope || '').slice(0, 120),
    account: String(raw.account || '').slice(0, 120),
  };
}

// sanitizeModelPrice — mağaza yayın fiyatının (remona.price / unitPrices)
// diske yazılan hâli. Token fiyatları $/1M SAYISALDIR (in/cached/write/out);
// token dışı modellerde {unit, value} metni gelir. Sınırlar: 4 birim fiyatı,
// kısa metinler — providers.json şişmesin, uydurma fiyat üretilmesin.
function sanitizeModelPrice(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const k of ['in', 'cached', 'write', 'out']) {
    const v = Number(raw[k]);
    if (Number.isFinite(v) && v >= 0 && v <= 1e6) out[k] = v;
  }
  if (typeof raw.unit === 'string' && raw.unit.trim()) out.unit = raw.unit.trim().slice(0, 20);
  if (typeof raw.value === 'string' && raw.value.trim()) out.value = raw.value.trim().slice(0, 80);
  return Object.keys(out).length ? out : null;
}

// sanitizeEffort — modelin düşünme eforu yeteneğinin diske yazılan hâli
// (kanonik: {supported, levels}). Gateway bu biçimi üretir; depo aynı sözleşmeyi
// ZORUNLU kılar: `effort` ya nesne ya hiç yoktur. Ham dizi/metin (uçtan öyle
// gelirse) burada taşınmaz — renderer nesne bekler, dizi görürse "hiç desteklemiyor"
// sanıp tüm efor seviyelerini kilitlerdi. `supported:false` boş listeyle saklanır
// (model eforu yok bilgisi kaybolmasın); seviye listesi en fazla 12 öğe.
function sanitizeEffort(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const supported = raw.supported !== false;
  const levels = [];
  const seen = new Set();
  for (const x of Array.isArray(raw.levels) ? raw.levels : []) {
    const s = String(x === undefined || x === null ? '' : x).trim().toLowerCase().slice(0, 24);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    levels.push(s);
    if (levels.length >= 12) break;
  }
  return { supported, levels };
}

function sanitizeUnitPrices(list) {
  const out = [];
  for (const u of Array.isArray(list) ? list : []) {
    const amount = Number(u && u.amount);
    if (!u || !Number.isFinite(amount) || amount < 0) continue;
    out.push({
      type: String(u.type || '').slice(0, 20),
      label: String(u.label || '').slice(0, 40),
      amount,
    });
    if (out.length >= 4) break;
  }
  return out.length ? out : null;
}

function sanitizeModels(list) {
  const out = [];
  const seen = new Set();
  for (const m of Array.isArray(list) ? list : []) {
    const id = String((m && m.id) || '').trim().slice(0, 200);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const rec = { id, name: String((m && m.name) || id).trim().slice(0, 200) || id };
    // Uç /v1/models meta'sı (varsa) korunur: görsel yeteneği + efor
    // merdiveni + vendor bağlam penceresi (ctx, token).
    if (m && typeof m.vision === 'boolean') rec.vision = m.vision;
    const effort = sanitizeEffort(m && m.effort);
    if (effort) rec.effort = effort;
    // Modelin yerel protokolü (`chat`/`responses`/`Messages`) — isteğin
    // doğru uca yönlenmesi buna bağlıdır.
    if (m && ['chat', 'responses', 'anthropic'].includes(m.protocol)) rec.protocol = m.protocol;
    const ctx = Number(m && m.ctx);
    if (Number.isFinite(ctx) && ctx >= 1024 && ctx <= 1e9) rec.ctx = Math.round(ctx);
    // Kullanılabilirlik (mağaza meta'sı): araç çağırma coder modu için zorunlu
    // (toolCall === false olan model coder koşusuna giremez); düşünce ve
    // çıktı tavanı model ayarlarını besler.
    if (m && typeof m.toolCall === 'boolean') rec.toolCall = m.toolCall;
    if (m && typeof m.reasoning === 'boolean') rec.reasoning = m.reasoning;
    const maxOut = Number(m && m.maxOutput);
    if (Number.isFinite(maxOut) && maxOut >= 256 && maxOut <= 1e7) rec.maxOutput = Math.round(maxOut);
    // Mağaza yayın fiyatı (remona bloğu): model seçicide rozet olarak görünür.
    const price = sanitizeModelPrice(m && m.price);
    if (price) rec.price = price;
    const units = sanitizeUnitPrices(m && m.unitPrices);
    if (units) rec.unitPrices = units;
    // Ücretsiz hat / fiyatlanmamış kayıt işaretleri: fiyat rozeti katalogdan okunur.
    if (m && m.free === true) rec.free = true;
    if (m && m.priced === false) rec.priced = false;
    // kullanıcı bu modeli listeden çıkardı (Ayarlar → Model listesi anahtarı)
    if (m && m.enabled === false) rec.enabled = false;
    // model başına kullanıcı ayarları (kalem diyaloğu)
    const ms = sanitizeMSet(m && m.mset);
    if (ms) rec.mset = ms;
    out.push(rec);
    if (out.length >= 800) break;
  }
  return out;
}

class ProviderStore {
  constructor({ dir, log = () => {}, vault = createVault() }) {
    this.file = path.join(dir, 'providers.json');
    this.log = log;
    // Sır kasası: `safeStorage` app hazır olmadan çalışmaz; bu yüzden hazır
    // olana dek anahtarlar ŞİFRELİ dosyada kilitli kalır (silinmez).
    this.vault = vault;
    // Kayıt başına çözülemeyen zarflar: WeakMap — JSON'a/kopyalara sızmaz.
    this.sealed = new WeakMap();
    this.sealedSearch = {};
    this.sealedImage = {};
    // Yükleme sırasında diskte DÜZ METİN sır sayısı: yalnız bunlar göç ettirilir
    // (her açılışta yeniden şifreleyip dosyayı yazmayalım).
    this.loadPlaintextSecrets = 0;
    this.dirty = false;
    this.providers = [];
    // Uygulama kendi web araması için yapılandırma (SearXNG / özel arama ucu).
    // Anahtar semantiği sağlayıcı API anahtarıyla AYNI: renderer'a sızmaz.
    this.search = sanitizeSearch(null);
    this.imageGen = sanitizeImageGen(null);
    this.loaded = false;
    this.load();
  }

  // ── sır kasası yardımcıları ────────────────────────────────────────────
  //
  // KURAL: dosyadaki `enc:v1:` zarfları ASLA "anahtar yok" gibi davranmaz.
  // Kasa yoksa/çözülemezse değer bellekte boş görünür ama kayıt kilitli
  // işaretlenir ve zarf YENİDEN YAZIMDA KORUNUR (veri kaybı yok).

  vaultAvailable() {
    try { return this.vault.available() === true; } catch { return false; }
  }

  // secretState — Ayarlar/CLI için ÖZET (sır değeri taşımaz).
  secretState() {
    const available = this.vaultAvailable();
    let locked = 0;
    let sealed = 0;
    for (const rec of this.providers) {
      if (rec.keyLocked) locked++;
      const bag = this.sealed.get(rec);
      if (bag) sealed += Object.keys(bag).length;
    }
    sealed += Object.keys(this.sealedSearch).length + Object.keys(this.sealedImage).length;
    return {
      available,
      backend: available ? String(this.vault.backend ? this.vault.backend() : '') : '',
      locked,
      sealed,
      fallback: !available,
      // Dosyaya yazılan biçim: kasa varsa şifreli, yoksa 0600 düz metin.
      file: available ? 'safeStorage-v1' : 'plaintext-0600',
    };
  }

  // decodeSecret — zarfı açar; açılamazsa zarfı `bag`te SAKLAYAR.
  decodeSecret(value, bag, field) {
    if (!isSealed(value)) {
      if (typeof value === 'string' && value.trim()) this.loadPlaintextSecrets++;
      return typeof value === 'string' ? value : '';
    }
    if (!this.vaultAvailable()) {
      bag[field] = value;
      return '';
    }
    try {
      return String(this.vault.open(value));
    } catch (e) {
      bag[field] = value;
      this.log('sır çözülemedi (' + field + '): ' + String((e && e.message) || e)
        + ' — anahtar yeniden girilmeli (Ayarlar → Model ayarları)');
      return '';
    }
  }

  // decodeRecord — ham kaydın sırlarını çözer (kaydı MUTASYONA uğratmaz).
  decodeRecord(raw) {
    const sealed = {};
    const out = { ...raw };
    out.apiKey = this.decodeSecret(raw.apiKey, sealed, 'apiKey');
    if (raw.oauth && typeof raw.oauth === 'object') {
      out.oauth = { ...raw.oauth };
      out.oauth.accessToken = this.decodeSecret(raw.oauth.accessToken, sealed, 'oauth.accessToken');
      out.oauth.refreshToken = this.decodeSecret(raw.oauth.refreshToken, sealed, 'oauth.refreshToken');
    }
    return { raw: out, sealed };
  }

  // applySealed — kilitli kaydı işaretler. OAuth meta verisi (hesap, bitiş)
  // görünür kalır; yalnız jetonlar boştur. `sanitizeOAuth` accessToken
  // olmadan null döndüğü için burada elle kurulur.
  applySealed(rec, sealed, raw) {
    const oauthSealed = !!(sealed['oauth.accessToken'] || sealed['oauth.refreshToken']);
    rec.keyLocked = !!(sealed.apiKey || sealed['oauth.accessToken']);
    if (oauthSealed) {
      if (!rec.oauth) {
        const o = (raw && raw.oauth) || {};
        rec.oauth = {
          type: String(o.type || 'remona').slice(0, 40),
          clientId: String(o.clientId || '').slice(0, 60),
          accessToken: '',
          refreshToken: '',
          expiresAt: Number(o.expiresAt) || 0,
          scope: String(o.scope || '').slice(0, 120),
          account: String(o.account || '').slice(0, 120),
          locked: true,
        };
      } else {
        rec.oauth.locked = true;
      }
    }
    if (Object.keys(sealed).length) this.sealed.set(rec, sealed);
  }

  // encodeSecret — yazımda zarf üretir. Kilitli zarf varsa ve bellekte yeni
  // değer yoksa zarf AYNEN korunur. Kasa yoksa 0600 düz metne düşer (uyarılı).
  encodeSecret(plain, sealedValue, field) {
    if (sealedValue && !plain) return sealedValue;
    if (!plain) return '';
    if (this.vaultAvailable()) {
      try { return this.vault.seal(plain); }
      catch (e) {
        this.log('sır şifrelenemedi (' + field + '), düz metne düşüldü: ' + String((e && e.message) || e));
      }
    }
    this.savePlaintext = true;
    return plain;
  }

  encodeRecord(rec) {
    const bag = this.sealed.get(rec) || {};
    const out = { ...rec };
    // İç işaretler dosyaya yazılmaz.
    delete out.keyLocked;
    out.apiKey = this.encodeSecret(rec.apiKey, bag.apiKey, 'apiKey');
    if (rec.oauth) {
      out.oauth = { ...rec.oauth };
      delete out.oauth.locked;
      out.oauth.accessToken = this.encodeSecret(rec.oauth.accessToken, bag['oauth.accessToken'], 'oauth.accessToken');
      out.oauth.refreshToken = this.encodeSecret(rec.oauth.refreshToken, bag['oauth.refreshToken'], 'oauth.refreshToken');
    } else if (bag['oauth.accessToken']) {
      // Meta veri kaybolsa bile zarf korunur (sır silinmez).
      out.oauth = {
        type: 'remona', clientId: '', accessToken: bag['oauth.accessToken'],
        refreshToken: bag['oauth.refreshToken'] || '', expiresAt: 0, scope: '', account: '',
      };
    }
    return out;
  }

  encodeSearch() {
    const out = { ...this.search };
    for (const f of SEARCH_KEY_FIELDS) {
      out[f] = this.encodeSecret(this.search[f], this.sealedSearch[f], 'search.' + f);
    }
    return out;
  }

  encodeImageGen() {
    return {
      ...this.imageGen,
      apiKey: this.encodeSecret(this.imageGen.apiKey, this.sealedImage.apiKey, 'imageGen.apiKey'),
    };
  }

  // unlockSecrets — `app.whenReady()` SONRASI çağrılır (main.js). safeStorage
  // o zamana dek kullanılamaz. Dosya yeniden okunur (şifreli kayıtlar çözülür)
  // ve diskte düz metin sır varsa BİR KEZ şifrelenir. Bekleyen yazım varsa
  // (dirty) yeniden okuma yapılmaz — bellek kazanır.
  unlockSecrets() {
    if (!this.vaultAvailable()) {
      this.log('sır kasası yok: anahtarlar 0600 düz metin olarak saklanacak (Ayarlar → Genel uyarır)');
      return false;
    }
    if (!this.dirty) this.load();
    if (this.loadPlaintextSecrets > 0) {
      if (this.save()) this.log('sır göçü tamam: düz metin anahtarlar OS kasasına şifrelendi');
      else this.log('sır göçü YAZILAMADI: anahtarlar düz metin kaldı');
    }
    return true;
  }


  // load — bozuk/okunamaz providers.json "sağlayıcı yok" gibi DÖNMÜYOR:
  // eski davranış catch → [] idi, yani bir okuma hatası TÜM sağlayıcıları ve
  // TÜM API anahtarlarını ekrandan siliyor, sonraki her save() boş listeyi
  // diske yazıyordu (sessiz, geri dönüşsüz anahtar kaybı). Bozuk dosya
  // karantina altına alınır ve en son sağlam yedekten geri yüklenir; geri
  // yükleme başarısız olursa save() reddedilir (this.loaded false kalır).
  load() {
    const dir = path.dirname(this.file);
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if (!(e && e.code === 'ENOENT')) {
        this.log('providers.json okunamadı: ' + String((e && e.message) || e));
        try { fs.renameSync(this.file, this.file + '.corrupt-' + Date.now()); } catch { /* yoksay */ }
        raw = this.readBackup(dir);
      }
    }
    // Her yüklemede zarf defterleri SIFIRLANIR: dosya tek doğruluk kaynağıdır
    // (kasa sonradan açıldığında yeniden okuma kilitli kayıtları çözer).
    this.sealed = new WeakMap();
    this.sealedSearch = {};
    this.sealedImage = {};
    this.loadPlaintextSecrets = 0;
    this.savePlaintext = false;
    this.dirty = false;
    try {
      const list = raw && Array.isArray(raw.providers) ? raw.providers : [];
      this.providers = [];
      for (const item of list) {
        const decoded = this.decodeRecord(item);
        const rec = this.normalizeRecord(decoded.raw);
        if (!rec) continue;
        this.applySealed(rec, decoded.sealed, item);
        this.providers.push(rec);
      }
      // Kaldırılmış ön ayara bağlı kayıtlar (ör. eski köprü sağlayıcısı)
      // normalizasyonda düşer — sessiz kayıp gibi görünmesin diye loglanır.
      if (list.length > this.providers.length) {
        this.log('desteklenmeyen ön ayara bağlı sağlayıcı kaydı yok sayıldı: ' + (list.length - this.providers.length));
      }
      // Arama anahtarları üst düzey `search` bloğunda durur; dosya yoksa
      // boş kalır (anahtarsız katman devreye girer).
      const searchRaw = (raw && raw.search && typeof raw.search === 'object') ? { ...raw.search } : null;
      if (searchRaw) {
        for (const f of SEARCH_KEY_FIELDS) {
          searchRaw[f] = this.decodeSecret(searchRaw[f], this.sealedSearch, f);
        }
      }
      this.search = sanitizeSearch(searchRaw);
      // Görsel üretim modeli ve API anahtarı üst düzey `imageGen` bloğunda durur.
      const imageRaw = (raw && raw.imageGen && typeof raw.imageGen === 'object') ? { ...raw.imageGen } : null;
      if (imageRaw) {
        imageRaw.apiKey = this.decodeSecret(imageRaw.apiKey, this.sealedImage, 'apiKey');
      }
      this.imageGen = sanitizeImageGen(imageRaw);
      this.loaded = true;
    } catch (e) {
      this.log('providers.json çözümlenemedi: ' + String((e && e.message) || e));
      this.providers = [];
      this.loaded = false;
    }
    return this.providers;
  }

  // readBackup — en yeni sağlam providers.json.bak-<ts> dosyasını döner.
  readBackup(dir) {
    let baks = [];
    try {
      baks = fs.readdirSync(dir)
        .filter((f) => /^providers\.json\.bak-\d+$/.test(f))
        .sort((a, b) => Number(b.split('-').pop()) - Number(a.split('-').pop()));
    } catch { return null; }
    for (const b of baks) {
      try {
        const data = JSON.parse(fs.readFileSync(path.join(dir, b), 'utf8'));
        if (Array.isArray(data && data.providers)) {
          this.log('yedekten geri yüklendi: ' + b);
          return data;
        }
      } catch { /* sonraki yedeğe bak */ }
    }
    this.log('geri yüklenebilir sağlayıcı yedeği yok');
    return null;
  }

  save() {
    // Depo hiç yüklenemediyse diske yazmak, sağlayıcıları kalıcı olarak
    // ezer. Yazmayı reddet.
    if (!this.loaded) {
      this.log('kayıt reddedildi: sağlayıcı dosyası okunamadı (veri ezilmesin diye)');
      return false;
    }
    const file = this.file;
    // Yazım başladı: `unlockSecrets` yeniden okumayı atlar (bellek kazanır).
    this.dirty = true;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    // Sırlar son anda zarflanır: bellek açık anahtarla çalışır, disk yalnız
    // `enc:v1:` görür (kasa varsa). Kilitli zarflar aynen korunur.
    this.savePlaintext = false;
    const payload = {
      version: FILE_VERSION,
      savedAt: Date.now(),
      // Dosya biçimi işareti: bir sonraki açılışta göç gerekip gerekmediği
      // tahminle değil, kayıtla anlaşılır.
      secrets: this.vaultAvailable() ? 'safeStorage-v1' : 'plaintext-0600',
      providers: this.providers.map((rec) => this.encodeRecord(rec)),
      search: this.encodeSearch(),
      imageGen: this.encodeImageGen(),
    };
    const body = JSON.stringify(payload, null, 2);
    // Yaz + fsync + rename: rename atomiktir ama dayanıklı değildir; fsync
    // olmadan güç kesintisi boş/yarım providers.json bırakabiliyordu.
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, body, { encoding: 'utf8', mode: 0o600 });
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // Yedek: üst üste yazmadan önceki sürümü sakla (kurtarma yolu).
    try {
      if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak-' + Date.now());
      const all = fs.readdirSync(path.dirname(file))
        .filter((f) => /^providers\.json\.bak-\d+$/.test(f))
        .sort((a, b) => Number(b.split('-').pop()) - Number(a.split('-').pop()));
      for (const old of all.slice(5)) {
        try { fs.unlinkSync(path.join(path.dirname(file), old)); } catch { /* yoksay */ }
      }
    } catch { /* yedek alınamazsa yazım sürer */ }
    fs.renameSync(tmp, file);
    this.dirty = false;
    this.loadPlaintextSecrets = 0;
    if (this.savePlaintext) {
      this.log('UYARI: sırlar düz metin yazıldı (OS kasası yok) — dosya 0600');
    }
    return true;
  }

  // normalizeRecord — diskten/istekten gelen kaydı bilinen alanlara indirger.
  // Bilinmeyen alan TAŞINMAZ (ileri sürüm uyumu ayrı iş), kimlik yoksa atanır.
  //
  // fromImport=true iken paket güvensiz sayılır: platform bayrağı YALNIZ ön ayardan gelir,
  // ad ve anahtar ipucu da ön ayara sabitlenir. Aksi hâlde bir paket bilinen
  // etiketle kendi adresini taşır ve kullanıcı gerçek anahtarı saldırgana yazar.
  normalizeRecord(raw, fromImport = false) {
    if (!raw || typeof raw !== 'object') return null;
const p = preset(raw.preset);
      if (!p) return null;
      const baseUrl = normalizeBaseUrl(raw.baseUrl) || normalizeBaseUrl(p.baseUrl);
      // İçe aktarımda paket, ön ayarın VARSAYILAN adresinden farklı bir adres
      // getiriyorsa bu bilgi ADDA GÖRÜNMELİ: aksi hâlde istek farklı sunucuya
      // gider ama kullanıcı satırı tanıdık görür. Ad, adresin host'uyla güncellenir.
      let displayName = raw.name || p.label;
      if (fromImport && baseUrl && baseUrl !== normalizeBaseUrl(p.baseUrl)) {
        let host = '';
        try { host = new URL(baseUrl).host; } catch { host = ''; }
        displayName = host ? `${p.label} (${host})` : p.label;
      }
      // Eski sürümün yazdığı görünen ad yeni etikete çevrilir; kullanıcı kaydı
      // elle adlandırdıysa dokunulmaz.
      const rec = {
      id: /^p_[A-Za-z0-9_-]{4,40}$/.test(String(raw.id || '')) ? String(raw.id) : this.newId(),
      preset: p.id,
      baseUrl,
      name: String((fromImport ? displayName : (raw.name || p.label)) || '').trim().slice(0, 80) || p.label,
      // API biçimi (Ayarlar → Model ayarları): ön ayardan gelir, kullanıcı
      // özel uçlarda değiştirebilir (Chat Completions ↔ Messages API).
      kind: (raw.kind === 'anthropic' || raw.kind === 'openai') ? raw.kind : p.kind,
      auth: p.auth,
      keyHint: (fromImport ? p.keyHint : (raw.keyHint || p.keyHint)).slice(0, 40),
      keyOptional: raw.keyOptional === true || p.keyOptional === true,
      vision: raw.vision === undefined ? p.vision !== false : raw.vision === true,
      // agent paketten açılamaz: yerel ajan döngüsüne yönlendirme yapılandır-
      // ma ve ön ayarın allowAgent izni olmadan etkinleştirilemez.
      agent: (!fromImport && p.allowAgent === true && raw.agent === true) ? true : p.agent === true,
      // reMona Platform (mağaza): ön ayardan gelir; coder turlarını işaretler
      // ve istatistik ekranındaki kullanım penceresi panelini açar.
      platform: p.platform === true,
      // Görünürlük (publicProvider.hidden): kayıt düzeyinde AÇIK bayrak ön
      // ayarı ezer; yoksa ön ayarın varsayılanı geçerlidir (catalog.isHidden).
      ...(raw.hidden === true || raw.hidden === false ? { hidden: raw.hidden } : {}),
      enabled: raw.enabled !== false,
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.slice(0, 400) : '',
      // İsteğe bağlı kuruluş/workspace kimliği (sır değildir).
      orgId: typeof raw.orgId === 'string' ? raw.orgId.trim().slice(0, 64) : '',
      // OAuth oturumu (reMona Platform girişi): jetonlar anahtarı yerine
      // geçer, aynı kurallarla saklanır ve publicProvider'a SIZMAZ.
      oauth: sanitizeOAuth(raw.oauth),
      models: sanitizeModels(raw.models),
      modelsFetchedAt: Number(raw.modelsFetchedAt) || 0,
      lastTest: raw.lastTest && typeof raw.lastTest === 'object' ? raw.lastTest : null,
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Number(raw.updatedAt) || Date.now(),
    };
    return rec;
  }

  newId() {
    return 'p_' + crypto.randomBytes(5).toString('hex');
  }

  get(id) {
    return this.providers.find((p) => p.id === String(id || '')) || null;
  }

  list() {
    return this.providers.map(publicProvider).filter(Boolean);
  }

  listRaw() {
    return this.providers;
  }

  // getSearch — arama anahtarlarının TAM hâli. Yalnız ana süreçteki arama
  // modülü çağırır; renderer'a sızmaz (orada publicSearch görünür).
  getSearch() {
    const out = {};
    for (const f of SEARCH_KEY_FIELDS) out[f] = '';
    for (const f of SEARCH_URL_FIELDS) out[f] = '';
    for (const f of SEARCH_LIST_FIELDS) out[f] = [];
    return Object.assign(out, this.search || {});
  }

  // searchInfo — renderer'a güvenli özet (anahtarların yalnız varlık bilgisi).
  searchInfo() {
    return publicSearch(this.search);
  }

  // setSearch — arama anahtarlarını günceller. Boş gönderilen alan SİLİNİR
  // (kullanıcı anahtarı kaldırmak isteyebilir); değişiklik yoksa yazma olmaz.
  setSearch(patch = {}) {
    const cur = this.getSearch();
    const next = {};
    for (const f of SEARCH_KEY_FIELDS) {
      next[f] = typeof patch[f] === 'string' ? patch[f].trim().slice(0, 300) : cur[f];
    }
    // Adres alanları: gönderilen değer doğrulanır (geçersizse alan temizlenir),
    // GÖNDERİLMEYEN alan korunur — anahtar güncellemek searxngUrl'ü silmemeli.
    // "Temizle" demek boş dize göndermektir.
    for (const f of SEARCH_URL_FIELDS) {
      next[f] = patch[f] === undefined ? cur[f] : sanitizeSearchUrl(patch[f]);
    }
    // Kimlik listeleri: dizi gönderilirse doğrulanır, gönderilmezse korunur.
    // Boş DİZİ "listeyi temizle" demektir (varsayılan sıra geçerli olur).
    for (const f of SEARCH_LIST_FIELDS) {
      next[f] = patch[f] === undefined ? cur[f] : sanitizeBackendIds(patch[f]);
    }
    const fields = SEARCH_KEY_FIELDS.concat(SEARCH_URL_FIELDS, SEARCH_LIST_FIELDS);
    if (!fields.some((f) => JSON.stringify(next[f]) !== JSON.stringify(cur[f]))) return this.searchInfo();
    // Anahtar alanı gönderildiyse eski kilitli zarf geçersizdir ("girilen değer
    // kazanır"); gönderilmeyen alanın zarfı korunur.
    for (const f of SEARCH_KEY_FIELDS) {
      if (patch[f] !== undefined) delete this.sealedSearch[f];
    }
    this.search = sanitizeSearch(next);
    this.save();
    return this.searchInfo();
  }

  // getImageGen — görsel üretim yapılandırmasının TAM hâli (API anahtarı dahil).
  // Yalnız ana süreçteki görsel üretim modülü (providers/imagegen.js) ve ağ
  // geçidi çağırır; renderer'a sızmaz.
  getImageGen() {
    return sanitizeImageGen(this.imageGen);
  }

  // imageGenInfo — renderer'a güvenli özet (anahtarın yalnız varlık bilgisi).
  imageGenInfo() {
    return publicImageGen(this.imageGen);
  }

  // isImageGenReady — görsel üretimi etkin ve kullanıma hazır mı?
  isImageGenReady() {
    return publicImageGen(this.imageGen).ready === true;
  }

  // setImageGen — görsel üretim yapılandırmasını ve API anahtarını günceller.
  // `clearKey: true` anahtarı siler; `apiKey: '••••'` veya tanımsız gönderilirse
  // mevcut anahtar korunur.
  setImageGen(patch = {}) {
    if (!patch || typeof patch !== 'object') return { ok: true, ...this.imageGenInfo() };
    const cur = this.getImageGen();
    const draft = { ...cur };
    if (patch.enabled !== undefined) draft.enabled = patch.enabled === true;
    if (typeof patch.provider === 'string' && IMAGE_PROVIDERS.includes(patch.provider.trim())) {
      draft.provider = patch.provider.trim();
    }
    if (patch.baseUrl !== undefined) {
      const rawUrl = String(patch.baseUrl || '').trim();
      if (!rawUrl) {
        draft.baseUrl = '';
      } else {
        const b = normalizeBaseUrl(rawUrl);
        if (!b) return { ok: false, error: 'geçersiz uç nokta adresi — http(s)://… biçiminde olmalı' };
        draft.baseUrl = b;
      }
    }
    if (patch.model !== undefined) {
      draft.model = String(patch.model || '').trim().slice(0, 200);
    }
    if (typeof patch.size === 'string' && IMAGE_SIZES.includes(patch.size.trim())) {
      draft.size = patch.size.trim();
    }
    let keyTouched = false;
    if (patch.clearKey === true || patch.apiKey === '') {
      draft.apiKey = '';
      keyTouched = true;
    } else if (typeof patch.apiKey === 'string') {
      const val = patch.apiKey.trim();
      keyTouched = true;
      if (val && !/^[•*]{4,}$/.test(val)) {
        draft.apiKey = val.slice(0, 400);
      }
    }
    if (draft.baseUrl && !checkBaseForKey(draft.baseUrl, !!draft.apiKey)) {
      return { ok: false, error: 'anahtar düz http ile yalnız bu makinedeki bir uca gönderilebilir (https kullanın)' };
    }
    if (keyTouched) delete this.sealedImage.apiKey;
    this.imageGen = sanitizeImageGen(draft);
    if (!this.save()) return { ok: false, error: 'sağlayıcı dosyasına yazılamadı' };
    return { ok: true, ...this.imageGenInfo() };
  }

  // create — katalog ön ayarından yeni sağlayıcı. Aynı ön ayardan birden çok
  // kayıt olabilir (iki farklı uç/hesap gibi); ad otomatik numaralanır.
  create({ presetId, name, baseUrl, apiKey, agent, vision } = {}) {
    const p = preset(presetId);
    if (!p) return { ok: false, error: 'bilinmeyen sağlayıcı ön ayarı: ' + presetId };
    const rec = createProvider(p.id, {
      id: this.newId(),
      name: name || this.uniqueName(p.label),
      // update() adresi normalizeBaseUrl'dan geçiriyordu; create() geçirmiyordu
      // — bu yüzden create ile eklenen bir kayıt "file:///…" ya da sorgu
      // dizesi taşıyabiliyor, sonraki açılışta normalizeRecord sessizce
      // ön ayar adresine çeviriyordu (etkin ama kalıcı bozuk kayıt).
      baseUrl: normalizeBaseUrl(baseUrl) || normalizeBaseUrl(p.baseUrl),
      agent,
      vision,
    });
    const keyErr = this.applyKey(rec, apiKey, { allowEmpty: true });
    if (keyErr) return { ok: false, error: keyErr };
    if (!rec.baseUrl) return { ok: false, error: 'adres gerekli' };
    if (!checkBaseForKey(rec.baseUrl, !!rec.apiKey)) {
      return { ok: false, error: 'anahtar düz http ile yalnız bu makinedeki bir uca gönderilebilir (https kullanın)' };
    }
    this.providers.push(rec);
    this.save();
    return { ok: true, provider: publicProvider(rec) };
  }

  uniqueName(base) {
    const taken = new Set(this.providers.map((p) => p.name));
    if (!taken.has(base)) return base;
    for (let i = 2; i < 100; i++) {
      const n = `${base} ${i}`;
      if (!taken.has(n)) return n;
    }
    return base;
  }

  // applyKey — anahtar semantiği: boş/verilmemiş = mevcut anahtar korunur;
  // '••••' (maskeli yer tutucu) = korunur; clearKey = silinir.
  applyKey(rec, apiKey, { allowEmpty = true } = {}) {
    if (typeof apiKey !== 'string') return null;
    const val = apiKey.trim();
    if (!val) return null;
    if (/^[•*]{4,}$/.test(val)) return null;
    rec.apiKey = val.slice(0, 400);
    // Yeni anahtar, eski kilitli zarfı geçersiz kılar (yoksa yazımda zarf
    // korunur ve yeni anahtar hiç diske inmezdi).
    const bag = this.sealed.get(rec);
    if (bag) delete bag.apiKey;
    if (rec.keyLocked) rec.keyLocked = false;
    return null;
  }

  // update — yamayı ÖNCE bir kopyaya uygular, doğrulama geçerse kayda
  // yazar. Eskiden alanlar sırayla KAYDA yazılıyor, doğrulama sonradan
  // yapılıyordu: `update(id, {clearKey:true, kind:'bogus'})` anahtarı silip
  // hata döndürüyor, sonraki herhangi bir save() o silinmeyi kalıcılaştırıyordu.
  update(id, patch = {}) {
    const rec = this.get(id);
    if (!rec) return { ok: false, error: 'sağlayıcı bulunamadı' };
    const draft = { ...rec, models: rec.models.map((m) => ({ ...m })) };
    if (patch.name !== undefined) {
      const n = String(patch.name || '').trim().slice(0, 80);
      if (!n) return { ok: false, error: 'ad boş olamaz' };
      draft.name = n;
    }
    if (patch.baseUrl !== undefined) {
      const b = normalizeBaseUrl(patch.baseUrl);
      if (!b) return { ok: false, error: 'geçersiz adres — http(s)://… biçiminde olmalı' };
      draft.baseUrl = b;
      // Adres değiştiyse OAuth jtonları eski siteye ait kalır: bağlantı
      // düşer, kullanıcı yeni adreste yeniden giriş yapar (suni 401 yerine
      // dürüst "bağlı değil" durumu).
      if (b !== rec.baseUrl) draft.oauth = null;
    }
    const keyTouched = patch.clearKey === true || typeof patch.apiKey === 'string';
    if (patch.clearKey === true) draft.apiKey = '';
    else this.applyKey(draft, patch.apiKey);
    // İsteğe bağlı kuruluş/workspace kimliği.
    if (patch.orgId !== undefined) draft.orgId = String(patch.orgId || '').trim().slice(0, 64);
    if (patch.kind !== undefined) {
      if (patch.kind !== 'openai' && patch.kind !== 'anthropic') {
        return { ok: false, error: 'bilinmeyen API biçimi: ' + String(patch.kind).slice(0, 20) };
      }
      draft.kind = patch.kind;
    }
    // Model listesindeki tek bir modeli aç/kapat (Ayarlar → Model listesi).
    if (patch.modelEnabled && typeof patch.modelEnabled === 'object') {
      const mid = String(patch.modelEnabled.id || '');
      const m = draft.models.find((x) => x.id === mid);
      if (!m) return { ok: false, error: 'model bulunamadı: ' + mid.slice(0, 80) };
      if (patch.modelEnabled.enabled === false) m.enabled = false;
      else delete m.enabled;
    }
    // Model başına ayarlar (kalem diyaloğu): boş nesne = ayarları temizle.
    if (patch.modelSettings && typeof patch.modelSettings === 'object') {
      const mid = String(patch.modelSettings.id || '');
      const m = draft.models.find((x) => x.id === mid);
      if (!m) return { ok: false, error: 'model bulunamadı: ' + mid.slice(0, 80) };
      // Etkin bağlam penceresi model kaydında tutulur (gösterge onu okur).
      if (patch.modelSettings.ctx !== undefined) {
        const n = Number(patch.modelSettings.ctx);
        if (Number.isFinite(n) && n >= 1024 && n <= 1e9) m.ctx = Math.round(n);
        else delete m.ctx;
      }
      const ms = sanitizeMSet(patch.modelSettings.mset);
      if (ms) {
        // Bağlam penceresi "elle ayar" işareti (mset.ctx): akıllı yapılandırma
        // kapalıyken her değer, açıkken yalnız uçtan türetilenden FARKLI değer
        // bu işareti alır (karar renderer'da). İşaret model listesi yeniden
        // çekilirken (setModels) sağlayıcı meta'sını ezer.
        if (ms.smart === false || ms.ctx !== undefined) {
          if (m.ctx) ms.ctx = m.ctx;
          else delete ms.ctx;
        }
        m.mset = ms;
      } else delete m.mset;
    }
    // Elle model ekleme ("+ Model ekle"): "Modelleri çek" ucu listeler; uçta
    // listelenmeyen (proxy arkası / yeni yayın) modeller buraya elle girilir.
    // Sanitizasyon setModels ile AYNI kaynak: geçersiz tanım kayda girmeden
    // reddedilir, yinelenen kimlik hata döndürür.
    if (patch.modelAdd && typeof patch.modelAdd === 'object') {
      const raw = sanitizeModels([patch.modelAdd]);
      if (!raw.length) return { ok: false, error: 'geçersiz model tanımı' };
      const m = raw[0];
      if (draft.models.some((x) => x.id === m.id)) {
        return { ok: false, error: 'model zaten listede: ' + m.id.slice(0, 80) };
      }
      draft.models.push(m);
    }
    // Modeli listeden sil (satırdaki çöp düğmesi): kalıcı kayıp değildir —
    // "Modelleri çek" listeyi uçtan yeniden getirir; yalnız elle verilen
    // mset/ctx birlikte gider.
    if (patch.modelDelete && typeof patch.modelDelete === 'object') {
      const mid = String(patch.modelDelete.id || '');
      const i = draft.models.findIndex((x) => x.id === mid);
      if (i < 0) return { ok: false, error: 'model bulunamadı: ' + mid.slice(0, 80) };
      draft.models.splice(i, 1);
    }
    if (patch.enabled !== undefined) draft.enabled = patch.enabled !== false;
    if (patch.vision !== undefined) draft.vision = patch.vision === true;
    if (patch.agent !== undefined) {
      const p = preset(draft.preset) || {};
      if (p.agent === true) draft.agent = true; // kapatılamaz: uç kendi ajan koşusunu sunuyor
      else if (p.allowAgent === true) draft.agent = patch.agent === true;
    }
    // ── model listesi önbelleğinin tazeliği ─────────────────────────────
    // Önbellek UCA aittir. Adres ya da API biçimi değişince eski model
    // kimlikleri yeni uçta 4xx verir: liste temizlenir, sıradaki açılış /
    // "Modelleri çek" listeyi yeni uçtan getirir.
    // Anahtar değişimi listeyi BOŞALTMAZ (seçici boşalmasın) ama bayat
    // işaretler — hesabın gördüğü katalog farklı olabilir.
    const endpointChanged = draft.baseUrl !== rec.baseUrl || draft.kind !== rec.kind;
    const keyChanged = draft.apiKey !== rec.apiKey;
    if (endpointChanged) {
      draft.models = [];
      draft.modelsFetchedAt = 0;
    } else if (keyChanged) {
      draft.modelsFetchedAt = 0;
    }
    if (!checkBaseForKey(draft.baseUrl, !!draft.apiKey)) {
      return { ok: false, error: 'anahtar düz http ile yalnız bu makinedeki bir uca gönderilebilir (https kullanın)' };
    }
    // Her şey geçti: alanları kayda işle ve kalıcılaştır.
    rec.name = draft.name;
    rec.baseUrl = draft.baseUrl;
    rec.apiKey = draft.apiKey;
    // Kilitli zarf yalnız anahtar ALANI değişmediyse korunur; yeni değer
    // (veya açık temizleme) eski zarfı geçersiz kılar.
    let bag = this.sealed.get(rec);
    if (keyTouched && bag) {
      delete bag.apiKey;
      rec.keyLocked = !!bag['oauth.accessToken'];
    }
    if (!draft.oauth && bag) {
      // Adres değişti ya da oturum düştü: eski siteye ait jeton zarfı yazılmaz.
      delete bag['oauth.accessToken'];
      delete bag['oauth.refreshToken'];
      rec.keyLocked = !!bag.apiKey;
    }
    rec.orgId = draft.orgId;
    rec.oauth = draft.oauth;
    rec.kind = draft.kind;
    rec.models = draft.models;
    rec.modelsFetchedAt = Number(draft.modelsFetchedAt) || 0;
    rec.enabled = draft.enabled;
    rec.vision = draft.vision;
    rec.agent = draft.agent;
    rec.updatedAt = Date.now();
    if (!this.save()) return { ok: false, error: 'sağlayıcı dosyasına yazılamadı (dosya bozuk; kayıtlar korundu)' };
    return { ok: true, provider: publicProvider(rec) };
  }

  remove(id) {
    const i = this.providers.findIndex((p) => p.id === String(id || ''));
    if (i < 0) return { ok: false, error: 'sağlayıcı bulunamadı' };
    const [gone] = this.providers.splice(i, 1);
    this.save();
    return { ok: true, id: gone.id };
  }

  setModels(id, models) {
    const rec = this.get(id);
    if (!rec) return { ok: false, error: 'sağlayıcı bulunamadı' };
    const list = sanitizeModels(models);
    if (!list.length) return { ok: false, error: 'model listesi boş döndü' };
    // Kullanıcı durumu korunur: listeden çıkarma (enabled) ve model ayarları
    // (mset) yeniden çekmede kaybolmaz — aynı kimlik eşleşirse taşınır. Elle
    // verilmiş bağlam penceresi (mset.ctx) akıllı yapılandırmadan BAĞIMSIZ
    // olarak sağlayıcı meta'sını ezer.
    const prev = new Map(rec.models.map((m) => [m.id, m]));
    for (const m of list) {
      const old = prev.get(m.id);
      if (!old) continue;
      if (old.enabled === false) m.enabled = false;
      if (old.mset) {
        m.mset = old.mset;
        if (old.mset.ctx) m.ctx = old.mset.ctx;
      } else if (m.ctx === undefined && old.ctx !== undefined) {
        m.ctx = old.ctx;
      }
    }
    rec.models = list;
    rec.modelsFetchedAt = Date.now();
    rec.updatedAt = Date.now();
    // Açılışta sağlayıcı başına bir kez çağrılır (test + model listesi = 2×N
    // yazım): yazım başına fsync + yedek kopyası kilitlenmesin diye kısa bir
    // gecikmeyle TEK dosya yazımına indirgenir. Kullanıcı işlemleri save()
    // ile anında yazmaya devam eder.
    this.scheduleSave();
    return { ok: true, count: list.length, provider: publicProvider(rec) };
  }

  // staleModelCache — model listesi önbelleği TAZELENMELİ mi?
  //
  // Üç durumda bayattır: liste boş (hiç çekilmedi), `modelsFetchedAt` sıfır
  // (liste uçtan değil ön ayarın yedek tablosundan geldi — doğrulanmadı) ya da
  // TTL aşıldı.
  // Anahtarsız kayıt: liste BOŞSA yine denenir (bkz. tools/boot-check.mjs C:
  // "anahtar bekliyor" durumunda model adımı koşar); liste ön ayardan
  // tohumlandıysa ağa ÇIKILMAZ — kimlik yokken istek zaten 401 döner ve her
  // açılışta boşuna hata üretirdi.
  staleModelCache({ now = Date.now(), ttlMs = MODEL_CACHE_TTL_MS } = {}) {
    return this.providers.filter((p) => {
      if (!p || p.enabled === false) return false;
      if (!Array.isArray(p.models) || !p.models.length) return true;
      const at = Number(p.modelsFetchedAt) || 0;
      if (!at) return hasCredential(p);
      return now - at >= ttlMs;
    });
  }

  // scheduleSave — ardışık hızlı yazımları birleştirir (yalnız iç çağrılar:
  // açılış taraması). Kapanışta flushSave() bekleyen yazımı hemen uygular.
  scheduleSave(delayMs = 400) {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.save(); }, delayMs);
    if (this.saveTimer.unref) this.saveTimer.unref();
  }

  flushSave() {
    if (!this.saveTimer) return false;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    return this.save();
  }

  setLastTest(id, result) {
    const rec = this.get(id);
    if (!rec) return null;
    rec.lastTest = { ok: result.ok === true, at: Date.now(), detail: String(result.detail || '').slice(0, 300) };
    // Açılış taramasında sağlayıcı başına çağrılır: toplu yazım (bkz. setModels).
    this.scheduleSave();
    return publicProvider(rec);
  }

  // ── OAuth oturumu (reMona Platform girişi) ─────────────────────────────
  // Jetonlar anahtarla aynı güvenlik sınırında durur: kayıt dosyasında kalır,
  // renderer'a yalnız publicProvider özeti gider. Metodlar ana süreçten
  // (providers/oauth.js akışı ve ağ geçidi yenilemesi) çağrılır.

  setOAuth(id, tokens) {
    const rec = this.get(id);
    if (!rec) return { ok: false, error: 'sağlayıcı bulunamadı' };
    rec.oauth = sanitizeOAuth(tokens);
    if (!rec.oauth) return { ok: false, error: 'jeton kaydı geçersiz' };
    // Yeni oturum eski kilitli jeton zarflarını geçersiz kılar.
    const bag = this.sealed.get(rec);
    if (bag) {
      delete bag['oauth.accessToken'];
      delete bag['oauth.refreshToken'];
      rec.keyLocked = !!bag.apiKey;
    }
    delete rec.oauth.locked;
    rec.updatedAt = Date.now();
    if (!this.save()) return { ok: false, error: 'sağlayıcı dosyasına yazılamadı' };
    return { ok: true, record: rec };
  }

  // patchOAuth — yenilenen jetonları yazar (tam kayıt döner; ağ geçidi bunu
  // sonraki isteklerde kullanır).
  patchOAuth(id, patch = {}) {
    const rec = this.get(id);
    if (!rec || !rec.oauth) return null;
    const next = sanitizeOAuth({
      ...rec.oauth,
      ...patch,
      // accessToken yamada geçersizse eskisi korunur (boş jeton yazma).
      accessToken: patch.accessToken || rec.oauth.accessToken,
    });
    if (!next) return null;
    rec.oauth = next;
    delete rec.oauth.locked;
    const bag = this.sealed.get(rec);
    if (bag) {
      if (patch.accessToken) delete bag['oauth.accessToken'];
      if (patch.refreshToken) delete bag['oauth.refreshToken'];
      rec.keyLocked = !!bag.apiKey;
    }
    rec.updatedAt = Date.now();
    this.save();
    return rec;
  }

  clearOAuth(id) {
    const rec = this.get(id);
    if (!rec) return { ok: false, error: 'sağlayıcı bulunamadı' };
    if (!rec.oauth) return { ok: true };
    rec.oauth = null;
    const bag = this.sealed.get(rec);
    if (bag) {
      delete bag['oauth.accessToken'];
      delete bag['oauth.refreshToken'];
      rec.keyLocked = !!bag.apiKey;
    }
    rec.updatedAt = Date.now();
    this.save();
    return { ok: true };
  }

  // exportBundle — yedek/dosya için tam kayıt listesi. ANAHTARLAR DAHİL:
  // yalnız ana süreç çağırır ve çıktı kullanıcının seçtiği dosyaya yazılır;
  // renderer'a bu veri geçmez. İçe aktarım normalizeRecord ile aynı
  // kurallardan geçtiği için sürüm atlamalarında bilinmeyen alanlar düşer.
  exportBundle() {
    return {
      app: 'remona-desktop',
      version: FILE_VERSION,
      savedAt: Date.now(),
      providers: this.providers,
    };
  }

  // importRecords — dışa aktarılan paketi mevcut listeye KAYNAŞTIRIR.
  // Aynı (preset + adres + ad) üçlüsü zaten varsa kayıt atlanır (çift
  // kopya birikmez); kimlik çakışırsa yeniden atanır. Adresi doğrulanamayan
  // kayıt (boş/şemasız) atlanır. save() yalnız ekleme olduğunda çağrılır.
  //
  // Paket KULLANICI DOSYASINDAN geldiği için güvenilmez: adres ön ayara
  // sabitlenebilir ya da en azından checkBaseForKey ile sınanır (http üzerine
  // anahtar yazmayı engeller) ve ad/anahtar ipucu ön ayardan gelir. Aksi
  // hâlde bir paket bilinen etiket görünümünde kendi adresini taşıyıp kullanıcının
  // gerçek anahtarını toplar.
  importRecords(raw) {
    const list = Array.isArray(raw)
      ? raw
      : (raw && typeof raw === 'object' && Array.isArray(raw.providers) ? raw.providers : []);
    const MAX_IMPORT = 200;
    let added = 0;
    let skipped = 0;
    const seen = new Set(this.providers.map(dupKey));
    for (const item of list.slice(0, MAX_IMPORT)) {
      const rec = this.normalizeRecord(item, true);
      if (!rec || !rec.baseUrl || seen.has(dupKey(rec))) { skipped++; continue; }
      if (!checkBaseForKey(rec.baseUrl, !!rec.apiKey)) { skipped++; continue; }
      if (this.get(rec.id)) rec.id = this.newId();
      seen.add(dupKey(rec));
      this.providers.push(rec);
      added++;
    }
    if (list.length > MAX_IMPORT) skipped += list.length - MAX_IMPORT;
    if (added) this.save();
    return { added, skipped };
  }

  // seedMainProvider — ilk kurulum: depo TAMAMEN boşsa (providers.json hiç
  // yazılmamış) ana sağlayıcı olan reMona Platform (mağaza) kaydını tohumlar.
  // Uygulama böylece kutusundan çıktığı gibi ana sağlayıcısıyla açılır;
  // kimlik bilgisini (reMona hesabıyla OAuth giriş ya da konsoldan alınan
  // sk-rmn-… anahtarı) kullanıcı gelir. Dosya VARSA (kullanıcı tüm
  // sağlayıcıları silmiş olabilir) yeniden tohumlanmaz.
  seedMainProvider() {
    if (this.providers.length) return null;
    try {
      if (fs.existsSync(this.file)) return null;
    } catch { /* yoksay */ }
    const rec = createProvider('remona-platform', { id: this.newId() });
    rec.enabled = true;
    this.providers.push(rec);
    this.save();
    this.log('ilk kurulum: ana sağlayıcı tohumlandı (reMona Platform)');
    return publicProvider(rec);
  }
}

// ── B08: kayıt ve TÜREV silme yardımcıları ─────────────────────────────────
//
// Neden burada: sağlayıcı deposunun yanında sohbet kaydının türevleri de
// (koşu defteri, ek, geri çağırma/bellek girdisi, arama önbelleği) tek rutinden
// silinmeli. Rutin saf Node'dur (Electron yok) ve ana süreçteki IPC ile
// testler AYNI kodu çağırır. Silme İDEMPOTENTTİR: olmayan dosya hata değildir,
// sayaç 0 döner.
//
// SINIR: yalnız çağıranın verdiği köklerin İÇİNDEKİ yollar silinir. `..`,
// mutlak yol ve kökün kendisi reddedilir; sağlayıcı yedeği (providers.json.bak-*)
// bu rutinin kapsamı DIŞINDADIR — yedek dosyasına dokunulmaz.

const SAFE_ID_RE = /^[A-Za-z0-9_.@-]{1,80}$/;

// resolveInside — hedef kökün İÇİNDE mi? Kökün kendisi ve dışarısı '' döner.
function resolveInside(root, child) {
  const base = path.resolve(String(root || ''));
  if (!base) return '';
  const target = path.resolve(base, String(child == null ? '' : child));
  const rel = path.relative(base, target);
  if (!rel) return '';
  if (rel.startsWith('..') || path.isAbsolute(rel)) return '';
  return target;
}

// countFiles — dizin ağacındaki dosya sayısı (silmeden önce rapor için).
function countFiles(dir, ext) {
  let n = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) n += countFiles(full, ext);
    else if (!ext || e.name.endsWith(ext)) n++;
  }
  return n;
}

// deleteRunLedgerFiles — verilen koşu defteri dosyalarını siler. Dosya yolu
// run-events'ten gelse bile kök kapısı yeniden uygulanır (savunma).
function deleteRunLedgerFiles(workspaceRoot, files) {
  const rootRaw = String(workspaceRoot || '').trim();
  if (!rootRaw) return 0;
  const runsRoot = path.join(path.resolve(rootRaw), '.remona', 'runs');
  let removed = 0;
  const dirs = new Set();
  for (const file of Array.isArray(files) ? files : []) {
    const target = resolveInside(runsRoot, path.relative(runsRoot, path.resolve(String(file || ''))));
    if (!target || !target.endsWith('.jsonl')) continue;
    try {
      fs.unlinkSync(target);
      removed++;
      dirs.add(path.dirname(target));
    } catch (e) {
      if (e && e.code !== 'ENOENT') continue;
    }
  }
  // Boş kalan sohbet klasörlerini de kaldır (tek tek, kökün içinde kalarak).
  for (const dir of dirs) {
    let cur = dir;
    while (cur && cur !== runsRoot) {
      try { fs.rmdirSync(cur); } catch { break; } // boş değilse/yoksa dur
      const rel = path.relative(runsRoot, path.dirname(cur));
      if (!rel || rel.startsWith('..')) break;
      cur = path.dirname(cur);
    }
  }
  return removed;
}

// deleteAttachmentFiles — <userData>/attachments içinden yalnız verilen
// kimliklerin dosyalarını siler (kimlik + uzantı deseni).
function deleteAttachmentFiles(dir, ids) {
  const raw = String(dir || '').trim();
  if (!raw) return 0;
  const root = path.resolve(raw);
  if (!root || root === path.parse(root).root) return 0;
  const wanted = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    const s = String(id || '');
    if (SAFE_ID_RE.test(s)) wanted.add(s);
  }
  if (!wanted.size) return 0;
  let names = [];
  try { names = fs.readdirSync(root); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    const id = name.split('.')[0];
    if (!wanted.has(id)) continue;
    const target = resolveInside(root, name);
    if (!target) continue;
    try { fs.unlinkSync(target); removed++; } catch { /* yoksay */ }
  }
  return removed;
}

// deleteScopedEntries — <dir>/<id> ya da <dir>/<id>.<ek> girdilerini siler.
// Sohbet kapsamlı hatırlama/bellek indeksleri bu adlandırmayı kullanır.
function deleteScopedEntries(dir, chatId) {
  const raw = String(dir || '').trim();
  if (!raw) return 0;
  const root = path.resolve(raw);
  const id = String(chatId || '');
  if (!root || root === path.parse(root).root || !SAFE_ID_RE.test(id) || id === '.' || id === '..') return 0;
  let names = [];
  try { names = fs.readdirSync(root); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    if (name !== id && !name.startsWith(id + '.')) continue;
    const target = resolveInside(root, name);
    if (!target) continue;
    try { fs.rmSync(target, { recursive: true, force: true }); removed++; } catch { /* yoksay */ }
  }
  return removed;
}

// removeTaggedMemoryLines — proje belleği (.remona/memory.md) ORTAK bir
// dosyadır: sohbet silmek diğer sohbetlerin bilgisini silmemeli. Yalnız
// `chat:<id>` etiketi taşıyan satırlar düşer; etiketsiz satırlar KORUNUR.
function removeTaggedMemoryLines(file, chatId) {
  const rawFile = String(file || '').trim();
  const id = String(chatId || '');
  if (!rawFile || !SAFE_ID_RE.test(id) || id === '.' || id === '..') return { removed: 0, kept: 0 };
  const target = path.resolve(rawFile);
  if (!target || target === path.parse(target).root) return { removed: 0, kept: 0 };
  let text = '';
  try { text = fs.readFileSync(target, 'utf8'); } catch { return { removed: 0, kept: 0 }; }
  const marker = new RegExp('(?:^|[\\s>])chat:' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w.-])', 'i');
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((line) => !marker.test(line));
  const removed = lines.length - kept.length;
  if (removed > 0) {
    try { fs.writeFileSync(target, kept.join('\n'), 'utf8'); } catch { return { removed: 0, kept: lines.length }; }
  }
  return { removed, kept: kept.length };
}

// purgeSearchCache — arama/sayfa önbelleği SOHBETE göre anahtarlanmaz (sorgu
// sha1'i). Böyle bir eşleme olmadığı için sohbet silinince önbellek bütünüyle
// boşaltılır: gizlilik, önbellek isabetinden önce gelir.
function purgeSearchCache(dir) {
  const raw = String(dir || '').trim();
  // BOŞ YOL = süreç cwd'si olurdu; reddedilir. Dizin adı da `search-cache`
  // olmalı: yanlışlıkla proje kökü gibi bir dizin verilirse hiçbir şey silinmez.
  if (!raw) return 0;
  const root = path.resolve(raw);
  if (!root || root === path.parse(root).root) return 0;
  if (path.basename(root).toLowerCase() !== 'search-cache') return 0;
  let names = [];
  try { names = fs.readdirSync(root); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    if (!/\.(?:json|tmp)$/i.test(name)) continue;
    const target = resolveInside(root, name);
    if (!target) continue;
    try { fs.unlinkSync(target); removed++; } catch { /* yoksay */ }
  }
  return removed;
}

// collectChatTree — sohbet + alt ajan çocukları ve ek kimlikleri. Silmeden
// ÖNCE çağrılır (store:save yarışında kimlik kaybı olmasın).
function collectChatTree(doc, chatId) {
  const id = String(chatId || '');
  const chats = Array.isArray(doc && doc.chats) ? doc.chats : [];
  const ids = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of chats) {
      if (!c || !c.sub || !c.sub.parentId) continue;
      if (ids.has(String(c.sub.parentId)) && !ids.has(String(c.id))) {
        ids.add(String(c.id));
        grew = true;
      }
    }
  }
  const present = chats.filter((c) => c && ids.has(String(c.id)));
  const attachmentIds = [];
  for (const c of present) {
    for (const m of Array.isArray(c.messages) ? c.messages : []) {
      for (const a of (m && Array.isArray(m.attachments)) ? m.attachments : []) {
        if (a && a.id) attachmentIds.push(String(a.id));
      }
    }
  }
  return { ids: Array.from(ids), presentIds: present.map((c) => String(c.id)), attachmentIds };
}

// removeChatsFromStore — belgeden sohbet ağacını düşürür (MUTASYON).
function removeChatsFromStore(doc, chatId) {
  const tree = collectChatTree(doc, chatId);
  if (!doc || !Array.isArray(doc.chats)) {
    return { removed: [], attachmentIds: tree.attachmentIds, changed: false };
  }
  const gone = new Set(tree.presentIds);
  const before = doc.chats.length;
  doc.chats = doc.chats.filter((c) => !(c && gone.has(String(c.id))));
  return {
    removed: tree.presentIds,
    attachmentIds: tree.attachmentIds,
    changed: doc.chats.length !== before,
  };
}

// deleteChatDerivatives — bir sohbetin TÜREVLERİNİ siler. Çağıran, sohbet
// kaydını store.json'dan ayrıca düşürür (removeChatsFromStore). Dönen sayaçlar
// idempotent koşuda sıfırdır.
function deleteChatDerivatives(opts = {}) {
  const workspaceRoot = String(opts.workspaceRoot || '');
  const chatId = String(opts.chatId || '');
  const safeChat = SAFE_ID_RE.test(chatId) && chatId !== '.' && chatId !== '..';
  const removed = { runs: 0, attachments: 0, recall: 0, memory: 0, searchCache: 0 };
  let memoryKept = 0;

  if (workspaceRoot && safeChat) {
    // Koşu defteri: çağıran dosya listesini verdiyse onu, yoksa run-events'in
    // kendi listesini kullan (safeName kuralı tek kaynakta kalsın).
    let files = Array.isArray(opts.runFiles) ? opts.runFiles : [];
    if (!files.length) {
      try {
        const re = require('./run-events');
        files = re.listRuns(workspaceRoot, chatId).map((r) => r.file);
      } catch { files = []; }
    }
    removed.runs = deleteRunLedgerFiles(workspaceRoot, files);
    removed.recall = deleteScopedEntries(path.join(workspaceRoot, '.remona', 'recall'), chatId);
    removed.memory += deleteScopedEntries(path.join(workspaceRoot, '.remona', 'memory'), chatId);
    const mem = removeTaggedMemoryLines(path.join(workspaceRoot, '.remona', 'memory.md'), chatId);
    removed.memory += mem.removed;
    memoryKept = mem.kept;
  }

  removed.attachments = deleteAttachmentFiles(opts.attachmentsDir, opts.attachmentIds);
  removed.searchCache = purgeSearchCache(opts.searchCacheDir);
  const total = Object.keys(removed).reduce((n, k) => n + removed[k], 0);
  return { ok: true, removed, memoryKept, total };
}

// deleteProviderDerivatives — sağlayıcı kaydı + model önbelleği + son test
// sonucu tek kayıtta yaşar; kayıt düşünce üçü de gider. Sağlayıcı yedeği
// (providers.json.bak-*) BİLİNÇLİ olarak silinmez (kurtarma yolu).
function deleteProviderDerivatives(opts = {}) {
  const store = opts.store;
  const id = String(opts.providerId || '');
  const zero = { provider: 0, modelCache: 0, lastTest: 0 };
  if (!store || typeof store.get !== 'function' || typeof store.remove !== 'function') {
    return { ok: false, error: 'sağlayıcı deposu yok', removed: zero, total: 0 };
  }
  const rec = store.get(id);
  if (!rec) return { ok: true, alreadyGone: true, removed: zero, total: 0 };
  const removed = {
    provider: 1,
    modelCache: Array.isArray(rec.models) ? rec.models.length : 0,
    lastTest: rec.lastTest ? 1 : 0,
  };
  const r = store.remove(id);
  if (!r || r.ok !== true) {
    return { ok: false, error: String((r && r.error) || 'sağlayıcı silinemedi'), removed: zero, total: 0 };
  }
  return { ok: true, removed, total: removed.provider + removed.modelCache + removed.lastTest };
}

module.exports = {
  ProviderStore,
  normalizeBaseUrl,
  checkBaseForKey,
  isLoopbackUrl,
  MODEL_CACHE_TTL_MS,
  // B08 — türev silme (saf Node; ana süreç ve testler aynı rutini çağırır).
  resolveInside,
  countFiles,
  deleteRunLedgerFiles,
  deleteAttachmentFiles,
  deleteScopedEntries,
  removeTaggedMemoryLines,
  purgeSearchCache,
  collectChatTree,
  removeChatsFromStore,
  deleteChatDerivatives,
  deleteProviderDerivatives,
};
