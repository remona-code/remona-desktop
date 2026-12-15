# Geri alma önizlemesi (B10)

`providers/revert-preview.js` geri almayı **iki aşamalı** yapar: önce salt okur
bir plan çıkarır, sonra kullanıcı onaylarsa `providers/revert.js` planı uygular.
Kabul ölçütü: **sonradan düzenlenmiş kullanıcı satırı silinmez**; çakışma, ikili
dosya ve geri alınamaz dış eylem ayrı listelenir.

## Önizleme sözleşmesi

Giriş: `previewRevert({ workspace, chatId, turnId })` — `turnId`, sınır koşunun
`snapshot_id` değeridir. Dönen plan (özet):

```js
{
  version: 1, preview: true, applied: false,
  workspace, chatId, turnId, boundaryAt,
  laterSnapshots,                 // sınırdan sonraki koşu kaydı sayısı
  empty,                          // planlanan dosya yok mu
  files: [{
    path, status, action,         // status: clean|conflict|binary|missing|created|deleted
    safe,                         // varsayılan uygulamaya girebilir mi
    verified,                     // koşu çıktısı defterden birebir kuruldu mu (true|false|'mtime')
    binary,
    target:  { exists, bytes },   // sınır öncesi hedef (geri yüklenecek/yoksa null)
    expected:{ exists, known, bytes }, // koşunun ürettiği içerik (defterden)
    current: { exists, bytes },
    diff, diffTruncated,          // koşu çıktısı ↔ şu anki hâl (çakışmada `+` = kullanıcı satırı)
    restoreDiff, restoreDiffTruncated, // uygulanırsa yazılacak fark
    note
  }],
  groups: { clean:[], conflict:[], binary:[], missing:[], created:[], deleted:[] },
  external: [{ runId, tool, kind, label, detail, ok, reversible:false, note }],
  externalTruncated, externalScannedRuns, externalLedgerRuns, externalNote,
  summary: { files, clean, conflict, binary, missing, created, deleted,
             external, restorable, protected },
  note
}
```

`target`, `expected` ve `current` **içerik taşımaz** (yalnız varlık/boyut); plan
arayüze 1 MiB'lik gövde düşürmez. Satır farkı en çok 120 satır + ±2 bağlamdır.

## Sınıflandırma kuralı

| Sınıf | Anlam | Varsayılan |
|---|---|---|
| `clean` | Şu anki içerik koşunun ürettiğiyle aynı | Hedefe döner |
| `conflict` | Koşudan **sonra** değişmiş (kullanıcı/başka araç) | **Dokunulmaz**, fark listelenir |
| `binary` | Metin değil (NUL / geçersiz UTF-8 / boyut tavanı) | **Dokunulmaz**, satır birleştirme yok |
| `missing` | Dosya koşudan sonra kayboldu | **Yeniden oluşturmaz** |
| `created` | Dosya koşuda oluştu, çıktı eşleşiyor | Silinir |
| `deleted` | Dosyayı koşu sildi, hâlâ yok | Hedef geri getirilir |

Koşunun ürettiği içerik anlık görüntüden değil **olay defterinden** kurulur
(`.remona/runs/<chat>/<run>.jsonl`, B01/B02): başarılı `write_file` gövdeleri,
`edit_file` eski→yeni metinleri ve `patch` yamaları sırayla uygulanır. Bir
sonraki koşunun anlık görüntüsü önceki koşunun çıktısını doğrular; simülasyon
tutmazsa `verified:false` olur ve eski davranış (güvenli varsayım) korunur.
Defteri olmayan B02 öncesi kayıtlarda da `verified:false` yazılır.

`conflict` kuralı: `expected` (koşu çıktısı) ile `current` (disk) **birebir**
karşılaştırılır; fark varsa dosya çakışmadır ve **hiçbir satırı otomatik
birleştirilmez**. Üç yollu birleştirme bilinçli olarak yoktur; birleştirme,
kullanıcı onayı olmadan veri kaybı riski taşır. Tek istisna: içerik farkı
varken dosyanın `mtime` değeri anlık görüntünün `at` damgasından **büyük
değilse** (yani yazma, anlık görüntü kaydedilmeden önce olduysa) bunun
biçimlendirici/üretici farkı olduğu varsayılır (`verified:'mtime'`). Koşudan
sonraki kullanıcı düzenlemesinin `mtime` değeri `at`ten büyüktür → çakışma.
Kaba çözünürlüklü dosya sistemlerinde (FAT/SMB, 1 sn) bu ayrım zayıflar.

## Uygulama ve seçim

- `revertToSnapshot(workspace, chatId, turnId)` — varsayılan: yalnız
  `clean`/`created`/`deleted`. `conflict`/`binary`/`missing` dosyalar
  `skipped`ta döner ve **yazılmaz**.
