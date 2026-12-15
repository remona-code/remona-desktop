// reMona — Electron ana süreç (main process).
//
// Sorumluluklar:
//  - Ana pencere (özel başlık çubuğu + native pencere kontrolleri)
//  - Yerel depo: sohbetler + yapılandırma (JSON, atomik yazım)
//  - Sağlayıcı deposu + sağlayıcı ağ geçidi (API anahtarları yalnız burada)
//  - Klasör seçici, dış bağlantı açma, ekler, ekran görüntüleri
//
// Ağ trafiği renderer'da yapılır, istekler sağlayıcı ağ geçidinden geçer
// (anahtarlar main'de kalır, CORS engeli aşılmaz).

'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, session, Notification, nativeImage, clipboard, protocol, webContents } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { createLogger } = require('./logger');
const {
  ProviderStore,
  collectChatTree,
  removeChatsFromStore,
  deleteChatDerivatives,
  deleteProviderDerivatives,
} = require('./providers/store');
const supportBundle = require('./providers/support-bundle');
const runEvents = require('./providers/run-events');
const elementTask = require('./providers/element-task');
const recallSearch = require('./providers/recall-search');
const { redactText } = require('./providers/redact');
const { createProviderGateway } = require('./providers/gateway');
const { createOAuthClient } = require('./providers/oauth');
const { rendererPresets, visibleProviders, resolveStartPath } = require('./providers/catalog');
const { createWatcher } = require('./providers/procwatch');
const memsample = require('./providers/memsample');
const { createTerminals } = require('./providers/terminal');
const { createBackgrounds } = require('./providers/background');
const { createRemote } = require('./providers/remote');
const { mergeStore, protectedCount } = require('./providers/store-merge');
const storeBackup = require('./providers/store-backup');
const { createStoreCache } = require('./providers/store-cache');
const storeSerialize = require('./providers/store-serialize');
const { createRelay } = require('./providers/relay');
const { createCollab } = require('./providers/collab');
const git = require('./providers/git');
const { shellContract, shellChatNote, agentSystemPrompt, ctxParts, memoryFileFor } = require('./providers/agent');
const mcp = require('./providers/mcp');
const subagentAdmin = require('./providers/subagent-admin');
// Adlandırılmış izin profilleri (B04): karar/kırpma TEK kaynaktan gelir;
// IPC yalnız ince sarmalayıcıdır (CLI aynı fonksiyonları çağırır).
const permProfiles = require('./providers/perm-profiles');
const plugins = require('./providers/plugins');
const market = require('./providers/market');
const computerHost = require('./providers/computer');
const imagegen = require('./providers/imagegen');
// Arayüz dili (i18n): ANA SÜREÇ yalnız native yüzeyi (macOS menüsü) çevirir;
// uygulama arayüzünün tamamı renderer'da çevrilir (shared/i18n.js +
// renderer/i18n-panel.js). Sözlük dosyaları iki tarafta da aynıdır.
const i18n = require('./shared/i18n');
const attachments = require('./providers/attachments');
const skills = require('./providers/skills');
const { createUpdater } = require('./updater');
const paths = require('./providers/paths');
const fork = require('./providers/fork');
const security = require('./providers/security');
const videoSurface = require('./providers/video/service');
const { createBrowserMcpBridge } = require('./browser/browsermcp-bridge');
const browserObserve = require('./browser/observe');
const { methods: REMONA_METHODS, fanoutEvents } = require('./shared/remona-api');

// ── IPC kayıt defteri ──────────────────────────────────────────────────────
//
// Kanal → işleyici. Neden: uzaktan denetim artık telefondaki/web'deki istemciye
// GERÇEK masaüstü arayüzünü servis eder (providers/remote-ui.js) ve o arayüzün
// `window.remona` çağrıları buraya, AYNI işleyicilere düşer. Böylece web
// istemcisi için ikinci bir uygulama yüzeyi doğmaz: masaüstü ile web aynı
// işleyiciyi çağırır, fark yalnız taşıyıcıdır (ipcRenderer ↔ HTTP köprüsü).
//
// Kayıt defteri `ipcMain.handle` sarmalanarak tutulur; işleyiciler yine tek
// yerde (registerIpc) kaydedilmeye devam eder, ek defter tutulmaz.
const IPC_HANDLERS = new Map();
{
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, fn) => {
    IPC_HANDLERS.set(String(channel), fn);
    return handle(channel, fn);
  };
}

// Uzak köprüden çağrılabilen kanallar: yalnız `window.remona` yüzeyinde olanlar.
// Kapı önemli: defter tüm iç kanalları tutar; beyaz liste olmadan jeton taşıyan
// bir istemci kanal adı uydurup yüzeyin dışına çıkabilirdi.
const REMOTE_CHANNELS = new Set(Object.values(REMONA_METHODS).map((m) => m.channel));
// Yansıtılan olay kanalları (shared/remona-api.js — dışlamalar orada gerekçeli).
const REMOTE_FANOUT = new Set(fanoutEvents());
// Köprü sunucusu (providers/remote.js) registerIpc içinde kurulur; olay
// yansıtması modül kapsamında olduğu için burada tutulur.
let remoteBridge = null;

// remoteInvoke — uzak istemcinin `window.remona.<yöntem>` çağrısını işleyiciye
// çevirir. Hata FIRLATIR; köprü bunu reddedilen bir söze çevirir (ipcRenderer
// .invoke da sözü reddederdi) — HTTP hatası değildir.
function remoteInvoke(channel, args) {
  const ch = String(channel || '');
  if (!REMOTE_CHANNELS.has(ch)) throw new Error('uzak çağrıya kapalı kanal: ' + ch);
  const fn = IPC_HANDLERS.get(ch);
  if (typeof fn !== 'function') throw new Error('işleyici yok: ' + ch);
  // İşleyiciler olayı kullanmaz (hepsi argümanlarla çalışır); yine de pencere
  // bağlamı verilir ki ileride olayı kullanan bir işleyici sessizce patlamasın.
  const event = { sender: mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null };
  return Promise.resolve(fn(event, ...(Array.isArray(args) ? args : [])));
}

// Veri dizini platformlar arası TEK çözümleyicide tanımlıdır (providers/paths.js:
// Windows %APPDATA%, macOS ~/Library/Application Support, Linux $XDG_CONFIG_HOME).
// Electron'un kendi önbelleği de AYNI köke bağlanır — böylece Electron'un
// bildiği kökle uygulamanın (ve `remona` komutunun) bildiği kök tek tanımdan
// gelir; ikinci bir hesap doğmaz. Test/paralel kurulum kancası korunur:
// REMONA_USER_DATA verilirse o yol olduğu gibi userData kökü olur.
try {
  fs.mkdirSync(paths.userDataRoot(), { recursive: true });
  // Chromium'a da AYNI kökü söyle: `app.setPath` ana sürecin yollarını çevirir
  // ama Chromium'un kendi profil dizini (ve OSCrypt anahtarının yaşadığı
  // `Local State`) erken belirlenir. İkisi ayrı düşerse sırlar bir profilde
  // şifrelenip ötekinde çözülmeye çalışılıyor; ölçüldü: uygulama yeniden
  // açıldığında şifreli API anahtarları "Error while decrypting the ciphertext"
  // ile okunamıyordu (yeniden başlatma = anahtar kaybı).
  try { app.commandLine.appendSwitch('user-data-dir', paths.userDataRoot()); } catch { /* yoksay */ }
  app.setPath('userData', paths.userDataRoot());
} catch { /* varsayılan dizinle devam */ }

// Eski ad taşıma kancası: gerekirse veri yolu hazırlanır.
paths.migrate();

// ── fetch bağlantı yeniden kullanımı (undici) ──────────────────────────────
// Ana süreçteki sağlayıcı çağrıları (coder turu, model listesi, arama, OAuth)
// global fetch ile gider; undici'nin varsayılan ajanı boş yuvayı ~4 sn sonra
// kapatır. Coder turunda model düşünmesi + araç çalıştırması 4 sn'yi aştığı
// için neredeyse her tur yeni TCP+TLS el sıkışması ödüyordu (WAN'da 50–400 ms).
// Paket varsa uzun ömürlü keep-alive ajanı atanır; paket yoksa (paketlenmiş
// derleme) Node varsayılanı aynen sürer — davranış değişmez, yalnız kazanç
// olmaz. Ajan seçenekleri sınırlıdır: boş yuvalar 60 sn sıcak kalır.
try {
  const { Agent, setGlobalDispatcher } = require('undici');
  setGlobalDispatcher(new Agent({ keepAliveTimeout: 60000, keepAliveMaxTimeout: 600000, connections: 32 }));
} catch { /* undici paketi yok: Node varsayılan ajanı geçerli */ }

let mainWindow = null;

// --------------------------------------------------------------- depo ----

const storeFile = () => paths.all().store;

// MCP yapılandırması: uygulama katmanı userData'dadır; proje katmanı
// <çalışma alanı>/.remona/mcp.json (uyumluluk: <çalışma alanı>/.mcp.json) olup
// kullanıcı tarafından düzenlenir — panel yalnız uygulama katmanına yazar.
mcp._setUserConfigPath(paths.all().mcp);

// MCP olayları uygulama günlüğüne düşer (Günlük paneli + teşhis).
const mcpLog = (m) => appLogLine('mcp', String(m));

// Depo okuması BELLEK ÖNBELLEĞİNDEN geçer — gerekçe, damga kuralı ve sözleşme
// providers/store-cache.js'te. Özet: önbellek öncesi her `store:save`, belgeyi
// birleştirmek için 56 MB'ı okuyup ~100 ms `JSON.parse` ediyordu (senkron — ana iş
// parçacığı durur); artık disk yalnız dosya gerçekten değiştiyse okunur.
const storeCache = createStoreCache(storeFile);

function readStore() {
  return storeCache.read();
}



// Yazma YOLU ASENKRON: eskiden `JSON.stringify` + `writeFileSync` + `renameSync`
// ana iş parçacığında SENKRON koşuyordu. Uzun depoda (çok sayıda sohbet/mesaj)
// tek bir store yazımı tüm IPC'yi — dolayısıyla model seçimi gibi her kullanıcı
// etkileşimini — yüzlerce milisaniye bloke ediyordu (takılma hissi). Diske inme
// artık `fs.promises` ile arka planda yapılır; ATOMLUK korunur (tmp + rename).
//
// İkinci blok kaynağı da kalktı: `JSON.stringify` çağrısının KENDİSİ (49 MB'da
// ~205 ms) asenkron yazımın önünde SENKRON koşuyordu. Serileştirme artık dilimli
// (providers/store-serialize.js) — metin bayt-eşit, en uzun kesintisiz blok tek
// bir sohbetin stringify'ı kadardır (ölçüm: 262 ms → 24 ms).
//
// SIRALAMA: kayıtlar çakışabilir (debounce'lu birden fazla persist). Yazmalar
// KUYRUKLANIR ve tek tek sırayla uygulanır — son gelen kazandığı için ara
// yazımlar atlanır (coalesce), yeni kuyruk bir sonraki kare/bekleme yerine
// hemen başlar. Böylece "son durum her zaman yazılır" garantisi bozulmaz ama
// gereksiz ara yazımlar disk yükünü ve beklemesini çoğaltmaz.
let storeWriteChain = Promise.resolve();
let storeWritePending = null;
let storeWriting = false;
// Son yazım denemesinin hatası. Eskiden hata SESSİZCE yutuluyordu: disk
// yazımı düşse bile çağıran {ok:true} görüyordu ("kaydedildi" sanılan veri
// diske hiç inmemiş olurdu). Artık hata günlüğe yazılır ve çağırana bildirilir.
let storeWriteError = '';

function writeStore(data) {
  const file = storeFile();
  storeWritePending = data;
  if (!storeWriting) {
    storeWriting = true;
    storeWriteChain = (async () => {
      // Kuyruk: zincir çalışırken gelen yazımlar coalesce edilir (son kazanır),
      // bitince zincir resolved'a döner ve yeni çağrı taze zincir başlatır.
      while (storeWritePending) {
        const payload = storeWritePending;
        storeWritePending = null;
        try {
          await fs.promises.mkdir(path.dirname(file), { recursive: true });
          await backupStoreFile(file);
          // Yazım DİLİMLİ (providers/store-serialize.js): tek `JSON.stringify`
          // + tek `writeFile` çağrısı 49 MB'lık depoda ~250 ms'lik kesintisiz bir
          // ana-iş-parçacığı bloğu (dolayısıyla tüm IPC'nin durması) demekti.
          // Dilimli yol AYNI metni üretir (bayt-eşit) ama en uzun blok tek bir
          // sohbetle sınırlı kalır — ölçüm: 262 ms → 24 ms.
          await storeSerialize.writeStoreFile(file, payload);
          // Önbellek tazelenir (yazım yolundan): hemen ardından gelen okuma —
          // bir sonraki `store:save` birleştirmesi, `store:load` — diske hiç inmez.
          storeCache.seed(payload);
          storeWriteError = '';
        } catch (e) {
          storeWriteError = String((e && e.message) || e);
          try { appLogLine('store', 'yazılamadı: ' + storeWriteError); } catch { /* yoksay */ }
        }
      }
    })().finally(() => { storeWriting = false; });
  }
  return storeWriteChain;
}

// flushStore — bekleyen store yazımını TAMAMLAYANA kadar bekler (kapanış yolu).
// Yazma artık asenkron kuyrukta: uygulama kapanırken kuyrukta kalan bir yazım
// varsa diske inmemiş kalırdı (son model seçimi/kayıt kaybı). Çıkış ve acil
// durumlarda bu beklenir. Döngü, zincir bitiminden HEMEN SONRA gelen yeni bir
// yazımı da kapsar (yoksa son kayıt kaybı yeniden oluşurdu).
async function flushStore() {
  for (let i = 0; i < 50; i++) {
    await storeWriteChain.catch(() => {});
    if (storeWritePending === null) return;
  }
}

// Sohbetler tek dosyada (store.json) yaşar; yanlışlıkla silme/boşaltma geri
// alınamaz. Her yazımdan önce, en çok 5 dakikada bir, önceki sürüm
// store.json.bak-<ts>.gz olarak saklanır; son 10 yedek tutulur. Alınan yedek
// SIKIŞTIRILMIŞTIR (ölçüm: ham kopya 10 anlık görüntüde 581 MB / userData'nın
// %96'sı ediyordu) — sıkıştırma seviyesi, pencere ve gerekçe:
// providers/store-backup.js.
//
// Yedek alma da ASENKRON: `readdirSync`/`copyFileSync`/`unlinkSync` ana iş
// parçacığında çalışıyordu ve store yazımının her adımını (dizin listeleme +
// kopyalama) kilitleyerek aynı takılmayı üretiyordu. Sıkıştırma akış hâlinde
// yapılır, libuv yazma havuzunda koşar ve hata yazımı DURDURMAZ.
function backupStoreFile(file) {
  return storeBackup.writeBackup(file);
}

// --------------------------------------------------------- ekler (görsel) ----
//
// Sohbete eklenen görseller store.json'a GÖMÜLMEZ (base64 her kaydı şişirir):
// dosyalar userData/attachments altına yazılır, store yalnızca kimlik + ad +
// boyut taşır. Renderer, gönderme/gösterme anında data URL'i buradan okur ve
// bellekte önbeller.

// Depoda İKİ ek türü yan yana durur: görseller (vision parçası olarak modele
// gider) ve "Dosya ekle (bağlam)" ile eklenen metin dosyaları (içeriği mesaja
// çitli blok olarak gömülür). Tür UZANTIDAN DEĞİL sihirli baytlardan okunur ve
// görsel yazılmadan ÖNCE sınırlara indirilir (2000×2000 / 5 MiB base64; bkz.
// providers/attachments.js) — depoda duran şey tarayıcının verdiği dosya değil,
// modele gönderilecek hâlin ta kendisidir.
const ATT_MAX_BYTES = attachments.MAX_ATTACHMENT_BYTES;
const ATT_ID_RE = /^[a-f0-9-]{36}$/;

function attachmentsDir() {
  const dir = paths.all().attachments;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function saveAttachment(dataUrl, name) {
  const dec = attachments.decodeDataUrl(dataUrl);
  if (!dec.ok) return { ok: false, error: dec.error };
  // Türü BAYTLAR söyler: bildirilen tür/uzantı yalan söyleyebilir (kopyalanmış
  // "logo.png" aslında WebP olabilir) ve uç kararını gerçek MIME'a göre verir.
  const sniffed = attachments.detectMime(dec.buf);
  const mime = sniffed || dec.mime;
  const ext = attachments.extForMime(mime);
  if (!ext) {
    const what = sniffed && sniffed !== dec.mime
      ? `${sniffed} (bildirilen ${dec.mime || 'tür yok'})`
      : (mime || 'bilinmiyor');
    return { ok: false, error: 'desteklenmeyen ek türü: ' + what };
  }
  if (dec.buf.length > ATT_MAX_BYTES) {
    return { ok: false, error: `ek çok büyük: ${(dec.buf.length / 1048576).toFixed(1)} MB (üst sınır ${ATT_MAX_BYTES / 1048576} MB)` };
  }
  const norm = attachments.normalizeImage(dec.buf, mime);
  if (!norm.ok) return { ok: false, error: norm.error || 'görsel hazırlanamadı' };
  const outMime = attachments.isImageMime(mime) ? (norm.mime || mime) : mime;
  const outExt = attachments.extForMime(outMime) || ext;
  const id = crypto.randomUUID();
  fs.writeFileSync(path.join(attachmentsDir(), `${id}.${outExt}`), norm.buf);
  const clean = String(name || `ek.${outExt}`).replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 120);
  return {
    ok: true,
    att: {
      id,
      name: clean || `ek.${outExt}`,
      mime: outMime,
      size: norm.buf.length,
      ext: outExt,
      ...(norm.width ? { width: norm.width, height: norm.height } : {}),
      // Küçültme SESSİZ olmaz: orijinal ölçü kayda geçer, çip "küçültüldü"
      // diyebilir (kullanıcı gönderdiği görselin değiştiğini bilmeli).
      ...(norm.resized
        ? {
          resized: true,
          originalSize: dec.buf.length,
          originalWidth: norm.original && norm.original.width,
          originalHeight: norm.original && norm.original.height,
        }
        : {}),
      // Kodek yok/biçim çözülemedi: görsel OLDUĞU GİBİ saklandı (etiketli
      // passthrough) — çağıran bunu kullanıcıya söyleyebilsin.
      ...(norm.degraded && attachments.isImageMime(mime) ? { degraded: true } : {}),
    },
  };
}

// readAttachment: async — 20 MB'a kadar base64 çözümü eskiden SENKRON yapılıp
// ana süreci (dolayısıyla tüm IPC/UI'ı) bloke ediyordu.
async function readAttachment(id) {
  if (!ATT_ID_RE.test(String(id || ''))) return { ok: false, error: 'geçersiz kimlik' };
  const dir = attachmentsDir();
  const files = await fs.promises.readdir(dir);
  const hit = files.find((f) => f.startsWith(id + '.'));
  if (!hit) return { ok: false, error: 'dosya bulunamadı' };
  const ext = hit.split('.').pop();
  const data = await fs.promises.readFile(path.join(dir, hit));
  // MIME yine baytlardan: uzantı (eski kayıt, elle kopyalanmış dosya) yanlış
  // olabilir; modele giden data URL başlığı gerçeği söylemek zorunda.
  const mime = attachments.detectMime(data) || attachments.mimeForExt(ext) || 'application/octet-stream';
  const b64 = data.toString('base64');
  return { ok: true, dataUrl: `data:${mime};base64,${b64}`, size: b64.length };
}

function deleteAttachments(ids) {
  const dir = attachmentsDir();
  let removed = 0;
  for (const id of ids || []) {
    if (!ATT_ID_RE.test(String(id || ''))) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.startsWith(String(id) + '.')) {
        try { fs.unlinkSync(path.join(dir, f)); removed++; } catch { /* yoksay */ }
      }
    }
  }
  return { ok: true, removed };
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  // Uzaktan denetim: açık web arayüzleri de aynı olayı görmelidir — orada da
  // masaüstünün kendi kodu koşuyor (günlük, açılış, terminal, süreç olayları).
  // Yalnız dışarıya yansıtılabilir kanallar geçer; masaüstü penceresinin yerel
  // işlerini yürüten kanallar dışarıda kalır (share/remona-api.js fanoutEvents).
  if (remoteBridge && REMOTE_FANOUT.has(channel)) {
    try { remoteBridge.pushEvent(channel, payload); } catch { /* köprü kapalı */ }
  }
}

// focusMainWindow — pencereyi öne alır. Bildirime tıklama zaten "geri dön"
// davetidir; pencere simge durumunda ya da gizliyken de çalışmalıdır.
function focusMainWindow() {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  } catch { /* pencere yoksa gezinme yine denenir */ }
}

// showNotification — masaüstü bildirimi ve TIKLAMA HEDEFİ tek yerde.
//
// Bildirime tıklamak artık bir şey YAPAR: pencere öne alınır ve renderer'a
// `app:notifyClick` ile hedef yollanır (sohbet kimliği ya da eylem adı).
// Hedefi bilmeyen bir bildirim yalnız pencereyi öne alır.
//
// Canlı nesneler kümede tutulur: yerel bildirim nesnesi çöp toplanırsa
// 'click' olayı hiç gelmez, yani tıklama sessizce ölür.
const liveNotifications = new Set();
function showNotification(opts) {
  if (!Notification.isSupported()) return false;
  const o = opts || {};
  const route = o.route || null;
  const n = new Notification({
    title: String(o.title || 'reMona').slice(0, 120),
    body: String(o.body || '').slice(0, 240),
    silent: false,
  });
  n.on('click', () => {
    focusMainWindow();
    if (route && (route.chatId || route.target)) sendToRenderer('app:notifyClick', route);
  });
  n.on('close', () => liveNotifications.delete(n));
  liveNotifications.add(n);
  n.show();
  return true;
}

// ------------------------------------------- tarayıcı paneli komut kanalı ----
//
// Gömülü tarayıcı paneli RENDERER'da yaşar (her sekme bir <webview>, her
// sohbetin kendi partition'ı). Ajan döngüsü ise ANA SÜREÇTE koşar. Bu yüzden
// panelin komut yüzeyi (`window.RemonaBrowser.exec`) main'e bir istek/yanıt
// kanalıyla bağlanır:
//
//   ajan → browserCall(cmd, params) → renderer ('browser:cmd')
//        → RemonaBrowser.exec(cmd, params)
//        → main ('browser:cmdReply') → çözülen söz
//
// Neden dosya/jeton yok: kanal renderer içindedir, dışa açılmaz. Önceki sürümün
// loopback HTTP kontrol ucu + userData'daki jeton dosyası bilinçli olarak bu
// depoda YOKTUR (tools/nobridge-check.mjs bunu denetler); o yol hem yetki
// yüzeyini büyütüyor hem de "tarayıcı komutu" yolunu iki kez tanımlıyordu.
//
// Serileştirme: komutlar tek bir kuyruktan geçer. Tarayıcı durumlu bir makinedir
// (aktif sekme, odak, sayfa); paralel iki `goto` birbirinin durumunu ezerdi.
const browserPending = new Map();
let browserSeq = 0;
let browserQueue = Promise.resolve();

