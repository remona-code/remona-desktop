# Git paneli ve görev listesi — geliştirme notu (2026-10-17)

Bu not, `git` ve `todo` yüzeylerinde yapılan geliştirmenin **ne**, **neden** ve
**nasıl doğrulandığını** tek yerde tutar. Kullanıcı belgeleri (`README.md`,
`renderer/DESIGN.md`) ayrı yürütülür; buradaki sözleşmeler onların kaynağıdır.

Denetimler: `npm run check:git` (99 kontrol) · `npm run check:todo` (55 kontrol).

---

## 1. Git paneli — yeni yetenekler

Panel **komut üretmez** (değişmez kural): her şey `providers/git.js` içinden,
`git:*` IPC uçlarıyla geçer. Kabuk yok, dosya/dal argümanları `--` ayırıcısından
sonra gider, dal adı beyaz listeden geçer, kimlik parolası SORULMAZ
(`GIT_TERMINAL_PROMPT=0`).

### 1.1 Uzak depo eşitlemesi (fetch / pull / push)

Arayüz şimdiye kadar yalnız `↑N ↓M` rozetini gösteriyordu; eylem yoktu.

| Uç | Ne yapar | Notlar |
|---|---|---|
| `git:remoteInfo` | uzak depo listesi + varsayılan ad | `origin` varsa o, yoksa ilk uzak |
| `git:remoteAdd` | `git remote add <ad> <adres>` | adres **argv** öğesidir; `-` ile başlayan adres reddedilir |
| `git:fetch` | `git fetch --prune --no-tags <ad>` | çalışma ağacına DOKUNMAZ (test bunu ölçer) |
| `git:pull` | `git pull --ff-only` | habersiz birleştirme commit'i doğurmaz; hızlı-ileri alınamıyorsa dürüstçe durur |
| `git:push` | `git push` (uzak iz varsa) / `git push -u <ad> <dal>` | uzak iz yoksa dal uzağa BAĞLANIR; ayrık HEAD ve henüz-commit-yok reddedilir |

Ağ hataları sınıflandırılır (`netResult`): `auth` · `network` · `timeout` ·
`noupstream` · `behind`. Her biri kullanıcıya **çareyi** söyleyen tek satır
döndürür (ör. "panel parola SORMAZ; git kimlik yardımcısını kurun").
Zaman aşımı 60 sn, süre dolunca süreç öldürülür (istek asla asılı kalmaz).

Arayüz: dal satırının altında bir eşitleme satırı — `Yenile` · `Çek ↓N` ·
`Gönder ↑N` ve sağda uzak adı. **Uzak depo tanımlıysa** düğmeler, değilse
sahte düğme yerine "Uzak depo tanımlı değil" + "Uzak ekle…" çizilir.

### 1.2 Dal yaşam döngüsü (sil / yeniden adlandır)

`git:branchDelete` (`-d`; üzerinde bulunulan dal reddedilir → `current`;
birleştirilmemiş dal korunur → `unmerged`) ve `git:branchRename`
(`git branch -m`, var olan ad → `exists`).

Arayüz: dal satırındaki `⋯` (metin-only menü, cam yüzey). Silme **iki adımlıdır**:
`Dalı sil` → `Emin misin?` → (gerekirse) `Yine de sil (zorla)`.

### 1.3 Satır istatistiği (+N −M)

`git:stats` sahne ve çalışma ağacı için `git diff --numstat` okur. Panel her
satıra `+N −M` rozetini, alt çubuğa toplamı yazar. İkili dosyada sayı yerine
`ikili` yazılır (yanıltıcı "0 + 0 −" çizilmez).

### 1.4 Commit detayı ve amend

- Geçmiş satırına tıklama `git:show` çağırır: başlık (kısa sha · yazar · ne
  zaman · konu) + yama. Revizyon ifadesi DEĞİL, yalnız hex kimlik kabul edilir
  (`HEAD~1` reddedilir — seçenek sanılma riski yok).
- Commit kutusundaki **Son commit'i düzelt (amend)** anahtarı
  `git commit --amend` çağırır; yeni commit doğmaz (test commit sayısını ölçer).
  Amend tek atımdır: başarılı commit'ten sonra anahtar kendini kurar.

### 1.5 Hassas dosya kapısı (var olan politikanın genişletilmesi)

Tek dosya farkı zaten kapılıydı; **ağaç farkı** (`git diff` yolsuz) ve **commit
yaması** hassas bölümleri taşıyabiliyordu. `main.js → stripSensitivePatch`
yama bölümlerini `diff --git a/… b/…` başlığından ayırır, hassas olanın
gövdesini tek `--- hassas dosya — içerik arayüze taşınmaz` satırıyla değiştirir
(fark çiziminde "meta" satırı olarak görünür). Arayüz kaç bölümün gizlendiğini
yazar.

