# Başlangıç yolları (B09)

İlk açılış ve sağlayıcı kurulumu üç AÇIK yol sunar. Üçü de aynı örnek göreve
(kupon sepeti toplamı) çıkar; hiçbir yol kullanıcıyı hesap duvarında bırakmaz
ve hiçbir yol sessizce başka bir sağlayıcıya düşmez.

| Yol | Ne ister | Hesap? | Anahtar? |
|---|---|---:|---:|
| **Yerel model** | Bu makinedeki OpenAI uyumlu `/v1` ucu (Ollama, LM Studio, llama.cpp) | Hayır | Hayır |
| **Kendi anahtarım** | Adres + API anahtarı (anahtar OS kasasına yazılır) | Hayır | Evet |
| **reMona hesabı** | Tarayıcıda OAuth onayı (jeton ana süreçte kalır) | Evet | Hayır |

## Tek çözümleme noktası

Karar `providers/catalog.js` → `resolveStartPath(choice)` içinde verilir.
Arayüz (ilk açılış + Ayarlar) bu fonksiyonu ana süreçteki
`providers:catalog` IPC'si üzerinden, komut satırı ise doğrudan çağırır.
Onboarding ve Ayarlar `renderer/providers.js` → `startPath()` üzerinden aynı
kaydı üretir.

Girdi:

```js
resolveStartPath({
  path: 'local' | 'own-key' | 'account',
  baseUrl, apiKey, model,
  account: { connected, token },   // yalnız hesap yolu
  existingProviderId,              // varsa mevcut ana sağlayıcı kaydı
})
```

Çıktı:

```js
{ ok, path, accountRequired, reason, reasonCode,
  provider: { preset, name, baseUrl, kind, auth, apiKey, ... } | null,
  existingProviderId, model }
```

### Kurallar

- **Yerel**: adres varsayılan `http://127.0.0.1:11434/v1`; yalnız loopback
  (`127.0.0.1`, `localhost`, `::1`) kabul edilir. `auth: 'none'`, anahtar
  boştur. Loopback olmayan adres `not_loopback` ile reddedilir; "yerel" sözü
  ağdaki başka bir sunucuya kaymaz.
- **Kendi anahtarı**: adres `http(s)://` olmalı; anahtar boş olamaz. Düz
  `http` yalnız loopback'e kabul edilir (uzak düz http `plain_http` ile
  reddedilir). Anahtar `providers/store.js` + `providers/secrets.js`
  kasasından geçer; `providers.json`'a düz metin yazılmaz
  (kasa yoksa 0600 düz metin geri dönüşü — B08'deki mevcut davranış).
- **reMona hesabı**: OAuth jetonu (veya kilitli oturum) yoksa sonuç
  `ok:false`, `reasonCode:'login_required'`, `reason:'giriş gerekli — …'`
  olur ve `provider:null` döner. Yerel ya da anahtarlı yola **düşülmez**.
  Ana süreç, jeton durumunu renderer'dan değil kendi sağlayıcı deposundan
  okur; arayüz "bağlı" diyerek kapıyı açamaz.

## Örnek görev

Üç yolun sonunda `renderer/app.js` → `finishOnboard(START_SAMPLE_TASK)` çalışır
ve besteciye kıyaslama demetindeki kupon görevi bırakılır
(`tools/agent-eval/baseline/tasks/coupon-cart-total/start/`). Yerel yolda
sağlayıcı kaydı `providers:create` ile oluşur, model listesi `/v1/models`'tan
çekilir; model çekilemezse kayıt yine hazırdır.

## Yüzeyler

- **İlk açılış**: sihirbazın üçüncü sayfasında üç yol kartı. Yerel seçilince
  hiçbir hesap/giriş satırı görünmez; hesap düğmesi yalnız hesap ayrıntısına
  taşınır. Kartlar native düğmedir (Tab/Enter), ok tuşları odağı taşır,
  `aria-pressed` durumu ve görünür odak korunur.
- **Ayarlar → Model ayarları**: yerel ve hesap kartları aynı `startPath()`
  çözümlemesini kullanır.
- **CLI**: `remona provider add local|own-key|account` aynı
  `resolveStartPath`'i çağırır. `provider add account` jetonsuzken
  "giriş gerekli" yazar ve `remona login` önerir.

## Kapı

```bash
node tools/startpaths-check.mjs
```

Kapı çevrimdışıdır (Electron yok, canlı sağlayıcı yok, ağ yok) ve şunları
ölçer: kaynak sözleşmesi + i18n anahtarları + klavye yolu; yerel/anahtarlı/
hesap çözümlemeleri; kasanın düz metin yazmadığı; sahte OpenAI ucuna karşı
GERÇEK `runLocalAgent` döngüsüyle kupon görevinin tamamlanması ve B06 sonuç
kartı verisinin oluşması; CLI paritesi.

`check:startpaths` kaydı (bu pakette `package.json` düzenlenmez):

```json
"check:startpaths": "node tools/startpaths-check.mjs"
```

CI kademesi önerisi: `fast`, sahip `Deneyim`, `critical:false`. Ölçülen süre
yaklaşık 10–20 sn (iki kısa CLI süreci + sahte uçlu ajan koşusu).

## Canlı doğrulama boşluğu

- **reMona hesabı yolunun OAuth girişi bu kapıda CANLI DOĞRULANMADI.** Tarayıcı
  onayı ve `providers/oauth.js` jeton değişimi gerçek ağ gerektirir; kapı
  yalnız "jetonsuz → giriş gerekli" ve "bağlı jeton → çözülür" sözleşmesini
  sınar. Canlı giriş ayrı bir live check ile doğrulanmalıdır.
- **Gerçek yerel model** (Ollama/LM Studio) bu kapıda koşmaz; kapı loopback'te
  sahte bir OpenAI ucu kullanır. Yerel sunucunun kendisi kullanıcı ortamına
  bağlıdır.
- B06 kart modeli gerçek `done.reason:'finished'` değerini `done`/`completed`
  listesinde saymadığı için kart durumu `partial` çıkar; test kanıtı ve
  dosya verisi doğrudur. Bu, B06 karar eşlemesine ait ayrı bir bulgudur.
