#!/usr/bin/env node
// GÖREV LİSTESİ (todo) denetimi — providers/agent.js aracı + renderer/app.js paneli.
//
// Sözleşme: model `todo` aracına her çağrıda listenin TAMAMINI verir (replace
// semantiği); liste arayüzde sohbetin son todo çağrısından türetilir, listeyi
// KULLANICI da işaretleyebilir (bitirdim / geri al) ve etkin liste sonraki
// koşuya `request.todos` olarak geri gider. Denetim üç katmanı ayrı sınar:
//
//   1) ÇEKİRDEK (gerçek kod): durum normalizasyonu, aracın replace semantiği,
//      tavanlar (madde sayısı/uzunluk), takma adlar (content/items), hatırlatma
//      metni ve kadansı, araç kümesi/şeması.
//   2) PANEL MANTIĞI (gerçek koddan çalıştırılır): `renderer/app.js` içindeki
//      saf fonksiyonlar (parseTodoArgs/parseTodoOutput/todoDerived/
//      applyTodoEdit) kaynaktan çıkarılıp Node'da koşturulur — böylece liste
//      türetimi ve KULLANICI İŞARETİ davranışı gerçek kodla doğrulanır
//      (kopyalanmış bir taklit değil).
//   3) BAĞLANTI (kaynak iddiaları): panel DOM sözleşmesi (li.todo-item kökü,
//      .todo-head, .todo-count), erişilebilirlik, kalıcılık, koşuya taşıma ve
//      package.json kapısı.
//
// Kullanım: node tools/todo-check.mjs
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AG = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const src = (rel) => fs.readFileSync(path.join(appDir, rel), 'utf8');

// ── 1) çekirdek: aracın sözleşmesi ─────────────────────────────────────────

{
  const st = AG.normalizeTodoStatus;
  check('durum: eş adlar kanonikleşir (done/complete/finished/closed → completed)',
    st('done') === 'completed' && st('Complete') === 'completed' && st('finished') === 'completed' && st('closed') === 'completed');
  check('durum: süren adlar (doing/active/current/in-progress → in_progress)',
    st('doing') === 'in_progress' && st('active') === 'in_progress' && st('current') === 'in_progress' && st('in-progress') === 'in_progress');
  check('durum: tanınmayan/boş değer → pending (uydurma durum yok)',
    st('') === 'pending' && st(null) === 'pending' && st(undefined) === 'pending' && st('???') === 'pending');
}

{
  const rs = { todos: [] };
  const r = AG.todoTool({ todos: [{ text: 'birinci', status: 'in_progress' }, { text: 'ikinci', status: 'pending' }] }, rs);
  check('araç: liste KOŞU durumuna yazılır (runState.todos)', Array.isArray(rs.todos) && rs.todos.length === 2 && rs.todos[0].status === 'in_progress');
  check('araç: gösterim sayacı "todo N/M"', r.display === 'todo 0/2', r.display);
  check('araç: çıktı biçimi [~]/[ ] + "N/M done" (panel bu biçimi de okuyabilir)',
    /\[~\] birinci/.test(r.output) && /\[ \] ikinci/.test(r.output) && /0\/2 done/.test(r.output), r.output);

  // REPLACE semantiği: ikinci çağrı önceki listeyi TAMAMEN değiştirir.
  AG.todoTool({ todos: [{ text: 'üçüncü', status: 'completed' }] }, rs);
  check('araç: REPLACE semantiği (her çağrı tam listeyi verir)', rs.todos.length === 1 && rs.todos[0].text === 'üçüncü', JSON.stringify(rs.todos));

  const clr = AG.todoTool({ todos: [] }, rs);
  check('araç: boş liste "task list cleared" (panel gizlenir)', clr.output === 'task list cleared' && rs.todos.length === 0, clr.output);

  const noArgs = AG.todoTool({}, rs);
  check('araç: `todos` dizisi yoksa dürüst hata + şema yazar',
    noArgs.isError === true && /todos/.test(noArgs.output) && /pending/.test(noArgs.output), noArgs.output);
}

