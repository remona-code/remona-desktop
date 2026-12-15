# Görev kaydı — kalıcı kimlik, tekrar ve adım sırası (B01)

Bu belge `providers/run-events.js` içindeki koşu defterinin **şema v2** kimlik
zincirini, tekrarlı teslim kuralını ve masaüstü/CLI okuma yüzeyini tanımlar.
A08 durum makinesi (`shared/task-state.js`) bu işin kapsamı DIŞINDADIR: burada
yapılan tek şey, defter satırlarına kalıcı görev kimliği eklemek ve aynı
defteri iki yüzeyin aynı biçimde okumasını sağlamaktır.

## 1. Satır biçimi (v2)

Her kalıcı satır (ve bellekteki geçici kayıt) şu alanları taşır:

| Alan | Kural |
|---|---|
| `v` | `2`. v1 dosyaları okunur ama YAZILMAZ. |
| `eventId` | Kayıt kimliğinin sha256 özeti, 24 hex karakter. Rastgele değildir. |
| `runId` | Koşu kimliği. `seq` bu kimlik başına işler. |
| `rootRunId` | Zincirin kök koşusu (kullanıcı koşusu). |
| `parentRunId` | Bir üst koşu; kökte boş dizedir. |
| `taskId` | Görev zinciri kimliği; kök ve tüm çocuklarda AYNIDIR. |
| `attempt` | Deneme numarası; 1'den başlar. |
| `chatId`, `seq`, `at`, `turn`, `type`, `payload` | F3 sözleşmesiyle aynı. |

Örnek:

```json
{"v":2,"eventId":"6d374cf47888495a3a5ba347","runId":"run-a",
 "rootRunId":"run-a","parentRunId":"","taskId":"task-run-a","attempt":1,
 "chatId":"sohbet-1","seq":1,"at":1797201375222,"turn":0,
 "type":"assistant_text","payload":{"text":"okuyorum"}}
```

## 2. Kimlik kuralları

Kimlik **runId'den türetilir**; çağıranın her seferinde eksiksiz alan
göndermesine bağlı değildir. Böylece mevcut `createLedger` çağrıları
değişmeden zincir kurulur.

| runId | rootRunId | parentRunId | taskId | attempt |
|---|---|---|---|---|
| `run-a` | `run-a` | `""` | `task-run-a` | 1 |
| `run-a:sub1` | `run-a` | `run-a` | `task-run-a` | 1 |
| `run-a:sub1@x1` | `run-a` | `run-a` | `task-run-a` | 1 |
| `run-a:sub1:sub2` | `run-a` | `run-a:sub1` | `task-run-a` | 1 |

- **Kök koşu** (kullanıcı isteği) zinciri açar: `rootRunId = runId`,
  `taskId = "task-" + runId`, `attempt = 1`, `parentRunId = ""`.
- **Ön plan çocuk koşusu** (`providers/subagent-run.js`) aynı `taskId`yi taşır;
  `rootRunId` kökün, `parentRunId` üst koşunun kimliğidir. Çocuğun kendi
  `attempt`i 1'dir, `runId`si kendine aittir.
- **`@damga`**: aynı ana koşu `subagents` aracını birden çok kez çağırabilir ve
  indeks her çağrıda 0'dan başlar. Damga (`@x1`) her yürütmeye TEKİL `runId`
  verir; kök/üst çözümü değişmez (`parentOf` bu eki tanır). Damga olmadan iki
  ayrı çocuk aynı dosyaya yazar ve `seq` çakışırdı.
- **Yeniden deneme** aynı görev için YENİ `runId` ve `attempt = önceki + 1`
  kullanır (`taskId` ve `rootRunId` korunur). Çağıran bu üç alanı açıkça verir:
  `createLedger({ runId, taskId, rootRunId, attempt })`. Önceki denemenin
  dosyasına YAZILMAZ, satırları SİLİNMEZ; iki deneme ayrı dosyalarda yaşar.

Açık alanlar türetileni ezer. `runId` boşsa kimlik anlamsızdır; çocuk defteri
açılmaz (kimliksiz dosya üretilmez).

## 3. Tekrarlı teslim (idempotency)

`eventId`, kaydın kimliğinden hesaplanır:

```
sha256(runId | seq | type | kanonik(payload))[0..24]
```

- `at` (duvar saati) girdiye DAHİL DEĞİLDİR: aynı olayın farklı zaman
  damgasıyla yeniden teslimi aynı kimliği üretir.
- Payload anahtarları kanonik sıralanır; anahtar sırası kimliği değiştirmez.
- `parseLines` satırları önce `seq`e göre sıralar, sonra `eventId` ile
  tekilleştirir: **ilk kayıt kazanır** (gövde farklı olsa bile).
- `duplicates` kaç satırın atıldığını söyler. Aynı dosya iki kez teslim
  edilirse parçalar, `done`/`cost` sayaçları ve toplamlar DEĞİŞMEZ.
- `replay`, `parseLines`ın `duplicates`/`legacy` alanlarını aynen taşır;
  `replayProject` bunları okuma sonucuna ekler.

Not: defter hâlâ **append-only** ve en iyi çabadır. Tekilleştirme OKUMA
tarafındadır; yazıcı geçici tipleri diske yazmaz, `seq` boşlukları normaldir.

## 4. Adım sırası

`stepsOf(events)` araç adımlarını **`seq` sırasıyla** döndürür:

```js
[ { step: 1, seq: 1, turn: 0, id: 'c1', tool: 'read_file', status: 'ok' },
  { step: 2, seq: 4, turn: 0, id: 'c2', tool: 'write_file', status: 'ok' } ]
```