// waitForBrowserBridge — renderer'daki `browser:cmd` dinleyicisi hazır mı?
//
// Dinleyici bindUI() içinde kurulur; RemonaBrowser modülü ise daha ÖNCE
// yüklenir. Aradaki boşlukta gönderilen komut sessizce düşüyordu (headless
// denetimde 30 sn zaman aşımı olarak görünür). Renderer hazır işaretini
// (`__remonaBrowserBridgeReady`) yoklarız: komut ya kuyrukta bekler ya da
// gerçekten gönderilir — iki kez gönderilmez (durumlu komutlar bozulmaz).
async function waitForBrowserBridge(deadline) {
  for (;;) {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    try {
      if (!mainWindow.webContents.isLoadingMainFrame()) {
        const probe = Promise.race([
          mainWindow.webContents.executeJavaScript('window.__remonaBrowserBridgeReady === true', true),
          new Promise((_, reject) => setTimeout(() => reject(new Error('köprü yoklaması zaman aşımı')), 750)),
        ]);
        if ((await probe) === true) return true;
      }
    } catch { /* sayfa geçişi/askıda yoklama: bir sonraki tur */ }
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
}

// C09 — iki genişlikte canlı kanıt. Renderer `<webview>.debugger` sunmadığı
// için yakalama ANA SÜREÇTE webContents.debugger üzerinden yapılır; sekme,
// cihaz ve UA durumu değişmez, yalnız viewport emülasyonu geçici uygulanır.
const EVIDENCE_VIEWPORTS = Object.freeze([
  Object.freeze({ width: 390, height: 844 }),
  Object.freeze({ width: 1280, height: 800 }),
]);

async function captureEvidenceImages(webContentsId) {
  const id = Number(webContentsId);
  let wc = null;
  try { wc = Number.isInteger(id) ? webContents.fromId(id) : null; } catch { wc = null; }
  if (!wc || wc.isDestroyed()) return { ok: false, error: 'kanıt sekmesi bulunamadı' };
  const dbg = wc.debugger;
  if (!dbg || typeof dbg.sendCommand !== 'function') return { ok: false, error: 'CDP debugger yok' };
  let attachedNow = false;
  try {
    if (typeof dbg.isAttached !== 'function' || !dbg.isAttached()) {
      dbg.attach('1.3');
      attachedNow = true;
    }
    const images = [];
    for (const vp of EVIDENCE_VIEWPORTS) {
      await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: false,
        screenWidth: vp.width, screenHeight: vp.height,
      });
      try {
        // Yerleşim/boyama bir kareye otursun.
        await new Promise((r) => setTimeout(r, 80));
        const shot = await dbg.sendCommand('Page.captureScreenshot', {
          format: 'png', fromSurface: true, captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: vp.width, height: vp.height, scale: 1 },
        });
        if (!shot || !shot.data) throw new Error('boş kare');
        let innerWidth = 0;
        try {
          const r = await dbg.sendCommand('Runtime.evaluate', {
            expression: 'window.innerWidth', returnByValue: true,
          });
          innerWidth = Number(r && r.result && r.result.value) || 0;
        } catch { /* tanı alanı */ }
        images.push({ width: vp.width, height: vp.height, innerWidth, dataUrl: 'data:image/png;base64,' + shot.data });
      } finally {
        try { await dbg.sendCommand('Emulation.clearDeviceMetricsOverride'); } catch { /* yoksay */ }
      }
    }
    return { ok: true, images };
  } catch (e) {
    return { ok: false, error: 'kanıt yakalanamadı: ' + String((e && e.message) || e) };
  } finally {
    if (attachedNow) { try { dbg.detach(); } catch { /* yoksay */ } }
  }
}

// E13 — üç genişlikte görsel regresyon kareleri. C09 ile aynı CDP yolu; her
// kare RGBA bitmap'e çözülür ki ana süreç/ajan piksel farkını hesaplayabilsin.
const VISUAL_WIDTHS = Object.freeze([390, 768, 1280]);

async function captureVisualImages(webContentsId) {
  const id = Number(webContentsId);
  let wc = null;
  try { wc = Number.isInteger(id) ? webContents.fromId(id) : null; } catch { wc = null; }
  if (!wc || wc.isDestroyed()) return { ok: false, error: 'kanıt sekmesi bulunamadı' };
  const dbg = wc.debugger;
  if (!dbg || typeof dbg.sendCommand !== 'function') return { ok: false, error: 'CDP debugger yok' };
  let attachedNow = false;
  try {
    if (typeof dbg.isAttached !== 'function' || !dbg.isAttached()) {
      dbg.attach('1.3');
      attachedNow = true;
    }
    const images = [];
    for (const width of VISUAL_WIDTHS) {
      const height = width === 390 ? 844 : 800;
      await dbg.sendCommand('Emulation.setDeviceMetricsOverride', {
        width, height, deviceScaleFactor: 1, mobile: false, screenWidth: width, screenHeight: height,
      });
      try {
        await new Promise((r) => setTimeout(r, 80));
        const shot = await dbg.sendCommand('Page.captureScreenshot', {
          format: 'png', fromSurface: true, captureBeyondViewport: true,
          clip: { x: 0, y: 0, width, height, scale: 1 },
        });
        if (!shot || !shot.data) throw new Error('boş kare');
        const buf = Buffer.from(shot.data, 'base64');
        const img = nativeImage.createFromBuffer(buf);
        const size = img.getSize();
        const bitmap = img.getBitmap();
        if (!bitmap || !bitmap.length || size.width !== width) {
          throw new Error(`görüntü genişliği uyuşmuyor: istenen ${width}, gelen ${size.width}`);
        }
        images.push({
          width, height,
          dataUrl: 'data:image/png;base64,' + shot.data,
          bitmap: { width: size.width, height: size.height, data: bitmap },
        });
      } finally {
        try { await dbg.sendCommand('Emulation.clearDeviceMetricsOverride'); } catch { /* yoksay */ }
      }
    }
    return { ok: true, images };
  } catch (e) {
    return { ok: false, error: 'görsel kareler alınamadı: ' + String((e && e.message) || e) };
  } finally {
    if (attachedNow) { try { dbg.detach(); } catch { /* yoksay */ } }
  }
}

function browserCall(cmd, params, opts = {}) {
  const timeoutMs = Math.max(500, Math.min(180000, Number(opts.timeoutMs) || 60000));
  const deadline = Date.now() + timeoutMs;
  const job = () => new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      resolve({ ok: false, error: 'uygulama penceresi yok (tarayıcı paneli kullanılamıyor)' });
      return;
    }
    const id = ++browserSeq;
    const timer = setTimeout(() => {
      browserPending.delete(id);
      resolve({ ok: false, error: `tarayıcı komutu zaman aşımına uğradı (${timeoutMs} ms): ${cmd}` });
    }, timeoutMs);
    browserPending.set(id, (res) => {
      clearTimeout(timer);
      // C09: renderer hedef sekmenin webContents kimliğini döndürür; iki
      // genişlikteki kareleri ana süreçte debugger ile alıp sonuca ekleriz.
      if (cmd === 'evidence' && res && res.ok === true && Number.isFinite(Number(res.webContentsId))) {
        captureEvidenceImages(res.webContentsId).then((cap) => {
          resolve(cap.ok ? Object.assign({}, res, { images: cap.images }) : { ok: false, error: cap.error });
        }, (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
        return;
      }
      // E13: üç genişlik + RGBA bitmap'ler (piksel farkı ajan tarafında).
      if (cmd === 'visual' && res && res.ok === true && Number.isFinite(Number(res.webContentsId))) {
        captureVisualImages(res.webContentsId).then((cap) => {
          if (!cap.ok) return resolve({ ok: false, error: cap.error });
          // Bitmap'ler yalnız ajan yolunda gerekir; renderer IPC yanıtına
          // megabaytlarca Buffer koymak çağrıyı kilitler.
          const wantBitmaps = opts && opts.bitmaps === true;
          const images = wantBitmaps ? cap.images : cap.images.map((im) => ({
            width: im.width, height: im.height, dataUrl: im.dataUrl,
          }));
          resolve(Object.assign({}, res, { images }));
        }, (e) => resolve({ ok: false, error: String((e && e.message) || e) }));
        return;
      }
      resolve(res || { ok: false, error: 'boş yanıt' });
    });
    const dispatch = () => {
      if (!browserPending.has(id)) return; // süre doldu: komut sonradan KOŞMAZ
      try {
        mainWindow.webContents.send('browser:cmd', { id, cmd: String(cmd || ''), params: params || {} });
      } catch (e) {
        clearTimeout(timer);
        browserPending.delete(id);
        resolve({ ok: false, error: 'tarayıcı paneline ulaşılamadı: ' + String((e && e.message) || e) });
      }
    };
    // Köprü hazır değilse göndermeyiz: erken komut kaybolurdu. Yoklama
    // başarısız olursa eski davranışa döneriz (gönder; zaman aşımı ölçer).
    waitForBrowserBridge(deadline).then((ready) => {
      if (!browserPending.has(id)) return; // süre doldu
      if (ready) dispatch();
      else {
        clearTimeout(timer);
        browserPending.delete(id);
        resolve({ ok: false, error: 'tarayıcı köprüsü hazır değil (renderer yüklenmedi)' });
      }
    }, dispatch);
  });
  // Kuyruk bir hatanın YUTMAMASI için zincirlenir (aksi hâlde reject bir boşa
  // promise'e düşer ve sonraki komutlar hiç çalışmaz).
  browserQueue = browserQueue.then(job, job);
  return browserQueue;
}

// Video yüzeyi kanalı — ajan araçları (`video_project`/`video_still`/
// `video_render`) buradan ana süreçteki video servisine gider. `videoFor`
// `registerIpc()` içinde tanımlı; gateway kurulurken henüz yok, bu yüzden
// tembel referansla çözülür (çağrı anında hazır olur).
let videoForRef = null;
async function videoCall(op, workspace, payload) {
  if (typeof videoForRef !== 'function') throw new Error('video servisi hazır değil');
  const ws = String(workspace || '').trim();
  if (!ws) throw new Error('video: çalışma alanı yok');
  const svc = videoForRef(ws);
  const req = payload && typeof payload === 'object' ? payload : {};
  const name = String(op || '');
  const id = String(req.id || '');
  if (name === 'info') return svc.info();
  if (name === 'read') return svc.readProject(id);
  if (name === 'save') return svc.saveProject(id, req.project);
  // Storyboard artefaktı: çekim listesi + kamera ağacı + süreklilik raporu.
  // Render kuyruğuna GİRMEZ — diskte proje klasörüne yazılır, o kadar.
  if (name === 'storyboard') return svc.storyboard(id);
  if (name === 'jobs') return { jobs: svc.jobs(), active: svc.active() };
  if (name === 'wait') return svc.waitFor(String(req.jobId || ''), { timeoutMs: req.timeoutMs });
  if (name === 'still' || name === 'render') {
    // Kuyruk DOĞRULANMIŞ proje ister: kayıtlı proje okunur. Model kendi JSON'unu
    // uyduramaz; şema kapısı servisin içinde ve çağrı oradan geçer.
    let project = req.project;
    if (!project) {
      try { project = await svc.readProject(id); } catch { project = null; }
    }
    if (!project) return { ok: false, error: `proje bulunamadı: ${id}` };
    const job = svc.enqueue({
      kind: name === 'still' ? 'still' : 'render',
      projectId: id,
      project,
      stillFrame: req.frame,
      codec: req.codec,
      scale: req.scale,
    });
    return { ok: true, job };
  }
  throw new Error(`bilinmeyen video işlemi: ${name}`);
}

// Yanıt kanalı: renderer komutu bitirdiğinde kimliğiyle geri çağırır.
ipcMain.on('browser:cmdReply', (_e, msg) => {
  const id = Number((msg && msg.id) || 0);
  const done = browserPending.get(id);
  if (!done) return; // zaman aşımı geçmiş ya da bilinmeyen kimlik
  browserPending.delete(id);
  const res = msg && msg.res;
  done(res && typeof res === 'object' ? res : { ok: false, error: 'tarayıcı paneli geçersiz yanıt döndürdü' });
});

// ------------------------------------------------ tarayıcı gözlemi ----
//
// Ağ istekleri, indirmeler ve çerezler RENDERER'DA görünmez: istekler oturum
// katmanında akar, indirmeyi Electron main yakalar, çerez deposu da buradadır
// (bkz. browser/observe.js). Kapsam yine sohbet başına — anahtar partition
// adıdır; renderer'dan keyfi ad gelmesin diye kapı security.browserPartitionOk.
function observeOpts() {
  return {
    downloadsDir: paths.all().downloads,
    // İndirme ilerlemesi panelde canlı görünsün: olay o sohbetin renderer'ına
    // gider, oradaki kapsam yalnız kendi partition'ının kaydını işler.
    notify: (kind, payload) => sendToRenderer('browserctl:download', { kind, ...payload }),
  };
}

function observeAttach(partition) {
  const name = String(partition || '');
  if (!security.browserPartitionOk(name)) return null;
  try {
    return browserObserve.ensure(session.fromPartition(name), name, observeOpts());
  } catch {
    return null; // gözlem kurulamazsa tarayıcı yine çalışır
  }
}

// ----------------------------------------------------- kalıcı günlük ----
//
// Arayüz günlükleri oturumla kaybolur; sahadaki arızaların kanıtı kalsın diye
// her satır userData/remona-desktop/logs/ altına da yazılır (boyut/gün rotasyonlu).
const appLog = createLogger({ dir: paths.all().logs });

// Ana süreç beklenmedik hatalarla sessizce ölmesin: kalıcı günlüğe yaz.
process.on('uncaughtException', (e) => {
  appLog.line('main', 'uncaughtException: ' + String((e && e.stack) || e));
});
process.on('unhandledRejection', (e) => {
  appLog.line('main', 'unhandledRejection: ' + String((e && e.stack) || e));
});

// BrowserMCP köprüsü: gömülü sekmeli tarayıcıyı BrowserMCP protokolüne bağlar.
const browserMcpBridge = createBrowserMcpBridge({
  dispatch: browserCall,
  log: (line) => appLog.line('browsermcp-bridge', line),
});

// Arayüz "Günlük" sekmesi: son satırlar bellekte tutulur (yeni açılan sekme
// geçmişi de görsün) ve canlı olarak renderer'a yollanır.
const LOG_TAIL_MAX = 200;
const logTail = [];

function appLogLine(kind, text) {
  // Sır redaksiyonu TEK modülden: kalıcı günlük diske maskeli yazılırken
  // arayüz kuyruğu (logTail) ve destek paketi de aynı maskeyi görsün. Günlük
  // modülü ayrıca kendi kapısından geçirir; iki kez maskelemek zararsızdır.
  const line = redactText(String(text == null ? '' : text).trim());
  if (!line) return;
  appLog.line(kind, line);
  const rec = { kind, text: line, ts: Date.now() };
  logTail.push(rec);
  if (logTail.length > LOG_TAIL_MAX) logTail.splice(0, logTail.length - LOG_TAIL_MAX);
  sendToRenderer('app:log', rec);
  bootLog(`[${kind}] ${line}`);
}

// --------------------------------------------------------- sağlayıcılar ----

const providerStore = new ProviderStore({
  dir: paths.all().data,
  log: (m) => { appLog.line('providers', m); },
});

// ── B08: destek paketi ve türevli silme ─────────────────────────────────────
//
// Destek paketi REDAKTELİDİR (providers/support-bundle.js): config maskeli,
// sağlayıcı envanteri anahtarsız, günlük son 200 satır maskeli, koşu defteri
// yalnız kimlik/sayı. Sohbet içeriği ve istemler pakete GİRMEZ.
//
// Silme rutini sohbet/sağlayıcı kaydını ve türevlerini (koşu defteri, ekler,
// hatırlama/bellek girdileri, arama önbelleği, model önbelleği/son test) tek
// çağrıda düşürür. Kayıt dosyasının kendisi ana süreçte güncellenir; sağlayıcı
// YEDEĞİ (providers.json.bak-*) bilinçli olarak korunur (kurtarma yolu).

// recentLogLines — bellekteki son satırlar yetmezse (uygulama yeni açıldı)
// diskteki en yeni günlük dosyasının sonundan okur. Satırlar paket yazılırken
// AYRICA redaksiyondan geçer (eski sürümün yazdığı satırlar için de kapı).
function recentLogLines(limit) {
  const out = [];
  if (logTail.length >= limit) return logTail.slice(-limit);
  try {
    const dir = paths.all().logs;
    const files = fs.readdirSync(dir).filter((f) => /^desktop-\d{4}-\d{2}-\d{2}(\.\d+)?\.log$/.test(f));
    let newest = '';
    let newestMs = -1;
    for (const f of files) {
      try {
        const ms = fs.statSync(path.join(dir, f)).mtimeMs;
        if (ms > newestMs) { newestMs = ms; newest = f; }
      } catch { /* yoksay */ }
    }
    if (newest) {
      const full = path.join(dir, newest);
      const size = fs.statSync(full).size;
      const len = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(full, 'r');
      try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
      out.push(...buf.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-limit));
    }
  } catch { /* günlük yoksa bellek kuyruğu yeter */ }
  return out.concat(logTail.map((r) => r.text)).slice(-limit);
}

function supportBundleSnapshot() {
  const st = readStore() || {};
  const workspaces = new Set();
  for (const c of Array.isArray(st.chats) ? st.chats : []) {
    if (c && c.workspace) workspaces.add(String(c.workspace));
  }
  for (const p of Array.isArray(st.projects) ? st.projects : []) {
    for (const r of (p && Array.isArray(p.roots)) ? p.roots : []) {
      if (r && r.rootPath) workspaces.add(String(r.rootPath));
    }
  }
  // Koşu defteri özeti: yalnız kimlik/sayı. listWorkspaceRuns dosyanın BAŞINI
  // okur (kimlik zinciri); istem/cevap gövdesi pakete hiç girmez.
  const runs = [];
  for (const ws of workspaces) {
    if (runs.length >= 500) break;
    try {
      for (const r of runEvents.listWorkspaceRuns(ws)) {
        runs.push({ runId: r.runId, chatId: r.chatId, v: r.v, size: r.size, mtime: r.mtime });
        if (runs.length >= 500) break;
      }
    } catch { /* tek çalışma alanı paketi düşürmez */ }
  }
  return {
    app: {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      node: process.versions.node,
      electron: process.versions.electron,
    },
    config: st.config || {},
    providers: providerStore.list(),
    logTail: recentLogLines(200),
    runs,
  };
}

// deleteChatRecords — sohbet + alt ajanları + türevleri. İdempotenttir:
// kayıt yoksa `alreadyGone` ile sıfır sayaç döner, hata değil.
async function deleteChatRecords(chatId, workspaceHint) {
  const id = String(chatId || '');
  if (!id) return { ok: false, error: 'sohbet kimliği gerekli' };
  const st = readStore();
  if (!st || !Array.isArray(st.chats)) return { ok: false, error: 'sohbet deposu okunamadı' };
  const tree = collectChatTree(st, id);
  if (!tree.presentIds.length) {
    return {
      ok: true,
      alreadyGone: true,
      id,
      removed: { chats: 0, runs: 0, attachments: 0, recall: 0, memory: 0, searchCache: 0 },
      total: 0,
    };
  }
  const chats = st.chats.filter((c) => c && tree.presentIds.includes(String(c.id)));
  // Çalışma alanı KAYITTAN gelir; IPC ipucu yalnız kayıt boşsa kullanılır
  // (çağıranın verdiği yol, silme kapsamını dışarı taşıyamaz).
  const workspace = String((chats[0] && chats[0].workspace) || workspaceHint || '');
  // Koşu defteri dosyaları SİLMEDEN ÖNCE toplanır: kayıt yazımından sonra
  // sohbet listesi kaybolsa bile türev yolu elimizde kalır.
  const runFiles = [];
  for (const c of chats) {
    const ws = String(c.workspace || workspace || '');
    if (!ws) continue;
    try {
      for (const r of runEvents.listRuns(ws, String(c.id))) runFiles.push(r.file);
    } catch { /* defter yoksa sorun değil */ }
  }
  const res = removeChatsFromStore(st, id);
  await writeStore(st);
  if (storeWriteError) {
    // Bellek önbelleği silinmiş belgeyi tutmasın: disk yazımı düşerse bir
    // sonraki okuma gerçek dosyadan gelsin (hayalet silme görünmesin).
    try { storeCache.drop(); } catch { /* yoksay */ }
    return { ok: false, error: storeWriteError };
  }
  const deriv = deleteChatDerivatives({
    workspaceRoot: workspace,
    chatId: id,
    runFiles,
    attachmentIds: res.attachmentIds,
    attachmentsDir: paths.all().attachments,
    searchCacheDir: path.join(paths.userDataRoot(), 'search-cache'),
  });
  // Hatırlama katmanı store.json'dan türetilir; bellek içi kopya düşürülür ki
  // silinen sohbet bir sonraki araç çağrısında görünmesin.
  try { recallSearch.dropCache(); } catch { /* yoksay */ }
  appLogLine('privacy', 'sohbet silindi: ' + id + ' — ' + res.removed.length + ' kayıt, ' + deriv.total + ' türev');
  return {
    ok: true,
    id,
    removed: { chats: res.removed.length, ...deriv.removed },
    total: res.removed.length + deriv.total,
    memoryKept: deriv.memoryKept,
  };
}

// deleteProviderRecords — sağlayıcı kaydı + model önbelleği + son test.
// `providers.json.bak-*` yedeğine DOKUNULMAZ (kurtarma yolu bilinçli korunur).
function deleteProviderRecords(providerId) {
  const id = String(providerId || '');
  if (!id) return { ok: false, error: 'sağlayıcı kimliği gerekli' };
  try { oauthClient.cancel(id); } catch { /* akan oturum yoksa yoksay */ }
  const rec = providerStore.get(id);
  const r = deleteProviderDerivatives({ store: providerStore, providerId: id });
  if (!r.ok) return r;
  if (!rec) {
    return { ok: true, alreadyGone: true, id, removed: r.removed, total: 0 };
  }
  refreshModelRules();
  sendToRenderer('providers:refresh', true);
  appLogLine('privacy', 'sağlayıcı silindi: ' + id + ' — model önbelleği ' + r.removed.modelCache + ', son test ' + r.removed.lastTest);
  return { ok: true, id, removed: r.removed, total: r.total };
}

