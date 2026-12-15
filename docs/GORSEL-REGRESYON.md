# E13 · Görsel regresyon incelemesi

> Bu belge **E13 "Görsel regresyon incelemesi ekle"** işinin sözleşmesidir.
> Plan kabulü: "Üç ekran genişliğinde değişen bölgeler klavye ve erişilebilirlik
> ağacı farkıyla birlikte gösterilir." (REMONA-PLAN.md §11 E13)

## 1. Ne ölçülür

- **Üç genişlik:** 390, 768, 1280 CSS px. Her genişlikte **önce** ve **sonra**
  PNG alınır; sayfa her genişlikte yeniden dizilir.
- **Değişen bölgeler:** iki RGBA bitmap piksel piksel karşılaştırılır. Kanal
  başına fark eşiği **24**, hücre **16 px**; değişen hücreler 4-komşu
  birleştirilip dikdörtgen kutulara dönüşür (en çok 40 bölge). Toplam değişen
  piksel ve bölge kutuları kayda girer.
- **Erişilebilirlik ağacı farkı:** DOM yoluna (`key`) göre eklenen, silinen ve
  değişen (rol/tür/ad/etkileşim) düğümler ayrı listelenir. Düğüm değerleri
  kayda **girmez**.
- **Klavye:** sonuç kartındaki satır mevcut `rcRowHTML` `<button>` yoludur;
  Tab odaklar, Enter/Space açar, Esc kapatır. Yeni bir tıklama tuzağı yoktur.

## 2. Yakalama hattı

```text
ajan: browser action:"visual", phase:"before"
  → renderer: hedef sekmenin webContentsId + a11y düğümleri
  → ana süreç: webContents.debugger, 390/768/1280 viewport emülasyonu
               Page.captureScreenshot (clip + captureBeyondViewport)
               nativeImage → RGBA bitmap
  → ajan: bitmap'leri saklar
etkileşim/değişiklik
ajan: browser action:"visual", phase:"after"
  → aynı üç genişlik + a11y
  → providers/visual-regression.js: piksel farkı + a11y farkı + kayıt
  → `<workspace>/.remona/visual-regression/<runId>/`
  → koşu bitince `done.visualRegression` → renderer sanitize →
    `meta.visualRegression` → kart satırı
```

Sekme, cihaz, UA ve görünüm durumu değişmez; yalnız viewport emülasyonu
yakalama anında uygulanır ve temizlenir.

## 3. Kayıt

```js
{
  visualId: 'vreg1-…',        // içerikten türetilen kimlik
  v: 1, kind: 'visual-regression',
  runId, url, sourceHash?,    // sourceHash varsa sürüm bağı
  widths: [
    { width: 390, beforeRef, afterRef,
      regions: [{ x, y, w, h, cells }],
      changedPixels, totalPixels },
    { width: 768, … }, { width: 1280, … },
  ],
  a11y: {
    added:   [{ key, role, tag, name, interactive }],
    removed: [...],
    changed: [{ key, fields, before, after }],
    counts: { added, removed, changed },
  },
  recordedAt,
}
```

Depolama:

```
<workspace>/.remona/visual-regression/<runId>/
  390-before.png  390-after.png
  768-before.png  768-after.png
  1280-before.png 1280-after.png
  <visualId>.json
```

Alt ajan koşu kimliğindeki `:` Windows'ta dizin adı olamaz; dizin adı
yüzde-kodlanır (`kok%3Asub1%40x1`), kayıtta ham `runId` kalır.

## 4. Kart

`meta.visualRegression` öğesi `{record, images}` biçimindedir; `images`
anahtarları `'<width>:before'` / `'<width>:after'` ve `data:image/png`dır.
Kart satırı yalnız kayıt varsa çizilir; üç genişlik, önce/sonra görüntüsü,
bölge koordinatları ve a11y `+eklenen / −silinen / ~değişen` sayıları görünür.
Satır yeşil "başarı" tonu taşımaz: fark varsa uyarı, yoksa nötr ton.

Görüntüler `done` yükünde data URL'dir; 8 MB tavanı aşılırsa kayıt refs-only
yüklenir. Sohbet deposu bu tavanla sınırlanır.

## 5. Kullanım

```text
browser action:"visual", phase:"before"
… değişikliği yap …
browser action:"visual", phase:"after"
```

Koşu kimliği yoksa, üç genişlik gelmezse, önce alınmadan sonra istenirse veya
bitmap boyutları uyuşmazsa kayıt **üretilmez**; araç açık hata döndürür.
Görüntüler modele geri dönmez.

## 6. Dürüst sınırlar

- Piksel farkı bir **sezgiseldir**: animasyon, saat, reklam ve rastgele içerik
  yanlış pozitif üretebilir. Kayıt bunu "değişen bölge" olarak gösterir, karar
  vermez.
- Mobil UA/dokunma emülasyonu E13 kapsamı değildir; yalnız viewport genişliği
  değişir (C11 canlı turu ayrıdır).
- Ham kareler hassas alan içerebilir; D14 maskeleme bu hatta entegre değildir.
- `sourceHash` yalnız koşu bağlamında varsa dolar; yoksa kayıt sürüm bağsız
  görünür.
- Aynı koşuda birden çok görsel kayıt üretilebilir; kart hepsini listeler.

## 7. Kapı

```bash
node tools/visualregression-check.mjs   # 27/27 · Electron'suz
node tools/browserlink-check.mjs        # canlı Electron/CDP · 37/37
```

Çekirdek senaryolar: değişen piksel/bölge, değişmeyen kare, boyut uyuşmazlığı,
a11y ekle/sil/değiştir, deterministik kimlik, alt ajan `:` kimliği, disk
yazma/okuma, kart payload'ı, sahte modelle uçtan uca ajan koşusu, base64'ün
model çıktısına sızmaması, fail-closed hata yolları. Canlı kapı üç PNG
genişliğini (390/768/1280), a11y ağacını ve cihaz/sekme/görünüm korunmasını
gerçek Electron'da ölçer.
