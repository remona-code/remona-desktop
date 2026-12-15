// reMona — kural tabanlı izin motoru (ANA SÜREÇ, saf katman + dosya deposu).
//
// ajan döngüsü `packages/schema/src/permission.ts` + `packages/core/src/
// permission.ts` + `util/wildcard.ts` eşi. Mod tek başına yeterli değildir:
// ajan döngüsü izinleri "mod" değil KURAL LİSTESİ olarak ifade eder. Böylece
// "shell'e izin var ama .env okumaya yok" gibi ifadeler mümkün olur.
//
// SÖZLEŞME (ajan döngüsün birebir):
//
//   · Kural: { action, resource, effect: 'allow'|'deny'|'ask' }
//   · Karar: tüm kurallar düzleştirilir, EN SON eşleşen kural kazanır
//     (`findLast`). Hiç eşleşme yoksa `ask` (varsayılan güvenli).
//   · `deny` ÖNCE denetlenir ve yalnız YAPILANDIRILMIŞ kurallara bakar:
//     kalıcı "her zaman izin ver" kaydı bir `deny`'yi AŞAMAZ.
//   · Ardından kayıtlı izinler de listenin SONUNA eklenir (yani önceliklidir).
//   · Birden çok kaynak varsa: herhangi biri `ask` ise sonuç `ask`,
//     aksi hâlde `allow`. (`deny` zaten elendi.)
//   · Glob: `*` → `.*`, `?` → `.`, sondaki " *" isteğe bağlı grup olur.
//     ajan döngüsü bu, BOŞLUKLU kaynak adları içindir: kabuk komutu
//     `npm test` kalıcı izne `npm *` olarak yazılır ve komutun kendisiyle
//     eşleşir (`npm` de tutulur). Yollar için `src/*` kullanılır.
//     Windows'ta büyük/küçük harf duyarsız. Yollar ters eğik çevrilir;
//     `./`, sürücü harfi gibi başka bir normalleştirme YAPILMAZ.
'use strict';

const fs = require('fs');
const path = require('path');
const appdir = require('./appdir');
// Kabuk komutunun PARÇA düzeyinde çözümü (zincir, iç içelik, ikame, risk).
// Karar burada verilmez; sınıflandırma saf katmandan gelir.
const cmdparse = require('./cmd-parse');

const EFFECTS = new Set(['allow', 'deny', 'ask']);
const WINDOWS = process.platform === 'win32';

// ── glob ───────────────────────────────────────────────────────────────────

// wildcardMatch — ajan döngüsü `util/wildcard.ts:3-13` birebir.
// Dikkat: `**` için ÖZEL durum yoktur; `*` zaten `/` sınırını aşar, bu yüzden
// `*` ile `**` aynıdır. Sondaki " *" → isteğe bağlı grup.
function wildcardMatch(input, pattern) {
  const normalized = String(input == null ? '' : input).replace(/\\/g, '/');
  let escaped = String(pattern == null ? '' : pattern)
    .replace(/\\/g, '/')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  if (escaped.endsWith(' .*')) escaped = escaped.slice(0, -3) + '( .*)?';
  try {
    return new RegExp('^' + escaped + '$', WINDOWS ? 'si' : 's').test(normalized);
  } catch {
    return false; // bozuk kalıp eşleşmez (sessizce izin açmaz)
  }
}

// ── kural normalize ────────────────────────────────────────────────────────

// normalizeRule — bozuk/eksik kuralları güvenli biçime indirger.
// Geçersiz effect `ask`'a düşer (güvenli taraf), boş kaynak `*` olur.
function normalizeRule(rule) {
  const r = rule && typeof rule === 'object' ? rule : {};
  const effect = String(r.effect == null ? '' : r.effect).trim().toLowerCase();
  return {
    action: String(r.action == null ? '*' : r.action).trim() || '*',
    resource: String(r.resource == null ? '*' : r.resource).trim() || '*',
    effect: EFFECTS.has(effect) ? effect : 'ask',
  };
}

function normalizeRules(rules) {
  return (Array.isArray(rules) ? rules : []).map(normalizeRule);
}

// ── değerlendirme ──────────────────────────────────────────────────────────

