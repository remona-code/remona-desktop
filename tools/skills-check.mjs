#!/usr/bin/env node
// Beceri (skill) kitaplığı testi (saf; Electron'suz, ağsız).
//
// providers/skills.js: SKILL.md ön yüzü (frontmatter) çözümü, kök listesi
// (çalışma alanı önceliği + $ZAI_SKILLS_DIR + ZCode uyumlu ~/.agents/skills),
// tekilleştirme, katalog bütçesi ve beceri klasörü İÇİNDE okuma sınırı.
// Ayrıca agent.js entegrasyonu: `skill`/`memory` araçları her izin modunda
// sunulur, katalog sistem promptuna girer.
//
// Kullanım: node tools/skills-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Kullanıcı kökleri kapalı: test, gerçek makinenin beceri kitaplığına bağlı olmasın.
process.env.REMONA_SKILLS_HOME = '';
// Kurulumla gelen eklenti seti de kapalı: bu denetim beceri taramasının KENDİ
// kurallarını sınar, paketlenmiş seed'in içeriği değil (o ayrı denetimde —
// tools/seed-check.mjs). Etkin seed kökleri burada katalog görünümünü bozardı.
const seedIso = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-skills-seed-'));
process.env.REMONA_SEED_DIR = seedIso;

const S = require(path.join(appDir, 'providers', 'skills.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

// ── frontmatter ──
{
  const text = '---\nname: repo-özeti\ndescription: "Repoyu okur, özet çıkarır"\nversion: 2\n---\n\n# gövde';
  const { head, body } = S.splitFrontmatter(text);
  const fm = S.parseFrontmatter(head);
  check('frontmatter: name', fm.name === 'repo-özeti', JSON.stringify(fm));
  check('frontmatter: description tırnakları soyulur', fm.description === 'Repoyu okur, özet çıkarır');
  check('frontmatter: gövde korunur', body.trim() === '# gövde');
  check('frontmatter: başı --- değilse boş', Object.keys(S.parseFrontmatter('name: x')).length === 0);
  check('frontmatter: kapanış --- yoksa gövde bozulmaz',
    S.splitFrontmatter('---\nname: x\nbody').body.includes('name: x'));
}

// ── parseSkillFile ──
{
  const s = S.parseSkillFile('---\nname: yetenek\ndescription: özet\n---\n\ngövde', 'klasor');
  check('skill: ad frontmatterdan', s.name === 'yetenek');
  check('skill: açıklama', s.description === 'özet');
  check('skill: gövde', s.body === 'gövde' && s.truncated === false);
  const s2 = S.parseSkillFile('# ön yüz yok', 'klasor');
  check('skill: ön yüz yoksa ad = klasör', s2.name === 'klasor' && s2.description === '');
  const big = S.parseSkillFile('---\nname: b\n---\n\n' + 'x'.repeat(S.SKILL_BODY_BUDGET + 50), 'b');
  check('skill: gövde bütçesi kırpar', big.truncated === true && big.body.length === S.SKILL_BODY_BUDGET);
}

// ── skillRoots ──
{
  const roots = S.skillRoots('/w', { home: '/home/u' });
  check('köklar: çalışma alanı önce', roots[0].dir === path.join('/w', '.remona', 'skills') && roots[0].source === 'workspace');
  check('köklar: kullanıcı + agents kökü', roots.some((r) => r.source === 'user') && roots.some((r) => r.source === 'agents'));
  const noHome = S.skillRoots('/w', { home: '' });
  // reMona kökleri: .remona/skills + .agents/skills.
  check('köklar: home boşsa yalnız çalışma alanı kökleri',
    noHome.length === 2 && noHome.every((r) => r.source === 'workspace'), JSON.stringify(noHome.map((r) => r.dir)));
  check('köklar: çalışma alanı kökleri (.remona + .agents)',
    noHome.some((r) => r.dir === path.join('/w', '.remona', 'skills'))
    && noHome.some((r) => r.dir === path.join('/w', '.agents', 'skills')));
  check('köklar: boş çalışma alanı atlanır', S.skillRoots('', { home: '' }).length === 0);
}

// ── loadSkills: öncelik, tekilleştirme, bozuk paket ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-skills-check-'));
const home = path.join(tmp, 'home');
const ws = path.join(tmp, 'ws');
const mk = (root, dir, head) => {
  const d = path.join(root, dir);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), head, 'utf8');
  return d;
};
mk(path.join(ws, '.remona', 'skills'), 'alfa', '---\nname: alfa\ndescription: proje sürümü\n---\n\ngövde A');
mk(path.join(ws, '.remona', 'skills'), 'bos-dizin', '');            // boş SKILL.md → kullanılamaz, atlanır
mk(path.join(home, '.remona', 'skills'), 'alfa', '---\nname: alfa\ndescription: kullanıcı sürümü\n---\n\ngövde K');
mk(path.join(home, '.remona', 'skills'), 'beta', '---\nname: Beta\ndescription: ikinci\n---\n\ngövde B');
mk(path.join(home, '.agents', 'skills'), 'gama', 'ön yüz yok, ad klasörden');
fs.writeFileSync(path.join(ws, '.remona', 'skills', 'bozuk'), 'dizin değil', 'utf8'); // dosya → atlanır

