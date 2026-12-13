#!/usr/bin/env node
// Tümleşik terminal kontrolü — iki katman:
//
//   A) providers/terminal.js (saf Node, gerçek süreçler): sohbet başına
//      oturum, proje klasöründe açılış, `cd` kalıcılığı, UTF-8 çıktı,
//      süreç AĞACI öldürme, klasör yoksa ev dizinine düşme.
//   B) gerçek uygulama (Electron + CDP): üst çubuk düğmesi paneli açar,
//      panel sohbetin ALTINDA durur, kabuk proje klasöründe koşar, sohbet
//      değişince o sohbetin kabuğu görünür, panel kapansa da süreç yaşar,
//      sohbet silinince oturum kapanır (sızıntı yok).
//
// Kullanım: node tools/terminal-check.mjs      (bitince çıktı: PASS/FAIL)

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
// Başlık durumu iddiası kaynak dilde ("çalışıyor"): ürünün varsayılan dili
// İngilizce olduğu için dil sabitlenir (bkz. tools/lang-pin.mjs, docs/I18N.md).
import './lang-pin.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');
const { createTerminals } = require('../providers/terminal.js');

const CDP_PORT = Number(process.env.TERM_CHECK_CDP_PORT || 9467);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-term-'));
const userDataDir = path.join(tmp, 'userData');
const wsA = path.join(tmp, 'ws-a');
const wsB = path.join(tmp, 'ws-b');
fs.mkdirSync(path.join(userDataDir, 'remona-desktop'), { recursive: true });
fs.mkdirSync(path.join(wsA, 'alt-klasor'), { recursive: true });
fs.mkdirSync(wsB, { recursive: true });
// Türkçe çıktı sınavı: dosyadan okunan metin konsoldan geçer (cmd'nin kendi
// yazdığı metin değil) — terminalin UTF-8 yolunu ölçer.
const TR_TEXT = 'çğıöşü ÇĞİÖŞÜ';
fs.writeFileSync(path.join(wsA, 'turkce.txt'), TR_TEXT + '\n', 'utf8');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NL = process.platform === 'win32' ? '\r\n' : '\n';

// ── ortak yardımcılar ─────────────────────────────────────────────────────

async function waitUntil(fn, { timeout = 8000, step = 150, label = 'koşul' } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let v = null;
    try { v = await fn(); } catch { /* geçiş */ }
    if (v) return v;
    if (Date.now() > deadline) return null;
    await sleep(step);
  }
}

// ═══════════════════════════════ A) oturum yöneticisi ═══════════════════

const dataLog = [];
const exitLog = [];
const manager = createTerminals({
  log: () => {},
  onData: (ev) => dataLog.push(ev),
  onExit: (ev) => exitLog.push(ev),
});

const tailOf = (id) => (manager.tail(id, 200000).text || '');

