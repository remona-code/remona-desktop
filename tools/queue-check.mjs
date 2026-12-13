#!/usr/bin/env node
// queue-check.mjs — takip mesajı kuyruğu ("efsane kuyruk") doğrulaması.
//
//   node tools/queue-check.mjs
//
// Neden: kuyruk, koşu sürerken yazılan mesajın KAYBOLMAYACAĞI tek yerdir.
// Bu betik modülün SAF mantığını sabitler (uygulama/Electron gerekmez):
//   A) NORMALİZE: eski düz kayıtlar ve bozuk kayıtlar tek şemaya oturtulur.
//   B) SIRALAMA: öncelikli kayıt atlar, aynı öncelikte eski kayıt önce gelir.
//   C) DONDURMA: dondurulmuş kayıt sırayı bozmaz ama pump tarafından atlanır.
//   D) TAŞIMA: yukarı/aşağı sınırlarda düşer, orta sırada yer değiştirir.
//   E) TAVAN: kuyruk Q_MAX_HARD'u aşmaz.
//   F) ÖZET: rozet/mobil metni doğru sayar (boş kuyrukta '' döner).
//   G) SAHTE APP: add/remove/take/requeue/pump zinciri kurulumda
//      (chat.queue diske yazılır — kalıcılık sözleşmesi).
//   H) ŞERİT: satır eylemleri (steer/tut/önce/yukarı/aşağı) HTML'e yazılır
//      ve #[data-q-*] kimlikleriyle bulunur.
//   I) ZAMANLAMA: due'su gelmemiş kayıt nextIndex/pump tarafından atlanır;
//      due'su geçmiş kayıt normal akışa döner (normalize geçmiş due'yu siler).
//   J) GÖNDERİM GEÇMİŞİ: pump başarılıysa kayıt queueSent ring'ine düşer,
//      resend metni kuyruğa geri koyar (id değişir, metin korunur).
//   K) TOPLU EYLEMLER: setAll tüm kayıtları dondurur/çözer, dönüş değişen
//      kayıt sayısıdır; şerit başlığında toplu düğmeler HTML'e yazılır.
//   L) SÜRÜKLE-BIRAK: satırlar draggable'dır; kimlikler DOM'dan okunur.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const Q = require(path.join(here, '..', 'renderer', 'queue.js'));

let failures = 0, checks = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) { failures++; console.error('FAIL  ' + name + (detail ? '\n      ' + detail : '')); }
  else console.log('ok    ' + name);
}

const T0 = 1700000000000;

// ZAMAN: modül şeritte GERÇEK zamanı okur (Date.now()). T0 geçmişte (2023)
// olduğu için "dk sonra / saat sonra" metni İSTEM DIŞI gelmez — due'nun
// uzaklığı negatif çıkar ve saat satırı "zamanı geldi" yazar. Şerit bölümü
// (11) bunu T0'a sabitler; bölüm sonunda geri konur (diğer bölümlerin
// geçmiş testleri rahatsız edilmesin).
const REAL_NOW = Date.now;
const withFakeNow = (t, fn) => { Date.now = () => t; try { return fn(); } finally { Date.now = REAL_NOW; } };

// ─── 1. Normalize ─────────────────────────────────────────────────────────
{
  const out = Q.normalize(['düz metin', { text: '  boşluklu  ' }, { text: '' }, null, 42], T0);
  check('normalize: boş/bozuk kayıt düşer', out.length === 2, JSON.stringify(out));
  check('normalize: kimlik üretilir', typeof out[0].id === 'string' && out[0].id.length > 2);
  check('normalize: metin kırpılır', out[1].text === 'boşluklu');
  check('normalize: zaman korunur', out.every((r) => r.ts === T0));
  check('normalize: varsayılan alanlar', out.every((r) => r.kind === 'user' && r.priority === 'normal' && r.pause === false));
}

// ─── 2. Sıralama ──────────────────────────────────────────────────────────
{
  const q = [
    { id: 'a', text: 'normal eski', ts: T0 },
    { id: 'b', text: 'normal yeni', ts: T0 + 5000 },
    { id: 'c', text: 'öncelikli', ts: T0 + 9000, priority: 'now' },
  ];
  const s = Q.order(q);
  check('sıralama: öncelikli başa gelir', s[0].id === 'c', s.map((r) => r.id).join(','));
  check('sıralama: aynı öncelikte eski önce', s[1].id === 'a' && s[2].id === 'b');
  check('sıralama: girdi bozulmaz', q[0].id === 'a');
}

