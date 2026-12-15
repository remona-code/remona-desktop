# Sağlayıcı uyumluluğu (C12)

Üç bağlantı türünde — **yerel model**, **kendi anahtarım**, **reMona hesabı** —
beş yeteneğin desteği görünür: **akış · araç · iptal · görsel · kota**. Destek
durumu dört değerlidir:

| Durum | Anlam | İstek |
|---|---|---|
| `full` | Yetenek var | Geçer |
| `partial` | Yetenek var ama sınırlı (kayıt/model/protokol daraltır) | Geçer; sınır görünür |
| `none` | Yetenek YOK | **Reddedilir** (`capability_missing`) |
| `unknown` | Uç/kayıt bildirmiyor | **Reddedilir** — açık `best_effort:true` onayı olmadan |

"Bilmiyorum" asla "var" sayılmaz; `none` ve `unknown` sessizce başka bir
sağlayıcıya ya da modele **düşülmez**. Kota desteği bir isteğin ön koşulu
değildir; yokluğu görünürlükte kalır ve **sıfır sayılmaz**.

## Matris — 3 bağlantı türü × 5 yetenek

| Tür | Akış | Araç | İptal | Görsel | Kota |
|---|---|---|---|---|---|
| Yerel model | `full` | `full` | `full` | `partial` | **`none`** |
| Kendi anahtarı | `full` | `full` | `full` | `partial` | `partial` |
| reMona hesabı | `full` | `full` | `full` | `full` | `full` |

Gerekçeler (kaynak: `providers/provider-compat.js` → `matrix()`):

- **Yerel model** — Akış SSE ile birebir aktarılır; araç döngüsü istemcide
  koşar (`toolCall:false` ise kapanır); istemci abort'u üst soketi kapatır.
  Görsel kayıt varsayılanı açar, model `vision:false` derse kapanır. **Kota
  feed'i yoktur**: yerel uç kullanım/kota penceresi bildirmez; bu "sıfır
  kullanım" değil, "feed yok" olarak gösterilir.
- **Kendi anahtarı** — Akış/araç/iptal protokolde tanımlıdır; görsel uç
  metasına/görsel kaydına bağlıdır. Kota penceresi yoktur; yalnız yanıt
  `usage` alanı taşırsa kullanım görünür (`partial`).
- **reMona hesabı** — Mağaza `/v1/models` model başına `toolCall`/`vision`
  metası yayınlar; kullanım pencereleri `/v1/account` üzerinden görünür.

## Tel protokolleri ve bilinen sınırlar

| Protokol | Akış | Araç | İptal | Görsel | Kota |
|---|---|---|---|---|---|
| `openai-chat` (Chat Completions) | `full` | `full` | `full` | `full` | `partial` |
| `anthropic-messages` (Messages) | `full` | `partial` | `full` | `partial` | `partial` |
| `responses` (OpenAI Responses) | `full` | `full` | `full` | **`none`** | `partial` |

- **`openai-chat`** — `tools`/`tool_calls`, `image_url`, SSE birebir akar.
  `usage` yalnız uç gönderirse görünür; standart kota penceresi yoktur.
- **`anthropic-messages`** — `tool_use`/`tool_result` çevrilir, ancak **sohbet
  geçidi istek gövdesindeki `tools` alanını Messages gövdesine çevirmez**
  (`providers/anthropic.js` notu): coder döngüsü kendi isteğini kurar. Bu
  yüzden sohbet yolunda araç isteği `partial` sayılmaz, **tam destek istenir
  ve yoksa reddedilir**. Görselde yalnız base64 `data:` URL çevrilir; uzak
  `http(s)` görsel URL'si sessizce düşer (`partial`).
- **`responses`** — `function_call`/`function_call_output` çevrilir. Uygulama
  adaptörü **görsel parçası taşımaz** (`zen` hattı): görsel isteği `none`
  durumundadır ve reddedilir — sessizce metin-only gönderilmez.

