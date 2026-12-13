// reMona — plan kapısı (renderer): paket yokken/bitmişken animasyonlu uyarı.
//
// Coder görevi gönderilmeye ÇALIŞILDIĞINDA reMona Platform hesabı Free
// plandaysa ya da paketin pencereleri dolmuşsa koşu hiç başlamaz; bunun yerine
// #modalPlanGate (index.html) animasyonlu uyarı modalini açar ve kullanıcıyı
// paketi satın almaya yönlendirir. İki tetik yolu vardır:
//   1. `check(provider, model)` — gönderim ÖNCESİ (app.js → sendMessage):
//      mağazanın /v1/account (+ gerekirse /v1/models) yanıtı okunur, karar
//      providers/quota.js → `blockedRunInfo` ile verilir. Aynı modül ana
//      süreçte de yüklidir: karar sözlüğü TEK yerde durur, burada ikinci bir
//      yorum yoktur.
//   2. `noteWire(wire, message)` — koşu İÇİNDE düşen paket kapısı: ana süreç
//      SSE `error`/`done` karelerine `plan_gate` (yapısal kod + pencere) koyar
//      (providers/agent.js); metin karşılaştırması yapılmaz.
// Karar verilemezse (uç okunamadı, katalog gelmedi) kapı AÇILMAZ: yanlış
// pozitifle çalışan bir koşuyu engellemek, kaçırılan bir uyarıdan kötüdür —
// engeli zaten mağaza kapısı koşu içinde söyler.
'use strict';