// evaluate — ajan döngüsü `permission.ts:87-97` birebir: düzleştir, EN SON
// eşleşen kuralı getir; eşleşme yoksa `ask`.
function evaluate(action, resource, ...rulesets) {
  const all = rulesets.flatMap((rs) => normalizeRules(rs));
  let found = null;
  for (const rule of all) {
    if (wildcardMatch(action, rule.action) && wildcardMatch(resource, rule.resource)) found = rule;
  }
  return found || { action: String(action), resource: '*', effect: 'ask' };
}

function merge(...rulesets) {
  return rulesets.flatMap((rs) => normalizeRules(rs));
}

// relevantRules — BlockedError'da gösterilen "bu aksiyona ilgili kurallar"
// (ajan döngüsü `relevant`, permission.ts:169-171).
function relevantRules(action, rules) {
  return normalizeRules(rules).filter((rule) => wildcardMatch(action, rule.action));
}

// decide — tam karar (ajan döngüsü `evaluateInput`, permission.ts:173-189).
// Girdi: { action, resources, save?, metadata? } + yapılandırılmış kurallar
//         + kayıtlı (kalıcı) kurallar.
// Döner: { effect, rules, matched, denyRules }
function decide(input, configured, saved) {
  const action = String(input && input.action != null ? input.action : '');
  const resources = (Array.isArray(input && input.resources) ? input.resources : []).map(String);
  // K2: karar motoruna HAM araç adı verilir — domain kuralları buna bakar.
  const tool = input && input.tool != null ? String(input.tool) : '';
  const base = normalizeRules(configured);
  const savedRules = normalizeRules(saved);
  const domainHost = resources.map((r) => resourceHost(r)).find(Boolean) || '';
  const overlay = [];
  if (tool && domainHost) {
    const alias = actionForTool(tool);
    for (const rule of base.concat(savedRules)) {
      const dr = parseDomainRule(rule.action);
      if (!dr) continue;
      if (dr.tool !== tool && dr.tool !== alias) continue;
      if (hostMatchesDomain(domainHost, dr.domain)) overlay.push(rule);
    }
  }

  // 1) DENY: yalnız yapılandırılmış kurallara bakar. Kalıcı izin bir deny'yi
  //    aşamaz (ajan döngüsü permission.ts:165-167).
  const denyRules = [];
  for (const resource of resources) {
    const hit = evaluate(action, resource, base);
    if (hit.effect === 'deny') denyRules.push(hit);
  }
  // K2: domain kuralı da DENY edebilir (kullanıcının kuralı);
  // kalıcı izin bir deny'yi aşamaz — bu, deny'nin üst değil TA KENDİSİ.
  for (const rule of overlay) {
    if (rule.effect === 'deny') denyRules.push({ action: rule.action, resource: rule.resource, effect: 'deny', domain: true });
  }
  if (denyRules.length) return { effect: 'deny', rules: base.concat(overlay, savedRules), matched: denyRules, denyRules };

  // 2) Kayıtlı izinler SONU eklenir → önceliklidir (ajan döngüsü:176).
  const all = base.concat(overlay, savedRules);
  const effects = resources.map((resource) => evaluate(action, resource, all).effect);
  // 3) Herhangi biri ask ise ask; hepsi allow ise allow. Kaynak yoksa
  //    boş küme üzerinden "ask" çıkmaz → varsayılan ask (ajan döngüsü:178).
  let effect = resources.length === 0 ? 'ask' : (effects.includes('ask') ? 'ask' : 'allow');
  // 4) K2 domain üstünlüğü: eşleşen en sonda gelen kuralın etkisi ask/allow'un
  //    ÜSTÜNE yazar (deny yukarıda tamamlandı); eşleşme yoksa davranış ESKİDEN
  //    BİREBİR AYNI kalır.
  if (overlay.length) {
    const last = overlay[overlay.length - 1];
    if (last.effect !== 'deny') effect = last.effect;
  }
  return { effect, rules: all, matched: resources.map((r) => evaluate(action, r, all)), denyRules: [] };
}

// ── varsayılan kurallar ────────────────────────────────────────────────────

