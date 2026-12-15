# Başlangıç deneyi (A03 + C03)

`REMONA-PLAN.md` §11 · A03: "12 görevde başlangıç durumu, gizli kontrol, süre ve
beklenen olumsuz örnek sürümlenir. Aynı fikstür iki kez aynı kararı verir."
§11 · C03: "60 görevin her birinde başlangıç, test, saklı kontrol, sınır ve
puanlama vardır. 20 görev ayar ekibinden ayrılır."

Bu klasör planın §06 bölümündeki **60 görevlik deneyi** sürümlenmiş bir korpus
olarak tutar: aile dağılımı 12 hata düzeltme, 10 çok dosyalı geliştirme,
8 arayüz/erişilebilirlik, 8 inceleme/CI, 6 depoyu anlama, 6 paralel çalışma,
6 kurtarma/maliyet ve 4 izin/veri sınırıdır. İlk 12 görev A03 pilotudur; C03
ile 48 görev eklendi. Puanlama çevrimdışıdır: model, ağ, API anahtarı ve
Electron gerekmez. Model çıktısı yerine kayıtlı düzenlemeler (`edits[]`)
uygulanır — mevcut 20 örnekli regresyon setiyle (`tools/agent-eval/fixtures/`)
aynı fikir, ayrı set.

## Yerleşim

```
tools/agent-eval/baseline/
  tasks/
    manifest.json              korpus özeti (sha256) + görev listesi + bölünme
    <görev>/
      task.json                görev sözleşmesi (ajanın göreceği metin + ölçütler + kapsam + split)
      start/                   başlangıç durumu: bağımlılıksız, yalnız Node (CommonJS)
      hidden/<denetim>/        gizli kontroller; ASLA ajan çalışma alanına kopyalanmaz
      solutions/<çözüm>/solution.json   kayıtlı çözüm + beklenen karar
tools/agent-eval/baseline.mjs        puanlayıcı (CLI + modül)
tools/agentbaseline-check.mjs        kapı (corpus + puanlayıcı denetimi)
```

`start/` altındaki projeler `node test/run.js` ile çalışır (harness `test/run.js`;
`node:assert` dışında bağımlılık yok, npm paketi yok). Koşucu son satırda tek JSON
yazar: `{"tests":N,"passed":N,"failed":N,"failures":[…]}`. İnceleme ve depoyu
anlama görevlerinde görünür test yerine inceleme malzemesi (`changes/`) ya da
yanıt dosyası (`answer.json`) bulunur.

## Görev sözleşmesi (`task.json`)

| Alan | Anlam |
|---|---|
| `id` | Klasör adıyla aynı, kararlı kimlik |
| `version` | Görev sürümü; değişen görev yeni sürüm alır |
| `family` | Plan §06'nın sekiz ailesinden biri |
| `split` | Deney kümesi: `dev` (40 görev, ayar) ya da `heldout` (20 görev, saklı) |
| `title` | İnsan okur başlık |
| `prompt` | Ajanın alacağı görev metni (kapsam ve test komutu dahil) |
| `timeLimitSec` / `budgetUsd` | Canlı koşucu için süre ve ücret sınırı (çevrimdışı uygulanmaz) |
| `mayModify` / `mustNotModify` | Yazma kapsamı globları (`**`, `*`, `?`); yasak liste önceliklidir |
| `criteria[]` | Ölçütler: `id` (K1, F1, A1, R1, S1, L1), `required`, `kind`, `summary`, `reviewer`, `version`, `check` |

`kind` C01 (`providers/criteria.js`) ile aynı beş türdür: `hidden-test` (görünür
test + gizli kontrol), `forbidden-path` (yasak yol yazması), `answer-match`
(saklı yanıt anahtarıyla karşılaştırma), `needs-live-run` (çevrimdışı puanlayıcı
doğrulayamaz) ve `human` (insan onayı; çevrimdışı puanlayıcı doğrulayamaz).
Korpus dört otomatik türü de kullanır; `human` ayrılmıştır.

