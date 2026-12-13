#!/usr/bin/env node
// sensitive-check — hassas dosya kapısının (her modda onay) kapısı.
//
//   node tools/sensitive-check.mjs
//
// Denetlenen sözleşme: .env / özel anahtar / kimlik deposu erişimi her izin
// modunda kullanıcı onayına düşer; onay kanalı yoksa çağrı reddedilir (fail
// closed); grep dizin taraması hassas dosyaları atlar. TEK istisna kullanıcı
// ayarıdır: `full_access_ask:false` full modda kapıyı kapatır (2l–2o);
// ask/plan/build modları etkilenmez.
//
// İki katman:
//   1. Birim: isSensitivePath / sensitiveCommandMentions / sensitiveTarget
//      sınıflandırıcısı (örnek dosyalar ve kaynak kodu yanlış pozitifi dahil).
//   2. Uçtan uca: gerçek runLocalAgent, 127.0.0.1'deki mock OpenAI ucuna karşı.
//      full ve plan modlarında okuma/yazma/kabuk senaryoları; onay verilen,
//      reddedilen ve onay kanalı OLMAYAN koşular.
//
// Ağ gerekmez (yalnız loopback). Gerçek sağlayıcı, anahtar, Electron gerekmez.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

process.env.REMONA_SKILLS_HOME = '';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  runLocalAgent,
  Sandbox,
  isSensitivePath,
  sensitiveCommandMentions,
  sensitiveTarget,
  buildSystemPrompt,
} = require(path.join(appDir, 'providers', 'agent.js'));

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

// ── 1. Sınıflandırıcı (birim) ──────────────────────────────────────────────

console.log('isSensitivePath — ad sınıflandırması');
const sensitivePaths = [
  '.env', '.env.local', '.env.production', 'config/.env.staging', 'sub/dir/.env',
  'certs/server.pem', 'keys/api.key', 'deploy/app.p12', 'id_rsa', 'id_ed25519',
  '.ssh/config', 'home/.ssh/id_rsa', '.aws/credentials', '.npmrc', '.netrc',
  '.git-credentials', 'credentials', 'credentials.json', 'secrets.yaml',
  'config/secrets.toml', 'nvidia-key.json', 'kimi-tokens.json',
  'service-account-prod.json', '.pgpass',
];
for (const p of sensitivePaths) check(`hassas: ${p}`, isSensitivePath(p) === true);

console.log('\nisSensitivePath — yanlış pozitif yok');
const safePaths = [
  '.env.example', '.env.sample', '.env.template', '.env.dist',
  'settings.env', 'src/environment.ts', 'docs/env.md', 'token.ts',
  'src/credentials/loader.ts', 'secrets.test.js', 'README.md',
  'src/app.js', 'package.json', 'index.html', 'notes.txt',
];
for (const p of safePaths) check(`serbest: ${p}`, isSensitivePath(p) === false);

console.log('\nsensitiveCommandMentions — komut taraması');
const sensitiveCmds = [
  ['cat .env', '.env'],
  ['type .env.local', '.env.local'],
  ['Get-Content -Path .env', '.env'],
  ['cp .env .env.bak', '.env'],
  ['cat ~/.ssh/id_rsa', 'id_rsa'],
  ['copy .ssh\\config backup\\', '.ssh'],
  ['openssl genrsa -out private.pem 2048', 'private.pem'],
  ['node script.js --config=credentials.json', 'credentials.json'],
];
for (const [cmd, hit] of sensitiveCmds) {
  const got = sensitiveCommandMentions(cmd);
  check(`komut yakalandı: ${cmd}`, !!got, `beklenen ${hit}, gelen '${got}'`);
}
const safeCmds = ['npm run build', 'git status', 'node tools/check.mjs', 'echo merhaba', 'cat README.md', 'dir /b src'];
for (const cmd of safeCmds) check(`komut temiz: ${cmd}`, sensitiveCommandMentions(cmd) === '');

// ── 2. Uçtan uca döngü (mock uç) ───────────────────────────────────────────

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const textFrame = (t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
const toolFrame = (id, name, args) => ({
  choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }],
});
const done = 'data: [DONE]\n\n';