// DEFAULT_AGENT_RULES — ajan döngüsü `packages/schema/src/agent.ts` `Agent.default`.
// NOT: ajan döngüsü `*` deseni `.*` olduğu için `*.env` KÖK ALTINDAKİ .env
// dosyalarını da yakalar (`*` `/` sınırını aşar).
const DEFAULT_AGENT_RULES = [
  { action: '*', resource: '*', effect: 'allow' },
  { action: 'read', resource: '*.env', effect: 'ask' },
  { action: 'read', resource: '*.env.*', effect: 'ask' },
  { action: 'read', resource: '*.env.example', effect: 'allow' },
];

// READ_ACTIONS — okuma ailesi (izin kuralında "read" adıyla geçer).
const READ_ACTIONS = ['read_file', 'grep', 'glob', 'list_dir', 'web_fetch', 'web_search', 'list_mcp_resources', 'read_mcp_resource', 'diagnostics', 'codebase', 'lsp', 'debug'];
const WRITE_ACTIONS = ['write_file', 'edit_file', 'patch', 'generate_image', 'diagram'];
const SHELL_ACTIONS = ['bash', 'shell'];

// Ortam araçlarının OKUMA/ETKİLEŞİM ayrımı. Tek kaynak burasıdır: hem izin
// motoru (kaynak üretimi) hem ajan döngüsü (plan modu reddi) bu kümeleri
// kullanır — iki yerde ayrı liste tutmak eninde sonunda ayrışır.
const BROWSER_READ_ACTIONS = new Set([
  'state', 'text', 'console', 'shot', 'wait', 'wait_for', 'tabs', 'panel', 'help',
  'snapshot', 'aria_snapshot',
  // gözlem + inceleme (sayfa/oturum değişmez)
  'network', 'downloads', 'cookies', 'attr', 'frames',
  // çıktı üretimi: sayfayı değiştirmez, yalnız dosya yazar
  'full_page', 'full_shot', 'pdf',
  // bekleme ailesi
  'wait_for_text', 'wait_for_url',
]);
// reMona yüzeyinde de okuma/yazma ayrımı tek kaynakta: list_apps, list_windows,
// get_app_state (gözlem + isteğe bağlı kare) ve request_access uygulamaya
// dokunmaz; stop_computer_control denetimi KAPATIR, uygulamaya eylem göndermez.
const COMPUTER_READ_ACTIONS = new Set([
  'list_apps', 'list_windows', 'get_app_state', 'request_access', 'stop_computer_control',
  'screen_info', 'screenshot', 'clipboard_get',
  // masaüstü (sky) karşılıkları: `get_window` pencere nesnesini tazeler,
  // `get_window_state` kare ve/veya ağaç okur — ikisi de uygulamaya eylem
  // GÖNDERMEZ. `activate_window` öne getirir (odak çalar), bu yüzden okuma
  // sayılmaz ve ask/full kuralından geçer.
  'get_window', 'get_window_state',
]);

