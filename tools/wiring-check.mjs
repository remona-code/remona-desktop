#!/usr/bin/env node
// Denetim kayması koruması.
//
// Depoda ~25 adet desktop/tools/*-check.mjs var; bunların bir kısmı
// package.json'daki check:* betiklerine, bir kısmı CI iş adımına bağlıydı ve
// bir kısmı HİÇBİR YERE bağlı değildi (ör. chat-check, integration-check,
// plan-mode-check, reload-check, toolcall-check, vision-check,
// proj-hover-check) — yani sessizce çürüyorlardı. Yeni bir denetim eklendiğinde
// de kimse onu çalıştırmıyordu.
//
// Bu betik iki şeyi doğrular:
//   1. Her *-check.mjs ya package.json'da bir check:* betiğine bağlı, ya da
//      canlı bir CDP/Electron gerektiren "elle" listesinde açıkça işaretli.
//   2. package.json'daki HER check:* betiği gerçekten bir dosyaya işaret eder
//      (yeniden adlandırılmış dosyaya bakan ölü betik olmasın).
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..');
const toolsDir = path.join(desktop, 'tools');
const pkg = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const ciPath = path.join(desktop, '.github', 'workflows', 'ci.yml');
const ci = fs.existsSync(ciPath) ? fs.readFileSync(ciPath, 'utf8') : '';

// Bu betikler canlı bir uygulama (Electron + CDP 9222) ya da gerçek bir
// sağlayıcı hesabı gerektirir; CI'da koşamazlar. Burada AÇIKÇA listelenir,
// böylece "unutuldu" ile "bilerek dışarıda" ayırt edilebilir.
const MANUAL = new Map([
  ['chat-check.mjs', 'çalışan Electron + CDP gerektirir; ayrıca #modalTask yoksa ilk Escape\'te patlıyordu'],
  ['browserlink-check.mjs', 'çalışan Electron + CDP gerektirir (tarayıcı kanalının uçtan uca kanıtı)'],
  ['integration-check.mjs', 'çalışan uygulama + CDP gerektirir (sağlayıcı/model uygulamada ayarlı olmalı)'],
  ['plan-mode-check.mjs', 'çalışan uygulama + CDP gerektirir'],
  ['reload-check.mjs', 'çalışan uygulama + CDP gerektirir'],
  ['toolcall-check.mjs', 'canlı uygulamaya karşı araç akışı enjekte eder (model gerekir)'],
  ['vision-check.mjs', 'gerçek sağlayıcı hesabı + görsel destekli model gerektirir'],
  ['proj-hover-check.mjs', 'çalışan uygulama + fare olayı gerektirir'],
  ['proj-open-check.mjs', 'çalışan uygulama + gerçek fare olayı gerektirir (sol menü proje açma yolu)'],
]);

// package.json'daki check:* betikleri → çalıştırdıkları dosya
const scriptFiles = new Map();
for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
  const m = /(?:tools\/)?([\w-]+-check\.mjs)/.exec(String(cmd || ''));
  if (m) scriptFiles.set(m[1], name);
}

const onDisk = fs
  .readdirSync(toolsDir)
  .filter((f) => f.endsWith('-check.mjs') && !f.startsWith('wiring-check'));

const problems = [];
const wired = [];
const manual = [];

for (const f of onDisk) {
  if (scriptFiles.has(f)) wired.push(f + ' (package.json:' + scriptFiles.get(f) + ')');
  else if (MANUAL.has(f)) manual.push(f + ' — elle: ' + MANUAL.get(f));
  else if (ci.includes(f)) wired.push(f + ' (ci)');
  else problems.push('orphan: tools/' + f + ' hiçbir check:* betiğine veya CI adımına bağlı değil');
}

// Ters yön: betik var, dosya yok.
for (const [file, script] of scriptFiles) {
  if (!fs.existsSync(path.join(toolsDir, file))) {
    problems.push('dead script: package.json "' + script + '" → tools/' + file + ' bulunamadı');
  }
}

// CI adımında adı geçen ama diskte olmayan dosya.
for (const m of ci.matchAll(/node tools\/([\w-]+-check\.mjs)/g)) {
  if (!fs.existsSync(path.join(toolsDir, m[1]))) {
    problems.push('dead ci step: ci.yml tools/' + m[1] + ' dosyasını çalıştırıyor, dosya yok');
  }
}

console.log('— bağlı denetimler (' + wired.length + ') —');
for (const w of wired) console.log('  ' + w);
console.log('— bilerek dışarıda (' + manual.length + ') —');
for (const m of manual) console.log('  ' + m);

if (problems.length) {
  console.log('\nFAIL ' + problems.length + ' sorun:');
  for (const p of problems) console.log('  ✗ ' + p);
  process.exit(1);
}
console.log('\nPASS — tüm denetimler ya bağlı ya da bilerek dışarıda işaretli');
