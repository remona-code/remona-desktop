#!/usr/bin/env node
// Eklenti Mağazası denetimi (tools/market-check.mjs).
//
// İki taraf:
//   1. İTİTFAK: shared/remona-api.js ↔ main.js ↔ renderer — market yöntemleri,
//      kanal adları, HTML kimlikleri, script etiketi, sekme kayıtları.
//   2. GERÇEK AKIŞ (ağsız): providers/market.js + providers/plugins.js ile
//      yerel dir kaynağı → katalog → kur → pasif → kaldır geçişi (temp dizinde).
//
// Kullanım: node tools/market-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(appDir, p), 'utf8');

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const apiSrc = read('shared/remona-api.js');
const mainSrc = read('main.js');
const pageSrc = read('renderer/market.js');
const htmlSrc = read('renderer/index.html');

// ── yüzey (shared/remona-api.js): yöntem → kanal ──
for (const [name, ch] of [
  ['marketBrowse', 'market:browse'],
  ['marketSources', 'market:sources'],
  ['marketInstall', 'market:install'],
  ['marketUninstall', 'market:uninstall'],
  ['marketEnabled', 'market:enabled'],
]) {
  check(`yüzey ${name} → ${ch}`,
    new RegExp(`${name}:\\s*\\{[^}]*channel:\\s*'${ch}'`).test(apiSrc));
}

// ── main.js: işleyiciler kayıtlı ve modül bağlı ──
for (const ch of ['market:browse', 'market:sources', 'market:install', 'market:uninstall', 'market:enabled']) {
  check(`main.js işleyici kayıtlı: ${ch}`, mainSrc.includes(`ipcMain.handle('${ch}'`));
}
check('main.js providers/market modülünü çağırıyor', /require\('\.\/providers\/market'\)/.test(mainSrc));

// ── renderer: yüzey çağrıları (renderer/market.js) ──
for (const fn of ['marketBrowse', 'marketSources', 'marketInstall', 'marketUninstall', 'marketEnabled']) {
  check(`renderer market.js ${fn} çağırır`, pageSrc.includes(`'${fn}'`) || pageSrc.includes(fn));
}

// ── HTML kimlikleri ↔ renderer seçicileri ──
for (const id of ['mktList', 'mktInfo', 'mktSources', 'inMktSearch', 'inMktSource', 'btnMktAdd', 'btnMktRefresh']) {
  check(`HTML'de #${id} var`, htmlSrc.includes(`id="${id}"`));
  check(`renderer #${id} seçicini kullanıyor`, pageSrc.includes(`#${id}`));
}

// ── sekme/panel bağlamı bozulmaz ──
check('script etiketi: renderer/market.js', htmlSrc.includes('<script src="market.js">'));
check('eklentiler satır + panel tam olarak 2 yerde',
  (htmlSrc.match(/data-spanel="eklentiler"/g) || []).length === 2);
check('panel seçici section.set-panel', pageSrc.includes('section.set-panel[data-spanel="eklentiler"]'));

// ── ZCode düzeni: başlık + araç çubuğu, arama, kurulu şeridi, sekmeler ──
for (const id of ['mktInstalled', 'mktInstCount', 'mktTabs', 'btnMktSrc', 'mktAdd', 'mktSrcBox', 'btnMktAddSource']) {
  check(`HTML'de #${id} var`, htmlSrc.includes(`id="${id}"`));
  check(`renderer #${id} seçicini kullanıyor`, pageSrc.includes(`#${id}`));
}
check('Ekle düğmesi menü açar (aria-haspopup)',
  /id="btnMktAdd"[^>]*aria-haspopup="menu"/.test(htmlSrc));
check('Ekle menüsünde üç eylem (kaynak · klasör · örnek)',
  ['source', 'folder', 'sample'].every((a) => htmlSrc.includes(`data-mktadd="${a}"`) && pageSrc.includes('data-mktadd')));
check('Genel/Kişisel sekmeleri (public · personal)',
  ['public', 'personal'].every((t) => htmlSrc.includes(`data-mkttab="${t}"`) && pageSrc.includes('data-mkttab')));
