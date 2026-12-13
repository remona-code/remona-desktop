#!/usr/bin/env node
// reMona — SAĞLAYICI akışı uçtan uca testi (gerçek Electron + sahte NIM).
//
// Yeni mimarinin kullanıcı yolunu doğrular:
//   A) ilk kurulum: ana sağlayıcı (reMona Platform) tohumlanır, Ayarlar
//      kendiliğinden açılmaz; sihirbaz tamamlanıp Ayarlar elle açılınca
//      tohumlu kayıt listede görünür ve katalog elle açılır — NVIDIA NIM
//      hazır ön ayar olarak listede
//   B) katalogdan NVIDIA eklenir → kart doğar; adres sahte uca çevrilir,
//      "nvapi-" anahtarı yapıştırılır ve KAYDEDİLİR → model listesi çekilir
//   C) anahtar renderer'a SIZMAZ (providersList çıktısında apiKey yok) ve
//      "Bağlan" testi model sayısını gösterir
//   C3/C4) yapıştırılan anahtar Kaydet'e basmadan da yazılır ("Modelleri çek"
//      önce formu yazar) ve panel yeniden çizildiğinde alandan silinmez
//   D) sohbet: NIM modeliyle gönderilen istek ağ geçidinden geçip sahte uca
//      Authorization: Bearer <anahtar> ile ulaşır; model adı ÇIPLAK gider
//      (p_xxx:: ön eki soyulur) ve SSE yanıtı arayüzde görünür
//   E) coder (istemci tarafı araç döngüsü): sağlayıcı /v1/agent/run sunmasa da
//      coder koşusu ÇALIŞIR — sahte uç bir read_file çağrısı ister, araç
//      gerçekten yerelde koşar (package.json okunur), sonuç modele geri gider
//      ve ikinci tur final metni arayüzde görünür; sahte uca /v1/agent/run
//      GİTMEZ (döngü istemcide)
//   F) sağlayıcı silinince model listesinden düşer
//
// Kullanım: node tools/providers-check.mjs        (bitince PASS/FAIL)
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';
import './lang-pin.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const ULTRA = 'nvidia/nemotron-3-ultra-550b-a55b';
const SUPER = 'nvidia/nemotron-3-super-120b-a12b';
const KEY = 'nvapi-testkey-1234';
const MANUAL = 'nvidia/elle-eklenen-1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });

// ───────────────────────────── sahte NVIDIA NIM ─────────────────────────────

function startMockNim() {
  const seen = { models: [], chat: [], agent: 0, coderRuns: 0, toolNames: [] };
  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const auth = req.headers.authorization || '';
      const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (url === '/v1/models') {
        seen.models.push(auth);
        if (auth !== 'Bearer ' + KEY) return json({ error: { message: 'invalid api key' } }, 401);
        return json({
          object: 'list',
          data: [
            { id: ULTRA, display_name: 'Nemotron 3 Ultra (550B)' },
            { id: SUPER, display_name: 'Nemotron 3 Super (120B)' },
          ],
        });
      }
      if (url === '/v1/chat/completions') {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch { /* yok */ }
        seen.chat.push({ auth, body });
        const msgs = Array.isArray(body.messages) ? body.messages : [];
        const hasToolResult = msgs.some((m) => m && (m.role === 'tool' || (Array.isArray(m.content) && m.content.some((b) => b && b.type === 'tool_result'))));
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        // Coder (yerel döngü): ilk turda read_file çağrısı, araç sonucu
        // döndükten sonraki turda final metin. Sohbet turunda düz metin.
        if (hasToolResult) {
          // İkinci tur (araç sonucu) da coder koşusunun turudur: iki tur = 1
          // araç çağrısı turu + 1 sonuç turu (aşağıdaki "iki tur" denetimi).
          seen.coderRuns++;
          res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'özet: yerel coder okudu' } }] }) + '\n\n');
          res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
          return res.end('data: [DONE]\n\n');
        }
        const wantsTools = Array.isArray(body.tools) && body.tools.length > 0;
        // Sohbet de artık araç taşır (uygulama arama döngüsü: web_search /
        // web_fetch her zaman açık) — coder turu, DOSYA/KABUK araçlarından
        // ayırt edilir. Aksi hâlde sohbet isteği coder sanılıp sahte bir
        // read_file çağrısıyla yanıtlanıyordu.
        const agentTools = new Set(body.tools ? body.tools.map((t) => (t && t.function && t.function.name) || '') : []);
        const isAgentRun = agentTools.has('read_file') || agentTools.has('bash') || agentTools.has('write_file');
        if (wantsTools && isAgentRun) {
          seen.coderRuns++;
          seen.toolNames = [...agentTools];
          res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"pack' } }] } }] }) + '\n\n');
          res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'age.json"}' } }] } }] }) + '\n\n');
          res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\n');
          return res.end('data: [DONE]\n\n');
        }
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'nemotron burada' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
        return res.end('data: [DONE]\n\n');
      }
      if (url === '/v1/agent/run') { seen.agent++; return json({ error: { message: 'desteklenmiyor' } }, 404); }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
}

