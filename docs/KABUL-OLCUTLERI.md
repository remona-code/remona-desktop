# Kabul ölçütleri (C01)

`REMONA-PLAN.md` §11 · C01: **"Her zorunlu madde için sabit kimlik, doğrulama
türü ve sorumlu vardır. Değişen madde önceki onayı düşürür."**

Bu belge `providers/criteria.js` sözleşmesini, küme sürümü/onay kuralını, kanıt
eşleştirmesini ve okuma yollarını tanımlar. Modül saf ve bağımlılıksızdır
(saat, rastgelelik, dosya, ağ, npm paketi yok); aynı girdi her zaman aynı
kaydı ve aynı `criteriaVersion` özetini verir. A08
(`shared/task-state.js`) kabul kapısının **tek yetkilisidir**; bu modül onun
kurallarını yeniden yazmaz, yalnız ölçüt kümesini ve okuma raporunu üretir.

## 1. Ölçüt kaydı

```js
{
  criterionId: 'K1',            // sabit kimlik; bir kez kullanılır
  required: true,               // zorunlu mu?
  kind: 'hidden-test',          // doğrulama türü (aşağıda)
  testRef: 'tests/a.test.js::bos-girdi', // türe göre biçim
  reviewer: 'kalite',           // sorumlu (zorunlu maddede boş olamaz)
  version: 1,                   // madde sürümü; içerik değişince artar
  text: 'Boş girdi hata vermeli' // isteğe bağlı açıklama (≤ 400)
}
```

| Alan | Kural |
|---|---|
| `criterionId` | `^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,119}$`; küme içinde tekil. Silinen kimlik `retiredIds`e girer ve **yeniden kullanılamaz**. |
| `required` | Tam `true`/`false`. Eksik/başka tür reddedilir. |
| `kind` | Beş türden biri; bilinmeyen tür reddedilir. |
| `testRef` | Türe göre daralır (aşağıdaki tablo). Boş/denetim karakterli değer reddedilir. |
| `reviewer` | Zorunlu maddede boş olamaz; ≤ 120 karakter. Plan kabulü "sorumlu vardır" der. |
| `version` | ≥ 1 tam sayı. `defineSet` verileni korur (defterden geri yükleme); `changeSet` kendisi atar. |
| `text` | İsteğe bağlı; ≤ 400 karakter. |

Küme en fazla 200 madde taşır.

### Doğrulama türleri ve `testRef`

| `kind` | Anlamı | `testRef` biçimi |
|---|---|---|
| `hidden-test` | Görünür test + gizli kontrol | Test kimliği/yolu: `tests/a.test.js::case` (boşluksuz) |
| `forbidden-path` | Yasak yol yazılmamalı | Glob/yol: `secrets/**`, `*.pem` (boşluksuz) |
| `answer-match` | Saklı yanıt anahtarıyla karşılaştırma | Serbest metin (denetim karakteri yok) |
| `needs-live-run` | Çevrimdışı puanlayıcı doğrulayamaz | Koşum tarifi/komutu (serbest metin) |
| `human` | İnsan onayı/gözden geçirme | Kontrol listesi/karar başvurusu (serbest metin) |

## 2. Küme sürümü

`defineSet(liste, { retiredIds })` listeyi normalleştirir, kimliğe göre sıralar
ve `criteriaVersion` üretir:

- **Zorunlu kümenin** kanonik özetidir: `cv1-` + 64 bit kararlı karışım.
- Aynı zorunlu küme, farklı **sırada** aynı özeti verir (sıra içerik değildir).
- Bir maddenin içeriği (`required`, `kind`, `testRef`, `reviewer`, `text`) ya
  da `version` değişince özet **değişir**.
- İsteğe bağlı maddelerin değişikliği zorunlu özeti değiştirmez; bu bilinçli
  bir sınırdır (aşağıda §6).
- Zorunlu madde yoksa özet boş kümenin özetidir; rapor yine
  `criteria_missing` der, **asla `accepted` demez**.

`changeSet(önceki, yeniListe)` her madde için `added | removed | changed`
üretir:

- **İçerik değişmediyse** sürüm korunur (yalnız sıra değiştiyse değişiklik yok).
- **İçerik değiştiyse** `version = önceki + 1`.
- **Yeni madde** `version = 1` ile eklenir.
- **Silinen madde** `retiredIds`e yazılır; aynı kimlikle yeniden eklenemez
  (`criterion_reused`).
- A→B→A geri dönüşte sürüm 3 olur: eski onay **geri gelmez**.

## 3. Onay ve düşme kuralı (çekirdek)

Onay kaydı:

```js
{ criteriaVersion: 'cv1-…', approvedBy: 'kalite', approvedAt: 1700000000000 }
```

- Onay **yalnız aynı `criteriaVersion`a bağlıysa geçerlidir**
  (`checkApproval` → `state:'valid'`).
- Küme özeti değiştiyse eski onay `state:'invalid', reason:'criteria_changed'`
  olur. Bu, madde değişince/eklenince/çıkınca **önceki onayın düştüğünün**
  kanıtıdır.
- Onay yoksa `state:'none'` (geçerli değil, ama "değişti" de değil).
- Bozuk onay kaydı `bad_approval` ile geçersizdir.
- Rapor `status` sırası: `criteria_missing` → `approval_invalid` →
  `criteria_unmet` → `accepted`. Onay geçersizse zorunlu maddeler dolu olsa
  bile rapor `accepted` demez.

