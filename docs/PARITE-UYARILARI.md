# Parite uyarıları — A02 ayıklama kaydı

14 Aralık 2026 · Kaynak özeti `8d62edea6c7b04eb36456364b3ee5f600cbf974c3add5e863a8912b489f061ce` · Araç `tools/feature-parity.mjs`

## 1 · Amaç ve yöntem

`tools/feature-parity.mjs` her konsepti reMona'nın KENDİ dosyalarında sayar ve `min` tabanını tutar. Sayı tek başına yetenek kanıtı değildir; taban düşerse kapı kırmızı yanar. Bu paketteki kural: **her uyarı için ya kapıyı gerçekten sınayan bir davranış testi ya da ölçümle gerekçelendirilmiş taban düzeltmesi** vardır. Eşikler topluca düşürülmedi; yalnız aşağıdaki on konseptin `min` değeri değişti, diğer 26 konseptin `min`/`max`/desen/bayrak değerleri bayt bayt aynı kaldı.

İki referans ölçüm kullanıldı:

1. **Donmuş taban (A01):** `C:\Users\yasir\AppData\Local\Temp\remona-plan-A\baseline` (530 dosya, `node_modules` yok), aynı betik ve aynı `skipFiles` ile tarandı.
2. **Bugünkü ağaç:** 14 Aralık 2026, `tools/feature-parity.mjs` çıktısı.

Sonuç: uyarı veren sekiz konseptin hiçbiri donmuş tabana göre **düşmedi**. Altı konseptin sayısı donmuş tabanla birebir aynı (execApproval 38, marketplace 44, pluginShare 4, extraRoots 27, hooks 30, externalAgent 59); skip öncesi ölçümde goal 488 → 501 (+13), artifact 237 → 240 (+3) yalnız bu dalgada eklenen metin/test katkısıyla arttı. Yani düşüş bu dalga sırasında ürün kodundan silinen bir yetenekten değil, **tabanın donmuş referanstan önce ölçülmüş olmasından** geliyor. Ürün eşleşmeleri de bunu doğruluyor: altı konseptin (execApproval, marketplace, pluginShare, extraRoots, hooks, externalAgent) ürün dizinlerindeki (providers/renderer/shared/cli + kök dosyalar) toplamı donmuş tabanla birebir aynı; goal +5, artifact +2 (bu dalgada eklenen `shared/task-state.js` ve `shared/task-state` metinleri) arttı.

## 2 · Uyarı kararları

| Konsept | Eski taban | Donmuş taban | Bugün | Karar | Kanıt (check + neyi sınıyor) |
|---|---:|---:|---:|---|---|
| goal | 510 | 488 | 499 | Davranış testi + taban düzeltmesi | `check:ctxwin-ui` F bölümü: Ekle → Hedef satırı diyaloğu açar, `testleri yeşil tut` rozette görünür (gerçek Electron + CDP; bu pakette süreç güvenliği gereği koşulmadı). `check:ctxwin` kaynak sözleşmesi: `editGoal` + `HEDEF (kullanıcının sabitlediği)` + `#btnGoal`/`goal-chip`. |
| execApproval | 41 | 38 | 38 | Davranış testi + taban düzeltmesi | `check:permission` (129 iddia): kural motoru, eşleşme yoksa `ask`, son kural kazanır, çok kaynakta biri `ask` ise `ask`. `check:approvecat` (48 iddia): DENY kuralı ve hassas hedef kategori açıkken bile `ask` kalır. |
| marketplace | 45 | 44 | 44 | Davranış testi + taban düzeltmesi | `check:market` (207 iddia): geçici dizinde yerel kaynak → katalog → kur → pasifleştir → kaldır; kurulu/pasif yükleme farkı ve kaynak doğrulaması. |
| pluginShare | 6 | 4 | 4 | Davranış testi + taban düzeltmesi | `check:market` paylaşım defteri bloğu: `shareList` boş başlar, `shareAdd`, `shareUpdateTargets`, olmayan kayıt silinemez, `shareDelete`, defter diske atomik yazılır. |
| extraRoots | 29 | 27 | 27 | Davranış testi + taban düzeltmesi | `check:skillroots` (24 iddia): `~`/`%USERPROFILE%` çözümü, göreli yol reddi, tekilleştirme, çalışma alanı önceliği, `extra`/`trusted` etiketi, `extraRoots:false`. |
| hooks | 34 | 30 | 30 | Davranış testi + taban düzeltmesi | `check:plugins` (temiz ortamda 74 iddia): `hooks.json` olay yüzeyi, Anthropic stdin sözleşmesi, PreToolUse deny, PostToolUse bağlam, UserPromptSubmit block/exit 2, env geçişi. |
| externalAgent | 90 | 59 | 59 | Davranış testi + taban düzeltmesi | `check:migrate` (37 iddia): JSONL oturum/MCP/kural dosyası tespiti, bozuk satır sayımı, çift import engeli, geri alma yalnız içe alınanlar. |
| artifact | 262 | 237 | 240 | Davranış testi (kısmi) + gerekçeli taban düzeltmesi | `check:tooloutput` (20 iddia): taşan bash çıktısı `.remona/tool-output/` altına tam yazılır, model yol alır, bayat döküm silinir. `check:toolcontract` (8 iddia): `artifact` bütçe stratejisi yalnız döküm yolu olan araçta. Panel/metadata tarafını sınayan davranış testi yok; düzeltme donmuş taban ölçümüne dayanıyor. |
| rateLimits | 780 | 728 | 728 | Davranış testi + taban düzeltmesi (skip sonrası) | `check:plangate` (51 iddia): kota kodları (`no_plan`, `token_exhausted`, `wallet_exhausted`, `premium_paused`), 402/429/403 yapısal kod, SSE `plan_gate`. `check:spendmap`: sentetik fatura ile her çağrının deftere bir kez ve aynı tutarla düşmesi. |
| mcpApp | 143 | 142 | 142 | Davranış testi + taban düzeltmesi (skip sonrası) | `check:mcpapps` (134 iddia): `ui/resourceUri` → `"ui/resourceUri"` → OpenAI uyumu `_meta` okuma zinciri, MIME/URI sabitleri, panel köprüsü. |

