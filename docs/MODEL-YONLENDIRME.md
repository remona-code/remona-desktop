# Kurala bağlı model yönlendirme (D07)

`REMONA-PLAN.md` §11 · D07: "Önce izin ve yetenek elemesi, sonra maliyet ve
başarı karşılaştırması yapılır. Sabit model tercihi üstün gelir." §05 "Maliyet
ve model seçimi" 1–5 bu sırayı ve sabit tercihin üstünlüğünü tanımlar.

Tek karar noktası `providers/model-router.js` → `choose()` fonksiyonudur.
Modül **saftır**: ağ, canlı model, saat, rastgelelik ve dosya sistemi yoktur;
`fs` çağıranın işidir. Aynı girdi aynı baytları verir (deterministik).

## 1. Aşama sırası — zorunlu

| # | Aşama (`stage`) | Kaynak | Elenen adayın gerekçesi |
|---|---|---|---|
| 1 | `permission` | B04 profil kimliği + profil nesnesinin sağlayıcı/model/veri sınıfı listeleri | `profile_provider_denied`, `profile_model_denied`, `data_class_not_allowed` |
| 2 | `capability` | C12 `provider-compat.check` (3 tür × 5 yetenek) | `capability_missing` — `none` her zaman, `unknown` yalnız `bestEffort:true` değilse |
| 3 | `policy` | C06 `outbound.evaluate` sağlayıcı allowlist'i | `provider_not_allowed`, `policy_invalid` (fail-closed) |
| 4 | `ranking` | D06 `model-metrics` ölçümü | `data_class_unfit` (`dataClassOk:false`) |
| 5 | `small_sample` | D06 `n < 30` kuralı | seçim yok; `reason:'small_sample'`, adaylar öneri |

Sıra koddadır ve sabittir: `decision.stages` yürütülen aşamaları bu sırayla
verir, `decision.stage` kararın verildiği son aşamadır. İzinle elenen adayda
**skor alanı hiç üretilmez**: maliyet/başarı o aday için hesaplanmamıştır.
Böylece "önce izin, sonra maliyet" iddiası yalnız yorumla değil, çıktıyla
kanıtlanır.

## 2. Girdi sözleşmesi

```js
const router = require('./providers/model-router');

const sonuc = router.choose({
  providers: [...],              // sağlayıcı kayıtları (id/name + models[])
  needs: {
    caps: ['stream', 'tools'],   // C12 yetenek adları (zorunlu istekler)
    dataClasses: ['proje-kaynak'], // isteğe bağlı veri sınıfları
    taskFamily: 'Hata düzeltme', // isteğe bağlı; D06 kırılımını seçer
  },
  policy: outbound.normalizePolicy(rawPolicy), // C06 nesnesi (ham da olabilir)
  profile: 'edit',               // ya da { id, allow/denyProviders/Models, dataClasses }
  metrics: store.summary(),      // D06 özeti ya da gözlem dizisi
  pinnedModel: { provider: 'p', model: 'm' }, // ya da 'p::m' / 'm'
  bestEffort: false,
});
```

### Profil (B04) ve daraltıcı listeler

`profile` bir profil kimliği (`read` · `edit` · `isolated`) ya da nesnedir:

```js
{
  id: 'edit',
  allowProviders: ['p1', 'p*'],   // varsa yalnız bunlar
  denyProviders: ['p2'],          // her zaman dışlanır
  allowModels: ['m1', 'p1::*'],
  denyModels: ['p1::m2'],
  dataClasses: ['genel'],         // veri sınıfı allowlist'i
}
```

Kimlik B04 `resolveProfile` ile çözülür; bilinmeyen kimlik B04'ün aksiyon
kararında `read`e düşer (fail-closed) ve aday listesini **genişletmez**.