## 4. Kanıt eşleştirme

`report(set, evidenceByCriterion, { approval })` her madde için şu durumdan
birini verir: `satisfied | unsatisfied | unverified | missing-evidence`.

Kanıt kaydı en az `{ criterionId, criterionVersion, result, testsRun?,
skipped?, parseable?, approvedBy? }` taşır. Sıra:

1. Kanıt yok → `missing-evidence` (`no-evidence`).
2. `criterionId` başka maddeye ait → `unverified` (`evidence-mismatch`).
3. `result:'failed'` → `unsatisfied` (`test-failed`, kanıtlı başarısızlık).
4. `result:'passed'` değil → `unverified` (`bad-result`).
5. **`criterionVersion` maddenin güncel `version`ına eşit değilse →
   `unverified` (`stale-criterion-version`). Eski sürüm kanıtı ASLA
   `satisfied` olamaz.**
6. `skipped:true` → `unverified` (`skipped`).
7. `human`: `approvedBy` boşsa `unverified` (`approver-required`).
8. Diğer türlerde `testsRun ≥ 1` ve `parseable:true` şart (`zero-tests` /
   `unparseable`) — A08 `criterionSatisfied` ile aynı çekirdek.

`report.status` yalnız okuma görünümüdür; kabul kararı A08 `accepted`
olayınındır. İki yol aynı kanıt kurallarını kullanır (A08 `criterionSatisfied`
+ `criteriaReport`), böylece rapor ile kabul kapısı ayrışmaz.

## 5. Koşuya bağlama ve defter

Koşu isteği (mevcut `/v1/agent/run` gövdesi) şu isteğe bağlı alanları
taşıyabilir:

| Alan | Anlamı |
|---|---|
| `criteria` | Ölçüt dizisi (yukarıdaki kayıt). Boş dizi `criteria_missing` demektir. |
| `criteria_version` | Beklenen küme özeti. Verildiyse hesaplananla **eşleşmek zorundadır**; değilse koşu reddedilir. |
| `criteria_retired` | Önceki koşulardan emekli kimlikler (isteğe bağlı; yeniden kullanımı engeller). |
| `criteria_approval` | `{ criteriaVersion, approvedBy, approvedAt }`. Küme yoksa reddedilir. |

Geçersiz küme **sessizce yok sayılmaz**: koşu model çağrısından önce açık
hatayla reddedilir. Geçerli küme şu olaylarla **aynı koşu defterine** yazılır
(ikinci defter yok):

| Defter olayı | İçerik |
|---|---|
| `criteria` | `{ criteriaVersion, criteria, retiredIds, report }` — normalleşmiş küme |
| `criterion_added` | A08'in mevcut olayı; madde başına bir satır (köprü) |
| `criteria_approval` | Onay kaydı; raporda geçerli/geçersiz görünür |

`run-events.js` projeksiyonu bunları `meta.criteria`, `meta.criteriaApproval`
ve `meta.criteriaEvents` alanlarına alır; canlı akış ile defterden replay aynı
görünümü verir. `criterion_added` satırları
`criteria.taskEventsFromLedger(events)` ile A08 zarfına çevrilebilir; A08
kuralları (sürüm, sıra, kabul kapısı) kopyalanmaz.

## 6. Okuma yolları

- **Masaüstü:** `/v1/agent/events` yanıtındaki `run.criteria` özeti +
  `meta.criteria`; sonuç kartında "Kabul ölçütleri" satırı. Kartta zorunlu
  ölçüt yoksa/onay düştüyse/zorunlu madde karşılanmadıysa genel karar yeşil
  olamaz.
- **CLI:** `remona run <runId>` çıktısına `ölçütler:` bölümü eklenir (sürüm,
  onay durumu, madde başına durum). `--json` aynı raporu `criteria` alanında
  verir.
- **Ağ geçidi:** Ayrı uç yok; mevcut `/v1/agent/events` özeti `run.criteria`
  taşır.

## 7. Sınırlar

- İsteğe bağlı madde değişikliği zorunlu küme özetini değiştirmez; onay
  yalnız zorunlu kümeye bağlıdır.
- Emekli kimlikler koşular arasında otomatik taşınmaz: istemci
  `criteria_retired` ile taşımazsa eski bir kimlik yeni koşuda yeniden
  kullanılabilir.
- Kanıt bağlama (test → ölçüt) C02'nin işidir. C01'de koşu raporu kanıtsızdır
  ve bunu `missing-evidence` olarak **açıkça** söyler; sahte yeşil üretmez.
- `human` türü A08'e henüz ayrı bir kanıt kuralı olarak bağlanmadı: A08 genel
  kapısı `testsRun ≥ 1` ister. İnsan onayı C01 raporunda ve onay kaydında
  görünür; A08'in tür-duyarlı kanıt kuralı C02/C04'e aittir.
- `criteriaVersion` kriptografik imza değildir; değişimi görünür kılan kararlı
  bir özettir. Kaynak/yama/ortam özetleriyle imza zinciri C02'ye aittir.
- `version` alanının sahibi küme modelidir: istemci onu yalnız defterden geri
  yüklerken taşımalıdır. Keyfî sürüm atamak, kanıt eşleşmesini çağıranın
  beyanına bırakır; üretim yolu `changeSet`tir.
- Ölçütler model istemine otomatik enjekte edilmez; bağlama defter/rapor
  düzeyindedir.
