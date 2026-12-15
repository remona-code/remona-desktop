# CI kademeleri (A09)

Bu belge `tools/ci-tiers.json` manifestini, kademe sahiplerini ve GitHub Actions
önerisini açıklar. Manifest her `check:*` betiğini **tam bir kez** gösterir;
`tools/citiers-check.mjs` bunu denetler, `tools/ci-tier.mjs` kademeyi koşar.

## Kademeler

| Kademe | Sahip | Ne zaman | Komut | Hedef |
|---|---|---|---|---|
| `fast` | Kalite | Her push ve PR | `node tools/ci-tier.mjs fast` · `npm run ci:fast` | Ölçülen 30.263 ms / 45.000 ms; 15 dk CI işi |
| `nightly` | Kalite | Her gece 03:00 UTC + elle | `node tools/ci-tier.mjs nightly` · `npm run ci:nightly` | Bilinen ölçüm 63.305 ms / 300.000 ms; 30 dk iş |
| `package` | Platform | `v*` etiketi | `npm run build:win && node tools/ci-tier.mjs package --yes-package` | 45 dk iş; `dist/win-unpacked` ister |
| `live` | Platform (ikinci göz: Güven) | Yalnız `workflow_dispatch` | `node tools/ci-tier.mjs live --yes-live` | Gerçek uygulama/CDP/sağlayıcı; para harcayabilir |
| `manual` | Deneyim | Sürüm öncesi, insan gözetiminde | `node tools/ci-tier.mjs manual --yes-manual` | Masaüstü etkileşimi; süreç ağacı öldürebilir |

Kademe sahibi kırmızının yorumlanmasından sorumludur; manifestteki `owner` alanı
her betiğin kendi rolünü gösterir (plan §08: Kalite, Platform, Güven, Deneyim,
Ajan). Dağılım: `fast` 117 · `nightly` 39 · `package` 1 · `live` 33 · `manual` 23.

`fast` eşiği ölçümdür: dondurulmuş ağaçta geçen ve **2000 ms ve altında** süren
betikler. Daha yavaş statik betikler (`agentloop`, `i18n`, `remote`, `git`,
`fswatch`, `cssbalance`, `collab`, `market`, `searchplan`, `spendmap`) `nightly`
kademesindedir. Yeni bir hızlı betik eklenirse `measuredMs` ölçülüp manifeste
yazılır; toplam 45.000 ms'yi aşarsa ya bütçe gerekçeli yükseltilir ya betik
`nightly`ye taşınır.

## Güvenlik kuralı — fast ve nightly'de asla koşmaz

Aşağıdaki kanıtlardan biri betiğin **kendi kaynağında** varsa betik `fast` veya
`nightly` kademesine konmaz; `live`, `package` ya da `manual` kademesine gider:

- Electron başlatma: `require('electron')`, `from 'electron'`, `electron.exe`
- Gerçek uygulama: `reMona.exe`
- CDP: `CDP`, `9222`, `chrome-remote-interface`
- Süreç öldürme: `taskkill`, `Stop-Process`, ada göre süreç ağacı kesme
- Canlı sağlayıcı: `.env.live`, `REMONA_LIVE*`, `live-provider`, `process.env.*KEY/TOKEN/SECRET/PASSWORD`
- Masaüstü oturumu ya da kullanıcının gerçek deposu (geçici dizin zorunlu)

`tools/run-gates.mjs` ve `tools/_runall.mjs` **hiçbir kademede otomatik
koşmaz**; ikisi de reMona/electron süreçlerini zorla öldürür. `check:gates`
bu yüzden `manual` kademesindedir.

**Override:** yalnız yorum/metin yanlış-pozitifi için, yazılı gerekçeyle
kullanılır. Bugün 10 kayıt override taşır: `wiring`, `revert`, `planmode`,
`flags`, `browserobs`, `mcpenv`, `mcp`, `sandbox`, `termhang`, `citiers`.
Gerçek Electron/CDP/`taskkill`/canlı sağlayıcı kanıtı override edilemez;
`citiers-check` gerekçesiz kaydı kırmızı sayar.

## Karantina — tabanda kırmızı olanlar

