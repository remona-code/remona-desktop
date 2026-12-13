// reMona — bağlantı yaşam döngüsü yöneticisi.
//
// Üç şeyi tek yerde tutar:
//   (a) TARAYICI YAŞAM DÖNGÜSÜ SİNYALLERİ — `online`/`offline`, sayfanın
//       gizlenmesi (`visibilitychange`, `pagehide`/`pageshow`) ve pencereye
//       dönüş (`focus`).
//   (b) SESSİZLİK ÖLÇÜMÜ — `touch()` her baytta çağrılır; bağlantı "bayt
//       gelmiyor" hâline düşer düşmez bilinir.
//   (c) RESYNC — canlı akışı geri tepmesiz zorla yenileme.
//
// SÖZLEŞME — KARAR BURADA, UYGULAMA app.js'TE:
// Bu modül ağ/Electron bilmez; yalnız "şu sinyal geldi, şu yapılmalı" der ve
// kararı `onAction`/dönüş değeri olarak verir. Akışı gerçekten kesip yeniden
// kuran taraf app.js'tir (`resync` geri çağrısı). Saf karar çekirdeği (`evaluate`)
// tarayıcı gerektirmediği için tools/conn-check.mjs ile doğrudan sınanır.
//
// NOT — pagehide akışı KESMEZ: gizlenme yalnız NOT edilir; kesme kararı
// yalnız "akış gerçekten sessizleşti" ölçüsüyle (STALE_MS) verilir.
//
// ENJEKSİYON: app.js `window.RemonaConn.init({...})` ile API'sini verir; init
// çağrılmazsa modül çalışmaz ama hiçbir yerde çökertmez.
(function () {
  'use strict';

  const STALE_MS = 8000;
  // Gizli kalma eşiği: kısa sekme değişiminde akışa dokunulmaz, uzun
  // gizlenmede dönüşte tazelenir.
  const HIDDEN_RESYNC_MS = 20000;

  let initialized = false;
  let hiddenSince = 0;
  let held = false;
  let resyncs = 0;
  let lastResyncAt = 0;
  let lastSignal = null;
  let deps = null;

  // ── ortam okuyucuları (tarayıcı yoksa güvenli varsayılan) ────────────────
  const windowRef = () => (typeof window !== 'undefined' ? window : null);
  const documentRef = () => {
    const w = windowRef();
    if (w && w.document) return w.document;
    return typeof document !== 'undefined' ? document : null;
  };
  const isHidden = () => {
    const d = documentRef();
    try { return !!(d && d.hidden === true); } catch { return false; }
  };
  const onlineNow = () => {
    const w = windowRef();
    try { return !(w && w.navigator && w.navigator.onLine === false); } catch { return true; }
  };
  const nowMs = () => {
    try { return deps && deps.now ? Number(deps.now()) : Date.now(); } catch { return Date.now(); }
  };
  const callBool = (fn) => { try { return fn ? fn() === true : false; } catch { return false; } };
  const callNum = (fn) => { try { return fn ? Number(fn()) : NaN; } catch { return NaN; } };

  // ── SAF KARAR ÇEKİRDEĞİ ──────────────────────────────────────────────────
  //
  // evaluate(ev, ctx) → { action, reason }
  //
  //   ev  : { type, hidden }        — sinyalin kendisi (sayfa GİZLİ mi?)
  //   ctx : { online, busy, silentMs, hiddenMs }
  //     online   : ağ var mı
  //     busy     : akan bir tur var mı
  //     silentMs : aktif akışın son bayttan bu yana sessizliği (ms; Infinity =
  //                bilinmiyor — temkinli olarak "ölü olabilir" sayılır)
  //     hiddenMs : sayfa bu kadar süre gizli KALDI (geri dönüş sinyalinde)
  //
  // Dönen eylemler:
  //   'resync' — akışı KES ve hemen yeniden kur (bağlantı ölü varsayılıyor)
  //   'wake'   — bekleyen yeniden deneme varsa hemen uyandır (akış sağlıklı)
  //   'hold'   — ağ yok: yeniden denemeyi beklet (boşuna deneme harcanmasın)
  //   'none'   — yapılacak bir şey yok
  //
  // 'hold' neden önemli: ağ kesikken yeniden deneme döngüsü denemeleri artan
  // aralıklarla HARCAR (3 sn → 6 → … → 180 sn). Ağ geri geldiğinde kullanıcı
  // dakikalarca boşuna bekler; ayrıca 10 deneme hakkı tükenip tur kalıcı olarak
  // durur. Bekletme bunu önler.
  function evaluate(ev, ctx) {
    const c = ctx || {};
    const type = String((ev && ev.type) || '');
    const busy = c.busy === true;
    const stale = !Number.isFinite(c.silentMs) ? busy : c.silentMs >= STALE_MS;
    const silentLabel = Number.isFinite(c.silentMs)
      ? Math.round(c.silentMs / 1000) + ' sn sessiz'
      : 'sessizlik bilinmiyor';

    const resync = (why) => ({ action: 'resync', reason: why + ' · ' + silentLabel });
    const noRun = { action: 'none', reason: 'akan tur yok' };

    switch (type) {
      case 'offline':
        return { action: 'hold', reason: 'ağ yok — yeniden deneme bekletildi' };

      case 'online':
        if (!busy) return noRun;
        // Ağ geri geldi: akış sessiz kaldıysa bağlantı ölmüştür (yarı-açık
        // TCP); taze kur. Üretmeye devam ediyorsa yalnız beklemeyi uyandır.
        return stale ? resync('ağ geri geldi') : { action: 'wake', reason: 'ağ geri geldi' };

      case 'visibilitychange':
        if (ev && ev.hidden) return { action: 'none', reason: 'sayfa gizlendi — tur kesilmez' };
        if (!busy) return noRun;
        if ((Number(c.hiddenMs) || 0) < HIDDEN_RESYNC_MS) return { action: 'none', reason: 'kısa gizlenme' };
        return stale ? resync('sayfaya dönüldü') : { action: 'wake', reason: 'sayfaya dönüldü' };

      case 'pageshow':
      case 'focus':
        if (!busy) return noRun;
        // İki sinyal de "sayfa geri geldi" demektir; ölçü, gizli kalınan
        // penceredir. Kısa gizlenmede akışa DOKUNULMAZ — başlangıçtaki pageshow
        // (bfcache dışı ilk yükleme) boşuna tur yenilemesin.
        if ((Number(c.hiddenMs) || 0) < HIDDEN_RESYNC_MS) {
          return { action: 'none', reason: 'kısa gizlenme' };
        }
        return stale ? resync(type + ' · pencereye dönüldü')
          : { action: 'wake', reason: type + ' · pencereye dönüldü' };

      case 'pagehide':
        // Tur kesilmez, yalnız not edilir.
        return { action: 'none', reason: 'pagehide — tur kesilmez' };

      default:
        return { action: 'none', reason: 'bilinmeyen sinyal' };
    }
  }

  // ── API ──────────────────────────────────────────────────────────────────
  const api = {};

  // init — app.js kendi parçalarını verir. Hepsi opsiyoneldir; verilmeyen
  // parça "bilinmiyor" sayılır (busy=false, silentMs=Infinity).
  api.init = (o) => {
    deps = o && typeof o === 'object' ? o : {};
    initialized = true;
    return api;
  };

  // evaluate — saf karar çekirdeği (test edilebilir).
  api.evaluate = evaluate;

  // context — ortamdan bağlamı toplar (busy/silentMs app.js'ten).
  api.context = () => ({
    online: onlineNow(),
    hidden: isHidden(),
    busy: callBool(deps && deps.isBusy),
    silentMs: callNum(deps && deps.silentMs),
    hiddenMs: 0,
  });

  // signal — bir yaşam döngüsü sinyalini işler: kararı verir ve uygular.
  // app.js'in olay dinleyicileri de, testler de buraya girer.
  api.signal = (type, payload) => {
    if (!initialized) return { action: 'none', reason: 'modül bağlanmadı' };
    const t = String(type || '');
    const at = nowMs();
    const hiddenNow = isHidden();
    const wasHiddenMs = hiddenSince ? Math.max(0, at - hiddenSince) : 0;

    // Gizlilik defteri: pagehide/gizlenen visibilitychange açar; geri dönüş
    // sinyalleri (pageshow, görünür visibilitychange, focus) kapatır.
    if (t === 'pagehide' || (t === 'visibilitychange' && hiddenNow)) {
      if (!hiddenSince) hiddenSince = at;
    } else if (t === 'pageshow' || t === 'focus' || (t === 'visibilitychange' && !hiddenNow)) {
      hiddenSince = 0;
    }

    const ctx = {
      online: onlineNow(),
      busy: callBool(deps && deps.isBusy),
      silentMs: callNum(deps && deps.silentMs),
      // Geri dönüş sinyalinde ölçü, AZ ÖNCE kapanan gizlilik penceresidir;
      // şu an gizliyse anlamsızdır (0).
      hiddenMs: hiddenSince ? 0 : wasHiddenMs,
    };
    if (payload && typeof payload.busy === 'boolean') ctx.busy = payload.busy;
    if (payload && payload.silentMs != null) ctx.silentMs = Number(payload.silentMs);

    const d = evaluate({ type: t, hidden: hiddenNow }, ctx);

    if (d.action === 'hold') held = true;
    else if (d.action === 'resync' || d.action === 'wake') held = false;

    if (d.action === 'resync') {
      resyncs += 1;
      lastResyncAt = at;
    }
    lastSignal = { type: t, action: d.action, reason: d.reason, at };

    // Uygulama app.js'in işidir: kararı oraya bildir. Hata uygulamada olsa bile
    // sinyal işleme durmaz.
    if (d.action !== 'none' && deps && typeof deps.onAction === 'function') {
      try { deps.onAction(d, { type: t }); } catch { /* app.js tarafı */ }
    }
    if (d.action === 'resync' && deps && typeof deps.resync === 'function') {
      try { deps.resync(d.reason, { type: t }); } catch { /* app.js tarafı */ }
    }
    return d;
  };

  // attach — tarayıcı yaşam döngüsü dinleyicilerini bağlar. Dönen fonksiyon
  // çözer (test/teardown için).
  api.attach = (refs) => {
    const w = (refs && refs.window) || windowRef();
    const d = (refs && refs.document) || (w && w.document) || null;
    const bound = [];
    const add = (tgt, type) => {
      if (!tgt || typeof tgt.addEventListener !== 'function') return;
      const fn = () => { api.signal(type); };
      try { tgt.addEventListener(type, fn); bound.push([tgt, type, fn]); } catch { /* yoksay */ }
    };
    add(w, 'online');
    add(w, 'offline');
    add(w, 'pageshow');
    add(w, 'pagehide');
    add(w, 'focus');
    add(d, 'visibilitychange');
    // Başlangıç: sayfa gizli açıldıysa defter tutsun (arka planda açılan pencere).
    if (initialized && isHidden()) hiddenSince = nowMs();
    return () => {
      for (const [tgt, type, fn] of bound) {
        try { tgt.removeEventListener(type, fn); } catch { /* yoksay */ }
      }
      bound.length = 0;
    };
  };

  // held — ağ yok mu (yeniden deneme döngüsü bekletilmeli mi)?
  api.held = () => held === true;

  // state — görünür durum (gelecekteki bağlantı rozeti için).
  api.state = () => ({
    initialized,
    online: onlineNow(),
    hidden: isHidden(),
    held: held === true,
    resyncs,
    lastResyncAt,
    lastSignal,
  });

  // Yalnız testte: sayaçları sıfırlar.
  api._reset = () => {
    initialized = false; hiddenSince = 0; held = false;
    resyncs = 0; lastResyncAt = 0; lastSignal = null; deps = null;
  };

  api.STALE_MS = STALE_MS;
  api.HIDDEN_RESYNC_MS = HIDDEN_RESYNC_MS;

  // Tarayıcıda: window.RemonaConn (app.js ve HTML oradan bulur). Node (check
  // aracı) module.exports ile yükler; `module` tarayıcıda tanımsız olduğu için
  // typeof korumalıdır.
  const root = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
  if (root) root.RemonaConn = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
