// reMona — English dictionary, part 3: strings added by the i18n UI itself
// (Ayarlar → Dil paneli; renderer/i18n-panel.js).
//
// NEDEN AYRI PARÇA: bu metinler panelin KENDİSİNE ait — çeviri sisteminin
// kendi arayüzü. Diğer diller bunları çevirmeyebilir; geri zinciri İngilizce'ye
// düşer, yani panel her dilde okunur kalır.
'use strict';

(function (root, factory) {
  const dict = factory();
  if (typeof module === 'object' && module.exports) module.exports = dict;
  else {
    root.I18N_DICTS = root.I18N_DICTS || {};
    root.I18N_DICTS.en = Object.assign(root.I18N_DICTS.en || {}, dict);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  return {
    "Dil ve bölge": "Language & region",
    "Dil": "Language",
    "Arayüz dili": "Interface language",
    "kaynak dil": "source language",
    "metin": "strings",
    "Arayüz dilini seçin. Kaynak dil Türkçe; çevrilmemiş metinler İngilizceye, o da yoksa Türkçeye döner. Seçim anında uygulanır ve bu cihazda saklanır.":
      "Choose the interface language. The source language is Turkish; untranslated strings fall back to English, then to Turkish. The choice applies immediately and is stored on this device.",
    "Varsayılan dil İngilizcedir. Yeni bir dil eklemek için shared/locales altına sözlük dosyası koymak yeterlidir; kod değişmez.":
      "English is the default language. To add a language, drop a dictionary file under shared/locales — no code changes are needed.",

    // ── sır kasası uyarısı — Ayarlar → Genel → Güvenlik (renderer/app.js) ──
    "OS kasası kullanılamıyor: API anahtarları 0600 izinli düz metin dosyasında saklanıyor. Linux'ta bir anahtar zinciri (gnome-libsecret / kwallet) kurun; dosya yalnız bu kullanıcı tarafından okunabilir.":
      "OS keyring unavailable: API keys are stored in a plain-text file with 0600 permissions. Install a keyring (gnome-libsecret / kwallet) on Linux; the file is readable only by this user.",
    "Bazı kayıtlı sırlar bu oturumda çözülemedi (bozuk zarf ya da başka kullanıcı). İlgili anahtarları yeniden girin.":
      "Some stored secrets could not be decrypted in this session (corrupt envelope or a different user). Re-enter the affected keys.",

    // ── yan panel sekme şeridi (standart) ────────────────
    "Sekme ara": "Search tabs",
    "Sekme ara…": "Search tabs…",
    "Paneli genişlet": "Expand panel",
    "Paneli geri al": "Restore panel width",
    "Tüm sekmeleri kapat": "Close all tabs",
    "Son kapatılanlar": "Recently closed",
    "Açık sekmeler": "Open tabs",
    "Sekme bulunamadı.": "No tabs found.",
    "Web sayfası açın ve önizleyin.": "Open and preview a web page.",
    "Komut çalıştırın ve çıktıyı görün.": "Run commands and view output.",
    "Uygulamayı inceleyin ve hata ayıklayın.": "Inspect and debug the app.",
    "Araç çıktılarını ve dosyaları önizleyin.": "Preview tool output and files.",
    "Planları ve üretilen çıktıları açın.": "Open plans and generated artifacts.",
    "Çalışan ajanları ve tuttukları dosyaları görün.": "See running agents and the files they hold.",
    "Değişenleri, farkı ve commit'i yönetin.": "Review changes, diffs, and commits.",

    // ── native uygulama menüsü (macOS) — main.js installPlatformMenu ──────
    // Türkçe'de menü etiketi sözcük sırası ister ("reMona Hakkında"), İngilizce
    // tersini ister ("About reMona"); bu yüzden ad bir DEĞİŞKEN olarak geçer.
    "{0} Hakkında": "About {0}",
    "Hizmetler": "Services",
    "{0} Gizle": "Hide {0}",
    "Diğerlerini Gizle": "Hide Others",
    "Hepsini Göster": "Show All",
    "{0} Kapat": "Quit {0}",
    "Düzenle": "Edit",
    "Geri Al": "Undo",
    "Yinele": "Redo",
    "Kes": "Cut",
    "Kopyala": "Copy",
    "Yapıştır": "Paste",
    "Biçimiyle Yapıştır": "Paste and Match Style",
    "Tümünü Seç": "Select All",
    "Yakınlaştırmayı Sıfırla": "Reset Zoom",
    "Yakınlaştır": "Zoom In",
    "Uzaklaştır": "Zoom Out",
    "Tam Ekran": "Toggle Full Screen",
    "Pencere": "Window",
    "Pencereyi Kapat": "Close Window",
    "Tüm Pencereleri Öne Getir": "Bring All to Front",
  };
});
