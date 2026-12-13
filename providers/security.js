// reMona — güvenlik politikaları (SAF katman; Electron bilmez).
//
// Neden ayrı modül: bu kararlar hem ana süreçte (IPC kapıları, <webview>
// sertleştirme, uzak sunucu eşi) hem de testlerde AYNI biçimde yürümeli.
// main.js Electron'a bağlı olduğu için oradaki bir yardımcı
// tools/security-check.mjs tarafından koşulamazdı; kural burada durur, iki
// çağrı yeri (main + remote/mcp) tek tanımı paylaşır.
//
// Kapsam:
//   1) Dosya AÇMA politikası — shell.openPath'e verilen yol çalıştırılabilir
//      bir dosyaysa "aç" onu BAŞLATIR. Model çıktısından türeyen bir yol
//      (araç kartı) bu yüzden çalıştırma primitifi olmamalıdır.
//   2) Hassas dosya önizlemesi — .env/özel anahtar/kimlik deposu içeriği
//      renderer'a HİÇ taşınmaz (ajan tarafındaki kapıyla aynı sınıflandırıcı).
//   3) <webview> partition adı — uygulamanın ürettiği adlar dışında profil
//      açılamaz (sohbet silme temizliği de aynı kapıyı kullanır).
//   4) Uzak denetim eşi — sunucu 0.0.0.0'a bağlanır, kabul ise yalnız
//      loopback/özel/aynı-ağ adreslerdendir ("İNTERNETE AÇILMAZ" sözü).
'use strict';

const path = require('path');

// ─────────────────────────────────────────────────────── 1) dosya açma ----

// Çalıştırılabilir uzantılar: işletim sistemi bunları "aç" ile BAŞLATIR
// (çift tıklama eşdeğeri). Kabuk betikleri, kısayollar ve kayıt defteri
// dosyaları da bu ailedendir: bir .lnk hedefini, bir .reg ise içe aktarmayı
// tetikler — yani "göster" değil "çalıştır" demektir.
const EXEC_EXTS = new Set([
  // Windows yürütülebilirleri
  '.exe', '.com', '.scr', '.pif', '.cpl', '.msc', '.msi', '.msp', '.mst',
  // Windows kabuk betikleri / kısayollar / kayıt
  '.bat', '.cmd', '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.js', '.jse',
  '.wsf', '.wsh', '.hta', '.lnk', '.url', '.reg', '.inf', '.scf', '.chm',
  '.appref-ms', '.application', '.gadget', '.job', '.jar',
  // POSIX / çok platformlu
  '.sh', '.bash', '.zsh', '.ksh', '.run', '.desktop', '.appimage', '.command',
  '.py', '.pyw', '.pl', '.rb', '.php', '.app', '.dmg',
]);

// dirOpenPolicy — dizinler daima açılır (kabuk gezgini); dosyalar uzantıya
// göre ayrılır. Sözleşme:
//   { action: 'open' }   → shell.openPath
//   { action: 'reveal' } → shell.showItemInFolder (klasörde göster, ÇALIŞTIRMA)
//   { action: 'deny', error }
function fileOpenAction(abs, opts = {}) {
  const target = String(abs == null ? '' : abs).trim();
  if (!target) return { action: 'deny', error: 'yol boş' };
  if (opts.isDirectory === true) return { action: 'open' };
  const name = path.basename(target);
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : '';
  if (EXEC_EXTS.has(ext)) {
    return { action: 'reveal', reason: `çalıştırılabilir dosya (${ext}) — klasörde gösterildi` };
  }
  // POSIX yürütme biti: uzantı .txt olsa da çalıştırılabilir bir dosyadır.
  const mode = Number(opts.mode);
  if (Number.isFinite(mode) && (mode & 0o111) !== 0 && process.platform !== 'win32') {
    return { action: 'reveal', reason: 'çalıştırma biti açık — klasörde gösterildi' };
  }
  return { action: 'open' };
}

// ────────────────────────────────────────────── 2) hassas dosya önizleme ----

// isSensitiveAbsolute — MUTLAK yolu ajanın sınıflandırıcısına verir. Tek
// kaynak provider/agent.js'tir (`.env`, `id_rsa`, `.ssh/…`, `credentials.json`
// …); iki ayrı liste tutmak er ya da geç ayrışırdı. Tembel `require`: agent.js
// ağır bir modüldür ve bu dosya ondan bağımsız yüklenebilmeli (test).
function isSensitiveAbsolute(abs) {
  const p = String(abs == null ? '' : abs).trim();
  if (!p) return false;
  try {
    const { isSensitivePath } = require('./agent');
    return isSensitivePath(p.replace(/\\/g, '/')) === true;
  } catch {
    // Sınıflandırıcı yüklenemezse GÜVENLİ taraf: içerik gösterilmez.
    return true;
  }
}

