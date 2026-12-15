# A10 · İlk pilot seçimi ve yazılı anlaşma kiti

> **Durum:** Bu kit ajan tarafından üretildi; **ortak bulma, görüşme ve imza
> insan işidir.** A10, en az üç tasarım ortağının iki tekrarlı işi, başarı
> eşiği ve paylaşmayacağı veriler yazılı olmadan kapatılamaz. Plan kabul
> ölçütü: "En az üç tasarım ortağının iki tekrarlı işi, başarı eşiği ve
> paylaşmayacağı veriler yazılıdır." (REMONA-PLAN.md §11 A10)
>
> **Atama:** Üç ortak + ürün sahibi + koordinatör + doğrulayıcı rolleri
> `docs/INSAN-KAPILARI-ATAMA.md` ve `artifacts/atama/ATAMA.csv` içinde izlenir;
> bugün **0/6**. Atama, imza ve iki işin koşulması yerine geçmez.

## 1. Aday profili

Plan §01'deki ilk pazar: **Windows ağırlıklı çalışan, birden fazla müşteri
deposu yöneten bağımsız geliştiriciler ve 2–15 kişilik yazılım ekipleri.**
Aranan: tekrarlı bakım işi olan, kanıt paylaşımına açık, iki işi tekrar
koşmaya istekli ekip.

## 2. Eleme kriterleri ve puan kartı

| Kriter | Ağırlık | Nasıl doğrulanır |
|---|---:|---|
| Windows ağırlıklı geliştirme | 2 | Ortam listesi |
| Birden fazla müşteri deposu | 2 | Depo sayısı (isim vermeden) |
| Tekrarlı bakım işi (hata düzeltme/CI/inceleme) | 3 | Son 30 günde en az iki benzer iş |
| Kendi anahtarı veya yerel model kullanmaya açık | 2 | Beyan |
| Maskeli kanıt paylaşımına açık | 3 | Yazılı anlaşma imzası |
| İki işi tekrar koşmaya istekli | 3 | Takvim taahhüdü |

Puan: her kriter 0–2; toplam ≥ 12 aday havuzuna girer. En az **3 ortak**
seçilir; seçim gerekçesi karar kaydına yazılır.

## 3. Yazılı anlaşma — asgari maddeler (şablon)

1. **Kapsam:** reMona'nın değerlendirme sürümüyle iki tekrarlı iş; ticari
   taahhüt yok.
2. **Veri sınırı — paylaşılacaklar:** maskeli kanıt paketi (fark, test çıktısı,
   ekran görüntüsü), süre ve maliyet kaydı.
3. **Veri sınırı — paylaşılmayacaklar:** müşteri kodu, sırlar/anahtarlar,
   kişisel veriler, ham istem arşivi. Ortak bu listeyi yazılı verir; liste
   anlaşmanın eki olur.
4. **Anahtar ve maliyet:** ortak kendi anahtarını/sağlayıcısını kullanır;
   harcama tavanı iş başına yazılıdır; aşımda iş durur.
5. **Kanıt paylaşımı:** yalnız maskeli; ham kayıt varsayılan olarak dışarı
   çıkmaz; alıcıya geçen kopyanın geri çağrılamayacağı açıkça yazılır.
6. **Süre ve fesih:** pilot süresi; ortak tek taraflı ve gerekçesiz
   sonlandırabilir; sonlandırmada toplanan kayıt silinir.
7. **Başarı eşiği (iş bazında, önceden yazılı):** örn. "iki tekrarlı işte
   kabul edilen sonuç oranı ≥ 2/2 ve yanlış başarı 0".
8. **Sorumluluk:** ürün "as-is" değerlendirme sürümü; üretim kullanımı yok.
9. **İletişim ve karar sahibi:** ortak tarafında tek kişi, ürün tarafında tek
   kişi; değişiklik yazılı.

## 4. Karar kaydı şablonu (A10'un çıktısı)

| Ortak | Neden seçildi (puan) | İş 1 | İş 2 | Başarı eşiği | Paylaşmayacağı veriler | İmza tarihi |
|---|---|---|---:|---|---|---|
| D1 | | | | | | |
| D2 | | | | | | |
| D3 | | | | | | |

**Kapatma koşulu:** üç satır dolu + imzalı anlaşmalar + her ortağın iki
tekrarlı işi ve başarı eşiği yazılı. Bu dosya kit olarak kalır; imzalı
anlaşmalar `artifacts/a10/` altında saklanır (gitignore'lu).

## 5. Dürüst sınır

Bu kit, A10'un **girdisini** üretir; paketi kapatmaz. Ortakların bulunması,
görüşülmesi, imzalanması ve iki işin gerçekten koşulması yalnız insan
tarafından yapılabilir. Ajan adına "anlaşma sağlandı" kaydı üretmek
yasaktır; böyle bir kayıt denetimde geçersiz sayılır.
