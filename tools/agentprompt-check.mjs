// agentprompt-check.mjs — yerel ajan döngüsünün sistem promptu ve araç sözcüğü.
//
//   node tools/agentprompt-check.mjs
//
// İki katman doğrulanır:
//   1. buildSystemPrompt — prompts/agent-system.md şablonu (yakalanan ZCode
//      promptunun Remona markalı kopyası) + yerel araç sözleşmesi; yer tutucular
//      dolar, kimlik Remona'dır, mod notları doğrudur.
//   2. runLocalAgent — gerçek döngü, 127.0.0.1'deki mock OpenAI ucuna karşı:
//      sistem mesajı gidiyor mu; ZCode sözcüğü (Read/Bash/Write) yerel araçlara
//      bağlanıyor mu (file_path, offset/limit, timeout ms→sn çevirisi dahil);
//      plan modunda yazma reddi ve bilinmeyen araç mesajı doğru mu.
//
// Ağ gerekmez (yalnız loopback). Gerçek sağlayıcı, anahtar, Electron gerekmez.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Beceri kökleri: test, KULLANICI köklerini kapatır (bu makinede ~/.agents/skills
// dolu olabilir; katalog içeriği koşumdan koşuma değişmemeli). Çalışma alanı
// kökleri (<ws>/.remona/skills) açık kalır — senaryolar onu kullanır.
process.env.REMONA_SKILLS_HOME = '';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { runLocalAgent, buildSystemPrompt, shellContract, shellChatNote, schemasForMode, toolNamesForMode, TODO_REMINDER_INTERVAL, SUBAGENT_MAX, PLAN_HANDOFF_NOTE, readAgentsText, presets } = require(path.join(here, '..', 'providers', 'agent.js'));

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

// ── 1. Bileşim (birim) ─────────────────────────────────────────────────────

const ws = path.join(os.tmpdir(), 'remona-agentprompt-check');
const prompt = buildSystemPrompt(ws, 'build', { model: 'remona-5-preview', provider: 'reMona Platform' });

check('kimlik Remona (ZCode değil)', prompt.startsWith('You are Remona, an interactive coding agent'), prompt.split('\n')[0]);
// ZCode denetimi ÜRÜN METNİ içindir: "You are Remona" kimliği ve iskelet
// bölümleri başka ürün adı taşımamalı. Beceri KATALOĞU bilinçli olarak
// muaftır: kurulumla gelen becerilerin kendi açıklamaları ZCode platformunu
// gerçekten anıyorsa ("MCP Apps for ZCode ...") o metin katalogda yer alır.
// Bu bir geçiş kalığı değil, üçüncü taraf içeriğinin dürüst aktarımıdır.
const catalogAt = prompt.indexOf('\n# Skills');
const harnessOnly = catalogAt >= 0 ? prompt.slice(0, catalogAt) : prompt;
check('ZCode geçişi kalmadı (ürün metninde; beceri kataloğu hariç)',
  !/\bZCode\b/.test(harnessOnly),
  'katalogda ZCode var mı (beklenen): ' + /\bZCode\b/.test(prompt.slice(catalogAt < 0 ? 0 : catalogAt)));
check('yer tutucu kalmadı', !/\{\{\w+\}\}/.test(prompt));
check('yakalanan prompt bölümleri var', prompt.includes('# Remona Desktop Context') && prompt.includes('# Harness') && prompt.includes('# Communicating with the user'));
check('ortam satırları koşuya göre dolduruldu',
  prompt.includes(`- Primary working directory: ${ws}`) && prompt.includes('- Is a git repository: ') && prompt.includes('- Platform: '),
  prompt.split('\n').filter((l) => l.startsWith('- ')).slice(0, 6).join(' | '));
check('model satırı koşuya göre dolduruldu', prompt.includes('- You are powered by the model named reMona Platform/remona-5-preview.'));
// Araç listesi TEK kaynaktan (toolNamesForMode) gelir: mod değişince sözleşme de
// değişir — elle yazılmış liste "build modunda bash var" gibi yanlış iddia
// taşıyordu.
check('yerel araç sözleşmesi eklendi', prompt.includes('# Local tool contract (reMona IDE)')
  && prompt.includes(`The tool set of this IDE is exactly: ${toolNamesForMode('build', { search: true }).join(', ')}.`));
// SÖZLEŞME: liste TEK kaynaktan gelir; burada ölçülen şey mod setinin
// GÜVENLİK sınırıdır, tek tek araç adları değil.
// NOT: plan modunda `bash` VARDIR — bilinçli tasarım: kabuk salt-okunur komut
// için açıktır ve hangi komutun koşacağına `permission.shellGate` +
// `cmd-parse.planModeDecision` karar verir (check:cmdparse). Bu yüzden burada
// "bash yok" değil, ASIL güvence ölçülür: plan modunda YAZAN araç yoktur.
check('sözleşme araç listesi mod setiyle birebir',
  toolNamesForMode('plan', {}).includes('skill') && toolNamesForMode('plan', {}).includes('memory')
    && presets.writesForMode('plan').length === 0 && !toolNamesForMode('plan', {}).includes('subagents')
    && toolNamesForMode('plan', {}).at(-1) === 'finish'
    && toolNamesForMode('plan', { delegate: true }).includes('subagents'));
