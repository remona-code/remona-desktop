# Koşullu ikinci görüş (D08)

`REMONA-PLAN.md` §11 · D08: "Yalnız belirsiz veya riskli değişiklikte ve kalan
bütçe içinde bağımsız inceleme çalışır. Uyuşmazlık kullanıcıya gider."
§05 "Maliyet ve model seçimi" 3–5 rezervasyonun çağrıdan **önce** yapılmasını,
kalan bütçenin tavan − kesinleşen − açık rezervasyon olduğunu ve iptal/geç
faturanın defter kurallarıyla çözülmesini ister. §06 "Birim maliyet" ikinci
görüşün yalnız gerektiğinde harcama yapmasını gerektirir.

Tek karar noktası `providers/second-opinion.js` → `shouldReview()` ve
`verdict()` fonksiyonlarıdır. Modül **saftır ve bağımlılıksızdır**: ağ, canlı
model, saat, rastgelelik ve dosya sistemi yoktur. D07 yönlendirici (`router`) ve
B03 bütçe defteri (`ledger`) **çağıran tarafından enjekte edilir**. Aynı girdi
aynı baytları verir (deterministik).

## 1. Ne zaman çalışır? — tetikler

Tetiklerden **herhangi biri** varsa ikinci görüş açılır. Hiçbiri yoksa
`run:false, reason:'not_risky'` döner ve **hiçbir rezervasyon yapılmaz**.

| Kod | Koşul | Not |
|---|---|---|
| `test_evidence` | `evidence.testEvidence !== 'pass'` | `fail`, `unverified`, eksik/boş hepsi tetikler (B02 semantiği) |
| `critic` | `evidence.criticVerdict !== 'ok'` | `warn` ve `fail` tetikler; eksik sonuç da fail-closed |
| `unsupported_claims` | `evidence.claimsUnsupported === true` (ya da boş olmayan liste) | Critic'in kanıtsız iddiası |
| `diff_size` | `diffLines > config.maxDiffLines` **veya** dosya sayısı `> config.maxFilesChanged` | Varsayılan **300 satır / 15 dosya**; sınırlar kapsayıcıdır (300/15 riskli değil). Boyut bilinmiyorsa fail-closed tetikler |
| `secret_adjacent` | `change.touchesSecrets` doğru/boş değil | Gizli/anahtar komşu değişiklik |
| `destructive_shell` | `change.destructiveShell` doğru/boş değil | Yıkıcı kabuk komutu işaretli |
| `scope_outside` | `change.scopeOutsideWorkspace` doğru/boş değil | Çalışma alanı dışı kapsam |
| `uncertain_primary` | Ana model `smallSample`/ölçüsüz, ya da ölçüm doğrulanamıyor | D07 aday listesindeki ana modelin `score`u yoksa / `measured !== true` / `smallSample === true` ise tetikler |

Tetik listesi **kanonik sırada** ve tekrarsızdır (`TRIGGER_ORDER`). Ayrıntılar
`triggerDetails` nesnesindedir. `config.maxDiffLines` / `config.maxFilesChanged`
ile eşikler değiştirilebilir; geçersiz değer varsayılana döner.

**Temiz örnek:** test kanıtı `pass`, critic `ok`, desteklenmeyen iddia yok,
diff 40 satır / 2 dosya, işaretler kapalı, ana model n ≥ 30 ölçümlü →
`run:false, reason:'not_risky'`. Defterde satır oluşmaz.

## 2. Bütçe kuralı

1. Seçilen inceleyicinin **en yüksek bedeli** belirlenir. Sıra: açık
   `reviewerMaxCostUsd` → model kaydındaki `maxCostUsd`/`upperBoundUsd` → B03
   `upperBoundUsd(price, ctx)`. Hiçbiri yoksa bedel **bilinmiyordur**; "$0"
   sayılmaz ve çağrı başlamaz (`budget_insufficient`, `budget.code:'no_max'`).
2. Çağrıdan **önce** B03 `ledger.reserve(rootRunId, requestId, maxCostUsd)`
   çağrılır. Kural (plan §05 madde 3):
   `kalan = tavan − kesinleşen ücret − açık rezervasyonlar`.
3. Kalan yetmiyorsa `run:false, reason:'budget_insufficient'` döner;
   `budget:{requiredUsd, remainingUsd, capUsd, code}` değerleri görünür.
   B03 reddi **atomiktir**: defterde inceleme adına satır kalmaz, açık
   rezervasyon oluşmaz. En yüksek bedel, çağıranın bildirdiği kalan ile
   defterin kalanından **küçük olanı** aşıyorsa rezervasyon hiç denenmez.