async function phaseA() {
  // 1) proje klasöründe oturum açılır ve istem (prompt) cwd'yi gösterir.
  // Not: A bölümü cmd'ye özgü sözdizimi (`type`, `start /b`) kullanıyor;
  // bu yüzden kabuk AÇIKÇA cmd seçilir. `auto` sırası ayrıca sınanır.
  const auto = manager.open('chatAuto', { cwd: wsA, shell: 'auto' });
  if (auto && auto.ok && auto.session && auto.session.alive && auto.session.label) {
    ok('A: auto kabuk çözüldü', `${auto.session.label} · ${auto.session.shell}`);
  } else {
    bad('A: auto kabuk çözüldü', JSON.stringify(auto && auto.error));
  }
  manager.close('chatAuto');
  const a = manager.open('chatA', { cwd: wsA, shell: 'cmd' });
  if (a && a.ok && a.session && a.session.alive) ok('A: oturum açıldı', `${a.session.label} · pid ${a.session.pid}`);
  else bad('A: oturum açıldı', JSON.stringify(a && a.error));
  if (a.session.cwd === wsA) ok('A: cwd proje klasörü', a.session.cwd);
  else bad('A: cwd proje klasörü', `${a.session.cwd} ≠ ${wsA}`);

  const promptSeen = await waitUntil(() => tailOf('chatA').includes(wsA), { label: 'istem' });
  if (promptSeen) ok('A: kabuk istemi geldi', 'cwd istemde görünüyor');
  else bad('A: kabuk istemi geldi', tailOf('chatA').slice(-200));

  // 2) komut çalışır ve çıktısı akar
  manager.input('chatA', 'echo ZZZ-TERM-A' + NL);
  const echoed = await waitUntil(() => tailOf('chatA').includes('ZZZ-TERM-A'));
  if (echoed) ok('A: komut çıktısı akıyor');
  else bad('A: komut çıktısı akıyor', tailOf('chatA').slice(-200));

  // 3) `cd` oturum boyunca KALICI (tek seferlik komut çalıştırmadan farkı bu)
  manager.input('chatA', 'cd alt-klasor' + NL);
  await sleep(500);
  manager.input('chatA', 'cd' + NL);
  const cdOk = await waitUntil(() => /alt-klasor/.test(tailOf('chatA').slice(-400)));
  if (cdOk) ok('A: cd kalıcı (oturum durumu korunur)');
  else bad('A: cd kalıcı', tailOf('chatA').slice(-200));

  // 4) UTF-8: dosyadan okunan Türkçe metin bozulmadan geçer
  manager.input('chatA', 'cd ..' + NL); // önceki adım alt klasöre indi
  await sleep(500);
  manager.input('chatA', 'type turkce.txt' + NL);
  const trOk = await waitUntil(() => tailOf('chatA').includes(TR_TEXT));
  if (trOk) ok('A: UTF-8 çıktı bozulmuyor', TR_TEXT);
  else bad('A: UTF-8 çıktı bozulmuyor', tailOf('chatA').slice(-160));

  // 5) sohbet başına AYRI oturum (farklı pid, farklı cwd)
  const b = manager.open('chatB', { cwd: wsB, shell: 'cmd' });
  const bothAlive = b.ok && b.session.alive && manager.list().filter((s) => s.alive).length === 2;
  if (bothAlive) ok('A: iki sohbet iki oturum', `pid ${a.session.pid} / ${b.session.pid}`);
  else bad('A: iki sohbet iki oturum', JSON.stringify(manager.list()));
  if (b.session.pid !== a.session.pid && b.session.cwd === wsB) ok('A: oturumlar bağımsız', `${b.session.cwd}`);
  else bad('A: oturumlar bağımsız', JSON.stringify(b.session));
  const again = manager.open('chatA', { cwd: wsA, shell: 'cmd' });
  if (again.ok && again.existed && again.session.pid === a.session.pid) ok('A: open idempotent (aynı oturum)');
  else bad('A: open idempotent', JSON.stringify(again.session));

  // 6) öldürme süreç AĞACINI keser: kabuğun doğurduğu torun da durur.
  // Torun dosyayı MUTLAK yola yazar (kabuk alt klasöre inmiş olabilir) ve
  // her yazımda mtime değişir — kalp atışı buradan ölçülür.
  const hb = path.join(wsA, 'hb.txt').replace(/\\/g, '/');
  manager.input('chatA', 'start /b node -e "setInterval(()=>require(\'fs\').writeFileSync(\'' + hb + '\',String(Date.now())),150)"' + NL);
  const beating = await waitUntil(() => {
    try { return fs.readFileSync(hb, 'utf8').length > 0; } catch { return false; }
  }, { timeout: 8000 });
  if (beating) ok('A: arka plan torunu çalışıyor (ağaç sınavı hazır)');
  else bad('A: arka plan torunu çalışıyor', 'hb.txt yazılmadı');
  manager.kill('chatA');
  await sleep(900);
  const t1 = (() => { try { return fs.statSync(hb).mtimeMs; } catch { return 0; } })();
  await sleep(700);
  const t2 = (() => { try { return fs.statSync(hb).mtimeMs; } catch { return 0; } })();
  if (t1 && t1 === t2) ok('A: kill süreç ağacını kesiyor', 'torun yazmayı bıraktı');
  else bad('A: kill süreç ağacını kesiyor', `mtime ${t1} → ${t2}`);
  const dead = manager.list().find((s) => s.chatId === 'chatA');
  if (dead && !dead.alive) ok('A: öldürülen oturum "bitti" işaretli');
  else bad('A: öldürülen oturum "bitti" işaretli', JSON.stringify(dead));
  if (exitLog.some((ev) => ev.chatId === 'chatA')) ok('A: çıkış olayı yayınlandı');
  else bad('A: çıkış olayı yayınlandı', JSON.stringify(exitLog));

  // 7) close: kayıt düşer, tail artık oturum bulamaz
  manager.close('chatB');
  if (!manager.list().some((s) => s.chatId === 'chatB')) ok('A: close oturumu düşürdü');
  else bad('A: close oturumu düşürdü', JSON.stringify(manager.list()));
  if (manager.tail('chatB').ok === false) ok('A: close sonrası tail yok');
  else bad('A: close sonrası tail yok', JSON.stringify(manager.tail('chatB')));

  // 8) klasör yoksa ev dizinine düşülür ve bu BİLDİRİLİR (sessiz yanlış yer yok)
  const c = manager.open('chatC', { cwd: path.join(tmp, 'yok-boyle-klasor'), shell: 'cmd' });
  if (c.ok && c.session.cwdFallback && c.session.cwd === os.homedir()) ok('A: olmayan klasör → ev dizini (bildirilir)');
  else bad('A: olmayan klasör → ev dizini', JSON.stringify(c.session));

  // 9) restart: yeni süreç, aynı cwd
  const r = manager.restart('chatC', { cwd: wsB, shell: 'cmd' });
  if (r.ok && r.session.alive && r.session.pid !== c.session.pid && r.session.cwd === wsB) ok('A: restart yeni süreç kurar', `pid ${c.session.pid} → ${r.session.pid}`);
  else bad('A: restart yeni süreç kurar', JSON.stringify(r.session));

  // 10) girdi doğrulaması: olmayan oturuma yazma sessizce yutulmaz
  const noSess = manager.input('yok-boyle-sohbet', 'echo x' + NL);
  if (noSess.ok === false) ok('A: bilinmeyen oturuma yazma reddedilir');
  else bad('A: bilinmeyen oturuma yazma reddedilir', JSON.stringify(noSess));

  manager.shutdown();
  await sleep(400);
  if (manager.list().length === 0) ok('A: shutdown tüm oturumları kapatır');
  else bad('A: shutdown tüm oturumları kapatır', JSON.stringify(manager.list()));
}

