# Güvenlik kayıtları: redaksiyon, destek paketi ve silme

Bu belge B08'in ("Kayıtları temizle ve sil") sözleşmesini yazar. Kaynak dosyalar
`0.9.22` ağacındaki hâlidir.

## 1. Redaksiyon politikası

Sır maskeleme TEK uygulamadır: `providers/redact.js`. Günlük (`logger.js`) ve
redakte destek paketi (`providers/support-bundle.js`) aynı modülü çağırır; ikinci
bir desen listesi yoktur.

Maskelenen biçimler (`[MASKED]` ile değiştirilir):

| Biçim | Örnek |
|---|---|
| Sağlayıcı anahtarı | `sk-…`, `sk-proj-…`, `sk-ant-…`, `sk-rmn-…`, `sk-SENTINEL-…` |
| Bearer jetonu | `Authorization: Bearer …`, çıplak `Bearer …` |
| OS kasası zarfı | `enc:v1:<base64>` |
| Alan ataması | `apiKey`, `api_key`, `token`, `accessToken`, `refreshToken`, `secret`, `password`, `pwd`, `customSearchKey`, `session_key` |
| yetkilendirme başlığı | `authorization: Basic …` / `Bearer …` (değerin tamamı) |
| URL kimlik bilgisi | `https://kullanıcı:parola@host` |
| Özel anahtar bloğu | `-----BEGIN … PRIVATE KEY-----` |
| Diğer sağlayıcılar | `ghp_…`, `xox?-…`, `AKIA…`, `AIza…`, `sk_live_…` |

İlke "şüphede maskele"dir; buna karşın kısa/ilgisiz dizeler (`sk-learn`,
`task-123`, `Bearer token belgesi`) DEĞİŞMEZ. Her dosya yazımından önce
`logger.js` → `sanitizeText()` sırası: kontrol karakterlerini katla, sonra
redakte et. Ana süreçteki `appLogLine` ayrıca maskeler; böylece arayüz günlük
kuyruğu ve destek paketi de aynı maskeyi görür.

**Bilinçli istisna.** `providers:export` (Sağlayıcıları dışa aktar) kullanıcının
açıkça istediği ANAHTAR YEDEĞİDİR; dosya kaydetme penceresi "dosya API
anahtarlarını içerir" uyarısını taşır. Bu yol B08 kapsamında DEĞİŞTİRİLMEZ;
`tools/secrets-check.mjs` turun anahtarı geri getirdiğini ayrıca sınar.
Redakte paket ise ayrı yoldur: `app:supportBundle`.

## 2. Redakte destek/tanı paketi

`providers/support-bundle.js` saf Node'dur (Electron yok, zip bağımlılığı yok);
ana süreç yol, sürüm, günlük kuyruğu ve koşu özetini geçirir. Paket JSON'u
`0600` ile atomik yazılır (tmp + rename).

İçerik:

| Alan | Ne var | Ne yok |
|---|---|---|
| `app` | sürüm, platform, mimari, Node/Electron sürümü | — |
| `config` | beyaz liste: tema, model, izin modu/profili, çalışma alanı yolu, terminal/tarayıcı genişliği…; sır adlı alanlar `[MASKED]` | otomasyon istemleri, bilinmeyen alanlar |
| `providers` | `id`, `name`, `baseUrl`, ilk model kimliği, model sayısı, `hasKey` | API anahtarı, OAuth jetonu (varsa `[MASKED]`) |
| `logs` | son 200 satır, maskeli | maskesiz sır |
| `runs` | `runId`, `chatId`, `v`, boyut, tarih; sohbet başına sayı | istem, cevap, araç çıktısı |
| `redactions` | yapılan maskeleme sayısı | — |

`contents` bloğu sohbet/istem/cevap/ek/anahtar alanlarının **varsayılan olarak
dışarıda** olduğunu açıkça yazar. Paket çevrimdışıdır; model çağırmaz.

## 3. Silme kapsamı

`providers/store.js` içindeki saf yardımcılar + `app:deleteRecords`, sohbeti ve
TÜREVLERİNİ tek çağrıda siler. Sohbet ağacı alt ajan çocuklarını da kapsar.
İşlem idempotenttir: ikinci koşu sıfır sayaç döner, hata değil.

| Türev | Kaynak / kapsam |
|---|---|
| Sohbet kaydı | `store.json` (`chat` + `sub.parentId` çocukları) |
| Koşu defteri | `<çalışma alanı>/.remona/runs/<chat>` dosyaları |
| Ekler | `userData/attachments/<ek-id>.*` (yalnız o sohbetin kimlikleri) |
| Hatırlama girdileri | `<çalışma alanı>/.remona/recall/<chat>.*` |
| Bellek girdileri | `<çalışma alanı>/.remona/memory/<chat>.*` + `memory.md` içindeki `chat:<id>` etiketli satırlar |
| Arama önbelleği | `userData/search-cache/*.json`, `*.tmp` |
| Sağlayıcı | kayıt + model önbelleği (`models`) + son test (`lastTest`) |

Sınırlar:

- Yalnız verilen kökün İÇİNDEKİ yollar silinir; `..`, mutlak yol ve kök reddedilir.
  Boş yol kabul EDİLMEZ (boş yol süreç cwd'sine çözülürdü).
- `search-cache` dizini adı doğrulanır; başka dizin adı verilirse hiçbir şey
  silinmez.
- Sağlayıcı yedeği (`providers.json.bak-*`) SİLİNMEZ: kurtarma yoludur.
- Proje belleği ortaktır. `memory.md` yalnız `chat:<id>` etiketli satırları
  kaybeder; etiketsiz proje notları korunur.

## 4. Gizlilik sınırları (dürüst notlar)

- Arama/sayfa önbelleği sohbete göre anahtarlanmaz (sorgu sha1'i). Bu yüzden
  sohbet silinince önbellek bütünüyle boşaltılır: gizlilik, isabetten önce gelir.
- Hatırlama katmanı kalıcı bir indeks yazmaz; `recall-search` store.json'dan
  türetir. Silmede bellek içi kopya (`dropCache`) ayrıca düşürülür.
- Sağlayıcı yedeği silinmediği için eski kayıt/anahtar, yedek penceresi
  dönene kadar diskte kalabilir. Bu bilinçli bir kurtarma tercihidir. Aynı
  şekilde `store.json.bak-*.gz` anlık görüntüleri silinen sohbeti bir sonraki
  yedek rotasyonuna kadar taşıyabilir; bunlar bu rutinin kapsamı DIŞINDADIR.
- Paket bir kez kullanıcının diskinin dışına çıktıysa geri çağrılamaz; alıcıya
  geçmiş kopyaların geri alınamayacağı söylenir (plan §05, Veri ömrü).
- `app:supportBundle` / `app:deleteRecords` hedefli IPC'dir; `preload.js` ve
  `shared/remona-api.js` bu çalışmanın dosya sahipliği dışında olduğu için
  arayüz/uzak yüzeye açılması ayrı iş paketidir.

## 5. Doğrulama

`node tools/secrets-check.mjs` şunları sınar: redaksiyon matrisi, rastgele
`sk-SENTINEL-…` ile günlük/paket sentinel kapısı, gerçek anahtar yedeğinin turu,
silme türev sayacı + ikinci koşu (idempotent) + `..`/boş yol sınırı.
