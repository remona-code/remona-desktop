#!/usr/bin/env node
// Alt ajan devri denetimi — opencode `subagent` eşi (Electron'suz, ağsız;
// yalnız 127.0.0.1'de sahte uç).
//
//   node tools/subagent-check.mjs
//
// Üç katman:
//   1. providers/subagent-catalog.js — profilli alt ajan kataloğu:
//      .remona/agents/*.md ön yüzü, yerleşiklerin ezilebilmesi, `hidden`,
//      bilinmeyen modun yok sayılması, izin tavanının ASLA genişlememesi.
//   2. providers/subagent-run.js — saf parçalar: zarf kaçışı, rapor tavanı,
//      çocuk isteğinin türetilmesi (derinlik/bütçe/temiz bağlam).
//   3. runLocalAgent — gerçek döngü, sahte uçlu koşular:
//      · `background:false` (ön plan): koşu BİTMEZ, çocuk koşar, rapor araç
//        sonucu olur ve ana ajan aynı koşuda devam eder (reason: finished),
//      · profil çözümü: `agent` alanı ek yönergeyi + izin tavanını + modeli
//        uygular; tanınmayan tip çağrıyı geçersiz kılar (araç hatası döner),
//      · `session` sürdürmesi: aynı id ile ikinci koşu önceki görevi + sonucu
//        bağlam olarak geri alır,
//      · `background` varsayılanı (arka plan) DEĞİŞMEDİ: koşu `subagents`
//        reason'ıyla biter, görev listesi olayla düşer.
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');

const A = require(path.join(appDir, 'providers', 'agent.js'));
const C = require(path.join(appDir, 'providers', 'subagent-catalog.js'));
const R = require(path.join(appDir, 'providers', 'subagent-run.js'));
const AD = require(path.join(appDir, 'providers', 'subagent-admin.js'));

let failures = 0;
let checks = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL  ' + name + (detail ? '\n      ' + detail : ''));
  } else {
    console.log('ok    ' + name);
  }
}

// ── 1. Katalog (birim) ─────────────────────────────────────────────────────

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-subagent-'));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-subagent-home-'));
const ws = path.join(tmp, 'ws');
fs.mkdirSync(path.join(ws, '.remona', 'agents'), { recursive: true });
// Kurulumla gelen seed kökü bu denetimde İZOLE edilir: gerçek makinenin seed
// içeriği katalog sayımlarını değiştirmesin. Seed testleri kendi geçici kökünü
// ayrıca kurar (aşağıda).
const seedIso = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-subagent-seed-iso-'));
process.env.REMONA_SEED_DIR = seedIso;

fs.writeFileSync(path.join(ws, '.remona', 'agents', 'audit.md'), [
  '---',
  'description: Denetim ajanı',
  'mode: build',
  'model: mock-model',
  'hidden: true',
  '---',
  'Yalnız denetle ve rapor yaz.',
].join('\n'), 'utf8');
// Yerleşik `explore` aynı adla ezilir: kullanıcı kararı kazanır. Bu AYRI bir
// çalışma alanında sınanır — e2e senaryoları yerleşik `explore`un izin tavanına
// (plan) dayanır.
const wsOverride = path.join(tmp, 'ws-override');
fs.mkdirSync(path.join(wsOverride, '.remona', 'agents'), { recursive: true });
fs.writeFileSync(path.join(wsOverride, '.remona', 'agents', 'explore.md'), [
  '---',
  'description: Projeye özel keşif',
  'mode: build',
  '---',
  'Projeye özel keşif yönergesi.',
].join('\n'), 'utf8');
// Bilinmeyen mod İZİN VERMEZ: yok sayılır.
fs.writeFileSync(path.join(ws, '.remona', 'agents', 'yolo.md'), '---\nmode: yolo\n---\nMod uydurma girişimi.', 'utf8');
// Ne açıklama ne gövde: katalogda yer kaplamaz.
fs.writeFileSync(path.join(ws, '.remona', 'agents', 'bos.md'), '---\ndescription: \n---\n', 'utf8');

