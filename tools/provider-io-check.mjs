#!/usr/bin/env node
// Sağlayıcı paketi dışa/içe aktarım testi (saf; Electron'suz).
//
// providers/store.js'in exportBundle/importRecords semantiğini doğrular:
// paket anahtarları taşır, içe aktarım aynı (ön ayar+adres+ad) kaydı atlar,
// kimlik çakışmasında yeni kimlik atanır, bozuk/adressiz kayıt düşer.
//
// Kullanım: node tools/provider-io-check.mjs   (bitince çıktı: PASS/FAIL)
'use strict';

import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra: cond ? extra : extra });

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-prov-io-'));
  return new ProviderStore({ dir, log: () => {} });
}

// ───────────────────────────── kurulum ─────────────────────────────

const src = tmpStore();
const r1 = src.create({ presetId: 'custom', name: 'Uç 1', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test-1' });
const r2 = src.create({ presetId: 'custom-messages', name: 'Uç 2', baseUrl: 'https://api2.example.com/v1', apiKey: 'msg-test' });
check('kurulum: iki kayıt oluştu', r1.ok && r2.ok);

// ───────────────────────────── dışa aktarım ─────────────────────────────

const bundle = src.exportBundle();
check('paket: biçim alanları', bundle.app === 'remona-desktop' && bundle.version === 1 && typeof bundle.savedAt === 'number');
check('paket: kayıt sayısı', bundle.providers.length === 2, `${bundle.providers.length}`);
check('paket: anahtarlar DAHİL', bundle.providers.every((p) => typeof p.apiKey === 'string' && p.apiKey.length > 0));
check('paket: model listesi taşınır', Array.isArray(bundle.providers[0].models));

// ───────────────────────────── içe aktarım: boş depoya ────────────────────────

const dst = tmpStore();
const imp1 = dst.importRecords(bundle);
check('boş depo: hepsi eklendi', imp1.added === 2 && imp1.skipped === 0, JSON.stringify(imp1));
check('boş depo: kimlikler korunur', dst.listRaw().every((p) => bundle.providers.some((b) => b.id === p.id)));
const imported = dst.listRaw().find((p) => p.id === r1.provider.id);
check('boş depo: anahtarlar geri geldi', imported?.apiKey === 'sk-test-1');
check('boş depo: diskte kalıcı', new ProviderStore({ dir: path.dirname(dst.file) }).listRaw().length === 2);

// ───────────────────────────── içe aktarım: çift kayıt ────────────────────────

const imp2 = dst.importRecords(bundle);
check('aynı paket ikinci kez: ekleme yok', imp2.added === 0 && imp2.skipped === 2, JSON.stringify(imp2));
check('aynı paket ikinci kez: kayıt sayısı sabit', dst.listRaw().length === 2);

// ───────────────────────────── içe aktarım: çakışma/bozuk kayıt ────────────────

const mixed = {
  app: 'remona-desktop', version: 1, savedAt: Date.now(),
  providers: [
    // aynı kimlik, farklı ad+adres → yeni kimlikle eklenir
    { ...bundle.providers[0], name: 'Uç yedek hesap', baseUrl: 'https://eu.api.example.com/v1' },
    // bilinmeyen ön ayar → atlanır
    { id: 'p_xxxxxxxxxx', preset: 'yok-boyle', name: 'kırık', baseUrl: 'https://x.example/v1', apiKey: 'k' },
    // custom + adres yok → atlanır
    { id: 'p_yyyyyyyyyy', preset: 'custom', name: 'adres boş', baseUrl: '' },
    // anahtarsız local sunucu → eklenir
    { preset: 'local', name: 'Yerel sunucu', baseUrl: 'http://127.0.0.1:11434/v1' },
  ],
};
const imp3 = dst.importRecords(mixed);
check('karışık paket: 2 eklendi', imp3.added === 2, JSON.stringify(imp3));
check('karışık paket: 2 atlandı', imp3.skipped === 2, JSON.stringify(imp3));
const records = dst.listRaw();
const backup = records.find((p) => p.baseUrl === mixed.providers[0].baseUrl);
const local = records.find((p) => p.preset === 'local');
check("karışık paket: farklı adres host'u adda görünür kılar",
  backup?.name.includes('eu.api.example.com'));
check('karışık paket: kimlik çakışması yeniden atanır',
  !!backup && backup.id !== bundle.providers[0].id);
check('karışık paket: varsayılan yerel adres anahtarsız taşınır',
  local?.baseUrl === mixed.providers[3].baseUrl && !local.apiKey);
check('karışık paket: toplam kayıt', dst.listRaw().length === 4, `${dst.listRaw().length}`);

// ───────────────────────────── bozuk girdiler ─────────────────────────────

check('dizi doğrudan kabul edilir', tmpStore().importRecords(bundle.providers).added === 2);
check('boş nesne: ekleme yok', tmpStore().importRecords({}).added === 0);
check('null: patlamaz', tmpStore().importRecords(null).added === 0);
check('çöp satırlar atlanır', tmpStore().importRecords([null, 'x', 42, bundle.providers[1]]).added === 1);

// ───────────────────────────── model meta ctx ─────────────────────────────

{
  const s = tmpStore();
  s.importRecords([bundle.providers[0]]); // sağlayıcıyı önce kur: setModels id ister
  s.setModels(bundle.providers[0].id, [
    { id: 'm-1', name: 'Model 1', ctx: 131072 },
    { id: 'm-2', name: 'Model 2', ctx: 999 },   // tavan altı: korunmaz
    { id: 'm-3', name: 'Model 3' },              // ctx yok
  ]);
  const pub = s.list().find((p) => p.id === bundle.providers[0].id);
  const m1 = pub.models.find((m) => m.id === 'm-1');
  const m2 = pub.models.find((m) => m.id === 'm-2');
  check('meta: vendor ctx korunur', m1.ctx === 131072, JSON.stringify(m1));
  check('meta: makulsuz ctx düşer', m2.ctx === undefined);
  check('meta: ctxsiz model sorunsuz', pub.models.length === 3);
}

// ───────────────────────────── sonuç ─────────────────────────────

const failed = results.filter((r) => !r.pass);
for (const r of results) {
  console.log((r.pass ? '  ✓ ' : '  ✗ ') + r.name + (r.extra ? '  [' + r.extra + ']' : ''));
}
console.log(failed.length ? `FAIL ${failed.length}/${results.length}` : `PASS ${results.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
