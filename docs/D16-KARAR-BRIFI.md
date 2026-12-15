# D16 · Açık beta kapsam kararı — karar brifi

> **Durum: ERTELENDİ (varsayılan) — ÜRÜN İMZASI BEKLİYOR.** Bu belge bir
> öneridir; karar bloğu (§7) **ürün onayı olmadan** doldurulmadı. Plan gereği
> **E–H evreleri D16 onayına ve C13/C14 pilot ölçümüne bağlıdır**; bu brif
> onları açmaz. Plan satırı: "Tekrar kullanım, karar süresi ve görev başına
> maliyet hedeflerinin her biri için sürdür, değiştir veya kapat kararı vardır."

## 1. Bugünkü kanıt durumu

| Alan | Durum |
|---|---|
| Hızlı kademe | **132/132** denetim, 0 başarısız (≈44 sn) |
| Gece kademesi | **68** denetim kayıtlı (bildirilen ≈246 sn; `agentbaseline` tek başına ≈155 sn) |
| Denetim envanteri | **257 `check:*`** betiği, her biri kademe + sahip kayıtlı |
| Referans kaydı | `tools/reference-env.json` · `--verify` MATCH (eklenen 0 / silinen 0, 2026-12-14) |
| Temiz kurulum | İki `npm ci` birebir; kilit dosyası iş boyunca değişmedi |
| C03 deney korpusu | 60 görev (40 dev + 20 heldout), 242 çözüm; kapı 84/84 |
| Canlı model/pilot verisi | **YOK** — C13 insan ölçümü yapılmadı; D06/D15 çevrimdışı sentetik |
| İnsan atamaları | A10 **0/6**, C13 **0/8**, D16 **0/1** — kullanıcı insan olaylarını atladı; kanıt yok, atama kapıyı açmaz (`docs/INSAN-KAPILARI-ATAMA.md`) |
| Kapalı paketler | F01/F08 ve tüm G/H, D16 imzası olmadan açılamaz; zincir `docs/KAPALI-PAKETLER.md` |

**Dürüst sınır:** D15'in süre/ücret profilleri simülasyondur (sahte saat ve
defter, deterministik); D06'nın canlı gözlemi sıfırdır. Bu brif üretim
faydasını değil, **mekanizmaların hazır ve sınırların bilinir** olduğunu
kanıtlar. Beta kapsamı bu nedenle **koşullu** önerilir.

## 2. D15 · Tek vs çok ajan (20 eşlenik görev, simülasyon)

| Aile | n | Süre (tek→çok) | Ücret (tek→çok) | Başarı | Çatışma | Karar |
|---|---:|---|---|---|---|---|
| Hata düzeltme | 3 | 900→890 ms | $0.30→$0.24 | 3/3 | 0 | çok ajan faydalı |
| Çok dosyalı geliştirme | 3 | 2100→1120 ms | $0.72→$0.58 | 3/3 | 1 | çok ajan faydalı |
| Paralel çalışma | 2 | 1800→1450 ms | $0.54→$0.45 | 2/2 | 1 | çok ajan faydalı |
| Kurtarma ve maliyet | 3 | 1100→910 ms | $0.34→$0.33 | 3/3 | 0 | çok ajan faydalı |
| Arayüz ve erişilebilirlik | 3 | 1200→**1440** | $0.38→$0.27 | 3→**1** | 5 (2 duruş) | **paralellik varsayılan değil** |
| İnceleme ve CI | 2 | 1100→1065 | $0.34→**$0.36** | 2/2 | 0 | **varsayılan değil** |
| Depoyu anlama | 2 | 950→375 | $0.235→**$0.24** | 2/2 | 0 | **varsayılan değil** |
| İzin ve veri sınırı | 2 | 850→**1115** | $0.19→**$0.205** | 2→**1** | 1 (duruş) | **varsayılan değil** |