const list = S.loadSkills(ws, { home });
check('yükleme: bulunan beceriler', list.length === 3, JSON.stringify(list.map((s) => s.name)));
check('yükleme: çalışma alanı kökü kazanır (ilk gelen ad)',
  list.find((s) => s.name === 'alfa')?.description === 'proje sürümü');
check('yükleme: ad sıralı', list.map((s) => s.name.toLowerCase()).join(',') === 'alfa,beta,gama');
check('yükleme: ad klasörden (ön yüz yok)', !!list.find((s) => s.name === 'gama'));
check('yükleme: kaynak etiketi', list.find((s) => s.name === 'Beta')?.source === 'user');
check('yükleme: $ZAI_SKILLS_DIR kökü (custom)',
  S.loadSkills(ws, { home: '', skillsDir: path.join(home, '.agents', 'skills') }).some((s) => s.source === 'custom'));

// ── findSkill / readSkillFile / loadSkillBody ──
{
  const alfa = S.findSkill(list, 'ALFA');
  check('findSkill: büyük/küçük harf duyarsız', alfa && alfa.name === 'alfa');
  check('findSkill: yoksa null', S.findSkill(list, 'yok-boyle') === null);
  const body = S.loadSkillBody(alfa);
  check('loadSkillBody: talimat gövdesi', body.ok && body.text === 'gövde A');
  const inside = S.readSkillFile(alfa, '../gizli.txt');
  check('readSkillFile: klasör dışı reddedilir', !inside.ok && /dışında/.test(inside.error || ''));
  const abs = S.readSkillFile(alfa, path.join(tmp, 'gizli.txt'));
  check('readSkillFile: mutlak kaçış reddedilir', !abs.ok);
  fs.writeFileSync(path.join(alfa.dir, 'referans.md'), '# referans\n', 'utf8');
  const ok = S.readSkillFile(alfa, 'referans.md');
  check('readSkillFile: paket dosyası okunur', ok.ok && ok.text === '# referans\n');
  const missing = S.readSkillFile(alfa, 'yok.md');
  check('readSkillFile: olmayan dosya hata döner', !missing.ok);
}

// ── YAML blok skaler (>- , > , | , |- ) ──
// Claude/ZCode paketleri uzun açıklamayı blok skalerle yazar. Yalnız düz
// `anahtar: değer` okuyan çözümleyici açıklamayı ">- " diye modele geçirir.
{
  const folded = '---\nname: ornek\ndescription: >-\n  Reverse-engineers any app into a recon map: screen inventory,\n  user flows. Use when the user says "clone this app".\nversion: 1.0.0\n---\n\n# gövde';
  const { head, body } = S.splitFrontmatter(folded);
  const fm = S.parseFrontmatter(head);
  check('blok: katlanmış (>-) açıklama düzleşir', fm.description.startsWith('Reverse-engineers any app') && fm.description.includes('clone this app'), JSON.stringify(fm.description).slice(0, 120));
  check('blok: ">-" işareti açıklamaya sızmaz', fm.description !== '>-');
  check('blok: gövde içindeki "kelime: ..." yanlış anahtar olmaz', !('reverse' in fm) && !('user' in fm), JSON.stringify(Object.keys(fm)));
  check('blok: ardından gelen anahtarlar bozulmaz', fm.version === '1.0.0');
  check('blok: gövde korunur', body.trim() === '# gövde');
  check('blok: literal (|) satır sonlarını korur', S.parseFrontmatter('---\nname: x\ndescription: |\n  bir\n  iki\n---\n').description === 'bir\niki');
  check('blok: girinti belirteci (|- , |2) tanınır', S.parseFrontmatter('---\nname: x\ndescription: |2-\n  bir\n  iki\n---\n').description === 'bir\niki');
  check('blok: düz değerin girintili devam satırları eklenir',
    S.parseFrontmatter('---\nname: x\ndescription: ilk satır\n  devam satırı\nother: 1\n---\n').description === 'ilk satır devam satırı');
  check('blok: kapanış --- sonrası alınmaz',
    S.parseFrontmatter(S.splitFrontmatter('---\nname: x\ndescription: >-\n  gerçek\n---\n\n# gövde\n\nname: sahte').head).description === 'gerçek');
  check('blok: parseSkillFile blok açıklamayı da taşır',
    S.parseSkillFile('---\nname: p\ndescription: >-\n  gerçek açıklama\n---\n\nx', 'p').description === 'gerçek açıklama');
}

