# Temiz kopyada doğrula (C07)

`REMONA-PLAN.md` §11 · C07: **"Aynı yamayı yeni çalışma alanına uygulayıp
yalnız izinli kontrolleri çalıştırır. Uyumsuz ortam açık sonuç verir."**

Bu belge `providers/verify-clean.js` sözleşmesini, kopyalama/yeniden oynatma
kurallarını, ortam uyumsuzluğu kararını ve CLI/masaüstü yüzeyini anlatır.
Modül **ana süreç** içindir; model çağrısı, ağ isteği ve `git` komutu yoktur.
Kabul ölçütlerinin kendisi C01 (`providers/criteria.js`), kanıt kaydı C02
(`providers/evidence.js`), yama uygulama `providers/patch.js` üzerindedir —
bu modül kural KOPYALAMAZ, onları tüketir.

## 1. Akış (5 adım)

1. **Taze kopya** — taban çalışma alanının dosya ağacı `os.tmpdir()` altında
   `remona-verify-clean-*` dizinine düz dosya kopyasıyla alınır.
2. **Yalnız koşunun değişikliği** — koşu yolu: defterdeki (`run-events`)
   `tool_call` olaylarından `write_file` / `edit_file` / `patch` çağrıları
   `seq` sırasıyla yeniden oynatılır. Başlangıç içeriği
   `.remona/snapshots/<chatId>/<runId>.json` anlık görüntüsünden geri konur.
   Açık küme yolu: `changes` (yol→içerik, `null` = sil) ve/veya `patch`
   (`*** Begin Patch …`) doğrudan kopyaya uygulanır. Ajan ÇALIŞMAZ.
3. **Yalnız izinli kontroller** — `commands` (CLI `--command`, yinelenebilir)
   verilmişse YALNIZ o liste koşar. Verilmemişse defterdeki zorunlu kabul
   ölçütlerinden türetilir: yalnız ilk sözcüğü bilinen koşucu olan (`node`,
   `npm`, `pnpm`, `pytest`, `cargo`, `go`…) testRef'ler komuttur.
   `tests/a.test.js::ad` gibi **test kimlikleri ve serbest metin koşum
   tarifleri KOMUTA ÇEVRİLMEZ**; sonuçta `not_a_command` olarak açıkça
   atlanır. Her komut zaman aşımıyla (varsayılan 120 sn) koşar.
4. **Kanıt** — dört kapsam özeti hesaplanır ve her koşan kontrol için C02
   kaydı üretilir; kayıt aynı kapsamla karşılaştırılır (`evidenceStatus`).
5. **Karar** — `ok` yalnız tüm adımlar temizse `true` olur. Ortam
   uyumsuzluğu, uygulanamayan yama, atlanan ölçüt ve sıfır test yeşile
   çevrilmez.

## 2. Kopyalama seçimi ve sınırlar

- **Düz dosya kopyası** bilinçlidir: `git` komutu çalıştırılmaz (VCS güvenlik
  ağına güvenilmez), çalışma ağacı/indeks durumu doğrulamayı etkilemez.
- `.git` dosya/dizini **kopyalanmaz** (her derinlikte): doğrulama komutları
  git internals'a ihtiyaç duymaz; kopya küçük ve yazma etkisiz kalır.
- **Sembolik bağlar kopyalanmaz** (kök dışına yazma riski); atlanan bağ sayısı
  `workspace.symlinks` alanında açıkça yazılır.
- Tavan: 200.000 dosya / 1 GiB. Aşılırsa yarım kopyayla doğrulama YAPILMAZ
  (`copy_failed`).
- Özgün çalışma alanına YAZILMAZ; geçici kopya `keep`/`--keep` verilmedikçe
  silinir (`workspace.cleaned`).

## 3. Yama yeniden oynatma

| Defter olayı | Davranış |
|---|---|
| `write_file` | Tam içerik yazılır. |
| `edit_file` | `old_string` → `new_string`; `replace_all` yoksa old_string BENZERSİZ olmalı; CRLF/LF farkı dosyanın biçimine çevrilerek denenir. |
| `patch` | `providers/patch.js` ayrıştırır ve bağlamla eşler; Add/Delete/Update/Move semantiği ajan aracının aynısıdır ve yama ATOMİKTİR. |
| `tool_result.is_error` | Çağrı atlanır (koşu onu uygulamadı). |

Sıra: açık değişiklik kümesi → açık yama → defter işlemleri. İlk hata
`apply_failed` ile DURUR; sonraki işlemler öncekine dayanabileceği için yarım
zincir doğrulanmaz. Defterdeki `done.files_changed` / `meta.agent.files_changed`
listesindeki bir yol hiçbir işlem/anlık görüntüyle kapsanmıyorsa
`changes.unreconstructed` dolar ve varsayılan `strict` modda `ok:false` olur
(`strict:false` yalnız uyarıya düşürür — varsayılan değildir).

**Kirli kullanıcı düzenlemesi taşınmaz:** anlık görüntüsü olan her dosya önce
koşu ÖNCESİ içeriğine döner, sonra yama yeniden uygulanır. Koşudan sonra
kullanıcının aynı dosyada yaptığı düzenleme kopyada görünmez; koşunun kendi
sürümü görünür. Anlık görüntü yoksa `write_file` yine kurulur; `edit_file`
tabanda eşleşmezse açık `apply_failed` döner (uydurma yok).

Sınır: `bash` ile yapılan değişiklikler defterde araç argümanı olarak yoktur ve
anlık görüntü kapsamı dışındadır; bu yollar `unreconstructed` olarak görünür.

## 4. İzinli kontroller ve ağ

