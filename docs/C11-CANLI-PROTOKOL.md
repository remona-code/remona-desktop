# C11 · Canlı erişilebilirlik turu — protokol ve kayıt

> **Durum: PROTOKOL — canlı tur yapılmadı (0/7 koşu).** Statik kapı
> (`node tools/a11y-gate.mjs`, 226/226) ekran okuyucuyu ve gerçek %200
> büyütmeyi kanıtlamaz. Plan satırı: "Türkçe ve İngilizce ana akış klavye ve
> ekran okuyucuyla tamamlanır. Sağdan sola görünüm ve %200 büyütme sınanır."
> (REMONA-PLAN.md §11 C11) Bu belge o canlı turun sözleşmesidir; sonuç
> `artifacts/c11/KAYIT.csv` dosyasına insan tarafından yazılır.

## 1. Kapsam ve koşu matrisi

| # | Koşu | Dil | Koşul | Ne kanıtlar |
|---:|---|---|---|---|
| 1 | `C11-K-TR` | Türkçe | Yalnız klavye | Ana akış klavyeyle tamamlanır |
| 2 | `C11-K-EN` | İngilizce | Yalnız klavye | Aynı akış EN etiketlerle |
| 3 | `C11-S-TR` | Türkçe | Ekran okuyucu (NVDA/JAWS) | Etiketler, canlı bölge, kart okunur |
| 4 | `C11-S-EN` | İngilizce | Ekran okuyucu | EN etiketler ve canlı bölge |
| 5 | `C11-Z-TR` | Türkçe | %200 büyütme | Taşma/kırpma/odak kaybı yok |
| 6 | `C11-Z-EN` | İngilizce | %200 büyütme | Aynı ölçüler EN metinle |
| 7 | `C11-R-AR` | Arapça | RTL görünüm | Yön, hizalama, çakışma yok |

"Ana akış" her koşuda aynıdır: uygulama açılışı → çalışma alanı seçimi → görev
yazma ve gönderme → izin/plan onayı → sonuç kartı → test kanıtını açma →
dil değiştirme (ilgili koşuda) → Ayarlar'dan geri dönüş.

## 2. Ortam

| Alan | Değer |
|---|---|
| Uygulama | `dist/reMona-Setup-0.9.22.exe` (imzasız) veya kaynaktan `npm start` |
| Sürüm | `package.json` sürümü + mümkünse `tools/reference-env.json` özeti |
| İşletim sistemi | Windows 10/11 (sürüm yazılır) |
| Ekran okuyucu | NVDA veya JAWS; sürüm yazılır. macOS'ta VoiceOver ayrı koşu sayılır |
| Büyütme | Electron penceresinde Ctrl + `+` **iki kez** (%200) |
| Dil | Ayarlar → Görünüm → Dil; TR/EN/AR |
| Örnek görev | `coupon-cart-total` (C03) — aynı görev her koşuda |

Ekran kaydı **isteğe bağlıdır**; alınıyorsa yalnız maskeli kanıt saklanır,
müşteri kodu ve anahtar kayda girmez.

## 3. Koşu adımları (her koşu ~20 dk)

1. Uygulamayı aç; sürüm ve ortamı kaydet.
2. İlgili dili seç (TR/EN/AR); arayüzün yeniden yüklendiğini doğrula.
3. Çalışma alanını **klavyeyle** seç (Tab/Enter; fare kullanma).
4. Örnek görevi yaz, gönder (Enter).
5. İzin/plan kartını klavyeyle onayla; odak görünür kalmalı.
6. Sonuç kartı gelince test kanıtını aç (Tab ile ulaş, Enter).
7. Ekran okuyucu koşusunda: başlık, besteci, gönder, canlı bölge
   (`#messages` `role="log"`), sonuç kartı ve hata mesajlarının okunduğunu
   dinle; duyurulmayan öğeyi not et.
8. %200 koşusunda: aynı akışı %200'de tamamla; kırpılan metin, taşan modal,
   kaybolan odak veya yatay kaydırma varsa not et.
9. RTL koşusunda: yönün sağdan sola döndüğünü, menü/kenar çubuğu/kart
   hizalarının bozulmadığını kontrol et.
10. Koşu sonunda `KAYIT.csv` satırını doldur; karar `geçti`/`kaldı`.

## 4. Geçme ölçütleri

Bir koşu **geçti** sayılır ancak ve ancak:

- Ana akışın her adımı **klavyeyle** tamamlandı; odak görünür ve tuzak yok.
- Ekran okuyucuda her etkileşim öğesinin erişilebilir adı var; canlı bölge
  durum değişimini duyuruyor; sonuç kartı ve kanıt satırı okunuyor.
- %200'de metin kırpılmıyor, modal pencereye sığıyor veya kaydırılıyor,
  odak kaybolmuyor.
- RTL'de yön doğru; menü, kenar çubuğu ve kartlar üst üste binmiyor.
- Konsolda erişilebilirlik hatası yok (varsa kanıtla).

Herhangi bir adımda odak tuzağı, erişilemeyen düğme, etiketsiz ikon veya
kırpılan metin varsa koşu **kaldı**; hata notu ve kanıt zorunludur.

## 5. Kayıt

`artifacts/c11/KAYIT.csv` sütunları:

```
run_id,dil,koşul,test_eden,tarih,uygulama_sürümü,ekran_okuyucu,zoom,
adımlar_tamam,klavye_geçti,ekran_okuyucu_geçti,zoom_geçti,rtl_geçti,
hata_notu,kanıt,karar
```

- `adımlar_tamam`: 10 üzerinden tamamlanan adım sayısı.
- `*_geçti`: koşul türüne göre `1/0`; koşul dışı alan boş bırakılır.
- `karar`: `geçti` / `kaldı`; boş satır "yapılmadı" sayılır.
- Kanıt: ekran görüntüsü yolu veya okuyucu günlüğü; kişisel veri girmez.

## 6. Durdurma ve raporlama

Odak tuzağı, veri kaybı veya yanlış sonuç kartı görülürse koşu durur; hata
`artifacts/c11/OLAY-<tarih>.md` dosyasına yazılır ve C11 kapanmaz. Yedi koşunun
hepsi `geçti` olmadan C11 kapanmaz; C14 karar toplantısına C11 girdisi olarak
yalnız tam kayıt seti girer.

## 7. Ajan sınırı

Bu belge protokoldür. Ajan; ekran okuyucu turu yapmaz, %200 tarayıcı büyütmesi
sınamaz, RTL görünümü insan gözüyle değerlendirmez ve kayıt/karar üretmez.
`artifacts/c11/` altındaki boş satırlar yalnız yürütmeye hazır olduğunu
gösterir; canlı turun yapıldığını göstermez.
