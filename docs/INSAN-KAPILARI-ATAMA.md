# İnsan kapıları — atama kaydı ve yürütme sözleşmesi

> **Durum: 0/15 atama — hiçbir gerçek kişi atanmadı.** A10 için üç tasarım
> ortağı, C13 için sekiz rol ve D16 için ürün imza sahibi gerekiyor. Bu roller
> **ajan tarafından doldurulamaz**; dış ortak, bağımsız puanlayıcı ve ürün imza
> sahibi yalnız gerçek kişilerden atanır. İsim uydurmak, boş şablonu “atandı”
> saymak veya ölçüm sonucu üretmek yasaktır.
>
> Atama kaydı `artifacts/atama/ATAMA.csv` (gitignore'lu) içindedir; kişisel
> adlar repoya girmez. Bu belge yalnız rolleri, sayıları ve sırayı tanımlar.
>
> **Karar (2026-12-14):** Kullanıcı, gerçek isim/kabul verisi olmadığı için
> atama kaydının **boş kalmasını** seçti; ardından **“insan olaylarını atla”**
> talimatını verdi. Bu bir atama, imza, ölçüm veya kapı açılışı değildir;
> A10 0/6, C13 0/8, D16 0/1 kalır, kanıt yoktur ve E–H açılmaz. Atlama
> tamamlanma sayılmaz; A10/C13/D16 kapıları ölçümsüz kalır.
>
> **Güncelleme (2026-12-14):** İnsan kapılarını **yeniden açma** talebi geldi.
> Gerçek ad + `YYYY-AA-GG` kabul tarihi + kapsam verisi henüz verilmediği için
> kayıt **0/15** ve kapılar kapalıdır. Veri gelince satırlar işlenir ve
> `node tools/atama.mjs --validate` ile doğrulanır; yeniden açma talebi tek
> başına atama veya D16 imzası değildir.

## 1. Bugünkü tablo

| Kapı | Gereken | Atanan | Ölçüm/kanıt | Durum |
|---|---|---:|---|---|
| A10 | 3 tasarım ortağı + 3 iç rol | **0/6** | İmzalı anlaşma + ortak başına 2 iş | **ATLANDI — 0/3, kanıtsız** |
| C13 | 8 yürütme rolü | **0/8** | 108 koşu + kör puanlama + analiz | **ATLANDI — 0/108, kanıtsız** |
| D16 | 1 ürün imza sahibi | **0/1** | Ürün imzası | **ATLANDI — imza yok** |
| **Toplam** | **15 slot** | **0/15** | — | **E–H açılmaz** |

`node tools/atama.mjs --status` bu tabloyu dosyadan üretir; C13 koşu kaydındaki
puanlanmış satır sayısını da gösterir. Bugünkü çıktı: A10 ortak **0/3**, A10 iç
rol **0/3**, C13 rol **0/8**, D16 imza sahibi **0/1**, C13 puanlanmış koşu
**0/108**.

## 2. A10 — altı atama

| Slot | Rol | Sorumluluk | Gerekli kanıt |
|---|---|---|---|
| `a10/d1` | Tasarım ortağı D1 | İki tekrarlı işi tanımlar, anlaşmayı imzalar, işleri koşar | İmzalı anlaşma + iki iş + başarı eşiği |
| `a10/d2` | Tasarım ortağı D2 | Aynı | Aynı |
| `a10/d3` | Tasarım ortağı D3 | Aynı | Aynı |
| `a10/product-owner` | Ürün tarafı anlaşma sahibi | Ortağı seçer, veri sınırını onaylar, iki tarafın imzasını takip eder | Karar kaydı + imza |
| `a10/coordinator` | Koordinatör | Görüşme, takvim, iki işin koşu sırası, kayıt toplama | Takvim + kayıt teslimi |
| `a10/verifier` | Kayıt doğrulayıcı | Üç ortağın kaydını `docs/A10-PILOT-SECIMI.md` §4’e göre denetler | Üç dolu satır + imza kontrolü |

**Sıra:** ürün sahibi adayları puanlar (≥12) → koordinatör görüşür → ortağın
iki işi, başarı eşiği ve paylaşmayacağı veriler **işler koşulmadan önce**
yazılır → iki taraf imzalar → iki iş koşulur → doğrulayıcı üç kaydı kapatır.
Üç ortak **farklı kişiler** olmalıdır.

Üç ortak atanmış olsa bile A10 kapanmaz: imzalı anlaşmalar, ortak başına iki iş
ve başarı eşiği yoksa kapı **kapalı** kalır. Atama yalnız “kim yürütecek?”
sorusunu yanıtlar.

## 3. C13 — sekiz atama ve 108 koşu

| Slot | Rol | Sorumluluk | Tahmini yük |
|---|---|---|---|
| `c13/quality-owner` | Kalite sahibi | Protokol, 12 görev seçimi, puanlama tutarlılığı, analiz raporu | 1,5 kişi-günü |
| `c13/product-owner` | Ürün sahibi | R/A/B sürümlerini ve karşılaştırma ürünlerini sabitler | 0,5 |
| `c13/experience-runner` | Deneyim yürütücüsü | 108 koşuyu temiz kopyada, protokol sırasıyla koşar | 3 |
| `c13/platform` | Platform sahibi | Sürüm, sağlayıcı, maliyet kayıtları; sessiz değişim yok | 0,5 |
| `c13/coordinator` | Kör eşleme koordinatörü | Ürün→A/B/C eşlemesini yapar, puanlayıcıya göstermez | 0,5 |
| `c13/evaluator1` | Kör puanlayıcı 1 | Yamaları ölçütlerle puanlar | 0,5 |
| `c13/evaluator2` | Kör puanlayıcı 2 | Aynı; bağımsız puanlar | 0,5 |
| `c13/arbiter` | Hakem | İki puanlayıcı anlaşmazsa karar verir | 0,25 |

**Sıra ve bağımlılık:** kalite 12 görevi onaylar → ürün R/A/B’yi sabitler →
koordinatör kör eşlemeyi yapar → deneyim 108 koşuyu yürütür → iki puanlayıcı
formları doldurur → hakem anlaşmazlıkları çözer → kalite analiz raporunu yazar
→ kanıt paketi C08 ile paketlenir. Plan tahmini **6 kişi-günü**; 108 koşu
(`12 görev × 3 ürün × 3 tekrar`) ve puanlama dahildir.

Kurallar:

- Her koşu **temiz kopyada** başlar (C07); önceki çalışma alanı kullanılmaz.
- Aynı görev bloğu aynı makinede ve aynı ağ koşullarında koşulur.
- Süre/bütçe aşımında koşu durur; sonuç “bütçe aşımı” olarak kaydedilir.
- Kör eşleme puanlayıcıya gösterilmez; iki puanlayıcı ve hakem **farklı
  kişiler** olmalıdır.
- 108 satır tamamlanmadan C13 kapanmaz; eksik/geçersiz koşu gerekçesiyle
  işaretlenir, uydurma satırla doldurulmaz.

Atama, 108 koşunun yapıldığı anlamına **gelmez**. Bugün puanlanmış koşu
**0/108**; `artifacts/c13/KOSU-KAYDI.csv` yalnız boş şablondur.

## 4. D16 — imza sahibi ataması imza değildir

`d16/product-signatory` slotu, D16 kapsam kararını imzalayacak ürün sahibini
gösterir. Bu satır `atandi` olsa bile **imza atılmış sayılmaz**: imza, karar
belgesindeki imza bloğunda ve tarihli karar kaydında aranır. D16 ürün imzası
gelmeden **E–H evreleri açılmaz**; C13/C14 sonuçları da yokken karar toplantısı
yapılmaz (`docs/KARAR-TOPLANTISI.md`).

## 5. Kayıt ve doğrulama

`artifacts/atama/ATAMA.csv` sütunları:

```text
gate,slot,role,name,org_ref,accepted_at,scope,status,notes
```

- `status`: `bos` · `atandi` · `reddedildi`. Yalnız `atandi` sayılır.
- `atandi` için gerçek ad, `YYYY-AA-GG` kabul tarihi ve kapsam zorunlu.
- `bos` satırda ad/tarih/kapsam olamaz; `reddedildi` için gerekçe zorunlu.
- Placeholder (`—`, `TBD`, `atanacak`, `bekliyor` vb.) ad sayılmaz.
- Üç A10 ortağı farklı; C13 iki puanlayıcı + hakem farklı olmalı.
- Adlar yalnız `artifacts/` altında tutulur; `docs/` altına kişisel ad
  yazılmaz.

```bash
node tools/atama.mjs --status
node tools/atama.mjs --validate
```

`--validate` boş şablonda 0 hata verir; “atandı” deyip ad/tarih/kapsam
eksik bırakan satırda çıkış 1 verir. Bu araç **kimseyi atamaz, imza ve
katılımı doğrulamaz**; yalnız kaydın tutarlılığını denetler.

## 6. Dürüst sınır

- Gerçek kişiler, kurumlar ve takvim bu belgeye ajan tarafından yazılmadı;
  yazılması da yasaktır. Atama için ürün sahibinin gerçek adları, rol
  kabullerini ve tarihleri vermesi gerekir.
- Atama kaydı **kapıyı açmaz**. A10 üç imzalı anlaşma + altı iş; C13 108
  gerçek koşu + kör puanlama + analiz; D16 tarihli ürün imzası ister.
- C11 canlı erişilebilirlik turu (0/7) ve A07 (kullanıcı talimatıyla atlandı,
  0/5) bu atama tablosunun dışındadır; C14/D16 giriş kapıları hâlâ kapalıdır.
- Ajan; koşu yürütmez, puanlama yapmaz, ürün seçmez, katılımcı kaydı üretmez
  (`docs/C13-PILOT-PROTOKOLU.md` §11).
