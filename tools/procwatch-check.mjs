#!/usr/bin/env node
// procwatch-check.mjs — süreç takibi (terminal izleyici) doğrulaması.
//
//   node tools/procwatch-check.mjs
//
// Neden: terminalde çalışan uygulamanın konsolunda hata olunca sohbet kendiliğinden
// uyanıp durumu değerlendirmeli. Bu betik izleyicinin SAF mantığını sabitler:
//   A) TETİKLEME: hata kalıpları yakalanır, normal çıktı uyandırmaz.
//   B) BASTIRMA: aynı hata tekrarlanınca sohbet spam olmaz (cooldown + sayaç).
//   C) ÇIKIŞ: sıfırdan farklı bitiş uyandırır, temiz bitiş uyandırmaz.
//   D) BLOK: modele giden not karakter tavanına uyar ve ham gürültü taşımaz.
// Ağ/Electron/spawn gerekmez.

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const W = require(path.join(here, '..', 'renderer', 'procwatch.js'));

let failures = 0, checks = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) { failures++; console.error('FAIL  ' + name + (detail ? '\n      ' + detail : '')); }
  else console.log('ok    ' + name);
}

// ── 1. Desen eşleşmesi: hata yakalanır, normal çıktı yakalanmaz ─────────────
{
  const c = W.compile();
  check('desen: hata yakalanır', !!W.match('Error: ECONNREFUSED 127.0.0.1:5173', c));
  check('desen: port çakışması', !!W.match('listen EADDRINUSE: address already in use :::5173', c));
  check('desen: panic', !!W.match('panic: runtime error: index out of range', c));
  check('desen: derleme hatası', !!W.match('error TS2322: Type mismatch', c));
  check('desen: normal çıktı uyandırmaz', W.match('VITE v5 ready in 312 ms\n➜ Local: http://localhost:5173/', c) === null);
  check('desen: boş çıktı', W.match('', c) === null);

  // Özette eşleşme çevresindeki bağlam olmalı (hangi komut/satır).
  const m = W.match('satir1\nError: boom happened here\nsatir3', c);
  check('desen: özet bağlam içerir', !!m && /boom happened here/.test(m.excerpt));

  // Bozuk kullanıcı deseni çökertmemeli.
  check('desen: bozuk regex atlanır', W.compile(['[unclosed', 'error:']).length === 1);
}

// ── 2. Tekrar bastırma: aynı hata sohbeti spam yapmaz ───────────────────────
{
  const w = W.createWatch({ id: 'w1', chatId: 'c1', command: 'npm run dev', patterns: ['\\bboom\\b'] });
  const t0 = 1000000;

  // İlk hata → olay üretilir.
  const a = W.feed(w, 'boom bir kez', t0);
  check('bastırma: ilk hata uyandırır', a.length === 1 && a[0].kind === 'p1', JSON.stringify(a.map((e) => e.kind)));

  // Aynı çıktı TEKRAR tarandığında (yoklama) yeni olay olmamalı: tail'e giren
  // eski metin yeniden eşleşmemeli.
  const b = W.feed(w, 'boom bir kez', t0 + 1000);
  check('bastırma: aynı çıktı tekrar tetiklemez', b.length === 0);

  // Yeni ama aynı hata: cooldown içindeyse susulur.
  const c1 = W.feed(w, 'boom yine', t0 + 2000);
  check('bastırma: cooldown içinde susar', c1.length === 0);

  // Cooldown bittikten SONRA aynı desen, sayaç tavanına ulaşana kadar uyandırır.
  const later = t0 + W.DEFAULT_COOLDOWN_MS + 1000;
  const d1 = W.feed(w, 'boom 3', later);
  const d2 = W.feed(w, 'boom 4', later + W.DEFAULT_COOLDOWN_MS + 1000);
  const d3 = W.feed(w, 'boom 5', later + 2 * W.DEFAULT_COOLDOWN_MS + 1000);
  check('bastırma: tekrarlar sınırlı', d1.length === 1 && d2.length === 1 && d3.length === 0,
    'got: ' + [d1.length, d2.length, d3.length].join(','));
  check('bastırma: tekrar sayacı raporlanır', d1[0] && d1[0].repeat === 2, 'got: ' + (d1[0] && d1[0].repeat));

  // Farklı hata deseni kendi sayacını tutar (bir hata diğerini susturmaz).
  const w2 = W.createWatch({ id: 'w2', chatId: 'c1', command: 'x', patterns: ['\\bboom\\b', '\\bkapıt\\b'] });
  const e1 = W.feed(w2, 'boom', 1000);
  const e2 = W.feed(w2, 'kapıt', 2000 + W.DEFAULT_COOLDOWN_MS);
  check('bastırma: farklı desenler ayrı', e1.length === 1 && e2.length === 1);
}

