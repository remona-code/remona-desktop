# C13/C14 + D16 karar toplantısı — plan ve giriş kapıları

> **Durum: YAPILAMAZ (giriş kapıları kapalı).** A07 kullanıcı talimatıyla
> atlandı (0/5, kanıt yok); A10 imzalı anlaşmaları yok. **2026-12-14: kullanıcı
> insan olaylarını atlama talimatı verdi**; A10/C13/D16 atama ve ölçümleri
> yapılmadı (0/15, kanıt yok). Bu belge toplantının **hazırlık planıdır**,
> karar kaydı değildir. Kayıtlar tamamlanmadan toplantı yapılmaz ve hiçbir
> karar imzalanmaz; atlama bu kapıları açmaz.

## 1. Amaç ve çıktılar

1. **C13** eşlenik pilot ölçümünün gözden geçirilmesi (12 ortak görev, kör
   değerlendirme, güven aralıkları).
2. **C14** kapalı beta kararı: GO / KOŞULLU GO / NO-GO — imzalı karar kaydı.
3. **D16** ürün kapsam imzası: onay / koşullu onay / daralt / ertele.

E–H evreleri bu toplantının kararına ve C13/C14 sonuçlarına bağlıdır.

## 2. Giriş kapıları (hepsi sağlanmadan toplantı yapılmaz)

| Kapı | Gereken | Bugün |
|---|---|---|
| A07 | ≥5 dış geliştirici oturum kaydı (`artifacts/a07/`) | **ATLANDI (Ürün talimatı, 2026-12-14)** — 0/5, kanıt yok; giriş kapısı olmaktan çıkarıldı; C14/D16 bu ölçümden yoksun |
| A10 | ≥3 imzalı tasarım ortağı + her biri için 2 tekrarlı iş ve başarı eşiği (`artifacts/a10/`) | **0/3** |
| C13 fikstürü | 12 ortak görev × 3 tekrar × 2 karşılaştırma ürünü + reMona; kör değerlendirme (2 değerlendirici + hakem) | **0/108** — protokol + görev önerisi + kör formlar hazır (`docs/C13-PILOT-PROTOKOLU.md`); ölçüm yapılmadı |
| C11 canlı | Gerçek ekran okuyucu turu + %200 zoom (tek oturum, ana akış) | **0/7** — protokol + boş kayıt seti hazır (`docs/C11-CANLI-PROTOKOL.md`); tur yapılmadı |
| C10 | 100 kesinti tatbikatı | Hazır: 100/100 güvenli, çift etki 0, veri kaybı 0 |
| C03 | 60 görevlik karşılaştırma seti (40 dev + 20 heldout) | Hazır: kapı 84/84, 242 çözüm |
| D16 brifi | Kanıt + kapsam taslağı | Hazır: `docs/D16-KARAR-BRIFI.md` |
| Kalan F/G/H | D16/E14/E07 zinciri | Kapalı: `docs/KAPALI-PAKETLER.md` |

## 3. Katılımcılar ve sorumluluklar

| Rol | Kişi | Toplantıdaki işi |
|---|---|---|
| Ürün (karar sahibi) | isim bekliyor | C14 ve D16 imzası |
| Kalite | atama bekliyor | C13 ölçüm sunumu, C10 kanıtı, eşik kontrolü |
| Ajan | — | D01–D15 mekanizma durumu, bilinen sınırlar |
| Platform | atama bekliyor | D06/D07 maliyet ve yönlendirme durumu, model matrisi |
| Güven | atama bekliyor | izin/veri sınırı, silme ve redaksiyon kanıtı |
| Deneyim | atama bekliyor | C11 canlı doğrulama, sonuç kartı akışı |
| Kör değerlendiriciler (2) + hakem | atama bekliyor | C13 yamalarını ölçütlerle puanlar; anlaşmazlıkta hakem |

**Atama kaydı:** Rollerin kimlerle doldurulacağı
`docs/INSAN-KAPILARI-ATAMA.md` ve `artifacts/atama/ATAMA.csv` içinde izlenir;
bugün **0/15** doğrulanmış atama. İsim gelmeden hiçbir rol “atanmış” sayılmaz;
atama da C13/C14/D16 kararlarının yerine geçmez. C13 ölçümü, A10 imzaları ve
D16 ürün imzası tamamlanmadan bu toplantı **yapılamaz**.

## 4. Girdi paketi (toplantıdan 48 saat önce dağıtılır)

- `docs/D16-KARAR-BRIFI.md` (D06/D15 özeti + kapsam taslağı + karar bloğu)
- `docs/TEK-COK-AJAN.md` (D15 tablosu, faydalı/faydasız aileler)
- `docs/MODEL-OLCUM.md` + **canlı gözlem yok** notu
- C03 korpus özeti (`tools/agent-eval/baseline.mjs --manifest`), C10/C11 kanıtları
- C13 protokolü (`docs/C13-PILOT-PROTOKOLU.md`) ve `artifacts/c13/` durum dosyaları
- A07 oturum kayıtları + A10 anlaşmaları
- Son referans kaydı (`tools/reference-env.json`) ve kapı çıktıları
  (`ci-tier fast`, `citiers-check`)

## 5. Gündem (90 dakika)

| Süre | Madde |
|---|---|
| 10' | Kanıt paketi ve kapı durumu (fast/gece/pin) |
| 20' | A07/A10 bulguları: süre, takılma, veri izni seçimleri; ortakların iki işi |
| 30' | C13 sonuçları: kabul oranı, insan süresi, maliyet; %95 güven aralıkları; desteklenmeyen işler |
| 20' | C14 eşik kontrolü (aşağıdaki ölçütler) |
| 10' | D16 kapsam imzası (onay/koşullu/daralt/ertele) |

## 6. C14 karar ölçütleri (plandan, değiştirilmez)

- A–C'deki zorunlu işler tamam.
- **25 olumsuz örnekte yanlış başarı 0.**
- C10 kurtarma ve C11 erişilebilirlik doğrulaması geçti.
- Rakip üstünlüğünün istatistiksel ispatı **beta önşartı değildir**; yetersiz
  veri kamuya açık iddiayı erteler.
- Karar: **GO** · **KOŞULLU GO** (eksik maddeler + sahip + tarih) · **NO-GO**
  (düzeltme turu; kapsam daraltılır).

## 7. D16 imza kuralı

D16 karar bloğu **yalnız Ürün imzasıyla** değişir. Şu anki kayıt
"Ertele (varsayılan)"dır ve ürün onayı değildir; toplantıda onay/koşullu
onay/daralt seçeneklerinden biri imzalanırsa kapsam ona göre güncellenir.

## 8. Toplantı öncesi hazırlık işleri

| İş | Sahip | Çıktı |
|---|---|---|
| A07 beş oturumun yürütülmesi | Deneyim | `artifacts/a07/` kayıtları + onamlar |
| A10 üç ortağın imzası | Ürün | `artifacts/a10/` anlaşmalar + iki iş listesi |
| C13 fikstür ve kör puanlama | Kalite | 12 görev × 3 tekrar × 3 yapılandırma sonucu |
| C11 canlı ekran okuyucu + %200 + RTL | Deneyim | Yedi koşuluk kayıt (`artifacts/c11/KAYIT.csv`) |
| D16 brif güncellemesi | Ürün | İmzalı karar bloğu |

## 9. Durdurma kuralı

Giriş kapılarından biri eksikse toplantı **karar toplantısı** olarak
yapılmaz; yalnız hazırlık gözden geçirmesi yapılır ve eksik maddeler sahip +
tarihle kayda geçer. Bu belge o durumda da geçerlidir.