// ── model kuralı kullanıcı katmanı ─────────────────────────────────────────
//
// İki kaynak tek katmanda birleşir: arayüzdeki model ayarları (`mset`/`ctx`) ve
// kullanıcının elle yazdığı `~/.remona/model-rules.json`. Katman motora kurulur
// (`providers/model-rules.js` setUserRules); gateway, ajan döngüsü ve yetenek
// kapıları AYNI bildirimi okur. Kurulum düşmez: bozuk dosya yalnız katmanı boş
// bırakır ve günlüğe yazılır.
const modelRulesUser = require('./providers/model-rules-user');
function refreshModelRules() {
  try {
    const st = modelRulesUser.install(providerStore.list());
    if (st.errors && st.errors.length) {
      appLog.line('modelrules', 'kullanıcı kuralı yok sayıldı: ' + st.errors.join(' · '));
    }
    return st;
  } catch (e) {
    appLog.line('modelrules', 'kural katmanı kurulamadı: ' + String((e && e.message) || e));
    return null;
  }
}
refreshModelRules();

// ------------------------------------------------------------ güncelleme ----
//
// Sürüm yayını remona.net'ten gelir (bkz. updater.js): manifesto okunur,
// kurulum dosyası sha256 ile doğrulanır, sessiz NSIS kurulumuyla YERİNDE
// güncellenir. Denetim açılıştan sonra arka planda bir kez ve 6 saatte bir
// yapılır; indirme ve kurulum yalnız kullanıcı onayıyla başlar (sessizce
// indirilmez, kurulmaz). Ağa ulaşılamazsa denetim sessizce düşer.
let notifiedUpdate = '';   // aynı sürüm için bildirim bir kez gösterilir
const updater = createUpdater({
  dir: paths.all().data,
  current: app.getVersion(),
  packaged: app.isPackaged,
  log: (m) => appLogLine('updater', m),
  onState: (snap) => {
    sendToRenderer('updater:state', snap);
    if (snap.status === 'available' && snap.latest && snap.latest.version !== notifiedUpdate) {
      notifiedUpdate = snap.latest.version;
      // Tıklama Ayarlar → Güncelleme'yi açar: sürüm bildirimi kullanıcıyı
      // gitmesi gereken yere götürür (elle yol aramak zorunda kalmaz).
      showNotification({
        title: 'reMona güncellemesi',
        body: `v${snap.latest.version} hazır — Ayarlar → Güncelleme`,
        route: { target: 'update' },
      });
    }
  },
  quit: () => app.quit(),
});
updater.load();

// reMona hesabı (OAuth): PKCE akışı sistem tarayıcısında yürür, jetonlar
// yalnız burada (providers.json) durur ve her istekte tazelenir.
// openAuthBrowser testlerde sahte tarayıcıya döner (aşağıdaki kanca).
const oauthClient = createOAuthClient({
  store: providerStore,
  log: (m) => appLogLine('oauth', m),
  openExternal: (url) => openAuthBrowser(url),
  // Yenileme jetonu ailesi iptal edildi (konsoldan koparıldı / yarış): kayıt
  // temizlendi — arayüz "yeniden giriş" gösterir, açık liste tazelenir.
  onInvalidate: (id, reason) => {
    appLogLine('oauth', 'oturum geçersiz — yeniden giriş gerekli (' + id + ', ' + reason + ')');
    sendToRenderer('providers:refresh', true);
  },
});

// Ajan arka plan komutları (`shell background:true`). Yönetici
// MODÜL KAPSAMINDA tutulur: gateway, aşağıda (`backgroundsRef`) daha var
// olmadığı bir noktada kuruluyor ve yöneticiye tembel bir referansla
// bağlanıyor — yerelde tanımlansaydı o kapsamda görünmezdi.
let backgrounds = null;

// Ajanlar arası koordinasyon defteri (bkz. providers/collab.js): aynı anda
// çalışan ajanların (paralel alt ajanlar, yan yana sohbetler, ayrı pencereler)
// birbirine "ben bu dosyayı değiştiriyorum" diyebilmesi. `backgrounds` gibi
// modül kapsamında tutulur: gateway yukarıda kuruluyor ve koşu anında tembel
// referansla (collabRef) bu değeri görüyor.
let agentCollab = null;

// Bilgisayar kullanımı (masaüstü denetimi): opt-in, varsayılan KAPALI.
// Durum burada tutulur (renderer'ın config'i tek doğruluk kaynağı olsa da
// koşu sırasında ana süreçte okunması gerekir; renderer her açılışta IPC ile
// burayı günceller). Kapı iki katmanlıdır: bu bayrak + `full access` izni.
const computerDesk = computerHost.createComputer({ log: (m) => appLogLine('computer', m) });
let computerEnabled = false;

// "Bilgisayar kontrol ediliyor" yüzeyinin veri hattı: ajanın her masaüstü
// eylemi renderer'a (ve LAN/uzak istemcilere) yayınlanır. Olay YALNIZCA o
// eylemin kaydıdır; tam durum `computer:status` ile ayrıca okunur — 80
// satırlık günlüğü her eylemde yeniden göndermek akışı boğardı.
computerDesk.onActivity((ev) => { sendToRenderer('computer:activity', ev); });

// computerStatePayload - ayar bayrağı + sağlayıcının canlı durumu tek
// nesnede. Renderer tek uçtan okur; iki gerçek ayrı ayrı sorgulanınca
// "açık ama durdurulmuş" gibi geçersiz kombinasyonlar görülebilirdi.
function computerStatePayload() {
  return Object.assign(
    { ok: true, enabled: computerEnabled },
    computerDesk.status()
  );
}

// computer:preview yalnız kullanıcı kendi ekranını görmek istediğinde
// çalışır; ajanın ekran görüntüsünden AYRI bir okumadır.
let computerPreviewAt = 0;

const gateway = createProviderGateway({
  store: providerStore,
  log: (m) => appLogLine('gateway', m),
  oauth: oauthClient,
  // Tembel erişim: `backgrounds` aşağıda kuruluyor, koşu anında hazır olur.
  backgroundsRef: () => backgrounds,
  // Aynı desen: koordinasyon defteri de aşağıda kurulur (tembel referans).
  collabRef: () => agentCollab,
  // Ortam araçlarının kanalları: tarayıcı paneli renderer'da, masaüstü ana
  // süreçte. İkisi de aynı ajan döngüsüne açılır.
  browserCall: (cmd, params, opts) => browserCall(cmd, params, opts),
  computer: computerDesk,
  videoCall: (op, workspace, payload) => videoCall(op, workspace, payload),
  computerEnabledRef: () => computerEnabled,
  // D2 — görüntü köprüsü ayarı: depo `config.visionBridge` (varsayılan KAPALI).
  // Disk önbelleği userData altında (kanıt metni başka yere sızmaz); sağlayıcı
  // çağrısı gateway'in kendi loopback proxy'sinden geçer.
  visionBridgeRef: () => {
    try {
      const st = readStore() || {};
      const cfg = (st.config && st.config.visionBridge) || null;
      if (!cfg || typeof cfg !== 'object') return null;
      return { ...cfg, cacheDir: cfg.cacheDir || path.join(paths.all().data, 'vision-cache') };
    } catch { return null; }
  },
});

// D2 — görüntü köprüsü ayar yüzeyi (Ayarlar → Görüntü köprüsü).
// Varsayılan KAPALI kalır: açmak görüntünün başka bir sağlayıcıya gitmesine
// izin vermek demektir (gizlilik). Alan kümesi providers/vision-evidence.js
// readEvidenceConfig ile AYNIdır; burada yalnız yüzey (IPC) kurulur.
const VISION_BRIDGE_DEFAULTS = { enabled: false, provider: '', model: '', maxImages: 4 };

function visionBridgeInfoPayload() {
  try {
    const st = readStore() || {};
    const cfg = (st.config && st.config.visionBridge) || {};
    const merged = { ...VISION_BRIDGE_DEFAULTS, ...cfg };
    return {
      ok: true,
      enabled: merged.enabled === true,
      provider: String(merged.provider || ''),
      model: String(merged.model || ''),
      maxImages: Math.min(8, Math.max(1, Number(merged.maxImages) || 4)),
      candidates: Array.isArray(merged.candidates) ? merged.candidates.length : 0,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function visionBridgeSet(patch) {
  const st = readStore() || {};
  if (!st.config || typeof st.config !== 'object') st.config = {};
  const prev = (st.config.visionBridge && typeof st.config.visionBridge === 'object')
    ? st.config.visionBridge : {};
  const next = { ...prev };
  if (patch.enabled !== undefined) next.enabled = patch.enabled === true;
  if (patch.provider !== undefined) next.provider = String(patch.provider || '');
  if (patch.model !== undefined) next.model = String(patch.model || '');
  if (patch.maxImages !== undefined) {
    next.maxImages = Math.min(8, Math.max(1, Math.floor(Number(patch.maxImages) || 4)));
  }
  st.config.visionBridge = next;
  writeStore(st);
  const info = visionBridgeInfoPayload();
  if (info.ok === false) throw new Error(info.error || 'ayar okunamadı');
  return info;
}

// openAuthBrowser — yetkilendirme adresi sistem tarayıcısında açılır.
// Denetim kancası: gerçek uygulamayı izole userData ile koşan testler
// (tools/login-check.mjs) tarayıcı açamaz; REMONA_TEST_OAUTH_BROWSER=1 iken adres
// sahte bir istemciyle gezilir — onay sayfası "İzin ver" ile POST edilir ve
// yönlendirme loopback geri çağrısına teslim edilir. Ortam değişkeni yoksa
// hiçbir şey değişmez (üretim yolu).
async function openAuthBrowser(url) {
  if (process.env.REMONA_TEST_OAUTH_BROWSER !== '1') return shell.openExternal(url);
  const cookie = String(process.env.REMONA_TEST_OAUTH_COOKIE || '');
  const headers = cookie ? { cookie } : {};
  const toLoopback = (res) => {
    const loc = res.headers.get('location') || '';
    if (!/^http:\/\/127\.0\.0\.1[:\/]/.test(loc)) throw new Error('beklenmeyen yönlendirme: ' + loc);
    return fetch(loc);
  };
  const first = await fetch(url, { headers, redirect: 'manual' });
  if (first.status === 302) { await toLoopback(first); return; }
  if (first.status !== 200) throw new Error('yetkilendirme sayfası: HTTP ' + first.status);
  await first.text(); // onay sayfası (form aynı parametrelerle geri POST edilir)
  const params = new URLSearchParams(new URL(url).search);
  params.set('decision', 'allow');
  const posted = await fetch(new URL('/oauth/authorize', url).toString(), {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    redirect: 'manual',
  });
  if (posted.status !== 302) throw new Error('onay sonrası yönlendirme yok: HTTP ' + posted.status);
  await toLoopback(posted);
}

// ------------------------------------------------------------- açılış ----
//
// Uygulama açılırken tam ekran bir yükleme katmanı gösterilir (renderer) ve
// hazırlık görünür şekilde yürür: tanımlı sağlayıcılar sınanır, model listeleri
// tazelenir. Dizi bitince katman kapanır; kullanıcı "beklemeden aç" ile diziyi
// arka plana bırakabilir.

const bootState = {
  active: false,
  done: false,
  skipped: false,
  startedAt: 0,
  finishedAt: 0,
  steps: [], // {label,state:pending|run|ok|warn|skip,detail}
  log: [],   // son satırlar (yükleme katmanı gösterir)
};

function bootSnapshot() {
  return {
    active: bootState.active,
    done: bootState.done,
    skipped: bootState.skipped,
    startedAt: bootState.startedAt,
    finishedAt: bootState.finishedAt,
    steps: bootState.steps.map((s) => ({ ...s })),
    log: bootState.log.slice(-8),
  };
}

function bootSend() {
  sendToRenderer('boot:update', bootSnapshot());
}

// bootLog yalnız dizi sürerken toplanır; bitince sağlayıcı günlükleri yükleme
// katmanına taşınmaz (gereksiz IPC olmaz).
function bootLog(msg) {
  if (bootState.done) return;
  const line = String(msg == null ? '' : msg).trim();
  if (!line) return;
  bootState.log.push(line);
  if (bootState.log.length > 120) bootState.log.splice(0, bootState.log.length - 120);
  bootSend();
}

function bootStep(label) {
  const step = { label, state: 'pending', detail: '' };
  bootState.steps.push(step);
  return step;
}

function bootSet(step, state, detail) {
  step.state = state;
  step.detail = detail == null ? step.detail : String(detail);
  bootLog(`${step.label}: ${state}${step.detail ? ' — ' + step.detail : ''}`);
  return step;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function bootProvidersStep(step) {
  const all = providerStore.listRaw().filter((p) => p.enabled !== false);
  if (!all.length) return bootSet(step, 'skip', 'bağlantı tanımlı değil — Ayarlar → Model ayarları');
  // Anahtarı zorunlu olup girilmemiş sağlayıcı "hata" değildir: yalnız
  // beklemede sayılır (kullanıcı anahtarı henüz yapıştırmamış olabilir).
  const ready = all.filter((p) => p.auth === 'none' || p.keyOptional || String(p.apiKey || '').trim());
  const waiting = all.filter((p) => !ready.includes(p));
  if (!ready.length) return bootSet(step, 'skip', `${waiting.length} bağlantı anahtar bekliyor — Ayarlar → Model ayarları`);
  bootSet(step, 'run', `${ready.length} bağlantı sınanıyor…`);
  const results = await Promise.all(ready.map(async (p) => {
    const r = await gateway.testProvider(p);
    providerStore.setLastTest(p.id, r);
    return { p, r };
  }));
  const okList = results.filter((x) => x.r.ok);
  const bad = results.filter((x) => !x.r.ok);
  for (const { p, r } of results) {
    bootLog(`${p.name}: ${r.ok ? 'hazır' + (r.detail ? ' — ' + r.detail : '') : 'ulaşılamadı — ' + (r.error || '')}`);
  }
  if (!okList.length) {
    return bootSet(step, 'warn', `hiçbir bağlantıya ulaşılamadı (${bad.length}) — Ayarlar → Model ayarları`);
  }
  // Tek bağlantı varsa ayrıntısı (token sayısı, model sayısı) adımda görünsün;
  // çoklu kurulumda yalnız özet sayı verilir. Adım metninde bağlantı ADLARI
  // anılmaz (sağlayıcı adları yalnız Ayarlar → Model ayarları'nda görünür).
  const single = okList.length === 1 ? (okList[0].r.detail || '') : '';
  const detail = bad.length
    ? `${okList.length}/${results.length} hazır · ${bad.length} bağlanmadı`
    : `${okList.length} bağlantı hazır` + (single ? ` · ${single}` : '') + (waiting.length ? ` · ${waiting.length} anahtar bekliyor` : '');
  return bootSet(step, bad.length ? 'warn' : 'ok', detail);
}

// refreshStaleModels — bayat model önbelleğini uçtan tazeler (açılış yolu).
async function refreshStaleModels() {
  const stale = providerStore.staleModelCache();
  if (!stale.length) return { stale: 0, refreshed: 0, failed: 0 };
  const results = await Promise.all(stale.map(async (p) => ({ p, r: await gateway.fetchModels(p) })));
  let failed = 0;
  for (const { p, r } of results) {
    if (r.ok) {
      providerStore.setModels(p.id, r.models);
      appLogLine('providers', `${p.name}: ${r.models.length} model (önbellek tazelendi)`);
    } else {
      failed++;
      appLogLine('providers', `${p.name}: model listesi alınamadı — ${r.error || ''}`);
    }
  }
  return { stale: stale.length, refreshed: results.length - failed, failed };
}

async function bootModelsStep(step) {
  // Önbellek TTL'i burada uygulanır: liste boş, doğrulanmamış (ön ayarın yedek
  // tablosu) ya da süresi geçmişse çekilir. Taze önbellek ağa ÇIKMAZ.
  const stale = providerStore.staleModelCache();
  if (!stale.length) {
    const total = providerStore.listRaw()
      .filter((p) => p.enabled !== false)
      .reduce((n, p) => n + (Array.isArray(p.models) ? p.models.length : 0), 0);
    return bootSet(step, total ? 'ok' : 'skip', total ? `${total} model hazır` : 'model listesi boş');
  }
  bootSet(step, 'run', `${stale.length} bağlantının model listesi çekiliyor…`);
  const res = await refreshStaleModels();
  const total = providerStore.listRaw()
    .filter((p) => p.enabled !== false)
    .reduce((n, p) => n + (Array.isArray(p.models) ? p.models.length : 0), 0);
  if (!total) return bootSet(step, 'warn', 'model listesi alınamadı — anahtarları kontrol edin');
  return bootSet(step, res.failed ? 'warn' : 'ok', `${total} model hazır${res.failed ? ` · ${res.failed} bağlantıda hata` : ''}`);
}

async function runBootSequence() {
  bootState.active = true;
  bootState.done = false;
  bootState.skipped = false;
  bootState.startedAt = Date.now();
  bootState.finishedAt = 0;
  bootState.steps = [];
  bootState.log = [];
  const providers = bootStep('Bağlantılar');
  const models = bootStep('Modeller');
  bootSend();
  try {
    await bootProvidersStep(providers);
    if (!bootState.skipped) await bootModelsStep(models);
    else bootSet(models, 'skip', 'atlandı');
  } catch (e) {
    bootLog('açılış dizisi hatası: ' + String((e && e.message) || e));
  } finally {
    bootState.active = false;
    bootState.done = true;
    bootState.finishedAt = Date.now();
    bootSend();
    sendToRenderer('providers:refresh', true);
  }
}

function startBoot() {
  if (process.env.REMONA_NO_BOOT === '1') {
    bootState.done = true;
    bootState.finishedAt = bootState.startedAt = Date.now();
    bootSend();
    return;
  }
  // Renderer yüklenirken başla; katman durumu boot:state ile ayrıca sorar.
  // (Ağ geçidi burada DEĞİL, uygulama açılışında başlatılır: boot atlansa da
  // sağlayıcı istekleri çalışmalı.)
  setTimeout(() => { runBootSequence().catch(() => {}); }, 300);
}

// ------------------------------------------------------------ pencereler ----

// openExternal — dış bağlantılar. Yalnız http(s) ve editör şemaları geçer:
// renderer'dan gelen serbest bir şema (file:, javascript:, özel protokoller)
// işletim sistemine AÇTIRILMAZ — tek tek izin verilir.
const EXTERNAL_SCHEMES = /^(https?|vscode|vscode-insiders):/i;

function openExternal(url) {
  const u = String(url || '').trim();
  if (EXTERNAL_SCHEMES.test(u)) shell.openExternal(u);
}

// ── uygulamanın kendi belgesi ───────────────────────────────────────────────
// Ana pencerede gezinme SERBEST DEĞİLDİR: pencere yalnız renderer/index.html
// gösterir. Önceden `file://` ile başlayan HER adres gezinmeye izinliydi —
// sohbetteki bir bağlantı (ya da modelin ürettiği bir yol) uygulamayı yerel bir
// dosyanın içeriğiyle değiştirebiliyordu. Artık yalnız kendi belgemiz yüklenir;
// diğer adresler sistem tarayıcısına gider (şema kapısından geçerek).
const RENDERER_INDEX_URL = require('url').pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).toString();
const RENDERER_INDEX_PATH = (() => {
  try { return decodeURIComponent(new URL(RENDERER_INDEX_URL).pathname).toLowerCase(); } catch { return ''; }
})();

function isAppDocument(url) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'file:') return false;
    return decodeURIComponent(u.pathname).toLowerCase() === RENDERER_INDEX_PATH;
  } catch {
    return false;
  }
}

// ── oturum izinleri ────────────────────────────────────────────────────────
// Electron'da bir izin isteği için işleyici KURULMAZSA istek GEÇER. Gömülü
// tarayıcı paneli keyfi web sitelerini gezdiği için bu, sayfanın kamera/
// mikrofon/konum/cihaz (USB-HID-serilot) erişimi alması demekti. Kapı KAPALI
// listedir: yalnız aşağıdakiler geçer, geri kalanı reddedilir.
//   • fullscreen                — sayfa tam ekran isteyebilir (video/oyun)
//   • clipboard-sanitized-write — panoya YAZMA (arayüzün "Kopyala" düğmeleri);
//                                 panodan OKUMA hiçbir yerde kullanılmaz, kapalı
//   • pointerLock               — fare kilidi (3B/oyun içerikleri)
const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock']);

function permissionDenied(permission) {
  return !ALLOWED_PERMISSIONS.has(String(permission || ''));
}

// hardenSession — tarayıcı paneli ve uygulamanın kendi penceresi AYNI kuralla
// yapılandırılır; iki ayrı liste tutmak er ya da geç ayrışırdı.
function hardenSession(sess) {
  if (!sess || sess.__remonaHardened) return sess;
  sess.__remonaHardened = true;
  try {
    sess.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(!permissionDenied(permission));
    });
  } catch { /* bu sürümde yoksa sessiz */ }
  try {
    sess.setPermissionCheckHandler((_wc, permission) => !permissionDenied(permission));
  } catch { /* yoksay */ }
  // USB/HID/serilot: cihaz düzeyinde de kapalı (izin isteği hiç doğmasın).
  try { sess.setDevicePermissionHandler(() => false); } catch { /* yoksay */ }
  // Ekran paylaşımı (getDisplayMedia): hiçbir akış kendiliğinden başlamaz.
  try {
    sess.setDisplayMediaRequestHandler((_req, cb) => cb({}), { useSystemPicker: false });
  } catch { /* yoksay */ }
  return sess;
}

// hardenWebContents — uygulama pencereleri için ortak kapılar: yeni pencere
// AÇILMAZ (istek sistem tarayıcısına yönlenir) ve pencere yalnız kendi
// belgesine gezinir. Panel (<webview>) kendi içinde serbest gezinir.
function hardenWebContents(contents) {
  try {
    contents.setWindowOpenHandler(({ url }) => {
      openExternal(url);
      return { action: 'deny' };
    });
  } catch { /* yoksay */ }
  const kind = (() => { try { return contents.getType(); } catch { return ''; } })();
  contents.on('will-navigate', (e, url) => {
    if (kind === 'webview') return;
    if (isAppDocument(url)) return;
    e.preventDefault();
    openExternal(url);
  });
  return contents;
}

// Platform sabiti: macOS'ta pencere kromu, menü ve dock davranışı farklıdır
// (aşağıdaki `installPlatformMenu` ve `createMainWindow` bunu kullanır).
const IS_MAC = process.platform === 'darwin';
const APP_NAME = 'reMona';

// ── Arayüz dili (i18n) — ana süreç tarafı ───────────────────────────────────
// KAYNAK DİL TÜRKÇE, ANA DİL İNGİLİZCE. Menü etiketleri sözlükten geçer;
// sözlükte karşılığı yoksa metin olduğu gibi kalır (geri zinciri motorun içinde:
// seçili dil → İngilizce → kaynak).
//
// Dil TERCİHİ İKİ YERDE durur ve ikisi de gereklidir:
//   • renderer localStorage ('remona.uiLang') → arayüz kendi kendine çevirir
//   • userData/ui-language.json              → menü pencereden ÖNCE kurulabilsin
// Ana süreç renderer'ın localStorage'ını okuyamaz; bu yüzden küçük bir ayna
// dosya tutulur. Tek yazıcı renderer'dır (ui:setLanguage), tek okuyucu açılış.
const UI_LANG_FILE = 'ui-language.json';
const uiLangPath = () => path.join(paths.userDataRoot(), UI_LANG_FILE);

