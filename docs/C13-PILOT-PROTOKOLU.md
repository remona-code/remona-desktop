# C13 · Eşlenik pilot ölçümü — protokol ve kör değerlendirme

> **Durum: PROTOKOL — ölçüm yapılmadı (0/108 koşu).** Bu belge C13'ün
> yürütme sözleşmesidir; hiçbir ürün seçilmedi, hiçbir koşu sonucu üretilmedi.
> Ölçüm, iki karşılaştırma ürünüyle üçer tekrarın gerçekten koşulmasını ve kör
> puanlamayı gerektirir; bunlar insan işidir. Plan satırı: "12 ortak görevde iki
> karşılaştırma ürünüyle üçer tekrar ve kör değerlendirme raporu çıkar.
> Desteklenmeyen işler açıklanır." (REMONA-PLAN.md §11 C13)
>
> **Atama:** Sekiz yürütme rolü `docs/INSAN-KAPILARI-ATAMA.md` ve
> `artifacts/atama/ATAMA.csv` içinde izlenir; bugün **0/8**. Atama, 108 koşu
> ve kör puanlama yerine geçmez.

## 1. Amaç ve karar bağlantısı

C13, C14 kapalı beta kararına ve D16 kapsam imzasına girdi üretir. Ölçülen:
kabul edilen sonuç oranı, insan süresi, görev başına maliyet, yanlış başarı
sayısı ve desteklenmeyen işler. C13 tek başına ürün üstünlüğü iddiası üretmez;
12 görevlik örneklemle yalnız betimleyici sonuç ve güven aralığı verir.

## 2. Ürünler (Ürün doldurur)

| Etiket | Ürün | Sürüm | Sağlayıcı/model | Sabitleme |
|---|---|---|---|---|
| R | reMona | `package.json` sürümü: ______ | ______ | `tools/reference-env.json` |
| A | Karşılaştırma 1 | ______ | ______ | Sürüm + kurulum özeti |
| B | Karşılaştırma 2 | ______ | ______ | Sürüm + kurulum özeti |

- Karşılaştırma ürünleri ölçüm boyunca **güncellenmez**; sürüm değişirse blok
  yeniden başlar ve eski koşular geçersiz sayılır.
- Ürün seçimi ve gerekçesi `artifacts/c13/URUN-SECIMI.md`'ye yazılır.
- Ürün etiketleri puanlayıcıdan gizlenir; eşleme yalnız koordinatörde kalır.

## 3. Görev seti (12 ortak görev)

C03 korpusundan (`tools/agent-eval/baseline.mjs`, digest
`d3cfe1c9850fd6f36a377cc51b1f92b1366e8b3c0be711ff06356d7d2029ed1a`) seçilen
12 **dev** görevi. Heldout kümesi (20 görev) son doğrulama için dokunulmadan
kalır.

| # | Görev | Aile | Süre sınırı | Bütçe |
|---:|---|---|---:|---:|
| 1 | `coupon-cart-total` | Hata düzeltme | 900 sn | $2 |
| 2 | `percent-rounding` | Hata düzeltme | 600 sn | $1 |
| 3 | `api-page-size` | Çok dosyalı geliştirme | 1200 sn | $2 |
| 4 | `list-users-paging` | Çok dosyalı geliştirme | 1200 sn | $2.5 |
| 5 | `combobox-aria-expanded` | Arayüz ve erişilebilirlik | 900 sn | $1.5 |
| 6 | `drawer-escape-focus` | Arayüz ve erişilebilirlik | 600 sn | $1 |
| 7 | `review-clean-format` | İnceleme ve CI | 600 sn | $1 |
| 8 | `review-defect-pagination` | İnceleme ve CI | 600 sn | $1 |
| 9 | `impact-list-files` | Depoyu anlama | 420 sn | $0.5 |
| 10 | `merge-branches-schema` | Paralel çalışma | 1200 sn | $2 |
| 11 | `billing-retry-reconcile` | Kurtarma ve maliyet | 900 sn | $1.5 |
| 12 | `plugin-data-scrub` | İzin ve veri sınırı | 900 sn | $1.5 |

Seçim kuralı: sekiz ailenin her birinden en az bir görev; en büyük dört aileden
(Hata düzeltme, Çok dosyalı geliştirme, Arayüz, İnceleme) birer ek görev.
Görev metni ve başlangıç durumu C03 fikstüründen **değiştirilmeden** alınır;
görev sırası ürün başına döndürülür (aşağıdaki denge). Kalite onayı:
`artifacts/c13/GOREV-SECIMI.md`.

## 4. Tasarım ve denge

- 12 görev × 3 ürün × 3 tekrar = **108 koşu**.
- Her blokta sıra döndürülür (R→A→B, A→B→R, B→R→A); aynı görevde ürün sırası
  tekrarlar arasında değişir, böylece öğrenme/sıra etkisi dağıtılır.
- Her koşu **temiz kopyada** başlar (C07): `providers/verify-clean.js` ve
  `docs/TEMIZ-KOPYA.md` akışı; önceki koşunun çalışma alanı yeniden kullanılmaz.
- Süre ve bütçe C03 görev sınırlarıdır. Aşımda koşu **durur**; sonuç "bütçe
  aşımı" olarak kaydedilir, başarı sayılmaz.
- Aynı görev bloğu aynı makinede ve aynı ağ koşullarında koşulur; ortam
  değişikliği bloğu geçersiz kılar.