4. Başarılı karar `reserve:{requestId, maxCostUsd, rootRunId}` taşır. Varsayılan
   `requestId` aynı ana model + aynı değişiklik için deterministik bir hash'tir
   (`second-opinion:<sağlayıcı>::<model>:<8 hex>`); deneme başına ayrı kimlik
   gerekiyorsa `requestId` açıkça verilir.
5. Çağrı bittikten sonra gerçek ücret **B03 kurallarıyla** kesinleştirilir:
   `settleReview()` → ikinci settle `already_settled` döner, tutar iki kez
   yazılmaz. Vazgeçilirse `cancelReview()` → iade **tam bir kez** yapılır;
   `cancelReview({ambiguous:true})` faturası bilinmeyen çağrıda rezervasyonu
   **tutar** ve geç `settle` mutabakatı beklenir. İkinci kopya iade mantığı
   yoktur; tümü B03 defterindedir.

## 3. Bağımsızlık kuralı

İnceleyici, ana modelden **farklı sağlayıcı VE farklı model** olmak zorundadır:

- Seçim D07 `choose()` ile yapılır. Ana sağlayıcının **tüm modelleri** ve ana
  model kimliğinin geçtiği **her sağlayıcı** aday havuzundan çıkarılır
  (`excludePrimary`). Böylece aynı model kimliği başka sağlayıcıda da seçilemez.
- İnceleme çağrısında `pinnedModel` **devralınmaz** (`null`): sabit tercih ana
  işin modelidir; inceleyici D07 sıralamasıyla bağımsız seçilir. Ana model
  sabitlenmiş olsa bile aynı model inceleyici olarak atanamaz.
- D07'nin izin → yetenek → politika → sıralama → küçük örneklem kapıları
  aynen uygulanır. D07 bağımsız aday seçemezse (aday yok, profil/politika reddi,
  `small_sample`) karar `run:false, reason:'no_independent_reviewer'` olur ve
  **bütçeye dokunulmaz**.
- Aynı sağlayıcıda başka model ya da başka sağlayıcıda aynı model kimliği
  bağımsız sayılmaz. Aday yoksa **kendi kendini inceleme çalışmaz**.

## 4. Uyuşmazlık ve kullanıcı kararı sözleşmesi

`verdict({primary, reviewer})` iki görüşü karşılaştırır. Her taraf
`{conclusion:'accept'|'reject', reasons:[...], provider?, model?}` ya da kısa
bir sonuç metnidir; `verdict:'ok'/'fail'` ve `reason`/`issues` alanları da
normalleştirilir (`ok/pass/approve… → accept`, `fail/block/reject… → reject`).

- **Anlaşma** yalnız iki taraf da **aynı ve bilinen** sonucu verdiğinde oluşur
  (accept/accept ya da reject/reject). `userDecision:null`, `requiresUser:false`
  — kullanıcıya soru sorulmaz.
- Diğer her durum **uyuşmazlıktır**: farklı sonuçlar, bir tarafın bilinmeyen
  sonucu (`warn`, eksik, tanınmayan) ve iki tarafın da bilinmemesi. Kayıt:

```js
{
  kind: 'disagreement',
  primary:  { provider, model, conclusion, reasons },
  reviewer: { provider, model, conclusion, reasons },
  reasons: [
    'birincil görüş: accept — testler geçti',
    'ikinci görüş: reject — kenar durumu eksik',
    'görüşler uyuşmuyor: accept ≠ reject',
    'karar kullanıcıya gider — otomatik çözüm yok',
  ],
}
```

Çıktı `status:'disagreement'`, `agreement:false`, `requiresUser:true` taşır.
**Otomatik çözüm, sessiz seçim ve "birini kazanan sayma" yoktur**; kayıtta
`chosen`/`winner`/`resolved` alanı üretilmez. B06 karar yüzeyi bu kaydı
kullanıcıya gösterir.

## 5. Girdi / çıktı

