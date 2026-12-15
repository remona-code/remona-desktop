# Yetki ve veri haritası

Bu belge, reMona Desktop'a giren her yolun **dosya**, **ağ** ve **sır** erişiminin
kimde olduğunu ve nerede reddedildiğini tek haritada toplar. Kaynak, `0.9.22`
sürümünün canlı ağacıdır; satır numaraları bu ağaca göredir.

> **Dürüstlük notu.** Bu belge için hiçbir kontrol betiği çalıştırılmadı; kod
> okundu. `KANIT` etiketi, adı verilen kontrolün kaynağında ilgili ret
> senaryosunun gerçekten sınandığı görüldü anlamına gelir — kontrolün bu
> çalışmada koşulduğu iddia edilmez. `KANITSIZ`, iddiayı sınayan kontrol
> bulunmadığı; `DOĞRULANMADI`, iddianın bu ağaçtan doğrulanamadığı anlamına
> gelir.

**Kısaltmalar.** Sahip = kararı veren/yürüten modül. Kapı = zorlayan kod.
Ret = reddetme koşulu. `localOnly` = `shared/remona-api.js` içinde uzak köprüye
kapalı işaretlenen yöntem.

## 1. Öne çıkan bulgular

1. **Yerel arayüz gerçek bir yetki sınırıdır, ağ sınırı değildir.** Ana pencere
   `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false` koşar
   (`main.js:1240-1256`); renderer yalnız preload'un açtığı 162 yöntemi görür
   (`preload.js:22-760`). Buna karşılık renderer'ın kendi CSP'si
   `connect-src http: https:` ile her kökene ağ çıkışı bırakır
   (`renderer/index.html:10`).
2. **LAN, tek bir opt-in HTTP sunucusudur; Electron uzaktan hata ayıklama portu
   yoktur.** `providers/remote.js` `0.0.0.0` üzerinde rastgele porta bağlanır
   (`remote.js:1084`), eş adresi kapısı ve rastgele jetonla korunur
   (`remote.js:1021`, `remote.js:289`). Kodda `--remote-debugging-port`,
   `--inspect` veya CDP anahtarı yoktur; tek `app.commandLine` çağrısı
   `user-data-dir`'dir (`main.js:115`). DevTools yalnız `REMONA_DEVTOOLS`
   ortam değişkeniyle, yerel pencerede açılır (`main.js:1352-1354`).
3. **Röle bir dinleyici değildir.** `providers/relay.js` yalnız dışa doğru HTTPS
   uzun yoklama açar (`relay.js:109-131`); gelen istekler LAN sunucusuyla AYNI
   `dispatch` yolundan geçer (`remote.js:796-999`) ve `relay:` ön ekiyle
   işaretlenir (`relay.js:146`).
4. **Eşleşmiş bir LAN istemcisi masaüstü arayüzünün tamamını görür.** 162
   yöntemin 70'i `localOnly`, 92'si uzak köprüye açıktır. Açık yüzey yalnız
   sohbet değildir: `store:save`, `git:stage/commit/push`, `attach:save`,
   `fs:preview` ve sağlayıcı ağ geçidi proxy'si (`/__gw`) uzaktan çağrılabilir
   (`shared/remona-api.js:28-294`; `remote.js:897`; `remote.js:845-861`).
5. **`providers/sandbox.js` canlı kabuk yolu değildir.** Ajanın `bash` aracı
   `agent.js:6329-6385` → `runBash` (`agent.js:6523-6603`) üzerinden koşar;
   `providers/sandbox.js` yalnız `tools/sandbox-check.mjs:29` tarafından
   yüklenir. `sandbox.js`'in env allowlist'i, `allowNetwork` kararı ve Job
   Object sarmalı canlı yolda devrede değildir. Ayrıntı: bölüm 4.1.
6. **Çalışma alanı eklentileri onaysız kod çalıştırır.** `.remona/plugins/*.js`
   dosyaları `require` ile ana süreçte yüklenir (`plugins.js:100-111`,
   `plugins.js:441-489`); yükleme plan modunda da olur (`agent.js:2046-2055`).
   `.remona/hooks.json` komutları `shell: true` ile ve `{...process.env}` ortamıyla
   koşar (`plugins.js:203-212`, `plugins.js:273-295`). MCP proje katmanında olan
   onay kapısı bu iki yüzeyde yoktur.
7. **Proje MCP onayı `env` alanını bağlamaz.** Onay imzası yalnız taşıyıcı,
   komut, argüman ve URL'yi kapsar (`mcp.js:228-240`); `env` değerleri
   `${VAR}` ile ana süreç ortamından genişletilir (`mcp.js:98-107`,
   `mcp.js:127-140`). Onaylı bir sunucunun yalnız `env`'i değişirse imza
   değişmez.
8. **Mobil yol "onay" ile "kod çalıştırma"yı ayırmıyor.** `/api/term` hem LAN
   hem röle üzerinden masaüstünde açık kabuğa veri yazar
   (`remote.js:131-137`, `remote.js:240-246`, `main.js:2954-2962`); telefonun
   ayrıca araç onaylarını verme yetkisi vardır (`remote.js:214-223`).

## 2. Giriş yolları envanteri