- `apply:<turnId>?files=<url-kodlu satır listesi>` — kullanıcının dosya başına
  **açıkça** seçtiği korumalı dosyalar da yazılır. Bilinmeyen ya da kök dışı
  yollar `rejected`a düşer; yalnız planda olan yollar kabul edilir.
- Uygulama **idempotenttir**: sınırdan sonraki kayıtlar ilk uygulamada
  silindiği için ikinci çağrı boş plandır (`restored: []`), dosya yazmaz.
- Redo kaydı metin (`files`) ve ikili (`binary`, base64) ayrımıyla saklanır;
  `redo:<turnId>` kullanıcı satırını ve ikili baytları birebir geri getirir.
  (Eski metin yolu ikili dosyayı utf8'e çevirip bozardı.)
- `conversationOnly` dosyalara hiç dokunmaz (yalnız konuşma + kayıt zinciri).

## Dış eylem listesi ("geri alınamaz dış eylem")

Sınırdan **sonraki** koşuların defterleri taranır (sonraki anlık görüntü
kayıtları + `.remona/runs` içinde sınır kaydından sonra oluşmuş diğer koşular).
Yalnız geri alınamaz etki olasılığı yüksek kalıplar listelenir:

- **Kurulum**: `npm/pnpm/yarn install|add`, `pip install`, `apt/brew/...`,
- **Ağ/uzak sistem**: `git push/clone/fetch/pull`, `curl/wget/ssh/scp/rsync`,
  `gh`, `docker push`, `kubectl`, bulut CLI'ları,
- **Süreç**: `npm run dev/start`, sunucular,
- **Çalışma alanı dışı yol**: `cd ..`, dış `--out` / yönlendirme,
- **Araçlar**: `web_search`, `web_fetch` (ağ), `browser`, `computer` (arayüz),
  `generate_image`, video üretimi (medya), `mcp__*` (MCP).

Kayıt biçimi `{runId, step, tool, kind, label, detail, ok, reversible:false,
note:'geri alınamaz dış eylem'}`. Liste **bilgi amaçlıdır**; hiçbir şeyi geri
almaz. Yerel derleme, biçimlendirme ve test komutları dış sayılmaz (dosya
etkileri zaten anlık görüntüdedir).

## Yüzey

Ayrı uç açılmadı; dondurulmuş geçit (`providers/gateway.js`) sözleşmesi
korunur. Aynı `POST /v1/agent/revert` ucu üç anlam taşır:

| `snapshot_id` | Anlam |
|---|---|
| `<turnId>` | Varsayılan geri alma (yalnız güvenli sınıflar) |
| `preview:<turnId>` | Salt okur plan; yanıtta `restored` alanı plan nesnesidir |
| `apply:<turnId>?files=…` | Plan + dosya başına açık seçim |
| `redo:<turnId>` | Geri almayı geri getir (mevcut davranış) |

Arayüz (`renderer/app.js`): "bu noktaya sıfırla" düğmesi artık önce
`revertPreviewHTML` ile diyaloğu açar; güvenli dosyalar tek satır listelenir,
çakışma/ikili/eksik dosyalar **varsayılan kapalı** onay kutularıyla ve çakışmada
satır farkıyla gösterilir. Onayda yalnız işaretlenenler `apply:` kimliğiyle
gönderilir. Şerit, korunan dosya sayısını (`N dosya korundu (çakışma/ikili)`)
yazar. Metinler `shared/locales/en--dynamic.js` içinde İngilizce karşılığını
taşır; sayılı özet satırları `@patterns` ile çevrilir.

## Sınırlar

- Yalnız `write_file`/`edit_file`/`patch` hedefleri anlık görüntülenir;
  bash'ın doğrudan yazdığı dosyalar dosya planına girmez (dış eylem olarak
  listelenebilir).
- Defteri olmayan eski kayıtlarda çakışma **kanıtlanamaz**; eski (kör) davranış
  korunur ve `verified:false` işaretlenir.
- `edit_file` aracının çapa/normalizasyon eşleştirmesi ve formatter çıktısı
  birebir modellenmez; simülasyon tutmazsa dosya doğrulanamaz sayılır.
- İkili içerik anlık görüntüde metin olarak saklanamaz (B02 öncesi dosya
  biçimi); ikili dosyalar varsayılan olarak dokunulmaz.
- Dış eylem sezgiseldir: kabuk dili tam çözülemez, kaçırılan etki olabilir;
  liste "kesin tamlık" iddiası taşımaz.
- Önizleme 1 MiB/dosya ve 500 dosya tavanlıdır; tavan üstü dosya `binary`
  sayılır.

## Test

```
node tools/revertpreview-check.mjs    # 78 kontrol: sınıflar, kullanıcı satırı,
                                      # yazmama, seçim, redo, geçit, arayüz,
                                      # gerçek ajan + defter uçtan uca
node tools/revert-check.mjs           # mevcut geri alma sözleşmesi (64)
```
