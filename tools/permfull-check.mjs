#!/usr/bin/env node
// Tam erişim onay kapısı regresyon testi (yerel Electron + CDP).
//
// Senaryo: izin modu "Otomatik düzenle" (build) olan bir coder sohbetinde
// Full access'e yükseltmeyi dene. Beklenen:
//   - modu yükselten her yol (izin menüsü, ayarlar seçicisi, plan onay kartı)
//     uyarı diyaloğunu açar; ONAY olmadan mod DEĞİŞMEZ (İptal/Esc eski modda
//     bırakır, dış tık da reddeder),
//   - "Onayla" modu yükseltir ve ayarı kalıcılaştırır (store.json),
//   - modu DÜŞÜRMEK (full → ask) soru sormaz.
//
// Kullanım: node tools/permfull-check.mjs        (bitince çıktı: PASS/FAIL)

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });

const PROVIDER_ID = 'p_permfull';
const CHAT_ID = 'chatPerm';

// ───────────────────────────── sahte sağlayıcı ucu ─────────────────────────
//
// Plan onayı sonrası koşu gerçekten başlar (approvePlan → runTurnWithRetry):
// uç, tek parçalı kısa bir yanıt döner ki koşu temiz bitsin.

function startMockUpstream() {
  const seen = { chats: 0 };
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const json = (obj) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    if (url === '/v1/models' || url === '/models') {
      return json({ object: 'list', data: [{ id: 'glm-test', display_name: 'Test GLM' }] });
    }
    if (url === '/v1/chat/completions' && req.method === 'POST') {
      seen.chats++;
      req.resume();
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'plan uygulandı' } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

// ───────────────────────────── Electron + CDP ─────────────────────────────

function seedStore(userDataDir, config, upUrl) {
  const dir = path.join(userDataDir, 'remona-desktop');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({
    version: 1,
    savedAt: now,
    config,
    chats: [{
      id: CHAT_ID,
      title: 'Tam erişim sınavı',
      mode: 'agent',
      model: PROVIDER_ID + '::glm-test',
      workspace: config.workspace,
      permMode: 'build',
      effort: '',
      messages: [
        { role: 'user', content: 'küçük bir görev yap', ts: now - 60000 },
        // Son asistan turu PLAN modunda bitmiş: plan onay kartı (Full access
        // düğmesiyle) bu mesajdan doğar.
        {
          role: 'assistant', content: '1) Dosyaları oku\n2) Özeti yaz', ts: now - 50000,
          meta: { doneAt: now - 50000, agent: { mode: 'plan' } },
        },
      ],
      createdAt: now - 120000,
      updatedAt: now,
    }],
    projects: [],
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'providers.json'), JSON.stringify({
    version: 1,
    savedAt: now,
    providers: [{
      id: PROVIDER_ID, preset: 'custom', name: 'Test uç',
      baseUrl: upUrl + '/v1', kind: 'openai', auth: 'bearer',
      apiKey: 'test-key', enabled: true,
      models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
    }],
  }, null, 2), 'utf8');
}

async function launch({ label, config, port, upUrl }) {
  const tmp = mkdtemp('remona-permfull-check-');
  const userDataDir = path.join(tmp, 'userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  const workspace = path.join(tmp, 'ws');
  fs.mkdirSync(workspace, { recursive: true });
  seedStore(userDataDir, { ...config, workspace }, upUrl);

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
      if (!page) page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
    } catch { /* henüz açılmadı */ }
    if (!page) await sleep(150);
  }
  if (!page) throw new Error(label + ': CDP sayfası açılmadı');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error(label + ': CDP websocket yok')), { once: true });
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
  const waitFor = async (expr, { timeout = 10000, every = 150 } = {}) => {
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
    try { ws.close(); } catch { /* yoksun */ }
    try { child.kill(); } catch { /* yoksun */ }
  };
  return { ev, waitFor, close, appLog: () => appLog, pageErrors };
}

// ───────────────────────────── yardımcı ifadeler ─────────────────────────────

