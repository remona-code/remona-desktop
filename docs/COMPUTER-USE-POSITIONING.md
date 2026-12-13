# Computer Use — Konumlandırma ve Gösterim Sözleşmesi

**Tarih:** 2026-10-22
**Kapsam:** `providers/computer.js` (çerçeve dönüşümleri + etkinlik geometrisi),
`main.js` (`computer:preview` paketi), `renderer/computer.js` (işaret katmanı),
`renderer/styles.css` (`.cv-*`).
**Durum:** Uygulandı ve üç kapıyla doğrulandı (222 + 94 + 42 iddia).

---

## 1. Tek cümlelik kural

**Her koordinat FİZİKSEL EKRAN pikselidir; kare (screenshot) sanal ekranın bir
BÖLGESİDİR ve kökeni 0,0 olmak zorunda değildir.**

Bu iki yarıdan biri bozulursa kullanıcıya gösterilen "ajan buraya tıkladı"
işareti yanlış yeri gösterir. Panelin yalan söylemesi, panelin hiç olmamasından
daha kötüdür: kullanıcı denetimi ona güvenerek bırakır.

## 2. Üç koordinat uzayı

| Uzay | Kimin | Özellik |
|---|---|---|
| **Ekran** | USER32 / UIA / `SetCursorPos` | Fiziksel piksel. Çok monitörde sanal masaüstü köşesi **negatif** olabilir (`x = -1920`). |
| **Kare** | Model | `screenshot{scale:"auto"}` kareyi küçültür; koordinat `frame:"shot"` çerçevesinde verilir. |
| **Görüntü** | Panel | `dataUrl`in gerçek pikseli; panelde CSS px'e ölçeklenir. |

Dönüşümler (hepsi saf, masaüstü gerektirmez):

```
ekran  → kare :  kx = (x - origin.x) * scale
kare   → ekran:  x  =  kx / scale + origin.x        (shotToScreen)
görüntü→ panel:  yalnız en-boy oranı (SVG viewBox + sahne boyutu)
```

`origin`, `state.frame.origin` alanıdır ve `capture()` her karede bölgeden
türetir: `origin = { x: region.x, y: region.y }`.

## 3. Düzeltilen iki gerçek hata

### 3.1 Kare kökeni yok sayılıyordu (`shotToScreen`)

Bölgeyle alınan karede (`region` / `monitor:N`) koordinat yalnız `1/scale` ile
bölünüyordu. Köken eklenmediği için **her eylem bölgenin sol-üst köşesi kadar
kayıyordu** (ör. `region.x = 100` ise 100 px sağa kayma; tam ekran karede
`origin = 0,0` olduğu için hata görünmüyordu).

Kanıt (canlı masaüstü, `tools/computer-live-check.mjs`):

```
ok  köken: kare çerçevesi bölge kökenini taşıyor
ok  köken: kare (0,0) bölgenin sol-üstüne dönüyor
ok  köken: kare sağ-altı bölgeyi kapatıyor (±0/0 px)
ok  köken: kökensiz çeviri KAYIYOR (alan gerçekten gerekli)
```

Son satır bilinçli bir karşı-kanıttır: alan kaldırılırsa dönüşümün bozulduğunu
kapı ölçer, yani test "her hâlükârda geçen" bir test değildir.

### 3.2 Zoom kırpması `[0..w]` aralığına kilitliydi (`normalizeZoom`)

`x0 = max(0, …)` sanal masaüstünün köşesini sıfır varsayıyordu. Sol/üst
monitörde (`x = -1920`) her zoom bölgesi 0'a kırpılıyor, sonuç ya yanlış bölge
büyütülüyor ya da "bölge çok küçük" hatası veriliyordu. Kırpma artık sanal ekran
uzayında: `[screen.x, screen.x + screen.width]`, `[screen.y, …]`.

## 4. Panel işaret katmanı (gösterim)

Kare tek başına "ajan ne yaptı" sorusunu yanıtlamaz; panel artık karenin
ÜSTÜNE çizer:

| Katman | Ne gösterir | Kaynak |
|---|---|---|
| `.cv-mon` | monitör sınırları (kare bir parçaysa) | `preview.monitors` |
| `.cv-box-element` | hedef öğenin kutusu (erişilebilirlik) | `activity.geom.rect` |
| `.cv-box-shot` | ajanın okuduğu bölge | `geomOf('shot', …)` |
| `.cv-drag` + ok ucu | sürükleme yolu | `geomOf('drag', …)` |
| `.cv-pt` / `.cv-pt-last` | son 6 eylem noktası, en yenisi halka + artı | `geomOf('click'/'move')` |
| `.cv-cur` | karenin çekildiği andaki gerçek imleç | `preview.cursor` |
| `.cv-out` + ok | **bölge dışı** nokta: kenara yaslanmış uyarı | `clampToRegion` |
| `.cv-lab*` | koordinat / rol etiketleri (HTML, mono) | `renderLabels` |
| `.cv-hover` | fare gezdirirken canlı ekran koordinatı | `screenAt` |

### 4.1 Neden `viewBox` = bölge

SVG'nin `viewBox`'ı doğrudan `region.x region.y region.width region.height`
olarak kurulur. Böylece **çizim birimleri fiziksel ekran pikselidir**: modelin
verdiği `(x, y)` hiçbir aritmetik olmadan `<circle cx=x cy=y>` olur. Yuvarlama,
yüzde, letterbox kayması gibi hata sınıfları tamamen ortadan kalkar; negatif
köken de `viewBox` tarafından doğal olarak desteklenir.

