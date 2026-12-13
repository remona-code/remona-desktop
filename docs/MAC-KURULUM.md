# reMona — macOS kurulumu ve paketleme

Bu belge iki şeyi anlatır: **mac'ta ne çalışır, ne çalışmaz** ve **kurulum
dosyası (dmg) nasıl üretilir**.

macOS desteği tek bir iş değildi; kod tabanında üç ayrı yol vardı ve hepsi
ayrı ayrı ele alındı:

| Alan | Durum |
|---|---|
| Uygulama çalıştırma, veri dizini, CLI, sağlayıcılar, MCP, eklentiler | ✅ çalışır |
| Tümleşik terminal | ✅ `zsh` (macOS varsayılanı) doğru seçilir |
| Modele giden kabuk sözleşmesi | ✅ düzeltildi — mac'te `$VAR` kaybolmuştu |
| Uygulama menüsü, ⌘ kısayolları, kopyala/yapıştır | ✅ mac menüsü kurulur |
| Otomatik güncelleme | ⚠️ **kapalı** — NSIS `.exe` akışı Windows'a özgüdür |
| Bilgisayar kullanımı (fare/klavye/ekran denetimi) | ❌ **yalnız Windows** |

---

## 1. Kodda mac için ne değişti

### Pencere kromu

macOS'ta pencerenin kendi başlığı gizlenir (`titleBarStyle: 'hiddenInset'`) ve
üç renkli pencere düğmesi **sol üstte** durur. Uygulamanın kendi 48px başlık
çubuğu da soldan başladığı için düğmeler markanın üstüne biner. Bunu çözen:

- `main.js` → `renderer/mac.css` bağlantısını `renderer/index.html`'e ekler,
- `preload.js` ana süreçten gelen `--remona-os=darwin` argümanını okuyup
  `<html data-os="darwin">` yazar,
- `renderer/mac.css` bu özniteliğe göre başlık çubuğunu sola öteler ve
  Windows'taki sağ boşluğu (`.tb-spacer`, 138px) kaldırır.

### Uygulama menüsü — en kritik düzeltme

Bu depo Windows için yazıldığı ve Electron'un varsayılan menüsü
`Menu.setApplicationMenu(null)` ile kaldırılıyordu. **mac'ta bu, uygulamayı
bozar**: macOS'ta ⌘Q, ⌘W, ⌘C, ⌘X, ⌘V, ⌘A tuşlarını **menü yakalar**, klavyenin
renderer'a hiç ulaşmaz. Menü yokken metin kutusunda bile kopyala/yapıştır
çalışmaz ve sağ tık menüsündeki Kes/Kopyala/Yapıştır satırları düşer.

`main.js → installPlatformMenu()` artık platforma göre dallanır:

- **Windows/Linux:** menü yine yok (değişiklik yok).
- **macOS:** uygulama · Düzenle · Görünüm · Pencere menüleri kurulur.

Menüye **bilerek uygulama kısayolu eklenmemiştir**. ⌘M sesli dikteyi, ⌘P komut
paletini, ⌘J terminal panelini, ⌘N yeni sohbeti, ⌘K aramayı, ⌘, ayarları açar —
menü hızlandırıcısı bir tuşu yuttüğünde renderer onu bir daha görmez. Bu
yüzden `Pencere` menüsünde `minimize` (⌘M) **yoktur**; `check:mac` bunu
denetler.

### Dock

`window-all-closed` mac'ta uygulamayı kapatmaz (dock'ta yaşar), ama önceden
`activate` dinleyicisi yoktu: tüm pencereler kapanınca dock simgesine tıklamak
**hiçbir şey yapmıyordu**. `app.on('activate')` eklendi.

### Terminal: hangi kabuk açılacak

`process.env.SHELL`, Finder'dan çift tıklayarak açılan mac uygulamalarında
genellikle **boştur** (launchd yalnız birkaç değişkeni dışa verir). Eski kod
o durumda `/bin/bash`'a düşüyordu — mac'ta bu, 2011 tarihli bash 3.2 ve mac'in
gerçek varsayılanı olan zsh değil.

Yeni çözüm (`providers/terminal.js → posixShell()`) adayları sırayla dener:

1. `SHELL` geçerliyse **ve** POSIX ailesindense (sh, bash, zsh, ksh, dash, ash),
2. macOS: `/bin/zsh` → `/bin/bash` → `/bin/sh`,
3. Linux: `/bin/bash` → `/bin/sh`.

Fish/csh **bilerek reddedilir**: ajan istemi POSIX komutları varsayıyor, farklı
bir sözdizimi kabul edilirse komutlar sessizce yanlış yerde çalışır. Diskte
olmayan bir `SHELL` değeri de sessizce hata vermez, geçerli kabağa düşer.

### Modele giden kabuk sözleşmesi (mac'ta bozuktu)

Ajanın hangi kabukta çalıştığını modele anlatan metin iki dosyadan gelir:
`prompts/shell-contract.win32.md` ve `prompts/shell-contract.posix.md`. Windows
ikincisini hiç kullanmadığı için **POSIX dosyasındaki bir bozulma Windows'ta
görünmez** — ama mac'ta modele gider.

Dosyanın metninde `$VAR` **kaybolmuştu**: modele "variables are ." gönderiliyordu,
yani kabuk değişkenlerinin ne olduğu hiç anlatılmıyordu. Bu dosya uygulama paketine
girdiği için (paketlenmiş asar'dan doğrulandı) hata mac kurulumlarına sevk edilmiş
demekti. Sözleşme yeniden yazıldı ve mac'e özgü gerçekler eklendi:

- macOS'un varsayılanı **zsh** (eski metin `/bin/sh` diyordu; terminal de zsh açıyor),
- Homebrew iki yolda kurulur: `/opt/homebrew` (Apple Silicon) ve `/usr/local` (Intel),
- BSD userland: `cp -a` yok, `sed -i` eki ister, `date -d` yok (GNU'ya özgü),
- dosya sistemi **büyük/küçük harf duyarsızdır** (APFS): `App.js` ile `app.js` aynı dosyadır.

`{{SHELL}}` ortam satırı ve bash aracının açıklaması da "sh" yerine gerçek kabuğu
(zsh) söyleyecek şekilde düzeltildi. `check:mac` artık bu metnin paketlenmesini ve
içeriğini denetliyor.

### Otomatik güncelleme mac'ta kapalı

Güncelleme akışı Windows'a özgüdür: manifesto `reMona-Setup-<sürüm>.exe`
adresini verir, `install()` bu dosyayı `/S --force-run` ile çalıştırır. mac'ta
bu, kullanıcıya **Windows kurulum dosyası** indirip çalıştırmak olurdu.

`updater.js` artık bir `supported` kabiliyeti taşır: mac'ta akış kapalı başlar,
ağa çıkılmaz, güncelleme "varmış" görünmez, indirme ve kurulum net bir sebeple
reddedilir. Panelde "otomatik güncelleme yok — indirme sayfası" görünür.
mac'ta güncelleme: **yeni dmg indirip Applications'a sürükle**.

---

## 2. Paketleme

### Mac uygulamasını üretmek — iki yol

**Yol A · elinizde Mac olmadan (bu deponun normal yolu).** Dalı gönderin:

```bash
git push origin HEAD:ci/macos      # ana dala DOKUNMAZ — yeni bir dal açar
```

`ci/...` ya da `macos/...` dalına yapılan gönderim iş akışını kendiliğinden
tetikler (elle tetikleme uğraşı yok). Sonuç: **Actions → macOS paketleme** koşusu
iki artefakt üretir — `reMona-macos-arm64-<sha>` ve `reMona-macos-x64-<sha>` —
her birinin içinde `.dmg` + `.zip`. Artefaktlar 30 gün indirilebilir kalır;
kurulum bölüm 3'te.

**Yol B · elinizde Mac varsa.** Tek komut:

```bash
npm ci && npm run build:mac        # arm64 + x64, dmg + zip
```

Her iki yol da aynı betikleri ve aynı doğrulayıcıyı kullanır; Windows'ta
üretilemiyor olmasının sebebi yapılandırma değil, aşağıda ölçülen üç engeldir.

### Yapılandırma

`package.json → build.mac`:

| Alan | Değer | Neden |
|---|---|---|
| `target` | `dmg` + `zip`, ikisi de `arm64` **ve** `x64` | Apple Silicon ve Intel |
| `icon` | `assets/icon.png` (1024×1024) | electron-builder bundan `.icns` **üretir** |
| `hardenedRuntime` | `true` | notarizasyonun ön koşulu |
| `entitlements` | `build/entitlements.mac.plist` | V8 JIT izni — **olmazsa uygulama açılmaz** |
| `category` | `public.app-category.developer-tools` | App Store kategorisi |

> **Sertleştirilmiş çalışma zamanı tuzağı:** Electron'un V8 JIT'i imzasız
> çalıştırılabilir bellek kullanır. `com.apple.security.cs.allow-jit` izni
> verilmezse paketleme **başarıyla biter** ama uygulama mac'ta ilk açılışta
> çöker. `build/entitlements.mac.plist` bu yüzden ayrı bir dosyadır ve her satırının
> gerekçesi dosyanın başındaki yorumda yazılıdır.

### electron-builder mac hedefini bu makineden üretemez (ölçüldü)

Bu bir yapılandırma değil, paketleyicinin içindeki **koşulsuz** bir kapıdır
(`app-builder-lib/out/packager.js`):

```js
if (platform === Platform.MAC && process.platform === Platform.WINDOWS.nodeName) {
  throw new InvalidConfigurationError(
    "Build for macOS is supported only on macOS, please see https://electron.build/multi-platform-build");
}
```

Windows'ta denendi (electron-builder 26.15.3), atlatacak bayrak/ayar yok:

```
$ npx electron-builder --mac dmg --publish never
  • electron-builder  version=26.15.3 os=10.0.26300
  ⨯ Build for macOS is supported only on macOS,
    please see https://electron.build/multi-platform-build
```

Kapı `.dmg` ile sınırlı değildir: `--mac dir` (yalnız açılabilir `.app`) ve
`zip` de aynı satırda atar. Yani **electron-builder ile** Windows'ta ne dmg ne
zip ne `.app` üretilebilir.

### Ama "Windows'ta DMG üretilemez" demek yanlış olur (ölçüldü)

DMG'nin *biçimi* platforma bağlı değil; eksik olan macOS'un araçlarıdır
(`hdiutil` bu makinede yok). İddia etmek yerine ölçtüm — 2026-10-18, Windows:

```
$ go version      → go1.27.0 windows/amd64   (bu makinede kurulu)
$ go run .        → OK: winprobe.dmg yazildi, 3856 bayt
    (github.com/leaanthony/dmg, BackendNative — hdiutil'e hiç dokunmaz)
    doğrulama: son 512 baytın ilk 4 baytı "koly" (UDIF imzası),
               içinde Apple_HFS ve blkx var
```

Yani **DMG konteynerini yazmak** Windows'ta mümkün. Zincirde kilitli kalan
halka `.app` paketidir ve o bile *koşullu* kilitli:

| Araç | Windows'ta darwin | Sebep |
|---|---|---|
| `electron-builder` | ❌ atar | koşulsuz kapı (yukarıda) |
| `@electron/packager` | ⚠️ atlar | `Cannot create symlinks (on Windows hosts, it requires admin privileges); skipping darwin platform` |
| `leaanthony/dmg` (Go) | ✅ yazar | yalnız DMG konteyneri üretir, `.app` üretmez |
| `pydmg`, `jetbrains/go-dmg-writer` | ✅ yazar | aynı sınır: konteyner, `.app` değil |

`.app` bir *dizin* ve içinde sembolik bağlar vardır (Frameworks); Windows'ta
bağ kurmak **yönetici** ya da **Geliştirici Modu** ister. Bu makinede ikisi de
yok (`AllowDevelopmentWithoutDevLicense` kaydı yok, `SeCreateSymbolicLink`
yetkisi yok) — paketleyici bu yüzden darwin'i atlıyor.

Sonuç: Windows'ta *imzasız* bir DMG kurmakta ısrar edilirse teorik bir yol var
(Geliştirici Modu + başka bir paketleyici + saf-Go DMG yazıcı), ama çıkan şey
**imzasız ve notarize edilmemiş** olur; mac'ta Gatekeeper onu engeller
(kullanıcı sağ tık → Aç demeden çalışmaz). İmzalama `codesign`/`notarytool`
ister ve bunlar mac'e özgüdür (çapraz platform alternatifi: Rust ile yazılmış
`rcodesign`).

Bu yüzden bu depo Windows'ta geliştirilse de macOS paketi depo kökündeki
`.github/workflows/build-macos.yml` iş akışında, GitHub'ın macOS koşucularında
üretilir. Her mimari **kendi ana makinesinde** derlenir:

| Mimari | Koşucu etiketi | Betik |
|---|---|---|
| `arm64` (Apple Silicon) | `macos-15` | `npm run build:mac:arm64` |
| `x64` (Intel) | `macos-15-intel` | `npm run build:mac:x64` |

Tek koşucuda iki mimari üretmek bugün zararsız görünürdü (ölçüldü: pakete native
modül girmiyor — `app.asar` içinde `node_modules` yok, `seed/` platform-nötr,
0 ikili), ama bir gün bir bağımlılık yerel ikili getirirse çapraz derleme yanlış
mimariyi **sessizce** paketler. Ayrı koşucu bunu yapısal olarak imkânsız kılar.

Koşucu etiketi tazeliği de bir TUZAKTIR: `macos-13` 12.2025'te emekliye ayrıldı ve
işleri düşürdü; Intel için geçerli etiket `macos-15-intel` (Ağustos 2027'ye
kadar). `node tools/mac-check.mjs` etiketleri denetler — emekli bir etiket
sessizce kalmaz, koşuda kırmızı olur.

### İş akışının depoda NEREDE durduğu

GitHub yalnız `<depo kökü>/.github/workflows/*.yml` dosyalarını çalıştırır.
Bu depoda uygulama `desktop/` altında olduğu için iş akışı **depo kökünde**
durur: `<git kökü>/.github/workflows/build-macos.yml` (kök `ci.yml`'in yanında).

| Konum | Sonuç |
|---|---|
| `<git kökü>/.github/workflows/build-macos.yml` | ✅ GitHub koşuyu görür |
| `desktop/.github/workflows/build-macos.yml` (yalnız burada) | ❌ hiç tetiklenmez |

Bu dosya bir zamanlar tam olarak yanlış yerdeydi (uygulama dizininde) ve o
zaman `node tools/mac-check.mjs` bunu yalnız *uyarı* olarak söylüyordu: dosya
"var" olduğu için içerik maddelerinin tamamı yeşil kalıyor, iş akışı ise hiç
tetiklenmiyordu. Artık bu bir **FAIL** — hiç tetiklenmeyen iş akışı hazır
değildir. Denetim dosyayı kökte de uygulama dizininde de bulur.

İş akışı uygulamanın kökte **ya da** alt dizinde olduğunu kendisi çözer
(`APP_DIR` adımı), bu yüzden iki yerleşimde de doğru dizinde çalışır.

İş akışı sırayla: bağımlılıklar → `tools/mac-check.mjs` (taşınabilirlik
denetimi) → `npx electron-builder --mac dir --<mimari>` (hızlı `.app` duman
testi) → `tools/mac-pkg-verify.mjs` (paketin içinde gerçekten ne var: mimari,
asar içeriği, yardımcı süreçler, sızıntılar) → `npm run build:mac:<mimari>`
(dmg + zip) → çıktıları doğrula ve topla → artefakt yükleme.

Mimari AÇIKÇA verilir (`--arm64` / `--x64`): electron-builder paketi
`dist/mac-arm64` ya da `dist/mac-x64` altına yazar, doğrulayıcı oradaki ana
ikilinin Mach-O başlığından **gerçek** mimariyi okuyup beklenenle karşılaştırır.
Yanlış mimarideki bir `.app` karşı Mac'te hiç açılmaz — bu yüzden mimari bir
iddia değil, paketin içinden okunan bir ölçümdür.

Tetikleyiciler:

| Olay | Ne zaman |
|---|---|
| `push: tags: v*` | sürüm etiketi gönderildiğinde |
| `push: branches: ci/**, macos/**` | ana dala dokunmadan denemek için |
| `workflow_dispatch` | GitHub → **Actions → macOS paketleme → Run workflow** |
| `schedule` | her pazartesi 06:00 UTC (taze dmg çıkmazsa sessizce kalmasın) |

Sonuç, iş akışının altında **Artifacts → reMona-macos-<mimari>-<sha>** içinde
`.dmg` ve `.zip` olarak durur (kalıcı değil — 30 gün). Kalıcı bir indirme adresi
isteniyorsa `actions/upload-artifact` yerine `release` (tag başına)
kullanılmalıdır.

### Elinizde bir Mac varsa

```bash
npm ci
npm run build:mac              # dmg + zip (arm64 + x64)
npm run build:mac:arm64        # yalnız Apple Silicon
npm run build:mac:x64          # yalnız Intel
npm run build:mac:dir          # yalnız açılabilir .app paketi (hızlı denetim)
node tools/mac-pkg-verify.mjs  # paket içeriğini VE mimarisini doğrula
```

Doğrulayıcıya yol verilmezse `dist/mac-arm64` ve `dist/mac-x64` altında **bulunan
her** paket denetlenir; yani tek koşuda iki mimari de kontrol edilir.

İmza olmadan derlemek için (kimlik yokken electron-builder'ın "no identity"
hatasına takılmaması için):

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false npm run build:mac
```

---

## 3. Kurulum ve ilk çalıştırma

1. `reMona-<sürüm>-arm64.dmg` (Apple Silicon) veya `reMona-<sürüm>-x64.dmg`
   (Intel) dosyasını açın.
2. **reMona** simgesini **Applications** klasörüne sürükleyin.
3. İlk açılışta macOS "doğrulanamayan geliştirici" uyarısı verebilir (paket
   Apple Developer kimliğiyle imzalanmadığı için). İki yol:
   - **Sistem Ayarları → Gizlilik ve Güvenlik →** "Açıldıktan sonra yine de
     açılmasına izin ver" düğmesine basın, sonra tekrar deneyin.
   - Terminalde (yalnız indirdiğiniz dosyaya uygulanacak):
     ```bash
     xattr -dr com.apple.quarantine /Applications/reMona.app
     ```
4. Veriler burada tutulur: `~/Library/Application Support/reMona/remona-desktop`
   (Windows'taki `%APPDATA%\reMona\remona-desktop` karşılığı). Windows
   kurulumundaki verileri taşımak isterseniz bu klasörü kopyalayın.

### İzinler

reMona mac'ta ekran kaydı, kamera, mikrofon veya erişilebilirlik izni
**istemez**. Gömülü tarayıcının izin kapısı kamera/mikrofon/konum isteklerini
aynen reddeder (Windows'ta da böyleydi), `Info.plist`'te kullanılmayan izin
beyanı yoktur. Bu yüzden ilk açılışta izin diyaloğu çıkmaz.

---

## 4. mac'ta çalışmayan tek özellik: bilgisayar kullanımı

`providers/computer.js` (ajanın fare/klavye/ekran denetimi yaptığı yüzey)
Windows'a özgüdür: girdi `SendInput` üzerinden PowerShell'e gider. mac'ta bu
taklit edilmedi — modül `supported: false` döner ve ajana net bir sebep verir
("bilgisayar kullanımı yalnız Windows'ta çalışır"). macOS'un karşılığı
Erişilebilirlik + Ekran Kaydı izinleri (TCC) gerektirir; bu ayrı bir çalışma
konusudur ve **kapsam dışıdır**.

macOS'ta ekran görüntüsü/ekran paylaşımı için ek bir izin gerekiyorsa bu
özellik eklenmeden önce ayrıca planlanmalıdır.

---

## 5. Doğrulama

| Komut | Ne ölçer |
|---|---|
| `node tools/mac-check.mjs` | mac'e taşınabilirlik sözleşmesi (87 madde) — **her platformda koşar** |
| `node tools/mac-pkg-verify.mjs` | derlenmiş `.app`: mimari + içerik (yalnız macOS'ta) |
| `node tools/update-check.mjs` | güncelleyici kapısı + mac'de ağa çıkmama |
| `node tools/terminal-check.mjs` | terminal gerçek süreçler üzerinde |

`tools/mac-check.mjs` kaynak denetimi yapar: mac'te **çalıştırılmış** olduğunu
kanıtlamaz. Gerçek mac koşumu CI'da (`.app` paketi + içerik denetimi) yapılır.