// reMona — sağlayıcı istemcisi + Ayarlar → Model ayarları arayüzü.
//
// "Sağlayıcı" = uç nokta + API anahtarı. Hazır kataloğdan seçip yalnız anahtarı
// yapıştırmak yeterlidir (Chat Completions, Messages, çok-modlu, harici sağlayıcı, çoklu sağlayıcı, harici sağlayıcı,
// akıl yürütme modeli, harici sağlayıcı, harici sağlayıcı, harici sağlayıcı, harici sağlayıcı, harici sağlayıcı, harici sağlayıcı, yerel sunucu).
//
// İstek yolu: renderer → main'deki sağlayıcı ağ geçidi (127.0.0.1) → uç nokta.
// API anahtarları renderer'a HİÇ gelmez; ağ geçidi jetonu her oturumda yeniden
// üretilir.
//
// Model kimliği: '<sağlayıcıId>::<modelId>' — sohbet kaydında bu biçimde durur,
// gönderirken ayrıştırılır. Böylece tek bir listede birden çok sağlayıcının
// modelleri görünür.

window.RemonaProviders = (() => {
  'use strict';

  const esc = (s) => window.RemonaMarkdown.escapeHtml(s);
  const SEP = '::';

  const state = {
    list: [],       // publicProvider[] (anahtarsız)
    presets: [],    // katalog
    gateway: { base: '', token: '' },
    loaded: false,
    // OAuth akışı sürerken sağlayıcı → {stage, message} (durum satırı için).
    oauthPending: {},
  };

  const api = window.remona || {};

  // ───────────────────────────── istemci ─────────────────────────────

  async function load() {
    const [listRes, catRes, skRes] = await Promise.all([
      api.providersList ? api.providersList() : null,
      api.providersCatalog ? api.providersCatalog() : null,
      api.searchInfo ? api.searchInfo() : null,
    ]);
    if (listRes && listRes.ok !== false) {
      state.list = Array.isArray(listRes.providers) ? listRes.providers : [];
      state.gateway = listRes.gateway || { base: '', token: '' };
    }
    if (catRes && catRes.ok !== false) state.presets = Array.isArray(catRes.presets) ? catRes.presets : [];
    // Anahtarların KENDİSİ değil, yalnız var olup olmadıkları gelir.
    if (skRes && skRes.ok !== false) searchInfo = mergeSearchInfo(skRes);
    state.loaded = true;
    return state.list;
  }

  const all = () => state.list;
  const enabled = () => state.list.filter((p) => p.enabled !== false);
  const byId = (id) => state.list.find((p) => p.id === String(id || '')) || null;
  const hasPlatform = () => enabled().some((p) => p.platform === true);
  const presetOf = (p) => state.presets.find((x) => x.id === (p && p.preset)) || null;

  function apiBase(providerId) {
    return String(state.gateway.base || '').replace(/\/+$/, '') + '/v1/p/' + providerId;
  }

  function headers(extra = {}) {
    return {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + String(state.gateway.token || ''),
      ...extra,
    };
  }

  // gatewayFetch — sağlayıcıya giden istek (ağ geçidi üzerinden).
  async function gatewayFetch(providerId, path, opts = {}, timeoutMs = 15000) {
    const base = apiBase(providerId);
    if (!state.gateway.base) throw new Error('sağlayıcı ağ geçidi hazır değil');
    const ctrl = new AbortController();
    const t = timeoutMs > 0 ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    // Zaman aşımı denetleyicisi çağıranın sinyalini EZMEZ; ikisi birlikte
    // çalışır. Aksi halde "Durdur" düğmesinin AbortController'ı hiçbir şeye
    // bağlanmaz ve akış kendiliğinden bitene kadar sürer. Neden (neden string'i)
    // taşınmaz: çağıran taraf `signal.reason`'u kendi hata notunda okuyor,
    // burada yalnız fetch'in AbortError ile reddedilmesi gerekiyor.
    // Dinleyici gövde akışı bitene kadar takılı kalır — fetch başlıkları
    // gelir gelmez çözülür, SSE ise hâlâ akıyordadır.
    const outer = opts.signal;
    if (outer) {
      if (outer.aborted) ctrl.abort();
      else outer.addEventListener('abort', () => ctrl.abort(), { once: true });
    }
    try {
      return await fetch(base + path, { ...opts, signal: ctrl.signal, headers: headers(opts.headers) });
    } finally {
      if (t) clearTimeout(t);
    }
  }

  // ───────────────────────── model listesi ─────────────────────────

  // models() — etkin sağlayıcıların modelleri tek listede, sağlayıcı ön ekli.
  function models() {
    const out = [];
    for (const p of state.list) {
      if (p.enabled === false) continue;
      for (const m of Array.isArray(p.models) ? p.models : []) {
        if (m.enabled === false) continue; // Ayarlar → Model listesi'nde kapatılmış
        const ms = m.mset || {};
        out.push({
          id: p.id + SEP + m.id,
          raw: m.id,
          name: m.name && m.name !== m.id ? m.name : m.id,
          providerId: p.id,
          providerName: p.name,
          agent: p.agent === true,
          // Girdi türleri: görsel kapalıysa model görsel kabul etmiyor sayılır
          // (besteci ek düğmesini buna göre kapatır).
          vision: ms.inputs && ms.inputs.image === false
            ? false
            : (typeof m.vision === 'boolean' ? m.vision : p.vision !== false),
          effort: m.effort || null,
          // Model yetenekleri (mset.caps). Ana süreçteki `searchPolicy` bu
          // alanı okur (renderer'a özel değil): seçicideki "yerleşik arama var"
          // bilgisi ile istek gövdesindeki karar aynı kaynaktan beslenir.
          caps: ms.caps && typeof ms.caps === 'object' ? { ...ms.caps } : null,
          ctx: Number(m.ctx) || 0, // vendor bağlam penceresi (token); 0 = bilinmiyor
          // mağaza yayın fiyatı (remona bloğu) — seçicide rozet (fmtPrice)
          price: m.price || null,
          unitPrices: m.unitPrices || null,
          free: m.free === true,
          priced: m.priced !== false,
          // kullanılabilirlik: araç çağıramayan model coder'a girmez; düşünce
          // rozeti model listesinde görünür.
          toolCall: m.toolCall !== false,
          reasoning: m.reasoning === true,
          mset: m.mset || null,    // model başına ayarlar (kalem diyaloğu)
        });
      }
    }
    return out;
  }

  function split(modelId) {
    const s = String(modelId || '');
    const i = s.indexOf(SEP);
    if (i < 0) return { providerId: '', model: s };
    return { providerId: s.slice(0, i), model: s.slice(i + SEP.length) };
  }

  function qualify(providerId, modelId) {
    return String(providerId || '') + SEP + String(modelId || '');
  }

  // providerOfModel — model kimliğinden sağlayıcı; kimlik sağlayıcısızsa
  // (eski kayıt) ilk uygun sağlayıcıya düşer.
  function providerOfModel(modelId) {
    const s = split(modelId);
    if (s.providerId) {
      const p = byId(s.providerId);
      if (p) return p;
    }
    const list = enabled();
    return list.find((p) => (p.models || []).some((m) => m.id === s.model)) || list[0] || null;
  }

  // normalizeModelId — eski kayıtlar çıplak model kimliği taşır; ilk yüklemede
  // sağlayıcı ön eki eklenir.
  function normalizeModelId(modelId) {
    const s = String(modelId || '');
    if (!s || s.includes(SEP)) return s;
    const p = providerOfModel(s);
    return p ? qualify(p.id, s) : s;
  }

  // Ana sağlayıcı: reMona Platform (mağaza). Kayıtlı varsayılan model boşken
  // (ilk kurulum / kullanıcı henüz seçim yapmamış) bu sağlayıcının ilk modeli
  // seçili gelir; platform kaydı yoksa listedeki ilk modele düşülür.
  const MAIN_PRESET = 'remona-platform';

  function defaultModelId() {
    const list = models();
    if (!list.length) return '';
    const main = list.find((m) => {
      const p = byId(m.providerId);
      return !!p && p.preset === MAIN_PRESET;
    });
    return (main || list[0]).id;
  }

  // ── ana sağlayıcı + hesap ────────────────────────────────────────────────
  //
  // Uygulamanın ASIL bağlantısı reMona Platform'dur (reMona.net coder planı);
  // diğer sağlayıcılar ek/tamamlayıcıdır. Başlık rozeti, durum popover'ı ve
  // kenar çubuğu hesabı bu kaydın giriş durumunu gösterir.

  const platform = () => state.list.find((p) => p.platform === true) || null;

  // connected — reMona hesabı bağlı mı (OAuth jetonu var).
  const connected = () => {
    const p = platform();
    return !!(p && p.oauth && p.oauth.connected);
  };

  const accountEmail = () => {
    const p = platform();
    return (p && p.oauth && p.oauth.account) || '';
  };

  const pendingOf = () => {
    const p = platform();
    return (p && state.oauthPending[p.id]) || null;
  };

  // oauth watchers: hesap satırı ve rozet, giriş/çıkış akışında kendini tazeler.
  const oauthWatchers = new Set();
  const watchOauth = (fn) => { oauthWatchers.add(fn); return () => oauthWatchers.delete(fn); };
  function emitOauth() {
    for (const fn of oauthWatchers) {
      try { fn(); } catch { /* dinleyici hatası akışı düşürmez */ }
    }
  }

  // login — reMona hesabıyla giriş akışını başlatır (tarayıcı + PKCE, ana
  // süreçte). Aşamalar oauthPending'de tutulur; arayüz "tarayıcıda giriş
  // bekleniyor…" gösterir. Jetonlar renderer'a hiç gelmez.
  async function login() {
    const p = platform();
    if (!p) return { ok: false, error: 'reMona Platform kaydı yok — Ayarlar → Model ayarları' };
    if (state.oauthPending[p.id]) return { ok: false, error: 'giriş akışı zaten sürüyor' };
    state.oauthPending[p.id] = { stage: 'opening', message: 'tarayıcı açılıyor…' };
    emitOauth();
    try {
      const r = await api.providersOAuthStart(p.id);
      delete state.oauthPending[p.id];
      if (r && r.ok) await load();
      emitOauth();
      return r || { ok: false, error: 'giriş yapılamadı' };
    } catch (e) {
      delete state.oauthPending[p.id];
      emitOauth();
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // cancelLogin / logout — süren akışı iptal eder / oturumu kapatır.
  async function cancelLogin() {
    const p = platform();
    if (!p) return { ok: false, error: 'kayıt yok' };
    delete state.oauthPending[p.id];
    emitOauth();
    const r = await api.providersOAuthCancel(p.id);
    return r || { ok: true };
  }

  async function logout() {
    const p = platform();
    if (!p) return { ok: false, error: 'kayıt yok' };
    const r = await api.providersOAuthLogout(p.id);
    if (r && r.ok) await load();
    emitOauth();
    return r || { ok: false, error: 'çıkış yapılamadı' };
  }

  // consoleUrl — hesap/konsol sayfası (paket yönetimi, anahtarlar).
  function consoleUrl() {
    const p = platform();
    try { return new URL(p.baseUrl).origin.replace(/\/+$/, '') + '/console/dashboard'; }
    catch { return ''; }
  }

  // ───────────────────────── eylemler (IPC) ─────────────────────────

  async function create(presetId, opts = {}) {
    const r = await api.providersCreate({ presetId, ...opts });
    if (r && r.ok) await load();
    return r;
  }

  // ── B09 · başlangıç yolu (yerel · kendi anahtarı · reMona hesabı) ────────
  //
  // Karar TEK yerde: ana süreçteki providers/catalog.js resolveStartPath.
  // Buradaki iki fonksiyon yalnız taşıma ve kayıt yapar; ilk açılış ile
  // Ayarlar aynı yolu kullanır. Hesap yolu jetonsuzsa `login_required` döner
  // ve BAŞKA yola düşülmez (yerel/anahtarlı sağlayıcı kendiliğinden seçilmez).
  const START_REASON_TEXT = {
    login_required: 'Giriş gerekli — reMona hesabı bağlı değil',
    not_loopback: 'Yerel yol yalnız bu makinedeki uca bağlanır',
    base_url_required: 'Adres gerekli',
    invalid_url: 'Geçersiz adres — http(s)://… biçiminde olmalı',
    key_required: 'API anahtarı gerekli',
    plain_http: 'Anahtar düz http ile yalnız bu makinedeki bir uca gönderilebilir',
    unknown_path: 'Bilinmeyen başlangıç yolu',
  };

  function startReasonText(r) {
    const code = String((r && r.reasonCode) || '');
    if (START_REASON_TEXT[code]) return START_REASON_TEXT[code];
    return String((r && r.reason) || 'Bağlantı kurulamadı');
  }

  async function resolveStart(choice) {
    const r = await api.providersCatalog({ resolveStart: choice || {} });
    if (!r || r.ok === false) {
      return { ok: false, reasonCode: 'ipc', reason: (r && r.error) || 'Bağlantı çözülemedi' };
    }
    return r.resolution || { ok: false, reasonCode: 'empty', reason: 'Bağlantı çözülemedi' };
  }

  // startPath — çözümlenmiş yolu sağlayıcı kaydına çevirir. Hesap yolu
  // mevcut ana sağlayıcı kaydını kullanır (kopya oluşturmaz).
  async function startPath(choice, opts = {}) {
    const res = await resolveStart(choice);
    if (!res || res.ok !== true) return res || { ok: false, reasonCode: 'empty' };
    const cfg = res.provider || {};
    if (res.existingProviderId) {
      await load();
      const existing = byId(res.existingProviderId);
      if (!existing) return { ok: false, reasonCode: 'missing', reason: 'Sağlayıcı kaydı okunamadı', resolution: res };
      return { ok: true, provider: existing, resolution: res };
    }
    const r = await create(cfg.preset, { name: cfg.name, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey });
    if (!r || r.ok === false) {
      return { ok: false, reasonCode: 'create', reason: (r && r.error) || 'Sağlayıcı eklenemedi', resolution: res };
    }
    // Yerel/özel uçta model listesi /v1/models'tan gelir; çekilemezse akış
    // düşmez (kayıt hazırdır, kullanıcı sonra "Modelleri çek" der).
    if (opts.refresh === true) {
      try { await refreshModels(r.provider.id); } catch { /* elle tazelenebilir */ }
    }
    const created = byId(r.provider.id) || r.provider;
    return { ok: true, provider: created, resolution: res };
  }

  async function update(id, patch) {
    const r = await api.providersUpdate(id, patch);
    if (r && r.ok) await load();
    return r;
  }

  async function remove(id) {
    const r = await api.providersRemove(id);
    if (r && r.ok) await load();
    return r;
  }

  async function test(id) {
    const r = await api.providersTest(id);
    await load();
    return r;
  }

  async function refreshModels(id) {
    const r = await api.providersRefreshModels(id);
    await load();
    return r;
  }

  // refreshStale — model listesi boş olan etkin sağlayıcılar için listeyi çeker
  // (ilk açılış / yeni anahtar sonrası). İstekler PARALEL koşar ve liste
  // yüklemesi sonda BİR kez yapılır: sıralı tur her sağlayıcı için ayrıca
  // `load()` (3 IPC çağrısı) tetikleyip açılışı gereksiz bekletiyordu.
  async function refreshStale() {
    const stale = enabled().filter((p) => !(p.models || []).length);
    if (!stale.length) return 0;
    await Promise.all(stale.map((p) => api.providersRefreshModels(p.id).catch(() => null)));
    await load();
    return stale.length;
  }

  // ─────────────────────── Ayarlar → Model ayarları ───────────────────────
  //
  // Usta-detay: sol pane sağlayıcı listesi (ana sağlayıcı + ekler), sağ pane
  // seçili sağlayıcının detayı ya da "Sağlayıcı ekle" katalog görünümü.
  // Anahtarlar yine renderer'a gelmez: anahtar alanı boş açılır, yazılan değer
  // ana sürece gönderilir.

  let onChanged = () => {};
  function setOnChanged(fn) { onChanged = typeof fn === 'function' ? fn : () => {}; }

  let selectedId = '';   // sağ panede gösterilen sağlayıcı
  let mode = 'detail';   // 'detail' | 'catalog' | 'search'

  // Uygulama web araması ayarları — anahtarın kendisi ana süreçte kalır,
  // renderer'a yalnız varlık bilgisi ve herkese açık adresler gelir.
  const SEARCH_KEY_NAMES = ['customSearch'];
  const SEARCH_URL_NAMES = ['searxngUrl', 'customSearchUrl'];
  const emptySearchInfo = () => {
    const o = SEARCH_KEY_NAMES.reduce((acc, n) => { acc[n] = false; return acc; }, {});
    for (const u of SEARCH_URL_NAMES) o[u] = '';
    return o;
  };
  const mergeSearchInfo = (src) => {
    const out = emptySearchInfo();
    for (const n of SEARCH_KEY_NAMES) if (src && src[n] === true) out[n] = true;
    for (const u of SEARCH_URL_NAMES) if (src && typeof src[u] === 'string') out[u] = src[u];
    return out;
  };
  let searchInfo = emptySearchInfo();

  // Yazılmakta olan API anahtarı. Detay formu her yeniden çizimde innerHTML ile
  // SIFIRDAN kurulur ve anahtar alanı boş açılır (anahtar renderer'a hiç
  // gelmez), bu yüzden kaydedilmemiş anahtar DOM'la birlikte siliniyordu:
  // kullanıcı yapıştırıyor, panel tazelenince alan boşalıyor ve anahtar hiç
  // yazılmamış oluyordu. Değer burada tutulur, çizimden sonra alana geri
  // yazılır ve KAYDEDİLİNCE temizlenir (kayıtlı anahtar DOM'da asılı kalmaz).
  let pendingKey = '';
  let pendingKeyPid = '';   // anahtarın hangi sağlayıcı için yazıldığı

  const ico = (n, s = 15) => (window.RemonaIcons ? window.RemonaIcons.svg(n, s) : '');

  function kindLabel(p) {
    if (p.kind === 'anthropic') return 'Messages protokolü';
    return 'Chat Completions uyumlu';
  }

  // initial — rozette sağlayıcının ilk harfi (emoji/asset yok).
  function initial(label) {
    const s = String(label || '').trim();
    return (s[0] || '?');
  }

  // provHue — sağlayıcı kimliğinden sabit bir ton (0-359): her sağlayıcı
  // aynı rozet rengini alır, katalog kendi kendini renklendirir.
  function provHue(id) {
    const s = String(id || '');
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360;
    return h;
  }

  // fmtCtx — bağlam penceresi rozeti: 262144 → "262.1K", 1048576 → "1M".
  function fmtCtx(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 1024) return '';
    if (v >= 1e6) return (Math.round(v / 1e5) / 10).toFixed(v % 1e6 === 0 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (v >= 1000) return (Math.round(v / 100) / 10).toFixed(1).replace(/\.0$/, '') + 'K';
    return String(Math.round(v));
  }

  // usd — tek tip biçim (renderer/usd.js; platform/pricing.mjs fmtRate aynası).
  // Tarayıcıda window.RemonaUsd; Node'da (check araçları bu dosyayı require eder)
  // aynı modül require edilir — iki ortamda da aynı biçim.
  const REMONA_USD = (typeof window !== 'undefined' && window.RemonaUsd) ||
    (typeof module !== 'undefined' && module.exports ? require('./usd.js').RemonaUsd : null);
  const usd = (n) => REMONA_USD.usd(n);

  // fmtPrice — model fiyat rozeti (mağaza /v1/models `remona` bloğu):
  //   'Ücretsiz' | '—' (fiyatlanmamış) | '$0.15 · $0.6' (1M token başına
  //   giriş · çıkış) | birim fiyatı ('$0.04 image') | '' (bilinmiyor).
  function fmtPrice(price, free, priced, unitPrices) {
    if (free === true) return 'Ücretsiz';
    if (priced === false) return '—';
    const token = price && typeof price === 'object' && (Number(price.in) || Number(price.out));
    if (Array.isArray(unitPrices) && unitPrices.length && !token) {
      return unitPrices.map((u) => usd(u.amount) + (u.label ? ' ' + u.label : '')).join(' · ').slice(0, 40);
    }
    if (!token) {
      if (price && price.unit === 'free') return 'Ücretsiz';
      if (price && price.value && price.unit && price.unit !== 'token') return String(price.value).slice(0, 40);
      return '';
    }
    return usd(price.in) + ' · ' + usd(price.out);
  }

  // priceTip — fiyat tooltip'i: rozette sığmayan oranlar burada anlatılır
  // (cache okuma/yazma, birim fiyatlar). Rozet '$giriş · $çıkış' kısa biçimde
  // kalır; mağaza remona bloğundaki TÜM oranlar tek satırda görünür.
  function priceTip(price, free, priced, unitPrices) {
    if (free === true) return 'Ücretsiz model — kullanım ücreti yok';
    if (priced === false) return 'Fiyatlandırılmamış — bu model mağazada satışta değil';
    const parts = [];
    const token = price && typeof price === 'object' && (Number(price.in) || Number(price.out));
    if (token) {
      parts.push('giriş ' + usd(price.in) + '/1M');
      if (Number(price.cached)) parts.push('cache okuma ' + usd(price.cached) + '/1M');
      if (Number(price.write)) parts.push('cache yazma ' + usd(price.write) + '/1M');
      parts.push('çıkış ' + usd(price.out) + '/1M');
    }
    if (Array.isArray(unitPrices)) {
      for (const u of unitPrices) {
        if (u && typeof u === 'object') parts.push(usd(u.amount) + (u.label ? ' ' + u.label : ''));
      }
    }
    return parts.join(' · ');
  }

  function badge(p) {
    return `<span class="pv-badge" style="--pv-h:${provHue(p.preset)}" aria-hidden="true">${esc(initial(p.name))}</span>`;
  }

  // dot — liste satırındaki durum noktası. "Etkin" demek "hazır" demek
  // DEĞİLDİR: yeşil yalnız kimlik (anahtar ya da reMona girişi) varken yanar;
  // kimliksiz kayıt nötr kalır (eklenen her uç "hazır" görünmesin).
  function dot(p) {
    if (p.enabled === false) return '<span class="ms-dot off" title="kapalı"></span>';
    if (p.lastTest && p.lastTest.ok === false) return '<span class="ms-dot warn" title="son sınamada bağlantı kurulamadı"></span>';
    // keyOptional sağlayıcılar anahtarsız çalışabilir (ör. yerel uçlar).
    const cred = p.hasKey === true || p.keyOptional === true || !!(p.oauth && p.oauth.connected);
    if (p.platform === true) {
      return cred
        ? '<span class="ms-dot ok" title="reMona hesabı bağlı"></span>'
        : '<span class="ms-dot idle" title="giriş yapılmadı"></span>';
    }
    return cred ? '<span class="ms-dot ok" title="anahtar kayıtlı"></span>' : '<span class="ms-dot idle" title="anahtar yok"></span>';
  }

  function sideItemHTML(p) {
    return `<button class="ms-item ${p.id === selectedId ? 'active' : ''}" type="button" data-pid="${esc(p.id)}">
      ${badge(p)}
      <span class="ms-name">${esc(p.name)}</span>
      ${dot(p)}
    </button>`;
  }

  // sideHTML — sıra ürün kararıdır: ANA sağlayıcı (reMona Platform) en üstte,
  // en altta "ek" sağlayıcılar. Ekler isteğe bağlıdır; liste onları vitrine
  // çıkarmaz.
  function sideHTML() {
    const platformRows = state.list.filter((p) => p.platform === true);
    const extra = state.list.filter((p) => p.platform !== true);
    const parts = [];
    parts.push('<div class="ms-group main">reMona Platform</div>');
    if (platformRows.length) parts.push(...platformRows.map(sideItemHTML));
    else parts.push('<div class="ms-empty">Ana sağlayıcı kaydı yok. <b>Sağlayıcı ekle</b> → <b>reMona Platform</b> ile geri getirin; reMona hesabınızla giriş yeterlidir.</div>');
    parts.push('<div class="ms-group">Ek sağlayıcılar <span class="dim">isteğe bağlı — kendi anahtarınızla</span></div>');
    if (extra.length) parts.push(...extra.map(sideItemHTML));
    else parts.push('<div class="ms-empty">Ek sağlayıcı yok. Gerekirse <b>Sağlayıcı ekle</b> ile kendi özel API veya yerel sunucu uçlarınızı ekleyebilirsiniz — reMona Platform yeterlidir.</div>');
    parts.push('<div class="ms-group">Uygulama</div>',
      `<button class="ms-item${mode === 'search' ? ' on' : ''}" data-nav="search" type="button">
         <span class="pv-badge" style="--pv-h:200" aria-hidden="true">${ico('search', 15)}</span>
         <span class="ms-item-main"><b>Web araması</b><small>SearXNG ve özel arama ucu — anahtarsız da çalışır</small></span>
       </button>`);
    return parts.join('');
  }

  // ── model sınaması (satırdaki oynat düğmesi) ─────────────────────────────
  //
  // Her model AYRI sınanır: uca küçük bir sohbet isteği gider ve ilk yanıt
  // parçasına kadar geçen süre ölçülür (ağ geçidi → gateway.testModel). Sonuç
  // satırda rozet olarak KALIR — panel yeniden çizilse de kaybolmaz (aynı
  // sağlayıcı sınamasının `lastTest` alanı gibi, ama model başına ve yalnız
  // bu oturumda). Sonuç DOM'a yerinde yazılır: tam yeniden çizim, kullanıcının
  // o an yazdığı ad/adres alanlarını silerdi.
  const modelTests = {};   // '<sağlayıcıId>::<modelId>' → { pending, ok, ms, text, error }
  const modelTestKey = (pid, mid) => String(pid) + SEP + String(mid);

  // fmtTestMs — ölçülen süre: 1 sn altı milisaniye, üstü saniye.
  const fmtTestMs = (n) => (!Number.isFinite(Number(n)) || Number(n) <= 0 ? ''
    : Number(n) < 1000 ? Math.round(Number(n)) + ' ms' : (Number(n) / 1000).toFixed(1).replace('.', ',') + ' sn');

  // testBadgeHTML — satırdaki sınama rozeti. `title` ham ayrıntıyı taşır
  // (yanıt parçası / hata metni); rozetin kendisi kısa kalır.
  function testBadgeHTML(t) {
    if (!t) return '';
    if (t.pending) return '<span class="ms-badge test pending" title="Model sınanıyor…">sınıyor…</span>';
    if (t.ok) {
      const tip = (t.text ? 'Yanıt: "' + t.text + '"' : 'Model yanıt verdi') + (t.ms ? ' · ilk parça ' + fmtTestMs(t.ms) : '');
      return `<span class="ms-badge test ok" title="${esc(tip)}">${esc(fmtTestMs(t.ms) || 'yanıt verdi')}</span>`;
    }
    return `<span class="ms-badge test err" title="${esc(t.error || 'sınanamadı')}">hata</span>`;
  }

  // paintTestRow — sonucu satıra YERİNDE yazar (yeniden çizim yok).
  function paintTestRow(row, state) {
    if (!row) return;
    const slot = row.querySelector('[data-testres]');
    if (slot) slot.innerHTML = testBadgeHTML(state);
    const btn = row.querySelector('.ms-test');
    if (btn) btn.disabled = !!(state && state.pending);
  }

  // runModelTest — satırdaki sınama düğmesinin işi. Aynı satırda ikinci bir
  // sınama başlatılmaz (düğme beklerken kilitli kalır).
  async function runModelTest(pid, mid, row) {
    const key = modelTestKey(pid, mid);
    if (modelTests[key] && modelTests[key].pending) return;
    if (!api.providersTestModel) {
      if (window.RemonaToast) window.RemonaToast('Model sınaması bu sürümde yok', 'err');
      return;
    }
    modelTests[key] = { pending: true };
    paintTestRow(row, modelTests[key]);
    let r = null;
    try {
      r = await api.providersTestModel(pid, mid);
    } catch (e) {
      r = { ok: false, error: String((e && e.message) || e) };
    }
    const ok = !!(r && r.ok);
    modelTests[key] = {
      ok,
      ms: Number(r && r.ms) || 0,
      text: String((r && r.text) || ''),
      error: String((r && r.error) || 'sınanamadı'),
    };
    paintTestRow(row, modelTests[key]);
    if (window.RemonaToast) {
      window.RemonaToast(ok
        ? 'Model yanıt verdi: ' + mid + (r.ms ? ' · ' + fmtTestMs(r.ms) : '')
        : 'Model yanıt vermedi: ' + mid + ' — ' + modelTests[key].error,
        ok ? 'ok' : 'err');
    }
  }

  function modelRowHTML(p, m) {
    const off = m.enabled === false;
    const ctx = fmtCtx(m.ctx);
    const price = fmtPrice(m.price, m.free, m.priced, m.unitPrices);
    const tip = priceTip(m.price, m.free, m.priced, m.unitPrices);
    const ms = m.mset || {};
    const vision = ms.inputs && ms.inputs.image === false
      ? false
      : (m.vision === true || (m.vision === undefined && p.vision !== false));
    const tuned = !!(m.mset && (m.mset.smart === false || m.mset.ctx || m.mset.maxOut || m.mset.mapping || m.mset.levels || m.mset.defaultLevel));
    // Sınama sonucu (varsa) rozet olarak satırda kalır; düğme beklerken kilitli.
    const tstate = modelTests[modelTestKey(p.id, m.id)];
    return `<div class="ms-model ${off ? 'off' : ''}">
      <span class="ms-mname" title="${esc(m.id)}">${esc(m.name || m.id)}</span>
      ${m.toolCall === false ? '<span class="ms-badge warn" title="Araç çağıramaz — coder modu bu modeli kullanamaz">araçsız</span>' : ''}
      ${price ? `<span class="ms-badge price" title="${esc(tip || 'mağaza yayın fiyatı — 1M token başına giriş · çıkış · cache')}">${esc(price)}</span>` : ''}
      ${ctx ? `<span class="ms-badge">${esc(ctx)}</span>` : ''}
      ${vision ? '<span class="ms-badge vision">Vision</span>' : ''}
      ${m.reasoning === true ? '<span class="ms-badge" title="Düşünce (reasoning) üretir">düşünce</span>' : ''}
      ${tuned ? '<span class="ms-badge" title="Bu model için elle ayar var">ayarlı</span>' : ''}
      <span class="ms-testres" data-testres>${testBadgeHTML(tstate)}</span>
      <button class="icon-btn ms-test" data-pact="mtest" data-mtest="${esc(m.id)}" title="Bu modeli sına — uca küçük bir istek gönderilir" aria-label="Modeli sına"${tstate && tstate.pending ? ' disabled' : ''}>${ico('play', 14)}</button>
      <button class="icon-btn" data-pact="medit" data-medit="${esc(m.id)}" title="Model ayarlarını düzenle">${ico('edit', 14)}</button>
      <button class="icon-btn" data-pact="mdel" data-mdel="${esc(m.id)}" title="Modeli listeden sil — Modelleri çek geri getirir">${ico('trash', 14)}</button>
      <label class="sw" title="${off ? 'Model listede gizli — aç' : 'Modeli listede göster'}">
        <input type="checkbox" data-model-toggle="${esc(m.id)}" ${off ? '' : 'checked'} />
        <span class="sw-track"></span>
      </label>
    </div>`;
  }

  // oauthSectionHTML — OAuth ile giriş bölümü (yalnız destekleyen ön ayarlarda).
  // Akış tarayıcıda sürdüğü için durum satırı + "Vazgeç" gösterilir; bağlıyken
  // hesap rozeti ve "Çıkış yap" görünür. Jetonlar hiç burada geçmez.
  function oauthSectionHTML(p) {
    if (p.oauthSupported !== true) return '';
    const pending = state.oauthPending[p.id];
    if (pending) {
      return `<div class="ms-field">
        <div class="ms-label"><span>reMona hesabı</span>
          <span class="dim">OAuth ile giriş</span></div>
        <div class="ms-oauth">
          <span class="ms-msg" data-oauth-msg>${esc(pending.message || 'giriş sürüyor…')}</span>
          <button class="btn-ghost" data-pact="oauthCancel" type="button">Vazgeç</button>
        </div>
      </div>`;
    }
    const conn = p.oauth;
    if (conn && conn.connected) {
      const when = conn.expiresAt ? new Date(conn.expiresAt).toLocaleString('tr-TR') : '';
      // Süresi dolmuş jeton = yenileme de olamamış (ağ hatası / invalid_grant).
      // İstekler 401 alır; kullanıcı yeniden girişle düzeltebilir.
      const stale = !!conn.expiresAt && conn.expiresAt <= Date.now();
      return `<div class="ms-field">
        <div class="ms-label"><span>reMona hesabı</span>
          <span class="dim">OAuth ile bağlı</span></div>
        <div class="ms-oauth">
          <span class="ms-oauth-account" title="${esc(when ? 'jeton geçerlilik: ' + when : '')}">
            <span class="ms-oauth-ic${stale ? ' stale' : ''}">${ico(stale ? 'warn' : 'check', 14)}</span> ${esc(conn.account || 'bağlı')}
            ${when ? `<span class="dim"> · jeton: ${esc(when)}</span>` : ''}
            ${stale ? '<span class="ms-oauth-stale"> · jeton süresi doldu</span>' : ''}
          </span>
          <button class="btn-ghost" data-pact="oauthLogout" type="button">Çıkış yap</button>
        </div>
        ${stale ? '<div class="ms-hint">Jeton yenilenemedi — istekler 401 alır. Çıkış yapıp yeniden giriş yapın.</div>' : ''}
      </div>`;
    }
    return `<div class="ms-field">
      <div class="ms-label"><span>reMona hesabı</span>
        <span class="dim">anahtar yerine giriş</span></div>
      <div class="ms-oauth">
        <button class="btn-oauth" data-pact="oauth" type="button">${ico('lock', 14)} reMona hesabınızla giriş yapın</button>
      </div>
      <div class="ms-hint">Tarayıcıda hesabınıza giriş yapıp erişimi onaylarsınız; uygulama yalnız
        kısa ömürlü bir jeton saklar, şifrenizi görmez.</div>
    </div>`;
  }

  // detailHTML — seçili sağlayıcının detayı (referans düzeni: başlık + anahtar
  // + adres + API biçimi + anahtar + model listesi).
  function detailHTML(p) {
    const pre = presetOf(p) || {};
    const models = Array.isArray(p.models) ? p.models : [];
    const agentAllowed = pre.agent === true || pre.allowAgent === true;
    const keyPlaceholder = p.hasKey
      ? 'kayıtlı (' + esc(p.keyHint || '••••') + ') — değiştirmek için yazın'
      : (pre.keyHint || 'anahtarı yapıştırın');
    const testLine = p.lastTest
      ? ico(p.lastTest.ok ? 'check' : 'warn', 13) + ' ' + esc(p.lastTest.detail || (p.lastTest.ok ? 'bağlı' : 'bağlantı yok'))
      : (models.length ? models.length + ' model listelendi' : 'henüz sınanmadı');
    return `
      <div class="ms-detail-head">
        ${badge(p)}
        <b>${esc(p.name)}</b>
        <span class="ms-kind">${esc(kindLabel(p))}</span>
        <span class="grow"></span>
        <label class="sw" title="Sağlayıcıyı aç/kapat">
          <input type="checkbox" data-prov="enabled" ${p.enabled !== false ? 'checked' : ''} />
          <span class="sw-track"></span>
        </label>
        <button class="icon-btn" data-pact="menu" title="Diğer işlemler">${ico('more', 16)}</button>
        <div class="menu" data-prov-menu hidden>
          <button data-pact="test">Bağlantıyı sına</button>
          <button data-pact="models">Modelleri çek</button>
          ${p.hasKey ? '<button data-pact="clearKey">Anahtarı sil</button>' : ''}
          <button data-pact="del" class="danger">Sağlayıcıyı sil</button>
        </div>
      </div>

      <div class="ms-field">
        <label class="ms-label" for="provName">Sağlayıcı adı</label>
        <input id="provName" data-prov="name" value="${esc(p.name)}" spellcheck="false" />
      </div>

      <div class="ms-field">
        <div class="ms-label"><span>Adres (base URL)</span>
          ${pre.hint ? `<span class="dim">${esc(pre.hint)}</span>` : ''}</div>
        <input data-prov="baseUrl" value="${esc(p.baseUrl)}" placeholder="https://…/v1" spellcheck="false" />
      </div>

      <div class="ms-field">
        <div class="ms-label"><span>API biçimi</span></div>
        <select data-prov="kind">
          <option value="openai" ${p.kind !== 'anthropic' ? 'selected' : ''}>Chat Completions biçimi (/v1/chat/completions)</option>
          <option value="anthropic" ${p.kind === 'anthropic' ? 'selected' : ''}>Messages API biçimi (/v1/messages)</option>
        </select>
      </div>

      <div class="ms-field">
        <div class="ms-label"><span>${esc(pre.keyLabel || 'API anahtarı')}</span>
          ${pre.keyOptional ? '<span class="dim">anahtarsız da çalışır</span>' : ''}</div>
        <span class="ms-input-wrap">
          <input data-prov="apiKey" type="text" value="" placeholder="${keyPlaceholder}" spellcheck="false" autocomplete="off" />
          <button class="icon-btn" data-pact="keyeye" title="Anahtarı göster">${ico('eye', 15)}</button>
        </span>
      </div>
      ${oauthSectionHTML(p)}

      <div class="ms-opts">
        <label class="steps-label" title="Bu sağlayıcıya görsel (ekran görüntüsü/resim) gönderilebilir">
          <input type="checkbox" data-prov="vision" ${p.vision !== false ? 'checked' : ''} /> görsel
        </label>
        ${agentAllowed ? `<label class="steps-label" title="Bu uç nokta /v1/agent/run sunuyor (araç döngüsü / coder modu)">
          <input type="checkbox" data-prov="agent" ${p.agent === true ? 'checked' : ''} ${pre.agent === true ? 'disabled' : ''} /> coder
        </label>` : ''}
      </div>

      ${p.platform === true ? `
      <div class="ms-field" data-plan-card>
        <div class="ms-label"><span>Coder paketi ve kullanım</span>
          <button class="btn-ghost" data-pact="planConsole">Konsolda yönet</button></div>
        <div id="provPlanBox" class="prov-plan"></div>
      </div>` : ''}

      <div class="ms-field">
        <div class="ms-label"><span>Model listesi</span>
          <span class="ms-label-actions">
            <button class="btn-ghost" data-pact="madd" title="Uçta listelenmeyen bir modeli elle ekle">+ Model ekle</button>
            <button class="btn-ghost" data-pact="models">Modelleri çek</button>
          </span></div>
        <div class="ms-models">
          ${models.length
            ? models.map((m) => modelRowHTML(p, m)).join('')
            : `<div class="ms-models-empty">Liste boş — <b>Modelleri çek</b> uç noktanın
               <code>/v1/models</code> listesini getirir.</div>`}
        </div>
      </div>

      <div class="ms-foot">
        <span class="ms-msg ${p.lastTest ? (p.lastTest.ok ? 'ok' : 'err') : ''}" data-prov-msg>${testLine}</span>
      </div>
      ${pre.note ? `<div class="prov-note">${esc(pre.note)}</div>` : ''}`;
  }

  // catalogHTML — "Sağlayıcı ekle": ana sağlayıcı EN ÜSTTE ve tek başına;
  // diğerleri "isteğe bağlı ek" başlığı altında listelenir.
  function catalogHTML() {
    const groups = [
      { title: 'reMona Platform', note: 'Ana sağlayıcı — reMona hesabınızla giriş yapın, kendi anahtarınızı da kullanabilirsiniz', items: state.presets.filter((p) => p.platform) },
      { title: 'Ek sağlayıcılar', note: 'İsteğe bağlı — kendi API anahtarınızla', items: state.presets.filter((p) => !p.platform) },
    ];
    const grid = (items) => `<div class="ms-cat-grid">${items.map((pre) => {
      const have = state.list.filter((p) => p.preset === pre.id).length;
      return `<button class="ms-cat" type="button" data-preset="${esc(pre.id)}" title="${esc(pre.hint || '')}">
        <span class="pv-badge" style="--pv-h:${provHue(pre.id)}" aria-hidden="true">${esc(initial(pre.label))}</span>
        <span class="ms-cat-main"><b>${esc(pre.label)}</b><small>${esc(pre.hint || '')}</small></span>
        ${pre.oauth ? '<span class="pv-state oauth" title="reMona hesabınızla OAuth ile giriş yapabilirsiniz">OAuth</span>' : ''}
        ${have ? `<span class="pv-state">${have} kayıtlı</span>` : ico('chevron', 14)}
      </button>`;
    }).join('')}</div>`;
    return `
      <div class="ms-cat-head">
        <button class="icon-btn" data-pact="catback" title="Geri">${ico('arrow-left', 16)}</button>
        <b>Sağlayıcı ekle</b>
      </div>
      ${groups.filter((g) => g.items.length).map((g) => `
        <div class="ms-cat-title">${esc(g.title)}${g.note ? ` <span class="dim">${esc(g.note)}</span>` : ''}</div>${grid(g.items)}`).join('')}`;
  }

  // SEARCH_FIELDS — ayar ekranındaki arama alanları.
  const SEARCH_FIELDS = [
    { key: 'searxngUrl', name: 'searxngUrl', kind: 'url', label: 'SearXNG sunucu adresi', hint: 'kendi meta-arama sunucunuz (format=json açık)', ph: 'http://127.0.0.1:8080', off: 'isteğe bağlı' },
    { key: 'customSearchUrl', name: 'customSearchUrl', kind: 'url', label: 'Özel arama ucu (URL)', hint: 'JSON/MCP arama API adresi', ph: 'https://search.example.com/search', off: 'isteğe bağlı' },
    { key: 'customSearchKey', name: 'customSearch', kind: 'key', label: 'Özel arama API anahtarı', hint: 'özel arama ucu için isteğe bağlı Bearer anahtarı', ph: 'isteğe bağlı API anahtarı', off: 'isteğe bağlı' },
  ];

  // searchHTML — uygulama web araması ayarları.
  function searchHTML() {
    const any = SEARCH_KEY_NAMES.some((n) => searchInfo[n] === true) || SEARCH_URL_NAMES.some((u) => !!searchInfo[u]);
    const rows = SEARCH_FIELDS.map((f) => {
      if (f.kind === 'url') {
        const cur = String(searchInfo[f.name] || '');
        return `
        <div class="ms-field">
          <div class="ms-label"><span>${esc(f.label)}</span>
            <span class="dim">${esc(f.hint)}</span></div>
          <div class="ms-key-row">
            <input class="ms-input" type="text" data-sk="${f.key}" value="${esc(cur)}" autocomplete="off" spellcheck="false"
              placeholder="${f.ph}">
            <span class="ms-msg ${cur ? 'ok' : ''}">${cur ? ico('check', 12) + ' kayıtlı' : f.off}</span>
          </div>
        </div>`;
      }
      const has = searchInfo[f.name] === true;
      return `
      <div class="ms-field">
        <div class="ms-label"><span>${esc(f.label)}</span>
          <span class="dim">${esc(f.hint)}</span></div>
        <div class="ms-key-row">
          <input class="ms-input" type="text" data-sk="${f.key}" autocomplete="off" spellcheck="false"
            placeholder="${has ? 'kayıtlı — değiştirmek için yazın' : f.ph}">
          <span class="ms-msg ${has ? 'ok' : ''}">${has ? ico('check', 12) + ' kayıtlı' : f.off}</span>
        </div>
      </div>`;
    }).join('');
    return `
      <div class="ms-cat-head">
        <button class="icon-btn" data-pact="searchback" title="Geri">${ico('arrow-left', 16)}</button>
        <b>Web araması</b>
      </div>

      <div class="ms-foot">
        <span class="ms-msg ${any ? 'ok' : ''}" data-search-msg>
          ${any ? 'Özel arama yapılandırması kayıtlı — arama önce yapılandırılan uçtan yapılır.'
                : 'Özel uç yok — arama açık başvuru kaynaklarıyla çalışır (Wikipedia / Stack Exchange).'}
        </span>
      </div>
      ${rows}
      <div class="prov-note">Tüm alanlar isteğe bağlıdır. Anahtarlar yalnız bu bilgisayarda, uygulama verisi klasöründe saklanır ve asla renderer'a gönderilmez — burada yalnız var olup olmadıkları görünür.</div>
      <div class="ms-foot">
        <button class="btn-ghost" data-pact="searchSave" type="button">Kaydet</button>
        <button class="btn-ghost" data-pact="searchClear" type="button">Ayarları temizle</button>
      </div>`;
  }

  // saveSearchKeys — yalnız DOLDURULAN alanları gönderir; boş bırakılan anahtar
  // silinmez (aksi hâlde "kaydet" diğerini de düşürürdü). Silmek için açık
  // "Anahtarları sil" düğmesi vardır.
  async function saveSearchKeys(root) {
    const patch = {};
    for (const el of root.querySelectorAll('[data-sk]')) {
      const v = el.value.trim();
      if (v) patch[el.dataset.sk] = v;
    }
    if (!Object.keys(patch).length) {
      if (window.RemonaToast) window.RemonaToast('Yeni anahtar girilmedi');
      return;
    }
    const r = await api.searchSet(patch);
    if (r && r.ok) {
      searchInfo = mergeSearchInfo(r.info);
      renderSettings();
      if (window.RemonaToast) window.RemonaToast('Arama anahtarı kaydedildi');
    } else if (window.RemonaToast) {
      window.RemonaToast('Anahtar kaydedilemedi: ' + ((r && r.error) || '?'), 'err');
    }
  }

  function renderDetail() {
    const box = document.getElementById('provDetail');
    if (!box) return;
    if (mode === 'catalog') { box.innerHTML = catalogHTML(); return; }
    if (mode === 'search') { box.innerHTML = searchHTML(); return; }
    const p = byId(selectedId) || state.list[0] || null;
    if (!p) {
      box.innerHTML = `<div class="ms-empty">Sağlayıcı tanımlı değil. <b>Sağlayıcı ekle</b> ile
        katalogdan seçin — çoğu için yalnız API anahtarını yapıştırmak yeterli.</div>`;
      return;
    }
    selectedId = p.id;
    box.innerHTML = detailHTML(p);
    // Kaydedilmemiş anahtar çizimden sonra geri yazılır (bkz. pendingKey notu):
    // panel tazelendiğinde yazan kullanıcının metni kaybolmaz, "Kaydet"
    // dendiğinde de readForm değeri formdan okur.
    const keyInput = box.querySelector('[data-prov="apiKey"]');
    if (keyInput && pendingKey && pendingKeyPid === p.id) keyInput.value = pendingKey;
    // Platform (ana bağlantı) detayında paket/kota kartı: panel aynı plan.js
    // görünümünü AYRI kutuda çizer. Veri yoksa panel kendi "giriş yapılmadı" notunu yazar.
    if (p.platform === true && document.getElementById('provPlanBox') && window.RemonaPlan && window.RemonaPlan.render) {
      Promise.resolve(window.RemonaPlan.render('provPlanBox')).catch(() => {});
    }
  }

  function renderSettings() {
    const side = document.getElementById('provSideList');
    if (side) {
      side.innerHTML = sideHTML();
      // Liste tazelendiğinde satırlar sırayla belirir (dekoratif; hareket
      // tercihi kapalıysa CSS süreyi sıfırlar). app.js → RemonaMotion.replay.
      const motion = window.RemonaMotion;
      if (motion && motion.replay) motion.replay(side, 'anim-in', 420);
    }
    renderDetail();
  }

  // Durum satırı: simge metne gömülmez — true ✓, false !, null nötr (simgesiz).
  function setMsg(text, ok) {
    const el = document.querySelector('#provDetail [data-prov-msg]');
    if (!el) return;
    el.className = 'ms-msg' + (ok === true ? ' ok' : ok === false ? ' err' : '');
    const icon = ok === true ? ico('check', 13) : ok === false ? ico('warn', 13) : '';
    el.innerHTML = (icon ? icon + ' ' : '') + esc(text);
  }

  function formValue(field) {
    const el = document.querySelector(`#provDetail [data-prov="${field}"]`);
    if (!el) return undefined;
    if (el.type === 'checkbox') return el.checked;
    return el.value;
  }

  // readForm — detay formundaki düzenlemeleri patch'e çevirir (yalnız değişen).
  function readForm() {
    const p = byId(selectedId);
    if (!p || mode !== 'detail') return null;
    const patch = {};
    const name = String(formValue('name') || '').trim();
    if (name && name !== p.name) patch.name = name;
    const baseUrl = String(formValue('baseUrl') || '').trim();
    if (baseUrl && baseUrl.replace(/\/+$/, '') !== String(p.baseUrl).replace(/\/+$/, '')) patch.baseUrl = baseUrl;
    const kind = formValue('kind');
    if (kind && kind !== p.kind) patch.kind = kind;
    const key = String(formValue('apiKey') || '').trim();
    if (key) patch.apiKey = key;
    const enabled = formValue('enabled');
    if (enabled !== undefined && enabled !== (p.enabled !== false)) patch.enabled = enabled;
    const vision = formValue('vision');
    if (vision !== undefined && vision !== (p.vision !== false)) patch.vision = vision;
    const agent = formValue('agent');
    if (agent !== undefined && agent !== (p.agent === true)) patch.agent = agent;
    return Object.keys(patch).length ? { id: p.id, patch, p } : null;
  }

  // applyPending — formdaki bekleyen düzenlemeleri yazar; adres/anahtar/biçim
  // değiştiyse model listesi tazelenir. Sağlayıcı değiştirmeden, bölüm
  // değiştirmeden ve ayarlardan çıkarken çağrılır.
  async function applyPending() {
    const rec = readForm();
    if (!rec) return { ok: true, changed: 0 };
    const r = await update(rec.id, rec.patch);
    if (!r || r.ok === false) {
      return { ok: false, error: (rec.p.name || rec.id) + ': ' + ((r && r.error) || 'kaydedilemedi') };
    }
    if (rec.patch.apiKey !== undefined) { pendingKey = ''; pendingKeyPid = ''; }
    if (rec.patch.baseUrl || rec.patch.apiKey || rec.patch.kind) {
      try { await refreshModels(rec.id); } catch { /* elle "Modelleri çek" */ }
    }
    renderSettings();
    onChanged();
    return { ok: true, changed: 1 };
  }

  // applyCards — eski ad (app.js "kaydet ve çık" akışı buradan geçer).
  const applyCards = applyPending;

  function selectProvider(id) {
    if (id === selectedId && mode === 'detail') return Promise.resolve();
    return applyPending().then(() => {
      selectedId = String(id || '');
      mode = 'detail';
      renderSettings();
    });
  }

  function openCatalog() {
    applyPending().then(() => { mode = 'catalog'; renderSettings(); });
  }

  function closeCatalog() {
    mode = 'detail';
    renderSettings();
  }

  // ── model ayarları diyaloğu (model satırındaki kalem) ───────────────────
  //
  // Akıllı yapılandırma AÇIKKEN çıktı sınırı sağlayıcının model meta'sından
  // türetilir ve alan kilitlidir; KAPALIYKEN elle girilen değerler geçerlidir.
  // BAĞLAM PENCERESİ HER İKİ DURUMDA DA DÜZENLENEBİLİR: uçtan türetilenden
  // farklı bir değer yazılırsa "elle ayar" sayılır (mset.ctx) ve model listesi
  // yeniden çekilse de sağlayıcı meta'sını ezer. Bağlam penceresi etkin değer
  // olarak model kaydına yazılır (ctx) — besteci bağlam göstergesi onu okur.

  const MM_INPUTS = ['text', 'image', 'video', 'pdf'];
  const MM_CAPS = ['structured', 'webSearch', 'midSystem'];
  // MM_LEVELS — "bilinen eforlar" yedek merdiveni. app.js'in EFFORT_FALLBACK'ı
  // ile AYNI olmak ZORUNDA (aynı jeton kümesi): diyaloğun yedek listesi chat
  // çipinin yedek merdiveninden farklıysa, uç liste yayınlamadığında iki ekran
  // farklı seviyeler gösterir ("orta"/"çok yüksek" birinde var, diğerinde yok).
  // Uç liste bildirdiğinde ikisi de metasını izler — bu liste yalnız uç SUSUNCA
  // devreye girer.
  const MM_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
  // MM_EFFORT_LABELS — jeton → görünen ad. app.js EFFORT_LABELS ile AYNI
  // olmak ZORUNDA: aynı seviye sohbet menüsünde "Çok yüksek", diyalogda ham
  // "xhigh" yazarsa iki ekran birbirini tutmaz (kullanıcının bildirdiği
  // "tutmuyor" durumu). Tanınmayan jeton ham adıyla görünür (kaybolmaz).
  const MM_EFFORT_LABELS = {
    none: 'kapalı', minimal: 'en az', low: 'düşük', medium: 'orta',
    high: 'yüksek', xhigh: 'çok yüksek', max: 'maks',
  };
  const mmEffortLabel = (v) => MM_EFFORT_LABELS[v] || v;
  let mmTarget = null; // { pid, mid }
  let mmLevels = [];

  const mmId = (id) => document.getElementById(id);
  const mmBox = () => mmId('modalModel');

  function mmModel(pid, mid) {
    const p = byId(pid);
    const m = p && (p.models || []).find((x) => x.id === mid);
    return { p, m: m || null };
  }

  // metaDefaults — akıllı yapılandırmanın model meta'sından türettiği değerler.
  function metaDefaults(pid, mid) {
    const { m } = mmModel(pid, mid);
    const meta = (m && m.effort) || null;
    // Uç açıkça "efor yok" diyorsa (gateway `effortMeta` → {supported:false})
    // seviye YOKTUR ve yedek merdivene DÜŞÜLMEZ: sohbet menüsü (app.js
    // effortLadder) bu durumda merdiveni boş bırakıp yalnız "Otomatik" gösterir.
    // Diyalog yedek listeyi çizerse iki ekran çelişir — kullanıcı ayarlarda
    // seviye görür ama sohbette seçemez.
    if (meta && meta.supported === false) {
      return {
        ctx: Number(m && m.ctx) || 0,
        image: !(m && m.vision === false),
        levels: [],
        noEffort: true,
      };
    }
    // Ucun bildirdiği seviyeler sohbet efor menüsüyle AYNI biçimde okunur:
    // boşluk atılır, küçük harfe indirilir, en çok 24 karakter, yinelenenler
    // atılır (app.js effortMetaFor ile aynı sözleşme). Ham liste burada
    // çizilirse diyalogda "High" / sohbette 'high' görünüyordu.
    const raw = (meta && Array.isArray(meta.levels) && meta.levels.length)
      ? meta.levels
      : MM_LEVELS;
    const seen = new Set();
    const levels = [];
    for (const lv of raw) {
      const s = String(lv == null ? '' : lv).trim().toLowerCase().slice(0, 24);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      levels.push(s);
      if (levels.length >= 12) break;
    }
    if (!levels.length) levels.push(...MM_LEVELS);
    return { ctx: Number(m && m.ctx) || 0, image: !(m && m.vision === false), levels, noEffort: false };
  }

  function mmLevelsRender() {
    const box = mmId('mmLevels');
    if (!box) return;
    const d = mmTarget ? metaDefaults(mmTarget.pid, mmTarget.mid) : null;
    // Uç "efor yok" diyorsa liste çizilmez, ekle/çıkar düğmesi de yok: sohbet
    // menüsü de bu modelde yalnız "Otomatik" gösterir (bkz. metaDefaults).
    if (d && d.noEffort) {
      box.innerHTML = '<p class="mm-hint">Bu model düşünme eforu bildirmiyor; sohbet menüsünde yalnız “Otomatik” görünür.</p>';
      return;
    }
    // Çip görünen adı yazar (sohbet menüsüyle AYNI: "yüksek", "çok yüksek");
    // ham jeton `title`'da durur — ekleme alanı jeton beklediği için kaybolmasın.
    box.innerHTML = mmLevels.map((lv, i) => `<span class="mm-chip">
        <span title="${esc(lv)}">${esc(mmEffortLabel(lv))}</span>
        <button class="mm-x" type="button" data-lvdel="${i}" title="Seviyeyi kaldır">${ico('x', 12)}</button>
      </span>`).join('')
      + `<button class="mm-chip add" type="button" data-lvadd title="Seviye ekle">${ico('plus', 13)}</button>`;
    // Varsayılan seçici ETKİN merdivenden beslenir; liste değişince tazelenir.
    if (mmId(mmDefaultLevelId)) mmDefaultLevelRender();
  }

  const mmDefaultLevelId = 'mmDefaultLevel';

  // mmDefaultLevelField — modelin kendi varsayılan eforu (reMona `defaultLevel`).
  // Alan DİNAMİK kurulur: index.html'e yeni bir modal alanı eklemek stil/kapı
  // yüzeyini büyütürdü (aynı gerekçe model kuralları diyaloğunda da yazılı).
  function mmDefaultLevelField() {
    let selEl = mmId(mmDefaultLevelId);
    if (selEl) return selEl;
    const body = mmId('mmAdvBody');
    if (!body) return null;
    const wrap = document.createElement('label');
    wrap.className = 'mm-field';
    wrap.innerHTML = '<span class="mm-label">Varsayılan efor seviyesi'
      + '<span class="mm-help" title="Sohbet menüsünde “Otomatik” seçiliyken gönderilecek seviye. Boş = hiçbir efor alanı gönderilmez, uç kendi varsayılanını uygular. Modelin bildirdiği seviyeler dışındaki bir değer kaydedilmez." data-icon="help" data-icon-size="13"></span>'
      + '</span>'
      + '<select id="mmDefaultLevel" class="model-select" aria-label="Varsayılan efor seviyesi"></select>'
      + '<p class="mm-hint" id="mmDefaultLevelHint"></p>';
    const levels = mmId('mmLevels');
    const field = levels && levels.closest('.mm-field');
    if (field && field.parentNode) field.parentNode.insertBefore(wrap, field.nextSibling);
    else body.appendChild(wrap);
    wrap.querySelectorAll('[data-icon]').forEach((el) => {
      const svg = ico(el.dataset.icon, Number(el.dataset.iconSize) || 13);
      if (svg) el.innerHTML = svg;
    });
    return mmId(mmDefaultLevelId);
  }

  // mmDefaultLevelRender — seçenekler ETKİN merdivenden gelir (mmLevels).
  function mmDefaultLevelRender(value) {
    const selEl = mmDefaultLevelField();
    if (!selEl) return;
    const cur = value !== undefined ? String(value || '') : String(selEl.value || '');
    const opts = ['<option value="">(yok — uç varsayılanı)</option>']
      .concat(mmLevels.map((lv) => `<option value="${esc(lv)}">${esc(mmEffortLabel(lv))}</option>`));
    selEl.innerHTML = opts.join('');
    selEl.value = mmLevels.includes(cur) ? cur : '';
    const hint = mmId('mmDefaultLevelHint');
    if (hint) {
      hint.textContent = mmLevels.length
        ? '“Otomatik” seçiliyken bu seviye gönderilir; “yok” seçilirse istek efor alanı olmadan gider.'
        : 'Bu modelde seviye listesi yok — varsayılan seçilemez.';
    }
    selEl.disabled = !mmLevels.length;
  }

  function mmLevelAdd() {
    const box = mmId('mmLevels');
    if (!box || box.querySelector('.mm-level-in')) return;
    const addBtn = box.querySelector('[data-lvadd]');
    const inp = document.createElement('input');
    inp.className = 'mm-level-in';
    inp.placeholder = 'seviye';
    inp.maxLength = 24;
    addBtn.replaceWith(inp);
    inp.focus();
    let done = false;
    const commit = (save) => {
      if (done) return;
      done = true;
      // Girilen jeton kaydetme/kırpma sözleşmesi sohbet tarafıyla AYNI olmalı
      // (app.js normEffort / gateway effortLevels): boşluk atılır, küçük harfe
      // indirilir, en çok 24 karakter. Aksi halde diyaloğa "High" yazıldığında
      // sohbet efor menüsünde 'high' okunur ama diyaloğun listesi ham "High"
      // taşımaya devam eder — iki ekran aynı modelde farklı seviyeler gösterir.
      const v = String(inp.value || '').trim().toLowerCase().slice(0, 24);
      if (save && v && !mmLevels.includes(v) && mmLevels.length < 12) mmLevels.push(v);
      mmLevelsRender();
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(true); }
      else if (e.key === 'Escape') { e.preventDefault(); commit(false); }
    });
    inp.addEventListener('blur', () => commit(true));
  }

  function mmSmartHint() {
    const el = mmId('mmSmartHint');
    if (!el || !mmTarget) return;
    const smart = mmId('mmSmart').checked;
    const d = metaDefaults(mmTarget.pid, mmTarget.mid);
    el.textContent = smart
      ? 'Değerler sağlayıcının model meta\'sından türetilir'
        + (d.ctx ? ' (bağlam ' + d.ctx.toLocaleString('tr-TR') + ' token)' : '')
        + '; çıktı sınırı kilitlidir. Bağlam penceresine elle yazdığınız değer korunur.'
      : 'Elle ayar: değerler yalnız bu model için geçerlidir ve model listesi yeniden çekilse de korunur.';
  }

  // mmCtxHint — bağlam penceresi alanının altındaki durum satırı: yazılan değer
  // uçtan türetilenle aynıysa "uç izleniyor", farklıysa "elle ayar — çek korur".
  const mmCtxHint = () => {
    const el = mmId('mmCtxHint');
    if (!el || !mmTarget) return;
    const d = metaDefaults(mmTarget.pid, mmTarget.mid);
    const typed = Math.round(Number(mmId('mmCtx').value) || 0);
    const upto = d.ctx ? d.ctx.toLocaleString('tr-TR') : '—';
    el.textContent = typed > 0 && typed !== d.ctx
      ? 'Elle ayar: ' + typed.toLocaleString('tr-TR') + ' token — model listesi yeniden çekilse de korunur.'
      : (typed > 0
        ? 'Uçtan türetilen değer (' + upto + ' token) geçerli.'
        : 'Boş: ucun bildirdiği değer' + (d.ctx ? ' (' + upto + ' token)' : ' — yoksa gösterge kapalı') + ' kullanılır.');
  };

  // mmLock — akıllı yapılandırma açıkken YALNIZ türetilen alan (çıktı sınırı)
  // kilitlenir. Bağlam penceresi kilitlenmez: elle yazılan değer korunur
  // (mset.ctx) ve model listesi yeniden çekilse de uç metasını ezer.
  function mmLock(smart) {
    const el = mmId('mmMaxOut');
    if (!el) return;
    el.disabled = smart;
    el.closest('.mm-field')?.classList.toggle('mm-locked', smart);
  }

  function mmValidateMapping(text) {
    const t = String(text || '')
      .replace(/reasoningLevel/g, '"high"')
      .replace(/"reasoningBudget"/g, '4096')
      .replace(/reasoningBudget/g, '4096');
    try {
      const j = JSON.parse(t);
      if (!j || typeof j !== 'object' || Array.isArray(j)) return 'üst düzey bir nesne olmalı';
      return '';
    } catch (e) {
      return 'geçersiz JSON: ' + String((e && e.message) || e).slice(0, 90);
    }
  }

  function openModelDialog(pid, mid) {
    const { p, m } = mmModel(pid, mid);
    if (!p || !m || !mmBox()) return;
    mmTarget = { pid, mid };
    const ms = m.mset || {};
    const d = metaDefaults(pid, mid);
    const smart = ms.smart !== false;
    mmId('mmModel').textContent = mid;
    mmId('mmSmart').checked = smart;
    mmId('mmCtx').value = ms.ctx || d.ctx || '';
    mmId('mmMaxOut').value = ms.maxOut || '';
    mmId('mmInputs').querySelectorAll('[data-input]').forEach((el) => {
      const k = el.dataset.input;
      if (k === 'text') { el.checked = true; return; }
      el.checked = ms.inputs ? ms.inputs[k] !== false : (k === 'image' ? d.image : false);
    });
    mmBox().querySelectorAll('[data-cap]').forEach((el) => {
      el.checked = !!(ms.caps && ms.caps[el.dataset.cap]);
    });
    // supported:false'da kayıtlı (bayat) özel liste yok sayılır — sohbet menüsü
    // de bu modelde özel listeyi kullanmaz (app.js effortMetaFor).
    mmLevels = d.noEffort ? [] : (Array.isArray(ms.levels) && ms.levels.length ? ms.levels : d.levels).slice();
    mmLevelsRender();
    mmDefaultLevelRender(ms.defaultLevel || '');
    mmId('mmMapping').value = ms.mapping || '';
    mmId('mmMappingHint').textContent = 'Boş = eşleme yok. Yer tutucular: reasoningLevel (metin), reasoningBudget (sayısal token).';
    mmId('mmAdvBody').hidden = true;
    mmId('mmAdv').setAttribute('aria-expanded', 'false');
    mmLock(smart);
    mmCtxHint();
    mmSmartHint();
    mmBox().classList.remove('hidden');
    if (window.RemonaModal) window.RemonaModal.enter(mmBox());
    setTimeout(() => { const el = mmId('mmSmart'); if (el) el.focus(); }, 40);
  }

  function closeModelDialog() {
    const box = mmBox();
    if (!box || box.classList.contains('hidden')) return;
    box.classList.add('hidden');
    if (window.RemonaModal) window.RemonaModal.exit(box);
    mmTarget = null;
  }

  async function mmSave() {
    if (!mmTarget) return;
    const smart = mmId('mmSmart').checked;
    const typed = Math.round(Number(mmId('mmCtx').value) || 0);
    const maxOut = Math.round(Number(mmId('mmMaxOut').value) || 0);
    const mapping = String(mmId('mmMapping').value || '').trim();
    if (mapping) {
      const err = mmValidateMapping(mapping);
      if (err) {
        mmId('mmMappingHint').innerHTML = ico('warn', 13) + ' ' + esc(err);
        mmId('mmAdvBody').hidden = false;
        mmId('mmAdv').setAttribute('aria-expanded', 'true');
        mmId('mmMapping').focus();
        return;
      }
    }
    const inputs = {};
    mmId('mmInputs').querySelectorAll('[data-input]').forEach((el) => { inputs[el.dataset.input] = el.checked; });
    const caps = {};
    mmBox().querySelectorAll('[data-cap]').forEach((el) => { if (el.checked) caps[el.dataset.cap] = true; });
    const d = metaDefaults(mmTarget.pid, mmTarget.mid);
    // Elle verilen bağlam penceresi: akıllı yapılandırma KAPALIYKEN girilen her
    // değer "elle ayar"dır; AÇIKKEN yalnız uçtan türetilenden FARKLI değer bu
    // işareti alır — aynıysa değer uçtan izlenmeye devam eder. İşaret (mset.ctx)
    // olmadan "Modelleri çek" elle verilen değeri sessizce ezerdi.
    const manualCtx = typed > 0 && (!smart || typed !== d.ctx);
    const ctx = typed > 0 ? typed : (smart ? d.ctx : 0);
    const mset = {};
    if (!smart) mset.smart = false;
    if (manualCtx) mset.ctx = ctx;
    if (maxOut > 0) mset.maxOut = maxOut;
    if (Object.keys(caps).length) mset.caps = caps;
    // girdiler: metin her zaman açık; diğerleri yalnız varsayılandan farklıysa yazılır
    const inputsDiff = MM_INPUTS.some((k) => (k === 'text' ? false : inputs[k] !== (k === 'image' ? d.image : false)));
    if (inputsDiff) mset.inputs = inputs;
    if (mmLevels.length && mmLevels.join('|') !== d.levels.join('|')) mset.levels = mmLevels.slice();
    const defLevel = mmId(mmDefaultLevelId) ? String(mmId(mmDefaultLevelId).value || '').trim() : '';
    if (defLevel && mmLevels.includes(defLevel)) mset.defaultLevel = defLevel;
    if (mapping) mset.mapping = mapping;

    const r = await update(mmTarget.pid, { modelSettings: { id: mmTarget.mid, ctx, mset } });
    if (!r || r.ok === false) {
      mmId('mmMappingHint').innerHTML = ico('warn', 13) + ' ' + esc((r && r.error) || 'kaydedilemedi');
      return;
    }
    const name = mmTarget.mid;
    closeModelDialog();
    renderDetail();
    onChanged();
    if (window.RemonaToast) window.RemonaToast('Model ayarları kaydedildi: ' + name);
  }

  function mmResetForm() {
    if (!mmTarget) return;
    const d = metaDefaults(mmTarget.pid, mmTarget.mid);
    mmId('mmSmart').checked = true;
    mmId('mmCtx').value = d.ctx || '';
    mmId('mmMaxOut').value = '';
    mmId('mmInputs').querySelectorAll('[data-input]').forEach((el) => {
      const k = el.dataset.input;
      el.checked = k === 'text' || (k === 'image' && d.image);
    });
    mmBox().querySelectorAll('[data-cap]').forEach((el) => { el.checked = false; });
    mmLevels = d.levels.slice();
    mmLevelsRender();
    mmDefaultLevelRender('');
    mmId('mmMapping').value = '';
    mmId('mmMappingHint').textContent = 'Boş = eşleme yok. Geçersiz JSON kaydedilmez.';
    mmLock(true);
    mmCtxHint();
    mmSmartHint();
  }

  function wireModelDialog() {
    const box = mmBox();
    if (!box) return;
    const close = box.querySelector('[data-mm-close]');
    if (close) close.addEventListener('click', closeModelDialog);
    mmId('mmCancel').addEventListener('click', closeModelDialog);
    mmId('mmSave').addEventListener('click', mmSave);
    mmId('mmReset').addEventListener('click', mmResetForm);
    mmId('mmSmart').addEventListener('change', () => {
      mmLock(mmId('mmSmart').checked);
      mmCtxHint();
      mmSmartHint();
    });
    mmId('mmCtx').addEventListener('input', mmCtxHint);
    mmId('mmAdv').addEventListener('click', () => {
      const open = mmId('mmAdvBody').hidden;
      mmId('mmAdvBody').hidden = !open;
      mmId('mmAdv').setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    mmId('mmLevels').addEventListener('click', (e) => {
      const del = e.target.closest('[data-lvdel]');
      if (del) {
        mmLevels.splice(Number(del.dataset.lvdel), 1);
        mmLevelsRender();
        return;
      }
      if (e.target.closest('[data-lvadd]')) mmLevelAdd();
    });
    box.addEventListener('click', (e) => { if (e.target === box) closeModelDialog(); });
  }

  // ── model kuralları — KULLANICI katmanı (reMona kural dosyası) ───────────
  //
  // Dosya: `~/.remona/model-rules.json`. Arayüzdeki model ayarları (`mset`)
  // ana süreçte `manual-provider-model` kuralına çevrilip aynı katmana eklenir;
  // burada ELLE yazılan kural onları ezer (katman sırası: yerleşik → arayüz →
  // dosya). Diyalog DİNAMİK kurulur: `index.html`'e yeni bir modal eklemek
  // stil/kapı yüzeyini büyütürdü, oysa modal ve mm-* sınıfları hazır.
  const MR_EXAMPLE = [
    '{',
    '  "rules": [',
    '    {',
    '      "type": "model",',
    '      "modelMatch": ".*remona-pro.*",',
    '      "config": {',
    '        "properties": { "contextWindow": 200000 },',
    '        "optionSpecs": {',
    '          "reasoningLevel": { "values": ["disabled", "enabled"] }',
    '        }',
    '      }',
    '    }',
    '  ]',
    '}',
  ].join('\n');

  const mrEl = (id) => document.getElementById(id);

  // mrBox — diyalog kabuğu (bir kez kurulur). data-icon yer tutucuları ikon
  // kitaplığıyla elle doldurulur: dinamik düğümler açılıştaki toplu ikon
  // doldurmasından geçmez, boş daire kalırdı.
  function mrBox() {
    let box = mrEl('modalRules');
    if (box) return box;
    box = document.createElement('div');
    box.id = 'modalRules';
    box.className = 'modal-mask hidden';
    box.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true" aria-labelledby="mrTitle">'
      + '<div class="modal-head">'
      + '<h2 id="mrTitle">Model kuralları</h2>'
      + '<span id="mrPath" class="mm-sub"></span>'
      + '<button class="icon-btn modal-close" data-mr-close title="Kapat" aria-label="Kapat" data-icon="x" data-icon-size="15"></button>'
      + '</div>'
      + '<div class="modal-body">'
      + '<p class="mm-hint">Yerleşik kuralları ezen kullanıcı kuralları. Arayüzdeki model ayarları da bu katmana eklenir; buradaki kural onları ezer. Bozuk kural yok sayılır: dosya bozulsa da uygulama açılmaya devam eder.</p>'
      + '<textarea id="mrText" rows="16" spellcheck="false" aria-label="Model kuralları (JSON)"></textarea>'
      + '<p class="ms-msg" id="mrStatus"></p>'
      + '</div>'
      + '<div class="modal-foot mm-foot">'
      + '<button id="mrExample" class="mm-reset" type="button">Örnek ekle</button>'
      + '<span class="grow"></span>'
      + '<button id="mrReload" class="btn-ghost" type="button">Dosyayı yenile</button>'
      + '<button id="mrCancel" class="btn-ghost" type="button">Vazgeç</button>'
      + '<button id="mrSave" class="btn-primary" type="button">Kaydet</button>'
      + '</div>'
      + '</div>';
    document.body.appendChild(box);
    box.querySelectorAll('[data-icon]').forEach((el) => {
      const svg = ico(el.dataset.icon, Number(el.dataset.iconSize) || 15);
      if (svg) el.innerHTML = svg;
    });
    wireRulesDialog(box);
    return box;
  }

  function mrStatus(text, kind) {
    const el = mrEl('mrStatus');
    if (!el) return;
    el.className = 'ms-msg' + (kind === 'ok' ? ' ok' : kind === 'err' ? ' err' : '');
    el.textContent = text || '';
  }

  // mrSummary — katman sayaçları tek satır: kullanıcı ne kadar kuralın etkin
  // olduğunu ve kaçının yok sayıldığını görür (sessiz yutma yok).
  function mrSummary(st) {
    if (!st) return '';
    const parts = ['yerleşik ' + (st.builtin || 0)];
    parts.push('arayüz ' + (st.derived || 0));
    parts.push('dosya ' + (st.file || 0));
    if (st.errors && st.errors.length) parts.push('yok sayılan ' + st.errors.length);
    return parts.join(' · ');
  }

  async function openRulesDialog() {
    const box = mrBox();
    const pathEl = mrEl('mrPath');
    const text = mrEl('mrText');
    mrStatus('yükleniyor…');
    let r = null;
    try {
      r = api.modelRulesGet ? await api.modelRulesGet() : null;
    } catch (e) {
      mrStatus('okunamadı: ' + String((e && e.message) || e), 'err');
    }
    if (pathEl) pathEl.textContent = (r && r.path) || '';
    if (text) {
      const rules = (r && Array.isArray(r.rules)) ? r.rules : [];
      text.value = rules.length ? JSON.stringify({ rules }, null, 2) : '';
      text.placeholder = MR_EXAMPLE;
    }
    if (r && r.error) mrStatus('dosya okunamadı: ' + r.error, 'err');
    else if (r) mrStatus(mrSummary(r.state) || 'kural yok', r.state && r.state.errors && r.state.errors.length ? 'err' : '');
    box.classList.remove('hidden');
    if (window.RemonaModal) window.RemonaModal.enter(box);
    setTimeout(() => { if (text) text.focus(); }, 40);
  }

  function closeRulesDialog() {
    const box = mrEl('modalRules');
    if (!box || box.classList.contains('hidden')) return;
    box.classList.add('hidden');
    if (window.RemonaModal) window.RemonaModal.exit(box);
  }

  async function mrSave() {
    const text = mrEl('mrText');
    const raw = String((text && text.value) || '').trim();
    let rules = [];
    if (raw) {
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        mrStatus('geçersiz JSON: ' + String((e && e.message) || e).slice(0, 120), 'err');
        return;
      }
      if (Array.isArray(parsed)) rules = parsed;
      else if (parsed && Array.isArray(parsed.rules)) rules = parsed.rules;
      else { mrStatus('beklenen biçim: { "rules": [ … ] }', 'err'); return; }
    }
    if (!api.modelRulesSet) { mrStatus('köprü yok — uygulamayı yeniden başlatın', 'err'); return; }
    const r = await api.modelRulesSet(rules);
    if (!r || r.ok === false) {
      mrStatus('kaydedilemedi: ' + ((r && r.error) || 'bilinmeyen hata'), 'err');
      return;
    }
    const st = r.state || {};
    const bad = st.errors && st.errors.length;
    mrStatus('kaydedildi (' + (r.written || 0) + ' kural) · ' + mrSummary(st), bad ? 'err' : 'ok');
    if (window.RemonaToast) window.RemonaToast('Model kuralları kaydedildi');
    onChanged();
  }

  function wireRulesDialog(box) {
    const close = box.querySelector('[data-mr-close]');
    if (close) close.addEventListener('click', closeRulesDialog);
    const cancel = mrEl('mrCancel');
    if (cancel) cancel.addEventListener('click', closeRulesDialog);
    const save = mrEl('mrSave');
    if (save) save.addEventListener('click', mrSave);
    const reload = mrEl('mrReload');
    if (reload) reload.addEventListener('click', openRulesDialog);
    const example = mrEl('mrExample');
    if (example) {
      example.addEventListener('click', () => {
        const text = mrEl('mrText');
        if (!text) return;
        text.value = text.value.trim() ? text.value : MR_EXAMPLE;
        if (text.value === MR_EXAMPLE) mrStatus('örnek yüklendi — düzenleyip kaydedin', '');
        text.focus();
      });
    }
    box.addEventListener('click', (e) => { if (e.target === box) closeRulesDialog(); });
  }

  // wireRulesFoot — "Kurallar" düğmesini model ayarları yan sütununun altına
  // ekler (index.html'e dokunmadan: düğme import/export ile aynı şeritte durur).
  function wireRulesFoot() {
    const foot = document.querySelector('#settingsScreen .ms-side-foot');
    if (!foot || foot.querySelector('#btnProvRules')) return;
    const btn = document.createElement('button');
    btn.id = 'btnProvRules';
    btn.className = 'set-mini';
    btn.type = 'button';
    btn.textContent = 'Model kuralları…';
    btn.title = 'Kullanıcı model kuralları (JSON) — yerleşik kuralları ezer';
    btn.addEventListener('click', openRulesDialog);
    const first = foot.firstChild;
    foot.insertBefore(btn, first);
  }

  function wire() {
    wireModelDialog();
    wireRulesFoot();
    // OAuth akış olayları (tarayıcı açıldı / onay bekliyor / jeton alınıyor):
    // durum satırını canlı tutar, jeton hiçbir zaman renderer'a gelmez.
    if (api.onProvidersOAuthEvent) {
      api.onProvidersOAuthEvent((ev) => {
        if (!ev || !ev.id) return;
        if (ev.stage === 'done' || ev.stage === 'error') {
          delete state.oauthPending[ev.id];
          load().then(() => { renderSettings(); onChanged(); emitOauth(); });
          return;
        }
        const message = ev.stage === 'opening' ? 'tarayıcı açılıyor…'
          : ev.stage === 'waiting' ? 'tarayıcıda giriş bekleniyor…'
            : ev.stage === 'exchanging' ? 'jeton alınıyor…'
              : 'giriş sürüyor…';
        state.oauthPending[ev.id] = { stage: ev.stage, message };
        emitOauth();
        renderDetail();
      });
    }
    const side = document.getElementById('provSideList');
    if (side) {
      side.addEventListener('click', (ev) => {
        const nav = ev.target.closest('[data-nav]');
        if (nav) {
          applyPending().then(() => {
            mode = nav.dataset.nav === 'search' ? 'search' : 'detail';
            renderSettings();
          });
          return;
        }
        const btn = ev.target.closest('[data-pid]');
        if (btn) selectProvider(btn.dataset.pid);
      });
    }

    const detail = document.getElementById('provDetail');
    if (detail) {
      // katalog: ön ayar seçimi → sağlayıcı oluştur ve detayına geç
      detail.addEventListener('click', async (ev) => {
        const presetBtn = ev.target.closest('[data-preset]');
        if (presetBtn) {
          const pre = state.presets.find((x) => x.id === presetBtn.dataset.preset);
          if (!pre) return;
          // B09: yerel ve hesap yolları ilk açılışla AYNI çözümlemeden geçer.
          // Özel uç (kendi anahtarı) katalogdan eklenirken anahtar sonradan
          // girilebilir; bu yüzden orada eski akış korunur.
          if (pre.platform === true || pre.id === 'local') {
            const choice = pre.platform === true
              ? { path: 'account' }
              : { path: 'local', baseUrl: pre.baseUrl };
            const sr = await startPath(choice);
            if (sr && sr.ok) {
              selectedId = sr.provider.id;
              mode = 'detail';
              renderSettings();
              onChanged();
              return;
            }
            if (pre.platform === true) {
              const existing = sr && sr.resolution && sr.resolution.existingProviderId;
              if (existing) {
                selectedId = existing;
                mode = 'detail';
                renderSettings();
              }
              window.RemonaToast ? window.RemonaToast(startReasonText(sr), 'err') : null;
              return;
            }
          }
          const r = await create(pre.id);
          if (r && r.ok) {
            selectedId = r.provider.id;
            mode = 'detail';
            renderSettings();
            onChanged();
            const input = document.querySelector('#provDetail [data-prov="baseUrl"]');
            if (input && (pre.id === 'custom' || !pre.baseUrl)) input.focus();
          } else {
            window.RemonaToast ? window.RemonaToast('Sağlayıcı eklenemedi: ' + ((r && r.error) || '?'), 'err') : null;
          }
          return;
        }
        const act = ev.target.closest('[data-pact]');
        if (!act) return;
        const id = selectedId;
        const p = byId(id);
        const kind = act.dataset.pact;
        if (kind === 'medit') { openModelDialog(id, act.dataset.medit); return; }
        // Model sınaması: satırı ELDE tutarız — sonuç oraya yerinde yazılır
        // (tam yeniden çizim yazılmakta olan form alanlarını silerdi).
        if (kind === 'mtest') { await runModelTest(id, act.dataset.mtest, act.closest('.ms-model')); return; }
        // "+ Model ekle": satır içi girdi açar; uçta listelenmeyen modeller
        // buraya elle yazılır (store modelAdd, sanitizasyon setModels ile aynı).
        if (kind === 'madd') {
          const box = detail.querySelector('.ms-models');
          if (!box || box.querySelector('.ms-model.madd')) return;
          box.insertAdjacentHTML('beforeend', `<div class="ms-model madd">
            <input class="ms-add-input" data-add-model placeholder="model kimliği — örn. org/model-ad" spellcheck="false" autocomplete="off" maxlength="200" />
            <button class="icon-btn" data-pact="maddok" title="Modeli ekle" aria-label="Modeli ekle">${ico('check', 14)}</button>
            <button class="icon-btn" data-pact="maddno" title="Vazgeç" aria-label="Vazgeç">${ico('x', 14)}</button>
          </div>`);
          const inp = box.querySelector('[data-add-model]');
          if (inp) inp.focus();
          return;
        }
        if (kind === 'maddno') {
          const row = act.closest('.ms-model.madd');
          if (row) row.remove();
          return;
        }
        if (kind === 'maddok') {
          const row = act.closest('.ms-model.madd');
          const inp = row && row.querySelector('[data-add-model]');
          const mid = String((inp && inp.value) || '').trim();
          if (!mid) { if (row) row.remove(); return; }
          const w = await applyPending();
          if (!w || w.ok === false) { setMsg((w && w.error) || 'kaydedilemedi', false); return; }
          const r = await update(selectedId, { modelAdd: { id: mid } });
          if (r && r.ok !== false) {
            renderDetail();
            onChanged();
            if (window.RemonaToast) window.RemonaToast('Model eklendi: ' + mid);
          } else setMsg(((r && r.error) || 'eklenemedi'), false);
          return;
        }
        if (kind === 'mdel') {
          const mid = String(act.dataset.mdel || '');
          const w = await applyPending();
          if (!w || w.ok === false) { setMsg((w && w.error) || 'kaydedilemedi', false); return; }
          const r = await update(selectedId, { modelDelete: { id: mid } });
          if (r && r.ok !== false) {
            renderDetail();
            onChanged();
            if (window.RemonaToast) window.RemonaToast('Model listeden silindi: ' + mid);
          } else setMsg(((r && r.error) || 'silinemedi'), false);
          return;
        }
        if (kind === 'planConsole') {
          // Paket yönetimi mağaza konsolunda: bağlantı hesabın konsoluna gider.
          const url = consoleUrl();
          if (url && window.remona && window.remona.openExternal) window.remona.openExternal(url);
          return;
        }
        if (kind === 'menu') {
          const menu = detail.querySelector('[data-prov-menu]');
          if (menu) menu.hidden = !menu.hidden;
          return;
        }
        if (kind === 'catback') { closeCatalog(); return; }
        // ── uygulama web araması ──
        if (kind === 'searchback') { mode = 'detail'; renderSettings(); return; }
        if (kind === 'searchSave') { await saveSearchKeys(detail); return; }
        if (kind === 'searchClear') {
          // TÜM alanları boş gönderir: setSearch boş alanı SİLER, eksik alanı
          // korur — yalnız ikisini göndermek yeni uçların anahtarını bırakırdı.
          const clear = {};
          for (const f of SEARCH_FIELDS) clear[f.key] = '';
          const r = await api.searchSet(clear);
          if (r && r.ok) {
            searchInfo = mergeSearchInfo(r.info);
            renderSettings();
            if (window.RemonaToast) window.RemonaToast('Arama anahtarları silindi — arama anahtarsız devam eder');
          } else if (window.RemonaToast) {
            window.RemonaToast('Anahtarlar silinemedi: ' + ((r && r.error) || '?'), 'err');
          }
          return;
        }
        if (kind === 'keyeye') {
          const input = detail.querySelector('[data-prov="apiKey"]');
          if (!input) return;
          const show = input.type === 'password';
          input.type = show ? 'text' : 'password';
          act.title = show ? 'Anahtarı gizle' : 'Anahtarı göster';
          act.innerHTML = ico(show ? 'eye-off' : 'eye', 15);
          input.focus();
          return;
        }
        const menu = detail.querySelector('[data-prov-menu]');
        if (menu) menu.hidden = true;
        if (kind === 'oauth') {
          // Giriş akışı paneli yeniden çizer: yazılmış anahtar/ad/adres önce
          // yazılır (aksi hâlde akış başlarken formdaki metin siliniyordu).
          await applyPending();
          state.oauthPending[id] = { stage: 'opening', message: 'tarayıcı açılıyor…' };
          renderDetail();
          const r = await api.providersOAuthStart(id);
          delete state.oauthPending[id];
          if (r && r.ok) {
            await load();
            renderSettings();
            onChanged();
            if (window.RemonaToast) window.RemonaToast(r.already ? 'Zaten bağlı: ' + (r.account || '') : 'Giriş yapıldı' + (r.account ? ': ' + r.account : ''));
          } else {
            renderDetail();
            if (window.RemonaToast) window.RemonaToast('Giriş yapılamadı: ' + ((r && r.error) || '?'), 'err');
          }
        } else if (kind === 'oauthCancel') {
          delete state.oauthPending[id];
          api.providersOAuthCancel(id);
          renderDetail();
        } else if (kind === 'oauthLogout') {
          const r = await api.providersOAuthLogout(id);
          await load();
          renderSettings();
          onChanged();
          if (r && r.ok && window.RemonaToast) window.RemonaToast('reMona hesabı bağlantısı kesildi');
          else if (window.RemonaToast) window.RemonaToast('Çıkış yapılamadı: ' + ((r && r.error) || '?'), 'err');
        } else if (kind === 'test') {
          // Sınama FORMDAN yapılır: önce yazılmazsa yapıştırılan yeni anahtar
          // yok sayılıp kayıtlı (ya da boş) anahtarla sınanıyordu.
          const w = await applyPending();
          if (!w || w.ok === false) { setMsg((w && w.error) || 'kaydedilemedi', false); return; }
          setMsg('sınanıyor…', null);
          const r = await test(id);
          renderSettings();
          onChanged();
          setMsg(r && r.ok ? (r.detail || 'bağlı') : ((r && r.error) || 'bağlantı yok'), !!(r && r.ok));
        } else if (kind === 'models') {
          // Form ÖNCE yazılır: yeni yapıştırılan anahtar olmadan çekmek 401
          // verirdi, üstelik aşağıdaki çizim anahtarı DOM'dan siliyordu.
          const w = await applyPending();
          if (!w || w.ok === false) { setMsg((w && w.error) || 'kaydedilemedi', false); return; }
          // Anahtar/adres değiştiyse applyPending listeyi zaten çekti: aynı
          // istek ikinci kez yapılmaz.
          if (w.changed) return;
          setMsg('model listesi çekiliyor…', null);
          const r = await refreshModels(id);
          renderSettings();
          onChanged();
          if (r && r.ok === false) setMsg(r.error, false);
        } else if (kind === 'clearKey') {
          // Bekleyen düzenlemeler (yeni ad/adres) silmeyle birlikte kaybolmasın.
          await applyPending();
          const r = await update(id, { clearKey: true });
          if (r && r.ok) { renderSettings(); onChanged(); }
          else setMsg(((r && r.error) || 'silinemedi'), false);
        } else if (kind === 'del') {
          const r = await remove(id);
          if (r && r.ok) {
            selectedId = '';
            renderSettings();
            onChanged();
            if (window.RemonaToast) window.RemonaToast('Sağlayıcı silindi: ' + (p ? p.name : id));
          } else setMsg(((r && r.error) || 'silinemedi'), false);
        }
      });

      // Model ekleme satırındaki girdi: Enter ekler, Escape vazgeçer.
      detail.addEventListener('keydown', (ev) => {
        const inp = ev.target.closest('[data-add-model]');
        if (!inp) return;
        if (ev.key === 'Enter') {
          ev.preventDefault();
          const b = inp.closest('.ms-model').querySelector('[data-pact="maddok"]');
          if (b) b.click();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          const b = inp.closest('.ms-model').querySelector('[data-pact="maddno"]');
          if (b) b.click();
        }
      });

      // Yazılan anahtar anında state'e alınır: panel bir sonraki çizimde onu
      // alana geri yazar (bkz. pendingKey notu).
      detail.addEventListener('input', (ev) => {
        const el = ev.target.closest('[data-prov="apiKey"]');
        if (!el) return;
        pendingKey = el.value;
        pendingKeyPid = selectedId;
      });

      // anahtar (switch) ve model anahtarları: anında yazılır
      detail.addEventListener('change', async (ev) => {
        const modelSw = ev.target.closest('[data-model-toggle]');
        if (modelSw) {
          const checked = modelSw.checked;
          const r = await update(selectedId, { modelEnabled: { id: modelSw.dataset.modelToggle, enabled: checked } });
          if (!r || r.ok === false) {
            setMsg(((r && r.error) || 'model güncellenemedi'), false);
            // Başarısızsa durumu sunucudan yeniden çiz (revert).
            renderDetail();
            return;
          }
          // Başarılıysa TAM panel yeniden çizimi YAPMA: innerHTML sıfırdan
          // kurulduğunda switch yeniden doğuyor, odak kayboluyor ve satır
          // animasyonu tekrar oynuyordu ("açılıp kapanma" hissi) — bu da
          // switch'i kontrol edilemez kılıyordu. Yalnız etkilenen satırın
          // `.off` durumu yerinde güncellenir; switch'in kendi checked
          // durumu zaten kullanıcı niyetini yansıtıyor.
          const row = modelSw.closest('.ms-model');
          if (row) row.classList.toggle('off', !checked);
          onChanged();
          return;
        }
        const field = ev.target.closest('[data-prov]');
        if (!field) return;
        const key = field.dataset.prov;
        if (key !== 'enabled' && key !== 'vision' && key !== 'agent') return;
        const r = await update(selectedId, { [key]: field.type === 'checkbox' ? field.checked : field.value });
        if (!r || r.ok === false) setMsg(((r && r.error) || 'kaydedilemedi'), false);
        else onChanged();
      });

      // menü dışına tıklama menüyü kapatır
      document.addEventListener('click', (ev) => {
        if (ev.target.closest('#provDetail .menu, #provDetail [data-pact="menu"]')) return;
        const menu = detail.querySelector('[data-prov-menu]');
        if (menu && !menu.hidden) menu.hidden = true;
      });
    }

    // "Sağlayıcı ekle" → hazır ön ayar kataloğu. Bu olmadan catalogHTML()
    // hiç çizilmiyor ve kullanıcı listede elle ekleme yoluna düşüyor.
    const btnProvAdd = document.getElementById('btnProvAdd');
    if (btnProvAdd) btnProvAdd.addEventListener('click', () => openCatalog());

    // Yedek/taşınabilirlik: paket anahtar içerir; dosya seçimi ve yazım
    // ana süreçte (renderer'a anahtar yine gelmez).
    const btnExport = document.getElementById('btnProvExport');
    if (btnExport) {
      btnExport.addEventListener('click', async () => {
        const r = api.providersExport ? await api.providersExport('saglayicilar.json') : { ok: false, error: 'desteklenmiyor' };
        if (r.ok) window.RemonaToast ? window.RemonaToast('Sağlayıcılar dışa aktarıldı') : null;
        else if (!r.canceled && window.RemonaToast) window.RemonaToast('Dışa aktarılamadı: ' + (r.error || '?'), 'err');
      });
    }
    const btnImport = document.getElementById('btnProvImport');
    if (btnImport) {
      btnImport.addEventListener('click', async () => {
        const r = api.providersImport ? await api.providersImport() : { ok: false, error: 'desteklenmiyor' };
        if (r.ok) {
          await load();
          renderSettings();
          onChanged();
          window.RemonaToast ? window.RemonaToast('İçe aktarıldı: ' + r.added + ' eklendi, ' + r.skipped + ' atlandı') : null;
        } else if (!r.canceled && window.RemonaToast) {
          window.RemonaToast('İçe aktarılamadı: ' + (r.error || '?'), 'err');
        }
      });
    }
  }

  // modelSettingsOf — model kimliğinden etkin model ayarları (besteci isteği
  // ve efor menüsü buradan okur). Kimlik '<sağlayıcıId>::<modelId>' biçiminde.
  function modelSettingsOf(qualifiedId) {
    const s = split(qualifiedId);
    const p = s.providerId ? byId(s.providerId) : null;
    const m = p && (p.models || []).find((x) => x.id === s.model);
    return (m && m.mset) || null;
  }

  // applyModelCaps — modelin “En çok çıktı token'ı” ayarını istek gövdesine
  // yazar (chat.completions `max_tokens`). Diyaloğun sözü budur: yazılan değer
  // istekte UYGULANIR; yazılmadıysa alan hiç gitmez ve uç kendi varsayılanını
  // uygular (bkz. providers/model-caps.js — tavan tek karar noktası).
  function applyModelCaps(body, qualifiedId) {
    if (!body || typeof body !== 'object') return false;
    const ms = modelSettingsOf(qualifiedId);
    const max = ms ? Math.round(Number(ms.maxOut) || 0) : 0;
    if (!(max > 0)) return false;
    if (Number(body.max_tokens) > 0 || Number(body.max_completion_tokens) > 0) return false;
    body.max_tokens = max;
    return true;
  }

  // defaultLevelFor — modelin kendi varsayılan efor seviyesi (boş = yok).
  // “Otomatik” seçiliyken gönderilecek seviyedir (reMona `defaultLevel`).
  function defaultLevelFor(qualifiedId) {
    const ms = modelSettingsOf(qualifiedId);
    return ms ? String(ms.defaultLevel || '').trim().toLowerCase().slice(0, 24) : '';
  }

  // effortToTokens — efor seviyesini sayısal düşünme token bütçesine çevirir.
  function effortToTokens(level) {
    const lv = String(level || '').trim().toLowerCase();
    switch (lv) {
      case 'none': return 0;
      case 'minimal': return 1024;
      case 'low': return 2048;
      case 'medium': return 8192;
      case 'high': return 16384;
      case 'xhigh': return 32768;
      case 'max': return 64000;
      default: {
        const n = Math.round(Number(lv));
        return Number.isFinite(n) && n > 0 ? n : 4096;
      }
    }
  }

  // applyEffortMapping — efor alanını doğrudan kabul etmeyen uçlar için model
  // başına tanımlı JSON eşlemesini gövdeye ekler. Şablondaki `reasoningLevel`
  // (metin) ve `reasoningBudget` (sayısal token) yer tutucuları seçilen seviyeyle
  // değiştirilir. Dönüş: eklendi mi?
  function applyEffortMapping(body, qualifiedId, level) {
    const ms = modelSettingsOf(qualifiedId);
    if (!ms || !ms.mapping || !level) return false;
    const budget = effortToTokens(level);
    const text = String(ms.mapping)
      .replace(/"reasoningBudget"/g, String(budget))
      .replace(/reasoningBudget/g, String(budget))
      .replace(/reasoningLevel/g, JSON.stringify(String(level)));
    let obj;
    try { obj = JSON.parse(text); } catch { return false; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    for (const [k, v] of Object.entries(obj)) body[k] = v;
    return true;
  }

  return {
    state, load, all, enabled, byId, hasPlatform, presetOf,
    apiBase, headers, gatewayFetch, fmtCtx, fmtPrice, priceTip,
    models, split, qualify, providerOfModel, normalizeModelId, defaultModelId,
    platform, connected, accountEmail, pendingOf, consoleUrl,
    login, cancelLogin, logout, watchOauth,
    create, update, remove, test, refreshModels, refreshStale,
    resolveStart, startPath, startReasonText,
    renderSettings, applyCards, applyPending, selectProvider, openCatalog, closeCatalog, wire, setOnChanged,
    modelSettingsOf, applyEffortMapping, applyModelCaps, defaultLevelFor, openModelDialog, closeModelDialog,
    openRulesDialog,
  };
})();
