# Referans sürüm kaydı (A01)

Bu belge, `tools/reference-env.mjs` aracının neyi sabitlediğini, kaydın hangi
alanlardan oluştuğunu, iki temiz kurulumun nasıl sınandığını ve neyin
**doğrulanmadığını** anlatır. Sabitlenmiş kayıt: `tools/reference-env.json`.

Plan karşılığı: `REMONA-PLAN.md` §11 **A01** — kabul ölçütü "Kaynak özeti, kilit
dosyası, Node ve işletim sistemi aynı kayıtla iki temiz kurulumda eşleşir."

## Neden

Planlama incelemesindeki bütün sayılar (critic 41/41, feature-parity 74/85,
wiring PASS …) **geliştirici ağacında**, temiz olmayan bir `node_modules` ile
ölçüldü. O ağaçta `npm ls --depth=0` 100'den fazla "extraneous" paket gösteriyor:
`rea-agents` bir zamanlar `devDependencies`'teydi, `package.json`'dan çıkarıldı ama
kilit dosyasından ve `node_modules`'tan çıkarılmadı (`@babel/*`, `@xterm/*`,
`@modelcontextprotocol/*`, `frida`, `playwright-core` … hepsi onun artığı).

Sonuç: "bugün ölçülen sayı" ile "temiz kurulumda ölçülecek sayı" aynı şey
değildir; sayılar kıyaslanabilir değilse eşikler de anlamsızlaşır. A01 önce
sabit bir kayıt üretir, sonra **o kayıttan iki temiz kurulumun aynı sonucu
verdiğini** sınar.

## Referans sürüm

Kaynak, planlama incelemesi öncesi dondurulan ağaçtır (530 dosya; 14 kök dosya +
`assets bin browser build cli docs prompts providers renderer shared tools .github`;
`node_modules` yok).

| Alan | Değer |
|---|---|
| Paket | `remona-desktop` `0.9.22` |
| Kaynak özeti | `8d62edea6c7b04eb36456364b3ee5f600cbf974c3add5e863a8912b489f061ce` |
| Kaynak dosya sayısı | 530 (12.4 MB) |
| Kilit özeti (`package-lock.json`) | `9f7a81c1be27a9a41042034ea04de462949ce2156d8c626537c460eb33147aec` |
| Node / npm | `24.16.0` / `11.13.0` |
| Platform / mimari / OS | `win32` / `x64` / `10.0.26300` (Windows 11 Pro) |
| npm registry | `https://registry.npmjs.org/` |
| Kurulum özeti (temiz `npm ci`) | `a7c8cdf2b95478adfa8ca4577f21ca977e83b7ccc3d2bf1f7869c41cd5a1f5db` · 363 paket |

`sourceDigest` doğrulaması: kayıttaki 530 dosyanın ham sha256'sı, orkestratörün
`MANIFEST.sha256` dosyasıyla **530/530 aynı** çıktı (494 ham eşleşme + 36
CRLF→LF normalize eşleşmesi; fark 0).

### Yeniden sabitleme (2026-12-14 · Faz A teslim ağacı)

Yukarıdaki tablo **özgün taban kaydını** belgeler: plan §02 sayıları ve A02'nin
taban düzeltmeleri bu dondurulmuş ağaca dayanır. Faz A değişiklikleri
birleştikten sonra kayıt, teslim edilen ağaç üzerinde `--prove --pin` ile
yeniden sabitlendi; iki temiz kurulum yine birebir aynı kaydı üretti (PASS).

**Güncel kaynak özeti bilerek buraya yazılmaz:** her doküman düzenlemesi
kaynak özetini değiştirdiği için sabit değer, kendini geçersiz kılar. Tek
doğru kaynak `tools/reference-env.json` → `invariant.sourceDigest` alanıdır
(`node tools/reference-env.mjs --json`). Değişmeyenler: kilit özeti
`9f7a81c1be27…`, kurulum özeti `a7c8cdf2b954…` (363 paket) — bu iş boyunca
hiç değişmedi. Kaynak bileşimi 530 → 717 dosyaya büyüdü.

`--verify`, **en son sabitlemenin yapıldığı ağaçta** MATCH verir (çıkış 0);
ondan sonraki her kaynak düzenlemesi bilinçli olarak MISMATCH üretir ve
yeniden sabitleme ister.


## Komutlar