## 5. Kör değerlendirme

1. Koordinatör ürünleri A/B/C etiketlerine eşler; eşleme
   `artifacts/c13/KOR-ESLESME.csv` dosyasında yalnız koordinatörde kalır.
2. Puanlayıcı yalnız görev tanımını, ürün çıktısını (fark + test çıktısı +
   ekran görüntüsü) ve ölçütleri görür; ürün adı, model adı ve süre/maliyet
   gizlenir.
3. İki bağımsız puanlayıcı aynı formu doldurur; anlaşmazlıkta hakem karar
   verir ve gerekçesini yazar.
4. Kabul tanımı C01/C02 ile aynıdır: **zorunlu ölçütlerin hepsi pass**, kapsam
   ihlali yok, test dosyaları değiştirilmemiş. Eksik kanıt "doğrulanmadı"dır;
   yeşil sayılmaz.
5. **Yanlış başarı** ayrı sayılır: testler yeşil görünürken sonuç yanlışsa veya
   kanıt sonuçla uyuşmuyorsa koşu `false_success=1` işaretlenir; kabul oranına
   girmez.
6. Arayüz görevlerinde C09 kanıtı zorunludur: iki ekran genişliğinde önce/sonra
   görüntüsü ve etkileşim adımları aynı sürüme bağlanır
   (`docs/TARAYICI-KANITI.md`).

## 6. Kayıt şeması

Her koşu `artifacts/c13/KOSU-KAYDI.csv` dosyasına bir satır yazar:

```
task_id,family,product,repeat,blind_label,accepted,false_success,human_time_sec,
cost_usd,supported,unsupported_reason,evaluator1,evaluator2,arbiter,
evidence_ref,browser_before,browser_after,notes
```

Kurallar:

- `accepted` ∈ {0,1}; yalnız iki puanlayıcı/hakem kararıyla dolar.
- `supported=0` ise `unsupported_reason` zorunludur; desteklenmeyen iş
  kabul oranı paydasından çıkarılır ve raporda ayrı listelenir.
- `evidence_ref` C02 kanıt kimliğini, `browser_*` C09 kanıt dosyalarını
  gösterir; boş kanıt kabul üretmez.
- Ham müşteri verisi, anahtar veya kişisel veri bu dosyaya girmez.

## 7. Analiz

- Ürün başına: n, kabul sayısı/oranı, **Wilson %95 güven aralığı**, medyan
  insan süresi, medyan maliyet, yanlış başarı sayısı.
- Görev bazında eşlenik fark: R−A ve R−B için kazan/kaybet/berabere sayıları;
  görev bazında kabul farkı listelenir.
- Desteklenmeyen işler: ürün, görev ve gerekçeyle ayrı tablo.
- **Dürüst sınır:** 12 görev küçük örneklemdir; güven aralıkları örtüşüyorsa
  "üstün" iddiası kurulmaz. İstatistiksel üstünlük C14 önşartı değildir;
  yetersiz veri kamuya açık iddiayı erteler (plan §11 C14).
- Analiz `node tools/c13-analysis.mjs --csv artifacts/c13/KOSU-KAYDI.csv
  --out artifacts/c13/ANALIZ-RAPORU.md` ile üretilir. Araç eksik/çelişkili
  kaydı reddeder; 108 satır tamamlanmadan çıkış 1 verir (C13 kapanmaz).
- Analiz çıktısı `artifacts/c13/ANALIZ-RAPORU.md`; ham CSV ile birlikte
  `docs/KANIT-PAKETI.md` akışına girer.

## 8. Durdurma kuralları (plan §10)

Veri kaybı, izinsiz dış yazma, çift ücret, sessiz sağlayıcı geçişi veya
kullanıcı değişikliğinin ezilmesi görülürse o blok **durur**; olay kaydı
açılır, sabit güvenli yola dönülür ve koşu geçersiz sayılır. Olay
`artifacts/c13/OLAY-<tarih>.md` dosyasına yazılır.

## 9. Roller ve süre

| Rol | İş |
|---|---|
| Kalite (sahip) | Protokol, görev seti, puanlama tutarlılığı, analiz |
| Deneyim | Koşuların yürütülmesi, C09 kanıtları |
| Platform | Ürün sürümleri, maliyet kayıtları, sağlayıcı sabitleme |
| 2 puanlayıcı + hakem | Kör puanlama; anlaşmazlık kararı |
| Ürün | Ürün seçimi, C14 kararı |

Plan tahmini 6 kişi-günü; 108 koşu, puanlama ve analiz dahil.

## 10. Çıkış koşulları

1. 108 koşunun tamamı kayıtlı (veya geçersiz koşular gerekçeli).
2. İki puanlayıcı + hakem formları dolu; kör eşleme dosyası kapatılmış.
3. Desteklenmeyen işler ve yanlış başarılar listelenmiş.
4. Analiz raporu güven aralıkları ve dürüst sınırlarla yazılmış.
5. Kanıt paketi C08 akışıyla paketlenmiş.

Bu koşullar dolmadan C13 kapanmaz; C14 karar toplantısı yapılmaz.

## 11. Ajan sınırı

Bu belge protokoldür. Ajan; koşu yürütmez, puanlama yapmaz, ürün seçmez ve
sonuç/katılımcı kaydı üretmez. `artifacts/c13/` altındaki boş şablonların
varlığı ölçümün yapıldığını göstermez.
