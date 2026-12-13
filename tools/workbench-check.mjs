#!/usr/bin/env node
// workbench-check — D4a "Çalışma" tezgâhı kapısı (Electron GEREKTİRMEZ).
//
// Neyi ölçer:
//   A) AĞAÇ GÜVENLİĞİ (providers/workspace-tree.js) — geçici fixture ile:
//      · mutlak / '..' / NUL / sürücü-göreli yol reddi,
//      · kök içinde kalma (sembolik bağ / junction üzerinden kaçış reddi),
//      · sembolik bağ İZLENMEZ (kayıt 'link', hedef okunmaz),
//      · node_modules/.git varsayılan gizli + showHidden,
//      · derinlik 1–4 (istek 9 → 4'e kırpılır), dizin başına 500, toplam 4000,
//      · git renk etiketinin porcelain metninden/yapısal listeden SAF türetimi,
//      · her hata yolunda aynı zarf: {ok:false, entries:[], truncated:false, warnings} —
//        istisna fırlatmaz (ana süreç fail-open kalır).
//   B) IPC KABLO BÜTÜNLÜĞÜ — main.js `tree:list` handler ↔ shared/remona-api.js
//      `treeList` ↔ ÜRETİLEN preload.js ↔ index.html script sırası ↔
//      sidedock.js 'workbench' kaydı ↔ tree.js yüzeyi. Üretim bayatsa düşer.
//   C) DEĞİŞİKLİK LİSTESİ SAF TÜRETİMİ (renderer/tree.js `__test.deriveChanges`):
//      sahne/çalışma ayrımı, +N/−M birleştirme, izlenmeyen, ikili dosya,
//      depo-değil/hata durumları, dallanma satırı, çizim düzleştirmesi.
//   D) DUYARLILIK ENJEKSİYONU — yol güvenliği bozulmuş GEÇİCİ KOPYADA aynı
//      güvenlik paketi koşulur; en az bir kaçış testi DÜŞMELİDİR. Kapı
//      "temiz N/N · bozulmuş M/N" satırını basar (repo duyarlılık deseni).
//
// Kullanım: node tools/workbench-check.mjs   (çıkış: PASS/FAIL)
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(appDir, ...parts), 'utf8');

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra: String(extra || '') });

const TMP = mkdtemp('remona-workbench-');
const WS = path.join(TMP, 'ws');
const OUT = path.join(TMP, 'outside');

// ── fixture ─────────────────────────────────────────────────────────────────
// Gerçek çalışma alanı DEĞİL: güvenlik sınırlarını sınamak için bilinçli
// olarak "kötü" bir ağaç kurulur (gizli dizinler, bağ, tavanlar).
fs.mkdirSync(path.join(WS, 'src', 'nested'), { recursive: true });
fs.mkdirSync(path.join(WS, '.git', 'objects'), { recursive: true });
fs.mkdirSync(path.join(WS, 'node_modules', 'pkg'), { recursive: true });
fs.writeFileSync(path.join(WS, 'a.txt'), 'merhaba\ndünya\n', 'utf8');
fs.writeFileSync(path.join(WS, 'src', 'b.js'), 'const b = 1;\n', 'utf8');
fs.writeFileSync(path.join(WS, 'src', 'nested', 'c.md'), '# başlık\n', 'utf8');
fs.mkdirSync(path.join(OUT, 'sub'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'secret.txt'), 'GİZLİ-VERİ', 'utf8');
fs.writeFileSync(path.join(OUT, 'sub', 'x.txt'), 'x', 'utf8');

// Derinlik zinciri: d1/d2/d3/d4/d5/d6 (depth 4 → d5'e kadar listelenmeli, d6 değil)
{
  let dir = WS;
  for (let i = 1; i <= 6; i++) {
    dir = path.join(dir, 'd' + i);
    fs.mkdirSync(dir);
  }
}

// Dizin başına 500 tavanı: 505 girişli tek dizin.
const BIG = path.join(WS, 'big');
fs.mkdirSync(BIG);
for (let i = 0; i < 505; i++) fs.writeFileSync(path.join(BIG, 'f' + String(i).padStart(3, '0') + '.txt'), 'x');

// Toplam 4000 tavanı: 8 dizin × 499 dosya (+ kök girişleri) → tavan aşılır.
for (let d = 0; d < 8; d++) {
  const sub = path.join(WS, 't' + d);
  fs.mkdirSync(sub);
  for (let i = 0; i < 499; i++) fs.writeFileSync(path.join(sub, 'n' + i + '.txt'), 'y');
}

// Sembolik bağ: Windows'ta junction yönetici izni GEREKTİRMEZ. Kurulamazsa
// (nadir dosya sistemi) bağ testleri "atlandı" diye dürüstçe işaretlenir;
// duyarlılık enjeksiyonu '..' kaçışı üzerinden yine çalışır.
const LINK = path.join(WS, 'link');
let linkOk = false;
try { fs.symlinkSync(OUT, LINK, 'junction'); linkOk = true; } catch { linkOk = false; }

