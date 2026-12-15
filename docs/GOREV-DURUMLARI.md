# Görev durumları (A08)

Bu belge, `shared/task-state.js` içindeki **saf görev yaşam döngüsü durum
makinesini** tanımlar. Modül henüz çalışan ajana/komuta **bağlanmadı**; bağlama
B01'in işidir. Amaç, masaüstü, komut satırı ve arka planın aynı görev kaydını
okuması ve "iptal / kopma / yeniden başlatma" gibi farklı görünen yolların aynı
son duruma inmesidir.

Yerleşim `shared/`: ana süreç `require('./shared/task-state')`, komut
`require('../shared/task-state')`, renderer `<script src="../shared/task-state.js">`
ile aynı dosyayı yükler (UMD kalıbı; `providers/run-events.js` ve
`shared/i18n.js` ile aynı). Dosya sistemi, ağ, Electron ve saat kullanılmaz;
aynı olay dizisi her zaman aynı durumu üretir.

## 1. Durumlar

| Durum | Anlamı |
|---|---|
| `draft` | Görev açıldı, plan henüz onaya sunulmadı. |
| `awaiting_plan_approval` | Plan onay bekliyor. |
| `ready` | Plan onaylandı; çalıştırma başlatılabilir. |
| `blocked` | İş bekliyor; gerekçe `permission` \| `resource` \| `budget` \| `unknown_outcome`. |
| `running` | Bir deneme çalışıyor. |
| `verifying` | Kanıt/test toplanıyor. |
| `in_review` | İnsan/otomatik inceleme. |
| `accepted` | Kabul edildi. **Başarı yalnız kanıt kapısı da geçerse.** |
| `cancelled` | İptal edildi (başarı değil). |
| `failed` | Başarısız (başarı değil). |
| `partial` | Kısmi sonuç (başarı değil). |

`blocked` terminal değildir: `unblocked` ile bırakıldığı faza döner.

## 2. Geçişler (durum → izin verilen olaylar → sonraki durum)

| Durum | İzin verilen olaylar | Sonraki durum |
|---|---|---|
| `draft` | `task_created`, `criterion_added`, `cost_recorded` | `draft` |
| `draft` | `plan_submitted` | `awaiting_plan_approval` |
| `draft` | `cancelled` | `cancelled` |
| `awaiting_plan_approval` | `plan_approved` | `ready` |
| `awaiting_plan_approval` | `plan_rejected` | `draft` |
| `awaiting_plan_approval` | `criterion_added`, `cost_recorded` | aynı |
| `awaiting_plan_approval` | `cancelled` | `cancelled` |
| `ready` | `attempt_started` | `running` (deneme 1) |
| `ready` | `scope_changed`, `criterion_added`, `cost_recorded`, `disconnect`, `reconnect` | `ready` |
| `ready` | `blocked` | `blocked` (gerekçe izin/kaynak/bütçe) |
| `ready` | `cancelled` | `cancelled` |
| `running` | `step_completed`, `criterion_added`, `evidence_recorded`, `scope_changed`, `effect_dispatched`, `effect_confirmed`, `effect_not_applied`, `reconnect`, `cost_recorded` | `running` |
| `running` | `attempt_started` (yeni `attemptId`) | `running` (önceki deneme `abandoned` olarak korunur) |
| `running` | `verify_started` | `verifying` |
| `running` | `blocked` | `blocked` |
| `running` | `disconnect` + uçuşta dış etki | `blocked` (`unknown_outcome`) |
| `running` | `disconnect` (uçuşta etki yok) | `running` |
| `running` | `cancelled` / `failed` / `partial` | `cancelled` / `failed` / `partial` |
| `verifying` | `evidence_recorded`, `criterion_added`, `scope_changed`, `disconnect`, `reconnect`, `cost_recorded` | `verifying` |
| `verifying` | `review_requested` | `in_review` |
| `verifying` | `attempt_started`, `blocked`, `cancelled`, `failed`, `partial` | `running`, `blocked`, terminal |
| `in_review` | `criterion_added`, `effect_dispatched`, `disconnect`, `reconnect`, `cost_recorded` | `in_review` |
| `in_review` | `accepted` (kanıt kapısı geçerse) | `accepted` |
| `in_review` | `review_rejected` | `running` |
| `in_review` | `scope_changed` | `verifying` (kanıt geçersizleşti) |
| `in_review` | `attempt_started`, `blocked`, `cancelled`, `failed`, `partial` | `running`, `blocked`, terminal |
| `blocked` | `effect_confirmed`, `effect_not_applied`, `reconnect`, `disconnect`, `cost_recorded` | `blocked` |
| `blocked` | `unblocked` (belirsiz etki yoksa) | `blocked.from` |
| `blocked` | `cancelled` / `failed` / `partial` | terminal |
| `accepted` | `scope_changed` | `verifying` (yeniden doğrulama) |
| `accepted` | `cost_recorded`, `effect_confirmed`, `effect_not_applied` | `accepted` |
| `cancelled` | `cost_recorded`, `effect_confirmed`, `effect_not_applied` | `cancelled` |
| `failed` | `attempt_started` | `running` (yeni deneme) |
| `failed` | `cost_recorded`, `effect_confirmed`, `effect_not_applied` | `failed` |
| `partial` | `attempt_started` | `running` (yeni deneme) |
| `partial` | `cost_recorded`, `effect_confirmed`, `effect_not_applied` | `partial` |

