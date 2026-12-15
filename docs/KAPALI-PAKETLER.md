# Kalan paketler — önkoşul kapısı denetimi

> **Durum: D16 ürün imzası YOK.** Bu nedenle F01/F08 ve onlara bağlı F/G/H
> paketleri açılamaz. Bu belge plan §11 tablolarındaki **doğrudan önkoşulları**
> ve kapalılık zincirini kaydeder; hiçbir paket “yapıldı” sayılmaz.

Plan satırları: REMONA-PLAN.md §11 E/F/G/H. Durum tarihi: 2026-12-14.

## 1. F01/F08 — doğrudan kapı

| Paket | Plan önkoşulu | Önkoşulun bugünkü durumu | Sonuç |
|---|---|---|---|
| **F01** İzolasyon seviyeleri | `D09, E14` | D09 tamam; **E14 yok** | **KAPALI** |
| **F08** Olay tetikleyicileri | `F01, E07` | F01 kapalı; **E07 yok** | **KAPALI** |

Zincir:

```text
D16 (ürün imzası yok)
  └─ E01 GitHub bağlantısını sınırla (D16, C06)        YOK
       ├─ E03 Taslak PR (E01, D04, C08)                YOK
       │    └─ E14 Haricî katkı politikası (E01,E03)   YOK
       │         └─ F01 İzolasyon (D09,E14)            KAPALI
       └─ E07 CI hatasını bağla (E01,C06)              YOK
            └─ F08 Olay tetikleyicileri (F01,E07)      KAPALI
```

D09 (çevrimdışı profil) ve C06/C08 tamamdır; eksik olan **E01/E03/E14/E07**
zinciridir ve bu zincirin kökü **D16 ürün imzasıdır**. D16 olmadan E01
açılamaz; E01 olmadan E14/E07, onlar olmadan F01/F08 açılamaz.

## 2. F paketleri — F06/F07 dışında kapalı

| Paket | Önkoşul | Neden kapalı |
|---|---|---|
| F02 | F01, E16 | F01 kapalı; E16 ekip pilotu yok |
| F03 | F02 | F02 kapalı |
| F04 | F03, C08 | F03 kapalı |
| F05 | F04, D05 | F04 kapalı |
| **F06** | B04, C08 | **TAMAM** (mobil yetkileri daralt) |
| **F07** | F06, C08 | **TAMAM** (telefondan kanıt) |
| F08 | F01, E07 | F01/E07 kapalı |
| F09 | F08, D03 | F08 kapalı |
| F10 | F08, F01 | F08/F01 kapalı |
| F11 | F02, F01 | F02/F01 kapalı |
| F12 | F11, E13 | F11 kapalı |
| F13 | F12 | F12 kapalı |
| F14 | F04, F08, F10 | F04/F08/F10 kapalı |
| F15 | F05, F07, F13, F14 | F05/F13/F14 kapalı |
| F16 | F09, F15 | F09/F15 kapalı |

## 3. G paketleri — tamamı kapalı

G01–G16, F16’ya (ve alt zincirine) bağlıdır. F16 “sunucu ürününe karar ver”
paketi F09/F15’e, F15 de F05/F07/F13/F14’e dayanır; bu zincir F01/E14/E07’ye
ve dolayısıyla D16’ya çıkar. Bu nedenle G01–G16’nın hiçbiri başlatılamaz.
G15 ayrıca ücretli ekip pilotu (insan), G12 kurum tatbikatı (pilot ortam)
ister.

## 4. H paketleri — tamamı kapalı

H01–H20’nin her biri G16’ya (ve çoğu ayrıca F/E/C paketlerine) bağlıdır:

- H01/H02/H03/H04/H05/H07/H08/H10/H11/H13/H14/H15/H16/H17/H18: **G16**.
- H06: H05 + D04; H09: H08 + D06; H12: H11 + F13; H19: H18 + G15;
  H20: H19.
- H10 ayrıca E11 (editör UI), H14 ayrıca C11 canlı erişilebilirlik,
  H18 ayrıca C13 pilot ölçümü ister; bu üçü de yoktur.

G16 olmadan H’nin hiçbiri açılamaz; G16 da F16’ya bağlıdır.

## 5. D16 dışındaki kapsam kapıları

| Paket | Engel | Durum |
|---|---|---|
| E10, E11 | Editör satır içi tamamlama / sonraki düzenleme yeri; preload yüzeyi 164 sözleşmesi ve UI kapsam kararı | **KAPSAM DIŞI** |
| E14, E15, E16 | E01/E03, E06/E08, E02/E11/E12/E15 | **EKSİK** |
| C11 canlı | Gerçek ekran okuyucu + %200 zoom turu | **0/7** |
| C13 | 108 koşuluk insan ölçümü | **0/108** |
| C14 | Kapalı beta kararı (B12/C05/C08/C10/C11/C12/C13) | **YOK** |
| A07 | Kullanıcı talimatıyla atlandı | **0/5, kanıtsız** |
| A10 | Kullanıcı talimatıyla atlandı; atama 0/15 | **0/3, kanıtsız** |

## 6. Sonuç ve istenen karar

F06/F07 dışındaki F paketleri ile G/H’nin tamamı **D16 ürün imzası**
olmadan açılamaz. D16 imzası; “onay / koşullu onay / daralt / ertele”
kararlarından biri, tarih ve ürün sahibi imzasıyla `docs/D16-KARAR-BRIFI.md`
§7 karar bloğuna yazılmalıdır. Bu belge o imzayı **üretmez**.

İki meşru yol var:

1. **D16 imzası verilir** → E01→E03/E07→E14 zinciri ve F01/F08 açılır;
   sıradaki işler plan sırasına göre yürütülür.
2. **Yeni öncelikli hedef** verilir → D16 dışında, önkoşulu karşılanmış
   bağımsız bir iş tanımlanır; E–H kapıları kapalı kalır.

D16 yoksa ve yeni hedef de verilmezse yapılacak ajan işi kalmaz; bu bir
“tamamlanma” değil, **kapalı kapı** durumudur.
