# A07 · İlk görev akışı oturum kiti

> **Durum (2026-12-14): KULLANICI TALİMATIYLA ATLANDI — 0/5 oturum, kanıt yok.**
> A07 kaydı üretilmedi; bu **"tamamlandı" değildir**. A07 ölçümünden yoksun
> C14/D16 kararları bu kanıtı taşımaz. Aşağıdaki kit, istenirse yürütme
> içindir; atlama yalnız kapsam kararıdır, ölçüm yerine geçmez.
>
> **Özgün durum:** Bu kit ajan tarafından üretildi; **oturumların kendisi insan yürütmesi
> gerektirir.** A07, en az beş dış geliştiriciyle yapılan oturumların kaydı
> olmadan kapatılamaz. Plan kabul ölçütü: "En az beş dış geliştirici örnek
> projeyi dener. Zaman, takılma noktası ve veri izni seçimi kaydedilir."
> (REMONA-PLAN.md §11 A07)

## 1. Amaç ve ölçülen soru

Bir geliştirici, **kendi anahtarıyla** veya **yerel modelle**, hazır bir örnek
depoda ilk doğrulanmış değişikliğe ne kadar sürede ulaşıyor? Nerede takılıyor?
Hangi dosyaları modele vermeyi seçiyor? Bu oturumun çıktısı fikir değil,
**kayıttır**: süre, takılma noktası ve veri izni seçimi.

## 2. Malzeme listesi (oturumdan önce hazırla)

| Malzeme | Nerede / nasıl |
|---|---|
| Paketlenmiş uygulama | `npm run build:win` → `dist/reMona-Setup-0.9.22.exe` (imzasızsa katılımcıya önceden söyle) |
| Örnek proje | `tools/agent-eval/baseline/tasks/coupon-cart-total/start/` (bağımlılıksız; `node test/run.js`) — kopyasını ayrı klasöre al, korpusu değiştirme |
| Görev metni | "Sepette kupon kaldırıldığında toplam yanlış kalıyor. Mobil görünümü de doğrula. Ödeme sağlayıcısına dokunma. En fazla 2 dolar harca." |
| Sağlayıcı | Katılımcının kendi anahtarı ya da yerel model (hesap isteme) |
| Onam + veri izni formu | §6'daki şablon |
| Kayıt tablosu | §5'teki tablo; boş hâli `artifacts/a07/oturum-<id>.md` (gitignore'lu) |

> **Kayıt aracı:** Oturum sırasındaki işaretler `tools/a07-session.mjs` ile
> tutulur (bkz. §9). Araç oturumu yürütmez ve katılımcı/onam bilgisi üretmez;
> yürütücünün işaretlerini makine saatli, hash zincirli günlüğe yazar. Boş,
> yarım, onamsız veya elle değiştirilmiş kayıt A07 sayımına **girmez**.

## 3. Oturum akışı (45 dakika)

| Dakika | Adım | Kural |
|---|---|---|
| 0–5 | Onam, kayıt izni, ortam kaydı (OS, uygulama sürümü, model, abonelik) | Ekran kaydı **yalnız açık onamla** |
| 5–10 | Uygulamayı aç, çalışma alanını seç, görevi yaz | Yönlendirme yok; takılırsa yalnız "ne bekliyordunuz?" sorusu |
| 10–35 | Görev: kapsamı onayla, çalıştır, sonuç kartını oku, test kanıtını bul | Süre burada tutulur; her yardım isteği sayılır |
| 35–45 | Geri bildirim: ne anlaşılmadı, ne güven vermedi, neyi paylaşmadı | Kayıt: alıntı + takılma kategorisi |

**Takılma kategorileri:** sağlayıcı/anahtar · klasör seçimi · izin modu ·
bütçe sınırı · plan onayı · sonuç kartı/kanıt · diğer (yaz).

## 4. Başarı eşikleri (planla uyumlu)

- En az **5 katılımcı** (hepsi dış geliştirici; ekip üyesi sayılmaz).
- İlk doğrulanmış değişikliğe **medyan ≤ 5 dk** (KPI: "İlk değer süresi").
- Katılımcıların **8/10'u** sonuç kartını ve test kanıtını yardımsız bulur
  (B12 eşiğiyle aynı ölçü).
- Hiçbir oturumda veri kaybı, izinsiz işlem veya çift ücret görülmez
  (görülürse oturum durur, olay kaydı açılır — plan §10).
- Veri izni seçimleri **kaydedilir** (hangi klasör paylaşıldı/paylaşılmadı).

## 5. Kayıt tablosu (her katılımcı için bir satır)