```bash
# kaydı hesapla (dosya tablosu yok, özet + ortam)
node tools/reference-env.mjs
node tools/reference-env.mjs --json

# ağacı sabit kayıtla karşılaştır (eklenen/silinen/değişen dosyaları listeler)
node tools/reference-env.mjs --verify
node tools/reference-env.mjs --verify --json

# kabul sınavı: iki temiz kurulum + CI ölçüm listesi (ağ gerekir)
node tools/reference-env.mjs --prove
node tools/reference-env.mjs --prove --source <kaynak-dizin> --in-place <yerinde.json>

# ispat geçerse kaydı yaz (yeniden sabitleme)
node tools/reference-env.mjs --prove --pin

# bağımlılık kapanışı denetimi (ağsız)
node tools/reference-env.mjs --audit-deps
```

| Bayrak | Anlamı |
|---|---|
| `--root DIR` | incelenecek ağaç (varsayılan: depo kökü) |
| `--source DIR` | `--prove`'un kopyalayacağı kaynak (varsayılan: `--root`) |
| `--record FILE` | sabit kayıt yolu (varsayılan: `tools/reference-env.json`) |
| `--in-place FILE` | yerinde ölçüm tablosu; `--prove` tabloya katar |
| `--pin` | ispat PASS ise kaydı yazar |
| `--timeout-ms N` | ölçüm başına süre sınırı (varsayılan 180000) |
| `--keep` | geçici kopyaları silme |
| `--deep` | kayıt modunda `node_modules` ağaç özetini de hesaplar |

Çıkış kodları: `0` PASS · `1` MISMATCH · `2` DOĞRULANMADI (ağ/registry yok) ·
`3` DOĞRULANMADI (`npm ci` başka nedenle düştü) · `64` kullanım hatası.

`--verify` **yalnız kaynağı** karşılaştırır. Ortam farkları (Node, npm,
`installedDigest`) bilgi olarak yazılır ama çıkış kodunu değiştirmez: CI Node 22
kullanır ve yerinde `node_modules` temiz değildir, bu yüzden ortam farkı normaldir.

## Kayıt alanları

| Alan | İçerik |
|---|---|
| `invariant` | `sourceDigest`, `sourceFileCount`, `sourceBytes`, `lockfileDigest`, `lockfileRawSha256`, `packageName`, `packageVersion`, `digestVersion` |
| `environment` | `node`, `npm`, `platform`, `arch`, `osRelease`, `osVersion`, `npmRegistry`, `installedDigest`, `installedPackages`, `installedTree` |
| `lockSync` | `package.json` kök bağımlılıkları ↔ kilit kökü farkı (`onlyInPackageJson`, `onlyInLockfile`, `rangeMismatch`) |
| `proof` | ispat koşusu: `npmCi` (A/B), `electron`, `skippedChecks`, `compare` |
| `measurements` | `inPlace` (yerinde, kirli ağaç), `cleanA`, `cleanB` (temiz kopyalar), `transient`, `realDiffs` |
| `files` | `göreli/yol → sha256` tablosu (530 satır); `--verify` farkları buradan çıkarır |
| `excluded` | kaynak özetinden dışlananların makine okunur listesi |
| `notes` | kapsam sınırları (tek OS/Node) |

## Özet kuralları

**Dosya özeti.** Her dosya için `sha256(normalize edilmiş içerik)`:

* ilk 8000 baytta NUL **yoksa** dosya metindir → `CRLF` → `LF` normalizasyonu
  (git `autocrlf` farkı özete girmez; git de metin/ikili kararını ilk ~8000 bayta
  bakarak verir),
* aksi hâlde ikili sayılır ve **ham** özetlenir,
* sembolik bağ: hedef yolu metni (`link:<hedef>`) özetlenir, içerik okunmaz.

**Ağaç özeti (`sourceDigest`).** Sıralı satırlar üzerinden tek sha256:

```
sha256( "remona-reference-env/1\n" + her dosya için sıralı: "göreli/yol\0dosyaÖzeti\n" )
```

Yol ayırıcısı daima `/`, sıralama bayt/kod birimi sırasıdır; boş dizinler
sayılmaz (git de tutmaz). `digestVersion` alanı algoritma sürümünü bağlar.

**Kilit özeti.** `package-lock.json`'ın normalize edilmiş içeriğinin sha256'sıdır
(yani `files["package-lock.json"]` satırıyla aynı). `lockfileRawSha256` ham bayt
özetidir; `sha256sum package-lock.json` ile elle karşılaştırmak içindir.

