#!/usr/bin/env node
// Zamanlanmış görevler testi (saf; Electron'suz).
//
// renderer/automations.js: normalize (geçersiz kayıt düşer), zaman matematiği
// (interval/günlük), due mantığı ve koşu geçmişi kırpma doğrulanır.
//
// Kullanım: node tools/automations-check.mjs
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const A = require(path.join(appDir, 'renderer', 'automations.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const task = (over = {}) => A.normalizeTask({
  id: 't1', name: 'Sabah özeti', prompt: 'repoyu özetle', mode: 'agent',
  intervalMin: 30, createdAt: 1000, ...over,
});

// ── normalize ──
check('normalize: geçerli görev', !!task());
check('normalize: promptsuz düşer', !task({ prompt: '   ' }));
check('normalize: adsız düşer', !task({ name: '' }));
check('normalize: komut yok (ne interval ne günlük) düşer', !task({ intervalMin: 0, dailyAt: '' }));
check('normalize: 5 dk altı aralık düşer', !task({ intervalMin: 4 }));
check('normalize: bozuk saat biçimi düşer', !task({ intervalMin: 0, dailyAt: '9am' }));
check('normalize: dailyAt biçimi kalır', task({ intervalMin: 0, dailyAt: '09:00' }).dailyAt === '09:00');
check('normalize: geçmiş kırpılır', (() => {
  const h = Array.from({ length: 30 }, (_, i) => ({ at: i, ok: true }));
  const t = A.normalizeTask({ id: 't9', name: 'x', prompt: 'y', intervalMin: 15, history: h });
  return !!t && t.history.length === A.HISTORY_MAX;
})());
check('normalizeList: kimlik tekilleştirme', A.normalizeList([task(), task(), null]).length === 1);

// ── zaman matematiği: interval ──
{
  const t = task(); // 30 dk
  const from = Date.UTC(2026, 9, 6, 9, 0, 0);
  check('advance: interval from+aralık', A.advance(t, from) === from + 30 * 60000);
  check('initialNextRun: kaydettikten sonra ilk tetik', A.initialNextRun(t, from) === from + 30 * 60000);
  check('isDue: süresi gelmemiş', !A.isDue({ ...t, nextRunAt: from + 60000, enabled: true }, from));
  check('isDue: süresi geldi', A.isDue({ ...t, nextRunAt: from, enabled: true }, from + 1));
  check('isDue: kapalı görev asla', !A.isDue({ ...t, nextRunAt: from, enabled: false }, from + 1));
  check('isDue: tetiksiz görev asla', !A.isDue({ ...t, nextRunAt: 0 }, from + 1));
}

// ── zaman matematiği: günlük (yerel saat; test de yerel saatle kurulur) ──
{
  const d = task({ intervalMin: 0, dailyAt: '09:00' });
  // Bugün yerel 10:00 → 09:00 geçti: yarın 09:00
  const from = new Date(2026, 9, 6, 10, 0, 0).getTime();
  const expected = new Date(2026, 9, 6, 10, 0, 0);
  expected.setHours(9, 0, 0, 0);
  expected.setDate(expected.getDate() + 1);
  check('advance: günlük — yarına atlar', A.advance(d, from) === expected.getTime(),
    `${new Date(A.advance(d, from)).toLocaleString()} / ${expected.toLocaleString()}`);
  // Aynı gün, saat gelmemişse bugün
  const from2 = new Date(2026, 9, 6, 7, 0, 0).getTime();
  check('advance: günlük — bugün kala', A.advance(d, from2) === new Date(2026, 9, 6, 9, 0, 0).getTime(),
    `${new Date(A.advance(d, from2)).toLocaleString()}`);
  check('dueTasks: yalnız vadesi gelenler', (() => {
    const a = { ...task({ id: 'a' }), nextRunAt: 100, enabled: true };
    const b = { ...task({ id: 'b' }), nextRunAt: 900, enabled: true };
    const c = { ...task({ id: 'c' }), nextRunAt: 50, enabled: false };
    return A.dueTasks([a, b, c], 500).map((x) => x.id).join(',') === 'a';
  })());
}

// ── afterRun ──
{
  const t = task();
  const now = 5_000_000;
  const u = A.afterRun(t, now, { ok: false, durationMs: 1500, chatId: 'c7', error: 'ağ koptu' });
  check('afterRun: lastRunAt yazıldı', u.lastRunAt === now);
  check('afterRun: nextRunAt ileri alındı', u.nextRunAt === now + 30 * 60000);
  check('afterRun: geçmiş satırı', u.history[0].ok === false && u.history[0].chatId === 'c7' && u.history[0].durationMs === 1500);
  check('afterRun: hatasıız koşu', A.afterRun(t, now, { ok: true, chatId: 'c8' }).history[0].ok === true);
}