- `commands` verilmişse yalnız onlar koşar; başka komut ÇALIŞMAZ.
- Her komut `spawnSync(shell:true)` ile geçici kopyada (`cwd` = kopya kökü)
  koşar; zaman aşımı zorunludur (`--timeout`, 1–600 sn).
- Alt sürece sır taşıyan ortam değişkenleri (TOKEN/SECRET/API_KEY…) GEÇMEZ;
  `CI=1`, `NO_COLOR=1`, `REMONA_VERIFY_CLEAN=1` eklenir, `NODE_OPTIONS`
  taşınmaz. Modülün kendisi AĞ KULLANMAZ.
- **Ağ yalıtımı işletim sistemi düzeyinde ZORLANMAZ**: izinli komut ağa
  çıkabilir. C07'nin sözleşmesi "yalnız izinli komut"tur; tam ağ yalıtımı ayrı
  sandbox işidir (plan §05 "Güvenilmez kod için ayrı, tek kullanımlık yürütme
  ortamı").
- Komutun aracı bulunamazsa (ENOENT / çıkış 127 / "command not found")
  `tool_missing` ortam hatası eklenir.
- Test komutu tanınırsa B02 kararı ZORUNLUDUR: sıfır test, yalnız atlanan test
  ve ayrıştırılamayan özet çıkış kodu 0 olsa bile `check_failed` olur.

## 5. Ortam uyumsuzluğu kuralı

`require` ile beklenenler verilir:

```js
require: {
  files: ['tests/run.js'],          // kopyada bulunması zorunlu göreli yollar
  tools: ['node', 'pytest'],        // PATH'te bulunması zorunlu araçlar
  environment: { platform: 'win32' } // beklenen ortam değerleri (tam eşleşme)
}
```

- Eksik dosya → `file_missing`, eksik araç → `tool_missing`, farklı değer →
  `environment_mismatch` (`key`, `expected`, `actual` ile).
- Herhangi bir uyumsuzlukta **hiçbir komut koşmaz**, her planlı kontrol
  `skipped:true / reason:'environment_mismatch'` olur, `evidence` BOŞ kalır ve
  `ok:false` döner. Sessiz "geçti" yoktur.
- `environment.digest` (`env1-…`) node/platform/arch + doğrulanan araç
  varlıkları + çağıranın eklediği alanlardan üretilir (makineye özgü YOL
  girmez; özet kararlıdır).

## 6. Kanıt kayıtları

`providers/evidence.js` ile her koşan kontrol için:

| Alan | Kapsam |
|---|---|
| `sourceHash` (`src1-…`) | Değişen dosyaların kopyadaki NİHAİ içerikleri; silinen/eksik dosya `\0eksik:` işareti taşır. |
| `patchHash` (`patch1-…`) | Yeniden oynatılan işlemlerin kararlı metni (sıra duyarlı). |
| `testHash` (`test1-…`) | `criteria_scope.testPaths` dosyalarının kopyadaki içerikleri. |
| `environmentHash` (`env1-…`) | Ortam değerleri (bkz. §5). |

- `criterionVersion`: koşu ölçütüne bağlıysa maddenin sürümü, açık komutsa 1.
- Sonuç B02'den gelir: `pass` → `passed`, `fail` → `failed`, diğer →
  `unknown`; test olmayan komut da `unknown` olur (uydurma `passed` yok).
- `result.evidenceStatus`: koşan kontrol `valid`, koşmayan `missing`.
  Kayıt `evidence.validate` ile yeniden doğrulanabilir (`evidenceId` içerikten
  türetilir).
- Modül saat kullanmaz: `recordedAt` yalnız çağıran verirse yazılır. Aynı girdi
  aynı sonucu verir (rastgele geçici dizin yolu `workspace.copy` tek istisnadır).

## 7. CLI

```
remona verify <runId> [--dir <çalışma alanı>] [--chat <sohbet>]
              [--command "<komut>"]... [--timeout <ms>] [--keep] [--json]
```

- `--command` **yinelenebilir**; verilmezse zorunlu ölçütlerin komut olabilen
  testRef'leri kullanılır. Test kimliği komut sayılmaz.
- `--keep` geçici kopyayı korur (inceleme); varsayılan siler.
- Çıkış kodu: `0` temiz, `1` temiz değil/uyumsuz ortam, `2` kullanım hatası.
- `--json` tek satır tam rapor yazar (`ok`, `reason`, `environment`, `changes`,
  `results`, `evidence`, `workspace`).

Örnek:

```
remona verify run-123 --dir . --command "node tools/cleancopy-check.mjs" --json
```

## 8. Masaüstü IPC kancası

Ayrı HTTP ucu EKLENMEDİ. Masaüstü ana süreci aynı modülü doğrudan çağırır:

```js
const { verifyClean } = require('../providers/verify-clean');
const report = verifyClean({ workspace, runId, chatId, commands, keep });
```

`verifyClean` SENKRONDUR: komutlar `spawnSync` ile koşar. Uzun kontrollerde ana
süreç olay döngüsünü bloklamamak için çağrı bir yardımcı sürece/worker'a
taşınmalıdır; modülün giriş/çıkış sözleşmesi CLI ile aynıdır. Geçici kopya ve
kanıt kayıtları çağırana döner; kalıcı yazma çağıranın kararıdır.

## 9. Denetim

```
node tools/cleancopy-check.mjs
```

Çevrimdışıdır; gerçek geçici çalışma alanı ve gerçek defter dosyaları kullanır,
`runCommand`/`which`/`readRun` enjeksiyonunu da sınar. Özgün çalışma alanının
önce/sonra SHA-256 fotoğrafı her senaryoda BAYT AYNI kalmalıdır.
