# Tek ve çok ajan karşılaştırması (D15)

Bu belge **D15 "Tek ve çok ajanı karşılaştır"** işinin çevrimdışı deney
raporudur. Plan kabul maddesi (REMONA-PLAN.md §11 D15):

> 20 eşlenik görevde süre, toplam ücret ve çatışma raporu çıkar. Faydasız
> sınıfta paralellik varsayılan olmaz.

Deney `tools/multiagentcompare-check.mjs` ile koşar. Kapı **NIGHTLY**
kademesindedir (fast bütçesi 132/132 doludur), Electron'suz, ağsız, canlı
sağlayıcısız ve modelsizdir. Ölçülen süre 113 ms (aynı makinede 107–118 ms
aralığı), çıktı 44/44 geçti.

## 1. Deney tasarımı

- **20 eşlenik görev**, C03 korpusunun sekiz ailesine dağıtılır: Hata düzeltme
  (3), Çok dosyalı geliştirme (3), Arayüz ve erişilebilirlik (3), İnceleme ve CI
  (2), Depoyu anlama (2), Paralel çalışma (2), Kurtarma ve maliyet (3), İzin ve
  veri sınırı (2). Aile adları `tools/agent-eval/baseline.mjs` içindeki
  `FAMILIES` listesiyle birebir aynıdır; C03 korpusu **çalıştırılmaz ve
  değiştirilmez**; yalnız aile adları, manifest sayıları ve bayt özeti okunur.
- Her görev iki kipte koşar. **Tek kip** tek düğümlü bir D01 planıdır (1 ajan
  işin tamamını üstlenir). **Çok kip** 2–4 düğümlü bir D01 planıdır; düğümler
  bağımsız ya da kısmen bağımlıdır ve her düğüm kendi gecikmesini, ücretini,
  başarı olasılığını ve bildirdiği yazma kapsamını taşır.
- **Eşleme:** iki kip aynı `taskId`, `family`, `title`, `seed` ve girdi özetini
  (`inputsDigest`) paylaşır. Başarı çekilişi tohumdan türetilir; canlı
  rastgelelik yoktur. Aynı girdi her koşuda aynı sonucu verir.
- **Sahte saat:** gerçek uyku/timer yoktur. Duvar saati, eşgüdüm payı + sanal
  düğüm gecikmelerinden oluşan makespan'dır (düğüm bitişleri en erken biten
  önce olacak şekilde sanal saatle ilerletilir).
- **Sahte para defteri:** B03 `providers/spend-ledger.js` kullanılır. Her düğüm
  başlamadan önce en yüksek bedel rezerve edilir, bitince gerçek bedel
  (başarısızsa yeniden deneme payıyla) `priceVersion: d15-sim-2026-12-14` ile
  kesinleşir. Toplam ücret defterin kesinleşen tutarıdır.
- **D01/D02/D03/D04:** Planlar `plan-graph.js` ile doğrulanır; hazır küme ve
  torun engelleme D01 kurallarıyla yürür. Yazma kapsamı çiftleri
  `write-conflicts.js` `conflictMatrix` ile bulunur ve çakışan düğümler D02
  serileştirmesiyle sıraya girer. Her başlangıç `resource-gate.js`
  `admit`/`noteCall` kapısından geçer. Birleşim provası D04'ün
  `merge_conflict` / `combined_test_failed` nedenleriyle simüle edilir; bu
  nedenler `merge-rehearsal.js` `REASONS` sabitleriyle aynıdır.
- **Başarı:** Tek kipte düğüm geçerse görev başarılıdır. Çok kipte bütün düğümler
  geçmeli ve birleşim durmamalıdır. Bir düğüm düşerse torunları D01 gereği
  `blocked` olur ve hiç başlamaz. Bildirilen kapsamı çakışan iki geçen yama
  çatışma sayılır; D04 birleşimi durursa bu ayrıca çatışma ve başarısız
  birleşim sayılır (`çatışma = geçen yama çiftleri + birleşim duruşu`).

## 2. Görev tablosu (20 eşlenik görev)

Süre ms, ücret USD. `duruş` sütunu tek kipte yoktur; çok kipte D04 nedenini
gösterir. Bütün satırlar deterministiktir.