Kural uygulaması: paralel yürütme yalnız ilk dört ailede **opt-in**; diğer
dört ailede tek ajan varsayılandır. (Plan: "Faydasız sınıfta paralellik
varsayılan olmaz.")

## 3. D06 · Model ölçümü ve yönlendirme durumu

- Ölçüm motoru hazır ve kanıtlı: Wilson %95, p95 gecikme, kabul başına
  maliyet, fiyatsız çağrı sıfır sayılmaz, **n<30 → otomatik seçim kapalı**.
- **Canlı örnek yok** (C13). Bu yüzden otomatik model yönlendirmesi betada
  **kapalı**; kullanıcı sabit model seçer (D07 `pinned` yolu) veya elle seçer.
- Otomatik seçim ancak aynı görev sınıfında **≥30 bağımsız gözlem**
  birikince ve pilot kabul oranını düşürmediği görülünce açılır.

## 4. Önerilen açık beta kapsamı

**Varsayılan AÇIK (yerel/anahtar yolu):**
yerel model + kendi anahtarı başlangıç yolları (hesap yolu canlı OAuth
doğrulanana kadar kapalı), `read/edit/isolated` izin profilleri, ortak bütçe
rezervasyonu (ölçülen paralel aşım 16,7× → **0**), çalışma alanı sahipliği,
temiz kopyada doğrulama, ölçüt/kanıt sürümleme, sonuç kartı, kopma güvenliği
(belirsiz sonuç kullanıcı bekler), çevrimdışı profil, kanıt paketi, geri alma
önizleme, artımlı indeks + sembol/test bağları, bağlam seçimi, isteğe bağlı
proje hafızası (kaynak + son kullanma), hassas alan maskeleme.

**Opt-in (kullanıcı açar):**
çok ajan paralelliği yalnız faydalı dört ailede (yazma çakışması + birleştirme
provası zorunlu); riskli değişiklikte ikinci görüş (farklı model, bütçe
içinde, uyuşmazlık kullanıcıya).

**Kapalı:**
otomatik model değiştirme, otomatik dış yazma (GitHub/PR), uzak işçi,
kurum katmanı, editör/LSP entegrasyonu (E evresi).

> **C09 canlı kanıtı artık teknik olarak çalışır** (ajan tetiklemeli; 390/1280
> önce/sonra + otomatik adımlar + `meta.browserEvidence`; canlı kapı 31/31).
> Panel düğmesi/CLI yoktur ve D14 hassas alan maskelemesi bu hatta entegre
> değildir. Bu, beta kapsamı için **ürün imzası yerine geçmez**; D16 kararı
> hâlâ "Ertele (varsayılan)"dır.

## 5. Metrik kararları (plan eşikleri korunur)

| Ölçü | Plan eşiği | Bugünkü kanıt | Öneri | Gözden geçirme koşulu |
|---|---|---|---|---|
| Tekrar kullanım | 4. haftada ≥%35 | Yok (C13 insan) | **Sürdür (koşullu)** | Pilot 4. hafta verisi; eşik değişmez |
| Karar süresi | Rakibe göre medyan −%30 | Yok; C04/C06/D12 mekanizmaları hazır | **Sürdür (koşullu)** | İlk 12 pilot görev; yardımsız bulma oranı |
| Görev başına maliyet | Sabit modele göre −%25 | Yalnız sahte defter; otomatik yönlendirme kapalı | **Değiştir (kapsam)**: otomatik seçim kapalı, elle/sabit model | ≥30 gözlem/sınıf + kabul kaybı ≤2 puan |
| Paralel ajan | Faydalı sınıflarda süre −%25 | Simülasyon: 4/8 aile faydalı | **Değiştir (kapsam)**: yalnız 4 ailede opt-in | Pilot aile bazında tekrar ölçüm |

## 6. Riskler ve durdurma koşulları (plan §10)

Kullanıcı değişikliğinin ezilmesi, bir onayın iki dış etki üretmesi, testsiz
başarı gösterimi, bütçe/veri sınırı aşımı, paralelin faydasız sınıfta
zorlanması, yanlış bulgu artışı, sağlayıcı davranışı değişimi → ilgili yazma
veya genişleme **durur**, olay kaydı açılır, sabit güvenli yola dönülür.
Beta'da otomatik dış yazma olmadığı için ilk üç riskin etkisi yereldir.

## 7. Karar bloğu

| Alan | Değer |
|---|---|
| **Karar (işlenen)** | **☑ Ertele (varsayılan)** — kapsam açılmaz; mevcut iç kullanım sürer. Diğer seçenekler (onay / koşullu onay / daralt) **yalnız Ürün imzasıyla** geçerlidir. |
| Gerekçe | (1) Ürün onayı alınmadı (oturumda yanıt gelmedi); (2) C13/C14 pilot ölçümü yok — plan D–G'yi "sonuçlara göre" açıyor; (3) D06 canlı gözlemi 0, D15 simülasyondur. |
| Daraltma/ek koşullar | — |
| Karar sahibi (Ürün) | **atanmadı — imza bekliyor** |
| Karar tarihi | 2026-12-14 (varsayılan kaydı; ürün imzası değil) |
| Bir sonraki gözden geçirme | C13/C14 pilot ölçümü sonrası |

> **Not (denetim izi):** Bu satırı oturum ajanı doldurdu çünkü seçeneklerden
> "ertele" durumu değiştirmez ve planın bağımlılık kuralıyla tutarlıdır.
> **Bu bir ürün onayı değildir.** Ürün sahibi dilediği an "onay / koşullu
> onay / daralt" seçeneklerinden birini imzalayarak bu bloğu değiştirebilir;
> o zamana kadar E–H evreleri kapalıdır.

**Onaylanan seçenek ne olursa olsun E–H evreleri bu brifle açılmaz:** E–G
plan gereği C13/C14 pilot ölçümüne ve ayrı ürün kararlarına bağlıdır.
