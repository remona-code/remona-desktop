// shellnote-check — sohbet modunda kabuk sözleşmesinin modele gerçekten
// gittiğini uçtan uca doğrular. Denetlenen yol:
//   renderer/app.js  →  main.js (shell:info)  →  providers/agent.js
//   (shellContract + shellChatNote)  →  renderer/app.js (withShellNote)
//   →  sağlayıcı yolları (gateway/anthropic/responses)
//
// Sohbet notu iki şeyi birlikte söylemek zorunda: makinenin İKİ kabuğu
// (cmd.exe + PowerShell 5.1, bash yok) ve sohbette yerel yürütme olmadığı.
const fs = require('fs');
const path = require('path');

let fails = 0, passes = 0;
function ok(cond, label, extra) {
  if (cond) { passes++; console.log('  ok   ' + label); }
  else { fails++; console.log('  FAIL ' + label + (extra ? '  — ' + extra : '')); }
}

const app = fs.readFileSync('renderer/app.js', 'utf8');
const main = fs.readFileSync('main.js', 'utf8');
const preload = fs.readFileSync('preload.js', 'utf8');
const agent = fs.readFileSync('providers/agent.js', 'utf8');
const gateway = fs.readFileSync('providers/gateway.js', 'utf8');
const anthropic = fs.readFileSync('providers/anthropic.js', 'utf8');
const responses = fs.readFileSync('providers/responses.js', 'utf8');
const apiSrc = fs.readFileSync('shared/remona-api.js', 'utf8');

