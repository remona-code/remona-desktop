#!/usr/bin/env node
// Model önbelleği kapısı — sağlayıcı model listesi önbelleğinin TAZELİĞİ.
//
// Neden: model listesi uçtan bir kez çekilip `providers.json` içinde saklanır.
// Önbellek uca/hesaba aittir ve süresiz değildir; yanlış tazelik kararı
// kullanıcıya şöyle görünür:
//   · adres değişince ESKİ ucun model kimlikleri listede kalır → istek 4xx,
//   · hesap (anahtar) değişince liste bayat kalır → yeni modeller görünmez,
//   · önbellek hiç eskimez → katalog değişiklikleri hiç yansımaz.
//
// İddialar:
//   · yeni kayıt: liste boş + damga 0 → BAYAT sayılır,
//   · setModels: liste + `modelsFetchedAt` yazılır, diskte kalır, önbellek TAZE,
//   · TTL: `modelsFetchedAt` yaşı TTL'i aşınca bayat, altında taze,
//   · adres/API biçimi değişimi listeyi TEMİZLER (eski uç kimlikleri kalmaz),
//   · anahtar değişimi listeyi korur ama BAYAT işaretler; maske '••••' ve boş
//     anahtar tazeliği bozmaz,
//   · kullanıcı durumu (enabled:false, mset) yeniden çekmede korunur,
//   · kimlik bilgisi olmayan / kapalı sağlayıcı tazelenmez (boşuna ağ yok),
//   · duyarlılık: temizleme satırı çıkarılan bozuk kopyada iddia düşer.
//
// Kullanım: node tools/modelcache-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const storePath = path.join(appDir, 'providers', 'store.js');
const { ProviderStore, MODEL_CACHE_TTL_MS } = require(storePath);

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};
const eq = (name, got, want) => ok(Object.is(got, want), name, `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-modelcache-'));
const vault = { available: () => false };
const open = () => new ProviderStore({ dir, vault });

const created = open().create({ presetId: 'custom', name: 'Uç', baseUrl: 'https://a.example/v1', apiKey: 'k-abc-123' });
ok(created.ok, 'kayıt oluştu', JSON.stringify(created));
const id = created.provider.id;

// ── 1) yeni kayıt: boş + damgasız ──
{
  const s = open();
  const p = s.get(id);
  eq('yeni kayıt: model listesi boş', p.models.length, 0);
  eq('yeni kayıt: modelsFetchedAt sıfır', p.modelsFetchedAt, 0);
  ok(s.staleModelCache().some((x) => x.id === id), 'yeni kayıt: önbellek BAYAT sayılır (çekilmeli)');
}

// ── 2) tazeleme: liste + damga yazılır ve kalıcıdır ──
const stamped = Date.now();
{
  const s = open();
  const r = s.setModels(id, [{ id: 'm-1', name: 'Model 1' }, { id: 'm-2', name: 'Model 2' }]);
  ok(r.ok, 'setModels başarılı', JSON.stringify(r).slice(0, 120));
  const p = s.get(id);
  eq('setModels: iki model yazıldı', p.models.length, 2);
  ok(p.modelsFetchedAt >= stamped, 'setModels: modelsFetchedAt damgalandı', String(p.modelsFetchedAt));
  ok(!s.staleModelCache().some((x) => x.id === id), 'taze önbellek BAYAT değil (açılışta ağa çıkılmaz)');
  // setModels toplu yazım için geciktirir (scheduleSave): kapanışta flush edilir.
  s.flushSave();
  const reread = open().get(id);
  eq('disk: model listesi kalıcı', reread.models.map((m) => m.id).join(','), 'm-1,m-2');
  ok(reread.modelsFetchedAt > 0, 'disk: modelsFetchedAt kalıcı', String(reread.modelsFetchedAt));
}

// ── 3) TTL: damga yaşı ölçüt ──
{
  const s = open();
  const p = s.get(id);
  const young = p.modelsFetchedAt + MODEL_CACHE_TTL_MS - 60 * 1000;
  const old = p.modelsFetchedAt + MODEL_CACHE_TTL_MS + 60 * 1000;
  ok(!s.staleModelCache({ now: young }).some((x) => x.id === id), 'TTL: süre dolmadan TAZE');
  ok(s.staleModelCache({ now: old }).some((x) => x.id === id), 'TTL: süre dolunca BAYAT');
  ok(MODEL_CACHE_TTL_MS > 0 && MODEL_CACHE_TTL_MS <= 7 * 24 * 60 * 60 * 1000, 'TTL makul aralıkta', String(MODEL_CACHE_TTL_MS));
}

// ── 4) adres / API biçimi değişimi: liste TEMİZLENİR ──
{
  const s = open();
  const r = s.update(id, { baseUrl: 'https://b.example/v1' });
  ok(r.ok, 'adres güncellendi', JSON.stringify(r).slice(0, 120));
  const p = s.get(id);
  eq('adres değişimi: eski ucun modelleri SİLİNDİ', p.models.length, 0);
  eq('adres değişimi: damga sıfırlandı', p.modelsFetchedAt, 0);
  ok(s.staleModelCache().some((x) => x.id === id), 'adres değişimi: önbellek BAYAT (yeni uçtan çekilir)');
  eq('disk: temizlik kalıcı', open().get(id).models.length, 0);
}
{
  const s = open();
  s.setModels(id, [{ id: 'anth-1', name: 'Anth 1' }]);
  const r = s.update(id, { kind: 'anthropic' });
  ok(r.ok, 'API biçimi güncellendi', JSON.stringify(r).slice(0, 120));
  eq('API biçimi değişimi: liste temizlendi', s.get(id).models.length, 0);
  eq('API biçimi değişimi: damga sıfır', s.get(id).modelsFetchedAt, 0);
  s.update(id, { kind: 'openai' });
}

// ── 5) anahtar değişimi: liste KORUNUR, tazelik düşer ──
{
  const s = open();
  s.setModels(id, [{ id: 'm-1', name: 'Model 1' }]);
  const before = s.get(id).modelsFetchedAt;
  ok(before > 0, 'hazırlık: önbellek taze', String(before));
  const r = s.update(id, { apiKey: 'k-yeni-999' });
  ok(r.ok, 'anahtar güncellendi', JSON.stringify(r).slice(0, 120));
  const p = s.get(id);
  eq('anahtar değişimi: liste korunur (seçici boşalmaz)', p.models.map((m) => m.id).join(','), 'm-1');
  eq('anahtar değişimi: damga sıfırlanır (bayat)', p.modelsFetchedAt, 0);
  ok(s.staleModelCache().some((x) => x.id === id), 'anahtar değişimi: açılışta tazelenir');
}

// ── 6) maske / boş anahtar tazeliği BOZMAZ ──
{
  const s = open();
  s.setModels(id, [{ id: 'm-1', name: 'Model 1' }]);
  const before = s.get(id).modelsFetchedAt;
  s.update(id, { apiKey: '••••' });
  eq('maske anahtar: damga korunur', s.get(id).modelsFetchedAt, before);
  s.update(id, { apiKey: '' });
  eq('boş anahtar: damga korunur (anahtar değişmedi)', s.get(id).modelsFetchedAt, before);
  ok(!s.staleModelCache().some((x) => x.id === id), 'maske/boş anahtar: önbellek TAZE kalır');
}

// ── 7) kullanıcı durumu yeniden çekmede korunur ──
{
  const s = open();
  s.update(id, { modelEnabled: { id: 'm-1', enabled: false } });
  // Arayüzün gönderdiği biçim: {id, ctx, mset} (bkz. renderer/providers.js mmSave)
  s.update(id, { modelSettings: { id: 'm-1', ctx: 200000, mset: { smart: false, ctx: 200000 } } });
  s.setModels(id, [{ id: 'm-1', name: 'Model 1' }, { id: 'm-3', name: 'Model 3' }]);
  const m1 = s.get(id).models.find((m) => m.id === 'm-1');
  eq('yeniden çekme: listeden çıkarma korunur', m1.enabled, false);
  eq('yeniden çekme: elle bağlam penceresi korunur', m1.ctx, 200000);
  eq('yeniden çekme: elle ayar işareti (mset.ctx) korunur', m1.mset && m1.mset.ctx, 200000);
  ok(s.get(id).models.some((m) => m.id === 'm-3'), 'yeniden çekme: yeni model listeye girdi');
}

// ── 8) anahtarsız kayıt: boş liste yine çekilir, tohumlu liste ağa çıkmaz ──
// Anahtarsız sağlayıcıda BOŞ listenin yine çekilmesi sözleşmedir (bkz.
// tools/boot-check.mjs senaryo C: "anahtar bekliyor" + model adımı koşar).
// Liste ön ayardan tohumlandıysa kimlik yokken ağa çıkılmaz (401 gürültüsü).
{
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-modelcache-b-'));
  const s = new ProviderStore({ dir: d2, vault });
  const noKey = s.create({ presetId: 'remona-platform', name: 'Anahtarsız' });
  ok(noKey.ok, 'anahtarsız kayıt oluştu');
  ok(s.staleModelCache().some((x) => x.id === noKey.provider.id), 'anahtarsız + boş liste: yine çekilir (sözleşme)');
  const seeded = s.create({ presetId: 'remona-platform', name: 'Tohumlu' });
  ok(seeded.ok && seeded.provider.models.length > 0, 'ön ayar tohum listesi taşıdı', String(seeded.provider && seeded.provider.models.length));
  ok(!s.staleModelCache().some((x) => x.id === seeded.provider.id), 'anahtarsız + tohumlu liste: boşuna ağ yok');
  s.setModels(seeded.provider.id, [{ id: 'ugg', name: 'Ugg' }]);
  ok(!s.staleModelCache().some((x) => x.id === seeded.provider.id), 'anahtarsız + damgalı liste: TTL içinde taze');
  const withKey = s.create({ presetId: 'custom', name: 'Anahtarlı', baseUrl: 'https://d.example/v1', apiKey: 'k-777777' });
  s.update(withKey.provider.id, { enabled: false });
  ok(!s.staleModelCache().some((x) => x.id === withKey.provider.id), 'kapalı sağlayıcı: tazelenmez');
  fs.rmSync(d2, { recursive: true, force: true });
}

// ── 10) duyarlılık: temizleme satırı çıkarsa liste BAYAT kalır ──
{
  const src = fs.readFileSync(storePath, 'utf8');
  const marker = 'const endpointChanged = draft.baseUrl !== rec.baseUrl || draft.kind !== rec.kind;';
  ok(src.includes(marker), 'duyarlılık: temizleme çapası bulunur');
  if (src.includes(marker)) {
    const brokenFile = path.join(appDir, 'providers', 'store__mcbroken.js');
    fs.writeFileSync(brokenFile, src.replace(marker, 'const endpointChanged = false;').replace(
      'const keyChanged = draft.apiKey !== rec.apiKey;', 'const keyChanged = false;'));
    try {
      const Broken = require(brokenFile).ProviderStore;
      const d3 = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-modelcache-c-'));
      const b = new Broken({ dir: d3, vault });
      const c = b.create({ presetId: 'custom', name: 'B', baseUrl: 'https://a.example/v1', apiKey: 'k-abc-123' });
      b.setModels(c.provider.id, [{ id: 'eski-model', name: 'Eski' }]);
      b.update(c.provider.id, { baseUrl: 'https://baska.example/v1' });
      eq('duyarlılık: bozuk kopyada eski model listede KALIR — kapı hassas',
        b.get(c.provider.id).models.map((m) => m.id).join(','), 'eski-model');
      fs.rmSync(d3, { recursive: true, force: true });
    } finally {
      for (const k of Object.keys(require.cache)) if (k.includes('store__mcbroken')) delete require.cache[k];
      try { fs.unlinkSync(brokenFile); } catch { /* yok */ }
    }
  }
}

fs.rmSync(dir, { recursive: true, force: true });

console.log('');
console.log(fail === 0 ? `PASS (${pass}/${pass})` : `FAIL (${fail} başarısız, ${pass} geçti)`);
process.exitCode = fail === 0 ? 0 : 1;
