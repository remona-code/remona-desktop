# Sonuç kartı (B06)

`REMONA-PLAN.md` §11 · B06: **"Değişiklik, test, kanıtlanmamış bölüm, süre ve
harcama klavyeyle açılır. Kanıtı olmayan satır yeşil görünmez."**

Bu belge sohbet arayüzündeki **koşu sonucu (teslim) kartını** tanımlar:
hangi alanın hangi kayıttan okunduğunu, kanıt dürüstlüğü kuralını, klavye
haritasını ve sözlük akışını. Kart `renderer/app.js` içindedir; ajan
tarafına yeni bir bağlantı eklenmez — tüm alanlar **mevcut** mesaj/meta
kaydından türetilir.

## Nerede görünür

- **Biten coder koşusunda**, son çıktı metninin ve "Değişen dosyalar" alt
  bilgisinin altında, `msg-tail`den (hata/meta satırları) önce.
- Plan modu koşularında **çizilmez** (plan teslim değildir) ve koşu sürerken
  görünmez (`meta.agent` yalnız `done` ile yazılır).
- Alt ajan sohbetlerinde de çizilir: kart o sohbetin kendi kaydından okur.
- Eski kayıtlarda B02 `testResult` yoksa kart yine çizilir; test satırı
  açıkça **"test kanıtı yok"** der (uydurma sayı üretilmez).

## Alan → kaynak eşlemesi

| Kart alanı | Kaynak (mevcut kayıt) | Not |
| --- | --- | --- |
| Değişiklik · dosyalar | `meta.agent.files_changed`; yoksa timeline'daki `write_file`/`edit_file`/`patch` argümanları (`runChangedFiles`) | Birincil kaynak ana süreçtir; eski kayıtta türetim. |
| Değişiklik · +/− | `meta.agent.files_diff` (`runFileStats`); yoksa araç kartlarının kendi farkı | Aynı sayı "Değişen dosyalar" alt bilgisiyle **tek hesaptan** gelir. |
| Test kanıtı | timeline tool kartlarındaki `testResult` (B02 kaydı: `kind,runner,testsRun,passed,failed,skipped,parseable,exitCode,evidence,reason`) | Kayıt `tool_result` olayından renderer'da karta iliştirilir; süzülür. |
| Test sayımları | Aynı kayıtların toplamı: `passed/failed/skipped` | Yalnız `kind:'test'` kayıtlar sayılır; `non_test` kanıt **değildir**. |
| Kanıtlanmamış bölüm | `evidence !== 'pass'` test kayıtları + B04 profil redleri; test kaydı hiç yoksa "test kanıtı yok" | Gerekçe `reason` kodu kullanıcı sözcüğüne çevrilir. |
| Süre | `meta.agent.duration_ms` | Panelde `steps` / `tool_calls` da gösterilir. |
| Harcama | `meta.cost` (`usd`, `priced`, `tokens.{in,cached,write,out,total}`) | Fiyat yoksa token toplamı + "fiyat yok"; kayıt yoksa "maliyet bilgisi yok". |
| İzin reddi | Timeline'da `status:'err'` + `display` sonunda `— izin profili: <id>` ya da gövdesi `İZİN VERİLMEDİ (profil: …)` olan araç sonucu | B04 ret gerekçesi olduğu gibi gösterilir (sağlayıcı metni). |
| Genel karar | Yukarıdakilerin bileşimi + `meta.agent.reason` | `error` → başarısız; `canceled` → durduruldu; red/olağan dışı bitiş → kısmi. |

Kartın kabuk imzasına (`shellSig`) `resultCardSig(m)` eklenir: test kaydı,
red sayısı, harcama ya da süre değişirse mesaj bütün olarak yeniden basılır —
bayat kart DOM'da kalmaz.

## Kanıt dürüstlüğü kuralı

1. **Yeşil yalnız kanıtlanmış başarıdır:** tüm test koşuları
   `evidence:'pass'`, red yok ve koşu olağan bitti (`done`/`completed`).
2. `evidence !== 'pass'` olan satır **yeşil sınıf (`rc-tone-ok`) ve ✓ simgesi
   almaz**; `rc-tone-warn` (doğrulanmadı) ya da `rc-tone-err` (başarısız) olur.
