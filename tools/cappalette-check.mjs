#!/usr/bin/env node
// reMona — yetenek paleti kapısı (check:cappalette).
//
// NEDEN VAR: "+" menüsü artık üç kaynaktan beslenen tek palettir (eklentiler ·
// dosyalar · beceriler) ve seçim sohbetle yaşayan bir ÇİPE dönüşür. Bu kapı
// parçaların birbirinden kopmadığını ölçer:
//
//   (a) SAF MANTIK — renderer/caps.js: normalizasyon, tekrar eleme, aç/kapat
//       ve modele giden not metni (DOM'suz, kopya mantık yok).
//   (b) İŞARETLEME — index.html: palet bölümleri, alt şerit (@ / $), arama,
//       besteci çip şeridi ve caps.js'in app.js'ten ÖNCE yüklenmesi.
//   (c) BAĞLANTI — app.js: skillsList/pluginsList/workspaceFiles
//       çağrıları, süzgecin bölüm gizlemesi, $ tetiği, not enjeksiyonu.
//   (d) DOSYA DİZİNİ — providers/workspace-files.js: kök sınırı, gizli/
//       bağımlılık dizinleri ve hassas dosyalar listelenmez.
//
// Koşu: node tools/cappalette-check.mjs → ihlalde çıkış 1.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const check = (name, pass, extra = '') => (pass ? ok(name, extra) : bad(name, extra));

// ── (a) saf mantık ────────────────────────────────────────────────────────
const capsSrc = read('renderer/caps.js');
const sandbox = { module: { exports: {} }, exports: {}, globalThis: {} };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
try {
  vm.runInContext(capsSrc, sandbox, { filename: 'renderer/caps.js' });
} catch (e) {
  bad('caps.js yüklenemedi', String(e && e.message));
}
const caps = sandbox.module.exports || {};

check('caps.js saf API', typeof caps.normalize === 'function' && typeof caps.toggle === 'function' && typeof caps.note === 'function');

const norm = caps.normalize ? caps.normalize([
  { kind: 'plugin', key: 'github', name: 'GitHub' },
  { kind: 'plugin', key: 'github', name: 'GitHub tekrar' },
  { kind: 'skill', key: 'pdf', name: 'pdf' },
  { kind: 'bozuk', key: 'x' },
]) : [];
check('tekrarlar elenir, geçersiz tür atılır', norm.length === 2 && norm[0].name === 'GitHub');

const t1 = caps.toggle ? caps.toggle([], { kind: 'plugin', key: 'github', name: 'GitHub' }) : { list: [], added: false };
const t2 = caps.toggle ? caps.toggle(t1.list, { kind: 'plugin', key: 'github', name: 'GitHub' }) : { list: [] };
check('toggle ekler', t1.added === true && t1.list.length === 1);
check('toggle aynı yeteneği çıkarır', t2.added === false && t2.list.length === 0);

const over = caps.normalize ? caps.normalize(Array.from({ length: caps.MAX + 4 }, (_, i) => ({ kind: 'skill', key: 's' + i, name: 's' + i }))) : [];
check('üst sınır uygulanır', over.length === caps.MAX);

const note = caps.note ? caps.note([
  { kind: 'plugin', key: 'github', name: 'GitHub', desc: 'GitHub CLI workflows', skills: ['pr', 'issue'] },
  { kind: 'skill', key: 'pdf', name: 'pdf', desc: 'PDF üretimi' },
]) : '';
check('not eklenti + beceri satırlarını taşır', /SEÇİLEN YETENEKLER/.test(note) && /Eklenti «GitHub»/.test(note) && /Beceri «pdf»/.test(note));
check('beceri notu skill aracını işaret eder', /`skill` aracıyla yükle/.test(note));
check('boş liste not üretmez', (caps.note ? caps.note([]) : 'x') === '');

// ── (b) işaretleme ────────────────────────────────────────────────────────
const html = read('renderer/index.html');
const app = read('renderer/app.js');
const css = read('renderer/styles.css');
const icons = read('renderer/icons.js');

for (const id of ['attMenu', 'capPlugList', 'capFileList', 'capSkillList', 'capChatList', 'capStrip']) {
  check(`#${id} var`, new RegExp('id="' + id + '"').test(html));
}
for (const sec of ['add', 'plugins', 'files', 'skills', 'chats', 'tasks']) {
  check(`bölüm: ${sec}`, new RegExp('data-sec="' + sec + '"').test(html));
}
check('alt şerit @ / $', /data-capmode="context"/.test(html) && /data-capmode="plugins"/.test(html) && /data-capmode="skills"/.test(html));
check('tek arama kutusu (eklenti + dosya + beceri + sohbet)',
  /id="attSearch"[^>]*Eklenti, dosya ve sohbet ara/.test(html));
