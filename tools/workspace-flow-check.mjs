#!/usr/bin/env node
// check:workspace-flow — reMona klasik kenar çubuğunda çalışma alanı akışı.
//
// DSH'den öğrenilen davranışın reMona uyarlaması: projesiz coder görevleri
// kalıcı çalışma alanı kayıtlarına göre gruplanır; eksik klasör uyarılır;
// grup katlanır; gruptan yeni görev o yolu miras alır.
//
// Kullanım: node tools/workspace-flow-check.mjs [--quiet] [--keep]
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = require('electron');
const quiet = process.argv.includes('--quiet');
const KEEP = process.argv.includes('--keep');
const PORT = 9506;

const fails = [];
const passes = [];
function ok(label, cond, detail) {
  if (cond) passes.push(label);
  else fails.push({ label, detail: detail === undefined ? '' : String(detail) });
  if (!quiet) console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? ' — ' + String(detail).slice(0, 220) : ''}`);
}
const normTr = (v) => String(v || '').replace(/İ/g, 'i').toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function cdp(args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'cdp.mjs'), ...args], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, CDP_PORT: String(PORT) }, timeout: 30000,
  });
  return { status: r.status, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}
async function wsMenuAction(id, value) {
  const menuSel = '[data-act="wsMenu"][data-ws="' + id + '"]';
  cdp(['eval', "(() => { const b=document.querySelector(" + JSON.stringify(menuSel) + "); if(!b) return 'yok'; b.click(); return 'ok'; })()"]);
  await sleep(500);
  const itemSel = '#modalPick .pick-item[data-value="' + value + '"]';
  cdp(['eval', "(() => { const b=document.querySelector(" + JSON.stringify(itemSel) + "); if(!b) return 'yok'; b.click(); return 'ok'; })()"]);
  await sleep(900);
}
async function waitPage(timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
      if (page) return page;
    } catch { /* henüz */ }
    await sleep(800);
  }
  return null;
}
async function waitBody(needle, timeoutMs) {
  const end = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < end) {
    const r = cdp(['eval', 'document.body ? document.body.innerText : ""']);
    if (r.status === 0) { last = r.out; if (last.includes(needle)) return last; }
    await sleep(800);
  }
  return last;
}
function killTree(pid) {
  try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* yok */ }
}

// Gerçek klasörler: durum denetimi "var" demeli. Eksik yol için klasör YOK.
const wsAlpha = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-ws-alpha-'));
const wsBeta = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-ws-beta-'));
const wsMissing = path.join(os.tmpdir(), 'remona-ws-yok-' + Date.now());
const relinkTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-ws-relink-'));
const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-proje-'));
const projectName = 'Proje Alfa';
const alphaName = path.basename(wsAlpha);
const betaName = path.basename(wsBeta);
const missingName = path.basename(wsMissing);

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-ws-flow-'));
const storeDir = path.join(userData, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const now = Date.now();
const chats = [
  { id: 'c-alpha-1', mode: 'agent', title: 'Alfa görevi', workspace: wsAlpha, messages: [], createdAt: now - 50000, updatedAt: now - 1000 },
  { id: 'c-alpha-2', mode: 'agent', title: 'Alfa ikinci', workspace: wsAlpha, messages: [], createdAt: now - 40000, updatedAt: now - 2000 },
  { id: 'c-beta-1', mode: 'agent', title: 'Beta görevi', workspace: wsBeta, messages: [], createdAt: now - 30000, updatedAt: now - 3000 },
  { id: 'c-missing', mode: 'agent', title: 'Eksik klasör görevi', workspace: wsMissing, messages: [], createdAt: now - 6000, updatedAt: now - 500 },
  { id: 'c-none', mode: 'agent', title: 'Klasörsüz görev', workspace: '', messages: [], createdAt: now - 20000, updatedAt: now - 4000 },
  { id: 'c-chat', mode: 'chat', title: 'Sohbet', workspace: '', messages: [], createdAt: now - 10000, updatedAt: now - 5000 },
];
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  config: { activeScreen: 'agent', workspace: '' }, chats,
  projects: [{ id: 'p1', name: 'Proje Alfa', path: projectRoot, roots: [{ rootPath: projectRoot, isPrimary: true }], pinned: false, pos: 0, createdAt: now, collapsed: false }],
}), 'utf8');

const env = { ...process.env, REMONA_USER_DATA: userData, REMONA_NO_UPDATE_CHECK: '1', REMONA_UI_SURFACE: 'classic', REMONA_UI_LANG: 'tr', REMONA_TEST_PICK_DIRS: relinkTarget };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-3000); });

try {
  console.log('workspace-flow · gerçek pencere');
  const page = await waitPage(120_000);
  ok('klasik pencere açıldı', !!page, stderr.slice(-300));
  if (page) {
    const text = await waitBody('Projeler', 90_000);
    ok('arayüz yüklendi', text.includes('Projeler'), text.replace(/\s+/g, ' ').slice(0, 180));

    const raw = cdp(['eval', `(() => {
      const heads = [...document.querySelectorAll('#chatList .ws-head')];
      return JSON.stringify({
        groups: heads.map((h) => ({
          label: (h.querySelector('.ws-label') || {}).innerText || '',
          ws: h.dataset.wshead || '',
          closed: h.classList.contains('collapsed'),
          chats: h.nextElementSibling && h.nextElementSibling.classList.contains('ws-chats')
            ? h.nextElementSibling.querySelectorAll('.chat-item').length : 0,
        })),
        items: document.querySelectorAll('#chatList .chat-item').length,
        sections: [...document.querySelectorAll('#chatList .cl-section')].map((s) => s.innerText.trim().split('\\n')[0]),
      });
    })()`]).out;
    let dom = {};
    try { dom = JSON.parse(raw); } catch { dom = {}; }
    const groups = dom.groups || [];
    const allLabels = normTr(JSON.stringify(groups));
    ok('üç çalışma alanı grubu var', groups.length === 3, raw);
    ok('grup adları kalıcı kayıttan geliyor', allLabels.includes(normTr(alphaName)) && allLabels.includes(normTr(betaName)), raw);
    ok('grubun kalıcı kimliği var', groups.every((g) => /^ws-[a-z0-9]+$/.test(String(g.ws || ''))), raw);
    ok('alfa grubunda iki görev', groups.some((g) => normTr(g.label).includes(normTr(alphaName)) && g.chats === 2), raw);
    ok('çalışma alanları bölümü başlığı', (dom.sections || []).some((s) => normTr(s).includes(normTr('Çalışma alanları')) || /workspaces/i.test(s)), JSON.stringify(dom.sections));
    // Bölüm başlığı katlanır (projeler gibi); durum config'e yazılır.
    const wsSectionBefore = cdp(['eval', `(() => { const heads=[...document.querySelectorAll('#chatList .proj-head')]; const h=heads.find((x)=>/çalışma alanları|workspaces/i.test(x.innerText)); if(!h) return ''; const t=h.querySelector('[aria-expanded]'); return JSON.stringify({ expanded: t ? t.getAttribute('aria-expanded') : '', count: document.querySelectorAll('#chatList .ws-head').length }); })()`]).out;
    let wsSec = {}; try { wsSec = JSON.parse(wsSectionBefore); } catch { wsSec = {}; }
    ok('çalışma alanları bölümü açık', wsSec.expanded === 'true' && wsSec.count >= 3, wsSectionBefore);
    cdp(['eval', `(() => { const heads=[...document.querySelectorAll('#chatList .proj-head')]; const h=heads.find((x)=>/çalışma alanları|workspaces/i.test(x.innerText)); if(!h) return 'yok'; h.click(); return 'ok'; })()`]);
    await sleep(600);
    const wsClosed = cdp(['eval', `String(document.querySelectorAll('#chatList .ws-head').length)`]).out;
    let cfgClosed = {};
    try { cfgClosed = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { cfgClosed = {}; }
    ok('bölüm katlandı', wsClosed === '0', wsClosed);
    ok('bölüm durumu kalıcı', (cfgClosed.config || {}).wsSectionCollapsed === true, JSON.stringify((cfgClosed.config || {}).wsSectionCollapsed));
    cdp(['eval', `(() => { const heads=[...document.querySelectorAll('#chatList .proj-head')]; const h=heads.find((x)=>/çalışma alanları|workspaces/i.test(x.innerText)); if(!h) return 'yok'; h.click(); return 'ok'; })()`]);
    await sleep(500);
    const wsOpen = cdp(['eval', `String(document.querySelectorAll('#chatList .ws-head').length)`]).out;
    ok('bölüm yeniden açıldı', Number(wsOpen) >= 3, wsOpen);
    // Katlama düğmesi gerçek <button> + aria-expanded: klavye/erişilebilirlik.
    const chevRaw = cdp(['eval', `(() => { const b=document.querySelector('#chatList .ws-head .ws-chev'); if(!b) return ''; return JSON.stringify({ tag: b.tagName, expanded: b.getAttribute('aria-expanded'), label: b.getAttribute('aria-label') }); })()`]).out;
    let chev = {}; try { chev = JSON.parse(chevRaw); } catch { chev = {}; }
    ok('katlama düğmesi gerçek buton', chev.tag === 'BUTTON', chevRaw);
    ok('katlama aria-expanded taşıyor', chev.expanded === 'true' && /grubu/i.test(String(chev.label || '')), chevRaw);
    cdp(['eval', `(() => { const b=document.querySelector('#chatList .ws-head .ws-chev'); if(b) b.click(); return 'ok'; })()`]);
    await sleep(500);
    const chevOff = cdp(['eval', `(() => { const b=document.querySelector('#chatList .ws-head .ws-chev'); return b ? b.getAttribute('aria-expanded') : 'yok'; })()`]).out;
    ok('katlama aria-expanded güncelliyor', chevOff === 'false', chevOff);
    cdp(['eval', `(() => { const b=document.querySelector('#chatList .ws-head .ws-chev'); if(b) b.click(); return 'ok'; })()`]);
    await sleep(400);
    ok('klasörsüz görev Görevler bölümünde', (dom.sections || []).some((s) => /^(görevler|tasks)$/i.test(s)), JSON.stringify(dom.sections));

    // Kalıcı kayıt: store.json'da kimlikli çalışma alanları yazılmalı.
    await sleep(1200);
    let persisted = {};
    try { persisted = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { persisted = {}; }
    const wsRows = Array.isArray(persisted.workspaces) ? persisted.workspaces : [];
    ok('çalışma alanı kayıtları diske yazıldı', wsRows.length >= 3 && wsRows.every((w) => w.id && w.path), JSON.stringify(wsRows).slice(0, 240));

    // Eksik klasör uyarısı: async denetim sonrası başlıkta rozet + pasif +.
    let missRaw = '';
    const missEnd = Date.now() + 10_000;
    while (Date.now() < missEnd) {
      missRaw = cdp(['eval', `(() => { const h=[...document.querySelectorAll('#chatList .ws-head')].find((x)=>String(x.innerText||'').replace(/İ/g,'i').toLowerCase().includes(` + JSON.stringify(normTr(missingName)) + `)); if(!h) return ''; const b=h.querySelector('.ws-missing'); return JSON.stringify({ badge: !!b, title: b ? b.title : '', disabled: !!(h.querySelector('[data-act="newWsTask"]')||{}).disabled }); })()`]).out;
      try { if (missRaw && JSON.parse(missRaw).badge) break; } catch { /* bekle */ }
      await sleep(600);
    }
    let miss = {};
    try { miss = JSON.parse(missRaw); } catch { miss = {}; }
    ok('eksik klasör uyarısı göründü', miss.badge === true && /bulunamadı/i.test(String(miss.title || '')), missRaw);
    ok('eksik klasörde yeni görev düğmesi pasif', miss.disabled === true, missRaw);

    // Yeniden bağla: stub seçici hedef klasörü döndürür; kayıt ve görevler taşınır.
    const missingId = (groups.find((g) => normTr(g.label).includes(normTr(missingName))) || {}).ws;
    await wsMenuAction(missingId, 'relink');
    await sleep(1600);
    let afterRelink = {};
    try { afterRelink = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { afterRelink = {}; }
    const relinked = (afterRelink.workspaces || []).find((w) => String(w.path || '').toLowerCase() === relinkTarget.toLowerCase());
    ok('eksik klasör yeniden bağlandı', !!relinked, JSON.stringify(afterRelink.workspaces || []).slice(0, 240));
    const relinkBadge = cdp(['eval', `(() => { const h=[...document.querySelectorAll('#chatList .ws-head')].find((x)=>String(x.innerText||'').replace(/İ/g,'i').toLowerCase().includes(` + JSON.stringify(path.basename(relinkTarget).toLowerCase()) + `)); if(!h) return JSON.stringify({ heads: [...document.querySelectorAll('#chatList .ws-head')].map((x)=>x.innerText.replace(/\\n/g,' | ')) }); return JSON.stringify({ badge: !!h.querySelector('.ws-missing'), enabled: !(h.querySelector('[data-act="newWsTask"]')||{}).disabled }); })()`]).out;
    let rb = {}; try { rb = JSON.parse(relinkBadge); } catch { rb = {}; }
    ok('yeniden bağlanan klasörde uyarı kalktı', rb.badge === false && rb.enabled === true, relinkBadge);

    // Sabitle: beta kaydı pinned olur ve liste başına geçer.
    const betaId = (groups.find((g) => normTr(g.label).includes(normTr(betaName))) || {}).ws;
    await wsMenuAction(betaId, 'pin');
    await sleep(800);
    let afterPin = {};
    try { afterPin = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { afterPin = {}; }
    const betaRec = (afterPin.workspaces || []).find((w) => w.id === betaId);
    ok('çalışma alanı sabitlendi', !!(betaRec && betaRec.pinned === true), JSON.stringify(betaRec));
    const firstHead = cdp(['eval', `(() => { const h=document.querySelector('#chatList .ws-head .ws-label'); return h ? h.innerText : ''; })()`]).out;
    ok('sabitlenen çalışma alanı listede önce', normTr(firstHead).includes(normTr(betaName)), firstHead);

    // Seçici: kayıtlı çalışma alanlarından biri varsayılan yapılır ve orada görev açılır.
    cdp(['eval', `(() => { const b=document.querySelector('[data-act="pickWorkspace"]'); if(!b) return 'yok'; b.click(); return 'ok'; })()`]);
    await sleep(700);
    const pickRaw = cdp(['eval', `(() => { const m=document.querySelector('#modalPick'); if(!m || m.classList.contains('hidden')) return ''; return JSON.stringify({ title: (document.querySelector('#pickTitle')||{}).innerText||'', items: [...m.querySelectorAll('.pick-item')].map((x)=>({ value: x.dataset.value, text: x.innerText })) }); })()`]).out;
    let pick = {}; try { pick = JSON.parse(pickRaw); } catch { pick = {}; }
    ok('çalışma alanı seçici açıldı', (pick.items || []).length >= 3, pickRaw.slice(0, 200));
    ok('seçicide yeni klasör yolu var', JSON.stringify(pick.items || []).includes('__new__'), pickRaw.slice(0, 160));
    const pickSel = `#modalPick .pick-item[data-value="${betaId}"]`;
    cdp(['eval', `(() => { const b=document.querySelector(${JSON.stringify(pickSel)}); if(!b) return 'yok'; b.click(); return 'ok'; })()`]);
    await sleep(1400);
    let picked = {};
    try { picked = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { picked = {}; }
    ok('seçilen çalışma alanı varsayılan oldu', String((picked.config || {}).workspace || '').toLowerCase() === wsBeta.toLowerCase(), String((picked.config || {}).workspace));
    const topPick = cdp(['eval', `(() => { const el=document.querySelector('#wsLabel'); return el ? el.innerText : ''; })()`]).out;
    ok('seçim üst çubuğa yansıdı', normTr(topPick).includes(normTr(betaName)), topPick);

    // Arşivle / geri getir: grup ana listeden kalkar, arşiv bölümünde görünür.
    const alphaId = (groups.find((g) => normTr(g.label).includes(normTr(alphaName))) || {}).ws;
    await wsMenuAction(alphaId, 'archive');
    await sleep(700);
    let archivedStore = {};
    try { archivedStore = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { archivedStore = {}; }
    const alphaArchived = (archivedStore.workspaces || []).find((w) => w.id === alphaId);
    ok('çalışma alanı arşivlendi', !!(alphaArchived && alphaArchived.archived === true), JSON.stringify(alphaArchived));
    const archSection = cdp(['eval', `(() => [...document.querySelectorAll('#chatList .cl-section')].map((x)=>x.innerText.trim().split('\\n')[0]).join(' | '))()`]).out;
    ok('arşiv bölümü göründü', /ARŞİVLENEN|ARCHIVED/i.test(archSection), archSection);
    await wsMenuAction(alphaId, 'archive');
    await sleep(700);
    let restoredStore = {};
    try { restoredStore = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { restoredStore = {}; }
    const alphaRestored = (restoredStore.workspaces || []).find((w) => w.id === alphaId);
    ok('çalışma alanı geri getirildi', !!(alphaRestored && alphaRestored.archived !== true), JSON.stringify(alphaRestored));


    // Var olan klasörde rozet OLMAMALI.
    const alphaBadge = cdp(['eval', `(() => { const h=[...document.querySelectorAll('#chatList .ws-head')].find((x)=>String(x.innerText||'').replace(/İ/g,'i').toLowerCase().includes(` + JSON.stringify(normTr(alphaName)) + `)); return h ? String(!!h.querySelector('.ws-missing')) : 'yok'; })()`]).out;
    ok('var olan klasörde uyarı yok', alphaBadge === 'false', alphaBadge);

    // Katla: alfa grubunun sohbetleri gizlenir.
    cdp(['eval', `(() => { const h=[...document.querySelectorAll('#chatList .ws-head')].find((x)=>String(x.innerText||'').replace(/İ/g,'i').toLowerCase().includes(` + JSON.stringify(normTr(alphaName)) + `)); if(!h) return 'yok'; h.click(); return 'ok'; })()`]);
    await sleep(600);
    const collapsed = cdp(['eval', `(() => { const h=[...document.querySelectorAll('#chatList .ws-head')].find((x)=>String(x.innerText||'').replace(/İ/g,'i').toLowerCase().includes(` + JSON.stringify(normTr(alphaName)) + `)); return h ? String(h.classList.contains('collapsed')) : 'yok'; })()`]).out;
    ok('grup katlanıyor', collapsed === 'true', collapsed);

    // Gruptan yeni görev: çalışma alanı taslağa ve config'e yazılır.
    cdp(['eval', `(() => { const b=[...document.querySelectorAll('[data-act="newWsTask"]')].find((x)=>String(x.dataset.ws||'').toLowerCase().includes(` + JSON.stringify(normTr(alphaName)) + `)); if(!b || b.disabled) return 'yok'; b.click(); return 'ok'; })()`]);
    await sleep(1500);
    const top = cdp(['eval', `(() => { const el=document.querySelector('#wsLabel'); return el ? el.innerText : ''; })()`]).out;
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { saved = {}; }
    ok('yeni görev çalışma alanını miras aldı', String((saved.config || {}).workspace || '').toLowerCase() === wsAlpha.toLowerCase(), String((saved.config || {}).workspace));
    ok('üst çubuk çalışma alanını gösteriyor', normTr(top).includes(normTr(alphaName)), top);

    // Sohbeti başka çalışma alanına taşı (sağ tık menüsü → seçici).
    cdp(['eval', `(() => { const el=document.querySelector('.chat-item[data-id="c-beta-1"]'); if(!el) return 'yok'; el.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:320})); return 'ok'; })()`]);
    await sleep(600);
    const menuRaw = cdp(['eval', `(() => { const m=document.querySelector('#ctxMenu'); return m && !m.hidden ? m.innerText.replace(/\\n/g,' | ') : ''; })()`]).out;
    ok('sohbet menüsü açıldı', /çalışma alanına taşı/i.test(menuRaw), menuRaw.slice(0, 200));
    const menuBtns = cdp(['eval', `(() => JSON.stringify([...document.querySelectorAll('#ctxMenu button[data-ctx-act]')].map((b)=>b.dataset.ctxAct+':'+b.innerText.trim())))()`]).out;
    ok('menüde taşıma eylemi var', /moveWs:/.test(menuBtns), menuBtns.slice(0,240));
    cdp(['eval', `(() => { const b=document.querySelector('#ctxMenu button[data-ctx-act="moveWs"]'); if(!b) return 'yok'; b.click(); return 'ok'; })()`]);
    await sleep(700);
    const moveOpen = cdp(['eval', `(() => { const m=document.querySelector('#modalPick'); if(!m || m.classList.contains('hidden')) return ''; return m.innerText.replace(/\\n/g,' | ').slice(0,240); })()`]).out;
    ok('taşıma seçicisi açıldı', /çalışma alanına taşı/i.test(moveOpen), moveOpen);
    const moveSel = `#modalPick .pick-item[data-value="${alphaId}"]`;
    cdp(['eval', `(() => { const b=document.querySelector(${JSON.stringify(moveSel)}); if(!b) return 'yok'; b.click(); return 'ok'; })()`]);
    await sleep(1000);
    let movedStore = {};
    try { movedStore = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { movedStore = {}; }
    const movedChat = (movedStore.chats || []).find((c) => c.id === 'c-beta-1');
    ok('sohbet çalışma alanına taşındı', !!(movedChat && String(movedChat.workspace || '').toLowerCase() === wsAlpha.toLowerCase()), JSON.stringify(movedChat && movedChat.workspace));
    const afterMoveHeads = cdp(['eval', `(() => [...document.querySelectorAll('#chatList .ws-head .ws-label')].map((x)=>x.innerText.replace(/\\n/g,' ')).join(' | '))()`]).out;
    ok('taşınan sohbet yeni grupta', normTr(afterMoveHeads).includes(normTr(alphaName)), afterMoveHeads);

    // Yeniden adlandır: yalnız görünen başlık değişir.
    await wsMenuAction(alphaId, 'rename');
    await sleep(400);
    cdp(['eval', `(() => { const i=document.querySelector('#askInput'); if(i){ i.value='Alfa Atölyesi'; i.dispatchEvent(new Event('input',{bubbles:true})); } const b=document.querySelector('#askOk'); if(b) b.click(); return 'ok'; })()`]);
    await sleep(900);
    let renamedStore = {};
    try { renamedStore = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { renamedStore = {}; }
    const alphaRenamed = (renamedStore.workspaces || []).find((w) => w.id === alphaId);
    ok('çalışma alanı yeniden adlandırıldı', !!(alphaRenamed && alphaRenamed.title === 'Alfa Atölyesi'), JSON.stringify(alphaRenamed && alphaRenamed.title));
    const renamedHeads = cdp(['eval', `(() => [...document.querySelectorAll('#chatList .ws-head .ws-label')].map((x)=>x.innerText).join(' | '))()`]).out;
    ok('yeni ad grupta görünüyor', normTr(renamedHeads).includes(normTr('Alfa Atölyesi')), renamedHeads);
    // Proje kökleri de seçicide: seçim proje görevi olarak açılır.
    cdp(['eval', `(() => { const b=document.querySelector('[data-act="pickWorkspace"]'); if(b) b.click(); return 'ok'; })()`]);
    await sleep(600);
    const projPickRaw = cdp(['eval', `(() => { const m=document.querySelector('#modalPick'); if(!m || m.classList.contains('hidden')) return ''; return JSON.stringify([...m.querySelectorAll('.pick-item')].map((x)=>({ value: x.dataset.value, text: x.innerText.replace(/\\n/g,' | ') }))); })()`]).out;
    let projItems = []; try { projItems = JSON.parse(projPickRaw); } catch { projItems = []; }
    const projectItem = projItems.find((x) => /proje/i.test(String(x.text || '')) && normTr(x.text).includes(normTr(path.basename(projectRoot))));
    ok('seçicide proje kökü var', !!projectItem, projPickRaw.slice(0, 240));
    if (projectItem) {
      cdp(['eval', `(() => { const b=[...document.querySelectorAll('#modalPick .pick-item')].find((x)=>/proje/i.test(x.innerText) && String(x.innerText||'').replace(/İ/g,'i').toLowerCase().includes(` + JSON.stringify(path.basename(projectRoot).toLowerCase()) + `)); if(!b) return 'yok'; b.click(); return 'ok'; })()`]);
      await sleep(1200);
      let projStore = {};
      try { projStore = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { projStore = {}; }
      ok('proje kökü varsayılan oldu', String((projStore.config || {}).workspace || '').toLowerCase() === projectRoot.toLowerCase(), String((projStore.config || {}).workspace));
      const projTop = cdp(['eval', `(() => { const el=document.querySelector('#wsLabel'); return el ? el.innerText : ''; })()`]).out;
      ok('proje kökü üst çubukta', normTr(projTop).includes(normTr(path.basename(projectRoot))), projTop);
      // Alfa'ya geri dön (ekran görüntüsü ve son durum).
      cdp(['eval', `(() => { const b=document.querySelector('[data-act="pickWorkspace"]'); if(b) b.click(); return 'ok'; })()`]);
      await sleep(600);
      const backSel = `#modalPick .pick-item[data-value="${alphaId}"]`;
      cdp(['eval', `(() => { const b=document.querySelector(${JSON.stringify(backSel)}); if(!b) return 'yok'; b.click(); return 'ok'; })()`]);
      await sleep(900);
    }
    // Ctrl+Shift+W çalışma alanı seçicisini açar (pencere kapanmaz).
    cdp(['key', 'ctrl+shift+w']);
    await sleep(600);
    const shortcutPick = cdp(['eval', `(() => { const m=document.querySelector('#modalPick'); return String(!!m && !m.classList.contains('hidden')); })()`]).out;
    ok('Ctrl+Shift+W seçiciyi açtı', shortcutPick === 'true', shortcutPick);
    cdp(['key', 'Escape']);
    await sleep(400);
    const shortcutClosed = cdp(['eval', `(() => { const m=document.querySelector('#modalPick'); return String(!!m && m.classList.contains('hidden')); })()`]).out;
    ok('Esc seçiciyi kapattı', shortcutClosed === 'true', shortcutClosed);
    // Komut paletinden de çalışma alanı seçici.
    cdp(['key', 'ctrl+p']);
    await sleep(500);
    cdp(['eval', `(() => { const i=document.querySelector('.pal-input'); if(!i) return 'yok'; i.value='çalışma alanı'; i.dispatchEvent(new Event('input',{bubbles:true})); return 'ok'; })()`]);
    await sleep(500);
    const palRaw = cdp(['eval', `(() => { const l=document.querySelector('.pal-list'); return l ? l.innerText.replace(/\\n/g,' | ') : ''; })()`]).out;
    ok('palette çalışma alanı komutu var', /Çalışma alanı seç/i.test(palRaw), palRaw.slice(0, 200));
    // Palet öğesine tıklama ile seçicinin açılması: tıklama paletin kendi
    // yeniden çizimiyle yarışabildiği için sabit bekleme yerine YOKLA
    // (ölçüldü: 600 ms bazı koşularda yetmiyordu → kapı sebepsiz kırmızı).
    let palPick = 'false';
    for (let attempt = 0; attempt < 3; attempt++) {
      cdp(['eval', `(() => { const it=[...document.querySelectorAll('.pal-item')].find((x)=>/Çalışma alanı seç/i.test(x.innerText)); if(!it) return 'yok'; it.click(); return 'ok'; })()`]);
      const end = Date.now() + 1500;
      while (Date.now() < end) {
        palPick = cdp(['eval', `(() => { const m=document.querySelector('#modalPick'); return String(!!m && !m.classList.contains('hidden')); })()`]).out;
        if (palPick === 'true') break;
        await sleep(150);
      }
      if (palPick === 'true') break;
    }
    ok('palet komutu seçiciyi açtı', palPick === 'true', palPick);
    cdp(['key', 'Escape']);
    await sleep(400);
    const shot = path.join('artifacts', 'workspace-flow.png');
    cdp(['shot', shot]);
    ok('ekran görüntüsü', fs.existsSync(path.join(ROOT, shot)));
  }
} finally {
  killTree(child.pid);
  await sleep(1200);
  if (!KEEP) { try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* kilitli */ } }
  for (const d of [wsAlpha, wsBeta, relinkTarget, projectRoot]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* kilitli */ } }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\nworkspace-flow: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 200) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\nworkspace-flow: PASS · ${total}/${total} iddia · kayıt + gruplama + eksik klasör + miras`);
}
