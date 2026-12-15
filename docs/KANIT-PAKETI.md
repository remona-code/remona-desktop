# Paylaşılabilir kanıt paketi (C08)

`REMONA-PLAN.md` §11 · C08: **"Gizli içerik varsayılan olarak dışarıda kalır.
Değiştirilmiş dosya özeti saptanır. Çevrimdışı okuyucu modele çağırmaz."**

Bu belge `providers/evidence-bundle.js` (üretici) ve
`providers/evidence-reader.js` (çevrimdışı okuyucu) sözleşmesini anlatır.
Paket, bir koşunun kanıtını **tek taşınabilir dizinde** toplar; okuyucu
çalışma alanı silinse de paketi tek başına doğrular. Model/ağ çağrısı yoktur:
okuyucu yalnız `node:fs`, `node:path`, `node:crypto` yükler.

## 1. Paket içeriği

```
<bundle>/
  manifest.json        dosya başına sha256 + paket özeti + sections
  criteria.json        C01: küme sürümü, maddeler, onay, rapor
  evidence.json        C02: kanıt kayıtları, dört kapsam özeti, durumlar
  files.json           değişen dosyalar: önce/sonra sha256, +/- sayaçları
  patch.diff           yama/fark metni (maskeli, ≤ 20 000 karakter)
  tests.json           B02 test sonuçları + ≤ 4 000 karakter çıktı
  timings.json         süre/sayaç + C05 harcama kayıtları (usd, price_version…)
  run.json             koşu kimliği, durum, sayaçlar
  logs.json            (günlük verildiyse) son 200 satır, maskeli
  raw/transcript.json  YALNIZ --include-raw: HAM istem/cevap (manifest etiketli)
```

| Bölüm | Kaynak | Not |
|---|---|---|
| `criteria` | Defter `criteria` / `criterion_added` + `criteria_approval` | `providers/criteria.js` ile yeniden normalleşir; `criteriaVersion` ve onay görünür. |
| `evidence` | Defter `criteria_scope` + `criteria_evidence` | `providers/evidence.js` kimliği yeniden hesaplar; tutmayan kayıt `tampered` olarak raporlanır. |
| `files` | Anlık görüntüler + `write_file`/`edit_file`/`patch` çağrıları | İçerik YOK; yalnız maskeli içeriğin sha256'sı ve ekleme/silme sayacı. |
| `patch` | Aynı çağrılar + anlık görüntü öncesi içerik | Kaba birleşik fark; uygulanmaz, gösterim içindir. |
| `tests` | `tool_result.testResult` (B02) | Komut, `pass/fail/unverified`, test sayıları, kırpılmış çıktı. |
| `timings` | `done` + `cost` olayları | `durationMs`, adımlar, çağrı başına `requestId`, `price_version`, `usd`. |
| `run` | Defter kimlik zinciri | `runId`, `chatId`, `taskId`, `rootRunId`, `attempt`, durum. |

Tüm serbest metin **tek redaksiyon modülünden** (`providers/redact.js`) geçer.
`sk-…`, `Bearer …`, `apiKey: …`, `enc:v1:…`, özel anahtar blokları ve URL
kimlik bilgileri `[MASKED]` olur. Kırpma **redaksiyondan sonra** yapılır:
kırpılmış bir sırrın yarısı desene uymayıp kaçamaz.

## 2. Gizli içerik varsayılan olarak DIŞARIDA

| Dışarıda | Kural |
|---|---|
| `.env*` dosyaları | Yol ADI ve içerik pakete girmez (`.env`, `.env.local`, `.env.live.example`). |
| Anahtar/sertifika | `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.kdbx`, `*.gpg`, `*.asc`, `id_rsa`/`id_ed25519`… |
| Kimlik dosyaları | `.npmrc`, `.netrc`, `.git-credentials`, `credentials.*`, `secrets.*` |
| Ekler | `attachments/`, `uploads/`: ikili gövde ve base64 taşınmaz. |
| İkili içerik | NUL ya da yoğun denetim karakteri taşıyan dosya metin katmanına çevrilmez. |
| Ham istem/cevap | Varsayılan `answers: false`; `--include-raw` olmadan dosya üretilmez. |

Manifest `sections` listesi her bölüm için `included: true/false` ve gerekçe
yazar; `redactions` sayacı yapılan maskeleme sayısını taşır. `--include-raw`
**varsayılan değildir**, manifestte `includeRaw: true` + `raw` bölümü
`redacted: false` etiketiyle görünür; sır DOSYALARI o modda da dışarıda kalır.

**Dürüst sınır:** redaksiyon desen tabanlıdır, entropi tabanlı değildir.
Bilinen sır biçimlerine uymayan gizli bir dize kaynak dosyada duruyorsa
maskelenmez. Bu paket "kaynağa sır koymayın" kuralının yerine geçmez.

## 3. Manifest ve paket özeti

```json
{
  "format": "remona-evidence-bundle",
  "version": 1,
  "generatedAt": "…",
  "bundleDigest": "sha256-…",
  "files": [{ "path": "criteria.json", "bytes": 1234, "sha256": "…" }],
  "sections": [{ "name": "criteria", "included": true }, …],
  "includeRaw": false,
  "redactions": 7
}
```

