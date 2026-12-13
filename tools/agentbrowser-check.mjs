#!/usr/bin/env node
// agentbrowser-check - AJAN tarafının ortam araçları sözleşmesi
// (browser + computer). Electron GEREKTİRMEZ.
//
// Bu kapı, canlı tarayıcı paneline/masaüstüne DOKUNMAZ. Tarayıcı kanalı
// sahte bir dispatch'le, masaüstü yüzeyi de sahte bir "desk" nesnesiyle
// değiştirilir; sınanan şey uygulamanın kendisi: araç listesi, izin kararı,
// plan modu reddi, kapsam bağlama, çıktı biçimi, görsel taşıma ve bütçe.
//
// Kapsam:
//   1) Araç listesi: browser her modda; computer yalnız ayar+açık izin
//   2) Sistem istemi: ortam araçları sözleşmesi yalnız AÇIKken anlatılıyor
//   3) İzin: plan okur/değiştirmez · ask değişiklikte sorar · full serbest
//   4) Kalıcı izin: "her zaman izin ver" EYLEME yazılır (tüm bilgisayar değil)
//   5) Yürütme: kapsam (chat) bağlanır, plan modu mutasyonu reddeder,
//      state okunur okuma biçimine çevrilir, shot görsel taşır,
//      görselsiz modelde görsel YOK + açıklama gelir
//   6) Ekran görüntüsü bütçesi: koşu tavanı + geçmiş budama + iki protokol
//   7) GÖRÜNÜRLÜK: ajan karesi ekrana çıkmaz, bildirim yeter
//
// Kullanım: node tools/agentbrowser-check.mjs
'use strict';

import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const agent = require(path.join(appDir, 'providers', 'agent.js'));
const perm = require(path.join(appDir, 'providers', 'permission.js'));

let checks = 0;
let failures = 0;
const ok = (name) => { checks++; console.log('  ok  ' + name); };
const bad = (name, detail) => { checks++; failures++; console.log('  FAIL ' + name + (detail ? ' - ' + detail : '')); };
const is = (name, got, want) => (got === want ? ok(name) : bad(name, `beklenen ${JSON.stringify(want)}, gelen ${JSON.stringify(got)}`));
const has = (name, list, item) => (Array.isArray(list) && list.includes(item) ? ok(name) : bad(name, `liste içinde yok: ${item}`));
const hasNot = (name, list, item) => (Array.isArray(list) && !list.includes(item) ? ok(name) : bad(name, `liste içinde VAR olmamalıydı: ${item}`));
const hasText = (name, text, needle) => (String(text || '').includes(needle) ? ok(name) : bad(name, `metinde yok: ${JSON.stringify(needle)}`));
const lacksText = (name, text, needle) => (!String(text || '').includes(needle) ? ok(name) : bad(name, `metinde OLMAMALIYDI: ${JSON.stringify(needle)}`));
// eq2 — JSON derin karşılaştırma (dizi/sayı/bool fark etmez: tek kural).
const eq2 = (name, got, want) => {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) ok(name);
  else bad(name, `beklenen ${w}, gelen ${g}`);
};

console.log('agentbrowser-check');

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-envtools-'));

// ── 1) araç listesi ─────────────────────────────────────────────────────────
{
  const names = agent.schemasForMode ? null : null;
  const list = (mode, opts) => agent.toolNamesForMode(mode, opts);
  has('browser her modda sunulur (plan)', list('plan'), 'browser');
  has('browser her modda sunulur (build)', list('build'), 'browser');
  has('browser her modda sunulur (ask)', list('ask'), 'browser');
  has('browser her modda sunulur (full)', list('full'), 'browser');
  hasNot('computer kapalıyken sunulmaz (varsayılan)', list('full'), 'computer');
  hasNot('computer kapalıyken ask modunda da yok', list('ask', { computer: true }), 'computer');
  hasNot('computer build modunda sunulmaz', list('build', { computer: true }), 'computer');
  has('computer full + ayar açık → sunulur', list('full', { computer: true }), 'computer');
  const names2 = agent.schemasForMode('full', { computer: true }).map((t) => t.name);
  has('computer şeması full modda var', names2, 'computer');
  hasNot('computer şeması ask modunda yok', agent.schemasForMode('ask', { computer: true }).map((t) => t.name), 'computer');
  const bSchema = agent.schemasForMode('full').find((t) => t.name === 'browser');
  if (bSchema && bSchema.parameters && Array.isArray(bSchema.parameters.properties.action.enum)) {
    const acts = bSchema.parameters.properties.action.enum;
    for (const need of ['state', 'text', 'shot', 'click', 'type', 'goto', 'wait_for', 'tabs']) {
      has(`browser şeması: ${need} eylemi`, acts, need);
    }
    hasNot('browser şemasında plan dışı araç yok', acts, 'bash');
  } else bad('browser şeması bulunamadı');
}