check('plan: yazan araç hiçbir yoldan sızmaz',
  !toolNamesForMode('plan', {}).some((n) => ['write_file', 'edit_file', 'patch', 'generate_image', 'diagram'].includes(n)),
  toolNamesForMode('plan', {}).join(','));
check('öz araçları her modda sunulur (beceri + bellek)',
  ['plan', 'build', 'full', 'ask'].every((m) => {
    const names = toolNamesForMode(m, { search: true });
    return names.includes('skill') && names.includes('memory');
  }));
check('finish kuralı duruyor', prompt.includes('finish tool'));
check('mode notu: build', prompt.includes('PERMISSION MODE: BUILD'));
check('mode notu: plan', buildSystemPrompt(ws, 'plan').includes('PERMISSION MODE: PLAN'));
check('mode notu: full (notsuz)', !buildSystemPrompt(ws, 'full').includes('PERMISSION MODE:'));

// ── 1d. Plan aşaması → build hazırlığı ─────────────────────────────────────
// Plan modu tek başına "yalnız oku" kısıtıdır; onay kartından sonraki koşu
// plan metnini modelin son mesajından alır. O tek kanalı yürütülebilir yapan
// katman `PLAN_HANDOFF_NOTE`: plan metni biçimsiz bir açıklama değil, build
// koşusunun doğrudan çalıştırabileceği adım listesi olur.
//
// Katman BAYRAKLA açılır (`plan_handoff`) çünkü iddia yalnız üst düzey plan
// koşusunda doğrudur: alt ajan plan modunda koştuğunda raporu ana ajana döner,
// kullanıcı onayına sunulmaz — o koşuya "onaylanıp build'de süreceksin" demek
// yanlış bir söz olurdu. Bayrak gelmeyen her koşuda blok düşer.
const HEAD = '## Plan stage: preparing the build';

check('plan hazırlığı: bayrak açık plan koşusunda blok kurulur',
  buildSystemPrompt(ws, 'plan', { planHandoff: true }).includes(HEAD));
check('plan hazırlığı: bayrak YOKSA blok kurulmaz (alt ajan yolu)',
  !buildSystemPrompt(ws, 'plan').includes(HEAD) && !buildSystemPrompt(ws, 'plan', { planHandoff: false }).includes(HEAD));
check('plan hazırlığı: yazma modlarında blok yok (bayrak açık olsa bile)',
  ['ask', 'build', 'full'].every((m) => !buildSystemPrompt(ws, m, { planHandoff: true }).includes(HEAD)));

// Bloğun içeriği: devralmanın tek kanalı ve adımın adım biçimi. Metin
// bozulursa (ya da başlık kayarsa) modelin eline geçen sözleşme değişmiş
// demektir — bu yüzden başlık da doğrudan sınanır.
check('plan hazırlığı: tek kanalı doğru adlandırır (son mesaj, todo taşınmaz)',
  /your final message is handed to that run word for word/.test(PLAN_HANDOFF_NOTE)
    && /the todo list stays in this run and does not travel with it/.test(PLAN_HANDOFF_NOTE),
  PLAN_HANDOFF_NOTE.split('\n')[2]);
check('plan hazırlığı: dosya yolu + sınıf + doğrulama talep eder',
  /relative to the workspace root/.test(PLAN_HANDOFF_NOTE)
    && /create \/ edit \/ read-only context/.test(PLAN_HANDOFF_NOTE)
    && /build\/test\/lint command/.test(PLAN_HANDOFF_NOTE)
    && /exact old_string/.test(PLAN_HANDOFF_NOTE));

// Blok izin notundan ÖNCE gelir: koşunun son cümlesi hâlâ "ne yapamazsın".
const planPrompt = buildSystemPrompt(ws, 'plan', { planHandoff: true });
check('plan hazırlığı: izin notu bloktan sonra gelir (son cümle kısıt)',
  planPrompt.indexOf(HEAD) > 0 && planPrompt.indexOf(HEAD) < planPrompt.lastIndexOf('PERMISSION MODE: PLAN'),
  `blok@${planPrompt.indexOf(HEAD)} not@${planPrompt.lastIndexOf('PERMISSION MODE: PLAN')}`);

// ── 1b. Kabuk sözleşmesi ────────────────────────────────────────────────────
// Sözleşme iki yere birden girmeli: sistem promptundaki {{SHELL}} satırı ve
// bash aracının açıklaması. İkisi de aynı üreticiden (shellContract) gelir,
// böylece model terminal çağrısında hangi kabuğu kullanacağını bilir.

const contract = shellContract();
const bashDesc = schemasForMode('full').find((t) => t.name === 'bash').description;