// ── proje bağı (görev artık projeye özel) ──
{
  check('normalize: projectId taşınır', task({ projectId: 'p1' }).projectId === 'p1');
  check('normalize: projectId yoksa boş kalır', task().projectId === '');
  check('normalize: bozuk projectId metne çevrilir (düşmez)', task({ projectId: 42 }).projectId === '42');

  const projects = [
    { id: 'pa', name: 'Alfa' },
    { id: 'pb', name: 'Beta' },
    { id: 'pc', name: 'Boş proje' },
  ];
  const tasks = [
    task({ id: 't1', projectId: 'pb' }),
    task({ id: 't2', projectId: 'pa' }),
    task({ id: 't3', projectId: '' }),
    task({ id: 't4', projectId: 'yokboyle' }), // silinmiş proje
    task({ id: 't5', projectId: 'pa' }),
  ];
  const groups = A.groupTasks(tasks, projects);
  check('groupTasks: yalnız dolu proje grupları (boş proje çizilmez)',
    groups.map((g) => g.id).join(',') === 'pa,pb,', groups.map((g) => `${g.id}:${g.tasks.length}`).join(' '));
  check('groupTasks: grup sırası verilen proje sırası', groups[0].id === 'pa' && groups[1].id === 'pb');
  check('groupTasks: grup adı taşınır', groups[0].name === 'Alfa' && groups[1].name === 'Beta');
  check('groupTasks: projesizler en sonda tek grup',
    groups[groups.length - 1].id === '' && groups[groups.length - 1].tasks.length === 2);
  check('groupTasks: silinmiş projeye bağlı görev projesize düşer (kendini onarır)',
    groups[groups.length - 1].tasks.some((t) => t.id === 't4'));
  check('groupTasks: görevler bölünmez (toplam korunur)',
    groups.reduce((n, g) => n + g.tasks.length, 0) === tasks.length);
  check('groupTasks: proje listesi boşsa hepsi projesiz',
    (() => { const g = A.groupTasks(tasks, []); return g.length === 1 && g[0].id === '' && g[0].tasks.length === tasks.length; })());
  check('groupTasks: projesiz görev yoksa projesiz grup çizilmez',
    A.groupTasks([task({ id: 'x', projectId: 'pa' })], projects).every((g) => g.id !== ''));
  check('groupTasks: bozuk kayıtlar düşer (normalizeList süzgeci)',
    A.groupTasks([null, { id: '', name: 'boş' }, task({ id: 'ok', projectId: 'pa' })], projects)[0].tasks.length === 1);
  check('groupTasks: girdi dizisi değiştirilmez', (() => {
    const src = [task({ id: 'z', projectId: 'pa' })];
    const copy = JSON.parse(JSON.stringify(src));
    A.groupTasks(src, projects);
    return JSON.stringify(src) === JSON.stringify(copy);
  })());
}

// ── kaynak bağlantısı (UI gerçekten görevin projesinde koşuyor mu) ──
{
  const appSrc = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(appDir, 'renderer', 'index.html'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
  const flat = appSrc.replace(/\s+/g, ' ');

  check('app: panel projeye göre gruplar (groupTasks çağrılır)',
    /A\.groupTasks\s*\(\s*tasks,\s*sortedProjects\(\)\s*\)/.test(appSrc));
  check('app: grup başlığı projeyi/projesizliği yazar',
    /task-group-head/.test(appSrc) && /'Projesiz'/.test(appSrc));
  check('app: görev modalı proje seçicisi taşır',
    /id="tProject"/.test(appSrc) && /function taskProjectOptions\(/.test(appSrc));
  check('app: kayıt projectId yazar', /projectId:\s*\$\('#tProject'\)\.value/.test(appSrc));
  check('app: koşu sohbeti görevin projesine bağlar',
    /projectId:\s*taskProjectId/.test(flat), 'buildChat projectId');
  check('app: koşu SEÇİLİ projeyi miras almaz (eski hata)',
    /resolveWorkspace\(\{\s*projectId:\s*taskProjectId,\s*workspace:\s*''\s*\},\s*\{\s*inheritActive:\s*false\s*\}\)/.test(flat)
    && !/resolveWorkspace\(\{\s*projectId:\s*state\.activeProjectId/.test(flat));
  check('app: proje silinince görev bağı düşer (kopya yazılmaz)',
    /state\.config\.automations\s*=\s*taskList\(\)\.map\(\(t\)\s*=>\s*t\.projectId === p\.id \? \{ \.\.\.t, projectId: '' \} : t\)/.test(flat));
  check('app: açılış göçü yetim görev kimliğini temizler',
    /for \(const t of state\.config\.automations \|\| \[\]\)/.test(flat)
    && /t\.projectId && !projectById\(t\.projectId\)/.test(flat));
  check('app: paletten projeye bağlı görev kurulur',
    /push\('task-new-' \+ p\.id/.test(appSrc) && /openTaskModal\(null, p\.id\)/.test(appSrc));
  check('app: düzenleme aç/kapat + geçmişi sıfırlamaz',
    /enabled: prev \? prev\.enabled !== false : true/.test(flat)
    && /history: prev \? prev\.history : \[\]/.test(flat));
  check('app: görev modalı dinleyicisi modal oluşunca bağlanır (Kaydet çalışır)',
    /function bindTaskModal\(\)/.test(appSrc)
    && /bindTaskModal\(\); \/\/ modal bu turda oluşturuldu/.test(flat)
    && !/function wireTaskModal\(\) \{ \$\(.btnTaskAdd.\)\.onclick[\s\S]{0,80}if \(!mask\) return;/.test(appSrc),
    'eskiden açılışta #modalTask yoktu → Kaydet/İptal bağlanmıyordu');
  check('html: görev paneli proje bağını anlatır',
    /Her görev bir projeye bağlıdır/.test(htmlSrc.replace(/\s+/g, ' ')));
  check('css: grup başlığı + ipucu stilleri var',
    /\.task-group-head\b/.test(cssSrc) && /\.task-project-hint\b/.test(cssSrc));
}

// ── sonuç ──
const failed = results.filter((r) => !r.pass);
for (const r of results) console.log((r.pass ? '  ✓ ' : '  ✗ ') + r.name + (r.extra ? '  [' + r.extra + ']' : ''));
console.log(failed.length ? `FAIL ${failed.length}/${results.length}` : `PASS ${results.length}/${results.length}`);
process.exit(failed.length ? 1 : 0);