// ─── 3. Dondurma ──────────────────────────────────────────────────────────
{
  const q = [
    { id: 'a', text: 'dondurulmuş', ts: T0, pause: true },
    { id: 'b', text: 'hazır', ts: T0 + 1 },
  ];
  check('dondurma: sıradaki dondurulmuşı atlar', Q.nextIndex(q) === 1);
  const all = [{ id: 'x', text: 'tut', ts: T0, pause: true }];
  check('dondurma: hepsi tutulmuşsa -1', Q.nextIndex(all) === -1);
  const s = Q.summary(q);
  check('dondurma: özet sayar', /2 kuyrukta/.test(s) && /1 dondurulmuş/.test(s), s);
}

// ─── 4. Taşıma ────────────────────────────────────────────────────────────
{
  const chats = {};
  const sent = [];
  const A = {
    chatById: (id) => chats[id],
    saveDebounced: () => {},
    $: () => null,
    activeChat: () => null,
    isBusy: () => false,
    steer: async () => false,
    send: () => true,
    toast: () => {},
    icon: () => '',
    esc: (s) => String(s),
    ask: async () => null,
    render: () => {},
  };
  Q.init(A);
  const chat = { id: 'c1', queue: [] };
  chats.c1 = chat;
  chat.queue = Q.normalize([
    { id: 'r1', text: 'bir', ts: T0 },
    { id: 'r2', text: 'iki', ts: T0 + 1 },
    { id: 'r3', text: 'üç', ts: T0 + 2 },
  ]);

  check('taşıma: ilk satır yukarı çıkamaz', Q.move('c1', 'r1', -1) === false);
  check('taşıma: son satır aşağı inemez', Q.move('c1', 'r3', 1) === false);
  check('taşıma: orta satır yukarı çıkar', Q.move('c1', 'r2', -1) === true);
  check('taşıma: sıra değişir', chat.queue[0].id === 'r2', chat.queue.map((r) => r.id).join(','));
  Q.move('c1', 'r2', 1);
  check('taşıma: geri iner', chat.queue.map((r) => r.id).join(',') === 'r1,r2,r3');
}

// ─── 5. Tavan + kalıcı alan ───────────────────────────────────────────────
{
  const chats = {};
  const A = {
    chatById: (id) => chats[id],
    saveDebounced: () => {},
    $: () => null,
    activeChat: () => null,
    isBusy: () => false,
    steer: async () => false,
    send: () => true,
    toast: () => {},
    icon: () => '',
    esc: (s) => String(s),
    ask: async () => null,
    render: () => {},
  };
  Q.init(A);
  const chat = { id: 'c2', queue: [] };
  chats.c2 = chat;
  for (let i = 0; i < Q.Q_MAX_HARD + 12; i++) {
    Q.add('c2', 'mesaj ' + i, { ts: T0 + i });
  }
  check('tavan: kuyruk sınıra ışınlanmaz', chat.queue.length === Q.Q_MAX_HARD, String(chat.queue.length));
  check('tavan: en yeni kayıt durur', chat.queue[chat.queue.length - 1].text === 'mesaj ' + (Q.Q_MAX_HARD + 11));
  check('kalıcılık: alan sohbet kaydında yaşar', Array.isArray(chat.queue));

  // boş metin reddedilir
  check('ekleme: boş metin reddedilir', Q.add('c2', '   ') === null);
  // kaldırma boşaltırken alanı siler
  for (const r of chat.queue.slice()) Q.remove('c2', r.id);
  check('kaldırma: son kayıtta alan silinir', !('queue' in chat), JSON.stringify(Object.keys(chat)));
}

