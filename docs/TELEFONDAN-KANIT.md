# F07 · Telefondan kanıt incelet

Plan satırı: F07 "Telefondan kanıt incelet" — "Küçük ekranda fark, başarısız
test ve bütçe görünür. Onay yalnız aynı işlem özetine bir kez uygulanır."
(REMONA-PLAN.md §11 F07)

> **Kapsam:** Kompakt telefon sayfası (`providers/mobile-page.js`), yayınlanan
> durum (`renderer/app.js` → `providers/remote.js`) ve onay kapısı. F06'nın
> cihaz jetonu/profili ve C08'in kanıt kavramı kullanılır; yeni preload yöntemi
> yoktur (yüzey **164**).

## 1. Küçük ekranda kanıt kartı

Sohbet ekranının üstünde **Kanıt özeti** kartı çizilir:

| Satır | İçerik | Kaynak |
|---|---|---|
| Fark | `+eklenen −silinen · N dosya` | son asistan mesajı: `runFileStats` / `runChangedFiles` |
| Test | `geçen/toplam · başarısız · geçti/başarısız/doğrulanmadı · koşucu` | son asistan mesajındaki B02 `testResult` |
| Bütçe | `$harcanan / $tavan · token · fiyat yok` | `meta.cost` + `config.runBudgetUsd` |

Kart yalnız kanıt varsa çizilir (fark, test veya bütçe). Renderer bu özeti
telefon yayınına (`remotePublish.evidence`) ekler; ana süreç
(`providers/remote.js` `normEvidence`) yalnız bilinen sayı/alanları beyaz
listeyle geçirir. Ham yama, dosya içeriği veya test çıktısı telefona bu kart
için taşınmaz.

### 1.1 Telefon durumunda sır redaksiyonu

`providers/remote.js` `publicState()` telefona giden **her serbest metni**
`providers/redact.js` üzerinden geçirir; kırpma redaksiyondan SONRA yapılır
(kırpılmış sırrın yarısı desene uymayıp kaçmasın). Kapsam:

- mesaj metni, düşünce metni, araç `arg`/`out`, onay `detail`, soru
  başlığı/sorusu/seçenekleri, plan metni, hata metni;
- sohbet başlığı/önizlemesi, proje/model adı, kuyruk satırları, aktivite;
- bekleyen onay `detail` ve plan metni (gösterilen kopya maskeli).

Onay özet hash'i **ham** `detail`/plan metninden hesaplanır (hash istemciye
ham metni taşımaz); böylece yalnız sırda değişen bir işlem eski onayı
kullanmaz. Redaksiyon desen tabanlıdır; DLP değildir.

## 2. Onay bir işlem özetine bağlı ve tek kez

Her bekleyen onay için sunucu bir **özet hash'i** hesaplar:

```text
ap1-<16 hex>  araç onayı: { chatId, id, tool, detail, sensitive, evidence }
pl1-<16 hex>  plan onayı: { chatId, text, evidence }
```

- `evidence` = normalize edilmiş fark + test + bütçe.
- Hash `publicState()` içinde üretilir; mesaj içindeki onay kartına da aynı
  hash iliştirilir. İstemci hash'i uyduramaz, yalnız gördüğünü geri gönderir.
- Telefon `/api/approve` gövdesinde `summaryHash` taşır; **hash zorunludur**.
  - Hash yoksa → **409** `summaryHash gerekli — işlem özetini inceleyin`.
  - Hash güncel özetle uyuşmazsa → **409** `işlem özeti değişti — kanıtı
    yeniden inceleyin`.
  - Aynı özet daha önce uygulandıysa → **409** `bu işlem özeti zaten
    onaylandı — tekrar uygulanmaz`; komut renderer'a hiç gitmez.
  - Uygulanan hash'ler `appliedApprovals` kümesinde tutulur (en çok 200).
    `start` / `stop` temizler; **QR `refresh` temizlemez** — cihaz oturumu
    yenilense de aynı işlem özeti yeniden onaylanamaz.
- Onay kartındaki üç karar da (izin ver / her zaman / reddet) ve plan
  kararları (otomatik düzenle / tam erişim / yalnız plan) aynı kapıdan geçer.
- Okuma profili (F06 `read`) komut gönderemediği için onay veremez.

## 3. Akış

1. Renderer son asistan mesajından fark/test/bütçe özetini çıkarır ve
   `remotePublish` ile yayınlar.
2. `publicState` kanıtı normalize eder, bekleyen onayların hash'ini hesaplar,
   durumu SSE/yoklama ile telefona verir.
3. Telefon kanıt kartını ve onay kartını çizer; kullanıcı kararı verir.
4. Telefon `/api/approve` + `summaryHash` gönderir; sunucu güncellik ve
   tekrar kapısını uygular; başarılıysa renderer'ın mevcut onay yolunu çağırır
   ve hash'i uygulanmış işaretler.
5. Renderer onayı uygular ve durumu yayınlar; kart kapanır.

## 4. Denetim

`check:remote` (nightly, **229/229**) F07 bölümü:

- durum yükünde `evidence.diff/test/budget` ve `ap1-`/`pl1-` hash'leri;
- mesaj onay kartının aynı hash'i taşıması;
- yanlış hash → 409 ve renderer'a çağrı gitmemesi;
- hash yok → 409 (özet bağlaması zorunlu);
- doğru hash → 200 bir kez; aynı hash ikinci kez → 409;
- QR `refresh` sonrası aynı özetin yeniden onaylanamaması;
- kanıt değişince eski plan hash'inin reddedilmesi ve yeni hash ile
  uygulanması; planın ikinci kez uygulanmaması;
- telefon durumunda sahte `sk-proj-…` / `Bearer …` / `password:` sırlarının
  ham hâlde bulunmaması ve `[MASKED]` ile kapanması;
- sahte DOM'da kanıt kartının `+12`, `2/3`, `1 başarısız`, `$0.12` ve `$0.50`
  göstermesi; onay POST'unun `summaryHash` taşıması;
- kaynak denetimi: renderer yayını/imzası ve telefon sayfası bağlantısı.

## 5. Dürüst sınırlar

- Kanıt son **asistan mesajından** türetilir; daha eski turların fark/test
  kaydı karta girmez. Tam paket için C08 `evidence-bundle` ayrı araçtır.
- Fark yalnız `+/-` sayısı ve dosya sayısıdır; yama metni telefonda
  gösterilmez (araç çıktısı satırlarında kırpık önizleme zaten vardır).
- Bütçe `meta.cost` yoksa yalnız tanımlı tavanı gösterir; `priced:false` ise
  "fiyat yok" der. Sağlayıcı maliyet vermezse sıfır "bedava" değildir.
- Onay hash'i kriptografik imza değildir; aynı süreçte tekrar uygulamayı ve
  bayat özeti engeller. Sunucu yeniden başlarsa `appliedApprovals` belleği
  sıfırlanır; kalıcı defter B01/B07 sorumluluğundadır.
- Sır redaksiyonu desen tabanlıdır ve yalnız `publicState()` çıktısını
  kapsar; bilinmeyen biçimdeki sırları DLP gibi yakaladığı iddia edilmez.
  Ham `detail`/plan metni hash için bellekte kalır, telefona gitmez.
- F07 D16 ürün kapsam kararı değildir; E–H kapılarını açmaz.