`effect_confirmed` / `effect_not_applied` her durumda kabul edilir (kayıtlı bir
etki varsa); tabloda yalnız raporlama için anlamlı olduğu yerlerde ayrıca
yazıldı. Bu iki olay terminal durumlarda da kabul edilir: iş bittikten sonra
gelen uzlaşma, raporlama için kayda geçer.

## 3. Olay zarfı

Her olay şu alanları taşır (`schemaVersion` şimdilik 1):

| Alan | Kural |
|---|---|
| `eventId` | Tekil, boş olamaz. Aynı kimlik ikinci kez **etki üretmez**. |
| `runId` | Koşu kimliği. `seq` sayacı bu kimlik başına işler. |
| `seq` | 1'den başlar, boşluksuz artar. Boşluk/eski değer reddedilir. |
| `kind` | Aşağıdaki türlerden biri. |
| `occurredAt` | Sayı veya ISO metni. **Sıralama için kullanılmaz.** |
| `schemaVersion` | 1 (ileri sürüm reddedilir). |
| `payload` | Türe özgü alanlar. Sıralama için `payload.attempt` (plan olaylarında 0). |

Türlere özgü zorunlu alanlar:

| Tür | Payload |
|---|---|
| `task_created` | `taskId` (zorunlu), `rootRunId`, `workspaceId`, `baseRevision` |
| `attempt_started` | `attempt` (sıradaki numara), `attemptId` (tekil), `reason` |
| `step_completed` | `stepId`, `index` (deneme içinde 1,2,3…) |
| `criterion_added` | `criterionId`, `required`, `testRef`, `reviewer`, `version` |
| `evidence_recorded` | `criterionId`, `result`, `testsRun`, `skipped`, `parseable`, `criterionVersion`, `sourceHash`, `patchHash`, `environmentHash`, `testHash`, `artifactRef` |
| `scope_changed` | En az bir `*Hash` alanı |
| `effect_dispatched` | `effectId`, `actionId` (ikisi de tek kullanımlık), `kind` |
| `effect_confirmed` / `effect_not_applied` | `effectId`; `not_applied` ayrıca `reason` |
| `blocked` | `kind`: `permission` \| `resource` \| `budget` \| `unknown_outcome` |
| `cancelled` / `failed` / `partial` | `reason` (isteğe bağlı) |
| `cost_recorded` | `attempt`, `usd`, `tokens`, `requestId` (varsa tekil) |
| Diğerleri | `attempt` dışında zorunlu alan yok |

## 4. Idempotency ve sıra

1. **Aynı `eventId`** ikinci kez gelirse `applyEvent` `{applied:false,
   duplicate:true}` döner ve durum **değişmez**. Gövde farklı olsa bile ilk
   kayıt kazanır.
2. **Aynı `seq`** farklı bir olayla gelirse (olay zaten işlenmişse) `stale_seq`;
   `seq > son+1` ise `gap` reddi. Reddedilen olay `lastSeqByRun` değerini
   **ilerletmez** ve durumu kirletmez (`reduce` aynı nesneyi döndürür).
