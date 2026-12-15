# Ölçütten koda ve teste geçiş (C04)

`REMONA-PLAN.md` §11 · C04: **"Kabul maddesinden ilgili satıra ve teste iki
etkileşimde ulaşılır. Silinmiş satırda eski sürüm açılır."**

Bu belge `providers/criterion-targets.js` sözleşmesini, sonuç kartındaki iki
etkileşimli yolu ve "satır uydurma yok" kuralını anlatır. Çözümleyici saf
çekirdektir: DOM, Electron, ağ ve saat kullanmaz. Node'da dosyaları `fs` ile
okur; renderer'da dosya içerikleri `fsPreview` ile önceden toplanır ve saf
fonksiyona `files` haritası olarak verilir.

## 1. Girdi ve çıktı

```js
targetsFor({
  report,        // C01 raporu: {items:[…]} ya da meta.criteria {criteria, report}
  run,           // { timeline|parts|events|toolCalls, criteriaScope, filesChanged,
                 //   chatId, runId }
  workspace,     // Node'da dosya okumak için (isteğe bağlı)
  files,         // { 'src/a.js': 'içerik', 'tests/x.test.js': null } (renderer)
  snapshot,      // {files:{…}} — verilmezse .remona/snapshots/<chat>/<run>.json
})
```

Her ölçüt için dönen kayıt:

```js
{
  criterionId: 'K1',
  source: { file, line, snippet, deleted? } | null,
  test:   { file, line, snippet } | null,
  oldVersion: { file, content, line } | null,
  missing: [ 'source:ambiguous', 'test:file-missing', … ]
}
```

`missing` boş değilse hedefin neden çözülemediğini söyler; hedef yine de
`null` kalır. Panel bu nedenleri Türkçe sözcükle yazar.

## 2. Eşleme kuralları (5 satır)

1. **Kaynak adayları** koşunun `write_file`/`edit_file`/`patch` çağrıları +
   C02 `criteria_scope.sourcePaths/patchPaths` + `files_changed` listesidir.
2. **Dosya seçimi** sırayla: ölçüt metninde geçen yol → `forbidden-path`
   glob'una uyan tek aday → C02 kaynak kapsamındaki tek aday → test olmayan
   tek aday → toplamda tek aday. Birden çok aday **belirsizdir**.
3. **Satır** ilk değişen hunk'ın satırıdır: `write_file` önce/sonra farkından,
   `edit_file` `old_string/new_string` bloğunun dosyadaki konumundan, `patch`
   hunk'ının bağlamından. Tek eşleşme şarttır.
4. **Silinen satır**: yalnız silme içeren hunk'ta `source.line` ESKİ dosyadaki
   silme satırıdır; `oldVersion.content` koşu öncesi anlık görüntüdür
   (`.remona/snapshots/<chatId>/<runId>.json`).
5. **Test**: `dosya::ad` → test dosyasında ad aranır; `dosya:satır` → o satır;
   düz yol → satır 1; glob → tek eşleşme; yol içermeyen ad → C02 test
   kapsamındaki dosyalarda aranır. Bulunamazsa `null` + neden.

### Neden `null` döner?

| Neden | Anlamı |
|---|---|
| `source:none` | Koşuda değişen dosya yok. |
| `source:ambiguous` | Birden çok dosya eşleşiyor; hangisi olduğu bilinmiyor. |
| `source:file-missing` | Dosya çalışma alanında yok/okunamadı. |
| `source:no-change-record` | Dosya kapsamda ama write/edit/patch kaydı yok. |
| `source:unmapped` | Hunk dosyada tek olarak bulunamadı. |
| `source:unchanged` | Kayıt var, içerik değişmemiş. |
| `source:deleted-no-snapshot` | Satır silinmiş ama eski içerik yok. |
| `test:none` | Ölçütte test başvurusu yok. |
| `test:file-missing` | Test dosyası yok. |
| `test:ambiguous` | Ad/glob birden çok yere uyuyor. |
| `test:name-not-found` | Dosya var, aranan test adı yok. |
| `test:unresolved` | `testRef` çözümlenemedi. |
| `old:missing-snapshot` | Değişiklik var ama eski sürüm kaydı yok. |
| `snapshot:missing` | Anlık görüntü dosyası okunamadı. |

