# Dışa giden bağlam — proje politikası ve görünürlük (C06)

Bu belge C06'nın sözleşmesini yazar: model çağrısına **hangi dosyanın, hangi
eklentinin/MCP kaynağının ve hangi sağlayıcının** gidebileceğini, reddin nasıl
kanıtlandığını ve kullanıcının bunu nereden okuduğunu tanımlar.

Kabul (plan §11 C06): **"Proje politikasına uymayan dosya, eklenti veya
sağlayıcıya aktarım sahte uçta sıfırdır. İstisna süreli ve görünürdür."**

## 1. Politika dosyası

`<çalışma alanı>/.remona/outbound.json` (yoksa varsayılan politika yürür):

```json
{
  "providers": ["openai-ana"],
  "data": ["src/**", "docs/*.md"],
  "plugins": ["plugin:ekip", "mcp:github"],
  "strict": false,
  "exceptions": [
    { "scope": ".env.local", "reason": "hata ayıklama", "expiresAt": "2026-12-20T00:00:00Z" }
  ]
}
```

| Alan | Anlam | Yoksa |
|---|---|---|
| `providers` | İzinli sağlayıcı kimlikleri/adları (glob olabilir) | Hepsi izinli |
| `data` | Çalışma alanına **göreli** yol glob'ları (`*` tek segment, `**` tümü) | Çalışma alanındaki her dosya (sır adları hariç) |
| `plugins` | `plugin:<ad>`, `mcp:<sunucu>` ya da çıplak ad | Hepsi izinli |
| `strict` | `true` ise **istenen** bir öğenin reddi çağrıyı durdurur (sağlayıcı reddi her modda durdurur) | `false`: reddedilen öğe düşer, çağrı kalanlarla sürer |
| `exceptions` | `{scope, reason, expiresAt}` — süreli istisnalar | Yok |

`scope` bir yol/kaynak adı, glob ya da `*` olabilir; `file:`/`plugin:`/`mcp:`/
`provider:` öneki türü sabitler (ör. `provider:openai-ana`). `expiresAt` ISO
dizesi ya da epoch ms'dir; **eksik/süresiz istisna geçersizdir ve etkisizdir**.

Politika modeli `providers/outbound.js` içinde saf fonksiyonlardır
(`normalizePolicy`, `readPolicy`, `evaluate`). Her politika **kararlı bir
sürüm** taşır: `sha256(kanonik alanlar)[0..16]`. Anahtar sırası sürümü
değiştirmez; istisna değişikliği değiştirir.

## 2. Değişmezler (fail-closed)

1. **Çalışma alanı hapsi.** Göreli yol `..`, mutlak yol, sürücü harfi veya UNC
   ise öğe reddedilir (`outside_workspace`). **İstisna bunu açmaz.**
2. **Sır adları varsayılan reddedilir** (`secret_name`): `.env*`, `*.pem`,
   `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`, `*.ppk`, `id_rsa` ailesi,
   kimlik depoları (`.npmrc`, `.git-credentials`…), `credentials*`/`secrets*`/
   `tokens*`, `service-account*.json`, `keys/`, `secrets/`, `credentials/`.
   Bu liste **çıkış kapısıdır** ve `providers/redact.js`in görüntüleme
   maskesinden ayrıdır (biri maske, diğeri ret; aynı dosyada birleşmezler).
3. **Politika bozuksa çağrı yok.** JSON hatası, yanlış tip veya okunamayan
   dosya `policy_invalid` ile reddedilir; yazım hatası sessizce "her şey
   serbest"e dönmez.
4. **Sağlayıcı reddi strict'ten bağımsızdır**: allowlist dışı uca **tek bayt**
   gitmez.

## 3. Zorlama noktası (gerçek döngü)

`providers/agent.js` → `runLocalAgent`:

| Aşama | Ne yapılır |
|---|---|
| Koşu başı | Politika bir kez okunur (`readPolicy`). |
| Montaj | `request.context_files` (`{path, content?}`) değerlendirilir; reddedilen **ne okunur ne gövdeye yazılır**. Veri ekseni kısıtlıysa `AGENTS.md`, `.remona/memory.md`, beceri kataloğu ve eklenti/MCP kaynakları aynı kapıdan geçer; izinsiz blok isteme girmez. |
| Araç sonucu | `read_file` sonucu kaynak yoluyla etiketlenir (`__outbound`, JSON'a gitmez). |
| Her model turu (`invokeModelTurn`) | `outbound.enforceMessages` etiketli iletileri değerlendirir; **reddedilenin içeriği ve görselleri gövdeden silinir**. Sağlayıcı/strict ihlali çağrıyı rezervasyondan önce durdurur. |
| Defter | Her turda `outbound` olayı yazılır: sağlayıcı, izinli/reddedilen öğeler (kod + gerekçe), politika sürümü/dosyası, istisnalar (etkin/süresi geçmiş), gönderilen dosya ve kaynak listesi. Ayrı defter YOKTUR; B01 defteri kullanılır. |

`tool_result` SSE olayı **yerel arayüze** ham çıktıyı verir (kullanıcı ne
okunduğunu görür); modelin göreceği kopya kapıdan geçer. Bu ayrım testte
kanıtlanır: `.env` içeriği `tool_result` olayında görünür, sağlayıcı gövdesinde
görünmez.

**Strict ve pasif kaynaklar.** `AGENTS.md`, bellek, beceri kataloğu ve
eklenti/MCP istem notları *istenen* öğeler değil, filtrelenebilir kaynaklardır:
politika onları reddederse gövdeye girmezler ama strict modda koşuyu
kilitlemezler (aksi hâlde allowlist dışı tek bir eklenti, o projede hiçbir
koşunun başlamamasına yol açardı). Strict, kullanıcının/ajanın **açıkça
göndermek istediği** dosya veya araç sonucu reddedildiğinde durdurur.

## 4. Görünürlük

CLI (ağ geçidini/Electron'u açmadan, defterden okur):

```sh
remona outbound <runId> [sohbet] [--json]
remona runs [sohbet] [--json]      # runId bulmak için
```

Çıktı: politika sürümü + dosyası, sağlayıcı(lar) ve çağrı sayısı, gönderilen
dosyalar/kaynaklar, reddedilen öğeler (kod + gerekçe), istisnalar
(scope · etkin/expired · bitiş). `--json` tek nesne yazar. Ayrıştırıcı tektir:
`providers/outbound.js` → `reportFromEvents`; CLI ikinci kural yazmaz.

Renderer kartı bu pakette yoktur; `outbound` SSE olayı defterde ve canlı akışta
görünür (arayüz bilinmeyen olayı yok sayar).

## 5. Kapı

```sh
node tools/outbound-check.mjs
```

Kapsam (56 kontrol): politika sürümü/glob'ları, çalışma alanı hapsi, sır adları,
sağlayıcı allowlist'i, eklenti/MCP kaynak reddi, etkin/süresi geçmiş istisna,
strict ret, bozuk politika fail-closed ve **sahte loopback uca bayt düzeyinde
sentinel kanıtı**: izinli dosyanın sentinel'i gövdede; dış dosya ve `.env`
sentinel'leri hiçbir gövdede yok. Uçtan uca `remona ask` → defter → `remona
outbound --json` okuma yolu da aynı kapıda sınanır. Çevrimdışıdır; canlı
sağlayıcı, Electron ve haricî ağ yoktur.

## 6. Dürüst sınırlar

- **Sohbet arama döngüsü** (`runLocalChatSearch`) ayrı bir yoldur ve istek
  çalışma alanı taşımadığı için politika orada okunmaz; C06 bugün **coder/CLI
  ajan döngüsünü** kapsar. Sağlayıcı allowlist'i sohbet aramasında uygulanmaz.
- **Eklenti/kanca yükü** politika dışındadır: `.remona/plugins/*.js` ve
  `hooks.json` hâlâ yüklenir (B04/F01). C06 yalnız **dışa giden içeriği**
  (şema + istem notu + araç sonucu) filtreler; kodu çalıştırmaz/engellemez.
- `grep`/`glob`/`codebase` gibi çok dosyalı araç çıktıları dosya bazında
  etiketlenmez; yalnız `read_file` ve seçili bağlam dosyaları kaynak taşır.
- İstemciden gelen serbest metin (`task`, `history`) kullanıcının doğrudan
  girdisidir; dosya atfı olmadığı için politika glob'ları ona uygulanmaz.
- Beceri **gövdeleri** (`skill` aracı) kaynak etiketi taşımaz; veri ekseni
  kısıtlıyken yalnız katalog filtrelenir.
- Sohbet ekleri (`request.images`) yol/ad taşımadığı için canlı istekte
  politika glob'larına konu olmaz. `evaluate` `attachments` girdisini destekler
  (yol/ad verilirse aynı hapis + sır kuralları uygulanır); canlı `images`
  alanı data URL'dir.
- D2 görüntü köprüsü (`attachments.bridgeImages`) ayrı bir kanıt sağlayıcısına
  çağrı yapar; bu çağrı C06 kapısından geçmez (kendi ayarı ve uç noktası
  vardır).
- Politika dosyası kullanıcı tarafından düzenlenir; imza/onay katmanı yoktur.
  Dosyayı değiştirebilen yerel bir süreç politikayı da değiştirebilir — bu
  sınır yerel tehdit modelinin dışındadır.
- `check:outbound` **nightly** kademesindedir (ölçülen ~0.9 s; sahte uç + CLI
  alt süreci). Kayıt satırları: `package.json` →
  `"check:outbound": "node tools/outbound-check.mjs"` ve
  `tools/ci-tiers.json` → `tier: "nightly"`, `owner: "Güven"`,
  `critical: true`.
