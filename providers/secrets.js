// reMona — sır kasası (OS anahtar zinciri / DPAPI / Keychain / libsecret).
//
// Neden ayrı modül: `safeStorage` YALNIZ Electron ana sürecinde ve YALNIZ
// `app.whenReady()` sonrasında kullanılabilir (ölçüldü: Windows'ta ready
// öncesi `isEncryptionAvailable()` false). Sağlayıcı deposu ise modül yüklenir
// yüklenmez kurulur (CLI da aynı sınıfı kullanır). Bu yüzden kasa TEMBEL
// çözülür: her çağrıda Electron'a sorulur, hazır değilse `available()` false
// döner ve depo düz metin geri dönüşüne düşer.
//
// Zarf biçimi: `enc:v1:<base64>` — sürüm etiketi ileride anahtar/kodlama
// değişirse göçü mümkün kılar. Şifreli değer çözülemezse (başka kullanıcı,
// bozuk zarf, kasa yok) çağıran değeri SİLER değil, kilitli olarak korur.
'use strict';

const PREFIX = 'enc:v1:';

// Tembel Electron çözümü: CLI/denetim betiklerinde `require('electron')`
// modül değil yol dizesi döner; bu durumda kasa yoktur (düz metin geri dönüşü).
let cached;
function electronSafeStorage() {
  if (cached !== undefined) return cached;
  try {
    const e = require('electron');
    cached = (e && typeof e === 'object' && e.safeStorage) ? e.safeStorage : null;
  } catch {
    cached = null;
  }
  return cached;
}

function isSealed(value) {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

// createVault — testlerde enjekte edilebilen sır kasası.
// `override` verilirse olduğu gibi kullanılır (bkz. tools/secrets-check.mjs).
function createVault(override) {
  if (override) return override;
  return {
    available() {
      try {
        const ss = electronSafeStorage();
        return !!(ss && ss.isEncryptionAvailable && ss.isEncryptionAvailable());
      } catch {
        return false;
      }
    },
    backend() {
      try {
        const ss = electronSafeStorage();
        if (!ss) return '';
        // Linux'ta anlamlıdır (gnome_libsecret/kwallet/basic_text); diğer
        // platformlarda yoktur ya da boş döner.
        return typeof ss.getSelectedStorageBackend === 'function'
          ? String(ss.getSelectedStorageBackend() || '')
          : '';
      } catch {
        return '';
      }
    },
    seal(plain) {
      const ss = electronSafeStorage();
      if (!ss || !ss.isEncryptionAvailable()) throw new Error('OS kasası kullanılamıyor');
      const buf = ss.encryptString(String(plain));
      return PREFIX + buf.toString('base64');
    },
    open(sealed) {
      const ss = electronSafeStorage();
      if (!ss || !ss.isEncryptionAvailable()) throw new Error('OS kasası kullanılamıyor');
      if (!isSealed(sealed)) throw new Error('zarf biçimi geçersiz');
      return ss.decryptString(Buffer.from(sealed.slice(PREFIX.length), 'base64'));
    },
    diagnostic() {
      return diagnosticForVault(this);
    },
  };
}

function diagnosticForVault(vault) {
  let available = false;
  let backend = '';
  try {
    available = !!(vault && typeof vault.available === 'function' && vault.available());
  } catch { available = false; }
  try {
    backend = (vault && typeof vault.backend === 'function') ? String(vault.backend() || '') : '';
  } catch { backend = ''; }
  const weak = !available || backend === 'basic_text';
  let warning = '';
  if (!available) {
    warning = 'OS anahtar kasası kullanılamıyor — API anahtarları ve OAuth jetonları düz metin kaydedilir';
  } else if (backend === 'basic_text') {
    warning = 'Linux libsecret/kwallet bulunamadı (basic_text arka ucu) — sırlar kalıcı anahtar olmadan zayıf korunuyor';
  }
  return { available, backend, weak, warning };
}

module.exports = { PREFIX, isSealed, createVault, diagnosticForVault };
