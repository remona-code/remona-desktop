# Erişilebilirlik geçidi (C11)

Plan §11 C11 kabulü: **"Türkçe ve İngilizce ana akış klavye ve ekran okuyucuyla
tamamlanır. Sağdan sola görünüm ve %200 büyütme sınanır."**

Bu belge geçidin sözleşmesini yazar. Kapı: `npm run check:a11y`
(`tools/a11y-gate.mjs`, NIGHTLY, çevrimdışı, Electron'suz). Kapı ERGONOMİ
denetlemez; beş yüzeyin kaynak/sözleşme iddialarını ölçer. **Gerçek ekran
okuyucu ve gerçek %200 tarayıcı büyütmesi CANLI koşudur — bu kapı onları
koşmaz ve yeşil sonuç onların yerine geçmez.** Aşağıdaki "CANLI boşluk" listesi
bu yüzden zorunludur.

## Beş yüzey

| Yüzey | Kaynak | Klavye | ARIA / canlı durum | EN kapsamı | RTL | %200 |
|---|---|---|---|---|---|---|
| Başlangıç yolları (B09) | `renderer/app.js` `buildStartPaths` + `renderer/index.html` `#modalOnboard` | Geçti | Geçti | Geçti | Geçti | Geçti |
| Plan/ölçüt paneli (C01/C04) | `renderer/app.js` `RC_CRITERIA_STATUS` · `RC_TARGET_*` · `criteriaRow` | Geçti | Geçti | Geçti | Geçti | Geçti |
| Sonuç kartı (B06/C09) | `renderer/app.js` `resultcard-model` bloğu | Geçti | Geçti | Geçti | Geçti | Geçti |
| Geri alma önizlemesi (B10) | `renderer/app.js` `revertStripHTML`…`revertPreviewHTML` | Geçti | Geçti | Geçti | Geçti | Geçti |
| Dışa giden rapor (C06) | YALNIZ `cli/commands.js` `outbound` (renderer kartı YOK) | N/A | N/A | N/A | N/A | N/A |

C06 satırı bilinçli olarak N/A'dır: `docs/OUTBOUND-BAGLAM.md` "Renderer kartı
bu pakette yoktur" der; rapor `remona outbound <runId> [--json]` ile CLI'dan
okunur. CLI çıktısı düz metindir; ARIA/zoom sözleşmesi yoktur. Canlı arayüzde
dışa aktarım/izin reddinin karşılığı sonuç kartındaki **"İzin reddi"** satırıdır
ve `#messages` günlüğüyle duyurulur; ayrı bir sahte rapor yüzeyi uydurulmadı.

## Klavye haritası

| Yüzey | Tab | Enter / Space | Ok tuşları | Esc | Odak |
|---|---|---|---|---|---|
| B09 başlangıç yolları | Kartlar sırayla | Native düğme seçer | ↑/↓ kartlar arasında odağı taşır | Sihirbaz kapanmaz (ilk açılış, bloklayıcı istisna) | Yol seçilince ayrıntıdaki ilk alana; kapanışta açan öğeye |
| C01/C04 ölçütler | Ölçüt satırı → hedef yuvaları → panel | Native düğme açar | — | Önce açık hedef paneli, sonra satırlar, sonra kart katlanır | Panel gizlenirse odak ölçüt düğmesine döner |
| B06/C09 sonuç kartı | Başlık → satırlar → dosya/hedef düğmeleri | Native düğme açar/kapatır | — | Satır → kart katlanır | Odak kart içinde kalır (global Esc'e sızmaz) |
| B10 geri alma | Şerit → Yinele/kapat → diyalog | Native düğme / onay kutusu | — | Şerit değil; önizleme diyaloğu kapanır | `exitModal` odağı açan öğeye geri verir; Tab modal içinde döner |
| C06 CLI | Terminal | — | — | — | — |

Genel sözleşme: beş yüzeyde **role="button" taklidi yoktur**; bütün eylemler
native `<button type="button">` ya da `<a href>`dır. İkon-only düğmeler
`aria-label` veya `title` taşır (ör. `rv-x`, önizleme kapat, mesaj kopyala).
Her yeni sınıf global `button:focus-visible` halkasını alır; kart/ölçüt
sınıflarının ayrıca görünür odak kuralı vardır.

## ARIA ve canlı durum kuralları

1. **Durum değişimi canlı bölgeden duyurulur.**
   - `#messages` → `role="log" aria-live="polite" aria-relevant="additions text"`.
     Sonuç kartı bu ağacın içinde yeniden basılır; test kararı, izin reddi,
     eski kanıt ve tarayıcı kanıtı değişimleri buradan okunur.
   - `#obPathStatus` → `role="status" aria-live="polite"`.
   - `.rv-strip` (geri alma şeridi) → `role="status"`.
   - `#toasts` → `role="status" aria-live="polite"`.
2. **Renk tek başına sinyal değildir.** Sonuç kartı test kararını ve kanıt
   yokluğunu sözcükle de yazar (`doğrulandı`, `doğrulanmadı`, `başarısız`,
   `eski kanıt`, `test kanıtı yok`, `İzin reddi`).
3. **Diyalog sözleşmesi.** `#modalOnboard` ve `#modalRevertPreview`
   `role="dialog" aria-modal="true" aria-labelledby=…` taşır; `enterModal` odak
   tuzağını kurar, `exitModal` odağı geri verir. B10 önizlemesi Esc ile kapanır.
   B09 ilk açılış sihirbazı **bilinçli istisnadır**: ilk kurulumu yarıda bırakıp
   boş ekrana düşürmemek için Esc kapatmaz; "Daha sonra" düğmesi vardır.
4. **Ad.** İkon-only düğmelerin erişilebilir adı `aria-label`/`title`dan gelir;
   onay kutuları `<label>` içindedir; görüntülerin `alt` metni vardır.
5. **blocked/unknown.** Koşu `unknown_outcome`/`blocked` ile biterse hata metni
   `#messages` günlüğünde ve sonuç kartının `başarısız` kararında görünür.

## RTL politikası

`docs/I18N.md` kuralı aynen geçerlidir: **yalnız metin çevrilir; yerleşim
aynalanmaz.** Başlık çubuğu, SVG simgeler ve sürükleme bölgeleri LTR varsayar.

- Kök **LTR'de sabittir**. `renderer/app.js` `enforceLtrRoot()` dil değişiminde
  ve DOM gözlemcisinde kökü `dir="ltr"`ye geri alır; uygulama kökte
  `dir="rtl"` ZORLAMAZ.
- Kullanıcı/model içeriği taşıyan kaplar `dir="auto"` taşır: mesaj gövdeleri
  (`.msg-body` ×4 tür), besteci `#input`, ölçüt satırı ve hedef önizlemesi,
  tarayıcı adresi/adımları, geri alma şeridi ve önizleme satırları/farkları,
  plan geri bildirimi.
- Teknik alanlar bilinçli `dir="ltr"`: URL ve API anahtarı girişleri.
- **Bulgu (sahiplik dışı):** `shared/i18n.js` `applyDirection()` bugün
  ar/he/fa/ur için köke `dir="rtl"` yazıyor. C11 dosya sahipliği dışında olduğu
  için o modül değiştirilmedi; renderer kökü her girişte LTR'ye sabitler.
  Kalıcı çözüm o modülde `applyDirection`ın kök `dir`ini bırakmasıdır.

## %200 büyütme politikası

Statik kural (kapı bunu ölçer):

1. Beş yüzeyin içerik yazısı **göreli birimle** (`rem`) ölçeklenir; `.msg-body`,
   besteci, kart satırları, ölçüt/hedef, geri alma ve onboarding metinlerinde
   `font-size` `px` DEĞİLDİR. Tarayıcı büyütmesi CSS px'i de büyütür; göreli
   birim kök yazı tercihine de uyar.
2. İçerik kaplarında **sabit yükseklik yoktur**; `.rc-bmiss` `min-height`,
   geri alma diyaloğu `min(720px, 94vw)` kullanır.
3. Uzun yol/URL/kod parçaları **sarar** (`overflow-wrap: anywhere`); tek satır
   kırpma yalnız tam değeri `title` ile taşıyan teknik çiplerde (`.rv-file`,
   `.rc-bref`) kalır. Plan kartı açıklaması satır sınırıyla kırpılmaz.
4. Besteci metni tavanı aşınca kırpılmaz, kendi içinde kaydırılır
   (`overflow-y: auto`).
5. Gerçek %200 tarayıcı büyütmesi (Ctrl + `+` × iki) **CANLI** koşudur; bu
   statik kapı onun yerine geçmez.

## CANLI boşluk (dürüst liste)

Bu iş paketinde aşağıdakiler KOŞULMADI; yeşil kapı bunları kanıtlamaz:

1. **Ekran okuyucu** (NVDA/JAWS/VoiceOver) ile Türkçe ve İngilizce ana akışın
   uçtan uca tamamlanması. Ekran okuyucu otomasyonu yoktur; okuyucunun canlı
   bölge davranışı (özellikle `#messages` `role="log"` polite kuyruğu) gerçek
   okuyucuda dinlenmelidir.
2. **Gerçek %200 tarayıcı büyütmesi** (Electron penceresinde Ctrl + `+`).
   Metin taşması, odak kaybı ve modal yüksekliği gerçek pencerede görülmelidir.
3. En yakın gerçek uygulama koşusu `npm run check:i18n-live`'dır: izole
   `userData` ile Electron açar, dil kartına TIKLAYARAK ekran görüntüsü üretir.
   Ancak dil ve ekran görüntüsü sınar; **ekran okuyucu ve %200 büyütme sınamaz**.
   Kontrast için `check:contrast` manual kademededir (gerçek pencere); o da bu
   iki maddeyi kapsamaz. Yeni bir CANLI adım (ekran okuyucu + %200 tarama)
   C11 kabulü kapanmadan eklenmelidir.

Bu iki maddenin yürütme sözleşmesi `docs/C11-CANLI-PROTOKOL.md`; boş kayıt
seti `artifacts/c11/` altındadır (7 koşu: TR/EN klavye, ekran okuyucu ve %200
+ RTL). Yeşil kapı o koşuların yerine geçmez.

## Kapı ve kapsam

```bash
npm run check:a11y          # node tools/a11y-gate.mjs
```

Kapı beş yüzey için klavye, ARIA/canlı durum, EN kapsamı, RTL ve %200
sütunlarını basar; toplam `N/M geçti` yazar. Kırmızı olduğunda hangi yüzeyin
hangi sütunu düştüğü tablodan okunur. Kaynak dışı bulgular (ör. `shared/i18n.js`
`applyDirection`) bu belgede adıyla yazılır; kapı onları sahte yeşile çevirmez.
