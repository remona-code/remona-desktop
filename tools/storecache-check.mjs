#!/usr/bin/env node
// reMona — sohbet deposu OKUMA önbelleği (providers/store-cache.js).
//
// Electron GEREKMEZ: modül saf Node'dur ve fs'i DIŞARIDAN alabilir; böylece
// "diske hiç inildi mi" sorusu sayılabilir (üretimde gerçek fs geçer). Denetlenen
// sözler:
//
//   1) Önbellek isabetinde DİSKE HİÇ İNİLMEZ (okuma sayısı artmaz) — 56 MB'lık
//      depoda bu, kayıt başına ~280 ms senkron bloklamanın kalkması demektir.
//   2) Dosya dıştan değişirse (mtime ya da boyut) önbellek KENDİNİ BIRAKIR ve
//      yeni içerik döner — bayat belge servis edilmez.
//   3) `seed` (yazım yolu) sonrası okuma diske inmez; yazılan belge döner.
//   4) Yok/bozuk dosya FİRLATMAZ, null döner; dosya düzelince okunur.
//
// Kullanım: node tools/storecache-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { createStoreCache } = require(path.join(appDir, 'providers', 'store-cache.js'));

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

// ── sahte io: okuma/stat sayılır ve mtime/boyut elle ayarlanır ──────────────
const FILE = 'C:/u/remona-desktop/store.json';
const makeIo = () => {
  const files = new Map();
  const n = { read: 0, stat: 0 };
  return {
    files, n,
    io: {
      statSync: (p) => {
        n.stat++;
        const f = files.get(p);
        if (!f) { const e = new Error('ENOENT: ' + p); e.code = 'ENOENT'; throw e; }
        return { mtimeMs: f.mtimeMs, size: Buffer.byteLength(f.content) };
      },
      readFileSync: (p) => {
        n.read++;
        const f = files.get(p);
        if (!f) { const e = new Error('ENOENT: ' + p); e.code = 'ENOENT'; throw e; }
        return f.content;
      },
    },
    put(content, mtimeMs) { files.set(FILE, { content, mtimeMs }); },
    drop() { files.delete(FILE); },
  };
};

// ── 1) isabet: diske inilmez ───────────────────────────────────────────────
{
  const t = makeIo();
  t.put('{"version":1,"chats":[{"id":"a"}]}', 1000);
  const cache = createStoreCache(FILE, t.io);
  const a1 = cache.read();
  ok(a1 && a1.chats[0].id === 'a', 'A: ilk okuma doğru belgeyi döner');
  ok(t.n.read === 1, 'A: ilk okuma diske indi', 'read=' + t.n.read);
  const a2 = cache.read();
  ok(a2 === a1, 'A: ikinci okuma AYNI nesneyi döner (yeniden ayrıştırma yok)');
  ok(t.n.read === 1, 'A: isabette disk okuması ARTMAZ', 'read=' + t.n.read);
  for (let i = 0; i < 20; i++) cache.read();
  ok(t.n.read === 1, 'A: 20 okuma daha — hâlâ tek disk okuması', 'read=' + t.n.read);
  ok(t.n.stat === 22, 'A: her çağrı yalnız 1 stat (ucuz damga denetimi)', 'stat=' + t.n.stat);
}

// ── 2) dıştan değişiklik damgayı kırar ────────────────────────────────────
{
  const t = makeIo();
  t.put('{"v":1}', 1000);
  const cache = createStoreCache(FILE, t.io);
  ok(cache.read().v === 1, 'B: başlangıç belgesi');
  // aynı boyut, yeni mtime (kaba çözünürlük senaryosu: yalnız mtime değişir)
  t.put('{"v":2}', 2000);
  ok(cache.read().v === 2, 'B: mtime değişince yeniden okunur');
  ok(t.n.read === 2, 'B: ikinci disk okuması yapıldı', 'read=' + t.n.read);
  // aynı mtime, yeni boyut (mtime'ı değişmeyen yazım senaryosu)
  t.put('{"v":333}', 2000);
  ok(cache.read().v === 333, 'B: boyut değişince de yeniden okunur');
  ok(t.n.read === 3, 'B: üçüncü disk okuması yapıldı', 'read=' + t.n.read);
}

