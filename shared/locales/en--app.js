// reMona — English dictionary, part 4: renderer/app.js'in çalışma anı metinleri.
//
// NEDEN AYRI: app.js en büyük modüldür (toast'lar, boş durumlar, panel
// başlıkları, mobil köprü satırları). Parça parça tutmak gözden geçirmeyi
// kolaylaştırır ve en.js'i (arayüz iskelesi) temiz bırakır.
//
// Kural: yalnız KULLANICIYA GÖRÜNEN metin. Denetim/kapı metinleri, kod
// parçaları, model istemleri ve protokol dizeleri dışarıda.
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
    // ── durum / koşu satırları ────────────────────────────────────────────
    "Yeniden başlat": "Restart",
    "adım sınırı": "step limit",
    "tekrarlı çağrı": "repeated call",
    "bu koşuda hep izin ver": "always allow in this run",
    "Yalnız plan": "Plan only",
    "koşuya iletildi · okundu": "delivered to run · read",
    "koşuya iletildi": "delivered to run",
    "(düşünme:": "(thinking:",
    "Sistem notu": "System note",
    "önizle": "preview",
    "Keşif": "Explore",
    "düzenleme": "edit",
    "tarayıcı işlemi": "browser action",
    "görev": "task",
    "bilgisayar işlemi": "computer action",
    "web kaydı": "web record",
    "(bağlam": "(context",
    "açılıp kapanma": "opening and closing",
    "açılıp kapanması": "opening and closing",
    "şu anki modu yeniden uygulamak": "re-apply the current mode",
    "yükleme:": "loading:",
    "sayfa hazır değil (yükleniyor)": "page not ready (loading)",
    "ilk açıldığında hangi ekran boyutunda açılsın": "which screen size it opens with",
    "akış gerçekten sessizleşti": "the stream really went quiet",
    "modül bağlanmadı": "module not attached",
    "due'su dolmuş": "its due time has passed",

    // ── model / sağlayıcı ─────────────────────────────────────────────────
    "Bağlam penceresi (token)": "Context window (tokens)",
    "Görsel girdi kabul eder": "Accepts image input",
    "1M token başına giriş · çıkış fiyatı": "input · output price per 1M tokens",
    "Ücretsiz kullanım": "Free usage",
    "Ücretsiz": "Free",
    "takılma": "stall",
    "henüz imleç yok": "no cursor yet",
    "erişilemiyor": "unreachable",
    "birkaç seçenekten birini seç": "pick one of a few options",
    "model yok — Ayarlar → Model ayarları": "no model — Settings → Model settings",
    "Bu model artık listede yok — sağlayıcı silinmiş ya da model kapatılmış. Ayarlar → Model ayarları'ndan düzelt.":
      "This model is no longer in the list — the provider was deleted or the model was turned off. Fix it in Settings → Model settings.",
    "Kayıtlı varsayılan model listede değil — Ayarlar → Model ayarları'ndan düzelt":
      "The saved default model is not in the list — fix it in Settings → Model settings",
    "Yeni sohbetlerin modeli — başlamış sohbetler kendi modelini korur":
      "Model for new chats — started chats keep their own model",
    "Yeni sohbetlerin eforu. Seçenekler modellerin bildirdiği seviyelerden":
      "Effort for new chats. The options come from the levels the models report",
    "Etkin model sağlayıcısı bulunamadı (Ayarlar → Model ayarları)":
      "No active model provider found (Settings → Model settings)",
    "Konsol adresi yok — Ayarlar → Model ayarları": "No console address — Settings → Model settings",
    "Bağlantı kaydı:": "Connection record:",
    "· Anahtar kayıtlı": "· Key saved",
    "· Ajan için ETKİN": "· ACTIVE for the agent",
    "· Kapalı": "· Off",

    // ── ayarlar / bildirim ────────────────────────────────────────────────
    "Ayarlar kaydedildi": "Settings saved",
    "Hedef modu (Goal Mode) hazırlandı — görevinizi yazıp gönderin.":
      "Goal Mode is ready — write your task and send it.",
    "Görev hedefi": "Task goal",
    "Bu hedef her coder turunda modele hatırlatılır. Boş bırakıp Tamam derseniz hedef kaldırılır.":
      "This goal is reminded to the model on every coder turn. Leave it empty and press OK to remove it.",
    "Hedef kaydedildi — her turda modele hatırlatılacak":
      "Goal saved — it will be reminded to the model on every turn",
    "Hedef kaldırıldı": "Goal removed",

    // ── bağlam sıkıştırma ─────────────────────────────────────────────────
    "Sıkıştırılacak konuşma geçmişi bulunmuyor.": "There is no conversation history to compact.",
    "Bağlam geçmişi sıkıştırılıyor…": "Compacting the context history…",
    "Lütfen konuşma geçmişimizi ve şimdiye kadar varılan teknik durumu özetleyerek bağlamı sıkıştır (compact context).":
      "Please summarize our conversation history and the technical state reached so far, and compact the context (compact context).",

    // ── sesli dikte ───────────────────────────────────────────────────────
    "Sesli dikte bu ortamda desteklenmiyor.": "Voice dictation is not supported in this environment.",
    "Sesli dikte durduruldu.": "Voice dictation stopped.",
    "Dinleniyor… (Ctrl+Shift+M ile bitir)": "Listening… (Ctrl+Shift+M to finish)",
    "Sesli dikte:": "Voice dictation:",
    "mikrofon erişimi yok": "no microphone access",
    "Mikrofon başlatılamadı:": "Could not start the microphone:",

    // ── ajan ağacı / yan soru ─────────────────────────────────────────────
    "Ajan Mimarisi & Akış Ağacı": "Agent Architecture & Flow Tree",
    "Ajan mimarisi akış ağacı açıldı": "Agent architecture flow tree opened",
    "Modelden yanıt metni alınamadı.": "Could not get response text from the model.",
    "Soru ve yanıt sohbete eklendi.": "Question and answer added to the chat.",
    "Yanıt panoya kopyalandı.": "Reply copied to the clipboard.",
    "Yanıt kopyalandı": "Reply copied",
    "Kopyalanamadı": "Could not copy",

    // ── geri alma / yineleme ──────────────────────────────────────────────
    "Konuşma geri alındı": "Conversation reverted",
    "dosya değişmedi": "no file changed",
    "Koşu sürerken sıfırlanamaz — önce durdurun":
      "Cannot reset while a run is in progress — stop it first",
    "geri alınmış": "reverted",
    "Bu noktada zaten duruyorsunuz — şeritten \"Yinele\" ile geri getirebilirsiniz":
      "You are already at this point — use \"Redo\" in the strip to bring it back",
    "Sıfırlama için bağlantı/çalışma alanı gerekli": "A connection/workspace is required to reset",
    "silinecek sonraki kayıt vardı": "there were later records to delete",
    "Geri alınacak değişiklik yoktu": "There were no changes to revert",
    "Sıfırlanamadı:": "Could not reset:",
    "Yinelenecek bir geri alma yok": "There is no undo to redo",
    "Koşu sürerken yinelenemez — önce durdurun":
      "Cannot redo while a run is in progress — stop it first",
    "Yineleme için bağlantı/çalışma alanı gerekli": "A connection/workspace is required to redo",
    "Geri alma geri getirildi — iletiler ve dosyalar eski hâlinde":
      "Undo restored — messages and files are back to their previous state",
    "Sıfırlanacak bir sohbet yok": "There is no chat to reset",
    "Sıfırlanacak koşu yok — dosya değiştiren bir yanıt bulunamadı":
      "There is no run to reset — no reply that changed files was found",
    "Geri al: son turu sıfırla": "Undo: reset the last turn",
    "Bir adım daha geri git (Ctrl+Alt+Z)": "Go one more step back (Ctrl+Alt+Z)",
    "Dosyaları ve iletileri geri al (Ctrl+Alt+Z)": "Revert files and messages (Ctrl+Alt+Z)",
    "geri al sıfırla revert undo": "revert undo reset revert undo",
    "Yinele: geri almayı geri getir": "Redo: bring back the undo",
    "İletiler ve dosyalar eski hâline döner (Ctrl+Alt+Y)":
      "Messages and files return to their previous state (Ctrl+Alt+Y)",
    "Geri almayı kesinleştir": "Keep the undo permanently",
    "Yineleme imkânını kapat (gerçek istem gönderince kendiliğinden olur)":
      "Turn off redo (happens automatically when you send a real prompt)",
    "kesinleştir commit onayla kalıcı": "keep commit confirm permanent",
    "Koşu sürerken mesaj düzenlenemez — önce durdurun":
      "A message cannot be edited while a run is in progress — stop it first",
    "Emin misin? Dosyalar geri yazılacak, sonraki iletiler geri alınacak — tekrar tıkla":
      "Are you sure? Files will be written back and later messages reverted — click again",
    "Tekrar tıkla: sonraki iletiler geri alınır, dosyalar geri yüklenir (Yinele ile geri getirilebilir)":
      "Click again: later messages are reverted and files restored (bring them back with Redo)",

    // ── plan onayı / kuyruk ───────────────────────────────────────────────
    "Koşu sürerken plan onaylanamaz — önce durdurun":
      "The plan cannot be approved while a run is in progress — stop it first",
    "Plan kapatıldı — mod:": "Plan closed — mode:",
    "Onay koşuya iletilemedi": "The approval could not be delivered to the run",
    "Onay iletilemedi:": "Approval not delivered:",
    "Yanıt koşuya iletilemedi": "The reply could not be delivered to the run",
    "Yanıt iletilemedi:": "Reply not delivered:",
    "Hemen gönder": "Send now",
    "@ bağlam · / komutlar": "@ context · / commands",
    "başla": "start",
    "şu an": "now",

    // ── komut paleti / kısayol yardımı ────────────────────────────────────
    "Yeni coder görevi": "New coder task",
    "Yeni coder görevi:": "New coder task:",
    "coder görev": "coder task",
    "aranabilir yardım": "searchable help",
    "kısayol klavye yardım shortcut": "shortcut keyboard help shortcut",
    "Kodu refactor et ve temizle": "Refactor and clean up the code",
    "Birim test senaryoları yaz": "Write unit test scenarios",
    "Terminal veya projedeki hatayı onar": "Fix the error in the terminal or the project",
    "Kodu veya mimariyi adım adım açıkla": "Explain the code or the architecture step by step",
    "Dokümantasyon ve JSDoc ekle": "Add documentation and JSDoc",
    "Güvenlik ve temiz kod incelemesi yap": "Run a security and clean-code review",
    "Çalışma alanı hafızası ve bellek notlarını yönet":
      "Manage workspace memory and memory notes",
    "learn bellek memory hafıza kural": "learn memory memory memory rule",
    "Özerk hedef döngüsü: sonuca varana dek devam et":
      "Autonomous goal loop: keep going until it concludes",
    "goal hedef özerk autonomous gorev": "goal goal autonomous autonomous task",
    "Düşünme eforunu maksimuma çıkar (Max Reasoning)":
      "Turn reasoning effort up to maximum (Max Reasoning)",
    "Bağlam geçmişini özetle ve sıkıştır": "Summarize and compact the context history",
    "Git paneli ve değişiklik farklarını aç": "Open the Git panel and the change diffs",
    "Sesli dikteyi aç/kapat (Ctrl+Shift+M)": "Toggle voice dictation (Ctrl+Shift+M)",
    "Hızlı yan soru çekmecesini aç": "Open the quick side-question drawer",
    "Ajan yaşam döngüsü ve yürütme mimarisi ağacını aç":
      "Open the agent lifecycle and execution architecture tree",
    "Terminal: aç/kapat": "Terminal: open/close",
    "bu sohbetin kabuğu — proje klasöründe": "this chat's shell — in the project folder",
    "Automations: zamanlanmış görevler": "Automations: scheduled tasks",
    "Ayarlar → Görevler": "Settings → Tasks",
    "otomasyon zamanlanmış görev automations cron takvim":
      "automation scheduled task automations cron calendar",
    "Plugin Marketplace: eklentiler": "Plugin Marketplace: plugins",
    "Ayarlar → Eklentiler (çalışma alanı eklenti kodu)":
      "Settings → Plugins (workspace plugin code)",
    "eklenti plugin marketplace uzantı addon extension":
      "plugin plugin marketplace extension addon extension",
    "Yeni proje (klasör seç)": "New project (choose a folder)",
    "seçilen klasör proje olur": "the chosen folder becomes a project",
    "proje klasör yeni grup": "project folder new group",
    "proje klasör grup": "project folder group",
    "bu projede aç": "open in this project",
    "proje görev yeni coder": "project task new coder",
    "Zamanlanmış görev:": "Scheduled task:",
    "görev · yeni görev kur": "task · set up a new task",
    "bu projeye bağlı yeni görev kur": "set up a new task tied to this project",
    "görev otomasyon zamanlanmış proje": "task automation scheduled project",
    "bu projeye görev kur": "set up a task for this project",
    "sohbet aç geçiş": "open chat switch",
    "Pini kaldır": "Unpin",
    "Arşivden çıkar": "Unarchive",

    // ── iş akışları ───────────────────────────────────────────────────────
    "Özellik ekle": "Add a feature",
    "keşif → plan → uygulama → doğrulama": "explore → plan → implement → verify",
    "Hata ayıkla": "Debug",
    "belirti → kök neden → düzeltme → doğrulama": "symptom → root cause → fix → verify",
    "Test ekle": "Add tests",
    "mevcut testleri bul → boşlukları kapat → koştur":
      "find existing tests → close gaps → run them",
    "İş akışı ekle": "Add a workflow",

    // ── bilgisayar kullanımı / izin ───────────────────────────────────────
    "şu an AÇIK — kapatmak için tıkla, sağ tık ayarları açar":
      "currently ON — click to turn off, right-click opens settings",
    "şu an KAPALI — açmak için tıkla, sağ tık ayarları açar":
      "currently OFF — click to turn on, right-click opens settings",
    "Bu platformda bilgisayar kullanımı yok (yalnız Windows).":
      "Computer use is not available on this platform (Windows only).",
    "Bilgisayar kullanımı açık — yalnız \"Full access\" modunda etkin":
      "Computer use is on — active only in \"Full access\" mode",
    "Bilgisayar kullanımı kapatıldı": "Computer use turned off",
    "Full access'te özel durum onayı açık — hassas dosyalar (.env, anahtarlar) yine sorulur":
      "Sensitive-case approval is on in Full access — sensitive files (.env, keys) are still asked about",
    "Full access'te özel durum onayı KAPALI — bu modda onay kartı çıkmaz (yıkıcı komut reddi ve klasör sınırı sürer)":
      "Sensitive-case approval is OFF in Full access — no approval card appears in this mode (destructive-command rejection and the folder boundary still apply)",

    // ── dosya / çalışma alanı ─────────────────────────────────────────────
    "Eşleşen satır yok": "No matching line",
    "Klasör seç (bu klasör bir proje olur)": "Choose a folder (this folder becomes a project)",
    "Yol kopyalandı": "Path copied",
    "Dışa aktarılacak sohbet yok": "No chat to export",
    "Sohbet JSON olarak kopyalandı": "Chat copied as JSON",
    "Dosya yolu yok": "No file path",
    "değişen dosyalar": "changed files",
    "Çalışma alanı:": "Workspace:",
    "Çalışma alanları": "Workspaces",
    "— aç ya da uygulamada aç": "— open or open in the app",
    "Çalışma alanı klasörü seç (henüz seçilmedi)": "Choose the workspace folder (not chosen yet)",
    "Coder çalışma alanı seç": "Choose the Coder workspace",
    "çalışma alanı": "workspace",

    // ── görsel üretimi ────────────────────────────────────────────────────
    "Kaydedildi · görsel üretimi açık": "Saved · image generation on",
    "Kaydedildi · anahtar veya uç nokta eksik": "Saved · key or endpoint missing",
    "Kaydedildi · görsel üretimi kapalı": "Saved · image generation off",
    "Görsel üretimi ayarları kaydedildi ve etkinleştirildi":
      "Image generation settings saved and enabled",
    "Görsel üretimi açıldı ancak API anahtarı/adres eksik":
      "Image generation turned on, but the API key/address is missing",
    "Görsel üretimi ayarları kaydedildi (kapalı)": "Image generation settings saved (off)",
    "Görsel üretimi açıldı — kullanmak için API anahtarı girin (Ayarlar → Görsel üretimi)":
      "Image generation turned on — enter an API key to use it (Settings → Image generation)",
    "Görsel üretimi kapatıldı": "Image generation turned off",
    "Görsel üretimi durumu değiştirilemedi:": "Could not change the image generation state:",
    "Görsel üretim API anahtarı silindi": "Image generation API key deleted",
    "Test görseli üretiliyor…": "Generating a test image…",
    "Test başarılı": "Test successful",
    "Görsel üretimi testi başarılı": "Image generation test succeeded",
    "görsel üretilemedi": "could not generate the image",
    "Görsel testi başarısız:": "Image test failed:",
    "MCP sekmesi açıldı ve görsel sunucu şablonu dolduruldu":
      "The MCP tab opened with the image server template filled in",

    // ── görevler ──────────────────────────────────────────────────────────
    "her gün": "every day",
    "duraklatıldı": "paused",
    "sıradaki:": "next:",
    "silinmiş proje": "deleted project",
    "(klasör bağlı değil)": "(no folder attached)",
    "Projesiz (genel çalışma alanı)": "No project (general workspace)",
    "Görevi aç/kapat": "Toggle the task",
    "başarılı": "successful",
    "Görevi sil": "Delete the task",
    "Görev koştu:": "Task ran:",
    "Görev koşamadı:": "Task could not run:",
    "İstem bu klasörde koşar:": "The prompt runs in this folder:",
    "Bu projeye klasör bağlı değil — Genel → Coder çalışma alanı kullanılır.":
      "No folder is attached to this project — the General → Coder workspace is used.",
    "Projesiz: görev genel çalışma alanında koşar.":
      "No project: the task runs in the general workspace.",
    "bağlantı hazır değil": "connection not ready",
    "koşu tamamlandı": "run completed",
    "görev koşusu:": "task run:",
    "bağlantı": "connection",

    // ── mobil köprü (telefon) ─────────────────────────────────────────────
    "giriş yap": "sign in",
    "Telefon bağlı": "Phone connected",
    "Sunucu kapalı": "Server off",
    "Telefon bu çalışma alanını sürüyor.": "The phone is driving this workspace.",
    "Telefon bağlı.": "Phone connected.",
    "· canlı bağlantı": "· live connection",
    "Köprüye bağlanınca genel adres ve QR burada görünür.":
      "Once connected to the bridge, the public address and QR code appear here.",
    "Genel bağlantı kapatıldı": "Public connection closed",
    "Genel bağlantı açılıyor — remona.net köprüsüne bağlanılıyor":
      "Opening the public connection — connecting to the remona.net bridge",
    "Köprü ucu http(s):// ile başlamalı": "The bridge endpoint must start with http(s)://",
    "Köprü ucu güncellendi": "Bridge endpoint updated",
    "Cihaz anahtarını yenile": "Refresh the device key",
    "Cihaz anahtarı yenilendi — eski genel adres geçersiz":
      "Device key refreshed — the old public address is invalid",
    "remona.net bağlantısı kopyalandı": "remona.net link copied",
    "Genel adres hazır değil — bağlantı kurulunca deneyin":
      "The public address is not ready — try once connected",
    "boş mesaj": "empty message",
    "o sohbet masaüstünde açık değil — önce açın":
      "that chat is not open on the desktop — open it first",
    "Telefondan mesaj alındı — koşuya/kuyruğa": "Message received from the phone — to the run/queue",
    "sağlayıcı seçili değil": "no provider selected",
    "mesaj gönderilemedi — masaüstünü denetleyin": "message could not be sent — check the desktop",
    "Telefondan mesaj alındı": "Message received from the phone",
    "karar verilmiş ya da onay yok": "already decided, or no approval pending",
    "canlı koşu yok (onay penceresi kapandı)": "no live run (the approval window closed)",
    "Telefondan izin verildi:": "Allowed from the phone:",
    "Telefondan reddedildi:": "Rejected from the phone:",
    "tam erişim": "full access",
    "önce planla": "plan first",
    "ayar alanı yok": "no settings field",
    "Telefondan ayar:": "Setting from the phone:",
    "Mobil uzaktan denetim durduruldu": "Mobile remote control stopped",
    "Sunucu açılamadı:": "Could not start the server:",
    "Mobil uzaktan denetim açıldı": "Mobile remote control turned on",
    "QR yenilendi — eski bağlantı geçersiz": "QR refreshed — the old link is invalid",
    "Bağlantı kopyalandı": "Link copied",
    "Bağlantı yok — önce başlatın": "No connection — start it first",
    "Telefon kullanıcı klasörünü de görebilir": "The phone can also see the user folder",
    "Telefon yalnız çalışma alanını görür": "The phone sees only the workspace",
    "Telefondan koşu durduruldu": "Run stopped from the phone",
    "Telefondan kaldığı yerden sürdürülüyor": "Resumed from the phone",
    "masaüstünde gönderilmemiş taslak var": "there is an unsent draft on the desktop",
    "proje bulunamadı": "project not found",
    "yeni sohbet açılamadı": "could not open a new chat",
    "Telefondan yeni sohbet açıldı —": "New chat opened from the phone —",
    "sohbet bulunamadı": "chat not found",
    "başlık gerekli": "title required",
    "koşu sürüyor — önce durdurun": "a run is in progress — stop it first",
    "Telefondan sohbet silindi": "Chat deleted from the phone",
    "koşu sürüyor": "run in progress",
    "Telefondan plan onaylandı —": "Plan approved from the phone —",
    "otomatik düzenle": "auto edit",
    "bekleyen izin yok (karar verilmiş olabilir)":
      "no pending permission (it may already be decided)",
    "kalıcı": "permanent",
    "bekleyen soru farklı (id eşleşmedi)": "the pending question is different (id did not match)",
    "bekleyen soru yok (yanıtlanmış olabilir)": "no pending question (it may already be answered)",
    "şu an ne yapıyor": "what is it doing now",
    "çalışıyor…": "working…",
    "denetim sürüyor": "control in progress",
    "sıradaki kaydı gönder": "send the next record",
    "Devam et": "Continue",
    // ── boş durum / hesap satırı ──────────────────────────────────────────
    "reMona hesabınızla giriş yapın — coder planı ana bağlantıdır.":
      "Sign in with your reMona account — the Coder plan is the primary connection.",
    "Kendi anahtarınızla ek sağlayıcı da ekleyebilirsiniz (Ayarlar → Model ayarları).":
      "You can also add extra providers with your own key (Settings → Model settings).",
    "platform kaydı yok": "no platform account",
  };
});