// ── 2) sistem istemi ────────────────────────────────────────────────────────
{
  const sys = (mode, opts) => agent.buildSystemPrompt(workspace, mode, opts);
  const closed = sys('full', {});
  lacksText('istem: kapalıyken computer sözleşmesi yok', closed, 'computer tool drives the real desktop');
  hasText('istem: kapalıyken "computer-use yok" uyarısı var', closed, 'computer-use');
  const open = sys('full', { computer: true });
  hasText('istem: açıkken computer sözleşmesi anlatılıyor', open, 'computer tool drives the real desktop');
  if (/browser tool drives the application/.test(sys('plan', {}))) ok('istem: browser sözleşmesi plan modunda da anlatılıyor');
  else bad('istem: browser sözleşmesi plan modunda yok');
  const askClosed = sys('ask', {});
  if (askClosed.includes('"computer-use"') === false) ok('istem: ask modunda computer listede değil');
}

// ── 3) izin kararları ───────────────────────────────────────────────────────
{
  const sb = { resolve: (p) => path.resolve(workspace, p), rel: (p) => path.relative(workspace, p) };
  const decide = (mode, tool, args) => perm.decide(
    { action: perm.actionForTool(tool), resources: perm.resourcesForTool(tool, args, sb) },
    perm.rulesForMode(mode), []
  ).effect;

  is('izin: plan/browser.state → allow', decide('plan', 'browser', { action: 'state' }), 'allow');
  is('izin: plan/browser.click → deny', decide('plan', 'browser', { action: 'click' }), 'deny');
  is('izin: plan/browser.type → deny', decide('plan', 'browser', { action: 'type' }), 'deny');
  is('izin: ask/browser.click → ask', decide('ask', 'browser', { action: 'click' }), 'ask');
  is('izin: ask/browser.state → allow', decide('ask', 'browser', { action: 'state' }), 'allow');
  is('izin: ask/browser.eval → ask', decide('ask', 'browser', { action: 'eval' }), 'ask');
  is('izin: full/browser.click → allow', decide('full', 'browser', { action: 'click' }), 'allow');
  is('izin: full/computer.mouse_click → allow', decide('full', 'computer', { action: 'mouse_click' }), 'allow');
  is('izin: ask/computer.type_text → ask', decide('ask', 'computer', { action: 'type_text' }), 'ask');
  is('izin: ask/computer.screen_info → allow', decide('ask', 'computer', { action: 'screen_info' }), 'allow');
  is('izin: build/browser.click → allow', decide('build', 'browser', { action: 'click' }), 'allow');

  // GÖRÜNÜRLÜK SÖZLEŞMESİ — ajanın karesi ekrana çıkmaz, bildirim yeter. Kare
  // yine de ALINIR, bu yüzden izin kapısı her modda serbest olmalı (full erişim
  // özellikle sorgusuz). Sayfayı değiştiren eylemler ise kriteri bozmaz.
  for (const m of ['plan', 'build', 'ask', 'full']) {
    is(`izin: ${m}/browser.shot → allow`, decide(m, 'browser', { action: 'shot' }), 'allow');
    is(`izin: ${m}/browser.full_page → allow`, decide(m, 'browser', { action: 'full_page' }), 'allow');
  }
  is('izin: full/browser.shot → sorgusuz (ask değil)', decide('full', 'browser', { action: 'shot' }) !== 'ask', true);
  // Kriter hâlâ ayrışıyor: kare okuma, gezinme değiştirmedir.
  is('izin: ask/browser.click → hâlâ ask', decide('ask', 'browser', { action: 'click' }), 'ask');

  // Kaynak üretimi: dış dünyaya giden eylemler hedef host'u taşır.
  eq2('kaynak: goto host taşır', perm.resourcesForTool('browser', { action: 'goto', url: 'https://github.com/a/b' }, sb), ['goto:github.com']);
  eq2('kaynak: okuma eylemi "read"', perm.resourcesForTool('browser', { action: 'shot' }, sb), ['read']);
  eq2('kaynak: bilgisayar okuma "read"', perm.resourcesForTool('computer', { action: 'screenshot' }, sb), ['read']);
  eq2('kaynak: bilgisayar eylem adı', perm.resourcesForTool('computer', { action: 'mouse_scroll' }, sb), ['mouse_scroll']);
  // Sır girmemeli: URL'de kullanıcı/token varsa kaynağa düşmez.
  eq2('kaynak: URL yolu ve sırları taşımaz', perm.resourcesForTool('browser', { action: 'goto', url: 'https://x.test/p/a?token=SECRET' }, sb), ['goto:x.test']);

  // Kalıcı izin: eyleme yazılır, joker DEĞİL.
  eq2('kalıcı izin: tıklama eylemine yazılır', perm.saveForTool('browser', { action: 'click' }, sb), ['click']);
  eq2('kalıcı izin: host varsa eylem adı yazılır', perm.saveForTool('browser', { action: 'goto', url: 'https://x.test/' }, sb), ['goto']);
  eq2('kalıcı izin: okuma eylemi joker değil', perm.saveForTool('computer', { action: 'screenshot' }, sb), ['read']);
}

