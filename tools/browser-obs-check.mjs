#!/usr/bin/env node
// browser-obs-check.mjs — gömülü tarayıcının GÖZLEM katmanı (ağ · indirme ·
// çerez) + panel/ajan yüzeyinin sözleşmesi.
//
// Neden ayrı kapı: bu katmanın tamamı main süreçte ve OTURUM (partition)
// başına çalışır. En kritik iddia "bir sohbetin isteği/indirmesi başka
// sohbetin listesinde görünmez" — bunu Electron açmadan, sahte bir session
// nesnesiyle doğrudan sınayabiliriz (browser/observe.js Electron'a bağımlı
// değildir; eline verilen session benzerini kullanır).
//
// Bölümler:
//   1) browser/observe.js davranışı (sahte session; gerçek kod koşar)
//   2) main.js bağlantısı (IPC + kapsam kapısı + indirme bildirimi)
//   3) panel yüzeyi (index.html + renderer/browser.js yürütücüsü)
//   4) ajan yüzeyi (şema, izin kümeleri, biçimlendiriciler)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const has = (src, needle, m) => ok(src.includes(needle), m + '  (' + needle + ')');

const observe = require(path.join(root, 'browser', 'observe.js'));

// ── sahte session: Electron'un kullandığımız yüzeyinin tamamı ─────────────
function fakeSession() {
  const h = { completed: [], error: [], download: [] };
  const cleared = [];
  return {
    webRequest: {
      onCompleted: (_f, cb) => h.completed.push(cb),
      onErrorOccurred: (_f, cb) => h.error.push(cb),
    },
    on: (ev, cb) => { if (ev === 'will-download') h.download.push(cb); },
    cookies: {
      get: async (filter) => ([
        { name: 'sid', value: 'gizli-jeton-degeri', domain: (filter && filter.domain) || 'app.local', path: '/', secure: true, httpOnly: true, session: false, expirationDate: 1234 },
        { name: 'tema', value: 'koyu', domain: 'app.local', path: '/', secure: false, httpOnly: false, session: true, expirationDate: 0 },
      ]),
    },
    clearStorageData: async (opts) => { cleared.push(opts); },
    fire: h,
    cleared,
  };
}

function fakeDownload(filename, url, total) {
  const cbs = { updated: [], done: [] };
  return {
    getFilename: () => filename,
    setSavePath: (p) => { cbs.savedPath = p; },
    getURL: () => url || 'https://app.local/dosya.bin',
    getMimeType: () => 'application/octet-stream',
    getTotalBytes: () => total || 2048,
    getReceivedBytes: () => (cbs.done.length ? (total || 2048) : 1024),
    on: (ev, cb) => { if (ev === 'updated') cbs.updated.push(cb); },
    once: (ev, cb) => { if (ev === 'done') cbs.done.push(cb); },
    fire: cbs,
  };
}

const A = 'persist:remona-chat-sohbetA';
const B = 'persist:remona-chat-sohbetB';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-obs-'));