// ─────────────────────────────────────────────────── 3) webview profili ----

// Tarayıcı paneli profilleri: sohbet başına kalıcı partition + genel 'browser'.
// Ad UYGULAMA tarafından üretilir; renderer'dan gelen keyfi bir ad (uygulamanın
// kendi oturumuna ya da başka bir profile bağlanmak için) kabul edilmez.
// `remona-video`: video panelinin Player kabuğu. AYRI tutulur — tarayıcı
// profilini paylaşsaydı panel sayfası ile gezinilen siteler aynı çerez kabında
// buluşurdu. Ad yine burada sabittir: renderer yalnız bu üç adı seçebilir.
const PARTITION_RE = /^persist:(remona-chat-[A-Za-z0-9._-]{1,80}|remona-video|browser)$/;

function browserPartitionOk(name) {
  return PARTITION_RE.test(String(name == null ? '' : name));
}

// ────────────────────────────────────────────── 4) uzak denetim eş adresi ----
//
// Sunucu tüm arayüzlere bağlanır (0.0.0.0): makinede birden çok ağ arayüzü
// olabilir ve telefon hangisinden geleceği önceden bilinmez. "Yalnız LAN"
// sözü bu yüzden BAĞLAMA değil KABUL kapısıyla tutulur: jeton kapısından önce
// eş adresi denetlenir. Kablolu/yabanci bir ağdan (otel, kurumsal WAN, NAT
// arkasından yayınlanmış masaüstü) gelen istek 403 alır.

function normalizeIp(ip) {
  let s = String(ip == null ? '' : ip).trim().toLowerCase();
  if (s.startsWith('::ffff:')) s = s.slice(7);           // IPv4-mapped
  const zone = s.indexOf('%');                            // fe80::1%eth0
  if (zone >= 0) s = s.slice(0, zone);
  return s;
}

function ipv4Parts(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  return parts.some((n) => n > 255) ? null : parts;
}

// isPrivateIpv4 — RFC1918 + loopback + link-local + CGNAT (100.64/10: taşıyıcı
// NAT ve Tailscale gibi özel ağlar burada yaşar).
function isPrivateIpv4(ip) {
  const p = ipv4Parts(ip);
  if (!p) return false;
  const [a, b] = p;
  if (a === 127 || a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 0) return true;                                // bu makine
  return false;
}

// isPrivateIpv6 — loopback, link-local (fe80::/10) ve ULA (fc00::/7).
function isPrivateIpv6(ip) {
  const s = normalizeIp(ip);
  if (!s.includes(':')) return false;
  if (s === '::1' || s === '::' || s === '0:0:0:0:0:0:0:1') return true;
  const head = s.split(':')[0] || '';
  const v = parseInt(head || '0', 16);
  if (!Number.isFinite(v)) return false;
  if ((v & 0xffc0) === 0xfe80) return true;                // fe80::/10
  if ((v & 0xfe00) === 0xfc00) return true;                // fc00::/7
  return false;
}

// sameIpv4Network — iki adres aynı /24'te mi. "Aynı ağdaki telefon" sözünün
// ölçüsü budur: kendi adreslerimizden biriyle aynı /24 ancak yerel bir bağdır.
// (Yönlendiriciler aynı yerel ağı neredeyse her zaman /24 olarak dağıtır;
// /16'lık kurumsal ağlarda da komşu /24 kabul edilir — jeton kapısı zaten
// arkasındadır, buradaki kapı "internete açık olma" hâlini keser.)
function sameIpv4Network(a, b) {
  const x = ipv4Parts(a);
  const y = ipv4Parts(b);
  if (!x || !y) return false;
  return x[0] === y[0] && x[1] === y[1] && x[2] === y[2];
}

// peerAllowed — gelen bağlantının eş adresi kabul edilebilir mi?
//   localAddrs: makinenin kendi adresleri (remote.lanAddress benzeri liste) —
//   verilmezse yalnız özel aralıklar geçer.
function peerAllowed(ip, localAddrs = []) {
  const s = normalizeIp(ip);
  if (!s) return false;
  if (s.includes(':')) return isPrivateIpv6(s);
  if (isPrivateIpv4(s)) return true;
  for (const a of Array.isArray(localAddrs) ? localAddrs : []) {
    if (!ipv4Parts(a)) continue;
    if (isPrivateIpv4(a)) continue;  // zaten yukarıda kabul edilirdi
    if (sameIpv4Network(s, a)) return true;
  }
  return false;
}

module.exports = {
  EXEC_EXTS,
  PARTITION_RE,
  fileOpenAction,
  isSensitiveAbsolute,
  browserPartitionOk,
  peerAllowed,
  normalizeIp,
  isPrivateIpv4,
  isPrivateIpv6,
  sameIpv4Network,
};
