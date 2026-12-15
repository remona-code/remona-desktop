# E09 · Dil sunucusu pilotu (ajan tarafı)

> **Kapsam kararı (2026-12-14):** Editör UI entegrasyonu, renderer→main için
> yeni preload yöntemi gerektirir; proje yüzeyi **164/164** ve
> `sandboxwindow-check` bunu plan tavanı olarak kilitler. Bu yüzden E09 pilotu
> **ajan tarafında** uygulandı: ana süreçte LSP istemcisi + `lsp` aracı.
> Editör UI entegrasyonu ayrı bir yüzey/karar işidir; bu belge onu "tamam"
> saymaz.

Plan satırı: E09 "Dil sunucusu pilotu aç" — "TypeScript ve Python örneklerinde
tanı, tanıma git ve başvuru bul çalışır. Sunucu kapalıyken temel editör
çalışmayı sürdürür." (REMONA-PLAN.md §11 E09)

## 1. Ne çalışır

| Araç eylemi | Döndürdüğü |
|---|---|
| `lsp action:"status"` | TypeScript/Python sunucusu kurulu mu, hangi kaynaktan (config/PATH/node_modules), komut |
| `lsp action:"diagnostics", path:"src/a.ts"` | `file:line:col severity [code] message` (1-tabanlı) |
| `lsp action:"definition", path, line, column` | Tanım konumları `file:line:col` |
| `lsp action:"references", path, line, column` | Başvuru konumları `file:line:col` |

- Yalnız `.ts`, `.tsx`, `.py` kabul edilir; dosya **çalışma alanı içinde**
  olmalı (kök dışı ret).
- 2 MB üstü dosya sunucuya verilmez.
- Sunucu yoksa süreç **başlatılmaz**; araç açık hata ve kurulum komutu döndürür.
  Editör/ajan çalışmaya devam eder.
- Sunucu çökerse/zaman aşımına uğrarsa araç düşmez; hata metni döner.
- Araç tüm modlarda salt-okuma olarak sunulur (`plan` dahil).

## 2. Sunucu çözümleme (kanıt kapısı)

Sıra: `.remona/lsp.json` → `node_modules/.bin` → `PATH`.

```json
{
  "typescript": { "command": "typescript-language-server", "args": ["--stdio"] },
  "python": { "command": "pyright-langserver", "args": ["--stdio"] }
}
```

Varsayılan adaylar:

- TypeScript: `typescript-language-server --stdio`
- Python: `pyright-langserver --stdio`, sonra `pylsp`

Kurulum örnekleri:

```bash
npm i -g typescript-language-server typescript
npm i -g pyright
# ya da proje içi: npm i -D typescript-language-server pyright
```

Sunucu binary'si yoksa araç "kurulu değil" der; sahte bir süreç başlatıp sahte
tanılama üretmez.

## 3. Protokol

- stdio JSON-RPC, `Content-Length` çerçevesi.
- `initialize` → `initialized`; `textDocument/didOpen` (tam metin, sürüm 1);
  `textDocument/publishDiagnostics` beklenir; `textDocument/definition` ve
  `textDocument/references` (includeDeclaration:true).
- Sunucu istekleri (`workspace/configuration`, kayıt istekleri) `null` ile
  yanıtlanır; bilinmeyen istek de `null` (sessiz asılı kalma yok).
- İstek zaman aşımı 8 sn; sunucu çıkışında bekleyen istekler reddedilir.
- Kapanış: `shutdown` → `exit` → süreç sonlanana kadar kısa bekleme → gerekirse
  kill. Alt süreç `cwd` çalışma alanıdır.

## 4. Gerçek sunucu doğrulaması (2026-12-14, yerel geçici kurulum)

Sunucular `npm install --no-save --package-lock=false` ile kuruldu; `package.json`
ve `package-lock.json` **değişmedi**. Kurulum kalıcı değildir; temiz kurulumda
yoktur.

| Sunucu | Tanılama | Tanıma git | Başvuru bul |
|---|---|---|---|
| TypeScript 5.9.3 + typescript-language-server 6.1.0 | 1 tanılama (`TS2322`) | 1 tanım | 2 başvuru |
| Pyright 1.1.414 | 1 tanılama (`reportArgumentType`) | 1 tanım | 2 başvuru |

**URI eşleşmesi (kök neden):** TS sunucusu tanılamayı `file:///c%3A/…`
(küçük sürücü, yüzde-kodlu) yayınlıyor, açtığımız URI `file:///C:/…` idi; iki
URI aynı dosyayı gösterse de anahtar eşleşmiyor ve tanılama sessizce
kayboluyordu. `uriKey` artık Windows'ta çözülmüş yolu küçük harfe indirip
eşleştirir; TS tanılaması bu düzeltmeyle geldi. `tsc` fallback'i (LSP tanılaması
boşsa) güvenlik ağı olarak kalır; birincil yol LSP'dir.

## 5. Dürüst sınırlar

- **Editör UI entegrasyonu yok.** Tanılama alt çizgisi, F12/Shift+F12 ve
  editör içi gezinme bu pilotta yok; preload yüzeyi 164/164 dolu. Ajan aracı
  üzerinden tanı/tanım/başvuru çalışır; temel editör sunucusuz da çalışır.
- **Gerçek TS/Python sunucuları bu depoda kurulu değil.** Kapı sahte sunucuyla
  protokolü ve ürün kodunu sınar; gerçek sunucuyla TS/Python örneği koşmak
  için yukarıdaki kurulum gerekir. Bu doğrulanmadan "TS/Python çalışıyor"
  denmez.
- Yalnız `publishDiagnostics` (push) kullanılır; sunucu yalnız pull
  (`textDocument/diagnostic`) sunuyorsa tanılama boş dönebilir.
- Sunucu tanılama mesajları sunucudan gelir; içerik maskeleme bu katmanın işi
  değildir.
- Her araç çağrısı sunucuyu başlatıp kapatır (pilot); oturum önbelleği yoktur.

## 6. Kapı

```bash
node tools/lsp-check.mjs   # 22/22 · Electron'suz, sahte LSP sunucusu
```

Senaryolar: uzantı/dil eşlemesi, config/PATH/node_modules çözümleme, yok olan
config reddi, initialize/didOpen/publishDiagnostics, definition/references,
1-tabanlı normalize, yol hapsi, 2 MB tavanı, desteklenmeyen uzantı, sunucu
yok/çökme, preload yüzeyinin 164 kalması ve `lsp` aracının her modda salt-okuma
sunulması.
