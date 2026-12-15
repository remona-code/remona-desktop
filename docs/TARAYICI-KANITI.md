# Tarayıcı kanıtını bağla (C09)

`REMONA-PLAN.md` §11 · C09: **"İki ekran genişliğinde önce ve sonra
görüntüleri, etkileşim adımları ve doğrulama sonucu aynı sürüme bağlıdır."**

Bu belge `providers/browser-evidence.js` sözleşmesini, depolama düzenini,
okuma yollarını ve sonuç kartındaki veri yolunu tanımlar. Modül bağımsızdır:
npm paketi, ağ, Electron ve tarayıcı YOKTUR; görüntü özeti Node'un yerleşik
`crypto` modülüyle hesaplanır. Kaynak özeti ve eskime kararı C02'den
(`providers/evidence.js`) gelir; burada İKİNCİ bir özet kuralı yazılmaz.

## 1. Kayıt

```js
{
  evidenceId: 'bev1-…',        // kaydın İÇERİĞİNDEN türetilen kimlik
  runId: 'run-123',
  chatId: 'chat-9',            // boş olabilir
  url: 'http://localhost:3000/cart',
  viewports: [
    { width: 390,  before: { sha256, mime, ref }, after: { sha256, mime, ref } },
    { width: 1280, before: { sha256, mime, ref }, after: { sha256, mime, ref } },
  ],
  steps: [ { action: 'click', target: '#remove-coupon', value: '₺100' } ],
  verdict: 'pass',             // pass | fail | unverified
  sourceHash: 'src1-…',        // C02 kaynak kapsamı
  criterionId: 'K1',           // isteğe bağlı (C01)
  recordedAt: 1700000000000,   // isteğe bağlı; saat modüle girmez
}
```

| Alan | Kural |
|---|---|
| `evidenceId` | `bev1-` + kanonik gövdenin 64 bit özeti. Yan dosya elle düzenlenirse kimlik tutmaz → `tampered` → **invalid**. |
| `viewports` | **Tam iki genişlik: 390 ve 1280.** Eksik, fazla ya da yinelenen genişlik kaydı `unverified` yapar. |
| `before` / `after` | Her genişlikte **ikisi de zorunlu**. Eksik görüntü `before_missing:<w>` / `after_missing:<w>` gerekçesidir. |
| `sha256` | 64 küçük harf hex; görüntü baytlarından hesaplanır ve okurken **yeniden** denetlenir. Tutmazsa `sha256_mismatch:<w>:<aşama>` → **invalid**. |
| `mime` | `image/png` (yol uzantısı `.png`). |
| `ref` | Göreli, `/` ayırıcılı yol; `..` ve mutlak yol reddedilir. |
| `steps` | En az bir adım. Boş liste `steps_empty` → `unverified`. |
| `verdict` | Çağıranın doğrulama sonucu. Yapısal gerekçe varsa **daima** `unverified`a indirilir; eksik kanıt `pass` olamaz. |
| `sourceHash` | C02 `hashSource` çıktısı. Boşsa `source_unbound` → `unverified` (fail-closed). |

`makeRecord(raw)` yapısal hataları `{ok:false,error,field}` olarak reddeder
(bozuk adım, yol kaçışlı `runId`, geçersiz URL). **Eksik kanıt hata değildir:**
kayıt üretilir, `verdict: 'unverified'` olur ve `reasons` döner.

## 2. Durum ve karar

| Durum | Anlam | Geçerli mi |
|---|---|---|
| `valid` | İki genişlik + önce/sonra + adımlar tam; dört görüntünün özeti baytlarla tutuyor; koşu ve kaynak bağı uyuyor. | Evet |
| `unverified` | Kayıt eksik (genişlik/görüntü/adım/kaynak) ya da baytlar denetlenmedi. | Hayır |
| `invalid` | Görüntü ya da yan dosya oynanmış, kayıt başka koşuya taşınmış. | Hayır |
| `stale` | Kaynak sürümü değişti (C02 `compare`). Kanıt eski; `pass` sayılmaz. | Hayır |

Okuma çıktısındaki `verdict`: `pass | fail | unverified | invalid`.
`fail`, **tam kanıtla** düşen doğrulamadır (valid olabilir); eksik kanıt `fail`
bile olsa `unverified`a çekilir.

## 3. Depolama