// ── A) ağaç güvenliği paketi (temiz + bozuk kopya AYNI paketi koşar) ────────
function safetySuite(mod) {
  const out = [];
  const t = (name, cond, extra) => out.push({ name, pass: !!cond, extra: String(extra || '') });
  const L = mod.listTree;
  const MAXT = mod.MAX_TOTAL;

  const root = L(WS, '', {});
  t('ağaç: kök listelenir', root.ok === true, JSON.stringify(root).slice(0, 120));
  t('ağaç: zarf alanları tam',
    root.ok === true && typeof root.path === 'string' && Array.isArray(root.entries)
    && typeof root.truncated === 'boolean' && Array.isArray(root.warnings));
  const e0 = root.ok === true && root.entries[0];
  t('ağaç: giriş alanları (name/path/type/size/mtime/git)',
    !!e0 && ['name', 'path', 'type', 'size', 'mtime', 'git'].every((k) => k in e0));
  const dirsFirst = (root.entries || []).every((e, i, arr) => {
    if (e.type !== 'dir') return true;
    const firstFile = arr.findIndex((x) => x.type !== 'dir');
    return firstFile < 0 || i < firstFile;
  });
  t('ağaç: dizinler önce sıralanır', dirsFirst);

  const names = (root.entries || []).map((e) => e.name);
  t('ağaç: .git varsayılan gizli', !names.includes('.git'), names.join(','));
  t('ağaç: node_modules varsayılan gizli', !names.includes('node_modules'), names.join(','));
  const shown = L(WS, '', { showHidden: true });
  const shownNames = (shown.entries || []).map((e) => e.name);
  t('ağaç: showHidden gizli dizinleri açar', shown.ok === true && shownNames.includes('.git') && shownNames.includes('node_modules'));

  const esc1 = L(WS, '..');
  t("ağaç: '..' reddedilir", esc1.ok === false && esc1.error === 'outside', JSON.stringify(esc1.error));
  const esc2 = L(WS, 'src/../../x');
  t("ağaç: 'src/../../x' reddedilir", esc2.ok === false && esc2.error === 'outside', JSON.stringify(esc2.error));
  const esc3 = L(WS, OUT);
  t('ağaç: mutlak yol reddedilir', esc3.ok === false && esc3.error === 'abs', JSON.stringify(esc3.error));
  const esc4 = L(WS, 'C:secret');
  t('ağaç: sürücü-göreli yol reddedilir', esc4.ok === false && esc4.error === 'abs', JSON.stringify(esc4.error));
  const esc5 = L(WS, 'a\0b');
  t('ağaç: NUL reddedilir', esc5.ok === false && esc5.error === 'nul', JSON.stringify(esc5.error));
  t('ağaç: hata zarfı güvenli biçimde döner',
    esc1.ok === false && Array.isArray(esc1.entries) && esc1.entries.length === 0
    && esc1.truncated === false && Array.isArray(esc1.warnings));
  t('ağaç: kaçış denemesinde dış dosya SIZMAZ', !JSON.stringify(esc1) .includes('secret.txt') && !JSON.stringify(esc3).includes('secret.txt'));

  t('ağaç: boş çalışma alanı reddedilir', L('', '', {}).error === 'nows');
  t('ağaç: göreli çalışma alanı reddedilir', L('ws', '', {}).error === 'badws');
  t('ağaç: olmayan çalışma alanı', L(path.join(TMP, 'yok'), '', {}).error === 'nows');
  t('ağaç: olmayan dizin', L(WS, 'yok/boyle', {}).error === 'notfound');
  t('ağaç: dosya yolu dizin değil', L(WS, 'a.txt', {}).error === 'notdir');

  const sub = L(WS, 'src', {});
  const subNames = (sub.entries || []).map((e) => e.name);
  t('ağaç: alt dizin listelenir', sub.ok === true && subNames.includes('b.js') && subNames.includes('nested'));
  t('ağaç: giriş yolu köke GÖRELİ ve / ayraçlı', (sub.entries || []).every((e) => e.path === 'src/' + e.name));

  if (linkOk) {
    const linkEntry = (root.entries || []).find((e) => e.name === 'link');
    t('ağaç: sembolik bağ kaydı listelenir', !!linkEntry && linkEntry.type === 'link', JSON.stringify(linkEntry && linkEntry.type));
    t('ağaç: sembolik bağ İZLENMEZ (kayıt link)', !!(linkEntry && linkEntry.type === 'link'));
    const throughLink = L(WS, 'link/sub');
    t('ağaç: bağ üzerinden kök dışına çıkılamaz', throughLink.ok === false && (throughLink.error === 'outside' || throughLink.error === 'symlink'), JSON.stringify(throughLink.error));
    t('ağaç: bağ hedefinin içeriği sızmaz', !JSON.stringify(throughLink).includes('x.txt'));
  } else {
    t('ağaç: sembolik bağ testi atlandı (junction kurulamadı)', true, 'ortam kısıtı');
  }

  // insideRoot saf kontrolü (ortamdan bağımsız matematik)
  t('ağaç: insideRoot kökü kapsar', mod.insideRoot(WS, WS) === true);
  t('ağaç: insideRoot üst dizini reddeder', mod.insideRoot(WS, path.join(WS, '..')) === false);
  t('ağaç: insideRoot benzer öneki reddeder', mod.insideRoot(path.join(WS, 'src'), path.join(WS, 'src2')) === false);

  // Git renk etiketi (SAF)
  const gitFiles = [
    { path: 'a.txt', index: ' ', worktree: 'M' },
    { path: 'src/b.js', index: 'A', worktree: ' ' },
    { path: 'src/nested/c.md', index: '?', worktree: '?' },
    { path: 'silinen.txt', index: 'D', worktree: ' ' },
  ];
  const g = L(WS, '', { git: gitFiles });
  const byName = new Map((g.entries || []).map((e) => [e.name, e]));
  t('ağaç: git etiketi dosyada (M)', !!(byName.get('a.txt') && byName.get('a.txt').git === 'M'), byName.get('a.txt') && byName.get('a.txt').git);
  t('ağaç: git etiketi dizine yayılır (A)', !!(byName.get('src') && byName.get('src').git === 'A'), byName.get('src') && byName.get('src').git);
  const nested = L(WS, 'src/nested', { git: gitFiles });
  t('ağaç: alt dizinde de git etiketi (??)', (nested.entries || []).some((e) => e.name === 'c.md' && e.git === '??'));
  t('ağaç: değişmeyen dizinde etiket YOK', byName.get('big') && byName.get('big').git === '', byName.get('big') && byName.get('big').git);
  const parsed = mod.parsePorcelain('## main\0 M a.txt\0?? yeni.md\0R  hedef.txt\0kaynak.txt\0');
  t('git: porcelain ayrıştırma (M/??/R)', parsed.length === 3 && parsed[0].code === 'M' && parsed[1].code === '??' && parsed[2].code === 'R' && parsed[2].orig === 'kaynak.txt', JSON.stringify(parsed.map((p) => p.code)));
  t('git: porcelain başlığı yok sayılır', parsed.every((p) => !String(p.path).startsWith('##')));
  const gm = mod.gitMapFrom(parsed);
  t('git: yol eşlemesi + etiket', gm.get('a.txt') && gm.get('a.txt').label === 'değişti' && gm.get('yeni.md').untracked === true);
  t('git: bozuk girdi çökertmez', mod.parsePorcelain('').length === 0 && mod.gitMapFrom(null).size === 0);

  // Derinlik / tavanlar
  const depth2 = L(WS, 'd1', { depth: 2 });
  const d2paths = (depth2.entries || []).map((e) => e.path);
  t('ağaç: depth 2 iki seviye listeler', d2paths.includes('d1/d2') && d2paths.includes('d1/d2/d3'), d2paths.slice(0, 4).join(','));
  t('ağaç: depth 2 sınırı aşmaz', !d2paths.includes('d1/d2/d3/d4'));
  const depth9 = L(WS, 'd1', { depth: 9 });
  const d9paths = (depth9.entries || []).map((e) => e.path);
  t('ağaç: depth 4 tavanı (istek 9 → 4)', depth9.depth === 4 && d9paths.includes('d1/d2/d3/d4/d5') && !d9paths.includes('d1/d2/d3/d4/d5/d6'), d9paths.join(','));
  const big = L(WS, 'big', {});
  t('ağaç: dizin başına 500 tavanı', big.ok === true && big.entries.length === 500, big.entries && big.entries.length);
  t('ağaç: dizin başına tavan truncated işaretler', big.truncated === true && big.warnings.length > 0);
  const total = L(WS, '', { depth: 2 });
  t('ağaç: toplam 4000 tavanı', total.entries.length === MAXT, total.entries && total.entries.length);
  t('ağaç: toplam tavan truncated işaretler', total.truncated === true);
  return out;
}