| # | Yol | Çağıran → taşıyıcı | Kimlik / köken kapısı | sahip |
|---|---|---|---|---|
| 1 | Yerel arayüz | renderer → `preload.js` → `ipcMain` (162 yöntem + 24 olay) | `contextBridge` yüzeyi (`preload.js:824-836`); `sandbox` + `contextIsolation` (`main.js:1240-1256`); IPC işleyicilerinde **çağıran pencere denetimi yok** (`main.js:1422+`) | `main.js`, `preload.js` |
| 2 | LAN masaüstü köprüsü | aynı ağdaki tarayıcı → `POST /__ipc` (`remote.js:884-917`) | LAN eş adresi (`remote.js:1021`), 18 baytlık jeton + `HttpOnly` çerez (`remote.js:289-292`, `remote.js:817-830`), `Origin`/`Content-Type` (`remote.js:450-457`, `remote.js:886-889`), `localOnly` beyaz listesi (`remote.js:897`) | `remote.js`, `remote-ui.js`, `main.js` |
| 3 | LAN kompakt telefon | telefon → `GET/POST /api/*`, `/api/events` SSE (`remote.js:131-141`, `remote.js:921-996`) | aynı jeton kapısı (`remote.js:871-875`), `validateCommand` beyaz listesi (`remote.js:150-248`), gövdeler 16 KB (`remote.js:54`) | `remote.js`, `mobile-page.js`, `main.js` |
| 4 | Röle | telefon → sağlayıcı röle → masaüstü uzun yoklama → `dispatch` | `relay:` ön ekiyle aynı `dispatch` (`relay.js:145-155`); jeton/CSRF kapıları (`remote.js:867-875`); `hostSecret` yalnız başlıkta (`relay.js:116-120`); masaüstü köprüsü ve `/__gw` rölede 403 (`remote.js:867-869`, `remote.js:852`) | `relay.js`, `remote.js` |
| 5 | CLI | `bin/remona.js` → `cli/runtime.js` → süreç içi loopback ağ geçidi → `agent.js` | loopback `127.0.0.1:<rastgele>` + `Authorization: Bearer` (`cli/client.js:56-64`); onay/soru TTY'den (`cli/runtime.js:201-202`) | `cli/*`, `gateway.js`, `agent.js` |
| 6 | MCP stdio | model aracı → `mcp.callTool` → alt süreç | Proje katmanı onay imzası (`mcp.js:257-291`); env allowlist (`mcp.js:115-140`) | `mcp.js` + haricî sunucu süreci |
| 7 | MCP HTTP/SSE | model aracı → `fetch` (`mcp.js:772`, `mcp.js:887`) | Yalnız `^https?://` biçim denetimi (`mcp.js:496`); yapılandırma başlıkları (`mcp.js:508`) | `mcp.js` + uzak sunucu |
| 8 | MCP Apps | araç sonucundaki `ui://` → `mcp:app` → iframe | iframe `sandbox="allow-scripts"`, CSP `default-src 'none'` (`mcpapps.js:216-229`, `mcpapps.js:295-297`); `allow-same-origin` asla | `mcpapps.js`, `main.js:2256-2275`, renderer |
| 9 | JS eklentileri | ajan koşusu → `.remona/plugins/*.js` | **Yok**: `require` ile ana süreçte yüklenir (`plugins.js:100-111`); araç çağrısı izin motorundan geçer, modül yükü geçmez | `plugins.js`, `agent.js` |
| 10 | Bildirimsel kancalar | `.remona/hooks.json`, `.agents/hooks.json` → `spawnSync` | **Yok**: `shell: true`, tam `process.env` (`plugins.js:203-212`, `plugins.js:273-295`); yalnız süre/boyut tavanı | `plugins.js` |
| 11 | Beceriler | `skill` aracı + `skills:read` | Paket klasörü hapsi, realpath (`skills.js:670-690`); içerik özeti güven defteri (`skill-trust.js:61-110`); uzak indirme https+sha256 (`skill-fetch.js:68-104`) | `skills.js`, `skill-trust.js`, `skill-fetch.js` |
| 12 | Loopback yardımcıları | renderer / ajan → loopback HTTP | `127.0.0.1` bağlama + bearer jeton + `Host` kapısı: ağ geçidi (`gateway.js:1487-1500`, `gateway.js:1622`), OAuth geri çağrısı (`oauth.js:206-245`), video paneli (`video/server.js:102-131`, `video/server.js:189`) | `gateway.js`, `oauth.js`, `video/server.js` |
| 13 | BrowserMCP köprüsü | masaüstü → `ws://127.0.0.1:9009` (`browsermcp-bridge.js:230-258`) | **Yok**: bağlantı kimlik doğrulamasız; port `BROWSERMCP_PORT` ile değişir | `browsermcp-bridge.js` + haricî MCP sunucusu |
| 14 | Gömülü tarayıcı | `<webview>` → keyfi http(s) sayfa; ajan `browser` aracı → `browserCall` → renderer (`main.js:401-415`, `main.js:447+`) | preload/node yok, şema kapısı, izin kapalı listesi (`main.js:1267-1278`, `main.js:1026-1050`); ajan eylemleri izin kuralından (`permission.js:170-179`, `permission.js:375-380`) | Electron konuk oturumu, `main.js` |

**ACP.** `providers/acp.js` bir istemci kitaplığıdır; `main.js` ve `cli/`
tarafından yüklenmez — bugün yalnız `tools/acp-check.mjs` sürer (`acp.js:471-481`
dışa aktarımları; repo genelinde başka çağıran yok). Zed/Neovim bağlandığında
dosya/terminal istekleri sağlayıcıya devredilecektir (`acp.js:18-19`); **bugün
giriş yolu değildir, çalışma zamanı yetkisi DOĞRULANMADI.**

### 2.1 "LAN" somut olarak nedir?

| Dinleyici | Bağlama | Kimlik | Kapsam |
|---|---|---|---|
| Mobil uzaktan denetim (`providers/remote.js`) | `0.0.0.0:<rastgele>` — yalnız kullanıcı Ayarlar → Mobil'den başlatınca (`main.js:3014-3016`); röle açılınca da başlar (`main.js:3049-3053`) ve kayıtlı röle ayarı açılışta yeniden itilir (`renderer/app.js:12810`) | 18 bayt rastgele jeton; parça (`#t=`) → `POST /__auth` → `HttpOnly; SameSite=Strict` çerez; sabit zamanlı karşılaştırma (`remote.js:118-125`, `remote.js:817-830`) | LAN: masaüstü UI + `/api/*` + `/__ipc` + `/__events` + `/__gw`; röle: yalnız `/` + `/__auth` + `/api/*` + PWA varlıkları |
| Sağlayıcı ağ geçidi (`providers/gateway.js`) | `127.0.0.1:<rastgele>` | rastgele jeton + `Host` kapısı (`gateway.js:551`, `gateway.js:1487-1500`) | Model çağrıları, ajan koşusu, onay uçları |
| OAuth geri çağrısı (`providers/oauth.js`) | `127.0.0.1:<rastgele>` | `Host` kapısı + `state` (`oauth.js:206-245`) | Tek seferlik yetkilendirme kodu |
| Video paneli (`providers/video/server.js`) | `127.0.0.1:<rastgele>` | jeton (`?t=` → çerez, `x-remona-token`) + `Host` (`video/server.js:102-131`) | `player-dist` dosyaları |
| BrowserMCP köprüsü (`browser/browsermcp-bridge.js`) | **Dinlemez**; `ws://127.0.0.1:9009`'a bağlanır | **Yok** | Gömülü tarayıcı eylemleri |