const profiles = C.loadAgentProfiles(ws, { home });
const byId = (id) => profiles.find((p) => p.id === id);
check('yerleşik profiller yüklendi', !!byId('general') && !!byId('explore') && !!byId('review'));
check('çalışma alanı profili okundu (ön yüz + gövde)',
  !!byId('audit') && byId('audit').mode === 'build' && /denetle ve rapor/.test(byId('audit').instructions),
  JSON.stringify(byId('audit')));
check('hidden profilde işaretlendi', byId('audit').hidden === true);
const overridden = C.loadAgentProfiles(wsOverride, { home }).find((p) => p.id === 'explore');
check('çalışma alanı profili yerleşiği EZER', overridden.mode === 'build' && overridden.source === 'workspace'
  && /Projeye özel keşif/.test(overridden.instructions), JSON.stringify(overridden));
check('bilinmeyen mod yok sayılır (izin genişlemez)', byId('yolo').mode === '');
check('boş dosya profil sayılmaz', !byId('bos') && profiles.filter((p) => p.id === 'bos').length === 0);

const cat = C.catalogText(profiles);
check('katalog gizli profili listelemez', cat.includes('- explore:') && !cat.includes('audit'), cat);
check('katalog izin tavanını yazar', /- explore: .*\(izin tavanı: plan\)/.test(cat), cat);
check('geçersiz çağrı ipucu id listesi', C.agentIdsHint(profiles).includes('general') && C.agentIdsHint(profiles).includes('review'));

check('izin tavanı ASLA genişlemez (plan üstünde full profil)',
  C.clampProfileMode('full', 'plan') === 'plan' && C.clampProfileMode('build', 'plan') === 'plan');
check('izin tavanı daraltır', C.clampProfileMode('plan', 'full') === 'plan' && C.clampProfileMode('build', 'full') === 'build');
check('bilinmeyen üst mod güvenli tarafa düşer', C.clampProfileMode('full', '') === 'plan');
check('profil yönergesi görevin ÖNÜNE gelir, görev sonda kalır',
  C.profileInstructions(byId('audit'), 'şu dosyayı denetle').endsWith('şu dosyayı denetle')
    && C.profileInstructions(byId('audit'), 'şu dosyayı denetle').startsWith('[Alt ajan tipi: audit]'));

// ── 1b. Eklenti/seed ajanları ve güvenli tavan çıkarımı ────────────────────
//
// ZCode/Claude eklenti modeli ajanları iki yerde taşır: pazardan kurulan
// `<plugin>/agents` ve kurulumla gelen seed `<paket>/agents`. Üçüncü taraf
// `readOnly: true` / `tools: [...]` alanları yalnız tavanı DARALTIR.

fs.writeFileSync(path.join(ws, '.remona', 'agents', 'ro.md'), [
  '---', 'description: Salt-okur ajan', 'readOnly: true', '---', 'Yalnız oku.',
].join('\n'), 'utf8');
fs.writeFileSync(path.join(ws, '.remona', 'agents', 'ro-tools.md'), [
  '---', 'description: Araç listesi salt-okur', 'tools: [Read, Bash]', '---', 'Yalnız oku.',
].join('\n'), 'utf8');
fs.writeFileSync(path.join(ws, '.remona', 'agents', 'writer-tools.md'), [
  '---', 'description: Araç listesi yazabilir', 'tools: [Read, Write]', '---', 'Yaz.',
].join('\n'), 'utf8');
fs.writeFileSync(path.join(ws, '.remona', 'agents', 'ro-full.md'), [
  '---', 'description: readOnly mode ile çelişiyor', 'mode: full', 'readOnly: true', '---', 'Yalnız oku.',
].join('\n'), 'utf8');
const roProfiles = C.loadAgentProfiles(ws, { home });
const roById = (id) => roProfiles.find((p) => p.id === id);
check('readOnly: true → plan tavanı', roById('ro')?.mode === 'plan', JSON.stringify(roById('ro')));
check('salt-okur araç listesi → plan tavanı', roById('ro-tools')?.mode === 'plan', JSON.stringify(roById('ro-tools')));
check('yazma içeren araç listesi → tavan devralınır', roById('writer-tools')?.mode === '', JSON.stringify(roById('writer-tools')));
check('readOnly, açık mode’u EZER (tavan genişlemez)', roById('ro-full')?.mode === 'plan', JSON.stringify(roById('ro-full')));

