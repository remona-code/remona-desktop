#!/usr/bin/env node
// remote-check.mjs — mobil uzaktan denetim (providers/remote.js + mobile-page.js).
//
// Electron GEREKMEZ: sunucu saf Node'dur (http + crypto); burada doğrudan
// require edilip fetch ile sürülür, telefon sayfasının İÇ BETİĞİ ise küçük bir
// DOM taklidinde gerçekten KOŞTURULUR. Denetlenenler:
//   1) başlat/durdur: port dinlenir, durdurunca bağlantı ve SSE kapanır
//   2) jeton kapısı: yok/yanlış/?t= → 403; Authorization/X-Remote-Token/çerez geçer;
//      karşılaştırma sabit zamanlı; art arda hatada IP freni (429)
//   3) durum yükü: aktif sohbet (metin · düşünce · araç satırları · onaylar ·
//      plan · kuyruk · ayarlar) + TÜM sohbetlerin özeti + projeler + modeller
//      + dosya kökleri; boyutlar kırpılır
//   4) komutlar: send · stop · new · open · rename · archive · pin · unread ·
//      delete · config · approve (araç + plan) · continue · term — sunucu
//      doğrulaması, renderer ACK'i ve HTTP kod eşlemesi
//   5) okuma sorguları: dosya listesi/okuması, terminal kuyruğu, derin arama;
//      sorgu verilmezse 501 (sessiz boş liste değil)
//   6) canlı akış (SSE): ilk durum + broadcast itmesi + cihaz "live" işareti
//   7) jeton yenileme: eski jeton geçersiz, SSE düşer, "Hazır" sıfırlanır
//   7b) F06 cihaz yetkileri: süreli eşleştirme/cihaz jetonu, okuma profili
//       (komut/köprü/ağ geçidi ret), tek cihaz iptali, eski cihaz 403
//   8) güvenlik: Content-Type + Origin kapıları, CSP/nosniff/no-referrer
//   9) telefon sayfası: tek dosya, dış kaynak yok, jetonu taşır ve saklar;
//      betik derlenir + sahte DOM'da koşar (liste · arama · sohbet · onaylar ·
//      plan · ayarlar · dosyalar · terminal · durdur/devam · kopma ayrımı)
//  10) masaüstü kablolaması: main/preload/app/index kaynak denetimi
import path from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { createRemote, lanAddress, safeEqual, PHONE_MANIFEST, STATE_MESSAGES } = require(path.join(appDir, 'providers', 'remote.js'));
const { mobilePage } = require(path.join(appDir, 'providers', 'mobile-page.js'));
const pageSrc = fs.readFileSync(path.join(appDir, 'providers', 'mobile-page.js'), 'utf8');

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// cls — sahte DOM düğümünde sınıf üyeliği ('citem on' gibi çok sözcüklü sınıflar).
const cls = (node, name) => String((node && node._attrs && node._attrs.class) || '').split(/\s+/).indexOf(name) >= 0;

// ── durum yükü: aktif sohbet + tüm sohbetler + ayarlar + onaylar ──────────
const state = {
  chatId: 'c1',
  activeId: 'c1',
  title: 'Test görevi',
  mode: 'agent',
  running: false,
  model: 'glm/glm-4.6',
  queued: 2,
  queueItems: ['ikinci iş', 'üçüncü iş'],
  activity: 'Terminal çalışıyor…',
  startedAt: 1234,
  config: { effort: 'high', search: 'local', perm: 'ask', plan: true },
  pending: {
    tool: [{ id: 'ap1', tool: 'bash', detail: 'npm test', sensitive: false }],
    plan: { text: '# Plan\nyapılacaklar' },
    canContinue: true,
  },
  roots: { workspace: '/tmp/ws', project: '', home: '' },
  models: [{ id: 'glm/glm-4.6', name: 'GLM 4.6' }],
  projects: [{ id: 'p1', name: 'Test projesi', path: '/tmp/ws' }],
  chats: [
    { id: 'c1', mode: 'agent', title: 'Test görevi', preview: 'Sen: merhaba', updatedAt: 2000, msgCount: 2, running: false, unread: false, pinned: false, archived: false, pending: 1, project: 'Test projesi' },
    { id: 'c2', mode: 'chat', title: 'Sohbet iki', preview: 'selam', updatedAt: 1000, msgCount: 1, running: true, unread: true, pinned: true, archived: false, pending: 0, project: '' },
    { id: 'c3', mode: 'chat', title: 'Arşivlik', preview: '', updatedAt: 500, msgCount: 0, running: false, unread: false, pinned: false, archived: true, pending: 0, project: '' },
  ],
  messages: [
    { role: 'user', text: 'merhaba' },
    {
      role: 'assistant',
      text: 'Selam! Kod:\n```js\nconst x = 1;\n```',
      reasoning: { chars: 40, text: 'kısa düşünce' },
      tools: [{ name: 'bash', label: 'Terminal', status: 'ok', arg: 'npm test', out: '12 test geçti' }],
      approvals: [{ id: 'ap1', tool: 'bash', detail: 'npm test', status: 'pending', sensitive: false }],
    },
  ],
};
const calls = [];
const sent = [];
const remote = createRemote({
  log: () => {},
  stateProvider: () => state,
  onCommand: (kind, payload) => {
    calls.push({ kind, payload });
    if (kind === 'send') { sent.push(payload.text); return { ok: true }; }
    if (kind === 'config' && payload.effort === 'zzz') return { ok: false, error: 'geçersiz' };
    return { ok: true };
  },
  onQuery: (kind, payload) => {
    if (kind === 'fsList') return { ok: true, path: '/tmp/ws', parent: '/tmp', root: '/tmp/ws', entries: [{ name: 'a.txt', dir: false, path: '/tmp/ws/a.txt', size: 12 }] };
    if (kind === 'fsRead') return { ok: true, path: payload.path, name: 'a.txt', size: 12, truncated: false, content: 'merhaba' };
    if (kind === 'termTail') return { ok: true, open: true, shell: 'PowerShell', chatId: payload.chatId, tail: 'PS> dir' };
    if (kind === 'search') return { ok: true, ids: ['c2'] };
    return { ok: false, error: 'yok' };
  },
});

console.log('— jeton karşılaştırması (birim) —');
ok(safeEqual('abc', 'abc') === true, 'aynı jeton → eşit');
ok(safeEqual('abc', 'abd') === false, 'farklı içerik → değil');
ok(safeEqual('abc', 'abcd') === false, 'farklı uzunluk → değil');
ok(safeEqual('', '') === false, 'boş jeton hiçbir zaman eşit değil');

console.log('— yaşam döngüsü —');
const st0 = remote.status();
ok(st0.running === false && st0.url === '', 'başlamadan: kapalı, adres yok');
const started = await remote.start(0);
ok(started.running === true && started.port > 0, 'başlatıldı: port ' + started.port);
ok(/^http:\/\/[^/]+\:\d+\/#t=/.test(started.url), 'QR adresi parça (#t=) ile jetonu taşır: ' + started.url);
ok(lanAddress() === started.address, 'adres LAN arayüzünden: ' + started.address);

const base = 'http://127.0.0.1:' + started.port;
const tok = started.token;
const authHdr = { 'X-Remote-Token': tok };
const post = async (p, body, extra) => {
  const ex = extra || {};
  return fetch(base + p, Object.assign({
    method: 'POST',
    body: JSON.stringify(body || {}),
  }, ex, {
    headers: Object.assign({ 'Content-Type': 'application/json', 'X-Remote-Token': tok }, ex.headers || {}),
  }));
};

console.log('— jeton kapısı —');
ok((await fetch(base + '/api/state')).status === 403, 'jetonsuz /api/state → 403');
ok((await fetch(base + '/api/state?t=' + tok)).status === 403, 'sorgu dizesi ?t= reddedilir → 403');
ok((await fetch(base + '/api/state', { headers: { 'X-Remote-Token': 'yanlis' } })).status === 403, 'yanlış jeton → 403');
const good = await fetch(base + '/api/state', { headers: authHdr });
const body = await good.json();
ok(good.status === 200, 'doğru jeton (başlık) → 200');
ok((await fetch(base + '/api/state', { headers: { Authorization: 'Bearer ' + tok } })).status === 200, 'jeton Authorization başlığından geçer');
ok((await fetch(base + '/api/state', { headers: { 'X-Remote-Token': tok } })).status === 200, 'jeton X-Remote-Token başlığından geçer');
const authExchange = await fetch(base + '/__auth', { method: 'POST', headers: authHdr });
const setCookieHdr = String(authExchange.headers.get('set-cookie') || '');
ok(authExchange.status === 200 && /remona_remote=/.test(setCookieHdr) && /HttpOnly/i.test(setCookieHdr) && /SameSite=Strict/i.test(setCookieHdr),
  'POST /__auth HttpOnly + SameSite=Strict oturum çerezi verir');
const cookieHdr = setCookieHdr.split(';')[0];
ok((await fetch(base + '/api/state', { headers: { Cookie: cookieHdr } })).status === 200, 'çerezle /api/state → 200');

console.log('— durum yükü —');
ok(body.title === 'Test görevi' && body.chatId === 'c1' && body.mode === 'agent', 'aktif sohbet kimliği/başlığı taşınır');
ok(body.messages.length === 2 && body.messages[1].tools.length === 1 && body.messages[1].tools[0].arg === 'npm test',
  'transkript araç satırlarını taşır (etiket + argüman)');
ok(body.messages[1].tools[0].out === '12 test geçti' && body.messages[1].tools[0].label === 'Terminal', 'araç çıktı önizlemesi ve etiketi taşınır');
ok(body.messages[1].reasoning && body.messages[1].reasoning.chars === 40, 'düşünce bloğu (kırpık) taşınır');
ok(body.messages[1].approvals.length === 1 && body.messages[1].approvals[0].status === 'pending', 'onay kartları taşınır');
ok(body.chats.length === 3 && body.chats[1].running === true && body.chats[1].pinned === true && body.chats[2].archived === true,
  'TÜM sohbetler özetlenir (koşu/sabit/arşiv işaretleriyle)');
ok(body.chats[0].pending === 1 && body.chats[0].preview === 'Sen: merhaba', 'sohbet özeti bekleyen onay + önizleme taşır');
ok(body.projects.length === 1 && body.models.length === 1, 'projeler ve modeller taşınır');
ok(body.config.effort === 'high' && body.config.perm === 'ask' && body.config.plan === true, 'sohbet ayarları taşınır');
ok(body.pending.tool.length === 1 && body.pending.plan && body.pending.plan.text === '# Plan\nyapılacaklar' && body.pending.canContinue === true,
  'bekleyen onaylar (araç + plan + devam) taşınır');
ok(body.queueItems.length === 2 && body.queued === 2, 'kuyruk metinleri taşınır');
ok(body.roots.workspace === '/tmp/ws', 'dosya kökleri taşınır');
ok(body.pending.plan.text.length <= 4000 && body.messages[1].text.length <= 4000, 'metin alanları sınırlanır (boyut tavanı)');

console.log('— güvenlik başlıkları + iki görünüm —');
// Görünüm seçimi İSTEĞİN GELDİĞİ KANALA bağlıdır: LAN istemcisi GERÇEK
// masaüstü arayüzünü (aynı index.html + styles.css + modüller) alır; genel
// bağlantı (relay) akış taşımadığı için kompakt telefon sayfasını alır —
// masaüstü arayüzü orada çalışamaz (bkz. providers/remote.js başlığı).
const pageRes = await fetch(base + '/');
const uiHtml = await pageRes.text();
ok(uiHtml.includes('id="app"') && uiHtml.includes('id="titlebar"') && uiHtml.includes('href="styles.css"'),
  'LAN: gerçek masaüstü arayüzü servis edilir (aynı sayfa + stil)');
ok(uiHtml.includes('src="/__bridge.js"'), 'LAN sayfası window.remona köprüsünü yükler');
ok(pageRes.headers.get('x-content-type-options') === 'nosniff' && pageRes.headers.get('referrer-policy') === 'no-referrer', 'nosniff + no-referrer');
ok(pageRes.headers.get('cache-control') === 'no-store' && pageRes.headers.get('x-frame-options') === 'DENY', 'no-store + DENY');
ok(/frame-ancestors 'none'/.test(String(pageRes.headers.get('content-security-policy') || '')), 'masaüstü sayfası çerçeveleme kapısı taşır');
const relayPage = await remote.dispatch({ method: 'GET', path: '/', headers: {}, ip: 'relay:203.0.113.7' });
ok(relayPage.status === 200 && relayPage.body.includes('api/state') && !relayPage.body.includes('/__bridge.js'),
  'relay: kompakt telefon sayfası (akış taşımayan kanal)');
ok(/default-src 'none'/.test(String((relayPage.headers || {})['Content-Security-Policy'] || '')), 'telefon sayfası kendi CSPsiyle gelir');
ok((await fetch(base + '/__gw/v1/models', { headers: { 'X-Remote-Token': 'yanlis' } })).status === 403, 'ağ geçidi proxy yolu yanlış jetonda 403');
ok((await fetch(base + '/__events')).status === 403, 'olay akışı jetonsuz 403');

console.log('— gönderim —');
ok((await fetch(base + '/api/send', { method: 'POST', headers: authHdr, body: '{}' })).status === 415, 'Content-Type olmadan POST → 415 (form CSRF kapalı)');
ok((await post('/api/send', {})).status === 400, 'boş metin → 400');
ok((await fetch(base + '/api/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"text":"x"}' })).status === 403, 'jetonsuz gönderim → 403');
ok((await post('/api/send', { text: 'x' }, { headers: { 'Content-Type': 'application/json', Origin: 'http://kotu.example' } })).status === 403,
  'yabancı Origin → 403 (tarayıcı CSRF kapısı)');
