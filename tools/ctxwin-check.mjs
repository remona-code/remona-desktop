#!/usr/bin/env node
// ctxwin-check.mjs — bağlam pencereleri paneli + Ekle menüsü + izin modları +
// plan→onay akışı: kaynak ve saf fonksiyon denetimi (Electron gerekmez).
//
// Denetlenenler:
//   1) stats.js: breakdownContext / fmtTok / cacheHitRate / usage* (gerçek kod)
//   2) composer: bağlam halkası + panel (btnCtx/ctxPop, usage olayı, usageLog)
//   3) Ekle (+) menüsü: EKLE/EKLENTİLER bölümleri, süzgeç, @ / $ tetikleri
//   4) izin modları: dört mod + "önce planla" anahtarı + plan onay kartı
//   5) onay kanalı: /v1/agent/approve + ASK_TOOLS kapısı (yerel döngü + ağ geçidi)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };
const read = (p) => fs.readFileSync(p, 'utf8');

const statsSrc = read(path.join(root, 'renderer', 'stats.js'));
const appSrc = read(path.join(root, 'renderer', 'app.js'));
const html = read(path.join(root, 'renderer', 'index.html'));
const css = read(path.join(root, 'renderer', 'styles.css'));
const agentSrc = read(path.join(root, 'providers', 'agent.js'));
const gwSrc = read(path.join(root, 'providers', 'gateway.js'));
const mainSrc = read(path.join(root, 'main.js'));
const preloadSrc = read(path.join(root, 'preload.js'));
const apiSrc = read(path.join(root, 'shared/remona-api.js'));
const termSrc = read(path.join(root, 'renderer', 'terminal.js'));
const palSrc = read(path.join(root, 'renderer', 'palette.js'));

// ── 1) stats.js saf fonksiyonları (gerçek kod çalıştırılır) ─────────────
function loadStats() {
  // stats.js IIFE'si API'yi window.RemonaStats'a bağlar (Node'da module.exports
  // yolu da var; burada tarayıcı yolunu taklit ediyoruz).
  const ctx = { window: {}, document: undefined };
  vm.createContext(ctx);
  vm.runInContext(statsSrc, ctx);
  return ctx.window.RemonaStats;
}
const S = loadStats();

console.log('— biçimlendirme —');
ok(S.fmtTok(128100) === '128,1B', 'fmtTok(128100) = ' + S.fmtTok(128100));
ok(S.fmtTok(1000000) === '1M', 'fmtTok(1000000) = ' + S.fmtTok(1000000));
ok(S.fmtTok(4096) === '4,1B', 'fmtTok(4096) = ' + S.fmtTok(4096));
ok(S.fmtTok(900) === '900', 'fmtTok(900) = ' + S.fmtTok(900));

console.log('— kategori kırılımı —');
ok(Array.isArray(S.CTX_ROWS) && S.CTX_ROWS.length === 6, 'altı kategori satırı (Mesajlar…Meta bağlam)');
ok(S.CTX_ROWS.map((r) => r.label).join('|') === 'Mesajlar|Sistem araçları|MCP araçları|Beceriler|Sistem istemi|Meta bağlam',
  'kategori etiketleri ZCode panelindeki sırayla');
{
  // 100 + 0 + 0 + 0 + 100 + 0 = 200 token → iki kategori %50.
  const bd = S.breakdownContext({ messages: 400, tools: 0, mcp: 0, skills: 0, system: 400, meta: 0 });
  const pcts = bd.rows.map((r) => Math.round(r.pct));
  ok(pcts.join(',') === '50,0,0,0,50,0', 'yüzdeler bilinen parçalara oranlanır: ' + pcts.join(','));
  const unknown = S.breakdownContext({ messages: 400, tools: null, mcp: null, skills: 0, system: 400, meta: 0 });
  const t = unknown.rows.find((r) => r.key === 'tools');
  ok(t && t.tokens === null && t.pct === null, 'bilinmeyen kategori "—" kalır (uydurma yok)');
  const empty = S.breakdownContext(null);
  ok(empty.tokens === 0 && empty.rows.every((r) => r.tokens === null && r.pct === null),
    'veri yokken tüm satırlar "—" (uydurma yüzde yok)');
}

