# Birleştirme provası (D04)

`REMONA-PLAN.md` §11 · D04: **"İki ayrı geçen yamanın birleşik testi bozulunca
birleştirme durur ve sorunlu çift gösterilir."** Plan §05 "Paralel yürütme":
"Son yama hedef dalın güncel kopyasında birlikte sınanır."

Bu belge `providers/merge-rehearsal.js` sözleşmesini anlatır. Modül **ana
süreç** içindir; Electron, ağ, model çağrısı ve `git` komutu yoktur. Yapısal
çakışma sınıfları D02 `providers/write-conflicts.js`'ten, izinli kontrol koşumu
ve ortam kapısı C07 `providers/verify-clean.js`'ten AYNEN tüketilir; bu modül
kural kopyalamaz.

## 1. Girdiler

```js
const MR = require('./providers/merge-rehearsal');
const rapor = MR.rehearse({
  workspace: 'C:/proje',                 // taban hedef dal kopyası (salt okunur)
  a: { id: 'dal-a', patch: '*** Begin Patch…' },
  b: { id: 'dal-b', changes: { 'src/b.js': 'yeni içerik\n' } },
  commands: ['node tests/run.js'],       // YALNIZ bu komutlar koşar
  require: { files: ['tests/run.js'], tools: ['node'] },
  tmpdir: 'C:/Temp', keep: false, probeOrder: true,
});
```

| Girdi | Anlam |
|---|---|
| `workspace` | Taban çalışma alanı. Kopyalanır, **asla yazılmaz**. |
| `a`, `b` (ya da `sides`, `pair`) | İki değişiklik kümesi; `id` verilmezse `a`/`b`. |
| `patch` / `patch_text` / `patches` | `*** Begin Patch … *** End Patch` metni ya da metin dizisi. |
| `changes` / `files` | C07 biçimi: yol→içerik nesnesi, `[{path, content}]` ya da `[[yol, içerik]]`; `null` = sil. |
| `events` | Defter `tool_call` olayları; `write_file`/`edit_file`/`patch` C07 `opsFromEvents` ile çözülür. |
| `runId` + `chatId` | Defterden koşu okunur (varsayılan `providers/run-events.js`, enjekte edilebilir) ve koşu anlık görüntüsü varsa geri konur. |
| `snapshot` / `snapshotPath` | Koşu öncesi içerikler (`files`: yol→içerik\|null). C07 gibi önce geri konur, sonra değişiklikler uygulanır. |
| `node` | Plan düğümü. `writeScope`/`paths`/`moves`/`sharedSchema`/`changes`/`patch` D02 tanımına girer; düğümde gerçek değişiklik varsa uygulanır. |
| `ops` | Doğrudan C07 işlem listesi (write/delete/edit/patch); test/araç içindir. |
| `commands` | `verify-clean` izinli komut listesi. Boşsa prova `no_commands` ile durur. |
| `require` | C07 ortam kapısı: eksik dosya/araç/sürüm hiçbir komutu koşturmaz. |
| `keep` | Yalnız BAŞARILI birleşik kopyayı korur; başarısızlıkta yok sayılır. |
| `probeOrder` | `false` değilse A→B ve B→A ayrı kopyalarda denenir. |

## 2. Akış (6 adım)

1. **İki değişiklik kümesi çözülür** — defter/anlık görüntü yalnız okunur;
   sonuç deterministik bir D02 tanımı, C07 uygulama işlemleri ve dosya
   listesidir.
2. **Yapısal çakışma önce** — `write-conflicts.conflicts(a, b)` sınıfları.
   Çakışma varsa **hiç kopya oluşturulmaz, hiç komut koşmaz**; birleştirme
   durur (istisna: yalnız sıra duyarlılığını ölçmek için geçici deneme
   kopyaları; bunlar ürün değildir ve silinir).
