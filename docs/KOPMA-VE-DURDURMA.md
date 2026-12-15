# Kopma ve Durdurma (B07)

Bu belge, B07 iş paketinin (**"Kopma ve durdurmayı doğrula"**, Kalite, 4 kişi-gün)
sözleşmesini, ölçülen senaryoları ve `providers/agent.js` içindeki en küçük
sertleştirmeyi kaydeder. Plan dayanağı: REMONA-PLAN.md §05 "Durum geçişleri"
(kopunca önce karşı tarafın durumu sorgulanır; sonuç hâlâ belirsizse otomatik
tekrar yapılmaz) ve §10 "Bir onay iki dış etki üretti" risk satırı.

Kapı: `node tools/disconnect-check.mjs` (bağımlılıksız ESM; Electron yok, canlı
sağlayıcı yok, ağ yalnız `127.0.0.1`'de sahte uç).

## Değişmezler

1. **Tek etki:** Aynı mantıksal eylem (araç + argüman) bir görevde en çok bir
   kez uygulanır. `actionKey` araç + kanonik argümandan türetilir; `effectId`
   ve `actionId` her yürütmede tekildir (task-state "tek kullanımlık kimlik").
2. **Belirsiz ≠ başarı:** Sonucu görülmemiş dış etki `blocked/unknown_outcome`
   olur. `done.reason` "finished" olsa bile `blocked`a döner; `unknown_outcome`,
   `blocked.reason`, `effects.unknown` alanları taşınır.
3. **Otomatik tekrar yok:** Kopma/durdurma anında uçuştaki etki için döngü
   kendiliğinden yeniden denemez. Devam koşusu (`[Devam]` / `effect_replay`)
   defterdeki belirsiz eylemi kullanıcı kararı olmadan yürütmez.
4. **Kullanıcı kararı:** `effect_decisions` yalnız açık `applied` /
   `not_applied` değerini kabul eder. `applied` → yeniden yürütme yok,
   `confirmed` yazılır; `not_applied` → eski etki `not_applied` kapanır, yeni
   nesil (`gen+1`) tam bir kez yürür. Karar yoksa koşu `blocked` durur.
5. **Kalan süreç raporu:** Arka plan komutları kopmada öldürülmez; `done`
   zarfında `backgrounds: [{id, command, pid, status:"running"}]` ile
   raporlanır. Kullanıcı kararıyla kapatılır; yetim çocuk bırakılmaz.
6. **Defter kimliği:** Kesilen koşu B01 kimlik zinciriyle
   (`runId`, `taskId`, `rootRunId`, `attempt`, `eventId`) ve `effect_dispatched`
   / `disconnect` / `done` satırlarıyla defterde durur. `shared/task-state.js`
   bu defterden `blocked/unknown` projeksiyonunu üretir (kural kopyalanmaz).

## Senaryolar (22)

`tools/disconnect-check.mjs` gerçek `runLocalAgent` döngüsünü sahte sağlayıcı ve
çalışma alanı eklentisi olarak yüklenen sahte `b07_effect` aracıyla koşar. Etki
sayımı `effects.jsonl` (`start` / `applied`) üzerinden yapılır.

| # | Senaryo | Etki | Yineleme | Son durum | Kullanıcı bekler |
|---|---|---:|---:|---|---|
| 01 | Koşu başlamadan iptal (sağlayıcıya istek yok) | 0 | 0 | aborted | hayır |
| 02 | Sağlayıcı isteğinden hemen sonra (yanıt askıda) | 0 | 0 | aborted | hayır |
| 03 | Araç çağrısından önce (`tool_call` anında) | 0 | 0 | aborted | hayır |
| 04 | Akış ortası kopma + retry beklemesinde iptal | 0 | 0 | aborted | hayır |
| 05 | Onay beklerken kopma (ask modu `write_file`) | 0 | 0 | aborted | hayır |
| 06 | Soru beklerken kopma (`question`) | 0 | 0 | aborted | hayır |
| 07 | Hizmet kesintisi (503) beklemesinde iptal | 0 | 0 | aborted | hayır |
| 08 | Kopma → otomatik yeniden bağlanma → başarılı koşu | 1 | 0 | finished | hayır |
| 09 | Etki uygulandı, sonuç görülmeden kopma (`tool_result` anı) | 1 | 0 | aborted | hayır |
| 10 | Etki uçuşta, sonuç kayboldu | 1 | 0 | aborted/unknown | **evet** |
| 11 | Etki henüz uygulanmadı, kopma | 0 | 0 | aborted/unknown | **evet** |
| 12 | Etki gönderildikten sonra kullanıcı iptali | 1 | 0 | aborted/unknown | **evet** |
| 13 | İstemci zaman aşımı (`AbortSignal.timeout`), etki uçuşta | 1 | 0 | aborted/unknown | **evet** |
| 14 | Araç hatası (sonuç görüldü → settled, kilitlenmez) | 0 | 0 | finished | hayır |
| 15 | Aynı turda iki etki; biri uçuşta kopuyor | 2 | 0 | aborted/unknown | **evet** |
| 16 | Defterden yeniden başlatma, karar yok | 1 | 0 | blocked/unknown | **evet** |
| 17 | Yeniden başlatma + "uygulandı" kararı | 1 | 0 | finished | hayır |
| 18 | Yeniden başlatma + "uygulanmadı" kararı (yeni nesil) | 1 | 0 | finished | hayır |
| 19 | İki reconnect + aynı reconnect'in yinelenen teslimi | 1 | 0 | blocked/unknown | **evet** |
| 20 | Aynı `runId`'nin yinelenen (geç) teslimi | 1 | 0 | aborted/unknown | **evet** |
| 21 | Kalan süreç raporu + yetim çocuk yok | 1 | 0 | aborted/unknown | **evet** |
| 22 | Denetim: normal bitiş | 1 | 0 | finished | hayır |

Senaryo 18'de "etki" sütunu **uygulanan** sayısıdır: ilk deneme uygulanmadı,
kullanıcı "uygulanmadı" dedikten sonra yeni nesil tam bir kez uygulandı.

## Sertleştirme (yalnız `providers/agent.js`)

1. **`waitWithAbort`** — onay ve soru kapıları koşu sinyaline bağlandı. Eskiden
   istemci kopunca döngü kapı kararı gelene kadar (üretimde 10 dk) asılı
   kalıyordu; artık `AbortError` ile biter (senaryo 05, 06).
2. **Yürütme öncesi sinyal denetimi** — `tool_call` anında kopma, aracın yine
   de çalışmasına yol açıyordu; artık sınıflandırma ve yürütme yuvası sinyali
   denetler, etki üretilmez (senaryo 03).
3. **Dış etki izi** — yürütmeden hemen önce `effect_dispatched`, sonuç
   görülünce `effect_confirmed` / `effect_not_applied` yayınlanır. Etki üreten
   araçlar: `bash`, `write_file`, `edit_file`, `patch`, `generate_image`,
   `diagram`, video araçları, MCP araçları, eklenti araçları, tarayıcı/masaüstü
   yalnız DEĞİŞTİREN eylemlerde.
4. **Kesinti raporu** — `finish()` uçuştaki etkileri `disconnect` ile
   `unknown`a düşürür; `done` zarfına `unknown_outcome`, `blocked`, `effects`
   koyar; `finished` ise `blocked` olur (senaryo 10–15).
5. **Devam koşusu kapısı** — görev metni `[Devam]` ile başlıyorsa (ya da
   `effect_replay: true`) son 6 koşunun defteri okunur. Defterde belirsiz aynı
   `actionKey` karar yokken YÜRÜTÜLMEZ; `confirmed` olan da yinelenmez
   (senaryo 16–18). Uzlaşma olayları etkinin ait olduğu `attempt`e yazılır.
6. **Yinelenen teslim** — aynı `runId` ile gelen ikinci teslim, süreç içi etki
   defteri (`ACTIVE_RUN_EFFECTS`, 5 dk TTL, 50 kayıt tavanı) üzerinden aynı
   eylemi ikinci kez yürütmez (senaryo 20).
7. **Arka plan raporu** — `finish()` çalışan arka plan işlerini
   `done.backgrounds` ile bildirir; süreçler öldürülmez (senaryo 21).

## Sınırlar (dürüst etiket)

* Sağlayıcının 30 dk'lık ilk-bayt / boşluk zaman aşımı **sabittir** ve test için
  kısaltma noktası yoktur. "Zaman aşımı" senaryosu istemci taraflı
  `AbortSignal.timeout` ile ölçülür; 30 dk beklenmez.
* Uygulama süreci gerçekten öldürülmez. "Yeniden başlatma", yeni bir
  `runLocalAgent` çağrısı + diskteki defterin yeniden okunmasıdır (replay).
* Sahte uç ve sahte etki aracıdır; gerçek ağ, gerçek yayınlama veya gerçek MCP
  sunucusu kullanılmaz. Gerçek dünyada "karşı tarafın durumunu sorgulama"
  sağlayıcıya/uzak işçiye özgüdür; burada defter (B01) karşı taraftır.
* Araç **sonucu görüldüyse** (hata dâhil) adım "uzlaşmış" sayılır: hata modelin
  gördüğü kesin sonuçtur, koşuyu belirsiz diye kilitlemez. Yalnız sonucu
  GÖRÜLMEYEN adım (abort/timeout sırasında uçuşta) `unknown` olur. Açık
  "ÇALIŞTIRILMADI / İZİN VERİLMEDİ" sonuçları `not_applied` kapanır.
* `effect_decisions` kanalını üretim istemcisinin (renderer) göndermesi gerekir.
  Bugün kapı, karar gelmediğinde güvenli tarafta (blocked) kalır; renderer
  tarafı ayrı iş paketidir.
* Aynı `runId` yinelenen teslim koruması süreç içidir. Süreç yeniden başlarsa
  koruma diskteki defterden (madde 5) gelir.

## Çalıştırma

```bash
node tools/disconnect-check.mjs
```

`package.json` için önerilen satır (bu iş paketinde package.json'a
dokunulmadı):

```json
"check:disconnect": "node tools/disconnect-check.mjs",
```
