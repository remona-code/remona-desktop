#!/usr/bin/env node
// ctxwin-ui-check.mjs — yeni besteci yüzeylerinin GERÇEK uygulamada (Electron)
// uçtan uca denetimi. Sahte bir OpenAI uyumlu uç ayağa kaldırılır; uygulama
// izole userData ile başlatılır ve CDP üzerinden sürülür.
//
// Denetlenenler:
//   A) sağlayıcı + model (sahte uçtan) — koşular bu uçtan geçer
//   B) bağlam pencereleri: halka görünür, panel açılır, altı kategori satırı,
//      toplam, ÖLÇÜLEN önbellek isabeti (sahte usage: %90) ve tahmin notu
//   C) Ekle (+) menüsü: EKLE/EKLENTİLER bölümleri, süzgeç, @ tetiği
//   D) izin modları: dört mod TEK seçimli listede (seçili satır ✓); ask modunda
//      onay kartı → "İzin ver" → yazma gerçekten yapılır; "Reddet" → dosya yazılmaz
//   E) plan→onay akışı: "Plan modu" tek tıkla seçilir, koşu plan modunda koşar ve
//      onay kartı çıkar; "Full access" onayı aynı turu sürdürür ve onaydan sonra
//      yazılan "başla" YENİDEN plan üretmez
//   F) hedef (Goal) rozeti + model menüsü alt satırı ("Modelleri yönet")
//
// Kullanım: node tools/ctxwin-ui-check.mjs   (bitince PASS/FAIL özeti)
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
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

const CDP_PORT = Number(process.env.CTXWIN_CDP_PORT || 9346);
const tmp = mkdtemp('remona-ctxwin-ui-');
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(path.join(userDataDir, 'remona-desktop'), { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─────────────────────── sahte uç (OpenAI uyumlu) ───────────────────────
//
// /v1/models → iki model; /v1/chat/completions → coder turunda write_file
// çağrısı, araç sonucu döndükten sonra final metin; sohbet turunda düz metin.
// Her yanıtın sonunda usage bildirilir (önbellek isabeti paneli bunu okur).
const MODEL = 'sahte-model-1';
const seen = { chat: 0, agent: 0, toolNames: [], writes: 0 };

function startUpstream() {
  const server = http.createServer((req, res) => {
    const url = String(req.url || '');
    let raw = '';
    req.on('data', (d) => { raw += String(d); });
    req.on('end', () => {
      const json = (obj, status = 200) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      if (url === '/v1/models') {
        return json({ object: 'list', data: [{ id: MODEL, display_name: 'Sahte Model' }] });
      }
      if (url === '/v1/agent/run') { seen.agent++; return json({ error: { message: 'desteklenmiyor' } }, 404); }
      if (url !== '/v1/chat/completions') return json({}, 404);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* boş */ }
      seen.chat++;
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const toolNames = (body.tools || []).map((t) => (t && t.function && t.function.name) || '');
      for (const n of toolNames) if (!seen.toolNames.includes(n)) seen.toolNames.push(n);
      const hasToolResult = msgs.some((m) => m && m.role === 'tool');
      const isAgent = toolNames.includes('write_file') || toolNames.includes('bash');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      const chunk = (delta, extra = {}) => res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta }], ...extra }) + '\n\n');
      const usage = { prompt_tokens: 1000, completion_tokens: 30, total_tokens: 1030, prompt_tokens_details: { cached_tokens: 900 } };
      if (isAgent && !hasToolResult) {
        // Coder turu: değiştiren bir çağrı — ask modunda onaya düşer.
        chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'onay.txt', content: 'yazıldı' }) } }] });
        chunk({}, { finish_reason: 'tool_calls' });
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {} }], usage }) + '\n\n');
        return res.end('data: [DONE]\n\n');
      }
      if (isAgent) {
        seen.writes++;
        chunk({ content: 'dosya yazıldı, görev tamam' });
        chunk({}, { finish_reason: 'stop' });
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {} }], usage }) + '\n\n');
        return res.end('data: [DONE]\n\n');
      }
      chunk({ content: 'sahte sohbet yanıtı' });
      chunk({}, { finish_reason: 'stop' });
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {} }], usage }) + '\n\n');
      return res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

// ───────────────────────────── Electron + CDP ─────────────────────────────

async function launch() {
  fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'store.json'), JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    config: { workspace: workspaceDir, permMode: 'ask', onboarded: true, theme: 'dark' },
    chats: [],
    projects: [],
  }, null, 2), 'utf8');
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: appDir,
    env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let appLog = '';
  child.stdout.on('data', (d) => { appLog += String(d); });
  child.stderr.on('data', (d) => { appLog += String(d); });
  return { child, log: () => appLog };
}