3. **Taban kopyası** — düz dosya kopyası; `.git` ve sembolik bağlar
   kopyalanmaz (C07 ile aynı gerekçe). Tavan: 200.000 dosya / 1 GiB.
4. **Sabit sıra A→B** — her tarafın işlemleri sırayla uygulanır; ilk hatada
   durulur. `probeOrder` açıksa B→A ayrı kopyada denenir ve uygulanan
   dosyaların içerik özetleri karşılaştırılır.
5. **Her taraf tek başına** — A ve B ayrı taban kopyalarına uygulanır; izinli
   komutlar C07 `verify-clean` ile koşar. Bu, "her taraf kendi başına geçiyor
   mu" kontrolüdür; ortam kapısı ve B02 test sınıflandırması geçerlidir.
6. **Birleşik koşu** — A→B kopyasında aynı komutlar C07 ile koşar. İki taraf
   tek başına geçip birleşik koşu düşerse **birleştirme durur**; yarım/yeşil
   bir birleşik çalışma alanı üretilmez.

## 3. Çakışma sınıfları

| Sınıf | D02 kuralı (özet) |
|---|---|
| `same_file` | Eşit/dizin kapsayan/glob-kesişen yollar; büyük/küçük harf duyarsız. Bilinmeyen kapsam (`**`, mutlak, `..`, bozuk glob) her yazmayla çakışır. |
| `moved_file` | Bir taraf X'i siler/taşır, diğeri X'e ya da taşımanın hedefine yazar. |
| `shared_schema` | Aynı kilit dosyası, `schema/`/`migrations/` alanı, `*.schema.*` ya da açık `sharedSchema` globu. |
| `generated` | İki taraf da `dist/`, `out/`, `generated/` ya da `*.min.*` alanına dokunur. |

Sınıflar alfabetik ve tekrarsızdır. Dosya listesi, iki tanımda kesişen
yolların (kaynak, silme, taşıma uçları) tekilleşmiş halidir; hiçbiri
kesişmiyorsa sınıfın kapsadığı tüm yollar raporlanır. Motor muhafazakârdır:
şüphede çakışma der.

## 4. Birleşik test semantiği

- Her taraf için ayrı kopya + aynı `commands` + aynı `require`; `ok` yalnız
  C07 tüm kontrolleri yeşil gördüğünde `true` olur.
- Birleşik koşuda `verify-clean` `ok:false` ise ve iki kontrol de yeşilse
  sonuç `combined_test_failed` olur. `failures` her düşen kontrol için
  `{command, criterionId, exitCode, timedOut, testResult, skipped, reason,
  evidenceStatus}` taşır; böylece "sorunlu çift"in yanında **hangi komutun,
  hangi çıkış koduyla ve hangi test kanıtıyla** düştüğü görünür.
- `testResult.evidence !== 'pass'` (sıfır test, yalnız atlanan test,
  ayrıştırılamayan özet) çıkış kodu 0 olsa bile düşüş sayılır (B02).
- Bir taraf tek başına düşerse neden `control_failed` olur; bu durumda
  birleşik koşunun sonucu "her taraf geçiyordu" iddiasını taşımaz.

## 5. Durdurma kuralı ve çıktı

Başarısızlıkta birleşik çalışma alanı ÜRÜN DEĞİLDİR: geçici kopyalar silinir,
`mergedWorkspace` boş döner. `keep` yalnız `ok:true` ile anlamlıdır.

| Neden | Çıktı | Anlam |
|---|---|---|
| `merge_conflict` | `{pair, files, classes}` | D02 yapısal çakışma; kopya/komut yok. |
| `apply_failed` | `{pair, files, error:{side,path,message}}` | Bağlam uyuşmazlığı; metinsel çakışma sanılmaz. |
| `combined_test_failed` | `{pair, files, failures:[…]}` | Her taraf geçti, birleşik düştü; durur. |
| `control_failed` | `{pair, controlFailures:[…]}` | En az bir taraf tek başına geçmedi. |
| `no_commands` / `no_changes` | `{pair}` | Doğrulanacak komut ya da uygulanabilir değişiklik yok; sessiz yeşil yok. |
| `ok` | `{ok:true, mergedWorkspace, results, controls, orders}` | Tüm kontroller geçti. |