// ── searchSkills ──
{
  const lib = [
    { name: 'replica-recon', description: 'Reverse-engineers any app into a recon map. Use when the user says "clone this app".', dir: '/w/replica-recon', source: 'workspace' },
    { name: 'replica-diff', description: 'Compares a clone against the original: parity score, layout diff.', dir: '/w/replica-diff', source: 'workspace' },
    { name: 'pdf', description: 'Fill, split, merge and check PDF files.', dir: '/w/pdf', source: 'workspace' },
    { name: 'pdfcraft', description: 'PDF pages, covers and posters.', dir: '/w/pdfcraft', source: 'workspace' },
    { name: 'app-builder', description: 'Builds an app.', dir: '/w/app-builder', source: 'workspace' },
  ];
  const hit = (q, n) => S.searchSkills(lib, q, n).map((s) => s.name);
  check('search: tam ifade açıklamada geçiyorsa öne çıkar', hit('clone this app', 1)[0] === 'replica-recon', hit('clone this app', 3).join(','));
  check('search: ad eşleşmesi öncelikli', hit('pdf', 1)[0] === 'pdf', hit('pdf', 3).join(','));
  check('search: yalnız işlev kelimesi → boş sonuç değil', hit('to', 3).length > 0, hit('to', 3).join(','));
  check('search: eşleşme yoksa boş dizi', S.searchSkills(lib, 'xyzzy', 5).length === 0);
  check('search: boş sorgu → boş dizi', S.searchSkills(lib, '   ', 5).length === 0);
  check('search: liste dışı girdi kırılmaz', S.searchSkills(null, 'x', 5).length === 0);
  check('search: sınır uygulanır', S.searchSkills(lib, 'app', 2).length <= 2);
  check('search: limit 0 → varsayılan', S.searchSkills(lib, 'app', 0).length <= S.SEARCH_LIMIT);
  check('search: deterministik sıralama',
    JSON.stringify(hit('clone app', 5)) === JSON.stringify(hit('clone app', 5)));
  const tr = [{ name: 'muhendislik', description: 'tasarım', dir: '/w/muhendislik', source: 'workspace' }];
  check('search: Türkçe harf katlanır', S.searchSkills(tr, 'MÜHENDİSLİK', 3).length === 1);
}

// ── oneLine / clipDesc / catalogLine ──
{
  check('oneLine: \\n düzleşir', S.oneLine('bir\niki\n  üç') === 'bir iki üç');
  check('oneLine: boş güvenli', S.oneLine(null) === '' && S.oneLine(undefined) === '');
  check('clipDesc: tavan içinde dokunulmaz', S.clipDesc('kısa', 100) === 'kısa');
  const cut = S.clipDesc('x'.repeat(300), 50);
  check('clipDesc: tavana kırpır ve … koyar', cut.length <= 50 && cut.endsWith('…'), String(cut.length));
  check('catalogLine: ad — açıklama (kaynak)', S.catalogLine({ name: 'a', description: 'açıklama', source: 'user' }) === '- a — açıklama (user)');
  check('catalogLine: açıklamasız beceri yalnız ad', S.catalogLine({ name: 'a', description: '', source: 'user' }) === '- a (user)');
}

