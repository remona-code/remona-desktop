# Kanıtı sürüme bağla (C02)

`REMONA-PLAN.md` §11 · C02: **"Kaynak, bağımlılık, test tanımı veya ortam
değişince ilgili kanıt eski olarak işaretlenir. Geçerli kanıt yeniden
açılabilir."**

Bu belge `providers/evidence.js` sözleşmesini, kanonik kapsam özetlerini,
eskime kararını, defter olaylarını ve okuma yollarını tanımlar. Modül saf ve
bağımlılıksızdır (saat, rastgelelik, dosya, ağ, npm paketi yok). Tatmin kapısı
burada DEĞİLDİR: "eski kanıt ölçütü tatmin etmez" kuralı
`providers/criteria.js` raporunda, kabul kararı A08
(`shared/task-state.js`) `accepted` olayındadır. C01'in
`docs/KABUL-OLCUTLERI.md` belgesi küme/onay kuralını, bu belge yalnız kanıt
sürümünü anlatır.

## 1. Kanıt kaydı

```js
{
  evidenceId: 'ev1-…',          // kaydın İÇERİĞİNDEN türetilen kimlik
  criterionId: 'K1',
  sourceHash: 'src1-…',         // kaynak kapsamı
  patchHash: 'patch1-…',        // yama / çalışma ağacı
  environmentHash: 'env1-…',    // ortam (node/platform/model…)
  testHash: 'test1-…',          // test tanımı
  result: 'passed',             // passed | failed | error | unknown
  artifactRef: 'artifact.txt',  // isteğe bağlı: yeniden açmada okunacak eser
  recordedAt: 1700000000000,    // isteğe bağlı: çağırandan gelir
  // isteğe bağlı bağlam alanları (C01 eşleştirmesi okur):
  criterionVersion: 1, testsRun: 2, parseable: true, skipped: false, approvedBy: ''
}
```

| Alan | Kural |
|---|---|
| `evidenceId` | `ev1-` + kaydın kanonik gövdesinin 64 bit özeti. Elle düzenlenen kayıtta tutmaz → `evidence_tampered`. |
| `criterionId` | C01 ile aynı dar desen; boş/denetim karakterli değer reddedilir. |
| Dört `*Hash` | Boş olabilir: "bu boyut bağlanmadı" demektir. Güncel özet verilmişse boş bağlanmış alan **eski** sayılır (fail-closed). |
| `result` | `passed | failed | error | unknown`. B02 `pass/fail/unverified` ajan katmanında eşlenir. |
| `artifactRef` | ≤ 300 karakter; yeniden açmada okunacak çalışma alanı yolu. |
| `recordedAt` | Sonlu sayı ya da sayısal metin; saat modüle girmez. |
| `criterionVersion` | C01 kuralı: maddenin güncel `version`ına eşit değilse kanıt zaten tatmin etmez. |

`validate(record)` kaydı normalleştirir ve kimliği yeniden hesaplar. Kimlik
tutmuyorsa `ok:false, error:'evidence_tampered'` döner; **tahrif edilmiş kayıt
hiçbir kapıdan geçmez**.

## 2. Kanonik kapsam özetleri

Dört özet de kararlıdır: aynı girdi her zaman aynı özeti verir.

