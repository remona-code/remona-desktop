// reMona — komut satırı giriş noktası (argüman ayrıştırma + yönlendirme).
//
// Çalıştırma sözleşmesi:
//  · Hata "stack basılarak" değil, tek satır olarak yazılır (boru hattı
//    okuyabilsin).
//  · Geçit ve arka plan yöneticisi daima kapatılır: komut bir sunucu bırakmaz.
//  · SIGINT (Ctrl+C) koşuyu iptal eder: açık istek kapatılır, süreç temiz
//    çıkar (2).
'use strict';

const { createUi } = require('./ui');
const { createRuntime, MODES, PROFILE_IDS } = require('./runtime');
const { commands } = require('./commands');
const help = require('./help');

// Bayrak tablosu: hangi seçenek değer alır, hangisi yalnız bayraktır.
// `path` — B09 başlangıç yolu (local · own-key · account); `base-url` help'teki
// yazımla aynı anlamı taşır (`url` kısa biçimi).
const VALUE_FLAGS = new Set(['dir', 'provider', 'model', 'mode', 'profile', 'effort', 'budget', 'name', 'url', 'base-url', 'key', 'path', 'chat', 'command', 'timeout']);
const BOOL_FLAGS = new Set(['yes', 'json', 'quiet', 'verbose', 'help', 'subagents', 'refresh', 'agent', 'no-refresh', 'no-color', 'color', 'keep']);
// Çoklu değer alan bayraklar: `--command a --command b` LİSTE toplar. Diğer
// değerli bayraklarda son değer kazanır (mevcut sözleşme korunur).
const MULTI_FLAGS = new Set(['command']);

// parseArgs(argv) → { command, args, flags }
//
// Bilinmeyen `--bayrak` KULLANIM HATASIDIR (sessizce yutulmaz): bir yazım
// hatası farkında olmadan farklı davranışa yol açmasındır.
function parseArgs(argv) {
  const flags = {};
  const rest = [];
  let command = '';
  let i = 0;

  while (i < argv.length) {
    const a = String(argv[i]);
    if (a === '--') { rest.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = (eq < 0 ? a.slice(2) : a.slice(2, eq)).trim();
      let value = eq < 0 ? undefined : a.slice(eq + 1);
      if (VALUE_FLAGS.has(name)) {
        if (value === undefined) { value = argv[i + 1]; i += 1; }
        if (MULTI_FLAGS.has(name)) {
          if (!Array.isArray(flags[name])) flags[name] = [];
          flags[name].push(String(value == null ? '' : value));
        } else {
          flags[name] = String(value == null ? '' : value);
        }
      } else if (BOOL_FLAGS.has(name)) {
        flags[name] = value === undefined ? true : !/^(0|false|hayır|no)$/i.test(String(value));
      } else {
        const err = new Error('bilinmeyen seçenek: --' + name);
        err.usage = true;
        throw err;
      }
      i += 1;
      continue;
    }
    if (a === '-h') { flags.help = true; i += 1; continue; }
    if (a === '-v') { flags.verbose = true; i += 1; continue; }
    if (!command) { command = a; i += 1; continue; }
    rest.push(a);
    i += 1;
  }
  return { command, args: rest, flags };
}

// main(argv, env) → çıkış kodu
async function main(argv, env) {
  const environment = env || process.env;

  let parsed;
  try {
    parsed = parseArgs(argv || []);
  } catch (e) {
    process.stderr.write('hata: ' + String((e && e.message) || e) + '\n');
    process.stderr.write(help.text() + '\n');
    return 2;
  }

  const flags = parsed.flags;
  const command = String(parsed.command || (flags.help ? 'help' : ''));

  // Renk kararı: NO_COLOR ve --no-color kapatır; boru hattı (isTTY değil)
  // varsayılan olarak düz metin yazar (renkli çıktı dosyaya karışmasın).
  const wantColor = flags['no-color'] === true ? false
    : environment.NO_COLOR ? false
      : flags.color === true ? true
        : !!process.stdout.isTTY;

  // `--json` çıktıda makine okunur olsun; günlük/hata ayrıca stderr'e düşer.
  const ui = createUi({
    color: wantColor,
    autoYes: flags.yes === true,
    json: flags.json === true,
    quiet: flags.quiet === true,
    stream: process.stdout,
    input: process.stdin,
  });

  if (!command || flags.help === true || command === 'help') {
    ui.line(help.text());
    ui.close();
    return 0;
  }

  const handler = commands[command];
  if (!handler) {
    process.stderr.write('hata: bilinmeyen komut: ' + command + '\n');
    process.stderr.write(help.text() + '\n');
    ui.close();
    return 2;
  }

  // Mod bayrağı erken doğrulanır: yanlış modla koşu başlatıp ajanın ortada
  // durmasına izin vermek yerine anında söylenir.
  if (flags.mode && MODES.indexOf(String(flags.mode)) < 0) {
    process.stderr.write('hata: geçersiz mod: ' + flags.mode + ' (geçerli: ' + MODES.join(', ') + ')\n');
    ui.close();
    return 2;
  }

  // İzin profili de erken doğrulanır (B04): bilinmeyen profil sessizce en
  // dar profile düşmez — yazım hatası kullanıcıya söylenir. `--profile`
  // verilmezse profil ekseni KAPALIDIR (mevcut mod davranışı korunur).
  if (flags.profile && PROFILE_IDS.indexOf(String(flags.profile).trim().toLowerCase()) < 0) {
    process.stderr.write('hata: geçersiz izin profili: ' + flags.profile + ' (geçerli: ' + PROFILE_IDS.join(', ') + ')\n');
    ui.close();
    return 2;
  }

  const rt = createRuntime({ ui, verbose: flags.verbose === true });
  let code = 1;
  try {
    code = await handler(rt, ui, flags, parsed.args);
    if (typeof code !== 'number') code = code === false ? 1 : 0;
  } catch (e) {
    const message = String((e && e.message) || e);
    ui.fail(message);
    if (flags.verbose === true && e && e.stack) process.stderr.write(String(e.stack) + '\n');
    code = e && e.usage ? 2 : 1;
  } finally {
    await rt.close();
    ui.close();
  }
  return code;
}

module.exports = { main, parseArgs };