// ── 3. Çıkış: hatalı bitiş uyandırır, temiz bitiş uyandırmaz ────────────────
{
  const w = W.createWatch({ id: 'w3', chatId: 'c1', command: 'npm test' });
  check('çıkış: sıfır kod sessiz', W.onExit(w, 0, null, 1000).length === 0);
  check('çıkış: temiz bitiş kayıt altında', !!w.exitInfo);

  const w2 = W.createWatch({ id: 'w4', chatId: 'c1', command: 'npm test' });
  const ex = W.onExit(w2, 1, null, 1000);
  check('çıkış: hata kodu uyandırır', ex.length === 1 && ex[0].kind === 'process-exit');
  check('çıkış: sinyal uyandırır', W.onExit(W.createWatch({ id: 'w5', chatId: 'c', command: 'x' }), null, 'SIGSEGV', 1).length === 1);
  check('çıkış: yalnız bir kez', W.onExit(w2, 1, null, 2000).length === 0);
}

// ── 4. Olay kuyruğu ve model bloğu ───────────────────────────────────────────
{
  const w = W.createWatch({ id: 'w6', chatId: 'c1', command: 'npm run dev', patterns: ['kırmızı'] });
  W.feed(w, 'burada kırmızı hata var', 1000);
  W.feed(w, 'devam: kırmızı hata 2', 1000 + W.DEFAULT_COOLDOWN_MS + 1);
  const ev = W.takeEvents(w);
  check('kuyruk: olaylar toplanır', ev.length === 2, 'got: ' + ev.length);
  check('kuyruk: bir kez alınır', W.takeEvents(w).length === 0);

  const block = W.formatBlock(ev);
  check('blok: başlıkla başlar', block.startsWith('['));
  check('blok: olay metni geçer', /kırmızı/.test(block));
  check('blok: komut etiketi geçer', /npm run dev/.test(block));
  check('blok: boş listede boş', W.formatBlock([]) === '');

  // Çok uzun özet kırpılır (modele sınırsız metin gitmez).
  const long = [{ ts: Date.now(), label: 'x', excerpt: 'y'.repeat(W.SNIPPET_CHARS * 3), repeat: 1 }];
  check('blok: uzun özet kırpılır', W.formatBlock(long).length < W.SNIPPET_CHARS * 4);
}

// ── 5. Kuyruk tavanı ve bozuk veri ──────────────────────────────────────────
{
  const w = W.createWatch({ id: 'w7', chatId: 'c1', command: 'x', patterns: ['\\bhata\\b'] });
  let t = 0;
  for (let i = 0; i < W.MAX_QUEUE + 20; i++) {
    t += W.DEFAULT_COOLDOWN_MS + 1;
    W.feed(w, 'hata ' + i, t);
  }
  check('kuyruk: tavan aşılmaz', w.queue.length <= W.MAX_QUEUE, 'got: ' + w.queue.length);

  check('bozuk: null izleyici', W.feed(null, 'x', 1).length === 0);
  check('bozuk: null olay listesi', W.formatBlock(null) === '');
  check('bozuk: desen listesi temizlenir', W.sanitizePatterns(['ok', '[bozuk', null, 5]).length === 1);
  check('bozuk: null komut', W.createWatch({}).label === 'terminal');
}

console.log(`\n${checks - failures}/${checks} kontrol geçti`);
if (failures) { console.error(failures + ' kontrol BAŞARISIZ'); process.exit(1); }
console.log('procwatch-check: TAMAM');
