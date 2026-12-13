#!/usr/bin/env node
// reMona — gömülü tarayıcıyı ajanın (bash) sürmesi için komut satırı.
//
// Masaüstü uygulaması çalışırken 127.0.0.1'de küçük bir kontrol ucu açar ve
// adresini/token'ını browser-control.json'a yazar; bu araç onu okuyup komutu
// iletir. Token sistem istemine/görev metnine girmez.
//
// Kullanım:
//   node browser-cli.mjs state                      sayfa + ref'li öğeler
//   node browser-cli.mjs text                       görünür metin
//   node browser-cli.mjs goto http://localhost:3000
//   node browser-cli.mjs goto http://localhost:3000 --new-tab
//   node browser-cli.mjs click e3                   (ref ile)
//   node browser-cli.mjs click "css:#submit"        (ham CSS ile)
//   node browser-cli.mjs type e1 "merhaba" --enter
//   node browser-cli.mjs press Enter
//   node browser-cli.mjs scroll 800
//   node browser-cli.mjs eval "document.title"
//   node browser-cli.mjs wait 1000
//   node browser-cli.mjs waitfor "#app" 5000
//   node browser-cli.mjs console
//   node browser-cli.mjs shot [ad]
//   node browser-cli.mjs tabs                       sekmeleri listele
//   node browser-cli.mjs tabopen http://localhost:3000 [--background]
//   node browser-cli.mjs tabselect 2                (sıra ya da t2)
//   node browser-cli.mjs tabclose t3
//   node browser-cli.mjs back | forward | reload | stop
//   node browser-cli.mjs device 1440x900            (serbest ölçü — CSS px)
//   node browser-cli.mjs device wide1440            (masaüstü yatay)
//   node browser-cli.mjs device iphone12            (telefon/tablet ön ayarları)
//   node browser-cli.mjs device off                 (panelin tamamı)
//   node browser-cli.mjs panel [--close]            paneli aç/kapat
//   node browser-cli.mjs help
//
// Hedef sekme: `--tab=t2` (ya da sıra: `--tab=2`) bayrağı tüm sayfa
// komutlarında geçerlidir; verilmezse aktif sekme kullanılır.
//
// Hedef sohbet: `--chat=<sohbet>` bayrağı komutu o sohbetin tarayıcı
// sandbox'ına yönlendirir (her sohbetin ayrı sekmeleri + ayrı kalıcı profili
// vardır); verilmezse görünen sohbet kullanılır.
//
// Tüm komutlar JSON basar; `state`, `text` ve `tabs` insan/LLM dostu özet
// basar (tam JSON için --json ekleyin).
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--') && !a.includes('=')));
const opt = {};
const args = [];
for (const a of argv) {
  if (a.startsWith('--')) {
    const eq = a.indexOf('=');
    if (eq > 2) opt[a.slice(2, eq)] = a.slice(eq + 1);
  } else {
    args.push(a);
  }
}
const cmd = (args.shift() || 'help').toLowerCase();

function configCandidates() {
  const list = [];
  if (process.env.REMONA_BROWSER_CTL) list.push(process.env.REMONA_BROWSER_CTL);
  const appdata = process.env.APPDATA || '';
  if (appdata) {
    list.push(path.join(appdata, 'reMona', 'browser-control.json'));
    list.push(path.join(appdata, 'remona-desktop', 'browser-control.json'));
  }
  list.push(path.join(os.homedir(), '.remona-desktop', 'browser-control.json'));
  list.push(path.join(os.homedir(), 'AppData', 'Roaming', 'reMona', 'browser-control.json'));
  return list;
}

function loadConfig() {
  const tried = [];
  for (const file of configCandidates()) {
    if (!file) continue;
    tried.push(file);
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && j.url && j.token) return { ...j, file };
    } catch { /* sıradaki aday */ }
  }
  fail(
    'tarayıcı kontrol ucu bulunamadı — masaüstü uygulaması (reMona) çalışıyor mu?\n' +
    'denenen dosyalar:\n  ' + tried.join('\n  ')
  );
}

function fail(msg, extra) {
  console.log(JSON.stringify({ ok: false, error: msg, ...(extra || {}) }, null, 2));
  process.exit(1);
}