console.log('— önbellek isabeti —');
ok(S.usageCached({ prompt_tokens_details: { cached_tokens: 700 } }) === 700, 'OpenAI cached_tokens okunur');
ok(S.usageCached({ prompt_cache_hit_tokens: 500 }) === 500, 'DeepSeek prompt_cache_hit_tokens okunur');
ok(S.usageCached({ cache_read_input_tokens: 300 }) === 300, 'Anthropic cache_read_input_tokens okunur');
ok(S.usagePrompt({ input_tokens: 100, cache_read_input_tokens: 300, cache_creation_input_tokens: 50 }) === 450,
  'Anthropic girdi toplamı önbellek alanlarını kapsar');
{
  const hit = S.cacheHitRate([{ prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 900 } },
    { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 700 } }]);
  ok(hit && Math.round(hit.rate) === 80 && hit.samples === 2, 'ortalama isabet: %' + Math.round(hit.rate));
  ok(S.cacheHitRate([]) === null, 'ölçüm yoksa null (satır "—" gösterir)');
  ok(S.cacheHitRate([{ completion_tokens: 5 }]) === null, 'girdi token yoksa ölçüm sayılmaz');
}

// ── 2) composer: halka + panel ─────────────────────────────────────────
console.log('— bağlam halkası ve panel —');
ok(/id="btnCtx"/.test(html) && /id="ctxPop"/.test(html), 'composer şeridinde halka + panel');
ok(/id="ctxPop"[\s\S]{0,80}aria-label="Bağlam pencereleri"/.test(html), 'panel erişilebilir ad taşır');
ok(/id="btnCtx"[\s\S]{0,200}aria-expanded="false"/.test(html), 'halka aria-expanded taşır');
ok(!/id="ctxUsage"/.test(html), 'eski alt satır metni kaldırıldı (bilgi tek yerde: halka)');
ok(/function openCtxPop\(\)/.test(appSrc) && /function closeCtxPop\(\)/.test(appSrc), 'panel aç/kapa yolları');
ok(/function renderCtxPop\(\)/.test(appSrc), 'panel içeriği tek yerden basılır');
ok(/agentCtxParts/.test(appSrc) && /agentCtxParts/.test(apiSrc) && /agent:ctxParts/.test(mainSrc),
  'parça sayımı IPC hattı (renderer → yüzey tablosu → main)');
