// reMona — gömülü tarayıcı (sağ yan panel): sekmeler · mobil görünüm · ajan
// yürütücüsü · gözlem çekmecesi.
//
// ── MİMARİ (tek IIFE, katmanlar yukarıdan aşağıya) ──────────────────────────
//
//   state            kapsam kayıtları + pencere tercihleri (tek doğruluk kaynağı)
//   kapsamlar        sohbet sandbox'ı: ayrı sekmeler, ayrı kalıcı profil
//   gözlem           main süreçteki ağ/indirme/çerez katmanının ince sarmalayıcısı
//   sekmeler         model (adres/başlık/konsol) + webview (tembel kurulur)
//   gezinme          TEK durum makinesi: t.load (bkz. aşağıdaki sözleşme)
//   cihaz/zoom/bul   sekme ve kapsam başına görünüm durumu
//   panel UI         araç çubuğu, sekme çubuğu, çekmece, ekran görüntüsü kutusu
//   yakalama         capturePage → CDP → tam sayfa (captureBeyondViewport)
//   sayfa okuma      SNAPSHOT: ref'li etkileşimli öğeler + görünür metin
//   yürütücü         exec(cmd, params) — ajanın ve kontrol ucunun tek kapısı
//
// ── KAPSAM SÖZLEŞMESİ (K1–K6) ───────────────────────────────────────────────
//
// Her sohbetin KENDİ tarayıcı kapsamı vardır: ayrı sekmeler, ayrı kalıcı profil
// (persist:remona-chat-<sohbet>) VE ayrı çalışma zamanı durumu (panel açık mı,
// cihaz, yakınlaştırma, çekmece sekmesi, kapatılan sekme yığını). Bir oturumdaki
// hiçbir eylem başka oturumun sayfasına dokunmaz. Panel tektir; sohbet değişince
// içerik o sohbetin kapsamına döner. Ajan komutları `chat` parametresiyle hedef
// kapsamı seçer; parametresiz komutlar görünen kapsamda çalışır. Alt ajan
// sohbetleri ana sohbetin kapsamını kullanır.
//
// ── SEKMELER ────────────────────────────────────────────────────────────────
//
// Her sekme kendi <webview>'inde yaşar; aktif olmayanlar DOM'da kalır (z-index
// ile örtülü) — arka plandaki sayfa yaşar, ajan onu da sürebilir. Görünmeyen
// sohbetlerin kapsamları, ajanları çalışmıyorsa (hooks.isScopeLive) sohbetten
// ayrılınca boşaltılır: webview'ler kapanır, adres listesi sohbete yazılır,
// dönüldüğünde tembelce yeniden kurulur.
//
// ── GEZINME DURUM MAKINESI ──────────────────────────────────────────────────
//
// Eskiden altı ayrı bayrak (pendingLoad · navIntent · navEventAt · navPrevUrl ·
// loadRequestedAt · navFailed) birbirini tamamlıyordu ve "yükleme bitti mi"
// sorusunun tek cevabı yoktu. Yerine sekme başına TEK nesne geldi:
//
//   t.load = { state, target, from, startedAt, settledAt, error }
//   state: 'idle' → ('queued' → 'loading') → 'settled' | 'failed'
//
// Kural: yükleme SÜRERKEN yeni gezinme başlatmak Electron'da uçuştaki isteği
// iptal eder (ERR_ABORTED + düşen geçmiş girdisi → "geri" boşa düşer). Bu
// yüzden beginLoad'dan önce mevcut yükleme beklenir (waitUntilIdle).
//
// Panel görünürlüğü: tarayıcı ve dosya paneli aynı sağ kenarı paylaşır; sahibi
// RemonaSideDock'tur. Bu modül görünürlüğü doğrudan yazmaz, enter/leave/isActive
// çağırır. Dock kapalıyken webview katmanı durur ama yaşar.
//
// Kontrol: AJANIN YOLU BUDUR (tek kapı) — main süreçteki `browserCall` IPC ile
// `browser:cmd`/`browser:cmdReply` çiftini kullanır; `exec()` komutu hedef
// kapsamın sekmesinde çalıştırır, sonucu JSON döner. Öğeler sayfada
// data-remona-ref="eN" ile etiketlenir; ajan ref'lerle tıklar. Aynı yürütücüyü
// BrowserMCP köprüsü (browser/ altındaki köprü modülü) ve panelin kendi
// düğmeleri de çağırır — yani davranışın tek kaynağı `exec`, ikinci bir yol yoktur.
'use strict';