**Kurulum özeti.** `node_modules/.package-lock.json` (npm'in gizli kilit dosyası)
dosyasının **ham** sha256'sı + paket sayısı. Bu dosya gerçekten kurulmuş ağacı
yansıtır, mutlak yol içermez (ispat bunu her koşuda tarar). Kurulum özeti,
**ölçümler koşmadan önce** hesaplanır.

**Kurulum ağacı özeti.** `node_modules` altındaki her dosya için
`yol\0sha256` satırlarının özeti (sembolik bağ hedef metni). İki kurulumu dosya
dosya karşılaştırmak için `--prove` ayrıca tam haritayı çıkarır.

### Kaynak özetinden dışlananlar

| Kural | Nerede | Gerekçe |
|---|---|---|
| `node_modules` | yalnız kök | kurulum dizini; kimliği `installedDigest` taşır |
| `dist`, `dist*` | yalnız kök | derleme çıktısı (`dist_build`, `dist_new`, `dist_fixed` …) |
| `out` | her derinlik | `tools/build-preload.mjs` çıktısı |
| `artifacts` | her derinlik | ölçüm/rapor çıktısı |
| `.remona` | her derinlik | çalışma alanı durumu (beceri/pazar/oturum) |
| `.git` | her derinlik | sürüm kontrolü iç verisi |
| `.tmp-*` | her derinlik | geçici denetim dizinleri |
| `*.log`, `*.blockmap` | her derinlik | günlük/paket artığı |
| `tools/reference-env.json` | kayıt dosyası | kendi kendini özetlemesin |

`node_modules` ve `dist*` bilerek **yalnız kökte** dışlanır: kaynak içinde
(`tools/fixtures/repomap/node_modules/skipme.js` gibi) sürüme girmiş bir fikstür
dizini olabilir; onu dışlamak kaynak kimliğini körleştirirdi.

## Temiz kurulum ispatı (`--prove`)

1. Kaynak (`--source`, varsayılan `--root`) `collectSource` ile listelenir ve
   sabit kayıt varsa **değişmez kısım** karşılaştırılır. Fark varsa `--pin`
   yokken MISMATCH (çıkış 1); `--pin` varken uyarı verilip yeniden sabitlenir.
2. Dosya tablosundaki her dosya iki taze geçici dizine (`remona-refenv-*/A|B`)
   kopyalanır; kopyaların kaynak özeti yeniden hesaplanıp eşitliği doğrulanır.
3. Her kopyada `npm ci --no-audit --no-fund` (CI ile birebir) koşar.
4. Ortam parçası ve **tam kurulum ağacı** iki kopyada hesaplanır ve karşılaştırılır:
   dosya sayısı, bayt, içerik özeti, `node_modules/.package-lock.json` içinde
   mutlak yol taraması (sürücü harfi, `file:`, kopya yolu, `%TEMP%`, `~`).
5. Ölçüm listesi **A sonra B** (paralel değil) koşar: `.github/workflows/ci.yml`
   içindeki `node tools/…` satırları (22), `tools/wiring-check.mjs` ve plan
   §02'deki 7 ek ölçüm (critic, featuremodel, review, ctxproviders, contextbudget,
   toolcontract, feature-parity). A≠B olan betik bir kez daha koşulur; sabit
   port/geçici dizin çakışması gerçek fark sanılmasın diye "geçici" işaretlenir.
6. Sonuç: kayıtlar veya ölçümler farklıysa MISMATCH (1); ağ yoksa 2; `npm ci`
   başka nedenle düştüyse 3; hepsi eşitse PASS (0). `--pin` yalnız PASS'ta yazar.

**Electron güvenliği.** `--prove` Electron **başlatmaz**. Betiğin kendisinde ve
göreli import kapanışında `spawn(electronPath…)`, `electronPath`, 
`remote-debugging-port`, `connectOverCDP`, `cdp.mjs` kanıtı aranır; kanıt varsa
betik **koşulmaz**, `ATLANDI` olarak raporlanır. `require('electron')` tek başına
atlama nedeni değildir (yol döndürür), ama `electron@44.5.1` bu çağrıda ikiliyi
**tembel indirir**; hangi betiğin indirdiği kayda yazılır. `install.js` bu
sürümde `ELECTRON_SKIP_BINARY_DOWNLOAD` değişkenini **okumaz**; bu yüzden env
değişkeni güvence sayılmaz, tek güvence başlatan betiği hiç koşmamaktır.

