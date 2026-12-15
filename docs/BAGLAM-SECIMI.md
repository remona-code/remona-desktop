# Bağlam seçimi (D12)

Amaç: kullanıcı **hangi dosyanın/parçanın niçin** modele eklendiğini görür,
tek tek **çıkarır** veya **sabitler**. Çıkarılan parça sonraki turlarda ve
özellikle **özet (compaction) yoluyla geri gelmez**.

## Öğe modeli

`providers/context-selection.js` saf katmandır (dosya/ağ/saat yok). Her öğe:

| Alan | Anlam |
|---|---|
| `id` | Kararlı kimlik (`file:src/a.js`, `attachment:notlar.txt` …) |
| `path` | Çalışma alanına göreli yol ya da ek adı |
| `kind` | `file` · `symbol` · `snippet` · `attachment` · `agents_md` · `memory` |
| `reason` | Gerekçe KODU (`user_selected`, `project_memory` …) |
| `source` | Nereden geldi (`context_files`, `workspace`, `attachment`, `git` …) |
| `tokens` | Tahmini maliyet (4 karakter ≈ 1 token; verilmişse o) |
| `pinned` | Kullanıcı sabitledi |
| `excluded` | Kullanıcı çıkardı (sabitlemeyi EZER) |

`reasonText(item)` gerekçe kodunu **düz Türkçe** cümleye çevirir. Tanınmayan
kodda boş metin değil, dürüst bir varsayılan (`Bağlama eklendi (gerekçe kaydı yok)`)
döner; UI her satırda bu cümleyi ve token sayısını gösterir.

## Doğrulama

- `validateItems`: tür/anahtar eksikliği ve **çift kayıt** (aynı yol) hata.
- `validateSelection`: hiçbir öğeyle eşleşmeyen **bilinmeyen yol** ve aynı
  anahtarın iki kez verilmesi raporlanır. Bilinmeyen yol koşuyu DÜŞÜRMEZ;
  ajan `context_selection` olayında `unknown_excluded` / `unknown_pinned`
  olarak yayınlar (sessiz yutma yok).
- `applySelection` saftır: girdi dizisini değiştirmez, kopyaya bayrak yazar.

## Kalıcılık

Ayrı bir depo yoktur. `selectionFromStore(store, chatId)` ve
`saveSelection(store, chatId, selection)` **enjekte edilen** mevcut
sohbet/ayar deposunu kullanır (`{get(key), set(key, value)}`, anahtar
`ctx-selection:<chatId>`). Renderer seçimi `chat.contextSelection` içinde
tutar ve mevcut `persist()` ile yazar. Depo yok/bozuksa boş seçim döner.

## Yürürlük (providers/agent.js)

1. **Montaj**: `request.context_selection` bir kez normalize edilir. Bağlam
   dosyaları aday → seçim → bütçe sırasıyla işlenir. Çıkarılan aday gövdeye
   girmez; yine de metni “içerik parmak izi” olarak saklanır.
2. **Her model çağrısı**: `sanitizeMessages` geçmişin KOPYASINI süzer —
   çıkarılan dosyayı okuyan `tool_call` argümanı boşaltılır, eşleşen
   `tool_result` sabit notla değiştirilir, düz metin/yol anmaları ve bilinen
   içerik satırları temizlenir. Ham geçmiş değişmez; her tur yeniden süzülür.
3. **Sistem istemi**: `AGENTS.md` ve `.remona/memory.md` çıkarıldıysa blok
   isteme hiç girmez; kalan metin son kapıdan (`stripExcluded`) geçer.
4. **Özet (çekirdek kural)**: `compactNow` özet GİRDİSİNİ (`olderText`)
   süzer; modelin döndürdüğü özet PAYLOAD'ı da süzülür; son pencere ve
   `firstUser` temizlenir. Böylece model çıkarılan içeriği özete yazsa bile
   checkpoint'e girmez. `invokeModelTurn` özet isteğini de kapsadığı için
   tekrar güvenlik ağı vardır.
5. **Sabitleme**: sabit öğeler bütçe döngüsünde ÖNCE yerleşir ve kırpılmaz;
   bütçe dolarsa önce sabit olmayanlar düşer. Küçültmeden sonra sabit bağlam
   bloğu checkpoint'in sonuna yeniden eklenir — özet onu yutamaz.

## Bütçe ve sınırlar

- Eski davranış korunur: toplam karakter tavanı 256 KB, öğe başına 256 KB.
- İsteğe bağlı `request.context_budget_tokens` verilirse token bütçesi de
  uygulanır. Sabit öğe bu tavanı aşabilir (bilinçli: kullanıcı sabitledi).
- Öğe listesi en çok 100 satır olarak renderer'a gider; içerik gönderilmez.
- Çıkarma yalnız yapısal kaynakları kapsar: bağlam blokları, `[Ek: …]`
  blokları, tool sonuçları ve yol/içerik anmaları. Kullanıcının serbest
  metnine sonradan elle yazdığı bir parça “hangi dosya” bilgisi taşımıyorsa
  kimlikle eşleştirilemez.

## UI

`renderer/app.js` içindeki mevcut bağlam paneli (`#ctxPop`) “Bağlam seçimi”
bölümü kazanır: her satırda yol, gerekçe, token; `Çıkar`/`Çıkarılanı geri al`
ve `Sabitle`/`Sabitlemeyi kaldır` düğmeleri. Düğmeler native `button`,
durum `aria-pressed` **ve** “sabit”/“çıkarıldı” metniyle yazılır. EN
anahtarları `shared/locales/en--dynamic.js` içindedir.

## Denetim

`node tools/contextsel-check.mjs` (ağsız, sahte uçlu gerçek koşular):
(a) çıkarılan dosya 3 turda yok; (b) özet girdisi + payload süzülür;
(c) sabit öğe bütçede korunur; (d) her öğede gerekçe; (e) geri alma içeriği
döndürür; (f) determinizm; (g) UI/i18n kaynak sözleşmesi. Kanıt, yakalanan
istek gövdeleridir; kod okuması değil.