3. **Deneme sırası**: `attempt_started` yalnız `state.attempt + 1` ile ve daha
   önce kullanılmamış bir `attemptId` ile kabul edilir. Eski denemeden gelen
   yaşam döngüsü olayı `stale_attempt` ile reddedilir; **maliyet** satırı
   istisnadır (gecikmeli fatura önceki denemenin kaydına yazılır).
4. **Yeniden oynatma** `applyAll(events)` ile yapılır: olaylar
   `(payload.attempt, seq)` sırasına dizilir, tekrarlar ayıklanır. Ham `reduce`
   karışık teslimde reddeder; kurtarma yolu `applyAll`/`replay`'dir.
5. **Defter boşluğu:** bugünkü `providers/run-events.js` geçici tiplerin
   (`tool_call_delta`, `usage`…) `seq`ini tüketir ama satırı diske yazmaz. Bu
   yüzden defterden yaşam döngüsü olayı okuyan bağdaştırıcı (B01) boşluk
   görür. Varsayılan kural katıdır (`gap` reddi); bağdaştırıcı
   `{ allowSeqGaps: true }` ile YALNIZ boşluğu hoş görür. Eski/tekrar `seq`
   yine reddedilir. Alternatif: B01 yaşam döngüsü olaylarını kendi kesintisiz
   `seq` uzayına yazsın.
6. **Alan eşlemesi:** bugünkü defter satırı `type`/`at`/`v` kullanır; yeni zarf
   `kind`/`occurredAt`/`schemaVersion` kullanır. B01 bağdaştırıcısı bu üç alanı
   eşlemeli, geçici tipleri süzmeli ve `payload.attempt`ı açıkça yazmalıdır.

## 5. Sonuç projeksiyonu

`outcome(state)` → `success` | `failure` | `cancelled` | `partial` | `unknown`.

| Durum | Sonuç |
|---|---|
| `cancelled` | `cancelled` |
| `failed` | `failure` |
| `partial` | `partial` |
| `accepted` + tüm zorunlu ölçütler geçerli + belirsiz etki yok + en az bir zorunlu ölçüt | `success` |
| `accepted` ama kapı düşük | `unknown` |
| Diğer bütün durumlar (`draft`…`in_review`, `blocked`) | `unknown` |

**Kanıt geçerliliği** (`criterionSatisfied`): `result === 'passed'`,
`testsRun > 0`, `skipped !== true`, `parseable === true`, ölçüt sürümü ile
kanıt sürümü eşit; güncel `sourceHash/patchHash/environmentHash/testHash`
değerlerinden **dolu olanlar** kanıttakiyle aynı. Bunlardan biri düşerse kanıt
geçersizdir. (Kapsam henüz bağlanmadıysa hash alanları boştur; C02 bu alanları
zorunlu kılacak.)

- Sıfır test, atlanan komut veya ayrıştırılamayan sonuç **asla** `success`
  üretmez; `accepted` olayı `criteria_unmet` ile reddedilir.
- Zorunlu ölçüt tanımlı değilse `accepted` `criteria_missing` ile reddedilir
  (kanıt zinciri olmayan görev otomatik başarı sayılmaz).
- Kapsam (`scope_changed`) değişince eski kanıt geçersizleşir; `accepted` veya
  `in_review` durumu `verifying`e döner.

## 6. Dış etki kuralı

- `effect_dispatched` bir etkiyi `pending` yapar. Aynı `effectId` veya aynı
  `actionId` ikinci kez kullanılamaz (`duplicate_effect` / `action_reused`) —
  "bir onay iki dış etki üretti" hatasının kapısı.
- `disconnect` sırasında `pending` etkiler `unknown` olur ve görev
  `blocked/unknown_outcome` durur. `reconnect` bunu **çözmez**.
- `unblocked`, `verify_started`, `review_requested`, `accepted` ve yeni
  `attempt_started`, belirsiz etki varken `effect_unreconciled` ile reddedilir.