const ROUTES = {
  state: ['GET', '/state'],
  text: ['GET', '/text'],
  console: ['GET', '/console'],
  tabs: ['GET', '/tabs'],
  shot: ['POST', '/shot'],
  screenshot: ['POST', '/shot'],
  goto: ['POST', '/goto'],
  open: ['POST', '/goto'],
  back: ['POST', '/back'],
  forward: ['POST', '/forward'],
  reload: ['POST', '/reload'],
  stop: ['POST', '/stop'],
  click: ['POST', '/click'],
  type: ['POST', '/type'],
  fill: ['POST', '/type'],
  press: ['POST', '/press'],
  key: ['POST', '/press'],
  scroll: ['POST', '/scroll'],
  eval: ['POST', '/eval'],
  js: ['POST', '/eval'],
  wait: ['POST', '/wait'],
  sleep: ['POST', '/wait'],
  waitfor: ['POST', '/waitfor'],
  tabopen: ['POST', '/tab_open'],
  newtab: ['POST', '/tab_open'],
  'new-tab': ['POST', '/tab_open'],
  tabselect: ['POST', '/tab_select'],
  'tab-select': ['POST', '/tab_select'],
  tab: ['POST', '/tab_select'],
  tabclose: ['POST', '/tab_close'],
  'tab-close': ['POST', '/tab_close'],
  device: ['POST', '/device'],
  mobile: ['POST', '/device'],
  snapshot: ['GET', '/snapshot'],
  aria: ['GET', '/snapshot'],
  hover: ['POST', '/hover'],
  drag: ['POST', '/drag'],
  select: ['POST', '/select_option'],
  select_option: ['POST', '/select_option'],
  panel: ['POST', '/panel'],
  help: ['GET', '/'],
};

async function main() {
  if (!ROUTES[cmd]) fail('bilinmeyen komut: ' + cmd + ' (help için: node browser-cli.mjs help)');

  const [method, route] = ROUTES[cmd];
  const body = {};
  // Hedef sekme: tüm sayfa komutlarında geçerli.
  if (opt.tab !== undefined) body.tab = opt.tab;
  // Hedef sohbet (tarayıcı kapsamı): boşsa görünen sohbet.
  if (opt.chat !== undefined) body.chat = opt.chat;

  switch (cmd) {
    case 'goto': case 'open':
      body.url = args[0] || '';
      if (!body.url) fail('kullanım: goto <url> [--new-tab] [--tab=t2]');
      if (flags.has('--new-tab') || flags.has('--newtab')) body.newTab = true;
      break;
    case 'click': {
      const t = args[0] || '';
      if (!t) fail('kullanım: click <ref|css:seçici>');
      if (/^e\d+$/.test(t)) body.ref = t;
      else if (t.startsWith('css:')) body.selector = t.slice(4);
      else body.selector = t;
      break;
    }
    case 'type': case 'fill': {
      const t = args[0] || '';
      if (!t) fail('kullanım: type <ref|css:seçici> "metin" [--enter]');
      if (/^e\d+$/.test(t)) body.ref = t;
      else if (t.startsWith('css:')) body.selector = t.slice(4);
      else body.selector = t;
      body.text = args.slice(1).join(' ');
      if (flags.has('--enter') || flags.has('--submit')) body.submit = true;
      break;
    }
    case 'press': case 'key':
      body.key = args[0] || '';
      if (!body.key) fail('kullanım: press <Enter|Tab|Escape|Control+A|a …>');
      break;
    case 'scroll':
      body.dy = args[0] === undefined ? 600 : Number(args[0]);
      break;
    case 'eval': case 'js':
      body.js = args.join(' ');
      if (!body.js) fail('kullanım: eval "<javascript>"');
      break;
    case 'wait': case 'sleep':
      body.ms = args[0] === undefined ? 500 : Number(args[0]);
      break;
    case 'waitfor':
      body.selector = args[0] || '';
      if (args[1] !== undefined) body.timeoutMs = Number(args[1]);
      if (!body.selector) fail('kullanım: waitfor "<seçici>" [ms]');
      break;
    case 'shot': case 'screenshot':
      if (args[0]) body.name = args[0];
      break;
    case 'tabopen': case 'newtab': case 'new-tab':
      if (args[0]) body.url = args[0];
      if (flags.has('--background') || flags.has('--bg')) body.active = false;
      break;
    case 'tabselect': case 'tab-select': case 'tab':
      body.tab = args[0] || opt.tab || '';
      if (!body.tab) fail('kullanım: tabselect <t2|2>');
      break;
    case 'tabclose': case 'tab-close':
      body.tab = args[0] || opt.tab || '';
      if (!body.tab) fail('kullanım: tabclose <t2|2>');
      break;
    case 'device': case 'mobile': {
      const preset = args[0] || opt.device || '';
      if (preset) body.device = preset;
      if (opt.width) body.width = Number(opt.width);
      if (opt.height) body.height = Number(opt.height);
      if (opt.ua) body.ua = opt.ua;
      if (flags.has('--on')) body.on = true;
      if (flags.has('--off')) body.on = false;
      if (flags.has('--no-reload')) body.reload = false;
      break;
    }
    case 'panel':
      if (flags.has('--close')) body.open = false;
      else if (flags.has('--open')) body.open = true;
      break;
    default:
      break;
  }

  const cfg = loadConfig();
  const query = method === 'GET' && Object.keys(body).length ? '?' + new URLSearchParams(body).toString() : '';
  const target = cfg.url.replace(/\/+$/, '') + route + query;
  const timeoutMs = Math.max(5000, Number(process.env.ZAI_BROWSER_TIMEOUT_MS || 45000));

  let res;
  try {
    res = await fetch(target, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + cfg.token,
      },
      body: method === 'POST' ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    fail('kontrol ucuna ulaşılamadı (' + target + '): ' + String((e && e.message) || e));
  }

  let j = null;
  const text = await res.text();
  try { j = JSON.parse(text); } catch { j = { ok: res.ok, raw: text.slice(0, 2000) }; }

  if (!res.ok || (j && j.ok === false)) {
    fail((j && j.error) || ('HTTP ' + res.status), j && j.help ? { help: j.help } : undefined);
  }

  const tabCmd = ['tabs', 'tabopen', 'newtab', 'new-tab', 'tabselect', 'tab-select', 'tab', 'tabclose', 'tab-close', 'goto', 'open'].includes(cmd);
  if (flags.has('--json')) {
    console.log(JSON.stringify(j, null, 2));
  } else if (j && j.tabs && tabCmd) {
    if (j.tab) console.log(`Sekme: ${j.tab}${j.active === false ? '' : ' (aktif)'} — ${j.title || ''} ${j.url || ''}`.trim());
    console.log(formatTabs(j.tabs));
  } else if (cmd === 'state' && j && j.elements) {
    console.log(formatState(j));
  } else if (cmd === 'text' && j && j.text !== undefined) {
    console.log(`URL: ${j.url}\nBaşlık: ${j.title}\n\n${j.text}`);
  } else if (cmd === 'console' && j && j.messages) {
    console.log((j.tab ? `Sekme: ${j.tab}\n` : '') + (j.messages.map((m) => `[${m.level}] ${m.text}`).join('\n') || '(konsol boş)'));
  } else {
    console.log(JSON.stringify(j));
  }
}