## 3. Sonuç kartı: iki etkileşim

1. **Kabul maddesi satırı** bir `<button>`'dır (`data-rc-crit`). Tıklama
   paneli açar; `aria-expanded`/`aria-controls` durumu taşır. Kartta aynı anda
   tek hedef paneli açıktır (akordeon).
2. **Panelde tam iki yuva** vardır: **"Kod satırı"** ve **"Test"**. Yuva gerçek
   hedef taşıyorsa `<button data-rc-target="source|test">` olur ve
   `dosya:satır` + snippet yazar. Hedef çözülemediyse aynı yuva
   `role="note"` olarak nedeni yazar; tıklanabilir sahte hedef çizilmez.
3. **Hedefe tıklama** mevcut düzenleyici yüzeyini (`modalFile` + `editor.js`)
   o satırda açar. Yeni bir düzenleyici eklenmedi; yan panelde satır vurgusu
   olmadığı için modal yol seçildi.
4. **Silinen satırda** hedef, `oldVersion.content` ile SALT OKUNUR açılır;
   bilgi satırı "eski sürüm — silinen satır · dosya:satır · salt okunur" yazar
   ve yüzey `data-old-version="1"` taşır.

### Klavye ve erişilebilirlik

- Madde satırları ve hedefler native `<button>`'dır: Tab odaklar, Enter/Space
  açar. Ek bir tuş eşlemesi gerekmez.
- Esc **önce açık hedef panelini** kapatır; panel yoksa açık satırları, sonra
  kartı katlar. Odak madde düğmesinde kalır.
- Odak halkası `.rc-crit:focus-visible` / `.rc-target:focus-visible` ile
  görünür. Panel `hidden` iken CSS de gizler (`aria` ile tutarlı).

## 4. Renderer bağlantısı

- `index.html` değiştirilmedi: modül ilk ihtiyaçta `app.js` tarafından
  `<script src="../providers/criterion-targets.js">` ile yüklenir.
- Panel ilk açılışta `filesNeeded()` ile gereken yolları alır (test dosyaları
  önce), `fsPreview` ile okur; eksik dosya `null` olarak verilir. Anlık görüntü
  de aynı yolla okunur. Sonuç panelde önbelleklenir (oturumluk).
- C02 defter olayları (`criteria_scope`, `criteria_evidence`) canlı akışta
  `msg.meta.criteriaScope/criteriaEvidence` alanlarına yazılır; defterden
  kurtarılan kart da aynı alanları taşır.

## 5. Sınırlar ve güvenlik

- Çözümleyici çalışma alanı DIŞINDAN dosya okumaz (`..` ve kök dışı mutlak yol
  reddedilir).
- Anlık görüntü en fazla 2 MiB okunur; daha büyükse eski sürüm yok sayılır
  (uydurma içerik yazılmaz). Masaüstünde anlık görüntü `fsPreview` ile okunur
  ve bu yol 512 KB'da kırpar; daha büyük snapshot `snapshot:missing` sayılır.
- Aynı aday iki kez geçerse tekilleştirilir; aday sayısı 400 ile sınırlıdır.
- `write_file` tüm dosyayı yazdığı için eski içerik yokken satır 1'dir
  (`wholeFile`); bu, aracın değişiklik kapsamının başlangıcıdır, hunk tahmini
  değildir.
- Değişiklik yalnız `bash` ile yapılmışsa satır eşlenemez (`source:no-change-record`
  ya da `source:none`); bu bilinçli sınırdır.

## 6. Denetim

```bash
node tools/criterionnav-check.mjs
```

Kapı çevrimdışıdır: geçici çalışma alanlarında gerçek dosyalar + crafted
defter/anlık görüntü kullanır. Senaryolar: değişen dosya → doğru satır, silinen
satır → snapshot'tan eski sürüm, patch silme → eski sürüm, belirsiz → null +
neden, eksik test → null + neden, ad-yalnız `testRef`, `files` haritası
(renderer yolu), iki etkileşim yolunun yapısal ölçümü, klavye/Esc ve sözlük
akışı. Son satır `N/M geçti` biçimindedir.
