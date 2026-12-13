#!/usr/bin/env node
// notify-check.mjs — bildirime TIKLAMA sözleşmesini doğrular.
//
// Sözleşme: masaüstü bildirimi hangi iş için çıktıysa tıklama oraya götürür —
// coder koşusu bitti bildirimi o sohbeti, zamanlanmış görev bildirimi görevin
// sohbetini, sürüm bildirimi Ayarlar → Güncelleme'yi açar. Eskiden tıklama
// hiçbir şey yapmıyordu.
//
// Zincirin üç halkası AYRI AYRI denetlenir (biri kopsa tıklama sessizce ölür):
//   1) YÜZEY  — `app:notifyClick` olayı shared/remona-api.js'te tanımlı ve
//               uzak arayüz yüzeyinde DURUYOR, ama ana süreç onu yansıtmıyor
//               (fanout dışı): tıklama masaüstü bildiriminde olur, hedefi de
//               masaüstü penceresidir — yansıtılsaydı ana makinedeki bir
//               tıklama açık telefon oturumlarını da o sohbete çekerdi.
//               Ayrıca `app:notify` yöntemi hâlâ aynı kanalda (tıklama hedefi
//               bu çağrının yükünde gidiyor).
//   2) ÇAĞIRAN — renderer'daki HER `window.remona.notify({…})` çağrısı bir
//               hedef taşır (`chatId` ya da `target`); hedefsiz bildirim
//               tıklamada yalnız pencereyi öne alırdı.
//   3) MAIN   — ana süreç tıklamayı yakalar: pencereyi öne alır, bildirim
//               nesnesini canlı tutar (çöp toplanırsa 'click' gelmez) ve
//               hedefi `app:notifyClick` ile renderer'a yollar.
//   4) GEZİNME — notifyClickOpen'ın GERÇEK gövdesi sahte bağlamda koşulur:
//               sohbet açılır, alt ajan sohbeti ana sohbete çözülür, silinmiş
//               sohbet dürüst bir bildirimle döner, hedefsiz yük gezinmez,
//               `target:'update'` Ayarlar'ın GERÇEK bir bölümünü açar.
//
// Bu bir KAYNAK denetimidir: Electron gerekmez, saniyeler içinde biter.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };

const src = (p) => fs.readFileSync(path.join(root, p), 'utf8');
// app.js yolu argv[2] ile degistirilebilir: kapi DUYARLILIGI boyle sinanir
// (kopyaya eski davranis enjekte edilir, kapinin dustugu gorulur).
const appSrc = src(process.argv[2] || 'renderer/app.js');
const mainSrc = src('main.js');
const html = src('renderer/index.html');

// ── 1) yüzey: olay tanımlı + fanout dışı ──────────────────────────────────
console.log('— yüzey (shared/remona-api.js) —');
const api = require(path.join(root, 'shared', 'remona-api.js'));
ok(!!api.events.onNotifyClick, 'events.onNotifyClick tanımlı');
ok(api.events.onNotifyClick && api.events.onNotifyClick.channel === 'app:notifyClick',
  "kanal adı 'app:notifyClick' (bulundu: " + (api.events.onNotifyClick || {}).channel + ')');
ok(api.methods.notify && api.methods.notify.channel === 'app:notify',
  "notify yöntemi 'app:notify' kanalında kalıyor (hedef yükün içinde gider)");
ok(!!api.events.onNotifyClick && !api.fanoutEvents().includes('app:notifyClick'),
  'olay uzak arayüzlere YANSITILMIYOR (masaüstü tıklaması telefonu gezdirmez)');
// Uzak istemci yüzeyi olay tablosundan üretilir (providers/remote-ui.js →
// `/__bridge.js`): kanal yüzeyde kalmalı, yoksa "web istemcisi masaüstünün
// eksiği olamaz" sözü olay düzeyinde bozulurdu.
const remoteUi = src('providers/remote-ui.js');
ok(/Object\.entries\(events\)/.test(remoteUi),
  'uzak köprü yüzeyi TAM olay tablosundan üretiliyor (kanal yüzeyde duruyor)');