console.log('renderer → IPC');
// shellInfo köprüsü preload'da LİTERAL yazılmaz: yüzey tanımı
// shared/remona-api.js'te durur ve preload genel döngüyle kurar
// ("YÜZEY TANIMI BURADA DEĞİN" — bkz. preload.js başlığı). Bu denetim eskiden
// literal `shellInfo: () => ipcRenderer.invoke('shell:info')` yazımını arıyordu
// ve ürün doğruyken kırmızıydı. Şimdi GERÇEK sözleşmeyi doğrular: kanal adı ve
// invoke kipi tabloda tanımlı, preload o tabloyu invoke ile geziyor.
ok(/shellInfo:\s*\{\s*channel:\s*['"]shell:info['"]\s*,\s*mode:\s*['"]invoke['"]/.test(apiSrc),
   'shared/remona-api.js shellInfo → shell:info kanalını invoke olarak tanımlar');
ok(/Object\.entries\(methods\)/.test(preload) &&
   /ipcRenderer\.invoke\(spec\.channel/.test(preload),
   'preload yüzeyi bu tablodan genel olarak kuruyor (shellInfo de dahil)');
ok(/ipcMain\.handle\(\s*['"]shell:info['"]/.test(main),
   'main.js shell:info handler kayıtlı');
ok(/ipcMain\.handle\(\s*['"]shell:info['"][\s\S]{0,400}?contract:\s*shellContract\(\)/.test(main),
   'handler sözleşmeyi shellContract()\'ten alıyor');
ok(/require\(\s*['"]\.\/providers\/agent['"]\s*\)/.test(main) &&
     /const\s*\{[^}]*\bshellContract\b[^}]*\bshellChatNote\b[^}]*\}\s*=\s*require\(\s*['"]\.\/providers\/agent['"]\s*\)/.test(main),
   'main.js shellContract + shellChatNote\'u agent.js\'ten içe aktarıyor');
ok(/ipcMain\.handle\(\s*['"]shell:info['"][\s\S]{0,600}?note:\s*shellChatNote\(\)/.test(main),
   'handler sohbet notunu da shellChatNote()\'ten alıyor');
ok(/const\s+os\s*=\s*require\(\s*['"]os['"]\s*\)/.test(main),
   'main.js os modülünü içe aktarıyor (os.release kullanımı için)');

console.log('\nsözleşme tek üreticide');
ok(/function\s+shellContract\s*\(/.test(agent), 'shellContract() agent.js içinde tanımlı');
ok(/module\.exports\s*=\s*\{[\s\S]*?\bshellContract\b[\s\S]*?\}/.test(agent),
   'shellContract() dışa aktarılmış');

console.log('\nsohbet isteğine bağlı');
ok(/async function withShellNote\s*\(/.test(app), 'withShellNote() tanımlı');
ok(/messages:\s*await withShellNote\(chat,\s*history\)/.test(app),
   'sohbet gövdesi withShellNote(chat, history) kullanıyor');
ok(/if\s*\(!chat\s*\|\|\s*chat\.mode\s*===\s*['"]agent['"]\)\s*return\s*['"]['"]/.test(app),
   'ajan modunda sözleşme tekrar eklenmiyor (zaten sistem prompt\'unda var)');
ok(/if\s*\(history\.some\(\(m\)\s*=>\s*m\.role\s*===\s*['"]system['"]\)\)/.test(app),
   'sistem mesajı varsa ikinci kez eklenmiyor');
ok(/return\s*\[\{\s*role:\s*['"]system['"]\s*,\s*content:\s*note\s*\},\s*\.\.\.history\]/.test(app),
   'dizi mutasyonu değil, yeni dizi üretiliyor');
ok(/if\s*\(info\.note\)\s*return\s*info\.note;/.test(app),
   'shellNote ana süreçten gelen TAM notu kullanıyor (metni yerelde kurmaz)');
ok(/catch\(\(\)\s*=>\s*\{\s*shellNotePromise\s*=\s*null;/.test(app),
   'geçici IPC hatasında not kalıcı kaybolmaz (sonraki tur yeniden dener)');

console.log('\nsağlayıcı yolları sözleşmeyi düşürmüyor');
// Gateway artık sohbet gövdesini DOKUNMADAN iletir (arama/roller ayrımı
// sağlayıcıda): eski passthrough bölümü kaldırıldı; sözleşmenin bozulmaması
// için dokunmama sözleşmesi denetlenir.
ok(!/passthrough/.test(gateway) && /Sohbet: gövde DOKUNMADAN iletilir/.test(gateway),
   'gateway.js sohbet gövdesini dokunmadan iletir (sözleşme bozulmaz)');
ok(/role === ['"]system['"] \|\| role === ['"]developer['"]/.test(responses) ||
   /systemParts\.push/.test(anthropic),
   'responses/anthropic sistem mesajını zaten koruyor');
ok(anthropic.includes('systemParts') && /system:\s*system|out\.system/.test(anthropic),
   'anthropic sistem metnini gövdeye koyuyor');

console.log('\nsohbet notu (shellChatNote) içeriği');
// Notun metni gerçekten üretilip incelenir: iki kabuk birlikte bildirilmeli ve
// sohbette yerel yürütme olmadığı söylenmeli.
let contract = '';
let note = '';
try {
  const a = require(path.join(__dirname, '..', 'providers', 'agent.js'));
  contract = a.shellContract();
  note = a.shellChatNote();
  ok(!!contract && !!note, 'shellContract() ve shellChatNote() çalıştırılabiliyor');
} catch (e) { ok(false, 'sözleşme üreticileri çalıştırılabiliyor', String(e.message)); }
if (note) {
  ok(note.includes('cmd.exe') && note.includes('PowerShell 5.1'),
     'iki kabuk birlikte bildirilir (cmd.exe + PowerShell 5.1)');
  ok(/no bash/i.test(note), 'bash/POSIX yasak kuralı notta');
  ok(/NO terminal\/bash tool/i.test(note) && /cannot run shell commands/.test(note),
     'sohbette terminal/kabuk yürütmesi yok kuralı notta');
  ok(/web_search and web_fetch/.test(note),
     'sohbette koşan arama araçları istisna olarak yazılı');
  ok(/cmd\.exe or PowerShell/.test(note), 'komutun hangi kabukta koşacağı söylenir');
  ok(note.includes('Environment: platform'), 'ortam satırı notta');
  ok(note.includes(contract), 'not sözleşmenin tamamını taşır');
}
ok(!/%VAR%/.test(app.slice(app.indexOf('function shellNote'), app.indexOf('function taskNotes'))),
   'renderer sözleşme metnini yerelde üretmiyor (tek üretici)');

console.log('\n' + (fails ? 'FAIL' : 'PASS') + ' (' + passes + '/' + (passes + fails) + ')');
process.exit(fails ? 1 : 0);