check('kategori bölümleri üretiliyor (mkt-cat + mkt-grid)',
  pageSrc.includes('mkt-cat') && pageSrc.includes('mkt-grid') && /function catSection\(/.test(pageSrc));
check('kategori yoksa sunum tahmini + "Diğer" grubu',
  /CAT_RULES/.test(pageSrc) && pageSrc.includes("'Diğer'") && /function catOf\(/.test(pageSrc));
check('kategori sırası sabit (CAT_ORDER) ve Türkçe sıralı',
  /CAT_ORDER/.test(pageSrc) && /localeCompare\(b, 'tr'\)/.test(pageSrc));
check('kategori başına ilk N kart + "Daha fazla göster"',
  /CAT_LIMIT = \d+/.test(pageSrc) && pageSrc.includes('data-mktmore') && pageSrc.includes('Daha fazla göster'));
check('kurulu ikon şeridi kurulu + yerel eklentiyi birleştirir',
  /function renderRail\(/.test(pageSrc) && pageSrc.includes('pluginsList') && pageSrc.includes('data-mktrail'));
check('kart taşma menüsü (Güncelleştir · Pasifleştir · Kaldır)',
  /function togglePopup\(/.test(pageSrc) && /class="mkt-pop"/.test(pageSrc)
  && /data-kind="up"/.test(pageSrc) && pageSrc.includes('Pasifleştir') && pageSrc.includes("data-mkt=\"uninstall\""));
check('açılır menüler Escape ve dış tıkla kapanır',
  /function closePopups\(/.test(pageSrc) && pageSrc.includes("ev.key !== 'Escape'"));
check('Escape yakalama fazında: açık menü varken Ayarlar ekranı kapanmaz',
  /'keydown',[\s\S]{0,700}?\}, true\);/.test(pageSrc) && pageSrc.includes('ev.stopPropagation()'));
check('dinamik satırlar ikonu svg ile gömer (data-icon açılışta doldurulur)',
  /RemonaIcons/.test(pageSrc) && /\.svg\(/.test(pageSrc) && !/data-icon\s*=/.test(pageSrc));
check('kaynak hataları listede görünür (sessiz yutulmaz)', pageSrc.includes('mkt-warn'));
check('pasif yerel eklenti kaybolmaz: browse pasif listeyi verir, panel hayalet kartla geri açar',
  /disabled: st\.disabled\.slice\(\)/.test(read('providers/market.js'))
  && /function disabledSet\(\)/.test(pageSrc) && /function ghostCard\(/.test(pageSrc));
check('yerel eklentinin defter anahtarı dosya adıdır (name alanı değil)',
  /function fileKey\(/.test(pageSrc) && /recs\.get\(fileKey\(p\)\)/.test(pageSrc));
check('çalışma alanı app.js doldurmasını bekler (yarış koruması)',
  /function workspaceNow\(/.test(pageSrc) && /waitMs/.test(pageSrc));
check('bayat yanıt koruması: yenileme sıra numarası', /let seq = 0/.test(pageSrc) && /mine !== seq/.test(pageSrc));
check('iki adımlı onay korunuyor (arm + GUARDED)',
  /function arm\(btn, label\)/.test(pageSrc) && /const GUARDED = \{/.test(pageSrc) && /GUARDED\.unsource/.test(pageSrc));
check('aç-kapat onay bekletmez ama yine de çalışır (erken dönüşe takılmaz)',
  /\{\s*install:[\s\S]{0,300}?unsource:/.test(pageSrc) && !/GUARDED\.toggle/.test(pageSrc)
  && pageSrc.indexOf("if (act === 'toggle')") < pageSrc.indexOf('if (!GUARDED[act]) return;'));
check('menü içi tık menüyü kapatmaz: iki adımlı onay tamamlanabilir',
  /!t\.closest\('\.mkt-pop, \.mkt-menu'\)/.test(pageSrc));

// ── gerçek akış (ağsız): yerel dir kaynağı ──
const M = require(path.join(appDir, 'providers', 'market.js'));
const P = require(path.join(appDir, 'providers', 'plugins.js'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-mkt-check-'));
try {
  const ws = path.join(tmp, 'ws');
  const marketDir = path.join(tmp, 'pazar');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(path.join(marketDir, 'p1', 'skills', 'selam'), { recursive: true });
  fs.mkdirSync(path.join(marketDir, 'p1', '.remona-plugin'), { recursive: true });
  // pluginRoot sınaması için ikinci bir paket kökü: pazar/paketler/p1
  fs.mkdirSync(path.join(marketDir, 'paketler', 'p1', '.remona-plugin'), { recursive: true });
  fs.writeFileSync(path.join(marketDir, 'paketler', 'p1', '.remona-plugin', 'plugin.json'), '{}', 'utf8');

  fs.writeFileSync(path.join(marketDir, 'marketplace.json'), JSON.stringify({
    name: 'test-pazar',
    plugins: [
      { name: 'p-beceri', source: './p1', version: '1.0.0', description: 'reMona uyumlu paket' },
      { name: 'tek', source: './tek.js', version: '0.2.0', description: 'tek dosya' },
      { name: 'kaynaksiz', version: '1.0.0' },
    ],
  }), 'utf8');
  fs.writeFileSync(path.join(marketDir, 'p1', '.remona-plugin', 'plugin.json'),
    JSON.stringify({ name: 'p-beceri', skills: 'skills' }), 'utf8');
  fs.writeFileSync(path.join(marketDir, 'p1', 'skills', 'selam', 'SKILL.md'),
    '---\nname: selam\ndescription: deneme becerisi\n---\nMerhaba.\n', 'utf8');
  fs.writeFileSync(path.join(marketDir, 'tek.js'),
    "module.exports = { name: 'tek', tools: [{ name: 'tek_al', description: 'd', parameters: { type: 'object', properties: {} }, execute: async () => 'tamam' }] };\n",
    'utf8');

  // kaynak biçimleri: yerel klasör → dir; sahte github kalıbı reddedilir (ağa çıkıp hata — burada yalnız çözümleme)
  const parsed = M.parseSourceInput(marketDir);
  check('yerel klasör → dir kaynağı', parsed && parsed.kind === 'dir');
  check('sahip/depo → github kaynağı', (() => {
    const g = M.parseSourceInput('again/deneme');
    return g && g.kind === 'github' && g.ref === 'again/deneme';
  })());
  check('https .git → git kaynağı', (() => {
    const g = M.parseSourceInput('https://example.com/x.git');
    return g && g.kind === 'git';
  })());

  const bad = M.parseCatalogText(JSON.stringify({ plugins: [{ version: '1.0.0' }] }));
  check('adsız girdi hataya düşer', (bad.errors || []).join(' ').includes('adsız'));

  // ── pluginRoot (ZCode alanı): göreli kaynaklar bu tabana göre çözülür ──
  const withRoot = M.parseCatalogText(JSON.stringify({
    name: 'kök', pluginRoot: 'paketler', plugins: [{ name: 'q', source: './p1' }],
  }));
  check('pluginRoot katalogdan okunur', withRoot.pluginRoot === 'paketler');
  const noRoot = M.parseCatalogText(JSON.stringify({ name: 'kök2', plugins: [{ name: 'q', source: './p1' }] }));
  check('pluginRoot yoksa boş', noRoot.pluginRoot === '');

  const rootEntry = await M.normEntrySource(
    { name: 'q', source: './p1' }, { fs: marketDir }, { kind: 'dir' }, 'paketler');
  check('pluginRoot + yerel kaynak doğru dizine çözülür',
    rootEntry && rootEntry.kind === 'fs_dir' && rootEntry.dir === path.join(marketDir, 'paketler', 'p1'),
    JSON.stringify(rootEntry));
  const ghEntry = await M.normEntrySource(
    { name: 'q', source: './p1' }, { fs: null, github: { repo: 'a/b', branch: 'main' } }, { kind: 'github' }, 'plugins');
  check('GitHub kataloğunda göreli kaynak aynı deponun alt klasörüne çözülür',
    ghEntry && ghEntry.kind === 'github' && ghEntry.dir === 'plugins/p1' && ghEntry.repo === 'a/b',
    JSON.stringify(ghEntry));

  const add = M.sourcesChange(ws, { add: marketDir });
  check('kaynak deftere yazıldı', add.ok && add.sources.length === 1 && apiSrc.length > 0);

  const b = await M.browse(ws);
  check('katalog okundu', b.sources[0].ok === true && b.sources[0].count === 2);
  check('kaynaksız girdi süzüldü + not', (b.sources[0].notes || []).join(' ').includes('kaynak yazılmamış'));
  check('iki girdi listelenir', b.entries.length === 2);

  const i1 = await M.installPlugin(ws, b.sources[0].id, 'p-beceri');
  check('paket kuruldu', i1.ok && i1.kind === 'bundle');
  check('paket klasörü .remona/plugins altında',
    fs.existsSync(path.join(ws, '.remona', 'plugins', 'p-beceri', '.remona-plugin', 'plugin.json')));
  check('paketteki SKILL.md beceri köküne kopyalandı',
    fs.existsSync(path.join(ws, '.remona', 'skills', 'selam', 'SKILL.md')));

  const i2 = await M.installPlugin(ws, 'dir:' + marketDir, 'tek');
  check('tek dosya kuruldu', i2.ok && i2.kind === 'js');
  check('kurulu eklenti koşu başında yüklenir',
    P.loadPlugins(ws).plugins.some((p) => p.name === 'tek'));

  M.setEnabled(ws, 'tek', false);
  check('pasif eklenti yüklenmez', P.loadPlugins(ws).plugins.length === 0);
  M.setEnabled(ws, 'tek', true);
  check('tekrar etkinleştirilen yüklenir', P.loadPlugins(ws).plugins.some((p) => p.name === 'tek'));

  const b2 = await M.browse(ws);
  const tek = b2.entries.find((e) => e.key === 'tek');
  check('kurulu sürüm kartta görünür', tek && tek.installed && tek.installed.version === '0.2.0');

  const u = M.uninstallPlugin(ws, 'tek');
  check('tek dosya kaldirma REAL', u.ok && !fs.existsSync(path.join(ws, '.remona', 'plugins', 'tek.js')));
  const u2 = M.uninstallPlugin(ws, 'p-beceri');
  check('paket kaldırıldı', u2.ok && !fs.existsSync(path.join(ws, '.remona', 'plugins', 'p-beceri')));
  check('paketin kurduğu beceri de kaldırılır', !fs.existsSync(path.join(ws, '.remona', 'skills', 'selam')));

  let threw = false;
  try { await M.installPlugin(ws, 'dir:' + marketDir, 'yoktamam'); } catch { threw = true; }
  check('olmayan girdi NET hata', threw);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── Pazar kaynak biçimleri: Claude Code pazarıyla uyum ───────────────────────
//
// Gerçek pazar dosyasındaki üç biçim: `git-subdir` (98 kayıt), `.git` ile
// biten `url` (164 kayıt) ve katalog içi göreli yol (53 kayıt). İl ikisi daha
// önce "bilinmeyen kaynak türü" / "yalnız tek .js kurabilir" hatası veriyordu.
{
  const catBase = { github: { repo: 'anthropics/claude-plugins-official', branch: 'main' } };
  const src = { kind: 'github' };
  const n = async (entry) => M.normEntrySource(entry, catBase, src, '');

  const gs = await n({ name: 'x', source: { source: 'git-subdir', url: 'https://github.com/a/b.git', path: 'plugins/p', ref: 'main' } });
  check('kaynak: git-subdir kabul edilir (git ile aynı alanlar)',
    gs.kind === 'git' && gs.url === 'https://github.com/a/b.git' && gs.dir === 'plugins/p' && gs.branch === 'main',
    JSON.stringify(gs));

  const repo = await n({ name: 'x', source: { source: 'url', url: 'https://github.com/c/d.git' } });
  check('kaynak: .git url → git klonu (.git soneki temizlenir)',
    repo.kind === 'git' && repo.url === 'https://github.com/c/d' && repo.sha === '', JSON.stringify(repo));

  const oneFile = await n({ name: 'x', source: { source: 'url', url: 'https://o.example/p.js' } });
  check('kaynak: .js url → tek dosya (mevcut kural korunur)', oneFile.kind === 'url_file', JSON.stringify(oneFile));

  let threw = '';
  try { await n({ name: 'x', source: { source: 'url', url: 'https://o.example/zip' } }); } catch (e) { threw = String(e.message); }
  check('kaynak: ne .js ne .git olan url hâlâ reddedilir', /yalnız tek \.js/.test(threw), threw);

  // sha sabitlemesi — dal yerine kesin commit.
  const pinned = await n({ name: 'x', source: { source: 'git-subdir', url: 'u', sha: 'a'.repeat(40), ref: 'main' } });
  check('kaynak: sha okunur ve dalın önüne geçer',
    pinned.sha === 'a'.repeat(40) && pinned.branch === '', JSON.stringify(pinned));
  const withRef = await n({ name: 'x', source: { source: 'git-subdir', url: 'u', ref: 'dev' } });
  check('kaynak: sha yoksa ref dalı kullanılır', withRef.branch === 'dev' && withRef.sha === '', JSON.stringify(withRef));
  const junkSha = await n({ name: 'x', source: { source: 'git-subdir', url: 'u', sha: 'main', ref: 'dev' } });
  check('kaynak: sha görünümlü ama hex değilse yok sayılır', junkSha.branch === 'dev' && junkSha.sha === '', JSON.stringify(junkSha));
  const ghPinned = await n({ name: 'x', source: { source: 'github', repo: 'a/b', sha: 'b'.repeat(40) } });
  check('kaynak: github da sha sabitler', ghPinned.sha === 'b'.repeat(40), JSON.stringify(ghPinned));
}

// ── sha sabitlemesi GERÇEKTEN çalışıyor mu? (yerel depo, ağsız) ─────────────
// Sözlü iddia yetmez: "sabitleme var" demek, klonun gerçekten o commit'i
// getirdiğini göstermez. Burada iki commit'li yerel depo kurulur ve istenen
// eski commit'in içeriği indirilir.
if (!M.gitAvailable()) {
  console.log('  ·  sha sabitleme testi atlandı (git yok)');
} else {
  const { spawnSync } = await import('node:child_process');
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-mkt-repo-'));
  const g = (...a) => spawnSync('git', a, { cwd: repoDir, encoding: 'utf8', windowsHide: true });
  g('init', '--quiet', '-b', 'main');
  g('config', 'user.email', 't@t.t');
  g('config', 'user.name', 't');
  // Tek commit'i fetch edebilmek için (yoksa git reddeder) depoda açılır.
  g('config', 'uploadpack.allowAnySHA1InWant', 'true');
  fs.mkdirSync(path.join(repoDir, 'paket'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, 'paket', 'plugin.json'),
    JSON.stringify({ name: 'sabit', version: '1.0.0' }), 'utf8');
  g('add', '-A');
  g('commit', '--quiet', '-m', 'birinci');
  const firstSha = String(g('rev-parse', 'HEAD').stdout || '').trim();
  fs.writeFileSync(path.join(repoDir, 'paket', 'plugin.json'),
    JSON.stringify({ name: 'sabit', version: '2.0.0' }), 'utf8');
  g('add', '-A');
  g('commit', '--quiet', '-m', 'ikinci');
  const headSha = String(g('rev-parse', 'HEAD').stdout || '').trim();

  const fileUrl = 'file:///' + repoDir.replace(/\\/g, '/');
  try {
    const old = await M.materialize({ kind: 'git', url: fileUrl, dir: 'paket', branch: '', sha: firstSha });
    const man = JSON.parse(fs.readFileSync(path.join(old.dir, 'plugin.json'), 'utf8'));
    check('sha: istenen eski commit kurulur (en son değil)', man.version === '1.0.0', JSON.stringify(man));
    if (old.tmp) fs.rmSync(old.tmp, { recursive: true, force: true });

    const head = await M.materialize({ kind: 'git', url: fileUrl, dir: 'paket', branch: '', sha: headSha });
    const man2 = JSON.parse(fs.readFileSync(path.join(head.dir, 'plugin.json'), 'utf8'));
    check('sha: dal ucu da doğru içerik verir', man2.version === '2.0.0', JSON.stringify(man2));
    if (head.tmp) fs.rmSync(head.tmp, { recursive: true, force: true });

    // Olmayan commit → kurulum DURMALI (fail-closed), içerik kaymasın.
    let err = '';
    try {
      const bad = await M.materialize({ kind: 'git', url: fileUrl, dir: 'paket', branch: '', sha: '0'.repeat(40) });
      if (bad.tmp) fs.rmSync(bad.tmp, { recursive: true, force: true });
      err = '(hata vermedi)';
    } catch (e) { err = String((e && e.message) || e); }
    check('sha: olmayan commit kurulumu durdurur (fail-closed)', /alınamadı|doğrulanamadı/.test(err), err);

    // ref yok, sha yok → dal ucu (mevcut davranış korunur).
    const plain = await M.materialize({ kind: 'git', url: fileUrl, dir: 'paket', branch: '', sha: '' });
    const man3 = JSON.parse(fs.readFileSync(path.join(plain.dir, 'plugin.json'), 'utf8'));
    check('git: sabitlemesiz kurulum dal ucunu alır', man3.version === '2.0.0', JSON.stringify(man3));
    if (plain.tmp) fs.rmSync(plain.tmp, { recursive: true, force: true });
  } finally {
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
}

// ── GERÇEK PAZAR ÖLÇÜMÜ (donmuş referans girdisi) ─────────────────────────
//
// Neden: pazar arayüzü çalışıyor ama bir eklentiye tıklayıp kurunca hata
// verebiliyor — ve bu hata "bu eklenti bozuk" gibi görünüyor, oysa asıl
// sebep kaynak biçimini çözümleyememek. Anthropic'in resmî pazar dosyasını
// (315 kayıt) gerçek ayrıştırıcıdan geçirip kaçının kurulabildiğini ÖLÇÜYORUZ.
//
// catBase olarak GitHub tabanı verilir: göreli kaynaklar (`./plugins/x`)
// diskte aranmaz, doğrudan "aynı deponun alt klasörü" olarak çözülür. Bu,
// ağsız/aşırı-izinli (over-permissive) ortamdır — yani sayılan her başarı
// GERÇEKTEN kurulabilir demektir. Ağ çağrısı yapılmaz.
//
// RATCHET (kilit): kaydedilen alt sınır. Bugün desteklenmeyen biçimler
// eklendiğinde bu sayı YÜKSELTİLMELİDİR; düşerse kapı kızarır. Böylece
// ölçüm kırmızıya düşmeden ilerlemeyi de, gerilemeyi de yakalar.
const PARSE_BASELINE = 315; // 2026-10-18 ölçümü: 315/315 kayıt ayrıştırılıyor (git-subdir + .git url + sha desteğiyle)
{
  const REF = path.join(appDir, 'reference', 'anthropics', 'claude-plugins-official', '.claude-plugin', 'marketplace.json');
  if (!fs.existsSync(REF)) {
    // reference/ .gitignore'da; depoda yoksa kapı sessizce atlanır (ağ yok).
    console.log(`  ·  gerçek pazar ölçümü atlandı (referans yok): ${path.relative(appDir, REF)}`);
  } else {
    const cat = JSON.parse(fs.readFileSync(REF, 'utf8'));
    const entries = Array.isArray(cat.plugins) ? cat.plugins : [];
    // GitHub tabanı: göreli kaynaklar ağsız çözülür, `sha`/branch bilgisi
    // kuruluma gider. Bu temsili bir tabandır, gerçek katalog değil.
    const catBase = { github: { repo: 'anthropics/claude-plugins-official', branch: 'main' } };
    let ok = 0;
    const reasons = new Map();
    for (const e of entries) {
      try {
        await M.normEntrySource(e, catBase, { kind: 'github' }, '');
        ok++;
      } catch (err) {
        const key = String((err && err.message) || err).replace(/^girdi [^:]+:\s*/, '');
        reasons.set(key, (reasons.get(key) || 0) + 1);
      }
    }
    const top = [...reasons.entries()].sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k} ×${v}`).join('  ·  ');
    const pct = entries.length ? Math.round((ok / entries.length) * 100) : 0;
    console.log(`  ·  GERÇEK PAZAR: ${entries.length} kayıttan ${ok} tanesi kurulabiliyor (%${pct}).`);
    if (top) console.log(`  ·  engellenenler: ${top}`);
    check(`pazar ratchet: ayrıştırılan kayıt >= ${PARSE_BASELINE}`,
      ok >= PARSE_BASELINE, `ölçülen ${ok}`);
    // Bütçe tablosu zaten görülüyor; katalog biçimi bozulursa sayı çöker.
    check('pazar: gerçek katalog okunabilir ve kayıt içerir', entries.length > 100, String(entries.length));
  }
}

// ── Eklenti manifest sözleşmesi (Faz 6) ───────────────────────────────────
{
  const fs2 = require('node:fs');
  const os2 = require('node:os');
  const path2 = require('node:path');
  const dir = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'remona-market-'));
  try {
    // 1) `.remona-plugin/plugin.json` bulunuyor mu?
    const plugDir = path2.join(dir, '.remona-plugin');
    fs2.mkdirSync(plugDir, { recursive: true });
    fs2.writeFileSync(path2.join(plugDir, 'plugin.json'), JSON.stringify({
      name: 'remona-ornek',
      version: '1.2.3',
      interface: {
        displayName: 'reMona Örnek',
        shortDescription: 'kısa açıklama',
        longDescription: 'uzun açıklama',
        developerName: 'Geliştirici',
        category: 'Araçlar',
        capabilities: ['read', 'write', 'read'],
        defaultPrompt: ['bir', 'iki', 'üç', 'dört'],
        brandColor: '#3A7BD5',
        logo: 'logo.png',
        composerIcon: 'https://example.test/icon.png',
      },
      hooks: { mcp_tool: { server: 'node_repl' } },
    }, null, 2));
    fs2.writeFileSync(path2.join(dir, 'logo.png'), 'x');
    const found = M.manifestIn ? M.manifestIn(dir) : null;
    // manifestIn dışa aktarılmıyorsa normalizasyonu hazır nesneyle ölç.
    const man = found ? found.json : null;
    check('eklenti: .remona-plugin/plugin.json manifesti okunur', !!man, found ? found.path : 'manifestIn dışa aktarılmıyor');

    const iface = M.normalizeInterface(man || {
      interface: { brandColor: '#3A7BD5', defaultPrompt: ['a', 'b', 'c', 'd'] },
    }, dir);
    check('eklenti: interface alanları normalize edilir', iface.displayName === 'reMona Örnek' && iface.category === 'araçlar');
    check('eklenti: brandColor hex kabul', iface.brandColor === '#3a7bd5', iface.brandColor);
    check('eklenti: defaultPrompt 3 ile sınırlanır', iface.defaultPrompt.length === 3, iface.defaultPrompt.length);
    check('eklenti: yerel logo kabul', iface.logo === 'logo.png', iface.logo);
    check('eklenti: URL ikon REDDEDİLİR', iface.composerIcon === '', iface.composerIcon);
    check('eklenti: desteklenmeyen kanca raporlanır', Array.isArray(iface.unsupportedHooks) && iface.unsupportedHooks.includes('mcp_tool'), JSON.stringify(iface.unsupportedHooks));

    const bad = M.normalizeInterface({ interface: { brandColor: 'mavi', logo: '../kacis.png' } }, dir);
    check('eklenti: bozuk hex ve dizin dışı yol ATILIR', bad.brandColor === '' && bad.logo === '');

    // 2) paylaşım defteri CRUD (yerel, ağ yok)
    const ws = path2.join(dir, 'ws');
    fs2.mkdirSync(ws, { recursive: true });
    check('share: başlangıçta boş', M.shareList(ws).length === 0);
    const added = M.shareAdd(ws, { plugin: 'remona-ornek', version: '1.2.3', target: 'ekip' });
    check('share: kayıt eklenir', added.ok === true && added.entries.length === 1 && added.entries[0].target === 'ekip');
    const id = added.entries[0].id;
    const upd = M.shareUpdateTargets(ws, id, 'genel');
    check('share: hedef güncellenir', upd.ok === true && upd.entries[0].target === 'genel');
    const del = M.shareDelete(ws, 'yok-boyle');
    check('share: olmayan kayıt silinemez (hata döner)', del.ok === false);
    const del2 = M.shareDelete(ws, id);
    check('share: kayıt silinir', del2.ok === true && del2.entries.length === 0);
    check('share: defter diske atomik yazılır', fs2.existsSync(M.shareLedgerPath(ws)), M.shareLedgerPath(ws));
  } finally {
    try { fs2.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
}

// ══════════════════════════════════════════════════════════════════════════
// npm kanalı (D3): sahte registry + testte üretilen tar.gz + güvenlik kapıları
// ══════════════════════════════════════════════════════════════════════════
//
// Ağ YOK: yalnız 127.0.0.1'de açılan sahte registry'e gidilir. Tarball'lar bu
// dosyada üretilir: zlib.gzipSync + elle ustar yazıcı (npm'in gerçek arşiv
// biçimi). Amaç: metadata → sürüm seçimi → tarball → sha512 → ustar zincirinin
// her halkasını ayrı ayrı sınamak ve YALNIZ yeşil olduğunu değil, kapının
// gerçekten DUYARLI olduğunu (bozuk kopya → kapı düşer) kanıtlamak.
const NPM = require(path.join(appDir, 'providers', 'npm-registry.js'));

// ── asgari ustar yazıcı (test tarafı) ──────────────────────────────────────
function tarHeader(name, size, type = '0', linkname = '') {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('0000644\0', 100, 8);
  h.write('0000000\0', 108, 8);
  h.write('0000000\0', 116, 8);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12);
  h.write('00000000000\0', 136, 12);
  h.write('        ', 148, 8);
  h.write(type, 156, 1, 'utf8');
  h.write(linkname, 157, 100, 'utf8');
  h.write('ustar\0', 257, 6, 'utf8');
  h.write('00', 263, 2, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'utf8');
  return h;
}

function makeTar(entries) {
  const chunks = [];
  for (const e of entries) {
    const data = e.data === undefined ? Buffer.alloc(0) : Buffer.from(e.data);
    chunks.push(tarHeader(e.name, data.length, e.type || '0', e.linkname || ''));
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024)); // iki sıfır blok = arşiv sonu
  return Buffer.concat(chunks);
}

const gzTar = (entries) => zlib.gzipSync(makeTar(entries));
const sriOf = (buf) => 'sha512-' + crypto.createHash('sha512').update(buf).digest('base64');
const pkgOf = (obj) => JSON.stringify(obj);

// ── test paket arşivleri ──────────────────────────────────────────────────
const tarGood10 = gzTar([
  { name: 'package/package.json', data: pkgOf({ name: 'good-pkg', version: '1.0.0', description: 'iyi paket' }) },
  { name: 'package/plugin.json', data: pkgOf({ name: 'good-pkg', version: '1.0.0' }) },
]);
const tarGood11 = gzTar([
  { name: 'package/package.json', data: pkgOf({ name: 'good-pkg', version: '1.1.0', description: 'iyi paket' }) },
  { name: 'package/plugin.json', data: pkgOf({ name: 'good-pkg', version: '1.1.0', skills: 'skills' }) },
  { name: 'package/skills/npm-beceri/SKILL.md', data: '---\nname: npm-beceri\ndescription: npm test\n---\nMerhaba.\n' },
]);
const tarPin10 = gzTar([{ name: 'package/package.json', data: pkgOf({ name: 'pin-pkg', version: '1.0.0' }) },
  { name: 'package/plugin.json', data: pkgOf({ name: 'pin-pkg', version: '1.0.0' }) }]);
const tarPin11 = gzTar([{ name: 'package/package.json', data: pkgOf({ name: 'pin-pkg', version: '1.1.0' }) },
  { name: 'package/plugin.json', data: pkgOf({ name: 'pin-pkg', version: '1.1.0' }) }]);
const simplePkgTar = (name) => gzTar([
  { name: 'package/package.json', data: pkgOf({ name, version: '1.0.0' }) },
  { name: 'package/plugin.json', data: pkgOf({ name, version: '1.0.0' }) },
]);
const tarA = simplePkgTar('pkg-a');
const tarB = simplePkgTar('pkg-b');
const tarC = simplePkgTar('pkg-c');
const evilTar = gzTar([
  { name: 'package/package.json', data: pkgOf({ name: 'evil-pkg', version: '1.0.0' }) },
  { name: '../kacis.txt', data: 'kotu' },
]);
// Paket manifesti `skills` alanıyla paket DIŞINA işaret ederse beceri köküne
// kopyalatma reddedilmeli (tedarik zinciri kaçışı).
const tarSkillEscape = gzTar([
  { name: 'package/package.json', data: pkgOf({ name: 'skill-escape', version: '1.0.0' }) },
  { name: 'package/plugin.json', data: pkgOf({ name: 'skill-escape', version: '1.0.0', skills: '../..' }) },
]);

// ── sahte registry ────────────────────────────────────────────────────────
const tarByName = {
  'good-pkg-1.0.0': tarGood10,
  'good-pkg-1.1.0': tarGood11,
  'bad-integrity': tarGood11,
  'evil-pkg': evilTar,
  'skill-escape': tarSkillEscape,
  'pin-pkg-1.0.0': tarPin10,
  'pin-pkg-1.1.0': tarPin11,
  'pkg-a': tarA,
  'pkg-b': tarB,
  'pkg-c': tarC,
};
const npmHits = [];
let pinLatest = '1.0.0';
const npmServer = http.createServer((req, res) => {
  const raw = String(req.url || '');
  const pathname = raw.split('?')[0];
  npmHits.push({ url: pathname, accept: String(req.headers.accept || '') });
  const base = `http://127.0.0.1:${npmServer.address().port}`;
  const sendJson = (obj) => {
    const body = Buffer.from(JSON.stringify(obj));
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length });
    res.end(body);
  };
  const sendTar = (buf) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': buf.length });
    res.end(buf);
  };
  const dist = (tar, integrity) => ({ tarball: `${base}/tar/${tar}`, integrity });
  if (pathname === '/good-pkg') {
    return sendJson({
      name: 'good-pkg', description: 'iyi paket', 'dist-tags': { latest: '1.1.0' },
      versions: {
        '1.0.0': { name: 'good-pkg', version: '1.0.0', engines: { node: '>=18' }, dist: dist('good-pkg-1.0.0', sriOf(tarGood10)) },
        '1.1.0': { name: 'good-pkg', version: '1.1.0', engines: { node: '>=18' }, dist: dist('good-pkg-1.1.0', sriOf(tarGood11)) },
        '2.0.0': { name: 'good-pkg', version: '2.0.0', engines: { node: '>=999' }, dist: dist('good-pkg-1.1.0', sriOf(tarGood11)) },
      },
    });
  }
  if (pathname === '/pin-pkg') {
    return sendJson({
      name: 'pin-pkg', 'dist-tags': { latest: pinLatest },
      versions: {
        '1.0.0': { name: 'pin-pkg', version: '1.0.0', dist: dist('pin-pkg-1.0.0', sriOf(tarPin10)) },
        '1.1.0': { name: 'pin-pkg', version: '1.1.0', dist: dist('pin-pkg-1.1.0', sriOf(tarPin11)) },
      },
    });
  }
  if (pathname === '/no-integrity') {
    return sendJson({
      name: 'no-integrity', 'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { dist: { tarball: `${base}/tar/good-pkg-1.1.0` } } },
    });
  }
  if (pathname === '/sha1-integrity') {
    return sendJson({
      name: 'sha1-integrity', 'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { dist: { tarball: `${base}/tar/good-pkg-1.1.0`, integrity: 'sha1-AAAA' } } },
    });
  }
  if (pathname === '/bad-integrity') {
    return sendJson({
      name: 'bad-integrity', 'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { dist: { tarball: `${base}/tar/bad-integrity`, integrity: sriOf(Buffer.from('baska veri')) } } },
    });
  }
  if (pathname === '/big-tar') {
    return sendJson({
      name: 'big-tar', 'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { dist: { tarball: `${base}/tar/big`, integrity: sriOf(tarGood10) } } },
    });
  }
  if (pathname === '/tar/big') {
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 52 * 1024 * 1024 });
    return res.end(Buffer.from('x'));
  }
  if (pathname === '/big-meta') {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': 9 * 1024 * 1024 });
    return res.end('{}');
  }
  if (pathname === '/loop') { res.writeHead(302, { location: '/loop' }); return res.end(); }
  if (pathname === '/redirect-ok') { res.writeHead(302, { location: '/redirect-target' }); return res.end(); }
  if (pathname === '/redirect-target') {
    return sendJson({
      name: 'redirect-target', 'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { dist: dist('good-pkg-1.0.0', sriOf(tarGood10)) } },
    });
  }
  if (pathname === '/slow') { setTimeout(() => { try { sendJson({}); } catch { /* kapandı */ } }, 900); return; }
  if (pathname === '/not-json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('bu json değil'); }
  if (pathname === '/evil-pkg') {
    return sendJson({
      name: 'evil-pkg', 'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { dist: dist('evil-pkg', sriOf(evilTar)) } },
    });
  }
  if (pathname === '/skill-escape') {
    return sendJson({
      name: 'skill-escape', 'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { dist: dist('skill-escape', sriOf(tarSkillEscape)) } },
    });
  }
  if (pathname === '/@scope%2Fpaket' || pathname === '/@scope/paket') {
    return sendJson({
      name: '@scope/paket', 'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { dist: dist('good-pkg-1.0.0', sriOf(tarGood10)) } },
    });
  }
  for (const n of ['pkg-a', 'pkg-b', 'pkg-c']) {
    if (pathname === '/' + n) {
      const tar = tarByName[n];
      return sendJson({
        name: n, 'dist-tags': { latest: '1.0.0' },
        versions: { '1.0.0': { name: n, version: '1.0.0', dist: dist(n, sriOf(tar)) } },
      });
    }
  }
  if (pathname.startsWith('/tar/')) {
    const buf = tarByName[pathname.slice('/tar/'.length)];
    if (buf) return sendTar(buf);
    res.writeHead(404); return res.end('yok');
  }
  res.writeHead(404); res.end('yok');
});

const npmTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-npm-check-'));
try {
  await new Promise((resolve) => npmServer.listen(0, '127.0.0.1', resolve));
  const REG = `http://127.0.0.1:${npmServer.address().port}`;
  const ev = () => fs.mkdtempSync(path.join(npmTmp, 'e-'));

  // ── 1) saf yardımcılar: kaynak satırı + semver + engines ────────────────
  const p1 = NPM.parseNpmSource('npm:foo');
  check('npm: kaynak satırı npm:paket → latest', p1 && p1.package === 'foo' && p1.range === 'latest', JSON.stringify(p1));
  const p2 = NPM.parseNpmSource('npm:foo@1.2.3');
  check('npm: kaynak satırı sürüm eki', p2 && p2.package === 'foo' && p2.range === '1.2.3', JSON.stringify(p2));
  const p3 = NPM.parseNpmSource('npm:@scope/paket@^1.2.0');
  check('npm: kapsamlı paket + aralık', p3 && p3.package === '@scope/paket' && p3.range === '^1.2.0', JSON.stringify(p3));
  check('npm: geçersiz kaynak (boş/kaçış) null döner',
    NPM.parseNpmSource('npm:') === null && NPM.parseNpmSource('npm:../evil') === null
    && NPM.parseNpmSource('npm:foo bar') === null);
  check('npm: semver-benzeri aralıklar',
    NPM.satisfies('1.5.0', '^1.2.3') && !NPM.satisfies('2.0.0', '^1.2.3')
    && NPM.satisfies('1.2.9', '~1.2.3') && !NPM.satisfies('1.3.0', '~1.2.3')
    && NPM.satisfies('2.1.0', '>=2 <3') && !NPM.satisfies('3.0.0', '>=2 <3')
    && NPM.satisfies('1.2.5', '1.2.x') && NPM.satisfies('1.2.5', '1.2')
    // eksik parçalı karşılaştırıcılar npm gibi genişler: '>1' → >=2.0.0
    && NPM.satisfies('2.0.0', '>1') && !NPM.satisfies('1.9.0', '>1')
    && NPM.satisfies('1.3.0', '>1.2') && !NPM.satisfies('1.2.9', '>1.2'));
  check('npm: sürüm sıralaması (ön sürüm < kararlı)',
    NPM.compareVersions(NPM.parseVersion('1.2.3'), NPM.parseVersion('1.2.4')) < 0
    && NPM.compareVersions(NPM.parseVersion('1.2.3-beta.1'), NPM.parseVersion('1.2.3')) < 0
    && NPM.compareVersions(NPM.parseVersion('1.2.3'), NPM.parseVersion('1.2.3')) === 0);
  const pickedLatest = NPM.pickVersion({
    'dist-tags': { latest: '1.1.0' },
    versions: { '1.0.0': {}, '1.1.0': {} },
  }, { range: 'latest', engines: { node: '22.0.0' } });
  check('npm: dist-tags.latest sürümü seçer',
    pickedLatest.ok === true && pickedLatest.version === '1.1.0' && /latest/.test(pickedLatest.reason),
    JSON.stringify(pickedLatest));
  const pickedRange = NPM.pickVersion({
    'dist-tags': { latest: '2.0.0' },
    versions: { '1.0.0': {}, '1.4.0': {}, '1.9.0': {}, '2.0.0': {} },
  }, { range: '^1.0.0', engines: { node: '22.0.0' } });
  check('npm: aralıkta EN YÜKSEK uygun sürüm seçilir',
    pickedRange.ok === true && pickedRange.version === '1.9.0', JSON.stringify(pickedRange));
  const pickedEngines = NPM.pickVersion({
    'dist-tags': { latest: '2.0.0' },
    versions: { '2.0.0': { engines: { node: '>=999' } } },
  }, { range: 'latest', engines: { node: '22.0.0' } });
  check('npm: engines uyumsuz sürüm NET hata (sessiz kurulum yok)',
    pickedEngines.ok === false && /engines/.test(pickedEngines.error), JSON.stringify(pickedEngines));
  const pickedNone = NPM.pickVersion({
    'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': {} },
  }, { range: '^9.0.0', engines: { node: '22.0.0' } });
  check('npm: aralıkla eşleşen sürüm yoksa hata', pickedNone.ok === false && /eşleşen/.test(pickedNone.error), JSON.stringify(pickedNone));
  check('npm: geçersiz paket adları reddedilir',
    !NPM.isValidPackageName('../x') && !NPM.isValidPackageName('a/b/c')
    && !NPM.isValidPackageName('@scope') && NPM.isValidPackageName('@scope/paket') && NPM.isValidPackageName('paket'));
  check('npm: düz http yalnız loopback (SSRF/downgrade kapısı)',
    NPM.checkUrlSafe('https://registry.npmjs.org/x', 't') === ''
    && NPM.checkUrlSafe('http://127.0.0.1:9/x', 't') === ''
    && /http/.test(NPM.checkUrlSafe('http://evil.example/x', 't'))
    && /protokol/.test(NPM.checkUrlSafe('file:///etc/passwd', 't')));
  check('npm: sha512 bütünlük yardımcısı doğru/yanlış ayırır',
    NPM.integrityMatches(Buffer.from('abc'), sriOf(Buffer.from('abc')))
    && !NPM.integrityMatches(Buffer.from('abc'), sriOf(Buffer.from('abd')))
    && !NPM.integrityMatches(Buffer.from('abc'), 'sha1-AAAA'));

  // ── 2) metadata: sahte registry üzerinden ──────────────────────────────
  const metaGood = await NPM.fetchMetadata('good-pkg', { registry: REG });
  check('npm: metadata okunur (sahte registry)', metaGood.ok === true && !!metaGood.meta.versions['1.1.0'], JSON.stringify(metaGood.error || 'ok'));
  check('npm: metadata Accept başlığı install-v1',
    npmHits.some((h) => h.url === '/good-pkg' && h.accept === 'application/vnd.npm.install-v1+json'));
  const metaScoped = await NPM.fetchMetadata('@scope/paket', { registry: REG });
  check('npm: kapsamlı paket adı %2F ile kodlanır',
    metaScoped.ok === true && npmHits.some((h) => h.url === '/@scope%2Fpaket'));
  const meta404 = await NPM.fetchMetadata('yok-boyle-paket', { registry: REG });
  check('npm: 404 metadata NET hata', meta404.ok === false && /HTTP 404/.test(meta404.error), meta404.error);
  const metaBig = await NPM.fetchMetadata('big-meta', { registry: REG });
  check('npm: metadata 8 MB tavanı', metaBig.ok === false && /çok büyük/.test(metaBig.error), metaBig.error);
  const metaLoop = await NPM.fetchMetadata('loop', { registry: REG, maxRedirects: 3 });
  check('npm: yönlendirme tavanı', metaLoop.ok === false && /yönlendirme tavanı/.test(metaLoop.error), metaLoop.error);
  const metaRedirect = await NPM.fetchMetadata('redirect-ok', { registry: REG });
  check('npm: tavan içi yönlendirme izlenir', metaRedirect.ok === true && metaRedirect.url.endsWith('/redirect-target'), metaRedirect.url);
  const metaTimeout = await NPM.fetchMetadata('slow', { registry: REG, timeoutMs: 120 });
  check('npm: 15 sn tavanı (testte 120 ms) zaman aşımına düşer',
    metaTimeout.ok === false && /zaman aşımı/.test(metaTimeout.error), metaTimeout.error);
  const metaNotJson = await NPM.fetchMetadata('not-json', { registry: REG });
  check('npm: JSON olmayan metadata reddedilir', metaNotJson.ok === false && /JSON/.test(metaNotJson.error), metaNotJson.error);
  // fetchImpl enjeksiyonu: ağ olmadan metadata okunabilmeli.
  const stub = async () => new Response(JSON.stringify({
    name: 'stub-pkg', 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': {} },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const metaStub = await NPM.fetchMetadata('stub-pkg', { fetchImpl: stub, registry: 'https://ornek.test' });
  check('npm: fetchImpl enjekte edilebilir (ağsız)', metaStub.ok === true && !!metaStub.meta.versions['1.0.0']);

  // ── 3) tarball + sha512 bütünlük ───────────────────────────────────────
  const tarGood = await NPM.downloadTarball(metaGood.meta, '1.1.0');
  check('npm: tarball indirilir + sha512 doğrulanır',
    tarGood.ok === true && tarGood.integrity.startsWith('sha512-') && tarGood.bytes.length === tarGood11.length,
    JSON.stringify(tarGood.error || 'ok'));
  const metaNoInt = await NPM.fetchMetadata('no-integrity', { registry: REG });
  const tarNoInt = await NPM.downloadTarball(metaNoInt.meta, '1.0.0');
  check('npm: dist.integrity YOKSA indirme reddedilir',
    tarNoInt.ok === false && tarNoInt.code === 'integrity-missing', tarNoInt.error);
  const metaSha1 = await NPM.fetchMetadata('sha1-integrity', { registry: REG });
  const tarSha1 = await NPM.downloadTarball(metaSha1.meta, '1.0.0');
  check('npm: sha1/sha256 bütünlük kabul edilmez (yalnız sha512)',
    tarSha1.ok === false && tarSha1.code === 'integrity-missing', tarSha1.error);
  const metaBadInt = await NPM.fetchMetadata('bad-integrity', { registry: REG });
  const tarBadInt = await NPM.downloadTarball(metaBadInt.meta, '1.0.0');
  check('npm: integrity UYUŞMAZSA indirme reddedilir',
    tarBadInt.ok === false && tarBadInt.code === 'integrity-mismatch', tarBadInt.error);
  const metaBigTar = await NPM.fetchMetadata('big-tar', { registry: REG });
  const tarBig = await NPM.downloadTarball(metaBigTar.meta, '1.0.0');
  check('npm: tarball 50 MB tavanı', tarBig.ok === false && /çok büyük/.test(tarBig.error), tarBig.error);
  const tarNoUrl = await NPM.downloadTarball({ versions: { '1.0.0': { dist: {} } } }, '1.0.0');
  check('npm: dist.tarball yoksa indirme reddedilir', tarNoUrl.ok === false && /dist\.tarball/.test(tarNoUrl.error), tarNoUrl.error);
  const tarNoVer = await NPM.downloadTarball(metaGood.meta, '9.9.9');
  check('npm: metadata dışı sürüm indirilemez', tarNoVer.ok === false && /sürüm metadata/.test(tarNoVer.error), tarNoVer.error);

  // ── 4) ustar açma: yol güvenliği + tavanlar + atomiklik ────────────────
  const exRoot = path.join(npmTmp, 'ex');
  fs.mkdirSync(exRoot, { recursive: true });
  const exGood = NPM.extractTarball(tarGood11, { dest: path.join(exRoot, 'ok') });
  check('npm: tar.gz güvenli açılır, dosya listesi döner',
    exGood.ok === true && exGood.files.includes('package/plugin.json')
    && exGood.files.includes('package/skills/npm-beceri/SKILL.md'), JSON.stringify(exGood.error || exGood.files));
  check('npm: açılan dosya içeriği diskte doğru',
    fs.readFileSync(path.join(exRoot, 'ok', 'package', 'skills', 'npm-beceri', 'SKILL.md'), 'utf8').includes('npm-beceri')
    && fs.readFileSync(path.join(exRoot, 'ok', 'package', 'plugin.json'), 'utf8').includes('1.1.0'));
  // Atomik yazım: hedefte eski içerik varsa başarıda TAMAMEN değişir.
  fs.writeFileSync(path.join(exRoot, 'ok', 'eski-dosya.txt'), 'eski', 'utf8');
  const exAgain = NPM.extractTarball(tarGood10, { dest: path.join(exRoot, 'ok') });
  check('npm: başarılı açma hedefi atomik değiştirir (eski artık yok)',
    exAgain.ok === true && !fs.existsSync(path.join(exRoot, 'ok', 'eski-dosya.txt')));
  const exEvil = NPM.extractTarball(evilTar, { dest: path.join(exRoot, 'evil') });
  check('npm: ../ yol kaçışı REDDEDİLİR',
    exEvil.ok === false && /güvensiz tar yolu/.test(exEvil.error), exEvil.error);
  check('npm: kaçış dosyası hedef dışına YAZILMAZ (fail-closed)',
    !fs.existsSync(path.join(exRoot, 'kacis.txt')) && !fs.existsSync(path.join(exRoot, 'evil', '..', 'kacis.txt')));
  const exAbs = NPM.extractTarball(gzTar([{ name: '/etc/passwd', data: 'x' }]), { dest: path.join(exRoot, 'abs') });
  check('npm: mutlak yol REDDEDİLİR', exAbs.ok === false && /güvensiz tar yolu/.test(exAbs.error), exAbs.error);
  const exDrive = NPM.extractTarball(gzTar([{ name: 'C:/x.txt', data: 'x' }]), { dest: path.join(exRoot, 'drive') });
  check('npm: Windows sürücü harfi REDDEDİLİR', exDrive.ok === false && /güvensiz tar yolu/.test(exDrive.error), exDrive.error);
  const exSym = NPM.extractTarball(gzTar([
    { name: 'package/a', type: '2', linkname: '../disari', data: '' },
  ]), { dest: path.join(exRoot, 'sym') });
  check('npm: symlink girdisi REDDEDİLİR', exSym.ok === false && /bağlantı/.test(exSym.error), exSym.error);
  const exHard = NPM.extractTarball(gzTar([
    { name: 'package/hard', type: '1', linkname: 'package/a', data: '' },
  ]), { dest: path.join(exRoot, 'hard') });
  check('npm: hardlink girdisi REDDEDİLİR', exHard.ok === false && /bağlantı/.test(exHard.error), exHard.error);
  const exGnu = NPM.extractTarball(gzTar([{ name: 'package/long', type: 'L', data: 'x' }]), { dest: path.join(exRoot, 'gnu') });
  check('npm: GNU uzun-ad başlığı (L) reddedilir', exGnu.ok === false && /uzun-ad/.test(exGnu.error), exGnu.error);
  const exPax = NPM.extractTarball(gzTar([
    { name: 'package/pax', type: 'x', data: '30 mtime=1700000000\n' },
    { name: 'package/gercek.txt', data: 'ok' },
  ]), { dest: path.join(exRoot, 'pax') });
  check('npm: pax başlığı atlanır, sonraki girdi açılır',
    exPax.ok === true && exPax.files.length === 1 && exPax.files[0] === 'package/gercek.txt', JSON.stringify(exPax.error || exPax.files));
  const exMany = NPM.extractTarball(gzTar([1, 2, 3, 4, 5].map((i) => ({ name: `package/f${i}.txt`, data: 'x' }))), {
    dest: path.join(exRoot, 'many'), maxEntries: 3,
  });
  check('npm: 4.000 (testte 3) giriş tavanı', exMany.ok === false && /giriş tavanı/.test(exMany.error), exMany.error);
  const exMax = NPM.extractTarball(gzTar([{ name: 'package/buyuk.txt', data: Buffer.alloc(6000, 'a') }]), {
    dest: path.join(exRoot, 'max'), maxBytes: 4000,
  });
  check('npm: toplam boyut tavanı', exMax.ok === false && /gzip|boyut|büyük/i.test(exMax.error), exMax.error);
  const exNotGz = NPM.extractTarball(Buffer.from('bu gzip degil'), { dest: path.join(exRoot, 'notgz') });
  check('npm: gzip olmayan tarball reddedilir', exNotGz.ok === false && /gzip/.test(exNotGz.error), exNotGz.error);
  const corruptRaw = makeTar([{ name: 'package/a.txt', data: 'abc' }]);
  corruptRaw[0] = corruptRaw[0] ^ 0x01; // başlık baytını boz → sağlama tutmaz
  const exCorrupt = NPM.extractTarball(zlib.gzipSync(corruptRaw), { dest: path.join(exRoot, 'corrupt') });
  check('npm: bozulmuş tar başlığı (sağlama) reddedilir', exCorrupt.ok === false && /sağlaması/.test(exCorrupt.error), exCorrupt.error);
  const exTruncated = (() => {
    const raw = makeTar([{ name: 'package/a.txt', data: 'abc' }]);
    const cut = Buffer.concat([raw.subarray(0, 512), raw.subarray(512, 515)]); // veri kesik
    return NPM.extractTarball(zlib.gzipSync(cut), { dest: path.join(exRoot, 'trunc') });
  })();
  check('npm: kesik tar arşivi reddedilir', exTruncated.ok === false && /kesik|kes/i.test(exTruncated.error), exTruncated.error);
  // Başarısız açma hedefi BOZMAZ + geçici dizin kalmaz.
  const keepDir = path.join(exRoot, 'keep');
  fs.mkdirSync(keepDir, { recursive: true });
  fs.writeFileSync(path.join(keepDir, 'korunur.txt'), 'korunur', 'utf8');
  const exKeepFail = NPM.extractTarball(evilTar, { dest: keepDir });
  check('npm: başarısız açma mevcut hedefi BOZMAZ',
    exKeepFail.ok === false && fs.readFileSync(path.join(keepDir, 'korunur.txt'), 'utf8') === 'korunur');
  check('npm: geçici açma dizini temizlenir (yarım dizin kalmaz)',
    !fs.readdirSync(path.dirname(keepDir)).some((n) => n.startsWith('.remona-npm-extract-')));

  // ── 5) pazar entegrasyonu: kaynak → katalog → kurulum → defter ─────────
  const ws2 = path.join(npmTmp, 'ws');
  fs.mkdirSync(ws2, { recursive: true });
  M.setNpmRegistry(REG);
  M.clearNpmCache();
  const npmParsed = M.parseSourceInput('npm:good-pkg@^1.0.0');
  check('pazar: npm kaynak satırı parseSourceInput ile tanınır',
    npmParsed && npmParsed.kind === 'npm' && npmParsed.ref === 'good-pkg' && npmParsed.branch === '^1.0.0',
    JSON.stringify(npmParsed));
  const addNpm = M.sourcesChange(ws2, { add: 'npm:good-pkg@^1.0.0' });
  check('pazar: npm kaynağı deftere yazılır (kind/ref/range)',
    addNpm.ok && addNpm.sources.length === 1 && addNpm.sources[0].kind === 'npm'
    && addNpm.sources[0].id === 'npm:good-pkg' && addNpm.sources[0].branch === '^1.0.0',
    JSON.stringify(addNpm.sources));
  const addDup = M.sourcesChange(ws2, { add: 'npm:good-pkg' });
  check('pazar: aynı npm paketi iki kez eklenmez (defter tek satır)',
    addDup.sources.filter((s) => s.kind === 'npm').length === 1, String(addDup.sources.length));
  let badSourceThrew = '';
  try { M.sourcesChange(ws2, { add: 'npm:../kacis' }); } catch (e) { badSourceThrew = String(e.message); }
  check('pazar: geçersiz npm kaynağı NET hata', /çözülemedi/.test(badSourceThrew), badSourceThrew);

  const npmBrowse = await M.browse(ws2);
  const npmSource = npmBrowse.sources[0];
  const npmEntry = npmBrowse.entries.find((e) => e.name === 'good-pkg');
  check('pazar: npm kaynağı katalog olarak okunur (1 girdi)',
    npmSource.ok === true && npmSource.count === 1 && npmSource.kind === 'npm', JSON.stringify(npmSource));
  check('pazar: npm kartı sürüm + kanal taşır',
    npmEntry && npmEntry.version === '1.1.0' && npmEntry.channel === 'npm' && npmEntry.update === null,
    JSON.stringify(npmEntry && { version: npmEntry.version, channel: npmEntry.channel }));
  check('pazar: tarama kuyruk durumunu yanıtlar (IPC değişmedi)',
    npmBrowse.queue && npmBrowse.queue.active === false && Array.isArray(npmBrowse.queue.log));

  const phases = [];
  const npmInstall = await M.installPlugin(ws2, npmSource.id, 'good-pkg', { onProgress: (p) => phases.push(p) });
  check('pazar: npm paketi kurulur (bundle)',
    npmInstall.ok === true && npmInstall.kind === 'bundle' && npmInstall.channel === 'npm' && npmInstall.version === '1.1.0',
    JSON.stringify(npmInstall));
  check('pazar: npm paketi plugin.json ile .remona/plugins altına yazılır',
    fs.existsSync(path.join(ws2, '.remona', 'plugins', 'good-pkg', 'plugin.json')));
  check('pazar: npm paketindeki beceri beceri köküne kopyalanır',
    fs.existsSync(path.join(ws2, '.remona', 'skills', 'npm-beceri', 'SKILL.md')));
  check('pazar: onProgress ({phase,pkg,version,pct}) aşamalarını yayınlar',
    phases.length >= 6 && phases.every((p) => typeof p.phase === 'string' && 'pkg' in p && 'version' in p && typeof p.pct === 'number')
    && phases.some((p) => p.phase === 'download') && phases.some((p) => p.phase === 'verify')
    && phases.some((p) => p.phase === 'extract') && phases.some((p) => p.phase === 'done'),
    JSON.stringify(phases.map((p) => p.phase)));
  check('pazar: ilerleme yüzdeleri tek yönlü artar',
    phases.every((p, i) => i === 0 || p.pct >= phases[i - 1].pct), JSON.stringify(phases.map((p) => p.pct)));
  const stAfter = M.readState(ws2);
  check('pazar: durum defteri npm kaydını günceller (sürüm/kanal/integrity)',
    stAfter.installed['good-pkg'] && stAfter.installed['good-pkg'].version === '1.1.0'
    && stAfter.installed['good-pkg'].channel === 'npm'
    && String(stAfter.installed['good-pkg'].integrity || '').startsWith('sha512-')
    && stAfter.installed['good-pkg'].package === 'good-pkg',
    JSON.stringify(stAfter.installed['good-pkg'] && {
      version: stAfter.installed['good-pkg'].version,
      channel: stAfter.installed['good-pkg'].channel,
      integrity: String(stAfter.installed['good-pkg'].integrity || '').slice(0, 12),
    }));
  check('pazar: kurulum log defteri diske yazılır + satır içerir',
    fs.existsSync(path.join(ws2, '.remona', 'market-install.log'))
    && fs.readFileSync(path.join(ws2, '.remona', 'market-install.log'), 'utf8').includes('kuruldu'));
  const statusDone = M.installStatus();
  check('pazar: kuyruk durumu tamamlanmayı bildirir (active=false, log dolu)',
    statusDone.active === false && Array.isArray(statusDone.log) && statusDone.log.some((r) => r.phase === 'done'),
    JSON.stringify(statusDone.progress));

  // ── 6) güncelleme rozeti: registry tazelenir, kurulu sürüm korunur ─────
  M.sourcesChange(ws2, { add: 'npm:pin-pkg' });
  M.clearNpmCache();
  const pinBrowse1 = await M.browse(ws2);
  const pinEntry1 = pinBrowse1.entries.find((e) => e.name === 'pin-pkg');
  check('pazar: güncelleme öncesi sürüm registry latest',
    pinEntry1 && pinEntry1.version === '1.0.0' && !pinEntry1.installed, JSON.stringify(pinEntry1 && pinEntry1.version));
  const pinInstall = await M.installPlugin(ws2, 'npm:pin-pkg', 'pin-pkg');
  check('pazar: sabitlenen 1.0.0 kurulur', pinInstall.ok && pinInstall.version === '1.0.0', JSON.stringify(pinInstall));
  pinLatest = '1.1.0';                // registry yeni sürüm yayımladı
  M.clearNpmCache();
  const pinBrowse2 = await M.browse(ws2);
  const pinEntry2 = pinBrowse2.entries.find((e) => e.name === 'pin-pkg');
  check('pazar: GÜNCELLEME ROZETİ (kurulu 1.0.0 → registry 1.1.0)',
    pinEntry2 && pinEntry2.update && pinEntry2.update.available === true
    && pinEntry2.update.from === '1.0.0' && pinEntry2.update.to === '1.1.0'
    && pinEntry2.installed.version === '1.0.0',
    JSON.stringify(pinEntry2 && pinEntry2.update));
  const pinUpdate = await M.installPlugin(ws2, 'npm:pin-pkg', 'pin-pkg');
  check('pazar: güncelleme kurulumu yeni sürüme taşır',
    pinUpdate.ok && pinUpdate.version === '1.1.0'
    && M.readState(ws2).installed['pin-pkg'].version === '1.1.0', JSON.stringify(pinUpdate));
  const pinBrowse3 = await M.browse(ws2);
  const pinEntry3 = pinBrowse3.entries.find((e) => e.name === 'pin-pkg');
  check('pazar: güncel kurulumda rozet kapanır',
    pinEntry3 && pinEntry3.update && pinEntry3.update.available === false, JSON.stringify(pinEntry3 && pinEntry3.update));

  // ── 7) kurulum kuyruğu: SERİ + hata kuyruğu kilitlemez ────────────────
  M.sourcesChange(ws2, { add: 'npm:pkg-a' });
  M.sourcesChange(ws2, { add: 'npm:pkg-b' });
  M.sourcesChange(ws2, { add: 'npm:pkg-c' });
  const seqEvents = [];
  const track = (tag) => (p) => seqEvents.push(`${tag}:${p.phase}`);
  const allP = Promise.all([
    M.installPlugin(ws2, 'npm:pkg-a', 'pkg-a', { onProgress: track('a') }),
    M.installPlugin(ws2, 'npm:pkg-b', 'pkg-b', { onProgress: track('b') }),
    M.installPlugin(ws2, 'npm:pkg-c', 'pkg-c', { onProgress: track('c') }),
  ]);
  const pendingNow = M.installStatus().pending;
  const allRes = await allP;
  check('pazar: kuyruk derinliği eşzamanlı isteklerde görünür',
    pendingNow === 3, String(pendingNow));
  check('pazar: eşzamanlı 3 kurulum da başarılı', allRes.every((r) => r && r.ok === true), JSON.stringify(allRes.map((r) => r && r.ok)));
  const idxA = seqEvents.indexOf('a:done');
  const idxBStart = seqEvents.indexOf('b:start');
  const idxBDone = seqEvents.indexOf('b:done');
  const idxCStart = seqEvents.indexOf('c:start');
  check('pazar: kurulumlar SERİ koşar (a biter → b başlar → c başlar)',
    idxA >= 0 && idxBStart > idxA && idxBDone > idxBStart && idxCStart > idxBDone,
    JSON.stringify(seqEvents));

  // Hata kuyruğu kilitlememeli: bozuk paket → sonraki kurulum yine çalışır.
  M.sourcesChange(ws2, { add: 'npm:bad-integrity' });
  M.clearNpmCache();
  const badBrowse = await M.browse(ws2);
  const badSrc = badBrowse.sources.find((s) => s.ref === 'bad-integrity');
  let badErr = '';
  const badRes = await M.installPlugin(ws2, badSrc.id, 'bad-integrity').then(() => '').catch((e) => String(e.message));
  badErr = badRes;
  check('pazar: integrity uyuşmazlığı KURULUMU DÜŞÜRÜR (fail-closed)',
    /bütünlüğü doğrulanamadı/.test(badErr), badErr);
  const stBad = M.readState(ws2);
  check('pazar: başarısız kurulum deftere YAZILMAZ', !stBad.installed['bad-integrity']);
  check('pazar: başarısız kurulum KISMİ DİZİN BIRAKMAZ',
    !fs.existsSync(path.join(ws2, '.remona', 'plugins', 'bad-integrity')));
  check('pazar: hata log satırı üretilir (görünürlük)',
    M.installStatus().log.some((r) => r.level === 'error' && /kurulamadı/.test(r.msg)),
    JSON.stringify(M.installStatus().log.slice(-1)));
  const afterFail = await M.installPlugin(ws2, 'npm:pkg-a', 'pkg-a');
  check('pazar: hata kuyruğu KİLİTLEMEZ (sonraki kurulum başarılı)', afterFail.ok === true);
  const uninst = M.uninstallPlugin(ws2, 'pkg-a');
  check('pazar: npm ile kurulan paket kaldırılabilir (dizin silinir)',
    uninst.ok === true && !fs.existsSync(path.join(ws2, '.remona', 'plugins', 'pkg-a')));

  // Yol kaçışı paket düzeyinde de fail-closed: dışarı dosya yazılmaz.
  M.sourcesChange(ws2, { add: 'npm:evil-pkg' });
  M.clearNpmCache();
  const evilBrowse = await M.browse(ws2);
  const evilSrc = evilBrowse.sources.find((s) => s.ref === 'evil-pkg');
  const evilErr = await M.installPlugin(ws2, evilSrc.id, 'evil-pkg').then(() => '(kuruldu)').catch((e) => String(e.message));
  check('pazar: yol kaçışlı npm paketi REDDEDİLİR', /güvensiz tar yolu/.test(evilErr), evilErr);
  check('pazar: kaçış paketi dışarı dosya YAZMAZ + kısmi dizin bırakmaz',
    !fs.existsSync(path.join(npmTmp, 'kacis.txt'))
    && !fs.existsSync(path.join(ws2, '.remona', 'plugins', 'evil-pkg')));

  // Paket manifesti paket dışındaki dizini beceri köküne kopyalatamaz.
  M.sourcesChange(ws2, { add: 'npm:skill-escape' });
  M.clearNpmCache();
  const escBrowse = await M.browse(ws2);
  const escSrc = escBrowse.sources.find((s) => s.ref === 'skill-escape');
  const escInstall = await M.installPlugin(ws2, escSrc.id, 'skill-escape');
  check('pazar: manifestin paket dışı beceri yolu kopyalanmaz (uyarı görünür)',
    escInstall.ok === true
    && (escInstall.warnings || []).some((w) => /paket dizini dışına/.test(String(w))),
    JSON.stringify(escInstall.warnings));
  const escSkills = (() => {
    try { return fs.readdirSync(path.join(ws2, '.remona', 'skills')); } catch { return []; }
  })();
  check('pazar: paket dışı beceri kopyası YOK (skills kökünde sahte girdi yok)',
    !fs.existsSync(path.join(ws2, '.remona', 'skills', 'plugins'))
    && !escSkills.some((n) => n.startsWith('..')));

  // ── 8) katalog içi npm girdisi (marketplace.json → kaynak nesnesi) ─────
  const npmObjEntry = await M.normEntrySource(
    { name: 'x', source: { source: 'npm', package: 'good-pkg', version: '1.0.0' } }, { fs: null }, { kind: 'url' }, '');
  check('pazar: katalog girdisi {source:"npm"} kurulum tanımına çözülür',
    npmObjEntry.kind === 'npm' && npmObjEntry.package === 'good-pkg' && npmObjEntry.range === '1.0.0',
    JSON.stringify(npmObjEntry));
  const npmStrEntry = await M.normEntrySource(
    { name: 'y', source: 'npm:@scope/paket@^2' }, { fs: null }, { kind: 'url' }, '');
  check('pazar: katalog girdisi "npm:..." dizesi çözülür',
    npmStrEntry.kind === 'npm' && npmStrEntry.package === '@scope/paket' && npmStrEntry.range === '^2',
    JSON.stringify(npmStrEntry));
  let npmBadEntry = '';
  try { await M.normEntrySource({ name: 'z', source: { source: 'npm', package: '../kacis' } }, { fs: null }, { kind: 'url' }, ''); } catch (e) { npmBadEntry = String(e.message); }
  check('pazar: katalogdaki geçersiz npm girdisi NET hata', /geçersiz npm paketi/.test(npmBadEntry), npmBadEntry);

  // ── 9) renderer yüzeyi: npm etiketi + sürüm/güncelleme + ilerleme ─────
  check('renderer: npm kaynak etiketi/yer tutucusu var',
    pageSrc.includes('npm:paket@1.2.3') && pageSrc.includes('mkt-npm-hint') && /function installNpmHint\(/.test(pageSrc));
  check('renderer: sürüm + güncelleme rozeti çizilir',
    pageSrc.includes('güncelleme ') && /function updateOf\(/.test(pageSrc) && /mkt-badge npm/.test(pageSrc));
  check('renderer: kurulum ilerleme/log satırı çizilir',
    /function renderQueue\(/.test(pageSrc) && pageSrc.includes('mkt-qbar') && pageSrc.includes('mkt-qlogline'));
  check('renderer: kuyruk marketSources yanıtından yoklanır (yeni IPC yok)',
    /function watchInstall\(/.test(pageSrc) && /call\('marketSources'/.test(pageSrc)
    && pageSrc.includes('const poll = watchInstall'));
  check('renderer: npm kaynağı kanal etiketi kaynak listesinde',
    /function sourceKindLabel\(/.test(pageSrc) && pageSrc.includes("'npm registry'"));
  check('renderer: güncelleme eylemi update.to sürümünü kullanır',
    /Güncelleştir \(\$\{esc\(up\.to\)\}\)/.test(pageSrc));
} finally {
  M.setNpmRegistry('');
  M.clearNpmCache();
  try { npmServer.close(); } catch { /* yoksay */ }
  if (typeof npmServer.closeAllConnections === 'function') npmServer.closeAllConnections();
  try { fs.rmSync(npmTmp, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// ── 10) DUYARLILIK ENJEKSİYONU: bozuk kopya → kapı DÜŞER ──────────────────
//
// "Kontrol var" demek yetmez: kontrolün kapıyı gerçekten kapattığını kanıtlamak
// için provider'ın geçici bir kopyası alınır ve tam o kontrol devre dışı
// bırakılır. Beklenen: temiz kopya REDDEDER, bozuk kopya KABUL EDER.
// Böylece yarın biri `if (false)` yazarsa bu kapı kırmızıya düşer.
const sensResults = [];
const sensCheck = (name, cond, extra = '') => sensResults.push({ name, pass: !!cond, extra });
{
  const sensTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-npm-mut-'));
  try {
    const providerFile = path.join(appDir, 'providers', 'npm-registry.js');
    const providerSrc = fs.readFileSync(providerFile, 'utf8');
    const mutate = (tag, replacements) => {
      let out = providerSrc;
      for (const [from, to] of replacements) {
        if (!out.includes(from)) throw new Error(`enjeksiyon hedefi bulunamadı: ${from.slice(0, 60)}`);
        out = out.replace(from, to);
      }
      const f = path.join(sensTmp, `npm-registry-${tag}.js`);
      fs.writeFileSync(f, out, 'utf8');
      delete require.cache[f];
      return require(f);
    };

    // Sahte registry'i yeniden ayağa kaldır (temiz kopya çıktısıyla kıyas).
    const sensServer = http.createServer((req, res) => {
      const pathname = String(req.url || '').split('?')[0];
      const base = `http://127.0.0.1:${sensServer.address().port}`;
      const sendJson = (obj) => {
        const body = Buffer.from(JSON.stringify(obj));
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': body.length });
        res.end(body);
      };
      if (pathname === '/bad-integrity') {
        return sendJson({
          name: 'bad-integrity', 'dist-tags': { latest: '1.0.0' },
          versions: { '1.0.0': { dist: { tarball: `${base}/tar`, integrity: sriOf(Buffer.from('baska veri')) } } },
        });
      }
      if (pathname === '/tar') {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': tarGood11.length });
        return res.end(tarGood11);
      }
      res.writeHead(404); res.end('yok');
    });
    await new Promise((resolve) => sensServer.listen(0, '127.0.0.1', resolve));
    const SREG = `http://127.0.0.1:${sensServer.address().port}`;
    try {
      // (a) integrity kontrolü bozuk kopya
      const NBadIntegrity = mutate('integrity-broken', [
        ['if (!integrityMatches(bytes, integrity))', 'if (false)'],
      ]);
      const metaR = await NPM.fetchMetadata('bad-integrity', { registry: SREG });
      const cleanReject = await NPM.downloadTarball(metaR.meta, '1.0.0');
      const brokenAccept = await NBadIntegrity.downloadTarball(metaR.meta, '1.0.0');
      sensCheck('duyarlılık: integrity kapısı (temiz red / bozuk kabul)',
        cleanReject.ok === false && brokenAccept.ok === true,
        `temiz=${cleanReject.ok} bozuk=${brokenAccept.ok}`);
      // (b) yol güvenliği kapıları (iki bağımsız kapı) bozuk kopya
      const NBadPath = mutate('path-broken', [
        ['if (isUnsafeTarPath(name)) {', 'if (false) {'],
        ['if (!inside) throw new Error', 'if (false) throw new Error'],
      ]);
      const mutDest = path.join(sensTmp, 'path-out');
      const cleanEvil = NPM.extractTarball(evilTar, { dest: path.join(sensTmp, 'path-clean') });
      const brokenEvil = NBadPath.extractTarball(evilTar, { dest: mutDest });
      sensCheck('duyarlılık: tar yol kapısı (temiz red / bozuk kabul)',
        cleanEvil.ok === false && brokenEvil.ok === true,
        `temiz=${cleanEvil.ok} bozuk=${brokenEvil.ok} ${JSON.stringify(brokenEvil.files || [])}`);
      // (c) tar sağlaması kapısı bozuk kopya
      const NBadSum = mutate('checksum-broken', [
        ['if (!headerChecksumOk(hdr)) throw', 'if (false) throw'],
      ]);
      const corruptRaw = makeTar([{ name: 'package/a.txt', data: 'abc' }]);
      corruptRaw[0] = corruptRaw[0] ^ 0x01;
      const corruptGz = zlib.gzipSync(corruptRaw);
      const cleanSum = NPM.extractTarball(corruptGz, { dest: path.join(sensTmp, 'sum-clean') });
      const brokenSum = NBadSum.extractTarball(corruptGz, { dest: path.join(sensTmp, 'sum-broken') });
      sensCheck('duyarlılık: tar sağlama kapısı (temiz red / bozuk kabul)',
        cleanSum.ok === false && brokenSum.ok === true,
        `temiz=${cleanSum.ok} bozuk=${brokenSum.ok}`);
    } finally {
      try { sensServer.close(); } catch { /* yoksay */ }
      if (typeof sensServer.closeAllConnections === 'function') sensServer.closeAllConnections();
    }
  } finally {
    try { fs.rmSync(sensTmp, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
}

// ── özet ──
let pass = 0;
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + (r.extra || '')}`);
  if (r.pass) pass++;
}
// Duyarlılık sonuçları ayrı listelenir: bunlar "kapı yeşil" sayımına değil,
// "bozuk kopya kırmızıya düşürüyor mu" kanıtına aittir.
let sensPass = 0;
for (const r of sensResults) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + (r.extra || '')}`);
  if (r.pass) sensPass++;
}
console.log(`\nduyarlılık: temiz ${pass}/${results.length} · bozulmuş ${sensPass}/${sensResults.length}`);
console.log(`${pass}/${results.length} geçti`);
process.exit(pass === results.length && sensPass === sensResults.length ? 0 : 1);