// ── 4-6) yürütme ────────────────────────────────────────────────────────────
// Bu bölüm executeTool'ı dolaylı olarak sınar: sahte kanal + sahte masaüstü
// verilir, ajanın biçimlendirme/kapı/bütçe kararları ölçülür.
const calls = [];
const fakeBrowser = async (cmd, params) => {
  calls.push({ cmd, params });
  switch (cmd) {
    case 'state':
      return {
        ok: true, scope: params.chat, tab: 't1', url: 'https://ornek.test',
        title: 'Örnek', device: 'desktop',
        elements: [
          { ref: 'e1', tag: 'button', label: 'Gönder' },
          { ref: 'e2', tag: 'input', type: 'text', label: 'ad', value: 'x' },
        ],
        text: 'Merhaba dünya',
      };
    case 'shot':
      return { ok: true, tab: 't1', title: 'Örnek', path: 'C:/shots/a.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
    case 'click':
      return { ok: true, tab: 't1', url: 'https://ornek.test/x', clicked: 'button' };
    case 'tabs':
      return { ok: true, tabs: [{ id: 't1', active: true, title: 'Örnek', url: 'https://ornek.test' }] };
    case 'text':
      return { ok: true, text: 'görünür metin' };
    case 'network':
      return { ok: true, scope: params.chat, total: 0, requests: [] };
    case 'cookies':
      return { ok: true, scope: params.chat, cookies: [] };
    case 'upload':
      return { ok: true, tab: 't1', files: (params.files || []).length };
    default:
      return { ok: false, error: 'bilinmeyen komut ' + cmd };
  }
};

const fakeDesk = {
  supported: true,
  stop() {},
  async screenInfo() {
    return { screen: { x: 0, y: 0, width: 1920, height: 1080, monitors: [] }, cursor: { x: 10, y: 20 }, activeWindow: 'Not Defteri' };
  },
  async listWindows() { return [{ handle: 7, pid: 1, title: 'Not Defteri' }]; },
  async capture() {
    return {
      mime: 'image/png', ext: 'png', note: '', width: 8, height: 8, region: { x: 0, y: 0, width: 8, height: 8 },
      screen: { x: 0, y: 0, width: 1920, height: 1080, monitors: [] }, cursor: { x: 0, y: 0 },
      data: Buffer.from('89504e470d0a1a0a', 'hex'),
    };
  },
  async mouseMove(x, y) { return { x, y }; },
  async mouseClick(x, y, o) { return { where: { x, y }, button: (o && o.button) || 'left', clicks: (o && o.clicks) || 1 }; },
  async mouseDrag(x, y, tx, ty) { return { from: { x, y }, to: { x: tx, y: ty }, button: 'left' }; },
  async mouseScroll(x, y, dx, dy) { return { dx, dy, where: { x, y } }; },
  async typeText(t) { return { chars: String(t).length }; },
  async keyPress(k) { return { key: k, presses: 1 }; },
  async keyHotkey(k) { return { keys: k }; },
  async windowOp(a, t) { return { action: a, handle: 0, title: (t && t.title) || '' }; },
  async clipboardGet() { return 'pano'; },
  async clipboardSet(t) { return { chars: String(t).length }; },
  async launch(t) { return { target: t }; },
};

// executeTool dışa açık değil; ajanın YÜRÜTÜCÜLERİ sözleşmeyi doğrudan
// sunmasın diye burada koşu üzerinden sınanır. Bunun için runLocalAgent'a
// sahte bir model ucu kuruyoruz.
{
  // Yürütme sözleşmesi: sahte uç, tek turda bir araç çağrısı yapar.
  const provider = {
    id: 'test', name: 'Test', kind: 'openai', baseUrl: 'http://127.0.0.1:1', key: 'k',
    models: [{ id: 'm1', name: 'M1', ctx: 100000 }],
  };
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-envtools-ws-'));
  const script = [];
  let turn = 0;

  // Sahte akış: 1. tur → browser state; 2. tur → finish
  const emit = (event, payload) => { script.push({ event, payload }); };

  const server = await startFakeModel([
    { tool_calls: [{ index: 0, id: 'c1', name: 'browser', arguments: JSON.stringify({ action: 'click', ref: 'e1' }) }] },
    { content: 'bitti' },
  ]);

  const summary = await agent.runLocalAgent({
    provider: { ...provider, baseUrl: server.url, key: 'test' },
    request: {
      model: 'm1', workspace: wsDir, task: 'sayfayı oku', mode: 'full',
      chat_id: 'c-42', browser_scope: 'c-42', history: [],
    },
    signal: null,
    emit,
    log: () => {},
    resolveAuth: async () => ({}),
    browserCall: fakeBrowser,
    computer: fakeDesk,
    computerEnabled: true,
  });
  server.close();

  is('koşu: browser çağrısı yapıldı', calls.length > 0, true);
  if (calls.length) is('koşu: komut kapsama bağlandı (chat)', calls[0].params.chat, 'c-42');
  // EYLEM → GÖZ: `click` mutasyonlu olduğu için döngü arkasından otomatik
  // bir `state` okuması yapmalı (kanıt: ikinci komut 'state').
  is('koşu: mutasyondan sonra otomatik doğrulama çağrısı', calls.map((c) => c.cmd).join('>'), 'click>state');
  const st = script.find((s) => s.event === 'tool_result' && s.payload.name === 'browser');
  if (st) {
    hasText('koşu: eylem sonucu çıktıda', st.payload.output, 'clicked');
    hasText('koşu: otomatik doğrulama çıktıya eklendi', st.payload.output, '[doğrulama');
    hasText('koşu: doğrulama yeni adresi bildirdi', st.payload.output, 'https://ornek.test/x');
    hasText('koşu: doğrulama öğe sayısını bildirdi', st.payload.output, 'etkileşimli öğe');
    lacksText('koşu: mutasyon kartı doğrulama çağrısı gibi görünmüyor', st.payload.display, 'state');
  } else bad('koşu: browser tool_result yayınlanmadı');
  is('koşu: iki turda bitti', summary.reason !== 'error', true);

  // Okuma eylemi (`state`) doğrulama ÜRETMEZ: kendi çıktısı zaten okuma.
  calls.length = 0;
  const server2 = await startFakeModel([
    { tool_calls: [{ index: 0, id: 'd1', name: 'browser', arguments: JSON.stringify({ action: 'state' }) }] },
    { content: 'bitti' },
  ]);
  const script2 = [];
  await agent.runLocalAgent({
    provider: { id: 'test', name: 'Test', kind: 'openai', baseUrl: server2.url, key: 'k', models: [{ id: 'm1', name: 'M1' }] },
    request: { model: 'm1', workspace: wsDir, task: 'sayfayı oku', mode: 'full', chat_id: 'c-7', browser_scope: 'c-7', history: [] },
    signal: null,
    emit: (event, payload) => script2.push({ event, payload }),
    log: () => {},
    resolveAuth: async () => ({}),
    browserCall: fakeBrowser,
    computerEnabled: false,
  });
  await server2.close();
  is('koşu: okuma eylemi tek çağrıda bitti (gereksiz doğrulama yok)', calls.map((c) => c.cmd).join('>'), 'state');
  const st2 = script2.find((s) => s.event === 'tool_result' && s.payload.name === 'browser');
  if (st2) {
    lacksText('koşu: okuma çıktısında doğrulama notu yok', st2.payload.output, '[doğrulama');
    hasText('koşu: state çıktısı okunur biçimde', st2.payload.output, 'Örnek — https://ornek.test');
    hasText('koşu: öğe ref listesi', st2.payload.output, 'e1 button Gönder');
    hasText('koşu: sayfa metni', st2.payload.output, 'Merhaba dünya');
    hasNot('koşu: ham JSON dökülmedi', st2.payload.output.split('\n'), '{"ok":true');
  } else bad('koşu: state tool_result yayınlanmadı');

  // ── 5c) parametre geçişi ─────────────────────────────────────────────────
  // Şemadaki her alan kanala ULAŞMALI. Geçmişte elle tutulan parametre listesi
  // şemadan kaymıştı: model filtre veriyor, renderer hiçbir şey görmüyordu
  // (network/çerez/pdf filtreleri ve upload dosyaları sessizce ölüydü).
  calls.length = 0;
  const server3 = await startFakeModel([
    {
      tool_calls: [
        { index: 0, id: 'p1', name: 'browser', arguments: JSON.stringify({ action: 'network', failedOnly: true, contains: 'api', limit: 25, type: 'xhr' }) },
        { index: 1, id: 'p2', name: 'browser', arguments: JSON.stringify({ action: 'cookies', domain: 'ornek.test' }) },
        { index: 2, id: 'p3', name: 'browser', arguments: JSON.stringify({ action: 'upload', ref: 'e2', files: ['C:/a.txt'] }) },
      ],
    },
    { content: 'bitti' },
  ]);
  await agent.runLocalAgent({
    provider: { id: 'test', name: 'Test', kind: 'openai', baseUrl: server3.url, key: 'k', models: [{ id: 'm1', name: 'M1' }] },
    request: { model: 'm1', workspace: wsDir, task: 'ağa bak', mode: 'full', chat_id: 'c-9', browser_scope: 'c-9', history: [] },
    signal: null,
    emit: () => {},
    log: () => {},
    resolveAuth: async () => ({}),
    browserCall: fakeBrowser,
    computerEnabled: false,
  });
  await server3.close();
  const pick = (c) => (calls.find((x) => x.cmd === c) || { params: {} }).params;
  const pNet = pick('network');
  is('parametre: network komutu ulaştı', !!calls.find((x) => x.cmd === 'network'), true);
  is('parametre: failedOnly kanala geçti', pNet.failedOnly, true);
  is('parametre: contains kanala geçti', pNet.contains, 'api');
  is('parametre: limit kanala geçti', pNet.limit, 25);
  is('parametre: type kanala geçti', pNet.type, 'xhr');
  is('parametre: cookies domain kanala geçti', pick('cookies').domain, 'ornek.test');
  is('parametre: upload dosyaları kanala geçti', JSON.stringify(pick('upload').files || null), JSON.stringify(['C:/a.txt']));
  is('parametre: kapsam her komuta eklendi',
    [pNet.chat, pick('cookies').chat, pick('upload').chat].join('/'), 'c-9/c-9/c-9');
}

// ── 6) ekran görüntüsü bütçesi + iki protokol yolu ──────────────────────────
{
  const url = 'data:image/png;base64,iVBORw0KGgo=';
  const withShots = [
    { role: 'user', content: 'görev' },
    { role: 'tool', tool_call_id: 'a', name: 'computer', content: 'kare 1', images: [url] },
    { role: 'tool', tool_call_id: 'b', name: 'computer', content: 'kare 2', images: [url] },
    { role: 'tool', tool_call_id: 'c', name: 'computer', content: 'kare 3', images: [url] },
  ];
  const kept = agent.pruneShots(withShots, 2);
  const withImages = kept.filter((m) => Array.isArray(m.images) && m.images.length);
  is('bütçe: en yeni 2 kare korunur', withImages.length, 2);
  if (withImages[0].tool_call_id === 'b') ok('bütçe: eski kare düşürüldü');
  else bad('bütçe: yanlış kare düşürüldü', withImages.map((m) => m.tool_call_id).join(','));
  const dropped = kept.find((m) => m.tool_call_id === 'a');
  if (dropped && /düşürüldü/.test(String(dropped.content))) ok('bütçe: düşen kareye not düşüldü');
  else bad('bütçe: düşen kareye not yazılmadı');
  is('bütçe: orijinal geçmiş DOKUNULMADI', withShots[1].images.length, 1);
  is('bütçe: tavan sırasında hiç budama yok', agent.pruneShots(withShots, 10).length, withShots.length);

  // Chat yolu: görsel araç mesajından AYRI bir user turuna açılır.
  const chatList = agent.shotMessagesAsUserTurns(kept);
  const userTurn = chatList.find((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'));
  if (userTurn) {
    ok('bütçe: chat yolunda görsel kullanıcı turuna kondu');
    has('bütçe: görsel parçası image_url', userTurn.content.map((p) => p.type), 'image_url');
  } else bad('bütçe: chat yolunda görsel turu yok');
  is('bütçe: chat yolunda araç metni korunur', chatList.filter((m) => m.role === 'tool').length, 3);

  // Anthropic yolu: görsel tool_result bloğunun İÇİNDE.
  const anth = agent.toAnthropicMessages([{ role: 'tool', tool_call_id: 'z', name: 'computer', content: 'kare', images: [url] }]);
  const block = (anth[0] && anth[0].content && anth[0].content[0]) || null;
  if (block && block.type === 'tool_result' && Array.isArray(block.content)) {
    ok('anthropic: tool_result içerik dizisi');
    has('anthropic: görsel base64 kaynak', block.content.map((p) => p.type), 'image');
  } else bad('anthropic: görsel tool_result içine girmedi', JSON.stringify(anth).slice(0, 200));

  // GÖRÜNÜRLÜK: ajanın karesi ekrana çıkmaz. Canlı panel Electron gerektirdiği
  // için burada kaynak sözleşmesi sınanır: kutu/şerit güncellemesi yalnız
  // `origin==='user'` dalının İÇİNDE kalmalı, ajan yolları varsayılan 'agent'.
  const bjs = fs.readFileSync(path.join(appDir, 'renderer', 'browser.js'), 'utf8');
  const shotStart = bjs.indexOf('async function screenshot(');
  const shotEnd = bjs.indexOf('// ─────────────────── öğe seçici');
  if (shotStart === -1 || shotEnd === -1 || shotEnd <= shotStart) bad('görünürlük: screenshot() bulunamadı');
  else {
    const shotFn = bjs.slice(shotStart, shotEnd);
    hasText('görünürlük: kutu açılışı kullanıcı dalında', shotFn, "const toUser = origin === 'user';");
    hasText('görünürlük: ajan karesi bildirimle karşılanır', shotFn, 'if (!toUser) notifyShot();');
    hasText('görünürlük: varsayılan ajan', shotFn, "origin = 'agent'");
    // Kutu güncellemesi DALIN İÇİNDE olmalı: `if (toUser)` kapyısından sonra
    // gelmeli — dışarıda kalmış bir atama sözleşmeyi bozardı.
    const gate = shotFn.indexOf('if (toUser) {');
    const openAt = shotFn.indexOf('sc.shotBoxOpen = true;');
    is('görünürlük: shotBoxOpen kullanıcı dalının içinde', gate !== -1 && openAt > gate, true);
    // Ajan karesi `sc.shot`'ı EZMEZ: kullanıcının kutusu kendi karesi olarak kalır.
    is('görünürlük: kutu ataması yalnız dal içinde',
      (shotFn.match(/sc\.shot\s*=/g) || []).length === 1 && shotFn.indexOf('sc.shot = {') > gate, true);
  }
  // Kullanıcının kendi düğmeleri kareyi görmeye devam etmeli.
  hasText('görünürlük: kullanıcı düğmesi kareyi gösterir', bjs, "$('#bpShot').onclick = () => screenshot({ save: true, origin: 'user' });");
  hasText('görünürlük: tam sayfa düğmesi kareyi gösterir', bjs, "$('#bpFullShot').onclick = () => screenshot({ save: true, full: true, origin: 'user' });");
  // Bildirim tek karttır: art arda karelerde toast yığını oluşmaz.
  hasText('görünürlük: tek canlı bildirim yenilenir', bjs, 'function notifyShot()');
}

// ── 7) model görüntü yeteneği ──────────────────────────────────────────────
{
  eq2('görsel: mağaza "görsel kapalı" → false',
    agent.modelSeesImages({ models: [{ id: 'm', mset: { inputs: { image: false } } }] }, 'm'), false);
  eq2('görsel: mağaza "görsel açık" → true',
    agent.modelSeesImages({ models: [{ id: 'm', mset: { inputs: { image: true } } }] }, 'm'), true);
  eq2('görsel: bilgi yok → true (görüntü gönder, token yan)', agent.modelSeesImages({ models: [] }, 'm'), true);
}

// ── 8) görsel üretimi (imageGen ayarları + generate_image aracı) ───────────
{
  const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
  const imagegen = require(path.join(appDir, 'providers', 'imagegen.js'));
  const storeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-imggen-store-'));
  const pStore = new ProviderStore({ dir: storeTmp });
  pStore.load();

  const info0 = pStore.imageGenInfo();
  is('imageGen: varsayılan kapalı', info0.enabled, false);
  is('imageGen: varsayılan sağlayıcı custom', info0.provider, 'custom');
  is('imageGen: varsayılan hasKey false', info0.hasKey, false);
  is('imageGen: varsayılan ready false', info0.ready, false);

  const info1 = pStore.setImageGen({
    enabled: true,
    provider: 'custom',
    baseUrl: 'https://api.example.com/v1',
    model: 'remona-image',
    size: '1024x1024',
    apiKey: 'sk-img-secret-9999',
  });
  is('imageGen: açıldı', info1.enabled, true);
  is('imageGen: hasKey true', info1.hasKey, true);
  is('imageGen: ready true', info1.ready, true);
  is('imageGen: public görünümde apiKey sızmaz', 'apiKey' in info1, false);
  is('imageGen: iç kayıtta apiKey duruyor', pStore.getImageGen().apiKey, 'sk-img-secret-9999');

  // Diskten yeniden yükleme
  const pStore2 = new ProviderStore({ dir: storeTmp });
  pStore2.load();
  is('imageGen: diskten yüklendi (enabled)', pStore2.imageGenInfo().enabled, true);
  is('imageGen: diskten yüklendi (apiKey)', pStore2.getImageGen().apiKey, 'sk-img-secret-9999');

  // Anahtar silme + anahtarsız sağlayıcı (mcp)
  const infoClr = pStore2.setImageGen({ apiKey: '' });
  is('imageGen: anahtar silinince hasKey false', infoClr.hasKey, false);
  is('imageGen: custom anahtarsız ready false', infoClr.ready, false);
  const infoMcp = pStore2.setImageGen({ provider: 'mcp', enabled: true });
  is('imageGen: mcp anahtarsız ready true', infoMcp.ready, true);
  fs.rmSync(storeTmp, { recursive: true, force: true });

  // Araç şeması + sistem istemi + izinler
  hasNot('imageGen: kapalıyken generate_image sunulmaz (full)', agent.toolNamesForMode('full'), 'generate_image');
  has('imageGen: açıkken full modda sunulur', agent.toolNamesForMode('full', { imageGen: true }), 'generate_image');
  has('imageGen: açıkken build modda sunulur', agent.toolNamesForMode('build', { imageGen: true }), 'generate_image');
  has('imageGen: açıkken ask modda sunulur', agent.toolNamesForMode('ask', { imageGen: true }), 'generate_image');
  hasNot('imageGen: açık olsa da plan modunda sunulmaz (salt okunur)', agent.toolNamesForMode('plan', { imageGen: true }), 'generate_image');
  has('imageGen: schemasForMode içinde generate_image var', agent.schemasForMode('full', { imageGen: true }).map((t) => t.name), 'generate_image');

  const sysOff = agent.buildSystemPrompt(workspace, 'full', { imageGen: false });
  const sysOn = agent.buildSystemPrompt(workspace, 'full', { imageGen: true });
  lacksText('imageGen istem: kapalıyken sözleşme yok', sysOff, 'The generate_image tool creates an image');
  hasText('imageGen istem: açıkken ON sözleşmesi', sysOn, 'The generate_image tool creates an image');

  const sb = { resolve: (p) => path.resolve(workspace, p), rel: (p) => path.relative(workspace, p) };
  const decideImg = (mode) => perm.decide(
    { action: perm.actionForTool('generate_image'), resources: perm.resourcesForTool('generate_image', { path: 'generated/a.png' }, sb) },
    perm.rulesForMode(mode), []
  ).effect;
  is('imageGen izin: plan → deny', decideImg('plan'), 'deny');
  is('imageGen izin: ask → ask', decideImg('ask'), 'ask');
  is('imageGen izin: build → allow', decideImg('build'), 'allow');
  is('imageGen izin: full → allow', decideImg('full'), 'allow');

  // imagegen.generateImage birim testi (sahte fetch + güvenlik sınırları)
  const fakePngB64 = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const genRes = await imagegen.generateImage(
    { prompt: 'mavi neon kedi', path: 'assets/cat.png', size: '1024x1024' },
    { enabled: true, provider: 'custom', baseUrl: 'https://api.example.com/v1', model: 'remona-image', apiKey: 'sk-test' },
    workspace,
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: [{ b64_json: fakePngB64, revised_prompt: 'neon blue cat' }] }),
      }),
    }
  );
  is('imageGen yürütme: dataUrl döndü', Boolean(genRes.dataUrl && genRes.dataUrl.startsWith('data:image/png;base64,')), true);
  is('imageGen yürütme: çalışma alanına kaydedildi', genRes.savedPath, 'assets/cat.png');
  is('imageGen yürütme: dosya gerçekten diskte', fs.existsSync(path.join(workspace, 'assets', 'cat.png')), true);

  const travRes = await imagegen.generateImage(
    { prompt: 'test', path: '../escape.png' },
    { enabled: true, provider: 'custom', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test' },
    workspace,
    { fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) }
  );
  is('imageGen güvenlik: çalışma alanı dışına yazma engellendi', travRes && travRes.isError === true, true);
  hasText('imageGen güvenlik: anlaşılır hata döndü', travRes && travRes.output, 'çalışma alanı dışında');
}

