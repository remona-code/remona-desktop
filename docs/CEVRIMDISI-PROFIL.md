# Çevrimdışı çalışma profili (D09)

Bu belge D09'un sözleşmesini yazar: profil açıkken uygulamanın hangi ağ
çağrılarını yaptığını, hangilerini reddettiğini, neyi **kanıtladığını** ve
neyi **kanıtlamadığını** tanımlar.

Kabul (plan §11 D09): **"Sistem düzeyinde desteklenen ortamda örnek görev
boyunca haricî trafik sıfırdır. Desteksiz modun sınırı açıkça yazılır."**

## 1. Profil semantiği

Tek karar noktası `providers/offline-mode.js`tir (saf, bağımlılıksız; yalnız
Node yerleşikleri). Profil:

```json
{ "enabled": true, "allowLoopback": true }
```

| Alan | Anlam | Varsayılan |
|---|---|---|
| `enabled` | Profil yürürlükte mi? Yalnız açık `true` açar. | `false` |
| `allowLoopback` | Loopback uçları serbest mi? | `true` |

Profil iki yoldan açılır:

1. **Uygulama düzeyi anahtar:** `REMONA_OFFLINE=1` (CLI dâhil her süreçte
   okunur). `REMONA_OFFLINE=0` kapatır. `REMONA_OFFLINE_ALLOW_LOOPBACK=0`
   loopback'i de kapatır (daha sıkı mod).
2. **Enjeksiyon (gömme/test):** ağ geçidine `offlineProfile`, ajan döngüsüne
   `offline` seçeneği verilir. Nesne, mantıksal değer ya da getter olabilir.

Bozuk profil **güvenli tarafa** düşer: nesne olmayan ya da `enabled` alanı
mantıksal olmayan bir yapılandırma profili AÇIK sayar; yazım hatası sessizce
"her şey serbest"e dönmez. Profil kapalıyken (varsayılan) davranış bugünküyle
aynıdır.

## 2. Loopback kuralı

Profil açıkken **yalnız** şu uçlar kabul edilir:

- `127.0.0.0/8` (ör. `127.0.0.1`, `127.9.8.7`)
- `localhost`
- `::1` / `0:0:0:0:0:0:0:1`
- IPv4-eşlemli `::ffff:127.x.y.z`

Bunun dışındaki her uç — alan adı, haricî IP, `0.0.0.0`, `metadata.google.internal`
— `external_endpoint` ile reddedilir. **Karar DNS'e bırakılmaz:** `127.0.0.1.example.com`
gibi loopback'e çözünen bir ad haricî sayılır; `localhost.` (kök noktalı) da
loopback sayılmaz. `allowLoopback:false` iken loopback de `loopback_not_allowed`
ile reddedilir. Geçersiz adres/protokol `invalid_endpoint`tir.

Ret **çağrıdan önce** verilir: gövde okunmaz, DNS çözümlemesi yapılmaz, soket
açılmaz, sağlayıcıya tek bayt gitmez. Reddin kodu `offline_refused`, nedeni
`reason` alanındadır; hiçbir istek denenmediği yanıtta da yazılır.

## 3. Zorlama noktaları

| Yer | Ne yapılır |
|---|---|
| `providers/gateway.js` → `proxy` | Sohbet/araç isteği haricî uca gitmeden 403 `offline_refused` |
| `providers/gateway.js` → `fetchModelsNow` | Model listesi (ve bağlantı sınaması) ağ çağrısı yapmadan `ok:false` |
| `providers/gateway.js` → `testModel`, `visionBridgeCall` | Tek model sınaması ve görüntü köprüsü aynı uç kapısından geçer |
| `providers/gateway.js` → `runLocalAgentRequest`, `runLocalChatRequest` | SSE başlığı/defter açılmadan uç reddi; profile ajan döngüsüne geçirilir |
| `providers/agent.js` → `runLocalAgent` | Sağlayıcı ucu loopback değilse koşu başlamadan `offline_refusal` |
| `providers/agent.js` → `runLocalChatSearch` | Sohbet araması model çağrısından önce aynı uç kapısı |
| `providers/agent.js` → `executeTool` ve araç döngüsü | Ağ araçları onay kartı açmadan `network_tool_blocked` döner |

Profil, C06 (dışa aktarım politikası) ve C12 (yetenek matrisi) kararlarının
**yerine geçmez**; yalnız daha sıkı bir ek katmandır. Sağlayıcı allowlist'i
veya yetenek reddi offline modda da aynen yürür (`tools/offlinecheck.mjs`
senaryo f).

## 4. Engellenen araçlar

`network_tool_blocked` ile reddedilenler:

`web_search`, `web_fetch`, `browser`, `computer`, `generate_image`,
`video_project`, `video_storyboard`, `video_still`, `video_render`,
`design_ref`, `mcp_tools`, `list_mcp_resources`, `read_mcp_resource` ve
`mcp__*` ad alanındaki **tüm** MCP araçları.

Ret normal bir araç sonucudur (`is_error:true`) ve gerekçeyi taşır; model
yerel araçlarla devam edebilir ya da `finish` ile durur. Ağ istemcisi
başlatılmaz: casus sayaçlarında `fetch`/`http.request`/`net.connect` artışı
olmaz.