// MODE_RULES — reMona'nın izin modları, kural listesine çevrilir.
// Böylece mod davranışı ajan döngüsü ile AYNI motor üzerinden yürür ve
// kullanıcı kural eklediğinde mod sözleşmesi bozulmaz.
//
// Mod adları reMona sözlüğüyle hizalıdır (kaynak: `Yr` listesi —
// build / guarded / plan / yolo, ayrıca geçerli ama menüde olmayan `edit`):
//   reMona build   → bizde `ask`   (her değişiklikten önce sor)
//   reMona edit    → bizde `build` (dosyaları kendiliğinden düzenle, kabuk yok)
//   reMona guarded → bizde `guarded` (otonom: yalnız riskli komutta sor)
//   reMona plan    → bizde `plan`
//   reMona yolo    → bizde `full`
// Kimlikler (`ask`/`build`) SAKLANIR: store.json, komut paleti ve kapılar bu
// adlara bağlı; reMona da kimlik ile etiketi ayrı tutar (yolo ↔ "Full access").
const MODE_RULES = {
  // Salt okunur: yalnız okuma + yönetişim araçları.
  plan: [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'allow' },
    { action: 'read_file', resource: '*', effect: 'allow' },
    { action: 'grep', resource: '*', effect: 'allow' },
    { action: 'glob', resource: '*', effect: 'allow' },
    { action: 'list_dir', resource: '*', effect: 'allow' },
    { action: 'question', resource: '*', effect: 'allow' },
    { action: 'todo', resource: '*', effect: 'allow' },
    // Kabuk plan modunda SUNULUR (B2b) ama yalnız salt-okunur komutlar koşar.
    // `readonly` kaynağı cmd-parse sınıflandırmasının SONUCUDUR: yazan komut bu
    // kaynağı alamaz, dolayısıyla yukarıdaki `*/*: deny` onu reddeder. Böylece
    // `git status` koşar, `git commit` reddedilir — tek kural, iki davranış.
    { action: 'shell', resource: 'readonly', effect: 'allow' },
    { action: 'bash', resource: 'readonly', effect: 'allow' },
    // Ortam araçları plan modunda yalnız OKUNUR: gömülü tarayıcı paneli
    // incelenebilir (state/text/shot), sayfa/masaüstü değiştirilemez — bunu
    // `*/*:deny` zaten reddediyor, okuma burada açıkça açılır.
    { action: 'browser', resource: 'read', effect: 'allow' },
    // Tasarım araçları plan modunda da açık: ikisi de dosya YAZMAZ
    // (design_preview kareyi userData'ya alır, design_ref yalnız kütüphaneyi
    // okur). Taban `*/*: deny` olduğu için burada açıkça izin isterler.
    { action: 'design_ref', resource: '*', effect: 'allow' },
    { action: 'design_preview', resource: '*', effect: 'allow' },
    // MCP kataloğu: yalnız LİSTELER ve koşu içi etkin kümeyi büyütür — sunucuya
    // istek atmaz, dosya yazmaz. Plan modunda da açık olmalı: araç şemaları
    // tembel yüklenir, model plan yaparken hangi araçların olduğunu görebilmeli.
    { action: 'mcp_tools', resource: '*', effect: 'allow' },
  ],
  // Dosya araçları var, kabuk yok (reMona'nın mevcut build sözleşmesi).
  build: [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'shell', resource: '*', effect: 'deny' },
    { action: 'bash', resource: '*', effect: 'deny' },
    { action: 'question', resource: '*', effect: 'allow' },
  ],
  // "Değişiklikten önce sor": okuma serbest, DEĞİŞTİREN her şey ask.
  ask: [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'write_file', resource: '*', effect: 'ask' },
    { action: 'edit_file', resource: '*', effect: 'ask' },
    { action: 'patch', resource: '*', effect: 'ask' },
    { action: 'generate_image', resource: '*', effect: 'ask' },
    { action: 'diagram', resource: '*', effect: 'allow' },
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'bash', resource: '*', effect: 'ask' },
    { action: 'question', resource: '*', effect: 'allow' },
    // Ortam araçları: dokunan her şey onaylı, okuma serbest. SIRA ÖNEMLİ —
    // kural motoru EN SON eşleşeni kullanır, bu yüzden genel 'ask' kuralları
    // 'read' izinlerinden ÖNCE yazılır.
    { action: 'browser', resource: '*', effect: 'ask' },
    { action: 'computer', resource: '*', effect: 'ask' },
    { action: 'browser', resource: 'read', effect: 'allow' },
    { action: 'computer', resource: 'read', effect: 'allow' },
  ],
  // "Otonom mod" (reMona `guarded`): full gibi çalışır ama kural motorunda kabuk
  // `ask`'tır. Tek karar noktası cmd-parse'tır: agent.js'te kabuk kapısının
  // `allow` kararı (`shellGate.effect === 'allow'`) bu isteği düşürür, yani
  // eşiğin ALTINDAKİ komut sorulmadan geçer. Yüksek risk `ask` olarak kalır;
  // hard deny-listesi (biçimlendirme, gölge kopya silme …) her modda olduğu
  // gibi `deny` döner — o liste moddan bağımsızdır.
  guarded: [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'question', resource: '*', effect: 'allow' },
    { action: 'shell', resource: '*', effect: 'ask' },
    { action: 'bash', resource: '*', effect: 'ask' },
  ],
  // Tam erişim: yalnız hassas dosya politikası (agent.js'te ayrı kapı) devrede.
  full: [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'question', resource: '*', effect: 'allow' },
  ],
};

