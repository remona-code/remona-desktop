// reMona — reMona Platform (mağaza) kota/pencere yardımcıları (ANA SÜREÇ + RENDERER).
//
// Mağaza bütçeyi KREDİ cinsinden anlatır (1 kredi = $0,01 gerçek model
// maliyeti). Aylık bütçe hesabın CÜZDANIDIR: coder turu ve sohbet isteği
// ayrımı yapılmadan TÜM /v1 trafiğinden düşer; bütçenin son dilimi yalnız
// ekonomik (eco) modellerde harcanabilir; sıfır maliyetli modeller her zaman
// geçer. Rolling/haftalık pencereler yalnız coder turunu ölçer (hız perdesi).
// Mağaza üç katmanlı kapı üretir (remona.net sunucusu — paywallGate +
// coderGate + modelGate):
//   402 payment_required        → anahtar ETKİN Coder paketinde değil (ödeme
//                                 kapısı): ödeme onaylanmadan token çalışmaz
//   403 model_not_in_plan       → model coder kapsamı dışı (yüksek maliyet)
//   429 usage_window_exhausted  → pencere doldu; gövdede `window` (+ `reason`),
//                                 başlıkta `Retry-After` taşır
// Bu modül bu gövdeleri Türkçeye çevirir ve /v1/account yanıtından "coder
// koşusu başlatılabilir mi?" kararını üretir (providers/agent.js ön kontrolü).
// Pencere matematiği mağazadadır; burada yalnız gösterim/dil vardır.
//
// KAPI KODU (tek sözlük): karar `blockedRunInfo`/`quotaErrorInfo` ile YAPISAL
// döner — { code, message, window, plan, modelClass }. Kodlar:
//   no_plan          paket yok/kapalı (free plan, ödeme kapısı 402)
//   token_exhausted  pencere token tavanı doldu (yenilenmeyi bekler)
//   wallet_exhausted aylık cüzdan (coder + sohbet) doldu
//   premium_paused   serbest bütçe bitti; ekonomik modeller açık
//   model_excluded   seçili model paket kapsamı dışında (plan kapısı DEĞİL)
// Renderer bu sözlüğü animasyonlu plan kapısı modalini çizmek için kullanır
// (renderer/plangate.js); `blockedRunMessage` eski metin sözleşmesini korur.
// Modül iki ortamda yüklenir: ana süreçte require, renderer'da <script>
// (UMD — root.RemonaQuota). Böylece kapı yorumu TEK yerde durur.
'use strict';