// ═══════════════════════════════ B) uygulama (CDP) ══════════════════════

const now = Date.now();
const CHAT_A = {
  id: 'c_term_a',
  title: 'Terminal A',
  mode: 'agent',
  projectId: '',
  workspace: wsA,
  createdAt: now - 7200e3,
  updatedAt: now,
  messages: [
    { role: 'user', content: 'A sohbeti', ts: now - 7000e3, meta: {} },
    { role: 'assistant', content: 'Tamam.', ts: now - 6900e3, meta: {} },
  ],
};
const CHAT_B = {
  id: 'c_term_b',
  title: 'Terminal B',
  mode: 'agent',
  projectId: '',
  workspace: wsB,
  createdAt: now - 3600e3,
  updatedAt: now - 60e3,
  messages: [
    { role: 'user', content: 'B sohbeti', ts: now - 3500e3, meta: {} },
    { role: 'assistant', content: 'Tamam.', ts: now - 3400e3, meta: {} },
  ],
};

const providers = {
  version: 1,
  savedAt: now,
  providers: [{
    id: 'p_term', preset: 'custom', name: 'Prova ucu',
    baseUrl: 'http://127.0.0.1:9/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'prova', enabled: true,
    models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
  }],
};

function writeStore() {
  fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'providers.json'), JSON.stringify(providers, null, 2), 'utf8');
  fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'store.json'), JSON.stringify({
    version: 1,
    savedAt: now,
    config: {
      defaultModel: 'p_term::glm-test',
      workspace: wsA,
      permMode: 'full',
      activeScreen: 'agent',
      onboarded: true,
    },
    chats: [CHAT_A, CHAT_B],
    projects: [],
  }, null, 2), 'utf8');
}

