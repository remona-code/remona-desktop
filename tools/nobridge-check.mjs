// nobridge-check — eski köprü (bridge) izlerinin KOD tabanından tamamen çıktığını
// doğrulayan grep kapısı. Ana süreç, preload ve renderer katmanında eski köprüye
// dair tek satır kalmamalı.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
let failures = 0;
const ok = (name) => { checks++; console.log('  ok  ' + name); };
const bad = (name, detail) => { checks++; failures++; console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); };

// Taranan kod dosyaları (dokümanlar ve tools/ hariç).
const targets = ['main.js', 'preload.js', 'logger.js'];
for (const dir of ['providers', 'renderer']) {
  let names = [];
  try { names = fs.readdirSync(path.join(ROOT, dir)).sort(); } catch { /* dizin yok */ }
  for (const f of names) {
    if (f.endsWith('.js')) targets.push(dir + '/' + f);
    else if (dir === 'renderer' && f === 'index.html') targets.push(dir + '/' + f);
  }
}

// Yasaklı desenler: eski köprü kurulum/bağlantı izleri.
const FORBIDDEN = [
  [/\bisBridge\b/i, 'isBridge alanı'],
  [/\bbridge\b/i, 'bridge kelimesi'],
  [/localhost:3001|127\.0\.0\.1:3001/, 'köprü portu (3001)'],
  [/\bmcp_servers\b/, 'mcp_servers alanı'],
  [/\bcomputer_use\b/, 'computer_use alanı'],
  [/\bAGENT_BROWSER_CONTROL\b/, 'AGENT_BROWSER_CONTROL'],
  [/browser-control\.json/, 'browser-control.json'],
];

const ATTRIBUTION = {};

// Meşru 'bridge' kullanımları: BrowserMCP entegrasyonu (browser/browsermcp-bridge.js)
// kendi protokolünün adını taşır. İstisna yalnız bu bileşik adı kapsar.
const THIRD_PARTY_BRIDGE = {
  'main.js': [/browsermcp[-_]bridge/i],
};

for (const rel of targets) {
  const p = path.join(ROOT, rel);
  let text;
  try {
    text = fs.readFileSync(p, 'utf8');
  } catch (e) {
    bad(rel, 'okunamadı: ' + String((e && e.message) || e));
    continue;
  }
  const exempt = (ATTRIBUTION[rel] || []).concat(THIRD_PARTY_BRIDGE[rel] || []);
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (exempt.some((re) => re.test(t))) return;
    for (const [re, label] of FORBIDDEN) {
      if (re.test(line)) { hits.push((i + 1) + ':' + label); break; }
    }
  });
  if (hits.length) bad(rel, hits.slice(0, 6).join(', '));
  else ok(rel);
}

console.log('');
if (failures) {
  console.log(`${checks - failures}/${checks} geçti — ${failures} dosyada köprü izi var`);
  process.exit(1);
}
console.log(`${checks}/${checks} geçti — köprü izi yok`);
