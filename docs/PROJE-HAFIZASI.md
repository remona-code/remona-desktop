# Proje hafızası: kaynak, dal ve ömür (D13)

Bu belge, ajanın `.remona/memory.md` dosyasındaki **yapısal proje hafızası
kayıtlarını** anlatır. Serbest notlar (ajanın `memory` aracıyla yazdığı
`- 2026-01-01: …` satırları) eskisi gibi çalışır; bu katman onların üstüne
onay, kaynak ve son kullanma tarihi ekler.

## 1. Kayıt modeli

```js
{
  id: 'mem-1a2b3c4d',
  text: 'Testler `npm run check:fast` ile koşulur.',
  source: { kind: 'run' | 'file' | 'user', ref: '…', runId?: '…', sourceHash?: '…' },
  branch: 'main',
  createdAt: 1767225600000,
  expiresAt: 1769817600000,
  status: 'proposed' | 'approved' | 'rejected' | 'expired',
  approvedBy?: 'user'
}
```

- `source` **zorunludur**: kayıt hangi koşudan (`run`), dosyadan (`file`) ya
  da kullanıcıdan (`user`) geldiğini taşır. `sourceHash` (C08 kanıt paketi)
  varsa korunur.
- `expiresAt` **zorunludur**; `propose` çağrısında `ttlDays`/`ttlMs` ile de
  hesaplanabilir. Eksik/geçersiz kaynak ya da tarih öneriyi geçersiz kılar ve
  kayıt **yazılmaz**.
- `branch` boşsa `main` kabul edilir; UI ve ajan gerekçesi dalı gösterir.
- `expired` zamandan **türetilen** terminal durumdur: dosyada `approved`
  kalmış olsa bile `expiresAt <= now` ise kayıt aktif değildir.

## 2. Yaşam döngüsü

| Durum | Anlamı | Bağlama girer | Aranır |
|---|---|---|---|
| `proposed` | Öneri, kullanıcı onayı bekliyor | Hayır | Hayır |
| `approved` | Onaylandı ve süresi dolmadı | Evet | Evet |
| `rejected` | Reddedildi | Hayır | Hayır |
| `expired` | Son kullanma geçti | Hayır | Hayır |

- `propose()` yalnız `proposed` üretir; aynı `id` ikinci kez reddedilir.
- `approve(id)` yalnız `proposed` ve süresi **geçmemiş** kaydı onaylar.
  Süresi geçmiş öneri onaylanamaz; durum `expired` olur.
- `reject(id)` öneriyi reddeder.
- `expire(now)` enjekte edilen saatle süresi dolmuş `proposed`/`approved`
  kayıtları `expired` yazar.
- Aktif küme = `approved` **ve** `expiresAt > now`.

Saat ve dosya sistemi `createProjectMemory({ fs, file, clock })` ile dışarıdan
verilir; modülün kendi saati/yan etkisi yoktur (test:
`tools/projectmemory-check.mjs`).

## 3. Dosya biçimi

Kayıtlar `.remona/memory.md` içinde tek satırlık HTML yorumudur:

```html
<!-- remona:memory:v1 <base64(JSON)> -->
```

- Serbest notlar ve `memory` aracı aynen çalışır; `append`/`write` yapısal
  kayıtları ve mezar taşlarını **korur**.
- Ajan istemine yalnız **serbest metin + aktif kayıtlar** girer. Ham kayıt
  satırları (base64) isteme dökülmez; öneri metni ham dosyada da görünmez.
- Aktif kayıt isteme şu gerekçeyle girer:
  `(dal: main · kaynak: koşu:run-ok · son kullanma: 2026-01-31)`.
  D12 bağlam olayında her kayıt ayrı `kind: 'memory'` öğesidir ve gerekçesi
  dal + kaynak + son kullanmayı taşır.

## 4. Arama

`providers/recall-search.js` içindeki `searchMemory(query, opts)` yalnız
**aktif** kayıtları arar. Sonuçlar `source`, `branch`, `expiresAt` ve
`expiresText` alanlarını taşır; `collab action:"search"` çıktısında
`[hafıza] … (dal: … · kaynak: … · son kullanma: …)` satırı olarak görünür.
Öneri, reddedilen ve süresi dolmuş kayıtlar arama sonucuna **giremez**.
Dosya damgası (mtime + boyut) ile önbelleklenir; onay/silme sonrası önbellek
kendiliğinden düşer.

## 5. Silme: türevler dahil

`delete(id)` üç katmanı birlikte ele alır:

1. **Store:** kayıt `.remona/memory.md` içinden çıkarılır.
2. **Arama:** kayıt arama sonucundan düşer; çağıran `onDelete` kancasıyla
   arama önbelleğini temizler (`dropMemoryCache`).
3. **Özet/compaction kopyaları:** kayıttan geriye düz metin DEĞİL, satır ve
   uzun-sözcük hash'lerinden oluşan mezar taşı kalır:
   `<!-- remona:memory-tombstone:v1 <base64> -->`.

Ajan koşu başında mezar taşlarını okur; görev metnini, geçmişi, tool-result
kopyalarını, özet **girdisini** ve özet **payload'ını** `scrubText` /
`scrubMessages` ile süzer. Özet modeli silinen satırı aynen geri yazsa bile
satır yakalanır ve `[silindi]` olur. Sentetik sentinel kanıtı:
`tools/projectmemory-check.mjs` bölüm (e) — silmeden sonra hiçbir yakalanan
istek gövdesinde sentinel yoktur.

**Sınır:** eşleşme satır/uzun-sözcük hash'i düzeyindedir. Model silinen notu
birebir değil, tamamen yeniden ifade ederek (paraphrase) yazarsa yakalanamaz;
bu, D12'nin çıkarılan dosya sınırıyla aynıdır ve dokümanda açıkça yazılıdır.

## 6. Arayüz

Ayarlar → **Bellek** panelinde metin alanının altında proje hafızası listesi
vardır:

- Öneri / onaylı / süresi doldu / reddedildi durumları **metinle** yazılır.
- Her satır not metnini, **Dal**, **Kaynak** ve **Son kullanma** tarihini
  gösterir.
- Eylemler native `<button>`: `Onayla` (öneride), `Öneriyi reddet` (öneride),
  `Sil` (her durumda). Tab ile gezilir, Enter/Space ile çalışır; odak halkası
  `:focus-visible` ile görünür.
- Panel mevcut `memoryRead`/`memoryWrite` köprüsünü kullanır; yeni IPC yüzeyi
  açılmaz ve serbest metin düzenleme davranışı korunur.

## 7. Kod ve denetim

- `providers/project-memory.js` — saf model, ayrıştırma/serileştirme, onay/
  red/expire/silme, arama, türev temizliği.
- `providers/recall-search.js` — hafıza araması + birleşik arama metni.
- `providers/agent.js` — aktif kayıt enjeksiyonu, D12 `memory` öğeleri,
  silinen hafıza süzgeci (görev/geçmiş/özet girdisi/özet payload'ı).
- `renderer/app.js`, `renderer/styles.css` — bellek paneli.
- Denetim: `node tools/projectmemory-check.mjs` → `55/55 geçti` (NIGHTLY).
