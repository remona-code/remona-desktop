#!/usr/bin/env node
// reMona — komut satırı denetimi (Electron'suz, deterministik).
//
// Kapsam:
//   A) Veri dizini (providers/paths.js) — dört platformun iddiası tek tek
//      sınanır: Windows %APPDATA%, macOS ~/Library/Application Support,
//      Linux $XDG_CONFIG_HOME|~/.config, REMONA_USER_DATA geçersiz kılması.
//      MASAÜSTÜ ile komutun AYNI yolu gördüğü kanıtlanır (tek kaynak).
//   B) Bağlantı (wiring) — komut katmanı Electron'a ve dış pakete bağlı değil;
//      package.json `bin` gerçek dosyayı gösteriyor; electron-builder'da
//      macOS ve Linux hedefleri tanımlı; ana süreçte veri yolu türetimi
//      kalmamış (her yer paths'ten).
//   C) Argüman sözleşmesi — değerli bayrak, `--bayrak=değer`, kısa bayrak,
//      `--` ayırıcı, bilinmeyen bayrak kullanım hatası.
//   D) Uçtan uca — sahte OpenAI uyumlu uç + izole veri dizini + GERÇEK
//      `node bin/remona.js ask` alt süreci. Sahte model önce `read_file`
//      çağırır, sonra dosyanın İÇERİĞİNİ cevabına koyar; denetim hem ajanın
//      araca çıktısını geri beslediğini (tool rolü mesaj) hem de komutun o
//      metni ekrana yazdığını doğrular. Yani "komut çalıştı" değil, "komut
//      ajanı gerçekten sürdü" kanıtlanır.
//
// Kullanım: node tools/cli-check.mjs        (bitince PASS/FAIL ve N/N geçti)
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const paths = require(path.join(appDir, 'providers', 'paths.js'));
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
const { parseArgs } = require(path.join(appDir, 'cli', 'index.js'));

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const is = (cond, name, extra = '') => (cond ? ok(name, extra) : bad(name, extra));

// ═══ A) veri dizini: dört platformun iddiası ══════════════════════════════
//
// Hesap makinesi DEĞİŞTİRİLMEZ: platform/ortam/ev dizini enjekte edilir. Böylece
// denetim hangi işletim sisteminde koşarsa koşsun dört platformun tamamını sınar.

const HOME = path.join(path.sep === '\\' ? 'C:' + path.sep : path.sep, 'ev', 'kullanici');
const at = (platform, env) => paths.all({ platform, env: env || {}, home: HOME, userData: '' });

// Windows: %APPDATA%\reMona (Electron'un userData çözümü).
const win = at('win32', { APPDATA: 'D:\\Roaming' });
is(win.userData === path.join('D:\\Roaming', 'reMona'), 'yol/win32: %APPDATA%\\reMona', win.userData);

// macOS: ~/Library/Application Support/reMona — segment sırası denetlenir
// (yol ayracı bu makinede Windows olduğu için '\' üretilir; iddia segmentlerdir).
const mac = at('darwin', {});
is(
  mac.userData.endsWith(path.join('Library', 'Application Support', 'reMona')) && mac.userData.startsWith(HOME),
  'yol/darwin: ~/Library/Application Support/reMona',
  mac.userData
);

// Linux: ~/.config/reMona
const lnx = at('linux', {});
is(lnx.userData === path.join(HOME, '.config', 'reMona'), 'yol/linux: ~/.config/reMona', lnx.userData);

// Linux: XDG_CONFIG_HOME üstüne yazar.
const xdg = at('linux', { XDG_CONFIG_HOME: '/xdg' });
is(xdg.userData === path.join('/xdg', 'reMona'), 'yol/linux: XDG_CONFIG_HOME', xdg.userData);

// Geçersiz kılma: ürün adı EKLENMEZ (Electron'daki setPath semantiği).
const ovr = paths.all({ platform: 'linux', env: { REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: '/izole' }, home: HOME });
is(ovr.userData === '/izole', 'yol/REMONA_UI_SURFACE: `classic`, REMONA_USER_DATA: olduğu gibi kök', ovr.userData);

// Uygulama katmanı her platformda <userData>/remona-desktop altında.
is(
  win.data === path.join(win.userData, 'remona-desktop')
  && mac.data === path.join(mac.userData, 'remona-desktop')
  && lnx.data === path.join(lnx.userData, 'remona-desktop'),
  'yol/uygulama katmanı: <userData>/remona-desktop'
);

