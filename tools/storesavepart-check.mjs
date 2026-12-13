#!/usr/bin/env node
// KISMİ KAYIT (partial) uçtan uca sınavı — izole Electron + CDP.
//
// Neden: renderer akış sırasında artık tüm depoyu değil yalnız DEĞİŞEN sohbeti
// gönderiyor (main.js store:save → `partial`). Bu yol yanlış kurulursa
// kullanıcının sohbetleri KAYBOLUR; bu yüzden gerçek uygulamada, gerçek depo
// üzerinde sınanır:
//   1) kısmi kayıt: yalnız bir sohbet gönderilir → DİĞERLERİ KORUNUR,
//   2) `partial` alanı belgeye YAZILMAZ,
//   3) kısmi kayıtta `deletedChatIds` yine uygulanır,
//   4) tam kayıt (partial yok) eskisi gibi çalışır.
//
// Kullanım: node tools/storesavepart-check.mjs
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const tmp = mkdtemp('remona-storesavepart-');
const userDataDir = path.join(tmp, 'userData');
const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const now = Date.now();
const mkChat = (id, title) => ({
  id, title, mode: 'chat', model: '', messages: [{ role: 'user', content: 'merhaba ' + id, ts: now }],
  createdAt: now, updatedAt: now,
});
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1, savedAt: now, config: { theme: 'dark' }, chats: [mkChat('cA', 'A'), mkChat('cB', 'B'), mkChat('cC', 'C')], projects: [{ id: 'p1', name: 'P1' }],
}, null, 2), 'utf8');

const port = 9411;
const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`], {
  cwd: appDir,
  env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let appLog = '';
child.stdout.on('data', (d) => { appLog += String(d); });
child.stderr.on('data', (d) => { appLog += String(d); });

let page = null;
const deadline = Date.now() + 45000;
while (Date.now() < deadline && !page) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    page = list.find((t) => t.type === 'page' && String(t.url || '').includes('index.html'));
  } catch { /* henüz yok */ }
  if (!page) await sleep(150);
}
if (!page) { console.error('CDP sayfası açılmadı'); try { child.kill(); } catch {} process.exit(1); }

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', () => rej(new Error('ws yok')), { once: true });
});
let msgId = 0;
const pending = new Map();
ws.addEventListener('message', (m) => {
  let msg; try { msg = JSON.parse(m.data); } catch { return; }
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result);
  }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++msgId;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); } }, 30000);
});
await send('Runtime.enable');
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result && r.result.value;
};

try {
  // Uygulamanın IPC yüzeyi hazır olana kadar bekle.
  let ready = null;
  for (let i = 0; i < 60 && !ready; i++) {
    ready = await ev('!!(window.remona && window.remona.storeSave && window.remona.storeLoad)').catch(() => null);
    if (!ready) await sleep(250);
  }
  ok(ready === true, 'köprü hazır (storeSave/storeLoad)');

  const base = await ev('(async () => { const d = await window.remona.storeLoad(); return { n: d.chats.length, ids: d.chats.map(c => c.id), titleB: (d.chats.find(c => c.id === "cB") || {}).title }; })()');
  ok(base && base.n === 3, 'açılışta 3 sohbet yüklendi', JSON.stringify(base));

  // 1) KISMİ KAYIT: yalnız cB gönderilir (başlığı değişmiş).
  const r1 = await ev(`(async () => {
    const d = await window.remona.storeLoad();
    const b = JSON.parse(JSON.stringify(d.chats.find(c => c.id === 'cB')));
    b.title = 'B-YENI';
    const r = await window.remona.storeSave({
      version: 1, savedAt: Date.now(), config: d.config, projects: d.projects,
      chats: [b], deletedChatIds: undefined, partial: true,
    });
    const d2 = await window.remona.storeLoad();
    return { saveOk: r && r.ok === true, n: d2.chats.length, ids: d2.chats.map(c => c.id),
             titleB: (d2.chats.find(c => c.id === 'cB') || {}).title, partialField: Object.prototype.hasOwnProperty.call(d2, 'partial') };
  })()`);
  ok(r1 && r1.saveOk === true, 'kısmi kayıt {ok:true} döndü', JSON.stringify(r1));
  ok(r1 && r1.n === 3 && r1.ids.join(',') === 'cA,cB,cC', 'gönderilmeyen sohbetler KORUNDU (veri kaybı yok)', JSON.stringify(r1));
  ok(r1 && r1.titleB === 'B-YENI', 'kısmi kayıttaki değişiklik diske yazıldı', JSON.stringify(r1));
  ok(r1 && r1.partialField === false, '`partial` alanı belgeye YAZILMADI', JSON.stringify(r1));

  // 2) KISMİ KAYIT + SİLME: cC açıkça silinir.
  const r2 = await ev(`(async () => {
    const d = await window.remona.storeLoad();
    const b = JSON.parse(JSON.stringify(d.chats.find(c => c.id === 'cB')));
    b.title = 'B-SON';
    const r = await window.remona.storeSave({
      version: 1, savedAt: Date.now(), config: d.config, projects: d.projects,
      chats: [b], deletedChatIds: ['cC'], partial: true,
    });
    const d2 = await window.remona.storeLoad();
    return { saveOk: r && r.ok === true, ids: d2.chats.map(c => c.id), titleB: (d2.chats.find(c => c.id === 'cB') || {}).title };
  })()`);
  ok(r2 && r2.saveOk === true, 'kısmi kayıt + silme {ok:true}', JSON.stringify(r2));
  ok(r2 && r2.ids.join(',') === 'cA,cB', 'kısmi kayıtta `deletedChatIds` uygulandı', JSON.stringify(r2));

  // 3) TAM KAYIT (partial alanı yok) eskisi gibi çalışmalı. Silme adımına
  // BAĞIMSIZ: gönderilen kümenin aynısı diskte de olmalı (başlık güncel).
  const r3 = await ev(`(async () => {
    const d = await window.remona.storeLoad();
    const b = JSON.parse(JSON.stringify(d.chats.find(c => c.id === 'cB')));
    b.title = 'B-TAM';
    const sent = d.chats.map(c => c.id === 'cB' ? b : c);
    const r = await window.remona.storeSave({ version: 1, savedAt: Date.now(), config: d.config, projects: d.projects, chats: sent });
    const d2 = await window.remona.storeLoad();
    return { saveOk: r && r.ok === true, ids: d2.chats.map(c => c.id), titleB: (d2.chats.find(c => c.id === 'cB') || {}).title };
  })()`);
  ok(r3 && r3.saveOk === true && r3.titleB === 'B-TAM', 'tam kayıt yolu bozulmadı', JSON.stringify(r3));

  // 4) Disk BAYT-EŞİT biçimde mi yazıldı? (dilimli yazıcı sözleşmesi)
  const disk = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8'));
  ok(disk.chats.length === 2 && disk.chats.find((c) => c.id === 'cB').title === 'B-TAM', 'diskteki store.json da doğru (dilimli yazıcı)', JSON.stringify(disk.chats.map((c) => c.title)));
} catch (e) {
  fail++;
  console.log('  FAIL  sınav hatası: ' + String((e && e.message) || e));
} finally {
  try { ws.close(); } catch {}
  try { child.kill(); } catch {}
}

console.log('\n' + (fail === 0 ? 'TAMAM' : 'HATA') + ' — ' + pass + '/' + (pass + fail) + ' iddia geçti');
if (fail) console.log('uygulama günlüğü (son 800):\n' + appLog.slice(-800));
process.exit(fail === 0 ? 0 : 1);