`rateLimits` ve `mcpApp` uyarı listesinde değildi; ikisi de bu dalganın eklediği test/config metni sayesinde tabanı "kıl payı" geçiyordu (`rateLimits` 728 → 830, `mcpApp` 142 → 144). Aşağıdaki skip düzeltmesi bu katkıyı kaldırınca ikisi de açığa çıktı; tabanları yine davranış testleriyle gerekçelendirilerek ölçülen değere çekildi. Böylece kapı yeşil kalırken sayılar ürün kaynağını yansıtıyor.

## 3 · Envanter: beceri klasörü

Eski iddia `envanter: beceri klasörü tabanı` doğrudan `<kök>/.remona/skills` altındaki klasör sayısını (`minSkillDirs: 100`) okuyordu. Bu dizin kullanıcı durumudur, `.gitignore` içindedir ve temiz kurulumda yoktur; bu yüzden kabul ölçütü olan "yerel beceri sayısı temiz kurulumu düşürmez" ihlal ediliyordu.

Yerine **yükleyicinin davranışını** sınayan iddia eklendi (`envanter: beceri yükleyici davranışı (geçici kök)`): `providers/skills.js` yüklenir, geçici bir çalışma alanında `.remona/skills/parite-envanter/SKILL.md` yazılır ve `loadSkills` bu beceriyi `source: workspace` olarak bulmalıdır. Yerel klasör sayısı artık yalnız bilgi satırı olarak basılır (`beceri klasörü: 0`); kapı değildir. `inventory.minSkillDirs` kaldırıldı, yerine `inventory.skillLoader: "providers/skills.js"` eklendi.

Sınama: geçici kopyada `providers/skills.js` silinince kapı `FAIL envanter: beceri yükleyici davranışı (geçici kök) → Cannot find module ...` verdi. Temiz kopyada (`.remona` yok) iddia geçti.

## 4 · Taramadan çıkarılan dosyalar