Dondurulmuş ağaçta 13 betik kırmızıydı. Ölçümden sonra kullanıcı üç betiği
düzenledi: `provider-io` artık 24/24 PASS, `skills` 123 PASS;
`license-compliance` zaten geçiyordu (11/11) ve geçmeye devam ediyor. Kalan 11
kayıt `knownFailing` listesindedir ve `nightly`/`manual` kademesindedir:

| Betik | Tabandaki sonuç | Not |
|---|---|---|
| `check:modeltest` | FAIL: "model kayıtlı değil: claude-test" | Model kataloğu testi; bugün exit 1 |
| `check:searchlocal` | FAIL (42/49) | Sağlayıcı kanalı ve `web_search_options` eşleşmiyor |
| `check:websearch` | FAIL (22/34) | `parseExaText` yok; uç katmanı boş |
| `check:modelcache` | FAIL (1 başarısız, 40 geçti) | Anahtarsız + boş listede yeniden çekme |
| `check:effortchip` | TypeError: `catMod.getPreset` | Efor çipi modül yüzeyi değişmiş |
| `check:modelrules` | 139/140 | `remona-vision: pdf var → null` |
| `check:plugins` | 1/74 | `hookEnv` üçüncü taraf env enjekte etmiyor |
| `check:formatter` | 2/85 | İçerik aynı / kanıtsız dosya değişmez |
| `check:searxng` | FAIL (76/81) | Başlık/URL eşlemesi iddiaları |
| `check:parity` | Ölçüm 74/85; bugün 77/85 | A03/C03 sürüyor; taban sayaçları düşük |
| `check:design` | `motion: FAIL 3/4` | 18 tasarım kapısını koşar; `contrast`/`motion` masaüstü ister — `manual` |

Karantinadaki bir betik kırmızı olursa `ci-tier` `BİLİNEN BAŞARISIZ` basar ve
kademeyi düşürmez. Beklenmedik şekilde **geçerse** `KARANTİNA GEÇTİ — 
knownFailing listesinden çıkarılabilir` basar; liste sessizce eskimez.

## Kritik kontrol atlanırsa görünür

`critical: true` olan 20 betik vardır ve hepsi `fast` veya `nightly` içindedir.
`ci-tier.mjs` her koşunun sonunda şunları yazar:

- Bu kademede koşan her kritik için `✓ geçti` / `✗ fail`.
- Başka kademedeki her kritik için `→ ATLANDI  check:x (nightly kademesinde)`.
- Yürütülemeyen, dosyası silinmiş, zaman aşımına düşen ya da kırmızı olan
  kritik için `✗ EKSİK KRİTİK: check:x — <durum>` ve **çıkış kodu 1**.
- Manifestte hiç kaydı olmayan `package.json` `check:*` betiği için
  `✗ EKSİK KRİTİK OLABİLİR: check:x` ve çıkış kodu 1 (yeni kritik bir denetim
  sessizce atlanamaz).

Örnek (fast sonu):

```
KRİTİK: 15 denetim bu kademede
  ✓ geçti  check:gateway
  ...
KRİTİK ATLANDI — başka kademede (5):
  → ATLANDI  check:git (nightly kademesinde)
  ...
ÖZET fast: 116 geçti · 1 başarısız · 0 zaman aşımı · 117/117 koşuldu
SONUÇ: BAŞARISIZ — 1 sorun
```

## Depo düzeni uyarısı

İş akışları `remona-desktop/.github/workflows/` altında; oysa git deposunun
kökü bir üst dizin (`E:\Projeler\z.ai`) ve orada `.github/` yok. GitHub Actions
**yalnız depo kökündeki** `.github/workflows/` dosyalarını çalıştırır. Yani bu
öneri, ya `remona-desktop` ayrı bir depo olana kadar ya da iş akışları köke
kopyalanıp `working-directory: remona-desktop` verilene kadar GitHub'da
kendiliğinden koşmaz. İki depoya ayırma kararı insan kararıdır; bu paket kararı
vermez, iki seçeneği de aynı YAML ile çalışır durumda bırakır.

## package.json satırları

Aşağıdakiler eklenmeli (paylaşılan dosya olduğu için bu paket düzenlemedi):

```json
"check:citiers": "node tools/citiers-check.mjs",
"ci:fast": "node tools/ci-tier.mjs fast",
"ci:nightly": "node tools/ci-tier.mjs nightly",
"ci:package": "node tools/ci-tier.mjs package --yes-package",
"ci:live": "node tools/ci-tier.mjs live --yes-live",
"ci:manual": "node tools/ci-tier.mjs manual --yes-manual",
"ci:plan": "node tools/ci-tier.mjs fast --dry"
```