// ── catalogText bütçesi ve iki katman ──
{
  check('katalog: beceri yoksa boş', S.catalogText([]) === '');
  const many = Array.from({ length: 60 }, (_, i) => ({
    name: 'beceri-' + String(i).padStart(2, '0'),
    description: 'x'.repeat(300),
    source: 'user',
  }));
  // ZCode sözleşmesi: bütçe aşılırsa TAMAMEN açıklamasız ad listesine düşülür.
  const cat = S.catalogText(many, 4000);
  check('katalog: bütçe aşılmaz', cat.length <= 4000, String(cat.length));
  check('katalog: ZCode başlığı', cat.startsWith('The following skills are available for use with the Skill tool:\n'));
  check('katalog: dar bütçede ad listesine düşer (açıklama yok)', !cat.includes(': x'), cat.slice(0, 120));
  const lines = cat.split('\n');
  check('katalog: ad listesinde tüm adlar var',
    lines.some((l) => l.includes('beceri-00')) && lines.some((l) => l.includes('beceri-59')));
  const tight = S.catalogText(many, 2000);
  check('katalog: dar bütçede de ad listesi',
    tight.startsWith('The following skills are available for use with the Skill tool:')
    && !tight.includes(': x') && tight.includes('beceri-59'), JSON.stringify(tight.slice(-60)));
  check('katalog: çok küçük bütçede çökmemez',
    S.catalogText(many, 100).includes('The following skills are available for use with the Skill tool:')
    && S.catalogText(many, 100).includes('beceri-59'));
  // Geniş bütçede tam biçim: `- ad: açıklama (file: yol)`.
  const wide = S.catalogText([{ name: 'a', description: 'açıklama', whenToUse: 'ne zaman', file: '/w/a/SKILL.md' }], 5000);
  check('katalog: ZCode satır biçimi', wide.includes('- a: açıklama - ne zaman (file: /w/a/SKILL.md)'), wide);
  // Gerçek ölçek (452 beceri): bütçe içinde kalır ve son ad da görünür.
  const big = Array.from({ length: 452 }, (_, i) => ({
    name: 'skill-' + String(i).padStart(4, '0'),
    description: 'x'.repeat(320),
    source: 'workspace',
  }));
  const bigCat = S.catalogText(big);
  check('katalog: 452 beceride bütçe içinde', bigCat.length <= S.CATALOG_BUDGET, String(bigCat.length));
  check('katalog: 452 beceride son ad da görünür', bigCat.includes('skill-0451'));
  check('katalog: açıklamalı katman payı bütçenin bir parçası', S.CATALOG_DESC_SHARE > 0 && S.CATALOG_DESC_SHARE < 1, String(S.CATALOG_DESC_SHARE));
}

// ── keşif kuralları: .remona/.agents kökleri, özyineleme, _meta, enabled ──
{
  const zw = path.join(tmp, 'remona-ws');
  fs.mkdirSync(path.join(zw, '.git'), { recursive: true });   // git kökü: ata taraması burada durur
  mk(path.join(zw, '.remona', 'skills'), 'z-alfa', '---\nname: z-alfa\ndescription: remona kökü\n---\n\ngövde');
  mk(path.join(zw, '.agents', 'skills'), 'z-alfa', '---\nname: z-alfa\ndescription: agents gölgesi\n---\n\ngövde');
  // İç içe paket: kök/alt/SKILL.md (özyinelemeli tarama).
  const nested = path.join(zw, '.remona', 'skills', 'grup', 'z-nested');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'SKILL.md'), '---\nname: z-nested\ndescription: iç içe\n---\n\ngövde N', 'utf8');
  // Ağır dizin taranmaz.
  mk(path.join(zw, '.remona', 'skills', 'node_modules', 'z-gizli'), 'z-x', '---\nname: z-gizli\ndescription: olmamalı\n---\n\ng');
  // _meta.json + when-to-use.
  const metaDir = mk(path.join(zw, '.remona', 'skills'), 'z-meta',
    '---\nname: z-meta\ndescription: meta paketi\nwhen-to-use: tablo çıkarırken\n---\n\ngövde M');
  fs.writeFileSync(path.join(metaDir, '_meta.json'), JSON.stringify({ slug: 'acme/meta', version: '1.2.3', ownerId: 'o1', publishedAt: 1234 }), 'utf8');
  // Açıklama 1024'ü aşarsa keşifte atlanır.
  mk(path.join(zw, '.remona', 'skills'), 'z-uzun', '---\nname: z-uzun\ndescription: ' + 'x'.repeat(1100) + '\n---\n\ng');

  const before = S.loadSkills(zw, { home: '' });
  const byName = (n) => before.find((s) => s.name === n);
  check('keşif: .remona/skills çalışma alanı kökü', !!byName('z-alfa'));
  check('keşif: .agents aynı adı gölgelemez (önce gelen kazanır)', byName('z-alfa').description === 'remona kökü');
  check('keşif: iç içe SKILL.md bulunur', !!byName('z-nested'));
  check('keşif: ağır dizin (node_modules) taranmaz', !byName('z-gizli'));
  check('keşif: 1024 üstü açıklama atlanır', !byName('z-uzun'));
  check('keşif: when-to-use okunur', byName('z-meta') && byName('z-meta').whenToUse === 'tablo çıkarırken');
  check('keşif: _meta.json okunur', byName('z-meta') && byName('z-meta').metadata && byName('z-meta').metadata.version === '1.2.3');
  check('keşif: katalog satırı whenToUse taşır',
    S.catalogText([{ name: 'z-meta', description: 'meta paketi', whenToUse: 'tablo çıkarırken', file: 'C:/w/SKILL.md' }], 5000)
      .includes('- z-meta: meta paketi - tablo çıkarırken (file: C:/w/SKILL.md)'));

  // Etkin haritası: SKILL.md'nin mutlak yolu → {enable:false} paketi gizler.
  const metaSkill = byName('z-meta');
  const key = path.normalize(metaSkill.file).replaceAll('\\', '/');
  const cfg = { enabled: true, includeInstructions: true, metadataBudget: 20000, roots: [], enabledMap: { [key]: false } };
  const disabled = S.loadSkills(zw, { home: '', skillConfig: cfg });
  check('keşif: enabled:false paket model görünürlüğünden düşer',
    disabled.find((s) => s.name === 'z-meta').enabled === false
    && !S.modelVisible(disabled).some((s) => s.name === 'z-meta'));

  // `$ad` etkinleştirmesi: gövde <available_skills> bloğuna girer.
  const act = S.activationBlock('lütfen $z-alfa ile devam et', before);
  check('keşif: $ad etkinleştirmesi adı döndürür', act.activatedSkillNames.includes('z-alfa'));
  check('keşif: etkinleştirme bloğu gövdeyi taşır',
    act.block.includes('<available_skills>') && act.block.includes('<activated_skill name="z-alfa"')
    && act.block.includes('gövde') && act.block.includes('</available_skills>'));
  check('keşif: eşleşmeyen $ad blok üretmez', S.activationBlock('$yok-boyle', before).block === '');

  // Skill aracı çıktı zarfı.
  const block = S.skillContentBlock({ name: 'z-alfa', dir: 'C:/skills/z-alfa' }, 'Adım 1 ${REMONA_SKILL_DIR}');
  check('keşif: skill_content zarfı', block.startsWith('<skill_content name="z-alfa">')
    && block.includes('# Skill: z-alfa') && block.includes('Base directory for this skill: C:/skills/z-alfa')
    && block.includes('Adım 1 C:/skills/z-alfa') && block.endsWith('</skill_content>'));
}