check('caps.js app.js\'ten önce yüklenir',
  html.indexOf('src="caps.js"') > 0 && html.indexOf('src="caps.js"') < html.indexOf('src="app.js"'));
check('besteci çip şeridi aria grubu', /id="capStrip"[^>]*role="group"[^>]*aria-label="Seçilen yetenekler"/.test(html));

// ── (c) bağlantı ──────────────────────────────────────────────────────────
check('beceri kaynağı skillsList', /callCapApi\('skillsList'/.test(app));
check('çalışma alanı eklentileri pluginsList', /callCapApi\('pluginsList'/.test(app));
check('dosya kaynağı workspaceFiles', /callCapApi\('workspaceFiles'/.test(app));
check('süzgeç boş bölüm başlığını gizler', /sec\.hidden = n === 0/.test(app));
check('arama ipuçlarını gizler (is-search)', /classList\.toggle\('is-search'/.test(app));
check('$ beceri görünümünü açar', /e\.key === ["']\$["'] \? 'skills' : 'all'/.test(app));
check('yeteneği seçince çip çizilir', /function renderCapStrip\(/.test(app) && /chat\.caps|v\.caps/.test(app));
check('ajan notuna yetenek girer', /const capNote = capNoteFor\(chat\)/.test(app));
check('sohbet sistem notuna yetenek girer', /shellNote\(chat\), capNoteFor\(chat\)/.test(app));
check('dosya satırı besteciye @yol yazar', /insertAtCursor\('@' \+ rel \+ ' '\)/.test(app));
// Seçim sonrası palet KAPANIR ve odak besteciye döner: palet açık kalsaydı
// yazılan mesaj arama kutusuna gider, gönderim hiç başlamazdı (kullanıcı
// bildirimi: "+ ile beceri seçtim, mesaj gitmiyor").
check('yetenek seçimi paleti kapatır, odak besteciye döner',
  /toggleCap\(cap\);[\s\S]{0,1400}closeAddMenu\(\);[\s\S]{0,120}focusComposer\(\);/.test(app));
// Taslakta seçilen çipler ve hedef, sohbet ilk mesajla doğarken TAŞINIR.
// Taşınmazsa seçim gönderim anında sessizce kayboluyordu (beceri modele
// hiç ulaşmıyordu); regresyon kapısı doğrudan materializeDraft gövdesine bakar.
const matBody = (() => {
  const i = app.indexOf('function materializeDraft');
  if (i < 0) return '';
  const end = app.indexOf('\n  }', i);
  return app.slice(i, end < 0 ? i + 2000 : end);
})();
check('taslak çipleri ve hedef sohbete taşınır',
  /caps\.length \? \{ caps \}/.test(matBody) && /\{ goal: d\.goal \}/.test(matBody));
check('IPC: workspace:files', /workspace:files/.test(read('main.js')) && /workspaceFiles/.test(read('preload.js')));

// ── stiller ve simgeler ───────────────────────────────────────────────────
for (const sel of ['.cap-row', '.cap-logo', '.cap-name', '.cap-desc', '.cap-foot', '.cap-mode', '.cap-strip', '.cap-chip']) {
  check(`stil ${sel}`, css.includes(sel + ' {') || css.includes(sel + ' '));
}
check('menü besteci genişliğinde', /\.att-menu \{[^}]*width: min\(660px/.test(css));
check('satır yüksekliği 34px (ZCode h-8)', /\.cap-row \{[^}]*height: 34px/.test(css));
for (const ic of ['plugin', 'github', 'gitlab', 'cloud', 'cube', 'notebook', 'gamepad']) {
  check(`ikon: ${ic}`, new RegExp('\\b' + ic + ": '").test(icons));
}

// ── (d) dosya dizini ──────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-caps-'));
try {
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'node_modules', 'x'), { recursive: true });
  fs.mkdirSync(path.join(tmp, '.git'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'src', 'app.js'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(tmp, 'README.md'), '# demo\n');
  fs.writeFileSync(path.join(tmp, '.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(tmp, 'node_modules', 'x', 'index.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(tmp, '.git', 'config'), '[core]\n');

  const wf = require(path.join(root, 'providers', 'workspace-files.js'));
  const r = wf.listWorkspaceFiles(tmp);
  check('dizin listesi ok', r.ok === true);
  check('dosyalar bağıl ve sıralı', Array.isArray(r.files) && r.files.includes('README.md') && r.files.includes('src/app.js'));
  check('node_modules / .git taranmaz', !r.files.some((f) => f.startsWith('node_modules/') || f.startsWith('.git/')));
  check('hassas dosya listelenmez', !r.files.some((f) => /(^|\/)\.env$/.test(f)));
  const outside = wf.listWorkspaceFiles('relative/path');
  check('bağıl kök reddedilir', outside.ok === false);
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// ── rapor ─────────────────────────────────────────────────────────────────
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} geçti`);
process.exit(passed === results.length ? 0 : 1);
