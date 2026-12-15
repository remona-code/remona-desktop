# Alt ajanlar (subagents)

Bu belge, `subagents` aracının sözleşmesini anlatır: adı olan alt ajan tipleri,
ön plan (bloklayan) koşu ve oturum sürekliliği.

Alt ajan devri **varsayılan olarak kapalıdır**. Kullanıcı son mesajında açıkça
istemedikçe (`alt ajan kullan`, `paralel yap`, `delege et` …) ne görev notu
eklenir ne `subagents` aracı sunulur. Araç hiç sunulmadığı koşuda model çağırırsa
normal "bilinmeyen araç" hatası alır.

## İki koşu modu

| | Arka plan (**varsayılan**) | Ön plan (`background:false`) |
|---|---|---|
| Koşu nerede | Alt ajanlar masaüstünde ayrı sohbet olarak | Ana koşunun İÇİNDE (ana süreç) |
| Ana koşu | `subagents` çağrısında **biter** | **devam eder** |
| Rapor nasıl döner | Sentez turu (yeni tur, "Alt ajan raporu" notu) | Aynı turda **araç sonucu** |
| Kullanıcı görünürlüğü | Kart: canlı akış, tek tek durdurma, tam kayıt | Araç kartı + rapor çıktısı |
| Sonuçtan sonra devam | Yeni tur; o turda devir KİLİTLİ | Aynı turda sürdürülebilir |
| Kod | `renderer/subagents.js` | `providers/subagent-run.js` |

Seçim modelin: bağımsız işi kullanıcıya canlı göstermek için varsayılan;
raporu bekleyip **aynı koşuda** işe devam etmek gerektiğinde ön plan.

## Alt ajan tipleri (profiller)

Devredilen görev serbest metin değil, adı olan bir tipe bağlanabilir. Profil
`agent` alanıyla seçilir ve üç şey taşır:

* **ek yönerge** (gövde) — görev metninin başına eklenir,
* **izin tavanı** (`mode`: `plan` < `build` < `full`) — profilin yetkisi
  üstün modunu **asla aşamaz**; tavan yalnız daraltır,
* **model geçersiz kılması** (`model`) — ucuz/hızlı bir model, aynı sağlayıcının
  model listesinden doğrulanır; doğrulanamayan değer yok sayılır.

Yerleşik tipler: `general` (üstün iznini devralır), `explore` (salt-okur keşif,
tavan `plan`), `review` (bağımsız gözden geçirme, tavan `plan`).

Profil kökleri (öncelik sırası; aynı adda İLK gelen kazanır):

1. `<çalışma alanı>/.remona/agents` — proje profilleri,
2. `~/.remona/agents` — kullanıcı profilleri,
3. `<çalışma alanı>/.remona/plugins/<eklenti>/agents` — pazardan kurulan
   eklentiler.

Yerleşik `general`/`explore`/`review` adlarını YALNIZ çalışma alanı ve kullanıcı
profilleri ezebilir; bir pazar eklentisi aynı adı taşısa bile yerleşik korunur.
Pazar defterinde (`market.json`) pasif olan eklentinin ajanları da katalogdan düşer.

**Eklenti ajan uyumluluğu.** Eklenti ajanları `plugin.json` → `agents` alanıyla
gelir ve standart ajan dosyalarıyla aynı ön yüzü taşır:

- `readOnly: true` ya da tamamen salt-okur bir `tools` listesi (`Read`, `Grep`,
  `WebFetch`, `Bash` …) izin tavanını `plan`a indirir. `readOnly`, açık bir
  `mode` değerini de ezer: tavan yalnız daralır, asla genişlemez.
- `tools` listesi artık **gerçek araç süzgecidir**: kısa adlar (`Read`,
  `Write`, `Edit`, `Bash`, `Grep`, `WebFetch` …) reMona adlarına çevrilir ve
  alt ajan koşusunda yalnız bu araçlar (+ `finish`, `question`) sunulur.
  Tanınmayan ad düşer; liste boş kalırsa süzgeç uygulanmaz.
  `Write`/`Edit`/`Computer` gibi eyleyen bir araç varsa profil tavanı üstün
  modunu devralır; tamamen salt-okur liste tavanı `plan`a indirir.