// loadLocale — <kod>.js ve varsa <kod>--<parça>.js dosyalarını motora ekler.
// Dosya adı desenle süzülür: kod doğrudan yola gömülmez (yol kaçışı olmasın).
function loadLocale(code) {
  const dir = path.join(__dirname, 'shared', 'locales');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  const safe = String(code).replace(/[^A-Za-z-]/g, '');
  if (!safe) return;
  const exact = new RegExp('^' + safe.replace(/-/g, '\\-') + '\\.js$');
  const part = new RegExp('^' + safe.replace(/-/g, '\\-') + '--[\\w.-]+\\.js$');
  for (const name of names.sort()) {
    if (!exact.test(name) && !part.test(name)) continue;
    try { i18n.merge(code, require(path.join(dir, name))); }
    catch (e) { appLogLine('i18n', 'sözlük yüklenemedi: ' + name + ' · ' + ((e && e.message) || e)); }
  }
}

function readUiLang() {
  // Açık istek (denetim/CI): REMONA_UI_LANG=tr → arayüz kaynak dilde koşar.
  // Üretimde bu değişken YOKTUR; dil tercihi dosyadan okunur.
  const env = i18n.normLang(process.env.REMONA_UI_LANG || '');
  if (env) return env;
  try {
    const doc = JSON.parse(fs.readFileSync(uiLangPath(), 'utf8'));
    return i18n.normLang(doc && doc.lang) || i18n.DEFAULT_LANG;
  } catch { return i18n.DEFAULT_LANG; }
}

function writeUiLang(code) {
  try {
    fs.mkdirSync(path.dirname(uiLangPath()), { recursive: true });
    // Atomik yazım: yarım dosya bir sonraki açılışta menüyü bozmasın.
    const tmp = uiLangPath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ lang: code, at: new Date().toISOString() }, null, 2));
    fs.renameSync(tmp, uiLangPath());
  } catch (e) {
    appLogLine('i18n', 'dil yazılamadı: ' + ((e && e.message) || e));
  }
}

// applyUiLang — dili uygular, menüyü yeniden kurar, tercihi yazar.
// İngilizce HER ZAMAN yüklenir: geri zincirinin ikinci halkası odur.
function applyUiLang(code) {
  const next = i18n.normLang(code) || i18n.DEFAULT_LANG;
  loadLocale('en');
  if (next !== 'en') loadLocale(next);
  i18n.setLang(next, { persist: false });
  if (IS_MAC) installPlatformMenu();
  writeUiLang(i18n.lang);
  return i18n.lang;
}

// installPlatformMenu — uygulama menüsünü kurar.
//
// Windows/Linux: menü BİLEREK YOK (`setApplicationMenu(null)`). Uygulama
// kendi başlık çubuğunu, menülerini ve kısayollarını taşır; bir menü çubuğu
// ekranı yer ve işi görmez.
//
// macOS: menü ZORUNLUDUR. Bu tuşları MENÜ yakalar, klavyenin renderer'a hiç
// ulaşmaz: ⌘Q (kapat), ⌘W (pencereyi kapat), ⌘C/⌘X/⌘V/⌘A (kes-kopyala-
// yapıştır-tümünü seç) ve sağ tık menüsündeki Kes/Kopyala/Yapıştır satırları.
// Menü yokken metin kutusunda bile kopyala/yapıştır çalışmaz — macOS'ta bu
// tuşların varsayılan işleyicisi menüden gelir, tarayıcıdan değil.
//
// BİLEREK EKLENMEYEN hızlandırıcı: `minimize` (⌘M). Bu uygulamada ⌘M sesli
// dikteyi açar; ⌘P komut paletini, ⌘J terminal panelini, ⌘N yeni sohbeti,
// ⌘K aramayı, ⌘, bağlantıları açar (renderer/app.js). Menü hızlandırıcısı bir
// tuşu yuttüğünde renderer onu bir daha görmez; bu yüzden menüde YALNIZCA
// sistem rolleri vardır, uygulama kısayolu yoktur.
function installPlatformMenu() {
  if (!IS_MAC) {
    Menu.setApplicationMenu(null);
    return;
  }
  const N = APP_NAME;
  // Etiketler sözlükten geçer (kaynak metin Türkçe, ana dil İngilizce). Menü
  // pencereden önce kurulduğu için dil, renderer'ın localStorage'ından değil
  // userData/ui-language.json aynasından okunur (applyUiLang).
  const L = (s, vars) => i18n.t(s, vars);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: N,
      submenu: [
        { role: 'about', label: L('{0} Hakkında', [N]) },
        { type: 'separator' },
        { role: 'services', label: L('Hizmetler') },
        { type: 'separator' },
        { role: 'hide', label: L('{0} Gizle', [N]) },
        { role: 'hideOthers', label: L('Diğerlerini Gizle') },
        { role: 'unhide', label: L('Hepsini Göster') },
        { type: 'separator' },
        { role: 'quit', label: L('{0} Kapat', [N]) },
      ],
    },
    {
      label: L('Düzenle'),
      submenu: [
        { role: 'undo', label: L('Geri Al') },
        { role: 'redo', label: L('Yinele') },
        { type: 'separator' },
        { role: 'cut', label: L('Kes') },
        { role: 'copy', label: L('Kopyala') },
        { role: 'paste', label: L('Yapıştır') },
        { role: 'pasteAndMatchStyle', label: L('Biçimiyle Yapıştır') },
        { role: 'selectAll', label: L('Tümünü Seç') },
      ],
    },
    {
      label: L('Görünüm'),
      submenu: [
        { role: 'resetZoom', label: L('Yakınlaştırmayı Sıfırla') },
        { role: 'zoomIn', label: L('Yakınlaştır') },
        { role: 'zoomOut', label: L('Uzaklaştır') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: L('Tam Ekran') },
      ],
    },
    {
      label: 'Pencere',
      submenu: [
        { role: 'close', label: 'Pencereyi Kapat' },
        { type: 'separator' },
        { role: 'front', label: 'Tüm Pencereleri Öne Getir' },
      ],
    },
  ]));
  // Cmd+I "Hakkında" penceresi ürün adı/sürümü doğru göstersin (macOS'ta
  // varsayılan değer paketlenmemiş kopyada electron adını gösterir).
  try {
    app.setAboutPanelOptions({ applicationName: N, applicationVersion: app.getVersion() });
  } catch { /* desteklenmeyen Electron sürümü */ }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1340,
    height: 880,
    minWidth: 860,
    minHeight: 560,
    show: false,
    title: 'reMona',
    backgroundColor: '#141414',
    titleBarStyle: IS_MAC ? 'hiddenInset' : 'hidden',
    // Pencere düğmeleri için ayrılan şerit YALNIZCA Windows/Linux'ta anlamlıdır
    // (Electron macOS'ta `titleBarOverlay`'ı yok sayar). mac'ta üç renkli düğme
    // sol üstte durur ve uygulamanın kendi başlık çubuğunun altına girer;
    // renderer/mac.css o yere boşluk bırakır.
    ...(IS_MAC ? {} : { titleBarOverlay: { color: '#141414', symbolColor: '#a3a3a3', height: 40 } }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // Ana pencere kum havuzunda çalışır: renderer Node'a erişmez, preload yalnız
      // `electron` çekirdeğini görür. Yüzey tablosu bu yüzden preload.js'e gömülüdür
      // (kaynak: shared/remona-api.js; üretici: tools/build-preload.mjs). Kapı: check:sandboxwindow.
      sandbox: true,
      webviewTag: true, // gömülü tarayıcı paneli
      // Platform rozeti: renderer CSS'i platforma göre dallanır (renderer/mac.css).
      // preload bu argümanı SENKRON okuyup <html data-os> yazar — ağ/IPC turu yok.
      additionalArguments: ['--remona-os=' + process.platform],
      // Dosyayı pencereye sürüklemek uygulamayı o dosyaya gezdirmesin.
      navigateOnDragDrop: false,
      // Üst üste açılan yerel diyalog döngüleri (alert spam) engellenir.
      safeDialogs: true,
    },
  });

  // <webview> sertleştirme: konuk kendi preload'unu/node'unu getiremez; yalnız
  // http(s)/about yüklenir. `file:` BİLEREK kapalıdır: panel yerel dosya
  // gösterebilseydi ajanın OKUMA eylemleri (plan modunda bile serbest) diskteki
  // herhangi bir dosyayı okuyup modele taşıyabilirdi — dosya erişimi kendi
  // kapılarından (read_file / kapılı önizleme) geçmelidir. Profil adı da
  // uygulamanın ürettiği kalıba bağlanır: keyfi bir partition, uygulamanın
  // kendi oturumuna ya da başka bir sohbetin profiline bağlanmak için
  // kullanılamaz.
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
    const src = String(params.src || '');
    if (src && !/^(https?|about):/i.test(src)) event.preventDefault();
    const part = String(params.partition || '');
    if (part && !security.browserPartitionOk(part)) event.preventDefault();
  });

  // <webview> içindeyken (sayfaya odaklıyken) tuş takımı konuk tarafından
  // yutulur: tarayıcı kısayollarını main yakalar ve renderer'a yollar —
  // Ctrl+T/W/L, Ctrl+Tab, Ctrl+1…9 panelde çalışsın.
  mainWindow.webContents.on('did-attach-webview', (_e, guest) => {
    // Konuğun oturumu (kalıcı partition) da izin kapısından geçer: sayfa
    // kamera/mikrofon/konum isteyemez.
    try { hardenSession(guest.session); } catch { /* yoksay */ }
    // Ana çerçeve şema kapısı (ağ katmanı): panel yalnız http(s)/about yükler.
    // `will-attach-webview` yalnız İLK src'yi denetler; eleman sonradan
    // `src = "file://…"` ile sürülebilir. `did-start-navigation` bütün
    // gezinmeleri görür, oturum süzgeci ise isteği AĞDAN keser — dosya okuma
    // yolu böylece hem UI hem ağ katmanında kapalıdır.
    try {
      const sess = guest.session;
      if (sess && !sess.__remonaSchemeGate) {
        sess.__remonaSchemeGate = true;
        sess.webRequest.onBeforeRequest((details, cb) => {
          if (details && details.resourceType === 'mainFrame' && !/^(https?|about):/i.test(String(details.url || ''))) {
            return cb({ cancel: true });
          }
          return cb({});
        });
      }
    } catch { /* süzgeç kurulamazsa will-attach kapısı geçerli */ }
    // target=_blank / window.open: Electron 44'te webview'in 'new-window'
    // olayı YOK; konuk pencere açmaya kalkarsa sessizce hiçbir şey olmuyordu.
    // http(s) panelde YENİ SEKMEDE açılır (kullanıcı panelde kalır); diğer
    // şemalar (mailto: vb.) sistem tarayıcısına verilir. Her durumda pencere
    // açma reddedilir — konuk kendi penceresini doğuramaz.
    guest.setWindowOpenHandler(({ url }) => {
      const u = String(url || '');
      // Konuğun KİMLİĞİ de gider: renderer hangi sohbetin webview'i olduğunu
      // ancak böyle bilir, yeni sekme KAYNAK sohbetin kapsamında açılır
      // (görünen sohbet başkasıysa panel açılmaz/odak çalınmaz — K3).
      if (/^https?:/i.test(u)) {
        sendToRenderer('browserctl:open-url', { url: u, guestId: guest.id });
      }
      else if (/^[a-z][a-z0-9+.-]*:/i.test(u)) openExternal(u);
      return { action: 'deny' };
    });
    guest.on('before-input-event', (event, input) => {
      if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return;
      const key = String(input.key || '').toLowerCase();
      if (!(input.control || input.meta) || input.alt) return;
      let name = '';
      if (!input.shift && key === 't') name = 'new_tab';
      else if (!input.shift && key === 'w') name = 'close_tab';
      else if (!input.shift && key === 'l') name = 'focus_url';
      else if (input.key === 'Tab') name = input.shift ? 'prev_tab' : 'next_tab';
      else if (!input.shift && /^[1-9]$/.test(key)) name = 'tab_' + key;
      if (!name) return;
      event.preventDefault();
      sendToRenderer('browserctl:shortcut', name);
    });
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    // Panel kapanınca bekleyen komut sözleri asılı kalmasın: hepsi hata ile
    // çözülür, ajan "uygulama kapandı" yerine net bir sebep görür.
    for (const [id, done] of browserPending) {
      browserPending.delete(id);
      done({ ok: false, error: 'uygulama penceresi kapandı' });
    }
    mainWindow = null;
  });

  // Dış bağlantılar sistem tarayıcısında açılsın; uygulama içinde gezinme yok.
  // Kapı tek yerde (hardenWebContents) tanımlıdır — burada yalnız bağlanır.
  hardenWebContents(mainWindow.webContents);

  if (process.env.REMONA_DEVTOOLS) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

// ------------------------------------------------------------------ IPC ----

// Ekran görüntüsü: data URL → userData/screenshots/<ts>.png (ajan da kullanır).
function saveScreenshot(dataUrl, name) {
  const m = /^data:image\/png;base64,([\s\S]+)$/.exec(String(dataUrl || ''));
  if (!m) return { ok: false, error: 'geçersiz PNG data URL' };
  const dir = paths.all().screenshots;
  fs.mkdirSync(dir, { recursive: true });
  const clean = String(name || '').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const file = path.join(dir, (clean ? clean + '-' : '') + Date.now() + '.png');
  fs.writeFileSync(file, Buffer.from(m[1], 'base64'));
  const size = fs.statSync(file).size;
  return { ok: true, path: file, size };
}