// ── agent.js entegrasyonu ──
{
  check('araç seti: skill + memory her modda',
    ['plan', 'build', 'full', 'ask'].every((m) => {
      const names = A.toolNamesForMode(m, { search: true });
      return names.includes('skill') && names.includes('memory');
    }));
  check('araç seti: subagents yalnız devir izniyle',
    !A.toolNamesForMode('full', {}).includes('subagents') && A.toolNamesForMode('full', { delegate: true }).includes('subagents'));
  const prompt = A.buildSystemPrompt(ws, 'full', { skills: list, memory: 'KURAL: testleri koş.' });
  check('sistem promptu: beceri kataloğu',
    prompt.includes('# Skills')
    && prompt.includes('The following skills are available for use with the Skill tool:')
    && /^- alfa: proje sürümü/m.test(prompt));
  check('sistem promptu: beceri yüklemeyi söyler', /load that skill with the skill tool/.test(prompt));
  check('sistem promptu: bellek bölümü', prompt.includes('# Project memory (.remona/memory.md)') && prompt.includes('KURAL: testleri koş.'));
  check('sistem promptu: bellek kuralı harness içinde', /Record durable knowledge .* with the memory tool/.test(prompt));
  const manual = A.normalizeSubagentTasks({ tasks: [{ title: 'A', task: 'iş 1' }, { task: 'iş 2', mode: 'yok' }] });
  check('normalizeSubagentTasks: geçerli liste', manual.length === 2 && manual[1].title === 'iş 2' && !('mode' in manual[1]), JSON.stringify(manual));
  check('normalizeSubagentTasks: boş/bozuk → null', A.normalizeSubagentTasks({ tasks: [] }) === null && A.normalizeSubagentTasks({}) === null);
  check('needsApproval: memory yalnız yazarken',
    !A.needsApproval('memory', { action: 'read' }) && A.needsApproval('memory', { action: 'append' })
      && A.needsApproval('memory', { action: 'write' }) && A.needsApproval('write_file', {}));
}