**Dürüst sınır:** B04 sözleşmesi eylem ailesini (okuma/yazma/kabuk) yönetir;
sağlayıcı/model allowlist'i B04'ün parçası değildir. Bu listeler D07 çağıranının
`profile` nesnesine eklediği **daraltıcı** alanlardır. Liste yoksa o eksen
kısıtsızdır; liste varsa kesişim uygulanır. Desenler C06 `globMatch` ile
eşleşir (`*` tek segment, `**` tümü; Windows'ta büyük/küçük harf duyarsız).

### Veri sınıfı süzgeci

`needs.dataClasses` verilirse her sınıf, tanımlı **tüm** allowlist'lerden
geçmelidir: `profile.dataClasses` ve politika nesnesindeki `dataClasses`
(alias `data_classes`). Liste tanımlı değilse o eksen kısıtsızdır.

**Dürüst sınır:** C06 politika dosyasındaki `data` alanı **dosya yolu
glob'larıdır**, veri sınıfı değildir; ikisi karıştırılmaz. `dataClasses`
C06 şemasının parçası değildir (bilinmeyen alan olarak yok sayılır), bu yüzden
C06 `policyVersion` özetine **girmez**. Gerçek dosya düzeyi veri kapısı
`providers/outbound.js` + `agent.js` yolunda yürümeye devam eder.

## 3. Yetenek (C12)

`provider-compat.check` çağrılır. `none` (yetenek yok) her zaman elenir;
`unknown` (uç bildirmiyor) yalnız açık `bestEffort:true` ile geçer. `partial`
geçer, sınırı adayın `capability.degraded` alanında ve gerekçesinde görünür.
`bestEffort` `none`u **açmaz**. Ret gerekçesi C12'nin kendi metnidir:
"sessiz sağlayıcı/model geçişi yapılmadı".

## 4. Sağlayıcı politikası (C06)

`outbound.evaluate({provider, policy, now: 0})` sağlayıcı allowlist'ini uygular.
Politika bozuksa (`policy.error`) hiçbir aday geçmez (`policy_invalid`,
fail-closed); nesne olmayan politika da geçersiz sayılır (sessiz "izinli"
varsayılmaz). `decision.policyVersion` daima C06'nın kararlı 16 hex digest'idir;
politika verilmezse varsayılan politikanın sürümü yazılır. Saat kullanılmaz
(`now: 0`), böylece aynı politika aynı sonucu verir.

## 5. Ölçüm (D06)

`metrics` üç biçimde kabul edilir:

1. D06 gözlem dizisi (dokuz alan) → `model-metrics.summarize` ile kanonik özet,
2. `{ observations: [...] }` → aynı,
3. D06 özeti `{ groups: [...] }` → doğrudan.

Kırılım **model × görev ailesi**dir. `needs.taskFamily` verilirse o aile
süzülür; verilmezse ve bir model birden çok ailede ölçülmüşse ölçüm
**belirsizdir** ve aday otomatik seçime girmez (ölçüsüz sayılır; gerekçe
`decision.blocking` içinde görünür).

D06 ölçümü sağlayıcıları model kimliğinde **birleştirir**; D07 de aynı model
kimliğini kullanır. Sağlayıcı bazlı ayrım gerekiyorsa D06 anahtarının
genişletilmesi ayrı bir iştir (bkz. `docs/MODEL-OLCUM.md` sınırlar).

`dataClassOk:false` olan ölçüm satırı adayı otomatik seçimden çıkarır
(`ranking` aşaması, `data_class_unfit`); aday listede gerekçesiyle kalır ve
tercih edilmez. Fiyatsız gözlem "$0" değildir: `costPerAcceptedUsd` null,
`costComplete:false`.

## 6. Sıralama — deterministik

Yalnız **yeterli örneklemli** adaylar sıralanır. Anahtarlar sırayla:

1. **Wilson %95 alt sınırı** yüksek (`score.wilsonLow`),
2. **kabul edilen görev başına maliyet** düşük (`costPerAcceptedUsd`),
3. **p95 gecikme** düşük (`p95LatencyMs`),
4. **model kimliği** artan (kod noktası sırası),
5. **sağlayıcı kimliği** artan.

Maliyet ya da p95 bilinmiyorsa aday **sona** düşer (sonsuz kabul edilir);
"bilinmiyor" asla sıfır sayılmaz. Tam eşitlikte kimlikler sonucu belirler;
rastgelelik ve saat yoktur. Aday listesi de sağlayıcı + model kimliğine göre
sıralanır; sağlayıcı girdi sırası sonucu değiştirmez.

## 7. Küçük örneklem kuralı

`n < 30` (D06 `smallSample`) **ya da ölçüm yok/belirsiz** olan bir aday varsa:

- `ok:false`, `reason:'small_sample'`, `chosen:null`,
- adaylar `status:'eligible'` + gerekçeleriyle **öneri** olarak listelenir,
- `decision.suggested` en iyi öneriyi, `decision.blocking` engelleri taşır,
- D06 uyarı metni birebir korunur:
  `küçük örneklem: <model> × <aile>: n=<n> < 30; otomatik seçim kapalı`.

Eşik plan §05 madde 2'den gelir: aynı görev sınıfında **30 bağımsız örnek**.
Bu kapı yalnız otomatik seçimi kapatır; kullanıcı seçimini engellemez.

## 8. Sabit model kuralı

`pinnedModel` verildiyse:

- Model izin profili → yetenek → sağlayıcı politikası süzgeçlerinden **geçmek
  zorundadır**; geçtiyse **kazanır** (maliyet/başarı karşılaştırması ve küçük
  örneklem kapısı uygulanmaz),
- Profil/politika reddederse `ok:false`, `reason:'pinned_not_allowed'`,
  `chosen:null` — **başka modele sessizce geçilmez**,
- Yetenek reddederse `reason:'pinned_capability_missing'`,
- Model bulunamazsa `pinned_not_found`; çıplak model kimliği birden çok
  sağlayıcıda varsa `pinned_ambiguous` (sağlayıcı belirtilmelidir).

Kabul edilen biçimler: `'saglayici::model'`, `'model'` (tek sağlayıcıda
eşleşiyorsa) ya da `{ provider, model }`. Sabit modelde `decision.stage`
`'pinned'` olur ve `decision.stages` yalnız izin/yetenek/politika aşamalarını
taşır: sıralamanın koşmadığı böylece görünür.

## 9. Çıktı sözleşmesi

```js
{
  ok: true,
  reason: '',              // ret kodları: small_sample, no_candidate,
                           // pinned_not_allowed, pinned_capability_missing,
                           // pinned_not_found, pinned_ambiguous, invalid_input
  detail: '',
  chosen: { provider: 'p', model: 'm' } | null,
  candidates: [{
    provider, model,
    status: 'eligible' | 'excluded',
    reason,                // her adayda DOLU
    stage,                 // elenme/karar aşaması
    code?, score?, capability?,
  }],
  decision: {
    stage,                 // kararın verildiği aşama
    stages: ['permission', 'capability', 'policy', 'ranking', 'small_sample'],
    policyVersion,         // C06 16 hex (daima dolu)
    metricsUsed: [...],    // sıralamada görülen D06 satırları
    profile, caps, dataClasses, taskFamily, pinned, bestEffort,
    metricsSource, metricsErrors,
    suggested?, blocking?, // yalnız small_sample rettinde
  },
}
```

## 10. Tek çağrı entegrasyon noktası

Bugün canlı ajan/geçit **bağlanmamıştır** (D08 ve sonrası). Bağlanacağı tek
nokta `choose()`dir; çağıran model seçimini başka yerde yeniden yazmaz:

```js
const router = require('./providers/model-router');
const outbound = require('./providers/outbound');
const modelMetrics = require('./providers/model-metrics');

const policy = outbound.readPolicy(workspace);      // fs çağıranda
const metrics = modelMetrics.summarize(observations); // ya da D06 defteri özeti
const sonuc = router.choose({
  providers: visibleProviders,                       // store/catalog kayıtları
  needs: { caps: ['stream', 'tools'], taskFamily, dataClasses },
  policy,
  // 'read' | 'edit' | 'isolated' ya da daraltıcı listeli nesne:
  // { id: runProfile, denyProviders: [...] }
  profile: { id: runProfile },
  metrics,
  pinnedModel: config.pinnedModel || null,
  bestEffort: config.bestEffort === true,
});
if (!sonuc.ok) {
  // sonuc.reason + sonuc.candidates gerekçeleri kullanıcıya gösterilir;
  // BAŞKA model denenmez (sessiz geçiş yok).
}
```

Bu pakette `agent.js`/`gateway.js` dosyalarına **dokunulmadı**; entegrasyon
D08'in (ikinci görüş) veya model seçimi görevini devralan işin kapsamındadır.

## 11. Okuma yolu (CLI)

```sh
node tools/modelrouter-check.mjs --choose girdi.json
```

Girdi `choose()` ile aynı nesnedir; çıktı JSON'dur. Çıkış kodları: `0` seçim
(ok:true), `3` açık ret (ok:false; `reason` alanı okunur), `2` geçersiz girdi
(bozuk JSON/dosya). CLI hiçbir şey yazmaz.

## 12. Kapı ve senaryolar

`tools/modelrouter-check.mjs` çevrimdışıdır; sentetik D06 gözlemleri, C12
matrisi, C06 politikası ve B04 kimliğiyle `choose()`i sınar. Zorunlu
senaryolar:

| Senaryo | Kanıt |
|---|---|
| a | Ucuz + 30/30 model profil dışı → seçilmez; `stage:'permission'`, skor yok |
| b | `toolCall:false` + tools → `none`; bilinmeyen uç → `unknown`; `bestEffort` yalnız `unknown`u açar |
| c | Sabit 18/30 pahalı model 30/30 ucuzu ezer; profil/politika reddi `pinned_not_allowed`, başka aday seçilmez |
| d | n=10 → `small_sample`, aday öneri; sabit modelde kapı uygulanmaz |
| e | Wilson → maliyet → p95 → kimlik; fiyatsız model sona düşer |
| f | Aday yok → `no_candidate`, her adayın gerekçesi + son aşama |
| g | Aynı girdi iki koşuda bayt-özdeş; sağlayıcı sırası sonucu değiştirmez |
| h | `policyVersion` 16 hex; allowlist ucuz/başarılı modeli maliyetten önce eler |

## 13. Sınırlar (dürüst)

- **Pilot verisi yok.** C13 eşlenik pilotu insan emeğidir; bu ağaçtaki kanıt
  sentetik D06 gözlemleri + C03 korpus derecelendirmesidir. Canlı model,
  sağlayıcı ve ağ iddiası yoktur.
- **`dataClasses` uzantıdır.** C06 şemasında veri sınıfı alanı yoktur; router
  yalnız çağıranın verdiği listelerle daraltır ve bu alan C06 `policyVersion`
  digest'ine girmez. Dosya düzeyi veri kapısı C06'nın kendi yolundadır.
- **Profil listeleri router sözleşmesidir.** B04 yalnız eylem ailesini yönetir;
  sağlayıcı/model allowlist'i burada tanımlanır. B04 kimliği yine tek kaynaktan
  (`resolveProfile`) çözülür.
- **Ölçüm model kimliğinde birleşir.** Aynı model iki sağlayıcıda ölçülmüşse
  D06 istatistiği birleşiktir; sağlayıcı bazlı ayrım D06 anahtarının
  genişletilmesini gerektirir.
- **Bütçe ve ikinci görüş yok.** D03 kaynak paylaştırıcı (para/çağrı bütçesi)
  ve D08 koşullu ikinci görüş bu modülün kapsamı dışındadır; `choose()` yalnız
  model kararı verir.
- **Glob davranışı platforma bağlıdır.** C06 `globMatch` Windows'ta büyük/küçük
  harf duyarsızdır; kimlik desenleri bu kuralı devralır.
- **Aday havuzu çağıranın sorumluluğundadır.** `providers` listesi boşsa ya da
  modeller taşımıyorsa `no_candidate` döner; router kendi başına katalog
  çekmez.