| Alan | Değer |
|---|---|
| Katılımcı kimliği (P1…P5; isim yazma) | |
| Tarih / uygulama sürümü / model / sağlayıcı | |
| İlk doğrulanmış değişikliğe süre (dk:sn) | |
| Yardım isteği sayısı | |
| Takılma noktaları (kategori + tek cümle) | |
| Veri izni seçimi (paylaştığı / paylaşmadığı) | |
| Sonuç kartını yardımsız buldu mu? (E/H) | |
| Alıntı (en fazla 2 cümle) | |

## 6. Onam ve veri izni formu (asgari maddeler)

1. Amaç: ürünün ilk görev akışını ölçmek; ticari teklif değildir.
2. Kaydedilecekler: ekran (isteğe bağlı), süre, tıklama/adım, takılma notları.
3. Kaydedilmeyecekler: gerçek müşteri kodu, anahtarlar, kişisel veriler.
4. Saklama: `artifacts/a07/` altında, en fazla 30 gün; talep üzerine silinir.
5. Anahtar: katılımcının kendi anahtarı kendi sağlayıcısında kalır; uygulama
   dışında paylaşılmaz.
6. Geri çekme: katılımcı oturum sonrası kaydın silinmesini isteyebilir.

## 7. Yapılmaması gerekenler

- Görevi çözmede yönlendirmek, menüyü göstermek, "şuraya tıkla" demek.
- İzin/bütçe ekranını gizlemek veya önceden doldurmak.
- Gerçek müşteri verisiyle oturum yapmak.
- Sonuçları tek katılımcıyla genelleştirmek.

## 8. Kapatma koşulu

Beş oturumun kayıt tabloları + onam formları `artifacts/a07/` altında
tamamlandığında A07 kapatılır; sonuçlar `docs/` altında kalıcı bir özete
taşınır (kişisel veri ayıklanmış). Bu dosya kit olarak kalır; ölçüm sonuçları
buraya yazılmaz.

Kapı durumu `node tools/a07-session.mjs status` ile okunur: yalnız **geçerli
dış oturum** sayısı 5'e ulaştığında A07 kapısı açılır.

## 9. Kayıt aracı (oturum sırasında)

`tools/a07-session.mjs` bir oturumu **yürütmez**; yürütücünün (facilitator)
işaretlerini makine saatiyle, hash zincirli günlüğe yazar. Kapanışta kaydı
üretir ve kendi kendini doğrular: eksik işaret, onamsız kapanış, iç ekip
katılımcısı veya sonradan değiştirilmiş kayıt geçersiz sayılır. Onam imzasını
araç doğrulamaz; kayıt yürütücünün beyanıdır, imzalı form ayrıca saklanır.

```bash
# 1) Başlat — kimlik P1…P99; katılımcı adı yazılmaz
node tools/a07-session.mjs start --id P1

# 2) Akış boyunca işaretle (her komut zaman damgası yazar)
node tools/a07-session.mjs mark --id P1 --event task_start
node tools/a07-session.mjs mark --id P1 --event first_change --note "ilk dosya değişti"
node tools/a07-session.mjs mark --id P1 --event help --note "menü soruldu"
node tools/a07-session.mjs mark --id P1 --event stuck --category "izin modu" --note "..."
node tools/a07-session.mjs mark --id P1 --event first_pass
node tools/a07-session.mjs mark --id P1 --event result_card --found
node tools/a07-session.mjs mark --id P1 --event data_permission \
  --shared "src/, test/" --withheld ".env, müşteri kodu"

# 3) Kapat — onam ve dış geliştirici beyanı zorunlu
node tools/a07-session.mjs finish --id P1 \
  --consent --consent-file "ONAM-P1.pdf" --external \
  --quote "katılımcının kendi cümlesi" --card-found \
  --provider "kendi anahtarı" --model "<model>"

# 4) Kapı durumu: 0/5 → 5/5
node tools/a07-session.mjs status
```

| İşaret | Ne zaman |
|---|---|
| `task_start` | görev metni verildiği an |
| `first_change` | ilk dosya değişikliği görüldüğü an (varsa) |
| `first_pass` | **ilk doğrulanmış** değişiklik: test kanıtı görüldü |
| `help` | her yardım isteğinde (yönlendirme yok; yalnız "ne bekliyordunuz?") |
| `stuck` | takılma anında; kategori §3 listesinden, not tek cümle |
| `result_card` | kart yardımsız bulundu (`--found`) / bulunamadı (`--not-found`) |
| `data_permission` | paylaştığı/paylaşmadığı seçimler; iki liste de kaydedilir |

Kapanışta `artifacts/a07/sessions/<P#>/record.json` ve
`artifacts/a07/OTURUM-KAYDI-<P#>.md` üretilir. Kayıt değiştirilirse
doğrulama `E_RECORD_HASH` / `E_LOG_HASH` ile reddeder; düzeltme için kayıt
silinip oturum yeniden yürütülmez — yürütücü notu ayrı dosyada tutulur.
