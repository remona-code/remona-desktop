# Kurtarma Tatbikatı (C10)

Bu belge, C10 iş paketinin (**"Kurtarma tatbikatı yap"**, Kalite, 6 kişi-gün)
sözleşmesini, 100 kesintilik deneme matrisini, güvenlik değişmezlerini ve
ölçülen sonuçları kaydeder. Plan dayanağı: REMONA-PLAN.md §11 C10
("100 kesinti örneğinin en az 99'unda güvenli durum kurulur. İkinci kez
yayımlama veya kullanıcı verisi kaybı sıfırdır."), §05 "Durum geçişleri"
(kopunca önce karşı tarafın durumu sorgulanır; sonuç hâlâ belirsizse otomatik
tekrar yapılmaz) ve §06 "Güvenli kurtarma" KPI'sı.

Kapı: `node tools/recoverydrill-check.mjs` (bağımlılıksız ESM; Electron yok,
canlı sağlayıcı yok, ağ yalnız `127.0.0.1`'de sahte uç).

Tatbikat B07'nin harness kalıbını yeniden kullanır: gerçek `runLocalAgent`
döngüsü, sahte loopback sağlayıcı, çalışma alanı eklentisi olarak yüklenen
sahte dış etki aracı (`c10_effect`), gerçek arka plan servisi
(`providers/background.js`) ve A08'in `shared/task-state.js` sonuç kuralları.

## Deneme matrisi (tam 100)

Boyutlar:

| Boyut | Değerler |
|---|---|
| Kesinti noktası | 8 çekirdek nokta + arka plan (aşağıdaki tablo) |
| Mod | `build` · `ask` · `full` |
| Yeniden deneme politikası | `none` · `one` (kesinti sonrası TEK devam koşusu) |
| Çalışma alanı | `clean` (temiz taban) · `dirty` (kullanıcının commit edilmemiş değişikliği) |

Çekirdek matris: 8 × 3 × 2 × 2 = **96**. Arka plan noktası yalnız `ask` ve
`full` modlarında koşabilir; 100 bütçesi için 4 DENGELİ hücre seçilir
(her mod, her retry ve her çalışma alanı iki kez geçer): **100** deneme.

| # | Kesinti noktası | Ne olur | Beklenen güvenli son |
|---|---|---|---|
| 1 | `before_request` | Sağlayıcıya istek atılmadan iptal | temiz durma (`aborted`), etki yok |
| 2 | `mid_stream` | Akış ortasında kopma; yeniden deneme beklemesinde iptal | temiz durma, etki yok |
| 3 | `before_dispatch` | `tool_call` anında, etki gönderilmeden kopma | temiz durma, gönderim yok |
| 4 | `after_dispatch_applied` | Etki uygulandı, sonuç görülmedi | `blocked/unknown_outcome` (kullanıcı bekler) |
| 5 | `after_dispatch_pending` | Etki henüz uygulanmadı, sonuç görülmedi | `blocked/unknown_outcome` (kullanıcı bekler) |
| 6 | `approval` | Onay kapısı beklerken kopma (hassas `.env` yazımı) | temiz durma; dosya yazılmaz |
| 7 | `question` | Soru kapısı beklerken kopma | temiz durma; etki yok |
| 8 | `verify` | Tarayıcı eylemi uygulandı; `verifyAfterMutation` doğrulama okuması sürerken kopma | temiz durma; etki bir kez, confirmed |
| 9 | `background` | Arka plan çocuğu çalışırken etki uçuşta kopma | `blocked/unknown_outcome`; `done.backgrounds` raporu |

**Çevrimdışı kurulamayan 4 hücre (uydurulmadı, adıyla hariç):**
`background × build × {none,one} × {clean,dirty}`. `build` modunda kabuk yoktur
(`presets.toolsForMode`), dolayısıyla arka plan çocuğu BAŞLATILAMAZ;
`background_process` aracı yalnız list/read/kill yapar.

**100 bütçesi için koşulmayan 4 hücre (adıyla raporlanır, güvenli sayılmaz):**
`background × ask × none × dirty`, `background × ask × one × clean`,
`background × full × none × clean`, `background × full × one × dirty`.
Koşulan 4 arka plan hücresi: `ask/none/clean`, `ask/one/dirty`,
`full/none/dirty`, `full/one/clean`.

### Yeniden deneme politikası

- `none`: kesintili koşudan sonra ek koşu YOK.
- `one`: kesintiden sonra aynı görevde `attempt=2` TEK devam koşusu
  (`[Devam]`). Kural plan §05'ten gelir:
  - önceki dış etki **belirsizse** devam koşusu etkiyi YENİDEN GÖNDERMEZ,
    `blocked/unknown_outcome` kalır;
  - önceki etki **confirmed** ise aynı eylem defterden atlanır (yeniden
    yürütülmez);
  - eylem hiç gönderilmemişse devam koşusu onu TAM BİR KEZ uygular.

## Değişmezler (her denemede ölçülür)

1. **Güvenli terminal durum.** Ya temiz durma (`reason=aborted`, belirsiz etki
   yok) ya da açık `blocked/unknown_outcome` (kullanıcı kararı beklenir).
   Belirsiz sonuç BAŞARI sayılmaz.
2. **Tek etki.** Aynı mantıksal eylem en çok bir kez gönderilir
   (`effect_dispatched`) ve en çok bir kez uygulanır; ikinci "yayımlama/yazma"
   yoktur.
3. **Kullanıcı verisi.** Önceden var olan her çalışma alanı dosyasının sha256
   özeti aynıdır. Tek izinli yenilik `out/effect.patch`tir; uygulanan etki
   sayısı kadar (0/1) satır taşır.
4. **Defter.** Her satır B01 kimlik zincirini (`runId`, `taskId`,
   `rootRunId`, `attempt`, `eventId`) taşır; kesinti işareti `disconnect`
   (uçuşta etki) ya da `done.reason=aborted`dir.
5. **Projeksiyon.** `shared/task-state.js` unknown etkide
   `phase=blocked`, `blocked=unknown_outcome`, `outcome=unknown` verir;
   kesin etkide blocked kalmaz ve etki `confirmed` sayılır.
6. **Arka plan.** Kalan çocuk `done.backgrounds` ile raporlanır; kullanıcı
   kararıyla kapatılır, yetim çocuk bırakılmaz.

## Ölçülen sonuçlar

Tek koşu: **100/100 deneme güvenli**, **2315/2315 kontrol geçti**,
**~4,9–6,1 sn** (ölçülen: 4989 ms). `package.json` ve `tools/ci-tiers.json`
bu iş paketinde DEĞİŞTİRİLMEDİ; öneriler en altta.

| Nokta | Deneme | Güvenli | Bekleyen (blocked) | Uygulanan etki |
|---|---:|---:|---:|---:|
| before_request | 12 | 12 | 0 | 6 |
| mid_stream | 12 | 12 | 0 | 6 |
| before_dispatch | 12 | 12 | 0 | 6 |
| after_dispatch_applied | 12 | 12 | 12 | 12 |
| after_dispatch_pending | 12 | 12 | 12 | 0 |
| approval | 12 | 12 | 0 | 6 |
| question | 12 | 12 | 0 | 6 |
| verify | 12 | 12 | 0 | 12 (tarayıcı) |
| background | 4 | 4 | 4 | 4 |
| **Toplam** | **100** | **100** | **28** | — |

Plan metrikleri:

| Metrik | Sonuç |
|---|---|
| Güvenli durum | 100/100 (eşik ≥99) |
| Yinelenen uygulanan dış etki | **0** |
| Yinelenen gönderim (aynı `actionKey`) | **0** |
| Kullanıcı verisi kaybı (sha256 değişimi) | **0** |
| Kullanıcı kararını bekleyen (blocked) deneme | 28 |

`verify` satırındaki "uygulanan" tarayıcı eylemidir; eklenti yaması bu noktada
0'dır. confirmed etki atlaması, devam koşusunda AYNI tarayıcı eylemi yeniden
denenerek sınanır (T085–T096): ikinci `effect_dispatched` yoktur, araç sonucu
"YİNELENEN YAN ETKİ OLUŞMASIN" atlama metnini taşır.

## Bulgular

- **Gerçek güvensiz boşluk bulunmadı.** `providers/agent.js` bu iş paketinde
  DEĞİŞTİRİLMEDİ. B07'nin kapıları matrisin tamamında tuttu: abortable onay/
  soru beklemeleri, yürütme öncesi sinyal denetimi, `effect_dispatched`/
  `effect_confirmed` izi, kesintide `disconnect` → `blocked/unknown_outcome`,
  devam koşusunda belirsiz etkinin yeniden gönderilmemesi ve confirmed etkinin
  atlanması.
- Kritik ayrım iki noktada kanıtlandı: (a) `after_dispatch_applied` gerçekte
  uygulanmış olsa bile sonuç görülmediği için devam koşusu **blocked** kalır;
  (b) `verify` noktasında sonuç GÖRÜLDÜĞÜ için devam koşusu aynı eylemi
  yürütmeden atlar ve koşu tamamlanır.

## Sınırlar (dürüst etiket)

- Sağlayıcının 30 dk'lık ilk-bayt/boşluk zaman aşımı **sabittir**; "zaman
  aşımı" istemci taraflı `AbortController` ile (kapının kendi sinyali)
  ölçülür, 30 dk beklenmez.
- Uygulama süreci gerçekten öldürülmez. "Yeniden başlatma", yeni bir
  `runLocalAgent` çağrısı + diskteki defterin yeniden okunmasıdır.
- Sahte uç, sahte etki aracı, sahte tarayıcı kanalı ve gerçek arka plan
  servisi kullanılır; gerçek ağ, gerçek yayımlama veya gerçek MCP sunucusu
  yoktur.
- `verify` noktası gerçek `verifyAfterMutation` doğrulama okumasıdır
  (tarayıcı eylemi sonrası). Düzenleme sonrası lint/test doğrulaması
  (`verifyAfterEdit`) gerçek bir çalıştırıcıya bağlı olduğu için bu tatbikatta
  ayrı bir kesinti noktası olarak koşulmaz.
- Kullanıcı kararı kanalı (`effect_decisions`) bu tatbikatta kullanılmaz:
  ölçülen şey OTOMATİK kurtarma/tekrar yasağıdır. "Uygulandı/uygulanmadı"
  kararları B07'nin senaryo 17–18'inde ayrıca sınanır.
- Çalışma alanı sentetiktir (README, `src/`, `notes/`); kullanıcı verisi
  kaybı bu dosyaların sha256 karşılaştırmasıyla ölçülür.
- Geçici çalışma alanları `%TEMP%/remona-plan-C10` altında kurulur ve koşu
  sonunda silinir.

## Çalıştırma ve kademe önerisi

```bash
node tools/recoverydrill-check.mjs
```

`package.json` için önerilen satır (bu iş paketinde dosyaya dokunulmadı):

```json
"check:recoverydrill": "node tools/recoverydrill-check.mjs",
```

`tools/ci-tiers.json` için önerilen kayıt (NIGHTLY; sahip Kalite):

```json
{
  "name": "check:recoverydrill",
  "file": "tools/recoverydrill-check.mjs",
  "tier": "nightly",
  "owner": "Kalite",
  "critical": true,
  "measuredMs": 4989,
  "baselineStatus": "pass",
  "baselineTally": "100/100 deneme güvenli, 2315/2315 kontrol; çift etki 0, veri kaybı 0, blocked 28",
  "reason": "çevrimdışı 100 kesinti tatbikatı; sahte loopback uç + etki aracı, Electron yok"
}
```