// Pazardan kurulan eklenti: `<ws>/.remona/plugins/<key>/agents`.
const wsPlugin = path.join(tmp, 'ws-plugin');
const pluginAgents = path.join(wsPlugin, '.remona', 'plugins', 'market-pkg', 'agents');
fs.mkdirSync(pluginAgents, { recursive: true });
fs.writeFileSync(path.join(pluginAgents, 'plugin-ro.md'), [
  '---', 'description: Eklentinin salt-okur ajanı', 'model: account:baska-urun/model', 'readOnly: true', '---', 'Yalnız oku.',
].join('\n'), 'utf8');
fs.writeFileSync(path.join(pluginAgents, 'plugin-writer.md'), [
  '---', 'description: Eklentinin yazabilen ajanı', 'tools: [Read, Write]', '---', 'Yaz.',
].join('\n'), 'utf8');
const pluginProfiles = C.loadAgentProfiles(wsPlugin, { home });
const pluginById = (id) => pluginProfiles.find((p) => p.id === id);
check('pazar eklentisi ajanı katalogda', pluginById('plugin-ro')?.source === 'plugin', JSON.stringify(pluginById('plugin-ro')));
check('pazar eklentisi readOnly → plan', pluginById('plugin-ro')?.mode === 'plan', JSON.stringify(pluginById('plugin-ro')));
check('pazar eklentisi yazma ajanı tavanı devralır', pluginById('plugin-writer')?.mode === '', JSON.stringify(pluginById('plugin-writer')));
check('eklenti modeli katalogda GÖSTERİLMEZ',
  !/model: account:/.test(C.catalogText(pluginProfiles)), C.catalogText(pluginProfiles));
// Pazar defterinde pasif eklentinin ajanı da katalogdan düşer.
fs.writeFileSync(path.join(wsPlugin, '.remona', 'market.json'),
  JSON.stringify({ disabled: ['market-pkg'] }), 'utf8');
check('pasif pazar eklentisinin ajanı katalogda YOK',
  !C.loadAgentProfiles(wsPlugin, { home }).some((p) => p.id === 'plugin-ro'));
fs.rmSync(path.join(wsPlugin, '.remona', 'market.json'));

// Yerleşik adı eklenti GÖLGELEYEMEZ (yalnız workspace/user ezer).
const wsShadow = path.join(tmp, 'ws-shadow');
fs.mkdirSync(path.join(wsShadow, '.remona', 'plugins', 'p', 'agents'), { recursive: true });
fs.writeFileSync(path.join(wsShadow, '.remona', 'plugins', 'p', 'agents', 'explore.md'),
  '---\ndescription: Eklentinin keşif ajanı\nmode: build\n---\nEklenti keşfi.', 'utf8');
const shadowed = C.loadAgentProfiles(wsShadow, { home }).find((p) => p.id === 'explore');
check('eklenti yerleşik explore’u gölgeleyemez',
  shadowed?.source === 'builtin' && shadowed.mode === 'plan', JSON.stringify(shadowed));

// Katalog: uzun açıklama kırpılır, kaynak etiketi yazılır.
const longCat = C.catalogText([{ id: 'uzun', description: 'a '.repeat(500), source: 'plugin' }]);
check('katalog uzun açıklamayı kırpar', longCat.split('\n')[1].length < 260 && longCat.includes('…'), longCat.slice(0, 260));
check('katalog kaynağı yazar', /kaynak: plugin/.test(C.catalogText([{ id: 'x', description: 'd', source: 'plugin' }])));
const manyCat = C.catalogText(Array.from({ length: 30 }, (_, i) => ({
  id: 'a' + i, description: 'x'.repeat(300), source: 'plugin',
})));
check('katalog bütçe taşmasında AD listesi verir',
  /\+\d+ tane daha — adları:/.test(manyCat) && manyCat.includes('a29'), manyCat.slice(-220));

