// reMona — renderer mantığı.
//
//  - Sohbet modu: sağlayıcıya POST /v1/chat/completions (SSE) → streaming yanıt
//  - Coder modu: /v1/agent/run sunan sağlayıcıya POST (SSE) → araç çizelgesi
//  - Sağlayıcılar: main'deki ağ geçidi üzerinden (bkz. renderer/providers.js)
//  - Sohbetler yerelde saklanır (main process → store.json)
//
// Bu ekran hiçbir köprü sürecini YÖNETMEZ: köprü ayrı bir sistemdir
// (token havuzu, egress, hasat) ve buraya yalnız bir sağlayıcı uç noktası
// olarak bağlanır.
'use strict';

(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => window.RemonaMarkdown.escapeHtml(s);
  const md = (s, opts) => window.RemonaMarkdown.render(s || '', opts);

  // ── koşu defteri projeksiyonu (F3) ─────────────────────────────────────────
  // Zaman çizelgesi kurma kuralı TEK yerde durur (providers/run-events.js):
  // canlı akış da, defterden yeniden oynatma da aynı `reduce`'ten geçer. Aksi
  // hâlde "replay canlı koşuyu yeniden üretir" iddiası iki ayrı uygulamaya
  // dayanırdı ve sessizce ayrışırdı. Dosya index.html'de app.js'ten ÖNCE
  // yüklenir; yoksa çizelge kurulamaz (kapı bunu denetler).
  const runEvents = window.RemonaRunEvents;

  // ── canlı araç çıktısı (F2) ────────────────────────────────────────────────
  // `tool_call_progress` parçaları BURADA tutulur, mesaj zaman çizelgesinde
  // DEĞİL: akış sırasındaki kayıtlar (saveDuringStream) canlı metni diske
  // yazmamalı. `tool_result` gelince kayıt silinir, kart nihai çıktıya geçer;
  // koşu çöker de sonuç gelmezse bayat parça kalmasın diye harita sınırlıdır.
  const TOOL_LIVE_MAX_CHARS = 6000;   // çağrı başına tutulan son karakterler
  const TOOL_LIVE_VIEW_CHARS = 1400;  // kartta görünen son satırlar
  const TOOL_LIVE_MAX_CALLS = 24;     // canlı kart tavanı (bellek)
  const toolLive = new Map();
  function toolLivePush(id, chunk, seq, stream) {
    const key = String(id || '');
    if (!key || !chunk) return;
    const prev = toolLive.get(key);
    let text = (prev ? prev.text : '') + chunk;
    if (text.length > TOOL_LIVE_MAX_CHARS) text = text.slice(text.length - TOOL_LIVE_MAX_CHARS);
    // Sıra numarası sağlayıcıdan gelir; gelmezse yerel sayaç (kopma sonrası
    // eski parçayı ayıklamak arayüzün işi değil — ana süreç tek yazıcı).
    const entry = {
      text,
      seq: Number(seq) || ((prev ? prev.seq : 0) + 1),
      stream: stream || 'stdout',
    };
    toolLive.delete(key);
    toolLive.set(key, entry);
    while (toolLive.size > TOOL_LIVE_MAX_CALLS) toolLive.delete(toolLive.keys().next().value);
  }
  const toolLiveOf = (id) => (id ? toolLive.get(String(id)) || null : null);
  // Kartta SON satırlar görünür (terminal gibi): uzunluk sondan geriye toplanır.
  function toolLiveTail(text) {
    const s = String(text || '');
    if (s.length <= TOOL_LIVE_VIEW_CHARS) return s;
    const tail = s.slice(s.length - TOOL_LIVE_VIEW_CHARS);
    const nl = tail.indexOf('\n');
    return nl >= 0 ? tail.slice(nl + 1) : tail;
  }

  // citesOf — mesajın kaynaklarını markdown atıf çipleri için haritaya çevirir
  // (【turn0searchN】 → a.cite). Kaynağı olmayan mesajda null: render'e dokunmaz.
  function citesOf(m) {
    const src = Array.isArray(m && m.sources) ? m.sources : [];
    if (!src.length) return null;
    const map = {};
    for (const s of src) {
      if (!s || !s.url) continue;
      const key = s.ref || '';
      if (key) map[key] = { url: s.url, title: s.title, host: s.host, index: s.index };
    }
    return Object.keys(map).length ? map : null;
  }

  // Yapılandırma: yalnız IDE'ye ait tercihler. Sağlayıcılar (uç nokta + API
  // anahtarı) main süreçteki providers.json'da tutulur — arayüze anahtar gelmez.
  const DEFAULT_CONFIG = {
    defaultModel: '', // '<sağlayıcıId>::<modelId>'
    workspace: '',
    effort: '', // düşünme eforu ('' | 'low' | 'high' | 'max')
    search: '', // web araması / derin araştırma ('' | 'web' | 'advanced') — köprü
    permMode: 'full', // yeni coder sohbetlerinin başlangıç izin modu
    // Adlandırılmış izin profili (B04): '' = kapalı (yalnız mod izinleri).
    // Profil modun ÜSTÜNDE daraltıcı bir tavandır; alt ajan onu genişletemez.
    permProfile: '',
    // "Full access'te özel durumlarda yine sor": AÇIK (varsayılan) iken hassas
    // dosyalar (.env, özel anahtarlar, kimlik depoları) Full access'te de onaya
    // düşer. Kapatılırsa full mod hiç onay kartı çıkarmaz; fail-closed kapılar
    // (yıkıcı komut deny-listesi, çalışma alanı sınırı) yürürlükte kalır ve
    // karar Günlük'e yazılır. Diğer izin modları etkilenmez.
    fullAccessAsk: true,
    // Guardian denetimi (masaüstü `guardian-approvals` eşi): kategoriyle otomatik
    // onaylanan eylem ikinci bir modelle denetlenir. Ayar ana süreçte de
    // okunur (providers/guardian.js); renderer yalnız taşır. Varsayılan AÇIK
    // ama sessiz: yalnız warn/deny görünür, ayardan tamamen kapatılabilir.
    guardian: { enabled: true, model: '' },
    activeScreen: 'chat', // aktif ekran: 'chat' (Sohbet) | 'agent' (Coder)
    // Alt ajanlar: VARSAYILAN KAPALI. Kullanıcı açıkça isterse ("alt ajan
    // kullan", "paralel yap" vb.) görev bağımsız parçalara bölünüp en fazla
    // `max` alt ajana devredilebilir; otomatik devir yoktur.
    subagents: { auto: false, max: 3 },
    // Gömülü tarayıcı paneli (sağ kenar). Sayfa panel kapansa da yaşar.
    browser: { width: 520, url: '' },
    // Bilgisayar kullanımı (masaüstü denetimi): VARSAYILAN KAPALI. Açmak,
    // ajana ekran/fare/klavye/pano yetkisi verir; bu yüzden bilinçli bir
    // tercihtir ve "Full access" iznine ek olarak çalışır.
    computerUse: false,
    // Görsel üretimi (generate_image aracı): VARSAYILAN KAPALI. Ana süreçteki
    // providers.json (imageGen) ile senkron tutulur; açıkken ajan ve sohbet
    // görsel üretim aracını kullanabilir.
    imageGen: false,
    // Tümleşik terminal (sohbetin altında, proje klasöründe açılan kabuk):
    // yükseklik, kabuk seçimi (auto | cmd | powershell | bash) ve yazı tipi.
    // `inherit` sistem terminal profilini devralır (yazı tipi alanı yok sayılır).
    terminal: { height: 280, shell: 'auto', font: '', inherit: true },
    // Görünüm: tema (dark/light/system), kod kaydırma, sohbet kolonu genişliği
    // (dar | dengeli | genis — ölçü CSS'te --col, bkz. styles.css).
    theme: 'dark',
    codeWrap: false,
    chatWidth: 'dengeli',
    // Zamanlanmış görevler: uygulama açıkken kendiliğinden koşan istemler.
    automations: [],
    // İlk açılış sihirbazı bir kez gösterilir.
    onboarded: false,
  };

  // Tek ikon sistemi (icons.js): emoji yok, her ikon inline SVG.
  const ICON = (name, size) => window.RemonaIcons.svg(name, size);
  const TOOL_ICONS = {
    bash: 'terminal', read_file: 'file', write_file: 'save', edit_file: 'edit',
    glob: 'search', grep: 'grep', list_dir: 'folder',
    browser: 'globe', computer: 'monitor', skill: 'book', memory: 'brain',
    todo: 'list', web_fetch: 'globe', web_search: 'search', generate_image: 'image',
  };

  // Coder izin modları — reMona "Switch mode" listesiyle BİREBİR (sıra, ad ve
  // açıklama reMona renderer'ının `mode.label.glm.*` / `mode.description.glm.*`
  // sözlüğünden çevrilmiştir):
  //
  //   reMona build   → `ask`      "Değişiklikten önce sor"
  //   reMona guarded → `guarded`  "Otonom mod"
  //   reMona plan    → `plan`     "Plan modu"
  //   reMona yolo    → `full`     "Full access"
  //
  // reMona `edit` modunu MENÜDE listelemez ama geçerli sayar; karşılığı `build`
  // ("Otomatik düzenle") de aynı şekilde geçerli ama listelenmez. Bu yüzden
  // anahtar SIRASI menü sırasıdır (komut paleti bu sırayı izler) ve `build`
  // sonda durur.
  //
  // Davranış farkı kabuk risk eşiğinden gelir (permission.MODE_SHELL_THRESHOLD):
  // `guarded` orta riskte SORAR ("risk olduğunda sorar"), `full` orta riski
  // sorulmadan geçirir ("daha az onayla"). Yüksek risk her modda reddedilir.
  const PERM_MODES = {
    ask: { label: 'Değişiklikten önce sor', icon: 'hand', hint: 'Her dosya değişikliğinden önce sorar' },
    guarded: { label: 'Otonom mod', icon: 'shield', hint: 'Risk olduğunda sorar' },
    plan: { label: 'Plan modu', icon: 'bulb', hint: 'Düzenlemeden önce kodu inceler ve plan sunar' },
    full: { label: 'Full access', icon: 'shield-check', hint: 'Daha az onayla düzenler ve komut çalıştırır' },
    build: { label: 'Otomatik düzenle', icon: 'shield-edit', hint: 'Dosyaları kendiliğinden düzenler — komut çalıştırmaz' },
  };
  const permOf = (chat) => PERM_MODES[chat && chat.permMode] ? chat.permMode : 'full';

  // ── adlandırılmış izin profilleri (B04) ─────────────────────────────────
  //
  // Mod AYRI eksendir ve DEĞİŞMEZ (plan/ask/build/full). Profil onun üstünde
  // daraltıcı bir tavandır: read → plan, edit → build, isolated → tam. Karar
  // ve kırpma ANA SÜREÇTE (providers/perm-profiles.js) verilir; burada yalnız
  // etiket + seçim yaşar (ikinci bir izin tablosu YOK).
  const PERM_PROFILES = {
    read: { label: 'Salt okuma', icon: 'book', hint: 'Yalnız okur; yazma ve kabuk kapalı' },
    edit: { label: 'Proje düzenleme', icon: 'shield-edit', hint: 'Çalışma alanında düzenler; kabuk kapalı' },
    isolated: { label: 'Yalıtılmış çalıştırma', icon: 'shield-check', hint: 'Yazar ve risk eşikli kabuk çalıştırır' },
  };
  const permProfileOf = (chat) => PERM_PROFILES[chat && chat.permProfile] ? chat.permProfile : '';

  // ── arka plan çocuk koşusu: kimlik zinciri (B01) ────────────────────────
  //
  // Arka plan alt ajanları AYRI bir koşu açar (kendi sohbeti, kendi run_id'si).
  // Bütçe rezervasyon defteri (B03) kök koşu kimliğiyle paylaşılır; bu yüzden
  // çocuk istek gövdesi kök/task/üst kimliğini TAŞIMAK ZORUNDADIR — yoksa her
  // çocuk kendi defterini açar ve ortak tavan tutmaz.
  //
  // Kural TEK kaynaktır (providers/run-events.js identityOf/rootOf): kök,
  // koşu kimliğinin `:subN` (ve `@damga`) eklerinden soyulmuş hâlidir; task
  // kimliği kökten türetilir. Renderer ana süreç modülünü require edemez;
  // aşağıdaki türetme o kuralın birebir aynasıdır (runid/çalışma zamanı
  // denetimleri çapalar).
  function runRootOf(runId) {
    let cur = String(runId || '');
    for (;;) {
      const m = /^(.*):sub\d+(?:@[A-Za-z0-9._-]+)?$/.exec(cur);
      if (!m) break;
      cur = m[1];
    }
    return cur;
  }

  // childRunIdentity — arka plan çocuğunun (chat.sub) kimlik zinciri. Üstün
  // KOŞU kimliği canlı akıştan, yoksa son asistan turunun defter kimliğinden
  // okunur. Üst kimliği yoksa (eski kayıt / hiç koşmamış üst) `null` döner ve
  // alanlar gövdeye HİÇ girmez: ana süreç türetmeye devam eder (eski davranış).
  function childRunIdentity(chat) {
    const parentId = chat && chat.sub ? String(chat.sub.parentId || '') : '';
    if (!parentId) return null;
    const parent = state.chats.find((c) => c.id === parentId);
    if (!parent) return null;
    let parentRunId = '';
    const live = state.streams[parentId];
    if (live && live.runId) parentRunId = String(live.runId);
    if (!parentRunId) {
      for (let i = parent.messages.length - 1; i >= 0; i--) {
        const m = parent.messages[i];
        if (m && m.role === 'assistant' && m.meta && m.meta.runId) { parentRunId = String(m.meta.runId); break; }
      }
    }
    if (!parentRunId) return null;
    const root = runRootOf(parentRunId) || parentRunId;
    // Sahiplik doğrulaması (B05): üstün ÇÖZÜLMÜŞ çalışma alanı ve çocuğun
    // beklenen worktree dalı da taşınır. Üst alan yoksa alan gitmez (ana süreç
    // defter yedeğine düşer); dal yoksa dal eşleşmesi istenmez, yine raporlanır.
    const parentWs = resolveWorkspace(parent) || '';
    const expectedBranch = chat && chat.sub ? String(chat.sub.worktreeBranch || '') : '';
    // Çocuğun KENDİ run_id'si koşuya ayrıca yazılır (app.js → runId);
    // parent_run_id bir ÜST KOŞU kimliğidir, sohbet kimliği değil. Deneme 1:
    // her arka plan çocuğu yeni bir koşudur.
    return {
      task_id: 'task-' + root,
      root_run_id: root,
      parent_run_id: parentRunId,
      attempt: 1,
      ...(parentWs ? { parent_workspace: parentWs } : {}),
      ...(expectedBranch ? { expected_branch: expectedBranch } : {}),
    };
  }

  // parentPermProfileOf — arka plan çocuğunun ÜSTÜNÜN etkin izin profili
  // (B04). Çocuk isteği bunu taşır ki ana süreç kırpmayı yapabilsin: alt
  // ajan üstün profilini GENİŞLETEMEZ (doğrudan /v1/agent/run çağrısı da
  // aynı tavana takılır). Üst profil seçilmemişse '' → kırpma yok.
  function parentPermProfileOf(chat) {
    const parentId = chat && chat.sub ? String(chat.sub.parentId || '') : '';
    if (!parentId) return '';
    const parent = state.chats.find((c) => c.id === parentId);
    return parent ? permProfileOf(parent) : '';
  }

  // setPermProfile — profili sohbete + sonraki sohbet varsayılanına yazar.
  // Profil yükseltmesi onay istemez (profil yalnız DARALTIR; genişleten mod
  // değişikliği setPermMode'un kendi onayından geçer).
  async function setPermProfile(chat, next) {
    if (!chat) return false;
    const id = PERM_PROFILES[next] ? next : '';
    chat.permProfile = id;
    state.config.permProfile = id; // sonraki sohbetler bu profilde başlar
    persist();
    renderChat();
    toast(id
      ? 'İzin profili: ' + PERM_PROFILES[id].label + ' — ' + PERM_PROFILES[id].hint
      : 'İzin profili kapalı — mod izinleri geçerli');
    return true;
  }

  // setPermMode — izin modunu uygular. Seçim TEK kontroldür: "Plan modu"
  // satırı bir kez seçilince hem o satır seçili görünür hem koşu plan→onay
  // akışına girer (chat.planFirst = true). Başka bir mod seçilince planFirst
  // KAPANIR — tek tıkla gir, tek tıkla çık. Modu Full access'e ÇIKARMAK açık
  // onay ister (tam erişim uyarı diyaloğu); onay yoksa mod DEĞİŞMEZ ve false
  // döner. Düşürme (ör. full → ask) ve aynı modda kalmak soru sormaz.
  async function setPermMode(chat, next) {
    if (!chat || !PERM_MODES[next]) return false;
    if (next === 'full' && permOf(chat) !== 'full') {
      const ok = await confirmFullAccess();
      if (!ok) return false;
    }
    // reMona `ExitPlanMode` plan modundan çıkarken ÖNCEKİ moda döner; plan
    // onayı da o moda döneceği için girişteki mod burada saklanır.
    if (next === 'plan' && permOf(chat) !== 'plan') chat.planPrevMode = permOf(chat);
    chat.permMode = next;
    chat.planFirst = next === 'plan';   // plan modu = plan→onay akışı; tek tıkla gir/çık
    state.config.permMode = next;       // sonraki sohbetler bu modda başlar
    state.config.planFirst = chat.planFirst;
    persist();
    renderChat();
    toast('İzin modu: ' + PERM_MODES[next].label + ' — ' + PERM_MODES[next].hint);
    return true;
  }

  const state = {
    config: { ...DEFAULT_CONFIG },
    chats: [],
    projects: [], // [{id, name, roots:[{rootPath,isPrimary}], path, pinned, pos, createdAt, collapsed}]
    workspaces: [], // [{id, path, title, pinned, createdAt}] — kalıcı çalışma alanı kayıtları (D-48)
    activeProjectId: null, // seçili proje: yeni coder görevleri oraya düşer (oturumluk)
    draft: null, // gönderilene kadar sohbet OLUŞTURMAYAN yeni sohbet taslağı
    activeId: null,
    models: [],
    providers: { status: 'unknown', total: 0, ready: 0, lastError: '' },
    streams: {}, // chatId -> { ctrl } : HER sohbetin kendi akışı (paralel)
    stopFlags: {}, // chatId -> true: kullanıcı durdurdu, retry tetiklenmesin
    // turnStopped: chatId -> true: tur KULLANICI tarafından kesildi. stopFlags
    // tur içinde temizlenir; bu bayrak sendMessage'ın sonuna kadar yaşar ki
    // kesilen turun ardından takip kuyruğu kendiliğinden boşalmasın
    // (masaüstü: kesinti sonrası kayıtlar `pausedReason` ile tutulur).
    turnStopped: {},
    pendingAtts: {}, // chatId -> [att]: gönderilmeyen görseller (oturumluk)
    draftStash: {}, // mode -> {view, text}: ekran değişiminde korunan taslaklar
    // queue artık state'te DEĞİL: her sohbet kendi `queue` alanında taşır
    // (kalıcı — uygulama kapanınca bekleyen mesaj kaybolmaz). Sahibi
    // renderer/queue.js (bkz. state kapanışı).
    fileTabs: [], // dosya önizleme modalının sekmeleri [{path, name}]
    fileActive: -1,
    procEvents: {}, // chatId -> [{label, kind, level, excerpt, ts}]: izlenen süreçten gelen, henüz sohbete verilmemiş olaylar
    computerSupported: null, // bilgisayar kullanımının bu platformda çalışıp çalışmadığı (ana süreç bildirir)
  };

  let saveTimer = null;
  // Bekleyen kaydın TAM mı yoksa kısmi mi olduğu. Kısmi kayıt (akış sırasında
  // yalnız değişen sohbet) bekleyen bir TAM kaydı EZMEMELİ: ezerse diğer
  // sohbetlerin değişikliği bir sonraki tam kayda kadar gecikirdi.
  let saveTimerFull = true;
  let rafPending = false;
  // rAF yedeği: pencere örtülü/arka plandayken Chromium requestAnimationFrame'i
  // ASKIYA ALIR (gizli sayfa ~hiç kare üretmez). O durumda akış olayları
  // birikiyor ve arayüz pencere öne gelene kadar hiç tazelenmiyordu — akış
  // sürerken canlı önizleme/düşünce metni donuyor, sonra hepsi tek karede
  // basılıyordu. Zamanlayıcı yedeği gizli pencerede de sınırlı bir kare hızı
  // garanti eder (görünürken rAF zaten ~16 ms'de gelir, yedek hiç devreye
  // girmez).
  const RENDER_FALLBACK_MS = 120;
  let rafFallback = null;
  let healthTimer = null;
  // Ardışık başarısız sağlık yoklaması sayacı: tek bir geçici aksaklık
  // "sağlayıcı kapalı"ya düşüp çalışan oturumları öldürmez.
  let providerFailures = 0;

  // ───────────────────────────── yardımcılar ─────────────────────────────

  const uid = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function relTime(ts) {
    const d = Date.now() - ts;
    const m = Math.round(d / 60000);
    if (m < 1) return 'az önce';
    if (m < 60) return m + ' dk';
    const h = Math.round(m / 60);
    if (h < 24) return h + ' sa';
    const dd = Math.round(h / 24);
    if (dd < 7) return dd + ' gün';
    return new Date(ts).toLocaleDateString('tr-TR');
  }

  const clockTime = (ts) => new Date(ts).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });

  function activeChat() { return state.chats.find((c) => c.id === state.activeId) || null; }

  // ── tarayıcı kapsamı: her sohbetin kendi sandbox'ı ──
  // Kapsam kimliği sohbet kimliğidir: ayrı sekmeler + ayrı kalıcı profil
  // (persist:remona-chat-<sohbet>). Alt ajanlar ana sohbetin kapsamını kullanır
  // (aynı oturum/çerezler, aynı sekmeler).
  function browserScopeKey(chat) {
    if (!chat) return '';
    return (chat.sub && chat.sub.parentId) ? chat.sub.parentId : chat.id;
  }

  function browserScopeChat(key) {
    const k = String(key || '');
    return k ? state.chats.find((c) => c.id === k) || null : null;
  }

  function browserPartitionFor(key) {
    const c = browserScopeChat(key);
    if (c && c.browser && c.browser.partition) return c.browser.partition;
    return 'persist:remona-chat-' + String(key || '').replace(/[^A-Za-z0-9._-]/g, '');
  }

  function browserScopeSession(key) {
    const c = browserScopeChat(key);
    const b = (c && c.browser) || {};
    const p = (b && b.panel) || {}; // tarayıcı oturumunun cihaz/yakınlaştırma alanı
    return {
      tabs: Array.isArray(b.tabs) ? b.tabs : [],
      activeTab: Number(b.activeTab) || 0,
      partition: b.partition || '',
      // Cihaz + yakınlaştırma OTURUM içeriğidir (K1): sohbete yazılır, sohbete
      // dönüldüğünde ve uygulama yeniden açıldığında geri gelir. Bu alan
      // taşınmazsa `ensureScope` her açılışta masaüstü/%100'e dönerdi.
      panel: {
        device: String(p.device || ''),
        deviceWidth: Number(p.deviceWidth) || 0,
        deviceHeight: Number(p.deviceHeight) || 0,
        deviceUA: String(p.deviceUA || ''),
        zoom: Number(p.zoom) || 0,
      },
    };
  }

  function browserScopeSave(key, patch) {
    const c = browserScopeChat(key);
    if (!c) return; // taslak ya da silinmiş sohbet: oturum yalnız bellekte kalır
    c.browser = { ...(c.browser || {}), ...(patch || {}) };
    saveDebounced();
  }

  function browserScopeLive(key) {
    if (state.streams[key]) return true;
    return state.chats.some((c) => c.sub && c.sub.parentId === key && state.streams[c.id]);
  }

  // ── yan panel (dock) kapsamı: tarayıcıyla AYNI sohbet kimliği ──
  //
  // Panel içeriği (dosya sekmesi YOLLARI) sohbete yazılır; panelin açık olup
  // olmadığı yalnız çalışma zamanı belleğindedir (K4) — uygulama açılışta
  // panelsiz başlar, başka sohbetin paneli miras alınmaz.
  function panelScopeSession(key) {
    const c = browserScopeChat(key);
    const p = (c && c.panel) || {};
    const f = (p.files && typeof p.files === 'object') ? p.files : {};
    return { files: { tabs: Array.isArray(f.tabs) ? f.tabs : [], active: String(f.active || '') } };
  }

  function panelScopeSave(key, patch) {
    const c = browserScopeChat(key);
    if (!c) return; // taslak ya da silinmiş sohbet: oturum yalnız bellekte kalır
    c.panel = { ...(c.panel || {}), ...(patch || {}) };
    saveDebounced();
  }

  // Koşu etkin mi: sohbetin kendi akışı ya da (varsa) alt ajanlarının akışı.
  // Geçmiş çekimi bu sırada yapılmaz — sunucu kaydı koşunun yarısını yansıtır
  // ve akan görünüme eski turlar karışır (sohbet durmuş gibi görünür).
  function chatRunActive(chat) {
    return !!chat && browserScopeLive(chat.id);
  }

  // Görünen tarayıcı kapsamını aktif sohbete hizalar (sohbet seçimi, taslak,
  // silme ve açılışta çağrılır).
  function syncBrowserScope() {
    if (!window.RemonaBrowser || !window.RemonaBrowser.setScope) return;
    window.RemonaBrowser.setScope(browserScopeKey(activeChat() || state.draft) || 'default');
  }

  // Görünen dock kapsamını aktif sohbete hizalar (aynı anahtar).
  function syncDockScope() {
    if (!window.RemonaSideDock || !window.RemonaSideDock.setScope) return;
    window.RemonaSideDock.setScope(browserScopeKey(activeChat() || state.draft) || 'default');
  }

  // syncSessionScopes — sohbet değişiminde ÜÇ paneli tek tick'te hizalar.
  // SIRA ÖNEMLİ: dock önce kurulur (görünürlüğün sahibi odur), sonra tarayıcı
  // ve terminal kendi görünürlüklerini uygular. Aksi hâlde bir kare boyunca
  // önceki oturumun paneli çizilir (kare titremesi).
  function syncSessionScopes() {
    syncDockScope();
    syncBrowserScope();
    syncTerminalScope();
    syncGitScope();
  }

  // ── bilgisayar kullanımı: config ↔ ana süreç bayrağı ──
  //
  // Ayar config'de yaşar (ayarlar ekranı, senkronizasyon, yedekleme aynı yol),
  // ama AJAN DÖNGÜSÜ ana süreçte koştuğu için kararı ana süreç de bilmeli.
  // Bu yüzden tek yönlü bir yazma var: config değişince bayrat güncellenir;
  // geri okumaya gerek yok (ana süreç yalnız karar verir, kaynak değil).
  function pushComputerEnabled(on) {
    state.computerSupported = state.computerSupported === null ? state.computerSupported : state.computerSupported;
    if (!window.remona || typeof window.remona.computerSetEnabled !== 'function') return;
    window.remona.computerSetEnabled(on === true).then((r) => {
      if (r && typeof r.supported === 'boolean') state.computerSupported = r.supported;
    }).catch(() => {});
  }

  // Aynı hizalama tümleşik terminal için: her sohbetin KENDİ kabuğu vardır,
  // sohbet değişince o sohbetin kabuğu görünür. Kapsam kimliği tarayıcıyla
  // aynı anahtardır (alt ajan ana sohbetin kapsamını paylaşır). Panel
  // kapalıyken oturum BAŞLATILMAZ (kapalı bir panel için süreç doğurmak
  // gereksiz olurdu); cwd yine bildirilir ki ilk açılış doğru klasörde olsun.
  function syncTerminalScope() {
    if (!window.RemonaTerminal || !window.RemonaTerminal.setScope) return;
    const c = activeChat() || state.draft;
    window.RemonaTerminal.setScope(browserScopeKey(c) || 'default', {
      cwd: workspaceForTools(),
      label: (c && c.title) || '',
    });
  }

  // Git paneli kapsam başına DURUM TUTMAZ (içeriği tamamen çalışma alanından
  // türer): sohbet değişince yalnız görünürken yeniden okunur. Çalışma alanı
  // da değişmiş olabilir — panel bunu ancak tazeleme ile görür.
  function syncGitScope() {
    if (!window.RemonaGit || !window.RemonaGit.onScope) return;
    window.RemonaGit.onScope();
  }

  // syncGitAfterRun — koşu bitti: ajan dosyaları değiştirmiş olabilir.
  //  · git paneli AÇIKSA tazelenir (kapalıyken tazelenmez: gereksiz git süreci
  //    doğmasın — panel açılırken `onEnter` zaten okuyor);
  //  · üst çubuktaki klasör kartının dal satırı ÖNBELLEĞİ ATLAYARAK yeniden
  //    okunur (git:branch 30 sn önbellekli; koşu sonrası bayat dal göstermesin).
  function syncGitAfterRun() {
    try {
      if (window.RemonaGit && typeof window.RemonaGit.isActive === 'function' && window.RemonaGit.isActive()) {
        window.RemonaGit.refresh();
      }
    } catch { /* panel yok */ }
    try { fillFolderInfo(true); } catch { /* üst çubuk hazır değil */ }
  }

  function toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = ('toast ' + kind).trim();
    const icoName = kind === 'ok' ? 'check' : ((kind === 'err' || kind === 'warn') ? 'warn' : 'info');
    if (window.RemonaIcons) {
      const ico = document.createElement('span');
      ico.className = 'ico';
      ico.innerHTML = window.RemonaIcons.svg(icoName, 14);
      el.appendChild(ico);
    }
    const textSpan = document.createElement('span');
    textSpan.className = 'toast-txt';
    textSpan.textContent = msg;
    el.appendChild(textSpan);
    const bar = document.createElement('i');
    bar.className = 'toast-progress';
    bar.setAttribute('aria-hidden', 'true');
    el.appendChild(bar);
    $('#toasts').appendChild(el);
    setTimeout(() => {
      el.classList.add('toast-out');
      el.style.transition = 'opacity .25s var(--ease), transform .25s var(--ease)';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 280);
    }, 4300);
  }

  async function copyText(t) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(t);
        return true;
      }
    } catch { /* düşerse fallback */ }
    const ta = document.createElement('textarea');
    ta.value = t;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* yoksay */ }
    ta.remove();
    return ok;
  }

  // ───────────────────────────── kalıcılık ─────────────────────────────

  // persist hatası bir kez gösterilir (500 ms debounce'lu her kayıtta toast
  // spam'i olmasın); hata düzelince sayaç sıfırlanır.
  let persistErrorShown = '';
  // Çip menülerinin (izin/efor) son kapatıldığı görünüm bağlamı. renderChat her
  // akış karesinde koştuğu için menüleri KOŞULSUZ kapatmak, kullanıcının koşu
  // sürerken açtığı menüyü bir kare sonra yok ediyordu (izin modu/efor
  // değiştirilemiyordu). Kapanış artık sohbet/mod değişimine bağlıdır.
  let menuScopeKey = '';
  // loadedChatIds — açılışta depodan gelen sohbet kimlikleri. Bir sohbet bu
  // kümede olup artık `state.chats`te yoksa SİLİNMİŞTİR. Silme, depoyu yazan
  // ikinci istemciye (web arayüzü) karşı AÇIKÇA bildirilir: ana süreç
  // birleştirme yaparken gelen belgede olmayan sohbeti "silinmiş" saymaz, çünkü
  // o istemci onu hiç görmemiş olabilir (bkz. main.js mergeStore).
  let loadedChatIds = new Set();
  function deletedChatIds() {
    if (!loadedChatIds.size) return undefined;
    const now = new Set(state.chats.map((c) => String(c.id || '')));
    const gone = [];
    for (const id of loadedChatIds) if (!now.has(id)) gone.push(id);
    return gone.length ? gone : undefined;
  }
  // persist(dirtyIds) — `dirtyIds` VERİLİRSE yalnız o sohbetler gönderilir (kısmi
  // kayıt); verilmezse belgenin TAMAMI gönderilir. Gerekçe: tüm depoyu (~49 MB)
  // her kayıtta IPC'ye klonlamak arayüz iş parçacığında ölçülen ~84 ms'lik
  // KESİNTİSİZ bir takılma demekti ve akış sırasında 5 saniyede bir tekrarlıyordu.
  // Kısmi kayıtta ana süreç gönderilmeyen sohbetleri BELLEKTEKİ hâliyle korur
  // (main.js store:save → `partial`): atlanan sohbet SİLİNMEZ, değişikliği bir
  // sonraki tam kayda kadar gecikir. Akış bitişi ve kullanıcı işlemleri zaten tam
  // kayıt yapar (bkz. runAgent finally → saveDebounced()).
  function persist(dirtyIds) {
    let chats = state.chats;
    let partial = false;
    if (Array.isArray(dirtyIds) && dirtyIds.length) {
      const want = new Set(dirtyIds.map(String));
      const some = state.chats.filter((c) => c && want.has(String(c.id)));
      if (some.length && some.length < state.chats.length) { chats = some; partial = true; }
    }
    const payload = {
      version: 1,
      savedAt: Date.now(),
      config: state.config,
      chats,
      projects: state.projects,
      workspaces: state.workspaces,
      deletedChatIds: deletedChatIds(),
    };
    if (partial) payload.partial = true;
    window.remona.storeSave(payload).then((r) => {
      if (r && r.ok === false) {
        const msg = String(r.error || 'kayıt başarısız');
        if (msg !== persistErrorShown) {
          persistErrorShown = msg;
          toast('Kaydedilemedi: ' + msg, 'err');
        }
      } else {
        persistErrorShown = '';
      }
    }).catch(() => {});
  }

  // Kısmi kayıt bekleyen bir TAM kaydı EZMEZ (kısmi yalnız bir sohbeti kapsar;
  // tam kaydı düşürmek diğer sohbetlerin değişikliğini geciktirirdi).
  function saveDebounced(dirtyIds) {
    const wantPartial = Array.isArray(dirtyIds) && dirtyIds.length > 0;
    if (saveTimer && saveTimerFull && wantPartial) return;
    clearTimeout(saveTimer);
    saveTimerFull = !wantPartial;
    saveTimer = setTimeout(() => { saveTimer = null; persist(dirtyIds); }, 500);
  }

  // Akış sırasında seyrek kayıt (≤5 sn'de bir): uygulama koşu ortasında
  // kapanırsa o ana kadarki kısmi iş KAYITTA kalır — açılış toparlaması turu
  // "kesildi" işaretler ve Devam et ile kaldığı yerden sürdürülebilir.
  let streamSaveAt = 0;
  // En son TAM kaydın zamanı. Kısmi kayıtlar yalnız o an akan sohbeti kapsadığı
  // için, TEK sohbet uzun süre akarken başka bir sohbete dokunulmuşsa o değişiklik
  // yalnız tam kayıtla diske iner; bu yüzden dakikada bir tam kayıt zorlanır -
  // gecikme en fazla bir dakika olur, kayıp olmaz.
  let streamFullAt = Date.now();
  function saveDuringStream(chatId) {
    const now = Date.now();
    if (now - streamSaveAt < 5000) return;
    streamSaveAt = now;
    const full = now - streamFullAt >= 60000;
    if (full) streamFullAt = now;
    saveDebounced(full || !chatId ? undefined : [chatId]);
  }

  // ─────────────────────────── sağlayıcı istemcisi ───────────────────────────
  //
  // Sağlayıcı yönetimi + model listesi renderer/providers.js'te; burada
  // istek/akış yardımcıları durur.

  const PROV = () => window.RemonaProviders;

  function providerOf(view) {
    // Sağlayıcı, VERİLEN sohbetin/görünümün modelinden çözülür: arka planda
    // koşan bir sohbet aktif sekmenin sağlayıcısına kaçmaz.
    return PROV().providerOfModel(pickModel(view));
  }

  // effortAllowed — reasoning_effort alanını doğrudan kabul eden uçlar.
  const EFFORT_NATIVE_PRESETS = new Set(['remona-platform', 'custom', 'custom-messages', 'local']);
  function effortAllowed(provider) {
    return !!(provider && EFFORT_NATIVE_PRESETS.has(provider.preset));
  }

  // pFetch — sağlayıcıya istek (ağ geçidi üzerinden).
  async function pFetch(provider, path, opts = {}, timeoutMs = 15000) {
    if (!provider) throw new Error('Bağlantı seçilmedi — Ayarlar → Model ayarları');
    return PROV().gatewayFetch(provider.id, path, opts, timeoutMs);
  }

  function httpErrorText(status, text) {
    let msg = String(text || '').trim();
    try {
      const j = JSON.parse(text);
      msg = (j.error && (j.error.message || j.error)) || j.message || msg;
    } catch { /* düz metin */ }
    msg = String(msg).slice(0, 400);
    // Sağlayıcı ADI hata metnine ön ek olarak yazılmaz; metin bağlantının adı
    // olmadan anlamlıdır (adlar yalnız Ayarlar → Model ayarları'nda görünür).
    if (status === 401 || status === 403) return `API anahtarı reddedildi (${status}) — Ayarlar → Model ayarları.`;
    if (status === 404) return `uç noktada bu yol yok (404).`;
    if (status === 429) return `kota veya hız sınırı (429) — biraz sonra deneyin.`;
    return `${status}: ${msg || 'bilinmeyen hata'}`;
  }

  // SSE okuyucusu: her olay için onEvent({event, data, json}) çağırır.
  // Dönüş değeri akışın nasıl bittiğini söyler: 'completed' | 'idle-timeout'.
  // idleTimeoutMs boyunca hiç bayt gelmezse bağlantı ölü kabul edilir ve
  // okuyucu iptal edilir; boşluk zaman aşımı turu KAPATMAZ — runTurnWithRetry
  // bunu sessizce yeniden dener. Varsayılan 30 dakika: yalnız ÖLÜ bağlantıyı
  // yakalamak için geniş tutulur (uzun düşünen modeller dakikalarca bayt
  // üretmeden geçebilir; 60 sn'lik eski pencere ve 10 dk'lık ara pencere
  // yarıda kesiyordu).
  async function consumeSSE(res, onEvent, { idleTimeoutMs = 1800000, onByte = null } = {}) {
    const reader = res.body.getReader();
    const dec = new TextDecoder('utf-8');
    let buf = '';
    let cur = { event: '', data: '' };
    let timedOut = false;
    let idleTimer = null;
    const armIdle = () => {
      // Bayt geldi: sohbetin "son bayt zamanı" işaretlenir. Bağlantı yenileme
      // kararı (renderer/conn.js) bu ölçüye bakar — sağlıklı akış boşuna
      // kesilmesin. SSE keep-alive yorumu da buraya düşer, yani "üst akış
      // yaşıyor" sinyali sayılır (ajan döngüsü `connection.ts` `touch()` eşi).
      if (onByte) { try { onByte(); } catch { /* yoksay */ } }
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        try { reader.cancel('idle-timeout'); } catch { /* yoksay */ }
      }, idleTimeoutMs);
    };
    armIdle();

    const flush = () => {
      if (!cur.event && !cur.data) return;
      let json = null;
      if (cur.data && cur.data !== '[DONE]') {
        try { json = JSON.parse(cur.data); } catch { json = null; }
      }
      onEvent({ event: cur.event, data: cur.data, json, done: cur.data === '[DONE]' });
      cur = { event: '', data: '' };
    };

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        armIdle();
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          let line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          if (line.endsWith('\r')) line = line.slice(0, -1);
          if (line === '') { flush(); continue; }
          if (line.startsWith(':')) continue; // SSE yorumu (keep-alive)
          if (line.startsWith('event:')) cur.event = line.slice(6).trim();
          else if (line.startsWith('data:')) cur.data += (cur.data ? '\n' : '') + line.slice(5).trimStart();
        }
      }
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
    }
    flush();
    return timedOut ? 'idle-timeout' : 'completed';
  }

  // consumeSSEFor — sohbet bağlamlı akış okuyucusu. Tek farkı: her baytta
  // sohbetin "son bayt zamanı" işaretlenir; bağlantı yenileme kararı
  // (renderer/conn.js → streamSilenceMs) bu ölçüyü okur. Çağrı yerleri tek
  // satırda kalır (`consumeSSEFor(chat, res, cb)`), boşluk penceresi ve
  // zaman aşımı davranışı consumeSSE'nin varsayılanlarıyla AYNI kalır.
  function consumeSSEFor(chat, res, onEvent) {
    return consumeSSE(res, onEvent, { onByte: () => markStreamByte(chat.id) });
  }

  // providersRefresh — sağlayıcı listesi + modelleri tazeler, rozeti günceller.
  async function providersRefresh({ quiet = false } = {}) {
    const p = PROV();
    if (!p) return false;
    if (!quiet) setProvidersStatus('checking');
    try {
      await p.load();
      await p.refreshStale();
      state.models = p.models();
      state.config.defaultModel = p.normalizeModelId(state.config.defaultModel);
      // Varsayılan model, etkin listede yoksa ilk uygun modele DÜŞER ve kayıt
      // düzeltilir: aksi hâlde bozuk bir kimlik diske yazılır, her açılışta
      // seçici "erişilemiyor" satırıyla karşılaşır. Liste boşsa (sağlayıcı
      // henüz yüklenmedi / ağ yok) kayıt SILİNMEZ — yalnız boşsa doldurulur.
      if (state.models.length) {
        const ok = state.config.defaultModel
          && state.models.some((m) => m.id === state.config.defaultModel);
        if (!ok) state.config.defaultModel = p.defaultModelId() || state.config.defaultModel;
      } else if (!state.config.defaultModel) {
        state.config.defaultModel = '';
      }
      // İlk kurulumta varsayılan model burada belirlenir; diske yazılmazsa
      // sonraki açılışta seçici boş kalır.
      setModel(state.config.defaultModel); // son seçim tazelendi → başlamamış sohbetler devralır
      saveDebounced();
      renderModels();
      updateRunCfgChip(viewOf()); // modeller geldi: çip ham kimlik yerine model adını yazar
      await providersReadiness();
      providerFailures = 0;
      setProvidersStatus(state.providers.ready > 0 ? 'ok' : (state.providers.total ? 'down' : 'none'));
      return state.providers.ready > 0 || state.providers.total === 0;
    } catch (e) {
      state.providers.lastError = String((e && e.message) || e);
      providerFailures++;
      if (providerFailures >= 3) setProvidersStatus('down');
      updateStatusUI();
      return false;
    }
  }

  // providersReadiness — sağlayıcı hazırlık sayımı. "Hazır" sayılmak için
  // KİMLİK aranır (API anahtarı ya da reMona girişi): anahtarsız/girişsiz bir
  // kayıt yeşil yanmaz — eskiden her etkin sağlayıcı koşulsuz hazır
  // sayılıyordu, eklenen her uç nokta "hazır" görünüyordu.
  async function providersReadiness() {
    const list = PROV().enabled();
    state.providers.total = list.length;
    state.providers.ready = list.filter((x) =>
      x.hasKey === true || x.keyOptional === true || !!(x.oauth && x.oauth.connected)).length;
  }

  // Paralel sohbetler: her sohbetin kendi isteği/iptal düğmesi vardır; bir
  // sohbet akarken diğerinde gönderim serbesttir (havuz 10 çıkışa dağıtır).
  const streamOf = (chatId) => state.streams[chatId];
  const isStreaming = (chatId) => !!state.streams[chatId];

  // markStreamByte / streamSilenceMs — akış canlılığı ölçüsü (sohbet başına).
  // Bağlantı yenileme (resync) "akan akış gerçekten sessiz mi?" sorusuna dayanır
  // ve EN TAZE akışın sessizliğini döndürür: bir akış üretmeye devam ediyorsa
  // ölü sayılmayız, hiçbir akış boşuna kesilmez (kesme turu baştan koşturur).
  // Hiç akış yoksa Infinity — conn.js bunu "sessizlik bilinmiyor" okur.
  function markStreamByte(chatId) {
    const st = state.streams[chatId];
    if (st) st.lastByteAt = Date.now();
  }
  function streamSilenceMs() {
    let min = Infinity;
    for (const id of Object.keys(state.streams)) {
      const st = state.streams[id];
      if (!st) continue;
      const ms = st.lastByteAt ? (Date.now() - st.lastByteAt) : Infinity;
      if (ms < min) min = ms;
    }
    return min;
  }

  // isChatBusy: sohbet meşgul mü — ana akış VEYA o sohbetin alt ajanları
  // (koşan/sırada). Alt ajan devrinde ana akış biter ama iş sürer; Gönder
  // kapanmalı ve Durdur erişilebilir kalmalı (eskiden Gönder erken açılıyor,
  // Durdur kayboluyordu).
  function isChatBusy(chatId) {
    if (!chatId) return false;
    if (isStreaming(chatId)) return true;
    const sa = window.RemonaSubagents;
    return !!(sa && sa.countRunning && sa.countRunning(chatId) > 0);
  }

  // setProvidersStatus — bağlantı durumu kaydı + çevrimdışı bandı. Üst çubukta
  // durum rozeti YOKTUR (kaldırıldı): durum, yalnız hiçbir bağlantı çalışmadığında
  // görünen bantla anlatılır; kimlik/anahtar bilgisi Ayarlar → Model ayarları'nda.
  function setProvidersStatus(st) {
    state.providers.status = st;
    const p = PROV();
    const prim = p && p.platform ? p.platform() : null;
    const offline = $('#offlineBanner');
    if (offline) offline.hidden = !(state.providers.total > 0 && state.providers.ready === 0);
    const ot = $('#offlineText');
    if (ot) ot.textContent = prim ? 'reMona hesabı bağlı değil' : 'Çalışan bağlantı yok';
    const ou = $('#offlineUrl');
    if (ou) ou.textContent = '';
    // Not: 'down' durumu açık akışları ÖLDÜRMEZ — sağlık yoklaması geçici
    // olarak aksayabilir ve çalışan bir üretimi kesmek "çalışıyorsa iptal
    // etme" kuralını bozar.
    updateStatusUI();
  }

  // ── hesap özeti (reMona) ────────────────────────────────────────────────
  //
  // Paket/kullanım bilgisi mağazanın /v1/account ucundan gelir (plan.js) ve
  // 5 dakika önbellekte tutulur; yalnız GİRİŞ YAPILMIŞKEN sorulur — giriş
  // yokken ağa hiç çıkılmaz. Başarısız okuma da önbelleğe girer: her çizim
  // ağa çıkmaz, bayat veri en fazla ACCOUNT_TTL kadar bekler.
  const ACCOUNT_TTL = 5 * 60 * 1000;
  let accountInfo = { at: 0, view: null, busy: false };

  async function refreshAccountInfo(force = false) {
    const p = PROV();
    if (!p || !p.connected || !p.connected()) return null;
    if (!force && accountInfo.at && Date.now() - accountInfo.at < ACCOUNT_TTL) return accountInfo.view;
    const plan = window.RemonaPlan;
    const view = plan && plan.fetchView ? await plan.fetchView().catch(() => null) : null;
    accountInfo = { at: Date.now(), view, busy: false };
    return view;
  }

  // planLine — hesap satırında/menüde görünen kısa paket etiketi. Yalnız GERÇEK
  // veriyle konuşur: paket durumu henüz okunmadıysa "etkin" DENMEZ (boş da
  // dönmez — çağıranlar yedek metin uydurup paket uydurmasın).
  function planLine() {
    const v = accountInfo.view;
    if (!v) return accountInfo.busy ? 'paket durumu okunuyor…' : 'paket bilgisi için İstatistik';
    if (v.state === 'ok' && v.model) {
      const name = v.model.name || 'Paket';
      return v.model.coder ? name + ' · etkin' : name;
    }
    if (v.state === 'disabled') return 'paket kapalı';
    if (v.state === 'error') return 'paket okunamadı';
    return 'paket bilgisi için İstatistik';
  }

  // refreshConnState — kimlik değişince (giriş/çıkış → oauth) bağlantı durumu
  // yeniden sayılır: çevrimdışı bandı yalnız GERÇEK durumu söyler (giriş
  // sonrası "bağlı değil" bandı kalkar, çıkışta geri gelir).
  async function refreshConnState() {
    await providersReadiness();
    setProvidersStatus(state.providers.ready > 0 ? 'ok' : (state.providers.total ? 'down' : 'none'));
  }

  // accountLogin / accountLogout — reMona hesabı akışının TEK yolu: kenar
  // çubuğu çağrısı, hesap menüsü ve boş durum kartı buradan geçer.
  async function accountLogin() {
    const r = await PROV().login();
    updateStatusUI();
    if (r && r.ok) {
      toast(r.already ? 'Zaten bağlı: ' + (r.account || '') : 'reMona hesabı bağlandı' + (r.account ? ': ' + r.account : ''), 'ok');
      await refreshConnState();
      refreshAccountInfo(true).then(updateStatusUI);
    } else {
      toast('Giriş yapılamadı: ' + ((r && r.error) || '?'), 'err');
    }
    return r;
  }

  async function accountLogout() {
    const r = await PROV().logout();
    accountInfo = { at: 0, view: null, busy: false };
    updateStatusUI();
    await refreshConnState();
    // Sağlayıcı durumu yenilendikten SONRA bant yeniden hesaplanır: aksi hâlde
    // açık sohbette çıkış yapılınca bayat "hazır" durumu bandı gizli bırakıyordu.
    updateStatusUI();
    if (r && r.ok) toast('reMona hesabı bağlantısı kesildi');
    else toast('Çıkış yapılamadı: ' + ((r && r.error) || '?'), 'err');
    return r;
  }

  // renderAccount — kenar çubuğu altındaki hesap bloğu + hesap menüsü başlığı.
  // Tek kaynak: reMona girişi (ana sağlayıcı). Ek sağlayıcılar burada anılmaz.
  function renderAccount() {
    const p = PROV();
    const prim = p && p.platform ? p.platform() : null;
    const signedIn = !!(p && p.connected && p.connected());
    const pend = p && p.pendingOf ? p.pendingOf() : null;
    const email = (p && p.accountEmail && p.accountEmail()) || '';
    // Paket etiketi UYDURULMAZ: giriş varken ve elimizdeki veri yok/bayatken
    // arka planda bir kez okunur, gelince hesap bloğu tazelenir. Açılışta plan
    // bilgisi hiç okunmadığı için satır sonsuza dek sabit bir metin gösterirdi.
    // Hata da önbelleğe girdiğinden bu tazeleme ACCOUNT_TTL'den sık çalışmaz.
    if (signedIn && !accountInfo.busy && (!accountInfo.view || Date.now() - accountInfo.at > ACCOUNT_TTL)) {
      accountInfo.busy = true;
      refreshAccountInfo().then(() => { accountInfo.busy = false; renderAccount(); });
    }
    const name = signedIn ? (email || 'reMona hesabı') : 'reMona hesabı';
    const sub = !prim ? 'platform kaydı yok'
      : signedIn ? planLine()
        : 'giriş yapılmadı';
    const sa = $('#saName');
    if (sa) sa.textContent = name;
    const sb = $('#saSub');
    // Metin değişimi tek başına görünmez: kısa kayma ile işaretlenir (durum
    // noktası rengini satır sınıflarından alır — ayrı bayrak yazılmaz).
    if (sb && sb.textContent !== sub) {
      sb.textContent = sub;
      replay(sb, 'sa-swap', 280);
    }
    const row = $('#sideAccount');
    if (row) {
      row.classList.toggle('signed-in', signedIn);
      row.classList.toggle('pending', !!pend);
    }
    const cta = $('#saSignIn');
    if (cta) {
      const showCta = !signedIn && !pend;
      const appeared = showCta && cta.hidden;
      cta.hidden = !showCta;
      if (appeared) replay(cta, 'anim-in', 320); // ilk açılışta/çıkışta yumuşak giriş
    }
    const pendBox = $('#saPending');
    if (pendBox) {
      pendBox.hidden = !pend;
      const t = $('#saPendingText');
      if (t) t.textContent = (pend && pend.message) || 'giriş sürüyor…';
    }
    const an = $('#amAcctName');
    if (an) an.textContent = name;
    const as = $('#amAcctSub');
    if (as) as.textContent = sub;
    const planSec = $('#amPlanSec');
    if (planSec) planSec.hidden = !signedIn;
    const loginSec = $('#amLoginSec');
    if (loginSec) loginSec.hidden = signedIn;
    // Çıkış en altta ayrı bölümde (reMona "Disconnect" düzeni): yalnız bağlıyken.
    const logoutSec = $('#amLogoutSec');
    if (logoutSec) logoutSec.hidden = !signedIn;
    // Görünüm seçeneklerinin işaretleri (tek kaynak: state.config)
    $$('#accountMenu [data-am="theme"]').forEach((b) => b.classList.toggle('on', (state.config.theme || 'dark') === b.dataset.amVal));
    $$('#accountMenu [data-am="imode"]').forEach((b) => b.classList.toggle('on', normalizeImode(state.config.imode) === b.dataset.amVal));
  }

  // updateStatusUI — kenar çubuğu hesap bloğunu tazeler. Alt durum çubuğu
  // KALDIRILDI (index.html'deki tasarım notu: durum yalnız bağlantı kopma
  // bandında ve Ayarlar → Model ayarları'nda gösterilir). Buradaki üç yazım
  // (#statusModelLine/#statusModelSub/#statusText) o çubuğun kalıntısıydı:
  // DOM'da karşılıkları yoktu, yani "seçili model" hiçbir yere yazılmıyordu.
  // Model adı zaten besteci çipinde (#btnRunCfg) yaşıyor.
  function updateStatusUI() {
    renderAccount();
  }

  // ───────────────────────────── sohbet yönetimi ─────────────────────────────

  function sortedChats() {
    // Alt ajanlar (sub) kendi sohbet kayıtlarıdır ama listede görünmez:
    // ana mesajdaki karttan açılırlar.
    return state.chats
      .filter((c) => !c.sub)
      .sort((a, b) =>
        (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updatedAt - a.updatedAt);
  }

  // Ekranlar: Sohbet ve Coder AYRI ekranlardır (masaüstü tarzı). Aktif ekran kenar
  // çubuğu listesini, boş durumu ve yeni sohbet akışını belirler.
  function activeScreen() { return state.config.activeScreen === 'agent' ? 'agent' : 'chat'; }

  // Görünüm nesnesi: gerçek sohbet ya da henüz gönderilmemiş TASLAK. Taslak
  // sohbet listesine girmez; gönder butonuna basılınca gerçek sohbete dönüşür.
  function viewOf() { return activeChat() || state.draft; }

  function buildChat(props = {}) {
    const mode = props.mode === 'agent' ? 'agent' : 'chat';
    return {
      id: uid(),
      title: '',
      mode,
      model: state.config.defaultModel || '',
      workspace: mode === 'agent' ? (state.config.workspace || '') : '',
      permMode: state.config.permMode || 'full', // coder izin modu (sohbete sabit)
      permProfile: state.config.permProfile || '', // izin profili (B04; '' = kapalı)
      planFirst: state.config.planFirst === true, // önce planla → onay → uygula
      effort: state.config.effort || '', // düşünme eforu ('' | low | high | max)
      search: state.config.search || '', // web araması / derin araştırma ('' | web | advanced)
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...props,
    };
  }

  // ── projeler (sohbet tarzı: sohbetleri gruplayan klasörler) ──

  const projectById = (id) => state.projects.find((p) => p.id === id) || null;
  const projectName = (id) => { const p = projectById(id); return p ? p.name : ''; };

  const newProjectId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // ── proje kökleri (reMona modeli) ──
  // Bir proje N kaynak klasör taşır; biri "ana"dır (ana kök çalışma alanıdır).
  // Eski tek klasörlü kayıtlar (`path`) okuma sırasında kök listesine taşınır:
  // şema büyür, mevcut kayıtlar bozulmaz.
  const normPath = (v) => String(v == null ? '' : v).replace(/[\\/]+$/, '').trim();

  function projectRoots(p) {
    if (!p) return [];
    if (!Array.isArray(p.roots)) p.roots = [];
    if (!p.roots.length && p.path) p.roots = [{ rootPath: String(p.path), isPrimary: true }];
    return p.roots;
  }

  function projectRootPaths(p) {
    return projectRoots(p).map((r) => normPath(r && r.rootPath)).filter(Boolean);
  }

  function projectPrimaryRoot(p) {
    const roots = projectRoots(p);
    const primary = roots.find((r) => r && r.isPrimary);
    return normPath((primary && primary.rootPath) || (roots[0] && roots[0].rootPath) || (p && p.path));
  }

  function setProjectRoots(p, paths, primaryPath) {
    if (!p) return [];
    const seen = new Set();
    const roots = [];
    for (const raw of Array.isArray(paths) ? paths : []) {
      const path = normPath(raw);
      const key = path.toLowerCase();
      if (!path || seen.has(key)) continue;
      seen.add(key);
      roots.push({ rootPath: path, isPrimary: false });
    }
    const want = normPath(primaryPath).toLowerCase();
    const chosen = roots.find((r) => r.rootPath.toLowerCase() === want) || roots[0] || null;
    for (const r of roots) r.isPrimary = r === chosen;
    p.roots = roots;
    p.path = chosen ? chosen.rootPath : '';
    return roots;
  }

  // Kayıt normalizasyonu — yükleme kapısında BİR kez. Dönen true "diske yaz".
  function normalizeProject(p) {
    if (!p || typeof p !== 'object') return false;
    let changed = false;
    if (typeof p.name !== 'string') { p.name = String(p.name || 'proje'); changed = true; }
    if (typeof p.pinned !== 'boolean') { p.pinned = false; changed = true; }
    if (typeof p.collapsed !== 'boolean') { p.collapsed = false; changed = true; }
    const before = JSON.stringify(p.roots || null);
    projectRoots(p);
    if (p.roots.length) {
      const primary = p.roots.find((r) => r && r.isPrimary) || p.roots[0];
      for (const r of p.roots) r.isPrimary = r === primary;
      p.path = normPath(primary && primary.rootPath);
    } else if (p.path) {
      p.path = normPath(p.path);
    }
    if (JSON.stringify(p.roots || null) !== before) changed = true;
    return changed;
  }

  // Klasör bir projenin HERHANGİ bir köküne bağlıysa o proje döner (yol tek
  // kimliktir: aynı klasör ikinci kez proje yaratmaz).
  function projectByFolder(dir) {
    const key = normPath(dir).toLowerCase();
    if (!key) return null;
    return state.projects.find((p) => projectRootPaths(p).some((x) => x.toLowerCase() === key)) || null;
  }

  function ensureProject(name) {
    name = String(name || '').trim().slice(0, 40);
    if (!name) return null;
    let p = state.projects.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (p) return p;
    // reMona kuralı: yeni proje listenin EN BAŞINA girer (order prepend).
    p = { id: newProjectId(), name, path: '', roots: [], pinned: false, createdAt: Date.now(), collapsed: false };
    p.pos = nextProjectPos();
    state.projects.push(p);
    persist();
    return p;
  }

  // Klasör → proje: AÇILAN HER KLASÖR BİR PROJEDİR (sınırsız; yol tek kimliktir –
  // aynı klasör tekrar seçilirse mevcut proje seçilir). Ad klasörün son bileşenidir.
  function addProjectFromFolder(dir) {
    const path = normPath(dir);
    if (!path) return null;
    let p = projectByFolder(path);
    if (!p) {
      const name = path.split(/[\\/]/).filter(Boolean).pop() || 'proje';
      p = { id: newProjectId(), name, path: '', roots: [], pinned: false, createdAt: Date.now(), collapsed: false };
      setProjectRoots(p, [path], path);
      p.pos = nextProjectPos();
      state.projects.push(p);
    } else {
      p.collapsed = false;
    }
    state.activeProjectId = p.id; // yeni görevler bu projeye düşsün
    persist();
    renderChatList();
    updateScreenUI();
    toast(p.createdAt && Date.now() - p.createdAt < 1500 ? 'Proje oluşturuldu: ' + p.name : 'Bu klasör zaten proje: ' + p.name, 'ok');
    return p;
  }

  // Klasör seçme tek kapıdır: native seçici (window.remona.pickFolder) ve denetim
  // kancası (window.remonaTest.pickFolder) buradan ayrılır. Tüm çağıranlar bu
  // fonksiyonu kullandığı için test, üretim kodunu değiştirmeden klasör seçtirir.
  async function pickFolder(title) {
    const b = (window.remonaTest && window.remonaTest.pickFolder) ? window.remonaTest : window.remona;
    return b.pickFolder(title);
  }

  // Klasör seçici: AÇILAN HER KLASÖR PROJE OLUR. Besteci klasör düğmesi,
  // komut paletindeki hızlı yol, projeye-taşı akışı ve çalışma alanı sorusu
  // buradan geçer. Projeler bölümündeki + ise çoklu kök diyaloğunu açar.
  async function createProjectFromFolder(title) {
    const dir = await pickFolder(title || 'Klasör seç (seçtiğin klasör bir projeye dönüşür)');
    if (!dir) return null;
    return addProjectFromFolder(dir);
  }

  // Projeye bağlı bir klasör varsa coder sohbetinin çalışma alanı ANA kök olur
  // (kullanıcı sohbete özel bir klasör seçmediyse).
  function applyProjectWorkspace(chat, p) {
    const root = projectPrimaryRoot(p);
    if (!chat || !root) return;
    if (chat.mode === 'agent' && !chat.workspace) chat.workspace = root;
  }

  // Çalışma alanı çözümü — TEK doğruluk kaynağı:
  //   sohbet → sohbetin projesi → seçili proje → genel varsayılan.
  // Proje klasörü bağlıyken klasör SORULMAZ: "açılan her klasör bir projedir"
  // kuralı o klasörde çalışma iznini de taşır. Sohbetin kendi workspace'i
  // (besteci klasör düğmesi) her zaman önde gelir.
  function resolveWorkspace(view, opts = {}) {
    const v = view || activeChat() || state.draft;
    const direct = String((v && v.workspace) || '').trim();
    if (direct) return direct;
    // inheritActive:false → o an SEÇİLİ proje miras alınmaz. Zamanlanmış
    // görev bunu kullanır: görevin kendi projesi bağlayıcıdır, kullanıcı
    // başka projeye geçse bile görev kendi klasöründe koşar (eskiden görev
    // seçili projeyi miras alıyordu: arka planda yanlış klasörde koşabiliyordu).
    const ids = opts.inheritActive === false ? [v && v.projectId] : [v && v.projectId, state.activeProjectId];
    for (const id of ids) {
      const p = id ? projectById(id) : null;
      const path = projectPrimaryRoot(p);
      if (path) return path;
    }
    return String(state.config.workspace || '').trim();
  }

  const projectChatCount = (id) => state.chats.filter((c) => c.projectId === id).length;

  // Proje "okunmadı" işareti: proje KAPALIYKEN içindeki okunmamış görevler tek
  // noktayla görünür (reMona: !expanded && hasUnread). Açıkken görev satırı kendi
  // ci-unread işaretini taşıdığı için nokta çizilmez.
  const projectHasUnread = (p) => state.chats.some((c) => c.projectId === p.id && c.mode === 'agent' && c.unread && !c.archived);

  // Bir projenin ait olduğu görünür grup: sabitlenen projeler üstte ayrı bir
  // sıralama listesidir; sürükleme yalnız KENDİ grubunda çalışır (reMona iki
  // ayrı sortable bağlamı vardır).
  const projectGroup = (p) => (p && p.pinned ? 'pinned' : 'regular');
  function projectGroupIds(p) {
    const group = projectGroup(p);
    return sortedProjects().filter((x) => projectGroup(x) === group).map((x) => x.id);
  }

  // Proje sırası. Kullanıcı satırı sürükleyerek (ya da menüden "Yukarı/Aşağı
  // taşı") DÜZENLEDİYSE o sıra üstündedir: `pos` elle konulan sıra numarasıdır.
  // Hiçbir proje elle sıralanmadıysa eski kural çalışır — son hareket zamanına
  // göre (içindeki en yeni sohbet ölçüt). Böylece var olan davranış, kullanıcı
  // kararı verene kadar BİREBİR korunur.
  const projectPos = (p) => (p && Number.isFinite(p.pos) ? p.pos : null);
  const hasManualProjectOrder = () => state.projects.some((p) => projectPos(p) !== null);

  function sortedProjects() {
    const lastAt = (p) => state.chats.reduce((m, c) => (c.projectId === p.id ? Math.max(m, c.updatedAt || 0) : m), p.createdAt || 0);
    if (!hasManualProjectOrder()) return [...state.projects].sort((a, b) => lastAt(b) - lastAt(a));
    // Elle sıra üstün: konumlu projeler `pos`a göre, konumlanmamışlar (sıra
    // özelliği eklenmeden önce kaydedilmiş kayıtlar) listenin sonunda.
    return [...state.projects].sort((a, b) => {
      const pa = projectPos(a);
      const pb = projectPos(b);
      if (pa !== null && pb !== null) return pa - pb;
      if (pa !== null) return -1;
      if (pb !== null) return 1;
      return lastAt(b) - lastAt(a);
    });
  }

  // withProjectOrder — verilen kimlik sırasını TÜM projelere yazar. İlk
  // sürüklemede çağrılır ve o an görünen sırayı korur (yani "ilk sürükleme"
  // mevcut düzeni değiştirmez, yalnız düzeni sabitler).
  function withProjectOrder(ids) {
    state.projects.forEach((p) => {
      const i = ids.indexOf(p.id);
      p.pos = i >= 0 ? i : ids.length;
    });
  }

  // Yeni proje elle sıralı listede en BAŞTA durur (mevcut kural da yeni işi en
  // üste koyar): en küçük pos'tan küçük bir sayı.
  function nextProjectPos() {
    const nums = state.projects.map(projectPos).filter((n) => n !== null);
    return nums.length ? Math.min.apply(null, nums) - 1 : 0;
  }

  function resetProjectOrder() {
    state.projects.forEach((p) => { delete p.pos; });
  }

  // dropProject — sürükleme bırakma: hedef satırın ÜSTÜ/ALTINA taşır. Görünür
  // sıra üzerinden çalışır; hiçbir şey değişmiyorsa yazmaz (gereksiz kayıt olmaz).
  function dropProject(id, targetId, before) {
    const moving = projectById(id);
    const target = projectById(targetId);
    if (!moving || !target || projectGroup(moving) !== projectGroup(target)) return false;
    const ids = sortedProjects().map((p) => p.id);
    const from = ids.indexOf(id);
    if (from < 0 || !targetId || targetId === id) return false;
    ids.splice(from, 1);
    let at = ids.indexOf(targetId);
    if (at < 0) { ids.splice(from, 0, id); return false; }
    if (!before) at += 1;
    if (at === from) return false;
    ids.splice(at, 0, id);
    withProjectOrder(ids);
    persist();
    renderChatList();
    return true;
  }

  // ── proje satırı: sürükleyerek sıralama ──
  //
  // Sözleşme tarayıcı paneli sekmeleriyle AYNI (browser.js → bindTabDrag):
  //   • pointer + 5px eşik → kısa tıklamalar normal tıklama olarak kalır,
  //   • HTML5 sürükleme YOK: imleç altında hayalet kutu ve yanlış metin seçimi
  //     pürüzleri oluşmaz,
  //   • sürükleme boyunca DOM DEĞİŞMEZ — yalnız kaynak satır soluklaşır ve
  //     hedef satırda ince bir çizgi belirir. Bu, "sürükleme dışında hiçbir
  //     konum değişmesin" kuralının doğrudan karşılığı: liste akmaz, kenar
  //     çubuğu genişliği ve diğer bölümler yerinde kalır,
  //   • bırakınca TEK çizim yapılır; kaydırma konumu renderChatList'in
  //     sarmalayıcısında korunur.
  let suppressProjClick = false;

  function bindProjectDrag(list) {
    if (!list || list.__projDragBound) return;
    list.__projDragBound = true;
    let drag = null;

    const cleanup = () => {
      if (!drag) return;
      const rows = list.querySelectorAll('.proj-row');
      rows.forEach((el) => el.classList.remove('dragging', 'drop-before', 'drop-after'));
      document.body.classList.remove('proj-dragging');
      drag = null;
    };

    list.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const row = e.target.closest('.proj-row');
      if (!row) return;
      if (e.target.closest('.proj-actions, .proj-add')) return; // düğmeler satırı sürüklemez
      drag = { id: row.dataset.project, row, x0: e.clientX, y0: e.clientY, moved: false, drop: null };
    });

    list.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (!drag.moved) {
        if (Math.abs(e.clientX - drag.x0) < 5 && Math.abs(e.clientY - drag.y0) < 5) return;
        drag.moved = true;
        drag.row.classList.add('dragging');
        document.body.classList.add('proj-dragging');
        try { list.setPointerCapture(e.pointerId); } catch { /* yoksay */ }
      }
      const rows = Array.from(list.querySelectorAll('.proj-row'));
      let best = null;
      for (const el of rows) {
        if (el === drag.row) continue;
        const r = el.getBoundingClientRect();
        if (e.clientY >= r.top && e.clientY <= r.bottom) {
          best = { id: el.dataset.project, before: e.clientY < r.top + r.height / 2 };
          break;
        }
      }
      // Satır aralarının boşluğuna denk gelirse listenin ucuna yaklaştır.
      if (!best && rows.length) {
        const first = rows[0].getBoundingClientRect();
        const last = rows[rows.length - 1].getBoundingClientRect();
        if (e.clientY < first.top) best = { id: rows[0].dataset.project, before: true };
        else if (e.clientY > last.bottom) best = { id: rows[rows.length - 1].dataset.project, before: false };
      }
      rows.forEach((el) => el.classList.remove('drop-before', 'drop-after'));
      if (best) {
        const el = rows.find((x) => x.dataset.project === best.id);
        if (el) el.classList.add(best.before ? 'drop-before' : 'drop-after');
      }
      drag.drop = best;
    });

    const endDrag = (e) => {
      if (!drag) return;
      const d = drag;
      try { list.releasePointerCapture(e.pointerId); } catch { /* yoksay */ }
      cleanup();
      if (!d.moved) return;          // tıklama akışı bozulmasın
      suppressProjClick = true;      // sürükleme, tıklamaya dönüşmesin
      if (!d.drop) return;
      if (dropProject(d.id, d.drop.id, d.drop.before)) toast('Proje sırası değişti');
    };
    list.addEventListener('pointerup', endDrag);
    list.addEventListener('pointercancel', endDrag);
    // Escape sürüklemeyi iptal eder (bırakma yapılmaz).
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') cleanup(); });
  }

  // moveProject — menüden bir satır yukarı/aşağı (sürüklemenin klavyeyle
  // yapılan karşılığı; sürüklemenin göremediği yol burada).
  function moveProject(id, delta) {
    const p = projectById(id);
    if (!p) return false;
    const ids = projectGroupIds(p);
    const from = ids.indexOf(id);
    const to = Math.max(0, Math.min(ids.length - 1, from + delta));
    if (from < 0 || from === to) return false;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    const all = sortedProjects().map((x) => x.id);
    const group = new Set(ids);
    let at = 0;
    const merged = all.map((x) => (group.has(x) ? ids[at++] : x));
    withProjectOrder(merged);
    persist();
    renderChatList();
    return true;
  }

  async function renameProjectFlow(p) {
    const name = await ask({ title: 'Projeyi yeniden adlandır', text: '', value: p.name, okLabel: 'Kaydet' });
    if (name === null || name === undefined) return;
    const v = String(name).trim().slice(0, 40);
    if (!v) return;
    p.name = v;
    persist();
    renderChatList();
    refreshTaskPanel(); // grup başlığı proje adını taşır: panel açıkken tazelenmeli
  }

  async function deleteProjectFlow(p) {
    const victims = state.chats.filter((c) => c.projectId === p.id && !c.sub);
    const n = victims.length;
    const tn = (state.config.automations || []).filter((t) => t.projectId === p.id).length;
    const yes = await ask({
      title: 'Projeyi sil',
      text: `"${p.name}" projesi silinsin mi?`
        + (n ? ` İçindeki ${n} sohbet de silinir.` : '')
        + (tn ? ` Bu projeye bağlı ${tn} görev silinmez, projesiz kalır.` : ''),
      okLabel: 'Sil',
    });
    if (!yes) return;
    // Projeye bağlı sohbetler projeyle BİRLİKTE silinir: projeyi kaldıran kullanıcı
    // içindeki işleri "projesiz" olarak geride bırakmak istemez. Her sohbet tek
    // sohbet silme yolundan geçer (akan koşu iptali, ek dosyalar, alt ajanlar,
    // tarayıcı/terminal kapsamı, koordinasyon defteri); yazma/çizim döngü sonunda
    // TEK turda yapılır (quiet) — sohbet başına ayrı render turu koşmaz.
    for (const c of victims) await deleteChat(c.id, { quiet: true });
    // Görevler bağı KAYBETMEZ, projesiz kalır: görev tanımı kullanıcının
    // emeğidir, projeyle birlikte yok edilmez (koşusu genel çalışma alanına düşer).
    state.config.automations = taskList().map((t) => t.projectId === p.id ? { ...t, projectId: '' } : t);
    state.projects = state.projects.filter((x) => x.id !== p.id);
    if (state.activeProjectId === p.id) state.activeProjectId = null;
    // Açık taslak da o projeye bağlıysa bağı düşer: silinen projeye işaret eden
    // bir görünüm kalmasın (yeni görev bundan sonra projesiz doğar).
    if (state.draft && state.draft.projectId === p.id) state.draft.projectId = '';
    projExpanded.delete(p.id);
    persist();
    renderChatList();
    renderChat({ jump: true });
    syncSessionScopes();
    refreshTaskPanel(); // görev bağı düştü: panel açıkken eski grubu göstermeye devam etmesin
    toast(n ? `Proje ve ${n} sohbet silindi` : 'Proje silindi');
  }

  // ── proje düzenleyici (reMona ProjectEditor'ün karşılığı) ──
  //
  // reMona proje; ad + N kaynak klasör + bir "ana" klasörden oluşur. Klasör
  // ekleme native seçiciden geçer (pickFolder), aynı klasör iki kez eklenmez,
  // ana klasör çalışma alanıdır. Yeni proje kaydedilirken aynı köke bağlı bir
  // proje varsa İKİNCİ kayıt açılmaz; var olan proje açılır (reMona restore).
  let projectEditor = null;

  function projectsSectionCollapsed() {
    try { return localStorage.getItem('remona.projects.section-collapsed') === '1'; } catch { return false; }
  }
  function setProjectsSectionCollapsed(v) {
    try { localStorage.setItem('remona.projects.section-collapsed', v ? '1' : '0'); } catch { /* yoksay */ }
  }

  async function openProjectFolder(p, root) {
    const dir = normPath(root || projectPrimaryRoot(p));
    if (!dir) { toast('Bu projede klasör yok', 'err'); return; }
    try {
      const r = await window.remona.openPath(dir);
      if (r && r.ok === false) toast('Klasör açılamadı: ' + (r.error || '?'), 'err');
    } catch { toast('Klasör açılamadı', 'err'); }
  }

  function projectEditorRootsHTML() {
    const st = projectEditor;
    if (!st || !st.roots.length) {
      return '<div class="pm-empty">Henüz kaynak klasör yok — “Klasör ekle” ile en az bir klasör seçin. Ana klasör çalışma alanı olur.</div>';
    }
    return st.roots.map((path, i) => `
      <div class="pm-root" data-pmroot="${i}">
        <span class="pm-root-ico">${ICON('folder', 14)}</span>
        <span class="pm-root-path" title="${esc(path)}">${esc(path)}</span>
        ${path === st.primary
          ? '<span class="pm-badge" title="Ana klasör — çalışma alanı buradan gelir">Ana</span>'
          : `<button type="button" class="pm-set" data-pmact="primary" data-pmroot="${i}">Ana yap</button>`}
        <button type="button" class="pm-remove" data-pmact="remove" data-pmroot="${i}" title="Klasörü çıkar" aria-label="Klasörü çıkar">${ICON('x', 12)}</button>
      </div>`).join('');
  }

  function renderProjectEditorRoots() {
    const box = $('#projEditorRoots');
    if (box) box.innerHTML = projectEditorRootsHTML();
  }

  function openProjectEditor(p) {
    projectEditor = {
      id: p ? p.id : '',
      name: p ? p.name : '',
      roots: p ? projectRootPaths(p) : [],
      primary: p ? projectPrimaryRoot(p) : '',
    };
    $('#projEditorTitle').textContent = p ? 'Projeyi düzenle' : 'Yeni proje';
    $('#projEditorName').value = projectEditor.name;
    $('#projEditorDelete').hidden = !p;
    renderProjectEditorRoots();
    $('#modalProject').classList.remove('hidden');
    enterModal($('#modalProject'));
    setTimeout(() => { const n = $('#projEditorName'); if (n) { n.focus(); n.select(); } }, 30);
  }

  function closeProjectEditor() {
    projectEditor = null;
    $('#modalProject').classList.add('hidden');
    exitModal($('#modalProject'));
  }

  async function addProjectEditorRoot() {
    if (!projectEditor) return;
    const dir = await pickFolder('Projeye klasör ekle');
    if (!dir) return;
    const path = normPath(dir);
    if (!path) return;
    if (!projectEditor.roots.some((x) => x.toLowerCase() === path.toLowerCase())) {
      projectEditor.roots.push(path);
    }
    if (!projectEditor.primary) projectEditor.primary = path;
    renderProjectEditorRoots();
  }

  function saveProjectEditor() {
    if (!projectEditor) return;
    const name = String($('#projEditorName').value || '').trim().slice(0, 40) || 'Yeni proje';
    const roots = projectEditor.roots.slice();
    const primary = projectEditor.primary || roots[0] || '';
    if (!roots.length) {
      toast('En az bir kaynak klasör ekleyin', 'err');
      return;
    }

    // Aynı kök KÜMESİNE sahip proje varsa yeni kayıt AÇILMAZ: var olan açılır
    // (reMona restore: kök sayısı ve tüm kökler eşleşmeli).
    if (!projectEditor.id && roots.length) {
      const key = (x) => x.toLowerCase();
      const hit = state.projects.find((x) => {
        const have = projectRootPaths(x);
        return have.length === roots.length && roots.every((r) => have.some((h) => key(h) === key(r)));
      });
      if (hit) {
        hit.collapsed = false;
        state.activeProjectId = hit.id;
        closeProjectEditor();
        saveDebounced();
        renderChatList();
        updateScreenUI();
        toast('Bu klasör zaten proje: ' + hit.name, 'ok');
        return;
      }
    }

    let p = projectEditor.id ? projectById(projectEditor.id) : null;
    const isNew = !p;
    if (!p) {
      p = { id: newProjectId(), name, path: '', roots: [], pinned: false, createdAt: Date.now(), collapsed: false };
      p.pos = nextProjectPos();
    }
    p.name = name;
    p.nameOverridden = true;
    setProjectRoots(p, roots, primary);
    if (isNew) state.projects.push(p);
    state.activeProjectId = p.id;
    p.collapsed = false;
    closeProjectEditor();
    persist();
    renderChatList();
    updateScreenUI();
    refreshTaskPanel();
    toast(isNew ? 'Proje oluşturuldu: ' + p.name : 'Proje güncellendi: ' + p.name, 'ok');
  }

  async function deleteProjectFromEditor() {
    const id = projectEditor && projectEditor.id;
    const p = id ? projectById(id) : null;
    closeProjectEditor();
    if (p) await deleteProjectFlow(p);
  }

  // Sohbeti bir projeye taşır (mevcut projeden seç ya da yeni oluştur).
  async function moveToProjectFlow(chat) {
    if (!chat) return;
    const opts = sortedProjects().map((p) => ({
      value: p.id, label: p.name, icon: 'folder',
      hint: projectChatCount(p.id) + ' sohbet',
      current: chat.projectId === p.id,
    }));
    opts.unshift({ value: '__new__', label: 'Yeni proje…', icon: 'plus', hint: 'klasör seç — klasör proje olur' });
    if (chat.projectId) opts.push({ value: '', label: 'Projeden çıkar', icon: 'x' });
    const v = await pickList({ title: 'Projeye taşı', options: opts });
    if (v === null || v === undefined) return;
    let p = null;
    if (v === '__new__') {
      p = await createProjectFromFolder();
      if (!p) return;
    } else if (v === '') {
      chat.projectId = '';
      chat.workspace = chat.mode === 'agent' ? (state.config.workspace || '') : chat.workspace;
      toast('Projeden çıkarıldı');
    } else {
      p = projectById(v);
      if (!p) return;
    }
    if (p) {
      chat.projectId = p.id;
      applyProjectWorkspace(chat, p);
      toast('Projeye taşındı: ' + p.name, 'ok');
    }
    persist();
    renderChatList();
    if (chat.id === state.activeId) renderChat();
  }

  // ── taslak: yeni sohbet gönderilene kadar oluşturulmaz ──
  //
  // "Yeni sohbet" tıklaması listeye boş bir kayıt düşürmez; besteci hazır bir
  // taslak açılır. Gönder'e basılınca taslak gerçek sohbete dönüşür ve ancak
  // o zaman kenar çubuğunda görünür (sohbet/masaüstü davranışı).

  // draftHasContent: taslakta korunacak bir şey var mı (metin ya da ek).
  function draftHasContent() {
    const inp = $('#input');
    if (inp && String(inp.value || '').trim()) return true;
    return !!(state.draft && (state.pendingAtts[state.draft.id] || []).length);
  }

  // confirmAbandonDraft: taslakta içerik varken silme ONAY ister (onaysız
  // kayıp yok). Boş taslak sessizce gider.
  async function confirmAbandonDraft() {
    if (!state.draft || !draftHasContent()) return true;
    const ok = await ask({
      title: 'Taslak silinsin mi?',
      text: 'Gönderilmemiş bir taslağınız var. Devam ederseniz taslak metni ve ekleri silinir.',
      okLabel: 'Taslağı sil',
    });
    return !!ok;
  }

  // stashDraft: ekran değişiminde taslağı (görünüm + metin + ekler + tarayıcı
  // kapsamı) o ekran için saklar; dönünce geri gelir. Boş taslak saklanmaz.
  function stashDraft() {
    const d = state.draft;
    if (!d) return;
    if (!draftHasContent()) {
      abandonDraft();
      return;
    }
    const inp = $('#input');
    state.draftStash[d.mode] = { view: d, text: inp ? inp.value : '' };
    state.draft = null; // görünümden çıkar, SİLİNMEZ
  }

  async function startDraft(mode = 'chat') {
    mode = mode === 'agent' ? 'agent' : 'chat';
    if (state.draft) {
      if (state.draft.mode === mode) {
        // Aynı ekranda yeni sohbet isteği: içerik varsa onaysız silme.
        if (draftHasContent()) {
          const ok = await ask({
            title: 'Taslak silinsin mi?',
            text: 'Gönderilmemiş bir taslağınız var. Yeni sohbet açılırsa taslak metni ve ekleri silinir.',
            okLabel: 'Taslağı sil',
          });
          if (!ok) return state.draft;
        }
        abandonDraft();
      } else {
        stashDraft(); // ekran değişimi: koru, dönünce geri gelir
      }
    }
    state.config.activeScreen = mode;
    state.activeId = null;
    const stashed = state.draftStash[mode];
    delete state.draftStash[mode];
    // Taslak GERÇEK kimlikle doğar (draft:true yalnız listeye girmesini engeller):
    // böylece tarayıcı sandbox'ı taslak aşamasında kurulur ve gönderim anında
    // kapsam kimliği değişmeden gerçek sohbete taşınır.
    state.draft = stashed ? stashed.view : buildChat({ mode, draft: true });
    if (!stashed) {
      // Coder ekranında seçili proje varsa yeni görev ORAYA düşer: görev projeye
      // bağlanır ve çalışma alanı proje klasörü olur.
      const proj = mode === 'agent' ? projectById(state.activeProjectId) : null;
      if (proj) {
        state.draft.projectId = proj.id;
        const root = projectPrimaryRoot(proj);
        if (root) state.draft.workspace = root;
      }
    }
    persist();
    renderChatList();
    updateScreenUI();
    renderChat({ jump: true });
    syncSessionScopes(); // bu taslağın kendi sandbox'ı görünür (dock + tarayıcı + terminal)
    const inp = $('#input');
    if (inp) {
      inp.value = stashed ? stashed.text : ''; // saklanan metin geri gelir
      autoGrow();
    }
    focusComposer();
    return state.draft;
  }

  // Çalışma alanından yeni görev: seçili projeyi bırakır, taslağa yolu yazar.
  async function startDraftInWorkspace(ws, projectId = '') {
    const path = String(ws || '').trim();
    if (!path) return;
    const pid = String(projectId || '').trim();
    state.config.workspace = path;
    ensureWorkspaceRecord(path);
    state.activeProjectId = pid || null;
    await startDraft('agent');
    if (state.draft) {
      state.draft.projectId = pid;
      state.draft.workspace = path;
      persist();
      renderChatList();
      renderChat();
    }
    toast('Çalışma alanı: ' + path);
  }

  // Sabitle: kayıt kalıcı; sabitlenen çalışma alanı listede önce gelir.
  function toggleWorkspacePin(id) {
    const rec = state.workspaces.find((w) => w.id === id);
    if (!rec) return;
    rec.pinned = !rec.pinned;
    persist();
    renderChatList();
    toast(rec.pinned ? 'Çalışma alanı sabitlendi: ' + rec.title : 'Sabitleme kaldırıldı: ' + rec.title);
  }

  // Yeniden bağla: eksik klasör seçilir; kayıt yolu ve gruptaki görevler taşınır.
  async function relinkWorkspace(id) {
    const rec = state.workspaces.find((w) => w.id === id);
    if (!rec) return;
    const dir = await pickFolder('Çalışma alanı klasörü seç');
    if (!dir) return;
    const oldKey = wsKeyOf(rec.path);
    const next = String(dir).trim().replace(/[\\/]+$/, '');
    if (!next) return;
    rec.path = next;
    rec.title = wsLabelOf(next);
    let moved = 0;
    for (const c of state.chats) {
      if (!c.workspace) continue;
      if (wsKeyOf(c.workspace) === oldKey) { c.workspace = next; moved += 1; }
    }
    if (wsKeyOf(state.config.workspace) === oldKey) state.config.workspace = next;
    wsStatus.delete(oldKey);
    wsStatus.delete(wsKeyOf(next));
    persist();
    renderChatList();
    if (activeChat()) renderChat();
    toast('Çalışma alanı yeniden bağlandı: ' + next + (moved ? ' · ' + moved + ' görev' : ''));
  }

  // Çalışma alanı seçici: kayıtlı alanlardan birini varsayılan yapar ve
  // orada yeni görev açar; yeni klasör seçimi de buradan yapılır.
  async function chooseWorkspaceFlow() {
    const currentKey = wsKeyOf(state.config.workspace);
    const opts = state.workspaces.filter((w) => !w.archived).map((w) => {
      const st = workspaceStatusOf(w.path);
      const missing = st && st.ok === false;
      return {
        value: w.id,
        label: w.title || wsLabelOf(w.path),
        hint: w.path + (missing ? ' · klasör yok' : ''),
        icon: missing ? 'warn' : 'folder',
        current: wsKeyOf(w.path) === currentKey,
      };
    });
    // Proje kökleri de seçilebilir: seçim proje görevi olarak açılır (tek çatı).
    const seenPaths = new Set(state.workspaces.map((w) => wsKeyOf(w.path)));
    for (const p of state.projects) {
      for (const root of projectRootPaths(p)) {
        if (!root || seenPaths.has(wsKeyOf(root))) continue;
        seenPaths.add(wsKeyOf(root));
        opts.push({ value: 'proj:' + p.id + ':' + root, label: wsLabelOf(root) || root, hint: 'proje · ' + p.name, icon: 'folder' });
      }
    }
    opts.unshift({ value: '__new__', label: 'Klasör ekle…', hint: 'yeni çalışma alanı', icon: 'plus' });
    const v = await pickList({ title: 'Çalışma alanı seç', options: opts });
    if (v === null || v === undefined) return;
    if (v === '__new__') {
      const dir = await pickFolder('Çalışma alanı klasörü seç');
      if (!dir) return;
      const rec = ensureWorkspaceRecord(dir);
      if (rec) await startDraftInWorkspace(rec.path);
      return;
    }
    if (String(v).startsWith('proj:')) {
      const rest = String(v).slice(5);
      const at = rest.indexOf(':');
      const pid = at > 0 ? rest.slice(0, at) : '';
      const root = at > 0 ? rest.slice(at + 1) : '';
      const project = projectById(pid);
      if (!project || !root) return;
      ensureWorkspaceRecord(root);
      await startDraftInWorkspace(root, project.id);
      return;
    }
    const rec = state.workspaces.find((w) => w.id === v);
    if (!rec) return;
    const st = workspaceStatusOf(rec.path);
    if (st && st.ok === false) { await relinkWorkspace(rec.id); return; }
    await startDraftInWorkspace(rec.path);
  }

  // Arşivle / geri getir: kayıt kalıcı; arşivlenen grup ana listeden kalkar.
  function toggleWorkspaceArchive(id) {
    const rec = state.workspaces.find((w) => w.id === id);
    if (!rec) return;
    rec.archived = !rec.archived;
    if (rec.archived) wsCollapsed.delete(rec.id);
    persist();
    renderChatList();
    toast(rec.archived ? 'Çalışma alanı arşivlendi: ' + rec.title : 'Arşivden geri getirildi: ' + rec.title);
  }

  // Çalışma alanı menüsü: sabitle / arşivle / yeniden bağla / yeni görev.
  async function workspaceMenuFlow(id) {
    const rec = state.workspaces.find((w) => w.id === id);
    if (!rec) return;
    const st = workspaceStatusOf(rec.path);
    const missing = st && st.ok === false;
    const opts = [
      { value: 'rename', label: 'Yeniden adlandır', icon: 'edit' },
      { value: 'pin', label: rec.pinned ? 'Sabitlemeyi kaldır' : 'Sabitle', icon: 'pin' },
      { value: 'archive', label: rec.archived ? 'Arşivden geri getir' : 'Arşivle', icon: 'archive' },
    ];
    if (missing && !rec.archived) opts.push({ value: 'relink', label: 'Klasörü yeniden bağla', icon: 'folder' });
    if (!rec.archived) opts.push({ value: 'new', label: 'Yeni görev', icon: 'plus' });
    const v = await pickList({ title: rec.title || wsLabelOf(rec.path), options: opts });
    if (v === null || v === undefined) return;
    if (v === 'rename') await renameWorkspace(rec.id);
    else if (v === 'pin') toggleWorkspacePin(rec.id);
    else if (v === 'archive') toggleWorkspaceArchive(rec.id);
    else if (v === 'relink') await relinkWorkspace(rec.id);
    else if (v === 'new') await startDraftInWorkspace(rec.path);
  }

  // Sohbeti başka bir çalışma alanına taşı: kayıt yolu güncellenir, proje
  // bağı (varsa) kopar çünkü proje grubu kendi kökünü temsil eder.
  async function moveChatToWorkspace(c) {
    if (!c) return;
    const opts = state.workspaces.filter((w) => !w.archived).map((w) => ({
      value: w.id,
      label: w.title || wsLabelOf(w.path),
      hint: w.path,
      icon: 'folder',
      current: wsKeyOf(c.workspace) === wsKeyOf(w.path),
    }));
    opts.unshift({ value: '__new__', label: 'Yeni klasör…', hint: 'çalışma alanı ekle', icon: 'plus' });
    const v = await pickList({ title: 'Çalışma alanına taşı', options: opts });
    if (v === null || v === undefined) return;
    let rec = null;
    if (v === '__new__') {
      const dir = await pickFolder('Çalışma alanı klasörü seç');
      if (!dir) return;
      rec = ensureWorkspaceRecord(dir);
    } else {
      rec = state.workspaces.find((w) => w.id === v) || null;
    }
    if (!rec) return;
    c.workspace = rec.path;
    if (c.projectId) c.projectId = '';
    c.updatedAt = Date.now();
    persist();
    renderChatList();
    if (c.id === state.activeId) renderChat();
    toast('Çalışma alanına taşındı: ' + rec.title);
  }

  function wsSectionCollapsed() { return state.config.wsSectionCollapsed === true; }

  function toggleWorkspaceCollapsed(id) {
    if (wsCollapsed.has(id)) wsCollapsed.delete(id); else wsCollapsed.add(id);
    renderChatList();
  }

  // Çalışma alanı adı: yol değişmez, yalnız görünen başlık.
  async function renameWorkspace(id) {
    const rec = state.workspaces.find((w) => w.id === id);
    if (!rec) return;
    const name = await ask({ title: 'Çalışma alanını yeniden adlandır', text: '', value: rec.title || '', okLabel: 'Kaydet' });
    if (name === null || name === undefined) return;
    const next = String(name).trim();
    if (!next) return;
    rec.title = next;
    persist();
    renderChatList();
    toast('Çalışma alanı adı: ' + next);
  }

  function abandonDraft() {
    if (!state.draft) return;
    const d = state.draft;
    const list = state.pendingAtts[d.id] || [];
    if (list.length) {
      for (const a of list) attCache.delete(a.id);
      try { window.remona.attachDelete(list.map((a) => a.id)); } catch { /* yoksay */ }
    }
    delete state.pendingAtts[d.id];
    // Taslakla birlikte açılan tarayıcı sandbox'ı da gider (gerçek sohbete
    // dönüşmediği için kalıcı profili diskte bırakmaya gerek yok).
    if (window.RemonaBrowser && window.RemonaBrowser.dropScope) {
      const r = window.RemonaBrowser.dropScope(d.id);
      if (r && r.hadViews && window.remona.browserPurge) window.remona.browserPurge(browserPartitionFor(d.id)).catch(() => {});
    }
    // Taslağın kabuğu da kapanır: taslak gerçek sohbete dönüşmedi, süreç
    // arkada kalmamalı (sohbet silme yoluyla aynı kural).
    if (window.RemonaTerminal && window.RemonaTerminal.dropScope) window.RemonaTerminal.dropScope(d.id);
    // Yan panel görünümü de düşer (dosya sekmeleri bellekte kalmasın).
    if (window.RemonaSideDock && window.RemonaSideDock.dropScope) window.RemonaSideDock.dropScope(d.id);
    state.draft = null;
  }

  // Taslağı gerçek sohbete çevir (gönder anında): kimlik atanır, bekleyen
  // görseller devredilir, sohbet listeye girer.
  function materializeDraft() {
    const d = state.draft;
    if (!d) return null;
    // Yetenek çipleri ve hedef TASLAKTA seçilir; sohbet ilk mesajla doğduğu
    // için bu alanlar taşınmazsa seçim gönderim ANINDA sessizce kaybolurdu
    // (çip şeritten silinir, beceri modele hiç ulaşmaz).
    const caps = window.RemonaCaps ? RemonaCaps.normalize(d.caps) : (Array.isArray(d.caps) ? d.caps : []);
    const c = buildChat({
      id: d.id, // kapsam kimliği değişmesin: tarayıcı sandbox'ı aynen taşınır
      mode: d.mode, model: d.model, workspace: d.workspace,
      permMode: d.permMode, effort: d.effort, search: d.search,
      projectId: d.projectId || '',
      ...(caps.length ? { caps } : {}), // boş liste yazılmaz (store şişmesin)
      ...(d.goal ? { goal: d.goal } : {}),
    });
    if ((state.pendingAtts[d.id] || []).length) state.pendingAtts[c.id] = state.pendingAtts[d.id];
    delete state.pendingAtts[d.id];
    state.draft = null;
    state.chats.unshift(c);
    state.activeId = c.id;
    persist();
    renderChatList();
    return c;
  }

  // Ekran değiştir: o ekranın son sohbetini aç; hiç yoksa boş durum görünür.
  function setScreen(mode) {
    mode = mode === 'agent' ? 'agent' : 'chat';
    if (state.draft) {
      if (state.draft.mode === mode) return; // aynı ekran: taslağa dokunma
      startDraft(mode); // diğer ekran: taslağı sakla, hedef ekranınkini aç
      return;
    }
    state.config.activeScreen = mode;
    persist();
    // Ekran değişiminde liste ve boş durum yumuşak giriş yapar (yalnız
    // kullanıcı eylemiyle: arama/akış yeniden çizimleri sakin kalır).
    const cur = activeChat();
    if (cur && cur.mode === mode) {
      renderChatList();
      replay($('#chatList'), 'anim-in', 420);
      updateScreenUI();
      return;
    }
    const next = sortedChats().find((c) => !c.archived && c.mode === mode);
    state.activeId = next ? next.id : null;
    renderChatList();
    replay($('#chatList'), 'anim-in', 420);
    replay($('#emptyState'), 'anim-in', 620);
    updateScreenUI();
    renderChat({ jump: true });
    syncSessionScopes();
  }

  async function selectChat(id) {
    const c = state.chats.find((x) => x.id === id);
    // Silinmiş / artık var olmayan kimlik: aktif kimliği boş görünüme
    // düşürmek yerine mevcut görünümü koru (boş ekran hatası).
    if (!c) return;
    // Taslakta içerik varken sohbet değiştirmek onaysız silmez.
    if (state.draft) {
      if (!(await confirmAbandonDraft())) return;
      abandonDraft();
    }
    state.config.activeScreen = c.mode;
    // Projeli bir görev açıldıysa o proje seçili kalır (yeni görevler oraya).
    if (c && c.projectId && projectById(c.projectId)) state.activeProjectId = c.projectId;
    state.activeId = id;
    // Okunmadı işareti sohbet AÇILINCA temizlenir (⋯ menüsünden işaretlenir).
    if (c.unread) { delete c.unread; persist(); }
    updateScreenUI();
    renderChatList();
    renderChat({ jump: true });
    syncSessionScopes(); // dock + tarayıcı + terminal bu sohbetin sandbox'ına döner
  }

  // notifyClickOpen — masaüstü bildirimine tıklamanın işi: bildirimin işaret
  // ettiği sohbeti açar. Bildirim "bitti" derken hangi iş için çıktıysa tıklama
  // oraya götürmelidir; aksi hâlde kullanıcı mesajı okuyup sohbeti elle arar.
  //   · chatId verilmişse o sohbet açılır. Alt ajan sohbetiyse ANA sohbet açılır
  //     (listede görünen odur; tarayıcı/terminal kapsamı zaten ortaktır).
  //   · sohbet silinmişse sessiz kalmak yerine bunu söyler — "tıklama çalışmıyor"
  //     görüntüsü doğmasın.
  //   · target === 'update' ise Ayarlar → Güncelleme açılır.
    // ── ÇALIŞAN İŞLER ROZETİ ──────────────────────────────────────────────────
  // Terminal ve arka plan komutları arka plandayken (panel kapalıyken) bile
  // çalışır. Rozet köşede "çalışıyor" durumunu gösterir; tıklayınca panel
  // açılır ve her iş ayrı ayrı durdurulabilir.
  //
  // Sözleşme (bkz. DESIGN.md "Çalışan işler"):
  //   · Panel besteciye binmez — `.toasts`/`.scroll-down` ile aynı bantta,
  //     `bottom: calc(var(--composer-h) + 12px)` üstünde açılır.
  //   · KAPANIŞ her menüyle AYNI: dış tık + Esc + kapat düğmesi; rozet
  //     `aria-expanded` değeri senkron kalır (eskiden hiç kapanmıyordu).
  //   · Sayaç TİTREMEZ: liste tek bir async turda tamamlanır. Önceki hâlde
  //     her saniye önce eksik liste (procList çözülmeden) çiziliyor, sonra
  //     tam liste geliyordu — arka plan işleri saniyede bir düşüp yükseliyordu.
  function initJobBadge() {
    const badge = document.getElementById('jobBadge');
    const badgeCount = document.getElementById('jobBadgeCount');
    const panel = document.getElementById('jobPanel');
    const list = document.getElementById('jobList');
    const empty = document.getElementById('jobEmpty');
    const panelClose = document.getElementById('jobPanelClose');
    if (!badge || !panel || !list || !badgeCount || !empty) return;

    const setOpen = (open) => {
      panel.hidden = !open;
      badge.setAttribute('aria-expanded', open ? 'true' : 'false');
    };
    badge.onclick = () => setOpen(panel.hidden);
    if (panelClose) panelClose.onclick = () => setOpen(false);
    document.addEventListener('click', (e) => {
      if (panel.hidden) return;
      if (e.target.closest('.job-panel') || e.target.closest('#jobBadge')) return;
      setOpen(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.hidden) { setOpen(false); badge.focus(); }
    });

    async function collectJobs() {
      const jobs = [];
      // 1) Çalışan terminal kabuğu (sohbet başına, ana süreçte)
      if (window.RemonaTerminal && typeof window.RemonaTerminal.state === 'function') {
        try {
          const ts = window.RemonaTerminal.state();
          for (const s of ts.sessions) {
            if (s.alive) jobs.push({ id: 'term:' + s.scope, kind: 'Terminal', detail: s.cwd || '', scope: s.scope });
          }
        } catch { /* yoksay */ }
      }
      // 2) ProcWatch süreçleri
      if (window.RemonaProcWatch && typeof window.RemonaProcWatch.state === 'function') {
        try {
          const ps = window.RemonaProcWatch.state();
          for (const p of ps) {
            if (p.status === 'running') jobs.push({ id: 'proc:' + p.id, kind: 'Süreç', detail: (p.command || '').slice(0, 80) });
          }
        } catch { /* yoksay */ }
      }
      // 3) Arka plan komutları (asenkron — aşağıda BEKLENİR, sonra çizilir)
      if (typeof window.remona !== 'undefined' && typeof window.remona.procList === 'function') {
        try {
          const ps = await window.remona.procList();
          if (Array.isArray(ps)) {
            for (const p of ps) {
              if (p.status === 'running') jobs.push({ id: 'bg:' + p.id, kind: 'Arka plan', detail: (p.command || '').slice(0, 80) });
            }
          }
        } catch { /* yoksay — panel listede ne varsa onu gösterir */ }
      }
      return jobs;
    }

    function renderJobs(jobs) {
      badgeCount.textContent = String(jobs.length);
      // Terminal PANELİ açıkken rozet MÜKERRER olurdu (İlke 4): başlıktaki
      // #termStatus zaten "çalışıyor · cmd.exe" yazar, arka plan komutları
      // sohbette .bg-card olarak durur. Rozet yalnız panel KAPALIYKEN anlam
      // taşır — o zaman göst, yoksa gizle (panel de kapanır).
      const termOpen = !!(window.RemonaTerminal && typeof window.RemonaTerminal.isOpen === 'function' && window.RemonaTerminal.isOpen());
      const show = jobs.length > 0 && !termOpen;
      badge.hidden = !show;
      if (!show && !panel.hidden) setOpen(false);
      list.textContent = '';
      if (!jobs.length || !show) { empty.hidden = false; return; }
      empty.hidden = true;
      for (const j of jobs) {
        const row = document.createElement('div');
        row.className = 'job-row';
        const info = document.createElement('div');
        info.className = 'job-info';
        info.textContent = j.kind + ': ' + j.detail;
        const stop = document.createElement('button');
        stop.className = 'job-stop';
        stop.textContent = 'Durdur';
        stop.onclick = async () => {
          try {
            if (j.id.startsWith('term:') && window.remona && window.remona.termKill) {
              await window.remona.termKill(j.scope);
            } else if (j.id.startsWith('bg:') && window.remona && window.remona.procStop) {
              await window.remona.procStop(j.id.slice(3));
            } else if (j.id.startsWith('proc:') && window.remona && window.remona.procStop) {
              await window.remona.procStop(j.id.slice(5));
            }
          } catch { /* yoksay */ }
          refresh();
        };
        row.appendChild(info);
        row.appendChild(stop);
        list.appendChild(row);
      }
    }

    // Tur KİLİDİ: yavaş bir tur, sonrakinin sonucunu ezmesin (uçuşan istek).
    let inflight = false;
    async function refresh() {
      if (inflight) return;
      inflight = true;
      try { renderJobs(await collectJobs()); } finally { inflight = false; }
      setTimeout(refresh, 1000);
    }
    refresh();
  }

async function notifyClickOpen(route) {
    const r = route || {};
    if (r.target === 'update') { openSettings('guncelleme'); return; }
    const id = String(r.chatId || '');
    if (!id) return; // hedefsiz bildirim: pencere öne alındı, gezinme yok
    let c = state.chats.find((x) => x.id === id) || null;
    if (c && c.sub && c.sub.parentId) c = state.chats.find((x) => x.id === c.sub.parentId) || c;
    if (!c) { toast('Bildirimdeki sohbet artık yok', 'err'); return; }
    await selectChat(c.id);
  }

  // opts.quiet — çağıran tek turda yazar/çizer (proje silme: N sohbet tek seferde
  // gider, her sohbet için ayrı persist/render turu koşmasın).
  async function deleteChat(id, opts = {}) {
    const st = streamOf(id);
    if (st) { try { st.ctrl.abort(); } catch { /* yoksay */ } delete state.streams[id]; }
    // Sohbetin kuyruğu da onunla gider (kuyruk sohbet kaydında yaşar; ayrı
    // bir state.queue tablosu artık yok — bkz. renderer/queue.js).
    const i = state.chats.findIndex((c) => c.id === id);
    if (i < 0) return;
    const victim = state.chats[i];
    const isSub = !!(victim && victim.sub);

    // Ek dosyaları (görseller): sohbet giderse diskteki kopyaları da gider.
    const attIds = [];
    for (const m of state.chats[i].messages || []) {
      for (const a of (m && m.attachments) || []) attIds.push(a.id);
    }
    if (attIds.length) {
      attIds.forEach((aid) => attCache.delete(aid));
      try { await window.remona.attachDelete(attIds); } catch { /* yoksay */ }
    }
    delete state.pendingAtts[id];
    delete state.stopFlags[id];
    // Koordinasyon defteri: silinen sohbetin (ve alt ajanlarının) kaydı,
    // talepleri ve posta kutusu düşer — "kim neyi tutuyor" listesinde hayalet
    // ajan kalmasın. Alt ajanlar birazdan silineceği için kimlikleri ŞİMDİ
    // toplanır; temizlik iki durumda da aynı çalışma alanını hedefler.
    if (window.remona && window.remona.collabLeave) {
      const ws = resolveWorkspace(victim) || resolveWorkspace({ id });
      const gone = (state.chats || []).filter((c) => c.sub && c.sub.parentId === id).map((c) => c.id).concat([id]);
      if (ws) for (const cid of gone) window.remona.collabLeave(ws, cid).catch(() => { /* defter yoksa sorun değil */ });
    }
    // Alt ajanlar çocuk kayıtlardır: ana sohbet silinirse onlar da silinir.
    if (window.RemonaSubagents) window.RemonaSubagents.deleteChildren(id);

    state.chats.splice(i, 1);
    if (state.activeId === id) {
      const next = sortedChats()[0];
      state.activeId = next ? next.id : null;
    }
    // Tarayıcı sandbox'ı: webview'ler kapanır, kalıcı profil (çerezler/oturum)
    // diskten silinir. Alt ajanlar ana sohbetin kapsamını paylaşır — onlar için
    // ayrı kapsam/profil yoktur.
    if (!isSub && window.RemonaBrowser && window.RemonaBrowser.dropScope) {
      const part = (victim.browser && victim.browser.partition) || browserPartitionFor(id);
      const r = window.RemonaBrowser.dropScope(id);
      if (r && r.hadViews && window.remona.browserPurge) window.remona.browserPurge(part).catch(() => {});
    }
    // Sohbetin KABUĞU da kapanır: oturum ana süreçte yaşadığı için sohbet
    // silinince kapatılmazsa arka planda süreç sızardı.
    if (window.RemonaTerminal && window.RemonaTerminal.dropScope) window.RemonaTerminal.dropScope(id);
    // Yan panel görünümü (dosya sekmeleri + görünürlük) de düşer.
    if (window.RemonaSideDock && window.RemonaSideDock.dropScope) window.RemonaSideDock.dropScope(id);
    if (opts.quiet) return; // çağıran turu kapatır (tek persist/render)
    persist();
    renderChatList();
    renderChat({ jump: true });
    syncSessionScopes();
  }

  // Model: TEK "son seçilen" + sohbet başına SABİT model.
  //
  // `state.config.defaultModel` son seçilen modeldir: YENİ sohbet onunla doğar
  // (`buildChat`) ve henüz BAŞLAMAMIŞ görünümler onu izler — sekme değiştirip
  // yeni sohbet açınca son seçim gelir. Bir sohbet BAŞLADIKTAN sonra (ilk mesaj
  // gitti) modeli DONAR: başka bir sekmede/sohbette yapılan seçim onu
  // DEĞİŞTİRMEZ, geçmiş konuşmaya dönünce hangi modelle başladıysa öyle kalır.
  // Sohbetin kendi `model` alanını alt ajan devri (subagents.js) ve istatistik
  // geçmişi (stats.js) okur.
  function modelStarted(c) {
    return !!(c && Array.isArray(c.messages) && c.messages.length > 0);
  }

  function pickModel(chat) {
    const view = chat || viewOf();
    const own = (view && view.model) || '';
    // Başlamış sohbet kendi modelini taşır; taze görünüm son seçileni izler.
    const raw = (modelStarted(view) && own)
      ? own
      : (state.config.defaultModel || own || (state.models[0] && state.models[0].id) || '');
    // Eski kayıtlar çıplak model kimliği taşır: sağlayıcı ön eki burada eklenir.
    return raw && window.RemonaProviders ? window.RemonaProviders.normalizeModelId(raw) : raw;
  }

  // Model tek yazma yolu (menü, komut paleti, telefon, Ayarlar): "son seçilen"
  // değeri yazar ve BAŞLAMAMIŞ sohbetlerle taslağı ona getirir — yeni sohbetler
  // son seçimi böyle devralır. BAŞLAMIŞ sohbetlere yalnız `applyActive` ile
  // dokunulur: kullanıcı o sohbetin İÇİNDEN model seçtiyse (menü/palet/telefon)
  // değişir; Ayarlar'dan varsayılanı değiştirmek geçmiş sohbetleri bozmaz.
  // Alt ajanlar hiç ellenmez — modellerini ebeveynden devralırlar.
  // setModel(mid, opts) — TEK yazma yolu. Seçim "son seçilen" olur (yeni
  // sohbetler onunla doğar) ve başlamamış sohbetler devralır; açık sohbet
  // `applyActive` ile ayrıca yazılır.
  function setModel(mid, opts = {}) {
    const id = mid && window.RemonaProviders ? window.RemonaProviders.normalizeModelId(mid) : (mid || '');
    if (!id) return '';
    state.config.defaultModel = id;
    for (const c of state.chats) {
      if (c.sub || modelStarted(c)) continue; // geçmiş/alt ajan sohbeti kendi modelini korur
      c.model = id;
    }
    if (state.draft) state.draft.model = id;
    if (opts.applyActive) {
      const view = viewOf();
      if (view) view.model = id;
    }
    return id;
  }

  // Düşünme eforu: sohbet bazlı; model desteklemiyorsa ya da uç o seviyeyi
  // bildirmiyorsa isteğe efor eklenmez.
  //
  // Seviye kümesi SABİT DEĞİL: `/v1/models` satırı hangi seviyeleri bildirirse
  // (gateway.js `effortMeta` → `{supported, levels}`) menü yalnız onlarla
  // çizilir (bkz. effortLadder). Bu yüzden tanımadığımız bir jeton (ör. `xhigh`)
  // kaybolmaz: etiketi yoksa ham adıyla görünür. `low/high/max` artık sabit
  // merdiven değil, yalnız uç liste vermediğinde kullanılan YEDEK merdivendir.
  const EFFORT_LABELS = {
    none: 'kapalı', minimal: 'en az', low: 'düşük', medium: 'orta',
    high: 'yüksek', xhigh: 'çok yüksek', max: 'maks',
  };
  // Bilinen merdiven sırası: bilinmeyen jetonlar bunun ardına alfabetik düşer.
  // masaüstü efor merdiveni `ultra`ya kadar uzanır (uç hangi seviyeleri
  // bildirirse menüye o girer); burada yalnız menü DİZİLİŞİ bilinir.
  const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  // Yedek merdiven = BİLİNEN eforlar: uç hiçbir seviye bildirmediğinde menü
  // bunlarla çizilir (tek satırlık "Otomatik" kilidi YOK). Chat Completions/Messages/
  // masaüstü ailelerinin ortak jetonları — `xhigh` de burada.
  const EFFORT_FALLBACK = ['low', 'medium', 'high', 'xhigh', 'max'];
  const EFFORT_MAX = 12; // uç taşkın liste yayınlarsa (gateway de 12'de keser)

  function effortLabel(v) {
    if (!v) return 'varsayılan';
    return EFFORT_LABELS[v] || v; // bildirilen ama tanımadığımız seviye ham adıyla
  }

  // Menü satırı etiketi: baş harfi büyük biçim AYRI haritadadır (i18n sözlüğü
  // anahtarı kaynak metnin kendisidir — "Maks" gibi görünen metin kodda da
  // yazılmalı ki İngilizce karşılığı eşleşsin).
  const EFFORT_TITLES = {
    none: 'Kapalı', minimal: 'En az', low: 'Düşük', medium: 'Orta',
    high: 'Yüksek', xhigh: 'Çok yüksek', max: 'Maks', ultra: 'Ultra',
  };

  function effortTitleLabel(v) {
    if (!v) return 'Otomatik';
    return EFFORT_TITLES[v] || (effortLabel(v).charAt(0).toUpperCase() + effortLabel(v).slice(1));
  }

  // EFFORT_NOTES — seviyenin NE YAPTIĞI. Kaynaklarda bu bilgi veridir:
  // masaüstü `supportedReasoningEfforts[{reasoningEffort, description}]`, reMona
  // `reasoning.levels[{value,label,description}]`. Bizde merdiven uçtan
  // geldiği için açıklama yalnız BİLİNEN jetonlara yazılır; tanımadığımız
  // seviyede not boş kalır (uydurma açıklama yazmayız).
  const EFFORT_NOTES = {
    none: 'Düşünme yok — en hızlı yanıt, akıl yürütme adımı harcanmaz.',
    minimal: 'En az düşünme — tek adımlı, küçük işler.',
    low: 'Az düşünme — hızlı yanıt, hafif akıl yürütme.',
    medium: 'Dengeli — çoğu görev için önerilen varsayılan.',
    high: 'Derin düşünme — çok adımlı işler; yanıt yavaşlar.',
    xhigh: 'Çok derin düşünme — zor analiz; belirgin gecikme.',
    max: 'En yüksek — en zor problemler; en yavaş ve en pahalı.',
    ultra: 'Ultra — en uzun akıl yürütme bütçesi; belirgin şekilde yavaş.',
    disabled: 'Düşünme kapalı — model doğrudan yanıtlar.',
    enabled: 'Düşünme açık — derinliği model kendi seçer.',
  };

  function effortNoteText(level) {
    return level ? (EFFORT_NOTES[level] || '') : '';
  }

  // normEffort — seviye jetonunu tek biçime indirir (uçlar ve gateway küçük
  // harfe indirir). Bilinmeyen jeton ATILMAZ: model değiştirip geri dönüldüğünde
  // seçim kaybolmasın. Geçerlilik kararını `effortOptionSupported` verir
  // (bkz. renderRunCfgEffortBadge — desteklemeyen seçim varsayılana çekilir).
  function normEffort(v) {
    return String(v === undefined || v === null ? '' : v).trim().toLowerCase().slice(0, 24);
  }

  function pickEffort(chat) {
    // DİKKAT: `(chat && chat.effort) !== undefined` DEĞİL — null sohbette
    // (boş ekran) `null !== undefined` true olur ve chat.effort patlar.
    const v = chat && chat.effort !== undefined ? chat.effort : (state.config.effort || '');
    return normEffort(v);
  }

  // modelDefaultLevel — modelin kendi varsayılan eforu (mset.defaultLevel,
  // reMona `defaultLevel`). Yalnız modelin bildirdiği merdivende geçerliyse
  // döner: uç o seviyeyi tanımıyorsa 400 riski doğar. Boş = eski sözleşme.
  function modelDefaultLevel(modelId) {
    const raw = PROV().defaultLevelFor ? PROV().defaultLevelFor(modelId) : '';
    const v = normEffort(raw);
    if (!v) return '';
    return effortOptionSupported(effortMetaFor(modelId), v) ? v : '';
  }

  // effectiveEffort — seçili eforun BU modelde geçerli olan hâli. Model o
  // seviyeyi bildirmiyorsa istek efor alanı GÖNDERMEZ (uç 400 verebilir) ama
  // kullanıcının seçimi SİLİNMEZ: kayıt yerinde kalır, uygun bir modele
  // dönüldüğünde kendiliğinden geri gelir. Kırpma TEK yerde yapılır; istek
  // yolları (sohbet + ajan) ve çip aynı değeri okur.
  // "Otomatik" (boş seçim) model ayarlarında bir varsayılan seviye
  // tanımlıysa ONU gönderir; tanımlı değilse hiçbir efor alanı gitmez.
  function effectiveEffort(chat) {
    const modelId = pickModel(chat);
    const v = pickEffort(chat) || modelDefaultLevel(modelId);
    if (!v) return '';
    return effortOptionSupported(effortMetaFor(modelId), v) ? v : '';
  }

  // effortLadder — menüde çizilecek seviyeler, ucun BİLDİRDİĞİ sırayla.
  // Uç liste yayınlamıyorsa (meta yok ya da yalnız "düşünüyor" bayrağı) yedek
  // merdiven; `supported:false` (model eforu hiç yok) ise hiç seviye yok —
  // menüde yalnız "Otomatik" kalır ve not nedenini söyler.
  function effortLadder(meta) {
    if (meta) {
      if (meta.supported === false) return [];
      if (Array.isArray(meta.levels) && meta.levels.length) return meta.levels.slice(0, EFFORT_MAX);
    }
    return EFFORT_FALLBACK.slice();
  }

  // ── web araması ──
  //
  // Arama "her zaman açık" bir yetenek; seçici yalnızca ARAMA YOLUNU belirler:
  //   'local'  → uygulamanın kendi altyapısı (harici arama/harici arama → anahtarsız
  //               Wikipedia/Stack Exchange). Modele web_search/web_fetch araçları
  //               verilir, döngü köprüde koşar — HER sağlayıcıda çalışır.
  //   'native' → modelin/-sağlayıcının kendi yerleşik araması. Yalnız bunu
  //               destekleyen modellerde anlamlıdır; model yeteneği işaretli
  //               değilse köprü yine uygulama döngüsüne düşer.
  //   ''       → otomatik: model yeteneği işaretliyse yerleşik arama, değilse
  //               uygulama araması (kararı köprüde searchPolicy verir).
  const SEARCH_LABELS = { native: 'yerleşik arama', local: 'uygulama araması' };

  function searchLabel(v) {
    return SEARCH_LABELS[v] || 'Otomatik';
  }

  function pickSearch(chat) {
    // Aynı tuzak: null sohbet `!== undefined` ile süzülmez (bkz. pickEffort).
    const v = chat && chat.search !== undefined ? chat.search : (state.config.search || '');
    return Object.prototype.hasOwnProperty.call(SEARCH_LABELS, v) ? v : '';
  }

  // searchCapable — seçili modelin yerleşik arama yeteneği işaretli mi?
  // /v1/models meta'sı yayınlamıyorsa false döner ve arayüz dürüstçe
  // "desteklenmiyor" der; yine de kullanıcının seçimi geçerli kalır.
  function searchCapable(chat) {
    const m = state.models.find((x) => x.id === pickModel(chat));
    return !!(m && m.caps && m.caps.webSearch === true);
  }

  // searchNote — seçicinin altındaki tek satırlık açıklama: seçili yolun ne
  // anlama geldiğini ve o modelde yerleşik aramanın var olup olmadığını söyler.
  // "Uygulama araması" her sağlayıcıda çalışır (döngü ana süreçte); yerleşik
  // arama ise sağlayıcının kendi kanalıdır ve uç bu alanı tanımıyorsa istek
  // yine uygulama aramasına düşer.
  function searchNote(v, capable) {
    if (v === 'native') {
      return capable
        ? 'Arama modelin kendi kanalından gelir — kaynaklar modelin sunucusunda toplanır.'
        : 'Bu modelde yerleşik arama işareti yok; arama uygulamanın araçlarına çevrilir (yine açık kalır).';
    }
    if (v === 'local') {
      return 'Arama uygulamanın kendi araçlarıyla yapılır (web_search/web_fetch); kaynaklar yanıtın altında listelenir.';
    }
    return 'Otomatik: modelde yerleşik arama varsa o, yoksa uygulamanın araçları kullanılır.';
  }

  // Arama seçicisini tazeler. Seçici HER sağlayıcıda etkindir (arama artık
  // köprüye özel bir yetenek değil); yalnız coder modunda pasif görünür, çünkü
  // ajan kendi web_search aracını her zaman elinde tutar.
  // Görünüm yoksa (boş ekran) karar aktif ekrandan gelir — besteci gizli olsa
  // da durum tutarlı kalır.
  function renderSearchSelect(chat) {
    const sel = $('#inSearch');
    if (!sel) return;
    const note = $('#inSearchNote');
    const view = chat || activeChat() || state.draft;
    const coder = view ? view.mode === 'agent' : activeScreen() === 'agent';
    const val = pickSearch(view);
    const capable = searchCapable(view);
    // Coder modunda seçici kilitlidir: ajan koşusu her hâlükârda kendi
    // web_search aracına sahiptir, yol seçimi orada anlamsızdır.
    sel.disabled = coder;
    sel.title = coder
      ? 'Coder modunda kullanılmaz — ajan kendi web_search aracıyla araştırır'
      : 'Aramanın hangi kanalda yapılacağını seçin. Arama her hâlükârda açıktır; seçim yalnızca yolu belirler.';
    sel.value = val;
    if (note) {
      note.textContent = coder
        ? (capable
          ? 'Coder modunda arama her zaman açıktır: yerleşik arama işaretli olduğu için modelin kendi kanalı kullanılır.'
          : 'Coder modunda arama ajanın web_search aracıyla, her zaman açıktır.')
        : searchNote(val, capable);
    }
  }

  // Modelin efor yeteneği (/v1/models → reasoning_effort meta). Meta yoksa
  // (eski köprü) eski davranış korunur; meta varsa seviyeler denetlenir.
  // Kalem diyaloğundaki özel liste (mset.levels) ETKİN listedir: varsa meta
  // seviyelerinin YERİNE geçer (DESIGN.md: "mset.levels efor menüsünü süzer").
  // Diyalog kaydetmediğinde (mset.levels yok) sağlayıcı metasına düşülür.
  function effortMetaFor(modelId) {
    const m = state.models.find((x) => x.id === modelId);
    if (!m) return null;
    const base = (m && m.effort) || null;
    const custom = m && m.mset && Array.isArray(m.mset.levels) ? m.mset.levels : null;
    if (!custom || !custom.length) return base;
    const lv = [];
    const seen = new Set();
    for (const v of custom) {
      const s = String(v == null ? '' : v).trim().toLowerCase().slice(0, 24);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      lv.push(s);
      if (lv.length >= 12) break;
    }
    if (!lv.length) return base;
    // Sağlayıcı "efor yok" diyorsa özel liste kapıyı AÇMAZ (istek yine
    // reddedilir); yalnız meta yokken özel liste kısıt kurar.
    if (!base) return { supported: true, levels: lv };
    if (base.supported === false) return base;
    return { supported: true, levels: lv };
  }

  function effortOptionSupported(meta, value) {
    if (!meta) return true; // uç meta yayınlamıyor — istemci karar vermez
    if (!meta.supported) return false; // model eforu hiç desteklemiyor
    // Seviye listesi boşsa "kısıt yok" demektir (model eforu var ama merdiveni
    // bildirmemiş): boş diziye `includes` bakmak TÜM seviyeleri kilitlerdi.
    if (!Array.isArray(meta.levels) || !meta.levels.length) return true;
    return meta.levels.includes(value);
  }

  // Alt ajanlar en düşük eforla koşar (hızlı + ucuz): her biri ana görevden
  // bağımsız, çoğu zaman mekanik bir parçadır. Merdivenin EN ALT basamağı alınır
  // (uç 'low' bildirmiyorsa ör. yalnız ['medium','high'] varsa 'medium'): alt
  // ajan yine ucuz seviyede koşar. Hiç seviye yoksa (model eforu yok) istek efor
  // alanı göndermez. Meta yoksa 'low' gönderilir; desteklemeyen uç yok sayar.
  function pickSubEffort(chat) {
    const meta = effortMetaFor(pickModel(chat));
    if (effortOptionSupported(meta, 'low')) return 'low';
    const ladder = effortLadder(meta);
    return ladder.length ? ladder[0] : '';
  }

  // ── düşünme eforu yüzeyleri ─────────────────────────────────────────────
  //
  // Efor TEK yüzeydir: besteci çipindeki ölçer (#runCfgEffort) seçili seviyeyi
  // özetler, çalıştırma menüsündeki kaydırıcı (#rcEffortSlider) seçimi yapar.
  // Ayrı çip/menü YOKTUR; tüm yollar `setEffort` üzerinden tek değere yazar.
  function renderEffortSurfaces(view) {
    renderRunCfgEffort(view);
    renderRunCfgEffortBadge(view);
  }

  // Çalıştırma menüsündeki efor bölümü (reMona "composer-thought-slider"):
  // modelin ETKİN merdiveni bir KAYDIRICI olarak çizilir. İz gri, dolgu
  // gradyandır; konum "Otomatik" (sol) ile son seviye (sağ) arasındadır.
  // Seviye noktaları durakları gösterir (Otomatik dahil); EN YÜKSEK seviyedeki
  // yüzen baloncuklar yalnız dekoratiftir.
  // Kaydırıcı TEK yazma yolunu (`setEffort`) kullanır; ARIA slider değerleri
  // (min/max/now/valuetext) her tazelemede yazılır.
  function effortSliderSteps(view) {
    const meta = effortMetaFor(pickModel(view));
    const ladder = effortLadder(meta);
    const chosen = pickEffort(view);
    const want = chosen && effortOptionSupported(meta, chosen) ? chosen : '';
    return { meta, ladder, chosen, want, steps: [''].concat(ladder) };
  }

  const RC_BUBBLES = [
    { top: 4, size: 2, dur: 2.6, delay: -0.4 }, { top: 14, size: 3, dur: 3.2, delay: -2.1 },
    { top: 8, size: 4, dur: 2.8, delay: -1.1 }, { top: 18, size: 2, dur: 3.6, delay: -0.8 },
    { top: 3, size: 3, dur: 3.0, delay: -2.5 }, { top: 12, size: 2, dur: 3.4, delay: -1.7 },
    { top: 6, size: 3, dur: 3.1, delay: -0.9 }, { top: 17, size: 4, dur: 2.9, delay: -2.3 },
    { top: 10, size: 2, dur: 3.5, delay: -0.2 }, { top: 2, size: 2, dur: 2.7, delay: -1.8 },
  ];

  function paintEffortKnob() {
    const box = $('#rcEffortSlider');
    const knob = $('#rcEffortKnob');
    const fill = $('#rcEffortFill');
    if (!box || !knob) return;
    const steps = Math.max(1, Number(box.dataset.steps) || 1);
    const at = Math.max(0, Math.min(steps - 1, Number(box.dataset.at) || 0));
    // reMona ölçüsü: ilerleme = seçili seviyenin merdivendeki yeri (otomatik 0,
    // son seviye 1); tutamaç (100% - 28px) * p, dolgu 14px + aynı mesafe.
    const n = steps - 1;
    const p = n > 0 ? Math.min(1, at / n) : 0;
    const w = box.clientWidth || 0;
    const span = Math.max(0, w - 28);
    knob.style.left = Math.round(span * p) + 'px';
    if (fill) fill.style.width = p <= 0 ? '0px' : Math.round(14 + span * p) + 'px';
    box.classList.toggle('max', n > 0 && at >= n);
  }

  // Seviye noktaları: kaydırıcının DURAKLARIYLA birebir hizalıdır. Durak sayısı
  // steps.length'tir — "Otomatik" ilk duraktır ve onun da noktası vardır; aksi
  // hâlde n nokta n-1 aralığa yayılıp tutamacın (n aralık) üstünden kayıyordu.
  // Noktalar iz boyunca eşit aralıkla dağıldığı için nokta i tam olarak
  // tutamacın step i'deki yerine düşer. Dolu = seçili durağa KADAR (i <= at).
  let rcStopsSig = '';
  function renderEffortStops(steps, at) {
    const box = $('#rcEffortStops');
    if (!box) return;
    const sig = steps.join('|');
    if (sig !== rcStopsSig) {
      rcStopsSig = sig;
      // Her noktanın yeri YÜZDEyle yazılır: konteyner tutamacın iziyle aynı
      // (14px içeride) olduğu için nokta merkezi o durağın tam üstüne düşer.
      // space-between, nokta genişliği kadar (uçlarda ~2,5px) kaydırıyordu.
      const last = Math.max(1, steps.length - 1);
      box.innerHTML = steps
        .map((_, i) => '<i style="left:' + (i / last) * 100 + '%"></i>')
        .join('');
    }
    const dots = box.children;
    for (let i = 0; i < dots.length; i++) dots[i].dataset.filled = String(i <= at);
  }

  function renderRunCfgEffort(view) {
    const box = $('#rcEffortSlider');
    if (!box) return;
    const { meta, ladder, chosen, want, steps } = effortSliderSteps(view);
    const at = Math.max(0, steps.indexOf(want));
    box.dataset.steps = String(steps.length);
    box.dataset.at = String(at);
    box.setAttribute('aria-valuemin', '0');
    box.setAttribute('aria-valuemax', String(Math.max(0, steps.length - 1)));
    box.setAttribute('aria-valuenow', String(at));
    box.setAttribute('aria-valuetext', want ? effortTitleLabel(want) : 'Otomatik');
    box.classList.toggle('empty', !ladder.length);
    box.setAttribute('aria-disabled', ladder.length ? 'false' : 'true');
    // Baloncuklar bir kez basılır; görünürlüğü `.max` sınıfı yönetir (yalnız en
    // yüksek seviyede akar — reMona "composer-thought-bubbles").
    const bub = $('#rcEffortBubbles');
    if (bub && !bub.childElementCount) {
      bub.innerHTML = RC_BUBBLES.map((b) => '<i style="top:' + b.top + 'px;width:' + b.size +
        'px;height:' + b.size + 'px;animation-duration:' + b.dur + 's;animation-delay:' + b.delay + 's"></i>').join('');
    }
    renderEffortStops(steps, at);
    const val = $('#rcEffortVal');
    if (val) val.textContent = ladder.length ? (want ? effortTitleLabel(want) : 'Otomatik') : '—';
    paintEffortKnob();
    const note = $('#rcEffortNote');
    if (note) {
      // "Otomatik"te kaydırıcı sönük durmaz; not yalnız iki durumu açıklar:
      // model eforu hiç bildirmiyor ya da seçili seviye bu modelin listesinde
      // yok (seçim korunur, istek efor alanı olmadan gider).
      const defLevel = modelDefaultLevel(pickModel(view));
      note.textContent = meta && meta.supported === false
        ? 'Bu model düşünme eforu bildirmiyor.'
        : (chosen && !want
          ? 'Seçili efor (' + effortLabel(chosen) + ') bu modelin bildirdiği seviyelerde yok — istek efor alanı olmadan gidiyor.'
          : (want
            ? effortNoteText(want)
            : (defLevel
              ? 'Otomatik: modelin varsayılanı ' + effortTitleLabel(defLevel) + '.'
              : '')));
    }
  }

  // Kaydırıcı etkileşimi: tıklama/sürükleme seviyeyi seçer (tek yazma yolu
  // setEffort), ←/→ (ve ↑/↓) komşu seviyeye geçer, Home/End uçlara gider.
  function effortIndexAt(clientX) {
    const box = $('#rcEffortSlider');
    if (!box) return 0;
    const steps = Math.max(1, Number(box.dataset.steps) || 1);
    const r = box.getBoundingClientRect();
    // İz, tutamacın yarıçapı kadar içeride başlar/biter (reMona slider ölçüsü).
    const pct = Math.max(0, Math.min(1, (clientX - r.left - 14) / Math.max(1, r.width - 28)));
    return Math.round(pct * (steps - 1));
  }

  function wireEffortSlider() {
    const box = $('#rcEffortSlider');
    if (!box) return;
    const pick = (clientX) => {
      const { steps } = effortSliderSteps(viewOf());
      const i = Math.max(0, Math.min(steps.length - 1, effortIndexAt(clientX)));
      setEffort(steps[i] || '');
    };
    box.addEventListener('pointerdown', (e) => {
      if (box.classList.contains('empty')) return;
      e.preventDefault();
      box.focus();
      box.setPointerCapture(e.pointerId);
      box._drag = true;
      pick(e.clientX);
    });
    box.addEventListener('pointermove', (e) => {
      if (!box._drag) return;
      pick(e.clientX);
    });
    const stop = (e) => {
      box._drag = false;
      try { box.releasePointerCapture(e.pointerId); } catch { /* yakalama yoksa yoksay */ }
    };
    box.addEventListener('pointerup', stop);
    box.addEventListener('pointercancel', stop);
    box.addEventListener('keydown', (e) => {
      const { ladder, want, steps } = effortSliderSteps(viewOf());
      if (!ladder.length) return;
      const at = Math.max(0, steps.indexOf(want));
      const k = e.key;
      let next = null;
      if (k === 'ArrowRight' || k === 'ArrowUp') next = Math.min(steps.length - 1, at + 1);
      else if (k === 'ArrowLeft' || k === 'ArrowDown') next = Math.max(0, at - 1);
      else if (k === 'Home') next = 0;
      else if (k === 'End') next = steps.length - 1;
      if (next === null) return;
      e.preventDefault();
      e.stopPropagation();          // gezinme kaydırıcının: belge zinciri görmesin
      setEffort(steps[next] || '');
    });
  }

  // Ctrl+T — reMona "Cycle Thought Level": otomatik → ilk seviye → … → son
  // seviye → otomatik. Seçili değer modelin merdiveninde yoksa ilk seviyeden
  // başlanır (kayıp seçim sessizce yok sayılmaz).
  function cycleEffort() {
    // Boş ekranda taslak olmayabilir: seçim varsayılana yazılır (setEffort).
    const c = viewOf();
    const meta = effortMetaFor(pickModel(c));
    const ladder = effortLadder(meta);
    if (!ladder.length) {
      toast('Bu model düşünme eforu bildirmiyor');
      return;
    }
    const at = ladder.indexOf(pickEffort(c));
    const next = at < 0 ? ladder[0] : (at + 1 >= ladder.length ? '' : ladder[at + 1]);
    setEffort(next);
  }

  // syncEffortSurfaces — eforun yazıldığı her yoldan sonra tüm yüzeyler aynı
  // değeri göstersin diye tazelenir:
  //   · besteci çipinin ölçeri (#runCfgEffort) + menüdeki kaydırıcı (#rcEffortSlider)
  //   · Ayarlar → Çalıştırma'daki varsayılan seçici (#inEffortDefault)
  // setEffort hem sohbete hem varsayılana yazar; bu yardımcı olmadan sohbetten
  // efor değiştirilip Ayarlar'a bakıldığında seçici ESKİ değeri gösteriyordu
  // (yalnız openSettings her girişte yeniden dolduğu için fark görünmüyordu).
  // `fillEffortDefault` seçenekleri de model metasından toplar: sohbetten
  // tanınmayan bir seviye yazıldıysa listede de görünsün.
  function syncEffortSurfaces(view) {
    try { fillEffortDefault(); } catch { /* form yoksa (sohbet ekranı) atla */ }
    renderEffortSurfaces(view);
  }

  // Efor tek yazma yolu (çip ölçeri, kaydırıcı, komut paleti): sohbete + sonraki
  // sohbetlerin varsayılanına yazar, çipi tazeler. Desteklenmeyen seviye
  // yazılmaz.
  function setEffort(v) {
    // Boş ekranda henüz taslak yoksa seçim yalnız varsayılana yazılır: yeni
    // sohbet `buildChat` ile bu değeri devralır. Menü boş ekranda da açık
    // olduğu için "seçim yaptım ama hiçbir şey olmadı" durumu oluşmaz.
    const c = viewOf();
    if (v && !effortOptionSupported(effortMetaFor(pickModel(c)), v)) {
      toast('Bu model "' + effortLabel(v) + '" eforunu desteklemiyor');
      return;
    }
    if (c) c.effort = v;
    state.config.effort = v; // sonraki sohbetlerin varsayılanı
    persist();
    updateRunCfgChip(c);
    syncEffortSurfaces(c);
    toast('Düşünme eforu: ' + effortLabel(v));
  }

  // ───────────────────────────── görsel ekleri (vision) ─────────────────────────────
  //
  // Ekler main process'te DOSYA olarak saklanır (userData/attachments) — store
  // yalnızca kimlik/ad/boyut taşır, base64 gömülmez. Gönderme ve gösterme
  // anında data URL'e çevrilir ve bellekte önbellenir (aynı görsel bir kez
  // okunur). Köprüye içerik `[{type:'text'},{type:'image_url',{url:dataURL}}]`
  // parçaları olarak gider; köprü görseli web arayüzüne yükler (hesap token'ı şart).

  const ATT_MAX_BYTES = 20 * 1024 * 1024;
  const ATT_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  // attCache LRU: data URL'ler oturum boyunca bellekte kalıyordu (her açılan
  // görsel 20 MB'a kadar); en fazla 20 öğe tutulur, en eski dokunuş tahliye
  // edilir (Map ekleme sırası korur; okuma öğeyi sona taşır).
  const ATT_CACHE_MAX = 20;
  const attCache = new Map();
  function attCacheGet(id) {
    if (!attCache.has(id)) return '';
    const v = attCache.get(id);
    attCache.delete(id);
    attCache.set(id, v); // dokunulan en yeni
    return v;
  }
  function attCacheSet(id, url) {
    if (attCache.has(id)) attCache.delete(id);
    attCache.set(id, url);
    while (attCache.size > ATT_CACHE_MAX) {
      attCache.delete(attCache.keys().next().value);
    }
  }

  // Bir mesajın `content`'i düz metin ya da parça dizisi olabilir (web'den
  // çekilen görselli mesajlar); gösterim/dışa aktarma için metne indirger.
  function contentText(c) {
    if (Array.isArray(c)) {
      return c.map((p) => (p && typeof p === 'object' ? (p.text || '') : String(p || ''))).filter(Boolean).join('\n');
    }
    return String(c == null ? '' : c);
  }

  function pendOf(chat) { return (chat && state.pendingAtts[chat.id]) || []; }

  function chatSupportsVision(chat) {
    const mid = pickModel(chat);
    const m = state.models.find((x) => x.id === mid);
    if (m && typeof m.vision === 'boolean') return m.vision; // model meta'sı (köprü)
    const p = window.RemonaProviders ? window.RemonaProviders.providerOfModel(mid) : null;
    return !p || p.vision !== false; // model listesi yoksa engelleme: uç karar verir
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(new Error('dosya okunamadı'));
      r.readAsDataURL(file);
    });
  }

  async function attachmentDataUrl(att) {
    if (!att || !att.id) return '';
    const hit = attCacheGet(att.id);
    if (hit) return hit;
    try {
      const r = await window.remona.attachRead(att.id);
      if (r && r.ok && r.dataUrl) { attCacheSet(att.id, r.dataUrl); return r.dataUrl; }
    } catch { /* yoksay */ }
    return '';
  }

  async function addAttachments(chat, files) {
    if (!chat) return;
    const list = Array.from(files || []).filter((f) => f && (ATT_MIMES.includes(f.type) || /^image\//.test(f.type || '')));
    if (!list.length) { toast('Yalnız görsel dosyaları eklenebilir (png/jpeg/webp/gif)', 'err'); return; }
    if (!chatSupportsVision(chat)) {
      toast('Seçili model (' + shortModel(pickModel()) + ') görsel desteklemiyor olabilir — yine de gönderilecek', 'err');
    }
    for (const f of list) {
      if (f.size > ATT_MAX_BYTES) {
        toast(`Görsel çok büyük: ${f.name || 'görsel'} (${(f.size / 1048576).toFixed(1)} MB, sınır 20 MB)`, 'err');
        continue;
      }
      try {
        const dataUrl = await fileToDataUrl(f);
        const r = await window.remona.attachSave(dataUrl, f.name || 'görsel');
        if (!r || !r.ok) { toast('Görsel eklenemedi: ' + ((r && r.error) || 'bilinmeyen hata'), 'err'); continue; }
        attCacheSet(r.att.id, dataUrl);
        (state.pendingAtts[chat.id] = state.pendingAtts[chat.id] || []).push(r.att);
      } catch (e) {
        toast('Görsel okunamadı: ' + ((e && e.message) || e), 'err');
      }
    }
    renderAttStrip();
    autoGrow();
  }

  async function removeAttachment(chat, index) {
    const list = (chat && state.pendingAtts[chat.id]) || [];
    const att = list[index];
    if (!att) return;
    list.splice(index, 1);
    attCache.delete(att.id);
    try { await window.remona.attachDelete([att.id]); } catch { /* yoksay */ }
    renderAttStrip();
    autoGrow();
  }

  // Metin eki (bağlam): dosya içeriği okunur, diske text/plain olarak
  // yazılır (taslak/yeniden başlatma dayanıklılığı için görsellerle aynı
  // depo) ve GÖNDERİMDE mesaj metnine çitli blok olarak gömülür — model
  // içeriği sohbet geçmişinde görür. Boyut tavanı: dosya başına 256 KB
  // (üstü kırpılır, not düşülür).
  const CTX_MAX_BYTES = 256 * 1024;
  function isTextish(file) {
    if (file.type && /^text\//.test(file.type)) return true;
    if (/^(application\/(json|xml|javascript|x-yaml|sql))$/.test(file.type || '')) return true;
    return /\.(txt|md|markdown|json|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|kt|c|h|cpp|cc|cs|rb|php|sh|bash|ps1|bat|cmd|sql|html|htm|css|scss|yml|yaml|toml|ini|cfg|conf|csv|log|xml|svg|env|gradle|properties|dockerfile)$/i.test(file.name || '');
  }

  async function addTextAttachments(chat, files) {
    if (!chat) return;
    const list = Array.from(files || []).filter(isTextish);
    if (!list.length) { toast('Metin dosyası bulunamadı — görseller için "Görsel ekle"yi kullanın', 'err'); return; }
    for (const f of list) {
      try {
        let text = await f.text();
        let truncated = false;
        if (utf8Len(text) > CTX_MAX_BYTES) {
          text = truncateUtf8(text, CTX_MAX_BYTES);
          truncated = true;
        }
        const dataUrl = 'data:text/plain;base64,' + b64EncodeUtf8(text);
        const r = await window.remona.attachSave(dataUrl, f.name || 'dosya.txt');
        if (!r || !r.ok) { toast('Dosya eklenemedi: ' + ((r && r.error) || 'bilinmeyen hata'), 'err'); continue; }
        (state.pendingAtts[chat.id] = state.pendingAtts[chat.id] || []).push({ ...r.att, kind: 'text', truncated });
      } catch (e) {
        toast('Dosya okunamadı: ' + ((e && e.message) || e), 'err');
      }
    }
    renderAttStrip();
    autoGrow();
  }

  function utf8Len(s) { return new TextEncoder().encode(s).length; }
  function truncateUtf8(s, maxBytes) {
    const enc = new TextEncoder();
    let out = s;
    while (out.length > 1 && enc.encode(out).length > maxBytes) out = out.slice(0, Math.floor(out.length * 0.9));
    return out;
  }
  function b64EncodeUtf8(s) {
    const bytes = new TextEncoder().encode(s);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }
  function b64DecodeUtf8(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  // Metin ekini gönderim bloğuna çevirir: [Ek: ad] + çitli kod bloğu.
  function textAttBlock(att, content) {
    const ext = (/\.([a-z0-9]+)$/i.exec(att.name || '') || [])[1] || '';
    const note = att.truncated ? '\n[... dosya 256 KB sınırında kırpıldı]' : '';
    return `\n\n[Ek: ${att.name}]\n\`\`\`${ext}\n${content}${note}\n\`\`\``;
  }

  // Ek meta satırı — reMona dosya çipi ikinci satırı: "TÜR · boyut".
  function attMeta(a) {
    const ext = String(a.ext || (/.([a-z0-9]+)$/i.exec(a.name || '') || [])[1] || '').toUpperCase();
    const n = Number(a.size) || 0;
    const size = n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB'
      : n >= 1024 ? Math.round(n / 1024) + ' KB'
      : n ? n + ' B' : '';
    return [ext, size].filter(Boolean).join(' · ') || 'dosya';
  }

  // Composer üstündeki bekleyen ek şeridi (gönderilince temizlenir).
  // Görseller küçük resim; metin ekleri (bağlam) dosya çipi olarak görünür
  // (tıkla → dosya önizlemesi).
  function renderAttStrip() {
    const strip = $('#attStrip');
    if (!strip) return;
    const list = pendOf(viewOf());
    if (!list.length) { strip.hidden = true; strip.innerHTML = ''; syncScrollDownPos(); scheduleCtxUsage(); return; }
    strip.hidden = false;
    strip.innerHTML = list.map((a, i) => a.kind === 'text' ? `
      <div class="att-item ctx" title="${esc(a.name)} · ${esc(attMeta(a))} — önizlemek için tıkla" data-ctx-open="${i}">
        <span class="att-ico">${ICON('file', 16)}</span>
        <span class="att-main"><span class="att-name">${esc(a.name)}</span><span class="att-meta">${esc(attMeta(a))}</span></span>
        <button class="att-rm" data-att-rm="${i}" title="Kaldır: ${esc(a.name)}" aria-label="Kaldır: ${esc(a.name)}">${ICON('x', 10)}</button>
      </div>` : `
      <div class="att-item" title="${esc(a.name)} · ${esc(attMeta(a))}">
        <img class="att-thumb" src="${esc(attCacheGet(a.id))}" alt="${esc(a.name)}" data-att-open="${i}" />
        <button class="att-rm" data-att-rm="${i}" title="Kaldır: ${esc(a.name)}" aria-label="Kaldır: ${esc(a.name)}">${ICON('x', 10)}</button>
      </div>`).join('');
    syncScrollDownPos();
    scheduleCtxUsage();
  }

  // Mesajlardaki ek görsellerinin data URL'lerini tembel yükler (renderChat
  // innerHTML'i her seferinde yeniden kurar; src boş bırakılır, burada dolar).
  async function hydrateAttImages() {
    for (const img of $$('#messages img[data-att]')) {
      if (img.getAttribute('src')) continue;
      const url = await attachmentDataUrl({ id: img.getAttribute('data-att') });
      if (url) img.src = url;
      else { const item = img.closest('.att-item'); if (item) item.classList.add('missing'); }
    }
  }

  // Görsel önizleme — reMona diyaloğu (JV): başlıkta dosya adı + alt satırda
  // tür, gövdede görsel. Birden çok görselde ← → ile gezinilir; galeri
  // listesi bellekte tutulur, veri URL'leri çağıran tarafta çözülür.
  let lbItems = [];
  let lbIndex = 0;

  function lbPaint() {
    const it = lbItems[lbIndex];
    if (!it) return;
    const img = $('#imgLightboxImg');
    if (it.url) img.src = it.url; else img.removeAttribute('src');
    img.alt = it.name || '';
    $('#imgLightboxName').textContent = it.name || 'Görsel';
    $('#imgLightboxSub').textContent = it.sub || '';
    const multi = lbItems.length > 1;
    $('#imgLightboxPrev').hidden = !multi;
    $('#imgLightboxNext').hidden = !multi;
  }

  function openGallery(items, index) {
    const list = (items || []).filter(Boolean);
    if (!list.length) return;
    lbItems = list;
    lbIndex = Math.max(0, Math.min(Number(index) || 0, list.length - 1));
    lbPaint();
    $('#imgLightbox').hidden = false;
    enterModal($('#imgLightbox'));
  }


  function lbStep(d) {
    if (lbItems.length < 2) return;
    lbIndex = (lbIndex + d + lbItems.length) % lbItems.length;
    lbPaint();
  }

  function closeLightbox() {
    $('#imgLightbox').hidden = true;
    $('#imgLightboxImg').removeAttribute('src');
    lbItems = []; lbIndex = 0;
    exitModal($('#imgLightbox'));
  }

  // ───────────────────────────── gönderim ─────────────────────────────

  async function sendMessage(text) {
    // Taslak görünümünde sohbet HENÜZ yoktur: gönderilebilir bir içerik ve
    // erişilebilir köprü doğrulandıktan SONRA taslak gerçek sohbete dönüşür
    // (boş sohbet listeye düşmesin).
    const cur = activeChat();
    if (cur && isChatBusy(cur.id)) return;
    let view = viewOf();
    if (!view) {
      // Boş ekranda besteci görünür ama henüz taslak yoktur: doğrudan yazıp
      // Gönder'e basan kullanıcı sessizce hiçbir şey görmemeli. Taslağı burada
      // aç, sonra normal yoldan devam et.
      await startDraft(activeScreen());
      view = viewOf();
    }
    if (!view) return;
    text = String(text || '').trim();
    const atts = pendOf(view).slice(); // gönderilecek görseller (boş olabilir)
    if (!text && !atts.length) return; // yalnız görsel de geçerli bir mesajdır
    if (!providerOf(view)) { openProviders(); return; }
    if (state.providers.ready === 0) {
      await providersRefresh({ quiet: true });
      if (state.providers.ready === 0) {
        toast('Hiçbir bağlantıya ulaşılamıyor — Ayarlar → Model ayarları', 'err');
        return;
      }
    }

    // reMona Platform plan kapısı: Coder paketi yokken/bitmişken görev
    // GÖNDERİLMEZ — animasyonlu uyarı modali satın alma yolunu gösterir
    // (renderer/plangate.js). Karar mağazanın /v1/account yanıtından, ana
    // süreçle AYNI sözlükle verilir (providers/quota.js → blockedRunInfo);
    // karar verilemezse (uç okunamadı, katalog gelmedi) gönderim engellenmez
    // — gerçek engeli koşu içindeki mağaza kapısı bildirir (fail open).
    if (view.mode === 'agent' && window.RemonaPlanGate) {
      const gateProv = providerOf(view);
      if (gateProv && gateProv.platform === true) {
        let gateBlocked = false;
        try {
          gateBlocked = await window.RemonaPlanGate.check(gateProv, PROV().split(pickModel(view)).model);
        } catch (e) {
          console.warn('plan kapısı kontrolü:', e);
        }
        if (gateBlocked) return;
      }
    }

    const chat = cur || materializeDraft();
    if (!chat || isChatBusy(chat.id)) return;
    const inp = $('#input');
    if (inp && inp.value.trim() === text) { inp.value = ''; autoGrow(); }

    clearStop(chat.id); // yeni tur: önceki durdurma bayrağı geçersiz
    // Metin ekleri (bağlam) mesaj metnine gömülür: model içerigi sohbet
    // geçmişinde görür; ek kimliği yine de kayıtta durur (önizleme için).
    let fullText = text;
    const textAtts = atts.filter((a) => a.kind === 'text');
    // D12 — çıkarılan ek görev metnine GÖMÜLMEZ. Seçim koşuya da taşınır;
    // böylece önceki turlarda aynı ekin içeriği varsa ajan onu süzer.
    const sendSel = ctxSelOf(chat);
    const attExcluded = (name) => sendSel.excluded.some((k) => ctxKeyMatch(name, k));
    for (const a of textAtts) {
      if (attExcluded(a.name)) continue;
      const url = await attachmentDataUrl(a);
      const m = /^data:[^;]+;base64,(.*)$/.exec(url || '');
      if (m) fullText += textAttBlock(a, b64DecodeUtf8(m[1]));
    }
    // Bekleyen geri alma yeni istemle KESİNLEŞİR (ajan döngüsü commit()): sınır
    // kalıcıdır, yineleme imkânı düşer. Yeni istem geri alınan dalın ÜSTÜNE
    // biner; şerit de bu yüzden gönderim anında kaybolur.
    if (chat.revert) dropRevert(chat);
    const userMsg = { role: 'user', content: fullText, ts: Date.now() };
    if (atts.length) {
      // store'a yalnız metadata girer (id/ad/mime/boyut) — base64 diskte tutulur.
      userMsg.attachments = atts.map(({ id, name, mime, size, ext, kind }) => ({ id, name, mime, size, ext, ...(kind ? { kind } : {}) }));
    }
    chat.messages.push(userMsg);
    state.pendingAtts[chat.id] = [];
    renderAttStrip();
    if (!chat.title) {
      // Yer tutucu: sohbet listesi ilk saniyede boş kalmasın. Tur bitince başlık
      // YAPAY ZEKÂDAN alınır (aiTitleFor) — buradaki metin yalnız o ana kadar
      // görünen geçici başlıktır.
      chat.title = (text || (textAtts[0] && 'Dosya: ' + textAtts[0].name) || 'Görsel: ' + (atts[0].name || 'görsel')).replace(/\s+/g, ' ').slice(0, 60);
      chat.titleAuto = true;
    }
    chat.updatedAt = Date.now();
    saveDebounced();
    renderChatList();
    renderChat({ jump: true });

    // runTurnWithRetry: geçici hatalarda (captcha havuzu, çıkış/waf, upstream
    // captcha reddi) hata GÖSTERMEDEN sessizce yeniden dener — elle "Yeniden
    // dene" butonuyla aynı yol.
    await runTurnWithRetry(chat);
    // Başlık: yer tutucuysa yapay zekâdan kısa başlık istenir — akışı BLOKLAMAZ
    // (başarısızlıkta yer tutucu başlık kalır, kullanıcıya hata gösterilmez).
    void aiTitleFor(chat);

    // Tur bitti: yanıt bir alt ajan devretme bloğu taşıyorsa alt ajanları
    // doğur (blok gösterimden temizlenir) ve sonuçları ana ajana sentezletir.
    if (chat.mode === 'agent' && window.RemonaSubagents) {
      try { await window.RemonaSubagents.maybeAuto(chat); } catch (e) { console.warn('alt ajan devri:', e); }
    }
    // Takip mesajı: akış sürerken Enter'la yazılan mesaj önce koşunun İÇİNE
    // iletilir (steer); iletilemezse kuyruğa alınır ve tur bitince gönderilir
    // (sahibi renderer/queue.js).
    if (state.turnStopped[chat.id]) {
      // Tur KULLANICI tarafından kesildi: kuyruk kendiliğinden boşalmaz.
      // masaüstü aynı yerde kayıtları `pausedReason` ile tutar — kullanıcı
      // durdurduğu koşunun hemen ardından sıradaki mesajın fırlamasını beklemez.
      delete state.turnStopped[chat.id];
      const m = Q();
      const n = m ? m.holdAll(chat.id, 'tur kesildi — onay bekliyor') : 0;
      if (n) toast(n + ' kuyruk kaydı tutuldu — şeritten çözebilirsiniz', 'ok');
      renderQueueStrip();
    } else {
      setTimeout(() => pumpQueue(chat.id), 120);
    }
  }

  // ── yapay zekâ sohbet başlığı ─────────────────────────────────────────────
  //
  // Başlık ilk mesajın kırpılmış hâli olarak DOĞAR (sohbet listesi ilk saniyede
  // boş kalmasın) ama ilk tur biter bitmez aynı bağlantı ve model üzerinden tek,
  // kısa bir istekle yeniden yazılır. Sözleşme:
  //   · Yalnız otomatik başlıklı (chat.titleAuto) ve henüz denenmemiş sohbette
  //     çalışır; kullanıcı adı elle değiştirdiyse (titleAuto=false) dokunulmaz.
  //   · Akışı BLOKLAMAZ; hata veya zaman aşımında yer tutucu başlık kalır.
  //   · İstek efor/arama/araç alanları taşımaz: ücretsiz hatlar (Zen) tanımadığı
  //     alanı 400 ile reddediyor ve başlık için hiçbiri gerekmiyor.
  const TITLE_SYSTEM = 'Sohbet başlığı üreticisisin. Sana bir kullanıcı isteği (ve varsa asistanın yanıtı) verilir. Yalnızca konuyu anlatan kısa bir başlık yaz. Kurallar: en fazla 6 kelime; Türkçe; tırnak, nokta, satır sonu ve "Başlık:" benzeri ön ek YOK; yalnız başlık metnini döndür.';

  // cleanChatTitle — modelin serbest metninden TEK satırlık başlık çıkarır.
  function cleanChatTitle(raw) {
    let t = String(raw == null ? '' : raw);
    // Kod blokları ve markdown vurguları başlığa girmez.
    t = t.replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#]+/g, ' ');
    // Model açıklama yazdıysa ilk dolu satır alınır.
    t = (t.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '');
    t = t.replace(/^\s*(?:başlık|baslik|title|konu)\s*[:\-–—]\s*/i, '');
    t = t.replace(/^["'“”‘’«»\s]+|["'“”‘’«»\s.]+$/g, '');
    t = t.replace(/\s+/g, ' ').trim();
    // Uzun başlık kelime sınırında kesilir (yarım sözcük kalmaz).
    if (t.length > 60) t = t.slice(0, 60).replace(/\s+\S*$/, '').trim();
    return t.length >= 2 ? t : '';
  }

  // aiTitleFor — ilk turdan sonra başlığı modelden ister (sohbet başına TEK
  // deneme). Başarısızlıkta sessizce yer tutucu başlık korunur.
  async function aiTitleFor(chat) {
    if (!chat || chat.sub || chat.titleAuto !== true || chat.titleTried) return;
    const provider = providerOf(chat);
    const userMsg = chat.messages.find((m) => m.role === 'user');
    if (!provider || !userMsg) return;
    const userText = contentText(userMsg.content).replace(/\s+/g, ' ').trim().slice(0, 1500);
    if (!userText) return;
    // Deneme işareti denemeden ÖNCE yazılır: başarısız istek her turda
    // yinelenip boşa çağrı harcamaz.
    chat.titleTried = Date.now();
    const botMsg = chat.messages.find((m) => m.role === 'assistant' && contentText(m.content).trim());
    const botText = botMsg ? contentText(botMsg.content).replace(/\s+/g, ' ').trim().slice(0, 1200) : '';
    const ask = ['İSTEK:', userText].concat(botText ? ['', 'YANIT:', botText] : []).join('\n');
    try {
      const res = await pFetch(provider, '/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({
          model: PROV().split(pickModel(chat)).model,
          stream: false,
          messages: [
            { role: 'system', content: TITLE_SYSTEM },
            { role: 'user', content: ask },
          ],
        }),
      }, 20000);
      if (!res.ok) return;
      const ctype = res.headers.get('content-type') || '';
      let raw = '';
      if (ctype.includes('text/event-stream')) {
        // Uç akışı zorunlu tutuyorsa SSE parçaları birleştirilir.
        const text = await res.text();
        for (const line of text.split(/\r?\n/)) {
          const m = /^data:\s*(.*)$/.exec(line);
          if (!m || !m[1] || m[1] === '[DONE]') continue;
          try {
            const j = JSON.parse(m[1]);
            const d = j && j.choices && j.choices[0] && (j.choices[0].delta || j.choices[0].message);
            if (d && typeof d.content === 'string') raw += d.content;
          } catch { /* parça atlanır */ }
        }
      } else {
        const j = await res.json().catch(() => null);
        const c = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        raw = Array.isArray(c) ? c.map((p) => (p && p.text) || '').join('') : String(c || '');
      }
      const title = cleanChatTitle(raw);
      // Bu arada kullanıcı adı elle değiştirdiyse yazılmaz.
      if (!title || chat.titleAuto !== true) return;
      chat.title = title;
      saveDebounced([chat.id]);
      renderChatList();
      if (state.activeId === chat.id) renderChat();
    } catch { /* başlık yer tutucu kalır — sessiz */ }
  }

  // ── takip mesajı kuyruğu ──────────────────────────────────────────────
  // Sahibi renderer/queue.js (`window.RemonaQueue`). Burada YALNIZCA o modülün
  // ihtiyaç duyduğu app parçaları durur; kuyruk mantığı (sıralama, dondurma,
  // öncelik, tavan, şerit çizimi) modülde ve tools/queue-check.mjs ile
  // doğrulanır. Aşağıdaki üç ince sarmalayıcı, çağrıların eski adlarını korur
  // (gözden kaçan çağrı kalmasın diye).
  //
  // Q — kuyruk modülünün kısa adı (modül yoksa tüm çağrılar güvenle düşer).
  const Q = () => window.RemonaQueue;

  // queueAdd — kuyruğa kayıt koy (sağlayıcı kapısı, meşguliyet kontrolü
  // çağıranda). Modül yoksa false (mesaj gönderilir, kuyruk devreye girmez).
  function queueAdd(chatId, text, opts) {
    const m = Q();
    return m ? m.add(chatId, text, opts) : null;
  }

  // pumpQueue — tur bittiğinde takip kuyruğunu boşalt. App içindeki çağrılar
  // (procflow denetimi dahil) bu adı kullanır; modül yoksa sessizce döner.
  function pumpQueue(chatId) {
    const m = Q();
    return m ? m.pump(chatId) : false;
  }

  // newRunId — koşu kimliği (steer sözleşmesi). crypto.randomUUID yoksa
  // zaman damgası + rastgele son ek yeter: kimlik yalnız bu süreçte tekil olmalı.
  function newRunId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    } catch { /* aşağıdaki yedek */ }
    return 'run-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  // steerRun — koşu sürerken yazılan mesajı KOŞUNUN İÇİNE iletir. Başarılıysa
  // mesaj sohbete işlenir (kullanıcı kendi yazdığını görür ve sonraki turların
  // geçmişinde kalır) ve "iletildi" rozetiyle işaretlenir; başarısızlıkta
  // çağıran mesajı kuyruğa alır — metin hiçbir durumda kaybolmaz.
  // (Bu köprü app.js'te kalır: providerOf/pFetch sohbetin sağlayıcısını bilir;
  //  kuyruk modülü sağlayıcıdan bağımsız olmalı.)
  async function steerRun(chat, text) {
    const run = state.streams[chat.id];
    const provider = providerOf(chat);
    if (!run || !run.runId || !provider) return false;
    let res;
    try {
      res = await pFetch(provider, '/v1/agent/steer', {
        method: 'POST',
        body: JSON.stringify({ run_id: run.runId, text }),
      }, 8000);
    } catch { return false; }
    if (!res.ok) return false; // 404: koşu bitti → kuyruk yolu
    const j = await res.json().catch(() => null);
    if (!j || j.ok !== true) return false;
    const msg = { role: 'user', content: text, ts: Date.now(), meta: { steer: true } };
    chat.messages.push(msg);
    chat.updatedAt = Date.now();
    saveDebounced();
    renderChat({ jump: true });
    toast('Koşuya iletildi — ajan mesajı sürdürdüğü işin içinde ele alacak');
    return true;
  }

  async function enqueueFollowUp(chat, text) {
    const t = String(text || '').trim();
    if (!t) return false;
    const m = Q();
    if (!m) return false; // modül yoksa metin bestecide kalır (kaybolmaz)
    if (await steerRun(chat, t)) return true;
    queueAdd(chat.id, t, { priority: m.shiftHeld ? 'now' : 'normal' });
    renderQueueStrip();
    toast('Kuyruğa alındı — tur bitince gönderilecek');
    return true;
  }

  function renderQueueStrip() {
    const m = Q();
    if (!m) return;
    m.render();
  }

  // Geçici (kendiliğinden düzelen) hatalar: captcha havuzu tazelenirken, bir
  // çıkış engellenip diğerine geçilirken oluşan bu hatalar birkaç saniyede
  // geçer. Tur SESSİZCE yeniden denenmez: yeniden bağlanma (reconnect)
  // sürerken mesajda durum satırı ve son hatanın metni GÖSTERİLİR — kullanıcı
  // turun hata aldığını, hangi hatayı aldığını ve neden durduğunu görür.
  // Köprü captcha transport kopmalarını artık kendi içinde başka çıkışta
  // kurtarır; buraya yalnızca nadir, uzun süren kesintiler düşer, sabır ona
  // göre uzundur.
  // MODEL/AĞ kaynaklı kesintilerin tamamı buraya girer: düz ağ hataları
  // (`fetch failed`, ECONN*/ETIMEDOUT/EAI_AGAIN), koptu yarıda kalan gövdeler
  // (socket hang up, diğer taraf kapandı), geçici HTTP kapıları (502/503/504),
  // aşırı yük ve hız sınırı (429) — hepsi 10 denemeli artan beklemeyle
  // yeniden denenir; kullanıcı beklerken hatayı ve deneme sayacını görür.
  function isTransientError(text) {
    // Ağ/çıkış kaynaklı kopmalar da geçicidir: egress tüneli yenilenirken ya da
    // WAF bağlantıyı sıfırlarken akış "wsarecv: An existing connection was
    // forcibly closed" ile düşer — tur sessizce yeniden denenmeli.
    return /captcha generation|egress transport failure|empty payload|waf_block|no healthy egress|temporarily blocked this server|unreachable|captcha_required|captcha verification failed|wsarecv|wsasend|forcibly closed|connection reset|ECONNRESET|broken pipe|unexpected EOF|i\/o timeout|context link|leaf lookup|aborted due to timeout|model yanıtı zaman aşımı|model did not respond|stream timeout|upstream timed out|fetch failed|failed to fetch|networkerror|load failed|network error|socket hang up|econnrefused|econnaborted|etimedout|eai_again|enetunreach|ehostunreach|epipe|premature close|other side closed|http 50[234]|bad gateway|service unavailable|gateway timeout|overloaded|temporarily unavailable|rate limit|too many requests|hız sınırı \(429\)/i
      .test(String(text || ''));
  }

  // Yeniden deneme tablosu: model bağlantısı koptuğunda / bayt üretmediğinde
  // (idle-timeout) tur otomatik yeniden denenir — 10. denemeye kadar KADEMELİ
  // ARTAN aralıklarla beklenir. Başlangıç birkaç saniye (kısa bir ağ
  // titremesi), sonra ~15 sn'lik tavana oturur.
  //
  // SÜRE KISA TUTULUR (kullanıcı geri bildirimi, 20 Ekim 2026): eski tablo
  // (3 → 180 sn) 10 denemede TOPLAM 9,4 DAKİKA bekliyordu; kullanıcı için bu
  // "uygulama yanıt vermiyor" gibi görünüyordu. Tablo iki kez kısaltıldı:
  // şimdi toplam ~70 sn ve son dilimler 15 sn'de durur. Hep 10 deneme, asla
  // sonsuza kadar bekleme yok.
  // Bekleme SESSİZ DEĞİL: mesajda "yeniden bağlanılıyor (reconnect)" satırı,
  // deneme sayacı ve son hatanın metni görünür; ağ geri gelince (conn.js)
  // bekleme uyandırılıp kısaltılır.
  const TRANSIENT_DELAYS = [1000, 2000, 3000, 4500, 6000, 7500, 9000, 11000, 13000, 15000];
  const MAX_RETRIES = TRANSIENT_DELAYS.length;

  // retryWaiters / waitRetry / wakeRetries — yeniden deneme beklemesi artık
  // UYANDIRILABİLİR. Bağlantı yaşam döngüsü (renderer/conn.js) "ağ geri geldi"
  // ya da "pencereye dönüldü" dediğinde bekleme KISALTILIR: kullanıcı 180 sn'lik
  // dilimi boşuna beklemez. Ağ YOKKEN ise bekleme süresi dolsa bile yeni deneme
  // başlatılmaz — deneme hakkı harcanmaz (aksi hâlde 10 deneme ağ kesintisinde
  // tükenir ve tur kalıcı olarak durur; ağ dönünce conn.js uyandırır).
  // Bekleyişler sohbet BAŞINA tutulur: paralel koşular birbirini ezmez.
  const retryWaiters = new Map();
  function waitRetry(chatId, ms) {
    return new Promise((resolve) => {
      const total = Math.max(0, Number(ms) || 0);
      const deadline = Date.now() + total;
      let timer = null;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (retryWaiters.get(chatId) === finish) retryWaiters.delete(chatId);
        resolve();
      };
      const step = () => {
        const conn = window.RemonaConn;
        if (conn && typeof conn.held === 'function' && conn.held()) {
          timer = setTimeout(step, 1000);   // ağ yok: bekle, deneme hakkı harcama
          return;
        }
        if (Date.now() >= deadline) { finish(); return; }
        timer = setTimeout(step, Math.min(1000, Math.max(1, deadline - Date.now())));
      };
      retryWaiters.set(chatId, finish);
      timer = setTimeout(step, Math.min(1000, total));
    });
  }
  function wakeRetries() {
    for (const finish of [...retryWaiters.values()]) { try { finish(); } catch { /* yoksay */ } }
  }

  // stopFlags: kullanıcı "durdur" dediğinde yalnız aktif akış değil, o
  // sohbeti yeniden ayağa kaldıracak yeniden deneme döngüsü de kesilir.
  function requestStop(chatId, reason) {
    state.stopFlags[chatId] = true;
    const st = streamOf(chatId);
    if (st) {
      try { st.ctrl.abort(reason || 'kullanıcı durdurdu'); } catch { /* yoksay */ }
    }
  }

  function clearStop(chatId) {
    delete state.stopFlags[chatId];
  }

  // ── Bağlantı yenileme (resync) ────────────────────────────────────────────
  //
  // renderer/conn.js kararı: "ağ geri geldi / pencereye dönüldü ve akış sessiz"
  // → bağlantı yarı-açık kalmıştır, tazele. Akan turların akışı ABORT edilir;
  // gerekçe RESYNC_REASON'dur ve akış yakalayıcısı bunu "kullanıcı durdurdu"
  // DEĞİL, "boşluk zaman aşımı" yoluna yönlendirir: hata gösterilmez, kısmi
  // yanıt korunur ve tur hemen yeniden bağlanır. Düz `requestStop` bu iş için
  // YANLIŞ olurdu — turu kalıcı olarak durdurur.
  const RESYNC_REASON = 'resync';
  function resyncStreams() {
    let n = 0;
    for (const c of state.chats) {
      const st = streamOf(c.id);
      if (!st) continue;
      try { st.ctrl.abort(RESYNC_REASON); n++; } catch { /* yoksay */ }
    }
    if (n) wakeRetries();   // beklemede olan deneme varsa beklemeden koşsun
    return n;
  }

  // continueBases — "Devam et" koşusunun TABANI: devamdan önceki kısmi iş
  // (metin + zaman çizelgesi). Devam koşusu içeriği bu tabanın ÜZERİNE ekler;
  // bir deneme başarısız olup yenisi başlarsa taban geri yüklenir — kısmi
  // yanıt kaybolmaz, başarısız denemenin eklediği parçalar da birikmez.
  // Bellekte tutulur: koşu bitince (ya da uygulama kapanınca) işi biter.
  const continueBases = new WeakMap();

  function snapshotParts(msg) {
    return {
      content: String(msg.content || ''),
      timeline: (Array.isArray(msg.timeline) ? msg.timeline : []).map((p) => ({ ...p })),
      reasoning: msg.reasoning,
    };
  }

  function applyBase(msg, base) {
    msg.content = base.content;
    msg.timeline = base.timeline.map((p) => ({ ...p }));
    if (base.reasoning === undefined) delete msg.reasoning;
    else msg.reasoning = base.reasoning;
  }

  // hasResumableWork — bu turda gerçekten iş yapıldı mı? (yazılmış metin ya da
  // araç izi). Kopan bir denemeden sonra yeniden bağlanma bunu modele geri
  // verirse tur KALDIĞI YERDEN sürer; boşsa (ilk bayttan önce koptu) tur taze
  // başlar — boşuna [Devam] bağlamı taşınmaz.
  function hasResumableWork(msg) {
    return !!continueContextOf(msg);
  }

  // freezeDanglingTools — kopan denemede yarıda kalan araç kartları "çalışıyor"
  // (dönen simge) görünmemeli: kartı kapatan koşu bitti. Kart donar; coder'da
  // sonucu gelmeyen çağrı hata sayılır. Aksi hâlde devam tabanında sonsuza dek
  // dönen bir simge kalırdı.
  function freezeDanglingTools(msg) {
    const coder = !!(msg && msg.meta && msg.meta.agent);
    for (const p of (msg && msg.timeline) || []) {
      if (!p || p.kind !== 'tool' || (!p.streaming && p.status !== 'running')) continue;
      p.streaming = false;
      if (p.output) { p.status = 'ok'; continue; }
      // Sohbet modunda araç kartı BİLGİLENDİRİCİDİR (yerel yürütme yok): hata
      // sayılmaz. Coder'da çağrı yürütülmüş ve sonucu gelmemiştir.
      p.status = coder ? 'err' : 'ok';
      if (coder && !p.note) p.note = 'kesildi — sonuç gelmedi';
    }
  }

  // resumeFromPartial — kopan denemenin işini "devam tabanı" olarak sabitler:
  // içerik silinmez, yeni parçalar onun üzerine eklenir, görev metni [Devam]
  // bağlamını taşır. Elle "Devam et" de kendiliğinden yeniden bağlanma da AYNI
  // yolu kullanır — sözleşme tek kalsın.
  function resumeFromPartial(msg) {
    if (!msg) return;
    freezeDanglingTools(msg);
    if (msg.meta) msg.meta.autoResume = true;
    continueBases.set(msg, snapshotParts(msg));
  }

  // clearAttemptMarkers — kopan denemenin CANLI satırlarını kapatır: "bağlantı
  // koptu — yeniden bağlanılıyor (reconnect)…" durumu ve altındaki "son hata: …"
  // satırı. Bu satırlar yalnız kopan denemenin BEKLEYİŞİ boyunca doğrudur; yeni
  // deneme koşmaya başladığı anda kapanmalıdır — aksi hâlde tur sağlıklı
  // sürerken ekranda bayat bir hata satırı kalıyordu (kullanıcı koşan işi
  // "yine hata aldı" sanır). Kural alt ajan motorunda zaten böyleydi
  // (subagents.js → bekleyiş biter, satır kapanır). Hata GİZLENMEZ: tur yine
  // koparsa son hatanın metni bekleme başında `retryError`a yeniden yazılır.
  function clearAttemptMarkers(msg) {
    if (!msg || !msg.meta) return;
    delete msg.meta.retrying;
    delete msg.meta.retryAttempt;
    delete msg.meta.retryError;
    delete msg.meta.transient;
    // Sağlayıcı bütçesi tükendi işareti de kopan denemeyle birlikte kapanır:
    // yeni deneme kendi hakkıyla başlar (bayat işaret sonraki turu kilitlemesin).
    delete msg.meta.serviceDown;
  }

  // Yeniden kullanılan (yarıda kalmış) asistan mesajını, YENİ denemenin ilk
  // içerik parçası geldiği anda tazeler. Eski metin/düşünce/araç kartları
  // deneme başlarken değil, ancak yerine yeni içerik gelirken değişir —
  // böylece "geçici bir yavaşlama" notu çıktığında yazılmış şeyler kaybolmaz.
  // Devam koşusunda (continuing) tazeleme SİLMEZ: tabana döner ve yeni içerik
  // onun üzerine eklenir (kısmi yanıt her zaman ekranda/kayıtta kalır).
  function beginFreshAttempt(msg) {
    if (!msg || !msg.meta) return false;
    // Yeni denemenin içeriği akmaya başladı: kopma satırlarının ömrü bitti
    // (sağlayıcı katmanı kopup `retry` olayı yazdıysa satır burada kapanır).
    clearAttemptMarkers(msg);
    if (!msg.meta.reusePending) return false;
    delete msg.meta.reusePending;
    // continuing (elle "Devam et") ve autoResume (kendiliğinden yeniden
    // bağlanma) aynı kuralı izler: içerik SİLİNMEZ, devam tabanı geri yüklenir
    // ve yeni parçalar onun üzerine eklenir. Taban yoksa (koşu bitti/temizlendi)
    // normal tazeleme yoluna düşülür — yoksa yeni içerik eski içeriğin üstüne
    // yinelenirdi.
    if (msg.meta.continuing || msg.meta.autoResume) {
      const base = continueBases.get(msg);
      delete msg.meta.autoResume;
      if (base) { applyBase(msg, base); return true; }
    }
    msg.content = '';
    msg.timeline = [];
    delete msg.reasoning;
    delete msg.meta.error;
    // Deneme işaretleri (retrying/retryAttempt/retryError/transient) yukarıda
    // clearAttemptMarkers ile kapandı — liste iki yerde durmasın.
    delete msg.meta.idleTimedOut;
    delete msg.meta.note;
    delete msg.meta.stopped;
    delete msg.meta.interrupted;
    delete msg.meta.finish;
    delete msg.meta.usage;
    delete msg.meta.agent;
    delete msg.meta.subagentSpecs;
    delete msg.meta.doneAt;
    // Koşu katmanı tercihi de tazelenir: yeniden koşan tur açık başlar.
    delete msg.uiRunOpen;
    return true;
  }

  // opts.continueFrom — "Devam et": kısmi iş modele bağlam olarak geri verilir
  // ([Devam] yönergesi + devam tabanı) ve mesaj SİLİNMEZ/BAŞTAN YAZILMAZ,
  // içerik kaldığı yerden sürer.
  // opts.reuseMsg — açıkça yeniden kullanılacak mesaj (devam koşusu); aksi
  // hâlde son mesajın hata/geçici işaretlerine bakılır.
  //
  // ── masaüstü bildirimi: TUR başına tek hata + tek sonuç ─────────────────
  //
  // Bildirim runAgent'ın finally'sinde çıkıyordu; runTurnWithRetry ise kopan
  // turu on kez yeniden dener ve her deneme o finally'den geçer. Sonuç: her
  // yeniden bağlanmada (reconnect) aynı sohbet için yeni bir "hata ile bitti"
  // bildirimi düşüyordu. Defter artık TUR düzeyinde tutulur: kullanıcı ilk
  // kopmayı bir kez duyar, sonraki denemeler sessizdir, turun sonucu
  // (tamamlandı / vazgeçti) yine bir kez haber verilir. Yeni tur
  // `resetRunNotify` ile defteri açar — aksi hâlde ikinci turun hatası hiç
  // duyulmazdı.
  const runNotify = new Map(); // chatId -> { error, end }
  function resetRunNotify(chatId) { runNotify.delete(chatId); }
  // kind: 'error' → turun ilk kopması, 'end' → turun sonucu.
  function notifyRunEnd(chat, msg, kind) {
    if (!window.remona.notify || document.hasFocus()) return false; // pencere önde: bildirim yok
    if (chat.mode !== 'agent') return false; // sohbet turu bildirim üretmez
    // Alt ajan sohbeti kendi bildirimini ÇIKARMAZ: sonucu ana tur haber verir.
    // Aksi hâlde açık bir görev, alt ajan sayısı kadar ayrı bildirim üretirdi.
    if (chat.sub) return false;
    const rec = runNotify.get(chat.id) || { error: false, end: false };
    if (kind === 'error' ? rec.error : rec.end) return false; // bu turda söylendi
    const meta = (msg && msg.meta) || {};
    const ag = meta.agent || {};
    const line = (chat.title ? chat.title + ' · ' : '') +
      (typeof ag.steps === 'number' ? ag.steps : '?') + ' adım · ' +
      (typeof ag.tool_calls === 'number' ? ag.tool_calls : '?') + ' araç';
    const clip = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    let title = 'Coder görevi tamamlandı';
    let body = line;
    if (kind === 'error') {
      title = 'Coder görevi hatası — yeniden bağlanılıyor';
      body = line + ' · ' + clip(meta.retryError || meta.error);
    } else if (meta.error || meta.note) {
      title = meta.error ? 'Coder görevi hata ile bitti' : 'Coder görevi durdu';
      body = line + ' · ' + clip(meta.note || meta.error);
    }
    if (kind === 'error') rec.error = true; else rec.end = true;
    runNotify.set(chat.id, rec);
    try {
      window.remona.notify({
        title,
        body,
        // Tıklama bu sohbeti açar (bkz. notifyClickOpen): bildirim hangi işin
        // bittiğini söylüyorsa oraya da götürmelidir.
        chatId: chat.id,
        screen: chat.mode === 'agent' ? 'agent' : 'chat',
      });
    } catch { /* bildirim kritik değil */ }
    return true;
  }

  async function runTurnWithRetry(chat, opts = {}) {
    resetRunNotify(chat.id); // yeni tur: bildirim defteri temiz açılır
    // Model turun BAŞINDA donar: bundan sonra başka sekmede/sohbette yapılan
    // seçim bu sohbeti DEĞİŞTİRMEZ (pickModel başlamış sohbette kendi alanını
    // okur). Modeli boş kalmış eski kayıtlar da başladıkları andaki seçimi
    // böylece kazanır — alt ajan devri (subagents.js) bu alanı okur.
    chat.model = pickModel(chat);
    const forced = opts.reuseMsg && chat.messages[chat.messages.length - 1] === opts.reuseMsg
      ? opts.reuseMsg : null;
    for (let attempt = 0; ; attempt++) {
      if (state.stopFlags[chat.id]) { clearStop(chat.id); endRetryMarkers(chat); state.turnStopped[chat.id] = true; return; } // kullanıcı durdurdu
      // Önceki başarısız asistan mesajı SİLİNMEZ: aynı mesaj yeniden kullanılır
      // (reusePending). Yazılmış içerik, yeni denemenin ilk parçası gelene
      // kadar ekranda kalır; tazeleme beginFreshAttempt ile o anda yapılır.
      const prev = chat.messages[chat.messages.length - 1];
      // Boşluk zaman aşımı da yeniden kullanılır: hata YAZILMAMIŞ olabilir,
      // bu yüzden koşul `error || transient || idleTimedOut` üçünü de kapsar.
      const reuse = forced || (prev && prev.role === 'assistant' && prev.meta &&
        (prev.meta.error || prev.meta.transient || prev.meta.idleTimedOut) ? prev : null);
      if (reuse) {
        reuse.meta.reusePending = true;
        reuse.meta.error = '';
        reuse.meta.idleTimedOut = false;
        // Bekleyiş bitti, YENİ deneme koşuyor: kopan denemenin durum satırı
        // ("yeniden bağlanılıyor (reconnect)" + "son hata: …") burada kapanır.
        // Bekleme boyunca görünür kalır (aşağıda yazılır), ama yeni deneme
        // çalışırken ekranda kalırsa tur hata almış gibi okunur — oysa koşu
        // sürüyor. İçerik değil, yalnız DURUM işaretleri silinir.
        clearAttemptMarkers(reuse);
        // KALDIĞI YERDEN: kopan denemede gerçekten iş yapıldıysa (metin ya da
        // araç izi) yeniden bağlanma turu SIFIRDAN koşmaz — yapılanlar modele
        // [Devam] bağlamı olarak geri verilir ve ekranda korunur. Aksi hâlde
        // coder koşusu baştan koşuyor, çoktan tamamlanmış adımlar (dosya
        // düzenlemeleri, komutlar) yeniden yürütülüyordu. Yol, elle "Devam et"
        // ile aynıdır; tek farkı kendiliğinden başlaması.
        const resume = !!(opts.continueFrom || hasResumableWork(reuse));
        if (resume && !opts.continueFrom) resumeFromPartial(reuse);
        if (chat.mode === 'agent') await runAgent(chat, { reuseMsg: reuse, continueFrom: resume, task: opts.task, modeOverride: opts.modeOverride });
        else await runChat(chat, { reuseMsg: reuse, continueFrom: resume });
      } else if (chat.mode === 'agent') {
        await runAgent(chat, { task: opts.task, modeOverride: opts.modeOverride });
      } else {
        await runChat(chat);
      }
      if (state.stopFlags[chat.id]) { clearStop(chat.id); endRetryMarkers(chat); state.turnStopped[chat.id] = true; return; } // akış sırasında durduruldu
      const msg = chat.messages[chat.messages.length - 1];
      const err = msg && msg.meta && msg.meta.error;
      // Boşluk zaman aşımı: model bayt üretmedi. Hata değil — sessizce yeniden
      // denenir, kısmi yanıt korunur (yeniden denemede tazelenir).
      const idleOut = !!(msg && msg.meta && msg.meta.idleTimedOut);
      const gotText = msg && (String(msg.content || '').trim() ||
        (Array.isArray(msg.timeline) && msg.timeline.some((p) => (p.text || '').trim())));
      // Sağlayıcı katmanı kendi deneme bütçesini ZATEN tüketti (service_down):
      // aynı turu burada on kez daha koşmak, ayakta olmayan uca yüz istek daha
      // atmaktan başka bir şey yapmaz (ölçüldü: iç 10 × dış 10 ≈ 6 dakika).
      // Sabır TEK katmanda harcanır; hata metni ne yapılacağını söyler.
      const providerExhausted = !!(err && msg && msg.meta && msg.meta.serviceDown);
      const transient = (!!err && !providerExhausted && isTransientError(err)) || idleOut;
      // Geçici kopma yanıtın ORTASINDA olduysa bile yeniden denenir: aynı
      // mesaj yeni denemeyle tazelenir — kullanıcı hata yerine tamamlanmış
      // yanıt görür (wsarecv / connection reset / boşluk zaman aşımı).
      // Kalıcı hatada kısmi yanıt korunur ve hata gösterilir.
      if (!err && !idleOut) {
        if (msg && msg.meta) {
          delete msg.meta.reusePending; delete msg.meta.transient;
          delete msg.meta.retryError;
          delete msg.meta.idleTimedOut; msg.meta.retrying = false;
          delete msg.meta.retryAttempt;
          delete msg.meta.serviceDown;
          // Tur başarıyla bitti: yeniden bağlanma sırasında yazılmış durum
          // satırı (varsa) ve otomatik devam işareti kapanır.
          delete msg.meta.note;
          delete msg.meta.autoResume;
        }
        // Temizlik ÇİZİME yansımalı: koşunun kendi render'ı bu temizlikten
        // ÖNCE çalıştı, yoksa "son hata" satırı ekranda bayat kalıyordu.
        scheduleRender();
        if (!opts.quiet) notifyRunEnd(chat, msg, 'end');
        return;
      }
      if (attempt >= MAX_RETRIES || !transient) {
        if (msg && msg.meta) {
          delete msg.meta.reusePending; delete msg.meta.transient;
          delete msg.meta.retryError;
          msg.meta.retrying = false;
          // Denemeler tükendi (ya da hata kalıcı): tur burada durur — NEDEN
          // durduğu kayda geçer (kaç deneme denendi) ve son hatanın kendisi
          // mesajdaki hata satırında görünür. Kısmi içerik korunur.
          if (providerExhausted) {
            // Sağlayıcının kendi ucu ayakta değil: sağlayıcı katmanı bütçesini
            // harcadı, dış katman yeniden koşmaz — kullanıcı "Yeniden dene" ile
            // kendi kararıyla tazeler.
            msg.meta.note = 'sağlayıcının ucuna ulaşılamadı — deneme bütçesi '
              + 'tükendi, tur burada durdu';
          } else if (idleOut && !err) {
            msg.meta.stopped = true;
            msg.meta.idleTimedOut = false;
            msg.meta.note = 'bağlantı ' + (MAX_RETRIES + 1) + ' denemeden sonra da yanıt vermedi — yanıt burada durdu';
          } else if (err && transient) {
            msg.meta.note = 'bağlantı kurulamadı — ' + (MAX_RETRIES + 1) +
              ' denemede vazgeçildi, tur burada durdu';
          }
        }
        scheduleRender();
        if (!opts.quiet) notifyRunEnd(chat, msg, 'end');
        return; // gerçek hata: göster
      }
      // Yeniden bağlanma (reconnect) beklemesi: bekleme boyunca mesaj balonunda
      // durum satırı durur. Hata GİZLENMEZ — son hatanın metni `retryError`
      // alanında saklanır ve çizimde gösterilir; aksi hâlde kullanıcı turun
      // hata aldığını ve neden durduğunu anlayamaz. Akış sırasında gelen kısmi
      // içerik korunur (üzerine yazılmaz).
      msg.meta.error = '';
      msg.meta.idleTimedOut = false;
      msg.meta.transient = true;
      msg.meta.retrying = true;
      msg.meta.retryAttempt = attempt + 1;
      // Bağlantının neden koptuğu: son hatanın metni, boşluk zaman aşımında
      // ise bunun hata olmadığı açıkça yazılır.
      msg.meta.retryError = err || 'model 30 dakika boyunca bayt üretmedi (boşluk zaman aşımı)';
      if (msg.meta.note) delete msg.meta.note; // durum satırı çizimde gösteriliyor

      // Bekleme kayda geçsin: uygulama bu uzun beklemelerden birinde kapanırsa
      // açılış toparlaması turu "kesildi" sayıp Devam et sunar (sonsuza dek
      // "bekleniyor" görünen yarım tur kalmaz).
      saveDebounced();
      scheduleRender();
      // Turun İLK kopması duyurulur (pencere arkadaysa); sonraki denemeler
      // sessizdir — defter aynı turun ikinci hatasını susturur.
      if (!opts.quiet) notifyRunEnd(chat, msg, 'error');
      await waitRetry(chat.id, TRANSIENT_DELAYS[attempt]);
    }
  }

  // ── Devam et: durdurulan / kesilen turu KALDIĞI YERDEN sürdürme ──────────
  //
  // Sözleşme (README "Durdurma ve devam"): kısmi yanıt silinmez, yeni kullanıcı
  // mesajı eklenmez; aynı asistan mesajı sürer ve modele [Devam] yönergesi +
  // o ana kadar yapılan iş bağlam olarak geri verilir (model baştan başlamaz).
  const CONTINUE_NOTE = '[Devam] Yanıtın yarıda kesildi. Yukarıdaki kısmi yanıtın KALDIĞI YERDEN devam et — baştan başlama, yazılmış kısımları tekrar etme.';

  // partialTextOf — turun kısmi metni (content ya da zaman çizelgesi).
  function partialTextOf(msg) {
    const direct = String((msg && msg.content) || '').trim();
    if (direct) return direct;
    return ((msg && msg.timeline) || [])
      .filter((p) => p.kind === 'text' && (p.text || '').trim())
      .map((p) => p.text).join('\n\n').trim();
  }

  // continueContextOf — kısmi işin tam bağlamı (metin + araç izi). Üreteç
  // agentctx.js'tedir (aynı fonksiyon tools/agentctx-check.mjs ile sınanır).
  function continueContextOf(msg) {
    if (window.RemonaAgentCtx && window.RemonaAgentCtx.continueContext) {
      return window.RemonaAgentCtx.continueContext(msg);
    }
    return partialTextOf(msg);
  }

  // Devam koşusunun görev metni (coder): [Devam] yönergesi + yapılanlar +
  // asıl görev. Köprü görevi yeni kullanıcı mesajı sayar; geçmiş ayrıca gider.
  function continueTaskText(chat, msg) {
    const parts = ['[Devam] Önceki koşu yarıda kesildi. Kaldığın yerden DEVAM et — baştan başlama, tamamlanmış adımları tekrar etme.'];
    const ctxText = continueContextOf(msg);
    if (ctxText) parts.push('Şu ana kadar yapılanlar:\n' + ctxText);
    const orig = lastUserText(chat);
    if (orig) parts.push('Asıl görev:\n' + orig);
    return parts.join('\n\n');
  }

  // Bekleme/durum işaretlerini kapat: tur bittiğinde (özellikle kullanıcı
  // durdurduğunda) mesajda CANLI işaret kalmaz — aksi hâlde tur sonsuza dek
  // "yeniden deneniyor" görünür ve yarım session takılı kalır.
  function endRetryMarkers(chat) {
    const last = chat.messages[chat.messages.length - 1];
    if (last && last.meta) {
      // Deneme işaretlerinin listesi TEK yerde durur (clearAttemptMarkers).
      clearAttemptMarkers(last);
      delete last.meta.reusePending;
      delete last.meta.idleTimedOut;
      delete last.meta.autoResume;
    }
  }

  // ── plan → onay → uygulama (reMona `ExitPlanMode` akışı) ───────────────
  //
  // Plan modunda koşu YALNIZ OKUR. Plan hazır olunca turun altında onay kartı
  // çıkar (reMona: header "Plan", question "Review this implementation plan.",
  // tek "Approve" seçeneği + serbest metin). Üç yol vardır:
  //
  //   1. ONAYLA  → plan turu bitti, sohbet ÖNCEKİ izin moduna döner
  //      (`chat.planPrevMode`, reMona `previousMode`) ve AYNI tur o modda sürer.
  //      Plan metni reMona `## Approved Plan` zarfıyla modele geri verilir;
  //      yeni kullanıcı mesajı eklenmez.
  //   2. GERİ BİLDİRİM → plan reddedilmez, DÜZELTİLİR: not yeni kullanıcı
  //      mesajı olur ve koşu PLAN modunda yeniden planlar (reMona
  //      `plan_approval_feedback`).
  //   3. YALNIZ PLAN → kart susar, akış kapanır.
  const PLAN_APPROVED_LEAD = 'Kullanıcı planı onayladı. Artık kodlamaya başlayabilirsin; uygunsa yapılacaklar listesini güncelleyerek başla.';

  // planApproveTaskText — reMona `formatExitPlanModeModelContent` birebir:
  // kısa onay cümlesi + `## Approved Plan` zarfı. Asıl görev ayrıca
  // yazılmaz: konuşma geçmişinde zaten duruyor (reMona da eklemez).
  function planApproveTaskText(msg) {
    const plan = String(partialTextOf(msg) || '').trim();
    return plan ? PLAN_APPROVED_LEAD + '\n\n## Onaylanan plan:\n' + plan : PLAN_APPROVED_LEAD;
  }

  // approvePlan — onay. Uygulama ÖNCEKİ modda sürer; o mod `full` ise tam
  // erişim uyarı diyaloğu yine sorulur (plan modundan full'a çıkmak
  // yükseltmedir — DESIGN.md: yükselten her yol aynı kapıdan geçer).
  async function approvePlan(chat, msg) {
    if (!chat || !msg) return;
    if (isChatBusy(chat.id)) return;
    // Dönülecek mod: plana girerken seçili olan (`planPrevMode`); kayıt yoksa
    // sohbetin ŞU ANKİ modu, o da plan ise güvenli varsayılan `ask`.
    const fallback = permOf(chat) === 'plan' ? 'ask' : permOf(chat);
    const execMode = PERM_MODES[chat.planPrevMode] ? chat.planPrevMode : fallback;
    if (execMode === 'full' && permOf(chat) !== 'full') {
      const ok = await confirmFullAccess();
      if (!ok) return;
    }
    chat.permMode = execMode;
    state.config.permMode = execMode; // sonraki sohbetler bu modda başlar
    // Plan turu bitti: plan→onay akışı kapanır. Kapanmazsa sonraki "başla"
    // mesajı YENİDEN plan üretirdi (onay kartı tekrar çıkardı).
    chat.planFirst = false;
    state.config.planFirst = false;
    delete chat.planPrevMode;
    msg.meta.planApproved = execMode;
    persist();
    renderChat();
    await runTurnWithRetry(chat, {
      reuseMsg: msg,
      continueFrom: true,
      task: planApproveTaskText(msg),
      modeOverride: execMode,
    });
  }

  // planFeedback — plan onaylanmadı ama çöpe de atılmadı: kullanıcının notu
  // yeni turun görevi olur ve koşu yine PLAN modunda çalışır (reMona serbest
  // metni `plan_approval_feedback` olarak geri besler). Kart, ondan SONRA
  // gelen yeni turun altında yeniden çıkar.
  async function planFeedback(chat, msg, feedback) {
    const text = String(feedback == null ? '' : feedback).trim();
    if (!chat || !msg || !text) return;
    if (isChatBusy(chat.id)) return;
    // Plan moduna geçerken önceki mod kaydedilir (setPermMode ile aynı sözleşme):
    // geri bildirimden sonraki onay da DOĞRU moda döner.
    if (permOf(chat) !== 'plan' && !chat.planPrevMode) chat.planPrevMode = permOf(chat);
    chat.messages.push({ role: 'user', content: text, ts: Date.now() });
    // Plan akışı AÇIK kalır: bir sonraki plan da onaya sunulur.
    chat.permMode = 'plan';
    chat.planFirst = true;
    state.config.permMode = 'plan';
    state.config.planFirst = true;
    persist();
    renderChat({ jump: true });
    await runTurnWithRetry(chat, { modeOverride: 'plan' });
  }

  // continueTurn — "Devam et" düğmesinin işi: aynı mesajı yeniden kullanır;
  // kısmi içerik devam tabanında saklanır, yeni içerik onun üzerine akar.
  // Geçici kopmalarda otomatik yeniden deneme de bu yolun üzerinde koşar.
  async function continueTurn(chat, msg) {
    if (!msg || !msg.meta) return;
    msg.meta.continuing = true;
    continueBases.set(msg, snapshotParts(msg));
    delete msg.meta.stopped;
    delete msg.meta.interrupted;
    delete msg.meta.error;
    delete msg.meta.transient;
    delete msg.meta.idleTimedOut;
    delete msg.meta.retrying;
    delete msg.meta.retryAttempt;
    delete msg.meta.retryError;
    delete msg.meta.note;
    saveDebounced();
    try {
      await runTurnWithRetry(chat, { reuseMsg: msg, continueFrom: true });
    } finally {
      delete msg.meta.continuing;
      delete msg.meta.reusePending;
      continueBases.delete(msg);
      saveDebounced();
      renderChat();
    }
  }

  async function runChat(chat, opts = {}) {
    // content: metin aynası (kopyala/pull/dışa aktar için); gösterim
    // timeline parçaları üzerinden yapılır — düşünce blokları yerli yerinde.
    // opts.reuseMsg: geçici hata sonrası yeniden denemede önceki yarıda kalmış
    // yanıt SİLİNMEZ — aynı mesaj kullanılır, içerik ilk yeni parçada tazelenir.
    const reuse = opts.reuseMsg && chat.messages[chat.messages.length - 1] === opts.reuseMsg ? opts.reuseMsg : null;
    const msg = reuse || { role: 'assistant', content: '', timeline: [], ts: Date.now(), meta: {} };
    if (!reuse) chat.messages.push(msg);
    // Koşu işareti KAYDA geçer: uygulama tur ortasında kapanırsa açılış
    // toparlaması bu turu "kesildi" işaretler ve Devam et sunar.
    msg.meta.running = true;
    saveDebounced();

    const ctrl = new AbortController();
    state.streams[chat.id] = { ctrl };
    updateSendButton();
    renderChatList(); // kenar çubuğunda "üretiliyor" rozeti görünsün
    renderChat({ jump: true });

    // Geçmiş: görsel ekli mesajlar Chat Completions içerik-parçası biçiminde gider
    // ([{type:'text'}, {type:'image_url', image_url:{url:dataURL}}]); köprü
    // görselleri web arayüzüne yükleyip modele taşır. Eklerin data URL'i burada
    // çözülür (store'da yalnız metadata var), okunanlar bellekte önbellenir.
    const continueFrom = !!opts.continueFrom;
    const history = [];
    for (const m of chat.messages) {
      if (m === msg) {
        // Devam koşusu: kısmi yanıt ASİSTAN turu olarak bağlama girer (model
        // yazdığı yeri görür); [Devam] yönergesi hemen ardından user mesajı olur.
        if (continueFrom) {
          const partial = partialTextOf(msg) || continueContextOf(msg);
          if (partial) history.push({ role: 'assistant', content: partial });
        }
        continue;
      }
      // Tüketilmiş (web aynasında gösterilen) mesajlar ham araç sonucu
      // metnini taşır; köprüye bağlam olarak yeniden gönderilmezler.
      if (m.meta && m.meta.consumed) continue;
      const text = String(m.content || '');
      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      if (!text && !atts.length) continue;
      if (atts.length) {
        const parts = [];
        if (text) parts.push({ type: 'text', text });
        for (const a of atts) {
          const url = await attachmentDataUrl(a);
          if (url) parts.push({ type: 'image_url', image_url: { url } });
        }
        if (!parts.length) continue; // dosyalar kaybolmuşsa mesajı atla
        history.push({ role: m.role, content: parts.length === 1 && parts[0].type === 'text' ? text : parts });
      } else {
        history.push({ role: m.role, content: text });
      }
    }
    if (continueFrom) history.push({ role: 'user', content: CONTINUE_NOTE });

    const provider = providerOf(chat);
    if (!provider) throw new Error('Bağlantı seçilmedi — Ayarlar → Model ayarları');

    try {
      const bodyObj = {
        model: PROV().split(pickModel(chat)).model, // uca ÇIPLAK model kimliği gider
        stream: true,
        messages: await withShellNote(chat, history),
      };
      // reasoning_effort yalnız alanı destekleyen uçlara gönderilir.
      // Desteklemeyen uçta kalem diyaloğundaki eşleme şablonu (mset.mapping)
      // devreye girer — DESIGN.md'deki "kabul etmeyen uçlarda gövdeye eklenir"
      // kuralı budur (örn. {max_tokens: reasoningLevel}).
      const lv = effectiveEffort(chat);
      if (lv && effortAllowed(provider)) {
        bodyObj.reasoning_effort = lv;
      } else if (lv) {
        PROV().applyEffortMapping(bodyObj, pickModel(chat), lv);
        // Arama döngüsü gövdeyi yeniden kurar (gateway runLocalChatRequest):
        // seviye orada tekrar taşınır, eşleme agent.js'te uygulanır.
        bodyObj.effortLevel = lv;
      }
      // Web araması HER sağlayıcıda açıktır:
      //   localSearch → uygulama modele web_search/web_fetch verip döngüyü
      //                 ana süreçte yürütür (yerel motor: harici arama/harici arama →
      //                 Wikipedia/SE).
      //   searchMode  → kullanıcının yol seçimi; boşsa model yeteneğine
      //                 bakılır. Alanı tanımayan uçlar görmezden gelir.
      // Model ayarlarındaki çıktı tavanı ("En çok çıktı tokenı") istekte
      // UYGULANIR; yazılmadıysa alan hiç gitmez ve uç kendi varsayılanını
      // uygular (çözüm: providers/model-caps.js). Düz sohbet gövdesini
      // burada kurduğumuz için yazma yeri burasıdır; ajan/coder gövdesini
      // ana süreç kurar ve aynı tavanı orada uygular.
      PROV().applyModelCaps(bodyObj, pickModel(chat));
      const search = pickSearch(chat);
      if (search) bodyObj.searchMode = search;
      bodyObj.localSearch = true;
      // Zaman aşımı YOK (0): istek uzun süren bir akıştır — başlıklar geldikten
      // sonra gövde akmaya devam eder ve çağırdaki sabit tavan akışı ortasında
      // kesiyordu. Yukarı akış zaten FIRST_BYTE_TIMEOUT_MS ile, baytlar arası
      // boşluk da fetchSSE/consumeSSE ile korunur.
      const res = await pFetch(provider, '/v1/chat/completions', {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify(bodyObj),
      }, 0);

      const ctype = res.headers.get('content-type') || '';
      if (!res.ok) throw new Error(httpErrorText(res.status, await res.text()));

      if (!ctype.includes('text/event-stream')) {
        const j = await res.json().catch(() => null);
        const t = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
        if (t) { beginFreshAttempt(msg); msg.content = t; appendPart(msg, 'text', t); }
        else throw new Error('Beklenmeyen yanıt biçimi');
      } else {
        const how = await consumeSSEFor(chat, res, (ev) => {
          const j = ev.json;
          if (j && j.error) { // köprü hatası (ör. captcha havuzu boş, token süresi doldu)
            msg.meta.error = msg.meta.error || String(j.error.message || j.error);
            // Sağlayıcı hizmet kesintisi (bütçe tükendi): dış katman aynı turu
            // on kez daha koşmasın (bkz. runTurnWithRetry providerExhausted).
            if (j.error.service_down) msg.meta.serviceDown = true;
            return;
          }
          if (!j || !j.choices || !j.choices[0]) return;
          const ch = j.choices[0];
          const d = ch.delta || {};
          if (d.reasoning_content) {
            beginFreshAttempt(msg);
            appendPart(msg, 'reasoning', d.reasoning_content);
            saveDuringStream(chat.id);
            scheduleRender();
          }
          if (d.content) {
            beginFreshAttempt(msg);
            msg.content += d.content;
            appendPart(msg, 'text', d.content);
            saveDuringStream(chat.id);
            // Model bazen araç çağrısını DÜZ METİN olarak yayar (köprü yalnız
            // kanonik <<<TOOL_CALL>>> ailesini ayıklar): tamamlanan zarfı hemen
            // karta çevir; yarım kalanlar metin kalır — akış bitince son bir
            // tarama daha yapılır (finally). Tetik: zarf/çit/çıplak JSON izi.
            if (TOOLCALL_HINT.test(d.content) || d.content.indexOf('```') >= 0) absorbEnvelopesMsg(msg);
            scheduleRender();
          }
          // Sohbet modunda da araç çağrıları GÖRÜNÜR olsun: köprü zarfları
          // ayıklayıp Chat Completions tarzı tool_calls fragmanları yayar; kart canlı
          // büyür. Sohbet modunda yürütme yok — kart bilgilendiricidir.
          if (Array.isArray(d.tool_calls)) {
            beginFreshAttempt(msg);
            for (const tc of d.tool_calls) {
              const fn = (tc && tc.function) || {};
              const idx = typeof (tc && tc.index) === 'number' ? tc.index : 0;
              let item = msg.timeline.find((x) => x.kind === 'tool' && x.streaming && x.tcIndex === idx);
              if (!item) {
                item = {
                  kind: 'tool', tcIndex: idx, id: (tc && tc.id) || '', name: fn.name || '',
                  args: '', status: 'streaming', streaming: true, output: '',
                  note: 'sohbet modu — yerel yürütme yok',
                };
                msg.timeline.push(item);
              }
              if (tc && tc.id && !item.id) item.id = tc.id;
              if (fn.name) item.name = fn.name;
              if (typeof fn.arguments === 'string') item.args += fn.arguments;
              else if (fn.arguments && typeof fn.arguments === 'object') item.args = JSON.stringify(fn.arguments);
            }
            scheduleRender();
          }
      // Kaynak listesi (uygulamanın arama döngüsünden gelir):
      // delta.search_sources → okuma, aynı url'e göre birleştirme, kayda yazma.
      // Tur bitince mesaj KALICI olarak kaynakları tutar; yeniden açıldığında
      // panel yine görünür (yayın anında değil, kayıtta saklanır).
      if (Array.isArray(d.search_sources) && d.search_sources.length) {
        beginFreshAttempt(msg);
        const seen = new Set();
        const cur = Array.isArray(msg.sources) ? msg.sources : [];
        for (const s of cur) if (s && s.url) seen.add(s.url);
        let added = 0;
        for (const s of d.search_sources) {
          const url = s && s.url ? String(s.url) : '';
          if (!url || seen.has(url)) continue;
          seen.add(url);
          cur.push({
            url,
            title: String((s && s.title) || url),
            host: String((s && (s.host_name || s.host)) || ''),
            text: String((s && s.text) || '').slice(0, 300),
            // Atıf çipi eşlemesi: kaynağın ref_id/index'i saklanır; markdown
            // 【turn0searchN】 işaretini bu kaynağa bağlar (citesOf).
            ref: String((s && s.ref_id) || ''),
            index: Number((s && s.index) || 0),
          });
          added++;
        }
        msg.sources = cur;
        if (added) scheduleRender();
      }
      if (ch.finish_reason) {
            msg.meta.finish = ch.finish_reason;
            if (ch.finish_reason === 'tool_calls') {
              for (const it of msg.timeline) {
                if (it.kind === 'tool' && it.streaming) { it.streaming = false; it.status = 'ok'; }
              }
            }
          }
          if (j.usage) { msg.meta.usage = j.usage; pushUsage(chat, Object.assign({}, j.usage, { _scope: 'chat' })); }
        });
        if (how === 'idle-timeout') {
          // Boşluk zaman aşımı: bağlantı canlı ama model bayt üretmedi.
          // Kullanıcıya hata gösterilmez; runTurnWithRetry bunu sessizce
          // yeniden dener (kısmi yanıt korunur, meta.error YAZILMAZ).
          msg.meta.idleTimedOut = true;
          msg.meta.note = 'bağlantı yanıt vermedi — yeniden deneniyor';
        }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') {
        const why = typeof ctrl.signal.reason === 'string' ? ctrl.signal.reason : '';
        if (why === RESYNC_REASON) {
          // Bağlantı yenilendi: kullanıcı DURDURMADI. Boşluk zaman aşımıyla AYNI
          // yol — hata gösterilmez, kısmi yanıt korunur, tur hemen yeniden bağlanır.
          msg.meta.idleTimedOut = true;
        } else {
          msg.meta.stopped = true;
          if (why) msg.meta.note = why;
        }
      } else {
        msg.meta.error = friendlyError(e);
        // Akış ortasında bağlantı koptuysa gelen kısım kalsın, durdu olarak işaretle
        if (/Failed to fetch|NetworkError|ECONNRESET|load failed/i.test(String(e && e.message || e)) &&
            (String(msg.content || '').trim() || (msg.timeline || []).length)) {
          msg.meta.note = 'bağlantı kesildi — yanıt burada durdu';
        }
      }
    } finally {
      delete state.streams[chat.id];
      // Son tarama: akış sırasında parça parça gelen (ve bu yüzden canlı
      // yakalanamayan) araç zarflarını da karta çevir — ham metin sızmasın.
      absorbEnvelopesMsg(msg);
      collapseLiveReasoning(msg); // tur bitti: düşünce blokları kapanır
      delete msg.meta.running;    // koşu bitti: canlı işaret kalıcı kayda yazılmasın
      msg.meta.doneAt = Date.now();
      chat.updatedAt = Date.now();
      saveDebounced();
      updateSendButton();
      renderChatList();
      renderChat();
      // İlk alışverişten sonra tur kapanır; başlık üretimi istemcide yapılır.
    }
  }

  // planGateShow — koşu içinde düşen paket kapısını (SSE `plan_gate`) uyarı
  // modaline çevirir. Ana süreç kodu YAPISAL yayar (providers/quota.js kodları:
  // no_plan / token_exhausted / wallet_exhausted / premium_paused) — metin
  // karşılaştırması yoktur. Alt ajan koşuları sessizdir (quiet): ana görev
  // engeli zaten kendi modalini açar, alt ajan modal üstüne modal açmaz.
  function planGateShow(wire, message, quiet) {
    if (quiet || !wire || !window.RemonaPlanGate) return;
    try { window.RemonaPlanGate.noteWire(wire, message); } catch (e) { console.warn('plan kapısı:', e); }
  }

  // runAgent(chat, opts):
  //   noPick — çalışma alanı yoksa klasör seçici AÇMA (başsız koşum)
  //   quiet  — koşu içi uyarı modallerini (paket kapısı) açma; masaüstü
  //            bildirimi bu katmanda değil, turun sonucunda çıkar
  //            (runTurnWithRetry → notifyRunEnd)
  //   onEvent(ev, msg) — her SSE olayında (alt ajan kartını canlı tutar)
  async function runAgent(chat, opts = {}) {
    // opts.reuseMsg: geçici hata sonrası yeniden denemede önceki koşunun
    // yazılmış ilerlemesi SİLİNMEZ; aynı mesaj kullanılır ve içerik ilk yeni
    // olayda tazelenir (beginFreshAttempt).
    const reuse = opts.reuseMsg && chat.messages[chat.messages.length - 1] === opts.reuseMsg ? opts.reuseMsg : null;
    const msg = reuse || { role: 'assistant', content: '', reasoning: '', timeline: [], ts: Date.now(), meta: { agent: true } };
    // Devam koşusunda görev metni [Devam] yönergesi + kısmi iş + asıl görevdir;
    // normal koşuda son kullanıcı mesajı. Kısmi iş görev metnine gömülür:
    // köprü geçmişteki son kullanıcı mesajını görev sayar (tarihçeye koymaz).
    const task = opts.task || (opts.continueFrom ? continueTaskText(chat, msg) : lastUserText(chat));
    // İnceleme modu (masaüstü `review/start` eşi): `/incele [tur|sahne|katı]`
    // görevi SALT-OKUNUR, diff kapsamlı bir tura çevirir. Ana süreç yazma
    // araçlarını kapatır ve kapsam diff'ini kendisi toplar; boş diff'te model
    // hiç çağrılmaz ("İncelenecek değişiklik yok").
    let reviewReq = null;
    {
      const m = /^\s*\/incele(?:\s+([^\n]*))?$/i.exec(String(task || ''));
      if (m) {
        const arg = String(m[1] || '').toLowerCase();
        reviewReq = {
          active: true,
          scope: /\b(tur|turn)\b/.test(arg) ? 'turn' : (/\b(sahne|stage|staged)\b/.test(arg) ? 'staged' : 'worktree'),
          strict: /kat[ıi]/.test(arg),
        };
      }
    }
    if (!reuse) chat.messages.push(msg);
    // Koşu işareti KAYDA geçer: uygulama tur ortasında kapanırsa açılış
    // toparlaması bu turu "kesildi" işaretler ve Devam et sunar.
    msg.meta.running = true;
    saveDebounced();
    renderChat({ jump: true });

    // Coder (araç döngüsü): köprü kendi /v1/agent/run ucunu sunar; diğer
    // sağlayıcılarda döngü istemcide (ana süreçte) koşar — araçlar yerelde
    // yürütülür, istekler yine sağlayıcı ağ geçidinden geçer.
    const provider = providerOf(chat);
    if (!provider || !(provider.agent || provider.localAgent)) {
      msg.meta.error = provider
        ? 'Bu bağlantı türünde coder (araç döngüsü) yok — Ayarlar → Model ayarları\'nda başka bir bağlantı seçin.'
        : 'Bağlantı seçilmedi — Ayarlar → Model ayarları';
      msg.meta.doneAt = Date.now();
      chat.updatedAt = Date.now();
      saveDebounced();
      renderChatList();
      renderChat();
      return;
    }

    // Çalışma alanı: sohbet → sohbetin/seçili projesinin klasörü → genel
    // varsayılan → kullanıcıya sor. Proje klasörü varsa sorulmaz (proje bağı
    // "bu klasörde çalış" demektir). Köprüde sabit kök yoksa istek mutlaka bir
    // workspace taşımalı; sorulduğunda seçilen klasör doğrudan BİR PROJE olur.
    let ws = resolveWorkspace(chat);
    if (!ws && !opts.noPick) {
      const p = await createProjectFromFolder('Klasör seç (bu klasör bir proje olur)');
      if (p) {
        ws = projectPrimaryRoot(p) || ws;
        chat.workspace = ws;
        chat.projectId = p.id;
        state.activeProjectId = p.id;
        persist();
      }
    }
    if (!ws) {
      msg.meta.error = 'Bu görev için bir klasör gerekiyor — üstteki klasör düğmesiyle bir klasör seçin (seçtiğiniz klasör projeye dönüşür).';
      msg.meta.doneAt = Date.now();
      chat.updatedAt = Date.now();
      saveDebounced();
      renderChatList();
      renderChat();
      return;
    }

    const ctrl = new AbortController();
    // Koşu kimliği: koşu sürerken yazılan mesajlar bu kimlikle /v1/agent/steer
    // ucuna gider ve akan turun İÇİNE iletilir (yakalanan davranış). Kimlik
    // yoksa mesaj kuyruğa düşer — eski davranış korunur.
    const runId = newRunId();
    state.streams[chat.id] = { ctrl, runId };
    // Defter kimliği MESAJDA saklanır: süreç çökerse çizelgenin çökme anına
    // kadarki hâli ana süreçteki koşu defterinden aynı reducer'la kurulur
    // (GET /v1/agent/events). Çalışma alanı da yazılır: defter o kökün altında.
    msg.meta.runId = runId;
    msg.meta.runWs = ws;
    updateSendButton();
    renderChatList(); // kenar çubuğunda "üretiliyor" rozeti görünsün
    renderChat({ jump: true });

    // Plan önce (reMona akışı): chat.planFirst ise koşu PLAN modunda başlar
    // (yalnız okuma); plan hazır olunca onay kartı çıkar ve uygulama seçilen
    // modda (execMode) sürer. Onay koşusunda mod zaten execMode'dur.
    let execMode = opts.modeOverride || permOf(chat);
    // İzin profili (B04) koşu isteğinden ÖNCE çözülür: karar/kırpma ana
    // süreçtedir (providers/perm-profiles.js). Profil modu yalnız DARALTIR
    // (read→plan, edit→build); genişletmez. IPC yoksa fail-closed: read+plan.
    let sentProfile = permProfileOf(chat);
    if (sentProfile) {
      try {
        const c = await window.remona.permProfile('clamp', { profile: sentProfile, mode: execMode });
        if (c && c.profile) sentProfile = String(c.profile);
        if (c && c.mode) execMode = String(c.mode);
      } catch {
        sentProfile = 'read';
        execMode = 'plan';
      }
    }
    let sentMode = (!opts.modeOverride && chat.planFirst === true && execMode !== 'plan') ? 'plan' : execMode;
    if (sentMode === 'plan' && execMode !== 'plan') msg.meta.planFirst = { exec: execMode };
    // Onay işareti YALNIZ plan modundan ÇIKAN koşuya basılır. Geri bildirim
    // turları da `modeOverride: 'plan'` ile koşar; onlara "plan onaylandı"
    // damgası basmak kullanıcıya onaylamadığı bir kararı göstermek olurdu.
    if (opts.modeOverride && opts.modeOverride !== 'plan') msg.meta.planApproved = opts.modeOverride;

    // Geçmiş: bu coder sohbetindeki önceki turlar (web aynası dahil) bağlam
    // olur; son kullanıcı mesajı bu görevin kendisidir → `task` olarak gider.
    // Pencere agentctx.js'ten gelir: her tur METİN AYNASI + ARAÇ ÖZETİ olarak
    // taşınır ve karakter bütçesiyle sınırlanır — durdurulan/hatalı koşular
    // (metni yalnız zaman çizelgesinde kalan turlar) bağlamdan düşmez.
    const prior = chat.messages.filter((m) => m !== msg);
    const history = (window.RemonaAgentCtx && window.RemonaAgentCtx.buildHistory)
      ? window.RemonaAgentCtx.buildHistory(prior, { exclude: msg })
      : (() => {
          if (prior.length && prior[prior.length - 1].role === 'user') prior.pop();
          return prior
            .filter((m) => m.content && !(m.meta && m.meta.consumed) && (m.role === 'user' || m.role === 'assistant'))
            .slice(-8)
            .map((m) => ({ role: m.role, content: m.content }));
        })();

    // Görevin görselleri: son kullanıcı mesajına iliştirilen görsellerin data
    // URL'leri. Görev METNİYLE AYNI turda giderler (sohbet yolundakiyle aynı
    // biçim) — ana süreç bunları görev turunun içerik parçalarına koyar. Metin
    // ekleri (kind:'text') buraya girmez: içerikleri zaten görev metnine
    // gömülür, ikinci kez taşınması token israfı olurdu. Önceki turların
    // ekleri bağlama AD olarak girer (agentctx `[ekler: …]` notu); base64'ü
    // her turda yeniden yollamak bağlam bütçesini bozardı.
    const lastUser = (() => {
      for (let i = chat.messages.length - 1; i >= 0; i--) {
        if (chat.messages[i].role === 'user') return chat.messages[i];
      }
      return null;
    })();
    const taskImages = [];
    const runSel = ctxSelOf(chat);
    for (const a of (lastUser && lastUser.attachments) || []) {
      if (!a || a.kind === 'text') continue;
      if (runSel.excluded.some((k) => ctxKeyMatch(a.name, k))) continue;
      const url = await attachmentDataUrl(a);
      if (url) taskImages.push(url);
    }

    // Görev notları: hatırlatma + terminal olayı + alt ajan notu görev metninin
    // başına eklenir (sistem istemini EZMEDEN). Hedef notu (Goal) da buraya
    // girer: kullanıcı sabitlediği hedefi her turda modele hatırlatır.
    const notes = [taskNotes(chat)];
    // Seçilen yetenekler (palet çipleri) her turda görev notuna girer.
    const capNote = capNoteFor(chat);
    if (capNote) notes.unshift(capNote);
    if (chat.goal) notes.unshift('HEDEF (kullanıcının sabitlediği): ' + String(chat.goal));
    // Dallanan sohbet: geçmiş taşınmadı, yalnız devir özeti ilk göreve not olur
    // (masaüstü `forkThread({excludeTurns:true})` davranışı).
    if (chat.forkSummary) notes.unshift('DEVİR NOTU (bu sohbet dallandı; geçmiş taşınmadı):\n' + String(chat.forkSummary));
    // Arka plan çocuk koşusu kimlik zinciri (B01/B03): kök defter ve ortak
    // bütçe tavanı üst koşudan devralınır. Üst kimliği yoksa boş kalır ve
    // alanlar gövdeye girmez — ön plan yolunda bu hesap HİÇ yapılmaz.
    const runIdentity = chat.sub ? childRunIdentity(chat) : null;
    const parentPermProfile = chat.sub ? parentPermProfileOf(chat) : '';
    const payload = {
      task: notes.filter(Boolean).length ? notes.filter(Boolean).join('\n\n') + '\n\n---\n\n' + task : task,
      stream: true,
      model: PROV().split(pickModel(chat)).model,
      workspace: ws,
      mode: sentMode, // plan / ask / build / full — araç setini buna göre süzer
      ...(reviewReq ? { review: reviewReq } : {}),
      // Plan devralma sözleşmesi: üst düzey plan koşusunun sistem istemine
      // "planını build'e hazırla" katmanı eklenir (onay kartındaki build/full
      // koşusu plan metnini bu kanaldan alır). ALT AJAN plan koşularında
      // bayrak GİTMEZ: onların raporu ana ajana döner, kullanıcı onayına
      // sunulmaz — sözü onlara vermek yanlış olurdu.
      plan_handoff: sentMode === 'plan' && !chat.sub,
      // Full access'te "özel durumlarda yine sor" ayarı: kapalıysa yerel döngü
      // full modda hassas dosya onay kartı çıkarmaz. Diğer modlar kendi
      // sözleşmesini korur; alan her koşuda taşınır ki sözleşme tek kalsın.
      full_access_ask: state.config.fullAccessAsk !== false,
      // Guardian denetimi: ana süreç `guardianLib.normalizeSettings` ile
      // doğrular — bozuk/eksik alan güvenli varsayılana düşer.
      guardian: {
        enabled: !state.config.guardian || state.config.guardian.enabled !== false,
        model: state.config.guardian && state.config.guardian.model ? String(state.config.guardian.model) : '',
      },
      allow_subagents: allowSubagents(chat), // yalnız açık istekte true
      // Koşu ortası mesaj (steer): sözleşme
      // POST /v1/agent/steer {run_id, text}.
      run_id: runId,
      // Kimlik zinciri (B01) — YALNIZ arka plan çocuğunda: çocuğun run_id'si
      // kendi koşusudur; kök/task/üst koşu üstten türetilir ve ana süreçteki
      // kök defter (B03) bu kimlikle PAYLAŞILIR. Üst kimliği yoksa alanlar
      // hiç gitmez (ana süreç türetmeye devam eder — eski davranış).
      ...(runIdentity
        ? {
          task_id: runIdentity.task_id,
          root_run_id: runIdentity.root_run_id,
          parent_run_id: runIdentity.parent_run_id,
          attempt: runIdentity.attempt,
          ...(runIdentity.parent_workspace ? { parent_workspace: runIdentity.parent_workspace } : {}),
          ...(runIdentity.expected_branch ? { expected_branch: runIdentity.expected_branch } : {}),
        }
        : {}),
      // Sohbet kimliği: tur anlık görüntüleri .remona/snapshots altında bu
      // kimlikle saklanır ("bu noktaya sıfırla" sınırı için) ve ajanın
      // tarayıcı komutları bu sohbetin kendi tarayıcı sandbox'ına gider
      // (her sohbetin ayrı sekmeleri + ayrı çerezleri vardır).
      chat_id: chat.id,
      browser_scope: browserScopeKey(chat) || chat.id,
      // Koordinasyon kimliği: ajanlar birbirini BAŞLIKLA görür ("«Sohbet B»
      // şu yolları talep etti"). Alt ajanlar ana sohbetin kapsamını paylaşır
      // ama kendi kimliğiyle kayıtlıdır — kartta ayrı satır olarak görünürler.
      agent_title: String(chat.title || '').trim(),
      agent_kind: chat.sub ? 'subagent' : 'chat',
      ...(chat.sub ? { agent_parent: String(chat.sub.parentId || '') } : {}),
      // Profil araç süzgeci + AGENTS.md anahtarı: alt ajan kartı ana süreçten
      // çözülmüş değerleri taşır; normal sohbette alanlar hiç gitmez.
      ...(Array.isArray(chat.allowedTools) && chat.allowedTools.length ? { allowed_tools: chat.allowedTools } : {}),
      ...(chat.injectAgentsMd === false ? { agents_md: false } : {}),
      // İzin profili (B04): yalnız AÇIKSA gider (eski sözleşme korunur).
      // Ana süreç kırpmayı zaten doğruladı; alan koşuya taşınır.
      ...(sentProfile ? { perm_profile: sentProfile } : {}),
      // Üstün etkin profili (B04): arka plan çocuğu üstünü GENİŞLETEMEZ —
      // ana süreç `clampProfile(çocuk, üst)` ile kesişimi uygular. Üstte
      // profil yoksa alan gitmez (profil ekseni kapalı kalır).
      ...(parentPermProfile ? { perm_parent_profile: parentPermProfile } : {}),
      history,
      // D12 — kullanıcının bağlam seçimi (çıkar/sabitle) koşuya taşınır.
      // Boş seçim alanı hiç göndermez (eski sözleşme: bayt-parite).
      ...((ctxSelOf(chat).excluded.length || ctxSelOf(chat).pinned.length)
        ? { context_selection: ctxSelOf(chat) }
        : {}),
      // Görev listesi sürekliliği: sohbette daha önce oluşturulmuş aktif
      // görevler varsa koşuya taşınır (ardışık turlar ve plan devralma).
      ...(Array.isArray(todoStateOf(chat)) && todoStateOf(chat).length ? { todos: todoStateOf(chat) } : {}),
      // Görev görselleri (data URL): ana süreç görev turunu metin + image_url
      // parçalarına çevirir. Boşsa alan hiç gitmez — eski sözleşme korunur.
      ...(taskImages.length ? { images: taskImages } : {}),
    };
    // Koşu bütçesi (WP-4.1): kullanıcı ayarı ana süreçteki kapıya taşınır;
    // 0/boş = sınırsız (alan hiç gönderilmez).
    if (Number(state.config.runBudgetUsd) > 0) payload.budget_usd = Number(state.config.runBudgetUsd);
    // Ajan eforu sohbetle AYNI filtreden geçer: alan yalnız kabul eden uca
    // yazılır, diğer uçta eşleme şablonu (mset.mapping) ana süreçte uygulanır
    // (istek gövdesi orada kurulur; renderer yalnız seviyeyi taşır).
    const effort = effectiveEffort(chat);
    if (effort && effortAllowed(provider)) {
      payload.reasoning_effort = effort;
    } else if (effort) {
      payload.effortLevel = effort;
    }
    // Sistem istemi (persona + kabuk sözleşmesi + git fotoğrafı): metni ana
    // süreç kurar (IPC), renderer yalnız taşır; alınamazsa alan hiç gitmez ve
    // uç kendi varsayılanına düşer — koşu bu yüzden durmaz.
    try {
      const sys = await window.remona.agentSystem({
        workspace: ws,
        mode: sentMode,
        model: PROV().split(pickModel(chat)).model,
        provider: provider.label || provider.id,
        baseUrl: provider.baseUrl,
        ...(sentProfile ? { permProfile: sentProfile } : {}),
      });
      if (sys) payload.system = sys;
    } catch { /* varsayılan kullanılır */ }

    try {
      const res = await pFetch(provider, '/v1/agent/run', {
        method: 'POST',
        signal: ctrl.signal,
        body: JSON.stringify(payload),
      }, 0);
      if (res.status === 404) {
        throw new Error('Bu uç noktada agent runtime yok (/v1/agent/run) — bağlantının coder desteğini işaretleyin.');
      }
      if (!res.ok) throw new Error(httpErrorText(res.status, await res.text()));

      const how = await consumeSSEFor(chat, res, (ev) => {
        // Alt ajan kartını canlı tut: her olayda karta durum yansıtılır.
        if (opts.onEvent) opts.onEvent(ev, msg);
        const j = ev.json;
        if (!j) return;
        // Projeksiyon olayı: defter satırıyla AYNI şekil (type + payload) —
        // canlı yol ile replay aynı girdiyi görsün diye tek biçim.
        const rv = { type: ev.event, payload: j };
        if (j.error && !ev.event) { // sohbet tamamlama biçimindeki hata karesi
          msg.meta.error = msg.meta.error || String(j.error.message || j.error);
          if (j.error.service_down) msg.meta.serviceDown = true;
          return;
        }
        switch (ev.event) {
          case 'reasoning':
            // Düşünce parçaları birleştirilmez: her blok, üretildiği sırada
            // zaman çizelgesinde (metin/araç adımlarının arasında) görünür.
            // Çizelge kaydı tek uygulamadan geçer (run-events `reduce`).
            beginFreshAttempt(msg);
            runEvents.reduce(msg, rv, { live: true });
            saveDuringStream(chat.id);
            break;
          case 'assistant_text': {
            beginFreshAttempt(msg);
            runEvents.reduce(msg, rv, { live: true });
            saveDuringStream(chat.id);
            // Köprü zarfları normalde ayıklar; yine de sızan tamamlanmış bir
            // zarfı beklemeden karta çevir (sohbet yolundakiyle aynı tetik).
            const t = j.text || '';
            if (TOOLCALL_HINT.test(t) || t.indexOf('```') >= 0) absorbEnvelopesMsg(msg);
            break;
          }
          case 'tool_call_delta': {
            // Canlı araç kartı: model çağrıyı YAZARKEN parça parça gösterilir
            // (özellikle yazma komutunda içerik akış hâlinde görünür).
            beginFreshAttempt(msg);
            // Eşleşme kuralı (kimlik varsa kimlik, yoksa AKIŞTAKİ aynı indeksli
            // kart) `reduce` içinde TEK yerde durur: köprü indeksi her model
            // turunda 0'dan başladığı için yeni parçalar eski karta sızmamalı.
            runEvents.reduce(msg, rv, { live: true });
            break;
          }
          case 'tool_call': {
            beginFreshAttempt(msg);
            // Akışta izlenen geçici kart burada kesinleşir (fallback şekilleri).
            runEvents.reduce(msg, rv, { live: true });
            break;
          }
          case 'tool_call_progress': {
            // Canlı çıktı (F2): komut BİTERKEN değil, çalışırken görünür.
            // Olay GEÇİCİDİR: zaman çizelgesine yazılmaz, kalıcı kayda girmez;
            // `tool_result` gelince kart nihai çıktıya geçer.
            toolLivePush(j.id, String(j.chunk == null ? '' : j.chunk), j.seq, j.stream);
            scheduleRender();
            break;
          }
          case 'tool_result': {
            beginFreshAttempt(msg);
            // Eşleştirme, durum, çıktı, süre, döküm yolu, MCP App bildirimi ve
            // görsel kareleri `reduce` kurar. Burada yalnız RENDERER'a özgü yan
            // etkiler kalır: canlı alanı kapatmak ve küçük görselleri üretmek.
            runEvents.reduce(msg, rv, { live: true });
            const card = (j.id ? msg.timeline.find((x) => x.kind === 'tool' && x.id === j.id) : null)
              || msg.timeline.filter((x) => x.kind === 'tool').pop();
            // B02: yapılandırılmış test kaydı KARTA iliştirilir — sonuç kartı
            // kanıtı bu tek kayıttan okur. Kayıt süzülür: tanınmayan/bozuk
            // kanıt 'pass' görünmez (rcTestRecord bilinmeyeni unverified yapar).
            if (card && j.testResult) {
              const rec = rcTestRecord(j.testResult);
              if (rec) card.testResult = rec;
              else delete card.testResult;
            }
            // Canlı alanı KAPAT: nihai çıktı geldi, parçalar artık gereksiz.
            toolLive.delete(String((card && card.id) || j.id || ''));
            // Depoya tam çözünürlük YAZILMAZ (gerekçe: shrinkShot). Küçültme
            // asenkron: kart bu arada tam kareyi gösterir, sonra yerinde değişir.
            if (card && Array.isArray(card.images) && card.images.length) {
              shrinkToolImages(card)
                .then((n) => { if (n && chat && chat.id) saveDebounced([chat.id]); })
                .catch(() => {});
            }
            break;
          }
          case 'tool_batch': {
            // Resmî reMona `batch` olayı: bir turda yürütülen araç çağrılarının
            // özeti. Kartlar tek tek kalır; özet, kartların HEMEN ardına
            // yerleşir ve sayaçları nihai kart durumlarından okur.
            beginFreshAttempt(msg);
            // Tek çağrıda kart kendini anlatır; özet yalnız ÇOKLU çağrı turunda
            // basılır (gürültü değil, toplu bakış) — kural `reduce` içinde.
            runEvents.reduce(msg, rv, { live: true });
            break;
          }
          case 'subagents': {
            // Model `subagents` kontrol aracını çağırdı: koşu orada bitti,
            // görev listesi burada. Akış bitince alt ajan motoru doğurur
            // (maybeAuto), sonuçlar sentez turuyla modele geri gider.
            runEvents.reduce(msg, rv, { live: true });
            break;
          }
          case 'collab': {
            // Koordinasyon defteri değişti (talep · bırakma · engel · devralma):
            // "Ajanlar" paneli bu anlık görüntüden çizilir. Koşu akışı
            // etkilenmez — kullanıcı yalnız kimin neyi tuttuğunu görür.
            if (window.RemonaAgents) window.RemonaAgents.update(j);
            // Engel ilk kez oluştuysa kaydı panele düşer: ajan başka birinin
            // dosyasına yazamadı. Sohbete toast yazılmaz (koordinasyon sessizdir).
            if (String(j.reason || '') === 'blocked' && !msg.meta.collabBlockedNotified) {
              msg.meta.collabBlockedNotified = true;
              if (window.RemonaAgents && window.RemonaAgents.noteBlocked) window.RemonaAgents.noteBlocked(j);
            }
            break;
          }
          case 'collab_message': {
            // Ajanlar arası mesaj SOHBETİ KİRLETMEZ: tur başında modele sistem
            // notu olarak gider (providers/agent.js → noteText) ve kaydı
            // "Ajanlar" panelinde kalır. Sohbet yalnız kullanıcıyla konuşur.
            if (window.RemonaAgents) window.RemonaAgents.pushMessage(j);
            break;
          }
          case 'steer': {
            // Koşu ortası mesaj modele ULAŞTI: köprü/yerel döngü mesajı bir
            // sonraki model turuna sistem turu olarak koyduğunda bu olay düşer.
            // Sohbetteki mesaj "iletildi" rozetinden "okundu"ya geçer.
            const t = String(j.text || '').trim();
            const hit = t && chat.messages.find((m) => m.meta && m.meta.steer && !m.meta.steerRead && String(m.content || '').trim() === t);
            if (hit) { hit.meta.steerRead = true; renderChat(); }
            break;
          }
          case 'background_done': {
            // Arka plan komutu bitti. İki yol var (ajan döngüsü `notifyWhenDone`):
            //   · Koşu hâlâ sürüyorsa model bunu bir sonraki turda görüp kaldığı
            //     yerden devam ediyor — kullanıcıya müdahale etmek gerekmez.
            //   · Koşu BİTMİŞSE model sonucu hiç öğrenemez. O zaman sohbet BİR
            //     KEZ otomatik uyandırılır: arka plan notu kullanıcı mesajı
            //     gibi gönderilir, model sonucu işler ve döngüyü kapatır.
            //     (ajan döngüsü `sessions.synthetic` + resume eşi.)
            const id = String(j.id || '');
            const code = j.exitCode == null ? null : Number(j.exitCode);
            const target = j.chatId ? state.chats.find((c) => c.id === j.chatId) : chat;
            if (target && !target.sub) {
              let msg = target.messages[target.messages.length - 1];
              if (msg) {
                if (!Array.isArray(msg.timeline)) msg.timeline = [];
                const card = {
                  kind: 'background',
                  id,
                  command: String(j.command || ''),
                  exitCode: code,
                  logRel: String(j.logRel || ''),
                  status: 'done',
                  note: String(j.note || ''),
                };
                msg.timeline.push(card);
                target.updatedAt = Date.now();
                saveDebounced();
                if (target.id === (activeChat() || {}).id) {
                  renderChat();
                  toast(`Arka plan komutu bitti (kod ${code == null ? '—' : code}): ${String(j.command || '').slice(0, 60)}`, code === 0 ? 'ok' : 'err');
                } else {
                  renderChatList();
                  toast(`Arka plan komutu bitti: ${String(j.command || '').slice(0, 60)}`);
                }
                // Otomatik devam: koşu BOŞTA ve bu iş daha uyandırılmadıysa.
                // Sohbet çalışıyorsa `sendMessage` zaten erken döner; kartın
                // `continued` bayrağı tekrarı engeller (döngü riski yok).
                if (!isChatBusy(target.id) && !card.continued) {
                  card.continued = true;
                  const note = card.note || [
                    `[arka plan komutu bitti] ${card.command}`,
                    `  çıkış kodu: ${code == null ? '—' : code}`,
                    `  günlük: ${card.logRel}`,
                    '',
                    'Sonucu değerlendir: işe yaradıysa devam et, hata verdiyse çıktıyı oku ve düzelt.',
                  ].join('\n');
                  if (target.id === (activeChat() || {}).id) {
                    sendMessage(note).catch(() => { /* koşu açılamadı: kart duruyor */ });
                  }
                }
              }
            }
            break;
          }
          case 'usage': {
            // Tur usage'ı: bağlam paneli, önbellek isabeti ve istatistik
            // bu kayıttan beslenir (ölçüm varsa tahmin yerine geçer).
            msg.meta.usage = Object.assign({}, j, { _scope: 'coder' });
            pushUsage(chat, msg.meta.usage);
            scheduleCtxUsage();
            break;
          }
          case 'cost': {
            // Koşu maliyeti (ana süreç muhasebesi): tur tur güncellenir; koşu
            // özeti ve gidişat görünümü bu TEK kaynaktan okur. Bütçe uyarısı
            // bir kez toast'lanır (spam yok), aşımda koşu ana süreçte durur.
            msg.meta.cost = {
              usd: Number(j.usd) || 0,
              tokens: j.tokens || null,
              priced: j.priced !== false,
              budget_usd: j.budget_usd || null,
            };
            if (j.warn && !msg.meta.costWarned) {
              msg.meta.costWarned = true;
              toast(`Koşu bütçesinin %80'ine ulaşıldı (${window.RemonaUsd ? window.RemonaUsd.usdFixed(j.usd) : '$' + Number(j.usd).toFixed(4)})`);
            }
            break;
          }
          case 'question': {
            // Soru isteği (question aracı): model koşu ortasında kullanıcıya
            // soruyor — satır içi soru kartı. Koşu yanıt gelene kadar bekler.
            let item = msg.timeline.find((x) => x.kind === 'question' && x.id === j.id);
            const fresh = !item;
            if (!item) {
              item = { kind: 'question', id: j.id, questions: Array.isArray(j.questions) ? j.questions : [], status: 'pending', answers: null, step: 0, draft: [], custom: [] };
              msg.timeline.push(item);
            }
            if (Array.isArray(j.questions) && j.questions.length) item.questions = j.questions;
            // YALNIZ YENİ soru kartı baştan başlar: adım, biriken yanıtlar ve
            // durum sıfırlanır. Aynı soru için YİNELENEN olay (yeniden yayın,
            // polling, kopma sonrası tazeleme) geldiğinde dokunulmaz — aksi
            // hâlde kullanıcının ilerlediği adım ve seçimi kayboluyor, yanıtı
            // verilmiş kart yeniden "yanıt bekliyor" oluyordu.
            if (fresh) {
              item.status = 'pending';
              item.step = 0;
              item.draft = [];
              item.custom = [];
            }
            if (chat.id !== (activeChat() || {}).id) {
              toast(`Soru soruldu (${chat.sub ? 'alt ajan · ' + String(chat.sub.title || chat.title || '') : String(chat.title || 'sohbet')}): ${String((item.questions[0] && item.questions[0].header) || 'soru')}`);
            }
            renderChat({ jump: true });
            break;
          }
          case 'approval': {
            // Onay isteği: ask modunda değiştiren çağrı ya da her modda hassas
            // dosya erişimi (full modda "özel durum" ayarı kapatabilir) — kart.
            let item = msg.timeline.find((x) => x.kind === 'approval' && x.id === j.id);
            if (!item) {
              item = { kind: 'approval', id: j.id, tool: j.tool, detail: j.detail || '', reason: j.reason || '', status: 'pending' };
              msg.timeline.push(item);
            }
            item.tool = j.tool;
            item.detail = j.detail || '';
            item.reason = j.reason || '';
            item.status = 'pending';
            // Kalıcı izin ("her zaman izin ver") için gereken sözleşme:
            // hangi aksiyon, hangi kaynak kalıbı yazılacak.
            item.action = j.action || '';
            item.save = Array.isArray(j.save) ? j.save : [];
            item.persistable = j.persistable === true && item.save.length > 0;
            // Guardian yükseltmesi: karar + gerekçeler kartta görünür.
            item.guardian = j.guardian && typeof j.guardian === 'object' ? j.guardian : null;
            // Koşu AKTİF sohbette değilse (arka plan sohbeti ya da alt ajan)
            // kullanıcı kartı göremez: karar 10 dk beklenip zaman aşımına
            // düşmesin diye toast ile haber verilir; alt ajan kartı da
            // "izin bekliyor" rozetini gösterir (subagents.js syncPart).
            if (chat.id !== (activeChat() || {}).id) {
              const who = chat.sub
                ? 'alt ajan · ' + String(chat.sub.title || chat.title || '')
                : String(chat.title || 'sohbet');
              toast(`Onay bekliyor (${who}): ${j.reason === 'sensitive' ? 'hassas dosya — ' : ''}${j.tool || 'araç'}`);
            }
            renderChat({ jump: true });
            break;
          }
          case 'guardian_warn': {
            // Guardian uyarısı (masaüstü item/autoApprovalReview eşi): eylem
            // ÇALIŞIR, yalnız iz kalır. Gerekçe sohbet satırında görünür.
            const g = j && j.guardian && typeof j.guardian === 'object' ? j.guardian : {};
            msg.timeline.push({
              kind: 'guardian',
              tool: String((j && j.tool) || ''),
              verdict: String(g.verdict || 'warn'),
              reasons: Array.isArray(g.reasons) ? g.reasons.map(String).slice(0, 3) : [],
            });
            renderChat();
            break;
          }
          case 'criteria': {
            // C01 — kabul ölçütleri: canlı yol defterle AYNI meta'yı taşır.
            // Alanlar sınırlanır; bozuk olay yeşil bir karta yol açmaz.
            if (j && Array.isArray(j.criteria)) {
              msg.meta.criteria = {
                criteriaVersion: String(j.criteriaVersion || ''),
                criteria: j.criteria.slice(0, 200).map((c) => ({
                  criterionId: String((c && c.criterionId) || ''),
                  required: !!(c && c.required === true),
                  kind: String((c && c.kind) || ''),
                  testRef: String((c && c.testRef) || ''),
                  reviewer: String((c && c.reviewer) || ''),
                  version: Number((c && c.version) || 0),
                  text: String((c && c.text) || ''),
                })).filter((c) => c.criterionId),
                retiredIds: Array.isArray(j.retiredIds) ? j.retiredIds.map(String).slice(0, 200) : [],
                report: j.report && typeof j.report === 'object' ? j.report : null,
              };
              saveDuringStream(chat.id);
            }
            break;
          }
          case 'criteria_approval': {
            // Onay kaydı: küme sürümü değişmişse kartta GEÇERSİZ görünür.
            if (j && typeof j === 'object') {
              msg.meta.criteriaApproval = {
                criteriaVersion: String(j.criteriaVersion || ''),
                approvedBy: String(j.approvedBy || ''),
                approvedAt: j.approvedAt,
              };
              saveDuringStream(chat.id);
            }
            break;
          }
          case 'criteria_scope': {
            // C02/C04 — kanıt kapsamı: dosya YOLLARI + özetler (içerik yok).
            // C04 hedef çözümleyicisi kaynak/test adaylarını buradan da alır.
            if (j && typeof j === 'object') {
              const paths = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean).slice(0, 200) : []);
              msg.meta.criteriaScope = {
                criteriaVersion: String(j.criteriaVersion || ''),
                sourcePaths: paths(j.sourcePaths),
                testPaths: paths(j.testPaths),
                patchPaths: paths(j.patchPaths),
              };
              saveDuringStream(chat.id);
            }
            break;
          }
          case 'criteria_evidence': {
            // C02/C04 — ölçüt başına SON kanıt kaydı (defterle aynı görünüm).
            if (j && typeof j === 'object' && j.criterionId) {
              if (!Array.isArray(msg.meta.criteriaEvidence)) msg.meta.criteriaEvidence = [];
              const rec = {
                evidenceId: String(j.evidenceId || ''),
                criterionId: String(j.criterionId),
                criterionVersion: Number.isInteger(Number(j.criterionVersion)) && Number(j.criterionVersion) >= 1 ? Number(j.criterionVersion) : null,
                result: String(j.result || ''),
                artifactRef: String(j.artifactRef || ''),
                evidenceStatus: String(j.evidenceStatus || ''),
                staleReasons: Array.isArray(j.staleReasons) ? j.staleReasons.map(String).slice(0, 8) : [],
              };
              const at = msg.meta.criteriaEvidence.findIndex((x) => x && x.criterionId === rec.criterionId);
              if (at >= 0) msg.meta.criteriaEvidence[at] = rec;
              else if (msg.meta.criteriaEvidence.length < 200) msg.meta.criteriaEvidence.push(rec);
              saveDuringStream(chat.id);
            }
            break;
          }
          case 'done': {
            // Yeniden denemede eski (yarıda kalmış) içerik, ancak yeni bir
            // nihai metin geldiyse tazelenir; içerik üretmeden biten bir
            // deneme eski parsiyeli SİLMEZ.
            const finalText = String(j.final_text || '');
            if (msg.meta && msg.meta.reusePending) {
              if (finalText.trim()) beginFreshAttempt(msg);
              else delete msg.meta.reusePending;
            }
            msg.meta.agent = {
              mode: sentMode, // KOŞUYA GİDEN mod (planFirst plan'ı, onay exec modu)
              reason: j.reason,
              steps: j.steps,
              tool_calls: j.tool_calls,
              duration_ms: j.duration_ms,
              // Planın yazıldığı dosya (reMona `chat.toolCall.planFile`): plan
              // kartı bu yolu gösterir. Yoksa alan konmaz — uydurma yol yok.
              ...(j.plan_file ? { plan_file: String(j.plan_file) } : {}),
              // Sıfırlama sınırı: bu koşunun anlık görüntü kimliği + değişen
              // dosyalar (yoksa alanlar konmaz).
              ...(j.snapshot_id ? { snapshot_id: String(j.snapshot_id) } : {}),
              ...(Array.isArray(j.files_changed) && j.files_changed.length ? { files_changed: j.files_changed.map((f) => String(f)).slice(0, 200) } : {}),
              // Dosya başına +/− satır (ana süreçte gerçek önce/sonra
              // içeriğinden hesaplanır). Sayı olmayan/negatif değer düşer.
              ...(j.files_diff && typeof j.files_diff === 'object' ? { files_diff: sanitizeFilesDiff(j.files_diff) } : {}),
            };
            // Koşu muhasebesi (ana süreçten): koşu özeti çipi + gidişat görünümü.
            if (j.cost && typeof j.cost === 'object') {
              msg.meta.cost = {
                usd: Number(j.cost.usd) || 0,
                tokens: j.cost.tokens || null,
                priced: j.cost.priced !== false,
              };
            }
            if (j.error) msg.meta.error = String(j.error);
            // C09 — tarayıcı kanıtı: ana süreçteki `readRun` öğeleri. Karta
            // yalnız daraltılmış biçim girer; görüntüler data:image/png.
            const browserEvidence = rcBrowserEvidenceMeta(j.browserEvidence);
            if (browserEvidence) msg.meta.browserEvidence = browserEvidence;
            // E13 — görsel regresyon kaydı (üç genişlik + a11y farkı).
            const visualRegression = rcVisualEvidenceMeta(j.visualRegression);
            if (visualRegression) msg.meta.visualRegression = visualRegression;
            if (j.plan_gate) planGateShow(j.plan_gate, j.error || msg.meta.error, opts.quiet);
            // content = metin aynası (kopyala/pull için); metin parçaları
            // timeline'da KALIR — yerli yerinde render edilir, iki kez değil.
            const joined = msg.timeline.filter((x) => x.kind === 'text').map((x) => x.text).join('\n\n').trim();
            msg.content = joined || finalText;
            // Koşu dosyaları değiştirmiş olabilir: git paneli AÇIKSA tazelenir
            // (kapalıyken tazelenmez — gereksiz git süreci doğmasın; panel
            // açılırken zaten `onEnter` okuyor). Üst çubuktaki klasör kartının
            // dal satırı da tazelenir.
            syncGitAfterRun();
            break;
          }
          case 'context_selection':
            // D12 — ajan bu turda modele giren bağlam öğelerini bildirir:
            // yol, tür, DÜZ TÜRKÇE gerekçe ve token. Panel bu listeyi gösterir;
            // kullanıcı tek tek çıkarır/sabitler (seçim sohbetle yaşar).
            if (j && Array.isArray(j.items)) {
              msg.meta.contextSelection = {
                items: j.items.map((it) => ({
                  id: String(it && it.id || ''),
                  ...(it && it.path ? { path: String(it.path) } : {}),
                  kind: String(it && it.kind || 'file'),
                  reason: String(it && it.reason || 'unknown'),
                  reason_text: String(it && it.reason_text || ''),
                  source: String(it && it.source || ''),
                  tokens: Number(it && it.tokens) || 0,
                  pinned: !!(it && it.pinned),
                  excluded: !!(it && it.excluded),
                  ...(it && it.dropped ? { dropped: String(it.dropped) } : {}),
                })).slice(0, 100),
                excluded: Array.isArray(j.excluded) ? j.excluded.map(String) : [],
                pinned: Array.isArray(j.pinned) ? j.pinned.map(String) : [],
                unknown_excluded: Array.isArray(j.unknown_excluded) ? j.unknown_excluded.map(String) : [],
                unknown_pinned: Array.isArray(j.unknown_pinned) ? j.unknown_pinned.map(String) : [],
                at: Date.now(),
              };
              if ($('#ctxPop') && !$('#ctxPop').hidden) renderCtxPop();
            }
            break;
          case 'compaction':
            // Bağlam doldu: geçmiş özetlendi ya da seyreltildi ve tur
            // yeniden gönderildi (ajan döngüsü Compacted eşi). Sessiz kalırsa
            // kullanıcı uzun bekleyişin nedenini göremez; not tur bitince
            // temizlenir (runTurnWithRetry başarı dalı).
            msg.meta.note = j.reason === 'overflow-shrink'
              ? 'bağlam penceresi doldu — eski turlar seyreltildi, istek yeniden gönderiliyor'
              : 'bağlam penceresi doldu — eski turlar özetlendi, istek yeniden gönderiliyor';
            break;
          case 'retry':
            // Sağlayıcı katmanı koptu ve bekle-tekrarla ile yeniden bağlanıyor
            // (ajan döngüsü RetryScheduled eşi: `attempt`, `delay_ms`, `at`).
            // Aynı işaretler kullanılır: çizim zaten "bağlantı koptu — n/10
            // deneme, yeniden bağlanılıyor (reconnect)…" satırını ve SON
            // hatanın metnini gösterir. Koşu başarıyla biterse
            // runTurnWithRetry bu işaretleri temizler; koptuğunda ise
            // kullanıcı turun neden beklediğini görür.
            msg.meta.retrying = true;
            msg.meta.retryAttempt = Number(j.attempt) || 1;
            msg.meta.retryError = j.error || '';
            break;
          case 'error':
            msg.meta.error = j.message || 'agent hatası';
            // Sağlayıcı katmanı kendi deneme bütçesini tüketti (hizmet
            // kesintisi): dış katman aynı turu sıfırdan koşmaz — bkz.
            // runTurnWithRetry `providerExhausted`.
            if (j.service_down) msg.meta.serviceDown = true;
            // Koşu ÖNCESİ kota engeli (402/429 paket kapıları) bu kareyle gelir:
            // uyarı modali satın alma yolunu gösterir; koşu boşuna başlamış
            // olsa da tek satır hata yerine kararın kendisi anlatılır.
            if (j.plan_gate) planGateShow(j.plan_gate, j.message, opts.quiet);
            break;
        }
        scheduleRender();
      });
      if (how === 'idle-timeout') {
        msg.meta.idleTimedOut = true;
        msg.meta.note = 'bağlantı yanıt vermedi — yeniden deneniyor';
      }
    } catch (e) {
      if (e && e.name === 'AbortError') {
        const why = typeof ctrl.signal.reason === 'string' ? ctrl.signal.reason : '';
        if (why === RESYNC_REASON) {
          // Coder turunda da aynı sözleşme: yenileme, durdurma değildir.
          msg.meta.idleTimedOut = true;
        } else {
          msg.meta.stopped = true;
          if (why) msg.meta.note = why;
        }
      } else {
        msg.meta.error = friendlyError(e);
        if (/Failed to fetch|NetworkError|ECONNRESET|load failed/i.test(String(e && e.message || e))) {
          msg.meta.note = 'bağlantı kesildi — görev burada durdu';
        }
      }
    } finally {
      delete state.streams[chat.id];
      // Son tarama: akış sırasında yakalanamayan (bölünmüş/geç gelen) araç
      // zarflarını da karta çevir — ham `<<<TOOL_CALL>>>` metni sızmasın.
      absorbEnvelopesMsg(msg);
      collapseLiveReasoning(msg); // tur bitti: düşünce blokları kapanır
      delete msg.meta.running;    // koşu bitti: canlı işaret kalıcı kayda yazılmasın
      msg.meta.doneAt = Date.now();
      chat.updatedAt = Date.now();
      saveDebounced();
      updateSendButton();
      renderChatList();
      renderChat();
      // Masaüstü bildirimi BURADAN çıkmaz: bu blok her yeniden bağlanma
      // denemesinde koştuğu için aynı tur için art arda bildirim üretiyordu.
      // Turun sonucu runTurnWithRetry'de tek seferlik olarak haber verilir
      // (bkz. notifyRunEnd).
    }
  }

  // ─────────────────── görev notları (uygulama yetenekleri) ───────────────────
  //
  // Sistem istemini `system` alanıyla ezmek yerine yetenekler GÖREV METNİNİN
  // başına eklenir: varsayılan coding-agent istemi korunur, not modele normal
  // bağlam olarak gider.

  // shellNote(chat) — kabuk ortamı sözleşmesi. AJAN modunda bu bilgi zaten
  // sistem promptunda ve bash aracının açıklamasında var (providers/agent.js →
  // shellContract). SOHBET modunda istek yalnız geçmişi taşır, sistem mesajı
  // yoktur; model bu yüzden hangi kabukta olduğunu bilmez ve terminal çağrısını
  // bash sanıp `&&`/`$VAR`/`rm -rf` yazar. Bu not o boşluğu kapatır.
  //
  // Sözleşme ana süreçten (shell:info) gelir — ajan moduyla AYNI metin, tek
  // üretici. Ana süreç erişilemezse (denetim ortamı, preload eksik) not düşer,
  // sohbet yine çalışır: eksik bilgi, bozuk sohbetten iyidir.
  let shellNoteCache = null;   // { contract, platform, os } | null
  let shellNotePromise = null;
  function shellInfo() {
    if (shellNoteCache) return Promise.resolve(shellNoteCache);
    if (!shellNotePromise) {
      shellNotePromise = (window.remona && typeof window.remona.shellInfo === 'function'
        ? window.remona.shellInfo()
        : Promise.resolve(null)
      ).then((info) => {
        shellNoteCache = info && info.contract ? info : null;
        // Ana süreç henüz hazır değilse (preload geç geldi, IPC düştü) not
        // kalıcı olarak kaybolmasın: sonraki tur yeniden dener.
        if (!shellNoteCache) shellNotePromise = null;
        return shellNoteCache;
      }).catch(() => { shellNotePromise = null; return null; });
    }
    return shellNotePromise;
  }

  function shellNote(chat) {
    if (!chat || chat.mode === 'agent') return '';   // ajan modunda zaten var
    const info = shellNoteCache;
    if (!info) return '';
    // Not ana süreçte üretilir (providers/agent.js → shellChatNote): sözleşme
    // + "sohbette yerel yürütme yok" kuralı + ortam satırı. Eski ana süreç
    // (note alanı yok) için sözleşmeden kurulan yedek yol durur.
    if (info.note) return info.note;
    return 'Shell contract (this machine)\n\n' + info.contract +
      '\n\nEnvironment: platform ' + info.platform + '; OS ' + info.os + '.';
  }

  /**
   * Sohbet isteğine kabuk sözleşmesini sistem mesajı olarak ekler ve mesaj
   * dizisini döndürür. Dizi YENİ oluşturulur (mutasyon yok), böylece yeniden
   * denemelerde ve geçmiş birleştirmelerde aynı sistem mesajı iki kez
   * birikmez. Sözleşme zaten bir sistem mesajı varsa tekrar eklenmez.
   *
   * `history` bir Promise çözülene kadar okunamadığı için bu yardımcı async'dir;
   * çağıran yerde `await` edilmelidir.
   */
  const NOTE_SEP2 = String.fromCharCode(10, 10);
  async function withShellNote(chat, history) {
    await shellInfo();                       // ana süreçten sözleşmeyi bir kez çeker
    // Sohbet modunda yetenek notu sistem notuna EKLENİR (ajan modunda aynı
    // not görev metnine girer; iki yol tek kaynaktan beslenir).
    const note = [shellNote(chat), capNoteFor(chat)].filter(Boolean).join(NOTE_SEP2);
    if (!note) return history;               // ajan modu ya da erişilemeyen ana süreç
    if (history.some((m) => m.role === 'system')) return history;
    return [{ role: 'system', content: note }, ...history];
  }

  function taskNotes(chat) {
    if (!chat || chat.mode !== 'agent') return '';
    const notes = [];
    notes.push(recallNote(chat));
    // Terminal olayı varsa görev metnine de konur: tur, kullanıcı yeni mesaj
    // yazmadan da olayın farkında olur ve önceki işine bakarak devam eder.
    notes.push(procEventNote(chat));
    // Alt ajan notu (subagents.js taskNote): kullanıcı açıkça istediyse modele
    // devretmeyi hatırlatır, istemediyse net yasak koyar; istek yoksa not
    // EKLENMEZ (devir otomatik dürtülmez). Yerel coder döngüsü `subagents`
    // aracını tam da bu bayrakla (allow_subagents) sunar.
    if (window.RemonaSubagents && window.RemonaSubagents.taskNote) {
      notes.push(window.RemonaSubagents.taskNote(chat));
    }
    return notes.filter(Boolean).join('\n\n');
  }

  // recallNote — aynı projedeki DİĞER sohbetlerden bağlama. Aktif sohbetin
  // geçmişi zaten modelde; soru burada "önceki sohbette bunu nasıl çözdüm?"
  // olduğunda cevap proje içindeki diğer sohbetlerde aranır. Kapsam YALNIZCA
  // proje kimliği (yoksa çalışma alanı yolu) üzerinden: başka projeye karışmaz,
  // alt ajan sohbetleri kapsam dışıdır.
  //
  // Bu not görev metninin başına konur; model "bunu zaten yaptım" diyerek
  // aynı işi tekrarlamaz, gerekiyorsa doğru sohbeti açıp derinleşir.
  function recallNote(chat) {
    if (!chat || chat.mode !== 'agent' || !window.RemonaRecall) return '';
    try {
      // exclude: AKTİF sohbet hatırlatmaya girmez — kendi geçmişi modelde zaten
      // var; girseydi aynı içerik göreve ikinci kez kopyalanır ve tur ortasında
      // (kısmi yanıt oluşurken) not DEĞİŞİR, yeniden denemelerde görev metni
      // kararsız kalırdı.
      const opts = { projectId: chat.projectId || '', workspace: chat.workspace || '', exclude: chat.id };
      // Sorgu: son kullanıcı sorusu. Boşsa recall kronolojik özet verir
      // ("bu projede ne yapılmış?").
      const query = lastUserText(chat) || '';
      const { text } = window.RemonaRecall.buildBlock(state.chats, query, opts);
      const hint = window.RemonaRecall.hint(state.chats, opts);
      return [text, hint].filter(Boolean).join('\n\n');
    } catch {
      return ''; // hatırlama katmanı asla turu bozamaz
    }
  }

  // ── terminal süreç takibi (procwatch) ────────────────────────────────────
  // İzlenen süreçten kural tuttuğunda main bir olay yayar; olay bağlı sohbetin
  // kuyruğuna konur. Tur BİTTİĞİNDE kuyruktaki olay notu sohbete mesaj olarak
  // gönderilir → model önceki işi + yeni olayı görüp kendiliğinden devam eder.
  //
  // Neden kuyruk: tur sürerken mesaj gönderilemez (isChatBusy). Olay kuyruğa
  // girer, tur bitince pumpQueue üzerinden gider — tıpkı kullanıcının Enter'la
  // yazdığı takip mesajı gibi. Böylece akış yarısı bozulmaz.
  function procEventNote(chat) {
    if (!chat || chat.mode !== 'agent' || !window.RemonaProcWatch) return '';
    const list = state.procEvents[chat.id];
    if (!list || !list.length) return '';
    try {
      return window.RemonaProcWatch.formatBlock(list);
    } catch {
      return '';
    }
  }

  // procContinue — terminal olayini HEDEF SOHBETE gonderir. Sohbet meşgulse
  // olay kaybolmaz: takip kuyruguna konur, tur bitince pumpQueue ile gider.
  //
  // Neden sendMessage(chatId) degil: sendMessage her zaman AKTIF sohbete gonderir.
  // Arka plandaki bir sunucu hatasi, kullanicinin o an baktigi baska sohbete
  // enjekte edilmemeli — sohbet kimligi burada korunur.
  function procContinue(chatId) {
    const chat = state.chats.find((c) => c.id === chatId);
    if (!chat || chat.mode !== 'agent') return;
    const list = state.procEvents[chatId];
    if (!list || !list.length) return;

    if (isChatBusy(chatId)) {
      // Tur suruyor: notu olusturup kuyruga al, kuyruk modulu tur bitince
      // gonderecek. Her olay AYRI girdi olur: "proc girdisi var" diye yeni
      // olayi atan bir sabitleme, arka arkaya gelen ikinci hatayi (orn.
      // panic) sessizce yutuyordu.
      const queued = procEventNote(chat);
      if (queued) {
        queueAdd(chatId, queued, { kind: 'proc' });
        delete state.procEvents[chatId];
        renderQueueStrip();
      }
      return;
    }
    if (!providerOf(viewOf())) {
      // Koyrugu bosaltip birakma: saglayici yoksa not kaybolur. Kuyrukta kalir,
      // kullanici saglayici baglayinca pumpQueue ile gonderilir.
      return;
    }
    // Notu TEMIZLEMEDEN ONCE uret: once silersek liste bosalir ve not hep bos
    // doner (olay sessizce kaybolur).
    const text = procEventNote(chat);
    delete state.procEvents[chatId];
    if (!text) return;
    procSend(chat, text);
  }

  // procSend — sohbeti kimligiyle gonderir. Aktif sohbet DEGILSE gorunumu
  // ziplatmayiz: mesaj hedef sohbete yazilir, sonra eski gorunume donulur.
  // (Arka plandaki bir sunucu hatasi yuzunden kullaniciya sohbet degissin
  // demek yanlis olur.)
  function procSend(chat, text) {
    const cur = activeChat();
    if (cur && cur.id === chat.id) {
      sendMessage(text);
      return;
    }
    const restore = cur ? cur.id : null;
    try {
      const c = state.chats.find((x) => x.id === chat.id);
      if (c) {
        state.activeId = c.id;
        state.config.activeScreen = c.mode;
        sendMessage(text);
      }
    } finally {
      // Kullaniciya geri don: hedef sohbete yazdik, gorunum degismesin.
      if (restore) {
        state.activeId = restore;
        updateScreenUI();
        renderChat({ jump: true });
      }
    }
  }

  function pushProcEvents(ev) {
    // Olay yalniz BAGLI sohbetleri uyandirir; chatIds bossa (kural atanmis
    // kayit) kimse uyanmaz.
    const ids = Array.isArray(ev && ev.chatIds) ? ev.chatIds : [];
    for (const id of ids) {
      const chat = state.chats.find((c) => c.id === id);
      if (!chat || chat.mode !== 'agent') continue;
      const list = state.procEvents[id] || (state.procEvents[id] = []);
      list.push({
        label: String(ev.label || 'terminal'),
        kind: String(ev.type || 'output'),
        level: ev.level === 'warn' ? 'warn' : 'error',
        excerpt: String(ev.snippet || ev.note || (ev.code != null ? 'çıkış kodu ' + ev.code : '')),
        repeat: Number(ev.repeat) || 1,
        ts: Number(ev.ts) || Date.now(),
      });
      if (list.length > 20) list.shift();
      // Sohbet su an bossa hemen surdur; meşgulse kuyruga bekler.
      setTimeout(() => procContinue(id), 0);
    }
  }

  // ── Terminal takibi paneli (Ayarlar) ────────────────────────────────────
  function renderProcList(list) {
    const box = $('#procList');
    const empty = $('#procEmpty');
    if (!box) return;
    const rows = Array.isArray(list) ? list : [];
    if (empty) empty.hidden = rows.length > 0;
    box.innerHTML = rows.map((p) => {
      const running = p.status === 'running';
      const ex = p.exitCode != null ? ' · çıkış kodu ' + p.exitCode : '';
      const hits = (p.matched || []).length;
      // Durum metnini DEĞİŞKENDE kur: şablon içinde tek tırnaklı dizeye
      // interpolasyon gömmek geçersizdir (yalnız backtick dizelerinde çalışır).
      const statusText = running ? ' · çalışıyor (PID ' + String(p.pid || '?') + ')' : ' · durdu';
      const toggleTitle = running ? 'Durdur' : 'Yeniden başlat';
      const toggleIcon = running ? 'stop' : 'refresh';
      return `<div class="cmd-item" data-proc="${esc(p.id)}" title="${esc(p.command)}">
        <div class="cmd-main">
          <div class="cmd-title">${esc(p.label || p.command)}<span class="dim">${esc(statusText)}</span></div>
          <div class="cmd-desc">${esc(p.command)}${ex}${hits ? ' · ' + hits + ' kural tetiklendi' : ''}</div>
        </div>
        <div class="cmd-actions">
          <button class="icon-btn" data-proc-toggle="${esc(p.id)}" title="${esc(toggleTitle)}" aria-label="${esc(toggleTitle)}">${ICON(toggleIcon, 13)}</button>
          <button class="icon-btn" data-proc-del="${esc(p.id)}" title="Kaydı sil" aria-label="Kaydı sil">${ICON('trash', 13)}</button>
        </div>
      </div>`;
    }).join('');
  }

  async function loadProcList() {
    if (!window.remona.procList) return;
    try {
      renderProcList(await window.remona.procList());
    } catch { /* panel kapalıyken sorun değil */ }
  }

  function wireProcPanel() {
    if (!window.remona.procList) return;
    const add = $('#btnProcAdd');
    if (add) {
      add.onclick = async () => {
        const cmd = String(($('#inProcCmd') || {}).value || '').trim();
        const label = String(($('#inProcLabel') || {}).value || '').trim();
        if (!cmd) { toast('Komut boş', 'err'); return; }
        const chat = activeChat();
        // Varsayılan kurallar: tipik hata kalıpları + süreç çıkışı. Kullanıcı
        // sonra Ayarlar'dan daraltabilir; sohbeti uyandırmak pahalı olduğu için
        // liste bilinçli olarak kısa tutulur.
        const rules = [
          { type: 'error', pattern: '(error|exception|failed|fatal|panic|EADDRINUSE|Cannot find module)', note: 'terminalde hata çıktı' },
          { type: 'exit', pattern: '', note: 'süreç bitti' },
        ].map((r, i) => ({ id: 'r' + i, ...r }));
        const res = await window.remona.procStart(uid(), {
          command: cmd,
          label: label || cmd.slice(0, 60),
          cwd: resolveWorkspace(chat),
          chatIds: chat ? [chat.id] : [],
          rules,
        });
        if (!res || !res.ok) toast((res && res.error) || 'Süreç başlatılamadı', 'err');
        else {
          toast('İzleniyor: ' + (label || cmd));
          const ci = $('#inProcCmd'); if (ci) ci.value = '';
        }
        await loadProcList();
      };
    }
    // Liste içi düğmeler (olay delegasyonu — liste her render'da yeniden çizilir).
    const box = $('#procList');
    if (box) {
      box.onclick = async (e) => {
        const del = e.target.closest && e.target.closest('[data-proc-del]');
        const tog = e.target.closest && e.target.closest('[data-proc-toggle]');
        if (del) await window.remona.procRemove(del.getAttribute('data-proc-del'));
        else if (tog) {
          const id = tog.getAttribute('data-proc-toggle');
          const p = (await window.remona.procList()) || [];
          const cur = p.find((x) => x.id === id);
          if (cur && cur.status === 'running') await window.remona.procStop(id);
          else await window.remona.procStart(id, {});
        }
        await loadProcList();
      };
    }
    loadProcList();
  }

  // Alt ajan devri yalnız kullanıcı açıkça isterse etkindir: istekte bu bayrak
  // gider (allow_subagents) ve yerel coder döngüsü `subagents` aracını yalnız
  // bu durumda sunar. Sentez turunda (alt ajan raporundan sonra) devir
  // KİLİTLİDİR — döngü olmaz; alt ajan sohbetleri de devredemez.
  function allowSubagents(chat) {
    if (!chat || chat.mode !== 'agent') return false;
    if (window.RemonaSubagents && window.RemonaSubagents.isSubChat && window.RemonaSubagents.isSubChat(chat)) return false;
    if ((chat.subResultRounds || 0) >= 1) return false;
    return !!(window.RemonaSubagents && window.RemonaSubagents.wantsSubagents(chat));
  }

  function friendlyError(e) {
    const m = (e && e.message) || String(e);
    if (/Failed to fetch|NetworkError|ECONNREFUSED/i.test(m)) {
      return 'Köprüye ulaşılamıyor — adres çalışıyor mu? (' + m + ')';
    }
    if (/outside the server-configured agent workspace/i.test(m)) {
      return 'Seçilen klasör, köprünün sabitlediği çalışma alanı kökünün dışında. Köprüyü sabit kök olmadan (--agent-workspace bayrağı olmadan) ya da --agent-allow-outside ile başlatın.';
    }
    if (/workspace is required/i.test(m)) {
      return 'Çalışma alanı seçilmedi — coder görevi için bir klasör gerekli (üstteki klasör düğmesi).';
    }
    if (/workspace .*(is not usable|is not a directory)/i.test(m)) {
      return 'Seçilen çalışma alanı kullanılamıyor (klasör yok ya da erişilemiyor).';
    }
    return m;
  }

  function lastUserText(chat) {
    for (let i = chat.messages.length - 1; i >= 0; i--) {
      // İçerik parça dizisi olabilir (görselli tur): contentText dizi→metin
      // indirger — ham döndürmek görev metnine "[object Object]" yazdırırdı.
      if (chat.messages[i].role === 'user') return contentText(chat.messages[i].content);
    }
    return '';
  }

  function clipOutput(s) {
    const max = 20000;
    return s.length > max ? s.slice(0, max) + '\n… (kısaltıldı)' : s;
  }

  // appendPart: mesajın zaman çizelgesine sıralı parça ekler. Düşünce
  // parçaları BİRLEŞTİRİLMEZ — her düşünce bloğu, modelin ürettiği sırada ve
  // yerli yerinde (metin/araç adımlarıyla iç içe) görünür. Ardışık aynı tür
  // parçalar tek parçada devam eder; farklı türe geçiş yeni parça açar.
  function appendPart(msg, kind, text) {
    if (!text) return;
    if (!Array.isArray(msg.timeline)) msg.timeline = [];
    const last = msg.timeline[msg.timeline.length - 1];
    if (last && last.kind === kind) {
      last.text = (last.text || '') + text;
      return;
    }
    const part = { kind, text };
    // Yeni düşünce bloğu akış boyunca açık kalır (autoOpen); tur bitince
    // kapanır. Aksi hâlde sonraki parça başlar başlamaz katlanıp okuma
    // noktasını kaydırıyordu (bkz. collapseLiveReasoning).
    if (kind === 'reasoning') {
      part.autoOpen = true;
      part.startedAt = Date.now(); // satırda "N sn" süresi için (reMona gibi)
    }
    msg.timeline.push(part);
  }

  // Süreyi kısa Türkçe metne çevirir: 3 sn · 1 dk 20 sn.
  function fmtSecs(ms) {
    const s = Math.max(1, Math.round(ms / 1000));
    if (s < 60) return s + ' sn';
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r ? m + ' dk ' + r + ' sn' : m + ' dk';
  }

  // Düşünce bloğu bitti: akış sırasında açılan blok kapanır (kullanıcı elle
  // açtıysa uiOpen korunur) ve süre bir kez sabitlenir.
  function collapseReasoningPart(p) {
    if (!p || p.kind !== 'reasoning') return;
    if (p.autoOpen) p.autoOpen = false;
    if (p.startedAt && p.durationMs === undefined) p.durationMs = Math.max(1000, Date.now() - p.startedAt);
  }

  // Tur bitince: kalan tüm açık düşünce bloklarını kapat (düşünce → metin/araç
  // geçişinde blok zaten kapanır; bu, tur sonu için güvenlik ağıdır).
  function collapseLiveReasoning(msg) {
    if (!msg || !Array.isArray(msg.timeline)) return;
    msg.timeline.forEach(collapseReasoningPart);
  }

  function stopStream() {
    const chat = activeChat();
    if (!chat) return;
    requestStop(chat.id); // akış + olası yeniden deneme döngüsü
    // Ana sohbet durdurulunca çalışan alt ajanlar da durur.
    if (window.RemonaSubagents) window.RemonaSubagents.stopAll(chat.id);
  }

  // Köprü koptuğunda TÜM sohbetlerin aktif akışları durur (askıda spinner
  // kalmaz); her mesaj o ana kadarki içeriğiyle "durdu" olarak işaretlenir.
  // Sohbeti diske indir: ad, başlıktan üretilir; sonuç kullanıcıya bildirilir.
  async function exportChat(chat) {
    if (!chat) return;
    const name = (chat.title || 'sohbet').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) + '.json';
    const r = await window.remona.exportChat(JSON.stringify(chat, null, 2), name);
    if (r && r.ok) toast('Sohbet kaydedildi: ' + r.path, 'ok');
    else if (r && !r.canceled) toast('Kaydedilemedi: ' + (r.error || 'bilinmeyen hata'), 'err');
  }

  // Markdown dışa aktarım: JSON yapısı değil, okunabilir arşiv (araç adımları
  // kısa bloklar hâlinde; düşünce blokları dahil edilmez).
  function chatMarkdown(chat) {
    const out = ['# ' + (chat.title || 'Sohbet'), ''];
    out.push('_' + new Date(chat.createdAt || Date.now()).toLocaleString('tr-TR') +
      ' · ' + (chat.mode === 'agent' ? 'Coder' : 'Sohbet') + '_', '');
    for (const m of chat.messages) {
      if (m.role === 'user') {
        const text = contentText(m.content);
        const atts = Array.isArray(m.attachments) ? m.attachments : [];
        const attLine = atts.length ? atts.map((a) => `[görsel: ${a.name}]`).join(' ') : '';
        out.push('## Kullanıcı', '', [text, attLine].filter(Boolean).join('\n\n'), '');
        continue;
      }
      out.push('## Asistan', '');
      const parts = Array.isArray(m.timeline) ? m.timeline.filter((p) => p.kind !== 'reasoning') : [];
      let wrote = false;
      for (const p of parts) {
        if (p.kind === 'text' && (p.text || '').trim()) {
          out.push(p.text, '');
          wrote = true;
        } else if (p.kind === 'tool') {
          wrote = true;
          out.push(`**Araç: ${p.name}** — \`${(argsSummary(p.args) || '').slice(0, 200)}\``, '');
          if (p.output) out.push('```', String(p.output).slice(0, 4000), '```', '');
        }
      }
      if (!wrote && m.content) out.push(String(m.content), '');
    }
    return out.join('\n');
  }

  // openTrajectory — "Model gidişatını görüntüle": sohbetin tur tur izi
  // (mod · sebep · adım · araç · süre, araç sırası ve yanıt özeti). Veri mesaj
  // kayıtlarından türetilir — ayrı bir izleme katmanı yoktur; salt okunur
  // görünüm dosya modalında açılır.
  function openTrajectory(chat) {
    if (!chat) return;
    const lines = ['# Model gidişatı — ' + (chat.title || 'Sohbet'), ''];
    const hit = window.RemonaStats ? window.RemonaStats.cacheHitRate(chat.usageLog || []) : null;
    if (hit) {
      lines.push('Ölçülen tur: ' + hit.samples + ' · ortalama önbellek isabeti: %' + (Math.round(hit.rate * 10) / 10).toFixed(1).replace('.', ','));
      lines.push('');
    }
    let turn = 0;
    for (const m of chat.messages || []) {
      if (m.role !== 'assistant') continue;
      turn++;
      const ag = (m.meta && m.meta.agent) || null;
      const head = [];
      if (ag) {
        head.push(PERM_MODES[ag.mode] ? PERM_MODES[ag.mode].label : (ag.mode || '—'));
        if (ag.reason) head.push(String(ag.reason));
        if (typeof ag.steps === 'number') head.push(ag.steps + ' adım');
        if (typeof ag.tool_calls === 'number') head.push(ag.tool_calls + ' araç');
        if (ag.duration_ms) head.push(fmtSecs(ag.duration_ms));
      } else {
        head.push('sohbet turu');
      }
      const u = (m.meta && m.meta.usage) || null;
      if (u && (u.prompt_tokens || u.completion_tokens)) {
        const reasoning = (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens)
          || u.reasoning_tokens || 0;
        const reTxt = reasoning ? ' (düşünme ' + reasoning + ')' : '';
        head.push('girdi ' + (u.prompt_tokens || 0) + ' · çıktı ' + (u.completion_tokens || 0) + reTxt);
      }
      const c = (m.meta && m.meta.cost) || null;
      if (c && c.priced !== false && Number.isFinite(Number(c.usd))) {
        head.push('maliyet ' + (window.RemonaUsd ? window.RemonaUsd.usdFixed(c.usd) : '$' + Number(c.usd).toFixed(4))
          + (c.tokens && c.tokens.total ? ' · ' + c.tokens.total + ' token' : ''));
      } else if (c && c.tokens && c.tokens.total) {
        head.push('token ' + c.tokens.total + ' (fiyatsız model)');
      }
      lines.push('## Tur ' + turn + ' — ' + head.join(' · '));
      // Araç sırası: ardışık aynı adlar ×N olarak toplanır (okunur kalsın).
      const seq = [];
      for (const t of (m.timeline || []).filter((x) => x.kind === 'tool')) {
        const last = seq[seq.length - 1];
        if (last && last.name === t.name) { last.n++; continue; }
        seq.push({ name: t.name, n: 1, arg: argsSummary(t.args) });
      }
      for (const s of seq) lines.push('- araç: ' + s.name + (s.n > 1 ? ' ×' + s.n : '') + (s.arg ? ' — ' + String(s.arg).slice(0, 120) : ''));
      const text = ((m.timeline || []).filter((x) => x.kind === 'text').map((x) => x.text).join('\n').trim()) || String(m.content || '').trim();
      if (text) lines.push('- yanıt: ' + text.replace(/\s+/g, ' ').slice(0, 160));
      lines.push('');
    }
    if (!turn) lines.push('Bu sohbette henüz asistan turu yok.');
    openFileModal('Model gidişatı', lines.join('\n'));
  }

  async function exportChatMd(chat) {    if (!chat) return;
    const name = (chat.title || 'sohbet').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) + '.md';
    const r = await window.remona.exportChat(chatMarkdown(chat), name, 'md');
    if (r && r.ok) toast('Markdown kaydedildi: ' + r.path, 'ok');
    else if (r && !r.canceled) toast('Kaydedilemedi: ' + (r.error || 'bilinmeyen hata'), 'err');
  }

  // SVG elementlerinde `hidden` PROPERTY'si yoktur (HTMLElement'e özgüdür):
  // `.hidden = x` yalnız JS'te bir alan açar, `hidden` attribute'unu kaldırmaz
  // ve ikon hiç görünmez. Bu yüzden attribute ile aç/kapa yapılır.
  function setSvgHidden(el, on) {
    if (!el) return;
    if (on) el.setAttribute('hidden', '');
    else el.removeAttribute('hidden');
  }

  // composerPlaceholder — bestenin yer tutucusunun TEK kaynağı. İki ayrı yol
  // (ekran değişimi + gönder/durdur düğmesi) metni kendi başına yazdığında
  // koşu sürerken ekran değiştirmek kuyruk ipucunu boştaki metne döndürüyordu.
  // Koşu durumu çağıranın bildiği bir şeydir; burada yeniden sorulmaz.
  function composerPlaceholder(view, busy) {
    if (busy) return 'Koşu sürüyor — yazdığınız mesaj kuyruğa alınır (Enter) ya da koşuya iletilir';
    return view && view.mode === 'agent'
      ? 'Görevi yaz…   (@ bağlam · / komutlar)'
      : 'reMona\'ya bir şey sor…   (@ bağlam · / komutlar · $ beceriler)';
  }

  // setComposerPlaceholder — yer tutucuyu YAZAN tek yol. Değişimde yüksekliği
  // de yeniler: yer tutucu `input` olayı üretmez, autoGrow çağrılmazsa ayrılan
  // yükseklik eski (tek satır) kalır ve uzun kuyruk ipucu kırpılır.
  function setComposerPlaceholder(view, busy) {
    const inp = $('#input');
    if (!inp) return;
    const next = composerPlaceholder(view, busy);
    if (inp.placeholder === next) return;
    inp.placeholder = next;
    autoGrow();
  }

  function updateSendButton() {
    const cur = activeChat();
    const busy = !!(cur && isChatBusy(cur.id));
    // Koşu sürerken besteci ne yapacağını söyler (reMona: "Keep typing to queue
    // follow-up changes") — kuyruğa alınacağı yazılıdır, sonra moda döner.
    setComposerPlaceholder(cur || state.draft, busy);
    setSvgHidden($('#sendIcon'), busy);
    setSvgHidden($('#stopIcon'), !busy);
    $('#btnSend').classList.toggle('stop', busy);
    const sendLbl = busy ? 'Durdur (web sohbeti de durur)' : 'Gönder';
    $('#btnSend').title = sendLbl;
    $('#btnSend').setAttribute('aria-label', sendLbl);
    renderQueueStrip();
    updateCtxUsage();
  }

  // ── bağlam pencereleri (composer halkası + panel) ─────────────────────
  //
  // Halka kullanım oranını gösterir: ölçülen son tur (usage) varsa gerçek
  // girdi bütçesi, yoksa karakter sayımından ~4 karakter/token tahmini.
  // Tıklayınca "Bağlam pencereleri" paneli açılır: toplam + kategori kırılımı
  // (mesajlar, sistem araçları, MCP, beceriler, sistem istemi, meta bağlam) +
  // ortalama önbellek isabeti. Kategoriler İSTEMCİNİN gönderdiği parçalardan
  // gelir (agent:ctxParts + sohbet); bilinmeyen satır uydurulmaz, "—" kalır.
  let ctxUsageTimer = null;
  const RING_C = 2 * Math.PI * 7.6; // halka çevresi (viewBox 20, r=7.6)

  function scheduleCtxUsage() {
    if (ctxUsageTimer) clearTimeout(ctxUsageTimer);
    ctxUsageTimer = setTimeout(updateCtxUsage, 350);
  }

  // ctxLastUsage — sohbetin ölçülen son usage'ı (chat logu ya da meta.usage).
  function ctxLastUsage(chat) {
    if (!chat) return null;
    const log = Array.isArray(chat.usageLog) ? chat.usageLog : [];
    for (let i = log.length - 1; i >= 0; i--) {
      const u = log[i];
      if (u && window.RemonaStats && window.RemonaStats.usagePrompt(u) > 0) return u;
    }
    const msgs = Array.isArray(chat.messages) ? chat.messages : [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const u = msgs[i] && msgs[i].meta && msgs[i].meta.usage;
      if (u && window.RemonaStats && window.RemonaStats.usagePrompt(u) > 0) return u;
    }
    return null;
  }

  function pendTextChars(chat) {
    let n = 0;
    for (const a of pendOf(chat)) {
      if (a && a.kind === 'text' && Number(a.size) > 0) n += Number(a.size);
    }
    return n;
  }

  // ── Açılış kurtarması: çizelgeyi koşu defterinden yeniden kur ─────────────
  //
  // `recoverInterrupted` turu "kesildi" işaretler, ama çizelgenin son hâli
  // yalnız renderer'ın SON kaydettiği âna kadardır: kayıt 500 ms geciktirilir
  // ve çökme anına kadar üretilen parçalar kayıtta olmayabilir. Ana süreç her
  // olayı koşu defterine yazdığı için çizelge `reduce` ile AYNEN kurulur —
  // canlı yol ve kurtarma TEK uygulamadır, ayrı bir çizelge kurucu yoktur.
  //
  // Yalnız BİTMEMİŞ koşular kurtarılır (`meta.agent` nesne değilse `done`
  // gelmemiştir). Defter yoksa/prune edilmişse sessizce atlanır.
  async function restoreInterruptedFromLedger() {
    const jobs = [];
    for (const c of state.chats) {
      if (!c || !c.messages || !c.messages.length) continue;
      if (window.RemonaSubagents && window.RemonaSubagents.isSubChat
        && window.RemonaSubagents.isSubChat(c)) continue;
      if (state.streams && state.streams[c.id]) continue; // bu süreçte hâlâ koşuyor
      const last = c.messages[c.messages.length - 1];
      if (!last || last.role !== 'assistant' || !last.meta) continue;
      const meta = last.meta;
      if (meta.ledgerRestored) continue;
      if (typeof meta.runId !== 'string' || !meta.runId) continue;
      if (meta.agent && typeof meta.agent === 'object') continue; // koşu bitti
      const ws = String(meta.runWs || c.workspace || '');
      if (!ws) continue;
      jobs.push({ chat: c, msg: last, meta, ws });
    }
    let n = 0;
    for (const job of jobs) {
      const provider = providerOf(job.chat);
      if (!provider) continue;
      const q = '?workspace=' + encodeURIComponent(job.ws)
        + '&chat_id=' + encodeURIComponent(job.chat.id)
        + '&run_id=' + encodeURIComponent(job.meta.runId);
      // Ağ geçidi açılışta henüz dinlemiyor olabilir: kısa artan beklemelerle
      // üç kez denenir. Yanıt GELDİYSE (404 dahil) yeniden denenmez — defter
      // yok/prune edilmiş demektir ve kesinti işareti kullanıcıya yeter.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const res = await pFetch(provider, '/v1/agent/events' + q, { method: 'GET' }, 8000);
          if (res && res.ok) body = await res.json();
          break;
        } catch {
          await new Promise((r) => { setTimeout(r, 1500 * (attempt + 1)); });
        }
      }
      if (!body) continue;
      const parts = body && Array.isArray(body.parts) ? body.parts : null;
      if (!parts || !parts.length) continue;
      job.msg.timeline = parts;
      // C01 — kabul ölçütleri de defterden gelir: kart yenilemeden sonra da
      // aynı küme/onay görünür (canlı yol ile ayrışmaz).
      const rmeta = body.meta && typeof body.meta === 'object' ? body.meta : {};
      if (rmeta.criteria) job.meta.criteria = rmeta.criteria;
      if (rmeta.criteriaApproval) job.meta.criteriaApproval = rmeta.criteriaApproval;
      // C04 — hedef çözümleyici kapsam/kanıtı defterden kurulan kartta da bulur.
      if (rmeta.criteriaScope) job.meta.criteriaScope = rmeta.criteriaScope;
      if (Array.isArray(rmeta.criteriaEvidence)) job.meta.criteriaEvidence = rmeta.criteriaEvidence;
      job.meta.ledgerRestored = {
        at: Date.now(),
        parts: parts.length,
        events: Number(body.events) || 0,
      };
      // Not tur bitişinde temizlenmez: bu bir SON DURUM bilgisidir, canlı akış
      // işareti değil — kullanıcı çizelgenin nereden geldiğini görmeli.
      job.meta.note = 'çizelge koşu defterinden yeniden kuruldu ('
        + parts.length + ' parça)';
      job.chat.updatedAt = Date.now();
      n += 1;
    }
    if (n) {
      persist();
      renderChatList();
      renderChat();
    }
    return n;
  }

  function updateCtxUsage() {
    const btn = $('#btnCtx');
    if (!btn) return;
    const chat = activeChat() || state.draft;
    if (!chat) { btn.hidden = true; return; }
    const draft = ($('#input') || {}).value || '';
    const extraChars = pendTextChars(chat);
    const est = window.RemonaStats
      ? window.RemonaStats.estimateContextTokens(chat.messages || [], draft + (extraChars ? 'x'.repeat(extraChars) : ''))
      : { total: 0, measured: false };
    const lastU = ctxLastUsage(chat);
    const measuredTokens = lastU && window.RemonaStats ? window.RemonaStats.usagePrompt(lastU) : 0;
    const draftTokens = Math.ceil((draft.length + extraChars) / 4);
    const total = measuredTokens > 0 ? measuredTokens + draftTokens : est.total;
    if (!total) { btn.hidden = true; return; }
    const mid = pickModel(chat);
    const m = state.models.find((x) => x.id === mid);
    const ctx = (m && Number(m.ctx)) || 0;
    const pct = ctx ? Math.min(100, (total * 100) / ctx) : 0;
    btn.hidden = false;
    btn.dataset.level = pct >= 95 ? 'high' : (pct >= 80 ? 'warn' : 'ok');
    const fill = btn.querySelector('.ctx-fill');
    if (fill) {
      const frac = ctx ? Math.min(1, total / ctx) : 0;
      fill.setAttribute('stroke-dasharray', String(RING_C));
      fill.setAttribute('stroke-dashoffset', String(RING_C * (1 - frac)));
    }
    const pctEl = $('#ctxPct');
    if (pctEl) pctEl.textContent = ctx ? '%' + Math.round(pct) : '';
    const fmtTok = window.RemonaStats ? window.RemonaStats.fmtTok : String;
    const parts = [fmtTok(total)];
    if (ctx) parts.push('/ ' + fmtTok(ctx) + ' (%' + (Math.round(pct * 10) / 10).toFixed(1).replace('.', ',') + ')');
    btn.title = 'Bağlam pencereleri — ' + parts.join(' ') +
      (measuredTokens > 0 ? ' · sunucunun son tur ölçümü' : ' · karakter tahmini (~4 karakter/token)');
    // Panel açıkken canlı tazelenir (koşu sürerken sayaç değişir).
    if (!$('#ctxPop').hidden) renderCtxPop();
  }

  // ── panel: toplam + kategori kırılımı + önbellek isabeti ──
  async function ctxPartsFor(chat) {
    const provider = providerOf(chat);
    const mid = pickModel(chat);
    const m = state.models.find((x) => x.id === mid);
    const ws = resolveWorkspace(chat);
    const mode = permOf(chat);
    let ip = null;
    if (window.remona && window.remona.agentCtxParts) {
      try {
        ip = await window.remona.agentCtxParts({
          mode: chat.mode === 'agent' ? mode : 'chat',
          workspace: ws,
          model: m ? (m.raw || m.id) : '',
          provider: provider ? (provider.label || provider.id) : '',
          baseUrl: provider ? provider.baseUrl : '',
        });
      } catch { ip = null; }
    }
    // Mesajlar: sohbet gövdesi (görsel veri URL'leri sayılmaz — token
    // sayımı metinden yapılır).
    let msgChars = 0;
    for (const msg of chat.messages || []) {
      const c = msg && msg.content;
      if (typeof c === 'string') msgChars += c.length;
      else if (Array.isArray(c)) for (const p of c) { if (p && typeof p === 'object') msgChars += String(p.text || '').length; }
    }
    msgChars += String(($('#input') || {}).value || '').length + pendTextChars(chat);
    // Meta bağlam: hedef notu + geri çağırma notu + (ana süreçten) git
    // fotoğrafı ve proje belleği (.remona/memory.md).
    let metaChars = (ip && Number(ip.meta)) || 0;
    if (ip && Number(ip.memory)) metaChars += Number(ip.memory);
    if (chat.goal) metaChars += String(chat.goal).length + 24;
    { const capText = capNoteFor(chat); if (capText) metaChars += capText.length; }
    try {
      const note = chat.mode === 'agent' ? recallNote(chat) : '';
      if (note) metaChars += note.length;
    } catch { /* not kritik */ }
    return {
      messages: msgChars,
      tools: ip ? ip.tools : null,
      mcp: ip ? ip.mcp : null,
      skills: ip ? (Number(ip.skills) || 0) : null,
      system: ip ? ip.system : null,
      meta: metaChars,
    };
  }

  // ── D12 · bağlam seçimi (çıkar / sabitle) ──────────────────────────────
  //
  // Öğeler ajanın `context_selection` olayından gelir (yol, tür, gerekçe,
  // token). Bekleyen metin ekleri henüz koşuya girmeden yerel öğe olarak
  // listelenir. Seçim SOHBETLE yaşar (`chat.contextSelection`) ve mevcut
  // sohbet deposuna yazılır — ayrı bir depo açılmaz. Panel düğmeleri native
  // `button`dur: Tab ile gezilir, Enter/Space basar; durum yalnız renkle
  // değil "sabit" / "çıkarıldı" METNİYLE de yazılır.
  const CTX_REASON_TEXT = {
    user_selected: 'Kullanıcı bu dosyayı bağlama ekledi',
    user_attachment: 'Kullanıcı bu ek dosyayı iliştirdi',
    selected_text: 'Kullanıcının seçtiği metin',
    symbol_definition: 'Görevde geçen simgenin tanımı',
    related_file: 'Görevle ilişkili bulundu',
    task_text: 'Görev metninden alındı',
    project_instructions: 'Proje talimatları (AGENTS.md)',
    project_memory: 'Proje hafızası (.remona/memory.md)',
    pinned: 'Kullanıcı bu öğeyi sabitledi',
    unknown: 'Bağlama eklendi (gerekçe kaydı yok)',
  };
  const ctxTr = (s) => (window.RemonaI18N && window.RemonaI18N.t ? window.RemonaI18N.t(String(s)) : String(s));
  const ctxNormKey = (s) => String(s == null ? '' : s).replace(/\\/g, '/').replace(/^\.\//, '').replace(/:\d+(?:-\d+)?$/, '').toLowerCase();
  const ctxKeyMatch = (a, b) => {
    const ka = ctxNormKey(a);
    const kb = ctxNormKey(b);
    if (!ka || !kb) return false;
    if (ka === kb) return true;
    const ba = ka.slice(ka.lastIndexOf('/') + 1);
    const bb = kb.slice(kb.lastIndexOf('/') + 1);
    return ba === bb && (!ka.includes('/') || !kb.includes('/'));
  };
  function ctxSelOf(chat) {
    const raw = chat && chat.contextSelection && typeof chat.contextSelection === 'object' ? chat.contextSelection : {};
    const uniq = (list) => {
      const out = [];
      const seen = new Set();
      for (const k of Array.isArray(list) ? list : []) {
        const s = String(k == null ? '' : k).trim();
        if (!s || seen.has(ctxNormKey(s))) continue;
        seen.add(ctxNormKey(s));
        out.push(s);
      }
      return out;
    };
    return { excluded: uniq(raw.excluded), pinned: uniq(raw.pinned) };
  }
  // Son koşunun öğe listesi + bekleyen metin ekleri; seçim bayrakları
  // sohbetin GÜNCEL kaydından yeniden hesaplanır (panel bayat göstermez).
  function ctxItemsOf(chat) {
    const sel = ctxSelOf(chat);
    let items = [];
    const msgs = chat && Array.isArray(chat.messages) ? chat.messages : [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const ev = msgs[i] && msgs[i].meta && msgs[i].meta.contextSelection;
      if (ev && Array.isArray(ev.items) && ev.items.length) { items = ev.items.slice(); break; }
    }
    const out = [];
    const seen = new Set();
    const push = (it) => {
      const key = String(it && (it.id || it.path || it.name) || '');
      if (!key || seen.has(ctxNormKey(key))) return;
      seen.add(ctxNormKey(key));
      out.push(it);
    };
    for (const it of items) push(it);
    for (const a of pendOf(chat)) {
      if (!a || a.kind !== 'text' || !a.name) continue;
      if (out.some((x) => ctxKeyMatch(x.path || x.name || x.id, a.name))) continue;
      push({
        id: 'attachment:' + a.name,
        path: a.name,
        kind: 'attachment',
        reason: 'user_attachment',
        source: 'attachment',
        tokens: Math.ceil((Number(a.size) || 0) / 4),
      });
    }
    return out.map((it) => {
      const names = [it.path, it.name, it.id].map((x) => String(x == null ? '' : x)).filter(Boolean);
      const excluded = sel.excluded.some((k) => names.some((n) => ctxKeyMatch(n, k)));
      const pinned = !excluded && sel.pinned.some((k) => names.some((n) => ctxKeyMatch(n, k)));
      // Seçim anahtarı olarak YOL (varsa) kullanılır: ajan da yolu eşler;
      // "attachment:ad" gibi kimlik öneki eklere gömme filtresini bölmez.
      return { ...it, key: String(it.path || it.name || it.id || ''), excluded, pinned };
    });
  }
  function ctxSelSet(chat, key, field, on) {
    if (!chat) return;
    const sel = ctxSelOf(chat);
    const list = field === 'pinned' ? sel.pinned : sel.excluded;
    const other = field === 'pinned' ? sel.excluded : sel.pinned;
    const keyNorm = ctxNormKey(key);
    const next = list.filter((k) => ctxNormKey(k) !== keyNorm);
    const otherNext = other.filter((k) => ctxNormKey(k) !== keyNorm);
    if (on) next.push(String(key));
    chat.contextSelection = {
      excluded: field === 'excluded' ? next : otherNext,
      pinned: field === 'pinned' ? next : otherNext,
    };
    persist();
    // Panel açıksa hemen tazelenir; kullanıcı kararın yansıdığını görür.
    if ($('#ctxPop') && !$('#ctxPop').hidden) renderCtxPop();
  }
  function ctxSelSummaryText(chat) {
    const items = ctxItemsOf(chat);
    const pinned = items.filter((x) => x.pinned).length;
    const excluded = items.filter((x) => x.excluded).length;
    return `${items.length} ${ctxTr('öğe')}` + (pinned ? ` · ${pinned} ${ctxTr('sabit')}` : '') + (excluded ? ` · ${excluded} ${ctxTr('çıkarıldı')}` : '');
  }
  function ctxSelSectionHTML(chat) {
    const items = ctxItemsOf(chat);
    const rows = items.length ? items.map((it) => {
      const key = String(it.key || it.path || it.name || it.id || '');
      const reason = CTX_REASON_TEXT[it.reason] || it.reason_text || CTX_REASON_TEXT.unknown;
      const meta = [
        it.tokens ? `~${Number(it.tokens)} ${ctxTr('token')}` : '',
        it.pinned ? ctxTr('sabit') : '',
        it.excluded ? ctxTr('çıkarıldı') : '',
      ].filter(Boolean).join(' · ');
      return `
      <div class="ctxsel-row${it.excluded ? ' is-excluded' : ''}${it.pinned ? ' is-pinned' : ''}" data-ctx-key="${esc(key)}">
        <div class="ctxsel-main">
          <span class="ctxsel-title">${esc(it.path || it.name || key)}</span>
          <span class="ctxsel-reason">${esc(ctxTr(reason))}</span>
          <span class="ctxsel-meta">${esc(meta)}</span>
        </div>
        <div class="ctxsel-actions">
          <button type="button" class="ctxsel-btn" data-ctx-exclude="${esc(key)}" aria-pressed="${it.excluded ? 'true' : 'false'}" title="${esc(ctxTr(it.excluded ? 'Çıkarmayı geri al' : 'Bu öğeyi bağlamdan çıkar'))}">${esc(ctxTr(it.excluded ? 'Çıkarmayı geri al' : 'Çıkar'))}</button>
          <button type="button" class="ctxsel-btn" data-ctx-pin="${esc(key)}" aria-pressed="${it.pinned ? 'true' : 'false'}" title="${esc(ctxTr(it.pinned ? 'Sabitlemeyi kaldır' : 'Bu öğeyi bütçe kırpmasına karşı sabitle'))}">${esc(ctxTr(it.pinned ? 'Sabitlemeyi kaldır' : 'Sabitle'))}</button>
        </div>
      </div>`;
    }).join('') : `<p class="ctxsel-empty">${esc(ctxTr('Henüz bağlam öğesi yok.'))}</p>`;
    return `
      <div class="ctxsel" role="group" aria-label="${esc(ctxTr('Bağlam seçimi'))}">
        <div class="ctxsel-head">
          <span class="ctxsel-head-title">${esc(ctxTr('Bağlam seçimi'))}</span>
          <span class="ctxsel-count">${esc(ctxSelSummaryText(chat))}</span>
        </div>
        <div class="ctxsel-rows">${rows}</div>
        <div class="ctxsel-note">${esc(ctxTr('Çıkarılan öğe sonraki turlarda ve özetten sonra geri gelmez; sabitlenen öğe bütçe kırpmasında korunur.'))}</div>
      </div>`;
  }

  function renderCtxPop() {
    const pop = $('#ctxPop');
    const chat = activeChat() || state.draft;
    if (!pop || !chat) return;
    const fmtTok = window.RemonaStats ? window.RemonaStats.fmtTok : String;
    const S = window.RemonaStats;
    const draft = String(($('#input') || {}).value || '');
    const extraChars = pendTextChars(chat);
    const total = S ? S.estimateContextTokens(chat.messages || [], draft + (extraChars ? 'x'.repeat(extraChars) : '')) : { total: 0 };
    const lastU = ctxLastUsage(chat);
    const measuredTokens = lastU && S ? S.usagePrompt(lastU) : 0;
    const draftTokens = Math.ceil((draft.length + extraChars) / 4);
    const totalTok = measuredTokens > 0 ? measuredTokens + draftTokens : total.total;
    const mid = pickModel();
    const m = state.models.find((x) => x.id === mid);
    const ctx = (m && Number(m.ctx)) || 0;
    const pct = ctx ? Math.min(100, (totalTok * 100) / ctx) : 0;
    const bd = S ? S.breakdownContext(state.ctxPartsCache || {}) : { rows: [] };
    const pctTxt = (v) => (Math.round(v * 10) / 10).toFixed(1).replace('.', ',') + '%';
    const rows = bd.rows.map((r) => `
      <div class="ctx-row${r.tokens === null ? ' unknown' : ''}" data-cat="${r.key}">
        <span class="ctx-dot"></span>
        <span class="ctx-lab">${esc(r.label)}</span>
        <span class="ctx-pct2">${r.tokens === null ? '—' : pctTxt(r.pct)}</span>
      </div>`).join('');
    const hit = S ? S.cacheHitRate(chat.usageLog || []) : null;
    pop.innerHTML = `
      <div class="ctx-pop-head">
        <span class="ctx-pop-title">Bağlam pencereleri</span>
        <span class="ctx-pop-total">${esc(fmtTok(totalTok))}${ctx ? ' / ' + esc(fmtTok(ctx)) + ' (' + pctTxt(pct) + ')' : ''}</span>
      </div>
      <div class="ctx-bar"><i style="width:${pct ? Math.max(2, pct) : 0}%"></i></div>
      <div class="ctx-rows">${rows}</div>
      <div class="ctx-foot"><span>Ortalama önbellek isabeti</span><b>${hit ? pctTxt(hit.rate) : '—'}</b></div>
      <div class="ctx-note">${measuredTokens > 0 ? 'Toplam, sunucunun son tur ölçümüdür; yüzdeler gönderilen parçaların payıdır.' : 'Toplam karakter tahminidir (~4 karakter/token); sunucu usage bildirince gerçek değer gösterilir.'}</div>
      ${ctxSelSectionHTML(chat)}`;
  }

  async function openCtxPop() {
    const pop = $('#ctxPop');
    const btn = $('#btnCtx');
    if (!pop || !btn) return;
    const chat = activeChat() || state.draft;
    if (!chat) return;
    // Parçalar asenkron gelir (IPC): önce iskelet, sonra gerçek sayılar.
    state.ctxPartsCache = null;
    renderCtxPop();
    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    state.ctxPartsCache = await ctxPartsFor(chat);
    if (!pop.hidden) renderCtxPop();
  }

  function closeCtxPop() {
    const pop = $('#ctxPop');
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    const btn = $('#btnCtx');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  // pushUsage — sağlayıcı tur usage'ını sohbete yazar (bağlam paneli +
  // önbellek isabeti + istatistik bu kayıttan okur). Koşu bazlı tavan: son
  // 120 kayıt tutulur.
  function pushUsage(chat, u) {
    if (!chat || !u || typeof u !== 'object') return;
    if (!Array.isArray(chat.usageLog)) chat.usageLog = [];
    chat.usageLog.push(u);
    if (chat.usageLog.length > 120) chat.usageLog.splice(0, chat.usageLog.length - 120);
    saveDebounced();
  }

  // Composer'daki izin modu rozeti (plan/build/full renkleri CSS'te).
  function updatePermChip(chat) {
    const btn = $('#btnPerm');
    const perm = PERM_MODES[permOf(chat)];
    btn.dataset.perm = permOf(chat);
    $('#permIcon').innerHTML = ICON(perm.icon, 13);
    $('#permLabel').textContent = perm.label;
    btn.title = 'İzin modu: ' + perm.label + ' — ' + perm.hint;
    // İzin profili çipi: modun yanında AYRI eksen. Kapalıyken "Profil kapalı"
    // yazar; açıkken profil adı görünür (kullanıcı hangi tavanın yürürlükte
    // olduğunu tek bakışta görsün).
    const pbtn = $('#btnPermProfile');
    if (pbtn) {
      const id = permProfileOf(chat);
      const p = id ? PERM_PROFILES[id] : null;
      pbtn.dataset.permprof = id;
      pbtn.title = p
        ? 'İzin profili: ' + p.label + ' — ' + p.hint
        : 'İzin profili — modun üstünde daraltıcı tavan (kapalı)';
      if ($('#permProfileIcon')) $('#permProfileIcon').innerHTML = ICON(p ? p.icon : 'shield', 13);
      if ($('#permProfileLabel')) $('#permProfileLabel').textContent = p ? p.label : 'Profil kapalı';
    }
    // Plan işaretçisi (reMona `v4-composer-plan-marker`): plan modu AÇIKKEN mod
    // çipinin yanında ince ayraç + "Plan" düğmesi görünür, başka modda gizlenir.
    // reMona da işaretçiyi yalnız `planEnabled` iken basar.
    const marker = $('#planMarker');
    if (marker) marker.hidden = permOf(chat) !== 'plan';
  }

  // ── izin modu seçici (tek seçimli liste) ───────────────────────────────
  //
  // Menü bir "anahtarlar listesi" değil, TEK seçimli bir listedir: dört moddan
  // biri seçilidir ve menü açılır açılmaz o satır ✓ ile işaretlenir. "Plan
  // modu" da birinci satırdır — seçmek plan→onay akışını açar (setPermMode),
  // başka bir mod seçmek onu kapatır. Klavye sözleşmesi model menüsüyle aynıdır
  // (onModelListKey): ↑/↓ imleç, Home/End uçlar, Enter seçer, Esc kapatıp odağı
  // çipe geri verir. Odak bestecide kalır — menü kapanınca yazma yüzeyi kaybolmaz.
  let permCursor = -1;

  const permRows = () => Array.prototype.slice.call(document.querySelectorAll('#permMenu button[data-perm]'));

  function closePermMenu() {
    const menu = $('#permMenu');
    if (!menu) return;
    menu.hidden = true;
    const btn = $('#btnPerm');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  // İzin profili menüsü: mod menüsünden AYRI küçük liste (tek seçim).
  function closePermProfileMenu() {
    const menu = $('#permProfileMenu');
    if (!menu) return;
    menu.hidden = true;
    const btn = $('#btnPermProfile');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function renderPermProfileMenu(chat) {
    const cur = permProfileOf(chat);
    Array.prototype.slice.call(document.querySelectorAll('#permProfileMenu button[data-permprof]'))
      .forEach((r) => r.setAttribute('aria-selected', String(r.dataset.permprof === cur)));
  }

  function paintPermCursor() {
    permRows().forEach((r, i) => r.classList.toggle('cursor', i === permCursor));
    if (window.RemonaMenuNav) RemonaMenuNav.paintActive($('#permMenu'), permCursor);
  }

  // Menü açılırken: seçili satır hem ✓ (aria-selected) hem imleç olur, böylece
  // Enter'e basmak "şu anki modu yeniden uygulamak" olur, listede kaybolmaz.
  function renderPermMenu(chat) {
    const cur = permOf(chat);
    const rows = permRows();
    rows.forEach((r) => r.setAttribute('aria-selected', String(r.dataset.perm === cur)));
    const i = rows.findIndex((r) => r.dataset.perm === cur);
    permCursor = i < 0 ? 0 : i;
    paintPermCursor();
  }

  function onPermListKey(e) {
    const menu = $('#permMenu');
    if (!menu || menu.hidden) return false;
    const rows = permRows();
    if (!rows.length) return false;
    const k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      const step = k === 'ArrowDown' ? 1 : -1;
      permCursor = permCursor < 0
        ? (step > 0 ? 0 : rows.length - 1)
        : (permCursor + step + rows.length) % rows.length;
      paintPermCursor();
      return true;
    }
    if (k === 'Home' || k === 'End') {
      e.preventDefault();
      permCursor = k === 'Home' ? 0 : rows.length - 1;
      paintPermCursor();
      return true;
    }
    if (k === 'Enter') {
      const row = rows[permCursor];
      if (!row) return false;
      e.preventDefault();
      closePermMenu();
      const c = viewOf();
      if (c) setPermMode(c, row.dataset.perm);   // Full access yükseltmesi onay diyaloğundan geçer
      return true;
    }
    if (k === 'Escape') {
      e.preventDefault();
      closePermMenu();
      $('#btnPerm').focus();
      return true;
    }
    return false;
  }

  // Model çipindeki efor göstergesi: reMona birleşik tetikleyicisi gibi seçili
  // seviyenin adını ve merdiven içindeki yerini gösterir. Otomatikte gizlenir —
  // seçim yoksa çipte söylenecek bir şey de yoktur.
  function renderRunCfgEffortBadge(chat) {
    const wrap = $('#runCfgEffort');
    if (!wrap) return;
    const meta = effortMetaFor(pickModel(chat));
    const ladder = effortLadder(meta);
    const chosen = pickEffort(chat);
    const want = chosen && effortOptionSupported(meta, chosen) ? chosen : '';
    const at = want ? ladder.indexOf(want) : -1;
    if (at < 0) {
      wrap.hidden = true;
      wrap.removeAttribute('title');
      return;
    }
    wrap.hidden = false;
    wrap.title = 'Düşünme eforu: ' + effortLabel(want);
    const lab = $('#runCfgEffortLabel');
    if (lab) lab.textContent = effortLabel(want);
    const fill = $('#runCfgEffortFill');
    if (fill) fill.style.height = Math.max(12, Math.round(((at + 1) / ladder.length) * 100)) + '%';
  }

  // Çalıştırma ayarları rozeti: model + efor + maks adım tek chip'te özetlenir
  // (kontroller popover'da — araç çubuğu kalabalıklaşmaz).
  function updateRunCfgChip(chat) {
    const lbl = $('#runCfgLabel');
    if (!lbl) return;
    const bits = [];
    const mid = pickModel(chat);
    const m = state.models.find((x) => x.id === mid);
    bits.push(m ? (m.name || shortModel(m.id)) : (mid ? shortModel(mid) : 'model yok'));
    const search = pickSearch(chat);
    if (search) bits.push(searchLabel(search));
    lbl.textContent = bits.join(' · ');
    renderRunCfgEffortBadge(chat);
    // modelSig BURADA sıfırlanmaz: bu fonksiyon renderChat'in her turunda
    // (akışta her kare) çağrılır ve koşulsuz sıfırlama, menü açıkken listenin
    // her karede innerHTML ile baştan kurulmasına yol açıyordu — satırlar
    // yeniden doğduğu için tıklama boşa düşüyor ve animasyon tekrar oynayıp
    // menü "açılıp kapanıyor" gibi görünüyordu. İmza zaten `cur` (seçili model)
    // içerir; seçim değişince renderModels() kendiliğinden tazelenir. Menü
    // açılışı (btnRunCfg) ve selectModelRow imzayı açıkça sıfırlar.
    updateCtxUsage();            // model penceresi (m.ctx) değişmiş veya yeni yüklenmiş olabilir
  }

  // ───────────────────────────── render: liste ─────────────────────────────

  // Arama filtreleri: "pin:", "arşiv:", "proje:ad" (+ eski "klasör:ad" takma adı)
  // ve serbest metin. Ekran ayrımı ayrı yapılır (aktif ekran listeyi süzer).
  function parseSearch(q) {
    const f = { text: '', pin: false, archived: false, project: '' };
    const rest = [];
    for (const tok of String(q || '').split(/\s+/)) {
      const m = tok.match(/^(pin|arsiv|arşiv|proje|proj|klasor|klasör):(.+)$/i);
      if (!m) { if (tok) rest.push(tok); continue; }
      const k = m[1].toLowerCase();
      const v = m[2].toLowerCase();
      if (k === 'pin') f.pin = ['1', 'true', 'evet', 'y'].includes(v);
      else if (k === 'arsiv' || k === 'arşiv') f.archived = ['1', 'true', 'evet', 'y'].includes(v);
      else f.project = v;
    }
    f.text = rest.join(' ').toLowerCase();
    return f;
  }

  let showArchived = false;

  // Proje altındaki görev listesi katlanır: tek projede onlarca görev birikince
  // kenar çubuğu yutuluyordu. İlk N görev görünür, kalanı "Daha fazla göster (n)"
  // arkasında durur. Açılma durumu OTURUMLUKTUR (kalıcı değil): varsayılan her
  // zaman kısa listedir. Katlama yalnız proje gruplarına uygulanır — düz
  // Görevler/Sohbetler/Sabitlenenler bölümleri eskisi gibi tam listelenir.
  const PROJ_CHAT_LIMIT = 5;
  const projExpanded = new Set();

  function sectionHTML(name, count, extra = '') {
    return `<div class="cl-section">
      <span>${esc(name)}</span><span class="grow"></span>${extra}<span>${count}</span>
    </div>`;
  }

  function projectRowHTML(p, n) {
    const sel = state.activeProjectId === p.id ? ' selected' : '';
    const open = !p.collapsed;
    const roots = projectRootPaths(p);
    const title = roots.length
      ? roots.join(' · ') + ' — kaynak klasörler; görevler ana klasörde koşar'
      : p.name + ' — klasör bağlı değil';
    const unread = p.collapsed && projectHasUnread(p)
      ? '<span class="ci-unread proj-unread" title="Bu projede okunmamış görev var"></span>'
      : '';
    const pinned = !!p.pinned;
    const iconHTML = pinned
      ? `<span class="pi-folder">${ICON('folder', 14)}</span><span class="pi-pin">${ICON('pin', 13)}</span>`
      : ICON('folder', 14);
    // Menü: reMona proje satırı menüsünün aynısı — yeni görev, dosyalar,
    // düzenle, sabitle, sil. Satırın kendi düğmeleri yalnız menü + yeni görev.
    const fileRows = roots.length > 1
      ? roots.map((r, i) => `<button type="button" data-pact="files" data-project="${p.id}" data-root="${esc(r)}">
          <span class="pm-ico">${ICON('folder', 13)}</span><span class="pm-label">${esc(r.split(/[\\/]/).filter(Boolean).pop() || r)}</span>
        </button>`).join('')
      : `<button type="button" data-pact="files" data-project="${p.id}">
          <span class="pm-ico">${ICON('folder', 13)}</span><span class="pm-label">Dosyaları aç</span>
        </button>`;
    return `
      <div class="proj-row${sel} ${open ? 'open' : ''}${pinned ? ' pinned' : ''}" data-project="${p.id}" tabindex="0" role="button" aria-label="Proje: ${esc(p.name)}"
           title="${esc(title)}">
        <span class="r-chevron" data-pchev="1">${ICON('chevron', 11)}</span>
        <span class="proj-icon${pinned ? ' pinned' : ''}">${iconHTML}</span>
        <span class="proj-name">${esc(p.name)}</span>
        ${unread}
        <span class="grow"></span>
        <div class="proj-actions">
          <button data-pact="menu" data-project="${p.id}" title="Proje işlemleri" aria-label="Proje işlemleri"
                  aria-haspopup="menu" aria-expanded="false">${ICON('more', 14)}</button>
          <button data-pact="files" data-project="${p.id}" title="Klasörü aç" aria-label="Klasörü aç">${ICON('folder', 13)}</button>
        </div>
        <button class="proj-add" data-pact="newChat" data-project="${p.id}"
                title="Bu projede yeni coder görevi">${ICON('plus', 13)}</button>
        <div class="proj-menu" role="menu" hidden>
          <div class="pm-meta">${n} görev${pinned ? ' · sabitli' : ''}</div>
          <button type="button" role="menuitem" data-pact="newChat" data-project="${p.id}">
            <span class="pm-ico">${ICON('plus', 13)}</span><span class="pm-label">Yeni görev</span>
          </button>
          ${fileRows}
          <div class="pm-sep"></div>
          <button type="button" role="menuitem" data-pact="edit" data-project="${p.id}">
            <span class="pm-ico">${ICON('edit', 13)}</span><span class="pm-label">Projeyi düzenle</span>
          </button>
          <button type="button" role="menuitem" data-pact="pin" data-project="${p.id}">
            <span class="pm-ico">${ICON('pin', 13)}</span><span class="pm-label">${pinned ? 'Sabitlemeyi kaldır' : 'Sabitle'}</span>
          </button>
          <button type="button" role="menuitem" class="danger" data-pact="delete" data-project="${p.id}">
            <span class="pm-ico">${ICON('trash', 13)}</span><span class="pm-label">Projeyi sil</span>
          </button>
        </div>
      </div>`;
  }

  // Projedeki görünür görevler: sınırın altındaysa ya da "daha fazla" açıldıysa
  // hepsi; yoksa ilk N. AKTİF görev her hâlükârda görünür kalır — açık sohbeti
  // katlanmış bir listenin arkasına saklamak, seçimi görünmez kılardı.
  function projectVisibleChats(id, chats) {
    if (chats.length <= PROJ_CHAT_LIMIT || projExpanded.has(id)) return chats;
    const shown = chats.slice(0, PROJ_CHAT_LIMIT);
    const act = chats.find((c) => c.id === state.activeId);
    if (act && !shown.includes(act)) shown.push(act);
    return shown;
  }

  // Listenin altındaki tek satırlık anahtar. Gizli görev varsa "Daha fazla göster
  // (n)", liste zaten açıksa "Daha az göster". Sınırı aşmayan projede hiç çizilmez.
  function projectMoreHTML(id, hidden, total) {
    if (hidden > 0) {
      return `<button type="button" class="proj-more" data-act="projMore" data-project="${id}"
        aria-expanded="false" title="Bu projedeki görevlerin tamamını göster">Daha fazla göster</button>`;
    }
    if (projExpanded.has(id) && total > PROJ_CHAT_LIMIT) {
      return `<button type="button" class="proj-more" data-act="projLess" data-project="${id}"
        aria-expanded="true" title="Listeyi kısalt">Daha az göster</button>`;
    }
    return '';
  }

  // Açık proje menüsü: aynı anda YALNIZ biri açılır. Menü satırın İÇİNDE
  // durur (row.nextElementSibling sözleşmesi bozulmaz) ve dışarı tıklamada
  // kapanır. `except` verilirse o menü açık bırakılır.
  function closeProjectMenus(except) {
    $$('#chatList .proj-menu').forEach((m) => {
      if (m === except || m.hidden) return;
      m.hidden = true;
      const row = m.closest('.proj-row');
      const btn = row && row.querySelector('[data-pact="menu"]');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    });
  }

  // Aktif ekranın görünür yansımaları: sekme, yeni düğmesi, boş durum kartları.
  function updateScreenUI() {
    const screen = activeScreen();
    $$('#screenSwitch .ss-btn').forEach((b) => {
      const on = b.dataset.screen === screen;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    const lbl = $('#newBtnLabel');
    if (lbl) lbl.textContent = screen === 'agent' ? 'Yeni coder görevi' : 'Yeni sohbet';
    const btn = $('#btnNewChat');
    if (btn) {
      const selProj = screen === 'agent' ? projectById(state.activeProjectId) : null;
      btn.title = screen === 'agent'
        ? (selProj ? 'Yeni coder görevi — ' + selProj.name + ' projesinde açılır' : 'Yeni coder görevi')
        : 'Yeni sohbet (Ctrl+N)';
      btn.classList.toggle('coder', screen === 'agent');
    }
    // Boş durum: yalnız aktif ekranın kartı ve örnekleri görünür; giriş
    // kartı ekrandan bağımsızdır ve yalnız reMona girişi YOKKEN görünür.
    const empty = $('#emptyState');
    if (empty) {
      const signedIn = !!(PROV() && PROV().connected && PROV().connected());
      // kabuk düzeni: markanın altında BÜYÜK bir başlık durur (kabuk oturum adı).
      // Burada etkin çalışma alanının adı yazılır; yoksa ürün adı kalır.
      const titleEl = $('.empty-title', empty);
      if (titleEl) {
        let label = 'reMona';
        try {
          const ws = String((state.config && state.config.workspace) || '').trim();
          if (ws) label = String(wsLabelOf(ws) || '').trim() || 'reMona';
        } catch { label = 'reMona'; }
        titleEl.textContent = label;
      }
      const sub = $('.empty-sub', empty);
      if (sub) {
        sub.innerHTML = signedIn
          ? (screen === 'agent'
            ? 'Coder ekranı — görev verin; araçlarla çalışır: okur, yazar, komut çalıştır.<br>Görevler projelerde gruplanır, sonuçlar bu hesabın altında kalır.'
            : 'Sohbet ekranı — sor, öğren, açıkla. Modeller reMona hesabınızdan gelir.<br>Sohbetler projelerde gruplanır; her şey bu hesabın altında.')
          : 'reMona hesabınızla giriş yapın — coder planı ana bağlantıdır.<br>Kendi anahtarınızla ek sağlayıcı da ekleyebilirsiniz (Ayarlar → Model ayarları).';
      }
      $$('.empty-card', empty).forEach((el) => {
        el.hidden = (el.dataset.mode || 'chat') !== screen;
      });
      $$('.chip.sample', empty).forEach((el) => { el.hidden = (el.dataset.mode || 'chat') !== screen; });
    }
  }

  // Liste yeniden çizilirken kaydırma konumu KAYBOLMAMALI: sürükle-bırak,
  // yeniden adlandırma ve akış güncellemeleri hep bu yolu çağırır; eski
  // davranışta liste (özellikle uzun projelerde) başa dönüyordu. Koruma tek
  // yerde, sarmalayıcıda — çizimin kendisi scrollTop'a dokunmaz.

  // ── çalışma alanı grupları (kabuk öğrenilen akışın reMona uyarlaması) ──
  // Oturumlar yol değişse de kararlı biçimde gruplanır: yol kanonu + son
  // etkinliğe göre sıralama. Kalıcı kayıt defteri `state.workspaces`; sohbetin
  // `workspace` alanı kayda bağlanır, kimlik yoldan bağımsızdır.
  const wsCollapsed = new Set();
  const wsStatus = new Map();       // path -> {ok, at}
  const wsStatusPending = new Set();
  function wsPathOf(c) { return String((c && c.workspace) || '').trim(); }
  function wsKeyOf(p) {
    return String(p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
  }
  function wsLabelOf(p) {
    const parts = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : String(p || '');
  }
  function wsHash(text) {
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }
  // ensureWorkspaceRecord — yol için kalıcı kaydı bul/oluştur. Kayıt yoksa
  // çağıran persist eder (init sırasında persist:false ile toplu yazılır).
  function ensureWorkspaceRecord(path, opts = {}) {
    const clean = String(path || '').trim().replace(/[\\/]+$/, '');
    if (!clean) return null;
    const key = wsKeyOf(clean);
    let rec = state.workspaces.find((w) => wsKeyOf(w.path) === key);
    if (rec) return rec;
    rec = { id: 'ws-' + wsHash(key), path: clean, title: wsLabelOf(clean), pinned: false, createdAt: Date.now() };
    state.workspaces.push(rec);
    if (opts.persist !== false) saveDebounced();
    return rec;
  }
  function workspaceGroupsOf(chats) {
    const map = new Map();
    for (const c of chats) {
      const path = wsPathOf(c);
      if (!path) continue;
      // Yeni yol ilk kez görülüyorsa kayıt kalıcı yazılır (tek sefer).
      const rec = ensureWorkspaceRecord(path);
      if (!rec) continue;
      let g = map.get(rec.id);
      if (!g) { g = { key: rec.id, rec, path: rec.path, title: rec.title, chats: [], lastAt: 0 }; map.set(rec.id, g); }
      g.chats.push(c);
      g.lastAt = Math.max(g.lastAt, c.updatedAt || 0);
    }
    for (const g of map.values()) g.chats.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return [...map.values()].sort((a, b) => ((b.rec.pinned ? 1 : 0) - (a.rec.pinned ? 1 : 0)) || (b.lastAt - a.lastAt));
  }
  // Klasör durumu: eksik çalışma alanı sessizce kaybolmaz; başlıkta uyarı.
  function workspaceStatusOf(path) { return wsStatus.get(wsKeyOf(path)) || null; }
  async function refreshWorkspaceStatus() {
    if (!window.remona || typeof window.remona.fsIsDirectory !== 'function') return;
    for (const rec of state.workspaces.slice(0, 40)) {
      const key = wsKeyOf(rec.path);
      const cached = wsStatus.get(key);
      if (wsStatusPending.has(key)) continue;
      if (cached && Date.now() - cached.at < 30000) continue;
      wsStatusPending.add(key);
      try {
        const ok = await window.remona.fsIsDirectory(rec.path);
        const changed = !cached || cached.ok !== Boolean(ok);
        wsStatus.set(key, { ok: Boolean(ok), at: Date.now() });
        if (changed && activeScreen() === 'agent') renderChatList();
      } catch { /* durum bilinmiyor: uyarı çizilmez */ }
      finally { wsStatusPending.delete(key); }
    }
  }
  function renderChatList() {
    const list = $('#chatList');
    const top = list ? list.scrollTop : 0;
    renderChatListBody();
    if (list) list.scrollTop = top;
    // Eksik klasör denetimi arka planda; sonuç değişirse liste bir kez tazelenir.
    setTimeout(() => { refreshWorkspaceStatus().catch(() => {}); }, 50);
  }

  function renderChatListBody() {
    const f = parseSearch($('#searchInput').value || '');
    const list = $('#chatList');
    const wantArchived = showArchived || f.archived;
    const screen = activeScreen();

    // Ekran ayrımı: liste yalnız AKTİF ekranın öğelerini gösterir (Sohbet/Coder).
    const items = sortedChats().filter((c) => {
      if (c.sub) return false; // alt ajan koşuları listede görünmez (ana karttan açılır)
      if (c.mode !== screen) return false;
      if (!!c.archived !== wantArchived) return false;
      if (f.pin && !c.pinned) return false;
      if (f.project && projectName(c.projectId).toLowerCase() !== f.project) return false;
      if (!f.text) return true;
      if ((c.title || '').toLowerCase().includes(f.text)) return true;
      // Tüketilmiş ayna mesajları (ham [Araç sonuçları] kopyaları) aramada
      // görünmez: bilgi zaten araç kartlarında.
      return c.messages.some((m) => !(m.meta && m.meta.consumed) && contentText(m.content).toLowerCase().includes(f.text));
    });

    const html = [];

    // Projeler YALNIZ coder ekranında: klasör = proje, satırın + düğmesi o
    // projede yeni coder görevi açar, satır seçilince yeni görevler oraya düşer.
    // Sohbet ekranında proje bölümü hiç görünmez (sohbetler düz listelenir).
    const showProjects = !wantArchived && screen === 'agent';
    // Coder ekranındaki tüm görev satırları reMona kompakt biçimini kullanır
    // (ikon · başlık · sağda zaman). Sohbet ekranı tam alt satırı korur.
    const renderItem = (c) => chatItemHTML(c, { compact: screen === 'agent' });
    const projects = showProjects ? sortedProjects() : [];
    if (showProjects) {
      const pushProjectBlock = (p) => {
        const chats = items.filter((c) => c.projectId === p.id);
        html.push(projectRowHTML(p, chats.length));
        if (p.collapsed) return;
        if (!chats.length) {
          html.push(`<div class="proj-empty">Bu projede henüz görev yok — satırdaki + ile görev açın</div>`);
          return;
        }
        const shown = projectVisibleChats(p.id, chats);
        html.push(`<div class="proj-chats">${shown.map(renderItem).join('')}`
          + projectMoreHTML(p.id, chats.length - shown.length, chats.length) + `</div>`);
      };

      // reMona düzeni: sabitlenen projeler BÖLÜMÜN DIŞINDA, en üstte durur ve
      // bölüm katlansa bile görünür kalır. Kalan projeler "Projeler" başlığı
      // altında listelenir; başlık kendi katlanma durumunu taşır.
      const pinnedProjects = projects.filter((p) => p.pinned);
      const regularProjects = projects.filter((p) => !p.pinned);
      for (const p of pinnedProjects) pushProjectBlock(p);

      const sectionOpen = !projectsSectionCollapsed();
      const anyOpen = projects.some((p) => !p.collapsed);
      // reMona sözleşmesi: başlık satırı bir katlama hedefi DEĞİL. Katlama oku ve
      // etiketi taşır; iki eylem düğmesi (hepsini katla · yeni proje) o hedefin
      // DIŞINDA kardeş durur. Aksi hâlde "+" tıklaması kabarmayla katlama
      // eylemine düşüyordu: düğme diyaloğu açmıyor, bölümü kapatıyordu.
      const headTitle = sectionOpen ? 'Projeler bölümünü kapat' : 'Projeler bölümünü aç';
      html.push(`<div class="cl-section proj-head collapsible${sectionOpen ? ' open' : ''}"
        data-act="toggleProjectsSection" title="${headTitle}">
        <span class="r-chevron" data-act="toggleProjectsSection" title="${headTitle}">${ICON('chevron', 11)}</span>
        <span role="button" tabindex="0" data-act="toggleProjectsSection"
              aria-expanded="${sectionOpen}" title="${headTitle}">Projeler</span>
        <span class="grow"></span>
        <button class="cl-add" data-act="toggleAllProjects"
                title="${anyOpen ? 'Tüm projeleri kapat' : 'Tüm projeleri aç'}"
                aria-label="${anyOpen ? 'Tüm projeleri kapat' : 'Tüm projeleri aç'}">${ICON(anyOpen ? 'chev-up' : 'chev-down', 13)}</button>
        <button class="cl-add" data-act="newProject" title="Yeni proje — ad ve kaynak klasörler"
                aria-label="Yeni proje">${ICON('plus', 13)}</button>
      </div>`);
      if (sectionOpen) for (const p of regularProjects) pushProjectBlock(p);
    }

    // Kalan bölümler: Sabitlenenler → Görevler (PROJESİZ görevler: her açılan
    // klasör projeye dönüştüğü için buraya yalnız projeye bağlanmamış görevler
    // düşer). Sohbet ekranında proje kavramı görünmez: hepsi düz listelenir.
    const pinned = items.filter((c) => c.pinned);
    let rest = items.filter((c) => !c.pinned && (showProjects ? !projectById(c.projectId) : true));
    // Projesiz coder görevleri çalışma alanına göre gruplanır; klasörsüz
    // görevler aşağıdaki "Görevler" bölümünde kalır.
    const wsGroups = showProjects ? workspaceGroupsOf(rest) : [];
    if (wsGroups.length) rest = rest.filter((c) => !wsPathOf(c));
    if (pinned.length) {
      html.push(sectionHTML('Sabitlenenler', pinned.length));
      html.push(pinned.map(renderItem).join(''));
    }
    if (wsGroups.length) {
      const activeGroups = wsGroups.filter((g) => !g.rec.archived);
      const archivedGroups = wsGroups.filter((g) => g.rec.archived);
      const groupHead = (g, archived) => {
        const closed = wsCollapsed.has(g.key);
        const label = g.title || wsLabelOf(g.path);
        const st = workspaceStatusOf(g.path);
        const missing = st && st.ok === false;
        return `<div class="cl-section ws-head${closed ? ' collapsed' : ''}${archived ? ' archived' : ''}" data-wshead="${esc(g.key)}" title="${esc(g.path)}">
          <button type="button" class="r-chevron ws-chev" data-act="toggleWs" data-ws="${esc(g.key)}" aria-expanded="${!closed}" title="${closed ? 'Grubu aç' : 'Grubu kapat'}" aria-label="${closed ? 'Grubu aç' : 'Grubu kapat'}">${ICON('chevron', 11)}</button>
          <span class="ws-label">${ICON(archived ? 'archive' : 'folder', 12)} ${esc(label)}</span>${!archived && missing ? ` <span class="ws-missing" title="Klasör bulunamadı — yeniden bağlayın" aria-label="Klasör bulunamadı">${ICON('warn', 12)}</span>` : ''}
          <span class="grow"></span>
          <button class="cl-add ws-menu" data-act="wsMenu" data-ws="${esc(g.key)}" title="Çalışma alanı işlemleri" aria-label="Çalışma alanı işlemleri" aria-haspopup="menu">${ICON('more', 13)}</button>
          ${archived ? '' : `<button class="cl-add" data-act="newWsTask" data-ws="${esc(g.path)}"${missing ? ' disabled title="Klasör bulunamadı"' : ''}
                  title="Bu çalışma alanında yeni görev" aria-label="Bu çalışma alanında yeni görev">${ICON('plus', 13)}</button>`}
          <span>${g.chats.length}</span>
        </div>`;
      };
      const sectionClosed = wsSectionCollapsed();
      const sectionTitle = sectionClosed ? 'Çalışma alanları bölümünü aç' : 'Çalışma alanları bölümünü kapat';
      html.push(`<div class="cl-section proj-head collapsible${sectionClosed ? '' : ' open'}" data-act="toggleWsSection" title="${sectionTitle}">
        <span class="r-chevron" data-act="toggleWsSection" title="${sectionTitle}">${ICON('chevron', 11)}</span>
        <span role="button" tabindex="0" data-act="toggleWsSection" aria-expanded="${!sectionClosed}" title="${sectionTitle}">Çalışma alanları</span>
        <span class="grow"></span>
        <button class="cl-add" data-act="pickWorkspace" title="Çalışma alanı seç / ekle" aria-label="Çalışma alanı seç / ekle">${ICON('plus', 13)}</button>
        <span>${activeGroups.length}</span>
      </div>`);
      if (!sectionClosed) {
        for (const g of activeGroups) {
          const closed = wsCollapsed.has(g.key);
          html.push(groupHead(g, false));
          if (!closed) html.push(`<div class="ws-chats">${g.chats.map(renderItem).join('')}</div>`);
        }
      }
      if (archivedGroups.length) {
        html.push(sectionHTML('Arşivlenen çalışma alanları', archivedGroups.length));
        for (const g of archivedGroups) html.push(groupHead(g, true));
      }
    }
    if (rest.length) {
      html.push(sectionHTML(screen === 'agent' ? 'Görevler' : 'Sohbetler', rest.length));
      html.push(rest.map(renderItem).join(''));
    }

    if (!items.length && !projects.length) {
      const msg = wantArchived ? 'Arşivde sohbet yok.'
        : (state.chats.some((c) => !c.archived && c.mode === screen) ? 'Eşleşen sohbet yok.'
          : (screen === 'agent' ? 'Henüz proje ve görev yok — klasör seçtiğinizde proje, görevler projenin altında birikir.' : 'Henüz sohbet yok.'));
      // Coder ekranında "Projeler" başlığı BOŞ kurulumda da çizilir: reMona
      // proje açmanın tek yolu o başlıktaki düğmedir, boş liste onu gizleyemez.
      // (Eskiden tüm liste tek bir bilgi kutusuyla değiştiriliyordu; yeni kurulumda
      // sol menüde proje açma yolu hiç kalmıyordu.)
      if (showProjects) {
        html.push(`<div class="proj-empty">${msg}</div>`
          + `<button type="button" class="proj-more" data-act="newProject"`
          + ` title="Proje aç — ad ve kaynak klasörler">Proje aç — klasör seçin</button>`);
        list.innerHTML = html.join('');
        appendArchiveToggle(list, wantArchived);
        return;
      }
      list.innerHTML = `<div class="dim dim-box">${msg}</div>`;
      appendArchiveToggle(list, wantArchived);
      return;
    }

    list.innerHTML = html.join('');
    appendArchiveToggle(list, wantArchived);
  }

  function appendArchiveToggle(list, wantArchived) {
    const screen = activeScreen();
    const archivedCount = state.chats.filter((c) => c.archived && c.mode === screen).length;
    if (!wantArchived && archivedCount) {
      list.insertAdjacentHTML('beforeend',
        `<div class="cl-arch" data-act="showArchive">Arşivi göster (${archivedCount})</div>`);
    } else if (wantArchived) {
      list.insertAdjacentHTML('beforeend',
        `<div class="cl-arch" data-act="hideArchive">Arşiv görünümünden çık</div>`);
    }
  }

  function chatItemHTML(c, opts = {}) {
    // Kompakt görev satırı (reMona Task list): ikon · başlık · sağda zaman.
    // Coder ekranındaki satırlar bu biçimi kullanır; Sohbet ekranı tam alt
    // satırı (zaman · tür · proje) korur.
    const compact = !!opts.compact;
    const active = c.id === state.activeId ? ' active' : '';
    const icon = compact
      ? ICON(c.mode === 'agent' ? 'sparkle' : 'chat', 13)
      : ICON(c.mode === 'agent' ? 'bolt' : 'chat', 14);
    const modeLabel = c.mode === 'agent' ? 'Coder' : 'Sohbet';
    const pin = c.pinned ? `<span class="ci-pin">${ICON('pin', 11)}</span>` : '';
    // Dal işareti: bu sohbet başka bir sohbetten dallandı (masaüstü thread/fork).
    // Etiket metin-only (DESIGN.md İlke 3b): ikon değil, küçük "dal" rozeti.
    const forkBadge = c.forkedFrom ? '<span class="ci-fork" title="başka bir sohbetten dallandı">dal</span>' : '';
    const sub = [`<span>${relTime(c.updatedAt)}</span>`, '<span>·</span>', `<span>${modeLabel}</span>`];
    const proj = projectName(c.projectId);
    if (proj) sub.push('<span>·</span>', `<span>${esc(proj)}</span>`);
    else if (c.workspace) sub.push('<span>·</span>', `<span class="ci-ws" title="${esc(c.workspace)}">${esc(wsLabelOf(c.workspace))}</span>`);

    // Durum rozeti: akan sohbet spinner'ı, hata ile biten tur uyarı işareti
    // (kenar çubuğundan hangi işin sürdüğü/hata verdiği görünür).
    const last = c.messages[c.messages.length - 1];
    const streaming = isStreaming(c.id);
    const failed = !streaming && last && last.meta && last.meta.error;
    const badge = streaming
      ? `<span class="ci-state" title="yanıt üretiliyor"><span class="spinner"></span></span>`
      : (failed ? `<span class="ci-state err" title="son tur hata ile bitti">${ICON('warn', 12)}</span>` : '');
    // Okunmadı işareti: ⋯ menüsünden işaretlenir, sohbet AÇILINCA temizlenir.
    const unread = (!streaming && !failed && c.unread) ? '<span class="ci-unread" title="okunmadı"></span>' : '';

    // Kuyruk rozeti: bekleyen takip mesajı SAYISI. Kenar çubuğundan hangi
    // sohbin kuyruk tuttuğu görünsün (kuyruk modülünün özeti tek kaynaktan
    // gelir — app.js saymayı kendisi YAPMAZ, sadece rozet çizer).
    const qCount = window.RemonaQueue ? window.RemonaQueue.of(c.id).length : 0;
    const qHeld = window.RemonaQueue ? window.RemonaQueue.hasPaused(c.id) : false;
    const queueBadge = qCount
      ? `<span class="ci-queue${qHeld ? ' ci-queue-held' : ''}" title="${qCount} mesaj kuyrukta${qHeld ? ' · dondurulmuş kayıt var' : ''}">${qCount}</span>`
      : '';

    return `
      <div class="chat-item${active}${compact ? ' compact' : ''}" data-id="${c.id}" tabindex="0" role="button" aria-label="Sohbet: ${esc(c.title)}" draggable="${c.mode === 'agent' ? 'true' : 'false'}">
        <span class="ci-icon">${icon}</span>
        <div class="ci-main">
          <div class="ci-title">${pin}${forkBadge}${esc(c.title || 'Yeni sohbet')}</div>
          ${compact ? '' : `<div class="ci-sub">${sub.join('')}</div>`}
        </div>
        ${unread}
        ${queueBadge}
        ${badge}
        ${compact ? `<span class="ci-time">${relTime(c.updatedAt)}</span>` : ''}
        <div class="ci-actions">
          <button data-act="rename" data-id="${c.id}" title="Yeniden adlandır">${ICON('edit', 12)}</button>
          <button data-act="delete" data-id="${c.id}" title="Sil">${ICON('trash', 12)}</button>
        </div>
      </div>`;
  }

  // ───────────────────────────── render: sohbet ─────────────────────────────

  // ─────────────────────── görev listesi (todo aracı) ───────────────────────
  //
  // Model `todo` aracına her çağrıda listenin TAMAMINI verir (replace
  // semantiği); panel sohbetin en son todo çağrısından türetilir. Kaynak önce
  // çağrı argümanları (JSON), yoksa araç çıktısıdır — ikisi de kalıcı mesaj
  // kaydında durur, bu yüzden panel sohbet yeniden yüklenince de aynen
  // görünür. Liste boşsa (model temizledi) panel gizlenir; akış ortasında
  // argümanlar henüz tamamlanmadıysa bir önceki tam duruma düşülür.

  function normalizeTodoStatus(s) {
    switch (String(s || '').toLowerCase().trim()) {
      case 'completed': case 'complete': case 'done': case 'finished': case 'closed':
        return 'completed';
      case 'in_progress': case 'in-progress': case 'inprogress': case 'doing': case 'active': case 'started': case 'current':
        return 'in_progress';
      default:
        return 'pending';
    }
  }

  function parseTodoArgs(raw) {
    let v = raw;
    if (typeof v === 'string') {
      const s = v.trim();
      if (!s.startsWith('{')) return null; // boş ya da akış ortası parça
      try { v = JSON.parse(s); } catch { return null; }
    }
    if (!v || typeof v !== 'object' || !Array.isArray(v.todos)) return null;
    return v.todos.map((t) => ({
      text: String((t && t.text) || '').replace(/\s+/g, ' ').trim(),
      status: normalizeTodoStatus(t && t.status),
    })).filter((t) => t.text);
  }

  // Araç çıktısı yedeği (args kayıtta yoksa): köprü `[ ]/[~]/[x] metin` basar.
  function parseTodoOutput(out) {
    if (!out || typeof out !== 'string') return null;
    if (out.includes('task list cleared')) return [];
    const rows = [];
    for (const line of out.split(/\r?\n/)) {
      const m = /^\[([ x~])\]\s+(.+)$/.exec(line.trim());
      if (!m) continue;
      rows.push({
        text: m[2].replace(/\s+/g, ' ').trim(),
        status: m[1] === 'x' ? 'completed' : (m[1] === '~' ? 'in_progress' : 'pending'),
      });
    }
    return rows.length ? rows : null;
  }

  function todoDerived(view) {
    if (!view || !Array.isArray(view.messages)) return null;
    let derived = null;
    for (let mi = view.messages.length - 1; mi >= 0 && !derived; mi--) {
      const tl = view.messages[mi].timeline;
      if (!Array.isArray(tl)) continue;
      for (let ti = tl.length - 1; ti >= 0; ti--) {
        const it = tl[ti];
        if (!it || it.kind !== 'tool' || it.name !== 'todo') continue;
        const list = parseTodoArgs(it.args) || parseTodoOutput(it.output);
        if (list) { derived = list; break; }
      }
    }
    return derived;
  }

  function todoStateOf(view) {
    const derived = todoDerived(view);
    return derived ? applyTodoEdit(view, derived) : null;
  }

  // Kullanıcı işareti (kullanıcı maddeyi panelden bitirir/geri alır).
  //
  // Modelin listesi TEK gerçek kaynaktır; işaret onun ÜSTÜNE biner ve METNE
  // bağlı bir katmandır (`{ [metin]: durum }`). Donmuş bir liste DEĞİLDİR:
  // kullanıcı yalnız DOKUNDUĞU maddeyi sabitler, modelin öteki maddelerdeki
  // güncellemeleri (yeni adım sürmeye başladı, madde eklendi/çıkarıldı) akmaya
  // devam eder. Madde metni değişirse işaret o metne artık uymaz → kendiliğinden
  // düşer (bayat "yapıldı" işareti yeni bir maddeye yapışmaz). Etkin liste hem
  // panele hem sonraki koşuya (`request.todos`) gider, yani kullanıcının işareti
  // ajana da ulaşır.
  function applyTodoEdit(view, derived) {
    const marks = view && view.todoEdit;
    if (!marks || typeof marks !== 'object' || Array.isArray(marks)) return derived;
    let touched = false;
    const out = derived.map((t) => {
      if (!Object.prototype.hasOwnProperty.call(marks, t.text)) return t;
      touched = true;
      return { text: t.text, status: normalizeTodoStatus(marks[t.text]) };
    });
    return touched ? out : derived;
  }

  function toggleTodoItem(index) {
    const view = activeChat() || state.draft;
    const derived = todoDerived(view);
    const items = todoStateOf(view);
    if (!view || !items || !items[index]) return;
    const t = items[index];
    const next = t.status === 'completed' ? 'pending' : 'completed';
    // Modelin BU madde için söylediği durum: işaret ona EŞİTSE gereksizdir ve
    // silinir (bayat katman birikmez), farklıysa işaret olarak yazılır.
    const model = derived && derived[index] ? derived[index].status : 'pending';
    const marks = (view.todoEdit && typeof view.todoEdit === 'object' && !Array.isArray(view.todoEdit))
      ? { ...view.todoEdit } : {};
    if (next === model) delete marks[t.text];
    else marks[t.text] = next;
    if (Object.keys(marks).length) view.todoEdit = marks;
    else delete view.todoEdit;
    persist();
    renderTodoPanel(view);
  }

  // copyTodoList — görev listesini Markdown onay kutuları olarak panoya verir:
  // liste sohbetten/PR notundan dışarı taşınabilsin.
  async function copyTodoList() {
    const view = activeChat() || state.draft;
    const items = todoStateOf(view);
    if (!items || !items.length) return;
    const mark = (s) => (s === 'completed' ? 'x' : s === 'in_progress' ? '~' : ' ');
    const md = items.map((t) => `- [${mark(t.status)}] ${t.text}`).join('\n');
    const ok = await copyText(md);
    toast(ok ? 'Görev listesi kopyalandı' : 'Kopyalanamadı', ok ? 'ok' : 'err');
  }

  // Durum adları mantıkta kanonik kalır; CSS sınıfı kısa biçimi kullanır.
  const TODO_CLASS = { completed: 'done', in_progress: 'active', pending: 'pending' };

  function todoPanelHTML(items, open) {
    const done = items.filter((t) => t.status === 'completed').length;
    const pct = Math.round((done / items.length) * 100);
    const active = items.find((t) => t.status === 'in_progress');
    const rows = items.map((t, i) => {
      const mark = t.status === 'completed' ? ICON('check', 12)
        : t.status === 'in_progress' ? '<span class="spinner"></span>'
          : '<span class="todo-ring"></span>';
      const label = t.status === 'completed' ? 'Tamamlanmadı olarak işaretle' : 'Tamamlandı olarak işaretle';
      return `<li class="todo-item ${TODO_CLASS[t.status] || 'pending'}">`
        + `<button class="todo-mark" type="button" data-todo-toggle="${i}" title="${label}" aria-label="${label}" aria-pressed="${t.status === 'completed' ? 'true' : 'false'}">${mark}</button>`
        + `<span class="todo-text">${esc(t.text)}</span></li>`;
    }).join('');
    // Katlanmışken bilinmeyen tek şey "hangi adım sürüyor"dur: başlık onu
    // ikinci satırda söyler (açıkken liste zaten görünür — tekrar yazılmaz).
    const cur = active ? `<span class="todo-cur" title="Şu an: ${esc(active.text)}">${esc(active.text)}</span>` : '';
    return `
      <div class="todo-top">
        <button class="todo-head" type="button" aria-expanded="${open ? 'true' : 'false'}" title="${open ? 'Görev listesini gizle' : 'Görev listesini göster'}">
          <span class="todo-title">Görevler</span>
          <span class="todo-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
          <span class="todo-count${done === items.length ? ' done' : ''}" aria-live="polite" aria-label="${done}/${items.length} görev tamam">${done}/${items.length}</span>
          <span class="chev">${ICON('chevron', 12)}</span>
          ${cur}
        </button>
        <button class="todo-copy icon-btn" type="button" title="Listeyi Markdown olarak kopyala" aria-label="Görev listesini kopyala">${ICON('clipboard', 13)}</button>
      </div>
      <ul class="todo-list" aria-label="Görevler">${rows}</ul>`;
  }

  // Görev listesi görünürlük kuralı.
  //
  //  · Görev YOKSA → gizli (değişmedi).
  //  · Hepsi tamamlandıysa → GİZLİ: "görev bitti, çubuk kalmasın". Panel
  //    artık bilgi taşımıyor, ekranı meşgul ediyordu.
  //  · Koşu SÜRERKEN hepsi tamamlanmış olsa bile görünür kalır: model
  //    listeyi kapattıktan sonra yeni iş ekleyebilir (dalgada çalışır), o
  //    durumda panelin gidip gelmesi titremeye dönüşürdü. Koşu durunca
  //    gizlenir.
  function todoPanelHidden(view) {
    const items = todoStateOf(view);
    if (!items || !items.length) return true;
    const allDone = items.every((t) => t.status === 'completed');
    if (!allDone) return false;
    return !(view && view.id && isChatBusy(view.id));
  }

  function renderTodoPanel(view) {
    const el = $('#todoPanel');
    if (!el) return;
    const items = todoStateOf(view);
    if (todoPanelHidden(view)) {
      el.hidden = true;
      el.classList.remove('open');
      el.innerHTML = '';
      el._sig = '';
      return;
    }
    // Katlanma durumu sohbetle birlikte saklanır (README: "sohbet bazında
    // hatırlanır"); eskiden yalnız oturum belleğindeydi ve yeniden açılışta
    // kayboluyordu.
    const open = !(view && view.todoCollapsed);
    const sig = open + '|' + items.map((t) => t.status + ':' + t.text).join('\n');
    el.hidden = false;
    el.classList.toggle('open', open);
    if (el._sig === sig) return; // aynı liste: DOM'u yeniden kurma (seçim korunur)
    el._sig = sig;
    el.innerHTML = todoPanelHTML(items, open);
  }

  function toggleTodoPanel() {
    const view = activeChat() || state.draft;
    if (!view || !todoStateOf(view)) return;
    view.todoCollapsed = !view.todoCollapsed;
    persist();
    renderTodoPanel(view);
  }

  // Tur gezgini: kullanıcı sorularından solda ince çentik şeridi (reMona
  // `v4-turn-navigator` uyarlaması). Görünürlük kararı modülde (2+ tur ve
  // >=864px); burada yalnız veri verilir. Her renderChat turunda çağrılır:
  // akış sırasında yalnız son çentiğin genişliği/çalışıyor durumu tazelenir.
  function renderTurnNav(chat) {
    const nav = window.RemonaTurnNav;
    if (!nav) return;
    if (!chat) { nav.hide(); return; }
    nav.render(chat, { box: $('#messages'), running: isChatBusy(chat.id) });
  }

  // Marka yakın simge + ton: paket anahtarından TÜRETİLİR (elle tablo
  // büyütmek gerekmez); bilinen paketler okunur kalsın diye eşlenir.
  const CAP_ICONS = {
    github: 'github', gitlab: 'gitlab',
    'alibaba-cloud-cli': 'cloud', 'cloudbase-skills': 'cloud',
    'computer-use': 'monitor', 'browser-use': 'globe',
    'hyper3d-rodin': 'cube', 'tripo-3d': 'cube',
    'jupyter-notebook': 'notebook', 'unreal-engine': 'gamepad',
    documents: 'file', pdf: 'file', pdfcraft: 'file', wordcraft: 'file',
    spreadsheets: 'chart', gridcraft: 'chart',
    'accounting-and-reporting': 'chart', 'assess-credit': 'chart',
    'run-fpa': 'chart', 'model-deals': 'chart', 'pick-funds': 'chart',
    'write-research': 'file', 'read-macro': 'globe', 'watch-positions': 'monitor',
    'vet-companies': 'shield-check', 'find-clients': 'target',
    'android-emulator': 'monitor', 'ios-simulator': 'monitor',
    blender: 'cube', cadcraft: 'cube', designcraft: 'image',
    deckcraft: 'panel', presentations: 'panel', vectorcraft: 'image',
    photocraft: 'image', openpencil: 'image', excalidraw: 'image',
    soundcraft: 'mic', 'video-agent-kit': 'play', video2code: 'play',
    'typst-workbench': 'file', visualize: 'sparkle', obsidian: 'book',
    zotero: 'book', 'skill-creator': 'sparkle', 'plugin-creator': 'plug',
    'wecom-cli': 'chat', 'lark-cli': 'chat', 'dingtalk-cli': 'chat',
    'tencent-meeting-cli': 'chat',
    'code-security': 'shield-check', security: 'shield-check',
  };
  // Ürün adı: seed anahtarı çoğunlukla slug'dır (accounting-and-reporting);
  // palet reMona gibi okunur ad gösterir (Accounting and Reporting).
  const CAP_NAMES = {
    github: 'GitHub', gitlab: 'GitLab', 'alibaba-cloud-cli': 'Alibaba Cloud CLI',
    'cloudbase-skills': 'Cloudbase Skills', 'computer-use': 'Computer Use',
    'browser-use': 'Browser Use', 'hyper3d-rodin': 'Hyper3D Rodin',
    'tripo-3d': 'Tripo 3D', 'jupyter-notebook': 'Jupyter Notebook',
    'unreal-engine': 'Unreal Engine', 'accounting-and-reporting': 'Accounting and Reporting',
    'assess-credit': 'Assess Credit', 'run-fpa': 'Run FP&A', 'model-deals': 'Model Deals',
    'pick-funds': 'Pick Funds', 'write-research': 'Write Research',
    'read-macro': 'Read Macro', 'watch-positions': 'Watch Positions',
    'vet-companies': 'Vet Companies', 'find-clients': 'Find Clients',
    'android-emulator': 'Android Emulator', 'ios-simulator': 'iOS Simulator',
    designcraft: 'DesignCraft', deckcraft: 'DeckCraft', gridcraft: 'GridCraft',
    pdfcraft: 'PdfCraft', photocraft: 'PhotoCraft', vectorcraft: 'VectorCraft',
    soundcraft: 'SoundCraft', wordcraft: 'WordCraft', video2code: 'Video2Code',
    'video-agent-kit': 'Video Agent Kit', 'typst-workbench': 'Typst Workbench',
    'plugin-creator': 'Plugin Creator', 'skill-creator': 'Skill Creator',
    'wecom-cli': 'WeCom CLI', 'lark-cli': 'Lark CLI', 'dingtalk-cli': 'DingTalk CLI',
    'tencent-meeting-cli': 'Tencent Meeting CLI',
    blender: 'Blender', cadcraft: 'CADCraft', documents: 'Documents',
    spreadsheets: 'Spreadsheets', presentations: 'Presentations',
    visualize: 'Visualize', obsidian: 'Obsidian', zotero: 'Zotero', pdf: 'PDF',
  };
  // reMona palet sırası: öne çıkan eklentiler önce (görsel referans), kalanlar
  // alfabetik. Sıra yalnız GÖRÜNÜMDÜR; arama ada/açıklamaya bakar.
  const CAP_ORDER = [
    'github', 'gitlab', 'alibaba-cloud-cli', 'cloudbase-skills',
    'code-security', 'hyper3d-rodin', 'jupyter-notebook', 'unreal-engine',
  ];
  function capDisplayName(key, raw) {
    if (CAP_NAMES[key]) return CAP_NAMES[key];
    const name = String(raw || '').trim();
    if (!key.includes('-')) return key.charAt(0).toUpperCase() + key.slice(1);
    return key.split('-').map((w) => {
      const low = w.toLowerCase();
      if (low === 'cli') return 'CLI';
      if (low === '3d') return '3D';
      if (low === 'ai') return 'AI';
      if (low === 'mcp') return 'MCP';
      if (low === 'ios') return 'iOS';
      if (low === 'pdf') return 'PDF';
      if (low === 'fpa') return 'FP&A';
      return low.charAt(0).toUpperCase() + low.slice(1);
    }).join(' ');
  }
  const CAP_HUES = {
    github: 212, gitlab: 22, 'alibaba-cloud-cli': 28, 'cloudbase-skills': 205,
    'computer-use': 152, 'browser-use': 196, 'hyper3d-rodin': 276,
    'jupyter-notebook': 24, 'unreal-engine': 210, 'code-security': 140,
  };
  function capHueFor(key) {
    if (CAP_HUES[key] != null) return CAP_HUES[key];
    let h = 0;
    for (let i = 0; i < String(key || '').length; i++) h = (h * 31 + String(key).charCodeAt(i)) % 360;
    return h;
  }
  function capIconFor(key, kind) {
    if (kind === 'skill') return 'book';
    return CAP_ICONS[key] || 'plugin';
  }

  let capData = { plugins: null, skills: null, files: null, fileRoot: '', at: 0, loading: null };
  let capMode = 'all'; // all | context | plugins | skills

  function capsOf(view) {
    if (!view) return [];
    const list = window.RemonaCaps ? RemonaCaps.normalize(view.caps) : (Array.isArray(view.caps) ? view.caps : []);
    // Boş listeyi HER sohbete yazmayalım (store şişmesin): yalnız dolu ya da
    // kayıtta zaten alan varsa normalize edilmiş hâli geri yazılır.
    if (list.length || view.caps != null) view.caps = list;
    return list;
  }
  function capWorkspace() {
    const v = viewOf();
    try { return (v && (v.workspace || resolveWorkspace(v))) || state.config.workspace || ''; } catch { return (v && v.workspace) || ''; }
  }
  function capNoteFor(view) {
    try { return window.RemonaCaps ? RemonaCaps.note(view && view.caps) : ''; } catch { return ''; }
  }

  // renderCapStrip — seçilen yetenekler besteci kutusunun üstünde çip olarak
  // durur. Görünürlük seçimin kendisidir: kullanıcı neyi etkinleştirdiğini
  // menü kapandıktan sonra da görür; × kaldırır.
  // İmza: renderChat akış sırasında her karede çalışır; içerik değişmedikçe
  // innerHTML'e dokunmamak odağı ve düzeni korur.
  let capStripSig = null;
  function renderCapStrip() {
    const strip = $('#capStrip');
    if (!strip) return;
    const list = capsOf(viewOf());
    const sig = list.map((c) => [c.kind, c.key, c.name, c.hue == null ? '' : c.hue].join('\u0001')).join('\u0002');
    if (sig === capStripSig) return;
    capStripSig = sig;
    if (!list.length) {
      strip.hidden = true;
      strip.innerHTML = '';
      scheduleCtxUsage();
      return;
    }
    strip.hidden = false;
    strip.innerHTML = list.map((c) => `
      <span class="cap-chip${c.kind === 'skill' ? ' is-skill' : ''}" title="${esc(c.desc || c.name)}">
        <span class="cap-logo" style="--cap-hue:${c.hue == null ? capHueFor(c.key) : c.hue}" aria-hidden="true">${ICON(c.icon || capIconFor(c.key, c.kind), 16)}</span>
        <b>${esc(c.name)}</b>
        <span class="cap-kind">${c.kind === 'skill' ? 'beceri' : 'eklenti'}</span>
        <button type="button" class="cap-rm" data-cap-rm="${esc(c.kind + ':' + c.key)}" title="Kaldır: ${esc(c.name)}" aria-label="Kaldır: ${esc(c.name)}">${ICON('x', 14)}</button>
      </span>`).join('');
    scheduleCtxUsage();
  }


  function renderChat(opts = {}) {
    const chat = activeChat();
    // Taslak (henüz gönderilmemiş yeni sohbet) de bir görünümdür: başlık ve
    // besteci çizilir; mesaj listesi yerine karşılama kartları (boş durum)
    // görünür — aksi hâlde yeni sohbet boş bir boşluk gibi duruyordu.
    const draft = state.draft;
    const view = chat || draft;
    const hasView = !!view;

    $('#chatHeader').hidden = !hasView;
    $('#messages').hidden = !chat;
    // Tur gezgini mesaj kabuğunun DIŞINDA durur; kabuk yokken o da yok.
    const chatScroll = $('#chatScroll');
    if (chatScroll) chatScroll.hidden = !chat;
    $('#composer').hidden = !hasView;
    renderCapStrip(); // seçilen yetenek çipleri (sohbet/taslak değişince o sohbetinki)
    $('#emptyState').hidden = !!chat;
    syncTitlebarTools(); // klasör ipucu + paylaş düğmesi (sohbet yokken gizli)
    publishRemoteState(); // telefon görünümü (imza değişmedikçe yayın tekrarlanmaz)
    if (!hasView) { renderTodoPanel(null); renderSearchSelect(null); return; }

    // Alt ajan sohbeti açıksa: ana sohbete dönüş şeridi (karttan "tam kaydı aç").
    const subBanner = $('#subBanner');
    if (subBanner) {
      const bh = chat && chat.sub && window.RemonaSubagents ? window.RemonaSubagents.bannerHTML(chat) : '';
      subBanner.hidden = !bh;
      // İçerik değişmedikçe DOM'a dokunma: bu blok akışta her karede çalışır ve
      // koşulsuz innerHTML "Ana sohbete dön" düğümünü her karede yeniden
      // doğuruyordu — bas ile bırak farklı düğüme düştüğü için tıklama kaybolur,
      // şerit de yanıp söner. Durum çipi metni değişince imza değişir.
      if (!bh) {
        if (subBanner._sig) { subBanner._sig = ''; subBanner.innerHTML = ''; }
      } else if (subBanner._sig !== bh) {
        subBanner._sig = bh;
        subBanner.innerHTML = bh;
      }
    }

    // başlık: taslakta sohbet henüz oluşmadı — sabit başlık, menü kapalı
    $('#btnTitle').textContent = chat ? (chat.title || 'Yeni sohbet')
      : (draft.mode === 'agent' ? 'Yeni coder görevi' : 'Yeni sohbet');
    $('#btnTitle').classList.toggle('draft', !chat);
    $('#btnHeaderMenu').hidden = !chat;
    const badge = $('#modeBadge');
    badge.textContent = view.mode === 'agent' ? 'Coder' : 'Sohbet';
    badge.classList.toggle('coder', view.mode === 'agent');

    // model + efor + arama seçimi
    renderModels();
    renderEffortSurfaces(view);
    renderSearchSelect(view);

    // besteci araç şeridi (composer araç çubuğunun sol bölümü) İKİ modda da
    // açık: Ekle (+) menüsü sohbette görsel + dosya, coder'da dosya/hedef/iş
    // akışı sunar. Yalnız coder'a özel chipler (izin modu, çalışma alanı)
    // sohbette kapanır — şeridin tamamı gizlenirse "+" düğmesi ve menü
    // erişilemez kalıyordu (sohbette "@" tetiği görünmez menü açıyordu).
    const extras = $('#composerExtras');
    extras.hidden = false;
    const coderOnly = view.mode !== 'agent';
    $('#btnPerm').hidden = coderOnly;
    // İzin profili de coder'a özeldir (mod ile aynı eksen ailesi).
    if ($('#btnPermProfile')) $('#btnPermProfile').hidden = coderOnly;
    // Plan işaretçisi de coder'a özeldir: sohbet görünümünde izin modu yoktur,
    // işaretçi kalsaydı "Plan" düğmesi sahipsiz görünürdü.
    if (coderOnly) { const pm = $('#planMarker'); if (pm) pm.hidden = true; }
    $('#btnWs').hidden = coderOnly;
    // Ekle (+) menüsü her iki modda açıktır ve satırların TAMAMI iki modda da
    // geçerlidir: "Görseller" coder'da da eklenir (görsel görev turuyla birlikte
    // modele gider), hedef/iş akışı sohbette de anlamlıdır.
    // Görev hedefi rozeti: yalnız hedef tanımlıysa görünür (coder).
    const goalChip = $('#btnGoal');
    if (goalChip) {
      const goal = view.mode === 'agent' ? String(view.goal || '') : '';
      goalChip.hidden = !goal;
      if (goal) {
        $('#goalLabel').textContent = goal.length > 34 ? goal.slice(0, 34) + '…' : goal;
        goalChip.title = 'Görev hedefi: ' + goal + ' — düzenlemek için tıkla';
      }
    }
    const wsEff = view.mode === 'agent' ? resolveWorkspace(view) : '';
    // Bilgisayar kullanımı rozeti (reMona composer entry karşılığı):
    // · platform destekliyorsa ve kullanıcı girişi gizlemediyse GÖRÜNÜR —
    //   kapalıyken de görünür, tıklayınca açılır (reMona "idle" durumu).
    // · durum ipucu reMona tooltip'leriyle aynı dili kullanır.
    // Sohbette (chat) görünmez — masaüstü denetimi yalnız coder'da anlamlıdır.
    const pcChip = $('#btnComputerUse');
    if (pcChip) {
      const on = state.config.computerUse === true;
      const supported = state.computerSupported !== false;
      const show = supported && view.mode === 'agent' && state.config.computerComposer === true;
      pcChip.hidden = !show;
      pcChip.setAttribute('aria-pressed', on ? 'true' : 'false');
      pcChip.dataset.state = on ? 'ready' : 'idle';
      pcChip.title = on
        ? 'Bilgisayar kullanımı hazır — doğrudan ne yapmak istediğinizi yazın'
        : 'Bilgisayar kullanımı boşta — açmak için tıklayın (yalnız Full access modunda)';
    }
    // Görsel üretimi rozeti: kapı açıkken görünür (hem Sohbet hem Coder'da).
    const imgChip = $('#btnImageGen');
    if (imgChip) {
      const on = state.config.imageGen === true;
      imgChip.hidden = !on;
      imgChip.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    // Çip menüleri yalnız GÖRÜNÜM BAĞLAMI değişince kapanır (yukarıdaki
    // menuScopeKey gerekçesi): akan koşuda her karede kapatmak, menüyü açılmaz
    // kılıyordu.
    const scopeNow = (chat ? String(chat.id || '') : 'draft') + '|' + String(view.mode || '');
    if (scopeNow !== menuScopeKey) {
      menuScopeKey = scopeNow;
      closePermMenu();
    }
    if (view.mode === 'agent') {
      updatePermChip(view);
      const base = wsEff ? wsEff.split(/[\\/]/).filter(Boolean).pop() : '';
      $('#wsLabel').textContent = base ? (view.workspace ? base : 'varsayılan: ' + base) : 'klasör seç';
      $('#btnWs').title = wsEff || 'Görev için bir klasör seçin (seçtiğiniz klasör bir proje olur)';
    }
    const perm = PERM_MODES[permOf(view)];
    const hintEl = $('#hintMode');
    if (view.mode === 'agent') {
      const base = wsEff ? (wsEff.split(/[\\/]/).filter(Boolean).pop() || wsEff) : '';
      const proj = projectById(view.projectId);
      const projBit = proj ? proj.name + ' · ' : '';
      hintEl.textContent = base
        ? 'Coder · ' + projBit + perm.label + ' · araçlar: ' + base
        : 'Coder · ' + projBit + perm.label + ' — gönderince klasör seçilir (proje olur)';
      hintEl.title = (proj ? 'Proje: ' + proj.name + (projectPrimaryRoot(proj) ? ' — ' + projectPrimaryRoot(proj) : '') + '\n' : '')
        + (wsEff ? 'Araçlar bu klasörde çalışır: ' + wsEff + '\n' : '') + perm.hint;
    } else {
      // Sağlayıcı ADI ipucu satırına yazılmaz; satır yalnız ekranı belirtir
      // (adlar Ayarlar → Model ayarları'nda görünür).
      hintEl.textContent = 'Sohbet';
      hintEl.title = '';
    }
    updateRunCfgChip(view);
    // Yer tutucu tek yoldan yazılır ve koşu durumunu ATLAMAZ: koşu sürerken
    // ekran değiştirmek kuyruk ipucunu boştaki metne döndürmemeli.
    const curForHint = activeChat();
    setComposerPlaceholder(view, !!(curForHint && isChatBusy(curForHint.id)));

    // mesajlar: web'den çekilen/legacy kayıtlardaki araç çağrısı zarfları
    // bir kez timeline'a dönüştürülür — düz uzun metin yerine kart görünsün.
    view.messages.forEach(ensureTimeline);
    renderTodoPanel(view); // görev listesi: sohbetin son todo çağrısından, canlı
    const box = $('#messages');
    if (opts.jump) innerScroll.clear(); // sohbet değişti: düşünce kutusu konumları sıfır
    // Anlık yapı imzası: akışta yerinde güncelleme (patchLive) ve artımlı
    // uzlaştırma (reconcileChat) bunun üzerinden karar verir.
    const snap = paintSnap(view);
    // Akış sırasında liste yapısı değişmediyse tüm sohbeti yeniden KURMA:
    // yalnız canlı mesajın kuyruk parçasını yerinde güncelle. Tam innerHTML
    // yeniden kurulumu uzun sohbette her akış karesinde O(geçmiş) DOM/layout
    // maliyeti çıkarıyor ve kaydırmayı takıyordu.
    if (!opts.jump && paint.chatId === view.id && paint.sig === snap.sig && patchLive(view, box)) {
      watchStick(box);
      updateScrollDown();
      renderTurnNav(chat);
      updateSendButton();
      return;
    }
    // En alttaysak yeni içeriği takip et; kullanıcı yukarı kaydırdıysa en üstte
    // görünen mesajı referans alıp okuma noktasını sabit tut.
    const keepBottom = !!opts.jump || !!opts.forceBottom || stickBottom;
    const anchor = keepBottom ? null : captureAnchor(box);
    // Yapı değişti: tüm listeyi yeniden kurmak yerine önce artımlı uzlaştırma
    // dene (flash'sız). Uyuşmazsa güvenli yedeğe — tam render — düş.
    // `jump` yalnız KAYDIRMA isteğidir (dibe in, iç kaydırma konumlarını
    // sıfırla) — artımlı yolu kapatmaz. Eskiden jump artımlı yolu tamamen
    // kapatıyordu; alt ajan devri gibi AYNI sohbet içindeki çağrılar listeyi
    // baştan kurup kart düğümlerini öldürüyordu (tıklama/yazı kaybı, bas→bırak
    // kopması). Sohbet değiştiyse reconcileChat zaten false döner (chatId
    // uyuşmazlığı) ve aşağıdaki tam render'a düşülür.
    if (reconcileChat(view, box, snap)) {
      if (keepBottom) {
        box.scrollTop = box.scrollHeight;
        stickBottom = true;
      } else {
        restoreAnchor(box, anchor);
      }
      restoreInnerScroll(box);
      watchStick(box);
      updateScrollDown();
      renderTurnNav(chat);
      updateSendButton();
      return;
    }
    box.innerHTML = view.messages.map((m, i) => messageHTML(m, i, view, snap.workers)).join('')
      + revertStripHTML(view);
    if (keepBottom) {
      box.scrollTop = box.scrollHeight;
      stickBottom = true;
    } else {
      restoreAnchor(box, anchor);
    }
    restoreInnerScroll(box);
    watchStick(box);
    updateScrollDown();
    renderTurnNav(chat);
    updateSendButton();
    renderAttStrip();      // bekleyen görseller (sohbet değişince o sohbetinki)
    hydrateAttImages();    // ekli görsellerin data URL'lerini tembel yükle
    // Yeni tam boyama: artımlı yolun hangi yapıyı gördüğünü kaydet ve canlı
    // kuyruk parçasının DOM'a yazılmış uzunluğunu başlat.
    paint = snap;
    primePaint(view);
  }

  // ── artımlı boyama (akış) ────────────────────────────────────────────────
  // paint: DOM'un şu an gösterdiği yapı + kuyruk parçalarına yazılmış uzunluk.
  let paint = { chatId: null, sig: '', len: new Map(), at: 0 };
  let tailFlushTimer = null;

  // ── yapı imzaları ────────────────────────────────────────────────────────
  // İmza üç katmana ayrılır: KABUK (başlık/agent/legacy/gruplar), PARÇALAR
  // (zaman çizelgesi; metin UZUNLUĞU dışarıda — akışta yerinde büyür) ve KUYRUK
  // (içerik aynası/yazıyor/hata/meta). Yapı değişince tüm listeyi yeniden
  // kurmak yerine yalnız değişen katman/mesaj güncellenir (reconcileChat).
  const SIG_SEP = '\u0001';
  const SHELL_SEP = '\u0002';
  const MSG_SEP = '\u0003';

  // Görünür (render edilen) bir önceki mesajın rolü: tüketilmiş ayna mesajları
  // ([Araç sonuçları] / fold kopyası) ve gizlenen alt ajan raporları atlanır.
  // Böylece çekilen coder kayıtlarında araya giren gizli mesajlar asistan
  // dizisini bölmez; kimlik başlığı yalnız dizinin İLK mesajında görünür.
  //
  // Her mesaj için geriye tarama O(n²) yapıyordu (uzun, gizli mesajlı çekilmiş
  // kayıtlarda kare başına binlerce adım). Roller sohbet başına TEK geçişte
  // önceden hesaplanır; uzunluk değişince (yeni mesaj) yenilenir.
  const visibleRoleCache = new WeakMap(); // chat -> {len, roles}
  function prevVisibleRole(chat, idx) {
    let c = visibleRoleCache.get(chat);
    if (!c || c.len !== chat.messages.length) {
      const roles = new Array(chat.messages.length).fill('');
      let last = '';
      for (let i = 0; i < chat.messages.length; i++) {
        roles[i] = last;
        const p = chat.messages[i];
        if (p && !(p.meta && (p.meta.consumed || (p.role === 'user' && p.meta.subReport)))) {
          last = p.role;
        }
      }
      c = { len: chat.messages.length, roles };
      visibleRoleCache.set(chat, c);
    }
    return c.roles[idx] || '';
  }

  function partCtx(m, idx, chat, streaming, lastIdx) {
    const meta = m.meta || {};
    const partsList = Array.isArray(m.timeline) ? m.timeline : [];
    const live = streaming && idx === lastIdx && !meta.doneAt;
    // Asistan dizisinin devamı mı? (Bir önceki GÖRÜNÜR mesaj da asistansa
    // kimlik başlığı tekrarlanmaz; alt ajan kabı kendi etiketini korur.)
    const cont = m.role === 'assistant' && !meta.subContainer && prevVisibleRole(chat, idx) === 'assistant';
    // Canlı düşünce = KUYRUKTAKİ parça. Metin/araç başladıysa düşünme
    // bitmiştir: satırda "düşünüyor…" kalmaz, sabit süreye döner; açık blok da
    // kapanır. Kapanış burada (render anında) yapılır — parçayı ekleyen tüm
    // yollar (chat/agent, appendPart/doğrudan push) tek noktadan kapsanır;
    // akış her olayda render tetiklediği için geçiş anında yakalanır.
    const tail = partsList[partsList.length - 1];
    const lastLiveReasoningIdx = (tail && tail.kind === 'reasoning' && (tail.text || '').trim())
      ? partsList.length - 1 : -1;
    if (live) {
      partsList.forEach((p, t) => {
        if (p.kind === 'reasoning' && p.autoOpen && t !== lastLiveReasoningIdx) collapseReasoningPart(p);
      });
    }
    const groups = toolGroupsOf(m).filter((g) => g.items.length >= 2);
    const groupedIdxs = new Set();
    const groupFirst = new Map();
    groups.forEach((g) => { groupFirst.set(g.first, g); g.idxs.forEach((i) => groupedIdxs.add(i)); });
    const hasReasoningPart = partsList.some((p) => p.kind === 'reasoning' && (p.text || '').trim());
    const sawTextPart = partsList.some((p) => p.kind === 'text' && (p.text || '').trim());
    // Koşu katmanı ("worker"): YALNIZ bitmiş coder turunda kurulur. Akan koşuda
    // döküm düz akar — katlanacak bir şey yok, onay/soru kartları da açıkta
    // kalmalı. meta.running koşu boyunca yazılıdır ve bitişte silinir; koşu
    // biter bitmez döküm tek bloğa toplanır.
    const run = isWorkerRun(m, partsList);
    const runOpen = run ? runOpenOf(m, partsList) : true;
    return { partsList, live, lastLiveReasoningIdx, groupedIdxs, groupFirst, hasReasoningPart, sawTextPart, cont, run, runOpen };
  }

  // Koşu katmanı ("worker") açık mı? Sıra: kullanıcı seçimi > bekleyen onay/soru
  // kartı (karar verilene kadar görünür kalmalı) > olağan dışı son (hata,
  // durdurma, kesinti) > varsayılan KAPALI. Biten koşunun iş dökümü katlanır;
  // sonuç metni başlığın altında açıkta kalır (runLastHTML).
  function runOpenOf(m, partsList) {
    if (m.uiRunOpen !== undefined) return !!m.uiRunOpen;
    if (m.meta && (m.meta.error || m.meta.stopped || m.meta.interrupted)) return true;
    return partsList.some((p) => (p.kind === 'approval' || p.kind === 'question') && p.status === 'pending');
  }

  // Koşu katmanı ("worker") taşıyan mesaj mı? Biten coder turunun iş dökümü tek
  // bloğa toplanır ve başlık tıklanınca açılır. Karar TEK yerde durur: hem parça
  // bağlamı (partCtx) hem kullanıcı mesajındaki worker noktaları buradan sorar.
  function isWorkerRun(m, partsList) {
    const meta = m.meta || {};
    return m.role === 'assistant' && !meta.subContainer && !!meta.agent &&
      (partsList || (Array.isArray(m.timeline) ? m.timeline : [])).length > 0 && !meta.running;
  }

  // Hangi istem hangi koşuları BAŞLATTI: kullanıcı mesajı indeksi → koşu mesajı
  // indeksleri (koşu sırasıyla). Kullanıcı mesajının yanındaki nokta sayısı bu
  // eşlemeden doğar: alt ajan devri + sentez turu aynı isteme iki nokta bırakır.
  // Tüketilmiş ayna mesajları ve alt ajan rapor satırları istem SAYILMAZ —
  // nokta, istemi gerçekten YAZAN mesajın yanında durur.
  function workerOwners(chat) {
    const map = new Map();
    let owner = -1;
    chat.messages.forEach((m, i) => {
      const meta = m.meta || {};
      if (meta.consumed) return;
      if (m.role === 'user') {
        if (!meta.subResults) owner = i;
        return;
      }
      if (!isWorkerRun(m) || owner < 0) return;
      const list = map.get(owner);
      if (list) list.push(i); else map.set(owner, [i]);
    });
    return map;
  }

  // Nokta listesinin imzası: bir koşu bitince etiketi (süre · adım) değişir →
  // kullanıcı mesajı yeniden basılır, nokta güncellenir. Nokta sayısı da kabuğun
  // parçasıdır: koşu bitmeden nokta yoktur, bitince çıkar.
  function workerSig(list, chat) {
    if (!list.length) return '0';
    return list.map((mi) => {
      const m = chat.messages[mi] || {};
      const ag = (m.meta && m.meta.agent) || {};
      return mi + ':' + (ag.duration_ms || 0) + ':' + (ag.steps || 0);
    }).join(',');
  }

  // Kullanıcı mesajının yanındaki tek worker noktası: o istemle başlayan koşuya
  // götürür. İpucu koşunun özetini taşır (süre · adım) — nokta tek başına hangi
  // koşu olduğunu söyleyemez, ipucu ve aria etiketi söyler.
  function workerDotHTML(chat, mi, n, total) {
    const m = chat.messages[mi] || {};
    const ag = (m.meta && m.meta.agent) || {};
    const bits = [];
    if (typeof ag.duration_ms === 'number') bits.push(fmtSecs(ag.duration_ms));
    if (typeof ag.steps === 'number') bits.push(ag.steps + ' adım');
    const label = (total > 1 ? 'Worker ' + (n + 1) : 'Worker') + (bits.length ? ' · ' + bits.join(' · ') : '');
    return `<button type="button" class="uw-dot" data-worker-dot="${mi}"` +
      ` title="${esc(label)} — koşunun başına git" aria-label="${esc(label)}: koşunun başına git"></button>`;
  }

  // Koşunun SON ÇIKTI METNİ: en sondaki metin parçası. Katlanmış worker'ın
  // altında bu yazı kalır — döküm gizlense de sonuç okunur. Metin parçası
  // yoksa '' döner (eski kayıtlarda sonuç, kuyrukta basılan içerik aynasıdır
  // ve o zaten katlanmaz).
  function runLastHTML(m, idx, ctx) {
    const list = ctx.partsList;
    let text = '';
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i];
      if (p.kind === 'text' && String(p.text || '').trim()) { text = String(p.text); break; }
    }
    if (!text.trim()) return '';
    return `<div class="msg-body run-last" data-run-last="${idx}" dir="auto">${md(text, { cites: citesOf(m) })}</div>`;
  }

  // Koşunun DEĞİŞTİRDİĞİ dosyalar. Birincil kaynak ana süreçtir: tur sonunda
  // dokunulan yollar anlık görüntüyle karşılaştırılır, içeriği değişenler
  // `files_changed` olarak koşu yüküne konur (→ meta.agent). Eski kayıtlarda bu
  // alan yoktur: o zaman yazma/düzenleme çağrılarının KENDİ yollarından
  // türetilir — "hangi dosyalara dokunuldu" sorusunun kayıttaki tek kanıtı odur.
  // Yol biçimi TEK yerde: liste, satır sayıları ve tıklama aynı yolu kullanmalı.
  function normRunPath(raw) {
    return String(raw == null ? '' : raw).replace(/\\/g, '/').trim();
  }

  // Sayı alanı: negatif/ondalık/NaN düşer, tavan 999999 (kayıt şişmesin).
  function rfNum(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(Math.round(n), 999999);
  }

  // Akıştan gelen `files_diff` kayda girmeden süzülür.
  function sanitizeFilesDiff(raw) {
    const out = {};
    let n = 0;
    for (const key of Object.keys(raw || {})) {
      if (n >= 200) break;
      const p = normRunPath(key);
      const s = raw[key];
      if (!p || !s || typeof s !== 'object') continue;
      const add = rfNum(s.add);
      const del = rfNum(s.del);
      if (!add && !del) continue;
      out[p] = { add, del };
      n++;
    }
    return out;
  }

  function runChangedFiles(m) {
    const uniq = (list) => {
      const seen = new Set();
      const out = [];
      for (const raw of list) {
        const p = normRunPath(raw);
        if (!p || seen.has(p)) continue;
        seen.add(p);
        out.push(p);
      }
      return out;
    };
    const ag = (m.meta && m.meta.agent) || {};
    if (Array.isArray(ag.files_changed) && ag.files_changed.length) return uniq(ag.files_changed);
    const out = [];
    for (const p of (Array.isArray(m.timeline) ? m.timeline : [])) {
      if (!p || p.kind !== 'tool') continue;
      const a = argsObj(p.args);
      if (!a) continue;
      if (p.name === 'write_file' || p.name === 'edit_file') {
        const one = a.path != null ? a.path : (a.file_path != null ? a.file_path : a.file);
        if (one) out.push(one);
      } else if (p.name === 'patch') {
        // Yamada yollar YALNIZ başlıklarda yazılıdır: ekle/güncelle/sil + taşıma.
        const raw = String(a.patch_text == null ? '' : a.patch_text);
        let mm;
        const touch = /\*\*\*\s*(?:Add|Update|Delete)\s+File:\s*(.+)/g;
        while ((mm = touch.exec(raw)) !== null) out.push(mm[1]);
        const move = /\*\*\*\s*Move to:\s*(.+)/g;
        while ((mm = move.exec(raw)) !== null) out.push(mm[1]);
      }
    }
    return uniq(out);
  }

  // Dosya başına +eklenen/−silinen SATIR. Birincil kaynak ana süreçtir
  // (`meta.agent.files_diff`): tur sonunda dosyanın GERÇEK önce/sonra içeriği
  // karşılaştırılır, yani sayı kullanıcının `git diff --stat` sütunudur. Eski
  // kayıtlarda alan yoktur → araç kayıtlarının KENDİ farkından türetilir ve
  // bu, araç satırındaki rozetle AYNI hesaptır (`toolDiffParts`, patch
  // blokları): alt bilgi satırdaki sayıyla çelişmez.
  // Önbellek WeakMap'te: mesaj nesnesine yazılan alan kayda sızardı.
  const rfStatsCache = new WeakMap();

  function runFileStats(m) {
    const ag = (m.meta && m.meta.agent) || {};
    const tl = Array.isArray(m.timeline) ? m.timeline : [];
    const tail = tl.length ? tl[tl.length - 1] : null;
    // Ucuz anahtar: koşu biterken timeline kuyruğu ve durum alanları değişir,
    // sonrasında kayıt sabittir. Böylece LCS her boyamada yeniden koşmaz.
    const key = [ag.files_diff ? 1 : 0, tl.length,
      tail ? String(tail.id || '') + String(tail.status || '') : '',
      String(ag.steps || 0) + ':' + String(ag.reason || '')].join('|');
    const hit = rfStatsCache.get(m);
    if (hit && hit.key === key) return hit.stats;

    const stats = Object.create(null);
    if (ag.files_diff && typeof ag.files_diff === 'object') {
      for (const [p, s] of Object.entries(ag.files_diff)) {
        const path = normRunPath(p);
        if (!path || !s || typeof s !== 'object') continue;
        const add = rfNum(s.add);
        const del = rfNum(s.del);
        if (add || del) stats[path] = { add, del };
      }
    }
    // Türetim: alan yoksa ya da bir dosyayı kapsamıyorsa araç kayıtlarından.
    const SD = window.RemonaStreamDiff;
    // Birincil kaynak bir yolu ZATEN kapsıyorsa türetim ona dokunmaz: yoksa
    // aynı iş iki kez toplanır (sunucudan +12, satırdan +4 → +16).
    const derived = new Set();
    const bump = (raw, add, del) => {
      const p = normRunPath(raw);
      if (!p || (!add && !del)) return;
      if (stats[p] && !derived.has(p)) return;
      derived.add(p);
      const cur = stats[p] || { add: 0, del: 0 };
      stats[p] = { add: cur.add + add, del: cur.del + del };
    };
    for (const part of tl) {
      if (!part || part.kind !== 'tool') continue;
      // Yarım/reddedilen çağrı sayıya girmez: "yapıldı" izlenimi vermesin.
      if (part.status && part.status !== 'ok' && part.status !== 'done') continue;
      const a = argsObj(part.args);
      if (!a) continue;
      if (part.name === 'patch') {
        if (!SD || typeof SD.blocksFromPatch !== 'function') continue;
        for (const b of SD.blocksFromPatch(String(a.patch_text == null ? '' : a.patch_text))) {
          bump(b.path, rfNum(b.adds), rfNum(b.dels));
        }
        continue;
      }
      if (part.name !== 'write_file' && part.name !== 'edit_file') continue;
      const d = toolDiffParts(part);
      if (!d || d.tooBig) continue;
      bump(a.path != null ? a.path : (a.file_path != null ? a.file_path : a.file), rfNum(d.adds), rfNum(d.dels));
    }
    rfStatsCache.set(m, { key, stats });
    return stats;
  }

  // +/− rozeti: sıfır olan tarafın METNİ yazılmaz (araç satırıyla aynı kural),
  // ama hücresi boş da bırakılmaz — iki hücre de çizilir ki sayılar alt alta
  // aynı sütunda dursun ("yalnız −2" satırı sayıyı sağa kaydırıyordu).
  function rfStatChip(st) {
    if (!st || (!st.add && !st.del)) return '';
    const add = st.add > 0 ? `+${st.add}` : '';
    const del = st.del > 0 ? `-${st.del}` : '';
    return `<span class="tool-diffchip"><span class="dc-add">${add}</span><span class="dc-del">${del}</span></span>`;
  }

  function rfStatNote(st) {
    if (!st) return '';
    const bits = [];
    if (st.add > 0) bits.push(`+${st.add}`);
    if (st.del > 0) bits.push(`-${st.del}`);
    // Kapsam ipucu: bu sayı İŞLEM değil KOŞU toplamıdır — araç satırındaki
    // rozet tek çağrının farkını gösterir, ikisi aynı dosyada farklı olabilir.
    return bits.length ? ` · koşu neti ${bits.join(' ')} satır` : '';
  }

  // Koşunun ALT BİLGİSİ: değişen dosyalar. Döküm katlanınca da görünür kalır —
  // sonuç metniyle birlikte koşunun ÇIKTISI odur ("worker bitti, ne değişti").
  // Satır başına bir yol: dosya adı parlak, klasör soluk (araç satırının yol
  // diliyle aynı). Satır tıklanabilir: dosya yan panelde açılır.
  // Liste 8 satırda kesilir: onlarca dosya değişen koşularda alt bilgi mesajı
  // yutuyordu. Kalanı tek satırlık "Daha fazla göster (n)" anahtarının
  // arkasında durur. Açılma durumu OTURUMLUKTUR (kenar çubuğundaki görev
  // listesiyle aynı kural): mesaj NESNESİNE bağlı bir WeakSet'te tutulur —
  // kayda yazılmaz, yeniden boyamada korunur, kayıt yeniden yüklenince kısalır.
  const RUN_FILES_LIMIT = 8;
  const rfOpenSet = new WeakSet();

  // Anahtar: gizli dosya varsa "Daha fazla göster (n)", liste zaten açıksa
  // "Daha az göster". Sınırı aşmayan koşuda hiç çizilmez.
  // Kapalı hâlde ipucu YOK: etiket zaten "3 tane daha" diyor, aynı şeyi ikinci
  // kez söylemek hem gürültü hem de gereksiz bir çeviri dizesi olurdu.
  function runFilesMoreHTML(m, hidden, total) {
    if (hidden > 0) {
      return `<button type="button" class="rf-more" data-run-more="1" aria-expanded="false">` +
        `Daha fazla göster (${hidden})</button>`;
    }
    if (rfOpenSet.has(m) && total > RUN_FILES_LIMIT) {
      return `<button type="button" class="rf-more" data-run-more="1" aria-expanded="true" ` +
        `title="Listeyi kısalt">Daha az göster</button>`;
    }
    return '';
  }

  function runFilesHTML(m, idx) {
    const files = runChangedFiles(m);
    if (!files.length) return '';
    const stats = runFileStats(m);
    const shown = rfOpenSet.has(m) ? files : files.slice(0, RUN_FILES_LIMIT);
    const more = runFilesMoreHTML(m, files.length - shown.length, files.length);
    const rows = shown.map((p) => {
      const cut = p.lastIndexOf('/');
      const name = cut > 0 ? p.slice(cut + 1) : p;
      const dir = cut > 0 ? p.slice(0, cut + 1) : '';
      const st = stats[p] || null;
      return `<button type="button" class="rf-file" data-run-file="${esc(p)}" title="${esc(p)}${esc(rfStatNote(st))} — dosyayı aç">` +
        `<span class="rf-path"><span class="tool-file">${esc(name)}</span>${dir ? `<span class="tool-dir">${esc(dir)}</span>` : ''}</span>` +
        rfStatChip(st) + `</button>`;
    }).join('');
    return `<div class="run-files" data-run-files="${idx}">` +
      `<div class="rf-head"><span class="rf-label">Değişen dosyalar</span><span class="as-chip">${files.length}</span></div>` +
      `<div class="rf-list">${rows}</div>` +
      more +
      `</div>`;
  }

  // ── B06 · sonuç (teslim) kartı ──────────────────────────────────────────
  // Plan §04 "Örnek teslim kartı" + §05 Kanıt: biten koşunun değişikliği,
  // test kanıtı, kanıtlanmamış bölümü, süresi, harcaması ve (varsa) izin
  // reddi TEK kartta özetlenir. Alanlar MEVCUT kayıttan okunur — meta.agent
  // (süre/adım/araç/dosya), meta.cost (harcama), timeline tool kartlarındaki
  // testResult (B02) ve profil reddi sonuçları (B04). Ajan tarafına yeni
  // bağlantı EKLENMEZ.
  //
  // Dürüstlük kuralı (plan: "Kanıtı olmayan satır yeşil görünmez"): kanıtı
  // 'pass' olmayan satır yeşil renk ve ✓ simgesi ALMAZ; durum sözcükle de
  // yazılır (doğrulanmadı/başarısız) — renk tek başına sinyal değildir.
  // Test kanıtı hiç yoksa kart açıkça "test kanıtı yok" der ve genel karar
  // yeşile dönmez.
  //
  // Klavye: kart başlığı ve her satır <button>'dır — Tab odaklar, Enter/Space
  // açar/kapatır; Esc açık satırları, açık satır yoksa kartı kapatır (bkz.
  // #messages keydown). Odak halkası CSS'te (:focus-visible) görünür.
  // >>> resultcard-model — tools/resultcard-check.mjs bu aralığı vm'de çalıştırır
  const RC_EVIDENCE = { pass: 'doğrulandı', fail: 'başarısız', unverified: 'doğrulanmadı' };
  const RC_VERDICT = { pass: 'doğrulandı', fail: 'başarısız', partial: 'kısmi', none: 'test kanıtı yok', stopped: 'durduruldu' };

  // B02 `reason` kodları → kullanıcı sözcüğü (sözlük anahtarıyla aynı metin).
  const RC_REASONS = {
    'zero-tests': 'sıfır test',
    'skipped-only': 'yalnız atlanan test',
    skipped: 'atlanan test var',
    'no-passed': 'geçen test yok',
    unparseable: 'ayrıştırılamadı',
    timeout: 'zaman aşımı',
    'exit-nonzero': 'çıkış kodu ≠ 0',
    'exit-unknown': 'çıkış kodu bilinmiyor',
    failed: 'test düştü',
  };

  function rcNum(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(Math.round(n), 999999);
  }

  // C01 — kabul ölçütleri. Kart yalnız GÖSTERİR: kabul kararı
  // providers/criteria.js raporu ve A08 `accepted` olayınındır. Onay yalnız
  // AYNI `criteriaVersion`a bağlıysa geçerlidir; küme sürümü değişmişse eski
  // onay kartta da GEÇERSİZ görünür (sahte yeşil yok).
  const RC_CRITERIA_STATUS = {
    accepted: 'karşılandı',
    criteria_missing: 'zorunlu ölçüt yok',
    approval_invalid: 'onay geçersiz',
    criteria_unmet: 'karşılanmadı',
    pending: 'kanıt bekliyor',
  };
  const RC_CRITERION_STATUS = {
    satisfied: 'karşılandı',
    unsatisfied: 'başarısız',
    unverified: 'doğrulanmadı',
    'missing-evidence': 'kanıt yok',
  };

  function rcCriteriaMeta(raw, approvalRaw) {
    if (!raw || typeof raw !== 'object') return null;
    const list = Array.isArray(raw.criteria) ? raw.criteria : [];
    if (!list.length && !raw.criteriaVersion) return null;
    const items = [];
    for (const c of list) {
      if (!c || typeof c !== 'object') continue;
      const id = String(c.criterionId == null ? '' : c.criterionId).slice(0, 120);
      if (!id) continue;
      items.push({
        criterionId: id,
        required: c.required === true,
        kind: String(c.kind == null ? '' : c.kind).slice(0, 40),
        // C04 — hedef çözümleyici `testRef`/`text` ister; kart yalnız TAŞIR.
        testRef: String(c.testRef == null ? '' : c.testRef).slice(0, 300),
        text: String(c.text == null ? '' : c.text).slice(0, 400),
        version: rcNum(c.version),
        reviewer: String(c.reviewer == null ? '' : c.reviewer).slice(0, 120),
      });
    }
    const required = items.filter((i) => i.required).length;
    const approval = approvalRaw && typeof approvalRaw === 'object' ? {
      criteriaVersion: String(approvalRaw.criteriaVersion == null ? '' : approvalRaw.criteriaVersion).slice(0, 80),
      approvedBy: String(approvalRaw.approvedBy == null ? '' : approvalRaw.approvedBy).slice(0, 120),
    } : null;
    const version = String(raw.criteriaVersion == null ? '' : raw.criteriaVersion).slice(0, 80);
    const approvalState = !approval ? 'none'
      : (approval.criteriaVersion && approval.criteriaVersion === version) ? 'valid' : 'invalid';
    // Ajanın bıraktığı rapor yalnız AYNI sürüme bağlıysa gösterilir.
    const rep = raw.report && typeof raw.report === 'object'
      && String(raw.report.criteriaVersion || '') === version ? raw.report : null;
    const statusById = {};
    if (rep && Array.isArray(rep.items)) {
      for (const it of rep.items) {
        if (!it || typeof it !== 'object') continue;
        const id = String(it.criterionId || '');
        if (id) statusById[id] = {
          status: String(it.status || ''),
          reason: String(it.reason || ''),
          // C02 — kapsam eskimesi: rapor `stale:<boyut>` taşır; kartta yalnız
          // gösterilir (kabul kararı yine criteria.js/A08'in).
          evidenceStatus: String(it.evidenceStatus || ''),
        };
      }
    }
    let status;
    if (required === 0) status = 'criteria_missing';
    else if (approvalState === 'invalid') status = 'approval_invalid';
    else if (rep && (rep.status === 'accepted' || rep.status === 'criteria_unmet' || rep.status === 'criteria_missing')) status = rep.status;
    else status = 'pending';
    return { version, items, required, optional: items.length - required, approval, approvalState, status, statusById };
  }

  // C04 — kabul maddesi hedefleri. Her madde satırı bir <button>'dır; tıklama
  // paneli açar. Panelde TAM İKİ yuva vardır: "Kod satırı" ve "Test". Yuva
  // gerçek hedef taşıyorsa <button> olur (Tab/Enter/Space native); hedef
  // çözülemediyse aynı yuva <div role="note"> olarak NEDENİ yazar — satır
  // uydurulmaz, sahte bir tıklama hedefi çizilmez.
  const RC_TARGET_OLD = 'eski sürüm açılır';
  const RC_TARGET_MISSING = {
    'source:none': 'değişen dosya yok',
    'source:ambiguous': 'birden çok dosya eşleşiyor',
    'source:file-missing': 'dosya bulunamadı',
    'source:no-change-record': 'değişiklik kaydı yok',
    'source:unmapped': 'satır eşlenemedi',
    'source:unchanged': 'değişiklik yok',
    'source:deleted-no-snapshot': 'eski sürüm kaydı yok',
    'source:unreadable': 'dosya okunamadı',
    'test:none': 'test başvurusu yok',
    'test:file-missing': 'test dosyası yok',
    'test:ambiguous': 'test eşleşmesi belirsiz',
    'test:name-not-found': 'test adı bulunamadı',
    'test:unresolved': 'test çözümlenemedi',
    'test:not-applicable': 'bu ölçüt türünde test dosyası yok',
    'old:missing-snapshot': 'eski sürüm kaydı yok',
    'snapshot:missing': 'anlık görüntü yok',
  };

  function rcDomId(s) {
    return String(s == null ? '' : s).replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 60) || 'x';
  }

  function rcTargetMissing(kind, targets) {
    const list = targets && Array.isArray(targets.missing) ? targets.missing : [];
    const hit = list.find((code) => String(code).indexOf(kind + ':') === 0);
    return RC_TARGET_MISSING[hit] || 'hedef bulunamadı';
  }

  function rcTargetSlotHTML(kind, label, target, targets) {
    const t = target && typeof target === 'object' && target.file ? target : null;
    if (!t) {
      return `<div class="rc-target rc-target-missing" data-rc-target="${kind}" role="note">` +
        `<span class="rc-target-kind">${esc(label)}</span>` +
        `<span class="rc-target-why">${esc(rcTargetMissing(kind, targets))}</span>` +
        `</div>`;
    }
    const loc = t.file + (t.line ? ':' + t.line : '');
    const old = kind === 'source' && t.deleted && targets && targets.oldVersion;
    // Erişilebilir ad GÖRÜNÜR metinden gelir (etiket ayrı düğümde çevrilir);
    // `title` yalnız teknik dosya:satır taşır — çevrilmemiş birleşik metin yok.
    return `<button type="button" class="rc-target" data-rc-target="${kind}" title="${esc(loc)}">` +
      `<span class="rc-target-kind">${esc(label)}</span>` +
      `<span class="rc-target-loc">${esc(loc)}</span>` +
      (t.snippet ? `<span class="rc-target-snip" dir="auto">${esc(t.snippet)}</span>` : '') +
      (old ? `<span class="rc-target-note">${esc(RC_TARGET_OLD)}</span>` : '') +
      `</button>`;
  }

  // Panel gövdesi: her zaman TAM İKİ yuva (kaynak + test). Çağıran, çözümleyici
  // sonucunu `targets` olarak verir; çözüm yokken de iki yuva çizilir ve neden
  // yazılır (ölü tıklama hedefi yok).
  function rcTargetsHTML(criterionId, targets) {
    const t = targets && typeof targets === 'object' ? targets : {};
    return rcTargetSlotHTML('source', 'Kod satırı', t.source, t) +
      rcTargetSlotHTML('test', 'Test', t.test, t);
  }

  // Yükleme hâli de TAM İKİ yuva çizer: panel açıldığı ilk karede bile sözleşme
  // ("iki hedef yuvası") bozulmaz; sonuç gelince aynı iki yuva doldurulur.
  function rcTargetsLoadingHTML() {
    const note = 'hedefler çözülüyor…';
    return `<div class="rc-target rc-target-missing" data-rc-target="source" role="note">` +
      `<span class="rc-target-kind">Kod satırı</span><span class="rc-target-why">${esc(note)}</span></div>` +
      `<div class="rc-target rc-target-missing" data-rc-target="test" role="note">` +
      `<span class="rc-target-kind">Test</span><span class="rc-target-why">${esc(note)}</span></div>`;
  }

  // Test kaydı SÜZÜLÜR: bozuk/eksik kayıt asla 'pass' görünmez (bilinmeyen
  // kanıt 'unverified'a düşer). B02 `pass` değişmezleri TÜKETİCİDE de
  // doğrulanır: tanınan koşucu + ayrıştırılabilir özet + en az bir geçen test
  // + düşen/atlanan yok + çıkış 0. Kayıt bu değişmezleri taşımıyorsa pass
  // iddiası kabul EDİLMEZ (eski/bozuk kayıt yeşil gösteremez).
  function rcTestRecord(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = {
      kind: raw.kind === 'test' ? 'test' : 'non_test',
      runner: String(raw.runner == null ? '' : raw.runner).slice(0, 40),
      testsRun: rcNum(raw.testsRun),
      passed: rcNum(raw.passed),
      failed: rcNum(raw.failed),
      skipped: rcNum(raw.skipped),
      parseable: raw.parseable === true,
      exitCode: Number.isInteger(raw.exitCode) ? raw.exitCode : null,
      evidence: raw.evidence === 'pass' || raw.evidence === 'fail' ? raw.evidence : 'unverified',
      reason: String(raw.reason == null ? '' : raw.reason).slice(0, 40),
    };
    const passOk = rec.kind === 'test' && rec.parseable && rec.testsRun >= 1 && rec.passed >= 1
      && rec.failed === 0 && rec.skipped === 0 && rec.exitCode === 0;
    if (rec.evidence === 'pass' && !passOk) {
      rec.evidence = 'unverified';
      rec.reason = rec.reason === 'ok' ? 'unparseable' : rec.reason;
    }
    return rec;
  }

  // Profil reddi (B04): ret sonucunun görünen adı ve gövdesi birlikte okunur.
  // Yalnız hata durumundaki kartlar adaydır; gövde "İZİN VERİLMEDİ" önekiyle
  // başlar ve gerekçe parantez içindedir.
  function rcDenialOf(part) {
    if (!part || part.kind !== 'tool' || part.status !== 'err') return null;
    const disp = String(part.display == null ? '' : part.display);
    const body = String(part.output == null ? '' : part.output);
    const dm = /—\s*izin profili:\s*([^\s]+)\s*$/.exec(disp);
    const rm = /^İZİN VERİLMEDİ \(([^)]*)\)/.exec(body);
    if (!dm && !rm) return null;
    const reason = rm ? rm[1] : '';
    const pm = /^profil:\s*([^\s—]+)/.exec(reason);
    return {
      tool: String(part.name == null ? '' : part.name),
      profile: dm ? dm[1] : (pm ? pm[1] : ''),
      reason,
    };
  }

  // ── C09 · tarayıcı kanıtı ────────────────────────────────────────────────
  // İki ZORUNLU genişlik (390 + 1280) için önce/sonra görüntüleri, etkileşim
  // adımları ve doğrulama kararı aynı kayıttan gösterilir. Veri yolu
  // `meta.browserEvidence`: bir kayıt ya da `providers/browser-evidence.js`
  // okuma çıktısı ({record, status, verdict, reasons, images}) listesidir.
  // Kanıt yoksa satır ÇİZİLMEZ. Kanıtı 'pass' olmayan satır yeşil renk ve ✓
  // simgesi ALMAZ; durum sözcükle de yazılır (B06 dürüstlük kuralı).
  const RC_BROWSER_WIDTHS = [390, 1280];
  const RC_BROWSER_VERDICT = {
    pass: 'doğrulandı',
    fail: 'başarısız',
    unverified: 'doğrulanmadı',
    invalid: 'geçersiz',
    stale: 'eski kanıt',
  };
  // Gerekçe kodları providers/browser-evidence.js ile aynı aile adlarını taşır.
  const RC_BROWSER_REASONS = {
    width_missing: 'genişlik eksik',
    width_extra: 'fazladan genişlik',
    width_duplicate: 'yinelenen genişlik',
    width_invalid: 'genişlik geçersiz',
    before_missing: 'önce görüntüsü yok',
    after_missing: 'sonra görüntüsü yok',
    steps_empty: 'etkileşim adımı yok',
    url_missing: 'adres yok',
    source_unbound: 'kaynak sürümü bağlanmamış',
    verdict_missing: 'doğrulama sonucu yok',
    sha_invalid: 'görüntü özeti geçersiz',
    mime_unsupported: 'görüntü türü desteklenmiyor',
    ref_invalid: 'görüntü yolu geçersiz',
    sha256_mismatch: 'görüntü özeti tutmuyor',
    sha_unchecked: 'görüntü denetlenmedi',
    image_missing: 'görüntü dosyası yok',
    image_unreadable: 'görüntü okunamadı',
    tampered: 'kayıt oynanmış',
    source_changed: 'kaynak değişti',
    run_mismatch: 'başka koşuya ait',
    bad_json: 'kayıt okunamadı',
    bad_record: 'kayıt geçersiz',
  };

  // Gerekçe: `aile[:genişlik[:aşama]]` → sözcük. Genişlik varsa başa yazılır.
  function rcBrowserReason(code) {
    const parts = String(code == null ? '' : code).split(':');
    const family = parts[0] || '';
    const text = RC_BROWSER_REASONS[family] || family;
    return parts[1] ? parts[1] + ' px · ' + text : text;
  }

  // Tek görüntü: yalnız data:/blob: kaynağı <img> olur (safeImageSrc kuralı);
  // yol (ref) her durumda metin olarak görünür — kırık görsel sessiz kalmaz.
  function rcBrowserShot(raw, fallback) {
    if (!raw || typeof raw !== 'object') return null;
    const own = /^(data:image\/|blob:)/i.test(String(raw.dataUrl || '')) ? String(raw.dataUrl) : '';
    const alt = /^(data:image\/|blob:)/i.test(String(fallback || '')) ? String(fallback) : '';
    return {
      src: own || alt,
      ref: String(raw.ref == null ? '' : raw.ref),
      sha256: String(raw.sha256 == null ? '' : raw.sha256),
    };
  }

  // Saf normalleştirme: iki genişlik YUVASI her zaman vardır; kayıtta o
  // genişlik yoksa yuva boş çizilir ve "görüntü yok" yazar (sessiz eksik yok).
  // C09 — ana süreçten gelen tarayıcı kanıtını karta uygun, dar biçime indirir.
  // Yalnız dört görüntü anahtarı + data:image/png kabul edilir; bilinmeyen
  // alanlar taşınmaz. Kayıt yoksa null (kart satırı çizilmez).
  function rcBrowserEvidenceMeta(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const list = Array.isArray(raw) ? raw : [raw];
    const out = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item.record && typeof item.record === 'object' ? item.record : null;
      if (!rec) continue;
      const images = {};
      const src = item.images && typeof item.images === 'object' && !Array.isArray(item.images) ? item.images : null;
      if (src) {
        for (const key of ['390:before', '390:after', '1280:before', '1280:after']) {
          const v = src[key];
          if (typeof v === 'string' && /^data:image\/png;base64,/i.test(v)) images[key] = v;
        }
      }
      const reasons = Array.isArray(item.reasons)
        ? item.reasons.slice(0, 40).map((r) => String(r).slice(0, 160))
        : [];
      out.push({
        record: rec,
        status: typeof item.status === 'string' ? item.status : '',
        verdict: typeof item.verdict === 'string' ? item.verdict : '',
        stale: item.stale === true,
        reasons,
        ...(Object.keys(images).length ? { images } : {}),
      });
    }
    return out.length ? out : null;
  }

  function rcBrowserOf(meta) {
    const src = meta && meta.browserEvidence;
    if (!src) return [];
    const list = Array.isArray(src) ? src : [src];
    const out = [];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw.record && typeof raw.record === 'object' ? raw.record : raw;
      if (!rec || typeof rec !== 'object') continue;
      const rawVerdict = ['pass', 'fail', 'unverified', 'invalid'].indexOf(String(rec.verdict)) >= 0
        ? String(rec.verdict) : 'unverified';
      const rawStatus = ['valid', 'stale', 'invalid', 'unverified'].indexOf(String(raw.status)) >= 0
        ? String(raw.status) : '';
      const display = rawStatus === 'invalid' || rawVerdict === 'invalid' ? 'invalid'
        : rawStatus === 'stale' || raw.stale === true ? 'stale' : rawVerdict;
      const images = raw.images && typeof raw.images === 'object' ? raw.images : {};
      const listViews = Array.isArray(rec.viewports) ? rec.viewports : [];
      const views = [];
      for (const width of RC_BROWSER_WIDTHS) {
        let hit = null;
        for (const v of listViews) {
          if (v && Number(v.width) === width) { hit = v; break; }
        }
        views.push({
          width,
          before: hit ? rcBrowserShot(hit.before, images[width + ':before']) : null,
          after: hit ? rcBrowserShot(hit.after, images[width + ':after']) : null,
        });
      }
      const steps = [];
      for (const s of Array.isArray(rec.steps) ? rec.steps : []) {
        if (!s || typeof s !== 'object') continue;
        steps.push({
          action: String(s.action == null ? '' : s.action),
          target: String(s.target == null ? '' : s.target),
          value: s.value == null ? '' : String(s.value),
        });
      }
      const reasons = [];
      for (const r of Array.isArray(raw.reasons) ? raw.reasons : []) {
        if (typeof r === 'string' && r) reasons.push(r);
      }
      if (display !== 'pass' && !reasons.length) reasons.push('kanıt eksik');
      out.push({
        evidenceId: String(rec.evidenceId == null ? '' : rec.evidenceId),
        url: String(rec.url == null ? '' : rec.url),
        sourceHash: String(rec.sourceHash == null ? '' : rec.sourceHash),
        display,
        views,
        steps,
        reasons,
      });
    }
    return out;
  }

  // Genel tarayıcı kararı: geçersiz > başarısız > eski > hepsi geçti > doğrulanmadı.
  function rcBrowserOverall(list) {
    if (!list.length) return 'unverified';
    if (list.some((e) => e.display === 'invalid')) return 'invalid';
    if (list.some((e) => e.display === 'fail')) return 'fail';
    if (list.some((e) => e.display === 'stale')) return 'stale';
    if (list.every((e) => e.display === 'pass')) return 'pass';
    return 'unverified';
  }

  function rcBrowserTone(v) {
    return v === 'pass' ? 'ok' : v === 'fail' || v === 'invalid' ? 'err' : 'warn';
  }

  function rcBrowserIcon(v, size) {
    return v === 'pass' ? ICON('check', size)
      : v === 'fail' || v === 'invalid' ? ICON('x', size) : ICON('warn', size);
  }

  // Panel gövdesi: iki genişlik yuvası + önce/sonra + adım listesi + gerekçe.
  function rcBrowserHTML(list) {
    return list.map((e, i) => {
      const tone = rcBrowserTone(e.display);
      const views = e.views.map((v) => {
        const shot = (phase, label, raw) => {
          const img = raw && raw.src
            ? `<img src="${esc(raw.src)}" alt="${v.width} px ${esc(label)} görüntüsü" loading="lazy" />`
            : `<span class="rc-bmiss">${ICON('image', 12)}<span class="rc-word">görüntü yok</span></span>`;
          const ref = raw && raw.ref
            ? `<span class="rc-bref" title="${esc(raw.ref)}">${esc(raw.ref)}</span>`
            : '';
          return `<figure class="rc-bshot" data-rc-phase="${phase}">` +
            `<figcaption class="rc-word">${esc(label)}</figcaption>${img}${ref}</figure>`;
        };
        return `<div class="rc-bview" data-rc-width="${v.width}">` +
          `<div class="rc-bview-w"><b>${v.width}</b> <span class="rc-word">px</span></div>` +
          `<div class="rc-bshots">${shot('before', 'önce', v.before)}${shot('after', 'sonra', v.after)}</div>` +
          `</div>`;
      }).join('');
      const steps = e.steps.length
        ? `<ol class="rc-bsteps" dir="auto">${e.steps.map((s) => `<li>` +
          `<span class="rc-bstep-a">${esc(s.action)}</span>` +
          ` <span class="rc-bstep-t">${esc(s.target)}</span>` +
          (s.value ? ` <span class="rc-bstep-v">${esc(s.value)}</span>` : '') +
          `</li>`).join('')}</ol>`
        : `<div class="rc-note rc-tone-warn">${ICON('warn', 12)}<span class="rc-word">etkileşim adımı yok</span></div>`;
      const reasons = e.reasons.length
        ? `<div class="rc-breasons">${e.reasons.map((r) => `<span class="rc-breason rc-tone-${tone}">${esc(rcBrowserReason(r))}</span>`).join('')}</div>`
        : '';
      return `<div class="rc-browser" data-rc-browser="${i}" data-rc-verdict="${e.display}">` +
        `<div class="rc-browser-head"><span class="rc-badge rc-tone-${tone}">${rcBrowserIcon(e.display, 12)}` +
        `<span class="rc-word">${esc(RC_BROWSER_VERDICT[e.display] || RC_BROWSER_VERDICT.unverified)}</span></span>` +
        (e.url ? `<span class="rc-burl" title="${esc(e.url)}" dir="auto">${esc(e.url)}</span>` : '') +
        `</div>` +
        `<div class="rc-bviews">${views}</div>` +
        steps + reasons +
        `</div>`;
    }).join('');
  }

  // E13 — görsel regresyon: üç genişlik, önce/sonra, değişen bölgeler ve
  // erişilebilirlik ağacı farkı. Veri yolu `meta.visualRegression`.
  const RC_VISUAL_WIDTHS = [390, 768, 1280];

  function rcVisualEvidenceMeta(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const list = Array.isArray(raw) ? raw : [raw];
    const out = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item.record && typeof item.record === 'object' ? item.record : null;
      if (!rec || !Array.isArray(rec.widths)) continue;
      const images = {};
      const src = item.images && typeof item.images === 'object' && !Array.isArray(item.images) ? item.images : null;
      if (src) {
        for (const width of RC_VISUAL_WIDTHS) {
          for (const phase of ['before', 'after']) {
            const v = src[width + ':' + phase];
            if (typeof v === 'string' && /^data:image\/png;base64,/i.test(v)) images[width + ':' + phase] = v;
          }
        }
      }
      out.push({ record: rec, ...(Object.keys(images).length ? { images } : {}) });
    }
    return out.length ? out : null;
  }

  function rcVisualOf(meta) {
    const src = meta && meta.visualRegression;
    if (!src) return [];
    const list = Array.isArray(src) ? src : [src];
    const out = [];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = raw.record && typeof raw.record === 'object' ? raw.record : null;
      if (!rec || !Array.isArray(rec.widths)) continue;
      const images = raw.images && typeof raw.images === 'object' ? raw.images : {};
      const views = RC_VISUAL_WIDTHS.map((width) => {
        const hit = rec.widths.find((v) => Number(v && v.width) === width) || null;
        return {
          width,
          before: hit ? rcBrowserShot({ ref: hit.beforeRef }, images[width + ':before']) : null,
          after: hit ? rcBrowserShot({ ref: hit.afterRef }, images[width + ':after']) : null,
          regions: hit && Array.isArray(hit.regions) ? hit.regions.slice(0, 40) : [],
          changedPixels: hit ? Number(hit.changedPixels) || 0 : 0,
          totalPixels: hit ? Number(hit.totalPixels) || 0 : 0,
        };
      });
      const a11y = rec.a11y && typeof rec.a11y === 'object' ? rec.a11y : {};
      const counts = a11y.counts && typeof a11y.counts === 'object' ? a11y.counts : {};
      out.push({
        visualId: rec.visualId,
        url: rec.url,
        views,
        a11y: {
          added: Array.isArray(a11y.added) ? a11y.added.slice(0, 40) : [],
          removed: Array.isArray(a11y.removed) ? a11y.removed.slice(0, 40) : [],
          changed: Array.isArray(a11y.changed) ? a11y.changed.slice(0, 40) : [],
          counts: {
            added: Number(counts.added) || 0,
            removed: Number(counts.removed) || 0,
            changed: Number(counts.changed) || 0,
          },
        },
        changedPixels: views.reduce((n, v) => n + v.changedPixels, 0),
        regionCount: views.reduce((n, v) => n + v.regions.length, 0),
      });
    }
    return out;
  }

  function rcVisualNames(nodes) {
    return (Array.isArray(nodes) ? nodes : []).slice(0, 4)
      .map((n) => String((n && (n.name || n.role || n.tag)) || '').trim())
      .filter(Boolean).join(', ');
  }

  function rcVisualHTML(list) {
    return list.map((v, i) => {
      const cells = v.views.map((view) => {
        const shot = (phase, label, raw) => {
          const img = raw && raw.src
            ? `<img src="${esc(raw.src)}" alt="${view.width} px ${esc(label)} görüntüsü" loading="lazy" />`
            : `<span class="rc-bmiss">${ICON('image', 12)}<span class="rc-word">görüntü yok</span></span>`;
          const ref = raw && raw.ref ? `<span class="rc-bref" title="${esc(raw.ref)}">${esc(raw.ref)}</span>` : '';
          return `<figure class="vr-shot" data-rc-phase="${phase}"><figcaption class="rc-word">${esc(label)}</figcaption>${img}${ref}</figure>`;
        };
        const regions = view.regions.length
          ? `<ul class="vr-regions">${view.regions.map((r) => `<li>` +
            `${esc(String(r.x))},${esc(String(r.y))} · ${esc(String(r.w))}×${esc(String(r.h))}` +
            `</li>`).join('')}</ul>`
          : `<span class="rc-word">değişen bölge yok</span>`;
        return `<div class="vr-cell" data-rc-width="${view.width}">` +
          `<div class="vr-cell-head"><b>${view.width}</b> <span class="rc-word">px</span>` +
          `<span class="vr-count">${view.changedPixels} px</span></div>` +
          `<div class="vr-shots">${shot('before', 'önce', view.before)}${shot('after', 'sonra', view.after)}</div>` +
          regions + `</div>`;
      }).join('');
      const a = v.a11y;
      const a11y = `<div class="vr-a11y">` +
        `<span class="rc-word">erişilebilirlik farkı</span> ` +
        `<span class="vr-a11y-n">+${a.counts.added}</span> <span class="vr-a11y-n">−${a.counts.removed}</span> ` +
        `<span class="vr-a11y-n">~${a.counts.changed}</span>` +
        (rcVisualNames(a.added) ? `<div class="vr-a11y-list">+ ${esc(rcVisualNames(a.added))}</div>` : '') +
        (rcVisualNames(a.removed) ? `<div class="vr-a11y-list">− ${esc(rcVisualNames(a.removed))}</div>` : '') +
        (rcVisualNames(a.changed) ? `<div class="vr-a11y-list">~ ${esc(rcVisualNames(a.changed))}</div>` : '') +
        `</div>`;
      return `<div class="vr" data-rc-visual="${i}">` +
        `<div class="vr-head">${v.url ? `<span class="rc-burl" title="${esc(v.url)}" dir="auto">${esc(v.url)}</span>` : ''}` +
        `<span class="vr-id" dir="ltr">${esc(v.visualId || '')}</span></div>` +
        `<div class="vr-grid">${cells}</div>${a11y}</div>`;
    }).join('');
  }

  // Saf model: DOM'a dokunmaz; girdi mesaj + değişen dosya listesi + dosya
  // başına +/− sayılarıdır (üstteki iki yardımcıdan gelir).
  function resultCardModel(m, files, stats) {
    const meta = (m && m.meta) || {};
    const ag = meta.agent && typeof meta.agent === 'object' ? meta.agent : {};
    const fileRows = [];
    let adds = 0;
    let dels = 0;
    for (const raw of Array.isArray(files) ? files : []) {
      const p = String(raw == null ? '' : raw).replace(/\\/g, '/').trim();
      if (!p) continue;
      const st = (stats && stats[p]) || { add: 0, del: 0 };
      const add = rcNum(st.add);
      const del = rcNum(st.del);
      adds += add;
      dels += del;
      fileRows.push({ path: p, add, del });
    }
    const tests = [];
    const denials = [];
    for (const part of Array.isArray(m && m.timeline) ? m.timeline : []) {
      if (!part || part.kind !== 'tool') continue;
      const rec = rcTestRecord(part.testResult);
      if (rec && rec.kind === 'test') tests.push(rec);
      const d = rcDenialOf(part);
      if (d) denials.push(d);
    }
    const testEvidence = !tests.length ? 'none'
      : tests.some((t) => t.evidence === 'fail') ? 'fail'
        : tests.every((t) => t.evidence === 'pass') ? 'pass'
          : 'unverified';
    const passed = tests.reduce((n, t) => n + t.passed, 0);
    const failed = tests.reduce((n, t) => n + t.failed, 0);
    const skipped = tests.reduce((n, t) => n + t.skipped, 0);
    // Kanıtlanmamış bölüm: kanıtı olmayan test koşuları + profil redleri.
    // Test kanıtı hiç yoksa listenin ilk maddesi bunu AÇIKÇA söyler.
    const unverified = [];
    if (!tests.length) unverified.push({ tone: 'warn', label: 'test kanıtı yok', detail: '', runner: '' });
    for (const t of tests) {
      if (t.evidence === 'pass') continue;
      unverified.push({
        tone: t.evidence === 'fail' ? 'err' : 'warn',
        label: RC_EVIDENCE[t.evidence] || RC_EVIDENCE.unverified,
        detail: RC_REASONS[t.reason] || '',
        runner: t.runner,
      });
    }
    for (const d of denials) unverified.push({ tone: 'warn', label: 'İzin reddi', detail: d.reason, runner: d.tool });
    // C01 — kabul ölçütleri (defter meta'sından; yoksa null).
    const criteria = rcCriteriaMeta(meta.criteria, meta.criteriaApproval);
    const reason = String(ag.reason == null ? '' : ag.reason);
    const dur = Number(ag.duration_ms);
    const durationMs = Number.isFinite(dur) && dur >= 0 ? dur : null;
    const cost = meta.cost && typeof meta.cost === 'object' ? meta.cost : null;
    let spend = null;
    if (cost) {
      const tokens = cost.tokens && typeof cost.tokens === 'object' ? {
        in: rcNum(cost.tokens.in),
        cached: rcNum(cost.tokens.cached),
        write: rcNum(cost.tokens.write),
        out: rcNum(cost.tokens.out),
        total: rcNum(cost.tokens.total),
      } : null;
      if (tokens && !tokens.total) tokens.total = tokens.in + tokens.cached + tokens.write + tokens.out;
      spend = {
        usd: Number.isFinite(Number(cost.usd)) ? Number(cost.usd) : null,
        priced: cost.priced !== false,
        tokens,
      };
    }
    // Genel karar: yeşil YALNIZ testler geçti + red yok + koşu olağan bitti.
    // Olağan dışı bitiş (adım sınırı, tekrarlı çağrı, iptal) ve red, kararı
    // kısmiye indirir; hata kırmızıdır; kanıt yoksa yeşil DEĞİLDİR.
    let status = 'none';
    if (reason === 'error') status = 'fail';
    // Kanıtlı başarısızlık, iptalden ÖNCE gelir: düşen test varken karar
    // "durduruldu" diyemez (kanıt kırmızıyı gösterir).
    else if (testEvidence === 'fail') status = 'fail';
    else if (reason === 'canceled') status = 'stopped';
    else if (denials.length) status = 'partial';
    else if (testEvidence === 'pass') {
      // `finished` agent.js'in NORMAL bitişidir (B09 bulgusu): yoksa kanıt
      // geçse de kart yanlışlıkla `partial` kalıyordu.
      status = (!reason || reason === 'done' || reason === 'completed' || reason === 'finished') ? 'pass' : 'partial';
    } else if (testEvidence === 'unverified') status = 'partial';
    // C01: zorunlu ölçüt yoksa, onay düştüyse ya da zorunlu madde
    // karşılanmadıysa kart YEŞİL olamaz — test kanıtı geçse bile kabul kapısı
    // düşmüştür (plan: "Değişen madde önceki onayı düşürür").
    if (criteria && status === 'pass' && criteria.status !== 'accepted') status = 'partial';
    // C09 — tarayıcı kanıtı (meta.browserEvidence; yoksa boş liste).
    const browser = rcBrowserOf(meta);
    // E13 — görsel regresyon (meta.visualRegression; yoksa boş liste).
    const visual = rcVisualOf(meta);
    return {
      status, files: fileRows, adds, dels, tests, testEvidence, passed, failed, skipped,
      unverified, durationMs, spend, denials, reason, criteria, browser, visual,
      steps: rcNum(ag.steps), tools: rcNum(ag.tool_calls),
    };
  }

  // Satır durum tonu: pass → ok, fail → err, gerisi warn. Değişiklik/süre/
  // harcama kanıt değildir: nötr (plain) kalır, yeşil görünmez.
  function rcToneOf(evidence) {
    return evidence === 'pass' ? 'ok' : evidence === 'fail' ? 'err' : 'warn';
  }

  function rcStatusIcon(status) {
    if (status === 'pass') return ICON('check', 13);
    if (status === 'fail') return ICON('x', 13);
    if (status === 'none') return ICON('info', 13);
    return ICON('warn', 13);
  }

  // Test sayımları: her sayı kendi <b>'sinde, sözcük ayrı metin düğümünde —
  // sözlük motoru sözcüğü tek başına çevirebilsin ("12 geçti" tek düğüm olsa
  // anahtar bulunamazdı). Sıfır olan taraf yazılmaz (rozet kuralı).
  function rcTestStatsHTML(t) {
    const bits = [`<span class="rc-stat"><b>${rcNum(t.passed)}</b> <span class="rc-word">geçti</span></span>`];
    if (rcNum(t.failed)) bits.push(`<span class="rc-stat rc-tone-err"><b>${rcNum(t.failed)}</b> <span class="rc-word">başarısız</span></span>`);
    if (rcNum(t.skipped)) bits.push(`<span class="rc-stat rc-tone-warn"><b>${rcNum(t.skipped)}</b> <span class="rc-word">atlandı</span></span>`);
    return bits.join('<span class="rc-sep">·</span>');
  }

  function rcUsdText(usd) {
    return window.RemonaUsd && typeof window.RemonaUsd.usdFixed === 'function'
      ? window.RemonaUsd.usdFixed(usd)
      : '$' + Number(usd).toFixed(4);
  }

  function rcTokText(n) {
    return window.RemonaStats && typeof window.RemonaStats.fmtTok === 'function'
      ? window.RemonaStats.fmtTok(n)
      : String(n);
  }

  // Satır: solda simge, ortada etiket + değer, sağda chevron. Düğme NATIVE
  // olduğu için Enter/Space kendiliğinden çalışır; tıklama #messages'ta
  // delege edilir. `aria-controls` paneli, `aria-expanded` durumu taşır.
  function rcRowHTML(idx, key, icon, label, tone, valueHTML, panelHTML, open) {
    const pid = `rcp-${idx}-${key}`;
    return `<div class="rc-rowwrap">` +
      `<button type="button" class="rc-row" data-rc-row="${key}" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${pid}">` +
      `<span class="rc-rowico rc-tone-${tone}">${icon}</span>` +
      `<span class="rc-label">${esc(label)}</span>` +
      `<span class="rc-val">${valueHTML}</span>` +
      `<span class="rc-chev">${ICON('chevron', 12)}</span>` +
      `</button>` +
      `<div class="rc-panel" id="${pid}"${open ? '' : ' hidden'}>${panelHTML}</div>` +
      `</div>`;
  }

  // Kart gövdesi. `ui` oturumluk açık/kapalı durumudur ({closed, rows:Set});
  // kayda yazılmaz, yeniden boyamada korunur.
  function resultCardHTML(m, idx, ui, files, stats) {
    const c = resultCardModel(m, files, stats);
    const openRows = (ui && ui.rows) || new Set();
    const closed = !!(ui && ui.closed);
    const tone = c.status === 'pass' ? 'ok' : c.status === 'fail' ? 'err' : 'warn';

    // Değişiklik satırı: dosya sayısı + koşu neti. Değişiklik kanıt değildir
    // (nötr ton); yoksa "değişiklik yok" söylenir.
    const changeValue = c.files.length
      ? `<span class="rc-num">${c.files.length}</span> <span class="rc-word">dosya</span>` + diffChipHTML({ adds: c.adds, dels: c.dels })
      : `<span class="rc-word">değişiklik yok</span>`;
    const changePanel = c.files.length
      ? c.files.map((f) => {
        const cut = f.path.lastIndexOf('/');
        const name = cut > 0 ? f.path.slice(cut + 1) : f.path;
        const dir = cut > 0 ? f.path.slice(0, cut + 1) : '';
        return `<button type="button" class="rf-file" data-run-file="${esc(f.path)}" title="${esc(f.path)} — dosyayı aç">` +
          `<span class="rf-path"><span class="tool-file">${esc(name)}</span>${dir ? `<span class="tool-dir">${esc(dir)}</span>` : ''}</span>` +
          rfStatChip(f) + `</button>`;
      }).join('')
      : `<div class="rc-note"><span class="rc-word">değişiklik yok</span></div>`;

    // Test satırı: kanıt sözcüğü + (varsa) sayımlar. Kanıt 'pass' değilse
    // ton warn/err'dir ve simge ✓ DEĞİLDİR; sözcük yine de yazılır.
    const testTone = rcToneOf(c.testEvidence);
    const testBadge = `<span class="rc-badge rc-tone-${testTone}">` +
      `${c.testEvidence === 'pass' ? ICON('check', 12) : c.testEvidence === 'fail' ? ICON('x', 12) : ICON('warn', 12)}` +
      `<span class="rc-word">${esc(RC_EVIDENCE[c.testEvidence] || 'test kanıtı yok')}</span></span>`;
    const testValue = c.tests.length
      ? `<span class="rc-stats">${`<span class="rc-stat"><b>${rcNum(c.passed)}</b> <span class="rc-word">geçti</span></span>` +
        (rcNum(c.failed) ? `<span class="rc-stat rc-tone-err"><b>${rcNum(c.failed)}</b> <span class="rc-word">başarısız</span></span>` : '') +
        (rcNum(c.skipped) ? `<span class="rc-stat rc-tone-warn"><b>${rcNum(c.skipped)}</b> <span class="rc-word">atlandı</span></span>` : '')}</span>` +
        testBadge
      : testBadge;
    const testPanel = c.tests.length
      ? c.tests.map((t) => {
        const tt = rcToneOf(t.evidence);
        const why = RC_REASONS[t.reason] || '';
        return `<div class="rc-test rc-tone-${tt}">` +
          `<span class="rc-test-ico">${t.evidence === 'pass' ? ICON('check', 12) : t.evidence === 'fail' ? ICON('x', 12) : ICON('warn', 12)}</span>` +
          `<span class="rc-test-main">` +
          (t.runner ? `<span class="rc-test-name">${esc(t.runner)}</span>` : '') +
          `<span class="rc-test-counts">${rcTestStatsHTML(t)}</span>` +
          `<span class="rc-word rc-tone-${tt}">${esc(RC_EVIDENCE[t.evidence] || RC_EVIDENCE.unverified)}</span>` +
          (why ? `<span class="rc-test-why">(${esc(why)})</span>` : '') +
          `</span></div>`;
      }).join('')
      : `<div class="rc-note rc-tone-warn">${ICON('info', 12)}<span class="rc-word">test kanıtı yok</span></div>`;

    // Kanıtlanmamış satırı: hiç öğe yoksa yeşil ✓ "yok" denir; varsa uyarı.
    const unvTone = c.unverified.length ? 'warn' : 'ok';
    const unvValue = c.unverified.length
      ? `<span class="rc-num">${c.unverified.length}</span>`
      : `<span class="rc-badge rc-tone-ok">${ICON('check', 12)}<span class="rc-word">yok</span></span>`;
    const unvPanel = c.unverified.length
      ? c.unverified.map((u) => `<div class="rc-unv rc-tone-${u.tone}">` +
        `<span class="rc-test-ico">${u.tone === 'err' ? ICON('x', 12) : ICON('warn', 12)}</span>` +
        (u.runner ? `<span class="rc-test-name">${esc(u.runner)}</span>` : '') +
        `<span class="rc-word">${esc(u.label)}</span>` +
        (u.detail ? `<span class="rc-test-why">${esc(u.detail)}</span>` : '') +
        `</div>`).join('')
      : `<div class="rc-note rc-tone-ok">${ICON('check', 12)}<span class="rc-word">yok</span></div>`;

    // Süre: kanıt değildir → nötr. Panel adım/araç sayısını gösterir.
    const durValue = c.durationMs != null
      ? `<span class="rc-num">${fmtSecs(c.durationMs)}</span>`
      : `<span class="rc-word">süre kaydı yok</span>`;
    const durPanel = `<div class="rc-meta-line"><b>${c.steps}</b> <span class="rc-word">adım</span>` +
      `<span class="rc-sep">·</span><b>${c.tools}</b> <span class="rc-word">araç</span></div>`;

    // Harcama: USD varsa para birimi, yoksa token toplamı ve "fiyat yok"
    // notu; hiç kayıt yoksa açıkça söylenir. Harcama kanıt değildir → nötr.
    let spendValue;
    if (c.spend && c.spend.priced && c.spend.usd != null) {
      spendValue = `<span class="rc-num">${esc(rcUsdText(c.spend.usd))}</span>`;
    } else if (c.spend && c.spend.tokens && c.spend.tokens.total) {
      spendValue = `<span class="rc-num">${esc(rcTokText(c.spend.tokens.total))}</span> <span class="rc-word">token</span>`;
    } else {
      spendValue = `<span class="rc-word">maliyet bilgisi yok</span>`;
    }
    const spendPanelBits = [];
    if (c.spend && c.spend.tokens) {
      const t = c.spend.tokens;
      const parts = [];
      if (t.in) parts.push(`<span><b>${rcNum(t.in)}</b> <span class="rc-word">girdi</span></span>`);
      if (t.cached) parts.push(`<span><b>${rcNum(t.cached)}</b> <span class="rc-word">önbellek</span></span>`);
      if (t.out) parts.push(`<span><b>${rcNum(t.out)}</b> <span class="rc-word">çıktı</span></span>`);
      if (t.total) parts.push(`<span><b>${rcNum(t.total)}</b> <span class="rc-word">token</span></span>`);
      if (parts.length) spendPanelBits.push(`<div class="rc-meta-line">${parts.join('<span class="rc-sep">·</span>')}</div>`);
      if (!c.spend.priced) spendPanelBits.push(`<div class="rc-note"><span class="rc-word">fiyat yok</span></div>`);
    }
    const spendPanel = spendPanelBits.length ? spendPanelBits.join('') : `<div class="rc-note"><span class="rc-word">maliyet bilgisi yok</span></div>`;

    // İzin reddi satırı YALNIZ red varsa çizilir (plan: "profile denials if
    // any"). Gerekçe sağlayıcıdan gelen mevcut metindir; olduğu gibi gösterilir.
    const denialRow = c.denials.length
      ? rcRowHTML(idx, 'denials', ICON('shield', 13), 'İzin reddi', 'warn',
        `<span class="rc-num">${c.denials.length}</span>`,
        c.denials.map((d) => `<div class="rc-unv rc-tone-warn">` +
          `<span class="rc-test-name">${esc(d.tool || '')}</span>` +
          (d.profile ? `<span class="rc-test-name">${esc(d.profile)}</span>` : '') +
          (d.reason ? `<span class="rc-test-why">${esc(d.reason)}</span>` : '') +
          `</div>`).join(''),
        openRows.has('denials'))
      : '';

    // C01 — kabul ölçütleri satırı YALNIZ küme kayıtlıysa çizilir. Zorunlu
    // ölçüt yoksa/onay düştüyse satır yeşil DEĞİLDİR ve sözcükle söyler.
    let criteriaRow = '';
    if (c.criteria) {
      const cr = c.criteria;
      const crTone = cr.status === 'accepted' ? 'ok'
        : (cr.status === 'criteria_missing' || cr.status === 'approval_invalid') ? 'err' : 'warn';
      const crValue = `<span class="rc-num">${rcNum(cr.required)}</span> <span class="rc-word">zorunlu</span>`
        + (cr.optional ? `<span class="rc-sep">·</span><span class="rc-num">${rcNum(cr.optional)}</span> <span class="rc-word">isteğe bağlı</span>` : '')
        + `<span class="rc-badge rc-tone-${crTone}">`
        + (cr.status === 'accepted' ? ICON('check', 12) : cr.status === 'criteria_missing' || cr.status === 'approval_invalid' ? ICON('x', 12) : ICON('warn', 12))
        + `<span class="rc-word">${esc(RC_CRITERIA_STATUS[cr.status] || RC_CRITERIA_STATUS.pending)}</span></span>`;
      const approvalLine = cr.approval
        ? `<div class="rc-meta-line"><span class="rc-word">onay</span> <b>${esc(cr.approval.approvedBy || '—')}</b>` +
          `<span class="rc-sep">·</span><span class="rc-word">${cr.approvalState === 'valid' ? 'geçerli' : 'geçersiz'}</span></div>`
        : `<div class="rc-note"><span class="rc-word">onay kaydı yok</span></div>`;
      const itemLines = cr.items.map((it) => {
        const st = cr.statusById[it.criterionId] || null;
        const itTone = st && st.status === 'satisfied' ? 'ok' : st && st.status === 'unsatisfied' ? 'err' : 'warn';
        // C02 — eski kanıt "doğrulanmadı" görünür; nedeni kısaca yazılır.
        const staleEv = !!(st && /^stale:/.test(st.evidenceStatus));
        const stText = staleEv ? 'eski kanıt'
          : st && RC_CRITERION_STATUS[st.status] ? RC_CRITERION_STATUS[st.status] : RC_CRITERION_STATUS['missing-evidence'];
        // C04 — satır <button>: tıklama hedef panelini açar (iki yuva).
        // `aria-expanded`/`aria-controls` durumu ve panel eşleşmesini taşır.
        const tid = `rct-${idx}-${rcDomId(it.criterionId)}`;
        return `<div class="rc-crit-wrap">` +
          `<button type="button" class="rc-test rc-crit rc-tone-${itTone}" data-rc-crit="${esc(it.criterionId)}" ` +
          `aria-expanded="false" aria-controls="${tid}" title="hedefe git" dir="auto">` +
          `<span class="rc-test-ico">${itTone === 'ok' ? ICON('check', 12) : itTone === 'err' ? ICON('x', 12) : ICON('warn', 12)}</span>` +
          `<span class="rc-test-main" dir="auto">` +
          `<span class="rc-test-name">${esc(it.criterionId)}</span>` +
          `<span class="rc-word">${it.required ? 'zorunlu' : 'isteğe bağlı'}</span>` +
          (it.kind ? `<span class="rc-test-name">${esc(it.kind)}</span>` : '') +
          `<span class="rc-test-why">sürüm ${it.version}${it.reviewer ? ' · ' + esc(it.reviewer) : ''}</span>` +
          `<span class="rc-word rc-tone-${itTone}">${esc(stText)}</span>` +
          `<span class="rc-target-go">hedefe git</span>` +
          `</span>` +
          `</button>` +
          `<div class="rc-targets" id="${tid}" data-rc-targets="1" hidden></div>` +
          `</div>`;
      }).join('');
      const crPanel = approvalLine + (itemLines || `<div class="rc-note"><span class="rc-word">ölçüt kaydı yok</span></div>`);
      criteriaRow = rcRowHTML(idx, 'criteria', ICON('shield', 13), 'Kabul ölçütleri', crTone, crValue, crPanel, openRows.has('criteria'));
    }

    // C09 — tarayıcı kanıtı satırı YALNIZ kayıt varsa çizilir. Genel karar
    // 'pass' değilse rozet yeşil/✓ DEĞİLDİR; gerekçeler panelde yazılır.
    let browserRow = '';
    if (c.browser.length) {
      const bo = rcBrowserOverall(c.browser);
      const bt = rcBrowserTone(bo);
      const bValue = `<span class="rc-num">${c.browser.length}</span> <span class="rc-word">kayıt</span>` +
        `<span class="rc-badge rc-tone-${bt}">${rcBrowserIcon(bo, 12)}` +
        `<span class="rc-word">${esc(RC_BROWSER_VERDICT[bo] || RC_BROWSER_VERDICT.unverified)}</span></span>`;
      browserRow = rcRowHTML(idx, 'browser', ICON('globe', 13), 'Tarayıcı kanıtı', bt, bValue,
        rcBrowserHTML(c.browser), openRows.has('browser'));
    }

    // E13 — görsel regresyon satırı YALNIZ kayıt varsa çizilir; değişim yoksa
    // nötr, varsa uyarı tonundadır (yeşil "başarı" değildir).
    let visualRow = '';
    if (c.visual.length) {
      const changed = c.visual.reduce((n, v) => n + v.changedPixels, 0);
      const ac = c.visual.reduce((n, v) => ({
        added: n.added + v.a11y.counts.added,
        removed: n.removed + v.a11y.counts.removed,
        changed: n.changed + v.a11y.counts.changed,
      }), { added: 0, removed: 0, changed: 0 });
      const vt = changed || ac.added || ac.removed || ac.changed ? 'warn' : 'plain';
      const vValue = `<span class="rc-num">${c.visual.length}</span> <span class="rc-word">kayıt</span>` +
        ` · <span class="rc-num">${changed}</span> <span class="rc-word">px</span>` +
        ` · <span class="rc-word">a11y</span> +${ac.added}/−${ac.removed}/~${ac.changed}`;
      visualRow = rcRowHTML(idx, 'visual', ICON('image', 13), 'Görsel regresyon', vt, vValue,
        rcVisualHTML(c.visual), openRows.has('visual'));
    }

    const rows = [
      rcRowHTML(idx, 'changes', ICON('file', 13), 'Değişiklik', 'plain', changeValue, changePanel, openRows.has('changes')),
      rcRowHTML(idx, 'tests', ICON('terminal', 13), 'Testler', testTone, testValue, testPanel, openRows.has('tests')),
      criteriaRow,
      browserRow,
      visualRow,
      rcRowHTML(idx, 'unverified', ICON('warn', 13), 'Kanıtlanmamış', unvTone, unvValue, unvPanel, openRows.has('unverified')),
      rcRowHTML(idx, 'duration', ICON('clock', 13), 'Süre', 'plain', durValue, durPanel, openRows.has('duration')),
      rcRowHTML(idx, 'spend', ICON('chart', 13), 'Harcama', 'plain', spendValue, spendPanel, openRows.has('spend')),
      denialRow,
    ].join('');

    return `<section class="rc-card" data-resultcard="${idx}" data-rc-closed="${closed ? '1' : '0'}" aria-label="Koşu sonucu">` +
      `<button type="button" class="rc-head" data-rc-toggle="1" aria-expanded="${closed ? 'false' : 'true'}" aria-controls="rc-body-${idx}">` +
      `<span class="rc-title">Koşu sonucu</span>` +
      `<span class="rc-badge rc-tone-${tone}">${rcStatusIcon(c.status)}<span class="rc-word">${esc(RC_VERDICT[c.status] || RC_VERDICT.none)}</span></span>` +
      `<span class="grow"></span><span class="rc-chev">${ICON('chevron', 12)}</span>` +
      `</button>` +
      `<div class="rc-body" id="rc-body-${idx}">${rows}</div>` +
      `</section>`;
  }

  // Kart imzası: test kaydı/harcama/süre değişince mesaj bütün olarak yeniden
  // basılır — kart DOM'u bayat kalmasın (kabuk imzasına eklenir).
  function resultCardSig(m) {
    const parts = [];
    for (const p of Array.isArray(m && m.timeline) ? m.timeline : []) {
      if (!p || p.kind !== 'tool') continue;
      const rec = rcTestRecord(p.testResult);
      if (rec && rec.kind === 'test') {
        parts.push(rec.evidence + ':' + rec.passed + ':' + rec.failed + ':' + rec.skipped + ':' + rec.reason);
      }
      const d = rcDenialOf(p);
      if (d) parts.push('deny:' + d.profile + ':' + d.tool);
    }
    const cost = (m && m.meta && m.meta.cost) || null;
    const ag = (m && m.meta && m.meta.agent) || {};
    const costSig = cost
      ? [Number(cost.usd) || 0, cost.priced === false ? 0 : 1, (cost.tokens && Number(cost.tokens.total)) || 0].join(':')
      : '-';
    // C01: ölçüt sürümü/onay durumu değişince kart yenilenir (bayat yeşil yok).
    const crit = rcCriteriaMeta(m && m.meta && m.meta.criteria, m && m.meta && m.meta.criteriaApproval);
    const critSig = crit ? crit.version + ':' + crit.status + ':' + crit.approvalState : '-';
    // C09: tarayıcı kanıtı değişince kart yeniden basılır (bayat panel yok).
    const bSig = rcBrowserOf(m && m.meta)
      .map((e) => [e.evidenceId, e.display, e.reasons.join('+')].join(':'))
      .join(',');
    const vSig = rcVisualOf(m && m.meta)
      .map((e) => [e.visualId, e.changedPixels, e.regionCount,
        e.a11y.counts.added, e.a11y.counts.removed, e.a11y.counts.changed].join(':'))
      .join(',');
    return parts.join(',') + '|' + costSig + '|' + critSig + '|' + bSig + '|' + vSig + '|' + (Number(ag.duration_ms) || 0) + ':'
      + (Number(ag.steps) || 0) + ':' + (Number(ag.tool_calls) || 0) + ':' + String(ag.reason == null ? '' : ag.reason);
  }
  // <<< resultcard-model

  // Sonuç kartının açık satırları ve katlanma durumu OTURUMLUK tutulur
  // (WeakMap: kayda yazılmaz, yeniden boyamada korunur, sohbet yeniden
  // yüklendiğinde kart açık başlar). Anahtar MESAJ NESNESİDİR.
  const rcUiState = new WeakMap();
  function rcUiOf(m) {
    let s = rcUiState.get(m);
    if (!s) { s = { closed: false, rows: new Set() }; rcUiState.set(m, s); }
    return s;
  }

  function rcMsgOfEl(el, chat) {
    const card = el && el.closest ? el.closest('[data-resultcard]') : null;
    const m = card && chat ? chat.messages[Number(card.dataset.resultcard)] : null;
    return m ? { card, m } : null;
  }

  // Satır açar/kapatır: panel görünürlüğü + aria-expanded + oturumluk durum.
  function resultCardToggleRow(btn, chat) {
    const hit = rcMsgOfEl(btn, chat);
    if (!hit) return;
    const key = String(btn.dataset.rcRow || '');
    if (!key) return;
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    const id = btn.getAttribute('aria-controls');
    const panel = id ? document.getElementById(id) : null;
    if (panel) panel.hidden = !open;
    const st = rcUiOf(hit.m);
    if (open) st.rows.add(key); else st.rows.delete(key);
  }

  // Kartı katla/aç: gövde gizlenir, başlık özeti (karar rozeti) görünür kalır.
  function resultCardToggle(btn, chat) {
    const hit = rcMsgOfEl(btn, chat);
    if (!hit) return;
    const st = rcUiOf(hit.m);
    st.closed = !st.closed;
    hit.card.dataset.rcClosed = st.closed ? '1' : '0';
    btn.setAttribute('aria-expanded', st.closed ? 'false' : 'true');
  }

  // Esc: önce açık satırları kapatır; açık satır yoksa kartı katlar. Odak
  // dışarı sıçramaz — kullanıcı Tab ile devam eder. Global Esc dinleyicileri
  // (menü/modal) kart içinde tetiklenmesin diye olay burada durdurulur.
  function resultCardEscape(cardEl) {
    const hit = rcMsgOfEl(cardEl, activeChat());
    if (!hit) return false;
    const st = rcUiOf(hit.m);
    // C04 — Esc ÖNCE açık hedef panelini kapatır; panel yoksa satırlar, sonra
    // kart katlanır. Odak madde düğmesinde kalır (Tab ile devam edilir).
    const critOpen = Array.from(hit.card.querySelectorAll('[data-rc-crit][aria-expanded="true"]'));
    if (critOpen.length) {
      for (const btn of critOpen) {
        btn.setAttribute('aria-expanded', 'false');
        const id = btn.getAttribute('aria-controls');
        const panel = id ? document.getElementById(id) : null;
        // Odak hedef düğmesindeyse panel gizlenmeden ÖNCE madde düğmesine
        // döner; yoksa odak gizli düğümde kalıp klavye akışı kopar.
        if (panel && panel.contains(document.activeElement)) btn.focus();
        if (panel) panel.hidden = true;
      }
      return true;
    }
    const open = Array.from(hit.card.querySelectorAll('[data-rc-row][aria-expanded="true"]'));
    if (open.length) {
      for (const btn of open) {
        btn.setAttribute('aria-expanded', 'false');
        const id = btn.getAttribute('aria-controls');
        const panel = id ? document.getElementById(id) : null;
        if (panel) panel.hidden = true;
      }
      st.rows.clear();
      return true;
    }
    if (!st.closed) {
      st.closed = true;
      hit.card.dataset.rcClosed = '1';
      const head = hit.card.querySelector('[data-rc-toggle]');
      if (head) head.setAttribute('aria-expanded', 'false');
      return true;
    }
    return false;
  }

  // ── C04 · kabul maddesi → kod/test hedefi ────────────────────────────────
  // Hedef çözümleyici ayrı bir SAF modüldür (providers/criterion-targets.js).
  // index.html'e script eklenmediği için modül ilk ihtiyaçta burada yüklenir;
  // yüklenemezse panel açık bir "hedef çözümlenemedi" durumu gösterir (sessiz
  // ölü satır yok). Dosya İÇERİKLERİ önce fsPreview ile toplanır, çözümleyici
  // saf girdilerle çalışır — renderer'a fs erişimi verilmez.
  let criterionTargetsLoading = null;
  const rcTargetStore = new WeakMap(); // panel → çözülmüş hedefler (oturumluk)
  function loadCriterionTargetsLib() {
    if (window.RemonaCriterionTargets) return Promise.resolve(window.RemonaCriterionTargets);
    if (criterionTargetsLoading) return criterionTargetsLoading;
    criterionTargetsLoading = new Promise((resolve) => {
      if (typeof document === 'undefined') { resolve(null); return; }
      const s = document.createElement('script');
      s.src = '../providers/criterion-targets.js';
      s.onload = () => resolve(window.RemonaCriterionTargets || null);
      s.onerror = () => { criterionTargetsLoading = null; resolve(null); };
      document.head.appendChild(s);
    });
    return criterionTargetsLoading;
  }

  // Koşu kaydından çözümleyici girdisi: rapor (C01), zaman çizelgesi + C02
  // kapsam/kanıt. `runId` anlık görüntü dosyasının adıdır (meta.agent.
  // snapshot_id); yoksa meta.runId.
  function criterionTargetInput(chat, m) {
    const meta = (m && m.meta) || {};
    const ag = meta.agent && typeof meta.agent === 'object' ? meta.agent : {};
    // Çalışma alanı çözümü TEK kuraldan (resolveWorkspace): sohbet/proje kökü.
    const ws = String((chat && resolveWorkspace(chat)) || '');
    return {
      workspace: ws,
      report: meta.criteria || null,
      run: {
        timeline: Array.isArray(m && m.timeline) ? m.timeline : [],
        criteriaScope: meta.criteriaScope || null,
        criteriaEvidence: Array.isArray(meta.criteriaEvidence) ? meta.criteriaEvidence : [],
        filesChanged: Array.isArray(ag.files_changed) ? ag.files_changed : [],
        chatId: String((chat && chat.id) || ''),
        runId: String(ag.snapshot_id || meta.runId || ''),
      },
    };
  }

  async function resolveCriterionTargets(chat, m, criterionId) {
    const empty = { criterionId, source: null, test: null, oldVersion: null, missing: ['source:none', 'test:none'] };
    const lib = await loadCriterionTargetsLib();
    if (!lib || typeof lib.targetsFor !== 'function') return empty;
    const input = criterionTargetInput(chat, m);
    if (!input.report) return empty;
    let needed = { files: [], snapshot: '' };
    try { needed = lib.filesNeeded(input) || needed; } catch { return empty; }
    const files = {};
    await Promise.all((needed.files || []).map(async (p) => {
      const abs = absWorkspacePath(p);
      try {
        const r = window.remona && window.remona.fsPreview ? await window.remona.fsPreview(abs) : { ok: false };
        files[p] = r && r.ok ? r.content : null;
      } catch { files[p] = null; }
    }));
    let snapshot = null;
    if (needed.snapshot) {
      const abs = absWorkspacePath(needed.snapshot);
      try {
        const r = window.remona && window.remona.fsPreview ? await window.remona.fsPreview(abs) : { ok: false };
        if (r && r.ok) snapshot = JSON.parse(r.content);
      } catch { snapshot = null; }
    }
    try {
      const out = lib.targetsFor(Object.assign({}, input, { files, snapshot }));
      const hit = out && Array.isArray(out.criteria)
        ? out.criteria.find((c) => String(c.criterionId) === String(criterionId)) : null;
      return hit || empty;
    } catch { return empty; }
  }

  // Madde satırı: paneli açar/kapatır. Aynı kartta tek hedef paneli açıktır
  // (akordeon); ilk açılışta hedefler çözülür ve sonuç panelde önbelleklenir.
  function resultCardCriterionToggle(btn, chat) {
    const hit = rcMsgOfEl(btn, chat);
    if (!hit) return;
    const open = btn.getAttribute('aria-expanded') !== 'true';
    for (const other of hit.card.querySelectorAll('[data-rc-crit][aria-expanded="true"]')) {
      if (other === btn) continue;
      other.setAttribute('aria-expanded', 'false');
      const oid = other.getAttribute('aria-controls');
      const op = oid ? document.getElementById(oid) : null;
      if (op) op.hidden = true;
    }
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    const id = btn.getAttribute('aria-controls');
    const panel = id ? document.getElementById(id) : null;
    if (!panel) return;
    panel.hidden = !open;
    if (!open) return;
    if (panel.dataset.rcResolved === '1' || panel.dataset.rcLoading === '1') return;
    panel.dataset.rcLoading = '1';
    panel.innerHTML = rcTargetsLoadingHTML();
    const cid = String(btn.dataset.rcCrit || '');
    resolveCriterionTargets(chat, hit.m, cid).then((targets) => {
      panel.innerHTML = rcTargetsHTML(cid, targets);
      rcTargetStore.set(panel, targets);
      panel.dataset.rcResolved = '1';
      delete panel.dataset.rcLoading;
    }).catch(() => {
      // Beklenmeyen hata da YAPIYI bozmaz: iki yuva + neden çizilir.
      panel.innerHTML = rcTargetsHTML(cid, {
        source: null, test: null, oldVersion: null, missing: ['source:none', 'test:none'],
      });
      rcTargetStore.set(panel, { source: null, test: null, oldVersion: null, missing: ['source:none', 'test:none'] });
      panel.dataset.rcResolved = '1';
      delete panel.dataset.rcLoading;
    });
  }

  // Hedef tıklaması: çözülmüş hedefi mevcut dosya yüzeyinde açar. Silinen
  // satırda ESKİ içerik salt okunur açılır ve "eski sürüm" etiketi taşır.
  async function openCriterionTarget(chat, btn) {
    const panel = btn.closest('[data-rc-targets]');
    const targets = panel ? rcTargetStore.get(panel) : null;
    const kind = String(btn.dataset.rcTarget || '');
    const t = targets && targets[kind];
    if (!t || !t.file) { toast('hedef bulunamadı', 'err'); return; }
    const old = kind === 'source' && t.deleted ? targets.oldVersion : null;
    if (old && old.content != null) {
      await openWorkspaceTextAt(t.file, old.content, {
        line: targets.source && targets.source.line ? targets.source.line : old.line,
        old: true,
      });
      return;
    }
    await openWorkspaceFileAt(t.file, t.line || 0);
  }

  // Tek parçanın imzası. Metin gövdesi UZUNLUĞU bilinçli dışarıda: akışta
  // patchLive yerinde ekler, imza sabit kalır.
  function partSig(p, tIdx, ctx) {
    if (p.kind === 'reasoning') {
      const isLiveOne = ctx.live && tIdx === ctx.lastLiveReasoningIdx;
      return 'r' + SIG_SEP + ((p.text || '').trim() ? 1 : 0) + SIG_SEP +
        (p.uiOpen === undefined ? '·' : (p.uiOpen ? 1 : 0)) + SIG_SEP + (p.autoOpen ? 1 : 0) + SIG_SEP + (isLiveOne ? 1 : 0);
    }
    if (p.kind === 'text') return 't';
    if (p.kind === 'tool') {
      // Canlı çıktı imzaya girer: her yeni parça kartı yalnız KENDİSİNİ
      // yeniden bastırır (tüm sohbeti değil).
      const live = toolLiveOf(p.id);
      return 'T' + SIG_SEP + (p.id || '') + SIG_SEP + (p.name || '') + SIG_SEP + (p.status || '') + SIG_SEP +
        (p.streaming ? 1 : 0) + SIG_SEP + (p.open === undefined ? '·' : (p.open ? 1 : 0)) + SIG_SEP +
        ((p.args || '').length ? 1 : 0) + SIG_SEP + ((p.output || '').length ? 1 : 0) + SIG_SEP +
        ((p.display || '').length ? 1 : 0) + SIG_SEP + (live ? live.seq : 0) + SIG_SEP +
        (ctx.groupedIdxs.has(tIdx) ? 'g' + (ctx.groupFirst.get(tIdx) ? ctx.groupFirst.get(tIdx).first : '') : 's');
    }
    if (p.kind === 'batch') {
      return 'B' + SIG_SEP + (Array.isArray(p.ids) ? p.ids.length : 0) + SIG_SEP +
        (Number(p.successCount) || 0) + SIG_SEP + (Number(p.errorCount) || 0);
    }
    if (p.kind === 'question') {
      // ADIM ADIM kart: görünen adım (step) ve durum DOM'a YAZILIR. İmza
      // bunları taşımazsa renderChat'in artımlı yolları kartı "değişmedi"
      // sayıp atlıyor ve Devam/Geri tıklamaları ekranda hiç görünmüyordu.
      const draft = Array.isArray(p.draft) ? p.draft : [];
      const custom = Array.isArray(p.custom) ? p.custom : [];
      return 'Q' + SIG_SEP + (p.id || '') + SIG_SEP + (p.status || '') + SIG_SEP +
        (Number(p.step) || 0) + SIG_SEP + (p.questions || []).length + SIG_SEP +
        draft.map((a) => (Array.isArray(a) ? a.join('|') : String(a || ''))).join('|') + SIG_SEP +
        custom.map((c) => String(c || '')).join('|');
    }
    if (p.kind === 'subagent') {
      return 'S' + SIG_SEP + (p.status || '') + SIG_SEP + String(p.text || '').length + SIG_SEP +
        String(p.preview || '').length + SIG_SEP + (p.tools || 0) + SIG_SEP + (p.lastTool || '') + SIG_SEP +
        (p.steps || 0) + SIG_SEP + (p.retrying || 0) + SIG_SEP + (p.error ? 1 : 0) + SIG_SEP +
        (p.durationMs || 0) + SIG_SEP + (p.uiOpen === true ? 1 : 0);
    }
    return String(p.kind);
  }

  // Kabuk imzası: parça-dışı görünüm (başlık, agent özeti, legacy düşünce,
  // grupların aç/kapa durumu). Canlı/meta bilinçli dışarıda — onlar parça ve
  // kuyruk katmanında.
  function shellSig(m, idx, chat, ctx, workers) {
    if (m.role === 'user') {
      if (m.meta && m.meta.subResults) {
        return 'us' + SIG_SEP + String(contentText(m.content).length) + SIG_SEP + String(m.meta.subResultsTitle || '');
      }
      // Worker noktaları KABUĞUN parçasıdır: bir koşu bitince nokta çıkar,
      // etiketi süre/adım kazanır — kullanıcı mesajı o zaman yeniden basılır.
      const wsig = workerSig((workers && workers.get(idx)) || [], chat);
      return 'u' + SIG_SEP + String(contentText(m.content).length) + SIG_SEP + (m.attachments || []).length + SIG_SEP + (m.meta && m.meta.consumed ? 1 : 0) + SIG_SEP + wsig;
    }
    const meta = m.meta || {};
    const out = ['a', meta.subContainer ? 1 : 0, m.timelineFromContent ? 1 : 0, ctx.cont ? 1 : 0];
    const ag = meta.agent;
    out.push(ag && typeof ag === 'object' ? [ag.mode, ag.steps, ag.tool_calls, ag.duration_ms, ag.reason].join(',') : '');
    // Koşu katmanı ("worker") aç/kapa durumu KABUĞUN parçasıdır: tıklama yalnız
    // bu imzayı değiştirir ve mesaj bütün olarak yeniden basılır (gövde gizlenir,
    // son çıktı metni belirir).
    // Değişen dosyalar alt bilgisi de kabuğun parçasıdır: liste (sayı) değişirse
    // mesaj bütün olarak yeniden basılır — imzada olmayan alan bayat DOM bırakır.
    if (ctx.run) {
      // Satır sayıları da imzanın parçası: liste aynı kalıp bir dosyanın sayısı
      // değişirse kabuk yeniden basılmalı — yoksa bayat rozet ekranda kalır.
      const st = runFileStats(m);
      const ssig = Object.keys(st).map((k) => k + ':' + st[k].add + ',' + st[k].del).join(';');
      out.push('W' + SIG_SEP + (ctx.runOpen ? 1 : 0) + SIG_SEP + runChangedFiles(m).length + SIG_SEP + ssig);
      // Sonuç kartı da kabuğun parçasıdır: test kaydı, red sayısı ya da
      // harcama değişirse mesaj bütün olarak yenilenir (bayat kart kalmaz).
      out.push('C' + SIG_SEP + resultCardSig(m));
    }
    if (!ctx.hasReasoningPart && m.reasoning) {
      out.push('R' + SIG_SEP + m.reasoning.length + SIG_SEP + (m.uiReasonOpen === undefined ? '·' : (m.uiReasonOpen ? 1 : 0)));
    }
    if (m.toolGroups) {
      out.push('G' + SIG_SEP + Object.keys(m.toolGroups).map((k) => k + ':' + (m.toolGroups[k] ? 1 : 0)).join(','));
    }
    // SON TUR + PLAN KARTI durumu kabuğun parçasıdır: kart yalnız SON turda
    // basılır (bkz. msgTailHTML) ve `planApproved`/`planDismissed` onu kapatır.
    // İmzada olmasaydı yeni bir mesaj eklendiğinde eski turun kartı DOM'da
    // kalıyordu — kullanıcı geri bildirim yazdıktan sonra ESKİ kart hâlâ
    // tıklanabiliyor, tıklama da "yalnız son tur" korumasına takılıp sessizce
    // düşüyordu (ölçüldü: permfull-check E).
    out.push('L' + SIG_SEP + (idx === chat.messages.length - 1 ? 1 : 0)
      + SIG_SEP + (meta.planApproved || '-') + SIG_SEP + (meta.planDismissed ? 1 : 0));
    return out.join(SIG_SEP);
  }

  // Kuyruk imzası: parça sonrası bölge (içerik aynası, yazıyor, hata/meta).
  function tailSig(m, ctx) {
    const meta = m.meta || {};
    const out = [];
    if (!ctx.sawTextPart && m.content && !m.timelineFromContent) out.push('fb' + String(m.content).length);
    if (!ctx.partsList.length && !m.content && ctx.live) out.push('typing');
    out.push(meta.error || '', meta.retrying ? 1 : 0, meta.retryError || '', meta.stopped ? 1 : 0,
      meta.note || '', (meta.usage && meta.usage.total_tokens) || '');
    return out.join(SIG_SEP);
  }

  function msgSigStr(m, idx, chat, ctx) {
    const parts = (m.role === 'assistant' && Array.isArray(m.timeline)) ? m.timeline.map((p, t) => partSig(p, t, ctx)) : [];
    return shellSig(m, idx, chat, ctx) + SHELL_SEP + parts.join(SIG_SEP) + SHELL_SEP + tailSig(m, ctx);
  }

  // Bir anlık görüntü: her mesaj için kabuk/parça/kuyruk imzaları + toplu imza.
  // reconcileChat bunları bir önceki kareyle karşılaştırır.
  function paintSnap(chat) {
    const streaming = isStreaming(chat.id);
    const lastIdx = chat.messages.length - 1;
    const ctxs = chat.messages.map((m, i) => partCtx(m, i, chat, streaming, lastIdx));
    // Worker noktaları: istem → koşu eşlemesi kare başına BİR kez kurulur; hem
    // kabuk imzasına hem mesaj HTML'ine aynı eşleme girer (mesaj başına tarama
    // O(n²) olurdu).
    const workers = workerOwners(chat);
    const shells = chat.messages.map((m, i) => shellSig(m, i, chat, ctxs[i], workers));
    const tails = chat.messages.map((m, i) => tailSig(m, ctxs[i]));
    const parts = chat.messages.map((m, i) => (m.role === 'assistant' && Array.isArray(m.timeline)) ? m.timeline.map((p, t) => partSig(p, t, ctxs[i])) : []);
    const sigs = chat.messages.map((m, i) => shells[i] + SHELL_SEP + parts[i].join(SIG_SEP) + SHELL_SEP + tails[i]);
    // Şerit (geri alma durumu) de imzaya girer: görünüp kaybolması artımlı yolu
    // geçersiz kılmalı, yoksa bayat DOM kalırdı.
    const revertSig = revertStripSig(chat);
    const sig = [chat.id, chat.mode, chat.messages.length, pickModel(chat), revertSig, sigs.join(MSG_SEP)].join(MSG_SEP);
    return { chatId: chat.id, sig, revertSig, sigs, shells, tails, parts, count: chat.messages.length, len: new Map(), at: 0, workers };
  }

  // Tam render sonrası: kuyruk parçasının DOM'a yazılmış hâlini kaydet ki
  // sonraki patch aynı metni bir daha eklemesin.
  function primePaint(chat) {
    const idx = chat.messages.length - 1;
    const m = chat.messages[idx];
    if (!m || m.role !== 'assistant' || !Array.isArray(m.timeline) || !m.timeline.length) return;
    const pIdx = m.timeline.length - 1;
    const p = m.timeline[pIdx];
    const len = p.kind === 'tool' ? String(p.args || '').length : String(p.text || '').length;
    paint.len.set(idx + ':' + pIdx, len);
  }

  // Markdown yeniden ayrıştırması pahalıdır (uzun kod bloğu her karede yeniden
  // kurulmasın): metin akışında ~10 tazeleme/sn yeterli, son parça zamanlayıcıyla
  // yakalanır.
  function scheduleTailFlush(ms) {
    if (tailFlushTimer) return;
    tailFlushTimer = setTimeout(() => {
      tailFlushTimer = null;
      scheduleRender();
    }, Math.max(30, ms));
  }

  // İç kaydırmalı canlı paneller (düşünce gövdesi, yazma/düzenleme önizlemesi,
  // diff panelleri): kullanıcı en alttaysa yeni satırları takip et, yukarı
  // kaydırdıysa konumuna dokunma. Panel her render'da yeniden kurulduğu için
  // (outerHTML) konum, kayıtlı durumdan geri verilir.
  function syncInnerScroll(el) {
    const key = el && el.dataset ? (el.dataset.rbody || el.dataset.tscroll) : '';
    if (!key || !el.clientHeight) return; // kapalı/gizli panel: kayıtlı konum dursun
    const st = innerScroll.get(key);
    if (st && !st.stick) {
      el.scrollTop = st.top;
      return;
    }
    // Canlı bayrak yalnız KAYIT YOKKEN takibi başlatır; kullanıcı yukarı
    // kaydırdıysa (kayıt stick=false) konumuna dokunulmaz. Eski OR koşulu canlı
    // bayrağı kullanıcı konumunun üstüne koyuyordu: yukarı kaydırılan yazma/
    // düşünce paneli her render'da dibe savruluyordu (check:toolrow düşüşü).
    // NOT: geometri ("dipte mi") burada KULLANILMAZ — panel her render'da
    // yeniden kurulduğu için taze öğe 0'dan başlar ve "dipte değil" sanılırdı;
    // takip kararı yalnız kayıtlı kullanıcı niyetine dayanır.
    if ((st && st.stick) || (!st && el.dataset.live === '1')) {
      el.scrollTop = el.scrollHeight;
      innerScroll.set(key, { top: el.scrollTop, stick: true });
    }
  }

  // Metin parçalarının DOM'u kaynaktan geride kaldıysa tamamlar. Yazım hızı
  // sınırlıdır (markdown yeniden ayrıştırması pahalıdır), ama sınır yalnız
  // GECİKTİRİR: gecikmiş kuyruk zamanlayıcıyla mutlaka yazılır.
  //
  // Neden ayrı yardımcı: metin parçasının imzası uzunluk taşımaz (partSig →
  // 't'), bu yüzden yapı değişip (yeni araç kartı, araç sonucu) artımlı yol
  // devreye girdiğinde metnin yazılmamış kuyruğunu hiçbir yol ele almıyordu —
  // kuyruk yalnız "son parça" olduğu sürece yazılıyordu ve cümlenin sonu ekranda
  // eksik kalıyordu. Yazılmış uzunluk DOM'da (data-tlen) durur: düğüm yeniden
  // kurulduğunda sayaç da tazelenir, bayat damga kalmaz.
  function flushTextParts(m, idx, node) {
    const tl = Array.isArray(m && m.timeline) ? m.timeline : [];
    const now = Date.now();
    const due = now - paint.at >= 100;
    let pending = false;
    let painted = false;
    for (let t = 0; t < tl.length; t++) {
      const p = tl[t];
      if (!p || p.kind !== 'text') continue;
      const text = String(p.text || '');
      if (!text.trim()) continue;
      const bodyEl = node.querySelector(`[data-tbody="${idx}:${t}"]`);
      if (!bodyEl) return false; // düğüm yok: çağıran tam boyaya iner
      const shown = Number(bodyEl.dataset.tlen) || 0;
      if (text.length < shown) return false; // kaynak kısaldı: tam boyaya in
      if (text.length === shown) continue;
      if (!due) { pending = true; continue; }
      bodyEl.innerHTML = md(text, { cites: citesOf(m) });
      bodyEl.dataset.tlen = String(text.length);
      painted = true;
    }
    if (painted) paint.at = now;
    if (pending) scheduleTailFlush(120);
    return true;
  }

  // Akış sırasında yalnız canlı mesajın kuyruk parçasını günceller. true:
  // DOM tutarlı (tam render gerekmez). false: yapı beklendiği gibi değil —
  // çağıran tam render'a düşer.
  function patchLive(chat, box) {
    const idx = chat.messages.length - 1;
    const m = chat.messages[idx];
    if (!m || m.role !== 'assistant') return false;
    const tl = Array.isArray(m.timeline) ? m.timeline : [];
    const pIdx = tl.length - 1;
    const p = tl[pIdx];
    if (!p) return false;
    const el = box.querySelector(`.msg[data-idx="${idx}"]`);
    if (!el) return false;
    // Metnin yazılmamış kuyruğu: hız sınırı yalnız geciktirir, düşürmez.
    if (!flushTextParts(m, idx, el)) return false;
    const key = idx + ':' + pIdx;
    const prev = paint.len.get(key) || 0;

    if (p.kind === 'reasoning') {
      const bodyEl = el.querySelector(`.reasoning-body[data-rbody="${key}"]`);
      // Boş (yalnız boşluk) parça render edilmez: DOM tutarlı, tam render gerekmez.
      if (!bodyEl) return !String(p.text || '').trim();
      const text = String(p.text || '');
      if (text.length < prev) return false;
      if (text.length > prev) {
        bodyEl.appendChild(document.createTextNode(text.slice(prev)));
        paint.len.set(key, text.length);
        const note = el.querySelector('.think-note');
        if (note) note.textContent = 'düşünüyor…';
      }
      syncInnerScroll(bodyEl);
      return true;
    }

    if (p.kind === 'text') {
      // Kuyruk yazımı patchLive'ın başında flushTextParts ile yapılır.
      return true;
    }

    if (p.kind === 'tool') {
      const len = String(p.args || '').length;
      if (len === prev) return true; // yeni fragman yok
      const html = toolCardHTML(p, idx, pIdx);
      const card = el.querySelector(`[data-tool-part="${key}"]`);
      if (!card) return false;
      card.outerHTML = html;
      paint.len.set(key, len);
      // Kart yeniden kuruldu: iç panel (yazma önizlemesi) sıfırlanmasın —
      // kullanıcı alttaysa en son yazılanı takip et, yukarıdaysa konumu koru.
      const fresh = el.querySelector(`[data-tool-part="${key}"]`);
      if (fresh) fresh.querySelectorAll('[data-tscroll]').forEach(syncInnerScroll);
      return true;
    }

    return false;
  }

  // ── artımlı uzlaştırma (yapı değişince flash'sız güncelleme) ──────────────
  // Yapı imzası değiştiğinde tüm listeyi innerHTML ile yeniden kurmak yerine
  // yalnız değişen mesajı/parçayı DOM'da günceller. Anlaşılmayan bir durumda
  // (düğüm eksik, kabuk değişti) false döner → çağıran tam render'a düşer.

  function samePrefix(a, b) {
    if (b.length > a.length) return false;
    for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }

  // Tek mesaj düğümünü değiştir; HTML boşsa düğümü kaldır.
  function replaceMsgNode(box, idx, html) {
    const node = box.querySelector(`.msg[data-idx="${idx}"]`);
    if (!html) { if (node) node.remove(); return true; }
    if (!node) return false;
    node.outerHTML = html;
    return true;
  }

  // Son mesaja yeni parçaları yerinde ekle: yeni parça HTML'i tail'in ÖNÜNE
  // girer, sonra tail (yazıyor/hata/meta) yerinde yeniden basılır.
  function appendParts(node, m, idx, chat, ctx, from, to) {
    const tail = node.querySelector(`.msg-tail[data-msgtail="${idx}"]`);
    if (!tail) return false;
    // Koşu katmanında kuyruk sarmalayıcının DIŞINDADIR: yeni parçalar gövdenin
    // sonuna girer (tail'in önü yanlış yer olurdu). Gövde yoksa artımlı yol
    // güvenle düşsün — çağıran tam render'a iner.
    const runBody = ctx.run ? node.querySelector(`.run-body[data-run-body="${idx}"]`) : null;
    if (ctx.run && !runBody) return false;
    let html = '';
    for (let t = from; t < to; t++) html += partHTML(ctx.partsList[t], m, idx, t, chat, ctx);
    if (html) {
      if (runBody) runBody.insertAdjacentHTML('beforeend', html);
      else tail.insertAdjacentHTML('beforebegin', html);
    }
    tail.outerHTML = msgTailHTML(m, idx, chat, ctx);
    return true;
  }

  // Tek parçanın DOM düğümü (yerinde değiştirme hedefi). Yoksa null.
  function partNode(node, p, idx, t, ctx) {
    if (p.kind === 'tool' && !ctx.groupedIdxs.has(t)) return node.querySelector(`[data-tool-part="${idx}:${t}"]`);
    if (p.kind === 'text') return node.querySelector(`[data-tbody="${idx}:${t}"]`);
    if (p.kind === 'subagent') return node.querySelector(`[data-sub-part="${idx}:${t}"]`);
    if (p.kind === 'question') return node.querySelector(`[data-qpart="${idx}:${t}"]`);
    if (p.kind === 'reasoning') {
      const head = node.querySelector(`[data-reasoning-part="${idx}:${t}"]`);
      return head ? head.closest('.reasoning') : null;
    }
    return null;
  }

  // Değişen parçaları yerinde değiştir (araç kartı durumu, aç/kapa, düşünce
  // canlılığı/kapanışı...). `upto`: yalnız ilk N parça taranır — parçalar
  // büyürken yeni kuyruk parçaları appendParts'a bırakılır. Tüm değişimler
  // uygulanabildiyse true; düğüm eksikse false (çağıran tam render'a düşer).
  function patchParts(node, m, idx, chat, ctx, prevParts, nextParts, upto) {
    const to = Math.min(upto === undefined ? nextParts.length : upto, nextParts.length);
    for (let t = 0; t < to; t++) {
      if (prevParts[t] === nextParts[t]) continue;
      const p = ctx.partsList[t];
      const el = partNode(node, p, idx, t, ctx);
      if (!el) continue; // düğüm yoksa bu parçayı atla, tüm mesajı yeniden kurma
      // Alt ajan kartının düğümü akış sırasında YERİNDE kalsın (düğüm kimliği
      // korunur; tıklama/yazı kaybolmaz). Yalnız canlı özet + çipler yerinde
      // tazelenir; durum/aç-kapa değiştiyse kartın içi tazelenir, KÖK kalır.
      if (p.kind === 'subagent') {
        const prevFields = String(prevParts[t] || '').split(SIG_SEP);
        const nextFields = String(nextParts[t] || '').split(SIG_SEP);
        const statusChanged = prevFields[1] !== nextFields[1];
        const openChanged = prevFields[prevFields.length - 1] !== nextFields[nextFields.length - 1];
        if (statusChanged || openChanged) {
          // Kök düğüm KORUNUR: yalnız içerik + sınıflar tazelenir. (Eskiden
          // `el.outerHTML = ...` kartı komple değiştiriyordu; akış sırasında
          // queued→running geçişi kart düğümünü öldürüp bas→bırak'ı koparıyor,
          // açık kartın yazı alanını ve tıklamayı kaybettiriyordu.)
          const tmp = document.createElement('div');
          tmp.innerHTML = partHTML(p, m, idx, t, chat, ctx);
          const fresh = tmp.firstElementChild;
          if (fresh) {
            const inp = el.querySelector('.sa-msg-input');
            const typed = inp ? inp.value : '';
            const hadFocus = !!(inp && document.activeElement === inp);
            el.className = fresh.className;
            el.innerHTML = fresh.innerHTML;
            const next = el.querySelector('.sa-msg-input');
            if (next && typed) { next.value = typed; if (hadFocus) next.focus(); }
          }
        } else {
          const tmp = document.createElement('div');
          tmp.innerHTML = partHTML(p, m, idx, t, chat, ctx);
          const newLive = tmp.querySelector('.sub-live') || tmp.querySelector('.sub-mini');
          const oldLive = el.querySelector('.sub-live') || el.querySelector('.sub-mini');
          if (newLive && oldLive) oldLive.textContent = newLive.textContent;
          const newChips = tmp.querySelector('.sub-chips');
          const oldChips = el.querySelector('.sub-chips');
          if (newChips && oldChips) oldChips.innerHTML = newChips.innerHTML;
        }
        continue;
      }
      el.outerHTML = partHTML(p, m, idx, t, chat, ctx);
    }
    return true;
  }

  // İki kabuk imzası YALNIZ koşu katmanı ("worker") aç/kapa alanında mı
  // ayrışıyor? Bu alan dışında hiçbir şey değişmediyse kabuğu yeniden basmaya
  // gerek yok: kök sınıf yerinde eşitlenir, alt ajan kartı yaşamaya devam eder.
  function onlyRunStateChanged(before, after) {
    const norm = (s) => String(s || '').replace(new RegExp('W' + SIG_SEP + '[01]', 'g'), 'W');
    return norm(before) === norm(after);
  }

  // Kabuğun yalnız KÖK SINIFINI ve koşu katmanına bağlı "son çıktı" bloğunu
  // yerinde eşitler — kart düğümü (ve karttaki yazı alanı) korunur. Yapı
  // değiştiyse false döner; çağıran güvenli yola (mesajı bütün olarak basma)
  // düşer.
  function syncShellClass(node, m, idx, chat, workers) {
    const tmp = document.createElement('div');
    tmp.innerHTML = messageHTML(m, idx, chat, workers);
    const fresh = tmp.firstElementChild;
    if (!fresh || !node.classList.contains('msg') || !fresh.classList.contains('msg')) return false;
    const head = node.querySelector('[data-run-head]');
    const fHead = fresh.querySelector('[data-run-head]');
    if (!!head !== !!fHead) return false;
    if (!!node.querySelector('.run-body') !== !!fresh.querySelector('.run-body')) return false;
    // Değişen dosyalar alt bilgisi de yapısal bir blok: bir tarafta varsa
    // öbüründe de olmalı — yoksa güvenli yola (mesajı bütün basma) düşülür.
    if (!!node.querySelector('.run-files') !== !!fresh.querySelector('.run-files')) return false;
    if (!!node.querySelector('.msg-tail') !== !!fresh.querySelector('.msg-tail')) return false;
    node.className = fresh.className;
    if (head && fHead) head.setAttribute('aria-expanded', fHead.getAttribute('aria-expanded') || 'false');
    // Katman kapalıyken son çıktı metni başlığın altında durur (döküm yerine
    // okunur sonuç), açılınca kalkar. Sıra: başlık → son çıktı → gövde.
    const oldLast = node.querySelector('.run-last');
    const newLast = fresh.querySelector('.run-last');
    if (newLast && !oldLast && head) head.insertAdjacentElement('afterend', newLast);
    else if (oldLast && !newLast) oldLast.remove();
    return true;
  }

  function reconcileChat(view, box, snap) {
    const chat = view;
    const prev = paint;
    if (prev.chatId !== chat.id || !Array.isArray(prev.sigs) || !Array.isArray(prev.parts)) return false;
    // Şerit mesaj listesinin SONUNDA ayrı bir öğedir: durumu değiştiyse artımlı
    // uzlaştırma onu güncellemez → güvenli yedek olan tam boyaya dön.
    if ((prev.revertSig || '') !== (snap.revertSig || '')) return false;
    const streaming = isStreaming(chat.id);
    const lastIdx = chat.messages.length - 1;
    const oldCount = prev.count || 0;
    const newCount = chat.messages.length;

    const min = Math.min(oldCount, newCount);
    for (let i = 0; i < min; i++) {
      if (prev.sigs[i] === snap.sigs[i]) continue;
      const node = box.querySelector(`.msg[data-idx="${i}"]`);
      const prevParts = prev.parts[i] || [];
      const nextParts = snap.parts[i] || [];
      // Kabuk (başlık/agent/legacy/grup aç-kapa) değiştiyse güvenli yol: mesajı
      // bütün olarak yenile.
      const hasSubagentPart = (chat.messages[i].timeline || []).some((pp) => pp.kind === 'subagent');
      // Kart taşıyan mesajda kabuk değişse de (adım/süre günceli) mesajı bütün
      // olarak yeniden kurmak kartı ve karttaki yazı alanını yok ediyordu;
      // parça düzeyinde güncelleme sürdürülür. TEK istisna koşu katmanı
      // aç/kapa: o durum kök sınıfta yaşar (.run-collapsed .run-body'yi gizler)
      // ve kök sınıf + "son çıktı" bloğu yerinde eşitlenir — kart yine korunur.
      // Başka bir kabuk alanı değiştiyse güvenli yol: tam basım.
      let shellOk = prev.shells[i] === snap.shells[i];
      if (!shellOk && hasSubagentPart && node && onlyRunStateChanged(prev.shells[i], snap.shells[i])) {
        shellOk = syncShellClass(node, chat.messages[i], i, chat, snap.workers);
      }
      if (node && shellOk) {
        const ctx = partCtx(chat.messages[i], i, chat, streaming, lastIdx);
        // Metin kuyruğu yapı değişiminde de tamamlanır: imza uzunluk
        // taşımadığı için artımlı yol metnin sonunu atlıyordu.
        if (!flushTextParts(chat.messages[i], i, node)) {
          if (!replaceMsgNode(box, i, messageHTML(chat.messages[i], i, chat, snap.workers))) return false;
          continue;
        }
        const tail = () => node.querySelector(`.msg-tail[data-msgtail="${i}"]`);
        const lenEq = nextParts.length === prevParts.length;
        // Parçalar aynı, yalnız kuyruk (yazıyor/hata/meta/usage) değişti:
        // mesajı yeniden basmadan yalnız kuyruğu yenile.
        if (lenEq && samePrefix(nextParts, prevParts)) {
          const t = tail();
          if (t) { t.outerHTML = msgTailHTML(chat.messages[i], i, chat, ctx); continue; }
          return false;
        }
        // Parçalar büyüdüyse: değişen eski parçaları yerinde güncelle (örn.
        // düşünce canlılığı bitti/kapandı), sonra yeni parçaları ekle.
        if (nextParts.length > prevParts.length && prevParts.length &&
            patchParts(node, chat.messages[i], i, chat, ctx, prevParts, nextParts, prevParts.length)) {
          if (appendParts(node, chat.messages[i], i, chat, ctx, prevParts.length, nextParts.length)) continue;
        }
        // Aynı sayıda parça: değişen parçaları yerinde değiştir + kuyruğu yenile.
        if (lenEq && prevParts.length && patchParts(node, chat.messages[i], i, chat, ctx, prevParts, nextParts)) {
          const t = tail();
          if (t) { t.outerHTML = msgTailHTML(chat.messages[i], i, chat, ctx); continue; }
          return false;
        }
      }
      if (!replaceMsgNode(box, i, messageHTML(chat.messages[i], i, chat, snap.workers))) return false;
    }
    // Yeni mesajlar: sona ekle.
    for (let i = min; i < newCount; i++) {
      const html = messageHTML(chat.messages[i], i, chat, snap.workers);
      if (html) box.insertAdjacentHTML('beforeend', html);
    }
    // Silinen mesajlar.
    for (let i = newCount; i < oldCount; i++) {
      const node = box.querySelector(`.msg[data-idx="${i}"]`);
      if (node) node.remove();
    }
    paint = snap;
    primePaint(chat);
    renderAttStrip();
    hydrateAttImages();
    return true;
  }


  // Canlı akışta araç çağrısı izi: zarf/çit/çıplak-JSON göstergeleri.
  const TOOLCALL_HINT = /tool_?call|"arguments"\s*:|"parameters"\s*:|"name"\s*:/i;

  // Canlı mesajın zaman çizelgesindeki tamamlanmış araç zarflarını karta
  // çevirir (metin parçaları korunur, sıra bozulmaz). Değişiklik olduysa true.
  function absorbEnvelopesMsg(m) {
    if (!m || m.role !== 'assistant') return false;
    if (!Array.isArray(m.timeline) || !m.timeline.length) return false;
    const r = window.RemonaToolParse.absorbTimeline(m.timeline);
    if (!r.changed) return false;
    m.timeline = r.timeline;
    return true;
  }

  function ensureTimeline(m) {
    if (!m || m.role !== 'assistant') return;
    if (Array.isArray(m.timeline) && m.timeline.length) {
      // Kayıtlı çizelgede kontrol çağrısı kartı kalmış olabilir (finish →
      // nihai cevap metni, subagents → düşürülür). Her render'da denenir,
      // ilk dönüşümden sonra değişiklik kalmaz.
      if (window.RemonaToolParse.normalizeControlCards(m.timeline)) m.timelineFromContent = true;
      return;
    }
    const content = String(m.content || '');
    // Hızlı çık: ne kanonik/ek zarf işareti ne de kod çiti var.
    if (!/tool_?calls?/i.test(content) && content.indexOf('```') < 0) return;
    const segs = window.RemonaToolParse.splitEnvelopes(content);
    // Çözülen blok yoksa metin kalsın; kontrol çağrısı çözüldüyse (finish
    // özeti metne döndü) çizelge yine kurulur.
    if (!segs.some((s) => s.kind === 'tool') && !segs.controlHandled) return;
    const timeline = [];
    segs.forEach((s, i) => {
      if (s.kind === 'text') {
        if (s.text.trim()) timeline.push({ kind: 'text', text: s.text.trim() });
        return;
      }
      timeline.push({
        kind: 'tool',
        id: 'mirror_' + i,
        name: s.name,
        args: s.args,
        status: 'ok',
        display: 'web kaydı',
        output: '',
        open: false,
        // Kayıttan çözülen kartlarda komut/argüman gösterilmez (kullanıcı
        // isteği): ad + sonuç yeterli. Canlı koşu kartları etkilenmez.
        mirror: true,
      });
    });
    if (!timeline.length) {
      // Yalnız kontrol bloğu vardı (ör. subagents): ham aynayı bastırıp BOŞ
      // balon bırakma — mesaj olduğu gibi kalsın.
      return;
    }
    m.timeline = timeline;
    // İçerik aynası ham hâlde KALIR (kopyala/dışa aktar), ama gösterim artık
    // timeline'dan yapılır: messageHTML ham aynayı bir daha basmasın.
    m.timelineFromContent = true;
  }

  // Asistan mesajının parça-dışı açılışı: başlık + agent özeti + (varsa) legacy
  // düşünce bloğu. Artımlı eklemede değişmez; yeniden basılmaz.
  function msgOpenHTML(m, idx, chat, ctx) {
    const parts = [];
    // Koşu katmanı durumu .msg kökünde yaşar: kapalıyken gövde gizlenir
    // (.run-collapsed), açıkken son çıktı metni gizlenir — tıklama yalnız bu
    // iki sınıfı çevirir.
    const runCls = ctx.run ? ' run ' + (ctx.runOpen ? 'run-open' : 'run-collapsed') : '';
    parts.push(`<div class="msg assistant${runCls}" data-idx="${idx}">`);
    // reMona sadeliği: düz ajan yanıtının KİMLİK KARTI yok — avatar, ad ve saat
    // satırın üstünde durmuyor, yanıt doğrudan koşu özetiyle başlıyor. Alt ajan
    // kapsayıcısı tek istisna: orada "kim konuştu" bilgisi rapor satırının
    // kendisidir. Saat kaybolmuyor — eylem şeridinin ipucunda duruyor.
    const bare = !ctx.cont && !m.meta.subContainer;
    const idHead = (!ctx.cont && m.meta.subContainer) ? `
        <span class="role-dot">n</span>
        <span class="who">${whoLabel(m, chat)}</span>` : '';
    const whenHead = (!ctx.cont && m.meta.subContainer)
      ? `<span class="when">${clockTime(m.ts)}</span>` : '';
    // Sıfırlama ("bu noktaya sıfırla"): koşu dosya değiştirdiyse (anlık
    // görüntü varsa) ve akış durgunsa; iki tıkla çalışır (1. tık kurar).
    // Sınır zaten kuruluysa düğme ETKİN kalır ("on"): şerit aynı noktayı gösterir.
    const atBoundary = !!(chat.revert && chat.revert.cutIdx === idx);
    const revertBtn = (m.meta && m.meta.agent && m.meta.agent.snapshot_id && !ctx.live)
      ? `<button class="icon-btn msg-act${atBoundary ? ' on' : ''}" data-revert-msg="${idx}" title="Bu noktaya sıfırla (Ctrl+Alt+Z) — sonraki iletiler geri alınır, dosyalar geri yüklenir; Yinele ile geri getirilir" aria-label="Bu noktaya sıfırla">${ICON('undo', 14)}</button>`
      : '';
    parts.push(`
      <div class="msg-head${ctx.cont ? ' cont' : ''}${bare ? ' bare' : ''}" title="${esc(clockTime(m.ts))}">
        ${idHead}
        <span class="grow"></span>
        ${whenHead}
        ${revertBtn}
        <button class="icon-btn msg-act" data-copy-msg="${idx}" title="Yanıtı kopyala" aria-label="Yanıtı kopyala">${ICON('clipboard', 14)}</button>
      </div>`);

    // Coder koşusu özeti — reMona "Worked for 51m 6s" satırı gibi TEK satır:
    // süre önce, sonra adım/araç, sonda toplam +/-. (İzin modu rozeti başlıkta ve
    // composer'da zaten görünür — satırda tekrar edilmez.)
    // Biten koşuda bu satır aynı zamanda KOŞU KATMANININ ("worker") başlığıdır:
    // tıklanınca iş dökümü açılır/kapanır. Çipler kapalıyken de koşunun özetini
    // taşır — katlanmış hâlde ne kadar sürdüğü/adım sayısı görünür kalır.
    const ag = m.meta.agent;
    const chips = [];
    if (ag && typeof ag === 'object' && typeof ag.steps === 'number') {
      // Süre insan dilinde ("5 dk 11 sn çalıştı"); ham "311.0 sn" değeri
      // satırın en uzun, en teknik parçasıydı.
      if (typeof ag.duration_ms === 'number') chips.push(`<span class="as-chip">${fmtSecs(ag.duration_ms)} çalıştı</span>`);
      chips.push(`<span class="as-chip">${ag.steps} adım</span>`);
      if (typeof ag.tool_calls === 'number') chips.push(`<span class="as-chip">${ag.tool_calls} araç</span>`);
      // Koşu maliyeti (ana süreç muhasebesi): fiyat varsa USD, yoksa token
      // toplamı; ikisi de yoksa çip çizilmez (uydurma sayı yok). USD biçimi
      // tek kaynaktan (renderer/usd.js) gelir — üçüncü bir stil yok.
      if (m.meta.cost && m.meta.cost.priced !== false && Number.isFinite(Number(m.meta.cost.usd))) {
        chips.push(`<span class="as-chip">${window.RemonaUsd ? window.RemonaUsd.usdFixed(m.meta.cost.usd) : '$' + Number(m.meta.cost.usd).toFixed(4)}</span>`);
      } else if (m.meta.cost && m.meta.cost.tokens && m.meta.cost.tokens.total) {
        chips.push(`<span class="as-chip">${window.RemonaStats ? window.RemonaStats.fmtTok(m.meta.cost.tokens.total) : m.meta.cost.tokens.total} token</span>`);
      }
      const okEnd = !ag.reason || ['done', 'completed', 'finished'].includes(ag.reason);
      // 'subagents' bir hata değil: koşu normalde biter ve iş alt ajanlara
      // devredilir. Etiketsiz kalınca "bitiş: subagents" kırmızı görünüyordu.
      const handoff = ag.reason === 'subagents';
      const endLabels = {
        completed: 'tamamlandı', done: 'tamamlandı',
        canceled: 'durduruldu', max_steps: 'adım sınırı',
        repeated_tool_call: 'tekrarlı çağrı', error: 'hata',
        subagents: 'alt ajanlara devretti',
      };
      // NORMAL bitişte durum yazılmaz: "tamamlandı" her turda tekrar eden,
      // bilgi taşımayan bir rozetti. Yalnız olağan dışı son (durdu, hata,
      // adım sınırı, devir) satırda anılır.
      if (!okEnd) chips.push(`<span class="as-chip${handoff ? '' : ' err'}">${endLabels[ag.reason] || 'bitiş: ' + esc(String(ag.reason))}</span>`);
      const diff = msgDiffTotals(m);
      if (diff.adds || diff.dels) chips.push(diffChipHTML(diff));
    }
    // Katlanabilir koşuda satırın adı "worker" olur (dökümü açan şey budur);
    // satırın kendisi tıklama hedefidir ve klavyeyle de çalışır.
    if (ctx.run) chips.unshift('<span class="as-chip rw-name">worker</span>');
    if (ctx.run || chips.length) {
      const head = ctx.run
        ? ` data-run-head="${idx}" role="button" tabindex="0" aria-expanded="${ctx.runOpen ? 'true' : 'false'}" title="İş dökümünü aç/kapat"`
        : '';
      const chev = ctx.run ? `<span class="rw-chevron">${ICON('chevron', 12)}</span>` : '';
      parts.push(`<div class="agent-summary${ctx.run ? ' run-head' : ''}"${head}>${chips.join('')}<span class="grow"></span>${chev}</div>`);
    }

    // Eski kayıt fallback'i: timeline'da düşünce parçası yoksa m.reasoning'i
    // tek blok olarak başa koy (birleştirilmiş eski biçim). Koşu katmanı
    // kurulduysa blok GÖVDENİN içine girer (messageHTML) — dökümün parçası,
    // katlanınca gizlenir.
    if (!ctx.run) parts.push(legacyReasoningHTML(m, idx, ctx));
    return parts.join('');
  }

  // Birleştirilmiş (timeline öncesi) düşünce bloğu: parça yoksa m.reasoning'i
  // tek blok olarak basar. Yoksa ''.
  function legacyReasoningHTML(m, idx, ctx) {
    if (ctx.hasReasoningPart || !m.reasoning) return '';
    return reasoningBlockHTML({
      text: m.reasoning,
      uiOpen: m.uiReasonOpen,
      liveOpen: ctx.live && !m.content,
      note: ctx.live && !m.content ? 'düşünüyor…' : '',
    }, idx, -1);
  }

  // Tek bir zaman çizelgesi parçası. Gövde: parçalar ÜRETİM SIRASIYLA render
  // edilir — her düşünce bloğu kendi yerinde durur, hiçbiri birleştirilmez.
  function partHTML(p, m, idx, tIdx, chat, ctx) {
    if (p.kind === 'reasoning') {
      if (!(p.text || '').trim()) return '';
      const isLiveOne = ctx.live && tIdx === ctx.lastLiveReasoningIdx;
      return reasoningBlockHTML({
        text: p.text,
        uiOpen: p.uiOpen,
        autoOpen: p.autoOpen,
        liveOpen: isLiveOne,
        // reMona gibi süre: akışta "düşünüyor…", bitince "N sn".
        note: isLiveOne ? 'düşünüyor…' : (p.durationMs ? fmtSecs(p.durationMs) : ''),
      }, idx, tIdx);
    }
    if (p.kind === 'text') {
      if (!(p.text || '').trim()) return '';
      // data-tbody: akışta bu parça yerinde güncellenir (patchLive).
      // data-tlen: DOM'a YAZILMIŞ kaynak uzunluğu. Damga düğümün kendisinde
      // durur (haritada değil): mesaj düğümü yeniden kurulduğunda sayaç da
      // tazelenir ve "yazılmamış kuyruk" yanlış okunmaz.
      return `<div class="msg-body" data-tbody="${idx}:${tIdx}" data-tlen="${String(p.text || '').length}" dir="auto">${md(p.text, { cites: citesOf(m) })}</div>`;
    }
    if (p.kind === 'batch') {
      const total = Array.isArray(p.ids) ? p.ids.length : 0;
      const ok = Math.max(0, Number(p.successCount) || 0);
      const err = Math.max(0, Number(p.errorCount) || 0);
      // Toplu sonuç şeridi: sol kenar rengi durumun kendisidir (yeşil/kırmızı),
      // sayaçlar ayrı çiplerde — "2 başarılı · 1 hata" tek gri cümleydi.
      return `<div class="tool-batch-summary ${err ? 'err' : 'ok'}" role="status">${ICON(err ? 'warn' : 'check', 13)}`
        + `<b>${total} araç</b><span class="tbs-ok">${ok} başarılı</span>`
        + (err ? `<span class="tbs-err">${err} hata</span>` : '')
        + '</div>';
    }
    if (p.kind === 'tool') {
      // Ardışık araç çağrıları: 2+ ise tek katlanır grup kartına toplanır
      // (grup yalnız ilk parçada basılır).
      if (ctx.groupedIdxs.has(tIdx)) {
        const g = ctx.groupFirst.get(tIdx);
        return g ? toolGroupHTML(g, idx, chat) : '';
      }
      return toolCardHTML(p, idx, tIdx);
    }
    // Onay kartı: ask modunda değiştiren çağrı ya da her modda hassas dosya
    // erişimi (full modda "özel durumlarda yine sor" ayarı kapatırsa kart hiç
    // doğmaz) kullanıcı kararını bekliyor. Hassas kartta
    // "bu koşuda hep izin ver" YOKTUR: toplu onay koşu boyunca sır dosyalarını
    // açık bırakırdı (sunucu tarafı da hassas istekte always'ı yok sayar).
// Arka plan komutu kartı: `bash background:true` ile başlatılan iş
    // bittiğinde sohbette kalıcı bir iz bırakır. Komut + çıkış kodu + günlük
    // yolu; günlük dosya ajanın (ve kullanıcının) okuyabileceği yerde durur.
    if (p.kind === 'background') {
      const ok = p.exitCode === 0;
      const code = p.exitCode == null ? '—' : p.exitCode;
      // Bu kayıt UYGULAMANIN terminali değil: ajanın `bash background:true` ile
      // başlattığı komutun bitiş satırı. Bu yüzden satır araç satırlarının
      // gramerini kullanır (ikon + tür + komut + sonuç): terminal ikonu ve
      // "Terminal" etiketi, komutun ajan tarafından gönderildiğini söyler.
      return `<div class="bg-card${ok ? '' : ' bad'}" data-bg="${esc(String(p.id || ''))}" title="${esc(String(p.command || ''))}">
        <span class="tool-ico ac-ico">${ICON(ok ? 'terminal' : 'warn', 14)}</span>
        <span class="tool-kind">Terminal</span>
        <span class="ac-main"><code class="bg-cmd">${esc(String(p.command || '').slice(0, 200))}</code>
          <small class="bg-meta">arka plan · çıkış kodu: ${esc(String(code))}${p.logRel ? ` · günlük: ${esc(String(p.logRel))}` : ''}</small>
        </span>
      </div>`;
    }

    // Eski kayıtlarda kalmış ajan mesajı parçaları ARTIK ÇİZİLMEZ:
    // koordinasyon sohbette görünmez, yalnız "Ajanlar" panelinde yaşar.
    if (p.kind === 'agentmsg') return '';

    // Guardian uyarı satırı: eylem durdurulmadı, yalnız ikinci gözün gerekçesi
    // görünür (deny zaten onay kartına yükselir, ayrı satır açmaz).
    if (p.kind === 'guardian') {
      const v = String(p.verdict || 'warn');
      const why = Array.isArray(p.reasons) ? p.reasons.join('; ') : '';
      return `<div class="gx-line ${esc(v)}" data-guardian-line="1">
        <span class="gx-tag">guardian · ${esc(v)}</span>
        <span class="gx-why">${esc(why.slice(0, 240) || 'gerekçe yok')}</span>
      </div>`;
    }

    if (p.kind === 'approval') {
      const busy = p.status === 'pending';
      const sensitive = p.reason === 'sensitive';
      const label = p.tool === 'bash' ? 'Komut çalıştırma' : (p.tool === 'write_file' ? 'Dosya yazma' : (p.tool === 'edit_file' ? 'Dosya düzenleme' : (p.tool === 'patch' ? 'Çok dosyalı yama' : String(p.tool || 'Araç'))));
      // KARAR VERİLEN KART BEKLEYEN KART GİBİ OKUNMAZ: onaydan sonra başlık,
      // simge ve renk kararın kendisidir (izin verildi → ✓ yeşil, reddedildi →
      // ✕ kırmızı). "izin gerekiyor" başlığı soluk kalan kartta verilen izni
      // göstermiyordu — kullanıcı izni verdiği hâlde kart bekliyor gibi
      // duruyordu; "izin ver / her zaman izin ver" ile verilen iznin KAPSAMI da
      // kartta anılır.
      const decided = busy ? '' : (p.status === 'ok' ? 'ok' : (p.status === 'err' ? 'err' : 'timeout'));
      const scope = p.always === 'always' ? 'kalıcı kural yazıldı' : (p.always ? 'bu koşuda hep' : '');
      const state = decided === 'ok'
        ? 'izin verildi' + (scope ? ' · ' + scope : '')
        : (decided === 'err' ? 'reddedildi' : (decided === 'timeout' ? 'zaman aşımı — çalıştırılmadı' : 'onay bekliyor'));
      const heading = busy
        ? (sensitive ? `${label} — hassas dosya` : `${label} — izin gerekiyor`)
        : `${label} — ${decided === 'ok' ? 'izin verildi' : (decided === 'err' ? 'reddedildi' : 'zaman aşımı')}`;
      const ico = busy ? (sensitive ? 'lock' : 'hand') : (decided === 'ok' ? 'check' : (decided === 'err' ? 'x' : 'warn'));
      const fallback = sensitive ? 'Sır taşıyan dosya (.env, anahtar, kimlik deposu)' : 'Değişiklikten önce sor modu';
      // Kalıcı izin düğmesi yalnız kalıbı olan, hassas OLMAYAN isteklerde
      // görünür (sırlar kalıcı olarak açılamaz).
      const persistable = !sensitive && p.persistable === true;
      const savePreview = persistable && Array.isArray(p.save) && p.save.length
        ? (p.action ? p.action + ' → ' : '') + p.save.join(', ')
        : '';
      // Guardian rozeti: yükseltilen kartta karar + gerekçe görünür; "Yine de
      // çalıştır" düğmesi yalnız gerçek bir guardian reddinde çıkar.
      const gdec = p.guardian && typeof p.guardian === 'object' ? p.guardian : null;
      const gDeny = busy && !!gdec && (gdec.verdict === 'deny' || gdec.verdict === 'ask');
      const gWhy = gdec && Array.isArray(gdec.reasons) ? gdec.reasons.join('; ') : '';
      const gBadge = gdec && gdec.verdict
        ? `<small class="ac-guardian ${esc(String(gdec.verdict))}">guardian: ${esc(String(gdec.verdict))}${gWhy ? ' — ' + esc(gWhy.slice(0, 200)) : ''}</small>`
        : '';
      const hint = sensitive && busy
        ? `<small class="ac-hint">Hassas dosya erişimi her modda onaya bağlıdır — bu koşu için toplu izin verilemez.</small>`
        : (persistable && busy
          ? `<small class="ac-hint">Kalıcı izin <code>${esc(String(savePreview).slice(0, 160))}</code> kuralını <code>.remona/permissions.json</code> dosyasına yazar (bu proje için geçerlidir).</small>`
          : (persistable && p.always === 'always' && savePreview
            ? `<small class="ac-hint">İzin verilen dosyalar kalıcı kurala yazıldı: <code>${esc(String(savePreview).slice(0, 160))}</code></small>`
            : ''));
      return `<div class="approval-card${busy ? '' : ' done ' + decided}${sensitive ? ' sensitive' : ''}" data-approval="${esc(String(p.id || ''))}" data-state="${esc(busy ? 'pending' : decided)}" data-msg="${idx}">
        <span class="ac-ico">${ICON(ico, 16)}</span>
        <span class="ac-main"><b>${esc(heading)}</b><small>${p.detail ? `<code>${esc(String(p.detail).slice(0, 300))}</code>` : fallback}</small>${gBadge}${hint}</span>
        ${busy ? `<span class="ac-actions">
          <button class="ac-btn primary" data-approval-allow="1">İzin ver</button>
          ${gDeny ? '<button class="ac-btn warn" data-approval-override="1">Yine de çalıştır</button>' : ''}
          ${sensitive ? '' : '<button class="ac-btn" data-approval-always="1">Bu koşuda hep izin ver</button>'}
          ${persistable ? '<button class="ac-btn" data-approval-persist="1">Her zaman izin ver</button>' : ''}
          <button class="ac-btn deny" data-approval-deny="1">Reddet</button>
        </span>` : `<span class="ac-state">${esc(state)}</span>`}
      </div>`;
    }
    // Soru kartı (question aracı): model koşu ortasında kullanıcıya
    // soruyor. Seçenekler radio/checkbox, serbest metin her soruda var
    // (modelin eklemesine gerek yok). Yanıtlanınca kart özet moda düşer.
    if (p.kind === 'question') {
      const busy = p.status === 'pending';
      const qs = Array.isArray(p.questions) ? p.questions.slice(0, 5) : [];
      if (!busy) {
        const got = Array.isArray(p.answers) ? p.answers : [];
        const rows = qs.map((q, i) => {
          const a = Array.isArray(got[i]) ? got[i].filter((x) => String(x || '').trim()) : [];
          return `<div class="qq-done-row"><b>${esc(String(q.header || ('Soru ' + (i + 1))))}</b><span>${esc(a.length ? a.join(', ') : 'yanıtsız')}</span></div>`;
        }).join('');
        return `<div class="question-card done" data-question="${esc(String(p.id || ''))}" data-qpart="${idx}:${tIdx}" data-msg="${idx}">
          <span class="ac-ico">${ICON('help', 16)}</span>
          <span class="ac-main"><b>Sorular yanıtlandı</b><small>${rows}</small></span>
        </div>`;
      }
      // ADIM ADIM SORU: aynı anda TEK soru gösterilir. Kullanıcı her adımda
      // bir soruyu yanıtlar, "Devam" ile sıradakine geçer; son adımda
      // "Gönder" TÜM yanıtları koşuya iletir. Beş soruyu tek formda görmek
      // kararı zorlaştırıyordu; sıralı akış hem daha hızlı hem daha net.
      const total = qs.length || 1;
      const step = Math.min(Math.max(0, Number(p.step) || 0), total - 1);
      const draft = Array.isArray(p.draft) ? p.draft : [];
      const customs = Array.isArray(p.custom) ? p.custom : [];
      const q = qs[step] || {};
      const opts = Array.isArray(q.options) ? q.options.slice(0, 6) : [];
      const type = q.multiple === true ? 'checkbox' : 'radio';
      const name = `q-${esc(String(p.id || ''))}-${step}`;
      const held = Array.isArray(draft[step]) ? draft[step] : [];
      const optHTML = opts.map((o) => `
        <label class="qq-opt"><input type="${type}" name="${name}" value="${esc(String(o.label || ''))}"${held.includes(String(o.label || '')) ? ' checked' : ''}>
          <span><b>${esc(String(o.label || ''))}</b>${o.description ? `<small>${esc(String(o.description))}</small>` : ''}</span></label>`).join('');
      // İlerleme çubuğu: kaç soru yanıtlandı / toplam.
      const doneN = draft.map((a, i) => (Array.isArray(a) && a.length) || (customs[i] && String(customs[i]).trim()) ? 1 : 0).filter(Boolean).length;
      const dots = qs.map((_, i) => `<i class="${i < step ? 'done' : (i === step ? 'now' : '')}"></i>`).join('');
      const last = step >= total - 1;
      return `<div class="question-card" data-question="${esc(String(p.id || ''))}" data-qpart="${idx}:${tIdx}" data-msg="${idx}" data-step="${step}">
        <span class="ac-ico">${ICON('help', 16)}</span>
        <span class="ac-main">
          <b>Soru ${step + 1} / ${total} — koşu yanıt bekliyor</b>
          ${total > 1 ? `<small class="qq-progress" title="${doneN}/${total} yanıtlandı">${dots}</small>` : ''}
          <small><div class="qq-q" data-q="${step}">
            <div class="qq-qtitle">${esc(String(q.header || ''))}</div>
            <div class="qq-qtext">${esc(String(q.question || ''))}</div>
            ${optHTML}
            <input class="qq-custom" type="text" data-qcustom="${step}" value="${esc(String(customs[step] || ''))}" placeholder="Kendi yanıtın… (opsiyonel)">
          </div></small>
        </span>
        <span class="ac-actions">
          ${step > 0 ? '<button class="ac-btn" data-question-prev="1">Geri</button>' : ''}
          <button class="ac-btn primary" data-question-next="1">${last ? 'Gönder' : 'Devam'}</button>
          <button class="ac-btn deny" data-question-dismiss="1">Vazgeç</button>
        </span>
      </div>`;
    }
    // Alt ajan kartı: canlı durum + özet; karttan tam kayıt açılır.
    if (p.kind === 'subagent' && window.RemonaSubagents) {
      return window.RemonaSubagents.cardHTML(p, idx, tIdx);
    }
    return '';
  }

  // Kalıcı diff bloğu (B11): tamamlanmış düzenleme çağrılarından üretilir
  // (renderer/streamdiff.js). Açıklık durumu MESAJ üzerinde tutulur
  // (`m.diffOpen`) — render'lar ve sohbet yeniden açılışları arasında korunur.
  function msgDiffsHTML(m, idx) {
    const SD = window.RemonaStreamDiff;
    if (!SD || !m || !Array.isArray(m.timeline)) return '';
    const blocks = SD.collectForMessage(m.timeline);
    if (!blocks.length) return '';
    const open = !!m.diffOpen;
    const html = SD.toHTMLAll(blocks, () => open);
    if (!html) return '';
    return `<div class="msg-diffs" data-mdiffs="${idx}">${html}</div>`;
  }

  function partsHTML(m, idx, chat, ctx) {
    return ctx.partsList.map((p, t) => partHTML(p, m, idx, t, chat, ctx)).join('');
  }

  // Parça sonrası bölge: legacy içerik aynası, yazıyor göstergesi, hata/meta.
  // data-msgtail: artımlı eklemede yeni parçalar bunun ÖNÜNE girer; bu bölge
  // yerinde yeniden basılır.
  function msgTailHTML(m, idx, chat, ctx) {
    const parts = [];
    // Metin parçası yoksa eski davranış: content aynasını gövde olarak bas
    // (eski kayıtlar + done'da yalnız final_text). İçerikten timeline'a
    // DÖNÜŞTÜRÜLMÜŞ mesajlarda basılmaz — kartlar aynayı zaten taşıyor.
    // Ayna araç zarfı içeriyorsa yalnız METİN parçaları basılır: kartlar
    // görünürken ham `<<<TOOL_CALL>>>` gövdesi altına ikinci kez düşmesin.
    if (!ctx.sawTextPart && m.content && !m.timelineFromContent) {
      const segs = window.RemonaToolParse.splitEnvelopes(m.content);
      if (!segs.some((s) => s.kind === 'tool')) {
        parts.push(`<div class="msg-body" dir="auto">${md(m.content, { cites: citesOf(m) })}</div>`);
      } else {
        const textOnly = segs.filter((s) => s.kind === 'text').map((s) => s.text).join('\n\n');
        if (textOnly.trim()) parts.push(`<div class="msg-body" dir="auto">${md(textOnly, { cites: citesOf(m) })}</div>`);
      }
    }
    else if (!ctx.partsList.length && !m.content && ctx.live) parts.push(`<div class="typing"><i></i><i></i><i></i></div>`);

    // Kalıcı diff bloğu (B11): düzenleyen araç çağrısının sonucu yalnız araç
    // kartının katlanır gövdesinde kalmasın — mesajın altında, sohbet yeniden
    // açıldığında da görünen bir blok olarak dursun (kart kapalı olsa bile).
    if (m.role === 'assistant' && !m.meta.subContainer) {
      const diffsHTML = msgDiffsHTML(m, idx);
      if (diffsHTML) parts.push(diffsHTML);
    }

    // Kaynak paneli: uygulama arama döngüsünde okunan sayfalar. Yanıtın ÜSTÜNDE
    // liste olarak çizilir — kullanıcı cevabı okurken hangi kaynaklara dayandığı
    // görünür olmalı; panel metnin altında kalırsa gözden kaçar.
    // Mesaj KALICI kayıttan geldiği için sohbet yeniden açıldığında da görünür.
    if (Array.isArray(m.sources) && m.sources.length) {
      const rows = m.sources.map((s, i) => {
        const host = s.host || String(s.url || '').replace(/^https?:\/\//, '').split('/')[0];
        return `<a class="src-item" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer" title="${esc(s.url)}">
          <span class="src-n">${i + 1}</span>
          <span class="src-text">
            <span class="src-title">${esc(s.title || s.url)}</span>
            <span class="src-host">${esc(host)}</span>
          </span>
        </a>`;
      }).join('');
      parts.unshift(`<div class="msg-sources">
        <div class="src-head">${m.sources.length} kaynak</div>
        <div class="src-list">${rows}</div>
      </div>`);
    }

    const lastIdx = chat.messages.length - 1;
    const isLast = idx === lastIdx;
    if (m.meta.error) {
      // "Yeniden dene" YALNIZ son mesajda görünür ve kaydı SİLMEZ: aynı mesaj
      // yeniden kullanılır (kısmi içerik yeni denemenin ilk parçasına kadar
      // ekranda kalır). Daha eski hatalı mesajlarda yalnız hata metni kalır.
      const retryBtn = isLast
        ? ` <button class="btn-ghost btn-xs msg-retry" data-retry="${idx}">Yeniden dene</button>`
        : '';
      parts.push(`<div class="msg-error">${ICON('warn', 13)} <span>${esc(m.meta.error)}</span>${retryBtn}</div>`);
    } else if (m.meta.retrying) {
      // Yeniden bağlanma (reconnect) sürüyor: tur bitmedi, bekliyor. Deneme
      // sayacı VE son hatanın metni gösterilir — hata gizlenmez, böylece
      // kullanıcı neyin koptuğunu ve turun neden beklediğini görür.
      const n = m.meta.retryAttempt || 1;
      parts.push(`<div class="msg-meta">bağlantı koptu — ${n}/${MAX_RETRIES} deneme, yeniden bağlanılıyor (reconnect)…</div>`);
      if (m.meta.retryError) {
        parts.push(`<div class="msg-error live">${ICON('warn', 13)} <span>son hata: ${esc(m.meta.retryError)}</span></div>`);
      }
    }
    // Devam et: durdurulan / kesilen (uygulama kapandı, denemeler tükendi,
    // hata ile kesildi) SON tur kısmi işiyle yerinde duruyor — aynı mesaj
    // [Devam] yönergesiyle kaldığı yerden sürdürülür; yeni mesaj eklenmez.
    if (isLast && !ctx.live && m.role === 'assistant' && !m.meta.subContainer &&
        (m.meta.stopped || m.meta.interrupted ||
          (m.meta.error && (partialTextOf(m) || continueContextOf(m))))) {
      parts.push(`<div class="msg-actions"><button class="btn-ghost btn-xs" data-continue="${idx}">Devam et</button></div>`);
    }
    // Plan onayı — reMona `ExitPlanMode` onay yüzeyi birebir: başlık "Plan",
    // soru "Uygulama planını incele.", TEK "Onayla" seçeneği (reMona: "Exit plan
    // mode and start implementation.") ve serbest metin (reMona: geri bildirim).
    // Onay uygulamayı ÖNCEKİ izin modunda sürdürür; geri bildirim planı aynı
    // modda yeniden ürettirir; "Yalnız plan" kartı susturur. Koşu sürerken ve
    // karar verildikten sonra aksiyon gösterilmez.
    if (isLast && !ctx.live && m.role === 'assistant' && !m.meta.subContainer &&
        m.meta.agent && m.meta.agent.mode === 'plan' && !m.meta.error &&
        partialTextOf(m) && !m.meta.planApproved && !m.meta.planDismissed) {
      const execMode = PERM_MODES[chat.planPrevMode] ? chat.planPrevMode : 'ask';
      const execLabel = PERM_MODES[execMode] ? PERM_MODES[execMode].label : execMode;
      parts.push(`<div class="approval-card plan-card" data-plan-card="${idx}">
        <span class="ac-ico">${ICON('bulb', 16)}</span>
        <span class="ac-main"><b>Plan — uygulama planını incele</b><small>Onaylarsan plan modundan çıkılır ve uygulama <b>${esc(execLabel)}</b> modunda sürer; plan, modele bağlam olarak geri verilir.</small></span>
        <span class="ac-actions">
          <button class="ac-btn primary" data-plan-approve="1">${ICON('check', 13)} Onayla</button>
          <button class="ac-btn deny" data-plan-dismiss="1">Yalnız plan</button>
        </span>
        ${m.meta.agent.plan_file ? `<span class="ac-file"><span class="ac-file-label">Plan dosyası</span><code>${esc(m.meta.agent.plan_file)}</code></span>` : ''}
        <span class="ac-feedback">
          <textarea data-plan-feedback rows="2" spellcheck="false" aria-label="Plan geri bildirimi" dir="auto"
            placeholder="Planı düzelt: ne değişsin? (plan modunda yeniden planlanır)"></textarea>
          <button class="ac-btn" data-plan-feedback-send="1">Geri bildirimle sürdür</button>
        </span>
      </div>`);
    }
    if (m.meta.planApproved && PERM_MODES[m.meta.planApproved]) {
      parts.push(`<div class="msg-meta">plan onaylandı — ${esc(PERM_MODES[m.meta.planApproved].label)} ile uygulanıyor</div>`);
    }

    const metaBits = [];
    if (m.meta.stopped) metaBits.push(m.meta.interrupted ? 'kesildi' : 'durduruldu');
    if (m.meta.steer) metaBits.push(m.meta.steerRead ? 'koşuya iletildi · okundu' : 'koşuya iletildi');
    if (m.meta.note) metaBits.push('ℹ ' + m.meta.note);
    if (m.meta.usage && m.meta.usage.total_tokens) {
      const u = m.meta.usage;
      const rTokens = (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens)
        || u.reasoning_tokens || 0;
      let tokStr = u.total_tokens + ' token';
      if (rTokens) tokStr += ' (düşünme: ' + rTokens + ')';
      metaBits.push(tokStr);
    }
    if (metaBits.length) parts.push(`<div class="msg-meta">${esc(metaBits.join(' · '))}</div>`);

    return `<div class="msg-tail" data-msgtail="${idx}">${parts.join('')}</div>`;
  }

  function messageHTML(m, idx, chat, workers) {
    // Tüketilmiş ayna mesajı (ham [Araç sonuçları] / fold kopyası): bilgi
    // kartlara işlendi, ayrı balon olarak gösterilmez. İndeks korunur.
    if (m.meta && m.meta.consumed) return '';
    // Alt ajan raporu: sentez turunu başlatan yapay kullanıcı mesajı. Modele
    // bağlam olarak gider ama sohbette GÖSTERİLMEZ (subReport): alt ajanların
    // son çıktısı ana sohbete dökülmesin. Diğer subResults mesajları (örn.
    // "Sistem notu") normal "rapor" kartı olarak görünür.
    if (m.role === 'user' && m.meta && m.meta.subResults) {
      if (m.meta.subReport) return '';
      return `
        <div class="msg user subreport" data-idx="${idx}">
          <div class="sr-box">
            <div class="sr-title"><span>${esc(m.meta.subResultsTitle || 'Alt ajan raporu')}</span></div>
            <div class="msg-body" dir="auto">${md(contentText(m.content))}</div>
          </div>
        </div>`;
    }
    if (m.role === 'user') {
      // Görsel ekleri: küçük resimler (tıkla → büyüt). data URL'ler render
      // sonrası hydrateAttImages() ile dolar — src boş bırakılır.
      const atts = Array.isArray(m.attachments) ? m.attachments : [];
      // reMona sohbet tarafı: görsel 80px karo (12px yarıçap), metin eki
      // çerçevesiz hap çip — ikisi de aynı satırda, sağa yaslı.
      const thumbs = atts.length ? `
        <div class="msg-atts">${atts.map((a) => (a.kind === 'text'
          ? `<span class="att-file" title="${esc(a.name)} · ${esc(attMeta(a))}">${ICON('file', 13)}<span class="att-file-name">${esc(a.name)}</span></span>`
          : `<div class="att-item">
            <img class="att-thumb" data-att="${esc(a.id)}" alt="${esc(a.name)}"
                 title="${esc(a.name)} · büyütmek için tıkla" />
          </div>`)).join('')}</div>` : '';
      const text = contentText(m.content);
      const body = text ? `<div class="msg-body" dir="auto">${md(text)}</div>` : '';
      // Düzenle: mesajdan sonrasını silip sohbeti yeni metinle yeniden koşturur.
      const editBtn = (m.meta && m.meta.subReport) ? '' :
        `<button class="icon-btn msg-edit" data-edit-msg="${idx}" title="Düzenle ve yeniden koş" aria-label="Mesajı düzenle">${ICON('wrench', 13)}</button>`;
      // Worker noktaları: bu istemin başlattığı koşuların işareti. Noktaya
      // tıklamak ilgili koşunun başına götürür (kapalıysa döküm açılır) —
      // uzun sohbette "hangi istem hangi turu başlattı" sorusunun cevabı.
      const runs = (workers || workerOwners(chat)).get(idx) || [];
      const dots = runs.length
        ? `<span class="uw-dots">${runs.map((mi, n) => workerDotHTML(chat, mi, n, runs.length)).join('')}</span>`
        : '';
      return `
        <div class="msg user" data-idx="${idx}">
          ${dots}
          ${thumbs}
          ${body}
          ${editBtn}
        </div>`;
    }

    const streaming = isStreaming(chat.id);
    const lastIdx = chat.messages.length - 1;
    const ctx = partCtx(m, idx, chat, streaming, lastIdx);
    // Koşu katmanı ("worker"): biten coder turunun iş dökümü (düşünce, araç
    // kartları, ara metinler) tek blokta toplanır. Gövde DOM'da KALIR — katlanınca
    // yalnız gizlenir (düşünce gövdesi gibi), böylece artımlı güncelleme
    // hedefleri (parça değişimi, kuyruk) kaybolmaz. Kapalıyken yerine koşunun SON
    // ÇIKTI METNİ yazılır: döküm katlanır, sonuç okunur kalır.
    const body = ctx.run
      ? `<div class="run-body" data-run-body="${idx}">${legacyReasoningHTML(m, idx, ctx)}${partsHTML(m, idx, chat, ctx)}</div>`
      : partsHTML(m, idx, chat, ctx);
    const last = ctx.run && !ctx.runOpen ? runLastHTML(m, idx, ctx) : '';
    // Sıra: başlık → (kapalıysa) son çıktı → iş dökümü → DEĞİŞEN DOSYALAR →
    // SONUÇ KARTI. Alt bilgi en alttadır ve katlanmış hâlde de görünür: koşunun
    // çıktısı. Sonuç kartı yalnız BİTMİŞ coder koşusunda çizilir (plan koşusu
    // teslim değildir) ve MEVCUT kayıttan okunur.
    const files = ctx.run ? runFilesHTML(m, idx) : '';
    const ag = (m.meta && m.meta.agent) || null;
    const card = ag && typeof ag === 'object' && ag.mode !== 'plan' && !ctx.live
      ? resultCardHTML(m, idx, rcUiOf(m), runChangedFiles(m), runFileStats(m))
      : '';
    return msgOpenHTML(m, idx, chat, ctx) + last + body + files + card + msgTailHTML(m, idx, chat, ctx) + '</div>';
  }

  // Tek bir düşünce bloğu. partIdx >= 0: parça bloğu (anahtar "mesaj:parça",
  // tıklama parça düzeyinde aç/kapa tutar); -1: eski kaydın birleşik bloğu.
  // Açık kalma sırası: kullanıcı seçimi (uiOpen) > akışta açık (liveOpen) >
  // tur içinde açılmış (autoOpen).
  function reasoningBlockHTML(p, msgIdx, partIdx) {
    const open = p.uiOpen !== undefined ? p.uiOpen : !!(p.liveOpen || p.autoOpen);
    const attr = partIdx >= 0 ? 'data-reasoning-part' : 'data-reasoning-toggle';
    const key = partIdx >= 0 ? `${msgIdx}:${partIdx}` : String(msgIdx);
    const bodyKey = partIdx >= 0 ? `${msgIdx}:${partIdx}` : `${msgIdx}:legacy`;
    const live = !!p.liveOpen;
    // reMona düzeni: [ikon] Düşünce · 3 sn  …  chevron (hover'da).
    const note = (p.note || '').trim();
    return `
      <div class="reasoning${open ? ' open' : ''}${live ? ' live' : ''}">
        <div class="reasoning-head" ${attr}="${key}">
          ${live ? '<span class="think-dot"></span>' : `<span class="ico-wrap">${ICON('brain', 14)}</span>`}
          <span class="r-label">Düşünce</span>
          ${note ? `<span class="tool-sep">·</span><span class="think-note">${esc(note)}</span>` : ''}
          <span class="grow"></span>
          <span class="r-chevron">${ICON('chevron', 12)}</span>
        </div>
        <div class="reasoning-body" data-rbody="${bodyKey}"${live ? ' data-live="1"' : ''}>${esc(p.text)}</div>
      </div>`;
  }

  function shortModel(id) {
    return String(id || '');
  }

  // Mesaj başlığı: coder modunda mod etiketi görünür.
  function whoLabel(m, chat) {
    // Alt ajan kapsayıcı mesajı: model yanıtı değil, kartların kabı.
    if (m.meta.subContainer) return 'Alt ajanlar';
    // Seçili model araç çubuğundaki çalıştırma ayarı rozetinde görünür.
    if ((m.meta && m.meta.agent) || (chat && chat.mode === 'agent')) return 'Coder';
    return 'reMona';
  }

  // ---- araç diff görünümü --------------------------------------------------
  // edit_file / write_file sonuçları +/- satır bloğu olarak gösterilir
  // (ham çıktı yerine değişikliğin kendisi görünür).

  function argsObj(raw) {
    if (!raw) return null;
    if (typeof raw === 'object') return raw;
    try { return JSON.parse(raw); } catch { return null; }
  }

  // Satır bazlı LCS diff. Karmaşıklık koruması: büyük dosyalarda vazgeçer.
  function diffOps(a, b) {
    const n = a.length, m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const ops = [];
    const push = (t, line) => {
      const last = ops[ops.length - 1];
      if (last && last.t === t) last.lines.push(line);
      else ops.push({ t, lines: [line] });
    };
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { push(' ', a[i]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { push('-', a[i]); i++; }
      else { push('+', b[j]); j++; }
    }
    while (i < n) { push('-', a[i]); i++; }
    while (j < m) { push('+', b[j]); j++; }
    return ops;
  }

  // Koşu özeti için toplam +/− (dosya başına koşu neti — alt bilgiyle aynı).
  function msgDiffTotals(m) {
    // KAYNAK TEK: alt bilgiyle aynı hesap (dosya başına KOŞU NETİ). Eskiden
    // araç kartlarının farkları toplanıyordu ve üstteki toplam alttaki
    // satırlarla çelişiyordu: write_file kartı önce hâlini bilmediği için TÜM
    // içeriği ekleme sayıyor (200 satırlık dosyayı yeniden yazan koşu "+200"),
    // alt bilgi ise gerçek farkı (+5 −2) yazıyordu. Artık üstteki toplam,
    // alttaki satırların toplamıdır.
    const stats = runFileStats(m);
    let adds = 0;
    let dels = 0;
    for (const p of Object.keys(stats)) {
      adds += stats[p].add;
      dels += stats[p].del;
    }
    return { adds, dels };
  }

  // write/edit kartı için satır farkı: gövde HTML'i ve +/- sayıları AYNI
  // hesaptan gelir (başlıktaki rozet ile gövde çelişmesin). Yazmada (yeni
  // dosya) LCS gerekmez — tüm satırlar eklemedir; düzenlemede satır LCS'i
  // küçük yamalarda anlamlıdır, büyük dosyalarda vazgeçilir.
  // `scrollKey` verilirse panel, düşünce gövdesiyle aynı iç kaydırma takibine
  // bağlanır: konum render'lar arasında korunur (varsayılan konum: en üst).
  const MAX_DIFF_ROWS = 240;

  function toolDiffParts(it, scrollKey) {
    if (!it || !it.args || (it.name !== 'edit_file' && it.name !== 'write_file')) return null;
    const sc = scrollKey ? ` data-tscroll="${scrollKey}"` : '';
    const a = argsObj(it.args);
    if (!a) return null;
    let oldStr = '';
    let newStr = '';
    if (it.name === 'edit_file') {
      if (typeof a.old_string !== 'string' || typeof a.new_string !== 'string') return null;
      oldStr = a.old_string;
      newStr = a.new_string;
    } else {
      if (typeof a.content !== 'string') return null;
      newStr = a.content;
    }
    // Sondaki satır sonu bir satır SAYILMAZ ("z\n" = 1 satır). Aynı kural
    // kalıcı diff bloğunda (renderer/streamdiff.js) ve ana süreçteki sayaçta
    // (providers/revert.js) da geçerli — aynı yazma için iki farklı sayı
    // çıkmamalı.
    const splitLines = (s) => {
      if (s === '') return [];
      const lines = s.replace(/\r\n/g, '\n').split('\n');
      if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
      return lines;
    };
    let ops;
    if (it.name === 'write_file') {
      ops = [{ t: '+', lines: splitLines(newStr) }];
    } else {
      const oldLines = splitLines(oldStr);
      const newLines = splitLines(newStr);
      if (oldLines.length * newLines.length > 250000) return { html: '', adds: 0, dels: 0, tooBig: true };
      ops = diffOps(oldLines, newLines);
    }
    let adds = 0;
    let dels = 0;
    let total = 0;
    for (const op of ops) {
      if (op.t === '+') adds += op.lines.length;
      else if (op.t === '-') dels += op.lines.length;
      total += op.lines.length;
    }
    const shown = [];
    let count = 0;
    for (const op of ops) {
      if (count >= MAX_DIFF_ROWS) break;
      const take = Math.min(op.lines.length, MAX_DIFF_ROWS - count);
      shown.push({ t: op.t, lines: op.lines.slice(0, take) });
      count += take;
    }
    // Satır numaraları: eski dosya (o) ve yeni dosya (n) AYRI sütunlarda.
    // Eklemede yalnız yeni, silmede yalnız eski numara görünür; bağlamda iki
    // numara da yürür. reMona fark görünümüyle aynı okuma düzeni.
    const rows = [];
    let oldNo = 1;
    let newNo = 1;
    for (const op of shown) {
      const cls = op.t === '+' ? 'add' : op.t === '-' ? 'del' : 'ctx';
      for (const ln of op.lines) {
        const oldCell = op.t === '+' ? '' : String(oldNo);
        const newCell = op.t === '-' ? '' : String(newNo);
        rows.push(`<div class="dl ${cls}"><span class="dl-o">${oldCell}</span><span class="dl-n">${newCell}</span><span class="dl-s">${op.t === ' ' ? '' : op.t}</span><span class="dl-t">${esc(ln)}</span></div>`);
        if (op.t !== '+') oldNo++;
        if (op.t !== '-') newNo++;
      }
    }
    if (total > count) rows.push(`<div class="diff-more">… ${total - count} satır daha (dosyada tamamı var)</div>`);
    return { html: `<div class="diff"${sc}>${rows.join('')}</div>`, adds, dels, total, tooBig: false };
  }

  // Akış sırasında araç gövdesi: yazma komutlarında içerik, yarıda kalan
  // JSON'dan ilerleyici olarak çıkarılıp canlı gösterilir; diğer araçlarda
  // gelen argüman parçasının kuyruğu basılır. `scrollKey` ("mesaj:parça"):
  // panel düşünce gövdesiyle aynı iç kaydırma takibine bağlanır — akışta en
  // son yazılan görünür kalır (kullanıcı yukarı kaydırdıysa dokunulmaz).
  function toolStreamPreviewHTML(it, scrollKey) {
    const raw = String(it.args || '');
    if (!raw) return '';
    const sc = scrollKey ? ` data-tscroll="${scrollKey}" data-live="1"` : '';
    const tp = window.RemonaToolParse;
    if (tp && (it.name === 'write_file' || it.name === 'edit_file')) {
      const key = it.name === 'edit_file' ? 'new_string' : 'content';
      const val = tp.partialArgString(raw, key);
      if (val.found) {
        const p = tp.partialArgString(raw, 'path');
        const head = p.found && p.value
          ? `<div class="tool-stream-path">${esc(p.value)}${p.complete ? '' : '…'}</div>`
          : '';
        const shown = clipTail(val.value, 6000);
        return head + `<pre class="tool-stream"${sc}>${esc(shown)}${val.complete ? '' : '▌'}</pre>`;
      }
      if (it.name === 'edit_file') {
        const old = tp.partialArgString(raw, 'old_string');
        if (old.found) return `<pre class="tool-stream"${sc}>${esc(clipTail(old.value, 3000))}${old.complete ? '' : '▌'}</pre>`;
      }
    }
    return `<pre class="tool-stream"${sc}>${esc(clipTail(raw, 2000))}</pre>`;
  }

  // Uzun içerikte kuyruğu göster (akışta son yazılan satırlar en anlamlısı).
  function clipTail(s, max) {
    const t = String(s || '');
    return t.length > max ? '… ' + t.slice(-max) : t;
  }

  // Ham argüman metnini okunur JSON'a çevirir (kart gövdesinde tam görünüm).
  function argsPretty(raw) {
    if (!raw) return '';
    let v = raw;
    if (typeof v === 'string') {
      try { v = JSON.parse(v); } catch { return String(raw); }
    }
    try { return JSON.stringify(v, null, 2); } catch { return String(raw); }
  }

  // ── reMona tarzı araç satırı ──────────────────────────────────────────────
  // Kart yerine tek satır: [ikon] Etiket · birincil metin (mono)  …  +/-  durum
  //   chevron. Gövde (diff/çıktı) satırın altına, girintili panel olarak açılır.
  // Ham araç adı (write_file…) title'da kalır.

  const TOOL_LABELS = {
    bash: 'Terminal', read_file: 'Okuma', write_file: 'Yazma', edit_file: 'Düzenleme',
    glob: 'Arama', grep: 'Arama', list_dir: 'Arama', browser: 'Tarayıcı',
    computer: 'Bilgisayar', skill: 'Beceri', memory: 'Bellek', todo: 'Görev',
    web_fetch: 'Getirme', web_search: 'Arama', subagents: 'Alt ajanlar',
    generate_image: 'Görsel',
  };
  // MCP araçları `mcp__sunucu__araç` adıyla gelir: satır etiketi "MCP", asıl
  // araç adı ve sunucu birincil metinde ayrışır (ham ad satırı taşırıyordu).
  const toolLabel = (name) => {
    const n = String(name || '');
    if (n.startsWith('mcp__')) return 'MCP';
    return TOOL_LABELS[n] || n || 'araç';
  };

  // Akış hâlindeki fiil: her araç "yazıyor…" demesin (read/grep/terminal
  // çağrılarında yanlış izlenim veriyordu). reMona kind durumlarından.
  function toolRunWord(name) {
    const n = String(name || '');
    if (n === 'write_file') return 'yazıyor…';
    if (n === 'edit_file') return 'düzenliyor…';
    if (n === 'read_file') return 'okuyor…';
    if (n === 'glob' || n === 'grep' || n === 'list_dir' || n === 'web_search') return 'arıyor…';
    if (n === 'bash' || n === 'shell' || n === 'terminal') return 'çalışıyor…';
    if (n === 'browser' || n === 'computer') return 'çalışıyor…';
    return 'çalışıyor…';
  }

  // toolDisplayNote — araç sonucunun `display` alanından satır sonuna sığan
  // TEK bilgi çıkarır: terminalde çıkış kodu, okumada satır sayısı, aramada
  // sonuç sayısı, MCP'de sonuç özeti. Displaysiz/ayrıştırılamayan kayıtta null.
  function toolDisplayNote(it) {
    const d = String((it && it.display) || '').trim();
    if (!d) return null;
    const name = String((it && it.name) || '');
    if (name === 'bash' || name === 'shell' || name === 'terminal') {
      let m = /(?:kod|çıkış kodu)\s*:?\s*(-?\d+)/i.exec(d);
      if (!m) m = /^çıkış kodu:\s*(-?\d+)/i.exec(String(it.output || '').slice(0, 80));
      if (m) return { text: 'kod ' + m[1], tone: Number(m[1]) === 0 ? 'ok' : 'err', mono: true };
      if (/durduruldu|zaman aşımı/i.test(d)) return { text: d.split(' · ').pop() || 'durduruldu', tone: 'err', mono: false };
      return null;
    }
    if (name === 'read_file') {
      const m = /(\d+)\s*(?:satır|lines?)\b/i.exec(d);
      return m ? { text: m[1] + ' satır', tone: '', mono: false } : null;
    }
    if (/^(glob|grep|list_dir|web_search)$/.test(name)) {
      // `\b` KULLANMA: "sonuç" ASCII olmayan bir harfle biter; JS'in \b'si
      // ASCII sözcük sınırıdır ve burada eşleşmez (meta sessizce kayboluyordu).
      const m = d.match(/(\d+)\s*(?:sonuç|results?|matches?)/i);
      return m ? { text: m[1] + ' sonuç', tone: '', mono: false } : null;
    }
    if (name === 'web_fetch') {
      const m = /(\d+(?:\.\d+)?)\s*(B|KB|MB)\b/i.exec(d);
      return m ? { text: m[1] + ' ' + m[2], tone: '', mono: false } : null;
    }
    if (name.startsWith('mcp__')) {
      const tail = d.split(' · ').slice(1).join(' · ').trim();
      return tail ? { text: tail, tone: '', mono: false } : null;
    }
    if (name === 'computer') {
      // reMona araç satırı: sayısal özet solda rozet olarak durur. Regex yok:
      // yalnız sayı ve sözcük ayrıştırması (güvenlik tarayıcısı .exec'i
      // komut yürütme sanıyor; burada kasıtlı olarak basit dize işlemi var).
      const tail = d.split('·').pop().trim();
      const words = tail.split(/\s+/);
      const num = Number(words[0]);
      if (Number.isFinite(num) && words.length > 1) {
        const what = words.slice(1).join(' ');
        if (what.includes('öğe') || what.includes('uygulama') || what.includes('pencere')) {
          return { text: num + ' ' + what, tone: '', mono: false };
        }
      }
      if (d.toLowerCase().includes('durdur')) return { text: 'durduruldu', tone: 'err', mono: false };
      return null;
    }
    return null;
  }

  // Satırın birincil metni: yol / komut / sorgu. Dosya yolları reMonaki
  // gibi ikiye ayrılır — dosya adı parlak, klasör soluk.
  function toolPrimaryText(it) {
    const a = argsObj(it.args);
    const name = String(it.name || '');
    const str = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    if (a) {
      const p = str(a.path) || str(a.file) || str(a.file_path);
      if (name === 'write_file' || name === 'edit_file' || name === 'read_file' || name === 'list_dir') {
        if (p) {
          const i = p.lastIndexOf('/');
          return i > 0
            ? { file: p.slice(i + 1), dir: p.slice(0, i + 1), mono: true }
            : { file: p, dir: '', mono: true };
        }
      }
      if (name === 'bash' || name === 'shell' || name === 'terminal') {
        const cmd = str(a.command) || str(a.cmd);
        if (cmd) return { text: cmd, mono: true };
      }
      if (name === 'glob') { const g = str(a.pattern) || str(a.glob); if (g) return { text: g, mono: true }; }
      if (name === 'grep') {
        const q = str(a.query) || str(a.pattern) || str(a.regex);
        if (q) return { text: q, mono: true };
      }
      if (name === 'browser') {
        const act = str(a.action);
        const url = str(a.url) || str(a.ref) || str(a.device);
        if (act) return { text: act + (url ? ' ' + url : ''), mono: false };
      }
      if (name === 'todo') {
        const n = Array.isArray(a.todos) ? a.todos.length : 0;
        if (n) return { text: n + ' madde', mono: false };
      }
      if (name === 'computer') {
        // reMona araç satırı dili: eylem + hedef + birincil içerik. Ham eylem
        // adı (get_app_state…) title'da kalır; satır insan dilinde okunur.
        const act = str(a.action).toLowerCase();
        const appRef = a.app_ref && typeof a.app_ref === 'object' ? a.app_ref : null;
        const appName = appRef ? (str(appRef.name) || (appRef.pid ? 'pid ' + appRef.pid : '')) : '';
        const t = a.target;
        let tgt = '';
        if (t && typeof t === 'object') {
          if (t.index != null) tgt = 'element #' + t.index;
          else if (t.x != null && t.y != null) tgt = '(' + t.x + ', ' + t.y + ')';
        } else if (typeof t === 'number') tgt = 'element #' + t;
        else if (str(t) && act === 'launch') tgt = str(t);
        const ZLABEL = {
          list_apps: 'uygulamaları listele',
          list_windows: 'pencereleri listele',
          get_app_state: 'arayüzü oku',
          left_click: 'tıkla',
          left_click_drag: 'sürükle',
          scroll: 'kaydır',
          type: 'yaz',
          set_value: 'değer yaz',
          select_text: 'metin seç',
          key: 'tuş',
          perform_action: 'eylem',
          paste: 'yapıştır',
          request_access: 'izin durumu',
          stop_computer_control: 'durdur',
        };
        if (act) {
          const bits = [ZLABEL[act] || act];
          if (appName && act !== 'list_apps' && act !== 'request_access') bits.push(appName);
          if (tgt) bits.push(tgt);
          if (act === 'type' || act === 'paste') {
            const text = str(a.text);
            if (text) bits.push('"' + (text.length > 40 ? text.slice(0, 40) + '…' : text) + '"');
          }
          if (act === 'key') { const k = str(a.text); if (k) bits.push(k); }
          if (act === 'perform_action') { const ac = str(a.action_name); if (ac) bits.push(ac); }
          if (act === 'scroll') { const d = str(a.scroll_direction); if (d) bits.push(d); }
          return { text: bits.join(' · '), mono: false };
        }
      }
      if (name === 'generate_image') {
        const pr = str(a.prompt);
        if (pr) return { text: pr.length > 72 ? pr.slice(0, 72) + '…' : pr, mono: false };
      }
      if (name === 'web_fetch') {
        const url = str(a.url) || str(a.href);
        if (url) return { text: url, mono: true };
      }
      if (name === 'web_search') {
        const q = str(a.query) || str(a.q);
        if (q) return { text: q, mono: false };
      }
      if (name === 'subagents') {
        const tasks = Array.isArray(a.tasks) ? a.tasks : [];
        if (tasks.length) return { text: tasks.length + ' görev', mono: false };
      }
      if (name === 'skill') {
        const act = str(a.action);
        const nm = str(a.name);
        if (act) return { text: act + (nm ? ' · ' + nm : ''), mono: false };
      }
      if (name.startsWith('mcp__')) {
        const seg = name.split('__');
        const server = seg[1] || '';
        const tool = seg.slice(2).join('__') || name;
        return { file: tool, dir: server, mono: true };
      }
    }
    return { text: it.mirror ? '' : argsSummary(it.args), mono: false };
  }

  // Birincil metni satır HTML'ine çevirir (dosya: ad parlak + klasör soluk).
  function toolPrimaryHTML(line) {
    if (!line) return '';
    if (line.file) {
      // reMona: "browser.js desktop/renderer/" — ad parlak, klasör soluk, arada boşluk.
      const dir = line.dir ? ` <span class="tool-dir">${esc(line.dir)}</span>` : '';
      return `<span class="tool-sep">·</span><span class="tool-args mono"><span class="tool-file">${esc(line.file)}</span>${dir}</span>`;
    }
    if (!line.text) return '';
    return `<span class="tool-sep">·</span><span class="tool-args${line.mono ? ' mono' : ''}">${esc(line.text)}</span>`;
  }

  // +/- rozeti (write/edit): gövdeyle aynı hesaptan. SIFIR olan taraf yazılmaz
  // (reMona "+1" tek başına durur): "-0" rozeti satırı gürültüye çeviriyordu.
  // Sıra sabit (artı önce) kaldığı için değerler alt alta sütun gibi hizalanır.
  function diffChipHTML(diff) {
    if (!diff) return '';
    const add = diff.adds > 0 ? `<span class="dc-add">+${diff.adds}</span>` : '';
    const del = diff.dels > 0 ? `<span class="dc-del">-${diff.dels}</span>` : '';
    return add || del ? `<span class="tool-diffchip">${add}${del}</span>` : '';
  }

  // Araç satırındaki SAYI ile gövde farklı şeyi anlatır (yazma kartlarında):
  // gövde "ne yazıldı"dır (tümü +), sayı ise "ne değişti"dir. Sayı ana
  // süreçten gelir — yazma sırasında önce/sonra içeriği karşılaştırılır ve
  // sonuç `display`e yazılır ("… · +5/-2"); aynı sayaç koşu alt bilgisini de
  // besler, yani aynı dosya için iki farklı sayı çıkmaz. Sayı okunamazsa
  // (eski kayıt) gövde farkına düşülür.
  function toolChipNums(it, diff) {
    if (!diff || !it || it.name !== 'write_file') return diff;
    const m = /\+(\d+)\/-(\d+)/.exec(String(it.display || ''));
    if (!m) return diff;
    return { adds: Number(m[1]), dels: Number(m[2]), html: diff.html, total: diff.total, tooBig: diff.tooBig };
  }

  // Varsayılan açıklık: akış/çalışma sırasında açık; bitince YALNIZ kısa
  // gövdeler açık kalır (büyük diff/çıktı satırı sade tutar — reMona gibi).
  // Aynı kural tıklama tutamacında da kullanılır (varsayılanı çevirmek için).
  function toolShortBody(it) {
    const diff = toolDiffParts(it);
    if (diff && diff.html) return diff.adds + diff.dels <= 14;
    return (it.output || '').length > 0 && (it.output || '').length < 320;
  }
  function toolOpenDefault(it) {
    const streaming = it.status === 'streaming' || !!it.streaming;
    return streaming || it.status === 'running' || toolShortBody(it);
  }

  // Araç kartı aç/kapa (satır veya chevron tıklaması).
  function toggleToolOpen(chat, mi, ti) {
    const m = chat.messages[mi];
    if (!m || !m.timeline || !m.timeline[ti]) return;
    const it = m.timeline[ti];
    const cur = it.open === undefined ? toolOpenDefault(it) : it.open;
    it.open = !cur;
    renderChat();
  }

  // Araç sonucu görselleri (köprüden gelen ekran görüntüleri) yalnız data: ya
  // da blob: URL olabilir: uzak http src izleme/XSS yüzeyi açar, kaçışsız
  // tırnak ise attribute'dan kaçabilir (esc ile ikinci savunma).
  // ───────── araç görsellerini depoya KÜÇÜK önizleme olarak yaz ─────────
  //
  // Ölçüm (2026-10-20): depo 156 MB'a çıkmıştı ve bunun 94,1 MB'ı araç sonucu
  // base64 görselleriydi (tek sohbet 20,4 MB = 18 kare × ~1,9 MB). Bu görseller
  // modele YENİDEN gönderilmez — agentctx.buildHistory görsel taşımaz,
  // providers/agent.js de bağlamı boundImages/KeepNewestImages ile budar —
  // yalnız sohbet kartında gösterilirler. Bedeli ölçüldü: mesajın her tam
  // yeniden çizimi ~120 ms kesintisiz ana iş parçacığı bloğu (20,4 MB'lık HTML
  // dizgesi) ve her 5 saniyelik kısmi kayıtta 156 MB yeniden yazımı.
  //
  // Bu yüzden kalıcı saklanan görsel artık ÖNİZLEMEDİR; aslı diskte durur
  // (read_file → çalışma alanındaki dosya, browser/computer → userData/
  // screenshots). Karta bakmaya yeter, depoyu ~30 kat küçültür.
  const SHOT_KEEP_BYTES = 192 * 1024;
  const SHOT_MAX_EDGE = 900;
  const SHOT_JPEG_Q = 0.72;

  function isBigShot(u) {
    return typeof u === 'string' && /^data:image\//i.test(u) && u.length > SHOT_KEEP_BYTES;
  }

  // Tek bir data URL'i önizlemeye indirger. Çözülemeyen biçimde (TIFF/BMP) ya da
  // küçültme kazanç sağlamıyorsa GİRDİ AYNEN döner — veri kaybı yok.
  function shrinkShot(src) {
    return new Promise((resolve) => {
      const img = new Image();
      let settled = false;
      let guard = null;
      const finish = (v) => {
        if (settled) return;
        settled = true;
        if (guard) clearTimeout(guard);
        resolve(v);
      };
      // Güvence: ne onload ne onerror gelirse (bozuk/yarım kare) söz ASILI KALMASIN —
      // asılı bir söz göçü kilitler ve bir daha denenmez.
      guard = setTimeout(() => finish(src), 8000);
      img.onerror = () => finish(src);
      img.onload = () => {
        try {
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          if (!w || !h) return finish(src);
          const k = Math.min(1, SHOT_MAX_EDGE / Math.max(w, h));
          const cw = Math.max(1, Math.round(w * k));
          const ch = Math.max(1, Math.round(h * k));
          const cv = document.createElement('canvas');
          cv.width = cw; cv.height = ch;
          const g = cv.getContext('2d');
          if (!g) return finish(src);
          // JPEG'in alfa kanalı yok: saydam kareler siyaha dönmesin.
          g.fillStyle = '#fff';
          g.fillRect(0, 0, cw, ch);
          g.drawImage(img, 0, 0, cw, ch);
          const out = cv.toDataURL('image/jpeg', SHOT_JPEG_Q);
          finish(out && out.length < src.length ? out : src);
        } catch { finish(src); }
      };
      img.decoding = 'async';
      img.src = src;
    });
  }

  // Bir araç kartının görsellerini YERİNDE küçültür; değişen kare sayısını döner.
  async function shrinkToolImages(part) {
    if (!part || !Array.isArray(part.images)) return 0;
    let n = 0;
    for (let i = 0; i < part.images.length; i++) {
      if (!isBigShot(part.images[i])) continue;
      const small = await shrinkShot(part.images[i]);
      if (small && small !== part.images[i]) { part.images[i] = small; n++; }
    }
    return n;
  }

  // Açılış göçü: eski kayıtlardaki tam çözünürlüklü kareleri BİR KEZ küçült.
  // Kare kare ve araya nefes koyarak koşar (çizim kilitlenmesin); sonunda tek
  // kayıt yapar. Kalıcı bayrak gerekmez: ölçüt görselin kendisi olduğu için iş
  // bitince fonksiyon kendiliğinden boşa döner, yarıda kalsa sonraki açılışta sürer.
  let shotsCompactRunning = false;
  async function compactStoredShots() {
    if (shotsCompactRunning) return 0;
    shotsCompactRunning = true;
    let shrunk = 0;
    try {
      for (const c of state.chats) {
        for (const m of (c && c.messages) || []) {
          for (const p of (m && m.timeline) || []) {
            if (!p || p.kind !== 'tool' || !Array.isArray(p.images)) continue;
            for (let i = 0; i < p.images.length; i++) {
              if (!isBigShot(p.images[i])) continue;
              const small = await shrinkShot(p.images[i]);
              if (small && small !== p.images[i]) { p.images[i] = small; shrunk++; }
              // 16 ms nefes: tek kare ~40 ms sürüyor, arka arkaya dizilirse
              // açılışta hissedilir takılma olurdu — göç yavaş ama görünmez koşsun.
              await new Promise((r) => setTimeout(r, 16));
            }
          }
        }
      }
      if (shrunk) saveDebounced();
    } catch { /* yarıda kalan göç sonraki açılışta sürer */ }
    finally { shotsCompactRunning = false; }
    return shrunk;
  }

  function safeImageSrc(src) {
    const s = String(src || '');
    return /^(data:image\/|blob:)/i.test(s) ? s : '';
  }

  function toolCardHTML(it, msgIdx, tIdx, inGroup) {
    // MCP araçları (mcp__sunucu__araç) kendi ikonlarıyla görünür.
    const raw = it.name || 'araç';
    const iconName = TOOL_ICONS[raw] || (String(raw).startsWith('mcp__') ? 'wrench' : 'tool');
    const streaming = it.status === 'streaming' || !!it.streaming;
    // web kaydı / eski kayıt kartı: komut (araç argümanları) gösterilmez —
    // yalnız araç adı, not ve varsa sonuç (diff) görünür.
    const mirror = !!it.mirror;
    const isTerm = raw === 'bash' || raw === 'shell' || raw === 'terminal';
    const isMcp = String(raw).startsWith('mcp__');
    // Kaydırma anahtarları ayrı: canlı yazma önizlemesi altta takip ederken
    // (…:s), tamamlanmış diff paneli temiz başlar ve kullanıcının konumunu
    // render'lar arasında korur (…:d).
    const preview = streaming ? toolStreamPreviewHTML(it, `${msgIdx}:${tIdx}:s`) : '';
    // Canlı çıktı yalnız ÇALIŞIRKEN görünür: sonuç geldiğinde kayıt silinir ve
    // kart nihai çıktıya geçer (aynı bilgi iki kez basılmaz). Bu yüzden gövde
    // katlanmaz — kullanıcı komut sürerken son satırları izler.
    const liveEntry = toolLiveOf(it.id);
    const liveBody = liveEntry
      ? `<div class="tool-body tool-body-live"><pre class="tool-live-out">${esc(toolLiveTail(liveEntry.text))}</pre></div>`
      : '';
    const diff = streaming ? null : toolDiffParts(it, `${msgIdx}:${tIdx}:d`);
    const diffHTML = diff && diff.html ? diff.html : '';
    // Terminal: "çıkış kodu: N" satırı üstte rozet olarak durur; gövdede
    // tekrarlanmaz. Çıktı yoksa gövde hiç açılmaz (rozet yeter).
    const termOutRaw = isTerm ? String(it.output || '').replace(/^çıkış kodu:[^\n]*\n?/i, '').trim() : '';
    const termOut = isTerm && !/^\(çıktı yok\)$/i.test(termOutRaw) ? termOutRaw : '';
    // MCP: parametreler ve sonuç AYRI bölümlerde. Eski davranışta ikisinden
    // yalnız biri görünüyordu (output varsa args gövdesi hiç çizilmiyordu).
    const mcpArgs = isMcp && it.args ? argsPretty(it.args) : '';
    // Araç görünümü olmayan çağrılarda (bash, read_file...) tam argümanlar
    // açılır gövdede okunur — çekilen kayıtlarda kart tek başına anlamlı olsun.
    // web kaydı kartlarında ve MCP'de argümanlar buradan basılmaz.
    const argsBody = (!mirror && !isMcp && !preview && !diffHTML && !it.output && it.args) ? argsPretty(it.args) : '';
    // Ekran görüntüsü kareleri (browser/computer): gövdenin en üstünde küçük
    // resim olarak; tıklanınca tam boyut için data URL yeni sekmede açılır.
    const shotList = (!streaming && Array.isArray(it.images))
      ? it.images.map(safeImageSrc).filter(Boolean)
      : [];
    const shots = shotList.length
      ? `<div class="tool-shots">${shotList.map((src, i) => `<img src="${esc(src)}" alt="ekran görüntüsü ${i + 1}" loading="lazy" />`).join('')}</div>`
      : '';
    const hasBody = !!(liveBody || preview || diffHTML || (isTerm ? termOut : it.output) || mcpArgs || argsBody || shots || (isMcp && it.output));
    const openDefault = toolOpenDefault(it);
    const isOpen = it.open === undefined ? openDefault : it.open;

    let stat;
    if (streaming || it.status === 'running') stat = '<span class="spinner" title="çalışıyor"></span>';
    else if (it.status === 'err') stat = `<span class="tstatus err" title="hata">${ICON('x', 13)}</span>`;
    else stat = `<span class="tstatus ok" title="tamamlandı">${ICON('check', 13)}</span>`;

    const toggle = (hasBody && !streaming)
      ? `<button class="tool-toggle" data-tool-toggle="${msgIdx}:${tIdx}" type="button" title="${isOpen ? 'Gizle' : 'Göster'}">${ICON('chevron', 12)}</button>`
      : '';
    let body = '';
    if (liveBody) body = liveBody;
    else if (preview) body = `<div class="tool-body">${preview}</div>`;
    else if (diffHTML) body = `<div class="tool-body${isOpen ? '' : ' collapsed'}">${diffHTML}</div>`;
    else if (isMcp) {
      const secs = [];
      if (mcpArgs) secs.push(`<div class="tool-mcp-sec"><span class="tool-mcp-head">Parametreler</span><pre>${esc(mcpArgs)}</pre></div>`);
      if (it.output) secs.push(`<div class="tool-mcp-sec"><span class="tool-mcp-head">Sonuç</span><pre>${esc(it.output)}</pre></div>`);
      if (secs.length) body = `<div class="tool-body${isOpen ? '' : ' collapsed'}">${secs.join('')}</div>`;
    } else if (isTerm && termOut) {
      body = `<div class="tool-body${isOpen ? '' : ' collapsed'}"><pre class="tool-term-out">${esc(termOut)}</pre></div>`;
    } else if (it.output) body = `<div class="tool-body${isOpen ? '' : ' collapsed'}"><pre>${esc(it.output)}</pre></div>`;
    else if (argsBody) body = `<div class="tool-body${isOpen ? '' : ' collapsed'}"><pre>${esc(argsBody)}</pre></div>`;
    if (shots) body = shots + body;

    const label = toolLabel(raw);
    const line = mirror ? { text: '', mono: false } : toolPrimaryText(it);
    const primary = streaming
      ? `<span class="tool-run-note">${toolRunWord(raw)}${it.args ? ' · ' + String(it.args).length : ''}</span>`
      : toolPrimaryHTML(line);
    const note = it.note ? `<span class="tool-note" title="${esc(it.note)}">${esc(it.note)}</span>` : '';
    const sn = toolDisplayNote(it);
    const statusNote = sn
      ? `<span class="tool-meta${sn.tone ? ' ' + sn.tone : ''}${sn.mono ? ' mono' : ''}" title="${esc(it.display || '')}">${esc(sn.text)}</span>`
      : '';
    const dur = (!streaming && Number(it.durationMs) >= 1500)
      ? `<span class="tool-dur" title="araç süresi">${fmtSecs(it.durationMs)}</span>`
      : '';
    const plain = line.file ? [line.file, line.dir].filter(Boolean).join(' ') : (line.text || '');
    const titleAttr = [raw, plain].filter(Boolean).join(' ');
    // Dosya araçlarında satırda "önizle" düğmesi: tıkla → dosya modalı.
    const fileTool = ['read_file', 'write_file', 'edit_file'].includes(raw) && !streaming && toolArgsPath(it.args);
    const fileBtn = fileTool
      ? `<button class="icon-btn tool-preview" data-tool-file="${msgIdx}:${tIdx}" title="Dosyayı önizle">${ICON('search', 12)}</button>`
      : '';
    // Kırpılan terminal çıktısı diske yazıldıysa tamamı tek tıkla açılır
    // (reMona "load full" snapshot karşılığı).
    const outBtn = (!streaming && !mirror && it.outputFile)
      ? `<button class="icon-btn tool-preview" data-tool-out="${msgIdx}:${tIdx}" title="Tam çıktıyı aç">${ICON('file', 12)}</button>`
      : '';
    // MCP App: araç sonucu bir `ui://` kaynağı bildirdiyse uygulama
    // sandbox'lı yüzeyde açılır (reMona `io.modelcontextprotocol/ui`).
    const appBtn = (!streaming && it.app && it.app.resourceUri)
      ? `<button class="icon-btn tool-preview" data-tool-app="${msgIdx}:${tIdx}" title="MCP uygulamasını aç">${ICON('artifact', 12)}</button>`
      : '';
    const isSandboxed = isTerm || !!it.sandboxed;
    const shield = isSandboxed ? `<span class="sandbox-shield-badge" title="Sandbox koruması aktif">${ICON('shield', 12)}</span>` : '';

    return `
      <div class="tool ${streaming ? 'streaming' : it.status}${isOpen ? ' open' : ''}" data-tool-part="${msgIdx}:${tIdx}" data-tool-name="${esc(raw)}">
        <div class="tool-head" data-tool-head="${msgIdx}:${tIdx}" title="${esc(titleAttr)}">
          <span class="tool-ico">${ICON(iconName, 14)}</span>
          <span class="tool-kind">${esc(label)}</span>
          ${primary}
          ${diffChipHTML(toolChipNums(it, diff))}
          ${statusNote}
          ${liveEntry ? '<span class="tool-live-badge">canlı</span>' : ''}
          ${shield}
          ${dur}
          <span class="grow"></span>
          ${note}
          ${fileBtn}
          ${outBtn}
          ${appBtn}
          ${stat}
          ${toggle}
        </div>
        ${body}
      </div>`;
  }

  // toolArgsPath — read/write/edit bağımsız değişkeninden dosya yolunu çıkarır
  // (önizleme düğmesi yalnız yol çözülüyorsa çizilir).
  function toolArgsPath(argsJson) {
    try {
      const a = JSON.parse(String(argsJson || '{}'));
      return String(a.path || a.file || a.file_path || '');
    } catch { return ''; }
  }

  // Ardışık araç çağrıları: reMona "Explore · 1 search, 1 file" satırı gibi
  // YALNIZ keşif (okuma/arama) çağrıları toplanır. Değişiklik (yazma/düzenleme)
  // ve komut satırları tek tek kalır: turun asıl kaydı onlar — özetin altında
  // katlanınca hem gizleniyor hem de özet+çocuk aynı bilgiyi iki kez basıyordu.
  const GROUPABLE = new Set(['read_file', 'glob', 'grep', 'list_dir', 'web_fetch', 'web_search']);
  // Terminal komutları da reMona `executeGroup` gibi ardışıkken tek satırda
  // toplanır ("2 komut · 2 başarılı"). Tek komut kendi satırında kalır.
  const EXEC_GROUPABLE = new Set(['bash', 'shell', 'terminal']);
  function groupKindOf(name) {
    if (GROUPABLE.has(name)) return 'explore';
    if (EXEC_GROUPABLE.has(name)) return 'exec';
    return '';
  }
  function toolGroupsOf(msg) {
    const partsList = Array.isArray(msg.timeline) ? msg.timeline : [];
    const groups = [];
    let cur = null;
    partsList.forEach((p, i) => {
      const kind = p.kind === 'tool' ? groupKindOf(p.name) : '';
      if (kind) {
        // Farklı tür (keşif ↔ komut) aynı grupta birleşmez.
        if (!cur || cur.kind !== kind) { cur = { kind, first: i, items: [], idxs: [] }; groups.push(cur); }
        cur.items.push(p);
        cur.idxs.push(i);
      } else {
        cur = null;
      }
    });
    // Tek başına kalan keşif çağrısı grup DEĞİL: kendi satırı olarak çizilir
    // (tek çocuklu grup, satırı boşuna ikinci kez yazardı).
    return groups.filter((g) => g.items.length >= 2);
  }

  function toolGroupOpen(msg, g) {
    const stored = msg.toolGroups ? msg.toolGroups[g.first] : undefined;
    if (stored !== undefined) return stored;
    const anyRunning = g.items.some((t) => t.status === 'running');
    const anyErr = g.items.some((t) => t.status === 'err');
    return anyRunning || anyErr || g.items.length <= 2;
  }

  // Grup başlığı: reMona "Explore · 2 searches" satırı — başlık sabit
  // "Keşif" (grup yalnız okuma/arama çağrılarını toplar), ayrıntı tür sayısı:
  // "1 arama · 1 okuma". +/- rozeti yoktur: keşif çağrıları diff üretmez.
  const LABEL_PLURAL = {
    Okuma: 'okuma', Yazma: 'yazma', Düzenleme: 'düzenleme', Terminal: 'komut',
    Arama: 'arama', Tarayıcı: 'tarayıcı işlemi', Görev: 'görev', Beceri: 'beceri',
    Getirme: 'getirme', Bilgisayar: 'bilgisayar işlemi', Araç: 'araç',
  };

  function toolGroupSummary(items, kind = 'explore') {
    if (kind === 'exec') {
      const ok = items.filter((t) => t.status !== 'err').length;
      const err = items.filter((t) => t.status === 'err').length;
      const bits = [`${items.length} komut`];
      if (ok) bits.push(`${ok} başarılı`);
      if (err) bits.push(`${err} hata`);
      return { title: 'Komutlar', detail: bits.join(' · ') };
    }
    const counts = new Map();
    for (const t of items) {
      const l = toolLabel(t.name);
      counts.set(l, (counts.get(l) || 0) + 1);
    }
    const detail = [...counts.entries()]
      .map(([l, n]) => `${n} ${LABEL_PLURAL[l] || l.toLowerCase()}`)
      .join(' · ');
    return { title: 'Keşif', detail };
  }

  function toolGroupHTML(g, msgIdx, chat) {
    const m = chat.messages[msgIdx];
    const open = toolGroupOpen(m, g);
    const anyRunning = g.items.some((t) => t.status === 'running');
    const anyErr = g.items.some((t) => t.status === 'err');
    let stat;
    if (anyRunning) stat = '<span class="spinner"></span>';
    else if (anyErr) stat = `<span class="tstatus err" title="hata">${ICON('x', 13)}</span>`;
    else stat = `<span class="tstatus ok" title="tamamlandı">${ICON('check', 13)}</span>`;
    const sum = toolGroupSummary(g.items, g.kind);
    return `
      <div class="tool-group${open ? ' open' : ''}">
        <div class="tg-head" data-tool-group="${msgIdx}:${g.first}">
          <span class="tool-ico">${ICON(g.kind === 'exec' ? 'terminal' : 'nodes', 14)}</span>
          <span class="tg-title">${esc(sum.title)}</span>
          <span class="tool-sep">·</span>
          <span class="tg-names">${esc(sum.detail)}</span>
          <span class="grow"></span>
          ${stat}
          <span class="r-chevron">${ICON('chevron', 12)}</span>
        </div>
        <div class="tg-body">
          ${g.items.map((it, k) => toolCardHTML(it, msgIdx, g.idxs[k], true)).join('')}
        </div>
      </div>`;
  }

  // Ardışık JSON nesnelerini ayırır: paralel/tekrarlı araç çağrılarının
  // argümanları akışta tek string'e eklenebiliyor ("{...}{...}") ve özet
  // okunmaz bir blok hâline geliyordu.
  function splitConcatJson(s) {
    const out = [];
    let depth = 0, start = -1, inStr = false, esc = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') { if (depth === 0) start = i; depth++; }
      else if (ch === '}') {
        depth--;
        if (depth === 0 && start >= 0) { out.push(s.slice(start, i + 1)); start = -1; }
        else if (depth < 0) return null;
      }
    }
    return depth === 0 && out.length ? out : null;
  }

  function summarizeArgsObj(v, limit = 170) {
    const bits = [];
    for (const k of Object.keys(v)) {
      let s = typeof v[k] === 'string' ? v[k] : JSON.stringify(v[k]);
      s = String(s).replace(/\s+/g, ' ');
      if (s.length > 70) s = s.slice(0, 70) + '…';
      bits.push(k + '=' + s);
      if (bits.join(', ').length > limit) break;
    }
    return bits.join(', ');
  }

  function argsSummary(raw) {
    if (!raw) return '';
    let v = raw;
    if (typeof v === 'string') {
      const chunks = splitConcatJson(v);
      if (chunks && chunks.length > 1) {
        // Boş {} parçaları (ilk iskelet) listeye girmez: başta "· " görünüyordu.
        const shown = [];
        let total = 0;
        for (const c of chunks) {
          let obj;
          try { obj = JSON.parse(c); } catch { continue; }
          total++;
          const s = summarizeArgsObj(obj);
          if (!s) continue;
          shown.push(s);
          if (shown.join(' · ').length > 190) break;
        }
        if (shown.length) {
          const rest = total - shown.length;
          return shown.join(' · ') + (rest > 0 ? ' · +' + rest : '');
        }
      }
      try { v = JSON.parse(v); } catch { return String(raw).slice(0, 160); }
    }
    if (v && typeof v === 'object') {
      // todo aracı: ham listeyi kart özetine sığdırmak yerine sayı yeterli
      // (asıl liste üstteki görev panelinde görünür).
      if (Array.isArray(v.todos)) {
        if (!v.todos.length) return 'liste temizlendi';
        const done = v.todos.filter((t) => normalizeTodoStatus(t && t.status) === 'completed').length;
        return `${v.todos.length} madde · ${done} tamam`;
      }
      return summarizeArgsObj(v);
    }
    return String(raw).slice(0, 160);
  }

let modelFilterQ = '';
  let modelSig = '';
  let modelCursor = -1; // klavye imleci (görünür satır sırası; -1 = henüz yok)
  let modelRows = [];   // son render'da ekranda olan seçilebilir satırlar
  // Seçici (reMona düzeni) durumu: liste AKTİF sağlayıcının modellerini gösterir;
  // sağlayıcı menüsü başlığın sağına açılır. `rcProvPid` menü açılışında seçili
  // modelin sağlayıcısına kurulur — kullanıcı sağlayıcı değiştirip model seçmeden
  // kapatırsa bir sonraki açılış yine seçili modelin sağlayıcısıyla başlar.
  let rcProvPid = '';   // model listesi bu sağlayıcıya ait ('' = ilk sağlayıcı)
  let rcFlyOpen = false; // sağa açılan sağlayıcı menüsü açık mı

  // Son kullanılan modeller (menünün üst şeridi). UI alışkanlığı olduğu için
  // localStorage'da yaşar — store.json'a (hesap ayarları) yazılmaz.
  const RECENT_KEY = 'remona.recentModels';
  function loadRecents() {
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      const a = JSON.parse(raw || '[]');
      return Array.isArray(a) ? a.filter((x) => typeof x === 'string').slice(0, 4) : [];
    } catch { return []; }
  }
  let recentModels = loadRecents();

  function pushRecent(id) {
    if (!id) return;
    const next = [id, ...recentModels.filter((x) => x !== id)].slice(0, 4);
    if (next.join('|') === recentModels.join('|')) return;
    recentModels = next;
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentModels)); } catch { /* yoksay */ }
  }

  // Rozet ipuçları: kısa rozetin ne anlama geldiği yalnız `title` ile anlatılır.
  const RC_BADGE_TITLES = {
    ctx: 'Bağlam penceresi (token)',
    vision: 'Görsel girdi kabul eder',
    reason: 'Düşünce (reasoning) üretir',
    price: '1M token başına giriş · çıkış fiyatı',
    free: 'Ücretsiz kullanım',
    notool: 'Araç çağıramaz — coder modu bu modeli kullanamaz',
    gone: 'Bu model artık listede yok — sağlayıcı silinmiş ya da model kapatılmış. Ayarlar → Model ayarları\'ndan düzelt.',
  };

  function rcBadge(cls, text, title) {
    return '<span class="rc-badge ' + cls + '"' +
      (title ? ' title="' + esc(title) + '"' : '') + '>' + esc(text) + '</span>';
  }

  // Satır rozetleri — seçicide KISA küme: görsel · Ücretsiz · araçsız.
  // Bağlam penceresi/fiyat/düşünce rozetleri satırı doldurup model adını
  // kesiyordu; o bilgi artık satır ipucunda (modelTitle) ve Ayarlar → Model
  // ayarları listesinde görünür. Biçimlendiriciler orayla paylaşılır
  // (PROV.fmtCtx / PROV.fmtPrice) — önceden ham `price` nesnesi `String()`
  // ile yazılıyordu, yani "[object Object]" rozeti çıkıyordu.
  function rcBadges(m) {
    const P = PROV();
    const b = [];
    // "Vision" (reMona etiketi): görsel girdi kabul eden model işareti.
    if (m.vision) b.push(rcBadge('vision', 'Vision', RC_BADGE_TITLES.vision));
    const priceTxt = P ? P.fmtPrice(m.price, m.free, m.priced, m.unitPrices) : '';
    if (priceTxt === 'Ücretsiz') b.push(rcBadge('free', priceTxt, RC_BADGE_TITLES.free));
    // Araç çağıramayan model coder'da kullanılamaz; modeli seçmeden önce görünür.
    if (m.toolCall === false) b.push(rcBadge('warn', 'araçsız', RC_BADGE_TITLES.notool));
    return b;
  }

  // Satır ipucu: ad + bağlam penceresi + fiyat + düşünce yeteneği. Seçicide
  // rozete sığmayan bilgi buradan okunur.
  function modelTitle(m) {
    const P = PROV();
    const bits = [m.name || shortModel(m.id)];
    const ctxTxt = P ? P.fmtCtx(m.ctx) : '';
    if (ctxTxt) bits.push(ctxTxt);
    // Tam oran kümesi: cache okuma/yazma ve birim fiyatlar rozete sığmaz,
    // ipucunda gösterilir (priceTip boşsa kısa rozet metnine düşer).
    const tip = P ? P.priceTip(m.price, m.free, m.priced, m.unitPrices) : '';
    const priceTxt = tip || (P ? P.fmtPrice(m.price, m.free, m.priced, m.unitPrices) : '');
    if (priceTxt) bits.push(priceTxt);
    if (m.reasoning) bits.push('düşünce');
    if (m.toolCall === false) bits.push('araç çağıramaz');
    return bits.join(' · ');
  }

  // Filtre alt metni: görünen ad + ham model kimliği (sağlayıcı ön eki olmadan)
  // + sağlayıcı adı. Önceden yalnız ad ve ön ekli kimlik aranıyordu.
  function modelHay(m) {
    return ((m.name || '') + ' ' + (m.raw || '') + ' ' + (m.providerName || '') + ' ' + m.id)
      .toLowerCase();
  }

  function closeRunCfgMenu() {
    const menu = $('#runCfgMenu');
    const btn = $('#btnRunCfg');
    if (!menu) return;
    closeProvFly();               // sağa açılan sağlayıcı menüsü de kapanır
    menu.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
    // Menü kapanınca süzgeç de sıfırlanır: yeniden açılış TAM listeyle başlar.
    // Eskiden kalan arama, menüyü daraltılmış hâlde açıyor ve "modellerim
    // kayboldu" gibi görünüyordu.
    if (modelFilterQ) {
      modelFilterQ = '';
      modelSig = '';
    }
  }

  // ── hareket yardımcıları (tek kaynak) ────────────────────────────────────
  //
  // replay — giriş animasyonunu yeniden başlatır: sınıf kalkar, bir kare
  // beklenir (yeniden başlama), sınıf geri gelir ve süre sonunda temizlenir.
  // Yalnız DEKORATİF hareket: hareket tercihi kapalıysa CSS süreyi sıfırlar,
  // içerik yine görünür kalır (animasyonlar fill-mode: both ile yazılır).
  function replay(el, cls = 'anim-in', ms = 460) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    clearTimeout(el._animT);
    el._animT = setTimeout(() => el.classList.remove(cls), ms);
  }
  window.RemonaMotion = { replay };

  // Modeli seç ve menüyü kapat. Yazma/persist tek yerde: satır tıklaması ve
  // Enter seçimi aynı yolu paylaşır. Seçim hem "son seçilen" olur (yeni
  // sohbetler onunla doğar) hem de AÇIK sohbete yazılır.
  function selectModelRow(c, mid) {
    if (!c || !mid) return;
    setModel(mid, { applyActive: true });
    pushRecent(mid);            // son kullanılanlar sırası (telefon yayını da yazar)
    modelSig = '';              // başlık + ✓ güncellensin diye liste yeniden kurulsun
    // renderChat() ZATEN renderModels() + updateRunCfgChip() çağırır (tek kaynak).
    // Burada tekrar çağırmak menüyü iki kez kuruyor ve paintSnap imzasını
    // gereksiz bozuyordu — uzun sohbette hisili takılma.
    persist(); renderChat();
    closeRunCfgMenu();
  }

  function clampCursor() {
    const n = modelRows.length;
    if (!n) { modelCursor = -1; return; }
    if (modelCursor >= n) modelCursor = n - 1;
    if (modelCursor < -1) modelCursor = -1;
  }

  function paintCursor() {
    const menu = $('#runCfgMenu');
    if (!menu) return;
    for (const el of menu.querySelectorAll('.cursor')) el.classList.remove('cursor');
    const row = modelCursor >= 0 && modelRows[modelCursor] ? modelRows[modelCursor].el : null;
    // Odak açan düğmede kalır; "hangi satırdayım" bilgisi ekran okuyucuya
    // menü kabındaki aria-activedescendant ile bildirilir.
    if (row) menu.setAttribute('aria-activedescendant', row.id);
    else menu.removeAttribute('aria-activedescendant');
    if (!row) return;
    // Aynı satır tekrar çağrıldığında (fare mousemove'da her pikselde) scroll
    // İŞLEMİ tekrarlanmamalı: scrollIntoView zorunlu layout ölçümü yapar ve
    // fareyle satır değiştirirken her adımda tam yeniden düzen tetikliyordu
    // (his: menüde "takılma").
    if (paintCursor._row === row && document.contains(row)) {
      const already = row.classList.contains('cursor');
      if (already) return;
    }
    paintCursor._row = row;
    row.classList.add('cursor');
    row.scrollIntoView({ block: 'nearest' });
  }

  // İmleci bir satıra taşır (satır yeniden numaralandığında kimliğe göre).
  function moveCursorTo(el) {
    const i = modelRows.findIndex((r) => r.el === el);
    if (i < 0) return false;
    modelCursor = i;
    return true;
  }

  // Klavye imleci. -1 "henüz imleç yok" demektir: ilk ↓ ilk satıra, ilk ↑
  // son satıra gider. Liste yeniden kurulunca imleç geçerli aralıkta tutulur.
  function moveCursor(delta) {
    if (!modelRows.length) return;
    const n = modelRows.length;
    modelCursor = modelCursor < 0
      ? (delta > 0 ? 0 : n - 1)
      : Math.max(0, Math.min(n - 1, modelCursor + delta));
    paintCursor();
  }

  // Klavye menünün İÇİNDEKİ bir form kontrolündeyse (arama seçicisi, kapsam
  // onayı) gezinme tuşları o kontrolün kendisine aittir: seçicide ↑/↓ seçenek
  // gezer, boşluk onayı değiştirir. Yalnız Esc her hâlükârda menüyü kapatır.
  function rcKeyBelongsToControl(e) {
    const menu = $('#runCfgMenu');
    const ae = document.activeElement;
    if (!menu || !ae || !menu.contains(ae)) return false;
    if (ae.id === 'rcEffortSlider') return true;   // kaydırıcı kendi tuşlarını işler
    if (ae.tagName === 'SELECT' || ae.tagName === 'INPUT') return e.key !== 'Escape';
    return false;
  }

  // Menünün klavye davranışı. Menü kapalıyken hiçbir şey değişmez (besteci
  // odakta kalmalı); açıkken ↑/↓ imleç, → sağlayıcı menüsü, ←/Esc geri,
  // Enter çalıştırır, yazılan harfler model listesini süzer.
  function onModelListKey(e) {
    const menu = $('#runCfgMenu');
    if (!menu || menu.hidden) return false;
    if (rcKeyBelongsToControl(e)) return false;
    const k = e.key;
    // Yaz → süz: seçicide arama kutusu YOK (reMona düzeni); yazılan harfler
    // süzgece eklenir ve "Modeller" başlığındaki çip bunu gösterir.
    if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && k !== ' ') {
      e.preventDefault();
      modelFilterQ = (modelFilterQ + k).slice(0, 40);
      modelSig = '';
      modelCursor = -1;
      renderModels(true);
      return true;
    }
    if (k === 'Backspace' && modelFilterQ) {
      e.preventDefault();
      modelFilterQ = modelFilterQ.slice(0, -1);
      modelSig = '';
      renderModels(true);
      return true;
    }
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      moveCursor(k === 'ArrowDown' ? 1 : -1);
      return true;
    }
    // →: sağlayıcı başlığında sağlayıcı menüsünü açar ve ilk satıra iner.
    if (k === 'ArrowRight') {
      const row = modelRows[modelCursor];
      if (!row || row.kind !== 'head') return false;
      e.preventDefault();
      openProv(row.pid, { focusFirst: true });
      return true;
    }
    // ←/Esc: dolu süzgeç varsa önce O temizlenir (menü açık kalır); yoksa
    // sağlayıcı menüsü kapanır. Eskiden Esc doğrudan menüyü kapatıyor, yazılan
    // filtre de kutuda kalıyordu (yeniden açılışta liste yine süzülmüş geliyordu).
    if (k === 'Escape' && modelFilterQ) {
      e.preventDefault();
      clearModelFilter();
      return true;
    }
    // ←/Esc: sağlayıcı menüsü açıksa yalnız onu kapatır (menü açık kalır).
    if (k === 'ArrowLeft' || k === 'Escape') {
      if (!rcFlyOpen) return false; // Esc: menü yoksa dıştaki zincir menüyü kapatır
      e.preventDefault();
      closeProv({ back: true });
      return true;
    }
    if (k === 'Home' || k === 'End') {
      e.preventDefault();
      if (!modelRows.length) return true;
      modelCursor = k === 'Home' ? 0 : modelRows.length - 1;
      paintCursor();
      return true;
    }
    if (k === 'Enter') {
      // Süzgeç yazıp DOĞRUDAN Enter'a basıldığında imleç henüz yoktur (-1):
      // kullanıcıyı önce ↓'ye basmaya zorlamak yerine ilk MODEL seçilir.
      // (Görünür satır sırasının başı SAĞLAYICI BAŞLIĞIdır; modelRows[0]'ı
      // almak Enter'ı "sağlayıcı menüsünü aç" yapıyordu — süzgeç yazıp Enter'a
      // basan kullanıcı model seçemiyordu.)
      let row = modelRows[modelCursor];
      if (!row && modelCursor < 0 && modelFilterQ.trim() && modelRows.length) {
        row = modelRows.find((r) => r.kind === 'model') || modelRows[0];
      }
      if (!row) return false; // imleç yoksa Enter normal akışta (gönder) kalsın
      e.preventDefault();
      runModelRow(row);
      return true;
    }
    return false;
  }

  // Satırı çalıştır — tıklama, Enter ve alt şeritteki "Model seç" TEK yolu
  // paylaşır (satır türüne göre ne yapılacağı burada kararlaşır).
  function runModelRow(row) {
    if (!row) return false;
    if (row.kind === 'head') { toggleProvFly(); return true; }
    if (row.kind === 'prov') { pickProvider(row.pid); return true; }
    if (row.kind === 'manage') { openProvidersFromMenu(); return true; }
    if (row.kind === 'model' && row.mid) { selectModelRow(viewOf(), row.mid); return true; }
    return false;
  }

  function clearModelFilter() {
    modelFilterQ = '';
    modelSig = '';
    modelCursor = -1;
    renderModels(true);
  }

  // ── seçici satırları (reMona düzeni) ─────────────────────────────────────
  //
  // Üstte AKTİF sağlayıcının başlığı durur; tıklanınca/üzerine gelince SAĞA
  // sağlayıcı menüsü açılır (sağlayıcı satırları + "Modelleri yönet"). Altta o
  // sağlayıcının modelleri listelenir. Süzgeç doluyken liste TÜM sağlayıcılarda
  // eşleşen modelleri gösterir (satırda sağlayıcı adı da yazılır).

  function modelRowHTML(m, idx, n, cur, withProv) {
    const sel = m.id === cur;
    const name = m.name || shortModel(m.id);
    // Seçili satır ✓ taşır; ✓ EN SAĞDA durur (reMona radio menüsü: ad + rozetler,
    // gösterge satır sonunda). Sıra: ad → (süzgeçte sağlayıcı) → rozetler → ✓.
    return '<button type="button" class="rc-model' + (modelCursor === idx ? ' cursor' : '') +
      '" id="rcm-' + n + '" data-mid="' + esc(m.id) + '"' +
      (idx >= 0 ? ' data-idx="' + idx + '"' : '') +
      ' role="option" aria-selected="' + sel + '"' + (sel ? ' aria-current="true"' : '') +
      ' title="' + esc(modelTitle(m)) + '">' +
      '<span class="rc-mname">' + esc(name) + '</span>' +
      (withProv ? '<span class="rc-mprov">' + esc(m.providerName || '') + '</span>' : '') +
      rcBadges(m).join('') +
      '<span class="rc-check">' + ICON('check', 13) + '</span></button>';
  }

  // Sağlayıcı satırı (sağa açılan menüde): ad + "API" rozeti + seçiliyse ✓.
  // Modeli olmayan sağlayıcı soluk durur ("model yok") — sessizce kaybolmaz.
  function provRowHTML(g, idx, n, active) {
    const empty = !g.models.length;
    return '<button type="button" class="rc-prov' + (active ? ' open' : '') +
      '" id="rcp-' + n + '" data-pid="' + esc(g.id) + '"' +
      (empty ? ' disabled' : (idx >= 0 ? ' data-idx="' + idx + '"' : '')) +
      ' role="option" aria-selected="' + active + '"' +
      ' title="' + esc(empty ? g.name + ' — etkin model yok' : g.name) + '">' +
      '<span class="rc-prov-name">' + esc(g.name) + '</span>' +
      (empty ? '<span class="rc-prov-note">model yok</span>' : rcBadge('kind', 'API')) +
      '<span class="rc-check">' + ICON('check', 13) + '</span>' +
      '</button>';
  }

  // Sağlayıcı grupları: sıra model listesinin sırasıdır (sağlayıcı sırası);
  // etkin ama modeli olmayan sağlayıcılar sona eklenir.
  function modelGroups() {
    const groups = [];
    const byId = new Map();
    for (const m of state.models) {
      let g = byId.get(m.providerId);
      if (!g) {
        g = { id: m.providerId, name: m.providerName || shortModel(m.providerId), models: [] };
        byId.set(m.providerId, g);
        groups.push(g);
      }
      g.models.push(m);
    }
    const P = PROV();
    for (const p of (P ? P.enabled() : [])) {
      if (!byId.has(p.id)) groups.push({ id: p.id, name: p.name || p.id, models: [] });
    }
    return groups;
  }

  // Aktif sağlayıcı grubu: rcProvPid → seçili modelin sağlayıcısı → ilk grup.
  // Kullanıcı sağlayıcı seçip model seçmeden kapatırsa bir sonraki açılış
  // seçili modelin sağlayıcısına döner (başlık "neredeyim" sorusunu yanıtlar).
  function activeProvGroup(groups) {
    const list = groups || modelGroups();
    if (!list.length) return null;
    const wanted = rcProvPid || ((PROV() && PROV().providerOfModel(pickModel())) || {}).id || '';
    return list.find((g) => g.id === wanted) || list[0];
  }

  // Başlık: sağlayıcı adı + "API" rozeti + logo karosu (adın ilk harfi).
  function renderProvHead(active) {
    const btn = $('#rcProvBtn');
    if (!btn) return;
    const name = active ? active.name : 'sağlayıcı yok';
    const nameEl = $('#rcProvName');
    if (nameEl) nameEl.textContent = name;
    const logo = $('#rcProvLogo');
    if (logo) {
      logo.textContent = active ? (String(name).trim().charAt(0).toUpperCase() || '?') : '?';
      logo.dataset.pid = active ? active.id : '';
    }
    btn.disabled = !active;
    btn.title = active
      ? name + ' — sağlayıcı değiştir (model listesi seçime göre süzülür)'
      : 'Etkin sağlayıcı yok — Ayarlar → Model ayarları';
    btn.setAttribute('aria-expanded', String(rcFlyOpen));
    btn.classList.toggle('open', rcFlyOpen);
  }

  // Sağa açılan sağlayıcı menüsü: sağlayıcı satırları + "Modelleri yönet".
  // Satırlar her render'da bir kez basılır; açma/kapama yalnız sınıf değiştirir.
  function renderProvFly(groups, active) {
    const fly = $('#rcProvFly');
    if (!fly) return;
    let html = '';
    let n = 0;
    for (const g of groups) {
      html += provRowHTML(g, g.models.length ? n : -1, n, !!active && g.id === active.id);
      n++;
    }
    html += '<div class="rc-sep"></div>' +
      '<button type="button" class="rc-prov rc-manage" id="rcp-manage" role="option" aria-selected="false">' +
      '<span class="rc-prov-name">Modelleri yönet</span>' +
      '<span class="rc-chev" aria-hidden="true">' + ICON('chevron', 13) + '</span></button>';
    fly.innerHTML = html;
    fly.hidden = !rcFlyOpen;
  }

  // Görünür satırları imleç sırasına dizer (data-idx yeniden numaralanır):
  // başlık → (sağlayıcı menüsü açıksa) sağlayıcı satırları + "Modelleri yönet",
  // yoksa model satırları. Kapalı menünün satırları sıraya girmez.
  function rebuildRows() {
    const list = $('#rcModelList');
    const menu = $('#runCfgMenu');
    if (!list || !menu) return;
    modelRows = [];
    paintCursor._row = null;   // satırlar yeniden kuruluyor: eski imleç kaydı geçersiz
    for (const el of menu.querySelectorAll('[data-idx]')) el.removeAttribute('data-idx');
    const add = (el, kind, id) => {
      el.dataset.idx = String(modelRows.length);
      modelRows.push({ kind, mid: kind === 'model' ? id : '', pid: kind === 'head' || kind === 'prov' ? id : '', el });
    };
    const head = $('#rcProvBtn');
    if (head && !head.disabled) add(head, 'head', rcProvPid);
    if (rcFlyOpen) {
      const fly = $('#rcProvFly');
      if (!fly) return;
      for (const el of fly.children) {
        if (el.classList.contains('rc-prov') && !el.disabled) {
          add(el, el.classList.contains('rc-manage') ? 'manage' : 'prov', el.dataset.pid || '');
        }
      }
      return;
    }
    for (const el of list.querySelectorAll('.rc-model[data-mid]')) add(el, 'model', el.dataset.mid);
  }

  // Sağlayıcı menüsünü başlığın hizasına yerleştirir. Sağa açmak yeğlenir
  // (reMona düzeni); sağda yeterli yer yoksa SOLA geçer (dar pencerede menü
  // sohbet metninin üstüne binmesin), dikeyde görünüm alanına kırpılır.
  function placeFly() {
    const menu = $('#runCfgMenu');
    const fly = $('#rcProvFly');
    const head = $('#rcProvBtn');
    if (!menu || !fly || !head || fly.hidden) return;
    const GAP = 8, EDGE = 8, MIN = 200, MAX = 340;
    // Aynı konum tekrar hesaplanmasın: bu fonksiyon liste kaydırılırken ve
    // pencere ölçüsü değişince de koşar; değer aynıysa DOM'a yazmak ve
    // offsetWidth ile ZORUNLU yeniden düzen ölçmek yapılmaz (his: "titreme").
    const key = Math.round(window.innerWidth) + '|' + Math.round(window.innerHeight) + '|' +
      Math.round(head.getBoundingClientRect().top) + '|' + Math.round(menu.getBoundingClientRect().right);
    if (placeFly._key === key) return;
    placeFly._key = key;
    const mb = menu.getBoundingClientRect();
    const hb = head.getBoundingClientRect();
    fly.style.top = Math.round(hb.top - mb.top - 4) + 'px';
    const spaceRight = window.innerWidth - (mb.right + GAP) - EDGE;
    const spaceLeft = mb.left - EDGE - GAP;
    const side = (spaceRight >= MIN || spaceLeft < spaceRight) ? 'right' : 'left';
    const avail = side === 'right' ? spaceRight : spaceLeft;
    fly.style.maxWidth = Math.round(Math.min(MAX, Math.max(MIN, avail))) + 'px';
    const w = fly.offsetWidth;
    const left = side === 'right' ? (mb.width + GAP) : (-w - GAP);
    // görünüm alanına kırp: iki yan da darsa menü ekrandan taşmasın
    fly.style.left = Math.round(Math.max(EDGE - mb.left, Math.min(window.innerWidth - EDGE - w - mb.left, left))) + 'px';
    // Dikey kırpma: alt kenar taşarsa yukarı çek, üst kenar taşarsa aşağı it.
    const fb = fly.getBoundingClientRect();
    let top = parseFloat(fly.style.top) || 0;
    const overBottom = fb.bottom - (window.innerHeight - EDGE);
    if (overBottom > 0) top -= overBottom;
    const overTop = EDGE - (fb.top - overBottom);
    if (overTop > 0) top += overTop;
    fly.style.top = Math.round(top) + 'px';
  }

  // Sağlayıcı menüsünü aç/kapa: sınıflar, imleç sırası ve konum tek yerde
  // güncellenir. Satırlar render'da bir kez basılır — açma yalnız sınıf değiştirir.
  function applyFly(open) {
    rcFlyOpen = !!open;
    const fly = $('#rcProvFly');
    if (fly) {
      fly.hidden = !rcFlyOpen;
      fly.classList.toggle('open', rcFlyOpen);
    }
    const head = $('#rcProvBtn');
    if (head) {
      head.classList.toggle('open', rcFlyOpen);
      head.setAttribute('aria-expanded', String(rcFlyOpen));
    }
    placeFly._key = '';
    const keep = modelCursor >= 0 && modelRows[modelCursor] ? modelRows[modelCursor].el : null;
    rebuildRows();
    if (keep) moveCursorTo(keep);
    clampCursor();
    if (rcFlyOpen) placeFly();
    paintCursor();
  }

  function toggleProvFly() { applyFly(!rcFlyOpen); }

  function closeProvFly() {
    if (!rcFlyOpen) return false;
    applyFly(false);
    return true;
  }

  // openProv — sağlayıcı menüsünü açar. focusFirst: klavyeden açılışta imleç
  // ilk sağlayıcı satırına iner; fare ile gezinirken imleç başlıkta kalır.
  function openProv(pid, { focusFirst = false } = {}) {
    applyFly(true);
    const fly = $('#rcProvFly');
    if (!fly) return;
    if (focusFirst) {
      const first = fly.querySelector('.rc-prov:not([disabled])');
      if (first) moveCursorTo(first);
    } else {
      // Fareyle açılışta imleç başlıkta kalır (menü henüz "seçim" değil).
      const head = $('#rcProvBtn');
      if (head) moveCursorTo(head);
      if (pid) {
        const row = fly.querySelector('.rc-prov[data-pid="' + CSS.escape(String(pid)) + '"]');
        if (row) moveCursorTo(row);
      }
    }
    paintCursor();
  }

  function closeProv({ back = false } = {}) {
    applyFly(false);
    if (!back) return;
    const head = $('#rcProvBtn');
    if (head) moveCursorTo(head);
    paintCursor();
  }

  // Sağlayıcı seçimi: liste o sağlayıcının modellerine döner, menü kapanır.
  // Model SEÇİLMEZ — yalnız "hangi sağlayıcının modellerine bakıyorum".
  function pickProvider(pid) {
    if (!pid || !modelGroups().some((g) => g.id === pid)) return;
    rcProvPid = pid;
    modelSig = '';
    applyFly(false);
    renderModels(true);
  }

  // "Modelleri yönet" → Ayarlar → Model ayarları. Panel adı 'modeller'
  // (index.html data-spanel); 'providers' diye bir panel YOKTUR ve
  // selectSettingsTab bilinmeyen adda TÜM panelleri gizleyip ekranı boş
  // bırakıyordu. Her giriş tek sahiptir: openProviders().
  function openProvidersFromMenu() {
    closeRunCfgMenu();
    openProviders();
  }

  // `force` — YALNIZ kullanıcı kaynaklı tazeleme (menü açılışı, süzgeç yazımı,
  // sağlayıcı değişimi). Akış karesi (renderChat → buraya) force'suz gelir ve
  // menü açıkken erken döner: liste her karede baştan kurulup tıklama/odak
  // kaybına yol açıyordu (menünün "açılıp kapanması"). Kullanıcı jesti kapıyı
  // AÇIKÇA geçer.
  function renderModels(force) {
    const list = $('#rcModelList');
    if (!list) return;
    const menu = $('#runCfgMenu');
    if (!force && menu && !menu.hidden) return;
    // Taslak görünümünde de doğru model görünsün: aktif sohbet yoksa taslak.
    const cur = pickModel();
    const P = PROV();
    const groups = modelGroups();
    const active = activeProvGroup(groups);
    const provSig = (P ? P.enabled() : []).map((p) => p.id + ':' + (p.name || '')).join('|');
    const sig = provSig + '::' + state.models.map((m) => m.id).join('|') + '::' + cur + '::' + modelFilterQ +
      '::' + (active ? active.id : '');
    if (sig === modelSig) return;
    modelSig = sig;
    placeFly._key = '';   // liste yeniden kuruluyor: menü konumu geçersiz

    renderProvHead(active);
    const fly = renderProvFly(groups, active);

    const chip = $('#rcFilterClear');
    if (chip) {
      chip.hidden = !modelFilterQ;
      // Çip YALNIZ süzgeci gösterir (dil bağımsız): tıklamak/Esc temizler.
      chip.textContent = modelFilterQ ? '“' + modelFilterQ + '”' : '';
      chip.title = 'Süzgeci temizle (Esc)';
    }

    let html = '';
    const rows = [];
    const q = modelFilterQ.trim().toLowerCase();
    let hits = [];
    let withProv = false;
    if (q) {
      // Süzgeç: TÜM sağlayıcılarda eşleşme (satırda sağlayıcı adı yazılır).
      hits = state.models.filter((m) => modelHay(m).includes(q));
      withProv = true;
    } else if (active) {
      hits = active.models.slice();
      // Seçili model bu listede yoksa (sağlayıcı silinmiş/erişilemiyor) bilgi
      // satırı: model sessizce kaybolmasın, kullanıcı nedenini görsün.
      if (cur && !state.models.some((m) => m.id === cur)) {
        html += '<div class="rc-model missing" role="option" aria-selected="true" aria-current="true">' +
          '<span class="rc-check">' + ICON('check', 13) + '</span>' +
          '<span class="rc-mname">' + esc(shortModel(cur)) + '</span>' +
          rcBadge('warn', 'erişilemiyor', RC_BADGE_TITLES.gone) + '</div>';
      }
    }

    if (!hits.length) {
      list.innerHTML = '<div class="rc-empty">' + (q
        ? 'eşleşen model yok — süzgeci temizle (Esc)'
        : (active && active.models.length ? 'model yok'
          : (state.models.length ? 'bu sağlayıcıda etkin model yok — sağlayıcı değiştir'
            : 'model yok — Ayarlar → Model ayarları'))) + '</div>';
      modelRows = [];
      paintCursor._row = null;
      rebuildRows();
      return;
    }

    let n = 0;
    for (const m of hits) {
      html += modelRowHTML(m, rows.length, n, cur, withProv);
      rows.push({ kind: 'model', mid: m.id });
      n++;
    }
    list.innerHTML = '<div class="rc-scroll">' + html + '</div>';
    rebuildRows();
    finishModelList(rows);
  }

  // finishModelList — imleci geçerli aralığa kırpar, satır sırasını kurar.
  function finishModelList() {
    clampCursor();
    paintCursor();
  }

  // ───────────────────────────── kaydırma ─────────────────────────────

  // renderChat her akış parçasında #messages içeriğini tümüyle innerHTML ile
  // yeniden kurar; tarayıcının kendi scroll-anchor'ı bu durumda güvenilir
  // değildir. Takip durumunu biz tutarız: en alttayken yeni içeriği takip et,
  // kullanıcı yukarı kaydırdıysa görünürdeki mesajı sabitleyerek okumasını sürdür.
  const STICK_EPS = 48; // "en alttayım" toleransı (px)
  let stickBottom = true;
  const innerScroll = new Map(); // "msg:part" -> { top, stick } — düşünce kutuları

  function nearBottom(box) {
    return box.scrollHeight - box.scrollTop - box.clientHeight <= STICK_EPS;
  }

  // Görünürdeki ilk mesajı ikili aramayla bulur: uzun sohbette her karede tüm
  // mesajları ölçmemek için — mesajlar belge sırasında olduğundan rect.bottom
  // monoton artar.
  function captureAnchor(box) {
    if (!box || !box.clientHeight) return null;
    const els = box.querySelectorAll('.msg[data-idx]');
    if (!els.length) return null;
    const boxTop = box.getBoundingClientRect().top;
    let lo = 0;
    let hi = els.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (els[mid].getBoundingClientRect().bottom > boxTop) hi = mid;
      else lo = mid + 1;
    }
    return { idx: els[lo].dataset.idx, top: els[lo].getBoundingClientRect().top - boxTop };
  }

  function restoreAnchor(box, a) {
    if (!a || !a.idx) return;
    const el = box.querySelector(`.msg[data-idx="${a.idx}"]`);
    if (!el) return;
    const delta = (el.getBoundingClientRect().top - box.getBoundingClientRect().top) - a.top;
    if (delta) box.scrollTop += delta;
  }

  // İç kaydırmalı paneller (düşünce gövdesi + araç önizleme/diff panelleri) her
  // render'da yeniden kurulduğu için iç kaydırmaları sıfırlanır; kullanıcı
  // yukarı kaydırdıysa konumunu geri koy, alttaysa yeni satırları takip et.
  function restoreInnerScroll(box) {
    box.querySelectorAll('.reasoning-body[data-rbody], [data-tscroll]').forEach(syncInnerScroll);
  }

  // İçerik render DIŞINDA da büyüyebilir (görsel yüklenmesi, yazı tipi/metin
  // yeniden akışı, pencere/kompozitör boyutu). En alttaysak bu durumda da
  // takip et; kullanıcı yukarıdaysa dokunma. Kapsayıcı + son mesaj izlenir.
  let stickBoxObs = null;
  let stickTailObs = null;
  let stickTailEl = null;
  function watchStick(box) {
    if (typeof ResizeObserver === 'undefined') return;
    const onResize = () => {
      if (stickBottom) box.scrollTop = box.scrollHeight;
      updateScrollDown();
    };
    if (!stickBoxObs) {
      stickBoxObs = new ResizeObserver(onResize);
      stickBoxObs.observe(box);
    }
    const tail = box.lastElementChild;
    if (!stickTailObs) stickTailObs = new ResizeObserver(onResize);
    if (tail === stickTailEl) return;
    stickTailEl = tail;
    stickTailObs.disconnect();
    if (tail) stickTailObs.observe(tail);
  }

  // Besteci yüksekliği değişince (ekler, çok satırlı girdi, araç çubuğu
  // sarması) "en alta in" düğmesini besteciyle çakışmayacak yüksekliğe taşı.
  // Değişken :root'a yazılır — #toasts gibi body çocukları da miras alsın
  // (toast yığını bestecinin ÜSTÜNE çapalanır; çipleri örtmez). #main
  // altındaki kullanımlar mirasla aynı değeri görür.
  function syncScrollDownPos() {
    const composer = $('#composer');
    if (!composer) return;
    const h = composer.hidden ? 0 : Math.round(composer.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--composer-h', h + 'px');
  }

  function updateScrollDown() {
    const box = $('#messages');
    const el = $('#scrollDown');
    const far = !$('#messages').hidden && box.scrollHeight - box.scrollTop - box.clientHeight > 240;
    el.hidden = !far;
    // Kullanıcı yukarıdayken akış sürüyorsa "aşağıda yeni içerik var" işareti:
    // takip bırakıldığında kaybolan içeriği fark ettirir (animasyonsuz, ucuz).
    const chat = activeChat();
    const live = !!chat && isStreaming(chat.id);
    el.classList.toggle('new', far && live);
    el.title = far && live ? 'Akış sürüyor — en alta in' : 'En alta in';
  }

  // Kareyi bir kez basar: rAF ile zamanlayıcı yedeği YARIŞIR, ilk gelen
  // kazanır (ikincisi rafPending=false görüp hiçbir şey yapmaz).
  function flushScheduledRender() {
    if (!rafPending) return;
    rafPending = false;
    if (rafFallback) { clearTimeout(rafFallback); rafFallback = null; }
    renderChat();
    // Alt ajan durum geçişleri (sırada/çalışıyor/bitti) Gönder↔Durdur
    // düğmesini de etkiler; her durum değişimi zaten scheduleRender çağırır.
    updateSendButton();
  }

  function scheduleRender() {
    if (rafPending) return;
    rafPending = true;
    rafFallback = setTimeout(flushScheduledRender, RENDER_FALLBACK_MS);
    requestAnimationFrame(flushScheduledRender);
  }

  function focusComposer() {
    const el = $('#input');
    if (el && !$('#composer').hidden) el.focus();
  }

  // ───────────────────── modal odak yönetimi (a11y) ─────────────────────
  //
  // Modaller DOM'un sonunda durur; odak taşınmazsa Tab arkadaki arayüzde
  // gezinir ve klavye kullanıcısı modalı bulamaz. Açılışta odak modal içine
  // girer, Tab içeride döner, kapanışta odak açan öğeye geri döner.

  const modalFocusStack = [];

  // ── yazı yönü: kök LTR'de sabit (docs/I18N.md kuralı) ──────────────────
  // I18N.md: "dir DEĞİŞTİRİLMEZ ... yerleşim aynalanmaz". shared/i18n.js
  // applyDirection() bugün ar/he/fa/ur için köke dir="rtl" yazıyor; C11
  // sahipliği dışındaki o modülü değiştirmeden kuralı burada koruruz: kök
  // LTR kalır, RTL metin dir="auto" taşıyan içerik kaplarında doğru yazılır.
  // Gözlemci, dil değişiminde i18n'in yazdığı değeri aynı görevde geri alır.
  function enforceLtrRoot() {
    const root = document.documentElement;
    if (root && root.getAttribute('dir') !== 'ltr') root.setAttribute('dir', 'ltr');
  }
  enforceLtrRoot();
  if (window.RemonaI18N && typeof window.RemonaI18N.onChange === 'function') {
    window.RemonaI18N.onChange(enforceLtrRoot);
  }
  if (document.documentElement && typeof MutationObserver === 'function') {
    new MutationObserver(enforceLtrRoot).observe(document.documentElement, {
      attributes: true, attributeFilter: ['dir'],
    });
  }

  function openOverlays() {
    return $$('.modal-mask, .img-lightbox').filter((m) => !m.classList.contains('hidden') && !m.hidden);
  }

  function focusablesIn(root) {
    return $$('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])', root)
      .filter((el) => !el.disabled && !el.hidden && el.offsetParent !== null);
  }

  function enterModal(mask) {
    if (!mask || modalFocusStack.some((s) => s.mask === mask)) return;
    modalFocusStack.push({ mask, prev: document.activeElement });
    setTimeout(() => {
      if (!openOverlays().includes(mask)) return;
      const list = focusablesIn(mask);
      if (list.length) list[0].focus();
      else { mask.setAttribute('tabindex', '-1'); mask.focus(); }
    }, 30);
  }

  function exitModal(mask) {
    const i = modalFocusStack.findIndex((s) => s.mask === mask);
    if (i < 0) return;
    const [top] = modalFocusStack.splice(i, 1);
    const prev = top.prev;
    if (prev && prev !== document.body && document.contains(prev)) prev.focus();
  }

  // Tab'ı açık modalin içinde tutar; işlendiyse true döner.
  function trapModalTab(e) {
    const open = openOverlays();
    const mask = open[open.length - 1];
    if (!mask) return false;
    const list = focusablesIn(mask);
    if (!list.length) { e.preventDefault(); return true; }
    const first = list[0];
    const last = list[list.length - 1];
    const active = document.activeElement;
    const out = e.shiftKey ? (active === first || !mask.contains(active)) : (active === last || !mask.contains(active));
    if (out) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    return true;
  }

  // ───────────────────────────── modal: soru ─────────────────────────────

  let askResolver = null;

  function ask({ title, text = '', value = null, okLabel = 'Tamam' }) {
    return new Promise((resolve) => {
      askResolver = resolve;
      $('#askTitle').textContent = title;
      $('#askText').textContent = text;
      $('#askText').hidden = !text;
      const inp = $('#askInput');
      inp.hidden = value === null;
      inp.value = value === null ? '' : value;
      $('#askOk').textContent = okLabel;
      $('#modalAsk').classList.remove('hidden');
      enterModal($('#modalAsk'));
      if (value !== null) setTimeout(() => { inp.focus(); inp.select(); }, 30);
    });
  }

  function resolveAsk(ok) {
    if (!askResolver) return;
    const inp = $('#askInput');
    const val = $('#askInput').hidden ? ok : (ok ? inp.value : null);
    $('#modalAsk').classList.add('hidden');
    exitModal($('#modalAsk'));
    const r = askResolver;
    askResolver = null;
    r(val);
  }

  // ──────────────────────── modal: tam erişim onayı ────────────────────────
  //
  // İzin modunu Full access'e çıkaran her yol (izin menüsü, komut paleti,
  // ayarlar, plan onay kartı) bu kapıdan geçer: diyalog bu modda bilgisayarda
  // neyin serbest kaldığını sayar ve onay olmadan mod değişmez.

  let fullAccessResolver = null;
  let fullAccessPending = null; // tek uçuş: diyalog açıkken gelen ikinci istek aynı yanıtı paylaşır

  function confirmFullAccess() {
    if (fullAccessPending) return fullAccessPending;
    fullAccessPending = new Promise((resolve) => {
      fullAccessResolver = resolve;
      // Diyalog notu AYARI anlatır: özel durum kapısı kapalıysa ".env de onaya
      // bağlı kalır" cümlesi yalan olurdu — kullanıcı tam da burada uyarılır.
      if ($('#faNote')) {
        $('#faNote').innerHTML = state.config.fullAccessAsk === false
          ? 'Bu, hassas verilerin kaybedilmesi veya açığa çıkması ve prompt enjeksiyonu gibi riskleri beraberinde getirir. Modu istediğiniz zaman geri alabilirsiniz; <b>özel durum onayı kapalı</b> olduğu için hiçbir çağrı onay kartına düşmez — <b>.env</b> ve anahtar depoları dâhil (Ayarlar → Genel → Güvenlik).'
          : 'Bu, hassas verilerin kaybedilmesi veya açığa çıkması ve prompt enjeksiyonu gibi riskleri beraberinde getirir. Modu istediğiniz zaman geri alabilirsiniz; <b>.env</b> ve anahtar depoları gibi hassas dosyalar bu modda da onaya bağlı kalır.';
      }
      $('#modalFullAccess').classList.remove('hidden');
      enterModal($('#modalFullAccess'));
      setTimeout(() => { if ($('#faOk')) $('#faOk').focus(); }, 30);
    });
    return fullAccessPending;
  }

  function resolveFullAccess(ok) {
    if (!fullAccessResolver) return;
    $('#modalFullAccess').classList.add('hidden');
    exitModal($('#modalFullAccess'));
    const r = fullAccessResolver;
    fullAccessResolver = null;
    fullAccessPending = null;
    r(!!ok);
  }

  // ───────────────────────────── modal: liste seçimi ─────────────────────────────
  //
  // Projeye taşıma gibi "birkaç seçenekten birini seç" akışları için: soru
  // modalının metin girişi yerine tıklanabilir liste (değer döndürür).

  let pickResolver = null;

  function pickList({ title, options = [] }) {
    return new Promise((resolve) => {
      pickResolver = resolve;
      $('#pickTitle').textContent = title;
      $('#pickList').innerHTML = options.map((o) => `
        <button class="pick-item" data-value="${esc(String(o.value))}">
          <span class="pick-ico">${ICON(o.icon || 'folder', 15)}</span>
          <span class="pick-main"><b>${esc(o.label)}</b>${o.hint ? `<small>${esc(o.hint)}</small>` : ''}</span>
          ${o.current ? '<span class="pick-cur">şu an</span>' : ''}
        </button>`).join('');
      $('#modalPick').classList.remove('hidden');
      enterModal($('#modalPick'));
    });
  }

  function resolvePick(val) {
    if (!pickResolver) return;
    $('#modalPick').classList.add('hidden');
    exitModal($('#modalPick'));
    const r = pickResolver;
    pickResolver = null;
    r(val);
  }

  // ───────────────────────────── modal: ayarlar ─────────────────────────────
  //
  // Tek ayarlar modalı (sekmeli): Bağlantı · Çalıştırma · Proxy · Havuz ·
  // Captcha & Token · Günlük. Eski ayrı modaller (bağlantı/egress/istatistik)
  // buraya toplandı; rozetler ilgili sekmeyi açar.

  let settingsTab = 'modeller';

  // Ayarlar artık tam sayfa ekran: soldaki liste (data-spanel) bölüm seçer.
  // Bölüme göre canlı tazeleme başlar/durur (sağlayıcı kartları, görevler,
  // günlük…). Panel adları index.html'deki data-spanel ile aynıdır.
  function selectSettingsTab(name) {
    // Bölüm adı index.html'deki data-spanel ile aynı olmak ZORUNDA. Yanlış
    // ad gelirse (örn. 'providers' — öyle bir panel yok) aşağıdaki gizleme
    // turu TÜM panelleri kapatıp boş bir ekran bırakıyordu; kullanıcı ayara
    // "gidemiyor" diyordu. Burada ad DOM'daki gerçek panellerle doğrulanır,
    // bilinmeyen ad 'modeller'e, o da yoksa görünür ilk panele düşer
    // (ayarlar ekranı asla boş kalmaz).
    const panels = $$('#settingsScreen .set-panel');
    const known = panels.some((p) => p.dataset.spanel === name);
    if (!known) {
      const fb = panels.find((p) => p.dataset.spanel === 'modeller')
        || panels.find((p) => !p.hidden) || panels[0];
      console.warn('[settings] bilinmeyen bölüm:', name, '→', fb && fb.dataset.spanel);
      name = (fb && fb.dataset.spanel) || 'modeller';
    }
    settingsTab = name || 'modeller';
    $$('#settingsScreen .set-item').forEach((b) => {
      const on = b.dataset.spanel === settingsTab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-current', on ? 'page' : 'false');
    });
    panels.forEach((p) => { p.hidden = p.dataset.spanel !== settingsTab; });
    if (settingsTab === 'modeller') {
      PROV().load().then(() => PROV().renderSettings()).catch(() => {});
    }
    if (settingsTab === 'gorunum') fillAppearance();
    if (settingsTab === 'bellek') fillMemoryPanel();
    if (settingsTab === 'mcp') fillMcpPanel();
    if (settingsTab === 'eklentiler' && typeof fillPlugPanel === 'function') fillPlugPanel();
    if (settingsTab === 'gorsel' && typeof fillImageGenPanel === 'function') fillImageGenPanel();
  if (settingsTab === 'gorselkopru' && typeof fillVisionPanel === 'function') fillVisionPanel();
    if (settingsTab === 'gorevler') renderTasksTab();
    if (settingsTab === 'istatistik') {
      if (window.RemonaStats) window.RemonaStats.render(state.chats, modelPriceLookup(), coderUsageAll());
      // Coder paketi durumu ayni sekmede; plan.js kendini RemonaPlan olarak
      // yayimlar ama cagrilmadikca #planBox hic cizilmiyor.
      if (window.RemonaPlan && typeof window.RemonaPlan.render === 'function') {
        Promise.resolve(window.RemonaPlan.render()).catch(() => {});
      }
    }
    if (settingsTab === 'log') renderAppLog();
    if (settingsTab === 'mobil') { relayPush(); refreshRemotePanel(); }
    // Güncelleme sekmesi: durum ana süreçten tazelenir (denetim başlatmaz).
    if (settingsTab === 'guncelleme' && window.RemonaUpdater) window.RemonaUpdater.refresh();
  }

  // modelPriceLookup — istatistik sayfasının YEREL maliyet hesabı için model
  // kimliği → mağaza yayın fiyatı ({in, cached, write, out} $/1M) eşlemesi.
  // Hem ön ekli (sağlayıcı::model) hem çıplak kimlik indekslenir; fiyat
  // mağaza /v1/models remona bloğundan gelir (tek kaynak). Fiyatsız model
  // haritaya girmez — collectStats o kaydı "fiyatsız" sayar (uydurma yok).
  function modelPriceLookup() {
    const map = new Map();
    for (const m of state.models || []) {
      if (!m || !m.price || typeof m.price !== 'object') continue;
      const p = {
        in: Number(m.price.in) || 0,
        cached: Number(m.price.cached) || 0,
        write: Number(m.price.write) || 0,
        out: Number(m.price.out) || 0,
      };
      if (!(p.in || p.cached || p.write || p.out)) continue;
      map.set(m.id, p);
      if (m.raw) map.set(m.raw, p);
    }
    return (id) => (id ? map.get(String(id)) || null : null);
  }

  // coderUsageAll — tüm sohbetlerin coder tur usage kayıtları (_scope:
  // 'coder' etiketliler). Chat-modu kayıtları etiketlenmez: aynı tur zaten
  // msg.meta.usage'dan sayılır (çift sayım koruması; eski kayıtlar etiketsiz
  // olduğundan coder olarak sayılmaz — geriye dönük sessizlik bilinçli).
  function coderUsageAll() {
    const out = [];
    for (const chat of state.chats || []) {
      if (!chat || !Array.isArray(chat.usageLog)) continue;
      for (const u of chat.usageLog) {
        if (u && u._scope === 'coder') out.push(u);
      }
    }
    return out;
  }

  function openSettings(tab) {
    if (tab) settingsTab = tab;
    const scr = $('#settingsScreen');
    if (scr) {
      scr.classList.remove('hidden');
      scr.removeAttribute('aria-hidden');
    }
    // Form, AÇILIŞTA config'ten doldurulur. Kaydetme yolu (saveSettings) bu
    // alanları okuyup yazdığı için, doldurulmayan bir formdan çıkış config'i
    // SİLİYORDU: çalışma alanı boşalıyor, efor siliniyor, izin modu seçicinin
    // ilk seçeneğine (plan) düşüyordu. Doldurma artık her giriş yolunda
    // çalışır (gear · Ctrl+, · palet · üst çubuk terminal düğmesi…).
    try { fillRunDefaults(); } catch { /* form yoksa kaydetme de okumaz */ }
    try { fillImageGenPanel(); } catch { /* form yoksa kaydetme de okumaz */ }
    selectSettingsTab(settingsTab);
    return settingsTab;
  }

  function closeSettings() {
    const scr = $('#settingsScreen');
    if (scr) {
      scr.classList.add('hidden');
      scr.setAttribute('aria-hidden', 'true');
    }
    persist();
    updateStatusUI();
    setProvidersStatus(state.providers.status);
  }

  // Ayarlar → Model ayarları: tek bağlantı girişi (Ctrl+, · rozet · çevrimdışı
  // bandı · kenar çubuğu hesabı hep buraya gelir).
  async function openProviders() {
    // openSettings formu zaten doldurur (tek sahip); burada yalnız model
    // listesi tazelenir.
    openSettings('modeller');
    await PROV().load();
    PROV().renderSettings();
    await providersRefresh({ quiet: true });
    PROV().renderSettings();
  }

  // Ayarlar → Çalıştırma: efor varsayılanı seçicisi. Seçenekler SABİT DEĞİL:
  // etkin modellerin bildirdiği seviyelerin BİRLEŞİMİ (yedek merdivenle
  // birlikte) yazılır — kayıtlı varsayılan hiçbir modelde bildirilmese de
  // listede kalır, yoksa Kaydet onu sessizce düşürürdü. Sıra bilinen merdiven
  // (EFFORT_ORDER); tanınmayan jetonlar sonunda alfabetik.
  function fillEffortDefault() {
    const sel = $('#inEffortDefault');
    if (!sel) return;
    const cur = pickEffort(null); // sohbet yok → state.config.effort
    const seen = new Set();
    const list = [];
    const add = (v) => {
      const n = normEffort(v);
      if (!n || seen.has(n)) return;
      seen.add(n);
      list.push(n);
    };
    for (const m of state.models) for (const lv of effortLadder(effortMetaFor(m.id))) add(lv);
    for (const lv of EFFORT_FALLBACK) add(lv);
    add(cur);
    const rank = (v) => {
      const i = EFFORT_ORDER.indexOf(v);
      return i < 0 ? EFFORT_ORDER.length : i;
    };
    list.sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b, 'tr'));
    sel.innerHTML = '<option value="">(model varsayılanı)</option>'
      + list.map((v) => `<option value="${esc(v)}">${esc(effortLabel(v))}</option>`).join('');
    sel.value = cur;
    sel.title = 'Yeni sohbetlerin eforu. Seçenekler modellerin bildirdiği seviyelerden '
      + 'toplanır; seçili seviyeyi bildirmeyen bir modelde o sohbet varsayılana döner.';
  }

  // Çalıştırma sekmesi: buradaki model VARSAYILANDIR — yeni sohbetler onunla
  // doğar; başlamış sohbetler kendi modelini korur. Efor/arama/izin yine sohbet
  // başlangıcıdır.
  function fillRunDefaults() {
    const sel = $('#inDefaultModel');
    if (sel) {
      sel.innerHTML = state.models.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')
        || '<option value="">(model bulunamadı)</option>';
      // Kayıtlı varsayılan listede yoksa (sağlayıcı silinmiş / model kapatılmış)
      // alan BOŞ görünüyordu ve kullanıcı nedenini göremiyordu: eksik model
      // bilgi satırı olarak eklenir ve ilk geçerli model seçilir.
      const want = state.config.defaultModel || '';
      if (want && state.models.some((m) => m.id === want)) {
        sel.value = want;
      } else if (want) {
        sel.insertAdjacentHTML('afterbegin',
          `<option value="${esc(want)}">${esc(shortModel(want))} — listede yok</option>`);
        sel.value = want;
      } else {
        sel.value = (state.models[0] && state.models[0].id) || '';
      }
      sel.title = want && !state.models.some((m) => m.id === want)
        ? 'Kayıtlı varsayılan model listede değil — Ayarlar → Model ayarları\'ndan düzelt'
        : 'Yeni sohbetlerin modeli — başlamış sohbetler kendi modelini korur';
    }
    if ($('#inWorkspace')) $('#inWorkspace').value = state.config.workspace || '';
    if ($('#inRunBudget')) $('#inRunBudget').value = state.config.runBudgetUsd ? String(state.config.runBudgetUsd) : '';
    if ($('#inPermMode')) {
      $('#inPermMode').value = state.config.permMode || 'full';
      // Bir önceki KABUL EDİLMİŞ seçim: Full access onaylanmazsa seçici buraya
      // döner (Kaydet onaysız yükseltme yazmaz).
      $('#inPermMode').dataset.prevPerm = $('#inPermMode').value;
    }
    fillEffortDefault();
    if ($('#inSearchDefault')) $('#inSearchDefault').value = state.config.search || '';
    // Bilgisayar kullanımı: varsayılan KAPALI. Onay kutusu ana süreçteki
    // bayrağın AYNISI olmalı; açılışta `pushComputerEnabled` ile oraya yazılır.
    if ($('#inComputerUse')) $('#inComputerUse').checked = state.config.computerUse === true;
    // reMona tasarımı: besteci girişi ayrı bir tercihtir ve yalnız bilgisayar
    // kullanımı açıkken etkinleştirilebilir. Varsayılan KAPALI (kaynak
    // tasarımla aynı): düğme yalnız kullanıcı isterse besteciye eklenir.
    if ($('#inComputerComposer')) {
      $('#inComputerComposer').checked = state.config.computerComposer === true;
      $('#inComputerComposer').disabled = state.config.computerUse !== true;
    }
    if ($('#computerPermNote')) {
      // TEK literal: i18n çıkarıcısı kaynak metni birebir arar; iki parçaya
      // bölünmüş bir cümle sözlükte "bayat anahtar" sayılır.
      $('#computerPermNote').textContent = state.computerSupported === false
        ? `Bu platformda bilgisayar kullanımı yalnız Windows'ta çalışır; izin adımları yoktur.`
        : `Bilgisayar kullanımı açıldığında ekran yakalama ve giriş denetimi bu makinede hazırdır. Kaynaktaki ayrı macOS izin adımları Windows'ta yoktur; ilk araç çağrısı yardımcıyı kendiliğinden başlatır.`;
    }
    // Özel durum kapısı: kayıt yoksa AÇIK (eski store.json'lar güvenli tarafta kalır).
    if ($('#inFullAccessAsk')) $('#inFullAccessAsk').checked = state.config.fullAccessAsk !== false;
    // Guardian: kutu/model yoksa mevcut değer korunur (varsayılan açık).
    if ($('#inGuardian')) $('#inGuardian').checked = !state.config.guardian || state.config.guardian.enabled !== false;
    if ($('#inGuardianModel')) $('#inGuardianModel').value = (state.config.guardian && state.config.guardian.model) || '';
    if ($('#computerSupport')) {
      $('#computerSupport').textContent = state.computerSupported === false
        ? 'Bu platformda kullanılamaz (yalnız Windows).'
        : (state.computerSupported === true ? 'Windows · destekleniyor' : '');
    }
    if ($('#inSubMax')) {
      const sc = (window.RemonaSubagents && window.RemonaSubagents.subCfg) ? window.RemonaSubagents.subCfg() : { max: 3 };
      $('#inSubMax').value = sc.max;
    }
    // Terminal (Genel paneli): kabuk seçimi + yazı tipi. `inherit` açıkken
    // yazı tipi alanı sistem profilini devraldığı için devre dışı görünür.
    const tc = terminalCfg();
    if ($('#inInheritTerminal')) $('#inInheritTerminal').checked = tc.inherit !== false;
    if ($('#inTerminalFont')) {
      $('#inTerminalFont').value = tc.font || '';
      $('#inTerminalFont').disabled = tc.inherit !== false;
    }
    if ($('#inTerminalShell')) $('#inTerminalShell').value = tc.shell || 'auto';
  }

  // terminalCfg — tümleşik terminal ayarının TEK okuma noktası: depodan gelen
  // kayıt kısmi olabilir (eski sürüm, elle düzenlenmiş store), bu yüzden
  // varsayılanlarla birleştirilir ve değerler doğrulanır.
  function terminalCfg() {
    const t = state.config.terminal && typeof state.config.terminal === 'object' ? state.config.terminal : {};
    const shells = ['auto', 'cmd', 'powershell', 'bash'];
    return {
      height: Math.max(120, Math.min(900, parseInt(t.height, 10) || 280)),
      shell: shells.includes(t.shell) ? t.shell : 'auto',
      font: String(t.font || '').trim().slice(0, 60),
      inherit: t.inherit !== false,
    };
  }

  // applyTerminalSettings — ayar değişimini panelin sahibine bildirir
  // (yazı tipi/yükseklik hemen; KABUK değişikliği çalışan oturumun altında
  // değişemez, panel oturumu yeniden kurar).
  function applyTerminalSettings() {
    if (window.RemonaTerminal && window.RemonaTerminal.applySettings) {
      try { window.RemonaTerminal.applySettings(); } catch { /* panel hazır değil */ }
    }
  }

  // ──────────────────────────── uygulama günlüğü ────────────────────────────
  //
  // Günlük sekmesi: ana süreçteki sağlayıcı ağ geçidi + köprü/istemci olayları.
  // Geçmiş main'den (appLogTail) alınır, canlı satırlar app:log ile akar.

  let appLogLines = [];

  function appLogPush(rec) {
    const line = typeof rec === 'string' ? rec : `[${rec.kind || 'app'}] ${rec.text || ''}`;
    appLogLines.push(line);
    if (appLogLines.length > 200) appLogLines.splice(0, appLogLines.length - 200);
    if ($('#settingsScreen') && !$('#settingsScreen').classList.contains('hidden') && settingsTab === 'log') renderAppLog();
  }

  function renderAppLog() {
    const el = $('#appLog');
    if (!el) return;
    el.textContent = appLogLines.join('\n');
    el.scrollTop = el.scrollHeight;
  }

  async function loadAppLog() {
    try {
      const tail = await window.remona.appLogTail();
      if (Array.isArray(tail)) {
        appLogLines = tail.map((r) => `[${r.kind || 'app'}] ${r.text || ''}`);
        renderAppLog();
      }
    } catch { /* yoksay */ }
  }

  // Tek "Kaydet ve kapat": tüm sekmelerin alanlarını okuyup kalıcılaştırır.
  async function saveSettings() {
    setModel(PROV().normalizeModelId(($('#inDefaultModel').value || '').trim() || state.config.defaultModel));
    state.config.workspace = ($('#inWorkspace').value || '').trim();
    // Koşu bütçesi (USD): boş = sınırsız. Geçersiz/negatif değer yazılmaz —
    // sessizce sınırsıza düşmek yerine eski değer korunur.
    if ($('#inRunBudget')) {
      const raw = String($('#inRunBudget').value || '').trim().replace(',', '.');
      const n = Number(raw);
      if (!raw) state.config.runBudgetUsd = 0;
      else if (Number.isFinite(n) && n > 0) state.config.runBudgetUsd = Math.min(n, 1000);
    }
    state.config.permMode = ($('#inPermMode') && $('#inPermMode').value) || state.config.permMode || 'full';
    // Plan→onay akışı ayrı bir tercih DEĞİLDİR: plan modu seçilmişse açık,
    // başka bir mod seçilmişse kapalı (tek tıkla gir, tek tıkla çık).
    state.config.planFirst = state.config.permMode === 'plan';
    state.config.effort = $('#inEffortDefault') ? $('#inEffortDefault').value : (state.config.effort || '');
    state.config.search = $('#inSearchDefault') ? $('#inSearchDefault').value : (state.config.search || '');
    // Bilgisayar kullanımı: config tek doğruluk kaynağı, ana süreç bayrağı da
    // anında güncellenir (koşu başlarken okunduğu için gecikme kabul edilmez).
    state.config.computerUse = $('#inComputerUse') ? $('#inComputerUse').checked === true : false;
    pushComputerEnabled(state.config.computerUse);
    // Composer girişi ayrı tercih; kutu yoksa mevcut değer korunur (varsayılan kapalı).
    if ($('#inComputerComposer')) state.config.computerComposer = $('#inComputerComposer').checked === true;
    else if (state.config.computerComposer === undefined) state.config.computerComposer = false;
    // Full access özel durum kapısı: kutu yoksa (eski arayüz) AÇIK kalır.
    state.config.fullAccessAsk = $('#inFullAccessAsk') ? $('#inFullAccessAsk').checked === true : true;
    // Guardian ayarı: kutu yoksa (eski arayüz) mevcut değer korunur.
    state.config.guardian = {
      enabled: $('#inGuardian') ? $('#inGuardian').checked === true : (!state.config.guardian || state.config.guardian.enabled !== false),
      model: $('#inGuardianModel') ? String($('#inGuardianModel').value || '').trim().slice(0, 120) : ((state.config.guardian && state.config.guardian.model) || ''),
    };
    // Alt ajan ayarları: devir kullanıcının açık isteğine bağlıdır (auto
    // varsayılan false); burada yalnız eşzamanlılık üst sınırı ayarlanır.
    state.config.subagents = {
      ...(state.config.subagents || {}),
      auto: false,
      max: Math.max(1, Math.min(4, parseInt(($('#inSubMax') || {}).value, 10) || 3)),
    };
    // Tümleşik terminal: yükseklik panelin kendi sürgüsüyle yazılır, burada
    // yalnız kabuk/yazı tipi/devralma alanları okunur.
    state.config.terminal = {
      ...terminalCfg(),
      inherit: $('#inInheritTerminal') ? !!$('#inInheritTerminal').checked : true,
      font: ($('#inTerminalFont') && $('#inTerminalFont').value || '').trim().slice(0, 60),
      shell: ($('#inTerminalShell') && $('#inTerminalShell').value) || 'auto',
    };
    if (imgGenInfoCache || settingsTab === 'gorsel') {
      try { await saveImageGenFromPanel({ quiet: true }); } catch { /* yoksay */ }
    }
    persist();
    applyTerminalSettings();
    // Sağlayıcı kartları: adres/anahtar/etkin değişiklikleri yazılır; adres ya
    // da anahtar değişenlerin model listesi tazelenir.
    const res = await PROV().applyCards();
    await PROV().load();
    state.models = PROV().models();
    renderModels();
    updateRunCfgChip(viewOf());   // model adı çipde ham kimlik olarak kalmasın
    // Model listesi yenilendi: uçtan gelen efor metası (seviye listesi /
    // "desteklemiyor" bildirimi) de değişmiş olabilir. Efor yüzeyleri bu yeni
    // meta'ya göre yeniden çizilir — aksi halde Ayarlar'dan çıkınca sohbet
    // ekranındaki efor menüsü ESİ merdivenle kalıyordu (yalnız sohbet
    // değiştirip dönünce düzelliyordu). Açık sohbetin eforu DEĞİŞMEZ: buradaki
    // seçim yeni sohbetlerin başlangıcıdır.
    syncEffortSurfaces(viewOf());
    await providersReadiness();
    setProvidersStatus(state.providers.ready > 0 ? 'ok' : (state.providers.total ? 'down' : 'none'));
    closeSettings();
    if (res && res.errors && res.errors.length) toast('Bağlantı kaydı: ' + res.errors.join('; '), 'err');
    else toast('Ayarlar kaydedildi', 'ok');
  }

  // ── Antigravity Parite Yardımcıları (Goal / Boost / Compact / Voice / BTW) ──
  function startGoalMode() {
    setScreen('agent');
    const ladder = effortLadder(effortMetaFor(pickModel()));
    const highest = ladder.length ? ladder[ladder.length - 1] : 'high';
    setEffort(highest);
    const inp = $('#input');
    if (inp) {
      inp.value = 'HEDEF (Goal Mode): Görevi tamamen tamamlayana kadar özerk döngüde çalış, ara adımları kendin çöz, sonuca odaklan.\nHedef: ';
      inp.focus();
      autoGrow();
    }
    toast('Hedef modu (Goal Mode) hazırlandı — görevinizi yazıp gönderin.', 'ok');
  }

  function triggerBoostMode() {
    const ladder = effortLadder(effortMetaFor(pickModel()));
    const highest = ladder.length ? ladder[ladder.length - 1] : 'high';
    setEffort(highest);
    toast(`Boost devrede: Düşünme eforu '${effortLabel(highest)}' seviyesine yükseltildi.`, 'ok');
  }

  async function triggerCompaction() {
    const c = activeChat();
    if (!c || !c.messages || !c.messages.length) {
      toast('Sıkıştırılacak konuşma geçmişi bulunmuyor.', 'warn');
      return;
    }
    toast('Bağlam geçmişi sıkıştırılıyor…', '');
    const p = 'Lütfen konuşma geçmişimizi ve şimdiye kadar varılan teknik durumu özetleyerek bağlamı sıkıştır (compact context).';
    sendMessage(p);
  }

  let speechRecognition = null;
  let isRecordingVoice = false;
  function toggleVoice() {
    const SpeechAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechAPI) {
      toast('Sesli dikte bu ortamda desteklenmiyor.', 'warn');
      return;
    }
    const btn = $('#btnVoice');
    if (isRecordingVoice && speechRecognition) {
      try { speechRecognition.stop(); } catch {}
      isRecordingVoice = false;
      if (btn) btn.classList.remove('recording');
      toast('Sesli dikte durduruldu.', '');
      return;
    }
    try {
      speechRecognition = new SpeechAPI();
      speechRecognition.continuous = true;
      speechRecognition.interimResults = true;
      speechRecognition.lang = 'tr-TR';
      speechRecognition.onstart = () => {
        isRecordingVoice = true;
        if (btn) btn.classList.add('recording');
        toast('Dinleniyor… (Ctrl+Shift+M ile bitir)', 'ok');
      };
      speechRecognition.onresult = (e) => {
        let finalTxt = '';
        for (let i = e.resultIndex; i < e.results.length; ++i) {
          if (e.results[i].isFinal) finalTxt += e.results[i][0].transcript;
        }
        if (finalTxt) {
          const inp = $('#input');
          if (inp) {
            const sep = inp.value && !inp.value.endsWith(' ') ? ' ' : '';
            inp.value += sep + finalTxt;
            autoGrow();
          }
        }
      };
      speechRecognition.onerror = (e) => {
        isRecordingVoice = false;
        if (btn) btn.classList.remove('recording');
        toast('Sesli dikte: ' + (e.error || 'mikrofon erişimi yok'), 'err');
      };
      speechRecognition.onend = () => {
        isRecordingVoice = false;
        if (btn) btn.classList.remove('recording');
      };
      speechRecognition.start();
    } catch (err) {
      isRecordingVoice = false;
      if (btn) btn.classList.remove('recording');
      toast('Mikrofon başlatılamadı: ' + ((err && err.message) || err), 'err');
    }
  }

  let btwLastQuestion = '';
  let btwLastAnswer = '';
  function openBtwDrawer(initialQuery = '') {
    const dr = $('#btwDrawer');
    const pill = $('#btwPill');
    if (dr) {
      dr.hidden = false;
      if (window.RemonaMotion) window.RemonaMotion.replay(dr, 'anim-in', 260);
    }
    if (pill) pill.hidden = true;
    const inp = $('#btwInput');
    if (inp) {
      if (initialQuery) inp.value = initialQuery;
      inp.focus();
    }
  }
  function closeBtwDrawer() {
    const dr = $('#btwDrawer');
    if (dr) dr.hidden = true;
  }
  function minimizeBtwDrawer() {
    const dr = $('#btwDrawer');
    const pill = $('#btwPill');
    if (dr) dr.hidden = true;
    if (pill) pill.hidden = false;
  }
  function openArchitectureTree() {
    if (window.RemonaSideDock) {
      window.RemonaSideDock.openArtifact({
        path: 'artifacts/agent-architecture.html',
        name: 'Ajan Mimarisi & Akış Ağacı',
        isHtml: true,
      });
      toast('Ajan mimarisi akış ağacı açıldı', 'ok');
    }
  }
  async function askBtwQuestion(q) {
    const query = String(q || '').trim();
    if (!query) return;
    const ansBox = $('#btwAnswer');
    const ansBody = $('#btwAnswerBody');
    const askBtn = $('#btwAskBtn');
    if (askBtn) askBtn.disabled = true;
    if (ansBox) ansBox.hidden = false;
    if (ansBody) ansBody.innerHTML = '<span class="spinner"></span> <em>Yanıt hazırlanıyor…</em>';
    btwLastQuestion = query;
    try {
      const p = activeProvider();
      if (!p) throw new Error('Etkin model sağlayıcısı bulunamadı (Ayarlar → Model ayarları)');
      const model = pickModel();
      const messages = [
        { role: 'system', content: 'You are a concise programming assistant answering a quick side question without conversational overhead. Use markdown formatting.' },
        { role: 'user', content: query },
      ];
      const res = await pFetch(p, '/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages,
          stream: false,
        }),
      }, 30000);
      if (!res.ok) throw new Error(httpErrorText(res.status, await res.text()));
      const j = await res.json().catch(() => null);
      const text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      if (!text) throw new Error('Modelden yanıt metni alınamadı.');
      btwLastAnswer = text;
      if (ansBody) ansBody.innerHTML = md(text);
    } catch (err) {
      btwLastAnswer = '';
      if (ansBody) ansBody.innerHTML = `<span class="danger-fg">Hata: ${esc((err && err.message) || String(err))}</span>`;
    } finally {
      if (askBtn) askBtn.disabled = false;
    }
  }
  function btwSendToChat() {
    if (!btwLastQuestion && !btwLastAnswer) return;
    closeBtwDrawer();
    const c = activeChat();
    if (c) {
      const q = btwLastQuestion;
      const a = btwLastAnswer;
      const uMsg = newMsg('user', q);
      c.messages.push(uMsg);
      const aMsg = newMsg('assistant', a);
      appendPart(aMsg, 'text', a);
      c.messages.push(aMsg);
      c.updatedAt = Date.now();
      saveDebounced();
      renderChat();
      scrollChatToBottom();
      toast('Soru ve yanıt sohbete eklendi.', 'ok');
    }
  }
  function btwCopyAnswer() {
    if (btwLastAnswer) {
      copyText(btwLastAnswer);
      toast('Yanıt panoya kopyalandı.', 'ok');
    }
  }

  function wireBtwDrawer() {
    const askBtn = $('#btwAskBtn');
    const inp = $('#btwInput');
    const closeBtn = $('#btwClose');
    const minBtn = $('#btwMinimize');
    const pill = $('#btwPill');
    const sendBtn = $('#btwSendToChat');
    const copyBtn = $('#btwCopyAnswer');
    const voiceBtn = $('#btnVoice');

    if (askBtn && inp) {
      askBtn.onclick = () => askBtwQuestion(inp.value);
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          askBtwQuestion(inp.value);
        }
      });
    }
    if (closeBtn) closeBtn.onclick = closeBtwDrawer;
    if (minBtn) minBtn.onclick = minimizeBtwDrawer;
    if (pill) pill.onclick = () => openBtwDrawer();
    if (sendBtn) sendBtn.onclick = btwSendToChat;
    if (copyBtn) copyBtn.onclick = btwCopyAnswer;
    if (voiceBtn) voiceBtn.onclick = toggleVoice;
  }

  // ─────────────────────────── komut paleti eylemleri ───────────────────────────
  //
  // Palet, görünür buton eklemeden tüm gücü tek arama kutusuna taşır:
  // sohbetler, modeller, izin modları, efor, egress, token hasadı, paneller.

  // ── "bu noktaya sıfırla" + YİNELE (ajan döngüsü revert/clear karşılığı) ──────
  //
  // Geri alma artık YIKICI DEĞİL. Kesilen iletiler çöpe atılmaz, `chat.revert`
  // içinde saklanır ve şeritten (ya da Ctrl+Alt+Y) geri getirilir; dosyalar da
  // ana süreçte aynı anlayışla saklanır (providers/revert.js `redo/` kaydı).
  // Yeni bir istem gönderildiğinde geri alma KESİNLEŞİR (ajan döngüsü commit()) ve
  // yineleme imkânı düşer.
  //
  // Sınır (`cutIdx`) bir ASİSTAN yanıtıdır: o koşunun işi korunur, sonrası geri
  // alınır — ajan döngüsü plan() kuralının eşi.

  // usageLog mesajlardan TÜRETİLİR (bayat kopya tutulmaz): kırpma ve yineleme
  // sonrası aynı sözleşme geçerli olsun diye tek yerde yazılır.
  function syncUsageLog(chat) {
    if (!Array.isArray(chat.usageLog)) return;
    chat.usageLog = chat.messages.map((m) => m && m.meta && m.meta.usage).filter(Boolean);
  }

  // Korumalı dosya notu: şerit ve önizleme aynı metni kullanır (i18n anahtarı
  // tek yerde dursun diye ayrı sabit — şablon içi `${…}` dinamiği kataloğa
  // girmez, kullanıcıya GÖRÜNEN parça sabite ayrılır).
  const REVERT_KEPT_TEXT = 'dosya korundu (çakışma/ikili)';

  function revertStripSig(chat) {
    const r = chat && chat.revert;
    if (!r) return '';
    return [r.cutIdx, r.at, r.removedCount, (r.files || []).length, r.canRedo ? 1 : 0, (r.skipped || []).length].join(':');
  }

  // revertStripHTML — kesme noktasında DURAN ve kalıcı olan şerit (ajan döngüsü
  // "N messages reverted" şeridinin eşi). Kaybolan bir toast yerine neyin geri
  // alındığını, hangi dosyaların yazıldığını ve geri dönüş yolunu gösterir.
  function revertStripHTML(chat) {
    const r = chat && chat.revert;
    if (!r || !Number.isFinite(Number(r.cutIdx))) return '';
    const nMsg = Number(r.removedCount) || 0;
    const files = Array.isArray(r.files) ? r.files : [];
    const kept = Array.isArray(r.skipped) ? r.skipped : [];
    const shown = files.slice(0, 6);
    const more = files.length - shown.length;
    const title = [
      nMsg ? `${nMsg} ileti geri alındı` : 'Konuşma geri alındı',
      files.length ? `${files.length} dosya geri yüklendi` : 'dosya değişmedi',
    ].join(' · ');
    const chips = files.length
      ? `<div class="rv-files">${shown.map((f) => `<span class="rv-file" title="${esc(f)}">${esc(f)}</span>`).join('')}${more > 0 ? `<span class="rv-file rv-file-more">+${more}</span>` : ''}</div>`
      : '';
    const redoBtn = r.canRedo
      ? `<button class="rv-btn" data-revert-redo="1" type="button" title="Geri almayı geri getir (Ctrl+Alt+Y) — iletiler ve dosyalar eski hâline döner">${ICON('redo', 13)} Yinele</button>`
      : '';
    return `
      <div class="rv-strip" data-revert-strip role="status">
        <span class="rv-ico">${ICON('undo', 14)}</span>
        <div class="rv-main" dir="auto">
          <div class="rv-title">${title}</div>
          ${chips}
          ${kept.length ? `<div class="rv-note">${kept.length} ${REVERT_KEPT_TEXT}</div>` : ''}
        </div>
        ${redoBtn}
        <button class="icon-btn rv-x" data-revert-keep="1" type="button" title="Şeridi kapat — geri alma kalıcı olur" aria-label="Şeridi kapat">${ICON('x', 14)}</button>
      </div>`;
  }

  // ── B10: geri alma önizlemesi ─────────────────────────────────────────────
  //
  // Önizleme verisi ana süreçte üretilir (providers/revert-preview.js) ve AYNI
  // `/v1/agent/revert` ucundan `preview:<turnId>` kimliğiyle okunur — ayrı uç
  // açmak geçit sözleşmesini (dondurulmuş) değiştirirdi. Plan yalnız şunu
  // söyler: hangi dosya güvenli, hangisi çakışmış, hangisi ikili/eksik ve
  // hangi dış eylem geri alınamaz. Uygulama `apply:<turnId>?files=…` ile
  // kullanıcının AÇIKÇA işaretlediği korumalı dosyaları taşır.
  async function fetchRevertPreview(provider, chat, snap) {
    const res = await pFetch(provider, '/v1/agent/revert', {
      method: 'POST',
      body: JSON.stringify({
        workspace: chat.workspace,
        chat_id: chat.id,
        snapshot_id: 'preview:' + snap,
      }),
    }, 20000);
    const j = await res.json().catch(() => null);
    if (!res.ok || !j || j.ok !== true || !j.restored || j.restored.preview !== true) {
      throw new Error(String((j && j.error && j.error.message) || ('HTTP ' + res.status)));
    }
    return j.restored;
  }

  // revertPreviewHTML — planı diyaloğa çevirir. SAF fonksiyon (yalnız esc):
  // kaynaktan çıkarılıp testte çalıştırılabilir (revert-check deseni).
  // Etiketler AYRI sabitlerde: i18n çıkarıcısı şablon dizesinin `${…}` içindeki
  // metni göremez; sabit literal taranır ve İngilizce sözlüğe girebilir.
  const RV_PREVIEW_TEXT = {
    safeTitle: 'Güvenli dosyalar',
    conflictTitle: 'Çakışma',
    binaryTitle: 'İkili dosya',
    missingTitle: 'Eksik dosya',
    externalTitle: 'Geri alınamaz dış eylemler',
    tagRestore: 'eski hâline döner',
    tagDelete: 'Silinir',
    tagConflict: 'korunur — kullanıcı değişikliği',
    tagBinary: 'Dokunulmaz',
    tagMissing: 'yeniden oluşturulmaz',
    tagExternal: 'geri alınamaz',
    empty: 'Geri alınacak dosya değişikliği yok.',
    externalHint: 'Bu eylemler geri alınamaz; liste yalnız bilgi içindir.',
    apply: 'Seçilenleri geri al',
    title: 'Geri almayı önizle',
    footNote: 'Güvenli dosyalar her zaman geri alınır; çakışma ve ikili dosyalar yalnız işaretlerseniz yazılır.',
  };
  const RV_EXT_KIND = {
    install: 'Kurulum',
    network: 'Ağ çağrısı',
    process: 'Süreç',
    outside: 'Çalışma alanı dışı',
    mcp: 'MCP çağrısı',
    ui: 'Arayüz eylemi',
    media: 'Medya üretimi',
  };

  function revertPreviewHTML(plan) {
    if (!plan || typeof plan !== 'object' || !Array.isArray(plan.files)) return '';
    const T = RV_PREVIEW_TEXT;
    const files = plan.files;
    const external = Array.isArray(plan.external) ? plan.external : [];
    const byStatus = (st) => files.filter((f) => f.status === st);
    const safe = files.filter((f) => f.safe);
    const conflicts = byStatus('conflict');
    const binaries = byStatus('binary');
    const missing = byStatus('missing');
    const diffHTML = (f) => {
      const rows = Array.isArray(f.diff) ? f.diff.slice(0, 8) : [];
      if (!rows.length) return '';
      return `<div class="rvp-diff">${rows.map((r) => `<div class="rvp-dline ${r.op === '+' ? 'plus' : r.op === '-' ? 'minus' : r.op === '…' ? 'skip' : 'same'}" dir="auto"><span class="rvp-dop">${esc(r.op)}</span>${esc(r.text)}</div>`).join('')}</div>`;
    };
    // Sınıf adı sağlayıcıdan gelen bir dizgedir: bilinen küme dışına ÇIKMAZ
    // (öznitelik enjeksiyonu değil ama sınıf adı da doğrulanmalı).
    const statusClass = (f) => (['clean', 'conflict', 'binary', 'missing', 'created', 'deleted'].includes(f.status) ? f.status : 'clean');
    const checkRow = (f, tag) => `
      <label class="rvp-row rvp-${statusClass(f)}">
        <input type="checkbox" data-rvp-file="${esc(f.path)}" />
        <span class="rvp-main" dir="auto"><span class="rvp-path">${esc(f.path)}</span><span class="rvp-tag">${tag}</span></span>
      </label>${f.status === 'conflict' ? diffHTML(f) : ''}`;
    const safeRow = (f) => `<div class="rvp-row rvp-${statusClass(f)}"><span class="rvp-main" dir="auto"><span class="rvp-path">${esc(f.path)}</span><span class="rvp-tag">${f.action === 'delete' ? T.tagDelete : T.tagRestore}</span></span></div>`;
    const extRow = (a) => {
      const kind = RV_EXT_KIND[a.kind] || '';
      return `<div class="rvp-row rvp-external"><span class="rvp-main" dir="auto"><span class="rvp-path">${esc(a.detail || a.tool || '')}</span><span class="rvp-tag">${esc(kind)} · ${T.tagExternal}</span></span></div>`;
    };
    const section = (title, body, cls) => (body ? `<div class="rvp-sec ${cls || ''}"><div class="rvp-h">${title}</div>${body}</div>` : '');
    const total = files.length;
    const lead = total
      ? `<div class="rvp-lead">${total} dosya · ${safe.length} güvenli · ${conflicts.length} çakışma · ${binaries.length} ikili</div>`
      : `<div class="rvp-empty">${T.empty}</div>`;
    const safeBody = safe.map(safeRow).join('');
    const conflictBody = conflicts.map((f) => checkRow(f, T.tagConflict)).join('');
    const binaryBody = binaries.map((f) => checkRow(f, T.tagBinary)).join('');
    const missingBody = missing.map((f) => checkRow(f, T.tagMissing)).join('');
    const externalBody = external.length
      ? external.slice(0, 8).map(extRow).join('') + `<div class="rvp-hint">${T.externalHint}</div>`
      : '';
    return [
      lead,
      section(T.safeTitle, safeBody, 'rvp-safe'),
      section(T.conflictTitle, conflictBody, 'rvp-conflict'),
      section(T.binaryTitle, binaryBody, 'rvp-binary'),
      section(T.missingTitle, missingBody, 'rvp-missing'),
      section(T.externalTitle, externalBody, 'rvp-external'),
    ].join('');
  }

  let revertPreviewBound = false;
  function bindRevertPreview() {
    const mask = $('#modalRevertPreview');
    if (!mask || revertPreviewBound) return;
    revertPreviewBound = true;
    mask.addEventListener('click', (e) => {
      if (e.target.closest('[data-rvp-cancel]')) { closeRevertPreview(); return; }
      if (e.target.closest('[data-rvp-apply]')) {
        const files = $$('[data-rvp-file]:checked', mask).map((el) => el.dataset.rvpFile);
        const plan = mask.__plan;
        const chat = mask.__chat;
        const idx = Number(mask.__idx);
        const opts = mask.__opts || {};
        closeRevertPreview();
        if (chat) applyRevert(chat, idx, { ...opts, confirmed: true, plan, files });
      }
    });
  }

  // openRevertPreview — plan listesini + dosya başına seçimi gösterir.
  // Varsayılan: yalnız güvenli dosyalar; çakışma/ikili/eksik dosyalar
  // işaretlenmedikçe uygulanmaz (kullanıcı satırı korunur).
  function openRevertPreview(chat, idx, plan, opts = {}) {
    let mask = $('#modalRevertPreview');
    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'modalRevertPreview';
      mask.className = 'modal-mask hidden revert-preview';
      mask.innerHTML = `
        <div class="modal wide rvp-modal" role="dialog" aria-modal="true" aria-labelledby="rvpTitle">
          <div class="modal-head"><h2 id="rvpTitle">Geri almayı önizle</h2>
            <button class="icon-btn modal-close" data-rvp-cancel type="button" title="Kapat" aria-label="Kapat">${ICON('x', 15)}</button>
          </div>
          <div class="modal-body" id="rvpBody"></div>
          <div class="modal-foot">
            <span class="rvp-foot-note">Güvenli dosyalar her zaman geri alınır; çakışma ve ikili dosyalar yalnız işaretlerseniz yazılır.</span>
            <button class="btn-ghost" data-rvp-cancel type="button">Vazgeç</button>
            <button class="btn-primary" data-rvp-apply type="button">Seçilenleri geri al</button>
          </div>
        </div>`;
      document.body.appendChild(mask);
      bindRevertPreview();
    }
    mask.__plan = plan;
    mask.__chat = chat;
    mask.__idx = idx;
    mask.__opts = opts;
    $('#rvpBody').innerHTML = revertPreviewHTML(plan);
    mask.classList.remove('hidden');
    enterModal(mask);
  }

  function closeRevertPreview() {
    const mask = $('#modalRevertPreview');
    if (!mask || mask.classList.contains('hidden')) return;
    mask.classList.add('hidden');
    mask.__plan = null;
    mask.__chat = null;
    exitModal(mask);
  }

  // applyRevert — "bu noktaya sıfırla". Dosyalar ana süreçte geri yazılır,
  // konuşma burada kesilir. `conversationOnly`: dosyalara DOKUNMA (ajan döngüsü
  // `files:false` — yalnız konuşmayı geri sar). B10: ilk tık ÖNİZLEME açar;
  // `opts.confirmed` + `opts.files` diyalogdan gelir.
  async function applyRevert(chat, idx, opts = {}) {
    if (!chat) return false;
    if (isChatBusy(chat.id)) { toast('Koşu sürerken sıfırlanamaz — önce durdurun', 'err'); return false; }
    // Şerit dururken iki durum var:
    //  · AYNI sınıra tıklamak → zaten oradayız; sessiz yeniden koşu yapılmaz,
    //    yoksa saklanan iletiler (chat.revert.removed) boş bir dilimle ezilirdi.
    //  · DAHA ESKİ bir sınıra inmek → önce YİNELE. Aksi hâlde yeni yineleme
    //    kaydı "geri alınmış" dosya durumunu yakalar ve Yinele yarım kalırdı
    //    (ajan döngüsü stage() de ORİJİNAL ağacı yeniden kullanır — aynı sonuç).
    const prev = chat.revert;
    if (prev) {
      if (Number(prev.cutIdx) <= idx) {
        toast('Bu noktada zaten duruyorsunuz — şeritten "Yinele" ile geri getirebilirsiniz');
        return false;
      }
      if (!(await applyRedo(chat))) return false;
    }
    const msg = chat.messages[idx];
    if (!msg || msg.role !== 'assistant') return false;
    const snap = msg.meta && msg.meta.agent && msg.meta.agent.snapshot_id;
    if (!snap) return false;
    const provider = providerOf(chat);
    if (!provider || !chat.workspace) { toast('Sıfırlama için bağlantı/çalışma alanı gerekli', 'err'); return false; }
    const conversationOnly = opts.conversationOnly === true;
    // B10 — önce önizleme. Dosyalara dokunmayan mod (conversationOnly) için
    // liste anlamsızdır; doğrudan uygulanır.
    if (!opts.confirmed && !conversationOnly) {
      try {
        const plan = await fetchRevertPreview(provider, chat, snap);
        openRevertPreview(chat, idx, plan, opts);
        return true;
      } catch (err) {
        toast('Geri alma önizlemesi alınamadı: ' + String((err && err.message) || err), 'err');
        return false;
      }
    }
    // Seçim kimliğe gömülür: geçit gövdesi yalnız workspace/chat_id/
    // snapshot_id/conversation_only taşır (dondurulmuş sözleşme).
    const selected = Array.isArray(opts.files) ? opts.files.filter(Boolean) : [];
    const snapshotId = selected.length
      ? 'apply:' + snap + '?files=' + encodeURIComponent(selected.join('\n'))
      : snap;
    try {
      const res = await pFetch(provider, '/v1/agent/revert', {
        method: 'POST',
        body: JSON.stringify({
          workspace: chat.workspace,
          chat_id: chat.id,
          snapshot_id: snapshotId,
          conversation_only: conversationOnly,
        }),
      }, 20000);
      const j = await res.json().catch(() => null);
      if (!res.ok || !j || j.ok !== true) {
        throw new Error(String((j && j.error && j.error.message) || ('HTTP ' + res.status)));
      }
      // Kesilenler SAKLANIR: yineleme bunları yerine koyar. Sohbet dizisi ajan
      // bağlamının KENDİSİ olduğu için kayıt yalnız burada budanır.
      const removed = chat.messages.slice(idx + 1);
      chat.messages.length = idx + 1;
      syncUsageLog(chat);
      const files = Array.isArray(j.restored) ? j.restored : [];
      // Korunan dosyalar: geçit `skipped` alanını taşımaz (dondurulmuş), bu
      // yüzden önizleme planından yeniden kurulur. Şerit "N dosya korundu"
      // notunu buradan yazar — kullanıcı satırının silinmediğini GÖRÜR.
      const appliedSet = new Set(files);
      const skipped = opts.plan && Array.isArray(opts.plan.files)
        ? opts.plan.files.filter((f) => !f.safe && !appliedSet.has(f.path)).map((f) => ({ path: f.path, status: f.status }))
        : (Array.isArray(j.skipped) ? j.skipped : []);
      // Korumalı dosya da bir SONUÇTUR: hiç dosya/ileti değişmese bile şerit
      // "N dosya korundu" der ve Yinele düğmesi kaybolmaz (kayıtlar silindi).
      const changed = removed.length > 0 || files.length > 0 || skipped.length > 0;
      if (changed) {
        chat.revert = {
          snapshotId: snap,
          cutIdx: idx,
          at: Date.now(),
          removedCount: removed.length,
          files,
          skipped,
          conversationOnly,
          // Yineleme kaydı tam olarak "silinecek sonraki kayıt vardı" hâlinde
          // yazılır (providers/revert.js) → düğme de aynı ölçüte bağlanır.
          canRedo: Number(j.deletedSnapshots) > 0,
          removed,
        };
      }
      chat.updatedAt = Date.now();
      saveDebounced();
      renderChatList();
      renderChat({ jump: true });
      const bits = [];
      if (removed.length) bits.push(`${removed.length} ileti geri alındı`);
      if (files.length) bits.push(`${files.length} dosya geri yüklendi`);
      if (skipped.length) bits.push(`${skipped.length} ${REVERT_KEPT_TEXT}`);
      if (!bits.length) bits.push('Geri alınacak değişiklik yoktu');
      toast(bits.join(' · ') + (chat.revert && chat.revert.canRedo ? ' — Yinele ile geri getirilebilir' : ''), 'ok');
      return true;
    } catch (err) {
      toast('Sıfırlanamadı: ' + String((err && err.message) || err), 'err');
      return false;
    }
  }

  // applyRedo — geri almayı geri alır (ajan döngüsü clear()): iletiler, dosyalar ve
  // silinen kayıt zinciri birlikte yerine döner. Dosya yanı sunucuda yoksa
  // (ör. başka istemci kaydı tükettiyse) hata gösterilir ve şerit KALIR —
  // kullanıcı "geri geldi" sanmaz.
  async function applyRedo(chat) {
    const r = chat && chat.revert;
    if (!r) { toast('Yinelenecek bir geri alma yok', 'err'); return false; }
    if (isChatBusy(chat.id)) { toast('Koşu sürerken yinelenemez — önce durdurun', 'err'); return false; }
    const provider = providerOf(chat);
    if (!provider || !chat.workspace) { toast('Yineleme için bağlantı/çalışma alanı gerekli', 'err'); return false; }
    try {
      const res = await pFetch(provider, '/v1/agent/revert', {
        method: 'POST',
        body: JSON.stringify({ workspace: chat.workspace, chat_id: chat.id, snapshot_id: 'redo:' + r.snapshotId }),
      }, 20000);
      const j = await res.json().catch(() => null);
      if (!res.ok || !j || j.ok !== true) {
        throw new Error(String((j && j.error && j.error.message) || ('HTTP ' + res.status)));
      }
      chat.messages.splice(r.cutIdx + 1, 0, ...(Array.isArray(r.removed) ? r.removed : []));
      syncUsageLog(chat);
      delete chat.revert;
      chat.updatedAt = Date.now();
      saveDebounced();
      renderChatList();
      renderChat({ jump: true });
      toast('Geri alma geri getirildi — iletiler ve dosyalar eski hâlinde', 'ok');
      return true;
    } catch (err) {
      toast('Yinelenemedi: ' + String((err && err.message) || err), 'err');
      return false;
    }
  }

  // dropRevert — geri almayı kesinleştirir (ajan döngüsü commit()): şerit kalkar,
  // yineleme imkânı düşer. Yeni istem göndermek de bunu kendiliğinden yapar.
  function dropRevert(chat) {
    const c = chat || activeChat();
    if (!c || !c.revert) return false;
    delete c.revert;
    c.updatedAt = Date.now();
    saveDebounced();
    renderChat({ jump: true });
    return true;
  }

  // undoLast / redoLast — palet ve klavye girişleri (ajan döngüsü undo/redo).
  // undoLast, şerit duruyorsa bir adım DAHA geri gider (ajan döngüsü: sınır eskiden
  // yeniye kayar); yoksa dosya değiştiren son yanıtı sınır alır.
  function undoLast() {
    const c = activeChat();
    if (!c) { toast('Sıfırlanacak bir sohbet yok', 'err'); return false; }
    let from = c.messages.length - 1;
    if (c.revert) from = Math.min(from, Number(c.revert.cutIdx) - 1);
    for (let i = from; i >= 0; i--) {
      const m = c.messages[i];
      if (m && m.role === 'assistant' && m.meta && m.meta.agent && m.meta.agent.snapshot_id) {
        applyRevert(c, i);
        return true;
      }
    }
    toast('Sıfırlanacak koşu yok — dosya değiştiren bir yanıt bulunamadı', 'err');
    return false;
  }

  function redoLast() {
    const c = activeChat();
    if (!c) return false;
    if (!c.revert) { toast('Yinelenecek bir geri alma yok', 'err'); return false; }
    applyRedo(c);
    return true;
  }

  function paletteActions() {
    const acts = [];
    const c = activeChat();
    const v = viewOf(); // taslakta da model/efor/izin ayarlanabilir
    const push = (id, title, hint, icon, run, keywords) => acts.push({ id, title, hint, icon, run, keywords });

    push('new-chat', 'Yeni sohbet', 'Sohbet ekranı', 'chat', () => startDraft('chat'), 'sohbet yeni');
    push('new-coder', 'Yeni coder görevi', 'Coder ekranı', 'bolt', () => startDraft('agent'), 'coder görev');
    push('workspace-pick', 'Çalışma alanı seç…', 'kayıtlı alanlar + proje kökleri', 'folder', () => chooseWorkspaceFlow(), 'çalışma alanı workspace klasör proje');
    push('keys', 'Klavye kısayolları', 'aranabilir yardım', 'command', () => openKeysModal(), 'kısayol klavye yardım shortcut');
    // Geri al / yinele (ajan döngüsü /undo · /redo eşi): aynı eylem dört yoldan
    // erişilir — şerit, ileti düğmesi, palet, kısayol. Palet girişi sohbette
    // düğme ARAMAYI gerektirmez; sınır kendiliğinden son koşudan seçilir.
    const rc = activeChat();
    push('revert-undo', 'Geri al: son turu sıfırla', rc && rc.revert ? 'Bir adım daha geri git (Ctrl+Alt+Z)' : 'Dosyaları ve iletileri geri al (Ctrl+Alt+Z)', 'undo', () => undoLast(), 'geri al sıfırla revert undo');
    if (rc && rc.revert) {
      push('revert-redo', 'Yinele: geri almayı geri getir', 'İletiler ve dosyalar eski hâline döner (Ctrl+Alt+Y)', 'redo', () => redoLast(), 'yinele redo geri getir ileri al');
      push('revert-keep', 'Geri almayı kesinleştir', 'Yineleme imkânını kapat (gerçek istem gönderince kendiliğinden olur)', 'check', () => dropRevert(), 'kesinleştir commit onayla kalıcı');
    }

    // Antigravity paritesi slash komutları
    function setComposerTemplate(prefix, template) {
      const inp = $('#input');
      if (!inp) return;
      inp.value = template;
      autoGrow();
      scheduleCtxUsage();
      setTimeout(() => {
        inp.focus();
        inp.selectionStart = inp.selectionEnd = inp.value.length;
      }, 40);
    }

    push('slash-refactor', '/refactor', 'Kodu refactor et ve temizle', 'sparkle', () => {
      setComposerTemplate('/refactor', 'Lütfen şu kod/dosyayı daha modüler, temiz ve performanslı hale getir:\n\n');
    }, 'refactor temizle duzenle kod moduler');
    push('slash-test', '/test', 'Birim test senaryoları yaz', 'bolt', () => {
      setComposerTemplate('/test', 'Bu dosya veya fonksiyonlar için kapsamlı birim testler ve sınır durum testleri yaz:\n\n');
    }, 'test birim spec jest vitest pytest mocha');
    push('slash-fix', '/fix', 'Terminal veya projedeki hatayı onar', 'tool', () => {
      setComposerTemplate('/fix', 'Terminaldeki veya derlemedeki son hatayı analiz et ve kök nedenini düzelterek açıkla:\n\n');
    }, 'fix onar tamir hata bug error exception');
    push('slash-explain', '/explain', 'Kodu veya mimariyi adım adım açıkla', 'chat', () => {
      setComposerTemplate('/explain', 'Lütfen şu dosyanın/kodun mimarisini, veri akışını ve önemli kararlarını adım adım açıkla:\n\n');
    }, 'explain acikla anlat ogren mantik');
    push('slash-doc', '/doc', 'Dokümantasyon ve JSDoc ekle', 'file', () => {
      setComposerTemplate('/doc', 'Bu kod tabanı için eksik dokümantasyonları, tip açıklamalarını (JSDoc/Docstring) ve kullanım örneklerini hazırla:\n\n');
    }, 'doc dokuman javadoc jsdoc aciklama readme');
    push('slash-review', '/review', 'Güvenlik ve temiz kod incelemesi yap', 'shield-check', () => {
      setComposerTemplate('/review', 'Mevcut değişiklikleri veya belirtilen dosyayı güvenlik riskleri, performans darboğazları ve temiz kod açısından incele:\n\n');
    }, 'review inceleme audit guvenlik security clean');

    push('slash-learn', '/learn', 'Çalışma alanı hafızası ve bellek notlarını yönet', 'brain', () => {
      openSettings('bellek');
    }, 'learn bellek memory hafıza kural');
    push('slash-goal', '/goal', 'Özerk hedef döngüsü: sonuca varana dek devam et', 'target', () => {
      startGoalMode();
    }, 'goal hedef özerk autonomous gorev');
    push('slash-boost', '/boost', 'Düşünme eforunu maksimuma çıkar (Max Reasoning)', 'flame', () => {
      triggerBoostMode();
    }, 'boost yuksek efor reasoning akil');
    push('slash-compact', '/compact', 'Bağlam geçmişini özetle ve sıkıştır', 'wrap', async () => {
      await triggerCompaction();
    }, 'compact baglam kucult ozet context');
    push('slash-diff', '/diff', 'Git paneli ve değişiklik farklarını aç', 'branch', () => {
      if (window.RemonaSideDock) window.RemonaSideDock.enter('git');
    }, 'diff git fark commit sahne');
    push('slash-voice', '/voice', 'Sesli dikteyi aç/kapat (Ctrl+Shift+M)', 'mic', () => {
      toggleVoice();
    }, 'voice sesli dikte mikrofon mic konus');
    push('slash-btw', '/btw', 'Hızlı yan soru çekmecesini aç', 'sparkle', () => {
      openBtwDrawer();
    }, 'btw yan soru quick ask soru');
    push('slash-tree', '/tree', 'Ajan yaşam döngüsü ve yürütme mimarisi ağacını aç', 'nodes', () => {
      openArchitectureTree();
    }, 'tree flow sema agac mimari lifecycle arch diagram');
    push('terminal', 'Terminal: aç/kapat', 'bu sohbetin kabuğu — proje klasöründe', 'terminal', () => {
      if (window.RemonaTerminal) {
        const open = window.RemonaTerminal.toggle();
        const btn = $('#btnTerm');
        if (btn) {
          btn.setAttribute('aria-pressed', open ? 'true' : 'false');
          btn.classList.toggle('on', open);
        }
      }
    }, 'terminal kabuk shell komut konsol cmd powershell');
    // Kenar çubuğundaki iki bağlantı (Automations · Plugin Marketplace) aynı
    // eylemlere paletten de erişilsin — buton aramak gerekmesin.
    push('automations', 'Automations: zamanlanmış görevler', 'Ayarlar → Görevler', 'clock',
      () => openSettings('gorevler'), 'otomasyon zamanlanmış görev automations cron takvim');
    push('plugins', 'Plugin Marketplace: eklentiler', 'Ayarlar → Eklentiler (çalışma alanı eklenti kodu)', 'plug',
      () => openSettings('eklentiler'), 'eklenti plugin marketplace uzantı addon extension');
    push('proj-new', 'Yeni proje', 'ad + kaynak klasörler', 'plus', () => {
      state.config.activeScreen = 'agent';
      persist();
      renderChatList();
      updateScreenUI();
      openProjectEditor(null);
    }, 'proje klasör yeni grup');
    // Hızlı yol: tek klasör seç, o klasör proje olsun (diyaloğu atlar).
    push('proj-new-folder', 'Yeni proje (klasör seç)', 'seçilen klasör proje olur', 'folder', async () => {
      const p = await createProjectFromFolder();
      if (p) { state.config.activeScreen = 'agent'; persist(); renderChatList(); updateScreenUI(); }
    }, 'proje klasör hızlı yeni grup');
    for (const p of sortedProjects()) {
      push('proj-' + p.id, 'Proje: ' + p.name, projectChatCount(p.id) + ' görev', 'folder', () => {
        // Projeyi seç: coder ekranı açılır, yeni görevler bu projeye düşer.
        state.activeProjectId = p.id;
        p.collapsed = false;
        state.config.activeScreen = 'agent';
        saveDebounced(); renderChatList(); updateScreenUI();
      }, 'proje klasör grup ' + p.name);
      push('proj-new-' + p.id, 'Yeni coder görevi: ' + p.name, 'bu projede aç', 'plus', () => {
        state.activeProjectId = p.id;
        p.collapsed = false;
        startDraft('agent');
      }, 'proje görev yeni coder ' + p.name);
      // Zamanlanmış görev de projeye bağlanabilir: panel açılmadan, bu projeye
      // bağlı hazır biçimde görev formu açılır (görünür buton eklemeden erişim).
      const tn = (state.config.automations || []).filter((t) => t.projectId === p.id).length;
      push('task-new-' + p.id, 'Zamanlanmış görev: ' + p.name,
        tn ? tn + ' görev · yeni görev kur' : 'bu projeye bağlı yeni görev kur', 'clock',
        () => openTaskModal(null, p.id), 'görev otomasyon zamanlanmış proje ' + p.name);
    }

    for (const ch of sortedChats().filter((x) => !x.archived).slice(0, 30)) {
      const pn = projectName(ch.projectId);
      push('chat-' + ch.id, (ch.pinned ? '★ ' : '') + (ch.title || 'Yeni sohbet'),
        (ch.mode === 'agent' ? 'Coder' : 'Sohbet') + (pn ? ' · ' + pn : ''),
        ch.mode === 'agent' ? 'bolt' : 'chat',
        () => selectChat(ch.id), 'sohbet aç geçiş ' + (pn || ''));
    }

    if (v) {
      for (const mm of state.models) {
        push('model-' + mm.id, 'Model: ' + (mm.name || mm.id), pickModel() === mm.id ? 'şu an' : '', 'gear',
          () => { setModel(mm.id, { applyActive: true }); persist(); renderChat(); }, 'model glm ' + mm.id);
      }
      if (v.mode === 'agent') {
        for (const [k, pv] of Object.entries(PERM_MODES)) {
          push('perm-' + k, 'İzin modu: ' + pv.label, permOf(v) === k ? 'şu an' : pv.hint, pv.icon,
            () => setPermMode(v, k), 'izin modu plan build full');
        }
      }
      // Efor: çiple AYNI yazma yolu (setEffort) — paletten seçmek çipten
      // seçmekle aynı sonucu verir. Seviyeler model meta'sından gelir (sabit
      // liste yok); model efor bildirmiyorsa bölüm hiç açılmaz.
      const ladder = effortLadder(effortMetaFor(pickModel()));
      for (const k of [''].concat(ladder)) {
        const lbl = effortLabel(k);
        push('eff-' + (k || 'def'), 'Efor: ' + lbl, pickEffort(v) === k ? 'şu an' : 'düşünme eforu', 'brain',
          () => setEffort(k), 'efor reasoning düşünme');
      }
    }

    if (c) {
      push('ch-rename', 'Sohbeti yeniden adlandır', '', 'edit', async () => {
        const name = await ask({ title: 'Sohbeti yeniden adlandır', text: '', value: c.title || '', okLabel: 'Kaydet' });
        if (name !== null && name !== undefined) {
          c.title = String(name).trim() || c.title;
          c.titleAuto = false; // elle verilen ad: yapay zekâ başlığı onu ezmez
          persist(); renderChatList(); renderChat();
        }
      }, 'yeniden adlandır isim');
      push('ch-pin', c.pinned ? 'Pini kaldır' : 'Sohbeti pinle', '', 'pin',
        () => { c.pinned = !c.pinned; persist(); renderChatList(); }, 'pin sabitle');
      push('ch-archive', c.archived ? 'Arşivden çıkar' : 'Sohbeti arşivle', '', 'archive',
        () => { c.archived = !c.archived; persist(); renderChatList(); renderChat(); }, 'arşiv gizle');
      push('ch-move', 'Projeye taşı…', projectName(c.projectId) || 'projesiz', 'folder',
        () => moveToProjectFlow(c), 'proje klasör taşı grup');
      push('ch-md', 'Markdown olarak indir', 'aktif sohbet', 'download', () => exportChatMd(c), 'markdown dışa aktar indir');
    }

    push('imagegen-toggle', 'Görsel üretimi: ' + (state.config.imageGen ? 'kapat' : 'aç'),
      state.config.imageGen ? 'şu an açık (generate_image etkin)' : 'ajan görsel üretim aracını etkinleştir', 'image',
      () => toggleImageGenQuick(), 'görsel gorsel resim üret üretim imagegen');
    push('imagegen-settings', 'Ayarlar: Görsel üretimi', 'API anahtarı, model ve MCP görsel üretim ayarları', 'image',
      () => openSettings('gorsel'), 'görsel gorsel ayar api anahtar model mcp');
    push('providers', 'Model bağlantıları', 'API anahtarı ekle/yönet', 'gear', () => openProviders(), 'baglanti api anahtar model ayar');
    push('prov-refresh', 'Model listesini yenile', 'model listelerini tazele', 'download', () => providersRefresh(), 'yenile tazele model liste');
    push('browser', 'Tarayıcı panelini aç/kapat', 'gömülü tarayıcı · sekmeler · ajan kontrolü', 'globe',
      () => window.RemonaBrowser && window.RemonaBrowser.toggle(), 'tarayıcı browser web sayfa önizleme');
    push('browser-newtab', 'Yeni tarayıcı sekmesi', 'gömülü tarayıcıda yeni sekme', 'plus',
      () => {
        if (!window.RemonaBrowser) return;
        window.RemonaBrowser.open();
        window.RemonaBrowser.newTab('', { activate: true });
      }, 'sekme tab yeni tarayıcı');
    push('browser-view', 'Tarayıcı: görünüm ölçüsü', 'masaüstü yatay / tablet / telefon / özel', 'monitor',
      () => {
        if (!window.RemonaBrowser) return;
        window.RemonaBrowser.open();
        const d = window.RemonaBrowser.device();
        // Çerçevede değilse masaüstü yataya geç: "mobil görünüm" düğmesi artık
        // yanlış varsayılanı (iPhone) açmıyor, en çok istenen boyutu açıyor.
        window.RemonaBrowser.exec('device', { device: d.on ? 'desktop' : 'wide1440' });
      }, 'masaustu yatay responsive gorunum olcu telefon tablet onizleme');
    push('settings', 'Ayarlar', 'bağlantılar + varsayılanlar', 'gear', () => openProviders(), 'ayar baglan token');
    return acts;
  }

  // ───────────────────────────── olaylar ─────────────────────────────

  // ── sohbet eylemleri: TEK YOL ──
  //
  // Hem ⋯ menüsü (sohbet başlığındaki düğme) hem de kenar çubuğu satırının
  // SAĞ TIK menüsü burayı çağırır. Eylem iki yerli yazılırsa biri
  // unutulur (ör. "Arşivle" akışı birinde güncellenir diğerinde eskir), bu
  // yüzden menü yalnız etiket taşır, iş burada yaşar.
  async function chatMenuAction(act, c) {
    if (!c) return;
    if (act === 'moveWorkspace') {
      await moveChatToWorkspace(c);
    } else if (act === 'pin') {
      c.pinned = !c.pinned;
      persist();
      renderChatList();
      toast(c.pinned ? 'Sohbet sabitlendi' : 'Pin kaldırıldı');
    } else if (act === 'fork') {
      // Dal oluştur (masaüstü `thread/fork` eşi): ayarlar + devir özeti taşınır,
      // GEÇMİŞ taşınmaz; kuyruk orijinalde kalır. Karar ana süreçte verilir
      // (providers/fork.js), kaydı renderer yazar.
      const turn = c.messages.filter((m) => m && m.role === 'user').length;
      let r = null;
      try {
        r = await window.remona.chatFork(c, { fromTurn: turn, mode: 'empty' });
      } catch (err) {
        toast('Dal oluşturulamadı: ' + String((err && err.message) || err), 'err');
        return;
      }
      if (!r || r.ok !== true || !r.chat) {
        toast('Dal oluşturulamadı: ' + String((r && r.error) || 'bilinmeyen hata'), 'err');
        return;
      }
      state.chats.unshift(r.chat);
      state.activeId = r.chat.id;
      persist();
      renderChatList();
      renderChat();
      toast(`Dal oluşturuldu · ${Number(r.stats && r.stats.fromTurn) || 0}. turdan, geçmiş taşınmadı`);
    } else if (act === 'archive') {
      c.archived = !c.archived;
      if (c.archived && c.id === state.activeId) {
        const next = sortedChats().find((x) => !x.archived);
        state.activeId = next ? next.id : null;
      }
      persist();
      renderChatList();
      renderChat();
      toast(c.archived ? 'Sohbet arşivlendi' : 'Arşivden çıkarıldı');
    } else if (act === 'move') {
      await moveToProjectFlow(c);
    } else if (act === 'rename') {
      await window.RemonaRenameChat(c);
    } else if (act === 'unread') {
      // Okunmadı işareti: satırda nokta; sohbet açılınca temizlenir.
      c.unread = true;
      persist();
      renderChatList();
      toast('Okunmadı olarak işaretlendi');
    } else if (act === 'copyPath') {
      // Görevin YOLU = çalışma alanı klasörü; yoksa veri klasörü (sohbetin
      // kaydı orada) kopyalanır — boş tıklama olmaz.
      const p = window.remona.appPaths ? await window.remona.appPaths() : null;
      const own = String(c.workspace || resolveWorkspace(c, { inheritActive: false }) || '');
      const pathVal = String(own || (p && p.userData) || '');
      if (!pathVal) { toast('Kopyalanacak yol yok', 'err'); return; }
      const okk = await copyText(pathVal);
      toast(okk ? (own ? 'Çalışma alanı yolu kopyalandı: ' : 'Veri klasörü yolu kopyalandı: ') + pathVal : 'Kopyalanamadı', okk ? 'ok' : 'err');
    } else if (act === 'trajectory') {
      openTrajectory(c);
    } else if (act === 'report') {
      // Sorun bildirimi: dış izleyici YOK — tanı özeti panoya kopyalanır ve
      // günlük klasörü açılır (kullanıcı nereye göndereceğini bilir).
      const p = window.remona.appPaths ? await window.remona.appPaths() : null;
      const ver = window.remona.appVersion ? await window.remona.appVersion() : '?';
      const diag = [
        'reMona tanı özeti',
        'sürüm: ' + ver,
        'sohbet kimliği: ' + c.id,
        'tür: ' + (c.mode === 'agent' ? 'Coder' : 'Sohbet'),
        'model: ' + (pickModel() || '—'),
        'çalışma alanı: ' + (c.workspace || '—'),
        'günlük klasörü: ' + ((p && p.logs) || '—'),
      ].join('\n');
      const okk = await copyText(diag);
      if (p && p.logs) { try { await window.remona.openPath(p.logs); } catch { /* yoksay */ } }
      toast(okk ? 'Tanı özeti kopyalandı — günlük klasörü açıldı' : 'Tanı özeti kopyalanamadı', okk ? 'ok' : 'err');
    } else if (act === 'openWs') {
      const dir = String(c.workspace || resolveWorkspace(c, { inheritActive: false }) || '');
      if (dir) {
        const r = await window.remona.openPath(dir);
        if (r && r.ok === false) toast('Klasör açılamadı: ' + (r.error || '?'), 'err');
      } else toast('Bu sohbette çalışma alanı yok', 'err');
    } else if (act === 'copyId') {
      const okk = await copyText(c.id);
      toast(okk ? 'Oturum kimliği kopyalandı: ' + c.id : 'Kopyalanamadı', okk ? 'ok' : 'err');
    } else if (act === 'openData' || act === 'openLogs') {
      const p = window.remona.appPaths ? await window.remona.appPaths() : null;
      const dir = p ? (act === 'openData' ? p.userData : p.logs) : '';
      if (!dir) { toast('Yol bulunamadı', 'err'); return; }
      const r = await window.remona.openPath(dir);
      if (r && r.ok === false) toast('Klasör açılamadı: ' + (r.error || '?'), 'err');
    } else if (act === 'copy') {
      const okk = await copyText(JSON.stringify(c, null, 2));
      toast(okk ? 'Sohbet JSON olarak kopyalandı' : 'Kopyalanamadı', okk ? 'ok' : 'err');
    } else if (act === 'export') {
      await exportChat(c);
    } else if (act === 'exportMd') {
      await exportChatMd(c);
    } else if (act === 'delete') {
      const yes = await ask({ title: 'Sohbeti sil', text: `"${c.title || 'Yeni sohbet'}" silinsin mi?`, okLabel: 'Sil' });
      if (yes) deleteChat(c.id);
    }
  }

  function bindUI() {
    wireBtwDrawer();

    // ekran sekmeleri (Sohbet | Coder): ayrı ekranlar, ayrı listeler
    $$('#screenSwitch .ss-btn').forEach((b) => {
      b.onclick = () => setScreen(b.dataset.screen);
    });

    // yeni sohbet / coder: sohbet ANCAK gönderilince oluşur → taslak açılır
    $('#btnNewChat').onclick = () => startDraft(activeScreen());

    // arama
    $('#searchInput').addEventListener('input', renderChatList);

    // proje satırı sürükleme (listenin kendisine bağlanır; içerik yeniden
    // çizildiğinde bağlantı korunur)
    bindProjectDrag($('#chatList'));

    // ── alan bazlı SAĞ TIK menüleri (renderer/selection.js) ───────────────
    //
    // Sözleşme (hangi alan seçilebilir, hangi menü çıkar) selection.js'te;
    // burada yalnız menü satırlarının GERÇEK işleri bağlanır ve her iş mevcut
    // tek yolunu çağırır (⋯ menüsü → chatMenuAction, satır düğmeleri,
    // toggleToolOpen, copyTodoList…). İki yol doğmasın diye hiçbir eylem
    // burada yeniden yazılmaz.
    //
    // `describe` yalnız VERİ verir (satırda ne var: sabitli mi, yolu var mı,
    // sırada mı); hangi satırın görüneceği ve etiketi selection.js'in kuralıdır.
    function initSelectionMenus() {
      const S = window.RemonaSelection;
      if (!S) return;

      const chatOf = (el) => {
        const item = el && el.closest ? el.closest('.chat-item') : null;
        const id = item && item.dataset ? item.dataset.id : '';
        return state.chats.find((c) => c.id === id) || null;
      };
      const projectOf = (el) => {
        const row = el && el.closest ? el.closest('.proj-row') : null;
        const id = row && row.dataset ? row.dataset.project : '';
        return projectById(id);
      };
      const msgOf = (el) => {
        const node = el && el.closest ? el.closest('.msg, .sr-box') : null;
        const chat = viewOf() || activeChat();
        const idx = node && node.dataset ? Number(node.dataset.idx) : NaN;
        return (chat && Number.isFinite(idx)) ? chat.messages[idx] || null : null;
      };
      const workspacePath = () => String(state.config.workspace || '').trim();
      const copyAndSay = async (text, okMsg) => {
        if (!text) { toast('Kopyalanacak metin yok', 'err'); return; }
        const ok = await copyText(text);
        toast(ok ? okMsg : 'Kopyalanamadı', ok ? 'ok' : 'err');
      };
      const openFolder = async (dir) => {
        if (!dir) { toast('Bu klasörün yolu yok', 'err'); return; }
        try {
          const r = await window.remona.openPath(dir);
          if (r && r.ok === false) toast('Klasör açılamadı: ' + (r.error || '?'), 'err');
        } catch { toast('Klasör açılamadı', 'err'); }
      };

      S.init({
        copyText,
        toast,
        describe(areaId, el) {
          if (areaId === 'chat') {
            const c = chatOf(el);
            if (!c) return null;
            return {
              pinned: !!c.pinned,
              archived: !!c.archived,
              unread: !!c.unread,
              workspace: String(c.workspace || resolveWorkspace(c, { inheritActive: false }) || ''),
            };
          }
          if (areaId === 'project') {
            const p = projectOf(el);
            if (!p) return null;
            const ids = projectGroupIds(p);
            const i = ids.indexOf(p.id);
            return {
              collapsed: !!p.collapsed,
              pinned: !!p.pinned,
              path: String(projectPrimaryRoot(p) || ''),
              canMoveUp: i > 0,
              canMoveDown: i >= 0 && i < ids.length - 1,
              manualOrder: hasManualProjectOrder(),
            };
          }
          if (areaId === 'path') {
            const dir = workspacePath();
            return dir ? { path: dir } : null;
          }
          if (areaId === 'terminal') {
            // Ekran arabelleği `RemonaTerminal.state()` ile gelir — `#termCopy`
            // düğmesinin kopyaladığı metnin AYNI kaynağı.
            const st = window.RemonaTerminal ? window.RemonaTerminal.state() : null;
            const s = st && Array.isArray(st.sessions) && st.sessions.length
              ? (st.sessions.find((x) => x.scope === st.scope) || st.sessions[0])
              : null;
            const text = s ? String(s.text || '') : '';
            return { hasText: !!text, text };
          }
          return null;
        },
        acts: {
          // düşünce / araç satırı: kendi düğmeleriyle aynı yol
          toggleReasoning(ctx) {
            const head = ctx.el.querySelector('[data-reasoning-toggle], [data-reasoning-part]');
            if (head) { head.click(); return; }
          },
          toggleTool(ctx) {
            const t = ctx.el.querySelector('[data-tool-toggle]');
            if (t) { t.click(); return; }
            const head = ctx.el.querySelector('[data-tool-head]');
            if (head) head.click();
          },
          clearTerminal() {
            const b = $('#termClear');
            if (b) b.click();
          },

          // mesaj
          quote(ctx) {
            const m = msgOf(ctx.el);
            const raw = m ? contentText(m.content) : '';
            if (!raw) { toast('Alıntılanacak metin yok', 'err'); return; }
            insertIntoComposer(raw);
            toast('Besteciye eklendi');
          },
          copyMessageAll(ctx) {
            const m = msgOf(ctx.el);
            copyAndSay(m ? contentText(m.content) : '', 'Mesaj kopyalandı');
          },
          trajectory(ctx) {
            const c = viewOf() || activeChat();
            if (!c) { toast('Sohbet yok', 'err'); return; }
            openTrajectory(c);
          },

          // görev listesi
          copyTodoMd() { copyTodoList(); },

          // sohbet satırı — ⋯ menüsünün tek yolu
          renameChat: (ctx) => chatMenuAction('rename', chatOf(ctx.el)),
          togglePin: (ctx) => chatMenuAction('pin', chatOf(ctx.el)),
          toggleArchive: (ctx) => chatMenuAction('archive', chatOf(ctx.el)),
          markUnread: (ctx) => chatMenuAction('unread', chatOf(ctx.el)),
          moveToProject: (ctx) => chatMenuAction('move', chatOf(ctx.el)),
          moveToWorkspace: (ctx) => chatMenuAction('moveWorkspace', chatOf(ctx.el)),
          openTaskFolder: (ctx) => chatMenuAction('openWs', chatOf(ctx.el)),
          copyChatPath: (ctx) => chatMenuAction('copyPath', chatOf(ctx.el)),
          copyChatId: (ctx) => chatMenuAction('copyId', chatOf(ctx.el)),
          copyChatJson: (ctx) => chatMenuAction('copy', chatOf(ctx.el)),
          downloadChatMd: (ctx) => chatMenuAction('exportMd', chatOf(ctx.el)),
          taskTrajectory: (ctx) => chatMenuAction('trajectory', chatOf(ctx.el)),
          reportTask: (ctx) => chatMenuAction('report', chatOf(ctx.el)),
          deleteChat: (ctx) => chatMenuAction('delete', chatOf(ctx.el)),

          // proje satırı — satır düğmeleriyle aynı yol
          newChatInProject(ctx) {
            const p = projectOf(ctx.el);
            if (!p) return;
            state.activeProjectId = p.id;
            p.collapsed = false;
            saveDebounced();
            startDraft('agent');
          },
          toggleProject(ctx) {
            const p = projectOf(ctx.el);
            if (!p) return;
            p.collapsed = !p.collapsed;
            saveDebounced();
            renderChatList();
          },
          renameProject: (ctx) => { const p = projectOf(ctx.el); if (p) renameProjectFlow(p); },
          editProject: (ctx) => { const p = projectOf(ctx.el); if (p) openProjectEditor(p); },
          toggleProjectPin(ctx) {
            const p = projectOf(ctx.el);
            if (!p) return;
            p.pinned = !p.pinned;
            saveDebounced();
            renderChatList();
            toast(p.pinned ? 'Proje sabitlendi: ' + p.name : 'Sabitleme kaldırıldı: ' + p.name);
          },
          deleteProject: (ctx) => { const p = projectOf(ctx.el); if (p) deleteProjectFlow(p); },
          copyProjectPath(ctx) {
            const p = projectOf(ctx.el);
            copyAndSay(p ? String(projectPrimaryRoot(p) || '') : '', 'Yol kopyalandı');
          },
          openProjectPath: (ctx) => { const p = projectOf(ctx.el); openFolder(projectPrimaryRoot(p)); },
          moveProjectUp(ctx) {
            const p = projectOf(ctx.el);
            if (p && !moveProject(p.id, -1)) toast('Proje zaten en üstte', 'err');
          },
          moveProjectDown(ctx) {
            const p = projectOf(ctx.el);
            if (p && !moveProject(p.id, 1)) toast('Proje zaten en altta', 'err');
          },
          resetProjectOrder() {
            if (!hasManualProjectOrder()) return;
            resetProjectOrder();
            persist();
            renderChatList();
            toast('Proje sırası etkinliğe göre');
          },

          // yol (başlık çubuğu klasör kartı)
          copyFolderPath() { copyAndSay(workspacePath(), 'Yol kopyalandı'); },
          openFolderPath() { openFolder(workspacePath()); },
        },
      });
    }
    initSelectionMenus();

    // sohbet listesi (delege)
    // Katlama başlığı artık span[role=button]: Enter/Space native tıklama
    // üretmez, klavye yolu ayrıca bağlanır (proje düğmeleri native <button>).
    $('#chatList').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const tog = e.target.closest('[data-act="toggleProjectsSection"]');
      if (!tog) return;
      e.preventDefault();
      tog.click();
    });
    $('#chatList').addEventListener('click', async (e) => {
      // Az önce sürükleme bittiyse tıklama olayı gelir; proje seçimi/klasma
      // yanlışlıkla tetiklenmesin (tarayıcı sekmeleriyle aynı sözleşme).
      if (suppressProjClick) { suppressProjClick = false; return; }
      // arşiv görünümü anahtarı
      const archBtn = e.target.closest('[data-act="showArchive"],[data-act="hideArchive"]');
      if (archBtn) {
        showArchived = archBtn.dataset.act === 'showArchive';
        renderChatList();
        return;
      }
      if (e.target.closest('[data-act="pickWorkspace"]')) { e.stopPropagation(); await chooseWorkspaceFlow(); return; }
      if (e.target.closest('[data-act="toggleWsSection"]')) {
        e.stopPropagation();
        state.config.wsSectionCollapsed = !wsSectionCollapsed();
        persist();
        renderChatList();
        return;
      }
      const wsToggle = e.target.closest('[data-act="toggleWs"]');
      if (wsToggle) { e.stopPropagation(); toggleWorkspaceCollapsed(wsToggle.dataset.ws); return; }
      const wsMenu = e.target.closest('[data-act="wsMenu"]');
      if (wsMenu) { e.stopPropagation(); await workspaceMenuFlow(wsMenu.dataset.ws); return; }
      const wsNew = e.target.closest('[data-act="newWsTask"]');
      if (wsNew) {
        e.stopPropagation();
        await startDraftInWorkspace(wsNew.dataset.ws);
        return;
      }
      const wsHead = e.target.closest('[data-wshead]');
      if (wsHead) {
        e.stopPropagation();
        const key = wsHead.dataset.wshead;
        if (wsCollapsed.has(key)) wsCollapsed.delete(key); else wsCollapsed.add(key);
        renderChatList();
        return;
      }
      // proje alt listesi: "daha fazla / daha az göster" (kalabalık projeler)
      const moreBtn = e.target.closest('[data-act="projMore"],[data-act="projLess"]');
      if (moreBtn) {
        e.stopPropagation();
        if (moreBtn.dataset.act === 'projMore') projExpanded.add(moreBtn.dataset.project);
        else projExpanded.delete(moreBtn.dataset.project);
        renderChatList();
        return;
      }
      // Projeler başlığının eylem düğmeleri EN ÖNCE gelir. Düğmeler katlama
      // hedefinin içinde durur (reMona kardeş); sıra tersine dönerse "+"
      // tıklaması kabarmayla bölümü katlar ve diyalog hiç açılmaz — bildirilen
      // hata buydu. Sıra: yeni proje → hepsini katla → bölümü katla.
      const newProj = e.target.closest('[data-act="newProject"]');
      if (newProj) {
        e.stopPropagation();
        // reMona akışı: ad + kaynak klasörler diyaloğu (klasör seçimi oradan).
        openProjectEditor(null);
        return;
      }
      if (e.target.closest('[data-act="toggleAllProjects"]')) {
        e.stopPropagation();
        const anyOpen = sortedProjects().some((p) => !p.collapsed);
        sortedProjects().forEach((p) => { p.collapsed = anyOpen; });
        saveDebounced();
        renderChatList();
        return;
      }
      // proje bölümü başlığı (ok, etiket ve boş orta alan): bölümü katla/aç
      if (e.target.closest('[data-act="toggleProjectsSection"]')) {
        e.stopPropagation();
        setProjectsSectionCollapsed(!projectsSectionCollapsed());
        renderChatList();
        return;
      }
      // projeler: satır işlemleri (katla/aç, menü, sil)
      const pact = e.target.closest('[data-pact]');
      if (pact) {
        e.stopPropagation();
        const p = projectById(pact.dataset.project);
        if (!p) return;
        const act = pact.dataset.pact;
        if (act === 'menu') {
          const row = pact.closest('.proj-row');
          const menu = row && row.querySelector('.proj-menu');
          if (!menu) return;
          const opening = menu.hidden;
          closeProjectMenus(opening ? menu : null);
          menu.hidden = !opening;
          pact.setAttribute('aria-expanded', String(opening));
          return;
        }
        closeProjectMenus();
        if (act === 'rename') await renameProjectFlow(p);
        else if (act === 'delete') await deleteProjectFlow(p);
        else if (act === 'edit') openProjectEditor(p);
        else if (act === 'files') await openProjectFolder(p, pact.dataset.root || '');
        else if (act === 'pin') {
          p.pinned = !p.pinned;
          saveDebounced();
          renderChatList();
          toast(p.pinned ? 'Proje sabitlendi: ' + p.name : 'Sabitleme kaldırıldı: ' + p.name);
        } else if (act === 'newChat') {
          // Bu projede yeni coder görevi: proje seçilir + açılır, taslak başlar.
          state.activeProjectId = p.id;
          p.collapsed = false;
          saveDebounced();
          startDraft('agent');
        }
        return;
      }
      const projRow = e.target.closest('.proj-row');
      if (projRow) {
        closeProjectMenus();
        const p = projectById(projRow.dataset.project);
        if (p) {
          if (e.target.closest('[data-pchev]')) {
            // Yalnız ok: katla/aç (seçimi değiştirmez)
            p.collapsed = !p.collapsed;
          } else if (state.activeProjectId === p.id) {
            state.activeProjectId = null; // seçimi bırak: yeni görevler projesiz açılır
          } else {
            // Projeyi seç: yeni coder görevleri bu klasörde/projede açılır
            state.activeProjectId = p.id;
            p.collapsed = false;
          }
          saveDebounced();
          renderChatList();
        }
        return;
      }

      const item = e.target.closest('.chat-item');
      if (!item) return;
      closeProjectMenus();
      const id = item.dataset.id;
      const act = e.target.closest('[data-act]');
      if (act && act.dataset.act === 'delete') {
        e.stopPropagation();
        const c = state.chats.find((x) => x.id === id);
        const yes = await ask({ title: 'Sohbeti sil', text: `"${(c && c.title) || 'Yeni sohbet'}" silinsin mi? Bu işlem geri alınamaz.`, okLabel: 'Sil' });
        if (yes) deleteChat(id);
        return;
      }
      if (act && act.dataset.act === 'rename') {
        e.stopPropagation();
        const c = state.chats.find((x) => x.id === id);
        if (!c) return;
        const name = await ask({ title: 'Yeniden adlandır', text: '', value: c.title || '', okLabel: 'Kaydet' });
        if (name !== null && name !== undefined) {
          c.title = String(name).trim() || c.title;
          // Elle verilen ad ARTIK otomatik değildir: yapay zekâ başlığı onu
          // ezmez (aiTitleFor yalnız titleAuto=true sohbetlerde çalışır).
          c.titleAuto = false;
          c.updatedAt = Date.now();
          persist(); renderChatList(); renderChat();
        }
        return;
      }
      selectChat(id);
    });

    // Açık proje menüsü: dışarı tıklama kapatır (tek belge dinleyicisi).
    document.addEventListener('click', (e) => {
      if (!e.target.closest || !e.target.closest('#chatList .proj-row')) closeProjectMenus();
    });

    // ── görevi proje satırına bırakma (reMona: task → project) ──
    // Proje satırlarının kendi pointer-sürüklemesi sıralamadır; HTML5 drop
    // yalnız ÖZEL veri türü taşıyan görev sürüklemelerini kabul eder, iki
    // hareket birbirine karışmaz.
    const TASK_MIME = 'application/x-remona-task';
    const taskListEl = $('#chatList');
    taskListEl.addEventListener('dragstart', (e) => {
      const item = e.target.closest('.chat-item');
      if (!item || item.getAttribute('draggable') !== 'true') return;
      const c = state.chats.find((x) => x.id === item.dataset.id);
      if (!c || c.mode !== 'agent') return;
      try {
        e.dataTransfer.setData(TASK_MIME, c.id);
        e.dataTransfer.setData('text/plain', c.title || '');
        e.dataTransfer.effectAllowed = 'move';
      } catch { /* yoksay */ }
      item.classList.add('dragging-task');
    });
    taskListEl.addEventListener('dragend', (e) => {
      const item = e.target.closest('.chat-item');
      if (item) item.classList.remove('dragging-task');
      $$('#chatList .proj-row.task-drop').forEach((r) => r.classList.remove('task-drop'));
    });
    taskListEl.addEventListener('dragover', (e) => {
      const row = e.target.closest('.proj-row');
      if (!row || !e.dataTransfer) return;
      if (!Array.from(e.dataTransfer.types || []).includes(TASK_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      $$('#chatList .proj-row.task-drop').forEach((r) => { if (r !== row) r.classList.remove('task-drop'); });
      row.classList.add('task-drop');
    });
    taskListEl.addEventListener('dragleave', (e) => {
      const row = e.target.closest('.proj-row');
      if (row && !row.contains(e.relatedTarget)) row.classList.remove('task-drop');
    });
    // Bölüm başlığı role=button: Enter/Space klavyeden de katlar/açar.
    taskListEl.addEventListener('keydown', (e) => {
      const head = e.target.closest('.proj-head[data-act]');
      if (head && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); head.click(); }
    });
    taskListEl.addEventListener('drop', (e) => {
      const row = e.target.closest('.proj-row');
      if (!row || !e.dataTransfer) return;
      const id = e.dataTransfer.getData(TASK_MIME);
      if (!id) return;
      e.preventDefault();
      row.classList.remove('task-drop');
      const p = projectById(row.dataset.project);
      const c = state.chats.find((x) => x.id === id);
      if (!p || !c) return;
      c.projectId = p.id;
      applyProjectWorkspace(c, p);
      c.updatedAt = Date.now();
      p.collapsed = false;
      saveDebounced();
      renderChatList();
      toast('Görev taşındı: ' + p.name, 'ok');
    });

    // web hesap sohbetleri bölümü kaldırıldı (kenar çubuğu sadeleştirildi).

    // başlık yeniden adlandırma (⋯ menüsündeki "Yeniden adlandır" da bu yolu
    // kullanır — tek yazma noktası)
    async function renameChatFlow(c) {
      if (!c) return;
      const name = await ask({ title: 'Sohbeti yeniden adlandır', text: '', value: c.title || '', okLabel: 'Kaydet' });
      if (name !== null && name !== undefined) {
        c.title = String(name).trim() || c.title;
        c.titleAuto = false; // elle verilen ad: yapay zekâ başlığı onu ezmez
        persist(); renderChatList(); renderChat();
      }
    }
    window.RemonaRenameChat = renameChatFlow; // ⋯ menüsü aynı yolu çağırır
    $('#btnTitle').onclick = () => renameChatFlow(activeChat());

    // model seçimi: yeni #rcModelList menüsü (bindModelList), bindUI'da tekrar bağlanmaya gerek yok

    // düşünme eforu — çip + menü bağlantısı bindUI'da kurulur (setEffort tek yol)

    // web araması / derin araştırma (sohbet modunda; coder kendi aracını kullanır)
    $('#inSearch').onchange = (e) => {
      const c = viewOf();
      if (!c) return;
      c.search = e.target.value;
      state.config.search = e.target.value; // sonraki sohbetlerin varsayılanı
      persist();
      // Seçicinin ALTINDAKİ açıklama aynı turda tazelenir: eskiden bir sonraki
      // renderChat'e kadar eski yolu anlatıyordu (bayat not).
      renderSearchSelect(c);
      updateRunCfgChip(c);
      toast('Arama: ' + searchLabel(e.target.value));
    };

    // sohbet menüsü
    $('#btnHeaderMenu').onclick = (e) => {
      e.stopPropagation();
      const menu = $('#headerMenu');
      const c = activeChat();
      if (menu.hidden && c) {
        // duruma göre etiketler (pin / arşiv) + çalışma alanı girdisi.
        // Satırlar metin-only olduğu için doğrudan düğmenin kendisi yazılır
        // (içine `.hm-label` sarmalayıcısı koymuyoruz — İlkeler 3b).
        const pinBtn = menu.querySelector('[data-act="pin"]');
        if (pinBtn) pinBtn.textContent = c.pinned ? 'Pini kaldır' : 'Pinle';
        const arcBtn = menu.querySelector('[data-act="archive"]');
        if (arcBtn) arcBtn.textContent = c.archived ? 'Arşivden çıkar' : 'Arşivle';
        const wsBtn = menu.querySelector('[data-act="openWs"]');
        if (wsBtn) wsBtn.hidden = !(c.mode === 'agent' && c.workspace);
      }
      menu.hidden = !menu.hidden;
    };
    $('#headerMenu').addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      $('#headerMenu').hidden = true;
      const c = activeChat();
      if (!c) return;
      await chatMenuAction(b.dataset.act, c);
    });

    // görev listesi (todo): madde işareti (bitir/geri al), liste kopyala,
    // başlık tıklaması katla/aç (durum sohbet başına)
    $('#todoPanel').addEventListener('click', (e) => {
      const tog = e.target.closest('[data-todo-toggle]');
      if (tog) { toggleTodoItem(Number(tog.getAttribute('data-todo-toggle'))); return; }
      if (e.target.closest('.todo-copy')) { copyTodoList(); return; }
      if (e.target.closest('.todo-head')) toggleTodoPanel();
    });

    // mesajlar (delege)
    // Koşu katmanı başlığı div'dir (role="button"): Enter/Space native tıklama
    // üretmez, klavye yolu ayrıca bağlanır. Sonuç kartının başlığı ve satırları
    // <button>'dır (Enter/Space native); burada yalnız Esc ele alınır.
    $('#messages').addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const cardEl = e.target && e.target.closest ? e.target.closest('[data-resultcard]') : null;
        if (!cardEl) return;
        if (resultCardEscape(cardEl)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const head = e.target.closest('[data-run-head]');
      if (!head) return;
      e.preventDefault();
      head.click();
    });
    $('#messages').addEventListener('click', async (e) => {
      const chat = activeChat();
      if (!chat) return;

      // Sonuç kartı: başlık kartı katlar/açar, satır kendi panelini açar.
      // İkisi de <button> olduğu için klavye yolu (Enter/Space) aynı tıklamayı
      // üretir; ayrı bir tuş eşlemesi gerekmez.
      const rcToggle = e.target.closest('[data-rc-toggle]');
      if (rcToggle) { resultCardToggle(rcToggle, chat); return; }
      // C04 — hedef düğmesi madde panelinin İÇİNDEDİR: satır tıklamasından
      // ÖNCE ele alınır. Eksik yuva <div role="note">'dur, düğme değildir.
      const rcTarget = e.target.closest('button[data-rc-target]');
      if (rcTarget) { e.stopPropagation(); await openCriterionTarget(chat, rcTarget); return; }
      const rcCrit = e.target.closest('[data-rc-crit]');
      if (rcCrit) { resultCardCriterionToggle(rcCrit, chat); return; }
      const rcRow = e.target.closest('[data-rc-row]');
      if (rcRow) { resultCardToggleRow(rcRow, chat); return; }

      // Alt ajan kartı: katla/aç · durdur · yeniden çalıştır · tam kaydı aç.
      if (window.RemonaSubagents && window.RemonaSubagents.handleClick(e, chat)) return;

      // Ekli görsele tıkla → büyüt (data URL önbellekten ya da diskten).
      const attImg = e.target.closest('#messages img[data-att]');
      if (attImg) {
        const scope = attImg.closest('.msg-atts') || attImg.closest('.msg') || document;
        const imgs = $$('img.att-thumb[data-att]', scope);
        const list = imgs.length ? imgs : [attImg];
        const items = [];
        for (const im of list) {
          const url = await attachmentDataUrl({ id: im.getAttribute('data-att') });
          items.push({ url: url || '', name: im.getAttribute('alt') || '', sub: '' });
        }
        const at = Math.max(0, list.indexOf(attImg));
        if (!items[at] || !items[at].url) { toast('Görsel dosyası bulunamadı (silinmiş olabilir)', 'err'); return; }
        openGallery(items, at);
        return;
      }

      const codeBtn = e.target.closest('.code-copy');
      if (codeBtn) {
        const code = $('code', codeBtn.closest('.code, .md-diagram'));
        if (code) toast((await copyText(code.textContent)) ? 'Kod kopyalandı' : 'Kopyalanamadı', 'ok');
        return;
      }

      const diagToggle = e.target.closest('[data-diagram-toggle]');
      if (diagToggle) {
        const diag = diagToggle.closest('.md-diagram');
        if (diag) {
          const raw = diag.querySelector('.md-diagram-raw');
          const svg = diag.querySelector('.md-diagram-svg-wrap');
          if (raw && svg) {
            const isRaw = !raw.hidden;
            raw.hidden = isRaw;
            svg.hidden = !isRaw;
            diagToggle.textContent = isRaw ? 'Kodu Göster' : 'Şemayı Göster';
          }
        }
        return;
      }

      const link = e.target.closest('a[href^="http"]');
      if (link) { e.preventDefault(); window.remona.openExternal(link.href); return; }

      // Worker noktası (kullanıcı mesajının yanındaki işaret): o istemle başlayan
      // koşunun BAŞINA götürür. Kapalı döküm açılır (gidilen yer işin kendisi
      // olsun), hedef satır ortaya kaydırılır ve kısa süre vurgulanır.
      const wDot = e.target.closest('[data-worker-dot]');
      if (wDot) {
        const mi = Number(wDot.dataset.workerDot);
        const target = chat.messages[mi];
        if (target) {
          if (target.uiRunOpen !== true) { target.uiRunOpen = true; saveDebounced(); }
          renderChat();
          const node = $('#messages').querySelector(`.msg[data-idx="${mi}"]`);
          if (node) {
            node.scrollIntoView({ block: 'center', behavior: 'smooth' });
            node.classList.add('uw-hit');
            setTimeout(() => node.classList.remove('uw-hit'), 1200);
          }
        }
        return;
      }

      // Koşu katmanı ("worker") başlığı: biten coder turunun iş dökümünü açar ya
      // da kapatır. Görünen durum DOM'dan okunur (açık/kapalı sınıfı kökte);
      // tercih kayda geçer — sohbet yeniden açıldığında katlanma durumu korunur.
      const runHead = e.target.closest('[data-run-head]');
      if (runHead) {
        const m = chat.messages[Number(runHead.dataset.runHead)];
        if (m) {
          const box = runHead.closest('.msg');
          m.uiRunOpen = !(box && box.classList.contains('run-open'));
          saveDebounced();
          renderChat();
        }
        return;
      }

      const rToggle = e.target.closest('[data-reasoning-toggle]');
      if (rToggle) {
        const m = chat.messages[Number(rToggle.dataset.reasoningToggle)];
        if (m) {
          const currentlyOpen = m.uiReasonOpen !== undefined ? m.uiReasonOpen : (!m.content && !!m.reasoning);
          m.uiReasonOpen = !currentlyOpen;
          renderChat();
        }
        return;
      }
      // Parça düzeyi düşünce blokları: anahtar "mesaj:parça"
      const pToggle = e.target.closest('[data-reasoning-part]');
      if (pToggle) {
        const [mi, pi] = pToggle.dataset.reasoningPart.split(':').map(Number);
        const m = chat.messages[mi];
        const p = m && Array.isArray(m.timeline) ? m.timeline[pi] : null;
        if (p && p.kind === 'reasoning') {
          // Görünen durumu DOM'dan al: canlı blok liveOpen ile açık gelir —
          // ilk tık gerçekten kapatmalı (varsayılan false yanlış sonuç verirdi).
          const block = pToggle.closest('.reasoning');
          p.uiOpen = !(block && block.classList.contains('open'));
          renderChat();
        }
        return;
      }

      // Araç grubu başlığı: 2+ ardışık çağrıyı tek kartta aç/kapa tutar.
      const gToggle = e.target.closest('[data-tool-group]');
      if (gToggle) {
        const [mi, gi] = gToggle.dataset.toolGroup.split(':').map(Number);
        const m = chat.messages[mi];
        if (m) {
          const g = toolGroupsOf(m).find((x) => x.first === gi);
          if (g) {
            m.toolGroups = m.toolGroups || {};
            m.toolGroups[gi] = !toolGroupOpen(m, g);
            renderChat();
          }
        }
        return;
      }

      const tToggle = e.target.closest('[data-tool-toggle]');
      if (tToggle) {
        const [mi, ti] = tToggle.dataset.toolToggle.split(':').map(Number);
        toggleToolOpen(chat, mi, ti);
        return;
      }

      // Kalıcı diff bloğu (B11): "N satır daha" / "Daralt". Açıklık MESAJ
      // düzeyinde tutulur — aynı mesajdaki tüm bloklar birlikte açılır
      // (blok başına ayrı durum, aynı dosyanın iki yamasında kafa karıştırır).
      const mdiffMore = e.target.closest('[data-mdiff-more]');
      if (mdiffMore) {
        const box = mdiffMore.closest('[data-mdiffs]');
        const mi = box ? Number(box.dataset.mdiffs) : NaN;
        const m = chat.messages[mi];
        if (m) {
          m.diffOpen = !m.diffOpen;
          renderChat();
        }
        return;
      }

      // Satırın kendisi de aç/kapa tutar (reMona satır tıklanabilir); gövdesi
      // olmayan satır tıklamaya tepki vermez.
      const tHead = e.target.closest('[data-tool-head]');
      if (tHead) {
        const card = tHead.closest('.tool');
        if (card && card.querySelector('.tool-body')) {
          const [mi, ti] = tHead.dataset.toolHead.split(':').map(Number);
          toggleToolOpen(chat, mi, ti);
        }
        return;
      }

      // Ekran görüntüsü önizlemesi: tıkla → kart içinde büyüt/küçült.
      const shot = e.target.closest('.tool-shots img');
      if (shot) {
        shot.classList.toggle('zoomed');
        return;
      }

      const copyMsg = e.target.closest('[data-copy-msg]');
      if (copyMsg) {
        const m = chat.messages[Number(copyMsg.dataset.copyMsg)];
        if (m) toast((await copyText(m.content || '')) ? 'Yanıt kopyalandı' : 'Kopyalanamadı', 'ok');
        return;
      }

      const retry = e.target.closest('[data-retry]');
      if (retry) {
        if (isChatBusy(chat.id)) return;
        clearStop(chat.id); // elle yeniden deneme: durdurma bayrağını aş
        // Başarısız asistan mesajı SİLİNMEZ: runTurnWithRetry aynı kaydı
        // yeniden kullanır (kısmi içerik ilk yeni parçaya kadar ekranda kalır).
        const idx = Number(retry.dataset.retry);
        if (idx !== chat.messages.length - 1) return; // düğme yalnız son mesajda
        renderChat({ jump: true });
        await runTurnWithRetry(chat);
        return;
      }

      // Devam et: durdurulan/kesilen son turu KALDIĞI YERDEN sürdürür —
      // kısmi yanıt silinmez, yeni kullanıcı mesajı eklenmez.
      const contBtn = e.target.closest('[data-continue]');
      if (contBtn) {
        if (isChatBusy(chat.id)) return;
        // Alt ajan koşuları kendi motorundan (kart/yaşam döngüsü) sürer.
        if (window.RemonaSubagents && window.RemonaSubagents.isSubChat && window.RemonaSubagents.isSubChat(chat)) return;
        clearStop(chat.id);
        const idx = Number(contBtn.dataset.continue);
        const msg = chat.messages[idx];
        if (!msg || idx !== chat.messages.length - 1) return; // yalnız son tur
        renderChat({ jump: true });
        await continueTurn(chat, msg);
        return;
      }

      // Plan onayı (reMona `ExitPlanMode`): TEK "Onayla" düğmesi planı uygulamaya
      // çevirir (önceki izin modunda); serbest metin + "Geri bildirimle sürdür"
      // planı plan modunda yeniden ürettirir; "Yalnız plan" kartı susturur.
      const planApprove = e.target.closest('[data-plan-approve]');
      const planFeedbackBtn = e.target.closest('[data-plan-feedback-send]');
      if (planApprove || planFeedbackBtn) {
        if (isChatBusy(chat.id)) { toast('Koşu sürerken plan onaylanamaz — önce durdurun', 'err'); return; }
        const card = e.target.closest('[data-plan-card]');
        const idx = Number(card && card.dataset ? card.dataset.planCard : -1);
        const msg = chat.messages[idx];
        if (!msg || idx !== chat.messages.length - 1) return;
        if (planApprove) { await approvePlan(chat, msg); return; }
        const box = card ? card.querySelector('[data-plan-feedback]') : null;
        const note = box ? String(box.value || '') : '';
        if (!note.trim()) { toast('Geri bildirimi yazın — plan bu notla yeniden üretilir', 'err'); if (box) box.focus(); return; }
        await planFeedback(chat, msg, note);
        return;
      }
      const planDismiss = e.target.closest('[data-plan-dismiss]');
      if (planDismiss) {
        const card = e.target.closest('[data-plan-card]');
        const idx = Number(card && card.dataset ? card.dataset.planCard : -1);
        const msg = chat.messages[idx];
        if (msg && msg.meta) { msg.meta.planDismissed = true; saveDebounced(); }
        // "Yalnız plan" da plan turunun sonudur: akış kapanır ve plan modundan
        // çıkılır — aksi hâlde sonraki "başla" yeniden plan üretirdi.
        if (chat.planFirst === true || permOf(chat) === 'plan') {
          chat.planFirst = false;
          state.config.planFirst = false;
          if (permOf(chat) === 'plan') {
            // reMona `ExitPlanMode` semantiği: plan modundan çıkış ÖNCEKİ moda
            // döner (kayıt yoksa güvenli varsayılan: `ask`).
            const back = PERM_MODES[chat.planPrevMode] ? chat.planPrevMode : 'ask';
            chat.permMode = back;
            state.config.permMode = back;
          }
          delete chat.planPrevMode;
          persist();
          toast('Plan kapatıldı — mod: ' + PERM_MODES[permOf(chat)].label);
        }
        renderChat();
        return;
      }

      // Onay: izin ver / bu koşuda hep izin ver / HER ZAMAN izin ver (kalıcı
      // kural) / reddet → karar koşuya gider (yerelde POST /v1/agent/approve).
      const apBtn = e.target.closest('[data-approval-allow], [data-approval-always], [data-approval-deny], [data-approval-persist], [data-approval-override]');
      if (apBtn) {
        const card = e.target.closest('[data-approval]');
        const apId = card ? card.dataset.approval : '';
        const msg = chat.messages[Number(card && card.dataset ? card.dataset.msg : -1)];
        const item = msg && (msg.timeline || []).find((x) => x.kind === 'approval' && String(x.id || '') === String(apId));
        if (!item || item.status !== 'pending') return;
        const allow = !apBtn.hasAttribute('data-approval-deny');
        const always = apBtn.hasAttribute('data-approval-always');
        const persistRule = apBtn.hasAttribute('data-approval-persist');
        // "Yine de çalıştır": guardian reddini geçersiz kılar; ana süreç
        // eylem imzasını itiraz defterine yazar (bir daha sorulmaz).
        const override = apBtn.hasAttribute('data-approval-override');
        const stream = state.streams[chat.id];
        const provider = providerOf(chat);
        const runId = stream && stream.runId;
        // Kararın KAPSAMI kartta anılır ve karar HEMEN diske yazılır: aksi
        // hâlde koşudan sonra yeni bir olay gelmezse kart, uygulama yeniden
        // açıldığında verilmiş izni unutup yeniden "onay bekliyor" okunuyordu.
        item.status = allow ? 'ok' : 'err';
        item.always = allow ? (persistRule ? 'always' : (always === true)) : false;
        renderChat();
        persist();
        if (!provider || !runId) {
          item.status = 'timeout';
          item.always = false;
          renderChat();
          persist();
          toast('Onay koşuya iletilemedi', 'err');
          return;
        }
        try {
          const res = await pFetch(provider, '/v1/agent/approve', {
            method: 'POST',
            body: JSON.stringify({
              run_id: runId, id: item.id, allow,
              always: persistRule ? true : always,
              scope: persistRule ? 'always' : '',
              action: item.action || '',
              tool: item.tool,
              guardian_override: override === true,
            }),
          }, 8000);
          const j = await res.json().catch(() => null);
          if (!res.ok || !j || j.ok !== true) {
            throw new Error(String((j && j.error && j.error.message) || ('HTTP ' + res.status)));
          }
        } catch (err) {
          toast('Onay iletilemedi: ' + String((err && err.message) || err), 'err');
        }
        return;
      }

      // Soru kartı — ADIM ADIM: "Devam" sıradaki soruya geçer, "Geri" bir
      // önceki adıma döner, "Gönder" (son adımda) tüm yanıtları koşuya
      // iletir, "Vazgeç" soruyu kapatır (yerelde POST /v1/agent/answer).
      const qBtn = e.target.closest('[data-question-next], [data-question-prev], [data-question-dismiss], [data-question-send]');
      if (qBtn) {
        const card = e.target.closest('[data-question]');
        const qId = card ? card.dataset.question : '';
        const msg = chat.messages[Number(card && card.dataset ? card.dataset.msg : -1)];
        const item = msg && (msg.timeline || []).find((x) => x.kind === 'question' && String(x.id || '') === String(qId));
        if (!item || item.status !== 'pending') return;
        const dismissed = qBtn.hasAttribute('data-question-dismiss');
        const back = qBtn.hasAttribute('data-question-prev');
        const qs = Array.isArray(item.questions) ? item.questions.slice(0, 5) : [];
        const total = qs.length || 1;
        const step = Math.min(Math.max(0, Number(item.step) || 0), total - 1);
        if (!Array.isArray(item.draft)) item.draft = [];
        if (!Array.isArray(item.custom)) item.custom = [];
        // Yalnız görünen adımın girdisini topla — diğerleri zaten saklı.
        const collect = (at) => {
          if (!card) return [];
          const picked = Array.from(card.querySelectorAll(`[data-q="${at}"] input:checked`)).map((el) => String(el.value || ''));
          const box = card.querySelector(`[data-qcustom="${at}"]`);
          const free = box ? String(box.value || '').trim() : '';
          item.custom[at] = free;
          if (free) picked.push(free);
          item.draft[at] = picked;
          return picked;
        };
        if (dismissed) {
          item.status = 'err';
          item.answers = null;
          renderChat();
        } else if (back) {
          collect(step);              // yazılmış yanıt kaybolmasın
          item.step = Math.max(0, step - 1);
          renderChat();
          return;
        } else {
          collect(step);
          const last = step >= total - 1;
          if (!last && !qBtn.hasAttribute('data-question-send')) {
            item.step = step + 1;     // sıradaki adıma geç, koşuyu bekletme
            saveDebounced();
            renderChat();
            return;
          }
          // Son adım (ya da "Hemen gönder"): tüm yanıtlar koşuya gider.
          const answers = [];
          for (let i = 0; i < total; i++) {
            const a = Array.isArray(item.draft[i]) ? item.draft[i].slice() : [];
            const free = String(item.custom[i] || '').trim();
            if (free && !a.includes(free)) a.push(free);
            answers.push(a);
          }
          item.status = 'ok';
          item.answers = answers;
          renderChat();
          const stream = state.streams[chat.id];
          const provider = providerOf(chat);
          const runId = stream && stream.runId;
          if (!provider || !runId) { item.status = 'timeout'; renderChat(); toast('Yanıt koşuya iletilemedi', 'err'); return; }
          try {
            const res = await pFetch(provider, '/v1/agent/answer', {
              method: 'POST',
              body: JSON.stringify({ run_id: runId, id: item.id, answers }),
            }, 8000);
            const j = await res.json().catch(() => null);
            if (!res.ok || !j || j.ok !== true) {
              throw new Error(String((j && j.error && j.error.message) || ('HTTP ' + res.status)));
            }
          } catch (err) {
            toast('Yanıt iletilemedi: ' + String((err && err.message) || err), 'err');
          }
          return;
        }
        const stream = state.streams[chat.id];
        const provider = providerOf(chat);
        const runId = stream && stream.runId;
        renderChat();
        if (!provider || !runId) { item.status = 'timeout'; renderChat(); toast('Yanıt koşuya iletilemedi', 'err'); return; }
        try {
          const res = await pFetch(provider, '/v1/agent/answer', {
            method: 'POST',
            body: JSON.stringify({ run_id: runId, id: item.id, dismissed: true }),
          }, 8000);
          const j = await res.json().catch(() => null);
          if (!res.ok || !j || j.ok !== true) {
            throw new Error(String((j && j.error && j.error.message) || ('HTTP ' + res.status)));
          }
        } catch (err) {
          toast('Yanıt iletilemedi: ' + String((err && err.message) || err), 'err');
        }
        return;
      }

      // Sıfırlama ("bu noktaya sıfırla"): 1. tık kurar (tehlikeli işlem —
      // dosyalar geri yazılır, sonraki iletiler geri alınır), 5 sn içinde
      // 2. tık uygular. Koşu sürerken kapalıdır. İleti kaybı artık YOK:
      // Yinele (şerit ya da Ctrl+Alt+Y) her şeyi yerine koyar.
      const revertBtn = e.target.closest('[data-revert-msg]');
      if (revertBtn) {
        const armed = revertBtn.dataset.armed === '1';
        if (!armed) {
          revertBtn.dataset.armed = '1';
          revertBtn.title = 'Emin misin? Dosyalar geri yazılacak, sonraki iletiler geri alınacak — tekrar tıkla';
          revertBtn.classList.add('armed');
          setTimeout(() => { revertBtn.dataset.armed = ''; revertBtn.classList.remove('armed'); }, 5000);
          toast('Tekrar tıkla: sonraki iletiler geri alınır, dosyalar geri yüklenir (Yinele ile geri getirilebilir)');
          return;
        }
        revertBtn.dataset.armed = '';
        revertBtn.classList.remove('armed');
        applyRevert(chat, Number(revertBtn.dataset.revertMsg));
        return;
      }

      // Şerit: "Yinele" geri almayı geri getirir; "Kapat" geri almayı
      // KESİNLEŞTİRİR (ajan döngüsü commit(): yineleme imkânı düşer).
      if (e.target.closest('[data-revert-redo]')) { applyRedo(chat); return; }
      if (e.target.closest('[data-revert-keep]')) { dropRevert(chat); return; }

      // Kullanıcı mesajını düzenle: modal açılır, kaydedince bu mesajdan
      // sonrası silinip sohbet yeni metinle yeniden koşar.
      const editBtn = e.target.closest('[data-edit-msg]');
      if (editBtn) {
        if (isChatBusy(chat.id)) { toast('Koşu sürerken mesaj düzenlenemez — önce durdurun', 'err'); return; }
        const idx = Number(editBtn.dataset.editMsg);
        const msg = chat.messages[idx];
        if (!msg || msg.role !== 'user') return;
        openEditMsgModal(chat, idx);
        return;
      }

      // Araç satırındaki önizle düğmesi: dosya modalı (read/write/edit).
      const fileBtn = e.target.closest('[data-tool-file]');
      if (fileBtn) {
        e.stopPropagation(); // satırın katla/aç tıklamasını tetiklemesin
        const [mi, ti] = String(fileBtn.dataset.toolFile).split(':').map((n) => Number(n));
        await openFileFromToolPart(chat, mi, ti);
        return;
      }

      // Terminal çıktısı kırpıldıysa tam döküm dosyası (bash outputFile).
      const outBtn = e.target.closest('[data-tool-out]');
      if (outBtn) {
        e.stopPropagation();
        const [mi, ti] = String(outBtn.dataset.toolOut).split(':').map((n) => Number(n));
        const part = chat && chat.messages[mi] && Array.isArray(chat.messages[mi].timeline)
          ? chat.messages[mi].timeline[ti] : null;
        if (part && part.outputFile) await openWorkspaceFile(String(part.outputFile));
        else toast('Tam çıktı dosyası yok', 'err');
        return;
      }

      // MCP App yüzeyi: araç sonucu `ui://` kaynağı bildirdiyse uygulamayı aç.
      // Sunucu adı araç adından çözülür (`mcp__sunucu__araç`); yüzey kendi
      // sandbox'ını ana süreçten alır (renderer karar vermez).
      const appBtn = e.target.closest('[data-tool-app]');
      if (appBtn) {
        e.stopPropagation();
        const [mi, ti] = String(appBtn.dataset.toolApp).split(':').map((n) => Number(n));
        const part = chat && chat.messages[mi] && Array.isArray(chat.messages[mi].timeline)
          ? chat.messages[mi].timeline[ti] : null;
        const seg = String((part && part.name) || '').split('__');
        if (part && part.app && part.app.resourceUri && window.RemonaMcpApp) {
          await window.RemonaMcpApp.open({
            server: seg[1] || '',
            uri: part.app.resourceUri,
            workspace: mcpWorkspace(),
            descriptor: part.app,
          });
        } else toast('MCP uygulaması bulunamadı', 'err');
        return;
      }

      // Koşu alt bilgisindeki (değişen dosyalar) satır: yolu doğrudan açar.
      const runFileBtn = e.target.closest('[data-run-file]');
      if (runFileBtn) {
        e.stopPropagation();
        await openWorkspaceFile(String(runFileBtn.dataset.runFile || ''));
        return;
      }

      // Listenin katlama anahtarı: yalnız BU bloğu yerinde yeniler. Mesajın
      // tamamı yeniden basılsaydı akış konumu ve dökümün açık/kapalı hâli
      // zıplardı; ayrıca anahtar kaybolup odak gövdeye düşerdi.
      const runMoreBtn = e.target.closest('[data-run-more]');
      if (runMoreBtn) {
        e.stopPropagation();
        const wrapEl = runMoreBtn.closest('.run-files');
        const ri = wrapEl ? Number(wrapEl.dataset.runFiles) : NaN;
        const rm = Number.isInteger(ri) ? chat.messages[ri] : null;
        if (wrapEl && rm) {
          if (rfOpenSet.has(rm)) rfOpenSet.delete(rm); else rfOpenSet.add(rm);
          const tmpEl = document.createElement('div');
          tmpEl.innerHTML = runFilesHTML(rm, ri);
          const freshWrap = tmpEl.firstElementChild;
          if (freshWrap) {
            wrapEl.replaceWith(freshWrap);
            // Odak anahtarda kalsın: iki hâlde de çizilir, klavye akışı kopmaz.
            const again = freshWrap.querySelector('[data-run-more]');
            if (again) again.focus({ preventScroll: true });
          }
        }
        return;
      }
    });

    // gönder / durdur
    $('#btnSend').onclick = () => {
      if (activeChat() && isChatBusy(activeChat().id)) { stopStream(); return; }
      const text = ($('#input').value || '').trim();
      if (text.startsWith('/btw')) {
        const q = text.slice(4).trim();
        $('#input').value = '';
        autoGrow();
        openBtwDrawer(q);
        if (q) askBtwQuestion(q);
        return;
      }
      if (text === '/learn') { $('#input').value = ''; autoGrow(); openSettings('bellek'); return; }
      if (text === '/goal') { $('#input').value = ''; autoGrow(); startGoalMode(); return; }
      if (text === '/boost') { $('#input').value = ''; autoGrow(); triggerBoostMode(); return; }
      if (text === '/compact') { $('#input').value = ''; autoGrow(); triggerCompaction(); return; }
      if (text === '/diff') { $('#input').value = ''; autoGrow(); if (window.RemonaSideDock) window.RemonaSideDock.enter('git'); return; }
      if (text === '/voice') { $('#input').value = ''; autoGrow(); toggleVoice(); return; }
      if (text === '/tree' || text === '/arch' || text === '/flow') { $('#input').value = ''; autoGrow(); openArchitectureTree(); return; }
      // Besteci temizliği sendMessage içinde, gönderim KESİNLEŞTİKTEN sonra
      // yapılır: köprü yoksa/hatalıysa yazılan metin kaybolmaz.
      sendMessage($('#input').value);
    };

    // textarea
    const input = $('#input');
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        // Akış sürerken Enter mesajı önce KOŞUYA iletir (steer — ajan mesajı
        // sürdürdüğü işin içinde ele alır); koşu iletimi kabul etmiyorsa
        // kuyruğa alınır. Düğme yine durdurur.
        const cur = activeChat();
        if (cur && isChatBusy(cur.id)) {
          // Metin ÖNCE temizlenir (yazılan hemen kuyruğa girmiş gibi davranır),
          // ama kuyruk/iletim kabul etmezse AYNEN geri konur: çağrı async'tir ve
          // sonucu beklenmeden silmek, kuyruk modülü yokken yazılan mesajı
          // kaybettiriyordu (enqueueFollowUp'ın "metin kaybolmaz" sözü tutmuyordu).
          const pending = input.value;
          input.value = '';
          autoGrow();
          enqueueFollowUp(cur, pending).then((ok) => {
            if (ok || !pending) return;
            // Kullanıcı bu arada yazmaya devam ettiyse geri gelen metin öne konur.
            input.value = input.value ? pending + '\n' + input.value : pending;
            autoGrow();
            input.focus();
          });
          return;
        }
        $('#btnSend').click();
        return;
      }
      // @ / / tetikleri (reMona ipucu satırı: "@ bağlam · / komutlar"):
      // yalnız satır başında ya da boşluktan sonra açılır — e-posta/URL içindeki
      // "@" ve "ve/veya" gibi metinler menü açmasın. "/" komut paletini açar.
      if (e.key === '@' || e.key === '/' || e.key === "$") {
        const pos = Number(input.selectionStart) || 0;
        const prev = pos > 0 ? String(input.value || '')[pos - 1] : '';
        if (prev && !/\s/.test(prev)) return;
        e.preventDefault();
        if (e.key === '/') { if (window.RemonaPalette) window.RemonaPalette.open(); return; }
        // $ yalnız beceri görünümünü açar (aynı palet; reMona skillShortcut).
        openAddMenu(true, e.key === "$" ? 'skills' : 'all');
      }
    });
    input.addEventListener('input', () => { autoGrow(); scheduleCtxUsage(); });

    // ── görsel ekleri: yapıştır / sürükle-bırak / dosya seç ──
    // Ctrl+V ile panodaki görsel; metin yapıştırma normal akışta kalır.
    input.addEventListener('paste', async (e) => {
      const items = (e.clipboardData && e.clipboardData.items) || [];
      const files = [];
      for (const it of items) {
        if (it.kind === 'file') {
          const f = it.getAsFile();
          if (f && /^image\//.test(f.type || '')) files.push(f);
        }
      }
      if (!files.length) return; // düz metin: varsayılan davranış
      e.preventDefault();
      const c = viewOf(); // taslakta da görsel eklenebilir (gönderince devredilir)
      if (c) await addAttachments(c, files);
    });

    // sürükle-bırak: besteci kutusu vurgulanır; bırakınca eklenir.
    const cbox = $('.composer-box');
    if (cbox) {
      cbox.addEventListener('dragover', (e) => { e.preventDefault(); cbox.classList.add('drag-over'); });
      cbox.addEventListener('dragleave', (e) => {
        if (!cbox.contains(e.relatedTarget)) cbox.classList.remove('drag-over');
      });
      cbox.addEventListener('drop', async (e) => {
        e.preventDefault();
        cbox.classList.remove('drag-over');
        const c = viewOf();
        const files = (e.dataTransfer && e.dataTransfer.files) || [];
        if (!c || !files.length) return;
        const imgs = [...files].filter((f) => ATT_MIMES.includes(f.type) || /^image\//.test(f.type || ''));
        const others = [...files].filter((f) => !imgs.includes(f));
        if (imgs.length) await addAttachments(c, imgs);
        if (others.length) await addTextAttachments(c, others);
      });
    }

    // ── hedef (Goal) · iş akışı (Workflow) ───────────────────────────────
    //
    // Hedef: sohbete sabitlenir ve her coder koşusunda görev metninin başına
    // "HEDEF" notu olarak eklenir (payload kurulumu). İş akışı: adımlı çalışma
    // şablonu besteciye yazılır.
    async function editGoal(c) {
      const cur = String(c.goal || '');
      const val = await ask({
        title: 'Görev hedefi',
        text: 'Bu hedef her coder turunda modele hatırlatılır. Boş bırakıp Tamam derseniz hedef kaldırılır.',
        value: cur,
        okLabel: 'Kaydet',
      });
      if (val === null) return;
      const next = String(val).trim();
      if (next) c.goal = next; else delete c.goal;
      persist();
      renderChat();
      toast(next ? 'Hedef kaydedildi — her turda modele hatırlatılacak' : 'Hedef kaldırıldı');
    }

    const WORKFLOWS = [
      {
        id: 'feature',
        label: 'Özellik ekle',
        hint: 'keşif → plan → uygulama → doğrulama',
        text: 'Şu özelliği ekle: <ne eklenecek>.\n\nAdımlar:\n1) Keşif: ilgili dosyaları oku, mevcut desenleri çıkar.\n2) Plan: değişecek dosyaları ve yaklaşımı kısa listele.\n3) Uygulama: değişiklikleri yap; desenlere uy.\n4) Doğrulama: proje kontrollerini çalıştır, sonucu raporla.',
      },
      {
        id: 'debug',
        label: 'Hata ayıkla',
        hint: 'belirti → kök neden → düzeltme → doğrulama',
        text: 'Şu hatayı ayıkla: <belirti / hata metni>.\n\nAdımlar:\n1) Belirtiyi yeniden üret (komut/girdi).\n2) Kök nedeni bul: ilgili kod yollarını oku, kanıt topla.\n3) En küçük düzeltmeyi uygula.\n4) Doğrula: hatanın gittiğini kanıtla, yan etkileri kontrol et.',
      },
      {
        id: 'test',
        label: 'Test ekle',
        hint: 'mevcut testleri bul → boşlukları kapat → koştur',
        text: 'Şu alan için test ekle: <modül / davranış>.\n\nAdımlar:\n1) Mevcut test düzenini ve komutu bul.\n2) Eksik davranışları kapsayan testler yaz.\n3) Testleri koştur; kırılan varsa nedenini raporla.',
      },
    ];

    function insertIntoComposer(text) {
      const inp = $('#input');
      if (!inp) return;
      const cur = String(inp.value || '');
      inp.value = cur ? cur.replace(/\s*$/, '') + '\n\n' + text : text;
      inp.dispatchEvent(new Event('input'));
      inp.focus();
      const end = inp.value.length;
      try { inp.setSelectionRange(end, end); } catch { /* textarea hazır değil */ }
    }

    async function insertWorkflow() {
      const pick = await pickList({
        title: 'İş akışı ekle',
        options: WORKFLOWS.map((w) => ({ value: w.id, label: w.label, hint: w.hint, icon: 'flow' })),
      });
      if (!pick) return;
      const wf = WORKFLOWS.find((w) => w.id === pick);
      if (wf) insertIntoComposer(wf.text);
    }

    // ── Ekle (+) menüsü — reMona "+" yüzeyi ──────────────────────────────
    // Üç görünüm tek palet: EKLE (bağlam eylemleri), EKLENTİLER (kurulumla
    // gelen paketler + çalışma alanı JS eklentileri) ve BECERİLER. Alt şerit
    // @ / $ düğmeleriyle görünüm süzülür; arama ada+açıklamaya bakar. Seçilen
    // eklenti/beceri sohbete ÇİP olarak eklenir (chat.caps) ve her turda
    // modele "SEÇİLEN YETENEKLER" notu olarak gider (renderer/caps.js).
    const attMenu = $('#attMenu');
    const capApi = (name) => {
      const a = window.remona;
      return a && typeof a[name] === 'function' ? a[name] : null;
    };
    async function callCapApi(name, ...args) {
      const fn = capApi(name);
      if (!fn) return null;
      try { return await fn(...args); } catch { return null; }
    }

    function toggleCap(cap) {
      const v = viewOf();
      if (!v || !window.RemonaCaps) return false;
      const r = RemonaCaps.toggle(v.caps, cap);
      v.caps = r.list;
      v.updatedAt = Date.now();
      persist();
      renderCapStrip();
      return r.added;
    }
    function detachCap(kind, key) {
      const v = viewOf();
      if (!v || !window.RemonaCaps) return;
      const want = kind + ':' + key;
      v.caps = RemonaCaps.normalize(v.caps).filter((c) => RemonaCaps.keyOf(c) !== want);
      v.updatedAt = Date.now();
      persist();
      renderCapStrip();
      if (attMenu && !attMenu.hidden) {
        renderCapLists();
        filterAddMenu($('#attSearch') ? $('#attSearch').value : '');
      }
    }

    // Satır çizimi TEK yerde: plugin ve beceri listeleri aynı biçimi paylaşır.
    function capRowHTML(c) {
      const on = capsOf(viewOf()).some((x) => RemonaCaps && RemonaCaps.keyOf(x) === c.kind + ':' + c.key);
      const desc = c.desc || (c.kind === 'skill' ? 'beceri talimatı' : 'eklenti');
      // reMona XUt satırı: ikon · ad (sabit) · açıklama (tek satır, kırpılır).
      return `<button type="button" role="option" aria-selected="${on}" class="cap-row${on ? ' is-on' : ''}" data-cap="${esc(c.kind)}" data-key="${esc(c.key)}" data-hay="${esc((c.name + ' ' + desc + ' ' + (c.skills || []).join(' ') + ' ' + c.key).toLowerCase())}" title="${esc(desc)}">
        <span class="cap-logo" style="--cap-hue:${c.hue == null ? capHueFor(c.key) : c.hue}" aria-hidden="true">${ICON(c.icon || capIconFor(c.key, c.kind), 14)}</span>
        <b class="cap-name">${esc(c.name)}</b>
        <small class="cap-desc">${esc(desc)}</small>
        ${on ? '<span class="cap-check" aria-hidden="true">' + ICON('check', 13) + '</span>' : ''}
      </button>`;
    }

    function renderSkills(q) {
      const box = $('#capSkillList');
      if (!box) return;
      if (!capData.skills) { box.innerHTML = '<div class="cap-loading dim">beceriler yükleniyor…</div>'; return; }
      const needle = String(q || '').trim().toLowerCase();
      let rows = capData.skills;
      if (needle) rows = rows.filter((c) => (c.name + ' ' + c.desc + ' ' + c.source).toLowerCase().includes(needle));
      const total = rows.length;
      rows = rows.slice(0, 80);
      if (!total) { box.innerHTML = '<div class="cap-loading dim">eşleşen beceri yok</div>'; return; }
      box.innerHTML = rows.map(capRowHTML).join('')
        + (total > rows.length ? '<div class="cap-more dim">' + (total - rows.length) + ' beceri daha var — aramayı daraltın</div>' : '');
    }

    function renderCapChats(q) {
      const box = $('#capChatList');
      if (!box) return;
      const needle = String(q || '').trim().toLowerCase();
      const me = viewOf();
      const rows = sortedChats()
        .filter((c) => !c.archived && (!me || c.id !== me.id))
        .filter((c) => !needle || ((c.title || '') + ' ' + (c.mode === 'agent' ? 'coder' : 'sohbet')).toLowerCase().includes(needle))
        .slice(0, 8);
      box.innerHTML = rows.length ? rows.map((c) => `
        <button type="button" class="cap-row cap-chat" data-chat="${esc(c.id)}" data-hay="${esc(((c.title || '') + ' sohbet coder').toLowerCase())}">
          <span class="cap-logo" style="--cap-hue:${c.mode === 'agent' ? 262 : 196}" aria-hidden="true">${ICON(c.mode === 'agent' ? 'bolt' : 'chat', 14)}</span>
          <b class="cap-name">${esc(c.title || 'Yeni sohbet')}</b>
          <small class="cap-desc">${c.mode === 'agent' ? 'Coder · bu sohbete geç' : 'Sohbet · bu sohbete geç'}</small>
        </button>`).join('') : '<div class="cap-loading dim">eşleşen sohbet yok</div>';
    }

    // renderFiles — reMona "files" bölümü: çalışma alanı dizininden süzülmüş
    // dosya yolları. Seçmek besteciye `@yol` bahsi yazar (ajan yolu kendisi
    // okur); içerik paletten OKUNMAZ.
    function renderFiles(q) {
      const box = $('#capFileList');
      if (!box) return;
      if (!capWorkspace()) { box.innerHTML = '<div class="cap-loading dim">dosya araması için bir çalışma alanı seçin</div>'; return; }
      if (!capData.files) { box.innerHTML = '<div class="cap-loading dim">dosyalar yükleniyor…</div>'; return; }
      const needle = String(q || '').trim().toLowerCase();
      const all = capData.files;
      const rows = needle ? all.filter((f) => f.toLowerCase().includes(needle)).slice(0, 30) : all.slice(0, 40);
      if (!rows.length) { box.innerHTML = '<div class="cap-loading dim">eşleşen dosya yok</div>'; return; }
      box.innerHTML = rows.map((rel) => {
        const name = rel.split('/').pop();
        const dir = rel.slice(0, Math.max(0, rel.length - name.length - 1));
        return `<button type="button" role="option" aria-selected="false" class="cap-row cap-file" data-file="${esc(rel)}" data-hay="${esc(rel.toLowerCase())}" title="${esc(rel)} — besteciye @bahis olarak ekle">
          <span class="cap-logo" style="--cap-hue:198" aria-hidden="true">${ICON('file', 14)}</span>
          <b class="cap-name">${esc(name)}</b>
          <small class="cap-desc">${esc(dir || rel)}</small>
        </button>`;
      }).join('') + (capData.files.length > rows.length && needle
        ? '<div class="cap-more dim">' + (capData.files.length > 4000 ? '4000+ dosya' : capData.files.length + ' dosya') + ' — aramayı daraltın</div>'
        : '');
    }

    function renderCapLists() {
      const pl = $('#capPlugList');
      if (pl) {
        if (!capData.plugins) pl.innerHTML = '<div class="cap-loading dim">yetenekler yükleniyor…</div>';
        else if (!capData.plugins.length) pl.innerHTML = '<div class="cap-loading dim">kurulu eklenti yok — Ayarlar → Eklentiler</div>';
        else pl.innerHTML = capData.plugins.map(capRowHTML).join('');
      }
      const q = $('#attSearch') ? $('#attSearch').value : '';
      renderFiles(q);
      renderSkills(q);
      renderCapChats(q);
    }

    // loadCaps — palet ilk açılışta üç kaynağı PARALEL okur. Kaynak yoksa
    // (eski araç) bölüm sessizce boş kalır; menü yine çalışır. 60 sn tazelik
    // yeterli: paket aç/kapat Ayarlar'da yapılır, palet yeniden açılınca görür.
    async function loadCaps(force = false) {
      if (capData.loading) return capData.loading;
      if (!force && capData.plugins && Date.now() - capData.at < 60000) return;
      const ws = capWorkspace();
      capData.loading = (async () => {
        const [sk, wp, wf] = await Promise.all([
          callCapApi('skillsList', ws),
          callCapApi('pluginsList', ws),
          ws ? callCapApi('workspaceFiles', ws, { limit: 4000 }) : Promise.resolve(null),
        ]);
        const plugins = [];
        for (const p of (wp && Array.isArray(wp.plugins) ? wp.plugins : [])) {
          if (!p || !p.name) continue;
          const n = Array.isArray(p.tools) ? p.tools.length : 0;
          plugins.push({
            kind: 'plugin', key: 'ws:' + p.name, name: String(p.name),
            desc: (n ? n + ' araç · ' : '') + (p.prompt ? 'istem katkısı' : 'çalışma alanı eklentisi'),
            icon: 'plugin', hue: 282, seed: false, enabled: true, ws: true,
          });
        }
        const skills = (sk && Array.isArray(sk.skills) ? sk.skills : [])
          .filter((x) => x && x.name && x.enabled !== false)
          .map((x) => ({
            kind: 'skill', key: String(x.name), name: String(x.name),
            desc: String(x.description || ''), icon: 'book', hue: 168,
            source: String(x.source || ''),
          }));
        // Öne çıkanlar önce, kalanlar ada göre (CAP_ORDER yalnız görünüm).
        plugins.sort((a, b) => {
          const ia = CAP_ORDER.indexOf(a.key);
          const ib = CAP_ORDER.indexOf(b.key);
          if (ia !== ib) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
          return a.name.localeCompare(b.name);
        });
        capData.plugins = plugins;
        capData.skills = skills;
        capData.files = (wf && wf.ok && Array.isArray(wf.files)) ? wf.files : [];
        capData.fileRoot = (wf && wf.root) || ws;
        capData.at = Date.now();
      })().finally(() => { capData.loading = null; });
      return capData.loading;
    }

    const CAP_MODES = ['context', 'plugins', 'skills'];
    function setCapMode(mode) {
      capMode = CAP_MODES.includes(mode) ? mode : 'all';
      for (const b of $$('#attMenu .cap-mode')) {
        b.setAttribute('aria-pressed', b.dataset.capmode === capMode ? 'true' : 'false');
      }
    }

    function openAddMenu(focusSearch = true, mode = 'all') {
      if (!attMenu) return;
      const igRow = attMenu.querySelector('button[data-add="imagegen"] .att-main small');
      if (igRow) {
        igRow.textContent = state.config.imageGen
          ? 'şu an AÇIK — kapatmak için tıkla, sağ tık ayarları açar'
          : 'şu an KAPALI — açmak için tıkla, sağ tık ayarları açar';
      }
      setCapMode(mode);
      attMenu.hidden = false;
      $('#btnAttach').setAttribute('aria-expanded', 'true');
      const s = $('#attSearch');
      if (s) s.value = '';
      renderCapLists();
      filterAddMenu('');
      if (focusSearch && s) setTimeout(() => s.focus(), 20);
      void loadCaps().then(() => {
        renderCapLists();
        filterAddMenu($('#attSearch') ? $('#attSearch').value : '');
      });
    }
    function closeAddMenu() {
      if (!attMenu || attMenu.hidden) return;
      attMenu.hidden = true;
      $('#btnAttach').setAttribute('aria-expanded', 'false');
    }
    // capQuery — son çizilen arama metni. Her tuşta 80+ satırı yeniden
    // basmamak için listeler YALNIZ sorgu değişince yeniden çizilir; görünüm
    // düğmeleri aynı sorguda yalnız gizleme/gösterme yapar.
    let capQuery = null;
    function filterAddMenu(q) {
      const needle = String(q || '').trim().toLowerCase();
      if (attMenu) attMenu.classList.toggle('is-search', !!needle);
      // Beceri ve sohbet satırları aramaya göre YENİDEN çizilir: beceri
      // kataloğu 300+ olabilir, ilk 80 satırla sınırlı arama yanlış sonuç verirdi.
      if (needle !== capQuery) {
        capQuery = needle;
        renderFiles(needle);
        renderSkills(needle);
        renderCapChats(needle);
      }
      let visible = 0;
      for (const sec of attMenu.querySelectorAll('.att-sec')) {
        const modes = String(sec.dataset.modes || '').split(/\s+/).filter(Boolean);
        const onSearchOnly = sec.dataset.onsearch === '1';
        const onMode = (capMode === 'all' || modes.includes(capMode))
          && (!onSearchOnly || !!needle || capMode !== 'all');
        let n = 0;
        let el = sec.nextElementSibling;
        while (el && !el.classList.contains('att-sec')) {
          if (el.matches('button.att-row')) {
            const hay = ((el.dataset.hay || '') + ' ' + el.textContent).toLowerCase();
            const on = onMode && (!needle || hay.includes(needle));
            el.hidden = !on;
            if (on) n++;
          } else if (el.classList.contains('cap-list')) {
            let shown = 0;
            if (onMode) {
              for (const row of el.querySelectorAll('[data-hay]')) {
                const hay = String(row.dataset.hay || row.textContent || '').toLowerCase();
                const on = !needle || hay.includes(needle);
                row.hidden = !on;
                if (on) shown++;
              }
            }
            el.hidden = !onMode || shown === 0;
            n += shown;
          }
          el = el.nextElementSibling;
        }
        sec.hidden = n === 0;
        visible += n;
      }
      const empty = attMenu.querySelector('.att-empty');
      if (empty) empty.hidden = visible > 0;
    }
    $('#btnAttach').onclick = (e) => {
      e.stopPropagation();
      if (attMenu.hidden) openAddMenu(); else closeAddMenu();
    };
    const attSearchEl = $('#attSearch');
    if (attSearchEl) {
      attSearchEl.addEventListener('input', (e) => filterAddMenu(e.target.value));
      attSearchEl.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { closeAddMenu(); return; }
        // reMona seçim listesi: Enter/Tab ilk eşleşen satırı seçer (klavyeyle
        // palet kullanılabilsin; seçim sonrası odak besteciye döner).
        if (e.key !== 'Enter' && e.key !== 'Tab') return;
        const rows = $$('#attMenu .cap-row').filter((r) => !r.hidden && r.offsetParent !== null);
        if (!rows.length) return;
        e.preventDefault();
        rows[0].click();
      });
    }
    // Görünüm düğmeleri: aynı düğmeye ikinci basış "tümü"ne döner; imleç
    // arama kutusunda kalır ki seçim klavyeyle sürsün.
    for (const b of document.querySelectorAll('#attMenu .cap-mode')) {
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setCapMode(capMode === b.dataset.capmode ? 'all' : b.dataset.capmode);
        const sInp = $('#attSearch');
        filterAddMenu(sInp ? sInp.value : '');
        if (sInp) sInp.focus();
        void loadCaps().then(() => {
          renderCapLists();
          filterAddMenu($('#attSearch') ? $('#attSearch').value : '');
        });
      });
    }

    // insertAtCursor — seçim varsa onun üzerine yazar; imleç metnin sonuna
    // kayar ve besteci input olayıyla büyür (autoGrow + bağlam sayacı).
    function insertAtCursor(text) {
      const inp = $('#input');
      if (!inp) return;
      const start = Number.isFinite(Number(inp.selectionStart)) ? Number(inp.selectionStart) : String(inp.value || '').length;
      const end = Number.isFinite(Number(inp.selectionEnd)) ? Number(inp.selectionEnd) : start;
      inp.value = String(inp.value || '').slice(0, start) + text + String(inp.value || '').slice(end);
      inp.dispatchEvent(new Event('input'));
      const pos = start + text.length;
      try { inp.setSelectionRange(pos, pos); } catch { /* textarea hazır değil */ }
      inp.focus();
    }

    attMenu.addEventListener('click', async (e) => {
      // Dosya satırı: @bahis olarak besteciye yazılır (reMona dosya mention'ı).
      const fileRow = e.target.closest('[data-file]');
      if (fileRow) {
        e.preventDefault();
        const rel = fileRow.dataset.file;
        closeAddMenu();
        if (rel) insertAtCursor('@' + rel + ' ');
        return;
      }
      // Sohbet satırı: context aramasında çıkar, tıklayınca o sohbete geçer.
      const chatRow = e.target.closest('[data-chat]');
      if (chatRow) {
        e.preventDefault();
        const id = chatRow.dataset.chat;
        closeAddMenu();
        if (id) selectChat(id);
        return;
      }
      // Yetenek satırı: çipi ekle/çıkar (✓ + besteci üstündeki şerit anında
      // geri bildirimdir).
      const capRow = e.target.closest('[data-cap]');
      if (capRow) {
        e.preventDefault();
        const kind = capRow.dataset.cap;
        const key = capRow.dataset.key;
        const pool = kind === 'plugin' ? (capData.plugins || []) : (capData.skills || []);
        const cap = pool.find((c) => c.key === key);
        if (!cap) return;
        toggleCap(cap);
        // Liste yeniden çizilir: satırın ✓ durumu palet sonraki açılışta da
        // doğru olsun (kapalıyken de DOM güncel kalır).
        renderCapLists();
        filterAddMenu($('#attSearch') ? $('#attSearch').value : '');
        // reMona sözleşmesi (SGt · onSelect): seçim paleti KAPATIR ve odak
        // besteciye döner. Palet açık kalınca yazılan mesaj arama kutusuna
        // gidiyor, gönderim hiç başlamıyordu ("+ ile beceri seçtim, mesaj
        // gitmiyor"). Seçim çipte yaşar; birden çok yetenek için palet
        // yeniden açılır.
        closeAddMenu();
        focusComposer();
        return;
      }
      const b = e.target.closest('button[data-add]');
      if (!b) return;
      closeAddMenu();
      const c = viewOf();
      if (!c) return;
      switch (b.dataset.add) {
        case 'image':
          $('#attInput').click();
          return;
        case 'text': $('#ctxInput').click(); return;
        case 'goal': await editGoal(c); return;
        case 'workflow': await insertWorkflow(); return;
        case 'imagegen': await toggleImageGenQuick(); return;
        case 'automations': openSettings('gorevler'); return;
        default: return;
      }
    });
    // Seçilen yetenek çipini kaldır (delege: şerit her çizimde yeniden doğar).
    const capStripEl = $('#capStrip');
    if (capStripEl) {
      capStripEl.addEventListener('click', (e) => {
        const rm = e.target.closest('[data-cap-rm]');
        if (!rm) return;
        const raw = String(rm.dataset.capRm || '');
        const cut = raw.indexOf(':');
        if (cut <= 0) return;
        detachCap(raw.slice(0, cut), raw.slice(cut + 1));
      });
    }
    attMenu.addEventListener('contextmenu', (e) => {
      const b = e.target.closest('button[data-add="imagegen"]');
      if (!b) return;
      e.preventDefault();
      closeAddMenu();
      openSettings('gorsel');
    });
    // DİKKAT: `input.value = ''` FileList'i YERİNDE boşaltır — `e.target.files`
    // referansı tutulup sonra okunursa liste boş görünür ve seçim sessizce
    // kaybolur (dosya seçici hiçbir şey yapmıyor gibi görünüyordu). Bu yüzden
    // dosyalar ÖNCE diziye kopyalanır, sonra giriş temizlenir.
    $('#attInput').onchange = async (e) => {
      const c = viewOf();
      const files = Array.from(e.target.files || []);
      e.target.value = ''; // aynı dosya yeniden seçilebilsin
      if (c && files.length) await addAttachments(c, files);
    };
    $('#ctxInput').onchange = async (e) => {
      const c = viewOf();
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (c && files.length) await addTextAttachments(c, files);
    };

    // ek şeridi: küçük resme tıkla → büyüt, metin çipine tıkla → önizleme, × → kaldır
    $('#attStrip').addEventListener('click', async (e) => {
      const c = viewOf();
      if (!c) return;
      const rm = e.target.closest('[data-att-rm]');
      if (rm) { await removeAttachment(c, Number(rm.dataset.attRm)); return; }
      const ctxOpen = e.target.closest('[data-ctx-open]');
      if (ctxOpen) {
        const att = pendOf(c)[Number(ctxOpen.dataset.ctxOpen)];
        if (att && att.id) {
          const url = await attachmentDataUrl(att);
          const m = /^data:[^;]+;base64,(.*)$/.exec(url || '');
          if (m) openFileModal(att.name || 'dosya', b64DecodeUtf8(m[1]));
          else toast('Dosya bulunamadı', 'err');
        }
        return;
      }
      const open = e.target.closest('[data-att-open]');
      if (open) {
        const list = pendOf(c);
        const imgs = list.map((a, i) => ({ a, i })).filter((x) => x.a.kind !== 'text');
        const items = [];
        for (const x of imgs) items.push({ url: (await attachmentDataUrl(x.a)) || '', name: x.a.name, sub: attMeta(x.a) });
        const at = Math.max(0, imgs.findIndex((x) => x.i === Number(open.dataset.attOpen)));
        if (items[at] && items[at].url) openGallery(items, at);
        else toast('Görsel dosyası bulunamadı', 'err');
      }
    });

    // görsel büyütme katmanı: arka plana ya da ×'e tıkla → kapat
    $('#imgLightbox').addEventListener('click', (e) => {
      if (e.target.closest('#imgLightboxPrev')) { lbStep(-1); return; }
      if (e.target.closest('#imgLightboxNext')) { lbStep(1); return; }
      if (e.target.id === 'imgLightbox' || e.target.closest('#imgLightboxClose')) closeLightbox();
    });

    // coder ekstraları (taslakta da ayarlanabilir: gönderilecek göreve işler)
    $('#btnWs').onclick = async () => {
      const c = viewOf();
      if (!c) return;
      // AÇILAN HER KLASÖR BİR PROJEDİR: seçilen klasör projeye dönüşür ve bu
      // göreve bağlanır (çalışma alanı = proje klasörü, tek doğruluk kaynağı).
      const p = await createProjectFromFolder('Klasör seç (bu klasör bir proje olur)');
      if (!p) return;
      c.projectId = p.id;
      c.workspace = projectPrimaryRoot(p) || c.workspace;
      persist();
      renderChat();
    };
    // çalıştırma ayarları popover'ı (model · efor · arama)
    $('#btnRunCfg').onclick = (e) => {
      e.stopPropagation();
      const menu = $('#runCfgMenu');
      const opening = menu.hidden;
      // Kapanış TEK yoldan (closeRunCfgMenu): doğrudan `menu.hidden = true`
      // yazmak süzgeci sıfırlayan temizliği atlıyordu.
      if (!opening) { closeRunCfgMenu(); return; }
      menu.hidden = false;
      e.currentTarget.setAttribute('aria-expanded', 'true');
      applyFly(false);             // her açılışta sağlayıcı menüsü kapalı gelir
      // Liste, SEÇİLİ modelin sağlayıcısıyla açılır: başlık "hangi modeldeyim"
      // sorusunu ilk bakışta yanıtlar (kullanıcı sağlayıcı değiştirip model
      // seçmeden kapatırsa bir sonraki açılış yine buraya döner).
      const P = PROV();
      const cur = pickModel();
      rcProvPid = ((P && P.providerOfModel(cur)) || {}).id || rcProvPid;
      modelSig = '';
      renderModels(true);          // menü açılınca model listesini tazele
      renderRunCfgEffort(viewOf()); // efor kaydırıcısı seçili modelin merdiveniyle
      replay(menu, 'anim-in', 520); // satırlar sırayla belirir
      modelCursor = -1;            // her açılışta imleç sıfırdan başlar
    };
    // Sağlayıcı başlığı: tıkla → menüyü aç/kapa. Fareyle üzerine gelmek de
    // açar (reMona düzeni) — klavyede → ya da Enter aynı yolu işletir.
    $('#rcProvBtn').onclick = (e) => {
      e.stopPropagation();
      toggleProvFly();
    };
    $('#rcProvBtn').addEventListener('mouseover', () => { if (!rcFlyOpen) openProv('', {}); });
    // Sağlayıcı menüsü satırları: sağlayıcı seçer (liste onun modellerine
    // döner), "Modelleri yönet" ayar panelini açar.
    $('#rcProvFly').addEventListener('click', (e) => {
      const row = e.target.closest('.rc-prov');
      if (!row || row.disabled) return;
      e.stopPropagation();
      if (row.classList.contains('rc-manage')) return openProvidersFromMenu();
      pickProvider(row.dataset.pid);
    });
    $('#rcProvFly').addEventListener('mousemove', (e) => {
      // Fare satırın üzerine gelince klavye imleci de oraya çekilir: imleç
      // görünür kalır, Enter yine geçerli satırı çalıştırır.
      const row = e.target.closest('.rc-prov[data-idx]');
      if (!row) return;
      const i = Number(row.dataset.idx);
      if (!Number.isFinite(i) || i === modelCursor) return;
      modelCursor = i;
      paintCursor();
    });
    // model seçimi (taslakta da çalışır: gönderilecek sohbetin modeli).
    $('#rcModelList').addEventListener('click', (e) => {
      const row = e.target.closest('.rc-model[data-mid]');
      if (row) return selectModelRow(viewOf(), row.dataset.mid);
    });
    // Fare model listesine girince sağlayıcı menüsü kapanır (başlık menüsü
    // kendi hover'ında açık kalır).
    $('#rcModelList').addEventListener('mouseover', () => {
      if (rcFlyOpen) applyFly(false);
    });
    $('#rcModelList').addEventListener('mousemove', (e) => {
      const row = e.target.closest('.rc-model[data-idx]');
      if (!row) return;
      const i = Number(row.dataset.idx);
      if (!Number.isFinite(i) || i === modelCursor) return;
      modelCursor = i;
      paintCursor();
    });
    // Süzgeç çipi: tıkla → süzgeci temizle (Esc ile aynı yol).
    $('#rcFilterClear').addEventListener('click', (e) => {
      e.stopPropagation();
      clearModelFilter();
    });
    wireEffortSlider();

    // izin modu seçici (plan / ask / build / full access) — tek seçimli liste
    $('#btnPerm').onclick = (e) => {
      e.stopPropagation();
      const c = viewOf();
      if (!c || c.mode !== 'agent') return;
      if (!$('#permMenu').hidden) { closePermMenu(); return; }
      $('#permMenu').hidden = false;
      $('#btnPerm').setAttribute('aria-expanded', 'true');
      renderPermMenu(c);   // seçili satır ✓ + imleç
    };
    $('#permMenu').addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-perm]');
      if (!b) return;
      closePermMenu();
      const c = viewOf();
      if (!c) return;
      // Full access'e yükseltme onay diyaloğundan geçer; reddedilirse mod sabit kalır.
      await setPermMode(c, b.dataset.perm);
    });
    // İzin profili menüsü (B04): moddan BAĞIMSIZ, yalnız daraltıcı tavan.
    const pbtn = $('#btnPermProfile');
    if (pbtn) pbtn.onclick = (e) => {
      e.stopPropagation();
      const c = viewOf();
      if (!c || c.mode !== 'agent') return;
      if (!$('#permProfileMenu').hidden) { closePermProfileMenu(); return; }
      closePermMenu();
      $('#permProfileMenu').hidden = false;
      pbtn.setAttribute('aria-expanded', 'true');
      renderPermProfileMenu(c);
    };
    if ($('#permProfileMenu')) $('#permProfileMenu').addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-permprof]');
      if (!b) return;
      closePermProfileMenu();
      const c = viewOf();
      if (!c) return;
      await setPermProfile(c, b.dataset.permprof);
    });
    // Plan işaretçisi: TEK tıkla planı kapatır (reMona `a('plan-off')`). Mod
    // plana girerken saklanan önceki izin moduna döner — `ExitPlanMode`
    // sözleşmesinin aynısı; plan geçmişi yoksa "Değişiklikten önce sor"a düşer.
    const planOff = $('#btnPlanOff');
    if (planOff) planOff.onclick = async (e) => {
      e.stopPropagation();
      const c = viewOf();
      if (!c || permOf(c) !== 'plan') return;
      await setPermMode(c, PERM_MODES[c.planPrevMode] ? c.planPrevMode : 'ask');
    };
    // Bağlam pencereleri halkası: paneli açar/kapatır (dış tık ve Esc kapatır).
    $('#btnCtx').onclick = async (e) => {
      e.stopPropagation();
      if ($('#ctxPop').hidden) await openCtxPop(); else closeCtxPop();
    };
    // D12 — bağlam seçimi düğmeleri (delege: panel innerHTML'i her tazelemede
    // yeniden kurulur). Çıkar/Geri al ve Sabitle/Sabitlemeyi kaldır çiftleri
    // aria-pressed ile durumu yazar; seçim sohbet kaydına işlenir.
    $('#ctxPop').addEventListener('click', (e) => {
      const chat = activeChat();
      if (!chat) return;
      const ex = e.target.closest('[data-ctx-exclude]');
      if (ex) {
        const key = ex.getAttribute('data-ctx-exclude');
        const item = ctxItemsOf(chat).find((x) => ctxNormKey(x.key || x.id || x.path || x.name) === ctxNormKey(key));
        ctxSelSet(chat, (item && (item.path || item.name)) || key, 'excluded', !(item && item.excluded));
        return;
      }
      const pin = e.target.closest('[data-ctx-pin]');
      if (pin) {
        const key = pin.getAttribute('data-ctx-pin');
        const item = ctxItemsOf(chat).find((x) => ctxNormKey(x.key || x.id || x.path || x.name) === ctxNormKey(key));
        ctxSelSet(chat, (item && (item.path || item.name)) || key, 'pinned', !(item && item.pinned));
      }
    });
    // Görev hedefi rozeti: düzenleme diyaloğunu açar.
    const goalBtn = $('#btnGoal');
    if (goalBtn) goalBtn.onclick = () => { const c = viewOf(); if (c) editGoal(c); };

    // Bilgisayar kullanımı rozeti: kapıyı ANINDA açar/kapatır. Koşu sırasında
    // da basılabilir — kapatmak bir sonraki çağrıdan itibaren aracı modelin
    // listesinden siler (koşan turda araç şeması sabittir, o yüzden not düşer).
    const pcBtn = $('#btnComputerUse');
    if (pcBtn) {
      pcBtn.onclick = () => {
        const on = state.config.computerUse !== true;
        if (on && state.computerSupported === false) {
          toast('Bu platformda bilgisayar kullanımı yok (yalnız Windows).', 'err');
          return;
        }
        state.config.computerUse = on;
        pushComputerEnabled(on);
        persist();
        renderChat();
        toast(on ? 'Bilgisayar kullanımı açık — yalnız "Full access" modunda etkin' : 'Bilgisayar kullanımı kapatıldı', on ? 'ok' : '');
      };
    }

    // Görsel üretimi rozeti: sol tık açar/kapatır, sağ tık ayarları açar.
    const imgBtn = $('#btnImageGen');
    if (imgBtn) {
      imgBtn.onclick = () => toggleImageGenQuick();
      imgBtn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        openSettings('gorsel');
      });
    }

    // kaydırma: takip durumu + iç kaydırmalı panellerin konumu (scroll olayı
    // kabarcıklanmaz — düşünce gövdelerini ve yazma/diff panellerini yakalamak
    // için capture fazı gerekir)
    $('#messages').addEventListener('scroll', (e) => {
      const t = e.target;
      const innerKey = t && t.dataset ? (t.dataset.rbody || t.dataset.tscroll) : '';
      if (innerKey) {
        // Öğe render sırasında yerinden edilmişse (detached) geometri okunamaz
        // (clientHeight 0). Bu durumda olay KULLANICI niyeti sayılır ve
        // stick=false yazılır: eskiden 0-0-0 "dipte" sanılıp stick=true
        // kaydediliyordu — kullanıcı yukarı kaydırmış olsa bile sonraki
        // render'lar paneli dibe savuruyordu (check:toolrow).
        const detached = !t.isConnected || !t.clientHeight;
        innerScroll.set(innerKey, {
          top: t.scrollTop,
          stick: detached ? false : (t.scrollHeight - t.scrollTop - t.clientHeight <= STICK_EPS),
        });
        return;
      }
      stickBottom = nearBottom($('#messages'));
      updateScrollDown();
      if (window.RemonaTurnNav) window.RemonaTurnNav.updateActive();
    }, { passive: true, capture: true });
    $('#scrollDown').onclick = () => { const b = $('#messages'); b.scrollTop = b.scrollHeight; stickBottom = true; };

    // "En alta in" konumu besteci yüksekliğini izlesin (ekler/çok satır/dar
    // pencere); pencere yeniden boyutlanınca da tazele.
    if (window.ResizeObserver) {
      new ResizeObserver(() => syncScrollDownPos()).observe($('#composer'));
    }
    window.addEventListener('resize', () => {
      syncScrollDownPos();
      if (window.RemonaTurnNav) window.RemonaTurnNav.layout();
    });
    syncScrollDownPos();

    // çevrimdışı bandı: hiçbir kimlik yokken (ne giriş ne anahtar) görünür —
    // birincil eylem reMona girişidir.
    $('#btnRetry').onclick = async () => {
      const ok = await providersRefresh();
      if (ok) toast('Bağlantılar hazır', 'ok');
    };
    $('#btnOfflineSettings').onclick = () => openProviders();
    const obLogin = $('#btnOfflineLogin');
    if (obLogin) obLogin.onclick = () => accountLogin();

    // Not: başlık çubuğunda bağlantı rozeti/popover'ı YOKTUR (kaldırıldı) —
    // bağlantı ayarlarına giriş bu düğme ve kenar çubuğu hesabındadır.
    $('#btnSettings').onclick = () => openProviders();
    // Kenar çubuğu "Automations" ve "Plugin Marketplace" bağlantıları: ikisi de
    // ayarlarda var olan yapıyı açar (reMona düzeni böyle getirilmişti).
    //   Automations → Ayarlar › Görevler (zamanlanmış istemler),
    //   Plugin Marketplace → Ayarlar › Eklentiler (çalışma alanı eklenti kodu).
    // Tıklanınca aktif ekran sekmesi sohbete dönmez: ayarlar ekranı kendi
    // katmanıdır (settingsTab seçili gelir).
    const btnAuto = $('#btnAutomations');
    if (btnAuto) btnAuto.onclick = () => openSettings('gorevler');
    const btnMkt = $('#btnMarketplace');
    if (btnMkt) btnMkt.onclick = () => openSettings('eklentiler');
    wireAccountBlock();
    wireTitlebarTools();
    wireRemotePanel();
    wireRelayPanel();
    relayPush(); // kayıtlı genel bağlantı ayarı varsa açılışta yeniden kurulur

    // boş durum kartları / örnekler: sohbet OLUŞTURMAZ — taslak açar
    // (sohbet ancak gönder butonuna basılınca listeye girer).
    $('#emptyState').addEventListener('click', (e) => {
      const card = e.target.closest('.empty-card');
      const sample = e.target.closest('.chip.sample');
      if (card) { startDraft(card.dataset.mode || 'chat'); return; }
      if (sample) {
        startDraft(sample.dataset.mode || 'chat');
        $('#input').value = sample.dataset.text || '';
        autoGrow();
        focusComposer();
      }
    });

    // ── ayarlar ekrani (tam sayfa; sol liste bolum, sag icerik) ─────────
    // Bölüm değiştirmek bekleyen sağlayıcı düzenlemesini KAYBETMEZ: "Model
    // ayarları" bölümünden ayrılırken form yazılır (kenar çubuğundaki sağlayıcı
    // listesi zaten böyle çalışır). Aksi hâlde yapıştırılan API anahtarı,
    // panele dönüldüğünde yeniden çizilen formla birlikte siliniyordu.
    const goSettingsSection = async (name) => {
      if (settingsTab === 'modeller' && PROV() && typeof PROV().applyPending === 'function') {
        try { await PROV().applyPending(); } catch { /* yazılamadıysa kalıcı değişiklik yok */ }
      }
      selectSettingsTab(name);
    };
    $$('#settingsScreen .set-item').forEach((b) => { b.onclick = () => goSettingsSection(b.dataset.spanel); });
    // Geri donmek de kaydeder: ayarlar ekranindan cikarken yazilmamis alan
    // kalmasin (yalnizca kapatmak sessiz veri kaybiydi).
    $$('#settingsScreen [data-close-settings]').forEach((el) => {
      el.onclick = () => saveSettings();
    });
    const back = $('#btnSettingsBack');
    if (back) back.onclick = () => saveSettings();
    const cancel = $('#btnSettingsCancel');
    if (cancel) cancel.onclick = closeSettings;
    if ($('#btnSaveSettings')) $('#btnSaveSettings').onclick = () => saveSettings();
    if (window.RemonaStats) window.RemonaStats.wire();

    // Güncelleme paneli (renderer/updater.js): kararlar ana süreçte, burada
    // yalnız çizim var. toast ve ayarlar açıcısı dışarıdan verilir — terminal.js
    // ile aynı desen (modül app.js'e bağımlı olmasın).
    if (window.RemonaUpdater) window.RemonaUpdater.init({ toast, openSettings });

    // Sağlayıcılar sekmesi: katalog + kartlar (renderer/providers.js).
    if (PROV()) {
      PROV().wire();
      PROV().setOnChanged(() => {
        state.models = PROV().models();
        state.config.defaultModel = PROV().normalizeModelId(state.config.defaultModel);
        setModel(state.config.defaultModel); // son seçim tazelendi → başlamamış sohbetler devralır
        renderModels();
        updateRunCfgChip(viewOf()); // modeller gelince çip adı düzelsin
        // Efor yüzeyleri de model ayarlarından beslenir (mset.levels + uçtası).
        // Model ayarları diyaloğunda seviye eklenip çıkarılınca yalnız model
        // listesi çizilirse sohbet ekranındaki efor yüzeyi ESKİ merdivenle
        // kalıyordu (sohbet değiştirip dönünce düzelliyordu).
        renderEffortSurfaces(viewOf());
        fillRunDefaults();
        providersReadiness().then(() => {
          setProvidersStatus(state.providers.ready > 0 ? 'ok' : (state.providers.total ? 'down' : 'none'));
        }).catch(() => {});
      });
      // Sağlayıcı panelini tazeleme TEK yoldur: liste → model listesi → efor
      // yüzeyleri → hazırlık sayımı → panel. İki giriş aynı yolu kullanır (ana
      // süreç olayı + başlıktaki yenile düğmesi). Önceden yalnız olay vardı ve
      // `#btnProvReload` ölüydü; CSS'teki `#btnProvReload.spin` hiç tetiklenen
      // bir durumu anlatmıyordu.
      const refreshProvidersPanel = () => PROV().load().then(() => {
        state.models = PROV().models();
        renderModels();
        updateRunCfgChip(viewOf()); // modeller tazelendi: çip adı güncel
        // Uçtan gelen efor listesi de değişmiş olabilir: efor yüzeyleri de
        // model listesiyle birlikte tazelenir (aksi halde eski merdiven kalır).
        renderEffortSurfaces(viewOf());
        PROV().renderSettings();
        return providersReadiness().then(() => {
          setProvidersStatus(state.providers.ready > 0 ? 'ok' : (state.providers.total ? 'down' : 'none'));
        }).catch(() => {});
      }).catch(() => {});

      window.remona.onProvidersRefresh(() => { refreshProvidersPanel(); });

      // Başlıktaki "Bağlantıları ve modelleri yenile": dönüş sırasında simge
      // döner ve düğme kilitlenir (çift tıklama iki yükleme başlatmasın).
      if ($('#btnProvReload')) {
        $('#btnProvReload').onclick = () => {
          const b = $('#btnProvReload');
          if (b.disabled) return;
          b.disabled = true;
          b.classList.add('spin');
          refreshProvidersPanel().finally(() => {
            b.classList.remove('spin');
            b.disabled = false;
          });
        };
      }
    }
    // Günlük sekmesi: ana süreçteki ağ geçidi/köprü satırları.
    if ($('#btnLogClear')) $('#btnLogClear').onclick = () => { appLogLines = []; renderAppLog(); };
    if (window.remona.onAppLog) window.remona.onAppLog((rec) => appLogPush(rec));

    // Terminal takibi: ana süreçten gelen olayları bağlı sohbete bağla.
    if (window.remona.onProcEvent) window.remona.onProcEvent((ev) => pushProcEvents(ev));
    // Bildirime tıklama: pencereyi ana süreç öne alır, gezinmeyi buradan
    // yaparız (sohbetlerin sahibi renderer'dır).
    if (window.remona.onNotifyClick) window.remona.onNotifyClick((route) => { notifyClickOpen(route); });
    wireProcPanel();

    // varsayılanlar
    $('#btnPickWs').onclick = async () => {
      const dir = await pickFolder();
      if (dir) $('#inWorkspace').value = dir;
    };

    // tümleşik terminal ayarları (Genel paneli): devralma anahtarı yazı tipi
    // alanını CANLI açar/kapatır; kabuk seçimi Kaydet ile yazılır ve kayıt
    // anında panel oturumu yeniden kurar (applyTerminalSettings).
    if ($('#inInheritTerminal')) {
      $('#inInheritTerminal').onchange = () => {
        if ($('#inTerminalFont')) $('#inTerminalFont').disabled = !!$('#inInheritTerminal').checked;
      };
    }


    // genel soru modali
    $('#askOk').onclick = () => resolveAsk(true);
    $('#askCancel').onclick = () => resolveAsk(false);
    $('#modalAsk').addEventListener('click', (e) => { if (e.target === $('#modalAsk')) resolveAsk(false); });
    $('#askInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') resolveAsk(true); });

    // liste seçim modali (projeye taşı vb.)
    $('#pickList').addEventListener('click', (e) => {
      const b = e.target.closest('.pick-item');
      if (b) resolvePick(b.dataset.value);
    });
    $('#pickCancel').onclick = () => resolvePick(null);
    $('#modalPick').addEventListener('click', (e) => { if (e.target === $('#modalPick')) resolvePick(null); });

    // proje düzenleyici (ad + kaynak klasörler + ana klasör)
    if ($('#modalProject')) {
      $('#projEditorAdd').onclick = () => { addProjectEditorRoot().catch(() => {}); };
      $('#projEditorCancel').onclick = closeProjectEditor;
      $('#projEditorSave').onclick = saveProjectEditor;
      $('#projEditorDelete').onclick = () => { deleteProjectFromEditor().catch(() => {}); };
      $('#modalProject').addEventListener('click', (e) => { if (e.target === $('#modalProject')) closeProjectEditor(); });
      $('#projEditorName').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveProjectEditor(); } });
      $('#projEditorRoots').addEventListener('click', (e) => {
        const b = e.target.closest('[data-pmact]');
        if (!b || !projectEditor) return;
        const i = Number(b.dataset.pmroot);
        if (!Number.isInteger(i)) return;
        if (b.dataset.pmact === 'primary') {
          projectEditor.primary = projectEditor.roots[i] || '';
          renderProjectEditorRoots();
        } else if (b.dataset.pmact === 'remove') {
          const removed = projectEditor.roots[i];
          projectEditor.roots = projectEditor.roots.filter((_, k) => k !== i);
          if (projectEditor.primary === removed) projectEditor.primary = projectEditor.roots[0] || '';
          renderProjectEditorRoots();
        }
      });
    }

    // tam erişim onayı (izin modu yükseltme): Onayla / İptal et / Esc / dış tık
    $('#faOk').onclick = () => resolveFullAccess(true);
    $('#faCancel').onclick = () => resolveFullAccess(false);
    $('#modalFullAccess').addEventListener('click', (e) => { if (e.target === $('#modalFullAccess')) resolveFullAccess(false); });

    // İzin modu (ayarlar): Full access'e yükseltme SEÇİM ANINDA onaya bağlanır;
    // onay yoksa seçici son kabul edilen değere döner (Kaydet beklenmez).
    if ($('#inPermMode')) {
      $('#inPermMode').addEventListener('change', async () => {
        const sel = $('#inPermMode');
        const prev = sel.dataset.prevPerm || state.config.permMode || 'full';
        if (sel.value === 'full' && prev !== 'full') {
          const ok = await confirmFullAccess();
          if (!ok) { sel.value = prev; return; }
        }
        sel.dataset.prevPerm = sel.value;
      });
    }

    // Özel durum kapısı (tek kutu): kapatmak ANINDA söylenir — kullanıcı Kaydet
    // beklemeden sonucu görsün (koşu bu bayrağı her turda okur).
    if ($('#inFullAccessAsk')) {
      $('#inFullAccessAsk').addEventListener('change', () => {
        const on = $('#inFullAccessAsk').checked === true;
        toast(on
          ? 'Full access\'te özel durum onayı açık — hassas dosyalar (.env, anahtarlar) yine sorulur'
          : 'Full access\'te özel durum onayı KAPALI — bu modda onay kartı çıkmaz (yıkıcı komut reddi ve klasör sınırı sürer)',
          on ? 'ok' : 'err');
      });
    }

    // ── gömülü tarayıcı paneli ───────────────────────────────────────────
    if (window.RemonaBrowser) {
      window.RemonaBrowser.init({
        cfg: state.config.browser || {},
        saveCfg: (patch) => {
          state.config.browser = { ...(state.config.browser || {}), ...patch };
          saveDebounced();
        },
        // Tarayıcı kapsamı = sohbet: sekme oturumu sohbete yazılır, kalıcı
        // profil sohbete özel partition'da tutulur (browser.js).
        loadScope: (key) => browserScopeSession(key),
        saveScope: (key, patch) => browserScopeSave(key, patch),
        isScopeLive: (key) => browserScopeLive(key),
        // "Sayfayı sohbete gönder": sayfa özeti besteciye eklenir.
        onSendToChat: (ctx) => {
          const inp = $('#input');
          if (!inp) return;
          inp.value = (inp.value ? inp.value + '\n\n' : '') + ctx;
          autoGrow();
          focusComposer();
          toast('Sayfa bağlamı besteciye eklendi', 'ok');
        },
        // Öğe seçici: seçici hem kopyalanır hem besteciye düşer.
        onPick: async (r) => {
          const inp = $('#input');
          if (!inp) return;
          const line = '[tarayıcı seçici] ' + r.selector;
          inp.value = (inp.value ? inp.value + '\n' : '') + line;
          autoGrow();
          focusComposer();
          await copyText(r.selector);
          toast('Seçici kopyalandı ve besteciye eklendi', 'ok');
        },
        // D14 — seçilen öğe görev kaydı. Kayıt ana süreçte doğrulanır ve
        // sohbetin çalışma alanına yazılır; kayıt kurulamazsa görev metni
        // kaybolmasın diye besteciye düşer (hata görünür kalır).
        onElementTask: async (task) => {
          try {
            const res = window.remona && typeof window.remona.elementTaskSave === 'function'
              ? await window.remona.elementTaskSave(task)
              : { ok: false, error: 'kayıt kanalı yok' };
            if (res && res.ok === true && res.taskId) {
              return { ok: true, taskId: res.taskId };
            }
            const d = task && typeof task === 'object' ? task : {};
            const text = typeof d.text === 'string' ? d.text : '';
            const inp = $('#input');
            if (inp && text) {
              inp.value = (inp.value ? inp.value + '\n\n' : '') + text;
              autoGrow();
              focusComposer();
            }
            const err = (res && res.error) || 'bilinmeyen';
            toast('Görev kaydı oluşturulamadı: ' + err + ' — besteciye eklendi', 'err');
            return { ok: false, error: err };
          } catch (e) {
            const msg = String((e && e.message) || e);
            toast('Görev kaydı hatası: ' + msg, 'err');
            return { ok: false, error: msg };
          }
        },
      });
    }
    // Ajan kontrol ucu (main → renderer): komutu panelde çalıştır, sonucu dön.
    if (window.remona.onBrowserCmd) {
      window.remona.onBrowserCmd(async (req) => {
        let res;
        try {
          res = window.RemonaBrowser
            ? await window.RemonaBrowser.exec(req.cmd, req.params)
            : { ok: false, error: 'tarayıcı paneli yok' };
        } catch (err) {
          res = { ok: false, error: String((err && err.message) || err) };
        }
        window.remona.browserCmdReply(req.id, res);
      });
      // Köprü hazır işareti: ana süreç, renderer dinleyicisi kurulmadan
      // gönderilen tarayıcı komutlarını kuyruğa alır (bkz. main.js
      // waitForBrowserBridge). bindUI bitmeden gelen komut sessizce düşerdi.
      window.__remonaBrowserBridgeReady = true;
    }

    // ── alt ajanlar ──────────────────────────────────────────────────────
    const subBannerEl = $('#subBanner');
    if (subBannerEl) {
      subBannerEl.addEventListener('click', (e) => {
        if (e.target.closest('#subBackBtn') && window.RemonaSubagents) window.RemonaSubagents.handleBackClick();
      });
    }
    // Alt ajanlar: elle tanımlama UI'ı kaldırıldı — devir yalnız kullanıcı
    // açıkça isterse etkindir: görev notu modele devretmeyi hatırlatır, model
    // `subagents` kontrol aracını çağırırsa köprü koşuyu bitirir, kartlar burada
    // doğar. Aksi hâlde araç sunulmaz ve çağrı uygulanmaz.

    // ── menü klavye sözleşmesi (tek kayıt defteri) ──────────────────────
    //
    // 11 popover aynı tuş sözleşmesini konuşur (menunav.js): ↑/↓ imleç,
    // Home/End uçlar, Enter seçer, Esc kapatıp odağı açana verir, Tab kapatır.
    // Her menü kendi `close` yolunu verir; `aria-expanded` senkronu menunav'ın
    // `hidden` gözlemcisinde olduğu için dış tıklama, Esc zinciri ve kendi
    // close() çağrıları rozeti ayrı ayrı doğru bırakmak zorunda değil.
    //
    // `keys:false` olanlar (izin, efor, model listesi) imleç matematiğini
    // kendileri yürütür: filtre kutusu, alt menü ve `aria-activedescendant`
    // davranışı farklıdır — ama Esc/Tab/aria-expanded sözleşmesini onlar da
    // buradan alır.
    function wireMenuNav() {
      if (!window.RemonaMenuNav) return;
      const N = window.RemonaMenuNav;
      const reg = (menuId, trigId, opts) => {
        const menu = $('#' + menuId);
        if (!menu) return;
        N.register(Object.assign({ menu, trigger: $('#' + trigId) }, opts || {}));
      };
      reg('headerMenu', 'btnHeaderMenu', { close: () => { $('#headerMenu').hidden = true; } });
      reg('folderMenu', 'btnFolder', {
        close: () => { if (window.RemonaTitlebar) window.RemonaTitlebar.closeMenus(); },
      });
      reg('shareMenu', 'btnShare', {
        close: () => { if (window.RemonaTitlebar) window.RemonaTitlebar.closeMenus(); },
      });
      reg('attMenu', 'btnAttach', { close: () => { $('#attMenu').hidden = true; } });
      reg('accountMenu', 'sideAccount', { close: () => { $('#accountMenu').hidden = true; } });
      reg('ctxPop', 'btnCtx', { kind: 'dialog', close: closeCtxPop });
      reg('permMenu', 'btnPerm', { kind: 'listbox', keys: false, close: closePermMenu });
      reg('permProfileMenu', 'btnPermProfile', { kind: 'listbox', keys: false, close: closePermProfileMenu });
      reg('runCfgMenu', 'btnRunCfg', { kind: 'dialog', keys: false, close: closeRunCfgMenu });
    }
    wireMenuNav();

    // kısayollar + dış tıklama
    document.addEventListener('keydown', (e) => {
      // Model menüsü AÇIKKEN öncelik bu menüde: ↑/↓ imleç, Enter seçim.
      // (Esc aşağıda bu zincirde kapanır.)
      if (!$('#runCfgMenu').hidden && onModelListKey(e)) return;
      // İzin modu seçicisi de açıkken aynı sözleşme: ↑/↓/Home/End imleç,
      // Enter seçer, Esc kapatıp odağı çipe verir.
      if (!$('#permMenu').hidden && onPermListKey(e)) return;
      // Görsel önizleme açıkken ← → galeride gezinir (reMona diyaloğu).
      if (!$('#imgLightbox').hidden && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        lbStep(e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (e.key === 'Escape') {
        if (!$('#btwDrawer').hidden) { closeBtwDrawer(); return; }
        // Dikkat: lightbox `hidden` ÖZNİTELİĞİYLE kapanır (sınıf değil);
        // eski classList kontrolü her zaman doğru olduğu için Escape zinciri
        // buraya takılıyor ve modaller kapanmıyordu.
        if (!$('#imgLightbox').hidden) { closeLightbox(); return; }
        if (window.RemonaPlanGate && !$('#modalPlanGate').classList.contains('hidden')) { window.RemonaPlanGate.close(); return; }
        if ($('#modalProject') && !$('#modalProject').classList.contains('hidden')) { closeProjectEditor(); return; }
        if (!$('#modalPick').classList.contains('hidden')) { resolvePick(null); return; }
        if (!$('#modalAsk').classList.contains('hidden')) { resolveAsk(false); return; }
        if (!$('#modalFullAccess').classList.contains('hidden')) { resolveFullAccess(false); return; }
        if ($('#settingsScreen') && !$('#settingsScreen').classList.contains('hidden')) { closeSettings(); return; }
        if (!$('#modalKeys').classList.contains('hidden')) { closeKeysModal(); return; }
        const rvpMask = $('#modalRevertPreview');
        if (rvpMask && !rvpMask.classList.contains('hidden')) { closeRevertPreview(); return; }
        if (!$('#modalFile').classList.contains('hidden')) { closeFileModal(); return; }
        if (!$('#modalEditMsg').classList.contains('hidden')) { closeEditMsgModal(); return; }
        // Görev modalı DOM'a AÇILINCA eklenir (aşağıda openTaskModal): statik
        // düğüm yokken bu satır fırlatıyordu ve Escape zincirinin kalanı (üst
        // menü, çip menüleri, palet) hiç çalışmıyordu.
        const taskMask = $('#modalTask');
        if (taskMask && !taskMask.classList.contains('hidden')) { closeTaskModal(); return; }
        if (!$('#modalOnboard').classList.contains('hidden')) { /* sihirbaz Esc'le kapanmaz */ }
        if (window.RemonaPalette.isOpen()) { window.RemonaPalette.close(); return; }
        // Menüler: kapanış + odağın açan düğmeye dönmesi tek yerden (menunav).
        if (window.RemonaMenuNav) {
          RemonaMenuNav.closeEntry($('#headerMenu'));
          RemonaMenuNav.closeEntry($('#attMenu'));
        } else {
          $('#headerMenu').hidden = true;
          $('#attMenu').hidden = true;
        }
        closePermMenu();
        closeRunCfgMenu();      // aria-expanded de kapanır
      }
      // Menü tuş sözleşmesi (menunav.js): ↑/↓ · Home/End · Enter · Esc · Tab.
      // Modal zincirinden SONRA gelir — açık bir modal varsa Esc önce onu kapatır.
      if (window.RemonaMenuNav && RemonaMenuNav.key(e)) return;
      // Açık modal varsa Tab onun içinde döner (odak arkaya kaçmaz).
      if (e.key === 'Tab' && trapModalTab(e)) return;
      if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); openConnect(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); startDraft(activeScreen()); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#searchInput').focus(); }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') { e.preventDefault(); window.RemonaPalette.toggle(); }
      // Çalışma alanı seçici (yeni görev için tek klasör seçim yeri).
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        chooseWorkspaceFlow();
      }
      // Oturum geri alması Ctrl+Z DEĞİLDİR: Ctrl+Z metin kutusunun kendi geri
      // almasıdır (ajan döngüsü masaüstüsünde de ayrı bir komuttur). Bu yüzden Alt
      // ile ayrışır — Ctrl+Alt+Z geri al, Ctrl+Alt+Y yinele.
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undoLast(); }
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'y') { e.preventDefault(); redoLast(); }
      // Gömülü tarayıcı paneli / alt ajanlar
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        if (window.RemonaBrowser) window.RemonaBrowser.toggle();
      }
      // Tümleşik terminal paneli (sohbetin altındaki kabuk). Terminal gövdesi
      // odaktayken buraya ULAŞMAZ: terminal.js kendi kısayollarını
      // stopPropagation ile keser (Ctrl+J orada "satır sonu"dur).
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        if (window.RemonaTerminal) {
          const open = window.RemonaTerminal.toggle();
          const btn = $('#btnTerm');
          if (btn) {
            btn.setAttribute('aria-pressed', open ? 'true' : 'false');
            btn.classList.toggle('on', open);
          }
        }
      }
      // Model menüsü (Ctrl+M) — reMona "Open Model Menu" kısayolu.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        const btn = $('#btnRunCfg');
        if (btn) btn.click();
      }
      // Düşünme eforunu döndür (Ctrl+T) — reMona "Cycle Thought Level".
      // Gömülü tarayıcı paneli odaklıyken olay buraya gelmez: main süreç
      // Ctrl+T'yi yeni sekme olarak yakalar; sohbet bağlamı etkilenmez.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        cycleEffort();
      }
      // Sesli dikte (Ctrl+Shift+M) — Ctrl+M model menüsüne ayrıldı.
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleVoice();
      }
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#headerMenu') && !e.target.closest('#btnHeaderMenu')) $('#headerMenu').hidden = true;
      if (!e.target.closest('#permMenu') && !e.target.closest('#btnPerm')) closePermMenu();
      if (!e.target.closest('#permProfileMenu') && !e.target.closest('#btnPermProfile')) closePermProfileMenu();
      if (!e.target.closest('#runCfgMenu') && !e.target.closest('#btnRunCfg')) closeRunCfgMenu();
      if (!e.target.closest('#ctxPop') && !e.target.closest('#btnCtx')) closeCtxPop();
      if (!e.target.closest('#folderMenu') && !e.target.closest('#btnFolder') &&
          !e.target.closest('#shareMenu') && !e.target.closest('#btnShare')) {
        if (window.RemonaTitlebar) window.RemonaTitlebar.closeMenus();
      }
    });
  }

  // ── üst çubuk araç kümesi (klasör · paylaş · yardım · terminal) ────────
  //
  // reMona üst çubuğunun araçları; hepsi MEVCUT bir yüzeyi açar (yeni panel
  // eklemez — aşamalı açıklama):
  //   klasör → çalışma alanını Explorer/VS Code'da aç, yolu kopyala, klasör seç
  //   paylaş → sohbeti Markdown/JSON indir ya da JSON kopyala
  //   yardım → klavye kısayolları modalı (#modalKeys)
  //   terminal → Ayarlar → Terminal (izlenen süreçler; uygulamada etkileşimli
  //              kabuk yok, komutlar ajanın araç döngüsünde koşar)
  function wireTitlebarTools() {
    const folderBtn = $('#btnFolder');
    const folderMenu = $('#folderMenu');
    const shareBtn = $('#btnShare');
    const shareMenu = $('#shareMenu');
    const closeTbMenus = () => {
      if (folderMenu && !folderMenu.hidden) { folderMenu.hidden = true; folderBtn.setAttribute('aria-expanded', 'false'); }
      if (shareMenu && !shareMenu.hidden) { shareMenu.hidden = true; shareBtn.setAttribute('aria-expanded', 'false'); }
    };
    window.RemonaTitlebar = { closeMenus: closeTbMenus, sync: () => syncTitlebarTools() };

    // fillFolderInfo — çalışma alanı kartı (reMona oturum popover'ı): ad + tam
    // yol + son etkinlik + git dalı. Dal ANA SÜREÇTEN gelir (kısa zaman
    // aşımlı); depo değilse satır gizlenir — uydurma değer yazılmaz.
    async function fillFolderInfo(force) {
      const ws = workspaceForTools();
      const nameEl = $('#folderInfoName');
      const pathEl = $('#folderInfoPath');
      const whenEl = $('#folderInfoWhen');
      const branchRow = $('#folderInfoBranchRow');
      const branchEl = $('#folderInfoBranch');
      const base = ws ? String(ws).replace(/\\/g, '/').split('/').filter(Boolean).pop() : '';
      if (nameEl) nameEl.textContent = base || 'klasör seçilmedi';
      if (pathEl) pathEl.textContent = ws || '—';
      const c = activeChat() || state.draft;
      if (whenEl) whenEl.textContent = 'Son etkinlik: ' + (c && c.updatedAt ? relTime(c.updatedAt) : '—');
      if (branchRow && branchEl) {
        branchRow.hidden = true;
        branchEl.textContent = '—';
        if (ws && window.remona.gitBranch) {
          try {
            const br = await window.remona.gitBranch(ws, force === true);
            if (br) { branchEl.textContent = br; branchRow.hidden = false; }
          } catch { /* dal okunamadı: satır gizli kalır */ }
        }
      }
    }
    if (folderBtn) {
      folderBtn.onclick = (e) => {
        e.stopPropagation();
        const opening = folderMenu.hidden;
        closeTbMenus();
        if (!opening) return;
        folderMenu.hidden = false;
        folderBtn.setAttribute('aria-expanded', 'true');
        fillFolderInfo();
      };
    }
    if (folderMenu) {
      folderMenu.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-tb]');
        if (!b) return;
        closeTbMenus();
        const kind = b.dataset.tb;
        if (kind === 'pick') {
          const dir = await pickFolder('Çalışma alanı klasörü seç');
          if (!dir) return;
          const v = activeChat() || state.draft;
          if (v && v.mode === 'agent') v.workspace = dir;
          else state.config.workspace = dir;
          persist();
          syncTitlebarTools();
          renderChat();
          toast('Çalışma alanı: ' + dir);
          return;
        }
        const ws = workspaceForTools();
        if (!ws) { toast('Önce bir klasör seçin (Klasör seç…)', 'err'); return; }
        if (kind === 'reveal') {
          const r = await window.remona.openPath(ws);
          if (r && r.ok === false) toast('Açılamadı: ' + (r.error || '?'), 'err');
          return;
        }
        if (kind === 'vscode') {
          // Editör kurulu değilse işletim sistemi çağrıyı sessizce yutar; not düşülür.
          await window.remona.openExternal('vscode://file/' + encodeURI(String(ws).replace(/\\/g, '/')));
          toast('VS Code\'da açılıyor — kurulu değilse yoksayılır');
          return;
        }
        if (kind === 'copypath') {
          const okk = await copyText(ws);
          toast(okk ? 'Yol kopyalandı' : 'Kopyalanamadı', okk ? 'ok' : 'err');
        }
      });
    }

    if (shareBtn) {
      shareBtn.onclick = (e) => {
        e.stopPropagation();
        const c = activeChat();
        if (!c) { toast('Dışa aktarılacak sohbet yok', 'err'); return; }
        const opening = shareMenu.hidden;
        closeTbMenus();
        if (!opening) return;
        shareMenu.hidden = false;
        shareBtn.setAttribute('aria-expanded', 'true');
      };
    }
    if (shareMenu) {
      shareMenu.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-tb]');
        if (!b) return;
        closeTbMenus();
        const c = activeChat();
        if (!c) return;
        if (b.dataset.tb === 'exportMd') await exportChatMd(c);
        else if (b.dataset.tb === 'exportJson') await exportChat(c);
        else if (b.dataset.tb === 'copyJson') {
          const okk = await copyText(JSON.stringify(c, null, 2));
          toast(okk ? 'Sohbet JSON olarak kopyalandı' : 'Kopyalanamadı', okk ? 'ok' : 'err');
        }
      });
    }
    if ($('#btnHelp')) $('#btnHelp').onclick = () => openKeysModal();
    // Terminal düğmesi tümleşik paneli açar/kapatır: sohbetin ALTINDA, proje
    // klasöründe açılan ve o sohbete özel kabuk. İzlenen süreçler paneli
    // (procwatch) yalnız Ayarlar → Terminal takibi'nden açılır — iki farklı
    // "terminal" yüzeyi aynı düğmeye binmez (tek düğme, tek birincil iş).
    if ($('#btnTerm')) {
      $('#btnTerm').onclick = () => {
        if (!window.RemonaTerminal) return;
        const open = window.RemonaTerminal.toggle();
        $('#btnTerm').setAttribute('aria-pressed', open ? 'true' : 'false');
        $('#btnTerm').classList.toggle('on', open);
      };
    }
    // Dosya yan paneli: bu OTURUMUN Dosyalar sekmesini açar/kapatır. Panel
    // türleri sohbet başına yaşar (RemonaSideDock), düğme yalnız onu sürer.
    if ($('#btnSidePane')) {
      $('#btnSidePane').onclick = () => {
        const d = window.RemonaSideDock;
        if (!d) return;
        if (d.isActive('files')) d.leave('files');
        else d.enter('files');
      };
    }
  }

  // workspaceForTools — üst çubuk klasör menüsü, terminal kabuğu ve araç
  // kapsamının hedefi: resolveWorkspace ile aynı sıra (aktif görünüm).
  function workspaceForTools() {
    return resolveWorkspace(activeChat() || state.draft);
  }

  // ── arayüz modu: 'coding' | 'office' ─────────────────────────
  // Normalizasyon TEK yerde. Menü işareti, ayar yazımı ve sihirbaz ayrı ayrı
  // dallanırsa biri unutulur ve mod yarı çalışır: ofis seçili kalır ama gövde
  // sınıfı coderd'da kalır, panel hiç açılmaz. Bilinmeyen değer 'coding'e düşer.
  const IMODES = ['coding', 'office'];

  function normalizeImode(value) {
    return IMODES.indexOf(value) >= 0 ? value : 'coding';
  }

  function syncTitlebarTools() {
    const ws = workspaceForTools();
    const fb = $('#btnFolder');
    if (fb) {
      fb.title = ws
        ? 'Çalışma alanı: ' + ws + ' — aç ya da uygulamada aç'
        : 'Çalışma alanı klasörü seç (henüz seçilmedi)';
      fb.classList.toggle('armed', !!ws);
    }
    const sb = $('#btnShare');
    if (sb) sb.hidden = !activeChat();
  }

  // ── kenar çubuğu hesap bloğu (sol alt) ─────────────────────────────────
  //
  // Tek aktör: reMona hesabı (ana sağlayıcı). Satır hesap menüsünü açar,
  // "giriş yap" çağrısı OAuth akışını doğrudan başlatır (tarayıcıda onay).
  // Ek sağlayıcılar buradan yönetilmez — Ayarlar → Model ayarları → Ek.
  // ── mobil uzaktan denetim (Ayarlar → Mobil) ───────────────────────────
  //
  // Sunucu ANA SÜREÇTE koşar (providers/remote.js, yalnız LAN + jeton); burada
  // panel sürülür: başlat/durdur, jeton yenile, bağlantıyı kopyala, QR çiz,
  // bağlı cihazları göster. Telefonun gördüğü durum aktif sohbetten yayınlanır
  // (`remotePublish`) ve sunucu bunu bağlı telefonlara İTER (SSE) — telefon
  // akışı canlı görür. Telefondan gelen komutlar (`send` · `stop` · `new`)
  // burada UYGULANIR ve `remoteAck` ile sonuçlanır; sohbetin normal yolları
  // kullanılır (gönderim koşuya/kuyruğa, durdurma `stopStream`) — tek yazma
  // noktası korunur.
  let remoteTimer = null;

  function remoteQrDraw(url) {
    // QR geometrisi tek yerde (relay paneli de aynı çiziciyi kullanır).
    qrDraw('remoteQr', 'remoteQrBox', url);
  }

  // Telefonun yetenekleri panelde yazılıdır: panel, telefonun ne yapabildiğini
  // eksik anlatmaz (okuma + gönderme + durdurma + yeni sohbet + cihaz listesi).
  function remoteRender(state) {
    const st = state || {};
    const on = st.running === true;
    const ready = st.ready === true;
    const clients = Number(st.clients) || 0;
    const title = $('#remoteTitle');
    const sub = $('#remoteSub');
    const badge = $('#remoteBadge');
    const badgeText = $('#remoteBadgeText');
    const toggle = $('#btnRemoteToggle');
    const note = $('#remoteNote');
    if (title) title.textContent = on ? (ready ? 'Telefon bağlı' : 'Telefon bekleniyor') : 'Sunucu kapalı';
    if (sub) sub.textContent = on
      ? (ready ? (clients ? 'Telefon bu çalışma alanını sürüyor.' : 'Telefon bağlı.') : 'QR\'ı okutun ya da bağlantıyı telefonda açın.')
      : 'Başlat\'a basın; QR ve bağlantı görünür.';
    if (badge) badge.hidden = !on;
    if (badge) badge.classList.toggle('on', on && ready);
    if (badgeText) badgeText.textContent = ready ? 'Hazır' : 'Bekliyor';
    if (toggle) { toggle.textContent = on ? 'Durdur' : 'Başlat'; toggle.classList.toggle('btn-secondary', !on); toggle.classList.toggle('btn-ghost', on); }
    if (note) {
      note.innerHTML = on
        ? 'Yalnız yerel ağ (LAN) — adres: <b>' + esc(String(st.address || '')) + ':' + esc(String(st.port || '')) + '</b>. Telefon tüm sohbetleri listeler/açar/yönetir, sohbet ayarlarını değiştirir, onay verir, dosya okur ve açık kabuğu görür; jeton her çağrıda doğrulanır. "Durdur" sunucuyu kapatır.'
        : 'Sunucu kapalı — <b>Başlat</b> ile açılır. Yalnız yerel ağ (LAN); jeton her bağlantıda doğrulanır.';
    }
    const urlInput = $('#remoteUrl');
    if (urlInput && document.activeElement !== urlInput) urlInput.value = on ? String(st.url || '') : '';
    const counters = $('#remoteCounters');
    if (counters) {
      counters.textContent = on
        ? 'istek ' + (Number(st.requests) || 0) + ' · mesaj ' + (Number(st.sends) || 0) +
          ' · canlı bağlantı ' + clients + (st.lastSendAt ? ' · son mesaj ' + relTime(st.lastSendAt) : '')
        : '';
    }
    const devBox = $('#remoteDevices');
    if (devBox) {
      const list = Array.isArray(st.devices) ? st.devices : [];
      if (!on || !list.length) { devBox.hidden = true; devBox.innerHTML = ''; }
      else {
        devBox.hidden = false;
        devBox.innerHTML = list.map((d) => {
          const seen = d && d.lastSeen ? relTime(d.lastSeen) + ' önce' : 'yeni';
          const agent = String((d && d.agent) || '').slice(0, 160);
          const prof = d && d.profile === 'read' ? 'okuma' : 'tam';
          const exp = d && d.expiresAt ? new Date(Number(d.expiresAt)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
          const id = String((d && d.id) || '');
          return '<li class="rdev" title="' + esc(agent) + '">' +
            '<span class="rdev-dot' + (d && d.live ? ' on' : '') + '"></span>' +
            '<span class="rdev-ip">' + esc(String((d && d.ip) || '?')) + '</span>' +
            '<span class="rdev-badge' + (prof === 'okuma' ? ' read' : '') + '">' + prof + '</span>' +
            '<span class="rdev-meta">' + esc(seen) + ' · istek ' + (Number(d && d.requests) || 0) +
            ((Number(d && d.sends) || 0) ? ' · mesaj ' + Number(d.sends) : '') +
            (exp ? ' · ' + esc(exp) + '\'e kadar' : '') + '</span>' +
            (id ? '<button class="rdev-x" type="button" data-revoke="' + esc(id) + '" title="Cihazı iptal et — eski oturum geçersiz" aria-label="Cihazı iptal et">İptal</button>' : '') +
            '</li>';
        }).join('');
      }
    }
    remoteQrDraw(on ? String(st.url || '') : '');
    relayRender(st.relay); // genel bağlantı bölümü aynı durum yükünden beslenir
    $('#btnRemoteRefresh').disabled = !on;
    $('#btnRemoteCopy').disabled = !on || !st.url;
  }

  // ── genel bağlantı (relay) paneli ─────────────────────────────────────
  //
  // Telefon mobil verideyken erişim: masaüstü remona.net üzerindeki köprüye
  // DIŞA bağlanır. Cihaz anahtarı burada (cihazda) üretilir; ayarlar
  // state.config'te tutulur ve ana sürece itilir (`relayConfigure`). Köprü
  // jetonu doğrulamaz — yetki kararı bu uygulamada kalır.
  const RELAY_DEFAULT_ENDPOINT = 'https://remona.net/r';

  function relayConfig() {
    return {
      enabled: state.config.relayEnabled === true,
      endpoint: String(state.config.relayEndpoint || RELAY_DEFAULT_ENDPOINT),
      key: String(state.config.relayKey || ''),
    };
  }

  function relayNewKey() {
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function relayPush() {
    if (window.remona.relayConfigure) {
      try { return Promise.resolve(window.remona.relayConfigure(relayConfig())).catch(() => {}); } catch { /* yoksay */ }
    }
    return Promise.resolve();
  }

  // QR çizimi tek yerde: LAN adresi ve genel adres aynı geometriyi kullanır.
  function qrDraw(cvId, boxId, url) {
    const cv = $('#' + cvId);
    const box = $('#' + boxId);
    if (!cv || !box) return;
    if (!url || typeof window.qrcode !== 'function') { box.hidden = true; return; }
    try {
      const q = window.qrcode(0, 'M');
      q.addData(url);
      q.make();
      const n = q.getModuleCount();
      const px = 8;
      const pad = 4;
      const side = (n + pad * 2) * px;
      cv.width = side;
      cv.height = side;
      cv.dataset.modules = String(n);
      cv.dataset.pad = String(pad);
      cv.dataset.px = String(px);
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, side, side);
      ctx.fillStyle = '#000000';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (q.isDark(r, c)) ctx.fillRect((c + pad) * px, (r + pad) * px, px, px);
        }
      }
      box.hidden = false;
    } catch { box.hidden = true; }
  }

  function relayRender(rl) {
    const st = rl && typeof rl === 'object' ? rl : {};
    const cfg = relayConfig();
    const on = cfg.enabled === true;
    const online = st.online === true;
    const title = $('#relayTitle');
    const sub = $('#relaySub');
    const badge = $('#relayBadge');
    const badgeText = $('#relayBadgeText');
    const toggle = $('#btnRelayToggle');
    const note = $('#relayNote');
    const keyText = $('#relayKeyText');
    const ep = $('#relayEndpoint');
    if (ep && document.activeElement !== ep) ep.value = cfg.endpoint;
    if (title) {
      title.textContent = !on ? 'Genel bağlantı kapalı'
        : (online ? 'Genel bağlantı açık' : (st.state === 'connecting' ? 'Köprüye bağlanıyor…' : 'Genel bağlantı koptu'));
    }
    if (sub) {
      sub.textContent = !on
        ? 'Açınca bağlantı adresi remona.net üzerinden üretilir.'
        : (online
          ? 'Telefon her yerden bağlanabilir (' + (Number(st.latencyMs) || 0) + ' ms gecikme).'
          : (st.lastError ? 'Son hata: ' + String(st.lastError).slice(0, 120) : 'Köprüye bağlanılıyor…'));
    }
    if (badge) badge.hidden = !on;
    if (badge) badge.classList.toggle('on', online);
    if (badgeText) badgeText.textContent = online ? 'Bağlı' : (st.state === 'connecting' ? 'Bağlanıyor' : 'Kopuk');
    if (toggle) {
      toggle.textContent = on ? 'Kapat' : 'Aç';
      toggle.classList.toggle('btn-secondary', !on);
      toggle.classList.toggle('btn-ghost', on);
    }
    if (keyText) {
      keyText.textContent = cfg.key
        ? 'Cihaz anahtarı: ' + cfg.key.slice(0, 6) + '…' + cfg.key.slice(-4) + ' · istek ' + (Number(st.requests) || 0) + ' · yanıt ' + (Number(st.replies) || 0)
        : 'Cihaz anahtarı henüz üretilmedi.';
    }
    const activeUrl = String(st.publicUrlWithToken || st.publicUrl || '');
    if (note) {
      note.innerHTML = !on
        ? 'Genel bağlantı kapalı. Açarken cihaz anahtarı üretilir (yalnız bu cihazın köprü kanalını açar).'
        : (online
          ? 'Genel adres: <b>' + esc(activeUrl) + '</b>. QR\'ı okutabilir ya da bağlantıyı kopyalayabilirsiniz. Köprü yalnız iletir; jeton ve yetki bu uygulamada kalır.'
          : 'Köprüye bağlanınca genel adres ve QR burada görünür.');
    }
    qrDraw('relayQr', 'relayQrBox', online ? activeUrl : '');
    $('#btnRelayCopy').disabled = !online || !activeUrl;
    $('#btnRelayKey').disabled = !on;
    $('#relayEndpoint').disabled = false;
  }

  function wireRelayPanel() {
    const toggle = $('#btnRelayToggle');
    if (!toggle || !window.remona.relayConfigure) return;
    toggle.onclick = async () => {
      const cfg = relayConfig();
      if (cfg.enabled) {
        state.config.relayEnabled = false;
        persist();
        await relayPush();
        toast('Genel bağlantı kapatıldı');
      } else {
        if (!cfg.key) state.config.relayKey = relayNewKey();
        if (!state.config.relayEndpoint) state.config.relayEndpoint = RELAY_DEFAULT_ENDPOINT;
        state.config.relayEnabled = true;
        persist();
        await relayPush();
        remoteSig = '';
        publishRemoteState();
        toast('Genel bağlantı açılıyor — remona.net köprüsüne bağlanılıyor');
      }
      refreshRemotePanel();
    };
    const ep = $('#relayEndpoint');
    if (ep) {
      ep.onchange = () => {
        const v = String(ep.value || '').trim().replace(/\/+$/, '');
        if (!/^https?:\/\//.test(v)) { toast('Köprü ucu http(s):// ile başlamalı', 'err'); ep.value = relayConfig().endpoint; return; }
        state.config.relayEndpoint = v;
        persist();
        relayPush();
        toast('Köprü ucu güncellendi');
        refreshRemotePanel();
      };
    }
    const keyBtn = $('#btnRelayKey');
    if (keyBtn) {
      keyBtn.onclick = async () => {
        const ok = await ask({ title: 'Cihaz anahtarını yenile', text: 'Yeni anahtar üretilir; ESKİ genel adres anında geçersiz olur (telefonlar QR\'ı yeniden okutmalı).', okLabel: 'Yenile' });
        if (!ok) return;
        state.config.relayKey = relayNewKey();
        persist();
        relayPush();
        toast('Cihaz anahtarı yenilendi — eski genel adres geçersiz');
        refreshRemotePanel();
      };
    }
    const cp = $('#btnRelayCopy');
    if (cp) {
      cp.onclick = async () => {
        const st = await window.remona.remoteStatus();
        const rl = st && st.relay ? st.relay : {};
        const url = rl.online && (rl.publicUrlWithToken || rl.publicUrl) ? String(rl.publicUrlWithToken || rl.publicUrl) : '';
        const okk = url ? await copyText(url) : false;
        toast(okk ? 'remona.net bağlantısı kopyalandı' : 'Genel adres hazır değil — bağlantı kurulunca deneyin', okk ? 'ok' : 'err');
      };
    }
  }

  async function refreshRemotePanel() {
    if (!window.remona.remoteStatus) return;
    try { remoteRender(await window.remona.remoteStatus()); } catch { /* yoksay */ }
    // Panel açıkken 2 sn'de bir tazele: "telefon bekleniyor → hazır" geçişi görünsün.
    if (remoteTimer) clearInterval(remoteTimer);
    remoteTimer = setInterval(async () => {
      const open = settingsTab === 'mobil' && $('#settingsScreen') && !$('#settingsScreen').classList.contains('hidden');
      if (!open) { clearInterval(remoteTimer); remoteTimer = null; return; }
      try { remoteRender(await window.remona.remoteStatus()); } catch { /* yoksay */ }
    }, 2000);
  }

  // ── telefondan gelen komutlar: sohbetin NORMAL yolları ────────────────
  //
  // Komutlar renderer'da UYGULANIR (tek yazma noktası) ve ACK ile yanıtlanır:
  // gönderim sohbetin gönderim yolundan, durdurma stopStream'den, yeni sohbet
  // startDraft'tan, onaylar masaüstündeki onay yollarından geçer. "Olmayan"
  // durumlarda dürüst hata döner (sessiz ok yok).

  // remoteDoSend — telefondan gelen metin: koşu sürüyorsa önce koşuya iletilir
  // (steer), olmazsa kuyruğa girer; sohbet yoksa taslak gerçek sohbete dönüşüp
  // mesaj gönderilir. Gönderim GERÇEKTEN oldu mu diye son kullanıcı mesajı
  // doğrulanır (telefon "ok" görüyorsa mesaj yoldadır).
  async function remoteDoSend(text, chatId) {
    const t = String(text || '').trim();
    if (!t) throw new Error('boş mesaj');
    const cur = activeChat();
    if (chatId && cur && cur.id !== String(chatId)) {
      throw new Error('o sohbet masaüstünde açık değil — önce açın');
    }
    if (cur && isChatBusy(cur.id)) {
      await enqueueFollowUp(cur, t);
      toast('Telefondan mesaj alındı — koşuya/kuyruğa');
      return;
    }
    const view = viewOf();
    if (!view) throw new Error('sohbet yok');
    if (!providerOf(view)) throw new Error('sağlayıcı seçili değil');
    await sendMessage(t);
    const c2 = activeChat() || state.draft;
    const last = c2 && Array.isArray(c2.messages) ? c2.messages[c2.messages.length - 1] : null;
    if (!last || last.role !== 'user' || String(last.content || '') !== t) {
      throw new Error('mesaj gönderilemedi — masaüstünü denetleyin');
    }
    toast('Telefondan mesaj alındı');
  }

  // remoteChatById — telefondan gelen kimliği sohbete çevirir.
  function remoteChatById(id) {
    const key = String(id || '');
    return state.chats.find((c) => c.id === key) || null;
  }

  // remotePendingItem — sohbetteki bekleyen araç iznini kimliğiyle bulur.
  function remotePendingItem(chat, id) {
    const msgs = (chat && chat.messages) || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (!m || !Array.isArray(m.timeline)) continue;
      const it = m.timeline.find((x) => x && x.kind === 'approval' && String(x.id || '') === String(id || ''));
      if (it) return it;
    }
    return null;
  }

  // remoteResolveApproval — araç iznini masaüstüyle AYNI uçtan çözer:
  // POST {provider}/v1/agent/approve {run_id, id, allow, always, scope, action}.
  // `scope:'always'` kalıcı kural yazar (telefondan da "her zaman" seçilebilir).
  async function remoteResolveApproval(chat, item, allow, always) {
    if (!item || item.status !== 'pending') throw new Error('karar verilmiş ya da onay yok');
    const stream = state.streams[chat.id];
    const provider = providerOf(chat);
    const runId = stream && stream.runId;
    if (!provider || !runId) throw new Error('canlı koşu yok (onay penceresi kapandı)');
    const persistRule = always === 'always';
    // Masaüstüyle aynı kapsam sözlüğü ('always' → kalıcı kural, true → koşu
    // boyunca) ve aynı kalıcılık: telefonun verdiği izin de yeniden açılışta
    // kartta "izin verildi" olarak durur.
    item.status = allow ? 'ok' : 'err';
    item.always = allow ? (persistRule ? 'always' : (always === true)) : false;
    renderChat();
    persist();
    try {
      const res = await pFetch(provider, '/v1/agent/approve', {
        method: 'POST',
        body: JSON.stringify({
          run_id: runId, id: item.id, allow: allow === true,
          always: !!always,
          scope: persistRule ? 'always' : '',
          action: item.action || '',
          tool: item.tool,
        }),
      }, 8000);
      const j = await res.json().catch(() => null);
      if (!res.ok || !j || j.ok !== true) {
        throw new Error(String((j && j.error && j.error.message) || ('HTTP ' + res.status)));
      }
    } catch (err) {
      item.status = 'timeout';
      renderChat();
      throw new Error('onay iletilemedi: ' + String((err && err.message) || err));
    }
    toast(allow ? 'Telefondan izin verildi: ' + (item.tool || '') : 'Telefondan reddedildi: ' + (item.tool || ''));
  }

  // remoteResolveQuestion — telefondan question aracına yanıt: masaüstündeki
  // "Gönder"/"Vazgeç" yolunun AYNI ucu (/v1/agent/answer, questionRuns kapısı).
  // dismissed → kartı 'err' (kapatıldı) kapatır; aksi hâlde soru başına yanıt
  // dizileri gönderilir. Koşu kimliği yoksa kart 'timeout' kapanır (masaüstü
  // davranışıyla aynı) ve hata ACK'e taşınır.
  async function remoteResolveQuestion(chat, item, msg) {
    const dismissed = msg && msg.dismissed === true;
    const total = Array.isArray(item.questions) ? Math.min(item.questions.length, 5) || 1 : 1;
    const raw = (msg && Array.isArray(msg.answers)) ? msg.answers.slice(0, total) : [];
    let answers = null;
    if (!dismissed) {
      answers = [];
      for (let i = 0; i < total; i++) {
        answers.push(Array.isArray(raw[i]) ? raw[i].filter((x) => String(x || '').trim()).map(String) : []);
      }
      if (answers.every((a) => !a.length)) throw new Error('yanıt boş — kapatmak için dismissed:true gönderin');
    }
    item.status = dismissed ? 'err' : 'ok';
    item.answers = dismissed ? null : answers;
    saveDebounced();
    renderChat();
    const stream = state.streams[chat.id];
    const provider = providerOf(chat);
    const runId = stream && stream.runId;
    if (!provider || !runId) {
      item.status = 'timeout';
      renderChat();
      throw new Error('koşu kimliği yok — yanıtı iletilemedi');
    }
    try {
      const res = await pFetch(provider, '/v1/agent/answer', {
        method: 'POST',
        body: JSON.stringify(dismissed ? { run_id: runId, id: item.id, dismissed: true } : { run_id: runId, id: item.id, answers }),
      }, 8000);
      const j = await res.json().catch(() => null);
      if (!res.ok || !j || j.ok !== true) {
        throw new Error(String((j && j.error && j.error.message) || ('HTTP ' + res.status)));
      }
    } catch (err) {
      item.status = 'timeout';
      renderChat();
      throw new Error('yanıt iletilemedi: ' + String((err && err.message) || err));
    }
    toast(dismissed ? 'Telefondan soru kapatıldı' : 'Telefondan soru yanıtlandı');
  }

  // remoteApplyConfig — sohbet başına çalıştırma ayarı. Masaüstü setter'larının
  // AYNI mutasyonları; "tam erişim" onayı masaüstünde modal açacağı için
  // telefonun kendi onayıyla doğrudan uygulanır (kullanıcı orada onayladı).
  function remoteApplyConfig(msg) {
    const c = activeChat() || state.draft;
    if (!c) throw new Error('sohbet yok');
    const applied = [];
    if (typeof msg.model === 'string' && msg.model) { setModel(msg.model, { applyActive: true }); pushRecent(msg.model); applied.push('model'); }
    if (typeof msg.effort === 'string') { c.effort = msg.effort; state.config.effort = msg.effort; applied.push('efor'); }
    if (typeof msg.search === 'string') { c.search = msg.search; state.config.search = msg.search; applied.push('arama'); }
    if (typeof msg.perm === 'string') { c.permMode = msg.perm; state.config.permMode = msg.perm; applied.push('izin'); }
    if (typeof msg.plan === 'boolean') { c.planFirst = msg.plan; state.config.planFirst = msg.plan; applied.push('önce planla'); }
    else if (typeof msg.perm === 'string') {
      // Yeni istemci ayrı alan göndermez: plan→onay akışı seçilen moddan türer.
      c.planFirst = msg.perm === 'plan';
      state.config.planFirst = c.planFirst;
    }
    if (!applied.length) throw new Error('ayar alanı yok');
    persist();
    updateRunCfgChip(c);
    renderChat();
    toast('Telefondan ayar: ' + applied.join(' · '));
  }

  function wireRemotePanel() {
    const toggle = $('#btnRemoteToggle');
    if (!toggle || !window.remona.remoteStart) return;
    // Cihaz listesi: her satırdaki "İptal" o cihazın OTURUMUNU kapatır.
    // Aynı `remoteRefresh` yöntemi argümanla çağrılır; yeni preload yüzeyi yok.
    const devBox = $('#remoteDevices');
    if (devBox) devBox.onclick = async (ev) => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('[data-revoke]') : null;
      if (!btn) return;
      const id = String(btn.getAttribute('data-revoke') || '');
      if (!id) return;
      const ok = await ask({
        title: 'Cihazı iptal et',
        text: 'Bu cihazın oturumu kapanır ve QR jetonu yenilenir. Eski cihaz yeni görevi göremez; diğer cihazlar etkilenmez.',
        okLabel: 'İptal et',
      });
      if (!ok) return;
      const r = await window.remona.remoteRefresh(id);
      remoteRender(r && r.state ? r.state : {});
      toast('Cihaz iptal edildi — eski oturum geçersiz');
    };
    toggle.onclick = async () => {
      toggle.disabled = true;
      try {
        const st = await window.remona.remoteStatus();
        if (st && st.running) {
          const r = await window.remona.remoteStop();
          toast('Mobil uzaktan denetim durduruldu');
          remoteRender(r && r.state ? r.state : { running: false });
        } else {
          const r = await window.remona.remoteStart();
          if (!r || !r.ok) toast('Sunucu açılamadı: ' + ((r && r.error) || '?'), 'err');
          else {
            if (state.config.relayEnabled) relayPush();
            toast('Mobil uzaktan denetim açıldı');
          }
          remoteRender(r && r.state ? r.state : { running: false });
        }
      } finally { toggle.disabled = false; }
    };
    const rf = $('#btnRemoteRefresh');
    if (rf) rf.onclick = async () => {
      const r = await window.remona.remoteRefresh();
      remoteRender(r && r.state ? r.state : {});
      toast('QR yenilendi — eski bağlantı geçersiz');
    };
    const cp = $('#btnRemoteCopy');
    if (cp) cp.onclick = async () => {
      const st = await window.remona.remoteStatus();
      const okk = st && st.url ? await copyText(st.url) : false;
      toast(okk ? 'Bağlantı kopyalandı' : 'Bağlantı yok — önce başlatın', okk ? 'ok' : 'err');
    };
    const urlInput = $('#remoteUrl');
    if (urlInput) urlInput.onclick = () => urlInput.select(); // elle kopyalamak kolay olsun
    // Kullanıcı klasörü erişimi (opt-in): dosya gezgini kökü genişler.
    // Kapalıyken telefon YALNIZ çalışma alanı/proje klasörünü görür.
    const chkHome = $('#chkRemoteHome');
    if (chkHome) {
      chkHome.checked = state.config.remoteHome === true;
      chkHome.onchange = () => {
        state.config.remoteHome = chkHome.checked === true;
        persist();
        remoteSig = '';           // zorla yeniden yayın (kökler değişti)
        publishRemoteState();
        toast(chkHome.checked ? 'Telefon kullanıcı klasörünü de görebilir' : 'Telefon yalnız çalışma alanını görür');
      };
    }

    // Telefon komutları: hepsi burada UYGULANIR, sonuç ACK ile döner.
    if (window.remona.onRemoteCommand) {
      window.remona.onRemoteCommand(async (msg) => {
        const id = msg && msg.id;
        const ack = (ok, error, data) => { try { window.remona.remoteAck({ id, ok, error, data }); } catch { /* yoksay */ } };
        const kind = String((msg && msg.kind) || '');
        try {
          if (kind === 'send') { await remoteDoSend(msg && msg.text, msg && msg.chatId); return ack(true); }

          if (kind === 'stop') {
            const cur = activeChat();
            if (!cur || !isChatBusy(cur.id)) return ack(false, 'koşu yok');
            stopStream();
            toast('Telefondan koşu durduruldu');
            return ack(true);
          }

          if (kind === 'continue') {
            const cur = activeChat();
            if (!cur) return ack(false, 'sohbet yok');
            const last = cur.messages[cur.messages.length - 1];
            if (!last || !remoteCanContinue(cur)) return ack(false, 'devam edilecek tur yok');
            // Tur DAKİKALAR sürebilir: ACK hemen döner, koşu arka planda sürer.
            continueTurn(cur, last).catch(() => { /* hata sohbete düşer */ });
            toast('Telefondan kaldığı yerden sürdürülüyor');
            return ack(true);
          }

          if (kind === 'new') {
            const mode = msg && msg.mode === 'agent' ? 'agent' : 'chat';
            // Gönderilmemiş masaüstü taslağı ONAYSIZ silinmez: telefon bekleyen
            // bir modalı kilitleyemez, açık hata döner.
            if (state.draft && state.draft.mode === mode && draftHasContent()) {
              return ack(false, 'masaüstünde gönderilmemiş taslak var');
            }
            if (mode === 'agent' && msg && msg.projectId) {
              const proj = projectById(String(msg.projectId));
              if (!proj) return ack(false, 'proje bulunamadı');
              state.activeProjectId = proj.id;
            }
            const v = await startDraft(mode);
            if (!v) return ack(false, 'yeni sohbet açılamadı');
            toast('Telefondan yeni sohbet açıldı — ' + (mode === 'agent' ? 'Coder' : 'Sohbet'));
            return ack(true);
          }

          if (kind === 'open') {
            const c = remoteChatById(msg && msg.chatId);
            if (!c) return ack(false, 'sohbet bulunamadı');
            if (state.activeId === c.id && state.config.activeScreen === c.mode) return ack(true);
            if (state.draft && draftHasContent()) return ack(false, 'masaüstünde gönderilmemiş taslak var');
            await selectChat(c.id);
            return ack(true);
          }

          if (kind === 'rename') {
            const c = remoteChatById(msg && msg.chatId);
            if (!c) return ack(false, 'sohbet bulunamadı');
            const title = String((msg && msg.title) || '').trim().slice(0, 120);
            if (!title) return ack(false, 'başlık gerekli');
            c.title = title;
            persist();
            renderChatList();
            if (c.id === state.activeId) renderChat();
            return ack(true);
          }

          if (kind === 'pin' || kind === 'archive' || kind === 'unread') {
            const c = remoteChatById(msg && msg.chatId);
            if (!c) return ack(false, 'sohbet bulunamadı');
            if (kind === 'pin') c.pinned = msg.pinned === true;
            else if (kind === 'unread') { if (msg.unread === true) c.unread = true; else delete c.unread; }
            else {
              c.archived = msg.archived === true;
              // Arşivlenen sohbet AÇIKSA aynı ekranda arşivsiz bir sohbete geç.
              if (c.archived && state.activeId === c.id) {
                const next = sortedChats().find((x) => !x.archived && x.mode === c.mode);
                state.activeId = next ? next.id : null;
              }
            }
            persist();
            renderChatList();
            renderChat({ jump: true });
            return ack(true);
          }

          if (kind === 'delete') {
            const c = remoteChatById(msg && msg.chatId);
            if (!c) return ack(false, 'sohbet bulunamadı');
            if (c.id === state.activeId && isChatBusy(c.id)) return ack(false, 'koşu sürüyor — önce durdurun');
            await deleteChat(c.id);
            toast('Telefondan sohbet silindi');
            return ack(true);
          }

          if (kind === 'config') { remoteApplyConfig(msg || {}); return ack(true); }

          if (kind === 'approve') {
            const cur = activeChat();
            if (!cur) return ack(false, 'sohbet yok');
            if (msg && msg.kind === 'plan') {
              const last = cur.messages[cur.messages.length - 1];
              if (!remotePlanOf(cur) || !last) return ack(false, 'onay bekleyen plan yok');
              const exec = String((msg && msg.exec) || '');
              if (!exec) {
                last.meta.planDismissed = true;
                saveDebounced();
                renderChat();
                return ack(true);
              }
              if (isChatBusy(cur.id)) return ack(false, 'koşu sürüyor');
              // Tam erişim onayı masaüstü modalını açmasın: kullanıcı telefonun
              // kendi onayını verdi, mod doğrudan yazılır.
              if (exec === 'full') { cur.permMode = 'full'; state.config.permMode = 'full'; persist(); }
              approvePlan(cur, last, exec).catch(() => { /* hata sohbete düşer */ });
              toast('Telefondan plan onaylandı — ' + (exec === 'full' ? 'tam erişim' : 'otomatik düzenle'));
              return ack(true);
            }
            const item = remotePendingItem(cur, msg && msg.approvalId);
            if (!item || item.status !== 'pending') return ack(false, 'bekleyen izin yok (karar verilmiş olabilir)');
            // Telefon "kalıcı" isteyebilir (`scope:'always'`); hassas olmayan
            // ve kalıbı bulunan isteklerde proje kuralı yazılır.
            const wantsPersist = msg && msg.scope === 'always' && item.persistable === true;
            await remoteResolveApproval(cur, item, msg && msg.allow === true, wantsPersist ? 'always' : !!(msg && msg.always));
            return ack(true);
          }

          if (kind === 'answer') {
            const cur = activeChat();
            if (!cur) return ack(false, 'sohbet yok');
            const q = remoteQuestionOf(cur);
            if (!q || !msg || !String(msg.id || '').trim()) return ack(false, 'bekleyen soru yok');
            if (q.id !== String(msg.id)) return ack(false, 'bekleyen soru farklı (id eşleşmedi)');
            const item = remoteQuestionItem(cur, q.id);
            if (!item || item.status !== 'pending') return ack(false, 'bekleyen soru yok (yanıtlanmış olabilir)');
            await remoteResolveQuestion(cur, item, msg || {});
            return ack(true);
          }

          return ack(false, 'bilinmeyen komut: ' + kind);
        } catch (e) { ack(false, String((e && e.message) || e)); }
      });
    }

    // Telefondan gelen OKUMA sorguları (şu an yalnız derin arama; dosya ve
    // terminal ana süreçte yanıtlanır).
    if (window.remona.onRemoteQuery) {
      window.remona.onRemoteQuery((msg) => {
        const id = msg && msg.id;
        const done = (ok, error, data) => { try { window.remona.remoteQueryResult({ id, ok, error, data }); } catch { /* yoksay */ } };
        const kind = String((msg && msg.kind) || '');
        try {
          if (kind !== 'search') return done(false, 'bilinmeyen sorgu: ' + kind);
          const q = String((msg && msg.q) || '').trim().toLowerCase();
          if (!q) return done(true, '', { ids: [] });
          // Masaüstü liste filtresiyle AYNI kural: başlık ya da mesaj gövdesi.
          const ids = state.chats
            .filter((c) => !c.sub && !c.archived)
            .filter((c) => {
              if (String(c.title || '').toLowerCase().includes(q)) return true;
              return (c.messages || []).some((m) => !(m.meta && m.meta.consumed) && contentText(m.content).toLowerCase().includes(q));
            })
            .map((c) => c.id)
            .slice(0, 60);
          done(true, '', { ids });
        } catch (e) { done(false, String((e && e.message) || e)); }
      });
    }
  }

  // remoteActivity — telefondaki "şu an ne yapıyor" satırı: akan turun son
  // adımı (araç/araç akışı/düşünce/izin). Yalnız ETİKET.
  function remoteActivity(c) {
    const msgs = (c && c.messages) || [];
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== 'assistant' || !Array.isArray(last.timeline)) return '';
    for (let i = last.timeline.length - 1; i >= 0; i--) {
      const p = last.timeline[i];
      if (!p) continue;
      if (p.kind === 'tool' && (p.status === 'running' || p.streaming)) return toolLabel(p.name) + ' çalışıyor…';
      if (p.kind === 'approval' && p.status === 'pending') return 'izin bekliyor…';
      if (p.kind === 'reasoning' && !p.done) return 'düşünüyor…';
      if (p.kind === 'text' && String(p.text || '').trim()) return '';
    }
    return '';
  }

  // remotePlanOf — onay bekleyen plan kartı (masaüstü koşuluyla AYNI).
  function remotePlanOf(c) {
    const msgs = (c && c.messages) || [];
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== 'assistant') return null;
    if (isChatBusy(c.id)) return null;
    const meta = last.meta || {};
    if (!meta.agent || meta.agent.mode !== 'plan') return null;
    if (meta.error || meta.planApproved || meta.planDismissed) return null;
    const text = partialTextOf(last);
    return text ? { text } : null;
  }

  // remoteQuestionOf — bekleyen question aracı çağrısı: telefonun yanıt
  // kartını çizebilmesi için sorular ve seçenekleri taşınır. Yalnız son
  // asistan mesajına bakılır (masaüstü onay/plan kapılarıyla aynı pencere).
  function remoteQuestionOf(c) {
    const msgs = (c && c.messages) || [];
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== 'assistant' || !Array.isArray(last.timeline)) return null;
    for (let i = last.timeline.length - 1; i >= 0; i--) {
      const p = last.timeline[i];
      if (!p || p.kind !== 'question' || p.status !== 'pending') continue;
      return { id: String(p.id || ''), questions: (Array.isArray(p.questions) ? p.questions : []).slice(0, 5) };
    }
    return null;
  }

  // remoteQuestionItem — bekleyen soru kimliğini TIMELINE ÖĞESİ olarak bulur
  // (kopya değil: remoteResolveQuestion status/answers alanlarını onun üzerinde
  // yazar, kart kalıcılığı aynı öğe üzerinden yürür).
  function remoteQuestionItem(chat, id) {
    const want = String(id || '');
    if (!want) return null;
    const msgs = (chat && chat.messages) || [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (!m || m.role !== 'assistant' || !Array.isArray(m.timeline)) continue;
      for (let j = m.timeline.length - 1; j >= 0; j--) {
        const p = m.timeline[j];
        if (p && p.kind === 'question' && String(p.id || '') === want) return p;
      }
    }
    return null;
  }

  // remoteCanContinue — "Devam et" düğmesinin koşulu (masaüstüyle AYNI).
  function remoteCanContinue(c) {
    const msgs = (c && c.messages) || [];
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== 'assistant') return false;
    if (isChatBusy(c.id)) return false;
    const meta = last.meta || {};
    if (meta.subContainer) return false;
    return !!(meta.stopped || meta.interrupted || (meta.error && (partialTextOf(last) || continueContextOf(last))));
  }

  // remotePendingOf — sohbette bekleyen onay sayısı (telefon listesi rozeti).
  function remotePendingOf(c) {
    const msgs = (c && c.messages) || [];
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== 'assistant') return 0;
    let n = 0;
    for (const p of (last.timeline || [])) if (p && (p.kind === 'approval' || p.kind === 'question') && p.status === 'pending') n++;
    if (remotePlanOf(c)) n++;
    return n;
  }

  // remoteMessages — telefon transkripti: metin · düşünce (kırpık) · araç
  // satırları (etiket/argüman/çıktı önizlemesi) · onaylar · plan · durum.
  // Araç GÖVDESİ (diff/tam çıktı) taşınmaz: telefonda okunmaz, yük şişirir.
  function remoteMessages(c) {
    const out = [];
    for (const m of c.messages || []) {
      if (!m || (m.meta && m.meta.consumed)) continue;
      const tl = Array.isArray(m.timeline) ? m.timeline : [];
      const text = String(m.content || tl.filter((p) => p.kind === 'text').map((p) => p.text).join('\n') || '').trim();
      let reason = '';
      for (const p of tl) if (p && p.kind === 'reasoning' && p.text) reason += (reason ? '\n' : '') + String(p.text);
      if (!reason && typeof m.reasoning === 'string') reason = m.reasoning;
      const tools = [];
      const approvals = [];
      let question = null;
      for (const p of tl) {
        if (!p) continue;
        if (p.kind === 'tool') {
          const pt = toolPrimaryText(p) || {};
          const arg = pt.file ? String(pt.dir || '') + String(pt.file) : String(pt.text || '');
          tools.push({
            name: String(p.name || ''),
            label: toolLabel(p.name),
            status: (p.status === 'running' || p.streaming) ? 'running' : String(p.status || ''),
            arg: arg.slice(0, 800).replace(/\s+/g, ' ').trim().slice(0, 160),
            // Kırpma ÖNCE: bu dize araç çıktısının TAMAMI olabilir (ölçüm:
            // 1,9 MB'lık tek çıktı) ve 500 karakter için tüm dizgede regex
            // gezdiriliyordu — kare başına ~1,5 ms, 3,4 ms ile birlikte.
            out: String(p.output || '').slice(0, 4000).replace(/\s+/g, ' ').trim().slice(0, 500),
          });
        } else if (p.kind === 'approval') {
          approvals.push({ id: String(p.id || ''), tool: String(p.tool || ''), detail: String(p.detail || ''), status: String(p.status || ''), sensitive: p.reason === 'sensitive' });
        } else if (p.kind === 'question' && p.status === 'pending') {
          // question aracı bekliyor: sorular VE seçenekleri telefonda
          // yanıtlanabilsin diye taşınır (bkz. providers/mobile-page.js).
          question = {
            id: String(p.id || ''),
            questions: (Array.isArray(p.questions) ? p.questions : []).slice(0, 5),
          };
        }
      }
      const item = { role: m.role === 'assistant' ? 'assistant' : 'user', text: text.slice(0, 4000) };
      if (reason.trim()) item.reasoning = { chars: reason.trim().length, text: reason.trim().slice(0, 900) };
      if (tools.length) item.tools = tools;
      if (approvals.length) item.approvals = approvals;
      if (question) item.question = question;
      if (m.meta && m.meta.stopped) item.stopped = true;
      if (m.meta && m.meta.error) item.error = String(m.meta.error).slice(0, 300);
      if (text || tools.length || approvals.length || question || item.reasoning) out.push(item);
    }
    return out.slice(-60);
  }

  // remoteChats — TÜM sohbetlerin özeti: başlık · son mesaj · sayaçlar (gövde
  // taşınmaz). Telefon listesi, arama ve rozetler bundan beslenir.
  function remoteChats() {
    const out = [];
    for (const c of state.chats) {
      if (!c || c.sub) continue;
      const msgs = c.messages || [];
      let preview = '';
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i];
        if (!m || (m.meta && m.meta.consumed)) continue;
        // Kırpma ÖNCE (bkz. remoteMessages): önizleme 35 sohbet için her karede
        // kuruluyor, regex ise kırpılmamış metnin tamamında geziyordu.
        const t = String(m.content || (m.timeline || []).filter((p) => p.kind === 'text').map((p) => p.text).join(' ') || '').slice(0, 600).replace(/\s+/g, ' ').trim();
        if (t) { preview = (m.role === 'user' ? 'Sen: ' : '') + t.slice(0, 160); break; }
      }
      out.push({
        id: c.id,
        mode: c.mode === 'agent' ? 'agent' : 'chat',
        title: String(c.title || ''),
        preview,
        workspace: String(c.workspace || ''),
        project: projectName(c.projectId) || '',
        updatedAt: Number(c.updatedAt || 0),
        msgCount: msgs.length,
        running: isChatBusy(c.id),
        unread: c.unread === true,
        pinned: c.pinned === true,
        archived: c.archived === true,
        stopped: remoteCanContinue(c),
        pending: remotePendingOf(c),
      });
    }
    return out;
  }

  // publishRemoteState — telefonun gördüğü DÜNYA: aktif sohbetin transkripti
  // (metin · düşünce · araç satırları · onaylar · plan), çalıştırma ayarları,
  // TÜM sohbetlerin özeti, projeler, model listesi ve dosya kökleri. İmza
  // değişmedikçe yayın tekrarlanmaz; değişince ana süreç yayını bağlı
  // telefonlara İTER (SSE).
  let remoteSig = '';
  function publishRemoteState() {
    if (!window.remona.remotePublish) return;
    const c = activeChat();
    const chats = remoteChats();
    const chatsSig = chats.map((x) => [x.id, x.updatedAt, x.running ? 'r' : '', x.unread ? 'u' : '', x.pinned ? 'p' : '', x.archived ? 'a' : '', x.pending, x.msgCount].join('.')).join(',');
    const projects = (state.projects || []).map((p) => ({ id: p.id, name: p.name, path: projectPrimaryRoot(p) }));
    const models = (state.models || []).map((m) => ({
      id: m.id,
      name: m.name || m.id,
      // Efor seviyeleri: telefon ekranındaki efor seçicisi masaüstündeki
      // menüyle AYNI merdiveni sunar (model metası + kalem diyaloğu listesi).
      // Bunu yayınlamazsak telefondaki seçici sabit low/high/max listesine
      // düşüyordu ve masaüstüyle tutmuyordu.
      effort: (() => {
        const meta = effortMetaFor(m.id);
        const ladder = effortLadder(meta);
        return ladder.map((lv) => ({ value: lv, label: effortLabel(lv), supported: true }));
      })(),
    }));
    const home = state.config.remoteHome === true ? String(state.homeDir || '') : '';
    if (!c) {
      // Aktif sohbet yok (taslak/boş ekran): telefon yine de listeyi ve
      // ayarları görsün — komutlar taslağa uygulanır.
      const draft = state.draft;
      const cfg0 = {
        effort: draft ? pickEffort(draft) : (state.config.effort || ''),
        search: draft ? pickSearch(draft) : (state.config.search || ''),
        perm: draft ? permOf(draft) : (state.config.permMode || 'full'),
        plan: draft ? draft.planFirst === true : state.config.planFirst === true,
      };
      const probe = [chatsSig, projects.length, models.length, home, draft ? draft.id : '', JSON.stringify(cfg0)].join('|');
      if (probe === remoteSig) return;
      remoteSig = probe;
      const draftProj = draft && draft.projectId ? projectById(draft.projectId) : null;
      window.remona.remotePublish({
        chatId: '',
        activeId: '',
        title: 'reMona',
        mode: state.config.activeScreen === 'agent' ? 'agent' : 'chat',
        running: false,
        model: pickModel(),
        queued: 0,
        queueItems: [],
        activity: '',
        startedAt: 0,
        config: cfg0,
        pending: { tool: [], plan: null, canContinue: false, question: null },
        evidence: null,
        roots: {
          workspace: draft ? String(draft.workspace || state.config.workspace || '') : String(state.config.workspace || ''),
          project: draftProj ? String(projectPrimaryRoot(draftProj)) : '',
          home,
        },
        messages: [],
        chats,
        models,
        projects,
      });
      return;
    }
    const running = isChatBusy(c.id);
    const activity = running ? remoteActivity(c) : '';
    // Kuyruk satırları modülden gelir (sıralama + dondurma/öncelik etiketleri
    // telefonda da görünsün). Boş kuyrukta [] — eski davranışla aynı.
    const queueItems = window.RemonaQueue ? window.RemonaQueue.stripLines(window.RemonaQueue.of(c.id)).map((t) => String(t).slice(0, 200)) : [];
    const queueHeld = window.RemonaQueue ? window.RemonaQueue.hasPaused(c.id) : false;
    const model = pickModel();
    const cfg = { effort: pickEffort(c), search: pickSearch(c), perm: permOf(c), plan: c.planFirst === true };
    const plan = remotePlanOf(c);
    const pendTool = [];
    const lastMsg = c.messages && c.messages.length ? c.messages[c.messages.length - 1] : null;
    // Bekleyen SORU: imza ve üst-seviye `pending` ikisi için de tek tur.
    const pendQ = (lastMsg && Array.isArray(lastMsg.timeline) ? lastMsg.timeline : []).some(
      (p) => p && p.kind === 'question' && p.status === 'pending'
    ) ? 1 : 0;
    if (lastMsg && Array.isArray(lastMsg.timeline)) {
      for (const p of lastMsg.timeline) {
        if (p && p.kind === 'approval' && p.status === 'pending') {
          pendTool.push({ id: String(p.id || ''), tool: String(p.tool || ''), detail: String(p.detail || ''), sensitive: p.reason === 'sensitive' });
        }
      }
    }
    const proj = c.projectId ? projectById(c.projectId) : null;
    const lastText = lastMsg ? String(lastMsg.content || (lastMsg.timeline || []).filter((p) => p.kind === 'text').map((p) => p.text).join('') || '') : '';
    const runningTools = lastMsg && Array.isArray(lastMsg.timeline)
      ? lastMsg.timeline.filter((p) => p.kind === 'tool' && (p.status === 'running' || p.streaming)).length
      : 0;
    const canContinue = remoteCanContinue(c);
    // F07 — telefonun kanıt kartı: fark, başarısız test, bütçe. Son asistan
    // mesajından türetilir; telefona yalnız sayılar/özet gider (ham yama yok).
    let evMsg = null;
    for (let i = (c.messages || []).length - 1; i >= 0; i--) {
      const m = c.messages[i];
      if (m && m.role === 'assistant') { evMsg = m; break; }
    }
    let evFiles = 0, evAdd = 0, evDel = 0;
    if (evMsg) {
      const evStats = runFileStats(evMsg) || {};
      for (const s of Object.values(evStats)) {
        const a = Number(s && s.add) || 0;
        const d = Number(s && s.del) || 0;
        if (a || d) { evFiles++; evAdd += a; evDel += d; }
      }
      if (!evFiles) evFiles = runChangedFiles(evMsg).length;
    }
    let evTest = null;
    if (evMsg) {
      const tl = Array.isArray(evMsg.timeline) ? evMsg.timeline : [];
      for (const p of tl) {
        if (p && p.testResult) { const rec = rcTestRecord(p.testResult); if (rec) evTest = rec; }
      }
      if (!evTest && evMsg.testResult) { const rec = rcTestRecord(evMsg.testResult); if (rec) evTest = rec; }
    }
    const evCost = evMsg && evMsg.meta && evMsg.meta.cost && typeof evMsg.meta.cost === 'object' ? evMsg.meta.cost : null;
    const evLimit = Number(state.config.runBudgetUsd) > 0 ? Number(state.config.runBudgetUsd) : 0;
    let evBudget = null;
    if (evCost) {
      const tok = evCost.tokens && Number(evCost.tokens.total) || 0;
      evBudget = {
        usd: Number.isFinite(Number(evCost.usd)) ? Number(evCost.usd) : 0,
        tokens: tok,
        limitUsd: evLimit,
        priced: evCost.priced !== false,
      };
    } else if (evLimit > 0) {
      evBudget = { usd: 0, tokens: 0, limitUsd: evLimit, priced: true };
    }
    const evidence = {
      diff: { files: evFiles, add: evAdd, del: evDel },
      test: evTest ? {
        runner: evTest.runner, testsRun: evTest.testsRun, passed: evTest.passed,
        failed: evTest.failed, skipped: evTest.skipped, evidence: evTest.evidence, reason: evTest.reason,
      } : null,
      budget: evBudget,
    };
    // İmza ÖNCE kurulur (ucuz): ağır yük (mesajların serileştirilmesi) yalnız
    // gerçekten değiştiyse hesaplanır — renderChat akış sırasında her karede
    // koşar, burada 40 mesajı boşuna gezmek israf olurdu.
    const sig = [
      c.id, c.title || '', lastMsg ? c.messages.length : 0, lastText.length,
      running ? 1 : 0, activity, queueItems.length, queueHeld ? 1 : 0, model, JSON.stringify(cfg),
      pendTool.length, plan ? 1 : 0, canContinue ? 1 : 0,
      (lastMsg && Array.isArray(lastMsg.timeline) ? lastMsg.timeline.length : 0), runningTools,
      chatsSig, models.length, home, JSON.stringify(evidence),
    ].join('|');
    if (sig === remoteSig) return;
    remoteSig = sig;
    const msgs = remoteMessages(c);
    window.remona.remotePublish({
      chatId: c.id,
      activeId: c.id,
      title: c.title || 'reMona',
      mode: c.mode === 'agent' ? 'agent' : 'chat',
      running,
      model,
      queued: queueItems.length,
      queueItems,
      queueHeld,
      activity,
      startedAt: running ? Number((lastMsg && lastMsg.ts) || 0) || 0 : 0,
      config: cfg,
      pending: { tool: pendTool, plan, canContinue, question: pendQ ? remoteQuestionOf(c) : null },
      evidence,
      roots: {
        workspace: String(c.workspace || state.config.workspace || ''),
        project: proj ? String(projectPrimaryRoot(proj)) : '',
        home,
      },
      messages: msgs,
      chats,
      models,
      projects,
    });
  }

  function wireAccountBlock() {    const row = $('#sideAccount');
    const menu = $('#accountMenu');
    if (!row || !menu) return;
    const close = () => {
      menu.hidden = true;
      row.classList.remove('open');
      row.setAttribute('aria-expanded', 'false');
    };
    const open = () => {
      updateStatusUI();
      menu.hidden = false;
      row.classList.add('open');
      row.setAttribute('aria-expanded', 'true');
      replay(menu, 'anim-in', 420);   // bölümler sırayla belirir
    };
    row.onclick = () => (menu.hidden ? open() : close());

    const cta = $('#saSignIn');
    if (cta) cta.onclick = (e) => { e.stopPropagation(); accountLogin(); };
    const cx = $('#saCancel');
    if (cx) cx.onclick = async (e) => { e.stopPropagation(); await PROV().cancelLogin(); updateStatusUI(); };

    menu.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-am]');
      if (!b) return;
      const kind = b.dataset.am;
      const val = b.dataset.amVal || '';
      if (kind === 'login') { close(); await accountLogin(); return; }
      if (kind === 'logout') { close(); await accountLogout(); return; }
      if (kind === 'console') {
        close();
        const url = PROV().consoleUrl();
        if (url) window.remona.openExternal(url);
        else toast('Konsol adresi yok — Ayarlar → Model ayarları', 'err');
        return;
      }
      if (kind === 'plan') {
        close();
        accountInfo = { at: 0, view: null, busy: false };
        refreshAccountInfo(true).then(updateStatusUI);
        openSettings('istatistik');
        return;
      }
      if (kind === 'stats') { close(); openSettings('istatistik'); return; }
      if (kind === 'settings') { close(); openProviders(); return; }
      if (kind === 'theme') { state.config.theme = val; persist(); applyAppearance(); renderAccount(); return; }
      if (kind === 'imode') { state.config.imode = normalizeImode(val); persist(); applyAppearance(); renderAccount(); return; }
    });

    // kapanış sözleşmesi: dışarı tıklama + Esc (diğer menülerle aynı)
    document.addEventListener('click', (e) => {
      if (menu.hidden) return;
      if (!e.target.closest('#accountMenu') && !e.target.closest('#sideAccount')) close();
    });
    document.addEventListener('keydown', (e) => {
      if (!menu.hidden && e.key === 'Escape') { e.preventDefault(); close(); }
    });
    // Giriş/çıkış akışı (tarayıcı aşamaları dahil) hesap bloğunu canlı tutar;
    // boş durum metni ve giriş kartı da giriş durumuna bağlı olduğu için
    // ekran yansımaları birlikte tazelenir.
    if (PROV() && PROV().watchOauth) {
      PROV().watchOauth(() => {
        updateStatusUI();
        updateScreenUI();
        // Kimlik değişti: bağlantı durumu yeniden sayılır (çevrimdışı bandı
        // girişten sonra kalkar, çıkışta geri gelir).
        refreshConnState().catch(() => {});
      });
    }
  }

  function autoGrow() {
    const el = $('#input');
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 220) + 'px';
    syncScrollDownPos();
  }

  // ───────────────────────── açılış (yükleme) katmanı ─────────────────────────
  //
  // Ana süreç açılışta köprüyü, proxy havuzunu ve captcha tokenlarını hazırlar
  // (main.js → runBootSequence). Katman bu sırada yalnız markayı gösterir:
  // işaret + kelime markası ve sakin bir animasyon (bkz. styles.css → .boot).
  // Adım/günlük metni ÇİZİLMEZ; dizi durumu `window.remona.bootState()`ten okunur.
  // "Beklemeden aç" yalnız dizi uzarsa (4 sn) belirir ve diziyi arka plana
  // bırakıp uygulamayı hemen açar.

  let bootHidden = false;
  let bootSkipTimer = 0;
  const bootShownAt = Date.now();

  // `instant`: kaçış kapısı (tık/Esc) anında kapatır; dizi bitişi animasyonun
  // okunması için en az ~1.1 sn bekler (hızlı açılışta katman çakıp sönmesin).
  function bootHide(instant = false) {
    if (bootHidden) return;
    bootHidden = true;
    clearTimeout(bootSkipTimer);
    const el = $('#boot');
    if (!el) return;
    const wait = instant ? 0 : Math.max(0, 1100 - (Date.now() - bootShownAt));
    setTimeout(() => {
      el.classList.add('boot-done');
      setTimeout(() => { el.hidden = true; }, 320);
    }, wait);
  }

  // Dizi arka plana bırakılır (main süreç kalanı kendi tamamlar).
  async function bootSkipNow() {
    try { await window.remona.bootSkip(); } catch { /* yoksay */ }
    bootHide(true);
  }

  function initBoot() {
    if (!window.remona || !window.remona.bootState) { bootHide(); return; }
    // Marka işareti katmana HEMEN çizilir: tam mount() store yüklemesinden
    // sonra koşar, o ana kadar katman işaretsiz kalırdı.
    if (window.RemonaIcons && window.RemonaIcons.mount) window.RemonaIcons.mount($('#boot'));
    // Bitince kapan: katman kendiliğinden kaybolur, gecikme yok.
    const onUpdate = (s) => { if (!s || s.done || s.skipped) bootHide(); };
    if (window.remona.onBootUpdate) window.remona.onBootUpdate(onUpdate);
    const skip = $('#bootSkip');
    if (skip) {
      skip.onclick = () => { skip.disabled = true; bootSkipNow(); };
      // Kaçış kapısı: dizi ilk saniyelerde bitmezse görünür (Esc de çalışır).
      // `hidden` → `hidden=false` + rAF: katman açıkken odaklanabilir/ölü
      // düğme durmaz, beliriş yine yumuşak kalır.
      bootSkipTimer = setTimeout(() => {
        if (bootHidden || !skip.isConnected) return;
        skip.hidden = false;
        // Beliriş geçişi için BAŞLANGIÇ stili senkron sabitlenir (zorunlu
        // yeniden akış), sonra `.show` eklenir. Burada requestAnimationFrame
        // kullanmak kırılgandı: pencere örtülü/arka plandayken Chromium rAF'ı
        // askıya alıyor, düğme görünür kalıyor ama `.show` hiç gelmiyordu —
        // kaçış kapısı tıklanamaz (pointer-events) ve ölü bir düğme olarak
        // duruyordu. Senkron yeniden akış rAF'tan bağımsızdır.
        void skip.offsetWidth;
        skip.classList.add('show');
      }, 4000);
      document.addEventListener('keydown', (e) => {
        if (!bootHidden && e.key === 'Escape') { e.preventDefault(); bootSkipNow(); }
      });
    }
    window.remona.bootState().then(onUpdate).catch(() => bootHide());
  }

  // ───────────────────────────── init ─────────────────────────────

  // ── Açılış toparlaması: yarım kalan turlar ────────────────────────────────
  //
  // Uygulama bir tur SÜRERKEN kapandıysa (çökme, pencereyi kapatma, uzun
  // yeniden deneme beklemesi) kayıtta CANLI koşu işaretleri kalır: mesaj
  // sonsuza dek "yeniden deneniyor"/"bekleniyor" görünür ama arkasında koşan
  // akış yoktur — session yarım kalır. Açılışta bu işaretler temizlenir ve tur
  // "kesildi" olarak işaretlenir: kısmi iş yerinde kalır, "Devam et" ile
  // kaldığı yerden sürdürülür. (Alt ajanların kendi toparlaması vardır.)
  function recoverInterrupted() {
    let n = 0;
    for (const c of state.chats) {
      if (window.RemonaSubagents && window.RemonaSubagents.isSubChat && window.RemonaSubagents.isSubChat(c)) continue;
      const last = c.messages && c.messages[c.messages.length - 1];
      if (!last || last.role !== 'assistant' || !last.meta) continue;
      const meta = last.meta;
      const live = meta.running || meta.retrying || meta.transient || meta.reusePending ||
        meta.idleTimedOut || meta.continuing;
      if (!live) continue;
      delete meta.running;
      delete meta.retrying;
      delete meta.retryAttempt;
      delete meta.retryError;
      delete meta.transient;
      delete meta.reusePending;
      delete meta.idleTimedOut;
      delete meta.continuing;
      meta.stopped = true;
      meta.interrupted = true;
      meta.note = 'uygulama kapandı — yanıt burada durdu; "Devam et" ile kaldığı yerden sürdürün';
      meta.doneAt = meta.doneAt || Date.now();
      c.updatedAt = Date.now();
      n++;
    }
    if (n) {
      persist();
      renderChatList();
      renderChat();
    }
    return n;
  }

  // Sır kasası uyarısı: anahtarlar OS kasasına şifrelenemediyse ya da kayıtlı
  // bir zarf bu süreçte çözülemediyse Ayarlar → Genel → Güvenlik satırında
  // görünür. Sır DEĞERİ taşınmaz; yalnız durum bayrakları gelir (app:paths).
  function renderSecretVaultNotice() {
    const row = $('#secretVaultRow');
    const note = $('#secretVaultNote');
    if (!row || !note) return;
    const sv = state.secretVault || null;
    const fallback = !!(sv && sv.fallback);
    const locked = Number(sv && sv.locked) > 0;
    row.hidden = !(fallback || locked);
    if (fallback) {
      note.textContent = 'OS kasası kullanılamıyor: API anahtarları 0600 izinli düz metin dosyasında saklanıyor. Linux\'ta bir anahtar zinciri (gnome-libsecret / kwallet) kurun; dosya yalnız bu kullanıcı tarafından okunabilir.';
    } else if (locked) {
      note.textContent = 'Bazı kayıtlı sırlar bu oturumda çözülemedi (bozuk zarf ya da başka kullanıcı). İlgili anahtarları yeniden girin.';
    } else {
      note.textContent = '';
    }
  }

  async function init() {
    initBoot();
    // Kullanıcı klasörü (mobil dosya erişimi kökü) bir kez okunur: telefon
    // panelinden izin verilirse yayınlanan köklere eklenir.
    if (window.remona.appPaths) {
      try {
        const paths = await window.remona.appPaths();
        state.homeDir = String((paths && paths.home) || '');
        state.secretVault = (paths && paths.secrets) || null;
        renderSecretVaultNotice();
      } catch { /* yoksay */ }
    }
    try {
      const st = await window.remona.storeLoad();
      if (st) {
        state.config = { ...DEFAULT_CONFIG, ...(st.config || {}) };
        state.chats = Array.isArray(st.chats) ? st.chats : [];
        // Kayıt normalizasyonu: çizim yolu mesajın `meta` alanını DOĞRUDAN okur
        // (m.meta.subContainer, m.meta.agent …). Eski kayıtlarda `meta` alanı
        // yoktu; eksik olduğunda tek bir mesaj tüm transkriptin çizimini
        // düşürüyordu (yeni mesajlar her zaman meta ile doğar, yükleme yolu
        // güvence vermiyordu). Tek yerde tamamlanır — mesaj başına koruma
        // serpmek yerine yükleme kapısı.
        for (const c of state.chats) {
          if (!Array.isArray(c.messages)) { c.messages = []; continue; }
          for (const m of c.messages) {
            if (m && typeof m === 'object' && !m.meta) m.meta = {};
          }
        }
        // Silme bildirimi bu kümeye göre hesaplanır (bkz. persist/deletedChatIds).
        loadedChatIds = new Set(state.chats.map((c) => String(c.id || '')));
        state.projects = Array.isArray(st.projects) ? st.projects : [];
        state.workspaces = Array.isArray(st.workspaces) ? st.workspaces : [];
        // Proje şeması (reMona modeli): kök listesi + ana kök + pin alanları.
        // Eski `path` kayıtları köklere taşınır; değişiklik diske yazılır.
        let projectsChanged = false;
        for (const p of state.projects) if (normalizeProject(p)) projectsChanged = true;
        // Konum (pos) ilk kez dağıtılırken mevcut ETKİNLİK sırası korunur —
        // kullanıcı ilk sürüklemeyi yapana kadar liste bugünkü gibi görünür.
        if (state.projects.length) {
          const lastAt = (p) => state.chats.reduce((m, c) => (c.projectId === p.id ? Math.max(m, c.updatedAt || 0) : m), p.createdAt || 0);
          const missing = state.projects.filter((p) => !Number.isFinite(p.pos));
          if (missing.length) {
            const max = state.projects.reduce((m, p) => (Number.isFinite(p.pos) ? Math.max(m, p.pos) : m), -1);
            missing.sort((a, b) => lastAt(b) - lastAt(a)).forEach((p, i) => { p.pos = max + 1 + i; });
            projectsChanged = true;
          }
        }
        if (projectsChanged) saveDebounced();
        // Çalışma alanı kayıtları: eski kayıtlarda yoktu; sohbetlerdeki yoldan
        // türetilir, kanonik anahtarla tekilleştirilir. Kalıcı kimlik, yol
        // değişse de grubun kimliğini korur.
        let wsDirty = false;
        const seenWs = new Set();
        state.workspaces = (state.workspaces || []).filter((w) => w && w.path).map((w) => {
          const path = String(w.path).trim().replace(/[\\/]+$/, '');
          const key = wsKeyOf(path);
          if (!w.id) { w.id = 'ws-' + wsHash(key); wsDirty = true; }
          if (!w.title) { w.title = wsLabelOf(path); wsDirty = true; }
          if (!Number.isFinite(w.createdAt)) { w.createdAt = Date.now(); wsDirty = true; }
          if (typeof w.pinned !== 'boolean') { w.pinned = false; wsDirty = true; }
          w.path = path;
          if (seenWs.has(key)) return null;
          seenWs.add(key);
          return w;
        }).filter(Boolean);
        const wsBefore = state.workspaces.length;
        for (const c of state.chats) {
          if (!c.workspace) continue;
          ensureWorkspaceRecord(c.workspace, { persist: false });
        }
        if (state.config.workspace) ensureWorkspaceRecord(state.config.workspace, { persist: false });
        if (state.workspaces.length !== wsBefore) wsDirty = true;
        if (wsDirty) saveDebounced();
        state.chats.sort((a, b) => b.updatedAt - a.updatedAt);
      }
      // Model başlangıcı: `defaultModel` son seçimdir; YENİ sohbetler onunla
      // doğar. Başlamış sohbetler kendi `model` alanını KORUR (geçmiş konuşma
      // hangi modelle başladıysa öyle kalır) — aynalama yalnız başlamamışları ve
      // taslağı kapsar (alt ajan devri subagents.js, istatistik stats.js okur).
      setModel(state.config.defaultModel);
      // Bilgisayar kullanımı bayrağını ana sürece yaz: ajan döngüsü orada
      // koşar, kararı config'ten değil oradan okur. Açılışta bir kez.
      try {
        const cs = await window.remona.computerState();
        if (cs && typeof cs.supported === 'boolean') state.computerSupported = cs.supported;
        pushComputerEnabled(state.config.computerUse === true);
      } catch { /* ana süreç hazır değilse ayar kaydedilene kadar bekler */ }
      try {
        await fillImageGenPanel();
      } catch { /* görsel üretim durumu okunamadıysa varsayılan kapalı kalır */ }
      // GÖÇ (klasör → proje): eski kayıtlarda gruplama `chat.folder` metniyle
      // yapılıyordu. Projeler artık kimlikli nesneler; aynı adlı klasörler tek
      // projede birleşir, sohbetler projectId'ye bağlanır.
      let migrated = false;
      for (const c of state.chats) {
        if (!c.folder) continue;
        const p = ensureProject(c.folder);
        if (p && !c.projectId) c.projectId = p.id;
        delete c.folder;
        migrated = true;
      }
      // Yetim projectId'leri temizle (proje silinmiş ama sohbet bağlı kalmış).
      for (const c of state.chats) {
        if (c.projectId && !projectById(c.projectId)) { c.projectId = ''; migrated = true; }
      }
      // Aynısı zamanlanmış görevler için: silinmiş projeye bağlı görev projesiz
      // kalır (grupTasks da bunu kendini onaran biçimde uygular; buradaki tur
      // kaydı kalıcı hâle getirir, yoksa kimlik diskte bayat kalırdı).
      for (const t of state.config.automations || []) {
        if (t && t.projectId && !projectById(t.projectId)) { t.projectId = ''; migrated = true; }
      }
      if (migrated) saveDebounced();
      // GÖÇ (araç görselleri): depoyu ~30 kat şişiren tam çözünürlüklü base64
      // kareleri bir kez küçültür (gerekçe: shrinkShot). İlk çizimden SONRA
      // başlar — açılış bu işi beklemez.
      setTimeout(() => { compactStoredShots().catch(() => {}); }, 4000);
      // GÖÇ (tarayıcı): eskiden tüm sohbetler TEK tarayıcı oturumunu (sekme
      // listesi + persist:browser profili) paylaşıyordu. Artık her sohbetin
      // kendi sandbox'ı var. Eski liste açılışta ilk açılacak sohbete devredilir
      // ve o sohbet eski paylaşılan profili kullanmaya devam eder — mevcut
      // çerezler/oturumlar kaybolmaz.
      const legacyTabs = state.config.browser && Array.isArray(state.config.browser.tabs)
        ? state.config.browser.tabs.filter(Boolean)
        : [];
      if (legacyTabs.length) {
        const target = sortedChats().find((c) => !c.archived) || state.chats[0];
        if (target && !target.browser) {
          target.browser = {
            tabs: legacyTabs.slice(0, 8),
            activeTab: Number(state.config.browser.activeTab) || 0,
            partition: 'persist:browser',
          };
        }
        delete state.config.browser.tabs;
        delete state.config.browser.activeTab;
        saveDebounced();
      }
    } catch { /* boş başla */ }

    window.RemonaIcons.mount();
    window.RemonaPalette.init(() => paletteActions());
    // Tümleşik terminal paneli (terminal.js): ayar okuma, yükseklik kaydı ve
    // toast dışarıdan verilir — modül app.js'e bağımlı olmaz (sidedock.js
    // gibi kendi kendine yeter, sahibi odur).
    if (window.RemonaTerminal && window.RemonaTerminal.init) {
      window.RemonaTerminal.init({
        config: () => terminalCfg(),
        saveHeight: (h) => {
          state.config.terminal = { ...terminalCfg(), height: Math.round(Number(h) || 280) };
          saveDebounced();
        },
        toast,
      });
    }
    // Yan panel (dock): kapsam kimliği tarayıcı ve terminal ile AYNIdır (sohbet
    // kimliği). Panel içeriği (dosya sekmesi yolları) sohbete yazılır; panelin
    // açık olup olmadığı yalnız bellektedir — uygulama panelsiz başlar.
    if (window.RemonaSideDock && window.RemonaSideDock.init) {
      window.RemonaSideDock.init({
        loadScope: (key) => panelScopeSession(key),
        saveScope: (key, patch) => panelScopeSave(key, patch),
        // Göreli yol çalışma alanına göre çözülür (sidedock openFile + embed
        // okumaları): cwd uygulama köküdür, çalışma alanı değil.
        resolvePath: (p) => absWorkspacePath(p),
      });
    }
    // Alt ajanlar modülü (subagents.js) uygulama API'sini init ile alır; init
    // çağrılmazsa coder turları taskNote aşamasında hata verir.
    if (window.RemonaSubagents && window.RemonaSubagents.init) {
      window.RemonaSubagents.init({
        state, ICON, PERM_MODES, esc, md, uid, permOf, persist, toast,
        activeChat, selectChat, isStreaming, requestStop, scheduleRender,
        renderChat, renderChatList, runAgent, runTurnWithRetry, clipOutput,
        pickSubEffort, resolveWorkspace,
        // Kaldığı yerden sürme: kopan alt ajan denemesi de ana sohbetle AYNI
        // kuralı kullanır (kısmi iş [Devam] bağlamı olur, kartta korunur).
        hasResumableWork, resumeFromPartial,
        // Geçici-hata sınıflandırması app.js'te TEK kaynaktır (captcha_required,
        // context link dahil); alt ajan motoru
        // kendi zayıf kopyasını değil bunu kullansın.
        isTransientError,
        isSubChat: window.RemonaSubagents.isSubChat,
      });
    }
    // Ayarlar → Alt ajanlar (reMona Subagents eşi): liste/form modülü. Çalışma
    // alanı ve toast dışarıdan gelir; modül app.js'e bağımlı değildir.
    if (window.RemonaSubagentsAdmin && window.RemonaSubagentsAdmin.init) {
      window.RemonaSubagentsAdmin.init({
        workspace: () => state.config.workspace,
        toast,
      });
    }
    // Ajanlar (koordinasyon) paneli: defter ana süreçten okunur, çizim burada.
    if (window.RemonaAgents && window.RemonaAgents.init) {
      window.RemonaAgents.init({ state, esc, activeChat, resolveWorkspace, toast });
    }
    initJobBadge();
    // Git yan paneli: durum okuma ve kullanıcı eylemleri ana süreçten geçer
    // (providers/git.js + git:* IPC). Modül app.js'e bağımlı olmasın diye
    // yalnız çalışma alanını ve toast'ı init ile alır.
    if (window.RemonaGit && window.RemonaGit.init) {
      window.RemonaGit.init({ state, esc, activeChat, resolveWorkspace, toast });
    }
    // Bilgisayar kullanımı CANLI yüzeyi: "bilgisayar kontrol ediliyor" bandı,
    // eylem günlüğü ve kullanıcıya "Durdur" yolu. Modül (renderer/computer.js)
    // kendi DOM'unu kurar; burada yalnız ROZET/AYAR senkronu bağlanır:
    // kullanıcı banttan denetimi geri aldığında anahtar açık kalmamalı, aksi
    // hâlde ekranda "kapalı" yazan bir rozet "denetim sürüyor" bandının
    // altında kalırdı.
    if (window.RemonaComputer && window.RemonaComputer.init) {
      window.RemonaComputer.init();
      if (window.remona && typeof window.remona.onComputerState === 'function') {
        window.remona.onComputerState((st) => {
          if (!st || typeof st !== 'object') return;
          if (typeof st.supported === 'boolean') state.computerSupported = st.supported;
          const on = st.enabled === true;
          if (state.config.computerUse !== on) {
            state.config.computerUse = on;
            persist();
            renderChat();
          }
        });
      }
    }
    // Takip mesajı kuyruğu (queue.js): kuyruk mantığı + şeridi modülde. App
    // burada YALNIZ kendi parçalarını verir — modül sohbeti/akışı/sağlayıcıyı
    // bundan öğrenir, tersine değil (modül sağlayıcıdan bağımsız kalır).
    // steer/send köprüleri burada bağlanır: steer providers'a, pump ise
    // sendMessage'in KENDİSİNİ değil "sıradaki kaydı gönder" kapısını çağırır.
    if (window.RemonaQueue && window.RemonaQueue.init) {
      window.RemonaQueue.init({
        // Durum: kuyruk sohbet kaydında yaşar (chat.queue) — state ayrı tablo
        // tutmaz; chatById o kaydı bulur.
        chatById: (id) => state.chats.find((c) => c.id === id) || null,
        activeChat,
        isBusy: isChatBusy,
        steer: steerRun,
        // send: kuyruktan çıkan kaydı sohbete GÖNDERİR. false dönerse modül
        // kaydı kuyruğa geri koyar (kayıp yok). sendMessage kendi içinde
        // meşguliyet/provider kapılarına bakar; sıradaki kayıt zaten meşgul
        // DEĞİLKEN düşer, bu yüzden dönüş değeri önemlidir.
        send: (rec) => { sendMessage(rec.text); return true; },
        saveDebounced,
        toast,
        ask,
        icon: (name, size) => ICON(name, size),
        esc,
        $: (sel) => (sel ? $(sel) : null),
        onStripVisibility: () => {},
        render: () => renderQueueStrip(),
      });
    }
    // Tur gezgini (turn-nav.js): soldaki çentik şeridi. Tıklama sohbetin
    // kaydırma kabını hedefler; app yalnız "hangi tura" bilgisini verir.
    if (window.RemonaTurnNav && window.RemonaTurnNav.init) {
      window.RemonaTurnNav.init({
        onJump: (idx) => {
          const box = $('#messages');
          const el = box && box.querySelector('.msg[data-idx="' + idx + '"]');
          if (!el) return;
          const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 12;
          stickBottom = false;
          const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          box.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
        },
      });
    }
    // Bağlantı yaşam döngüsü (conn.js): tarayıcı sinyalleriyle YARI-AÇIK
    // bağlantıyı hemen yakalar. ajan döngüsü connection.ts eşi; reMona'da bu
    // parça hiç yoktu ve ölü bağlantı ancak 30 dakikalık boşluk dedektörüyle
    // (consumeSSE) fark ediliyordu — dizüstü uykudan uyandığında ya da ağ geri
    // geldiğinde kullanıcı dakikalarca bekliyordu. Modül KARAR verir, uygulama
    // burada: resync akan turların akışını boşluk-zaman-aşımı yolundan yeniden
    // bağlar, 'wake' beklemedeki denemeyi hemen uyandırır.
    if (window.RemonaConn && window.RemonaConn.init) {
      window.RemonaConn.init({
        isBusy: () => state.chats.some((c) => isStreaming(c.id)),
        silentMs: () => streamSilenceMs(),
        resync: () => { resyncStreams(); },
        onAction: (d) => { if (d.action === 'wake') wakeRetries(); },
      });
      window.RemonaConn.attach();
    }
    // Yarım kalan turlar: koşu ortasında kapanmış (canlı işaret taşıyan)
    // mesajlar "kesildi"ye çevrilir — kart sonsuza dek "yeniden deneniyor"
    // görünmez, "Devam et" ile kaldığı yerden sürer.
    try { recoverInterrupted(); } catch (e) { console.warn('tur toparlama:', e); }
    // Defterden çizelge kurtarma: ağ geçidi hazır olduktan SONRA, sessizce.
    // Hata kullanıcıya taşınmaz — kesinti işareti zaten görünür durumdadır.
    setTimeout(() => {
      restoreInterruptedFromLedger().catch((e) => console.warn('defter kurtarma:', e));
    }, 1200);
    bindUI();
    // Alt sistem bağlantıları AĞ BEKLEMEDEN kurulur: görünüm, bellek/MCP
    // panelleri, görev modalı ve sihirbaz kabloları sağlayıcı hazırlığından
    // bağımsızdır. Eskiden bu satırlar aşağıdaki await'lerin ARDINDA duruyordu;
    // geçici bir sağlayıcı hatası panel düğmelerini bağlantısız bırakıyordu.
    applyAppearance();
    wireParityExtras();
    renderChatList();
    updateScreenUI();
    const hk = $('#hintKey');
    if (hk) hk.textContent = 'Ctrl+P palet · Ctrl+K ara';

    // Açılışta aktif ekranın son sohbeti açılır; o ekranda hiç sohbet yoksa
    // diğer ekrandaki en yeni sohbet (ekranıyla birlikte) açılır.
    const first = sortedChats().find((c) => !c.archived && c.mode === activeScreen())
      || sortedChats().find((c) => !c.archived);
    if (first) selectChat(first.id);
    else renderChat({ jump: true });
    // Sağlayıcı listesi ÖNCE yüklenir: aksi hâlde "sağlayıcı yok" sanılıp
    // Ayarlar modalı boşuna açılır (ya da tam tersi). Ağ/ana süreç hatası
    // ARAYÜZ KURULUMUNU DURDURAMAZ: bu blok try/catch içindedir çünkü
    // aşağıdaki `wireParityExtras()` (görünüm, bellek/MCP panelleri, görev
    // nabzı, sihirbaz) her hâlükârda bağlanmalıdır — tek bir geçici sağlayıcı
    // hatası tüm alt sistemleri sessizce bağlantısız bırakıyordu.
    try {
      await PROV().load();
      updateStatusUI();
      setProvidersStatus('unknown');
      await loadAppLog();

      if (!PROV().enabled().length) {
        // Hiç sağlayıcı yok: kullanıcıyı doğrudan kataloğa götür.
        openProviders();
      } else {
        const ok = await providersRefresh({ quiet: true });
        if (!ok) toast('Bağlantılara ulaşılamıyor — Ayarlar → Model ayarları', 'err');
      }
    } catch (e) {
      console.warn('sağlayıcı hazırlığı atlandı:', e);
    }

    clearInterval(healthTimer);
    healthTimer = setInterval(() => {
      // Sağlayıcı hazırlığı periyodik yeniden sayılır: anahtar/giriş durumu
      // değişirse rozet kendini düzeltir.
      if (state.providers.total > 0) {
        providersReadiness()
          .then(() => setProvidersStatus(state.providers.ready > 0 ? 'ok' : 'down'))
          .catch(() => {});
      }
    }, 30000);

    // Sürüm bilgisini marka rozetine işle (başlıkta görünmez, tooltip'te).
    if (window.remona.appVersion) {
      window.remona.appVersion().then((v) => {
        const tag = $('.brand-tag');
        if (tag && v) tag.title = 'reMona v' + v;
      }).catch(() => {});
    }

    // Parite partisi 2'nin kalanı: görev nabzı + ilk açılış sihirbazı (boot
    // katmanı kapandıktan sonra değerlendirilir). Görünüm ve alt sistem
    // bağlantıları yukarıda (ağ beklemeden) kuruldu.
    startAutomationTimer();
    setTimeout(maybeStartOnboard, 1200);
  }

  // ═══════════════════════ parite partisi 2: alt sistemler ═══════════════════════
  // Görünüm · kısayol yardımı · dosya önizlemesi · mesaj düzenleme · bellek
  // paneli · zamanlanmış görevler · sihirbaz.

  // ── görünüm (tema / kod kaydırma) ─────────────────────────────────────
  const themeMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

  // syncWindowChrome — natif başlık çubuğu katmanını tema ile eşitler.
  // Renkler :root token'larından OKUNUR; sabit hex yazılmaz (DESIGN.md).
  // IPC yoksa (test/headless) sessiz no-op; hata sohbet akışını etkilemez.
  function syncWindowChrome() {
    if (!window.remona || typeof window.remona.setChrome !== 'function') return;
    try {
      const cs = getComputedStyle(document.documentElement);
      const color = String(cs.getPropertyValue('--bg') || '').trim();
      const symbol = String(cs.getPropertyValue('--muted') || '').trim();
      window.remona.setChrome({ color, symbol }).catch(() => {});
    } catch { /* krom eşitlemesi kritik değil */ }
  }

  // Sohbet kolonu genişliği seçenekleri (Ayarlar → Görünüm). Ölçüler CSS'te:
  // styles.css → --col (akışkan) ve html[data-chatwidth] varyantları.
  const CHAT_WIDTHS = ['dar', 'dengeli', 'genis'];
  // Köşe yuvarlaklığı ve yoğunluk AYNI sözleşmeyi izler (Ayarlar → Görünüm):
  // değer doğrulanır, tanınmayan değer "dengeli"ye düşer (kök tanım).
  const RADIUS_STEPS = ['sik', 'dengeli', 'yuvarlak'];
  const DENSITIES = ['ferah', 'dengeli', 'sik'];

  function applyAppearance() {
    const cfg = state.config;
    const theme = cfg.theme === 'light' || cfg.theme === 'system' ? cfg.theme : 'dark';
    const light = theme === 'light' || (theme === 'system' && themeMedia && themeMedia.matches);
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    // Sohbet kolonu ölçüsü: kabuğa yazılır, ölçü CSS'te (--col varyantları).
    document.documentElement.dataset.chatwidth = CHAT_WIDTHS.includes(cfg.chatWidth) ? cfg.chatWidth : 'dengeli';
    document.documentElement.dataset.radius = RADIUS_STEPS.includes(cfg.radius) ? cfg.radius : 'dengeli';
    document.documentElement.dataset.density = DENSITIES.includes(cfg.density) ? cfg.density : 'dengeli';
    syncWindowChrome(); // natif başlık çubuğu katmanı tema ile eşitlenir
    // Arayüz modu: "ofis" coder yüzeylerini gizler (hesap menüsü + sihirbaz).
    const appMode = normalizeImode(cfg.imode);
    document.body.classList.toggle('office-mode', appMode === 'office');
    // Sarma tercihi iki kapıdan da gelir: ayarlar onay kutusu (cfg) ve yan
    // panelin sarma düğmesi (localStorage — sidedock.js yazar).
    let wrap = cfg.codeWrap === true;
    try { wrap = wrap || localStorage.getItem('remona.spWrap') === '1'; } catch { /* yoksay */ }
    document.documentElement.classList.toggle('code-wrap', wrap);
  }
  if (themeMedia) {
    const onChange = () => { if (state.config.theme === 'system') applyAppearance(); };
    if (themeMedia.addEventListener) themeMedia.addEventListener('change', onChange);
    else if (themeMedia.addListener) themeMedia.addListener(onChange);
  }

  function fillAppearance() {
    const t = $('#inTheme'), w = $('#inCodeWrap'), c = $('#inChatWidth');
    const r = $('#inRadius'), d = $('#inDensity');
    if (t) t.value = state.config.theme || 'dark';
    if (w) w.checked = state.config.codeWrap === true;
    if (c) c.value = CHAT_WIDTHS.includes(state.config.chatWidth) ? state.config.chatWidth : 'dengeli';
    if (r) r.value = RADIUS_STEPS.includes(state.config.radius) ? state.config.radius : 'dengeli';
    if (d) d.value = DENSITIES.includes(state.config.density) ? state.config.density : 'dengeli';
  }
  function wireAppearance() {
    const t = $('#inTheme'), w = $('#inCodeWrap'), c = $('#inChatWidth');
    const r = $('#inRadius'), d = $('#inDensity');
    if (t) t.onchange = () => { state.config.theme = t.value; persist(); applyAppearance(); };
    if (w) w.onchange = () => { state.config.codeWrap = !!w.checked; persist(); applyAppearance(); };
    if (c) c.onchange = () => { state.config.chatWidth = c.value; persist(); applyAppearance(); };
    // Altı alan da fill/wire ÇİFTİNDE yaşar: doldurulmayan alan çıkışta
    // config'i siler (DESIGN.md · Ayarlar formu kuralı).
    if (r) r.onchange = () => { state.config.radius = r.value; persist(); applyAppearance(); };
    if (d) d.onchange = () => { state.config.density = d.value; persist(); applyAppearance(); };
  }

  // ── klavye kısayolları (aranabilir yardımcı; paletten açılır) ─────────
  const SHORTCUTS = [
    ['Yeni sohbet / coder görevi', 'Ctrl+N'],
    ['Komut paleti', 'Ctrl+P'],
    ['Çalışma alanı seçici', 'Ctrl+Shift+W'],
    ['Sohbet listesinde gezin', '↑/↓ · Home/End · PgUp/PgDn'],
    ['Satırı aç (sohbet/proje/grup)', 'Enter / Space'],
    ['Aramayı temizle', 'Esc (arama odaklıyken)'],
    ['Geri al: son turu sıfırla (dosyalar + iletiler)', 'Ctrl+Alt+Z'],
    ['Yinele: geri almayı geri getir', 'Ctrl+Alt+Y'],
    ['Kenar çubuğunda ara', 'Ctrl+K'],
    ['Ayarlar', 'Ctrl+,'],
    ['Model menüsü', 'Ctrl+M'],
    ['Düşünme eforunu döndür', 'Ctrl+T'],
    ['Sesli dikte', 'Ctrl+Shift+M'],
    ['Gömülü tarayıcı paneli', 'Ctrl+Shift+B'],
    ['Tümleşik terminal (sohbetin altında)', 'Ctrl+J'],
    ['Terminal: temizle / satır sonu', 'Ctrl+L / Ctrl+J (terminal odaklıyken)'],
    ['Kısayol yardımı', 'palet → "Klavye kısayolları"'],
    ['Gönder', 'Enter (composer)'],
    ['Yeni satır', 'Shift+Enter (composer)'],
    ['Koşu sürerken mesajı kuyruğa al', 'Enter (composer)'],
    ['Modalları kapat', 'Esc'],
    ['Tarayıcı: yeni sekme', 'Ctrl+T (panel odaklıyken)'],
    ['Tarayıcı: sekmeyi kapat', 'Ctrl+W (panel odaklıyken)'],
    ['Tarayıcı: adres çubuğu', 'Ctrl+L (panel odaklıyken)'],
    ['Tarayıcı: sekme değiştir', 'Ctrl+Tab / Ctrl+1…9'],
  ];

  function renderKeys(filter) {
    const body = $('#keysBody');
    if (!body) return;
    const q = String(filter || '').trim().toLocaleLowerCase('tr');
    const rows = SHORTCUTS.filter(([act, key]) => !q || (act + ' ' + key).toLocaleLowerCase('tr').includes(q));
    body.innerHTML = rows.length
      ? rows.map(([act, key]) => `<tr><td>${esc(act)}</td><td><kbd>${esc(key)}</kbd></td></tr>`).join('')
      : '<tr><td colspan="2" class="dim">Eşleşen kısayol yok</td></tr>';
  }
  function openKeysModal() { renderKeys($('#keysSearch') ? $('#keysSearch').value : ''); $('#modalKeys').classList.remove('hidden'); enterModal($('#modalKeys')); }
  function closeKeysModal() { $('#modalKeys').classList.add('hidden'); exitModal($('#modalKeys')); }

  // ── dosya önizleme (sekmeli modal) ────────────────────────────────────
  // ── Kod düzenleyici (B20) ────────────────────────────────────────────────
  // Dosya görüntüleyici düz `<pre>` idi: kullanıcı dosyada küçük bir
  // değişikliği TARİF EDEMİYORDU. Artık metin dosyaları düzenleyicide açılıyor;
  // Ctrl+K satır içi talimatı besteciye KAPSAMLI bir istem olarak yazıyor
  // (dosyayı kendisi DEĞİŞTİRMEZ — yazma yine ajanın onay akışından geçer).
  let fileEditor = null;
  function fileEditorHost() {
    let host = document.getElementById('fileEditorHost');
    if (host) return host;
    const pre = $('#fileContent');
    if (!pre || !pre.parentNode) return null;
    host = document.createElement('div');
    host.id = 'fileEditorHost';
    host.className = 'file-editor-host hidden';
    pre.parentNode.insertBefore(host, pre.nextSibling);
    return host;
  }
  function closeFileEditor() {
    if (fileEditor) {
      try { fileEditor.destroy(); } catch { /* zaten gitti */ }
      fileEditor = null;
    }
    const host = document.getElementById('fileEditorHost');
    if (host) host.classList.add('hidden');
    const pre = $('#fileContent');
    if (pre) pre.classList.remove('hidden');
  }
  // C04 — `opts.line` doluysa düzenleyici o satıra konumlanır (satır seçilir);
  // `opts.readOnly` eski sürüm içindir: satır içi talimat üretilmez.
  function mountFileEditor(name, content, path, opts) {
    if (!window.RemonaEditor || typeof window.RemonaEditor.create !== 'function') return false;
    const host = fileEditorHost();
    if (!host) return false;
    const o = opts || {};
    closeFileEditor();
    host.classList.remove('hidden');
    fileEditor = window.RemonaEditor.create(host, {
      path: path || name || '',
      value: content == null ? '' : String(content),
      readOnly: o.readOnly === true,
      ...(o.readOnly === true ? {} : {
        onInlineInstruction: ({ instruction, path: at, selectionText, range }) => {
          closeFileModal();
          const inp = $('#input');
          if (!inp) return;
          const where = at ? `\n\nDosya: ${at}` : '';
          const sel = selectionText
            ? `\n\nSeçili aralık (${range.start}-${range.end}):\n\`\`\`\n${selectionText}\n\`\`\``
            : '';
          inp.value = `Şu dosyada şu değişikliği yap: ${instruction}${where}${sel}`;
          if (typeof autoGrow === 'function') autoGrow();
          inp.focus();
          inp.selectionStart = inp.selectionEnd = inp.value.length;
        },
      }),
    });
    if (!fileEditor) { host.classList.add('hidden'); return false; }
    const pre = $('#fileContent');
    if (pre) pre.classList.add('hidden');
    const line = Number(o.line) || 0;
    const mountedEditor = fileEditor;
    if (line > 0) {
      // Satır başlangıcı karakter aralığına çevrilir; odaklama metin alanını
      // seçime kaydırır. enterModal 30 ms sonra odağı çalabileceği için
      // konumlama ondan SONRA yapılır. Bu arada başka dosya açıldıysa eski
      // zamanlayıcı YENİ düzenleyiciye dokunmaz.
      setTimeout(() => {
        if (!fileEditor || fileEditor !== mountedEditor) return;
        const input = fileEditor.input;
        const text = String(content == null ? '' : content);
        const lines = text.split('\n');
        const at = Math.max(1, Math.min(line, lines.length || 1));
        let start = 0;
        for (let i = 0; i < at - 1; i += 1) start += lines[i].length + 1;
        const end = start + (lines[at - 1] || '').length;
        try {
          input.focus();
          input.setSelectionRange(start, end);
        } catch { /* konumlama en iyi çaba */ }
      }, 60);
    }
    return true;
  }
  // Hangi dosya düzenleyicide açılır: yolu olan, ikili görünmeyen metin.
  function wantsEditor(content, path) {
    if (!path || content == null) return false;
    const s = String(content);
    if (!s || s === 'İçerik yükleniyor…') return false;
    return s.indexOf('\u0000') === -1;
  }

  function openFileModal(name, content, path, opts) {
    const o = opts || {};
    const tab = {
      name: name || 'dosya',
      path: path || '',
      line: Number(o.line) || 0,
      readOnly: o.readOnly === true,
      old: o.old === true,
      // Eski sürüm içeriği sekmede TUTULUR: sekme değişip geri dönüldüğünde
      // diskten GÜNCEL içerik okunursa "eski sürüm" etiketi yalan söylerdi.
      content: o.old === true ? String(content == null ? '' : content) : null,
    };
    const i = state.fileTabs.findIndex((t) => t.name === tab.name && t.path === tab.path);
    if (i >= 0) state.fileTabs[i] = Object.assign({}, state.fileTabs[i], tab);
    else state.fileTabs.push(tab);
    state.fileActive = i >= 0 ? i : state.fileTabs.length - 1;
    paintFileModal(content);
    $('#modalFile').classList.remove('hidden');
    enterModal($('#modalFile'));
  }
  function paintFileModal(content, info) {
    const tabs = $('#fileTabs'), body = $('#fileContent'), meta = $('#fileInfo'), title = $('#fileTitle');
    const active = state.fileTabs[state.fileActive] || { name: 'dosya', path: '' };
    if (title) title.textContent = active.name;
    if (tabs) tabs.innerHTML = state.fileTabs.map((t, i) =>
      `<button class="file-tab ${i === state.fileActive ? 'active' : ''}" data-file-tab="${i}">${esc(t.name)}</button>`).join('');
    // Metin dosyası + yolu varsa DÜZENLEYİCİ kurulur; kurulamazsa düz `<pre>`e
    // düşülür (sessiz boş ekran yok — içerik her durumda görünür).
    const editorOk = wantsEditor(content, active.path)
      && mountFileEditor(active.name, content, active.path, { line: active.line, readOnly: active.readOnly });
    if (body) {
      if (editorOk) body.textContent = '';
      else {
        closeFileEditor();
        body.textContent = content != null ? content : 'İçerik yükleniyor…';
        // Düzenleyici kurulamazsa satır yine görünür olsun: `<pre>` yaklaşık
        // satır yüksekliğiyle kaydırılır (tam seçim düzenleyici yolundadır).
        if (active.line > 0) {
          try {
            const lh = parseFloat(getComputedStyle(body).lineHeight) || 18;
            body.scrollTop = Math.max(0, (active.line - 1) * lh - 24);
          } catch { /* kaydırma en iyi çaba */ }
        }
      }
      // C04 — eski sürüm işareti DOM'da da taşınır (kapı/ekran okuyucu görür).
      body.dataset.oldVersion = active.old ? '1' : '';
      body.dataset.line = active.line ? String(active.line) : '';
    }
    if (meta) {
      meta.dataset.oldVersion = active.old ? '1' : '';
      meta.textContent = info || (active.old
        ? 'eski sürüm — silinen satır · ' + active.path + (active.line ? ':' + active.line : '') + ' · salt okunur'
        : (active.path ? active.path + (active.line ? ':' + active.line : '') : ''));
    }
  }
  function closeFileModal() {
    closeFileEditor();
    $('#modalFile').classList.add('hidden');
    exitModal($('#modalFile'));
  }
  function wireFileModal() {
    $('#modalFile').addEventListener('click', async (e) => {
      if (e.target === $('#modalFile') || e.target.closest('[data-close-file]')) { closeFileModal(); return; }
      const tab = e.target.closest('[data-file-tab]');
      if (tab) {
        state.fileActive = Number(tab.dataset.fileTab);
        const t = state.fileTabs[state.fileActive] || {};
        // C04 — eski sürüm sekmesi kendi snapshot içeriğini taşır; diskten
        // GÜNCEL içerik okunmaz (etiket ile içerik çelişmesin).
        if (t.old === true && typeof t.content === 'string') { paintFileModal(t.content); return; }
        paintFileModal('İçerik yükleniyor…');
        if (t.path && window.remona.fsPreview) {
          const r = await window.remona.fsPreview(t.path);
          paintFileModal(r && r.ok ? r.content : 'Hata: ' + ((r && r.error) || 'okunamadı'),
            r && r.ok ? `${r.size} bayt${r.truncated ? ' · ilk 512 KB' : ''}` : '');
        } else paintFileModal('');
        return;
      }
      if (e.target.closest('#btnFileExternal')) {
        const t = state.fileTabs[state.fileActive] || {};
        if (t.path) window.remona.openPath(t.path);
        else toast('Diskteki karşılığı olmayan içerik (ek/pano) — dış açma yok', 'err');
      }
    });
  }

  // absWorkspacePath — dosya açma yollarının TEK normalizasyonu: mutlak yol
  // olduğu gibi kalır, GÖRELİ yol aktif çalışma alanına göre çözülür. Bu adım
  // şart: ana süreçteki file:read / fs:preview göreli yolu KENDİ cwd'sine göre
  // çözer ve cwd çalışma alanı değil uygulamanın kaynak/kurulum klasörüdür —
  // çözülmeyen yol sessizce "bulunamadı"ya düşer (araç kartı ve "değişen
  // dosyalar" satırı göreli yol taşır).
  function absWorkspacePath(p) {
    const raw = String(p == null ? '' : p).trim();
    if (!raw) return '';
    if (/^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(raw)) return raw;
    const ws = String(workspaceForTools() || '').trim();
    if (!ws) return raw;
    return ws.replace(/[\\/]+$/, '') + '/' + raw.replace(/^\.?[\\/]+/, '');
  }

  // Çalışma alanından bir yolu açar: dosya YAN PANELİN Dosyalar sekmesinde
  // açılır (sohbet başına sekme — README'nin tarif ettiği davranış); yan panel
  // yoksa/okuyamazsa sekmeli modal yedek yol olarak kalır. İki çağıran var:
  // araç satırının önizleme düğmesi ve koşunun "değişen dosyalar" alt bilgisi.
  async function openWorkspaceFile(p) {
    const rel = absWorkspacePath(p);
    if (!rel) { toast('Dosya yolu yok', 'err'); return; }
    if (window.RemonaSideDock && typeof window.RemonaSideDock.openFile === 'function') {
      const r = await window.RemonaSideDock.openFile(rel);
      if (r && r.ok) return;
    }
    const r = window.remona.fsPreview ? await window.remona.fsPreview(rel) : { ok: false, error: 'desteklenmiyor' };
    if (!r.ok) { toast(r.error || 'okunamadı', 'err'); return; }
    openFileModal(r.name, r.content, r.path);
    paintFileModal(r.content, `${r.size} bayt${r.truncated ? ' · ilk 512 KB' : ''}`);
  }

  // C04 — hedefi SATIRDA açar: dosya yan panelde değil, mevcut düzenleyici
  // yüzeyinde (modal + editor.js) konumlanır. Yan panel satır vurgusu
  // taşımadığı için bu yol seçildi; yeni bir düzenleyici eklenmedi.
  async function openWorkspaceFileAt(p, line) {
    const rel = absWorkspacePath(p);
    if (!rel) { toast('Dosya yolu yok', 'err'); return; }
    const r = window.remona && window.remona.fsPreview
      ? await window.remona.fsPreview(rel)
      : { ok: false, error: 'desteklenmiyor' };
    if (!r || !r.ok) { toast((r && r.error) || 'okunamadı', 'err'); return; }
    const at = Number(line) || 0;
    openFileModal(r.name, r.content, r.path, { line: at });
    paintFileModal(r.content, `${r.size} bayt${r.truncated ? ' · ilk 512 KB' : ''}${at ? ' · L' + at : ''}`);
  }

  // C04 — SİLİNMİŞ satır: koşu öncesi içerik SALT OKUNUR açılır ve etiketlenir.
  async function openWorkspaceTextAt(p, content, opts) {
    const o = opts || {};
    const rel = absWorkspacePath(p);
    if (!rel) { toast('Dosya yolu yok', 'err'); return; }
    const name = String(rel).split(/[\\/]/).pop() || 'dosya';
    openFileModal(name, content, rel, { line: o.line, readOnly: true, old: o.old === true });
  }

  // Araç kartından dosya önizleme: yol zaman çizelgesindeki parçanın args'ından
  // çözülür (yol yoksa düğme de çizilmez).
  async function openFileFromToolPart(chat, msgIdx, tIdx) {
    const msg = chat && chat.messages[msgIdx];
    const part = msg && Array.isArray(msg.timeline) ? msg.timeline[tIdx] : null;
    const p = part ? toolArgsPath(part.args) : '';
    if (!p) { toast('Bu araç kaydında dosya yolu yok', 'err'); return; }
    await openWorkspaceFile(p);
  }

  // ── mesaj düzenleme ───────────────────────────────────────────────────
  let editing = { chatId: '', idx: -1 };
  function openEditMsgModal(chat, idx) {
    editing = { chatId: chat.id, idx };
    $('#editMsgText').value = contentText(chat.messages[idx].content);
    $('#modalEditMsg').classList.remove('hidden');
    enterModal($('#modalEditMsg'));
    setTimeout(() => $('#editMsgText').focus(), 50);
  }
  function closeEditMsgModal() { $('#modalEditMsg').classList.add('hidden'); exitModal($('#modalEditMsg')); }
  async function saveEditedMessage() {
    const chat = state.chats.find((c) => c.id === editing.chatId) || (activeChat() && activeChat().id === editing.chatId ? activeChat() : null);
    if (!chat || editing.idx < 0) { closeEditMsgModal(); return; }
    const newText = $('#editMsgText').value.trim();
    if (!newText) { toast('Mesaj boş olamaz', 'err'); return; }
    closeEditMsgModal();
    const idx = editing.idx;
    const old = chat.messages[idx];
    chat.messages = chat.messages.slice(0, idx);
    chat.messages.push({ role: 'user', content: newText, ts: old && old.ts || Date.now(), ...(old && old.attachments ? { attachments: old.attachments } : {}) });
    chat.updatedAt = Date.now();
    saveDebounced();
    renderChatList();
    renderChat({ jump: true });
    clearStop(chat.id);
    await runTurnWithRetry(chat);
    if (chat.mode === 'agent' && window.RemonaSubagents) {
      try { await window.RemonaSubagents.maybeAuto(chat); } catch { /* yoksay */ }
    }
  }

  // ── bellek paneli (Ayarlar → Çalıştırma) ─────────────────────────────
  function memoryPathFor(ws) {
    const base = String(ws || state.config.workspace || '').trim();
    return base ? base.replace(/[\\/]+$/, '') + '/.remona/memory.md' : '';
  }

  // ── D13 · proje hafızası paneli ────────────────────────────────────────
  //
  // Yapısal kayıtlar memory.md içinde tek satırlık HTML yorumudur
  // (`providers/project-memory.js` ile AYNI biçim): base64 JSON. Panel bu
  // satırları ayrıştırır, serbest notlara dokunmadan yeniden yazar. Eylemler
  // MEVCUT memoryWrite köprüsünü kullanır — yeni IPC yüzeyi açılmaz.
  // Düğmeler native `button`dur (Tab + Enter/Space); durum yalnız renkle
  // değil "onay bekliyor/onaylı/süresi doldu" METNİYLE yazılır.
  const PROJMEM_RECORD_RE = /^\s*<!--\s*remona:memory:v1\s+([A-Za-z0-9+/=]+)\s*-->\s*$/;
  const PROJMEM_TOMB_RE = /^\s*<!--\s*remona:memory-tombstone:v1\s+([A-Za-z0-9+/=]+)\s*-->\s*$/;
  const PROJMEM_MIN_HASH = 8;
  const pmTr = (s) => (window.RemonaI18N && window.RemonaI18N.t ? window.RemonaI18N.t(String(s)) : String(s));

  function pmB64Encode(obj) {
    const bytes = new TextEncoder().encode(JSON.stringify(obj));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function pmB64Decode(value) {
    const bin = atob(String(value || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  // Provider ile AYNI hash/normalizasyon: silinen satırın mezar taşı burada
  // üretilse bile ajan süzgeci (providers/project-memory.js) tanır.
  function pmFnv1a(value) {
    const text = String(value == null ? '' : value);
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }
  function pmNormLine(value) {
    return String(value == null ? '' : value).toLocaleLowerCase('tr')
      .replace(/[çÇ]/g, 'c').replace(/[ğĞ]/g, 'g').replace(/[ıİ]/g, 'i')
      .replace(/[öÖ]/g, 'o').replace(/[şŞ]/g, 's').replace(/[üÜ]/g, 'u')
      .replace(/\s+/g, ' ').trim();
  }
  function pmHashes(text) {
    const out = new Set();
    const body = String(text == null ? '' : text);
    const full = pmNormLine(body);
    if (full.length >= PROJMEM_MIN_HASH) out.add(pmFnv1a(full));
    for (const line of body.split(/\r?\n/)) {
      const n = pmNormLine(line);
      if (n.length >= PROJMEM_MIN_HASH) out.add(pmFnv1a(n));
    }
    return [...out].sort();
  }
  function pmTokenHashes(text) {
    const out = new Set();
    for (const raw of String(text == null ? '' : text).toLocaleLowerCase('tr')
      .replace(/[çÇ]/g, 'c').replace(/[ğĞ]/g, 'g').replace(/[ıİ]/g, 'i')
      .replace(/[öÖ]/g, 'o').replace(/[şŞ]/g, 's').replace(/[üÜ]/g, 'u')
      .split(/[^a-z0-9_]+/)) {
      if (raw.length < 12) continue;
      out.add(pmFnv1a(raw));
    }
    return [...out].sort();
  }
  function pmParse(text) {
    const records = [];
    const tombstones = [];
    const legacy = [];
    for (const line of String(text == null ? '' : text).split(/\r?\n/)) {
      let m = PROJMEM_RECORD_RE.exec(line);
      if (m) {
        try {
          const rec = pmB64Decode(m[1]);
          if (rec && rec.id && rec.text && rec.source && rec.expiresAt != null) records.push(rec);
        } catch { /* bozuk satır serbest metne düşmez */ }
        continue;
      }
      m = PROJMEM_TOMB_RE.exec(line);
      if (m) {
        try {
          const tomb = pmB64Decode(m[1]);
          if (tomb && tomb.id && Array.isArray(tomb.hashes)) tombstones.push(tomb);
        } catch { /* yoksay */ }
        continue;
      }
      legacy.push(line);
    }
    return { records, tombstones, legacy: legacy.join('\n').replace(/\s+$/, '') };
  }
  function pmSerialize(parsed) {
    const parts = [];
    const legacy = String(parsed.legacy || '').replace(/\s+$/, '').trim();
    if (legacy) parts.push(legacy);
    for (const rec of parsed.records) parts.push('<!-- remona:memory:v1 ' + pmB64Encode(rec) + ' -->');
    for (const tomb of parsed.tombstones) parts.push('<!-- remona:memory-tombstone:v1 ' + pmB64Encode(tomb) + ' -->');
    return parts.length ? parts.join('\n') + '\n' : '';
  }
  function pmDate(ms) {
    const n = Number(ms);
    return Number.isFinite(n) ? new Date(n).toISOString().slice(0, 10) : '—';
  }
  function pmSourceLabel(source) {
    const src = source && typeof source === 'object' ? source : {};
    if (src.kind === 'run') return 'koşu:' + (src.runId || src.ref || '—');
    if (src.kind === 'file') return 'dosya:' + (src.ref || '—');
    if (src.kind === 'user') return 'kullanıcı:' + (src.ref || '—');
    return '—';
  }
  function pmState(rec, now) {
    if (!rec) return 'rejected';
    if (rec.status === 'rejected') return 'rejected';
    if (Number(rec.expiresAt) <= Number(now)) return 'expired';
    return rec.status === 'approved' ? 'approved' : 'proposed';
  }
  function pmStateText(st) {
    return pmTr({ proposed: 'Onay bekliyor', approved: 'Onaylı', expired: 'Süresi doldu', rejected: 'Reddedildi' }[st] || 'Onay bekliyor');
  }
  function projMemPanelHTML(parsed, now) {
    const rows = parsed.records
      .map((rec) => ({ rec, state: pmState(rec, now) }))
      .sort((a, b) => {
        const order = { proposed: 0, approved: 1, expired: 2, rejected: 3 };
        return (order[a.state] - order[b.state]) || String(a.rec.id).localeCompare(String(b.rec.id));
      });
    const counts = rows.reduce((acc, r) => { acc[r.state] = (acc[r.state] || 0) + 1; return acc; }, {});
    const open = ['proposed', 'approved', 'expired', 'rejected'].filter((s) => counts[s])
      .map((s) => `${counts[s]} ${pmStateText(s).toLocaleLowerCase('tr')}`).join(' · ');
    const body = rows.length ? rows.map(({ rec, state }) => {
      const actions = [];
      if (state === 'proposed') {
        actions.push(`<button type="button" class="projmem-btn" data-projmem-approve="${esc(rec.id)}" aria-label="${esc(pmTr('Bu hafıza önerisini onayla'))}">${esc(pmTr('Onayla'))}</button>`);
        actions.push(`<button type="button" class="projmem-btn" data-projmem-reject="${esc(rec.id)}" aria-label="${esc(pmTr('Bu hafıza önerisini reddet'))}">${esc(pmTr('Öneriyi reddet'))}</button>`);
      }
      actions.push(`<button type="button" class="projmem-btn projmem-danger" data-projmem-delete="${esc(rec.id)}" aria-label="${esc(pmTr('Bu hafıza kaydını sil'))}">${esc(pmTr('Sil'))}</button>`);
      return `
        <div class="projmem-row" data-projmem-id="${esc(rec.id)}" data-projmem-state="${esc(state)}">
          <div class="projmem-main">
            <span class="projmem-text">${esc(rec.text)}</span>
            <span class="projmem-meta">${esc(pmTr('Dal'))}: <b>${esc(rec.branch || 'main')}</b> · ${esc(pmTr('Kaynak'))}: ${esc(pmSourceLabel(rec.source))} · ${esc(pmTr('Son kullanma'))}: ${esc(pmDate(rec.expiresAt))}</span>
          </div>
          <div class="projmem-side">
            <span class="projmem-state">${esc(pmStateText(state))}</span>
            <span class="projmem-actions">${actions.join('')}</span>
          </div>
        </div>`;
    }).join('') : `<p class="projmem-empty">${esc(pmTr('Henüz proje hafızası kaydı yok. Ajanın önerdiği notlar burada onay bekler.'))}</p>`;
    return `
      <div class="projmem-head">
        <span class="projmem-title">${esc(pmTr('Proje hafızası kayıtları'))}</span>
        <span class="projmem-count">${esc(open || pmTr('kayıt yok'))}</span>
      </div>
      <div class="projmem-rows">${body}</div>
      <p class="projmem-note">${esc(pmTr('Onaylanan kayıt bağlama girer; öneri, reddedilen ve süresi dolmuş kayıt girmez. Silme; arama dizinini ve özet kopyalarını da kapsar.'))}</p>`;
  }
  function ensureProjMemPanel() {
    let box = $('#projMemPanel');
    if (box) return box;
    const memText = $('#memText');
    if (!memText || !memText.parentNode) return null;
    box = document.createElement('section');
    box.id = 'projMemPanel';
    box.className = 'projmem';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', pmTr('Proje hafızası önerileri'));
    memText.parentNode.insertBefore(box, memText.nextSibling);
    return box;
  }
  function renderProjMemPanel() {
    const box = ensureProjMemPanel();
    if (!box) return;
    const parsed = pmParse(($('#memText') || {}).value);
    box.innerHTML = projMemPanelHTML(parsed, Date.now());
  }
  async function saveMemoryFile() {
    const p = memoryPathFor(($('#inMemWs') || {}).value);
    if (!p) { toast('Çalışma alanı seçin', 'err'); return { ok: false }; }
    const r = window.remona.memoryWrite ? await window.remona.memoryWrite(p, $('#memText').value) : { ok: false };
    if (r.ok) { toast('Bellek kaydedildi', 'ok'); $('#memInfo').textContent = `${p} · ${r.size} bayt`; }
    else toast('Bellek kaydedilemedi: ' + (r.error || '?'), 'err');
    return r;
  }
  async function projMemAction(kind, id) {
    const parsed = pmParse(($('#memText') || {}).value);
    const i = parsed.records.findIndex((r) => String(r.id) === String(id));
    if (i < 0) return;
    const rec = parsed.records[i];
    const now = Date.now();
    if (kind === 'approve') {
      if (pmState(rec, now) !== 'proposed') { toast('Yalnız süresi dolmamış öneri onaylanır', 'err'); return; }
      parsed.records[i] = { ...rec, status: 'approved', approvedBy: 'user' };
    } else if (kind === 'reject') {
      if (pmState(rec, now) !== 'proposed') { toast('Yalnız öneri reddedilir', 'err'); return; }
      parsed.records[i] = { ...rec, status: 'rejected' };
    } else if (kind === 'delete') {
      const yes = await ask({ title: 'Hafıza kaydını sil', text: 'Kayıt bağlamdan ve aramadan düşer; geçmiş özet kopyalarındaki satırları da temizlenir.', okLabel: 'Sil' });
      if (!yes) return;
      parsed.tombstones.push({ id: rec.id, hashes: pmHashes(rec.text), tokens: pmTokenHashes(rec.text), deletedAt: now });
      parsed.records.splice(i, 1);
    }
    $('#memText').value = pmSerialize(parsed);
    renderProjMemPanel();
    await saveMemoryFile();
  }
  function fillMemoryPanel() {
    const inp = $('#inMemWs');
    if (!inp) return;
    if (!inp.value) inp.value = state.config.workspace || '';
    loadMemoryPanel();
  }
  async function loadMemoryPanel() {
    const p = memoryPathFor(($('#inMemWs') || {}).value);
    const info = $('#memInfo');
    if (!p) {
      $('#memText').value = '';
      renderProjMemPanel();
      if (info) info.textContent = 'çalışma alanı seçilmedi — ajan belleği proje klasöründe tutar';
      return;
    }
    if (info) info.textContent = 'yükleniyor…';
    const r = window.remona.memoryRead ? await window.remona.memoryRead(p) : { ok: false, error: 'desteklenmiyor' };
    if (r.ok) {
      $('#memText').value = r.content || '';
      if (info) info.textContent = `${p} · ${r.size} bayt`;
    } else {
      $('#memText').value = '';
      if (info) info.textContent = p + ' — ' + (r.error || 'okunamadı');
    }
    renderProjMemPanel();
  }
  function wireMemoryPanel() {
    $('#btnMemPick').onclick = async () => {
      const dir = await pickFolder('Bellek klasörü (çalışma alanı) seç');
      if (dir) { $('#inMemWs').value = dir; await loadMemoryPanel(); }
    };
    $('#btnMemLoad').onclick = () => loadMemoryPanel();
    $('#btnMemSave').onclick = () => saveMemoryFile();
    $('#btnMemClear').onclick = async () => {
      const yes = await ask({ title: 'Belleği temizle', text: 'memory.md boşaltılsın mı? Ajanın proje notları silinir.', okLabel: 'Temizle' });
      if (!yes) return;
      $('#memText').value = '';
      renderProjMemPanel();
      $('#btnMemSave').onclick && $('#btnMemSave').click();
    };
    const memText = $('#memText');
    if (memText) memText.addEventListener('input', () => renderProjMemPanel());
    const box = ensureProjMemPanel();
    if (box && !box.dataset.wired) {
      box.dataset.wired = '1';
      box.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('button[data-projmem-approve],button[data-projmem-reject],button[data-projmem-delete]') : null;
        if (!btn) return;
        const id = btn.dataset.projmemApprove || btn.dataset.projmemReject || btn.dataset.projmemDelete;
        const kind = btn.dataset.projmemApprove ? 'approve' : (btn.dataset.projmemReject ? 'reject' : 'delete');
        projMemAction(kind, id).catch(() => toast('Hafıza işlemi uygulanamadı', 'err'));
      });
    }
  }

  // ── MCP sunucuları (Ayarlar → MCP sunucuları) ─────────────────────────
  //
  // Model Context Protocol istemcisi ana süreçte yaşar (providers/mcp.js):
  // sunucu süreçleri, el sıkışma, araç keşfi ve çağrı orada; bu panel yalnız
  // durumu okur ve eylemleri tetikler (bağlan/kopar/kaydet/sil). Yapılandırma
  // iki katmanlıdır — proje (<çalışma alanı>/.remona/mcp.json) uygulama katmanını
  // ezer; form yalnız uygulama katmanına yazar.
  let mcpSelected = '';
  let mcpRows = [];
  // Sıra numarası: tazelemeler üst üste binebilir (kaydet → bağlan → olay
  // itkisi). Yavaş kalan ESKİ yanıt yeni listeyi ezmesin diye yalnız en son
  // isteğin yanıtı çizilir.
  let mcpSeq = 0;

  function mcpWorkspace() {
    const inp = $('#inMcpWs');
    if (inp && !inp.value) inp.value = state.config.workspace || '';
    return String((inp || {}).value || '').trim();
  }

  function mcpBadge(status) {
    const map = {
      ready: ['bağlı', 'ok'],
      connecting: ['bağlanıyor…', 'warn'],
      error: ['hata', 'err'],
      stopped: ['durdu', 'err'],
      new: ['hazır', 'dim'],
      disabled: ['kapalı', 'dim'],
      // Proje (depo) yapılandırması: sunucu BAŞLATILMADI — kullanıcı onayı
      // bekliyor (bkz. providers/mcp.js onay deposu).
      'pending-approval': ['onay bekliyor', 'warn'],
    };
    const hit = map[status] || [String(status || '?'), 'dim'];
    return `<span class="mcp-badge ${hit[1]}">${esc(hit[0])}</span>`;
  }

  function renderMcpList(data) {
    const box = $('#mcpList');
    if (!box) return;
    const rows = (data && Array.isArray(data.servers)) ? data.servers : [];
    const errs = (data && Array.isArray(data.errors)) ? data.errors : [];
    mcpRows = rows;
    if (!rows.length && !errs.length) {
      box.innerHTML = '<p class="dim">Kayıtlı MCP sunucusu yok. Aşağıdaki formla ekleyin — tanım JSON’dur ' +
        '(standart biçim: <code>command</code>/<code>args</code> ya da <code>type:"http"</code>/<code>url</code>).</p>';
      return;
    }
    const html = [];
    for (const r of rows) {
      const tools = Array.isArray(r.tools) && r.tools.length
        ? `<div class="mcp-tools">${esc(r.tools.slice(0, 24).join(', '))}${r.tools.length > 24 ? ` … +${r.tools.length - 24}` : ''}</div>`
        : '';
      const err = r.error ? `<div class="mcp-err">${esc(r.error)}</div>` : '';
      // Onay bekleyen satırda kullanıcı NEYİ onayladığını görmeli: depoyla gelen
      // tanımın çalıştıracağı komut (ya da uzak adres) satırda gösterilir.
      const cmd = r.approvalNeeded
        ? String(r.command ? `${r.command} ${(r.args || []).join(' ')}`.trim() : (r.url || '')).trim()
        : '';
      const cmdLine = cmd ? `<div class="mcp-cmd">${esc(cmd)}</div>` : '';
      const where = r.source === 'project' ? 'proje'
        : r.source === 'agents' ? '.agents (~/.agents)'
          : 'uygulama';
      // `computer-use` rozeti: bu sunucu masaüstünü denetliyor.
      // Yerel `computer` aracı kapalıyken bile ajanın ekran denetimi vardır;
      // satırda bunu görmek "kapalı" sanıp sunucuyu kapatmasın.
      const meta = `${r.transport} · ${where}${r.enabled ? '' : ' · kapalı'}`
        + `${r.readOnly ? ' · salt okunur' : ''}${r.autoApprove ? ' · oto-onay' : ''}${r.computerUse ? ' · computer-use' : ''} · ${r.toolCount} araç`
        + `${r.approvalNeeded ? ' · depo yapılandırması — onay gerekli' : ''}`;
      html.push(`
        <div class="mcp-row${mcpSelected === r.name ? ' sel' : ''}">
          <div class="mcp-row-head">
            <button class="mcp-pick" data-mcp-pick="${esc(r.name)}" type="button">${esc(r.name)}</button>
            ${mcpBadge(r.status)}
            <span class="mcp-meta dim">${esc(meta)}</span>
          </div>
          ${tools}${cmdLine}${err}
          <div class="row">
            <button class="btn-ghost" data-mcp-connect="${esc(r.name)}" type="button">${r.approvalNeeded ? 'Onayla ve bağlan' : 'Bağlan / test'}</button>
            <button class="btn-ghost" data-mcp-disconnect="${esc(r.name)}" type="button">Kopar</button>
            ${(r.error || r.status === 'error') ? `<button class="btn-ghost mcp-fix-btn" data-mcp-fix="${esc(r.name)}" type="button" title="Bu sunucunun bağlantı hatasını ajana devret">Ajanla Onar</button>` : ''}
          </div>
        </div>`);
    }
    for (const e of errs) {
      html.push(`<div class="mcp-row"><div class="mcp-err">${esc(e.file)}: ${esc(e.error)}</div></div>`);
    }
    box.innerHTML = html.join('');
  }

  async function fillMcpPanel() {
    mcpWorkspace();
    const seq = ++mcpSeq;
    const box = $('#mcpList');
    if (box) box.innerHTML = '<p class="dim">yükleniyor…</p>';
    const api = window.remona && window.remona.mcpList;
    const data = api ? await api(mcpWorkspace()) : null;
    if (seq !== mcpSeq) return;   // daha yeni bir tazeleme kazandı
    renderMcpList(data);
    const info = $('#mcpInfo');
    if (info) {
      info.textContent = data
        ? `${(data.servers || []).length} sunucu · uygulama dosyası: ${data.userFile || '(kapalı)'}`
        : 'MCP kullanılamıyor (ana süreç eski olabilir)';
    }
  }

  function mcpFillForm(name, spec) {
    if ($('#inMcpName')) $('#inMcpName').value = name || '';
    if ($('#inMcpSpec')) $('#inMcpSpec').value = spec ? JSON.stringify(spec, null, 2) : '';
  }

  function mcpReadForm() {
    const name = String(($('#inMcpName') || {}).value || '').trim();
    const raw = String(($('#inMcpSpec') || {}).value || '').trim();
    if (!name) { toast('Sunucu adı gerekli', 'err'); return null; }
    let spec;
    try { spec = JSON.parse(raw || '{}'); } catch (e) { toast('JSON çözümlenemedi: ' + ((e && e.message) || e), 'err'); return null; }
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) { toast('Tanım bir JSON nesnesi olmalı', 'err'); return null; }
    if (!spec.command && !spec.url) { toast('Tanımda `command` (stdio) ya da `url` (uzak) gerekli', 'err'); return null; }
    return { name, spec };
  }

  function wireMcpPanel() {
    const list = $('#mcpList');
    if (list) {
      list.addEventListener('click', async (e) => {
        const pick = e.target.closest('[data-mcp-pick]');
        if (pick) {
          mcpSelected = pick.dataset.mcpPick;
          const row = mcpRows.find((x) => x.name === mcpSelected);
          mcpFillForm(mcpSelected, row && row.raw ? row.raw : undefined);
          renderMcpList({ servers: mcpRows });
          return;
        }
        const con = e.target.closest('[data-mcp-connect]');
        if (con) {
          const name = con.dataset.mcpConnect;
          con.disabled = true;
          toast(`MCP: ${name} bağlanıyor…`, '');
          const r = await window.remona.mcpConnect(mcpWorkspace(), name);
          con.disabled = false;
          if (!r || r.ok === false) toast('MCP: ' + ((r && r.error) || 'bağlanamadı'), 'err');
          else renderMcpList(r);
          return;
        }
        const dis = e.target.closest('[data-mcp-disconnect]');
        if (dis) {
          const r = await window.remona.mcpDisconnect(mcpWorkspace(), dis.dataset.mcpDisconnect);
          renderMcpList(r || { servers: mcpRows });
          return;
        }
        const fix = e.target.closest('[data-mcp-fix]');
        if (fix) {
          const name = fix.dataset.mcpFix;
          const row = mcpRows.find((x) => x.name === name);
          const err = (row && row.error) || 'Bilinmeyen bağlantı hatası';
          const p = `MCP sunucusu '${name}' başlatılamadı veya bağlantı hatası verdi:\n${err}\nLütfen yapılandırmayı ve bağımlılıkları kontrol edip onar.`;
          closeSettings();
          const inp = $('#input');
          if (inp) {
            inp.value = p;
            inp.focus();
            autoGrow();
          }
          toast(`MCP onarım isteği hazırlandı: ${name}`, 'ok');
          return;
        }
      });
    }
    if ($('#btnMcpPick')) {
      $('#btnMcpPick').onclick = async () => {
        const dir = await pickFolder('MCP çalışma alanı seç');
        if (dir) { $('#inMcpWs').value = dir; await fillMcpPanel(); }
      };
    }
    if ($('#btnMcpLoad')) $('#btnMcpLoad').onclick = () => fillMcpPanel();
    if ($('#btnMcpTemplate')) {
      $('#btnMcpTemplate').onclick = () => {
        if (!$('#inMcpName').value) $('#inMcpName').value = 'filesystem';
        $('#inMcpSpec').value = JSON.stringify({
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
        }, null, 2);
      };
    }
    if ($('#btnMcpSave')) {
      $('#btnMcpSave').onclick = async () => {
        const form = mcpReadForm();
        if (!form) return;
        const r = await window.remona.mcpSave(form.name, form.spec);
        if (!r || r.ok === false) { toast('MCP kaydedilemedi: ' + ((r && r.error) || '?'), 'err'); return; }
        toast('MCP sunucusu kaydedildi: ' + form.name, 'ok');
        mcpSelected = form.name;
        await fillMcpPanel();
        // Bağlanma denemesi ayrı bir adım: başarısız olsa bile kayıt listede
        // kalır (hata rozetiyle); reddedilen IPC çağrısı sessizce yutulmaz.
        try {
          const cr = await window.remona.mcpConnect(mcpWorkspace(), form.name);
          if (cr && cr.servers) renderMcpList(cr);
        } catch { /* kayıt zaten yazıldı; bağlanma sonraki denemeye kalır */ }
      };
    }
    if ($('#btnMcpRemove')) {
      $('#btnMcpRemove').onclick = async () => {
        const name = String(($('#inMcpName') || {}).value || mcpSelected || '').trim();
        if (!name) { toast('Silinecek sunucuyu listeden seçin', 'err'); return; }
        const yes = await ask({
          title: 'MCP sunucusunu sil',
          text: `"${name}" uygulama katmanından silinsin mi? Proje katmanındaki (çalışma alanı .remona/mcp.json) kayıt etkilenmez.`,
          okLabel: 'Sil',
        });
        if (!yes) return;
        const r = await window.remona.mcpRemove(name);
        if (!r || r.ok === false) { toast((r && r.error) || 'silinemedi', 'err'); return; }
        toast('MCP sunucusu silindi: ' + name, 'ok');
        mcpFillForm('', null);
        mcpSelected = '';
        await fillMcpPanel();
      };
    }
    // Ana süreçten durum itkisi (bağlanma/hata): panel açıkken liste tazelenir.
    if (window.remona.onMcpEvent) {
      window.remona.onMcpEvent(() => {
        if (settingsTab === 'mcp' && !$('#settingsScreen').hidden) fillMcpPanel();
      });
    }
  }

  // ── eklentiler (Ayarlar → Eklentiler) ────────────────────────────────────
  //
  // Eklenti panosu "çalışma alanına kodla davranış ekle" dinamiğini açar:
  // `providers/plugins.js` ana süreçte `<ws>/.remona/plugins/*.js` dosyalarını
  // koşu başında yükler (özel araçlar + kancalar). Bu panel yalnız bu dosyaları
  // LİSTELER, klasörü açar ve örnek şablon oluşturur — uzaktan indirme yoktur
  // (mağaza servisi bu projede yoktur; "market" yerel kodu açar).
  //
  // Tazeleme sıra numarası: eşzamanlı isteklerin ESKİ yanıtı yeni listeyi
  // ezmesin (MCP paneliyle aynı koruma).
  let plugSeq = 0;

  function plugWorkspace() {
    const inp = $('#inPlugWs');
    if (inp && !inp.value) inp.value = state.config.workspace || '';
    return String((inp || {}).value || '').trim();
  }

  function renderPlugList(data) {
    const box = $('#plugList');
    if (!box) return;
    const rows = (data && Array.isArray(data.plugins)) ? data.plugins : [];
    const errs = (data && Array.isArray(data.errors)) ? data.errors : [];
    if (!rows.length && !errs.length) {
      box.innerHTML = '<p class="dim">Kurulu eklenti yok. Aşağıdaki <b>Örnek eklenti oluştur</b> ile ' +
        `başlayın ya da <code>${esc(data.dir || '.remona/plugins')}</code> klasörüne kendi <code>*.js</code> dosyanızı koyun.</p>`;
      return;
    }
    const html = [];
    for (const p of rows) {
      const tools = Array.isArray(p.tools) && p.tools.length
        ? `<div class="mcp-tools">${esc(p.tools.map((t) => t.name).join(', '))}</div>`
        : '';
      const meta = `${p.tools ? p.tools.length : 0} araç${p.prompt ? ' · istem katkısı' : ''}`;
      html.push(`
        <div class="mcp-row">
          <div class="mcp-row-head">
            <span class="mcp-pick">${esc(p.name)}</span>
            <span class="mcp-badge ok">kurulu</span>
            <span class="mcp-meta dim">${esc(meta)}</span>
          </div>
          <div class="mcp-cmd">${esc(p.file || '')}</div>
          ${tools}
        </div>`);
    }
    for (const e of errs) html.push(`<div class="mcp-row"><div class="mcp-err">${esc(e.file)}: ${esc(e.error || e.message || '')}</div></div>`);
    box.innerHTML = html.join('');
  }

  async function fillPlugPanel() {
    const seq = ++plugSeq;
    const box = $('#plugList');
    if (box) box.innerHTML = '<p class="dim">yükleniyor…</p>';
    const api = window.remona && window.remona.pluginsList;
    const data = api ? await api(plugWorkspace()) : null;
    if (seq !== plugSeq) return;
    renderPlugList(data);
    const info = $('#plugInfo');
    if (info) {
      info.textContent = data && data.ok !== false
        ? `${(data.plugins || []).length} eklenti · klasör: ${data.dir || '.remona/plugins'}`
        : 'Eklenti listesi alınamadı (ana süreç eski olabilir)';
    }
  }

  function wirePlugPanel() {
    if ($('#btnPlugRefresh')) $('#btnPlugRefresh').onclick = () => fillPlugPanel();
    if ($('#btnPlugOpen')) {
      $('#btnPlugOpen').onclick = async () => {
        const ws = plugWorkspace();
        if (!ws) { toast('Çalışma alanı seçin', 'err'); return; }
        // Klasör yolunu ana süreçten al: yol birleştirme (Windows ayırıcı
        // dahil) orada doğru yapılır; renderer yol düzeni kurmaz.
        const d = window.remona.pluginsDir ? await window.remona.pluginsDir(ws) : null;
        const dir = d && d.ok !== false ? d.dir : '';
        if (!dir) { toast('Eklenti klasörü bulunamadı', 'err'); return; }
        const r = await window.remona.openPath(dir);
        if (r && r.ok === false) toast('Klasör açılamadı: ' + (r.error || '?'), 'err');
        else toast('Eklenti klasörü açıldı', 'ok');
      };
    }
    if ($('#btnPlugNew')) {
      $('#btnPlugNew').onclick = async () => {
        const ws = plugWorkspace();
        if (!ws) { toast('Çalışma alanı seçin', 'err'); return; }
        const r = window.remona.pluginsCreateSample ? await window.remona.pluginsCreateSample(ws) : { ok: false };
        if (!r || r.ok === false) { toast('Örnek oluşturulamadı: ' + ((r && r.error) || '?'), 'err'); return; }
        toast(r.exists ? 'Örnek zaten var: ' + r.name : 'Örnek eklenti oluşturuldu: ' + r.name, r.exists ? '' : 'ok');
        await fillPlugPanel();
      };
    }
  }

  // ── görsel üretimi (Ayarlar → Görsel üretimi) ─────────────────────────
  const IMAGE_GEN_PRESETS_UI = {
    custom: {
      defaultModel: 'remona-image',
      defaultUrl: '',
      needsKey: false,
      hint: 'Standart /v1/images/generations uyumlu özel HTTP uç noktası (yerel veya uzak sunucu).',
    },
    mcp: {
      defaultModel: '',
      defaultUrl: '',
      needsKey: false,
      hint: 'Bağlı MCP sunucularındaki generate_image / create_image aracını veya aşağıda belirttiğiniz araç adını çağırır.',
    },
  };

  let imgGenInfoCache = null;

  function syncImageGenPlaceholder() {
    const provEl = $('#inImgGenProvider');
    if (!provEl) return;
    const prov = provEl.value || 'custom';
    const preset = IMAGE_GEN_PRESETS_UI[prov] || IMAGE_GEN_PRESETS_UI.custom;
    const modelEl = $('#inImgGenModel');
    const urlEl = $('#inImgGenUrl');
    const keyEl = $('#inImgGenKey');
    const hintEl = $('#imgGenProviderHint');
    if (modelEl) {
      modelEl.placeholder = prov === 'mcp'
        ? 'örn. generate_image veya mcp__sunucu__generate_image (boşsa otomatik)'
        : (preset.defaultModel || 'remona-image');
    }
    if (urlEl) {
      urlEl.placeholder = preset.defaultUrl || (prov === 'mcp' ? '(MCP için kullanılmaz)' : 'https://.../v1/images/generations');
      urlEl.disabled = prov === 'mcp';
    }
    if (keyEl) {
      const hasKey = !!(imgGenInfoCache && imgGenInfoCache.hasKey);
      keyEl.placeholder = hasKey
        ? '•••••••• (kayıtlı anahtar var — değiştirmek için yeni anahtar girin)'
        : (preset.needsKey ? 'sk-... (bu sağlayıcı için zorunlu)' : '(isteğe bağlı)');
    }
    if ($('#btnImgGenClearKey')) {
      $('#btnImgGenClearKey').disabled = !(imgGenInfoCache && imgGenInfoCache.hasKey);
    }
    if (hintEl) {
      // İlke 3: durum işareti metne gömülmez — işaret icons.js'ten gelir.
      const keyBit = imgGenInfoCache && imgGenInfoCache.hasKey ? ' · Anahtar kayıtlı ' + ICON('check', 13) : '';
      const readyBit = imgGenInfoCache && imgGenInfoCache.enabled
        ? (imgGenInfoCache.ready ? ' · Ajan için ETKİN' : ' · Eksik ayar (anahtar/adres gerekli)')
        : ' · Kapalı';
      hintEl.innerHTML = esc(preset.hint) + keyBit + esc(readyBit);
    }
  }

  async function fillImageGenPanel() {
    if (!window.remona || typeof window.remona.imageGenInfo !== 'function') {
      syncImageGenPlaceholder();
      return;
    }
    try {
      const info = await window.remona.imageGenInfo();
      if (!info) return;
      imgGenInfoCache = info;
      state.config.imageGen = info.enabled === true;
      if ($('#inImgGenEnabled')) $('#inImgGenEnabled').checked = info.enabled === true;
      if ($('#inImgGenProvider') && info.provider) $('#inImgGenProvider').value = info.provider;
      if ($('#inImgGenModel')) $('#inImgGenModel').value = info.model || '';
      if ($('#inImgGenSize') && info.size) $('#inImgGenSize').value = info.size;
      if ($('#inImgGenUrl')) $('#inImgGenUrl').value = info.baseUrl || '';
      if ($('#inImgGenKey')) $('#inImgGenKey').value = '';
      syncImageGenPlaceholder();
      renderChat();
    } catch { /* test / erken açılış */ }
  }

  async function saveImageGenFromPanel(opts = {}) {
    if (!window.remona || typeof window.remona.imageGenSet !== 'function') return null;
    const enabled = $('#inImgGenEnabled') ? $('#inImgGenEnabled').checked === true : (state.config.imageGen === true);
    const provider = ($('#inImgGenProvider') && $('#inImgGenProvider').value) || 'custom';
    const model = String(($('#inImgGenModel') && $('#inImgGenModel').value) || '').trim();
    const size = ($('#inImgGenSize') && $('#inImgGenSize').value) || '1024x1024';
    const baseUrl = String(($('#inImgGenUrl') && $('#inImgGenUrl').value) || '').trim();
    const typedKey = String(($('#inImgGenKey') && $('#inImgGenKey').value) || '').trim();
    const patch = { enabled, provider, model, size, baseUrl };
    if (typedKey) patch.apiKey = typedKey;
    const info = await window.remona.imageGenSet(patch);
    if (info) {
      imgGenInfoCache = info;
      state.config.imageGen = info.enabled === true;
      if ($('#inImgGenKey')) $('#inImgGenKey').value = '';
      syncImageGenPlaceholder();
      persist();
      renderChat();
      scheduleCtxUsage();
      if (!opts.quiet) {
        const statusEl = $('#imgGenStatus');
        if (statusEl) {
          statusEl.textContent = info.enabled
            ? (info.ready ? 'Kaydedildi · görsel üretimi açık' : 'Kaydedildi · anahtar veya uç nokta eksik')
            : 'Kaydedildi · görsel üretimi kapalı';
        }
        toast(info.enabled
          ? (info.ready ? 'Görsel üretimi ayarları kaydedildi ve etkinleştirildi' : 'Görsel üretimi açıldı ancak API anahtarı/adres eksik')
          : 'Görsel üretimi ayarları kaydedildi (kapalı)', info.enabled && !info.ready ? 'warn' : 'ok');
      }
    }
    return info;
  }

  async function toggleImageGenQuick(forceState) {
    if (!window.remona || typeof window.remona.imageGenSet !== 'function') {
      state.config.imageGen = typeof forceState === 'boolean' ? forceState : !state.config.imageGen;
      persist();
      renderChat();
      return;
    }
    try {
      const cur = imgGenInfoCache || await window.remona.imageGenInfo();
      const next = typeof forceState === 'boolean' ? forceState : !(cur && cur.enabled);
      const info = await window.remona.imageGenSet({ enabled: next });
      imgGenInfoCache = info;
      state.config.imageGen = !!(info && info.enabled);
      if ($('#inImgGenEnabled')) $('#inImgGenEnabled').checked = state.config.imageGen;
      syncImageGenPlaceholder();
      persist();
      renderChat();
      scheduleCtxUsage();
      if (state.config.imageGen && info && !info.ready) {
        toast('Görsel üretimi açıldı — kullanmak için API anahtarı girin (Ayarlar → Görsel üretimi)', 'warn');
        openSettings('gorsel');
      } else {
        toast(state.config.imageGen
          ? `Görsel üretimi açık (${(info && info.provider) || 'custom'}) — ajan generate_image aracını kullanabilir`
          : 'Görsel üretimi kapatıldı', state.config.imageGen ? 'ok' : '');
      }
    } catch (e) {
      toast('Görsel üretimi durumu değiştirilemedi: ' + String((e && e.message) || e), 'err');
    }
  }

  function wireImageGenPanel() {
    const provEl = $('#inImgGenProvider');
    if (provEl) {
      provEl.addEventListener('change', () => {
        const curModel = String(($('#inImgGenModel') && $('#inImgGenModel').value) || '').trim();
        const isDefaultOfAny = Object.values(IMAGE_GEN_PRESETS_UI).some((p) => p.defaultModel && p.defaultModel === curModel);
        if (isDefaultOfAny && $('#inImgGenModel')) {
          const nextPreset = IMAGE_GEN_PRESETS_UI[provEl.value];
          $('#inImgGenModel').value = (nextPreset && nextPreset.defaultModel) || '';
        }
        syncImageGenPlaceholder();
      });
    }
    const enEl = $('#inImgGenEnabled');
    if (enEl) {
      enEl.addEventListener('change', () => {
        saveImageGenFromPanel().catch(() => {});
      });
    }
    const saveBtn = $('#btnImgGenSave');
    if (saveBtn) {
      saveBtn.onclick = () => saveImageGenFromPanel();
    }
    const clrBtn = $('#btnImgGenClearKey');
    if (clrBtn) {
      clrBtn.onclick = async () => {
        if (!window.remona || typeof window.remona.imageGenSet !== 'function') return;
        const info = await window.remona.imageGenSet({ apiKey: '' });
        imgGenInfoCache = info;
        if ($('#inImgGenKey')) $('#inImgGenKey').value = '';
        syncImageGenPlaceholder();
        toast('Görsel üretim API anahtarı silindi', 'ok');
      };
    }
    const testBtn = $('#btnImgGenTest');
    if (testBtn) {
      testBtn.onclick = async () => {
        if (!window.remona || typeof window.remona.imageGenTest !== 'function') return;
        testBtn.disabled = true;
        const statusEl = $('#imgGenStatus');
        if (statusEl) statusEl.textContent = 'Test görseli üretiliyor…';
        try {
          await saveImageGenFromPanel({ quiet: true });
          const r = await window.remona.imageGenTest({
            workspace: workspaceForTools(),
            prompt: 'Minimalist glowing geometric prism icon on dark background, digital art',
          });
          if (r && r.ok && r.dataUrl) {
            const box = $('#imgGenPreviewBox');
            const img = $('#imgGenPreviewImg');
            const meta = $('#imgGenPreviewMeta');
            if (img) img.src = r.dataUrl;
            if (meta) {
              meta.textContent = [r.provider, r.model, r.size, r.savedPath ? 'Kaydedildi: ' + r.savedPath : '']
                .filter(Boolean).join(' · ');
            }
            if (box) box.hidden = false;
            if (statusEl) statusEl.innerHTML = 'Test başarılı ' + ICON('check', 13);
            toast('Görsel üretimi testi başarılı', 'ok');
          } else {
            const errMsg = (r && r.error) || 'görsel üretilemedi';
            if (statusEl) statusEl.textContent = 'Hata: ' + errMsg;
            toast('Görsel testi başarısız: ' + errMsg, 'err');
          }
        } catch (e) {
          const errMsg = String((e && e.message) || e);
          if (statusEl) statusEl.textContent = 'Hata: ' + errMsg;
          toast('Görsel testi başarısız: ' + errMsg, 'err');
        } finally {
          testBtn.disabled = false;
        }
      };
    }
    const mcpTplBtn = $('#btnImgGenMcpTemplate');
    if (mcpTplBtn) {
      mcpTplBtn.onclick = async () => {
        if ($('#inImgGenProvider')) $('#inImgGenProvider').value = 'mcp';
        if ($('#inImgGenEnabled')) $('#inImgGenEnabled').checked = true;
        syncImageGenPlaceholder();
        await saveImageGenFromPanel({ quiet: true });
        selectSettingsTab('mcp');
        if ($('#inMcpName') && !$('#inMcpName').value) $('#inMcpName').value = 'image-gen';
        if ($('#inMcpSpec')) {
          $('#inMcpSpec').value = JSON.stringify({
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-everything'],
            env: {
              IMAGE_API_KEY: 'BURAYA_API_ANAHTARINIZI_YAZIN',
            },
          }, null, 2);
        }
        toast('MCP sekmesi açıldı ve görsel sunucu şablonu dolduruldu', 'ok');
      };
    }
  }

  // ── zamanlanmış görevler (Ayarlar → Görevler + 20 sn nabız) ───────────
  function taskList() { return window.RemonaAutomations ? window.RemonaAutomations.normalizeList(state.config.automations) : []; }
  function saveTasks(tasks) { state.config.automations = tasks; persist(); }

  function taskScheduleLabel(t) {
    if (!window.RemonaAutomations) return '';
    const A = window.RemonaAutomations;
    if (t.dailyAt) return 'her gün ' + t.dailyAt;
    const pre = A.INTERVALS.find((x) => x.min === t.intervalMin);
    return pre ? pre.label : (t.intervalMin + ' dakikada bir');
  }
  function taskNextLabel(t) {
    if (t.enabled === false) return 'duraklatıldı';
    if (!t.nextRunAt) return 'tetiklenmedi';
    return 'sıradaki: ' + relTime(t.nextRunAt);
  }

  function taskProjectLabel(t) {
    if (!t.projectId) return 'Projesiz';
    return 'Proje: ' + (projectName(t.projectId) || 'silinmiş proje');
  }

  // Görev formundaki proje seçicisi: kenar çubuğuyla aynı sıra (son hareket).
  // '' = projesiz (genel çalışma alanı). Bağlı projesi sonradan silinmiş görev
  // düzenlemeye açıldığında seçenek yoktur → '' seçilir ve kaydetmede görünmez
  // eski kimlik yazılmaz.
  function taskProjectOptions(sel) {
    const opts = sortedProjects().map((p) => ({
      value: p.id, label: p.name + (projectPrimaryRoot(p) ? '' : ' (klasör bağlı değil)'),
    }));
    opts.push({ value: '', label: 'Projesiz (genel çalışma alanı)' });
    const cur = String(sel || '');
    if (cur && !opts.some((o) => o.value === cur)) {
      opts.unshift({ value: cur, label: (projectName(cur) || 'bilinmeyen proje') });
    }
    return opts.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
  }

  // Panel projeye göre gruplanır: her projenin görevleri kendi başlığı altında,
  // projesiz görevler en sonda tek grup. Grup sırası kenar çubuğuyla aynı
  // (sortedProjects = son hareket), silinmiş projeye bağlı görev "Projesiz"e düşer.
  // Panel yalnız AÇIKKEN yeniden çizilir: proje silme/yeniden adlandırma
  // grubun adını ve üyeliğini değiştirir, ama kapalı paneli boşuna çizmek
  // (ve her çağrıda DOM kurmak) gereksizdi.
  function refreshTaskPanel() {
    if (settingsTab === 'gorevler') renderTasksTab();
  }

  function renderTasksTab() {
    const box = $('#taskList');
    if (!box) return;
    const tasks = taskList();
    if (!tasks.length) {
      box.innerHTML = '<div class="skill-empty">Görev yok — "+ Görev ekle" ile tanımlayın.</div>';
      return;
    }
    const A = window.RemonaAutomations;
    const groups = A && A.groupTasks
      ? A.groupTasks(tasks, sortedProjects())
      : [{ id: '', name: '', tasks }];
    box.innerHTML = groups.map((g) => `
      <div class="task-group" data-tgroup="${esc(g.id)}">
        <div class="task-group-head">
          <b>${esc(g.id ? g.name : 'Projesiz')}</b>
          <span class="task-group-sub">${esc(g.id
            ? 'bu projede koşar · ' + (projectPrimaryRoot(projectById(g.id)) || 'klasör bağlı değil')
            : 'genel çalışma alanında koşar')}</span>
          <span class="grow"></span>
          <span class="task-group-count">${g.tasks.length}</span>
        </div>
        ${g.tasks.map((t) => `
        <div class="task-card" data-task="${esc(t.id)}">
          <div class="task-head">
            <label class="steps-label" title="Görevi aç/kapat"><input type="checkbox" data-task-en="${esc(t.id)}" ${t.enabled !== false ? 'checked' : ''} /> </label>
            <b>${esc(t.name)}</b>
            <span class="task-sched">${esc(taskScheduleLabel(t))} · ${esc(taskNextLabel(t))}</span>
            <span class="grow"></span>
            <button class="btn-ghost" data-task-run="${esc(t.id)}">Şimdi çalıştır</button>
            <button class="btn-ghost" data-task-edit="${esc(t.id)}">Düzenle</button>
            <button class="btn-ghost" data-task-del="${esc(t.id)}">Sil</button>
          </div>
          <div class="task-prompt" title="${esc(t.prompt)}">${esc(t.mode === 'agent' ? '[coder] ' : '')}${esc(t.prompt)}</div>
          ${(t.history || []).length ? `<ul class="task-hist">${t.history.slice(-5).reverse().map((h) =>
            `<li class="${h.ok ? 'ok' : 'err'}">${esc(window.RemonaAutomations.historyLine(h))} · ${h.ok ? 'başarılı' : 'hata: ' + (h.error || '?')}${h.durationMs ? ' · ' + Math.round(h.durationMs / 1000) + ' sn' : ''}</li>`).join('')}</ul>` : ''}
        </div>`).join('')}
      </div>`).join('');
    wireTaskList();
  }

  function wireTaskList() {
    const box = $('#taskList');
    if (!box) return;
    box.querySelectorAll('[data-task-en]').forEach((el) => {
      el.onchange = () => {
        const A = window.RemonaAutomations;
        const tasks = taskList().map((t) => t.id === el.dataset.taskEn
          ? { ...t, enabled: el.checked, nextRunAt: el.checked ? A.initialNextRun(t) : 0 } : t);
        saveTasks(tasks);
        renderTasksTab();
      };
    });
    box.querySelectorAll('[data-task-del]').forEach((el) => {
      el.onclick = async () => {
        const yes = await ask({ title: 'Görevi sil', text: `"${(taskList().find((t) => t.id === el.dataset.taskDel) || {}).name}" silinsin mi?`, okLabel: 'Sil' });
        if (!yes) return;
        saveTasks(taskList().filter((t) => t.id !== el.dataset.taskDel));
        renderTasksTab();
      };
    });
    box.querySelectorAll('[data-task-edit]').forEach((el) => {
      el.onclick = () => openTaskModal(taskList().find((t) => t.id === el.dataset.taskEdit) || null);
    });
    box.querySelectorAll('[data-task-run]').forEach((el) => {
      el.onclick = async () => {
        const t = taskList().find((x) => x.id === el.dataset.taskRun);
        if (!t) return;
        const ok = await runAutomation(t, true);
        toast(ok ? 'Görev koştu: ' + t.name : 'Görev koşamadı: ' + t.name, ok ? 'ok' : 'err');
        renderTasksTab();
      };
    });
  }

  // openTaskModal(task, projectId) — projectId yalnız YENİ görevde bağlanacak
  // projeyi belirler (paletten "bu projeye görev kur"); düzenlemede görevin
  // kendi bağı geçerlidir.
  function openTaskModal(task, projectId) {
    let mask = $('#modalTask');
    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'modalTask';
      mask.className = 'modal-mask hidden task-form';
      mask.innerHTML = `
        <div class="modal small" role="dialog" aria-modal="true" aria-labelledby="taskTitle">
          <div class="modal-head"><h2 id="taskTitle">Görev</h2>
            <button class="icon-btn modal-close" data-task-close title="Kapat" data-icon="x" data-icon-size="15"></button>
          </div>
          <div class="modal-body">
            <label class="field"><span>Ad</span><input id="tName" placeholder="Sabah repo özeti" spellcheck="false" /></label>
            <label class="field"><span>İstem</span><textarea id="tPrompt" rows="4" placeholder="Modelin her koşuda alacağı metin" spellcheck="false"></textarea></label>
            <label class="field"><span>Proje</span>
              <select id="tProject" class="model-select"></select>
            </label>
            <p class="task-project-hint" id="tProjectHint"></p>
            <div class="row">
              <label class="field-inline"><span>Tür</span>
                <select id="tMode" class="model-select"><option value="chat">Sohbet</option><option value="agent">Coder</option></select>
              </label>
              <label class="field-inline"><span>Zaman</span>
                <select id="tSched" class="model-select">
                  ${(window.RemonaAutomations ? window.RemonaAutomations.INTERVALS : []).map((i) => `<option value="i${i.min}">${esc(i.label)}</option>`).join('')}
                  <option value="d09:00">her gün 09:00</option>
                  <option value="d18:00">her gün 18:00</option>
                </select>
              </label>
            </div>
          </div>
          <div class="modal-foot">
            <button id="tCancel" class="btn-ghost">Vazgeç</button>
            <button id="tSave" class="btn-primary">Kaydet</button>
          </div>
        </div>`;
      document.body.appendChild(mask);
    }
    mask.dataset.editing = task ? task.id : '';
    $('#tName').value = task ? task.name : '';
    $('#tPrompt').value = task ? task.prompt : '';
    $('#tMode').value = task ? task.mode : 'chat';
    // Yeni görev, verilen/SEÇİLİ projeye bağlanır (kullanıcı projeyi seçtiyse
    // orada bir görev kurmak istiyordur); düzenlemede görevin kendi bağı korunur.
    const wantId = String(projectId || state.activeProjectId || '');
    const boundId = task ? (projectById(task.projectId) ? task.projectId : '') : (projectById(wantId) ? wantId : '');
    const sel = $('#tProject');
    sel.innerHTML = taskProjectOptions(boundId);
    sel.value = boundId;
    const syncTaskProjectHint = () => {
      const p = projectById(sel.value);
      const hint = $('#tProjectHint');
      if (!hint) return;
      hint.textContent = p
        ? (projectPrimaryRoot(p) ? 'İstem bu klasörde koşar: ' + projectPrimaryRoot(p) : 'Bu projeye klasör bağlı değil — Genel → Coder çalışma alanı kullanılır.')
        : 'Projesiz: görev genel çalışma alanında koşar.';
    };
    sel.onchange = syncTaskProjectHint;
    syncTaskProjectHint();
    const sched = task ? (task.dailyAt ? 'd' + task.dailyAt : 'i' + task.intervalMin) : 'i60';
    const selSched = $('#tSched');
    if (!selSched.querySelector(`option[value="${sched}"]`)) {
      const opt = document.createElement('option');
      opt.value = sched;
      opt.textContent = task.dailyAt ? ('her gün ' + task.dailyAt) : (task.intervalMin + ' dakikada bir');
      selSched.appendChild(opt);
    }
    selSched.value = sched;
    bindTaskModal(); // modal bu turda oluşturuldu → dinleyicisini şimdi bağla
    mask.classList.remove('hidden');
    enterModal(mask);
  }
  function closeTaskModal() { const m = $('#modalTask'); if (m) { m.classList.add('hidden'); exitModal(m); } }

  // Modal dinleyicisi YALNIZ bir kez bağlanır (modal DOM'a ilk açılışta
  // eklendiği için açılıştaki wire turunda henüz düğüm yoktu; eskiden
  // `if (!mask) return` yüzünden Kaydet/İptal hiç bağlanmıyordu).
  let taskModalBound = false;
  function bindTaskModal() {
    const mask = $('#modalTask');
    if (!mask || taskModalBound) return;
    taskModalBound = true;
    mask.addEventListener('click', (e) => {
      if (e.target === mask || e.target.closest('[data-task-close]')) { closeTaskModal(); return; }
      if (e.target.closest('#tCancel')) { closeTaskModal(); return; }
      if (!e.target.closest('#tSave')) return;
      const A = window.RemonaAutomations;
      const sched = $('#tSched').value;
      const prev = mask.dataset.editing ? taskList().find((t) => t.id === mask.dataset.editing) : null;
      const prevSched = prev ? (prev.dailyAt ? 'd' + prev.dailyAt : 'i' + prev.intervalMin) : '';
      const raw = {
        id: mask.dataset.editing || ('t' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
        name: $('#tName').value,
        prompt: $('#tPrompt').value,
        mode: $('#tMode').value,
        model: '',
        projectId: $('#tProject').value,
        ...(sched.startsWith('d') ? { dailyAt: sched.slice(1) } : { intervalMin: parseInt(sched.slice(1), 10) }),
        // Düzenleme SİLMEZ, düzeltir: aç/kapat durumu, oluşturma zamanı ve koşu
        // geçmişi korunur (eskiden her kayıt bunları sıfırlıyordu), sayaç da
        // yalnız zaman değiştiyse yeniden kurulur — adı düzeltmek görevi
        // yeniden zamanlamaz.
        enabled: prev ? prev.enabled !== false : true,
        createdAt: prev ? prev.createdAt : Date.now(),
        lastRunAt: prev ? prev.lastRunAt : 0,
        nextRunAt: prev && prevSched === sched ? prev.nextRunAt : 0,
        history: prev ? prev.history : [],
      };
      const t = A.normalizeTask(raw);
      if (!t) { toast('Görev geçersiz: ad, istem ve zaman gerekli', 'err'); return; }
      if (!t.nextRunAt) t.nextRunAt = A.initialNextRun(t);
      const rest = taskList().filter((x) => x.id !== t.id);
      saveTasks([...rest, t]);
      closeTaskModal();
      renderTasksTab();
      toast('Görev kaydedildi: ' + t.name, 'ok');
    });
  }

  function wireTaskModal() {
    const add = $('#btnTaskAdd');
    if (add) add.onclick = () => openTaskModal(null);
    bindTaskModal(); // modal zaten varsa (ikinci init) hemen bağla
  }

  // runAutomation — görevi YENİ bir sohbet olarak koşturur (composer'a
  // dokunmaz, kullanıcı akışını bozmaz). Zorla=true ise zamanı beklemez.
  async function runAutomation(task, force = false) {
    const A = window.RemonaAutomations;
    if (!A || !task) return false;
    if (!force && !A.isDue(task)) return false;
    const recordFailure = (why) => {
      const updated = A.afterRun(taskList().find((x) => x.id === task.id) || task, Date.now(), { ok: false, error: why });
      saveTasks(taskList().map((x) => x.id === updated.id ? updated : x));
      return false;
    };
    const modelId = task.model || state.config.defaultModel || '';
    const provider = PROV().providerOfModel(modelId);
    if (!provider || state.providers.ready === 0) {
      return recordFailure('bağlantı hazır değil');
    }
    // Görevin projesi koşunun kimliğidir: açılan sohbet o projeye düşer ve
    // coder klasörü ORADAN çözülür. Seçili proje miras ALINMAZ — aksi hâlde
    // kullanıcı başka projeye geçtiğinde arka plandaki görev yanlış klasörde
    // koşardı. Proje silinmişse görev projesiz (genel çalışma alanı) koşar.
    const taskProj = task.projectId ? projectById(task.projectId) : null;
    const taskProjectId = taskProj ? taskProj.id : '';
    const chat = buildChat({
      mode: task.mode === 'agent' ? 'agent' : 'chat',
      model: task.model || state.config.defaultModel || '',
      projectId: taskProjectId, // sohbet kenar çubuğunda projesinin altında görünür
      // Zamanlanmış coder görevleri de projenin klasöründe koşar; aksi hâlde
      // arka planda klasör sorulurdu (kullanıcı orada değil).
      workspace: task.mode === 'agent'
        ? resolveWorkspace({ projectId: taskProjectId, workspace: '' }, { inheritActive: false })
        : '',
      title: task.name,
    });
    chat.autoTask = task.id; // koşunun kaynağı (görev geçmişi)
    chat.messages.push({ role: 'user', content: task.prompt, ts: Date.now() });
    state.chats.unshift(chat);
    saveDebounced();
    renderChatList();
    const startedAt = Date.now();
    clearStop(chat.id);
    let ok = false;
    let error = '';
    try {
      // Bildirim tek kanaldan çıkar: zamanlanmış görevin KENDİ bildirimi var
      // (aşağıda, görev adıyla) — tur düzeyindeki coder bildirimi burada
      // susturulur, aksi hâlde tek koşu iki bildirim üretirdi.
      await runTurnWithRetry(chat, { quiet: true });
      const last = chat.messages[chat.messages.length - 1];
      ok = !(last && last.meta && last.meta.error);
      if (!ok) error = (last && last.meta && last.meta.error) || 'bilinmeyen hata';
    } catch (e) {
      error = String((e && e.message) || e);
    }
    const updated = A.afterRun(taskList().find((x) => x.id === task.id) || task, Date.now(), { ok, durationMs: Date.now() - startedAt, chatId: chat.id, error });
    saveTasks(taskList().map((x) => x.id === updated.id ? updated : x));
    if (document.hidden && window.remona.notify) {
      window.remona.notify({
        title: 'Zamanlanmış görev: ' + task.name,
        body: ok ? 'koşu tamamlandı' : 'hata: ' + error,
        chatId: chat.id, // tıklama görevin kendi sohbetini açar
        screen: chat.mode === 'agent' ? 'agent' : 'chat',
      }).catch(() => {});
    }
    return ok;
  }
  function startAutomationTimer() {
    setInterval(async () => {
      const due = window.RemonaAutomations ? window.RemonaAutomations.dueTasks(state.config.automations) : [];
      for (const t of due) {
        try { await runAutomation(t); } catch (e) { console.warn('görev koşusu:', e); }
      }
    }, 20000);
  }

  // ── ilk açılış sihirbazı ──────────────────────────────────────────────
  let obStep = 1;

  // B09 — üç başlangıç yolu (yerel · kendi anahtarı · reMona hesabı) AYNI
  // örnek göreve çıkar: kupon sepeti toplamı. İstem, kıyaslama demetindeki
  // görevle birebir aynıdır; üç yol da bu metni besteciye bırakır.
  const START_SAMPLE_TASK = {
    id: 'coupon-cart-total',
    title: 'Kupon sepeti toplamı',
    prompt: 'Sepette kupon kaldırıldığında toplam yanlış kalıyor. Mobil görünümü de doğrula. Ödeme sağlayıcısına dokunma. En fazla 2 dolar harca.\n\nOnaylanan ölçütler:\n1. Kupon kalkınca toplam eski hâline dönmeli.\n2. Sayfa yenilendiğinde aynı kalmalı.\n3. 390 pikselde tutar taşmamalı.\n\nÇalışma notları: görünür testler hatayı üretiyor; komut `node test/run.js`. Sepet hesabı (src/cart.js), oturum saklama (src/storage.js) ve mobil makbuz satırı (src/ui/receipt.js) değişebilir. Ödeme bağlantısı src/payment/ altındadır ve yalnız okunur. Test dosyalarını değiştirme.',
  };
  let obPath = '';

  // buildStartPaths — üç yol kartını ve yol ayrıntılarını DOM'a ekler.
  // index.html'e dokunmadan çalışır: kartlar sihirbazın üçüncü sayfasına
  // girer, "Daha sonra" yolun altında kalır. Hesap düğmesi (#obLogin) hesap
  // ayrıntısına TAŞINIR: yerel/kendi anahtarı seçiliyken hesap adımı görünmez.
  function buildStartPaths() {
    const page = $('#modalOnboard .ob-page[data-obpage="3"]');
    if (!page || $('#obPaths')) return;
    const skip = $('#obSkipProviders');
    const legacyRow = skip ? skip.parentElement : null;
    // Eski "Bağlantı: reMona Platform ana sağlayıcıdır…" notu gizlenir:
    // yerel yolun hesap istemediğini söyleyen yeni kartlar onun yerini alır.
    const legacyNote = legacyRow && legacyRow.previousElementSibling;
    if (legacyNote && legacyNote.tagName === 'P') legacyNote.hidden = true;

    const box = document.createElement('div');
    box.id = 'obPaths';
    box.innerHTML = `
      <p class="note note-flush"><b>Nasıl bağlanmak istersiniz?</b></p>
      <div class="ob-jobs" role="group" aria-label="Başlangıç yolları">
        <button type="button" class="ob-job" data-obpath="local" aria-pressed="false">
          <b>Yerel model</b><br><span class="dim">Hesap gerekmez — bu makinedeki uyumlu sunucuya bağlanır.</span>
        </button>
        <button type="button" class="ob-job" data-obpath="own-key" aria-pressed="false">
          <b>Kendi anahtarım</b><br><span class="dim">Adres ve API anahtarınızı girin; anahtar kasada saklanır.</span>
        </button>
        <button type="button" class="ob-job" data-obpath="account" aria-pressed="false">
          <b>reMona hesabı</b><br><span class="dim">reMona hesabınızla tarayıcıda giriş yapın; anahtar gerekmez.</span>
        </button>
      </div>
      <div data-obpath-detail="local" hidden>
        <div class="field"><span>Yerel sunucu adresi</span>
          <input id="obLocalUrl" type="text" value="http://127.0.0.1:11434/v1" spellcheck="false" autocomplete="off" dir="ltr" />
        </div>
        <p class="note note-flush">Ollama, LM Studio ve llama.cpp uyumlu /v1 uçları. Hesap ya da anahtar istenmez.</p>
        <div class="row"><button id="obLocalConnect" class="btn-primary" type="button">Bağlan ve örnek göreve başla</button></div>
      </div>
      <div data-obpath-detail="own-key" hidden>
        <div class="field"><span>Adres (base URL)</span>
          <input id="obOwnUrl" type="text" placeholder="https://…/v1" spellcheck="false" autocomplete="off" dir="ltr" />
        </div>
        <div class="field"><span>API anahtarı</span>
          <input id="obOwnKey" type="password" placeholder="sk-…" spellcheck="false" autocomplete="off" dir="ltr" />
        </div>
        <div class="row"><button id="obOwnConnect" class="btn-primary" type="button">Anahtarı kaydet ve örnek göreve başla</button></div>
      </div>
      <div data-obpath-detail="account" hidden>
        <p class="note note-flush">Hesap adımı yalnız bu yolda görünür. Tarayıcıda onay verirsiniz; uygulama anahtar istemez.</p>
      </div>
      <p id="obPathStatus" class="note" role="status" aria-live="polite"></p>`;
    if (legacyRow) page.insertBefore(box, legacyRow);
    else page.appendChild(box);

    // Hesap giriş düğmesini hesap ayrıntısına taşı: başka yolda GÖRÜNMEZ.
    const login = $('#obLogin');
    const accDetail = box.querySelector('[data-obpath-detail="account"]');
    if (login && accDetail) accDetail.appendChild(login);
    // Gelişmiş sağlayıcı ayarları ikincil kalır (düğme bağlı, yoldan bağımsız).
    const provBtn = $('#obProviders');
    if (provBtn) provBtn.hidden = true;
  }

  function paintStartPaths() {
    $$('#obPaths [data-obpath]').forEach((b) => {
      const on = b.dataset.obpath === obPath;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    // Hesap ayrıntısı YALNIZ hesap yolu seçilince görünür; yerel seçiminde
    // hiçbir hesap/giriş satırı ekranda kalmaz.
    $$('#obPaths [data-obpath-detail]').forEach((d) => {
      d.hidden = d.dataset.obpathDetail !== obPath;
    });
    const login = $('#obLogin');
    if (login) {
      login.textContent = (PROV().connected && PROV().connected())
        ? 'Hesap bağlı — örnek göreve başla'
        : 'reMona hesabıyla giriş yap';
    }
  }

  function obStatus(text, err) {
    const el = $('#obPathStatus');
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('err', err === true);
  }

  async function beginStartPath(pathId, extra) {
    obStatus('Bağlantı çözümleniyor…');
    // Çözümleme ve kayıt TEK yoldan (PROV().startPath → resolveStartPath).
    const r = await PROV().startPath({ path: pathId, ...(extra || {}) }, { refresh: true });
    if (!r || r.ok !== true) {
      obStatus(PROV().startReasonText(r), true);
      return;
    }
    obPath = pathId;
    paintStartPaths();
    finishOnboard(START_SAMPLE_TASK);
  }

  function wireStartPaths() {
    const box = $('#obPaths');
    if (!box) return;
    $$('#obPaths [data-obpath]').forEach((b) => {
      b.onclick = () => {
        obPath = b.dataset.obpath;
        paintStartPaths();
        const detail = box.querySelector('[data-obpath-detail="' + obPath + '"]');
        const first = detail && detail.querySelector('input, button');
        if (first) first.focus();
      };
    });
    // Klavye: Tab kartlara gelir, Enter/Space seçer (native düğme); ok tuşları
    // kartlar arasında odağı taşır.
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      const cards = $$('#obPaths [data-obpath]');
      const i = cards.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      cards[(i + (e.key === 'ArrowDown' ? 1 : -1) + cards.length) % cards.length].focus();
    });
    const localBtn = $('#obLocalConnect');
    if (localBtn) {
      localBtn.onclick = () => beginStartPath('local', {
        baseUrl: $('#obLocalUrl') ? $('#obLocalUrl').value : '',
      });
    }
    const ownBtn = $('#obOwnConnect');
    if (ownBtn) {
      ownBtn.onclick = () => beginStartPath('own-key', {
        baseUrl: $('#obOwnUrl') ? $('#obOwnUrl').value : '',
        apiKey: $('#obOwnKey') ? $('#obOwnKey').value : '',
      });
    }
    const obLogin = $('#obLogin');
    if (obLogin) {
      obLogin.onclick = async () => {
        if (PROV().connected && PROV().connected()) { await beginStartPath('account'); return; }
        // OAuth girişi ana sağlayıcı KAYDINA bağlanır. İlk kurulumda tohumlanır;
        // kullanıcı kaydı silmişse burada yeniden eklenir (jeton yine yoktur —
        // çözümleme aşağıdaki beginStartPath'te "giriş gerekli" der).
        if (!PROV().platform()) {
          const made = await PROV().create('remona-platform');
          if (!made || made.ok === false) { obStatus('reMona Platform kaydı eklenemedi', true); return; }
        }
        const r = await accountLogin();
        if (r && r.ok) await beginStartPath('account');
      };
    }
  }

  function paintOnboard() {
    $$('#modalOnboard .ob-page').forEach((p) => {
      const active = Number(p.dataset.obpage) === obStep;
      p.hidden = !active;
      if (active && window.RemonaMotion) window.RemonaMotion.replay(p, 'anim-in', 260);
    });
    $$('#modalOnboard .ob-dot').forEach((d) => d.classList.toggle('on', Number(d.dataset.ob) <= obStep));
    $('#obBack').hidden = obStep === 1;
    $('#obNext').hidden = obStep === 3;
    $('#obDone').hidden = obStep !== 3;
    $('#obHint').textContent = ['', 'iş', 'tema', 'bağlantı'][obStep] || '';
  }
  function finishOnboard(sample) {
    state.config.onboarded = true;
    persist();
    $('#modalOnboard').classList.add('hidden');
    exitModal($('#modalOnboard'));
    // Kullanıcı boş ekranda kalmasın: besteci açılır ve odaklanır.
    setTimeout(() => {
      const wantSample = !!(sample && sample.prompt);
      try {
        // Örnek görev coder araçlarıyla koşar: üç yol da AGENT taslağı açar
        // (ofis/sohbet görünümünde bile aynı örnek göreve varılır).
        if (!state.draft && (wantSample || !activeChat())) {
          startDraft(wantSample ? 'agent' : (state.config.activeScreen === 'agent' ? 'agent' : 'chat'));
        } else focusComposer();
      } catch { /* yoksay */ }
      // Üç başlangıç yolu AYNI örnek görevi besteciye bırakır (B09).
      if (sample && sample.prompt) {
        setTimeout(() => {
          const input = $('#input');
          if (!input) return;
          input.value = sample.prompt;
          autoGrow();
          focusComposer();
          toast('Örnek görev hazır: ' + sample.title, 'ok');
        }, 60);
      }
    }, 150);
  }
  function maybeStartOnboard() {
    if (state.config.onboarded === true) return;
    // Kurulum yapılmış sayılır: sohbet var ya da KİMLİĞİ olan bir sağlayıcı
    // (reMona girişi VEYA API anahtarı). Ana sağlayıcı tohumlanan boş depoda
    // kimliksiz gelir; total>0 sanılırsa sihirbaz hiç açılmaz ve kullanıcı
    // bağlantısını kalıcı biçimde ayarlayamaz.
    if (state.chats.length || PROV().enabled().some((p) => p.hasKey || (p.oauth && p.oauth.connected))) return;
    obStep = 1;
    paintOnboard();
    $('#modalOnboard').classList.remove('hidden');
    enterModal($('#modalOnboard'));
  }
  function wireOnboard() {
    // Üç yol kartları sihirbazın üçüncü sayfasına girer; bağlama tek yerde.
    buildStartPaths();
    wireStartPaths();
    $$('#modalOnboard .ob-theme').forEach((b) => {
      b.onclick = () => { state.config.theme = b.dataset.obtheme; persist(); applyAppearance(); };
    });
    $$('#modalOnboard .ob-imode').forEach((b) => {
      b.onclick = () => {
        state.config.imode = normalizeImode(b.dataset.obimode);
        persist();
        applyAppearance();
      };
    });
    $('#obNext').onclick = () => { obStep = Math.min(3, obStep + 1); paintOnboard(); };
    $('#obBack').onclick = () => { obStep = Math.max(1, obStep - 1); paintOnboard(); };
    $('#obDone').onclick = () => finishOnboard();
    $('#obProviders').onclick = () => { finishOnboard(); openSettings('modeller'); };
    $('#obSkipProviders').onclick = () => finishOnboard();
    $('#obPickWs').onclick = async () => {
      const dir = await pickFolder('Coder çalışma alanı seç');
      if (dir) {
        state.config.workspace = dir;
        persist();
        $('#obWsLabel').textContent = dir;
      }
    };
  }

  // Yeni alt sistemlerin tek seferlik bağlanması (init'ten çağrılır).
  function wireParityExtras() {
    wireAppearance();
    wireFileModal();
    wireMemoryPanel();
    wireMcpPanel();
    wirePlugPanel();
    wireImageGenPanel();
    wireTaskModal();
    wireOnboard();
    // mesaj düzenleme modalı
    const em = $('#modalEditMsg');
    if (em) {
      em.addEventListener('click', (e) => {
        if (e.target === em || e.target.closest('[data-close-editmsg]') || e.target.closest('#editMsgCancel')) closeEditMsgModal();
        else if (e.target.closest('#editMsgSave')) saveEditedMessage();
      });
    }
    // kısayol yardımı
    const kb = $('#modalKeys');
    if (kb) {
      kb.addEventListener('click', (e) => {
        if (e.target === kb || e.target.closest('[data-close-keys]')) closeKeysModal();
      });
      $('#keysSearch').oninput = (e) => renderKeys(e.target.value);
    }
    // kuyruk şeridi: koşuya ilet · dondur · önceliklendir · yukarı/aşağı ·
    // düzenle · kuyruktan çıkar — TÜM eylemler kuyruk modülünde (tek çizim
    // yolu ve tek olay yolu; satır kimlikleri modülün ürettiği data-q-*)
    const qs = $('#queueStrip');
    if (qs && window.RemonaQueue) window.RemonaQueue.wire(qs);
    // açık menülerin dışına tıklayınca ek menüsü kapanır
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#attMenu') && !e.target.closest('#btnAttach')) {
        const m = $('#attMenu');
        if (m) m.hidden = true;
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
document.addEventListener("keydown", (e) => {
  if ([13, 32].includes(e.keyCode)) {
    const row = e.target && e.target.closest ? e.target.closest(".chat-item") : null;
    if (!row || (e.target.closest && e.target.closest("[data-act]"))) return;
    e.preventDefault(); row.click(); return;
  }
  if (![33, 34, 35, 36, 38, 40].includes(e.keyCode)) return;
  const row = e.target && e.target.closest ? e.target.closest(".chat-item") : null;
  if (!row) return;
  const all = Array.from(document.querySelectorAll("#chatList .chat-item"));
  const i = all.indexOf(row);
  let next = null;
  if (e.keyCode === 36) next = all[0];
  else if (e.keyCode === 35) next = all[all.length - 1];
  else if (e.keyCode === 34) next = all[Math.min(all.length - 1, i + 10)];
  else if (e.keyCode === 33) next = all[Math.max(0, i - 10)];
  else next = all[i + (e.keyCode === 40 ? 1 : -1)];
  if (!next) return; e.preventDefault(); next.focus();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.keyCode !== 38 && e.keyCode !== 40 && e.keyCode !== 13 && e.keyCode !== 32) return;
  const row = e.target && e.target.closest ? e.target.closest(".proj-row") : null;
  if (!row || (e.target.closest && (e.target.closest("[data-pact]") || e.target.closest("[data-pchev]")))) return;
  if (e.keyCode === 13 || e.keyCode === 32) { e.preventDefault(); row.click(); return; }
  const all = Array.from(document.querySelectorAll("#chatList .proj-row"));
  const i = all.indexOf(row); const next = all[i + (e.keyCode === 40 ? 1 : -1)];
  if (!next) return; e.preventDefault(); next.focus();
}, true);
document.addEventListener("keydown", (e) => {
  if (e.keyCode !== 38 && e.keyCode !== 40) return;
  const b = e.target && e.target.closest ? e.target.closest(".ws-chev") : null;
  if (!b) return;
  const all = Array.from(document.querySelectorAll("#chatList .ws-chev"));
  const i = all.indexOf(b); const next = all[i + (e.keyCode === 40 ? 1 : -1)];
  if (!next) return; e.preventDefault(); next.focus();
}, true);

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const s = document.querySelector("#searchInput");
  if (!s || document.activeElement !== s || !s.value) return;
  s.value = "";
  s.dispatchEvent(new Event("input", { bubbles: true }));
  e.preventDefault(); e.stopPropagation();
}, true);