(function (root) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => (Number(n) || 0).toLocaleString('tr-TR');
  const q = () => (root && root.RemonaQuota) || null;
  const icons = () => (root && root.RemonaIcons) || null;
  function icon(name, size) {
    const I = icons();
    return I && I.svg ? I.svg(name, size) : '';
  }

  // PLAN_NAMES — plan kimliğinin Türkçe adı (plan.js paneliyle aynı sözlük).
  const PLAN_NAMES = { coder: 'Coder paketi', free: 'Ücretsiz plan' };

  // WINDOW_REASONS — pencere dolma nedeninin kısa etiketi (çip metni).
  const WINDOW_REASONS = {
    token: 'token tavanı',
    budget: 'aylık cüzdan',
    premium_budget: 'serbest bütçe',
  };

  /**
   * tankView — "tükenmiş kredi" göstergesinin saf modeli.
   * Paket yokken tank BOŞ kalır (kırmızı nabız); pencere dolduysa hedef
   * yüzdeye dolar. Sayılar tabular hizalanır (görünüm katmanı biçimler).
   */
  function tankView(code, w, opts = {}) {
    if (code === 'no_plan' || !w) {
      return { empty: true, percent: 0, label: 'Paket etkin değil — kullanım açılmadı', hint: '' };
    }
    const pct = Math.max(0, Math.min(100, Math.round(Number(w.percent) || 0)));
    const credits = w.credits != null && Number(w.credits) > 0
      ? ' · ' + num(w.creditsUsed) + ' / ' + num(w.credits) + ' kredi'
      : '';
    const label = String(w.label || 'Pencere') + ' · %' + pct + ' kullanıldı' + credits;
    const hint = w.countdown ? w.countdown + ' içinde yenilenir' : '';
    return { empty: false, percent: pct, label, hint };
  }

  /**
   * chipList — modal çipleri (saf): plan · pencere/neden · geri sayım · model
   * sınıfı · fiyat. Her çip { icon, text, tone } taşır; tone: '' | 'ok' |
   * 'warn' | 'err'.
   */
  function chipList(code, w, opts = {}) {
    const out = [];
    const plan = opts.plan || null;
    const planId = plan && plan.id ? plan.id : (code === 'no_plan' ? 'free' : '');
    if (planId) {
      // Paket çipi: paket ETKİNSE yeşil yazar — kapı pencere/cüzdan kaynaklıdır;
      // paket yoksa (no_plan) kırmızı "Ücretsiz plan"/"Coder paketi" der.
      const name = PLAN_NAMES[planId] || plan.name || planId;
      const active = planId === 'coder' && code !== 'no_plan';
      out.push({ icon: 'bolt', text: active ? name + ' · etkin' : name, tone: active ? 'ok' : 'err' });
    }
    if (w) {
      const reason = WINDOW_REASONS[w.reason] || '';
      out.push({
        icon: 'chart',
        text: String(w.label || 'pencere') + (reason ? ' · ' + reason : ''),
        tone: code === 'premium_paused' ? 'warn' : 'err',
      });
      if (w.countdown) out.push({ icon: 'clock', text: 'yenilenme ' + w.countdown, tone: '' });
      // Eco yedeği: serbest bütçe bitti ama pencere tamamen kapanmadı —
      // ekonomik modeller çalışmaya devam eder (hem hız perdesinde hem
      // cüzdanın serbest diliminde aynı kural).
      const ecoOpen = !w.exhausted && (w.premiumBlocked === true || w.reason === 'premium_budget');
      if (ecoOpen) out.push({ icon: 'bolt', text: 'ekonomik modeller açık', tone: 'ok' });
    }
    if (opts.modelClass === 'eco' || opts.modelClass === 'zero') {
      out.push({ icon: 'check', text: opts.modelClass === 'zero' ? 'sıfır maliyetli model açık' : 'ekonomik model açık', tone: 'ok' });
    }
    if (opts.payment && opts.payment.priceText) {
      out.push({
        icon: 'clipboard',
        text: opts.payment.priceText + ' / ' + (opts.payment.periodDays || 30) + ' gün' + (opts.payment.testMode ? ' (test)' : ''),
        tone: '',
      });
    }
    return out;
  }

  /**
   * gateView — modalin saf görünüm modeli. `gate` ya blockedRunInfo çıktısı
   * (kod + mesaj + pencere + plan) ya da SSE `plan_gate` kablosudur (+message).
   */
  function gateView(gate, opts = {}) {
    const quota = opts.quota || q();
    const titles = (quota && quota.GATE_TITLES) || {};
    const code = String((gate && gate.code) || '');
    const w = (gate && gate.window) || null;
    const account = opts.account || null;
    const plan = (gate && gate.plan) || (account && account.plan) || null;
    const planId = plan && plan.id ? plan.id : (code === 'no_plan' ? 'free' : '');
    const planLabel = PLAN_NAMES[planId] || (plan && plan.name) || 'reMona hesabı';
    const tank = tankView(code, w, opts);
    // Panel metreleri YALNIZ paketli hesapta anlamlıdır (plan.js üreticisi).
    let metersHTML = '';
    const planMod = opts.planMod || (root && root.RemonaPlan) || null;
    if (account && planMod && planMod.planModel && code !== 'no_plan') {
      try {
        const model = planMod.planModel(account);
        if (model.coder) metersHTML = planMod.metersHTML ? planMod.metersHTML(model, opts.now || Date.now()) : '';
      } catch { /* metre çizilemedi: modal yine açılır */ }
    }
    return {
      code,
      title: titles[code] || 'Plan paketiniz yok',
      tag: 'reMona Platform · ' + planLabel,
      message: String((gate && gate.message) || ''),
      tank,
      chips: chipList(code, w, { plan, modelClass: (gate && gate.model_class) || (gate && gate.modelClass) || null, payment: gate && gate.payment }),
      metersHTML,
      planLabel,
      consoleUrl: opts.consoleUrl || '',
      buyLabel: opts.payment && opts.payment.priceText ? 'Paketi satın al · ' + opts.payment.priceText : 'Paketi satın al',
    };
  }

  /** isPlanGate — kod plan kapısı modalini açar mı (model seçimi hatası hariç). */
  function isPlanGate(code) {
    const quota = q();
    if (quota && quota.isPlanGate) return quota.isPlanGate(code);
    // Modül yüklenmediyse (denetim ortamı) sözlüğün yerel kopyası kullanılır.
    return ['no_plan', 'token_exhausted', 'wallet_exhausted', 'premium_paused'].includes(String(code || ''));
  }

  // ── veri okuma (ağ geçidi üzerinden; jeton renderer'a gelmez) ──────────

  // Kısa ömürlü önbellek: gönderim başına bir /v1/account çağrısı yeter —
  // art arda gönderimler ve panel tazelemesi aynı yanıtı paylaşır. Kapı
  // BULUNDUĞUNDA önbellek düşürülür: kullanıcı paketi alıp hemen yeniden
  // denerse eski (dolu) yanıtla yine engellenmemeli.
  const cache = { account: null, models: null, at: 0, modelsAt: 0, providerId: '' };

  async function fetchAccount(provider, { force = false } = {}) {
    const now = Date.now();
    if (!force && cache.account && cache.providerId === provider.id && now - cache.at < 5000) return cache.account;
    const res = await root.RemonaProviders.gatewayFetch(provider.id, '/v1/account', {}, 8000);
    if (!res.ok) return null;
    const account = await res.json();
    cache.account = account;
    cache.at = now;
    cache.providerId = provider.id;
    return account;
  }

  async function fetchModels(provider, { force = false } = {}) {
    const now = Date.now();
    if (!force && cache.models && cache.providerId === provider.id && now - cache.modelsAt < 60000) return cache.models;
    const res = await root.RemonaProviders.gatewayFetch(provider.id, '/v1/models', {}, 8000);
    if (!res.ok) return null;
    const json = await res.json();
    cache.models = json;
    cache.modelsAt = now;
    return json;
  }

  /**
   * check — gönderim öncesi kapı. Engellenmişse modal AÇILIR ve `true` döner
   * (çağıran gönderimi durdurur). Serbestse/karar verilemezse `false` döner.
   *
   * Model sınıfı yalnız SINIFA BAĞLI kararlar için okunur: paket yokluğu ve
   * token tavanı sınıftan bağımsızdır — sağlıklı hesapta katalog çağrısı hiç
   * yapılmaz. Sınıf bilinmeden çıkan cüzdan/perde kararı KESİNLEŞTİRİLMEZ
   * (fail open): katalog okunamadıysa koşu başlar, gerçek engeli mağaza
   * söyler — yanlış pozitifle çalışan bir koşuyu engellemek yanlış olurdu.
   */
  async function check(provider, modelId, opts = {}) {
    if (!root || !root.RemonaProviders || !provider || provider.platform !== true) return false;
    const quota = q();
    if (!quota) return false;
    const now = opts.now || Date.now();
    let account = null;
    try { account = await fetchAccount(provider, opts); } catch { return false; }
    if (!account) return false; // hesap okunamadı: kapı açılmaz (koşu zaten denetler)

    // Sınıfsız karar (cls bilinmez): no_plan ve token tavanı kesindir; cüzdan/
    // perde kararı sınıf bilgisi ister → aşağıda katalogla doğrulanır.
    const first = quota.blockedRunInfo(account, now, null, null);
    if (!first) return false; // engel yok: katalog çağrısı gerekmez
    if (first.code === 'no_plan' || first.code === 'token_exhausted') {
      return show(first, Object.assign({ account, provider }, opts)) === true;
    }
    let modelsJson = null;
    try { modelsJson = await fetchModels(provider, opts); } catch { modelsJson = null; }
    if (!modelsJson) return false; // sınıf bilinmiyor: koşu engellenmez
    const info = quota.blockedRunInfo(account, now, modelsJson, modelId);
    if (!info || info.code === 'model_excluded') return false; // plan kapısı değil: satır içi hata
    return show(info, Object.assign({ account, provider }, opts)) === true;
  }

  // ── DOM tarafı ─────────────────────────────────────────────────────────

  let lastShownAt = 0;
  let lastView = null;
  let prevFocus = null;

  function consoleUrlOf(provider) {
    const P = root.RemonaProviders;
    if (P && typeof P.consoleUrl === 'function') {
      const u = P.consoleUrl();
      if (u) return u;
    }
    try { return new URL(provider.baseUrl).origin.replace(/\/+$/, '') + '/console/dashboard'; }
    catch { return ''; }
  }

  function paint(view) {
    const doc = root.document;
    const $ = (id) => doc.getElementById(id);
    $('pgTitle').textContent = view.title;
    $('pgTag').textContent = view.tag;
    $('pgMsg').textContent = view.message;
    const tank = $('pgTank');
    // Sınıf adı `pg-` ön ekli olmak ZORUNDA: çıplak `empty` uygulamanın global
    // boş-sohbet kuralıyla (.empty { display: grid; place-items: center }) çakışır
    // ve tankı ortalanmış bir grid kutusuna çevirir.
    tank.classList.toggle('pg-empty', view.tank.empty === true);
    $('pgTankFill').style.width = (view.tank.empty ? 0 : view.tank.percent) + '%';
    $('pgTankLabel').innerHTML = esc(view.tank.label) +
      (view.tank.hint ? ' · <b>' + esc(view.tank.hint) + '</b>' : '');
    $('pgMeters').innerHTML = view.metersHTML || '';
    $('pgChips').innerHTML = view.chips.map((c) =>
      '<span class="pg-chip' + (c.tone ? ' ' + c.tone : '') + '">' + icon(c.icon, 12) + '<span>' + esc(c.text) + '</span></span>'
    ).join('');
    // Satın alma yolu: konsol adresi yoksa düğme gizlenir (ölü tık olmasın),
    // alt not kullanıcıyı Ayarlar → İstatistik panelini göstermeye yönlendirir.
    const buy = $('pgBuy');
    buy.textContent = view.buyLabel;
    buy.hidden = !view.consoleUrl;
    $('pgNote').textContent = view.consoleUrl
      ? 'Paket satın alımı mağaza konsolunda tamamlanır.'
      : 'Ayarlar → İstatistik → Coder paketi panelinden durumu izleyebilirsiniz.';
  }

  function close() {
    if (!root || !root.document) return;
    const mask = root.document.getElementById('modalPlanGate');
    if (!mask || mask.classList.contains('hidden')) return;
    mask.classList.add('hidden');
    // Odak, kapıyı açan öğeye (gönder düğmesi/besteci) geri verilir.
    if (prevFocus && root.document.contains(prevFocus)) prevFocus.focus();
    prevFocus = null;
  }

  function open(view, consoleUrl) {
    const doc = root.document;
    const mask = doc.getElementById('modalPlanGate');
    if (!mask) return false;
    paint(Object.assign({}, view, { consoleUrl }));
    prevFocus = doc.activeElement;
    mask.classList.remove('hidden');
    // Giriş animasyonları `#modalPlanGate.pg-in` altında durur (styles.css):
    // sınıfı düşür-yükselt reflow'la birlikte animasyonu BAŞTAN oynatır —
    // ikinci açılış da ilk açılış gibi hissettirir.
    mask.classList.remove('pg-in');
    void mask.offsetWidth;
    mask.classList.add('pg-in');
    const first = doc.getElementById('pgClose');
    if (first) setTimeout(() => { if (!mask.classList.contains('hidden')) first.focus(); }, 30);
    return true;
  }

  /**
   * show — kapı bilgisinden modal açar; plan kapısı kodları dışında AÇMAZ
   * (model kapsamı hatası satır içi kalır). 1.2 sn içinde gelen ikinci çağrı
   * yok sayılır: ana süreç `error` + `done` karelerinin ikisi de aynı kodu
   * taşır, animasyon iki kez oynamasın.
   */
  function show(gate, opts = {}) {
    if (!root || !root.document || !gate) return false;
    if (!isPlanGate(gate.code)) return false;
    const now = opts.now || Date.now();
    if (now - lastShownAt < 1200) return false;
    lastShownAt = now;
    lastView = gateView(gate, opts);
    lastView.consoleUrl = opts.consoleUrl || (opts.provider ? consoleUrlOf(opts.provider) : '');
    // Kapı bulundu: önbellek düşer — kullanıcı paketi alıp hemen denerse
    // eski (dolu) yanıtla yeniden engellenmesin.
    cache.account = null;
    cache.models = null;
    cache.at = 0;
    return open(lastView, lastView.consoleUrl);
  }

  /** noteWire — SSE `plan_gate` kablosu + hata metninden modali açar. */
  function noteWire(wire, message, opts = {}) {
    if (!wire || !wire.code) return false;
    return show({ code: wire.code, message: message || '', window: wire.window || null, plan: wire.plan || null, model: wire.model || '', model_class: wire.model_class || null }, opts);
  }

  const api = {
    // saf (denetim araçları require eder)
    tankView,
    chipList,
    gateView,
    isPlanGate,
    PLAN_NAMES,
    WINDOW_REASONS,
    // DOM
    check,
    show,
    noteWire,
    close,
    isOpen: () => !!root && !!root.document &&
      !!root.document.getElementById('modalPlanGate') &&
      !root.document.getElementById('modalPlanGate').classList.contains('hidden'),
    // önbelleği elle düşür (sağlayıcı silindi/eklendi, OAuth girişi)
    invalidate: () => { cache.account = null; cache.models = null; cache.at = 0; cache.modelsAt = 0; cache.providerId = null; },
  };

  if (root) {
    root.RemonaPlanGate = api;
    // DOM olayları: kapatma düğmeleri + maskeye tıklama + satın al.
    const bind = () => {
      const doc = root.document;
      const mask = doc.getElementById('modalPlanGate');
      if (!mask) return;
      mask.addEventListener('click', (e) => {
        if (e.target === mask) close();
        if (e.target.closest('[data-pg-close]') || e.target.closest('#pgClose')) close();
        const buy = e.target.closest('#pgBuy');
        if (buy) {
          const url = lastView && lastView.consoleUrl;
          if (url && root.remona && root.remona.openExternal) root.remona.openExternal(url);
          close();
        }
      });
    };
    if (root.document && root.document.readyState === 'loading') {
      root.document.addEventListener('DOMContentLoaded', bind, { once: true });
    } else if (root.document) {
      bind();
    }
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
