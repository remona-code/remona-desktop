// procflow-check — app.js'teki GERÇEK procwatch fonksiyonlarını metin olarak
// çıkarıp sahte ortamda çalıştırır. Amaç: metin eşleşmesi değil, olayın
// doğru sohbete düştüğünü ve kaybolmadığını davranışla kanıtlamak.
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync('renderer/app.js', 'utf8');

function extractFn(name) {
  const key = 'function ' + name + '(';
  const start = src.indexOf(key);
  if (start < 0) throw new Error('bulunamadi: ' + name);
  // Kaba parantez sayacı (yorum/şablon içi parantezler yok sayılır — bu
  // fonksiyonlarda string interpolasyonu yok, gövde düz).
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(start, i);
}

const fnNames = ['procEventNote', 'procContinue', 'procSend', 'pushProcEvents', 'pumpQueue', 'queueAdd'];
const body = fnNames.map(extractFn).join('\n\n');

let pass = 0, fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('ok    ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra ? '  → ' + extra : '')); }
}

// ── sahte ortam ────────────────────────────────────────────────────────────
function makeEnv(opts = {}) {
  const sent = [];
  const pumped = [];
  const chats = opts.chats || [];
  const state = {
    chats,
    activeId: opts.activeId != null ? opts.activeId : (chats[0] && chats[0].id),
    procEvents: opts.procEvents || {},
    queue: {},
    config: { activeScreen: 'agent' },
  };
  const sandbox = {
    state,
    pumped,
    // formatBlock gerçek renderer/procwatch.js davranışı: boş listede boş.
    window: { RemonaProcWatch: { formatBlock: (list) => (list && list.length ? 'BLOK:' + list.map((e) => e.excerpt).join('|') : '') } },
    isChatBusy: (id) => !!(opts.busy && opts.busy.includes(id)),
    providerOf: () => (opts.noProvider ? null : { id: 'p_demo' }),
    queueOf(id) { return state.queue[id] || (state.queue[id] = []); },
    renderQueueStrip() {},
    updateScreenUI() {},
    // Gerçek app.js sarmalayıcıları (queueAdd/pumpQueue) `body` içinde
    // tanımlanır ve bu sahte Q modülünü kullanır: add kuyruğa yazar,
    // pump sıradaki kaydı alıp gönderir (meşgulse yerinde kalır).
    Q: () => (opts.noQueue ? null : {
      add(id, text, o) { const q = state.queue[id] || (state.queue[id] = []); q.push(Object.assign({ text, kind: (o && o.kind) || 'chat' }, o)); return true; },
      pump(id) {
        // A.send sözleşmesi: meşgulse/kapalıysa false DÖNER — kayıt KUYRUKTA KALIR
        // (renders → requeue). pump boş dönüşü hataya çevirmez; app.js `return false`
        // yolunu beklemez, güvenli tarafta olmalı.
        const q = state.queue[id] || [];
        const i = q.findIndex((r) => !r.pause);
        if (i < 0) return false;
        const rec = q[i];
        const sentOk = sandbox.sendMessage(rec.text);
        if (sentOk === false) return false;
        q.splice(i, 1);
        pumped.push(id);
        return true;
      },
    }),
    renderChat() {},
    activeChat() { return state.chats.find((c) => c.id === state.activeId) || null; },
    viewOf() { return sandbox.activeChat(); },
    // sendMessage: gerçek app.js gibi AKTİF sohbete yazar. Meşgul sohbete
    // gönderilmeye çalışıldığında false döner (kuyruk modülü bunu requeue sayar).
    sendMessage(text) {
      const cur = sandbox.activeChat();
      if (!cur) return false;
      if (opts.busy && opts.busy.includes(cur.id)) return false; // gerçek kod erken döner
      cur.messages.push(text);
      sent.push({ chatId: cur.id, text });
      return true;
    },
    setTimeout: (fn) => { fn(); },
    Date, String, Number, Array, Object, Math, Boolean, JSON,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(body + '\n;this.__api = { procEventNote, procContinue, procSend, pushProcEvents, pumpQueue };', sandbox);
  // Testin tur bitişini taklit etmesi için busy bayrağına erişim verilir.
  sandbox.isChatBusyNow = (id) => !!(opts.busy && opts.busy.includes(id));
  const wrapped = { api: sandbox.__api, state, sent, pumped, opts };
  wrapped.isChatBusyNow = sandbox.isChatBusyNow;
  return wrapped;
}

function agentChats() {
  return [
    { id: 'c1', mode: 'agent', messages: [] },
    { id: 'c2', mode: 'agent', messages: [] },
  ];
}

// ── 1) olay, aktif olmayan sohbete düşmeli (en kritik senaryo) ─────────────
{
  const e = makeEnv({ chats: agentChats(), activeId: 'c1' });
  e.api.pushProcEvents({ chatIds: ['c2'], label: 'dev', snippet: 'EADDRINUSE 3000', ts: 1000 });
  ok('olay aktif olmayan sohbete yazilir', e.sent.length === 1 && e.sent[0].chatId === 'c2',
    'giden=' + JSON.stringify(e.sent.map((s) => s.chatId)));
  ok('görünüm zıplamaz (aktif sohbet korunur)', e.state.activeId === 'c1', 'aktif=' + e.state.activeId);
  ok('olay notu içeriği taşır', /EADDRINUSE/.test((e.sent[0] || {}).text || ''));
}

// ── 2) meşgul sohbet: olay kaybolmamalı, kuyruğa girmeli ──────────────────
{
  const e = makeEnv({ chats: agentChats(), activeId: 'c1', busy: ['c1'] });
  e.api.pushProcEvents({ chatIds: ['c1'], label: 'dev', snippet: 'boom', ts: 1000 });
  ok('meşgul sohbet: hemen gönderilmez', e.sent.length === 0);
  const q = e.state.queue.c1 || [];
  ok('meşgul sohbet: kuyruğa alınır', q.length === 1 && /boom/.test(q[0].text), JSON.stringify(q));
  ok('kuyruk girdisi proc işaretli', q[0] && q[0].kind === 'proc');
}

// ── 3) sağlayıcı yokken olay kaybolmamalı ─────────────────────────────────
{
  const e = makeEnv({ chats: agentChats(), activeId: 'c1', noProvider: true });
  e.api.pushProcEvents({ chatIds: ['c1'], label: 'dev', snippet: 'panic', ts: 1000 });
  ok('sağlayıcı yok: gönderilmez', e.sent.length === 0);
  const list = e.state.procEvents.c1 || [];
  ok('sağlayıcı yok: olay korunur', list.length === 1, JSON.stringify(list));
}

// ── 4) olay üretilmeden temizlenmemeli (not hep boş dönme hatası) ──────────
{
  const e = makeEnv({ chats: agentChats(), activeId: 'c1' });
  e.api.pushProcEvents({ chatIds: ['c1'], label: 'dev', snippet: 'hata satırı', ts: 1000 });
  ok('olay metni boş değil', e.sent.length === 1 && e.sent[0].text.length > 0);
  ok('gönderim sonrası liste temizlenir', (e.state.procEvents.c1 || []).length === 0);
}

// ── 5) arka arkaya iki olay ikisini de korumalı (tekrar) ─────────────────
{
  const e = makeEnv({ chats: agentChats(), activeId: 'c1', busy: ['c1'] });
  e.api.pushProcEvents({ chatIds: ['c1'], label: 'dev', snippet: 'x', ts: 1 });
  e.api.pushProcEvents({ chatIds: ['c1'], label: 'dev', snippet: 'y', ts: 2 });
  const q = e.state.queue.c1 || [];
  // Her olay AYRI kuyruk girdisi: "zaten proc girdisi var" diye ikinci olayı
  // atan bir sabitleme, ikinci hatayı sessizce yutuyordu.
  ok('tekrarlar ikisi de kuyrukta', q.length === 2, JSON.stringify(q));
  ok('her iki olay da korunur', q.some((it) => /x/.test(it.text)) && q.some((it) => /y/.test(it.text)),
    JSON.stringify(q.map((it) => it.text)));
}

// ── 6) ajan olmayan sohbet uyanmamalı ────────────────────────────────────
{
  const chats = [{ id: 'k1', mode: 'coder', messages: [] }];
  const e = makeEnv({ chats, activeId: 'k1' });
  e.api.pushProcEvents({ chatIds: ['k1'], label: 'dev', snippet: 'boom', ts: 1 });
  ok('ajan olmayan sohbet uyanmaz', e.sent.length === 0 && !(e.state.procEvents.k1 || []).length);
}

// ── 7) chatIds boşsa kimse uyanmamalı ─────────────────────────────────────
{
  const e = makeEnv({ chats: agentChats(), activeId: 'c1' });
  e.api.pushProcEvents({ label: 'dev', snippet: 'boom', ts: 1 });
  ok('chatIds yoksa hiçbir şey olmaz', e.sent.length === 0);
  e.api.pushProcEvents({ chatIds: [], snippet: 'boom', ts: 1 });
  ok('chatIds boş dizi: hiçbir şey olmaz', e.sent.length === 0);
}

// ── 8) procEventNote: ajan olmayan/olay yokken boş ────────────────────────
{
  const e = makeEnv({ chats: agentChats(), activeId: 'c1' });
  ok('olay yokken not boş', e.api.procEventNote(e.state.chats[0]) === '');
  ok('ajan olmayan sohbette not boş',
    e.api.procEventNote({ id: 'x', mode: 'coder' }) === '');
}

// ── 9) tur bitince kuyruk BOŞALTMALI — GERÇEK pumpQueue ile ──────────────
// Kuyruğa alınan olay tur bittiğinde gerçekten sohbete gider mi? Burada
// pumpQueue da app.js'ten metin olarak çıkarılıp aynı sandbox'ta çalıştırılır
// (taklit değil): kuyruk ilk girdiyi alır, onu gönderir, kalanı durur.
{
  const e = makeEnv({ chats: agentChats(), activeId: 'c1', busy: ['c1'] });
  e.api.pushProcEvents({ chatIds: ['c1'], label: 'dev', snippet: 'x', ts: 1 });
  e.api.pushProcEvents({ chatIds: ['c1'], label: 'dev', snippet: 'y', ts: 2 });
  ok('kuyrukta iki olay birikti', (e.state.queue.c1 || []).length === 2);

  // Tur hâlâ sürerken pumpQueue boş kalmalı (meşgul sohbete göndermez).
  e.api.pumpQueue('c1');
  ok('meşgulken pumpQueue göndermez', e.sent.length === 0);

  // Tur bitti: busy bayrağı kalkar.
  e.opts.busy = [];
  e.api.pumpQueue('c1');
  ok('tur bitince kuyruktaki olay gönderilir', e.sent.length === 1, JSON.stringify(e.sent));
  ok('gönderilen mesaj doğru sohbete gitti', e.sent[0] && e.sent[0].chatId === 'c1');
  ok('ilk olay gönderildi', e.sent[0] && /x/.test(e.sent[0].text), JSON.stringify(e.sent[0]));
  ok('ikinci olay kuyrukta bekler', (e.state.queue.c1 || []).length === 1);
  ok('kuyruk girdisi silinmez (sıfırlanmaz)', e.state.queue.c1.length === 1 && /y/.test(e.state.queue.c1[0].text));

  // Sonraki tur bitince ikinci olay da gider.
  e.api.pumpQueue('c1');
  ok('ikinci olay da gönderilir', e.sent.length === 2 && /y/.test(e.sent[1].text), JSON.stringify(e.sent));
  ok('kuyruk tamamen boşaldı', !(e.state.queue.c1 && e.state.queue.c1.length));
}

const total2 = pass + fail;
console.log('\n' + pass + '/' + total2 + ' kontrol gecti');
process.exit(fail ? 1 : 0);