- `enabled: false` profili çalışma zamanı kataloğundan düşürür (yönetim
  listesinde görünür ve anahtarı kapatılabilir).
- `injectAgentsMd: false` alt ajan koşusunda kök/iç içe AGENTS.md talimatlarını
  isteme koymaz.
- `color` (blue/cyan/green/orange/pink/purple/red/yellow) yönetim satırındaki
  avatar noktasıdır.
- `model` alanı çalışma anında sağlayıcının model listesinde doğrulanır;
  doğrulanamayan kimlik yok sayılır ve katalogda gösterilmez. reMona kimliği
  `sağlayıcı::model` biçimindedir; doğrulama model listesindeki HAM kimlikle yapılır.
- Yerleşik/eklenti profillerinde `model` dosyaya yazılmaz; yönetim ekranı
  `agents.json` içindeki `models` haritasına geçersiz kılma yazar (çalışma
  alanı ayarı kullanıcı ayarını ezer).

Örnek: bir `visual-judge` ajanı `tools: [Read, Bash]` taşır → reMona'da
`plan` tavanıyla yüklenir ve yalnız `read_file` + `bash` sunulur; ana ajan onu
`subagents` görevinde `agent:"visual-judge"` ile çağırır.

## Ayarlar → Alt ajanlar

| Alan | Davranış |
|---|---|
| Kapsam sekmeleri | **Kullanıcı** (`~/.remona/agents`) / **Çalışma alanı** (`<ws>/.remona/agents`) |
| Kurulu grubu + Yeni | Liste, arama, oluştur/düzenle/sil |
| Eklenti grupları | Pazar paketleri; yalnız model geçersiz kılması |
| Yerleşik alt ajanlar | `general`/`explore`/`review`; yalnız model geçersiz kılması |
| Aç/kapat anahtarı | Kullanıcı/çalışma alanı dosyalarında (`enabled:`) |
| Form: ad/açıklama/renk/model | Aynı alanlar (ad 3–50 `[a-z0-9-]`) |
| Form: izin verilen araçlar | Tümü / özel araç listesi (gerçek süzgeç) |
| Form: sistem istemi | Markdown gövdesi |
| Form: AGENTS.md ekle | `injectAgentsMd` |

Dosya yazımı ve ad/kapsam doğrulaması ana süreçtedir
(`providers/subagent-admin.js`, `subagentsAdmin` IPC). Arayüz yalnız
`window.remona.subagentsAdmin(action, workspace, payload)` çağırır; yol
hesaplamaz. Preload yüzeyi tavanı için altı ayrı metot değil **tek kanal +
`action`** kullanılır (list/create/update/remove/setEnabled/setModel).

Kendi tipinizi `<çalışma alanı>/.remona/agents/<ad>.md` (ya da
`~/.remona/agents/<ad>.md`) dosyasıyla tanımlarsınız. Biçim beceri paketleriyle
(`SKILL.md`) aynıdır:

```markdown
---
name: kesif
description: Salt-okur keşif ajanı
mode: plan
model: saglayici::remona-fast
color: cyan
enabled: true
injectAgentsMd: true
tools: [Read, Grep, Glob]
hidden: true
---
Yalnız oku ve araştır. Hiçbir dosyayı değiştirme.
Bulguları yol:satır referanslarıyla ver.
```

* `hidden: true` — araç açıklamasındaki katalogda **listelenmez**, yalnız adıyla
  çağrılabilir.
* `enabled: false` — çalışma zamanı kataloğundan düşer; yönetim ekranında
  kapalı rozetiyle görünür ve yeniden açılabilir.
* `tools` — kısa adlarla yazılabilir; yürütücüde reMona adlarına çevrilir ve
  yalnız o küme sunulur.
