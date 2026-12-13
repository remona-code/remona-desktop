// reMona — veri dizini çözümü (TEK kaynak; Electron'suz).
//
// Neden ayrı dosya: Electron'un `app.getPath('userData')` değeri PLATFORM
// BAĞIMLIDIR (Windows: %APPDATA%, macOS: ~/Library/Application Support,
// Linux: $XDG_CONFIG_HOME ya da ~/.config). Aynı veri — sağlayıcı depoları,
// API anahtarları, sohbetler, MCP yapılandırması — hem masaüstü uygulaması
// hem de `remona` komutu tarafından OKUNMALI. Yolu iki yerde yazarsak
// (Electron'da ve komutta) Linux/macOS'ta sessizce iki ayrı kurulum doğar:
// kullanıcı CLI'da girer, uygulama anahtarı görmez (ya da tersi).
//
// Bu modül Electron'un çözümünü BİREBİR yansıtır ve saf Node'dur — komut
// satırı (macOS/Linux/Windows) Electron kurmadan aynı dizini bulur.
//
// Uygulama `app.setPath('userData', paths.userData())` çağırarak Electron'un
// kendi önbelleğini (Cache, Cookies, Partitions) de aynı köke bağlar; böylece
// iki tarafın bildiği kök tanımı tek yerde durur.
'use strict';

const os = require('os');
const path = require('path');

// Electron, package.json `productName`ini userData dizin adı olarak kullanır
// (yoksa `name`). Bu değer neye değişirse değişsin `remona-desktop` iç katmanı
// sabittir — sürüm geçişlerinde veri taşınmaz.
const PRODUCT = 'reMona';
const DATA_DIR = 'remona-desktop';

// Aynı Electron sürümünden gelen `app.getPath('userData')` çözümünün
// Electron'suz karşılığı. Bağımlılıklar (platform/ortam/ev dizini) enjekte
// edilir: denetim her üç platformu KALICI makine değiştirmeden sınar.
function userDataRoot(opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const env = o.env || process.env;
  const home = o.home || os.homedir();

  // Test/paralel kurulum kancası (bkz. main.js): dışarıdan verilen kök
  // olduğu gibi kullanılır — ürün adı EKLENMEZ, çünkü Electron'da da
  // setPath ile verilen değer userData'nın kendisidir.
  const override = String(env.REMONA_USER_DATA || o.userData || '').trim();
  if (override) return override;

  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), PRODUCT);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', PRODUCT);
  // Linux ve diğerleri: XDG tabanlı dizinler (freedesktop kuralı).
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), PRODUCT);
}

// Uygulama katmanı: <userData>/remona-desktop
function dataDir(opts) {
  return path.join(userDataRoot(opts), DATA_DIR);
}

// Tek çağrıda tüm türetilmiş yollar. Anahtar adları Electron'daki karşılıklarıyla
// aynı kavramı taşır; ana süreçte ve komutta BİREBİR aynı yol üretilir.
function all(opts) {
  const userData = userDataRoot(opts);
  const data = path.join(userData, DATA_DIR);
  return {
    userData,
    data,
    store: path.join(data, 'store.json'),        // sohbetler + yapılandırma
    providers: path.join(data, 'providers.json'), // sağlayıcılar + anahtarlar + OAuth
    mcp: path.join(data, 'mcp.json'),            // kullanıcı katmanı MCP sunucuları
    attachments: path.join(data, 'attachments'),
    screenshots: path.join(data, 'screenshots'),
    downloads: path.join(data, 'downloads'), // gömülü tarayıcının indirme klasörü
    logs: path.join(data, 'logs'),
    updates: path.join(data, 'updates.json'),
  };
}

// Eski kurulum yolu göçü kaldırıldı; imza arayüz/denetim uyumluluğu için korunur.
function migrate() {
  return [];
}

module.exports = {
  PRODUCT,
  DATA_DIR,
  userDataRoot,
  dataDir,
  all,
  migrate,
};
