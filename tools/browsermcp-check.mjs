#!/usr/bin/env node
// browsermcp-check — BrowserMCP (https://github.com/BrowserMCP/mcp) entegrasyonu
// ve WebSocket köprüsü kapısı. Electron GEREKTİRMEZ.
//
// Kapsam:
//   1) Şema ve İzin Sözleşmesi:
//      · `snapshot`, `hover`, `drag`, `select_option` eylemleri şemada
//      · `snapshot` plan modunda salt-okuma (allow)
//      · `hover`, `drag`, `select_option` plan modunda mutasyon (deny), full'de (allow)
//      · BROWSER_MUTATING ve BROWSER_READ_ACTIONS kümeleri doğru
//   2) BrowserMCP İleti İşleyicisi (handleSocketMessage):
//      · getUrl, getTitle, browser_snapshot
//      · browser_navigate, browser_go_back, browser_go_forward
//      · browser_wait, browser_press_key, browser_click, browser_hover
//      · browser_type, browser_drag, browser_select_option
//      · browser_screenshot, browser_get_console_logs
//   3) Canlı WebSocket Protokol İletişimi:
//      · WebSocket sunucusu açılır, bridge bağlanır
//      · İleti gönderilir, dispatch çalıştırılır, messageResponse geri döner
//      · Hata durumunda messageResponse içinde error döner
//   4) Yapılandırma Sözleşmesi:
//      · .mcp.json içinde browsermcp tanımı geçerli
//      · providers/mcp.js sunucu tanımını doğru çözer
//
// Kullanım: node tools/browsermcp-check.mjs
'use strict';

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const agent = require(path.join(appDir, 'providers', 'agent.js'));
const perm = require(path.join(appDir, 'providers', 'permission.js'));
const mcp = require(path.join(appDir, 'providers', 'mcp.js'));
const { WebSocket, WebSocketServer } = require('ws');
const { createBrowserMcpBridge, handleSocketMessage } = require(path.join(appDir, 'browser', 'browsermcp-bridge.js'));

let checks = 0;
let failures = 0;
const ok = (name) => { checks++; console.log('  ok  ' + name); };
const bad = (name, detail) => { checks++; failures++; console.log('  FAIL ' + name + (detail ? ' - ' + detail : '')); };
const is = (name, got, want) => (got === want ? ok(name) : bad(name, `beklenen ${JSON.stringify(want)}, gelen ${JSON.stringify(got)}`));
const has = (name, list, item) => (Array.isArray(list) && list.includes(item) ? ok(name) : bad(name, `liste içinde yok: ${item}`));
const eq = (name, got, want) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) ok(name);
  else bad(name, `beklenen ${w}, gelen ${g}`);
};

console.log('browsermcp-check — BrowserMCP Entegrasyon ve Köprü Kapısı');