// MISSING_AGENT_RULES — ajan tanınmıyorsa her şey reddedilir (fail-closed,
// ajan döngüsü `missingAgentPermissions`, permission.ts:19).
const MISSING_AGENT_RULES = [{ action: '*', resource: '*', effect: 'deny' }];

// rulesForMode — moda ait taban kurallar + kullanıcının ek kuralları SONDA
// (yani kazanırlar). `mode` tanınmıyorsa güvenli taraf: `plan`.
function rulesForMode(mode, custom) {
  const base = MODE_RULES[normalizeMode(mode)] || MODE_RULES.plan;
  return merge(base, custom);
}

function normalizeMode(mode) {
  const m = String(mode == null ? '' : mode).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MODE_RULES, m) ? m : 'plan';
}

// ── kaynak (resource) üretimi ──────────────────────────────────────────────

// actionForTool — reMona araç adını ajan döngüsü izin aksiyonuna eşler.
// ajan döngüsü dosya araçlarında `action: "edit"`, kabukta araç adının kendisini
// (`shell`) kullanır. reMona'da iki ad da kural yazımında çalışsın diye
// normalize edilmiş ad üretilir; ayrıca geriye uyum için ham ad korunur.
function actionForTool(tool) {
  const t = String(tool == null ? '' : tool);
  if (READ_ACTIONS.includes(t)) return 'read';
  if (WRITE_ACTIONS.includes(t)) return 'edit';
  if (SHELL_ACTIONS.includes(t)) return 'shell';
  return t;
}

// resourcesForTool — aracın dokunduğu kaynakları üretir.
// ajan döngüsü `file-access.ts`: iç yollar LOKASYONA GÖRE, dış yollar MUTLAK.
// reMona'da sandbox zaten kök dışını reddettiği için kaynak daima göreli yoldur.
function resourcesForTool(tool, args, sandbox) {
  const a = args && typeof args === 'object' ? args : {};
  const rel = (p) => {
    if (p == null || String(p).trim() === '') return null;
    try { return sandbox && typeof sandbox.rel === 'function' ? sandbox.rel(sandbox.resolve(p)) : String(p); }
    catch { return String(p).replace(/\\/g, '/'); }
  };
  const uniq = (list) => Array.from(new Set(list.filter((x) => x != null && x !== '')));

  if (tool === 'read_file' || tool === 'write_file' || tool === 'edit_file') {
    const one = rel(a.path != null ? a.path : a.file_path);
    return uniq([one]);
  }
  if (tool === 'generate_image') {
    const one = rel(a.path != null ? a.path : a.file_path);
    return uniq([one || '*']);
  }
  if (tool === 'glob' || tool === 'grep' || tool === 'list_dir') {
    const raw = String(a.path == null ? '' : a.path).trim();
    const base = raw ? rel(raw) : null;
    // Kök dizin göreli yolda "", "." ya da "./" olarak dönebilir — hepsi
    // "tüm çalışma alanı" demektir; joker üret.
    const v = base == null ? '' : String(base).trim();
    return uniq([v === '' || v === '.' || v === './' ? '*' : v]);
  }
  // diagnostics: incelenen DOSYA LİSTESİ kaynaktır. Boş liste = "projenin
  // tamamı" demektir (joker); böylece "şu klasörü tarama" kuralı yazılabilir.
  if (tool === 'diagnostics') {
    const list = Array.isArray(a.paths) ? a.paths : (a.path != null ? [a.path] : []);
    const paths = list.map(rel).filter((x) => x != null && x !== '');
    return paths.length ? uniq(paths) : uniq(['*']);
  }
  if (tool === 'patch') {
    const raw = String(a.patch_text == null ? '' : a.patch_text);
    const paths = [];
    const re = /\*\*\*\s*(?:Add|Update|Delete)\s+File:\s*(.+)/g;
    let m;
    while ((m = re.exec(raw)) !== null) paths.push(rel(String(m[1] || '').trim()));
    const mv = /\*\*\*\s*Move to:\s*(.+)/g;
    while ((m = mv.exec(raw)) !== null) paths.push(rel(String(m[1] || '').trim()));
    return uniq(paths);
  }
  if (tool === 'bash' || tool === 'shell') {
    // Kabuk için kaynak, komutun kendisidir: kullanıcı "her zaman izin ver"
    // dediğinde komut kalıbı kaydedilir (ajan döngüsü `parsed.commands` eşi).
    const cmd = String(a.command != null ? a.command : (a.cmd != null ? a.cmd : '')).trim();
    return uniq([cmd]);
  }
  if (tool === 'web_fetch') return uniq([String(a.url || '')]);
  // MCP kaynak araçları (ajan döngüsü `mcp-resource.ts` aksiyon adlarıyla eşi):
  // listeleme sunucu ADINI, okuma ise `sunucu:uri` çiftini denetler — böylece
  // "şu sunucuyu okumama izin verme" kuralı yazılabilir.
  if (tool === 'list_mcp_resources') return uniq([String(a.server || '').trim() || '*']);
  if (tool === 'read_mcp_resource') return uniq([`${String(a.server || '').trim()}:${String(a.uri || '').trim()}`]);
  if (tool === 'question' || tool === 'todo' || tool === 'memory' || tool === 'skill' || tool === 'finish') return uniq(['*']);
  // Ortam araçları: okuma eylemleri 'read' kaynağına gider (mod kuralları ve
  // kalıcı izinler "read" ailesini tanır), dokunan eylemler kendi adıyla
  // denetlenir. `goto`/`type` gibi dış dünyaya veri gönderen eylemlerde
  // hedefin HOST'u da kaynağa katılır: "bu siteye yazma" kuralı yazılabilsin.
  if (tool === 'browser') {
    const act = String(a.action == null ? '' : a.action).trim().toLowerCase();
    if (BROWSER_READ_ACTIONS.has(act)) return uniq(['read']);
    const host = resourceHost(a.url);
    return uniq([act ? (host ? act + ':' + host : act) : '*']);
  }
  if (tool === 'computer') {
    const act = String(a.action == null ? '' : a.action).trim().toLowerCase();
    if (COMPUTER_READ_ACTIONS.has(act)) return uniq(['read']);
    return uniq([act ? act : '*']);
  }
  // MCP ve eklenti araçları: kaynak sunucu/araç kimliğidir.
  if (tool) return uniq([String(tool).replace(/^mcp__/, '')]);
  return uniq(['*']);
}