- Devam/tekrar için açık `effect_confirmed` (uygulandı) veya
  `effect_not_applied` (uygulanmadı) gerekir. Otomatik yeniden oynatma yoktur;
  `not_applied` sonrası tekrar **yeni `attemptId`** ile başlar.
- `disconnect` sırasında uçuşta etki yoksa görev durmaz; yalnız
  `disconnected=true` işaretlenir (kesinti, iptal değildir).
- İptal, belirsiz etkiyi **silmez**: `outcome` `cancelled` döner ama etkinin
  akıbeti `effectReport(state).unknown` içinde kalır; B07 bunu kullanıcıya
  ayrıca raporlamalıdır.

## 7. Bugünkü çalışma zamanı sinyalleri → yeni durumlar

Bugünkü kod **değiştirilmedi**; aşağıdaki eşleme B01/B07 için bulgudur.

| Bugünkü sinyal | Kaynak | Yeni durum | Bugünkü sınıflandırma | Doğru sonuç |
|---|---|---|---|---|
| `done.reason='finished'` | `providers/agent.js:8482,9151` | `in_review` (kanıt yoksa) → `accepted` yalnız ölçüt+kanıtla | CLI 0; renderer `okEnd` listesinde `finished` **yok** (`app.js:7588`) | `unknown` (kanıt gelene kadar) |
| `done.reason='subagents'` | `agent.js:9167` | `in_review` (devir) | CLI 0 | `unknown` |
| `done.reason='max_steps'` | `agent.js:9193,9196` | `partial` | CLI 0 (başarı!) | `partial` |
| `done.reason='budget'` + `error.budget_stop` | `agent.js:8272-8273` | `blocked/budget` | CLI 0 (başarı!) | `unknown` |
| `done.reason='blocked'` (collab kilidi) | `agent.js:8245` | `blocked/resource` | CLI 0 (başarı!) | `unknown` |
| `done.reason='dismissed'` | `agent.js:9207` | `cancelled` | CLI 0 (başarı!) | `cancelled` |
| `done.reason='aborted'` (kullanıcı durdurdu) | `agent.js:9201`; `gateway.js:1265-1268` | `cancelled` | renderer `meta.stopped`; `done` istemciye ulaşmaz (yalnız deftere yazılır) | `cancelled` |
| `done.reason='aborted'` (istemci koptu) | `gateway.js:1265-1268` | `blocked/unknown_outcome` (uçuşta etki varsa) | aynı `aborted` dizesi; ayırt edilemez | `unknown` |
| `done.reason='error'` + `error.service_down` | `agent.js:9214,9219-9220` | `blocked/resource` (yeniden denenebilir) | CLI 1 (başarısız) | `unknown`/`blocked` |
| `done.reason='error'` + `transport_down` | `agent.js:9216` | `blocked/resource` | CLI 1 | `unknown`/`blocked` |
| `done.reason='error'` (diğer) | `agent.js:9219-9220` | `failed` | CLI 1 | `failure` (uçuşta dış etki varsa `unknown`) |
| `done.reason='review_empty'` | `agent.js:7427` | `in_review` (kanıt yok) | CLI 0 | `unknown` |
| SSE `end` ama `done` yok | `cli/client.js:188` (`reason:'closed'`) | `disconnect` → etki varsa `blocked/unknown_outcome` | **CLI 0 (sahte başarı)** | `unknown` |
| SSE `close` / istemci iptali | `gateway.js:1265-1268`; `app.js:3217` | `cancelled` (açık iptal) / `unknown` (ağ kopması) | renderer "durduruldu"; ledger'a `done:aborted` yazılır (`run-events.js:272-279`) | ayrım gerekli |
| Arka plan `running:true` | `background.js:171-186` | `running` | yalnız kart/çıktı | `running` |
| Arka plan `exitCode:0` | `background.js:206-231` | bir adım tamam; görev `accepted` değil | "bitti" bildirimi | görev düzeyinde `unknown` (kanıt yok) |
| Arka plan `exitCode!=0` | `background.js:210` | adım `failed` | "bitti (kod N)" | görev `failed`/`partial` kararı ayrı |
| Arka plan `exitCode:null` (spawn hatası/kurtarma) | `background.js:226-230,353-371` | `unknown` | "bitti" (kod —) | **`unknown`; başarı sayılmamalı** |
| CLI çıkış kodu 0 | `cli/commands.js:250` | yalnız `reason==='error'` dışındaki her şey | **başarı** | `closed`, `finished`, `subagents`, `budget`, `max_steps`, `blocked`, `dismissed`, `review_empty` için başarı DEĞİL |
| CLI çıkış kodu 1 / 2 | `cli/index.js:4-8,119-128` | 1 çalışma hatası, 2 kullanım hatası | 1 `failure`, 2 görev yok | 1 geçici hatada `unknown` olabilir; 2 görev durumu üretmez |
| Renderer açılış kurtarması | `app.js:14508-14529` | `disconnect`/`blocked/unknown_outcome` | `meta.stopped/interrupted` | `unknown`; "Devam et" yeni olay üretmeli |
| Defterden kurtarma yalnız parçalar | `app.js:5212-5261`, `run-events.js:272-279` | terminal olay da oynatılmalı | `meta.done` yok sayılır; bitmiş koşu "kesildi" görünür | `done`/terminal durum replay edilmeli |

