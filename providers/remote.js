// Mobil uzaktan denetim — YEREL AĞ sunucusu (yalnız LAN, jetonlu).
//
// Telefon, aynı ağdaki bu sunucuya bağlanır ve çalışma alanını TAM sürer:
//   • TÜM sohbetler: listeler/arar (başlık + son mesaj + derin mesaj araması),
//     açar, yeniden adlandırır, sabitler, okunmadı işaretler, arşivler, siler,
//     yeni sohbet/görev açar (proje seçilebilir).
//   • Aktif sohbet: canlı transkript (metin + düşünce + araç satırları +
//     onaylar + plan kartı + kuyruk), mesaj gönderir (koşu sürerken önce
//     koşuya iletir), durdurur, kaldığı yerden devam ettirir; sohbet başına
//     model/efor/arama/izin modu/plan ayarlarını değiştirir.
//   • Onaylar: araç izni ("izin ver / her zaman / reddet") ve plan onayı
//     ("otomatik düzenle / tam erişim / yalnız plan") telefondan verilir.
//   • Okuma: çalışma alanı dosyaları (isteğe bağlı: kullanıcı klasörü) ve
//     masaüstünde AÇIK olan kabuğun çıktısı; kabuğa komut yazılabilir.
// Tasarım sınırları (bilinçli):
//   • Yalnız LAN: sunucu tüm arayüzlere bağlanır (birden çok ağ arayüzü
//     olabilir) ama İNTERNETE AÇILMAZ ve tünel kurmaz: jeton kapısından önce
//     EŞ ADRESİ kapısı vardır — yalnız loopback, özel aralıklar (RFC1918,
//     CGNAT) ve makinenin kendi adresleriyle AYNI /24'ten gelen bağlantılar
//     kabul edilir (bu yüzden QR "aynı ağdaysan çalışır" der).
//   • Jeton zorunlu: her API çağrısı jetonu taşır (Authorization: Bearer,
//     X-Remote-Token ya da ?t=). Karşılaştırma sabit zamanlıdır; art arda
//     hatalı jeton gönderen IP kısa süre 429 ile kapatılır. Jeton "Yenile" ile
//     döner, "Durdur" sunucuyu kapatır. Jeton olmadan yalnız giriş sayfası
//     döner — sayfa VERİ taşımaz (jeton boş gömülür).
//   • Opt-in: sunucu YALNIZ kullanıcı Ayarlar → Mobil'den başlatınca açılır.
//   • Gönderim yolu: komutlar ana sürece gelir, renderer'a iletilir; sohbet
//     motoru yine renderer'da koşar (tek yazma noktası korunur).
//   • Canlı akış: telefon `/api/events` (SSE) ile sunucudan İTME alır; sunucu
//     her yayında (renderer `remote:publish`) bağlı telefonlara yeni durumu
//     gönderir. SSE kurulamazsa telefon 2,5 sn'de bir yoklar (geri düşüş).
//   • Dosya erişimi KÖKLE sınırlıdır (çalışma alanı/proje; kullanıcı klasörü
//     yalnız panelden açıkça izin verilirse) ve dosyaya YAZILMAZ: yazma işini
//     sohbetin araçları yapar, telefon yalnız okur.
//
// Saf Node: http + crypto. Test edilebilir (tools/remote-check.mjs sunucuyu
// doğrudan require edip fetch ile sürer).
'use strict';

const http = require('http');
const os = require('os');
const crypto = require('crypto');
const REDACT = require('./redact');
const { peerAllowed } = require('./security');
const { methods: apiMethods } = require('../shared/remona-api');

const LOCAL_ONLY_CHANNELS = new Set(
  Object.values(apiMethods).filter((s) => s && s.localOnly && s.channel).map((s) => s.channel)
);
const ALLOWED_BRIDGE_CHANNELS = new Set(
  Object.values(apiMethods).filter((s) => s && !s.localOnly && s.channel).map((s) => s.channel)
);
const AUTH_COOKIE = 'remona_remote';

const MAX_BODY = 16 * 1024;      // telefandan gelen mesaj: tek metin
// Köprü gövdesi (/__ipc): masaüstü arayüzünün TÜM çağrıları buradan geçer, ek
// yüklemesi data URL taşır (main'deki ek sınırı 20 MB → base64 ile ~27 MB) ve
// depo kaydı tüm sohbetleri içerir. Bu yüzden köprü gövdesi ayrı ve geniş bir
// tavana sahiptir; kompakt telefon yolu 16 KB'da kalır.
const BRIDGE_BODY = 32 * 1024 * 1024;
const GW_PREFIX = '/__gw';       // sağlayıcı ağ geçidi proxy yolu
const STATE_MESSAGES = 60;       // telefondaki transkript penceresi
const IDLE_READY_MS = 12000;     // son yoklamadan sonra "bekleniyor"a döner
const SSE_HEARTBEAT_MS = 15000;  // SSE boşta tutma nabzı
const THROTTLE_FAILS = 12;       // aynı IP'den art arda hatalı jeton
const THROTTLE_MS = 60000;       // eşiği aşan IP bu süre boyunca 429 alır
const MAX_DEVICES = 8;           // durumda raporlanan cihaz sayısı
// F06 — süreli eşleştirme ve cihaz oturumu. QR'daki jeton yalnız kısa bir
// eşleştirme penceresinde cihaz jetonuna dönüşür; cihaz jetonu ayrıca ömrü
// dolunca düşer. Böylece eski QR ve eski cihaz yeni görevi göremez.
const PAIRING_TTL_MS = 10 * 60 * 1000;   // QR/eşleştirme penceresi
const DEVICE_TTL_MS = 12 * 60 * 60 * 1000; // cihaz oturumu (12 saat)

// Telefon sayfası + PWA varlıkları ayrı modülde (providers/mobile-page.js):
// sayfa büyüdükçe bu dosya okunabilir kalsın. Sunucu yalnız jeton üretir,
// durumu yayınlar, komutları renderer ACK'ine ve okuma sorgularını ana
// sürece bağlar.
//
// ── İKİ GÖRÜNÜM (bilinçli) ────────────────────────────────────────────────
//   • LAN → providers/remote-ui.js: GERÇEK masaüstü arayüzü (renderer/index.html
//     + styles.css + modüller) ve `window.remona` köprüsü. Tarayıcı sayfayı
//     masaüstüyle birebir görür; ne gerekiyorsa aynı koddan gelir.
//   • Genel bağlantı (relay) → providers/mobile-page.js: yerel HTTP + SSE
//     köprüsüne dayanan masaüstü sayfası relay'den TAŞINAMAZ (relay akış
//     taşımaz; ajan koşusu ve onay bekleri uzun yoklamayla çalışmaz), o yüzden
//     relay'e kompakt telefon sayfası servis edilir. Görünüm seçimi istek
//     yolunda değil İSTEĞİN GELDİĞİ KANALDA verilir (`ip` → 'relay:').
const { mobilePage, PHONE_MANIFEST, PHONE_ICON } = require('./mobile-page');
const remoteUi = require('./remote-ui');

// lanAddress — telefona yazılacak adres: ilk özel IPv4 arayüzü. Yoksa
// 127.0.0.1 (yalnız bu makine — QR yine çalışır ama telefondan erişilemez).
function lanAddress() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const n of Array.isArray(list) ? list : []) {
      if (!n || n.internal) continue;
      const fam = String(n.family || '');
      if (fam !== 'IPv4' && fam !== '4') continue;
      const a = String(n.address || '');
      if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a)) return a;
    }
  }
  return '127.0.0.1';
}

// localAddresses — makinenin kendi IPv4 adresleri (özel + genel). Kapı
// "aynı ağ" ölçüsünü bunlarla kurar: kendi adresimiz özel aralıkta değilse
// (kurumsal/misafir ağ) telefonun aynı /24'ten gelmesi yine yerel bir bağdır.
function localAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of Array.isArray(list) ? list : []) {
      if (!n || n.internal) continue;
      const fam = String(n.family || '');
      if (fam !== 'IPv4' && fam !== '4') continue;
      const a = String(n.address || '');
      if (a) out.push(a);
    }
  }
  return out;
}