// ── 2) çağıran: her bildirim bir hedef taşır ──────────────────────────────
console.log('— çağıran (renderer/app.js) —');
const calls = [];
for (let i = 0; i < appSrc.length; i++) {
  const at = appSrc.indexOf('window.remona.notify(', i);
  if (at < 0) break;
  calls.push(appSrc.slice(at, at + 600));
  i = at;
}
ok(calls.length >= 2, `notify çağrıları bulundu (${calls.length})`);
const aimless = calls.filter((c) => !/chatId:|target:/.test(c));
ok(aimless.length === 0,
  'her notify çağrısı bir hedef taşır (chatId ya da target)' + (aimless.length ? ` — hedefsiz: ${aimless.length}` : ''));
ok(calls.filter((c) => /chatId: chat\.id/.test(c)).length === calls.length,
  'tüm görev bildirimleri sohbet kimliğini gönderiyor');

// ── 3) main: tıklama yakalanır ────────────────────────────────────────────
console.log('— main (bildirim + tıklama) —');
ok(/function showNotification\(opts\)/.test(mainSrc), 'bildirim tek yoldan çıkar: showNotification()');
const showIdx = mainSrc.indexOf('function showNotification(opts)');
const showBody = showIdx > 0 ? mainSrc.slice(showIdx, showIdx + 1400) : '';
ok(/n\.on\('click'/.test(showBody), "tıklama yakalanıyor (n.on('click'))");
ok(/focusMainWindow\(\)/.test(showBody), 'tıklamada pencere öne alınır');
ok(/sendToRenderer\('app:notifyClick'/.test(showBody), "hedef renderer'a 'app:notifyClick' ile yollanır");
ok(/liveNotifications\.add\(n\)/.test(showBody) && /liveNotifications\.delete\(n\)/.test(showBody),
  'bildirim nesnesi canlı tutulur (çöp toplanırsa tıklama olayı hiç gelmez)');
ok(/route\.chatId \|\| route\.target/.test(showBody), 'hedefsiz bildirimde gezinme yükü gönderilmez');
ok(/function focusMainWindow\(\)/.test(mainSrc) && /isMinimized\(\)\) mainWindow\.restore\(\)/.test(mainSrc),
  'simge durumundaki pencere de geri getirilir');

const notifyIdx = mainSrc.indexOf("ipcMain.handle('app:notify'");
const notifyBody = notifyIdx > 0 ? mainSrc.slice(notifyIdx, notifyIdx + 900) : '';
ok(notifyIdx > 0 && /showNotification\(\{/.test(notifyBody), 'app:notify işleyicisi showNotification kullanır');
ok(/chatId: String\(o\.chatId \|\| ''\)/.test(notifyBody), 'sohbet kimliği işleyicide taşınır');
ok(/screen: o\.screen === 'agent'/.test(notifyBody), 'bildirim hangi ekrandan geldiğini bildirir');
ok(!/new Notification\(/.test(notifyBody), 'app:notify kendi bildirimini kurmaz (tek yol)');

const updIdx = mainSrc.indexOf('reMona güncellemesi');
const updBody = updIdx > 0 ? mainSrc.slice(Math.max(0, updIdx - 500), updIdx + 400) : '';
ok(/route: \{ target: 'update' \}/.test(updBody), "sürüm bildirimi hedefi 'update'");
ok(!/new Notification\(/.test(updBody), 'sürüm bildirimi de tek yoldan çıkar');

// ── 4) gezinme: notifyClickOpen'ın GERÇEK gövdesi ─────────────────────────
console.log('— notifyClickOpen çalışma zamanı —');

// Başlıktan itibaren eşit sayıda süslü kapanana kadar al (fonksiyon gövdesi).
function extractFn(srcText, header) {
  const i = srcText.indexOf(header);
  if (i < 0) return null;
  let depth = 0, started = false;
  for (let j = i; j < srcText.length; j++) {
    const ch = srcText[j];
    if (ch === '{') { depth++; started = true; }
    else if (ch === '}') { depth--; if (started && depth === 0) return srcText.slice(i, j + 1); }
  }
  return null;
}
const fnSrc = extractFn(appSrc, 'async function notifyClickOpen(route)');
ok(!!fnSrc, 'notifyClickOpen gövdesi bulundu');

function harness(chats) {
  const calls = { selected: [], settings: [], toasts: [] };
  const ctx = {
    state: { chats },
    selectChat: async (id) => { calls.selected.push(id); },
    openSettings: (t) => { calls.settings.push(t); },
    toast: (m) => { calls.toasts.push(String(m)); },
    console: { warn() {}, log() {}, error() {} },
    window: {},
  };
  vm.createContext(ctx);
  vm.runInContext(`${fnSrc}\n;__open = notifyClickOpen;`, ctx);
  return { open: ctx.__open, calls };
}

const h1 = harness([{ id: 'c1', mode: 'agent' }]);
await h1.open({ chatId: 'c1', screen: 'agent' });
ok(h1.calls.selected.length === 1 && h1.calls.selected[0] === 'c1',
  'tıklama hedef sohbeti açar (seçilen: ' + h1.calls.selected.join(',') + ')');

const h2 = harness([{ id: 'c1', mode: 'agent' }, { id: 'c2', sub: { parentId: 'c1' } }]);
await h2.open({ chatId: 'c2' });
ok(h2.calls.selected.length === 1 && h2.calls.selected[0] === 'c1',
  'alt ajan bildirimi ANA sohbeti açar (seçilen: ' + h2.calls.selected.join(',') + ')');

const h3 = harness([]);
await h3.open({ chatId: 'silinmis' });
ok(h3.calls.selected.length === 0 && h3.calls.toasts.length === 1,
  'silinmiş sohbette gezinme yok, dürüst bildirim var');

const h4 = harness([{ id: 'c1' }]);
await h4.open({ screen: 'chat' });
ok(h4.calls.selected.length === 0 && h4.calls.settings.length === 0,
  'hedefsiz yük hiçbir gezinme yapmaz (tıklama yine pencereyi öne alır)');

const h5 = harness([{ id: 'c1' }]);
await h5.open({ target: 'update' });
ok(h5.calls.settings.length === 1 && h5.calls.settings[0] === 'guncelleme',
  "sürüm bildirimi Ayarlar → Güncelleme açar (açılan: " + h5.calls.settings.join(',') + ')');

// Gezinmenin hedefi GERÇEK bir bölüm olmalı (boş ekran hatasının kökü buydu).
const panels = [...html.matchAll(/<section class="set-panel" data-spanel="([a-z]+)"/g)].map((m) => m[1]);
ok(panels.includes('guncelleme'), "'guncelleme' gerçek bir Ayarlar bölümü (index.html)");

// ── 5) bağlantı: olay renderer'da dinleniyor ──────────────────────────────
console.log('— bağlantı —');
ok(/window\.remona\.onNotifyClick\(\(route\) => \{ notifyClickOpen\(route\); \}\)/.test(appSrc),
  "renderer 'app:notifyClick' olayını notifyClickOpen'a bağlar");
ok(/if \(window\.remona\.onNotifyClick\)/.test(appSrc),
  'olay yoksa (eski yüzey) sessizce atlanır');



// -- 6) gurultu: TUR basina tek hata bildirimi -----------------------------
console.log('-- bildirim gurultusu (tur basina tek hata) --');

// Govde cikarici: parametre listesindeki `{}` varsayilanlari govde sanilmasin.
// (extractFn basta gelen ilk kapanista kesiyor; o yuzden burada once
// parametrelerin kapanisi bulunur, sonra govdenin susluleri dengelenir.)
function fnBody(srcText, name) {
  const start = srcText.indexOf('function ' + name + '(');
  if (start < 0) return null;
  let i = srcText.indexOf('(', start);
  let depth = 0;
  for (; i < srcText.length; i++) {
    if (srcText[i] === '(') depth++;
    else if (srcText[i] === ')') { depth--; if (depth === 0) { i++; break; } }
  }
  const open = srcText.indexOf('{', i);
  if (open < 0) return null;
  depth = 0;
  for (let j = open; j < srcText.length; j++) {
    if (srcText[j] === '{') depth++;
    else if (srcText[j] === '}') { depth--; if (depth === 0) return srcText.slice(start, j + 1); }
  }
  return null;
}

// (a) KAYNAK: runAgent her yeniden baglanma denemesinde kosar. Bildirim
// oradan cikarsa reconnect basina yeni bir "hata ile bitti" duser — asil
// sikayet buydu. Duzeltme: runAgent hic bildirim uretmez.
const fnRunAgent = fnBody(appSrc, 'runAgent');
ok(!!fnRunAgent && fnRunAgent.length > 3000,
  'runAgent govdesi cikarildi (gercek govde: ' + (fnRunAgent ? fnRunAgent.length : 0) + ' bayt)');
ok(!!fnRunAgent && !/window\.remona\.notify\(/.test(fnRunAgent),
  'runAgent kendi bildirimini cikarmaz (her denemede kosan yer)');

// (b) KAYNAK: defter TUR duzeyinde tutulur — turun basinda acilir, sonuc
// dallarinda bir kez kapanir.
const fnRetry = fnBody(appSrc, 'runTurnWithRetry');
ok(!!fnRetry && fnRetry.length > 3000 && /TRANSIENT_DELAYS/.test(fnRetry),
  'runTurnWithRetry govdesi cikarildi (gercek govde: ' + (fnRetry ? fnRetry.length : 0) + ' bayt)');
ok(!!fnRetry && /resetRunNotify\(chat\.id\)/.test(fnRetry),
  'runTurnWithRetry turun basinda defteri acar (yeni turun hatasi duyulur)');
ok(!!fnRetry && /notifyRunEnd\(chat, msg, 'error'\)/.test(fnRetry),
  'turun ilk kopmasi tur duzeyinde duyurulur (error)');
ok(!!fnRetry && (fnRetry.match(/notifyRunEnd\(chat, msg, 'end'\)/g) || []).length === 2,
  'iki sonuc dali da (basari / vazgecme) turun sonucunu bir kez soyler');

// (c) CALISMA ZAMANI: app.js'teki GERCEK helper'lar yalitilmis baglamda
// kosar (kopya degil) — sozlesme davranisla kanitlanir.
const helperStart = appSrc.indexOf('const runNotify = new Map();');
const fnNotify = fnBody(appSrc, 'notifyRunEnd');
ok(helperStart > 0 && !!fnNotify, 'bildirim defteri + notifyRunEnd bulundu');
const helperSrc = helperStart > 0 && fnNotify
  ? appSrc.slice(helperStart, appSrc.indexOf(fnNotify) + fnNotify.length) : '';
const sent = [];
const noise = {
  window: { remona: { notify: (o) => sent.push(o) } },
  document: { hasFocus: () => false },
  console: { warn() {}, log() {}, error() {} },
};
vm.createContext(noise);
vm.runInContext(helperSrc + '\n;__h = { notifyRunEnd, resetRunNotify };', noise);
const H = noise.__h || {};
const agentChat = { id: 'g1', title: 'Gorev', mode: 'agent' };
const failMsg = { meta: { agent: { steps: 2, tool_calls: 4 }, error: 'ECONNRESET', retryError: 'ECONNRESET' } };
H.resetRunNotify && H.resetRunNotify('g1');
const firstErr = !!(H.notifyRunEnd && H.notifyRunEnd(agentChat, failMsg, 'error'));
const secondErr = !!(H.notifyRunEnd && H.notifyRunEnd(agentChat, failMsg, 'error'));
ok(firstErr && !secondErr && sent.length === 1,
  'ilk kopma bildirilir, ayni turun ikinci kopmasi SESSIZ (bulunan: ' + sent.length + ')');
ok(/yeniden/i.test((sent[0] && sent[0].title) || ''),
  'ilk bildirim \'yeniden baglaniliyor\' der (bulunan: ' + ((sent[0] && sent[0].title) || '-') + ')');
const end1 = !!(H.notifyRunEnd && H.notifyRunEnd(agentChat, failMsg, 'end'));
const end2 = !!(H.notifyRunEnd && H.notifyRunEnd(agentChat, failMsg, 'end'));
ok(end1 && !end2 && sent.length === 2,
  'turun sonucu bir kez haber verilir');
H.resetRunNotify && H.resetRunNotify('g1');
ok(!!(H.notifyRunEnd && H.notifyRunEnd(agentChat, failMsg, 'error')) && sent.length === 3,
  'YENI turun hatasi yeniden duyurulur (defter tur basina)');
const subChat = { id: 'g2', mode: 'agent', sub: { parentId: 'g1' } };
H.resetRunNotify && H.resetRunNotify('g2');
ok(!(H.notifyRunEnd && H.notifyRunEnd(subChat, failMsg, 'error')) && sent.length === 3,
  'alt ajan sohbeti kendi bildirimini cikarmaz (ana tur haber verir)');
console.log('\n' + (fail ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);
