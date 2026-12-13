# Hooklar — kanca sözleşmesi (K1 taksonomisi)

> Kapı: `node tools/plugins-check.mjs` — her olay için tetikleme, fail-open ve
> engel iddiaları + duyarlılık kanıtı.

İki kanca yüzeyi vardır ve bağımsızdır:

| Yüzey | Biçim | Olay adları |
|---|---|---|
| JS eklentisi | `.remona/plugins/*.js` içinde `module.exports.hooks` fonksiyonları | lowerCamelCase |
| Bildirimsel | `.remona/hooks.json` (veya `.agents/hooks.json`) alt süreç komutları | PascalCase |

## JS eklenti kancaları (11 olay)

| Kanca | Girdi | Dönüş | Etki |
|---|---|---|---|
| `beforeTool` | `{tool, args, mode, workspace, plugin}` | `{args}` (argümanı yeniden yazar) ya da `{deny: 'neden'}` | `deny` çağrıyı durdurur |
| `afterTool` | `{tool, args, result, mode, ...}` | `{output}` — çıktıyı değiştirir | koşu sürer |
| `toolError` | `{tool, args, result (isError true), ...}` | `{output}` — hata metnini düzgünleştirir; sonuç yapısı ve `isError` korunur | koşu sürer |
| `permissionRequest` | `{tool, args, mode, reason, ...}`; `reason`: `ask-mode` / `sensitive` / `guardian` | düz dize `'deny'`/`'ask'`/`'allow'`, ya da `{verdict|decision|behavior, reason}` ya da `{deny: 'neden'}` | `deny` her koşulda çağrıyı düşürür; `ask` onay kartı zorlar; `allow` yalnız SOFT isteği kapatır — hassas dosya, guardian yükseltmesi ve kabuk kapısı sorusu kancayla ASLA kapanmaz |
| `permissionDenied` | `{tool, args, reason, ...}` | gözlemci | karar alındıktan SONRA çağrılır; karar değiştiremez |
| `sessionStart` | `{mode, model, chat_id, ...}` | metin | sistem istemine `# SessionStart hook output (.remona/plugins)` bölümü girer |
| `sessionEnd` | `{reason, mode, model, steps, chat_id, ...}` | metin (yok sayılır) | koşu kapanışında, `done` yayınından önce |
| `preCompact` | `{mode, model, reason, chat_id, ...}` | metin | küçültülen bağlamın sonunda `# PreCompact hook output (.remona/plugins)` olarak yaşar (kayıp olmaz) |
| `postCompact` | `{mode, model, reason, chat_id, summary, ...}` | metin | özeti SALT-OKUNUR alır; çıktısı ayrı `# PostCompact hook output` sistem notu |
| `promptSubmit` | `{user_prompt, mode, workspace, source, ...}`; `source`: `prompt` / `steer` | metin (bağlam) ya da `{deny: 'neden'}` | `deny` istemin modele gönderilmesini tamamen durdurur (isteğe `context` girer) |
| `prompt` | `{mode, workspace}` | sistem istemine `# Workspace plugins` bölümü içine katkı | — |

Ortak kurallar: kanca hatası fail-open — `throw` yalnız günlüğe düşer, koşu ölmez;
`deny` dışında hiçbir dönüş akışı değiştirmez. Eşzamansız dönüş (Promise) yok sayılır.

## Bildirimsel olaylar (hooks.json, 13 olay)

`HOOK_EVENTS` yüzeyi; `tools/plugins-check.mjs` iddiasıyla kanıtlanır.
Desteklenen olaylar: `PreToolUse`, `PostToolUse`, `PostToolUseFailure`,
`PermissionRequest`, `Stop`, `SubagentStop`, `SessionStart`, `SessionEnd`,
`UserPromptSubmit`, `PreCompact`, `PreInvocation`, `PostInvocation`, `PostCompact`.
`Notification` bilinçli dışarıda (renderer bildirim yönetiyor).

| Olay | Karar kümesi |
|---|---|
| `PreToolUse` | exit 2 ya da `decision: deny` → araç çağrısı durdurulur; `updatedInput`/`args`/`overwrite` → argüman yeniden yazar |
| `PostToolUse` | `additionalContext` araç çıktısına eklenir |
| `PostToolUseFailure` | gözlemci; `reason` hata metni taşır (çıktı modele eklenmez) |
| `PermissionRequest` | exit 2 / `decision: deny|block` → çağrı reddedilir |
| `UserPromptSubmit` | bağlam ekler; exit 2 ya da `decision:block` istemi tamamen engeller |
| `PreCompact` | çıktısı küçültülen bağlamın sonuna taşınır |
| `PostCompact` | özeti salt-okunur alır; çıktısı ayrı sistem notu |
| diğer (Stop, SessionStart/End, SubagentStop, Pre/PostInvocation) | gözlemci + `additionalContext` |

stdin sözleşmesi: temel alanlar (`event/tool/args/result/mode/workspace`) ile
standart kanca alanları (`hook_event_name/session_id/cwd/permission_mode/tool_name/`)
TEK nesnede gönderilir. Ortam: `REMONA_*` önekleri verilir; PATH KORUNUR.

## agent.js enjeksiyon haritası

- **SessionStart** — sistem istemi oluşturulmadan hemen önce; bildirimsel çıktı JS eklentisinin GİRDİSİNDE, şeritte önce yazılır.
- **UserPromptSubmit** — istem gönderilmeden önce bileşik kapı `combinedPromptSubmit`; koşu ortası `steer` mesajlarında da aynı kapı.
- **PermissionRequest** — onay kartı açılmadan hemen önce: `askBase` hesabı → JS `runPermissionHooks` → bildirimsel `runLifecycleVerdict`.
- **toolError / PostToolUseFailure** — araç yürütmesi sonucu hazırlandığı paralel blokta, `isError === true` ise `runErrorHooks` sonra bildirimsel gözlemci.
- **permissionDenied** — `denied` kararı kesinleştikten sonra bildirim.
- **PreCompact / PostCompact** — bağlam küçültme akışı: preCompact çıktısı küçültmeden ÖNCE değil, küçültülen bağlamın SONUNA yerleşir; postCompact özet üretiminden sonra.
- **Stop / SessionEnd** — `finish()` sonunda, `done` yayınından önce.

Kanca yüzeylerini koşan yardımcılar (`providers/plugins.js`): `runPermissionHooks`,
`runDeniedHooks`, `runErrorHooks`, `runJsLifecycle`, `runJsSubmitHooks`,
`runLifecycleVerdict`, `hasJsHook`.

## Duyarlılık kanıtı (AGENTS.md kuralı)

Kapının kendisi hassasiyetini bizzat kanıtlar: `runPermissionHooks`'un `deny`
geri dönüşünü yutan bozuk bir modül nüshası (geçici dosya
`providers/plugins__k1broken.js`) oluşturulur, AYNI eklenti kümesiyle koşulur;
gerçek modülde dönen `deny` kararının bozulmuş kopyada boş karara düştüğü
gözlemlenir — kapının reddi gerçekten tanıdığı, ihlal enjeksiyonunda düştüğü
iddia olarak kayıtlıdır.