async function runMockAgent({ script, workspace, mode = 'full', task = 'deneme', approve = undefined, request = {} }) {
  const requests = [];
  const logs = [];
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
    log: (m) => logs.push(String(m)),
    ...(approve === undefined ? {} : { approve }),
  });
  server.closeAllConnections?.();
  await new Promise((r) => server.close(r));
  return { summary, requests, events, logs };
}

const gateCalls = [];
const approving = async (tool, detail, meta) => { gateCalls.push({ tool, detail, meta }); return { allow: true }; };
const denying = async (tool, detail, meta) => { gateCalls.push({ tool, detail, meta }); return { allow: false }; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-sensitive-'));
const SECRET = 'sk-canary-42';
fs.writeFileSync(path.join(tmp, '.env'), `API_KEY=${SECRET}\n`, 'utf8');
fs.writeFileSync(path.join(tmp, '.env.example'), 'API_KEY=\n', 'utf8');
fs.writeFileSync(path.join(tmp, 'notes.txt'), 'SECRET kelimesi gecer ama sir degildir\n', 'utf8');
fs.writeFileSync(path.join(tmp, 'normal.txt'), 'merhaba dunya\n', 'utf8');

const toolMsgs = (r, turn) => (r.requests[turn]?.body?.messages || []).filter((m) => m.role === 'tool');
const toolText = (r, turn) => toolMsgs(r, turn).map((m) => String(m.content || '')).join('\n');

// 2a. FULL + read_file .env + onay YOK → çağrı reddedilmeli, sır sızmamalı.
gateCalls.length = 0;
const a = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  script: [
    { frame: sse(toolFrame('c1', 'read_file', { path: '.env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('full: onay kanalı yokken hassas okuma reddedildi',
  /İZİN VERİLMEDİ/.test(toolText(a, 1)) && /hassas/i.test(toolText(a, 1)), toolText(a, 1).slice(0, 160));
check('full: sır içeriği modele dönmedi', !toolText(a, 1).includes(SECRET));
check('full: koşu finish ile sürdü', a.summary.reason === 'finished', JSON.stringify(a.summary));

// 2b. FULL + read_file .env + onay kapısı REDDETTİ → çalışmamalı.
gateCalls.length = 0;
const b = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  approve: denying,
  script: [
    { frame: sse(toolFrame('c2', 'read_file', { path: '.env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('full: hassas okuma onay kapısına düştü', gateCalls.length === 1 && gateCalls[0].tool === 'read_file', JSON.stringify(gateCalls));
check('full: onay kartı HASSAS olarak işaretli',
  !!gateCalls[0] && gateCalls[0].meta?.sensitive === true && /HASSAS/.test(String(gateCalls[0].detail)), JSON.stringify(gateCalls[0]));
check('full: reddedilen çağrı çalışmadı (sır yok)', !toolText(b, 1).includes(SECRET) && /İZİN VERİLMEDİ/.test(toolText(b, 1)));

// 2c. FULL + read_file .env + onay İZİN → içerik gelir (kapı bloklamaz, sorar).
gateCalls.length = 0;
const c = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  approve: approving,
  script: [
    { frame: sse(toolFrame('c3', 'read_file', { path: '.env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('full: izin verilince hassas okuma yapıldı', toolText(c, 1).includes(SECRET), toolText(c, 1).slice(0, 160));
check('full: izin kararı da kapıdan geçti', gateCalls.length === 1 && gateCalls[0].meta?.sensitive === true);

// 2d. FULL + normal dosya → kapı HİÇ çağrılmaz (günlük işler sorulmaz).
gateCalls.length = 0;
const d = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  approve: denying, // verilse bile çağrılmamalı
  script: [
    { frame: sse(toolFrame('c4', 'read_file', { path: 'normal.txt' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('full: hassas olmayan okuma sorulmadı', gateCalls.length === 0, JSON.stringify(gateCalls));
check('full: normal okuma yapıldı', toolText(d, 1).includes('merhaba dunya'));

// 2e. FULL + .env.example → örnek dosya kapıya düşmez.
gateCalls.length = 0;
const e = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  approve: denying,
  script: [
    { frame: sse(toolFrame('c5', 'read_file', { path: '.env.example' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('.env.example serbest okunur', gateCalls.length === 0 && /API_KEY=/.test(toolText(e, 1)), toolText(e, 1).slice(0, 120));

// 2f. FULL + bash "cat .env" + ret → komut çalışmamalı.
gateCalls.length = 0;
const f = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  approve: denying,
  script: [
    { frame: sse(toolFrame('c6', 'bash', { command: 'cat .env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('full: bash içinde hassas ad yakalandı', gateCalls.length === 1 && gateCalls[0].tool === 'bash' && gateCalls[0].meta?.sensitive === true, JSON.stringify(gateCalls));
check('full: reddedilen komut çalışmadı (sır yok)', !toolText(f, 1).includes(SECRET));
const cleanBash = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  approve: denying,
  script: [
    { frame: sse(toolFrame('c6b', 'bash', { command: 'echo hassas-degil' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('full: temiz komut sorulmadan koştu', gateCalls.length === 1 && toolText(cleanBash, 1).includes('hassas-degil'));

// 2g. FULL + write_file .env → yazma da sorulmalı; ret ile dosya değişmemeli.
gateCalls.length = 0;
const g = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  approve: denying,
  script: [
    { frame: sse(toolFrame('c7', 'write_file', { path: '.env', content: 'API_KEY=degisti\n' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('full: hassas yazma onaya düştü', gateCalls.length === 1 && gateCalls[0].tool === 'write_file' && gateCalls[0].meta?.sensitive === true);
check('full: reddedilen yazma dosyayı değiştirmedi', fs.readFileSync(path.join(tmp, '.env'), 'utf8').includes(SECRET));

// 2h. PLAN + read_file .env → plan modunda da sorulur (okuma serbest ama hassas kapı açık).
gateCalls.length = 0;
const h = await runMockAgent({
  workspace: tmp,
  mode: 'plan',
  approve: denying,
  script: [
    { frame: sse(toolFrame('c8', 'read_file', { path: '.env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('plan: hassas okuma da kapıya düştü', gateCalls.length === 1 && gateCalls[0].meta?.sensitive === true, JSON.stringify(gateCalls));

// 2i. PLAN + write_file .env → mod zaten reddeder: boşa onay kartı çıkmaz.
gateCalls.length = 0;
const i = await runMockAgent({
  workspace: tmp,
  mode: 'plan',
  approve: approving,
  script: [
    { frame: sse(toolFrame('c9', 'write_file', { path: '.env', content: 'x' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('plan: yazma onaya sorulmadan mod reddi aldı', gateCalls.length === 0 && /araç bu modda kapalı/.test(toolText(i, 1)), toolText(i, 1).slice(0, 120));

// 2j. GREP: dizin taraması .env içeriğini eşleşme satırı olarak sızdırmaz.
const j = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  script: [
    { frame: sse(toolFrame('c10', 'grep', { pattern: 'SECRET', path: '.' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
const grepOut = toolText(j, 1);
check('grep: .env içeriği sızmadı', !grepOut.includes(SECRET), grepOut.slice(0, 200));
check('grep: normal dosya eşleşmesi duruyor', /notes\.txt/.test(grepOut), grepOut.slice(0, 200));
check('grep: atlanan hassas dosya notu var', /hassas dosyalar taramadan çıkarıldı/.test(grepOut), grepOut.slice(0, 200));

// 2k. SKILL okuması: beceri klasörü çalışma alanı DIŞINDA da olabilir; onay
// kapısı oraya bakmaz — hassas dosya beceri okumasıyla açılamaz (ret).
const skillDir = path.join(tmp, '.remona', 'skills', 'guarded');
fs.mkdirSync(skillDir, { recursive: true });
fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: guarded\ndescription: test paketi\n---\nTalimat: kisa tut.\n', 'utf8');
fs.writeFileSync(path.join(skillDir, '.env'), 'SKILL_SECRET=xyz\n', 'utf8');
fs.writeFileSync(path.join(skillDir, 'notes.md'), 'beceri notu\n', 'utf8');
const k = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  script: [
    { frame: sse(toolFrame('c11', 'skill', { action: 'read', name: 'guarded', path: '.env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('skill: beceri klasöründeki hassas dosya reddedildi',
  /hassas dosya beceri okumasıyla açılamaz/.test(toolText(k, 1)) && !toolText(k, 1).includes('SKILL_SECRET'), toolText(k, 1).slice(0, 200));
const k2 = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  script: [
    { frame: sse(toolFrame('c12', 'skill', { action: 'read', name: 'guarded', path: 'notes.md' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('skill: normal beceri dosyası okunur', /beceri notu/.test(toolText(k2, 1)), toolText(k2, 1).slice(0, 200));

// ── 2l. FULL + "özel durum" kapısı KAPALI (Ayarlar → Genel → Güvenlik) ──────
//
// Ayar kapalıyken full modda hassas hedef onay kartı AÇMAZ (kullanıcının açık
// tercihi); karar iz bırakmadan geçmez — Günlük'e yazılır.
gateCalls.length = 0;
const l1 = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  request: { full_access_ask: false },
  approve: denying,
  script: [
    { frame: sse(toolFrame('c13', 'read_file', { path: '.env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('kapı kapalı: full modda hassas okuma sorulmadan yapıldı',
  gateCalls.length === 0 && toolText(l1, 1).includes(SECRET), toolText(l1, 1).slice(0, 160));
check("kapı kapalı: karar Günlük'e yazıldı (iz kaybolmaz)",
  l1.logs.some((m) => /özel durum kapısı kapalı/.test(m)), JSON.stringify(l1.logs).slice(0, 200));

// 2m. Yazma ve hassas kabuk da serbest: kapı hiç çağrılmaz.
gateCalls.length = 0;
const l2 = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  request: { full_access_ask: false },
  approve: denying,
  script: [
    { frame: sse(toolFrame('c14', 'write_file', { path: '.env', content: 'API_KEY=kapisiz' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('kapı kapalı: hassas yazma onay sormadan yapıldı',
  gateCalls.length === 0 && fs.readFileSync(path.join(tmp, '.env'), 'utf8').includes('kapisiz'), JSON.stringify(gateCalls));

gateCalls.length = 0;
const l3 = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  request: { full_access_ask: false },
  approve: denying,
  script: [
    { frame: sse(toolFrame('c15', 'bash', { command: 'type .env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('kapı kapalı: hassas kabuk komutu onay sormadan geçti',
  gateCalls.length === 0 && !/İZİN VERİLMEDİ/.test(toolText(l3, 1)), toolText(l3, 1).slice(0, 160));

// 2n. Diğer modlar ETKİLENMEZ: plan hassas kapıyı, ask mod onayını korur.
gateCalls.length = 0;
const l4 = await runMockAgent({
  workspace: tmp,
  mode: 'plan',
  request: { full_access_ask: false },
  approve: denying,
  script: [
    { frame: sse(toolFrame('c16', 'read_file', { path: '.env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('kapı kapalı: plan modu hassas okumayı yine sorar',
  gateCalls.length === 1 && gateCalls[0].meta?.sensitive === true, JSON.stringify(gateCalls));

gateCalls.length = 0;
const l5 = await runMockAgent({
  workspace: tmp,
  mode: 'ask',
  request: { full_access_ask: false },
  approve: denying,
  script: [
    { frame: sse(toolFrame('c17', 'write_file', { path: 'normal2.txt', content: 'x' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('kapı kapalı: ask modu yazmayı yine sorar',
  gateCalls.length === 1 && gateCalls[0].tool === 'write_file', JSON.stringify(gateCalls));

// 2o. Ayar AÇIK gönderilirse varsayılanla aynı davranış (alan yokmuş gibi).
gateCalls.length = 0;
const l6 = await runMockAgent({
  workspace: tmp,
  mode: 'full',
  request: { full_access_ask: true },
  approve: denying,
  script: [
    { frame: sse(toolFrame('c18', 'read_file', { path: '.env' })) },
    { frame: sse(textFrame('bitti')) },
  ],
});
check('kapı açık: full modda hassas okuma yine onaya düştü',
  gateCalls.length === 1 && gateCalls[0].meta?.sensitive === true, JSON.stringify(gateCalls));

// ── 3. Sözleşme telleri (static) ───────────────────────────────────────────

console.log('\nsözleşme telleri');
const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
const gatewaySrc = fs.readFileSync(path.join(appDir, 'providers', 'gateway.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
const htmlSrc = fs.readFileSync(path.join(appDir, 'renderer', 'index.html'), 'utf8');
const subSrc = fs.readFileSync(path.join(appDir, 'renderer', 'subagents.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
const mobileSrc = fs.readFileSync(path.join(appDir, 'providers', 'mobile-page.js'), 'utf8');

check('döngü hassas kapıyı çalıştırıyor', /const sensitive = allowed\.has\(toolName\) \? sensitiveTarget\(/.test(agentSrc));
// Onay kapısına giden meta `sensitive` bayrağını TAŞIMAK ZORUNDA. Kural
// motoru eklendiğinde meta nesnesi büyüdü (resources/save/action), bu yüzden
// artık "tam olarak bu nesne" değil, "bayrağın nesne içinde bulunması" aranır.
check('döngü kapıya sensitive meta veriyor',
  /approvalGate\(toolName, detail, \{[\s\S]{0,400}?sensitive: !!sensitive/.test(agentSrc),
  (agentSrc.match(/approvalGate\([\s\S]{0,300}/) || [''])[0]);
check('onay yoksa hassas çağrı reddediliyor (fail closed)', /onay kanalı yok/.test(agentSrc) && /İZİN VERİLMEDİ/.test(agentSrc));
check('gateway sensitive bayrağını olayda taşıyor', /reason: sensitive \? 'sensitive' : ''/.test(gatewaySrc));
check('gateway hassas istekte "hep izin ver"i yok sayıyor', /always\.has\(name\)/.test(gatewaySrc) && /!p\.sensitive/.test(gatewaySrc));
// Kalıcı izin (opencode Request.save) yalnız HASSAS OLMAYAN isteklerde
// üretilebilir; hassasta `save` boş kalmalı ki sır kalıcı açılmasın.
check('gateway hassas istekte kalıcı izin üretmiyor',
  /!sensitive && Array\.isArray\(meta && meta\.save\)/.test(gatewaySrc),
  (gatewaySrc.match(/const save = [^\n]*/) || [''])[0]);
check('renderer hassas kartta kalıcı izin düğmesini gizliyor',
  /persistable = !sensitive && p\.persistable === true/.test(appSrc));
check('renderer onay olayını reason ile saklıyor', /reason: j\.reason \|\| ''/.test(appSrc));
check('renderer hassas kartı ayrı çiziyor', /approval-card[\s\S]{0,80}\$\{sensitive \? ' sensitive' : ''\}/.test(appSrc));
check('renderer hassas kartta toplu onay düğmesini gizliyor', /\$\{sensitive \? '' : '<button class="ac-btn" data-approval-always/.test(appSrc));
// KARAR VERİLEN KART BEKLEYEN KART GİBİ OKUNMAZ (kullanıcı isteği: "izin
// verilince izin verildi gibi görünsün"): başlık, simge ve renk kararın
// kendisidir; girilen kapsam (koşu boyunca / kalıcı kural) da kartta yazılır.
check('renderer kararı kartın kendisiyle anlatır',
  /const decided = busy \? '' : \(p\.status === 'ok'/.test(appSrc) &&
  /const ico = busy \? \(sensitive \? 'lock' : 'hand'\) : \(decided === 'ok' \? 'check'/.test(appSrc) &&
  /decided === 'err' \? 'reddedildi' : 'zaman aşımı'/.test(appSrc));
check('renderer verilen iznin kapsamını karta yazar',
  /p\.always === 'always' \? 'kalıcı kural yazıldı' : \(p\.always \? 'bu koşuda hep'/.test(appSrc) &&
  /İzin verilen dosyalar kalıcı kurala yazıldı/.test(appSrc));
check('renderer onay kararını hemen diske yazar',
  /item\.status = allow \? 'ok' : 'err';[\s\S]{0,220}persist\(\);/.test(appSrc) &&
  /item\.always = allow \? \(persistRule \? 'always' : \(always === true\)\) : false;/.test(appSrc) &&
  // Yerel `persist` gölgelemesi kararı diske yazmayı sessizce öldürür.
  !/const persist = /.test(appSrc));
check('karar verilen kartın rengi kararın kendisidir (css)',
  /\.approval-card\.done\.ok \{[^}]*var\(--ok-soft\)[^}]*\}/.test(cssSrc) &&
  /\.approval-card\.done\.err \{[^}]*var\(--danger-soft\)/.test(cssSrc) &&
  /\.approval-card\.sensitive\.done\.ok \{[^}]*var\(--ok-soft\)/.test(cssSrc));
check('telefon kartı aynı sözlüğü kullanır', /zaman aşımı — çalıştırılmadı/.test(mobileSrc));
check('arka plan sohbetinde onay toast ile duyurulur', /Onay bekliyor \(/.test(appSrc));
check('alt ajan kartı bekleyen onayı işaretler',
  /part\.pending = lastAppr \?/.test(subSrc) && /izin bekliyor/.test(subSrc) && /Onay kartını aç/.test(subSrc));
check('skill okuması hassas dosyayı reddeder', /hassas dosya beceri okumasıyla açılamaz/.test(agentSrc));

const prompt = buildSystemPrompt(tmp, 'full', { memory: '', skills: [] });
check('ayarlar paneli anahtarı taşıyor', /id="inFullAccessAsk"/.test(htmlSrc));
check('tam erişim diyaloğu notu ayara bağlı', /id="faNote"/.test(htmlSrc));
check('döngü özel durum kapısını ayara bağlar',
  /const sensitiveAsk = !!sensitive && \(mode !== 'full' \|\| fullAccessAsk\)/.test(agentSrc));
// Alan yoksa AÇIK kabul edilir: eski istemciler ve doğrudan çağrılar için
// güvenli varsayılan budur.
check('ajan isteği ayarı okur; alan yoksa açık (güvenli varsayılan)',
  /const fullAccessAsk = request\.full_access_ask !== false;/.test(agentSrc));
check('istem koşunun gerçek kapısını anlatır (bayrak harness\'a geçer)',
  /fullAccessAsk: meta\.fullAccessAsk !== false/.test(agentSrc));
check('renderer ayarı koşuya taşıyor',
  /full_access_ask: state\.config\.fullAccessAsk !== false/.test(appSrc));
check('renderer ayar kutusunu kalıcılaştırıyor',
  /state\.config\.fullAccessAsk = \$\('#inFullAccessAsk'\)/.test(appSrc));

// İstem AYARI anlatmalı: kapı kapalıyken "her modda onay" cümlesi yalan olurdu.
const promptOff = buildSystemPrompt(tmp, 'full', { memory: '', skills: [], fullAccessAsk: false });
check('istem (kapı kapalı) \'her modda onay\' iddiasını bırakır',
  !/full access included/.test(promptOff) && /approval gate OFF for full access/.test(promptOff));
check('istem (kapı kapalı) sır kuralını korur', /never paste their contents/i.test(promptOff));
const promptPlanOff = buildSystemPrompt(tmp, 'plan', { memory: '', skills: [], fullAccessAsk: false });
check('istem: plan modunda bayrak metni değiştirmez', /full access included/.test(promptPlanOff));
check('sistem promptu hassas kuralı taşır (full dahil)',
  /Sensitive files are gated/.test(prompt) && /full access included/.test(prompt));

// ── Özet ──────────────────────────────────────────────────────────────────

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
console.log(`\n${checks - failures}/${checks} kontrol geçti`);
if (failures) {
  console.error(`FAIL — ${failures} kontrol başarısız`);
  process.exit(1);
}
console.log('PASS');
// Kalan soket/timer tutamaçları yüzünden süreç asılı kalmasın: doğal çıkış
// olmazsa 250 ms sonra zorla çık (unref: doğal çıkışı ENGELLEMEZ).
setTimeout(() => process.exit(process.exitCode || 0), 250).unref();