## 8. B01/B07 için bulgular

**B01 (kalıcı görev kimliği):**
- CLI'nin tek başarı ölçütü `reason === 'error'` olmamasıdır (`cli/commands.js:250`).
  `closed` (kopma), `finished`, `subagents`, `budget`, `max_steps`, `blocked`,
  `dismissed` ve `review_empty` özetleri **çıkış kodu 0** üretir. Bu, "bilinmeyen
  sonuç başarı sayılmaz" kuralının en somut ihlalidir; makine okunur `outcome`
  alanı veya kod eşlemesi gerekir.
- Renderer'ın bitiş sözlüğü `['done','completed']` (`app.js:7588`) `agent.js`in
  ürettiği `finished` ile eşleşmez; normal başarı "bitiş: finished" çipine
  düşer. Sınıflandırma tek yerden (`task-state.outcome`) yapılmalı.
- Açılış kurtarması defterden yalnız `parts` kurar (`app.js:5249-5261`);
  `run-events.js`in kaydettiği `meta.done` uygulanmaz. Defterde `done` varken
  renderer onu görmediyse bitmiş koşu "kesildi" görünür. Terminal olaylar da
  replay edilmeli.
- Deneme/step sırası bugün yalnız bellekte: `background.js` işleri ve
  `pendingRecovery` kalıcı terminal durum taşımaz. `attemptId`, `stepId` ve
  `seq` kalıcı olay defterine yazılmalı.

**B07 (kopma ve durdurma):**
- Kullanıcı "Durdur" ile ağ kopması aynı `aborted` dizesine iner
  (`agent.js:9199-9201`, `gateway.js:1265-1268`). Yeni makine bunları
  `cancelled` ve `blocked/unknown_outcome` olarak ayırır; gateway'in nedeni
  (açık iptal mi, bağlantı mı koptu) taşıması gerekir.
- Uçuştaki dış etki bugün "bilinmiyor" olarak işaretlenmiyor; yeniden bağlanma
  otomatik tekrarı açabilir. `effect_dispatched` + `disconnect` +
  `effect_confirmed|not_applied` üçlüsü zorunlu olmalı.
- `background.js` spawn hatasında ve kurtarmada `exitCode:null` bırakır
  (`background.js:226-230,353-371`); bugünkü "bitti" metni bunu başarı gibi
  gösterebilir. `null` → `unknown`.
- `kill()` "zaten bitmiş" ve gerçekten öldürüldü ayrımını döner ama kalan
  süreçleri raporlamaz; B07'nin "kalan süreçler raporlanır" ölçütü için
  `effectReport`/süreç listesi ayrıca taşınmalı.

**C01/C02 (kanıt sürümü):** `criterion_added` sürümü, `evidence_recorded`
kaynak/patch/ortam/test özetleri ve `scope_changed` birlikte çalışır; kapsam
değişince kanıt geçersizleşir ve kabul edilmiş görev `verifying`e döner. Bugün
`verify.js` yalnız `ran`/`exitCode` döner (sürüm bağı yok); bu alanlar C02'de
kanıt kaydına eklenmelidir.
