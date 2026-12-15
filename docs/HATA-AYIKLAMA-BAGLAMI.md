# E12 · Hata ayıklama bağlamını yakala

Plan satırı: E12 "Hata ayıklama bağlamını yakala" — "Seçilen yığın izi,
ilgili simge ve başarısız test bir araya gelir. Değişken değerleri varsayılan
kapalıdır." (REMONA-PLAN.md §11 E12)

> **Kapsam:** Ajan tarafı, `debug` aracı. Editör paneli/UI eklenmedi; E09
> kararında olduğu gibi preload yüzeyi **164/164** kilitli. Bağlam kaydı
> `.remona/debug-context/` altında tutulur, ürün veritabanına yazılmaz.

## 1. Ne çalışır

`debug` aracı tek çağrıda üç parçayı birleştirir:

| Girdi | Kaynak | Kayda giren |
|---|---|---|
| `stack` (zorunlu) | ajanın gördüğü yığın izi metni | ayrıştırılmış kareler (`fn`, `file`, `line`, `col`, `external`) |
| `symbol` (isteğe bağlı) | verilmezse en üst **çalışma alanı içi** kareden | `{name, file, line, links}` |
| başarısız test | koşu durumundaki son `testResult` (B02) | `{runner, testsRun, passed, failed, skipped, evidence, reason}` |
| `include_variables` | varsayılan **false** | yalnız `true` ise ilkel değerler |

- JS/TS yığınları (`at fn (path:line:col)` ve anonim `at path:line:col`) ile
  Python yığınları (`File "path", line N, in fn`) ayrışır.
- Çalışma alanı dışındaki kareler `external:true` işaretlenir; yol mutlak
  değil, çalışma alanına göre göreli saklanır.
- En çok 50 kare, 20 000 karakter yığın metni; yinelenen kareler tekilleşir.
- Simge bağları D11'dir: D10 artımlı indeksi + `symbolLinks` (`test`,
  `consumer`, `definition` vb. türler ve puan). İndeks tembel olduğu için
  `index.build()` çağrılır; bağ yoksa kayıt yine geçerlidir.
- Başarısız test yoksa araç **fail-closed** durur: "önce testi koşun". Son
  koşu yeşilse eski/kurgu bir hata bağlanmaz.

## 2. Değişken politikası (varsayılan kapalı)

- `include_variables` yok/false ise `variables:{included:false}` yazılır;
  **hiçbir değer** kayda, bağlam kimliğine veya araç çıktısına girmez. Çağıran
  `variables` göndermiş olsa bile yok sayılır.
- Açıkça `true` istenirse yalnız **ilkel** değerler alınır: string (300
  karakter kırpılır), number, boolean, null. Nesne/dizi/function değerleri
  atlanır; en çok 50 anahtar.
- Araç çıktısı hiçbir zaman değer yazdırmaz; yalnız "kapalı" ya da "açık · N
  ilkel değer (kayıtta)" der. Modelin bağlamı görmesi ile kullanıcının
  kayıtta tutması ayrı kararlardır; kayıt varsayılan olarak değer içermez.

## 3. Kayıt biçimi

Yol: `.remona/debug-context/<encodeURIComponent(runId)>/<contextId>.json`

- `runId` alt ajan kimliğinde `:`/`@` içerebilir; dizin adı yüzde-kodlanır,
  dosya adı yalnız `dbg1-` + 16 hex'tir.
- `contextId`, kaydın kanonik gövdesinin SHA-256 özetidir: aynı girdi aynı
  kimliği üretir; değişen yığın/simge/test yeni kimlik verir.
- `recordedAt` çağıran taraftan gelir; saat uydurulmaz.
- Yazma atomiktir (geçici dosya + rename); okuma `readContext` ile doğrulanır.

## 4. Araç sözleşmesi

- `debug`, `DIAG` ailesindedir ve **her modda** sunulur (plan dahil), salt
  okumadır; dosya yazmaz, süreç başlatmaz. Tek yan etkisi `.remona/` altına
  kanıt kaydı yazmasıdır (çalışma alanı kapsamı).
- Zaman aşımı 120 sn, iptal edilebilir; yol kapsamı çalışma alanıdır.
- `toolcall-events.json` envanteri `debug` kaydıyla yeniden üretildi;
  `check:capability` ve `check:toolcall-events` bunu doğrular.

## 5. Denetim

`check:debugcontext` (nightly, 31/31): sahte çalışma alanında gerçek D10/D11
indeksi ve B02 test sonucuyla:

- JS/Python ayrıştırma, çalışma alanı dışı işareti, boş/ayrıştırılamayan ret;
- kayıt determinizmi, diske yazma/geri okuma, alt ajan `:` kimliği;
- varsayılan kapalıda sentinel değerin kayıtta/ID'de/çıktıda **bulunmaması**;
- açık istekte yalnız ilkel değerlerin girmesi;
- D11 test bağının ve başarısız test özetinin çıktıda görünmesi;
- test yok / boş yığın / ayrıştırılamayan yığın / simge yok / runId yok
  yollarında fail-closed;
- `debug`ın her modda sunulması ve preload yüzeyinin 164 kalması.

## 6. Dürüst sınırlar

- **Yığın ajan girdisidir.** Ürün kendi hata ayıklayıcısını çalıştırmaz;
  yığını test/kabuk çıktısından ajan seçer. Karelerin uydurulmadığını ürün
  garanti etmez; kayıt "şu metinle şu bağlam istendi" kanıtıdır.
- **Verdict yok.** E12 bir karar/kabul kapısı değildir; düzeltmenin doğruluğu
  test sonucu ve C01/C02 kapılarındadır. Başarısız test özeti B02'nin
  kaydıdır, yeniden koşu değildir.
- Değişkenler açıkça istenmeden asla kayda girmez; açık istekte bile nesne
  içi değerler (potansiyel sırlar) alınmaz. Bu bir DLP filtresi değildir:
  ilkel bir parola string'i açık istekte kayda girebilir; çağıran sorumludur.
- Simge bağları statik indekstir; çalışma zamanı çözümlemesi değildir.
  Yeniden adlandırma/gölgeleme yanlış bağ üretebilir; kayıt puanı gösterir.
- Koşu başına kayıt sayısı sınırlandırılmadı (her çağrı yeni kimlik yazar);
  budama/saklama politikası bu işin dışında, `.remona/` git dışıdır.
- E09 LSP tanıları bu kayda otomatik eklenmez; istenirse ayrı `lsp` çağrısı
  ile alınır. Editör UI, kesme noktası, adım adım yürütme kapsam dışıdır.