### 4.2 Neden letterbox yasak

Etiketler HTML'dir (SVG metni `viewBox` küçültmesiyle okunamaz hâle gelirdi) ve
yüzdeyle konumlanır. `object-fit: contain` + `max-height` ile kutu kırpılsaydı
görüntünün çevresinde boş bant oluşur, yüzde konumlu etiketler görüntüden
kayardı. Bu yüzden `layoutStage()` sahneyi **bölgenin en-boy oranında, tam
piksel** boyutlar; genişlik yükseklik tavanına (260 px) sığacak şekilde daralır.

### 4.3 Bölge dışı nokta sessizce yutulmaz

Ajan başka bir monitöre dokunduysa (ya da kare kırpılmışsa) nokta karenin
dışına düşer. Katman bu noktayı **atmaz**: en yakın kenara yaslar, dışarı doğru
ok çizer ve `ekran dışı (x, y)` yazar. "İşaret yok" ile "işaret ekran dışında"
farklı bilgilerdir; ikincisi kullanıcıya gerçeği söyler.

### 4.4 Bir hedef, bir etiket

Görsel incelemede iki çakışma bulundu ve ikisi de kurala bağlandı:

- **Sürükleme ayrıca nokta sayılmaz.** Çizgi + başlangıç halkası zaten o
  konumu gösterir; ikinci kez nokta eklemek aynı yere hem halka hem kocaman
  bir koordinat etiketi koyuyordu.
- **Kutu etiketi ile koordinat etiketi ters yöne yerleşir.** Öğe etiketi
  kutunun sol-üst köşesinin ÜSTÜNE, koordinat etiketi noktanın ALTINA iner;
  ikisi aynı yükseklikte buluşup üst üste binemez. Sahne üst kenarına 14%'den
  yakın her etiket de alt tarafa çevrilir (`overflow:hidden` kırpmasın).

### 4.5 Gizlilik değişmezi

`geom` **ekran içeriği taşımaz**: yalnız nokta/kenar, düğme türü ve öğe için
`role` + `index`. Öğe adı (ekrandaki metin) bilinçli olarak dışarıda bırakıldı;
günlük satırlarındaki gizlilik kuralı (yazılan metin ve pano içeriği
gösterilmez) işaret katmanında da geçerlidir.

## 5. Veri akışı

1. **Yürütücü** — `run(op, params, timeoutMs, geom)`. Dördüncü argüman yalnız
   gösterim içindir ve yardımcı sürece **gönderilmez** (kapı bunu kaynak
   düzeyinde de sınar). Verilmezse `geomOf(op, params)` parametrelerden türetir;
   erişilebilirlik yolu (gerçek pointer yok) `zgeom(point)` ile öğe kutusunu
   geçirir.
2. **Etkinlik kaydı** — `entry.geom` olarak yayınlanır (`computer:activity`).
   `start` ve `done` aynı kayıt olduğu için günlükte tek satır kalır.
3. **Kare paketi** — `computer:preview` artık `region`, `scale`, `imageWidth`,
   `imageHeight`, `monitors`, `cursor`, `virtualScreen` döner. Kare ile geometri
   TEK pakette gelir; ayrı gelselerdi işaret bir an yanlış kareye çizilirdi.
4. **Panel** — `setPreview(res)` görüntüyü ve geometriyi birlikte yazar,
   `renderOverlay()` işaretleri yeniden kurar. İmza değişmediyse çizim yok
   (`paint` her 200 ms çağrılır).

## 6. Doğrulama

| Kapı | Ne kanıtlar | Sonuç |
|---|---|---|
| `node tools/computer-check.mjs` | köken dönüşümü, negatif kökenli kırpma, `geomOf`, panelin saf eşlemesi (`mapPoint`, `marksFor`, `clampToRegion`) | **222/222** |
| `node tools/computer-live-check.mjs` | gerçek masaüstünde bölge yakalama + köken dönüşümü, kaynak sözleşmesi | **94/94** |
| `node tools/computer-band-check.mjs` | gerçek DOM: `viewBox`, sahne oranı, nokta/etiket konumu, `getScreenCTM` ile görüntüde tam orta, monitör sınırları, bölge dışı kenar oku, öğe kutusu, sürükleme oku | **42/42** |

`computer-band-check`, sentetik bir kareyi (`region = {-1920, 0, 3840, 1080}`)
enjekte edip tüm okumaları **tek** `Runtime.evaluate` içinde yapar: test
sırasında araya giren gerçek bir IPC yanıtı sentetik geometriyi değiştiremez.

## 7. Bilinçli sınırlar

- **DPI ölçek dönüşümü yapılmaz.** Yardımcı süreç Per-Monitor-V2 farkındadır;
  `screens` çıktısındaki `scale` yalnız bilgidir. Koordinat her yerde fiziksel
  pikseldir. Panelde `%25` gibi yüzdeler yalnızca **görüntü/ekran** oranıdır.
- **Zoom karesi koordinat çerçevesi değildir** (C9 değişmezi korunur): zoom
  `state.frame`'e yazmaz, tıklama yine screen/shot çerçevesindedir.
- **İşaret katmanı salt okunurdur**: hiçbir eylem göndermez, hiçbir kararı
  etkilemez. `geom` yürütücüye sızmaz; kapı bunu da sınar.
- **`activate_window` okuma sayılmaz** (odak çalar); izin sınıflandırması
  değişmedi.