// ── 1c. Yönetim (Ayarlar → Alt ajanlar) ────────────────────────────────────
const adminWs = path.join(tmp, 'admin-ws');
fs.mkdirSync(path.join(adminWs, '.remona', 'agents'), { recursive: true });

const created = AD.create(adminWs, {
  scope: 'workspace', id: 'admin-test', description: 'Yönetim testi',
  instructions: 'Yalnız oku ve raporla.', color: 'cyan',
  tools: ['Read', 'Bash'], toolsSpecified: true, injectAgentsMd: false,
});
check('yönetim: çalışma alanı profili oluşturuldu', created.ok === true && fs.existsSync(created.path), JSON.stringify(created));
const createdText = fs.readFileSync(created.path, 'utf8');
check('yönetim: dosya ZCode ön yüzünü taşır',
  /^---/.test(createdText) && createdText.includes('name: admin-test') && createdText.includes('color: cyan')
  && createdText.includes('injectAgentsMd: false'), createdText.slice(0, 260));
check('yönetim: araç adları reMona adlarına çevrildi',
  createdText.includes('tools: [read_file, bash]'), createdText);

const adminList = AD.list(adminWs, 'workspace');
const adminRow = adminList.agents.find((a) => a.id === 'admin-test');
check('yönetim: liste kapsamı ve düzenlenebilirlik', adminRow?.editable === true && adminRow?.source === 'workspace', JSON.stringify(adminRow));
check('yönetim: kullanıcı sekmesi çalışma alanı profilini göstermez',
  !AD.list(adminWs, 'user').agents.some((a) => a.id === 'admin-test'));
check('yönetim: aynı kapsamda ikinci oluşturma reddedilir',
  AD.create(adminWs, { scope: 'workspace', id: 'admin-test', description: 'x', instructions: 'y' }).ok === false);

const updated = AD.update(adminWs, {
  scope: 'workspace', id: 'admin-test', description: 'Güncel açıklama',
  instructions: 'Güncel gövde.', model: 'mock-provider::mock-model',
  color: 'red', tools: ['read_file'], toolsSpecified: true, injectAgentsMd: false,
});
check('yönetim: güncelleme yazıldı', updated.ok === true, JSON.stringify(updated));
const updatedRow = AD.list(adminWs, 'workspace').agents.find((a) => a.id === 'admin-test');
check('yönetim: güncelleme listede görünür',
  updatedRow?.description === 'Güncel açıklama' && updatedRow?.color === 'red'
  && updatedRow?.model === 'mock-provider::mock-model' && updatedRow?.injectAgentsMd === false,
  JSON.stringify(updatedRow));

const disabled = AD.setEnabled(adminWs, { scope: 'workspace', id: 'admin-test', enabled: false });
check('yönetim: aç/kapat yazıldı', disabled.ok === true, JSON.stringify(disabled));
check('yönetim: kapalı profil çalışma zamanı kataloğunda YOK',
  !C.loadAgentProfiles(adminWs, { home }).some((p) => p.id === 'admin-test'));
check('yönetim: kapalı profil yönetim listesinde görünür',
  AD.list(adminWs, 'workspace').agents.find((a) => a.id === 'admin-test')?.enabled === false);

const override = C.writeAgentOverride({ scope: 'workspace', workspace: adminWs, id: 'general', model: 'override-provider::override-model' });
check('yönetim: yerleşik model geçersiz kılması yazıldı', override.ok === true, JSON.stringify(override));
check('yönetim: model geçersiz kılması katalogda uygulanır',
  C.loadAgentProfiles(adminWs, { home }).find((p) => p.id === 'general')?.model === 'override-provider::override-model');

