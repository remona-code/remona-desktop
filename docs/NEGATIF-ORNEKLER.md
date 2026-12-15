# Negatif Örnekler — B11 kataloğu

Bu belge `tools/negativeset-check.mjs` betiğinin kataloğunu, sınıf kapsamasını,
yeni vaka ekleme kuralını ve dürüst sınırlarını açıklar.

Plan kabul maddesi (REMONA-PLAN.md §11 B11):

> Kota yokluğu, tanımsız fiyat, test atlama, zaman aşımı ve eski sonuç için
> en az 25 örnek sürekli sınanır.

Betik çevrimdışıdır: Electron, canlı sağlayıcı, ağ ve harici paket yoktur.
Gerçek modüller `require` edilir; başka denetim kabukla çağrılmaz. Ölçülen süre
bu makinede ~75 ms'dir (fast kademe için uygundur).

```bash
node tools/negativeset-check.mjs
# ... vakalar: 32/32 geçti
# ... === 38/38 geçti ===
```

Katalog kapıları (KATALOG-01…06) vaka sayısı 25'in altına düşerse, kimlik
yinelenirse, bilinmeyen sınıf tanımlanırsa ya da zorunlu beş sınıftan birinde
vaka kalmazsa betiği kırmızı yapar. Her vaka `must()` ile gerçek değişmezi
doğrular; düşen vaka sessizce atlanmaz, `FAIL` olarak yazılır ve çıkış kodu 1
olur.

## Sınıf kapsaması

| Sınıf | Vaka | Kimlikler |
|---|---:|---|
| kota (zorunlu) | 3 | KOTA-01, KOTA-02, KOTA-03 |
| fiyat (zorunlu) | 3 | FIYAT-01, FIYAT-02, FIYAT-03 |
| test atlama (zorunlu) | 3 | ATLA-01, ATLA-02, ATLA-03 |
| zaman aşımı (zorunlu) | 3 | ZAMAN-01, ZAMAN-02, ZAMAN-03 |
| eski sonuç (zorunlu) | 5 | ESKI-01, ESKI-02, ESKI-03, ESKI-04, ESKI-05 |
| diğer (zorunlu değil) | 15 | TEST-SIFIR, TEST-BOZUK, BUTCE-RET, IADE-CIFT, IZIN-BILINMEYEN, IZIN-GENISLETME, ALAN-ILGISIZ, ALAN-DAL, OLAY-TEKRAR, ETKI-BELIRSIZ, SONUC-BILINMEZ, YOL-YASAK, CRITIC-SAHTE, CRITIC-BOS, KOMUT-TEST-DEGIL |

## Katalog

Her satır: kimlik · sınıf · tek satır açıklama · sınanan gerçek modül/değişmez.
"Kardeş" sütunu aynı değişmezi uçtan uca da sınayan mevcut denetimi gösterir;
buradaki vaka o denetimin kopyası değil, tek koşuda toplanan yerel kilididir.