| Yol | Gerekçe |
|---|---|
| `tools/agent-eval/` (dizin; 194 taranan dosya — 160'ı bu dalgada eklenen `baseline/` fikstürü, gerisi mevcut `fixtures/` + `run.mjs`) | A03'ün sentetik değerlendirme fikstürleri. Konsept eşleşme katkısı yok (ölçüldü: yalnız 1 guardian); yalnız "taranan dosya ≥200" envanterini şişirerek ürün dosyası silinmesini maskeleyebilir. |
| `tools/ci-tiers.json` | Üretilmiş check/kademe kaydı; ürün kaynağı değil, kendi kendini anlatan config. `mcpApp`e tam ihtiyaç duyduğu 2 eşleşmeyi veriyordu (142 → 144). |
| `tools/spendmap-check.mjs` | A05 davranış testi; 102 `usage` eşleşmesi test anlatımıdır, rate-limit ürün yüzeyi değildir. `rateLimits`i 728 → 830'a taşıyıp tabanın donmuş referansın üstünde olduğunu maskeliyordu. Test olarak çalışmaya devam eder (`check:spendmap` geçiyor); yalnız taramada sayılmaz. |
| `tools/reference-env.json`, `tools/reference-env.mjs` | A01 kaydı; kendi kendini kanıt saymaması için zaten `skipFiles` içindeydi (değişmedi). |

Bilinçli olarak **korunan** dalga dosyaları: `tools/worktreeiso-check.mjs` (34 collab eşleşmesi; collab ürün sayısı donmuş tabanla aynı ve tabana 466 pay var — maskeleme yok), `tools/taskstate-check.mjs` (1 artifact eşleşmesi; asıl ürün katkısı `shared/task-state.js`de), `tools/agentbaseline-check.mjs`, `tools/ci-tier.mjs`, `tools/citiers-check.mjs` (konsept eşleşmesi 0). Skip listesi kısa tutuldu; ürün kaynağı (`providers/`, `renderer/`, `shared/`, `cli/`, kök dosyalar) hiç çıkarılmadı.

## 5 · Kalan uyarılar ve riskler

- **Parite kapısı:** açık FAIL yok (85/85). İki "boşluk" kaydı (adlandırılmış izin profili, tarayıcı sekmesi sahiplenme) bu paketin konusu değil; ölçümde 0 kalıyor.
- **`check:plugins` ortam duyarlılığı:** bu kabukta `CLAUDE_PROJECT_DIR` miras kaldığı için `hookEnv: üçüncü taraf env değişkeni enjekte edilmez` iddiası düştü (73/74). Değişkenler kaldırılınca 74/74 geçti. Ürün regresyonu değil; check'in kendi ortam temizliği başka bir paketin konusu.
- **`execApproval` sayacı karar motorunu doğrudan saymıyor:** `providers/permission.js` desende 0 eşleşme; 38 sayı "onay iste" metninin dosyalara dağılmış hâli. Gerçek koruma `check:permission` + `check:approvecat`; sayaç yalnız kaba bir gerileme sinyali.
- **`externalAgent` deseni gürültülü ve yeteneği ölçmüyor:** `.cursor` kalıbı CSS `cursor:` özelliklerini sayıyor; `providers/migrate.js` ve `check:migrate` desenin hiçbir alternatifine eşleşmiyor (ölçüldü: 0). 59 eşleşmenin ürün tarafı ağırlıklı olarak terminal/bilgisayar fare imleci. Gerçek koruma `check:migrate`te (37 iddia); parite sayacı `migrate.js` silinmesini yakalamaz. Desen düzeltmesi A02 kapsamı dışında (ayrı karar).
- **`goal` deseni i18n'e duyarlı:** 13 dil dosyası toplamın büyük kısmını taşıyor; taban 499 ölçülen değere eşit. Yeni bir çeviri metni eklerse taban yükselir (kapı düşmez), bir çeviri silinirse düşer. Davranış kanıtı `check:ctxwin-ui`; bu pakette canlı UI koşulmadı.
- **`artifact` panel tarafı:** artifacts paneli/metadata için davranış testi yok. Taban düzeltmesi donmuş referans ölçümü + döküm stratejisi testleriyle gerekçelendi; panel için ayrı bir check önerilir (yeni dosya sahipliği A02'de yok).

## 6 · Doğrulama

Yerinde (iki koşu, bayt bayt aynı çıktı):

```
=== feature-parity === 85/85 geçti
konsept: 36 · boşluk: 2 · kapanan: 0 · taranan dosya: 439
check:* script: 215 · IPC: 164 · beceri klasörü: 0
```

Temiz kopya (`node_modules` ve `.remona` yok; iki koşu aynı):

```
=== feature-parity === 85/85 geçti
konsept: 36 · boşluk: 2 · kapanan: 0 · taranan dosya: 439
```

JSON farkı: yalnız 10 konseptin `min` değeri + `note` alanı, `skipDirs`e `agent-eval`, `skipFiles`e `tools/ci-tiers.json` + `tools/spendmap-check.mjs`, `inventory.minSkillDirs` → `inventory.skillLoader`. Diğer 26 konseptin `min`/`max`/desen/bayrak değerleri değişmedi (yapısal karşılaştırma: YES).

Hassasiyet (geçici kopyada `providers/market.js` içindeki 7 `installPlugin` metni değiştirildi):

```
FAIL marketplace: taban 44 → bugün 37
=== feature-parity === 84/85 geçti
```

Beceri yükleyici hassasiyeti (geçici kopyada `providers/skills.js` silindi):

```
FAIL envanter: beceri yükleyici davranışı (geçici kök) → Cannot find module ...providers\skills.js
```

## 7 · Yeniden üretme

```sh
node tools/feature-parity.mjs          # kapı + tablo
node tools/feature-parity.mjs --json   # makine çıktısı
```

Davranış kanıtlarını tek tek koşmak için (Electron'suz olanlar):

```sh
node tools/permission-check.mjs && node tools/approvecat-check.mjs
node tools/market-check.mjs
node tools/skillroots-check.mjs && node tools/skills-check.mjs
env -u CLAUDE_PROJECT_DIR -u CLAUDE_PLUGIN_ROOT node tools/plugins-check.mjs
node tools/migrate-check.mjs
node tools/tooloutput-check.mjs && node tools/toolcontract-check.mjs
node tools/plangate-check.mjs && node tools/spendmap-check.mjs
node tools/mcpapps-check.mjs
```

`check:ctxwin-ui` canlı Electron açar; bu kayıt sırasında ürün güvenliği gereği çalıştırılmadı.