// ── 3) seed: yazım yolundan sonra okuma bedava ────────────────────────────
{
  const t = makeIo();
  t.put('{"v":1}', 1000);
  const cache = createStoreCache(FILE, t.io);
  cache.read();
  // yazım yolunu taklit et: dosya diske indi (yeni damga) ve seed verildi
  const written = { v: 9, chats: [] };
  t.put(JSON.stringify(written), 5000);
  cache.seed(written);
  const back = cache.read();
  ok(back === written, 'C: seed edilen belge döner');
  ok(t.n.read === 1, 'C: seed sonrası okuma diske HİÇ inmez', 'read=' + t.n.read);
}

// ── 4) yok / bozuk dosya ──────────────────────────────────────────────────
{
  const t = makeIo();
  const cache = createStoreCache(FILE, t.io);
  ok(cache.read() === null, 'D: dosya yokken null (fırlatmaz)');
  ok(t.n.read === 0, 'D: dosya yokken disk okuması yapılmaz (yalnız stat)', 'read=' + t.n.read);
  t.put('{bozuk json', 1000);
  ok(cache.read() === null, 'D: bozuk JSON null döner (fırlatmaz)');
  ok(t.n.read === 1, 'D: bozuk dosya okunur', 'read=' + t.n.read);
  ok(cache.read() === null, 'D: bozuk dosyada yine null');
  ok(t.n.read === 2, 'D: bozuk hâl ÖNBELLEĞE ALINMAZ (her okuma yeniden dener)', 'read=' + t.n.read);
  t.put('{"v":7}', 1000);
  ok(cache.read().v === 7, 'D: dosya düzelince okunur (bozuk hâl kalmaz)');
  t.drop();
  ok(cache.read() === null, 'D: dosya silinince null');
  ok(cache.read() === null, 'D: silinmiş dosyada null kalır');
  ok(t.n.stat === 6, 'D: her çağrıda stat denenir (ucuz damga denetimi)', 'stat=' + t.n.stat);
}

// ── 5) yol işlevi (main.js `storeFile` deseni) ────────────────────────────
{
  const t = makeIo();
  t.put('{"v":42}', 1000);
  let calls = 0;
  const cache = createStoreCache(() => { calls++; return FILE; }, t.io);
  ok(cache.read().v === 42, 'E: yol İŞLEVİ de kabul edilir (main.js storeFile deseni)');
  ok(calls === 1, 'E: yol her okumada bir kez çözülür', 'cagri=' + calls);
}

// ── 6) gerçek dosyada uçtan uca: sonraki okuma diske inmez ────────────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-storecache-'));
  const file = path.join(dir, 'store.json');
  fs.writeFileSync(file, JSON.stringify({ v: 1, chats: [{ id: 'x' }] }), 'utf8');
  const cache = createStoreCache(file);
  ok(cache.read().chats[0].id === 'x', 'F: gerçek dosyadan okundu');
  const before = fs.statSync(file).mtimeMs;
  ok(cache.read().v === 1, 'F: gerçek dosyada ikinci okuma (isabet)');
  ok(fs.statSync(file).mtimeMs === before, 'F: okuma dosyaya DOKUNMAZ (mtime değişmez)');
  const seeded = { v: 2 };
  fs.writeFileSync(file, JSON.stringify(seeded), 'utf8');
  cache.seed(seeded);
  ok(cache.read().v === 2, 'F: seed sonrası yeni belge döner');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\ndepo önbelleği denetimi: ' + pass + ' geçti, ' + fail + ' düştü');
process.exit(fail ? 1 : 0);