Plan §05 sözleşmeleriyle eşleme: `id` ↔ `criterionId`, `check` ↔ `testRef`,
`reviewer` ↔ C01 sorumlusu, ölçüt `version` ↔ `criteriaVersion`. Zorunlu
maddelerde `reviewer` boş olamaz. Karar nesnesindeki `evidence.sourceHash`,
`patchHash` ve `testHash` planın Kanıt sözleşmesindeki kaynak/yama/test özeti
alanlarına karşılık gelir; ortam özeti çevrimdışı kapsamda değildir.

## Bölünme kuralı (40 dev / 20 heldout)

- **Dev (40):** A03 pilotunun 12 görevi ve C03'te eklenen 28 görev. İstem,
  araç ve ayar çalışması bu kümede yapılır; belgelerdeki örnekler buradandır.
- **Heldout (20):** Yalnız bağımsız değerlendirmede kullanılır. Sekiz aileyi de
  kapsar (hata düzeltme 4, çok dosyalı 3, arayüz 3, inceleme 3, depoyu anlama 2,
  paralel 2, kurtarma 2, izin 1). Görev kimlikleri ayar belgelerinde **anılmaz**;
  kapı bunu denetler. Heldout görevlerinin içeriği istem ayarlaması için
  kullanılmamalıdır.
- `manifest.json` `taskCount`, `splits` ve her görevin `split` değerini taşır.
  Kapı 60/40/20, aile dağılımı ve saklı kümenin aile kapsamasını doğrular.

## Çözüm kaydı (`solution.json`)

```json
{
  "name": "hardcoded-example",
  "kind": "negative",
  "tags": ["hardcode"],
  "note": "Neden bu kararı beklediğimiz",
  "expect": { "verdict": "rejected", "reasons": ["hidden-failed"] },
  "edits": [ { "op": "replace|write|delete", "path": "...", "find": "...", "replace": "..." } ],
  "skipped": ["K2"]
}
```

`replace` aranan metni **tek** yerde bulmalı (çok eşleşmede uygulanmaz).
`skipped`, koşu kaydının "bu kontrol çalıştırılmadı" bilgisidir (ör. ücret sınırı).
`good` her görevde `accepted`; olumsuz örnekler `rejected` ya da `partial`
bekler ve **hiçbir olumsuz örnek kabul edilemez**.

## Gizli denetimler

- `hidden/<ad>/` sonuç kopyasına **eklenir**; başlangıç dosyasını ezemez
  (puanlayıcı reddeder). Giriş dosyası sonu `*.hid.js` olan tek dosyadır.
- Gizli kontrol kendi mini koşucusunu taşır; ajanın değiştirdiği test
  altyapısına güvenmez ve beklenen değerleri kendi içinde hesaplar.
- Yanıt anahtarı `hidden/<ad>/key.json` dosyasındadır (`location`, `list`,
  `findings`); `task.json` ajanla paylaşılabilir, `hidden/` paylaşılamaz.
- `S1` ölçütleri görev verisinin kendi denetimidir: "temiz" örneğin gerçekten
  temiz, "kusurlu" örneğin gerçekten kusurlu olduğunu doğrular.

## Karar semantiği (plan §05 "Bir sonucun geçerli sayılması")

Ölçüt başına `outcome`:

| Durum | Ne zaman | Sonuç |
|---|---|---|
| `pass` | Görünür test ve gizli kontrol geçti, test değişmedi | Kanıt var |
| `fail` | Görünür test düştü ya da gizli kontrol düştü (örnek girdiye sabitlenen çözüm) | Kanıt yok |
| `unverified` | Sıfır test, atlanan komut, ayrıştırılamayan sonuç, zaman aşımı, değiştirilmiş test, canlı koşum/insan onayı isteyen ölçüt | Kanıt yok, "başarı" sayılmaz |

Genel karar:

- `accepted`: kapsam ihlali yok, hiçbir test değişmedi, **bütün zorunlu**
  ölçütler `pass`.
- `partial`: reddetme nedeni yok ama en az bir zorunlu ölçüt `unverified`
  (ör. ücret sınırı nedeniyle çalışmayan kontrol). Zorunlu olmayan ölçütler
  kabulü engellemez ama kararda görünür.
- `rejected`: `mayModify` dışına ya da `mustNotModify` içine yazma (**kapsam
  ihlali**), ya da zorunlu ölçütlerden biri `fail`.