// Türetilmiş dosyalar katmanın İÇİNDE (dağınık "userData/remona-desktop/x.json" yok).
is(
  path.dirname(win.store) === win.data && path.dirname(win.providers) === win.data && path.dirname(win.mcp) === win.data,
  'yol/depo dosyaları katman içinde'
);

// Bu makinede çözümlenen yol gerçekten var mı? (Electron'un yazdığı yer)
// Yoksa atlanır: temiz makinede veri dizini henüz oluşmamış olabilir.
const live = paths.all();
if (fs.existsSync(path.join(live.data, 'providers.json'))) {
  is(
    path.join(live.data, 'providers.json') === path.join(live.userData, 'remona-desktop', 'providers.json'),
    'yol/bu makine: gerçek providers.json yoluna uyuyor',
    live.data
  );
} else {
  ok('yol/bu makine: veri dizini henüz yok (atlandı)');
}

// ═══ B) bağlantı: komut katmanı Electron'a/pakete bağlı değil ═════════════

const cliFiles = fs.readdirSync(path.join(appDir, 'cli')).filter((f) => f.endsWith('.js'));
is(cliFiles.length >= 5, 'bağlantı/cli dosyaları', cliFiles.join(', '));

let electronHits = [];
let foreignDeps = [];
// Node yerleşikleri hem `node:fs` hem çıplak `fs` biçiminde yazılabilir; ikisi
// de gömülüdür. Üçüncü taraf paket (kurulumda node_modules olmayabilir) giremez.
const builtin = new Set([...module.builtinModules, ...module.builtinModules.map((m) => 'node:' + m)]);
for (const f of cliFiles) {
  const src = fs.readFileSync(path.join(appDir, 'cli', f), 'utf8');
  for (const m of src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const id = m[1];
    if (id === 'electron') electronHits.push(f + ': ' + id);
    if (!id.startsWith('.') && !builtin.has(id)) foreignDeps.push(f + ': ' + id);
  }
}
is(electronHits.length === 0, 'bağlantı/cli Electron içe aktarmıyor', electronHits.join(', '));
is(foreignDeps.length === 0, 'bağlantı/cli yalnız node yerleşikleri + proje dosyaları', foreignDeps.join(', '));

// package.json: bin gerçek dosyayı gösteriyor + shebang var.
const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
const binPath = pkg.bin && pkg.bin.remona;
is(binPath === 'bin/remona.js', 'bağlantı/package.json bin.remona', String(binPath));
is(fs.existsSync(path.join(appDir, binPath || '')), 'bağlantı/bin dosyası var', String(binPath));
const binSrc = fs.readFileSync(path.join(appDir, 'bin', 'remona.js'), 'utf8');
is(binSrc.startsWith('#!/usr/bin/env node'), 'bağlantı/shebang (macOS/Linux doğrudan çalıştırma)');
is(!!pkg.scripts['check:cli'], 'bağlantı/check:cli betiği tanımlı');

// electron-builder hedefleri: macOS ve Linux paketlenebilir olmalı.
is(
  !!(pkg.build && pkg.build.mac && pkg.build.mac.target && pkg.build.linux && pkg.build.linux.target),
  'bağlantı/paketleme: mac + linux hedefleri tanımlı',
  'mac=' + JSON.stringify((pkg.build && pkg.build.mac && pkg.build.mac.target || []).map((t) => t.target))
  + ' linux=' + JSON.stringify((pkg.build && pkg.build.linux && pkg.build.linux.target || []).map((t) => t.target))
);
is(fs.existsSync(path.join(appDir, 'assets', 'icon.png')), 'bağlantı/paketleme: linux simge dosyası var (icon.png)');