// PDF çıktısı: renderer webview.printToPDF ile üretir, base64 buraya gelir —
// dosya gömülü tarayıcının indirme klasörüne yazılır (çerez/indirme kapsamıyla
// aynı yer: userData/downloads).
function savePdf(base64, name) {
  const data = String(base64 || '');
  if (!data || !/^[A-Za-z0-9+/=\r\n]+$/.test(data)) return { ok: false, error: 'geçersiz PDF gövdesi' };
  const dir = paths.all().downloads;
  fs.mkdirSync(dir, { recursive: true });
  const clean = String(name || '').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const file = path.join(dir, (clean ? clean + '-' : '') + Date.now() + '.pdf');
  try {
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  return { ok: true, path: file, size: fs.statSync(file).size };
}

// revealInFolder — yalnız uygulamanın kendi çıktı klasörlerindeki dosyalar
// sistemde gösterilir; renderer'dan keyfi yol gelirse reddedilir (kabuk
// açma yüzeyi büyümesin).
function revealInFolder(target) {
  const file = path.resolve(String(target || ''));
  const roots = [paths.all().downloads, paths.all().screenshots].map((d) => path.resolve(d));
  const inside = roots.some((r) => file === r || file.startsWith(r + path.sep));
  if (!inside) return { ok: false, error: 'yalnız indirilenler/ekran görüntüleri klasöründeki dosyalar gösterilebilir' };
  if (!fs.existsSync(file)) return { ok: false, error: 'dosya bulunamadı' };
  shell.showItemInFolder(file);
  return { ok: true, path: file };
}

// isValidMemoryPath — bellek paneli yalnız <herhangi-çalışma-alanı>/.remona/
// memory.md desenini kabul eder; başka hiçbir yol okunup yazılmaz.
function isValidMemoryPath(file) {
  const p = path.parse(String(file || ''));
  return p.base === 'memory.md' && p.dir.endsWith(path.sep + '.remona');
}

// memoryTarget — panelin istediği yol DOĞRULANDIKTAN SONRA kanonik bellek
// dosyasına çözülür: <ws>/.remona/memory.md. Doğrulama geçmeden çalışmaz.
function memoryTarget(asked) {
  return memoryFileFor(path.dirname(path.dirname(asked)));
}

// Hassas dosya (sır taşıyabilir): içerik renderer'a ve telefona TAŞINMAZ.
// Ajan tarafındaki kapı (bkz. providers/agent.js → isSensitivePath) kullanıcı
// onayına düşer; burada onay kanalı YOKTUR, bu yüzden istek doğrudan reddedilir
// — dosya yine erişilebilir kalır (sistem editöründe "Aç").
const SENSITIVE_FILE_ERROR = 'hassas dosya (sır taşıyabilir) — uygulama içinde önizlenmez; sistem editöründe açın';

function registerIpc() {  ipcMain.handle('store:load', () => readStore());
  // ── arayüz dili ──────────────────────────────────────────────────────────
  // Renderer dili kendi DOM'unda ANINDA uygular; buradaki iş native yüzey:
  // macOS menü etiketleri yeniden kurulur ve seçim userData'ya yazılır, böylece
  // bir sonraki açılışta menü doğru dilde doğar (menü pencereden ÖNCE kurulur).
  ipcMain.handle('ui:setLanguage', (_e, code) => ({ ok: true, lang: applyUiLang(code) }));
  ipcMain.handle('ui:language', () => ({ lang: i18n.lang }));
  ipcMain.handle('store:save', async (_e, data) => {
    // Sözleşme HER ZAMAN {ok:true|false}: eskiden başarıda `true`, hatada nesne
    // dönüyordu ve çağıranlar ikisini de yok sayıyordu — disk hatası sessiz
    // kalıyordu.
    //
    // Yazma artık ASENKRON: burada zincir beklenir (bloklama değil — await).
    // Ana iş parçacığı disk yazımı için DURULMAZ; yanıt ancak yazım bitince
    // (ya da hata verince) renderer'a döner, böylece disk hatası sessiz kalmaz.
    try {
      // Birleştirme: aynı depoyu yazan ikinci istemcinin (web arayüzü) sohbetleri
      // geç kalan bir masaüstü yazımıyla silinmesin (bkz. providers/store-merge.js).
      // Birleştirme GERÇEKTEN bir şey kurtardıysa günlüğe yazılır: iki istemcinin
      // aynı anda yazdığı nadir durum görünür olsun, her kayıt günlüğü şişirmesin.
      const disk = readStore();
      // KISMİ KAYIT (`partial`): arayüz akış sırasında YALNIZ DEĞİŞEN sohbeti
      // gönderir — tüm depoyu (49 MB) her kayıtta IPC’ye klonlamak arayüz iş
      // parçacığında ~84 ms’lik kesintisiz takılma demekti ve akış sırasında
      // 5 saniyede bir tekrarlıyordu. Gönderilmeyen sohbetler BELLEKTEKİ
      // hâliyle korunur (kaybolmaz); belge burada yeniden kurulur ve `partial`
      // alanı belgeye YAZILMAZ. `deletedChatIds` bu turda uygulanır.
      let incoming = data;
      if (data && typeof data === 'object' && data.partial === true) {
        const base = disk && typeof disk === 'object' && Array.isArray(disk.chats)
          ? disk : { version: 1, chats: [] };
        const byId = new Map();
        for (const c of base.chats) if (c && c.id) byId.set(String(c.id), c);
        for (const c of (Array.isArray(data.chats) ? data.chats : [])) {
          if (c && c.id) byId.set(String(c.id), c);
        }
        for (const id of (Array.isArray(data.deletedChatIds) ? data.deletedChatIds : [])) {
          byId.delete(String(id));
        }
        incoming = Object.assign({}, base, {
          version: base.version || data.version || 1,
          savedAt: data.savedAt || Date.now(),
          chats: Array.from(byId.values()),
        });
        if (data.config !== undefined) incoming.config = data.config;
        if (data.projects !== undefined) incoming.projects = data.projects;
        // Silme AÇIKÇA geçirilir: mergeStore "gelen belgede olmayan sohbet
        // silinmiş sayılmaz" kuralını uygular (bayat ikinci istemci koruması);
        // `deletedChatIds` bu kapıyı açan TEK alandır. Yazılan belgeye girmez
        // (mergeStore onu çıkarır).
        incoming.deletedChatIds = Array.isArray(data.deletedChatIds) ? data.deletedChatIds : [];
      }
      const merged = mergeStore(disk, incoming);
      const kept = protectedCount(disk, incoming, merged);
      if (kept > 0) appLogLine('store', 'birleştirme: ' + kept + ' sohbet diskten korundu');
      await writeStore(merged);
      // Yazım hatası SESSİZ kalmaz: disk yazımı düşerse arayüz "kaydedilemedi"
      // uyarısını görür (eskiden ok:true dönüyordu ve kayıp fark edilmiyordu).
      if (storeWriteError) return { ok: false, error: storeWriteError };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('store:path', () => storeFile());

  // Uygulama web araması yapılandırması (SearXNG / özel arama ucu — isteğe bağlı).
  // Anahtarların TAM hâli renderer'a SIZMAZ; çağıran yalnız "anahtar var mı"
  // bilgisini alır, anahtarı yalnız ana süreçteki arama modülü okur.
  ipcMain.handle('search:info', () => providerStore.searchInfo());
  ipcMain.handle('search:set', (_e, patch) => {
    try {
      const info = providerStore.setSearch(patch || {});
      return { ok: true, info };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // Görsel üretimi yapılandırması ve anahtarı (anahtar renderer'a sızmaz).
  ipcMain.handle('imagegen:info', () => providerStore.imageGenInfo());
  ipcMain.handle('imagegen:set', (_e, patch) => {
    try {
      const info = providerStore.setImageGen(patch || {});
      appLog.line('imagegen', `görsel üretimi güncellendi: ${info.enabled ? 'açık' : 'kapalı'} · ${info.provider}`);
      return { ok: true, info };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  // D2 — görüntü köprüsü ayarı (varsayılan KAPALI; anahtar sızdırmaz).
  ipcMain.handle('vision:info', () => visionBridgeInfoPayload());
  ipcMain.handle('vision:set', (_e, patch) => {
    try {
      const info = visionBridgeSet(patch || {});
      appLog.line('vision', `görüntü köprüsü güncellendi: ${info.enabled ? 'açık' : 'kapalı'}`);
      return { ok: true, info };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('imagegen:test', async (_e, opts) => {
    try {
      const o = opts && typeof opts === 'object' ? opts : {};
      const stored = providerStore.getImageGen();
      const cfg = {
        ...stored,
        enabled: true,
        provider: o.provider || stored.provider,
        model: o.model !== undefined ? o.model : stored.model,
        baseUrl: o.baseUrl !== undefined ? o.baseUrl : stored.baseUrl,
        size: o.size || stored.size || '512x512',
        apiKey: (typeof o.apiKey === 'string' && o.apiKey.trim()) ? o.apiKey.trim() : stored.apiKey,
      };
      if (cfg.provider === 'mcp') {
        return {
          ok: true,
          display: 'MCP kanalı seçili — bağlı MCP sunucularının görsel araçları (`mcp__...`) kullanılır.',
          output: 'MCP sunucularını Ayarlar → MCP sunucuları sekmesinden yönetebilirsiniz.',
        };
      }
      const prompt = String(o.prompt || 'Minimalist geometric glowing prism icon on dark background, digital art').trim();
      return await imagegen.generateImage({ prompt, size: cfg.size || '512x512' }, cfg, '');
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // Ekler (görsel): dosya yaz / data URL oku / sil.
  ipcMain.handle('attach:save', (_e, dataUrl, name) => saveAttachment(dataUrl, name));
  ipcMain.handle('attach:read', (_e, id) => readAttachment(id));
  ipcMain.handle('attach:delete', (_e, ids) => deleteAttachments(ids));

  // title: çağıran bağlama göre verir (proje klasörü / coder çalışma alanı).
  ipcMain.handle('dialog:pickFolder', async (_e, title) => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: (typeof title === 'string' && title.trim()) ? title.trim() : 'Çalışma alanı seç',
      properties: ['openDirectory', 'createDirectory'],
    });
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
  });

  ipcMain.handle('shell:openExternal', (_e, url) => { openExternal(url); return true; });

  // Pano OKUMA (renderer'da `clipboard-read` izni yok; `execCommand('paste')`
  // da reddediliyor). Sağ tık menüsündeki "Yapıştır" tek yolu budur; metin
  // dışındaki biçimler bilerek düzleştirilmez — hedef alanlar metin kutusu.
  ipcMain.handle('clipboard:readText', () => {
    try { return String(clipboard.readText() || ''); } catch { return ''; }
  });

  // Sohbet dallandırma: saf çekirdek `providers/fork.js`. Renderer yeni kaydı
  // alır ve store'a yazar (sohbetlerin sahibi renderer'dır).
  ipcMain.handle('chat:fork', (_e, chat, opts) => fork.forkRecord(chat, opts || {}));

  // Sohbeti dosya olarak diske yaz ("dışa aktar"): kind 'md' → Markdown
  // filtresi, aksi hâlde JSON. İçerik renderer'da hazırlanır.
  ipcMain.handle('chat:export', async (_e, data, suggestedName, kind) => {
    try {
      const isMd = kind === 'md' || /\.md$/i.test(String(suggestedName || ''));
      const isCsv = kind === 'csv' || /\.csv$/i.test(String(suggestedName || ''));
      const r = await dialog.showSaveDialog(mainWindow, {
        title: isCsv ? 'Kullanım istatistiklerini dışa aktar' : 'Sohbeti dışa aktar',
        defaultPath: String(suggestedName || (isMd ? 'sohbet.md' : isCsv ? 'kullanim.csv' : 'sohbet.json')).replace(/[\\/:*?"<>|]/g, '_'),
        filters: isMd ? [{ name: 'Markdown', extensions: ['md'] }]
          : isCsv ? [{ name: 'CSV', extensions: ['csv'] }]
          : [{ name: 'JSON', extensions: ['json'] }],
      });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      const body = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      fs.writeFileSync(r.filePath, body, 'utf8');
      return { ok: true, path: r.filePath };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // Çıktıyı (Artifact) veya konuşmayı PDF olarak dışa aktar (printToPDF).
  ipcMain.handle('artifact:exportPdf', async (_e, opts) => {
    let pdfWin = null;
    try {
      const o = opts && typeof opts === 'object' ? opts : {};
      const title = String(o.title || 'cikti').replace(/\.(md|html?)$/i, '').replace(/[\\/:*?"<>|]/g, '_');
      const r = await dialog.showSaveDialog(mainWindow, {
        title: 'PDF olarak dışa aktar',
        defaultPath: (title || 'cikti') + '.pdf',
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      pdfWin = new BrowserWindow({
        show: false,
        width: 840,
        height: 1100,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      const docHtml = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>${title}</title>` +
        `<style>body{font-family:system-ui,-apple-system,sans-serif;color:#111827;line-height:1.6;padding:32px;max-width:760px;margin:0 auto}` +
        `pre,code{font-family:ui-monospace,Consolas,monospace;background:#f3f4f6;border-radius:6px}` +
        `pre{padding:12px;overflow-x:auto}code.inline{padding:2px 5px}table{border-collapse:collapse;width:100%;margin:12px 0}` +
        `th,td{border:1px solid #d1d5db;padding:6px 10px;text-align:left}.md-alert{border-left:4px solid #3b82f6;padding:8px 12px;background:#eff6ff;margin:10px 0;border-radius:4px}` +
        `.code-copy,.md-carousel-bar{display:none}</style></head><body>${String(o.html || '')}</body></html>`;
      await pdfWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(docHtml));
      const buf = await pdfWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
      fs.writeFileSync(r.filePath, buf);
      return { ok: true, path: r.filePath, size: buf.length };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    } finally {
      if (pdfWin && !pdfWin.isDestroyed()) {
        try { pdfWin.destroy(); } catch { /* yoksay */ }
      }
    }
  });

  // Masaüstü bildirimi: uzun coder koşuları bitince pencere arka plandaysa
  // renderer buradan haber verir. Yük `chatId` (ve modu) taşırsa bildirime
  // tıklamak pencereyi öne alıp O SOHBETİ açar — bildirim artık gitmek
  // istediğin yeri söyler, yalnız "bitti" demez. Desteği olmayan sistemlerde
  // sessiz döner.
  ipcMain.handle('app:notify', (_e, opts) => {
    try {
      const o = opts || {};
      const ok = showNotification({
        title: String(o.title || 'reMona'),
        body: String(o.body || ''),
        route: {
          chatId: String(o.chatId || '').slice(0, 80),
          screen: o.screen === 'agent' ? 'agent' : 'chat',
          target: String(o.target || '').slice(0, 24),
        },
      });
      return ok ? { ok: true } : { ok: false, error: 'desteklenmiyor' };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle('app:version', () => app.getVersion());

  // ── güncelleme (remona.net yayını) ───────────────────────────────────
  // Renderer yalnız durumu okur ve eylemleri tetikler; ağ erişimi, sha256
  // doğrulaması ve kurulum başlatma ana süreçte kalır. `check` zorlanmış
  // denetimdir (düğme); otomatik denetim 6 saatlik pencereye uyar.
  ipcMain.handle('updater:state', () => updater.state());
  ipcMain.handle('updater:check', () => updater.check({ force: true, reason: 'manual' }));
  ipcMain.handle('updater:download', () => updater.download());
  ipcMain.handle('updater:install', () => updater.install());
  ipcMain.handle('updater:cancel', () => updater.cancel());
  ipcMain.handle('updater:skip', (_e, version) => updater.skip(version));
  ipcMain.handle('updater:auto', (_e, on) => updater.setAuto(on !== false));

  // Kabuk ortamı: sohbet modunda modele sistem mesajı GÖNDERİLMEZ (yalnız
  // geçmiş gider), bu yüzden model hangi kabukta olduğunu bilmez ve terminal
  // çağrılarında cmd/PowerShell ayrımını yanlış yapar. Sözleşme tek üreticiden
  // (agent.js) gelir; renderer da ajan moduyla AYNI metni alır, böylece iki
  // mod birbirinden ayrışamaz. `note` sohbet modunun TAM sistem mesajıdır:
  // sözleşme + "burada yürütme yok, komutu kullanıcı koşar" kuralı + ortam
  // satırı — metni renderer kurmaz, yalnız taşır.
  ipcMain.handle('shell:info', () => ({
    platform: process.platform,
    os: `${process.platform} ${os.release()} ${os.arch()}`,
    contract: shellContract(),
    note: shellChatNote(),
  }));

  // Coder koşusunun sistem istemi (persona + kabuk sözleşmesi + git fotoğrafı).
  // Renderer metni KURMAZ, yalnız taşır: persona dosyası ve git okuması ana
  // süreçte yapılır, yerel ajan koşusuyla aynı kaynaktan gelir.
  ipcMain.handle('agent:system', (_e, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    const workspace = String(o.workspace || '');
    if (!workspace) return '';
    const base = agentSystemPrompt(workspace, {
      provider: o.provider,
      model: o.model,
      baseUrl: o.baseUrl,
      // Video yüzeyi: coder personası yerine video yönetmeni istemi kurulur.
      // `videoContext` açık projeyi taşır (renderer/video.js → app.js köprüsü).
      surface: o.surface,
      videoContext: o.videoContext,
    });
    // B04: izin profili isteğe bağlıdır. Not modeli bilgilendirir; ZORLAYAN
    // katman mod tavanıdır (renderer/CLI koşu isteğini kırpar).
    const profile = permProfiles.validProfile(o.permProfile);
    if (!profile) return base;
    return [base, permProfiles.systemNote(profile)].filter(Boolean).join('\n\n');
  });

  // ── adlandırılmış izin profilleri (B04) ────────────────────────────────
  //
  // TEK IPC kanalı + `action` (preload yüzeyi tavanı 164): surface sayısını
  // dört ayrı yöntemle şişirmemek için `subagents:admin` deseninin aynısı.
  // · state — seçici durumu; profil `store.config.permProfile`ta yaşar
  //   (boş = profil ekseni kapalı, mevcut mod davranışı korunur).
  // · set   — profili yazar (bilinmeyen kimlik reddedilir).
  // · decide — TEK karar fonksiyonu (profil × eylem × kaynak).
  // · clamp  — profil + mod tavanı; renderer koşu öncesi bunu çağırır.
  // CLI aynı fonksiyonları süreç içinde çağırır (çapraz yüzey denkliği).
  const permProfileState = (override) => {
    let current = '';
    try {
      const st = readStore() || {};
      current = permProfiles.validProfile(st.config && st.config.permProfile);
    } catch { current = ''; }
    if (override !== undefined) current = String(override || '');
    return { ok: true, current, profiles: permProfiles.describe() };
  };
  ipcMain.handle('permprofile', (_e, action, payload) => {
    const a = String(action || '');
    const p = payload && typeof payload === 'object' ? payload : {};
    if (a === 'state') return permProfileState();
    if (a === 'set') {
      const raw = String(typeof payload === 'string' ? payload : (p.profile == null ? '' : p.profile)).trim().toLowerCase();
      const next = raw === '' ? '' : permProfiles.validProfile(raw);
      if (raw !== '' && !next) return { ok: false, error: 'bilinmeyen izin profili: ' + raw };
      const st = readStore() || {};
      if (!st.config || typeof st.config !== 'object') st.config = {};
      st.config.permProfile = next;
      writeStore(st);
      // Yanıt BELLEK ÖNBELLEĞİNDEN yeniden okunmaz: yazım asenkron kuyrukta,
      // eski değer dönebilirdi. Az önce doğrulanan değer doğrudan raporlanır.
      return permProfileState(next);
    }
    if (a === 'decide') return permProfiles.ipcDecide(p);
    if (a === 'clamp') return permProfiles.ipcClamp(p);
    return { ok: false, error: 'bilinmeyen izin profili eylemi: ' + a };
  });

  // Bağlam pencereleri paneli: istemcinin gönderdiği parçaların karakter
  // sayımı (sistem istemi + araç şemaları + git fotoğrafı). Panel yüzdeleri
  // buradan beslenir.
  // ── git (üst çubuk dal satırı + yan panel) ──────────────────────────────
  //
  // Git çağrılarının TEK kapısı providers/git.js'tir: kabuk KULLANMAZ (dosya
  // adı enjeksiyonu olmaz), her çağrı zaman aşımlıdır ve dal adı beyaz listeyle
  // doğrulanır. Aşağıdaki uçlar yalnız yönlendirir.
  //
  // SONUÇ SÖZLEŞMESİ: `ok:false` hâlinde `error` makine tarafından okunur
  // ('nodir' · 'nogit' · 'notrepo' · 'dirty' · 'badref' · 'nomsg' · 'sensitive'
  // · 'timeout' · 'exit' · 'fail') ve `message` kullanıcıya gösterilecek
  // metindir. Arayüz `error`'a göre çizim yapar, `message`'ı basar.

  // git:branch — çalışma alanının dalı (üst çubuk klasör kartı). 30 sn
  // önbellekli; depo değilse/git yoksa boş döner. Yazma uçları önbelleği
  // kendileri düşürür (dal değişince satır bayat kalmasın).
  const gitBranchCache = new Map();
  const dropGitBranch = (ws) => { if (ws) gitBranchCache.delete(String(ws)); };
  ipcMain.handle('git:branch', async (_e, dir, force) => {
    const ws = String(dir || '');
    if (!ws) return '';
    // `force:true` önbelleği ATLAR: ajan koşusu bitince çalışma ağacı
    // değişmiş olabilir ve üst çubuktaki dal satırı bayat kalmamalı.
    const hit = force === true ? null : gitBranchCache.get(ws);
    if (hit && Date.now() - hit.at < 30000) return hit.value;
    let value = '';
    try {
      const s = await git.status(ws);
      value = s && s.repo ? String(s.branch || '').slice(0, 60) : '';
    } catch { value = ''; }
    gitBranchCache.set(ws, { at: Date.now(), value });
    return value;
  });

  const gitDir = (dir) => String(dir || '').trim();

  // Hassas dosyaların YAMASI arayüze TAŞINMAZ. `git diff` (tüm ağaç) ve
  // `git show` bir commit'in satırlarını verirken .env/anahtar dosyasının
  // içeriği de gövdede olurdu. Yama bölümleri `diff --git a/… b/…` başlığıyla
  // ayrılır: hassas olan bölümün gövdesi tek bir `--- ` satırıyla değiştirilir
  // (fark çiziminde "meta" satırı olarak görünür, içerik taşınmaz).
  const SENSITIVE_PATCH_NOTE = '--- hassas dosya — içerik arayüze taşınmaz';
  function stripSensitivePatch(text, root) {
    const src = String(text || '');
    if (!src) return { text: src, hidden: 0 };
    const out = [];
    let skip = false;
    let hidden = 0;
    for (const line of src.split('\n')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      if (m) {
        skip = false;
        try { skip = security.isSensitiveAbsolute(path.resolve(root, m[2])); } catch { skip = false; }
        out.push(line);
        if (skip) { hidden += 1; out.push(SENSITIVE_PATCH_NOTE); }
        continue;
      }
      if (skip) continue;
      out.push(line);
    }
    return { text: out.join('\n'), hidden };
  }

  // git:status — panelin ana okuması: dal, uzak iz (ahead/behind), dosyalar
  // (sahne/çalışma kodu ile) ve sayaçlar. Hassas dosyalar listede KALIR (adı
  // sır değil) ama `sensitive:true` işaretlenir; içerikleri git:diff'ten
  // geçemez (aşağıdaki kapı) — file:read ile aynı politika.
  ipcMain.handle('git:status', async (_e, dir) => {
    const ws = gitDir(dir);
    const empty = { ok: false, error: 'nodir', message: 'Çalışma alanı seçilmedi', files: [], counts: { staged: 0, unstaged: 0, untracked: 0 } };
    if (!ws) return empty;
    let res;
    try { res = await git.status(ws); } catch (e) { return { ...empty, error: 'fail', message: String((e && e.message) || e) }; }
    if (res && res.repo && Array.isArray(res.files)) {
      const root = res.root || ws;
      res.files = res.files.map((f) => ({ ...f, sensitive: security.isSensitiveAbsolute(path.join(root, f.path)) }));
    }
    return res;
  });

  // git:diff — tek dosyanın (ya da ağacın) farkı. `staged:true` commit'lenecek
  // olanı verir. HASSAS dosya içeriği renderer'a TAŞINMAZ: .env/anahtar
  // dosyasının farkı istendiğinde ok:false döner, arayüz gerekçeyi basar.
  // AĞAÇ farkında (path istemez) hassas bölümler gövdeden ayıklanır.
  ipcMain.handle('git:diff', async (_e, dir, opts) => {
    const ws = gitDir(dir);
    const o = opts && typeof opts === 'object' ? opts : {};
    if (!ws) return { ok: false, error: 'nodir', message: 'Çalışma alanı seçilmedi', text: '' };
    const rel = String(o.path || '').trim();
    if (rel && security.isSensitiveAbsolute(path.resolve(ws, rel))) {
      return { ok: false, error: 'sensitive', message: SENSITIVE_FILE_ERROR, text: '' };
    }
    try {
      const res = await git.diff(ws, { path: rel, staged: o.staged === true, untracked: o.untracked === true, stat: o.stat === true, ignoreWhitespace: o.ignoreWhitespace === true });
      if (res && res.ok && !rel && res.text) {
        const stripped = stripSensitivePatch(res.text, git.repoRoot(ws) || ws);
        res.text = stripped.text;
        if (stripped.hidden) res.sensitiveHidden = stripped.hidden;
      }
      return res;
    } catch (e) { return { ok: false, error: 'fail', message: String((e && e.message) || e), text: '' }; }
  });

  // git:show — tek commit'in başlığı + yaması. Yama, git:diff ile AYNI
  // hassas-dosya politikasından geçer (içerik taşınmaz).
  ipcMain.handle('git:show', async (_e, dir, sha) => {
    const ws = gitDir(dir);
    if (!ws) return { ok: false, error: 'nodir', message: 'Çalışma alanı seçilmedi', text: '' };
    try {
      const res = await git.commitShow(ws, sha);
      if (res && res.ok && res.text) {
        const stripped = stripSensitivePatch(res.text, res.root || ws);
        res.text = stripped.text;
        if (stripped.hidden) res.sensitiveHidden = stripped.hidden;
      }
      return res;
    } catch (e) { return { ok: false, error: 'fail', message: String((e && e.message) || e), text: '' }; }
  });

  // git:stats — dosya başına eklenen/silinen satır sayısı (sahne + çalışma
  // ağacı). Panel satır rozetlerini ve alt çubuktaki toplamı buradan okur.
  ipcMain.handle('git:stats', async (_e, dir) => {
    const ws = gitDir(dir);
    if (!ws) return { ok: false, error: 'nodir', message: 'Çalışma alanı seçilmedi' };
    try { return await git.stats(ws); } catch (e) { return { ok: false, error: 'fail', message: String((e && e.message) || e) }; }
  });

  ipcMain.handle('git:remoteInfo', async (_e, dir) => {
    const ws = gitDir(dir);
    if (!ws) return { ok: false, error: 'nodir', message: 'Çalışma alanı seçilmedi', remotes: [], default: '' };
    try { return await git.remoteInfo(ws); } catch (e) { return { ok: false, error: 'fail', message: String((e && e.message) || e), remotes: [], default: '' }; }
  });

  ipcMain.handle('git:branches', async (_e, dir) => {
    const ws = gitDir(dir);
    if (!ws) return { ok: false, error: 'nodir', message: 'Çalışma alanı seçilmedi', branches: [] };
    try { return await git.branches(ws); } catch (e) { return { ok: false, error: 'fail', message: String((e && e.message) || e), branches: [] }; }
  });

  ipcMain.handle('git:log', async (_e, dir, n) => {
    const ws = gitDir(dir);
    if (!ws) return { ok: false, error: 'nodir', message: 'Çalışma alanı seçilmedi', commits: [] };
    try { return await git.log(ws, n); } catch (e) { return { ok: false, error: 'fail', message: String((e && e.message) || e), commits: [] }; }
  });

  // Yazma uçları tek desenden geçer: yönlendir → sonucu döndür → başarılıysa
  // dal önbelleğini düşür (durum değişmiş olabilir).
  const gitWrite = (fn) => async (_e, dir, ...rest) => {
    const ws = gitDir(dir);
    if (!ws) return { ok: false, error: 'nodir', message: 'Çalışma alanı seçilmedi' };
    try {
      const res = await fn(ws, ...rest);
      if (res && res.ok) dropGitBranch(ws);
      return res;
    } catch (e) { return { ok: false, error: 'fail', message: String((e && e.message) || e) }; }
  };

  ipcMain.handle('git:stage', gitWrite((ws, paths) => git.stage(ws, paths)));
  ipcMain.handle('git:unstage', gitWrite((ws, paths) => git.unstage(ws, paths)));
  ipcMain.handle('git:commit', gitWrite((ws, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    return git.commit(ws, o.message, { paths: o.paths, amend: o.amend === true });
  }));
  ipcMain.handle('git:switch', gitWrite((ws, name, create) => git.switchBranch(ws, name, { create: create === true })));
  ipcMain.handle('git:init', gitWrite((ws) => git.init(ws)));
  ipcMain.handle('git:discard', gitWrite((ws, paths) => git.discard(ws, paths)));
  ipcMain.handle('git:remoteAdd', gitWrite((ws, url, name) => git.remoteAdd(ws, url, name)));
  ipcMain.handle('git:branchDelete', gitWrite((ws, name, opts) => git.branchDelete(ws, name, opts || {})));
  ipcMain.handle('git:branchRename', gitWrite((ws, from, to) => git.branchRename(ws, from, to)));
  // Ağ uçları: panel parola SORMAZ (GIT_TERMINAL_PROMPT=0); sonuç auth/ağ/
  // uzak-iz ayrımıyla sınıflandırılmış bir mesaj taşır, istek asılı kalmaz.
  ipcMain.handle('git:fetch', gitWrite((ws, remote) => git.fetchRemote(ws, remote)));
  ipcMain.handle('git:pull', gitWrite((ws, opts) => git.pullRemote(ws, opts || {})));
  ipcMain.handle('git:push', gitWrite((ws, opts) => git.pushRemote(ws, opts || {})));
  // Alt ajan yalıtımı (Subagents 2.0): her alt ajan kendi worktree'sinde koşar.
  ipcMain.handle('git:worktreeList', async (_e, dir) => {
    const ws = gitDir(dir);
    if (!ws) return { ok: false, error: 'nodir', worktrees: [] };
    try { return await git.worktreeList(ws); } catch (e) { return { ok: false, error: 'fail', message: String((e && e.message) || e), worktrees: [] }; }
  });
  ipcMain.handle('git:worktreeCreate', gitWrite((ws, name, opts) => git.worktreeCreate(ws, name, opts || {})));
  ipcMain.handle('git:worktreeRemove', gitWrite((ws, name, opts) => git.worktreeRemove(ws, name, opts || {})));

  ipcMain.handle('agent:ctxParts', (_e, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    try { return ctxParts({ ...o, imageGen: o.imageGen !== undefined ? o.imageGen : providerStore.isImageGenReady() }); } catch { return null; }
  });

  // Ajan `panel` eylemi: pencereyi öne getir (kullanıcı sayfayı görsün).
  ipcMain.handle('window:focus', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    try {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } catch { /* yoksay */ }
    return true;
  });

  // Pencere kromu: renderer tema değişiminde natif başlık çubuğu katmanını
  // günceller (renderer/DESIGN.md sözleşmesi: remona.setChrome({color, symbol})).
  // Renkler hex doğrulanır; sabit krom rengi main'de TUTULMAZ, kaynak :root
  // token'larıdır (renderer compute edip gönderir).
  ipcMain.handle('chrome:set', (_e, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    const hex = (v) => (/^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v) : '');
    const color = hex(o.color);
    const symbol = hex(o.symbol);
    if (!color && !symbol) return { ok: false, error: 'geçersiz renk' };
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'pencere yok' };
    try {
      const patch = {};
      if (color) patch.color = color;
      if (symbol) patch.symbolColor = symbol;
      mainWindow.setTitleBarOverlay(patch);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // ── sağlayıcılar ─────────────────────────────────────────────────────
  ipcMain.handle('providers:list', () => ({
    ok: true,
    providers: visibleProviders(providerStore.list()),
    gateway: gateway.info(),
  }));
  ipcMain.handle('providers:catalog', (_e, opts) => {
    // B09 — başlangıç yolu çözümlemesi TEK kaynaktan (providers/catalog.js).
    // Hesap bağlamı İSTEMCİDEN ALINMAZ: jeton durumu ana süreçteki depodan
    // okunur; renderer "bağlı" diyerek kapıyı açamaz.
    const choice = opts && opts.resolveStart;
    if (choice && typeof choice === 'object') {
      const platform = providerStore.listRaw().find((p) => p && p.platform === true) || null;
      const account = platform && platform.oauth
        ? {
          connected: !!(platform.oauth.accessToken || platform.oauth.locked),
          account: platform.oauth.account || '',
        }
        : { connected: false };
      const resolution = resolveStartPath({
        ...choice,
        account,
        existingProviderId: platform ? platform.id : '',
      });
      return { ok: true, resolution };
    }
    return {
      ok: true,
      presets: rendererPresets().map((p) => ({
        id: p.id, label: p.label, hint: p.hint || '', baseUrl: p.baseUrl || '',
        kind: p.kind, keyHint: p.keyHint || '', keyLabel: p.keyLabel || 'API anahtarı',
        keyOptional: p.keyOptional === true, vision: p.vision !== false,
        agent: p.agent === true,
        // Ana sağlayıcı + giriş yeteneği katalogda görünür: kartlar bu bayraklarla
        // gruplanır (reMona Platform başta) ve OAuth rozeti yalnız destekleyene verilir.
        platform: p.platform === true, oauth: p.oauth === true,
        allowAgent: p.allowAgent === true, note: p.note || '',
      })),
    };
  });
  // Her mutasyondan sonra kullanıcı kural katmanı tazelenir: arayüzde kaydedilen
  // bağlam penceresi/girdi biçimleri bir sonraki istekte SUNUCU tarafında da
  // geçerli olsun (aksi halde "görsel yok" diyen model görsel kabul ederdi).
  ipcMain.handle('providers:create', (_e, opts) => {
    const r = providerStore.create(opts || {});
    refreshModelRules();
    return r;
  });
  ipcMain.handle('providers:update', (_e, id, patch) => {
    const r = providerStore.update(id, patch || {});
    refreshModelRules();
    return r;
  });
  ipcMain.handle('providers:remove', (_e, id) => {
    const r = providerStore.remove(id);
    refreshModelRules();
    return r;
  });
  ipcMain.handle('providers:test', async (_e, id) => {
    const p = providerStore.get(id);
    if (!p) return { ok: false, error: 'sağlayıcı bulunamadı' };
    const r = await gateway.testProvider(p);
    providerStore.setLastTest(p.id, r);
    return { ok: r.ok === true, detail: r.detail || '', error: r.error || '' };
  });
  // Tek model sınaması: sağlayıcı sınamasından FARKLI olarak modelin gerçekten
  // yanıt verdiğini ölçer (uca küçük bir sohbet isteği gider). Sonuç modele
  // yazılmaz — bu anlık bir ölçüm, kalıcı bir durum değil.
  ipcMain.handle('providers:testModel', async (_e, id, model) => {
    const p = providerStore.get(id);
    if (!p) return { ok: false, error: 'sağlayıcı bulunamadı' };
    return gateway.testModel(p, model);
  });
  ipcMain.handle('providers:refreshModels', async (_e, id) => {
    const p = providerStore.get(id);
    if (!p) return { ok: false, error: 'sağlayıcı bulunamadı' };
    const r = await gateway.fetchModels(p);
    if (!r.ok) return { ok: false, error: r.error };
    providerStore.setModels(p.id, r.models);
    refreshModelRules();
    return { ok: true, count: r.models.length };
  });
  ipcMain.handle('providers:logTail', () => logTail.slice(-LOG_TAIL_MAX));

  // ── model kuralları (kullanıcı katmanı) ──────────────────────────────
  //
  // Arayüz Ayarlar → Model ayarları → "Kurallar" bölümünden dosyayı okur ve
  // yazar. Dönen durum türetilen/kullanıcı/reddedilen kural sayılarını taşır:
  // sessiz yutma yok, kullanıcı ne yazdığının karşılığını görür.
  ipcMain.handle('modelRules:get', () => {
    const read = modelRulesUser.readRulesFile();
    const st = modelRulesUser.state();
    return {
      ok: true,
      path: read.path,
      exists: !!read.exists,
      rules: read.rules,
      errors: read.errors || [],
      error: read.error || '',
      state: st,
    };
  });
  ipcMain.handle('modelRules:set', (_e, rules) => {
    const saved = modelRulesUser.saveUserFileRules(rules || [], providerStore.list());
    return { ...saved, ok: saved.ok === true };
  });
  ipcMain.handle('modelRules:reload', () => ({ ok: true, state: refreshModelRules() }));

  // ── reMona hesabı (OAuth) ────────────────────────────────────────────
  // Arayüz tarayıcı açar, onayı bekler ve hesabı yalnız ÖZET olarak görür;
  // jetonlar hiç renderer'a gitmez. Akış aşamaları `providers:oauthEvent` ile
  // canlı iletilir ("tarayıcı açılıyor…" → "giriş bekleniyor…" → "jeton alınıyor…").
  ipcMain.handle('providers:oauth:start', async (_e, id) => {
    const r = await oauthClient.start(id, {
      onEvent: (pid, ev) => sendToRenderer('providers:oauthEvent', { id: pid, ...ev }),
    });
    if (r && r.ok) sendToRenderer('providers:refresh', true);
    return r;
  });
  ipcMain.handle('providers:oauth:cancel', (_e, id) => oauthClient.cancel(id));
  ipcMain.handle('providers:oauth:status', (_e, id) => oauthClient.status(id));
  ipcMain.handle('providers:oauth:logout', async (_e, id) => {
    const r = await oauthClient.logout(id);
    if (r && r.ok) sendToRenderer('providers:refresh', true);
    return r;
  });

  // Sağlayıcı paketi dışa/içe aktarım (yedek/taşınabilirlik). Paket ANAHTAR
  // İÇERİR: kaydetme penceresi bunu başlıkta söyler; dosya yazımı ana süreçte
  // yapılır, anahtar renderer'a yine geçmez.
  ipcMain.handle('providers:export', async (_e, suggestedName) => {
    try {
      const r = await dialog.showSaveDialog(mainWindow, {
        title: 'Sağlayıcıları dışa aktar — dosya API anahtarlarını içerir, paylaşmayın',
        defaultPath: String(suggestedName || 'saglayicilar.json').replace(/[\\/:*?"<>|]/g, '_'),
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(r.filePath, JSON.stringify(providerStore.exportBundle(), null, 2), 'utf8');
      appLog.line('providers', 'sağlayıcı paketi dışa aktarıldı: ' + r.filePath);
      return { ok: true, path: r.filePath };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('providers:import', async () => {
    try {
      const r = await dialog.showOpenDialog(mainWindow, {
        title: 'Sağlayıcı paketini içe aktar',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      const body = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
      const res = providerStore.importRecords(body);
      appLog.line('providers', 'sağlayıcı paketi içe aktarıldı: ' + res.added + ' eklendi, ' + res.skipped + ' atlandı');
      sendToRenderer('providers:refresh', true);
      return { ok: true, added: res.added, skipped: res.skipped };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // ── B08: destek paketi ve türevli silme (hedefli IPC) ────────────────
  //
  // Destek paketi: dosya kullanıcının seçtiği yere yazılır; içerik redakte
  // (sırlar maskeli, sohbet/istem yok). Sağlayıcı YEDEĞİ (`providers:export`)
  // bu kanaldan geçmez — o bilinçli anahtar taşıyan yoldur.
  ipcMain.handle('app:supportBundle', async () => {
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const r = await dialog.showSaveDialog(mainWindow, {
        title: i18n.t('Destek paketini kaydet — sırlar maskelenir'),
        defaultPath: `remona-destek-${stamp}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      const info = supportBundle.writeSupportBundle({
        ...supportBundleSnapshot(),
        outPath: r.filePath,
      });
      if (info.ok) appLogLine('support', 'destek paketi yazıldı: ' + info.path + ' (' + info.redactions + ' maskeleme)');
      return info;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // Silme: `kind: 'chat' | 'provider'`. Sohbet silme türevleri de kapsar
  // (koşu defteri, ekler, hatırlama/bellek, arama önbelleği). İdempotenttir.
  ipcMain.handle('app:deleteRecords', async (_e, payload) => {
    try {
      const p = payload && typeof payload === 'object' ? payload : {};
      const kind = String(p.kind || '');
      const id = String(p.id || '');
      if (kind === 'chat') return await deleteChatRecords(id, p.workspace);
      if (kind === 'provider') return deleteProviderRecords(id);
      return { ok: false, error: 'bilinmeyen kayıt türü: ' + kind.slice(0, 20) };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // ── kabuk / yerel dosya yardımcıları ─────────────────────────────────
  // Oturum menüsü (veri klasörü, günlükler), bellek paneli, beceri kataloğu
  // ve dosya önizlemesi ana süreçten okunur; renderer'a yalnız içerik gider.
  // Kabuk "aç": dizinler gezginde açılır, sıradan dosyalar varsayılan
  // uygulamayla. ÇALIŞTIRILABİLİR dosya (exe/bat/cmd/ps1/lnk/reg…) AÇILMAZ:
  // bu yola model çıktısından türeyen bir yol da gelebilir (araç kartı), yani
  // "aç" bir çalıştırma primitifine dönüşmemelidir — onun yerine dosya
  // klasörde gösterilir. Kural tek kaynakta: providers/security.js.
  ipcMain.handle('shell:openPath', (_e, p) => {
    const target = path.resolve(String(p || '').trim());
    if (!target) return { ok: false, error: 'yol boş' };
    let st = null;
    try { st = fs.statSync(target); } catch { st = null; }
    const policy = security.fileOpenAction(target, st ? { isDirectory: st.isDirectory(), mode: st.mode } : {});
    if (policy.action === 'deny') return { ok: false, error: policy.error || 'yol açılamaz' };
    if (policy.action === 'reveal') {
      try { shell.showItemInFolder(target); } catch { return { ok: false, error: 'klasörde gösterilemedi' }; }
      return { ok: true, revealed: true, reason: policy.reason || '' };
    }
    return shell.openPath(target).then((err) => (err ? { ok: false, error: err } : { ok: true }));
  });
  // Yan panel dosya önizlemesi: metin okuma, tavanlı (2 MiB) ve yalnız düz dosya.
  // Çalışma alanı durumu: klasör hâlâ var mı? (kenar çubuğu uyarısı)
  ipcMain.handle('fs:is-directory', (_e, p) => {
    try { return fs.statSync(String(p || '')).isDirectory(); } catch { return false; }
  });

  ipcMain.handle('file:read', async (_e, p) => {
    try {
      const target = path.resolve(String(p || '').trim());
      if (!target) return { ok: false, error: 'yol boş' };
      const st = await fs.promises.stat(target);
      if (!st.isFile()) return { ok: false, error: 'dosya değil' };
      if (security.isSensitiveAbsolute(target)) return { ok: false, error: SENSITIVE_FILE_ERROR };
      if (st.size > 2 * 1024 * 1024) return { ok: false, error: 'dosya 2 MiB sınırını aşıyor' };
      const text = await fs.promises.readFile(target, 'utf8');
      return { ok: true, path: target, name: path.basename(target), text, size: st.size };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('app:paths', () => ({
    userData: paths.all().data,
    logs: paths.all().logs,
    home: app.getPath('home') || os.homedir(),
    // Sır kasası durumu (sır DEĞERİ taşımaz): Ayarlar → Genel, kasa yoksa
    // düz metin geri dönüşü konusunda uyarır.
    secrets: providerStore.secretState(),
  }));

  // Bellek: ajanın `memory` aracının yazdığı <çalışma-alanı>/.remona/memory.md.
  // Yalnız bu ad deseni kabul edilir (renderer keyfi dosya okuyamaz —
  // keyfi okuma için ayrı ve daha sıkı bir kapı gerekir); okuma 2 MiB,
  // yazım 256 KB tavanlı.
  ipcMain.handle('memory:read', (_e, p) => {
    try {
      const asked = path.resolve(String(p || ''));
      if (!isValidMemoryPath(asked)) return { ok: false, error: 'geçersiz bellek yolu' };
      const file = memoryTarget(asked);
      const st = fs.statSync(file);
      const content = fs.readFileSync(file, 'utf8');
      return { ok: true, content: content.slice(0, 2 * 1024 * 1024), size: st.size, truncated: st.size > 2 * 1024 * 1024 };
    } catch (e) {
      return { ok: false, error: (e && e.code) === 'ENOENT' ? 'bellek dosyası yok — ajan henüz not yazmadı' : String((e && e.message) || e) };
    }
  });
  ipcMain.handle('memory:write', (_e, p, content) => {
    try {
      const asked = path.resolve(String(p || ''));
      if (!isValidMemoryPath(asked)) return { ok: false, error: 'geçersiz bellek yolu' };
      const file = memoryTarget(asked);
      const body = String(content == null ? '' : content);
      if (Buffer.byteLength(body) > 256 * 1024) return { ok: false, error: 'bellek çok büyük (sınır 256 KB)' };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body, 'utf8');
      return { ok: true, size: Buffer.byteLength(body) };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // Dosya önizlemesi: araç kartlarından ve metin eklerinden açılır.
  // İkili dosya reddedilir; 512 KB üstü kırpılır.
  ipcMain.handle('fs:preview', (_e, p) => {
    try {
      const file = path.resolve(String(p || ''));
      const st = fs.statSync(file);
      if (!st.isFile()) return { ok: false, error: 'dosya değil: ' + file };
      if (security.isSensitiveAbsolute(file)) return { ok: false, error: SENSITIVE_FILE_ERROR };
      const CAP = 512 * 1024;
      const len = Math.min(st.size, CAP);
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, buf, 0, len, 0); } finally { fs.closeSync(fd); }
      if (buf.subarray(0, Math.min(len, 8192)).includes(0)) return { ok: false, error: 'ikili dosya — metin önizlemesi yok' };
      return { ok: true, path: file, name: path.basename(file), size: st.size, truncated: st.size > CAP, content: buf.toString('utf8') };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // ── MCP sunucuları (Model Context Protocol) ───────────────────────────
  // ── Beceri kitaplığı (SKILL.md talimat paketleri) ────────────────────
  //
  // Salt-okunur: katalog taraması + beceri dosyası okuma. Yükleme/silme yoktur
  // — paketler proje klasörüyle gezer (providers/skills.js). `skills:read`
  // önce beceriyi katalogda yerleştirir, sonra dosyanın KENDİ klasörüne
  // sıkıştırılmış yolunu okur; klasör dışına çıkan yol readSkillFile'da
  // reddedilir (renderera genel dosya erişimi vermemek için).
  ipcMain.handle('skills:list', (_e, workspace) => {
    try {
      const list = skills.loadSkills(String(workspace || '').trim());
      return {
        skills: list.map(({ name, description, source, enabled, whenToUse, argHint, metadata, file }) => ({
          name, description, source,
          // Ek keşif alanları: API sözleşmesi tam kalır (enabled:false katalogda görünmez).
          enabled: enabled !== false,
          ...(whenToUse ? { whenToUse } : {}),
          ...(argHint ? { argHint } : {}),
          ...(metadata ? { metadata } : {}),
          file,
        })),
      };
    } catch (e) {
      return { skills: [], error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('skills:read', (_e, workspace, name, rel) => {
    try {
      const list = skills.loadSkills(String(workspace || '').trim());
      const skill = skills.findSkill(list, String(name || ''));
      if (!skill) return { ok: false, error: 'beceri bulunamadı: ' + String(name || '') };
      return skills.readSkillFile(skill, String(rel || 'SKILL.md'));
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // ── Alt ajan yönetimi (Ayarlar → Subagents) ─────────────────────────────
  // Kullanıcı/çalışma alanı `.remona/agents/*.md` dosyaları; ad ve kapsam
  // doğrulaması providers/subagent-admin.js içindedir. Yerleşik/eklenti
  // profilleri yalnız model geçersiz kılması ve katalog görünümüyle katılır.
  // TEK kanal: preload yüzeyi 150 yöntem tavanında tutulur (yeni bir özellik
  // için altı ayrı metot açmak yerine `action` ile çoklanır). Geçerli eylemler
  // yalnız aşağıdaki listedir; bilinmeyen eylem reddedilir.
  ipcMain.handle('subagents:admin', (_e, action, workspace, payload) => {
    try {
      const ws = String(workspace || '');
      const p = payload && typeof payload === 'object' ? payload : {};
      switch (String(action || '')) {
        case 'list': return subagentAdmin.list(ws, String(p.scope || 'user'));
        case 'create': return subagentAdmin.create(ws, p);
        case 'update': return subagentAdmin.update(ws, p);
        case 'remove': return subagentAdmin.remove(ws, p);
        case 'setEnabled': return subagentAdmin.setEnabled(ws, p);
        case 'setModel': return subagentAdmin.setModel(ws, p);
        default: return { ok: false, error: 'bilinmeyen alt ajan eylemi: ' + String(action || '') };
      }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  //
  // Yapılandırma iki katmanlıdır (uygulama + proje); panel uygulama katmanını
  // yazar, proje katmanı kullanıcı tarafından düzenlenir ve kazanır. Sunucu
  // süreçleri ana süreçte yaşar: renderer yalnız durumu görür ve eylemleri
  // tetikler (bağlan/kopar/sil). `mcp:event` ile durum değişimleri itilir.
  ipcMain.handle('mcp:list', (_e, workspace) => mcp.statusFor(String(workspace || '')));
  ipcMain.handle('mcp:save', (_e, name, spec) => {
    try { return mcp.saveServer(name, spec); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('mcp:remove', (_e, name) => {
    try { return mcp.removeServer(String(name || '')); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('mcp:connect', async (_e, workspace, name) => {
    try {
      await mcp.connect(String(workspace || ''), String(name || ''), { log: mcpLog, force: true });
      return mcp.statusFor(String(workspace || ''));
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('mcp:disconnect', (_e, workspace, name) => {
    mcp.disconnect(String(workspace || ''), String(name || ''));
    return mcp.statusFor(String(workspace || ''));
  });
  // MCP Apps yüzeyi: `ui://` kaynağını okuyup sandbox'lı yüzeye çevirir.
  //
  // HTML ve politika ANA SÜREÇTE üretilir (providers/mcpapps.js): sandbox
  // niteliği, CSP başlığı ve izin kararı renderer'ın insafına bırakılmaz.
  // `approvedPermissions` yalnız yerel kullanıcı onayından gelir; sunucudan
  // gelen bir izin isteği asla kendiliğinden onaylanmaz (buildSurface zaten
  // onaylanmayanı `allow` niteliğine yazmaz).
  ipcMain.handle('mcp:app', async (_e, workspace, server, uri, opts) => {
    try {
      const o = (opts && typeof opts === 'object') ? opts : {};
      const res = await mcp.readApp(String(workspace || ''), String(server || ''), String(uri || ''), {
        descriptor: o.descriptor,
        approvedPermissions: Array.isArray(o.approvedPermissions) ? o.approvedPermissions.map(String) : [],
      });
      return res;
    } catch (e) {
      return { ok: false, reason: String((e && e.message) || e) };
    }
  });

  // ── eklentiler (çalışma alanı .remona/plugins/*.js) ──────────────────────
  //
  // Eklenti listesi/yolu OKUMA işlemidir; `plugins:createSample` yalnız
  // YOKSAN bir örnek şablon yazar (mevcut dosyanın üzerine yazılmaz). Eklenti
  // kodu ana süreçte koşan koddur ve projenin güven düzeyini paylaşır
  // (MCP'nin stdio sunucusuyla aynı gerekçe): kullanıcı bunu çalışma alanına
  // kendi elleriyle koyar. Uzaktan bir "indir/kur" yolu YOKTUR — bu yüzden
  // kimlik doğrulamalı bir mağaza servisi de yoktur.
  // Paletin "Dosyalar" bölümü: SALT OKUMA, bütçeli dizin listesi.
  // İçerik okunmaz; hassas dosyalar ve sembolik bağlar providers/workspace-files.js
  // içinde elenir. Hata yutulmaz — renderer bölümü "liste alınamadı" gösterir.
  ipcMain.handle('workspace:files', (_e, workspace, opts) => {
    try {
      return require('./providers/workspace-files').listWorkspaceFiles(String(workspace || ''), {
        limit: Number(opts && opts.limit) || undefined,
        depth: Number(opts && opts.depth) || undefined,
      });
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), files: [], truncated: false };
    }
  });

  // ── çalışma tezgâhı: dosya ağacı (salt-okunur) ───────────────────────────
  //
  // `tree:list` — "Çalışma" sekmesinin Dosyalar görünümü. Yol çözümü, kök
  // içinde kalma, sembolik bağ reddi ve bütçeler (derinlik 1–4 · dizin başına
  // 500 · toplam 4000) providers/workspace-tree.js'tedir; bu uç yalnız
  // yönlendirir. Git renk etiketi MEVCUT tek git okumasından (`git.status`)
  // gelir — ikinci bir `git status` hattı doğmaz. Renk verisi 2,5 sn önbelleğe
  // alınır: ağaçta her dizin açılışı ayrı süreç doğurmasın.
  //
  // HATA FAIL-OPEN: {ok:false, error, message, entries:[], …} döner; istisna
  // renderer'a sızmaz ve uygulama çökmez.
  const treeGitCache = new Map(); // ws → { at, files }
  const TREE_GIT_TTL_MS = 2500;
  ipcMain.handle('tree:list', async (_e, workspace, relPath, opts) => {
    const empty = { ok: false, error: 'fail', message: '', path: '', entries: [], truncated: false, warnings: [] };
    try {
      const o = (opts && typeof opts === 'object') ? opts : {};
      const ws = String(workspace || '').trim();
      let gitFiles = [];
      if (ws && o.git !== false) {
        const hit = treeGitCache.get(ws);
        if (hit && Date.now() - hit.at < TREE_GIT_TTL_MS) {
          gitFiles = hit.files;
        } else {
          try {
            const st = await git.status(ws);
            if (st && Array.isArray(st.files)) gitFiles = st.files;
            treeGitCache.set(ws, { at: Date.now(), files: gitFiles });
            if (treeGitCache.size > 8) {
              const first = treeGitCache.keys().next();
              if (!first.done) treeGitCache.delete(first.value);
            }
          } catch { gitFiles = []; }
        }
      }
      return require('./providers/workspace-tree').listTree(ws, String(relPath || ''), {
        depth: o.depth,
        showHidden: o.showHidden === true,
        git: gitFiles,
      });
    } catch (e) {
      return { ...empty, message: String((e && e.message) || e), warnings: [String((e && e.message) || e)] };
    }
  });

  // ── çalışma tezgâhı: görev panosu (salt-okur) ───────────────────────────
  //
  // `team:state` — "Çalışma → Görevler" alt görünümü. Panonun TEK sahibi
  // providers/team-board.js'tir (D1); bu uç YALNIZ okur: `list()` aktif +
  // bitmiş görevleri ve write-scope çakışma uyarılarını, `limits()` tavanları
  // verir. Görev YAZMA (claim/complete/edit/assign) model araçlarının
  // yetkisindedir — panelden yazma yolu YOKTUR.
  //
  // Pano örneği ÇALIŞMA ALANI BAŞINA önbelleğe alınır: createBoard yalnız yol
  // yapılandırması tutar, veri her `list/state` çağrısında günlükten replay
  // edilir — ajan yazdıktan sonra panel taze veriyi görür (bayat örnek riski
  // yok). Bozuk günlük satırı atlanır ve uygulama günlüğüne yazılır.
  //
  // HATA FAIL-OPEN: {ok:false, tasks:[], warnings:[], limits:null} döner;
  // uygulama çökmez, panel gerekçeyi basar.
  const teamBoards = new Map(); // ws → board (yalnız yol yapılandırması taşır)
  ipcMain.handle('team:state', (_e, workspace) => {
    const emptyState = { ok: false, error: 'fail', message: '', workspace: '', tasks: [], warnings: [], limits: null };
    try {
      const ws = String(workspace || '').trim();
      if (!ws) return { ...emptyState, error: 'nows', message: 'Çalışma alanı seçilmedi' };
      let board = teamBoards.get(ws);
      if (!board) {
        board = require('./providers/team-board').createBoard(ws, {
          log: (m) => { try { appLogLine('team', String(m)); } catch { /* log yazılamadı */ } },
        });
        teamBoards.set(ws, board);
        if (teamBoards.size > 8) {
          const first = teamBoards.keys().next();
          if (!first.done) teamBoards.delete(first.value);
        }
      }
      const listed = board.list({ includeCompleted: true });
      return {
        ok: true,
        workspace: ws,
        tasks: Array.isArray(listed.tasks) ? listed.tasks : [],
        warnings: Array.isArray(listed.warnings) ? listed.warnings : [],
        limits: board.limits(),
      };
    } catch (e) {
      // TeamBoardError.code (TEAM_TASK_*) taşınır: panel makine okunur kodu saklar.
      return {
        ...emptyState,
        error: String((e && e.code) || 'fail'),
        message: String((e && e.message) || e),
      };
    }
  });

  ipcMain.handle('plugins:list', (_e, workspace) => {
    const ws = String(workspace || '');
    try {
      const r = plugins.loadPlugins(ws, { log: (m) => appLogLine('plugins', String(m)) });
      return {
        ok: true,
        dir: plugins.PLUGIN_DIR,
        plugins: r.plugins.map((p) => ({
          name: p.name,
          file: p.file,
          tools: p.schemas.map((s) => ({ name: s.name, description: s.description })),
          prompt: p.prompt === true,
        })),
        errors: r.errors || [],
      };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), plugins: [], errors: [] };
    }
  });
  ipcMain.handle('plugins:dir', (_e, workspace) => {
    const ws = String(workspace || '').trim();
    if (!ws) return { ok: false, error: 'çalışma alanı yok' };
    try {
      const dir = path.join(ws, plugins.PLUGIN_DIR);
      try { fs.mkdirSync(dir, { recursive: true }); } catch { /* yazılamıyorsa yine yol döner */ }
      return { ok: true, dir };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('plugins:createSample', (_e, workspace) => {
    const ws = String(workspace || '');
    try {
      const dir = path.join(ws, plugins.PLUGIN_DIR);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'ornek.js');
      if (fs.existsSync(file)) {
        return { ok: true, exists: true, file, name: path.basename(file, '.js') };
      }
      const sample = [
        '// reMona eklenti örneği — kendi kodunuzun üzerine yazın.',
        '// Araçlar coder koşusunda modelin çağırdığı işlevlerdir (plan modunda sunulmaz).',
        'module.exports = {',
        "  name: 'ornek',",
        '  tools: [{',
        "    name: 'ornek_sec',",
        "    description: 'Örnek arac: verilen metnin uzunluğunu döner.',",
        "    parameters: { type: 'object', properties: { metin: { type: 'string' } } },",
        '    execute: async (args) => `uzunluk: ${String((args && args.metin) || \'\').length}`,',
        '  }],',
        '};',
        '',
      ].join('\n');
      fs.writeFileSync(file, sample, 'utf8');
      appLogLine('plugins', `örnek eklenti oluşturuldu: ${file}`);
      return { ok: true, exists: false, file, name: 'ornek' };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // ── pazar (marketplace.json katalogları; providers/market.js) ───────────
  // Kurulum ÇALIŞMA ALANINA KOD ekler (plugins.js ana süreçte yükler): uzak
  // kaynağın güveni kullanıcıdadır — onay arayüzdedir (üç haneli akış), burada
  // gizli bir otomatik kurulum yoktur. Başlatma sırasında AĞ ÇAĞRILMAZ; yalnız
  // kullanıcı Mağaza'yı açtığında/eklediği kaynak tazelendiğinde okunur.
  ipcMain.handle('market:browse', async (_e, workspace) => {
    try {
      const r = await market.browse(String(workspace || ''), { log: (m) => appLogLine('market', String(m)) });
      return { ok: true, ...r };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e), sources: [], entries: [] };
    }
  });
  ipcMain.handle('market:sources', (_e, workspace, opts = {}) => {
    try {
      return market.sourcesChange(String(workspace || ''), {
        add: String((opts && opts.add) || '').trim(),
        removeSid: String((opts && opts.removeSid) || '').trim(),
      });
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('market:install', async (_e, workspace, entryName, sourceId) => {
    try {
      const r = await market.installPlugin(String(workspace || ''), String(sourceId || ''), String(entryName || ''));
      appLogLine('market', `eklenti kuruldu: ${r.key} (${r.kind})`);
      return r;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('market:uninstall', (_e, workspace, key) => {
    try {
      const r = market.uninstallPlugin(String(workspace || ''), String(key || ''));
      appLogLine('market', `eklenti kaldırıldı: ${r.key}`);
      return r;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('market:enabled', (_e, workspace, key, enabled) => {
    try {
      const r = market.setEnabled(String(workspace || ''), String(key || ''), enabled === true);
      appLogLine('market', `eklenti ${r.enabled ? 'etkin' : 'pasif'}: ${r.key}`);
      return r;
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  // Geçiş ucu: kurulum seti kaldırıldı; Phase 3B kontrat temizliğine dek boş yanıt döner.
  ipcMain.handle('seed:list', () => ({ ok: true, count: 0, packages: [] }));
  ipcMain.handle('seed:setEnabled', () => ({ ok: false, error: 'removed' }));

  mcp.onEvent((ev) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      try { mainWindow.webContents.send('mcp:event', ev); } catch { /* pencere yok */ }
      // Uzak arayüzler de MCP panelini canlı görsün (sendToRenderer ile aynı kapı).
      if (remoteBridge && REMOTE_FANOUT.has('mcp:event')) {
        try { remoteBridge.pushEvent('mcp:event', ev); } catch { /* köprü kapalı */ }
      }
    }
  });

  // ── açılış (boot) dizisi ─────────────────────────────────────────────
  ipcMain.handle('boot:state', () => bootSnapshot());
  ipcMain.handle('boot:skip', () => {
    if (!bootState.done) {
      bootState.skipped = true;
      bootSend();
    }
    return bootSnapshot();
  });

  // ── bilgisayar kullanımı (masaüstü denetimi) ─────────────────────────────
  // Ayar renderer'da tutulur (Ayarlar → Genel); ana süreç yalnız bayrağı ve
  // platform desteğini bildirir. Kapatıldığında yardımcı süreç de kapanır:
  // kullanılmayan bir masaüstü denetleyicisi açıkta kalmasın.
  ipcMain.handle('computer:state', () => computerStatePayload());
  ipcMain.handle('computer:status', () => computerStatePayload());
  ipcMain.handle('computer:setEnabled', (_e, value) => {
    const on = value === true;
    // Yeniden açmak, varsa "kullanıcı durdurdu" damgasını da kaldırır.
    // Aksi hâlde kullanıcı anahtarı açık görürken araç yine reddediyordu.
    if (on) computerDesk.resume();
    computerEnabled = on;
    if (!on) computerDesk.stop();
    appLogLine('computer', on ? 'bilgisayar kullanımı açıldı' : 'bilgisayar kullanımı kapatıldı');
    sendToRenderer('computer:state', computerStatePayload());
    return computerStatePayload();
  });
  // panic - kullanıcı denetimi geri aldı. İKİ şey birden olur: yardımcı
  // süreç ölür (kuyruktaki eylemler düşer) ve `revoked` damgası basılır,
  // yani AJANIN ELİNDEKİ koşu bir sonraki eylemde net sebeple reddedilir.
  // Ayar bayrağı da kapanır: bir sonraki mesajda denetim kendiliğinden geri
  // gelmesin — geri almak yine kullanıcının işidir.
  ipcMain.handle('computer:panic', (_e, why) => {
    computerEnabled = false;
    computerDesk.panic(why);
    appLogLine('computer', 'kullanıcı bilgisayar denetimini geri aldı');
    sendToRenderer('computer:state', computerStatePayload());
    return computerStatePayload();
  });
  // preview - kullanıcının kendi ekranını küçültülmüş görmesi. Yakalama
  // ana süreçte yapılır (4K ekranda IPC taşıması böyle makul kalır) ve kısa
  // bir soğuma ile sınırlandırılır: panel sürekli tıklatılsa bile yardımcı
  // süreç boğulmaz.
  ipcMain.handle('computer:preview', async (_e, opts) => {
    if (!computerDesk.supported) {
      return { ok: false, error: 'bu platformda masaüstü denetimi yok' };
    }
    const o = opts && typeof opts === 'object' ? opts : {};
    const now = Date.now();
    if (o.force !== true && now - computerPreviewAt < 1200) {
      return { ok: false, error: 'önizleme biraz önce alındı' };
    }
    computerPreviewAt = now;
    try {
      const shot = await computerDesk.capture({ format: 'jpeg', quality: 45 });
      const img = nativeImage.createFromBuffer(shot.data);
      const w = Math.min(Number(o.width) || 900, img.getSize().width);
      const small = img.getSize().width > w ? img.resize({ width: w }) : img;
      const size = small.getSize();
      // GEOMETRİ ZORUNLU: renderer kare üzerine "ajan nereye dokundu" işaretini
      // ancak görüntü pikseli ile fiziksel ekran pikseli arasındaki dönüşümü
      // bilirse çizebilir. Bu yüzden yakalanan BÖLGE, ölçek ve monitör listesi
      // kareyle birlikte döner; yoksa panelin işaret katmanı tahmin yürütürdü.
      const region = shot.region
        || { x: 0, y: 0, width: shot.width, height: shot.height };
      const imageWidth = size.width;
      const imageHeight = size.height;
      return {
        ok: true,
        dataUrl: small.toDataURL(),
        // Fiziksel yakalama boyutu (bugüne kadarki anlam korunur).
        width: shot.width,
        height: shot.height,
        // Görüntü pikseli (dataUrl'in gerçek boyutu) ve fiziksel→görüntü oranı.
        imageWidth,
        imageHeight,
        region,
        scale: region.width > 0 ? imageWidth / region.width : 1,
        virtualScreen: shot.screen
          ? { x: shot.screen.x, y: shot.screen.y, width: shot.screen.width, height: shot.screen.height }
          : null,
        monitors: (shot.screen && Array.isArray(shot.screen.monitors)) ? shot.screen.monitors : [],
        cursor: shot.cursor || null,
        at: Date.now(),
      };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  // ── gömülü tarayıcı paneli ────────────────────────────────────────────
  // Panel komutu renderer'da çalışır; renderer'dan main'e gelen bu çağrı
  // AJANIN KULLANDIGI YOLun aynısıdır (aynı kuyruk, aynı zaman aşımı).
  ipcMain.handle('browser:cmd', (_e, cmd, params) => browserCall(cmd, params, { timeoutMs: 30000 }));
  ipcMain.handle('browser:saveShot', (_e, dataUrl, name) => saveScreenshot(dataUrl, name));
  ipcMain.handle('browser:savePdf', (_e, base64, name) => savePdf(base64, name));
  ipcMain.handle('browser:reveal', (_e, target) => revealInFolder(target));
  ipcMain.handle('browser:shotsDir', () => paths.all().screenshots);
  ipcMain.handle('browser:downloadsDir', () => paths.all().downloads);
  // D14 — panelden seçilen öğe göreve çevrilirken kayıt ana süreçte doğrulanır
  // ve çalışma alanına yazılır. Çalışma alanı renderer'dan GELMEZ: sohbetin
  // store kaydından çözülür; model/renderer keyfi yol seçemez.
  ipcMain.handle('elementTask:save', (_e, payload) => {
    const d = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
    if (!d) return { ok: false, error: 'görev verisi yok' };
    let workspace = '';
    try {
      const st = readStore();
      const chatId = String(d.chatId || '').trim();
      const chat = (Array.isArray(st.chats) ? st.chats : []).find((c) => c && String(c.id) === chatId);
      workspace = String((chat && chat.workspace) || (st.config && st.config.workspace) || '');
    } catch { workspace = ''; }
    if (!workspace) return { ok: false, error: 'çalışma alanı bulunamadı' };
    const built = elementTask.buildTask(d);
    if (!built || built.ok !== true || built.status !== 'complete') {
      return { ok: false, error: 'görev kaydı için alanlar eksik', reasons: (built && built.reasons) || [] };
    }
    const saved = elementTask.saveTask(built, { workspace });
    if (!saved || saved.ok !== true) {
      return { ok: false, error: (saved && saved.error) || 'kayıt başarısız' };
    }
    return { ok: true, taskId: saved.record.taskId, path: saved.path, ref: saved.ref };
  });
  // Tarayıcı gözlemi: renderer kapsam kurulurken 'ensure' der, sonra ağ/
  // çerez/indirme listelerini çeker. Kapsam anahtarı partition adıdır.
  ipcMain.handle('browser:observe', async (_e, req) => {
    const r = req && typeof req === 'object' ? req : {};
    const name = String(r.partition || '');
    if (!security.browserPartitionOk(name)) {
      return { ok: false, error: 'geçersiz tarayıcı profili: ' + name.slice(0, 80) };
    }
    let sess;
    try { sess = session.fromPartition(name); } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
    const kind = String(r.kind || 'ensure');
    try {
      if (kind === 'ensure') { observeAttach(name); return { ok: true, partition: name }; }
      if (kind === 'network') return { ok: true, ...browserObserve.network(name, r) };
      if (kind === 'downloads') return { ok: true, ...browserObserve.downloads(name, r) };
      if (kind === 'cookies') return { ok: true, ...(await browserObserve.cookies(sess, name, r)) };
      if (kind === 'clear') return { ok: true, ...(await browserObserve.clearStorage(sess, name, r.what)) };
      if (kind === 'reset') return { ok: true, ...browserObserve.reset(name, r.what) };
      if (kind === 'forget') { browserObserve.dropSlot(name); return { ok: true, partition: name }; }
      return { ok: false, error: 'bilinmeyen gözlem türü: ' + kind };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  // Sohbet silinince o sohbetin tarayıcı sandbox'ı da gider: partition'a özel
  // çerezler/oturum verisi temizlenir. Yalnız uygulamanın ürettiği adlar
  // kabul edilir (renderer'dan keyfi partition adı gelmesin).
  ipcMain.handle('browser:purge', async (_e, partition) => {
    const name = String(partition || '');
    if (!security.browserPartitionOk(name)) {
      return { ok: false, error: 'geçersiz tarayıcı profili: ' + name.slice(0, 80) };
    }
    try {
      await session.fromPartition(name).clearStorageData();
      return { ok: true, partition: name };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('browser:mcpBridgeStatus', () => browserMcpBridge.status());
  ipcMain.handle('browser:mcpBridgeConnect', () => { browserMcpBridge.connect(); return browserMcpBridge.status(); });
  ipcMain.handle('browser:mcpBridgeDisconnect', () => { browserMcpBridge.stop(); return browserMcpBridge.status(); });

  // ------------------------------------------------- terminal süreç takibi ----
  //
  // Uzun süren/süresiz komutlar (geliştirme sunucusu, test koşucusu, izleme
  // aracı) renderer'da tek seferlik bash çağrısı olarak çalışır ve biter.
  // Buradaki izleyici süreci ANA SÜREÇTE yaşatır, çıktıyı halka arabellekte
  // tutar ve kullanıcı tanımladığı bir kural tuttuğunda bağlı sohbetlere
  // olay yayar — renderer olayı alıp sohbeti kaldığı yerden sürdürür.
  //
  // Süreç Electron kapanırken de öldürülür: kullanıcı uygulamayı kapatmadan
  // arka planda takip etmek istiyorsa renderer kapatıp yeniden açabilir, ama
  // uygulama tamamen kapanınca izlenen süreç de kapanmalıdır (sızıntı).
  const procWatcher = createWatcher({
    dir: paths.all().data,
    log: (m) => appLog.line('procwatch', m),
    onEvent: (ev) => sendToRenderer('procwatch:event', ev),
  });
  procWatcher.load();

  // Bellek örnekleme: yalnız anlamlı değişimde ya da 5 dakikalık kalp atışında tek satır yazar.
  const memSampler = memsample.start({ log: (line) => appLog.line('memory', line) });

  // ---------------------------------------------------- tümleşik terminal ----
  //
  // Sohbet ekranının altındaki terminal (üst çubuk → terminal düğmesi):
  // her sohbetin KENDİ kalıcı kabuğu vardır, proje klasöründe açılır ve
  // sohbet değişince o sohbetin kabuğu görünür (öteki arka planda yaşar).
  // Süreç ana süreçte durur: panel kapanıp açılsa ya da renderer yenilense
  // de kabuk, cwd'si ve ortamı kaybolmaz; çıktı halka arabellekten replay
  // edilir. Oturum sahibi renderer'dır (aç/kapat/yeniden başlat), ama
  // sohbet silinince oturum da kapanır — sızıntı bırakılmaz.
  const terminals = createTerminals({
    log: (m) => appLog.line('terminal', m),
    onData: (ev) => sendToRenderer('term:data', ev),
    onExit: (ev) => sendToRenderer('term:exit', ev),
  });

  // Ajan arka plan komutları (`shell background:true`). Süreç
  // ajan koşusundan bağımsız yaşar; bitince hem modele (koşu sürerken tur
  // başında) hem de kullanıcıya (her zaman, ekranda kart) bildirilir.
  backgrounds = createBackgrounds({
    log: (m) => appLog.line('background', m),
    onDone: (job) => sendToRenderer('background:done', job),
  });
  ipcMain.handle('background:list', () => backgrounds.list());
  ipcMain.handle('background:read', (_e, id, n) => backgrounds.read(String(id || ''), n));
  ipcMain.handle('background:kill', (_e, id) => backgrounds.kill(String(id || '')));

  // ── video yüzeyi (Remotion) ──────────────────────────────────────────────
  // Servis ÇALIŞMA ALANI BAŞINA bir örnek: kuyruk, iş kimlikleri ve panel
  // portu süreçte yaşar; başka projeye geçilince ayrı defter açılır (aksi hâlde
  // A projesinin çıktısı B projesinin listesinde görünürdü).
  //
  // Render'ın kendisi BURADA koşmaz: `providers/video/worker-host.js` işi
  // utilityProcess'e devreder. 4K bir render ana süreçte koşsaydı pencere
  // dakikalarca donar, iptal düğmesi de çalışmazdı.
  const videoSurfaces = new Map();
  function videoFor(workspace) {
    const ws = String(workspace || '').trim();
    if (!ws) throw new Error('workspace gerekli');
    const key = path.resolve(ws);
    const known = videoSurfaces.get(key);
    if (known) return known;
    const svc = videoSurface.createVideoService({
      workspaceRoot: key,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      repoRoot: __dirname,
      dataOpts: { userData: app.getPath('userData') },
      onEvent: (ev) => {
        if (!ev || !ev.type) return;
        const channel =
          ev.type === 'progress' ? 'video:progress'
            : ev.type === 'done' ? 'video:done'
              : ev.type === 'error' ? 'video:error'
                : ev.type === 'cancelled' ? 'video:cancelled'
                  : 'video:log';
        sendToRenderer(channel, ev);
      },
    });
    videoSurfaces.set(key, svc);
    return svc;
  }
  // Ajan kanalı bu referansı kullanır (yukarıda tanımlı, tembel).
  videoForRef = videoFor;

  ipcMain.handle('video:info', (_e, workspace) => videoFor(workspace).info());
  ipcMain.handle('video:projects', (_e, workspace) => videoFor(workspace).projects());
  ipcMain.handle('video:projectRead', (_e, workspace, id) =>
    videoFor(workspace).readProject(String(id || '')));
  ipcMain.handle('video:projectSave', (_e, workspace, id, project) =>
    videoFor(workspace).saveProject(String(id || ''), project));
  ipcMain.handle('video:projectDelete', (_e, workspace, id) =>
    videoFor(workspace).deleteProject(String(id || '')));
  ipcMain.handle('video:validate', (_e, workspace, project) =>
    videoFor(workspace).validate(project));
  // Panel: `player-dist` derlemesini 127.0.0.1'de servis eder ve URL döndürür.
  // `stop` yalnız bu sunucuyu kapatır; render kuyruğuna dokunmaz.
  ipcMain.handle('video:panel', (_e, workspace, action) => {
    const svc = videoFor(workspace);
    const a = String(action || 'start');
    if (a === 'stop') return svc.panelStop();
    if (a === 'status') return svc.panelStatus();
    return svc.panelStart();
  });
  // Yazma yapan yöntemler: istek gövdesi `{ projectId, project, codec, scale,
  // stillFrame }`. Çıktı yolunu ÇAĞIRAN seçmez — servis üretir (yol gözetimi).
  ipcMain.handle('video:render', (_e, workspace, req) =>
    videoFor(workspace).enqueue(Object.assign({}, req, { kind: 'render' })));
  ipcMain.handle('video:stills', (_e, workspace, req) =>
    videoFor(workspace).enqueue(Object.assign({}, req, { kind: 'still' })));
  ipcMain.handle('video:cancel', (_e, workspace, jobId) =>
    videoFor(workspace).cancel(String(jobId || '')));
  ipcMain.handle('video:jobs', (_e, workspace) => {
    const svc = videoFor(workspace);
    return { jobs: svc.jobs(), active: svc.active() };
  });
  // Explorer'da aç: yalnız servisin ÜRETTİĞİ dosyalar. Model bir yol uydurup
  // `C:\Windows\System32` klasörünü açtıramaz.
  ipcMain.handle('video:reveal', (_e, workspace, target) => {
    const svc = videoFor(workspace);
    const allowed = new Set(svc.jobs().map((j) => j.outFile).filter(Boolean));
    const p = String(target || '');
    if (!allowed.has(p)) return { ok: false, error: 'bilinmeyen çıktı' };
    shell.showItemInFolder(p);
    return { ok: true };
  });

  // Ajanlar arası koordinasyon defteri (bkz. providers/collab.js): aynı anda
  // koşan ajanların paylaştığı talep defteri. Süreç başına BİR örnek; defter
  // çalışma alanı başınadır (<ws>/.remona/collab) ve AYRI uygulama pencereleri de
  // aynı dosyaları okuyup yazar — iki pencere aynı projede çakışmaz.
  agentCollab = createCollab({ log: (m) => appLog.line('collab', m) });
  // "Ajanlar" paneli defteri buradan okur: kim canlı, hangi yolu tutuyor.
  // Çalışma alanı verilmezse boş defter döner (panel boş durum gösterir).
  ipcMain.handle('collab:state', (_e, workspace) => {
    const ws = String(workspace || '').trim();
    if (!ws) return { workspace: '', agents: [], updatedAt: Date.now() };
    try { return agentCollab.board(ws, ''); } catch { return { workspace: ws, agents: [], updatedAt: Date.now() }; }
  });
  // Sohbet silindi: o ajanın kaydı/talepleri/posta kutusu defterden düşer.
  ipcMain.handle('collab:leave', (_e, workspace, chatId) => {
    const ws = String(workspace || '').trim();
    const id = String(chatId || '').trim();
    if (!ws || !id) return { ok: false, error: 'workspace ve chatId gerekli' };
    try { agentCollab.forget(ws, id); return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });

  ipcMain.handle('term:open', (_e, chatId, opts) => terminals.open(chatId, opts || {}));
  ipcMain.handle('term:input', (_e, chatId, data) => terminals.input(chatId, data));
  ipcMain.handle('term:kill', (_e, chatId) => terminals.kill(chatId));
  ipcMain.handle('term:close', (_e, chatId) => terminals.close(chatId));
  ipcMain.handle('term:restart', (_e, chatId, opts) => terminals.restart(chatId, opts || {}));
  ipcMain.handle('term:list', () => terminals.list());
  ipcMain.handle('term:tail', (_e, chatId, n) => terminals.tail(chatId, n));

  app.on('before-quit', () => {
    try { terminals.shutdown(); } catch { /* yoksay */ }
    // Arka plan komutları da kapatılır: kullanıcı uygulamayı kapatıyor, süreç
    // kimliğini unutmak "sessizce çalışmaya devam eden sunucu" bırakır.
    try { backgrounds.shutdown(); } catch { /* yoksay */ }
  });

  // ── mobil uzaktan denetim (yalnız LAN, jetonlu, opt-in) ──────────────
  //
  // Telefon aynı ağdan bağlanır ve çalışma alanını TAM sürer: tüm sohbetler
  // (aç/adlandır/sabitle/arşivle/sil), canlı transkript (SSE), mesaj/durdur/
  // devam, sohbet ayarları, onaylar (araç izni + plan), dosya okuma ve
  // masaüstünde açık kabuğun aynası. Sunucu internetе AÇILMAZ (tünel yok);
  // jeton başlıkta/URL'de taşınır ve "Yenile" ile döner. Telefondan gelen
  // komutlar renderer'a iletilir ve ACK beklenir — telefon ancak komut
  // gerçekten uygulandıysa "ok" görür (sessiz yutma yok).
  const remotePending = new Map(); // ack id → resolve
  let remoteAckSeq = 0;

  function remoteCommand(kind, payload) {
    // Kabuk yazımı ana süreçte yapılır (oturumlar burada yaşar); diğer
    // komutlar renderer'a gider ve ACK bekler.
    if (kind === 'term') return Promise.resolve(remoteTermWrite(payload && payload.data, payload && payload.chatId));
    return new Promise((resolve) => {
      if (!mainWindow || mainWindow.isDestroyed()) return resolve({ ok: false, error: 'pencere yok' });
      const id = ++remoteAckSeq;
      const timer = setTimeout(() => {
        if (remotePending.delete(id)) resolve({ ok: false, error: 'zaman aşımı' });
      }, 8000);
      remotePending.set(id, (r) => { clearTimeout(timer); resolve(r); });
      // DİKKAT: ACK kimliği en SON yazılır — komut gövdesi de 'id' taşıyabilir
      // (sohbet/onay kimliği); çakışırsa bekleyen istek asla çözülmez.
      sendToRenderer('remote:command', Object.assign({}, payload || {}, { id, kind }));
    });
  }

  // ── telefondan gelen SALT-OKUMA sorguları ──────────────────────────────
  //
  // Dosya erişimi KÖKLE kapılıdır: kökler renderer'ın yayınladığı durumdan
  // gelir (aktif sohbetin çalışma alanı/projesi; kullanıcı klasörü yalnız
  // panelden açıkça izin verilirse). Dosyaya YAZILMAZ — yazmayı sohbetin
  // araçları yapar. Derin arama (mesaj içi) renderer'da koşar: mesaj
  // gövdeleri oradadır.
  const remoteResolve = (p) => path.resolve(String(p || '').trim());
  function remoteRoots() {
    const st = remoteState && typeof remoteState === 'object' ? remoteState : {};
    const r = st.roots && typeof st.roots === 'object' ? st.roots : {};
    const out = [];
    for (const k of ['workspace', 'project', 'home']) {
      const v = String(r[k] || '').trim();
      if (v) out.push(path.resolve(v));
    }
    return out.slice(0, 3);
  }
  function remoteInside(abs) {
    const roots = remoteRoots();
    if (!roots.length) return false;
    const low = String(abs).toLowerCase();
    return roots.some((r) => {
      const rl = r.toLowerCase();
      return low === rl || low.startsWith(rl + path.sep);
    });
  }

  function remoteFsList(dirRaw) {
    const roots = remoteRoots();
    if (!roots.length) return { ok: false, error: 'çalışma alanı yok — coder sohbeti açın ya da masaüstünde klasör seçin' };
    const abs = remoteResolve(String(dirRaw || '').trim() || roots[0]);
    if (!remoteInside(abs)) return { ok: false, error: 'yol erişim kökünün dışında' };
    let stt = null;
    try { stt = fs.statSync(abs); } catch { return { ok: false, error: 'klasör yok' }; }
    if (!stt.isDirectory()) return { ok: false, error: 'bu bir klasör değil' };
    let dirents = [];
    try { dirents = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { return { ok: false, error: 'okunamadı: ' + String((e && e.message) || e) }; }
    const entries = [];
    for (const d of dirents) {
      if (entries.length >= 400) break; // liste tavanı: telefon tek ekranda gezer
      const full = path.join(abs, d.name);
      if (d.isDirectory()) {
        let count = 0;
        try { count = fs.readdirSync(full).length; } catch { /* yoksay */ }
        entries.push({ name: d.name, dir: true, path: full, count });
      } else {
        let size = 0;
        try { size = fs.statSync(full).size; } catch { /* yoksay */ }
        entries.push({ name: d.name, dir: false, path: full, size });
      }
    }
    entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'tr') : (a.dir ? -1 : 1)));
    const up = path.dirname(abs);
    return { ok: true, path: abs, parent: remoteInside(up) ? up : abs, root: roots[0], entries };
  }

  function remoteFsRead(p) {
    const abs = remoteResolve(p);
    if (!remoteInside(abs)) return { ok: false, error: 'yol erişim kökünün dışında' };
    // Sır dosyaları telefondan OKUNMAZ: cihaz elden çıkmış/başkasının elinde
    // olabilir; masaüstündeki kapının aynısı burada da geçerlidir.
    if (security.isSensitiveAbsolute(abs)) return { ok: false, error: 'hassas dosya (sır taşıyabilir) — telefondan okunmaz' };
    let stt = null;
    try { stt = fs.statSync(abs); } catch { return { ok: false, error: 'dosya yok' }; }
    if (!stt.isFile()) return { ok: false, error: 'bu bir dosya değil' };
    const cap = 512 * 1024; // telefondaki görüntüleyici sınırı (masaüstüyle aynı)
    const len = Math.min(stt.size, cap);
    let buf = null;
    try {
      const fd = fs.openSync(abs, 'r');
      buf = Buffer.alloc(len);
      let read = 0;
      while (read < len) {
        const n = fs.readSync(fd, buf, read, len - read, read);
        if (!n) break;
        read += n;
      }
      fs.closeSync(fd);
      buf = buf.slice(0, read);
    } catch (e) { return { ok: false, error: 'okunamadı: ' + String((e && e.message) || e) }; }
    if (buf.slice(0, 8192).includes(0)) return { ok: false, error: 'ikili dosya (metin değil)' };
    return { ok: true, path: abs, name: path.basename(abs), size: stt.size, truncated: stt.size > cap, content: buf.toString('utf8') };
  }

  // stripAnsi — telefon terminali düz metin gösterir: SGR/imleç/OSC dizileri
  // sökülür (masaüstündeki VT katmanı aynı akışı renkli çizer).
  const stripAnsi = (s) => String(s || '')
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '');

  function remoteTermTail(chatIdRaw) {
    const sessions = terminals.list();
    const chatId = String(chatIdRaw || '').trim();
    const s = chatId ? sessions.find((x) => x.chatId === chatId) : sessions[0];
    if (!s) return { ok: true, open: false, shell: '', chatId: '', tail: '' };
    const t = terminals.tail(s.chatId, 6000);
    return { ok: true, open: s.alive !== false, shell: s.label || s.shell || '', chatId: s.chatId, tail: stripAnsi(t && t.text) };
  }

  function remoteTermWrite(data, chatIdRaw) {
    const sessions = terminals.list();
    const chatId = String(chatIdRaw || '').trim()
      || String((remoteState && remoteState.chatId) || '')
      || String((sessions[0] && sessions[0].chatId) || '');
    if (!chatId) return { ok: false, error: 'açık kabuk yok — masaüstünde terminali açın (Ctrl+J)' };
    const r = terminals.input(chatId, String(data || ''));
    return r && r.ok === false ? { ok: false, error: r.error } : { ok: true };
  }

  // Renderer'a sorulan sorgular (derin arama): ACK defteriyle aynı desen.
  const remoteAsks = new Map();
  let remoteAskSeq = 0;
  function remoteAsk(kind, payload) {
    return new Promise((resolve) => {
      if (!mainWindow || mainWindow.isDestroyed()) return resolve({ ok: false, error: 'pencere yok' });
      const id = ++remoteAskSeq;
      const timer = setTimeout(() => { if (remoteAsks.delete(id)) resolve({ ok: false, error: 'zaman aşımı' }); }, 8000);
      remoteAsks.set(id, (r) => { clearTimeout(timer); resolve(r); });
      sendToRenderer('remote:query', Object.assign({}, payload || {}, { id, kind }));
    });
  }
  ipcMain.on('remote:queryResult', (_e, msg) => {
    const id = Number((msg && msg.id) || 0);
    const done = remoteAsks.get(id);
    if (!done) return;
    remoteAsks.delete(id);
    done({ ok: !(msg && msg.ok === false), error: msg && msg.error, data: msg && msg.data });
  });

  async function remoteQuery(kind, payload) {
    if (kind === 'fsList') return remoteFsList(payload && payload.path);
    if (kind === 'fsRead') return remoteFsRead(payload && payload.path);
    if (kind === 'termTail') return remoteTermTail(payload && payload.chatId);
    if (kind === 'search') {
      const r = await remoteAsk('search', { q: String((payload && payload.q) || '') });
      if (r && r.ok === false) return { ok: false, error: r.error || 'arama başarısız' };
      return Object.assign({ ok: true }, (r && r.data) || {});
    }
    return { ok: false, error: 'bilinmeyen sorgu: ' + kind };
  }

  const remote = createRemote({
    log: (m) => appLog.line('remote', m),
    stateProvider: () => (remoteState && typeof remoteState === 'object' ? remoteState : {}),
    onCommand: (kind, payload) => remoteCommand(kind, payload),
    onQuery: (kind, payload) => remoteQuery(kind, payload),
    // Köprü yolu: LAN istemcisindeki gerçek masaüstü arayüzü bu çağrılarla
    // masaüstünün KENDİ IPC işleyicilerini kullanır (ikinci yüzey yok).
    invoke: (channel, args) => remoteInvoke(channel, args),
    // Sağlayıcı ağ geçidi proxy'si (/__gw): anahtarlar main'de kaldığı için
    // web istemcisi model çağrılarını bu yoldan yapar.
    gatewayInfo: () => gateway.info(),
  });
  // Olay yansıtması (sendToRenderer) modül kapsamından köprüye erişir.
  remoteBridge = remote;
  let remoteState = null; // renderer'ın yayınladığı son durum (aktif sohbet)

  // Panel tek çağrıda hem yerel sunucuyu hem genel bağlantıyı görsün.
  ipcMain.handle('remote:status', () => Object.assign(remote.status(), { relay: relayClient.status(), bridges: remote.bridgeClients() }));
  ipcMain.handle('remote:start', async () => {
    try { return { ok: true, state: await remote.start(0) }; } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('remote:stop', async () => ({ ok: true, state: await remote.stop() }));
  // Argüman verilirse TEK cihazı iptal eder (F06); verilmezse QR jetonunu
  // döndürür ve tüm cihaz oturumlarını kapatır. Yeni preload yüzeyi açmadan
  // aynı `remoteRefresh` yöntemi kullanılır.
  ipcMain.handle('remote:refresh', (_e, deviceId) => {
    if (deviceId) return { ok: true, state: remote.revoke(String(deviceId)) };
    return { ok: true, state: remote.refresh() };
  });
  // Renderer durumu yayınlar (telefonun gördüğü dünya); yayın aynı anda bağlı
  // telefonlara İTİLİR (SSE) — telefon 2,5 sn'lik yoklamaya düşmez.
  ipcMain.on('remote:publish', (_e, state) => {
    remoteState = state && typeof state === 'object' ? state : null;
    remote.broadcast();
  });
  // Telefon komutunun sonucu (renderer'dan) — bekleyen HTTP isteğini çözer.
  // `data` varsa yanıtta tele gider (örn. derin arama kimlikleri).
  ipcMain.on('remote:ack', (_e, msg) => {
    const id = Number((msg && msg.id) || 0);
    const done = remotePending.get(id);
    if (!done) return;
    remotePending.delete(id);
    done({ ok: !(msg && msg.ok === false), error: msg && msg.error, data: msg && msg.data });
  });
  app.on('before-quit', () => { try { remote.stop(); } catch { /* yoksay */ } });

  // ── genel bağlantı (relay): telefona remona.net üzerinden erişim ──────
  //
  // Yerel sunucu LAN'a bakar; telefon mobil verideyken oraya ulaşamaz. Relay
  // istemcisi DIŞA doğru bir kanal açar ve gelen istekleri AYNI dispatch
  // yolundan geçirir — jeton/CSRF/komut kapıları tek yerde kalır. Ayarlar
  // (açık/kapalı · uç noktası · cihaz anahtarı) renderer'ın ayar deposunda
  // tutulur ve init'te buraya itilir; anahtar cihazda üretilir.
  const relayClient = createRelay({
    log: (m) => appLog.line('relay', m),
    dispatch: (req) => remote.dispatch(req),
    tokenProvider: () => (remote && typeof remote.token === 'function' ? remote.token() : ((remote && remote.status().token) || '')),
  });
  ipcMain.handle('relay:status', () => relayClient.status());
  ipcMain.handle('relay:configure', async (_e, cfg) => {
    if (cfg && cfg.enabled && !remote.status().running) {
      try { await remote.start(0); } catch { /* yoksay */ }
    }
    return relayClient.configure(cfg || {});
  });
  app.on('before-quit', () => { try { relayClient.stop(); } catch { /* yoksay */ } });

  ipcMain.handle('procwatch:list', () => procWatcher.list());
  ipcMain.handle('procwatch:start', (_e, id, opts) => procWatcher.start(String(id || ''), opts || {}));
  ipcMain.handle('procwatch:stop', (_e, id) => procWatcher.stop(String(id || '')));
  ipcMain.handle('procwatch:tail', (_e, id, n) => procWatcher.tail(String(id || ''), n));
  ipcMain.handle('procwatch:describe', (_e, id) => procWatcher.describe(String(id || '')));
  ipcMain.handle('procwatch:remove', (_e, id) => procWatcher.remove(String(id || '')));
  ipcMain.handle('procwatch:setChats', (_e, id, chatIds) => procWatcher.setChats(String(id || ''), chatIds));

  app.on('before-quit', () => {
    try { procWatcher.shutdown(); } catch { /* yoksay */ }
    try { memSampler.stop(); } catch { /* yoksay */ }
  });
}

// -------------------------------------------------------------- yaşam ----

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    // Sır kasası YALNIZ app hazır olduktan sonra kullanılabilir (safeStorage
    // ready öncesi `isEncryptionAvailable()` false). Önce burada açılır:
    // şifreli kayıtlar çözülür, diskte düz metin anahtar varsa bir kez
    // şifrelenir. Tohumlama/kapı bundan SONRA çalışır ki yeni kayıt da
    // doğrudan zarflanmış yazılsın.
    try {
      providerStore.unlockSecrets();
    } catch (e) {
      appLogLine('providers', 'sır kasası açılamadı: ' + String((e && e.message) || e));
    }

    // Depo tamamen boşsa (dosya hiç yazılmamış) ana sağlayıcı tohumlanır:
    // kullanıcı kutusundan çıktığı gibi reMona Platform (mağaza) sağlayıcısını görür.
    try {
      providerStore.seedMainProvider();
    } catch { /* yoksay */ }

    // Ürün paketinde ilk kurulum dili TÜRKÇE. ui-language.json yoksa ve açık
    // bir REMONA_UI_LANG verilmemişse renderer'a tr ipucu verilir; sonraki
    // açılışlarda kullanıcı tercihi dosyadan okunur. Geliştirme EN kalır.
    if (app.isPackaged && !fs.existsSync(uiLangPath()) && !process.env.REMONA_UI_LANG) {
      process.env.REMONA_UI_LANG = 'tr';
      appLogLine('i18n', 'ilk kurulum dili: tr (paket)');
    }
    // Dil dosyası varsa menü o dilde kurulur; yoksa varsayılan (İngilizce).
    applyUiLang(readUiLang());
    // Varsayılan oturum (uygulama arayüzü) izin kapısından geçer: işleyici
    // kurulmazsa Electron izin isteklerini GEÇİRİR (varsayılan açıktır).
    hardenSession(session.defaultSession);
    registerIpc();
    // Sağlayıcı ağ geçidi PENCEREDEN ve kabuk Host'undan ÖNCE ayağa kalkar:
    // kabuk LLM rotaları gerçek loopback portunu ve jetonu ister (P2 köprüsü).
    // Klasik yüzeyde de aynı ağ geçidi kullanılır; start() idempotenttir.
    const gatewayInfo = await gateway.start().catch((e) => {
      appLogLine('gateway', 'başlatılamadı: ' + String((e && e.message) || e));
      return null;
    });
    if (gatewayInfo) appLogLine('gateway', `hazır: ${gatewayInfo.port} (loopback)`);
    createMainWindow();
    startBoot();
    // MCP sunucuları: kayıtlı çalışma alanı için arka planda bağlanılır
    // (kullanıcı Ayarlar → MCP panelini açtığında durum hazır olur; koşular
    // araçları bu bağlantı önbelleğinden görür). Hata sessizdir: MCP isteğe
    // bağlı bir katmandır, açılışı engellemez.
    try {
      const st = readStore();
      const ws = st && st.config && st.config.workspace ? String(st.config.workspace) : '';
      if (ws) mcp.connectAll(ws, { log: mcpLog }).catch(() => {});
    } catch { /* yoksay */ }
    // BrowserMCP köprüsü: gömülü tarayıcıyı BrowserMCP WebSocket sunucusuna bağlar.
    try { browserMcpBridge.start(); } catch { /* yoksay */ }
    // Eski sürümlerin HAM sohbet yedekleri (store.json.bak-<ts>) ~490 MB tutuyordu;
    // arka planda bir kez .gz'e çevrilir. Açılışı BEKLEMEZ (kullanıcıyı engellemez).
    storeBackup.compactLegacy(path.dirname(storeFile())).catch(() => {});
    // Güncelleme denetimi açılış yükünü BEKLEMEZ: pencere ve sağlayıcılar
    // hazır olduktan sonra arka planda koşar (kullanıcıyı engellemez).
    if (process.env.REMONA_NO_UPDATE_CHECK !== '1') {
      const updateTimer = setInterval(
        () => updater.check({ reason: 'periodic' }).catch(() => {}),
        6 * 60 * 60 * 1000,
      );
      if (updateTimer.unref) updateTimer.unref();
      setTimeout(() => updater.check({ reason: 'boot' }).catch(() => {}), 6000);
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // macOS'ta dock simgesine tıklamak pencereyi geri getirir: `window-all-closed`
  // uygulamayı kapatmadığı için uygulama dock'ta yaşamaya devam eder ama
  // pencere yoksa tıklama HİÇBİR ŞEY yapmazdı (yeniden açma yolu kalmazdı).
  app.on('activate', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    createMainWindow();
  });


  // IDE yan süreç doğurmaz: kapanışta kapatılacak tek şey sağlayıcı ağ geçididir.
  let quitting = false;
  app.on('before-quit', (e) => {
    if (quitting) return;
    e.preventDefault();
    quitting = true;
    (async () => {
      try { browserMcpBridge.stop(); } catch { /* yoksay */ }
      try { await Promise.race([gateway.stop(), sleep(2000)]); } catch { /* yoksay */ }
      // Bekleyen toplu depo yazımı (açılış taramasının birleştirilmiş yazımı)
      // çıkışta diske iner; aksi hâlde son test/model damgası kaybolurdu.
      try { providerStore.flushSave(); } catch { /* yoksay */ }
      // Sohbet deposu (store.json) asenkron kuyrukta: kuyrukta kalan yazım
      // çıkışta tamamlanmadan uygulama kapanırsa son model seçimi/kayıt
      // kaybolurdu. Burada beklenir (zaman aşımı korumalı).
      try { await Promise.race([flushStore(), sleep(3000)]); } catch { /* yoksay */ }
      // MCP: stdio sunucu süreçleri ve SSE akışları kapanır (yetim süreç yok).
      try { mcp.shutdownAll(); } catch { /* yoksay */ }
      appLog.line('main', 'çıkış: ağ geçidi kapatıldı');
      app.quit();
    })();
  });
}