// resourceHost — URL'den yalnız host+port (kimlik bilgisi ve yol SIZMAZ).
function resourceHost(url) {
  const raw = String(url == null ? '' : url).trim();
  if (!raw) return '';
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : 'https://' + raw);
    return u.host;
  } catch {
    return '';
  }
}

// ── domain belirtici (K2 — mimari/01 §7.2 karşılığı) ────────────────────
// Kural aksiyonu `tool(domain:pattern)` biçiminde yazılabilir; yalnız
// HOST taşıyan kaynaklarda anlamlıdır (web_fetch). Port ve şema YOK SAYILIR;
// host küçük harfe iner; sondaki nokta budanır.
//   `domain:example.com`   → yalnız example.com (alt alanlar KAPSAMAZ)
//   `domain:*.example.com` → alt alanlar (a.example.com, a.b.example.com);
//     example.com'un kendisi EŞLEŞMEZ (`*` ayrı bir etiket ister).
//   `domain:*` → her host.
const DOMAIN_RULE_RE = /^([^()]+)\(domain:([^()]+)\)$/;

function hostMatchesDomain(host, pattern) {
  // URL.host zaten portlu gelir: ':443' soneği budanır.
  const h = String(host || '').toLowerCase().replace(/\.+$/, '').replace(/:\d+$/, '').trim();
  const pat = String(pattern || '').toLowerCase().replace(/\.+$/, '').trim();
  if (!h || !pat) return false;
  if (pat === '*') return true;
  if (pat.startsWith('*.')) {
    const suffix = pat.slice(2);
    if (!suffix || suffix === '*') return false;
    return h.endsWith('.' + suffix) && h !== suffix;
  }
  return h === pat;
}

// parseDomainRule — domain kuralı değilse null.
function parseDomainRule(action) {
  const m = DOMAIN_RULE_RE.exec(String(action == null ? '' : action).trim());
  if (!m) return null;
  return { tool: m[1].trim(), domain: m[2].trim() };
}