### 2026-12-14 koşusu (win32 x64 · Node 24.16.0 · npm 11.13.0)

Kayıt, aşağıdaki **PASS** koşusundan sabitlendi (`pinnedAt` alanı kayıtta):

| Kontrol | Sonuç |
|---|---|
| `npm ci` A / B | çıkış 0 · 363 paket · 6.8 sn / 7.3 sn |
| Kaynak / kilit / paket sürümü | AYNI |
| Ortam (Node, npm, platform, mimari, OS, registry) | AYNI |
| Kurulum özeti (`installedDigest`) | AYNI (`a7c8cdf2…`, 363 paket) |
| Tam kurulum ağacı | AYNI · 10 836 dosya · 110.4 MB · **fark 0** |
| Mutlak yol taraması | temiz · 0 isabet · ters bölü çifti 0/0 |
| Electron ikilisi | `gateway-check` çağrısıyla indi (başlatılmadı) |
| Ölçüm | 30 komut · atlandı 3 (Electron) · A 24/27 · B 24/27 |
| Yerinde taban (plan §02'nin 8 komutu) | **8/8 aynı** |
| **Sonuç** | **PASS** — iki temiz kurulum aynı kaydı üretti |

Sabitleme komutu:
`node tools/reference-env.mjs --prove --source <donmuş taban> --in-place <yerinde.json> --pin`

`installedDigest` üçüncü bir bağımsız kurulumda da (`npm ci` + gizli kilit özeti)
aynı çıktı: `a7c8cdf2b95478adfa8ca4577f21ca977e83b7ccc3d2bf1f7869c41cd5a1f5db`.

İspat aynı gün **beş kez** koşuldu; kayıt düzeyi (kaynak/kilit/ortam/kurulum
özeti/ağaç) beşinde de aynıydı:

| Koşum | Kayıt düzeyi | Ölçüm tablosu |
|---|---|---|
| 1 | AYNI | PASS — `computer-check` o sırada sınıflandırıcı tarafından atlanmıştı |
| 2 | AYNI | **PASS** — `computer-check` iki kopyada da 224/224 |
| 3 | AYNI | **MISMATCH** — `computer-check` A'da 224/224, B'de düştü (canlı masaüstü yakalaması) |
| 4 | AYNI | PASS (geçici) — `computer-check` ilk koşumda A'da düştü, yeniden koşumda eşitlendi |
| 5 (kayıt buradan sabitlendi) | AYNI | **PASS** — `computer-check` iki kopyada da 224/224 |

Temiz kurulumda düşen 3 komut (iki kopyada da **aynı** sonuç verdiği için kayıt
eşitliğini bozmaz, ama CI listesi kırmızıdır):

| Betik | Neden |
|---|---|
| `tools/skills-check.mjs` | `ReferenceError: median is not defined` (satır 428) |
| `tools/provider-io-check.mjs` | `TypeError: Cannot read properties of undefined (reading 'apiKey')` (satır 49) |
| `tools/feature-parity.mjs` | beklenen taban farkı: 74/85 (10 sayaç + beceri klasörü 0) |

Atlanan 3 betik (`ATLANDI`): `switch-check`, `permfull-check`, `search-check` —
üçü de `spawn(electronPath, ['.', '--remote-debugging-port=…'])` ile gerçek
Electron penceresi açar. CI bunları "electron-free" adımda çalıştırıyor; yani
**CI'ın electron'suz adımı gerçekte electron'suz değil**.

### Yerinde taban ile karşılaştırma

Plan §02'deki 8 komut, temiz kurulumda **birebir aynı** sayıları verdi:

| Komut | Yerinde (kirli `node_modules`) | Temiz A | Temiz B |
|---|---|---|---|
| `critic-check` | 41/41 | 41/41 | 41/41 |
| `featuremodel-check` | 70/70 | 70/70 | 70/70 |
| `review-check` | 44/44 | 44/44 | 44/44 |
| `ctxproviders-check` | 74/74 | 74/74 | 74/74 |
| `contextbudget-check` | 33/33 | 33/33 | 33/33 |
| `toolcontract-check` | 8/8 | 8/8 | 8/8 |
| `wiring-check` | PASS | PASS | PASS |
| `feature-parity` | 74/85 | 74/85 | 74/85 |

Bu, plan §02'deki "A01 ile sabit kaynağa geçerken sayılar yeniden çıkarılmalı"
notunun karşılığıdır: sayılar sabit kaynakta da aynıdır — fark yalnız
`installedDigest` ve ölçülen paket kümesindedir (486 kirli ↔ 363 temiz).

## Bağımlılık kapanışı (`--audit-deps`)

Kapanış, `package.json` kök bağımlılıklarından başlar (temiz `npm ci`'ın kuracağı
küme), kilit dosyasındaki çözümle yürür. **Kilit kökü değil**: kilitte fazladan
duran `rea-agents` npm ci tarafından kurulmaz, dolayısıyla onun alt ağacı "bugün
yalnız artık kurulumla çalışan" paketlerdir.

Tarama kapsamı: `package.json` `build.files` beyaz listesine giren
`.js/.mjs/.cjs` dosyaları (shipped) + `tools/*.mjs|cjs` (top-level).
`node_modules`, `electron` ve Node yerleşikleri dışarıdadır.

| Soru | Cevap (referans sürüm + kirli ağaç) |
|---|---|
| Kapanışta olmayan çıplak belirteç | **yok** — `ws`, `undici`, `@lydell/node-pty`, `js-yaml`, `@electron/asar` hepsi kapanışta |
| Gönderilen kodun içe aktardığı artık paket | **yok** — artık kurulu paketlerin hiçbiri kaynakta import edilmiyor |
| Gönderilen kodda yalnız `devDependencies` paketi | **yok** |
| Artık kurulu konum (bilgi) | kirli ağaçta 123 konum / 116 ad (kök düzeyi 20 · iç içe kopya 103) — hepsi `rea-agents` artığı; **temiz kurulumda 0** |

Çıkış kodu: kapanış dışı belirteç veya dev-only import varsa 1, yoksa 0.
Artık kurulum envanteri bilgi amaçlıdır (gönderilen kodu etkilemediği sürece
kapıyı düşürmez).

## Yeniden sabitleme

Ne zaman: kaynak ağacı bilerek değişti (`--verify` fark listeliyor), bağımlılık
eklendi/çıkarıldı, Node/npm sürümü sabitlendi veya kilit dosyası yenilendi.

```bash
# 1) Önce farkı gör (ne değişmiş?)
node tools/reference-env.mjs --verify

# 2) Donmuş/referans kaynaktan ispatı koş ve kaydı yaz
node tools/reference-env.mjs --prove --source <kaynak> --pin

# 3) Yerinde ölçümle kıyaslamak için (isteğe bağlı)
node tools/reference-env.mjs --prove --source <kaynak> --in-place <yerinde.json> --pin
```

Kurallar:

* `--pin` yalnız ispat **PASS** ise yazar; MISMATCH/DOĞRULANMADI durumunda kayıt
  değişmez.
* `measurements.inPlace` ve `notes` yeni kayda **korunur** (elle yazılmış kapsam
  notu kaybolmaz); yeni bir yerinde ölçüm vermek için `--in-place` kullanın.
* Kaynak, sabit kayıttan farklıysa `--pin` bunu **yazar** (sessiz geçmez).
* `package.json` / `package-lock.json` bu araç tarafından **değiştirilmez**; kilit
  eşitleme farkı yalnız raporlanır (`lockSync`).

## Kayıt dosyası ve feature-parity taraması

Kayıt dosyası `tools/` altındadır ve `tools/feature-parity.mjs` `tools/` dizinini
tarar. Kayıttaki `files` tablosu 530 kaynak **yolunu** taşır; bu yollar konsept
desenleriyle eşleşir (`providers/subagent-*.js` + `providers/collab.js` → `collab`
sayacı; `providers/oauth.js` → `oauth`; `providers/computer.js` → `computerUse` …).
`measurements` bloğundaki ham FAIL metinleri de aynı sorunu büyütüyordu; bu
yüzden kayıt artık yalnız sayı/çıkış kodu taşır (FAIL ayrıntısı bu belgede ve
konsol çıktısındadır).

Ölçüm kirlenmesini bitirmek için paylaşılan `tools/feature-parity.json`
dosyasında `scan.skipFiles` listesine iki giriş eklenmelidir (feature-parity'nin
kendi dosyaları da aynı gerekçeyle dışarıdadır):

```json
"tools/reference-env.json",
"tools/reference-env.mjs",
```

Bu eklenmeden önce kayıt + araç dosyaları sayaçları şişirir: `collab` +8,
`goal` +3, `oauth` +4, `compact` +6, `mcpApp` +3, `artifact` +4, `rateLimits` +4,
`computerUse` +2, `fswatch`/`guardian`/`revert` +2'şer, `externalAgent` +1.
En kritiği `goal`: dosyalar olmadan 507 (taban 510'un altında), dosyalarla 510
(tabanda) — A02 tabanı yenilerken bu düzeltme **önce** uygulanmalıdır.

## Bilinen sınırlar

* **Tek işletim sistemi, tek araç zinciri.** Kayıt yalnız `win32 x64` +
  Windows 11 `10.0.26300` + Node `24.16.0` / npm `11.13.0` ile doğrulandı.
  CI Node **22** kullanır; Node 22 ispatı bu kayıtta **YOKTUR**. Linux/macOS
  doğrulanmadı.
* **`dist`/`node_modules` yalnız kökte dışlanır**; başka bir ağaç düzeninde
  (ör. iç içe gerçek kurulum) bu kural farklı sonuç verebilir.
* **`--verify` ortamı yok sayar.** Node/npm/OS veya `installedDigest` farkı çıkış
  kodunu değiştirmez; yalnız kaynak ağacı kimliği belirleyicidir.
* **Yerinde `node_modules` temiz değildir.** `installedDigest` sabit kayıttaki
  özetle eşleşmez; bu beklenen durumdur ve `--verify` bunu "ortam" satırında
  gösterir. Temiz kurulumun kimliği `environment.installedDigest` alanındadır.
* **Electron ikilisi.** `electron@44.5.1` `npm ci` sırasında betik çalıştırmaz;
  ikili ilk `require('electron')` çağrısında (~368 MB açılmış) tembel iner ve
  `install.js` `ELECTRON_SKIP_BINARY_DOWNLOAD`'ı okumaz. İspat bunu kaydeder;
  ikili **başlatılmaz**. `npm start` için ikilinin ayrıca indirilmesi gerekir
  (`npx install-electron`); bu kayıt **çalışan uygulamayı** doğrulamaz.
* **CI'ın "electron'suz" adımı eksik.** `switch-check`, `permfull-check`,
  `search-check` gerçek Electron penceresi açar; ispat bu üçünü atlar, yani
  onların temiz kurulum davranışı **ölçülmedi** (atlandı).
* **`computer-check` ortama bağlı ve oynak.** Canlı masaüstü yakalaması bir
  koşumda 8 MB tavanını aştı (`görüntü 8.1 MB`), başka koşumlarda 224/224 geçti.
  Beş ispat koşumundan birinde (3.) B kopyasında düştüğü için ölçüm karşılaştırması
  MISMATCH verdi, birinde (4.) ilk koşumda düştü ve yeniden koşumda eşitlendi
  (kayıt düzeyi her ikisinde de aynıydı). Bu betik "deterministik birim denetimi"
  sayılmamalıdır; öneri: ayrı bir canlı/elle kademeye taşınmalı ya da yakalama
  sabit region/format ile deterministik yapılmalı (A09/A02 kararı).
* **Kilit dosyası `package.json` ile eşit değil.** Kilit kökünde `rea-agents`
  var, `package.json`'da yok. `npm ci` bu fazlalığı **sessizce atar** (363 paket
  kurulur); kayıt bunu `lockSync` alanında ve `notes` metninde taşır. Düzeltmek
  A01'in işi değildir (kilit dosyası elle onarılmaz; ayrı bir karar gerekir).
* **Mutlak yol taraması** yalnız `node_modules/.package-lock.json` içindir; tüm
  kurulum ağacındaki her dosyanın içeriği bu açıdan taranmaz (tam ağaç özeti
  yalnız A↔B eşitliğini kanıtlar).
* **Doğrulanmayan:** canlı model sağlayıcısı, ücretli API, Electron penceresi,
  paketli uygulama (`electron-builder`), paket imzası/güncelleme akışı, ikinci
  işletim sistemi, Node 22 ve yerinde (kirli) ağacın kendisi.
* **İzlenmeyen dizinler** (`screenshots/` gibi) dışlama listesinde değildir;
  ağaçta varsa `--verify` onları "eklenen" olarak listeler.