---

## 2. Görev listesi (todo) — yeni yetenekler

Sözleşme değişmedi: model `todo` aracına **her çağrıda tam listeyi** verir
(replace) ve liste sohbetin son todo çağrısından türetilir.

### 2.1 Kullanıcı işareti (bitir / geri al)

Panel artık salt okunur değil: madde işaretine tıklama maddeyi bitirir, ikinci
tıklama geri alır.

Kritik tasarım: işaret **metne bağlı bir katmandır** (`chat.todoEdit =
{ [madde metni]: durum }`) — işaret anındaki listenin DONMUŞ kopyası değildir.
Sonuçları:

- Yalnız kullanıcının **dokunduğu** madde sabitlenir; modelin öteki maddelerdeki
  güncellemeleri (yeni adım sürmeye başladı, madde eklendi/çıkarıldı) akmaya
  devam eder. *(İlk uygulama tüm listeyi donduruyordu; bu, gözden geçirmede
  bulunan bir regresyondu ve `check:todo` artık doğrudan sınıyor.)*
- Madde metni değişirse işaret kendiliğinden düşer: bayat "yapıldı" işareti
  yeni bir maddeye yapışmaz.
- İşaret modelin durumuna eşitse SAKLANMAZ (bayat katman birikmez).
- Etkin liste (`todoStateOf`) hem panele hem **sonraki koşuya** gider
  (`request.todos`): kullanıcının işareti ajana ulaşır.
- İşaret sohbetle birlikte kalıcıdır (`persist`), sohbet değişiminde korunur.

### 2.2 Kopyalama ve erişilebilirlik

- Başlık satırının sağında **kopyala** düğmesi: liste Markdown onay kutuları
  olarak panoya gider (`- [x] …`). Düğme başlığın DIŞINDADIR — `<button>`
  içine `<button>` geçersizdir.
- Katlanmış başlıkta ikinci satır **süren adımı** yazar (açıkken liste zaten
  görünür; aynı bilgi iki kez basılmaz).
- `aria-expanded` (başlık), `aria-live="polite"` + `aria-label` (sayaç),
  `aria-pressed` + `aria-label` (madde işareti), `ul[aria-label]`.
- DOM sözleşmesi korundu: satır kökü hâlâ `<li class="todo-item …">`,
  sayaç `.todo-count` `N/M` yazar, `.todo-head` katlar/açar.

---

## 3. Yan bulgu ve düzeltme

- **Çip menüleri** (`renderer/app.js` → `renderChat`): izin modu ve efor menüleri
  her akış karesinde koşulsuz kapatılıyordu; koşu sürerken açılan menü bir kare
  sonra yok oluyordu. Kapanış artık **görünüm bağlamı** değişimine bağlı
  (sohbet kimliği + mod).
- **`gitWrite` TDZ çökmesi**: yeni `git:remoteAdd` ucu, paylaşılan `gitWrite`
  sarmalayıcısının tanımından önce kaydedilmişti; `registerIpc` çöküyor ve
  pencere hiç açılmıyordu. Satır yazma grubuna taşındı; `check:git` artık bu
  SIRAYI da denetler ("tanımından önce kullanılmaz").

---

## 4. Doğrulama

- `check:git` — 99 kontrol: porcelain ayrıştırma, beyaz liste; gerçek git ile
  init→sahnele→commit→diff→geri al→dal; **yerel `--bare` uzak depo** ile
  remoteAdd→push(-u)→fetch(behind)→pull(ff) tam turu; numstat/stats; commit
  detayı; dal sil (current/unmerged/zorla), yeniden adlandırma; amend; IPC ucu
  sayısı, köprü tamlığı, TDZ sırası, hassas-yama kapısı.
- `check:todo` — 55 kontrol: durum normalizasyonu, aracın replace semantiği ve
  tavanları, takma adlar (items/content), hatırlatma metni/kadansı, araç
  kümesi/şeması; **panel mantığı gerçek koddan çıkarılıp çalıştırılır**
  (`parseTodoArgs`/`parseTodoOutput`/`todoDerived`/`applyTodoEdit`) — kullanıcı
  işaretinin madde-bazlı olduğu, metin değişince düştüğü ve donmuş liste
  olmadığı bu yolla ölçülür; DOM sözleşmesi ve `package.json` kapısı.
- `check:boot` — uygulama açılışı ve arayüz kabloları (TDZ düzeltmesinden sonra
  35/36; kalan senaryo CDP soğuk-açılış zamanlaması).