`ok:true` raporunda `mergedWorkspace` birleşik kopyanın yoludur;
`workspace.cleaned=true` ise kopya (keep verilmediği için) silinmiştir.
`workspace.kept` gerçek durumu söyler.

### Sıra duyarlılığı

`probeOrder` açıksa A→B ve B→A sonuçlarının uyguladığı dosya özetleri
karşılaştırılır:

- ikisi de uygulanır ve aynı bayt → `orderSensitive:false`;
- ikisi de uygulanır ama farklı bayt → `orderSensitive:true`;
- biri uygulanır, diğeri uygulanamaz → `orderSensitive:true`;
- ikisi de uygulanamaz → `orderSensitive:null` (karar yok).

Yapısal çakışmada bile sıra denemesi raporlanır; ancak sonuç yine
`merge_conflict` olarak DURUR ve hiçbir deneme kopyası ürün sayılmaz.

## 6. Okuma yolu ve CLI

```js
MR.summary(rapor)       // geçici yol taşımayan deterministik özet
MR.fingerprint(rapor)   // summary JSON'unun FNV-1a özeti
```

```bash
node providers/merge-rehearsal.js --workspace ./proje \
  --a '{"id":"a","changes":{"src/a.js":"…"}}' \
  --b '{"id":"b","patch":"*** Begin Patch…"}' \
  --command "node tests/run.js" --json
```

- `--a`/`--b` JSON metni ya da `@dosya.json` alır.
- `--plan plan.json --pair a,b` iki plan düğümünü taraf yapar (düğümde
  `patch`/`changes` yoksa `no_changes` ile durur; uydurma değişiklik yok).
- `--json` tam raporu basar; çıkış kodu `ok` ise 0, değilse 1'dir.

## 7. Sınırlar (dürüstçe)

- **`git` yok**: hedef dal, çağıranın verdiği taban kopyadır; çalışma ağacı
  indeksi/dal durumu okunmaz. VCS güvenlik ağına güvenilmez.
- Yapısal sınıflar D02'nin muhafazakâr kurallarıdır; glob kesişimi "kesin dil
  kesişimi" değildir. Kaynak → üretilen kod BAĞI bilinemez.
- Yama bağlam uyuşmazlığı `apply_failed`'dır; iki taraf aynı dosyaya
  dokunuyorsa zaten `same_file` ile önce durulur.
- Sıra duyarlılığı yalnız uygulanan dosyaların baytlarıyla ölçülür; komutun
  sıraya göre farklı davranması bu modülün kapsamı dışındadır.
- Komutlar C07'nin ortam kapısına ve B02 sınıflandırmasına tabidir; işletim
  sistemi düzeyinde ağ yalıtımı YOKTUR (ayrı sandbox işi).
- `snapshotPath` çağıranın verdiği yolu okur; çalışma alanı dışına YAZILMAZ.
- Tüm geçici alanlar `tmpdir` altında `remona-merge-rehearsal-*` olarak açılır;
  varsayılan olarak silinir. Özgün çalışma alanı yalnız okunur.

## 8. Kapı

`tools/mergerehearsal-check.mjs` (NIGHTLY; statik, Electron'suz, ağsız):
(a) çakışmayan çift, (b) aynı dosyaya kesişen yamalar, (c) her taraf geçerken
birleşiğin düşmesi, (d) sıra duyarlılığı, (e) özgün alanın bayt aynı kalması,
(f) determinizm, (g) bağlam uyuşmazlığı, (h) CLI.

```bash
node tools/mergerehearsal-check.mjs
```