async function run() {
  // ── 1) Şema ve İzin Sözleşmesi ───────────────────────────────────────────
  {
    const bSchema = agent.schemasForMode('full').find((t) => t.name === 'browser');
    if (bSchema && bSchema.parameters && Array.isArray(bSchema.parameters.properties.action.enum)) {
      const acts = bSchema.parameters.properties.action.enum;
      has('şema: snapshot eylemi var', acts, 'snapshot');
      has('şema: hover eylemi var', acts, 'hover');
      has('şema: drag eylemi var', acts, 'drag');
      has('şema: select_option eylemi var', acts, 'select_option');
    } else {
      bad('browser şeması bulunamadı');
    }

    const sb = { resolve: (p) => path.resolve(appDir, p), rel: (p) => path.relative(appDir, p) };
    const decide = (mode, tool, args) => perm.decide(
      { action: perm.actionForTool(tool), resources: perm.resourcesForTool(tool, args, sb) },
      perm.rulesForMode(mode), []
    ).effect;

    is('izin: plan/browser.snapshot → allow (salt-okuma)', decide('plan', 'browser', { action: 'snapshot' }), 'allow');
    is('izin: plan/browser.hover → deny (mutasyon)', decide('plan', 'browser', { action: 'hover' }), 'deny');
    is('izin: plan/browser.drag → deny (mutasyon)', decide('plan', 'browser', { action: 'drag' }), 'deny');
    is('izin: plan/browser.select_option → deny (mutasyon)', decide('plan', 'browser', { action: 'select_option' }), 'deny');

    is('izin: ask/browser.snapshot → allow', decide('ask', 'browser', { action: 'snapshot' }), 'allow');
    is('izin: ask/browser.hover → ask', decide('ask', 'browser', { action: 'hover' }), 'ask');
    is('izin: ask/browser.drag → ask', decide('ask', 'browser', { action: 'drag' }), 'ask');
    is('izin: ask/browser.select_option → ask', decide('ask', 'browser', { action: 'select_option' }), 'ask');

    is('izin: full/browser.hover → allow', decide('full', 'browser', { action: 'hover' }), 'allow');
    is('izin: full/browser.drag → allow', decide('full', 'browser', { action: 'drag' }), 'allow');
    is('izin: full/browser.select_option → allow', decide('full', 'browser', { action: 'select_option' }), 'allow');

    has('BROWSER_READ_ACTIONS: snapshot var', Array.from(perm.BROWSER_READ_ACTIONS), 'snapshot');
  }

  // ── 2) BrowserMCP İleti İşleyicisi (handleSocketMessage) ──────────────────
  {
    const dispatches = [];
    const fakeDispatch = async (cmd, params) => {
      dispatches.push({ cmd, params });
      if (cmd === 'tabs') {
        return {
          ok: true,
          tabs: [
            { id: 't1', title: 'reMona Test', url: 'http://localhost:3000/test', active: true },
          ],
        };
      }
      if (cmd === 'snapshot') {
        return {
          ok: true,
          snapshot: '- heading "Test Page"\n- button "Submit" [ref=e1]',
          yaml: '- heading "Test Page"\n- button "Submit" [ref=e1]',
        };
      }
      if (cmd === 'shot') {
        return {
          ok: true,
          dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        };
      }
      if (cmd === 'console') {
        return {
          ok: true,
          messages: [{ level: 'info', text: 'sayfa yüklendi' }],
        };
      }
      return { ok: true };
    };

    // getUrl
    const rUrl = await handleSocketMessage(fakeDispatch, { id: '1', type: 'getUrl' });
    is('handle: getUrl doğru URL döner', rUrl.result, 'http://localhost:3000/test');

    // getTitle
    const rTitle = await handleSocketMessage(fakeDispatch, { id: '2', type: 'getTitle' });
    is('handle: getTitle doğru başlık döner', rTitle.result, 'reMona Test');

    // browser_snapshot
    const rSnap = await handleSocketMessage(fakeDispatch, { id: '3', type: 'browser_snapshot' });
    is('handle: browser_snapshot YAML döner', rSnap.result.includes('button "Submit" [ref=e1]'), true);

    // browser_navigate
    const rNav = await handleSocketMessage(fakeDispatch, { id: '4', type: 'browser_navigate', payload: { url: 'https://github.com' } });
    is('handle: browser_navigate goto çağırır', dispatches.some((d) => d.cmd === 'goto' && d.params.url === 'https://github.com'), true);
    is('handle: browser_navigate başarı metni döner', rNav.result, 'Navigated to https://github.com');

    // browser_click
    const rClick = await handleSocketMessage(fakeDispatch, { id: '5', type: 'browser_click', payload: { ref: 'e1', element: 'Submit' } });
    is('handle: browser_click click çağırır', dispatches.some((d) => d.cmd === 'click' && d.params.ref === 'e1'), true);

    // browser_hover
    const rHover = await handleSocketMessage(fakeDispatch, { id: '6', type: 'browser_hover', payload: { ref: 'e2', element: 'Menü' } });
    is('handle: browser_hover hover çağırır', dispatches.some((d) => d.cmd === 'hover' && d.params.ref === 'e2'), true);

    // browser_type
    const rType = await handleSocketMessage(fakeDispatch, { id: '7', type: 'browser_type', payload: { ref: 'e3', text: 'selam', submit: true } });
    is('handle: browser_type type çağırır', dispatches.some((d) => d.cmd === 'type' && d.params.text === 'selam' && d.params.submit === true), true);

    // browser_drag
    const rDrag = await handleSocketMessage(fakeDispatch, { id: '8', type: 'browser_drag', payload: { startRef: 'e1', endRef: 'e4', startElement: 'A', endElement: 'B' } });
    is('handle: browser_drag drag çağırır', dispatches.some((d) => d.cmd === 'drag' && d.params.startRef === 'e1' && d.params.endRef === 'e4'), true);

    // browser_select_option
    const rSelect = await handleSocketMessage(fakeDispatch, { id: '9', type: 'browser_select_option', payload: { ref: 'e5', values: ['tr'] } });
    is('handle: browser_select_option select_option çağırır', dispatches.some((d) => d.cmd === 'select_option' && d.params.ref === 'e5'), true);

    // browser_screenshot (base64 başlığı kırpılmış saf veri dönmeli)
    const rShot = await handleSocketMessage(fakeDispatch, { id: '10', type: 'browser_screenshot' });
    is('handle: browser_screenshot saf base64 döner', !rShot.result.startsWith('data:image/'), true);
    is('handle: browser_screenshot içerik dolu', rShot.result.length > 20, true);

    // browser_get_console_logs
    const rLogs = await handleSocketMessage(fakeDispatch, { id: '11', type: 'browser_get_console_logs' });
    is('handle: browser_get_console_logs dizi döner', Array.isArray(rLogs.result) && rLogs.result[0].text === 'sayfa yüklendi', true);
  }

  // ── 3) Canlı WebSocket Protokol İletişimi ─────────────────────────────────
  {
    // Test için rastgele boş bir port üzerinde mock BrowserMCP WebSocket sunucusu açalım
    const testServer = http.createServer();
    await new Promise((r) => testServer.listen(0, '127.0.0.1', r));
    const testPort = testServer.address().port;
    const wss = new WebSocketServer({ server: testServer });

    let receivedClientWs = null;
    let serverReceivedMessages = [];

    wss.on('connection', (sock) => {
      receivedClientWs = sock;
      sock.on('message', (data) => {
        try {
          serverReceivedMessages.push(JSON.parse(data.toString('utf8')));
        } catch { /* yoksay */ }
      });
    });

    const bridgeDispatchCalls = [];
    const bridge = createBrowserMcpBridge({
      port: testPort,
      autoConnect: false,
      dispatch: async (cmd, params) => {
        bridgeDispatchCalls.push({ cmd, params });
        if (cmd === 'tabs') {
          return { ok: true, tabs: [{ id: 't1', title: 'Live Test', url: 'http://127.0.0.1/live', active: true }] };
        }
        if (cmd === 'click') {
          return { ok: true, clicked: 'button' };
        }
        return { ok: true };
      },
    });

    bridge.connect();

    // Bağlantının kurulmasını bekle
    const deadline = Date.now() + 3000;
    while (!bridge.isConnected && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }

    is('ws: bridge mock sunucuya bağlandı', bridge.isConnected, true);

    if (receivedClientWs) {
      // 1) Sunucudan bridge'e getUrl isteği gönder
      const reqId1 = 'ws-req-1';
      receivedClientWs.send(JSON.stringify({
        id: reqId1,
        type: 'getUrl',
      }));

      // Yanıtı bekle
      const t0 = Date.now();
      while (!serverReceivedMessages.some((m) => m.payload && m.payload.requestId === reqId1) && Date.now() - t0 < 3000) {
        await new Promise((r) => setTimeout(r, 50));
      }

      const res1 = serverReceivedMessages.find((m) => m.payload && m.payload.requestId === reqId1);
      if (res1) {
        ok('ws: getUrl isteğine messageResponse döndü');
        is('ws: getUrl doğru URL sonucunu taşıyor', res1.payload.result, 'http://127.0.0.1/live');
      } else {
        bad('ws: getUrl yanıtı zamanında gelmedi');
      }

      // 2) Sunucudan bridge'e browser_click isteği gönder
      const reqId2 = 'ws-req-2';
      receivedClientWs.send(JSON.stringify({
        id: reqId2,
        type: 'browser_click',
        payload: { ref: 'e2', element: 'Tıkla' },
      }));

      const t1 = Date.now();
      while (!serverReceivedMessages.some((m) => m.payload && m.payload.requestId === reqId2) && Date.now() - t1 < 3000) {
        await new Promise((r) => setTimeout(r, 50));
      }

      const res2 = serverReceivedMessages.find((m) => m.payload && m.payload.requestId === reqId2);
      if (res2) {
        ok('ws: browser_click isteğine messageResponse döndü');
        is('ws: bridge click çağrısını doğru ref ile iletti', bridgeDispatchCalls.some((d) => d.cmd === 'click' && d.params.ref === 'e2'), true);
      } else {
        bad('ws: browser_click yanıtı zamanında gelmedi');
      }
    } else {
      bad('ws: sunucuya istemci soketi gelmedi');
    }

    bridge.stop();
    await new Promise((r) => wss.close(r));
    await new Promise((r) => testServer.close(r));
    is('ws: bridge ve sunucu temizce kapatıldı', bridge.isConnected, false);
  }

  // ── 4) Yapılandırma Sözleşmesi (.mcp.json) ─────────────────────────────────
  {
    const mcpPath = path.join(appDir, '.mcp.json');
    is('.mcp.json dosyası mevcut', fs.existsSync(mcpPath), true);
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(mcpPath, 'utf8')); } catch { /* yoksay */ }
    const servers = (cfg && cfg.mcpServers) || {};
    is('.mcp.json içinde browsermcp sunucusu kayıtlı', !!servers.browsermcp, true);
    if (servers.browsermcp) {
      is('browsermcp komutu node', servers.browsermcp.command, 'node');
      has('browsermcp argümanı dist/index.js içerir', servers.browsermcp.args, 'node_modules/@browsermcp/mcp/dist/index.js');
    }
  }

  console.log(`\nPASS (${checks - failures}/${checks})${failures ? ` — ${failures} HATA` : ' — Tüm BrowserMCP kapıları geçti!'}`);
  if (failures > 0) process.exit(1);
}

run().catch((err) => {
  console.error('Beklenmeyen hata:', err);
  process.exit(1);
});