ok(/agentCtxParts\(\{[\s\S]{0,220}provider: provider \? \(provider\.label \|\| provider\.id\) : ''/.test(appSrc)
  && /baseUrl: provider \? provider\.baseUrl : ''/.test(appSrc),
  'parça sayımı sağlayıcı + adres bilgisiyle istenir (köprü ayrımı kaldırıldı)');
ok(/case 'usage':/.test(appSrc) && /function pushUsage\(/.test(appSrc), 'usage olayı sohbete yazılır');
ok(/chat\.usageLog/.test(appSrc) && /usageLog\.length > 120/.test(appSrc), 'usage günlüğü tavanlı tutulur');
ok(/function ctxLastUsage\(/.test(appSrc), 'ölçülen son tur tercih edilir (tahmin yerine)');
ok(/ctx-bar/.test(css) && /ctx-row\[data-cat="messages"\]/.test(css), 'panel stilleri (bar + kategori noktaları)');
ok(/\.ctx-chip\[data-level="warn"\]/.test(css) && /dataset\.level = pct >= 95/.test(appSrc), 'halka %80/%95 eşiklerinde renk değiştirir');

// ── 3) Ekle (+) menüsü + tetikler ──────────────────────────────────────
console.log('— Ekle (+) menüsü —');
ok(['add','plugins','files','skills','chats','tasks'].every((k) => html.includes('data-sec="'+k+'"')),
  'EKLE · EKLENTİLER · DOSYALAR · BECERİLER · SOHBETLER · GÖREVLER bölümleri');
for (const kind of ['image', 'text', 'goal', 'workflow', 'automations']) {
  ok(new RegExp(`data-add="${kind}"`).test(html), `satır: ${kind}`);
}
// Not: beceri/MCP/hooks satırları köprü döneminden kalan yüzeylerdi ve
// kaldırıldı; menüde yalnız kalan beş satır sınanır.
ok(html.includes('id="attSearch"') && html.includes('Eklenti, dosya ve sohbet ara'), 'menü süzgeci (arama kutusu)');
ok(html.includes('class="att-hints"') && html.includes('<b>@</b> Bağlam')
  && html.includes('<b>/</b> Yetenekler') && html.includes('<b>'+String.fromCharCode(36)+'</b> Beceriler'),
  '@ bağlam · / yetenekler · '+String.fromCharCode(36)+' beceriler ipuçları');
ok(/function filterAddMenu\(/.test(appSrc) && /sec\.hidden = n === 0/.test(appSrc), 'süzgeç bölüm başlığını da gizler');
ok(/e\.key === '@' \|\| e\.key === '\/'/.test(appSrc), 'besteci @ / tetiklerini dinler');
ok(/prev && !\/\\s\/\.test\(prev\)/.test(appSrc), 'tetik yalnız kelime başında (e-posta @ içinde menü açmaz)');
ok(/RemonaPalette\.open\(\)/.test(appSrc), '"/" komut paletini açar');
ok(/push\('slash-refactor'/.test(appSrc) && /push\('slash-test'/.test(appSrc) && /push\('slash-fix'/.test(appSrc) && /push\('slash-explain'/.test(appSrc) && /push\('slash-doc'/.test(appSrc) && /push\('slash-review'/.test(appSrc),
  'geliştirici slash komutları (/refactor, /test, /fix, /explain, /doc, /review) tanımlı');
ok(/document\.activeElement === composerInp \? '\/' : ''/.test(palSrc),
  'komut paleti besteciden açılınca "/" ile başlar');
// Kullanıcı isteği (2026-10-21): "Yerel sunucu hazır" bildirimi KALDIRILDI
// (her koşuda toast basıyordu). Kapı artık TERSİNİ sınar: algılama bloğu
// geri eklendiğinde düşer, yani sessizlik sözleşme hâline gelir.
ok(!/Yerel sunucu hazır/.test(appSrc) && !/RemonaServerDetect/.test(appSrc) && !/RemonaServerDetect/.test(termSrc),
  'yerel sunucu bildirimi basılmıyor (kaldırıldı — geri mi eklendi?)');
ok(/async function editGoal\(/.test(appSrc) && /HEDEF \(kullanıcının sabitlediği\)/.test(appSrc),
  'hedef (Goal) sohbete sabitlenir ve göreve not olur');
ok(/id="btnGoal"/.test(html) && /goal-chip/.test(css), 'hedef rozeti (doluysa görünür)');
ok(/const WORKFLOWS = \[/.test(appSrc) && /function insertWorkflow\(/.test(appSrc), 'iş akışı şablonları besteye eklenir');
ok(/placeholder="reMona'ya bir şey sor…/.test(html)
  && /@ bağlam · \/ komutlar/.test(appSrc)
  && /'Görevi yaz…/.test(appSrc),
  'besteci yer tutucusu @ / ipuçlarını taşır (renderChat moda göre yazar)');
// Eklem menüsü satırları artık mod ayrımı YAPMAZ: "Görseller" coder'da da
// geçerlidir (görsel görev turuyla birlikte modele gider) — `chat-only`
// sınıfı renderer'dan kaldırıldı. Eski iddia bunun tersini arıyordu.
ok(/id="attMenu"/.test(html) && /Ekle \(\+\) menüsü her iki modda açıktır/.test(appSrc)
  && !/chat-only/.test(css) && !/chat-only/.test(appSrc),
  'Ekle (+) menüsü her iki modda açık ("Görseller" satırı coder\'da da geçerli)');

// ── 4) izin modları + plan→onay ────────────────────────────────────────
console.log('— izin modları ve plan onayı —');
// ZCode `Yr` listesi: dört satır, bu SIRAYLA — build / guarded / plan / yolo.
// `edit` (bizde `build` = Otomatik düzenle) kendi menüsünde de listelenmez.
const MENU_MODES = ['ask', 'guarded', 'plan', 'full'];
for (const mode of MENU_MODES) {
  ok(new RegExp(`<button data-perm="${mode}" role="option"`).test(html), `mod satırı (option): ${mode}`);
}
ok(!/<button data-perm="build" role="option"/.test(html),
  'listelenmeyen mod (build = ZCode edit) menüde satır AÇMAZ');
{
  const order = [...html.matchAll(/<button data-perm="([a-z]+)" role="option"/g)].map((m) => m[1]).join(',');
  ok(order === MENU_MODES.join(','), `menü sırası ZCode ile aynı (${order})`);
}
ok(/Değişiklikten önce sor/.test(html) && /Otonom mod/.test(html) && /Plan modu/.test(html) && /Full access/.test(html),
  'ZCode menü adları (Değişiklikten önce sor / Otonom mod / Plan modu / Full access)');
ok(/Her dosya değişikliğinden önce sorar/.test(html) && /Risk olduğunda sorar/.test(html)
  && /Düzenlemeden önce kodu inceler ve plan sunar/.test(html) && /Daha az onayla düzenler ve komut çalıştırır/.test(html),
  'açıklama satırları ZCode mode.description.glm.* ile birebir');
ok(/const PERM_MODES = \{[\s\S]{0,600}ask: \{/.test(appSrc), 'PERM_MODES ask taşır');
// İzin seçici artık TEK seçimli bir listedir: "önce planla" anahtarı yok, plan
// modu listenin birinci satırıdır (tek tıkla gir, tek tıkla çık).
ok(/id="permMenu"[^>]*role="listbox"/.test(html), 'izin menüsü tek seçimli bir liste (listbox)');
ok(/id="btnPerm"[^>]*aria-haspopup="listbox"/.test(html), 'chip menüyü listbox olarak açar');
ok(!/permPlanFirst/.test(html) && !/pm-switch/.test(css) && !/pm-knob/.test(css),
  '"önce planla" anahtarı kaldırıldı (HTML + CSS)');
ok(/role="option" aria-selected/.test(html) && /class="pm-check"/.test(html),
  'dört mod satırı seçilebilir (option) ve ✓ işareti taşır');
ok(/function renderPermMenu\(/.test(appSrc) && /aria-selected/.test(appSrc) && /paintPermCursor/.test(appSrc),
  'menü açılışı seçili satırı işaretler (✓ + klavye imleci)');
ok(/function onPermListKey\(/.test(appSrc) && /onPermListKey\(e\)/.test(appSrc),
  'klavye sözleşmesi bağlı (↑/↓ imleç, Enter seçer, Esc kapatır)');
ok(/chat\.planFirst = next === 'plan'/.test(appSrc), 'plan modu seçimi akışı açar, başka mod kapatır');
ok(/function approvePlan\([\s\S]{0,1200}chat\.planFirst = false/.test(appSrc),
  'onay planFirst\'i kapatır — "başla" yeniden planlamaz');
ok(/data-plan-dismiss[\s\S]{0,900}chat\.planFirst = false/.test(appSrc),
  '"Yalnız plan" da akışı kapatır ve plan modundan çıkar');
ok(/chat\.planFirst === true && execMode !== 'plan'/.test(appSrc), 'planFirst koşuyu plan modunda başlatır');
ok(/msg\.meta\.planFirst = \{ exec: execMode \}/.test(appSrc), 'koşu planı ve uygulama modu kayda geçer');
ok(/mode: sentMode/.test(appSrc) && /mode: sentMode, \/\/ KOŞUYA GİDEN mod/.test(appSrc),
  'gönderilen mod kayda geçer (planFirst plan, onay exec modu)');
ok(/async function approvePlan\(/.test(appSrc) && /function planApproveTaskText\(/.test(appSrc),
  'plan onayı aynı turu seçilen modda sürdürür');
// ZCode `ExitPlanMode` yüzeyi: TEK "Onayla" (mod seçimi YOK — plan moduna
// girmeden önceki moda dönülür), serbest metin geri bildirimi ve "Yalnız plan".
ok(/data-plan-approve/.test(appSrc) && /data-plan-feedback/.test(appSrc) && /data-plan-dismiss/.test(appSrc),
  'onay kartı: Onayla / geri bildirim / Yalnız plan (ZCode ExitPlanMode)');
ok(/planPrevMode/.test(appSrc) && !/data-plan-exec/.test(appSrc),
  'plan onayı önceki izin moduna döner (eski mod seçim düğmeleri kaldırıldı)');
ok(/m\.meta\.agent && m\.meta\.agent\.mode === 'plan'/.test(appSrc), 'onay kartı yalnız plan koşusu bitince çıkar');
ok(/pm-check/.test(css) && /\.perm-menu button\[aria-selected="true"\]/.test(css),
  'seçili satır görseli (✓ + vurgu zemin) ve erişilebilir durumu');
// Koşu isteğinde mod TEK kaynaktan yazılır: planFirst plan'ı ya da onay modu.
ok(!/^\s*mode: permOf\(chat\),/m.test(appSrc), 'koşu payload modu permOf(chat) ile yazılmaz (sentMode)');
// ZCode `v4-composer-plan-marker`: plan modu açıkken besteci, mod çipinin
// yanında ince ayraç + "Plan" düğmesi basar; düğme planı KAPATIR (ZCode
// `a('plan-off')`), başlık/aria `chat.plan.removeMarker` metnidir.
// Ayraç SÜSDÜR: ZCode `role="separator"` koyar ama bizim `tab-contract`
// kapımız her role="separator"ı sürüklenebilir ayırıcı sayıp
// aria-valuenow/min/max + tabindex ister. Ekran okuyucuya söyleyecek bir şeyi
// olmadığı için doğru karşılık onu erişilebilirlik ağacından ÇIKARMAK:
// `aria-hidden="true"`, rol yok.
ok(/id="planMarker"/.test(html) && /class="plan-marker-sep" aria-hidden="true"/.test(html),
  'composer plan işaretçisi: süs ayraç + işaretçi kabı (ZCode v4-composer-plan-marker)');
ok(/id="btnPlanOff"/.test(html) && /aria-label="Sonraki gönderimden Plan'ı kaldır"/.test(html),
  'plan işaretçisi düğmesi ZCode chat.plan.removeMarker metnini taşır');
ok(/class="pm-bulb"/.test(html) && /class="pm-x"/.test(html) && /class="pm-text">Plan</.test(html)
  && /\.pm-bulb/.test(css) && /\.pm-x/.test(css),
  'işaretçi ampul + çarpı + "Plan" metnini taşır (ZCode hover değişimi)');
ok(/marker\.hidden = permOf\(chat\) !== 'plan'/.test(appSrc),
  'işaretçi yalnız plan modunda görünür (ZCode `planEnabled`)');
ok(/\$\('#btnPlanOff'\)[\s\S]{0,400}setPermMode\(c, PERM_MODES\[c\.planPrevMode\] \? c\.planPrevMode : 'ask'\)/.test(appSrc),
  'işaretçi planı kapatır ve önceki izin moduna döner');
ok(/\.plan-marker\[hidden\] \{ display: none; \}/.test(css) && /\.plan-chip-off:hover \.pm-bulb/.test(css),
  'işaretçi stilleri (gizli durum + hover ampul→çarpı)');
// ZCode `chat.toolCall.planFile`: plan kartı planın yazıldığı dosyayı gösterir.
ok(/payload\.plan_file = path\.relative\(sandbox\.root, written\.file\)/.test(agentSrc),
  'plan dosyası yolu koşu payload\'ına yazılır (çalışma alanına göreli)');
ok(/j\.plan_file \? \{ plan_file: String\(j\.plan_file\) \}/.test(appSrc),
  'plan dosyası yolu mesaj kaydına geçer');
ok(/ac-file-label">Plan dosyası</.test(appSrc) && /\.approval-card \.ac-file \{/.test(css),
  'plan kartı "Plan dosyası" satırını basar (ZCode chat.toolCall.planFile)');

// ── 5) onay kanalı: yerel döngü + ağ geçidi (Go köprüsü kaldırıldı) ────
console.log('— ask onay kanalı —');
// Ask kapısının kapsamı artık AYRI bir araç listesi değil, kural motorunun
// kendisidir (tek doğruluk kaynağı): ASK_TOOLS yalnız istemciye bildirilen araç
// kümesidir, kapı kararını `perm.decide` verir.
ok(/ASK_TOOLS: new Set\(\['write_file', 'edit_file', 'patch', 'bash'\]\)/.test(agentSrc), 'onaya bağlı araç kümesi tek kaynakta');
ok(/mode === 'ask' && \(ruleAsks \|\| mcpNeedsApproval \|\| isPlugin\)/.test(agentSrc)
  && /function needsApproval\(/.test(agentSrc) && /perm\.MODE_RULES\.ask/.test(agentSrc),
  'yerel döngü ask modunda kapıyı çağırır (kural motoru + MCP + eklenti; memory yalnız yazarken)');
ok(/const mcpNeedsApproval = mcp\.isMcpTool\(toolName\) && !mcp\.autoApproved\(sandbox\.root, toolName\)/.test(agentSrc),
  'ask modu MCP çağrılarını da onaya düşürür (autoApprove işaretlisi hariç)');
ok(/onay kanalı yok/.test(agentSrc), 'kanal yoksa çağrı reddedilir (fail closed)');
ok(/\['plan', 'build', 'guarded', 'full', 'ask'\]/.test(agentSrc),
  'yerel döngü ask modunu (ve ZCode paritesiyle guarded/Otonom modu) kabul eder');
ok(/PERMISSION MODE: ASK/.test(agentSrc), 'ask modu sistem notu modele durumu söyler');
ok(/function createApprovalGate\(/.test(gwSrc) && /approvalRuns/.test(gwSrc), 'ağ geçidi onay kapısı tutar');
ok(/\/\^\\\/v1\\\/agent\\\/approve/.test(gwSrc), 'yerel /v1/agent/approve yolu bağlı');
ok(/approve: gate \? \(tool, detail, meta\) => gate\.request\(tool, detail, meta\)/.test(gwSrc), 'kapı yerel koşuya verilir (sensitive meta dahil)');
ok(/reason: sensitive \? 'sensitive' : ''/.test(gwSrc) && /!p\.sensitive/.test(gwSrc),
  'hassas onay isteği reason taşır, toplu onaya kapalı');
ok(/case 'approval':/.test(appSrc) && /data-approval-allow/.test(appSrc) && /data-approval-deny/.test(appSrc),
  'onay kartı satır içi aksiyonlarla basılır');
ok(/\/v1\/agent\/approve/.test(appSrc) && /Bu koşuda hep izin ver/.test(appSrc),
  'karar koşuya POST edilir (hep izin ver dahil)');
ok(/steer: inbox \? \(\) => inbox\.drain\(\) : null/.test(gwSrc) && /typeof steer === 'function'/.test(agentSrc),
  'yerel steer kuyruğu gerçekten boşaltılır (parametre okunur)');

console.log('\n' + (fail ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);
