// reMona — Coder paketi paneli (Ayarlar → İstatistik).
//
// reMona Platform (mağaza) sağlayıcısının kullanım pencerelerini gösterir:
// rolling (5 saat) / haftalık / aylık — yüzde ve yenilenme geri sayımıyla.
// Veri mağazanın /v1/account ucundan gelir; pencere matematiği ve sınırlar
// mağaza tarafındadır (tek kaynak: platform/plans.mjs), burada yalnız gösterim
// yapılır. Aylık pencere CÜZDANDIR (scope 'all'): coder turları VE sohbet
// istekleri aynı bütçeden düşer; rolling/haftalık perde yalnız coder turlarını
// (x-remona-mode: coder) ölçer.
'use strict';

(function (root) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n) => (Number(n) || 0).toLocaleString('tr-TR');

  // Pencere etiketleri arayüzde Türkçe gösterilir (API İngilizce etiket taşır).
  const LABELS = { rolling: 'Rolling (5 saat)', weekly: 'Haftalık', monthly: 'Aylık' };
  const PLAN_NAMES = { coder: 'Coder paketi', free: 'Ücretsiz plan' };

  /** "4 sa 3 dk" / "2 gün 23 sa" — konsolun İngilizce biçiminin Türkçe karşılığı. */
  function fmtCountdown(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const d = Math.floor(total / 86400);
    const h = Math.floor((total % 86400) / 3600);
    const m = Math.floor((total % 3600) / 60);
    if (d) return d + ' gün ' + h + ' sa';
    if (h) return h + ' sa ' + m + ' dk';
    return m + ' dk';
  }

  /** /v1/account yanıtından panel modeli (saf; test edilebilir). */
  function planModel(account) {
    const src = account || {};
    const plan = src.plan && typeof src.plan === 'object' ? src.plan : { id: 'free', name: 'Free', coder: false };
    const windows = Array.isArray(src.windows) ? src.windows : (Array.isArray(src.limits && src.limits.windows) ? src.limits.windows : []);
    const totals = (src.usage && src.usage.totals && typeof src.usage.totals === 'object') ? src.usage.totals : null;
    return {
      id: plan.id || 'free',
      coder: plan.coder === true || plan.id === 'coder',
      name: PLAN_NAMES[plan.id] || plan.name || plan.id || '—',
      email: src.email || '',
      keyPrefix: src.key && src.key.prefix ? src.key.prefix : '',
      since: plan.since || '',
      note: (src.limits && typeof src.limits.note === 'string') ? src.limits.note : '',
      windowDays: Number(src.usage && src.usage.windowDays) || 30,
      // Paket tanımı (mağazadan): kapsam + model sayısı. Eski sunucuda yoktur
      // (null) — panel yine de çizilir.
      models: (src.plan && src.plan.models && typeof src.plan.models === 'object')
        ? { all: src.plan.models.all !== false, published: Number(src.plan.models.published) || 0 }
        : null,
      // Süreli paket bitişi (ödemeyle alındıysa); boş = süresiz (elle geçiş).
      expiresAt: (src.plan && src.plan.expiresAt) || src.expiresAt || '',
      // Ödeme yüzeyi (PayTR): fiyat/süre + "aktif mi". Sistem hazır ama kapalıyken
      // enabled=false — panel "yakında" der, fiyat yine görünür.
      payment: src.payment || (src.plan && src.plan.payment) || null,
      // 30 günlük özet (mağazanın usage.totals'i): istek + token + ÜCRET.
      totals: totals ? {
        requests: Number(totals.requests) || 0,
        totalTokens: Number(totals.totalTokens) || 0,
        costUsd: Number(totals.costUsd) || 0,
      } : null,
      windows,
    };
  }

  // USD biçimi TEK kaynaktır (usd.js — mağaza biçimi, noktalı). Tarayıcıda
  // window.RemonaUsd; Node'da (check araçları bu dosyayı require eder) aynı
  // modül require edilir — iki ortamda da aynı biçim.
  const REMONA_USD = (typeof window !== 'undefined' && window.RemonaUsd) ||
    (typeof module !== 'undefined' && module.exports ? require('./usd.js').RemonaUsd : null);
  function fmtUsd(v) {
    if (REMONA_USD) return REMONA_USD.usdFixed(v);
    const x = Number(v) || 0;
    return '$' + x.toFixed(x > 0 && x < 0.01 ? 4 : 2);
  }

  /** "Son 30 gün: 2 istek · 53 token · $0,0004" (saf). */
  function usageHTML(model) {
    if (!model || !model.totals) return '';
    const t = model.totals;
    return '<div class="pl-usage">Son ' + (model.windowDays || 30) + ' gün: <b>' + num(t.requests) +
      '</b> istek · <b>' + num(t.totalTokens) + '</b> token · <b>' + fmtUsd(t.costUsd) + '</b></div>';
  }

  /**
   * windowRule — pencerenin yenilenme kuralı (mağazanın periodMs/anchor'u).
   * "nasıl yenilenir" bilgisi geri sayımdan bağımsızdır; pencere kapalıyken de
   * görünür (kullanıcı paketin SÜRESİNİ bilmek ister).
   */
  function windowRule(w) {
    if (!w || typeof w !== 'object') return '';
    if (w.periodMs) {
      const h = Number(w.periodMs) / 3600000;
      const hTxt = (Math.round(h * 10) / 10).toLocaleString('tr-TR');
      return 'ilk coder isteğiyle başlar · ' + hTxt + ' saatte yenilenir';
    }
    if (w.anchor === 'week') return 'her Pazartesi 00:00 UTC\'de yenilenir';
    if (w.anchor === 'signup') return 'kayıt gününüzde ayda bir yenilenir';
    if (w.anchor === 'month') return 'her ayın 1\'i 00:00 UTC\'de yenilenir';
    return '';
  }

  /** Üç metre: yüzde + yenilenme satırı + kural (saf). */
  function metersHTML(model, now = Date.now()) {
    if (!model.windows.length) return '';
    return model.windows.map((w) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(w.percent) || 0)));
      // Renk kademeleri sunucudan gelir: exhausted → tam kapalı; premiumBlocked
      // → premium durdu, eco açık; soft → %80 uyarısı (plans.mjs CODER_BUDGET).
      const cls = w.exhausted ? 'err' : (w.premiumBlocked || w.soft ? 'warn' : '');
      let reset;
      if (!w.active) reset = 'pencere ilk coder isteğiyle başlar';
      else if (w.resetsAt) {
        const ms = Date.parse(w.resetsAt) - now;
        reset = 'yenilenme <span class="pl-reset">' + fmtCountdown(ms) + '</span>';
      } else reset = 'yenilenme —';
      const rule = windowRule(w);
      // Bütçeli pencere: kredi metresi ana gösterimdir (1 kredi = $0,01 gerçek
      // model maliyeti); dolar karşılığı yanına yazılır — percent, token tavanı
      // ile bütçeden hangisi önce doluyorsa onun yüzdesini taşır.
      const budget = Number(w.budgetUsd) > 0
        ? ' · <b>' + num(w.creditsUsed) + ' / ' + num(w.credits) + ' kredi</b> (' +
          fmtUsd(w.usedUsd) + ' / ' + fmtUsd(w.budgetUsd) + ')'
        : '';
      // Eco yedeği: serbest bütçe biten hesap kilitlenmez — eco sınıfı modeller
      // ayrılmış kredilerle çalışmaya devam eder (yalnız aylık pencerede).
      const eco = w.premiumBlocked && !w.exhausted
        ? ' · <b>Premium duraklatıldı</b> — ekonomik modeller açık' +
          (w.ecoCredits ? ' (' + num(w.ecoCredits) + ' yedek kredi)' : '')
        : '';
      return '<div class="plan-meter ' + cls + '" data-window="' + esc(w.id) + '">' +
        '<div class="pl-top"><span class="pl-label">' + esc(LABELS[w.id] || w.label || w.id) + '</span>' +
        '<span class="pl-pct">%' + pct + ' kullanıldı</span></div>' +
        '<div class="pl-bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="pl-sub">' + reset + ' · ' + num(w.used) + ' / ' + num(w.limit) + ' token' + budget + eco + '</div>' +
        (rule ? '<div class="pl-rule">' + esc(rule) + '</div>' : '') +
      '</div>';
    }).join('');
  }

  /**
   * scopeHTML — paket kapsamı: hangi modeller kullanılabiliyor, ne ölçülür.
   * Sayılar/faktlar mağazadan (models.all/published, coder); metin Türkçedir.
   */
  function scopeHTML(model) {
    const items = [];
    if (model.models && model.models.published) {
      items.push('Yayınlanan ' + num(model.models.published) + ' modelin tamamı kullanılabilir; yalnız birkaç çok ' +
        'pahalı model Coder kapsamı dışıdır (model listesinde işaretlidir).');
    } else {
      items.push('Tüm yayınlanan modeller kullanılabilir; yalnız birkaç çok pahalı model Coder kapsamı dışıdır.');
    }
    if (!model.coder) {
      items.push('API kullanımı Coder paketiyle açılır: paket etkin olana kadar tüm çıkarım istekleri ' +
        '<code>402 payment_required</code> alır.');
    }
    items.push('Sohbet: etkin pakette aylık cüzdana tabidir — coder turlarıyla aynı bütçeden düşer; token tavanı sohbeti ölçmez.');
    items.push(model.coder
      ? 'Coder: üç pencerede ölçülür (rolling 5 saat / haftalık / aylık — aylık pencere kayıt gününüzde döner). ' +
        'Aylık model bütçesi kredi cinsindendir (1 kredi = $0,01 gerçek model maliyeti; önbellek isabeti daha az ' +
        'kredi yakar) ve sohbet dahil tüm isteklere uygulanır. Bütçenin son dilimi yalnız ekonomik (düşük maliyetli) ' +
        'modellerde harcanır — serbest bütçe bitse bile eco modellerle çalışmaya devam edersin; birkaç çok pahalı ' +
        'model paket kapsamı dışındadır (model listesinde işaretlidir). Token tavanı ya da harcama sınırı dolunca ' +
        'maliyetli modeller yenilenmeyi bekler, sıfır maliyetli modeller her zaman açıktır.'
      : (model.payment && model.payment.enabled
        ? 'Coder modu kapalı — paket konsoldan satın alınır (' + esc(model.payment.priceText) + ' / ' +
          (model.payment.periodDays || 30) + ' gün); API istekleri 402 alır.'
        : 'Coder modu kapalı — API istekleri 402 alır; paket konsoldan satın alınır.'));
    items.push('Coder modu araç destekleyen sohbet modelleriyle çalışır; araçsız modeller (görsel/video/ses) model listesinde işaretlidir.');
    return '<div class="pl-scope"><div class="pl-scope-title">Paket kapsamı</div><ul>' +
      items.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul></div>';
  }

  /** Panel gövdesi (saf): durum → HTML. */
  function panelHTML(view) {
    const state = (view && view.state) || 'loading';
    if (state === 'loading') return '<p class="note">Coder paketi durumu okunuyor…</p>';
    if (state === 'no-provider') {
      return '<p class="note">Coder paketi paneli için önce reMona hesabınızla giriş yapın ya da konsoldan aldığınız <code>sk-rmn-…</code> anahtarını Ayarlar → Model ayarları\'na yapıştırın.</p>';
    }
    if (state === 'disabled') {
      return '<p class="note">reMona bağlantısı kapalı — Ayarlar → Model ayarları\'ndan açın; paket ve pencere verisi oradan okunur.</p>';
    }
    if (state === 'error') {
      return '<p class="note">Coder paketi okunamadı: ' + esc(view.message || 'bilinmeyen hata') +
        ' — bağlantı adresi doğru mu? (Ayarlar → Model ayarları)</p>';
    }
    const model = view.model;
    const since = model.since ? new Date(model.since).toLocaleDateString('tr-TR') : '';
    const head = '<div class="plan-head">' +
      '<span class="plan-pill' + (model.coder ? ' ok' : '') + '"' +
        (since ? ' title="paket başlangıcı: ' + esc(since) + '"' : '') + '>' + esc(model.name) + '</span>' +
      (model.keyPrefix ? '<span class="dim mono">' + esc(model.keyPrefix) + '•••</span>' : '') +
      '<span class="spacer"></span>' +
      '<span class="dim" style="font-size:11.5px">' + (model.coder
        ? 'coder turları üç pencerede ölçülür; sohbet sayılmaz'
        : 'Coder paketi kapalı — API istekleri 402 alır') + '</span>' +
    '</div>';
    const note = model.note ? '<p class="pl-note">' + esc(model.note) + '</p>' : '';
    const scope = scopeHTML(model);
    // Ödeme (PayTR): fiyat + satın alım yolu. Sistem kapalıyken ("yakında")
    // paket yine konsoldan ücretsiz açılabilir; fiyat satırı yine görünür.
    const pay = model.payment;
    const expiry = model.expiresAt
      ? '<p class="pl-note">Paket bitişi: ' + esc(new Date(model.expiresAt).toLocaleString('tr-TR')) +
        (pay && pay.enabled ? ' — konsoldan uzatılabilir' : '') + '</p>'
      : '';
    if (!model.coder) {
      const cta = pay && pay.enabled
        ? 'Coder paketi <b>' + esc(pay.priceText) + ' / ' + (pay.periodDays || 30) + ' gün</b> — konsoldan satın alın ' +
          (pay.testMode ? '(test modu: gerçek tahsilat yok) ' : '')
        : 'Satın alma henüz açılmadı — operatör PayTR mağaza bilgilerini girene kadar paketi operatör ataması açar ';
      return head + '<p class="note">' + cta +
        '(<a href="#" class="pl-console">Konsolu aç</a>) — paket etkin olana kadar API istekleri 402 alır; ' +
        'coder turları rolling 5 saat / haftalık / aylık pencerelerde ölçülür.</p>' +
        usageHTML(model) + note + scope;
    }
    return head + '<div class="plan-meters">' + metersHTML(model) + '</div>' + usageHTML(model) + expiry + note + scope;
  }

  // ── DOM tarafı ──────────────────────────────────────────────────────────

  const api = { fmtCountdown, fmtUsd, planModel, metersHTML, windowRule, scopeHTML, usageHTML, panelHTML };

  if (root) {
    let lastView = { state: 'loading' };
    let timer = null;
    let ticks = 0;

    function providerOf() {
      const prov = root.RemonaProviders;
      if (!prov) return null;
      // KAPALI sağlayıcı da bulunur: panel "kurulum ipucu" yerine "sağlayıcı
      // kapalı" der — kullanıcı nereden açacağını bilir.
      const list = typeof prov.all === 'function' ? prov.all()
        : (typeof prov.enabled === 'function' ? prov.enabled() : []);
      return list.find((p) => p.platform === true) || null;
    }

    function consoleUrl(provider) {
      try { return new URL(provider.baseUrl).origin.replace(/\/+$/, '') + '/console/dashboard'; }
      catch { return 'https://remona.net/console/dashboard'; }
    }

    async function fetchView() {
      const prov = providerOf();
      if (!prov) return { state: 'no-provider' };
      if (prov.enabled === false) return { state: 'disabled', consoleUrl: consoleUrl(prov) };
      try {
        const res = await root.RemonaProviders.gatewayFetch(prov.id, '/v1/account', {}, 8000);
        if (!res.ok) {
          let message = 'HTTP ' + res.status;
          try {
            const j = await res.json();
            if (j && j.error && j.error.message) message = j.error.message;
          } catch { /* gövde JSON değil */ }
          return { state: 'error', message };
        }
        const account = await res.json();
        return { state: 'ok', model: planModel(account), consoleUrl: consoleUrl(prov) };
      } catch (err) {
        return { state: 'error', message: (err && err.message) || 'ağ geçidi hatası' };
      }
    }

    function paint(boxId = 'planBox') {
      const box = document.getElementById(boxId);
      if (!box) return;
      box.innerHTML = panelHTML(lastView);
      const link = box.querySelector('.pl-console');
      if (link && lastView.consoleUrl) {
        link.addEventListener('click', (e) => {
          e.preventDefault();
          if (root.remona && root.remona.openExternal) root.remona.openExternal(lastView.consoleUrl);
        });
      }
    }

    async function refresh(boxId = 'planBox') {
      lastView = await fetchView();
      // Veri geldiğinde HEDEF kutu tazelenir: parametresiz paint() çağrısı
      // yalnız İstatistik kutusunu boyar ve sağlayıcı detayındaki kart sonsuza
      // dek "okunuyor…" kalırdı.
      paint(boxId);
    }

    /** İstatistik sekmesi ve sağlayıcı detayı (platform) için çağrılır:
     *  tazeler + geri sayımı kurar. boxId ile hedef kutu seçilir — plan
     *  kartı hem Ayarlar → İstatistik'te hem reMona Platform detayında yaşar. */
    async function render(boxId = 'planBox') {
      const box = document.getElementById(boxId);
      if (!box) return;
      paint(boxId);
      await refresh(boxId);
      if (timer) return;
      // 30 sn'de bir yeniden çiz (geri sayım işler), 2 dakikada bir veriyi tazele.
      // Sekme kapalıyken hiçbir şey yapılmaz.
      timer = setInterval(() => {
        const live = document.getElementById(boxId);
        if (!live || live.offsetParent === null) return;
        ticks++;
        if (ticks % 4 === 0) refresh(boxId);
        else paint(boxId);
      }, 30000);
    }

    api.render = render;
    api.fetchView = fetchView;
    root.RemonaPlan = api;
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