Bunların dışında LAN'a açılan bir servis yoktur. `providers/gateway.js`,
`oauth.js` ve `video/server.js` loopback'e bağlıdır; `remote.js` dışında hiçbiri
LAN'dan erişilemez. Eski sürümün loopback **tarayıcı kontrol ucu kaldırılmıştır**:
`browser/control.js` dosyası depoda durur ama `main.js`/`cli/` tarafından
yüklenmez; panel komutları renderer içi istek/yanıt kanalından geçer
(`main.js:401-415`). Bu yüzden bu belge onu canlı dinleyici saymaz.
`tools/browser-cli.mjs` de aynı nedenle bugünkü uygulamaya bağlanamaz
(`browser-control.json` arayan eski araç).

**C09 canlı tarayıcı kanıtı (dinleyici DEĞİL).** Ajan `browser` aracında
`action:"evidence"` → renderer hedef sekmenin `webContentsId`'sini döndürür →
ana süreç `webContents.fromId(id).debugger` ile 390/1280 viewport emülasyonu
uygular, iki PNG alır, `<workspace>/.remona/evidence/browser/<runId>/` altına
yazar. Run kimliği, sohbet ve çalışma alanı **koşu bağlamından** gelir; model
bunları seçemez. Adım hedefi yazılan metni/eval kaynağını/URL sorgusunu taşımaz.
Ham kareler hassas alan içerebilir; D14 maskeleme bu hatta entegre değildir.
Yeni bir ağ dinleyicisi yoktur.

## 3. Yetki matrisi

Satırlar giriş yolları, sütunlar erişim türleridir. Her hücre:
**varsayılan · sahip · kapı · ret · kanıt etiketi**. Hücredeki kanıt etiketi o
hücrenin ret iddiası içindir; ayrıntılı kontrol listesi bölüm 3.1'dedir.