const sendOk = await post('/api/send', { text: '  telefondan selam  ' });
ok(sendOk.status === 200 && sent[0] === 'telefondan selam', 'mesaj komuta düştü (kırpılmış)');
ok((await fetch(base + '/api/send', { headers: authHdr })).status === 405, 'GET /api/send → 405');
const sendToOther = await post('/api/send', { text: 'x', chatId: 'c2' });
ok(sendToOther.status === 200 && calls[calls.length - 1].payload.chatId === 'c2', 'send sohbet kimliği taşır (renderer kapıyı uygular)');

console.log('— komutlar: sohbet yönetimi —');
ok((await post('/api/open', {})).status === 400, 'open: kimliksiz → 400 (sunucu kapısı)');
const openRes = await post('/api/open', { id: 'c2' });
ok(openRes.status === 200 && calls[calls.length - 1].kind === 'open' && calls[calls.length - 1].payload.chatId === 'c2',
  'open komuta dönüşür (sohbet kimliği chatId alanında)');
ok(!('id' in calls[calls.length - 1].payload), 'komut gövdesi ACK kimliğini TAŞIMAZ (id alanı ayrılmıştır)');
ok((await post('/api/rename', { id: 'c2', title: '  Yeni ad  ' })).status === 200 && calls[calls.length - 1].payload.title === 'Yeni ad',
  'rename başlığı kırpar');
ok((await post('/api/rename', { id: 'c2' })).status === 400, 'rename: başlıksız → 400');
const arc = await post('/api/archive', { id: 'c2', archived: true });
ok(arc.status === 200 && calls[calls.length - 1].payload.archived === true, 'archive durum bayrağını taşır');
ok((await post('/api/pin', { id: 'c2', pinned: true })).status === 200 && calls[calls.length - 1].payload.pinned === true, 'pin bayrağı taşınır');
ok((await post('/api/unread', { id: 'c2', unread: false })).status === 200 && calls[calls.length - 1].payload.unread === false, 'unread bayrağı taşınır');
ok((await post('/api/delete', { id: 'c3' })).status === 200 && calls[calls.length - 1].payload.chatId === 'c3', 'delete komuta dönüşür (chatId ile)');
const newP = await post('/api/new', { mode: 'agent', projectId: 'p1' });
ok(newP.status === 200 && calls[calls.length - 1].payload.mode === 'agent' && calls[calls.length - 1].payload.projectId === 'p1',
  'new mod + proje taşır');
ok((await post('/api/new', { mode: 'zzz' })).status === 200 && calls[calls.length - 1].payload.mode === 'chat', 'geçersiz mod → chat (beyaz liste)');

console.log('— komutlar: koşu · ayar · onay · devam —');
ok((await post('/api/stop', {})).status === 200 && calls[calls.length - 1].kind === 'stop', 'stop komuta dönüşür');
// Efor seviyeleri SABİT LİSTE DEĞİL (her model kendi seviyelerini bildirir:
// low · medium · high · xhigh · …), o yüzden kapı beyaz liste tutmaz. Biçim
// bozuksa 400, masaüstü seviyeyi reddederse 409, tanıdık ama eski beyaz
// listede olmayan bir seviye taşınır.
const cfgShape = await post('/api/config', { effort: 'çok yüksek' });
ok(cfgShape.status === 400, 'config: jeton olmayan efor (boşluklu) → 400 (biçim kapısı)');
const cfgBad = await post('/api/config', { effort: 'zzz' });
ok(cfgBad.status === 409, 'config: masaüstü seviyeyi reddederse 409 (durum çatışması)');
const cfgX = await post('/api/config', { effort: 'xhigh' });
ok(cfgX.status === 200 && calls[calls.length - 1].payload.effort === 'xhigh',
  'config: beyaz liste dışı seviye (xhigh) artık taşınır');
ok((await post('/api/config', {})).status === 400, 'config: boş gövde → 400');
const cfgOk = await post('/api/config', { model: 'glm/glm-4.6', perm: 'build', plan: true });
ok(cfgOk.status === 200 && calls[calls.length - 1].payload.perm === 'build' && calls[calls.length - 1].payload.plan === true,
  'config: model/izin/plan taşınır');
const preApprove = await (await fetch(base + '/api/state', { headers: authHdr })).json();
const preToolHash = preApprove.pending.tool[0].summaryHash;
const prePlanHash = preApprove.pending.plan.summaryHash;
ok((await post('/api/approve', { kind: 'tool', id: 'ap1', allow: true, always: false })).status === 409,
  'approve: summaryHash yoksa 409 (özet bağlaması zorunlu)');
ok((await post('/api/approve', { kind: 'tool', id: 'ap1', allow: true, always: false, summaryHash: preToolHash })).status === 200 &&
  calls[calls.length - 1].payload.approvalId === 'ap1' && calls[calls.length - 1].payload.allow === true,
  'approve(tool): karar taşınır (onay kimliği approvalId alanında)');
ok((await post('/api/approve', { kind: 'plan', exec: 'build', summaryHash: prePlanHash })).status === 200 &&
  calls[calls.length - 1].payload.kind === 'plan' && calls[calls.length - 1].payload.exec === 'build', 'approve(plan): karar taşınır');
ok((await post('/api/approve', { kind: 'plan', exec: 'zzz', summaryHash: prePlanHash })).status === 400, 'approve(plan): geçersiz karar → 400');
ok((await post('/api/approve', { kind: 'tool' })).status === 400, 'approve(tool): kimliksiz → 400');
// Soru yanıtı (question aracı, telefondan): yinelemeli yanıt dizisi ya da
// açık kapatma. Boş yanıt sessizce yutulmaz — dürüst 400 döner.
ok((await post('/api/answer', { id: 'q1', answers: [['Evet'], ['A', 'B']] })).status === 200 &&
  calls[calls.length - 1].kind === 'answer' && calls[calls.length - 1].payload.id === 'q1' &&
  calls[calls.length - 1].payload.answers[1][1] === 'B',
  'answer: yinelemeli yanıt dizisi taşınır (soru başına seçimler korunur)');
ok((await post('/api/answer', { id: 'q1', dismissed: true })).status === 200 &&
  calls[calls.length - 1].payload.dismissed === true, 'answer: açık kapatma taşınır');
ok((await post('/api/answer', { id: 'q1', answers: [[], []] })).status === 400,
  'answer: tümü boş yanıt → 400 (kapatmak için dismissed)');
ok((await post('/api/answer', { answers: [['x']] })).status === 400, 'answer: kimliksiz → 400');
ok((await post('/api/answer', { id: 'q1' })).status === 400, 'answer: ne answers ne dismissed → 400');
ok((await post('/api/continue', {})).status === 200 && calls[calls.length - 1].kind === 'continue', 'continue komuta dönüşür');
const termW = await post('/api/term', { data: 'dir\r', chatId: 'c1' });
ok(termW.status === 200 && calls[calls.length - 1].payload.data === 'dir\r', 'term: kabuğa yazılacak veri taşınır');
ok((await post('/api/term', {})).status === 400, 'term: veri yok → 400');