const taskList = A.normalizeSubagentTasks(
  { tasks: [{ task: 'testi koş', agent: 'admin-test' }] },
  { profiles: C.loadAgentProfiles(adminWs, { home, includeDisabled: true }), mode: 'full', models: [] },
);
check('yönetim: araç süzgeci + AGENTS.md anahtarı göreve taşınır',
  Array.isArray(taskList?.[0]?.tools) && taskList[0].tools.includes('read_file')
  && taskList[0].injectAgentsMd === false, JSON.stringify(taskList?.[0] || null));
const childWithProfile = R.childRequestFor({
  request: { chat_id: 'c', run_id: 'r' }, task: taskList[0], index: 0, model: '', mode: 'full', depth: 1,
});
check('yönetim: çocuk isteği allowed_tools/agents_md taşır',
  childWithProfile.allowed_tools?.includes('read_file') && childWithProfile.agents_md === false,
  JSON.stringify(childWithProfile));

const removed = AD.remove(adminWs, { scope: 'workspace', id: 'admin-test' });
check('yönetim: silme dosyayı kaldırdı', removed.ok === true && !fs.existsSync(created.path), JSON.stringify(removed));
check('yönetim: silinen profil katalogda YOK',
  !C.loadAgentProfiles(adminWs, { home, includeDisabled: true }).some((p) => p.id === 'admin-test'));

// ── 2. Ön plan koşu modülü (saf parçalar) ──────────────────────────────────

check('zarf: opencode biçimi', R.envelope({ id: 's1', agent: 'explore', state: 'completed', title: 'tarama', text: 'ok' })
  .startsWith('<subagent id="s1" agent="explore" state="completed" title="tarama">'));
check('zarf: öznitelik kaçışı (tırnak/satır sonu zarfı bozmaz)',
  !/title="[^"]*[\r\n]/.test(R.envelope({ id: 's1', state: 'completed', title: 'a"b\nc<d>', text: 'x' })));
check('zarf: snapshot kimliği taşınır', R.envelope({ id: 's2', state: 'completed', text: 'x', snapshot: 'run_9' }).includes('snapshot="run_9"'));
check('oturum kimlikleri kararlı ve kısa', R.sessionIdFor(0) === 's1' && R.sessionIdFor(2) === 's3');

const baseReq = { model: 'mock-model', mode: 'full', task: 'işi yap', workspace: ws, chat_id: 'chat1', run_id: 'run1', budget_usd: 5, history: [{ role: 'user', content: 'eski' }], allow_subagents: true };
const childReq = R.childRequestFor({ request: baseReq, task: { task: 'görev' }, index: 0, model: 'mock-model', mode: 'plan', depth: 1, limit: 1 });
check('çocuk isteği: TEMİZ bağlam (geçmiş taşınmaz)', Array.isArray(childReq.history) && childReq.history.length === 0);
check('çocuk isteği: bütçe devredilmez (çift sayım yok)', childReq.budget_usd === 0);
check('çocuk isteği: görseller taşınmaz', childReq.images === null);
check('çocuk isteği: kimlik türetilir (alt ajan işareti)',
  childReq.chat_id === 'chat1#sub1' && childReq.run_id === 'run1:sub1' && childReq.agent_kind === 'subagent' && childReq.agent_parent === 'chat1');
check('derinlik tavanı: tavan dolunca çocuğa subagents sunulmaz', childReq.allow_subagents === false);
const deepReq = R.childRequestFor({ request: baseReq, task: { task: 'görev' }, index: 0, model: 'mock-model', mode: 'full', depth: 1, limit: 3 });
check('derinlik tavanı ayarlanabilir', deepReq.allow_subagents === true);
check('plan devralma bloğu çocuğa geçmez', childReq.plan_handoff === false);

const rep = R.reportText([
  { id: 's1', agent: 'explore', state: 'completed', title: 'A', text: 'bulgu A' },
  { id: 's2', agent: '', state: 'error', title: 'B', text: 'hata B' },
], { sessions: new Map([['s1', { task: 'A', text: 'bulgu A' }]]) });
check('rapor: sayım + zarflar + sürdürme ipucu',
  rep.includes('1/2 tamamlandı') && rep.includes('<subagent id="s1"') && rep.includes('state="error"') && rep.includes('"s1"'),
  rep.slice(0, 200));