// ───────────────────────────── Electron + CDP ─────────────────────────────

async function launch({ port }) {
  const tmp = mkdtemp('remona-providers-check-');
  const userDataDir = path.join(tmp, 'userData');
  fs.mkdirSync(path.join(userDataDir, 'remona-desktop'), { recursive: true });
  // Sağlayıcı YOK: uygulama katalog ekranını kendisi açmalı.
  fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'store.json'), JSON.stringify({
    version: 1, savedAt: Date.now(), config: { workspace: appDir, permMode: 'full' }, chats: [], projects: [],
  }, null, 2), 'utf8');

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
    } catch { /* henüz açılmadı */ }
    if (!page) await sleep(150);
  }
  if (!page) throw new Error('CDP sayfası açılmadı');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket yok')), { once: true });
  });
  let msgId = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener('message', (m) => {
    let msg;
    try { msg = JSON.parse(m.data); } catch { return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      pageErrors.push(String((d.exception && (d.exception.description || d.exception.value)) || d.text || '').slice(0, 240));
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); }
    }, 60000);
  });
  await send('Runtime.enable');

  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval hatası: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result && r.result.value;
  };
  const waitFor = async (expr, { timeout = 30000, every = 250 } = {}) => {
    const end = Date.now() + timeout;
    for (;;) {
      let v = null;
      try { v = await ev(expr); } catch { /* sayfa geçişi */ }
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(every);
    }
  };
  const close = () => {
    try { ws.close(); } catch { /* yoksay */ }
    try { child.kill(); } catch { /* yoksay */ }
  };
  return { ev, waitFor, close, appLog: () => appLog, pageErrors };
}

// Model listesi bestecinin çalıştırma menüsünde yaşar (#rcModelList): satırlar
// menü kapalıyken de DOM'dadır (kapalı alt menüler dahil), seçim satıra
// tıklamadır. Seçili model ÜST ŞERİTTE de satır taşır (aynı modele iki satır):
// sayı sayan denetimler bu yüzden tekilleştirir.
const modelIds = `[...new Set([...document.querySelectorAll('#rcModelList .rc-model[data-mid]')].map((b) => b.dataset.mid))]`;
const pickModel = (id) => `(() => { const b = document.querySelector('#rcModelList .rc-model[data-mid=${JSON.stringify(id)}]'); if (!b) return 0; b.click(); return 1; })()`;
// Besteci listesi SEÇİLİ sağlayıcının modellerini basar (ZCode düzeni).
// "Kaç model tohumlandı" sorusu bu yüzden DOM'dan değil store'dan (IPC)
// yanıtlanır; sağlayıcı değişimi de gerçek menü yolundan yapılır.
const provModels =
  "window.remona.providersList().then((r) => (r.providers || []).map((p) => ({ id: p.id, preset: p.preset, models: (p.models || []).map((m) => m.id) })))";

// ───────────────────────────── akış ─────────────────────────────