class App {
  constructor(child) { this.child = child; }
  async connect() {
    const deadline = Date.now() + 45000;
    let page = null;
    while (Date.now() < deadline) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
        page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
        if (page) break;
      } catch { /* henüz açılmadı */ }
      await sleep(700);
    }
    if (!page) throw new Error('CDP sayfası açılmadı (45 sn)');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => {
      ws.addEventListener('open', r, { once: true });
      ws.addEventListener('error', () => j(new Error('CDP websocket yok')), { once: true });
    });
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(JSON.stringify(m.error)));
        else resolve(m.result);
      }
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); }
      }, 60000);
    });
  }
  async ev(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result && r.result.value;
  }
  close() { try { this.child.kill(); } catch { /* yoksay */ } }
}

function launch() {
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: appDir,
    env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new App(child);
}

// termState — panelin teşhis yüzeyi: kapsam, görünürlük ve oturum başına
// satır metni (test bu metinde marker arar).
const termState = (app) => app.ev(`(() => {
  const t = window.RemonaTerminal;
  if (!t) return null;
  const s = t.state();
  return JSON.stringify({ scope: s.scope, visible: s.visible, sessions: s.sessions.map((x) => ({ scope: x.scope, started: x.started, alive: x.alive, pty: x.pty, cols: x.cols, rows: x.rows, shell: x.shell, cwd: x.cwd, text: x.text })) });
})()`).then((v) => (v ? JSON.parse(v) : null));

const sessionFor = (st, scope) => (st && st.sessions || []).find((s) => s.scope === scope) || null;

async function typeLine(app, text) {
  return app.ev(`(() => {
    const body = document.getElementById('termBody');
    if (!body) return 'gövde yok';
    for (const ch of ${JSON.stringify(text)}) {
      body.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
    }
    body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    return 'ok';
  })()`);
}

const clickChat = (app, id) => app.ev(`(() => {
  const it = document.querySelector('#chatList .chat-item[data-id="' + ${JSON.stringify(id)} + '"]');
  if (!it) return false;
  it.click();
  return true;
})()`);

