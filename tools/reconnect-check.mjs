// Yeniden deneme / boşluk zaman aşımı davranışını kaynak üzerinden doğrular.
// app.js tarayıcı modülü olduğu için iç fonksiyonları çalıştırmak yerine,
// gerçek kaynak parçalarını çalıştırılabilir hale getirip davranışı sınarız.
import fs from 'fs';
import assert from 'assert';

const app = fs.readFileSync('renderer/app.js', 'utf8');
const subs = fs.readFileSync('renderer/subagents.js', 'utf8');
const provs = fs.readFileSync('renderer/providers.js', 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { console.log('ok   ' + name + (extra ? '  — ' + extra : '')); pass++; }
  else { console.log('FAIL ' + name + (extra ? '  — ' + extra : '')); fail++; }
}

// ── 1. consumeSSE varsayılan boşluk zaman aşımı ───────────────────────────────
// 30 dk: yalnız ÖLÜ bağlantı dedektörü. Uzun düşünen modelin sessizliği turu
// kesmemeli; gerçek kopma 10 denemeli artan aralıklı döngüyle kurtarılır.
// Seçenek listesi büyüdü (onByte eklendi): regex artık süslü parantezle
// KAPANMAYI şart koşmaz, sayıyı yakalaması yeter.
const mIdle = app.match(/consumeSSE\(res, onEvent, \{ idleTimeoutMs = (\d+)/);
ok('consumeSSE varsayılanı 1800000 ms (30 dk)', !!mIdle && mIdle[1] === '1800000', mIdle ? mIdle[1] + ' ms' : 'bulunamadi');
ok('consumeSSE "idle-timeout" donduruyor', /return timedOut \? 'idle-timeout' : 'completed'/.test(app));

// ── 1b. Bağlantı yaşam döngüsü (opencode connection.ts aktarımı) ───────────
// Tarayıcı sinyalleriyle (online/offline, gizlenme, pagehide/pageshow) yarı-açık
// bağlantı hemen yakalanır; ölçü app.js'te (son bayt), KARAR renderer/conn.js'te.
// Burada sözleşme çivilenir ki iki parça zamanla ayrışmasın.
const conn = fs.readFileSync('renderer/conn.js', 'utf8');
ok('conn.js: saf karar çekirdeği var', /function evaluate\(ev, ctx\)/.test(conn));
ok('conn.js: online/offline dinleniyor', /add\(w, 'online'\)/.test(conn) && /add\(w, 'offline'\)/.test(conn));
ok('conn.js: gizlenme sinyalleri bağlı', /add\(d, 'visibilitychange'\)/.test(conn) && /add\(w, 'pagehide'\)/.test(conn));
ok('conn.js: sayfa gizlenince tur KESİLMEZ (bilinçli sapma)', /pagehide — tur kesilmez/.test(conn));
ok('conn.js: ağ yokken deneme hakkı harcanmaz', /action: 'hold'/.test(conn) && /api\.held = /.test(conn));
ok('conn.js app.js açılışında bağlanır', /window\.RemonaConn\.init\(\{/.test(app) && /window\.RemonaConn\.attach\(\)/.test(app));
ok('conn.js index.html içinde yüklenir', fs.readFileSync('renderer/index.html', 'utf8').includes('src="conn.js"'));
ok('consumeSSE bayt kancası (onByte) taşır', /idleTimeoutMs = 1800000, onByte = null/.test(app));
ok('akış baytı sohbet başına işaretlenir', /function consumeSSEFor\(chat, res, onEvent\)/.test(app)
  && /st\.lastByteAt = Date\.now\(\)/.test(app));
ok('yeniden deneme beklemesi UYANDIRILABİLİR', /function waitRetry\(chatId, ms\)/.test(app)
  && /await waitRetry\(chat\.id, TRANSIENT_DELAYS\[attempt\]\)/.test(app));
ok('resync durdurma DEĞİL, boşluk-aşımı yolundan sürer', /const RESYNC_REASON = 'resync'/.test(app)
  && /why === RESYNC_REASON/.test(app));

// ── 2. Sohbet/coder isteklerinde sabit 15 sn tavanı KALKTI ─────────────────
// pFetch varsayılanı 15000; sohbet ve agent çağrıları 0 (yok) vermeli.
const mDefault = app.match(/async function pFetch\(provider, path, opts = \{\}, timeoutMs = (\d+)\)/);
ok('pFetch varsayılanı hâlâ 15 sn (diğer çağrılar için)', !!mDefault && mDefault[1] === '15000');

const chatCall = app.match(/pFetch\(provider, '\/v1\/chat\/completions', \{[\s\S]*?\}\s*,\s*0\)/);
ok('sohbet isteği zaman aşımısız (0)', !!chatCall);
const agentCall = app.match(/pFetch\(provider, '\/v1\/agent\/run', \{[\s\S]*?\}\s*,\s*0\)/);
ok('coder isteği zaman aşımısız (0)', !!agentCall);

// Zaman aşımı denetleyicisi renderer/providers.js → gatewayFetch içindedir
// (app.js'deki pFetch yalnızca ona devreder). timeoutMs=0 iken ZAMAN AŞIMI
// KURULMAZ; çağıranın abort sinyali yine de çalışır ("Durdur" düğmesi).
const gfStart = provs.indexOf('async function gatewayFetch');
const gf = provs.slice(gfStart, provs.indexOf('\n  }', gfStart) + 4);
ok('gatewayFetch timeoutMs=0 iken zaman aşımı kurmuyor',
  /const t = timeoutMs > 0 \? setTimeout/.test(gf),
  gf.split('\n').find(l => l.includes('setTimeout')) ? 'koşul bulundu' : 'koşul yok');
ok('gatewayFetch çağıranın abort sinyalini yine de bağlıyor',
  /opts\.signal/.test(gf) && /outer\.aborted\) ctrl\.abort\(\)/.test(gf)
    && /addEventListener\('abort'/.test(gf));

// ── 3. Boşluk zaman aşımı artık "durduruldu" DEĞİL ─────────────────────────
const idleBlocks = [...app.matchAll(/if \(how === 'idle-timeout'\) \{([\s\S]*?)\n\s{6,8}\}/g)].map(m => m[1]);
ok('idle-timeout bloğu en az 2 yerde', idleBlocks.length >= 2, idleBlocks.length + ' adet');
ok('hiçbir idle bloğu stopped=true yapmıyor', idleBlocks.every(b => !/meta\.stopped\s*=/.test(b)),
  idleBlocks.map(b => b.trim().split('\n')[0]).join(' | '));
ok('idle bloğu idleTimedOut işareti koyuyor', idleBlocks.every(b => /meta\.idleTimedOut\s*=\s*true/.test(b)));

// ── 4. Retry tablosu: 10 deneme, KADEMELİ ARTAN ────────────────────────────
const mDelays = app.match(/const TRANSIENT_DELAYS = \[([\d,\s]+)\]/);
const delays = mDelays ? mDelays[1].split(',').map(s => Number(s.trim())).filter(Boolean) : [];
ok('TRANSIENT_DELAYS 10 deneme', delays.length === 10, delays.length + ' adet: ' + delays.join(','));
let increasing = true;
for (let i = 1; i < delays.length; i++) if (delays[i] <= delays[i - 1]) increasing = false;
ok('aralıklar KADEMELİ ARTAN', increasing, delays.join(' < '));
const totalMs = delays.reduce((a, b) => a + b, 0);
ok('tablonun toplamı makul (<15 dk)', totalMs < 15 * 60 * 1000,
  (totalMs / 60000).toFixed(1) + ' dk');
ok('MAX_RETRIES = TRANSIENT_DELAYS.length', /const MAX_RETRIES = TRANSIENT_DELAYS\.length;/.test(app));
ok('döngü sınırı MAX_RETRIES kullanıyor', /attempt >= MAX_RETRIES/.test(app));

// Alt ajan tablosu da 10 ve artan
const mSub = subs.match(/const SUB_RETRY_DELAYS = \[([\d,\s]+)\]/);
const subDelays = mSub ? mSub[1].split(',').map(s => Number(s.trim())).filter(Boolean) : [];
ok('alt ajan SUB_RETRY_DELAYS 10 deneme', subDelays.length === 10, subDelays.length + ' adet');
let subInc = true;
for (let i = 1; i < subDelays.length; i++) if (subDelays[i] <= subDelays[i - 1]) subInc = false;
ok('alt ajan aralıkları artan', subInc, subDelays.join(','));
ok('alt ajan tablosu ana tabloyla aynı', JSON.stringify(subDelays) === JSON.stringify(delays));

// ── 5. Boşluk zaman aşımı retry'ye BAĞLI ───────────────────────────────────
// Hizmet kesintisi işareti (providerExhausted) bu ifadeye eklendi: bütçesini
// tüketmiş sağlayıcı turu dış katmanda yeniden KOŞMAZ (bkz. 16. bölüm).
ok('idle-timeout transient sayılıyor',
  /const transient = \(!!err && !providerExhausted && isTransientError\(err\)\) \|\| idleOut;/.test(app));
ok('başarı koşulu idleOut da kapsıyor', /if \(!err && !idleOut\)/.test(app));
ok('yeniden kullanım koşulunda idleTimedOut var', /prev\.meta\.error \|\| prev\.meta\.transient \|\| prev\.meta\.idleTimedOut/.test(app));
ok('10 deneme sonrası not yazılıyor', /denemeden sonra da yanıt vermedi/.test(app));

// ── 6. Alt ajan döngüsü boşluk zaman aşımını da kapsıyor ────────────────────
ok('alt ajan idleOut hesaplıyor', /const idleOut = !!\(last && last\.meta && last\.meta\.idleTimedOut\)/.test(subs));
ok('alt ajan transient idleOut içeriyor', /const transient = idleOut \|\| /.test(subs));
ok('alt ajan idleOut\'da kırmıyor', /if \(!err && !idleOut\) break;/.test(subs));

// ── 7. Kalıcı hata hâlâ hemen gösteriliyor (kötüye kullanım yok) ────────────
ok('kalıcı hatada retry YOK (!transient)', /attempt >= MAX_RETRIES \|\| !transient/.test(app));
ok('kullanıcı durdurunca döngü çıkar', /state\.stopFlags\[chat\.id\]/.test(app));

// ── 8. Türkçe karakterler bozulmamış (encoding) ────────────────────────────
ok('Türkçe karakterler korunmuş', /yeniden deneniyor/.test(app) && /durduruldu/.test(app) && /Türkçe|bağlantı/.test(app));

// ── 9. Yarım kalan tur: "Devam et" (kaldığı yerden sürdürme) ──────────────
// Durdurulan/kesilen son tur kısmi işiyle yerinde kalır; aynı mesaj [Devam]
// yönergesiyle sürer — yeni mesaj eklenmez, kısmi içerik silinmez.
ok('devam düğmesi data-continue ile çiziliyor', /data-continue="\$\{idx\}"/.test(app));
ok('devam düğmesi yalnız son asistan turunda (canlı değil)',
  /const isLast = idx === lastIdx;/.test(app) && /isLast && !ctx\.live && m\.role === 'assistant'/.test(app));
ok('devam düğmesi durduruldu/kesildi işaretlerini kapsıyor',
  /m\.meta\.stopped \|\| m\.meta\.interrupted/.test(app));
ok('devam koşusu aynı mesajı yeniden kullanır (yeni mesaj eklemez)',
  /runTurnWithRetry\(chat, \{ reuseMsg: msg, continueFrom: true \}\)/.test(app) && /const forced = opts\.reuseMsg/.test(app));
ok('[Devam] yönergesi tanımlı ve gönderiliyor', /const CONTINUE_NOTE = '\[Devam\]/.test(app) && /content: CONTINUE_NOTE/.test(app));
ok('kısmi iş bağlamı agentctx.continueContext ile taşınıyor',
  /RemonaAgentCtx\.continueContext/.test(app) && /function continueContextOf/.test(app));
ok('sohbet devamı kısmi yanıtı asistan turu olarak geri verir',
  /partialTextOf\(msg\) \|\| continueContextOf\(msg\)/.test(app));
ok('coder devamı [Devam] + yapılanlar + asıl görev gönderir',
  /function continueTaskText/.test(app) && /Şu ana kadar yapılanlar/.test(app) && /Asıl görev/.test(app));
ok('devam koşusunda tazeleme tabana döner (kısmi içerik silinmez)',
  /const continueBases = new WeakMap\(\)/.test(app) && /applyBase\(msg, base\)/.test(app));
ok('devam bittiğinde canlı işaretler kapanır',
  /delete msg\.meta\.continuing;/.test(app) && /delete msg\.meta\.reusePending;/.test(app));

// ── 10. Açılışta yarım kalan tur toparlaması ──────────────────────────────
// Uygulama koşu ortasında kapandıysa kayıtta canlı işaret kalır; açılışta
// temizlenir ve tur "kesildi"ye çevrilir (Devam et ile sürdürülebilir).
ok('recoverInterrupted tanımlı ve açılışta çağrılıyor',
  /function recoverInterrupted\(\)/.test(app) && /recoverInterrupted\(\); \} catch/.test(app));
ok('canlı işaretler tanınıyor (running/retrying/reusePending/idleTimedOut)',
  /meta\.running \|\| meta\.retrying \|\| meta\.transient \|\| meta\.reusePending/.test(app));
ok('kesilen tur "kesildi" işaretleniyor + not yazılıyor',
  /meta\.interrupted = true;/.test(app) && /uygulama kapandı — yanıt burada durdu/.test(app));
ok('koşu başında canlı işaret kayda geçiyor', /msg\.meta\.running = true;/.test(app));
ok('akış sırasında seyrek kayıt (kısmi iş diskte kalır)', /function saveDuringStream\(\w+\)/.test(app));
ok('kullanıcı durdurunca bekleme işaretleri kapanır', /endRetryMarkers\(chat\)/.test(app));
ok('alt ajan toparlaması canlı işaretleri de temizliyor',
  /delete last\.meta\.reusePending;/.test(subs) && /delete last\.meta\.running;/.test(subs));

// ── 11. "Yeniden dene" kaydı silmez, yalnız son mesajda görünür ───────────
ok('yeniden dene mesajı silmiyor (splice kalktı)', !/chat\.messages\.splice\(idx, 1\)/.test(app));
ok('yeniden dene yalnız son mesajda çiziliyor', /const retryBtn = isLast/.test(app));
ok('retry sayacı gösterimi MAX_RETRIES kullanıyor', /\$\{n\}\/\$\{MAX_RETRIES\}/.test(app));

// ── 11b. Yeniden bağlanırken hata GÖRÜNÜR: "reconnect" + son hata ────────
// Sözleşme: tur geçici bir hatayla yeniden denenirken ekranda hem
// "yeniden bağlanılıyor (reconnect)" durumu hem SON HATANIN METNİ görünür.
// Hata gizlenirse kullanıcı turun hata aldığını ve neden beklediğini
// anlayamaz — bu yüzden hata `retryError` alanında saklanır ve çizilir.
ok('yeniden bağlanma satırı "reconnect" diyor',
  /deneme, yeniden bağlanılıyor \(reconnect\)/.test(app));
ok('retry sırasında son hata saklanıyor (retryError)', /msg\.meta\.retryError = err \|\| /.test(app));
ok('retry sırasında son hata ÇİZİLİYOR',
  /m\.meta\.retryError\)[\s\S]{0,180}son hata: \$\{esc\(m\.meta\.retryError\)\}/.test(app));
ok('retry başlarken eski hata satırı kapatılıyor (çift gösterim yok)',
  /msg\.meta\.error = '';\s*\n\s*msg\.meta\.idleTimedOut = false;\s*\n\s*msg\.meta\.transient = true;\s*\n\s*msg\.meta\.retrying = true;/.test(app));
ok('boşluk zaman aşımında "hata" yerine açıklama yazılıyor',
  /retryError = err \|\| 'model 30 dakika boyunca bayt üretmedi/.test(app));
const retryClears = (app.match(/delete [\w.]*retryError;/g) || []).length;
ok('retryError tüm temizlik noktalarında siliniyor (>=4)', retryClears >= 4, retryClears + ' silme');
ok('retryError çizim imzasına giriyor (satır tazelenir)',
  /meta\.retrying \? 1 : 0, meta\.retryError \|\| ''/.test(app));

// ── 11b-2. Yeni deneme BAŞLARKEN kopma satırı kapanır ─────────────────────
// Kopma satırlarının ömrü, kopan denemenin BEKLEYİŞİ ile sınırlıdır. Bekleme
// biter ve yeni deneme koşmaya başlarsa satır kapanmalıdır; aksi hâlde tur
// sağlıklı sürerken ekranda "bağlantı koptu — son hata: …" kalır ve kullanıcı
// koşan işi "yine hata aldı" sanır (bildirilen davranış). Kural alt ajan
// motorunda zaten böyleydi: subagents.js bekleyiş bitince temizler.
ok('deneme işaretlerini kapatan tek yardımcı var (clearAttemptMarkers)',
  /function clearAttemptMarkers\(msg\) \{[\s\S]{0,240}delete msg\.meta\.retrying;[\s\S]{0,140}delete msg\.meta\.retryAttempt;[\s\S]{0,140}delete msg\.meta\.retryError;[\s\S]{0,140}delete msg\.meta\.transient;/.test(app));
ok('yeni deneme başlarken kopma satırı kapanıyor',
  /reuse\.meta\.idleTimedOut = false;[\s\S]{0,400}clearAttemptMarkers\(reuse\);/.test(app));
ok('içerik akmaya başlayınca kopma satırı kapanıyor',
  /function beginFreshAttempt\(msg\) \{[\s\S]{0,300}clearAttemptMarkers\(msg\);/.test(app));
ok('kopma satırı BEKLEME boyunca hâlâ görünür (hata gizlenmez)',
  /msg\.meta\.retrying = true;[\s\S]{0,260}msg\.meta\.retryError = err \|\|/.test(app));
ok('durdurma da aynı listeyi kapatıyor (tek kaynak: clearAttemptMarkers)',
  /function endRetryMarkers\(chat\) \{[\s\S]{0,320}clearAttemptMarkers\(last\);/.test(app));
ok('alt ajan motoru aynı kuralı uyguluyor (bekleyiş sonu temizlik)',
  /part\.retrying = 0;\s*\n\s*delete part\.retryError;/.test(subs));

// ── 11b-3. Davranış sınaması: kopma satırları YENİ denemede kapanıyor ──────
// Kaynaktan çıkarılan gerçek fonksiyonlar koşturulur (yalnız kalıp aramakla
// kalınmaz): kopan denemenin işaretleri, yeni denemenin ilk içerik parçasında
// kapanmalı — ve devam tabanı (kısmi içerik) KORUNMALI. İkisi birlikte
// sağlanmazsa ya bayat hata satırı kalır ya da yazılmış yanıt silinirdi.
{
  const at = app.indexOf('function clearAttemptMarkers(msg) {');
  // Dilim `async function runTurnWithRetry`in BAŞINDA biter: `async` anahtar
  // sözcüğü dilimde kalırsa Function gövdesi çözümlenemez.
  const end = app.indexOf('async function runTurnWithRetry(chat');
  const src = at >= 0 && end > at ? app.slice(at, end) : '';
  let api = null;
  try {
    const bases = new WeakMap();
    api = new Function('continueBases', 'applyBase',
      src + '\nreturn { clearAttemptMarkers, beginFreshAttempt };')(
      bases,
      (msg, base) => { msg.content = base.content; msg.timeline = base.timeline.map((p) => ({ ...p })); });
    // Kopan denemenin bıraktığı hâl (bekleme satırları + kısmi iş).
    const msg = {
      role: 'assistant', content: 'kısmi yanıt', timeline: [{ kind: 'text', text: 'kısmi yanıt' }],
      meta: {
        retrying: true, retryAttempt: 3, retryError: 'socket hang up', transient: true,
        error: '', reusePending: true, autoResume: true,
      },
    };
    bases.set(msg, { content: 'taban', timeline: [{ kind: 'text', text: 'taban' }] });
    const fresh = api.beginFreshAttempt(msg);
    ok('yeni denemede kopma işaretleri GERÇEKTEN kapanıyor',
      !msg.meta.retrying && !msg.meta.retryAttempt && !msg.meta.retryError && !msg.meta.transient,
      JSON.stringify({ retrying: msg.meta.retrying, retryError: msg.meta.retryError }));
    ok('devam yolu tanındı ve taban geri yüklendi (kısmi içerik korunur)',
      fresh === true && msg.content === 'taban');
    // Kopma satırı çizimi tam bu iki işarete bakar: error (dolu) ya da retrying.
    ok('bu hâlde ekranda kopma/hata satırı ÇİZİLMEZ',
      !(msg.meta.error || msg.meta.retrying));
    // Bekleyiş hâli kayda geçerse satır yine çizilir (hata gizlenmez): işaretleri
    // runTurnWithRetry bekleme başında yazar (yukarıdaki 11b sözleşmesi).
    msg.meta.retrying = true;
    msg.meta.retryAttempt = 4;
    msg.meta.retryError = 'socket hang up';
    ok('bekleyişte (retrying) satır yine çizilir', !!(msg.meta.error || msg.meta.retrying));
  } catch (e) {
    ok('11b-3 davranış sınaması koştu', false, String((e && e.message) || e));
  }
}

// Alt ajan kartı: kopma çipte + canlı satırda, son hata kartta görünür.
ok('alt ajan çipi reconnect gösteriyor',
  /p\.retrying\) return `<span class="sub-chipx warn">yeniden bağlanıyor \(reconnect\)<\/span>/.test(subs));
ok('alt ajan kartı son hatayı saklıyor+çiziyor',
  /part\.retryError = err \|\| /.test(subs) &&
  /p\.retryError\)[\s\S]{0,180}son hata: \$\{A\.esc\(p\.retryError\)\}/.test(subs));
ok('alt ajan kapalı kartı reconnect gösteriyor',
  subs.includes("'bağlantı koptu — yeniden bağlanılıyor (reconnect) · '"));
ok('alt ajan retryError temizliği (koşu başı/sonu)',
  (subs.match(/delete (?:part|last\.meta|p)\.retryError;/g) || []).length >= 3);

// "Canlı" (tur bitmedi) hata satırının stili: uyarı tonu — kalıcı hatanın
// kırmızısından ayrışır; metin yine tam okunur kalır. Açık temada koyulaşır.
const css = fs.readFileSync('renderer/styles.css', 'utf8');
ok('canlı hata satırı stili tanımlı (.msg-error.live)', /\.msg-error\.live \{/.test(css));
ok('canlı hata satırı açık temada koyulaşıyor',
  /html\[data-theme="light"\] \.msg-error\.live \{/.test(css));

// ── 11c. Sağlayıcı katmanının yeniden denemesi EKRANDA görünür ─────────────
// İki katman vardır: (1) sağlayıcı katmanı — agent.js, tek tur içinde 2→10 sn
// üssel bekleme, en fazla 10 deneme (opencode retry.ts eşi); (2) arayüz
// katmanı — runTurnWithRetry, kopan TURU kaldığı yerden sürer. Eksik olan
// bağ: agent.js `retry` olayı yayınlıyordu ama arayüz onu HİÇ karşılamıyordu,
// yani sağlayıcı katmanı yeniden bağlanırken (~84 sn'ye kadar) ekranda hiçbir
// durum satırı yoktu. Sözleşme: olay aynı işaretlere yazılır, çizim hazırdır.
const agentRetrySrc = fs.readFileSync('providers/agent.js', 'utf8');
ok('agent `retry` olayı arayüzde karşılanıyor (case \'retry\')',
  /case 'retry':/.test(app) && /msg\.meta\.retryAttempt = Number\(j\.attempt\) \|\| 1;/.test(app));
ok('retry olayı son hatayı saklıyor (hata gizlenmez)',
  /msg\.meta\.retryError = j\.error \|\| '';/.test(app));
ok('retry işaretleri koşu bitince temizleniyor (bayat satır kalmaz)',
  /delete msg\.meta\.retryAttempt;\s*\n\s*delete msg\.meta\.retryError;/.test(app));
ok('agent `retry` olayı denemenin ANINI taşır (RetryScheduled eşi)',
  /emit\('retry', \{ attempt: attemptNo, delay_ms: delay, at, error:/.test(agentRetrySrc));
ok('agent yeniden deneme uykusu duyurulan ana kadar sürer',
  /await sleepMs\(Math\.max\(0, at - Date\.now\(\)\), signal\)/.test(agentRetrySrc));

// ── 12. Coder geçmiş penceresi agentctx ile (durdurulan turlar düşmez) ────
ok('coder geçmişi agentctx.buildHistory ile kuruluyor',
  /RemonaAgentCtx\.buildHistory\(prior, \{ exclude: msg \}\)/.test(app));

// ── 13. Koşu kendini durdurmaz: adım tavanı yok + geniş zaman aşımı ───────
// Sabit adım tavanı uzun coder işlerini "adım tavanına ulaşıldı" diye yarıda
// kesiyordu (saha günlükleri: art arda `max_steps · 61 adım`). Varsayılan ARTIK
// SINIRSIZ: koşuyu model bitirir; bütçe yalnız env ile verilir.
const agentSrc = fs.readFileSync('providers/agent.js', 'utf8');
const gwSrc = fs.readFileSync('providers/gateway.js', 'utf8');
ok('yerel coder adım tavanı env ile (varsayılan 0 = sınırsız)',
  /const MAX_STEPS = \(\(\) => \{/.test(agentSrc) &&
  /REMONA_AGENT_MAX_STEPS \|\| process\.env\.AGENT_MAX_STEPS \|\| 0/.test(agentSrc));
ok('adım tavanı artık sabit 60 DEĞİL', !/const MAX_STEPS = 60;/.test(agentSrc));
ok('döngü sınırsız koşuyu destekliyor (MAX_STEPS <= 0 || …)',
  /for \(step = 1; MAX_STEPS <= 0 \|\| step <= MAX_STEPS; step\+\+\)/.test(agentSrc));
ok('max_steps bitişi yalnız bütçe verilince erişilebilir (yorum)',
  /[Yy]alnız bütçe verilmişse buraya düşülür/.test(agentSrc));
ok('yerel ajan bayt arası pencere 30 dk', /const IDLE_TIMEOUT_MS = 1800000;/.test(agentSrc));
ok('ağ geçidi ilk bayt penceresi 30 dk', /const FIRST_BYTE_TIMEOUT_MS = 1800000;/.test(gwSrc));

// ── 14. Geçici hata kapsamı: model/ağ kesintileri yeniden denenir ─────────
// 429 / düz ağ hataları / kopmuş gövdeler / geçici HTTP kapıları artık
// isTransientError kapsamındadır — tur tek denemede kapanmaz; buna karşılık
// mağaza kota duvarı ve paket kapalı mesajları KALICIDIR (yeniden denenmez).
function transientRegexOf(src, fnName) {
  const at = src.indexOf(fnName);
  if (at < 0) return null;
  const body = src.slice(at, at + 1400);
  const m = body.match(/return (\/[^\n]*?\/i)\s*\n\s*\.test/);
  if (m) return new Function('return ' + m[1])();
  const line = src.split('\n').find((l) => l.includes('SUB_TRANSIENT_RE'));
  return line ? new Function('return ' + line.slice(line.indexOf('/'), line.lastIndexOf('/i') + 2))() : null;
}
const appRe = transientRegexOf(app, 'function isTransientError');
const subRe = transientRegexOf(subs, 'SUB_TRANSIENT_RE');
ok('isTransientError kapsamı okunabildi', !!appRe);
ok('alt ajan yedek kapsamı okunabildi', !!subRe);
const transientCases = [
  ['hız sınırı (429)', 'kota veya hız sınırı (429) — Rate limit exceeded. Please try again later.'],
  ['fetch failed', 'yerel ajan hatası: fetch failed'],
  ['Failed to fetch', 'TypeError: Failed to fetch'],
  ['kopmuş gövde', 'socket hang up'],
  ['diğer taraf kapandı', 'other side closed'],
  ['geçici HTTP kapısı', 'HTTP 503 — service unavailable'],
];
const permanentCases = [
  ['mağaza kota duvarı', 'Rolling (5 saat) penceresi doldu — 4 sa 3 dk içinde yenilenir. Sohbet modu etkilenmez.'],
  ['paket kapalı (403)', 'Coder paketi kapalı (403) — Ayarlar → İstatistik → Coder paketi panelinden açın'],
  ['anahtar reddi (401)', 'API anahtarı reddedildi (401) — Ayarlar → Sağlayıcılar'],
];
for (const [label, sample] of transientCases) {
  ok('ana regex geçici sayıyor: ' + label, !appRe || appRe.test(sample));
  ok('alt ajan regex geçici sayıyor: ' + label, !subRe || subRe.test(sample));
}
for (const [label, sample] of permanentCases) {
  ok('ana regex KALICI sayıyor: ' + label, !appRe || !appRe.test(sample));
  ok('alt ajan regex KALICI sayıyor: ' + label, !subRe || !subRe.test(sample));
}

// ── 15. Kopan koşu KALDIĞI YERDEN sürer (sıfırdan koşmaz) ──────────────────
// Sözleşme: geçici bir kopmadan sonra yeniden deneme, başarısız denemenin
// yaptığı işi (metin + araç izi) modele [Devam] bağlamı olarak geri verir ve
// ekranda korur. Aksi hâlde coder koşusu baştan koşuyor ve çoktan tamamlanmış
// adımlar (dosya düzenlemeleri, komutlar) yeniden yürütülüyordu.
ok('yeniden deneme devam kararını kısmi işe bağlıyor',
  /const resume = !!\(opts\.continueFrom \|\| hasResumableWork\(reuse\)\);/.test(app));
ok('kopan tur [Devam] bağlamıyla yeniden koşuyor (continueFrom: resume)',
  (app.match(/continueFrom: resume/g) || []).length === 2);
ok('devam tabanı otomatik denemede de sabitleniyor (resumeFromPartial)',
  /function resumeFromPartial\(msg\) \{/.test(app) && /if \(resume && !opts\.continueFrom\) resumeFromPartial\(reuse\);/.test(app));
ok('kısmi iş ölçütü metin/araç izine bakıyor',
  /function hasResumableWork\(msg\) \{\s*\n\s*return !!continueContextOf\(msg\);/.test(app));
ok('otomatik devam işareti tazeleme yolunda tanınıyor',
  /if \(msg\.meta\.continuing \|\| msg\.meta\.autoResume\) \{/.test(app));
ok('taban yoksa tazeleme yoluna düşülüyor (içerik yinelenmez)',
  /if \(base\) \{ applyBase\(msg, base\); return true; \}/.test(app));
ok('kopan denemede yarıda kalan araç kartı donuyor (dönen simge kalmaz)',
  /function freezeDanglingTools\(msg\) \{/.test(app) && /kesildi — sonuç gelmedi/.test(app));
ok('başarılı yeniden bağlanmadan sonra durum satırı kapanıyor',
  /delete msg\.meta\.note;\s*\n\s*delete msg\.meta\.autoResume;/.test(app));
ok('kullanıcı durdurunca otomatik devam işareti de siliniyor',
  /delete last\.meta\.autoResume;/.test(app));
ok('alt ajan motoru da kaldığı yerden sürüyor',
  /A\.resumeFromPartial\(reuseMsg\)/.test(subs) && /\.\.\.\(resume \? \{ continueFrom: true \} : \{\}\)/.test(subs));
ok('kaldığı yerden sürme yardımcıları alt ajan motoruna veriliyor',
  /hasResumableWork, resumeFromPartial,/.test(app));

// ── 16. HİZMET KESİNTİSİ tek katmanda tükenir (502/503/504) ────────────────
// Sözleşme: sağlayıcı katmanı kendi bütçesini tükettiğinde hata `service_down`
// ile işaretlenir; arayüz katmanı bu işareti görünce AYNI turu sıfırdan on kez
// daha koşmaz. Aksi hâlde iki bütçe çarpışıyordu (ölçüldü: iç 10 × dış 10 ≈
// 6 dakika, uca yüzden fazla istek — uç ayakta değilken).
ok('sağlayıcı katmanı hizmet kesintisini sınıflıyor',
  /function isServiceDownTurnError\(e\) \{/.test(agentSrc)
  && /status === 502 \|\| status === 503 \|\| status === 504/.test(agentSrc)
  && /SERVICE_DOWN_RE/.test(agentSrc));
ok('hizmet kesintisinde bekleme tavanı büyüyor (10 sn), varsayılan korunuyor',
  /const RETRY_SERVICE_CAP_MS = 10000;/.test(agentSrc)
  && /const RETRY_CAP_MS = 3500;/.test(agentSrc)
  && /retryDelayMs\(attempt, retryAfterMs, capMs\)/.test(agentSrc));
ok('coder döngüsü uzun tavanı kullanıyor',
  /retryDelayMs\(attemptNo, e\.retryAfterMs, serviceDown \? RETRY_SERVICE_CAP_MS : 0\)/.test(agentSrc));
ok('sohbet döngüsü uzun tavanı kullanıyor',
  /retryDelayMs\(chatAttempt, e\.retryAfterMs, chatServiceDown \? RETRY_SERVICE_CAP_MS : 0\)/.test(agentSrc));
ok('bütçe tükenince işaret konuyor (tek yardımcı, iki döngü)',
  /function retriesExhausted\(e\) \{/.test(agentSrc)
  && (agentSrc.match(/retriesExhausted\(e\)/g) || []).length >= 2);
ok('hizmet kesintisi mesajı eyleme dönük (Yeniden dene + başka model)',
  /function serviceDownHint\(e\) \{/.test(agentSrc)
  && /"Yeniden dene" ile tekrar deneyin/.test(agentSrc)
  && /Ayarlar → Model ayarlarından başka bir model seçin/.test(agentSrc)
  && /bu tarafta bir sorun yok/.test(agentSrc));
ok('5xx ham İngilizce metin yerine Türkçe açıklama taşıyor',
  /sağlayıcının ucuna şu an ulaşılamıyor \(\$\{res\.status\}\)/.test(agentSrc));
ok('hata çerçevesi service_down taşıyor (coder)',
  /emit\('error', \{ message: msg, plan_gate: gate, service_down: serviceDown \}\)/.test(agentSrc));
ok('ağ geçidi işareti iki yolda da arayüze taşıyor',
  /send\('error', \{ message: msg, service_down: e && e\.service_down === true \}\)/.test(gwSrc)
  && /emit\('error', \{ message: msg, service_down: e && e\.service_down === true \}\)/.test(gwSrc)
  && /type: 'local_search_error', service_down:/.test(gwSrc));
// İki ayrı sohbet akışı vardır (köprü karesi + alt ajan/sohbet tamamlama):
// ikisi de işareti okumalı — biri unutulursa o yolda çift deneme geri gelir.
ok('arayüz işareti hata karesinden okuyor (coder + iki sohbet akışı)',
  /if \(j\.service_down\) msg\.meta\.serviceDown = true;/.test(app)
  && (app.match(/if \(j\.error\.service_down\) msg\.meta\.serviceDown = true;/g) || []).length >= 2);
ok('arayüz tükendi işaretinde turu sıfırdan koşmuyor',
  /const providerExhausted = !!\(err && msg && msg\.meta && msg\.meta\.serviceDown\);/.test(app)
  && /const transient = \(!!err && !providerExhausted && isTransientError\(err\)\) \|\| idleOut;/.test(app));
ok('tükendi durumu kullanıcıya yazılıyor',
  /sağlayıcının ucuna ulaşılamadı — deneme bütçesi/.test(app)
  && /tükendi, tur burada durdu/.test(app));
ok('bayat işaret temizleniyor (yeni deneme kendi hakkıyla başlar)',
  (app.match(/delete msg\.meta\.serviceDown;/g) || []).length >= 2);

console.log('\n' + (fail ? 'FAIL' : 'PASS') + ' — ' + pass + '/' + (pass + fail) + ' kontrol');
process.exit(fail ? 1 : 0);