| Özet | Girdi | Normalleştirme |
|---|---|---|
| `sourceHash` | Açık dosya listesi `[{path, content}]`, yol→içerik nesnesi ya da çağıranın özeti (düz metin / `{digest}`) | Dosya sırası önemsiz (yola göre sıralanır). CRLF/LF farkı ve **dosya sonundaki** boşluk önemsiz. İç boşluk ve içerik önemli. `\` → `/`, baştaki `./` atılır. Aynı yol iki kez → `duplicate_path`. |
| `patchHash` | Diff metni (sıra duyarlı) ya da dosya anlık görüntüsü listesi | Diff metninde yalnız CRLF/LF ve dosya sonu normalize edilir; satır sırası önemli. Liste biçiminde kaynakla aynı kurallar. |
| `testHash` | Test dosyaları/metinleri | Kaynakla aynı normalleştirme. |
| `environmentHash` | Nesne (`node`, `platform`, `arch`, `model`, `deps`…) ya da çağıranın özeti | Anahtar sırası önemsiz; metin değerler kırpılır; iç içe nesne kanonik sıralanır. |

`hashScope({source, patch, tests, environment})` dört özeti, normalleşmiş
yolları ve **hangi boyutun çağıran özeti olduğunu** (`digests`) döndürür.
Çağıranın verdiği özet çalışma alanından yeniden hesaplanamaz; rapor o boyutu
denetlemez (yanlış "eski" üretmemek için).

Özetler 64 bit kararlı karışımdır (`criteria.js` ile aynı algoritma);
kriptografik imza DEĞİLDİR. İmza zinciri C08'in işidir.

## 3. Eskime kararı

`compare(record, current)` boyut boyut karşılaştırır:

- `current` içinde **verilmeyen** boyut denetlenmez ("bu raporda bakılmadı").
- Verilen ve farklı olan her boyut nedene girer: `source`, `patch`,
  `environment`, `test`.
- Durum: değişiklik yoksa `valid`; tek boyutsa `stale-<boyut>`; birden çoksa
  `stale-multiple`. `reasons` dizisi değişen boyutları **sabit sırayla**
  (`source, patch, environment, test`) taşır.
- Kayıtta alan boş, güncel özet doluysa neden `…_unbound` olur; kanıt geçerli
  sayılmaz.

`statuses(records, current)` son kaydı ölçüt başına seçer ve rapor sözlüğünü
üretir: `valid | stale:<boyut[+boyut]> | stale:tampered`. Bozuk/oynanmış kayıt
`stale-tampered` olur ve ASLA `valid` değildir.

## 4. Tatmin kapısı (kural burada değil)

`criteria.report(set, evidenceByCriterion, { evidenceStatus })`:

1. Kanıt yok → `missing-evidence`.
2. `result:'failed'` → `unsatisfied` (başarısızlık eski olsa da gizlenmez).
3. Sürüm/biçim/sıfır test kuralları C01'deki gibi işler.
4. **`evidenceStatus` `valid` değilse → `unverified`, neden `stale-evidence`.
   Eski kanıt ASLA `satisfied` olamaz; zorunlu maddede `criteria_unmet` olur.**
5. Öğede `evidenceStatus` (`valid | stale:… | missing`) ve `staleReasons`
   raporlanır. `opts.evidenceStatus` verilmeyen C01 çağrıları eski davranışı
   korur (yalnız sürüm/biçim denetimi).

A08 `criterionSatisfied` zaten `state.hashes` ile kanıt özetlerini
karşılaştırır; C02 bu kuralı **kopyalamaz**, kanıtların doğru özetlerle
kaydedilmesini ve raporlanmasını sağlar.

## 5. Bağlama (ajan isteği)

`/v1/agent/run` gövdesine eklenen isteğe bağlı alanlar:

| Alan | Anlam |
|---|---|
| `criteria_scope` | `{ source, patch, tests, environment }`. İçerikler istekte taşınır; ajan dosya okumaz. Özetler `evidence.js` ile hesaplanır. |
| `criteria_evidence` | Kanıt dizisi. Her giriş: `criterionId`, `result` **ya da** B02 `testResult`, isteğe bağlı `testsRun/parseable/skipped/approvedBy/artifactRef/recordedAt`, isteğe bağlı açık `*Hash` (kapsamı ezer). |
| `criteria_current` | Güncel kapsam özetleri. Verilirse kanıtlar bunlarla karşılaştırılır; kanıt eskiyse **kayıt anında** `stale-*` olur. |
| `recorded_at` | Kanıtta `recordedAt` yoksa kullanılacak saat. |

Geçersiz küme, kapsam (yinelenen yol, bozuk özet) ya da bilinmeyen ölçüte
kanıt **fail-closed** reddedilir; koşu model çağrısından önce durur.

## 6. Defter olayları

Aynı koşu defterine yazılır (ikinci defter yok):

| Olay | İçerik |
|---|---|
| `criteria_scope` | `{ criteriaVersion, sourcePaths, testPaths, patchPaths, environment, digests, sourceHash, patchHash, environmentHash, testHash }` — **içerik değil, yollar + özetler** (gizli/şişkin veri deftere girmez). |
| `criteria_evidence` | Kanıt kaydı + kayıt anındaki `evidenceStatus`/`staleReasons`. |

Projeksiyon bunları `meta.criteriaScope` ve `meta.criteriaEvidence` alanlarına
alır; `run.criteria.evidence` ölçüt başına kayıt anındaki durumu özetler.
Defter satırındaki kanıt düzenlenirse kimlik tutmaz ve okuma yüzeyi
`stale:tampered` gösterir.

## 7. Okuma ve yeniden açma

- **CLI:** `remona run <runId>` her ölçüt satırına `kanıt: geçerli | ESKİ
  (kaynak: stale:source) | kanıt yok` ekler; kapsamı ve yeniden açılan geçerli
  kanıtı basar. CLI güncel özetleri **çalışma alanından** yeniden hesaplar
  (yol çalışma alanı dışına çıkarsa/okunamazsa işaret koyar → kanıt eski
  görünür).
- **`--json`:** `criteria.items[].evidenceStatus`, `criteria.items[].staleReasons`,
  `evidence.statuses[]` ve `evidence.reopened[]` (eser + `modelCalled:false`).
- **Masaüstü:** sonuç kartı ölçüt satırında eski kanıtı `eski kanıt` yazar
  (genel karar zaten yeşil olamaz).
- **Yeniden açma:** `evidence.reopen(records, evidenceId, current, {artifacts})`
  geçerli kanıtı yeniden doğrular ve `artifactRef`in eserini döndürür; **model
  çağırmaz**. Eski kanıt açılmaz: durum + gerekçe döner, eser verilmez.

## 8. Sınırlar

- Özetler kriptografik imza değildir; `evidenceId`yi yeniden hesaplayan
  bilinçli sahtecilik yalnız C08 imza zinciriyle engellenir. Bu modül elle/yanlış
  düzenlemeyi saptar (`evidence_tampered`).
- Çağıranın verdiği özet (`digests.*=true`) yeniden hesaplanamaz; rapor o
  boyutu denetlemez. Sınır açıkça JSON'da `digests` olarak görünür.
- Ortamda yalnız **bağlanmış anahtarlar** güncellenir; bağlamada olmayan
  anahtar sonradan eklenmez.
- Dosya içeriği deftere yazılmaz; rapor yolları çalışma alanından okur. Dosya
  silinmiş/taşınmışsa kanıt eski olur (sessiz geçerli kalmaz).
- A08'in tür-duyarlı kanıt kuralı (ör. `human`) C04'e aittir; C02 yalnız
  sürüm/eskime zincirini kurar.
