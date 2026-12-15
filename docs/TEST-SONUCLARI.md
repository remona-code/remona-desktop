# Test sonuçları ve kanıt semantiği (B02)

`REMONA-PLAN.md` §11 · B02: **"Başarılı kabuk, başarısız test, sıfır test ve
atlanan test ayrı görünür. Örneklerin hiçbirinde sahte başarı oluşmaz."**

Bu belge `providers/test-result.js` sözleşmesini, kanıt kurallarını,
desteklenen koşucuları ve bilinen sınırları tanımlar. Plan §05 "Bir sonucun
geçerli sayılması" ile Ölçüt/Kanıt veri sözleşmelerinin araç düzeyindeki ilk
uygulamasıdır: bir komutun **çıkış kodu 0** olması test kanıtı değildir.

## Kayıt sözleşmesi

`classify({ command, exitCode, stdout, stderr, timedOut })` saf fonksiyondur
(bağımlılık yok) ve kararlı bir kayıt döner:

| Alan | Değer | Anlam |
|---|---|---|
| `kind` | `test` · `non_test` | Komut tanınan bir test koşucusu mu? |
| `runner` | `npm`, `jest`, `pytest`, `go`, … | Tanınan koşucu; `non_test` ise `''` |
| `testsRun` | ≥ 0 | Koşucunun raporladığı test toplamı |
| `passed` | ≥ 0 | Geçen test sayısı |
| `failed` | ≥ 0 | Düşen test sayısı (pytest `error` dâhil) |
| `skipped` | ≥ 0 | Atlanan test sayısı (`todo`, `ignored`, `pending`, `cancelled`, `xfailed`, `deselected` dâhil) |
| `parseable` | mantıksal | Koşucu özeti ayrıştırılabildi mi? |
| `exitCode` | tam sayı · `null` | Sürecin çıkış kodu; bilinmiyorsa `null` |
| `evidence` | `pass` · `fail` · `unverified` | Kanıt kararı |
| `reason` | sabit kod | Kararın gerekçesi (aşağıda) |

Kayıt saat, yol, kullanıcı veya makine bilgisi taşımaz: **aynı girdi aynı
kaydı verir**. `summarize(record)` araç sonucu metnine giren kompakt Türkçe
özeti üretir.

## Kanıt kuralları

`pass` **yalnız** şu koşulların tamamı sağlandığında verilir:

1. Komut tanınan bir test koşucusudur (`kind:'test'`).
2. Özet ayrıştırılabilmiştir (`parseable:true`).
3. `testsRun ≥ 1` ve `passed ≥ 1`.
4. `failed === 0` ve `skipped === 0`.
5. `exitCode === 0` ve zaman aşımı yoktur.

Bunlardan biri düşerse asla `pass` verilmez:

| Durum | `evidence` | `reason` |
|---|---|---|
| Düşen test var (`failed > 0`) | `fail` | `failed` |
| Ayrıştırılabilir özet + çıkış ≠ 0 | `fail` | `exit-nonzero` |
| Sıfır test | `unverified` | `zero-tests` |
| Yalnız atlanan test | `unverified` | `skipped-only` |
| Geçen + atlanan test | `unverified` | `skipped` |
| Geçen test yok, düşen de yok | `unverified` | `no-passed` |
| Çıktı ayrıştırılamadı (çıkıştan bağımsız) | `unverified` | `unparseable` |
| Zaman aşımı | `unverified` | `timeout` |
| Çıkış kodu bilinmiyor (`null`) | `unverified` | `exit-unknown` |
| Test komutu değil | `unverified` | `non-test` |

Ayrıştırılabilir bir özet yoksa çıkış kodu ne olursa olsun **kanıt yoktur**:
çıkış ≠ 0 tek başına `fail` yapmaz. `exit-nonzero` yalnız özet ayrıştırıldığı
hâlde süreç sıfırdan farklı çıktıysa kullanılır (ör. özet yazıldıktan sonra
çöken koşucu).

Öncelik sırası: **zaman aşımı → düşen test → sıfır test → yalnız atlanan →
atlanan → geçen test yok → çıkış kodu → geçen**. Zaman aşımı, çıktının bir
kısmı geçen özete benzese bile testlerin bitmediğini gösterir.

`fail` ile `unverified` ayrımı önemlidir: düşen test **kanıtlı başarısızlıktır**;
sıfır/atlanan/ayrıştırılamayan/zaman aşımı ise **kanıt yokluğudur**. İkisi de
başarı sayılmaz, ama kullanıcıya farklı görünür.

## Desteklenen koşucular