const cleanSuite = safetySuite(require(path.join(appDir, 'providers', 'workspace-tree.js')));
for (const r of cleanSuite) check('GÜVENLİK ' + r.name, r.pass, r.extra);

// ── B) IPC kablo bütünlüğü ─────────────────────────────────────────────────
const apiMod = require(path.join(appDir, 'shared', 'remona-api.js'));
const mainSrc = read('main.js');
const preloadSrc = read('preload.js');
const htmlSrc = read('renderer', 'index.html');
const sdSrc = read('renderer/sidedock.js');
const treeSrc = read('renderer/tree.js');
const cssSrc = read('renderer/styles.css');
const pkg = JSON.parse(read('package.json'));

check('IPC: remona-api treeList kanalı', !!(apiMod.methods.treeList
  && apiMod.methods.treeList.channel === 'tree:list'
  && apiMod.methods.treeList.mode === 'invoke'), JSON.stringify(apiMod.methods.treeList));
const preloadFresh = spawnSync(process.execPath, [path.join(appDir, 'tools', 'build-preload.mjs'), '--check'], {
  cwd: appDir, encoding: 'utf8', timeout: 30000,
});
check('IPC: preload.js üretimi GÜNCEL (bayat değil)', preloadFresh.status === 0,
  `${String(preloadFresh.stdout || '').trim()} ${String(preloadFresh.stderr || '').trim()}`.trim().slice(0, 160));
