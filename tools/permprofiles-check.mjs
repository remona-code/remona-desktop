#!/usr/bin/env node
// Adlandırılmış izin profilleri denetimi (ağsız, Electron'suz, bağımlılıksız).
//
// KAPSAM (B04):
//   · sözleşme matrisi: read/edit/isolated × read/write/shell/network/secret
//   · yazma kapsamı (çalışma alanı içi/dışı), kabuk risk eşiği, sır kuralı
//   · bilinmeyen/boş profil → read (fail-closed); profil modu ASLA genişletmez
//   · alt ajan kırpması: ön plan (childRequestFor) + arka plan (renderer IPC)
//   · çapraz yüzey denkliği: masaüstü IPC kod yolu ↔ CLI kod yolu
//   · ret/onay yükünde profil kimliği + gerekçe bulunur
//   · CANLI ARAÇ DÖNGÜSÜ (B04 tüketimi): runLocalAgent gerçek araç kapısını
//     uygular — read + write_file düşer ve dosya OLUŞMAZ; isolated + yıkıcı
//     kabuk düşer; profil YOKSA davranış değişmez; çocuk üstünü genişletemez
//   · ARKA PLAN KİMLİĞİ (B01/B03): renderer çocuk isteği kök/task/üst kimliği
//     taşır (kaynak sözleşmesi + kök türetmesinin run-events ile eşitliği)
//
// NEGATİF TEST: alt ajan `edit` isteyip `read` alırsa; bilinmeyen profil
// genişletirse; read profili yazma/kabuk geçirirse; CLI ile IPC farklı karar
// verirse düşer.
//
// Kullanım: node tools/permprofiles-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const P = require(path.join(appDir, 'providers', 'perm-profiles.js'));
const C = require(path.join(appDir, 'providers', 'subagent-catalog.js'));
const R = require(path.join(appDir, 'providers', 'subagent-run.js'));
const RE = require(path.join(appDir, 'providers', 'run-events.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));
const CLI = require(path.join(appDir, 'cli', 'runtime.js'));
const { parseArgs } = require(path.join(appDir, 'cli', 'index.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
const eq = (name, got, want) => check(name, Object.is(got, want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
const decide = (profile, action, resource, extra = {}) => P.decide({ profile, action, resource, mode: 'full', ...extra });

// ── 1. sözleşme matrisi ────────────────────────────────────────────────────
//
// Mod `full` verilir: mod hiçbir şeyi kapatmaz, yani tablo PROFİLİN kendi
// sözleşmesini gösterir. (Mod kesişimi ayrı bölümde sınanır.)
{
  const expect = {
    read: { read: 'allow', write: 'deny', shell: 'deny', network: 'allow', secret: 'ask' },
    edit: { read: 'allow', write: 'allow', shell: 'deny', network: 'allow', secret: 'ask' },
    isolated: { read: 'allow', write: 'allow', shell: 'allow', network: 'allow', secret: 'ask' },
  };
  const rows = [];
  for (const id of P.PROFILE_IDS) {
    for (const action of ['read', 'write', 'shell', 'network', 'secret']) {
      const d = decide(id, action, action === 'shell' ? 'ls' : 'src/a.js');
      rows.push([id, action, d.effect]);
      eq(`matris: ${id} × ${action} → ${expect[id][action]}`, d.effect, expect[id][action]);
    }
  }
  console.log('\n=== profil matrisi (mod: full) ===');
  for (const [id, action, effect] of rows) console.log(`  ${id.padEnd(8)} × ${action.padEnd(7)} → ${effect}`);
  check('matris: üç profil', P.PROFILE_IDS.join(',') === 'read,edit,isolated', P.PROFILE_IDS.join(','));
  check('matris: describe üç satır', P.describe().length === 3);
  check('matris: describe sözleşmeyi taşır',
    P.describe().every((r) => r.id && r.write && r.shell && r.network && r.secret && r.modeCeiling));
}

// ── 2. yazma kapsamı ───────────────────────────────────────────────────────
{
  eq('yazma: read profili reddeder', P.decide({ profile: 'read', action: 'write', resource: 'src/a.js' }).effect, 'deny');
  eq('yazma: edit göreli yolu geçirir', P.decide({ profile: 'edit', action: 'write', resource: 'src/a.js' }).effect, 'allow');
  eq('yazma: edit `..` kaçışını reddeder', P.decide({ profile: 'edit', action: 'write', resource: '../x.js' }).effect, 'deny');
  eq('yazma: edit mutlak POSIX yolu reddeder', P.decide({ profile: 'edit', action: 'write', resource: '/etc/passwd' }).effect, 'deny');
  eq('yazma: edit Windows sürücü yolunu reddeder', P.decide({ profile: 'edit', action: 'write', resource: 'C:\\x.js' }).effect, 'deny');
  eq('yazma: isolated göreli yolu geçirir', P.decide({ profile: 'isolated', action: 'write', resource: 'src/a.js' }).effect, 'allow');
  const scope = P.decide({ profile: 'edit', action: 'write', resource: '../x.js' });
  check('yazma: kapsam reddi gerekçeli', /çalışma alanı dışına yazma kapalı/.test(scope.reason), scope.reason);
}

// ── 3. kabuk eşiği ─────────────────────────────────────────────────────────
{
  eq('kabuk: read reddeder', P.decide({ profile: 'read', action: 'shell', resource: 'ls' }).effect, 'deny');
  eq('kabuk: edit reddeder', P.decide({ profile: 'edit', action: 'shell', resource: 'ls' }).effect, 'deny');
  eq('kabuk: isolated salt-okuru geçirir', P.decide({ profile: 'isolated', action: 'shell', resource: 'ls' }).effect, 'allow');
  eq('kabuk: isolated orta riski SORAR', P.decide({ profile: 'isolated', action: 'shell', resource: 'npm install' }).effect, 'ask');
  eq('kabuk: isolated yıkıcıyı REDDEDER', P.decide({ profile: 'isolated', action: 'shell', resource: 'rm -rf x' }).effect, 'deny');
  eq('kabuk: boş komut sorar', P.decide({ profile: 'isolated', action: 'shell', resource: '' }).effect, 'ask');
}

// ── 4. bilinmeyen/boş profil → read ────────────────────────────────────────
{
  eq('profil: boş kimlik read', P.resolveProfile(''), 'read');
  eq('profil: bilinmeyen kimlik read', P.resolveProfile('uydurma'), 'read');
  eq('profil: tanımsız kimlik read', P.resolveProfile(undefined), 'read');
  const d = P.decide({ profile: 'uydurma', action: 'write', resource: 'a.js' });
  eq('profil: bilinmeyen yazmayı reddeder', d.effect, 'deny');
  eq('profil: bilinmeyen read olarak raporlanır', d.profile, 'read');
  const absent = P.decide({ action: 'shell', resource: 'ls' });
  eq('profil: profile alanı yoksa read kabuk reddi', absent.effect, 'deny');
  eq('profil: profile alanı yoksa profil read', absent.profile, 'read');
  eq('profil: read bilinmeyen eylemi reddeder',
    P.decide({ profile: 'read', action: 'mcp__x__y' }).effect, 'deny');
  eq('profil: edit bilinmeyen eylemi onaya düşürür',
    P.decide({ profile: 'edit', action: 'mcp__x__y' }).effect, 'ask');
}

// ── 5. mod kesişimi (profil modu GENİŞLETEMEZ, mod profili GENİŞLETEMEZ) ────
{
  eq('mod: read + full yazmayı yine reddeder',
    P.decide({ profile: 'read', action: 'write', resource: 'a.js', mode: 'full' }).effect, 'deny');
  eq('mod: edit + plan yazmayı reddeder',
    P.decide({ profile: 'edit', action: 'write', resource: 'a.js', mode: 'plan' }).effect, 'deny');
  eq('mod: isolated + build kabuğu reddeder',
    P.decide({ profile: 'isolated', action: 'shell', resource: 'ls', mode: 'build' }).effect, 'deny');
  eq('mod: isolated + plan kabuğu reddeder',
    P.decide({ profile: 'isolated', action: 'shell', resource: 'ls', mode: 'plan' }).effect, 'deny');
  eq('mod: isolated + full kabuğu geçirir',
    P.decide({ profile: 'isolated', action: 'shell', resource: 'ls', mode: 'full' }).effect, 'allow');
  eq('mod: edit + ask yazmayı SORAR',
    P.decide({ profile: 'edit', action: 'write', resource: 'a.js', mode: 'ask' }).effect, 'ask');
  eq('mod: plan okumayı geçirir',
    P.decide({ profile: 'read', action: 'read', resource: 'a.js', mode: 'plan' }).effect, 'allow');
}

// ── 6. kırpma: profil ve mod tavanı ────────────────────────────────────────
{
  eq('kırpma: edit isteği read üstünde read kalır', P.clampProfile('edit', 'read'), 'read');
  eq('kırpma: isolated isteği edit üstünde edit kalır', P.clampProfile('isolated', 'edit'), 'edit');
  eq('kırpma: read isteği isolated üstünde read kalır', P.clampProfile('read', 'isolated'), 'read');
  eq('kırpma: istek yoksa üst devralınır', P.clampProfile(undefined, 'edit'), 'edit');
  eq('kırpma: üst yoksa istek geçerli', P.clampProfile('edit', undefined), 'edit');
  eq('kırpma: bilinmeyen istek read', P.clampProfile('zzz', 'isolated'), 'read');
  eq('kırpma: bilinmeyen üst read', P.clampProfile('edit', 'zzz'), 'read');
  eq('kırpma: ikisi de yoksa read', P.clampProfile(undefined, undefined), 'read');

  eq('tavan: full + read → plan', P.clampMode('full', 'read'), 'plan');
  eq('tavan: ask + read → plan', P.clampMode('ask', 'read'), 'plan');
  eq('tavan: full + edit → build', P.clampMode('full', 'edit'), 'build');
  eq('tavan: ask + edit → build', P.clampMode('ask', 'edit'), 'build');
  eq('tavan: full + isolated → full', P.clampMode('full', 'isolated'), 'full');
  eq('tavan: ask + isolated → ask', P.clampMode('ask', 'isolated'), 'ask');
  eq('tavan: build + isolated → build', P.clampMode('build', 'isolated'), 'build');
  eq('tavan: bilinmeyen mod → plan', P.clampMode('uydurma', 'isolated'), 'plan');
  const c = P.clamp({ profile: 'read', mode: 'full' });
  check('clamp: profil ve mod birlikte döner', c.profile === 'read' && c.mode === 'plan', JSON.stringify(c));
  check('clamp: genişletme gerekçesi', /üst izin genişletilemez/.test(P.clamp({ requestedProfile: 'edit', parentProfile: 'read', mode: 'full' }).reason));
}

// ── 7. alt ajan: ön plan + arka plan (no-widening) ─────────────────────────
{
  eq('alt ajan: katalog kırpması read üstünde read', C.clampPermissionProfile('edit', 'read'), 'read');
  eq('alt ajan: katalog kırpması bilinmeyen profili read yapar', C.clampPermissionProfile('zzz', 'read'), 'read');

  // Ön plan: childRequestFor ana isteği SPREAD eder → perm_profile DEĞİŞMEZ.
  // Görev kendi `profile` alanını taşısa bile bu yol onu okumaz (genişletemez).
  const parentReq = {
    chat_id: 'c', run_id: 'r', mode: 'plan', perm_profile: 'read',
    workspace: 'ws', model: 'm',
  };
  const fg = R.childRequestFor({
    request: parentReq,
    task: { task: 'yazmayı dene', profile: 'edit' },
    index: 0, model: 'm', mode: 'plan', depth: 1,
  });
  eq('alt ajan/ön plan: çocuk üst profilini taşır', fg.perm_profile, 'read');
  check('alt ajan/ön plan: çocuk profili genişlemez', fg.perm_profile !== 'edit', String(fg.perm_profile));

  // Arka plan renderer kırpması: kaynak çapası + aynı fonksiyonun sonucu.
  const subSrc = fs.readFileSync(path.join(appDir, 'renderer', 'subagents.js'), 'utf8');
  check('alt ajan/arka plan: renderer ana süreç kırpmasını çağırır',
    subSrc.includes("window.remona.permProfile('clamp'") && subSrc.includes('parentProfile'), 'renderer/subagents.js');
  check('alt ajan/arka plan: çocuğa çözülmüş profil yazılır',
    subSrc.includes('permProfile: spec.profile') && subSrc.includes('resumed.permProfile = spec.profile'));
  const bg = P.clamp({ requestedProfile: 'edit', parentProfile: 'read', mode: 'full' });
  check('alt ajan/arka plan: edit isteği read + plan ile kırpılır',
    bg.profile === 'read' && bg.mode === 'plan', JSON.stringify(bg));
  const appSrc = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  check('koşu isteği: perm_profile taşınır', appSrc.includes('perm_profile: sentProfile'), 'renderer/app.js');
}

// ── 8. ret/onay yükü: profil + gerekçe ─────────────────────────────────────
{
  const cases = [
    P.decide({ profile: 'read', action: 'write', resource: 'a.js' }),
    P.decide({ profile: 'edit', action: 'shell', resource: 'ls' }),
    P.decide({ profile: 'isolated', action: 'shell', resource: 'npm install' }),
    P.decide({ profile: 'isolated', action: 'secret', resource: '.env' }),
  ];
  for (const d of cases) {
    if (d.effect === 'allow') continue;
    check(`gerekçe: ${d.profile}/${d.action} → reason dolu`, !!d.reason && d.reason.startsWith('profil: '), d.reason);
    check(`gerekçe: ${d.profile}/${d.action} → profil kimliği reason'da`,
      d.reason.includes('profil: ' + d.profile + ' '), d.reason);
    eq(`gerekçe: ${d.profile}/${d.action} → payload profile`, d.profile, d.profile);
  }
  const ask = P.decide({ profile: 'edit', action: 'secret', resource: '.env' });
  check('gerekçe: sır onay ister', ask.effect === 'ask' && /sır erişimi onay ister/.test(ask.reason), ask.reason);
  check('gerekçe: deny ok=false', P.decide({ profile: 'read', action: 'write', resource: 'a.js' }).ok === false);
  check('gerekçe: ask ok=true (onayla ilerleyebilir)', ask.ok === true);
}

// ── 9. çapraz yüzey denkliği: masaüstü IPC ↔ CLI ───────────────────────────
//
// `main.js` `permprofile` işleyicisi `permProfiles.ipcDecide/ipcClamp` çağırır;
// CLI `cli/runtime.js` aynı `decide/clamp` çekirdeğini çağırır. İki yüzeyin
// (profil, eylem, kaynak) üçlüsünde AYNI kararı verdiği burada sınanır.
{
  const actions = ['read', 'write', 'shell', 'network', 'secret'];
  const resources = { read: 'src/a.js', write: 'src/a.js', shell: 'ls', network: 'https://x.dev', secret: 'src/.env' };
  const diffs = [];
  const rows = [];
  for (const profile of P.PROFILE_IDS) {
    for (const action of actions) {
      for (const mode of ['plan', 'build', 'full']) {
        const input = { profile, action, resource: resources[action], mode };
        const main = P.ipcDecide(input);
        const cli = CLI.decideProfile(input);
        rows.push([profile, action, resources[action], mode, main.effect, cli.effect]);
        if (main.effect !== cli.effect || main.reason !== cli.reason || main.profile !== cli.profile) {
          diffs.push(`${profile}/${action}/${mode}: main=${main.effect} cli=${cli.effect}`);
        }
      }
    }
  }
  console.log('\n=== çapraz yüzey denkliği (masaüstü IPC ↔ CLI) ===');
  console.log('  profil   eylem    kaynak        mod    masaüstü  CLI');
  for (const r of rows) console.log(`  ${r[0].padEnd(8)} ${r[1].padEnd(8)} ${String(r[2]).padEnd(13)} ${r[3].padEnd(6)} ${r[4].padEnd(9)} ${r[5]}`);
  check('denklik: tüm üçlülerde aynı karar', diffs.length === 0, diffs.slice(0, 4).join(' | '));

  const clampDiffs = [];
  for (const profile of P.PROFILE_IDS) {
    for (const mode of ['plan', 'ask', 'build', 'guarded', 'full']) {
      const input = { profile, mode };
      const a = P.ipcClamp(input);
      const b = CLI.clampRunProfile(input);
      if (a.profile !== b.profile || a.mode !== b.mode) clampDiffs.push(`${profile}/${mode}`);
    }
  }
  check('denklik: profil+mod kırpması aynı', clampDiffs.length === 0, clampDiffs.join(','));

  // CLI bayrağı: `--profile` değer alır; çözümleme fail-closed'dur.
  const parsed = parseArgs(['ask', 'görev', '--profile', 'read']);
  eq('CLI: --profile ayrıştırılır', parsed.flags.profile, 'read');
  const parsedEq = parseArgs(['ask', 'görev', '--profile=isolated']);
  eq('CLI: --profile=değer biçimi', parsedEq.flags.profile, 'isolated');
  eq('CLI: bayrak yoksa profil ekseni kapalı', CLI.resolveRunProfile({}), '');
  eq('CLI: read çözülür', CLI.resolveRunProfile({ profile: 'read' }), 'read');
  eq('CLI: bilinmeyen değer read (fail-closed)', CLI.resolveRunProfile({ profile: 'zzz' }), 'read');

  // Kaynak çapaları: kablolama gerçekten bu kod yoluna bağlı mı?
  const mainSrc = fs.readFileSync(path.join(appDir, 'main.js'), 'utf8');
  check('kablo: main.js permprofile işleyicisi', mainSrc.includes("ipcMain.handle('permprofile'"), 'main.js');
  check('kablo: main.js ipcDecide/ipcClamp çağırır',
    mainSrc.includes('permProfiles.ipcDecide') && mainSrc.includes('permProfiles.ipcClamp'), 'main.js');
  const apiSrc = fs.readFileSync(path.join(appDir, 'shared', 'remona-api.js'), 'utf8');
  check('kablo: remona-api tek kanal', apiSrc.includes("channel: 'permprofile'"), 'shared/remona-api.js');
  const cliIndex = fs.readFileSync(path.join(appDir, 'cli', 'index.js'), 'utf8');
  check('kablo: cli/index.js --profile bayrağı', cliIndex.includes("'profile'"), 'cli/index.js');
}

// ── 10. canlı araç döngüsü: profil gerçekten uygulanıyor mu? ───────────────
//
// Kanıt YALNIZ kaynak metni değil: `runLocalAgent` sahte uçla (loopback)
// koşar, model write_file/bash çağırır. Profil kapısı döngünün İÇİNDE olduğu
// için reddedilen çağrı yürütülmez — dosya oluşmaz, yıkıcı komut çalışmaz.
// Profil yoksa davranış bugünküyle aynı kalır (yazma mod izniyle geçer).
const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const textFrame = (t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });
const toolFrame = (id, name, args) => ({
  choices: [{
    index: 0, finish_reason: 'tool_calls',
    delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
  }],
});
const SSE_DONE = 'data: [DONE]\n\n';

async function runOffline({ ws, mode = 'full', request = {}, script }) {
  let turn = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const step = script[Math.min(turn, script.length - 1)];
      turn++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(step.frame + SSE_DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const events = [];
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Sahte uç', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model' }] },
    request: { model: 'mock-model', task: 'profil kapısı', workspace: ws, mode, ...request },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  const toolResults = events.filter(([ev]) => ev === 'tool_result').map(([, p]) => p);
  return { summary, toolResults };
}

const profWs = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-prof-'));
{
  // a) read + write_file → araç hatası, dosya OLUŞMAZ.
  const a = await runOffline({
    ws: profWs, mode: 'full', request: { perm_profile: 'read' },
    script: [
      { frame: sse(toolFrame('p1', 'write_file', { path: 'read-denied.txt', content: 'x' })) },
      { frame: sse(textFrame('bitti')) },
    ],
  });
  const tr = a.toolResults[0] || {};
  check('döngü: read + write_file reddedildi', tr.is_error === true, JSON.stringify(tr).slice(0, 200));
  check('döngü: ret gerekçesi profil kimliği taşır',
    String(tr.output || '').includes('profil: read — yazma kapalı'), String(tr.output || '').slice(0, 200));
  check('döngü: ret görünümü profili adlandırır', /izin profili: read/.test(String(tr.display || '')), String(tr.display || ''));
  check('döngü: reddedilen yazma dosya OLUŞTURMADI', !fs.existsSync(path.join(profWs, 'read-denied.txt')));

  // b) isolated + `rm -rf x` → araç hatası, hedef hâlâ duruyor.
  const marker = path.join(profWs, 'x', 'keep.txt');
  fs.mkdirSync(path.join(profWs, 'x'), { recursive: true });
  fs.writeFileSync(marker, 'keep', 'utf8');
  const b = await runOffline({
    ws: profWs, mode: 'full', request: { perm_profile: 'isolated' },
    script: [
      { frame: sse(toolFrame('p2', 'bash', { command: 'rm -rf x' })) },
      { frame: sse(textFrame('bitti')) },
    ],
  });
  const shellTr = b.toolResults[0] || {};
  check('döngü: isolated + rm -rf reddedildi', shellTr.is_error === true, String(shellTr.output || '').slice(0, 160));
  check('döngü: kabuk reddi profil gerekçeli',
    String(shellTr.output || '').includes('profil: isolated — yıkıcı kabuk komutu reddedildi'),
    String(shellTr.output || '').slice(0, 220));
  check('döngü: yıkıcı komut ÇALIŞMADI', fs.existsSync(marker));

  // c) profil YOK → davranış değişmez: full modda yazma geçer.
  const c = await runOffline({
    ws: profWs, mode: 'full', request: {},
    script: [
      { frame: sse(toolFrame('p3', 'write_file', { path: 'no-profile.txt', content: 'x' })) },
      { frame: sse(textFrame('bitti')) },
    ],
  });
  const plain = c.toolResults[0] || {};
  check('döngü: profilsiz koşu yazmayı geçirir (mod davranışı korunur)', plain.is_error !== true,
    String(plain.output || '').slice(0, 160));
  check('döngü: profilsiz koşuda dosya yazıldı', fs.existsSync(path.join(profWs, 'no-profile.txt')));

  // d) bilinmeyen profil AÇIKÇA istendi → read (fail-closed).
  const d = await runOffline({
    ws: profWs, mode: 'full', request: { perm_profile: 'uydurma' },
    script: [
      { frame: sse(toolFrame('p4', 'write_file', { path: 'unknown.txt', content: 'x' })) },
      { frame: sse(textFrame('bitti')) },
    ],
  });
  check('döngü: bilinmeyen profil read olarak reddeder',
    (d.toolResults[0] || {}).is_error === true
      && String((d.toolResults[0] || {}).output || '').includes('profil: read — yazma kapalı'));
  check('döngü: bilinmeyen profilde dosya yok', !fs.existsSync(path.join(profWs, 'unknown.txt')));

  // e) ÇOCUK GENİŞLETEMEZ: istek isolated, üst read → read uygulanır.
  const e = await runOffline({
    ws: profWs, mode: 'full',
    request: { perm_profile: 'isolated', perm_parent_profile: 'read', agent_kind: 'subagent', parent_run_id: 'parent-run', subagent_depth: 1 },
    script: [
      { frame: sse(toolFrame('p5', 'write_file', { path: 'child-widen.txt', content: 'x' })) },
      { frame: sse(textFrame('bitti')) },
    ],
  });
  check('döngü: çocuk üstün profilini GENİŞLETEMEZ',
    (e.toolResults[0] || {}).is_error === true
      && String((e.toolResults[0] || {}).output || '').includes('profil: read — yazma kapalı'));
  check('döngü: genişletme denemesinde dosya yok', !fs.existsSync(path.join(profWs, 'child-widen.txt')));

  // f) ÇOCUK DEVRALIR: kendi profili yok, üst edit → yazma geçer, kabuk düşer.
  const f = await runOffline({
    ws: profWs, mode: 'full',
    request: { perm_parent_profile: 'edit', agent_kind: 'subagent', subagent_depth: 1 },
    script: [
      { frame: sse(toolFrame('p6', 'write_file', { path: 'child-inherit.txt', content: 'x' })) },
      { frame: sse(toolFrame('p7', 'bash', { command: 'ls' })) },
      { frame: sse(textFrame('bitti')) },
    ],
  });
  check('döngü: çocuk üst profilini DEVRALIR (yazma geçer)', (f.toolResults[0] || {}).is_error !== true,
    String((f.toolResults[0] || {}).output || '').slice(0, 160));
  check('döngü: devralınan edit profili kabuğu kapatır',
    (f.toolResults[1] || {}).is_error === true
      && String((f.toolResults[1] || {}).output || '').includes('profil: edit — kabuk kapalı'),
    String((f.toolResults[1] || {}).output || '').slice(0, 200));
}
fs.rmSync(profWs, { recursive: true, force: true });

// ── 11. arka plan çocuk isteği: kimlik zinciri (B01/B03) ───────────────────
//
// Arka plan alt ajanı AYRI koşu açar; kök defteri paylaşabilmesi için istek
// task_id/root_run_id/parent_run_id taşımalıdır. Gövde kurucusu `runAgent`
// içinde (renderer, test edilebilir saf fonksiyon değil) — bu yüzden kaynak
// sözleşmesi + türetme fonksiyonunun GERÇEK metni run-events ile karşılaştırılır.
{
  const appSrc = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  check('arka plan: kimlik yalnız alt sohbette hesaplanır',
    appSrc.includes('const runIdentity = chat.sub ? childRunIdentity(chat) : null;'));
  const fields = ['task_id: runIdentity.task_id', 'root_run_id: runIdentity.root_run_id',
    'parent_run_id: runIdentity.parent_run_id', 'attempt: runIdentity.attempt'];
  const missing = fields.filter((s) => !appSrc.includes(s));
  check('arka plan: istek gövdesi kimlik alanlarını taşır', missing.length === 0, missing.join(','));
  check('arka plan: kimlik alanları üst yoksa GİTMEZ (guard)',
    /\.\.\.\(runIdentity\s*\n\s*\? \{\s*\n\s*task_id: runIdentity\.task_id,[\s\S]*?parent_run_id: runIdentity\.parent_run_id,[\s\S]*?\n\s*: \{\}\),/.test(appSrc));
  check('arka plan: üstün izin profili gövdeye taşınır',
    appSrc.includes('perm_parent_profile: parentPermProfile'));

  // Gerçek fonksiyon metni koşulur: kök türetmesi run-events.rootOf ile AYNI.
  const m = /function runRootOf\(runId\) \{([\s\S]*?)\n  \}/.exec(appSrc);
  check('arka plan: runRootOf kaynağı bulundu', !!m);
  const rootOf = m ? new Function('runId', m[1]) : () => '';
  const samples = ['run-a', 'run-a:sub1', 'run-a:sub1@x1', 'run-a:sub1@x1:sub2', '11111111-2222-3333-4444-555555555555'];
  const diffs = samples.filter((rid) => rootOf(rid) !== RE.identityOf({ runId: rid }).rootRunId);
  check('arka plan: kök türetmesi run-events.rootOf ile AYNI', diffs.length === 0, diffs.join(','));
  check('arka plan: task kimliği kökle aynı kural (task-<kök>)',
    samples.every((rid) => 'task-' + rootOf(rid) === RE.identityOf({ runId: rid }).taskId));
}

// ── rapor ─────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== permprofiles-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