(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => window.RemonaMarkdown.escapeHtml(s);
  const ICON = (name, size) => window.RemonaIcons.svg(name, size);
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ─────────────────────────── sabitler ───────────────────────────

  const MAX_CONSOLE = 300;      // sekme başına konsol satırı (tampon)
  const CONSOLE_ROWS = 200;     // panelde çizilen satır (artımlı)
  const MAX_ELEMENTS = 140;     // SNAPSHOT'ta listelenen etkileşimli öğe
  const SNAP_TEXT_CHARS = 6000;
  const DEFAULT_URL = 'http://localhost:3000';
  const MAX_TABS = 12;          // kapsam başına canlı sekme tavanı (her sekme bir renderer)
  const MAX_RESTORE = 8;        // açılışta geri getirilen sekme
  const MAX_CLOSED = 12;        // kapatılan sekme yığını (Ctrl+Shift+T)
  const MAX_FULL_H = 16000;     // tam sayfa karesinde yükseklik tavanı (görüntü devasa olmasın)
  const NET_POLL_MS = 2500;     // Ağ sekmesi açıkken gözlem yoklaması
  const SHOT_STRIP = 8;         // ekran görüntüsü şeridinde tutulan kare
  const MIN_MAIN_W = 360;       // panel genişliği sohbet kolonunu yutmasın

  const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  const UA_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
  const UA_IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

  // Görünüm ön ayarları: webview bu CSS ölçüsünde dizilir (responsive tasarım
  // doğal olarak bu genişlikte kırılır), UA ve dokunma emülasyonu eklenir.
  //
  // ÖNEMLİ — ölçü PANELE KIRPILMAZ. Panel en fazla 1100px (bkz. panelMaxWidth),
  // yani 1920'lik masaüstü yatay çerçeveye hiç sığmaz; kırparsak sayfa 1088px'te
  // dizilir ve "1280 görünümü" yalanı olur. Bunun yerine çerçeve kendi ölçüsünde
  // durur, WebContents zoom'u ölçü/oran kadar KÜÇÜLTÜLÜR: misafir sayfa tam
  // d.w CSS pikselinde dizilir, ekrana sığan kadar küçük görünür. fitFrame.
  const DEVICES = {
    // masaüstü — panelin tamamı, ölçü yok (kırılma noktası panelin genişliği)
    desktop: { label: 'Masaüstü', w: 0, h: 0, ua: '' },
    // masaüstü sabit ölçüler (yatay = geniş, dikey = uzun panel)
    wide1280: { label: 'Masaüstü', w: 1280, h: 800, ua: '' },
    wide1440: { label: 'Masaüstü', w: 1440, h: 900, ua: '' },
    wide1920: { label: 'Masaüstü', w: 1920, h: 1080, ua: '' },
    tall800: { label: 'Masaüstü dikey', w: 800, h: 1100, ua: '' },
    // tablet + telefonlar — kendi UA'ları ve dokunma emülasyonuyla
    tablet820: { label: 'iPad Air', w: 820, h: 1180, ua: UA_IPAD },
    ipad: { label: 'iPad', w: 768, h: 1024, ua: UA_IPAD },
    iphone12: { label: 'iPhone 12', w: 390, h: 844, ua: UA_IPHONE },
    'iphone-se': { label: 'iPhone SE', w: 375, h: 667, ua: UA_IPHONE },
    pixel5: { label: 'Pixel 5', w: 393, h: 851, ua: UA_ANDROID },
    'galaxy-s20': { label: 'Galaxy S20', w: 360, h: 800, ua: UA_ANDROID },
    // serbest ölçü: UA yok (masaüstü), dokunma yok; w/h kullanıcıdan gelir
    custom: { label: 'Özel', w: 0, h: 0, ua: '' },
  };

  // Görünüm menüsünde görünen ad + ölçü (liste index.html'de de tekrarlanır;
  // ikisi birbirini DEVICES ile doğrular — tools/browser-view-check.mjs).
  const DEVICE_ORDER = ['desktop', 'wide1280', 'wide1440', 'wide1920', 'tall800', 'custom',
    'tablet820', 'ipad', 'iphone12', 'iphone-se', 'pixel5', 'galaxy-s20'];

  // Sığdırma tabanı: Chromium zoom faktörünün güvenli alt sınırı. Bundan küçük
  // ölçü istenirse çerçeve taşar (host kaydırılabilir) — ama yanlış CSS genişliği
  // göstermektense taşmak yeğdir.
  const FIT_MIN = 0.25;

  // Görünüm komutunun girdisini çözer. Kabul: ön ayar adı ('wide1440'), kısa
// aday ('laptop'), 'off/on', ya da serbest ölçü ('1440x900' | width+height).
// ÖLÇÜ VERİLMİŞSE taban 'custom' olur — eskiden iPhone tabanı seçiliyordu,
// yani "1440x900" isteyen bir ajan iPhone UA'sı ve dokunma emülasyonu
// alıyordu. `custom` UA'sız (masaüstü) ve dokunmasızdır.
const DEVICE_ALIAS = {
  laptop: 'wide1280', wide: 'wide1440', hd: 'wide1920', fullhd: 'wide1920', fhd: 'wide1920',
  tab: 'tablet820', phone: 'iphone12', desktop: 'desktop', off: 'desktop', none: 'desktop', on: 'iphone12', mobile: 'iphone12',
};

function parseDeviceInput(raw, width, height, currentOn) {
  const r = String(raw == null ? '' : raw).trim().toLowerCase();
  const sized = /^(\d{2,4})\s*[x×*]\s*(\d{2,4})$/.exec(r);
  let id = DEVICES[r] ? r : (DEVICE_ALIAS[r] || r);
  let w = Number(width) || (sized ? Number(sized[1]) : 0);
  let h = Number(height) || (sized ? Number(sized[2]) : 0);
  if (r === 'off' || r === 'none' || r === 'desktop') { id = 'desktop'; w = 0; h = 0; }
  else if (!id && !w) id = currentOn ? 'desktop' : 'iphone12';
  if (!DEVICES[id] && !(w > 0)) {
    return {
      ok: false,
      error: 'bilinmeyen görünüm: ' + (r || '(boş)') + ' — ' + DEVICE_ORDER.join(', ')
        + ' ya da serbest ölçü (device:"1440x900", width, height)',
    };
  }
  return { ok: true, id: DEVICES[id] ? id : 'custom', width: w, height: h };
}

  // Görünüm tohumu (SAF): hangi kayıt kazanır?
  //   1) sohbetin kendi kaydı — o sohbette seçilen ölçü,
  //   2) yoksa PENCERE varsayılanı (cfg) — panelde seçilip diske yazılan ölçü,
  //      yani "tarayıcı ilk açıldığında hangi boyutta açılsın" cevabı,
  //   3) o da yoksa masaüstü (panelin tamamı).
  // Sıra kasıtlı: sohbet kendi seçimini UNUTMAZ, ama henüz seçim yapmamış yeni
  // sohbet kullanıcının son seçimini devralır. ensureScope bunu çağırır; saf
  // olduğu için sözleşmeyi araç da doğrudan çalıştırıp doğrulayabilir
  // (tools/browser-view-check.mjs).
  function deviceSeed(scopePanel, cfg) {
    const sp = scopePanel || {};
    const cf = cfg || {};
    const fromScope = DEVICES[String(sp.device || '')] ? String(sp.device) : '';
    const fromCfg = DEVICES[String(cf.device || '')] ? String(cf.device) : '';
    const src = fromScope ? sp : (fromCfg ? cf : null);
    const id = fromScope || fromCfg || 'desktop';
    // Hazır ön ayarda ölçü ve UA KAYDININ İÇİNDE değil, DEVICES'te yaşar:
    // kayıt 'iphone12' deyip 1440×900 taşısa bile iPhone ölçüsü uygulanır (tek
    // doğruluk kaynağı). Ölçü yalnız 'custom' için saklanır — deviceSpec de
    // ölçüsüz kayıtta DEVICES'e düşer, burada aynı kural bir kez uygulanır.
    if (id !== 'custom') return { id, width: 0, height: 0, ua: '' };
    return {
      id,
      width: Number(src && src.deviceWidth) || 0,
      height: Number(src && src.deviceHeight) || 0,
      ua: String((src && src.deviceUA) || ''),
    };
  }

// Bir çerçeveyi paneldeki alana SIĞDIR.
    //
    // SADECE GENİŞLİKTE küçültme: ölçü panelden genişse oran alınır ve zoom'a
    // çarpan olarak yazılır — sayfa yine TAM W CSS pikselinde dizilir, ekrana
    // sığan kadar küçük görünür. YÜKSEKLİKTE küçültme YAPILMAZ (telefon
    // çerçevesi 1:1 kalsın, taşan kısım panelde kaydırılır): 844px'lik bir
    // iPhone'u alttaki %81'e küçültmek hem bulanık hem de alışılmadık.
    function fitFrame(w, h, availW, availH) {
      const aw = Math.max(120, Number(availW) || 0);
      const ah = Math.max(160, Number(availH) || 0);
      const W = Number(w) || 0;
      const H = Number(h) || 0;
      // ÖLÇÜSÜZ (desktop): çerçeve yok — panelin ölçüsü aynen kullanılır.
      // DİKKAT: w/h 0'ı önce 1'e yuvarlamak bu dalı öldürürdü.
      if (!(W > 0) || !(H > 0)) return { w: aw, h: ah, scale: 1, fits: true, cropped: false };
      const scale = Math.round(clamp(Math.min(1, aw / W), FIT_MIN, 1) * 1000) / 1000;
      const outW = Math.max(80, Math.round(W * scale));
      const outH = Math.max(80, Math.min(Math.round(H * scale), Math.round(ah)));
      return {
        w: outW,
        h: outH,
        scale,
        fits: scale >= 0.999,
        cropped: outH < Math.round(H * scale),
      };
    }

  // Sayfanın şu an DİZİLDİĞİ CSS ölçüsü. Çerçeve kapalıysa panelin ölçüsü.
  function viewportOf(sc) {
    sc = sc || activeScope();
    const d = deviceSpec(sc);
    const host = (sc && sc.host) || null;
    if (!d.on) return { w: host ? host.clientWidth : 0, h: host ? host.clientHeight : 0, fit: 1, framed: false };
    const raw = host ? Number(host.style.getPropertyValue('--dev-scale')) : 1;
    return { w: d.w, h: d.h, fit: raw > 0 ? raw : 1, framed: true };
  }

  // Yakınlaştırma basamakları (Ctrl+±/0; tarayıcıların standart dizisi).
  const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
  const ZOOM_MIN = 0.25;
  const ZOOM_MAX = 5;

  // Klavye tuş adları → Electron keyCode (sendInputEvent).
  const KEYS = {
    Enter: 'Enter', Return: 'Enter', Tab: 'Tab', Escape: 'Escape', Esc: 'Escape',
    Backspace: 'Backspace', Delete: 'Delete', ArrowUp: 'Up', ArrowDown: 'Down',
    ArrowLeft: 'Left', ArrowRight: 'Right', Up: 'Up', Down: 'Down', Left: 'Left',
    Right: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    Space: ' ',
  };

  let urlDirty = false; // kullanıcı adres çubuğunu düzenliyor mu?

  // ─────────────────────────── durum ───────────────────────────

  const state = {
    // key -> kapsam kaydı (aşağıdaki makeScope'a bakın)
    scopes: new Map(),
    activeKey: '',     // görünen kapsam (aktif sohbet); ensureScope ile kurulur
    picking: false,
    pickPoll: null,
    pickTab: null,
    pickKey: '',
    // Pencere tercihleri (kapsam DIŞI, K6): varsayılan adres + panel genişliği +
    // görünüm ölçüsü varsayılanı. GÖRÜNÜM kalıcıdır: panelden seçilen ölçü
    // buraya yazılır ve uygulama her açılışta o ölçüde başlar (bkz.
    // rememberDevice/deviceSeed). Yakınlaştırma ise OTURUM başına yaşar
    // (sc.zoom); cfg.tabs/activeTab yalnız göç öncesi kayıtların tohumudur.
    cfg: { url: '', width: 520, device: 'desktop', deviceWidth: 0, deviceHeight: 0, deviceUA: '', tabs: [], activeTab: 0 },
    hooks: {},
  };

  // ─────────────────────────── yardımcılar ───────────────────────────

  // Adres/arama: şema yoksa sırasıyla yerel adres, host:port, alan adı dene;
  // hiçbiri değilse arama motoruna gönder (gerçek tarayıcı davranışı).
  // Şema kümesi main'in will-attach-webview süzgeciyle AYNI olmalı
  // (http(s)/about). `file:` BİLEREK YOK: panel yerel dosya yükleyebilseydi
  // ajanın OKUMA eylemleri (state/text — plan modunda bile serbest) diskteki
  // herhangi bir dosyayı modele taşırdı; dosya erişimi kendi kapılarından
  // geçmeli. Kapı iki katmanlı: burası (URL üretimi) + main'de oturum süzgeci.
  function normalizeUrl(raw) {
    const u = String(raw || '').trim();
    if (!u) return '';
    if (/^(https?|about):/i.test(u)) return u;
    if (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(u)) return 'http://' + u;
    if (/^[\w.-]+:\d+(\/|$)/.test(u)) return 'http://' + u; // host:port (dev sunucusu)
    if (/^[\w.-]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(u)) return 'https://' + u;
    // Diğer şemalar (mailto:, data:, chrome: …) webview'de yüklenemez: sessiz
    // başarısızlık yerine boş dön, çağıran anlaşılır hata göstersin.
    if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return '';
    return 'https://duckduckgo.com/?q=' + encodeURIComponent(u);
  }

  function sanitizeKey(key) {
    return String(key || '').replace(/[^A-Za-z0-9._-]/g, '') || 'default';
  }

  // ─────────────────────────── kapsamlar ───────────────────────────

  function activeScope() {
    return ensureScope(state.activeKey || 'default');
  }

  function scopeOf(t) {
    return (t && t.scope) || activeScope();
  }

  // scopeOfGuest — host penceresinden gelen olayı (target=_blank) KAYNAK
  // kapsama bağlar: webview'in konuk kimliği hangi sekmedeyse o sekmenin
  // kapsamı. Kimlik henüz atanmadıysa null döner (çağıran görünen kapsama düşer).
  function scopeOfGuest(guestId) {
    const gid = Number(guestId) || 0;
    if (!gid) return null;
    for (const sc of state.scopes.values()) {
      for (const t of sc.tabs) {
        if (!t.view) continue;
        try { if (t.view.getWebContentsId() === gid) return sc; } catch { /* konuk henüz yok */ }
      }
    }
    return null;
  }

  function isActiveScope(sc) {
    return sc === activeScope();
  }

  // scopeHost — kapsamın webview katmanını (div.bp-host) tembel kurar. Katmanlar
  // üst üste durur; görünen katman z-index ile öne alınır (display:none gizli
  // konuğu arka plana atardı — bkz. styles.css .bp-host notu).
  function scopeHost(sc) {
    if (sc.host && sc.host.isConnected) return sc.host;
    const wrap = $('#bpViewHost');
    if (!wrap) return null;
    const h = document.createElement('div');
    h.className = 'bp-host';
    h.setAttribute('data-scope', sc.key);
    sc.host = h;
    wrap.appendChild(h);
    return h;
  }

  function ensureScope(key) {
    const k = String(key || '').trim() || 'default';
    const exist = state.scopes.get(k);
    if (exist) return exist;
    const saved = (state.hooks.loadScope && state.hooks.loadScope(k)) || {};
    const sp = (saved && saved.panel) || {};
    const partition = String(saved.partition || '').trim()
      || ('persist:remona-chat-' + sanitizeKey(k));
    // Görünüm tohumu: sohbetin kendi kaydı → pencere varsayılanı (cfg) →
    // masaüstü (bkz. deviceSeed). Yakınlaştırma hâlâ YALNIZ sohbete yazılır
    // (cfg'de zoom yoktur): paneldeki %100 başka sohbete sızmaz.
    const seed = deviceSeed(sp, state.cfg);
    const sc = {
      key: k,
      partition,
      tabs: [],
      activeId: null,
      tabSeq: 0,
      host: null,
      open: false,          // panel SEKMESİ bu oturumda açık mı (bellek)
      everOpened: false,    // bu oturumda hiç açıldı mı (isAlive kapısı)
      device: {
        id: seed.id,
        width: seed.width,
        height: seed.height,
        ua: seed.ua,
      },
      zoom: Number(sp.zoom) > 0 ? Number(sp.zoom) : 1,
      findOpen: false,
      findStarted: false,
      consoleOpen: false,
      drawer: 'console',    // çekmece sekmesi: 'console' | 'net' | 'dl' | 'ck'
      shotBoxOpen: false,
      shot: null,           // { dataUrl, path, url }
      strip: [],            // ekran görüntüsü şeridi
      closed: [],           // kapatılan sekmeler (Ctrl+Shift+T), kapsam içi yığın
      // Gözlem (browser/observe.js): BU sohbetin ağ istekleri + indirmeleri.
      // Başka sohbetin kayıtları buraya ASLA yazılmaz (partition eşleşmesi).
      net: [],
      netTotal: 0,
      netFailed: 0,
      netDropped: 0,
      netAt: 0,
      dl: [],
      // Bu oturumun çerezleri (panel görünümü). DEĞER taşınmaz — yalnız ad,
      // alan adı ve uzunluk; oturum jetonu ekran görüntüsüne sızmasın.
      ck: [],
    };
    state.scopes.set(k, sc);
    // Ağ/indirme gözlemi kapsam kurulurken bağlanır: sekme açılmasa da o
    // sohbetin oturumundan geçen istekler biriksin (panel sonradan açılır).
    observeEnsure(sc);
    const urls = Array.isArray(saved.tabs)
      ? saved.tabs.map((u) => String(u || '').trim()).filter(Boolean).slice(0, MAX_RESTORE)
      : [];
    if (urls.length) {
      urls.forEach((u) => addTabModel(sc, u));
      const idx = clamp(Number(saved.activeTab) || 0, 0, Math.max(0, sc.tabs.length - 1));
      sc.activeId = sc.tabs[idx] ? sc.tabs[idx].id : null;
    } else {
      const r = addTabModel(sc, newTabUrl()); // kapsamın her zaman bir sekmesi olur (webview tembel)
      sc.activeId = r.ok ? r.tab.id : null;
    }
    return sc;
  }

  // destroyViews — kapsamın webview'lerini kapatır, sekme modellerini (adres/
  // başlık) bırakır. Sohbetten ayrılan ve ajanı çalışmayan kapsamlar böyle
  // boşaltılır; geri dönüldüğünde sayfalar tembelce yeniden kurulur.
  function destroyViews(sc) {
    if (!sc) return;
    for (const t of sc.tabs) {
      clearTimeout(t.findRetry); // bekleyen bul tekrarı ölü webview'e dokunmasın
      detachLoadWaiters(t, false);
      if (!t.view) continue;
      try { t.view.stop(); } catch { /* yoksay */ }
      try { t.view.remove(); } catch { /* yoksay */ }
      t.view = null;
      t.ready = false;
      t.dbgAttached = false;
      t.touchOn = false;
      loadReset(t);
    }
  }

  // keepScopeAlive — ajanı çalışan kapsamların webview'leri korunur (komut
  // ortasında sayfa devrilmesin); diğerleri boşaltılır.
  function keepScopeAlive(key) {
    return !!(state.hooks.isScopeLive && state.hooks.isScopeLive(String(key || '')));
  }

  function syncHosts() {
    const act = activeScope();
    for (const sc of state.scopes.values()) {
      if (!sc.host) continue;
      const on = sc === act;
      sc.host.classList.toggle('on', on);
      if (!on) sc.host.classList.remove('device');
    }
    if (act.host) applyDeviceToTab(activeTab(act));
  }

  // setScope — görünen kapsamı değiştirir (uygulama, aktif sohbet değişince
  // çağırır). Önceki kapsamın webview'leri, ajanı çalışmıyorsa boşaltılır.
  function setScope(key) {
    const k = String(key || '').trim() || 'default';
    if (state.picking && state.pickKey !== k) cancelPicking(); // seçici görünen kapsama bağlıdır
    const prev = state.activeKey ? state.scopes.get(state.activeKey) : null;
    state.activeKey = k;
    const sc = ensureScope(k);
    if (prev && prev !== sc) {
      try { saveSession(prev); } catch { /* yoksay */ }
      if (!keepScopeAlive(prev.key)) destroyViews(prev);
      // D14: seçim önizlemesi sohbete bağlıdır — başka sohbete geçince kapanır.
      hideElementBox();
    }
    if (sc.open) {
      const t = activeTab(sc);
      if (t) ensureTabView(t);
    }
    syncHosts();
    syncScopePanes(sc);
    if (isActiveScope(sc)) {
      renderTabs();
      syncUrlFromView();
      updateTitle();
      updateNav();
      syncDeviceSelect();
      renderDrawer();
    }
    return { ok: true, scope: sc.key, tabs: tabInfos(sc) };
  }

  // dropScope — sohbet silinince kapsamı söker (webview'ler + katman). Kalıcı
  // profil (çerezler) diskte kalır; main süreçten purge edilmesi uygulamaya
  // aittir. hadViews: profil hiç kullanılmadıysa purge gerekmez.
  function dropScope(key) {
    const k = String(key || '').trim();
    const sc = state.scopes.get(k);
    if (!sc) return { ok: true, dropped: false, hadViews: false };
    const hadViews = sc.tabs.some((t) => !!t.view);
    if (state.pickKey === k) cancelPicking();
    destroyViews(sc);
    if (sc.host) { try { sc.host.remove(); } catch { /* yoksay */ } sc.host = null; }
    state.scopes.delete(k);
    if (state.activeKey === k) {
      state.activeKey = '';
      const next = state.scopes.keys().next();
      setScope(next.done ? 'default' : next.value);
    }
    return { ok: true, dropped: true, hadViews };
  }

  // ─────────────────── gözlem (ağ · indirme · çerez) ───────────────────
  //
  // Ağ istekleri/indirmeler/çerezler RENDERER'DA görünmez; main süreçteki
  // gözlem katmanı toplar (browser/observe.js). Kapsam anahtarı partition
  // adıdır. Buradaki yardımcılar o kanalın ince sarmalayıcısıdır.

  function observeAvailable() {
    return !!(window.remona && typeof window.remona.browserObserve === 'function');
  }

  async function observeCall(kind, extra = {}, target = null) {
    if (!observeAvailable()) return { ok: false, error: 'gözlem kanalı yok' };
    const sc = target || activeScope();
    try {
      const res = await window.remona.browserObserve({ partition: sc.partition, kind, ...extra });
      if (res && res.ok !== false && kind === 'network') {
        sc.net = Array.isArray(res.requests) ? res.requests : [];
        sc.netTotal = Number(res.total) || 0;
        sc.netFailed = Number(res.failed) || 0;
        sc.netDropped = Number(res.dropped) || 0;
        sc.netAt = Date.now();
      }
      if (res && res.ok !== false && kind === 'downloads') {
        sc.dl = Array.isArray(res.downloads) ? res.downloads : [];
      }
      return res || { ok: false, error: 'boş yanıt' };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // observeEnsure — kapsamın oturumu için gözlemi kurar (idempotent; main
  // tarafında da öyle). Kapsam kurulurken bir kez çağrılır.
  function observeEnsure(sc) {
    if (!observeAvailable() || !sc) return;
    try {
      Promise.resolve(window.remona.browserObserve({ partition: sc.partition, kind: 'ensure' }))
        .catch(() => {});
    } catch { /* gözlem kurulamazsa tarayıcı yine çalışır */ }
  }

  // scopeByPartition — indirme olayı hangi sohbetin? Olay partition adıyla
  // gelir; eşleşme yoksa (kapsam henüz kurulmamış) olay yok sayılır.
  function scopeByPartition(partition) {
    const p = String(partition || '');
    if (!p) return null;
    for (const sc of state.scopes.values()) if (sc.partition === p) return sc;
    return null;
  }

  // syncScopePanes — kapsama bağlı üç kutu (bul · çekmece · ekran görüntüsü)
  // yalnız o kapsamda açıksa görünür. Sohbet değişince bir önceki oturumun
  // açık kutuları ekranda kalmaz.
  function syncScopePanes(sc) {
    const find = $('#bpFindBar');
    if (find) find.hidden = !sc.findOpen;
    const cons = $('#bpConsoleBox');
    if (cons) cons.hidden = !sc.consoleOpen;
    const btn = $('#bpConsoleBtn');
    if (btn) btn.classList.toggle('on', !!sc.consoleOpen);
    const shotBox = $('#bpShotBox');
    if (shotBox) shotBox.hidden = !sc.shotBoxOpen;
    if (sc.consoleOpen) renderDrawer();
    else syncNetPoll();
    if (sc.shotBoxOpen && sc.shot && $('#bpShotImg')) {
      $('#bpShotImg').src = sc.shot.dataUrl;
      if ($('#bpShotInfo')) $('#bpShotInfo').textContent = sc.shot.url || '';
      renderShotStrip(sc);
    }
  }

  function renderShotStrip(sc) {
    const strip = $('#bpShotStrip');
    if (!strip) return;
    const items = (sc && sc.strip) || [];
    strip.innerHTML = items.length ? items.map((it, idx) => `
      <div class="bw-rec-thumb" data-strip-idx="${idx}" title="${esc(it.title)}">
        <img src="${esc(it.dataUrl)}" alt="Kare ${idx + 1}" />
        <span>Kare ${idx + 1}</span>
      </div>`).join('') : '';
  }

  // ─────────────────────────── sekmeler ───────────────────────────

  function activeTab(sc) {
    sc = sc || activeScope();
    return sc.tabs.find((t) => t.id === sc.activeId) || sc.tabs[0] || null;
  }

  function tabById(sc, id) {
    sc = sc || activeScope();
    return sc.tabs.find((t) => t.id === String(id)) || null;
  }

  // Ajan `tab` parametresi: sekme kimliği (t3), 1 tabanlı sıra (3) ya da boş
  // (kapsamın aktif sekmesi). Bulunamazsa null — çağıran anlaşılır hata üretir.
  function resolveTab(sc, ref) {
    if (ref === undefined || ref === null || ref === '' || String(ref) === 'active') return activeTab(sc);
    const s = String(ref).trim();
    const byId = tabById(sc, s);
    if (byId) return byId;
    const n = Number(s);
    if (Number.isFinite(n) && n >= 1 && n <= sc.tabs.length) return sc.tabs[Math.floor(n) - 1];
    return null;
  }

  function currentUrlOf(t) {
    try {
      return (t && t.view && t.view.getURL && t.view.getURL()) || (t && t.url) || '';
    } catch { return (t && t.url) || ''; }
  }

  function tabInfos(sc) {
    sc = sc || activeScope();
    return sc.tabs.map((t, i) => ({
      id: t.id,
      index: i + 1,
      url: currentUrlOf(t),
      title: t.title || '',
      // Sekme ikonu (dock şeridi de aynı favicon'u gösterir; reMona tab strip).
      fav: /^(data:|https:)/i.test(String(t.fav || '')) ? String(t.fav) : '',
      active: t.id === sc.activeId,
      loading: !!t.loading,
      ready: !!t.ready,
    }));
  }

  // log — sekmenin konsol tamponu. Panel açıkken çizim rAF'a ertelenir:
  // konsol akışı DOM'u mesaj başına yeniden kurmaz. Pencere örtülü/arkadayken
  // Chromium rAF'ı askıya aldığı için zamanlayıcı yedeği vardır (yoksa konsol
  // pencere öne gelene kadar hiç güncellenmiyordu).
  let consoleFrame = 0;
  let consoleFallback = 0;
  function flushConsole() {
    if (!consoleFrame && !consoleFallback) return;
    if (consoleFrame) cancelAnimationFrame(consoleFrame);
    if (consoleFallback) clearTimeout(consoleFallback);
    consoleFrame = 0;
    consoleFallback = 0;
    renderConsole();
  }
  function scheduleConsole() {
    if (consoleFrame || consoleFallback) return;
    consoleFallback = setTimeout(flushConsole, 120);
    consoleFrame = requestAnimationFrame(flushConsole);
  }

  function log(t, level, text) {
    if (!t) return;
    t.logs.push({ seq: (t.logSeq = (t.logSeq || 0) + 1), level, text: String(text).slice(0, 2000), ts: Date.now() });
    if (t.logs.length > MAX_CONSOLE) t.logs.splice(0, t.logs.length - MAX_CONSOLE);
    const sc = scopeOf(t);
    const box = $('#bpConsoleBox');
    if (box && !box.hidden && paneVisible() && isActiveScope(sc) && t.id === sc.activeId && sc.drawer === 'console') {
      scheduleConsole();
    }
  }

  function setStatus(text, cls) {
    const el = $('#bpStatus');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'bp-status' + (cls ? ' ' + cls : '');
  }

  // makeTab — sekme kaydı. `load`: gezinme durum makinesinin TEK kaynağı
  // (bkz. başlıktaki "GEZINME DURUM MAKINESI" notu). `waiters`: bu yüklemeyi
  // bekleyen sözler; did-stop-loading / did-fail-load hepsini çözer.
  function makeTab(sc, url) {
    return {
      id: 't' + (++sc.tabSeq),
      scope: sc,
      url: normalizeUrl(url) || '',
      title: '',
      fav: '',
      view: null,
      ready: false,
      loading: false,
      logs: [],
      logSeq: 0,
      findResult: null,
      findRetry: 0,
      findError: '',
      uaBase: '',
      uaApplied: '',
      touchOn: false,
      dbgAttached: false,
      // Yakınlaştırma sekme başına; son kullanılan değer panel tercihinden gelir.
      zoom: Number(state.cfg.zoomLevel) > 0 ? Number(state.cfg.zoomLevel) : 1,
      load: { state: 'idle', target: '', from: '', startedAt: 0, settledAt: 0, error: '' },
      waiters: [],
    };
  }

  // addTabModel — yalnız kayıt açar; webview tembel kurulur (activate kurar).
  function addTabModel(sc, url, index = -1) {
    if (sc.tabs.length >= MAX_TABS) {
      return { ok: false, error: `sekme sınırı: en çok ${MAX_TABS} sekme açılabilir` };
    }
    const t = makeTab(sc, url);
    if (index >= 0 && index < sc.tabs.length) sc.tabs.splice(index, 0, t);
    else sc.tabs.push(t);
    return { ok: true, tab: t };
  }

  function createTab(sc, url, { activate = true, index = -1 } = {}) {
    const r = addTabModel(sc, url, index);
    if (!r.ok) return r;
    if (activate) activateTab(sc, r.tab.id);
    else { if (isActiveScope(sc)) renderTabs(); saveSession(sc); }
    return r;
  }

  function newTabUrl() {
    return state.cfg.url || DEFAULT_URL;
  }

  function newTab(url, opts = {}) {
    return createTab(activeScope(), url, opts);
  }

  // newTabUser — kullanıcı eliyle açılan sekme: adres çubuğu odaklanır
  // (gerçek tarayıcı davranışı); ajan `tab_open` yolunda odak değişmez.
  function newTabUser(url, opts) {
    const r = newTab(url, opts);
    if (r && r.ok) setTimeout(() => { const i = $('#bpUrl'); if (i) i.focus(); }, 20);
    return r;
  }

  // copyTextLocal — panoya kopyalama: navigator.clipboard (güvenli bağlam)
  // yoksa geçici textarea ile düşülür (Electron'da ikisi de çalışır).
  async function copyTextLocal(text) {
    const s = String(text == null ? '' : text);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(s); return true; }
    } catch { /* aşağıdaki yola düş */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = s;
      ta.style.cssText = 'position:fixed;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return true;
    } catch { return false; }
  }

  function activateTab(sc, id) {
    const t = tabById(sc, id);
    if (!t) return { ok: false, error: 'sekme yok: ' + id };
    if (state.picking && state.pickKey === sc.key) cancelPicking(); // seçici sekme değişince iptal
    sc.activeId = t.id;
    ensureTabView(t);
    if (isActiveScope(sc)) {
      syncTabVisibility(sc);
      applyDeviceToTab(t);
      applyZoom(t);
      renderTabs();
      updateNav();
      updateTitle();
      syncUrlFromView();
      updateSecBadge();
      updateZoomBadge();
      renderDrawer();
      refreshFind(); // bul çubuğu açıksa yeni sekmede yeniden ara
      const ci = $('#bpConsoleTab');
      if (ci) ci.textContent = t.title || t.url || '';
      dockRefresh();
    }
    saveSession(sc);
    return { ok: true, tab: t.id };
  }

  // Yalnız kapsamın aktif sekmesinin webview'i görünür; diğerleri DOM'da kalır
  // (yaşar). Kapsamlar arasında görünürlük syncHosts ile yönetilir.
  function syncTabVisibility(sc) {
    for (const x of sc.tabs) if (x.view) x.view.classList.toggle('on', x.id === sc.activeId);
  }

  function closeTabIn(sc, id) {
    const i = sc.tabs.findIndex((x) => x.id === String(id));
    if (i < 0) return { ok: false, error: 'sekme yok: ' + id };
    const t = sc.tabs[i];
    const wasActive = t.id === sc.activeId;
    if (state.pickTab === t.id && state.pickKey === sc.key) cancelPicking();
    rememberClosed(sc, t); // Ctrl+Shift+T: kapanan sekme geri açılabilir
    clearTimeout(t.findRetry);
    detachLoadWaiters(t, false);
    if (t.view) {
      try { t.view.stop(); } catch { /* yoksay */ }
      try { t.view.remove(); } catch { /* yoksay */ }
      t.view = null;
    }
    sc.tabs.splice(i, 1);
    if (!sc.tabs.length) { // son sekme de kapandıysa boş panel kalmasın
      const r = addTabModel(sc, newTabUrl());
      if (r.ok) { sc.activeId = r.tab.id; activateTab(sc, r.tab.id); }
      return { ok: true, closed: id, tab: r.ok ? r.tab.id : '', tabs: tabInfos(sc) };
    }
    if (wasActive) activateTab(sc, sc.tabs[Math.min(i, sc.tabs.length - 1)].id);
    else { if (isActiveScope(sc)) renderTabs(); saveSession(sc); }
    return { ok: true, closed: id, active: sc.activeId, tabs: tabInfos(sc) };
  }

  function closeTab(id) {
    return closeTabIn(activeScope(), id);
  }

  function cycleTab(dir) {
    const sc = activeScope();
    if (sc.tabs.length < 2) return;
    const i = sc.tabs.findIndex((t) => t.id === sc.activeId);
    const n = (i + dir + sc.tabs.length) % sc.tabs.length;
    activateTab(sc, sc.tabs[n].id);
  }

  function rememberClosed(sc, t) {
    const url = currentUrlOf(t) || t.url;
    if (!url || url === 'about:blank') return;
    sc.closed.push({ url, index: sc.tabs.indexOf(t) });
    if (sc.closed.length > MAX_CLOSED) sc.closed.splice(0, sc.closed.length - MAX_CLOSED);
  }

  function reopenClosed() {
    const sc = activeScope();
    const rec = sc.closed.pop();
    if (!rec) return { ok: false, error: 'yeniden açılacak kapalı sekme yok' };
    const at = clamp(Number(rec.index) >= 0 ? Number(rec.index) : sc.tabs.length, 0, sc.tabs.length);
    const r = addTabModel(sc, rec.url, at);
    if (!r.ok) return r;
    open();
    activateTab(sc, r.tab.id);
    return { ok: true, tab: r.tab.id, url: rec.url, tabs: tabInfos(sc) };
  }

  // saveSession — sekme oturumu SOHBETE yazılır (kapsam içeriği); panel geneli
  // yalnız kapsam dışı tercihleri tutar (K6: varsayılan adres).
  function saveSession(sc) {
    sc = sc || activeScope();
    const a = activeTab(sc);
    const urls = sc.tabs.map((t) => currentUrlOf(t) || t.url)
      .filter((u) => u && u !== 'about:blank')
      .slice(0, MAX_TABS);
    if (sc.key !== 'default' && state.hooks.saveScope) {
      state.hooks.saveScope(sc.key, {
        tabs: urls,
        activeTab: Math.max(0, sc.tabs.findIndex((t) => t.id === sc.activeId)),
        partition: sc.partition,
      });
    }
    if (state.hooks.saveCfg) {
      state.hooks.saveCfg({ url: (a && (currentUrlOf(a) || a.url)) || state.cfg.url || '' });
    }
  }

  // savePanelState — cihaz ve yakınlaştırma OTURUM içeriğidir: sohbete yazılır,
  // böylece sohbete dönüldüğünde ve uygulama yeniden açıldığında geri gelir.
  // Görünürlük (panel açık mı) BİLEREK yazılmaz — o oturumluk bellektir.
  function savePanelState(sc) {
    sc = sc || activeScope();
    if (sc.key === 'default' || !state.hooks.saveScope) return;
    state.hooks.saveScope(sc.key, {
      panel: {
        device: sc.device.id || 'desktop',
        deviceWidth: Number(sc.device.width) || 0,
        deviceHeight: Number(sc.device.height) || 0,
        deviceUA: sc.device.ua || '',
        zoom: Number(sc.zoom) > 0 ? Number(sc.zoom) : 1,
      },
    });
  }

  // ─────────────────────────── panel görünürlüğü ───────────────────────────
  //
  // Dock varsa görünürlüğün sahibi odur (app.js → RemonaSideDock): buradan
  // `enter`/`leave` çağrılır, panel `hidden` bayrağı doğrudan yazılmaz. Dock
  // yoksa (izole test/önizleme) eski davranış korunur.

  function enterPane() {
    const d = window.RemonaSideDock;
    if (d && d.enter) { d.enter('browser'); return; }
    const p = $('#browserPanel');
    if (p) p.hidden = false;
    const s = $('#browserSplit');
    if (s) s.hidden = false;
  }

  function leavePane() {
    const d = window.RemonaSideDock;
    if (d && d.leave) { d.leave('browser'); return; }
    const p = $('#browserPanel');
    if (p) p.hidden = true;
    const s = $('#browserSplit');
    if (s) s.hidden = true;
  }

  // paneVisible — tarayıcı sekmesi gerçekten ekranda mı (dock görünür + aktif
  // sekme tarayıcı). `sc.open` "bu oturumda panel sekmesi açık" demektir.
  function paneVisible() {
    const d = window.RemonaSideDock;
    return d && typeof d.isActive === 'function' ? d.isActive('browser') : true;
  }

  // dockRefresh — rail etiketi (aktif sayfa başlığı) ve sayfa sayısı değiştiğinde
  // dock'a haber ver (app.js → sidedock.js: tabs() + isOpen()).
  function dockRefresh() {
    if (window.RemonaSideDock && window.RemonaSideDock.refresh) window.RemonaSideDock.refresh();
  }

  // ─────────────────── gezinme durum makinesi ───────────────────
  //
  // Sözleşme: t.load tek doğruluk kaynağıdır; bekleme sözleri (waiters) yükleme
  // oturduğunda, başarısız olduğunda ya da adres değiştiğinde çözülür.

  function loadReset(t) {
    t.load = { state: 'idle', target: '', from: '', startedAt: 0, settledAt: 0, error: '' };
    t.loading = false;
  }

  function isBusy(t) {
    const s = t && t.load ? t.load.state : 'idle';
    return !!(t && (t.loading || s === 'queued' || s === 'loading'));
  }

  function flushWaiters(t, ok) {
    const list = t.waiters;
    if (!list.length) return;
    t.waiters = [];
    for (const w of list) { clearInterval(w.tick); clearTimeout(w.timer); w.resolve(ok); }
  }

  // detachLoadWaiters — webview ölürken bekleyen sözler asılı kalmasın.
  function detachLoadWaiters(t, ok) {
    if (!t) return;
    loadReset(t);
    flushWaiters(t, ok);
  }

  // beginLoad — hedefi işaretler ve yüklemeyi başlatır. Çağıran, önce süren
  // yüklemeyi beklemekle yükümlüdür (waitUntilIdle).
  function beginLoad(t, url, from) {
    const v = t.view;
    if (!v) return false;
    t.load = { state: 'queued', target: url, from: from || '', startedAt: Date.now(), settledAt: 0, error: '' };
    t.url = url;
    t.title = '';
    try {
      const p = v.loadURL(url);
      if (p && typeof p.catch === 'function') {
        p.catch((e) => {
          t.load.error = String((e && e.message) || e);
          t.load.state = 'failed';
          t.load.settledAt = Date.now();
          t.loading = false;
          log(t, 'error', 'yükleme: ' + t.load.error);
          flushWaiters(t, false);
        });
      }
    } catch (e) {
      t.load.error = String((e && e.message) || e);
      t.load.state = 'failed';
      t.load.settledAt = Date.now();
      t.loading = false;
      log(t, 'error', t.load.error);
      return false;
    }
    return true;
  }

  // waitForLoad — yükleme oturana (ya da zaman aşımına) kadar bekler.
  // Zaman aşımı BAŞARISIZDIR: asılı kalan bir yükleme "tamam" sayılmaz.
  function waitForLoad(t, timeoutMs) {
    const ms = clamp(Number(timeoutMs) || 15000, 1000, 60000);
    const st = t && t.load ? t.load.state : 'idle';
    if (st === 'settled') return Promise.resolve(true);
    if (st === 'failed' || st === 'idle') return Promise.resolve(false);
    return new Promise((resolve) => {
      const w = { resolve, tick: 0, timer: 0 };
      w.timer = setTimeout(() => {
        const i = t.waiters.indexOf(w);
        if (i >= 0) t.waiters.splice(i, 1);
        clearInterval(w.tick);
        resolve(false);
      }, ms);
      // Bazı webview'lerde did-stop-loading gelmez: adres değişimi ve "yükleme
      // sürüyor mu" yoklaması güvenlik ağıdır.
      w.tick = setInterval(() => {
        const L = t.load;
        const cur = currentUrlOf(t);
        if (L.state === 'settled' || L.state === 'failed') return;
        if (L.from && cur && cur !== L.from && cur !== 'about:blank') {
          L.state = 'settled';
          L.settledAt = Date.now();
          flushWaiters(t, true);
          return;
        }
        // istek 1.5 sn içinde yüklemeye dönüşmediyse (aynı adres/önbellek) bırak
        if (!t.loading && L.startedAt && Date.now() - L.startedAt > 1500) {
          L.state = 'settled';
          L.settledAt = Date.now();
          flushWaiters(t, true);
        }
      }, 120);
      t.waiters.push(w);
    });
  }

  function waitUntilIdle(t, timeoutMs) {
    if (!isBusy(t)) return Promise.resolve(true);
    return waitForLoad(t, timeoutMs).then(() => (isBusy(t) ? waitForLoad(t, timeoutMs) : true));
  }

  // Sayfanın kendi URL'i değişene kadar bekle (yönlendirmeler de yakalanır).
  async function waitUrlChanged(t, prev, timeoutMs) {
    const deadline = Date.now() + clamp(Number(timeoutMs) || 8000, 1000, 20000);
    for (;;) {
      const cur = currentUrlOf(t);
      if (cur && cur !== prev && cur !== 'about:blank') return true;
      if (Date.now() > deadline) return false;
      await sleep(120);
    }
  }

  function waitReady(t, timeoutMs = 10000) {
    if (!t) return Promise.resolve(false);
    if (t.ready && t.view) return Promise.resolve(true);
    return new Promise((resolve) => {
      const v = ensureTabView(t);
      if (!v) return resolve(false);
      const cleanup = () => { clearTimeout(timer); v.removeEventListener('dom-ready', on); };
      const timer = setTimeout(() => { cleanup(); resolve(false); }, timeoutMs);
      const on = () => { cleanup(); resolve(true); };
      v.addEventListener('dom-ready', on);
    });
  }

  // navigateTo — gezinmeyi başlatır ve sayfa gerçekten gezinene kadar bekler
  // (ajan eylemleri; sonuç ancak adres oturunca döner).
  async function navigateTo(t, raw, timeoutMs) {
    const target = normalizeUrl(raw);
    if (!target) return { ok: false, error: 'adres boş' };
    if (!(await waitReady(t))) return { ok: false, error: 'sayfa hazır değil (yükleniyor)' };
    const from = currentUrlOf(t) || '';
    // Aynı adres zaten yükleniyorsa yeniden başlatma: uçuştaki isteği iptal
    // etmek geçmiş girdisini düşürür ve "geri" boşa düşer.
    if (target === from && isBusy(t)) {
      await waitForLoad(t, timeoutMs);
      return { ok: true, tab: t.id, url: currentUrlOf(t) || target, title: t.title, failed: false };
    }
    await waitUntilIdle(t, timeoutMs); // önce süren yükleme bitsin
    beginLoad(t, target, from);
    await waitForLoad(t, timeoutMs);
    // Gizli/arka plandaki sekmede gezinme gecikebilir: adres değişene kadar bekle.
    if (from && from !== target && !t.load.error) {
      await waitUrlChanged(t, from, Math.min(Number(timeoutMs) || 15000, 20000));
    }
    t.load.state = t.load.error ? 'failed' : 'settled';
    return {
      ok: true,
      tab: t.id,
      url: currentUrlOf(t) || target,
      title: t.title,
      failed: !!t.load.error,
    };
  }

  // loadUrlInTab — kullanıcı/uygulama yolundan gezinme (beklemez; arayüz hemen
  // tepki verir, durum olaylarla güncellenir).
  function loadUrlInTab(t, raw) {
    const url = normalizeUrl(raw);
    if (!url) return { ok: false, error: 'adres boş ya da desteklenmiyor' };
    const v = ensureTabView(t);
    if (!v) return { ok: false, error: 'panel yok' };
    const sc = scopeOf(t);
    urlDirty = false;
    t.url = url;
    t.title = '';
    if (isActiveScope(sc) && t.id === sc.activeId) {
      const inp = $('#bpUrl');
      if (inp) inp.value = url;
      setStatus('yükleniyor…');
    }
    if (isActiveScope(sc)) renderTabs();
    // Gerçek (sayfadaki) adres: `t.url` az önce hedefe ayarlandı, bu yüzden
    // currentUrlOf webview'den okur. beginLoad bunu "from" olarak saklar.
    const from = currentUrlOf(t) || '';
    // webview DOM'a bağlanıp dom-ready demeden loadURL çağrılamaz (Electron):
    // panel ilk açıldığı anda gelen gezinme istekleri burada bekletilir.
    // NOT: burada durum YAZILMAZ — yalnız hedef işaretlenir; gerçek yükleme
    // beginLoad ile başlar (yoksa isBusy "yükleniyor" der, ama iş yoktur).
    t.load.target = url;
    t.load.error = '';
    const go = async () => {
      if (t.load.target !== url) return;   // yerini yeni bir hedef aldı
      await waitUntilIdle(t);              // önce süren yükleme bitsin
      if (t.load.target !== url) return;
      beginLoad(t, url, from);
    };
    const fail = (e) => {
      loadReset(t);
      if (isActiveScope(sc) && t.id === sc.activeId) setStatus('yüklenemedi', 'err');
      log(t, 'error', String((e && e.message) || e));
    };
    if (t.ready && t.view) go().catch(fail);
    else waitReady(t).then((ok) => (ok ? go() : loadReset(t))).catch(fail);
    return { ok: true, url, tab: t.id };
  }

  function loadUrl(raw) { // genel API: kapsamın aktif sekmesinde aç
    const sc = activeScope();
    const t = activeTab(sc) || (createTab(sc, newTabUrl(), { activate: true }).tab || null);
    if (!t) return { ok: false, error: 'panel yok' };
    return loadUrlInTab(t, raw);
  }

  function onTabUrlChanged(t) {
    const sc = scopeOf(t);
    if (isActiveScope(sc) && t.id === sc.activeId) { syncUrlFromView(); updateSecBadge(); dockRefresh(); }
    if (isActiveScope(sc)) renderTabs();
  }

  // Adres çubuğu aktif sekmeyi yansıtır; kullanıcı YAZARKEN üzerine yazılmaz
  // (odak kontrolü yetmez: panel açılınca çubuk odaklı olduğu için gezinme
  // sonrası adres güncellenmiyordu — kirli bayrağı kullanılır).
  function syncUrlFromView() {
    const inp = $('#bpUrl');
    const u = currentUrlOf(activeTab());
    if (inp && u && u !== 'about:blank' && !urlDirty) inp.value = u;
    updateSecBadge();
  }

  // ─────────────────── görünüm (cihaz / masaüstü ölçü) ───────────────────
  // Görünüm iki katmanlı yaşar: sohbetin kendi kaydı (sc.device) VE pencere
  // varsayılanı (cfg.device, diske yazılır). Bir sohbette iPhone seçmek
  // başka sohbetin sayfasını mobil çerçeveye ALMAZ ve UA değişimi yüzünden o
  // sayfaları YENİDEN YÜKLEMEZ; ama hiç seçim yapılmamış yeni sohbet
  // kullanıcının son seçtiği ölçüyle açılır (tohum: deviceSeed).

  function deviceSpec(sc) {
    sc = sc || activeScope();
    const d = (sc && sc.device) || {};
    const id = DEVICES[d.id] ? d.id : 'desktop';
    const base = DEVICES[id] || DEVICES.desktop;
    const w = Number(d.width) || base.w;
    const h = Number(d.height) || base.h;
    // 'desktop' ölçüsüzdür (panelin tamamı); 'custom' kullanıcının w/h'siyle
    // yaşar ve ikisi de 0 ise çerçeve açılmaz.
    const on = w > 0 && h > 0;
    return { id, label: base.label, w, h, ua: d.ua || base.ua || '', on };
  }

  function applyDeviceToTab(t) {
    const sc = t ? scopeOf(t) : null;
    const d = deviceSpec(sc);
    const host = (t && sc === activeScope()) ? sc.host : null;
    if (host) {
      host.classList.toggle('device', d.on);
      if (d.on) {
        // Çerçeve kendi ölçüsünde durur; panelde sığmıyorsa ORANLA küçülür ve
        // zoom'a çarpan olarak yazılır (sayfa yine tam d.w CSS px'te dizilir).
        // Panel kapalıyken (host.layout yok) küçültme YAPILMAZ: yanlış ölçek
        // yazılır ve panel açılınca çerçeve kırpılı kalırdı.
        const laid = host.clientWidth > 0 && host.clientHeight > 0;
        const fit = laid
          ? fitFrame(d.w, d.h, host.clientWidth - 12, host.clientHeight - 14)
          : { w: d.w, h: d.h, scale: 1, fits: true };
        host.style.setProperty('--dev-w', fit.w + 'px');
        host.style.setProperty('--dev-h', fit.h + 'px');
        host.style.setProperty('--dev-scale', String(fit.scale));
        host.setAttribute('data-dev', `${d.label} · ${d.w}×${d.h}`
          + (fit.fits ? '' : ` · %${Math.round(fit.scale * 100)}`));
      } else {
        host.removeAttribute('data-dev');
        host.style.removeProperty('--dev-scale');
      }
    }
    const v = t && t.view;
    if (!v) return;
    // Sığdırma oranı sekmeye yazılır: zoom uygulaması bunu kullanır, böylece
    // "yakınlaştır" komutu çerçeveyi bozmaz. host yoksa (arka kapsam) 1.
    t.fitScale = d.on ? (parseFloat(host && host.style.getPropertyValue('--dev-scale')) || 1) : 1;
    v.classList.toggle('mobile', !!d.ua);
    // UA: yalnız değiştiğinde uygula (setUserAgent sonraki isteklerde geçerli).
    try {
      if (d.ua) {
        if (!t.uaBase) t.uaBase = v.getUserAgent() || '';
        if (t.uaApplied !== d.ua) { v.setUserAgent(d.ua); t.uaApplied = d.ua; }
      } else if (t.uaApplied) {
        if (t.uaBase) v.setUserAgent(t.uaBase);
        t.uaApplied = '';
      }
    } catch { /* UA desteklenmiyorsa yoksay */ }
    setTouch(t, !!d.ua);
    applyZoom(t);
  }

  // Dokunmatik emülasyon (CDP): webview.debugger varsa açılır; yoksa sessizce
  // atlanır — boyut + UA zaten mobil görünümü verir.
  async function setTouch(t, on) {
    const v = t && t.view;
    if (!v || !v.debugger || typeof v.debugger.attach !== 'function') return;
    if (t.touchOn === on) return;
    try {
      if (on) {
        if (!t.dbgAttached) {
          try { v.debugger.attach('1.3'); } catch { /* zaten bağlı olabilir */ }
          t.dbgAttached = true;
        }
        await v.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await v.debugger.sendCommand('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
      } else {
        try { await v.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: false }); } catch { /* yoksay */ }
        try { await v.debugger.sendCommand('Emulation.setEmitTouchEventsForMouse', { enabled: false }); } catch { /* yoksay */ }
        if (t.dbgAttached) { try { v.debugger.detach(); } catch { /* yoksay */ } t.dbgAttached = false; }
      }
      t.touchOn = on;
    } catch { /* CDP yoksa yoksay */ }
  }

  // Görünüm değişimi YALNIZ hedef kapsamın sekmelerine uygulanır: "bir sohbette
  // iPhone seçtim, diğerleri yeniden yüklendi" hatasının kaynağı tüm kapsamlara
  // uygulayan çağrıydı.
  //
  // Pencere düzeyi görünüm VARSAYILANI: panelden seçilen ölçü cfg'ye yazılır,
  // böylece uygulama her açılışta ve her yeni sohbette aynı ölçüde başlar
  // ("ilk açıldığında hangi ekran boyutunda açılsın"). Hazır ön ayarların
  // ölçüsü/UA'sı DEVICES'te yaşar (tek doğruluk kaynağı), bu yüzden cfg yalnız
  // HANGİ ön ayarın seçildiğini tutar; ölçüyü yalnız 'custom' için saklar
  // ('desktop' ölçüsüzdür: ölçü taşırsa panele çerçeve açılır ve "panelin
  // tamamı" sözleşmesi bozulur).
  function rememberDevice(spec) {
    const d = spec || {};
    const id = DEVICES[d.id] ? d.id : 'desktop';
    const custom = id === 'custom';
    const patch = {
      device: id,
      deviceWidth: custom ? (Math.round(Number(d.w) || 0) || 0) : 0,
      deviceHeight: custom ? (Math.round(Number(d.h) || 0) || 0) : 0,
      deviceUA: '',
    };
    state.cfg = { ...state.cfg, ...patch };
    if (state.hooks.saveCfg) state.hooks.saveCfg(patch);
    return patch;
  }

  function setDevice(id, { width, height, ua, reload = true, chat = '', remember = true } = {}) {
    const sc = chat ? ensureScope(String(chat)) : activeScope();
    // Bilinmeyen ad MASAÜSTÜ'ne düşer (eskiden iPhone'a düşüyordu: yanlış UA,
    // yanlış dokunma, şaşırtıcı yenileme). 'off'/'none' de masaüstüdür.
    const preset = DEVICES[id] ? id : 'desktop';
    const before = deviceSpec(sc);
    sc.device = { id: preset, width: Number(width) || 0, height: Number(height) || 0, ua: ua || '' };
    const after = deviceSpec(sc);
    for (const t of sc.tabs) applyDeviceToTab(t);
    // UA değiştiyse sayfaları tazele: sunucu tarafı mobil algısı ancak yeni
    // istekle oluşur. Yüklemesi sülen sekme karışmaz (uçuştaki istek iptal
    // edilmesin); sonraki gezinmede yeni UA geçerli olur.
    let reloaded = 0;
    if (reload && after.ua !== before.ua) {
      for (const t of sc.tabs) {
        if (!t.view || !t.ready || isBusy(t)) continue;
        try { t.view.reload(); reloaded += 1; } catch { /* yoksay */ }
      }
    }
    savePanelState(sc);
    // Kullanıcının panelden seçtiği ölçü kalıcılaşır (bir sonraki açılış ve yeni
    // sohbetler bu ölçüde başlar). AJAN komutu bu yolu remember:false ile
    // kapatır: responsive ölçüm yapan bir ajan, kullanıcının kalıcı görünümünü
    // değiştirmemeli (K6 — ajan eylemi pencere tercihi değildir).
    if (remember) rememberDevice(after);
    if (isActiveScope(sc)) syncDeviceSelect();
    // Sığdırma oranı ajana da bildirilir: 1280'lik çerçeve 700px panele
    // sığmadığında `fit` < 1 döner ve ajan bunu arayanın istediği 1280 değil,
    // ekrana sığan küçültme olarak okumalı.
    const host = isActiveScope(sc) ? sc.host : null;
    const laid = !!(host && host.clientWidth > 0 && host.clientHeight > 0);
    const fit = after.on && laid
      ? fitFrame(after.w, after.h, host.clientWidth - 12, host.clientHeight - 14)
      : { scale: 1, fits: true };
    return {
      ok: true, scope: sc.key, device: after.id, label: after.label,
      width: after.w, height: after.h, mobile: !!after.ua, framed: after.on,
      fit: fit.scale, fits: fit.fits, ua: after.ua, reloadedPages: reloaded,
    };
  }

  // Görünüm menüsü + özel ölçü girişleri, oturumun gerçek durumuna göre.
  function syncDeviceSelect() {
    const sel = $('#bpDevice');
    const d = deviceSpec();
    if (sel) {
      sel.value = DEVICES[d.id] ? d.id : 'desktop';
      sel.classList.toggle('on', d.on);
      sel.title = d.on
        ? `Görünüm: ${d.label} ${d.w}×${d.h}` + (d.ua ? ' (UA + dokunma)' : ' (masaüstü UA)')
        : 'Görünüm: panelin tamamı (responsive kırılma noktası panel genişliği)';
    }
    // Özel ölçü satırı yalnız 'custom' seçiliyken görünür; alanlara o anki ölçü yazılır.
    const box = $('#bpSize');
    if (box) {
      box.hidden = d.id !== 'custom';
      if (d.id === 'custom') {
        const wi = $('#bpW'); const hi = $('#bpH');
        if (wi && document.activeElement !== wi) wi.value = d.w || 1280;
        if (hi && document.activeElement !== hi) hi.value = d.h || 800;
      }
    }
    const host = activeScope().host;
    if (host) host.classList.toggle('device', d.on);
    updateZoomBadge();
  }

  // Özel ölçü: menüden 'custom' seçilince alanlar açılır, değer (Enter ya da
  // odak kaybı) geçerli kılınır. Ölçü 240–3840 × 240–2160 arasına sıkıştırılır.
  function applyCustomSize() {
    const wi = $('#bpW'); const hi = $('#bpH');
    const w = clamp(Math.round(Number(wi && wi.value) || 1280), 240, 3840);
    const h = clamp(Math.round(Number(hi && hi.value) || 800), 240, 2160);
    if (wi) wi.value = w;
    if (hi) hi.value = h;
    setDevice('custom', { width: w, height: h, reload: false });
    if (paneVisible()) setStatus(`görünüm: Özel ${w}×${h}`);
  }

  // ─────────────────── yakınlaştırma (sekme başına) ───────────────────
  //
  // Zoom sekme başına tutulur (t.zoom); son kullanılan değer OTURUMA yazılır
  // (sc.zoom) ve o oturumun yeni sekmeleri o değerle başlar.
  //
  // GÖRÜNÜM ÇERÇEVESİYLE BİRLİKTE: çerçevede webview ekranda fit.w kadar
  // geniş durur, misafir sayfa ise d.w CSS pikselinde dizilmelidir. WebContents
  // zoom'u (fit.w / d.w) oranı bu iki değeri birbirine bağlar:
  //   görünür genişlik / zoom = (d.w × fit) / (fit × kullanıcıZoom) = d.w / kullanıcıZoom
  // Yani çerçeve %100'de tam d.w, kullanıcı %150'de d.w/1.5 = d.w'e ölçekli.

  function zoomOf(t) {
    if (t && Number(t.zoom) > 0) return Number(t.zoom);
    const sc = t ? scopeOf(t) : activeScope();
    const last = Number(sc && sc.zoom);
    return last > 0 ? last : 1;
  }

  // WebContents'e yazılacak GERÇEK zoom = kullanıcı zoomu × sığdırma oranı.
  function effectiveZoom(t) {
    const fit = t && Number(t.fitScale) > 0 ? Number(t.fitScale) : 1;
    return clamp(Math.round(zoomOf(t) * fit * 1000) / 1000, FIT_MIN, ZOOM_MAX);
  }

  function applyZoom(t) {
    const v = t && t.view;
    if (!v || typeof v.setZoomFactor !== 'function') return;
    try { v.setZoomFactor(effectiveZoom(t)); } catch { /* yoksay */ }
  }

  function setZoom(t, factor, { remember = true } = {}) {
    if (!t) return { ok: false, error: 'sekme yok' };
    const sc = scopeOf(t);
    const f = clamp(Math.round(Number(factor) * 1000) / 1000 || 1, ZOOM_MIN, ZOOM_MAX);
    t.zoom = f;
    applyZoom(t);
    if (remember) { sc.zoom = f; savePanelState(sc); }
    if (isActiveScope(sc) && t.id === sc.activeId) updateZoomBadge();
    return { ok: true, scope: sc.key, tab: t.id, zoom: f, percent: Math.round(f * 100) };
  }

  function zoomStep(dir) {
    const t = activeTab();
    if (!t) return;
    const cur = zoomOf(t);
    let next = cur;
    if (dir === 0) next = 1;
    else if (dir > 0) next = ZOOM_STEPS.find((z) => z > cur + 0.001) || ZOOM_STEPS[ZOOM_STEPS.length - 1];
    else next = ZOOM_STEPS.slice().reverse().find((z) => z < cur - 0.001) || ZOOM_STEPS[0];
    if (Math.abs(next - cur) < 0.001) return;
    setZoom(t, next);
    if (paneVisible()) setStatus(`yakınlaştırma: ${Math.round(next * 100)}%`);
  }

  // ─────────────────── sayfada bul (Ctrl+F) ───────────────────
  //
  // webview.findInPage ile arama; eşleşme sayısı 'found-in-page' olayından
  // gelir. İlk çağrı yeni arama başlatır (findNext:false), sonrakiler aynı
  // aramada ilerler. Bul çubuğunun açıklığı ve arama oturumu KAPSAM başına
  // (sc.findOpen/sc.findStarted): A sohbetinde açık bul çubuğu B'de görünmez.

  function findBarOpen() {
    return activeScope().findOpen === true;
  }

  function openFind() {
    const sc = activeScope();
    if (!sc.open) open();
    sc.findOpen = true;
    const bar = $('#bpFindBar');
    if (!bar) return;
    bar.hidden = false;
    const inp = $('#bpFindInput');
    if (inp) {
      inp.focus();
      if (inp.select) inp.select();
      if (inp.value) { sc.findStarted = false; runFind(1); }
    }
  }

  function closeFind() {
    const sc = activeScope();
    sc.findOpen = false;
    const t = activeTab();
    const v = t && t.view;
    if (v && typeof v.stopFindInPage === 'function') {
      try { v.stopFindInPage('clearSelection'); } catch { /* yoksay */ }
    }
    const bar = $('#bpFindBar');
    if (bar) bar.hidden = true;
    const c = $('#bpFindCount');
    if (c) c.textContent = '0/0';
    sc.findStarted = false;
  }

  function runFind(dir) {
    const inp = $('#bpFindInput');
    const t = activeTab();
    const v = t && t.view;
    if (!inp || !v || typeof v.findInPage !== 'function') return;
    const sc = activeScope();
    const q = String(inp.value || '');
    const count = $('#bpFindCount');
    if (!q) {
      sc.findStarted = false;
      if (count) count.textContent = '0/0';
      try { v.stopFindInPage('clearSelection'); } catch { /* yoksay */ }
      return;
    }
    try {
      t.findCalls = (t.findCalls || 0) + 1;
      v.findInPage(q, { forward: dir >= 0, findNext: sc.findStarted });
      sc.findStarted = true;
      // Emniyet: bazı Electron/Chromium sürümlerinde ilk çağrı sonuç üretmez.
      // Kısa süre içinde 'found-in-page' gelmezse aynı arama tekrarlanır.
      const reqAt = Date.now();
      clearTimeout(t.findRetry);
      t.findRetry = setTimeout(() => {
        if (t.findResult && t.findResult.ts >= reqAt) return; // sonuç geldi
        try {
          v.findInPage(q, { forward: dir >= 0, findNext: true });
          t.findRetried = (t.findRetried || 0) + 1;
        } catch { /* yoksay */ }
      }, 500);
    } catch (e) {
      t.findError = String((e && e.message) || e);
      if (count) count.textContent = '—';
    }
  }

  // Sayfa yüklendiğinde / sekme değiştiğinde açık bul çubuğu yeni sayfada
  // yeniden arar (gerçek tarayıcı davranışı).
  function refreshFind() {
    if (!findBarOpen()) return;
    const inp = $('#bpFindInput');
    if (!inp || !inp.value) return;
    activeScope().findStarted = false;
    runFind(1);
  }

  // ─────────────────────────── webview ───────────────────────────

  function ensureTabView(t) {
    if (!t) return null;
    if (t.view && t.view.isConnected) return t.view;
    const sc = scopeOf(t);
    const host = scopeHost(sc);
    if (!host) return null;
    const v = document.createElement('webview');
    v.className = 'bp-view';
    v.setAttribute('partition', sc.partition); // sohbete özel kalıcı profil
    v.setAttribute('allowpopups', 'false');
    // Arka plandaki sekme ajan için çalışmaya devam etsin (zamanlayıcı kısma yok).
    v.setAttribute('webpreferences', 'backgroundThrottling=no');
    t.view = v;

    const visible = () => isActiveScope(sc);
    const isShown = () => visible() && t.id === sc.activeId;

    v.addEventListener('dom-ready', () => {
      t.ready = true;
      if (isShown()) setStatus('hazır', 'ok');
      updateNav();
      applyDeviceToTab(t);
      applyZoom(t);
      if (isShown()) { updateSecBadge(); updateZoomBadge(); refreshFind(); }
    });
    v.addEventListener('did-start-loading', () => {
      t.loading = true;
      t.load.state = 'loading';       // 'queued' → gerçekten yükleniyor
      if (isShown()) { setStatus('yükleniyor…'); updateNav(); setLinkStatus(''); }
      if (visible()) renderTabs();
    });
    v.addEventListener('did-stop-loading', () => {
      t.loading = false;
      t.load.state = t.load.error ? 'failed' : 'settled';
      t.load.settledAt = Date.now();
      flushWaiters(t, !t.load.error);
      if (isShown()) {
        setStatus(t.load.error ? 'yüklenemedi' : 'hazır', t.load.error ? 'err' : 'ok');
        updateNav();
        syncUrlFromView();
        updateSecBadge();
        refreshFind();
        if (state.hooks.onNavigate) state.hooks.onNavigate(currentUrlOf(t));
      }
      if (visible()) renderTabs();
      saveSession(sc);
    });
    v.addEventListener('did-navigate', (e) => {
      t.url = (e && e.url) || t.url;
      t.load.target = '';
      onTabUrlChanged(t);
    });
    v.addEventListener('did-navigate-in-page', (e) => {
      if (e && e.isMainFrame === false) return;
      t.url = (e && e.url) || t.url;
      t.load.target = '';
      onTabUrlChanged(t);
    });
    v.addEventListener('page-title-updated', (e) => {
      t.title = (e && e.title) || '';
      if (isShown()) {
        updateTitle();
        dockRefresh();
        const ci = $('#bpConsoleTab');
        if (ci) ci.textContent = t.title || t.url || '';
      }
      if (visible()) renderTabs();
    });
    v.addEventListener('page-favicon-updated', (e) => {
      const list = (e && e.favicons) || [];
      t.fav = list[0] || '';
      if (visible()) renderTabs();
    });
    // Sayfada bul: eşleşme sayacı ("3/17" — aktif sıra/toplam).
    v.addEventListener('found-in-page', (e) => {
      const res = (e && e.result) || {};
      // Sonuç sekmede saklanır: sayaç görünür sekmede güncellenir, tanılama
      // (status().findResult) her durumda okunabilir.
      t.findResult = {
        matches: Number(res.matches) || 0,
        ordinal: Number(res.activeMatchOrdinal) || 0,
        ts: Date.now(),
      };
      if (isShown()) {
        const c = $('#bpFindCount');
        if (c) c.textContent = t.findResult.matches ? (t.findResult.ordinal + '/' + t.findResult.matches) : '0/0';
      }
    });
    // Fare bir bağlantı üzerindeyken hedef adres durum satırında gösterilir.
    v.addEventListener('update-target-url', (e) => {
      if (isShown()) setLinkStatus((e && e.url) || '');
    });
    v.addEventListener('did-fail-load', (e) => {
      if (e && (e.errorCode === -3 || e.isMainFrame === false)) return; // -3: kullanıcı/üst gezinme iptali
      t.load.error = String((e && (e.errorDescription || e.errorCode)) || 'yükleme hatası');
      t.load.state = 'failed';
      t.load.settledAt = Date.now();
      t.loading = false;
      flushWaiters(t, false);
      if (isShown()) setStatus('yüklenemedi: ' + t.load.error, 'err');
      log(t, 'error', `yükleme hatası ${(e && e.errorCode) || ''}: ${t.load.error} ${(e && e.validatedURL) || ''}`);
    });
    // Sayfa konsolu → sekmenin konsol bölmesi (geliştirici için).
    v.addEventListener('console-message', (e) => {
      const level = String((e && e.level) || 'info');
      const text = String((e && (e.message !== undefined ? e.message : e)) || '');
      log(t, level, text + (e && e.sourceId ? `  (${String(e.sourceId).split('/').pop()}:${e.lineNumber || 0})` : ''));
    });
    // target=_blank / window.open: kapsamın yeni sekmesinde aç (kullanıcı akışı bozulmasın).
    v.addEventListener('new-window', (e) => {
      if (e && e.url) createTab(sc, e.url, { activate: true });
    });

    host.appendChild(v);
    v.classList.toggle('on', t.id === sc.activeId);
    // Yeni sekme: adres yoksa varsayılana/hatırlanana git.
    const src = t.url || newTabUrl();
    t.url = src;
    t.load = { state: 'queued', target: src, from: '', startedAt: Date.now(), settledAt: 0, error: '' };
    v.setAttribute('src', src);
    return v;
  }

  // ─────────────────────────── panel UI ───────────────────────────

  function updateSecBadge() {
    const btn = $('#bpSec');
    if (!btn) return;
    const u = currentUrlOf(activeTab()) || '';
    let cls = '';
    let icon = 'globe';
    let title = 'Bağlantı bilgisi';
    if (/^https:/i.test(u)) {
      cls = 'secure'; icon = 'lock'; title = 'Güvenli bağlantı (https)';
    } else if (/^http:/i.test(u)) {
      const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|[\w.-]+\.local)(:\d+)?(\/|$)/i.test(u);
      if (local) { icon = 'globe'; title = 'Yerel geliştirme sunucusu (http)'; }
      else { cls = 'insecure'; icon = 'warn'; title = 'Şifresiz bağlantı — bu sayfayla veri alışverişi açık gider'; }
    } else if (/^file:/i.test(u)) {
      icon = 'file'; title = 'Yerel dosya';
    } else if (!u) {
      title = 'Sayfa yok';
    }
    btn.className = 'bp-sec' + (cls ? ' ' + cls : '');
    btn.innerHTML = ICON(icon, 12);
    btn.title = u ? title + ' · adresi kopyalamak için tıkla\n' + u : title;
  }

  function updateZoomBadge() {
    const el = $('#bpZoom');
    if (!el) return;
    const t = activeTab();
    const pct = Math.round(zoomOf(t) * 100);
    const fit = t && Number(t.fitScale) > 0 ? Number(t.fitScale) : 1;
    // Çerçeve sığdırılmışsa rozet GERÇEK ölçeği gösterir (fit × kullanıcı zoom).
    const shown = Math.round(zoomOf(t) * fit * 100);
    el.hidden = shown === 100;
    el.textContent = shown + '%';
    el.title = fit < 0.999
      ? `görünüm panele sığdırıldı (%${Math.round(fit * 100)}) · yakınlaştırma ${pct}%`
      : `yakınlaştırma ${pct}%`;
  }

  function setLinkStatus(url) {
    const el = $('#bpLink');
    if (!el) return;
    const u = String(url || '');
    el.hidden = !u;
    el.textContent = u;
    el.title = u;
  }

  function updateTitle() {
    const t = activeTab();
    const el = $('#bpTitle');
    if (!el) return;
    el.textContent = (t && t.title) || '—';
    el.title = (t && (t.title || t.url)) || '';
  }

  function updateNav() {
    const t = activeTab();
    const v = t && t.view;
    // canGoBack/canGoForward dom-ready'den önce çağrılırsa Electron hata atar;
    // ilk did-start-loading dom-ready'den önce gelebildiği için korunur.
    let back = false;
    let fwd = false;
    try {
      back = !!(v && v.canGoBack && v.canGoBack());
      fwd = !!(v && v.canGoForward && v.canGoForward());
    } catch { /* henüz hazır değil: düğmeler kapalı kalır */ }
    const b = $('#bpBack');
    const f = $('#bpFwd');
    if (b) b.disabled = !back;
    if (f) f.disabled = !fwd;
    const busy = isBusy(t);
    const p = $('#bpProgress');
    if (p) p.classList.toggle('on', busy);
    // Yenile ve Durdur AYNI işin iki yarısıdır: boştayken Durdur görünmez.
    // İkisini yan yana açık tutmak, boşta basıldığında hiçbir şey yapmayan
    // ikinci bir birincil eylem göstermek olurdu.
    const stop = $('#bpStop');
    if (stop) stop.hidden = !busy;
    const reload = $('#bpReload');
    if (reload) reload.hidden = busy;
  }

  function renderTabs() {
    const bar = $('#bpTabs');
    if (!bar) return;
    const sc = activeScope();
    const html = sc.tabs.map((t) => {
      const on = t.id === sc.activeId;
      const label = t.title || t.url || 'Yeni sekme';
      const fav = /^(data:|https:)/i.test(t.fav || '') ? t.fav : '';
      const icon = fav ? `<img class="bp-fav" alt="" src="${esc(fav)}" />` : ICON('globe', 12);
      // Yükleme göstergesi favicon yerine geçer; kapatma düğmesi her zaman
      // durur (gerçek tarayıcılar gibi) — yüklenirken de sekme kapatılabilir.
      const lead = t.loading ? '<span class="bp-tab-spin" aria-hidden="true"></span>' : icon;
      // Kapatma düğmesi sekmenin içinde ama sekme sırasında DEĞİL: role="tab"
      // içindeki odaklanabilir öğe ekran okuyucuda okunmaz ve iç içe düğme
      // gezinmeyi bozar. Klavye yolu Delete'tir (bindTabBar).
      const tail = `<button class="bp-tab-x" data-close="${esc(t.id)}" tabindex="-1" title="Sekmeyi kapat (Delete)" aria-label="Sekmeyi kapat">${ICON('x', 10)}</button>`;
      return `<div class="bp-tab${on ? ' on' : ''}" role="tab" aria-selected="${on ? 'true' : 'false'}" `
        + `aria-controls="bpViewHost" tabindex="${on ? '0' : '-1'}" `
        + `data-tab="${esc(t.id)}" title="${esc(label)}">${lead}<span class="bp-tab-title">${esc(label)}</span>${tail}</div>`;
    }).join('');
    // Şerit YALNIZ sekmeleri taşır; "yeni sayfa" düğmesi kardeşidir (index.html,
    // #bpTabNew) — role="tablist" içindeki yabancı düğme ARIA sözleşmesini bozar.
    bar.innerHTML = html;
    const on = bar.querySelector('.bp-tab.on');
    if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // Dock rail'i sekme başlığı + sayfa sayısını yansıtır (imza değişmediyse
    // sidedock.js yeniden çizmez).
    dockRefresh();
  }

  // Sürükleyerek sekme sıralama: pointer tabanlı (HTML5 DnD'nin görsel
  // artefaktları yok), bırakma noktası hedefin soluna/sağına göre çizilir.
  let suppressTabClick = false;

  function bindTabBar() {
    const bar = $('#bpTabs');
    if (!bar) return;
    // Bozuk favicon (CSP dışı http: ya da 404) sessizce gizlenir — inline
    // onerror CSP gereği çalışmaz.
    bar.addEventListener('error', (e) => {
      const img = e.target;
      if (img && img.classList && img.classList.contains('bp-fav')) img.hidden = true;
    }, true);
    bar.addEventListener('click', (e) => {
      if (suppressTabClick) { suppressTabClick = false; return; } // az önce sürüklendi
      const close = e.target.closest('[data-close]');
      if (close) { closeTabIn(activeScope(), close.getAttribute('data-close')); return; }
      const tab = e.target.closest('[data-tab]');
      if (tab) activateTab(activeScope(), tab.getAttribute('data-tab'));
    });
    // "Yeni sayfa" düğmesi şeridin KARDEŞİDİR (tablist dışında); kendi
    // dinleyicisi vardır. Buton index.html'de sabittir — innerHTML ile yeniden
    // üretilmediği için dinleyici bir kez bağlanır.
    const addBtn = $('#bpTabNew');
    if (addBtn) {
      addBtn.addEventListener('click', () => newTabUser(newTabUrl(), { activate: true }));
    }
    bar.addEventListener('auxclick', (e) => { // orta tık: sekmeyi kapat
      if (e.button !== 1) return;
      const tab = e.target.closest('[data-tab]');
      if (!tab) return;
      e.preventDefault();
      closeTabIn(activeScope(), tab.getAttribute('data-tab'));
    });
    // Klavye sözleşmesi (role="tablist"): ←/→ · Home/End gezer, Delete kapatır,
    // Enter/Boşluk öne alır. activateTab yeniden çizdiği için odak yeni
    // sekmenin DOM düğümüne taşınır (yoksa odak gövdeye düşer).
    bar.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const tab = e.target && e.target.closest ? e.target.closest('[data-tab]') : null;
      if (!tab) return;
      const list = Array.from(bar.querySelectorAll('[data-tab]'));
      const i = list.indexOf(tab);
      if (i < 0) return;
      const id = tab.getAttribute('data-tab');
      const refocus = (node) => {
        if (!node) return;
        const again = bar.querySelector(`[data-tab="${node.getAttribute('data-tab')}"]`);
        if (again) again.focus();
      };
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        const after = list[i + 1] || list[i - 1] || null;
        closeTabIn(activeScope(), id);
        refocus(after);
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activateTab(activeScope(), id);
        return;
      }
      let next = null;
      if (e.key === 'ArrowRight') next = list[(i + 1) % list.length];
      else if (e.key === 'ArrowLeft') next = list[(i - 1 + list.length) % list.length];
      else if (e.key === 'Home') next = list[0];
      else if (e.key === 'End') next = list[list.length - 1];
      if (!next) return;
      e.preventDefault();
      activateTab(activeScope(), next.getAttribute('data-tab'));
      refocus(next);
    });
    // Sağ tık: sekme menüsü (yinele · adres kopyala · taşı · diğerlerini kapat)
    bar.addEventListener('contextmenu', (e) => {
      const tab = e.target.closest('[data-tab]');
      if (!tab) return;
      e.preventDefault();
      openTabMenu(tab.getAttribute('data-tab'), e.clientX, e.clientY);
    });
    bindTabDrag(bar);
  }

  function bindTabDrag(bar) {
    let drag = null;
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const el = e.target.closest('[data-tab]');
      if (!el || e.target.closest('.bp-tab-x')) return;
      drag = { id: el.getAttribute('data-tab'), el, x0: e.clientX, y0: e.clientY, moved: false, drop: null };
    });
    bar.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (!drag.moved) {
        if (Math.abs(e.clientX - drag.x0) < 5 && Math.abs(e.clientY - drag.y0) < 5) return;
        drag.moved = true;
        drag.el.classList.add('dragging');
        try { bar.setPointerCapture(e.pointerId); } catch { /* yoksay */ }
      }
      const els = Array.from(bar.querySelectorAll('[data-tab]'));
      let best = null;
      for (const el of els) {
        const r = el.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right) { best = { el, before: e.clientX < r.left + r.width / 2 }; break; }
      }
      if (!best && els.length) {
        const rf = els[0].getBoundingClientRect();
        const rl = els[els.length - 1].getBoundingClientRect();
        if (e.clientX < rf.left) best = { el: els[0], before: true };
        else if (e.clientX > rl.right) best = { el: els[els.length - 1], before: false };
      }
      els.forEach((el) => el.classList.remove('drop-before', 'drop-after'));
      if (best) {
        best.el.classList.add(best.before ? 'drop-before' : 'drop-after');
        drag.drop = { id: best.el.getAttribute('data-tab'), before: best.before };
      } else drag.drop = null;
    });
    const endDrag = (e) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      try { bar.releasePointerCapture(e.pointerId); } catch { /* yoksay */ }
      d.el.classList.remove('dragging');
      bar.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
      if (!d.moved) return;               // tıklama akışı bozulmasın
      suppressTabClick = true;            // sürükleme, tıklamaya dönüşmesin
      if (!d.drop) return;
      const sc = activeScope();
      const from = sc.tabs.findIndex((x) => x.id === d.id);
      let to = sc.tabs.findIndex((x) => x.id === d.drop.id);
      if (from < 0 || to < 0 || from === to) return;
      const [tab] = sc.tabs.splice(from, 1);
      if (!d.drop.before) to += 1;        // hedefin sağına bırakıldı
      if (from < to) to -= 1;             // çıkarma sonrası indeks kayması
      sc.tabs.splice(clamp(to, 0, sc.tabs.length), 0, tab);
      renderTabs();
      saveSession(sc);
    };
    bar.addEventListener('pointerup', endDrag);
    bar.addEventListener('pointercancel', endDrag);
  }

  // ── sekme menüsü (sağ tık) ──────────────────────────────────────────

  let tabMenuTarget = null; // { key, id }

  function openTabMenu(id, x, y) {
    const sc = activeScope();
    const t = tabById(sc, id);
    const menu = $('#bpTabMenu');
    if (!t || !menu) return;
    tabMenuTarget = { key: sc.key, id: t.id };
    const i = sc.tabs.indexOf(t);
    const items = [
      { act: 'reload', label: 'Sekmeyi yenile' },
      { act: 'duplicate', label: 'Sekmeyi yinele' },
      { act: 'copy', label: 'Adresi kopyala' },
      { act: 'external', label: 'Sistem tarayıcısında aç' },
      { sep: true },
      { act: 'left', label: 'Sola taşı', disabled: i <= 0 },
      { act: 'right', label: 'Sağa taşı', disabled: i < 0 || i >= sc.tabs.length - 1 },
      { sep: true },
      { act: 'close-others', label: 'Diğer sekmeleri kapat', disabled: sc.tabs.length < 2 },
      { act: 'close', label: 'Sekmeyi kapat' },
    ];
    menu.innerHTML = items.map((it) => (it.sep
      ? '<div class="menu-sep"></div>'
      : `<button type="button" data-tab-act="${it.act}"${it.disabled ? ' disabled' : ''}>${esc(it.label)}</button>`)).join('');
    menu.hidden = false;
    // Görünüm alanına sığdır (sağ/alt kenardan taşmasın)
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(x, window.innerWidth - r.width - 6)) + 'px';
    menu.style.top = Math.max(6, Math.min(y, window.innerHeight - r.height - 6)) + 'px';
    // Odağı ilk eyleme ver: klavye kullanıcısı menüyü ↑/↓ ile gezebilsin ve
    // Esc odağı buraya bırakabilsin (noktasal açılan menüde odak sekmede
    // kalırsa tuş sözleşmesi hiç devreye giremez).
    const first = menu.querySelector('[role="menuitem"], button:not([disabled])');
    if (first) first.focus();
  }

  function closeTabMenu() {
    const menu = $('#bpTabMenu');
    if (menu) menu.hidden = true;
    tabMenuTarget = null;
  }

  // Sekme bağlam menüsü noktasal açılır (açan bir düğme yok), bu yüzden
  // aria-expanded hedefi yoktur; tuş sözleşmesi (↑/↓ · Enter · Esc · Tab) yine
  // ortaktır — menü klavyesiz kalmıştı.
  function registerTabMenuNav() {
    const menu = $('#bpTabMenu');
    if (menu && window.RemonaMenuNav) {
      window.RemonaMenuNav.register({ menu: $('#bpTabMenu'), close: closeTabMenu });
    }
  }

  async function tabMenuAction(act) {
    const target = tabMenuTarget;
    closeTabMenu();
    if (!target) return;
    const sc = state.scopes.get(target.key) || activeScope();
    const t = tabById(sc, target.id);
    if (!t) return;
    const i = sc.tabs.indexOf(t);
    switch (act) {
      case 'reload':
        if (t.view) try { t.view.reload(); } catch { /* yoksay */ }
        break;
      case 'duplicate':
        createTab(sc, currentUrlOf(t) || t.url || newTabUrl(), { activate: true, index: i + 1 });
        break;
      case 'copy': {
        const url = currentUrlOf(t) || t.url || '';
        if (url) { await copyTextLocal(url); toastLocal('Adres kopyalandı'); }
        break;
      }
      case 'external': {
        const url = currentUrlOf(t) || t.url || '';
        if (/^https?:/i.test(url)) window.remona.openExternal(url);
        else toastLocal('Bu adres sistem tarayıcısında açılamaz', 'err');
        break;
      }
      case 'left':
      case 'right': {
        const to = act === 'left' ? i - 1 : i + 1;
        if (to < 0 || to >= sc.tabs.length) break;
        const [tab] = sc.tabs.splice(i, 1);
        sc.tabs.splice(to, 0, tab);
        if (isActiveScope(sc)) renderTabs();
        saveSession(sc);
        break;
      }
      case 'close-others': {
        const keep = t;
        sc.tabs.slice().forEach((x) => { if (x !== keep) closeTabIn(sc, x.id); });
        activateTab(sc, keep.id);
        break;
      }
      case 'close':
        closeTabIn(sc, t.id);
        break;
      default:
        break;
    }
  }

  // ── panel iskeleti (genişlik · açma/kapama · sürükleme) ──────────────

  // Panel genişliği sohbet kolonunu yutamaz: dar pencerede eski (kayıtlı)
  // genişlik aynen uygulanınca #main 0px'e düşüyor ve arayüz kullanılamaz hâle
  // geliyordu. Depolanan değer korunur, yalnız UYGULANAN genişlik kırpılır.
  function panelMaxWidth() {
    const ws = $('#workspace');
    const sidebar = $('#sidebar');
    const split = $('#browserSplit');
    const avail = (ws && ws.clientWidth ? ws.clientWidth : window.innerWidth)
      - (sidebar ? sidebar.getBoundingClientRect().width : 0)
      - (split ? split.getBoundingClientRect().width : 0);
    return Math.max(320, Math.min(1100, avail - MIN_MAIN_W));
  }

  function applyWidth() {
    const w = Math.max(320, Math.min(panelMaxWidth(), state.cfg.width || 520));
    // Genişlik dock köküne yazılır (tarayıcı + dosya paneli aynı kenarı paylaşır).
    const p = $('#sideDock') || $('#browserPanel');
    if (p) p.style.flexBasis = w + 'px';
    // Ayırıcı gerçek değeri bildirir (role="separator" + aria-valuenow).
    const sp = $('#browserSplit');
    if (sp) {
      sp.setAttribute('aria-valuenow', String(Math.round(w)));
      sp.setAttribute('aria-valuemax', String(Math.round(panelMaxWidth())));
    }
    applyDeviceToTab(activeTab());
  }

  function open() {
    const sc = activeScope();
    let t = activeTab(sc);
    if (!t) {
      const r = addTabModel(sc, newTabUrl());
      if (r.ok) { sc.activeId = r.tab.id; t = r.tab; }
    }
    if (t) ensureTabView(t);
    sc.everOpened = true;
    sc.open = true;
    enterPane();
    applyWidth();
    syncHosts();
    syncScopePanes(sc);
    syncUrlFromView();
    updateTitle();
    updateNav();
    updateSecBadge();
    updateZoomBadge();
    renderTabs();
    syncDeviceSelect();
    renderDrawer();
    setTimeout(() => { const i = $('#bpUrl'); if (i) i.focus(); }, 30);
  }

  function close() {
    activeScope().open = false;
    // Seçici yoklaması panel kapalıyken de dönmeye devam ederse (250 ms
    // executeJavaScript) sayfa başına sonsuz yük bindirir; burada durdurulur.
    cancelPicking();
    closeFind();
    leavePane();
  }

  // toggle — panel sekmesi açık ve görünürse kapat, değilse aç/öne al
  // (dock gizliyken sekme açık olabilir: o durumda açmak gerekir).
  function toggle() {
    const sc = activeScope();
    if (sc.open && paneVisible()) close();
    else open();
  }

  // paneShown — dock tarayıcı sekmesini öne aldı (gizliyken ölçü/cihaz çerçevesi
  // hesaplanamaz): boyut ve göstergeler tazelenir.
  function paneShown() {
    if (!paneVisible()) return;
    applyWidth();
    syncHosts();
    renderTabs();
    // Statik başlık düğmeleri (geri/ileri/yenile/eylemler) init'ten önce
    // açılan panelde boş kalmasın: bu yüzeyin ikonlarını hemen doldur.
    if (window.RemonaIcons && window.RemonaIcons.mount) {
      try { window.RemonaIcons.mount(document.getElementById('browserPanel')); } catch { /* yoksay */ }
    }
    updateNav();
    updateTitle();
    syncUrlFromView();
    updateSecBadge();
    updateZoomBadge();
    renderDrawer();
  }

  function cancelPicking() {
    if (state.pickPoll) { clearInterval(state.pickPoll); state.pickPoll = null; }
    state.picking = false;
    const btn = $('#bpPick');
    if (btn) btn.classList.remove('on');
    const sc = state.pickKey ? state.scopes.get(state.pickKey) : null;
    const t = (sc && tabById(sc, state.pickTab)) || activeTab();
    state.pickTab = null;
    state.pickKey = '';
    if (t && t.view) {
      t.view.executeJavaScript('window.__remonaPicker && window.__remonaPicker.stop(), true').catch(() => {});
    }
  }

  function bindDrag() {
    const sp = $('#browserSplit');
    if (!sp) return;
    let dragging = false;
    sp.addEventListener('pointerdown', (e) => {
      dragging = true;
      sp.setPointerCapture(e.pointerId);
      document.body.classList.add('col-resize');
    });
    sp.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      state.cfg.width = clamp(Math.round(window.innerWidth - e.clientX), 320, panelMaxWidth());
      applyWidth();
    });
    const stop = (e) => {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove('col-resize');
      try { sp.releasePointerCapture(e.pointerId); } catch { /* yoksay */ }
      if (state.hooks.saveCfg) state.hooks.saveCfg({ width: state.cfg.width });
    };
    sp.addEventListener('pointerup', stop);
    sp.addEventListener('pointercancel', stop);
    // Sürükleme TEK yol olamaz (WCAG 2.5.7): klavye ←/→ (Shift: 64px),
    // Home/End uçlar, çift tık varsayılan 520px. Panel SAĞDA olduğu için
    // sol ok genişletir, sağ ok daraltır.
    const setWidth = (w) => {
      state.cfg.width = clamp(Math.round(w), 320, panelMaxWidth());
      applyWidth();
      if (state.hooks.saveCfg) state.hooks.saveCfg({ width: state.cfg.width });
    };
    sp.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const cur = Math.max(320, Math.min(panelMaxWidth(), state.cfg.width || 520));
      const step = e.shiftKey ? 64 : 16;
      if (e.key === 'ArrowLeft') { e.preventDefault(); setWidth(cur + step); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); setWidth(cur - step); }
      else if (e.key === 'Home') { e.preventDefault(); setWidth(panelMaxWidth()); }
      else if (e.key === 'End') { e.preventDefault(); setWidth(320); }
    });
    sp.addEventListener('dblclick', () => setWidth(520));
    // Pencere daralınca uygulanan genişliği yeniden kırp (kayıtlı değer sabit).
    window.addEventListener('resize', () => { if (activeScope().open) applyWidth(); });
  }

  // ─────────── geliştirici çekmecesi (Konsol · Ağ · İndirilenler · Çerez) ───────────
  //
  // Dört liste de kapsam başına tutulur: sohbet değişince çekmece o sohbetin
  // listesine döner. Ağ/indirme/çerez verisi main'deki gözlem katmanından gelir
  // (browser/observe.js); konsol sekmenin kendi günlüğüdür.

  let netPoll = null;

  function fmtBytes(n) {
    const b = Number(n) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function shortUrl(u) {
    const s = String(u || '');
    try {
      const x = new URL(s);
      return (x.pathname || '/') + (x.search || '');
    } catch { return s.slice(0, 160); }
  }

  function renderNet() {
    const sc = activeScope();
    const el = $('#bpNetBody');
    if (!el) return;
    const btn = $('#bpTabNet');
    if (btn) {
      const bits = [];
      if (sc.netTotal) bits.push(String(sc.netTotal));
      if (sc.netFailed) bits.push(sc.netFailed + ' hata');
      btn.innerHTML = 'Ağ' + (bits.length ? `<span class="bpc-count">${esc(bits.join(' · '))}</span>` : '');
    }
    if (!observeAvailable()) {
      el.innerHTML = '<div class="bpc-empty">Ağ gözlemi bu pencerede kapalı.</div>';
      return;
    }
    const rows = (sc.net || []).slice(-160).reverse();
    if (!rows.length) {
      el.innerHTML = '<div class="bpc-empty">Bu sohbetin oturumunda henüz istek yok. Sayfayı yenileyin.</div>';
      return;
    }
    const dropped = sc.netDropped ? `<div class="bpc-note">(en eski ${sc.netDropped} kayıt düşürüldü — tavan 400)</div>` : '';
    el.innerHTML = dropped + rows.map((r) => {
      const st = r.status ? String(r.status) : (r.error ? '✕' : '—');
      const cls = r.ok ? 'ok' : 'bad';
      return `<div class="bpc-row ${cls}" title="${esc(r.url)}\n${esc(r.error || r.type || '')}">`
        + `<span class="bpc-st">${esc(st)}</span>`
        + `<span class="bpc-m">${esc(r.method || '')}</span>`
        + `<span class="bpc-u">${esc(shortUrl(r.url))}</span>`
        + `<span class="bpc-type">${esc(r.type || '')}</span></div>`;
    }).join('');
  }

  function renderDl() {
    const sc = activeScope();
    const el = $('#bpDlBody');
    if (!el) return;
    const live = (sc.dl || []).filter((d) => !d.done).length;
    const btn = $('#bpTabDl');
    if (btn) {
      btn.innerHTML = 'İndirilenler' + ((sc.dl || []).length
        ? `<span class="bpc-count">${(sc.dl || []).length}${live ? ' · ' + live + ' sürüyor' : ''}</span>` : '');
    }
    const rows = (sc.dl || []).slice().reverse();
    if (!rows.length) {
      el.innerHTML = '<div class="bpc-empty">Bu sohbette indirme yok. Sayfadaki bir bağlantıdan indirilenler buraya düşer.</div>';
      return;
    }
    el.innerHTML = rows.map((d) => {
      const pct = d.total > 0 ? clamp(Math.round((Number(d.received) || 0) / d.total * 100), 0, 100) : 0;
      const label = d.done ? (d.state === 'completed' ? 'tamam' : String(d.state)) : (pct ? pct + '%' : 'başlıyor');
      // Tıklama: dosya yolunu panoya kopyalar (klasörü açmak sistem işi).
      // Çift tık: dosyayı sistemde göster (yalnız uygulamanın çıktı klasörleri).
      return `<div class="bpc-dlbar" data-dl-path="${esc(d.path || '')}" title="${esc(d.path || d.name)}\n${esc(d.url || '')}">`
        + `<span class="bpc-u">${esc(d.name || '')}</span>`
        + (d.done ? '' : `<span class="bpc-bar"><i style="width:${pct}%"></i></span>`)
        + `<span class="bpc-sz">${esc(label)}</span>`
        + `<span class="bpc-sz">${esc(fmtBytes(d.total || d.received))}</span></div>`;
    }).join('');
  }

  // Çerezler sekmesi — DOM'a buradan eklenir (index.html'e dokunmadan): var olan
  // `bpc-tab-btn` / `bpc-body` sınıfları kullanıldığı için görünüm öteki
  // sekmelerle aynı. Idempotent: iki kez çağrılsa tek düğme olur.
  function ensureCkTab() {
    if ($('#bpTabCookie')) return;
    const tabs = document.querySelector('.bpc-tabs');
    const box = $('#bpConsoleBox');
    if (!tabs || !box) return;
    const btn = document.createElement('button');
    btn.id = 'bpTabCookie';
    btn.className = 'bpc-tab-btn';
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', 'false');
    btn.setAttribute('aria-controls', 'bpCkBody');
    btn.tabIndex = -1;
    btn.setAttribute('data-bpc', 'ck');
    btn.title = 'Çerezler — bu sohbetin tarayıcı oturumu (değerler gösterilmez)';
    btn.textContent = 'Çerezler';
    // onclick doğrudan bağlanır: init'teki toplu bağlama bu düğme doğmadan koştu.
    btn.onclick = () => selectDrawer('ck');
    tabs.appendChild(btn);
    const body = document.createElement('div');
    body.id = 'bpCkBody';
    body.className = 'bpc-body bpc-list';
    body.setAttribute('role', 'tabpanel');
    body.setAttribute('aria-labelledby', 'bpTabCookie');
    body.tabIndex = 0;
    body.hidden = true;
    box.appendChild(body);
  }

  // Çerez DEĞERİ panelde gösterilmez — yalnız ad, alan adı ve uzunluk.
  function renderCk() {
    const sc = activeScope();
    const el = $('#bpCkBody');
    if (!el) return;
    const rows = sc.ck || [];
    const btn = $('#bpTabCookie');
    if (btn) btn.innerHTML = 'Çerezler' + (rows.length ? `<span class="bpc-count">${rows.length}</span>` : '');
    if (!observeAvailable()) {
      el.innerHTML = '<div class="bpc-empty">Çerez gözlemi bu pencerede kapalı.</div>';
      return;
    }
    if (!rows.length) {
      el.innerHTML = '<div class="bpc-empty">Bu sohbetin oturumunda çerez yok.</div>';
      return;
    }
    el.innerHTML = rows.map((c) => {
      const flags = (c.httpOnly ? 'httpOnly ' : '') + (c.secure ? 'secure ' : '') + (c.session ? 'oturumluk' : 'kalıcı');
      const len = c.valueLength == null ? '' : String(c.valueLength) + ' b';
      return `<div class="bpc-row" title="${esc(c.name || '')}\n${esc(c.domain || '')}\n${esc(flags)}">`
        + `<span class="bpc-u">${esc(c.name || '')}</span>`
        + `<span class="bpc-type">${esc(c.domain || '')}</span>`
        + `<span class="bpc-sz">${esc(len)}</span></div>`;
    }).join('');
  }

  async function loadCk() {
    const sc = activeScope();
    const r = await observeCall('cookies', {});
    if (r && r.ok !== false) sc.ck = Array.isArray(r.cookies) ? r.cookies : [];
    if (activeScope() === sc) renderCk();
  }

  // Ağ sekmesi açıkken liste canlı kalsın diye yoklanır (gözlem main'de
  // birikir; renderer yalnız okur).
  function syncNetPoll() {
    const sc = activeScope();
    const want = sc.consoleOpen && sc.drawer === 'net' && paneVisible() && observeAvailable();
    if (!want) {
      if (netPoll) { clearInterval(netPoll); netPoll = null; }
      return;
    }
    if (netPoll) return;
    netPoll = setInterval(async () => {
      const s = activeScope();
      if (!(s.consoleOpen && s.drawer === 'net')) { syncNetPoll(); return; }
      await observeCall('network', { limit: 160 });
      if (activeScope() === s && s.drawer === 'net') renderNet();
    }, NET_POLL_MS);
  }

  function renderDrawer() {
    ensureCkTab(); // çerez sekmesi DOM'a ilk çizimde doğar (idempotent)
    const sc = activeScope();
    const tab = sc.drawer || 'console';
    document.querySelectorAll('.bpc-tab-btn').forEach((b) => {
      const on = b.getAttribute('data-bpc') === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    const cons = $('#bpConsoleLog');
    if (cons) cons.hidden = tab !== 'console';
    const net = $('#bpNetBody');
    if (net) net.hidden = tab !== 'net';
    const dl = $('#bpDlBody');
    if (dl) dl.hidden = tab !== 'dl';
    const ck = $('#bpCkBody');
    if (ck) ck.hidden = tab !== 'ck';
    if (tab === 'console') renderConsole();
    else if (tab === 'net') renderNet();
    else if (tab === 'ck') renderCk();
    else renderDl();
    syncNetPoll();
  }

  function selectDrawer(name) {
    const sc = activeScope();
    sc.drawer = (name === 'net' || name === 'dl' || name === 'ck') ? name : 'console';
    if (sc.drawer === 'net') {
      observeCall('network', { limit: 160 }).then(() => { if (activeScope().drawer === 'net') renderNet(); });
    }
    if (sc.drawer === 'dl') {
      observeCall('downloads', { limit: 50 }).then(() => { if (activeScope().drawer === 'dl') renderDl(); });
    }
    if (sc.drawer === 'ck') loadCk();
    renderDrawer();
  }

  // renderConsole — ARTIMLI çizim: yalnız yeni satırlar eklenir. Konsol akışı
  // (her console-message) DOM'u yeniden kurarsa panel boğulur; tampon kırpıldığında
  // (head değiştiğinde) tam yeniden çizim yapılır.
  function consoleLine(l) {
    const div = document.createElement('div');
    div.className = 'bpc-line ' + String(l.level || 'info');
    const lv = document.createElement('span');
    lv.className = 'bpc-lv';
    lv.textContent = String(l.level || 'info');
    const tx = document.createElement('span');
    tx.textContent = String(l.text || '');
    div.appendChild(lv);
    div.appendChild(tx);
    return div;
  }

  function renderConsole() {
    const el = $('#bpConsoleLog');
    if (!el) return;
    const t = activeTab();
    const all = (t && t.logs) || [];
    const from = Math.max(0, all.length - CONSOLE_ROWS);
    const head = all[from];
    const tabId = (t && t.id) || '';
    const view = el.__bpc;
    const tail = all.length ? all[all.length - 1].seq : 0;
    if (!view || view.tabId !== tabId || !head || view.firstSeq !== head.seq) {
      el.textContent = '';
      const frag = document.createDocumentFragment();
      for (let i = from; i < all.length; i += 1) frag.appendChild(consoleLine(all[i]));
      el.appendChild(frag);
      el.__bpc = { tabId, firstSeq: head ? head.seq : 0, lastSeq: tail };
    } else if (view.lastSeq !== tail) {
      const frag = document.createDocumentFragment();
      for (const l of all) if (l.seq > view.lastSeq) frag.appendChild(consoleLine(l));
      el.appendChild(frag);
      el.__bpc.lastSeq = tail;
    }
    el.scrollTop = el.scrollHeight;
    const ci = $('#bpConsoleTab');
    if (ci) ci.textContent = (t && (t.title || t.url)) || '';
  }

  function toggleConsole() {
    const sc = activeScope();
    const box = $('#bpConsoleBox');
    sc.consoleOpen = !sc.consoleOpen;
    if (box) box.hidden = !sc.consoleOpen;
    const btn = $('#bpConsoleBtn');
    if (btn) btn.classList.toggle('on', sc.consoleOpen);
    if (sc.consoleOpen) renderDrawer();
    else syncNetPoll();
  }

  // clearDrawer — "Temizle" aktif sekmeye göre çalışır: konsol günlüğü, ağ
  // tamponu ya da indirme listesi. Ağ/indirme temizliği main'deki gözlem
  // kaydını da boşaltır (yoksa bir sonraki yoklamada liste geri gelirdi).
  function clearDrawer() {
    const sc = activeScope();
    if (sc.drawer === 'net') {
      sc.net = []; sc.netTotal = 0; sc.netFailed = 0; sc.netDropped = 0;
      observeCall('reset', { what: 'network' });
      renderDrawer();
      return;
    }
    if (sc.drawer === 'dl') {
      sc.dl = [];
      observeCall('reset', { what: 'downloads' });
      renderDrawer();
      return;
    }
    if (sc.drawer === 'ck') {
      // Çerezlerde "Temizle" SİLMEZ — oturumdan atılma sürprizi olmasın.
      // Listeyi tazeler; gerçek silme ajanın `storage` eylemiyle yapılır.
      loadCk();
      return;
    }
    const t = activeTab();
    if (t) { t.logs.length = 0; t.logSeq = 0; }
    renderDrawer();
  }

  // ─────────────────── ekran görüntüsü ve PDF ───────────────────

  // captureViaDebugger — CDP ile kare alır; örtülü/gizli webview'lerde
  // çalışır. GÖRÜNÜM ÇERÇEVESİ KÜÇÜLTÜLMÜŞSE (zoom < 1) ekran çözünürlüğü
  // düşer: 1920'lik çerçeve 700px panelde %37'ye inerse capturePage 710px
  // geniş bir PNG verir ve ajan bulanık görür. Bu yol clip + scale:1 ile
  // CSS ölçüsünde GERÇEK piksel ister; clip'li istek reddedilirse düz isteğe
  // düşer (eskisi gibi çalışmaya devam eder).
  // capturePage boş dönebildiği için yedek yol. Dokunma emülasyonu debugger'ı
  // zaten bağladıysa bağlantıya dokunulmaz.
  async function withDebugger(t, fn) {
    const v = t && t.view;
    if (!v || !v.debugger || typeof v.debugger.attach !== 'function') return '';
    let attachedNow = false;
    try {
      if (!t.dbgAttached) {
        try { v.debugger.attach('1.3'); attachedNow = true; } catch { /* zaten bağlı */ }
      }
      return (await fn(v.debugger)) || '';
    } catch {
      return '';
    } finally {
      if (attachedNow && !t.touchOn) { try { v.debugger.detach(); } catch { /* yoksay */ } }
    }
  }

  function captureViaDebugger(t) {
    return withDebugger(t, async (dbg) => {
      const plain = { format: 'png', fromSurface: false };
      // Küçültülmüş çerçeve: ekran pikseli = CSS pikseli × zoom. Tersinden
      // gidip clip veriyoruz, kare tam CSS ölçüsünde (scale:1) çıkar.
      const z = effectiveZoom(t);
      if (z < 0.999) {
        try {
          const v = t.view;
          const sz = (v && typeof v.getSize === 'function') ? v.getSize() : null;
          const cw = Math.max(1, Math.round((sz ? sz[0] : 0) / z));
          const ch = Math.max(1, Math.round((sz ? sz[1] : 0) / z));
          if (cw > 1 && ch > 1) {
            const r = await dbg.sendCommand('Page.captureScreenshot', {
              format: 'png', fromSurface: false,
              clip: { x: 0, y: 0, width: cw, height: ch, scale: 1 },
            });
            if (r && r.data) return 'data:image/png;base64,' + r.data;
          }
        } catch { /* clip desteklenmiyorsa düz isteğe düş */ }
      }
      const r = await dbg.sendCommand('Page.captureScreenshot', plain);
      return r && r.data ? 'data:image/png;base64,' + r.data : '';
    });
  }

  // C09 — yakalama ana süreçte yapılır (webContents.debugger); renderer
  // yalnız hedef sekmenin webContents kimliğini ve adresini döndürür. Bu,
  // `<webview>.debugger` sunmadığı Electron sürümlerinde de çalışır.

  // captureFullPage — kaydırarak gizlenen kısmı da içeren TAM SAYFA karesi.
  // `capturePage` yalnız görünür alanı alır; tam sayfa için CDP'nin
  // captureBeyondViewport'u şarttır (Page.getLayoutMetrics → clip).
  // Çok uzun sayfalarda görüntü devasa olmasın diye yükseklik sınırlanır.
  function captureFullPage(t) {
    return withDebugger(t, async (dbg) => {
      const m = await dbg.sendCommand('Page.getLayoutMetrics');
      const size = (m && (m.cssContentSize || m.contentSize)) || {};
      const w = Math.max(1, Math.ceil(Number(size.width) || 0));
      const h = Math.max(1, Math.ceil(Number(size.height) || 0));
      const r = await dbg.sendCommand('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: w, height: Math.min(h, MAX_FULL_H), scale: 1 },
      });
      return r && r.data ? 'data:image/png;base64,' + r.data : '';
    });
  }

  // printPdf — sayfayı PDF'e çevirir ve indirme klasörüne yazar. Yol döner.
  async function printPdf(t, opts = {}) {
    const v = t && t.view;
    if (!v || typeof v.printToPDF !== 'function') {
      return { ok: false, error: 'bu sekmede PDF çıktısı alınamıyor' };
    }
    if (!window.remona || typeof window.remona.browserSavePdf !== 'function') {
      return { ok: false, error: 'PDF kaydetme kanalı yok' };
    }
    let buf;
    try {
      buf = await v.printToPDF({
        printBackground: opts.background !== false,
        landscape: opts.landscape === true,
        pageSize: opts.pageSize || 'A4',
        marginsType: 0,
      });
    } catch (e) {
      return { ok: false, error: 'PDF üretilemedi: ' + String((e && e.message) || e) };
    }
    let data = '';
    try {
      const bytes = new Uint8Array(buf);
      let bin = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      }
      data = btoa(bin);
    } catch (e) {
      return { ok: false, error: 'PDF kodlanamadı: ' + String((e && e.message) || e) };
    }
    try {
      const saved = await window.remona.browserSavePdf(data, opts.name || t.title || 'sayfa');
      return saved && saved.ok ? { ok: true, ...saved } : { ok: false, error: (saved && saved.error) || 'PDF yazılamadı' };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // captureWithReveal — hedef kapsamı (panel açıkken) kısa süre görünür yapıp
  // kare alır. Örtülü webview'de capturePage eski/boş kare dönebileceği için
  // arka plandaki sohbetin `shot`'ı önce bu yolu dener; sonra görünürlük aynen
  // geri kurulur (kullanıcının baktığı sohbet değişmez).
  async function captureWithReveal(t) {
    const sc = scopeOf(t);
    const act = activeScope();
    if (sc === act || !sc.host || !sc.host.isConnected) return '';
    const v = t.view;
    if (!v) return '';
    if (act.host) act.host.classList.remove('on');
    sc.host.classList.add('on');
    await sleep(250); // boyama turu
    try {
      const img = await v.capturePage();
      if (img && !img.isEmpty()) return img.toDataURL();
    } catch { /* aşağıda yedek yollar var */ } finally {
      sc.host.classList.remove('on');
      if (act.host) act.host.classList.add('on');
    }
    return '';
  }

  // captureWithPaneBorrow — arka plan kapsamının karesini almak için panel
  // yüzeyi kısa süre ödünç alınır. KAPSAM DURUMU DEĞİŞMEZ: yalnız üç DOM
  // kabuğunun `hidden` bayrağı geri konmak üzere açılır (dock'un oturum
  // görünürlüğü, panel türleri ve aktif sekme aynen kalır) — K2/K3 korunur.
  async function captureWithPaneBorrow(t) {
    const d = $('#sideDock');
    const s = $('#browserSplit');
    const p = $('#browserPanel');
    const prev = { d: d && d.hidden, s: s && s.hidden, p: p && p.hidden };
    if (d) d.hidden = false;
    if (s) s.hidden = false;
    if (p) p.hidden = false;
    await sleep(120); // yerleşim otursun
    try {
      return await captureWithReveal(t);
    } finally {
      if (p) p.hidden = prev.p;
      if (s) s.hidden = prev.s;
      if (d) d.hidden = prev.d;
    }
  }

  async function captureImage(t, { reveal = false } = {}) {
    const v = t && t.view;
    if (!v) return { ok: false, error: 'sekme hazır değil' };
    // 1) arka plan kapsamı: görünürlük kısa süre değiştirilir (örtülü
    // webview'de doğrudan capturePage güvenilir değildir). Panel ekranda
    // değilse yüzey ödünç alınır — kapsam durumu yine değişmez.
    if (reveal) {
      const revealed = paneVisible() ? await captureWithReveal(t) : await captureWithPaneBorrow(t);
      if (revealed) return { ok: true, dataUrl: revealed };
    }
    // 2) küçültülmüş görünüm çerçevesi: ÖNCE CDP. capturePage ekran çözünürlüğünde
    // keskinliği kaybetmiş bir kare döndürür (1920 çerçeve + 700px panel →
    // 710px PNG); clip'li CDP karesi tam CSS ölçüsündedir.
    if (effectiveZoom(t) < 0.999) {
      const sharp = await captureViaDebugger(t);
      if (sharp) return { ok: true, dataUrl: sharp };
    }
    // 3) doğrudan (görünen sekmede her zaman güvenilir)
    try {
      const img = await v.capturePage();
      if (img && !img.isEmpty()) return { ok: true, dataUrl: img.toDataURL() };
    } catch { /* sıradaki yol */ }
    // 4) CDP (destekleyen Electron sürümlerinde arka planda da kare üretir)
    const cdp = await captureViaDebugger(t);
    if (cdp) return { ok: true, dataUrl: cdp };
    return { ok: false, error: 'ekran görüntüsü alınamadı (sayfa görünür değil; paneli açın ya da sekmeyi öne alın)' };
  }

  // annotateShot — karenin üstüne ref numaralarını çizer (browser-use
  // yaklaşımı): görsel model "e7'ye tıkla" diyebilsin diye her etkileşimli
  // öğenin çevresine kutu + ref etiketi basılır. Çizim renderer'ın kendi
  // canvas'ında yapılır — sayfanın DOM'una dokunulmaz, sayfa CSP'sinden
  // etkilenmez. `offsetY`: tam sayfa karesinde kaydırma miktarı eklenir.
  function annotateShot(dataUrl, elements, viewport, offsetY = 0) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const W = img.naturalWidth || img.width;
          const H = img.naturalHeight || img.height;
          const cssW = (viewport && viewport.w) || W;
          const cssH = (viewport && viewport.h) || H;
          const sx = cssW ? W / cssW : 1;
          const sy = cssH ? H / cssH : 1;
          const cv = document.createElement('canvas');
          cv.width = W; cv.height = H;
          const g = cv.getContext('2d');
          g.drawImage(img, 0, 0, W, H);
          const lw = Math.max(2, Math.round(Math.min(W, H) / 400));
          const fs = Math.max(13, Math.round(Math.min(W, H) / 55));
          g.lineWidth = lw;
          g.font = fs + 'px ui-monospace, Consolas, monospace';
          g.textBaseline = 'top';
          for (const el of elements || []) {
            const r = el && el.rect;
            if (!r || r.w < 2 || r.h < 2) continue;
            const x = r.x * sx;
            const y = (r.y + offsetY) * sy;
            const w = r.w * sx;
            const h = r.h * sy;
            if (x > W || y > H || x + w < 0 || y + h < 0) continue;
            g.fillStyle = 'rgba(255,64,64,0.14)';
            g.fillRect(x, y, w, h);
            g.strokeStyle = 'rgba(255,64,64,0.95)';
            g.strokeRect(x + lw / 2, y + lw / 2, w, h);
            const lbl = String(el.ref || '');
            if (!lbl) continue;
            const tw = g.measureText(lbl).width;
            const bh = fs + 6;
            const by = Math.max(0, y - bh);
            g.fillStyle = 'rgba(255,64,64,0.95)';
            g.fillRect(x, by, tw + 10, bh);
            g.fillStyle = '#fff';
            g.fillText(lbl, x + 5, by + 3);
          }
          resolve(cv.toDataURL('image/png'));
        } catch { resolve(''); }
      };
      img.onerror = () => resolve('');
      img.src = dataUrl;
    });
  }

  // `inline`: ajan karesi modele GÖNDERMEK istediğinde data URL de döner.
  // Kullanıcı "Kaydet" düğmesi yalnız dosya yolunu kullanır; devasa base64'yi
  // arayüze taşımak gereksiz.
  //
  // `origin`: kimin karesi. 'agent' (varsayılan) ekrana YANITMAZ — kutu açılmaz,
  // şeride girmez, `sc.shot` değişmez; yalnız kısa bir "alındı" bildirimi çıkar.
  // Ajanın karesi zaten iki yerden geliyor: dosya yolu (`path`) ve görsel modele
  // taşınan data URL (`inline`). 'user' yalnız kullanıcının kendi düğmesinden
  // gelir ve kareyi panelde gösterir — kullanıcı kendi istediği an görür.
  async function screenshot({ save = false, name = '', tab = null, inline = false, full = false, annotate = false, origin = 'agent' } = {}) {
    let t = tab || activeTab();
    if (!t) return { ok: false, error: 'tarayıcı paneli kapalı' };
    const sc = scopeOf(t);
    if (!t.view) {
      // webview'i olmayan (henüz açılmamış) sekme: kur ve yükle
      activateTab(sc, t.id);
      t = tabById(sc, t.id);
      if (!t) return { ok: false, error: 'sekme hazır değil' };
    }
    if (!(await waitReady(t))) return { ok: false, error: 'sayfa hazır değil' };
    // Hedef sekmeyi KENDİ kapsamında öne al (capturePage görünür sekmeyi ister;
    // görünen kapsamdaysa kullanıcı da o sekmeyi görür).
    const switched = isActiveScope(sc) && t.id !== sc.activeId;
    if (t.id !== sc.activeId) activateTab(sc, t.id);
    // Sekme az önce öne alındıysa webview'in ilk boyaması beklenir: capturePage
    // aynı görevde çağrıldığında boş kare dönebiliyor ("sayfa görünür değil").
    if (switched) await sleep(140);
    // Ref'li kare: öğe konumları kareden ÖNCE okunur ki kutu ile sayfa aynı ana
    // ait olsun (sayfa kayarsa ref'ler yanlış yeri göstermesin).
    let marks = null;
    let markVp = null;
    if (annotate) {
      try {
        const st = await pageState(t);
        if (st && st.ok && st.elements && st.elements.length) { marks = st.elements; markVp = st.viewport; }
      } catch { /* ref'siz düz kareye düşülür */ }
    }
    let cap;
    let fullFallback = false;
    if (full) {
      // Tam sayfa: CDP yolu (captureBeyondViewport). Desteklenmezse görünür
      // alana düşülür ve sonuç bunu `fullFallback` ile AÇIKÇA söyler —
      // "tam sayfa aldım" sanıp eksik görüntüyle karar verilmesin.
      const dataUrl = await captureFullPage(t);
      if (dataUrl) cap = { ok: true, dataUrl };
      else { cap = await captureImage(t, { reveal: !isActiveScope(sc) }); fullFallback = true; }
    } else {
      cap = await captureImage(t, { reveal: !isActiveScope(sc) });
    }
    if (!cap.ok) return cap;
    let dataUrl = cap.dataUrl;
    let annotated = false;
    if (annotate && marks && marks.length) {
      // Tam sayfa karesinde öğe konumları belge başına görelidir: kaydırma eklenir.
      const offY = full && !fullFallback && markVp ? (markVp.scrollY || 0) : 0;
      const a = await annotateShot(dataUrl, marks, markVp, offY);
      if (a) { dataUrl = a; annotated = true; }
    }
    // GÖRÜNÜRLÜK SÖZLEŞMESİ: ajan karesi ekrana çıkmaz. Kutu açılmaz, şeride
    // girmez, `sc.shot` değişmez — kullanıcının baktığı yer kendi karesi olarak
    // kalır. Bildirim yeterlidir: kare zaten diske yazılır ve (görsel model varsa)
    // modele dataUrl olarak taşınır. Kullanıcı kareyi kendi düğmesinden alır.
    const toUser = origin === 'user';
    if (toUser) {
      sc.shot = { dataUrl, path: '', url: currentUrlOf(t) };
      sc.shotBoxOpen = true;
      sc.strip.push({ dataUrl, title: t.title || 'Ekran', time: Date.now() });
      if (sc.strip.length > SHOT_STRIP) sc.strip.shift();
      const box = $('#bpShotBox');
      if (box) {
        box.hidden = false;
        $('#bpShotImg').src = dataUrl;
        $('#bpShotInfo').textContent = currentUrlOf(t);
        renderShotStrip(sc);
      }
    }
    let saved = null;
    if (save || window.remona.browserSaveShot) {
      // Ajan için dosyaya yaz (kullanıcı da "Kaydet" ile alır).
      try { saved = await window.remona.browserSaveShot(dataUrl, name || (t.title || 'sayfa')); } catch { saved = null; }
      // Yalnız KULLANICININ karesi yol tutar: ajan karesi `sc.shot`'a
      // dokunmadığı için burada koşulsuz yazmak, kutuda duran kullanicı
      // karesine ajanın dosyasının yolunu iliştirirdi.
      if (saved && saved.ok && toUser) sc.shot.path = saved.path;
    }
    if (!toUser) notifyShot();
    return {
      ok: true,
      tab: t.id,
      scope: sc.key,
      switched,
      full: !!full,
      fullFallback,
      annotated,
      ...(annotated ? { marks: marks.map((m) => ({ ref: m.ref, tag: m.tag, label: m.label })) } : {}),
      path: saved && saved.ok ? saved.path : '',
      size: saved && saved.size,
      url: currentUrlOf(t),
      title: t.title,
      ...(inline ? { dataUrl } : {}),
    };
  }

  // ─────────────────── öğe seçici (kullanıcı) ───────────────────

  const PICK_SRC = (() => {
    const css = (el) => {
      if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
      const dt = el.getAttribute && el.getAttribute('data-testid');
      if (dt) return `[data-testid="${dt.replace(/"/g, '\\"')}"]`;
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 6) {
        let p = cur.tagName.toLowerCase();
        const cls = typeof cur.className === 'string'
          ? cur.className.trim().split(/\s+/).filter((c) => c && !/^(remona-|active$|open$|selected$)/.test(c)).slice(0, 2)
          : [];
        if (cls.length) p += '.' + cls.map((c) => CSS.escape(c)).join('.');
        const par = cur.parentElement;
        if (par) {
          const sibs = Array.from(par.children).filter((c) => c.tagName === cur.tagName);
          if (sibs.length > 1) p += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
        }
        parts.unshift(p);
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    };
    return `(() => {
      const css = ${css.toString()};
      if (window.__remonaPicker && window.__remonaPicker.stop) window.__remonaPicker.stop();
      // D14 — erişilebilirlik metavarısı. Alanın DEĞERİ okunmaz: parola
      // kutusunun value'su sırdır. Yalnız buton türlerinde value addır.
      const roleOf = (el) => {
        const explicit = el.getAttribute && el.getAttribute('role');
        if (explicit) return String(explicit).trim().toLowerCase();
        const tag = el.tagName.toLowerCase();
        const type = String(el.type || '').toLowerCase();
        if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic';
        if (tag === 'button' || tag === 'summary') return 'button';
        if (tag === 'select') return el.multiple ? 'listbox' : 'combobox';
        if (tag === 'textarea') return 'textbox';
        if (tag === 'img') return 'img';
        if (tag === 'nav') return 'navigation';
        if (tag === 'main') return 'main';
        if (/^h[1-6]$/.test(tag)) return 'heading';
        if (tag === 'li') return 'listitem';
        if (tag === 'ul' || tag === 'ol') return 'list';
        if (tag === 'input') {
          if (type === 'checkbox') return 'checkbox';
          if (type === 'radio') return 'radio';
          if (type === 'range') return 'slider';
          if (type === 'number') return 'spinbutton';
          if (/^(?:button|submit|reset|image)$/.test(type)) return 'button';
          if (type === 'search') return 'searchbox';
          return 'textbox';
        }
        return tag;
      };
      const nameOf = (el) => {
        const aria = el.getAttribute && el.getAttribute('aria-label');
        if (aria && aria.trim()) return aria.trim();
        const lb = el.getAttribute && el.getAttribute('aria-labelledby');
        if (lb) {
          let out = '';
          for (const id of String(lb).split(/\\s+/)) {
            const n = document.getElementById(id);
            if (n) out += ' ' + String(n.innerText || n.textContent || '');
          }
          if (out.trim()) return out.trim();
        }
        if (el.labels && el.labels.length) {
          let out = '';
          for (const l of el.labels) out += ' ' + String(l.innerText || l.textContent || '');
          if (out.trim()) return out.trim();
        }
        const alt = el.getAttribute && el.getAttribute('alt');
        if (alt && alt.trim()) return alt.trim();
        const title = el.getAttribute && el.getAttribute('title');
        if (title && title.trim()) return title.trim();
        const type = String(el.type || '').toLowerCase();
        if (el.tagName === 'INPUT' && /^(?:button|submit|reset|image)$/.test(type) && el.value) {
          return String(el.value).trim();
        }
        // Form alanlarının METNİ değer olabilir (textarea): ad olarak OKUNMAZ.
        if (/^(?:INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
          const ph = el.getAttribute && el.getAttribute('placeholder');
          return ph && ph.trim() ? ph.trim() : '';
        }
        const txt = String(el.innerText || el.textContent || '').trim();
        return txt;
      };
      // Hassas sınıflandırma (provider ile AYNI sözcük ailesi; son karar
      // providers/element-task.js'tedir). Ad + alan adı okunur, değer okunmaz.
      const secretOf = (el, name) => {
        const type = String(el.type || '').toLowerCase();
        const ac = String((el.getAttribute && el.getAttribute('autocomplete')) || '').toLowerCase();
        const nm = String(name || '') + ' ' + String((el.getAttribute && el.getAttribute('name')) || '');
        const reasons = [];
        if (type === 'password') reasons.push('password');
        if (type === 'hidden') reasons.push('hidden');
        if (/^cc-|one-time-code|current-password|new-password/.test(ac)) reasons.push('autocomplete:' + ac);
        if (/(?:password|passwd|pwd|parola|şifre|sifre|cvv|cvc|card\\s*number|kart\\s*(?:no|numarası|numarasi)|secret|token|otp|one[- ]?time|doğrulama\\s*kodu|dogrulama\\s*kodu|verification\\s*code|api[_-]?key|güvenlik\\s*kodu|guvenlik\\s*kodu)/i.test(nm)) reasons.push('secret_name');
        return reasons;
      };
      const hl = document.createElement('div');
      hl.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:1.5px solid #4c7dff;background:rgba(76,125,255,.14);border-radius:3px;transition:all .05s;';
      document.documentElement.appendChild(hl);
      const onMove = (e) => {
        const t = e.target;
        if (!t || t === hl) return;
        const r = t.getBoundingClientRect();
        hl.style.left = r.left + 'px'; hl.style.top = r.top + 'px';
        hl.style.width = r.width + 'px'; hl.style.height = r.height + 'px';
      };
      const onClick = (e) => {
        e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
        const t = e.target;
        const r = t.getBoundingClientRect();
        const name = nameOf(t);
        const explicit = t.getAttribute && t.getAttribute('aria-label');
        window.__remonaPicker.result = {
          selector: css(t),
          tag: t.tagName.toLowerCase(),
          role: roleOf(t),
          accessibleName: name,
          derived: !explicit,
          // Form alanlarında gövde metni DEĞER olabilir: text yalnız alan
          // dışındaki öğelerden toplanır (parola/textarea sızmaz).
          text: /^(?:INPUT|TEXTAREA|SELECT)$/.test(t.tagName)
            ? '' : String(t.innerText || t.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 160),
          type: String(t.type || '').toLowerCase(),
          autocomplete: String((t.getAttribute && t.getAttribute('autocomplete')) || '').toLowerCase(),
          fieldName: String((t.getAttribute && t.getAttribute('name')) || ''),
          sensitive: secretOf(t, name),
          viewport: { width: window.innerWidth, height: window.innerHeight },
          url: location.href,
          scrollY: window.scrollY || 0,
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        };
        window.__remonaPicker.stop();
      };
      const onEsc = (e) => { if (e.key === 'Escape') { window.__remonaPicker.result = { canceled: true }; window.__remonaPicker.stop(); } };
      window.__remonaPicker = {
        result: null,
        stop() {
          document.removeEventListener('mousemove', onMove, true);
          document.removeEventListener('click', onClick, true);
          document.removeEventListener('keydown', onEsc, true);
          hl.remove();
        },
      };
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onEsc, true);
      return true;
    })()`;
  })();

  async function togglePicker(force) {
    const sc = activeScope();
    const t = activeTab(sc);
    const v = t && t.view;
    if (!v) return;
    const want = force === undefined ? !state.picking : !!force;
    if (!want) { cancelPicking(); return; }
    if (state.picking && (state.pickKey !== sc.key || state.pickTab !== t.id)) cancelPicking();
    state.picking = true;
    state.pickTab = t.id;
    state.pickKey = sc.key;
    const btn = $('#bpPick');
    if (btn) btn.classList.add('on');
    setStatus('öğe seç: sayfada bir öğeye tıkla (Esc: iptal)');
    if (!(await waitReady(t))) { setStatus('sayfa hazır değil', 'err'); cancelPicking(); return; }
    try { await v.executeJavaScript(PICK_SRC); } catch { setStatus('seçici başlatılamadı', 'err'); }
    clearInterval(state.pickPoll);
    state.pickPoll = setInterval(async () => {
      let r = null;
      try { r = await v.executeJavaScript('window.__remonaPicker ? window.__remonaPicker.result : null'); } catch { return; }
      if (!r) return;
      cancelPicking();
      if (r.canceled) { setStatus('seçim iptal edildi'); return; }
      setStatus('seçildi: ' + r.selector);
      // D14 — seçim önizlemesi: seçici/erişilebilir ad/görünüm/adımlar. Görev
      // yalnız bu önizlemedeki "Seçimi göreve çevir" düğmesiyle kurulur.
      showElementTask(r, t);
      if (state.hooks.onPick) state.hooks.onPick(r);
    }, 250);
  }

  // ─────────────────── seçimi göreve çevir (D14) ───────────────────
  //
  // Sözleşme:
  //   · Seçim METAVERİSİ `{selector, role, accessibleName, tag, viewport, url,
  //     steps}` burada kurulur; alanın DEĞERİ hiçbir yerde okunmaz.
  //   · Görüntü yalnız maskeli olarak kaydedilir: hassas alan seçildiyse
  //     karenin üzerine siyah kutu çizilir ve kayıt yalnız dosya yolunu taşır.
  //   · Görev, mevcut görev yoluna teslim edilir: `onElementTask` kancası
  //     (pano/team_task_create) varsa o; yoksa sohbet görevi için besteci
  //     (`onSendToChat`) — ham değer/veri URL'i hiçbir iki yola da girmez.
  //   · Eksik alan (seçici/rol/ad/görünüm/adım/görüntü) görev ÜRETMEZ;
  //     kullanıcı gerekçeyi önizlemede görür (tahmin edilmiş görev yok).

  state.elem = null;

  function elemIssues(sel) {
    const out = [];
    if (!sel || !sel.selector) out.push('seçici yok');
    if (!sel || !sel.role) out.push('erişilebilir rol yok');
    if (!sel || !sel.accessibleName) out.push('erişilebilir ad yok');
    if (!sel || !sel.viewport || !(sel.viewport.width > 0) || !(sel.viewport.height > 0)) out.push('görünüm ölçüsü yok');
    if (!sel || !Array.isArray(sel.steps) || !sel.steps.length) out.push('yeniden üretim adımı yok');
    return out;
  }

  function elemStepsOf(r, url) {
    const steps = [];
    if (url) steps.push({ action: 'goto', target: url });
    if (r && r.selector) steps.push({ action: 'click', target: r.selector });
    return steps;
  }

  function previewElementHTML(sel) {
    const masked = Array.isArray(sel.sensitive) && sel.sensitive.length
      ? `<div class="bp-elem-warn">hassas alan: ${esc(sel.sensitive.map((x) => String(x).replace(/^autocomplete:/, 'otomatik doldurma: ')).join(' · '))} — görüntü maskelenecek</div>`
      : '';
    const steps = sel.steps.map((s, i) => `<li><code>${esc(s.action)}</code> ${esc(s.target)}</li>`).join('');
    return `<div class="bp-elem-row"><span class="bp-elem-k">seçici</span><code>${esc(sel.selector || '—')}</code></div>`
      + `<div class="bp-elem-row"><span class="bp-elem-k">erişilebilir ad</span><span>${esc(sel.accessibleName || '—')}${sel.derived ? ' <em>(türetilmiş)</em>' : ''}</span></div>`
      + `<div class="bp-elem-row"><span class="bp-elem-k">görünüm</span><span>${Number(sel.viewport && sel.viewport.width) || 0}×${Number(sel.viewport && sel.viewport.height) || 0}</span></div>`
      + `<div class="bp-elem-row"><span class="bp-elem-k">adımlar</span><ol class="bp-elem-steps">${steps}</ol></div>`
      + masked;
  }

  function ensureElementBox() {
    let box = $('#bpElemBox');
    if (box) return box;
    const shotBox = $('#bpShotBox');
    if (!shotBox || !shotBox.parentElement) return null;
    box = document.createElement('div');
    box.id = 'bpElemBox';
    box.className = 'bp-elem';
    box.hidden = true;
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Seçilen öğe');
    box.innerHTML = '<div class="bpc-head">'
      + '<span>Seçilen öğe</span><span class="grow"></span>'
      + '<button id="bpElemTask" class="btn-ghost bp-mini" type="button" title="Seçimi göreve çevir" aria-label="Seçimi göreve çevir">Seçimi göreve çevir</button>'
      + '<button id="bpElemClose" class="icon-btn" type="button" title="Kapat" aria-label="Kapat">×</button>'
      + '</div><div id="bpElemPreview" class="bp-elem-body" aria-live="polite"></div>';
    shotBox.parentElement.insertBefore(box, shotBox);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); hideElementBox(); }
    });
    const close = $('#bpElemClose', box);
    if (close) close.onclick = hideElementBox;
    const task = $('#bpElemTask', box);
    if (task) task.onclick = () => { createElementTask(); };
    return box;
  }

  function showElementTask(r, t) {
    const box = ensureElementBox();
    if (!box || !r) return;
    const url = r.url || currentUrlOf(t) || '';
    const sel = {
      selector: r.selector || '',
      role: r.role || '',
      accessibleName: r.accessibleName || '',
      derived: r.derived === true,
      tag: r.tag || '',
      rect: r.rect || null,
      viewport: r.viewport || { width: 0, height: 0 },
      url,
      type: r.type || '',
      autocomplete: r.autocomplete || '',
      fieldName: r.fieldName || '',
      sensitive: Array.isArray(r.sensitive) ? r.sensitive.slice(0, 8) : [],
      steps: elemStepsOf(r, url),
      scopeKey: t && t.scope ? t.scope.key : activeScope().key,
      tabId: t ? t.id : '',
    };
    state.elem = sel;
    const preview = $('#bpElemPreview', box);
    if (preview) {
      const issues = elemIssues(sel);
      preview.innerHTML = previewElementHTML(sel)
        + (issues.length ? `<div class="bp-elem-warn">görev için eksik: ${esc(issues.join(' · '))}</div>` : '');
    }
    const btn = $('#bpElemTask', box);
    if (btn) { btn.disabled = elemIssues(sel).length > 0; btn.setAttribute('aria-disabled', btn.disabled ? 'true' : 'false'); }
    box.hidden = false;
    setStatus(btn && btn.disabled ? 'seçim eksik — görev kurulmaz' : 'seçim hazır: "Seçimi göreve çevir"');
  }

  function hideElementBox() {
    const box = $('#bpElemBox');
    if (box) box.hidden = true;
    state.elem = null;
  }

  // maskDataUrl — hassas öğenin karesini KARARTIR; ham görüntü diskine asla
  // yazılmaz. Dikdörtgen yoksa tüm kare maskelenir (fail-closed).
  function maskDataUrl(dataUrl, sel) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const cv = document.createElement('canvas');
          cv.width = img.naturalWidth || 1;
          cv.height = img.naturalHeight || 1;
          const g = cv.getContext('2d');
          g.drawImage(img, 0, 0);
          const vw = (sel.viewport && sel.viewport.width) || cv.width;
          const vh = (sel.viewport && sel.viewport.height) || cv.height;
          const rect = sel.rect && sel.rect.w > 0 && sel.rect.h > 0 ? sel.rect : { x: 0, y: 0, w: vw, h: vh };
          const sx = cv.width / Math.max(1, vw);
          const sy = cv.height / Math.max(1, vh);
          g.fillStyle = '#000';
          g.fillRect(
            Math.max(0, rect.x * sx - 2),
            Math.max(0, rect.y * sy - 2),
            Math.max(1, rect.w * sx + 4),
            Math.max(1, rect.h * sy + 4),
          );
          resolve(cv.toDataURL('image/png'));
        } catch { resolve(''); }
      };
      img.onerror = () => resolve('');
      img.src = dataUrl;
    });
  }

  function elementTaskText(sel, screenshotRef, masked) {
    const lines = [
      '[öğe görevi] ' + (sel.accessibleName || '—') + ' (' + (sel.role || '—') + ')',
      'seçici: ' + sel.selector,
      'görünüm: ' + ((sel.viewport && sel.viewport.width) || 0) + '×' + ((sel.viewport && sel.viewport.height) || 0)
        + (sel.url ? ' · adres: ' + sel.url : ''),
      'adımlar:',
    ];
    sel.steps.forEach((s, i) => lines.push((i + 1) + '. ' + s.action + ' ' + s.target));
    lines.push('görüntü: ' + (screenshotRef || 'yok') + (masked ? ' (maskeli)' : ''));
    return lines.join('\n');
  }

  async function createElementTask() {
    const sel = state.elem;
    if (!sel) { setStatus('önce bir öğe seç', 'err'); return; }
    const issues = elemIssues(sel);
    if (issues.length) { setStatus('görev kurulmadı — eksik: ' + issues.join(' · '), 'err'); return; }
    const t = tabById(activeScope(), sel.tabId) || activeTab();
    if (!t || !t.view) { setStatus('sekme hazır değil', 'err'); return; }
    // Görüntü: yalnız maskeli ref kayda girer. Yakalama başarısızsa görev
    // KURULMAZ (görüntüsüz "kanıt" uydurulmaz).
    let screenshotRef = '';
    let masked = false;
    try {
      const cap = await captureImage(t, { reveal: !isActiveScope(scopeOf(t)) });
      if (cap && cap.ok && cap.dataUrl) {
        const maskedUrl = sel.sensitive.length ? await maskDataUrl(cap.dataUrl, sel) : cap.dataUrl;
        if (maskedUrl && window.remona.browserSaveShot) {
          const saved = await window.remona.browserSaveShot(maskedUrl, 'element-task');
          if (saved && saved.ok) { screenshotRef = saved.path; masked = sel.sensitive.length > 0; }
        }
      }
    } catch { screenshotRef = ''; }
    if (!screenshotRef) {
      setStatus('seçim görüntüsü alınamadı — görev kurulmadı', 'err');
      toastLocal('Seçim görüntüsü alınamadı; görev oluşturulmadı', 'err');
      return;
    }
    const descriptor = {
      selector: sel.selector,
      role: sel.role,
      accessibleName: sel.accessibleName,
      tag: sel.tag,
      viewport: sel.viewport,
      url: sel.url,
      field: { type: sel.type, autocomplete: sel.autocomplete, name: sel.accessibleName || sel.fieldName },
      steps: sel.steps,
      screenshot: { maskedRef: screenshotRef, masked },
      chatId: sel.scopeKey || '',
      // Besteci yedeği için hazır metin: app.js'te ayrı parça üretilmez.
      text: elementTaskText(sel, screenshotRef, masked),
    };
    // Varsa pano/task kancası (team_task_create) — yoksa mevcut sohbet görevi
    // yolu. İkisine de ham alan değeri ve ham görüntü GİRMEZ.
    let hooked = null;
    if (typeof state.hooks.onElementTask === 'function') {
      try {
        const out = await state.hooks.onElementTask(descriptor);
        if (out && out.ok === false) {
          setStatus('görev kurulamadı: ' + (out.error || 'bilinmeyen'), 'err');
          return;
        }
        hooked = out || null;
      } catch (e) {
        setStatus('görev kurulamadı: ' + String((e && e.message) || e), 'err');
        return;
      }
    } else if (typeof state.hooks.onSendToChat === 'function') {
      state.hooks.onSendToChat(elementTaskText(sel, screenshotRef, masked));
    } else {
      setStatus('görev yolu yok (pano ya da besteci)', 'err');
      return;
    }
    try {
      document.dispatchEvent(new CustomEvent('remona:element-task', { detail: descriptor }));
    } catch { /* olay taşıyıcısı yoksa görev yine kuruldu */ }
    const savedId = hooked && hooked.taskId ? String(hooked.taskId) : '';
    toastLocal((savedId ? 'Görev kaydedildi: ' : 'Görev taslağı kuruldu: ')
      + (sel.accessibleName || sel.selector) + (masked ? ' · görüntü maskeli' : ''), '');
    setStatus(savedId ? 'görev kaydedildi' : 'görev taslağı hazır');
  }

  // selectionMetadata — ajan/kontrol ucu için YALNIZ metavar. Alan değeri,
  // görüntü data URL'i ve serbest metin dönmez (browser/observe.js ile aynı
  // beyaz liste).
  function selectionMetadata() {
    const sel = state.elem;
    if (!sel) return null;
    return {
      selector: sel.selector,
      role: sel.role,
      accessibleName: sel.accessibleName,
      tag: sel.tag,
      viewport: { width: sel.viewport.width, height: sel.viewport.height },
      url: sel.url,
      sensitive: Array.isArray(sel.sensitive) ? sel.sensitive.slice() : [],
      steps: sel.steps.map((s) => ({ action: s.action, target: s.target })),
    };
  }

  // ─────────────────── sayfa anlık görüntüsü ───────────────────
  //
  // Ajan için LLM dostu özet: başlık/adres + etkileşimli öğeler (ref'li) +
  // kısaltılmış görünür metin. Ref'ler DOM'a yazılır, tıklama ref ile yapılır.

  // ── snapshot çekirdeği (SAF: DOM'a dokunmaz) ──
  //
  // Ham kayıt listesini öğe AĞACINA çevirir, ref atar, seçici haritasını ve
  // modele giden HTML benzeri satırları üretir. Ayrı bir kaynak sabiti olması
  // kasıtlı: `tools/browser-bench.mjs` bu metni GERÇEK dosyadan dilimleyip
  // Node'da koşar — tarayıcı açmadan ağacın sözleşmesini ölçebilmek için.
  // (Kopya test değil: kaynak kırılırsa kapı kırılır.)
  //
  // Bu metin bir template literal'ın İÇİNDE yaşıyor: backtick ve `${`
  // kullanılamaz, kaçışlar çift yazılır (\\s, \\n).
  const SNAPSHOT_CORE_SRC = `
    var ROLE_BY_TAG = {
      a: 'link', button: 'button', select: 'combobox', textarea: 'textbox',
      summary: 'disclosure', option: 'option', optgroup: 'group', label: 'text',
      img: 'img', form: 'form', fieldset: 'group', legend: 'text',
      nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo',
      aside: 'complementary', dialog: 'dialog', table: 'table', tr: 'row',
      td: 'cell', th: 'columnheader', ul: 'list', ol: 'list', li: 'listitem',
      p: 'paragraph', h1: 'heading', h2: 'heading', h3: 'heading',
      h4: 'heading', h5: 'heading', h6: 'heading', details: 'group'
    };
    var INPUT_ROLE = {
      checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton',
      submit: 'button', button: 'button', reset: 'button', image: 'button',
      file: 'file-upload', color: 'colorpicker', search: 'searchbox',
      email: 'textbox', tel: 'textbox', url: 'textbox', password: 'textbox',
      text: 'textbox', date: 'date', 'datetime-local': 'date', month: 'date',
      week: 'date', time: 'time'
    };
    // Ağaçta ebeveyn olarak görünmesi gereken yapısal öğeler: bir form alanı
    // kökü olmadan "form > input > button" ilişkisi kurulamaz.
    var CONTAINER_SEL = 'form,fieldset,details,nav,main,header,footer,table,select,ul,ol,[role]';

    function roleFor(tag, type, explicit) {
      if (explicit) return String(explicit).trim().toLowerCase();
      var t = String(tag || '').toLowerCase();
      if (t === 'input') return INPUT_ROLE[String(type || 'text').toLowerCase()] || 'textbox';
      return ROLE_BY_TAG[t] || t;
    }

    function normName(v, max) {
      return String(v == null ? '' : v).replace(/\\s+/g, ' ').trim().slice(0, max || 120);
    }

    function marginOf(rect, vp) {
      var h = (vp && vp.h) || 0;
      if (!rect || (rect.w <= 0 && rect.h <= 0)) return 'viewport';
      if (rect.y + rect.h < 0) return 'above';
      if (rect.y > h) return 'below';
      return 'viewport';
    }

    function stateOf(r) {
      return {
        disabled: !!r.disabled,
        checked: typeof r.checked === 'boolean' ? r.checked : null,
        selected: typeof r.selected === 'boolean' ? r.selected : null,
        expanded: typeof r.expanded === 'boolean' ? r.expanded : null,
        required: !!r.required
      };
    }

    // assignRefs — ref dağıtımı TEK yerde. Bugün sıra sayacı; P4'te kararlı
    // anahtar (backend node id) geldiğinde yalnız burası değişir: aynı anahtar
    // aynı ref'i korur, kaybolan ref yeniden kullanılmaz.
    function assignRefs(nodes, prev) {
      var used = Object.create(null);
      var n = 0;
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        var key = node.key || '';
        var ref = (prev && key) ? prev[key] : '';
        if (!ref || used[ref]) {
          do { n++; ref = 'e' + n; } while (used[ref]);
        }
        used[ref] = 1;
        node.ref = ref;
      }
      return nodes;
    }

    function buildTree(raw, opts) {
      var o = opts || {};
      var list = Array.isArray(raw) ? raw : [];
      var nodes = [];
      for (var i = 0; i < list.length; i++) {
        var r = list[i] || {};
        var rect = r.rect || { x: 0, y: 0, w: 0, h: 0 };
        nodes.push({
          ref: '',
          key: r.key || '',
          role: roleFor(r.tag, r.type, r.role),
          tag: String(r.tag || '').toLowerCase(),
          name: normName(r.name != null ? r.name : r.label, 120),
          value: r.value == null ? null : String(r.value).slice(0, 80),
          depth: 0,
          parent: null,
          interactive: !!r.interactive,
          rect: rect,
          state: stateOf(r),
          flags: {
            isNew: false,
            margin: marginOf(rect, o.viewport),
            shadow: r.shadow || null,
            frame: r.frame || null,
            compound: r.compound || null
          },
          options: r.options || null,
          hint: r.hint || '',
          _parentIdx: typeof r.parentIdx === 'number' ? r.parentIdx : -1
        });
      }
      assignRefs(nodes, o.prev || null);
      for (var k = 0; k < nodes.length; k++) {
        var seen = Object.create(null);
        var p = nodes[k]._parentIdx;
        var d = 0;
        while (p >= 0 && p < nodes.length && !seen[p] && d < 64) {
          seen[p] = 1;
          d++;
          p = nodes[p]._parentIdx;
        }
        nodes[k].depth = d;
        var pi = nodes[k]._parentIdx;
        nodes[k].parent = (pi >= 0 && pi < nodes.length) ? nodes[pi].ref : null;
      }
      return nodes;
    }

    function selectorMapOf(nodes) {
      var m = Object.create(null);
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (!n.ref) continue;
        m[n.ref] = { role: n.role, tag: n.tag, path: n.key || '', backendId: 0 };
      }
      return m;
    }

    // treeLines — modele giden HTML benzeri öğe ağacı. Girinti derinliktir;
    // JSON'da 140 nesne yerine satır başına bir öğe (token bütçesi, P5'in tabanı).
    function treeLines(nodes, opts) {
      var list = Array.isArray(nodes) ? nodes : [];
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var n = list[i];
        var indent = new Array(Math.min(n.depth, 12) + 1).join('  ');
        var parts = ['id=' + n.ref];
        // input'ta ROL yerine TİP yazılır: 'type=email' hem daha kısa hem
        // modelin doldurmak için gerçekten ihtiyaç duyduğu bilgi (plan §4).
        if (n.tag === 'input' && n.type) parts.push('type=' + n.type);
        else if (n.role && n.role !== n.tag) parts.push('role=' + n.role);
        if (n.state.required) parts.push('required');
        if (n.state.disabled) parts.push('disabled');
        if (n.state.checked === true) parts.push('checked');
        if (n.state.selected === true) parts.push('selected');
        if (n.state.expanded !== null) parts.push('expanded=' + n.state.expanded);
        if (n.flags.shadow) parts.push('shadow=' + n.flags.shadow);
        if (n.flags.frame) parts.push('frame="' + n.flags.frame + '"');
        if (n.flags.margin !== 'viewport') parts.push('margin=' + n.flags.margin);
        var head = '<' + n.tag + ' ' + parts.join(' ') + '>';
        if (n.name) head += ' "' + n.name + '"';
        else if (n.value) head += ' "' + n.value + '"';
        out.push(indent + (n.flags.isNew ? '* ' : '') + head);
      }
      return out.join('\\n');
    }
  `;

  const SNAPSHOT_SRC = `(() => {
    ${SNAPSHOT_CORE_SRC}
    const MAX = ${MAX_ELEMENTS};
    const MAX_CONTAINERS = 60;

    // CSS olarak gizli mi? Ekran dışı olmak gizli DEĞİLDİR: ekran dışı öğe
    // ağaca 'margin' bayrağıyla girer (kaydırınca erişilebilir).
    const styleVisible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
    };

    // Erişilebilir ad: aria-labelledby → aria-label → <label> → alt/title →
    // placeholder → görünür metin → değer.
    const accName = (el) => {
      const lb = el.getAttribute('aria-labelledby');
      if (lb) {
        const s = normName(lb.split(/\\s+/).map((id) => {
          const t = document.getElementById(id);
          return t ? (t.textContent || '') : '';
        }).join(' '));
        if (s) return s;
      }
      const al = normName(el.getAttribute('aria-label'));
      if (al) return al;
      if (el.labels && el.labels.length) {
        const s = normName(Array.from(el.labels).map((l) => l.textContent || '').join(' '));
        if (s) return s;
      }
      const at = normName(el.getAttribute('alt') || el.getAttribute('title'));
      if (at) return at;
      const ph = normName(el.getAttribute('placeholder'));
      if (ph) return ph;
      const it = normName(el.innerText || '');
      if (it) return it;
      return normName(el.value || '');
    };

    const bool = (el, attr) => {
      const v = el.getAttribute(attr);
      if (v === null) return false;
      return v !== 'false';
    };

    document.querySelectorAll('[data-remona-ref]').forEach((e) => e.removeAttribute('data-remona-ref'));

    const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=menuitem],[role=switch],[role=option],[role=combobox],[role=searchbox],[role=textbox],[contenteditable=true],[tabindex]:not([tabindex="-1"])';

    // ── Kökler: belge + AÇIK gölge kökleri + erişilebilir çerçeveler ───────
    // document.querySelectorAll gölge kökün ve çerçevenin İÇİNİ görmez.
    // Onları taramazsak ajan "form yok" sanır — oysa form gölge kökün içinde
    // olabilir. KAPALI gölge kökü API'da yoktur (host.shadowRoot null döner):
    // görüyormuş gibi yapmak yalan olurdu, o yüzden ondan söz edilmez.
    const MAX_ROOTS = 32;
    const MAX_FRAME_DEPTH = 2;
    const roots = [{ root: document, shadow: null, frame: null, depth: 0 }];
    const seenRoots = new Set([document]);
    const unreadable = [];
    const frameLabel = (fr) => String(
      fr.getAttribute('title') || fr.getAttribute('name') || fr.id ||
      fr.getAttribute('src') || 'çerçeve'
    ).slice(0, 60);
    for (let i = 0; i < roots.length && roots.length < MAX_ROOTS; i++) {
      const cur = roots[i];
      let all = [];
      try { all = Array.from(cur.root.querySelectorAll('*')); } catch (e) { all = []; }
      for (const el of all) {
        if (roots.length >= MAX_ROOTS) break;
        if (el.shadowRoot && !seenRoots.has(el.shadowRoot)) {
          seenRoots.add(el.shadowRoot);
          roots.push({ root: el.shadowRoot, shadow: 'open', frame: cur.frame, depth: cur.depth });
        }
        const tn = el.tagName;
        if (tn === 'IFRAME' || tn === 'FRAME') {
          if (cur.depth >= MAX_FRAME_DEPTH) {
            unreadable.push({ frame: frameLabel(el), reason: 'iç içe çerçeve sınırı' });
            continue;
          }
          let fdoc = null;
          try { fdoc = el.contentDocument; } catch (e) { fdoc = null; }
          if (!fdoc || !fdoc.documentElement) {
            unreadable.push({ frame: frameLabel(el), reason: 'cross-origin' });
            continue;
          }
          if (!seenRoots.has(fdoc)) {
            seenRoots.add(fdoc);
            roots.push({ root: fdoc, shadow: cur.shadow, frame: frameLabel(el), depth: cur.depth + 1 });
          }
        }
      }
    }

    // Kök içi sıra: ebeveyn/çocuk sırası ve belge sırası için. Farklı köklerin
    // öğeleri compareDocumentPosition ile KARŞILAŞTIRILAMAZ (yanlış/istisna),
    // o yüzden sıra (kök, kök içi konum) çiftinden türetilir.
    const rootIdx = new Map();
    const posOf = new Map();
    roots.forEach((cur, ri) => {
      rootIdx.set(cur.root, ri);
      let all = [];
      try { all = Array.from(cur.root.querySelectorAll('*')); } catch (e) { all = []; }
      all.forEach((el, pi) => { if (!posOf.has(el)) posOf.set(el, pi); });
    });
    const seqOf = (el) => {
      let node = el;
      let guard = 0;
      while (node && guard++ < 32) {
        const rt = node.getRootNode ? node.getRootNode() : null;
        const isRoot = rt === document || (rt && rt.host);
        if (isRoot || rootIdx.has(rt)) {
          const ri = rootIdx.has(rt) ? rootIdx.get(rt) : 0;
          const pi = posOf.has(node) ? posOf.get(node) : -1;
          return ri * 1e6 + (pi < 0 ? 999999 : pi);
        }
        node = node.parentNode;
      }
      return 1e9;
    };

    // Etkileşimli adaylar (kök sırası → belge sırası), CSS-görünür, tavan MAX.
    const keep = new Map();
    let interactive = 0;
    const ordered = [];
    for (const cur of roots) {
      if (interactive >= MAX) break;
      let els = [];
      try { els = Array.from(cur.root.querySelectorAll(SEL)); } catch (e) { els = []; }
      for (const el of els) {
        if (interactive >= MAX) break;
        if (keep.has(el)) continue;
        if (!styleVisible(el)) continue;
        keep.set(el, cur);
        ordered.push(el);
        interactive++;
      }
    }

    // Konteynerler: adayların ataları, ağacın ebeveyn zinciri için. Gölge/çerçeve
    // sınırında parentElement DURUR; sınırı geçmek için host'a / çerçeve
    // öğesine atlanır — yoksa gölge içindeki alan köksüz kalırdı.
    const CONT_SEL = CONTAINER_SEL;
    const hopUp = (node) => {
      if (!node) return null;
      if (node.parentElement) return node.parentElement;
      const rt = node.getRootNode ? node.getRootNode() : null;
      if (rt && rt.host) return rt.host;
      if (rt && rt.defaultView && rt.defaultView.frameElement) return rt.defaultView.frameElement;
      return null;
    };
    const containers = new Set();
    for (const el of Array.from(keep.keys())) {
      let p = hopUp(el);
      let guard = 0;
      while (p && guard++ < 40) {
        if (p.nodeType === 1 && p.matches(CONT_SEL)) containers.add(p);
        p = hopUp(p);
      }
    }
    for (const c of containers) if (!keep.has(c)) ordered.push(c);
    ordered.sort((a, b) => seqOf(a) - seqOf(b));
    const capped = ordered.slice(0, MAX + MAX_CONTAINERS);

    const idx = new Map();
    capped.forEach((el, i) => idx.set(el, i));

    // En yakın DAHİL edilmiş atasal dizin (-1 = kök). Gölge/çerçeve sınırı
    // parentElement'te bittiği için hopUp ile host'a geçilir: gölge içindeki
    // alan host'a bağlanmazsa ağaçta köksüz kalırdı.
    const parentIndexOf = (el) => {
      let p = hopUp(el);
      let guard = 0;
      while (p && guard++ < 40) {
        if (idx.has(p)) return idx.get(p);
        p = hopUp(p);
      }
      return -1;
    };

    const raw = capped.map((el) => {
      const rb = el.getBoundingClientRect();
      const type = el.type || '';
      const meta = keep.get(el) || null;
      const o = {
        tag: el.tagName.toLowerCase(),
        interactive: keep.has(el),
        parentIdx: parentIndexOf(el),
      };
      // Gölge/çerçeve kökeni: ajan "bu alan gölge kökün içinde" ya da "şu
      // çerçevede" bilmeli — yoksa aynı sayfada iki benzer alan karışır.
      if (meta && meta.shadow) o.shadow = meta.shadow;
      if (meta && meta.frame) o.frame = meta.frame;
      if (el.getAttribute('role')) o.role = el.getAttribute('role');
      if (type) o.type = type;
      o.name = accName(el);
      // Konum (CSS piksel, görünür alana göre): ref'li ekran görüntüsünde
      // kutuları çizmek ve modele "e7 şu noktada" diyebilmek için.
      o.rect = { x: Math.round(rb.left), y: Math.round(rb.top), w: Math.round(rb.width), h: Math.round(rb.height) };
      if (el.disabled || bool(el, 'aria-disabled')) o.disabled = true;
      if (typeof el.checked === 'boolean') o.checked = el.checked;
      else if (el.hasAttribute('aria-checked')) o.checked = el.getAttribute('aria-checked') === 'true';
      if (el.hasAttribute('aria-selected')) o.selected = el.getAttribute('aria-selected') === 'true';
      if (el.hasAttribute('aria-expanded')) o.expanded = el.getAttribute('aria-expanded') === 'true';
      if (el.required || bool(el, 'aria-required')) o.required = true;
      if (el.value && typeof el.value === 'string') o.value = el.value;
      return o;
    });

    const nodes = buildTree(raw, { viewport: { w: innerWidth, h: innerHeight } });

    // Ref niteliği yalnız ETKİLEŞİMLİ düğümlere yazılır: konteynerler
    // tıklanmaz, nitelik yazmak sayfayı gereksiz değiştirir.
    nodes.forEach((n, i) => {
      if (n.interactive && capped[i]) capped[i].setAttribute('data-remona-ref', n.ref);
    });

    // Geriye dönük uyum: 'elements' düz listesi AYNEN korunur (panel,
    // snapshotYaml, contextForChat ve dış köprü buna bağlı). Yalnız görünür
    // alandakiler — kaydırma gerektirenler ağaçta 'margin' ile duruyor.
    const elements = [];
    nodes.forEach((n, i) => {
      if (!n.interactive) return;
      if (n.flags.margin !== 'viewport') return;
      if (elements.length >= MAX) return;
      const el = capped[i];
      const o = { ref: n.ref, tag: n.tag, label: n.name };
      o.rect = n.rect;
      if (el.type) o.type = el.type;
      if (el.name) o.name = el.name;
      if (el.id) o.id = el.id;
      if (n.state.disabled) o.disabled = true;
      if (typeof n.state.checked === 'boolean') o.checked = n.state.checked;
      const href = el.getAttribute('href');
      if (href) o.href = href.slice(0, 120);
      elements.push(o);
    });

    return {
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      viewport: { w: innerWidth, h: innerHeight, scrollY: Math.round(scrollY), docH: Math.round(document.documentElement.scrollHeight) },
      mode: 'tree',
      // Kaç kök tarandı (belge + açık gölge kökleri + erişilebilir çerçeveler).
      // Ölçüm kapıları bunu okuyor: 1 ise gölge/çerçeve taraması hiç olmamıştır.
      roots: roots.length,
      // Okunamayan çerçeveler. Boş bırakmak "sayfa boş" gibi okunurdu; ajan
      // göremediği içeriği yok sayıp yanlış sonuca varır. Liste boşsa gerçekten
      // okunamayan çerçeve yoktur.
      unreadable,
      elements,
      nodes,
      tree: treeLines(nodes),
      selectorMap: selectorMapOf(nodes),
      text: String((document.body && document.body.innerText) || '').replace(/\\n{3,}/g, '\\n\\n').slice(0, ${SNAP_TEXT_CHARS}),
    };
  })()`;

  async function pageState(tab) {
    const t = tab || activeTab();
    if (!t) return { ok: false, error: 'tarayıcı paneli kapalı' };
    const sc = scopeOf(t);
    const v = ensureTabView(t);
    if (!v) return { ok: false, error: 'sekme kullanılamıyor' };
    if (!(await waitReady(t))) return { ok: false, error: 'sayfa hazır değil' };
    try {
      const s = await v.executeJavaScript(SNAPSHOT_SRC);
      return {
        ok: true,
        ...s,
        url: currentUrlOf(t) || s.url,
        tab: t.id,
        scope: sc.key,
        index: sc.tabs.indexOf(t) + 1,
        count: sc.tabs.length,
        active: t.id === sc.activeId,
        device: deviceSpec(sc).id,
        tabs: tabInfos(sc),
      };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // ─────────────────── ajan komut yürütücüsü ───────────────────

  function refSelector(params) {
    if (params.ref) {
      const r = String(params.ref).trim();
      if (/^e\d+$/.test(r)) return `[data-remona-ref="${r}"]`;
      return r; // ham CSS/ref karışıksa doğrudan dene
    }
    if (params.selector) return String(params.selector);
    return '';
  }

  // ── sanal imleç ──
  //
  // Ajan sayfaya gerçek fare olayı göndermez (`el.click()` DOM çağrısıdır), bu
  // yüzden kullanıcı ekranda tıklamanın nerede olduğunu göremez. Sayfaya
  // `pointer-events:none` bir imleç katmanı enjekte edip imleci hedefin üstüne
  // taşıyoruz: tıklamada bir dalga, üzerine gelmede sadece konumlanma.
  // Katman her komutta yeniden enjekte edilir (idempotent): sayfa değişince
  // önceki katman uçuyor, komut yine görünür kalmalı.
  const CURSOR_SRC = `(() => {
    const NS = 'http://www.w3.org/2000/svg';
    let el = document.getElementById('__remona_cursor');
    // Sayfa kendi katmanını silmişse (innerHTML yeniden kurulumu) bayrak
    // eskimiştir: yeniden enjekte et, görünmez bir imleç bırakma.
    if (!el && window.__remonaCursor) window.__remonaCursor = null;
    if (window.__remonaCursor && window.__remonaCursor.v === 1) return true;
    if (!el) {
      el = document.createElement('div');
      el.id = '__remona_cursor';
      el.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;opacity:0;transition:opacity .2s ease;';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('width', '24');
      svg.setAttribute('height', '24');
      svg.setAttribute('viewBox', '0 0 20 20');
      svg.style.cssText = 'position:absolute;left:-2px;top:-2px;overflow:visible;filter:drop-shadow(0 1px 2px rgba(0,0,0,.55));transition:transform .16s cubic-bezier(.2,.9,.3,1.25);';
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', 'M2 2 L2 16.4 L6.1 12.6 L8.7 18.4 L11.2 17.1 L8.7 11.6 L14.2 11 Z');
      path.setAttribute('fill', '#ffffff');
      path.setAttribute('stroke', '#101317');
      path.setAttribute('stroke-width', '1.1');
      path.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(path);
      const ring = document.createElement('div');
      ring.style.cssText = 'position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;border:2px solid #4c7dff;opacity:0;transform:scale(.3);';
      el.appendChild(svg);
      el.appendChild(ring);
      (document.body || document.documentElement).appendChild(el);
    }
    const arrow = el.firstChild;
    const ring = el.lastChild;
    let hideTimer = 0;
    const arm = (ms) => {
      clearTimeout(hideTimer);
      el.style.opacity = '1';
      hideTimer = setTimeout(() => { el.style.opacity = '0'; }, ms || 1300);
    };
    window.__remonaCursor = {
      v: 1,
      at(target, y, hold) {
        let x, yy;
        if (typeof target === 'number') { x = target; yy = y; }
        else if (target && target.getBoundingClientRect) {
          const r = target.getBoundingClientRect();
          x = r.left + Math.min(r.width / 2, 40);
          yy = r.top + Math.min(r.height / 2, 20);
        } else return null;
        if (typeof x !== 'number' || typeof yy !== 'number' || isNaN(x) || isNaN(yy)) return null;
        x = Math.max(0, Math.min(window.innerWidth - 2, x));
        yy = Math.max(0, Math.min(window.innerHeight - 2, yy));
        arrow.style.transform = 'translate(' + x + 'px,' + yy + 'px)';
        ring.style.left = (x - 14) + 'px';
        ring.style.top = (yy - 14) + 'px';
        arm(hold);
        return { x: x, y: yy };
      },
      pulse() {
        ring.style.transition = 'none';
        ring.style.opacity = '0.95';
        ring.style.transform = 'scale(.3)';
        void ring.offsetWidth;
        ring.style.transition = 'opacity .42s ease, transform .42s ease';
        ring.style.opacity = '0';
        ring.style.transform = 'scale(1.3)';
        arm(1100);
      },
    };
    return true;
  })()`;

  // Katmanı kur; başarısız olursa komut yine çalışsın (görsel geri bildirim
  // isteğe bağlı, tıklama davranışı değil).
  async function withCursor(v) {
    try { await v.executeJavaScript(CURSOR_SRC); } catch { /* yoksay */ }
  }

  function keySpec(name) {
    const parts = String(name || '').split('+').map((s) => s.trim()).filter(Boolean);
    const mods = [];
    const key = parts.pop() || '';
    for (const p of parts) {
      const l = p.toLowerCase();
      if (l === 'control' || l === 'ctrl') mods.push('control');
      else if (l === 'shift') mods.push('shift');
      else if (l === 'alt') mods.push('alt');
      else if (l === 'meta' || l === 'cmd' || l === 'command') mods.push('meta');
    }
    const mapped = KEYS[key] || KEYS[key.charAt(0).toUpperCase() + key.slice(1)] || key;
    return { keyCode: mapped, modifiers: mods };
  }

  function canGo(t, dir) {
    try { return !!(t && t.view && t.view[dir] && t.view[dir]()); } catch { return false; }
  }

  // wildcardRe — adres deseni: `*` her şeyi eşler, gerisi harfi harfine.
  // Modelin `*/dashboard*` gibi yazması regex kaçışı bilmesini gerektirmez.
  function wildcardRe(pattern) {
    const body = String(pattern || '').split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return new RegExp('^' + body + '$', 'i');
  }

  // setFileInput — <input type=file> değeri JS ile atanamaz (tarayıcı güvenliği);
  // dosya ancak CDP'nin DOM.setFileInputFiles'ı ile seçilir. Dosya yolları main
  // sürecin erişebildiği gerçek yollardır (ajan mutlak yol verir).
  async function setFileInput(t, selector, files) {
    const v = t && t.view;
    if (!v || !v.debugger || typeof v.debugger.attach !== 'function') {
      return { ok: false, error: 'dosya seçimi bu pencerede desteklenmiyor (CDP yok)' };
    }
    let attachedNow = false;
    try {
      if (!t.dbgAttached) {
        try { v.debugger.attach('1.3'); attachedNow = true; } catch { /* zaten bağlı */ }
      }
      const doc = await v.debugger.sendCommand('DOM.getDocument', { depth: 1 });
      const q = await v.debugger.sendCommand('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
      if (!q || !q.nodeId) return { ok: false, error: 'öğe bulunamadı: ' + selector };
      await v.debugger.sendCommand('DOM.setFileInputFiles', { nodeId: q.nodeId, files });
      return { ok: true, tab: t.id, selector, files };
    } catch (e) {
      return { ok: false, error: 'dosya seçilemedi: ' + String((e && e.message) || e) };
    } finally {
      if (attachedNow && !t.touchOn) { try { v.debugger.detach(); } catch { /* yoksay */ } }
    }
  }

  async function exec(cmd, p) {
    p = p || {};
    cmd = String(cmd || '').toLowerCase();
    // Hedef kapsam: ajanın `chat` parametresi (kontrol ucundan gelir) kendi
    // sohbetinin tarayıcısını seçer; parametresiz komutlar görünen kapsamda
    // (kullanıcının aktif sohbeti) çalışır.
    const sc = p.chat ? ensureScope(String(p.chat)) : activeScope();
    const vis = isActiveScope(sc);

    // ── panel/sekme yönetimi + gözlem: webview ya da hazır sayfa gerektirmez ──
    switch (cmd) {
      case 'help':
        return {
          ok: true,
          usage: 'kontrol ucu: GET /state, /text, /console, /tabs, /selection, /snapshot; POST /goto, /click, /type, /press, /scroll, /eval, /back, /forward, /reload, /stop, /tab_open, /tab_select, /tab_close, /device, /panel, /shot, /wait, /waitfor, /hover, /drag, /select_option',
          scope: sc.key,
          scopes: Array.from(state.scopes.keys()),
          tabs: tabInfos(sc),
          device: deviceSpec(sc).id,
        };
      case 'panel': {
        const want = p.open === undefined ? true : !!p.open;
        // KAPSAM SÖZLEŞMESİ: komut hedef kapsamın panelini açar. Arka plan
        // kapsamı için pencere/odak ÇALINMAZ (kullanıcı başka sohbete bakıyor
        // olabilir): kapsam "açık" işaretlenir, sayfa canlı tutulur, dock
        // görünürlüğü değişmez ve yanıt bunu `background:true` ile söyler.
        if (want) {
          if (vis) {
            open();
            try { if (window.remona && window.remona.focusWindow) window.remona.focusWindow(); } catch { /* yoksay */ }
          } else {
            sc.everOpened = true;
            sc.open = true;
            const t = activeTab(sc);
            if (t) ensureTabView(t);
          }
        } else if (vis) close();
        else sc.open = false;
        return {
          ok: true,
          open: sc.open,
          scope: sc.key,
          background: !vis,
          visible: vis && paneVisible(),
          tabs: tabInfos(sc),
        };
      }
      case 'tabs':
        return { ok: true, scope: sc.key, active: sc.activeId, device: deviceSpec(sc).id, tabs: tabInfos(sc) };
      // D14 — son öğe seçiminin METAVERİSİ. Görüntü data URL'i, alan değeri
      // ve serbest metin DÖNMEZ; `browser/observe.js` ile aynı beyaz liste.
      case 'selection': {
        // KAPSAM: seçim hangi sohbette yapıldıysa yalnız o kapsam okur.
        const sel = state.elem && state.elem.scopeKey === sc.key ? selectionMetadata() : null;
        return { ok: true, scope: sc.key, selection: sel };
      }
      case 'tab_open': {
        const url = normalizeUrl(p.url || p.href || '') || newTabUrl();
        const r = createTab(sc, url, { activate: p.active !== false });
        if (!r.ok) return r;
        const t = r.tab;
        // Arka planda açılsa da sayfa yüklenmeye başlar (ajan sekmeyi sonradan
        // öne aldığında hazır olsun).
        ensureTabView(t);
        await waitReady(t);
        await waitForLoad(t, p.timeoutMs);
        return { ok: true, tab: t.id, url: currentUrlOf(t) || t.url, title: t.title, active: t.id === sc.activeId, tabs: tabInfos(sc) };
      }
      case 'tab_select': {
        const ref = p.tab === undefined ? (p.id || p.index) : p.tab;
        const t = resolveTab(sc, ref);
        if (!t) return { ok: false, error: 'sekme bulunamadı: ' + ref + ' — `tabs` ile listele' };
        const r = activateTab(sc, t.id);
        if (!r.ok) return r;
        if (t.view) await waitReady(t);
        return { ok: true, tab: t.id, url: currentUrlOf(t) || t.url, title: t.title, tabs: tabInfos(sc) };
      }
      case 'tab_close': {
        const ref = p.tab === undefined ? (p.id || p.index) : p.tab;
        const t = resolveTab(sc, ref);
        if (!t) return { ok: false, error: 'sekme bulunamadı: ' + ref };
        return closeTabIn(sc, t.id);
      }
      case 'device':
      case 'mobile': {
        const raw = String(p.device || p.preset || '');
        const on = p.on === false ? 'off' : (p.on === true ? 'on' : raw);
        const parsed = parseDeviceInput(on, p.width, p.height, deviceSpec(sc).on);
        if (!parsed.ok) return { ok: false, error: parsed.error };
        const res = setDevice(parsed.id, {
          width: parsed.width, height: parsed.height, ua: p.ua, reload: p.reload !== false,
          chat: sc.key,   // yalnız bu sohbetin sekmeleri değişir/yenilenir
          remember: false, // ajan ölçümü kalıcı görünümü DEĞİŞTİRMEZ
        });
        res.tabs = tabInfos(sc);
        return res;
      }
      case 'wait': {
        const ms = clamp(Number(p.ms) || 500, 100, 10000);
        await sleep(ms);
        return { ok: true, waitedMs: ms };
      }
      // ── gözlem komutları (oturum katmanı; sayfa/sekme gerektirmez) ──
      // Ağ istekleri, indirmeler ve çerezler bu sohbetin oturumundan gelir
      // (partition); komut `chat` ile başka sohbete yöneltilebilir.
      case 'network': {
        if (!observeAvailable()) return { ok: false, error: 'ağ gözlemi bu pencerede kapalı' };
        const r = await observeCall('network', {
          limit: clamp(Number(p.limit) || 60, 1, 400),
          failedOnly: p.failedOnly === true || p.failed === true,
          type: p.type ? String(p.type) : '',
          contains: p.contains ? String(p.contains) : '',
        }, sc);
        if (r.ok === false) return r;
        return {
          ok: true,
          scope: sc.key,
          partition: r.partition,
          total: r.total,
          failed: r.failed,
          dropped: r.dropped,
          requests: r.requests || [],
        };
      }
      case 'downloads': {
        if (!observeAvailable()) return { ok: false, error: 'indirme gözlemi bu pencerede kapalı' };
        const r = await observeCall('downloads', { limit: clamp(Number(p.limit) || 50, 1, 100) }, sc);
        if (r.ok === false) return r;
        return { ok: true, scope: sc.key, partition: r.partition, total: r.total, downloads: r.downloads || [], dir: r.dir || '' };
      }
      case 'cookies': {
        if (!observeAvailable()) return { ok: false, error: 'çerez gözlemi bu pencerede kapalı' };
        // Değerler DIŞARI VERİLMEZ (yalnız ad/alan/uzunluk): çerez değeri oturum
        // jetonudur, modele taşınması gerekmez.
        const r = await observeCall('cookies', { domain: p.domain ? String(p.domain) : '' }, sc);
        return r.ok === false ? r : { ok: true, scope: sc.key, partition: r.partition, total: r.total, cookies: r.cookies || [] };
      }
      case 'storage':
      case 'clear_storage': {
        const what = String(p.what || 'all').toLowerCase();
        if (!['cookies', 'cache', 'storage', 'all'].includes(what)) {
          return { ok: false, error: 'what: cookies | cache | storage | all' };
        }
        if (!observeAvailable()) return { ok: false, error: 'oturum deposu bu pencerede temizlenemiyor' };
        const r = await observeCall('clear', { what }, sc);
        if (r.ok !== false) { sc.net = []; sc.netTotal = 0; sc.netFailed = 0; }
        return r.ok === false ? r : { ok: true, scope: sc.key, partition: r.partition, cleared: r.cleared };
      }
    }

    // Ajanın sayfa komutu görünür kapsamda çalışıyorsa paneli AÇ. Kapalı panelde
    // webview katmanı hiç kurulmadığı için komut "panel kapalı" deyip boşa
    // düşerdi: ajanın gezdiği sayfa kullanıcıya hiç görünmezdi. Arka plan
    // kapsamda (p.chat) odak çalınmaz — o sekmeler zaten canlıdır.
    if (!sc.open && vis) open();

    // ── sayfa komutları: hedef sekme (varsayılan: kapsamın aktif sekmesi) ──
    const t = resolveTab(sc, p.tab);
    if (!t) {
      return { ok: false, error: 'sekme bulunamadı: ' + p.tab + ' — `tabs` ile sekme listesini al' };
    }
    const v = ensureTabView(t);
    if (!v) return { ok: false, error: 'tarayıcı paneli kullanılamıyor' };
    if (!(await waitReady(t))) return { ok: false, error: 'sayfa hazır değil (yükleniyor ya da panel kapalı)' };

    const run = (code) => v.executeJavaScript(code);
    try {
      switch (cmd) {
        case 'state':
          return await pageState(t);
        case 'text': {
          const s = await pageState(t);
          return s.ok ? { ok: true, tab: t.id, scope: sc.key, url: s.url, title: s.title, text: s.text } : s;
        }
        case 'console':
          return { ok: true, tab: t.id, scope: sc.key, messages: t.logs.slice(-120).map((l) => ({ level: l.level, text: l.text })) };
        case 'shot':
          return await screenshot({ save: true, name: p.name, tab: t, inline: p.inline === true, annotate: p.annotate === true });
        case 'evidence': {
          // C09 — hedef bağlamı döndür; iki genişlikte yakalamayı ana süreç
          // webContents.debugger ile yapar (view/debugger orada güvenilir).
          const phase = String(p.phase || '');
          if (phase !== 'before' && phase !== 'after') {
            return { ok: false, error: 'kanıt phase "before"|"after" olmalı' };
          }
          if (!(await waitReady(t))) return { ok: false, error: 'sayfa hazır değil' };
          const v = t.view;
          const id = v && typeof v.getWebContentsId === 'function' ? Number(v.getWebContentsId()) : 0;
          if (!Number.isInteger(id) || id <= 0) {
            return { ok: false, error: 'sekme webContents kimliği yok' };
          }
          return {
            ok: true, phase, tab: t.id, scope: sc.key,
            url: currentUrlOf(t) || t.url, title: t.title, webContentsId: id,
          };
        }
        case 'visual': {
          // E13 — üç genişlikte görsel regresyon: hedef bağlamı + erişilebilirlik
          // ağacı. Piksel karelerini ana süreç webContents.debugger ile alır.
          const phase = String(p.phase || '');
          if (phase !== 'before' && phase !== 'after') {
            return { ok: false, error: 'görsel phase "before"|"after" olmalı' };
          }
          if (!(await waitReady(t))) return { ok: false, error: 'sayfa hazır değil' };
          const v = t.view;
          const id = v && typeof v.getWebContentsId === 'function' ? Number(v.getWebContentsId()) : 0;
          if (!Number.isInteger(id) || id <= 0) {
            return { ok: false, error: 'sekme webContents kimliği yok' };
          }
          const s = await pageState(t);
          if (!s || s.ok === false) return { ok: false, error: (s && s.error) || 'sayfa okunamadı' };
          const a11y = (Array.isArray(s.nodes) ? s.nodes : []).slice(0, 2000).map((n) => ({
            key: String(n.key || ''),
            role: String(n.role || ''),
            tag: String(n.tag || ''),
            name: String(n.name || ''),
            interactive: n.interactive === true,
          }));
          return {
            ok: true, phase, tab: t.id, scope: sc.key,
            url: s.url || currentUrlOf(t) || t.url, title: s.title || t.title,
            webContentsId: id, a11y,
          };
        }
        case 'goto': {
          if (p.newTab === true || p.newtab === true) {
            const r = createTab(sc, normalizeUrl(p.url || p.href || '') || newTabUrl(), { activate: true });
            if (!r.ok) return r;
            ensureTabView(r.tab);
            await waitReady(r.tab);
            await waitForLoad(r.tab, p.timeoutMs);
            return { ok: true, tab: r.tab.id, url: currentUrlOf(r.tab) || r.tab.url, title: r.tab.title, newTab: true, tabs: tabInfos(sc) };
          }
          return await navigateTo(t, p.url || p.href || '', p.timeoutMs);
        }
        case 'back':
        case 'forward':
        case 'reload': {
          const dir = cmd === 'back' ? 'canGoBack' : 'canGoForward';
          if (cmd !== 'reload' && !canGo(t, dir)) {
            return { ok: false, error: cmd === 'back' ? 'geri gidilecek sayfa yok' : 'ileri gidilecek sayfa yok' };
          }
          await waitUntilIdle(t, p.timeoutMs); // uçuştaki istek iptal edilmesin
          if (cmd !== 'reload' && !canGo(t, dir)) {
            return { ok: false, error: cmd === 'back' ? 'geri gidilecek sayfa yok' : 'ileri gidilecek sayfa yok' };
          }
          t.load = { state: 'queued', target: '', from: currentUrlOf(t) || '', startedAt: Date.now(), settledAt: 0, error: '' };
          try {
            if (cmd === 'back') v.goBack();
            else if (cmd === 'forward') v.goForward();
            else v.reload();
          } catch (e) {
            loadReset(t);
            return { ok: false, error: String((e && e.message) || e) };
          }
          await waitForLoad(t, p.timeoutMs || 10000);
          return { ok: true, tab: t.id, url: currentUrlOf(t), title: t.title };
        }
        case 'stop':
          if (v.stop) v.stop();
          loadReset(t);
          if (vis && t.id === sc.activeId) updateNav();
          return { ok: true, tab: t.id };
        case 'snapshot':
        case 'aria_snapshot': {
          const s = await pageState(t);
          if (!s.ok) return s;
          const yaml = snapshotYaml(s);
          return { ok: true, tab: t.id, scope: sc.key, url: s.url, title: s.title, snapshot: yaml, yaml, elements: s.elements };
        }
        case 'click': {
          const sel = refSelector(p);
          await withCursor(v);
          const code = sel
            ? `(() => { const el = document.querySelector(${JSON.stringify(sel)});
                if (!el) return { ok: false, error: 'öğe bulunamadı: ' + ${JSON.stringify(sel)} };
                el.scrollIntoView({ block: 'center', inline: 'center' });
                if (el.focus) try { el.focus(); } catch (e) {}
                const C = window.__remonaCursor;
                if (C) C.at(el, 0, 1400);
                const t = el.tagName.toLowerCase();
                const lbl = String(el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80);
                el.click();
                if (C) C.pulse();
                return { ok: true, clicked: t, label: lbl }; })()`
            : `(() => { const x = ${Number(p.x) || 0}, y = ${Number(p.y) || 0};
                const el = document.elementFromPoint(x, y);
                if (!el) return { ok: false, error: 'koordinatta öğe yok' };
                const C = window.__remonaCursor;
                if (C) C.at(x, y, 1400);
                el.click();
                if (C) C.pulse();
                return { ok: true, clicked: el.tagName.toLowerCase() }; })()`;
          const r = await run(code);
          await sleep(350); // SPA tepkisi için kısa bekleme
          return r;
        }
        case 'hover': {
          const sel = refSelector(p);
          if (!sel) return { ok: false, error: 'ref ya da selector gerekli' };
          await withCursor(v);
          const code = `(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return { ok: false, error: 'öğe bulunamadı: ' + ${JSON.stringify(sel)} };
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const rect = el.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const C = window.__remonaCursor;
            if (C) C.at(x, y, 2000);
            const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y };
            el.dispatchEvent(new MouseEvent('mouseenter', opts));
            el.dispatchEvent(new MouseEvent('mouseover', opts));
            el.dispatchEvent(new MouseEvent('mousemove', opts));
            const lbl = String(el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80);
            return { ok: true, hovered: el.tagName.toLowerCase(), label: lbl };
          })()`;
          const r = await run(code);
          await sleep(200);
          return r;
        }
        case 'drag': {
          const startSel = refSelector({ ref: p.startRef, selector: p.startSelector || p.startElement });
          const endSel = refSelector({ ref: p.endRef, selector: p.endSelector || p.endElement });
          if (!startSel || !endSel) return { ok: false, error: 'başlangıç ve hedef öğe ref/seçici gerekli' };
          await withCursor(v);
          // async: imleç kaynağa gidip hedefe yürür, bırakma akışı bunun
          // ardından gerçekleşir — kullanıcı sürüklemeyi gerçekten görür.
          const code = `(async () => {
            const src = document.querySelector(${JSON.stringify(startSel)});
            const dst = document.querySelector(${JSON.stringify(endSel)});
            if (!src) return { ok: false, error: 'kaynak öğe bulunamadı' };
            if (!dst) return { ok: false, error: 'hedef öğe bulunamadı' };
            src.scrollIntoView({ block: 'center' });
            const C = window.__remonaCursor;
            if (C) { C.at(src, 0, 1600); C.pulse(); await new Promise((r) => setTimeout(r, 220)); C.at(dst, 0, 1600); C.pulse(); }
            const dt = new DataTransfer();
            src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
            dst.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
            dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
            dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
            src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
            return { ok: true, from: src.tagName.toLowerCase(), to: dst.tagName.toLowerCase() };
          })()`;
          const r = await run(code);
          await sleep(300);
          return r;
        }
        case 'select_option':
        case 'select': {
          const sel = refSelector(p);
          if (!sel) return { ok: false, error: 'ref ya da selector gerekli' };
          const values = Array.isArray(p.values) ? p.values : (p.value !== undefined ? [String(p.value)] : []);
          await withCursor(v);
          const code = `(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return { ok: false, error: 'öğe bulunamadı' };
            el.scrollIntoView({ block: 'center' });
            const C = window.__remonaCursor;
            if (C) C.at(el, 0, 1600);
            if (el.tagName.toLowerCase() !== 'select') return { ok: false, error: 'öğe bir <select> değil' };
            const targetVals = ${JSON.stringify(values.map(String))};
            let changed = false;
            for (const opt of Array.from(el.options)) {
              const match = targetVals.includes(opt.value) || targetVals.includes(opt.text.trim());
              if (match) { opt.selected = true; changed = true; }
              else if (!el.multiple) { opt.selected = false; }
            }
            if (changed) {
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return { ok: true, selected: Array.from(el.selectedOptions).map((o) => o.value) };
          })()`;
          const r = await run(code);
          await sleep(200);
          return r;
        }
        case 'type': {
          const sel = refSelector(p);
          if (!sel) return { ok: false, error: 'ref ya da selector gerekli' };
          const text = String(p.text === undefined ? '' : p.text);
          await withCursor(v);
          const code = `(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return { ok: false, error: 'öğe bulunamadı' };
            el.scrollIntoView({ block: 'center' });
            if (el.focus) try { el.focus(); } catch (e) {}
            const C = window.__remonaCursor;
            if (C) C.at(el, 0, 1600);
            const text = ${JSON.stringify(text)};
            // React/Vue kontrollü girdiler native setter'ı ister: değeri
            // doğrudan atamak framework'ün durumunu güncellemez.
            const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
              : (el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype);
            const desc = Object.getOwnPropertyDescriptor(proto, 'value')
              || Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value');
            if (el.isContentEditable) { el.innerText = text; }
            else if (desc && desc.set) { desc.set.call(el, text); }
            else { el.value = text; }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true, tag: el.tagName.toLowerCase(), value: String(el.value === undefined ? '' : el.value).slice(0, 120) };
          })()`;
          const r = await run(code);
          if (r && r.ok && p.submit) {
            v.focus();
            const submitted = await run(`(() => {
              const el = document.querySelector(${JSON.stringify(sel)});
              if (!el) return { ok: false };
              const form = el.form || (el.closest && el.closest('form'));
              if (form && form.requestSubmit) { form.requestSubmit(); return { ok: true, via: 'form' }; }
              if (form && form.submit) { form.submit(); return { ok: true, via: 'form.submit' }; }
              return { ok: false };
            })()`);
            if (!submitted || !submitted.ok) {
              await v.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
              await v.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
            }
            await sleep(400);
          }
          return r;
        }
        case 'press': {
          const { keyCode, modifiers } = keySpec(p.key);
          if (!keyCode) return { ok: false, error: 'tuş adı yok' };
          v.focus();
          const base = { keyCode, modifiers };
          await v.sendInputEvent({ type: 'keyDown', ...base });
          await v.sendInputEvent({ type: 'char', keyCode: keyCode.length === 1 ? keyCode : '', modifiers });
          await v.sendInputEvent({ type: 'keyUp', ...base });
          await sleep(200);
          return { ok: true, key: keyCode, modifiers };
        }
        case 'scroll': {
          const sel = refSelector(p);
          if (sel) {
            return await run(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
              if (!el) return { ok: false, error: 'öğe bulunamadı' };
              el.scrollIntoView({ block: 'center' }); return { ok: true }; })()`);
          }
          const dy = Number(p.dy === undefined ? 600 : p.dy);
          return await run(`(() => { window.scrollBy(0, ${dy}); return { ok: true, scrollY: Math.round(scrollY) }; })()`);
        }
        case 'eval': {
          const src = String(p.js || p.code || '');
          if (!src) return { ok: false, error: 'js boş' };
          const code = `(() => { const __s = ${JSON.stringify(src)};
            try {
              let v; try { v = eval(__s); } catch (e1) { v = (new Function(__s))(); }
              return { ok: true, value: JSON.parse(JSON.stringify(v === undefined ? null : v)) };
            } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } })()`;
          return await run(code);
        }
        case 'waitfor':
        case 'wait_for': {
          const sel = refSelector(p);
          if (!sel) return { ok: false, error: 'selector gerekli' };
          const timeout = clamp(Number(p.timeoutMs) || 10000, 500, 60000);
          const code = `new Promise((res) => { const t0 = Date.now();
            const tick = () => {
              if (document.querySelector(${JSON.stringify(sel)})) return res({ ok: true, foundMs: Date.now() - t0 });
              if (Date.now() - t0 > ${timeout}) return res({ ok: false, error: 'zaman aşımı: ' + ${JSON.stringify(sel)} });
              setTimeout(tick, 120);
            }; tick(); })`;
          const r = await run(code);
          if (r && r.ok) {
            const snap = await pageState(t); // yeni ref'ler için anlık görüntüyü tazele
            return { ...r, tab: t.id, url: snap.url, elements: snap.elements || [] };
          }
          return r;
        }
        case 'full_page':
        case 'full_shot': {
          const r = await screenshot({ save: true, name: p.name, tab: t, inline: p.inline === true, full: true, annotate: p.annotate === true });
          if (r.ok && r.fullFallback) r.note = 'tam sayfa alınamadı (CDP yok) — yalnız görünür alan kaydedildi';
          return r;
        }
        case 'pdf': {
          const r = await printPdf(t, {
            name: p.name || p.filename,
            landscape: p.landscape === true,
            pageSize: p.pageSize,
            background: p.background,
          });
          return r.ok ? { ...r, tab: t.id, scope: sc.key, url: currentUrlOf(t), title: t.title } : r;
        }
        case 'attr': {
          const sel = refSelector(p);
          if (!sel) return { ok: false, error: 'ref ya da selector gerekli' };
          const code = `(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            if (!el) return { ok: false, error: 'öğe bulunamadı: ' + ${JSON.stringify(sel)} };
            const attrs = {};
            for (const a of Array.from(el.attributes || [])) attrs[a.name] = String(a.value).slice(0, 300);
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            const out = {
              ok: true,
              tag: el.tagName.toLowerCase(),
              attrs,
              text: String(el.innerText || el.value || '').trim().slice(0, 400),
              rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
              style: { display: cs.display, visibility: cs.visibility, opacity: cs.opacity, color: cs.color, background: cs.backgroundColor, fontSize: cs.fontSize, fontWeight: cs.fontWeight },
              disabled: !!el.disabled,
            };
            if (typeof el.checked === 'boolean') out.checked = el.checked;
            return out;
          })()`;
          return await run(code);
        }
        case 'wait_for_text': {
          const needle = String(p.text || '');
          if (!needle) return { ok: false, error: 'text gerekli' };
          const timeout = clamp(Number(p.timeoutMs) || 10000, 500, 60000);
          const code = `new Promise((res) => { const t0 = Date.now(); const needle = ${JSON.stringify(needle.toLowerCase())};
            const tick = () => {
              const body = String((document.body && document.body.innerText) || '').toLowerCase();
              if (body.includes(needle)) return res({ ok: true, foundMs: Date.now() - t0 });
              if (Date.now() - t0 > ${timeout}) return res({ ok: false, error: 'metin görünmedi: ' + ${JSON.stringify(needle)} });
              setTimeout(tick, 150);
            }; tick(); })`;
          const r = await run(code);
          if (r && r.ok) return { ok: true, tab: t.id, scope: sc.key, url: currentUrlOf(t), text: needle, foundMs: r.foundMs };
          return r;
        }
        case 'wait_for_url': {
          const pat = String(p.url || p.pattern || '');
          if (!pat) return { ok: false, error: 'url deseni gerekli (örn. */dashboard*)' };
          const rx = wildcardRe(pat);
          const timeout = clamp(Number(p.timeoutMs) || 15000, 500, 60000);
          const t0 = Date.now();
          let cur = currentUrlOf(t);
          while (!rx.test(cur) && Date.now() - t0 < timeout) {
            await sleep(150);
            cur = currentUrlOf(t);
          }
          if (!rx.test(cur)) {
            return { ok: false, error: `adres uyuşmadı (${pat}) — şu an: ${cur}`, url: cur };
          }
          return { ok: true, tab: t.id, scope: sc.key, url: cur, title: t.title, waitedMs: Date.now() - t0 };
        }
        case 'upload': {
          const sel = refSelector(p);
          const files = Array.isArray(p.files) ? p.files.map(String) : (p.file ? [String(p.file)] : []);
          if (!sel) return { ok: false, error: 'ref ya da selector gerekli' };
          if (!files.length) return { ok: false, error: 'files gerekli (dosya yolları)' };
          return await setFileInput(t, sel, files);
        }
        case 'frames': {
          const code = `(() => {
            const out = [{ name: '(ana çerçeve)', url: location.href, sameOrigin: true }];
            for (const f of Array.from(document.querySelectorAll('iframe,frame'))) {
              let same = false;
              try { same = !!f.contentDocument; } catch (e) { same = false; }
              out.push({ name: f.name || f.id || '', url: f.src || '(about:blank)', sameOrigin: same });
            }
            return { ok: true, frames: out };
          })()`;
          const r = await run(code);
          return r && r.ok ? { ...r, tab: t.id, scope: sc.key } : r;
        }
        default:
          return { ok: false, error: 'bilinmeyen komut: ' + cmd };
      }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // snapshotYaml — BrowserMCP'nin beklediği YAML benzeri erişilebilirlik özeti.
  function snapshotYaml(s) {
    const lines = [];
    if (s.title) lines.push(`- heading "${String(s.title).replace(/"/g, '\\"')}" [level=1]`);
    for (const el of (s.elements || [])) {
      const tag = (el.tag || '').toLowerCase();
      const type = (el.type || '').toLowerCase();
      const lbl = (el.label || '').replace(/"/g, '\\"');
      let role = `${tag} "${lbl}"`;
      if (tag === 'a') role = `link "${lbl}"`;
      else if (tag === 'button') role = `button "${lbl}"`;
      else if (tag === 'input') {
        if (type === 'checkbox') role = `checkbox "${lbl}" [checked=${!!el.checked}]`;
        else if (type === 'radio') role = `radio "${lbl}" [checked=${!!el.checked}]`;
        else if (type === 'button' || type === 'submit') role = `button "${lbl}"`;
        else role = `textbox "${lbl}"`;
      } else if (tag === 'textarea') role = `textbox "${lbl}"`;
      else if (tag === 'select') role = `combobox "${lbl}"`;
      lines.push(`- ${role}${el.ref ? ` [ref=${el.ref}]` : ''}`);
    }
    return lines.join('\n');
  }

  // ─────────────────────────── sohbet entegrasyonu ───────────────────────────

  async function contextForChat() {
    const s = await pageState();
    if (!s.ok) return '';
    const els = (s.elements || []).slice(0, 40)
      .map((e) => `  ${e.ref} ${e.tag}${e.type ? '[' + e.type + ']' : ''} ${e.label}`)
      .join('\n');
    return [
      `[Tarayıcı sayfası: ${s.title || ''} — ${s.url}]`,
      els ? 'Etkileşimli öğeler:\n' + els : '',
      'Metin:\n' + String(s.text || '').slice(0, 2500),
    ].filter(Boolean).join('\n');
  }

  // ─────────────────────────── klavye kısayolları ───────────────────────────

  // Webview içindeyken (sayfaya odaklıyken) tarayıcı kısayolları: main süreç
  // before-input-event ile yakalar ve buraya yollar (bkz. main.js).
  function handleShortcut(name) {
    const sc = activeScope();
    switch (name) {
      case 'new_tab':
        open();
        createTab(sc, newTabUrl(), { activate: true });
        setTimeout(() => { const i = $('#bpUrl'); if (i) i.focus(); }, 20);
        break;
      case 'close_tab': {
        const t = activeTab(sc);
        if (t) closeTabIn(sc, t.id);
        break;
      }
      case 'reopen_tab': reopenClosed(); break;
      case 'focus_url':
        open();
        setTimeout(() => { const i = $('#bpUrl'); if (i) { i.focus(); if (i.select) i.select(); } }, 20);
        break;
      case 'next_tab': cycleTab(1); break;
      case 'prev_tab': cycleTab(-1); break;
      case 'find': openFind(); break;
      case 'zoom_in': zoomStep(1); break;
      case 'zoom_out': zoomStep(-1); break;
      case 'zoom_reset': zoomStep(0); break;
      case 'reload': {
        const t = activeTab(sc);
        if (t && t.view) { try { t.view.reload(); } catch { /* yoksay */ } }
        break;
      }
      case 'back': { const t = activeTab(sc); if (canGo(t, 'canGoBack')) t.view.goBack(); break; }
      case 'forward': { const t = activeTab(sc); if (canGo(t, 'canGoForward')) t.view.goForward(); break; }
      default: {
        const m = /^tab_([1-9])$/.exec(name || '');
        if (m) { const t = sc.tabs[Number(m[1]) - 1]; if (t) activateTab(sc, t.id); }
      }
    }
  }

  function bindShortcuts() {
    document.addEventListener('keydown', (e) => {
      if (!activeScope().open || !paneVisible()) return;
      const k = e.key.toLowerCase();
      // Bul çubuğu açıkken Esc kapatır (panel kısayollarından önce).
      if (e.key === 'Escape' && findBarOpen()) { e.preventDefault(); closeFind(); return; }
      // Alt+←/→: geri/ileri (tarayıcı standardı); F5: yenile
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        handleShortcut(e.key === 'ArrowLeft' ? 'back' : 'forward');
        return;
      }
      if (e.key === 'F5') { e.preventDefault(); handleShortcut('reload'); return; }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      if (k === 'f' && !e.shiftKey) { e.preventDefault(); openFind(); return; }
      if (k === 'r' && !e.shiftKey) { e.preventDefault(); handleShortcut('reload'); return; }
      if (k === 't' && e.shiftKey) { e.preventDefault(); reopenClosed(); return; }
      if (k === 't' && !e.shiftKey) { e.preventDefault(); newTabUser(newTabUrl(), { activate: true }); return; }
      if (k === 'w' && !e.shiftKey) {
        e.preventDefault();
        const t = activeTab();
        if (t) closeTabIn(activeScope(), t.id);
        return;
      }
      if (k === 'l' && !e.shiftKey) {
        e.preventDefault();
        const i = $('#bpUrl');
        if (i) { i.focus(); if (i.select) i.select(); }
        return;
      }
      // Yakınlaştırma: Ctrl + [ + / = / - / 0 ]
      if (e.key === '+' || e.key === '=' || k === 'add') { e.preventDefault(); zoomStep(1); return; }
      if (e.key === '-' || k === 'subtract') { e.preventDefault(); zoomStep(-1); return; }
      if (e.key === '0' && !e.shiftKey) { e.preventDefault(); zoomStep(0); return; }
      if (e.key === 'Tab') { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); return; }
      if (/^[1-9]$/.test(e.key) && !e.shiftKey) {
        const sc = activeScope();
        const t = sc.tabs[Number(e.key) - 1];
        if (t) { e.preventDefault(); activateTab(sc, t.id); }
      }
    });
  }

  // ─────────────────────────── init ───────────────────────────

  function bindChrome() {
    $('#bpClose').onclick = () => close();
    $('#bpGo').onclick = () => loadUrl($('#bpUrl').value);
    $('#bpUrl').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        // Alt+Enter: adresi YENİ sekmede aç (gerçek tarayıcı davranışı).
        if (e.altKey) {
          const u = normalizeUrl($('#bpUrl').value);
          if (u) { const r = createTab(activeScope(), u, { activate: true }); if (r.ok) urlDirty = false; }
          return;
        }
        loadUrl($('#bpUrl').value);
      }
      if (e.key === 'Escape') { urlDirty = false; syncUrlFromView(); $('#bpUrl').blur(); }
    });
    $('#bpUrl').addEventListener('input', () => { urlDirty = true; });
    $('#bpUrl').addEventListener('blur', () => { urlDirty = false; syncUrlFromView(); });
    $('#bpBack').onclick = () => {
      const t = activeTab();
      if (canGo(t, 'canGoBack')) { t.view.goBack(); updateNav(); }
    };
    $('#bpFwd').onclick = () => {
      const t = activeTab();
      if (canGo(t, 'canGoForward')) { t.view.goForward(); updateNav(); }
    };
    $('#bpReload').onclick = () => { const t = activeTab(); if (t && t.view) t.view.reload(); };
    $('#bpStop').onclick = () => { const t = activeTab(); if (t && t.view && t.view.stop) t.view.stop(); };
    $('#bpDevTools').onclick = () => { const t = activeTab(); if (t && t.view && t.view.openDevTools) t.view.openDevTools(); };
    $('#bpConsoleBtn').onclick = () => toggleConsole();
    $('#bpClearConsole').onclick = () => clearDrawer();
    document.querySelectorAll('.bpc-tab-btn').forEach((b) => {
      b.onclick = () => selectDrawer(b.getAttribute('data-bpc'));
    });
    // Şerit klavye sözleşmesi: ok tuşları odağı sekmeler arasında gezdirir ve
    // gezerken seçer (roving tabindex: sekme sırasında yalnız aktif sekme var).
    const drawerBar = document.querySelector('.bpc-tabs');
    if (drawerBar) {
      drawerBar.addEventListener('keydown', (ev) => {
        if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft' && ev.key !== 'Home' && ev.key !== 'End') return;
        const tabs = [...drawerBar.querySelectorAll('.bpc-tab-btn')];
        const i = tabs.indexOf(document.activeElement);
        if (i < 0) return;
        ev.preventDefault();
        const next = ev.key === 'Home' ? 0
          : ev.key === 'End' ? tabs.length - 1
            : ev.key === 'ArrowRight' ? (i + 1) % tabs.length
              : (i - 1 + tabs.length) % tabs.length;
        const btn = tabs[next];
        btn.focus();
        selectDrawer(btn.getAttribute('data-bpc'));
      });
    }
    $('#bpPick').onclick = () => togglePicker();
    // Kullanıcı düğmeleri kareyi PANELDE gösterir (origin:'user'); ajan karesi
    // ekrana çıkmaz. Aynı fonksiyon, iki farklı yüz.
    $('#bpShot').onclick = () => screenshot({ save: true, origin: 'user' });
    $('#bpFullShot').onclick = () => screenshot({ save: true, full: true, origin: 'user' });
    $('#bpPdf').onclick = async () => {
      const t = activeTab();
      if (!t) return;
      const r = await printPdf(t, {});
      toastLocal(r.ok ? 'PDF kaydedildi: ' + r.path : (r.error || 'PDF üretilemedi'), r.ok ? '' : 'err');
    };
    $('#bpShotSave').onclick = async () => {
      const shot = activeScope().shot;
      if (!shot) return;
      const r = await window.remona.browserSaveShot(shot.dataUrl, (activeTab() && activeTab().title) || 'sayfa');
      if (r && r.ok) { toastLocal('Ekran görüntüsü kaydedildi: ' + r.path); shot.path = r.path; }
    };
    $('#bpShotClose').onclick = () => { activeScope().shotBoxOpen = false; $('#bpShotBox').hidden = true; };
    // Bağlantı göstergesi: tıkla → adresi kopyala (site bilgisi karşılığı).
    $('#bpSec').onclick = async () => {
      const u = currentUrlOf(activeTab());
      if (!u) return;
      const ok = await copyTextLocal(u);
      toastLocal(ok ? 'Adres kopyalandı' : 'Adres kopyalanamadı', ok ? '' : 'err');
    };
    // Yakınlaştırma rozeti: tıkla → %100'e dön.
    $('#bpZoom').onclick = () => { const t = activeTab(); if (t) setZoom(t, 1); };
    $('#bpSend').onclick = async () => {
      const ctx = await contextForChat();
      if (!ctx) { toastLocal('Sayfa okunamadı (panel açık mı?)', 'err'); return; }
      if (state.hooks.onSendToChat) state.hooks.onSendToChat(ctx);
    };
    $('#bpExternal').onclick = () => {
      const u = currentUrlOf(activeTab());
      if (/^https?:/i.test(u)) window.remona.openExternal(u);
    };

    // Ekran görüntüsü şeridi: kareye tıkla → büyük görünümde göster.
    const strip = $('#bpShotStrip');
    if (strip) {
      strip.onclick = (e) => {
        const thumb = e.target.closest('[data-strip-idx]');
        if (!thumb) return;
        const it = (activeScope().strip || [])[Number(thumb.dataset.stripIdx)];
        if (!it) return;
        $('#bpShotImg').src = it.dataUrl;
        $('#bpShotInfo').textContent = it.title;
      };
    }

    // İndirilenler: tek tık → yolu kopyala; çift tık → klasörde göster.
    const dlBody = $('#bpDlBody');
    if (dlBody) {
      dlBody.addEventListener('click', async (e) => {
        const row = e.target.closest('[data-dl-path]');
        const p = row && row.getAttribute('data-dl-path');
        if (!p) return;
        const ok = await copyTextLocal(p);
        toastLocal(ok ? 'Dosya yolu kopyalandı (çift tık: klasörde göster)' : 'Yol kopyalanamadı', ok ? '' : 'err');
      });
      dlBody.addEventListener('dblclick', async (e) => {
        const row = e.target.closest('[data-dl-path]');
        const p = row && row.getAttribute('data-dl-path');
        if (!p || !window.remona || typeof window.remona.browserReveal !== 'function') return;
        const r = await window.remona.browserReveal(p);
        if (r && r.ok === false) toastLocal(r.error || 'Dosya gösterilemedi', 'err');
      });
    }

    // Sayfada bul çubuğu
    const findInput = $('#bpFindInput');
    if (findInput) {
      findInput.addEventListener('input', () => { activeScope().findStarted = false; runFind(1); });
      findInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); runFind(e.shiftKey ? -1 : 1); }
        if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
      });
    }
    $('#bpFindNext').onclick = () => runFind(1);
    $('#bpFindPrev').onclick = () => runFind(-1);
    $('#bpFindClose').onclick = () => closeFind();

    // Sekme sağ tık menüsü: eylemler + dış tıklama/Esc ile kapanma
    const tabMenu = $('#bpTabMenu');
    if (tabMenu) {
      tabMenu.addEventListener('click', (e) => {
        const b = e.target.closest('[data-tab-act]');
        if (b) tabMenuAction(b.getAttribute('data-tab-act'));
      });
      document.addEventListener('click', (e) => {
        if (tabMenu.hidden) return;
        if (e.target.closest('#bpTabMenu')) return;
        closeTabMenu();
      }, true);
      // Esc artık menunav'da (tek yol): menü odak aldığı için oradan kapanır.
      registerTabMenuNav();
    }

    const presets = $('#bpPresets');
    if (presets) {
      presets.onchange = () => {
        const v = presets.value;
        presets.value = '';
        if (v) loadUrl(v);
      };
    }
    const dev = $('#bpDevice');
    if (dev) {
      dev.onchange = () => {
        const id = dev.value;
        if (id === 'custom') {
          // Alanlar açılır; ilk geçerli ölçü 1280×800 (panelin çoğu sığdırır).
          setDevice('custom', { width: 1280, height: 800, reload: false });
          const wi = $('#bpW');
          if (wi) { wi.focus(); wi.select(); }
          setStatus('görünüm ölçüsünü gir (genişlik × yükseklik)');
          return;
        }
        const res = setDevice(id);
        const d = deviceSpec();
        if (res.framed) {
          const fit = res.fit < 1 ? ` · %${Math.round(res.fit * 100)} ile sığdırıldı` : '';
          setStatus(`görünüm: ${d.label} ${d.w}×${d.h}${fit}` + (d.ua ? ' · UA + dokunma' : ' · masaüstü UA'));
        }
      };
    }
    // Özel ölçü alanları: Enter ya da odak kaybı değeri geçerli kılar (düğme
    // yok — araç çubuğu zaten dolu).
    const wi = $('#bpW'); const hi = $('#bpH');
    for (const el of [wi, hi]) {
      if (!el) continue;
      el.onchange = applyCustomSize;
      el.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); applyCustomSize(); el.blur(); } };
    }
  }

  function init(hooks = {}) {
    state.hooks = hooks || {};
    state.cfg = { ...state.cfg, ...(hooks.cfg || {}) };
    if (!state.cfg.url) state.cfg.url = DEFAULT_URL;
    if (!DEVICES[state.cfg.device]) state.cfg.device = 'desktop';
    // Diskteki görünüm varsayılanını doğrula: bozuk alan adı, serseri ölçü ya da
    // "desktop'ta ölçü" paneli kırmaz — ölçüsüz masaüstüye düşer (bkz.
    // rememberDevice: desktop ölçü taşımaz).
    if (state.cfg.device !== 'custom') {
      state.cfg.deviceWidth = 0;
      state.cfg.deviceHeight = 0;
      state.cfg.deviceUA = '';
    } else {
      const w = Math.round(Number(state.cfg.deviceWidth) || 0);
      const h = Math.round(Number(state.cfg.deviceHeight) || 0);
      if (w >= 240 && w <= 3840 && h >= 240 && h <= 2160) {
        state.cfg.deviceWidth = w;
        state.cfg.deviceHeight = h;
      } else {
        state.cfg.device = 'desktop';
        state.cfg.deviceWidth = 0;
        state.cfg.deviceHeight = 0;
      }
      state.cfg.deviceUA = '';
    }
    // NOT: sekme oturumu artık global değil — uygulama (app.js) eski global
    // listeyi bir sohbete devreder ve kapsamı setScope ile seçer.

    const btn = $('#btnBrowser');
    if (btn) btn.onclick = () => toggle();
    bindChrome();
    bindTabBar();
    bindDrag();
    bindShortcuts();

    if (window.remona && window.remona.onBrowserShortcut) {
      window.remona.onBrowserShortcut((name) => handleShortcut(String(name || '')));
    }
    // İndirme olayları sohbetin partition'ıyla gelir: yalnız o kapsamın
    // listesine yazılır (başka sohbetin indirmesi burada görünmez).
    if (window.remona && window.remona.onBrowserDownload) {
      window.remona.onBrowserDownload((payload) => {
        const p = payload && typeof payload === 'object' ? payload : {};
        const sc = scopeByPartition(p.partition);
        if (!sc) return;
        const rec = p.download || null;
        if (rec && rec.id) {
          const i = sc.dl.findIndex((d) => d.id === rec.id);
          if (i >= 0) sc.dl[i] = { ...sc.dl[i], ...rec };
          else sc.dl.push(rec);
          if (sc.dl.length > 100) sc.dl.splice(0, sc.dl.length - 100);
        }
        if (isActiveScope(sc) && sc.consoleOpen) renderDl();
        if (rec && rec.done && isActiveScope(sc)) {
          toastLocal(rec.state === 'completed'
            ? 'İndirildi: ' + (rec.name || '')
            : 'İndirme bitti (' + (rec.state || '?') + '): ' + (rec.name || ''));
        }
      });
    }
    if (window.remona && window.remona.onBrowserOpenUrl) {
      // Konukta target=_blank: yeni sekme KAYNAK sohbetin kapsamında açılır.
      // Görünen sohbet başkasıysa panel AÇILMAZ ve odak çalınmaz (K3): sekme o
      // oturuma sessizce eklenir, kullanıcı o sohbete döndüğünde hazır olur.
      window.remona.onBrowserOpenUrl((payload) => {
        const p = (payload && typeof payload === 'object') ? payload : { url: payload };
        const u = String(p.url || '');
        if (!/^https?:/i.test(u)) return;
        const sc = scopeOfGuest(p.guestId) || activeScope();
        sc.everOpened = true;
        sc.open = true;
        if (isActiveScope(sc)) open();
        createTab(sc, u, { activate: true });
      });
    }
    // Cihaz çerçevesi ölçeği panel boyutuyla güncel kalsın.
    if (typeof ResizeObserver === 'function') {
      const host = $('#bpViewHost');
      if (host) new ResizeObserver(() => { if (activeScope().open) applyDeviceToTab(activeTab()); }).observe(host);
    }
    syncDeviceSelect();
    renderTabs();
    applyWidth();
    updateTitle();
    updateSecBadge();
    updateZoomBadge();
  }

  function toastLocal(msg, kind) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = msg;
    const box = $('#toasts');
    if (box) box.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, 3600);
  }

  // notifyShot — ajan karesinin "alındı" bildirimi. Ajan döngüleri arka arkaya
  // shot çağırabilir (her adımda sayfayı doğrulamak yaygın); her biri ayrı toast
  // üretirse bildirim yığını ekranı kapatır. Bu yüzden TEK canlı bildirim
  // tutulur: yeniden gelen kare aynı kartı tazeler, zamanlayıcı baştan başlar.
  let shotToastEl = null;
  let shotToastTimer = null;
  function notifyShot() {
    const box = $('#toasts');
    if (!box) return;
    if (!shotToastEl || !shotToastEl.isConnected) {
      shotToastEl = document.createElement('div');
      shotToastEl.className = 'toast';
      shotToastEl.textContent = 'Ekran görüntüsü alındı';
      box.appendChild(shotToastEl);
    }
    shotToastEl.style.opacity = '1';
    if (shotToastTimer) clearTimeout(shotToastTimer);
    shotToastTimer = setTimeout(() => {
      const el = shotToastEl;
      shotToastEl = null;
      shotToastTimer = null;
      if (!el) return;
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 300);
    }, 2200);
  }

  // ─────────────────────────── dışa açılan yüzey ───────────────────────────

  window.RemonaBrowser = {
    init,
    open,
    close,
    toggle,
    isOpen: () => activeScope().open,
    // isAlive(key): panel/kapsam canlı mı. key verilirse o sohbetin kapsamı
    // (ya da panel bu oturumda hiç açıldıysa) — görev notu bunu kullanır.
    isAlive: (key) => {
      const anyLive = () => Array.from(state.scopes.values())
        .some((sc) => sc.tabs.some((t) => t.view && t.view.isConnected));
      if (key !== undefined && key !== null && String(key) !== '') {
        const sc = state.scopes.get(String(key));
        return !!((sc && sc.everOpened) || (sc && sc.tabs.some((t) => t.view && t.view.isConnected)));
      }
      return anyLive();
    },
    exec,
    pageState,
    screenshot,
    contextForChat,
    loadUrl,
    // kapsam API'si (sohbet sandbox'ı)
    setScope,
    dropScope,
    scopeKey: () => activeScope().key,
    scopes: () => Array.from(state.scopes.keys()),
    // sekme API'si (UI + testler)
    newTab,
    closeTab,
    selectTab: (id) => activateTab(activeScope(), id),
    tabs: () => tabInfos(activeScope()),
    device: () => deviceSpec(),
    logs: () => (activeTab() ? activeTab().logs : []),
    url: () => currentUrlOf(activeTab()),
    handleShortcut,
    // refreshPane — dock tarayıcı sekmesini öne aldıktan sonra boyut/göstergeler
    // tazelenir (paneShown: genişlik + host + sekmeler + adres).
    refreshPane: paneShown,
    // Profesyonel tarayıcı yüzeyi (palet + testler): bul · yakınlaştırma ·
    // kapatılan sekmeyi geri açma · sekme menüsü.
    find: {
      open: () => openFind(),
      close: () => closeFind(),
      step: (dir) => runFind(dir === -1 ? -1 : 1),
      isOpen: () => findBarOpen(),
    },
    zoom: (factor) => (factor === undefined ? zoomOf(activeTab()) : setZoom(activeTab(), factor)),
    zoomStep: (dir) => zoomStep(Number(dir) || 0),
    reopenClosed: () => reopenClosed(),
    closedCount: () => activeScope().closed.length,
    paneShown: () => paneShown(),
    /** panelin sayfa hakimiyeti: ajan bu bilgiyle çalışır */
    status: () => {
      const sc = activeScope();
      const t = activeTab(sc);
      return {
        scope: sc.key,
        // open: panel SEKMEsi açık mı; visible: gerçekten ekranda mı (dock).
        open: sc.open,
        visible: sc.open && paneVisible(),
        alive: sc.tabs.some((x) => x.view && x.view.isConnected),
        ready: !!(t && t.ready),
        loading: isBusy(t),
        url: t ? currentUrlOf(t) : '',
        title: t ? t.title : '',
        consoleCount: t ? t.logs.length : 0,
        drawer: sc.drawer || 'console',
        netCount: (sc.net || []).length,
        netFailed: sc.netFailed || 0,
        dlCount: (sc.dl || []).length,
        tabs: sc.tabs.length,
        activeTab: t ? t.id : '',
        device: deviceSpec().id,
        // viewport: sayfanın DİZİLDİĞİ CSS ölçüsü (fit = panele sığdırma
        // katsayısı). Ajan ekran görüntüsü çözünürlüğünü değil bunu okumalı.
        viewport: viewportOf(sc),
        zoom: zoomOf(t),
        find: findBarOpen(),
        findResult: (t && t.findResult) || null,
        findCalls: (t && t.findCalls) || 0,
        findRetried: (t && t.findRetried) || 0,
        findError: (t && t.findError) || '',
      };
    },
  };
})();