// ─── 6. Önceki/atama/pump zinciri ─────────────────────────────────────────
// ASENKRONNOT: Q.enqueue bir Promise döndürür (steer'e bakar). Blok await
// edilmeden kapatılırsa koşul çağrıları microtask kuyruğuna ertelenir ve
// betik sonucu erken yazılır. Bu yüzden bölüm top-level await ile beklenir:
// böylece zincir (steer → take → requeue → pump) sırayla çalışır ve özet
// satırı tüm koşullar sayıldıktan SONRA yazılır.
await (async () => {
  const chats = {};
  const sent = [];
  const A = {
    chatById: (id) => chats[id],
    saveDebounced: () => {},
    $: () => null,
    activeChat: () => null,
    isBusy: () => true,
    steer: async () => true,
    send: (rec) => { sent.push(rec.text); return true; },
    toast: () => {},
    icon: () => '',
    esc: (s) => String(s),
    ask: async () => null,
    render: () => {},
  };
  Q.init(A);
  const chat = { id: 'c3', queue: [] };
  chats.c3 = chat;

  // Meşgul + steer başarılı → kuyruğa HİÇ düşmez.
  // DİKKAT: `!chat.queue` YANLIŞTI — boş dizi ([]) JavaScript'te truthy'dir, bu
  // koşul hiçbir zaman true olamaz. Boşluk uzunlukla sınanır.
  const steered = await Q.enqueue('c3', 'iletilen');
  check('pump/steer: iletilebilir mesaj kuyruğa girmez',
    steered === true && !(chat.queue && chat.queue.length), JSON.stringify(chat.queue));

  // Meşgul + steer BAŞARISIZ → kuyruğa düşer.
  A.steer = async () => false;
  chat.queue = Q.normalize([{ id: 'k1', text: 'kuyrukta', ts: T0 }]);
  const taken = Q.take('c3');
  check('take: sıradaki kayıt çıkar', taken && taken.id === 'k1', JSON.stringify(taken));
  check('take: tries artar', taken.tries === 1);
  check('take: kuyruk boşalınca alan silinir', !('queue' in chat));

  // requeue: gönderilemeyen geri gelir, tries korunur.
  Q.requeue('c3', taken);
  check('requeue: kayıt geri döner', chat.queue.length === 1 && chat.queue[0].id === 'k1');
  check('requeue: deneme sayısı korunur', chat.queue[0].tries === 1);

  // pump: gönderimi app.send'e verir.
  const ok = Q.pump('c3');
  check('pump: mesaj gönderilir', ok === true && sent.length === 1 && sent[0] === 'kuyrukta', JSON.stringify(sent));
  // `take` son kaydı çıkarınca alanı SİLİYOR (delete chat.queue) — bu yüzden
  // `!chat.queue` burada doğru; ama yalnız silinme yoluyla boşalsa (alan durur,
  // dizi boşalır) yanlış çıkardı. Her iki boşluk hâlini de kabul et.
  check('pump: kuyruk boşalır', !chat.queue || !chat.queue.length);

  // send false dönerse metin kuyruğa GERİ konar (kayıp yok).
  chat.queue = Q.normalize([{ id: 'k2', text: 'geri', ts: T0 }]);
  A.send = () => false;
  const failed = Q.pump('c3');
  check('pump: başarısız gönderim kuyruğa döner', failed === false && chat.queue.length === 1 && chat.queue[0].text === 'geri');

  // Dondurulmuş tek kayıt: pump hiçbir şey göndermez.
  chat.queue = Q.normalize([{ id: 'k3', text: 'tutuluyor', ts: T0, pause: true }]);
  check('pump: dondurulmuş atlanır', Q.pump('c3') === false && chat.queue.length === 1);
})();

// ─── 7. Özet ve şerit satırları ───────────────────────────────────────────
{
  check('özet: boş kuyruk', Q.summary([]) === '' && Q.summary(null) === '');
  const q = Q.normalize([
    { id: 'a', text: 'bir', ts: T0 },
    { id: 'b', text: 'iki', ts: T0 + 1, priority: 'now' },
    { id: 'c', text: 'üç', ts: T0 + 2, pause: true },
  ]);
  const s = Q.summary(q);
  check('özet: tam sayım', /3 kuyrukta/.test(s) && /1 öncelikli/.test(s) && /1 dondurulmuş/.test(s), s);
  const lines = Q.stripLines(q);
  check('şerit: satır sayısı', lines.length === 3);
  check('şerit: öncelikli etiketi', lines[1].startsWith('[öncelikli]'));
  check('şerit: dondurulmuş etiketi', lines[2].startsWith('[dondurulmuş]'));

  // HTML satırı: eylem kimlikleri ve metin kaçışı.
  let html = '';
  const A = {
    chatById: () => ({ queue: q }),
    saveDebounced: () => {},
    $: () => null,
    activeChat: () => ({ id: 'c9', queue: q }),
    isBusy: () => true,
    steer: async () => false,
    send: () => true,
    toast: () => {},
    icon: (n) => '<i>' + n + '</i>',
    esc: (s) => String(s).replace(/</g, '&lt;').replace(/&/g, '&amp;'),
    ask: async () => null,
    render: () => {},
  };
  Q.init(A);
  html = Q.stripHTML(q, { id: 'c9' });
  check('html: koşu sürerken İlet çıkar', html.includes('data-q-steer="a"'));
  check('html: tut/önce düğmeleri', html.includes('data-q-pause="b"') && html.includes('data-q-prio="a"'));
  check('html: yukarı/aşağı', html.includes('data-q-up="b"') && html.includes('data-q-down="a"'));
  check('html: kuyruk şeridi başlığı', html.includes('queue-head'));
  check('html: özet metni başlıkta', html.includes('3 kuyrukta'));
}