console.log('— ACK hata eşlemesi —');
const failing = createRemote({
  log: () => {},
  stateProvider: () => state,
  onCommand: (kind) => (kind === 'stop' ? { ok: false, error: 'koşu yok' } : kind === 'send' ? { ok: false, error: 'sağlayıcı yok' } : { ok: true }),
});
const fs2 = await failing.start(0);
const base2 = 'http://127.0.0.1:' + fs2.port;
const post2 = (p, b) => fetch(base2 + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Remote-Token': fs2.token }, body: JSON.stringify(b || {}) });
const stopNo = await post2('/api/stop', {});
const stopNoBody = await stopNo.json();
ok(stopNo.status === 409 && stopNoBody.error === 'koşu yok', 'durdurma "koşu yok" → 409 + açık hata');
const sendFail = await post2('/api/send', { text: 'x' });
ok(sendFail.status === 502, 'gönderim engeli → 502 (uç/gate hatası)');
await failing.stop();

console.log('— okuma sorguları —');
const fl = await (await fetch(base + '/api/files?path=%2Ftmp%2Fws', { headers: authHdr })).json();
ok(fl.ok === true && fl.entries.length === 1 && fl.entries[0].name === 'a.txt', 'dosya listesi sorguya düşer');
const fr = await (await fetch(base + '/api/file?path=%2Ftmp%2Fws%2Fa.txt', { headers: authHdr })).json();
ok(fr.ok === true && fr.content === 'merhaba' && fr.name === 'a.txt', 'dosya okuma sorguya düşer');
const tt = await (await fetch(base + '/api/term?chat=c1', { headers: authHdr })).json();
ok(tt.ok === true && tt.open === true && tt.tail === 'PS> dir', 'terminal kuyruğu sorguya düşer');
const ds = await (await fetch(base + '/api/search?q=motor', { headers: authHdr })).json();
ok(ds.ok === true && ds.ids.length === 1 && ds.ids[0] === 'c2', 'derin arama kimlikleri döner');
ok((await fetch(base + '/api/files?path=x')).status === 403, 'jetonsuz sorgu → 403');
const noQuery = createRemote({ log: () => {}, stateProvider: () => state, onCommand: () => ({ ok: true }) });
const fs3 = await noQuery.start(0);
ok((await fetch('http://127.0.0.1:' + fs3.port + '/api/files', { headers: { 'X-Remote-Token': fs3.token } })).status === 501,
  'onQuery yokken sorgu 501 (sessiz boş liste DEĞİL)');
await noQuery.stop();

console.log('— canlı akış (SSE) —');
const ac = new AbortController();
const sseRes = await fetch(base + '/api/events', { headers: { Cookie: cookieHdr }, signal: ac.signal });
ok(sseRes.status === 200 && /text\/event-stream/.test(String(sseRes.headers.get('content-type'))), 'SSE bağlantısı kurulur');
const reader = sseRes.body.getReader();
const dec = new TextDecoder();
let buf = '';
async function nextEvents(n, timeoutMs = 4000) {
  const out = [];
  const until = Date.now() + timeoutMs;
  while (out.length < n && Date.now() < until) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const line = chunk.split('\n').find((l) => l.startsWith('data: '));
      if (line) out.push(JSON.parse(line.slice(6)));
    }
  }
  return out;
}
const firstEv = await nextEvents(1);
ok(firstEv.length === 1 && firstEv[0].chats.length === 3, 'SSE ilk durumu (tüm sohbetlerle) hemen gönderir');
const stLive = remote.status();
ok(stLive.clients === 1 && stLive.live === true && stLive.devices.some((d) => d.live === true), 'canlı bağlantı durumda ve cihazda işaretlenir');
const revBefore = firstEv[0].rev;
state.chats[0].updatedAt = 3000;
state.messages.push({ role: 'assistant', text: 'yeni parça' });
remote.broadcast();
const secondEv = await nextEvents(1);
ok(secondEv.length === 1 && secondEv[0].rev === revBefore + 1 && secondEv[0].messages.length === 3, 'broadcast() yeni durumu İTER (rev artar)');

console.log('— cihaz sayacı —');
const devs = remote.status().devices;
const d0 = devs.find((d) => d.ip === '127.0.0.1') || devs[0] || {};
ok(!!d0.ip && Number(d0.requests) >= 1 && Number(d0.sends) >= 1, 'cihaz sayaçları işler (istek ' + d0.requests + ' · mesaj ' + d0.sends + ')');
ok(typeof d0.agent === 'string' && d0.firstSeen > 0 && d0.lastSeen >= d0.firstSeen, 'cihaz ilk/son görülme damgası taşır');
ok(remote.status().lastSendText === 'x', 'son mesaj özeti panelde görünür (en yeni gönderim)');