// ── providers/skills.js çözüm önbelleği (boyut+mtimeMs damgalı) ──
{
  const sc = path.join(tmp, 'cache-ws');
  mk(path.join(sc, '.remona', 'skills'), 'cache-a', '---\nname: cache-a\ndescription: birinci hâl\n---\n\ngövde');
  const first = S.loadSkills(sc, { home: '' }).find((s) => s.name === 'cache-a');
  check('önbellek: ilk çözüm', !!first && first.description === 'birinci hâl');
  // mtime'ı elle öne çek (dosya saati çözünürlüğüne güvenme) → taze çözüm beklenir
  const ca = path.join(sc, '.remona', 'skills', 'cache-a', 'SKILL.md');
  fs.writeFileSync(ca, '---\nname: cache-a\ndescription: ikinci hâl\n---\n\ngövde', 'utf8');
  const later = new Date(fs.statSync(ca).mtimeMs + 5000);
  fs.utimesSync(ca, later, later);
  const second = S.loadSkills(sc, { home: '' }).find((s) => s.name === 'cache-a');
  check('önbellek: damga değişince taze çözüm', !!second && second.description === 'ikinci hâl');
  const cacheBody = S.loadSkillBody(S.findSkill(S.loadSkills(sc, { home: '' }), 'cache-a'));
  check('önbellek: loadSkillBody taze kaydı okur', cacheBody.ok && cacheBody.text === 'gövde');
}