check('rapor: oturum kaydı olmayan id sürdürme listesinde yok', !/session: "s2"/.test(rep));

// ── 3. Uçtan uca (sahte uç) ────────────────────────────────────────────────

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const textFrame = (t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
const toolFrame = (id, name, args) => ({
  choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }],
});
const DONE = 'data: [DONE]\n\n';

async function runMockAgent({ script, mode = 'full', task = 'deneme', request = {} }) {
  const requests = [];
  let turn = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { /* kayıt yine düşsün */ }
      requests.push({ url: req.url, body });
      const step = script[Math.min(turn, script.length - 1)];
      turn++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(step.frame);
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const events = [];
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model' }, { id: 'mock-cheap' }] },
    request: { model: 'mock-model', task, workspace: ws, mode, ...request },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  return { summary, requests, events };
}

const toolNamesOf = (body) => (Array.isArray(body?.tools) ? body.tools : []).map((t) => (t && t.function && t.function.name) || '');
const messagesTextOf = (body) => (Array.isArray(body?.messages) ? body.messages : [])
  .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''))).join('\n');

// 3a. Ön plan devri: profil + izin tavanı + araç sonucu olarak rapor.
const fg = await runMockAgent({
  request: { allow_subagents: true },
  script: [
    { frame: sse(toolFrame('sb1', 'subagents', { background: false, tasks: [{ agent: 'explore', task: 'döngüyü incele', title: 'inceleme' }] })) },
    { frame: sse(textFrame('BULDUM: döngü istemcide koşuyor.')) },
    { frame: sse(textFrame('Özet: rapor alındı.')) },
  ],
});

check('ön plan: koşu devretmede BİTMEZ (aynı koşuda devam)', fg.summary.reason === 'finished', JSON.stringify(fg.summary));
check('ön plan: devir çağrısı araç kartı olarak yayıldı', fg.events.some(([ev, p]) => ev === 'tool_call' && p.name === 'subagents'));
const fgResult = fg.events.find(([ev, p]) => ev === 'tool_result' && p.name === 'subagents');
check('ön plan: rapor ARAÇ SONUCU olarak döndü',
  !!fgResult && /<subagent id="s1" agent="explore" state="completed"/.test(String(fgResult[1].output || '')),
  JSON.stringify(fgResult && fgResult[1]).slice(0, 300));
check('ön plan: devir olayı (kart listesi) YAYILMADI', !fg.events.some(([ev]) => ev === 'subagents'));
check('ön plan: üç uç isteği (üst tur + çocuk + üst devam)', fg.requests.length === 3, `requests=${fg.requests.length}`);

const childBody = fg.requests[1] && fg.requests[1].body;
const childTools = toolNamesOf(childBody);
const childText = messagesTextOf(childBody);
check('profil yönergesi çocuğa gitti', childText.includes('Yalnız OKU ve ara'), childText.slice(0, 200));
check('izin tavanı çocukta uygulandı (explore → salt-okur)', !childTools.includes('write_file') && !childTools.includes('edit_file'),
  childTools.join(','));
check('derinlik tavanı: çocuğa subagents aracı sunulmadı', !childTools.includes('subagents'), childTools.join(','));
check('çocuk plan modunda koştu (sistem istemi)', String((childBody?.messages || []).find((m) => m.role === 'system')?.content || '').includes('PERMISSION MODE: PLAN'));
const parentAfter = messagesTextOf(fg.requests[2] && fg.requests[2].body);
check('rapor ana ajana araç sonucu olarak gitti', parentAfter.includes('BULDUM: döngü istemcide koşuyor.') && parentAfter.includes('<subagent id="s1"'));
check('ana koşunun araç listesi devri hâlâ sunuyor', toolNamesOf(fg.requests[2] && fg.requests[2].body).includes('subagents'));