(function (root) {
  // Pencere etiketleri arayüzde Türkçe gösterilir (API İngilizce etiket taşır).
  const WINDOW_LABELS = { rolling: 'Rolling (5 saat)', weekly: 'Haftalık', monthly: 'Aylık' };

  // PLAN_CTA — paket kapalıyken kullanıcıyı satın almaya götüren yol.
  const PLAN_CTA = 'Mağaza konsolundan satın alın (Ayarlar → İstatistik → Coder paketi paneli fiyatı gösterir)';

  // GATE_TITLES — kapı kodunun modal başlığı (tek sözlük: kod ↔ başlık).
  const GATE_TITLES = {
    no_plan: 'Plan paketiniz yok',
    token_exhausted: 'Plan paketiniz bitti',
    wallet_exhausted: 'Plan paketiniz bitti',
    premium_paused: 'Plan paketiniz bitti',
    model_excluded: 'Model, Coder paketi kapsamında değil',
  };

  // PLAN_GATE_CODES — modal açan kodlar. model_excluded bir PLAN kapısı
  // değildir (kullanıcı yalnız yanlış modeli seçmiştir) — satır içi hata kalır.
  const PLAN_GATE_CODES = ['no_plan', 'token_exhausted', 'wallet_exhausted', 'premium_paused'];

  /** "4 sa 3 dk" / "2 gün 23 sa" / "24 gün 19 sa" — geri sayım metni. */
  function fmtCountdown(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const d = Math.floor(total / 86400);
    const h = Math.floor((total % 86400) / 3600);
    const m = Math.floor((total % 3600) / 60);
    if (d) return d + ' gün ' + h + ' sa';
    if (h) return h + ' sa ' + m + ' dk';
    return m + ' dk';
  }

  function windowLabel(w) {
    if (!w || typeof w !== 'object') return 'pencere';
    return WINDOW_LABELS[w.id] || String(w.label || w.id || 'pencere');
  }

  /** 3.7 → "$3.70", 0.0004 → "$0.0004" — mağaza biçimi (renderer/usd.js
   *  ile aynı algoritma; ana süreç modülüdür, window nesnesi taşımaz). */
  function usdRate(n) {
    const v = Number(n) || 0;
    if (v === 0) return '$0';
    const a = Math.abs(v);
    const decimals = Math.min(7, Math.max(2, 2 - Math.floor(Math.log10(a))));
    let s = a.toFixed(decimals);
    while (s.endsWith('0') && s.split('.')[1].length > 2) s = s.slice(0, -1);
    return (v < 0 ? '-$' : '$') + s;
  }

  function usdPair(used, budget) {
    return usdRate(used) + ' / ' + usdRate(budget);
  }

  /**
   * Pencerenin dolma nedeni: sunucu 429 gövdesinde `window.reason` taşır
   * ('token' | 'budget' | 'premium_budget'); /v1/account pencerelerinde reason
   * yoktur — alanlardan aynı kuralla türetilir (tek kaynak: sunucu).
   */
  function windowReason(w) {
    if (!w || typeof w !== 'object') return 'token';
    if (w.reason === 'token' || w.reason === 'budget' || w.reason === 'premium_budget') return w.reason;
    if (w.budgetUsd != null && Number(w.usedUsd) >= w.budgetUsd) return 'budget';
    if (w.mainBudgetUsd != null && Number(w.usedUsd) >= w.mainBudgetUsd) return 'premium_budget';
    if (Number(w.used) >= Number(w.limit || 0) && Number(w.limit || 0) > 0) return 'token';
    return 'budget';
  }

  /**
   * windowNote — pencere nesnesinden tek satır Türkçe not.
   * "Rolling (5 saat) penceresi doldu — 4 sa 3 dk içinde yenilenir"
   * Nedenler ayrı söylenir:
   *   budget         → "Aylık penceresinin upstream bütçesi doldu ($4.13 / $4.00)"
   *   premium_budget → serbest bütçe bitti ama ECO YEDEK AÇIK: kilitlenme yok,
   *                    kullanıcıya ekonomik model yolu gösterilir.
   */
  function windowNote(w, now = Date.now()) {
    if (!w || typeof w !== 'object') return '';
    let when = '';
    const at = Date.parse(String(w.resetsAt || ''));
    const ms = Number.isFinite(at) ? at - now : Number(w.resetsInMs);
    if (Number.isFinite(ms)) when = fmtCountdown(ms);
    const suffix = when ? ' — ' + when + ' içinde yenilenir' : '';
    const label = windowLabel(w);
    const reason = windowReason(w);
    if (reason === 'premium_budget') {
      return label + ' penceresinin serbest (premium) bütçesi doldu (' +
        usdPair(w.usedUsd, w.mainBudgetUsd) + ') — ekonomik (düşük maliyetli) modeller çalışmaya devam eder' + suffix;
    }
    if (reason === 'budget') {
      return label + ' penceresinin upstream bütçesi doldu (' + usdPair(w.usedUsd, w.budgetUsd) + ')' +
        ' — sıfır maliyetli (ücretsiz hat) modeller çalışmaya devam eder' + suffix;
    }
    return label + ' penceresi doldu' + suffix;
  }

  /**
   * windowWire — pencerenin taşınabilir özeti (SSE `plan_gate` gövdesi + modal).
   * Geri sayım ADIMA göre değil, `now`a göre hesaplanır: taşınan `countdown`
   * gönderim anının metnidir, alıcı isterse resetsAt'ten kendisi sayar.
   */
  function windowWire(w, now = Date.now()) {
    if (!w || typeof w !== 'object') return null;
    const at = Date.parse(String(w.resetsAt || ''));
    const ms = Number.isFinite(at) ? at - now : Number(w.resetsInMs);
    return {
      id: w.id || '',
      label: windowLabel(w),
      reason: windowReason(w),
      scope: w.scope || '',
      used: Number(w.used) || 0,
      limit: Number(w.limit) || 0,
      percent: Number(w.percent) || 0,
      usedUsd: w.usedUsd != null ? Number(w.usedUsd) : null,
      budgetUsd: w.budgetUsd != null ? Number(w.budgetUsd) : null,
      mainBudgetUsd: w.mainBudgetUsd != null ? Number(w.mainBudgetUsd) : null,
      credits: w.credits != null ? Number(w.credits) : null,
      creditsUsed: w.creditsUsed != null ? Number(w.creditsUsed) : null,
      resetsAt: w.resetsAt || '',
      resetsInMs: Number.isFinite(ms) ? ms : null,
      countdown: Number.isFinite(ms) ? fmtCountdown(ms) : '',
      active: w.active === true,
      exhausted: w.exhausted === true,
      premiumBlocked: w.premiumBlocked === true,
    };
  }

  /**
   * quotaErrorInfo — mağaza /v1 hata gövdelerinden YAPISAL kapı bilgisi.
   * Tanıdığı kodlar: payment_required, usage_window_exhausted,
   * coder_plan_required, model_not_in_plan. Tanımadığı gövdeden null döner
   * (çağıran kendi genel mesajını kullanır). Sunucu kodu `serverCode`'da durur.
   */
  function quotaErrorInfo(status, bodyText, { who = '', now = Date.now() } = {}) {
    let j = null;
    try { j = JSON.parse(String(bodyText || '')); } catch { /* düz metin */ }
    const err = j && j.error;
    const code = err && typeof err === 'object' ? String(err.code || '') : '';
    const prefix = who ? who + ': ' : '';
    if (code === 'payment_required') {
      // Ödeme kapısı (402): token ödeme onaylanmadan çalışmaz. Ödeme test
      // aşamasındadır (PayTR test modu) — fiyat varsa gösterilir.
      const pay = err.payment || null;
      const price = pay && pay.priceText
        ? ' (' + pay.priceText + ' / ' + (pay.periodDays || 30) + ' gün' + (pay.testMode ? ', test modu' : '') + ')'
        : '';
      return {
        code: 'no_plan',
        serverCode: code,
        message: prefix + 'Bu anahtar etkin bir pakete bağlı değil — API kullanımı Coder paketiyle açılır' +
          price + '. ' + PLAN_CTA + '.',
        payment: pay ? { priceText: pay.priceText || '', periodDays: pay.periodDays || 30, testMode: pay.testMode === true } : null,
      };
    }
    if (code === 'usage_window_exhausted') {
      const note = windowNote(err.window, now) || 'Kota penceresi doldu';
      // Neden ÖNERİYİ belirler: serbest bütçe bitti → eco yolu (eco muafiyeti);
      // cüzdanın tamamı bitti → sıfır maliyetli model yolu; token tavanı →
      // pencere yenilenmesini beklemek. Cüzdan coder + chat'i BİRLİKTE ölçer:
      // "sohbet etkilenmez" artık doğru değildir.
      const reason = err.window && err.window.reason;
      const tail = reason === 'premium_budget'
        ? 'Modeli ekonomik (düşük maliyetli) bir modelle değiştirerek çalışmaya devam edebilirsiniz.'
        : reason === 'budget'
          ? 'Pencere yenilenince ücretli modeller yeniden açılır.'
          : 'Pencere yenilenince coder devam eder; sohbet bu pencereden etkilenmez.';
      return {
        code: reason === 'premium_budget' ? 'premium_paused' : reason === 'budget' ? 'wallet_exhausted' : 'token_exhausted',
        serverCode: code,
        message: prefix + note + '. ' + tail,
        window: windowWire(err.window, now),
      };
    }
    if (code === 'model_not_in_plan') {
      const name = String((err && err.model) || '').trim();
      return {
        code: 'model_excluded',
        serverCode: code,
        message: prefix + '"' + (name || 'Bu model') + '" Coder paketi kapsamında değil — ' +
          'paket kapsamındaki bir model seçin (model listesinde "Coder dışı" olarak işaretlidir).',
        model: name,
      };
    }
    if (code === 'coder_plan_required') {
      return {
        code: 'no_plan',
        serverCode: code,
        message: prefix + 'Coder paketi kapalı (' + (status || 403) + ') — ' + PLAN_CTA + '.',
      };
    }
    return null;
  }

  /**
   * quotaErrorFrom — eski sözleşme: yalnız kullanıcı mesajı (yoksa null).
   * Yapısal karar gerekiyorsa quotaErrorInfo kullanılır.
   */
  function quotaErrorFrom(status, bodyText, opts) {
    const info = quotaErrorInfo(status, bodyText, opts);
    return info ? info.message : null;
  }

  /**
   * modelCoderClass — /v1/models yanıtından modelin coder sınıfı.
   * 'zero' (sıfır maliyetli — bütçe doluyken de geçer) | 'eco' | 'normal' |
   * 'excluded' | null (bulunamadı/sunucu eski).
   * Alias kimliklerle gelen istekler yayın kaydına çözülür (remona.aliases).
   */
  function modelCoderClass(modelsJson, modelId) {
    const id = String(modelId || '').trim();
    if (!modelsJson || !Array.isArray(modelsJson.data) || !id) return null;
    const entry = modelsJson.data.find((m) => m && (m.id === id ||
      (Array.isArray(m.remona && m.remona.aliases) && m.remona.aliases.includes(id))));
    const coder = entry && entry.remona && entry.remona.coder;
    if (!coder || typeof coder !== 'object') return null;
    if (coder.excluded === true) return 'excluded';
    // Birim fiyatlı (görsel/video/ses) modeller: token oranı yok ama istek
    // başına birim maliyet kaydı vardır — cüzdana tabidir, 'zero' SAYILMAZ
    // (blendedUsdPerM null; Number(null) === 0 tuzağı).
    if (coder.unit === true) return 'normal';
    if (Number(coder.blendedUsdPerM) === 0) return 'zero';
    return coder.eco === true ? 'eco' : 'normal';
  }

  /**
   * blockedRunInfo — /v1/account (+ isteğe bağlı /v1/models) yanıtından
   * koşu-engel kararı (YAPISAL). `modelsJson` verilmezse model sınıfı bilinmez
   * sayılır. Sıra: paket yok (402) → kapsam dışı model → token tavanı (herkes)
   * → CÜZDAN (scope 'all' aylık pencere; coder + chat BİRLİKTE ölçülür: sıfır
   * maliyetli model her zaman, eco model yalnız serbest bütçe varken geçer) →
   * hız perdesi (rolling/haftalık; eco ve sıfır maliyetli muaf). Koşu serbestse
   * null döner — çağıran koşuyu eskisi gibi sürdürür.
   * Dönüş: { code, message, window?, plan?, model?, modelClass? } — kodlar
   * PLAN_GATE_CODES + 'model_excluded' (bkz. dosya başı).
   */
  function blockedRunInfo(account, now = Date.now(), modelsJson = null, modelId = null) {
    if (!account || typeof account !== 'object') return null;
    const plan = account.plan;
    if (plan && typeof plan === 'object' && plan.coder === false) {
      // Ödeme kapısı: paket yokken tüm çıkarım istekleri 402 alır — koşu hiç
      // başlamadan kullanıcı satın almaya yönlendirilir.
      return {
        code: 'no_plan',
        message: 'Coder paketi kapalı — API istekleri 402 payment_required alır. ' + PLAN_CTA +
          '. Coder isteği başlatılmadı.',
        plan: { id: plan.id || 'free', name: plan.name || '', coder: false },
      };
    }
    const windows = Array.isArray(account.windows) ? account.windows : [];
    const cls = modelCoderClass(modelsJson, modelId);
    if (cls === 'excluded') {
      return {
        code: 'model_excluded',
        message: 'Seçili model Coder paketi kapsamında değil — paket kapsamındaki bir model seçin ' +
          '(model listesinde işaretlidir). Coder isteği başlatılmadı.',
        model: String(modelId || ''),
        modelClass: cls,
      };
    }
    // Token tavanı: pencereyi HER model için kapatır (sıfır maliyetli dâhil) —
    // mağaza katman 1 bloğu. Bu pencere sohbeti ölçmez: sohbet yalnız cüzdana
    // (aylık) tabidir, token tavanından etkilenmez.
    const exhausted = windows.find((w) => w && w.exhausted === true);
    if (exhausted) {
      return {
        code: 'token_exhausted',
        message: (windowNote(exhausted, now) || 'Kota penceresi doldu') +
          ' — coder isteği başlatılmadı. Sohbet bu pencereden etkilenmez.',
        window: windowWire(exhausted, now),
        modelClass: cls,
      };
    }
    // Cüzdan (aylık, scope 'all'): coder + chat BİRLİKTE. Sıfır maliyetli model
    // her koşulda geçer; eco yalnız serbest bütçe varken; maliyetli normal model
    // serbest bütçe bitince (ya da cüzdan tamamen dolunca) koşuyu başlatamaz.
    const wallet = windows.find((w) => w && w.scope === 'all' && w.budgetUsd != null) || null;
    if (wallet && cls !== 'zero') {
      const full = Number(wallet.usedUsd) >= Number(wallet.budgetUsd);
      const premium = Number(wallet.usedUsd) >= Number(wallet.mainBudgetUsd != null ? wallet.mainBudgetUsd : wallet.budgetUsd);
      if (full || (premium && cls !== 'eco')) {
        const hint = cls === 'eco'
          ? ' Ekonomik modeller yalnız serbest bütçe varken çalışır — cüzdanın tamamı doldu.'
          : cls === 'normal'
            ? ' Sıfır maliyetli bir model seçerek çalışmaya devam edebilirsiniz.'
            : ' Seçili modelin sınıfı doğrulanamadı — sıfır maliyetli bir model seçmek koşuyu garantiler.';
        return {
          code: 'wallet_exhausted',
          message: (windowNote(wallet, now) || 'Aylık bütçe doldu') + ' — coder isteği başlatılmadı.' + hint,
          window: windowWire(wallet, now),
          modelClass: cls,
        };
      }
    }
    // Hız perdesi (rolling/haftalık — yalnız coder turları, cüzdan hariç):
    // eco ve sıfır maliyetli modeller muaftır; normal modelde koşu ilk turda
    // 429 alacağı için önceden söyletiriz.
    const premiumWin = windows.find((w) => w && w.premiumBlocked === true && w.exhausted !== true && w.scope !== 'all');
    if (premiumWin && cls !== 'eco' && cls !== 'zero') {
      const ecoHint = cls === 'normal'
        ? ' Seçili model ekonomik sınıfta değil — ekonomik (düşük maliyetli) bir model seçin ya da yenilenmeyi bekleyin.'
        : ' Seçili modelin sınıfı doğrulanamadı — ekonomik (düşük maliyetli) bir model seçmek koşuyu garantiler.';
      return {
        code: 'premium_paused',
        message: (windowNote(premiumWin, now) || 'Serbest bütçe doldu') + ' — coder isteği başlatılmadı.' + ecoHint,
        window: windowWire(premiumWin, now),
        modelClass: cls,
      };
    }
    return null;
  }

  /** blockedRunMessage — eski sözleşme: yalnız kullanıcı mesajı (yoksa null). */
  function blockedRunMessage(account, now = Date.now(), modelsJson = null, modelId = null) {
    const info = blockedRunInfo(account, now, modelsJson, modelId);
    return info ? info.message : null;
  }

  /**
   * gateWire — kapı bilgisinin SSE/istemci sözleşmesi (kısa alan adları).
   * Mesaj TAŞINMAZ: istemci metni zaten hata karesinde (`error`) alır; burada
   * yalnız kararın yapısı ve pencere sayıları gider.
   */
  function gateWire(info) {
    if (!info || typeof info !== 'object' || !info.code) return null;
    const out = { code: info.code };
    if (info.plan) out.plan = info.plan;
    if (info.model) out.model = info.model;
    if (info.modelClass !== undefined) out.model_class = info.modelClass == null ? null : info.modelClass;
    if (info.window) out.window = info.window;
    return out;
  }

  /** isPlanGate — kod plan kapısı modalini açar mı (model seçimi hatası hariç). */
  function isPlanGate(code) {
    return PLAN_GATE_CODES.indexOf(String(code || '')) >= 0;
  }

  const api = {
    WINDOW_LABELS,
    PLAN_CTA,
    GATE_TITLES,
    PLAN_GATE_CODES,
    fmtCountdown,
    windowLabel,
    windowNote,
    windowReason,
    windowWire,
    quotaErrorFrom,
    quotaErrorInfo,
    modelCoderClass,
    blockedRunInfo,
    blockedRunMessage,
    gateWire,
    isPlanGate,
  };

  if (root) root.RemonaQuota = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