console.log('— F06 cihaz yetkileri —');
// Süreli eşleştirme, cihaz jetonu, okuma profili ve tek cihaz iptali.
// Ayrı sunucu: ana akışın jeton/çerez beklentilerini bozmadan sınanır.
const f06 = createRemote({
  log: () => {}, stateProvider: () => state, onCommand: () => ({ ok: true }),
  pairingTtlMs: 5000, deviceTtlMs: 5000,
});
const fst = await f06.start(0);
const fb = 'http://127.0.0.1:' + fst.port;
const fauth = async (profile, ua) => fetch(fb + '/__auth', {
  method: 'POST',
  headers: Object.assign({ 'X-Remote-Token': fst.token, 'User-Agent': ua }, profile ? { 'X-Remote-Profile': profile } : {}),
});
let f06Res = await fauth('', 'full-ua');
let f06Json = await f06Res.json();
const fullTok = f06Json.deviceToken;
f06Res = await fauth('read', 'read-ua');
f06Json = await f06Res.json();
const readTok = f06Json.deviceToken;
const readId = f06Json.deviceId;
ok(f06Res.status === 200 && f06Json.profile === 'read' && !!readTok && !!readId, 'okuma profili cihaz jetonu + kimliği alır');
ok((await fetch(fb + '/api/state', { headers: { 'X-Remote-Token': readTok } })).status === 200, 'okuma profili durumu okur');
const readSend = await fetch(fb + '/api/send', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Remote-Token': readTok }, body: '{"text":"x"}' });
ok(readSend.status === 403, 'okuma profili komut gönderemez');
const readIpc = await fetch(fb + '/__ipc', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Remote-Token': readTok }, body: '{"channel":"storeLoad","args":[]}' });
ok(readIpc.status === 403, 'okuma profili masaüstü köprüsünü kullanamaz');
ok((await fetch(fb + '/__gw/v1/models', { headers: { 'X-Remote-Token': readTok } })).status === 403, 'okuma profili sağlayıcı ağ geçidini kullanamaz');
ok((await fetch(fb + '/__events', { headers: { 'X-Remote-Token': readTok } })).status === 403, 'okuma profili olay akışını kullanamaz');
const rdPage = await f06.dispatch({ method: 'GET', path: '/', headers: { cookie: 'remona_remote=' + encodeURIComponent(readTok) }, ip: '127.0.0.1' });
ok(rdPage.status === 200 && rdPage.body.includes('api/state') && !rdPage.body.includes('/__bridge.js'), 'okuma profili LAN sayfası kompakt görünüm alır');
const phonePage = await f06.dispatch({ method: 'GET', path: '/phone', headers: {}, ip: '127.0.0.1' });
ok(phonePage.status === 200 && phonePage.body.includes('api/state') && !phonePage.body.includes('/__bridge.js'), '/phone kompakt okuma sayfası verir');
const readAbort = new AbortController();
const readSse = await fetch(fb + '/api/events', { headers: { 'X-Remote-Token': readTok }, signal: readAbort.signal });
const readReader = readSse.body.getReader();
const readFirst = await readReader.read();
ok(readSse.status === 200 && !readFirst.done && readFirst.value && readFirst.value.length > 0, 'okuma profili canlı akışı açar (veri gelir)');
ok((await fetch(fb + '/api/state', { headers: { 'X-Remote-Token': fullTok } })).status === 200, 'tam profil cihazı çalışır');
f06.revoke(readId);
let readSseClosed = false;
try {
  const rr = await Promise.race([readReader.read(), sleep(600).then(() => ({ done: false }))]);
  readSseClosed = !!(rr && rr.done);
} catch { readSseClosed = true; }
ok(readSseClosed, 'iptal edilen cihazın canlı akışı kapanır');
try { readAbort.abort(); } catch { /* yoksay */ }
ok((await fetch(fb + '/api/state', { headers: { 'X-Remote-Token': readTok } })).status === 403, 'iptal edilen cihaz 403 alır');
ok((await fetch(fb + '/api/state', { headers: { 'X-Remote-Token': fullTok } })).status === 200, 'iptal diğer cihazı etkilemez');
ok((await fauth('', 'read-ua')).status === 403, 'iptal sonrası eski QR jetonu geçersiz');
await f06.stop();

// Eşleştirme penceresi: QR jetonu süresi dolunca yeni cihaz eşleşemez.
// Sahte saat: beklemesiz ve deterministik (gerçek süre testi değil).
let pairClock = 1000;
const pairExp = createRemote({ log: () => {}, stateProvider: () => ({}), onCommand: () => ({ ok: true }), pairingTtlMs: 100, now: () => pairClock });
const pe = await pairExp.start(0);
const peb = 'http://127.0.0.1:' + pe.port;
pairClock += 101;
ok((await fetch(peb + '/__auth', { method: 'POST', headers: { 'X-Remote-Token': pe.token } })).status === 403, 'eşleştirme süresi dolunca /__auth 403');
ok((await fetch(peb + '/api/state', { headers: { 'X-Remote-Token': pe.token } })).status === 403, 'eşleştirme süresi dolunca QR jetonu APIye yetmez');
await pairExp.stop();

// Cihaz ömrü: mutlak bitiş; yeniden yetkilendirme ömrü UZATMAZ.
let devClock = 1000;
const devExp = createRemote({ log: () => {}, stateProvider: () => ({}), onCommand: () => ({ ok: true }), deviceTtlMs: 100, now: () => devClock });
const de = await devExp.start(0);
const deb = 'http://127.0.0.1:' + de.port;
const deAuth = await fetch(deb + '/__auth', { method: 'POST', headers: { 'X-Remote-Token': de.token, 'User-Agent': 'ttl-ua' } });
const deJson = await deAuth.json();
devClock += 50;
const deRe = await fetch(deb + '/__auth', { method: 'POST', headers: { 'X-Remote-Token': deJson.deviceToken, 'User-Agent': 'ttl-ua' } });
const deReJson = await deRe.json();
ok(deRe.status === 200 && deReJson.deviceToken && deReJson.deviceToken !== deJson.deviceToken, 'cihaz jetonu yeniden yetkilendirilir (yeni jeton)');
devClock += 51;
ok((await fetch(deb + '/api/state', { headers: { 'X-Remote-Token': deReJson.deviceToken } })).status === 403, 'cihaz ömrü dolunca jeton 403 (ömür uzamaz)');
await devExp.stop();

console.log('— F07 onay özeti —');
// Kanıt (fark/test/bütçe) telefondaki durum yükünde; onay yalnız güncel
// özet hash'ine ve bir kez uygulanır. Ayrı sunucu: ana akışı etkilemez.
const f07State = {
  chatId: 'c1', title: 'Kanıt', mode: 'agent', running: false,
  evidence: {
    diff: { files: 2, add: 12, del: 3 },
    test: { runner: 'node', testsRun: 3, passed: 2, failed: 1, skipped: 0, evidence: 'fail', reason: 'test_failed' },
    budget: { usd: 0.12, tokens: 1200, limitUsd: 0.5, priced: true },
  },
  pending: { tool: [{ id: 'ap1', tool: 'bash', detail: 'npm test', sensitive: false }], plan: { text: '# Plan' }, canContinue: false },
  messages: [{ role: 'assistant', text: '', approvals: [{ id: 'ap1', tool: 'bash', detail: 'npm test', status: 'pending', sensitive: false }] }],
  chats: [], models: [], projects: [], config: {}, roots: {},
};
const f07Calls = [];
const f07 = createRemote({
  log: () => {}, stateProvider: () => f07State,
  onCommand: (kind, payload) => { f07Calls.push({ kind, payload }); return { ok: true }; },
});
const fs07 = await f07.start(0);
const b07 = 'http://127.0.0.1:' + fs07.port;
const h07 = { 'X-Remote-Token': fs07.token };
const st07 = await (await fetch(b07 + '/api/state', { headers: h07 })).json();
ok(st07.evidence && st07.evidence.diff.add === 12 && st07.evidence.test.failed === 1 && st07.evidence.budget.limitUsd === 0.5,
  'kanıt özeti (fark/test/bütçe) durum yükünde');
const toolHash = st07.pending.tool[0].summaryHash;
const planHash = st07.pending.plan.summaryHash;
ok(/^ap1-[0-9a-f]{16}$/.test(toolHash) && /^pl1-[0-9a-f]{16}$/.test(planHash), 'onay özet hashleri üretilir');
ok(st07.messages[0].approvals[0].summaryHash === toolHash, 'mesaj onay kartı aynı özet hashini taşır');
const post07 = (p, b) => fetch(b07 + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Remote-Token': fs07.token }, body: JSON.stringify(b) });
let r07 = await post07('/api/approve', { kind: 'tool', id: 'ap1', allow: true, summaryHash: 'ap1-yanlis' });
ok(r07.status === 409 && f07Calls.length === 0, 'yanlış özet hashli onay reddedilir (renderer çağrılmaz)');
r07 = await post07('/api/approve', { kind: 'tool', id: 'ap1', allow: true, summaryHash: toolHash });
ok(r07.status === 200 && f07Calls.length === 1, 'doğru hashli onay bir kez uygulanır');
r07 = await post07('/api/approve', { kind: 'tool', id: 'ap1', allow: true, summaryHash: toolHash });
ok(r07.status === 409 && f07Calls.length === 1, 'aynı işlem özeti ikinci kez uygulanmaz');
f07State.evidence.diff.add = 13;
r07 = await post07('/api/approve', { kind: 'plan', exec: 'build', summaryHash: planHash });
ok(r07.status === 409 && f07Calls.length === 1, 'kanıt değişince eski plan özeti reddedilir');
const st07b = await (await fetch(b07 + '/api/state', { headers: h07 })).json();
const planHash2 = st07b.pending.plan.summaryHash;
ok(planHash2 !== planHash, 'kanıt değişince özet hash değişir');
r07 = await post07('/api/approve', { kind: 'plan', exec: 'build', summaryHash: planHash2 });
ok(r07.status === 200 && f07Calls.length === 2 && f07Calls[1].payload.kind === 'plan', 'güncel plan özeti uygulanır');
r07 = await post07('/api/approve', { kind: 'plan', exec: 'build', summaryHash: planHash2 });
ok(r07.status === 409 && f07Calls.length === 2, 'plan özeti de ikinci kez uygulanmaz');
await f07.stop();

console.log('— F07 sır redaksiyonu —');
// Telefona giden serbest metin redakte edilir; testte yalnız sahte sırlar var.
const secState = {
  chatId: 'c1', title: 'sk-proj-ABCDEFGHIJKLMNOP', activity: 'Authorization: Bearer abcdef',
  config: {}, roots: {}, models: [], projects: [],
  messages: [{
    role: 'assistant', text: 'anahtar sk-proj-ABCDEFGHIJKLMNOP',
    reasoning: { chars: 20, text: 'password: hunter2' },
    tools: [{ name: 'bash', label: 'Terminal', status: 'ok', arg: 'curl -H "Authorization: Bearer abcdef"', out: 'api_key: sk-proj-ABCDEFGHIJKLMNOP' }],
    approvals: [{ id: 'ap1', tool: 'bash', detail: 'token: hunter2', status: 'pending', sensitive: false }],
    plan: { text: 'secret: hunter2' },
  }],
  chats: [{ id: 'c1', title: 'sk-proj-ABCDEFGHIJKLMNOP', preview: 'password: hunter2' }],
  pending: {
    tool: [{ id: 'ap1', tool: 'bash', detail: 'api_key: sk-proj-ABCDEFGHIJKLMNOP', sensitive: false }],
    plan: { text: 'password: hunter2' }, canContinue: false,
  },
  queueItems: ['Authorization: Bearer abcdef'],
};
const sec = createRemote({ log: () => {}, stateProvider: () => secState, onCommand: () => ({ ok: true }) });
const secStart = await sec.start(0);
const secBase = 'http://127.0.0.1:' + secStart.port;
const secJson = await (await fetch(secBase + '/api/state', { headers: { 'X-Remote-Token': secStart.token } })).json();
const secRaw = JSON.stringify(secJson);
ok(!secRaw.includes('ABCDEFGHIJKLMNOP') && !secRaw.includes('hunter2') && !secRaw.includes('Bearer abcdef'),
  'telefon durumunda ham sır yok');
ok(secRaw.includes('[MASKED]'), 'telefon durumunda sırlar [MASKED] ile kapatılır');
ok(/^ap1-[0-9a-f]{16}$/.test(secJson.pending.tool[0].summaryHash), 'redaksiyondan sonra onay özet hash\'i korunur');
await sec.stop();

console.log('— jeton yenileme —');
const refreshed = remote.refresh();
ok(refreshed.token !== tok && refreshed.ready === false, 'jeton döner ve "Hazır" sıfırlanır');
ok(remote.status().clients === 0, 'yenileme canlı SSE bağlantılarını düşürür');
ok((await fetch(base + '/api/state', { headers: { 'X-Remote-Token': tok } })).status === 403, 'eski jeton geçersiz → 403');
ok((await fetch(base + '/api/state', { headers: { Cookie: cookieHdr } })).status === 403, 'yenilemeden sonra eski oturum çerezi de geçersiz → 403');
ok((await fetch(base + '/api/state', { headers: { 'X-Remote-Token': refreshed.token } })).status === 200, 'yeni jeton çalışır → 200');
const replayRes = await fetch(base + '/api/approve', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Remote-Token': refreshed.token },
  body: JSON.stringify({ kind: 'tool', id: 'ap1', allow: true, summaryHash: preToolHash }),
});
const replayJson = await replayRes.json().catch(() => ({}));
ok(replayRes.status === 409 && /zaten onaylandı/.test(String(replayJson.error || '')),
  'QR yenileme sonrası aynı işlem özeti tekrar onaylanmaz');

console.log('— giriş sayfası —');
// Telefon sayfası artık RELAY kanalının görünümüdür (LAN gerçek masaüstü
// arayüzünü servis eder) — aynı dispatch yolundan, relay kimliğiyle okunur.
const html = String((await remote.dispatch({ method: 'GET', path: '/', headers: {}, ip: 'relay:203.0.113.7' })).body);
ok(/<form id="f"/.test(html) && /api\/state/.test(html) && /EventSource\(/.test(html), 'sayfa formu, durum yolunu ve canlı akışı taşır');
ok(!/https?:\/\/(?!127\.0\.0\.1)/.test(html.replace(/https?:\/\/127\.0\.0\.1/g, '')), 'sayfa DIŞ kaynak yüklemez (çevrimdışı)');
ok(!html.includes(refreshed.token) && html.includes('const TOKEN = ""'), 'sayfa HTML gövdesinde jeton taşımaz (jeton yalnız #t= parçasında gelir)');
// Sayfa komutları tek yol üzerinden kurar: '/api/' + kind. Bu yüzden
// denetim, sayfa KAYNAĞINDA komut adlarının ve yol kurucusunun varlığına
// bakar (HTML'de literal '/api/open' geçmez — iyi bir şey: tek yol var).
ok(/id="bStop"|Durdur/.test(html) && /'\/api\/' \+ kind/.test(pageSrc) && /doCommand\('stop'\)/.test(pageSrc), 'durdurma yolu var');
ok(/doCommand\('open'\)|openChat\(c\.id\)/.test(pageSrc) && /doCommand\('delete'/.test(pageSrc) && /doCommand\('config',/.test(pageSrc) && /doCommand\('rename'/.test(pageSrc),
  'sohbet yönetimi + ayar yolları var');
ok(/approveTool\(|'approve'/.test(pageSrc) && /doCommand\('continue'\)/.test(pageSrc), 'onay ve devam yolları var');
// Soru kartı (question aracı): masaüstü adım adım kartının telefon eşi.
// Yanıt /api/answer'a gider; boş yanıt kullanıcıya söylenir (kart pasif kalmaz).
ok(/function questionCard\(/.test(pageSrc) && /questionCard\(m\.question\)/.test(pageSrc),
  'soru kartı çizilir (yayın gövdesindeki pending.question)');
ok(/post\('\/api\/answer'/.test(pageSrc) && /\{ answers \}/.test(pageSrc) && /dismissed: true/.test(pageSrc),
  'soru yanıtı ve kapatma POST /api/answer ile gider');
ok(/Yanıt boş/.test(pageSrc), 'boş yanıt dürüstçe bildirilir (sessiz yutma yok)');
ok(/'\/api\/files'/.test(pageSrc) && /'\/api\/term'/.test(pageSrc) && /'\/api\/search\?q='/.test(pageSrc), 'dosya · terminal · derin arama yolları var');
ok(/history\.replaceState/.test(html) && /__auth/.test(html) && /manifest\.webmanifest/.test(html), 'parça silinir, __auth ile çerez alınır, PWA manifesti yüklenir');
const scriptSrc = /<script>([\s\S]*)<\/script>/.exec(html);
const scriptCode = scriptSrc[1].replace(/^\s*\/\/.*$/gm, '');
ok(!/\.innerHTML\s*=/.test(scriptCode) && !/insertAdjacentHTML/.test(scriptCode), 'telefon betiği kullanıcı metnini innerHTML ile YAZMAZ (XSS kapalı)');
let compiled = true;
try { new vm.Script(scriptSrc[1], { filename: 'phone.js' }); } catch (e) { compiled = false; console.log('    derleme hatası: ' + e.message); }
ok(compiled, 'telefon betiği derlenir (kaçış/sözdizimi hatası yok)');

console.log('— PWA varlıkları —');
const mani = await (await fetch(base + '/manifest.webmanifest')).json().catch(() => ({}));
ok(mani.display === 'standalone' && mani.icons && mani.icons.length === 1 && !/t=/.test(String(mani.start_url)) && String(mani.start_url).indexOf('./') === 0, 'manifest kurulabilir; start_url jeton taşımaz ve GÖRELİ (relay yolunda da doğru)');
ok(/<svg/.test(await (await fetch(base + '/icon.svg')).text()), 'ikon SVG olarak sunulur');

// ── sahte DOM: telefon sayfasının İÇ BETİĞİ gerçekten KOŞAR ───────────────
// Sayfa mantığı (liste · arama · sohbet · onaylar · dosyalar · terminal)
// tarayıcı gerektirmeden denenir: küçük bir DOM taklidi kurulur, betik vm
// içinde çalıştırılır ve ETKİLER denetlenir (hangi istek gitti, hangi düğüm
// çizildi). Böylece "betik derleniyor" değil, "betik çalışıyor" kanıtlanır.
function fakeDom() {
  const nodes = new Map();
  function mk(tag) {
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      childNodes: [], style: {}, dataset: {}, _attrs: {}, _handlers: {},
      hidden: false, disabled: false, checked: false, value: '', placeholder: '',
      textContent: '', title: '', scrollTop: 0, scrollHeight: 0, outerHTML: '',
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); },
        remove(c) { this._s.delete(c); },
        contains(c) { return this._s.has(c); },
        toggle(c, on) {
          if (on === undefined) { if (this._s.has(c)) this._s.delete(c); else this._s.add(c); }
          else if (on) this._s.add(c); else this._s.delete(c);
        },
      },
      appendChild(c) { text = null; this.childNodes.push(c); return c; },
      append(...cs) { text = null; for (const c of cs) if (c) this.childNodes.push(c); },
      addEventListener(type, fn) { (this._handlers[type] = this._handlers[type] || []).push(fn); },
      removeEventListener() {},
      click() { for (const fn of this._handlers.click || []) fn({ preventDefault() {}, target: this }); },
      setAttribute(k, v) { this._attrs[k] = String(v); },
      getAttribute(k) { return this._attrs[k] === undefined ? null : this._attrs[k]; },
      removeAttribute(k) { delete this._attrs[k]; },
      hasAttribute(k) { return this._attrs[k] !== undefined; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      remove() {},
      getContext() { return { fillRect() {}, fillStyle: '' }; },
      get firstChild() { return this.childNodes[0] || null; },
    };
    // textContent: gerçek DOM gibi ÇOCUKLARI da toplar; yazılınca çocuklar
    // silinir, çocuk eklenince toplama geri döner.
    let text = null;
    Object.defineProperty(el, 'textContent', {
      get() {
        if (text !== null) return text;
        return el.childNodes.map((c) => (c && c.textContent) || '').join('');
      },
      set(v) { text = String(v); el.childNodes.length = 0; },
    });
    // className — h() sınıfı property ile yazar; taklitte _attrs.class'a bağlanır.
    Object.defineProperty(el, 'className', {
      get() { return el._attrs.class || ''; },
      set(v) { el._attrs.class = String(v); },
    });
    return el;
  }
  const doc = {
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, mk('div')); return nodes.get(id); },
    createElement(tag) { return mk(tag); },
    createTextNode(t) { const n = mk('text'); n.tagName = '#text'; n.textContent = t; return n; },
    addEventListener() {}, querySelector() { return null; }, visibilityState: 'visible',
  };
  return { doc, nodes };
}
async function runPhonePage(options = {}) {
  const script = /<script>([\s\S]*)<\/script>/.exec(mobilePage(''))[1];
  const { doc, nodes } = fakeDom();
  const reqs = [];
  let sse = null, failMode = null, failLeft = 0, confirmValue = false, promptValue = null;
  // relayMode: genel bağlantı gibi davran — /api/events 501 döner ve tarayıcı
  // bağlantıyı KAPATIR (readyState 2, yeniden deneme yok). `world`/`waiters`
  // ise sunucunun uzun yoklamasını taklit eder: rev değişene kadar bekle.
  const relayMode = options.relay === true;
  const world = { rev: 1, activity: 'Terminal çalışıyor…' };
  const waiters = [];
  let stateFail = 0;
  const store = new Map();
  const res200 = (payload) => ({
    status: 200, ok: true,
    json: async () => payload || { rev: 1, title: 'T', mode: 'chat', running: false, chatId: '', activeId: '', messages: [], chats: [], models: [], projects: [] },
    text: async () => '', headers: { get: () => '' },
  });
  // phoneState — "koşu sürüyor" durumu. Canlılık ölçümü `activity` satırından
  // okunur: renderHeader onu çalışan görev şeridine (#taskBarTxt) yazar.
  const phoneState = () => ({
    rev: world.rev, chatId: 'c1', activeId: 'c1', title: 'Canlılık', mode: 'agent', running: true,
    activity: world.activity, startedAt: Date.now() - 3000,
    config: {}, pending: {}, roots: {}, messages: [], chats: [], models: [], projects: [],
  });
  const sandbox = {
    document: doc,
    location: { hash: '#t=jeton-1', search: '', pathname: '/' },
    history: { replaceState() {} },
    confirm: () => confirmValue,
    prompt: () => promptValue,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    navigator: {}, console,
    setInterval: () => 1, clearInterval: () => {}, setTimeout,
    EventSource: class {
      constructor(u) {
        this.url = u; this.readyState = 0; sse = this;
        // Genel bağlantı: /api/events 501 → tarayıcı "fail the connection"
        // yapar (readyState 2; kendiliğinden yeniden DENEMEZ).
        if (relayMode) setTimeout(() => { this.readyState = 2; if (this.onerror) this.onerror(); }, 5);
      }
      close() { this.readyState = 2; }
    },
    fetch: async (url, opts) => {
      reqs.push({ url: String(url), opts: opts || {} });
      // failMode SAYAÇLIDIR: kaç istek boyunca düşeceğini çağıran söyler
      // (1 = kırpıntı, çok = gerçekten kopuk bağlantı).
      if (failMode === 'net') { if (--failLeft <= 0) failMode = null; throw new Error('ağ yok'); }
      if (failMode) {
        const code = failMode;
        if (--failLeft <= 0) failMode = null;
        return { status: code, ok: false, json: async () => ({}), text: async () => '', headers: { get: () => '' } };
      }
      // Yol bazlı yanıt: sorgular gerçek biçimlerini döndürsün.
      const p = String(url).split('?')[0];
      if (p === '/api/state') {
        if (stateFail > 0) {
          stateFail--;
          return { status: 503, ok: false, json: async () => ({}), text: async () => '', headers: { get: () => '' } };
        }
        const q = new URLSearchParams(String(url).split('?')[1] || '');
        const wait = Number(q.get('wait') || 0);
        const rev = q.get('rev');
        // Sunucu uzun yoklamayı yalnız rev AYNIYSA bekletir (providers/remote.js);
        // farklıysa anında döner — istemci ilk turda güncel durumu alır.
        if (wait > 0 && rev !== null && Number(rev) === world.rev) {
          return await new Promise((resolve) => {
            const t = setTimeout(() => resolve(res200(phoneState())), wait);
            waiters.push(() => { clearTimeout(t); resolve(res200(phoneState())); });
          });
        }
        return res200(relayMode ? phoneState() : null);
      }
      if (p === '/api/files') return res200({ ok: true, path: '/tmp/ws', parent: '/tmp', root: '/tmp/ws', entries: [{ name: 'a.txt', dir: false, path: '/tmp/ws/a.txt', size: 12 }, { name: 'sub', dir: true, path: '/tmp/ws/sub', count: 3 }] });
      if (p === '/api/file') return res200({ ok: true, path: '/tmp/ws/a.txt', name: 'a.txt', size: 12, truncated: false, content: 'merhaba dünya' });
      if (p === '/api/term') return res200({ ok: true, open: true, shell: 'PowerShell 5.1', chatId: 'c1', tail: 'PS C:\ws> dir' });
      if (p === '/api/search') return res200({ ok: true, ids: ['c1'] });
      if (opts && opts.method === 'POST') return res200({ ok: true });
      return res200(null);
    },
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  new vm.Script(script, { filename: 'phone.js' }).runInContext(ctx);
  await sleep(20);
  const el = (id) => nodes.get(id);
  const dispatch = async (target, type, ev) => {
    const node = typeof target === 'string' ? el(target) : target;
    for (const fn of (node._handlers[type] || [])) await fn(ev || { preventDefault() {} });
  };
  const find = (node, pred) => {
    if (!node) return null;
    if (pred(node)) return node;
    for (const c of node.childNodes || []) { const hit = find(c, pred); if (hit) return hit; }
    return null;
  };
  const all = (node, pred, out) => {
    out = out || [];
    if (!node) return out;
    if (pred(node)) out.push(node);
    for (const c of node.childNodes || []) all(c, pred, out);
    return out;
  };
  const textOf = (node) => (node ? String(node.textContent || '') : '');
  const buttonByText = (root, label) => find(root, (n) => n.tagName === 'BUTTON' && textOf(n).trim() === label);
  return {
    reqs, el, dispatch, store, ctx, find, all, textOf, buttonByText,
    get sse() { return sse; },
    setConfirm: (v) => { confirmValue = v; },
    setPrompt: (v) => { promptValue = v; },
    // setFail(k, times) — times verilmezse tek istek düşer.
    setFail: (k, times) => { failMode = k; failLeft = times === undefined ? 1 : Math.max(1, Number(times) || 1); },
    // publish — sunucunun `broadcast()` yolu: rev artar, bekleyen UZUN
    // yoklamalar hemen yanıtlanır (canlılık bu yolla ölçülür).
    publish: (activity) => {
      world.rev++;
      if (activity) world.activity = String(activity);
      const st = phoneState();
      for (const w of waiters.splice(0)) w(st);
      return Date.now();
    },
    failState: (n) => { stateFail = Math.max(0, Number(n) || 0); },
    stateCalls: () => reqs.filter((r) => String(r.url).indexOf('/api/state') >= 0).map((r) => String(r.url)),
    // waiting — sunucuda BEKLEYEN uzun yoklama sayısı (0 ise tur açık değil).
    waiting: () => waiters.length,
    posts: () => reqs.filter((r) => r.opts && r.opts.method === 'POST').map((r) => ({ url: r.url, body: JSON.parse(r.opts.body || '{}') })),
  };
}

console.log('— telefon sayfası (sahte DOM) —');
const phoneState = JSON.parse(JSON.stringify({
  rev: 1, chatId: 'c1', activeId: 'c1', title: 'Test görevi', mode: 'agent', running: true,
  model: 'glm/glm-4.6', queued: 1, queueItems: ['sıradaki'], activity: 'Terminal çalışıyor…',
  startedAt: Date.now() - 4000, config: { effort: 'high', search: 'local', perm: 'ask', plan: true },
  pending: { tool: [{ id: 'ap1', tool: 'bash', detail: 'npm test', sensitive: false }], plan: null, canContinue: true },
  roots: { workspace: '/tmp/ws', project: '', home: '' },
  chats: state.chats, models: state.models, projects: state.projects, messages: state.messages,
}));
{
  const page = await runPhonePage();
  ok(page.reqs.some((r) => r.url === '/__auth' && r.opts && r.opts.headers && r.opts.headers['X-Remote-Token'] === 'jeton-1'),
    'sayfa #t= parçasını POST /__auth ile değişir');
  ok(page.sse && page.sse.url === '/api/events', 'sayfa canlı akışa URL jetonu olmadan bağlanır (SSE)');

  // 1) LİSTE: ekran sekmesine göre sohbetler + rozetler + önizleme
  page.ctx.applyState(phoneState);
  const itemCount = () => page.all(page.el('view'), (n) => cls(n, 'citem')).length;
  ok(itemCount() === 1, 'liste aktif ekranın sohbetlerini çizer (Sohbet ekranı: 1)');
  ok(!!page.find(page.el('view'), (n) => cls(n, 'cbadge') && cls(n, 'run') || cls(n, 'spin')), 'koşan sohbette spinner çizilir');
  const segCoder = page.buttonByText(page.el('view'), 'Coder');
  ok(!!segCoder, 'ekran sekmeleri (Sohbet/Coder/Arşiv) var');
  if (segCoder) {
    segCoder.click();
    await sleep(20);
    ok(itemCount() === 1 && !!page.find(page.el('view'), (n) => n.textContent === 'Sen: merhaba'),
      'Coder ekranına geçince o ekranın sohbeti (önizlemesiyle) çizilir');
    ok(!!page.find(page.el('view'), (n) => cls(n, 'cbadge') && cls(n, 'appr') && n.textContent === '1 onay'),
      'bekleyen onay rozeti çizilir');
  }

  // 2) ARAMA (yerel) + DERİN ARAMA (sunucuya sorar)
  const searchInp = page.find(page.el('view'), (n) => n.tagName === 'INPUT' && n._attrs.type === 'search');
  ok(!!searchInp, 'arama kutusu çizilir');
  searchInp.value = 'zzz-yok';
  await page.dispatch(searchInp, 'input');
  ok(itemCount() === 0, 'arama yerel süzer (eşleşme yoksa liste boş)');
  searchInp.value = 'merhaba';
  await page.dispatch(searchInp, 'input');
  ok(itemCount() === 1, 'arama başlık/önizlemede eşleşir');
  page.reqs.length = 0;
  await page.ctx.deepSearch();
  await sleep(20);
  ok(page.reqs.some((r) => r.url.indexOf('/api/search?q=merhaba') === 0), 'derin arama sunucuya sorar (mesaj içi)');
  await page.ctx.deepSearch(); // kapat
  await sleep(10);

  // 3) SOHBET AÇ + SOHBET GÖRÜNÜMÜ (araç satırı · düşünce · onay kartı · kuyruk)
  page.reqs.length = 0;
  await page.ctx.openChat('c2');
  await sleep(20);
  const openPost = page.posts().find((p) => p.url === '/api/open');
  ok(openPost && openPost.body.id === 'c2', 'sohbet açma POST /api/open gönderir');
  ok(page.el('f').hidden === false, 'sohbet görünümünde besteci açılır');
  const chat = page.el('view');
  ok(!!page.find(chat, (n) => cls(n, 'tool')) && !!page.find(chat, (n) => n.textContent === 'npm test'),
    'araç satırı (etiket + argüman) çizilir');
  ok(!!page.find(chat, (n) => n.textContent === '12 test geçti'), 'araç çıktısı önizlemesi çizilir');
  const reasonBtn = page.find(chat, (n) => cls(n, 'rethink'));
  ok(!!reasonBtn && /düşünce/.test(page.textOf(reasonBtn)), 'düşünce çipi çizilir');
  if (reasonBtn) {
    reasonBtn.click();
    ok(!!page.find(chat, (n) => n.tagName === 'PRE' && n.textContent === 'kısa düşünce'), 'düşünce çipi içeriği açar');
  }
  ok(/kuyrukta: sıradaki/.test(page.textOf(page.find(chat, (n) => cls(n, 'queue'))) || '') ||
     !!page.find(chat, (n) => /kuyrukta/.test(page.textOf(n))), 'kuyruk satırı çizilir');

  // 4) ONAY: araç izni (izin ver / her zaman / reddet)
  page.reqs.length = 0;
  const allowBtn = page.find(chat, (n) => n.tagName === 'BUTTON' && page.textOf(n) === 'İzin ver');
  const alwaysBtn = page.find(chat, (n) => n.tagName === 'BUTTON' && page.textOf(n) === 'Her zaman');
  const denyBtn = page.find(chat, (n) => n.tagName === 'BUTTON' && page.textOf(n) === 'Reddet');
  ok(!!allowBtn && !!denyBtn, 'araç onayı kartı üç kararı sunar');
  if (alwaysBtn) {
    alwaysBtn.click();
    await sleep(20);
    const ap = page.posts().find((p) => p.url === '/api/approve');
    ok(ap && ap.body.kind === 'tool' && ap.body.id === 'ap1' && ap.body.allow === true && ap.body.always === true,
      '"Her zaman" kararı POST /api/approve ile gider');
  }

  // 4b) SORU KARTI: question aracı (telefondan yanıt)
  // Önce sohbet AÇILIR: kart sohbet görünümünde çizilir, listede değil.
  await page.ctx.openChat('c1');
  await sleep(20);
  page.ctx.applyState(Object.assign({}, phoneState, {
    running: true,
    pending: { tool: [], plan: null, canContinue: false, question: { id: 'q9', questions: [{ header: 'Kapsam', question: 'Hangisi?', options: [{ label: 'A' }, { label: 'B' }] }] } },
    messages: [
      { role: 'user', text: 'merhaba' },
      { role: 'assistant', text: 'Soru soruyorum', question: { id: 'q9', questions: [{ header: 'Kapsam', question: 'Hangisi?', options: [{ label: 'A' }, { label: 'B' }] }] } },
    ],
  }));
  const chatQ = page.el('view');
  const qChip = page.find(chatQ, (n) => n.tagName === 'BUTTON' && page.textOf(n) === 'A');
  const qSend = page.find(chatQ, (n) => n.tagName === 'BUTTON' && page.textOf(n) === 'Gönder');
  ok(!!qChip && !!qSend, 'soru kartı seçenek + Gönder düğmesini çizer');
  if (qChip && qSend) {
    page.reqs.length = 0;
    qSend.click();
    await sleep(20);
    const empty = page.posts().find((p) => p.url === '/api/answer');
    ok(!empty, 'seçim yapılmadan Gönder: istek GİTMEZ (boş yanıt engellenir)');
    qChip.click();
    qSend.click();
    await sleep(20);
    const ans = page.posts().find((p) => p.url === '/api/answer');
    ok(ans && ans.body.id === 'q9' && Array.isArray(ans.body.answers) && ans.body.answers[0][0] === 'A',
      'soru yanıtı POST /api/answer (id + seçimler) ile gider');
    const dismiss = page.find(chatQ, (n) => n.tagName === 'BUTTON' && page.textOf(n) === 'Vazgeç');
    ok(!!dismiss, 'soru kartı Vazgeç sunar');
    if (dismiss) {
      page.reqs.length = 0;
      dismiss.click();
      await sleep(20);
      const dis = page.posts().find((p) => p.url === '/api/answer');
      ok(dis && dis.body.dismissed === true, 'Vazgeç POST /api/answer (dismissed:true) ile gider');
    }
  }
  page.ctx.applyState(phoneState);

  // 5) PLAN KARTI: onay / tam erişim / yalnız plan
  page.ctx.applyState(Object.assign({}, phoneState, {
    running: false,
    pending: { tool: [], plan: { text: '# Plan\nyapılacaklar' }, canContinue: false },
    messages: [{ role: 'assistant', text: 'İşte plan', plan: { text: '# Plan\nyapılacaklar' } }],
  }));
  const chat2 = page.el('view');
  ok(!!page.find(chat2, (n) => n.textContent === '# Plan\nyapılacaklar'), 'plan kartı plan metniyle çizilir');
  page.reqs.length = 0;
  const planBuild = page.find(chat2, (n) => n.tagName === 'BUTTON' && page.textOf(n) === 'Otomatik düzenle');
  ok(!!planBuild, 'plan kartı sürme kararlarını sunar');
  if (planBuild) {
    planBuild.click();
    await sleep(20);
    const ap = page.posts().find((p) => p.url === '/api/approve');
    ok(ap && ap.body.kind === 'plan' && ap.body.exec === 'build', 'plan onayı POST /api/approve (exec=build)');
  }

  // 6) AYARLAR: model seçimi + izin modu
  page.ctx.applyState(phoneState);
  page.reqs.length = 0;
  page.ctx.openConfigSheet();
  const sheet = page.el('sheetBox');
  const modelRow = page.find(sheet, (n) => cls(n, 'srow') && /Model/.test(page.textOf(n)));
  ok(!!modelRow, 'ayar sayfası model satırını gösterir');
  if (modelRow) {
    modelRow.click();
    const modelHit = page.find(page.el('sheetBox'), (n) => cls(n, 'srow') && /GLM 4.6/.test(page.textOf(n)));
    ok(!!modelHit, 'model listesi modelleri listeler');
    if (modelHit) {
      modelHit.click();
      await sleep(20);
      const cfg = page.posts().find((p) => p.url === '/api/config');
      ok(cfg && cfg.body.model === 'glm/glm-4.6', 'model seçimi POST /api/config ile gider');
    }
  }
  page.reqs.length = 0;
  page.ctx.openConfigSheet();
  const permRow = page.find(page.el('sheetBox'), (n) => cls(n, 'srow') && /İzin modu/.test(page.textOf(n)));
  if (permRow) {
    permRow.click();
    const ask = page.find(page.el('sheetBox'), (n) => cls(n, 'srow') && /İzin sor/.test(page.textOf(n)));
    if (ask) {
      ask.click();
      await sleep(20);
      const cfg = page.posts().find((p) => p.url === '/api/config');
      ok(cfg && cfg.body.perm === 'ask', 'izin modu POST /api/config ile gider');
    }
  }

  // 7) BİLDİRİM/DEVAM: "Devam et" düğmesi
  page.reqs.length = 0;
  const contBtn = page.find(page.el('view'), (n) => n.tagName === 'BUTTON' && page.textOf(n) === 'Devam et');
  ok(!!contBtn, 'devam edilebilir turda "Devam et" düğmesi çizilir');
  if (contBtn) {
    contBtn.click();
    await sleep(20);
    ok(page.posts().some((p) => p.url === '/api/continue'), '"Devam et" POST /api/continue gönderir');
  }

  // 8) DURDUR: koşu sürerken gönder boşken durdurur
  page.reqs.length = 0;
  page.el('t').value = '';
  await page.dispatch('f', 'submit', { preventDefault() {} });
  await sleep(20);
  ok(page.posts().some((p) => p.url === '/api/stop'), 'koşu sürerken boş gönder → POST /api/stop');

  // 9) DOSYALAR: liste → dosya içeriği
  page.reqs.length = 0;
  await page.ctx.loadFiles('', true);
  await sleep(20);
  ok(page.reqs.some((r) => r.url.indexOf('/api/files') === 0), 'dosyalar sekmesi /api/files ister');
  page.ctx.applyState(phoneState);
  page.ctx.loadFiles('/tmp/ws', true);
  await sleep(30);
  const fileRow = page.find(page.el('view'), (n) => cls(n, 'fitem') && /a.txt/.test(page.textOf(n)));
  ok(!!fileRow, 'dosya listesi girdileri çizer');
  if (fileRow) {
    page.reqs.length = 0;
    fileRow.click();
    await sleep(30);
    ok(page.reqs.some((r) => r.url.indexOf('/api/file?path=') === 0), 'dosyaya dokunma /api/file ister');
    ok(/merhaba/.test(page.textOf(page.el('view'))), 'dosya içeriği görüntüleyicide çizilir');
  }

  // 10) TERMİNAL: kuyruk + komut gönderme
  page.reqs.length = 0;
  page.ctx.loadTerm(true);
  await sleep(30);
  ok(page.reqs.some((r) => r.url.indexOf('/api/term') === 0), 'terminal sekmesi /api/term ister');
  const termInput = page.find(page.el('view'), (n) => n.tagName === 'INPUT' && n._attrs.type === 'text');
  ok(!!termInput, 'terminal komut satırı çizilir');
  if (termInput) {
    page.reqs.length = 0;
    termInput.value = 'dir';
    await page.dispatch(termInput, 'keydown', { key: 'Enter', isComposing: false, preventDefault() {} });
    await sleep(20);
    const tw = page.posts().find((p) => p.url === '/api/term');
    ok(tw && tw.body.data === 'dir\r', 'terminal girdisi Enter ile POST /api/term gider');
  }

  // 11) SOHBET MENÜSÜ: arşivle / sil (onaylı) / adlandır
  page.ctx.applyState(phoneState);
  page.ctx.go('list');
  await sleep(20);
  const item = page.find(page.el('view'), (n) => cls(n, 'citem'));
  const dots = page.find(item, (n) => n.tagName === 'BUTTON' && page.textOf(n) === '⋮');
  ok(!!dots, 'sohbet satırında ⋯ menüsü var');
  if (dots) {
    dots.click();
    const sheet2 = page.el('sheetBox');
    ok(!!page.find(sheet2, (n) => /Arşivle/.test(page.textOf(n))) && !!page.find(sheet2, (n) => /Sil/.test(page.textOf(n))),
      'sohbet menüsü adlandır/sabitle/okunmadı/arşivle/sil sunar');
    page.reqs.length = 0;
    const arc = page.find(sheet2, (n) => cls(n, 'srow') && /^Arşivle$/.test(page.textOf(n).trim()));
    if (arc) {
      arc.click();
      await sleep(20);
      const ap = page.posts().find((p) => p.url === '/api/archive');
      ok(ap && ap.body.archived === true, 'arşivleme POST /api/archive ile gider');
    }
    page.ctx.applyState(phoneState);
    page.ctx.go('list');
    const dots2 = page.find(page.find(page.el('view'), (n) => cls(n, 'citem')), (n) => n.tagName === 'BUTTON' && page.textOf(n) === '⋮');
    if (dots2) {
      dots2.click();
      const sheet3 = page.el('sheetBox');
      page.setConfirm(false);
      page.reqs.length = 0;
      const del = page.find(sheet3, (n) => cls(n, 'srow') && /^Sil$/.test(page.textOf(n).trim()));
      if (del) {
        del.click();
        await sleep(20);
        ok(!page.posts().some((p) => p.url === '/api/delete'), 'silme ONAYSIZ gönderilmez (yanlışlıkla silme kapalı)');
        page.setConfirm(true);
        del.click();
        await sleep(20);
        const dp = page.posts().find((p) => p.url === '/api/delete');
        ok(dp && dp.body.id === 'c1', 'onaylı silme POST /api/delete ile gider');
      }
    }
  }

  // 12) KOPMA AYRIMI: 403 → jeton mesajı; ağ → bağlantı yok
  page.el('banner').textContent = '';
  page.setFail(403);
  page.sse.readyState = 2;
  page.sse.onerror();
  await sleep(40);
  ok(/QR/.test(page.el('banner').textContent), 'jeton geçersizken banner QR yolunu gösterir');
  const page2 = await runPhonePage();
  // Ağ GERÇEKTEN kopuk olsun: düşen istek tek kırpıntı olmasın, yoksa uzun
  // yoklama döngüsü hemen toparlanır ve uyarı (haklı olarak) kalkar.
  page2.setFail('net', 9);
  page2.sse.readyState = 2;
  page2.sse.onerror();
  await sleep(40);
  ok(/bağlantı yok/i.test(page2.el('banner').textContent), 'ağ yokken banner ağı işaret eder');
}

// 12b) F07 — telefondan kanıt inceleme: küçük ekranda fark/test/bütçe ve
// onayın aynı işlem özetine bağlanması.
console.log('— F07 telefon kanıtı —');
{
  const evPage = await runPhonePage();
  const evState = JSON.parse(JSON.stringify(phoneState));
  evState.evidence = {
    diff: { files: 2, add: 12, del: 3 },
    test: { runner: 'node', testsRun: 3, passed: 2, failed: 1, skipped: 0, evidence: 'fail', reason: 'test_failed' },
    budget: { usd: 0.12, tokens: 1200, limitUsd: 0.5, priced: true },
  };
  evState.messages = [{
    role: 'assistant', text: '',
    approvals: [{ id: 'ap1', tool: 'bash', detail: 'npm test', status: 'pending', sensitive: false, summaryHash: 'ap1-ornek' }],
  }];
  evState.pending = { tool: [{ id: 'ap1', tool: 'bash', detail: 'npm test', sensitive: false, summaryHash: 'ap1-ornek' }], plan: null, canContinue: false };
  evPage.ctx.applyState(evState);
  await sleep(20);
  await evPage.ctx.openChat('c1');
  await sleep(20);
  const evBox = evPage.el('view');
  const evCard = evPage.find(evBox, (n) => cls(n, 'ev-card'));
  const evTxt = evPage.textOf(evBox);
  ok(!!evCard, 'kanıt kartı sohbet ekranında çizilir');
  ok(/\+12/.test(evTxt) && /2\/3/.test(evTxt) && /1 başarısız/.test(evTxt) && /\$0\.12/.test(evTxt) && /\$0\.50/.test(evTxt),
    'küçük ekranda fark, başarısız test ve bütçe görünür');
  evPage.reqs.length = 0;
  const evAllow = evPage.find(evBox, (n) => n.tagName === 'BUTTON' && evPage.textOf(n) === 'İzin ver');
  ok(!!evAllow, 'kanıt kartıyla birlikte onay kartı çizilir');
  if (evAllow) {
    evAllow.click();
    await sleep(20);
    const ap = evPage.posts().find((p) => p.url === '/api/approve');
    ok(ap && ap.body.id === 'ap1' && ap.body.summaryHash === 'ap1-ornek',
      'onay isteği gördüğü işlem özeti hashini taşır');
  }
}

// 13) CANLILIK — genel bağlantıda canlı akış YOKTUR ama ekran CANLI kalır.
// Gerçek hata şuydu: /api/events 501 alınca sayfa "Bağlantı yok — sunucu
// kapalı… aynı ağda mısınız?" bandını gösteriyordu (genel bağlantıda YANLIŞ:
// kanal sağlamdır, yalnız akış taşınmaz) ve durumu yalnız 1,5 sn'lik kutu
// yoklamayla tazeliyordu. Beklenen: (a) sağlam kanalda uyarı YOK, (b) tazeleme
// sunucunun uzun yoklamasıyla ve YAYIN ANINDA, (c) yoğun yayında istek hızı
// tabanlı, (d) uzun yoklama tutmazsa düz yoklamaya iniş.
console.log('— canlılık (genel bağlantı: SSE yok, uzun yoklama var) —');
{
  const lp = await runPhonePage({ relay: true });
  await sleep(80);
  const banner = lp.el('banner');
  ok(!banner.classList.contains('show') && !/bağlantı yok/i.test(banner.textContent),
    'SSE taşınmıyor ama kanal SAĞLAM: yanlış "bağlantı yok / aynı ağda mısınız" uyarısı gösterilmez');
  const calls = lp.stateCalls();
  ok(calls.some((u) => /[?&]wait=\d+/.test(u) && /[?&]rev=\d+/.test(u)),
    'durum UZUN YOKLAMAYLA tazelenir (wait + rev taşınır)');

  // (b) boşta: tur sunucuda BEKLEMEDE olmalı (kutu yoklama gibi sürekli
  // istek atmaz) — sonra yayın, ekrana yoklama turu beklemeden düşmeli.
  for (let i = 0; i < 60 && lp.waiting() === 0; i++) await sleep(50);
  ok(lp.waiting() > 0, 'boşta istek sunucuda BEKLEMEDE (sürekli yoklama yok)');
  const t0 = lp.publish('Yeni araç çalışıyor…');
  let seenAt = -1;
  for (let i = 0; i < 40; i++) {
    if (String(lp.el('taskBarTxt').textContent).indexOf('Yeni araç') >= 0) { seenAt = Date.now() - t0; break; }
    await sleep(25);
  }
  ok(seenAt >= 0 && seenAt < 1000,
    'yayın ekrana yoklama turu beklemeden düşer (' + (seenAt < 0 ? 'görülmedi' : seenAt + ' ms') + ')');

  // (c) yoğun yayında tur aralığı TABANLI kalır: akış sürerken istek de akar
  // ama istek hızı ağ gecikmesine bağlı kalmaz (genel bağlantının dakikalık
  // istek tavanını zorlamaz). Taban olmasa pencere başına ~10+ istek olurdu.
  const burst0 = lp.stateCalls().length;
  for (let i = 0; i < 24; i++) { lp.publish('adım ' + i); await sleep(50); }
  await sleep(150);
  const burst = lp.stateCalls().length - burst0;
  ok(burst >= 1 && burst <= 4, 'yoğun yayında istek hem SÜRER hem sınırlı kalır (' + burst + ' istek / ~1,35 sn)');

  // (d) uzun yoklama üst üste düşerse (vekil tamponluyor vb.) düz yoklamaya
  // inilir — ekran donmuş gibi kalmaz. Bekleyen tur önce yayınla kapatılır.
  lp.publish('kopma öncesi');
  lp.failState(3);
  let plain = '';
  for (let i = 0; i < 200; i++) {
    const c = lp.stateCalls();
    plain = c[c.length - 1] || '';
    if (plain && !/[?&]wait=/.test(plain)) break;
    await sleep(50);
  }
  ok(plain !== '' && !/[?&]wait=/.test(plain), 'uzun yoklama üst üste düşerse düz yoklamaya inilir (ekran kilitlenmez)');
}

console.log('— mesaj penceresi —');
state.messages = Array.from({ length: STATE_MESSAGES + 25 }, (_, i) => ({ role: 'user', text: 'm' + i }));
const capped = await (await fetch(base + '/api/state', { headers: { 'X-Remote-Token': refreshed.token } })).json();
ok(capped.messages.length === STATE_MESSAGES, 'transkript ' + STATE_MESSAGES + ' mesajla sınırlanır');
ok(capped.messages[capped.messages.length - 1].text === 'm' + (STATE_MESSAGES + 24), 'en yeni mesaj pencerede kalır');

console.log('— hatalı jeton freni —');
const strict = createRemote({ log: () => {}, stateProvider: () => state, onCommand: () => ({ ok: true }), throttleFails: 3, throttleMs: 400 });
const s2 = await strict.start(0);
const b2 = 'http://127.0.0.1:' + s2.port;
let lastStatus = 0;
for (let i = 0; i < 3; i++) lastStatus = (await fetch(b2 + '/api/state', { headers: { 'X-Remote-Token': 'yanlis' } })).status;
const blocked = await fetch(b2 + '/api/state', { headers: { 'X-Remote-Token': s2.token } });
ok(lastStatus === 403 && blocked.status === 429, 'art arda hatalı jetondan sonra 429');
await sleep(500);
ok((await fetch(b2 + '/api/state', { headers: { 'X-Remote-Token': s2.token } })).status === 200, 'fren penceresi dolunca doğru jeton yine çalışır');
await strict.stop();

console.log('— durdurma —');
await remote.stop();
ok(remote.status().running === false, 'durduruldu: durum kapalı');
let dead = false;
try { await fetch(base + '/api/state', { headers: { 'X-Remote-Token': refreshed.token }, signal: AbortSignal.timeout(1500) }); } catch { dead = true; }
ok(dead, 'durdurunca bağlantı kapanır (fetch düşer)');
ok(remote.status().token === '', 'durdurunca jeton silinir');
let sseClosed = false;
try { const r = await reader.read(); if (r.done) sseClosed = true; } catch { sseClosed = true; }
ok(sseClosed, 'durdurunca SSE bağlantısı kapanır');
try { ac.abort(); } catch { /* yoksay */ }

// ── masaüstü bağlantısı (kaynak denetimi) ─────────────────────────────────
// Telefon ↔ masaüstü sözleşmesi main · preload · app · index dosyalarına
// yayılır. Uçtan uca tur gerçek Electron ister (check:ide); burada KABLOLAMA
// denetlenir: bir uç sessizce koparsa test kırmızı olur.
console.log('— masaüstü bağlantısı (kaynak denetimi) —');
const src = (p) => fs.readFileSync(path.join(appDir, p), 'utf8');
const mainSrc = src('main.js');
const preloadSrc = src('preload.js');
const appSrc = src('renderer/app.js');
const htmlSrc = src('renderer/index.html');
ok(/onCommand:\s*\(kind,\s*payload\)\s*=>\s*remoteCommand\(kind,\s*payload\)/.test(mainSrc) && /onQuery:\s*\(kind,\s*payload\)\s*=>\s*remoteQuery\(kind,\s*payload\)/.test(mainSrc),
  'main: komut + sorgu köprüleri bağlı');
ok(/sendToRenderer\('remote:command'/.test(mainSrc) && /ipcMain\.on\('remote:ack'/.test(mainSrc) && /sendToRenderer\('remote:query'/.test(mainSrc) && /ipcMain\.on\('remote:queryResult'/.test(mainSrc),
  'main: komut ve sorgu kanalları iki yönlü (ACK + queryResult)');
ok(/remote\.broadcast\(\)/.test(mainSrc), 'main: yayın telefonlara itilir (SSE broadcast)');
ok(/function remoteInside\(abs\)/.test(mainSrc) && /remoteRoots\(\)/.test(mainSrc) && /'yol erişim kökünün dışında'/.test(mainSrc),
  'main: dosya erişimi kök kapısıyla sınırlanır');
ok(/if \(kind === 'term'\) return Promise\.resolve\(remoteTermWrite/.test(mainSrc) && /stripAnsi/.test(mainSrc),
  'main: terminal yazımı ve ANSI sökümü ana süreçte');
// Yüzey TEK kaynaktan (shared/remona-api.js) üretilir: ana pencere sandbox'lı
// olduğu için preload tabloyu GÖMÜLÜ taşır (tools/build-preload.mjs); web
// köprüsü aynı kaynağı require eder. Gömülü kopyanın bayatlamadığını
// check:sandboxwindow doğrular; burada kanalların taşındığı görülür.
const apiSrc = src('shared/remona-api.js');
const api = require(path.join(appDir, 'shared', 'remona-api.js'));
const apiChannels = [...Object.values(api.methods), ...Object.values(api.events)].map((s) => s.channel);
ok(/remoteAck: \{ channel: 'remote:ack'/.test(apiSrc) && /onRemoteCommand: \{ channel: 'remote:command'/.test(apiSrc) && /onRemoteQuery: \{ channel: 'remote:query'/.test(apiSrc) && /remoteQueryResult: \{ channel: 'remote:queryResult'/.test(apiSrc),
  'yüzey tablosu: komut + sorgu + ACK kanalları tanımlı');
ok(apiChannels.every((ch) => preloadSrc.includes('"' + ch + '"'))
  && /ÜRETİLDİ — elle düzenlemeyin\. Kaynak: shared\/remona-api\.js/.test(preloadSrc)
  && /shared\/remona-api/.test(src('providers/remote-ui.js')),
  'preload gömülü tablo + web köprüsü AYNI yüzey kaynağından üretilir');
ok(!/onRemoteSend|'remote:send'/.test(preloadSrc + mainSrc + appSrc), 'eski tek yönlü remote:send kanalı kaldırıldı (ölü yol yok)');
for (const kind of ['send', 'stop', 'continue', 'new', 'open', 'rename', 'pin', 'archive', 'unread', 'delete', 'config', 'approve', 'answer']) {
  const re = new RegExp("kind === '" + kind + "'");
  if (!re.test(appSrc)) { ok(false, "app: '" + kind + "' komutu işlenir"); }
}
ok(['send', 'stop', 'continue', 'new', 'open', 'rename', 'pin', 'archive', 'unread', 'delete', 'config', 'approve', 'answer'].every((k) => new RegExp("kind === '" + k + "'").test(appSrc)),
  'app: telefon komutlarının tamamı işlenir (14 dal)');
ok(/kind === 'terminal'/.test(pageSrc) || /\/api\/term/.test(pageSrc), 'sayfa: terminal yolu var');
ok(/startDraft\(mode\)/.test(appSrc) && /selectChat\(c\.id\)/.test(appSrc) && /deleteChat\(c\.id\)/.test(appSrc) && /approvePlan\(cur, last, exec\)/.test(appSrc),
  'app: komutlar masaüstünün KENDİ yollarını kullanır (startDraft · selectChat · deleteChat · approvePlan)');
ok(/ack\(false, 'koşu yok'\)/.test(appSrc) && /ack\(false, 'onay bekleyen plan yok'\)/.test(appSrc) && /ack\(false, 'bekleyen izin yok/.test(appSrc),
  'app: olmayan durumlarda dürüst ret (sessiz ok yok)');
ok(/remotePlanOf\(c\)/.test(appSrc) && /remoteCanContinue\(c\)/.test(appSrc) && /remotePendingOf\(c\)/.test(appSrc),
  'app: plan/devam/onay durumları masaüstü koşullarıyla türetilir');
ok(/onRemoteQuery\(\(msg\)/.test(appSrc) && /ids\.slice\(0, 60\)|\.slice\(0, 60\)/.test(appSrc), 'app: derin arama sorgusunu yanıtlar');
ok(/chats,\s*$/m.test(appSrc) || /chats: chats/.test(appSrc.replace(/\n\s*/g, ' ')), 'app: yayın tüm sohbetleri taşır');
ok(/id="chkRemoteHome"/.test(htmlSrc) && /#chkRemoteHome/.test(appSrc) && /remoteHome === true/.test(appSrc),
  'panel: kullanıcı klasörü erişimi opt-in anahtarı bağlı');
ok(/id="remoteUrl"/.test(htmlSrc) && /id="remoteDevices"/.test(htmlSrc) && /id="remoteCounters"/.test(htmlSrc),
  'index.html: adres/cihaz/sayaç kutuları var');
ok(/data-revoke=/.test(appSrc) && /remoteRefresh\(id\)/.test(appSrc) && /remote\.revoke\(/.test(mainSrc),
  'panel: cihaz iptali tek cihaz yolunu kullanır (remoteRefresh(id) → remote.revoke)');
ok(/runFileStats\(evMsg\)/.test(appSrc) && /evidence,/.test(appSrc) && /JSON\.stringify\(evidence\)/.test(appSrc),
  'app: kanıt özeti (fark/test/bütçe) telefon yayınına ve imzaya girer');
ok(/function evidenceCard\(/.test(pageSrc) && /summaryHash: a\.summaryHash/.test(pageSrc) && /summaryHash: ph/.test(pageSrc),
  'telefon sayfası: kanıt kartı + onayda işlem özeti hash\'i');

await sleep(50);
console.log('\n' + (fail ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);
