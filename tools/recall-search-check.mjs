// reMona — sohbetler arası ARAMA sözleşmesi (Electron'suz).
//
// Bu denetim, hatırlatma katmanının (renderer/recall.js) YERİNE geçen arama
// yolunu sınar. Ölçülen iddia: görev metnine 8 sohbetin soru+cevabı dökmek yerine
// yalnız bir İNDEKS konur ve içerik ancak `collab action:"search"` ile, üstelik
// eşleşen kadar geri gelir. Test üç sözleşmeyi birden kilitler:
//
//   1) TAVAN: arama çıktısı OUTPUT_CHARS'ı aşmaz ve en çok MAX_RESULTS parça
//      içerir — model istese bile "tüm sohbeti oku" yolu kapalıdır.
//   2) KAPSAM: alt ajan sohbetleri ve aktif sohbet taranmaz.
//   3) DÜRÜSTLÜK: eşleşme yoksa bu bir sonuçtur, hatadır değil — model
//      "bulamadım" ile "aranamıyor"u ayırt edebilmelidir.
//
// Ayrıca renderer/recall.js ile ORTAK KURAL ölçülür: aynı sohbet listesi için
// iki katman aynı kapsamı ve aynı Türkçe kök indirgemeyi üretmelidir. İki
// kopya ayrışırsa "hatırlattım" ile "aradım" farklı şeyi bulur.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../providers/recall-search.js');
const RR = require('../renderer/recall.js');

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log('ok    ' + name); }
  else { fail++; console.log('FAIL  ' + name + (detail ? '  — ' + detail : '')); }
};

// ── örnek veri ──────────────────────────────────────────────────────────────
const chats = [
  {
    id: 'a', title: 'SSE ayrıştırıcı hatası', projectId: 'p1', updatedAt: 300,
    messages: [
      { role: 'user', ts: 10, content: 'sse ayrıştırıcıda hata veriyor' },
      { role: 'assistant', content: 'okunan parçayı birleştirmek için tampon gerekiyor', timeline: [{ kind: 'tool', name: 'edit_file', args: { path: 'providers/sse.js' } }] },
    ],
  },
  {
    id: 'b', title: 'Renk paleti', projectId: 'p1', updatedAt: 200,
    messages: [
      { role: 'user', ts: 20, content: 'palet renklerini değiştir' },
      { role: 'assistant', content: 'css değişkenlerini güncelledim' },
    ],
  },
  {
    id: 'c', title: 'Başka proje', projectId: 'p2', updatedAt: 400,
    messages: [
      { role: 'user', ts: 30, content: 'sse ayrıştırıcı hatası' },
      { role: 'assistant', content: 'başka projedeyim' },
    ],
  },
  {
    id: 'd', title: 'Alt ajan', projectId: 'p1', sub: true, updatedAt: 500,
    messages: [
      { role: 'user', ts: 40, content: 'sse ayrıştırıcı' },
      { role: 'assistant', content: '[Alt ajan raporu] gizli' },
    ],
  },
];

const doc = (list) => ({ chats: list });

// ── 1. arama doğruluğu ──────────────────────────────────────────────────────
{
  const r = R.searchChats('sse ayrıştırıcı', { read: () => doc(chats), projectId: 'p1' });
  check('arama: ilgili sohbet bulunur', r.ok && r.count > 0 && r.results[0].chatId === 'a', 'got: ' + JSON.stringify(r.results.map((x) => x.chatId)));
  check('arama: başka proje karışmaz', !r.results.some((x) => x.chatId === 'c'), JSON.stringify(r.results.map((x) => x.chatId)));
  check('arama: alt ajan sohbeti dışarıda', !r.results.some((x) => x.chatId === 'd'), JSON.stringify(r.results.map((x) => x.chatId)));
  check('arama: ilgisiz sohbet elenir', !r.results.some((x) => x.chatId === 'b'), JSON.stringify(r.results.map((x) => x.chatId)));
}