| Kimlik | Sınıf | Açıklama | Modül / değişmez | Kardeş |
|---|---|---|---|---|
| KOTA-01 | kota | Hesap penceresi yok/boş → kapı uydurulmaz; boş kod plan kapısı açmaz | `providers/quota.js` `blockedRunInfo`/`gateWire` | check:plangate |
| KOTA-02 | kota | Eksik pencere kaydı (yalnız `exhausted`) → `token_exhausted`; eksik sayı engeli düşürmez | `providers/quota.js` `blockedRunInfo` | check:plangate |
| KOTA-03 | kota | 429 gövdesi pencere taşımıyor → yine ret; tanınmayan mağaza kodu kapı üretmez | `providers/quota.js` `quotaErrorInfo` | check:plangate |
| FIYAT-01 | fiyat | Tanımsız/kısmi fiyat → üst sınır `null`; açık sıfır oran `0` kalır | `providers/spend-ledger.js` `upperBoundUsd` | check:budgetres |
| FIYAT-02 | fiyat | Tavanlı defterde sayısal olmayan/negatif üst sınır → `bad_max`, girdi yok | `providers/spend-ledger.js` `reserve` | check:budgetres |
| FIYAT-03 | fiyat | Tavansız defter → `no_cap`; defter yok → `no_ledger`, kalan `null` | `providers/spend-ledger.js` `reserve`/`remaining` | check:budgetres |
| ATLA-01 | test atlama | Jest "2 geçti, 1 atlandı" → `unverified/skipped`, pass değil | `providers/test-result.js` `classify` | check:testresult |
| ATLA-02 | test atlama | Yalnız atlanan testler → `unverified/skipped-only` | `providers/test-result.js` `classify` | check:testresult |
| ATLA-03 | test atlama | Kanıtta `skipped=true` → ölçüt sağlanmaz, kabul `criteria_unmet` | `shared/task-state.js` `criterionSatisfied` | check:taskstate |
| ZAMAN-01 | zaman aşımı | Geçen özet gelse bile `timedOut` test → `unverified/timeout` | `providers/test-result.js` `classify` | check:testresult |
| ZAMAN-02 | zaman aşımı | Test olmayan komutta zaman aşımı → `non_test`; test komutu boş çıktıyla → `timeout` | `providers/test-result.js` `classify` | check:testresult |
| ZAMAN-03 | zaman aşımı | Critic: zaman aşımı test kaydı + "testler geçti" → `test-unverified`, verdict fail | `providers/critic.js` `audit` | check:testresult |
| ESKI-01 | eski sonuç | Kanıt sürümü 1, ölçüt sürümü 2 → eski kanıt geçersiz, kabul `criteria_unmet` | `shared/task-state.js` `criterionSatisfied` | check:taskstate |
| ESKI-02 | eski sonuç | `sourceHash` değişti → önceki kanıt bayat, kabul `criteria_unmet` | `shared/task-state.js` `scope_changed` | check:taskstate |
| ESKI-03 | eski sonuç | Eski `seq` olayı `stale_seq` ile reddedilir; durum aynı nesne kalır | `shared/task-state.js` `applyEvent` | check:taskstate |
| ESKI-04 | eski sonuç | Eski denemeden gelen olay `stale_attempt` ile reddedilir | `shared/task-state.js` `applyEvent` | check:taskstate |
| ESKI-05 | eski sonuç | Bilinmeyen/eski `done` sebebi → `unknown`; `finished` bile başarı değil | `providers/run-events.js` `stateOf` | check:runevents |
| TEST-SIFIR | diğer | Sıfır test → `unverified/zero-tests`, asla pass | `providers/test-result.js` `classify` | check:testresult |
| TEST-BOZUK | diğer | Özet yok/ayrıştırılamaz → `unverified/unparseable`; sıfırdan farklı çıkış tek başına `fail` değil | `providers/test-result.js` `classify` | check:testresult |
| BUTCE-RET | diğer | Kalanı aşan rezervasyon reddedilir (`insufficient`, `required`), defter değişmez | `providers/spend-ledger.js` `reserve` | check:budgetres |
| IADE-CIFT | diğer | İkinci iptal çift iade etmez; `settle` sonrası iptal de iade etmez | `providers/spend-ledger.js` `cancel`/`settle` | check:budgetres |
| IZIN-BILINMEYEN | diğer | Bilinmeyen profil kimliği `read`e düşer; yazma reddedilir, gerekçe profil taşır | `providers/perm-profiles.js` `resolveProfile`/`decide` | check:permprofiles |
| IZIN-GENISLETME | diğer | Alt ajan üst izni genişletemez: `isolated` + üst `read` → `read`, kabuk reddi | `providers/perm-profiles.js` `clampProfile`/`decide` | check:permprofiles |
| ALAN-ILGISIZ | diğer | İlgisiz dizin çocuk koşuya verilmez (`unrelated_dir`) | `providers/workspace-claim.js` `verify` | check:workspaceclaim |
| ALAN-DAL | diğer | Kayıt dalı ile canlı HEAD kopuk → `wrong_branch` | `providers/workspace-claim.js` `verify` | check:workspaceclaim |
| OLAY-TEKRAR | diğer | Aynı olay ikinci kez teslimde etki üretmez; defter satırı tek kayda iner | `shared/task-state.js` + `providers/run-events.js` `parseLines` | check:runid |
| ETKI-BELIRSIZ | diğer | Kopma sonrası belirsiz dış etki uzlaşmadan açılmaz; açık onay sonrası sonuç yine `unknown` | `shared/task-state.js` `disconnect`/`effect_confirmed` | check:taskstate |
| SONUC-BILINMEZ | diğer | Bilinmeyen sonuç asla success değil; ölçütsüz kabul `criteria_missing` | `shared/task-state.js` `outcome`/`applyEvent` | check:taskstate |
| YOL-YASAK | diğer | Çalışma alanı dışına yazma (`..`, sürücü, UNC) reddedilir; iç yol açık | `providers/perm-profiles.js` `insideWorkspace`/`decide` | check:permprofiles |
| CRITIC-SAHTE | diğer | Başarılı kabuk (`ls`) + "testler geçti" → `unsupported-test`, verdict fail | `providers/critic.js` `audit` | check:testresult |
| CRITIC-BOS | diğer | Yazan araç çağrısı yokken "düzelttim" → `unsupported-change`, verdict fail | `providers/critic.js` `audit` | check:testresult |
| KOMUT-TEST-DEGIL | diğer | Test komutu olmayan başarılı kabuk kanıt sayılmaz; özet "testler: —" der | `providers/test-result.js` `classify`/`summarize` | check:testresult |

## Yeni vaka ekleme

