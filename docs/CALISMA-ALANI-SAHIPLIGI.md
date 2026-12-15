# Çalışma alanı sahipliği (B05)

Bu belge, bir koşunun iddia ettiği çalışma alanının gerçekten o göreve ait
olduğunu ana süreçte kanıtlayan B05 kuralını açıklar. Plan satırı
(REMONA-PLAN.md §11 B): **"Var olan dizinde kök, dal ve görev eşleşir. İlgisiz
dizin reddedilir ve kaydedilmemiş kullanıcı işi korunur."**

## Neden gerekli

A04 alt ajan yalıtımını fail-closed yaptı ve `providers/git.js →
worktreeCreate` var olan hedefi kayıt + dal doğrulamasıyla kabul etti. Açık
kalan delik: geçit (gateway) `body.workspace` alanına güveniyordu. Bayat ya da
kötü niyetli bir renderer bir çocuk koşuyu ilgisiz bir dizine veya yanlış
dala yönlendirebiliyordu. B05 bu doğrulamayı **ana sürece** taşır: defter
(ledger) açılmadan ve ajan hiç çağrılmadan önce iddia kanıtlanır.

## Sözleşme

Modül: `providers/workspace-claim.js` (harici paket yok; yalnız Node
yerleşikleri fs/path, git yardımcıları enjekte edilir).

```
verify({ workspace, runId, rootRunId, parentRunId,
         parentWorkspace, expectedBranch }, deps)
  → { ok, reason, message, root, branch, worktreePath, realpath,
      parentWorkspace, repo, inherited, worktree }
```

- `repo`: git deposu değilse `null` (kök koşuda depo şartı yoktur).
- `root`: doğrulanan depo kökü (depo yoksa gerçek yol).
- `branch`: canlı HEAD dalı; ayrık HEAD'de boş.
- `worktreePath`: kayıtlı çalışma ağacı yolu (mirasta boş).
- Rette `ok:false` ve aşağıdaki `reason` kodlarından biri döner.

### Kök koşu (`parent_run_id` yok)

`root_run_id` taşımak koşuyu çocuk YAPMAZ: kök koşu kendi kök kimliğini
bildirebilir. Kök kurallar şunlardır:

1. Çalışma alanı belirtilmiş, var olan ve **dizin** olmalı.
2. Gerçek yol (`realpath`) çözülür. Yol başka ağaca işaret eden bir sembolik
   bağlantıysa denetimler **hedef** üzerinde yapılır.
3. Git deposu olmak zorunlu değildir: depo yoksa depo denetimleri atlanır ve
   `repo: null` raporlanır. Depo varsa dal okunur.
4. `expectedBranch` yalnız açıkça verilmişse uygulanır: kök koşu kullanıcının
   mevcut dalında koşar, `remona/sa-*` beklenmez.

### Çocuk koşu (`parent_run_id` var)

Üst çalışma alanı kaynakları (sırayla):

1. İstekteki `parent_workspace` alanı (geçidin kabul ettiği B05 alanı).
2. Alan yoksa **defter yedeği**: `parent_run_id`nin kalıcı koşu defteri
   aranır (`providers/run-events.js → findRun`). Aday kökler: iddia edilen
   çalışma alanı, onun depo kökü ve ortak `.git` dizininden çıkan ANA ağaç.
   Bulunan kök üst çalışma alanı sayılır.
3. İkisi de yoksa doğrulama yapılamaz → fail-closed `parent_mismatch`.

Üst alan bulunduktan sonra iddia şu iki biçimden BİRİ olmalıdır:

- **(a) Miras:** iddia, üstün çalışma alanının gerçek yoluyla AYNI (üstün
  alanına işaret eden sembolik bağ da mirastır). Dal denetlenmez: çocuk üstün
  bulunduğu dalda koşar.
- **(b) Ayrı çalışma ağacı:** iddia, üst deponun `git worktree list
  --porcelain` kaydında bulunan bir çalışma ağacı olmalı; dizin gerçekten
  durmalı; kayıt `prunable` olmamalı; ayrık HEAD olmamalı; kayıttaki dal ile
  canlı HEAD aynı olmalı.

Ek katmanlar:

- **Ana çalışma ağacı çocuğa verilmez.** Üst deponun kökü (`.git` ortak
  dizininden çıkan ana ağaç) iddia edilirse `unrelated_dir` döner. Ana ağaç
  kullanıcının kontrolüdür; çocuk oraya yazarsa ana dizin kirlenir.
- **Beklenen dal** şu sırayla türetilir:
  1. Açık `expected_branch` alanı,
  2. koşu kimliği A04 slug biçimini taşıyorsa `remona/sa-<id>` (`sa-<id>`,
     `remona/sa-<id>`, `…:sub1@sa-<id>`),
  3. kayıtlı yol `…/.remona/worktrees/sa-<id>` yerleşimindeyse
     `remona/sa-<id>`.
  Üçü de yoksa dal EŞLEŞTİRİLMEZ (kayıt + canlı HEAD denetimi yeterlidir):
  opak bir koşu kimliğinden uydurma dal adı üretilmez. Bu durumda görev–dal
  bağı için `expected_branch` gönderilmesi önerilir.

## Ret kodları

