# Ekrandaki öğeyi göreve çevir (D14)

Plan §11 D14 kabulü: **“Seçilen öğe ekran genişliği, erişilebilir adı ve yeniden
üretim adımlarıyla kaydolur. Hassas alan görüntüden çıkarılır.”**

Tek kural kaynağı `providers/element-task.js`tir (saf; yalnız `crypto`/`fs`/`path`
ve B08 `providers/redact.js`). Ağ, Electron ve tarayıcı başlatma YOKTUR; canlı
yakalama çağıranın (renderer/browser.js + browser/observe.js) işidir.

## Girdi

Tarayıcı seçimi (metavar + adımlar + maskeli görüntü başvurusu):

```js
{
  selector: '#checkout > button.pay',
  role: 'button',
  accessibleName: 'Ödemeyi tamamla',   // yoksa text/label yedeği
  tag: 'button',
  viewport: { width: 1280, height: 800 },
  url: 'http://localhost:3000/cart',
  steps: [
    { action: 'goto', target: 'http://localhost:3000/cart' },
    { action: 'click', target: '#checkout > button.pay' },
  ],
  field: { type: 'password', autocomplete: 'current-password' },
  screenshot: { maskedRef: '/shots/element-task/masked.png', masked: true },
  twoWidths: { widths: [390, 1280], sourceHash: 'src1-…' }, // C09 varsa
  chatId: 'chat-…',
}
```

## Çıktı

`{ ok, status: 'complete' | 'incomplete', record|null, reasons[], masked[], derived }`

- **complete** → kayıt üretilir.
- **incomplete** → kayıt ÜRETİLMEZ; gerekçeler yazıyla döner (tahmin edilmiş
  görev yok). Eksik seçici/rol/erişilebilir ad/görünüm/adım/görüntü bu yolu açar.

Kayıt şeması (`schema: 1`):

```js
{
  schema: 1,
  taskId: 'etask1-<16 hex>',           // içerikten türetilir
  title: 'Ödemeyi tamamla',
  element: { selector, role, accessibleName, tag, derived },
  viewport: { width, height },
  steps: [{ action, target, value? }],
  evidence: { twoWidths, screenshotRef, masked, maskedFields },
  sourceHash: '',
  chatId: 'chat-…'                     // yalnız verildiyse
}
```

## Kurallar

1. **Erişilebilir ad önceliklidir.** `accessibleName` yoksa `label`/`text`
   yedeği kullanılır ve `element.derived = true` işaretlenir. İkisi de yoksa
   `name_missing` gerekçesiyle `incomplete`.
2. **Hassas alan görüntüden çıkarılır.** Sınıflandırıcı: `type=password`,
   `type=hidden`, `autocomplete` `cc-*` / `one-time-code` /
   `current-password` / `new-password` ve adı sır desenine uyan alanlar
   (parola/şifre, cvv, kart numarası, token, OTP, doğrulama kodu, API key …).
   Hassas alan varsa kayıt YALNIZ `masked: true` işaretli görüntü
   **başvurusunu** taşır; ham `dataUrl`, alan değeri ve serbest metin kayda
   girmez. Maskesiz görüntü `screenshot_unmasked` ile reddedilir.
   `masked[]` neyin maskelendiğini adlandırır (`{field, reason}`).
3. **Adımlar** verilen sırada korunur, birebir tekrarlar atılır; her adımda
   `action` + `target` zorunludur. Hassas öğeye yazılan değer `[MASKED]` olur
   ve ham değer kayıttan + yazılan dosyadan silinir (SENTINEL kuralı).
4. **C09 bağı.** Seçim iki genişlikli kayıttan geldiyse `twoWidths` tam olarak
   `[390, 1280]` + `sourceHash` olmalıdır; eksik/çelişkili bağ `incomplete`dır
   (`two_widths_invalid`, `source_unbound`, `source_mismatch`).
5. **Determinizm.** `taskId = etask1-` + gövdenin sha256 ilk 16 hex’i. Saat
   modüle girmez; aynı girdi aynı kaydı ve kimliği üretir.

## Arayüz

`renderer/browser.js` öğe seçicisi seçimden sonra bir önizleme açar:
seçici · erişilebilir ad (türetilmişse yazıyla) · görünüm · adımlar · hassas
alan uyarısı. **“Seçimi göreve çevir”** native `<button>`dır (Tab/Enter/Space,
görünür odak halkası; Esc önizlemeyi kapatır).

Düğme:
1. görünür kareyi yakalar; hassas alan seçildiyse `canvas.fillRect` ile kareyi
   karartır ve yalnız maskeli kareyi `browserSaveShot` ile diske yazar;
2. görüntü alınamazsa görev KURMAZ (kanıtsız görev uydurulmaz);
3. kaydı mevcut görev yoluna teslim eder: `onElementTask` kancası bağlıdır
   (`renderer/app.js` → `elementTask:save` IPC → ana süreçte `buildTask` +
   `saveTask`; çalışma alanı sohbet kaydından çözülür). Kayıt kurulamazsa
   görev metni besteciye (`onSendToChat`) düşer ve hata görünür kalır. Ham
   değer ve ham görüntü iki yola da girmez.

`exec('selection')` ve kontrol ucu `GET /selection` YALNIZ metavar döndürür:
`{selector, role, accessibleName, tag, viewport, url, sensitive, steps}` —
adımlarda `value` yoktur. `browser/observe.js` aynı beyaz listeyle saklar.

### Canlı yakalama boşluğu (dürüstçe)

Bu depoda iki genişlikli canlı yakalama arayüzü ve panelden pano yazma yolu
YOKTUR (D05 panosu salt-okurdur; yazma `team_task_create` model aracınındır).
Bu yüzden:

- `twoWidths` bağı bugün yalnız çağıran C09 kaydı sağladığında kurulur; panel
  kendi başına 390+1280 yakalamaz, seçimin yapıldığı görünümü kaydeder.
- Panel düğmesi kaydı `onElementTask` kancasına verir; kanca **bağlıdır**
  (`elementTask:save` IPC). Kayıt ana süreçte `buildTask`/`saveTask` ile
  doğrulanır, sohbetin çalışma alanına yazılır; kurulamazsa görev metni
  besteciye düşer. Pano yazımı (`team_task_create`) hâlâ model aracıdır.
- Kapı canlı tarayıcı açmaz; masking sözleşmesi sentetik girdilerle ve kaynak
  sözleşmesiyle ölçülür.

## Kapı

```bash
node tools/elementtask-check.mjs          # çevrimdışı; sentetik seçimler
npm run check:elementtask
```

Kapı NIGHTLY kademesindedir (UI yakını + ölçülen süre); Electron/CDP/ağ yoktur.