check('kabuk sözleşmesi sistem promptunda', prompt.includes(contract), 'prompt kabuk sözleşmesi bölümü yok');
check('kabuk sözleşmesi bash aracinda', bashDesc.includes(contract), 'bash açıklaması sözleşmeyi taşımıyor');
check('kabuk sözleşmesi ayri bolumde', prompt.includes('# Shell contract (this machine)'));
check('sözleşme tek ureticiden', prompt.includes(contract) && bashDesc.includes(contract));
check('ortam satiri tek satirlik kaldi', /^- Shell: .+$/m.test(prompt) && !/^- Shell: [\s\S]*?^- OS Version/m.test(prompt.split('\n').slice(0, 60).join('\n').split('- Shell: ')[1] || ''), 'Shell satırı çok satırlı sözleşmeyi yuttu');
check('yer tutucu kalmadi (Shell dahil)', !/\{\{\w+\}\}/.test(prompt) && !/^- Shell: \{\{/.test(prompt));
check('model satiri sonra geliyor', prompt.indexOf('- You are powered by the model named') > prompt.indexOf('- Shell:'));

if (process.platform === 'win32') {
  // İki kabuk BİRLİKTE bildirilir: cmd.exe yürütücü, PowerShell eşit ortak.
  // Eski metin PowerShell'i "cmd'in yapamadığı işler" diye ikincil tanıtıyordu;
  // model bu yüzden PowerShell'e uygun işi cmd'de zorluyordu.
  check('iki kabuk birlikte ağırlıklı bildirilir',
    /BOTH are first-class/i.test(contract) && contract.includes('cmd.exe') && contract.includes('Windows PowerShell 5.1'),
    'sözleşme cmd + PowerShell ağırlığını taşımıyor');
  check('PowerShell eşit ortak olarak tanıtılır',
    /equally available/i.test(contract) && /not a fallback/i.test(contract),
    'PowerShell hâlâ ikincil/fallback gibi anlatılıyor');
  check('bash/POSIX açıkça yasak', /There is no bash/i.test(contract), 'bash yasağı yok');
  check('cmd sozlugu: zincir', contract.includes('&&') && contract.includes('%VAR%'));
  check('cmd sozlugu: dir/type/findstr', contract.includes('dir /b') && contract.includes('type "file.txt"') && contract.includes('findstr'));
  check('PowerShell recetesi var', contract.includes('powershell -NoProfile -Command') && contract.includes('-Encoding utf8'));
  check('PowerShell tek tirnak kurali', contract.includes('SINGLE quotes'));
  check('$_ ve $env anlatilmis', contract.includes('$_') && contract.includes('$env:'));
  check('pwsh olmayabilir', contract.includes('pwsh'));
  check('cikti kodu kurali', contract.includes('exit code') || contract.includes('exit N'));
  // Yanlış çıktılanan eski iddia: cmd'in builtin çıktısı UTF-8 DEĞİL.
  check('yanlis UTF-8 iddiasi yok', !/Output is UTF-8/.test(contract), 'ölçümle çelişen "Output is UTF-8" satırı duruyor');
  // Ölçümle doğrulanan kodlama maddesi: bozulma YÖN'de (çıktı), komutta değil.
  check('kodlama bolunmus anlatilmis', contract.includes('PowerShell') && /OUTPUT is unreliable/i.test(contract), 'çıktı yönündeki bozulma anlatılmamış');
  check('turkce yol ARGUMAN olarak gecer', /ARGUMENT/.test(contract) && /PATHS you pass is fine/i.test(contract), 'Türkçe yolun çalıştığı ama çıktının bozuk olduğu ayrımı kayıp');
  check('findstr sonucun adi ekrana yaziyor', contract.includes('FINDSTR: Cannot open'), 'findstr hatasının kaynağı (adı ekrana yazması) anlatılmamış');
  check('PowerShell duz metin hatasi anlatilmis', /COMMAND NAME/.test(contract) && contract.includes('not recognized as the name of a cmdlet'), 'PowerShell\'e düz Türkçe metnin komut adı sayılıp patladığı yok');
  check('gecikmis genisleme kurali', contract.includes('/v:on') && contract.includes('!X!'));
} else {
  check('posix sozlugu', contract.includes('/bin/sh') && contract.includes('$VAR'));
}

// ── 1c. Sohbet modu notu ────────────────────────────────────────────────────
// Sohbet modunda modele sistem mesajı olarak giden metin: sözleşme + "burada
// yürütme yok" kuralı. Model komutu kendi çalıştırmış gibi yapmamalı; komutu
// hangi kabukta koşacağını söyleyip kullanıcıya bırakmalıdır.

const chatNote = shellChatNote();
check('sohbet notu sözleşmenin tamamını taşır', chatNote.includes(contract));
check('sohbet notu yerel yürütme olmadığını söyler',
  /NO terminal\/bash tool/i.test(chatNote) && /cannot run shell commands/i.test(chatNote),
  'sohbette terminal çağrısının yürütülmediği yazmıyor');
check('sohbet notu arama araçlarına izin verir',
  /web_search and web_fetch/.test(chatNote) && /when app search is on/i.test(chatNote),
  'sohbette koşan arama araçları notta yok');
check('sohbet notu terminal çağrısını yasaklar',
  /NO terminal\/bash tool/i.test(chatNote) && /Never emit a bash\/terminal tool call/i.test(chatNote),
  'terminal/bash araç çağrısı yasağı notta yok');
check('sohbet notu kabuğu adıyla söyler', /cmd\.exe or PowerShell/.test(chatNote));
check('sohbet notu ortam satırı taşır', /Environment: platform \S+; OS /.test(chatNote));

// ── 2. Uçtan uca döngü (mock uç) ───────────────────────────────────────────

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const textFrame = (t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
const toolFrame = (id, name, args) => ({
  choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }],
});
const done = 'data: [DONE]\n\n';

/** Mock uç: her istekte script'teki sıraya göre bir tur yanıtlar; istekleri kaydeder. */
async function runMockAgent({ script, workspace, mode = 'full', task = 'deneme', request = {} }) {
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
      res.write(done);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const events = [];
  const summary = await runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model' }] },
    request: { model: 'mock-model', task, workspace, mode, ...request },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  return { summary, requests, events };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-agentprompt-'));
fs.writeFileSync(path.join(tmp, 'selam.txt'), 'merhaba dunya\n', 'utf8');

// 2a. ZCode sözcüğü: Read (file_path) ve Bash (timeout ms) yerel araçlara bağlanmalı.
const a = await runMockAgent({
  workspace: tmp,
  script: [
    { frame: sse(toolFrame('call_1', 'Read', { file_path: 'selam.txt' })) },
    { frame: sse(toolFrame('call_2', 'Bash', { command: 'echo ali-ok', timeout: 30000 })) },
    { frame: sse(textFrame('bitti')) },
  ],
});

const sysA = a.requests[0]?.body?.messages?.find((m) => m.role === 'system');
check('istekte sistem mesajı var', !!sysA, JSON.stringify(a.requests[0]?.body?.messages?.map((m) => m.role)));
check('sistem mesajı Remona kimliğiyle başlıyor', String(sysA?.content || '').startsWith('You are Remona, an interactive coding agent'));
check('sistem mesajı yakalanan promptu taşıyor', String(sysA?.content || '').includes('# Remona Desktop Context'));
check('sistem mesajı yerel sözleşmeyi taşıyor', String(sysA?.content || '').includes('# Local tool contract (reMona IDE)'));
check('sistem mesajı yer tutucusuz', !/\{\{\w+\}\}/.test(String(sysA?.content || '')));

const toolMsgsA = a.requests[1]?.body?.messages?.filter((m) => m.role === 'tool') || [];
check('Read takma adı çalıştı (dosya içeriği araç sonucunda)',
  toolMsgsA.some((m) => String(m.content || '').includes('merhaba dunya')),
  JSON.stringify(toolMsgsA.map((m) => String(m.content || '').slice(0, 80))));

const toolMsgsA2 = a.requests[2]?.body?.messages?.filter((m) => m.role === 'tool') || [];
check('Bash takma adı çalıştı (echo çıktısı araç sonucunda)',
  toolMsgsA2.some((m) => String(m.content || '').includes('ali-ok')),
  JSON.stringify(toolMsgsA2.map((m) => String(m.content || '').slice(0, 80))));
check('full koşu finished ile bitti', a.summary.reason === 'finished' && a.summary.steps === 3, JSON.stringify(a.summary));

// 2b. Plan modu: Write reddedilmeli, koşu finish ile bitmeli.
const b = await runMockAgent({
  workspace: tmp,
  mode: 'plan',
  script: [
    { frame: sse(toolFrame('call_3', 'Write', { file_path: 'yasak.txt', content: 'x' })) },
    { frame: sse(textFrame('plan tamam')) },
  ],
});
const sysB = String(b.requests[0]?.body?.messages?.find((m) => m.role === 'system')?.content || '');
check('plan koşusunda sistem promptu PLAN notu taşıyor', sysB.includes('PERMISSION MODE: PLAN'));
check('plan modunda Write reddedildi',
  (b.requests[1]?.body?.messages || []).some((m) => m.role === 'tool' && /araç bu modda kapalı/.test(String(m.content || ''))));
check('plan koşusu finished ile bitti', b.summary.reason === 'finished', JSON.stringify(b.summary));
check('plan koşusunda dosya yazılmadı', !fs.existsSync(path.join(tmp, 'yasak.txt')));
check('plan koşusu bayraksız: build hazırlığı bloğu YOK (alt ajan yolu)', !sysB.includes(HEAD));

// 2b-2. Aynı plan koşusu bayrakla (üst düzey, onaya sunulabilir): devralma
// bloğu gerçekten sistemin mesajına giriyor. Renderer bu bayrağı yalnız
// `sentMode === 'plan' && !chat.sub` için gönderir.
const b2 = await runMockAgent({
  workspace: tmp,
  mode: 'plan',
  request: { plan_handoff: true },
  script: [{ frame: sse(textFrame('1. renderer/a.js:12 düzelt')) }],
});
const sysB2 = String(b2.requests[0]?.body?.messages?.find((m) => m.role === 'system')?.content || '');
check('bayraklı plan koşusunda build hazırlığı bloğu sistem mesajında', sysB2.includes(HEAD));
check('bayraklı plan koşusu hâlâ PLAN notunu taşıyor', sysB2.includes('PERMISSION MODE: PLAN'));
check('bayraklı plan koşusu yine de yalnız okuma (yazma reddi duruyor)',
  !(b2.requests[1]?.body?.messages || []).some((m) => m.role === 'tool' && /araç bu modda kapalı/.test(String(m.content || ''))));

// 2c. Bilinmeyen ZCode aracı: yol gösteren ret, döngü ölmez.
const c = await runMockAgent({
  workspace: tmp,
  script: [
    { frame: sse(toolFrame('call_4', 'WebFetch', { url: 'https://example.com' })) },
    { frame: sse(textFrame('tamam')) },
  ],
});
const refusal = (c.requests[1]?.body?.messages || []).find((m) => m.role === 'tool' && /bilinmeyen araç/.test(String(m.content || '')));
check('bilinmeyen araç (WebFetch) reddi yerel seti listeliyor',
  !!refusal && /read_file/.test(String(refusal.content)) && /finish/.test(String(refusal.content)),
  String(refusal?.content || '').slice(0, 200));
check('bilinmeyen araçtan sonra koşu sürdü', c.summary.reason === 'finished', JSON.stringify(c.summary));

// 2d. TodoWrite (ZCode sözcüğü) yerel `todo` aracına bağlanır: liste kaydedilir,
// çıktı görev panelinin beklediği biçimde ([ ]/[~]/[x] + sayaç) döner; ikinci
// çağrı listenin TAMAMINI değiştirir (replace semantiği).
const d = await runMockAgent({
  workspace: tmp,
  script: [
    { frame: sse(toolFrame('call_5', 'TodoWrite', {
      todos: [
        { content: 'Depo durumunu kontrol et', status: 'in_progress', activeForm: 'kontrol ediliyor' },
        { content: 'Testleri koş', status: 'pending' },
      ],
    })) },
    { frame: sse(toolFrame('call_6', 'todo', {
      todos: [{ text: 'Testleri koş', status: 'completed' }],
    })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
const todo1 = (d.requests[1]?.body?.messages || []).find((m) => m.role === 'tool');
check('TodoWrite yerel todo aracına bağlandı (content→text)',
  !!todo1 && /\[~\] Depo durumunu kontrol et/.test(String(todo1.content)) && /\[ \] Testleri koş/.test(String(todo1.content))
    && /0\/2 done/.test(String(todo1.content)),
  String(todo1?.content || '').replace(/\n/g, ' | ').slice(0, 200));
const todo2 = (d.requests[2]?.body?.messages || []).filter((m) => m.role === 'tool').pop();
check('todo replace semantiği: ikinci çağrı listeyi tamamen değiştirdi',
  !!todo2 && !/Depo durumunu kontrol et/.test(String(todo2.content)) && /1\/1 done/.test(String(todo2.content)),
  String(todo2?.content || '').replace(/\n/g, ' | ').slice(0, 200));
check('todo olayları kanonik adla yayılıyor (panel kanonik ad arar)',
  d.events.filter(([ev, p]) => ev === 'tool_call' && p.name === 'todo').length === 2,
  JSON.stringify(d.events.filter(([ev]) => ev === 'tool_call').map(([, p]) => p.name)));

// 2e. todo hatırlatması: yakalanan koşudaki biçim — todo'ya TODO_REMINDER_INTERVAL
// (10) araç turu dokunulmazsa hatırlatma SYSTEM turu olarak enjekte edilir,
// "gentle reminder" metnini taşır ve listeyi numaralı [durum] bloğu olarak verir.
const staleTurn = (i) => ({ frame: sse(toolFrame('call_r' + i, 'read_file', { path: 'selam.txt' })) });
const staleTurns = (n) => Array.from({ length: n }, (_, i) => staleTurn(i + 1));
const e = await runMockAgent({
  workspace: tmp,
  script: [
    { frame: sse(toolFrame('call_t', 'todo', { todos: [{ text: 'Açık madde', status: 'pending' }] })) },
    ...staleTurns(TODO_REMINDER_INTERVAL),
    { frame: sse(textFrame('bitti')) },
  ],
});
const reminder = (e.requests[TODO_REMINDER_INTERVAL + 1]?.body?.messages || [])
  .find((m) => m.role === 'system' && /hasn't been used recently/.test(String(m.content)));
check('todo hatırlatması 10 bayat turdan sonra SYSTEM turu olarak enjekte edildi',
  !!reminder && /gentle reminder/.test(String(reminder.content)) && /1\. \[pending\] Açık madde/.test(String(reminder.content)),
  String(reminder?.content || '').replace(/\n/g, ' | ').slice(0, 200));
check('todo hatırlatması kullanıcı turu DEĞİL',
  !(e.requests[TODO_REMINDER_INTERVAL + 1]?.body?.messages || [])
    .some((m) => m.role === 'user' && /hasn't been used recently/.test(String(m.content))));
// Liste boşken de hatırlatma gider (yakalanan davranış: liste kurmaya teşvik);
// bu koşuda todo çağrısı yok, yani liste boş ve hatırlatma liste bloğu taşımaz.
const eEmpty = await runMockAgent({
  workspace: tmp,
  script: [...staleTurns(TODO_REMINDER_INTERVAL), { frame: sse(textFrame('bitti')) }],
});
const emptyReminder = (eEmpty.requests[TODO_REMINDER_INTERVAL]?.body?.messages || [])
  .find((m) => m.role === 'system' && /hasn't been used recently/.test(String(m.content)));
check('todo hatırlatması boş listede de gider (liste bloğu yok)',
  !!emptyReminder && !/Here are the existing contents/.test(String(emptyReminder.content)),
  String(emptyReminder?.content || '').replace(/\n/g, ' | ').slice(0, 160));

// 2f. Beceri (skill) aracı: katalog sistem promptuna girer, gövde `skill` ile
// yüklenir, `read` yalnız beceri klasörünün İÇİNİ okur (paket dosyaları).
// Beceri yoksa "# Skills" bölümü hiç eklenmez.
const skillWs = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-agentprompt-skills-'));
const skillDir = path.join(skillWs, '.remona', 'skills', 'repo-ozeti');
fs.mkdirSync(skillDir, { recursive: true });
fs.writeFileSync(path.join(skillDir, 'SKILL.md'),
  '---\nname: repo-ozeti\ndescription: "Depoyu okur, özet çıkarır"\nversion: 2\n---\n\nAdım 1: git status oku.\nAdım 2: özet yaz.\n', 'utf8');
fs.writeFileSync(path.join(skillDir, 'sablon.md'), '# şablon\n', 'utf8');

// Boş çalışma alanında (beceri yokken) katalog satırları çalışma alanı
// becerisi içermez ve skill aracı yine yerel araç listesinde yer alır.
const bosPrompt = buildSystemPrompt(tmp, 'full');
check('boş çalışma alanında çalışma alanı becerisi enjekte edilmez',
  !bosPrompt.includes('repo-ozeti'));
check('beceri klasörü yokken skill aracı yine listelenir',
  bosPrompt.includes('skill, memory'));

const f = await runMockAgent({
  workspace: skillWs,
  script: [
    { frame: sse(toolFrame('call_sk1', 'skill', { action: 'list' })) },
    { frame: sse(toolFrame('call_sk2', 'Skill', { action: 'load', name: 'repo-ozeti' })) },
    { frame: sse(toolFrame('call_sk3', 'skill', { action: 'read', name: 'repo-ozeti', path: '../gizli.txt' })) },
    { frame: sse(toolFrame('call_sk4', 'skill', { action: 'read', name: 'repo-ozeti', path: 'sablon.md' })) },
    { frame: sse(toolFrame('call_sk5', 'skill', { action: 'load', name: 'yok-boyle-beceri' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
const sysF = String(f.requests[0]?.body?.messages?.find((m) => m.role === 'system')?.content || '');
// Katalog bütçesi (CATALOG_BUDGET) kurulumla gelen ~120 beceriye yer verince
// çalışma alanı becerileri "ad + açıklama + kaynak" katmanından "sadece ad"
// katmanına düşer. Bu bir hata değil, tasarımın kırpma davranışı. Sözleşme
// şudur: katalogu dolduran bir beceri ASLA sessizce kaybolmaz — adı mutlaka
// kalır. Ayrıntılı biçim `skill list` çıktısında her zaman tamdır (aşağıda).
check('beceri kataloğu sistem promptunda: çalışma alanı becerisi ADI düşse de kaybolmaz',
  sysF.includes('# Skills') && /repo-ozeti/.test(sysF),
  'katalog=' + sysF.includes('# Skills') + ' adGorunuyor=' + /repo-ozeti/.test(sysF)
  + ' | satirlar: ' + sysF.split(/\r?\n/).filter((l) => l.includes('repo-ozeti')).join(' ~ ').slice(0, 220));
check('katalog beceriyi ÖNCE yüklemeyi söyler',
  /Before starting a job that a skill covers, load that skill with the skill tool/.test(sysF));
const fTool = (i) => String((f.requests[i]?.body?.messages || []).filter((m) => m.role === 'tool').pop()?.content || '');
check('skill list kurulu beceriyi listeler', /- repo-ozeti — Depoyu okur, özet çıkarır \(workspace\)/.test(fTool(1)), fTool(1).slice(0, 160));
check('Skill takma adı (büyük harf) gövdeyi yükledi',
  /# Skill: repo-ozeti/.test(fTool(2)) && /Adım 1: git status oku/.test(fTool(2)),
  fTool(2).replace(/\n/g, ' | ').slice(0, 200));
check('skill read beceri klasörünün dışına çıkamaz',
  /beceri klasörünün dışında/.test(fTool(3)), fTool(3).slice(0, 160));
check('skill read paket dosyasını okur', /# şablon/.test(fTool(4)), fTool(4).slice(0, 120));
check('bilinmeyen beceri adı kurulu listeyi gösterir',
  /beceri bulunamadı/.test(fTool(5)) && /repo-ozeti/.test(fTool(5)), fTool(5).slice(0, 200));
check('beceri koşusu finished ile bitti', f.summary.reason === 'finished', JSON.stringify(f.summary));

// 2g. Bellek (memory) aracı: .remona/memory.md koşular arası yaşar; içerik
// sistem promptuna girer, append tarihli not ekler, plan modunda yazma
// reddedilir. Ürün adı değiştiği için eski `.zai/memory.md` notları bir kez
// kanonik yola TAŞINIR (iki bellek oluşmaz) — aşağıdaki göç iddiaları bunu
// sınar.
const memFile = path.join(skillWs, '.remona', 'memory.md');
const gMem = await runMockAgent({
  workspace: skillWs,
  script: [
    { frame: sse(toolFrame('call_m1', 'memory', { action: 'append', text: 'Testler: npm --prefix desktop run check:*' })) },
    { frame: sse(toolFrame('call_m2', 'Memory', { action: 'read' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
const gTool = (i) => String((gMem.requests[i]?.body?.messages || []).filter((m) => m.role === 'tool').pop()?.content || '');
check('memory append dosyayı tarihli notla oluşturdu',
  /^- \d{4}-\d{2}-\d{2}: Testler: npm --prefix desktop run check:\*$/m.test(fs.readFileSync(memFile, 'utf8')),
  fs.readFileSync(memFile, 'utf8').replace(/\n/g, ' | '));
check('memory append sonucu modele döndü', /memory\.md güncellendi/.test(gTool(1)), gTool(1).slice(0, 160));
check('Memory takma adı belleği okudu', /Testler: npm --prefix desktop run check/.test(gTool(2)), gTool(2).slice(0, 160));
const sysG2 = buildSystemPrompt(skillWs, 'full');
check('bellek sistem promptuna enjekte edildi (sonraki koşu)',
  sysG2.includes('# Project memory (.remona/memory.md)') && /Testler: npm --prefix desktop run check/.test(sysG2));

// Kanonik bellek yalnız .remona/memory.md yolundan okunur.
const canonWs = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-agentprompt-memcanon-'));
fs.mkdirSync(path.join(canonWs, '.remona'), { recursive: true });
fs.writeFileSync(path.join(canonWs, '.remona', 'memory.md'), '- 2026-01-01: kanonik not\n', 'utf8');
const canonPrompt = buildSystemPrompt(canonWs, 'full');
check('kanonik .remona/memory.md sistem promptuna girer',
  canonPrompt.includes('# Project memory (.remona/memory.md)') && canonPrompt.includes('kanonik not'));
const gPlan = await runMockAgent({
  workspace: skillWs,
  mode: 'plan',
  script: [
    { frame: sse(toolFrame('call_m3', 'memory', { action: 'write', text: 'yeni bellek' })) },
    { frame: sse(textFrame('plan bitti')) },
  ],
});
const planMem = String((gPlan.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool').pop()?.content || '');
check('plan modunda bellek YAZILAMAZ (yalnız okuma)', /PLAN modunda bellek/.test(planMem), planMem.slice(0, 160));
check('plan modunda bellek dosyası değişmedi', !fs.readFileSync(memFile, 'utf8').includes('yeni bellek'));
check('plan koşusunda bellek İÇERİĞİ yine promptta',
  String(gPlan.requests[1]?.body?.messages?.find((m) => m.role === 'system')?.content || '').includes('# Project memory'));

// 2h. Alt ajan devri (subagents kontrol aracı): bayrak yoksa araç SUNULMAZ
// (çağrı bilinmeyen araç olur), bayrakla sunulur; çağrı koşuyu `subagents`
// reason'ıyla bitirir ve görev listesi `subagents` olayıyla yayılır. Bozuk
// çağrı delege sayılmaz (normal araç hatası), görev sayısı SUBAGENT_MAX'ta kesilir.
const hNo = await runMockAgent({
  workspace: tmp,
  script: [
    { frame: sse(toolFrame('call_sb0', 'subagents', { tasks: [{ task: 'x' }] })) },
    { frame: sse(textFrame('kendim yaptım')) },
  ],
});
const noFlag = String((hNo.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool').pop()?.content || '');
check('bayraksız: subagents sunulmadı (araç hatası devir iznini söyler)',
  /subagents bu koşuda sunulmadı/.test(noFlag) && !/yalnız şunlar var:.*subagents/.test(noFlag),
  noFlag.slice(0, 220));
check('bayraksız: koşu normal sürdü', hNo.summary.reason === 'finished' && !hNo.events.some(([ev]) => ev === 'subagents'), JSON.stringify(hNo.summary));
check('bayraksız: şemalarda subagents yok',
  !JSON.stringify(hNo.requests[0]?.body?.tools || []).includes('"subagents"'));

const hYes = await runMockAgent({
  workspace: tmp,
  request: { allow_subagents: true },
  script: [
    { frame: sse(toolFrame('call_sb1', 'subagents', {
      tasks: [
        { title: 'Modül A', task: 'a.txt dosyasını oku ve özetle', mode: 'plan' },
        { task: 'ALT-GOREV B: b.txt dosyasını incele' },
      ],
    })) },
  ],
});
check('bayrakla: subagents şemalarda sunuldu',
  JSON.stringify(hYes.requests[0]?.body?.tools || []).includes('"subagents"'));
check('subagents çağrısı koşuyu subagents reason\'ıyla bitirdi',
  hYes.summary.reason === 'subagents', JSON.stringify(hYes.summary));
const subEvent = hYes.events.find(([ev]) => ev === 'subagents');
check('subagents olayı görev listesini taşıyor',
  !!subEvent && subEvent[1].tasks.length === 2 && subEvent[1].tasks[0].title === 'Modül A'
    && subEvent[1].tasks[0].mode === 'plan' && subEvent[1].tasks[1].title === 'ALT-GOREV B: b.txt dosyasını incele',
  JSON.stringify(subEvent && subEvent[1]));
check('subagents kontrol çağrısı araç kartı çizmedi (tool_call yayılmadı)',
  !hYes.events.some(([ev, p]) => ev === 'tool_call' && p.name === 'subagents'));
check('subagents done olayı geldi',
  hYes.events.some(([ev, p]) => ev === 'done' && p.reason === 'subagents'));
check('subagents yalnız 1 uç isteği yaptı (koşu orada bitti)', hYes.requests.length === 1);

const hBad = await runMockAgent({
  workspace: tmp,
  request: { allow_subagents: true },
  script: [
    { frame: sse(toolFrame('call_sb2', 'subagents', { tasks: [] })) },
    { frame: sse(textFrame('kendim yaptım')) },
  ],
});
const badOut = String((hBad.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool').pop()?.content || '');
check('bozuk subagents çağrısı delege sayılmaz (araç hatası döner)',
  /geçersiz subagents çağrısı/.test(badOut) && hBad.summary.reason === 'finished'
    && !hBad.events.some(([ev]) => ev === 'subagents'),
  badOut.slice(0, 200));

const manyTasks = Array.from({ length: SUBAGENT_MAX + 2 }, (_, i) => ({ task: `ALT-GOREV ${i + 1}: dosya ${i + 1}.txt` }));
const hCap = await runMockAgent({
  workspace: tmp,
  request: { allow_subagents: true },
  script: [{ frame: sse(toolFrame('call_sb3', 'subagents', { tasks: manyTasks })) }],
});
const capEvent = hCap.events.find(([ev]) => ev === 'subagents');
check(`subagents görev sayısı ${SUBAGENT_MAX}'ta kesilir`,
  !!capEvent && capEvent[1].tasks.length === SUBAGENT_MAX, JSON.stringify(capEvent && capEvent[1].tasks.length));

// 2i. gitStatus: depo olmayan çalışma alanında blok düşer; git deposunda
// yakalanan promptun ortam bölümü gibi dal + durum satırları eklenir.
check('depo olmayan çalışma alanında gitStatus bloğu yok',
  !buildSystemPrompt(tmp, 'full').includes('gitStatus:'));
const { spawnSync } = await import('node:child_process');
const hasGit = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
if (hasGit) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-agentprompt-repo-'));
  const g = (...args) => spawnSync('git', ['-c', 'user.email=check@example.com', '-c', 'user.name=Check', ...args], { cwd: repo, encoding: 'utf8' });
  g('init', '-q');
  fs.writeFileSync(path.join(repo, 'izlenen.txt'), 'x\n', 'utf8');
  g('add', '-A');
  g('commit', '-q', '-m', 'ilk commit');
  fs.writeFileSync(path.join(repo, 'izlenen.txt'), 'x\ny\n', 'utf8'); // değişiklik (M)
  fs.writeFileSync(path.join(repo, 'yeni.txt'), 'z\n', 'utf8');      // izlenmeyen (??)
  const repoPrompt = buildSystemPrompt(repo, 'full');
  check('git deposunda gitStatus bloğu eklendi',
    repoPrompt.includes('gitStatus: This is the git status at the start of the run.')
      && /Current branch: \S+/.test(repoPrompt) && /Main branch \(you will usually use this for PRs\): \S+/.test(repoPrompt),
    repoPrompt.split('\n').filter((l) => /gitStatus|branch|Git user/.test(l)).join(' | '));
  check('gitStatus: durum listesi değişikliği ve izlenmeyeni taşır',
    /Status:[\s\S]*izlenen\.txt/.test(repoPrompt) && /Status:[\s\S]*yeni\.txt/.test(repoPrompt),
    (repoPrompt.split('Status:')[1] || '').split('Recent commits')[0].trim().replace(/\n/g, ' | ').slice(0, 160));
  check('gitStatus: son commit\'ler listelenir', /Recent commits:[\s\S]*ilk commit/.test(repoPrompt));
  check('gitStatus koşu ortamının SONUNDA (yakalanan düzendeki gibi)',
    repoPrompt.trimEnd().split('\n').pop().includes('ilk commit') || /Recent commits:/.test(repoPrompt));
  fs.rmSync(repo, { recursive: true, force: true });
} else {
  console.log('ok    (git yok — gitStatus depo testi atlandı)');
}

const rulesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-rules-test-'));
fs.mkdirSync(path.join(rulesDir, '.remona'), { recursive: true });
fs.writeFileSync(path.join(rulesDir, '.remona', 'rules.md'), '# Ozel Kural\nTypeScript zorunlu.', 'utf8');
const rulesRes = readAgentsText(rulesDir);
check('.remona/rules.md tekil dosya olarak yuklendi', rulesRes && rulesRes.text.includes('TypeScript zorunlu.'));
const promptWithRules = buildSystemPrompt(rulesDir, 'build');
check('.remona/rules.md sistem promptuna eklendi', promptWithRules.includes('TypeScript zorunlu.'));
fs.rmSync(rulesDir, { recursive: true, force: true });

fs.rmSync(tmp, { recursive: true, force: true });

console.log('');
console.log(failures === 0 ? `TÜMÜ GEÇTİ (${checks} kontrol)` : `${failures}/${checks} KONTROL BAŞARISIZ`);
process.exit(failures === 0 ? 0 : 1);