| Kod | Anlam | Geçit HTTP |
|---|---|---|
| `not_exists` | Çalışma alanı yok / gerçek yolu çözülemedi | 400 |
| `not_dir` | Yol var ama dizin değil | 400 |
| `outside_allowed` | Gerçek yol, verilen izinli köklerin dışında | 403 |
| `not_a_repo` | Üst alan git deposu değil ya da worktree listesi okunamadı | 400 |
| `unrelated_dir` | Dizin üst deponun worktree kaydında yok; başka deponun ağacı; ana ağaç | 403 |
| `wrong_branch` | Yanlış dal, ayrık HEAD veya kayıt/canlı HEAD tutarsızlığı | 403 |
| `stale_worktree` | Kayıt var, dizin yok (`prunable`/bayat) | 403 |
| `parent_mismatch` | Üst çalışma alanı doğrulanamadı (ne istekte ne defterde) | 403 |

`outside_allowed` şu an geçit tarafından beslenmez (geçitte güvenilir izinli
kök listesi yoktur); modül gelecekteki ayar/politika için listeyi destekler ve
testte sembolik bağ kaçışıyla sınanır.

## Geçit bağlantısı

`providers/gateway.js → runLocalAgentRequest` akışı:

1. Gövde okunur ve ayrıştırılır.
2. **B05 doğrulaması** çalışır (`verifyClaimForRun`). Kimlik alanı yoksa
   (kimliksiz kök koşu) doğrulama HİÇ çalışmaz; mevcut davranış ve gecikme
   aynı kalır.
3. Ret: SSE başlığı **yazılmaz**; `400`/`403` + JSON döner:
   `{ error: { message, code: "workspace_mismatch", reason } }`.
   Bu noktada defter açılmamıştır ve model çağrısı SIFIRDIR
   (`tools/gateway-check.mjs` uçtan uca bunu ölçer).
4. Kabul: SSE başlığı yazılır, yoklama başlar, defter açılır, ajan çağrılır.

Kabul edilen gövde alanları (B05 ekleri): `parent_workspace`,
`expected_branch`. `body.task_id` **tek başına güvenilmez**; sahiplik üst
çalışma alanı + worktree kaydı + dal ile kanıtlanır.

## Salt okuma garantisi

Doğrulama yalnız şunları kullanır:

- fs: `existsSync`, `statSync`, `realpathSync` (okuma),
- git: `--no-optional-locks rev-parse --show-toplevel/--abbrev-ref HEAD/
  --git-common-dir`, `--no-optional-locks worktree list --porcelain`.

Hiçbir dosya/dizin oluşturulmaz, silinmez, taşınmaz; `prune`/`repair`
çağrılmaz; çalışma alanına yazılmaz. `tools/workspaceclaim-check.mjs` her
senaryodan önce/sonra ana ağacın dosya listesi + SHA-256 fotoğrafını ve
`git status --porcelain` çıktısını karşılaştırır; önceden var olan commit
edilmemiş kullanıcı düzenlemesi bayt aynı kalır.

## Sınırlar ve açık sorular

- **Kalıcı üst kaydı yok.** Geçit, üst koşunun çalışma alanını kendi
  belleğinde tutmaz. Birincil kaynak renderer'ın gönderdiği
  `parent_workspace`tir; defter yedeği yalnız alan yokken devreye girer.
  Renderer tamamen ele geçirilmişse hem `workspace` hem `parent_workspace`
  yalan söyleyebilir. Kalıcı üst kaydı (B01 defterinin zorunlu üst satırı)
  eklendiğinde `parent_workspace` bununla çapraz doğrulanmalıdır.
- **Defter yedeği sınırlıdır.** Üst koşu ledger'ı `prune` edilmişse, defter
  kapalıysa veya üst başka bir linked worktree'de koştuysa yedek kaydı
  bulamaz; bu durumda renderer `parent_workspace` göndermelidir. Aksi hâlde
  fail-closed `parent_mismatch` döner.
- **Dal türetme opak kimlikte yoktur.** Koşu kimliği `sa-<id>` taşımıyorsa ve
  yol A04 yerleşiminde değilse dal eşleştirilmez. Görev–dal bağını zorunlu
  kılmak isteyen çağıran `expected_branch` göndermelidir.
- **İzinli kök listesi** (`outside_allowed`) geçitte henüz beslenmiyor;
  kullanıcı ayarı/politikası eklendiğinde `allowedRoots` bağlanmalıdır.
- Doğrulama sembolik bağları `realpath` ile çözer; Windows'ta junction'lar da
  aynı yoldan geçer.
- Doğrulama ANLIK bir kontroldür. Aynı süreçte hemen ardından ajan aynı yolu
  çözer; yerel dosya sistemini yarıştıran bir saldırgan (TOCTOU) bu belgenin
  kapsamı dışındadır — kalıcı çözüm, çalıştırma sırasında yol kimliğini
  (inode/dosya tanıtıcısı) sabitlemektir.

## Denetim

- `node tools/workspaceclaim-check.mjs` — allow/reject matrisi (gerçek geçici
  depolar + worktree'ler), kullanıcı işi fotoğrafı ve geçit kaynak sözleşmesi.
- `node tools/gateway-check.mjs` — jetonlu uçtan uca ret: `403` +
  `workspace_mismatch`/`unrelated_dir`, model çağrısı yok, `.remona` yazısı yok.
- `node tools/worktreeiso-check.mjs` — A04 oluşturma/doğrulama yolu değişmedi.