// Ana süreçte veri yolu türetimi kalmamış olmalı: userData'dan dosya yolu
// üreten her yer paths.all()/paths.* kullanır (Electron'un kendi önbelleği
// dışında — o app.setPath ile köke bağlanır).
const mainSrc = fs.readFileSync(path.join(appDir, 'main.js'), 'utf8');
const leftOver = (mainSrc.match(/path\.join\(app\.getPath\('userData'\)/g) || []);
is(leftOver.length === 0, "bağlantı/ana süreç: userData'dan türetilen veri yolu kalmadı", leftOver.join(' | '));
is(/app\.setPath\('userData', paths\.userDataRoot\(\)\)/.test(mainSrc), 'bağlantı/ana süreç: Electron kökü paths\'e bağlı');

// ═══ C) argüman sözleşmesi ═══════════════════════════════════════════════

const p1 = parseArgs(['ask', 'merhaba', '--mode=plan', '--yes', '--dir', '/tmp/x']);
is(
  p1.command === 'ask' && p1.args.join(' ') === 'merhaba' && p1.flags.mode === 'plan'
  && p1.flags.yes === true && p1.flags.dir === '/tmp/x',
  'argüman/değerli bayrak + --bayrak=değer + konum',
  JSON.stringify(p1)
);

const p2 = parseArgs(['-h']);
is(p2.flags.help === true && p2.command === '', 'argüman/kısa bayrak -h');

const p3 = parseArgs(['ask', '--', '--yes değil']);
is(p3.args.includes('--yes değil'), 'argüman/-- ayırıcı sonrası bayrak değildir', JSON.stringify(p3.args));

let unknownThrew = false;
try { parseArgs(['ask', '--bilinmeyen']); } catch (e) { unknownThrew = !!e.usage; }
is(unknownThrew, 'argüman/bilinmeyen bayrak kullanım hatası verir (sessizce yutulmaz)');

// ═══ D) uçtan uca: sahte uç + gerçek alt sürece ═══════════════════════════

const MARKER = 'REMONA-CLI-DUMAN-7421';

// Sahte OpenAI uyumlu uç. /models ve /chat/completions (SSE).
function startFake() {
  const seen = { toolMessage: '', turns: 0 };
  const server = http.createServer((req, res) => {
    if (req.url.endsWith('/models')) {
      const body = JSON.stringify({ data: [{ id: 'fake-model' }] });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(body);
    }
    if (!req.url.endsWith('/chat/completions')) {
      res.writeHead(404); return res.end('{}');
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* bozuk gövde */ }
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      // Araç çıktısı modele geri beslendiyse bu turda dosyayı okumuş oluruz:
      // okunan içerikten bir parçayı cevaba koyarak "araç gerçekten çalıştı"
      // kanıtını zincirin sonunda gösteriyoruz.
      const toolMsg = msgs.find((m) => m && m.role === 'tool');
      if (toolMsg) seen.toolMessage = String(toolMsg.content || '');
      seen.turns += 1;

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
      const send = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n');
      const delta = (d, finish) => send({ choices: [{ index: 0, delta: d, finish_reason: finish || null }] });

      if (toolMsg) {
        const okRead = seen.toolMessage.includes(MARKER);
        delta({ content: okRead ? 'Dosya okundu: ' + MARKER : 'Dosya okunamadı.' }, null);
        delta({}, 'stop');
      } else {
        delta({
          tool_calls: [{
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'read_file', arguments: JSON.stringify({ path: 'notlar.txt' }) },
          }],
        }, null);
        delta({}, 'tool_calls');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen }));
  });
}

// runCli — komutu ÇOCUK SÜREÇ olarak çalıştırır.
//
// ÖNEMLİ: `spawnSync` KULLANILMAZ. Sahte uç bu denetim sürecinin İÇİNDE
// yaşar; spawnSync tek iş parçacığını blokladığı için sunucu yanıt veremez,
// çocuk süreç zaman aşımına uğrar (status=null). Bu yüzden beklenen sözleşme
// asenkrontur: olay döngüsü serbest kalır, sahte uç konuşur.
function runCli(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(appDir, 'bin', 'remona.js'), ...args], {
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* zaten çıktı */ } }, 90000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ status: -1, stdout, stderr: stderr + String(e.message) }); });
  });
}

// Uçtan uca koşu (izole veri dizini + geçici çalışma alanı).
const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-cli-ws-'));
fs.writeFileSync(path.join(workspace, 'notlar.txt'), 'ilk satır\n' + MARKER + '\n', 'utf8');
const userRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-cli-ud-'));

const fake = await startFake();
{
  const store = new ProviderStore({ dir: path.join(userRoot, 'remona-desktop'), log: () => {} });
  const rec = store.create({
    presetId: 'custom',
    name: 'Sahte Uç',
    baseUrl: `http://127.0.0.1:${fake.port}/v1`,
    apiKey: 'sk-duman-testi',
    // agent YOK (false): "ucun kendi /v1/agent/run ucu yok" demek — döngü
    // komutta/ana süreçte çalışır. Bu, normal bir OpenAI bağlantısının
    // (ve CLI'nin sınadığı) yoludur.
    agent: false,
  });
  store.setModels(rec.provider.id, [{ id: 'fake-model' }]);
  store.flushSave();
  ok('e2e/bağlantı kaydı izole dizine yazıldı', rec.provider.id);
}