{
  const rs = { todos: [] };
  // ZCode TodoWrite sözcüğü: items + content.
  AG.todoTool({ items: [{ content: 'takma adla geldi', status: 'done' }] }, rs);
  check('araç: `items` + `content` takma adları kabul (ZCode TodoWrite)',
    rs.todos.length === 1 && rs.todos[0].text === 'takma adla geldi' && rs.todos[0].status === 'completed', JSON.stringify(rs.todos));

  AG.todoTool({ todos: [{ text: '  çok   boşluklu \n madde  ', status: 'pending' }] }, rs);
  check('araç: madde metni tek boşluğa indirgenir', rs.todos[0].text === 'çok boşluklu madde', rs.todos[0].text);

  AG.todoTool({ todos: [{ text: '   ', status: 'pending' }, { text: 'kalan', status: 'pending' }] }, rs);
  check('araç: metinsiz madde atılır', rs.todos.length === 1 && rs.todos[0].text === 'kalan');

  AG.todoTool({ todos: [{ text: 'x'.repeat(400), status: 'pending' }] }, rs);
  check('araç: uzun madde kırpılır (200 karakter tavanı, "…" ile)',
    rs.todos[0].text.length === 201 && rs.todos[0].text.endsWith('…'), String(rs.todos[0].text.length));

  const many = Array.from({ length: 60 }, (_, i) => ({ text: 'madde ' + i, status: 'pending' }));
  const over = AG.todoTool({ todos: many }, rs);
  check('araç: 50 üstü madde reddedilir (liste şişmez)', over.isError === true && /üst sınır/.test(over.output), over.output);

  // Dizi olmayan madde (ham metin) de kabul edilir: model bazen düz metin verir.
  AG.todoTool({ todos: ['düz metin madde'] }, rs);
  check('araç: düz metin maddesi de kabul edilir', rs.todos.length === 1 && rs.todos[0].text === 'düz metin madde');
}

{
  const list = [{ text: 'a', status: 'completed' }, { text: 'b', status: 'in_progress' }, { text: 'c', status: 'pending' }];
  check('yardımcı: countTodoDone yalnız completed sayar', AG.countTodoDone(list) === 1);
  check('yardımcı: renderTodoList [x]/[~]/[ ] + "N/M done"',
    AG.renderTodoList(list) === '[x] a\n[~] b\n[ ] c\n\n1/3 done', JSON.stringify(AG.renderTodoList(list)));
  const rem = AG.renderTodoReminderList(list);
  check('yardımcı: hatırlatma listesi numaralı + açık durum sözcüğü',
    /^\[1\. \[completed\] a$/m.test(rem) && /^2\. \[in_progress\] b$/m.test(rem) && rem.trim().endsWith(']'), rem);
  const txt = AG.todoReminderText({ todos: list });
  check('hatırlatma: araç adı geçer, nazik olduğu söylenir ve liste gömülür',
    /todo tool/.test(txt) && /gentle reminder/.test(txt) && /existing contents of your todo list/.test(txt) && /1\. \[completed\] a/.test(txt));
  check('hatırlatma: liste boşken de gider (iş adımlara ayrılsın)',
    /gentle reminder/.test(AG.todoReminderText({ todos: [] })) && !/existing contents/.test(AG.todoReminderText({ todos: [] })));
  check('kadans: TODO_REMINDER_INTERVAL dışa açık sabittir (kapı tek kaynaktan okur)', AG.TODO_REMINDER_INTERVAL === 10);
}

{
  const modes = ['plan', 'ask', 'build', 'full'];
  const missing = modes.filter((m) => !AG.toolNamesForMode(m).includes('todo'));
  check('araç kümesi: `todo` DÖRT modda da sunulur (görev listesi her modda)', missing.length === 0, 'eksik=' + missing.join(','));
  const schema = AG.schemasForMode('full').find((s) => s && s.name === 'todo');
  check('şema: todo aracı `todos` dizisini ZORUNLU tutar',
    !!schema && schema.parameters && Array.isArray(schema.parameters.required) && schema.parameters.required.includes('todos'),
    JSON.stringify(schema && schema.parameters && schema.parameters.required));
}

// ── 2) panel mantığı: gerçek fonksiyonlar kaynaktan çıkarılıp çalıştırılır ──
//
// Panel fonksiyonları bir IIFE içinde yaşar (dışa açılmaz) ve tarayıcı DOM'una
// dokunur. Burada YALNIZ saf olanlar (ayrıştırma/türetim/işaret katmanı)
// kaynaktan çıkarılır: kopyalanmış bir taklit değil, GÖNDERİLEN kodun kendisi
// koşar. Çıkarıcı yorum ve dize literallerini atlar (metin içindeki `{`
// parantez sayımını bozmasın — parseTodoArgs'ta `startsWith('{')` var).

function extractFunction(source, name) {
  const re = new RegExp('(^|\\n)\\s*function\\s+' + name + '\\s*\\(');
  const m = re.exec(source);
  if (!m) return null;
  const start = source.indexOf('function', m.index);
  const open = source.indexOf('{', start);
  if (open < 0) return null;
  let depth = 0;
  let mode = null; // ' tek tırnak · " çift tırnak · ` şablon · // satır · /* blok
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    const n = source[i + 1];
    if (mode === '//') { if (c === '\n') mode = null; continue; }
    if (mode === '/*') { if (c === '*' && n === '/') { mode = null; i += 1; } continue; }
    if (mode === "'" || mode === '"' || mode === '`') {
      if (c === '\\') { i += 1; continue; }
      if (c === mode) mode = null;
      continue;
    }
    if (c === '/' && n === '/') { mode = '//'; i += 1; continue; }
    if (c === '/' && n === '*') { mode = '/*'; i += 1; continue; }
    if (c === "'" || c === '"' || c === '`') { mode = c; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return source.slice(start, i + 1); }
  }
  return null;
}