// saveForTool — "her zaman izin ver" kalıcı kuralı hangi kaynakla yazılır.
// ajan döngüsü dosya eylemleri için `save: ["*"]` kullanır: yani "bu dosyaya
// değil, bu AKSİYONA" kalıcı izin. Kabuk için kaynak komuttur.
function saveForTool(tool, args, sandbox) {
  const resources = resourcesForTool(tool, args, sandbox);
  if (tool === 'bash' || tool === 'shell') return resources;
  if (tool === 'read_mcp_resource') return [`${String((args && args.server) || '').trim()}:*`];
  if (tool === 'list_mcp_resources') return resources;
  // Ortam araçları: kalıcı izin EYLEME yazılır ("her zaman tıklamaya izin ver"),
  // çünkü "her zaman izin ver" düğmesi bu ikisinde tüm bilgisayarı açmak
  // anlamına gelirdi. Okuma eylemleri zaten serbesttir, onlar için kural yazılmaz.
  if (tool === 'browser' || tool === 'computer') {
    const act = String((args && args.action) || '').trim().toLowerCase();
    if (!act || act === '*') return ['*'];
    const host = resources.filter((r) => String(r).startsWith(act + ':'));
    return host.length ? [act] : resources;
  }
  if (tool === 'patch') {
    // Çok dosyalı yama: kalıcı izin dosyaya değil, "edit" aksiyonuna yazılır
    // (ajan döngüsü `save: ["*"]` eşi) — tek bir dosyaya kilitlemeyelim.
    return ['*'];
  }
  return ['*'];
}

// ── kalıcı izin deposu ──────────────────────────────────────────────────────

const SAVED_FILE = path.join(appdir.APP_DIR, 'permissions.json');

// loadSaved — `<çalışma alanı>/.remona/permissions.json` → kural listesi.
// Bozuk/eksik dosya YOK sayılır (izin verilmez; varsayılan kurallar işler).
function loadSaved(workspace) {
  try {
    appdir.adoptWorkspace(workspace);
    const file = path.join(workspace || '', SAVED_FILE);
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw && raw.permissions) ? raw.permissions : []);
    return normalizeRules(list).map((r) => ({ action: r.action, resource: r.resource, effect: 'allow' }));
  } catch {
    return [];
  }
}