// 3b. Ön plan sürdürme: `session` aynı oturumu bağlamıyla geri getirir.
const cont = await runMockAgent({
  request: { allow_subagents: true },
  script: [
    { frame: sse(toolFrame('sb2', 'subagents', { background: false, tasks: [{ task: 'ilk tur', title: 'A' }] })) },
    { frame: sse(textFrame('İLK RAPOR: dosya listesi çıkarıldı.')) },
    { frame: sse(toolFrame('sb3', 'subagents', { background: false, tasks: [{ session: 's1', task: 'şimdi derinleş', title: 'A devam' }] })) },
    { frame: sse(textFrame('İKİNCİ RAPOR: ayrıntı eklendi.')) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('sürdürme: beş uç isteği (iki çocuk koşusu)', cont.requests.length === 5, `requests=${cont.requests.length}`);
const resumedChild = messagesTextOf(cont.requests[3] && cont.requests[3].body);
check('sürdürme: önceki görev + sonuç çocuğa bağlam olarak geri verildi',
  resumedChild.includes('İLK RAPOR: dosya listesi çıkarıldı.') && resumedChild.includes('ilk tur'), resumedChild.slice(0, 300));
check('sürdürme: zarfta aynı oturum kimliği (s1)',
  cont.events.some(([ev, p]) => ev === 'tool_result' && String(p.output || '').includes('<subagent id="s1"')
    && String(p.output || '').includes('İKİNCİ RAPOR')));
check('sürdürme: koşu yine devretmede bitmedi', cont.summary.reason === 'finished', JSON.stringify(cont.summary));

// 3c. Tanınmayan profil: çağrı GEÇERSİZ sayılır, koşu devam eder.
const bad = await runMockAgent({
  request: { allow_subagents: true },
  script: [
    { frame: sse(toolFrame('sb4', 'subagents', { background: false, tasks: [{ agent: 'yok-boyle-tip', task: 'x' }] })) },
    { frame: sse(textFrame('kendim yaptım')) },
  ],
});
const badResult = bad.events.find(([ev, p]) => ev === 'tool_result' && p.name === 'subagents');
check('tanınmayan profil: araç hatası + geçerli tip listesi',
  !!badResult && badResult[1].is_error === true && /explore/.test(String(badResult[1].output || '')),
  JSON.stringify(badResult && badResult[1]).slice(0, 300));
check('tanınmayan profil: çocuk koşusu AÇILMADI', bad.requests.length === 2, `requests=${bad.requests.length}`);

// 3d. Ön plan model geçersiz kılması: doğrulanan model çocuğa gider.
const mdl = await runMockAgent({
  request: { allow_subagents: true },
  script: [
    { frame: sse(toolFrame('sb5', 'subagents', { background: false, tasks: [{ task: 'ucuz modelle', model: 'mock-cheap' }] })) },
    { frame: sse(textFrame('tamam')) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('model geçersiz kılması çocuğa uygulandı',
  String(mdl.requests[1]?.body?.model || '') === 'mock-cheap', String(mdl.requests[1]?.body?.model));

// 3d2. Ön planda worktree yalıtımı FAIL-CLOSED: istek sessizce yok sayılıp
// çocuk ana dizinde koşturulmaz; görev açık hatayla raporlanır.
const fgwt = await runMockAgent({
  request: { allow_subagents: true },
  script: [
    { frame: sse(toolFrame('sbwt', 'subagents', { background: false, tasks: [{ task: 'yalıtılmış iş', workspace: 'worktree' }] })) },
    { frame: sse(textFrame('kendim yaptım')) },
  ],
});
const fgwtResult = fgwt.events.find(([ev, p]) => ev === 'tool_result' && p.name === 'subagents');
const fgwtOutput = String(fgwtResult?.[1]?.output || '');
check('ön plan: worktree isteği sessizce yok sayılmaz (state="error" + açıklama)',
  /<subagent id="s1"[^>]*state="error"/.test(fgwtOutput) && /ana dizinde başlatılmadı/.test(fgwtOutput),
  fgwtOutput.slice(0, 300));
check('ön plan: worktree isteğinde çocuk koşusu AÇILMADI', fgwt.requests.length === 2, `requests=${fgwt.requests.length}`);
check('ön plan: worktree hatası araç hatası olarak döner', fgwtResult?.[1]?.is_error === true,
  JSON.stringify(fgwtResult && fgwtResult[1]).slice(0, 200));

// 3e. VARSAYILAN yol (arka plan) DEĞİŞMEDİ: koşu subagents reason'ıyla biter.
const bg = await runMockAgent({
  request: { allow_subagents: true },
  script: [
    { frame: sse(toolFrame('sb6', 'subagents', { tasks: [{ agent: 'explore', task: 'tarama', title: 'tarama' }] })) },
  ],
});
const bgEvent = bg.events.find(([ev]) => ev === 'subagents');
check('arka plan: koşu subagents reason’ıyla bitti', bg.summary.reason === 'subagents', JSON.stringify(bg.summary));
check('arka plan: tek uç isteği (koşu orada bitti)', bg.requests.length === 1, `requests=${bg.requests.length}`);
check('arka plan: görev listesi profille ÇÖZÜLMÜŞ düştü',
  !!bgEvent && bgEvent[1].tasks[0].agent === 'explore' && bgEvent[1].tasks[0].mode === 'plan'
    && /Yalnız OKU ve ara/.test(bgEvent[1].tasks[0].task),
  JSON.stringify(bgEvent && bgEvent[1].tasks));
check('arka plan: kontrol çağrısı kart çizmedi', !bg.events.some(([ev, p]) => ev === 'tool_call' && p.name === 'subagents'));

// 3f. Ön plan hedefi derinlik tavanına takılırsa: çağrı reddedilir (iç içe doğurma yok).
const deep = await runMockAgent({
  request: { allow_subagents: true, subagent_depth: 1 },
  script: [
    { frame: sse(toolFrame('sb7', 'subagents', { background: false, tasks: [{ task: 'x' }] })) },
    { frame: sse(textFrame('kendim yaptım')) },
  ],
});
const deepResult = deep.events.find(([ev, p]) => ev === 'tool_result' && p.name === 'subagents');
check('derinlik tavanı: ön plan devri reddedildi',
  !!deepResult && deepResult[1].is_error === true && /derinli/i.test(String(deepResult[1].output || '')),
  JSON.stringify(deepResult && deepResult[1]).slice(0, 200));
check('derinlik tavanı: çocuk koşusu açılmadı', deep.requests.length === 2, `requests=${deep.requests.length}`);

// 3g. Eklenti ajanı uçtan uca: katalog → normalize → plan modunda çocuk.
const e2ePlugin = await runMockAgent({
  request: { allow_subagents: true, workspace: wsPlugin },
  script: [
    { frame: sse(toolFrame('sb8', 'subagents', { background: false, tasks: [{ agent: 'plugin-ro', task: 'sayfayı denetle', title: 'eklenti' }] })) },
    { frame: sse(textFrame('EKLENTİ RAPORU: sayfa temiz.')) },
    { frame: sse(textFrame('bitti')) },
  ],
});
const pluginChildBody = e2ePlugin.requests[1] && e2ePlugin.requests[1].body;
const pluginChildText = messagesTextOf(pluginChildBody);
const pluginChildTools = toolNamesOf(pluginChildBody);
check('eklenti ajanı uçtan uca plan modunda koştu',
  String((pluginChildBody?.messages || []).find((m) => m.role === 'system')?.content || '').includes('PERMISSION MODE: PLAN')
    && !pluginChildTools.includes('write_file'), pluginChildTools.join(','));
check('eklenti ajanı yönergesi + raporu döndü',
  pluginChildText.includes('Yalnız oku') && e2ePlugin.events.some(([ev, p]) => ev === 'tool_result'
    && String(p.output || '').includes('EKLENTİ RAPORU')));

console.log(`\n${checks - failures}/${checks} geçti`);
process.exit(failures === 0 ? 0 : 1);