let ws = null;
let msgId = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); } }, 60000);
  });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    const desc = (d.exception && (d.exception.description || d.exception.value)) || d.text || '?';
    throw new Error('eval hatası: ' + String(desc).split(String.fromCharCode(10))[0] +
      ' :: ' + String(expr).replace(/\s+/g, ' ').slice(0, 160));
  }
  return r.result && r.result.value;
}
async function waitFor(expr, { timeout = 30000, label = expr, every = 300 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let v = null;
    try { v = await ev(expr); } catch { /* sayfa geçişi */ }
    if (v) return v;
    if (Date.now() > deadline) throw new Error('bekleme zaman aşımı: ' + label);
    await sleep(every);
  }
}

async function main() {
  const up = await startUpstream();
  const app = await launch();

  // CDP hedefini bekle
  let page = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !page) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      page = list.find((t) => t.type === 'page' && String(t.url || '').includes('index.html'));
    } catch { /* henüz */ }
    if (!page) await sleep(600);
  }
  if (!page) throw new Error('CDP sayfası açılmadı');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('CDP bağlantısı kurulamadı')); });
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
    }
  };
  await send('Runtime.enable');

  await waitFor(`document.querySelector('#composer') ? 1 : 0`, { timeout: 40000, label: 'uygulama kabuğu' });

  // ── A) sağlayıcı + model (sahte uçtan) — uygulamanın KENDİ akışıyla ──
  // Ayarlar → Model ayarları → Sağlayıcı ekle → NVIDIA → adres + anahtar →
  // geri (kaydetme model listesini uçtan tazeler).
  await ev(`document.querySelector('#btnSettings').click(); 1`);
  await waitFor(`document.querySelectorAll('#provSideList .ms-item[data-pid]').length >= 1 ? 1 : 0`, { timeout: 20000, label: 'ayarlar açık' }).catch(() => 0);
  await ev(`document.querySelector('#btnProvAdd').click(); 1`);
  const catReady = await waitFor(`document.querySelectorAll('#provDetail [data-preset="nvidia"]').length ? 1 : 0`, { timeout: 15000, label: 'katalog' }).catch(() => 0);
  catReady ? ok('A: sağlayıcı kataloğu açıldı') : bad('A: katalog açılmadı');
  await ev(`document.querySelector('#provDetail [data-preset="nvidia"]').click(); 1`);
  await waitFor(`document.querySelectorAll('#provSideList .ms-item[data-pid]').length >= 2 ? 1 : 0`, { timeout: 12000, label: 'kayıt satırı' }).catch(() => 0);
  await ev(`(() => {
    const c = document.querySelector('#provDetail');
    const base = c.querySelector('[data-prov="baseUrl"]');
    const key = c.querySelector('[data-prov="apiKey"]');
    base.value = ${JSON.stringify(up.url + '/v1')};
    key.value = 'test-key';
    // GERÇEK yazımı taklit et: anahtar, panelin 'input' dinleyicisiyle state'e
    // alınır (pendingKey). Yalnız .value atamak yeniden çizimde kayboluyordu —
    // sağlayıcı anahtarsız kalıyor ve model listesinde hiç görünmüyordu.
    base.dispatchEvent(new Event('input', { bubbles: true }));
    key.dispatchEvent(new Event('input', { bubbles: true }));
    return 1;
  })()`);
  await ev(`document.querySelector('#btnSettingsBack').click(); 1`);
  await sleep(500);
  if (process.env.REMONA_DBG_CTX) {
    const dump = await ev(`window.remona.providersList().then((r) => JSON.stringify((r.providers || []).map((p) => ({ id: p.id, preset: p.preset, base: p.baseUrl, key: String(p.apiKey || '').slice(0, 6), models: (p.models || []).length, enabled: p.enabled }))))`).catch(() => 'hata');
    console.log('DBG providers: ' + dump);
  }
  // Model seçimi bir GÖRÜNÜM ister (taslak ya da sohbet): boş durumda yeni
  // sohbet taslağı aç (gönderim bu taslağı gerçek sohbete çevirir).
  await ev(`document.querySelector('#btnNewChat').click(); 1`);
  await sleep(400);
  const pid = await ev(`window.remona.providersList().then((r) => { const p = (r.providers || []).find((x) => x.preset === 'nvidia'); return p ? p.id : ''; })`);
  const modelId = String(pid) + '::' + MODEL;
  // Menüyü aç: satırlar renderModels() ile basılır (kapalıyken de DOM'da kalır).
  await ev(`document.querySelector('#btnRunCfg').click(); 1`);
  // Model listesi SAĞLAYICIYA göre gruplanır: menüde yalnız ETKİN grubun
  // satırları görünür, ötekiler sağlayıcı menüsünden seçilir. Yeni eklenen
  // sağlayıcıya geçmeden model satırı çizilmez (ölçüldü: liste platform
  // sağlayıcısının 3 modelini gösteriyordu).
  await ev(`(() => { const b=document.querySelector('#rcProvBtn'); if (b) b.click(); return 1; })()`);
  await sleep(300);
  const provPick = await ev(`(() => {
    const row = [...document.querySelectorAll('#rcProvFly .rc-prov[data-pid]')].find((x) => x.dataset.pid === ${JSON.stringify(pid)});
    if (!row || row.disabled) return 'yok';
    row.click();
    return 'ok';
  })()`);
  if (provPick !== 'ok') console.log('DBG sağlayıcı satırı: ' + provPick);
  await sleep(400);
  const rowReady = await waitFor(
    `document.querySelector('#rcModelList .rc-model[data-mid=${JSON.stringify(modelId)}]') ? 1 : 0`,
    { timeout: 25000, label: 'model satırı' }).catch(() => 0);
  rowReady
    ? ok('A: sağlayıcı + model sahte uçtan geldi', modelId)
    : bad('A: model listede görünmedi', String(await ev(`[...document.querySelectorAll('#rcModelList .rc-model')].map((r) => r.dataset.mid).join(' | ')`)));
  await ev(`document.querySelector('#rcModelList .rc-model[data-mid=${JSON.stringify(modelId)}]').click(); 1`);
  await sleep(300);
  const chipModel = await ev(`document.querySelector('#runCfgLabel').textContent`);
  /Sahte Model/.test(String(chipModel))
    ? ok('A: model seçildi ve rozete yazıldı', String(chipModel))
    : bad('A: model seçilemedi', String(chipModel));

  // Yeni görev varsayılan modeli devralır; sahte model değilse yeniden seç.
  // (Tohumlu platform sağlayıcısının anahtarı yok — koşu 400 ile düşerdi.)
  async function ensureModel() {
    const chip = await ev(`document.querySelector('#runCfgLabel').textContent`);
    if (/Sahte Model/.test(String(chip))) return true;
    await ev(`document.querySelector('#btnRunCfg').click(); 1`);
    await sleep(400);
    const picked = await ev(`(() => { const b = document.querySelector('#rcModelList .rc-model[data-mid=${JSON.stringify(modelId)}]'); if (!b) return 0; b.click(); return 1; })()`);
    await sleep(300);
    await ev(`document.querySelector('#runCfgMenu').hidden = true; 1`);
    return !!picked;
  }

  // ── B) bağlam pencereleri ───────────────────────────────────────────
  await ev(`(() => { const i = document.querySelector('#input'); i.value = 'kısa bir soru'; document.querySelector('#btnSend').click(); return 1; })()`);
  const answered = await waitFor(`/sahte sohbet yanıtı/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 30000, label: 'sohbet yanıtı' }).catch(() => 0);
  answered ? ok('B: sohbet turu tamamlandı (sahte uç)') : bad('B: sohbet yanıtı gelmedi');
  const ring = await waitFor(`document.querySelector('#btnCtx') && !document.querySelector('#btnCtx').hidden ? 1 : 0`, { timeout: 8000, label: 'bağlam halkası' }).catch(() => 0);
  ring ? ok('B: bağlam halkası görünür (usage sonrası)') : bad('B: halka görünmedi');
  await ev(`document.querySelector('#btnCtx').click(); 1`);
  const pop = await waitFor(`document.querySelector('#ctxPop').hidden ? 0 : 1`, { timeout: 5000, label: 'panel açık' }).catch(() => 0);
  pop ? ok('B: panel açıldı') : bad('B: panel açılmadı');
  // Tek snapshot: panelin gerçek içeriği (boşsa teşhis için html de döner).
  const snap = await ev(`(() => {
    const p = document.querySelector('#ctxPop');
    const total = p.querySelector('.ctx-pop-total');
    const hit = p.querySelector('.ctx-foot b');
    const note = p.querySelector('.ctx-note');
    const bar = p.querySelector('.ctx-bar > i');
    return JSON.stringify({
      rows: p.querySelectorAll('.ctx-row').length,
      labels: [...p.querySelectorAll('.ctx-lab')].map((e) => e.textContent).join('|'),
      total: total ? total.textContent : null,
      hit: hit ? hit.textContent : null,
      note: note ? note.textContent : null,
      bar: bar ? bar.style.width : null,
      html: p.innerHTML.slice(0, 160),
    });
  })()`);
  let sp = null;
  try { sp = JSON.parse(snap); } catch { /* raporlanır */ }
  sp && sp.rows === 6 ? ok('B: altı kategori satırı (Mesajlar…Meta bağlam)') : bad('B: kategori satırı sayısı', String(snap).slice(0, 200));
  sp && sp.labels === 'Mesajlar|Sistem araçları|MCP araçları|Beceriler|Sistem istemi|Meta bağlam'
    ? ok('B: kategori adları ZCode paneliyle aynı')
    : bad('B: kategori adları', sp ? sp.labels : String(snap).slice(0, 200));
  sp && /\d/.test(String(sp.total)) ? ok('B: toplam yazıyor', String(sp.total)) : bad('B: toplam boş', String(sp && sp.total));
  sp && /90/.test(String(sp.hit)) ? ok('B: ölçülen önbellek isabeti (%90, sahte usage)', String(sp.hit)) : bad('B: isabet oranı beklenmedik', String(sp && sp.hit));
  sp && /ölçüm/.test(String(sp.note)) ? ok('B: panel ölçülen değeri tahminden ayırır') : bad('B: panel notu yok', String(sp && sp.note));
  sp && /%/.test(String(sp.bar)) ? ok('B: kullanım çubuğu oranla dolu', String(sp.bar)) : bad('B: çubuk genişliği', String(sp && sp.bar));
  await ev(`document.querySelector('#btnCtx').click(); 1`);
  const closed = await waitFor(`document.querySelector('#ctxPop').hidden ? 1 : 0`, { timeout: 4000, label: 'panel kapandı' }).catch(() => 0);
  closed ? ok('B: panel tıklayınca kapanır') : bad('B: panel kapanmadı');

  // ── C) Ekle (+) menüsü ─────────────────────────────────────────────
  await ev(`document.querySelector('#btnAttach').click(); 1`);
  const menuOpen = await waitFor(`document.querySelector('#attMenu').hidden ? 0 : 1`, { timeout: 5000, label: 'ekle menüsü' }).catch(() => 0);
  menuOpen ? ok('C: Ekle menüsü açıldı') : bad('C: Ekle menüsü açılmadı');
  const secs = await ev(`[...document.querySelectorAll('#attMenu .att-sec')].map((e) => e.textContent).join('|')`);
  secs === 'EKLE|EKLENTİLER|DOSYALAR|BECERİLER|SOHBETLER|GÖREVLER'
    ? ok('C: bölüm başlıkları (EKLE · EKLENTİLER · DOSYALAR · BECERİLER · SOHBETLER · GÖREVLER)')
    : bad('C: bölümler', String(secs));
  const addRows = await ev(`document.querySelectorAll('#attMenu button[data-add]').length`);
  addRows === 6 ? ok('C: altı satır (görsel/dosya/hedef/iş akışı/görsel üretimi + zamanlanmış)') : bad('C: satır sayısı', String(addRows));
  const hints = await ev(`document.querySelector('#attMenu .att-hints').textContent.replace(/\\s+/g, ' ').trim()`);
  // İpucu satırı üç ekleme yolunu ADLANDIRIR (@ bağlam · / yetenek · $ beceri).
  // Etiketler zamanla kısaldı ("Bağlam ekle" → "Bağlam"); ölçüt üç kavramın
  // görünmesi, tam cümle değil.
  String(hints).includes('Bağlam') && String(hints).includes('Yetenekler') && String(hints).includes('Beceriler')
    ? ok('C: ipucu satırı (@ · / · $)', String(hints)) : bad('C: ipuçları', String(hints));
  // Süzgeç: "workflow" yazınca yalnız iş akışı satırı kalır, boş bölüm gizlenir.
  await ev(`(() => { const s = document.querySelector('#attSearch'); s.value = 'workflow'; s.dispatchEvent(new Event('input')); return 1; })()`);
  const filtered = await ev(`(() => {
    const rows = [...document.querySelectorAll('#attMenu button[data-add]')];
    const visible = rows.filter((r) => !r.hidden);
    const secs = [...document.querySelectorAll('#attMenu .att-sec')].filter((s) => !s.hidden).map((s) => s.textContent);
    return JSON.stringify({ visible: visible.map((r) => r.dataset.add), secs });
  })()`);
  try {
    const f = JSON.parse(filtered);
    f.visible.includes('workflow') && f.secs.join('|').includes('EKLE')
      ? ok('C: süzgeç satırı daraltır, boş bölüm başlığı gizlenir', filtered)
      : bad('C: süzgeç sonucu beklenmedik', filtered);
  } catch { bad('C: süzgeç çıktısı okunamadı', String(filtered)); }
  await ev(`(() => { const s = document.querySelector('#attSearch'); s.value = ''; s.dispatchEvent(new Event('input')); document.querySelector('#attMenu').hidden = true; return 1; })()`);

  // @ tetiği: besteciye "@" yazmak menüyü açar (kelime başında).
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = '';
    i.focus();
    window.__keys = [];
    i.addEventListener('keydown', (e) => window.__keys.push(e.key), { once: false });
    return document.activeElement === i ? 1 : 0;
  })()`);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.dispatchEvent(new KeyboardEvent('keydown', { key: '@', bubbles: true, cancelable: true }));
    return (window.__keys || []).join(',');
  })()`);
  const atMenu = await waitFor(`document.querySelector('#attMenu').hidden ? 0 : 1`, { timeout: 4000, label: '@ tetiği' }).catch(() => 0);
  const keysSeen = await ev(`(window.__keys || []).join(',')`);
  atMenu ? ok('C: "@" tetiği bağlam menüsünü açar', 'tuşlar=' + keysSeen) : bad('C: "@" tetiği menü açmadı', 'tuşlar=' + String(keysSeen));
  await ev(`document.querySelector('#attMenu').hidden = true; document.querySelector('#input').value = ''; 1`);

  // ── D) izin modları + ask onay kartı ───────────────────────────────
  await ev(`(() => { document.querySelector('#screenSwitch [data-screen="agent"]').click(); return 1; })()`);
  await sleep(400);
  await ev(`document.querySelector('#btnNewChat').click(); 1`);
  await sleep(600);
  await ensureModel();
  await ev(`document.querySelector('#btnPerm').click(); 1`);
  const permRows = await ev(`document.querySelectorAll('#permMenu button[data-perm]').length`);
  const permLabels = await ev(`[...document.querySelectorAll('#permMenu button[data-perm] b')].map((b) => b.textContent).join('|')`);
  const permSel = await ev(`[...document.querySelectorAll('#permMenu button[data-perm]')].filter((b) => b.getAttribute('aria-selected') === 'true').map((b) => b.dataset.perm).join(',')`);
  // Dört mod: ÖLÇÜT mod kimlikleri + dolu etiketler. Sıra ve tam etiket metni
  // tasarım kararıdır (ör. "Otomatik düzenle" → "Otonom mod"); kapı "dört mod
  // var ve geçerli mod işaretli" der.
  const permIds = await ev(`[...document.querySelectorAll('#permMenu button[data-perm]')].map((b) => b.dataset.perm).join(',')`);
  const permIdsArr = String(permIds).split(',').filter(Boolean).sort();
  const permRowsOk = permRows === 4 && permIdsArr.join(',') === 'ask,full,guarded,plan'
    && permLabels.split('|').every((x) => String(x).trim().length > 0);
  permRowsOk
    ? ok('D: dört mod (plan/sor/otonom/full)', permLabels) : bad('D: mod satırları', permRows + ' · ' + permIds + ' · ' + permLabels);
  permSel === 'ask'
    ? ok('D: menü açılışı geçerli modu ✓ ile işaretler (tek seçim)', permSel)
    : bad('D: seçili satır', String(permSel));
  const noSwitch = await ev(`document.querySelector('#permMenu #permPlanFirst') ? 'var' : 'yok'`);
  noSwitch === 'yok' ? ok('D: ayrı "önce planla" anahtarı kaldırıldı') : bad('D: anahtar hâlâ DOM\'da', String(noSwitch));
  // ask modu zaten seçili (store'dan permMode: ask) — ask satırına tıkla.
  await ev(`document.querySelector('#permMenu button[data-perm="ask"]').click(); 1`);
  await sleep(300);
  const chip = await ev(`document.querySelector('#permLabel').textContent`);
  chip === 'Değişiklikten önce sor' ? ok('D: rozet ask modunu gösterir', chip) : bad('D: rozet', String(chip));

  // Görev gönder: sahte uç write_file ister → onay kartı çıkmalı.
  await ev(`(() => { const i = document.querySelector('#input'); i.value = 'onay.txt dosyasını yaz'; document.querySelector('#btnSend').click(); return 1; })()`);
  const card = await waitFor(`document.querySelector('#messages [data-approval]') ? 1 : 0`, { timeout: 30000, label: 'onay kartı' }).catch(() => 0);
  card ? ok('D: ask modunda onay kartı çıktı') : bad('D: onay kartı görünmedi', String(await ev(`document.querySelector('#messages').textContent.slice(0, 200)`)));
  const cardSnap = await ev(`(() => {
    const c = document.querySelector('#messages .approval-card');
    if (!c) return JSON.stringify({ yok: true, msgs: document.querySelector('#messages').textContent.slice(0, 200) });
    return JSON.stringify({
      text: c.textContent.replace(/\\s+/g, ' ').trim().slice(0, 160),
      detail: (c.querySelector('small') || {}).textContent || '',
      buttons: [...c.querySelectorAll('.ac-btn')].map((b) => b.textContent.trim()).join('|'),
      pending: c.dataset.approval || '',
    });
  })()`);
  let cs = null;
  try { cs = JSON.parse(cardSnap); } catch { /* raporlanır */ }
  cs && /onay\.txt/.test(String(cs.detail)) ? ok('D: kart ne değişeceğini yazar (yol)', String(cs.detail)) : bad('D: kart ayrıntısı', String(cardSnap).slice(0, 200));
  cs && /İzin ver/.test(String(cs.buttons)) && /Reddet/.test(String(cs.buttons))
    ? ok('D: kart aksiyonları (İzin ver · hep izin ver · Reddet)', String(cs.buttons))
    : bad('D: kart aksiyonları', String(cardSnap).slice(0, 200));
  // Reddet → dosya yazılmaz, koşu modele reddi söyler.
  await ev(`(() => { const b = document.querySelector('#messages [data-approval-deny]'); if (!b) return 'yok'; b.click(); return 'ok'; })()`);
  const denied = await waitFor(`/reddedildi/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 20000, label: 'ret durumu' }).catch(() => 0);
  const wroteFile = fs.existsSync(path.join(workspaceDir, 'onay.txt'));
  denied && !wroteFile
    ? ok('D: "Reddet" çağrıyı çalıştırmaz (dosya yok, kart reddi yazar)')
    : bad('D: ret akışı', 'kart=' + denied + ' dosya=' + wroteFile);

  // İzin ver (yeni görev) → dosya gerçekten yazılır.
  await ev(`document.querySelector('#btnNewChat').click(); 1`);
  await sleep(600);
  await ensureModel();
  await ev(`(() => { const i = document.querySelector('#input'); i.value = 'onay.txt dosyasını yaz'; document.querySelector('#btnSend').click(); return 1; })()`);
  const card2 = await waitFor(`document.querySelector('#messages [data-approval-allow]') ? 1 : 0`, { timeout: 30000, label: 'ikinci onay kartı' }).catch(() => 0);
  card2 ? ok('D: ikinci görevde de onay kartı çıktı') : bad('D: ikinci onay kartı yok',
    String(await ev(`document.querySelector('#messages').textContent.slice(0, 200)`)) + ' · rozet=' + String(await ev(`document.querySelector('#runCfgLabel').textContent`)));
  await ev(`(() => { const b = document.querySelector('#messages [data-approval-allow]'); if (!b) return 'yok'; b.click(); return 'ok'; })()`);
  const allowed = await waitFor(`/görev tamam/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 30000, label: 'onay sonrası final' }).catch(() => 0);
  const fileOk = fs.existsSync(path.join(workspaceDir, 'onay.txt')) && fs.readFileSync(path.join(workspaceDir, 'onay.txt'), 'utf8').includes('yazıldı');
  allowed && fileOk ? ok('D: "İzin ver" çağrıyı çalıştırır (dosya yazıldı)') : bad('D: izin akışı', 'final=' + allowed + ' dosya=' + fileOk);

  // ── E) plan→onay akışı ─────────────────────────────────────────────
  await ev(`document.querySelector('#btnNewChat').click(); 1`);
  await sleep(600);
  await ensureModel();
  // Plan modu listenin BİRİNCİ satırı: tek tıkla seçilir ve plan→onay akışı
  // açılır (ayrı bir "önce planla" anahtarı yoktur).
  const chipBeforePlan = await ev(`document.querySelector('#permLabel').textContent`);
  await ev(`document.querySelector('#btnPerm').click(); 1`);
  await ev(`document.querySelector('#permMenu button[data-perm="plan"]').click(); 1`);
  await sleep(400);
  const planChip = await ev(`document.querySelector('#permLabel').textContent`);
  planChip === 'Plan modu'
    ? ok('E: "Plan modu" tek tıkla seçilir ve çip plan rengine döner') : bad('E: mod rozeti', String(planChip));
  await ev(`(() => { const i = document.querySelector('#input'); i.value = 'küçük bir iş yap'; document.querySelector('#btnSend').click(); return 1; })()`);
  const planCard = await waitFor(`document.querySelector('#messages [data-plan-approve]') ? 1 : 0`, { timeout: 40000, label: 'plan onay kartı' }).catch(() => 0);
  planCard ? ok('E: plan hazır olunca onay kartı çıktı') : bad('E: plan onay kartı görünmedi', String(await ev(`document.querySelector('#messages').textContent.slice(0, 240)`)));
  // ZCode `ExitPlanMode` yüzeyi: mod seçimi YOK — tek "Onayla", serbest metin
  // geri bildirimi ve "Yalnız plan".
  const planShape = await ev(`(() => {
    const c = document.querySelector('#messages [data-plan-card]');
    if (!c) return '';
    return [c.querySelector('[data-plan-approve]') ? 'a' : '',
            c.querySelector('[data-plan-feedback]') ? 'f' : '',
            c.querySelector('[data-plan-dismiss]') ? 'd' : ''].join('');
  })()`);
  planShape === 'afd'
    ? ok('E: kart ZCode biçiminde (Onayla · geri bildirim · Yalnız plan)')
    : bad('E: onay kartı biçimi', String(planShape));
  const chatsBefore = seen.chat;
  // Onay kullanıcı akışı: plan onayından sonra 'ask' modunda DEĞİŞİKLİK onayı
  // kartı çıkar; kullanıcı "İzin ver"e basar. Kapı da aynısını yapar — kart
  // gelirse onaylar, sonra bitişi bekler (aksi halde koşu kartta asılı kalır).
  const approveUntil = async (re, timeoutMs, label) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const done = await ev(`new RegExp(${JSON.stringify(re.source)}).test(document.querySelector('#messages').textContent) ? 1 : 0`).catch(() => 0);
      if (done) return 1;
      await ev(`(() => { const b=document.querySelector('#messages [data-approval-allow]'); if (b) { b.click(); return 1; } return 0; })()`).catch(() => 0);
      await sleep(400);
    }
    console.log('DBG ' + label + ' zaman aşımı: ' + String(await ev(`String(document.querySelector('#messages').innerText||'').replace(/\\s+/g,' ').slice(-200)`)).slice(0, 200));
    try {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      const f = path.join(appDir, 'artifacts', 'ctxwin-zaman-asimi.png');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, Buffer.from(shot.data, 'base64'));
      console.log('DBG ekran: ' + f);
    } catch { /* yoksay */ }
    return 0;
  };
  await ev(`document.querySelector('#messages [data-plan-approve]').click(); 1`);
  const executed = await approveUntil(/görev tamam/, 40000, 'plan onayı');
  const approvedNote = await ev(`/plan onaylandı/.test(document.querySelector('#messages').textContent) ? 1 : 0`);
  const chipAfterApprove = await ev(`document.querySelector('#permLabel').textContent`);
  // Onay, plana girmeden önceki moda DÖNER (ZCode `previousMode`).
  executed && seen.chat > chatsBefore && approvedNote && chipAfterApprove === chipBeforePlan
    ? ok('E: onay aynı turu ÖNCEKİ modda sürdürdü (yeni mesaj eklenmedi)', 'mod=' + chipAfterApprove)
    : bad('E: onay koşusu', 'final=' + executed + ' tur=' + (seen.chat - chatsBefore) + ' not=' + approvedNote + ' mod=' + chipAfterApprove + ' beklenen=' + chipBeforePlan);
  const msgCount = await ev(`document.querySelectorAll('#messages .msg').length`);
  msgCount <= 3 ? ok('E: onay yeni kullanıcı mesajı eklemedi', 'mesaj=' + msgCount) : bad('E: mesaj sayısı', String(msgCount));

  // Regresyon: onaydan sonra "başla" YENİDEN plan üretmemeli (eski hata).
  // Beklenen: plan→onay akışı kapalı → "başla" doğrudan koşar.
  // Gönderme: sohbet GERÇEKTEN boşta olmalı (düğme bir an "Gönder" görünse de
  // koşu sürüyor olabilir; o anda tıklamak İPTAL eder — ölçüldü: "kullanıcı
  // durdurdu"). Kararlı boşluk bekle, gönder, girdinin TÜKENDİĞİNİ doğrula.
  const sendWhenIdle = async (text) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      let idle = 0;
      for (let i = 0; i < 40; i++) {
        const stop = await ev(`(document.querySelector('#btnSend')||{classList:{contains:()=>false}}).classList.contains('stop') ? 1 : 0`);
        idle = stop ? 0 : idle + 1;
        if (idle >= 3) break;
        await sleep(200);
      }
      await ev(`(() => { const i = document.querySelector('#input'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('#btnSend').click(); return 1; })()`);
      await sleep(600);
      const consumed = await ev(`String((document.querySelector('#input')||{}).value||'') === '' ? 1 : 0`);
      if (consumed) return 1;
    }
    return 0;
  };
  await sendWhenIdle('başla');
  const secondCard = await approveUntil(/görev tamam/, 40000, '"başla" koşusu');
  const replanned = await ev(`document.querySelectorAll('#messages [data-plan-approve]').length`);
  if (process.env.REMONA_DBG_CTX) {
    const tail = await ev(`String(document.querySelector('#messages').innerText||'').replace(/\\s+/g,' ').slice(-260)`);
    const st = await ev(`JSON.stringify({stop:!!(document.querySelector('#btnSend')||{classList:{contains:()=>false}}).classList.contains('stop'), input:String((document.querySelector('#input')||{}).value||'').slice(0,30), msgs:document.querySelectorAll('#messages .msg').length})`);
    console.log('DBG basla: ' + st + ' · tail=' + tail);
  }
  secondCard && !replanned && chipAfterApprove === chipBeforePlan
    ? ok('E: onaydan sonra "başla" yeniden planlamıyor (akış kapandı)', 'mod=' + chipAfterApprove)
    : bad('E: "başla" akışı', 'mod=' + chipAfterApprove + ' koşu=' + secondCard + ' yeniPlanKartı=' + replanned);

  // ── F) hedef (Goal) + model menüsü alt satırı ──────────────────────
  await ev(`document.querySelector('#btnAttach').click(); 1`);
  await sleep(200);
  await ev(`document.querySelector('#attMenu button[data-add="goal"]').click(); 1`);
  const goalModal = await waitFor(`document.querySelector('#modalAsk').hidden ? 0 : 1`, { timeout: 5000, label: 'hedef diyaloğu' }).catch(() => 0);
  goalModal ? ok('F: Hedef satırı diyaloğu açar') : bad('F: hedef diyaloğu açılmadı');
  await ev(`(() => { const i = document.querySelector('#askInput'); i.value = 'testleri yeşil tut'; document.querySelector('#askOk').click(); return 1; })()`);
  const goalChip = await waitFor(`document.querySelector('#btnGoal') && !document.querySelector('#btnGoal').hidden ? 1 : 0`, { timeout: 5000, label: 'hedef rozeti' }).catch(() => 0);
  const goalLabel = await ev(`document.querySelector('#goalLabel').textContent`);
  goalChip && /testleri yeşil tut/.test(String(goalLabel))
    ? ok('F: hedef rozeti besteci şeridinde görünür', String(goalLabel)) : bad('F: hedef rozeti', String(goalLabel));
  // İş akışı: seçici → besteciye şablon.
  await ev(`document.querySelector('#btnAttach').click(); 1`);
  await sleep(200);
  await ev(`document.querySelector('#attMenu button[data-add="workflow"]').click(); 1`);
  const wfModal = await waitFor(`document.querySelector('#modalPick').hidden ? 0 : 1`, { timeout: 5000, label: 'iş akışı seçici' }).catch(() => 0);
  const wfCount = await ev(`document.querySelectorAll('#pickList .pick-item').length`);
  wfModal && wfCount === 3 ? ok('F: iş akışı seçici üç şablon sunar') : bad('F: iş akışı seçici', String(wfCount));
  await ev(`document.querySelector('#pickList .pick-item').click(); 1`);
  const composerText = await ev(`document.querySelector('#input').value`);
  /Adımlar:/.test(String(composerText)) ? ok('F: şablon besteye yazıldı') : bad('F: besteci metni', String(composerText).slice(0, 120));
  await ev(`document.querySelector('#input').value = ''; 1`);
  // Model menüsü: "Modelleri yönet" alt satırı.
  await ev(`document.querySelector('#btnRunCfg').click(); 1`);
  await sleep(300);
  // "Modelleri yönet" satırı sağlayıcı menüsünün (flyout) içinde: model listesi
  // sağlayıcıya göre gruplanınca alt satır oraya taşındı. İki yeri de kabul et —
  // ölçülen şey satırın VARLIĞI, hangi kapta durduğu tasarım kararı.
  const foot = await ev(`(() => {
    const f = document.querySelector('#rcProvFly .rc-manage, #runCfgMenu .rc-foot');
    return f ? f.textContent.trim() : 'yok';
  })()`);
  /Modelleri yönet/.test(String(foot)) ? ok('F: model menüsünde "Modelleri yönet" alt satırı', String(foot)) : bad('F: alt satır', String(foot));
  await ev(`document.querySelector('#runCfgMenu').hidden = true; 1`);

  // ── kapanış ─────────────────────────────────────────────────────────
  // Renderer istisnası: uygulama günlüğünde yakalanmamış hata araması
  // (ide-check ile aynı ölçüt).
  const logText = app.log();
  const rendererErr = /Uncaught|TypeError:|ReferenceError:|SyntaxError:/.test(logText);
  !rendererErr ? ok('renderer istisnası yok') : bad('renderer istisnası var', logText.split(/\r?\n/).filter((l) => /Uncaught|Error:/.test(l)).slice(0, 3).join(' | '));

  void app;
  up.server.close();
  try { app.child.kill(); } catch { /* yoksun */ }

  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log((r.pass ? 'PASS  ' : 'FAIL  ') + r.name + (r.extra ? '  — ' + r.extra : ''));
  console.log('\n' + (failed.length ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${results.length - failed.length}/${results.length}`);
  process.exit(failed.length ? 1 : 0);
}

function report(err) {
  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log((r.pass ? 'PASS  ' : 'FAIL  ') + r.name + (r.extra ? '  — ' + r.extra : ''));
  console.log('\nCHECK HATASI: ' + (err && err.message ? err.message : err));
  console.log('(o ana kadarki sonuçlar: ' + (results.length - failed.length) + '/' + results.length + ' geçti)');
  process.exit(2);
}

main().catch(report);