`bash`/`shell` bilerek engellenmez: yerel test ve doğrulama işleri için
gereklidir. Bu aracın alt süreçleri uygulamanın HTTP kapısından geçmez —
sınırı §6 yazar.

## 5. Yetenek bildirimi (`capabilities()`)

`providers/offline-mode.js → capabilities()` iki listeyi açıkça döndürür:

**Uygulanan (app düzeyi):**

- `provider_endpoint` — model/çağrı/model listesi/test/görüntü köprüsü uçları
  yalnız loopback.
- `network_tools` — yukarıdaki ağ araçları yürütülmez.
- `mcp_tools` — `mcp__*` adları yürütülmez.

**Uygulanmayan (dürüst sınır):**

- `os_firewall` — uygulama işletim sistemi güvenlik duvarı kurmaz.
- `dns_isolation` — sistem çözümleyicisi değiştirilmez.
- `subprocess_network` — `bash`, eklenti araçları, MCP sunucuları ve yerel
  doğrulayıcılar kendi ağ çağrılarını yapabilir.
- `loopback_provider_uplink` — 127.0.0.1'deki yerel model/proxy süreci kendi
  yukarı akışından haricî trafik üretebilir.
- `native_provider_search` — sağlayıcının yerleşik web araması ayrıca
  yalıtılmalıdır.

## 6. Desteksiz modun sınırı — "sistem düzeyinde desteklenen ortam"

Bu profilin kanıtladığı şey **uygulama kaynaklı** trafiktir: uygulamanın
kendi model çağrıları, model listesi, görüntü köprüsü ve araçları. Örnek
görevde bu yolların tamamı loopback'te kalır; haricî çağrı casuslarda sıfırdır.

Aşağıdaki durumlarda **sıfır haricî trafik vaat edilemez** ve profil bunu
gizlemez:

1. `bash`/`shell` alt süreçleri (ör. `curl`, `npm install`, test koşucusu).
2. Eklenti araçları ve MCP sunucuları (opak kod; kendi ağ yuvalarını açabilir).
3. Loopback'teki sağlayıcı sürecinin kendi yukarı akışı (yerel proxy/model
   sunucusu haricî bir hizmete bağlanabilir).
4. Sağlayıcının yerleşik web araması (istek loopback'teki uca gider; uç
   kendi aramasını haricî ağda yapabilir).
5. İşletim sisteminin diğer süreçleri ve arka plan güncellemeleri.

Bu yüzden "sistem düzeyinde desteklenen ortam" bir **dağıtım ön koşuludur**:
işletim sistemi güvenlik duvarı (ör. Windows Defender Firewall giden kuralı,
macOS PF, Linux nftables) ve gerekiyorsa DNS yalıtımı ayrıca açılmalıdır.
Profil, uygulama düzeyinde kanıtlanmış sıfır trafiği bu ortamda garanti eder;
tek başına işletim sistemi yalıtımının yerine geçmez.

## 7. Test kanıtı

`node tools/offlinecheck.mjs` (çevrimdışı; yalnız loopback sahte uçlar):

```
=== offline-check === 63/63 geçti
```

Casuslar süreç içinde sarılır: `net.connect`, `net.createConnection`,
`http.request`, `http.get`, `https.request`, `https.get`, `dns.lookup`,
`dns.promises.lookup`, `fetch`. Her hedef `loopback` / `external` / `fake` /
`unknown` olarak sınıflanır.

| Senaryo | Karar | Haricî casus |
|---|---|---|
| a) çevrimdışı + loopback sağlayıcı | örnek görev tamam · loopback izinli | **0** |
| a2) ağ geçidi proxy + loopback | HTTP 200 · izinli | **0** |
| b) haricî uç (ajan) | `external_endpoint` · çağrı yok | **0** |
| b2/b3) haricî uç (geçit + model listesi) | `offline_refused` · çağrı yok | **0** |
| c) `web_search` · `browser` · `web_fetch` | `network_tool_blocked` · yürütülmedi | **0** |
| d) profil kapalı | normal yol · haricî sahte uç sınırda izinli | **0** (istek denenmedi; gerçek ağ yok) |
| e) `capabilities()` | uygulanan 3 · uygulanmayan 5 (OS düzeyi) | **0** |
| f) C06 + C12 yan yana | C06 `outbound_refusal` · C12 `capability_missing` | **0** |

Senaryo a'da casus dökümü (örnek): `loopback=3, external=0, fake=0,
unknown=0, total=3`; iki model turu tek keep-alive TCP bağlantısı kullanır.
Loopback çağrıları ayrı sayılır; "sıfır" yalnız haricî içindir.

Testin sınırı: sahte uçlar 127.0.0.1'de yaşar, haricî ağ, canlı sağlayıcı ve
Electron yoktur. Casuslar uygulama sürecinin çağrılarını görür; işletim
sistemi düzeyinde paket yakalama yapmaz. Bu yüzden §6'daki maddeler test
kapsamı dışındadır ve açıkça yazılmıştır.
