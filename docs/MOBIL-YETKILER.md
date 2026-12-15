# F06 · Mobil yetkileri daralt

Plan satırı: F06 "Mobil yetkileri daralt" — "Süreli cihaz eşleştirmesi, okuma
profili ve iptal akışı çalışır. Eski cihaz yeni görevi göremez."
(REMONA-PLAN.md §11 F06)

> **Kapsam:** LAN mobil köprüsü (`providers/remote.js`) ve mevcut ayar paneli.
> Yeni preload yöntemi eklenmedi; yüzey **164** kaldı. Relay/telefon sayfası
> aynı jeton kapısını kullanır.

## 1. Eşleştirme artık süreli

Eskiden QR'daki tek jeton hem eşleştirme hem oturumdu ve süresizdi. Şimdi iki
aşama var:

| Aşama | Jeton | Ömür | Ne yapar |
|---|---|---|---|
| Eşleştirme | QR'daki `#t=` | **10 dk** (`PAIRING_TTL_MS`) | Yalnız `/__auth` ile cihaz jetonu alır |
| Cihaz oturumu | `/__auth` yanıtı + HttpOnly çerez | **12 saat** (`DEVICE_TTL_MS`), mutlak | API/köprü çağrılarını taşır |

- `/__auth` QR jetonunu cihaz jetonuna çevirir; cihaz jetonu yanıtta döner ve
  `remona_remote` HttpOnly + SameSite=Strict çerezine yazılır.
- Cihaz jetonu yeniden yetkilendirilse bile **bitiş uzamaz**; 12 saat sonunda
  403 alır ve yeniden eşleştirme gerekir.
- Eşleştirme penceresi kapanınca QR jetonu API'ye yetmez; yeni cihaz için
  masaüstünde **QR'ı yenile** gerekir.

## 2. İki profil

`/__auth` isteğinde `X-Remote-Profile: read` (ya da `?profile=read`) verilirse
cihaz **okuma** profiline düşer; verilmezse `full`.

| Yol | `full` | `read` |
|---|---|---|
| `GET /api/state`, `/api/files`, `/api/search`, `/api/term` | açık | **açık** |
| `GET /api/events` (SSE) | açık | **açık** |
| `POST /api/send · stop · new · open · config · approve …` | açık | **403** |
| `/__ipc` (masaüstü köprüsü) | açık | **403 — kanal kapalı** |
| `/__events` (masaüstü olay akışı) | açık | **403** |
| `/__gw/…` (sağlayıcı ağ geçidi) | açık | **403** |
| `/` (LAN) | masaüstü arayüzü | **kompakt okuma sayfası** |

Okuma profili LAN'da tam masaüstü arayüzünü **almaz**: `/__auth` sonrası
`/phone` sayfasına yönlenir. Köprü kanal kanal denetlenmek yerine tamamen
kapatılır; böylece yeni bir IPC yöntemi eklendiğinde okuma profiline sessizce
açılmaz. Okuma profili tam transkripti görebilir; bu "yazamaz" demektir.
`publicState()` bilinen sır desenlerini `[MASKED]` ile kapatır (bkz.
`docs/TELEFONDAN-KANIT.md` §1.1) ama bu bir DLP filtresi değildir.

Okuma bağlantısı: masaüstü durumu `readUrl` alanını taşır
(`http://<lan>:<port>/?profile=read#t=<jeton>`). Tam bağlantıya `?profile=read`
eklemek de yeterlidir; panelde ayrı düğme yoktur.

## 3. İptal akışı

Masaüstü **Ayarlar → Mobil → bağlı cihazlar** listesinde her cihaz için
`İptal` düğmesi vardır. `remoteRefresh(deviceId)` çağrısı `remote.revoke(id)`
yapar:

1. Cihaz jetonu ve kaydı silinir; açık SSE bağlantısı kapanır.
2. QR jetonu döner; iptal edilen cihaz eski QR ile yeniden eşleşemez.
3. **Diğer cihazların oturumları korunur** (onların jetonları silinmez).
4. Durum listesinden cihaz düşer; `rev` artar.

`QR'ı yenile` (argümansız `remoteRefresh`) ise tüm cihazları ve QR'ı kapatır:
eski her telefon yeni görevi göremez. `Durdur` sunucuyu ve tüm oturumları
kapatır.

## 4. Cihaz listesi

`remote.status().devices` her cihaz için:

- `id`: `dev-<12 hex>` (iptal için; jeton değil)
- `ip`, `agent` (UA kırpık), `profile` (`full`/`read`)
- `pairedAt`, `expiresAt` (eşleşmemiş ham kayıtta 0)
- `firstSeen`, `lastSeen`, `requests`, `sends`, `live`

Jetonlar durum yükünde **hiç görünmez**. Panel profili (`tam`/`okuma`), son
görülme/sayaçları ve bitiş saatini gösterir.

## 5. Denetim

`check:remote` (nightly) F06 bölümü:

- okuma profili cihaz jetonu alır; `/api/state` 200, `/api/send` 403,
  `/__ipc` 403, `/__gw` 403, `/__events` 403;
- okuma profili LAN `/` isteği kompakt sayfa alır;
- iptal edilen cihaz 403; diğer cihaz 200; eski QR `/__auth` 403;
- sahte saatle eşleştirme TTL'i ve cihaz TTL'i (yeniden yetkilendirme ömrü
  uzatmaz) sınanır.

Mevcut jeton/çerez/komut/SSE/sayfa testleriyle birlikte toplam **208**
denetim korunur.

## 6. Dürüst sınırlar

- Okuma profili **tam durumu** okur (sohbet metni, dosya yolu, terminal
  çıktısı). Gizleme/redaksiyon B08'in ayrı işidir; bu profil yalnız yazmayı
  kapatır.
- Cihaz jetonu tarayıcı belleğinde/çerezde durur; LAN'da aynı kökene XSS
  olursa çalınabilir. Köken kapısı, HttpOnly çerez ve sabit zamanlı
  karşılaştırma korunur; bu bir uç nokta güvenlik ürünü değildir.
- Eşleştirme jetonu QR'da görünür; 10 dk içinde ele geçerse yeni cihaz
  eşleşebilir. Bu yüzden QR'ı paylaşmayın; şüphede **QR'ı yenile**.
- F06 yalnız cihaz yetkisini daraltır; D16 ürün kapsam kararı değildir ve
  E–H kapılarını açmaz.