const PERM_CHIP = `document.querySelector('#btnPerm').dataset.perm`;
const PERM_LABEL = `document.querySelector('#permLabel').textContent`;
const DIALOG_OPEN = `document.querySelector('#modalFullAccess') && !document.querySelector('#modalFullAccess').classList.contains('hidden') ? 1 : 0`;
const DIALOG_CLOSED = `document.querySelector('#modalFullAccess') && document.querySelector('#modalFullAccess').classList.contains('hidden') ? 1 : 0`;
const openPermMenu = `document.querySelector('#btnPerm').click(); 1`;
const clickFull = `document.querySelector('#permMenu button[data-perm="full"]').click(); 1`;
const clickAsk = `document.querySelector('#permMenu button[data-perm="ask"]').click(); 1`;
const clickApprove = `document.querySelector('#faOk').click(); 1`;
const clickCancel = `document.querySelector('#faCancel').click(); 1`;

// ───────────────────────────── senaryo ─────────────────────────────

async function scenarioFresh() {
  const mock = await startMockUpstream();
  let app = null;
  try {
    app = await launch({
      label: 'permfull',
      port: 9454,
      upUrl: mock.url,
      config: {
        workspace: '', permMode: 'build', onboarded: true,
        defaultModel: PROVIDER_ID + '::glm-test', activeScreen: 'agent',
      },
    });

    const ready = await app.waitFor(`(() => {
      const inp = document.querySelector('#input');
      const composer = document.querySelector('#composer');
      return inp && composer && !composer.hidden ? 1 : 0;
    })()`, { timeout: 30000 });
    if (!ready) { bad('uygulama hazır olmadı', app.appLog().slice(-600)); return; }

    // Başlangıç: seed edilen sohbet build modunda.
    const startPerm = await app.ev(PERM_CHIP);
    startPerm === 'build' ? ok('sohbet "Otomatik düzenle" modunda başladı') : bad('başlangıç modu', String(startPerm));

    // ── A) menüden Full access: diyalog açar, İptal modu değiştirmez ──
    await app.ev(openPermMenu);
    await app.ev(clickFull);
    const dlg = await app.waitFor(DIALOG_OPEN, { timeout: 5000 });
    dlg ? ok('A: Full access seçimi uyarı diyaloğunu açar') : bad('A: diyalog açılmadı');

    const content = await app.ev(`JSON.stringify({
      title: (document.querySelector('#faTitle') || {}).textContent || '',
      lead: ((document.querySelector('.fa-lead') || {}).textContent || '').slice(0, 120),
      perms: [...document.querySelectorAll('.fa-perm b')].map((b) => b.textContent).join('|'),
      note: /hassas/.test((document.querySelector('.fa-note') || {}).textContent || '') ? 1 : 0,
      buttons: [...document.querySelectorAll('#modalFullAccess .modal-foot button')].map((b) => b.textContent.trim()).join('|'),
      icons: document.querySelectorAll('#modalFullAccess .ico').length,
    })`);
    let c = null;
    try { c = JSON.parse(content); } catch { /* raporlanır */ }
    c && /Tam erişim açılsın mı\?/.test(c.title)
      ? ok('A: başlık doğru', String(c.title)) : bad('A: başlık', String(content).slice(0, 160));
    c && c.perms === 'Dosyalar ve klasörler|Terminal komutları|İnternet ve bağlı uygulamalar'
      ? ok('A: üç yetki satırı sayılır (dosyalar · komutlar · ağ)', c.perms)
      : bad('A: yetki satırları', String(c && c.perms));
    c && c.note === 1 ? ok('A: hassas dosya notu var') : bad('A: hassas dosya notu yok');
    c && /İptal et/.test(c.buttons) && /Onayla/.test(c.buttons)
      ? ok('A: aksiyonlar İptal et · Onayla', c.buttons) : bad('A: aksiyonlar', String(c && c.buttons));
    c && c.icons >= 4 ? ok('A: ikonlar çizildi (uyarı + üç yetki)', 'ikon=' + c.icons) : bad('A: ikon yer tutucuları boş', 'ikon=' + String(c && c.icons));

    await app.ev(clickCancel);
    const closed = await app.waitFor(DIALOG_CLOSED, { timeout: 3000 });
    const permAfterCancel = await app.ev(PERM_CHIP);
    closed && permAfterCancel === 'build'
      ? ok('A: "İptal et" modu değiştirmez') : bad('A: iptal akışı', 'kapandı=' + closed + ' mod=' + permAfterCancel);

    // ── B) Esc diyaloğu kapatır ve yükseltme yapmaz ──
    await app.ev(openPermMenu);
    await app.ev(clickFull);
    await app.waitFor(DIALOG_OPEN, { timeout: 5000 });
    await app.ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);
    const escClosed = await app.waitFor(DIALOG_CLOSED, { timeout: 3000 });
    const permAfterEsc = await app.ev(PERM_CHIP);
    escClosed && permAfterEsc === 'build'
      ? ok('B: Esc diyaloğu kapatır, mod değişmez') : bad('B: Esc akışı', 'kapandı=' + escClosed + ' mod=' + permAfterEsc);

    // ── C) "Onayla" yükseltir ve kalıcılaşır ──
    await app.ev(openPermMenu);
    await app.ev(clickFull);
    await app.waitFor(DIALOG_OPEN, { timeout: 5000 });
    await app.ev(clickApprove);
    const raised = await app.waitFor(`${PERM_CHIP} === 'full' ? 1 : 0`, { timeout: 4000 });
    const label = await app.ev(PERM_LABEL);
    raised && label === 'Full access'
      ? ok('C: "Onayla" modu Full access\'e yükseltir', String(label))
      : bad('C: yükseltme', 'mod=' + String(await app.ev(PERM_CHIP)) + ' rozet=' + String(label));
    const saved = await app.waitFor(`window.remona.storeLoad().then((s) => s.config.permMode === 'full' ? 1 : 0)`, { timeout: 5000 });
    saved ? ok('C: ayar kalıcılaştı (store.json permMode=full)') : bad('C: ayar kalıcılaşmadı');

    // ── D) düşürme soru sormaz ──
    await app.ev(openPermMenu);
    await app.ev(clickAsk);
    await sleep(300);
    const askOpen = await app.ev(DIALOG_OPEN);
    const permAsk = await app.ev(PERM_CHIP);
    !askOpen && permAsk === 'ask'
      ? ok('D: modu düşürmek (full → ask) diyalog açmaz') : bad('D: düşürme akışı', 'diyalog=' + askOpen + ' mod=' + permAsk);

    // ── D2) plan işaretçisi (ZCode `v4-composer-plan-marker`) ──
    //
    // Plan modu açıkken besteci, mod çipinin yanında ince ayraç + "Plan"
    // düğmesi basar (ZCode `planEnabled`). Düğme planı TEK tıkla kapatır — mod
    // plana girerken saklanan önceki izin moduna döner.
    await app.ev(openPermMenu);
    await app.ev(`document.querySelector('#permMenu button[data-perm="plan"]').click(); 1`);
    const mk = await app.waitFor(`(() => {
      const m = document.querySelector('#planMarker');
      if (!m || m.hidden) return 0;
      const b = document.querySelector('#btnPlanOff');
      return b && /Plan/.test(b.textContent)
        && /Sonraki gönderimden Plan/.test(b.getAttribute('aria-label') || '') ? 1 : 0;
    })()`, { timeout: 5000 });
    mk ? ok('D2: plan modunda besteci "Plan" işaretçisini basar')
      : bad('D2: işaretçi görünmedi', String(await app.ev(`(() => {
          const m = document.querySelector('#planMarker');
          return m ? 'hidden=' + m.hidden : 'yok';
        })()`)));
    await app.ev(`document.querySelector('#btnPlanOff').click(); 1`);
    const offOk = await app.waitFor(`(() => {
      const m = document.querySelector('#planMarker');
      return document.querySelector('#btnPerm').dataset.perm !== 'plan' && (!m || m.hidden) ? 1 : 0;
    })()`, { timeout: 5000 });
    offOk ? ok('D2: işaretçi planı kapatır, mod öncekine döner')
      : bad('D2: plan kapanmadı', String(await app.ev(`document.querySelector('#btnPerm').dataset.perm`)));

    // ── E) plan kartı: ZCode `ExitPlanMode` yüzeyi ──
    //
    // Kartta mod seçimi YOKTUR (ZCode gibi): tek "Onayla" düğmesi planı
    // uygulamaya çevirir ve koşu ÖNCEKİ izin modunda sürer. Serbest metin
    // geri bildirimi planı REDDETMEZ — plan modunda yeniden ürettirir.
    // Tam erişim onayı yalnız önceki mod `full` ise (yani gerçek bir yükseltme
    // varsa) devreye girer.
    const card = await app.waitFor(`document.querySelector('#messages [data-plan-approve]') ? 1 : 0`, { timeout: 6000 });
    if (!card) {
      bad('E: plan onay kartı görünmedi', String(await app.ev(`document.querySelector('#messages').textContent.slice(0, 200)`)));
    } else {
      const shape = await app.ev(`(() => {
        const c = document.querySelector('#messages [data-plan-card]');
        if (!c) return '';
        return [c.querySelector('[data-plan-approve]') ? 'approve' : '',
                c.querySelector('[data-plan-feedback]') ? 'feedback' : '',
                c.querySelector('[data-plan-dismiss]') ? 'dismiss' : ''].filter(Boolean).join(',');
      })()`);
      shape === 'approve,feedback,dismiss'
        ? ok('E: kart ZCode biçiminde — Onayla + geri bildirim + Yalnız plan')
        : bad('E: kart biçimi', String(shape));

      // E1) Serbest metin geri bildirimi planı REDDETMEZ: plan modunda yeni bir
      // plan turu açar (`plan_approval_feedback`) ve onay notu YAZILMAZ.
      const fbSent = await app.ev(`(() => {
        const c = document.querySelector('#messages [data-plan-card]');
        const t = c && c.querySelector('[data-plan-feedback]');
        const b = c && c.querySelector('[data-plan-feedback-send]');
        if (!t || !b) return 0;
        t.value = 'adımları ayrıntılandır ve dosya adlarını yaz';
        b.click();
        return 1;
      })()`);
      const replanned = fbSent
        ? await app.waitFor(`(() => {
            const m = document.querySelector('#messages');
            return m && /adımları ayrıntılandır/.test(m.textContent)
              && !/plan onaylandı/.test(m.textContent)
              && document.querySelectorAll('#messages [data-plan-approve]').length === 1 ? 1 : 0;
          })()`, { timeout: 20000 })
        : 0;
      const permAfterFb = await app.ev(PERM_CHIP);
      replanned && permAfterFb === 'plan'
        ? ok('E1: geri bildirim planı plan modunda yeniden üretti (onay yok)')
        : bad('E1: geri bildirim akışı', 'gönder=' + fbSent + ' yeniden=' + replanned + ' mod=' + permAfterFb);

      // Geri bildirim turu `planPrevMode`u 'ask' olarak kaydetti (D'de mod
      // ask'e düşürülmüştü) → onay o moda döner ve yükseltme olmadığı için
      // tam erişim diyaloğu AÇILMAZ.
      const diagBefore = await app.ev(`(() => {
        const cards = [...document.querySelectorAll('#messages [data-plan-card]')];
        return JSON.stringify({
          kartlar: cards.map((c) => c.dataset.planCard),
          mesaj: document.querySelectorAll('#messages .msg').length,
          cip: document.querySelector('#permLabel').textContent,
        });
      })()`);
      // SON kart tıklanır: onay yalnız son turda geçerlidir.
      await app.ev(`(() => {
        const b = [...document.querySelectorAll('#messages [data-plan-approve]')];
        if (!b.length) return 0;
        b[b.length - 1].click();
        return 1;
      })()`);
      const planDlg = await app.ev(DIALOG_OPEN);
      const planned = await app.waitFor(`/plan onaylandı/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 20000 });
      const permAfterPlan = await app.ev(PERM_CHIP);
      const diagAfter = planned ? '' : await app.ev(`(async () => {
        const cards = [...document.querySelectorAll('#messages [data-plan-card]')];
        const store = await window.remona.storeLoad();
        return JSON.stringify({
          kartlar: cards.map((c) => c.dataset.planCard),
          cip: document.querySelector('#permLabel').textContent,
          toast: (document.querySelector('#toasts') || {}).textContent || '',
          sohbet: (store.chats || []).map((c) => ({
            mod: c.permMode,
            onceki: c.planPrevMode || '',
            roller: (c.messages || []).map((m) => (m.role || '?')[0]).join(''),
            onay: (c.messages || []).map((m) => (m.meta && m.meta.planApproved) || '-').join('|'),
          })),
        });
      })()`);
      planned && permAfterPlan === 'ask' && !planDlg
        ? ok('E: onay planı önceki izin modunda (ask) sürdürdü, diyalog açmadı')
        : bad('E: plan onayı', 'onay=' + planned + ' mod=' + permAfterPlan + ' diyalog=' + planDlg + ' önce=' + diagBefore + ' sonra=' + diagAfter);
      const ran = await app.waitFor(`/plan uygulandı/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 15000 });
      ran ? ok('E: plan onayı sonrası koşu sağlayıcıya gitti', 'istek=' + mock.seen.chats) : bad('E: koşu tamamlanmadı', 'istek=' + mock.seen.chats);
      const leftCard = await app.ev(`document.querySelectorAll('#messages [data-plan-approve]').length`);
      leftCard === 0 ? ok('E: onaydan sonra kart kaybolur') : bad('E: kart kaldı', String(leftCard));
    }

    // ── F) ayarlar seçicisi: onay yoksa seçim eski değere döner ──
    await app.ev(openPermMenu);
    await app.ev(clickAsk);
    await sleep(300);
    await app.ev(`document.querySelector('#btnSettings').click(); 1`);
    await app.waitFor(`document.querySelector('#settingsScreen') && !document.querySelector('#settingsScreen').classList.contains('hidden') ? 1 : 0`, { timeout: 5000 });
    const pickFull = `(() => { const s = document.querySelector('#inPermMode'); s.value = 'full'; s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`;
    await app.ev(pickFull);
    const setDlg = await app.waitFor(DIALOG_OPEN, { timeout: 5000 });
    setDlg ? ok('F: ayarlar seçicisi Full access seçiminde onay ister') : bad('F: ayarlar diyaloğu açılmadı');
    await app.ev(clickCancel);
    const reverted = await app.waitFor(`document.querySelector('#inPermMode').value === 'ask' ? 1 : 0`, { timeout: 3000 });
    reverted ? ok('F: iptal edilince seçici eski değere (ask) döner') : bad('F: seçici dönmedi', String(await app.ev(`document.querySelector('#inPermMode').value`)));
    await app.ev(pickFull);
    await app.waitFor(DIALOG_OPEN, { timeout: 5000 });
    await app.ev(clickApprove);
    const kept = await app.waitFor(`document.querySelector('#inPermMode').value === 'full' ? 1 : 0`, { timeout: 3000 });
    kept ? ok('F: onaylanınca seçici Full access\'te kalır') : bad('F: seçici full olmadı');

    // ── H) Ayarlar → Genel → Güvenlik: "Full access'te özel durumlarda yine sor" ──
    // Tek kutu iki yeri besler: yerel döngüye giden `full_access_ask` bayrağı ve
    // tam erişim diyaloğunun notu. Varsayılan AÇIK; kapatılınca kalıcılaşır.
    const guardRaw = await app.ev(`(() => {
      const el = document.querySelector('#inFullAccessAsk');
      if (!el) return 'yok';
      const panel = el.closest('.set-panel');
      return JSON.stringify({ checked: el.checked, panel: panel ? panel.dataset.spanel : '' });
    })()`);
    let guard = null;
    try { guard = JSON.parse(guardRaw); } catch { /* raporlanır */ }
    guard && guard.checked === true && guard.panel === 'genel'
      ? ok('H: güvenlik anahtarı Genel bölümünde ve VARSAYILAN AÇIK')
      : bad('H: anahtar durumu', String(guardRaw));

    await app.ev(`document.querySelector('#inFullAccessAsk').click(); 1`);
    const offToast = await app.waitFor(`(() => { const t = document.querySelector('#toasts'); return t && /KAPALI/.test(t.textContent) ? 1 : 0; })()`, { timeout: 5000 });
    const offChecked = await app.ev(`document.querySelector('#inFullAccessAsk').checked`);
    offToast && offChecked === false
      ? ok('H: kapatınca kutu boşalır ve anında uyarı verilir')
      : bad('H: kapatma akışı', 'toast=' + offToast + ' kutu=' + String(offChecked));

    await app.ev(`document.querySelector('#btnSaveSettings').click(); 1`);
    const guardSaved = await app.waitFor(`window.remona.storeLoad().then((s) => s.config.fullAccessAsk === false ? 1 : 0)`, { timeout: 8000 });
    guardSaved ? ok('H: ayar kalıcılaştı (store.json fullAccessAsk=false)') : bad('H: ayar kalıcılaşmadı');

    // Kapı kapalıyken tam erişim diyaloğunun NOTU değişmeli: ".env de onaya bağlı
    // kalır" cümlesi artık doğru değil — diyalog yalan söylemez.
    await app.ev(openPermMenu);
    await app.ev(clickAsk);
    await sleep(300);
    await app.ev(openPermMenu);
    await app.ev(clickFull);
    const noteDlg = await app.waitFor(DIALOG_OPEN, { timeout: 5000 });
    const noteOff = noteDlg ? await app.ev(`(document.querySelector('#faNote') || {}).textContent || ''`) : '';
    noteDlg && /\.env/.test(String(noteOff)) && String(noteOff) !== String(c && c.note)
      ? ok('H: diyalog notu ayarı anlatır (metin değişti, .env yine anılıyor)')
      : bad('H: diyalog notu', String(noteOff).slice(0, 120));
    if (noteDlg) { await app.ev(clickCancel); await sleep(300); }

    // Geri aç: sonraki senaryolar varsayılan (koruma açık) durumda devam etsin.
    await app.ev(`document.querySelector('#btnSettings').click(); 1`);
    await app.waitFor(`document.querySelector('#settingsScreen') && !document.querySelector('#settingsScreen').classList.contains('hidden') ? 1 : 0`, { timeout: 5000 });
    await app.ev(`document.querySelector('#inFullAccessAsk').click(); 1`);
    await app.ev(`document.querySelector('#btnSaveSettings').click(); 1`);
    const guardBack = await app.waitFor(`window.remona.storeLoad().then((s) => s.config.fullAccessAsk === true ? 1 : 0)`, { timeout: 8000 });
    guardBack ? ok('H: anahtar yeniden açıldı (varsayılan geri geldi)') : bad('H: anahtar geri açılmadı');

    // ── G) komut paleti aynı kapıyı kullanır ──
    await app.ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);
    await sleep(300);
    await app.ev(`window.RemonaPalette.toggle(); 1`);
    await app.ev(`(() => {
      const inp = document.querySelector('.pal-input');
      inp.value = 'full';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return 1;
    })()`);
    await sleep(250);
    const picked = await app.ev(`(() => {
      const inp = document.querySelector('.pal-input');
      const rows = [...document.querySelectorAll('.pal-list .pal-item')];
      const i = rows.findIndex((r) => /İzin modu: Full access/.test(r.textContent));
      if (i < 0) return 'yok';
      for (let k = 0; k < i; k++) inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      return 'seçildi';
    })()`);
    const palDlg = picked === 'seçildi' ? await app.waitFor(DIALOG_OPEN, { timeout: 5000 }) : 0;
    palDlg ? ok('G: palet "İzin modu: Full access" diyaloğu açar') : bad('G: palet akışı', 'seçim=' + picked + ' diyalog=' + palDlg);
    if (palDlg) {
      await app.ev(clickCancel);
      await sleep(300);
      const permPalette = await app.ev(PERM_CHIP);
      permPalette === 'ask'
        ? ok('G: paletten iptal modu değiştirmez') : bad('G: palet iptal', 'mod=' + permPalette);
    }

    app.pageErrors.length ? bad('renderer istisnası: ' + app.pageErrors.slice(0, 2).join(' | ')) : ok('renderer istisnası yok');
  } catch (e) {
    bad('senaryo çalıştırılamadı', String((e && e.message) || e));
  } finally {
    if (app) app.close();
    mock.server.close();
  }
}

// ───────────────────────────── koşum + rapor ─────────────────────────────

await scenarioFresh();

console.log('\n=== permfull-check ===');
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
}
const failed = results.filter((x) => !x.pass);
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);