* Ad çakışırsa **çalışma alanı profili yerleşiği ezer** (kullanıcı kararı).
* Bilinmeyen `mode` değeri yok sayılır (izin genişlemez), bozuk/boş dosya
  atlanır — bozuk bir dosya koşuyu bozmaz.
* Serbest alan yok: profilin model/izin kazanması mümkün değil, yalnız
  daraltabilir.

Katalog, `subagents` aracının açıklamasına eklenir (`providers/subagent-catalog.js`
→ `catalogText`), böylece model tipleri kendi görüş alanında görür.

## Oturum sürekliliği (`session`)

Ön plan koşusunda her alt ajanın raporu bir zarfla döner:

```
<subagent id="s1" agent="explore" state="completed" title="tarama">
…alt ajanın nihai metni…
</subagent>
```

Aynı koşuda tekrar çağırırken `session: "s1"` verilirse **yeni bir oturum
açılmaz**: önceki görev metni + son rapor çocuğa bağlam olarak geri verilir ve
kimlik korunur. Yeni oturumlar TEMİZ bağlamla başlar (ana sohbetin geçmişi
taşınmaz) — devrederken gerekli bütün bağlamı görev metninde verin.

Arka plan modunda sürdürme, aynı kimlikle var olan alt ajan **sohbetini**
yeniden kullanır (kart "sürdürme" çipiyle işaretlenir); ancak sentez turunda
devir kilitli olduğu için pratikte sürdürme ön plan modunun yeteneğidir.

## Derinlik tavanı ve izin kuralları

* `providers/subagent-run.js` → `SUBAGENT_DEPTH_LIMIT = 1`: alt ajan kendi alt
  ajanını doğuramaz (`allow_subagents` çocuğa hiç sunulmaz;
  `request.subagent_depth_limit` ile artırılabilir).