`check:citiers` eklenince manifestteki kayıttaki `bootstrap` alanı silinebilir:
ölçüm (160 ms) hazırdır, alan yalnız kayıt öncesi köprüydü.

## Önerilen iş akışları

### 1) `fast` — push/PR (mevcut ad-hoc adım listesinin yerine)

```yaml
name: ci

on:
  push:
    branches: [main, master]
  pull_request:

jobs:
  fast:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: npm
          cache-dependency-path: package-lock.json

      - name: npm ci
        run: npm ci --no-audit --no-fund

      - name: node --check
        run: |
          for f in main.js preload.js logger.js updater.js renderer/*.js providers/*.js tools/*.mjs; do
            node --check "$f"
          done

      - name: kademe manifesti
        run: node tools/citiers-check.mjs

      - name: hızlı kademe (electron-free)
        run: node tools/ci-tier.mjs fast

  # KULLANICININ YENİ İŞİ AYNEN KORUNUR:
  desktop-ui:
    runs-on: windows-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: npm
          cache-dependency-path: package-lock.json

      - name: npm ci
        run: npm ci --no-audit --no-fund

      - name: Chat switching
        run: node tools/switch-check.mjs

      - name: Coder permissions
        run: node tools/permfull-check.mjs

      - name: Web search UI
        run: node tools/search-check.mjs
```

`desktop-ui` işi `live` kademesindeki üç betiği (`switch`, `permfull`,
`search`) Windows'ta koşar; bu, `live` kademesinin izinli CI karşılığıdır.
`fast` işi bunları koşmaz.

### 2) `nightly` — zamanlanmış

```yaml
name: nightly

on:
  schedule:
    - cron: "0 3 * * *"
  workflow_dispatch:

jobs:
  nightly:
    runs-on: windows-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: npm
          cache-dependency-path: package-lock.json
      - run: npm ci --no-audit --no-fund
      - name: kademe manifesti
        run: node tools/citiers-check.mjs
      - name: gece kademesi
        run: node tools/ci-tier.mjs nightly
```

`windows-latest` seçildi: ölçüm Windows 10'da alındı ve `git`, PTY, Job Object
gibi davranışlar işletim sistemine bağlı. Ubuntu'ya taşınacaksa önce ayrı bir
ölçüm gerekir.

### 3) `package` — etiket

```yaml
name: package

on:
  push:
    tags: ["v*"]

jobs:
  package:
    runs-on: windows-latest
    timeout-minutes: 45
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: npm
          cache-dependency-path: package-lock.json
      - run: npm ci --no-audit --no-fund
      - name: derle
        run: npm run build:win
      - name: paket kademesi
        run: node tools/ci-tier.mjs package --yes-package
```

### 4) `live` — yalnız elle

```yaml
name: live

on:
  workflow_dispatch:

jobs:
  live:
    runs-on: windows-latest
    timeout-minutes: 30
    env:
      REMONA_LIVE_BASE_URL: ${{ secrets.REMONA_LIVE_BASE_URL }}
      REMONA_LIVE_API_KEY: ${{ secrets.REMONA_LIVE_API_KEY }}
      REMONA_LIVE_MODEL: ${{ secrets.REMONA_LIVE_MODEL }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: npm
          cache-dependency-path: package-lock.json
      - run: npm ci --no-audit --no-fund
      - name: izinli canlı kademe
        run: node tools/ci-tier.mjs live --yes-live
```

`--yes-live` olmadan koşucu reddeder. `check:live` gerçek sağlayıcı hesabı
kullanır (`paid: true`); `check:liveagent` ücretsiz hat/ağ duman testidir.
`check:computer` ve `check:computerlive` masaüstü yardımcı sürecine dokunur;
CI'da sanal masaüstünde koşmalıdır.

### 5) `manual` — iş akışı yok

Masaüstü etkileşimi ve süreç ağacı öldüren 23 betik yalnız insan gözetiminde,
`node tools/ci-tier.mjs manual --yes-manual` ile koşulur. Bunlar için GitHub
Actions işi **önerilmez**; `desktop-ui` işi yalnız üç `live` betiğini kapsar.