| Koşucu | Örnek komut | Özet biçimi |
|---|---|---|
| `npm` | `npm test`, `npm run test*` | İç koşucunun özeti (jest/vitest/node/JSON) |
| `yarn` | `yarn test`, `yarn run test*` | İç koşucunun özeti |
| `pnpm` | `pnpm test`, `pnpm run test*` | İç koşucunun özeti |
| `bun` | `bun test`, `bun run test*` | `N pass` / `N fail` / `N skip`, `Ran N tests` |
| `node-test` | `node --test` | `ℹ tests N` / `ℹ pass N` / `ℹ fail N` (TAP `#` öneki de) |
| `node-script` | `node test/run.js` | `node:test` özeti ya da son satırda JSON `{"tests","passed","failed","skipped"?}` |
| `jest` | `jest`, `npx jest` | `Tests: X passed, Y failed, Z skipped, T total` |
| `vitest` | `vitest run`, `npx vitest` | `Tests  X passed \| Y failed (T)` |
| `pytest` | `pytest`, `python -m pytest` | `X passed, Y failed, Z skipped in 0.12s` / `no tests ran` |
| `go` | `go test ./...` | `ok`/`FAIL` paket satırları + `--- PASS/FAIL/SKIP` |
| `cargo` | `cargo test` | `test result: ok. X passed; Y failed; Z ignored` |
| `dotnet` | `dotnet test` | `Failed: 0, Passed: N, Skipped: M, Total: T` |
| `mocha` | `mocha` | `N passing` / `M failing` / `K pending` |

Sarmalayıcılar (`npx`, `pnpm exec`, `yarn exec`, `npm exec`) ve `cd x && …`
zincirleri tanınır. `npm run build`, `git status`, `ls`, `node build.js` gibi
komutlar `non_test` olur; çıktılarında test özeti benzeyen bir metin geçse bile
kanıt üretmez.

`go test` ayrıntısız çalıştırıldığında (ör. `-v` yok) kişi başı test satırı
yoktur; her `ok` paketi en az bir geçen test sayılır. Ayrıntılı çıktıdaki
`--- SKIP` satırları görünür ve `pass` engellenir.

## Agent ve critic bağlantısı

- `providers/agent.js → runBash` sonucu `testResult` alanını taşır; araç
  metnine kompakt özet eklenir:
  `testler: 12 geçti · 0 başarısız · 1 atlandı → doğrulanmadı (atlanan test var)`.
  Test olmayan komutlarda satır açıkça `test değil · kanıt sayılmaz` der.
- Kayıt `tool_result` olayına da eklenir; arayüz ve denetimler aynı kaydı okur.
- Kanıt izinde (`runState.calls`) çağrıya `testResult` iliştirilir.
- `providers/critic.js` artık **başarılı kabuk çağrısını test kanıtı saymaz**.
  "Testler geçti" iddiası yalnız son test koşusunun `evidence:'pass'`
  olmasıyla desteklenir. Düşen test `test-failed`, sıfır/atlanan/ayrıştırılamayan/
  zaman aşımı `test-unverified` bulgusuyla **fail** verir. Test koşusu hiç
  yoksa eski `unsupported-test` bulgusu korunur.
- Test olmayan bir komutun kaydı, daha önce geçen test kanıtını silmez; son
  **tanınan test** koşusu belirleyicidir.

## Sınırlar

- **Kapalı kutu test komutları.** `make test`, `./run-tests.sh` ya da özel bir
  `npm test` betiği yapılandırılmış özet yazmıyorsa `non_test`/`unparseable`
  olur; başarı iddiasına kanıt vermez. Betik son satıra
  `{"tests":N,"passed":N,"failed":N,"skipped":N?}` yazarsa (A03 korpusu gibi)
  kanıt üretilir.
- **go test -v yok.** Atlanan testler yalnız ayrıntılı çıktıda görünür; kritik
  işlerde `go test -v ./...` önerilir.
- **stdout/stderr birleşik ayrıştırılır.** Koşucu özeti hangi akışa yazarsa
  yazsın bulunur; ancak ikisinin sırası korunmaz.
- **Kısmi çıktı.** Bash çıktısı tavanı aşılırsa özet son satırlarda kaybolabilir;
  bu durumda sonuç `unverified` olur (asla `pass` değil).
- **Kapsam denetimi yok.** B02 testlerin *çalıştığını ve geçtiğini* söyler;
  değişen dosyaların kapsandığını, testin değiştirilmediğini ya da sonucun
  güncel sürüme ait olduğunu kanıtlamaz. Bunlar C02 ve B10'un işidir.
- **Süre/bellek ölçümü yok.** Zaman aşımı yalnız `timedOut` bayrağıyla bildirilir.
- **Yalnız bilinen biçimler.** Yeni bir koşucu sürümü özet biçimini değiştirirse
  sonuç `unparseable` olur; sessizce başarı sayılmaz.

## Denetim

```
node tools/testresult-check.mjs
```

Kapı kayıtlı koşucu çıktılarıyla 14 koşucu satırı × 5 senaryoyu (geçen, düşen,
sıfır, atlanan, ayrıştırılamayan), test olmayan komutu, zaman aşımını,
determinizmi, özet metnini, critic regresyonunu ve `agent.js` bash bağlantısını
sınar. Ağ, canlı model ve Electron gerekmez.