// safeEqual — jeton karşılaştırması sabit zamanlı (uzunluk sızsa da içerik
// sızmaz; 18 bayt rastgele jetonda uzunluk zaten gizli değil).
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  if (!x.length || x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

// ── komut yüzeyi ──────────────────────────────────────────────────────────
// Tek tablo: yol → komut adı. Telefondan gelen her komut renderer'da
// UYGULANIR ve ACK ile sonuçlanır (tek yazma noktası: sohbet motoru, sohbet
// CRUD'u ve onay yolları renderer'da yaşar).
const COMMANDS = {
  '/api/send': 'send', '/api/stop': 'stop', '/api/new': 'new',
  '/api/open': 'open', '/api/rename': 'rename', '/api/archive': 'archive',
  '/api/pin': 'pin', '/api/unread': 'unread', '/api/delete': 'delete',
  '/api/config': 'config', '/api/approve': 'approve', '/api/answer': 'answer',
  '/api/continue': 'continue', '/api/term': 'term',
};

// Salt-okuma sorguları (GET): dosya gezme/okuma, terminal kuyruğu, derin
// arama. Ana süreç yanıtlar (dosya kök kapısı orada uygulanır).
const QUERIES = { '/api/files': 'fsList', '/api/file': 'fsRead', '/api/term': 'termTail', '/api/search': 'search' };

// Renderer "olmadı" dediğinde HTTP kodu: durum çatışması 409, gönderim/plan
// 502 (uç/gate engeli). Diğerleri 400.
const FAIL_STATUS = { send: 502, new: 502, stop: 409, approve: 409, continue: 409, open: 409, config: 409, rename: 409, delete: 409, term: 409, pin: 409, archive: 409, unread: 409 };

// validateCommand — sunucu tarafı kapı: telefon (ya da bozuk bir istemci)
// gövdeyi eksik/yanlış gönderirse renderer'a HİÇ gitmez. Beyaz liste:
// bilinmeyen alanlar yok sayılır, değerler sınırlanır.
function validateCommand(kind, body) {
  const s = (v, n) => String(v === undefined || v === null ? '' : v).slice(0, n);
  if (kind === 'send') {
    const text = s(body.text, 8000).trim();
    if (!text) return { ok: false, error: 'text gerekli' };
    const chatId = s(body.chatId, 64);
    return { ok: true, payload: chatId ? { text, chatId } : { text } };
  }
  if (kind === 'stop' || kind === 'continue') return { ok: true, payload: {} };
  if (kind === 'new') {
    const mode = body.mode === 'agent' ? 'agent' : 'chat';
    const projectId = s(body.projectId, 64);
    return { ok: true, payload: projectId ? { mode, projectId } : { mode }, echo: { mode } };
  }
  // NOT: komut gövdesindeki sohbet kimliği `chatId` alanında gider — `id`
  // ACK kimliğine ayrılmıştır (main onu ekler); ikisi karışırsa bekleyen
  // istek asla çözülmez.
  if (kind === 'open' || kind === 'delete') {
    const chatId = s(body.id, 64);
    if (!chatId) return { ok: false, error: 'sohbet kimliği gerekli' };
    return { ok: true, payload: { chatId } };
  }
  if (kind === 'rename') {
    const chatId = s(body.id, 64);
    const title = s(body.title, 120).trim();
    if (!chatId) return { ok: false, error: 'sohbet kimliği gerekli' };
    if (!title) return { ok: false, error: 'title gerekli' };
    return { ok: true, payload: { chatId, title } };
  }
  if (kind === 'archive' || kind === 'pin' || kind === 'unread') {
    const chatId = s(body.id, 64);
    if (!chatId) return { ok: false, error: 'sohbet kimliği gerekli' };
    const key = kind === 'pin' ? 'pinned' : (kind === 'archive' ? 'archived' : 'unread');
    return { ok: true, payload: { chatId, [key]: body[key] === true } };
  }
  if (kind === 'config') {
    const p = {};
    if (body.model !== undefined) p.model = s(body.model, 200);
    if (body.effort !== undefined) {
      // Efor seviyeleri SABİT BİR LİSTE DEĞİL: her model kendi seviyelerini
      // bildirir (`low · medium · high · xhigh · …`, bkz. gateway.js
      // `effortMeta`), o yüzden kapı beyaz liste tutmaz. Telefon değeri olduğu
      // gibi taşır; modelin o seviyeyi bildirip bildirmediğini masaüstü denetler
      // (`app.js renderEffortChip` desteklemeyeni varsayılana çeker). Burada
      // yalnız JETON biçimi aranır: harf/rakamla başlar, boşluk ve denetim
      // karakteri geçmez — değer istek gövdesine alan olarak yazılıyor.
      const v = s(body.effort, 24).trim().toLowerCase();
      if (v && !/^[a-z0-9][a-z0-9._+-]*$/.test(v)) return { ok: false, error: 'geçersiz efor' };
      p.effort = v;
    }
    if (body.search !== undefined) {
      const v = s(body.search, 12);
      if (v !== '' && v !== 'native' && v !== 'local') return { ok: false, error: 'geçersiz arama modu' };
      p.search = v;
    }
    if (body.perm !== undefined) {
      const v = s(body.perm, 8);
      if (v !== 'plan' && v !== 'ask' && v !== 'build' && v !== 'full') return { ok: false, error: 'geçersiz izin modu' };
      p.perm = v;
    }
    if (body.plan !== undefined) p.plan = body.plan === true;
    if (!Object.keys(p).length) return { ok: false, error: 'ayar alanı gerekli (model/efor/arama/izin/plan)' };
    return { ok: true, payload: p };
  }
  if (kind === 'approve') {
    const summaryHash = s(body.summaryHash, 40);
    if (body.kind === 'plan') {
      const exec = s(body.exec, 8);
      if (exec !== '' && exec !== 'build' && exec !== 'full') return { ok: false, error: 'plan kararı build|full|boş olmalı' };
      return { ok: true, payload: { kind: 'plan', exec, ...(summaryHash ? { summaryHash } : {}) } };
    }
    const approvalId = s(body.id, 32);
    if (!approvalId) return { ok: false, error: 'onay kimliği gerekli (araç izni)' };
    return {
      ok: true,
      payload: {
        kind: 'tool', approvalId, allow: body.allow === true, always: body.always === true,
        ...(summaryHash ? { summaryHash } : {}),
      },
    };
  }
  if (kind === 'answer') {
    // question aracına yanıt (bkz. renderer app.js remoteResolveQuestion): ya
    // yinelemeli yanıt dizisi ya da açık kapatma. Soru başına en çok 6 seçim,
    // her seçim 240 karakter — telefonda uzun metin yazılmaz.
    const id = s(body.id, 32);
    if (!id) return { ok: false, error: 'soru kimliği gerekli' };
    if (body.dismissed === true) {
      const message = s(body.message, 200);
      return { ok: true, payload: { id, dismissed: true, message } };
    }
    const raw = Array.isArray(body.answers) ? body.answers.slice(0, 5) : null;
    if (!raw) return { ok: false, error: 'answers (diziler) ya da dismissed:true gerekli' };
    const answers = raw.map((a) => (Array.isArray(a) ? a.slice(0, 6).map((x) => s(x, 240)) : []));
    if (answers.every((a) => !a.length)) return { ok: false, error: 'yanıt boş — kapatmak için dismissed:true kullanın' };
    return { ok: true, payload: { id, answers } };
  }
  if (kind === 'term') {
    // Kabuğa yazılan veri (Enter dahil). Kabuk MASAÜSTÜNDE açık olmalı; sunucu
    // açmaz. Kullanıcı zaten token + LAN kapısından geçmiş bir cihazda.
    const data = s(body.data, 4096);
    if (!data) return { ok: false, error: 'data gerekli' };
    return { ok: true, payload: { data } };
  }
  return { ok: false, error: 'bilinmeyen komut: ' + kind };
}

// ── komut yüzeyi sonu ─────────────────────────────────────────────────────
// createRemote — sunucu nesnesi.
//   stateProvider: () => ({title, mode, running, messages:[{role,text}], …})
//   onCommand: (kind, payload) => Promise<{ok, error?}> — 'send' | 'stop' | 'new'
//   onSend: eski imza (yalnız 'send'): onCommand verilmezse kullanılır.
// Hepsi DIŞARIDAN verilir: bu modül Electron bilmez.
function createRemote({
  log = () => {},
  stateProvider = () => ({}),
  onSend = null,
  onCommand = null,
  onQuery = null,
  // Köprü yolu (gerçek masaüstü arayüzü): ana süreçteki IPC işleyicisini
  // çağırır ve renderer olaylarını bağlı arayüzlere iter. Verilmezse köprü
  // uçları 501 döner — sunucu yine ayakta kalır (kompakt yol çalışır).
  invoke = null,
  // Sağlayıcı ağ geçidinin yerel adresi ({base, token, port}) — /__gw proxy'si
  // isteği buraya taşır. Verilmezse proxy 503 döner.
  gatewayInfo = null,
  throttleFails = THROTTLE_FAILS,
  throttleMs = THROTTLE_MS,
  pairingTtlMs = PAIRING_TTL_MS,
  deviceTtlMs = DEVICE_TTL_MS,
  now = () => Date.now(),
} = {}) {
  let server = null;
  let token = '';
  let port = 0;
  let pairingUntil = 0;
  let startedAt = 0;
  let lastSeen = 0;
  let requests = 0;
  let sends = 0;
  let rev = 0;
  let lastSendAt = 0;
  let lastSendText = '';
  const clients = new Set();     // açık SSE yanıtları (telefon durum akışı)
  const eventClients = new Set(); // açık köprü olay akışları (/__events)
  const devices = new Map();     // cihaz anahtarı → { key, id, ip, profile, … }
  const tokens = new Map();      // cihaz jetonu → cihaz anahtarı
  const fails = new Map();       // ip → { n, until }
  const stateWaiters = new Set(); // uzun yoklama ile bekleyen /api/state istekleri
  const appliedApprovals = new Set(); // F07: uygulanmış onay özeti hash'leri

  const newToken = () => crypto.randomBytes(18).toString('base64url');
  const url = () => (server ? `http://${lanAddress()}:${port}/#t=${token}` : '');
  // Okuma profili bağlantısı: aynı QR/eşleştirme jetonu, yalnız okuma profili
  // ister; tam yetkili bağlantıdan ayrı kopyalanabilir.
  const readUrl = () => (server ? `http://${lanAddress()}:${port}/?profile=read#t=${token}` : '');
  const deviceKey = (ip, ua) => String(ip || '?') + '|' + String(ua || '').slice(0, 90);
  const deviceId = (key) => 'dev-' + crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 12);

  function dropDevice(key) {
    for (const [t, k] of Array.from(tokens)) if (k === key) tokens.delete(t);
    for (const c of Array.from(clients)) if (c._deviceKey === key) { try { c.end(); } catch { /* yoksay */ } clients.delete(c); }
    for (const c of Array.from(eventClients)) if (c._deviceKey === key) { try { c.end(); } catch { /* yoksay */ } eventClients.delete(c); }
    devices.delete(key);
  }

  function device(ip, kind, ua) {
    const key = deviceKey(ip, ua);
    let d = devices.get(key);
    if (!d) {
      d = {
        key, id: deviceId(key), ip: String(ip || '?'), agent: String(ua || '').slice(0, 90),
        profile: 'full', pairedAt: 0, expiresAt: 0,
        firstSeen: now(), lastSeen: 0, requests: 0, sends: 0, live: false,
      };
      devices.set(key, d);
      if (devices.size > MAX_DEVICES) {
        // en eski cihazı düşür (rapor listesi sınırlı kalsın); jetonu da silinir
        let oldest = null;
        for (const [, v] of devices) if (!oldest || (v.lastSeen || v.firstSeen) < (oldest.lastSeen || oldest.firstSeen)) oldest = v;
        if (oldest && oldest.key !== key) dropDevice(oldest.key);
      }
    }
    d.lastSeen = now();
    if (kind === 'request') d.requests++;
    if (kind === 'send') d.sends++;
    return d;
  }
  function refreshLive() {
    const liveKeys = new Set();
    for (const c of clients) if (c._deviceKey) liveKeys.add(c._deviceKey);
    for (const [key, d] of devices) d.live = liveKeys.has(key);
  }
  function throttled(ip) {
    const f = fails.get(String(ip || '?'));
    return !!(f && f.until && f.until > Date.now());
  }
  function noteFail(ip) {
    const key = String(ip || '?');
    const f = fails.get(key) || { n: 0, until: 0 };
    f.n++;
    if (f.n >= throttleFails) { f.until = Date.now() + throttleMs; f.n = 0; }
    fails.set(key, f);
  }
  function noteOk(ip) {
    fails.delete(String(ip || '?'));
  }
  // Yerel ağ dışı reddi: jeton denemesi SAYILMAZ (bağlantı kapıdan dönmüştür)
  // ve günlük taşmasın diye aynı IP için dakikada en çok bir satır yazılır.
  const blockedPeers = new Map();
  function notePeerBlock(ip) {
    const key = String(ip || '?');
    const last = blockedPeers.get(key) || 0;
    if (Date.now() - last < 60000) return;
    if (blockedPeers.size > 64) blockedPeers.clear();
    blockedPeers.set(key, Date.now());
    log('mobil uzaktan: yerel ağ DIŞI bağlantı reddedildi (' + key + ')');
  }

  const SEC_HEADERS = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  };
  // CSP (kompakt telefon sayfası): tek dosya, dış kaynak yok; EventSource/fetch
  // yalnız kendi kökenimize.
  const CSP_PHONE = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; form-action 'none'; base-uri 'none'";
  // CSP (gerçek masaüstü sayfası): politika sayfanın KENDİ meta CSP'sidir
  // (renderer/index.html, `script-src 'self'` dahil) — arayüz o politikaya göre
  // yazıldı. Burada yalnız meta CSP'nin kapsamadığı çerçeveleme/biçim kapıları
  // eklenir; daha dar bir script/connect politikası yazmak uygulamayı kırardı.
  const CSP_DESKTOP = "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

  // Yanıtlar ÖNCE tanımlanır (HTTP'suz): hem LAN adaptörü hem relay istemcisi
  // aynı gövdeyi/başlıkları üretir — iki yol arasında davranış farkı doğmaz.
  function send(code, type, body, extra) {
    return { status: code, headers: Object.assign({ 'Content-Type': type }, SEC_HEADERS, extra || {}), body: String(body) };
  }
  function json(code, obj) {
    return send(code, 'application/json; charset=utf-8', JSON.stringify(obj));
  }
  // jsonSafe — IPC yanıtını JSON'a hazırlar. Buffer/Uint8Array JSON'da
  // {type:'Buffer',data:[…]} olurdu: uzak istemci onu sessizce yanlış okur.
  // Böyle bir yanıt açık hataya çevrilir (ikili gövde bu kanaldan taşınmaz).
  function jsonSafe(value) {
    if (value === undefined) return null;
    if (value === null) return null;
    const t = typeof value;
    if (t === 'string' || t === 'number' || t === 'boolean') return value;
    if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) throw new Error('ikili yanıt uzak köprüden taşınamaz');
    const s = JSON.stringify(value);
    if (s === undefined) throw new Error('yanıt serileştirilemedi');
    return JSON.parse(s);
  }
  function page() {
    return send(200, 'text/html; charset=utf-8', mobilePage(''), { 'Content-Security-Policy': CSP_PHONE });
  }
  // desktopPage — LAN istemcisine giden GERÇEK masaüstü sayfası: renderer/
  // altındaki dosyalar olduğu gibi, üstüne `window.remona` köprüsü eklenmiş
  // hâlde. Ayrı bir arayüz yok; web istemcisi masaüstünün ta kendisini görür.
  function desktopPage() {
    return send(200, 'text/html; charset=utf-8', remoteUi.indexHtml(), { 'Content-Security-Policy': CSP_DESKTOP });
  }
  function js(body) {
    return send(200, 'text/javascript; charset=utf-8', body);
  }
  function css(body) {
    return send(200, 'text/css; charset=utf-8', body);
  }

  // readBody — gövde metni; tavan aşılırsa null (çağıran 413 yanıtlar).
  // Tavan kanal başına farklıdır: kompakt telefon yolu 16 KB, köprü yolu
  // ek/görsel ve tüm depo taşıyabildiği için çok daha geniş (BRIDGE_BODY).
  function readBody(req, limit) {
    const cap = Number(limit) > 0 ? Number(limit) : MAX_BODY;
    return new Promise((resolve) => {
      let n = 0;
      let over = false;
      const chunks = [];
      req.on('data', (d) => {
        n += d.length;
        // Tavan aşılırsa biriktirme biter ama akış boşaltılır: istemci 413
        // görsün (soketi öldürmek tarayıcıda anlamsız bir ağ hatası olur).
        if (n > cap) { over = true; chunks.length = 0; return; }
        chunks.push(d);
      });
      req.on('end', () => resolve(over ? null : Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => resolve(''));
    });
  }

  // Jeton yalnız başlık (Authorization: Bearer, X-Remote-Token) veya /__auth ile
  // verilen HttpOnly çerezden gelir; sorgu dizesinde (?t=) jeton kabul edilmez.
  function cookieFrom(headers, name) {
    const raw = String((headers && headers.cookie) || '');
    if (!raw) return '';
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx < 0) continue;
      if (part.slice(0, idx).trim() !== name) continue;
      const val = part.slice(idx + 1).trim();
      try { return decodeURIComponent(val); } catch { return val; }
    }
    return '';
  }

  function headerTokenFrom(headers) {
    const h = String((headers && headers.authorization) || '');
    const m = /^Bearer\s+(.+)$/i.exec(h);
    if (m) return m[1].trim();
    return String((headers && headers['x-remote-token']) || '').trim();
  }

  // deviceByToken — cihaz jetonunu kayda çözer. Süresi dolmuş/iptal edilmiş
  // cihaz kaydı ve jetonu silinir; eski cihaz sessizce "full" sayılmaz.
  function deviceByToken(raw) {
    const t = String(raw || '');
    if (!t) return null;
    const key = tokens.get(t);
    if (!key) return null;
    const d = devices.get(key);
    if (!d) { tokens.delete(t); return null; }
    if (!d.pairedAt || !d.expiresAt || d.expiresAt <= now()) { dropDevice(key); return null; }
    return d;
  }

  // authInfo — istek kimliği. Global `token` yalnız eşleştirme penceresinde
  // kabul edilir (QR'ın ömrü); sonrasında yalnız cihaz jetonu/çerezi geçer.
  function authInfo(headers) {
    const t = headerTokenFrom(headers);
    if (t && token && safeEqual(t, token) && now() <= pairingUntil) {
      return { ok: true, pairing: true, profile: 'full' };
    }
    const c = cookieFrom(headers, AUTH_COOKIE);
    for (const cand of [t, c]) {
      const d = deviceByToken(cand);
      if (d) return { ok: true, device: d, profile: d.profile };
    }
    return { ok: false, profile: '' };
  }
  function issueDevice(ip, ua, profile, keepExpiry) {
    const d = device(ip, 'request', ua);
    if (!keepExpiry) {
      d.profile = profile === 'read' ? 'read' : 'full';
      d.pairedAt = now();
      d.expiresAt = d.pairedAt + Math.max(1, Number(deviceTtlMs) || DEVICE_TTL_MS);
    }
    // aynı cihazın eski jetonu varsa düşür (tek aktif oturum)
    for (const [t, k] of Array.from(tokens)) if (k === d.key) tokens.delete(t);
    const dt = crypto.randomBytes(24).toString('base64url');
    tokens.set(dt, d.key);
    return { device: d, token: dt };
  }

  // originOk — durum değiştiren POST'larda CSRF kapısı: Origin varsa kendi
  // host'umuz olmalı; Content-Type kapısı (json) form tabanlı basit isteği
  // zaten dışarıda bırakır.
  function originOk(headers) {
    const o = String(headers.origin || '');
    if (!o) return true;
    try {
      const u = new URL(o);
      return u.host === String(headers.host || '');
    } catch { return false; }
  }

  function status() {
    const list = [];
    for (const [, d] of devices) list.push({
      id: d.id, ip: d.ip, agent: d.agent, profile: d.profile,
      pairedAt: d.pairedAt, expiresAt: d.expiresAt,
      firstSeen: d.firstSeen, lastSeen: d.lastSeen,
      requests: d.requests, sends: d.sends, live: d.live,
    });
    list.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    refreshLive();
    if (!server) return { running: false, url: '', readUrl: '', token: '', port: 0, pairingUntil: 0, ready: false, seen: 0, requests, sends, rev: 0, devices: [], clients: 0, live: false };
    return {
      running: true,
      url: url(),
      readUrl: readUrl(),
      token,
      port,
      pairingUntil,
      ready: clients.size > 0 || Date.now() - lastSeen < IDLE_READY_MS,
      seen: lastSeen,
      startedAt,
      requests,
      sends,
      rev,
      lastSendAt,
      lastSendText,
      clients: clients.size,
      live: clients.size > 0,
      devices: list,
      address: lanAddress(),
    };
  }

  // F07 — telefondaki kanıt özeti ve onay bağlaması. Renderer yalnız dört
  // sayıyı/özeti yayınlar; hash burada hesaplanır ki istemci özeti uyduramasın.
  function clampInt(v) { return Math.max(0, Math.min(1000000, Math.trunc(Number(v) || 0))); }
  // F07 sertleştirme — telefona giden HER serbest metin önce redakte edilir,
  // sonra kırpılır. Sıra önemli: kırpılmış bir sırrın yarısı desene uymayıp
  // kaçabilir; kırpma redaksiyondan sonra yapılır.
  function safeText(v, max) {
    const s = REDACT.redactText(String(v == null ? '' : v));
    return max ? s.slice(0, max) : s;
  }
  function normEvidence(raw) {
    const e = raw && typeof raw === 'object' ? raw : {};
    const d = e.diff && typeof e.diff === 'object' ? e.diff : {};
    const diff = { files: clampInt(d.files), add: clampInt(d.add), del: clampInt(d.del) };
    let test = null;
    if (e.test && typeof e.test === 'object') {
      const t = e.test;
      const ev = t.evidence === 'pass' ? 'pass' : (t.evidence === 'fail' ? 'fail' : 'unverified');
      test = {
        runner: String(t.runner || '').slice(0, 40),
        testsRun: clampInt(t.testsRun), passed: clampInt(t.passed),
        failed: clampInt(t.failed), skipped: clampInt(t.skipped),
        evidence: ev, reason: String(t.reason || '').slice(0, 40),
      };
    }
    let budget = null;
    if (e.budget && typeof e.budget === 'object') {
      const b = e.budget;
      budget = {
        usd: Math.max(0, Number(b.usd) || 0),
        tokens: clampInt(b.tokens),
        limitUsd: Math.max(0, Number(b.limitUsd) || 0),
        priced: b.priced !== false,
      };
    }
    return { diff, test, budget };
  }
  function approvalHash(prefix, body, evidence) {
    return prefix + crypto.createHash('sha256').update(JSON.stringify({ body, evidence }), 'utf8').digest('hex').slice(0, 16);
  }
  function markApplied(hash) {
    if (!hash) return;
    appliedApprovals.add(hash);
    while (appliedApprovals.size > 200) appliedApprovals.delete(appliedApprovals.values().next().value);
  }

  // publicState — telefondaki görünüm. Beyaz liste: renderer'ın yayınladığı
  // yükün yalnız bilinen alanları geçer ve hepsi boyutla sınırlanır (telefon
  // 60 mesajlık pencere + özet listeler taşır; gövde/ek içeriği taşınmaz).
  function publicState() {
    const s = stateProvider() || {};
    const cfg = s.config && typeof s.config === 'object' ? s.config : {};
    const pend = s.pending && typeof s.pending === 'object' ? s.pending : {};
    const roots = s.roots && typeof s.roots === 'object' ? s.roots : {};
    const evidence = normEvidence(s.evidence);
    const chatId = String(s.chatId || '');
    const msgs = (Array.isArray(s.messages) ? s.messages : []).slice(-STATE_MESSAGES).map((m) => {
      const src = m && typeof m === 'object' ? m : {};
      const out = {
        role: src.role === 'assistant' ? 'assistant' : (src.role === 'system' ? 'system' : 'user'),
        text: safeText(src.text, 4000),
      };
      if (src.reasoning && typeof src.reasoning === 'object' && String(src.reasoning.text || '').trim()) {
        out.reasoning = { chars: Math.max(0, Number(src.reasoning.chars) || 0), text: safeText(src.reasoning.text, 900) };
      }
      if (Array.isArray(src.tools) && src.tools.length) {
        out.tools = src.tools.slice(0, 24).map((t) => ({
          name: String((t && t.name) || ''),
          label: safeText((t && t.label) || '', 80),
          status: String((t && t.status) || ''),
          arg: safeText((t && t.arg) || '', 160),
          out: safeText((t && t.out) || '', 500),
        }));
      }
      if (Array.isArray(src.approvals) && src.approvals.length) {
        out.approvals = src.approvals.slice(0, 8).map((a) => ({
          id: String((a && a.id) || ''),
          tool: String((a && a.tool) || ''),
          detail: safeText((a && a.detail) || '', 300),
          status: String((a && a.status) || ''),
          sensitive: !!(a && a.sensitive),
        }));
      }
      // question aracı bekleyen soru (yalnız PENDING yayınlanır — eski
      // yanıtlanmış sorular telefonda yer kaplamaz). Onay kartıyla aynı iskelet.
      if (src.question && typeof src.question === 'object' && String(src.question.id || '')) {
        out.question = {
          id: String(src.question.id || '').slice(0, 32),
          questions: (Array.isArray(src.question.questions) ? src.question.questions : []).slice(0, 5).map((q) => ({
            header: safeText((q && q.header) || '', 60),
            question: safeText((q && q.question) || '', 600),
            multiple: !!(q && q.multiple),
            options: (Array.isArray(q && q.options) ? q.options : []).slice(0, 6).map((o) => ({
              label: safeText((o && o.label) || '', 120),
              description: safeText((o && o.description) || '', 300),
            })),
          })),
        };
      }
      if (src.plan && typeof src.plan === 'object') {
        out.plan = { text: safeText(src.plan.text, 4000) };
      }
      if (src.stopped === true) out.stopped = true;
      if (src.error) out.error = safeText(src.error, 300);
      if (src.pending === true) out.pending = true;
      return out;
    });
    const chats = (Array.isArray(s.chats) ? s.chats : []).slice(0, 300).map((c) => ({
      id: String((c && c.id) || ''),
      mode: c && c.mode === 'agent' ? 'agent' : 'chat',
      title: safeText((c && c.title) || '', 120),
      preview: safeText((c && c.preview) || '', 160),
      workspace: String((c && c.workspace) || ''),
      project: safeText((c && c.project) || '', 80),
      updatedAt: Number((c && c.updatedAt) || 0),
      msgCount: Math.max(0, Number((c && c.msgCount) || 0)),
      running: !!(c && c.running),
      unread: !!(c && c.unread),
      pinned: !!(c && c.pinned),
      archived: !!(c && c.archived),
      stopped: !!(c && c.stopped),
      pending: Math.max(0, Number((c && c.pending) || 0)),
    }));
    // Model listesi yanında efor seviyeleri de gider: telefon ekranındaki efor
    // seçicisi masaüstündeki menüyle AYNI merdiveni sunar (model metası +
    // kalem diyaloğu listesi). Bunu taşımazsa telefondaki seçici sabit
    // low/high/max listesine düşüyordu ve masaüstüyle tutmuyordu.
    const models = (Array.isArray(s.models) ? s.models : []).slice(0, 400).map((m) => {
      const effort = (Array.isArray(m && m.effort) ? m.effort : [])
        .slice(0, 12)
        .map((lv) => ({
          value: String((lv && lv.value) || '').slice(0, 24).toLowerCase(),
          label: String((lv && lv.label) || (lv && lv.value) || '').slice(0, 40),
          supported: lv && lv.supported !== false,
        }))
        .filter((lv) => lv.value);
      return {
        id: String((m && m.id) || ''),
        name: safeText((m && m.name) || '', 120),
        effort,
      };
    });
    const projects = (Array.isArray(s.projects) ? s.projects : []).slice(0, 120).map((p) => ({
      id: String((p && p.id) || ''),
      name: safeText((p && p.name) || '', 80),
      path: String((p && p.path) || ''),
    }));
    const toolPending = (Array.isArray(pend.tool) ? pend.tool : []).slice(0, 8).map((a) => {
      const id = String((a && a.id) || '');
      const tool = String((a && a.tool) || '');
      const rawDetail = String((a && a.detail) || '').slice(0, 300);
      const sensitive = !!(a && a.sensitive);
      return {
        id, tool, detail: safeText(rawDetail, 300), sensitive,
        summaryHash: approvalHash('ap1-', { chatId, id, tool, detail: rawDetail, sensitive }, evidence),
      };
    });
    // Mesaj içindeki onay kartı aynı özet hash'ini taşısın (telefon kartı
    // mesajın içinden çizer; sunucu pending listesiyle eşleştirir).
    for (const m of msgs) {
      if (!Array.isArray(m.approvals)) continue;
      for (const a of m.approvals) {
        const hit = toolPending.find((x) => x.id === a.id);
        if (hit) a.summaryHash = hit.summaryHash;
      }
    }
    const planPending = pend.plan && typeof pend.plan === 'object'
      ? (() => {
          const rawText = String(pend.plan.text || '').slice(0, 4000);
          return { text: safeText(rawText, 4000), summaryHash: approvalHash('pl1-', { chatId, text: rawText }, evidence) };
        })()
      : null;
    return {
      rev,
      chatId: String(s.chatId || ''),
      activeId: String(s.activeId || s.chatId || ''),
      title: safeText(s.title || 'reMona', 160),
      mode: s.mode === 'agent' ? 'agent' : 'chat',
      running: s.running === true,
      model: String(s.model || ''),
      queued: Math.max(0, Number(s.queued) || 0),
      queueItems: (Array.isArray(s.queueItems) ? s.queueItems : []).slice(0, 20).map((t) => safeText(t, 200)),
      activity: safeText(s.activity || '', 300),
      startedAt: Number(s.startedAt) || 0,
      evidence,
      config: {
        effort: String(cfg.effort || ''),
        search: String(cfg.search || ''),
        perm: String(cfg.perm || ''),
        plan: cfg.plan === true,
      },
      pending: {
        tool: toolPending,
        plan: planPending,
        canContinue: pend.canContinue === true,
        question: pend.question && typeof pend.question === 'object' && String((pend.question && pend.question.id) || '')
          ? {
              id: String(pend.question.id || '').slice(0, 32),
              questions: (Array.isArray(pend.question.questions) ? pend.question.questions : []).slice(0, 5).map((q) => ({
                header: safeText((q && q.header) || '', 60),
                question: safeText((q && q.question) || '', 600),
                multiple: !!(q && q.multiple),
                options: (Array.isArray(q && q.options) ? q.options : []).slice(0, 6).map((o) => ({
                  label: safeText((o && o.label) || '', 120),
                  description: safeText((o && o.description) || '', 300),
                })),
              })),
            }
          : null,
      },
      roots: {
        workspace: String(roots.workspace || ''),
        project: String(roots.project || ''),
        home: String(roots.home || ''),
      },
      messages: msgs,
      chats,
      models,
      projects,
    };
  }

  // broadcast — renderer yeni durum yayınladığında bağlı telefonlara iter.
  // DİKKAT: main bu çağrıyı LAN sunucusu KAPALIYKEN de yapar (yayın, panelin
  // açık olmasına bağlı değildir) — erken çıkış hem gereksiz serileştirmeyi
  // önler hem de "telefon yokken her karede publicState" maliyetini keser.
  function broadcast() {
    if (!server) return;
    rev++;
    const state = publicState();
    const payload = 'data: ' + JSON.stringify(state) + '\n\n';
    for (const c of clients) {
      try { c.write(payload); } catch { /* istemci gitti */ }
    }
    if (stateWaiters.size > 0) {
      const resp = json(200, state);
      for (const w of Array.from(stateWaiters)) {
        try { clearTimeout(w.timer); w.resolve(resp); } catch { /* yoksay */ }
      }
      stateWaiters.clear();
    }
  }

  function sse(req, res, ip, auth) {
    res.writeHead(200, Object.assign({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    }, SEC_HEADERS));
    res.write('retry: 3000\n\n');
    res._ip = String(ip || '?');
    clients.add(res);
    const d = device(ip, 'request', req.headers['user-agent']);
    res._deviceKey = (auth && auth.device && auth.device.key) || d.key;
    d.live = true;
    lastSeen = Date.now();
    requests++;
    res.write('data: ' + JSON.stringify(publicState()) + '\n\n');
    const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* yoksay */ } }, SSE_HEARTBEAT_MS);
    const drop = () => { clearInterval(hb); clients.delete(res); refreshLive(); };
    res.on('close', drop);
    res.on('error', drop);
  }

  // eventSse — masaüstü arayüzünün olay akışı (`window.remona.onX`).
  // Durum akışından (sse) farkı: yükü sunucu ÜRETMEZ; ana süreçten gelen
  // renderer olaylarını olduğu gibi taşır. Açılışta veri gönderilmez —
  // arayüz durumu zaten IPC çağrılarıyla okur.
  function eventSse(req, res, ip, auth) {
    res.writeHead(200, Object.assign({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    }, SEC_HEADERS));
    res.write('retry: 3000\n\n');
    res._ip = String(ip || '?');
    eventClients.add(res);
    const d = device(ip, 'request', req.headers['user-agent']);
    res._deviceKey = (auth && auth.device && auth.device.key) || d.key;
    d.live = true;
    lastSeen = Date.now();
    requests++;
    const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* yoksay */ } }, SSE_HEARTBEAT_MS);
    const drop = () => { clearInterval(hb); eventClients.delete(res); refreshLive(); };
    res.on('close', drop);
    res.on('error', drop);
  }

  // pushEvent — ana süreçteki bir renderer olayını bağlı arayüzlere iletir.
  // Kanal adı istemcide abonelik anahtarıdır (shared/remona-api.js `events`).
  function pushEvent(channel, payload) {
    if (!server || eventClients.size === 0) return;
    let line = null;
    try { line = 'data: ' + JSON.stringify({ ch: String(channel), p: payload === undefined ? null : payload }) + '\n\n'; } catch { line = null; }
    if (!line) return;
    for (const c of eventClients) {
      try { c.write(line); } catch { /* istemci gitti */ }
    }
  }

  // proxyGateway — sağlayıcı ağ geçidi isteğini yerel ağ geçidine taşır ve
  // yanıtı AKITARAK geri yazar. Tamponlama yok: ajan koşusu SSE'si bayt bayt
  // görünmeli (onay bekleri koşu ortasında sorulur, sonunda değil).
  // `body`: istek gövdesi ZATEN okunmuştur (handle → readBody; gövde dispatch'e
  // metin olarak girer). Bu yüzden istek akışı burada pipe EDİLMEZ — boşalmış
  // bir akışı iletmek yukarı akışı sonsuza kadar bekletirdi (ağ geçidi gövdeyi
  // bekler, koşu hiç başlamaz). Gövde tampondan yazılır.
  function proxyGateway(req, res, target, body) {
    return new Promise((resolve) => {
      const info = typeof gatewayInfo === 'function' ? gatewayInfo() : null;
      const base = info && info.base ? String(info.base) : '';
      if (!base) { jsonOut(res, 503, { error: 'sağlayıcı ağ geçidi hazır değil' }); resolve(); return; }
      let host = '';
      let port = 0;
      try {
        const u2 = new URL(base);
        host = u2.hostname;
        port = Number(u2.port) || (u2.protocol === 'https:' ? 443 : 80);
      } catch { jsonOut(res, 503, { error: 'ağ geçidi adresi çözülemedi' }); resolve(); return; }
      // Başlıklar SÜZÜLÜR: hop-by-hop ve tarayıcıya özgü başlıklar taşınmaz;
      // ağ geçidinin jetonu (Authorization) olduğu gibi iletilir.
      const headers = {};
      for (const [k, v] of Object.entries(req.headers || {})) {
        const key = String(k).toLowerCase();
        if (key === 'host' || key === 'connection' || key === 'keep-alive' ||
            key === 'transfer-encoding' || key === 'upgrade' || key === 'te' ||
            key === 'proxy-authorization' || key === 'proxy-connection' ||
            key === 'origin' || key === 'referer' || key === 'cookie' ||
            key === 'x-remote-token') continue;
        headers[key] = v;
      }
      const up = http.request({ host, port, method: req.method, path: target, headers }, (upRes) => {
        const outHeaders = Object.assign({}, upRes.headers, { 'Cache-Control': 'no-store' });
        delete outHeaders['content-length'];
        try { res.writeHead(upRes.statusCode || 502, outHeaders); } catch { /* soket kapalı */ }
        upRes.pipe(res);
        res.on('close', () => { try { up.destroy(); } catch { /* yoksay */ } });
        upRes.on('end', resolve);
        upRes.on('error', () => { try { res.end(); } catch { /* yoksay */ } resolve(); });
      });
      up.on('error', (e) => {
        if (!res.headersSent) jsonOut(res, 502, { error: 'ağ geçidine ulaşılamadı: ' + String((e && e.message) || e) });
        else { try { res.end(); } catch { /* yoksay */ } }
        resolve();
      });
      try {
        if (typeof body === 'string' && body.length) up.write(body);
        up.end();
      } catch { /* yazım hatası: 'error' yolu yanıtı kapatır */ }
    });
  }

  async function command(kind, payload) {
    if (onCommand) {
      const r = await onCommand(kind, payload || {});
      return r === undefined ? { ok: true } : r;
    }
    if (kind === 'send' && onSend) {
      await onSend(String((payload && payload.text) || ''));
      return { ok: true };
    }
    return { ok: false, error: 'komut bu oturumda desteklenmiyor: ' + kind };
  }

  // query — salt-okuma sorguları (dosya listesi/okuma, terminal kuyruğu, derin
  // arama). onQuery verilmezse null döner ve sunucu 501 yanıtlar: telefon
  // "desteklenmiyor" görür, sessiz boş liste değil.
  async function query(kind, payload) {
    if (typeof onQuery !== 'function') return null;
    const r = await onQuery(kind, payload || {});
    return r === undefined ? { ok: true } : r;
  }

  // ── çekirdek: HTTP'den bağımsız istek işleme ───────────────────────────
  //
  // dispatch — isteği yanıta çeviren TEK yol. LAN sunucusu (aşağıdaki adaptör)
  // ve relay istemcisi (dışa bağlanan public yol) buradan geçer; böylece jeton
  // kapısı, CSRF/köken kapıları, boyut sınırları, komut doğrulaması ve sayaçlar
  // iki yolda AYNI davranır. Kopya yol yok.
  //   istek: { method, path, headers, body, ip }
  //   yanıt: { status, headers, body } — ya da { sse: true } (yalnız LAN:
  //          canlı akış açık bir sokete bağlıdır; relay uzun-yoklama kullanır).
  async function dispatch(inReq) {
    const method = String((inReq && inReq.method) || 'GET').toUpperCase();
    const headers = inReq && inReq.headers && typeof inReq.headers === 'object' ? inReq.headers : {};
    const body = inReq && typeof inReq.body === 'string' ? inReq.body : '';
    const ip = String((inReq && inReq.ip) || '?');
    const u = new URL(String((inReq && inReq.path) || '/'), 'http://127.0.0.1');
    const path = u.pathname;

    // Görünüm seçimi İSTEĞİN GELDİĞİ KANALA bağlıdır (istek yoluna değil):
    // LAN → gerçek masaüstü arayüzü; genel bağlantı (relay) → kompakt telefon
    // sayfası. Relay akış taşımadığı için masaüstü sayfası orada çalışamaz.
    const viaRelay = ip.startsWith('relay:');
    // Kimlik bir kez çözülür; aşağıdaki tüm kapılar (okuma profili, komut,
    // köprü, ağ geçidi) aynı sonucu kullanır — kopya doğrulama yok.
    const auth = authInfo(headers);

    // ── statik: giriş sayfası + arayüz varlıkları (jetonsuz — VERİ taşımaz) ──
    if (path === '/' || path === '/index.html') {
      // Okuma profili cihazı tam masaüstü köprüsünü almaz; kompakt okuma
      // sayfasına düşer (köprü yazma yetkisi taşımaz).
      if (auth.device && auth.device.profile === 'read') return page();
      return viaRelay ? page() : desktopPage();
    }
    if (path === '/phone') return page();
    if (path === '/manifest.webmanifest') return send(200, 'application/manifest+json; charset=utf-8', PHONE_MANIFEST);
    if (path === '/icon.svg') return send(200, 'image/svg+xml', PHONE_ICON);

    // ── eşleştirme + oturum çerezi: #t= parçası cihaz jetonuna döner ──
    //
    // İki yol:
    //   • global `token` (QR) → yalnız eşleştirme penceresinde; cihaz kaydı
    //     açar, profil (`full`/`read`) ve ömür yazar, cihaz jetonu verir.
    //   • cihaz jetonu/çerezi → oturumu tazeler; profil DEĞİŞTİRİLEMEZ.
    if (path === '/__auth') {
      if (method !== 'POST') return json(405, { error: 'POST gerekli' });
      if (!originOk(headers)) return json(403, { error: 'köken reddedildi' });
      if (throttled(ip)) return json(429, { error: 'çok fazla hatalı jeton — sonra deneyin' });
      const presented = headerTokenFrom(headers);
      const cookiePresented = cookieFrom(headers, AUTH_COOKIE);
      const requested = String(headers['x-remote-profile'] || u.searchParams.get('profile') || '').toLowerCase();
      let d = null;
      let issued = null;
      if (presented && token && safeEqual(presented, token)) {
        if (now() > pairingUntil) {
          noteFail(ip);
          return json(403, { error: 'eşleştirme süresi doldu — masaüstünde QR yenileyin' });
        }
        issued = issueDevice(ip, headers['user-agent'], requested === 'read' ? 'read' : 'full');
        d = issued.device;
      } else {
        d = deviceByToken(presented) || deviceByToken(cookiePresented);
        if (!d) {
          noteFail(ip);
          return json(403, { error: 'jeton geçersiz' });
        }
        // Profil yükseltme yok: mevcut profil neyse o kalır (read → full olmaz).
        // Ömür de uzamaz: cihaz jetonu ilk eşleştirmedeki mutlak bitişe bağlı.
        issued = issueDevice(d.ip, d.agent, d.profile, true);
        d = issued.device;
      }
      noteOk(ip);
      const secureAttr = viaRelay ? '; Secure' : '';
      const setCookie = `${AUTH_COOKIE}=${encodeURIComponent(issued.token)}; Path=/; HttpOnly; SameSite=Strict${secureAttr}`;
      return send(200, 'application/json; charset=utf-8', JSON.stringify({
        ok: true,
        deviceToken: issued.token,
        deviceId: d.id,
        profile: d.profile,
        expiresAt: d.expiresAt,
        pairingUntil,
      }), { 'Set-Cookie': setCookie });
    }

    // Arayüz varlıkları: yalnız LAN masaüstü arayüzü içindir; genel bağlantıda kapalı.
    if (path === remoteUi.BRIDGE_PATH) {
      return viaRelay ? json(403, { error: 'masaüstü köprüsü genel bağlantıda kapalı' }) : js(remoteUi.bridgeJs());
    }
    if (path === remoteUi.CSS_PATH) {
      return viaRelay ? json(403, { error: 'masaüstü arayüzü genel bağlantıda kapalı' }) : css(remoteUi.remoteCss());
    }
    const uiFile = remoteUi.asset(path);
    if (uiFile) {
      return viaRelay ? json(403, { error: 'masaüstü arayüzü genel bağlantıda kapalı' }) : send(200, uiFile.type, uiFile.body);
    }

    // ── sağlayıcı ağ geçidi proxy'si (/__gw/… — HttpOnly çerez / başlık ile) ──
    if (path === GW_PREFIX || path.startsWith(GW_PREFIX + '/')) {
      if (throttled(ip)) return json(429, { error: 'çok fazla hatalı jeton — sonra deneyin' });
      if (!auth.ok) {
        noteFail(ip);
        return json(403, { error: 'jeton geçersiz' });
      }
      if (auth.device && auth.device.profile === 'read') {
        return json(403, { error: 'okuma profili: sağlayıcı ağ geçidi kapalı' });
      }
      noteOk(ip);
      if (viaRelay) return json(403, { error: 'ağ geçidi proxy bu kanalda kapalı' });
      if (method !== 'GET' && method !== 'HEAD' && !originOk(headers)) {
        return json(403, { error: 'köken reddedildi' });
      }
      const target = (path.slice(GW_PREFIX.length) || '/') + u.search;
      requests++;
      device(ip, 'request', headers['user-agent']);
      lastSeen = Date.now();
      return { proxy: target };
    }

    // ── jeton kapısı (köprü uçları + tüm /api yolları) ──
    if (path !== '/__ipc' && path !== '/__events' && !path.startsWith('/api/')) {
      return json(404, { error: 'yol yok' });
    }
    if ((path === '/__ipc' || path === '/__events') && viaRelay) {
      return json(403, { error: 'köprü ucu genel bağlantıda kapalı' });
    }
    if (throttled(ip)) return json(429, { error: 'çok fazla hatalı jeton — sonra deneyin' });
    if (!auth.ok) {
      noteFail(ip);
      return json(403, { error: 'jeton geçersiz' });
    }
    // Okuma profili masaüstü köprüsünü ve olay akışını KULLANMAZ: köprü tüm
    // IPC yüzeyini taşır, profil kapısı kanal kanal denetlenemez. Telefon
    // okuma için /api/* sorgularını kullanır (aşağıda serbest).
    if (auth.device && auth.device.profile === 'read' && (path === '/__ipc' || path === '/__events')) {
      return json(403, { error: 'okuma profili: masaüstü köprüsü kapalı' });
    }
    noteOk(ip);

    // ── köprü olay akışı: masaüstü arayüzünün `window.remona.onX` abonelikleri.
    if (path === '/__events') {
      if (method !== 'GET') return json(405, { error: 'GET gerekli' });
      return { sse: true, events: true };
    }

    // ── köprü çağrısı: `window.remona.<yöntem>` → ana süreçteki IPC işleyicisi.
    if (path === '/__ipc') {
      if (method !== 'POST') return json(405, { error: 'POST gerekli' });
      if (!/^application\/json\b/i.test(String(headers['content-type'] || ''))) {
        return json(415, { error: 'Content-Type: application/json gerekli' });
      }
      if (!originOk(headers)) return json(403, { error: 'köken reddedildi' });
      if (body.length > BRIDGE_BODY) return json(413, { error: 'gövde çok büyük' });
      let msg = null;
      try { msg = JSON.parse(body || '{}'); } catch { msg = null; }
      if (!msg || typeof msg !== 'object') return json(400, { error: 'JSON gövde gerekli' });
      const channel = String(msg.channel || '');
      if (!channel) return json(400, { error: 'channel gerekli' });
      if (typeof invoke !== 'function') return json(501, { error: 'köprü bu oturumda bağlı değil' });
      if (LOCAL_ONLY_CHANNELS.has(channel) || !ALLOWED_BRIDGE_CHANNELS.has(channel)) {
        return json(403, { error: 'kanal uzaktan erişime kapalı: ' + channel });
      }
      const args = Array.isArray(msg.args) ? msg.args : [];
      lastSeen = Date.now();
      requests++;
      device(ip, 'request', headers['user-agent']);
      if (msg.oneway === true) {
        // Tek yön (`ipcRenderer.send` karşılığı): sonuç beklenmez, hata yutulur.
        try { await invoke(channel, args); } catch { /* tek yön */ }
        return json(200, { ok: true });
      }
      try {
        const value = await invoke(channel, args);
        return json(200, { ok: true, value: jsonSafe(value) });
      } catch (e) {
        // invoke hatası HTTP hatası DEĞİLDİR: ipcRenderer.invoke da sözü
        // reddeder; istemci tarafı bunu reddedilen söze çevirir.
        return json(200, { ok: false, error: String((e && e.message) || e) });
      }
    }

    // Canlı akış sokete bağlıdır: LAN adaptörü SSE'ye çevirir; relay yolu
    // 501 döner ve telefon yoklamaya düşer (page bunu zaten yapar).
    if (path === '/api/events') return { sse: true };

    if (path === '/api/state') {
      if (method !== 'GET') return json(405, { error: 'GET gerekli' });
      lastSeen = Date.now();
      requests++;
      device(ip, 'request', headers['user-agent']);
      const waitParam = u.searchParams.get('wait');
      const revParam = u.searchParams.get('rev');
      if (waitParam && revParam !== null && Number(revParam) === rev) {
        const waitMs = Math.min(25000, Math.max(500, Number(waitParam) || 15000));
        return new Promise((resolve) => {
          const waiter = {
            resolve: (res) => { stateWaiters.delete(waiter); resolve(res); },
            timer: null,
          };
          waiter.timer = setTimeout(() => {
            stateWaiters.delete(waiter);
            resolve(json(200, publicState()));
          }, waitMs);
          stateWaiters.add(waiter);
        });
      }
      return json(200, publicState());
    }

    // ── okuma sorguları: dosya gezme/okuma · terminal kuyruğu · derin arama ──
    // Hepsi SALT OKUR; asıl iş ana süreçte/renderer'da yapılır (onQuery).
    if (QUERIES[path] && method === 'GET') {
      lastSeen = Date.now();
      requests++;
      device(ip, 'request', headers['user-agent']);
      const kind = QUERIES[path];
      const payload = {
        path: String(u.searchParams.get('path') || ''),
        chatId: String(u.searchParams.get('chat') || ''),
        q: String(u.searchParams.get('q') || '').slice(0, 200),
      };
      try {
        const r = await query(kind, payload);
        if (r === null) return json(501, { error: 'sorgu bu oturumda desteklenmiyor: ' + kind });
        if (r.ok === false) return json(403, { ok: false, error: r.error || 'sorgu reddedildi' });
        return json(200, Object.assign({ ok: true }, r));
      } catch (e) { return json(500, { ok: false, error: String((e && e.message) || e) }); }
    }

    // ── durum değiştiren POST'lar: tek komut tablosu + tek doğrulayıcı ──
    const kind = COMMANDS[path];
    if (kind) {
      if (auth.device && auth.device.profile === 'read') {
        return json(403, { error: 'okuma profili: komut gönderilemez' });
      }
      if (method !== 'POST') return json(405, { error: 'POST gerekli' });
      if (!/^application\/json\b/i.test(String(headers['content-type'] || ''))) {
        return json(415, { error: 'Content-Type: application/json gerekli' });
      }
      if (!originOk(headers)) return json(403, { error: 'köken reddedildi' });
      if (body.length > MAX_BODY) return json(413, { error: 'gövde çok büyük' });
      let parsed = {};
      try { parsed = JSON.parse(body || '{}') || {}; } catch { parsed = null; }
      if (!parsed || typeof parsed !== 'object') return json(400, { error: 'JSON gövde gerekli' });
      const v = validateCommand(kind, parsed);
      if (!v.ok) return json(400, { error: v.error });
      // F07 — onay yalnız GÜNCEL işlem özetine ve BİR KEZ uygulanır. İstemci
      // ekranda gördüğü hash'i gönderir; kanıt/özet değiştiyse ya da aynı özet
      // daha önce uygulandıysa komut renderer'a HİÇ gitmez.
      let approvalKey = '';
      if (kind === 'approve') {
        const st = publicState();
        if (v.payload.kind === 'tool') {
          const cur = st.pending.tool.find((a) => a.id === v.payload.approvalId);
          if (!cur) return json(409, { error: 'onay bekleyen işlem yok — kart kapanmış olabilir' });
          approvalKey = cur.summaryHash;
        } else {
          if (!st.pending.plan || !st.pending.plan.summaryHash) return json(409, { error: 'onay bekleyen plan yok' });
          approvalKey = st.pending.plan.summaryHash;
        }
        if (!v.payload.summaryHash) {
          return json(409, { error: 'summaryHash gerekli — işlem özetini inceleyin' });
        }
        if (v.payload.summaryHash !== approvalKey) {
          return json(409, { error: 'işlem özeti değişti — kanıtı yeniden inceleyin' });
        }
        if (appliedApprovals.has(approvalKey)) {
          return json(409, { error: 'bu işlem özeti zaten onaylandı — tekrar uygulanmaz' });
        }
      }
      lastSeen = Date.now();
      device(ip, 'request', headers['user-agent']);
      if (kind === 'send') {
        sends++;
        lastSendAt = Date.now();
        lastSendText = String(v.payload.text || '').slice(0, 80);
        device(ip, 'send', headers['user-agent']);
      }
      try {
        const r = await command(kind, v.payload);
        if (r && r.ok === false) {
          return json(FAIL_STATUS[kind] || 400, { ok: false, error: r.error || 'uygulanamadı' });
        }
        if (kind === 'approve' && approvalKey) markApplied(approvalKey);
        return json(200, Object.assign({ ok: true }, v.echo || {}, (r && r.data !== undefined) ? { data: r.data } : {}));
      } catch (e) { return json(500, { error: String((e && e.message) || e) }); }
    }

    return json(404, { error: 'yol yok' });
  }

  // ── LAN adaptörü: dispatch sonucunu sokete yazar ───────────────────────
  //
  // NOT: istemcinin gönderdiği IP/başlık bilgisi ASLA güvenilmez — cihaz
  // kimliği ve jeton freni soketin gerçek adresinden hesaplanır. Relay
  // yolunda gerçek telefon IP'si relay tarafından ayrı başlıkla taşınır ve
  // orada `relay:` ön ekiyle ayrı sayılır.
  function writeOut(res, out) {
    res.writeHead(out.status, out.headers);
    res.end(out.body);
  }
  function jsonOut(res, code, obj) { writeOut(res, json(code, obj)); }

  async function handle(req, res) {
    const ip = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '');
    // ── eş adresi kapısı: "internete AÇILMAZ" sözü ─────────────────────────
    // Sunucu tüm arayüzlere bağlanır (makinede birden çok ağ arayüzü olabilir
    // ve telefonun hangisinden geleceği önceden bilinmez), kabul ise yalnız
    // loopback/özel/aynı-ağ adreslerdendir. Kapı jeton kapısından ÖNCE
    // çalışır: genel bir arayüze düşen tarama/deneme trafiği jeton denemesi
    // bile yapamaz. Kural tek kaynakta: providers/security.js.
    if (!peerAllowed(ip, localAddresses())) {
      notePeerBlock(ip);
      jsonOut(res, 403, { error: 'yalnız yerel ağdan bağlanılabilir' });
      return;
    }
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    // Canlı akışlar yalnız LAN'da: SSE açık soket ister.
    //   /api/events → kompakt telefon sayfasının durum akışı,
    //   /__events   → masaüstü arayüzünün olay akışı (window.remona.onX).
    if (u.pathname === '/api/events' || u.pathname === '/__events') {
      if (throttled(ip)) return jsonOut(res, 429, { error: 'çok fazla hatalı jeton — sonra deneyin' });
      const auth = authInfo(req.headers);
      if (!auth.ok) {
        noteFail(ip);
        return jsonOut(res, 403, { error: 'jeton geçersiz' });
      }
      if (u.pathname === '/__events' && auth.device && auth.device.profile === 'read') {
        return jsonOut(res, 403, { error: 'okuma profili: masaüstü köprüsü kapalı' });
      }
      noteOk(ip);
      if (u.pathname === '/api/events') sse(req, res, ip, auth);
      else eventSse(req, res, ip, auth);
      return;
    }
    // Gövde tavanı yola göre: köprü yolu ek/görsel ve tüm depo taşır.
    const isBridgeCall = u.pathname === '/__ipc';
    const isUpload = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH';
    let body = '';
    if (isUpload) {
      // Gövde HER ZAMAN okunur (yazılmayan istek soketi askıda bırakırdı).
      const raw = await readBody(req, isBridgeCall ? BRIDGE_BODY : MAX_BODY);
      if (raw === null) return jsonOut(res, 413, { error: 'gövde çok büyük' });
      body = raw;
    }
    const out = await dispatch({ method: req.method, path: req.url || '/', headers: req.headers, body, ip });
    // Ağ geçidi proxy'si: yanıt AKAR (ajan koşusu SSE'si). Tamponlamak koşuyu
    // bitene kadar görünmez kılardı; bu yüzden dispatch sonucu sokete pipe edilir.
    if (out && out.proxy) { await proxyGateway(req, res, out.proxy, body); return; }
    writeOut(res, out);
  }

  return {
    // start — sunucuyu başlatır (opt-in). Zaten çalışıyorsa durumu döner.
    start(preferredPort = 0) {
      if (server) return Promise.resolve(status());
      token = newToken();
      pairingUntil = now() + Math.max(1, Number(pairingTtlMs) || PAIRING_TTL_MS);
      rev = 0;
      devices.clear();
      tokens.clear();
      appliedApprovals.clear();
      fails.clear();
      return new Promise((resolve, reject) => {
        // İşleyici hatası SESSİZ kalmamalı: eskiden yanıt boş kapanıyordu ve
        // istemci "200 + boş gövde" görüyordu (JSON çözümü anlamsız bir hata
        // veriyordu). Şimdi günlüğe yazılır ve 500 döner.
        const srv = http.createServer((req, res) => {
          handle(req, res).catch((e) => {
            log('istek işlenemedi (' + String((req && req.url) || '') + '): ' + String((e && e.message) || e));
            try {
              if (res.headersSent) res.end();
              else jsonOut(res, 500, { error: 'sunucu hatası' });
            } catch { /* yoksay */ }
          });
        });
        srv.on('error', (e) => { server = null; reject(e); });
        srv.listen(preferredPort, '0.0.0.0', () => {
          server = srv;
          port = srv.address().port;
          startedAt = Date.now();
          lastSeen = 0;
          log('mobil uzaktan: http://' + lanAddress() + ':' + port + ' (jetonlu, yalnız LAN)');
          resolve(status());
        });
      });
    },
    // stop — sunucuyu kapatır, SSE istemcilerini düşürür ve jetonu geçersiz kılar.
    stop() {
      return new Promise((resolve) => {
        if (!server) return resolve(status());
        const srv = server;
        server = null;
        token = '';
        pairingUntil = 0;
        devices.clear();
        tokens.clear();
        appliedApprovals.clear();
        for (const c of Array.from(clients)) { try { c.end(); } catch { /* yoksay */ } }
        clients.clear();
        for (const c of Array.from(eventClients)) { try { c.end(); } catch { /* yoksay */ } }
        eventClients.clear();
        for (const w of Array.from(stateWaiters)) {
          try { clearTimeout(w.timer); w.resolve(json(200, publicState())); } catch { /* yoksay */ }
        }
        stateWaiters.clear();
        const done = () => resolve({ running: false, url: '', readUrl: '', token: '', port: 0, pairingUntil: 0, ready: false, seen: 0, requests, sends, rev: 0, devices: [], clients: 0, live: false });
        try { srv.close(done); } catch { done(); }
      });
    },
    // refresh — jetonu döndürür (eski QR ve eski SSE bağlantıları geçersiz).
    refresh() {
      if (!server) return status();
      token = newToken();
      pairingUntil = now() + Math.max(1, Number(pairingTtlMs) || PAIRING_TTL_MS);
      // QR yenileme tüm cihaz oturumlarını kapatır: eski telefon yeni görevi
      // göremez. Tek cihazı kapatmak için `revoke(id)` kullanılır.
      devices.clear();
      tokens.clear();
      // appliedApprovals BİLEREK temizlenmez: QR yenileme cihaz oturumlarını
      // kapatır ama aynı işlem özetinin yeniden onaylanmasını açmaz. Yalnız
      // sunucu start/stop ile sıfırlanır.
      lastSeen = 0;
      rev++;
      for (const c of Array.from(clients)) { try { c.end(); } catch { /* yoksay */ } }
      clients.clear();
      for (const c of Array.from(eventClients)) { try { c.end(); } catch { /* yoksay */ } }
      eventClients.clear();
      for (const w of Array.from(stateWaiters)) {
        try { clearTimeout(w.timer); w.resolve(json(200, publicState())); } catch { /* yoksay */ }
      }
      stateWaiters.clear();
      log('mobil uzaktan: jeton yenilendi (eski bağlantı geçersiz)');
      return status();
    },
    // revoke — TEK cihazı iptal eder. Cihaz jetonu silinir, açık SSE bağlantısı
    // kapanır ve QR jetonu döner: eski cihaz ne eski QR ne eski oturumla yeni
    // görevi görebilir. Diğer cihazların oturumları korunur.
    revoke(deviceId) {
      if (!server) return status();
      const id = String(deviceId || '').trim();
      if (!id) return status();
      let key = '';
      for (const [k, d] of devices) if (d && d.id === id) { key = k; break; }
      if (!key) return status();
      dropDevice(key);
      token = newToken();
      pairingUntil = now() + Math.max(1, Number(pairingTtlMs) || PAIRING_TTL_MS);
      rev++;
      log('mobil uzaktan: cihaz iptal edildi (' + id + ')');
      return status();
    },
    // broadcast — renderer yeni durum yayınladı: bağlı telefonlara it.
    broadcast,
    // pushEvent — ana süreçteki renderer olayını bağlı arayüzlere it
    // (masaüstü arayüzünün `window.remona.onX` abonelikleri buradan beslenir).
    pushEvent,
    // bridgeClients — açık köprü olay akışı sayısı (panel sayaçları için).
    bridgeClients: () => eventClients.size,
    status,
    lanAddress,
    token: () => token,
    // Relay ve testler için: HTTP'siz istek yolu (aynı jeton/CSRF/komut kapıları).
    dispatch: (req) => dispatch(req || {}),
    // testler için: sunucu adresi
    _server: () => server,
  };
}

module.exports = { createRemote, lanAddress, safeEqual, mobilePage, PHONE_MANIFEST, PHONE_ICON, IDLE_READY_MS, STATE_MESSAGES, THROTTLE_FAILS, THROTTLE_MS };
