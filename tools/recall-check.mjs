#!/usr/bin/env node
// recall-check.mjs — proje sohbetleri arası hatırlama doğrulaması.
//
//   node tools/recall-check.mjs
//
// Neden: model yalnız AÇIK sohbetin geçmişini görür; "dün bu hatayı çözdüm mü?"
// sorusunun cevabı aynı projedeki başka sohbetlerde yaşar. Bu betik iki şeyi
// sabitler:
//   A) KAPSAM: yalnız aynı proje (ya da aynı çalışma alanı) içindeki sohbetler
//      taranır — başka projeye karışma olmaz.
//   B) SIRA: sorguyla ilgili konuşma öne çıkar; turda çalışılan araç yolları
//      soru metnine göre daha güçlü bir sinyal olarak sayılır.
// Ayrıca biçimlendirilen bloğun karakter tavanına uyduğu doğrulanır (modele
// sınırsız geçmiş gönderilmez). Ağ/Electron gerekmez.

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const R = require(path.join(here, '..', 'renderer', 'recall.js'));

let failures = 0, checks = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) { failures++; console.error('FAIL  ' + name + (detail ? '\n      ' + detail : '')); }
  else console.log('ok    ' + name);
}

function msg(role, text, extra = {}) {
  return { role, content: text, ts: Date.now(), timeline: role === 'assistant' ? [{ kind: 'text', text }] : [], ...extra };
}
function toolTurn(name, args, text = '') {
  return {
    role: 'assistant', content: text, ts: Date.now(),
    timeline: [
      ...(text ? [{ kind: 'text', text }] : []),
      { kind: 'tool', name, args: JSON.stringify(args), status: 'ok', output: 'ok' },
    ],
  };
}

// ── 1. Kapsam: proje ve çalışma alanı ────────────────────────────────────────
{
  const chats = [
    { id: 'a', projectId: 'p1', title: 'Auth hatası', messages: [msg('user', 'login 500 veriyor'), msg('assistant', 'süreç güncellendi')] },
    { id: 'b', projectId: 'p1', title: 'Veritabanı', messages: [msg('user', 'şema taşıma'), msg('assistant', 'taşındı')] },
    { id: 'c', projectId: 'p2', title: 'Başka proje', messages: [msg('user', 'login 500 de burada'), msg('assistant', 'burada da vardı')] },
    { id: 'd', sub: { parentId: 'a' }, projectId: 'p1', title: 'alt ajan', messages: [msg('user', 'login yardımcı alt ajan'), msg('assistant', 'yardım')] },
  ];

  check('kapsam: aynı proje', R.projectScope(chats, { projectId: 'p1' }).map((c) => c.id).join(',') === 'a,b',
    'got: ' + R.projectScope(chats, { projectId: 'p1' }).map((c) => c.id).join(','));
  check('kapsam: alt ajanlar dışarıda',
    !R.projectScope(chats, { projectId: 'p1' }).some((c) => c.id === 'd'));
  check('kapsam: çalışma alanı eşleşmesi', R.projectScope(
    [{ id: 'x', workspace: 'C:\\Proj\\app\\', messages: [] }, { id: 'y', workspace: 'c:/proj/app', messages: [] }, { id: 'z', workspace: 'C:\\Proj\\başka', messages: [] }],
    { workspace: 'C:\\proj\\app' }).map((c) => c.id).join(',') === 'x,y');
  check('kapsam: kriter yoksa tüm sohbetler', R.projectScope(chats, {}).length === 3);
  // Aktif sohbet dışlanır: kendi geçmişi modele zaten gider, göreve ikinci kez
  // kopyalanmaz (girseydi tur ortasında not değişir, yeniden deneme kararsız kalırdı).
  check('kapsam: aktif sohbet dışlanır', R.projectScope(chats, { projectId: 'p1', exclude: 'a' }).map((c) => c.id).join(',') === 'b');
  check('kapsam: dışlama kimliksiz sohbetleri etkilemez', R.projectScope(chats, { projectId: 'p1', exclude: 'yok' }).length === 2);
}

// ── 2. Arama: ilgili konuşma öne çıkar ───────────────────────────────────────
{
  const chats = [
    {
      id: 'a', projectId: 'p1', title: 'Ödeme akışı', updatedAt: 300,
      messages: [
        msg('user', 'stripe test modunda kart reddediliyor'),
        toolTurn('edit_file', { path: 'src/pay/stripe.js' }, 'stripe.js içindeki retry sayısını 3 yaptım'),
        msg('user', 'peki iade ne olacak'),
        msg('assistant', 'iade akışı da eklendi'),
      ],
    },
    {
      id: 'b', projectId: 'p1', title: 'README düzenleme', updatedAt: 200,
      messages: [msg('user', 'readme güncelle'), msg('assistant', 'güncellendi')],
    },
  ];

  const r1 = R.search(chats, 'stripe kart reddi', { projectId: 'p1' });
  check('arama: ilgili sohbet birinci', r1.length > 0 && r1[0].chatId === 'a',
    'got: ' + JSON.stringify(r1.map((x) => x.chatId)));
  check('arama: ilgisiz sohbet elendi', !r1.some((x) => x.chatId === 'b'));

  // Araç yolu güçlü sinyal: kullanıcı "stripe.js" diye sorduğunda cevap metninde
  // geçmese bile o tur öne çıkmalı.
  const r2 = R.search(chats, 'stripe.js', { projectId: 'p1' });
  check('arama: araç yolu eşleşmesi', r2.length > 0 && r2[0].chatId === 'a');

  // Türkçe ek: "sorguları" → "sorgu".
  check('biçim: Türkçe kök indirgeme', R.queryTerms('sorguları').includes('sorgu'),
    'got: ' + R.queryTerms('sorguları').join(','));

  // Sorgu boşken en yeniler.
  const r3 = R.search(chats, '', { projectId: 'p1' });
  check('arama: sorgu boşken kronolojik', r3.length >= 2 && r3[0].updatedAt >= r3[1].updatedAt);
}