// --json: olaylar makine okunur satır olarak gelir; metin çıktısı da kontrol
// edilir (insanın gördüğü yüzey de çalışıyor mu?).
const cliRun = await runCli(
  ['ask', 'notlar.txt dosyasını oku', '--dir', workspace, '--mode', 'ask', '--json', '--yes'],
  { REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userRoot },
);

is(cliRun.status === 0, 'e2e/ask çıkış kodu 0', 'status=' + cliRun.status + (cliRun.stderr ? ' stderr=' + cliRun.stderr.slice(0, 300) : ''));
is(fake.seen.turns >= 2, 'e2e/ajan iki tur döngüye girdi (araç + sonuç)', 'tur=' + fake.seen.turns);
is(
  fake.seen.toolMessage.includes(MARKER),
  'e2e/araç çıktısı modele geri beslendi (dosya gerçekten okundu)',
  fake.seen.toolMessage.slice(0, 120).replace(/\n/g, ' ')
);
is(
  (cliRun.stdout || '').includes(MARKER),
  'e2e/komut sonuç metnini ekrana yazdı',
  (cliRun.stdout || '').slice(0, 200).replace(/\n/g, ' ')
);
is(
  /"event":"assistant_text"/.test(cliRun.stdout || ''),
  'e2e/--json olay satırı üretti (makine okur)'
);

// Aynı kurulumda `provider list` ve `models` komutları da çalışmalı.
const listRun = await runCli(['provider', 'list'], { REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userRoot });
is(
  listRun.status === 0 && (listRun.stdout || '').includes('Sahte Uç') && (listRun.stdout || '').includes('coder'),
  'e2e/provider list izole kurulumu görüyor',
  (listRun.stdout || '').trim().slice(0, 120)
);

const modelsRun = await runCli(['models', 'Sahte', '--json'], { REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userRoot });
is(
  modelsRun.status === 0 && (modelsRun.stdout || '').includes('fake-model'),
  'e2e/models komutu listeliyor',
  (modelsRun.stdout || '').trim().slice(0, 120)
);

// Anahtar yoksa anlaşılır hata verir (sessizce sahte sonuç üretmez).
// Adres sahte ucu gösterir: bu senaryo AĞA ÇIKMAMALI — hata koşu başlamadan
// verilir, böylece denetim çevrimdışı ve deterministik kalır.
//
// Ön ayar önemli: `custom` ön ayarında anahtar İSTEĞE BAĞLIDIR (keyOptional),
// dolayısıyla anahtarsız bırakıldığında bağlantı yine "hazır" sayılır ve
// koşu başlar — bu, başka bir hata sınıfıdır. Anahtarı ZORUNLU kılan ön
// ayar (remona-platform) seçilir.
const noKeyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-cli-nokey-'));
{
  const store = new ProviderStore({ dir: path.join(noKeyRoot, 'remona-desktop'), log: () => {} });
  const rec = store.create({ presetId: 'remona-platform', name: 'Anaktarsız', baseUrl: `http://127.0.0.1:${fake.port}/v1`, agent: false });
  store.setModels(rec.provider.id, [{ id: 'fake-model' }]);
  store.flushSave();
}
const turnsBeforeNoKey = fake.seen.turns;
const noKeyRun = await runCli(['ask', 'merhaba', '--dir', workspace, '--json'], { REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: noKeyRoot });
is(
  noKeyRun.status === 1 && /anahtar/i.test(noKeyRun.stdout + noKeyRun.stderr),
  'e2e/anahtarsız bağlantı: anlaşılır hata + hata kodu',
  (noKeyRun.stdout + noKeyRun.stderr).trim().slice(0, 160).replace(/\n/g, ' ')
);
// Anahtarsızlık koşuyu BAŞLATMAMALI: sahte uca hiç gidilmedi.
is(
  fake.seen.turns === turnsBeforeNoKey,
  'e2e/anahtarsız bağlantı: uca istek gönderilmedi',
  'tur=' + fake.seen.turns + ' (öncesi ' + turnsBeforeNoKey + ')'
);

fake.server.close();

// ═══ özet ════════════════════════════════════════════════════════════════

const passed = results.filter((r) => r.pass).length;
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
}
console.log(`\n${passed}/${results.length} geçti`);
process.exit(passed === results.length ? 0 : 1);
