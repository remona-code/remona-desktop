# Adlandırılmış izin profilleri (B04)

Bu belge, `providers/perm-profiles.js` içindeki **tek kaynaklı** izin profili
sözleşmesini, alt ajan kırpmasını ve CLI ↔ arayüz denkliğini anlatır. Modlar
(`plan`, `ask`, `build`, `full`) **değişmedi**; profil onların üstünde yalnız
**daraltan** bir tavandır.

## 1. Sözleşme

Üç profil vardır. Sıra dar → geniştir: `read` < `edit` < `isolated`.

| Profil | Eylem | Yazma | Kabuk | Ağ | Sır | Mod tavanı | Onay |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `read` | salt okuma | **kapalı** (kapsam yok) | **kapalı** | yalnız okuma (`web_fetch`/`web_search`) | her zaman **ask** | `plan` | yalnız hassas |
| `edit` | proje düzenleme | çalışma alanı içinde **açık**; `..`, mutlak yol, sürücü yolu **kapalı** | **kapalı** | yalnız okuma | her zaman **ask** | `build` | yalnız hassas |
| `isolated` | yalıtılmış çalıştırma | çalışma alanı içinde **açık** (aynı kapsam) | **açık**, risk eşiği `LOW`; yıkıcı komut **deny**, tanınmayan/orta risk **ask** | açık | her zaman **ask** | `full` | risk eşikli |

Ek kurallar:

- **Yönetişim** eylemleri (`question`, `todo`, `finish`, `skill`, MCP kaynak
  listeleme/okuma) her profilde açıktır; hiçbiri dosya/kabuk değiştirmez.
- **Bilinmeyen eylem** `read` profilinde **deny**, `edit`/`isolated` profilinde
  **ask**'tir. Profil, tanımadığı bir aracı kendiliğinden açamaz.
- **Sır** (`secret` ailesi) hiçbir profilde sessizce açılmaz; `ask` döner.
  Mevcut hassas dosya kapısı (`.env`, anahtarlar) moddan bağımsız yürümeye
  devam eder.
- **Bilinmeyen/boş profil kimliği `read`'e düşer.** Karar fonksiyonuna profil
  verilmezse de `read` kabul edilir (fail-closed).

## 2. Genişletme yasağı (no-widening)

Etkin profil = **kesişim(üstün profili, istenen profil)**:

```
clampProfile(requested, parent):
  parent yok   → requested (üst düzey seçim)
  istek yok    → parent
  ikisi varsa  → rank'ı KÜÇÜK olan
  ikisi yoksa  → read
```

- `read` üstündeki bir alt ajan `edit` istese bile **`read`** alır.
- Bilinmeyen kimlik (`zzz`) asla yükseltmez; `read` olur.
- Profil, modu da yalnız **daraltır**: `read` + `full` → `plan`,
  `edit` + `full` → `build`, `isolated` + `full` → `full`.
- Canlı koşuda profil **hem modu daraltır hem araç kapısında zorlanır**: mod
  tavanı renderer/CLI koşu isteğinde, araç ailesi kararı `providers/agent.js`
  (`permProfiles.decide`) içinde uygulanır (B04b).

Kırpma dört yerde aynı fonksiyona gider:

1. **Ön plan alt ajan**: `providers/subagent-run.js` `childRequestFor` ana
   isteği spread eder; `perm_profile` çocuğa **aynen** geçer, istek alanı
   okunmadığı için genişleyemez.
2. **Arka plan alt ajan**: `renderer/app.js` `childRunIdentity` +
   `parentPermProfileOf` istek gövdesine `perm_parent_profile` koyar;
   `agent.js` `clampProfile(istenen, üst)` ile kesiştirir.
3. **Arka plan alt ajan (kart yolu)**: `renderer/subagents.js`
   `window.remona.permProfile('clamp', …)` çağırır; IPC yoksa `read` + `plan`
   (fail-closed).
4. **Araç kırpması**: `providers/subagent-catalog.js`
   `clampPermissionProfile` aynı `permProfiles.clampProfile`'ı çağırır.

## 3. Tek karar, iki yüzey

`providers/perm-profiles.js` içindeki `decide` ve `clamp` **tek** karar
fonksiyonlarıdır:

| Yüzey | Giriş | Çağrı |
| --- | --- | --- |
| Masaüstü | `main.js` → `permprofile` IPC (`state`/`set`/`decide`/`clamp`) | `ipcDecide` / `ipcClamp` |
| CLI | `--profile read\|edit\|isolated` | `cli/runtime.js` → `decideProfile` / `clampRunProfile` |
| Alt ajan | ön plan devri + arka plan kartı | aynı `clamp` |

CLI bayrağı `cli/index.js` içinde erken doğrulanır; `--profile` **verilmezse
profil ekseni kapalıdır** (mevcut mod davranışı korunur). Verilirse koşu
isteği `perm_profile` taşır ve mod profil tavanına indirilir (`--profile read
--mode full` → `plan`).

`tools/permprofiles-check.mjs` aynı (profil, eylem, kaynak, mod) dörtlülerini
iki kod yolundan çağırır ve `effect` + `reason` + `profile` alanlarının
**birebir** aynı olduğunu kanıtlar.

## 4. Ret ve onay gerekçeleri

Her `deny`/`ask` yükü profil kimliğini ve gerekçeyi taşır:

- `profil: read — yazma kapalı`
- `profil: edit — kabuk kapalı`
- `profil: edit — çalışma alanı dışına yazma kapalı`
- `profil: isolated — kabuk riski: medium (npm install salt-okunur değil)`
- `profil: isolated — yıkıcı kabuk komutu reddedildi (…)`
- `profil: read — sır erişimi onay ister`
- `profil: read — profil dışı eylem`
- Mod kaynaklıysa yine profil öneki korunur: `profil: isolated — mod: plan — bu eylem kapalı`

`deny` → `ok:false`; `ask` → `ok:true` (onayla ilerleyebilir) ama `reason`
doludur. Arayüz metinleri `docs/I18N.md` akışından geçer; İngilizce karşılıkları
`shared/locales/en--dynamic.js` içindedir.

## 5. Dürüst sınırlar

- **OS düzeyinde yalıtım yoktur.** `isolated` profili komut sınıflandırması +
  risk eşiği + çalışma alanı yazma kapsamı verir; ağ ad alanı, bwrap/AppContainer
  veya dosya sistemi hapsi **vaat etmez** (bkz. `docs/YETKI-VERI-HARITASI.md`
  §4.1, F01).
- **Canlı koşu kapısı profili ZORLAR (B04b).** `providers/agent.js` araç çağrısı
  hazırlığında yazma/kabuk/ağ aileleri için `permProfiles.decide()` çağırır;
  `deny` aracın hiç koşmaması demektir ve sonuç `profil: <id> — …` gerekçesini
  taşır. Profil istenmemişse kapı kapalıdır (mod davranışı aynı). `ask`
  kararları mevcut mod/onay kapılarına bırakılır. `read` profili `plan` moduna
  iner ve **kabuğu da reddeder** (profil sözleşmesi `read`: shell deny); plan
  modunun salt-okunur kabuk istisnası yalnız profil seçilmemiş koşularda
  geçerlidir.
- **Alt ajan kesişimi `perm_parent_profile` ile yapılır.** Arka plan çocuk
  koşuları (`renderer/app.js` → `childRunIdentity`) `task_id/root_run_id/
  parent_run_id/attempt` + `perm_parent_profile` taşır; `agent.js` istenen
  profili üstünkiyle kesiştirir (`clampProfile`), çocuk asla genişletemez.
  Ön plan çocukları isteği yayarak devralır (genişletme yapısal olarak
  imkânsız). **Kalan sınır:** doğrudan `/v1/agent/run` çağırıp
  `perm_parent_profile` göndermeyen haricî istemci üst profille çapraz
  denetlenemez; bu yüzey F01/C06 kapsamındadır.
- **Eklenti/kanca yüklemesi profile bağlanmadı.** A06 §5 bunu B04'e yazmıştı;
  `plugins.js`/`hooks.json` yüklemesi bu paketin dosya sahipliğinde değildir.
  Açık iş olarak kalır (bkz. `docs/YETKI-VERI-HARITASI.md` §4.2).

## 6. Denetim

```bash
node tools/permprofiles-check.mjs
```

Kapsam: profil matrisi (3 × 5), yazma kapsamı, kabuk eşiği, bilinmeyen profil →
`read`, mod kesişimi, ön plan/arka plan no-widening, IPC ↔ CLI denkliği (45
üçlü + 15 kırpma) ve ret gerekçesi. Ağ/Electron/gerçek sağlayıcı kullanmaz.