check('IPC: üretilen preload tree:list kanalını taşır', preloadSrc.includes('"tree:list"') && preloadSrc.includes('"treeList"'));
check('IPC: main.js tree:list handler kayıtlı', /ipcMain\.handle\(\s*'tree:list'/.test(mainSrc));
const treeBlock = (() => {
  const s = mainSrc.search(/ipcMain\.handle\(\s*'tree:list'/);
  if (s < 0) return '';
  const rest = mainSrc.slice(s);
  const e = rest.search(/ipcMain\.handle\(\s*'plugins:list'/);
  return e < 0 ? rest : rest.slice(0, e);
})();
check('IPC: main.js workspace-tree modülüne yönlendirir', /require\('\.\/providers\/workspace-tree'\)/.test(treeBlock));
check('IPC: main.js git renk verisini MEVCUT git.status\'tan alır', /git\.status\(ws\)/.test(treeBlock));
check('IPC: main.js ağaç renk verisini önbelleğe alır', /TREE_GIT_TTL_MS/.test(treeBlock) && /treeGitCache/.test(treeBlock));
check('IPC: main.js FAIL-OPEN (istisna renderer\'a sızmaz)',
  /catch\s*\(e\)/.test(treeBlock) && /ok:\s*false/.test(treeBlock) && /entries:\s*\[\]/.test(treeBlock));
check('IPC: tree.js yalnız tanımlı remona yöntemlerini çağırır',
  ['treeList', 'gitStatus', 'gitStats'].every((n) => apiMod.methods[n])
  && !/api\.(?!treeList|gitStatus|gitStats)\w+\(/.test(treeSrc));
check('IPC: main.js git:status + git:stats uçları yerinde',
  /ipcMain\.handle\(\s*'git:status'/.test(mainSrc) && /ipcMain\.handle\(\s*'git:stats'/.test(mainSrc));

// index.html: pane işaretlemesi + script sırası
const wbIds = ['workbenchPane', 'wbTabFiles', 'wbTabChanges', 'wbTabTasks', 'wbTree', 'wbRoot', 'wbFiles', 'wbChanges', 'wbTasks', 'wbChangesBody', 'wbTasksBody', 'wbInfo', 'wbRefresh', 'wbClose', 'wbHidden'];
for (const id of wbIds) check('HTML: #' + id + ' işaretlemesi var', htmlSrc.includes('id="' + id + '"'));
check('HTML: "Çalışma" boş-durum kartı', /data-sp-open="workbench"/.test(htmlSrc));
check('HTML: sekme menüsünde "Çalışma"', /<b>Çalışma sekmesi<\/b>/.test(htmlSrc));
const iSide = htmlSrc.indexOf('src="sidedock.js"');
const iTree = htmlSrc.indexOf('src="tree.js"');
const iApp = htmlSrc.search(/src="app\.js"/);
check('HTML: tree.js sidedock.js\'tan SONRA yüklenir', iSide >= 0 && iTree > iSide, `sidedock@${iSide} tree@${iTree}`);
check('HTML: tree.js app.js\'ten ÖNCE yüklenir', iTree > 0 && iApp > iTree, `tree@${iTree} app@${iApp}`);

// sidedock.js: 'workbench' türü + sahiplik sözleşmesi korunmuş
check('SIDEDOCK: KINDS \'workbench\' içerir', /const KINDS = \['workbench'/.test(sdSrc));
check('SIDEDOCK: KIND_LABEL Çalışma', /workbench: 'Çalışma'/.test(sdSrc));
check('SIDEDOCK: KIND_TITLE tezgâh', /workbench: 'Çalışma tezgâhı'/.test(sdSrc));
check('SIDEDOCK: PANE_ID workbenchPane', /workbench: 'workbenchPane'/.test(sdSrc));
check('SIDEDOCK: TAB_ICON workbench', /workbench: 'folder'/.test(sdSrc));
check('SIDEDOCK: newView workbench açık durumu', /open: \{ workbench: false/.test(sdSrc));
check('SIDEDOCK: rail girdisi (badge)', /v\.open\.workbench/.test(sdSrc) && /RemonaTree\.badge/.test(sdSrc));
check('SIDEDOCK: render panelleri gizler', /workbenchPane\.hidden = !workbenchOn/.test(sdSrc));
check('SIDEDOCK: enter workbench içeriği tazeler', /if \(kind === 'workbench'\) syncWorkbench\(\)/.test(sdSrc));
check('SIDEDOCK: workspaceRoot API sunulur', /function workspaceRoot\(\)/.test(sdSrc) && /\n\s+workspaceRoot,/.test(sdSrc));
check('SIDEDOCK: kapsam değişimi tree.js\'e duyurulur',
  /RemonaTree\.setScope/.test(sdSrc) && /RemonaTree\.dropScope/.test(sdSrc));
check('SIDEDOCK: görünürlük TEK sahibi (isActive sözleşmesi korunmuş)',
  /function isActive\(kind\)/.test(sdSrc) && /v\.visible && v\.open\[kind\] === true && v\.active === kind/.test(sdSrc));
check('SIDEDOCK: workbench sekmesi dock\'u kapatmaz (leave yolu)', /function leave\(kind\)/.test(sdSrc));

// tree.js yüzeyi + DOM kimlik bağları
const treeApi = require(path.join(appDir, 'renderer', 'tree.js'));
const teamApi = require(path.join(appDir, 'renderer', 'team-panel.js'));
check('TREE: window.RemonaTree yüzeyi', /root\.RemonaTree = api/.test(treeSrc));
const requiredApi = ['onEnter', 'onLeave', 'setScope', 'dropScope', 'refresh', 'badge', 'state', '__test'];
check('TREE: dock sözleşmesi (onEnter/setScope/dropScope/badge…)',
  requiredApi.every((k) => new RegExp('\\b' + k + '\\b').test(treeSrc)));
check('TREE: __test saf yardımcıları Node\'dan yüklenebilir',
  !!treeApi && typeof treeApi.deriveChanges === 'function' && typeof treeApi.flattenRows === 'function');
check('TREE: openFile ile dosya açar', /openFile\(p\)/.test(treeSrc) && /RemonaSideDock/.test(treeSrc));
check('TREE: DOM kimlikleri işaretlemeyle eşleşir',
  wbIds.filter((id) => id !== 'workbenchPane').every((id) => treeSrc.includes("'" + id + "'")));
check('TREE: kapsam başına görünüm tutar', /views = new Map\(\)/.test(treeSrc) && /function setScope\(key\)/.test(treeSrc));
check('TREE: Görevler alt görünümü bağlı (tasks)',
  /wbTabTasks/.test(treeSrc) && /'tasks'/.test(treeSrc) && /RemonaTeamPanel/.test(treeSrc));
check('TREE: görev panosuna kapsam duyurulur',
  /RemonaTeamPanel\.setScope|team\.setScope/.test(treeSrc) && /RemonaTeamPanel\.dropScope|team\.dropScope/.test(treeSrc));
check('TREE: periyodik tazeleme YOK (token disiplini)',
  !/setInterval\s*\(/.test(treeSrc) && !/setInterval\s*\(/.test(read('renderer', 'team-panel.js')));
check('CSS: tezgâh stilleri var', ['.workbench-pane', '.wb-head', '.wb-tree', '.wb-row', '.wb-git', '.wb-chg', '.wb-seg-btn', '.tp-task', '.tp-warn'].every((c) => cssSrc.includes(c)));
check('PAKET: check:workbench betiği', pkg.scripts && pkg.scripts['check:workbench'] === 'node tools/workbench-check.mjs');

// ── B2) GÖREVLER PANELİ (D4b) — IPC kablo bütünlüğü ───────────────────────
const teamSrc = read('renderer', 'team-panel.js');
check('IPC: remona-api teamState kanalı', !!(apiMod.methods.teamState
  && apiMod.methods.teamState.channel === 'team:state'
  && apiMod.methods.teamState.mode === 'invoke'), JSON.stringify(apiMod.methods.teamState));
check('IPC: üretilen preload team:state kanalını taşır', preloadSrc.includes('"team:state"') && preloadSrc.includes('"teamState"'));
check('IPC: main.js team:state handler kayıtlı', /ipcMain\.handle\(\s*'team:state'/.test(mainSrc));
const teamBlock = (() => {
  const s = mainSrc.search(/ipcMain\.handle\(\s*'team:state'/);
  if (s < 0) return '';
  const rest = mainSrc.slice(s);
  const e = rest.search(/ipcMain\.handle\(\s*'plugins:list'/);
  return e < 0 ? rest : rest.slice(0, e);
})();
check('IPC: main.js team-board modülüne yönlendirir', /require\('\.\/providers\/team-board'\)/.test(teamBlock));
check('IPC: main.js panoyu SALT-OKUR kullanır (create/update YOK)',
  /board\.list\(/.test(teamBlock) && /board\.limits\(\)/.test(teamBlock)
  && !/board\.(create|update|get)\(/.test(teamBlock));
check('IPC: main.js team:state FAIL-OPEN zarfı',
  /catch\s*\(e\)/.test(teamBlock) && /ok:\s*false/.test(teamBlock) && /tasks:\s*\[\]/.test(teamBlock) && /warnings:\s*\[\]/.test(teamBlock));
check('IPC: main.js bozuk günlük satırını günlüğe yazar', /providers\/team-board'\)\.createBoard/.test(teamBlock) && /appLogLine\('team'/.test(teamBlock));
const teamApiCalls = [...teamSrc.matchAll(/api\.([A-Za-z_]+)\(/g)].map((m) => m[1]);
check('PANEL: team-panel.js salt-okur (yalnız teamState çağırır)',
  teamApiCalls.length > 0 && teamApiCalls.every((n) => n === 'teamState')
  && !/board\.(create|update|get)\(|teamTask[A-Z]/.test(teamSrc), teamApiCalls.join(','));
check('PANEL: pano açılışında + elle yenile düğmesi',
  /data-tp-refresh/.test(teamSrc) && /function onEnter/.test(teamSrc) && /renderer\/team-panel|RemonaTeamPanel/.test(teamSrc));
check('PANEL: boş durum metni taşır', /Panoda görev yok/.test(teamSrc));
check('PANEL: write-scope uyarısını "engel değil" diye yazar', /uyarı, engel değil/.test(teamSrc));
check('PANEL: __test saf türetimi Node\'dan yüklenebilir',
  !!teamApi && typeof teamApi.deriveBoard === 'function' && typeof teamApi.dependencyText === 'function'
  && typeof teamApi.warningText === 'function' && typeof teamApi.statusRank === 'function');
check('HTML: team-panel.js tree.js\'ten SONRA yüklenir',
  htmlSrc.indexOf('src="team-panel.js"') > htmlSrc.indexOf('src="tree.js"'));
check('HTML: team-panel.js app.js\'ten ÖNCE yüklenir',
  htmlSrc.indexOf('src="team-panel.js"') > 0 && htmlSrc.search(/src="app\.js"/) > htmlSrc.indexOf('src="team-panel.js"'));
check('HTML: Görevler sekmesi + paneli işaretli',
  /id="wbTabTasks"/.test(htmlSrc) && /role="tab" aria-selected="false" aria-controls="wbTasks"/.test(htmlSrc)
  && /id="wbTasks"[^>]*role="tabpanel"/.test(htmlSrc));

// ── C) değişiklik listesi SAF türetimi ─────────────────────────────────────
const T = treeApi;
const cleanStatus = { ok: true, repo: true, branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, counts: { staged: 0, unstaged: 0, untracked: 0 }, files: [] };
const clean = T.deriveChanges(cleanStatus, null);
check('DEĞİŞİKLİK: temiz depo', clean.ok === true && clean.clean === true && clean.total === 0 && clean.repo === true);
check('DEĞİŞİKLİK: temiz depoda dal adı', clean.branch === 'main');

const st2 = {
  ok: true, repo: true, branch: 'main', ahead: 2, behind: 1,
  counts: { staged: 1, unstaged: 2, untracked: 1 },
  files: [
    { path: 'src/a.js', index: 'M', worktree: ' ', staged: true, unstaged: false, untracked: false, label: 'değişti' },
    { path: 'src/b.js', index: ' ', worktree: 'M', staged: false, unstaged: true, untracked: false, label: 'değişti' },
    { path: 'yeni.md', index: '?', worktree: '?', staged: false, unstaged: false, untracked: true, label: 'izlenmeyen' },
    { path: 'eski.txt', index: 'D', worktree: ' ', staged: true, unstaged: false, untracked: false, label: 'silindi' },
  ],
};
const stats2 = {
  ok: true,
  worktree: { ok: true, files: [{ path: 'src/b.js', add: 5, del: 2 }] },
  staged: { ok: true, files: [{ path: 'src/a.js', add: 3, del: 1 }, { path: 'eski.txt', add: 0, del: 9 }] },
};
const ch = T.deriveChanges(st2, stats2);
check('DEĞİŞİKLİK: sahne listesi ayrışır', ch.staged.length === 2 && ch.staged.some((r) => r.path === 'src/a.js') && !ch.staged.some((r) => r.path === 'src/b.js'));
check('DEĞİŞİKLİK: çalışma listesi ayrışır (unstaged+untracked)',
  ch.worktree.length === 2 && ch.worktree.some((r) => r.path === 'src/b.js') && ch.worktree.some((r) => r.path === 'yeni.md'));
check('DEĞİŞİKLİK: +N −M istatistiği birleşir', ch.staged.find((r) => r.path === 'src/a.js').add === 3
  && ch.staged.find((r) => r.path === 'src/a.js').del === 1
  && ch.worktree.find((r) => r.path === 'src/b.js').add === 5
  && ch.worktree.find((r) => r.path === 'src/b.js').del === 2);
check('DEĞİŞİKLİK: izlenmeyen dosya +0/−0', ch.worktree.find((r) => r.path === 'yeni.md').add === 0
  && ch.worktree.find((r) => r.path === 'yeni.md').del === 0
  && ch.worktree.find((r) => r.path === 'yeni.md').code === '??');
check('DEĞİŞİKLİK: silinen dosya kodu D', ch.staged.find((r) => r.path === 'eski.txt').code === 'D');
check('DEĞİŞİKLİK: toplam + temizlik', ch.total === 4 && ch.clean === false);
check('DEĞİŞİKLİK: sayaçlar korunur', ch.counts.staged === 1 && ch.counts.unstaged === 2 && ch.counts.untracked === 1);
check('DEĞİŞİKLİK: dal satırı ↑↓', T.branchLine(ch) === 'main ↑2 ↓1', T.branchLine(ch));
check('DEĞİŞİKLİK: yol sıralaması (tr)', ch.staged[0].path === 'eski.txt' && ch.staged[1].path === 'src/a.js');
check('DEĞİŞİKLİK: ada göre gösterim', ch.staged.find((r) => r.path === 'src/a.js').name === 'a.js');
check('DEĞİŞİKLİK: ikili dosya işareti', (() => {
  const r = T.deriveChanges({ ok: true, repo: true, files: [{ path: 'img.png', index: 'M', worktree: 'M', staged: true, unstaged: true }] },
    { ok: true, worktree: { ok: true, files: [{ path: 'img.png', add: 0, del: 0, binary: true }] }, staged: { ok: true, files: [] } });
  return r.worktree[0] && r.worktree[0].binary === true && r.staged[0].binary === false;
})());
check('DEĞİŞİKLİK: aynı dosya iki listede görünebilir', (() => {
  const r = T.deriveChanges({ ok: true, repo: true, files: [{ path: 'x.js', index: 'M', worktree: 'M', staged: true, unstaged: true }] }, null);
  return r.staged.length === 1 && r.worktree.length === 1;
})());
check('DEĞİŞİKLİK: depo değil (repo:false)', (() => {
  const r = T.deriveChanges({ ok: true, repo: false, branch: '', files: [], counts: { staged: 0, unstaged: 0, untracked: 0 } }, null);
  return r.ok === true && r.repo === false && r.clean === true;
})());
check('DEĞİŞİKLİK: hata kodu korunur', (() => {
  const r = T.deriveChanges({ ok: false, error: 'notrepo', message: 'git deposu değil', files: [] }, null);
  return r.ok === false && r.error === 'notrepo' && r.message === 'git deposu değil';
})());
check('DEĞİŞİKLİK: status yoksa nodir', T.deriveChanges(null, null).ok === false && T.deriveChanges(null, null).error === 'nodir');
check('DEĞİŞİKLİK: bozuk stats çökertmez', (() => {
  const r = T.deriveChanges(st2, { ok: false, worktree: null, staged: 'bozuk' });
  return r.ok === true && r.total === 4 && r.staged.find((x) => x.path === 'src/a.js').add === 0;
})());
check('DEĞİŞİKLİK: rozet sayacı dosya sayısı', T.countChanges(st2) === 4 && T.countChanges(null) === 0 && T.countChanges({ ok: false }) === 0);
check('DEĞİŞİKLİK: kod sınıfları (renk)', T.gitClass('M') === 'mod' && T.gitClass('??') === 'untracked'
  && T.gitClass('D') === 'del' && T.gitClass('U') === 'conflict' && T.gitClass('') === '');
check('DEĞİŞİKLİK: kod etiketleri', T.gitLabel('M') === 'değişti' && T.gitLabel('??') === 'izlenmeyen');
check('DEĞİŞİKLİK: describeCode kuralı', T.describeCode(' ', 'M') === 'M' && T.describeCode('A', ' ') === 'A'
  && T.describeCode('?', '?') === '??' && T.describeCode('R', ' ') === 'R' && T.describeCode('U', 'U') === 'U');
check('AĞAÇ ÇİZİM: düzleştirme kök + açık dizin', (() => {
  const rows = T.flattenRows({
    rootEntries: [{ name: 'b', path: 'b', type: 'file' }, { name: 'a', path: 'a', type: 'dir' }],
    children: new Map([['a', { entries: [{ name: 'x', path: 'a/x', type: 'file' }] }]]),
    expanded: new Set(['a']),
  });
  return rows.length === 3 && rows[0].path === 'a' && rows[0].depth === 0 && rows[0].open === true
    && rows[1].path === 'a/x' && rows[1].depth === 1 && rows[2].path === 'b';
})());
check('AĞAÇ ÇİZİM: kapalı dizinin çocukları çizilmez', (() => {
  const rows = T.flattenRows({ rootEntries: [{ name: 'a', path: 'a', type: 'dir' }], children: new Map([['a', { entries: [{ name: 'x', path: 'a/x', type: 'file' }] }]]), expanded: new Set() });
  return rows.length === 1 && rows[0].open === false;
})());
check('AĞAÇ ÇİZİM: yüklenmemiş açık dizin placeholder', (() => {
  const rows = T.flattenRows({ rootEntries: [{ name: 'a', path: 'a', type: 'dir' }], children: new Map(), expanded: new Set(['a']) });
  return rows.length === 2 && rows[1].placeholder === 'loading';
})());
check('AĞAÇ ÇİZİM: dizinler önce sıralanır', (() => {
  const rows = T.flattenRows({ rootEntries: [{ name: 'z.txt', path: 'z.txt', type: 'file' }, { name: 'a', path: 'a', type: 'dir' }], children: new Map(), expanded: new Set() });
  return rows[0].type === 'dir' && rows[1].type === 'file';
})());
check('YOL: normalize güvenli yollar', T.normalizeTreeRel('src/b.js').rel === 'src/b.js' && T.normalizeTreeRel('').rel === '');
check('YOL: normalize mutlak reddi', T.normalizeTreeRel('C:\\Windows').ok === false && T.normalizeTreeRel('/etc').ok === false);
check('YOL: normalize ".." reddi', T.normalizeTreeRel('../x').ok === false && T.normalizeTreeRel('a/../b').ok === false);
check('YOL: normalize NUL reddi', T.normalizeTreeRel('a\0b').ok === false);
check('YOL: ters ayraç köke göreli kabul', T.normalizeTreeRel('src\\b.js').rel === 'src/b.js');
check('BOYUT: insan okur biçim', T.formatSize(0) === '' && T.formatSize(512) === '512 B' && T.formatSize(2048) === '2 KB' && T.formatSize(5 * 1024 * 1024) === '5 MB');
check('YOL: baseName iki ayraç', T.baseName('a/b/c.js') === 'c.js' && T.baseName('C:\\x\\y.txt') === 'y.txt');

// ── C2) GÖREV PANELİ SAF TÜRETİMİ (D4b) ────────────────────────────────────
// Panelin çizdiği model DOM'suz sınanır: durum sırası, bağımlılık/engel metni,
// uyarı türetimi, sayaçlar, boş durum. Aynı paket duyarlılık enjeksiyonunda
// BOZUK kopyaya da koşulur (aşağıda §D2).
function teamPureSuite(mod) {
  const out = [];
  const t = (name, cond, extra) => out.push({ name, pass: !!cond, extra: String(extra || '') });
  const byId = new Map([
    ['task-1', { id: 'task-1', status: 'completed' }],
    ['task-2', { id: 'task-2', status: 'in_progress' }],
  ]);

  t('görev: durum sırası (süren → bekleyen → bitti → bilinmeyen)',
    mod.statusRank('in_progress') < mod.statusRank('pending')
    && mod.statusRank('pending') < mod.statusRank('completed')
    && mod.statusRank('completed') < mod.statusRank('weird'));
  t('görev: durum etiketleri', mod.statusLabel('pending') === 'bekliyor'
    && mod.statusLabel('in_progress') === 'sürüyor' && mod.statusLabel('completed') === 'bitti');
  t('görev: sıralama süren önce, bitti sonda', (() => {
    const rows = mod.sortTasks([
      { id: 'task-3', status: 'completed' },
      { id: 'task-1', status: 'pending' },
      { id: 'task-2', status: 'in_progress' },
    ]);
    return rows.map((r) => r.id).join(',') === 'task-2,task-1,task-3';
  })());
  t('görev: eşit durumda id numarasına göre kararlı sıra', (() => {
    const rows = mod.sortTasks([{ id: 'task-10', status: 'pending' }, { id: 'task-2', status: 'pending' }]);
    return rows[0].id === 'task-2' && rows[1].id === 'task-10';
  })());
  t('görev: bağımlılık metni (bitti)', mod.dependencyText({ dependsOn: ['task-1'] }, byId) === 'task-1 (bitti)');
  t('görev: bağımlılık metni (yok olan açıkça yazılır)', mod.dependencyText({ dependsOn: ['task-9'] }, byId) === 'task-9 (yok)');
  t('görev: bağımlılık yoksa metin boş', mod.dependencyText({ dependsOn: [] }, byId) === '');
  t('görev: bekleyen görev engel gerekçesi taşır',
    /bağımlılık bekliyor/.test(mod.blockedReason({ status: 'pending', dependsOn: ['task-2'] }, byId))
    && /task-2/.test(mod.blockedReason({ status: 'pending', dependsOn: ['task-2'] }, byId)));
  t('görev: bitti bağımlılıkta engel yok',
    mod.blockedReason({ status: 'pending', dependsOn: ['task-1'] }, byId) === '');
  t('görev: süren görevde engel metni yok',
    mod.blockedReason({ status: 'in_progress', dependsOn: ['task-2'] }, byId) === '');
  t('görev: uyarı metni yolları ve "engel değil"i taşır', (() => {
    const w = mod.warningText({ a: 'task-1', b: 'task-2', pathA: 'main.js', pathB: 'renderer/x.js' });
    return /task-1/.test(w) && /task-2/.test(w) && /main\.js/.test(w) && /engel değil/.test(w);
  })());
  t('görev: zaman metni eşikleri', mod.whenText(1000, 1000 + 5000) === 'az önce'
    && mod.whenText(1000, 1000 + 5 * 60000) === '5 dk önce'
    && mod.whenText(1000, 1000 + 2 * 3600000) === '2 sa önce'
    && mod.whenText(1000, 1000 + 3 * 86400000) === '3 gün önce');

  const res = {
    ok: true,
    workspace: 'C:/ws',
    limits: { maxTasks: 256, subjectChars: 200, dependsOnMax: 32 },
    tasks: [
      { id: 'task-1', subject: 'Bitti iş', status: 'completed', owner: 'A', dependsOn: [], writeScopes: [], revision: 2, updatedAt: 1000 },
      { id: 'task-2', subject: 'Süren iş', status: 'in_progress', owner: null, dependsOn: ['task-1'], writeScopes: ['main.js'], revision: 3, updatedAt: 2000 },
      { id: 'task-3', subject: 'Bekleyen iş', status: 'pending', owner: null, dependsOn: ['task-2'], writeScopes: [], revision: 1, updatedAt: 3000 },
      { id: 'task-4', subject: 'Silinmiş', status: 'completed', deleted: true, dependsOn: [], writeScopes: [], revision: 1, updatedAt: 4000 },
    ],
    warnings: [{ a: 'task-2', b: 'task-3', pathA: 'main.js', pathB: 'main.js' }],
  };
  const d = mod.deriveBoard(res, 5000);
  t('görev: pano türetimi ok', d.ok === true && d.workspace === 'C:/ws' && d.empty === false);
  t('görev: tombstone satırı gizlenir', d.rows.length === 3 && !d.rows.some((r) => r.id === 'task-4'));
  t('görev: sayaçlar', d.counts.total === 3 && d.counts.completed === 1 && d.counts.inProgress === 1 && d.counts.pending === 1);
  t('görev: satır sırası süren → bekleyen → bitti', d.rows.map((r) => r.id).join(',') === 'task-2,task-3,task-1');
  t('görev: sahipsiz etiketi', d.rows[0].ownerText === 'sahipsiz' && d.rows[0].owner === '');
  t('görev: revizyon metni', d.rows[0].revisionText === 'rev 3' && d.rows[0].revision === 3);
  t('görev: bağımlılık satıra taşınır', /task-1 \(bitti\)/.test(d.rows[0].depText));
  t('görev: engel gerekçesi satıra taşınır', /bağımlılık bekliyor/.test(d.rows[1].blocked));
  t('görev: yazma kapsamı satırda', Array.isArray(d.rows[0].writeScopes) && d.rows[0].writeScopes[0] === 'main.js');
  t('görev: uyarı metni türetilir', d.warnings.length === 1 && /engel değil/.test(d.warnings[0].text));
  t('görev: tavanlar taşınır', d.limits && d.limits.maxTasks === 256);
  t('görev: boş pano', (() => {
    const e = mod.deriveBoard({ ok: true, tasks: [], warnings: [], limits: { maxTasks: 256 } }, 1);
    return e.ok === true && e.empty === true && e.rows.length === 0 && e.counts.total === 0;
  })());
  t('görev: veri yoksa ok:false', mod.deriveBoard(null, 1).ok === false);
  t('görev: hata kodu korunur', (() => {
    const e = mod.deriveBoard({ ok: false, error: 'TEAM_TASK_IO', message: 'pano okunamadı' }, 1);
    return e.ok === false && e.error === 'TEAM_TASK_IO' && e.message === 'pano okunamadı';
  })());
  t('görev: bozuk tasks dizisi çökertmez', mod.deriveBoard({ ok: true, tasks: 'bozuk', warnings: null }, 1).empty === true);
  t('görev: konusuz göreve yer tutucu', (() => {
    const e = mod.deriveBoard({ ok: true, tasks: [{ id: 'task-1', status: 'pending' }] }, 1);
    return e.rows[0].subject === '(konusuz görev)';
  })());
  t('görev: tavan metni', /256 görev/.test(mod.limitsText({ maxTasks: 256 })) && mod.limitsText(null) === '');
  return out;
}

const cleanTeamSuite = teamPureSuite(teamApi);
for (const r of cleanTeamSuite) check('GÖREV ' + r.name, r.pass, r.extra);

// ── D) DUYARLILIK ENJEKSİYONU ──────────────────────────────────────────────
// Yol güvenliğinin İKİ kilidi geçici kopyada sökülür: '..' reddi + kök içinde
// kalma (realpath) kontrolü. Bozuk kopya AYNI güvenlik paketinde DÜŞMELİDİR;
// aksi hâlde bu kapı "hiçbir şey yakalamıyor" demektir.
let corruptFails = 0;
let corruptTotal = 0;
let injectApplied = false;
try {
  const raw = read(path.join('providers', 'workspace-tree.js'));
  let bad = raw
    .replace(/if \(part === '\.\.'\) return \{[^\n]*\};/, '/* ENJEKSIYON: .. reddi kaldirildi */')
    .replace(/if \(!insideRoot\(realRoot, real\)\) return fail\('outside'[^\n]*;/, '/* ENJEKSIYON: kok siniri kaldirildi */');
  injectApplied = bad !== raw && bad.includes('ENJEKSIYON: kok siniri kaldirildi');
  const corruptPath = path.join(TMP, 'workspace-tree.BOZUK.cjs');
  fs.writeFileSync(corruptPath, bad, 'utf8');
  const corruptSuite = safetySuite(require(corruptPath));
  corruptTotal = corruptSuite.length;
  corruptFails = corruptSuite.filter((r) => !r.pass).length;
  check('DUYARLILIK: bozuk kopya enjeksiyonu uygulandı', injectApplied);
  check('DUYARLILIK: bozulmuş kopyada güvenlik testleri DÜŞÜYOR', corruptFails >= 1, `${corruptFails} düşüş`);
  const escFail = corruptSuite.some((r) => !r.pass && /'\.\.' reddedilir/.test(r.name));
  check('DUYARLILIK: kaçış (..) kilidi bozulunca yakalanıyor', escFail);
} catch (e) {
  check('DUYARLILIK: bozuk kopya koşumu', false, String((e && e.message) || e));
}

// ── D2) DUYARLILIK: GÖREV PANELİ TÜRETİMİ ─────────────────────────────────
// `blockedReason` bağımlılık kontrolü geçici kopyada sökülür: bozuk kopya AYNI
// saf pakette düşmelidir (aksi hâlde "görev engeli" iddiası hiçbir şey ölçmez).
let teamCorruptFails = 0;
let teamCorruptTotal = 0;
try {
  const rawTeam = read('renderer', 'team-panel.js');
  const badTeam = rawTeam.replace(
    "return !dep || dep.status !== 'completed';",
    'return false; /* ENJEKSIYON: bagimlilik kontrolu kaldirildi */',
  );
  const applied = badTeam !== rawTeam && badTeam.includes('ENJEKSIYON: bagimlilik kontrolu kaldirildi');
  check('DUYARLILIK: görev enjeksiyonu uygulandı', applied);
  const corruptTeamPath = path.join(TMP, 'team-panel.BOZUK.cjs');
  fs.writeFileSync(corruptTeamPath, badTeam, 'utf8');
  const corruptTeamSuite = teamPureSuite(require(corruptTeamPath));
  teamCorruptTotal = corruptTeamSuite.length;
  teamCorruptFails = corruptTeamSuite.filter((r) => !r.pass).length;
  check('DUYARLILIK: bozulmuş görev panelinde iddialar DÜŞÜYOR', teamCorruptFails >= 1, `${teamCorruptFails} düşüş`);
  check('DUYARLILIK: bağımlılık engeli bozulunca yakalanıyor',
    corruptTeamSuite.some((r) => !r.pass && /engel gerekçesi/.test(r.name)));
} catch (e) {
  check('DUYARLILIK: bozuk görev kopyası koşumu', false, String((e && e.message) || e));
}

// ── rapor ─────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.pass);
console.log('— çalışma tezgâhı kapısı — ' + (results.length - failed.length) + '/' + results.length + ' geçti');
console.log('duyarlılık: ağaç temiz ' + cleanSuite.filter((r) => r.pass).length + '/' + cleanSuite.length
  + ' · bozulmuş ' + corruptFails + '/' + corruptTotal + ' düştü'
  + ' · görev temiz ' + cleanTeamSuite.filter((r) => r.pass).length + '/' + cleanTeamSuite.length
  + ' · bozulmuş ' + teamCorruptFails + '/' + teamCorruptTotal + ' düştü');
for (const r of failed) console.log('  FAIL ' + r.name + (r.extra ? ' — ' + String(r.extra).slice(0, 200) : ''));

try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* kilitli kalsın */ }
process.exit(failed.length ? 1 : 0);