| görev | aile | tek: süre/ücret/başarı/çatışma | çok: süre/ücret/başarı/çatışma/duruş |
|---|---|---|---|
| t01 | Hata düzeltme | 900 / 0.300000 / ok / 0 | 890 / 0.240000 / ok / 0 / — |
| t02 | Hata düzeltme | 1100 / 0.340000 / ok / 0 | 1040 / 0.270000 / ok / 0 / — |
| t03 | Hata düzeltme | 760 / 0.260000 / ok / 0 | 700 / 0.190000 / ok / 0 / — |
| t04 | Çok dosyalı geliştirme | 2400 / 0.800000 / ok / 0 | 1120 / 0.700000 / ok / 0 / — |
| t05 | Çok dosyalı geliştirme | 2100 / 0.720000 / ok / 0 | 930 / 0.580000 / ok / 0 / — |
| t06 | Çok dosyalı geliştirme | 1900 / 0.600000 / ok / 0 | 1600 / 0.450000 / ok / 1 / — |
| t07 | Arayüz ve erişilebilirlik | 1500 / 0.440000 / ok / 0 | 1610 / 0.320000 / fail / 2 / merge_conflict |
| t08 | Arayüz ve erişilebilirlik | 1200 / 0.380000 / ok / 0 | 1440 / 0.270000 / fail / 2 / merge_conflict |
| t09 | Arayüz ve erişilebilirlik | 1000 / 0.320000 / ok / 0 | 1210 / 0.230000 / ok / 1 / — |
| t10 | İnceleme ve CI | 1200 / 0.380000 / ok / 0 | 1200 / 0.430000 / ok / 0 / — |
| t11 | İnceleme ve CI | 1000 / 0.300000 / ok / 0 | 930 / 0.290000 / ok / 0 / — |
| t12 | Depoyu anlama | 1000 / 0.250000 / ok / 0 | 400 / 0.260000 / ok / 0 / — |
| t13 | Depoyu anlama | 900 / 0.220000 / ok / 0 | 350 / 0.220000 / ok / 0 / — |
| t14 | Paralel çalışma | 2000 / 0.600000 / ok / 0 | 1450 / 0.600000 / ok / 0 / — |
| t15 | Paralel çalışma | 1600 / 0.480000 / ok / 0 | 1450 / 0.290000 / ok / 1 / — |
| t16 | Kurtarma ve maliyet | 1400 / 0.420000 / ok / 0 | 1150 / 0.410000 / ok / 0 / — |
| t17 | Kurtarma ve maliyet | 1100 / 0.340000 / ok / 0 | 910 / 0.330000 / ok / 0 / — |
| t18 | Kurtarma ve maliyet | 950 / 0.280000 / ok / 0 | 790 / 0.280000 / ok / 0 / — |
| t19 | İzin ve veri sınırı | 900 / 0.200000 / ok / 0 | 1180 / 0.220000 / fail / 1 / combined_test_failed |
| t20 | İzin ve veri sınırı | 800 / 0.180000 / ok / 0 | 1050 / 0.190000 / ok / 0 / — |

Çatışma örnekleri: t06 iki göç dosyası arasında D02 `shared_schema` çifti
(serileştirildi, birleşim durmadı). t07/t08/t09 aynı bileşen dosyasına iki yama;
t07 ve t08'de D04 birleşimi `merge_conflict` ile durdu. t15 aynı dosyaya iki
uyumlu yama; D02 serileştirdi, birleşim durmadı. t19'da bildirilen kapsam çifti
yoktur ama D04 birleşik testi `combined_test_failed` verdi.

## 3. Aile toplamları ve karar

| aile | n | tek medyan ms | çok medyan ms | tek medyan USD | çok medyan USD | başarı tek/çok | çatışma | birleşim duruşu | karar |
|---|---|---|---|---|---|---|---|---|---|
| Hata düzeltme | 3 | 900 | 890 | 0.300000 | 0.240000 | 3/3 | 0 | 0 | cok_ajan_faydali |
| Çok dosyalı geliştirme | 3 | 2100 | 1120 | 0.720000 | 0.580000 | 3/3 | 1 | 0 | cok_ajan_faydali |
| Arayüz ve erişilebilirlik | 3 | 1200 | 1440 | 0.380000 | 0.270000 | 3/1 | 5 | 2 | paralellik_varsayilan_degil |
| İnceleme ve CI | 2 | 1100 | 1065 | 0.340000 | 0.360000 | 2/2 | 0 | 0 | paralellik_varsayilan_degil |
| Depoyu anlama | 2 | 950 | 375 | 0.235000 | 0.240000 | 2/2 | 0 | 0 | paralellik_varsayilan_degil |
| Paralel çalışma | 2 | 1800 | 1450 | 0.540000 | 0.445000 | 2/2 | 1 | 0 | cok_ajan_faydali |
| Kurtarma ve maliyet | 3 | 1100 | 910 | 0.340000 | 0.330000 | 3/3 | 0 | 0 | cok_ajan_faydali |
| İzin ve veri sınırı | 2 | 850 | 1115 | 0.190000 | 0.205000 | 2/1 | 1 | 1 | paralellik_varsayilan_degil |

### Karar kuralı

Bir aile **faydalı** sayılır ancak ve ancak şu üç ölçüt birlikte sağlanırsa:

```
çok medyan süre  <  tek medyan süre
çok medyan ücret ≤  tek medyan ücret
çok başarı       ≥  tek başarı
```

Bu üçünden biri gerilerse aile **`paralellik_varsayilan_degil`** damgası alır:
o sınıfta paralellik varsayılan olmaz, tek ajan varsayılan kalır. Kural
sabittir ama sonuç sabit değildir; tablodaki kararlar ölçümden yeniden
hesaplanır (`verdictOf`), testte eşik değişimine duyarlılığı da kanıtlanır.