* Çocuk izni, profil tavanı ve üstün modu ile iki kez kırpılır (ana süreçte
  `normalizeSubagentTasks`, renderer'da `clampMode` — son savunma).
* Ön plan çocuğu ana koşunun **bütçesini devralmaz** (`budget_usd: 0`): harcama
  tek yerde sayılır, çift sayım olmaz. Çocuğun token/USD kullanımı ana koşunun
  muhasebesine işlenir.
* Ön plan çocuğu koordinasyon defterine (collab) **yazmaz**: çocuk ana ajanın
  işinin parçasıdır, ana ajanın tuttuğu yolu yazabilmelidir.
* Çocuğun değiştirdiği dosyalar ana koşunun `files_changed` listesine karışmaz;
  raporda ve (varsa) çocuğun `snapshot` kimliğinde görünür.

## Çalışma alanı yalıtımı (`workspace: "worktree"`)

Arka plan modunda bir görev `workspace:"worktree"` isterse alt ajan ana çalışma
ağacında değil, `<depo>/.remona/worktrees/sa-<sohbet-kimliği>` altındaki ayrı
bir Git çalışma ağacında ve `remona/sa-<sohbet-kimliği>` dalında koşar.

**Kural: yalıtım sağlanamıyorsa alt ajan BAŞLATILMAZ.** Eksik köprü
(`gitWorktreeCreate` yok), fırlatan köprü, oluşturma hatası, doğrulama hatası
ve kayıtlı ağacı kaybolmuş sürdürülen oturum aynı kapıdan geçer: sohbetin
çalışma alanı ERİŞİLEMEZ bir yola kilitlenir (`workspace:''` yetmez —
`resolveWorkspace` boş alanı genel varsayılana düşürürdü; ana süreçteki
`Sandbox` var olmayan yolu reddeder), alt ajan kaydı ve kartı `error` durumuna
geçer, kart insan okunur Türkçe mesajı ve makine okunur `kod:` satırını çizer.
Varsayılan `inherit` yolu değişmez.

| Kod | Anlam |
|---|---|
| `no-ipc` | IPC köprüsü (`window.remona.gitWorktreeCreate`) yok |
| `ipc-error` | Köprü çağrısı fırlattı |
| `unrelated` | Hedef dizin bu deponun `git worktree list` kaydında yok |
| `wrongbranch` | Ağaç beklenen dalda değil (ya da ayrık HEAD) |
| `stale` | Kayıt var, dizin yok (bayat/prunable) — sürdürmede yeniden açılmaz |
| `exists` | Dal/worktree adı zaten kullanımda (`git worktree add` düştü) |
| `badbase` | Geçersiz başlangıç sürümü (`opts.base`) |
| `verify-failed` | Köprünün döndürdüğü yol/dal beklenenle uyuşmuyor |

Sağlayıcı katmanı (`providers/git.js` → `worktreeCreate`) VAR OLAN hedefi
yalnız `git worktree list --porcelain` kaydı **ve** worktree'nin kendi
`HEAD`/dalı doğrulanınca `ok:true, already:true` sayar. Doğrulanamayan hedef
`ok:false` + yukarıdaki koddur; hiçbir durumda dizin silinmez, taşınmaz,
`prune`/`repair` edilmez — kullanıcının commit edilmemiş işi orada olabilir.
Başarısız oluşturma denemesinin kendi açtığı BOŞ üst klasörler geri alınır.

Ön plan (`background:false`) koşusunda worktree yalıtımı henüz uygulanmıyor:
istek sessizce yok sayılmaz, görev `state="error"` zarfıyla raporlanır ve çocuk
koşusu hiç açılmaz (ana dizine yazma yok). Yalıtım gerekiyorsa arka plan modu
kullanılmalıdır.

**Ana süreç doğrulaması (B05).** Renderer'ın gönderdiği çalışma alanı artık ana
süreçte de denetlenir: çocuk koşu, üstün çalışma alanıyla birebir eşleşmeli ya
da üst deponun, beklenen daldaki kayıtlı bir worktree'si olmalıdır; ilgisiz
dizin/yanlış dal/bayat kayıt `workspace_mismatch` ile reddedilir ve hiçbir model
çağrısı yapılmaz. Kural ve gerekçe kodları:
[`docs/CALISMA-ALANI-SAHIPLIGI.md`](CALISMA-ALANI-SAHIPLIGI.md).

## Denetim

`npm run check:subagent` (`tools/subagent-check.mjs`): katalog birimleri (ön yüz,
ezme, `hidden`, izin tavanının genişlememesi), eklenti/seed ajan keşfi
(`readOnly`/`tools` → `plan`, pasif eklenti süzgeci, yerleşiğin gölgelenmemesi,
katalog kırpma/kaynak etiketi), **yönetim katmanı** (kapsam listesi, oluştur/
güncelle/sil, `enabled` süzgeci, model geçersiz kılması, araç süzgeci + AGENTS.md
alanlarının göreve taşınması) + sahte uçlu uçtan uca koşular (ön plan devri,
rapor zarfı, sürdürme, tanınmayan tip, model geçersiz kılması, arka plan
varsayılanının değişmemesi, derinlik tavanı, ön planda worktree isteğinin
fail-closed reddi).

`npm run check:worktreeiso` (`tools/worktreeiso-check.mjs`): yalıtım
senaryolarını GERÇEK geçici git depolarında koşar — worktree add hatası
(dal zaten var / geçersiz taban), eksik/fırlatan köprü, hedef yolda ilgisiz
dizin / yanlış dal / bayat kayıt, kayıtlı ağacı kaybolmuş sürdürülen oturum ve
başarılı oluşturma. Her senaryo önce/sonra SNAPSHOT alır: dosya listesi +
SHA-256 özetleri + `git status --porcelain`; önceden var olan commit edilmemiş
kullanıcı düzenlemesi ve izlenmeyen dosya korunur, ana ağaca sıfır yazma
gözlenir. `tools/git-check.mjs` ayrıca `worktreeCreate` doğrulama kodlarını
(`already`, `unrelated`, `wrongbranch`, `stale`, `exists`, `badbase`) sınar.