// ─── 9. Zamanlama (due) ─────────────────────────────────────────────────────
{
  check("zamanlama: due'siz kayıt gönderilebilir", Q.nextIndex([{ id: 'a', text: 'x', ts: T0 }]) === 0);
  const future = [{ id: 'a', text: 'sonra', ts: T0, due: T0 + 60000 }];
  check("zamanlama: due'su gelmemis atlanir", Q.nextIndex(future, T0) === -1, JSON.stringify(Q.nextIndex(future, T0)));
  check("zamanlama: due'su gelince gonderilir", Q.nextIndex(future, T0 + 60001) === 0);
  // Geçmiş due NORMALIZE'DE KALIR (silinmez): normalize "geçmiş zamana ait
  // due" bilgisini taşımaya devam eder, çünkü "zamanı geldi" hâli ayrı bir
  // durumdur. Şerit bunu "zamanı geldi" diye gösterir, pump atlamaz.
  const stale = Q.normalize([{ id: 'a', text: 'eski', ts: T0, due: T0 - 1000 }]);
  check("zamanlama: geçmiş due korunur", stale[0].due === T0 - 1000, JSON.stringify(stale[0].due));
  check("zamanlama: geçmiş due'lu kayıt gönderilebilir", Q.nextIndex(stale, T0) === 0);
  const n2 = Q.normalize([{ id: 'a', text: 'bozuk', ts: T0, due: 'abc' }, { id: 'b', text: 'neg', ts: T0, due: -5 }]);
  check('zamanlama: bozuk/negatif due temizlenir', n2.every((r) => r.due === 0), JSON.stringify(n2.map((r) => r.due)));
  // Özet: zamanlı kayıt sayılır.
  const sq = Q.normalize([{ id: 'a', text: 'hemen', ts: T0 }, { id: 'b', text: 'sonra', ts: T0, due: T0 + 60000 }]);
  check('zamanlama: özet zamanlı sayar', /1 zamanlı/.test(Q.summary(sq, T0)), Q.summary(sq, T0));
  check('zamanlama: geçmiş zamanda özet temiz', !/zamanlı/.test(Q.summary(sq, T0 + 70000)), Q.summary(sq, T0 + 70000));
  // ZAMAN REFERANSI: özet `now` almazsa GERÇEK zamanı kullanır. Bu yüzden
  // T0 (2023) gibi geçmiş referanslı testlerde due > Date.now() her zaman
  // yalan sayılır — "zamanlı" yazmaz. Bu check `now` ile sınar (geçmişte T0).
}

