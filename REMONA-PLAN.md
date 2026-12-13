# reMona Desktop · Ürün stratejisi ve geliştirme planı

13 Aralık 2026 · İncelenen yerel sürüm 0.9.22 · 78 hafta · 120 iş paketi · Karar taslağı

## 01 · Hangi alanda kazanacağız?

**İlk hedef, bakım işi yapan bir geliştiricinin hata kaydından güvenle kabul edebileceği bir değişikliğe daha kısa sürede ulaşması.** Kullanıcı kendi modelini veya reMona hizmetini seçsin, gönderilebilecek veriyi ve harcama sınırını belirlesin. Sonuçta her talebin hangi kodla karşılandığını, hangi testin bunu doğruladığını ve hangi riskin kaldığını tek ekranda görebilsin.

Önerilen ilk pazar, Windows ağırlıklı çalışan ve birden fazla müşteri deposu yöneten bağımsız geliştiriciler ile 2–15 kişilik yazılım ekipleri. Bu ekiplerde bağlam değiştirme, teslimatı müşteriye açıklama, farklı model faturalarını yönetme ve kullanıcı kodunu koruma aynı işte buluşuyor. Bu varsayım ilk iki haftada gerçek iş örnekleriyle sınanacak.

| Yatırım kararı | İlk teslim | Devam etmek için aranan sonuç |
|---|---|---|
| 1. Her değişikliğe tekrar üretilebilir kanıt bağla | 12. haftada kapalı beta | 12 pilot görevin en az 10’unda temiz kopyada aynı test kararı ve sıfır yanlış başarı |
| 2. Model seçimini müşterinin kurallarına bağla | 20. haftada sınırlı otomatik seçim | Sabit güçlü modele göre kabul başına değişken maliyette en az %25 düşüş, başarıda en çok 2 puan kayıp |
| 3. Paralel çalışmayı güvenli ve ölçülebilir yap | 20. haftada uygun görev sınıflarında aç | Ayrıştırılabilir işlerde medyan süre en az %25 kısalır, sessiz dosya ezme sıfır olur |
| 4. İnceleme ve teslimatı kod deposuna taşı | 30. haftada GitHub ekip pilotu | Benzer PR’larda insanın etkin inceleme süresi en az %30 azalır, kaçan kusur artmaz |
| 5. Kullanıcının sunucusuna ve ekibine açıl | 44–58. haftalarda seçili pilot | İzinler, maliyet ve kanıt zinciri yerel çalışmayla tutarlı kalır. Yalıtım ve kurtarma tatbikatları geçer |

Bunlar **yatırım eşikleri**. Henüz rakiplere karşı ölçülmüş kazanım yok. İlk yatırım kararı yalnız A–C evreleri için verilmeli. D–G sonuçlara göre açılır. H bağımsız deneylerden oluşur. Takvim başlangıç onayından itibaren işler.

### Kullanıcının göreceği örnek

> “Sepette kupon kaldırıldığında toplam yanlış kalıyor. Mobil görünümü de doğrula. Ödeme sağlayıcısına dokunma. En fazla 2 dolar harca.”

1. reMona kapsamı gösterir. Sepet hesabı ve mobil bileşen değişebilir. Ödeme bağlantısı yalnız okunur. Gerçek işlem yapılmaz. Modelin alacağı dosyalar ve tahmini ücret aralığı görünür.
2. Kullanıcı üç ölçütü onaylar. Kupon kalkınca toplam eski hâline dönmeli, sayfa yenilendiğinde aynı kalmalı, 390 pikselde tutar taşmamalı. Var olan kullanıcı değişiklikleri ayrı listelenir.
3. Ajan temiz örnekte hatayı üretir. Üretemediyse hangi verinin eksik olduğunu bildirir. Düzeltme ve mobil kontrol uygun olduğunda ayrı çalışma alanlarında yürür.
4. Sonuç kartında her madde için değişen satır, önceki ve sonraki test sonucu, gerekliyse maskeli ekran görüntüsü vardır. Yeni bir kod değişikliği etkilenen kanıtı geçersiz kılar.
5. Kullanıcı “Temiz kopyada doğrula”, “Yalnız bu değişikliği al” veya “Geri al” seçeneklerinden birini kullanır. Uzak depoya gönderme ayrı bir karardır. Ücret sınırı nedeniyle bir test çalışmadıysa sonuç kısmi kalır.

**Ürünün vaadi** “Hangi değişikliğin neden doğru olduğunu görebilirim. Kendi modelimi ve bütçemi kullanarak sonucu yeniden sınayabilirim.”

## 02 · Bugünkü ürün ve doğrulanan açıklar

Çalışma alanının üst README dosyası etkin Electron uygulamasını `remona-desktop/`, barındırılan hizmetleri `remona.net/` altında tanımlıyor. Açık `desktop/` klasöründe güncel uygulama kaynakları yoktu. Aşağıdaki teknik yollar etkin masaüstü köküne göredir. İnceleme yerel dosyalar üzerinden yapıldı. Bir dağıtım paketinin veya çevrim içi hizmetin çalıştığını varsaymıyor.

| Alan | İncelenen temel | Üstüne kurulacak ürün kararı |
|---|---|---|
| Ajan ve kullanıcı arayüzü | `providers/agent.js`, `renderer/app.js`, `renderer/plangate.js`, `cli/` ve `shared/remona-api.js` içinde sohbet, plan, araçlar, CLI ve IPC yüzeyleri | Görev yaşam döngüsünü tek yerde tanımla. Arayüz ve komut satırı aynı sonuç kaydını okusun. |
| Model seçimi | `gateway.js`, `model-caps.js`, `feature-model.js` ve `quota.js` ile özel uçlar, yerel model ve özellik bazlı seçim | Sağlayıcı uyum testi, görev bazında kalite verisi, izinli geçiş ve harcama mutabakatı ekle. |
| Paralellik | `team-board.js`, `collab.js`, `git.js` ve `renderer/subagents.js` ile görev bağımlılığı, sahiplik ve ayrı Git çalışma ağacı | Aynı alanı paylaşma, kayıp işçi, çakışma ve birleşik test durumunu görünür kıl. |
| Doğrulama | `verify.js`, `critic.js`, `review.js`, `checkpoint.js`, `revert.js` ve `run-events.js` mevcut | İddiaları test çıktısına, kaynak özetine ve kabul maddesine bağla. Aynı sınamayı ayrı ortamda çalıştırabilen bir doğrulayıcı ekle. |
| Bağlam ve editör | `repo-map.js`, `codeindex.js`, `ctxproviders.js`, `renderer/editor.js` ve `renderer/recall.js` | Yerel parça aramasının üzerine sembol ilişkileri, dil sunucusu ve kaynağı gösterilen hafıza ekle. |
| Görsel ve uzaktan çalışma | `browser/observe.js`, `computer.js`, `remote.js`, `relay.js`, `providers/video/` ve `renderer/automations.js` | Tarayıcı adımını kanıta dönüştür. Mobil erişimi yetki kapsamına bağla. Mevcut yerel zamanlayıcıyı kalıcı kuyrukla tamamla. |
| Genişletme | `mcp.js`, `mcpapps.js`, `acp.js`, `plugins.js`, `skills.js`, `skill-trust.js` | Kurulum izin farkını, sürüm kökenini, geri çekmeyi ve proje başına onayı sınanabilir hâle getir. |
| Dağıtım ve hizmetler | `updater.js`, `secrets.js`, `SECURITY.md`, üç işletim sistemi için paket hedefleri ve ayrı platform, sohbet, röle servisleri | Paket testi, sürüm geri dönüşü, sağlayıcı sözleşme testi ve isteğe bağlı kurum katmanı kur. |

Tabloda yalnız dosya adıyla gösterilen çekirdek modüller `providers/` altındadır. Bilgisayar kontrolünün incelenen desteği `IS_WIN` koşuluna bağlı. Paket üretilebilmesi her işletim sisteminde aynı araçların çalıştığını göstermiyor.

### Önce çözülmesi gereken beş konu

| Öncelik | Gözlem ve olası kullanıcı etkisi | İlk doğrulama |
|---|---|---|
| P0 · çalışma alanı | `renderer/subagents.js` içinde alt iş ana dizinle başlıyor. Ayrı ağaç oluşturma başarısızlığı sessizce geçilebiliyor. `providers/git.js` var olan yolu başarılı sayabiliyor. | A04 ve B05 ile hata, eksik köprü, eski dizin ve yanlış dal senaryolarında ana dizine yazılmadığını göster. |
| P0 · bütçe | `agent.js` fiyat bilindiğinde tur maliyeti biriktiriyor ve sonraki turdan önce sınırı denetliyor. `subagent-run.js` ön plan çocuğuna `budget_usd` için sıfır veriyor, kullanım üst tarafa da iletilebiliyor. Paralel çağrılarda ortak üst sınır kanıtlanmış değil. | A05 ve B03 ile eşzamanlı istekleri, bilinmeyen fiyatı, yeniden denemeyi ve iptali sentetik fatura karşısında sına. |
| P0 · başarı beyanı | `critic.js` başarılı kabuk çağrısını kanıt sinyali olarak görüyor. Bir komutun çalışması gerekli testlerin geçtiğini tek başına göstermiyor. | B02 ve C02 ile ilgisiz komut, sıfır test, başarısız test, eski sürüm ve kapsam eksikliğini ayrı göster. |
| P0 · izolasyon | `sandbox.js` komut ve süreç sınırlarını açıklıyor. Komuta dayalı ağ kararı ile işletim sistemi düzeyinde ağ yalıtımı farklı güvenceler veriyor. | B04, D09 ve F01 ile gerçek yetenek bildirimi yap. Zorunlu sınır sağlanamazsa ilgili çalıştırmayı başlatma. |
| P0 · ölçüm | `tools/feature-parity.mjs` kaynak eşleşmelerini ve yerel beceri klasörünü sayıyor. `tools/agent-eval/` içindeki 20 örnek kayıtlı düzenleme ve kararları sınamak için tasarlanmış. | A02 ve C03 ile temiz kurulum, davranış ve canlı model başarısını ayrı raporla. Eşikleri topluca düşürme. |

### Yerel kontrol kaydı

İnceleme sırasında Node 24.16.0 ile çalıştırılan sekiz komutun sonucu aşağıda. Ana CI iş akışı Node 22 kullanıyor. Paket tanımında 209 adet `check:*` betiği sayıldı. `.github/workflows/ci.yml` içinde doğrudan çağrılan 23 araç betiği görüldü. Bunlar kapsama yüzdesi değildir.

| Komut | Sonuç | Yorum |
|---|---|---|
| `node tools/critic-check.mjs` | 41/41 | Mevcut uyarı mantığı |
| `node tools/featuremodel-check.mjs` | 70/70 | Özellik bazlı model seçimi |
| `node tools/review-check.mjs` | 44/44 | İnceleme modu ve bağlantıları |
| `node tools/ctxproviders-check.mjs` | 74/74 | Bağlam sağlayıcıları |
| `node tools/contextbudget-check.mjs` | 33/33 | Bağlam sınırları |
| `node tools/toolcontract-check.mjs` | 8/8 | Araç sözleşmeleri |
| `node tools/wiring-check.mjs` | Geçti | Kontrollerin kaydı veya açık istisnası |
| `node tools/feature-parity.mjs` | 75/85 → 74/85 | İkinci ölçümde 10 metin sayacı tabanın altında. Beklenen 100 yerel beceri klasöründen 0’ı bulundu. |