```
<workspace>/.remona/evidence/browser/<runId>/390-before.png
<workspace>/.remona/evidence/browser/<runId>/390-after.png
<workspace>/.remona/evidence/browser/<runId>/1280-before.png
<workspace>/.remona/evidence/browser/<runId>/1280-after.png
<workspace>/.remona/evidence/browser/<runId>/<evidenceId>.json
```

* Dosya sistemi **enjekte** edilir: `saveEvidence({ fs, workspace, … })`.
  Modül varsayılan `fs`ı yükler; kapı betiği hem gerçek dizinle hem bellek içi
  fs ile sınar. Tarayıcı çalıştırılmaz; görüntüler sentetik PNG baytlarıdır.
* Görüntü adları genişlik + aşamadır; bu yüzden **bir koşuda tek kayıt**
  tutulur. İkinci farklı kayıt `evidence_exists` ile reddedilir — eski
  görüntüler sessizce ezilmez.
* `sha256` yazımdan önce baytlardan hesaplanır; kayıt yazılmadan önce kendi
  doğrulamasından geçirilir.
* İki farklı koşu aynı görüntü baytlarını kullansa bile `runId` gövdeye girdiği
  için `evidenceId` **farklıdır**.

## 4. Okuma

| Fonksiyon | Döndürür |
|---|---|
| `readRun({fs, workspace, runId, currentSourceHash?, inline?})` | `{ok, runId, total, counts, items:[{status, verdict, reasons, record, images?, sidecar}]}` |
| `readEvidence({fs, workspace, runId, evidenceId, …})` | Tek öğe; yoksa `evidence_not_found`. |
| `listRuns({fs, workspace})` | `{ok, runs:[runId…]}` |
| `evaluate(record, {sourceHash}, {runId, images})` | `{status, verdict, valid, stale, reasons}`; kaynak değişince C02 `compare` ile `stale`. |

`inline: true` görüntüleri `data:image/png;base64,…` olarak da verir (masaüstü
önizlemesi için). Gerekçeler koddur; kullanıcı metni `describeReason(code)`.

### CLI

```
remona browserevidence <runId> [--dir .] [--json]
remona browserevidence            # kayıt bulunan koşuları listeler
```

Çıktı: durum (`geçerli/eski/geçersiz/doğrulanmadı`), karar
(`doğrulandı/başarısız/doğrulanmadı/geçersiz`), gerekçeler, genişlikler,
görüntü yolları. Komut **salt okur**; özetleri diskten yeniden hesaplar.

## 5. Sonuç kartı (veri yolu)

Kart, `renderer/app.js` içinde `meta.browserEvidence` alanını okur. Beklenen
biçim `readRun`/`readEvidence` öğesidir (ya da doğrudan kayıt):

```js
msg.meta.browserEvidence = {
  record: {/* §1 */},
  status: 'valid',
  verdict: 'pass',
  reasons: [],
  images: { '390:before': 'data:image/png;base64,…' }, // isteğe bağlı
}
```

Panel davranışı:

* Satır **yalnız kanıt varsa** çizilir; yoksa kart sessizce yeşile dönmez.
* Tam **iki genişlik yuvası** (390, 1280) her zaman çizilir; yuvada o genişlik
  yoksa "görüntü yok" yazar. Her yuvada önce/sonra küçük görüntüsü (yalnız
  `data:`/`blob:` kaynağı `<img>` olur) ve göreli yol metni bulunur.
* Adım listesi sıralı (`<ol>`), gerekçeler sözcükle yazılır.
* Karar rozeti yeşil + ✓ **yalnız `pass`**; `fail/invalid` kırmızı, diğerleri
  sarı ve **sözcük** taşır. `stale` "eski kanıt" olarak görünür.
* Klavye: satır mevcut `rcRowHTML` `<button>` yoludur — Tab odaklar,
  Enter/Space açar, Esc kapatır; odak halkası CSS'te görünür.
* Kanıt değişince `resultCardSig` değişir; kart bayat kalmaz.

## 6. Canlı üretim (C09 — uygulandı)

Canlı hat artık bağlıdır; eski `browser/control.js` HTTP sunucusu ve
`tools/browser-cli.mjs` **kullanılmaz** (uygulama onları başlatmaz). Yol:

1. Ajan `browser` aracını `action:"evidence", phase:"before"` ile çağırır.
   Renderer hedef sekmenin `webContentsId`, adresi ve başlığını döndürür.
2. Ana süreç `webContents.fromId(id).debugger` ile **390×844** ve **1280×800**
   viewport emülasyonu uygular, `Page.captureScreenshot` (clip + 
   captureBeyondViewport) ile iki PNG alır ve emülasyonu temizler. Sekme,
   cihaz, UA ve görünüm durumu değişmez; sayfa yalnız yakalama anında yeniden
   dizilir.
3. Etkileşimler yapılır; her başarılı mutasyon adımı **otomatik** kaydedilir
   (`{action,target}`). Yazılan metin, `eval` kaynağı ve URL sorgusu KAYDA
   GİRMEZ.
4. `phase:"after"` + `verdict:"pass"|"fail"|"unverified"` çağrısı önce/sonra
   dört görüntüyü doğrular (gerçek PNG genişliği 390/1280 olmalı; ölçeklenmiş
   kare reddedilir) ve `saveEvidence` ile yazar.
5. Koşu bitince `readRun({inline:true})` öğeleri `done.browserEvidence`'a
   eklenir; renderer bunları daraltıp `meta.browserEvidence`'a kopyalar ve kart
   iki genişlikte önce/sonra + adımlar + karar olarak gösterir.

### Kaynak bağı

`sourceHash` önce C02 ölçüt kapsamından (`criteria_scope`) gelir; yoksa koşunun
değiştirdiği dosyaların içeriğinden (`evidence.hashSource`) türetilir. İkisi de
yoksa kayıt `unverified` (`source_unbound`) olur — sahte sürüm bağı kurulmaz.
Kayıt sonradan başka bir okuyucu güncel özetle karşılaştırırsa `stale` görünür.

### Depolama ve sınırlar

- Koşu başına **tek** kanıt kaydı (`saveEvidence` ikinci farklı kaydı
  `evidence_exists` ile reddeder). Alt ajan kimliğindeki `:` Windows'ta dizin
  adı olamaz; dizin adı yüzde-kodlanır (`kok%3Asub1%40x1`), `runId` kayıtta
  HAM kalır, `listRuns` geri çözer.
- Görüntüler `done` yükünde data URL'dir; 8 MB tavanı aşılırsa kayıt
  görüntüsüz (refs-only) yüklenir. Sohbet deposu bu tavanla sınırlanır.
- Komut yalnız `browser` aracından gelir; panel düğmesi/CLI yoktur ve model
  yol/run/workspace seçemez (bunlar koşu bağlamından gelir).
- Verdict modelin beyanıdır; yapısal eksiklik kaydı her hâlükârda
  `unverified`a indirir. C09 kaydı yakalama/sürüm bağını kanıtlar; kabul kararı
  C01/C02'dedir.
- Ham kareler hassas alan içerebilir; D14 maskeleme bu modüle entegre değildir.
- Viewport emülasyonu genişliği değiştirir; mobil UA/dokunma emülasyonu C09
  kapsamı değildir (C11 canlı turu ayrıdır).

## 7. Kapı

```
node tools/browserevidence-check.mjs       # kayıt/okuma/oynama/sürüm (95/95)
node tools/browserevidencelive-check.mjs   # üretim hattı + done/meta (30/30)
node tools/browserlink-check.mjs           # GERÇEK Electron/CDP (37/37)
node tools/visualregression-check.mjs      # E13 üç genişlik + a11y farkı (27/27)
```

E13'ün ayrıntısı ve sınırları `docs/GORSEL-REGRESYON.md`; görsel kayıt
`meta.visualRegression` ile aynı kartta ayrı satırda gösterilir.

Senaryolar: tam kayıt → pass/valid; eksik genişlik → unverified; fazla genişlik
→ unverified; eksik after → unverified; boş adım → unverified; görüntü oynandı
→ invalid; yan dosya oynandı → invalid; kaynak değişti → stale; iki koşu aynı
görüntü → farklı kimlik; canlı 390/1280 PNG; önce/sonra; cihaz/sekme değişmez;
adımsız/önce-siz after reddi; alt ajan `:` kimliği; `done.browserEvidence` kart
biçimi; okuyucu/CLI listeleri; sıfır ağ çağrısı; sonuç kartı sözleşmesi.