// formatTabs: sekme listesi özeti (aktif olan * ile işaretli).
function formatTabs(tabs) {
  const lines = [`Sekmeler (${tabs.length}):`];
  for (const t of tabs) {
    lines.push(`  ${t.active ? '*' : ' '} ${String(t.id).padEnd(4)} ${String(t.index + '.').padEnd(4)}`
      + `${t.loading ? '…' : ' '} ${String(t.title || '').slice(0, 40).padEnd(41)} ${t.url || ''}`);
  }
  return lines.join('\n');
}

// formatState: modele/dar terminale uygun kompakt özet.
function formatState(s) {
  const v = s.viewport || {};
  const lines = [];
  if (s.tab) lines.push(`Sekme: ${s.tab} · ${s.index}/${s.count}${s.active ? ' · aktif' : ''}${s.device && s.device !== 'desktop' ? ' · görünüm: ' + s.device : ''}`);
  lines.push(`URL: ${s.url}`);
  lines.push(`Başlık: ${s.title || '(yok)'} · ${s.readyState || ''}`);
  lines.push(`Görünüm: ${v.w}x${v.h} · kaydırma ${v.scrollY || 0}/${v.docH || 0}`);
  if (s.tabs && s.tabs.length > 1) lines.push(formatTabs(s.tabs));
  lines.push('');
  lines.push(`Etkileşimli öğeler (${(s.elements || []).length}) — ref ile tıkla/yaz:`);
  for (const e of s.elements || []) {
    const bits = [e.tag + (e.type ? `[${e.type}]` : '')];
    if (e.checked !== undefined) bits.push(e.checked ? '(işaretli)' : '(boş)');
    if (e.disabled) bits.push('(devre dışı)');
    const label = (e.label || '').replace(/\s+/g, ' ').slice(0, 70);
    lines.push(`  ${e.ref.padEnd(4)} ${bits.join(' ').padEnd(22)} ${label}`);
  }
  lines.push('');
  lines.push('Metin (kısaltıldı):');
  lines.push(String(s.text || '').split('\n').slice(0, 60).join('\n'));
  return lines.join('\n');
}

await main();