3. Durum **sözcükle de** yazılır: "doğrulandı" / "doğrulanmadı" /
   "başarısız" / "kısmi". Renk tek başına sinyal değildir.
4. Test kanıtı hiç yoksa kart hem karar rozetinde hem test satırında hem de
   kanıtlanmamış panelinde **"test kanıtı yok"** der; karar yeşile dönmez.
5. Kanıtlanmamış satırı boşken yeşil ✓ "yok" der — bu, *kanıtı olmayan öğe
   yok* demektir; kanıtı olmayan bir öğe varsa satır uyarı tonundadır.
6. `rcTestRecord` bozuk/yazım hatalı kaydı **asla** `pass` saymaz:
   tanınmayan `evidence` `unverified`'a düşer, negatif/ondalık sayılar 0 olur.
   B02 `pass` değişmezleri **tüketicide de** doğrulanır (tanınan koşucu,
   ayrıştırılabilir özet, `testsRun ≥ 1`, `passed ≥ 1`, düşen/atlanan yok,
   çıkış 0); kayıt bunları taşımıyorsa pass iddiası reddedilir.

## Klavye haritası

| Tuş | Odak | Eylem |
| --- | --- | --- |
| `Tab` / `Shift+Tab` | — | Kart başlığı → beş satır (→ red satırı) → açık paneldeki dosya düğmeleri; hepsi sırayla odaklanır. |
| `Enter` / `Space` | Kart başlığı | Kart gövdesini katlar/açar (`aria-expanded`). |
| `Enter` / `Space` | Satır | Satırın panelini açar/kapatır (`aria-expanded` + `aria-controls`). |
| `Esc` | Kart içinde | Önce açık satırları kapatır; açık satır yoksa kartı katlar. Olay `stopPropagation` ile durur — global Esc (menü/modal) tetiklenmez. |

Odak halkası `:focus-visible` ile 2 px vurgu rengindedir (`--accent-fg`);
satırlar native `<button>` olduğu için Enter/Space ayrıca eşlenmez.

## Sözlük (i18n)

Yeni metinler `docs/I18N.md` akışına uyar: kaynak metin Türkçe kodda durur,
İngilizce karşılıkları `shared/locales/en--dynamic.js` "Sonuç kartı" bölümüne
yazılır. Sayımlar ayrı metin düğümlerindedir (`<b>12</b> geçti`) — motor
sözcüğü tek başına çevirebilsin diye "12 geçti" tek dize yapılmaz. Diğer dil
dosyalarına dokunulmaz; eksik çeviri İngilizce'ye, o da yoksa Türkçe kaynağa
düşer.

## Bilinen sınırlar

- **Eski kayıtlar:** B02 `testResult` alanı yoksa kart test kanıtı göremez ve
  "test kanıtı yok" der. Bu, kaydın gerçeğidir — metinden sayım uydurulmaz.
- **Red gerekçesi** sağlayıcıdan gelen mevcut metindir; parçaları dinamik
  olduğu için sözlük anahtarı değildir (araç çıktısı gibi davranır).
- **Kapsam denetimi yok:** kart B02 kaydını gösterir; testlerin değişen
  dosyaları kapsadığını ya da kanıtın güncel sürüme ait olduğunu kanıtlamaz
  (C02/B10 işi).
- **Alt bilgi yine durur:** "Değişen dosyalar" alt bilgisi kapatılmaz; kart
  aynı veriyi özetler, tam liste alt bilgide ve kart panelinde açılır.
- **Oturumluk açık durumu:** satır/kart açık-kapalı hâli `WeakMap`'te tutulur;
  kayda yazılmaz, sohbet yeniden açılınca kart açık başlar.

## Denetim

```bash
node tools/resultcard-check.mjs
```

Kapı, `renderer/app.js` içindeki `resultcard-model` aralığını vm'de çalıştırır
ve şunları sınar: `testResult`/süre/harcama alanlarının modele taşınması,
atlanan/düşen/sıfır kanıtta yeşil sınıf ve ✓ bulunmaması, "test kanıtı yok"
mesajı, `non_test` ve bozuk kanıtın `pass` sayılmaması, B04 reddinin karta
girmesi, klavye/aria sözleşmesi (butonlar + Esc + odak CSS'i), sözlük
anahtarları ve görünen metinde sözlük dışı İngilizce bulunmaması. Ağ, Electron
ve canlı sağlayıcı gerekmez.