async function phaseB() {
  writeStore();
  const app = launch();
  try {
    await app.connect();
    const ready = await waitUntil(async () => app.ev(`!!document.querySelector('#composer') && document.querySelectorAll('#chatList .chat-item').length >= 2`), { timeout: 40000 });
    if (!ready) { bad('B: uygulama açıldı', 'sohbet listesi çizilmedi'); return; }

    // 1) başlangıç: panel kapalı ve HİÇ oturum yok (kapalı panel süreç doğurmaz)
    const dom0 = JSON.parse(await app.ev(`(() => {
      const main = document.getElementById('main');
      const dock = document.getElementById('termDock');
      const comp = document.getElementById('composer');
      const kids = Array.from(main.children);
      return JSON.stringify({
        dockHidden: dock.hidden,
        splitHidden: document.getElementById('termSplit').hidden,
        afterComposer: kids.indexOf(dock) > kids.indexOf(comp),
        inMain: kids.includes(dock),
      });
    })()`));
    if (dom0.dockHidden && dom0.splitHidden) ok('B: panel başlangıçta kapalı');
    else bad('B: panel başlangıçta kapalı', JSON.stringify(dom0));
    if (dom0.inMain && dom0.afterComposer) ok('B: panel sohbetin ALTINDA (#main içinde, besteciden sonra)');
    else bad('B: panel sohbetin ALTINDA', JSON.stringify(dom0));
    const sessions0 = await app.ev(`window.remona.termList().then((l) => l.length)`);
    if (sessions0 === 0) ok('B: kapalı panel süreç doğurmaz');
    else bad('B: kapalı panel süreç doğurmaz', `oturum ${sessions0}`);

    // 2) üst çubuk düğmesi paneli açar
    await app.ev(`(document.getElementById('btnTerm').click(), true)`);
    await sleep(300);
    const opened = JSON.parse(await app.ev(`(() => {
      const dock = document.getElementById('termDock');
      const btn = document.getElementById('btnTerm');
      const main = document.getElementById('main');
      const comp = document.getElementById('composer');
      const r = dock.getBoundingClientRect();
      const rc = comp.getBoundingClientRect();
      const rm = main.getBoundingClientRect();
      return JSON.stringify({
        hidden: dock.hidden, pressed: btn.getAttribute('aria-pressed'),
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        compBottom: Math.round(rc.bottom), mainBottom: Math.round(rm.bottom),
        height: Math.round(r.height),
      });
    })()`));
    if (!opened.hidden && opened.pressed === 'true') ok('B: düğme paneli açtı', `yükseklik ${opened.height}px`);
    else bad('B: düğme paneli açtı', JSON.stringify(opened));
    if (opened.top >= opened.compBottom - 2 && Math.abs(opened.bottom - opened.mainBottom) <= 2) {
      ok('B: panel bestecinin altında, panel tabanına oturuyor', `top ${opened.top} ≥ besteci ${opened.compBottom}`);
    } else {
      bad('B: panel bestecinin altında', `top ${opened.top} · besteci alt ${opened.compBottom} · ana alt ${opened.mainBottom}`);
    }

    // 3) kabuk proje klasöründe: istem cwd'yi gösterir
    const st1 = await waitUntil(async () => {
      const st = await termState(app);
      const s = sessionFor(st, CHAT_A.id);
      return s && s.text && s.text.includes(wsA) ? st : null;
    }, { timeout: 12000 });
    if (st1) {
      const s = sessionFor(st1, CHAT_A.id);
      ok('B: kabuk proje klasöründe açıldı', `${s.shell} · ${s.cwd}`);
    } else {
      const st = await termState(app);
      bad('B: kabuk proje klasöründe açıldı', JSON.stringify(st && st.sessions.map((x) => ({ scope: x.scope, cwd: x.cwd }))));
    }

    // 3b) PTY boyutu: renderer panel ölçüsünü hesaplar ve ana süreçteki
    // oturuma bildirir (yeniden boyutlandırma olmadan sarma/imleç kayar).
    const dims = await waitUntil(async () => {
      const st = await termState(app);
      const s = sessionFor(st, CHAT_A.id);
      if (!s || !s.pty || !(s.cols > 0) || !(s.rows > 0)) return null;
      const list = await app.ev(`window.remona.termList().then((l) => l.map((x) => ({ id: x.chatId, cols: x.cols, rows: x.rows })))`);
      const one = Array.isArray(list) ? list.find((x) => x.id === CHAT_A.id) : null;
      return one && one.cols === s.cols && one.rows === s.rows ? { s, one } : null;
    }, { timeout: 8000 });
    if (dims) ok('B: PTY boyutu renderer ile eşleşiyor', `${dims.one.cols}×${dims.one.rows}`);
    else {
      const st = await termState(app);
      const s = sessionFor(st, CHAT_A.id);
      bad('B: PTY boyutu renderer ile eşleşiyor', JSON.stringify(s && { pty: s.pty, cols: s.cols, rows: s.rows }));
    }

    // 3c) replay bariyeri: açılış çıktısı hem canlı akıştan hem replay
    // yanıtından gelirse banner/istem iki kez basılmamalı.
    const stDup = await termState(app);
    const sDup = sessionFor(stDup, CHAT_A.id);
    const banner = ((sDup && sDup.text) || '').match(/Microsoft Corporation/g) || [];
    if (banner.length <= 1) ok('B: replay açılış çıktısını tekrarlamıyor', `banner ${banner.length}`);
    else bad('B: replay açılış çıktısını tekrarlamıyor', `banner ${banner.length} kez`);

    // 4) gerçek tuş yolundan komut: yankı + çıktı
    await typeLine(app, 'echo ZZZ-TERM-UI');
    const typed = await waitUntil(async () => {
      const st = await termState(app);
      const s = sessionFor(st, CHAT_A.id);
      return s && /ZZZ-TERM-UI/.test(s.text) && (s.text.match(/ZZZ-TERM-UI/g) || []).length >= 2 ? st : null;
    }, { timeout: 10000 });
    if (typed) ok('B: yazılan komut yankılanıyor ve çıktı akıyor');
    else {
      const st = await termState(app);
      bad('B: yazılan komut yankılanıyor ve çıktı akıyor', (sessionFor(st, CHAT_A.id) || {}).text?.slice(-160));
    }

    // 5) sohbet değişince o sohbetin KENDİ durumu gelir (K2). B'de panel hiç
    // açılmadığı için geçişte panel KAPALI gelir: A'nın açık paneli miras
    // alınmaz (sandbox). B'de panel açılınca B'NİN kendi kabuğu (wsB) görünür.
    await clickChat(app, CHAT_B.id);
    const stB = await waitUntil(async () => {
      const st = await termState(app);
      return st && st.scope === CHAT_B.id ? st : null;
    }, { timeout: 12000 });
    if (stB && stB.visible === false) ok('B: sohbet B\'ye geçince panel kapalı gelir (K2 — A\'nın paneli miras alınmaz)');
    else {
      const st = stB || (await termState(app));
      bad('B: sohbet B\'ye geçince panel kapalı gelir (K2)', JSON.stringify({ scope: st && st.scope, visible: st && st.visible }));
    }
    // B'de panel açılınca B'nin KENDİ kabuğu başlar (cwd = B'nin çalışma alanı)
    await app.ev(`(document.getElementById('btnTerm').click(), true)`);
    const stBopen = await waitUntil(async () => {
      const st = await termState(app);
      const s = sessionFor(st, CHAT_B.id);
      return st && st.scope === CHAT_B.id && st.visible && s && s.text && s.text.includes(wsB) ? st : null;
    }, { timeout: 15000 });
    if (stBopen) ok('B: sohbet B kendi kabuğunu gösteriyor', wsB);
    else {
      const st = await termState(app);
      bad('B: sohbet B kendi kabuğunu gösteriyor', JSON.stringify({ scope: st && st.scope, visible: st && st.visible, sessions: st && st.sessions.map((x) => x.scope) }));
    }
    // A'nın oturumu arka planda yaşıyor ve çıktısı korunuyor
    const stA = sessionFor(await termState(app), CHAT_A.id);
    if (stA && stA.alive && /ZZZ-TERM-UI/.test(stA.text)) ok('B: A oturumu arka planda yaşıyor');
    else bad('B: A oturumu arka planda yaşıyor', JSON.stringify(stA && { alive: stA.alive, hasText: /ZZZ-TERM-UI/.test(stA.text) }));

    // 6) panele geri dönünce A'nın görünümü yerinde
    await clickChat(app, CHAT_A.id);
    const back = await waitUntil(async () => {
      const st = await termState(app);
      const s = sessionFor(st, CHAT_A.id);
      return st && st.scope === CHAT_A.id && s && /ZZZ-TERM-UI/.test(s.text) ? st : null;
    }, { timeout: 8000 });
    if (back) ok('B: A sohbetine dönünce görünüm korunuyor');
    else bad('B: A sohbetine dönünce görünüm korunuyor');

    // 7) panel kapansa da süreç yaşar; geri açılınca çıktı yerinde
    await app.ev(`(document.getElementById('btnTerm').click(), true)`);
    await sleep(300);
    const closed = JSON.parse(await app.ev(`(() => {
      const dock = document.getElementById('termDock');
      const btn = document.getElementById('btnTerm');
      return JSON.stringify({ hidden: dock.hidden, pressed: btn.getAttribute('aria-pressed') });
    })()`));
    if (closed.hidden && closed.pressed === 'false') ok('B: düğme paneli kapattı');
    else bad('B: düğme paneli kapattı', JSON.stringify(closed));
    const aliveList = await app.ev(`window.remona.termList().then((l) => l.filter((x) => x.alive).length)`);
    if (aliveList >= 1) ok('B: panel kapalıyken kabuk yaşıyor', `canlı oturum ${aliveList}`);
    else bad('B: panel kapalıyken kabuk yaşıyor', `canlı oturum ${aliveList}`);
    await app.ev(`(document.getElementById('btnTerm').click(), true)`);
    await sleep(400);
    const reopened = await waitUntil(async () => {
      const st = await termState(app);
      const s = sessionFor(st, CHAT_A.id);
      return st && st.visible && s && /ZZZ-TERM-UI/.test(s.text) ? st : null;
    }, { timeout: 6000 });
    if (reopened) ok('B: yeniden açılışta çıktı yerinde (replay/görünüm)');
    else bad('B: yeniden açılışta çıktı yerinde');

    // 7b) TAKILMA YOK: oturum YENİDEN açıldıktan hemen sonra (istem bekleme
    // penceresi içinde) yazılan satır, Enter'a YALNIZCA BİR kez basılmasına
    // rağmen gönderilmelidir. Eskiden bu satır `pendingSend`e düşüp ölü
    // kalıyordu: kabuk istemi zaten basılmış olduğu için `feedScope` onu
    // açmıyor, `promptDeadline` de yalnız ikinci Enter'da fark ediliyordu.
    // Kullanıcının gördüğü: "Enter'a bastım, hiçbir şey olmadı."
    await app.ev(`(window.remona.termRestart(${JSON.stringify(CHAT_A.id)}, {}), true)`);
    // Paneli kapat-aç: oturum yeniden kurulur, istem bekleme kapısı kapanır.
    await sleep(250);
    const marker = 'ZZZ-TEK-ENTER-' + Date.now();
    await typeLine(app, 'echo ' + marker);
    const singleEnter = await waitUntil(async () => {
      const st = await termState(app);
      const s = sessionFor(st, CHAT_A.id);
      return s && (s.text || '').split(marker).length >= 3 ? st : null;   // yankı + çıktı
    }, { timeout: 12000 });
    if (singleEnter) ok('B: tek Enter yeterli — bekleme penceresinde yazılan satır gönderiliyor');
    else {
      const st = await termState(app);
      const s = sessionFor(st, CHAT_A.id);
      bad('B: tek Enter yeterli (satır pendingSend\'de kaldı)', (s && s.text ? s.text.slice(-200) : 'oturum yok'));
    }

    // 8) Ayarlar → Genel → Tümleşik terminal kabuğu: seçim kaydedilir ve
    // çalışan oturum yeni kabukla YENİDEN kurulur (kabuk, canlı sürecin
    // altında değişemez). PowerShell yolu ayrıca Türkçe karakteri sınar:
    // borulu cmd'de yazılan Türkçe bozulur, PowerShell'de bozulmaz.
    await app.ev(`(document.getElementById('btnSettings').click(), true)`);
    await sleep(400);
    const wired = await app.ev(`(() => {
      const item = document.querySelector('#settingsScreen [data-spanel="genel"]');
      if (item) item.click();
      const sel = document.getElementById('inTerminalShell');
      if (!sel) return 'seçenek yok';
      sel.value = 'powershell';
      sel.dispatchEvent(new Event('change'));
      const save = document.getElementById('btnSaveSettings');
      if (save) save.click();
      return 'ok';
    })()`);
    // Kapsam ÖNEMLİ: adım 6'da sohbet A'ya dönüldü, panel açıkken kabuk
    // değişimi AKTİF sohbetin oturumunu yeniden kurar.
    const stBefore = await termState(app);
    const activeScope = stBefore && stBefore.scope;
    const psSession = await waitUntil(async () => {
      const list = await app.ev(`window.remona.termList().then((l) => l.map((x) => ({ chatId: x.chatId, shell: x.shell, alive: x.alive })))`);
      return Array.isArray(list) && list.some((x) => x.chatId === activeScope && x.shell === 'powershell' && x.alive) ? list : null;
    }, { timeout: 15000 });
    if (wired === 'ok' && psSession) ok('B: kabuk ayarı oturumu yeniden kurar', `kapsam ${activeScope} → powershell`);
    else bad('B: kabuk ayarı oturumu yeniden kurar', `${wired} · ${JSON.stringify(psSession)}`);
    if (psSession) {
      // İstem satırı gelene kadar bekle (PS kendi REPL istemini basar).
      const st = await waitUntil(async () => {
        const s2 = await termState(app);
        const one = sessionFor(s2, activeScope);
        return one && one.shell === 'powershell' && one.text && one.text.length > 4 ? s2 : null;
      }, { timeout: 8000 });
      const s = sessionFor(st || stBefore, activeScope);
      if (s && s.shell === 'powershell' && s.text) ok('B: PowerShell istemi basıldı', s.text.trim().slice(-40));
      else bad('B: PowerShell istemi basıldı', JSON.stringify(s && { shell: s.shell, text: (s.text || '').slice(-80) }));
      await typeLine(app, `Write-Output '${TR_TEXT}'`);
      const trOk = await waitUntil(async () => {
        const s2 = await termState(app);
        const one = sessionFor(s2, activeScope);
        return one && one.text && one.text.includes(TR_TEXT) ? s2 : null;
      }, { timeout: 8000 });
      if (trOk) ok('B: PowerShell ile yazılan Türkçe bozulmuyor', TR_TEXT);
      else {
        const s2 = await termState(app);
        const one = sessionFor(s2, activeScope);
        bad('B: PowerShell ile yazılan Türkçe bozulmuyor', (one && one.text || '').slice(-120));
      }
    }

    // 9) sohbet silinince oturum kapanır (sızıntı yok)
    await app.ev(`(() => {
      const it = document.querySelector('#chatList .chat-item[data-id="' + ${JSON.stringify(CHAT_A.id)} + '"]');
      const del = it && it.querySelector('[data-act="delete"]');
      if (del) del.click();
      return !!del;
    })()`);
    await sleep(300);
    await app.ev(`(() => { const ok = document.getElementById('askOk'); if (ok) ok.click(); return true; })()`);
    const gone = await waitUntil(async () => {
      const list = await app.ev(`window.remona.termList().then((l) => l.map((x) => x.chatId))`);
      return Array.isArray(list) && !list.includes(CHAT_A.id);
    }, { timeout: 8000 });
    if (gone) ok('B: sohbet silinince oturum kapanır');
    else {
      const list = await app.ev(`window.remona.termList().then((l) => l.map((x) => x.chatId))`);
      bad('B: sohbet silinince oturum kapanır', JSON.stringify(list));
    }

    // 9) başlık şeridi: kapsam etiketi + kabuk durumu okunur
    const head = JSON.parse(await app.ev(`(() => {
      const scope = document.getElementById('termScope');
      const status = document.getElementById('termStatus');
      return JSON.stringify({ scope: scope.textContent, scopeTitle: scope.title, status: status.textContent });
    })()`));
    if (head.status && /çalışıyor|bitti|hazır/.test(head.status)) ok('B: başlıkta kabuk durumu yazılı', head.status);
    else bad('B: başlıkta kabuk durumu yazılı', JSON.stringify(head));

    app.close();
    await sleep(700);
  } catch (e) {
    bad('B: uygulama sınavı', (e && e.message) || String(e));
    app.close();
  }
}

// ── koşu ──────────────────────────────────────────────────────────────────

console.log('tümleşik terminal kontrolü — A) oturum yöneticisi, B) uygulama (CDP)\n');
await phaseA();
await phaseB();

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${failed ? 'FAIL' : 'PASS'}: ${results.length - failed}/${results.length} kontrol geçti`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
process.exit(failed ? 1 : 0);