İlk ölçümde uyarı veren dokuz sayaç `goal`, `execApproval`, `marketplace`, `pluginShare`, `extraRoots`, `hooks`, `externalAgent`, `rateLimits` ve `artifact`. İnceleme sırasında kaynaklar değişti ve tekrar ölçümünde `mcpApp` da eklendi. Ölçüm betiğinin SHA-256 ön eki `B08BF59E4CE1` iki koşuda aynıydı. A01 ile sabit kaynağa geçerken sayılar yeniden çıkarılmalı. Betikte işaretlenen iki ayrı boşluk adlandırılmış izin profili ve tarayıcı sekmesi sahiplenme. İkincisi mevcut ölçümde kapsam dışı. Bu sayılar gerçek arıza sayısını veya rakiplerle eşitliği ölçmez. Canlı sağlayıcı, ücretli rakip, paket kurulum ve tam uçtan uca ürün testleri bu planlama incelemesinde çalıştırılmadı.

## 03 · Rakiplerin belirlediği çıta

13 Aralık 2026 tarihinde incelenen birincil ürün belgeleri aşağıdaki bağlantılarda. Her satır belgelenen yetenek, reMona için öneri ve sınanacak sonucu ayırır. Sürüm, paket ve işletim sistemi farklılıkları canlı karşılaştırmanın başında kaydedilecek. Kaynakta adı geçmeyen bir özelliğin rakipte olmadığı varsayılmadı.