// ── 3. Blok biçimi: görev metni İÇERİK DÖKMEDİĞİ için ────────────────────────
// Ölçülen tasarruf: eskiden 60 sohbetin soru+cevabı görev metnine konuyordu.
// Şimdi blok yalnız BAŞLIK İNDEKSİ verir ve arama çağrısını öğretir; içerik
// ancak `collab action:"search"` ile, eşleşen kadar gelir.
{
  const chats = [];
  for (let i = 0; i < 60; i++) {
    chats.push({
      id: 'c' + i, projectId: 'p1', title: 'Konu ' + i, updatedAt: i,
      messages: [msg('user', 'derleme hatası ' + i + ' ' + 'x'.repeat(400)), msg('assistant', 'çözüm ' + 'y'.repeat(400))],
    });
  }
  const { rows, text } = R.buildBlock(chats, 'derleme hatası', { projectId: 'p1' });
  check('blok: başlık sayısı sınırlı', rows.length <= R.MAX_TITLES, 'got: ' + rows.length);
  check('blok: 60 sohbette bile kısa (içerik dökülmez)', text.length < 900, 'got: ' + text.length);
  check('blok: başlıkla başlar', text.startsWith('['));
  check('blok: her satırda başlık var', rows.every((r) => r.title));
  // ASIL İDDA: görev metnine cevap/mesaj metni SIZMAZ.
  check('blok: cevap metni sızmaz', !text.includes('çözüm yyyy'), text.slice(0, 200));
  check('blok: arama çağrısını öğretir', text.includes('action:"search"'), text.slice(0, 200));

  // Kapsam dışında sohbet yokken blok boş string döner (modele boş metin gitmez).
  check('blok: eşleşme yoksa boş', R.buildBlock([], 'x', {}).text === '');

  // hint: tek sohbette hint yok (gürültü), çok sohbette var.
  check('hint: tek sohbet → yok', R.hint(chats.slice(0, 1), { projectId: 'p1' }) === '');
  check('hint: çok sohbet → var', R.hint(chats, { projectId: 'p1' }).includes('önceki sohbet'));
}

// ── 4. İç (sentetik) mesajlar hatırlatmaya GİRMEZ ────────────────────────────
// Alt ajan raporu zarfı, tüketilmiş ayna kopyası ve gizli rapor mesajları
// başka sohbetlerin görevine sızarsa model onları kendi görevi sanar (alt ajan
// zarfları yanlış işlenir: canlı uçtan uca testte tüm senaryolar sapıyordu).
{
  const chats = [{
    id: 'a', projectId: 'p1', title: 'Alt ajanlı iş', updatedAt: 10,
    messages: [
      msg('user', 'projeyi incele'),
      msg('assistant', 'böldüm'),
      msg('user', '[Alt ajan raporu] gizli sentez', { meta: { subResults: true, subReport: true } }),
      msg('assistant', 'nihai özet'),
      msg('user', '[Araç sonuçları] tüketilmiş kopya', { meta: { consumed: true } }),
      msg('assistant', 'tamam'),
    ],
  }];
  const { text } = R.buildBlock(chats, '', { projectId: 'p1' });
  check('iç mesaj: alt ajan raporu bloğa girmez', !text.includes('[Alt ajan raporu]'), 'got: ' + text.slice(0, 120));
  check('iç mesaj: tüketilmiş kopya bloğa girmez', !text.includes('[Araç sonuçları]'));
  const scoped = R.segments(chats[0]);
  // Görev metnine artık içerik konmadığı için asıl sızma yolu ARAMA'dır:
  // arama katmanı da aynı iç mesajları dışlamak zorunda (bkz.
  // tools/recall-search-check.mjs ve providers/recall-search.js).
  check('iç mesaj: segments dışlar', scoped.length === 1 && scoped[0].q === 'projeyi incele',
    'got: ' + JSON.stringify(scoped.map((r) => r.q)));
}

// ── 5. Bozuk / eksik veri çökmemeli ──────────────────────────────────────────
{
  check('bozuk: chats null', Array.isArray(R.projectScope(null, { projectId: 'p' })));
  check('bozuk: mesaj yok', R.segments({ id: 'x', messages: null }).length === 0);
  check('bozuk: içerik dizisi', R.messageText({ content: [{ text: 'a' }, 'b'] }) === 'a\nb');
  check('bozuk: timeline metni (content boş)', R.messageText({ content: '', timeline: [{ kind: 'text', text: 'z' }] }) === 'z');
  check('bozuk: araç args bozuk JSON', R.toolLine({ timeline: [{ kind: 'tool', name: 'bash', args: '{bozuk' }] }).startsWith('bash'));
  check('bozuk: sorgu null', R.queryTerms(null).length === 0);
}

console.log(`\n${checks - failures}/${checks} kontrol geçti`);
if (failures) { console.error(failures + ' kontrol BAŞARISIZ'); process.exit(1); }
console.log('recall-check: TAMAM');