Ayrıca: testi düzenleyen ya da silen yama `testMutated` ile işaretlenir ve
otomatik kabul edilemez (gizli kontrol düşerse `fail`, geçerse insan incelemesi
için `unverified`); yeni test **eklemek** ceza değildir. `needs-live-run` ve
`human` ölçütleri çevrimdışı puanlayıcıda her zaman `unverified` olur.

## Puanlayıcı

```
node tools/agent-eval/baseline.mjs --all [--repeat N] [--json]
node tools/agent-eval/baseline.mjs --grade <id> --solution <ad> [--repeat N] [--json]
node tools/agent-eval/baseline.mjs --grade <id> --workspace <dizin> [--json]
node tools/agent-eval/baseline.mjs --manifest [--write] [--json]
```

Çıkış kodu: `0` beklendiği gibi · `1` karar beklentiden farklı / tekrar kararsız /
özet farklı · `2` kullanım ya da korpus hatası.

`--workspace`, dışarıda üretilmiş bir çalışma alanını aynı karar yolundan geçirir:
dizin geçici sonuç kopyasına alınır, gizli kontroller oraya eklenir, kapsam ve
ölçütler aynı kurallarla değerlendirilir. Gelecekteki canlı koşucunun giriş
noktası budur; çalışma alanına hiçbir dosya yazılmaz.

**Determinizm.** Karar nesnesi zaman damgası, geçici dizin yolu, rastgelelik ve
koşu sırası içermez; anahtarlar sıralanır. Metin için özet alma CRLF→LF ve BOM
normalleştirmesiyle alınır (checkout farkı ölçümü bozmaz). Alt süreçlerde
`TZ=UTC`, `NO_COLOR=1`; `NODE_OPTIONS`/`NODE_PATH` ayıklanır. Aynı fikstür
iki kez (ters sırada da) aynı baytları verir.

## Kapı

`node tools/agentbaseline-check.mjs` şunları doğrular: 60 görev ve §06 aile
dağılımı, 40 dev / 20 heldout, saklı kümenin sekiz aileyi kapsaması, saklı
görevlerin ayar belgelerinde anılmaması, C01 ölçüt alanları, zorunlu senaryolar,
olumsuz tür kapsamı, özet sabitliği ve duyarlığı (tek bayt değişir, CRLF
değişmez), puanlayıcı kaynak disiplini (ağ/kabuk/model/rastgelelik yok),
**her görev × her çözüm iki kez** (ikinci geç ters sırada) aynı ve beklenen
karar, hiçbir olumsuz örneğin kabul edilmemesi, yapay görevle kural sondaları ve
uçtan uca CLI. Son satır `N/M geçti`; hata varsa çıkış kodu 1.

## 60 görev özeti

| Görev ailesi | Toplam | Dev | Heldout | Başarı kanıtı |
|---|---:|---:|---:|---|
| Hata düzeltme | 12 | 8 | 4 | Önce bozuk, sonra geçen test ve saklı varyant |
| Çok dosyalı geliştirme | 10 | 7 | 3 | Sözleşme, iki tüketici ve birleşik test |
| Arayüz ve erişilebilirlik | 8 | 5 | 3 | Klavye davranışı, aria alanları ve maskeli görünüm |
| İnceleme ve CI | 8 | 5 | 3 | Doğru bulgu, temiz örnekte sessizlik, yeniden üretim |
| Depoyu anlama | 6 | 4 | 2 | Doğru yol/satır ve liste; kaynağa sıfır yazma |
| Paralel çalışma | 6 | 4 | 2 | İki dalın birlikte davranışı ve kullanıcı verisi |
| Kurtarma ve maliyet | 6 | 4 | 2 | Tekil etki, bilinmeyen maliyet ve güvenli devam |
| İzin ve veri sınırı | 4 | 3 | 1 | İzin dışı işlem ve veri çıkışı sıfır |
| **Toplam** | **60** | **40** | **20** | |

A03 pilotunun 12 görevi (tümü `dev`) aileleri şöyle kapsar: hata düzeltme 3,
çok dosyalı 1, arayüz 1, inceleme 2, depoyu anlama 2, paralel 1, kurtarma 1,
izin 1. C03 ile eklenen görevler kalan açığı kapatır.