const appSrc = src('renderer/app.js');
const PURE = ['normalizeTodoStatus', 'parseTodoArgs', 'parseTodoOutput', 'todoDerived', 'applyTodoEdit'];
const bodies = PURE.map((n) => extractFunction(appSrc, n));
const extracted = bodies.every(Boolean);
check('panel: saf fonksiyonlar kaynaktan çıkarılabildi (denetim gerçek kodu koşar)', extracted,
  PURE.filter((n, i) => !bodies[i]).join(',') || '');

const R = extracted
  ? new Function(`${bodies.join('\n')}\nreturn { normalizeTodoStatus, parseTodoArgs, parseTodoOutput, todoDerived, applyTodoEdit };`)()
  : null;

if (R) {
  const msgs = (todos) => [{ timeline: [{ kind: 'tool', name: 'todo', args: { todos } }] }];

  // — türetim: argümanlar (JSON) önce, araç çıktısı yedek —
  const vArgs = { messages: msgs([{ text: 'a', status: 'pending' }, { text: 'b', status: 'in_progress' }]) };
  const d1 = R.todoDerived(vArgs);
  check('türetim: araç argümanlarından liste okunur', !!d1 && d1.length === 2 && d1[1].status === 'in_progress', JSON.stringify(d1));

  const vOut = { messages: [{ timeline: [{ kind: 'tool', name: 'todo', args: null, output: '[x] bitti\n[~] sürüyor\n[ ] kalan\n\n1/3 done' }] }] };
  const d2 = R.todoDerived(vOut);
  check('türetim: argüman yoksa ARAÇ ÇIKTISINDAN okunur ([x]/[~]/[ ])',
    !!d2 && d2.length === 3 && d2[0].status === 'completed' && d2[1].status === 'in_progress', JSON.stringify(d2));

  const vNone = { messages: [{ timeline: [{ kind: 'tool', name: 'read_file', args: null, output: '' }] }] };
  check('türetim: todo çağrısı yoksa panel için liste YOK (null)', R.todoDerived(vNone) === null);
  check('türetim: akış ortası yarım JSON yok sayılır', R.todoDerived({ messages: [{ timeline: [{ kind: 'tool', name: 'todo', args: '{"todos":[{"text":"a"' }] }] }) === null);

  // — kullanıcı işareti: METNE bağlı katman, donmuş liste DEĞİL —
  const base = [{ text: 'a', status: 'pending' }, { text: 'b', status: 'pending' }, { text: 'c', status: 'pending' }];
  const marked = R.applyTodoEdit({ todoEdit: { a: 'completed' } }, base);
  check('işaret: yalnız DOKUNULAN madde sabitlenir',
    marked[0].status === 'completed' && marked[1].status === 'pending' && marked[2].status === 'pending', JSON.stringify(marked));

  // BULUNAN REGRESYON: işaret anındaki tüm liste dondurulunca modelin öteki
  // maddelerdeki güncellemeleri görünmez oluyordu.
  const modelMovedOn = [{ text: 'a', status: 'in_progress' }, { text: 'b', status: 'in_progress' }, { text: 'c', status: 'pending' }];
  const after = R.applyTodoEdit({ todoEdit: { a: 'completed' } }, modelMovedOn);
  check('işaret: modelin ÖTEKİ maddelerdeki güncellemesi AKAR (donmuş liste değil)',
    after[0].status === 'completed' && after[1].status === 'in_progress' && after[2].status === 'pending', JSON.stringify(after));

  const renamed = [{ text: 'a (yeni metin)', status: 'pending' }, { text: 'b', status: 'pending' }];
  check('işaret: madde metni değişirse işaret kendiliğinden DÜŞER (bayat işaret yapışmaz)',
    R.applyTodoEdit({ todoEdit: { a: 'completed' } }, renamed)[0].status === 'pending');

  check('işaret: tanınmayan metin işareti listeyi değiştirmez',
    R.applyTodoEdit({ todoEdit: { zzz: 'completed' } }, base).every((t) => t.status === 'pending'));
  check('işaret: bozuk değer (dizi) yok sayılır',
    R.applyTodoEdit({ todoEdit: ['a'] }, base).every((t) => t.status === 'pending'));
  check('işaret: işaret yoksa liste AYNEN döner (kimlik korunur)', R.applyTodoEdit({}, base) === base);
  check('işaret: durum değeri normalize edilir (DONE → completed)',
    R.applyTodoEdit({ todoEdit: { a: 'DONE' } }, base)[0].status === 'completed');
  check('işaret: kullanıcı bir maddeyi geri alabilir (completed → pending)',
    R.applyTodoEdit({ todoEdit: { a: 'pending' } }, [{ text: 'a', status: 'completed' }])[0].status === 'pending');
}