// saveRules — kalıcı izin ekler (ajan döngüsü `PermissionSaved.add`): girdi
// kurallar `allow` etiketiyle yazılır ve yinelenmez. Atomik yazım.
function saveRules(workspace, rules) {
  const add = normalizeRules(rules).map((r) => ({ action: r.action, resource: r.resource, effect: 'allow' }));
  if (!add.length) return { ok: false, error: 'kural yok' };
  const file = path.join(workspace || '', SAVED_FILE);
  const current = loadSaved(workspace);
  const merged = current.slice();
  for (const r of add) {
    if (!merged.some((x) => x.action === r.action && x.resource === r.resource)) merged.push(r);
  }
  if (merged.length === current.length) return { ok: true, added: 0, file };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, added: merged.length - current.length, file, rules: merged };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function clearSaved(workspace) {
  try {
    appdir.adoptWorkspace(workspace);
    const file = path.join(workspace || '', SAVED_FILE);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// ── kabuk kapısı ───────────────────────────────────────────────────────────

// MODE_SHELL_THRESHOLD — modun kabuk risk eşiği (reMona paritesi).
//
// `cmd-parse.shellDecision` "bu seviyeye KADAR otomatik onay" der. Etiketler
// reMonan gelir, o yüzden eşik de oradan türetilir:
//   · full  ("Full access — daha az onayla")        → HIGH: düşük/orta risk
//     sorulmadan geçer; yüksek risk yine REDDEDİLİR (aşağıdaki nota bak) ve
//     sınıflandırılamayan komut yine SORULUR.
//   · guarded ("Otonom mod — risk olduğunda sorar") → LOW: orta risk ve üstü
//     onaya düşer, yani "risk var" sinyali kullanıcıya gider.
//   · plan / ask / build                            → LOW (değişmedi).
//
// TAVAN KORUNUR: `cmd-parse` HIGH riski `denyHigh:false` verilmedikçe HER modda
// `deny` döndürür — yıkıcı komut reddi ve çalışma alanı sınırı moddan bağımsız
// fail-closed kapılardır. `guarded` bunu DEĞİŞTİRMEZ.
const MODE_SHELL_THRESHOLD = {
  plan: cmdparse.RISK.LOW,
  ask: cmdparse.RISK.LOW,
  build: cmdparse.RISK.LOW,
  guarded: cmdparse.RISK.LOW,
  full: cmdparse.RISK.HIGH,
};

function modeShellThreshold(mode) {
  const m = normalizeMode(mode);
  return Object.prototype.hasOwnProperty.call(MODE_SHELL_THRESHOLD, m)
    ? MODE_SHELL_THRESHOLD[m]
    : cmdparse.RISK.LOW;
}

// shellGate — kabuk komutu için TEK karar noktası. Üç kural birleşir:
//
//   1. Plan modu: YALNIZ salt-okunur komut (B2b). Yazma denemesi reddedilir ve
//      modele mod değiştirmesi söylenir.
//   2. İkame kapısı (B2a): değeri çözülemeyen `$VAR`/`$(…)`/`%VAR%` içeren
//      YAZAN komut reddedilir — onay kartı gerçek hedefi göstermiyordu.
//   3. Risk eşiği (B2c): `threshold` seviyesine kadar otomatik onay; üstü
//      (`high`) her zaman sorulur, `unknown` fail-closed olarak sorulur.
//
// Döner: { effect: 'allow'|'ask'|'deny', reason, risk, riskName, readOnly,
//          substitutions, parsed }
function shellGate(command, opts = {}) {
  const mode = normalizeMode(opts.mode);
  const threshold = opts.threshold == null ? modeShellThreshold(mode) : Number(opts.threshold);
  const base = cmdparse.shellDecision(command, { threshold });

  // 1) Plan modu: salt-okunur zorunlu.
  if (mode === 'plan') {
    const gate = cmdparse.planModeDecision(command);
    if (!gate.allow) {
      return {
        effect: 'deny',
        reason: gate.reason,
        risk: base.risk,
        riskName: base.riskName,
        readOnly: base.readOnly,
        substitutions: base.substitutions,
        parsed: base.parsed,
        planMode: true,
      };
    }
  }

  // 2+3) Risk + ikame: cmd-parse zaten birleştiriyor. Plan modunda buraya
  //     yalnız salt-okunur komut düşer; karar yine `allow`.
  return {
    effect: base.effect,
    reason: base.reason,
    risk: base.risk,
    riskName: base.riskName,
    readOnly: base.readOnly,
    substitutions: base.substitutions,
    parsed: base.parsed,
    planMode: mode === 'plan',
  };
}

// shellResource — kabuk için izin KAYNAĞI. Salt-okunur komut `readonly`
// kaynağına gider (plan modu kuralı bunu tanır); yazan komut kendi metniyle
// denetlenir, böylece "bu komuta her zaman izin ver" kalıbı yazılabilir.
function shellResource(command) {
  const p = cmdparse.parse(command);
  if (p.readOnly && !p.opaque) return ['readonly'];
  const cmd = String(command == null ? '' : command).trim();
  return [cmd || '*'];
}

module.exports = {
  EFFECTS,
  DEFAULT_AGENT_RULES,
  MISSING_AGENT_RULES,
  MODE_RULES,
  READ_ACTIONS,
  WRITE_ACTIONS,
  SHELL_ACTIONS,
  SAVED_FILE,
  wildcardMatch,
  normalizeRule,
  normalizeRules,
  evaluate,
  merge,
  relevantRules,
  decide,
  hostMatchesDomain,
  parseDomainRule,
  rulesForMode,
  normalizeMode,
  actionForTool,
  resourcesForTool,
  saveForTool,
  loadSaved,
  saveRules,
  clearSaved,
  shellGate,
  shellResource,
  MODE_SHELL_THRESHOLD,
  modeShellThreshold,
  cmdparse,
  BROWSER_READ_ACTIONS,
  COMPUTER_READ_ACTIONS,
};