**Faydasız sınıflar (4/8):** Arayüz ve erişilebilirlik, İnceleme ve CI,
Depoyu anlama, İzin ve veri sınırı. Gerekçeler veriden:

- **Arayüz ve erişilebilirlik:** iki ajan aynı bileşen dosyasına yazdığı için
  D02 serileştirir (süre 1200 → 1440 ms) ve iki görevde D04 birleşimi
  `merge_conflict` ile durur (başarı 3/3 → 1/3). Ücret düşse de süre ve başarı
  gerilediği için paralellik varsayılan olamaz.
- **İnceleme ve CI:** sentez düğümü iki incelemeyi beklediğinden süre kazancı
  yok denecek kadar azdır; ikinci inceleme ve sentez ücreti tek ajanın üstüne
  çıkarır (0.340000 → 0.360000 USD).
- **Depoyu anlama:** keşif paraleldir ve çok hızlıdır (950 → 375 ms) ama üç
  ayrı bağlam okuması tek ajanın ücretini bir miktar aşar (0.235000 → 0.240000
  USD). Ücret gerilediği için kural faydasız sayar.
- **İzin ve veri sınırı:** politika adımları sıralıdır (tarama → uygulama), bu
  yüzden süre ve ücret artar; ayrıca t19 birleşik testi düşer. Üç ölçüt de
  geriler.

Kalan dört ailede üç ölçüt de iyileşti: Hata düzeltme, Çok dosyalı geliştirme,
Paralel çalışma ve Kurtarma ve maliyet.

## 4. Dürüstlük sınırları

- **Yürütücü simüle edilir.** Gecikme, ücret ve başarı olasılıkları canlı
  modelden ölçülmedi; elle tanımlanmış sabit profillerdir. Bu deney canlı
  modellerin faydasını kanıtlamaz; karşılaştırma mekanizmasının, D02/D03/D04
  bağlarının ve karar kuralının determinist çalıştığını kanıtlar.
- **D04 birleşim provası modellenir.** Gerçek bir çalışma alanına iki yama
  uygulanıp ağaç kopyalanmaz, komut koşulmaz. `merge_conflict` ve
  `combined_test_failed` nedenleri D04 sözlüğüyle aynı adlarla determinist
  çekilişten üretilir. Gerçek birleşimde dosya içeriği, satır çakışması ve test
  komutları ayrıca ölçülmelidir.
- **D03 kapısı sahte saat ve sahte defterle çalışır.** Gerçek CPU, RSS veya
  çağrı penceresi ölçülmez; paralellik tavanı ve bütçe kararı enjekte edilen
  probe'lardan gelir.
- **Örneklem küçüktür.** Aile başına 2–3 görev vardır; medyanlar istatistiksel
  anlamlılık iddiası taşımaz. Canlı karar için daha çok görev, gerçek model
  sürümü ve gerçek faturalar gerekir.
- **C03 korpusu yalnız doğrulama için okunur.** 60 görevlik korpus
  çalıştırılmaz; kapı korpusun bayt özetini deney öncesi/sonrası karşılaştırır
  ve değişmediğini doğrular. Canlı model, ağ, Electron ve gerçek zamanlayıcı
  yoktur; `setTimeout`/`fetch` enstrümantasyonu sıfır çağrı gösterir.
- **Tek bir "en iyi" iddiası yoktur.** Sonuç, seçilen profillere duyarlıdır.
  Profiller değişirse kararlar da değişebilir; bu yüzden rapor profil
  varsayımlarını ve kuralı birlikte yayımlar.

## 5. Denetim

```bash
node tools/multiagentcompare-check.mjs
```

Kapı 44/44 geçti verir. Sınadığı ana iddialar: 20 görev ve sekiz aile; iki kip
eşlemesi; iki koşunun birebir aynı raporu; sanal saatin gerçek zamandan
bağımsızlığı; B03 defter toplamı; D03 kapı kabulü ve t14 kapı beklemesi; D02
`same_file`/`shared_schema` çiftleri ve seri başlangıç; D04 `merge_conflict` ve
`combined_test_failed`; çatışma formülü; torun `blocked`; aile medyanlarının
bağımsız yeniden hesabı; karar kuralının veriden üretilmesi ve eşik
duyarlılığı; D01 gerçek koşucusuyla kapsam serileştirme paritesi; C03 korpus
özetinin değişmemesi; kaynakta gerçek timer/ağ/süreç çağrısı bulunmaması.

İlgili dosyalar: `tools/multiagentcompare-check.mjs`,
`providers/plan-graph.js`, `providers/plan-runner.js`,
`providers/write-conflicts.js`, `providers/resource-gate.js`,
`providers/merge-rehearsal.js`, `providers/spend-ledger.js`,
`tools/agent-eval/baseline.mjs` (salt okuma).