Protokol tavanı yalnız **daraltır**: kayıt/model `full` dese bile adapter'ın
taşıyamadığı yetenek `full` görünmez.

## Kayıt sırası (tek karar noktası)

`providers/provider-compat.js` sırayla bakar; ilk tanımlı olan kazanır, model
kaydı yalnız daraltabilir:

1. `provider.compat` / `provider.capabilities` açık bildirimi (boolean ya da
   `full | partial | none | unknown`),
2. bağlantı türü varsayılanı (`preset` / `platform` / `kind`),
3. model kaydı: `toolCall`, `vision`, `mset.inputs.image`, `protocol`,
4. hiçbiri yoksa `unknown`.

Katalog ön ayarları (`providers/catalog.js`) aynı beyanı `compat` alanında
taşır; `/v1/providers` yanıtı her bağlantı için `compat.cells` (beş yeteneğin
durumu + gerekçesi) ve `compat.quotaFeed` (`account | usage | none |
unknown`) alanlarını döndürür.

## Çalışma zamanı kapısı

Geçit (`providers/gateway.js`) isteği **uca göndermeden önce** doğrular:

- sohbet proxy'si (`/v1/p/<id>/v1/chat/completions`),
- yerel sohbet arama döngüsü (`localSearch:true`),
- coder koşusu (`/v1/p/<id>/v1/agent/run`; araç/akış/iptal zorunlu).

Gerekli yetenekler istek gövdesinden türetilir (`stream` → akış + iptal,
`tools`/`tool_choice`, `messages[].content` içindeki `image_url`/`image`
parçaları, `body.images`, görsel ekler). Destek yoksa yanıt:

```json
{
  "error": {
    "message": "İstek reddedildi — desteklenmiyor: görsel (none) — … — sessiz sağlayıcı/model geçişi yapılmadı",
    "code": "capability_missing",
    "reason": "…",
    "provider_id": "p_…",
    "model": "…",
    "missing": ["vision"],
    "unknown": [],
    "degraded": [],
    "hint": "destekleyen bir sağlayıcı/model seçin — otomatik geçiş yapılmaz"
  }
}
```

`unknown` durumunda ret aynıdır; gövdeye `best_effort: true` (ya da
`allow_unknown_capability: true`) eklenirse istek geçer ve `unknown` alanı
yanıtta görünür kalır. `partial` ret değildir; sınır yalnız görünürlükte
raporlanır. Ret yolunda **hiçbir sağlayıcıya istek gitmez**; geçit başka
sağlayıcı/model denemez. `providers/agent.js`, `providers/outbound.js` ve
politika katmanı değişmez.

## Görünürlük yüzeyleri

- **`/v1/providers`** — her kayıt için `compat` (tür, protokol, beş hücre,
  kota feed'i). Kota feed'i yoksa `quotaFeed:'none'` ve `quota.status:'none'`
  yazılır; sayısal sıfır üretilmez.
- **CLI** — `remona providercompat [bağlantı] [--json]`: 3×5 matrisi, her
  hücrenin gerekçesini ve kayıtlı bağlantıların daraltılmış satırını yazar.
- **Denetim** — `node tools/providercompat-check.mjs` (NIGHTLY; owner
  Platform). Üç protokolde akış/araç, iptal, görsel geçiş/ret, kota feed'i,
  bilinmeyen fail-closed ve **ret anında uca/başka sağlayıcıya sıfır istek**
  kanıtlanır.

## Sınırlar

- Canlı OAuth girişi ve gerçek sağlayıcı bu denetimde yoktur: sahte uçlar
  yalnız `127.0.0.1` üzerinde koşar.
- Mesaj geçmişindeki görseller `body.images` dışında yalnız içerik parçası
  biçimlerinde tanınır; tanınmayan özel biçim bu kapıdan "görsel yok" diye
  geçmez, çağıran protokolünde kurmalıdır.
- Kota feed'inin **varlığı** raporlanır; pencerelerin matematiği mağazada ve
  `providers/quota.js`'tedir. Bu modül kota tüketmez, yalnız görünürlük verir.