- `step` yalnız görüntüleme numarasıdır; `seq` **yeniden numaralanmaz**
  (geçici olayların tükettiği boşluklar korunur).
- `turn` satırdan aynen taşınır: aynı araç farklı turda ayrı adımdır.
- `tool_result` aynı `id`li adımın durumunu (`ok`/`error`) günceller.
  Kimliksiz sonuç kendi adımını açar (eski kayıt uyumu).

`describeRun(events)` tek okuma özetidir: kimlik, `state`, `steps`, parça/araç
sayısı, `done`, `cost`, `error`. `replayProject` bu özeti `run` ve `steps`
alanlarıyla döndürür.

`state` değerleri `done.reason`ın belgelenmiş eşlemesidir
(`docs/GOREV-DURUMLARI.md` §7): `finished`/`subagents`/`review_empty` →
`in_review`, `max_steps` → `partial`, `budget`/`blocked` → `blocked`,
`dismissed`/`aborted` → `cancelled`, `error` → `failed`, bilinmeyen → `unknown`.
`done` yoksa `open` (koşu bitmemiş/kesilmiş). Serbest metin başarı üretmez;
A08 makinesi bağlanmadı.

## 5. v1 geriye uyum

Eski dosyalarda kimlik alanları yoktur. Okurken:

- `rootRunId = runId`, `parentRunId = runId'nin :sub eki (varsa)`,
  `taskId = "task-" + rootRunId`, `attempt = 1` türetilir.
- `eventId` aynı formülle hesaplanır (dosyada yoktur).
- Satır `legacy:true` işaretlenir; projeksiyon meta'sında `legacy:true` görünür.
- Parçalar, `done`/`cost` alanları ve `reduce` davranışı DEĞİŞMEZ.
- v2 kayıtlarda `meta.legacy` alanı YOKTUR; canlı projeksiyonla eşitlik korunur.

v1 dosyası v2'ye **yükseltilmez**: yazma yolu her zaman v2 üretir, eski
dosyaya dokunulmaz.

## 6. CLI okuma yolu

Komut, ağ geçidini/Electron'u AÇMADAN aynı `.remona/runs` dizinini okur.
Ayrıştırıcı tektir: `providers/run-events.js` (`replayProject` / `listRuns`).

```sh
remona runs [sohbet] [--json]        # çalışma alanındaki koşular
remona run <runId> [sohbet] [--json] # tek koşu: kimlik, durum, adım sırası,
                                     # projeksiyon özeti, maliyet
```

- Koşular `runId · chatId · görev taskId · deneme N · v2/v1 · tarih` olarak
  listelenir. `--json` satır başına bir JSON nesnesi yazar.
- Tek koşu çıktısı `taskId`, `rootRunId`, `parentRunId`, `attempt`, `state`,
  `olay/tekrar/bozuk` sayıları, `adımlar` ve `projeksiyon` alanlarını taşır.
- Sohbet süzgeci **konumsaldır**. `--chat <id>` bayrağı `cli/index.js`in
  `VALUE_FLAGS` tablosunda yaşar; o dosya B01 kapsamı dışındadır. Bayrak
  eklendiğinde komut aynı süzgeci kullanır.
- Aynı `runId` iki sohbette varsa en yeni dosya seçilir; kesin seçim için
  sohbet kimliği verilir. Çocuk koşularda dosya adı güvenli addır (`_`),
  kayıttaki mantıksal `runId` (`:`, `@`) listelenir; ikisi de aranabilir.

## 7. Bilinen sınırlar / açık kablolama

- **Masaüstü ayrıntı ucu**: `/v1/agent/events` listesi `listRuns` üzerinden
  kimlik alanlarını döndürür; ancak tekil koşu yanıtı `project` çıktısını
  verir ve `run`/`steps` özetini taşımaz. Bunun için `providers/gateway.js`
  içinde iki satır gerekir (B01 dosya kapsamı dışı):
  `const run = runEvents.describeRun(r.events)` ve yanıta
  `run`, `steps: run.steps`, `duplicates: r.duplicates` eklemek.
- **Arka plan alt sohbetleri**: renderer alt sohbeti `agent_parent` (sohbet
  kimliği) ile açar; üst KOŞU kimliği gateway'e taşınmaz. Bu yüzden arka plan
  alt sohbetinin defteri şu an kendi zincirini açar. Gateway'in `createLedger`
  çağrısına `taskId/rootRunId/parentRunId/attempt` (istek gövdesinden) vermesi
  gerekir.
- **Deneme artışı canlı akışta**: `createLedger` `taskId`/`rootRunId`/`attempt`
  alanlarını kabul eder ve testte kanıtlanmıştır; gateway bu alanları istek
  gövdesinden geçirmediği için canlı masaüstü koşuları şu an `attempt = 1`
  yazar. Yeniden deneme başlatan yüzeyin bu üç alanı göndermesi gerekir.
- A08 durum makinesi bağlanmadı; B01 yalnız kalıcı kimlik ve okuma sağlar.

## 8. Kapı

```sh
node tools/runid-check.mjs
```

Kapsam: şema v2 alanları, kimlik zinciri (kök/çocuk/torun/@damga), eventId
kararlılığı, tekrarlı dosya idempotency'si, v1 uyumu, iki çocuğun ayrı
dosyaları, deneme artışında eski dosyanın bayt bayt korunması, adım sırası
(`seq`/`turn`), gerçek CLI süreciyle liste ve tek koşu okuması.
