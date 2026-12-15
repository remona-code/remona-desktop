# reMona — Tasarım Sistemi (DESIGN.md)

Tek tema: karanlık (açık tema `html[data-theme="light"]` ile aynı tokenların
siyah-alfa karşılığıdır). Tüm görsel kararlar `styles.css` içindeki `:root`
değişkenlerinden türer; bileşenler bu tokenları kullanır, sabit renk yazmaz.

Palet reMona karanlık temasından uyarlanır (tailwind `neutral` + `sky` marka);
yüzeyler koyudan açığa dört katman, çerçeveler beyazın %6.5-14'ü, metin
`#ececec` hiyerarşisi, vurgu `sky`. Durum renkleri green/yellow/red-500.

## İlkeler

1. **Derinleştir + sadeleştir** — yetenek artar, yüzey sadeleşir.
2. **Aşamalı açıklama (progressive disclosure)** — güçlü kontroller popover /
   sekme / menü arkasında durur; varsayılan görünüm yalnız günlük işi gösterir.
3. **Tek ikon sistemi** — emoji de metin simgesi de yok (`✗` `✓` `≈` dâhil);
   her simge `icons.js` içindeki inline SVG'dir ve `currentColor` ile çizilir.
   Statik HTML'de `<i data-icon="…" data-icon-size="…"></i>`, JS'te
   `ReMonaIcons.svg(name, size)` (eski ad `RemonaIcons` aynı nesnedir).
   Boyutlar **rem**'dir (`data-icon-size` 16px kökteki karşılığıdır: 14 → 0.875rem);
   kök yazı boyutu büyürse ikonlar birlikte büyür. Durum simgesi metne
   gömülmez, durumun kendisinden türer (toast: `ok`/`err` → ✓/!, satır
   mesajları: `true`/`false`/`null` → ✓/!/simgesiz). Marka işareti ayrı:
   `ReMonaIcons.mark(size)` (bkz. Ölçüler · marka işareti).
3b. **Simge ancak iki işi varsa yerleşir.** (a) Simgenin kendisi etikettir —
   ikon düğmesi, `title`/`aria-label` ile; (b) metin tek başına anlatmaz —
   izin modu, boş durum kartı, araç satırı, uyarı bandı, marka. Etiketinin
   yanında kendini TEKRAR eden ikon gürültüdür ve gider: ikonun önündeki
   cümle zaten o şeyi adıyla söylüyorsa (menü satırı, gezinme satırı,
   bilgi kartı, "N kaynak", "Terminal", "Arşivi göster") o ikon yazılmaz.
   Bu yüzden **menüler ve gezinmeler metin-only'dir** — `#headerMenu`,
   `#folderMenu`, `#shareMenu`, `#accountMenu`, `#spMenu`, `#bpTabMenu` ve
   Ayarlar'ın sol gezinmesi ikon sütunu taşımaz; ikon sütunu ancak her
   satırın AYNI ikonuyla ayrımı anlatmadığı, gerçekten ayrım taşıyan
   listelerde (izin modu, Ekle menüsü, boş durum kartları, palet) durur.
   Simge HARİTAMADA kullanılmıyorsa `P`'den de silinir — ölü kayıt kalmaz
   (2026-10-13'te 58 → 52: `keyboard` `arrow-right` `sliders` `palette`
   `cube` `duplicate` `approx`).
4. **Yeni görünür buton eklemeden yeni özellik** — komut paleti ve popover'lar
   tercih edilir. Aynı bilgi iki yerde yazılmaz (ör. bağlantı durumu yalnız
   çevrimdışı bandında ve Ayarlar → Model ayarları'nda; model adı ve seçimi
   yalnız bestecideki çalıştırma rozetinde — üst çubukta MODEL YAZILMAZ).
5. **Yüzey + çerçeve + gölge** — zemin değişimi tek başına yükselti anlatmaz:
   yüzen öğeler (`--sh-*`) gölgeyle zeminden ayrılır.
6. **Premium katman** — her kabarık yüzey üç işareti birlikte taşır: üstten gelen
   ince ışık (`--sheen`), çok düşük yoğunluklu dikey gradyan (`--surface`) ve
   geniş yumuşak gölge (`--sh-lift`). Vurgu halesi (`--glow`) yalnız odak,
   seçili satır, birincil eylem ve marka anlarında yanar — her yere dağıtılmaz.
   Yüzen katmanlar (menü, modal, palet, toast, başlık çubuğu) camdır:
   `--glass` + `backdrop-filter: var(--blur)`.
7. **Hareket tek eğriden** — tüm geçişler `--ease` (0.22, 0.8, 0.24, 1) ve
   120-200ms; basma `translateY(1px)`, hover'da kartlar en fazla 2-3px kalkar.
   Akan içerik "nefes alır" (opacity 0.35↔1), süs amaçlı animasyon yok.
8. **Seçilebilirlik beyan edilir** — ekranda kopyalanabilir/serbest seçim
   alanı **yalnız** `styles.css` başındaki **SEÇİM SÖZLEŞMESİ** bloğunda
   tanımlanır. Kabuk (başlık çubuğu, menüler, kenar çubuğu zemini, boş
   alanlar) `user-select: none` ile kilitlidir; her alanın kendi sağ tık menüsü
   vardır. Blok dışında `user-select: text` yazılmaz (dar `none` kilitleri —
   sürükleme, boyutlandırma — serbesttir). Alan eklemek iki yerde olur:
   `renderer/selection.js → AREAS` (menü + davranış) ve aynı bloğun CSS kuralı.
   Kapı: `npm run check:selectarea` (statik + canlı iddialar; alan kökü, menü
   eylemi ve canlı sürükleme diske yazılan `pos` ile kanıtlanır).

## Seçim ve sağ tık sözleşmesi

`renderer/selection.js` tek yoldur: `init({ describe, acts, copyText, toast })`
ile uygulama kancalarını alır, `window.RemonaSelection` ile dışa açılır.

| Alan | Seçim | Menü |
|---|---|---|
| `code` | metin | Kodu kopyala · Seçili · Kare kod |
| `reasoning` | metin | Düşünceyi kopyala · Seçili · Gövdeyi aç/kapat |
| `tool` | metin | Çıktı · Satır · Seçili · Ayrıntıyı aç/kapat |
| `terminal` | metin | Çıktının tamamı · Seçili · Görünümü temizle |
| `composer` | metin | Kes · Kopyala · Yapıştır · Geri al · Yinele |
| `message` | metin | Yanıtı · Seçili · Alıntıla · Tüm mesaj · Gidişat |
| `todo` | metin | Markdown · Tümünü kopyala |
| `settings` | metin | Seçili · Değeri · Yapıştır |
| `modal` | metin | Kopyala · Pencere metni |
| `chat` | metin | Yeniden adlandır · Sabitle · Arşivle · Projeye taşı · Yol/JSON/MD · Sil |
| `project` | metin | Yeni görev · Katla · Yeniden adlandır · Yol · Explorer · Yukarı/Aşağı · Etkinliğe sırala · Sil |
| `path` | metin | Yolu kopyala · Explorer |
| `toast` | metin | Bildirimi · Tüm bildirimler |
| `app` (kabuk) | **yok** | Yalnız o an odaktaki alanın gerçek eylemleri |

Kurallar:

- **Sağ tık seçimi silmez.** Yazılabilir alanda kullanıcının metin seçimi
  korunur; yalnız ajan konuşma metninde (mesaj · kod · düşünce · araç) seçim
  yoksa blok seçilir (VS Code/Word). Kenar çubuğu, ayar, terminal gibi yerlerde
  sağ tık metni kendiliğinden boyamaz.
- **"Tümünü seç" yoktur.** Hiçbir alanın menüsünde bu satır bulunmaz; tüm
  belgeyi seçen bir komut da yoktur. Kopyalama, alana özel "Tümünü kopyala" /
  "Çıktının tamamını kopyala" satırlarıyla yapılır.
- **Tek yol.** Sağ tık ve `⋯` menüsü aynı `acts` tablosunu çağırır; düğmeye
  basılınca menü kapanır ama **bağlam önce alınır** — `close()` `currentCtx`'i
  temizlediği için eylem boş bağlamda çalışamaz.
- **Sürükleme DOM'u değiştirmez.** Yalnız `dragging` / `drop-before` /
  `drop-after` sınıfları: kenar çubuğu genişliği, liste kaydırması ve diğer
  bölümler sabit kalır; sıra bırakma anında tek seferde yazılır.
- **Elle sıra kalıcı.** Proje sırası `pos` ile diske yazılır. Hiçbir proje
  elle sıralanmadıysa eski kural (son hareket) birebir korunur. Menüdeki
  "Etkinliğe göre sırala" `pos` alanlarını siler.
- **Pano okuma masaüstüye özel.** `clipboard-read` izni verilmez ve
  `execCommand('paste')` reddedilir; pano ana süreçten
  `clipboardReadText` ile okunur (LAN köprüsüne açılmaz).

## Renk / durum tokenları (`:root`)

| Token | Değer | Kullanım |
|---|---|---|
| `--bg`, `--bg-2`, `--bg-3`, `--bg-4` | #141414 / #1c1c1c / #262626 / #303030 | ana zemin · kenar çubuğu/panel · kart/input · aktif katman |
| `--bg-input` | #242424 | form alanları (input/select/textarea) |
| `--bg-menu`, `--bg-toast`, `--bg-code`, `--bg-danger-soft` | #202020 / #202020 / #191919 / #241414 | menü, toast, kod/gövde paneli, hata bandı |
| `--subtle`, `--subtlest`, `--guide`, `--strong`, `--code-fg` | beyaz %66 / %36 / %12 · #f5f5f5 · #d0d0d0 | ikincil metin · **ayraç/süs glifi (METİN ve durum ikonu DEĞİL — `check:contrast` kapısı)** · kılavuz çizgisi · kalın metin · kod metni |
| `--hairline`, `--border`, `--border-2`, `--hover-border` | beyaz %6.5 / %9 / %14 / %26 | ayraç · kart çerçevesi · input çerçevesi · hover çerçevesi |
| `--hover`, `--hover-2`, `--hover-3`, `--selected` | beyaz %5 / %6.5 / %8.5 | satır hover → ikon butonu hover → seçili katman |
| `--raise`, `--raise-2` | beyaz %2.2 / %1.4 | yükseltilmiş yüzey zeminleri (kart, panel başlığı) |
| `--text`, `--muted`, `--dim`, `--link` | #ececec / #a3a3a3 / **#989898** / #38bdf8 · açık tema: #1c1c1c / #525252 / **#676767** / **#0369a1** | metin hiyerarşisi — hepsi DÖRT yüzeyde WCAG AA (≥4.5:1); `check:contrast` ile kilitli |
| `--accent`, `--accent-fg`, `--accent-2`, `--accent-soft` | #0ea5e9 / #38bdf8 / #a78bfa / rgba(14,165,233,.14) | marka dolgusu · vurgu metni/ikonu · coder (violet) |
| `--ok`, `--ok-soft` · `--warn`, `--warn-soft` · `--danger`, `--danger-fg`, `--danger-soft` | green / yellow / red-500 ailesi | sağlıklı, uyarı, hata + yumuşak zeminleri |
| `--mode-plan`, `--mode-ask`, `--mode-guarded`, `--mode-build`, `--mode-full` (+`-bg`, `-border`) | sky / mor / **kehribar** / turuncu / turuncu (reMona "Full access") | coder izin modları — `guarded` kehribardır: "full gibi çalışır ama riskte durur" tonu tam erişimin turuncusundan ayrı okunur |
| `--sh-1`, `--sh-2`, `--sh-3` | 1px / 10px / 28px yayılım | satır yükseltisi · menü-popover · modal |
| `--sh-btn` … `--sh-hero` | bileşen ölçeği (btn/btn-hover/card/card-hover/panel/nub/bar/bar-strong/side/inset/inset-soft/ring/dock/hero) | buton, kart, panel, alt-üst şerit, yan panel, gömmeler, modal halkası, terminal dock, boş-durum kahramanı — **bileşen elle `rgba(0,0,0,…)` gölge yazmaz**; açık temada aynı adlar ~1/4 yoğunlukla override edilir |
| `--surface`, `--surface-2`, `--wash-top` | beyaz %5→0 · %3.5→0 (%62) · %2.2→0 (220px) | kart/buton yüzeyi · yüzey-2 · panel üstü yıkama (kenar çubuğu, ayar gezinmesi, yan panel) |
| `--z-under` … `--z-boot` | 0 · 1 · 2 · 5 · 10 · 30 · 40 · 60 · 80 · 90 · 95 · 100 · 120 · 250 · 300 · 400 | z ölçeği — **yeni katman araya değer uydurmaz**, token seçer (DESIGN.md: katman sırası) |
| `--sheen`, `--sheen-soft` | inset 0 1px 0 · beyaz %7 / %4 | kabarık yüzeyin üst ışığı (açık temada beyaz kalır) |
| `--surface`, `--surface-2` | beyaz %5→0 / %3.5→0 dikey gradyan | kart, buton, satır zeminleri (açık temada siyah-alfa) |
| `--glass`, `--glass-2`, `--blur` | bg-2 %84 · bg %76 · saturate(150%) blur(20px) | menü, modal, palet, toast, başlık çubuğu |
| `--glow`, `--glow-soft` | 1px accent halka + 34px renkli gölge | odak, seçili satır, hover kart |
| `--sh-lift` | 1px temas + 44px yayılım | modal/besteci gibi büyük yüzen yüzeyler |
| `--accent-grad` | 135° `#7dd3fc → #6366f1` | marka işareti, avatar, akan şerit |
| `--ease` | cubic-bezier(.22,.8,.24,1) | tüm geçişler (tek hareket eğrisi) |
| `--ring`, `--ring-soft`, `--scrollbar*` | — | odak halkası, kaydırma çubuğu |
| `--term-bg`, `--term-fg` | #191919 / #d4d4d4 (açık temada #f6f6f6 / #262626) | tümleşik terminal zemini ve varsayılan metni |
| `--ansi-0` … `--ansi-15` | xterm 16'lı paletinin koyu tema karşılığı (açık temada koyulaştırılmış eşi) | terminal çıktısındaki SGR 30-37/90-97 renkleri; 256/truecolor değerleri renderer'da hesaplanır |
| `--sans`, `--sans-display` | Segoe UI Variable Text / Display | gövde · büyük başlık ve marka (optik olarak sıkı) |
| `--ico-xs` … `--ico-xl`, `--ico-tile`, `--hit` | 0.6875 / 0.875 / 0.9375 / 1.0625 / 1.125 / 1.375 / 2.5 rem · `--hit` 1.875rem | ikon ölçeği (rem): 11/14/15/17/18/22/40px karşılıkları · 30px ikon butonu |

`--row-hover` / `--row-selected`: kenar çubuğu satır hover maskeleri — liste
satırı zeminine `color-mix` ile hesaplanır, hover eylemlerinin gradyanı bu
tokenla BİREBİR eşleşir (palet değişse de maske uyar).

Birincil eylem (`.btn-primary`, `.send-btn`) **açık zemin + koyu metin**
(`#e9e9e9` / `#161616`); açık temada tersine döner (`#1c1c1c` / `#fafafa`).

## Ölçüler

`ref.png` (reMona sohbet penceresi) piksel ölçümüyle hizalandı — 1.5 DPI ölçeği;
aşağıdakiler mantıksal px:

| Öğe | Değer |
|---|---|
| Kenar çubuğu | 248px (`--side-w`), zemin `--bg-2`, üst çubuğun ALTINDA başlar (üst şerit tek renk kalır); sağ ayracı 48px'ten aşağı iner. Satır hover eylemleri akışta yer KAPLAMAZ — sağda mutlak konumlanır, ad/başlık tam genişlikte kalır |
| Sohbet kolonu | `--col`, ortalanmış; kenar boşluğu 16px. **Sabit DEĞİL:** `clamp(720px, 86%, 1200px)` — panel ile büyür, alt sınır okunur en dar ölçü, üst sınır satır uzunluğu tavanı. Ayarlar → Görünüm → Sohbet genişliği (`html[data-chatwidth]`): dar = sabit 720px · dengeli = varsayılan · geniş = `clamp(720px, 94%, 1680px)`. Yüzde, kullanan elemanın kapsayıcısına göre çözülür; besteci ve mesaj alanı aynı tabanı paylaşır (besteci sağ dolgusu 10px = `.messages` kaydırma çubuğu payı) |
| Mesaj aralığı | 22px; araç/düşünce/grup satırı 26px (2px dikey dolgu + 20px satır), satırlar arası 2px; asistan METNİ paragraf aralığı alır (13/15px) |
| Araç satırı | 8px yatay dolgu, 8px köşe, SABİT 16px ikon sütunu (üç satır türü de aynı x'te başlar); etiket `--subtle`, dosya adı `--text`, komut/klasör/ikon `--dim` |
| Araç sonucu katmanı | `display` → tek satır meta: terminal `kod N` (0 yeşil / ≠0 kırmızı), okuma `N satır`, arama `N sonuç`, MCP sonuç özeti. Süre yalnız ≥1,5 sn'de. Terminal gövdesi "çıkış kodu" satırını tekrar etmez; kırpılan çıktıda `Tam çıktı` dökümü açar. MCP'de Parametreler + Sonuç ayrı bölümler; ardışık iki+ terminal çağrısı tek "Komutlar" grubunda; toplu özetin sol kenarı yeşil/kırmızı, sayaçlar çip |
| Sol kılavuz | grup çocukları · düşünce gövdesi · araç gövdesi: 1px `--guide`; gövde içeriği satırdaki ETİKET x'inde başlar (18px dış + 13px iç) |
| Besteci | `--col` genişliği (mesaj kolonuyla aynı ölçü ve hiza), 16px köşe, zemin `--bg-2`, çerçeve `--border-2`, `--sh-2` gölge, odakta 3px `--ring-soft` halka |
| Gönder düğmesi | 34×34, 10px köşe, açık gri zemin `#e9e9e9`, koyu ok; durdururken `--danger` |
| Kullanıcı balonu | zemin `--bg-3`, çerçeve `--border`, 14px köşe (sağ alt 4px "kuyruk"), 11/15px dolgu, ≤%85 genişlik |
| Koşu özeti | tek satır, süre insan dilinde (`5 dk 11 sn çalıştı · 11 adım · 12 araç · +N −M`), altında ince ayraç; NORMAL bitişte durum YAZILMAZ (durdu/hata/adım sınırı/devir anılır) |
| Tur gezgini | Mesaj alanının SOL kenarında, kaydırma kabının DIŞINDA; yalnız 2+ tur ve ≥864px sohbet genişliğinde. Ray 44px, çentik satırı 10px, çentik 18×2px (etkin/hover 3px), genişlik `scaleX(0.42–1)` yanıt uzunluğundan türer; dikey 1px `--hairline` kılavuz. Tıklama o tura atlar; hover/odak 300px'lik iki satır soru + üç satır yanıt önizlemesi. Etkin çentik `--accent-fg` + 8px hale; `prefers-reduced-motion` nabzı kapatır. Kod `turn-nav.js`, kapı `check:turnnav` |
| Ayarlar ekranı | gezinme 288px (`--bg-2`, sağ ayraç) · içerik ≤940px ortalanmış (34/36px dolgu) · sayfa başlığı 27px · usta-detay kartı `--r-5`, sol pane 262px, asgari yükseklik 470px · model listesi en çok 360px kaydırır |
| Köşe yarıçapları | `--r-1` 6 · `--r-2` 8 · `--r-3` 10 · `--r-4` 12 · `--r-5` 16 (+ pill: 999). Beşi de `--r-scale` çarpanından türer (bkz. Görünüm eksenleri); pill ve `--r-hair`/`--r-micro` çarpandan muaftır |
| Yazı ölçeği | 10.5 (etiket) · 11 (mini etiket/ipucu) · 11.5 (ipucu) · 12 (form/alan metni) · 12.5 (rozet/satır vurgusu) · 13 (kompakt başlık/etiket) · 13.5 (satır) · 14.2 (gövde) · 16 (modal başlığı, h3, küçük marka) · 22 (istatistik/hero) — `check:stylescale` kapısıyla kilitlenir. İstisna: `.set-head-text h1` 26 · `.empty-logo` 30 · `.boot-logo` 34 (hero/tekil gösterim metni, bölüm üstü başlık tipolojisi) |
| Marka işareti | 22 (başlık çubuğu, `--ico-lg`) · 56 (açılış) · 44 (boş durum) · 24 (hesap avatarı) — kare squircle + `--accent-grad` + beyaz "M"; kaynak: `assets/icon.svg` (türevler `desktop/tools/build-icon.py` ile). Geometri iki yerde yaşar: `assets/icon.svg` (uygulama/pencere ikonu) ve `icons.js → mark()` (arayüz) — ikisi BİRLİKTE güncellenir |

Metin opaklıkları (reMona `foreground-subtle/-subtlest`): `--subtle` %66 (araç
satırı etiketi, komut/sorgu, düşünce gövdesi), `--dim` (klasör, ikon, notlar,
chevron), `--text` (dosya adı — satırın TEK parlak öğesi). `--subtlest` %36 yalnız
AYRAÇ/SÜS glifidir (`·`, `content:` ile ya da `.tool-sep` içinde): metin, etiket ya
da durum ikonu rengi olarak KULLANILMAZ — %36 katmanı AA altındadır (koyu ~2.9:1,
açık ~2.4:1) ve `check:contrast` bunu kapıda yakalar.
Akış tek dikey ızgarada durur: satırlar 26px + 2px aralık, asistan metni
13/15px paragraf aralığı — böylece "içerik" ile "kayıt" ilk bakışta ayrışır.

Akış görünümü `node tools/chatlook.mjs <etiket>` ile prova edilir: araç izole
bir kayıtla açılır, mesaj alanının karelerini `artifacts/chatlook-<etiket>-*.png`
olarak yazar (`CHATLOOK_THEME=light` açık tema provası). Taslak değişikliklerinde
önce/sonra kareleri bu araçla alınır.

Tasarım sözleşmesi `npm run check:design` altındaki kapı setiyle kilitlidir —
sayının tek kaynağı `tools/design-gates.mjs` → `GATES` listesidir (aşağıdaki
tablo). Öne çıkanlar: `check:stylescale` (yazı ölçeği + İlke 3: ham simge metni
yasağı), `check:tokens` (gölge `--sh-*` · z-index `--z-*` · yarıçap `--r-*` ·
yüzey · hareket 120-200 ms), `check:appearance` (görünüm eksenleri),
`check:contrast` (WCAG AA; iki tema, alfa katmanları yüzeye göre bileşiklenerek),
`check:cssbalance` (CSS PARANTEZ DENGESİ + tanımsız değişken). `check:deadcss`
ölü sınıf adayı taramasıdır — bu bir KAPI DEĞİL, inceleme listesidir: bir adı
silmeden önce sınıf token'ının kaynaklarda hiç geçmediğini elle doğrula.

**Neden `check:cssbalance` var (2026-10-20).** Bir gün `styles.css`'te tek bir
fazla `}` vardı. Chromium başıboş `}` gördüğünde hemen ardından gelen İLK
kuralı (`.job-badge { … }`) **sessizce düşürdü**; dosyanın gerisi normal
çalıştı. Sonuç: o düğmenin stili hiç uygulanmadı, ekranın altında kaldı ve
"Çalışan işler" rozeti yıllardır hiç görünmedi — ölçüm: `getBoundingClientRect()`
→ `{y: 900}` / viewport 900. `tokens`/`stylescale`/`contrast`/`deadcss` bu
yakalayamaz: hepsi dosyayı **metin** olarak okur, tarayıcının ayrıştırdığı hâli
görmez. Ayrıca `var(--fg)` gibi **tanımsız** değişkenler de sessizdir: özellik
"invalid at computed-value time" olup miras değerine düşer. Kapı ikisini de
denetler; elle doğrulandı (bozuk hâlde kırmızı, düzeltilmiş hâlde yeşil).

## Görünüm eksenleri (kullanıcı tercihi)

İki tercih **tek çarpandan** yürür; hiçbir bileşen kendi değerini yazmaz. İkisi
de Ayarlar → Görünüm'dedir, `html[data-*]` ile köke yazılır ve **anında**
uygulanır (Kaydet yok — `.sw` sözleşmesi, form değil).

| Eksen | Kök | Kademeler | Ne değişir |
|---|---|---|---|
| Köşe yuvarlaklığı | `--r-scale: 1` | `sik` 0.7 · `dengeli` 1 · `yuvarlak` 1.45 | `--r-1`…`--r-5` çarpılır → menü, kart, modal, input, rozet: bütün yüzeyler birlikte |
| Yoğunluk | `--msg-gap` 22 · `--tool-gap` 1 · `--msg-pad-top` 24 | `ferah` 30/3/32 · `dengeli` kök · `sik` 14/0/16 | mesaj aralığı, araç satırı aralığı, sohbet üst dolgusu — yalnız DİKEY ritim |

Kurallar:

- **Çarpan yalnız yüzey yarıçapını ölçekler.** `--r-hair` (2px ilerleme
  çubuğu) ve `--r-micro` (4px konuşma kuyruğu) geometri tokenlarıdır: 0.7
  çarpanında 1.4px'e düşüp çizgi kaybolurdu, bu yüzden sabit kalırlar.
- **Yoğunluk okunurluğa dokunmaz.** Kolon genişliği (`--col`), yazı ölçeği ve
  ikon boyu üç kademede de aynıdır; değişen tek şey ekranda kaç satır göründüğü.
- **İki eksen de `fill`/`wire` ÇİFTİNDE yaşar** (`app.js` → `fillAppearance`
  · `wireAppearance`): doldurulmayan alan Ayarlar'dan çıkışta config'i siler
  (Ayarlar formu kuralı). Değer doğrulanır; tanınmayan değer kök kademeye düşer.
- **Kablolama tek yerde:** `app.js` → `applyAppearance` üç `dataset` yazar
  (`chatwidth` · `radius` · `density`); CSS varyantları `styles.css` sonundaki
  "köşe yuvarlaklığı" ve "arayüz yoğunluğu" bloklarındadır.
- Kapı: `npm run check:appearance` (36 iddia: çarpan zinciri, ince geometri
  muafiyeti, ritim tokenları, seçici ↔ JS bağı, üst çubuk ayraç yasağı, giriş
  çağrısı tekrarı). Duyarlılığı 5 enjeksiyonla kanıtlanmıştır
  (`--css/--html/--js` kopya bayrakları).

**Neden `--r-scale` (2026-10-22).** masaüstü masaüstü bütün yuvarlaklıkları
`--corner-radius-scale` ile çarpıyor; kullanıcı tek kademe seçip arayüzün
karakterini değiştiriyor. Bizde değerler beş ayrı sabit px'ti: bir kademe
eklemek için 30+ kuralı elle değiştirmek gerekirdi. Çarpan eklenince
`--r-1`…`--r-5` dışında hiçbir yerde yuvarlaklık yazılmadığı için (kapı bunu
"pill dışı ham px yarıçap yok" iddiasıyla kilitler) tek değer bütün yüzeyi
yönetir.

## Bileşenler

- **Hesap bloğu (kenar çubuğu altı, sol alt köşe):** uygulamanın ASIL bağlantısı
  (reMona Platform). `.sa-auth` → giriş yokken marka tonlu `.sa-signin` çağrısı
  (yavaş ışık süpürmesi; akış sürerken yerini `.sa-pending` + "Vazgeç" alır);
  altında `.side-account` satırı — avatar (girişte marka halkası, akışta nabız),
  hesap adı (e-posta) + **paket** satırı (`/v1/account`, 5 dk önbellek), **durum
  noktası** `.sa-dot` (giriş yok → soluk, akış → nabız, bağlı → yeşil halka;
  rengi YALNIZ satır sınıflarından türer — ayrı bayrak yazılmaz), şevron
  (menü açıkken 180° döner). Alt satır metni değiştiğinde kısa kayma oynar
  (`replay(sb, 'sa-swap')`); giriş çağrısı belirirken `.anim-in` ile girer.
  Satır `#accountMenu`'yü açar: hesap bölümü
  (giriş/çıkış · **Coder paketi ve kullanım** · **Hesabı yönet (konsol)**),
  görünüm (`.am-row` segmentleri: tema · arayüz modu, seçili
  `.on`) ve uygulama girişleri (istatistik · ayarlar); **çıkış en sonda ayrı
  bölümde** (`#amLogoutSec`, yalnız bağlıyken) — yıkıcı eylem hesap
  eylemlerinin arasında durmaz (reMona "Disconnect" düzeni). Ek sağlayıcılar
  burada ANILMAZ. Kapanış sözleşmesi diğer menülerle aynıdır (dış tıklama + Esc).
  reMona menüsündeki karşılıklar: *App theme / Interface mode*
  → görünüm segmentleri (alt menü yerine tek tık), *Usage stats* → Kullanım
  istatistikleri, *Upgrade* → **Coder paketi ve kullanım** paneli (paket +
  konsoldan etkinleştirme bağlantısı), *Disconnect* → Çıkış yap. **Dil** ve
  **Refer a friend** bizde YOKTUR (uygulama tek dilli; mağazada davet programı
  yok) — sahte satır açılmaz; mobil uzaktan/QR bilinçli kapsam dışıdır.
  Menü yukarı açılır: konum kuralı `.menu.account-menu` olarak yazılır —
  `.menu` tabanı `top: 38px` taşır ve dosyada DAHA SONRA geldiği için aynı
  özgüllükteki `top: auto`'yu ezerdi; ikisi birlikte kalınca yükseklik
  containing block'tan türer (51 − 38 − 57 < 0) ve menü 12px'lik şeride
  çöker (içerik görünmez). `check:providers` bunu yükseklik karşılaştırmasıyla
  denetler.
- **Açılış (marka) katmanı:** `#boot` — tam ekran ve tek içerik: 104px'lik sahne
  (`.boot-orb`: nefes alan hâle + zıt yönde dönen iki ince yay, 2.5px maskeli
  conic şerit) içinde 56px işaret, altında 34px **reMona** kelime markası
  (giriş + 4.4 sn'de bir ışık süpürmesi). Adım/günlük/çubuk çizilmez — dizi
  durumu `bootState()`ten okunur (bkz. `app.js → initBoot`). Katman hızlı
  açılışta çakıp sönmez (en az ~1.1 sn), dizi uzarsa (4 sn) altta ortada
  `.boot-skip` ("Beklemeden aç" · Esc) belirir; görünmez `role="status"`
  satırı ekran okuyucuya durumu bildirir.
- **Butonlar:** `.btn-primary` (tek birincil eylem), `.btn-secondary`,
  `.btn-ghost` (dolu, sakin ikincil yüzey — kesikli çerçeve YOK). `.icon-btn`
  (30×30, hover'da `--hover`), `.chip` (rozet), `.avatar` varyantları.
  Onay kutuları `accent-color: var(--accent)` ile tema vurgusunu taşır.
- **Sohbet (görev) ⋯ menüsü:** `#headerMenu` — reMona düzeniyle GRUPLU
  (`.menu-sep` ayraçları) ve **metin-only** (ikon sütunu yok — bkz. İlkeler 3b):
  görev işlemleri (Pinle · Yeniden adlandır · Arşivle ·
  Okunmadı olarak işaretle) → yol & kopyalama (Explorer'da aç · Yolu kopyala ·
  Veri/Günlük klasörünü aç · Oturum kimliğini kopyala) → dışa aktarma & ayna
  (Projeye taşı · Web'de aç · Web'den güncelle · JSON kopyala/indir ·
  Markdown indir) → **Model gidişatını görüntüle** → Sorun bildir · Sohbeti sil.
  HER satırın işleyicisi vardır (eskiden Okunmadı · Yeniden adlandır · Yolu
  kopyala · Model gidişatı · Sorun bildir sessizce hiçbir şey yapmıyordu):
  gidişat tur izini `#modalFile`'da açar (`openTrajectory`), yol kopyalama
  çalışma alanını (yoksa veri klasörünü) panoya verir, sorun bildirimi tanı
  özetini kopyalayıp günlük klasörünü açar (dış izleyici yok), okunmadı
  işareti satırda `.ci-unread` noktası doğurur ve sohbet AÇILINCA temizlenir.
- **Üst çubuk:** bağlantı rozeti ve durum popover'ı YOKTUR (kaldırıldı:
  kimlik/durum metni üst çubukta tekrarlanmaz) — doğrudan araç kümesi gelir:
  `#btnFolder`
  (`.tb-menu`: Explorer'da aç · VS Code'da aç · Yolu kopyala · Klasör seç…),
  `#btnShare` (`.tb-menu`: Markdown indir · JSON indir · JSON kopyala; sohbet
  yokken gizli), `#btnHelp` (klavye kısayolları modalı), `#btnTerm`
  (sohbetin altındaki **tümleşik terminal** paneli — `aria-pressed` + `.on`
  ile açık durumu gösterir; izlenen süreçler paneli Ayarlar → Terminal
  takibi'nden açılır), `#btnBrowser`, `#btnSidePane`, `#btnSettings`.
  Araçların hepsi MEVCUT bir yüzeyi açar (yeni panel yok); ≤1040px'te ikincil
  üçlü (paylaş · yardım · terminal) gizlenir, `body.settings-open` tümünü
  saklar. Klasör menüsü metin-only'dir; tepesinde **bilgi kartı** vardır
  (`.tb-info`, reMona oturum popover'ı — satır ikonları YOK): klasör adı + tam
  yol + "Son etkinlik: …" + git dalı
  (`git:branch` IPC — ana süreçte kısa zaman aşımlı/30 sn önbellekli; depo
  değilse satır GİZLENİR, uydurma dal yazılmaz). Model adı burada GÖSTERİLMEZ — tek yeri besteci rozetidir.
- **Kenar çubuğu:** ekran sekmeleri (`.screen-switch` → Sohbet | Coder; pill
  şerit, aktif sekme `--bg-4` + iç çerçeve), tek "yeni" düğmesi (taslak açar —
  sohbet gönderene kadar oluşmaz; + ikonu çerçeveli mini kutu), arama,
  **Projeler** bölümü — yalnız coder ekranında (`.proj-row` + `.proj-chats`;
   başlıktaki + klasör seçiciyi açar; her açılan klasör bir proje olur (sınırsız;
   aynı yol tekrar seçilirse mevcut proje seçilir). Satır tıklaması
   projeyi seçer (`.selected`), ok katlar/açar, satırda + (`.proj-add`, her zaman
   görünür) o projede görev açar, hover'da ✎/🗑; görev listesi en çok **5 satır**
   gösterir, fazlası `.proj-more` anahtarının ("Daha fazla göster (n)") arkasında
   durur ve açıkken "Daha az göster" olur — açık görev HER ZAMAN görünür kalır,
   açılma durumu oturumluktur), **Görevler** bölümü — proje
   dışında kalan görevler, sohbetler (hover'da ✎/🗑), bölümler
   (pin/arşiv), alt hesap satırı. Boş liste `.side-empty` kartıyla anlatılır
  (başlık + tek satır ipucu). Satır durum rozetleri: `.ci-state`
  (akan = spinner, hatalı tur = uyarı).
- **Mesajlar:** `.msg-head` (hover'da kopyala), `.agent-summary` (adım/araç/süre
  chip'leri), `.reasoning`, `.tool` / `.tool-group`, `.msg-error`, `.msg-meta`.
  Kullanıcı balonu `--bg-3` zeminli, sağa yaslı, sağ alt köşesi 4px.
- **Worker noktaları:** kullanıcı mesajının SOLUNDA, o istemin başlattığı her
  koşu için bir nokta (`.uw-dots` > `button.uw-dot`; sıra = koşu sırası, balonla
  dikey ortada, 10px işaret, varsayılan %55 soluk — hover'da tam). Tıklama o
  koşunun BAŞINA götürür: kapalı iş dökümü açılır (`uiRunOpen = true`), hedef
  satır ortaya kaydırılır ve 1.2s `uwHit` halkasıyla vurgulanır. Nokta kendini
  etiketleyemediği için `title`/`aria-label` koşunun özetini taşır ("Worker 1 ·
  41 sn · 4 adım — koşunun başına git"); tek koşuda ad sadeleşir ("Worker").
  Koşu başlatmayan istemde nokta YOKTUR, asistan satırında hiç yoktur; gizli
  ayna/alt ajan rapor satırları istem sayılmaz, koşu istemi YAZANA bağlanır.
  Koşu sürerken katman henüz yoktur (döküm düz akar) → nokta tur bitince doğar;
  kullanıcı mesajının kabuk imzası bu yüzden nokta durumunu da taşır
  (`workerSig`). Denetim: `npm run check:workerdot`.
- **Koşu katmanı ("worker"):** biten coder turunun iş dökümü (düşünce, araç
  satırları, ara metinler) tek katlanır blokta toplanır. Başlık koşu özeti
  satırıdır (`.agent-summary.run-head` — "worker" çipi + süre/adım/araç/+−),
  gövde `.run-body`'dir. Kapalıyken gövde gizlenir, yerine koşunun SON ÇIKTI
  METNİ (`.run-last`) açıkta kalır: döküm katlanır, sonuç okunur. Hata,
  durdurma ya da bekleyen onay/soru kartı katmanı AÇIK başlatır; açıklık
  `uiRunOpen` ile kayda geçer.
- **Değişen dosyalar (koşunun alt bilgisi):** biten koşunun EN ALTINDA
  `.run-files` durur ve katlanmış hâlde de görünür — sonuç metniyle birlikte
  koşunun çıktısı odur ("worker bitti, ne değişti"). Yeri koşu katmanının SON
  satırıdır: mesaj kuyruğu (kaynaklar, hata, plan kartı, token/maliyet meta
  satırı) onun ALTINDA kalır — alt bilgi sonuç metninin hemen ardından okunur.
  Kaynak ana süreçtir: tur
  sonunda dokunulan yollar anlık görüntüyle karşılaştırılır, içeriği değişenler
  `files_changed` olarak koşu yüküne konur (`meta.agent.files_changed`; yalnız
  sonuç yüküne eklenir, boşsa alan yoktur). Eski kayıtlarda alan bulunmaz: liste
  araç kayıtlarının kendi yollarından türetilir (`write_file` / `edit_file` /
  `patch` başlıkları). Satır başına bir yol — dosya adı `--text`, klasör `--dim`
  (araç satırının yol diliyle aynı); satır bir DÜĞMEDİR ve dosyayı yan panelin
  Dosyalar sekmesinde açar. Liste kabuk imzasına SAYI olarak girer, yoksa
  değişen liste bayat DOM bırakırdı. Denetim: `npm run check:runfiles`.

  **KATLAMA.** Liste 8 satırda kesilir (`RUN_FILES_LIMIT`): onlarca dosya
  değişen koşularda alt bilgi mesajı yutuyordu. Kalan dosyalar listenin
  ALTINDAKİ tek satırlık metin anahtarının (`.rf-more`) arkasında durur:
  "Daha fazla göster (n)" / "Daha az göster"; sınırı aşmayan koşuda anahtar
  hiç çizilmez. Anahtar kutu değil METİNDİR (kenar çubuğundaki `.proj-more`
  ile aynı dil) ve başlıktaki sayı gizli dosyaları da sayar. Açılma durumu
  OTURUMLUKTUR: mesaj nesnesine bağlı bir `WeakSet`te tutulur, kayda
  yazılmaz — yeniden boyamada korunur, kayıt yeniden yüklenince kısalır.
  Tıklama YALNIZ bu bloğu yerinde yeniler (mesajın tamamı yeniden basılsaydı
  akış konumu ve dökümün açık/kapalı hâli zıplardı) ve odağı anahtarda tutar.
  Sayı sözleşmesi: her satırın SAĞINDA o dosyanın `+eklenen/−silinen` satır
  sayısı durur (`files_diff`) — kullanıcının `git diff --numstat` sütunu. Sayı
  ana süreçte, dosyanın GERÇEK önce/sonra içeriğinden çıkar.

  **TEK SAYAÇ.** Sayımın tek uygulaması `providers/patch.js` → `diffStats`tir
  (ortak baş/son atılır, kalan blok satır LCS'i; 250 000 hücreyi aşan blok kaba
  sayılır). `providers/revert.js` → `diffStats` ona DELEGE eder ("add/del" ad
  alanını koruyarak). Kuralın nedeni: iki ayrı uygulama vardı (biri baş/son
  kırpıp aradaki bloğu sayıyor, diğeri LCS) ve AYNI dosya için iki farklı sayı
  üretiyordu — 20 satırlık dosyada iki ayrı satır değişimi araç satırında
  `+11/−11`, alt bilgide `+2/−2`. Ölçüm: `npm run check:runfiles` (parite
  iddiaları); sayı `git diff --numstat` ile birebir.

  **KAPSAM.** Üç yüzey üç ayrı şey söyler, çelişmez:
  · **Koşu başlığı** (worker satırı, `.agent-summary`) = alt bilgi satırlarının
    TOPLAMI (dosya başına koşu neti). Ayrı hesaplanmaz: ayrı hesaplandığında
    write_file kartı önce hâlini bilmediği için tüm içeriği ekleme sayıyor,
    üstte `+200` altta `+5 −2` çıkıyordu.
  · **Araç satırı rozeti** = O ÇAĞRININ farkı. Yazma kartında gövde "ne
    yazıldı"dır (tümü +), rozet ise "ne değişti"dir: sayı ana sürecin
    `display`ine yazdığı gerçek farktan okunur; okunamazsa (eski kayıt) gövde
    farkına düşülür. Bir dosya iki kez yazıldıysa rozetlerin toplamı nete eşit
    olmaz — bu kapsam farkıdır, hesap farkı değil.
  · **Alt bilgi satırı** = o dosyanın koşu boyunca NETİ (ipucu: "koşu neti").

  Rozet dili ortaktır: sıfır olan tarafın metni yazılmaz, ama hücresi boş
  bırakılmaz — iki hücre de çizilir ki değerler alt alta aynı sütunda dursun
  (sağa yaslı). Eski kayıtta `files_diff` yoktur: sayı araç kayıtlarının kendi
  farkından türer (`toolDiffParts`, patch blokları) ve birincil kaynağın
  kapsadığı yola DOKUNMAZ (aynı iş iki kez toplanmaz).
  Üç yüzey tek satır kuralını paylaşır: **sondaki satır sonu bir satır
  değildir** ("z\n" = 1 satır) ve **boş metin sıfır satırdır** (yeni dosyada
  `−1` görünmez) — araç satırı rozeti/bölmesi (`toolDiffParts`,
  `renderer/streamdiff.js` → `splitLines`) ve ana süreç sayacı
  (`providers/patch.js` → `countLines`). Sayılar da kabuk imzasının parçasıdır.
- **Araç satırı (reMona düzeni):** kart yok — tek satır:
  `[ikon] Etiket · birincil metin · +/− rozeti … durum/chevron` (komut/yol da
  arayüz yazı tipiyle, etiketle aynı boyda; dosya adı `--text` — satırın tek
  parlak öğesi — klasör `--dim`). +/− rozetinde SIFIR olan taraf yazılmaz ve
  artı 3ch sağa yaslıdır: değerler alt alta sütun gibi hizalanır, "−0" gibi
  gürültü çıkmaz.
  Etiketler `TOOL_LABELS` (Terminal/Okuma/Yazma/Düzenleme/Arama…), ham araç adı
  `data-tool-name` + `title`'da. Birincil metin yol/komut/sorgu
  (`toolPrimaryText`). Chevron ve ✓ yalnız hover'da (`.open` iken chevron kalır).
  Gövde satırın altında girintili KILAVUZ (`.tool-body`: 1px `--guide` + 13px
  dolgu; zemin/çerçeve/gölge YOK — kutu satırı karta çeviriyordu); katlanmış
  gövde tamamen gizli. Büyük diff (>14 satır) ve uzun çıktılar kapalı açılır.
  Canlı yazma/düzenleme önizlemesi (`.tool-stream` `data-tscroll="…:s"`) ve
  tamamlanmış diff paneli (`…:d`) düşünce gövdesiyle aynı iç kaydırma takibini
  kullanır (`syncInnerScroll` + paylaşılan `innerScroll`): akışta en son satır
  görünür kalır, kullanıcı yukarı kaydırdıysa konum render'lar arasında korunur.
- **Araç grubu (keşif):** ardışık 2+ OKUMA/ARAMA çağrısı (`read_file` · `glob` ·
  `grep` · `list_dir` · `web_fetch` · `web_search`) tek satır özet:
  `[ikon] Keşif · N arama · M okuma`. Değişiklik (yazma/düzenleme) ve komut
  satırları TOPLANMAZ — turun asıl kaydı onlar (özet + çocuklar aynı bilgiyi iki
  kez basıyordu). Tek başına kalan keşif çağrısı grup değil, kendi satırıdır.
  Grup açıkken çocuk satırlar 16px girintili (`.tg-body`, aynı kılavuz).
- **Düşünce satırı:** `[ikon/nokta] Düşünce · 3 sn` (akışta "düşünüyor…"),
  hover'da chevron; gövde girintili. Canlı işaret yalnız kuyruktaki düşünce
  bloğunda kalır: model metne/araca geçince not sabit süreye döner ve blok
  kapanır (`collapseReasoningPart`, render anında); tur sonu
  `collapseLiveReasoning` güvenlik ağıdır ve süreyi orada da sabitler.
- **Görev listesi:** `#todoPanel` (`.todo-panel`) — coder koşusunda modelin
  `todo` aracından türeyen canlı liste; mesaj kolonu genişliğinde, başlığa
  tıklanınca katlanır, liste boşsa gizli (madde durumları `.todo-item.pending`
  / `.active` / `.done`). Yapı: `.todo-top` → `.todo-head` (**düğme**;
  `.todo-title` · `.todo-bar` · `.todo-count` `aria-live` · `.chev` · katlıyken
  ikinci satır `.todo-cur` "şu an: …") + `.todo-copy` (listeyi Markdown onay
  kutuları olarak panoya verir); `ul.todo-list` → `li.todo-item` +
  `.todo-mark` (**düğme**, `aria-pressed`; bitti `check` simgesi, süren
  `spinner`, bekleyen `.todo-ring`) + `.todo-text`. **İşaret kullanıcıya
  açıktır** ama kaynak modeldir: dokunuş `view.todoEdit`e yazılır ve METİNLERE
  bağlanır (adımlar değişirse düşer); etkin liste sohbete yazılır ve sonraki
  isteğin `todos` gövdesine girer. Görünürlük: liste yoksa gizli; hepsi bittiyse
  yalnız koşu sürerken görünür (`isChatBusy`), koşu durunca gizlenir.
- **Composer:** `#composerExtras` (Ekle düğmesi + izin chip'i + bilgisayar
  kullanımı + çalışma alanı + hedef rozeti), `#btnCtx` + `#ctxPop` (bağlam
  pencereleri), `#btnRunCfg` +
  `#runCfgMenu` (288px popover, reMona düzeni: **sağlayıcı başlığı + sağa açılan
  sağlayıcı menüsü** · aktif sağlayıcının modelleri · **efor kaydırıcısı** ·
  arama yolu), gönder/durdur.
  İpucu satırı kısa; ayrıntı `title`'da. Yer
  tutucu `@ baçlam · / komutlar · $ beceriler` ipuçlarını taşır.
- **Düşünme eforu (reMona karşılığı):** TEK yüzeydir — besteci çipinin içindeki
  ölçer (`#runCfgEffort`: seviye adı + dikey çubuk) seçili eforu özetler; seçim
  `#runCfgMenu` içindeki **kaydırıcıdan** (`#rcEffortSlider`) yapılır. Kaydırıcı
  modelin ETKİN merdivenini temsil eder: sol uç `Otomatik`, sağ uç son seviye;
  seviye noktaları kaydırıcının DURAKLARINI gösterir (her durak için bir
  nokta, "Otomatik" dahil); yalnız EN YÜKSEK seviyedeki yüzen baloncuklar
  dekoratiftir.
  Merdiven `index.html`'de SABİT DEĞİLDİR: `/v1/models` satırının bildirdiği
  seviyelerden (`effort.levels`, gateway `effortMeta`) üretilir — uç `xhigh`
  gibi bir seviye yayınlıyorsa görünür, yayınlamıyorsa görünmez. Etiket bilinen
  adla (`düşük · orta · yüksek · çok yüksek · maks`), tanınmayan jeton ham
  adıyla yazılır. Uç hiç liste yayınlamıyorsa **bilinen efor merdiveni** çizilir
  (Otomatik · düşük · orta · yüksek · çok yüksek · maks): hiçbir kayıt için
  "efor yok" UYDURULMAZ — kilit yalnız kaydın kendi `supported:false`
  bildirimidir. O durumda kaydırıcı sönük durur ve `#rcEffortNote` nedenini
  söyler ("bu model düşünme eforu bildirmiyor"). Klavye: ←/→ (ve ↑/↓) komşu
  seviye, Home/End uçlar; **Ctrl+T** eforu döndürür. Tüm seçim yolları
  `setEffort()` (kaydırıcı, komut paleti, Ctrl+T) tek yazma noktasını kullanır.
  Model seçili seviyeyi bildirmiyorsa seçim SİLİNMEZ: istek efor alanı olmadan
  gider (`effectiveEffort`), not bunu söyler ve uygun bir modele dönüldüğünde
  seçim geri gelir. Ayrı efor çipi/menüsü YOKTUR — aynı bilgi iki yerde durmaz
  (İlkeler 3b).
- **Bağlam pencereleri (reMona "Context windows"):** `#btnCtx` — 18px halka
  (`--track` + `--accent`; %80'de `--warn`, %95'te `--danger-fg`, eşik
  `data-level` ile) + `%N` metni; veri yoksa gizli. Tıklayınca `#ctxPop`
  açılır: başlık + `128,1B/1M (%12,8)` toplamı, `.ctx-bar` kullanım çubuğu,
  altı `.ctx-row` (kategori noktası + etiket + %; renkler tokenlardan),
  `.ctx-foot` "Ortalama önbellek isabeti" ve `.ctx-note` (ölçüm mü tahmin mi).
  Sayılar iki kaynaktan gelir: **ölçülen** son tur usage'ı (`chat.usageLog` /
  `meta.usage`) ve istemcinin gerçekten gönderdiği parçaların karakter sayımı
  (`agent:ctxParts` IPC + mesajlar + hedef/geri çağırma notları). Yüzdeler
  yalnız BİLİNEN parçalara oranlanır; bilinmeyen kategori "—" kalır — uydurma
  sayı yazılmaz. Panel açıkken canlı tazelenir (koşu sürerken sayaç değişir);
  dış tık ve Esc kapatır (`aria-expanded` senkron).
- **Ekle (+) / yetenek paleti (reMona "+"):** `#btnAttach` + `#attMenu` —
  bölümler: **EKLE** (Görseller, Dosya ekle (bağlam), Hedef, İş akışı, Görsel
  üretimi), **EKLENTİLER** (etkin seed paketleri + çalışma alanı JS
  eklentileri), arama sırasında **DOSYALAR · BECERİLER · SOHBETLER**, ve
  **GÖREVLER** (Zamanlanmış görevler). Kaynaklar dört IPC'den PARALEL okunur:
  `seedList`, `pluginsList`, `skillsList`, `workspaceFiles`
  (`workspace:files` → `providers/workspace-files.js`: bütçeli, salt-okuma
  dizin taraması; hassas dosya ve sembolik bağ yok).
  Satır düzeni reMona `XUt`'tir: 20px marka-tonlu ikon + sabit ad + tek satır
  kırpılan açıklama, 34px yükseklik. İkon/ton paket anahtarından türetilir
  (`CAP_ICONS` · `CAP_HUES`), öne çıkan paketler `CAP_ORDER` ile önce gelir.
  Seçilen eklenti/beceri `chat.caps`'e yazılır, besteci üstünde `#capStrip`
  çipi olarak görünür ve her turda modele `SEÇİLEN YETENEKLER` notu gider
  (renderer/caps.js; ajan görev notu + sohbet sistem notu aynı kaynak).
  Dosya satırı besteciye `@yol` yazar. Alt şerit `.cap-foot`: `@ Bağlam ·
  / Yetenekler · $ Beceriler` + `#attSearch` ("Eklenti, dosya ve sohbet
  ara…"); arama yazılınca anahtar ipuçları gizlenir (`.is-search`), boşalan
  bölüm başlığı gizlenir, eşleşme yoksa `.att-empty` çıkar. Tetikler: `@`
  paleti, `/` komut paletini, `$` paleti BECERİLER görünümünde açar — yalnız
  kelime başında (e-posta/URL içindeki `@` menü açmaz). Ekle satırları İKİ
  modda da açıktır: "Görseller" coder'da da vardır — görsel, görev turuyla
  birlikte (`content: [{type:'text'}, {type:'image_url'}]`) modele gider;
  model görsel almıyorsa base64 taşınmaz, modele adları not düşülür.
  Kapılar: `check:cappalette` (saf mantık + işaretleme + dizin sözleşmesi) ·
  `check:cappalette-ui` (gerçek Electron: palet, çip, `$`, dosya, ×).
- **Hedef (Goal):** `#btnGoal` — `chat.goal` doluysa görünür; tıklayınca
  düzenleme diyaloğu. Hedef her coder koşusunda görev metninin başına
  "HEDEF (kullanıcının sabitlediği)" notu olarak eklenir.
- **İş akışı (Workflow):** Ekle menüsünden üç adımlı şablon (özellik / hata
  ayıklama / test) seçilir ve besteciye yazılır — adımlar araç çağrılarıyla
  yürütülür.
- **İzin modları (reMona "Switch mode" — birebir):** TEK seçimli bir liste
  (`#permMenu`, `role="listbox"`, dört satır `role="option"`). Sıra, ad ve
  açıklama reMona `Yr` listesinden gelir (reMona renderer `IntlProvider`:
  `mode.label.glm.*` / `mode.description.glm.*`):
  1. **Değişiklikten önce sor** (`ask` ← reMona `build`, "Ask before changes") —
     "Her dosya değişikliğinden önce sorar"
  2. **Otonom mod** (`guarded` ← reMona `guarded`, "Autonomous mode") —
     "Risk olduğunda sorar"
  3. **Plan modu** (`plan` ← reMona `plan`, "Plan mode") —
     "Düzenlemeden önce kodu inceler ve plan sunar"
  4. **Full access** (`full` ← reMona `yolo`, "Full access") —
     "Daha az onayla düzenler ve komut çalıştırır"

  reMona `edit` modu ("Edit automatically") kendi menüsünde listelenmez ama
  geçerlidir; aynı şekilde `build` ("Otomatik düzenle" — dosya araçları var,
  kabuk yok) bizde de geçerli, menüde listelenmez: store.json'da `build` olan
  bir sohbet açıldığında çip "Otomatik düzenle" yazar, menüde hiçbir satır
  seçili görünmez. Kimlikler reMona kimliklerinden bilinçli olarak FARKLIDIR
  (`ask`/`build` adları store.json, komut paleti ve kapıların sözleşmesidir;
  reMona de kimlik ile etiketi ayrı tutar — `yolo` ↔ "Full access").
  Adlar tek kaynaktan gelir: `app.js → PERM_MODES.label`.
  Ayarlar → Genel'deki `#inPermMode` `<select>`'i de **birebir aynı adları**
  kullanır ve listelenmeyen `build` satırını da taşır (İlke 4 — ikinci bir ad
  yazılmaz); yalnız kısaltma ipuçları (`hint`) o yüzeye özgüdür.
- **Plan işaretçisi (reMona `v4-composer-plan-marker` — birebir):** plan modu
  AÇIKKEN izin çipinin hemen sağında ince bir süs ayraç (`aria-hidden="true"` —
  reMona `role="separator"` koyar; bizim `check:tabsem` kapımız her
  `role="separator"`ı sürüklenebilir ayırıcı sayıp `aria-valuenow` + `tabindex`
  istediği için ekran okuyucudan tamamen çıkarıldı) ve
  **Plan** düğmesi (`#btnPlanOff`) görünür; başka modda gizlenir (reMona da
  işaretçiyi yalnız `planEnabled` iken basar). Düğme planı **tek tıkla**
  kapatır ve mod plana girerken saklanan önceki izin moduna döner — reMona
  `a('plan-off')` ile aynı sözleşme. Başlık/`aria-label` reMona
  `chat.plan.removeMarker` metnidir ("Sonraki gönderimden Plan'ı kaldır");
  fareyle üzerine gelince ampul yerine çarpı görünür (reMona
  `group-hover/plan` + `group-focus-visible/plan`). Sohbet görünümünde izin
  çipiyle birlikte kapanır. Denetim: `check:ctxwin` (yapı) +
  `check:permfull` (canlı D2 adımı).
- **Otonom mod (`guarded`) sözleşmesi:** tam erişim gibi çalışır — dosya
  araçları ve kabuk serbest, masaüstü denetimi (bilgisayar kullanımı) açık.
  İzin kural tablosu `MODE_RULES.guarded` "her şey serbest + kabuk sorar" der;
  kural motorundaki `shell: ask` kaydını kabuk kapısının `allow` kararı
  düşürür — yani tek karar noktası `cmd-parse` risk eşiğidir.
  **Moda göre eşik (`permission.MODE_SHELL_THRESHOLD`):** `full` = `high`
  ("daha az onayla" — yalnız çözülemeyen/opak komutta sorar), `guarded` = `low`
  ("risk olduğunda sorar" — orta riskli yazma komutu onaya düşer),
  `ask`/`build` = `low`, `plan` = `low`.
  **Kesin ret tabanı her modda aynıdır:** HIGH risk ve çözülemeyen ikame
  `deny`'dir — reMona `guarded` bu komutları "bir kez sor"a çevirir, bizde
  onay kartı yıkıcı komutu çalıştırma yetkisi VERMEZ.
  Hassas dosya kapısı bu modda **açıktır** (full'daki
  `fullAccessAsk` istisnası yalnız `full` içindir). Araç kümesi `full` ile
  aynıdır (`presets.MODE_TOOLS.guarded`); iki tablo `check:capability` ile
  kapsam eşitliği bakımından denetlenir.
  Ayrı bir "önce planla" anahtarı YOKTUR — "Plan modu" satırı bir kez
  seçilince hem seçili görünür (`.pm-check` içinde icons.js check simgesi,
  `aria-selected="true"`) hem
  plan→onay akışını açar (`chat.planFirst`); başka bir mod seçilince akış
  kapanır (tek tıkla gir, tek tıkla çık). Klavye: ↑/↓ imleç, Home/End uçlar,
  Enter seçer, Esc menüyü kapatıp odağı çipe geri verir (odak bestecide kalır).
  Plan modunda koşu plan modunda başlar, plan bitince `.approval-card` onaya
  sunar ve ÖNCEKİ izin modunda sürer (bkz. Plan onayı). Ask modunda değiştiren
  her çağrı (write/edit/bash) satır içi onay kartında durur: **İzin ver** ·
  **Bu koşuda hep izin ver** · **Reddet**; karar `/v1/agent/approve` ile koşuya
  gider (yerelde ağ geçidi, köprüde kendi ucu). Reddedilen çağrı çalışmaz ve
  model sonucu görüp yolunu değiştirir. Onay kanalı yoksa çağrı reddedilir
  (fail closed).
  **Okuma/keşif eylemleri onay SORMAZ** — dosya okuma, arama ve `browser.shot`
  dâhil (`BROWSER_READ_ACTIONS`) her modda `allow` çözülür; tam erişimde de
  aynı (sorgusuz). `shot` bunlarından biridir: kare almak tarayıcıyı
  DEĞİŞTİRMEZ. Kutu/şerit görünürlüğü ayrı bir sözleşmedir (bkz. ekran
  görüntüsü kutusu) — izin "sorulmaz", kare "gösterilmez"; ikisi aynı kapı
  değildir. Denetim: `npm run check:agentbrowser`.
- **Tam erişim onayı (`#modalFullAccess`):** modu Full access'e ÇIKARAN her yol
  (izin menüsü, komut paleti, Ayarlar → izin modu seçicisi, plan onayı — önceki
  mod `full` ise) uyarı
  diyaloğunu açar: `.fa-lead` çerçevesi + üç yetki satırı (`.fa-perm`: dosyalar ·
  terminal · ağ), `.fa-note` (hassas dosya kapısı bu modda da yürürlükte) ve
  `İptal et` · `Onayla` (`.fa-approve`, kırmızı çerçeveli, uyarı ikonlu).
  Onay olmadan mod değişmez (İptal/Esc/dış tık reddeder); düşürme soru sormaz.
  Kapı tek uçuştur (`confirmFullAccess`): diyalog açıkken gelen ikinci yükseltme
  isteği aynı yanıtı paylaşır. Ayarlar seçicisi onaylanmayan seçimi son kabul
  edilen değere geri alır (`data-prev-perm`).
- **Plan onayı (reMona `ExitPlanMode` — birebir):** plan modunda biten son turun
  altında `.approval-card.plan-card` çıkar. Yüzey reMona plan onayı sorusuyla
  aynıdır: başlık **Plan**, soru "Uygulama planını incele.", TEK onay seçeneği
  **Onayla** (reMona: "Exit plan mode and start implementation.") ve serbest
  metin alanı (`[data-plan-feedback]` + **Geri bildirimle sürdür**);
  **Yalnız plan** (`[data-plan-dismiss]`) kartı susturur.
  **Mod seçimi YOKTUR:** onay, plana girmeden önceki izin moduna
  (`chat.planPrevMode`, reMona `previousMode`) döner ve AYNI turu o modda
  sürdürür (yeni kullanıcı mesajı eklenmez); plan metni `## Onaylanan plan:`
  başlığıyla modele geri verilir (reMona `formatExitPlanModeModelContent`).
  Önceki mod `full` ise tam erişim diyaloğu yine açılır (yükseltme kuralı).
  **Serbest metin planı REDDETMEZ:** not, yeni turun görevi olur ve koşu PLAN
  modunda yeniden plan üretir (reMona `plan_approval_feedback`); yeni tur kendi
  onay kartını çıkarır.
  **Plan turu bittikten sonra plan→onay akışı kapanır** (`planFirst = false`):
  onaylanan ya da "Yalnız plan" ile susturulan turdan sonra yazılan "başla"
  YENİDEN plan üretmez. "Yalnız plan" plan modundaysa rozet önceki moda döner.
- **Plan dosyası:** onaylanan plan metni kaybolmaz — plan turu bitince
  `<çalışma alanı>/.remona/plans/plan-<sohbet>.md` dosyasına yazılır (reMona
  `.remona/plans/plan-<sessionId>.md`; üst sınır 81024 bayt, boş plan yazılmaz,
  dosya adı `[A-Za-z0-9._-]` dışını `-` yapar). Sonraki koşularda (plan modunda
  Plan kartı bu yolu **Plan dosyası** etiketi + mono çip olarak gösterir
  (reMona `chat.toolCall.planFile`); yol çalışma alanına GÖRELİDİR ve dosya
  yazılamadıysa satır hiç basılmaz (uydurma yol yok).
  DEĞİLKEN) dosya modele reMona referans metniyle hatırlatılır: "A plan file
  exists from plan mode at: … / Plan contents: … / If this plan is relevant to
  the current work and not already complete, continue working on it."
  Denetim: `npm run check:planmode`.
- **Plan aşaması → build hazırlığı (`PLAN_HANDOFF_NOTE`):** plan turu ile
  uygulama turu arasındaki TEK kanal modelin son mesajıdır (`todo` listesi
  koşuya aittir, diske yazılmaz, sonraki koşuya taşınmaz). Üst düzey plan
  koşusunun gövdesi `plan_handoff: sentMode === 'plan' && !chat.sub` ile gider
  ve ana süreçte sistem istemine `# Plan stage: preparing the build` katmanı
  eklenir: plan, onay sonrası koşunun çalıştırabileceği adım listesi olur
  (numaralı adım · göreli yol + *oluştur/değiştir/yalnız bağlam* · tam
  `old_string` çapası · doğrulama komutu ve eşiği · doğrulanamayan/karar
  ayrımı). Katman izin notundan **önce** gelir, koşunun son cümlesi kısıt kalır.
  Alt ajan plan koşularında bayrak **gitmez**: onay kartı sunulmaz, rapor ana
  ajana döner — "onaylanıp build'de süreceksin" sözü orada yanlış olurdu.
  Doğrulama: `tools/agentprompt-check.mjs` (`check:agentprompt`).
- **Model seçici (çalıştırma menüsü, reMona düzeni):** tek popover, üç bölüm
  (alt şerit YOKTUR — bağlam halkası ve gönder düğmesi composer satırının
  kendisidir). **Sağlayıcı başlığı** (`.rc-head` → `#rcProvBtn`): logo karosu
  (`.rc-logo`, sağlayıcı adının ilk harfi) + sağlayıcı adı + tür rozeti
  (`.rc-badge.kind` = "API") + sağa chevron. Tıklama/üzerine gelme (klavyede →)
  başlığın SAĞINA sağlayıcı menüsünü (`#rcProvFly`, `.rc-prov` satırları +
  "Modelleri yönet") açar; sağda yer yoksa menü SOLA geçer ve genişliği görünüm
  alanına sığdırılır (`placeFly`). Satırlar render'da bir kez basılır; açma
  yalnız `hidden`/sınıf değiştirir (`applyFly(open)`), bu yüzden satır DOM'u
  seçici kapalıyken de durur. **Model listesi** (`.rc-models` → `.rc-scroll`,
  en çok 252px kaydırır): AKTİF sağlayıcının modelleri — satır `.rc-model` =
  ad + `.rc-badge` ("görsel", "Ücretsiz", araçsızda "araçsız"), seçilide
  icons.js check simgesi (`.rc-check`, ✓ metni değil) satırın SAĞINDA.
  Seçili satır arka planla işaretlenmez (reMona radio menüsü: işaret ✓'tir).
  Rozet metinleri `PROV.fmtCtx` / `PROV.fmtPrice` ile Ayarlar → Model listesi
  ile birebir aynıdır; bağlam/fiyat/akıl yürütme bilgisi satır ipucundadır
  (`modelTitle`). Menü, SEÇİLİ modelin sağlayıcısıyla açılır ("hangi modeldeyim"
  ilk bakışta); sağlayıcı değiştirip model seçmeden kapatılırsa sonraki açılış
  yine seçili modele döner. Sohbetin modeli listede yoksa (sağlayıcı
  silindi/model kapatıldı) `.rc-model.missing` satırı "erişilemiyor" rozetiyle
  durur. **Efor kaydırıcısı** (`#rcEffortSlider`, `role="slider"`): reMona
  `composer-thought-slider` yapısı — gri iz (`.rc-slider-track`), gradyan dolgu
  (`.rc-slider-fill`, genişlik `14px + (100% - 28px) × p`), seviye noktaları
  (`.rc-slider-stops`) ve 28px tutamaç (`.rc-slider-knob`). Adımlar modelin
  ETKİN merdivenidir: "Otomatik" (sol uç) + bildirilen seviyeler. **Nokta
  sayısı durak sayısıdır** — "Otomatik" de bir duraktır ve noktası vardır;
  her nokta yüzdeyle konumlanır (`left: i / (durak - 1)`) ve tam olarak
  tutamacın o duraktaki yerine oturur (`space-between` nokta genişliği kadar
  kaydırıyordu). Dolu nokta = seçili durağa kadar (`i <= at`); EN YÜKSEK
  seviyede dolgu içinde dekoratif baloncuklar akar (`.max` + `rcBubble`).
  `.rc-eff-val` seviye adını, `aria-valuetext` aynı adı ekran okuyucuya
  bildirir. Tıklama/sürükleme ve ←/→ (↑/↓), Home/End seviye seçer — yazma yolu
  tek: `setEffort`. Efor bildirmeyen modelde kaydırıcı `.empty` (sönük) durur ve
  `.rc-note` nedenini yazar. **Arama** bölümü `.model-select` açılır listesidir;
  arama seçicisi coder modunda kilitlidir ve nedeni `.rc-note` altında yazar.
  **Tetikleyici metni:** menü açıkken composer'daki model çipi "Model seç" yazar
  (`#runCfgOpenLabel`; boştaki içerik `visibility: hidden` kalır, çipin genişliği
  zıplamaz). **Süzme sözleşmesi:** görünür arama KUTUSU yoktur — menü açıkken
  yazılan harfler `modelFilterQ`'ya eklenir, süzgeç "Modeller" başlığındaki
  çipte görünür (`#rcFilterClear`, tıklama/Esc temizler) ve liste TÜM
  sağlayıcılarda eşleşen modelleri gösterir (satırda `.rc-mprov` sağlayıcı
  adı). Menü AÇIKKEN de anında süzülür: kullanıcı jesti anti-flicker kapısını
  `renderModels(force)` ile açıkça geçer (akış karesi force'suz gelir ve listeye
  dokunmaz). İlk isabet imlenir (Enter ↓'siz onu seçer), eşleşme yoksa
  `.rc-empty` bilgi satırı basılır ve menü kapanışında süzgeç sıfırlanır:
  yeniden açılış TAM listeyle başlar. Klavye: ↑/↓ imleç (`.cursor`), Home/End
  uçlar, → sağlayıcı menüsü, ←/Esc geri, Enter çalıştırır, Esc menüyü kapatır.
  İmleç `aria-activedescendant` ile bildirilir (satırlar `rcm-<i>`/`rcp-<i>`
  kimliğini alır); menü içindeki form kontrolü odaktayken (arama seçicisi,
  kaydırıcı) tuşlar ONA aittir (`rcKeyBelongsToControl`). Tüm seçim yolları tek
  yazma noktasından (`selectModelRow`) geçer: yazma → persist → rozet + liste +
  sohbet yeniden render → menü kapanır ve `aria-expanded` senkronlanır.

  **Model: son seçim + sohbet başına sabit.** Tek yazma yolu `setModel()`
  (`state.config.defaultModel`) "son seçilen" değeri yazar; bu değer YENİ
  sohbetlerin tohumudur (`buildChat`) ve başlamamış sohbetlerle taslak onu
  izler — sekme değiştirip yeni sohbet açınca son seçim gelir. Bir sohbet
  BAŞLADIKTAN sonra (ilk mesaj gitti) modeli DONAR: başka sekmede/sohbette
  yapılan seçim onu DEĞİŞTİRMEZ, geçmiş konuşmaya dönünce hangi modelle
  başladıysa öyle kalır. Açık sohbette menü/palet/telefon seçimi `applyActive`
  ile o sohbete de yazılır; Ayarlar → Genel'deki varsayılan yalnız yeni
  sohbetleri etkiler. Her sohbet kendi `model` alanını taşır (alt ajan devri
  `subagents.js`, istatistik geçmişi `stats.js` onu okur).
  **Düşünme eforu** bu menüde bir KAYDIRICI olarak yaşar (`#rcEffortSlider`):
  kaydırıcı modelin ETKİN merdivenini okur ve tek yazma yolunu (`setEffort`)
  kullanır; "Otomatik" her zaman sol uçtadır. Model çipi seçili eforun adını +
  dikey seviye ölçerini taşır (reMona birleşik tetikleyicisi) — eforun ikinci bir
  çipi/menüsü YOKTUR (aynı bilgi iki yerde durmaz). **Ctrl+M** menüyü açar, **Ctrl+T** eforu döndürür; sesli
  dikte bu nedenle **Ctrl+Shift+M**'e taşınmıştır. **"Modelleri yönet"**
  (reMona "Manage models") sağa açılan sağlayıcı menüsünün son satırıdır
  (`.rc-manage` → `openProvidersFromMenu()`): Model ayarları'nı açar.
  Efor ve arama sohbet bazlıdır (`chat.effort` / `.search`), seçim aynı anda
  sonraki sohbetlerin varsayılanı olur (`state.config.effort` / `.search`);
  model yukarıdaki kurala uyar (son seçim yeni sohbetlere, başlamış sohbet
  kendi modeline).
  **İki yüzey tek sözleşmede:** eforu yazan her yol (çip/menü, komut paleti,
  telefondan gelen komut) `syncEffortSurfaces()` ile HEM besteci çipini HEM
  Ayarlar → Çalıştırma'daki varsayılan seçicisini (`#inEffortDefault`) tazeler.
  İki yüzey aynı değeri göstermezse kullanıcı "seçim tutmuyor" der. Aynı kural
  seviye listesi için de geçerlidir: seçiciler ikisi de modelin ETKİN
  merdivenini (`effortMetaFor` — uç metası + kalem diyaloğu listesi) okur; ham
  `m.effort` doğrudan okunmaz. Telefon ekranındaki efor seçicisi de aynı
  merdiveni sunar (remote yayını model başına seviyeleri taşır; uç susarsa
  bilinen eforlar yedek merdiven).
- **Boş durum:** `#emptyState` — ilk açılışta ve **taslakta** (yeni sohbet/görev
  henüz oluşmadı) mesaj alanını kaplar; besteci altta kalır. Zemin çok düşük
  yoğunluklu marka halesi taşır; ekran başına tek kart gösterilir
  (`.empty-card`, ≤320px; 40px ikon kutusu + başlık + tek satır), örnek
  chip'ler ekranla süzülür.
- **Modallar:** `#modalAsk` metin sorusu, `#modalPick` liste seçimi,
  `#modalKeys` kısayollar, `#modalFile` önizleme, `#modalTask` görev formu,
  `#modalOnboard` sihirbaz, `#modalFullAccess` tam erişim onayı, `#imgLightbox`
  görsel büyütme, toast yığını.
  Alt eylem çubuğu (`.modal-foot`) ayraç + hafif zemin taşır. Açıkken odak
  içeride kilitlenir (`enterModal`/`trapModalTab`), Esc kapatır, kapanışta odak
  açan öğeye döner; hepsi `role="dialog" aria-modal="true"`.
  Kabuk parçaları (`.modal-head`, `.modal-foot`) **flex-shrink'e kapalıdır**
  (`flex: 0 0 auto`); yalnız `.modal-body` esner ve kaydırır
  (`flex: 1 1 auto; min-height: 0`). Aksi hâlde içerik 88vh'yi aştığında tüm
  çocuklar oransal küçülür ve içerik şeritleri kırpılır.
- **Ayarlar ekranı (tam sayfa):** `#settingsScreen` — sekmesi modal DEĞİL:
  `position: fixed; inset: 48px 0 0` ile çalışma alanının üstünü kaplar; üst
  çubuk görünür kalır, sohbet/sağlayıcı düğmeleri `body.settings-open` ile
  gizlenir. Solda 288px gruplu gezinme (`.set-nav` → `.set-group` başlıkları +
  `.set-item` satırları, aktif = `--bg-4` zemin) — **metin-only**, ikon sütunu
  yoktur (İlkeler 3b: 14 satırda ikon, üçünde de AYNI "nodes" vardı). Tepesinde
  "← Çalışma alanına dön" (`.set-back`; ok bir YÖN göstergesi olarak kalır).
  Sağda `.set-main` (kendi kaydırması) → `.set-page`
  (≤940px, ortalanmış) → `.set-head` (27px başlık + tek satır özet + sağda
  eylemler) → `.set-panel` (bölüm gövdesi, `.msec` alt bölümleri).
  Bölümler: genel · gorunum · modeller · tarayici · mobil · kisayollar · bellek ·
  mcp · altajanlar · terminal · gorevler · istatistik · log · guncelleme.
  `selectSettingsTab()` eski adları
  eşler (`saglayicilar`→`modeller`, `calistirma`→`genel`) ve her bölümün canlı
  tazelemesini çalıştırır; çıkışta (`#btnSettingsBack` · Esc) `saveSettings()`
  bekleyen alanları yazar.
- **Model ayarları (usta-detay):** `.ms-card` iki pane: solda `.ms-side`
  (262px; `.ms-group` başlıkları sırayla **"reMona Platform"** (`.main`, marka
  tonu) / "Köprü" / **"Ek sağlayıcılar"** (isteğe bağlı) / "Uygulama", `.ms-item`
  satırı = `.pv-badge` + ad + durum noktası `.ms-dot.ok/.warn/.off/.idle` — nokta
  "etkin" değil **kimlik** gösterir: yeşil yalnız anahtar/reMona girişi varken,
  kimliksiz kayıt `.idle` (nötr çerçeve); katalog da reMona Platform kartıyla
  başlar, altta paket içe/dışa aktarma — `.ms-side-foot` butonları metin-onlydur).
  Sağda `#provDetail`: sağlayıcı detayı ya da "Sağlayıcı
  ekle" kataloğu. Detay: başlık (rozet + ad + tür chip'i + etkin anahtarı `.sw`
  + `…` menüsü) → Ad · Adres · API biçimi (`data-prov="kind"`: Chat Completions uyumlu ↔
  Messages messages; köprüde salt-okunur) → API anahtarı (göz düğmesi
  `data-pact="keyeye"`) → görsel/coder kutuları → **model listesi** (`.ms-model`
  satırı: ad + bağlam rozeti + Vision rozeti + "ayarlı" rozeti + **sınama
  düğmesi** `data-pact="mtest"` + kalem
  `data-pact="medit"` + model anahtarı `data-model-toggle`). Sınama düğmesi her
  model için AYRIDIR: uca küçük ve akışlı bir sohbet isteği gönderilir, İLK
  yanıt parçasına kadar geçen süre ölçülür ve sonuç satırdaki `.ms-testres`
  rozetine yazılır (bekliyor / süre / "hata"; ipucu ham yanıtı ya da hata
  metnini taşır). Sonuç DOM'a YERİNDE yazılır — tam yeniden çizim kullanıcının
  o an yazdığı alanları silerdi. Beklerken düğme kilitlidir; istek ajan
  döngüsüne girmez (gövdede `localSearch` yok) ve ilk içerik parçasında kesilir
  (`check:modeltest`). Katalog:
  `.ms-cat-grid` (2 sütun, `minmax(0,1fr)`) +
  `.ms-cat` kartları, gruplar "köprü"/"Diğer uç noktalar"; sağlayıcı
  yoksa `openProviders()` kataloğu kendiliğinden açar. **Platform (ana bağlantı)
  detayında paket/kota kartı** vardır (`#provPlanBox`): aynı `plan.js` görünümü
  AYRI kutuda çizilir (`render('provPlanBox')`; hedef kutu parametredir ve
  `refresh(boxId)` de o kutuya boyar) + "Konsolda yönet" düğmesi hesabın
  konsolunu açar — reMona sağlayıcı detayındaki "Today's balance" kartının
  eşi. Veri yoksa kart kendi durumunu (giriş yapılmadı / okunamadı) yazar,
  "okunuyor…"da asılı kalmaz (`check:providers`). Metin alanları
  sağlayıcı/bölüm değişiminde ve çıkışta (`applyPending`) yazılır; anahtarlar
  (etkin/görsel/coder/model) anında yazılır.
- **Model ayarları diyaloğu (kalem → `#modalModel`):** tek modelin bağlam/çıktı
  ayarları. `.mm-row` (etiket + `.sw`), etiketlerin yanında `(?)` ipucu
  (`data-icon="help"`, `title` ile). Alanlar: **Akıllı yapılandırma** (açıkken
  çıktı sınırı ve seviyeler sağlayıcının model meta'sından türetilir ve
  `mmLock()` YALNIZ çıktı sınırını kilitler), **Bağlam penceresi**, **En çok
  çıktı token'ı**. Bağlam penceresi **her iki durumda da düzenlenebilir**: uçtan
  türetilenden farklı bir değer "elle ayar" sayılır (`mset.ctx`), satır altındaki
  durum satırı (`#mmCtxHint`) hangi kipin geçerli olduğunu söyler ve değer
  "Modelleri çek" sonrası sağlayıcı meta'sını EZER (uç pencereyi büyütse ya da
  hiç bildirmese de korunur; `Formu sıfırla` işareti kaldırır, değer yeniden
  uçtan izlenir).
  Katlanır **Gelişmiş ayarlar** (`.mm-adv` + `.mm-adv-body`, chevron 90° döner):
  **girdi türleri** (`.mm-chip` kutuları; "Metin" kilitli + `lock` ikonu),
  **model yetenekleri**, **akıl yürütme seviyeleri** (çipler + `+` ile satır içi
  ekleme, `×` ile kaldırma) ve **akıl yürütme parametresi eşlemesi** (mono JSON
  kutusu; `reasoningLevel` metin ve `reasoningBudget` sayısal token yer tutucuları). Alt çubuk: solda "Formu sıfırla",
  sağda Vazgeç/Kaydet. Etkileri: `ctx` bağlam göstergesi, `mset.maxOut` istekte
  `max_tokens`, `mset.levels` efor menüsünün merdivenini belirler (varsa uç metasının seviye listesinin YERİNE geçer), `mset.inputs.image === false`
  modeli görselsiz yapar (ek düğmesi kapanır), `mset.mapping` efor alanını
  kabul etmeyen uçlarda istek gövdesine eklenir. Kayıt model başına `mset`
  olarak saklanır (`enabled` gibi) ve model listesi yeniden çekilse de korunur.
- **MCP bölümü:** kart listesi (`#mcpList`), kart başına test/durum rozetleri;
  liste `window.remona.mcpList` IPC'siyle ana süreçten (`providers/mcp.js`) gelir;
  JSON tanımı elle yazılır (`#inMcpSpec`). Depo katmanından (`<ws>/.remona/mcp.json`)
  gelen sunucular **onaysız başlatılmaz**: rozet `onay bekliyor` (warn) olur,
  çalıştırılacak komut/adres `.mcp-cmd` çipinde yazılır ve düğme **Onayla ve
  bağlan** der; tıklama onayı komut imzasıyla diske yazar (`mcp-approvals.json`) —
  tanım değişirse onay düşer ve yeniden sorulur.
  `computerUse:true` işaretli sunucuların satırında ayrıca **computer-use** rozeti
  görünür: bu sunucu masaüstünü denetler (bilgisayar MCP gibi) ve yerel `computer` aracı
  kapalı olsa bile ajanın ekran denetimi vardır. Rozet metin satırında (`mcp-meta`)
  yer alır, kendi çipi yoktur.
- **İstatistik/Günlük:** `.stat-card` (etiket + 22px sayı + alt not),
  `.stats-table` (sağa yaslı sayısal sütunlar), `.log-box` (mono, `--bg-code`).
- **Sağ yan panel (dock):** `#sideDock` — tarayıcı ve dosya önizlemesi TEK sağ
  kenarda sekmeli yaşar (reMona "Side Pane" karşılığı; ayrı iki aside birlikte
  açılınca sohbet kolonunu eziyordu). Yapı: `.side-dock` (genişliği taşır;
  `browser.js` → `applyWidth` flex-basis yazar) → `.side-pane` (yüzey + gölge +
  `#browserSplit` sürükleme tutamacı) → rail + gövde. Rail (`.sp-rail`,
  `#spTabs`) panel sekmelerini taşır: `.sp-tab` (ikon + etiket + `.sp-tab-x`);
  etiket **PANEL TÜRÜDÜR** (Tarayıcı · Dosyalar · Çıktılar · Ajanlar · Git) ve
  `.sp-tab-count` rozeti panelin kaç içerik sekmesi taşıdığını söyler;
   `app.js` → `RemonaSideDock.refresh` ile tazelenir. `#spAdd` sekme menüsünü (`#spMenu`)
   açar, `#spHide` paneli gizler; görünürlüğün TEK sahibi `RemonaSideDock`tir
   (görünüm OTURUM başına `views` Map; panel gizliyken içerik yaşar: tarayıcı sekmeleri yüklenmeye devam eder).
  **İki düzeyli sekme (kural):** 1. düzey = HANGİ panel (rail, `.sp-tab`),
  2. düzey = o panelin İÇİNDEKİ sekmeler (tarayıcıda `#bpTabs` sayfaları,
  dosyalarda `#fpTabs` dosyaları). İçerik kimliği (sayfa başlığı, dosya adı)
  YALNIZ 2. düzeyde yaşar: rail'e de yazıldığında aynı sekme iki kez üst üste
  çizilmiş gibi okunuyordu (ölçüldü — rail "ikinci-sayfa · deneme", hemen
  altındaki sayfa sekmesi aynı metin). Ayrımı üç işaret kurar: rail durağan
  tür adı yazar, sayfa şeridi içeriğe girintili başlar, sekmeleri bir tık
  küçük ve üst köşeleri yuvarlaktır (içeriğe bağlı "sayfa dili").
  Sekme yokken gövde boş durumu gösterir: `.sp-empty` (başlık + tek satır
   açıklama + `.sp-cards` → üç `.sp-card`: Tarayıcı · Dosyalar · Ajanlar; kart =
  `--accent-soft` ikon kutusu + ad + tek satır not). Ctrl+Alt+B paneli
  gizler/gösterir, Ctrl+Shift+B yalnız tarayıcı sekmesini açar/kapatır.
- **Kapsam (oturum sandbox'ı):** dock + tarayıcı durumu SOHBET başına yaşar.
  Kapsam kimliği sohbet kimliğidir (`app.js` → `browserScopeKey`; alt ajanlar ana
  sohbetinkini taşır) ve üç modülde (dock · tarayıcı · terminal) AYNIdır: sohbet
  değişiminde app.js sırayı dock → tarayıcı → terminal olarak kurar (tek tick; bir
  kare boyunca eski oturumun paneli çizilmesin). `setScope(key)` o oturumun
  görünürlüğünü, açık panel türlerini, sekmelerini, dosya sekmelerini ve
  cihaz/yakınlaştırma durumunu uygular. Kapsam başına yaşayanlar: dosya sekmeleri,
  panel görünürlüğü + öndeki tür, tarayıcı paneli açık/kapalı, cihaz (mobil çerçeve
  + UA), yakınlaştırma varsayılanı, bul/konsol/ekran görüntüsü kutuları, kapatılan
  sekme yığını, "panel bu oturumda açıldı mı". Hedef oturumda panel hiç
  açılmamışsa dock KAPALI gelir (başka oturumun paneli miras alınmaz). GLOBAL
  kalanlar (pencere/uygulama tercihi): panel genişliği, kod sarma anahtarı,
  varsayılan adres, tema. Diske YALNIZ içerik yazılır (sekme adresleri, dosya
  yolları, cihaz/zoom → `chat.browser.tabs` · `chat.browser.panel` ·
  `chat.panel.files`); GÖRÜNÜRLÜK bellektir — uygulama açılışta panelsiz başlar.
  Denetim: `npm run check:dockscope` (iki sohbetli kurgu + yeniden açılış).
- **Gömülü tarayıcı paneli:** `#browserPanel` (dock sekmesi) — sekme çubuğu
  (`#bpTabs`, `.bp-tab` + `.on` + `.bp-tab-spin` + `.bp-tab-x`, `+` →
  `#bpTabNew`; sekme sağ tık menüsü `#bpTabMenu`, sürükleyerek sıralama
  `drop-before`/`drop-after` göstergesiyle); araç çubuğu üç gruptur: `.bp-nav`
  (geri/ileri/yenile/durdur, çerçeveli kutu), `.bp-addr` (bağlantı göstergesi
  `#bpSec` + adres + hazır adres menüsü, odakta halka), `#bpGo` + `#bpClose`;
  ikinci satır `.bp-head-2` (sayfa başlığı + `#bpDevice` cihaz menüsü +
  `.bp-actions` ikon grubu). `#bpViewHost` (sekmeler üst üste; aktif olan `.on`
  ile önde). Sayfada bul çubuğu (`#bpFindBar`, Ctrl+F: `#bpFindInput` +
  `#bpFindCount` "3/17" + ileri/geri/kapat) araç çubuğunun altına açılır.
  Durum satırı (`.bp-foot`): durum metni + hedef bağlantı (`#bpLink`, fare
  bağlantı üzerindeyken) + yakınlaştırma rozeti (`#bpZoom`, yalnız %100'den
  farklıyken; tıkla → sıfırla). Mobil önizlemede host `.device` sınıfı alır:
  `::after` rozeti cihaz ölçüsünü yazar, aktif webview `--dev-w/--dev-h` ile
  çerçevelenir. Konsol (`#bpConsoleBox`) ve ekran görüntüsü kutusu panelin
  altına açılır. Dar pencerede (≤900px) dock tam genişlikte sabit katman olur;
  `pointer: coarse` hedefleri büyütür.
- **Ekran görüntüsü kutusu — görünürlük sözleşmesi:** kutuyu dolduran şey
  KİMİN karesidir (`renderer/browser.js` `screenshot({ origin })`).
  **`origin:'user'`** (yalnız `#bpShot`/`#bpFullShot` düğmeleri): kutu açılır,
  `sc.shot` güncellenir, şeride (`sc.strip`) kare düşer — kullanıcı kendi
  istediği an kendi karesini görür. **`origin:'agent'` (varsayılan)**:
  kutu AÇILMAZ, şeride GİRMEZ, `sc.shot` DEĞİŞMEZ; yalnız kısa bir "alındı"
  bildirimi çıkar (`notifyShot`; arka arkaya çağrılarda tek bildirim
  tazelenir). Gerekçe: ajan karesi zaten iki yerden geliyor — dosya yolu
  (`path`) ve görsel modele taşınan data URL (`inline`); kullanıcının baktığı
  yer boşuna değişmesin. Yan etki: kutu yalnız kullanıcının karesini
  gösterdiği için "Diske kaydet" (`#bpShotSave`) o kareyi kaydeder; ajanın
  karesi kendi `path`'iyle dosyaya yazılır (dosya yolu `sc.shot`'a koşulsuz
  yazılmaz). Denetim: `npm run check:agentbrowser` (kaynak sözleşmesi
  iddiaları; canlı panel Electron gerektirir).
- **Dosya paneli (dock sekmesi):** `#filePane` — `#fpTabs` (dosya başına
  `.fp-tab`: ikon + ad + `.fp-tab-x`), `.fp-tools` ikon satırı (satır sarma
  `#fpWrap` — `code-wrap` ayarını çevirir, içerik kopyala `#fpCopy`, sistem
  uygulamasında aç `#fpExternal`, tümünü kapat `#fpCloseAll`), `#fpBody`
  (`pre.file-view`; `html.code-wrap` iken sarar) ve `.fp-foot` (`#fpInfo`:
   yol + boyut). Dosya sekmeleri OTURUM başına `RemonaSideDock` görünümünde yaşar (yollar
   sohbete yazılır); modal önizleme sekmeleri `state.fileTabs`tır.
- **Git paneli (dock sekmesi):** `#gitPane` — `.gt-head` (`#gtRefresh` ·
  `#gtClose`), `#gtBranch` (dal + uzak iz rozeti ↑/↓ + "ayrık HEAD"/"henüz commit
  yok" bayrakları + `#gtBranchSel` + ⋯ menüsü `#gtBranchMenu` + "Yeni dal"),
  `.gt-sync` uzak satırı, `#gtBody` (bölümler: Sahnelenen · Değişen · İzlenmeyen ·
  fark görünümü · commit detayı · son commit'ler) ve `.gt-commit-box` (`#gtMsg` +
  `#gtAmend` + `#gtCommit` + `#gtCommitHint`; Ctrl+Enter commit eder, amend
  işaretliyken düğme "Düzelt" olur). Satır: `.gt-code` (tek harfli durum rozeti —
  M/A/D/R/C/U; renk YALNIZ buradadır), `.gt-path` (dizin sönük), `.gt-what`
  (düz Türkçe etiket), `.gt-stat` (`+N`/`−M`; ikili dosyada `.gt-bin` "ikili"),
  `.gt-row-btns` (yalnız ilgi üzerinde görünür: "sahnele" · "çıkar" · "geri al" —
  liste sakin kalır). Bölüm başlığı sayıyı (`.gt-count`) ve toplu düğmeyi
  ("tümünü sahnele"/"tümünü çıkar") taşır; `#gtSum` toplam `+N −M` rozetidir.
  Fark gövdesi `.gt-diff-body` (`+`/`-`/`@@`/meta satırları renkli, kendi içinde
  kaydırılır), başlığında `#gtDiffWsToggle` (`-w`) ve `#gtDiffClose` vardır.
  Bir commit satırı `.gt-commit-row-item` detayı açar (`.gt-commit-meta`: sha ·
  konu · yazar · zaman); aynı anda TEK görünüm açıktır (fark ↔ commit detayı).
  Sekme rozeti **değişen dosya sayısıdır** (`spTabHTML`e `minCount = 1`:
  tarayıcı/dosya sekmelerinde "1" gürültüdür, git'te anlamlıdır).
  **Yıkıcı eylem iki adımlıdır:** "geri al" ilk tıkta `.gt-row.armed` +
  "emin misin?" olur ve 4 sn sonra kendini kurar; izlenmeyen dosyada HİÇ
  çizilmez (o dosya geri alınamaz). "Dalı sil" de aynı ritimdedir ve ikinci
  adımda "Yine de sil (zorla)" SUNAR — zorlama yalnız burada, kullanıcı onayıyla
  doğar (`--force` hiçbir uzak komutunda üretilmez). Uzak düğmeleri sınıflandırılmış
  hatayı ve çaresini yazar (kimlik sorulamaz: `GIT_TERMINAL_PROMPT=0`); `pull`
  `--ff-only`, uzak izi olmayan dalda `push -u` ile bağlanır. Yazma sürerken panel
  kilitlidir (`busy` — düğmeler pasif, ipucu "işleniyor…"). Panel **komut
  üretmez**: her şey `git:*` IPC'den (`providers/git.js`) geçer — kabuk yok, dal
  adı beyaz liste, kimlik sorulmaz, okuma komutları dizin kilidi tutmaz.
  `.env`/anahtar dosyasının **farkı taşınmaz**: satır `.sens` işaretlidir, tıklama
  içerik yerine gerekçe basar; ağaç farkından ve commit yamasından hassas bölümler
  gövdeden ayıklanır. Panel kapsam başına durum TUTMAZ
  (içerik tamamen çalışma alanından türer); sohbet değişiminde `syncGitScope`
  görünürse tazeler, **koşu bitince `syncGitAfterRun`** panel AÇIKSA tazeler ve
  klasör kartının dal satırını önbelleği atlayarak okur (`git:branch` `force`
  parametresi 30 sn önbelleği düşürür). Denetim: `npm run check:git`.
- **Tümleşik terminal (sohbetin altında):** `#termDock` (`.term-dock`) —
  `#main` içinde, besteciden SONRA gelen son katman; üstünde `#termSplit`
  (5px, `row-resize`; yükseklik `--term-*` yok, `config.terminal.height`).
  Başlık şeridi: `.term-title` (düz "Terminal" metni — ikon yok), `#termScope` (proje klasörü
  adı, tam yol `title`'da; `direction: rtl` ile kuyruktan kırpılır),
  `#termStatus` (rozet: "çalışıyor · cmd.exe" / "bitti (kod N)" / "hazır";
  hata durumunda `--danger-fg`), ikon düğmeleri (`#termCopy` · `#termClear` ·
  `#termRestart` · `#termStop` · `#termClose`). Gövde `#termBody`: satır başına
  `.tl`, stilli metin run'ları `span` (SGR → satır içi stil; 16 temel renk
  `--ansi-*`), blok imleç `.term-caret` (odak dışında sönük, odakta yanıp
  söner). Sağ altta `#termJump` (kullanıcı yukarı kaydırdıysa). Zemin
  `--term-bg`, yazı tipi `--term-font` (ayar devralmayı kapatırsa). Görünürlük
  ve oturum ömrü `renderer/terminal.js`'in; süreç `providers/terminal.js`'te
  (ana süreç) yaşar — panel gizlense de kabuk çalışır.
- **Mobil uzaktan denetim (Ayarlar → Mobil):** `.remote-card` (durum satırı:
  başlık + `.remote-badge` "Bekliyor/Hazır" + `#btnRemoteToggle`, alt satır:
  `#btnRemoteRefresh` · `#btnRemoteCopy`), `.remote-qr` (beyaz zeminli
  `#remoteQr` tuvali — açık temada da beyaz kalır), `.remote-url` (`#remoteUrl`:
  adres yazılı + seçilebilir — QR okutamayan yol) ve `.remote-devices` /
  `#remoteCounters` (cihaz IP'si, son görülme, sayaçlar, canlı SSE noktası).
  Sunucu ANA SÜREÇTE (`providers/remote.js`): yalnız LAN arayüzüne bağlanır;
  jeton sabit zamanlı doğrulanır ve başlıktan (`Bearer` / `X-Remote-Token`) ya
  da `?t=`'den gelebilir (EventSource başlık gönderemez); "QR'ı yenile" jetonu
  döndürür (SSE istemcileri düşer), "Durdur" kapatır.
  **Telefon uygulaması** `providers/mobile-page.js`'tedir (tek dosya, dış kaynak
  yok): dört görünüm — *Sohbetler* (ekran sekmeleri + arama + "derin" mesaj içi
  arama + sohbet menüsü: aç/adlandır/sabitle/okunmadı/arşivle/sil), *Aktif*
  (transkript: araç satırları, düşünce çipi, onay ve plan kartları, kuyruk,
  "Devam et"; ayar sayfaları: model/efor/arama/izin/plan), *Dosyalar* (kök
  kapılı gezinme + okuma) ve *Terminal* (masaüstünde açık kabuğun düz-metin
  aynası + yazma). Durum TEK yükten gelir ve **SSE ile itilir** (`/api/events` ←
  ana süreçteki `remote.broadcast()`, yayın kaynağı renderer `remotePublish`);
  SSE kurulamazsa 2,5 sn'lik yoklamaya düşer. Telefondan gelen komutlar
  (13 ad: `send` · `stop` · `continue` · `new` · `open` · `rename` · `pin` ·
  `archive` · `unread` · `delete` · `config` · `approve` · `term`) renderer'da
  UYGULANIR (`remote:command` → `remote:ack`, 8 sn): mesaj sohbetin NORMAL
  gönderim yoluna girer (koşu sürüyorsa önce steer, olmazsa kuyruk), durdurma
  `stopStream()`, yeni sohbet `startDraft(mode)`, açma `selectChat(id)`,
  silme `deleteChat(id)`, plan onayı `approvePlan(chat, msg, exec)`, araç izni
  masaüstüyle AYNI uçtan (`POST /v1/agent/approve`) çözülür; ayarlar masaüstü
  setter'larının aynı mutasyonlarıdır. `term` ve okuma sorguları (`fsList` ·
  `fsRead` · `termTail`) ANA SÜREÇTE yanıtlanır; dosya kökleri renderer'ın
  yayınladığı durumdan gelir ve `path.resolve` ile doğrulanır (kullanıcı
  klasörü panelden opt-in). Derin arama renderer'a sorulur (`remote:query` →
  `remote:queryResult`). Gönderilmemiş masaüstü taslağı varken açma/yeni sohbet
  ONAYSIZ yapılmaz (açık hata döner). Telefon betiği kullanıcı metnini
  `innerHTML` ile YAZMAZ (markdown-lite DOM kurar). QR, gömülü
  `vendor/qrcode-generator.js` (MIT) ile çizilir; tuval geometrisi
  `data-modules`/`data-pad` ile dışa verilir (testler modül ve sessiz bölgeyi
  oradan doğrular).
- **Genel bağlantı (Ayarlar → Mobil → "Genel bağlantı (remona.net)"):**
  `#relayTitle` + `#relaySub` + `#relayBadge` ("Bağlı/Kopuk") + `#btnRelayToggle`;
  alt satırda `#relayEndpoint` (köprü ucu, `.relay-input`) · `#btnRelayKey`
  (yeni cihaz anahtarı) · `#btnRelayCopy` (genel adres), `#relayKeyText` (anahtar
  özeti + istek/yanıt sayaçları) ve bağlıyken `.remote-qr` içinde `#relayQr`
  (aynı çizici: `qrDraw('relayQr','relayQrBox',…)`). Ayarlar `state.config`
  (`relayEnabled` · `relayEndpoint` · `relayKey`) içinde yaşar; anahtar
  renderer'da üretilir ve `relayConfigure` ile ana sürece itilir (açılışta da
  itilir, böylece kanal yeniden kurulur). Ana süreç tarafı
  `providers/relay.js`: dışa bağlanan istemci, gelen istekleri yerel
  `remote.dispatch`'ten geçirir — jeton/CSRF/komut kapıları LAN ile AYNI.
- **Çalışan işler (rozet + panel):** `#jobBadge` / `#jobPanel` — terminal
  PANELİ kapalıyken de süren işleri (canlı kabuk · izlenen süreç · arka plan
  komutu) tek yerden görür ve durdurur. Rozet sağ alt köşede bir hap:
  nabız noktası + sayaç; iş yoksa `hidden`.
  **GÖRÜNÜRLÜK:** rozet YALNIZ terminal paneli **kapalıyken** çıkar. Panel
  açıkken aynı bilgi zaten iki yerde dururdu (İlke 4): başlıktaki
  `#termStatus` "çalışıyor · cmd.exe" yazar, arka plan komutları sohbette
  `.bg-card` olur. Yüzeyin anlamı tam olarak "panel kapalıyken de sürüyor"
  bilgisidir. Durum `RemonaTerminal.isOpen()`'tan okunur; 1 sn'lik tur
  kendiliğinden tazeler.
  **YERLEŞİM KURALI:** rozet `fixed; right/bottom: 14px`, panel ise
  `bottom: calc(var(--composer-h, 138px) + 12px)` — yani `.toasts` ve
  `.scroll-down` ile AYNI bantta. Panel besteciye ASLA binmez: `bottom: 52px`
  ölçümde besteciyle 18–24 bin px² çakışıyordu (gönder düğmesi erişilemez).
  Bu yüzey İstisnadır: pencerenin altında serbest köşe yoktur (besteci
  ortalanmış, geniş pencerede neredeyse tam genişlikte), yeni bir sabit
  yüzey eklenirse önce bu bant ölçülür.
  **Kapanış sözleşmesi** diğer menülerle AYNI: dış tık + Esc + kapat
  düğmesi; rozet `aria-expanded`/`aria-controls` taşır. Panel cam yüzeydir
  (`--glass` + `--blur`).
  Katman: 9998/9999 **bilinçli istisnadır** (uzun modal açıkken bile görünmeli);
  `check:tokens` bunu istisna sayar, ölçeğe sokma.
- **Bilgisayar kullanımı canlı yüzeyi (`renderer/computer.js`):** ajan
  masaüstünü fiilen sürerken kullanıcının göreceği tek yüzey. Modül DOM'u
  KENDİSİ kurar (index.html'de kap yok — `browser.js`'in çerez sekmesi
  deseni), `app.js` yalnız `RemonaComputer.init()` çağırır ve rozet/ayar
  senkronunu `onComputerState` olayına bağlar.
  - `.cv-band` — besteci üstünde, **solda** duran bant (`left:18px`, bildirim
    yığını sağ altta, yan dock sağda olduğu için hiçbiriyle çakışmaz).
    `role="status" aria-live="polite"`. Beş hâl `derive()` ile belirlenir:
    `hidden` · `live` · `recent` · `idle` · `revoked`; sınıf `cv-<hâl>` olur.
    Canlı hâlde metin **"Bilgisayar kontrol ediliyor"** + eylem ayrıntısı +
    `.cv-clock` (geçen süre) + `.cv-more` (Ayrıntı) + `.cv-stop` (Durdur).
    Nabız `.cv-live .cv-dot` ile atar; `prefers-reduced-motion` altında durur.
  - `.cv-panel` — bantın üstünde açılan ayrıntı paneli: `.cv-shot-img`
    (ajanın gördüğü kare, kullanıcı isteyince) · `.cv-list .cv-row` (eylem
    günlüğü; `cv-row-start|done|error`, `cv-row-ms` süre) · `.cv-foot`
    (`.cv-resume` = Yeniden aç). Dış tıklamayla ve Esc ile kapanır.
  - **Veri hattı:** `providers/computer.js` her komutu `run()` tek hunisinden
    geçirir; huni yayın yapar. `computer:activity` (olay başına tek kayıt) ve
    `computer:state` (ayar + durum) ana süreçten gelir. `computer:status` tam
    anlık görüntüyü, `computer:panic` geri almayı, `computer:preview` küçültülmüş
    kareyi verir.
  - **Geri alma (`panic`):** yardımcı süreç ölür VE `revoked` damgası basılır;
    ajanın elindeki koşunun sonraki eylemi net sebeple reddedilir. Ayar
    bayrağı da kapanır. Yalnız `computer:setEnabled(true)` yeniden açar.
  - **Gizlilik:** yayınlanan kayıtta yazılan metin ve pano İÇERİĞİ bulunmaz,
    yalnız uzunluk (`.cv-row-detail`). Sınamalar: `check:computerlive` (saf)
    ve `check:computerband` (Electron/CDP uçtan uca).
  - **Çizim senkrondur, rAF ile DEĞİL:** kare üretmeyen pencerede rAF
    tetiklenmez ve güvenlik göstergesi ekranda kalması gereken anda kaybolurdu.

## Pencere kromu ve üst çubuk

Pencere zemini ve başlık çubuğu katmanı tema ile eşitlenir: `main.js`
`titleBarOverlay` rengi `--bg` ile aynı (#141414) başlar; renderer görünüm
değiştiğinde `remona.setChrome({color, symbol})` ile günceller (açık tema:
#f7f7f7 / #525252). Sabit `#0b0d12` benzeri krom rengi yazma.

**Üst çubuk tek renktir.** Başlık çubuğu baştan sona `--bg` taşır; marka
bölgesi için ikinci bir ton, dikey ayraç ya da gradyan durağı YOKTUR — üst
şerit hiçbir x konumunda kesilmez (keskin gradyan durağı yüksek DPI'da bulanık
bir "karışma" olarak görünüyordu):

- Altındaki ince ayraç (`border-bottom: 1px var(--hairline)`) ve yumuşak gölge
  tüm genişlikte TEK çizgi olarak akar.
- Kenar çubuğu yüzeyi (`--bg-2`) üst çubuğun ALTINDA başlar (`top: 48px`) ve
  kendi üst ışığını kendi tepesinden alır; üst çubukla paylaşılan bir gradyan
  yoktur.
- Kenar çubuğunun sağ ayracı da 48px'ten aşağı iner; üst şeride taşmaz.
- `#titlebar` içinde sözde öğe (::before/::after) ile bant çizmeyin: konumlanmış
  sözde öğeler akıştaki içeriğin üstüne boyanır (gerekirse `isolation: isolate`
  + `z-index: -1` şart), ayrıca renk kırılmasını geri getirir.

## Hareket

- Süreler 120-200ms; tek eğri `--ease`; yalnız durum değişimini anlatır
  (kart aç/kapa, sekme, modal, hover kabarması).
- Hover'da ölçü değişimi yalnız kartlarda ve ≤3px; basma 1px.
- Akan koşuda "nefes" ve canlı süpürme: düşünce satırının sol şeridi (`breathe`),
  çalışan alt ajan çerçevesi (`breathe-border`) ve çalışan araç satırı başlığı
  (`toolSweep`) düşük yoğunluklu ışıkla "canlı" işareti verir.
- Besteci izin modu aurası: `.composer-box:focus-within`, `#btnPerm[data-perm]`
  durumuna (`plan` mavi, `ask` mor, `build`/`full` kehribar) göre kendi mod
  tokenlarıyla (`--mode-*-border`, `--mode-*-bg`) odak halesi üretir.
- Zengin Markdown ve Mermaid: GitHub uyarı kutuları (`.md-alert-*`), çoklu slayt
  karuseli (`.md-carousel` + `.md-carousel-dots`), matematik blokları
  (`.md-math-block`/`.md-math-inline`), tıklanabilir `file://` ve `sidecar://`
  hapları ile `<agent-embed>` widget'ları ve Mermaid SVG diyagramları (`renderMermaidSvg`)
  sabit hex renk yerine tema tokenlarını (`--bg-2`, `--bg-3`, `--text`, `--purple*`,
  `--warn-fg`) kullanır; Mermaid düğümleri hover'da 1.5px yükselir, kesikli/geri
  besleme okları `mermaidEdgeFlow` ile akar.
- Toast bildirimleri: `toast()` ve `toastWithAction()` durum ikonunu (`check`,
  `warn`, `info`) DOM'da `.ico` olarak kurar, altta `.toast-progress` zamanlayıcı
  çubuğu (`toastTimer`) erir ve kapanışta `.toast-out` ile yumuşakça sönümlenir
  (`el.textContent` yalnızca mesaj metnini korur).
- **Hareket katmanı** (`styles.css` → "hareket katmanı" bölümü): giriş
  animasyonları sınıfla çalışır (`rowIn`, `cardIn`, `amIn`,
  `brandBreath`, `haloPulse`, `saSheen`, `saDotPulse`, `saSwap`, `spCardIn`,
  `btwDrawerIn`, `obPageIn`, `carouselSlideIn`). Sınıflar JS'ten gelir
  (`app.js` → `RemonaMotion.replay`): sınıf kalkınca animasyon tekrar
  oynayabilir. Tetikleyiciler: ekran değişimi (kenar çubuğu listesi), model
  menüsü ve hesap menüsü açılışı, ayarlar sağlayıcı listesi tazelemesi, boş
  durum girişi, sağ dock boş ekran kartları (`#spEmpty.anim-in .sp-card`),
  `/btw` yan soru çekmecesi (`#btwDrawer.anim-in`), ilk açılış sihirbazı adım
  geçişi (`.ob-page.anim-in`), karusel slayt geçişi (`.md-carousel-slide.anim-in`),
  hesap alt satırı metin değişimi ("giriş yapılmadı" → "Ücretsiz plan") ve
  giriş çağrısının belirmesi.
  Kademeli girişler `nth-child` gecikmesiyle yazılır (satır başına ~14-16 ms,
  en çok 7-8 satır), satır içi stil KULLANILMAZ.
  Kural: giriş efekti içeriği gizlemez (`fill-mode: both` son kareyi tutar) ve
  hiçbir katman kutuyu taşırmaz — kaydırılabilir bir kabın (ör. `.empty`,
  `overflow: auto`) içine taşan/ölçeklenen sözde öğe sağ kenarda kaydırma
  şeridi çizer; böyle yerlerde yalnız `opacity` taşınır. Yeni hareket eklerken
  önce "bu bilgi zaten hareketle mi anlatılıyor?" diye bak (aynı geçişi iki
  katmana koymak titreme üretir).
- `prefers-reduced-motion: reduce` tüm animasyonları/geçişleri kapatır.

## Kurallar

- Sabit hex renk yazma → token ekle. Beyaz/siyah alfa katmanları da tokenla
  yazılır (`--hover*`, `--raise`, `--track`, `--strong`, `--code-fg`): açık tema
  bu tokenları ters çevirir, aksi hâlde açık temada "beyaz üstü beyaz" oluşur.
- Kabarık yüzey eklerken üçlüyü birlikte uygula: `--surface` + `--sheen-soft`
  + gölge. Yalnız gölge ya da yalnız gradyan "yarım" durur.
- Yeni bir yüzen katman (menü/modal/palet) cam olur: `--glass` + `--blur`.
  Cam yüzeyin altındaki içerik blur'a değer olmalı; sabit zeminde cam kullanma.
- Menü açılış yönünü değiştirirken `.menu` tabanının `top`'unu EZ ve konum
  kuralını `.menu.<sınıf>` olarak yaz (ör. `.menu.account-menu`): aynı
  özgüllükteki kural kaybederse `top` + `bottom` birlikte kalır, yükseklik
  containing block'tan türer ve menü içeriği görünmez bir şeride çöker.
- Vurgu halesini (`--glow`) yalnız odak/seçili/birincil eylem/marka için kullan;
  durumsuz öğeye hale verme.
- Yeni geçiş yazarken `var(--ease)` kullan; süre 120-200ms aralığında kalsın.
- Emoji ya da metin simgesi ekleme → `icons.js`'e ikon ekle (`P` haritası;
  kalın çizgi gerekiyorsa `{ body, sw }`); boyutu sayı olarak ver, rem'e
  çevrilir. Marka işareti gerekiyorsa `mark()` — yeni geometri yazma.
- İkon eklemeden önce İlkeler 3b'yi uygula: **yandaki metin zaten o şeyi
  adıyla söylüyorsa ikon YAZILMAZ.** Menü satırı, gezinme satırı, bilgi
  kartı, "N kaynak"/"Terminal"/"Arşivi göster" gibi satırlar metin-only'dir.
  İkon yalnız (a) ikon düğmesi olarak ya da (b) metin yetmediği yerden
  (izin modu, boş durum kartı, araç satırı, uyarı bandı) gelir.
- Bir ikonun kullanımı bittiyse `P`'den de silinir; harita yalnız **yaşayan**
  ikonları tutar. Silinen ikona ait CSS kuralı (`.x .ico`, `.x-ico`) de aynı
  pakette temizlenir — ölü seçici bırakma.
- Yeni kontrol eklerken önce "popover/sekme/palet arkasına" seçeneğini değerlendir.
- **Yıkıcı eylem İKİ ADIMLI olur, geri dönüş yolu da ÇİZİLİR.** Geri alınamayan
  bir kayıp (ileti kesme, dosya üzerine yazma, dosya silme) tek tıkla olmaz:
  ilk tık silahlanır (`data-armed` + `.armed` kırmızı kenar, 4-5 sn sonra
  kendini kurar), ikinci tık uygular (`renderer/git.js` "geri al"/"dalı sil",
  iletideki sıfırlama). Ama silahlanma TEK BAŞINA yetmez — eylemin geri dönüş
  yüzeyi de yazılır. Kalıp: sıfırlama ("bu noktaya sıfırla") kesilen iletileri
  ve dosya içeriklerini SAKLAR, geri dönüş `chat.revert` (renderer) +
  `providers/revert.js` `redo/` kaydıdır (ajan döngüsü `stage`/`clear`/`commit`
  eşi); yeni bir istem gönderilince geri alma kesinleşir ve kayıt düşer.
- **Sonuç TOAST'a bırakılmaz — geri alınabilir eylem ŞERİT bırakır.** Kullanıcı
  "geri dönebilir miyim?" sorusunu toast kaybolduktan SONRA sorar. Bu yüzden
  kesme noktasında KALICI bir şerit durur (`.rv-strip`): ne olduğu, etkilenen
  yollar (çip listesi, 6'dan sonrası "+N") ve eylem düğmesi (Yinele) tek satırda.
  Toast yalnız "iş oldu" bilgisidir, geri dönüş yüzeyi değildir.
- Metin ikincilse `--dim` kullan; `--dim` zeminlerde WCAG AA (≥4.5:1) kalacak
  şekilde ayarlıdır, koyulaştırma. Ölçüt dört yüzeyin EN KÖTÜSÜdür (`--bg-4`:
  koyu #303030 → 4.58:1, açık #e8e8e8 → 4.62:1). Yeni bir yüzey ya da metin
  token'ı eklerken `node tools/contrast-check.mjs` koş; kapı dört yüzeyi iki
  temada birlikte ölçer.
- Uzun listeler kenar çubuğunu yutmasın: proje görev listesi ilk **5** satırı
  gösterir, kalanı `.proj-more` anahtarına ("Daha fazla göster (n)") katlanır.
  Katlanmış listenin içinde AKTİF satır her zaman görünür kalır — seçili öğe
  anahtarın arkasına saklanırsa kullanıcı nerede olduğunu göremez. Anahtar
  `aria-expanded` taşır ve açılma durumu kalıcı saklanmaz (varsayılan kısa kalır).
- Modal kabuğu (`.modal-head`, `.modal-foot`) flex-shrink'e kapalı
  kalır; kaydırıp esneyen tek parça `.modal-body`'dir. Kaydırılabilir bir
  flex çocuğun `min-height: auto`'su 0'a çözülür: `flex-shrink: 0` yazılmazsa
  içerik uzunluğuna göre başlık/alt çubuk kırpılır.
- Ayarlar tam sayfa kalır (modal değil): yeni bir ayar bölümü `.set-panel`
  olarak eklenir ve sol gezinmeye `.set-item` satırı verilir; bölüm içeriği
  kendi `#id`'lerini korur (canlı tazeleme `selectSettingsTab` içinde).
  Yeni bir sağlayıcı alanı eklerken `providers.js` içindeki `detailHTML` +
  `readForm` çiftini birlikte güncelle — kaydetme yolu form alanlarını
  `data-prov="…"` üzerinden okur.
- Ayarlar formu AÇILIŞTA config'ten doldurulur (`openSettings` →
  `fillRunDefaults`): kaydetme yolu (`saveSettings`) alanları okuyup yazdığı
  için, doldurulmayan bir formdan çıkış config'i SİLER (çalışma alanı boşalır,
  izin modu seçicinin ilk seçeneğine düşer). Yeni bir ayar alanı eklerken
  doldurma ve okuma çiftini birlikte yaz; `check:ide` "ayarlar ziyareti
  config'i bozmuyor" iddiasıyla bunu denetler.
- Beceri kitaplığı (Ayarlar → Beceri kitaplığı) **salt-okunur görünümdür**:
  SKILL.md paketleri `.remona/skills` kökleriyle gelir, panel yalnız liste +
  arama + gövde önizlemesi gösterir (main.js `skills:list`/`skills:read`
  uçları, ikisi de salt-okunur `providers/skills.js` üzerinden). Panel kurulum arayüzü DEĞİLDİR — kurulum arayüzü koymayın; paketler proje klasörüyle
  gezer. Satır açılınca gövde `skills:read`'den gelir; stat önbelleği (318+
  beceri ~10 ms tur taraması) ana süreçte tutulur, panel verisini YOKSAYAR.
- Klavye odağı görünür olmalı: yeni kontrol `:focus-visible` halkasını
  devralır (styles.css sonundaki a11y bloğu); `outline: none` tek başına yazılmaz.
  Kendi odak halkasını taşıyan alanlar (`.field input`, `.modal textarea`,
  `.bp-addr`, `.prov-grid input`…) `:focus-visible` listesinde susturulur.
- Menü/popover içinde iç içe buton: `.menu > button` yalnız menü öğesini
  biçimler; popover satır eylemleri `.sp-btn` gibi kendi sınıfını taşır
  (`width: 100%` mirası satır içeriğini ezip taşırır).
- Tıklama hedefleri ≥24px (`.cl-add`, `.proj-add`, `.ci-actions button`…).
- Dar pencerede yan panel (`.side-dock`) sohbet kolonunu yutamaz:
  uygulanan genişlik `MIN_MAIN_W` ile kırpılır (browser.js → `panelMaxWidth`);
  900px altında panel sohbete sığdırılmaz, tam genişlikte katman olur.
- Yan panelde panel türlerini `hidden` ile değiştir: görünmeyen tarayıcı
  sekmesinin webview'i DOM'da KALIR (yukarıdaki z-index kuralı); `hidden` yalnız
  panel kabuğuna uygulanır. Panel görünürlüğünün TEK sahibi `RemonaSideDock`'tur
  (app.js); `browser.js` panel bayraklarını doğrudan yazmaz, `enter`/`leave`
  çağırır — aksi hâlde iki panel aynı anda açık kalır ve dock durumu kayar.
- Pasif sekme webview'ini `visibility: hidden`/`display: none` ile gizleme:
  Chromium gizli konuk sayfayı arka plana atar, `loadURL` saniyelerce gecikir.
  Sekmeler `z-index` ile örtülür (aktif `.on` önde).
- En alta in düğmesi besteci yüksekliğini izler (`--composer-h`); sabit
  `bottom` yazma.
- Koordinasyon (ajanlar arası mesaj, yazma engeli) **sohbete yazılmaz**: bu
  kayıt tur başında modele `role:'system'` notu olarak gider
  (`providers/collab.js → noteText`) ve yalnız **"Ajanlar" panelinde** görünür.
  Sohbet yalnız kullanıcıyla konuşur; ajan-ajan trafiği için sohbete kart/toast
  ekleme (`app.js` `collab_message` dalı yalnız `RemonaAgents.pushMessage` çağırır,
  engel `RemonaAgents.noteBlocked` ile panele düşer).
- **Her kontrolün bir BAĞI olur — `check:uibind` iki yönü de denetler.**
  (A) DOM'da durup hiçbir koda bağlı olmayan kontrol ÖLÜ YÜZEYDİR: tıklanır,
  hiçbir şey olmaz. (B) JS'in `$('#x')` ile yazdığı ama DOM'da bulunmayan kimlik
  HAYALET HEDEFTİR: `if (el)` koruması yüzünden ne hata verir ne test düşer,
  bilgi sessizce buharlaşır. Yeni kontrol eklerken bağını aynı pakette yaz;
  yeni bir durum satırına yazıyorsan o satırı da aynı pakette ekle. Bağlı sayılma
  ölçütü: `#id` JS'te geçiyor · `[data-*]` genel seçicisi var · delege eden
  atasının kimliği/sınıfı JS'te. **Stil sınıfı bağ DEĞİLDİR** (`.model-select`
  taşıyan ölü bir `<select>` bağlı sayılmaz).
- **Bileşenin kendi dolgusu üzerindeki metin ayrı ölçülür: `check:compcontrast`.**
  `check:contrast` yalnız metin tokenlarını yüzeylere karşı ölçer; dolgu + metin
  çiftini görmez. Vaka: `.btn-oauth` `--accent` dolgu + `#fff` metin = **2.77:1**
  ve kapı PASS diyordu. Vurgu CTA'nın kurulu dili **`--accent-soft` zemin +
  `--accent-fg` metin + `--accent` çerçeve** (iki temada ≥4.65:1); doygun dolgu
  üstüne beyaz metin yazma. Yeni bir bileşen rengi eklerken kapıya bir çift ekle.
- **Kod sözdizimi renkleri tema tokenıdır** (`--tk-kw/str/num/com`): `:root` +
  `html[data-theme="light"]` bloğunda tanımlanır, `.ce` kendi rengini yazmaz.
  Bileşen içinde tanımlanınca açık temada koyu palet kalıyor ve yorum satırı
  `#f6f6f6` zemin üstünde okunmuyordu. Yorum da METİNDİR: `--tk-com` iki temada
  ≥4.5:1 (`check:compcontrast` bunu da ölçer).
- **Bileşen içi katman `isolation: isolate` + `--z-*` ölçeğidir.** Bir bileşen
  kendi alt katmanlarını üst üste bindirecekse (kod düzenleyicide vurgu katmanı /
  hayalet metin / satır içi çubuk) `isolation` ile yığın bağlamı açar, katmanları
  `--z-flow`/`--z-flow-up` ile sıralar. Sayısal `z-index` yazma: `.ctx-menu`
  değeri 420 ile açılış perdesini (`--z-boot: 400`) örtüyordu; geçici menünün
  yeri `--z-palette`, yani modal/çekmece üstü + bildirim altıdır.
- **İşlevsiz kalan ayar bölümü bölümüyle birlikte silinir.** Bir `.set-panel`'de
  tek bir canlı kontrol kalmadıysa panel VE `.set-item` gezinme satırı aynı
  pakette kaldırılır — boş bir ayar sayfası bırakmak, ölü düğme bırakmaktan
  daha kötüdür (kullanıcı sayfayı açar, hiçbir şey yapamaz). Panel adına kod
  atfı varsa (`openSettings('…')`) çağrı da aynı pakette düzeltilir; `check:setnav`
  gezinme ↔ panel çiftini sayar. Kaldırılan her yüzey `check:uibind` ile
  doğrulanır.

- **Onay kutusu ve anahtar İKİ ayrı bileşendir; ayrım anlamdadır.**
  `input[type="checkbox"]` bir **formu** temsil eder (Kaydet ile uygulanır),
  `.sw` **anında** etki eder (sağlayıcıyı aç/kapat, modeli listede gizle).
  İkisi de aynı sözleşmeyi paylaşır: işaretsiz/açık-kapalı gövde
  `--border-control` çerçeve, seçili durum `--accent-solid` dolgu +
  `--on-accent` glif, odak `--ring`, devre dışı %50-55 saydamlık, hedef ≥24px.
  Tarayıcı varsayılanı **kullanılmaz** (`appearance: none`): işaretsiz hâli
  beyaz dolu kare çiziyor, karanlık temada satırın en parlak öğesi "boş"
  kontrol oluyordu. `accent-color` ile yetinme — yalnız işaretli hâli boyar.
- **Form kontrolünün sınırı 3:1'dir (`--border-control`), dekoratif çizgi
  1.5:1 (`--border-2`).** İşaretsiz bir onay kutusu kendini YALNIZ çerçevesiyle
  anlatır; `--border-2` ile çizildiğinde kontrol görünmez olur (ölçüm 1.54:1).
  `--border-2` panel/ayraç çizgisidir, kontrol sınırı değil. Bu ayrım
  `check:compcontrast`'ın **metin dışı** ekseninde ölçülür (WCAG 1.4.11, eşik 3:1).
- **Dolu vurgu yüzeyi `--accent-solid`'dır, `--accent` değil.** Üzerine beyaz
  glif gelen her dolgu (onay kutusu, anahtar, dolu rozet) `--accent-solid`
  (#0284c7) kullanır: beyaz glif orada 4.10:1. `--accent` (#0ea5e9) üzerinde
  beyaz **2.77:1** kalır. `--accent-fg` metin vurgusudur, zemin olarak
  kullanılmaz; `--on-accent` yalnız dolu vurgu üstündeki glif/metindir.
- **Vurgunun alfa tonları ham `rgba` yazılmaz.**
  `rgba(56,189,248,α)` → `color-mix(in srgb, var(--accent-fg) α×100%,
  transparent)`, `rgba(14,165,233,α)` → aynısı `var(--accent)` ile. İkisi
  birebir aynı rengi verir (srgb karışımında alfa = yüzde) ama ton tek yerden
  değişir; ham rgba kalınca vurgu tokenı değişse bile o 72 nokta eski tonda
  kalıyordu. `check:compcontrast` bu sözdizimini çözer — token çözümleyicisine
  yeni bir renk dili eklerken orayı da güncelle.
- **Boşluk `--sp-*` ölçeğidir; satır içi ölçü yazılmaz.** Ölçek
  `2 · 4 · 6 · 8 · 10 · 12 · 14 · 16 · 20 · 24` (`--sp-1 … --sp-12`); 2 ve 6
  optik istisnadır, gerisi 4px ızgarası. Değerler ölçülüp adlandırıldı — ad
  eklemek değeri değiştirmez, geçiş kademelidir. `style="…"` içinde
  padding/margin/gap/font-size/width yazmak yerine `styles.css`teki "yardımcı
  sınıflar" bloğuna sınıf ekle (`.note-flush`, `.dim-xs`, `.row-tight`,
  `.field-full` …). Değeri çalışma zamanında hesaplanan satır içi ölçü
  (ilerleme çubuğu `style="width:${pct}%"`) meşrudur ve yalnız JS şablonunda
  yaşar. `check:spacing` üç sert iddia ölçer: sabit satır içi ölçü yok ·
  HTML'de kullanılan yardımcı sınıf CSS'te tanımlı · `var(--sp-N)` referansı
  tanımlı. Izgara dışı px değerleri **uyarı** olarak listelenir (bugün 406;
  hedef 0) — bu satır kapıyı düşürmez, kademeli geçişi görünür tutar.
- **İki kuralın paylaştığı ölçü ayrı bir amaç tokenıdır.** Bir değer iki yerde
  *birlikte* kullanılıyorsa (biri iç boşluk, öteki negatif kenar boşluğu gibi)
  ölçek tokenı yetmez; adlandırılmış tek bir token olur. Örnek: `--set-pad-x`
  — `.set-page` içeriği bu kadar içeriden başlar, `.set-foot` bu kadar dışarı
  taşar ve içeriği aynı kadar içeriden başlar. Değer iki yerde elle yazıldığında
  biri değişip hiza sessizce kayıyordu. Dar pencere kırılımı da tokenı bir kez
  ezer (`:root { --set-pad-x: 20px }`), kullanım yerlerini değil.

- **Parlaklık bütçesi: ekran başına TEK birincil çağrı, marka başına TEK
  görünüm.** Her ekranın tek bir "en parlak" öğesi olur; iki düğme aynı anda
  birincil görünüyorsa hiçbiri birincil değildir. Kurallar:
  1. **Tek birincil CTA.** Giriş çağrısı yalnız kenar çubuğundadır
     (`#saSignIn`). Boş durumdaki yinelenen giriş kartı kaldırıldı: aynı
     ekranda iki aynı çağrı vardı ve kullanıcı hangisinin "esas" olduğunu
     bilemiyordu. Boş durumda yalnız tek satır ipucu kalır (`.empty-sub`).
  2. **Marka ekranda bir kez.** Kelime markası üst çubukta durur; boş durumda
     ikinci bir `.empty-logo` markası vardı ve gereksizdi. Aynı kural
     açılış perdesi (`.boot-logo`) için geçerli değildir — perde tam ekranı
     kapladığı için üst çubuk görünmez, marka orada TEK'tir.
  3. **Vurgu bütçesi.** Aynı görünür alanda bir tane `--accent-grad` /
     `--glow` odağı bulunur. İki parıltı yan yana gelirse ikisi de söner
     (gölge ve halka aynı öğede birleşir, komşuya taşınmaz).
  4. **Eşit ağırlıklı kartlar çağrı değildir.** `.empty-card` gibi seçenek
     kartları birbirine eşittir; aralarından biri "birincil" boyanmaz, yoksa
     seçim değil yönlendirme olur.

- **İkon adı bir sözleşmedir — `check:icons` iki yönü de bilir.**
  `RemonaIcons.svg()` bilinmeyen bir adı **sessizce** `tool` (İngiliz anahtarı)
  olarak çizer (`|| P.tool`). Yedek bilinçli: eksik ikon yüzünden boş kutu
  çizmek daha kötü. Ama sessizlik pahalıya patladı — `data-icon="body"` yazım
  hatası "tam sayfa ekran görüntüsü" düğmesini uzun süre anahtar simgesiyle
  gösterdi; ne hata, ne test, ne kullanıcı fark etti.
  Bu yüzden: (1) `check:icons` `data-icon`, `ICON()/A.icon()/ico()/svg()`
  çağrılarındaki dize sabitlerini, `icon: 'X'` alanlarını ve `TOOL_ICONS`
  tablosunu haritaya karşı ölçer; (2) `svg()` bilinmeyen adı bir kez
  `console.warn` ile duyurur (çalışma zamanı ikinci ağı).
  **`mark` istisnadır**: haritada gövdesi yoktur, `mount()` onu `RemonaIcons.mark()`
  ile çizer — `data-icon="mark"` doğrudur.
  Yeni ikon eklerken adı yalnız `P` haritasına değil, kullanan tarafa da yaz;
  `check:icons` ters yönde (tanımlı ama hiç anılmayan) **yalnız bilgi** verir,
  çünkü araç tabloları ve çalışma zamanında seçilen adlar
  (`perm.icon`, `TOOL_ICONS[w]`) statik taramada görünmez — "kullanılmıyor"
  bir silme gerekçesi değildir.

### İzin modu eşlemesi — ZCode paritesi

Menüde dört satır vardır; sıra, ad ve açıklama ZCode'un izin listesiyle birebir
aynıdır. Ayarlar seçicisi aynı adları kullanır.

| reMona | ZCode | Açıklama |
|---|---|---|
| `ask` ← ZCode | Değişiklikten önce sor | Her dosya değişikliğinden önce sorar |
| `guarded` ← ZCode | Otonom mod | Risk olduğunda sorar |
| `plan` ← ZCode | Plan modu | Düzenlemeden önce kodu inceler ve plan sunar |
| `full` ← ZCode | Full access | Daha az onayla düzenler ve komut çalıştırır |

`build` ZCode'un `edit` karşılığıdır ve menüde listelenmez; yalnız iç kullanım
ve eski kayıtlar için tanınır.

### Sekme sözleşmesi — `role="tablist"` / `role="tab"` / `role="separator"`

Yan panel şeridi, tarayıcı sekmeleri, geliştirici çekmecesi ve ekran ayrımı
(`#screenSwitch`) aynı sözleşmeyi konuşur. Kural tek cümle: *sekme şeridinin
rolü doğru elemanda, her sekme odaklanabilir, kapatma sekmenin kardeşidir ve
şerit ok tuşlarıyla gezilir.*

Ölçümün gösterdiği üç arıza (2026-10-20, hepsi gözle görülmez):

1. **`role="tablist"` yanlış elemanda.** `.sp-rail` rollüydü; sekmeler bir kat
   derindeki `#spTabs` içinde, yanında `#spAdd` ve `#spHide` düğmeleri vardı.
   ARIA tablist yalnız sekme barındırır → rol `#spTabs`'a taşındı, rail süssüz
   bir kap oldu.
2. **Sekmeler klavyeyle odaklanamıyordu.** Tarayıcı sekmeleri `div role="tab"`
   idi ve `tabindex` taşımıyordu: farenin dışında hiçbir yol yoktu (WCAG 2.1.1).
   Artık roving `tabindex` (öndeki `0`, diğerleri `-1`), `←/→ · Home/End`,
   `Enter/Boşluk` öne alır, `Delete` kapatır.
3. **Kapatma düğmesi sekmenin İÇİNDEYDİ.** Yan panelde `<button>` içinde
   `<span data-sp-x>`: iç içe etkileşim = geçersiz işaretleme, klavyeyle
   erişilemez, ekran okuyucuda okunmaz. Artık kardeş düğme (`.sp-tab-wrap`),
   `tabindex="-1"` ile sekme sırasının dışında, 24×24 hedefle (WCAG 2.5.8).
   Tarayıcı sekmesinin kapatma düğmesi aynı gerekçeyle `tabindex="-1"` taşır.

**Ayırıcı (`.browser-split`) de bir kontroldür.** Yalnız sürüklemeyle
çalışıyordu (WCAG 2.5.7): artık `role="separator"`, `aria-orientation`,
`aria-valuenow/min/max`, `tabindex="0"`, `←/→` (Shift: 64px), `Home/End`,
çift tık ile varsayılan. Panel SAĞDA olduğu için sol ok genişletir.

`check:tabsem` bu üçünü ve ayırıcıyı statik olarak ölçer (33 iddia); duyarlılığı
ihlal enjekte edilmiş kopyayla kanıtlanmıştır (`--html <yol>`).

**2026-10-22 — panel bağı ve iki tür seçici.** Dokuz statik sekmenin hiçbirinde
`aria-controls` yoktu ve panel öğeleri `role="tabpanel"` taşımıyordu: ekran
okuyucu "sekme" diyor ama hangi içeriği açtığını söylemiyordu. Ayrıca ekran
anahtarı (`#screenSwitch`) ve alt-ajan kapsamı (`[data-sa-scope]`) HTML'de
`role="tab"` + `aria-selected` ilan ederken `subagents-admin.js` `aria-pressed`
yazıyordu — iki taraf hiç buluşmadığı için seçim ekran okuyucuda donuk kalıyordu.

Kural artık üç parçalı:

1. **Panel gösteren kontrol sekmedir.** Geliştirici çekmecesi (Konsol/Ağ/
   İndirilenler) ve mağaza (Genel/Kişisel) gerçek sekmelerdir: her sekme
   `aria-controls` ile panelini gösterir, panel `role="tabpanel"` +
   `aria-labelledby` (ya da `aria-label`) taşır ve `tabindex="0"` ile
   klavyeden girilebilir. Şerit başına TEK odak durağı vardır (roving `tabindex`).
2. **Aynı bölgeyi süzen anahtar sekme DEĞİLDİR.** Ekran anahtarı ve alt-ajan
   kapsamı ayrı panel açmaz, aynı listenin içeriğini değiştirir → `radiogroup`
   + `radio` + `aria-checked` (radio üzerinde `aria-selected` geçersizdir).
3. **HTML ile JS aynı özniteliği yazar.** Hangisi ilan edildiyse JS de onu
   günceller; iki tarafın ayrı öznitelik yazması sessiz bir erişilebilirlik
   arızasıdır (ölçülen örnek: `role="tab"` + `aria-pressed`).

Kapı bu üç kuralı da ölçer ve enjeksiyonla duyarlılığı kanıtlanmıştır:
`aria-controls` silinmiş, `role="tabpanel"` düşürülmüş, radio `aria-selected`'a
çevrilmiş ve roving `tabindex` ikinci durağa kaydırılmış kopyaların hepsi
kapıyı düşürür.

### Sohbet yüzeyi sözleşmesi — mesaj balonu, besteci, ek şeridi

Sohbet alanı tek bir sözleşme konuşur: *balonun üstündeki her düğme klavyeyle
görünür, her geri bildirim duyurulur ve her hedef parmakla vurulabilir.*

Ölçümün gösterdiği dört arıza (2026-10-20, hepsi gözle görülmez):

1. **Görünmez odak.** Kopyala/sıfırla (`.msg-act`), düzenle (`.msg-edit`) ve
   araç kartı düğmeleri (`.tool-toggle`, `.tool-preview`) `opacity: 0` ile
   gizlenip YALNIZ `:hover` ile açılıyordu. `opacity` çerçeveyi (outline) da
   gizlediği için klavye kullanıcısı hiçbir iz görmüyordu (WCAG 2.4.7). Artık
   dördü de `:focus-within` ile açılır — `:focus-visible` değil, çünkü düğmenin
   kendisi değil **kapsayıcısı** (balon / araç başlığı) odak durumunu bilir.
2. **Sessiz geri bildirim.** "Yanıt kopyalandı" geri bildiriminin tek yolu
   toast'tır; `#toasts` canlı bölge olmadığı için ekran okuyucu hiçbir şey
   duymuyordu (WCAG 4.1.3). Artık `role="status" aria-live="polite"
   aria-atomic="false"` — `atomic:false` çünkü yığın üst üste bindiğinde tüm
   toast'ların her seferinde yeniden okunması gürültüdür.
3. **Bağlamsız adlar.** Üç ek kaldırma düğmesi de yalnız "Kaldır" diyordu; ekran
   okuyucu "Kaldır, Kaldır, Kaldır" okur. Artık `aria-label="Kaldır: <dosya>"`
   (iki şablon: metin eki + görsel eki). Ek şeridi `role="group"` +
   `aria-label="Eklenen dosyalar ve görseller"` ile bağlam verir.
4. **Küçük hedef.** `.att-rm` 19×19px idi (WCAG 2.5.8 en az 24 ister). Artık
   24×24, rozet konumu (-8px) korunarak. Aynı sınıfı kullanan süreç kartı
   düğmeleri de bu düzeltmeden kazançlı çıktı.

Besteci tarafında sözleşme zaten doğruydu ve kapıya bağlandı: `#input`
`aria-label` taşır, `#btnSend` akış sürerken `aria-label`'ını "Durdur" yapar
(ekran okuyucu hâlâ "Gönder" demesin), Enter yolu `isComposing` ile korunur —
IME kompozisyonunu onaylayan Enter mesaj göndermez.

**Ölçüm tuzağı.** `transition: opacity` taşıyan bir yüzeyde `focus()` çağrısından
hemen sonra `getComputedStyle` okunursa geçişin BAŞLANGIÇ değeri (0) gelir ve
düzeltme yokmuş gibi görünür. Kanıt için geçişi devre dışı bırak
(`* { transition: none }`) ya da geçiş oturduktan sonra oku.

`check:chatsem` bunları **ve kusur sınıfının tamamını** statik ölçer: `opacity: 0`
ile gizlenen her etkileşimli sınıfın odakla da açılması gerekir. Kapı yazılırken
`.boot-skip`'i yanlış pozitif olarak ayıkladı (gizliyken `pointer-events: none`,
açılma yolu `.show` durum sınıfı — hover yolu yok) ve gerçek kalan tek vakayı
yakaladı. Duyarlılık 6 enjeksiyonla kanıtlanmıştır (`--html`, `--css`, `--js`).

**Kural: yorum eklenen CSS kuralı denetimden kaçmaz.** Kural ayıklayıcı yorumları
önce silmezse bir yorumun hemen ardından gelen kuralın seçicisi yorum metniyle
birlikte yakalanır ve kapı o kuralı sessizce atlar. Bu kapı yazılırken tam olarak
bu oldu: düzeltmeyi açıklayan yorum, düzelttiği kuralı görünmez kıldı.

**Ek rozeti sınıfı bir sözleşmedir.** `.att-rm` mutlak konumlu bir rozettir
(`position: absolute; top/right: -8px`) ve **yalnız** ek şeridinde kullanılır.
Bir satırın araç düğmesi olarak yeniden kullanılırsa akıştan çıkar ve satırdan
kaçar: 2026-10-20'de "Ayarlar → Terminal takibi" süreç satırlarında dört düğme
tek noktada (`x:1264, y:-8`) üst üste bindi — yani durdur/sil düğmeleri
kullanılamazdı. Satır araçları `.icon-btn` kullanır (akışta, 30×30, odak halkası
hazır). `check:chatsem` bu sözleşmeyi ölçer: `.att-rm` sayısı `data-att-rm`
sayısına eşit olmalıdır.

### Besteci ölçülendirme sözleşmesi — kutu metne uyar, ipucunu kırpmaz

Besteci (#input) iki şeyi AYNI ANDA yapmalıdır: yazılan çok satırlı istemin
tamamını göstermek ve koşu sürerken yazdığı yer tutucu ipucunu kırpmamak.
İkisi de tek bir ölçü kararına bağlıdır.

**Ölçülen arıza (2026-10-22).** `.composer-box` sütun yönlü bir flex kabuğudur;
textarea'da `flex: 1` yazıyordu, bu da `flex: 1 1 0%` demektir ve ana eksende
`flex-basis: 0%` **`height` özelliğini ezer**. `autoGrow()` her tuş vuruşunda
`style.height` yazsa da kullanılan yükseklik `min-height`ta (24px = tek satır)
kalıyordu. Sonuç: 4 satırlık istemin 66px'i kırpılıyordu ve koşu ipucu
("Koşu sürüyor — yazdığınız mesaj kuyruğa alınır…") cümle ortasında kesiliyordu.
`flex: 1 1 auto` tabanı içerik yüksekliğine bırakır; ölçüm: 24px → 90px
(4,09 satır), kırpılan 0px.

**Yer tutucu da içerik sayılır.** Chromium boş textarea'nın `scrollHeight`ına
yer tutucunun kapladığı satırları katar. Bu yüzden dar besteci (341px metin
genişliği) koşu ipucunu 2 satıra sarar ve kutu 46px'e büyür — 76 karakterlik
ipucunun tamamı görünür (kırpılan 0px). Yer tutucuyu kısaltmak çözüm DEĞİL:
metin sözlükten gelir (i18n) ve o cümle kullanıcıya kuyruk davranışını anlatır.

**Tek kural:** yer tutucu DEĞİŞTİĞİNDE de `autoGrow()` çağrılır. Yer tutucu
değişimi `input` olayı üretmez; çağrılmazsa ayrılan yükseklik bir sonraki tuş
vuruşuna kadar eski (tek satır) kalır — ipucu yine kırpılır.

**Tavan sabit değildir:** `max-height: min(220px, 32vh)`. 220px kısa pencerede
dökümü yutuyordu; sınırı aşan metin kutuyu büyütmeyi sürdürmez, içeride
kaydırılır (`overflow-y: auto`) ve araç çubuğu yerinde kalır.

**Kuyruk şeridi canlı bölgedir.** `#queueStrip` `aria-live="polite"` taşır:
koşu sürerken kuyruğa giren mesajı gören kullanıcı şeridi fark eder, ekran
okuyucu kullanıcısı eskiden hiçbir şey duymuyordu.

### Video yüzeyi sözleşmesi — ajan sütunu

Video, Kodlama ve Ofis'in yanındaki üçüncü tam ekran moddur (`imode: 'video'`).
Gövde üç kolondur: **video ajanı | Player | storyboard** (`.vid-ai` · `.vid-stage`
· `.vid-side`). Dar pencerede storyboard alta iner, sonra tek kolona düşer.

- **Ajan ayrı bir sohbettir, ayrı bir yüzey değil.** Kayıt `surface: 'video'`
  işaretlidir: kenar çubuğunda görünmez, kendi sistem istemini
  (`providers/video/prompt.js`) ve yalnız üç video aracını
  (`video_project` · `video_still` · `video_render`) alır. Motor ortaktır —
  SSE, araç kartları, yeniden bağlanma ve iptal tek yerde kalır.
- **Panel yalnız özet çizer.** Metin parçaları, araç adları ve hata satırı;
  ham araç çıktısı gösterilmez. Araç adları kullanıcı dilinde etiketlenir
  (`video_still` → "Kare kontrolü"): sözlük modelin, arayüz kullanıcınındır.
- **Durum tek satırdır** (`role="status"`, `aria-live="polite"`): "çalışıyor" /
  "hazır". Koşu sürerken "Üret" pasifleşir ve "Durdur" görünür — aynı anda iki
  koşu başlatılamaz.
- **Sınıf öneki `.vid-ai-*`**, renkler yalnız token (`--bg-*`, `--text`,
  `--muted`, `--accent-fg`, `--danger-fg`), boşluklar `--sp-*`. İkon kuralı
  burada da geçerli: düğmeler metin etiketlidir, yanlarında yinelenen ikon yok.
- **Sessiz arıza kapısı:** `check:videoui` (bölüm 7) istem ↔ araç süzgeci ↔
  yüzey bayrağı üçlüsünü ölçer. Araç süzgeci metinle değil **davranışla**
  sınanır (`toolNamesForMode('build', { surface: 'video' })`).

### Tasarım kapıları — tek komut

```bash
npm run check:design     # tools/design-gates.mjs → GATES listesindeki tüm kapılar, tek çıkış kodu
```

| kapı | neyi ölçer |
| --- | --- |
| `check:tokens` | tanımsız token · ham `px` yarıçap · `z-index` sihri · ham renk cırcırı |
| `check:contrast` | metin tokenlarının yüzeylere karşı kontrastı (WCAG AA) |
| `check:compcontrast` | bileşen dolgusu üzerindeki metin **ve** metin dışı sınır (1.4.11, 3:1) + odak halkası (2.4.11) |
| `check:stylescale` | yazı ölçeği ve `rem` sözleşmesi |
| `check:appearance` | görünüm eksenleri: `--r-scale` çarpan zinciri, ince geometri muafiyeti, yoğunluk ritim tokenları, seçici ↔ JS bağı, üst çubuk ayraç yasağı |
| `check:cssbalance` | `styles.css` süslü parantez dengesi |
| `check:uibind` | ölü yüzey **ve** hayalet hedef (JS'in seçtiği ama DOM'da olmayan kimlik) |
| `check:setnav` | Ayarlar gezinmesi ↔ panel çifti |
| `check:spacing` | sabit satır içi ölçü · sınıf tanımı · boşluk tokenı |
| `check:menusem` | menü rolü, erişilebilir adı, `aria-expanded` |
| `check:icons` | ikon adının haritada olması (sessiz `tool` yedeğine düşmesin) |
| `check:tabsem` | sekme/ayırıcı rolü, odaklanabilirlik, `aria-controls`, ok tuşu, kardeş kapatma, **panel bağı ve roving tabindex**, görünüm seçicide `radio` |
| `check:motion` | hareket zırhı (`prefers-reduced-motion` altında bütün animasyon/geçiş), ölü keyframes, yumuşak kaydırma cırcırı, Mermaid hover/akış vaadinin uygulanmış olması |
| `check:chatsem` | sohbet yüzeyi: canlı bölge, görünmez odak, erişilebilir ad, hedef boyutu, IME |

Tek tek de koşulabilir (`npm run check:icons`). Bir kapı kırmızıysa **kural
çiğnenmiştir**, istisna eklemek yerine kaynağı düzelt — istisna gerekiyorsa
gerekçesi kapının kendi başlığında yazılı olsun.

## Menü sözleşmesi (`renderer/menunav.js`)

Bir **popover** (uçan menü) açan her yüzey bu sözleşmeyi konuşur. Kural tek
cümle: *menünün klavyesi vardır, odağı açan düğmeye iade eder ve `aria-expanded`
her kapanış yolunda dürüst kalır.*

**Tuşlar (hepsi zorunlu):**

| Tuş | Davranış |
|---|---|
| `↑` / `↓` | Satırlar arasında imleç; uçlardan sarar. Ayırıcı (`-sep`) ve devre dışı satır **atlanır**. |
| `Home` / `End` | İlk / son satır. |
| `Enter` | İmleçteki satırı çalıştırır. Odak henüz açan düğmedeyse **ilk satıra iner** (tuş yutulmaz). |
| `Esc` | Kapatır **ve odağı açan düğmeye verir**. |
| `Tab` | Kapatır ama tuşu **yutmaz** — odak menüden çıkıp normal akışta ilerler. |
| dış tıklama | Kapatır. |

**Roller bilinçli olarak farklıdır** (tek tip dayatma yanlış olur):

- **Komut menüsü** (`headerMenu`, `folderMenu`, `shareMenu`, `attMenu`,
  `spMenu`, `bpTabMenu`, `accountMenu`, `mktAdd`) → `role="menu"`, satırlar
  `role="menuitem"`, **roving focus** (gerçek DOM odağı satırda gezer).
  Ayırıcılar `role="separator"`.
- **Seçim listesi** (`permMenu`) → `role="listbox"`,
  satırlar `role="option"` + `aria-selected` (seçili ✓) ve
  `aria-activedescendant` (imleç). Odak yazı kutusunda/çipte kalır.
- **Kontrol paneli** (`runCfgMenu`, `ctxPop`) → `role="dialog"`: içinde kaydırıcı
  (`role="slider"`), `select` ya da onay kutuları barındırır; komut listesi
  değildir.

**`aria-expanded` senkronu gözlemcidir, çağrı değil.** `menunav` her kayıtlı
menünün `hidden` özniteliğini `MutationObserver` ile izler. Böylece menüyü kim
kapatırsa kapatsın (kendi `close()`, dış tıklama, `Esc` zinciri, modül içi
`menu.hidden = true`) rozet yalan söylemez. Elle `aria-expanded` yazmak
zorunda değilsin — yazarsan ikinci bir doğruluk kaynağı olur.

**Kayıt:** her menü `RemonaMenuNav.register({ menu, trigger, close, kind, keys })`
ile bağlanır. `trigger` **açan düğmenin kendisidir** (Esc odağı oraya döner);
noktasal açılan menülerde (sekme sağ tık `bpTabMenu`) `trigger` yoktur ve
**açılışta odak ilk satıra verilir** — yoksa odak sekmede kalır, tuş sözleşmesi
hiç devreye girmez. `keys:false` yalnız imleç matematiğini kendi yürüten üç
menüde kullanılır (izin · efor · model listesi: filtre kutusu, alt menü ve
`aria-activedescendant` farklıdır); `Esc`/`Tab`/`aria-expanded` onlarda da
ortaktır.

**Tek çağrı noktası:** sözleşme kendiliğinden çalışmaz. `app.js` klavye
zincirinde `RemonaMenuNav.key(e)` çağrılır ve **modal zincirinden sonra**
gelir — açık bir modal varsa `Esc` önce onu kapatır. Yeni bir menü eklerken
yapılacak iki şey vardır: `index.html`'de `role` + `aria-label` ver, `register`
ile bağla. `check:menusem` bunların ikisini de, tuş sözleşmesinin varlığını ve
tetiklerin DOM'da gerçek olduğunu kaynak düzeyinde ölçer.

## `renderer/app.js` Mimari Haritası

`renderer/app.js` orkestratördür; kendi başına ayrışabilir alt sistemler ayrı
betiklerde (`icons.js`, `palette.js`, `usd.js`, `markdown.js`, `toolparse.js`,
`agentctx.js`, `providers.js`, `plan.js`, `plangate.js`, `stats.js`,
`automations.js`, `sidedock.js`, `browser.js`, `agents.js`, `git.js`,
`subagents.js`, `recall.js`, `procwatch.js`, `terminal.js`, `queue.js`,
`updater.js`, `menunav.js`) yaşar. `app.js` içindeki ana bölümler:

| Satır Aralığı | Bölüm | Sorumluluk & Anahtar Semboller |
|---|---|---|
| `1–350` | **Durum & Başlangıç (`state`, `initBoot`)** | Uygulama durumu (`state`), sekme başına sohbet izleme, `RemonaMotion.replay`, açılış katmanı (`#boot`). |
| `350–1250` | **Kalıcılık, Tema & Seçim (`persist`, `selectChat`)** | `localStorage` + disk senkronu, tema/genişlik/yoğunluk, sohbet/taslak/proje geçişi (`selectChat`, `startDraft`). |
| `1250–1600` | **reMona Hesap & OAuth (`renderAccount`, `startAuth`)** | Kenar çubuğu hesap kartı (`.side-account`), `#accountMenu`, OAuth akışı ve kota kapısı (`RemonaPlanGate`). |
| `1600–2050` | **Ekler, Sürükle-Bırak & Lightbox (`addAttachment`, `renderAttStrip`)** | Görsel/metin/klasör ekleme (`pendTextChars`), `#attMenu`, `@`/`$`/`/` tetikleyicileri, `#imgLightbox`. |
| `2050–3620` | **Akış, Coder Döngüsü & Kuyruk (`send`, `runAgentStream`)** | Web sohbet SSE ve `/v1/agent/run` akışı, araç onay kartları (`approveToolCall`), plan onayı (`approvePlan`), `updateSendButton`. |
| `3620–4000` | **Bağlam Halkası & Çalıştırma Rozeti (`updateCtxUsage`, `updateRunCfgChip`)** | `#btnCtx` + `#ctxPop` (`ctxLastUsage`, `ctxPartsFor`, `renderCtxPop`), `#btnRunCfg` model rozeti. |
| `4000–5200` | **Model, Efor & İzin Menüleri (`renderModels`, `renderRunCfgEffort`)** | `#runCfgMenu` (`renderProvHead`/`renderProvFly`/`pickProvider`/`selectModelRow`, efor kaydırıcısı `wireEffortSlider`), efor yazma yolu (`setEffort`, `syncEffortSurfaces`, `renderEffortSurfaces`), `#permMenu` (`setPermMode`, `confirmFullAccess`). |
| `5200–7100` | **Mesaj, Araç Satırı & Diff Çizimi (`renderMessages`, `renderToolCard`)** | Artımlı DOM güncellemesi (`msgSig`, `workerSig`), keşif grupları (`groupRuns`), düşünce satırı (`collapseReasoningPart`), satır içi diff. |
| `7100–8000` | **Ayarlar, Komut Paleti & Geri Alma/Yinele (`openSettings`, `applyRevert`, `applyRedo`)** | `#settingsScreen` (`selectSettingsTab`, `saveSettings`), `#palette`, sıfırlama + YİNELE (`chat.revert` durumu, `revertStripHTML` şeridi, `undoLast`/`redoLast`, Ctrl+Alt+Z/Y) ve `usageLog` senkronu (`syncUsageLog`). |
| `7950–9800` | **Olay Bağlama (`bindUI`) & Menüler** | Üst çubuk, kenar çubuğu, kısayollar, `#headerMenu`, `#folderMenu`, `#shareMenu`, modal odak kilidi (`enterModal`). |
| `9800–10805` | **Mobil Uzaktan Denetim, Relay & Yan Panel Köprüleri** | `remotePublish`, `remote:command` işleyicisi, `relayConfigure`, `RemonaSideDock` / `RemonaTerminal` / `RemonaGit` kapsam senkronu. |



## kabuk token katmanı (parite — Tur 4)

Koyu tema yüzeyleri kabuk ölçeğine hizalıdır; **adlar korunur**, değerler `--rm-*` üzerinden
gelir (tek kaynak `:root`). Kaynak: github.com/akıl yürütme modeli-ai/akıl yürütme modeli-harness ·
`BRAND_GUIDELINES.md` + `packages/client/ui-theme` (MIT).

| kabuk token | Değer | Bağlı reMona token'ı |
|---|---|---|
| `--rm-bg-base` | #151517 | `--bg` |
| `--rm-sidebar` | #1b1b1c | `--bg-2` |
| `--rm-layer-2` | #2c2c2e | `--bg-3`, `--bg-toast`, `--bg-input` |
| `--rm-layer-3` | #353638 | `--bg-4` |
| `--rm-layer-1` | #232324 | `--bg-menu` |
| `--rm-code-block` | #1b1b1c | `--bg-code` |
| `--rm-radius` | 16px | (yeni bileşenler) |
| `--rm-ease` / `--rm-dur-*` | cubic-bezier(.4,0,.2,1) / .1-.3s | (yeni bileşenler) |

**Kural:** yeni bileşen ham renk yazmaz — `--rm-*` ya da mevcut anlam token'ını kullanır.
Metin/vurgu/kenarlık tokenları reMona paletinde kalır (WCAG AA: `check:contrast`, 48 çift).
`--dim` #a0a0a0'e açıldı: kabuk layer-3 üzerinde 4.63:1 (AA).