// ── 2. TAVAN: dökümün yerine arama (asıl iddia) ─────────────────────────────
{
  const many = [];
  for (let i = 0; i < 40; i++) {
    many.push({
      id: 'x' + i, title: 'Sohbet ' + i, projectId: 'p1', updatedAt: 1000 - i,
      messages: [
        { role: 'user', ts: i, content: 'sse ayrıştırıcı sorunu ' + i },
        { role: 'assistant', content: 'çok uzun bir cevap metni '.repeat(50) },
      ],
    });
  }
  const r = R.searchChats('sse', { read: () => doc(many), projectId: 'p1' });
  check('tavan: sonuç sayısı MAX_RESULTS ile sınırlı', r.count <= R.MAX_RESULTS, 'got: ' + r.count);
  check('tavan: çıktı OUTPUT_CHARS aşmaz', r.text.length <= R.OUTPUT_CHARS, 'got: ' + r.text.length);
  // Eski davranış: 8 parça × (soru+cevap+araç). Aynı veri yığınıyla karşılaştır:
  // yeni yolun maliyeti eski dökümün çok altında olmalı.
  const dumpChars = R.MAX_RESULTS * (160 + R.SNIPPET_CHARS + 200);
  check('tavan: yeni yol eski dökümden küçük', r.text.length < dumpChars,
    'yeni: ' + r.text.length + ' · eski üst sınır: ' + dumpChars);
}

// ── 3. model tavana dayansa bile ────────────────────────────────────────────
{
  const one = [{
    id: 'a', title: 'T', projectId: 'p1',
    messages: [{ role: 'user', content: 'x' }],
  }];
  const r = R.searchChats('x', { read: () => doc(one), projectId: 'p1', limit: 9999 });
  check('tavan: model limiti yükseltemez', r.count <= R.MAX_RESULTS, 'got: ' + r.count);
}

// ── 4. aktif sohbet dışlanır (kendi geçmişi modelde zaten var) ─────────────
{
  const r = R.searchChats('sse', { read: () => doc(chats), projectId: 'p1', exclude: 'a' });
  check('kapsam: aktif sohbet taranmaz', !r.results.some((x) => x.chatId === 'a'), JSON.stringify(r.results.map((x) => x.chatId)));
}

// ── 5. DÜRÜSTLÜK: eşleşme yoksa sonuçtur, hata değil ────────────────────────
{
  // Sorgu alakasız kelimelerden kurulu: yaygın bağlaç/edatlar ("bir", "bu")
  // sıralamayı bozup HER metne takılmasın diye durakel listesine girer.
  const r = R.searchChats('bulunmayan bir konu şey', { read: () => doc(chats), projectId: 'p1' });
  check('dürüstlük: eşleşme yok sonucu döner', r.ok === true && r.count === 0, JSON.stringify({ ok: r.ok, count: r.count, hits: r.results.map((x) => x.chatId) }));
  check('dürüstlük: durakel kelime eşleşme üretmez', !R.queryTerms('bir bu ile').length, JSON.stringify(R.queryTerms('bir bu ile')));
  check('dürüstlük: boş sonuç metni açıklayıcı', /eşleşme yok/i.test(r.text), r.text);
  const empty = R.searchChats('x', { read: () => null });
  check('dürüstlük: depo yoksa hata değil', empty.ok === false && typeof empty.text === 'string' && empty.text.length > 0, JSON.stringify(empty));
}

// ── 6. Türkçe kök indirgeme (renderer ile AYNI olmalı) ───────────────────────
{
  check('kök: sorguları → sorgu (ana süreç)', R.queryTerms('sorguları').includes('sorgu'), JSON.stringify(R.queryTerms('sorguları')));
  check('kök: sorguları → sorgu (renderer ile aynı)', JSON.stringify(R.queryTerms('sorguları')) === JSON.stringify(RR.queryTerms('sorguları')),
    JSON.stringify({ main: R.queryTerms('sorguları'), renderer: RR.queryTerms('sorguları') }));
  check('kök: klasörleri → klasör', R.queryTerms('klasörleri').includes('klasor') || R.queryTerms('klasörleri').includes('klasör'),
    JSON.stringify(R.queryTerms('klasörleri')));
}

// ── 7. iki katman aynı kapsamı üretir ───────────────────────────────────────
{
  const a = R.projectScope(chats, { projectId: 'p1' }).map((c) => c.id).sort().join(',');
  const b = RR.projectScope(chats, { projectId: 'p1' }).map((c) => c.id).sort().join(',');
  check('ortak kural: aynı kapsam', a === b, 'ana: ' + a + ' · renderer: ' + b);
}