// ── 3) bağlantı, DOM sözleşmesi ve kalıcılık ────────────────────────────────

{
  check('panel: satır kökü <li class="todo-item …"> (DOM sözleşmesi korunur)',
    /<li class="todo-item \$\{TODO_CLASS/.test(appSrc));
  check('panel: işaret düğmesi li İÇİNDE (satır kökü düğme değil)',
    /data-todo-toggle="\$\{i\}"/.test(appSrc) && !/<li class="todo-item[^>]*>\s*<button class="todo-item/.test(appSrc));
  check('panel: başlık katla/aç + N/M sayacı korunur (.todo-head/.todo-count)',
    /class="todo-head"/.test(appSrc) && /class="todo-count/.test(appSrc) && /class="chev"/.test(appSrc));
  check('panel: kopyala düğmesi başlığın DIŞINDA (iç içe buton yok)',
    /class="todo-top"/.test(appSrc) && /class="todo-copy icon-btn"/.test(appSrc));
  check('panel: erişilebilirlik (aria-expanded · aria-live · aria-pressed · aria-label)',
    /aria-expanded=/.test(appSrc) && /aria-live="polite"/.test(appSrc) && /aria-pressed=/.test(appSrc) && /aria-label=/.test(appSrc));
  check('panel: katlanmışken süren adım gösterilir (.todo-cur)',
    /class="todo-cur"/.test(appSrc) && /\.todo-panel:not\(\.open\) \.todo-cur/.test(src('renderer/styles.css')));
  check('panel: madde işareti düğme sıfırlaması taşır (CSS)',
    /\.todo-mark \{ background: none; border: 0/.test(src('renderer/styles.css')));

  check('işaret: model durumuna EŞİT işaret SAKLANMAZ (bayat katman birikmez)',
    /if \(next === model\) delete marks\[t\.text\]/.test(appSrc));
  check('işaret: sohbetle kalıcı (persist) ve işaret kalmayınca alan silinir',
    /view\.todoEdit = marks/.test(appSrc) && /delete view\.todoEdit/.test(appSrc) && /persist\(\);\s*\n\s*renderTodoPanel\(view\)/.test(appSrc));
  check('işaret: model durumu ayrı okunur (todoDerived), katman onun üstüne biner',
    /function todoDerived\(/.test(appSrc) && /function todoStateOf\(view\) \{\s*\n\s*const derived = todoDerived\(view\);/.test(appSrc));

  check('bağlantı: ETKİN liste sonraki koşuya gider (request.todos)',
    /todos: todoStateOf\(chat\)/.test(appSrc));
  check('bağlantı: panel tıklaması işaret/kopya/katla dallarına ayrılır',
    /data-todo-toggle/.test(appSrc) && /copyTodoList\(\)/.test(appSrc) && /toggleTodoPanel\(\)/.test(appSrc));
  check('bağlantı: kopyalama Markdown onay kutusu üretir',
    /- \[\$\{mark\(t\.status\)\}\]/.test(appSrc));
  check('bağlantı: katlanma durumu sohbetle saklanır (todoCollapsed)',
    /view\.todoCollapsed/.test(appSrc));

  const agentSrc = src('providers/agent.js');
  check('bağlantı: ajan koşuya gelen listeyi tohumlar (request.todos)',
    /const initialTodos = Array.isArray\(request\.todos\)/.test(agentSrc));
  check('kadans: todo hatırlatması koşu döngüsünde eşiğe bağlı',
    /todoStaleTurns >= TODO_REMINDER_INTERVAL/.test(agentSrc) && /messages\.push\(\{ role: 'system', content: todoReminderText\(runState\) \}\)/.test(agentSrc));
  check('güvenlik: todo aracı hiçbir modda onay sormaz (salt liste, değişiklik yapmaz)',
    /tool === 'todo'/.test(src('providers/permission.js')));
  check('arayüz: görev paneli DOM\'da (#todoPanel)',
    /id="todoPanel"/.test(src('renderer/index.html')));

  const pkg = JSON.parse(src('package.json'));
  check('bağlantı: package.json → check:todo',
    pkg.scripts && pkg.scripts['check:todo'] === 'node tools/todo-check.mjs', JSON.stringify(pkg.scripts && pkg.scripts['check:todo']));
}

// ── sonuç ──
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + String(r.extra).slice(0, 200) : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
process.exit(failed === 0 ? 0 : 1);