fs.rmSync(workspace, { recursive: true, force: true });
console.log(failures ? `\nFAIL — ${failures}/${checks} kontrol başarısız` : `\nPASS (${checks}/${checks})`);
// process.exit() yerine çıkış kodu: undici'nin soket kapatması henüz
// tamamlanmamışken zorla çıkmak Windows'ta libuv assertion tetikliyor
// (handle->flags & UV_HANDLE_CLOSING). Doğal çıkış bekleniyor; açık
// tutucularımız (sahte sunucu) zaten kapatıldı.
process.exitCode = failures ? 1 : 0;
// Kalan soket/timer tutamaçları yüzünden süreç asılı kalmasın: doğal çıkış
// olmazsa 250 ms sonra zorla çık (unref: doğal çıkışı ENGELLEMEZ).
setTimeout(() => process.exit(process.exitCode || 0), 250).unref();


// ── yardımcı: sahte OpenAI-uyumlu model ucu (SSE) ─────────────────────────
// Gerçek akış biçimi şart: ajan `stream:true` ister ve `choices[0].delta`
// parçalarını toplar. Düz JSON dönerse tur "akış boş döndü" hatasıyla düşer.
function startFakeModel(turns) {
  const http = require('node:http');
  let idx = 0;
  const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const turn = turns[Math.min(idx, turns.length - 1)];
      idx++;
      // Connection: close — Windows/libuv'da iki ardışık mock koşuda
      // keep-alive soketi kapatma assertion tetikliyor.
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      if (turn.tool_calls) {
        for (const tc of turn.tool_calls) {
          res.write(sse({
            choices: [{ index: 0, delta: { tool_calls: [{ index: tc.index || 0, id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } }] } }],
          }));
        }
      }
      if (turn.content) res.write(sse({ choices: [{ index: 0, delta: { content: turn.content } }] }));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: turn.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: 'http://127.0.0.1:' + server.address().port + '/v1',
        // closeAllConnections: HTTP keep-alive soketleri açıkken server.close()
        // callback'i ASLA gelmez; kapı içeride PASS deyip süreç asılı kalıyordu
        // (ölçüldü: 180 sn timeout). Soketleri açıkça kapat, sonra sunucuyu kapat.
        close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(done); }),
      });
    });
  });
}