// ── 8. indeks: İÇERİK YOK (token tasarrufunun kaynağı) ───────────────────────
{
  const read = () => doc(chats);
  const idx = R.index({ projectId: 'p1', read });
  check('indeks: sohbet sayısını verir', idx.chats === 2, JSON.stringify(idx));
  check('indeks: soru sayısını verir', idx.turns === 2, JSON.stringify(idx));
  check('indeks: en yeni başlık önce', idx.recent[0] === 'SSE ayrıştırıcı hatası', JSON.stringify(idx.recent));
  check('indeks: cevap metni indeks YOK', !idx.recent.join(' ').includes('tampon'), JSON.stringify(idx.recent));
  // Ana süreçte format() ARAMA SONUÇLARINI biçimlendirir (renderer'daki
  // format() sohbet listesini biçimlendirir — ikisi farklı girdi alır).
  check('indeks: biçim boş sonuçta dürüst metin verir', /eşleşme yok/i.test(R.format([])), R.format([]));
}

// ── 9. renderer indeksi: sabit boyutlu ──────────────────────────────────────
{
  const many = [];
  for (let i = 0; i < 60; i++) {
    many.push({
      id: 'x' + i, title: 'Çok uzun bir sohbet başlığı ' + i, projectId: 'p1', updatedAt: 1000 - i,
      messages: [{ role: 'user', content: 'soru ' + i }, { role: 'assistant', content: 'cevap ' + i }],
    });
  }
  const t = RR.buildBlock(many, 'sse', { projectId: 'p1' }).text;
  check('renderer: 60 sohbette blok yine kısa', t.length < 900, 'got: ' + t.length);
  check('renderer: blok içerik DÖKMÜYOR', !t.includes('cevap '), t.slice(0, 200));
  check('renderer: arama çağrısını öğretir', t.includes('action:"search"'), t.slice(0, 200));
}

// ── 10. bozuk veri turu bozmaz ──────────────────────────────────────────────
{
  check('bozuk: chats null', Array.isArray(R.projectScope(null, { projectId: 'p' })));
  check('bozuk: mesaj yok', R.segments({ id: 'x', messages: null }).length === 0);
  check('bozuk: içerik dizisi', R.messageText({ content: [{ text: 'a' }, 'b'] }) === 'a\nb');
  check('bozuk: timeline metni', R.messageText({ content: '', timeline: [{ kind: 'text', text: 'z' }] }) === 'z');
  check('bozuk: araç args bozuk JSON', R.toolLine({ timeline: [{ kind: 'tool', name: 'bash', args: '{bozuk' }] }).startsWith('bash'));
  check('bozuk: sorgu null', R.queryTerms(null).length === 0);
  check('bozuk: format boş liste', typeof R.format([]) === 'string');
}

// ── 11. CANLI BAĞLANTI: araç şeması + modül zinciri ─────────────────────────
// Yukarıdaki kontroller saf fonksiyonları sınar. Buradaki, aracın GERÇEKTEN
// ajana sunulduğunu ölçer: şemada 'search' eylemi görünüyor mu, agent.js
// modülü arama modülünü gerçekten yüklüyor mu. Bu iki şey bozulursa araç
// sessizce kaybolur ve model "önceki sohbetlerde ara" yönergesini yerine
// getiremez.
{
  let agent = null;
  let loadErr = '';
  try {
    agent = require('../providers/agent.js');
  } catch (e) {
    loadErr = String((e && e.message) || e);
  }
  check('canlı: agent.js yükleniyor', !!agent, loadErr);
  if (agent) {
    // `collab` koordinasyon servisi AÇIK koşularda sunulur (opts.collab).
    const schemas = typeof agent.schemasForMode === 'function' ? agent.schemasForMode('full', { collab: true }) : [];
    const collabTool = schemas.find((t) => t && t.name === 'collab');
    check('canlı: collab aracı sunuluyor', !!collabTool, 'şema sayısı: ' + schemas.length);
    if (collabTool) {
      const acts = ((collabTool.parameters || {}).properties || {}).action || {};
      check('canlı: search eylemi şemada', (acts.enum || []).includes('search'), JSON.stringify(acts.enum));
      const props = collabTool.parameters.properties;
      check('canlı: query alanı şemada', !!props.query);
      check('canlı: limit alanı şemada', !!props.limit);
      check('canlı: açıklama aramayı öğretiyor', /search/i.test(collabTool.description || ''));
    }
  }
  // Gerçek depo okunabilirliği: dosya yoksa çökme, dürüst sonuç.
  R.dropCache();
  const live = R.searchChats('sse', { projectId: 'p1' });
  check('canlı: gerçek depo okunmasa da çökmez', live && typeof live.text === 'string' && live.text.length > 0, JSON.stringify(live));
  R.dropCache();
}

// ── sonuç ───────────────────────────────────────────────────────────────────
console.log('\n' + (fail ? 'FAIL' : 'PASS') + '  ' + pass + '/' + (pass + fail) + ' kontrol');
if (fail) process.exit(1);