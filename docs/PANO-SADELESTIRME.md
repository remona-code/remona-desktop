# Görev panosunu sadeleştir (D05)

Bu belge `renderer/team-panel.js` içindeki "Çalışma → Görevler" panosunun D05
sözleşmesini tanımlar. Pano **salt-okurdur**: görev yazma (claim/complete/edit/
assign) model araçlarının işidir; bu görünüm yalnız okur ve gösterir.

Kabul (REMONA-PLAN.md §11 D05): **"Görünüm onay, engel, süre ve sorumluyu
gösterir. 20 görev içinde bekleyen karar klavyeyle bulunur."**

## 1. Satır modeli

`deriveBoard(res, now)` her pano görevini tek satıra çevirir. Satırın sözleşme
alanları (hepsi `__test` üzerinden DOM'suz sınanır):

| Alan | Tür | Kaynak | Anlamı |
|---|---|---|---|
| `status` | string | D01 düğüm durumu (`task.state/runnerState/nodeState`) yoksa pano durumu | Etkin durum: `pending`, `in_progress/running`, `waiting`, `blocked`, `completed`, `failed`, `cancelled` |
| `statusLabel` | string | durum eşlemesi | Düz sözcük: "bekliyor", "sürüyor", "kaynak bekliyor", "engellendi", "bitti", "başarısız", "durduruldu", "onay bekliyor" |
| `pendingDecision` | boolean | `pendingDecision`, `awaitingApproval`, `approval:"pending"`, `decision.required`, durum `awaiting_plan_approval` | Kullanıcı kararı bekliyor mu |
| `decisionText` | string | `decisionText` / `decision.text` / `approvalText` | Kararın kısa metni (yoksa "onay bekliyor") |
| `blocker.kind` | string | D01 `blockedBy`, D02 nedenleri, D03 kapı nedeni | `dependency` \| `conflict` \| `resource` \| `budget` \| `''` |
| `blocker.reason` | string | aşağıdaki etiket tablosu | İnsan okur Türkçe engel metni (satırda ve ayrıntıda yazıyla) |
| `durationMs` | number \| null | `durationMs`, `startedAt/endedAt`, terminalde `updatedAt`, süren işte `now` | Geçen/süren süre; başlamamış görevde **uydurulmaz** (null) |
| `durationText` | string | `durationMs` | "geçen 2 dk", "süre 8 sn", "başlamadı", "süre kaydı yok" |
| `owner` | string | pano `owner` | Sorumlu ajan; yoksa `''` |
| `ownerText` | string | `owner` | "sahip: ajan-a" ya da "sahipsiz" |
| `group` / `groupLabel` | string | `groupOf` | Görünüm grubu (aşağıda) |
| `depText` / `blocked` | string | `dependsOn` | Bağımlılık metni ve engel metni (eski sözleşme korunur) |
| `writeScopes`, `revision`, `updatedAt`, `whenText` | — | pano kaydı | Kapsam, revizyon, son güncelleme |

Sıralama: `sortTasks` süreni öne alır (eski davranış korunur). Görünüm ise
**grubundan** çizilir; grup sırası sabittir:

`bekleyen karar` → `sürüyor` → `kaynak bekliyor` → `engellendi` →
`durduruldu` → `başlamadı` → `bitti`

Bekleyen karar grubu **her zaman ilk sıradadır**; boş grup çizilmez.

## 2. Engel etiketleri

`blockerOf` sırası: D03 kaynak beklemesi → D02 yazma çakışması → D01
`blockedBy` → pano bağımlılığı → genel `waiting/blocked`.

| Tür | Neden kodu | Türkçe etiket |
|---|---|---|
| `dependency` | `blockedBy` / bitmemiş `dependsOn` | "engel: task-1 (sürüyor)" ya da "bağımlılık bekliyor: task-2 (sürüyor)" |
| `conflict` | `same_file` | "aynı dosya" |
| `conflict` | `moved_file` | "taşınan dosya" |
| `conflict` | `shared_schema` | "ortak şema" |
| `conflict` | `generated` | "üretilen dosya" |
| `resource` | `parallel` | "paralel iş sınırı" |
| `resource` | `memory` | "bellek sınırı" |
| `resource` | `calls` | "çağrı penceresi" |
| `budget` | `budget` | "para bütçesi" |

Metin örnekleri: "kaynak bekliyor: bellek sınırı · değer 900 · tavan 800",
"yazma çakışması: aynı dosya — task-6 bitmeden başlamaz". Renk tek başına
anlam taşımaz: aynı bilgi `statusLabel` ve `blocker.reason` metinlerinde de
vardır. D02 çakışması pano kuralı gereği **uyarıdır, claim engeli değildir**.

## 3. Klavye haritası

Satırlar native `<button>`'dır; Tab/Enter/Space tarayıcıdan gelir. Panelin
`keydown` dinleyicisi `__test.keyAction` ile aynı kararı verir:

| Tuş | Eylem |
|---|---|
| `Tab` / `Shift+Tab` | Panel içine ve satırlar arasına odak (native) |
| `Alt+B` | "Bekleyen karar" süzgecini açar/kapatır ve **ilk karar satırına odaklanır** |
| `Enter` / `Space` | Odaklı satırın ayrıntısını açar (bekleyen kararda karar bloğu) |
| `Esc` | Açık ayrıntıyı kapatır; açık satır yoksa süzgeci temizler |
| `↑` / `↓` | Görünür satırlar arasında odak taşır |

**20 görev dizisi (belgelenen ve simüle edilen):**

1. `Tab` ile panele gir (ya da satırlardan birine).
2. `Alt+B` → süzgeç "bekleyen karar", odak `task-17`.
3. `Enter` → karar ayrıntısı açılır.
4. `Esc` → ayrıntı kapanır; ikinci `Esc` süzgeci temizler.

`tools/boardui-check.mjs` bu diziyi `__test.keyboardSim` ile 20 görev
fixture'ında koşar ve her adımı yazdırır (kanıt: §6).

## 4. Canlı güncelleme kuralı

Yürütücü olayı geldiğinde **tam yeniden çizim yoktur**. `RemonaTeamPanel.event(ev)`
olayı satır modeline uygular ve yalnız eşleşen satırın DOM parçasını değiştirir
(`patchRow` → `replaceWith`); satır grubu değiştiyse doğru gruba taşınır,
sayaçlar `updateChrome` ile metin düzeyinde tazelenir. Yeni bir kalıcı depo
kurulmaz; panelin mevcut `data` durumu güncellenir. Aynı olay pencerede
`document` üzerinde `remona:runner-event` CustomEvent'i ile de taşınabilir.

| Olay | Satıra etkisi |
|---|---|
| `node_waited` | `waiting`; D03 nedeni + değer/tavan → `resource`/`budget` engeli |
| `node_blocked` | `blocked`; `blockedBy` + ata durumu + neden → `dependency` engeli |
| `node_finished` | `completed`/`failed`/`cancelled`; engel temizlenir, süre `endedAt` ile sabitlenir |
| `node_started` | `running`; `startedAt` yazılır, engel temizlenir |
| `node_serialized` | `waiting`; D02 nedenleri + "X bitmeden başlamaz" |
| `write_conflict_observed` | İki satırda `conflict` engeli |

Kimlik kuralı: olayın `id` alanı pano görev kimliğiyle aynı olmalı
(`task-<n>`) ya da olay `taskId` taşımalıdır. Eşleşmeyen olay sessizce yok
sayılır (uydurma satır açılmaz).

## 5. Yirmi görevde okunabilirlik

- Satır kompakt tek karttır: durum rozeti + konu + sahip + süre + engel.
- Grup başlıkları ve sayaçlar (`süren`, `bekleyen`, `bitti`, `bekleyen karar`)
  üst çubukta; `bekleyen karar N` düğmesi süzgeci açar.
- Süzgeç açıkken yalnız karar satırı çizilir ve "süzgeç: bekleyen karar — Esc
  temizler" notu görünür.
- Ayrıntı paneli satır altında açılır: durum, engel, süre, sorumlu, karar,
  bağımlılık, yazma kapsamı.

## 6. Kanıt ve sınırlar

Kanıt komutu (çevrimdışı, ESM, tarayıcı/Electron yok):

```
node tools/boardui-check.mjs
=== 207/207 geçti ===
```

Kapsam: satır modeli alanları, engel etiketleri (dependency/conflict/resource/
budget), bekleyen karar grubunun ilk sırada çizilmesi, satır `<button>` +
`aria-expanded`/`aria-controls`, görünür odak CSS'i, `Alt+B`/`Enter`/`Esc`
davranışı, 20 görev klavye simülasyonu, altı yürütücü olayının yalnız hedef
satırı değiştirmesi, EN sözlük anahtarları.

Dürüst sınırlar:

- **Onay alanı kalıcı değil:** `providers/team-board.js` görev şeması onay
  alanı taşımaz. Bekleyen karar, uyarlayıcının (D01 yürütücüsü / pano köprüsü)
  satıra `pendingDecision`, `awaitingApproval` veya `decision` alanlarından
  birini taşımasıyla görünür. Alan yoksa panel karar uydurmaz.
- **Olay iletimi sahibi dışarıda:** D01 yürütücüsü bugün renderer'a olay
  yayınlamıyor. `RemonaTeamPanel.event(ev)` sözleşmesi hazırdır; bağlama
  yürütücünün sahibindedir (bu iş D05 kapsamında değildir).
- **Süre yaklaşıktır:** `startedAt` yoksa `createdAt` başlangıç sayılır; terminal
  olmayan durumda `now` kullanılır. Başlamamış görevde süre `null`'dur.
- **Salt-okur:** Panelde onay/ret, claim, durdurma düğmesi YOKTUR. "Tek işi
  durdur" başka bir yüzeyin (yürütücü sahibi) işidir.
- **Periyodik tazeleme yoktur:** veri panel açılışında ve "Yenile"de okunur;
  canlılık yalnız iletilen yürütücü olaylarından gelir.
- **Bileşik metinler:** sayı/isim içeren etiketler ("kaynak bekliyor: bellek
  sınırı · değer 900") tek sözlük anahtarı değildir; parçalar çevrilir, tam
  cümle Türkçe kalabilir. Bu, statik i18n kapısının bilinen sınırıdır.