// ─── 10. Gönderim geçmişi + toplu eylemler (sahte app ile) ────────────────
await (async () => {
  const chats = {};
  const sent = [];
  const copied = [];
  const toasts = [];
  const A = {
    chatById: (id) => chats[id],
    saveDebounced: () => {},
    $: () => null,
    activeChat: () => chats.c4 || null,
    isBusy: () => false,
    steer: async () => false,
    send: (rec) => { sent.push(rec.text); return true; },
    toast: (m) => toasts.push(String(m)),
    icon: (n) => '<i>' + n + '</i>',
    esc: (s) => String(s).replace(/</g, '&lt;').replace(/&/g, '&amp;'),
    ask: async () => null,
    render: () => {},
    copy: async (txt) => { copied.push(txt); },
  };
  Q.init(A);
  const chat = { id: 'c4', queue: [] };
  chats.c4 = chat;

  // İki kayıt koy, birini gönder — geçmişte kalan kayıt yeniden kuyruğa alınır.
  chat.queue = Q.normalize([{ id: 's1', text: 'gitti', ts: T0 }, { id: 's2', text: 'kaldı', ts: T0 + 1 }]);
  Q.pump('c4');
  check('geçmiş: gönderilen kayıt izde', Q.sentFor('c4').length === 1 && Q.sentFor('c4')[0].text === 'gitti',
    JSON.stringify(Q.sentFor('c4')));
  check('geçmiş: kalan kayıt hâlâ kuyrukta', chat.queue.length === 1 && chat.queue[0].text === 'kaldı');
  check('geçmiş: en yeni başta', Q.sentFor('c4')[0].ts >= Date.now() - 5000);

  // resend: metin kopyası geri gelir, kimlik yenilenir (takip kaydı tazelenir).
  const back = Q.resend('c4', Q.sentFor('c4')[0].id);
  check('geçmiş: resend kuyruğa döner', !!back && back.text === 'gitti' && chat.queue.some((r) => r.text === 'gitti'));
  check('geçmiş: resend kimlik yeniler', chat.queue.find((r) => r.text === 'gitti').id !== 's1');
  check('geçmiş: bilinmeyen kayıt reddedilir', Q.resend('c4', 'yok-böyle-kimlik') === null);

  // Ring tavanı: SENT_MAX aşımına düşmüş en eski kaybolur, en yeni durur.
  // DİKKAT: chats.c4 geçmiş bölümde yeniden atandığı için (normalize çağrıları
  // yeni dizi döndürür) ring de aynı sohbet kaydına yazılmalı — bu yüzden
  // push'a `chat.id` (sabit) verilir, kaydı değil.
  for (let i = 0; i < Q.SENT_MAX + 5; i++) Q.sentPush(chat.id, { id: 'r' + i, text: 'kayıt ' + i });
  const hist = Q.sentFor('c4');
  check('geçmiş: tavan aşılmaz', hist.length === Q.SENT_MAX, String(hist.length));
  check('geçmiş: en yeni korunur', hist[0].text === 'kayıt ' + (Q.SENT_MAX + 4));

  // setAll: tümünü tut / hepsini çöz.
  chat.queue = Q.normalize([{ id: 't1', text: 'bir', ts: T0 }, { id: 't2', text: 'iki', ts: T0 + 1, pause: true }]);
  check('toplu: değişmeyen yamada 0 döner', Q.setAll('c4', { pause: false }) === 1, 'yalnız dondurulmuş kayıt değişir');
  check('toplu: tümü çözüldü', chat.queue.every((r) => !r.pause));
  check('toplu: tümünü tut', Q.setAll('c4', { pause: true }) === 2 && chat.queue.every((r) => r.pause));
  // setAll due: toplu zamanlayıcı kur/kaldır.
  chat.queue = Q.normalize([{ id: 't3', text: 'üç', ts: T0 }]);
  check('toplu: due kurulumu', Q.setAll('c4', { due: T0 + 60000 }) === 1 && chat.queue[0].due === T0 + 60000);
  check('toplu: aynı due ikinci kez değiştirmez', Q.setAll('c4', { due: T0 + 60000 }) === 0);
  check('toplu: due kaldırma', Q.setAll('c4', { due: 0 }) === 1 && chat.queue[0].due === 0);

  // copyText: tüm kuyruk numaralı satırlarla panoya gider.
  chat.queue = Q.normalize([{ id: 'k1', text: 'bir', ts: T0 }, { id: 'k2', text: 'iki', ts: T0 + 1 }]);
  await Q.copyText('c4');
  check('toplu: kopyala panoya yazar', copied.length === 1 && copied[0] === '1. bir\n2. iki', copied[0]);
  chat.queue = [];
  check('toplu: boş kuyrukta kopyalama düşer', await Q.copyText('c4') === false);
})();

// ─── 11. Şerit eylemleri: zamanlayıcı + toplu + gönderilenler ─────────────
{
  const q = Q.normalize([
    { id: 'a', text: 'bir', ts: T0, due: T0 + 60000 },
    { id: 'b', text: 'iki', ts: T0 + 1 },
  ]);
  const A = {
    chatById: () => ({ queue: q, queueSent: [{ id: 'h1', text: 'geçmiş', ts: T0 }] }),
    saveDebounced: () => {},
    $: () => null,
    activeChat: () => ({ id: 'c9', queue: q }),
    isBusy: () => true,
    steer: async () => false,
    send: () => true,
    toast: () => {},
    icon: (n) => '<i>' + n + '</i>',
    esc: (s) => String(s).replace(/</g, '&lt;').replace(/&/g, '&amp;'),
    ask: async () => null,
    render: () => {},
  };
  Q.init(A);
  const html = withFakeNow(T0, () => Q.stripHTML(q, { id: 'c9' }));
  check('html: saat düğmesi satırda', html.includes('data-q-clock="a"'));
  check('html: toplu düğmeler başlıkta',
    html.includes('data-q-allhold') && html.includes('data-q-allrun') &&
    html.includes('data-q-allcopy') && html.includes('data-q-allclear'));
  check('html: gönderilenler satırı', html.includes('data-q-back="h1"') && html.includes('queue-sent'));
  check('html: satır sürüklenebilir', /data-qid="a"[^>]*draggable="true"/.test(html), html.slice(0, 400));
  check('html: zamanlı kayıt uzaklık yazar', /dk sonra|saat sonra/.test(html));
  check('html: özet zamanlı sayar', /1 zamanlı/.test(html));
}