| # · Giriş yolu | Dosya okuma | Dosya yazma / süreç yürütme | Ağ çıkışı | Sır / anahtar | Kanıt (check) |
|---|---|---|---|---|---|
| **1** Yerel arayüz | Serbest, hassas hariç. Sahip: `main.js`. Kapı: `file:read` (`main.js:2096-2108`, 2 MiB), `fs:preview` (`main.js:2152-2166`, 512 KiB), sınıflandırıcı (`agent.js:1202-1217`). Ret: `.env`, özel anahtar, kimlik deposu. `KANIT` | Serbest; sabit/diyalog yolları. Sahip: `main.js`. Kapı: `memory:write` yalnız `.remona/memory.md` 256 KB (`main.js:2135-2150`), `store:save` atomik (`main.js:1429+`), `shell:openPath` yürütülebiliri açmaz (`security.js:46-62`). Ret: yürütülebilir uzantı, bellek dışı yol. `KISMİ` | Serbest. Sahip: renderer (CSP) + `gateway.js`. Kapı: `connect-src http: https:` (`renderer/index.html:10`); sağlayıcı trafiği ağ geçidinden (`main.js:8-10`). Ret: yok. `KANITSIZ` | Değer reddedilir. Sahip: `store.js`, `secrets.js`, `catalog.js`. Kapı: `publicProvider`/`list()` redaksiyonu (`secrets-check.mjs:246-248`), `secretState` özeti (`store.js:394-413`). Ret: anahtar/jeton değeri renderer'a gitmez. `KANIT` | security-check, secrets-check, sandboxwindow-check |
| **2** LAN masaüstü köprüsü (`/__ipc`) | Kısıtlı. Sahip: `remote.js` + `main.js`. Kapı: `localOnly` beyaz listesi (`remote.js:897`), `fs:preview` (`main.js:2152`), hassas süzgeç (`main.js:2152`). Ret: 70 `localOnly` kanal, hassas dosya. `KISMİ` | Serbest (beyaz listedeki yazma). Kapı: aynı beyaz liste; `term:open`, `mcp:save`, `market:install`, `updater:install`, `shell:openExternal`, `clipboard:readText` 403 (`remote-desktop-check.mjs:144-150`). `store:save`, `git:stage/commit/push`, `attach:save` açık. Ret: `localOnly`. `KANIT` | Serbest, `/__gw` proxy'siyle. Sahip: `gateway.js`. Kapı: jeton + `Origin` (`remote.js:845-861`); ağ geçidi `Host`/jeton kapısı (`gateway.js:1487-1500`). Ret: rölede `/__gw` kapalı. `KANIT` | Kısıtlı. Kapı: `providers:*`, `updater:*`, `mcp:save/remove/connect/disconnect`, `market:*`, `plugins:*`, pano `localOnly` (`shared/remona-api.js:73-149`, `shared/remona-api.js:180-194`). Ret: sır yönetimi uzaktan kapalı. **İstisna:** `providers:list` yanıtı loopback ağ geçidinin bearer'ını da taşır (`main.js:1928-1932`; `remote-ui.js:243-249` yalnız `base`'i ezer, `token` kalır). `KANIT` | remote-desktop-check, security-check, relay-check, secrets-check |
| **3** LAN kompakt telefon (`/api/*`) | Kısıtlı, çalışma alanı kökü. Sahip: `main.js`. Kapı: kök listesi (`main.js:2855-2872`), hassas ret (`main.js:2910-2915`), sorgu yolu (`remote.js:949-965`). Ret: kök dışı, hassas, ikili dosya. Kök kapısı metinsel; symlink çözümü yok. `KISMİ` | Dosyaya yazmaz; `/api/term` açık kabuğa yazar. Sahip: `terminal.js`. Kapı: 4096 bayt sınırı (`remote.js:240-246`), kabuk oturumu (`main.js:2954-2962`). Ret: kabuk açık değilse. `KANITSIZ` | Dolaylı (ajan/araç). Kapı: jeton (`remote.js:871-875`); `/__gw` LAN'da açık (`remote.js:845`). Ret: rölede ağ geçidi kapalı. `KANITSIZ` | Reddedilir. Kapı: `publicState` beyaz listesi (`remote.js:488-636`). Ret: sır alanı yok. `KISMİ` | remote-check, security-check |
| **4** Röle | Kısıtlı. Kapı: `/api/*` jeton + çalışma alanı kökü (`main.js:2855-2915`); masaüstü varlıkları ve `/__bridge.js` 403 (`remote.js:833-841`, `remote.js:867-869`). Ret: köprü ucu, masaüstü varlığı. `KANIT` | Dosyaya yazmaz; `/api/term` kabuğa yazar (`remote.js:131-137`, `main.js:2954-2962`). Ret: yok. `KANITSIZ` | Yalnız dışa HTTPS uzun yoklama. Kapı: `isSafeRelayEndpoint` (`relay.js:31-41`), `redirect: 'manual'` (`relay.js:122`); `/__gw` rölede 403 (`remote.js:852`). Ret: loopback dışı `http://`, `/__gw`. `KANIT` | Reddedilir. Kapı: `hostSecret` yalnız `X-Relay-Host-Secret` (`relay.js:109-131`), `status()` sızdırmaz (`relay.js:82-107`). Ret: URL/QR'da `hostSecret` yok. `KANIT` | relay-check |
| **5** CLI | Serbest, çalışma alanı + hassas onayı. Kapı: `Sandbox` (`agent.js:1044-1096`), hassas hedef (`agent.js:1221-1267`). Ret: kök dışı, hassas onay. `KANIT` | Serbest, onayla. Kapı: kural motoru (`agent.js:8656-8667`), kabuk risk kapısı (`permission.js:553-587`), TTY onayı (`cli/runtime.js:201-202`). Ret: `deny`, onaysız `ask`. `KISMİ` | Serbest. Kapı: loopback ağ geçidi bearer'ı (`cli/client.js:56-64`, `gateway.js:1500`); kabukta ağ kapısı **yok**. `KANIT` | Kısıtlı. Kapı: kasa yoksa `enc:v1:` zarf kilitli kalır (`store.js:416-434`); yeni düz metin 0600 (`store.js:477-487`). Ret: şifreli sır çözülemez. `KISMİ` | cli-check, permission-check, gateway-check, secrets-check |
| **6** MCP stdio | Sunucunun kendi yetkisi, sınır yok. Sahip: haricî süreç. Kapı: yalnız proje katmanı onayı (`mcp.js:257-291`). Ret: onaysız proje sunucusu başlamaz; sunucunun kendi dosya erişimine sınır yok. `KANITSIZ` | Onayla serbest (komut çalıştırır). Kapı: onay imzası (`mcp.js:228-291`), `spawn` (`mcp.js:626-632`). Ret: onay yoksa. `KANIT` | Sunucunun kendi yetkisi, sınır yok. `KANITSIZ` | Kısıtlı env. Kapı: allowlist + `REMONA_*` yasağı (`mcp.js:115-140`); `${VAR}` genişletmesi ana süreç ortamından (`mcp.js:98-107`, `mcp.js:127-140`). Ret: allowlist dışı ad. `KISMİ` | mcp-check, mcpenv-check, security-check |
| **7** MCP HTTP/SSE | Yok (yerel dosya erişimi yok). `KANITSIZ` | Yok (sunucu uzakta). `KANITSIZ` | Serbest; yalnız `^https?://` biçim denetimi (`mcp.js:496`), `fetch` (`mcp.js:772`, `mcp.js:887`). Ret: şema dışı. SSRF/metadata kapısı **yok**. `KANITSIZ` | Yapılandırma başlıkları düz metin `mcp.json`'dan (`mcp.js:508`), `${VAR}` genişletmeli; kasa yok. Ret: yok. `KANITSIZ` | yok |
| **8** MCP Apps | Kapalı. Kapı: `sandbox="allow-scripts"` (`mcpapps.js:295-297`), `default-src 'none'` (`mcpapps.js:216-229`). Ret: `file:`, `allow-same-origin`. `KANIT` | Kapalı (ana süreç yürütmez; yalnız iframe içi betik). `KANIT` | Yalnız bildirilen `connectDomains`; yoksa `'none'` (`mcpapps.js:223`). Ret: bildirilmeyen köken. `KANIT` | Kapalı. `allow-same-origin` yok; izinler yalnız kullanıcı onayıyla `allow` niteliğine girer (`mcpapps.js:261-270`). `KANIT` | mcpapps-check |
| **9** JS eklentileri | Serbest (ana süreçte Node). Kapı yok: `require` (`plugins.js:100-111`), yükleme (`plugins.js:441-489`, `agent.js:2046-2055`). Ret: yalnız ad çakışması. `KANITSIZ` | Serbest (top-level kod koşu yüklemesinde). Araç çağrısı izin motorundan geçer (`agent.js:8639-8762`); modül yükü geçmez. `KISMİ` | Serbest (Node `fetch`/`net`). `KANITSIZ` | Serbest: `process.env` ve ana süreç belleği aynı süreçte. `KANITSIZ` | plugins-check (yalnız yüzey) |
| **10** Bildirimsel kancalar | Serbest (kabuk komutu). Kapı yok (`plugins.js:273-295`). `KANITSIZ` | Serbest (`shell: true`). Kapı: 120 sn / 2 MiB tavanı (`plugins.js:275-283`). Ret: yok. `KISMİ` | Serbest. `KANITSIZ` | Serbest: `env = {...process.env}` (`plugins.js:203-212`, `plugins.js:286`). `KANITSIZ` | plugins-check (yalnız yürütme) |
| **11** Beceriler | Beceri klasörüyle sınırlı. Kapı: `readSkillFile` realpath (`skills.js:670-690`). Ret: klasör/symlink dışı. `KANIT` | Doğrudan yok; talimat ajan araçlarına gider. Güven kapısı: `changed`/`user-only`/riskli gövde ret (`skill-trust.js:61-110`, `agent.js:3948-3984`). Ret: değişmiş/yalnız-kullanıcı; `new` yalnız uyarır. `KISMİ` | Yalnız uzak indirme: `https` + zorunlu sha256 (`skill-fetch.js:68-104`). Ret: `http`, sha yok/uyuşmaz. `KANIT` | Dolaylı (ajan araçları). Kapı: hassas hedef (`agent.js:8637`, `agent.js:8672`). Ret: hassas onayı. `KISMİ` | skilltrust-check, skillroots-check, security-check |
| **12** Loopback yardımcıları | Sabit dosya ağacı. Kapı: `resolveInside` + `loopbackHost` (`video/server.js:51-73`, `video/server.js:133`). Ret: kök dışı, yabancı `Host`. `KANIT` | Dolaylı: ağ geçidi ajan koşusu (onay kapılarıyla), video paneli salt-okunur servis. Kapı: jeton (`gateway.js:1500`, `video/server.js:125-131`). Ret: jetonsuz/yanlış `Host`. `KISMİ` | Ağ geçidi dışa çıkar; metadata/link-local reddi (`gateway.js:207-249`). Ret: SSRF, yönlendirme, kullanıcı bilgili URL. `KANIT` | Anahtar ana süreçte; dışarı verilmez. Kapı: bearer + `Host`; `list()` redaksiyonu (`secrets-check.mjs:246-248`). `KANIT` | localsurface-check, gateway-check, secrets-check |
| **13** BrowserMCP köprüsü | Sayfa içeriği (snapshot/console/ekran) dış ajana gider. Kapı yok. `KANITSIZ` | Sayfa eylemleri: gezinme, tıklama, yazma (`browsermcp-bridge.js:54-181`). Kapı: yalnız loopback WS bağlantısı; **jeton yok** (`browsermcp-bridge.js:230-258`). Ret: yok. `KISMİ` | Dışa WS `127.0.0.1:9009`; sayfa ağ çıkışı serbest. Kimlik doğrulaması yok. `KANITSIZ` | Sayfa oturumu/çerezleri okunabilir; uygulama kasasına erişim yok. Kapı yok. `KANITSIZ` | browsermcp-check (yalnız ileti) |
| **14** Gömülü tarayıcı | Kapalı. Kapı: konuk preload silinir, yalnız http(s)/about (`main.js:1267-1275`), ana çerçeve şema süzgeci (`main.js:1292-1303`). Ret: `file:`, keyfi partition. `KANIT` | Kapalı: preload/node yok, sandbox zorunlu (`main.js:1267-1273`). Ret: konuk preload/node. `KANIT` | Serbest (tarayıcı); ajan `browser` aracı izin kuralından geçer (`permission.js:170-179`, `permission.js:375-380`). Ret: plan modunda yazan eylem. `KANITSIZ` | Uygulama sırlarına erişemez. Kapı: izin kapalı listesi (`main.js:1026-1050`). Ret: kamera, mikrofon, konum, USB/HID, pano okuma. `KANIT` | security-check, sandboxwindow-check |

**Hücre sayımı.** 14 satır × 4 sütun = **56 hücre**: 23 `KANIT`,
13 `KISMİ`, 20 `KANITSIZ`, 0 `DOĞRULANMADI`.

### 3.1 Kanıt dizini

Aşağıdaki kontrollerin hiçbiri bu belge için çalıştırılmadı; her biri açılıp
ilgili iddianın gerçekten sınandığı görüldü. "Kapsam dışı" işaretli olanlar
yetki iddiası kanıtlamaz.

| Kontrol | Neyi kanıtlar | Çapa |
|---|---|---|
| `tools/permission-check.mjs` | Son kural kazanır; eşleşme yoksa `ask`; kalıcı izin `deny`'yi aşamaz; mod kuralları; kabuk kaynakları | `permission-check.mjs:69-129`, `:243-253` |
| `tools/sandbox-check.mjs` | `sandbox.js` env allowlist + sır süzgeci, cwd hapsi, yazma allowlist'i, süre/çıktı tavanı, `allowNetwork:false` reddi, Job Object raporu | `sandbox-check.mjs:69-82`, `:98-113`, `:174`, `:240-257` |
| `tools/mcpenv-check.mjs` | stdio MCP alt süreci `REMONA_*` ve allowlist dışı değişkenleri GÖRMEZ; gerçek süreç ölçümü | `mcpenv-check.mjs:41-54`, `:80-86` |
| `tools/mcp-check.mjs` | Proje katmanı onay ister, onaysız sunucu görünmez/başlamaz; plan modunda yalnız `readOnly`; taşıyıcılar | `mcp-check.mjs:207`, `:269-276` |
| `tools/mcpresource-check.mjs` | MCP `resources/list` · `templates/list` · `read` sözleşmesi | başlık `:1-14` |
| `tools/mcplazy-check.mjs` | MCP şemalarının tembel yüklenmesi (yetki değil, bağlam) | başlık `:1-20` |
| `tools/mcpapps-check.mjs` | iframe `allow-same-origin` asla; sunucunun `sandbox`/`allow`/gevşek CSP'si yok sayılır; `connect-src` beyaz liste | `mcpapps-check.mjs:135-169`, `:199-224`, `:279` |
| `tools/skilltrust-check.mjs` | `trusted/new/changed/user-only/unknown` kararları; `changed` ve `user-only` reddi | `skilltrust-check.mjs:40-56` |
| `tools/skillroots-check.mjs` | Ek kök sırası/güveni; uzak indirmede yalnız https + zorunlu sha256 | `skillroots-check.mjs:68-80`, `:92-102` |
| `tools/plugins-check.mjs` | Eklenti araç/kanca yüzeyi, `hooks.json` olayları, PreToolUse `deny` | `plugins-check.mjs:254-280`, `:326-381` |
| `tools/guardian-check.mjs` | Guardian fail-closed: zaman aşımı/ayrıştırma hatası → `ask`; `deny` → kullanıcıya yükseltme | `guardian-check.mjs` başlık `:1-20`; `guardian.js:238-261` |
| `tools/approvecat-check.mjs` | Kategori otomatik onayı `deny`/hassas/plan kurallarını değiştirmez | `approvecat-check.mjs` başlık `:1-18`; `approvecat.js:96-126` |
| `tools/secrets-check.mjs` | `enc:v1:` zarflama, kilitli kayıt korunması, `list()`/`secretState` sızıntısızlığı | `secrets-check.mjs:116-166`, `:246-248` |
| `tools/security-check.mjs` | Yürütülebilir dosya açılmaz; hassas dosya renderer'a/telefona gitmez; `<webview>` profili; LAN eş adresi kapısı; `localOnly` beyaz listesi; MCP onay kapısı; skill realpath | `security-check.mjs:36-49`, `:99-106`, `:112-148`, `:163`, `:224-233` |
| `tools/localsurface-check.mjs` | Video, ağ geçidi ve OAuth loopback jeton + `Host` kapıları; jetonsuz 401/403; geçiş saldırısı | `localsurface-check.mjs:59-91`, `:102-118`, `:140-151` |
| `tools/gateway-check.mjs` | Ağ geçidi jetonu (401), metadata/link-local SSRF reddi, 302 yönlendirmede anahtar sızmaz | `gateway-check.mjs:222-224`, `:429-460` |
| `tools/remote-check.mjs` | Mobil jeton kapısı (`?t=` 403, yanlış jeton 403, 429 freni), Origin/Content-Type, durum yükü kırpma, dosya kökü (kaynak çapası) | `remote-check.mjs:127-185`, `:909`, `:941` |
| `tools/remote-desktop-check.mjs` | LAN köprüsünde `localOnly`/bilinmeyen kanal 403; masaüstü arayüzü beyaz listesi; proxy akışı | `remote-desktop-check.mjs:114-150` |
| `tools/relay-check.mjs` | Ayrık kimlik, `hostSecret` sızdırmazlığı, `?t=` reddi, rölede `/__ipc`+`/__bridge.js`+`/__gw` 403 | `relay-check.mjs:297-384` |
| `tools/sandboxwindow-check.mjs` | Ana pencere sandbox/contextIsolation, preload tazeliği, konuk preload silme, yüzey sayısı | başlık `:1-18` |
| `tools/browsermcp-check.mjs` | BrowserMCP ileti eşlemesi ve WS turu (yetki kapısı değil) | başlık `:1-18` |
| `tools/cli-check.mjs` | CLI veri dizini, Electron'suz bağlantı, uçtan uca `read_file` | başlık `:1-18` |
| `tools/acp-check.mjs` | ACP çerçeveleme/oturum kitaplığı (çalışma zamanı giriş yolu değil) | başlık `:1-15` |
| `tools/nobridge-check.mjs` | Kapsam dışı: eski Go köprüsünün kod tabanından silindiğini grep'ler; yetki kanıtı değil | `nobridge-check.mjs:1-10` |

## 4. Boşluklar ve dürüst sınırlar

Ağırlık sırasına göre. Her madde, düzeltmenin hangi pakete düştüğüyle birlikte
verilir; bu belge hiçbir kodu değiştirmez.

### 4.1 P0 · izolasyon: tam olarak ne zorunlu, ne değil

**Canlı ajan kabuğunda (desktop + CLI aynı yol) gerçekten zorunlu olanlar:**

- Çalışma alanı hapsi: her yol `Sandbox.resolve` ile symlink'lerden arındırılmış
  kök altında denetlenir (`agent.js:1044-1096`).
- Yıkıcı komut deny-listesi (`agent.js:1103-1150`) ve kabuk risk sınıflandırması
  (`permission.js:553-587`, `cmd-parse.js`); plan modunda yalnız salt-okunur.
- Kural motoru + onay kartı + hassas dosya kapısı
  (`agent.js:8625-8835`); onay kanalı yoksa ret (fail-closed).
- Süre tavanı + süreç ağacı öldürme (`agent.js:6581-6593`), çıktı tavanı.
- Windows Job Object **en iyi çaba**: atama başarısızsa komut yine koşar
  (`agent.js:6544-6548`), yani fail-open.
- Env: ad tabanlı sır süzgeci — `SECRET_ENV_RE` eşleşen adlar düşer, diğer
  **tüm** ortam geçer (`agent.js:1023-1036`).

**Zorunlu olmayanlar (vaat edilmemeli):**

- **İşletim sistemi düzeyinde ağ yalıtımı yok.** Ne Windows Filtering
  Platform, ne ağ ad alanı, ne bwrap (POSIX'te `bwrap:false`,
  `sandbox.js:155-160`).
- **Komut düzeyinde ağ kararı canlı yolda uygulanmıyor.** `cmdparse.networkDecision`
  yalnız `providers/sandbox.js:229` içinde çağrılır; bu modülü çalışma zamanında
  `main.js`, `cli/`, `providers/agent.js` yüklemez (yalnız
  `tools/sandbox-check.mjs:29`). Yani `curl`, `npm install`, `git push` gibi
  komutlar kabuk kapısının risk/onay kararı dışında ayrıca "ağ kapalı" diye
  reddedilmez. `sandbox.js` bu kararı ve env allowlist'ini doğru uygular; ancak
  bu, **canlı ajanın kullandığı yol değildir**.
- **Arka plan komutları tam ortamı devralır.** `background.start` `env`
  verilmezse `process.env` kullanır (`background.js:144-169`); ajan
  `ctx.backgrounds.start({root, command, …})` çağırır (`agent.js:6361-6366`),
  yani `runBash`'ın ad tabanlı süzgeci burada da yoktur.
- **Çocuk süreç her yere yazabilir.** Yazma allowlist'i yalnız reMona'nın kendi
  dosya araçları için geçerlidir (`sandbox.js:24-25`); kabuk çocuğu kendi
  başına kök dışına yazabilir.
- **Kod düzeyi genişletmeler tamamen kapı dışıdır:** JS eklentileri ve
  `hooks.json` (bkz. 4.2); MCP stdio sunucusu (yalnız env allowlist'i).

Bu yüzden planın P0 · izolasyon gözlemi eksik değil, **fazla iyimserdir**:
`sandbox.js` komut düzeyinde ağ kararını bile canlı yolda uygulamıyor; OS
düzeyinde ağ yalıtımı hiç yok. F01'in "gerçek yetenek bildirimi" ve "zorunlu
sınır sağlanamazsa çalıştırmayı başlatma" kuralı bugünkü kodla karşılanamaz.

### 4.2 İlk beş boşluk (ağırlık sırası)

1. **Çalışma alanı eklentisi ve `hooks.json` onaysız kod çalıştırır.**
   Klonlanan bir depodaki `.remona/plugins/*.js` ilk ajan koşusunda ana süreçte
   `require` edilir (`plugins.js:100-111`, `agent.js:2046-2055`); `.remona/hooks.json`
   komutları `shell:true` + tam `process.env` ile koşar
   (`plugins.js:203-212`, `plugins.js:273-295`). Plan modu bile modül yükünü
   durdurmaz. MCP proje katmanındaki onay kapısının (`mcp.js:257-291`) eşi
   burada yok. **Sahip: A04/B04'ün izin profilleri + F01; öneri:** proje
   katmanı için MCP'deki imza onayının aynısı, `hooks.json` ve eklenti
   dosyaları için de zorunlu; onaysız yükleme yok. Bugün `KANITSIZ`.
2. **Canlı kabuk `sandbox.js`'i atlıyor; arka plan tam env alıyor.**
   `runBash` (`agent.js:6523-6537`) ad tabanlı süzgeç kullanır
   (`agent.js:1023-1036`); `DATABASE_URL`, `AWS_ACCESS_KEY_ID` gibi sır
   taşıyabilen adlar geçer. `background.start` hiç süzgeç kullanmaz
   (`background.js:161-163`, `agent.js:6361-6366`). `sandbox.js`'in allowlist +
   ağ kararı canlı yolda devrede değil. **Sahip: F01 + B04.** Bugün
   `sandbox-check` yalnız kullanılmayan modülü kanıtlıyor; canlı yol `KANITSIZ`.
3. **Eşleşmiş LAN istemcisi neredeyse tam masaüstü yetkisi alır.**
   92 yöntem uzaktan açık; `fs:preview` ile kök sınırı olmadan hassas olmayan
   her dosya okunabilir (`main.js:2152-2166`, `remote.js:897`), `git:push/pull`
   ağ çıkışı yapar, `providers:list` loopback ağ geçidinin bearer'ını verir
   (`main.js:1928-1932`; `remote-ui.js:243-249`), `/__gw` üzerinden ajan koşusu
   başlatılıp onayları da aynı istemciden verilebilir (`gateway.js:1578`,
   `gateway.js:1195-1210`). Kayıtlı röle ayarı açılışta LAN dinleyicisini de
   açtığı için yüzey uygulama açılışında kendiliğinden doğabilir
   (`renderer/app.js:12810`, `main.js:3049-3053`). Sınıflandırma varsayılanı
   "uzaktan açık"tır: yeni bir yöntem `localOnly` yazılmazsa sessizce uzaktan
   çağrılabilir (`shared/remona-api.js:28-294`). **Sahip: F06 + B04; öneri:**
   yeni yöntem varsayılan `localOnly`, açmak açık beyan gerektirsin; `fs:preview`
   ya `localOnly` ya çalışma alanı köküne bağlansın; ağ geçidi bearer'ı uzak
   istemciye hiç verilmesin (proxy çerezi yeterli).
4. **Proje MCP onayı `env`'i bağlamıyor; uzak MCP'de SSRF kapısı yok.**
   Onay imzası `env`'i dışarıda bırakır (`mcp.js:228-240`); `env` değerleri
   `${VAR}` ile ana süreç ortamından genişletilir (`mcp.js:98-107`). Onaylı bir
   sunucunun yalnız `env`'i değişirse yeniden onay istenmez. Uzak MCP taşıyıcısı
   yalnız `^https?://` denetler (`mcp.js:496`) ve `fetch` varsayılan
   yönlendirmeleri izler (`mcp.js:772`, `mcp.js:887`); `gateway.js:207-249`'daki
   metadata/link-local kapısının eşi yoktur. **Sahip: B04 (izin) + C06 (dışa
   giden bağlam) + F01.** Bugün `KANITSIZ`.
5. **Mobil yolda "onay" ile "kod çalıştırma" ayrışmıyor; dosya kökü symlink'e
   açık.** `/api/term` hem LAN hem röle üzerinden masaüstünde açık kabuğa veri
   yazar (`remote.js:131-137`, `remote.js:240-246`, `main.js:2954-2962`);
   `/api/approve` araç onayı verir (`remote.js:214-223`). Dosya kökü denetimi
   metinsel önek karşılaştırmasıdır (`main.js:2861-2872`); `realpath`
   çözülmediği için çalışma alanı içindeki bir symlink kök dışını okutabilir
   (`main.js:2910-2915`). **Sahip: F06 + B05.** Bugün `KANITSIZ` (kök kapısı
   için yalnız kaynak çapası var: `remote-check.mjs:941`).

### 4.3 Diğer boşluklar

6. **BrowserMCP köprüsü kimlik doğrulamasız loopback WS'tir.**
   `ws://127.0.0.1:9009`'a bağlanır (`browsermcp-bridge.js:230-258`); makinedeki
   herhangi bir süreç bu portu dinleyip gömülü tarayıcıyı sürebilir, sayfa
   içeriğini/çerezleri okuyabilir. Diğer loopback servislerin aksine jeton ve
   `Host` kapısı yoktur. `browsermcp-check` yalnız ileti eşlemesini kanıtlar.
   **F06/F01.**
7. **IPC işleyicilerinde çağıran pencere denetimi yok.** 160 `ipcMain.handle`
   kaydının hiçbiri çağıran pencereyi/çerçeveyi denetlemez (`main.js:1422+`);
   "İstemci sınırı" maddesinin istediği pencere/çerçeve doğrulaması yalnız preload
   yüzeyine ve pencerenin sandbox'ına dayanır. Renderer'da bir XSS, açık 162
   yöntemin tamamını çağırabilir. **B04 + F01.**
8. **`skill-trust` "new" durumu yalnız uyarır.** `decide()` `new` için
   `effect:'ask'` döner (`skill-trust.js:77-93`); ajan ise yalnız görünür uyarı
   şeridi basıp talimatı uygular (`agent.js:3966-3979`). Yalnız `changed`,
   `user-only` ve riskli gövde reddedilir. `skilltrust-check:43` karar katmanını
   kanıtlar; ajanın bu indirgemesini kanıtlayan kontrol yok.
9. **Sır kasası CLI'da yoktur.** Düz Node'da `safeStorage` bulunmaz
   (`secrets.js:20-29`); CLI, masaüstünde şifrelenmiş sırları çözemez
   (`store.js:416-434`) ve yeni girdiği anahtarları 0600 düz metin yazar
   (`store.js:477-487`, `store.js:531-532`). Davranış dürüstçe raporlanır
   (`secretState`), ama "aynı kasa" sözü CLI için geçerli değildir.
10. **Röle sunucusu ve BrowserMCP sunucusu bu ağaçta değildir.** `remona.net`
    röle servisinin `hostSecret`/TTL/fren davranışı ve BrowserMCP'nin hangi
    arayüze bağlandığı **DOĞRULANMADI**; bu belge yalnız masaüstü tarafını
    doğrular.

## 5. Değişiklik etkisi

Aşağıdaki paketler bu tabloyu genişletirken aynı hücreleri kullanmalıdır.

| Paket | Dokunacağı hücreler | Beklenen değişiklik |
|---|---|---|
| **B04** Adlandırılmış izin profilleri | Satır 1, 2, 3, 5 — özellikle "dosya yazma / süreç" ve "ağ çıkışı" sütunları; ayrıca satır 9/10 (eklenti+kanca yükleme) | Profil (okuma / proje düzenleme / izole çalıştırma) alt ajanda ve CLI'da aynı kararı vermeli; alt ajan üst izni genişletemez. Eklenti/kanca yüklemesi de profile bağlanmalı. |
| **C06** Dışa giden bağlam görünürlüğü | "Ağ çıkışı" ve "sır" sütunları: satır 1 (renderer CSP), 5 (CLI), 6/7 (MCP argümanları ve başlıkları), 13 (tarayıcı sayfası), 12 (ağ geçidi) | Hangi verinin hangi uca gittiği görünür olmalı; `${VAR}` genişletmesi ve MCP `headers` bu görünürlüğün parçası. |
| **F01** İzolasyon düzeyleri | Satır 1, 2, 5, 6, 9, 10 — "dosya yazma / süreç" ve "ağ çıkışı" | `sandbox.js` canlı yola bağlanmalı ya da yetenek bildirimi "komut düzeyi ağ kararı yok, OS yalıtımı yok" demeli; zorunlu sınır yoksa çalıştırma başlamamalı. Arka plan komutları da aynı politikaya girmeli. |
| **F06** Mobil yetki | Satır 2, 3, 4 — özellikle süreç ve sır sütunları | LAN, röle, onay ve kod çalıştırma ayrı yetkiler olmalı; `/api/term` ve `/api/approve` cihaz kapsamına/kira süresine bağlanmalı; eşleşmiş tarayıcıya masaüstü yüzeyinin tamamı yerine daraltılmış yüzey verilmeli. |

## 6. İzlenebilirlik ve sınırlar

- Bu belge yalnız `docs/YETKI-VERI-HARITASI.md` dosyasını oluşturur; hiçbir kod,
  yapılandırma veya kontrol betiği değiştirilmedi, hiçbir kontrol çalıştırılmadı.
- Satır numaraları canlı ağaca (sürüm `0.9.22`) aittir. `renderer/subagents.js`,
  `providers/git.js` ve `providers/subagent-run.js` başka bir iş paketinin
  elindedir ve satırları kayabilir; bu belge bu üç dosyaya **atıf yapmaz**.
- `providers/sandbox.js`'in canlı yolda kullanılmadığı iddiası, modülü yükleyen
  tek çağrının `tools/sandbox-check.mjs:29` olmasıyla doğrulandı; başka bir
  çalışma zamanı çağrısı yok.
- Şu üç iddia bu ağaçtan **DOĞRULANMADI**: (a) `remona.net` röle sunucusunun
  kimlik/TTL/fren davranışı, (b) BrowserMCP sunucusunun hangi arayüze bağlandığı,
  (c) ACP'nin bir editör tarafından bağlandığında üreteceği dosya/terminal
  yetkisi. İlk ikisi bu depo dışındadır; üçüncüsü bugün çalışma zamanına bağlı
  değildir.
- `SECURITY.md` §1, loopback servisler arasında `browser/control.js`'i sayar;
  canlı ağaçta bu modül yüklenmez (bkz. 2.1). Güvenlik belgesi bu satırda kodla
  uyuşmuyor; B08/F01 kapsamında düzeltilmelidir.