async function run() {
  const nim = await startMockNim();
  let app = null;
  try {
    app = await launch({ port: 9457 });
    const { ev, waitFor } = app;
    // Sağlayıcı menüsü gezinmeyle açılır (mouseover), seçim satıra tıklamadır;
    // seçim model listesini o sağlayıcının modellerine döndürür.
    const selectProvider = async (pid) => {
      const open = await ev(`(() => { const m = document.querySelector('#runCfgMenu'); return m && !m.hidden ? 1 : 0; })()`);
      if (!open) { await ev(`document.querySelector('#btnRunCfg').click(); 1`); await sleep(500); }
      await ev(`(() => { const h = document.querySelector('#rcProvBtn'); if (h) h.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); return 1; })()`);
      await sleep(400);
      return waitFor(`(() => {
        const r = [...document.querySelectorAll('#rcProvFly .rc-prov')].find((x) => x.dataset.pid === ${JSON.stringify(pid)});
        if (!r) return 0;
        r.click();
        return 1;
      })()`, { timeout: 8000, label: 'sağlayıcı satırı' });
    };

    // A) ilk kurulum: ana sağlayıcı (reMona Platform) tohumlanır; Ayarlar
    //    kendiliğinden açılmaz. İlk açılış sihirbazı tamamlanır, Ayarlar elle
    //    açılınca tohumlu kayıt listede görünür; katalog elle açılır.
    const autoOpen = await waitFor(`!document.querySelector('#settingsScreen').classList.contains('hidden') ? 1 : 0`, { timeout: 4000 });
    autoOpen ? bad('A: sağlayıcı varken Ayarlar kendiliğinden açıldı') : ok('A: Ayarlar kendiliğinden açılmadı (tohumlu sağlayıcı var)');
    const wizard = await waitFor(`(() => { const m = document.querySelector('#modalOnboard'); return m && !m.classList.contains('hidden') ? 1 : 0; })()`, { timeout: 15000 });
    wizard ? ok('A: ilk açılış sihirbazı göründü') : bad('A: ilk açılış sihirbazı görünmedi');
    // Asıl bağlantı reMona'dır: kimliksiz tohumlu platform "hazır" SAYILMAZ.
    // Üst çubukta rozet YOK (kaldırıldı) — durumu çevrimdışı bandı söyler.
    const banA = await waitFor(`(() => { const b = document.querySelector('#offlineBanner'); const el = document.querySelector('#offlineText'); return b && !b.hidden && el ? el.textContent.trim() : ''; })()`, { timeout: 15000 });
    banA === 'reMona hesabı bağlı değil'
      ? ok('A: çevrimdışı bandı "bağlı değil" diyor (kimliksiz platform hazır değil)', banA)
      : bad('A: çevrimdışı bandı beklenmedik', banA || '(bandı görünmüyor)');
    (await ev(`document.querySelector('#providerPill') ? 1 : 0`))
      ? bad('A: bağlantı rozeti geri gelmiş (kaldırılmıştı)')
      : ok('A: üst çubukta bağlantı rozeti YOK');
    const ctaA = await ev(`(() => { const b = document.querySelector('#saSignIn'); return b && !b.hidden ? 1 : 0; })()`);
    ctaA ? ok('A: sol altta "reMona hesabıyla giriş yap" çağrısı görünür') : bad('A: giriş çağrısı görünmedi');
    // Hesap satırı animasyon katmanı: durum noktası, chevron dönüşü ve menü
    // bölümlerinin sıralı girişi (dekoratif — prefers-reduced-motion kapatır).
    const dotA = await ev(`document.querySelectorAll('#sideAccount .sa-dot').length`);
    dotA === 1 ? ok('A: hesap satırında durum noktası var') : bad('A: durum noktası yok', String(dotA));
    const menuAnim = await ev(`(() => {
      document.querySelector('#sideAccount').click();
      const m = document.querySelector('#accountMenu');
      const secs = [...m.querySelectorAll('.am-sec')];
      const delays = secs.map((s) => getComputedStyle(s).animationDelay);
      return JSON.stringify({ open: m.hidden === false, stagger: delays, row: document.querySelector('#sideAccount').className });
    })()`);
    let ma = null;
    try { ma = JSON.parse(menuAnim); } catch { /* raporlanır */ }
    ma && ma.open ? ok('A: hesap menüsü açıldı') : bad('A: hesap menüsü açılmadı', String(menuAnim).slice(0, 160));
    // Menü GERÇEKTEN çiziliyor mu? `.menu` tabanı `top: 38px`, `.account-menu`
    // yukarı açılmak için `bottom` yazar; ikisi birlikte kalırsa yükseklik
    // containing block'tan türer ve menü 12px'lik şeride çöker (içerik
    // görünmez). Bu yüzden yükseklik İÇERİKLE karşılaştırılır.
    const menuBox = await ev(`(() => {
      const m = document.querySelector('#accountMenu');
      return JSON.stringify({ client: m.clientHeight, scroll: m.scrollHeight, kids: m.children.length });
    })()`);
    let mb = null;
    try { mb = JSON.parse(menuBox); } catch { /* raporlanır */ }
    mb && mb.client > 120 && Math.abs(mb.scroll - mb.client) <= 4
      ? ok('A: menü içeriği görünür yükseklikte çizilir', mb.client + 'px · ' + mb.kids + ' bölüm')
      : bad('A: menü çökmüş (içerik görünmez)', String(menuBox));
    ma && ma.stagger.some((d) => parseFloat(d) > 0) ? ok('A: menü bölümleri sıralı girer (stagger)', ma.stagger.join(',')) : bad('A: stagger yok', ma ? ma.stagger.join(',') : '');
    ma && /open/.test(String(ma.row)) ? ok('A: açıkken satır .open işareti taşır', String(ma.row)) : bad('A: satır .open almıyor', ma ? String(ma.row) : '');
    // Chevron dönüşü geçişli (0.18s): animasyon oturduktan sonra ölçülür —
    // hemen okumak geçişin BAŞLANGIÇ değerini (identity) verirdi.
    await sleep(320);
    const chev = await ev(`getComputedStyle(document.querySelector('#sideAccount .sa-chev')).transform`);
    /matrix\(-1/.test(String(chev)) ? ok('A: chevron açıkken 180° döner', String(chev)) : bad('A: chevron dönmüyor', String(chev));
    await ev(`document.querySelector('#sideAccount').click(); 1`);
    await ev(`document.querySelector('#obNext').click(); 1`);
    await ev(`document.querySelector('#obNext').click(); 1`);
    await ev(`document.querySelector('#obDone').click(); 1`);
    await ev(`document.querySelector('#btnSettings').click(); 1`);
    await waitFor(`document.querySelectorAll('#provSideList .ms-item[data-pid]').length === 1 ? 1 : 0`, { timeout: 10000 });
    // Platform detayında PAKET/KOTA kartı (ZCode "Today's balance" eşi):
    // aynı plan.js görünümü ayrı kutuda çizilir ve veri gelince TAZELENİR
    // (parametresiz paint() çağrısı kartı "okunuyor…"da bırakıyordu).
    const planCard = await ev(`document.querySelector('#provPlanBox') ? 1 : 0`);
    planCard ? ok('platform detayında paket/kota kartı var') : bad('paket kartı yok');
    const planSettled = await waitFor(`(() => {
      const b = document.querySelector('#provPlanBox');
      if (!b) return 0;
      const t = b.textContent || '';
      return /okunuyor/.test(t) ? 0 : (/giriş yapın|okunamadı|paket/.test(t) ? 1 : 0);
    })()`, { timeout: 15000, label: 'paket kartı oturdu' }).catch(() => 0);
    planSettled ? ok('paket kartı yükleniyor durumunda kalmıyor (gerçek durumu yazar)') : bad('paket kartı "okunuyor…"da kaldı', String(await ev(`(document.querySelector('#provPlanBox')||{}).textContent || ''`)).slice(0, 80));
    const seeded = await ev(`(document.querySelector('#provSideList .ms-item .ms-name') || {}).textContent || ''`);
    /reMona Platform/.test(seeded) ? ok('A: ilk kurulumda ana sağlayıcı tohumlandı', seeded) : bad('A: ana sağlayıcı tohumu görünmedi', String(seeded));
    // Sıra ürün kararıdır: ana sağlayıcı kendi grubunda EN ÜSTTE, noktası nötr.
    const groupMain = await ev(`(document.querySelector('#provSideList .ms-group') || {}).textContent || ''`);
    /reMona Platform/.test(groupMain) ? ok('A: liste reMona Platform grubuyla açılıyor', groupMain) : bad('A: ilk grup beklenmedik', String(groupMain));
    const dotIdle = await ev(`document.querySelectorAll('#provSideList .ms-dot.idle').length`);
    dotIdle >= 1 ? ok('A: kimliksiz kayıt nötr nokta taşıyor (yeşil "hazır" yanmaz)') : bad('A: nötr nokta yok', String(dotIdle));
    // Katalog elle açılır (Sağlayıcı ekle) + NVIDIA ön ayarı hazır.
    await ev(`document.querySelector('#btnProvAdd').click(); 1`);
    const catalogOpen = await waitFor(`document.querySelectorAll('#provDetail .ms-cat').length > 5 ? 1 : 0`, { timeout: 10000 });
    catalogOpen ? ok('A: katalog ekranı açıldı') : bad('A: katalog ekranı açılmadı');
    const catFirst = await ev(`(document.querySelector('#provDetail .ms-cat-title') || {}).textContent || ''`);
    /reMona Platform/.test(catFirst) ? ok('A: katalog reMona Platform kartıyla açılıyor', catFirst.trim()) : bad('A: katalog ilk grubu beklenmedik', String(catFirst));
    const oauthBadge = await ev(`document.querySelectorAll('#provDetail [data-preset="remona-platform"] .pv-state.oauth').length`);
    oauthBadge === 1 ? ok('A: platform kartında OAuth rozeti (katalog bayrağı taşındı)') : bad('A: OAuth rozeti yok', String(oauthBadge));
    const preset = await ev(`document.querySelectorAll('#provDetail [data-preset="nvidia"]').length`);
    preset === 1 ? ok('A: NVIDIA NIM hazır ön ayar olarak listede') : bad('A: NVIDIA ön ayarı yok');

    // B) ekle + adresi sahte uca çevir + anahtarı yapıştır + kaydet
    await ev(`document.querySelector('#provDetail [data-preset="nvidia"]').click(); 1`);
    const card = await waitFor(`document.querySelectorAll('#provSideList .ms-item[data-pid]').length === 2 ? 1 : 0`, { timeout: 8000 });
    card ? ok('B: NVIDIA sağlayıcısı eklendi (tohumlu ana sağlayıcı yanında)', String(await ev(`document.querySelectorAll('#provSideList .ms-item[data-pid]').length`)) + ' kayıt') : bad('B: sağlayıcı satırı oluşmadı');
    const pid = await ev(`(document.querySelector('#provSideList .ms-item[data-pid]')||{}).dataset ? document.querySelector('#provSideList .ms-item[data-pid]').dataset.pid : ''`);
    // Anahtarsız durumda liste BOŞ değildir: NVIDIA ön ayarı bilinen iki
    // Nemotron modelini tohumlar (seçici boş kalmasın). Ama uca HİÇ gidilmez.
    const nvPid = await ev(`window.remona.providersList().then((r) => (((r.providers || []).find((x) => x.preset === 'nvidia') || {}).id || ''))`);
    const seededAll = await ev(provModels);
    const seededNv = ((seededAll.find((p) => p.preset === 'nvidia')) || {}).models || [];
    const seededTotal = seededAll.reduce((n, p) => n + p.models.length, 0);
    (seededTotal === 5 && seededNv.length === 2 && nim.seen.models.length === 0)
      ? ok('B: anahtarsız durumda yalnız tohum modeller var (3 platform + 2 NVIDIA), uca gidilmedi')
      : bad('B: anahtarsız durum beklenmedik', JSON.stringify({ toplam: seededTotal, nvidia: seededNv, upstream: nim.seen.models.length }));

    await ev(`(() => {
      const c = document.querySelector('#provDetail');
      c.querySelector('[data-prov="baseUrl"]').value = ${JSON.stringify(nim.url + '/v1')};
      c.querySelector('[data-prov="apiKey"]').value = ${JSON.stringify(KEY)};
      return 1;
    })()`);
    await ev(`document.querySelector('#btnSettingsBack').click(); 1`);
    const fetchedIds = await (async () => {
      const end = Date.now() + 25000;
      let got = [];
      while (Date.now() < end) {
        const list = await ev(provModels).catch(() => []);
        const nv = (Array.isArray(list) ? list.find((p) => p.preset === 'nvidia') : null) || {};
        got = nv.models || [];
        if (got.includes(ULTRA) && got.includes(SUPER)) break;
        await sleep(300);
      }
      return got;
    })();
    (fetchedIds.includes(ULTRA) && fetchedIds.includes(SUPER))
      ? ok('B: kaydetme model listesini çekti (Nemotron modelleri göründü)')
      : bad('B: modeller görünmedi', JSON.stringify(fetchedIds));
    // Kaydetme sonrası tazeleme uca GİDER: isteği bekle (IPC + ağ turu birkaç
    // yüz ms sürebilir — sabit anda ölçmek yarış yaratıyordu).
    const upReq = await (async () => {
      const end = Date.now() + 15000;
      while (Date.now() < end && !nim.seen.models.length) await sleep(200);
      return nim.seen.models[0] || '';
    })();
    upReq === 'Bearer ' + KEY
      ? ok('B: model listesi isteği anahtarla gitti (main tarafında eklendi)')
      : bad('B: model listesi isteği anahtarsız', JSON.stringify(nim.seen.models));
    // Ek sağlayıcı ANAHTARLA çalışıyorsa uygulama kullanılabilir: çevrimdışı
    // bandı KALKAR (reMona girişi yoksa bile) — ek sağlayıcı adıyla anılmaz.
    const banB = await waitFor(`(() => { const b = document.querySelector('#offlineBanner'); return b && b.hidden ? 1 : 0; })()`, { timeout: 20000 });
    banB ? ok('B: ek sağlayıcı çalışınca çevrimdışı bandı kalktı') : bad('B: bant hâlâ görünür', String(await ev(`(document.querySelector('#offlineText')||{}).textContent || ''`)));

    // C) anahtar renderer'a sızmaz
    const listed_json = await ev(`window.remona.providersList().then((r) => JSON.stringify(r))`);
    !/nvapi-testkey/.test(String(listed_json || ''))
      ? ok('C: API anahtarı renderer listesinde YOK')
      : bad('C: API anahtarı renderer listesine sızdı', String(listed_json).slice(0, 200));
    // İlk kayıt artık tohumlu ana sağlayıcı (reMona Platform, anahtarsız);
    // hasKey iddiası anahtarı yapıştırılan NVIDIA kaydına bakmalı.
    const hasKey = await ev(`window.remona.providersList().then((r) => { const p = (r.providers || []).find((x) => x.preset === 'nvidia'); return !!(p && p.hasKey); })`);
    hasKey === true ? ok('C: hasKey bilgisi doğru (anahtar kayıtlı)') : bad('C: hasKey yanlış', String(hasKey));

    // C2) "Bağlan" testi model sayısını gösterir
    await ev(`document.querySelector('#btnSettings').click(); 1`);
    await waitFor(`document.querySelectorAll('#provSideList .ms-item[data-pid]').length === 2 ? 1 : 0`, { timeout: 8000 });
    // Anahtarlı kaydın noktası yeşil, anahtarsız platform nötr kalır.
    const dotsOk = await ev(`document.querySelectorAll('#provSideList .ms-dot.ok').length`);
    const dotsIdle = await ev(`document.querySelectorAll('#provSideList .ms-dot.idle').length`);
    (dotsOk >= 1 && dotsIdle >= 1)
      ? ok('C: nokta semantiği doğru (anahtarlı yeşil · kimliksiz nötr)', 'ok=' + dotsOk + ' idle=' + dotsIdle)
      : bad('C: nokta semantiği beklenmedik', 'ok=' + dotsOk + ' idle=' + dotsIdle);
    // "Bağlan" artık detay başlığındaki menüde (… → Bağlantıyı sına).
    await ev(`document.querySelector('#provDetail [data-pact="menu"]').click(); 1`);
    await ev(`document.querySelector('#provDetail [data-pact="test"]').click(); 1`);
    const tested = await waitFor(`(() => { const el = document.querySelector('#provDetail [data-prov-msg]'); return el && /model/.test(el.textContent) ? 1 : 0; })()`, { timeout: 20000 });
    tested ? ok('C: "Bağlan" testi model sayısını gösterdi', await ev(`document.querySelector('#provDetail [data-prov-msg]').textContent`)) : bad('C: test sonucu görünmedi', await ev(`(document.querySelector('#provDetail [data-prov-msg]')||{}).textContent || ''`));
    // C3) yapıştır → "Modelleri çek" (Kaydet'e BASMADAN). Form yazılmadan panel
    //     yeniden çiziliyordu: anahtar DOM'la birlikte siliniyor, istek kayıtlı
    //     (ya da boş) anahtarla gidiyordu — kullanıcının "anahtarı giriyorum,
    //     kayboluyor" dediği yol.
    const KEY2 = 'nvapi-yapistirilan-2';
    const pasteKey = (k) => `(() => {
      const el = document.querySelector('#provDetail [data-prov="apiKey"]');
      if (!el) return 0;
      el.value = ${JSON.stringify(k)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return 1;
    })()`;
    // Alanın altındaki "Modelleri çek" (menüdeki kardeşi de değil): son eşleşme.
    const clickModels = `(() => {
      const bs = document.querySelectorAll('#provDetail [data-pact="models"]');
      if (!bs.length) return 0;
      bs[bs.length - 1].click();
      return bs.length;
    })()`;
    const waitModelsAuth = async (want, before) => {
      const end = Date.now() + 15000;
      while (Date.now() < end && nim.seen.models.length <= before) await sleep(150);
      return nim.seen.models[nim.seen.models.length - 1] || '';
    };

    await ev(pasteKey(KEY2));
    const before2 = nim.seen.models.length;
    await ev(clickModels);
    const got2 = await waitModelsAuth('Bearer ' + KEY2, before2);
    got2 === 'Bearer ' + KEY2
      ? ok('C3: kaydetmeden "Modelleri çek" — yapıştırılan anahtar yazıldı ve istekte kullanıldı')
      : bad('C3: yapıştırılan anahtar istekte yok', JSON.stringify({ istek: got2, yeniIstek: nim.seen.models.length - before2 }));

    // C4) panel yeniden çizilince yazılmakta olan anahtar alanda KALIR (çizim
    //     anahtarı silerse kullanıcı yapıştırdığını kaybeder).
    const KEY3 = 'nvapi-yarim-kalan-3';
    await ev(pasteKey(KEY3));
    await ev(`(() => { window.RemonaProviders.renderSettings(); return 1; })()`);
    const kept = await ev(`(document.querySelector('#provDetail [data-prov="apiKey"]') || {}).value || ''`);
    kept === KEY3
      ? ok('C4: yeniden çizim yazılan anahtarı silmiyor (alanda kalıyor)')
      : bad('C4: anahtar çizimde silindi', JSON.stringify(kept));

    // Kayıtlı anahtarı geri yaz: aşağıdaki adımlar (sohbet) KEY bekler.
    await ev(pasteKey(KEY));
    const before3 = nim.seen.models.length;
    await ev(clickModels);
    const got3 = await waitModelsAuth('Bearer ' + KEY, before3);
    got3 === 'Bearer ' + KEY
      ? ok('C4: anahtar geri yazıldı — sonraki adımlar kayıtlı anahtarla sürüyor')
      : bad('C4: anahtar geri yazılamadı', JSON.stringify(got3));

    // C5) bölüm değiştirmek de anahtarı düşürmez: yapıştır → "Genel" → geri
    //     "Model ayarları" → "Modelleri çek" hâlâ YENİ anahtarla gider.
    const KEY5 = 'nvapi-bolum-degisimi-5';
    await ev(pasteKey(KEY5));
    await ev(`document.querySelector('#settingsScreen .set-item[data-spanel="genel"]').click(); 1`);
    await sleep(400);
    await ev(`document.querySelector('#settingsScreen .set-item[data-spanel="modeller"]').click(); 1`);
    await waitFor(`document.querySelectorAll('#provDetail [data-pact="models"]').length > 0 ? 1 : 0`, { timeout: 10000 });
    const before5 = nim.seen.models.length;
    await ev(clickModels);
    const got5 = await waitModelsAuth('Bearer ' + KEY5, before5);
    got5 === 'Bearer ' + KEY5
      ? ok('C5: bölüm değişip dönünce yapıştırılan anahtar geçerli (kaybolmuyor)')
      : bad('C5: bölüm dönüşünde anahtar kayboldu', JSON.stringify(got5));
    // Kayıtlı anahtarı geri yaz (D sohbet adımı KEY bekler).
    await ev(pasteKey(KEY));
    const before6 = nim.seen.models.length;
    await ev(clickModels);
    const got6 = await waitModelsAuth('Bearer ' + KEY, before6);
    got6 === 'Bearer ' + KEY
      ? ok('C5: kayıtlı anahtar geri yazıldı')
      : bad('C5: anahtar geri yazılamadı', JSON.stringify(got6));

    await ev(`document.querySelector('#settingsScreen').classList.add('hidden'); 1`);

    // C6) "+ Model ekle" ve satırdaki çöp düğmesi (model silme): store'a
    //     modelAdd/modelDelete yaması İPC'den geçirilir; satırlar arayüzde
    //     yerinde açılır/kapanır.
    await ev(`document.querySelector('#provDetail [data-pact="madd"]').click(); 1`);
    await ev(`(() => {
      const i = document.querySelector('#provDetail [data-add-model]');
      if (!i) return 0;
      i.value = ${JSON.stringify(MANUAL)};
      return 1;
    })()`);
    await ev(`document.querySelector('#provDetail [data-pact="maddok"]').click(); 1`);
    const addedRow = await waitFor(`document.querySelectorAll('#provDetail .ms-model [data-mdel="${MANUAL}"]').length === 1 ? 1 : 0`, { timeout: 10000, label: 'elle eklenen model satırı' });
    addedRow ? ok('C6: + Model ekle satırı ekledi (elle model)') : bad('C6: elle model satırı görünmedi', String(await ev(`(document.querySelector('#provDetail [data-prov-msg]')||{}).textContent||''`)).slice(0, 120));
    await ev(`(() => { const b = document.querySelector('#provDetail [data-mdel="${MANUAL}"]'); if (b) b.click(); return 1; })()`);
    const rowGone = await waitFor(`[...document.querySelectorAll('#provDetail [data-mdel]')].every((b) => b.dataset.mdel !== ${JSON.stringify(MANUAL)}) ? 1 : 0`, { timeout: 10000, label: 'model satırı düştü' });
    rowGone ? ok('C6: çöp düğmesi modeli listeden sildi') : bad('C6: model satırı silinmedi');

    // D) sohbet: istek ağ geçidinden sahte uca gider, model ÇIPLAK gider
    await ev(`(() => { document.querySelector('#screenSwitch [data-screen="chat"]').click(); return 1; })()`);
    await sleep(300);
    await ev(`document.querySelector('#btnNewChat').click(); 1`);
    await sleep(400);
    // Model listesi seçili sağlayıcıyı gösterir: NIM modeli için menüden
    // NVIDIA'ya geçilir (gerçek kullanıcı yolu), sonra model satırı seçilir.
    await selectProvider(nvPid);
    const nimShown = await waitFor(`(() => ${modelIds}.some((id) => id.endsWith(${JSON.stringify('::' + ULTRA)})) ? 1 : 0)()`, { timeout: 10000 });
    const nimModel = nimShown ? await ev(`(${modelIds}.find((id) => id.endsWith(${JSON.stringify('::' + ULTRA)})) || '')`) : '';
    if (!nimModel) { bad('D: NIM modeli seçilemedi', JSON.stringify(await ev(modelIds))); return; }
    await ev(pickModel(nimModel));
    await sleep(200);
    await ev(`(() => { const i = document.querySelector('#input'); i.value = 'merhaba nemotron'; document.querySelector('#btnSend').click(); return 1; })()`);
    const replied = await waitFor(`/nemotron burada/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 30000 });
    replied ? ok('D: sohbet yanıtı arayüzde göründü (ağ geçidi → sahte NIM)') : bad('D: yanıt görünmedi', String(await ev(`document.querySelector('#messages').textContent.slice(0, 200)`)));
    const chatReq = nim.seen.chat[0];
    chatReq && chatReq.auth === 'Bearer ' + KEY
      ? ok('D: sohbet isteğine anahtar eklendi')
      : bad('D: sohbet isteği anahtarsız', JSON.stringify((chatReq || {}).auth || '(istek yok)'));
    chatReq && chatReq.body && chatReq.body.model === ULTRA
      ? ok('D: model kimliği çıplak gitti (p_xxx:: soyuldu)', chatReq.body.model)
      : bad('D: model kimliği beklenmedik', String(((chatReq || {}).body || {}).model));
    chatReq && chatReq.body && Array.isArray(chatReq.body.messages) && chatReq.body.messages.some((m) => String(m.content).includes('merhaba nemotron'))
      ? ok('D: kullanıcı mesajı gövdede taşındı')
      : bad('D: mesaj gövdesi beklenmedik', JSON.stringify(((chatReq || {}).body || {}).messages || []).slice(0, 160));
    // Kabuk sözleşmesi sohbet isteğinde sistem mesajı olarak gitmeli: model
    // terminal komutunu cmd/PowerShell'e göre yazsın (providers/agent.js →
    // shellChatNote, main.js shell:info → renderer withShellNote).
    const shellMsg = ((chatReq || {}).body || {}).messages || [];
    const shellNote = shellMsg.find((m) => m && m.role === 'system' && /Shell contract \(this machine\)/.test(String(m.content)));
    shellNote && /cmd\.exe/.test(String(shellNote.content)) && /PowerShell/.test(String(shellNote.content)) && /NO terminal\/bash tool/.test(String(shellNote.content))
      ? ok('D: kabuk sözleşmesi istekte (cmd + PowerShell + yürütme yok kuralı)')
      : bad('D: kabuk sözleşmesi istekte yok', JSON.stringify(shellMsg.map((m) => [m.role, String(m.content || '').slice(0, 60)])).slice(0, 240));
    // Arama her zaman açık: yerel döngülü sağlayıcıda sohbet de uygulama arama
    // araçlarını (web_search/web_fetch) taşır — döngü ana süreçte koşar
    // (providers/agent.js → runLocalChatSearch). Aksi hâlde sohbet modunda
    // arama sessizce kaybolurdu.
    const chatTools = (((chatReq || {}).body || {}).tools) || [];
    const chatToolNames = chatTools.map((t) => (t && t.function && t.function.name) || '');
    chatToolNames.includes('web_search') && chatToolNames.includes('web_fetch')
      ? ok('D: sohbet isteği uygulama arama araçlarını taşıyor', chatToolNames.join(','))
      : bad('D: sohbet isteğinde arama araçları yok', JSON.stringify(chatToolNames));
    chatToolNames.includes('read_file') || chatToolNames.includes('bash')
      ? bad('D: sohbete dosya/kabuk aracı sızdı', JSON.stringify(chatToolNames))
      : ok('D: sohbete dosya/kabuk aracı verilmedi (yalnız araştırma araçları)');
    // Arama notu son kullanıcı turuna eklenir (yerel arama döngüsünün notu).
    const chatMsg = (((chatReq || {}).body || {}).messages) || [];
    const lastUser = [...chatMsg].reverse().find((m) => m && m.role === 'user');
    lastUser && /Uygulama araması açık/.test(String(lastUser.content))
      ? ok('D: arama notu son kullanıcı turunda')
      : bad('D: arama notu yok', JSON.stringify(shellMsg.map((m) => [m.role, String(m.content || '').slice(0, 40)])));

    // E) coder: istemci tarafı araç döngüsü (sağlayıcı /v1/agent/run sunmaz)
    await ev(`(() => { document.querySelector('#screenSwitch [data-screen="agent"]').click(); return 1; })()`);
    await sleep(300);
    await ev(`document.querySelector('#btnNewChat').click(); 1`);
    await sleep(400);
    await ev(pickModel(nimModel));
    await sleep(200);
    await ev(`(() => { const i = document.querySelector('#input'); i.value = 'package.json dosyasını oku ve özetle'; document.querySelector('#btnSend').click(); return 1; })()`);
    const coderReplied = await waitFor(`/yerel coder okudu/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 40000 });
    coderReplied
      ? ok('E: coder koşusu yerel araç döngüsüyle tamamlandı (iki tur)')
      : bad('E: coder final metni görünmedi', String(await ev(`document.querySelector('#messages').textContent.slice(0, 300)`)));
    nim.seen.coderRuns === 2
      ? ok('E: modele iki tur gitti (araç çağrısı + sonuç turu)', String(nim.seen.chat.length))
      : bad('E: tur sayısı beklenmedik', 'coderRuns=' + nim.seen.coderRuns + ' istek=' + nim.seen.chat.length);
    nim.seen.toolNames.includes('read_file') && nim.seen.toolNames.includes('bash')
      ? ok('E: araç şemaları modele sunuldu', nim.seen.toolNames.join(','))
      : bad('E: araç şemaları eksik', JSON.stringify(nim.seen.toolNames));
    // Araç satırı etiketi Türkçedir ("Okuma"); ham araç adı data-tool-name'de.
    const toolCard = await ev(`document.querySelector('#messages [data-tool-name="read_file"]') ? 1 : 0`);
    toolCard ? ok('E: araç kartı arayüzde göründü (read_file)') : bad('E: araç kartı yok', String(await ev(`document.querySelector('#messages').textContent.slice(0, 300)`)));
    const secondTurn = nim.seen.chat.filter((c) => (c.body.messages || []).some((m) => m.role === 'tool' || (Array.isArray(m.content) && m.content.some((b) => b && b.type === 'tool_result'))));
    secondTurn.length === 1
      ? ok('E: araç sonucu modele geri verildi (role=tool)')
      : bad('E: araç sonucu geri gitmedi', JSON.stringify(nim.seen.chat.map((c) => (c.body.messages || []).map((m) => m.role))).slice(0, 300));
    nim.seen.agent === 0 ? ok('E: sahte uca /v1/agent/run GİTMEDİ (döngü istemcide)') : bad('E: agent isteği gitti', String(nim.seen.agent));

    // F) sil → modeller düşer
    await ev(`document.querySelector('#btnSettings').click(); 1`);
    await waitFor(`document.querySelectorAll('#provSideList .ms-item[data-pid]').length === 2 ? 1 : 0`, { timeout: 8000 });
    // Silme de detay başlığındaki menüde (… → Sağlayıcıyı sil).
    await ev(`document.querySelector('#provDetail [data-pact="menu"]').click(); 1`);
    await ev(`document.querySelector('#provDetail [data-pact="del"]').click(); 1`);
    const gone = await waitFor(`(() => ${modelIds}.every((id) => !String(id).endsWith(${JSON.stringify('::' + ULTRA)})))()`, { timeout: 15000 });
    gone ? ok('F: sağlayıcı silinince model listesinden düştü') : bad('F: model hâlâ listede', JSON.stringify(await ev(modelIds)));
    void pid;

    app.pageErrors.length ? bad('sayfa hatası yok', app.pageErrors.slice(0, 3).join(' | ')) : ok('sayfa hatası yok');
  } catch (e) {
    bad('çalıştırma', String((e && e.message) || e));
  } finally {
    if (app) app.close();
    nim.close();
  }
}

await run();

const failed = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '  ok  ' : ' FAIL '} ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