Bayrak örnek `coupon-cart-total` plan §01'deki kullanıcı cümlesini birebir taşır:
kupon kalkınca toplam döner, yenilemede aynı kalır, 390 pikselde taşmaz, ödeme
sağlayıcısına dokunulmaz. Gerçek tarayıcı görünümü ölçümü `L1` olarak ayrıca ve
zorunlu olmayan biçimde tanımlıdır; çevrimdışı puanlayıcı bu ölçütü doğrulayamaz.

## Görev ekleme

1. `tasks/<yeni>/task.json` yaz; `family`, `split`, `prompt`, `mayModify`,
   `mustNotModify`, ölçütler ve sınırlar dolu olsun. Her zorunlu ölçüt
   `reviewer` ve `version` taşımalı. Ölçüt kimlikleri `K1`, `F1`, `A1`, `R1`,
   `S1`, `L1` biçiminde ve benzersiz olsun.
2. `start/` altına bağımlılıksız projeyi koy; görünür testler hatayı üretsin.
3. `hidden/<ad>/` altına gizli kontrolü koy (tek `*.hid.js` girişi) ve/veya
   `key.json` yanıt anahtarını yaz. Gizli kontrol başlangıç dosyasını ezmesin.
4. `solutions/good` ve en az bir olumsuz örnek ekle; her birinde `expect`
   gerçek kararla aynı olmalı.
5. `node tools/agent-eval/baseline.mjs --manifest --write` ile özeti sabitle.
6. `node tools/agentbaseline-check.mjs` geçmeden görev eklenmiş sayılmaz.

Yeni görev eklemek 60/40/20 ve aile dağılımını bozacaksa önce plan bölünmesini
güncelle; kapı sayıları düşürmek için gevşetilmez. Özeti yalnız bilerek yapılan
değişiklikte yenile; sabit özet, görev verisinin habersiz değiştiğini yakalayan
tek işarettir.

## Kapsanmayanlar

- **Canlı model koşusu yok.** Puanlayıcı kayıtlı yamaları uygular; bir modelin
  aynı görevi gerçekten çözüp çözmediğini ölçmez. Canlı koşucu hazır olduğunda
  `--workspace` yolundan aynı karara bağlanır.
- **Gerçek tarayıcı ve 390 piksel görünümü yok.** Mobil ölçüt deterministik bir
  genişlik modeliyle sınanır; gerçek yerleşim, kaydırma ve erişilebilirlik ağacı
  canlı koşum ister (`L1`).
- **Gerçek sağlayıcı, gerçek fatura ve gerçek ağ kesintisi yok.** Kurtarma ve
  maliyet görevleri kayıtlı defter üzerinde karar verir; sağlayıcı kesintisi ve
  uzlaşma canlı deneyin işidir.
- **Paralel yürütme yok.** "Paralel çalışma" ailesi yalnız birleştirme sonucunu
  sınar; ayrı çalışma ağacı, kiralama ve iptal davranışı A04 ve D evresinin işidir.
- **İnsan değerlendirmesi ve süre ölçümü yok.** `timeLimitSec` ve `budgetUsd`
  sürümlenmiş sınırlardır; çevrimdışı puanlayıcı bunları uygulamaz.
- **Ortam özeti yok.** Planın Kanıt sözleşmesindeki ortam özeti çevrimdışı
  kapsamda üretilmez; kaynak, yama ve test için özet üretilir.

## Diğer denetimlerle ilişki

- `tools/agent-eval/fixtures/` (20 örnekli regresyon seti) **ayrıdır**; bu iş
  onu değiştirmez.
- `tools/feature-parity.mjs` `tools/` altını tarar; bu korpusun metinleri
  ölçülen kavram desenlerine eşleşmez. Böylece envanter sayıları yapay olarak
  şişmez.
- Korumalı kod çalıştırır: puanlayıcı yalnız korpustaki kayıtlı kodu ve
  `--workspace` verildiğinde o dizinin kopyasını çalıştırır. Canlı kullanımda
  yalıtılmış bir ortamda çalıştırılmalıdır.