- Dosya kayıtları **yola göre sıralıdır**.
- Özet tabanı yalnız `(yol, bayt, sha256)` üçlüsüdür:
  `sha256(path NUL bytes NUL sha256, satırlar \n ile)` → `sha256-…`.
- **Zaman damgası özet tabanına girmez.** `generatedAt` yalnız bilgidir; aynı
  girdi farklı saatte aynı `bundleDigest`i verir.
- `manifest.json` kendi dosya listesinde YOKTUR (kendini imzalamaz); özet
  manifest'teki kayıtlardan yeniden hesaplanır.

## 4. Çevrimdışı okuyucu

```js
const reader = require('./providers/evidence-reader');
const res = reader.read('<bundle dizini ya da tek JSON>');
// res.valid, res.tampered[], res.missing[], res.digest.valid, res.report{…}
```

Doğrulama sırası:

1. `manifest.json` biçim/sürüm; dosya yolları göreli ve `..` içermiyor.
2. Her bildirilen dosyanın **sha256'sı ve bayt sayısı** yeniden hesaplanır;
   tutmayan dosya TAM YOLUYLA `tampered`, bulunmayan `missing` olur.
3. `bundleDigest`, manifest kayıtlarından yeniden hesaplanır ve karşılaştırılır.
4. Bölüm JSON'ları çözülür ve rapor verisi döner
   (`criteria`, `evidence`, `tests`, `timings`, `files`, `patch`, `run`).

Tek dosya biçimi de okunur: `bundleToJson(built)` çıktısı
`{ manifest, files }` taşır; `read('paket.json')` aynı doğrulamayı yapar.

**Çevrimdışı kanıtı.** `tools/evidencebundle-check.mjs` okuyucuyu sahte bir
sağlayıcı/model, `fetch`, `http(s)`, `net`, `dns` casusları ve `Module._load`
tuzağı altında yükler; sayaçların hepsi **0** kalır. Okuyucu `opts.provider`
gibi bilinmeyen alanları okumaz.

## 5. Sınırlar

- Özet **bütünlük** sağlar, **kimlik doğrulama (imza)** sağlamaz. Özeti ve
  dosyaları birlikte yeniden yazan bilinçli biri tespit edilemez; imza zinciri
  ayrı iş paketidir (C02 belgesi §8 ile aynı sınır).
- Bir dosyanın içeriği oynatıldığında manifest özeti DEĞİŞMEZ; okuyucu bunu
  dosya sha256 karşılaştırmasıyla yakalar. Özet, manifest'in kendisine karşı
  oynama yapıldığını yakalar.
- `write_file` çağrısı defterde yoksa "sonra" içeriği bilinmez; paket yalnız
  anlık görüntüdeki "önce" özetini taşır (`status: snapshot-only`). Fark metni
  bu durumda üretilmez.
- `patch.diff` 20 000, test çıktısı 4 000, dosya önizlemesi 4 000 karakterde
  kırpılır; kırpıldığı `clipped` alanında görünür.
- Paket bir kez kullanıcının diskinden çıktıysa geri çağrılamaz (plan §05,
  Veri ömrü). Alıcıya bu söylenir.

## 6. Yüzey: bugün ve sonra

Bugün (C08):

```bash
node tools/evidencebundle-check.mjs --build <run> --out <dizin> [--dir <çalışma alanı>] [--log <dosya>] [--include-raw]
node tools/evidencebundle-check.mjs --read <dizin> [--json]
```

`<run>` bir defter dosyası ya da `--dir` altındaki `runId` olabilir. Anlık
görüntüler `<çalışma alanı>/.remona/snapshots/<chatId>/<runId>.json` altından,
günlük `--log` ile verilir. Çıkış kodu: geçerli paket `0`, tahrif/eksik `1`.

**Gelecek CLI bağlaması (C06 sahipliğinde, bu iş paketinde AÇILMADI):**

```bash
remona evidence <runId> --out <dizin> [--include-raw]   # üret
remona evidence --read <dizin> [--json]                 # çevrimdışı doğrula
```

`cli/commands.js` bu iki komutu `providers/evidence-bundle.js`
(`writeBundle`) ve `providers/evidence-reader.js` (`read`) üzerine
bağlamalıdır; ikinci bir üretici/okuyucu yazılmaz.

## 7. Doğrulama

`node tools/evidencebundle-check.mjs` (çevrimdışı, NIGHTLY kademesi) şunları
sınar:

| # | Senaryo | Beklenen |
|---|---|---|
| a | Çalışma alanı + defter + günlüğe tekil sır sentinel'i eklenir | Sentinel ve `.env` değeri paketteki HER dosyada yok; `redactions > 0` |
| b | Paketlenmiş `patch.diff`te bir bayt oynatılır | Okuyucu TAM `patch.diff`i `tampered` işaretler |
| c | Manifest yeniden hesaplanır | Dosya başına sha256 + `bundleDigest` tutar |
| d | Aynı girdi iki kez; ayrıca farklı `now` | Aynı digest + aynı bölüm baytları |
| e | Bölümler okunur | C01 `criteriaVersion`/v1, C02 `evidenceId`/dört özet, B02 `pass/2`, C05 `requestId`/`price_version`/`usd` |
| f | Okuyucu casuslar altında çalışır | Sağlayıcı/model/fetch/http/net/dns = 0 |
| g | `--include-raw` | Manifest `raw` bölümünü `redacted:false` etiketler; varsayılanda raw dosyası yok |