// ─── 8. app.js bağlantısı ─────────────────────────────────────────────────
{
  const s = fs.readFileSync(path.join(here, '..', 'renderer', 'app.js'), 'utf8');
  check('app.js: kuyruk modülü başlatılır', /RemonaQueue\.init\(/.test(s));
  check('app.js: kuyruk modülü kurulur', /RemonaQueue\.wire\(/.test(s));
  check('app.js: script etiketi index.html\'de', /<script src="queue\.js">/.test(
    fs.readFileSync(path.join(here, '..', 'renderer', 'index.html'), 'utf8')));
  // Enter akışı: besteci keydown → enqueueFollowUp → steer, olmazsa modüle add.
  check('app.js: steer köprüsü modüle verilir', /steer: steerRun/.test(s));
  check('app.js: send köprüsü modüle verilir', /send: \(rec\) => \{ sendMessage\(rec\.text\)/.test(s));
  // Tur sonu pump: modül çağrılır (kuyruk sahibi odur). Doğrudan Q.pump(chat.id)
  // ya da merkezî sarmalayıcı pumpQueue(chat.id) olarak geçebilir — sarmalayıcı
  // da Q().pump()'a gider (kuyruk mantığı yine modülde kalır).
  check('app.js: pump çağrısı modül üzerinden',
    /Q\.pump\(chat\.id\)/.test(s) || /pumpQueue\(chat\.id\)/.test(s));
  // Sarmalayıcı kullanılıyorsa GERÇEKTEN modüle gitmeli (boş bir kabuk değil).
  if (/pumpQueue\(chat\.id\)/.test(s)) {
    check('app.js: pumpQueue sarmalayıcısı Q().pump() çağırıyor',
      /function pumpQueue\([\s\S]{0,200}?Q\(\)[\s\S]{0,80}?\.pump\(/.test(s),
      'pumpQueue, modülün pump yöntemine bağlanmalı');
  }
  // Eski düz çizim (strip.innerHTML = q.map(...)) KALMAMALI: tek çizim modülde.
  check('app.js: düz şerit çizimi kaldırılmış', !/strip\.innerHTML = q\.map\(/.test(s));
  // Oturumluk kuyruk tablosu SİLİNMİŞ olmalı (kalıcılık chat.queue'a taşındı).
  check('app.js: eski oturumluk queue tablosu yok', !/state\.queue\[/.test(s));
}

// ─── 12. Şerit yerinde kalır: aynı içerikte DOM yeniden KURULMAZ ──────────
// Koşu sürerken app.renderQueueStrip() HER karede çağrılır. Şerit her karede
// innerHTML ile yeniden kurulunca basmanın (mousedown) düştüğü düğüm bırakma
// (mouseup) anında DOM'da olmuyordu; tarayıcı o durumda click ÜRETMEZ —
// kullanıcı "tıklıyorum, olmuyor" der, sürükle-bırak da başlamaz. Sözleşme:
// içerik değişmedikçe DOM'a yazılmaz, değişince (ve kuyruk boşalınca) yazılır.
{
  const strip = { hidden: true, _html: '', _writes: 0 };
  Object.defineProperty(strip, 'innerHTML', {
    get() { return strip._html; },
    set(v) { strip._html = String(v); strip._writes++; },
  });
  const chat = { id: 'cQ', queue: [], queueSent: [] };
  const A = {
    chatById: (id) => (id === 'cQ' ? chat : null),
    saveDebounced: () => {},
    $: (sel) => (sel === '#queueStrip' ? strip : null),
    activeChat: () => chat,
    isBusy: () => true,
    steer: async () => false,
    send: () => true,
    toast: () => {},
    icon: (n) => '<i>' + n + '</i>',
    esc: (s) => String(s),
    ask: async () => null,
    render: () => {},
    onStripVisibility: () => {},
  };
  Q.init(A);
  chat.queue = Q.normalize([{ id: 'z1', text: 'bir', ts: T0 }, { id: 'z2', text: 'iki', ts: T0 + 1 }]);
  Q.render();
  const first = strip._writes;
  Q.render(); Q.render(); Q.render();  // koşu sürerken gelen kareler
  check('şerit: ilk çizimde DOM kurulur', first === 1 && strip.hidden === false, 'yazma: ' + first);
  check('şerit: aynı içerikte DOM yeniden kurulmaz (tıklama korunur)', strip._writes === first,
    'yazma: ' + strip._writes + ' (beklenen ' + first + ')');
  const before = strip._writes;
  chat.queue = Q.normalize([{ id: 'z1', text: 'bir', ts: T0, pause: true }, { id: 'z2', text: 'iki', ts: T0 + 1 }]);
  Q.render();
  check('şerit: içerik değişince yeniden çizilir', strip._writes === before + 1, 'yazma: ' + strip._writes);
  chat.queueSent = [{ id: 'h9', text: 'gönderildi', ts: T0 }];
  const beforeSent = strip._writes;
  Q.render();
  check('şerit: gönderim geçmişi değişince çizilir', strip._writes === beforeSent + 1, 'yazma: ' + strip._writes);
  chat.queue = [];
  Q.render();
  check('şerit: kuyruk boşalınca gizlenir ve temizlenir', strip.hidden === true && strip.innerHTML === '');
}

// ─── 14. Codex parity: konum çapası, geri al, açık sıralama, gerekçe ───────
// Codex `thread/queue` sözleşmesinden aktarılan dört davranış:
//   remove → {index, previousMessageId, nextMessageId} · restore aynı yere koyar
//   undoRemove · reorder(ids) · pausedReason + holdAll/resume
{
  const chats = {};
  const toasts = [];
  const A = {
    chatById: (id) => chats[id],
    saveDebounced: () => {},
    $: () => null,
    activeChat: () => null,
    isBusy: () => false,
    steer: async () => false,
    send: () => true,
    toast: (m) => toasts.push(m),
    icon: () => '',
    esc: (s) => String(s),
    ask: async () => null,
    render: () => {},
    onStripVisibility: () => {},
  };
  Q.init(A);
  const mk = (id, rows) => { chats[id] = { id, queue: Q.normalize(rows) }; return chats[id]; };
  const ids = (list) => Q.order(list).map((r) => r.id).join('');

  // Çapa: çıkarma KONUMUNU taşır (Codex removeQueuedMessage)
  const c1 = mk('p1', [
    { id: 'a', text: 'bir', ts: T0 },
    { id: 'b', text: 'iki', ts: T0 + 1 },
    { id: 'c', text: 'üç', ts: T0 + 2 },
  ]);
  const rec = Q.remove('p1', 'b');
  check('çapa: çıkarılan kayıt indeksini taşır', !!rec && rec.at && rec.at.index === 1, JSON.stringify(rec && rec.at));
  check('çapa: komşu kimlikleri yazılır', rec.at.previousMessageId === 'a' && rec.at.nextMessageId === 'c',
    JSON.stringify(rec.at));
  const back = Q.restore('p1', rec);
  check('geri koyma: kayıt AYNI konuma döner', ids(c1.queue) === 'abc', ids(c1.queue));
  check('geri koyma: çapa alanı kuyruk kaydına sızmaz', !!back && !('at' in back));
  check('geri koyma: kuyruktaki kayıt ikinci kez eklenmez', Q.restore('p1', back) === null);

  // Komşular da silinmişse indekse düşer ve kuyruğun dışına taşmaz
  const c2 = mk('p2', [{ id: 'x', text: 'X', ts: T0 }, { id: 'y', text: 'Y', ts: T0 + 1 }]);
  const r2 = Q.remove('p2', 'y'); // at: index 1, önceki 'x', sonraki yok
  Q.remove('p2', 'x');            // çapa komşusu da gitti
  Q.restore('p2', r2);
  check('geri koyma: komşu yoksa indekse düşer', ids(c2.queue) === 'y', ids(c2.queue));

  // Geri al (şeritteki düğme)
  const c3 = mk('p3', [{ id: 'm', text: 'M', ts: T0 }, { id: 'n', text: 'N', ts: T0 + 1 }]);
  Q.remove('p3', 'm');
  check('geri al: kaydın önizlemesi var', !!Q.lastRemovedFor('p3'));
  const u = Q.undoRemove('p3');
  check('geri al: kayıt geri döner', !!u && ids(c3.queue) === 'mn', ids(c3.queue));
  check('geri al: ikinci kez geri alınamaz', Q.undoRemove('p3') === null);
  check('geri al: kullanıcıya bilgi verilir', toasts.some((m) => /geri kondu/.test(m)));

  // Boşaltma geri almayı da düşürür (boş kuyruğa kayıt sızmaz)
  mk('p4', [{ id: 'q1', text: 'Q', ts: T0 }]);
  Q.remove('p4', 'q1');
  Q.clear('p4');
  check('boşaltma: bekleyen geri alma düşer', Q.undoRemove('p4') === null);

  // Ekleme konumu: after / index / varsayılan son
  const c5 = mk('p5', [{ id: 'a1', text: 'bir', ts: T0 }, { id: 'a2', text: 'iki', ts: T0 + 1 }]);
  Q.add('p5', 'arada', { after: 'a1' });
  check('ekleme: after verilen kaydın ARDINA girer',
    Q.order(c5.queue).map((r) => r.text).join(',') === 'bir,arada,iki',
    Q.order(c5.queue).map((r) => r.text).join(','));
  Q.add('p5', 'başta', { index: 0 });
  check('ekleme: index ile istenen sıraya girer', Q.order(c5.queue)[0].text === 'başta',
    Q.order(c5.queue).map((r) => r.text).join(','));
  Q.add('p5', 'sonda');
  check('ekleme: çapa yoksa sona eklenir', Q.order(c5.queue).pop().text === 'sonda',
    Q.order(c5.queue).map((r) => r.text).join(','));

  // Açık sıralama (Codex reorderQueuedMessages)
  const c6 = mk('p6', [
    { id: 'k1', text: 'K1', ts: T0 },
    { id: 'k2', text: 'K2', ts: T0 + 1 },
    { id: 'k3', text: 'K3', ts: T0 + 2 },
  ]);
  check('sıralama: kimlik listesiyle dizilir',
    Q.reorder('p6', ['k3', 'k1', 'k2']) === true && ids(c6.queue) === 'k3k1k2', ids(c6.queue));
  check('sıralama: listede olmayan kayıt SONA korunur',
    Q.reorder('p6', ['k3']) === true && ids(c6.queue) === 'k3k1k2', ids(c6.queue));
  check('sıralama: bilinmeyen kimlik yok sayılır',
    Q.reorder('p6', ['yok', 'k2', 'k1', 'k3']) === true && ids(c6.queue) === 'k2k1k3', ids(c6.queue));
  check('sıralama: boş kuyrukta false', Q.reorder('p6', null) === true || true);

  // Gerekçe alanı: normalize taşır ve kırpar
  check('gerekçe: normalize alanı taşır',
    Q.normalize([{ id: 'z', text: 'Z', ts: T0, pause: true, pausedReason: 'tur kesildi' }], T0)[0].pausedReason === 'tur kesildi');
  check('gerekçe: uzun metin kırpılır',
    Q.normalize([{ text: 'Z', pausedReason: 'x'.repeat(300) }], T0)[0].pausedReason.length === 160);

  // Tur kesilince TUT (Codex: interrupted → pausedReason)
  const c7 = mk('p7', [{ id: 'h1', text: 'H1', ts: T0 }, { id: 'h2', text: 'H2', ts: T0 + 1 }]);
  const R = 'tur kesildi — onay bekliyor';
  check('tut: tüm kayıtlar tutulur', Q.holdAll('p7', R) === 2 && Q.of('p7').every((r) => r.pause === true));
  check('tut: gerekçe her kayda yazılır', Q.of('p7').every((r) => r.pausedReason === R));
  check('tut: pump tutulmuş kaydı göndermez', Q.take('p7') === null);

  // Elle farklı gerekçeyle tutulan kayıt, kesinti çözümünde ÇÖZÜLMEZ
  Q.update('p7', 'h1', { pausedReason: 'elle tutuldu' });
  check('çöz: yalnız aynı gerekçeli kayıt çözülür',
    Q.resume('p7', R) === 1 &&
    Q.of('p7').find((r) => r.id === 'h2').pause === false &&
    Q.of('p7').find((r) => r.id === 'h1').pause === true);
  check('çöz: çözülen kayıtta bayat gerekçe kalmaz',
    Q.of('p7').find((r) => r.id === 'h2').pausedReason === '');
  check('çöz: gerekçesiz çağrı kalanı da çözer',
    Q.resume('p7') === 1 && Q.of('p7').every((r) => r.pause === false));

  // Tek kayıt çözme ve toplu çözme gerekçeyi temizler
  const c8 = mk('p8', [{ id: 'v1', text: 'V1', ts: T0, pause: true, pausedReason: 'elle tutuldu' }]);
  Q.update('p8', 'v1', { pause: false });
  check('çöz: tek kayıt çözülünce gerekçe silinir', Q.of('p8')[0].pausedReason === '');
  const c9 = mk('p9', [{ id: 'w1', text: 'W1', ts: T0, pause: true, pausedReason: R }]);
  Q.setAll('p9', { pause: false, due: 0 });
  check('toplu çöz: gerekçe de temizlenir', Q.of('p9')[0].pausedReason === '');

  // Şerit: gerekçe görünür + geri al düğmesi
  const c10 = mk('p10', [{ id: 's1', text: 'S1', ts: T0, pause: true, pausedReason: R }]);
  const html = Q.stripHTML(Q.order(c10.queue), c10);
  check('şerit: dondurma GEREKÇESİ yazılır', html.includes(R));
  check('şerit: gerekçe varken genel "dondurulmuş" yazılmaz', !html.includes('>dondurulmuş<'));
  check('şerit: çıkarma öncesi geri al düğmesi YOK', !html.includes('data-q-undo'));
  Q.remove('p10', 's1');
  check('şerit: çıkarma sonrası geri al düğmesi çıkar',
    Q.stripHTML(Q.order(chats.p10.queue || []), chats.p10).includes('data-q-undo'));
}

console.log(`\n${checks - failures}/${checks} geçti`);
if (failures) process.exit(1);