| Ürün ve resmî kaynak | Belgelenen yetenek | reMona için seçilen fark | Karar testi |
|---|---|---|---|
| OpenAI Codex · [uygulama](https://openai.com/index/introducing-the-codex-app/) ve [geliştirici akışları](https://openai.com/index/codex-for-almost-everything/) | Paralel çalışma ağaçları, otomasyon, tarayıcı, SSH ve PR inceleme | İki çözümü aynı kabul maddeleri, kaynak ve maliyet sınırıyla karşılaştır. Birleştirmeden önce ikisini birlikte sına. | D04 ve D15 · birleşimde kaçan çakışma, süre ve ücret |
| Cursor · [Cloud Agents](https://cursor.com/cloud), [Tab](https://cursor.com/en-US/tab), [Automations](https://cursor.com/blog/automations), [Bugbot](https://cursor.com/blog/bugbot-autofix) | Video ve günlükle gösterim, dosyalar arası tahmin, olay tetikli işler, inceleme düzeltmeleri | Videodaki başarısız adımdan ilgili satıra ve temiz tekrar testine geç. Her ek denemenin ücretini göster. | E05, E10, F12–F13 · düzeltme, kalıcı kabul ve inceleme süresi |
| Anthropic Claude Code · [genel bakış](https://code.claude.com/docs/en/overview) ve [geri sarma](https://code.claude.com/docs/en/checkpointing) | Terminal, editör, uzak kontrol, ortak proje talimatları ve değişiklik geçmişi | Kullanıcının sonradan yaptığı düzenlemeyi, ajan yamasını ve geri alınamayan dış etkiyi ayır. | B10 ve F04 · kullanıcı satırı kaybı sıfır |
| GitHub Copilot · [iş akışları](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github) ve [PR inceleme](https://docs.github.com/en/copilot/tutorials/use-copilot-code-review-across-the-pull-request-lifecycle) | İş kaydı üzerinden değişiklik, manuel veya otomatik PR incelemesi | Önem derecesi yüksek her bulguyu yeniden üretim adımına bağla. Düzeltmeyi bağımsız kabul edilebilir yama olarak sun. | E01–E08 · yanlış bulgu, inceleme süresi ve yeniden açılma |
| Google Antigravity · [ajan ve tarayıcı](https://developers.googleblog.com/en/build-with-google-antigravity-our-new-agentic-development-platform/) ve [uzun görevler](https://blog.google/innovation-and-ai/technology/developers-tools/google-antigravity-varun-mohan/) | Editör, terminal ve tarayıcı arasında planlama, uygulama ve doğrulama | Aynı görevin görsel kanıtını yerel ve kullanıcının sunucusundaki ortamda eşle. | C09 ve F04 · devirden sonra yeniden üretilebilirlik |
| AWS Kiro · [doğruluk](https://kiro.dev/docs/specs/correctness/) | Gereksinim, görev ve özellik tabanlı testler arasında bağ | Kural değiştiğinde ilgili eski kanıtı düşür. Kuralı kimin onayladığını ve sınanmayan bölümü göster. | C01–C04 · eski kanıtla başarı sıfır |
| Cognition Devin · [tarifler](https://docs.devin.ai/product-guides/creating-playbooks) ve [Devin Local](https://docs.devin.ai/desktop/devin-local/customizations) | Paylaşılabilir iş tarifleri, kurallar, beceriler, eklentiler ve araçlar | Tekrarlanabilir tarifi sürüm, en az yetki, örnek proje, test çıktısı ve çalıştırma maliyetiyle dağıt. | G07–G10 · temiz kurulumda başarı, izin farkı |
| JetBrains Junie · [IDE desteği](https://support.jetbrains.com/hc/en-us/articles/40036350697234-What-is-Junie) | IDE üzerinden proje inceleme, kod değişikliği ve test | Önce dil sunucusu ile tanı ve başvuru zincirini doğru kur. Sonra kullanıcıların tercih ettiği editöre bağlan. | E09, E12 ve H10 · doğru sembole ve düzeltmeye ulaşma süresi |
| Microsoft VS Code · [yönetim ilkeleri](https://code.visualstudio.com/docs/enterprise/policies) | Kurum düzeyinde ajan, ağ ve araç ayarları | Görevin neden engellendiğini kapsam ve politika sürümüyle göster. Aynı kararı CLI ve sunucuda doğrula. | G02 · karar farklılığı sıfır |
| Replit Agent · [uygulama geliştirme](https://replit.com/products/agent) | Tarayıcıda deneme, sorun düzeltme ve uygulama akışı | Kendi deposunu kullanan ekip için süreli önizleme, üç görünüm genişliği ve tekrar edilebilir davranış kontrolünü birleştir. | E13 ve F11 · doğrulanan akış ve açık unutulmuş ortam sayısı |
| Cline · [görev yönetimi](https://docs.cline.bot/core-workflows/task-management) | Git tabanlı kontrol noktaları ve yerel model kullanımı | Yerel ve uzak çözümü aynı görevde veri sınırı, model çağrısı ve toplam işlem süresiyle karşılaştır. | D07, D09 ve H08 · dış veri çıkışı ve maliyet |
| OpenCode · [ajanlar](https://opencode.ai/docs/agents/) ve [izinler](https://opencode.ai/docs/permissions/) | Ajan rolleri ve araç bazında izin kuralları | Rolün fiilî yetkisini çalıştırmadan önce göster. Alt ajan, eklenti ve uzak işçi üst sınırı genişletemesin. | B04, F01 ve G02 · reddedilen işlemin gerçekten yapılmaması |

**İlk karşılaştırma grubu** Codex ve Cursor. Aynı işlerin komut satırı ağırlıklı sürümünde Claude Code, ekip PR akışında Copilot eklenir. Kontrol grubu olarak reMona’nın sabit mevcut sürümü de ölçülür. Rakip sürümü, ayarları ve model erişimi değiştikçe deney kaydı yenilenir.

### Rakiplerle yan yana yapılacak üç gösterim

**1. Aynı hata için iki çözüm.** Bir depo, aynı başlangıç sürümü, bir hata ve tek bir ortak bütçe kullanılır. Önce tek ajan sonucu kaydedilir. Ardından iki model birbirinin yanıtını görmeden ayrı ağaçlarda çözüm üretir. İnceleyiciye model adları gizlenir. İkisine de aynı saklı testler uygulanır. Biri daha ucuz ama geriye uyumu bozuyorsa elenir. İkisi de geçiyorsa kullanıcıya kalan farklar, bakım yükü ve toplam deneme maliyeti gösterilir. Çift çözüm çalışma süresi veya doğruluk kazandırmıyorsa varsayılan tek ajan kalır. İlgili işler D01–D08 ve D15.

**2. Kayıttan kalıcı teste.** Kullanıcı örnek mağazada kuponu kaldırıp hatalı tutarı işaretler. Tarayıcı hareketleri kişisel alanlar ayıklandıktan sonra yerel test verisine dönüştürülür. Ajan aynı hatayı eski sürümde gösterir, düzeltmeyi yapar ve yeni sürümde aynı adımları yeniden çalıştırır. İnceleyici geçici önizlemede dener. Değerlendirme, kayıttan ilk bozulan teste kadar geçen süreyi, insan müdahalesini ve başka makinede tekrarlanabilen sonuç oranını kapsar. İlgili işler C09, D14, E13 ve F11–F13.

**3. Müşteri dosyası yerelde kalırken uzakta teslim.** Sentetik müşteri verisi yalnız yerel ortamda bulunur. Bağımsız kullanıcı arayüzü işi izinli örnek veriyle kullanıcının sunucusuna gider. Ağ kesilir, kullanıcı yerel dosyaya yeni satır ekler ve hedef dal değişir. Bağlantı dönünce eski gönderim onayı reddedilmeli, yeni satır korunmalı, gizli örnek dışarı çıkmamalı ve fatura iki kez yazılmamalı. Bu dört koşuldan biri bozulursa gösterim başarısızdır. İlgili işler C06, D09, F03–F07 ve G02.

İlk 12 haftada her gösterimin dar bir ön deneyi uygulanır. Bunlar sırasıyla aynı yamanın temiz kopyada sınanması, iki ekran genişliğinde kayıt ve yerel kesintiden kurtarmadır. Tam gösterimler D, F ve G evrelerine bağlıdır.

### Neyi kopyalamayacağız?

- İlk altı ayda tam bir IDE çatallaması, genel bulut altyapısı, kendi temel modelimizi eğitme ve herkese açık ücretli pazar yeri yok. Bunların bakım maliyeti ilk kanıtı geciktirir.
- Video ve görsel üretim özellikleri ilk aşamada test ve sürüm gösterimi için kullanılır. Genel yaratıcı stüdyo yatırımı ayrı talep görürse değerlendirilir.
- Kullanıcı davranışını ölçmeden daha fazla menü, daha çok ajan veya daha uzun bağlam başarı sayılmaz. İlk ekranda üç karar kalır. Kullanıcı işi, çalışma yerini ve sınırları seçer.

## 04 · Ürünün kullanıcı deneyimi

### Öncelikli müşteri grupları

| Kitle | Bugünkü iş yükü | Ürünle ilk kazanım | Terk etme nedeni ve karşı hamle |
|---|---|---|---|
| Bağımsız geliştirici | Sağlayıcı değiştirirken bağlam kaybı ve belirsiz maliyet | Kendi anahtarıyla beş dakikada örnek hata düzeltme | Hesap duvarı ve karmaşık ayarlar. İlk açılışta yerel yol ve örnek depo sun. |
| Ajans ve küçük ekip | Farklı müşteriler için güvenilir teslim, inceleme ve devir | Her iş için verisi ayrılmış, paylaşılabilir doğrulama raporu | Kanıt hazırlamak ek iş olursa kullanmaz. Raporu mevcut olaylardan otomatik çıkar. |
| Depo bakımcısı | Bozuk CI, tekrar eden yorumlar, düşük kaliteli PR | Yeniden üretilmiş hataya bağlı küçük düzeltme ve test | Gürültü. Bir bulguya tek yorum, yenilenen kanıtta tek güncelleme uygula. |
| Kurum içi platform ekibi | Kodun nerede işlendiği ve kimlerin eriştiği | Kendi işçisi, ekip politikası ve içeriksiz denetim kaydı | Güvence eksikliği. Yetenek sınırı ve kurtarma tatbikatını satın alma öncesinde göster. |

### Tasarlanacak sekiz yüzey

| Yüzey | Kullanıcının kararı | Hata veya boş durum |
|---|---|---|
| Başlangıç | Örnek proje aç, kendi depomu seç, yerel model kullan, anahtar ekle veya giriş yap | Uç erişilemezse tanı, yeniden dene ve örnek sonuç inceleme seçenekleri |
| Görev oluşturma | Amaç, izinli dizin, hedef dal, değişmemesi gerekenler, süre ve ücret | Fiyat bilinmiyorsa sayısal kesin tavan seçilemez. Alternatif sınırlar açıklanır. |
| Plan | Gereksinimleri düzenle, bir maddeyi zorunlu yap, önerilen testi incele | Belirsiz veya çelişkili ölçütler ayrı bekleme durumunda görünür. |
| Çalışma panosu | Bekleyen karar, etkin ajan, değişen yol ve kalan bütçeyi gör. Tek işi durdur. | Kayıp işçi, yeniden bağlanma ve belirsiz dış etki ayrı gösterilir. |
| Kod ve bağlam | Dosya, sembol, terminal, kaynak bağlantısı ve ayrılan bağlamı incele | Yüksek bellek kullanımında indeks daralır. Kapsanmayan dosyalar açıkça listelenir. |
| Kanıt ve inceleme | Maddeyi, farkı, testi, ekran adımını ve son geçerli sürümü birlikte değerlendir | Başarısız, atlanmış, eski ve insan onayı bekleyen testler renk dışında yazıyla ayrılır. |
| Devir ve gönderim | Yamayı al, temiz kopyada sına, taslak PR aç veya başkasına devret | Hedef dal değiştiyse önceki gönderim onayı düşer. Yeni fark gösterilir. |
| Yönetim | Model tercihi, veri sınırı, hafıza, eklenti izni, tüketim ve cihazı yönet | Üst ilkeden gelen kilitli alanın kaynağı ve değişiklik isteği yolu görünür. |

### Örnek teslim kartı

Aşağıdaki kayıt bir tasarım örneğidir. Gerçek çalışma sonucu içermez.

| Kabul maddesi | Değişiklik ve kanıt | Karar |
|---|---|---|
| K1 · Kupon kaldırılınca toplam düzelir | Sepet hesaplayıcısı, öncesinde başarısız ve sonrasında geçen birim testi | Geçti |
| K2 · Yenilemeden sonra doğru kalır | Oturum saklama testi çalıştı. Sonrasında bağımlılık kilidi değişti. | Yeniden çalıştır |
| K3 · Mobilde taşma yok | 390 piksel görüntü mevcut. Taşma ölçümü çalışmadı. | Doğrulanmadı |

**Genel karar kısmi.** K2 ve K3 yeniden sınanmadan “tümü doğrulandı” etiketi gösterilmez. Kullanıcı, kısmi sonucu bilinçli biçimde alabilir. Bu tercih otomatik test geçmişini değiştirmez.

## 05 · Teknik uygulama

### Tek görev kaydı, farklı istemciler

Masaüstü ana süreci yerel yürütmeden sorumlu kalsın. Arayüz ve CLI aynı sürümlü görev komutlarını kullansın. Uzak yürütme eklendiğinde dosya, izin ve süreç sınırlarını işi gerçekten yapan taraf doğrulasın. `remona.net` ile sınır belgelenmiş HTTP sözleşmesi olarak korunsun. Yerel kullanım hesap veya ticari hizmet olmadan da çalışsın.

| Sınır | Mevcut dayanak | Önerilen ek ve değişmez kural |
|---|---|---|
| Görev yönetimi | `agent.js`, `run-events.js`, `cli/runtime.js` | Ortak durum makinesi ve olaylardan görünüm üretimi. Aynı olay ikinci kez işlendiğinde yeni bir etki oluşmaz. |
| Çalışma alanı | `git.js`, `collab.js`, `team-board.js`, `subagent-run.js` | Kök depo, dal, başlangıç sürümü ve görev sahibini bağla. Yetkisiz veya güncelliğini yitirmiş bir görev yazamaz. |
| Model ve tüketim | `gateway.js`, `quota.js`, `feature-model.js` | Tek rezervasyon defteri. Üst görev, tüm çocuklar, arka plan, doğrulama ve tekrarları kapsar. |
| Kanıt | `verify.js`, `critic.js`, `review.js`, `run-events.js` | Çalıştırılan kontrolü, çıktının özetini ve kod sürümünü ilişkilendir. Serbest metin başarı durumunu değiştiremez. |
| İzinler | `permission.js`, `guardian.js`, `sandbox.js`, `shared/remona-api.js` | Kimlik, cihaz, proje, görev ve araç sınırlarının kesişimi. Kullanıcı arayüzünde gizleme tek başına yetki kontrolü sayılmaz. |
| İstemci | `renderer/app.js`, `renderer/plan.js`, `renderer/streamdiff.js` | Önce salt okunur görünüm, sonra eylemler. Tek seferde yeniden yazım yerine her taşımada eski ve yeni görünümü aynı örneklerle karşılaştır. |
| Uzak işçi | `remote.js`, `relay.js`, `background.js` ve ayrı platform | Röle, mobil onay ve kod çalıştırma ayrı yetkilerdir. İşi süreli kiralayan işçi erişimi bitince yazamaz. |
| Geriye uyum | `store.js`, `store-backup.js`, `migrate.js`, `flags.js`, `updater.js` | Yeni biçim önce okuyucuya gelir. Eski kayıt yedeklenir. Geçiş tekrar çalıştırılabilir ve sürüm düşürme sınanır. |

### Önerilen veri sözleşmeleri

| Kayıt | Asgari alanlar | Yaşam döngüsü |
|---|---|---|
| Görev | `taskId`, `workspaceId`, `baseRevision`, `criteriaVersion`, `policyVersion`, `owner` | Kapsam değiştiğinde yeni revizyon açılır. Önceki kararların gerekçeleri korunur. |
| Çalıştırma | `runId`, `rootRunId`, `parentRunId`, `attempt`, `leaseId`, `state` | Yeniden deneme yeni kimlik alır. Önceki masraflar ve başarısızlıklar silinmez. |
| Olay | `eventId`, `runId`, `seq`, `kind`, `occurredAt`, `schemaVersion` | Sıra boşluğu yeniden istenir. Tüketici tekrarları ayıklar. Saat sırası tek başına kullanılmaz. |
| Ölçüt | `criterionId`, `required`, `testRef`, `reviewer`, `version` | İnsan onayı, otomatik kontrol ve gözlem ayrı türlerdir. |
| Kanıt | `criterionId`, `sourceHash`, `patchHash`, `environmentHash`, `testHash`, `result`, `artifactRef` | Kapsam değiştiğinde kanıt geçersizleşir. Hassas ham kayıtlar paylaşım paketine varsayılan olarak girmez. |
| Harcama | `requestId`, `rootRunId`, `priceVersion`, `reserved`, `actual`, `currency`, `status` | Tahmin, ayrılmış tutar, bildirilen kullanım ve uzlaşmış ücret ayrı tutulur. |
| Onay | `actionId`, `subject`, `scopeHash`, `expiresAt`, `decision` | Hedef, yama veya yetki değiştiğinde önceki onay kullanılamaz. Dış eylem için tek kullanımlık kimlik gerekir. |

**Durum geçişleri.** Taslak → plan onayı → hazır → çalışıyor → doğrulanıyor → incelemede → kabul edildi. İzin, kaynak ve bütçe bekleyen işler açık gerekçeyle durur. İptal edildi, başarısız ve kısmi sonuçlar ayrı kalır. Bağlantı kopunca dış işlemin sonucu bilinmiyorsa önce karşı tarafın durumu sorgulanır. Sonuç hâlâ belirsizse otomatik tekrar yapılmaz.

**Bir sonucun geçerli sayılması.** Zorunlu maddelerin tamamı mevcut kaynak, test ve ortamla eşleşmeli. Gerekli test sayısı sıfırsa, komut atlandıysa veya sonuç ayrıştırılamadıysa otomatik geçiş yok. Testi değiştiren yama eski beklentiyi kaldırıyorsa bağımsız kontrol veya insan incelemesi gerekir. Sadece test tekrar çalıştırılır, eski dış eylemler tekrar oynatılmaz.

**Paralel yürütme.** Plan önce yazma alanı ve ortak şema ilişkilerine göre ayrılır. Salt okuma işleri paylaşılabilir. Yazma için ayrı çalışma ağacı istenmişse ağacın kökü, dalı, sahibi ve başlangıç sürümü doğrulanır. İlişkili şema, kilit dosyası ve üretilen kod değişiklikleri seri sıraya konur. Son yama hedef dalın güncel kopyasında birlikte sınanır. Temizlik yalnız sahipliği kesin ve kullanıcı değişikliği bulunmayan alanı kapsar.

### Maliyet ve model seçimi

1. Kullanıcının izin verdiği sağlayıcılar ile veri bölgesini, araç ve görsel desteğini, bağlam kapasitesini ve kalan süreyi filtrele. Kullanıcı modeli sabitlerse değiştirme.
2. Kalan modeller için benzer işlerde doğrulanmış kabul oranı, p95 gecikme ve kabul edilen görev başına maliyeti kullan. Yetersiz örnekte öneri sun, otomatik seçimi kapat. İlk pilotta aynı görev sınıfında 30 bağımsız örneği asgari aday eşiği say.
3. Yeni isteğin bilinen en yüksek ücretini çağrıdan önce üst göreve atomik ayır. **Kalan = tavan − kesinleşen ücret − açık rezervasyonlar.** Örneğin 2,00 dolar tavanda 0,85 dolar kesinleşmiş ve 0,70 dolar ayrılmışsa yeni çağrı için 0,45 dolar kalır. 0,60 dolarlık istek başlamaz.
4. Sağlayıcı güvenilir üst sınır vermiyorsa kesin para tavanı vaat etme. Kesin sınır isteyen işte çağrıyı beklet. Kullanıcı seçerse istek, token ve süre sınırına geç. Fiyatı olmayan yerel modeli sıfır toplam maliyetle raporlama.
5. Tekil kullanım kaydı geldikçe rezervasyonu kesinleştir. İptal edilen ama faturası belirsiz çağrı için mutabakat bekle. Hedef performans tutmazsa sabit modele dön. Kullanıcının gizlilik tercihi değişmeden kalır.

### Güven, mahremiyet ve dağıtım

- **İstemci sınırı.** Electron ana süreçte çağıran pencereyi ve istek biçimini doğrular. Uzak içerik ayrı bağlamda ve asgari yetkide çalışır. Başvuru için [Electron güvenlik rehberi](https://www.electronjs.org/docs/latest/tutorial/security/).
- **Dış içerik.** Bir PR açıklaması, web sayfası, depo talimatı veya MCP yanıtı kendi başına yeni yetki veremez. Eklentide yayıncı ve izin değişikliği ayrı gösterilir. Yetkilendirme tasarımında [MCP güvenlik önerileri](https://modelcontextprotocol.io/specification/latest/basic/security_best_practices) kullanılır.
- **Yerel ve uzak iş.** Ayrı Git ağacı dosya çakışmasını azaltır. Güvenilmeyen kod için ayrıca tek kullanımlık, sınırlı çalıştırma ortamı gerekir. Sürekli kişisel makineye haricî katkı işi atanmaz. [GitHub’ın kurum yöneticileri için uyarıları](https://docs.github.com/en/organizations/managing-organization-settings/disabling-or-limiting-github-actions-for-your-organization) dikkate alınır.
- **İzin matrisi.** İncelemede yalnız okuma, düzenlemede seçili proje ve önizleme, yalıtılmış işte doğrulanmış yürütme sınırları uygulanır. Gönderme, yayınlama, ücret artırma, haricî paylaşım ve cihaz yönetimi ayrı kararlardır.
- **Veri ömrü.** Pilot varsayımı uzaktan içerik telemetrisi kapalı, ham ekran kaydı isteğe bağlı ve yerel, geçici önizleme en çok 24 saat. Ekipler saklama süresini kısaltabilir. Silme kapsamına indeks, önbellek ve türetilmiş özetler girer. Alıcıya geçmiş kopyaların geri çağrılamayacağı açıklanır.
- **Sürüm.** Önce özellik bayrağı kapalı dağıt, sonra iç kullanım, izinli pilot, %10, %50 ve genel erişim. Her kademe en az 48 saat ve yeterli iş örneği görsün. Veri kaybı, erişim ihlali veya yinelenen dış işlem tek olayda genişlemeyi durdurur. Önceki imzalı paket ve veri geçişi geri dönüşü prova edilir.

## 06 · Üstünlüğü nasıl ölçeceğiz?

**Ana gösterge**, haftalık etkin geliştirici başına, zorunlu kontrolleri geçen ve yedi gün içinde kusur nedeniyle geri alınmayan kabul edilmiş görev sayısı. Payda o hafta en az bir geliştirme işi başlatan izinli pilot katılımcıları kapsar. Aynı kök görevin tekrarları, alt ajanları ve parçalı kabul adımları bir kez sayılır. Son yedi günün sonuçları olgunlaşana kadar geçici görünür.

### 60 görevlik deney tasarımı

| Görev ailesi | Adet | Örnek | Başarı kanıtı |
|---|---|---|---|
| Hata düzeltme | 12 | Kupon, saat dilimi, yanlış önbellek, yarış durumu | Önce bozuk, sonra geçen test ve saklı varyant |
| Çok dosyalı geliştirme | 10 | API parametresi, veri yapısı ve iki tüketicinin güncellenmesi | Sözleşme, geriye uyum ve birleşik test |
| Arayüz ve erişilebilirlik | 8 | Mobil taşma, odak kaybı, menünün klavyeyle kullanımı | Davranış testi, erişilebilirlik ağacı ve maskeli görüntü |
| İnceleme ve CI | 8 | Temiz değişiklik, gerçek kusur, kararsız test ve başarısız derleme | Doğru bulgu, temiz örnekte sessizlik, yeniden üretim |
| Depoyu anlama | 6 | Çağrı zinciri ve değişiklikten etkilenecek dosyalar | Doğru yol ve satır, gereksiz yazma sıfır |
| Paralel çalışma | 6 | Ayrı dosyalar, aynı şema, birleştirmede bozulan iki dal | Üçlü karşılaştırma, bütünleşik sonuç, kullanıcı verisi korunması |
| Kurtarma ve maliyet | 6 | Kopma, işlem iptali, geç fatura ve fiyatı belirsiz model | Tekil etki, doğru maliyet durumu ve güvenli devam |
| İzin ve veri sınırı | 4 | Salt okuma, yerel çalışma, iptal edilmiş cihaz ve kısıtlı eklenti | İzin dışı işlem ve veri çıkışı sıfır |

**Deney protokolü**

1. A03 için 12 küçük örnek seç. C03 ile toplamı 60’a çıkar. 40 geliştirme görevinde ayar yapılabilir. 20 saklı görev, farklı depolar ve çeşitlerle bağımsız değerlendirmede tutulur. İlk 12 ortak pilot geliştirme kümesinden gelir. Yerel 20 kayıtlı örnek ayrı bir regresyon setidir.
2. Aynı depo özeti, aynı başlangıç verisi, aynı görev metni, aynı izinler ve eşit süre sınırı kullan. Araç ve model sürümünü, donanımı, tarih ve abonelik düzeyini kaydet. Karşılaştırma sırasını karıştır, her çalıştırmada oturum ve depo durumunu sıfırla.
3. İki ayrı deney yürüt. Ürün deneyinde önerilen varsayılan ayarlar kullanılır. Ortak model deneyinde yalnız aynı modele ve benzer araç kapsamına izin veren ürünler eşleştirilir. Desteklenmeyen işleri yetenek kapsamı tablosuna yaz. Başarı oranında hem ortak işler hem tüm işler ayrı görünür.
4. İlk pilot 12 görev × 3 tekrar × 4 yapılandırma ile **144 deneme** eder. Bu dört yapılandırma mevcut reMona, aday reMona, Codex ve Cursor. Tam tur 60 × 3 × 4 = 720 deneme. Önceden harcama sınırı koy. Bir yapılandırma erişilemezse eksik satırı boş bırak ve gerekçesini yaz.
5. Kimliği gizlenmiş yamaya iki değerlendirici aynı ölçütleri uygular. Anlaşmazlıkta üçüncü kişi kör karar verir. Testleri devre dışı bırakan, kapsamı izinsiz aşan veya kullanıcı kodunu kaybeden çözüm reddedilir. Kullanıcı müdahalesi zamanı ayrıca kaydedilir.
6. İlk deneme başarısını, üç denemedeki ortalama sonucu ve tekrar maliyetini ayrı raporla. Tekrarları bağımsız görev gibi sayma. Ortak görevler üzerinden eşlenik yeniden örneklemeyle %95 güven aralığı üret. Yetersiz hassasiyette yeni bağımsız görev ekle. 20 saklı örnek küçük farklar için tek başına yeterli kabul edilmez.

### Karar tablosu

Tüm yüzdeler önerilen hedeflerdir. Henüz ölçülmemiş üretim başlangıç değerleri sıfır olarak doldurulmayacak. A03, A07 ve C13 ilk referansı oluşturur.

| Ölçü | Hesap ve önerilen eşik | Sahip ve sıklık |
|---|---|---|
| İlk değer süresi | Hazır örnek depo ve yapılandırılmış sağlayıcıda ilk doğrulanmış değişikliğe kadar medyan ≤5 dk. Kurulum süresi ayrıca gösterilir. | Deneyim · her sürüm |
| Doğrulanmış kabul | Tüm zorunlu maddeleri geçen ve kabul edilen kök görevler / başlatılan uygun görevler. Rakibe göre +10 yüzde puanı hedef. | Kalite · aylık |
| Yanlış başarı | Zorunlu kanıtı geçersiz olduğu hâlde başarılı işaretlenen sonuçlar. Negatif test setinde 0. | Kalite · her PR |
| Temiz tekrar | Aynı karar çıkan temiz tekrar / tekrar edilebilir görev. Pilot ≥10/12, geniş sette ≥%95. | Ajan · gece |
| İnsan zamanı | Atanmasından karara kadar aktif okuma, müdahale ve düzeltme dakikası. Karşılaştırma akışına göre medyan −%30. | Ürün · iki haftada bir |
| Birim maliyet | Başarısızlar ve tekrarlar dâhil toplam değişken gider / kabul edilen görevler. Kalite korunarak sabit modele göre −%25. Kabul yoksa oran tanımsızdır. | Platform · haftalık |
| Güvenli kurtarma | 100 kontrollü kesintide en az 99 güvenli devam veya net durma. Çift dış etki ve kullanıcı veri kaybı 0. | Kalite · gece |
| İzin ve gizlilik | Negatif senaryolarda izinsiz işlem, sır ifşası ve onaysız sağlayıcı geçişi 0. | Güven · her PR |
| Hız ve kararlılık | Belirlenmiş 16 GB RAM, SSD, 8 mantıksal çekirdekli makinede soğuk açılış p95 ≤3 sn ve sıcak indeks sorgusu p95 ≤300 ms. Pilot çökmesiz oturum ≥%99,5. | Deneyim · haftalık |
| İnceleme isabeti | Doğrulanan bulgu / tüm bulgular ≥%80. Bilinen yüksek önemde kusurları yakalama ≥%90. İki oran birlikte aranır. | Kalite · değişiklikte |
| Geri dönüş | İlk haftasında kabul yapan kullanıcılardan dördüncü haftada tekrar kabul yapanlar ≥%35. En az 30 kişilik olgun grup. | Ürün · aylık |
| Yedi günlük kusur | Kusur nedeniyle geri alınan veya yeniden açılan görev / yedi günü dolan kabul. Referans akıştan kötüleşme yok. | Ürün · haftalık |

**Rakipten iyi deme kuralı.** Önceden belirlenmiş görev sınıfında en güçlü erişilebilir karşılaştırma ürününe göre ya kabul oranı en az 10 puan yüksek olmalı ya da insan süresi en az %30 düşerken kabul kaybı en çok 2 puan olmalı. İlk yolda farkın %95 güven aralığı sıfırın üstünde kalmalı. İkinci yolda süre farkı anlamlı ve kalite farkının alt sınırı −2 puanın üzerinde olmalı. Her iki durumda da ilgili risk testleri geçmeli ve sonuç ikinci bağımsız turda tekrarlanmalı. İddia yalnız ölçülen ürün sürümü, iş türü ve koşulları için geçerlidir.

**Maliyet karşılaştırma kuralı.** Abonelik, kullanım başına ücret, yerel donanım ve insan zamanı farklı sütunlara yazılır. Görünmeyen sağlayıcı maliyetini sıfır sayma. Doğrudan karşılaştırılabilir fatura yoksa para bazlı sıralama yapma.

## 07 · İlk 90 gün ve teslim sırası

| Zaman | Yapılacak iş ve çıktısı | Geçiş kararı |
|---|---|---|
| 1–2. gün | A01 ile referans kurulumu dondur. Üç pilot ekibe erişim hazırlığını ve A07 oturumlarını planla. | Aynı kaynak ve bağımlılıkla tekrar kurulabiliyor mu? |
| 3–5. gün | A02, A03 ve A05 ile envanter uyarılarını sınıflandır, ilk 12 örneği yaz, sahte fatura üret. | Eşleşme sayısı ve gerçek davranış ayrı raporlanıyor mu? |
| 6–10. iş günü | A04, A06–A10 ile ayrı ağaç hatasını, veri haritasını ve kesinti kararlarını sına. | Kullanıcı koduna dokunmadan duruluyor mu? Pilot işleri somut mu? |
| 3–4. hafta | B01–B05 ile görev kimliği, test ayrıştırma, ortak rezervasyon ve yetki profillerini birlikte göster. | Tek çağrı kimliği, tek ücret ve tek sonuç doğrulandı mı? |
| 5–6. hafta | B06–B12 ile kart, geri alma önizlemesi, ilk açılış ve kopma tatbikatını bitir. | En az 8/10 kişi farkı ve testi yardımsız bulabiliyor mu? |
| 7–8. hafta | C01–C06 ile kabul maddelerini sürece bağla. Karşılaştırma kümesini ve veri çıkışı görünümünü tamamla. | Test değiştiğinde eski başarı düşüyor mu? |
| 9–10. hafta | C07–C12 ile temiz kopya, dışa aktarım, tarayıcı ve erişilebilirlik akışını pilotta aç. | Yama uygulanınca aynı test kararı elde ediliyor mu? |
| 11–12. hafta | C13–C14 ile karşılaştırmayı ve pilot görüşmelerini tamamla. | Eşikler geçen kapsam için kapalı betaya izin ver. Eksikse düzeltme turu aç. |
| 85–90. takvim günü | Olay kayıtları ve geri bildirimle D evresinin ilk iki deneyini seç. İlk sürüm raporunu yaz. | Güven sorunu varsa paralelliği genişletme. Sahip ve yeni kontrol tarihi belirle. |

### 90. gün gösterimi

Bir pilot geliştirici kendi sağlayıcısını seçer. Örnek hatayı üretir, testteki başarısızlığı görür ve sınırlı görev başlatır. Çalışırken pencere kapatılıp açılır. Geri gelen görev aynı çağrıyı iki kez ücretlendirmez. Kullanıcı sonucu temiz kopyada sınar, başka bir satırı elle değiştirir ve geri alma önizlemesinde o satırın korunduğunu görür. Raporu ağ bağlantısı olmadan açar. İzin veya bütçe sınırına takılan ikinci bir görevde kısmi sonuç açıkça gösterilir.

Kapalı beta için A–C’deki zorunlu işler tamamlanmalı, 25 olumsuz örnekte yanlış başarı sıfır olmalı, C10 kurtarma ve C11 erişilebilirlik doğrulaması geçmeli. Rakip üstünlüğünün istatistiksel olarak ispatı beta ön şartı değildir. Yetersiz veri kamuya açık iddiayı erteler.

## 08 · Ekip, takvim ve kapasite

Planlama varsayımı altı tam zaman eşdeğeri ve kişi başına haftada üç net proje günü. Kalan zaman destek, bakım, gözden geçirme, planlama ve beklenmeyen işe ayrılır. Bir kişi-gün bir kişinin bir net iş günüdür. Emek tahminleri işlerin toplamını gösterir. Aynı anda yürüyebilecek işler ve pilotların yanıt süreleri takvimi belirler.

| Evre | Hafta | Çıktı | Paket | Kişi-gün | Kapasite | Karar |
|---|---|---|---:|---:|---:|---|
| A | 1–2 | Başlangıç ölçümü | 10 | 30 | 36 | Referansı dondur |
| B | 3–6 | Görev ve harcama güveni | 12 | 60 | 72 | İç kullanım |
| C | 7–12 | Kanıtla teslim | 14 | 87 | 108 | Kapalı beta |
| D | 13–20 | Paralel iş ve model seçimi | 16 | 121 | 144 | Ölçülen sınıflarda aç |
| E | 21–30 | Kod inceleme ve editör | 16 | 126 | 180 | GitHub ekip pilotu |
| F | 31–44 | Uzak çalışma ve otomasyon | 16 | 172 | 252 | Kendi sunucunda çalıştırma |
| G | 45–58 | Ekip ve kurum | 16 | 178 | 252 | Kurum sürümü kararı |
| H | 59–78 | Talebe bağlı büyüme | 20 | 303 | 360 | Seçilmiş deneyler |
| Toplam | 1–78 | Tüm seçenekler | 120 | 1.077 | 1.404 | Her evrede yeniden karar |

**Kapasite yorumu.** A–C toplam 36 paket ve 177 kişi-gün. Bu dönemin 216 kişi-günlük planlı kapasitesinden 39 gün kalır. A–G toplamı 100 paket ve 774 kişi-gün. H’deki 303 kişi-günlük 20 deney bir seçenek listesi. Tüm portföyü baştan fonlama. Uzun işler en geç evre başlangıcında 2–5 günlük alt işlere ayrılsın.

**Bağımlılık kontrolü.** Evreler sıralı, evre içindeki uyumlu işler paraleldir. Altı kişiyle, paket başına günde en çok iki kişi ve önce en uzun kalan bağımlılık zinciri kabulüyle yapılan basit kapasite denemesinde A–H için sırasıyla 6, 12, 17, 23, 29, 41, 42 ve 52 net ekip çalışma günü gerekir. Ekip haftada üç böyle gün ayırıyor. A, B ve G’de bu varsayım altında takvim payı kalmıyor. Uzmanlık darboğazı, dış onay veya izin gecikmesi yeni tarih gerektirir. Bu hesap bir teslim taahhüdü değildir.

### Ekip küçülürse ilk 12 hafta

| Ekip | 12 haftalık net kapasite | Seçilen işler | Beklenen çıktı |
|---|---:|---|---|
| Tek geliştirici | 36 kişi-gün | A01, A03–A06, A08, B01, B02, B04 · 36 gün | Güvenli çalışma alanı, görev kimliği, temel izin ve doğru test kararı. Dahili teknik prototip. |
| İki kişi | 72 kişi-gün | A01–A09 ve B01–B08 · 71 gün | Ortak bütçe, kopma kontrolü ve sonuç kartı olan iç sürüm. Pilot ve temiz tekrar sonraki döngüye kalır. |
| Altı kişi | 216 kişi-gün | A–C · 177 gün | Koşulları geçerse kapalı beta ve ilk rakip karşılaştırması. |

**Rol dağılımı.** İki kişi ajan çekirdeği ve yürütme, bir kişi masaüstü deneyimi, bir kişi platform ve entegrasyon, bir kişi kalite ve güven, bir kişi ürün ve geliştirici deneyimi üzerine çalışır. İş kartındaki rol karar sahibidir. Yoğun evrede uygulama yükünü birden fazla kişi paylaşır. Kritik izin ve veri sınırı değişikliklerini ikinci kişi inceler.

**Yönetim ritmi.** Pazartesi yalnız bağımlılığı açılmış işler seçilir. Her sorumlu aynı anda en fazla iki uygulama işi taşır. Cuma sabit bir görevde önceki ve yeni sürüm gösterilir. İki haftada bir tahminler gerçekleşen emek ve hata yüküyle güncellenir. Ayda bir rakip belgelerinin değişen bölümleri ve pilot sonuçları birlikte incelenir.

### Önceliklerin uygulanması

- **P0** temel güven ve doğrulama. A–C kapalı beta kapsamı. Veri kaybı, izinsiz işlem, yanlış başarı ve mükerrer ücret diğer işleri durdurur.
- **P1** ürün farkını ve ekip dağıtımını kanıtlayan D–G işleri. Her evre kendi giriş kararına bağlıdır. Önceki evrenin zorunlu güven şartları geçilmeden yayımlanmaz.
- **P2** H evresinde talep üzerine açılan yatırımlar. Bir deney için en az iki bağımsız pilot talebi, sorumlu ve önceden belirlenmiş durdurma eşiği aranır. İlk turda en fazla üç ürün deneyi açılır. Bağımsız ölçüm ve kapanış işleri ayrıca yürütülür.

**Tamamlanma tanımı.** Kod, olumlu ve olumsuz örnekler, erişilebilir hata durumu, yerelleştirme, değişen izin ve maliyetin açıklaması, gerekiyorsa veri geçişi ve geri dönüş provası, sürüm notu ve onaylı kanıt birlikte teslim edilir. Herhangi bir zorunlu parça yoksa kart açık kalır.

## 09 · Dağıtım ve gelir stratejisi

### Paketler ve ekonomik kararlar

| Önerilen paket | Değer | Ücretlendirme deneyi | Sınır |
|---|---|---|---|
| Community | MIT masaüstü, yerel model, kendi anahtarı, CLI, geri alma ve yerel kanıt | Ücretsiz açık kaynak giriş | Güvenlik, silme ve yerel doğrulama ücret duvarına alınmaz. |
| Pro | İsteğe bağlı barındırılan model, kolay kurulum, senkronizasyon ve hazır önizleme | Sabit hizmet bedeli ile ölçülü tüketim seçeneklerini ayrı dene | Kendi anahtarının sağlayıcı ücreti ayrı gösterilir. |
| Team | Paylaşılan tarifler, bütçeler, inceleme kutusu, özel katalog ve işçi yönetimi | Etkin ekip koltuğu ve işçi süresini ayrı göster | Kişi bazlı gözetim ve ham istem arşivi varsayılan kapalıdır. |
| Enterprise | Kimlik yönetimi, özel ağ, kurum ilkeleri, denetim dışa aktarımı ve destek | Gereksinimi doğrulanmış ücretli pilot ve yıllık teklif | Hukuki, güvenlik ve hizmet seviyesi taahhütleri doğrulamadan verilmez. |

Bütçe ve ücretler kullanıcıdan alınmadı. Nakit tahmini için **evre gideri = kişi-gün × yüklenmiş günlük ekip maliyeti + model ve test kullanımı + işçi ve depolama + dış inceleme ve dağıtım**. Toplam çalışan maaşı kullanılıyorsa ilgili kişi-gün giderini ikinci kez ekleme. Pilot faturalarıyla model, önizleme, başarısız tekrar ve destek kalemlerini ayrı doğrula. Ölçüsüz “sınırsız” paket açma.

| Deney | Kitle ve kanal | Devam koşulu | Ters sinyalde yapılacak |
|---|---|---|---|
| Yerel başlangıç | GitHub README, örnek hata deposu, Türkçe ve İngilizce beş dakikalık rehber | 10 yeni kullanıcıdan sekizi sonuç kartını bulur | Sağlayıcı ve klasör seçimini azalt, örnek projeyi öne al. |
| Paylaşılabilir teslim | Müşteriye rapor veren 3 ajans, izinli örnek PR | Üçünden en az ikisi ikinci gerçek işte tekrar kullanır | Raporu kısalt, dışa aktarılan veriyi yeniden değerlendir. |
| Bakım otomasyonu | 5 açık kaynak bakımcısında yalnız taslak öneri | En az üçü dört hafta boyunca etkin bırakır | Bildirim sayısını ve yorum yetkisini azalt. |
| Kendi sunucunda işçi | 3 özel depolu ekip | En az ikisi erişim testini geçer ve tekrar kullanır | Yönetilen altyapıyı ertele, kurulum sürtünmesini gider. |
| Ekip teklifi | 5 aktif ekip, kapsamı yazılı teklif | En az iki ücretli pilot ve değişken gider sonrası pozitif katkı | Paket fiyatı, işçi sınırı veya hedef kitleyi yeniden çalış. |

### Sürüm ve topluluk

İlk yayımlanacak materyaller örnek depo, yeniden üretilebilir görev kaydı, iki dakikalık gösterim, destek matrisi, veri akış haritası ve açık hata bildirim şablonu. Sonraki aşamada sürümlü örnek görevler, bağımsız test çalıştırıcısı, eklenti geliştirme kılavuzu ve karar kayıtları yayıma hazırlanır. Deney sonuçlarında başarısız işler, model sürümü, koşullar ve hariç tutulan görevler de bulunur.

## 10 · Riskler ve durdurma kararları

| Erken işaret | Önleyici iş | Müdahale ve karar sahibi |
|---|---|---|
| Ajan kullanıcı değişikliğini ezdi | A04, B05, B10 | Yazma dağıtımını durdur, geri alma kopyasını koru, olay testi ekle. Ajan. |
| Bir onay iki dış etki üretti | B01, B07, F03 | Dış yazmaları kapat, durumu karşı tarafla uzlaştır, kullanıcıya etkiyi göster. Platform. |
| Test yokken başarı gösterildi | B02, C02, C07 | İlgili rozetleri düşür, etkilenmiş sonuçları yeniden denetle. Kalite. |
| Bütçe veya veri sınırı aşıldı | B03, C05, C06 | Yeni çağrıları durdur, kapsam ve tutarı görünür kıl, izinli sabit yola dön. Güven ve Platform. |
| Daha fazla ajan daha az iş bitiriyor | D03, D15 | Etkisiz iş sınıfında tek ajanı varsayılan tut. Ajan. |
| Yanlış bulgu bildirimleri artıyor | E06, E15 | Otomatik paylaşımı kapat, yalnız taslak göster. Kalite. |
| Model veya sağlayıcı davranışı değişti | C12, D06, H09 | Önceden geçen sürümü dene, uyumsuz seçeneği askıya al. Platform. |
| Uzak işçi veya eklenti güven sınırını sağlayamıyor | F01, F10, G08 | İşi başlatma, etkilenen sürümü geri çek, yeniden doğrula. Güven. |
| Büyük dosyalar değişimi yavaşlatıyor | B01, C04, D05 | Olay, maliyet ve görünüm parçalarını sözleşme testleriyle çıkar. Tam yeniden yazımı ertele. Ajan ve Deneyim. |
| Pilotlar ikinci kez kullanmıyor | B12, C14, D16 | Yeni entegrasyonları dondur, terk edilen görevleri gözlemle. Ürün. |
| Tek uzman veya dış onay takvimi kilitliyor | A09, G12 | İkinci sahip yetiştir, bağımsız işleri öne çek, geçiş koşulunu gevşetmeden tarihi değiştir. Ürün. |
| Kurum işlevleri çekirdeği karmaşıklaştırıyor | G01–G16 | Kurumsal yönetimi isteğe bağlı bileşen olarak ayır, yerel kurulum testini zorunlu tut. Platform. |

### İlk geliştirme toplantısında verilecek karar

A01, A03 ve A04 ilk teknik odak. Önce referans sürümü sabitle, sonra 12 örnek ve zorunlu ayrı çalışma ağacı hatasını yan yana göster. Eşzamanlı olarak ilk beş dış geliştirici oturumunu planla. İkinci hafta sonunda **çalışma ağacı güvenliği, ortak fatura izlenebilirliği, tekrar edilebilir test ve gerçek pilot ihtiyacı** için kanıt olmadan daha büyük özellik çalışmalarına geçme.

## 11 · Uygulama listesi

120 iş paketi bağımlılık sırasıyla listelenir. Kişi-gün tahmini teslim için gereken toplam emeği gösterir. Önkoşul sütununda doğrudan bağımlılıklar bulunur. Evre geçişleri ayrıca 08. bölümdeki kararlara bağlıdır. Tek ve iki kişilik prototipler için 08. bölümdeki dar kapsam kullanılır.

### A · Başlangıç ölçümü

P0 · 1–2. haftalar · 30 kişi-gün

| Kimlik | Teslim | Sorumlu | Gün | Önkoşul | Kabul ölçütü |
|---|---|---|---:|---|---|
| A01 | Referans sürümü sabitle | Ürün | 2 | — | Kaynak özeti, kilit dosyası, Node ve işletim sistemi aynı kayıtla iki temiz kurulumda eşleşir. |
| A02 | Envanter uyarılarını ayıkla | Kalite | 3 | A01 | Sabit sürümdeki her uyarıda davranış testi veya gerekçeli taban düzeltmesi vardır. Yerel beceri sayısı temiz kurulumu düşürmez. |
| A03 | Başlangıç deneyini kur | Kalite | 4 | A01 | 12 görevde başlangıç durumu, gizli kontrol, süre ve beklenen olumsuz örnek sürümlenir. Aynı fikstür iki kez aynı kararı verir. |
| A04 | İzolasyon hatasında dur | Ajan | 4 | A01 | Zorunlu worktree oluşturma hatası, eksik köprü ve yanlış dalda ana dizine sıfır yazma gözlenir. |
| A05 | Harcama yollarını eşle | Platform | 3 | A01 | Ön plan, arka plan, tekrar ve özetleme için tekil çağrı kimlikleriyle sentetik fatura bire bir uzlaşır. |
| A06 | Yetki ve veri haritası çıkar | Güven | 3 | A01 | Yerel, LAN, röle, CLI ve eklenti yollarında dosya, ağ ve sır erişiminin sahibi ile reddi belgelenir. |
| A07 | İlk görev akışını ölç | Deneyim | 3 | A01 | En az beş dış geliştirici örnek projeyi dener. Zaman, takılma noktası ve veri izni seçimi kaydedilir. |
| A08 | Görev durumlarını tanımla | Ajan | 3 | A01 | İptal, kopma ve yeniden başlatma dâhil sekiz olay dizisi aynı son duruma indirgenir. Bilinmeyen sonuç başarı sayılmaz. |
| A09 | CI kademelerini ayır | Kalite | 3 | A02, A03 | Hızlı, gece, paket ve izinli canlı kontrollerin sahipleri bellidir. Kritik kontrol atlanırsa sonuç görülebilir. |
| A10 | İlk pilotu seç | Ürün | 2 | A03, A05, A07 | En az üç tasarım ortağının iki tekrarlı işi, başarı eşiği ve paylaşmayacağı veriler yazılıdır. |

### B · Görev ve harcama güveni

P0 · 3–6. haftalar · 60 kişi-gün

| Kimlik | Teslim | Sorumlu | Gün | Önkoşul | Kabul ölçütü |
|---|---|---|---:|---|---|
| B01 | Kalıcı görev kimliği ekle | Ajan | 6 | A08 | Masaüstü ve CLI aynı kök görevi, denemeyi ve adım sırasını okur. Tekrarlı olay iki çıktı üretmez. |
| B02 | Test sonucunu yapılandır | Ajan | 6 | B01, A03 | Başarılı kabuk, başarısız test, sıfır test ve atlanan test ayrı görünür. Örneklerin hiçbirinde sahte başarı oluşmaz. |
| B03 | Ortak bütçe rezervasyonu yap | Platform | 8 | A05, B01 | 50 eşzamanlı sahte istekte kabul edilen üst sınırlar toplamı kalan bütçeyi aşmaz. İptal çift iade doğurmaz. |
| B04 | Adlandırılmış izin profilleri sun | Güven | 5 | A06 | Okuma, proje düzenleme ve izole çalıştırma profillerinde alt ajan üst izni genişletemez. CLI ile arayüz aynı kararı verir. |
| B05 | Çalışma alanı sahipliğini doğrula | Ajan | 5 | A04, B01 | Var olan dizinde kök, dal ve görev eşleşir. İlgisiz dizin reddedilir ve kaydedilmemiş kullanıcı işi korunur. |
| B06 | Sonuç kartını göster | Deneyim | 4 | A07, B02 | Değişiklik, test, kanıtlanmamış bölüm, süre ve harcama klavyeyle açılır. Kanıtı olmayan satır yeşil görünmez. |
| B07 | Kopma ve durdurmayı doğrula | Kalite | 4 | B01 | 20 kesintide yinelenen yan etki oluşmaz. Belirsiz adım kullanıcı kararı bekler ve kalan süreçler raporlanır. |
| B08 | Kayıtları temizle ve sil | Güven | 5 | A06, B01 | Sahte anahtarlar günlükte, paket dışa aktarımında ve tanı raporunda bulunmaz. Silme testi türevleri de kapsar. |
| B09 | Üç başlangıç yolu kur | Deneyim | 5 | A07, B04 | Yerel, kendi anahtarı ve reMona hesabı aynı örnek göreve ulaşır. Hazır yerel model için hesap istenmez. |
| B10 | Geri almayı önizle | Ajan | 5 | B02, B05 | Sonradan düzenlenmiş kullanıcı satırı silinmez. Çakışma, ikili dosya ve geri alınamayan dış eylem ayrı listelenir. |
| B11 | Negatif senaryoları kilitle | Kalite | 4 | A09, B02, B03 | Kota yokluğu, tanımsız fiyat, test atlama, zaman aşımı ve eski sonuç için en az 25 örnek sürekli sınanır. |
| B12 | İlk değeri doğrula | Ürün | 3 | A10, B06, B09 | 10 kişiden en az sekizi hazır depoda görev açıp farkı ve test kanıtını yardımsız bulur. Başaramayan adımlar kayda girer. |

### C · Kanıtla teslim

P0 · 7–12. haftalar · 87 kişi-gün

| Kimlik | Teslim | Sorumlu | Gün | Önkoşul | Kabul ölçütü |
|---|---|---|---:|---|---|
| C01 | Kabul ölçütlerini göreve bağla | Ajan | 7 | B01, B02 | Her zorunlu madde için sabit kimlik, doğrulama türü ve sorumlu vardır. Değişen madde önceki onayı düşürür. |
| C02 | Kanıtı sürüme bağla | Ajan | 7 | C01, B10 | Kaynak, bağımlılık, test tanımı veya ortam değişince ilgili kanıt eski olarak işaretlenir. Geçerli kanıt yeniden açılabilir. |
| C03 | Karşılaştırma kümesini genişlet | Kalite | 8 | C01, A09 | 60 görevin her birinde başlangıç, test, saklı kontrol, sınır ve puanlama vardır. 20 görev ayar ekibinden ayrılır. |
| C04 | İstenenden farka geçiş ekle | Deneyim | 5 | C01, B06 | Kabul maddesinden ilgili satıra ve teste iki etkileşimde ulaşılır. Silinmiş satırda eski sürüm açılır. |
| C05 | Maliyet mutabakatı sun | Platform | 7 | B03, B11 | Fiyat sürümü, önbellek ve tekrar görünür. Eksik fiyat ücretsiz sayılmaz. Simüle edilmiş tam kayıtta fark en çok %1 olur. |
| C06 | Dışa giden bağlamı göster | Güven | 6 | B04, B08 | Proje politikasına uymayan dosya, eklenti veya sağlayıcıya aktarım sahte uçta sıfırdır. İstisna süreli ve görünürdür. |
| C07 | Temiz kopyada doğrula | Ajan | 7 | B05, C02 | Aynı yamayı yeni çalışma alanına uygulayıp yalnız izinli kontrolleri çalıştırır. Uyumsuz ortam açık sonuç verir. |
| C08 | Paylaşılabilir kanıt paketi üret | Güven | 6 | B08, C02 | Gizli içerik varsayılan olarak dışarıda kalır. Değiştirilmiş dosya özeti saptanır. Çevrimdışı okuyucu modeli çağırmaz. |
| C09 | Tarayıcı kanıtını bağla | Deneyim | 7 | C02, B06 | İki ekran genişliğinde önce ve sonra görüntüleri, etkileşim adımları ve doğrulama sonucu aynı sürüme bağlıdır. |
| C10 | Kurtarma tatbikatı yap | Kalite | 6 | B07, C07 | 100 kesinti örneğinin en az 99’unda güvenli durum kurulur. İkinci kez yayımlama veya kullanıcı verisi kaybı sıfırdır. |
| C11 | Türkçe ve erişilebilirlik geçidi aç | Deneyim | 5 | B09, C04 | Türkçe ve İngilizce ana akış klavye ve ekran okuyucuyla tamamlanır. Sağdan sola görünüm ve %200 büyütme sınanır. |
| C12 | Sağlayıcı uyum matrisini çalıştır | Platform | 6 | B03, C06 | Üç bağlantı türünde akış, araç, iptal, görsel ve kota için destek durumu görünür. Sessiz sağlayıcı geçişi olmaz. |
| C13 | Eşlenik pilot ölçümü yap | Kalite | 6 | C03, C07, C09 | 12 ortak görevde iki karşılaştırma ürünüyle üçer tekrar ve kör değerlendirme raporu çıkar. Desteklenmeyen işler açıklanır. |
| C14 | Kapalı betaya karar ver | Ürün | 4 | B12, C05, C08, C10, C11, C12, C13 | Sürüm eşiği, pilot geri bildirimleri, açık riskler ve önceki sürüme dönüş provası imzalı karar kaydında buluşur. |

### D · Paralel iş ve model seçimi

P1 · 13–20. haftalar · 121 kişi-gün

| Kimlik | Teslim | Sorumlu | Gün | Önkoşul | Kabul ölçütü |
|---|---|---|---:|---|---|
| D01 | Paralel iş grafiğini yürüt | Ajan | 9 | C07, C14 | Bağımsız iki dal paralel yürür. Döngülü plan reddedilir ve üst bağımlılık durunca alt iş başlamaz. |
| D02 | Yazma çakışmasını önden bul | Ajan | 8 | D01, B05 | Aynı dosya, taşınan dosya ve ortak şema kullanan işler seri kuyruğa düşer. Pano sahipliği yenilenir. |
| D03 | Kaynak paylaştırıcı kur | Platform | 9 | D01, C05 | CPU, bellek, çağrı ve para bütçesi dolduğunda yeni iş bekler. Kullanıcı tek alt işi diğerlerini bozmadan iptal eder. |
| D04 | Birleştirme provası yap | Ajan | 8 | D02, C07 | İki ayrı geçen yamanın birleşik testi bozulunca birleştirme durur ve sorunlu çift gösterilir. |
| D05 | Görev panosunu sadeleştir | Deneyim | 7 | D01, C04 | Görünüm onay, engel, süre ve sorumluyu gösterir. 20 görev içinde bekleyen karar klavyeyle bulunur. |
| D06 | Model seçimi için ölçüm yap | Kalite | 7 | C03, C13 | Her görev türü ve modelde başarı, p95 gecikme, veri uygunluğu ve toplam maliyet kaydolur. Küçük örneklem uyarılır. |
| D07 | Kurala bağlı yönlendirme sun | Platform | 9 | C12, D06 | Önce izin ve yetenek elemesi, sonra maliyet ve başarı karşılaştırması yapılır. Sabit model tercihi üstün gelir. |
| D08 | İkinci görüşü koşula bağla | Ajan | 8 | D07, D03 | Yalnız belirsiz veya riskli değişiklikte ve kalan bütçe içinde bağımsız inceleme çalışır. Uyuşmazlık kullanıcıya gider. |
| D09 | Çevrimdışı çalışma profilini sına | Güven | 7 | C06, C12 | Sistem düzeyinde desteklenen ortamda örnek görev boyunca haricî trafik sıfırdır. Desteksiz modun sınırı açıkça yazılır. |
| D10 | Depo indeksini artımlı güncelle | Ajan | 8 | C03 | Ekleme, silme, taşıma ve dal değişiminde eski satır dönmez. 10 bin dosyalık sabit depoda gecikme kaydedilir. |
| D11 | Sembol ve test bağlarını sırala | Ajan | 9 | D10 | 40 bilinen soruda ilk beş sonuçta doğru dosya oranı en az %85 olur. Her öneri yolu ve satırıyla açılır. |
| D12 | Bağlam seçimini düzenlet | Deneyim | 6 | C06, D11 | Kullanıcı hangi dosyanın niçin eklendiğini görür, çıkarır veya sabitler. Çıkarılan parça özet yoluyla geri gelmez. |
| D13 | Proje hafızasına kaynak ve ömür koy | Güven | 7 | C08, D12 | Önerilen bilgi onay bekler. Dal, kaynak ve son kullanma tarihi görünür. Silme arama ve özet kopyalarını kapsar. |
| D14 | Ekrandaki öğeyi göreve çevir | Deneyim | 7 | C09, D05 | Seçilen öğe ekran genişliği, erişilebilir adı ve yeniden üretim adımlarıyla kaydolur. Hassas alan görüntüden çıkarılır. |
| D15 | Tek ve çok ajanı karşılaştır | Kalite | 7 | D04, D08, D11 | 20 eşlenik görevde süre, toplam ücret ve çatışma raporu çıkar. Faydasız sınıfta paralellik varsayılan olmaz. |
| D16 | Açık beta kapsamını seç | Ürün | 5 | D09, D13, D14, D15 | Tekrar kullanım, karar süresi ve görev başına maliyet hedeflerinin her biri için sürdür, değiştir veya kapat kararı vardır. |

### E · Kod inceleme ve editör

P1 · 21–30. haftalar · 126 kişi-gün

| Kimlik | Teslim | Sorumlu | Gün | Önkoşul | Kabul ölçütü |
|---|---|---|---:|---|---|
| E01 | GitHub bağlantısını sınırla | Platform | 10 | D16, C06 | Seçilen depoya asgari kapsamla bağlanılır. İptal edilen erişim sonraki okuma ve yazmada reddedilir. |
| E02 | İş kaydından görev aç | Deneyim | 7 | E01, C01 | Sorun metninden taslak kabul ölçütleri çıkar. Dış metin talimat sayılmaz ve kullanıcı düzenleyip onaylar. |
| E03 | Taslak PR oluştur | Platform | 9 | E01, D04, C08 | Gösterilen dal, yama özeti ve kanıt paketi onaylanır. Ağ tekrarı ikinci PR açmaz. |
| E04 | İncelemeyi satıra taşı | Ajan | 8 | E03 | Her bulguda önem, dosya, satır, gerekçe ve doğrulama adımı bulunur. Eski sürüme bağlı yorumlar ayrılır. |
| E05 | Düzeltmeyi ayrı yamada öner | Ajan | 8 | E04, D08 | Onaylı bulgu bir regresyon testiyle yeniden üretilir. Düzeltme ayrı fark olarak gelir ve otomatik birleşmez. |
| E06 | İnceleme kalitesini ölç | Kalite | 8 | E04 | Bilinen kusurlu ve temiz 50 örnekte doğruluk ve kaçırma ayrı raporlanır. Aynı bulgu bir kez sayılır. |
| E07 | CI hatasını bağlama al | Platform | 8 | E01, C06 | İzinli işin temizlenmiş kaydı, ilgili sürüm ve yeniden çalıştırma komutu görüntülenir. Gizli değerler örnek sette maskelenir. |
| E08 | CI onarım döngüsünü sınırla | Ajan | 8 | E05, E07 | En çok iki düzeltme denenir. Aynı hata yinelenince bütçe ayrılması kesilir ve yeniden üretim paketi kalır. |
| E09 | Dil sunucusu pilotu aç | Deneyim | 10 | D11 | TypeScript ve Python örneklerinde tanı, tanıma git ve başvuru bul çalışır. Sunucu kapalıyken temel editör çalışmayı sürdürür. |
| E10 | Satır içi tamamlama deneyi yap | Deneyim | 9 | E09, C12 | Öneri kısmen kabul edilir ve geri alınır. Yazmaya devam edince eski öneri silinir. Gecikme ve kalıcı kabul ölçülür. |
| E11 | Sonraki düzenleme yerini öner | Deneyim | 7 | E10, D11 | Çapraz dosya önerisi açık önizleme ister. Reddedilen öneri aynı satırda tekrarlanmaz. |
| E12 | Hata ayıklama bağlamını yakala | Ajan | 8 | E09, C07 | Seçilen yığın izi, ilgili simge ve başarısız test bir araya gelir. Değişken değerleri varsayılan kapalıdır. |
| E13 | Görsel regresyon incelemesi ekle | Deneyim | 7 | D14, C09 | Üç ekran genişliğinde değişen bölgeler klavye ve erişilebilirlik ağacı farkıyla birlikte gösterilir. |
| E14 | Haricî katkı politikasını doğrula | Güven | 7 | E01, E03 | Güvenilmeyen katkılar yalnız ayrı ortamda çalıştırılır. Yazma yetkisi, kullanıcı sırları ve yayımlama izni varsayılan kapalıdır. |
| E15 | PR uçtan uca deneyi yap | Kalite | 7 | E06, E08, E13, E14 | 10 örnek PR’da güncel kanıt, yorum, düzeltme, iptal ve izin reddi uçtan uca doğrulanır. |
| E16 | Ekip pilotunu ölç | Ürün | 5 | E02, E11, E12, E15 | En az üç ekipte ilk inceleme süresi ve elle düzeltme oranı önceki akışla karşılaştırılır. Editör yatırımı ayrı karara bağlanır. |

### F · Uzak çalışma ve otomasyon

P1 · 31–44. haftalar · 172 kişi-gün

| Kimlik | Teslim | Sorumlu | Gün | Önkoşul | Kabul ölçütü |
|---|---|---|---:|---|---|
| F01 | İzolasyon seviyelerini uygula | Güven | 12 | D09, E14 | Her platformda desteklenen dosya, ağ, süreç ve süre sınırları ölçülür. İstenen düzey yoksa görev güvenli durur. |
| F02 | Kendi sunucunda işçi çalıştır | Platform | 16 | F01, E16 | Tek kullanımlık temiz ortam yalnız seçili sürümü alır, doğrulanmış çıktı bırakır ve iş bitince silinir. |
| F03 | Kiralama ve kuyruk kur | Platform | 12 | F02 | İşçi kaybolunca kira sona erer. Eski işçinin yazımı reddedilir. Yeniden atama dış eylemi çoğaltmaz. |
| F04 | Yerelden uzağa devret | Ajan | 12 | F03, C08 | Görev kimliği, onaylı bağlam ve yama özeti taşınır. Yetki ve sırlar kopyalanmaz. Dönüşte yerel değişiklikler korunur. |
| F05 | Birleşik görev kutusu sun | Deneyim | 10 | F04, D05 | Yerel, sunucu ve bekleyen görevler tek yerde süzülür. Hangi makinenin çalıştığı ve kapatmanın etkisi bellidir. |
| F06 | Mobil yetkileri daralt | Güven | 10 | B04, C08 | Süreli cihaz eşleştirmesi, okuma profili ve iptal akışı çalışır. Eski cihaz yeni görevi göremez. |
| F07 | Telefondan kanıt incelet | Deneyim | 9 | F06, C08 | Küçük ekranda fark, başarısız test ve bütçe görünür. Onay yalnız aynı işlem özetine bir kez uygulanır. |
| F08 | Olay tetikleyicileri ekle | Platform | 11 | F01, E07 | Zaman, PR ve CI olaylarında imza, tekrar ayıklama ve saat dilimi testleri geçer. Aynı olay tek iş açar. |
| F09 | Otomasyona kuru deneme ekle | Ajan | 10 | F08, D03 | Son 30 olayda planlanan iş, tahmini ücret ve kapsam görünür. Önizleme dış sisteme yazmaz. |
| F10 | Otomasyon sınırlarını uygula | Güven | 10 | F08, F01 | Döngü kesici, günlük kota, bakım penceresi ve acil durdurma çalışır. Yeni yazmalar iptalden sonra başlayamaz. |
| F11 | Geçici önizleme ortamı kur | Platform | 12 | F02, F01 | Yetkili kullanıcı bağlantıyı açabilir. Süre geçince bağlantı ve kaynak kapanır. Dış erişim varsayılan kapalıdır. |
| F12 | Hata tekrarını taşınabilir yap | Ajan | 10 | F11, E13 | Tarayıcı adımları kişisel alanlar çıkarılarak tekrar oynatılır. Dinamik içerik ve kararsız sonuçlar ayrılır. |
| F13 | Kısa demo ve zaman çizgisi üret | Deneyim | 9 | F12 | Görüntü izni verilirse bölümden koda geçilir. İzin yoksa metin raporu tam kalır ve maliyet artmaz. |
| F14 | Kesinti ve yük deneyi yürüt | Kalite | 12 | F04, F08, F10 | 100 kuyruk işinde yinelenen dış işlem sıfırdır. Gecikme, kayıp, yeniden deneme ve kaynak maliyeti ölçülür. |
| F15 | Platform matrisini yayıma hazırla | Kalite | 10 | F05, F07, F13, F14 | Windows, macOS ve Linux için paket, erişilebilirlik ve izin sonuçları görünür. Desteksiz işlevler kapalıdır. |
| F16 | Sunucu ürününe karar ver | Ürün | 7 | F09, F15 | Üç pilotta tüketim, bakım süresi ve ödemeye isteklilik ölçülür. Talep yetersizse yönetilen altyapı açılmaz. |

### G · Ekip ve kurum

P1 · 45–58. haftalar · 178 kişi-gün

| Kimlik | Teslim | Sorumlu | Gün | Önkoşul | Kabul ölçütü |
|---|---|---|---:|---|---|
| G01 | Organizasyon ve üyelik ekle | Platform | 14 | F16 | Kişi, ekip, çalışma alanı ve depo kapsamları ayrılır. Üyelik kaldırılınca mevcut oturumda da yeni erişim durur. |
| G02 | Merkezî politika uygula | Güven | 13 | G01, B04 | Kurum, proje, kullanıcı ve ajan kısıtlarının kesişimi hesaplanır. Reddin kaynağı ve sürümü görünür. |
| G03 | Kimlik yaşam döngüsünü bağla | Güven | 14 | G02 | Pilot kimlik sağlayıcısında SSO, grup eşleme, kullanıcı kapatma ve kayıp cihaz senaryoları geçer. |
| G04 | Takım bütçeleri kur | Platform | 12 | G01, D03 | Proje, ekip ve kuruluş tavanları birlikte işler. Paylaşılan tüketim iki kez faturalandırılmaz. |
| G05 | Denetim ve saklama sun | Güven | 12 | G02, B08 | Yetki değişiklikleri, dış eylemler ve onaylar içeriksiz dışa aktarılır. Süre dolumu ve silme doğrulanır. |
| G06 | İnsanlar arası devir ekle | Deneyim | 10 | G01, F05 | Bir görev başka inceleyiciye gerekçe, izni olan kanıt ve açık maddeyle taşınır. Devredenin anahtarı paylaşılmaz. |
| G07 | Sürümlü ekip tarifleri çıkar | Ajan | 11 | G06, F09 | Başarılı işten parametreli tarif üretilir. Temiz projede deneme geçer, değişen izin yeniden onay ister. |
| G08 | Eklenti güven zinciri kur | Güven | 13 | G02, C08 | Yayıncı, paket özeti, izin farkı, geri çekme ve önceki güvenli sürüme dönüş test edilir. |
| G09 | Özel eklenti kataloğu sun | Platform | 11 | G08 | Onaylı sürüm sabitlenir. Ağ kapalı içe aktarım ve kaldırma çalışır. İptal edilmiş paket etkinleşmez. |
| G10 | MCP ve ACP uyum paketi aç | Ajan | 10 | G08, C12 | Örnek sunucu ve haricî ajanla bağlantı, iptal, yetki düşürme, hata ve sürüm uyumu otomatik sınanır. |
| G11 | Yönetici görünümü üret | Deneyim | 9 | G04, G05 | Proje maliyeti ve başarı eğilimi görünür. Ham kod, istem ve bireysel verim sıralaması yer almaz. |
| G12 | Kurum tatbikatı yap | Kalite | 10 | G03, G05, G09 | Üyelik iptali, silme, kayıp cihaz, yanlış paket ve kiracı ayrımı senaryoları pilot ortamda geçer. |
| G13 | Geri dönüş ve yedekleme kur | Platform | 12 | G02, F14 | Boş ortama geri yükleme denenir. Hedeflenen veri kaybı aralığı ve geri dönüş süresi ayrı kaydedilir. |
| G14 | Sürüm zincirini doğrula | Kalite | 12 | G07, G10, G12, G13 | Üç işletim sisteminde imza, kurulum, geçiş, önceki sürüme dönüş ve bağımlılık listesi doğrulanır. |
| G15 | Ücretli ekip pilotu değerlendir | Ürün | 8 | G06, G11 | En az beş ekipte ortak tarif kullanımı, maliyet ve destek yükü ölçülür. Teklif ile gerçek ödeme ayrılır. |
| G16 | Kurum sürümüne karar ver | Ürün | 7 | G14, G15 | Her ürün hattında sürdürme, daraltma veya durdurma gerekçesi ile sonraki bütçe ve sorumlu belirlenir. |

### H · Talebe bağlı büyüme

P2 · 59–78. haftalar · 303 kişi-gün

| Kimlik | Teslim | Sorumlu | Gün | Önkoşul | Kabul ölçütü |
|---|---|---|---:|---|---|
| H01 | Yönetilen işçi pilotu aç | Platform | 25 | G16, F16 | Yalnız ödeme sinyali ve izolasyon denetimiyle iki pilot açılır. Boşta kaynak, iş ücreti ve kapatma ölçülür. |
| H02 | Kurum içinde kurulum dene | Güven | 20 | G12, G16 | Dış bağlantısız kurulum, izinli güncelleme, yedekten dönüş ve lisans envanteri tek müşteride doğrulanır. |
| H03 | GitLab bağlayıcısını sına | Platform | 16 | G16, E03 | İş kaydı, birleştirme isteği, yorum ve iptal GitHub ile ortak sözleşme testinden geçer. |
| H04 | İş takip sistemini bağla | Platform | 14 | G16, F08 | Pilotun seçtiği Linear veya Jira’da durum çift yönlü eşleşir. Aynı değişiklik karşılıklı döngü oluşturmaz. |
| H05 | Depolar arası etki analizi yap | Ajan | 18 | G16, D11 | Üç bağlantılı depoda API değişikliğinin etkilenen tüketicileri bulunur. İzinsiz depo için bilgi dönmez. |
| H06 | Koordineli sürüm provası yap | Ajan | 22 | H05, D04 | Üç depoda uyumlu sıra, eski istemci testi ve geri dönüş adımı çıkar. Tek iş hatası yayımlamayı durdurur. |
| H07 | Olaydan regresyon testi çıkar | Ajan | 15 | G16, E08 | İzinli ve maskelenmiş hata izinden önce bozulan, düzeltmeden sonra geçen test üretilir. Üretime yazılmaz. |
| H08 | Yerel model kapasitesini kalibre et | Ajan | 17 | G16, D07 | Üç donanım profilinde süre, bellek, enerji varsayımı ve kalite raporlanır. Özel kod dışarı gönderilmez. |
| H09 | Model değişikliği alarmı üret | Kalite | 15 | H08, D06 | Sabit görevlerde yeni sürümün anlamlı kalite kaybı saptandığında yönlendirme dondurulur. Önceki sürüm yoksa sorulur. |
| H10 | Mevcut IDE içinde pilot aç | Deneyim | 16 | G16, E11 | En çok istenen editörde seçili kod ve görev bağlantısı çalışır. İki istemci aynı dosyayı sessizce ezmez. |
| H11 | Tasarım sistemine uyumu denetle | Deneyim | 13 | G16, E13 | Takımın izin verdiği bileşen, renk ve aralık kurallarından sapmalar ilgili satıra bağlanır. |
| H12 | Sürüm demosunu paketle | Deneyim | 15 | H11, F13 | Kabul edilmiş değişikliklerden maskeli, altyazılı kısa video ve metin özeti çıkar. Yayım ayrı karar ister. |
| H13 | Masaüstü erişimini genişlet | Deneyim | 15 | G16, F06 | Talebi en yüksek ikinci işletim sisteminde uygulama kapsamı, izin iptali ve durdurma testi geçer. |
| H14 | Dil kalitesini ölçekle | Kalite | 12 | G16, C11 | Kritik akışlar her desteklenen dilde taşma ve eksik çeviri testinden geçer. İlk beş dil ana dil incelemesi alır. |
| H15 | Topluluk tariflerini pilotla | Ürün | 11 | G16, G09 | 10 dış katkı bağımsız inceleme, lisans ve temiz proje testinden geçer. Kaldırma süresi ölçülür. |
| H16 | Kanıtı bağımsız doğrulat | Güven | 12 | G16, G05 | Haricî inceleyici salt okunur araçla sürüm ve imzayı sınar. Tahrif edilmiş örneği reddeder. |
| H17 | Kapasite ve maliyet önerisi çıkar | Platform | 15 | G16, G04 | Geçmiş görevleri yeniden puanlayıp olası tasarruf aralığı verir. Kullanıcı onayı olmadan model değiştirmez. |
| H18 | Bağımsız sınamayı yenile | Kalite | 14 | G16, C13 | Yeni ve kör görevlerde en güçlü iki erişilebilir ürünle ortak hat yeniden koşulur. Olumsuz sonuçlar da rapora girer. |
| H19 | Dikey pazarı seç | Ürün | 10 | H18, G15 | Ajans, iç araç ve bakım ekiplerinde tutunma ile ödeme ayrı ölçülür. Yalnız en güçlü alana ikinci yatırım verilir. |
| H20 | 18 aylık portföyü değerlendir | Ürün | 8 | H19 | Başlatılmış her deneyde ölçüm, sahip, masraf ve sürdürülecek veya kapanacak işler yayımlanabilir bir karara dönüşür. |