// ── ayarlar paneli + IPC sözleşmesi (kaynak düzeyi, bağlanmadan önce kırmızı) ──
{
  const readRel = (p) => fs.readFileSync(path.join(appDir, p), 'utf8');
  let ok, src;
  src = readRel(path.join('shared', 'remona-api.js'));
  check('yüzey tablosu: skillsList (skills:list)', /skillsList:\s*\{\s*channel:\s*'skills:list'/.test(src));
  check('yüzey tablosu: skillsRead (skills:read)', /skillsRead:\s*\{\s*channel:\s*'skills:read'/.test(src));
  src = readRel('main.js');
  check('main: skills:list IPC ucu', /ipcMain\.handle\('skills:list'/.test(src));
  check('main: skills:read IPC ucu (salt-okunur readSkillFile)', /ipcMain\.handle\('skills:read'/.test(src));
  src = readRel(path.join('renderer', 'index.html'));
  check('index: beceriler gezinme + panel (2 çapa)', (src.match(/data-spanel="beceriler"/g) || []).length >= 2);
  check('index: skills.js script etiketi', src.includes('<script src="skills.js">'));
  for (const id of ['sklList', 'inSklSearch', 'btnSklRefresh', 'sklInfo']) {
    check(`index: panel dom #${id}`, new RegExp(`id="${id}"`).test(src));
  }
  src = readRel(path.join('renderer', 'skills.js'));
  check('panel: .skl-head aç-kapat delegasyonu', src.includes(".closest('.skl-head')"));
  check('panel: panel görünürlüğü MutationObserver (beceriler)', src.includes('data-spanel="beceriler"') && src.includes('MutationObserver'));
  check('panel: salt-okunur okuma skillsRead ile', src.includes("call('skillsRead'"));
  src = readRel(path.join('renderer', 'styles.css'));
  check('css: .skl-row stilleri', /\.skl-row\s*\{/.test(src));
  check('css: .skl-body (gövde önizleme)', /\.skl-body\s*\{/.test(src));
}

// ── appdir: kanonik .remona kökü (çalışma alanı + ev) ──
{
  const legWs = path.join(tmp, 'canon-ws');
  const legHome = path.join(tmp, 'canon-home');
  mk(path.join(legWs, '.remona', 'skills'), 'proje-beceri', '---\nname: proje-beceri\ndescription: projede\n---\n\ngövde E');
  mk(path.join(legHome, '.remona', 'skills'), 'ev-beceri', '---\nname: ev-beceri\ndescription: evde\n---\n\ngövde H');
  const loaded = S.loadSkills(legWs, { home: legHome });
  check('kanonik (.remona): çalışma alanı ve ev becerileri yüklenir',
    loaded.some((s) => s.name === 'proje-beceri') && loaded.some((s) => s.name === 'ev-beceri'));
}

// ── KİTAPLIK DENETİMİ: SKILL.md spec kuralları (gerçek .remona/skills) ──
//
// Kaynak: reference/anthropics/skills/spec/ (Anthropic Agent Skills spec) ve
// _anket.mjs'in 712 SKILL.md üzerindeki ölçümü. Spec'in DÖRT kuralı:
//
//   1. name ≤ 64 karakter
//   2. name  biçimi: ^[a-z0-9]+(-[a-z0-9]+)*$
//   3. name == klasör adı        (yükleyici klasörden okur, ön yüzden değil)
//   4. description boş değil ve ≤ 1024 karakter
//
// Bu kuralların hiçbiri daha önce kalıcı kapıya bağlı değildi: ihlal eden bir
// skill sessizce geçiyordu. Aşağıdaki blok onları iddiaya çevirir.
//
// SATIR SAYISI kuralı bilinçli olarak KAPALI bir iddiadır. Spec 500 satırı bir
// tav değil bir hedef olarak verir ve Anthropic'in kendi 712 skill'inin %8'i bu
// sınırı aşar (en uzunu 1287 satır). Sabit bir satır eşiği koymak, bizim
// ~%10'umuza "ihlal" etiketi yapardı — oysa işe yarayan ölçüt kitaplığın
// medyanı ve dağılımıdır. Bu yüzden satır sayısı ÖLÇÜLÜP raporlanır, sert
// tavan ise yalnız patolojik dosyaları yakalamak için (2000 satır) konur.
const LIB_ROOT = path.join(appDir, '.remona', 'skills');
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
{
  const specViolations = [];
  const lineCounts = [];
  let scanned = 0;
  let withRefs = 0;

  let folders = [];
  try { folders = fs.readdirSync(LIB_ROOT, { withFileTypes: true }); } catch { folders = []; }
  for (const e of folders) {
    if (!e.isDirectory()) continue;
    const dir = e.name;
    const file = path.join(LIB_ROOT, dir, 'SKILL.md');
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    scanned++;

    const lines = text.split(/\r?\n/).length;
    lineCounts.push({ dir, lines });
    // references/ alt klasörü olan skill sayılır (ayrıntıyı SKILL.md'den koparma pratiği).
    try {
      if (fs.readdirSync(path.join(LIB_ROOT, dir), { withFileTypes: true })
        .some((c) => c.isDirectory() && (c.name === 'references' || c.name === 'scripts' || c.name === 'assets'))) withRefs++;
    } catch { /* okunamayan paket: aşağıdaki frontmatter kontrolü zaten yakalar */ }

    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    if (!m) { specViolations.push(`${dir}: frontmatter yok/kapalı değil`); continue; }
    const fm = m[1];
    const name = (fm.match(/^name:[ \t]*(.+)$/m) || [])[1];
    const desc = (fm.match(/^description:[ \t]*([\s\S]*?)(?=\r?\n[A-Za-z_][A-Za-z0-9_-]*:|$)/m) || [])[1] || '';
    const nameTrim = String(name == null ? '' : name).trim();
    const descTrim = String(desc).trim();

    if (!nameTrim) { specViolations.push(`${dir}: name alanı yok`); continue; }
    if (nameTrim.length > 64) specViolations.push(`${dir}: name ${nameTrim.length} karakter (>64)`);
    if (!NAME_RE.test(nameTrim)) specViolations.push(`${dir}: name biçimi hatalı — "${nameTrim}"`);
    if (nameTrim !== dir) specViolations.push(`${dir}: name "${nameTrim}" ≠ klasör adı "${dir}"`);
    if (!descTrim) specViolations.push(`${dir}: description boş`);
    else if (descTrim.length > 1024) specViolations.push(`${dir}: description ${descTrim.length} karakter (>1024)`);
  }

  if (scanned > 0) {
    check(`spec: kitaplık taranabilir (${scanned} SKILL.md)`, scanned > 0, String(scanned));
    check('spec: name/description kurallarına uyan ihlal YOK',
      specViolations.length === 0,
      specViolations.length + ' ihlal → ' + specViolations.slice(0, 12).join(' | '));

    lineCounts.sort((a, b) => b.lines - a.lines);
    const over500 = lineCounts.filter((x) => x.lines > 500).length;
    const median = lineCounts.length ? lineCounts[Math.floor(lineCounts.length / 2)].lines : 0;
    const worst = lineCounts.slice(0, 5).map((x) => `${x.dir}=${x.lines}`).join(', ');
    check('spec: satır tavanı aşan patolojik dosya yok (<=2000)',
      lineCounts.every((x) => x.lines <= 2000), worst);
    check('spec: kitaplık medyanı 500 satırın altında', median < 500, 'medyan ' + median);

    // Bilgi çıktısı (kapı değil): takip edilecek dağılım.
    console.log(`  ·  kitaplık ölçümü: ${scanned} SKILL.md · medyan ${median} satır · `
      + `>500 satır: ${over500} (%${scanned ? Math.round((over500 / scanned) * 100) : 0}) · `
      + `alt klasörlü: ${withRefs} (%${scanned ? Math.round((withRefs / scanned) * 100) : 0})`);
    console.log(`  ·  en uzun 5: ${worst}`);
  } else {
    check('spec: .remona/skills olmadan da temiz atlanır', scanned === 0);
  }

  if (specViolations.length) {
    for (const v of specViolations.slice(0, 25)) console.error('    ! ' + v);
  }
}

// ── Skill argüman geçişi ($ARGUMENTS / $1..$9) ──
// Sözleşme kaynağı: reference/anthropics/claude-plugins-official/plugins/
// plugin-dev/skills/command-development/SKILL.md satır 212-260.
// KAPSAM DAR: `` !`kabuk` `` (çalıştırma), `@dosya` (gömme) ve `$IF(...)`
// yapıları YAPILMADI — bunlar çalıştırma yüzeyi açar.
{
  const sub = S.substituteArgs;
  check('argüman: $ARGUMENTS tüm argümanları tek dize olarak alır',
    sub('Fix issue #$ARGUMENTS now.', '123') === 'Fix issue #123 now.');
  check('argüman: $1..$9 sıralı belirteçler',
    sub('PR #$1, öncelik $2, sahip $3.', '123 high alice') === 'PR #123, öncelik high, sahip alice.');
  check('argüman: verilmemiş belirteç boş dizeye açılır',
    sub('[$1][$2]', 'tek') === '[tek][]');
  check('argüman: $ARGUMENTS ve konumlu aynı gövdede birlikte çalışır',
    sub('$1 / $ARGUMENTS', 'a b') === 'a / a b', sub('$1 / $ARGUMENTS', 'a b'));
  check('argüman: 9\'dan büyük sayı BÖLÜNMEZ ($10 bozulmaz)',
    sub('maliyet $10 ve $1', '7') === 'maliyet $10 ve 7', sub('maliyet $10 ve $1', '7'));
  check('argüman: tırnaklı bölüt tek belirteçtir',
    sub('ad=$1', '"ali veli"') === 'ad=ali veli', sub('ad=$1', '"ali veli"'));
  check('argüman: dizi de kabul edilir', sub('$1-$2', ['x', 'y']) === 'x-y');
  check('argüman YOKSA metin birebir aynı kalır (geriye uyum)',
    sub('$1 ve $ARGUMENTS', undefined) === '$1 ve $ARGUMENTS'
    && sub('$1', '') === '$1'
    && sub('$1', '   ') === '$1',
    JSON.stringify([sub('$1', undefined), sub('$1', ''), sub('$1', '   ')]));
  check('argüman: uzun metin tavana kırpılır',
    sub('$ARGUMENTS', 'z'.repeat(9000)).length < 9000);
  check('argüman: kanca kod yürütmez (`` !`kabuk` `` dokunulmaz)',
    !/exec|spawn/.test(S.substituteArgs.toString()));
}

// ── argument-hint: katalog modele ne geçirileceğini söyler ──
{
  const withHint = S.parseSkillFile(
    '---\nname: t\ndescription: d\nargument-hint: [pr-number] [priority]\n---\n\nPR #$1',
    't');
  check('argument-hint: ön yüzden okunur', withHint.argHint === '[pr-number] [priority]', JSON.stringify(withHint.argHint));
  check('argument-hint: yoksa boş (katalog bozulmaz)', S.parseSkillFile('---\nname: t\n---\n\ng', 't').argHint === '');
  check('argument-hint: katalog satırında görünür',
    S.catalogLine({ name: 't', description: 'd', argHint: '[x]', source: 'user' }) === '- t — d [argüman: [x]] (user)',
    S.catalogLine({ name: 't', description: 'd', argHint: '[x]', source: 'user' }));
  check('argument-hint: ipucu yoksa satır ESKİ GİBİ kalır',
    S.catalogLine({ name: 't', description: 'd', source: 'user' }) === '- t — d (user)');
  // loadSkillBody argümanı: uçtan uca (dosya üzerinden).
  const ah = mk(path.join(ws, '.remona', 'skills'), 'argulu',
    '---\nname: argulu\ndescription: argüman alır\nargument-hint: [isim]\n---\n\nMerhaba $1, ikinci: $2');
  const r = S.loadSkillBody(S.findSkill(S.loadSkills(ws, { home: '' }), 'argulu'), 'dünya');
  check('uçtan uca: loadSkillBody gövdeye argüman geçirir',
    r.ok && r.text === 'Merhaba dünya, ikinci: ' && r.argsApplied === true, JSON.stringify(r.text));
  const r2 = S.loadSkillBody(S.findSkill(S.loadSkills(ws, { home: '' }), 'argulu'));
  check('uçtan uca: argümansız çağrı ham gövdeyi verir',
    r2.ok && r2.text === 'Merhaba $1, ikinci: $2' && r2.argsApplied === false, JSON.stringify(r2.text));
}

fs.rmSync(tmp, { recursive: true, force: true });

// ── rapor ──
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
process.exit(failed === 0 ? 0 : 1);