1. `tools/negativeset-check.mjs` içindeki `CASES` dizisine bir nesne ekleyin:
   `{ id, desc, cls, mod, run }`.
   - `id`: kararlı ve tekil; `^[A-Z][A-Z0-9-]{2,}$` (ör. `KOTA-04`).
   - `desc`: tek satır Türkçe; kardeş denetim varsa `(check:...)` ekiyle.
   - `cls`: `quota`, `price`, `skipped`, `timeout`, `stale` ya da `other`.
   - `mod`: sınanan modül ve fonksiyon/değişmez.
   - `run`: `must(...)` ile gerçek değişmezi doğrulayan fonksiyon; başarıda
     `true` döndürün, async olabilir. Hata `FAIL` ve çıkış 1 üretir.
2. Yalnız çevrimdışı gerçek modülleri içe aktarın. Ağ, Electron, canlı
   sağlayıcı ya da başka denetimi kabukla çağırmak yasaktır.
3. Deterministik olun: `Date.now()`/rastgelelik kullanmayın; sabit `NOW`,
   sabit olay damgası ve sabit fikstür kullanın.
4. Görev durumu fikstürlerinde `seq` 1'den başlayıp boşluksuz artsın ve her
   olay `payload.attempt` taşısın (`applyAll` sırası deneme numarasına bağlı).
5. Kardeş denetimde zaten sınanan bir değişmezi tekrar ediyorsanız kopyalamak
   yerine küçük bir fikstürle yerel olarak doğrulayın; açıklamada kardeşi anın.
6. `node --check tools/negativeset-check.mjs` ve `node tools/negativeset-check.mjs`
   koşun. Katalog kapıları yeni vaka sayısını ve sınıf kapsamasını kendisi
   denetler.

## Sınırlar (dürüst)

- **Kapsam yereldir.** Bu küme çevrimdışı modül değişmezlerini kilitler;
  uçtan uca HTTP/SSE, Electron ve gerçek sağlayıcı davranışı kardeş
  denetimlerin (check:plangate, check:budgetres, check:testresult,
  check:taskstate, check:runid, check:permprofiles, check:workspaceclaim)
  işidir. Bazı değişmezler iki yerde bilinçli olarak sınanır.
- **`providers/agent.js` bilinçli olarak içe aktarılmaz.** Fiyat kapısının
  çekirdeği `spend-ledger.upperBoundUsd`tir; `unpriced`/`partial_price`/`no_max`
  uçtan uca reddi check:budgetres'tedir. Böylece B11 kümesi başka bir çalışanın
  agent.js düzenlemesinden bağımsız kalır.
- **Defter süreç içidir.** `spend-ledger` yeniden başlatmada açık
  rezervasyonları kaybeder; kalıcı mutabakat C05'in işidir. Buradaki vakalar
  tek süreçte ve sıfırlanmış defterle koşar.
- **Bilinen boşluk (katalog dışı).** `spend-ledger.settle` bilinmeyen bir
  `requestId` için kaydı `unknown:true` ve `state:settled` olarak açar; hemen
  ardından `already_settled` döndüğü için gerçek tutar `settledUsd`e YAZILMAZ
  (kalan bütçe olduğundan yüksek görünür). Bu, B03 dosyasında bir uygulama
  hatasıdır; `providers/**` bu görevin sahipliğinde olmadığı için düzeltilmedi
  ve geçmeyen bir vaka yeşil görünmesin diye kataloğa ALINMADI. Düzeltilince
  `GEC-FATURA` adıyla vaka eklenmelidir: geç fatura `unknown:true` + tutar
  `settledUsd`e yazılmalı, ikinci `settle` çift saymamalıdır.
- **Bilinen ayak izi (katalog dışı).** `spend-ledger.reserve(root, id, null)`
  `Number(null) === 0` yüzünden `bad_max` DEĞİL, sıfır bedelli kabul üretir.
  Canlı yol `agent.js` içinde `maxCostUsd == null` kontrolüyle korunur (uçtan
  uca check:budgetres); bu küme `undefined` ve negatif bedeli reddettirir
  (FIYAT-02) ama `null` için çağıran sözleşmesine güvenir. Çağıran kapı
  kaldırılırsa FIYAT-02 genişletilmelidir.
- **Kota metinleri sabit `NOW` ile sınanır.** Geri sayım metni duvar saatine
  bağlıdır; vaka yalnız yapısal kodu ve pencere alanlarını doğrular.
- **Paket kaydı bu görevde eklenmedi.** `package.json`, `tools/ci-tiers.json`
  ve `tools/wiring-check.mjs` dosyaları FILE OWNERSHIP dışındadır. Öneri:
  `"check:negativeset": "node tools/negativeset-check.mjs"` satırı ve
  `ci-tiers.json` içine `tier: "fast"`, `owner: "Kalite"`, `critical: true`
  kaydı (ölçülen ~75 ms).