```js
const so = require('./providers/second-opinion');
const ledger = require('./providers/spend-ledger'); // B03
const router = require('./providers/model-router'); // D07

const karar = so.shouldReview({
  primary: { provider: 'p1', model: 'buyuk-model' },
  change: {
    filesChanged: ['src/a.js', 'src/b.js'],
    diffLines: 42,
    touchesSecrets: false,
    destructiveShell: false,
    scopeOutsideWorkspace: false,
  },
  evidence: { testEvidence: 'pass', criticVerdict: 'ok', claimsUnsupported: false },
  budget: { remainingUsd: 0.80, capUsd: 2, rootRunId: 'run-42' },
  router,                                  // D07 modülü (choose)
  ledger,                                  // B03 defteri
  routerInput: {                           // D07 girdisi
    providers: [...],
    needs: { caps: ['stream', 'tools'], taskFamily: 'Hata düzeltme' },
    metrics: modelMetrics.summary,
  },
  reviewerMaxCostUsd: 0.05,                // inceleyicinin en yüksek bedeli
  requestId: 'review-run-42-1',            // isteğe bağlı
  config: { maxDiffLines: 300, maxFilesChanged: 15 }, // isteğe bağlı
});

// Temiz:  { run:false, reason:'not_risky', triggers:[] }
// Riskli: { run:true, reviewer:{provider,model}, reserve:{requestId,maxCostUsd,rootRunId},
//           triggers:[...], budget:{remainingBefore,remainingAfter,requiredUsd,capUsd} }
// Bütçe:  { run:false, reason:'budget_insufficient', budget:{code,requiredUsd,remainingUsd,capUsd} }
// Aday:   { run:false, reason:'no_independent_reviewer', detail }
```

Çağrı yapıldıktan sonra:

```js
so.settleReview({ reserve: karar.reserve, actualUsd: gercekUsd, ledger });
// ya da
so.cancelReview({ reserve: karar.reserve, ledger });
so.cancelReview({ reserve: karar.reserve, ledger, ambiguous: true });
```

## 6. Sınırlar (dürüst)

- **Yalnız mekanizma.** Bu modül canlı model çağırmaz, inceleyici yanıtı
  üretmez, gerçek ücreti bilmez. İkinci görüşün çalıştırılması, yanıtın
  toplanması ve `settle`/`cancel` çağrıları çağıranın sorumluluğundadır.
- **Tetik işaretleri çağırandan gelir.** `touchesSecrets`, `destructiveShell`,
  `scopeOutsideWorkspace`, `diffLines` ve `filesChanged` bu modül tarafından
  diff taranarak üretilmez; C06/B02/güvenlik katmanlarının verdiği meta veridir.
  Bilinmeyen diff boyutu fail-closed tetikler.
- **D07 kapısı bağlayıcıdır.** İnceleyici küçük örneklemliyse ya da izin/
  yetenek/politika süzgecinden geçemiyorsa otomatik seçim yapılmaz; ikinci
  görüş başlamaz. Bu, D07'nin "yetersiz örnekte otomatik seçim kapalı"
  kuralının devamıdır.
- **B03 defteri süreç içidir.** Uygulama yeniden başlarsa açık rezervasyonlar
  kaybolur (kalıcı mutabakat C05'in işidir). `settle`/`cancel` bu modülde
  otomatik çağrılmaz; çağıran unutursa rezervasyon açık kalır.
- **`requestId` hash'i kriptografik değildir.** Aynı değişiklik + aynı ana model
  için deterministik kimlik üretir; çakışma olasılığı bu kullanım için kabul
  edilir. Kesin kimlik gerekiyorsa `requestId` açıkça verilir.
- **Kapı çevrimdışıdır.** `tools/secondopinion-check.mjs` sentetik D06 ölçümü,
  sahte sağlayıcı kayıtları ve gerçek B03 defteriyle çalışır; canlı model,
  sağlayıcı ve ağ iddiası yoktur. İnceleyicinin gerçek yanıt kalitesi bu kapının
  kapsamı dışındadır (D15 ölçümü).

## 7. Kapı

```sh
node tools/secondopinion-check.mjs
```

Kapı şunları sınar: her tetiğin ayrı ayrı ateşlemesi, temiz değişiklikte
sessizlik, varsayılan/özel eşikler, bütçe yetersizliğinde **defterde iz
kalmaması**, tam kalan sınırı, bedel bilinmeyince çağrı başlamaması, farklı
sağlayıcı + farklı model zorunluluğu, ana modelin D07 havuzundan çıkarılması,
sabit modelin devralınmaması, `no_independent_reviewer`, anlaşma/uyuşmazlık
kayıtları, tek settle / tek iade / belirsiz iptal, determinizm ve modülün
bağımlılıksız/saflığı.

CI kaydı: `check:secondopinion` · **NIGHTLY** (statik, çevrimdışı; fast bütçesi
dolu). Ayrıntılı senaryo tablosu ve sayaç kapı çıktısındadır.
