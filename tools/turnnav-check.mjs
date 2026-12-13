#!/usr/bin/env node
// Sohbet turu gezgini denetimi (ZCode `v4-turn-navigator` uyarlaması).
//
// KAPSAM:
//   · renderer/turn-nav.js SAF parçaları: tur üretimi (alt ajan raporu tur
//     değildir), içerik dizisi düzleştirme, çentik ölçeği, etkin tur, eşikler
//   · HTML kabuğu: #chatScroll içinde #messages + #turnNav + #turnTip, script
//   · app.js bağlantısı: her render yolunda renderTurnNav, kaydırmada
//     updateActive, tıklamada hedefe kaydırma, pencere boyutunda layout
//   · CSS: çentik/önizleme kuralları, etkin tur, reduced-motion
//
// NEGATİF TEST: eşik/ölçek bozulunca ve HTML'den #turnNav silinince kapı
// DÜŞMELİ (duyarlılık; gerçek dosyalara dokunulmaz).
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'renderer', 'styles.css'), 'utf8');
const appJs = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
const T = require(path.join(root, 'renderer', 'turn-nav.js'));

let failed = 0;
let checks = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) {
    failed++;
    console.error('FAIL  ' + name + (detail ? '\n      ' + detail : ''));
  } else {
    console.log('ok    ' + name);
  }
}

// ── 1. Saf mantık ──────────────────────────────────────────────────────────

const empty = T.build({ messages: [{ role: 'assistant', content: 'yanıt' }] });
check('boş sohbet: tur yok', empty.length === 0, JSON.stringify(empty));

const chat = {
  messages: [
    { role: 'user', content: 'birinci soru' },
    { role: 'assistant', content: 'birinci yanıt' },
    { role: 'user', content: 'ikinci soru' },
    { role: 'assistant', timeline: [
      { kind: 'reasoning', text: 'düşünce' },
      { kind: 'text', text: 'ikinci yanıt' },
      { kind: 'tool', name: 'read_file', args: '{}' },
    ] },
  ],
};
const items = T.build(chat);
check('iki tur: iki çentik', items.length === 2, JSON.stringify(items));
check('tur: kullanıcı önizlemesi', items[0]?.user === 'birinci soru');
check('tur: asistan önizlemesi', items[0]?.assistant === 'birinci yanıt');
check('tur: timeline yalnız METİN parçasını alır',
  items[1]?.assistant === 'ikinci yanıt' && !items[1].assistant.includes('düşünce'), JSON.stringify(items[1]));
check('tur: indeks kullanıcı mesajının indeksidir', items[0]?.index === 0 && items[1]?.index === 2);

const withSub = T.build({ messages: [
  { role: 'user', content: 'soru' },
  { role: 'assistant', content: 'yanıt' },
  { role: 'user', content: 'alt ajan raporu', meta: { subReport: true } },
  { role: 'assistant', content: 'rapor yanıtı' },
] });
check('alt ajan raporu tur SAYILMAZ', withSub.length === 1, JSON.stringify(withSub));

const parts = T.textOf([{ type: 'text', text: 'a' }, { type: 'image', url: 'x' }, { type: 'text', text: 'b' }]);
check('içerik dizisi düzleştirilir', parts === 'a\nb', JSON.stringify(parts));

check('ölçek: boş yanıt en kısa', T.scaleOf('') === T.SCALE_MIN);
check('ölçek: uzun yanıt daha geniş', T.scaleOf('x'.repeat(900)) > T.scaleOf('x'.repeat(80)));
check('ölçek: 1 sınırını aşmaz', T.scaleOf('x'.repeat(5000)) <= 1);

const pos = [{ top: 0 }, { top: 500 }, { top: 1000 }];
check('etkin tur: en üstte birinci', T.activeIndex(pos, 0, 600, 1600) === 0);
check('etkin tur: ortada ikinci', T.activeIndex(pos, 600, 600, 1600) === 1);
check('etkin tur: dipte son tur', T.activeIndex(pos, 1000, 600, 1600) === 2);
check('etkin tur: boş liste -1', T.activeIndex([], 0, 600, 1600) === -1);