try {
  // ── 1) ağ gözlemi ───────────────────────────────────────────────────────
  console.log('— ağ gözlemi —');
  const sA = fakeSession();
  observe._resetAll();
  observe.ensure(sA, A, { downloadsDir: dir });
  const empty = observe.network(A);
  ok(empty.total === 0 && Array.isArray(empty.requests), 'gözlem kurulduğunda liste boş başlar');

  sA.fire.completed[0]({ url: 'https://app.local/api/liste', method: 'GET', statusCode: 200, resourceType: 'xhr', fromCache: false });
  sA.fire.completed[0]({ url: 'https://app.local/api/kaydet', method: 'POST', statusCode: 500, resourceType: 'fetch' });
  sA.fire.error[0]({ url: 'https://cdn.local/eksik.js', method: 'GET', resourceType: 'script', error: 'net::ERR_FAILED' });

  const net = observe.network(A);
  ok(net.total === 3, 'üç istek kaydedildi: ' + net.total);
  ok(net.failed === 2, 'iki başarısız istek sayıldı (500 + ağ hatası): ' + net.failed);
  ok(net.requests[0].ok === true && net.requests[0].status === 200, '200 → ok');
  ok(net.requests[1].ok === false && net.requests[1].status === 500, '500 → başarısız');
  ok(net.requests[2].status === 0 && net.requests[2].error === 'net::ERR_FAILED', 'ağ hatası hatasıyla kaydedilir');

  ok(observe.network(A, { failedOnly: true }).requests.length === 2, 'failedOnly süzgeci');
  ok(observe.network(A, { type: 'script' }).requests.length === 1, 'type süzgeci');
  ok(observe.network(A, { contains: '/api/' }).requests.length === 2, 'contains süzgeci');

  // KAPSAM (sandbox) sözleşmesi: A'nın istekleri B'de görünmez.
  const sB = fakeSession();
  observe.ensure(sB, B, { downloadsDir: dir });
  sB.fire.completed[0]({ url: 'https://baska.local/x', method: 'GET', statusCode: 200, resourceType: 'document' });
  ok(observe.network(B).total === 1, 'B kapsamı kendi isteğini görür');
  ok(observe.network(A).total === 3, 'A kapsamı B yazdıktan sonra hâlâ yalnız kendi 3 isteğini görür');
  ok(observe.network(B).requests[0].url.includes('baska.local'), 'B listesinde A isteği yok');

  // Tavan: 400 satır; fazlası düşer ve sayılır.
  const sCap = fakeSession();
  observe.ensure(sCap, 'persist:remona-chat-cap', { downloadsDir: dir });
  for (let i = 0; i < 405; i++) {
    sCap.fire.completed[0]({ url: 'https://app.local/' + i, method: 'GET', statusCode: 200, resourceType: 'other' });
  }
  const capped = observe.network('persist:remona-chat-cap', { limit: 400 });
  ok(capped.total === observe.MAX_REQ && observe.MAX_REQ === 400, 'tavan 400 satır: ' + capped.total);
  ok(capped.dropped === 5, 'düşen kayıt sayısı bildirilir: ' + capped.dropped);
  ok(capped.requests[0].url.endsWith('/5'), 'en eski kayıtlar düşer, yeni kayıtlar kalır');

  // Idempotent kurulum: ikinci ensure aynı kanalı iki kez bağlamaz
  // (webRequest oturum başına TEK dinleyici kabul eder — ikinci kayıt ilkini ezer).
  observe.ensure(sCap, 'persist:remona-chat-cap', { downloadsDir: dir });
  ok(sCap.fire.completed.length === 1, 'ensure idempotent: onCompleted tek kez bağlandı');
  ok(observe.network('persist:remona-chat-cap', { limit: 400 }).total === 400, 'ikinci kurulum kayıtları silmez');

  // ── 2) indirme gözlemi ──────────────────────────────────────────────────
  console.log('— indirme gözlemi —');
  const events = [];
  const sD = fakeSession();
  observe.ensure(sD, 'persist:remona-chat-dl', { downloadsDir: dir, notify: (kind, payload) => events.push([kind, payload]) });
  const item = fakeDownload('rapor.pdf', 'https://app.local/rapor.pdf', 4096);
  sD.fire.download[0]({}, item);
  const d1 = observe.downloads('persist:remona-chat-dl');
  ok(d1.total === 1 && d1.downloads[0].name === 'rapor.pdf', 'indirme kaydedildi: ' + d1.downloads[0].name);
  ok(path.dirname(item.fire.savedPath || '') === dir, 'indirme kendi klasörümüze yönlendirildi');
  ok(events.length === 1 && events[0][0] === 'start' && events[0][1].partition === 'persist:remona-chat-dl',
    'başlangıç bildirimi partition ile gider');
  item.fire.done[0]({}, 'completed');
  const d2 = observe.downloads('persist:remona-chat-dl');
  ok(d2.downloads[0].done === true && d2.downloads[0].state === 'completed', 'bitiş durumu kayda işlenir');
  ok(events.some((e) => e[0] === 'done'), 'bitiş bildirimi gönderilir');
  ok(observe.downloads('persist:remona-chat-dl').downloads.length === 1
    && observe.downloads(A).total === 0, 'indirme listesi de kapsam başına (A listesinde görünmez)');

  // Dosya adı güvenliği: dizin ayırıcıları ve denetim karakterleri temizlenir.
  ok(observe.safeName('../../etc/passwd') === 'passwd', 'yol gezinme denemesi ada indirgenir (önce basename): ' + observe.safeName('../../etc/passwd'));
  ok(observe.safeName('a\u0000b:c?.pdf') === 'a_b_c_.pdf', 'denetim karakterleri _ olur: ' + observe.safeName('a\u0000b:c?.pdf'));
  ok(observe.safeName('') === 'indirilen' && observe.safeName('..') === 'indirilen', 'boş/anlamsız ad güvenli varsayılana düşer');
  // Sessiz üzerine yazma YOK: aynı ad ikinci kez gelirse " (2)" üretilir.
  fs.writeFileSync(path.join(dir, 'var.pdf'), 'x');
  ok(path.basename(observe.freeName(dir, 'var.pdf')) === 'var (2).pdf', 'var olan dosyanın üzerine yazılmaz: ' + path.basename(observe.freeName(dir, 'var.pdf')));
  ok(observe.freeName(dir, 'yeni.pdf') === path.join(dir, 'yeni.pdf'), 'çakışma yoksa ad aynen kullanılır');

  // ── 3) çerezler + depo temizliği ────────────────────────────────────────
  console.log('— çerezler ve oturum deposu —');
  const sC = fakeSession();
  observe.ensure(sC, 'persist:remona-chat-c', { downloadsDir: dir });
  const ck = await observe.cookies(sC, 'persist:remona-chat-c');
  ok(ck.ok === true && ck.total === 2, 'çerezler okundu: ' + ck.total);
  ok(ck.cookies.every((c) => c.value === undefined), 'çerez DEĞERİ dışarı verilmez (yalnız uzunluk)');
  ok(ck.cookies[0].valueLength === 'gizli-jeton-degeri'.length, 'değer uzunluğu bildirilir: ' + ck.cookies[0].valueLength);
  ok(ck.cookies[0].secure === true && ck.cookies[0].httpOnly === true && ck.cookies[1].session === true, 'güvenlik bayrakları taşınır');

  const cl = await observe.clearStorage(sC, 'persist:remona-chat-c', 'cookies');
  ok(cl.ok === true && cl.cleared.join(',') === 'cookies', 'seçmeli temizlik yalnız çerezleri siler');
  await observe.clearStorage(sC, 'persist:remona-chat-c', 'all');
  ok(sC.cleared[1].storages.includes('cache') && sC.cleared[1].storages.includes('localstorage'), 'all → çerez + depo + önbellek');

  const rz = observe.reset('persist:remona-chat-c', 'downloads');
  ok(rz.ok === true && observe.downloads('persist:remona-chat-c').total === 0, 'liste sıfırlama (reset)');
  sC.fire.completed[0]({ url: 'https://app.local/sonra', method: 'GET', statusCode: 200, resourceType: 'other' });
  ok(observe.network('persist:remona-chat-c').total === 1, 'reset kanalları sökmez: sonraki istek yine kaydedilir');

  // ── 4) main.js bağlantısı ───────────────────────────────────────────────
  console.log('— main süreç bağlantısı —');
  const mainSrc = read('main.js');
  const apiSrc = read('shared/remona-api.js');
  has(mainSrc, "const browserObserve = require('./browser/observe')", 'main observe katmanını yükler');
  has(mainSrc, 'function observeAttach(partition)', 'partition başına gözlem kurulur');
  has(mainSrc, "ipcMain.handle('browser:observe'", 'gözlem IPC kanalı var');
  has(mainSrc, 'if (!security.browserPartitionOk(name))', 'gözlem kanalı partition adını kapıdan geçirir');
  has(mainSrc, "sendToRenderer('browserctl:download'", 'indirme ilerlemesi renderer\'a bildirilir');
  has(mainSrc, "ipcMain.handle('browser:savePdf'", 'PDF kaydetme kanalı var');
  has(mainSrc, 'function revealInFolder(target)', 'dosyayı klasörde gösterme kapısı var');
  has(mainSrc, 'file.startsWith(r + path.sep)', 'göster/gizle yalnız uygulamanın kendi klasörlerine izin verir');
  ok(/const roots = \[paths\.all\(\)\.downloads, paths\.all\(\)\.screenshots\]/.test(mainSrc),
    'gösterilebilir kökler indirilenler + ekran görüntüleri');
  has(apiSrc, "browserObserve: { channel: 'browser:observe'", 'API yüzeyinde gözlem kanalı');
  has(apiSrc, "browserSavePdf: { channel: 'browser:savePdf'", 'API yüzeyinde PDF kanalı');
  has(apiSrc, "onBrowserDownload: { channel: 'browserctl:download'", 'API yüzeyinde indirme olayı');
  has(read('providers/paths.js'), "downloads: path.join(data, 'downloads')", 'indirme klasörü veri dizininde (paths.js)');

  // ── 5) panel yüzeyi ─────────────────────────────────────────────────────
  console.log('— panel yüzeyi —');
  const html = read('renderer/index.html');
  const bSrc = read('renderer/browser.js');
  for (const id of ['bpTabConsole', 'bpTabNet', 'bpTabDl', 'bpNetBody', 'bpDlBody', 'bpFullShot', 'bpPdf']) {
    has(html, `id="${id}"`, 'panel öğesi var');
  }
  has(bSrc, 'function observeEnsure(sc)', 'kapsam kurulurken gözlem bağlanır');
  ok(/state\.scopes\.set\(k, sc\);\n\s*\/\/[^\n]*\n\s*observeEnsure\(sc\);/.test(bSrc) || /observeEnsure\(sc\);/.test(bSrc),
    'ensureScope gözlemi kurar (sekmeler açılmasa da)');
  has(bSrc, 'function scopeByPartition(partition)', 'indirme olayı kapsamla eşleştirilir');
  has(bSrc, 'window.remona.onBrowserDownload', 'panel indirme olaylarını dinler');
  has(bSrc, 'function renderDrawer()', 'çekmece (Konsol/Ağ/İndirilenler) çizilir');
  has(bSrc, 'function ensureCkTab()', "çerez sekmesi DOM'a eklenir");
  ok(/function renderDrawer\(\) \{\s*\n\s*ensureCkTab\(\);/.test(bSrc), 'renderDrawer çerez sekmesini kurar');
  ok(/else if \(tab === 'ck'\) renderCk\(\);/.test(bSrc), "renderDrawer 'ck' sekmesini çizer");
  has(bSrc, 'function renderCk()', 'çerez listesi çizilir');
  has(bSrc, "if (sc.drawer === 'ck') loadCk();", 'çerez sekmesi seçilince okunur');
  ok(/sc\.drawer = \(name === 'net' \|\| name === 'dl' \|\| name === 'ck'\)/.test(bSrc), "selectDrawer 'ck' sekmesini kabul eder");
  ok(/\n\s*ck: \[\],/.test(bSrc), 'kapsam kaydında çerez listesi tutulur (sohbet başına)');
  {
    const rck = bSrc.slice(bSrc.indexOf('function renderCk()'), bSrc.indexOf('async function loadCk()'));
    ok(rck.includes('valueLength') && !/c\.value\b/.test(rck), 'çerez DEĞERİ panelde gösterilmez (yalnız uzunluk)');
  }
  has(bSrc, 'function captureFullPage(t)', 'tam sayfa karesi CDP ile alınır');
  has(bSrc, 'captureBeyondViewport: true', 'tam sayfa captureBeyondViewport kullanır');
  has(bSrc, 'async function printPdf(t', 'PDF çıktısı üretilir');
  has(bSrc, "v.debugger.sendCommand('DOM.setFileInputFiles'", 'dosya seçimi CDP ile yapılır');
  has(bSrc, 'function wildcardRe(pattern)', 'wait_for_url joker deseni destekler');
  has(bSrc, 'function annotateShot(', "ref'li kare çizici var (canvas)");
  has(bSrc, 'cv.toDataURL(', "ref'li kare PNG üretir");
  ok(/o\.rect = \{ x: Math\.round\(rb\.left\)/.test(bSrc), 'snapshot öğeleri konum (rect) döndürür');

  // ── ALGI AĞACI kablolaması (P1) ─────────────────────────────────────────
  // Çekirdek mantık (rol/isim/durum/derinlik/ref) SNAPSHOT_CORE_SRC'de durur ve
  // SNAPSHOT_SRC onu enjekte eder. Bu ayrım işe yarar olmalı: tools/browser-bench.mjs
  // çekirdeği GERÇEK dosyadan dilimleyip Node'da koşar. Ayrışırsa bench kırılır —
  // ama önce burada, enjeksiyonun kendisi doğrulanır.
  has(bSrc, 'const SNAPSHOT_CORE_SRC = `', 'algı çekirdeği ayrı kaynak sabiti (bench bu sabiti dilimler)');
  ok(bSrc.includes('${SNAPSHOT_CORE_SRC}'),
    'SNAPSHOT_SRC çekirdeği enjekte ediyor (tek kaynak — kopya yok)');
  for (const fn of ['function buildTree(', 'function treeLines(', 'function selectorMapOf(', 'function assignRefs(', 'function marginOf(']) {
    has(bSrc, fn, 'çekirdek işlevi var');
  }
  ok(/mode: 'tree'/.test(bSrc), 'anlık görüntü modu ağaç olarak bildirilir');
  ok(/tree: treeLines\(nodes\)/.test(bSrc), 'anlık görüntü ağaç metnini döndürür');
  ok(/selectorMap: selectorMapOf\(nodes\)/.test(bSrc), 'anlık görüntü ref seçici haritasını döndürür');
  // GERİYE DÖNÜK UYUM: düz `elements[]` listesi KALMALI. Ağaç yeni birincil
  // biçim, ama eski tüketiciler (şema açıklaması, annotate karesi) onu okumaya
  // devam ediyor; kaldırmak sessiz kırılma olurdu.
  ok(/\n\s*elements,\n/.test(bSrc), 'elements[] düz listesi korunuyor (geriye dönük uyum)');
  ok(/annotate: p\.annotate === true/.test(bSrc), 'kare komutları annotate parametresini iletir');
  const exec = bSrc.slice(bSrc.indexOf('async function exec(cmd, p)'));
  for (const c of ['network', 'downloads', 'cookies', 'storage', 'full_page', 'pdf', 'attr', 'wait_for_text', 'wait_for_url', 'upload', 'frames']) {
    ok(new RegExp(`case '${c}'`).test(exec), `exec: "${c}" komutu var`);
  }
  ok(!/window\.remona\.browserObserve\(\{[^}]*partition: String\(p\.partition/.test(exec),
    'renderer partition adını dışarıdan almaz (kendi kapsamından geçirir)');

  // ── 6) ajan yüzeyi ──────────────────────────────────────────────────────
  console.log('— ajan yüzeyi —');
  const agent = read('providers/agent.js');
  const permSrc = read('providers/permission.js');
  const schema = agent.slice(agent.indexOf('const BROWSER_SCHEMA'), agent.indexOf('// COMPUTER_DESCRIPTION'));
  for (const a of ['network', 'downloads', 'cookies', 'storage', 'full_page', 'pdf', 'attr', 'frames', 'upload', 'wait_for_text', 'wait_for_url']) {
    ok(schema.includes(`'${a}'`), `şemada "${a}" eylemi var`);
  }
  ok(schema.includes("files: { type: 'array'") && schema.includes('failedOnly') && schema.includes('contains'),
    'yeni eylemlerin parametreleri şemada');
  const mut = agent.slice(agent.indexOf('const BROWSER_MUTATING'), agent.indexOf('const BROWSER_MUTATING') + 400);
  ok(mut.includes("'upload'") && mut.includes("'storage'"), 'upload/storage plan modunda mutasyon sayılır');
  ok(permSrc.includes("'network'") && permSrc.includes("'full_page'") && permSrc.includes("'cookies'"),
    'okuma eylemleri plan modunda serbest (permission.js)');
  ok(!/BROWSER_READ_ACTIONS[\s\S]{0,400}'storage'/.test(permSrc), 'storage okuma ailesinde DEĞİL (temizlik yazma sayılır)');
  for (const f of ['formatBrowserNetwork', 'formatBrowserDownloads', 'formatBrowserCookies']) {
    ok(agent.includes(`function ${f}(`) && agent.includes(`${f}(res)`), `biçimlendirici kullanılıyor: ${f}`);
  }
  has(agent, "const isShot = action === 'shot' || action === 'full_page' || action === 'full_shot'", 'tam sayfa görseli vision modellerine taşınır');
  ok(/annotate: \{ type: 'boolean'/.test(schema), "şemada annotate parametresi var");
  ok(/for \(const k of Object\.keys\(BROWSER_SCHEMA\.properties \|\| \{\}\)\)/.test(agent), 'parametre listesi şemadan türetilir (elle senkron kayması yok)');
  for (const prm of ['failedOnly', 'contains', 'limit', 'domain', 'what', 'landscape', 'pageSize']) {
    ok(new RegExp(`\\b${prm}: `).test(schema), `şemada "${prm}" parametresi var (kanala geçer)`);
  }
  ok(agent.includes('res.annotated') && agent.includes('marks.slice(0, 40)'), 'biçimlendirici ref listesini modele verir');

  // ── ALGI AĞACI: ajan tarafı biçimlendirme (P1) ──────────────────────────
  // Sunum kararı: ağaç varsa o basılır (girinti iç içeliği taşır), yoksa eski
  // düz liste AYNEN çalışır. İkinci yol ölü kod değil: ağaç üretmeyen eski
  // anlık görüntüler ve testler oradan geçiyor.
  const fb = agent.slice(agent.indexOf('function formatBrowserState('), agent.indexOf('function formatBrowserTabs('));
  ok(/s\.tree && typeof s\.tree === 'string'/.test(fb), 'ağaç varsa o basılır (birincil biçim)');
  ok(fb.includes('girinti = iç içelik'), 'ağaç başlığı girintinin ne demek olduğunu söyler');
  ok(/Array\.isArray\(s\.elements\)/.test(fb) && /for \(const el of els\)/.test(fb),
    'ağaç yoksa düz elements[] listesine düşer (geriye dönük uyum)');
  ok(/n\.flags\.margin !== 'viewport'/.test(fb), 'ekran dışı öğe sayısı ağaçtan hesaplanıp modele bildirilir');
  ok(/margin=below\/above/.test(fb), 'ekran dışı öğeler için modele ne yapacağı söylenir (kaydır)');
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* geçici klasör */ }
}

console.log('\n' + (fail ? 'BAŞARISIZ: ' + fail + ' / ' + (pass + fail) : 'TAMAM: ' + pass + ' / ' + (pass + fail)));
process.exit(fail ? 1 : 0);