check('eşik: 2 tur + geniş panel görünür', T.visible([{}, {}], T.MIN_WIDTH) === true);
check('eşik: tek tur görünmez', T.visible([{}], 1600) === false);
check('eşik: dar panel görünmez', T.visible([{}, {}], T.MIN_WIDTH - 1) === false);

// ── 2. Kabuk ve bağlantı (statik) ──────────────────────────────────────────

check('HTML: #chatScroll kabuğu var', html.includes('id="chatScroll"'));
check('HTML: #turnNav var', html.includes('id="turnNav"'));
check('HTML: #turnTip var', html.includes('id="turnTip"'));
check('HTML: tur gezgini varsayılan GİZLİ', /id="turnNav"[^>]*\bhidden\b/.test(html));
check('HTML: nav mesaj kabının DIŞINDA',
  html.indexOf('id="turnNav"') > html.indexOf('id="messages"')
    && html.indexOf('id="turnNav"') < html.indexOf('id="emptyState"'));
check('HTML: turn-nav.js app.js\'ten önce yüklenir',
  html.indexOf('<script src="turn-nav.js">') > 0
    && html.indexOf('<script src="turn-nav.js">') < html.indexOf('<script src="app.js">'));

check('app.js: renderTurnNav yardımcısı', /function renderTurnNav\(chat\)/.test(appJs));
check('app.js: her üç render yolunda çağrı',
  (appJs.match(/renderTurnNav\(chat\);/g) || []).length >= 3,
  String((appJs.match(/renderTurnNav\(chat\);/g) || []).length));
check('app.js: kabuk görünürlüğü', /chatScroll\.hidden = !chat/.test(appJs));
check('app.js: kaydırmada etkin tur', /RemonaTurnNav\.updateActive\(\)/.test(appJs));
check('app.js: init + hedefe kaydırma',
  /RemonaTurnNav\.init\(\{/.test(appJs) && /onJump: \(idx\)/.test(appJs));
check('app.js: pencere boyutunda layout', /RemonaTurnNav\.layout\(\)/.test(appJs));

check('CSS: .turn-nav kuralı', /\.turn-nav\s*\{/.test(css));
check('CSS: çentik kuralı', /\.tn-bar\s*\{/.test(css));
check('CSS: etkin tur vurgusu', /\.tn-item\[aria-current="location"\]/.test(css));
check('CSS: önizleme kutusu', /\.turn-tip\s*\{/.test(css));
check('CSS: reduced-motion', /@media \(prefers-reduced-motion: reduce\)[\s\S]{0,400}\.turn-nav/.test(css));

// ── 3. Duyarlılık (bozuk kopya) ────────────────────────────────────────────

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-turnnav-'));
try {
  const broken = fs.readFileSync(path.join(root, 'renderer', 'turn-nav.js'), 'utf8')
    .replace('const MIN_TURNS = 2;', 'const MIN_TURNS = 1;')
    .replace('const MIN_WIDTH = 864;', 'const MIN_WIDTH = 0;');
  const brokenFile = path.join(tmp, 'turn-nav-broken.js');
  fs.writeFileSync(brokenFile, broken, 'utf8');
  const B = require(brokenFile);
  check('duyarlılık: eşik bozulunca tek tur/dar panel de görünür',
    B.visible([{}], 100) === true && T.visible([{}], 100) === false);

  const scaleBroken = fs.readFileSync(path.join(root, 'renderer', 'turn-nav.js'), 'utf8')
    .replace('const SCALE_MIN = 0.42;', 'const SCALE_MIN = 1.4;');
  const scaleFile = path.join(tmp, 'turn-nav-scale.js');
  fs.writeFileSync(scaleFile, scaleBroken, 'utf8');
  const S = require(scaleFile);
  check('duyarlılık: ölçek bozulunca alt sınır tutmaz', S.scaleOf('x') < S.SCALE_MIN);

  const brokenHtml = html.replace(/<nav id="turnNav"[\s\S]*?<\/nav>/, '');
  check('duyarlılık: #turnNav silinince kapı düşer', !brokenHtml.includes('id="turnNav"'));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n=== turnnav-check === ${checks - failed}/${checks} geçti`);
process.exit(failed ? 1 : 0);
