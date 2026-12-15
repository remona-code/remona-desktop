// reMona — komut satırı komutları.
//
// Her komut aynı iskelete sahiptir: çalışma zamanını kur, işi yap, kapat.
// Çıkış kodları ortak sözleşmedir (makine çağırma için önemli):
//   0  başarı
//   1  çalışma hatası (ağ, anahtar, model yok…)
//   2  kullanım hatası (bilinmeyen komut/anahtar)
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createRuntime, runTask, version, platformInfo, workspaceDir, MODES } = require('./runtime');
const { rendererPresets, supportsOAuth, supportsLocalAgent, resolveStartPath, startPathId } = require('../providers/catalog');
const runEvents = require('../providers/run-events');
// C01 — kabul ölçütleri raporu: defterdeki set + kanıt eşleştirmesi TEK
// kaynaktan (providers/criteria.js). CLI ikinci bir doğrulama kuralı yazmaz.
const criteriaLib = require('../providers/criteria');
// C02 — kanıt sürümü: güncel kapsam özetleri `providers/evidence.js` ile
// yeniden hesaplanır; eskime kararı oradan gelir, CLI kural kopyalamaz.
const evidenceLib = require('../providers/evidence');
// C07 — temiz kopyada doğrulama: geçici kopya + yalnız izinli komutlar.
// Modül ana süreçte de aynı sözleşmeyle çağrılabilir (masaüstü kancası).
const verifyCleanLib = require('../providers/verify-clean');
// C06 — dışa giden bağlam raporu: defterdeki `outbound` olaylarını TEK
// ayrıştırıcıdan (providers/outbound.js) okur; CLI ikinci kural yazmaz.
const outboundLib = require('../providers/outbound');
// C12 — sağlayıcı uyum matrisi: tablo ve kayıt satırları TEK karar
// noktasından (providers/provider-compat.js) okunur; CLI kural kopyalamaz.
const providerCompat = require('../providers/provider-compat');
// C09 — tarayıcı kanıtı: iki genişlik + önce/sonra görüntüler + adımlar +
// karar TEK modülden okunur; CLI ikinci bir doğrulama kuralı yazmaz.
const browserEvidenceLib = require('../providers/browser-evidence');
const help = require('./help');

const USAGE = 'kullanım hatası';

// ---- yardımcılar ------------------------------------------------------------

function providerName(p) {
  return String((p && (p.name || p.label)) || (p && p.id) || '?');
}

// resolveProvider — kullanıcının verdiği metni bağlantı kaydına çevirir.
// Tüm listeye bakılır (kapalı/gizli kayıtlar hariç — aynı kural masaüstündeki
// seçiciyle aynı). `requireOauth` yalnız giriş yapılabilen uçları seçer.
function resolveProvider(rt, wanted, { requireOauth = false } = {}) {
  const all = rt.store.listRaw().filter((p) => p.enabled !== false);
  const pool = requireOauth ? all.filter((p) => supportsOAuth(p)) : all;
  if (!wanted) return pool[0] || null;
  const q = String(wanted).trim().toLowerCase();
  return pool.find((p) => String(p.id || '').toLowerCase() === q)
    || pool.find((p) => String(p.name || '').toLowerCase() === q)
    || pool.find((p) => String(p.id || '').toLowerCase().includes(q))
    || pool.find((p) => String(p.name || '').toLowerCase().includes(q))
    || pool.find((p) => String(p.baseUrl || '').toLowerCase().includes(q))
    || null;
}

// ---- komutlar ---------------------------------------------------------------

const commands = {};

// version
commands.version = async (rt, ui, flags) => {
  ui.line('reMona ' + version());
  ui.line(platformInfo());
  ui.line('veri dizini: ' + rt.paths.data);
  return 0;
};

// config path|dir
commands.config = async (rt, ui, flags, args) => {
  const what = String(args[0] || 'path');
  if (what === 'dir' || what === 'data') ui.line(rt.paths.data);
  else if (what === 'providers') ui.line(rt.paths.providers);
  else if (what === 'logs') ui.line(rt.paths.logs);
  else if (what === 'all') {
    for (const [k, v] of Object.entries(rt.paths)) ui.line(k.padEnd(12) + v);
  } else ui.line(rt.paths.data);
  return 0;
};

// provider list
commands.provider = async (rt, ui, flags, args) => {
  const sub = String(args[0] || 'list');
  const rest = args.slice(1);

  if (sub === 'list' || sub === 'ls') {
    const list = rt.store.listRaw().filter((p) => p.enabled !== false);
    if (!list.length) {
      ui.info('bağlantı yok — `remona provider add <ön ayar>` ile ekleyin');
      return 0;
    }
    if (ui.json) {
      for (const p of list) {
        ui.line(JSON.stringify({ id: p.id, name: p.name, baseUrl: p.baseUrl, agent: p.agent === true, hasKey: !!String(p.apiKey || '').trim(), models: (p.models || []).length }));
      }
      return 0;
    }
    for (const p of list) {
      const marks = [
        // "coder" iki yoldan gelir: uç kendi agent ucunu sunuyor (agent) ya da
        // döngü yerelde koşabiliyor (localAgent). Ham kayıtta `localAgent`
        // alanı YOKTUR — o genel görünümde hesaplanır; burada aynı kuralı
        // uygularız, yoksa "ask" yapabilen bir bağlantı "sohbet" görünür.
        (p.agent === true || p.localAgent === true || supportsLocalAgent(p)) ? 'coder' : 'sohbet',
        String(p.apiKey || '').trim() ? 'anahtar' : 'anahtar yok',
        (p.models || []).length ? (p.models.length + ' model') : 'model yok',
        p.auth === 'none' ? 'anahtarsız' : '',
      ].filter(Boolean);
      ui.line('  ' + providerName(p) + ui.paint(ui.CODES.gray, '  [' + marks.join(' · ') + ']'));
      if (p.baseUrl) ui.hint('      ' + p.baseUrl);
    }
    return 0;
  }

  if (sub === 'add') {
    const requested = String(rest[0] || flags.path || '').trim();
    const presetId = String(rest[0] || '').trim();
    if (!requested) {
      ui.hint('ön ayarlar:');
      for (const p of rendererPresets()) ui.line('  ' + p.id + ui.paint(ui.CODES.gray, '  ' + (p.label || '') + (p.hint ? ' — ' + p.hint : '')));
      ui.hint('başlangıç yolları: local · own-key · account');
      return 2;
    }
    // B09 — üç başlangıç yolu masaüstüyle AYNI çözümlemeden geçer
    // (providers/catalog.js resolveStartPath). Hesap yolu jetonsuzsa açık
    // "giriş gerekli" verir; başka bir sağlayıcıya sessizce düşmez.
    const pathId = startPathId(flags.path || presetId);
    if (pathId) {
      let platform = rt.store.listRaw().find((p) => p && p.platform === true) || null;
      if (pathId === 'account' && !platform) {
        // Girişin bağlanacağı kayıt yoksa önce ana sağlayıcı eklenir; jeton
        // yine yoktur, çözümleme aşağıda açıkça reddeder.
        const created = rt.store.create({ presetId: 'remona-platform' });
        if (created && created.ok === true) {
          platform = rt.store.listRaw().find((p) => p && p.platform === true) || null;
        }
      }
      const account = platform && platform.oauth
        ? {
          connected: !!(platform.oauth.accessToken || platform.oauth.locked),
          account: platform.oauth.account || '',
        }
        : { connected: false };
      const res = resolveStartPath({
        path: pathId,
        name: flags.name,
        baseUrl: flags.url || flags['base-url'] || '',
        apiKey: flags.key || process.env.REMONA_KEY || '',
        account,
        existingProviderId: platform ? platform.id : '',
        model: flags.model || '',
      });
      if (!res || res.ok !== true) {
        ui.fail('bağlantı kurulamadı: ' + ((res && res.reason) || 'bilinmeyen hata'));
        if (res && res.reasonCode === 'login_required') ui.hint('  `remona login` ile reMona hesabına giriş yapın');
        return res && (res.reasonCode === 'base_url_required' || res.reasonCode === 'key_required') ? 2 : 1;
      }
      if (res.existingProviderId) {
        const existing = rt.store.get(res.existingProviderId);
        ui.line('bağlantı hazır: ' + providerName(existing));
        return 0;
      }
      const created = rt.store.create({
        presetId: res.provider.preset,
        name: res.provider.name,
        baseUrl: res.provider.baseUrl,
        apiKey: res.provider.apiKey,
        // Çözümlenmiş yol açık sözleşme taşır: yerel/özel uçta döngü istemcide
        // koşar (agent:true yalnız uç /v1/agent/run sunuyorsa anlamlıdır).
        agent: false,
      });
      if (!created || created.ok !== true) { ui.fail(String((created && created.error) || 'bağlantı eklenemedi')); return 1; }
      ui.line('eklendi: ' + created.provider.name + ui.paint(ui.CODES.gray, '  (' + created.provider.id + ')'));
      if (res.path === 'local') ui.hint('  yerel uç anahtarsız: hesap istenmez — ' + res.provider.baseUrl);
      return 0;
    }
    const res = rt.store.create({
      presetId,
      name: flags.name,
      baseUrl: flags.url,
      apiKey: flags.key || process.env.REMONA_KEY || '',
      agent: flags.agent !== false,
    });
    if (!res || res.ok !== true) { ui.fail(String((res && res.error) || 'bağlantı eklenemedi')); return 1; }
    ui.line('eklendi: ' + res.provider.name + ui.paint(ui.CODES.gray, '  (' + res.provider.id + ')'));
    if (!String(res.provider.hasKey ? '1' : (flags.key || process.env.REMONA_KEY ? '1' : '0'))) {
      ui.hint('  anahtar girilmedi — `remona provider key ' + res.provider.name + '` ile sonradan ekleyebilirsiniz');
    }
    return 0;
  }

  if (sub === 'key') {
    const wanted = String(rest[0] || '').trim();
    const p = resolveProvider(rt, wanted);
    if (!p) { ui.fail('bağlantı bulunamadı: ' + (wanted || '(hiçbiri)')); return 1; }
    let key = String(rest[1] || flags.key || process.env.REMONA_KEY || '').trim();
    if (!key) key = await ui.askSecret('  ' + providerName(p) + ' API anahtarı: ');
    if (!key) { ui.fail('anahtar boş — kaydedilmedi'); return 1; }
    const err = rt.store.applyKey(rt.store.get(p.id) || p, key, { allowEmpty: false });
    if (err) { ui.fail(String(err)); return 1; }
    rt.store.save();
    ui.line('anahtar kaydedildi: ' + providerName(p));
    return 0;
  }

  if (sub === 'test') {
    const wanted = String(rest[0] || '').trim();
    const p = resolveProvider(rt, wanted);
    if (!p) { ui.fail('bağlantı bulunamadı: ' + (wanted || '(hiçbiri)')); return 1; }
    await rt.client.start();
    const r = await rt.client.testProvider(p.id);
    if (ui.json) { ui.line(JSON.stringify(r)); return r.ok ? 0 : 1; }
    if (r.ok) ui.line('  bağlı: ' + providerName(p) + ui.paint(ui.CODES.gray, (r.detail ? '  ' + r.detail : '')));
    else { ui.fail('  bağlanamadı: ' + providerName(p) + ' — ' + (r.error || 'bilinmeyen hata')); return 1; }
    return 0;
  }

  if (sub === 'rm' || sub === 'remove' || sub === 'delete') {
    const wanted = String(rest[0] || '').trim();
    const p = resolveProvider(rt, wanted);
    if (!p) { ui.fail('bağlantı bulunamadı: ' + (wanted || '(hiçbiri)')); return 1; }
    // Silme geri alınamaz (anahtar da silinir): onay istenir. TTY yoksa
    // --yes olmadan SİLİNMEZ — yanlışlıkla bağlantı kaybı olmasın.
    if (!flags.yes) {
      if (!ui.interactive) { ui.fail('onay gerekli — --yes ekleyin ya da önce listeleyin'); return 2; }
      const c = (await ui.ask('  ' + providerName(p) + ' silinsin mi? (e/h): ')).trim().toLowerCase();
      if (c !== 'e' && c !== 'evet') { ui.info('iptal edildi'); return 0; }
    }
    rt.store.remove(p.id);
    ui.line('silindi: ' + providerName(p));
    return 0;
  }

  ui.fail('bilinmeyen alt komut: provider ' + sub);
  return 2;
};

// login [bağlantı] · logout [bağlantı]
commands.login = async (rt, ui, flags, args) => {
  const wanted = String(args[0] || '').trim();
  const p = resolveProvider(rt, wanted, { requireOauth: true });
  if (!p) {
    ui.fail('giriş yapılabilir bir bağlantı yok'
      + (wanted ? ' (aranan: ' + wanted + ')' : ' — `remona provider add` ile önce bağlantı ekleyin'));
    return 1;
  }
  const r = await rt.oauth.start(p.id, {
    onEvent: (id, ev) => {
      const stage = String((ev && ev.stage) || ev && ev.type || '');
      if (stage) ui.hint('  ' + providerName(p) + ': ' + stage);
    },
  });
  if (r && r.ok) {
    ui.line('giriş tamam: ' + providerName(p));
    return 0;
  }
  ui.fail('giriş başarısız: ' + ((r && r.error) || 'bilinmeyen hata'));
  return 1;
};

commands.logout = async (rt, ui, flags, args) => {
  const wanted = String(args[0] || '').trim();
  const p = resolveProvider(rt, wanted);
  if (!p) { ui.fail('bağlantı bulunamadı'); return 1; }
  const r = await rt.oauth.logout(p.id);
  if (r && r.ok) { ui.line('çıkış yapıldı: ' + providerName(p)); return 0; }
  ui.fail('çıkış yapılamadı: ' + ((r && r.error) || 'bilinmeyen hata'));
  return 1;
};

// models [bağlantı] [--refresh]
commands.models = async (rt, ui, flags, args) => {
  const wanted = String(args[0] || '').trim();
  const list = rt.store.listRaw().filter((p) => p.enabled !== false);
  if (!list.length) { ui.info('bağlantı yok'); return 0; }
  const targets = wanted ? [resolveProvider(rt, wanted)].filter(Boolean) : list;
  if (!targets.length) { ui.fail('bağlantı bulunamadı: ' + wanted); return 1; }

  await rt.client.start();
  let code = 0;
  for (const p of targets) {
    let models = Array.isArray(p.models) ? p.models : [];
    if (flags.refresh) {
      const r = await rt.client.refreshModels(p.id);
      if (r && r.ok) {
        rt.store.setModels(p.id, r.models || []);
        models = r.models || [];
      } else {
        ui.fail(providerName(p) + ': model listesi alınamadı — ' + (r && r.error ? r.error : 'bilinmeyen hata'));
        code = 1;
        continue;
      }
    }
    if (!models.length) {
      ui.hint('  ' + providerName(p) + ': model yok — `remona models ' + providerName(p) + ' --refresh`');
      continue;
    }
    ui.line(providerName(p) + ui.paint(ui.CODES.gray, '  (' + models.length + ' model)'));
    if (ui.json) {
      for (const m of models) ui.line(JSON.stringify(m));
      continue;
    }
    for (const m of models) {
      const tags = [];
      if (m.toolCall === false) tags.push('araç yok');
      if (m.vision === true) tags.push('görsel');
      if (m.effort && m.effort.supported) tags.push('efor');
      if (m.free === true || m.priced === false) tags.push('ücretsiz');
      ui.line('    ' + m.id + (tags.length ? ui.paint(ui.CODES.gray, '  [' + tags.join(' · ') + ']') : ''));
    }
  }
  return code;
};

// providercompat [bağlantı] — C12 · sağlayıcı uyum matrisi (SALT OKUR).
//
// Üç bağlantı türünün beş yeteneği (akış · araç · iptal · görsel · kota)
// durum + gerekçeyle yazılır; kayıtlı bağlantılar için aynı satır model
// kaydıyla daraltılmış hâlde gösterilir. Kota yokluğu "sıfır" değil "feed
// yok" olarak görünür. Ağ geçidi/Electron açılmaz.
commands.providercompat = async (rt, ui, flags, args) => {
  const wanted = String(args[0] || flags.provider || '').trim();
  const m = providerCompat.matrix();
  const caps = m.capabilities;
  const statusText = (cap, cell) => cap + ' ' + (cell && cell.status ? cell.status : 'unknown');

  let providers = rt.store.listRaw().filter((p) => p && p.enabled !== false);
  if (wanted) {
    const one = resolveProvider(rt, wanted);
    if (!one) { ui.fail('bağlantı bulunamadı: ' + wanted); return 1; }
    providers = [one];
  }
  const rows = providers.map((p) => ({
    id: p.id,
    name: providerName(p),
    compat: providerCompat.describe(p),
  }));

  if (ui.json) {
    ui.line(JSON.stringify({ matrix: m, providers: rows }));
    return 0;
  }

  ui.line('sağlayıcı uyum matrisi — 3 bağlantı türü × 5 yetenek (C12)');
  ui.line('  ' + 'tür'.padEnd(18) + caps.map((c) => providerCompat.CAPABILITY_LABELS[c].padEnd(9)).join(''));
  for (const kind of m.kinds) {
    const cells = m.table[kind];
    ui.line('  ' + providerCompat.KIND_LABELS[kind].padEnd(18)
      + caps.map((c) => String(cells[c].status).padEnd(9)).join(''));
  }
  ui.line('  not: kota "none" = kullanım/kota feed\'i YOK — sıfır sayılmaz.');
  for (const kind of m.kinds) {
    for (const cap of caps) {
      const cell = m.table[kind][cap];
      ui.hint('    ' + providerCompat.KIND_LABELS[kind] + ' · ' + providerCompat.CAPABILITY_LABELS[cap]
        + ' (' + cell.status + ') — ' + cell.reason);
    }
  }

  if (!rows.length) {
    ui.info('kayıtlı bağlantı yok — matris yalnız bağlantı türü varsayılanlarını gösterir');
    return 0;
  }
  ui.line('bağlantılar:');
  for (const row of rows) {
    const view = row.compat;
    const line = caps.map((c) => statusText(c, view.cells[c]).replace(' ', ':')).join('  ·  ');
    ui.line('  ' + row.name + ui.paint(ui.CODES.gray, '  [' + (view.kindLabel || 'bilinmiyor')
      + (view.protocolLabel ? ' · ' + view.protocolLabel : '') + ']'));
    ui.line('    ' + line);
    ui.line('    kota feed: ' + view.quotaFeed + (view.quotaFeed === 'none' ? '  (feed yok — sıfır değil)' : ''));
    for (const cap of caps) {
      const cell = view.cells[cap];
      if (cell.status === 'none' || cell.status === 'unknown' || cell.status === 'partial') {
        ui.hint('      ' + providerCompat.CAPABILITY_LABELS[cap] + ' (' + cell.status + ') — ' + cell.reason);
      }
    }
  }
  return 0;
};

// ask "<görev>" — tek seferlik koşu
commands.ask = async (rt, ui, flags, args) => {
  const task = args.join(' ').trim();
  if (!task) { ui.fail('görev metni boş — `remona ask "ne yapayım?"`'); return 2; }
  await rt.client.start();
  const r = await runTask(rt, ui, flags, task, []);
  const s = r.summary || {};
  if (ui.json) ui.line(JSON.stringify({ event: 'result', ...s }));
  if (s.reason === 'error') return 1;
  return 0;
};

// ---- koşu defteri (B01, SALT OKUNUR) ---------------------------------------
//
// Masaüstü aynı defteri `/v1/agent/events` üzerinden okur; komut AĞ GEÇİDİ
// AÇMADAN aynı dosyaları okur (Electron/HTTP yok). Ayrıştırıcı TEK yerde:
// providers/run-events.js `replayProject` — burada ikinci bir JSONL okuyucu
// yoktur. Kimlik (taskId/kök/deneme), adım sırası ve projeksiyon aynı
// fonksiyondan gelir; iki yüzey ayrışamaz.
//
// `runs [sohbet] [--json]` — çalışma alanındaki koşular (sohbet verilirse
// yalnız o klasör). Sohbet süzgeci KONUMSALDIR: `--chat` bayrağı
// cli/index.js'in VALUE_FLAGS tablosunda yaşar ve B01 dosya kapsamı dışındadır.
function printRunList(ui, ws, runs) {
  if (ui.json) {
    for (const r of runs) {
      ui.line(JSON.stringify({
        runId: r.runId,
        fileId: r.fileId,
        chatId: r.chatId,
        taskId: r.taskId,
        rootRunId: r.rootRunId,
        parentRunId: r.parentRunId,
        attempt: r.attempt,
        legacy: r.legacy,
        v: r.v,
        size: r.size,
        mtime: r.mtime,
      }));
    }
    return 0;
  }
  if (!runs.length) {
    ui.info('koşu defteri boş — ' + ws);
    return 0;
  }
  ui.line('koşular — ' + ws + ' (' + runs.length + ')');
  for (const r of runs) {
    const when = r.mtime ? new Date(r.mtime).toISOString().slice(0, 16).replace('T', ' ') : '—';
    const bits = [
      r.runId,
      r.chatId || '?',
      'görev ' + (r.taskId || '?'),
      'deneme ' + (r.attempt || 1),
      r.legacy === true ? 'v1' : ('v' + (r.v || '?')),
      when,
    ];
    ui.line('  ' + bits[0] + ui.paint(ui.CODES.gray, '  ·  ' + bits.slice(1).join('  ·  ')));
  }
  return 0;
}

commands.runs = async (rt, ui, flags, args) => {
  const ws = workspaceDir(flags);
  const chatId = String(args[0] || '').trim();
  const runs = chatId ? runEvents.listRuns(ws, chatId) : runEvents.listWorkspaceRuns(ws);
  return printRunList(ui, ws, runs);
};

// C01 — kabul ölçütleri sözcükleri. Gerekçe kodları parantez içinde HAM
// kodla birlikte yazılır: teşhis edilebilirlik kullanıcı metnine feda edilmez.
const CRITERIA_STATUS_LABELS = {
  satisfied: 'karşılandı',
  unsatisfied: 'başarısız',
  unverified: 'doğrulanmadı',
  'missing-evidence': 'kanıt yok',
};
const CRITERIA_REASON_LABELS = {
  ok: 'tamam',
  'no-evidence': 'kanıt kaydı yok',
  'evidence-mismatch': 'kanıt başka maddeye ait',
  'test-failed': 'test düştü',
  'bad-result': 'sonuç tanınmıyor',
  'bad-criterion-version': 'kanıt sürümü geçersiz',
  'stale-criterion-version': 'eski ölçüt sürümü',
  'stale-evidence': 'eski kanıt',
  skipped: 'atlanan komut',
  'approver-required': 'onaylayan yok',
  unparseable: 'ayrıştırılamadı',
  'zero-tests': 'sıfır test',
  'criteria_changed': 'ölçütler değişti',
  'approval_missing': 'onay kaydı yok',
  'bad_approval': 'onay kaydı geçersiz',
};

// C02 — eskime boyutu sözcükleri. Gerekçe kodu parantez içinde HAM kalır:
// "kaynak değişti (stale-source)" gibi.
const EVIDENCE_DIM_LABELS = {
  source: 'kaynak',
  patch: 'yama',
  environment: 'ortam',
  test: 'test tanımı',
  tampered: 'bozulmuş kayıt',
  unbound: 'bağlanmamış',
  multiple: 'birden çok',
  unknown: 'bilinmiyor',
};

function criteriaStatusText(status) {
  return CRITERIA_STATUS_LABELS[status] || String(status || 'bilinmiyor');
}

function criteriaReasonText(reason) {
  const code = String(reason || '');
  if (!code || code === 'ok') return '';
  return (CRITERIA_REASON_LABELS[code] ? CRITERIA_REASON_LABELS[code] + ': ' : '') + code;
}

// evidenceStatusText — rapor sözlüğü (`valid | stale:<boyut[+boyut]> |
// missing`) → kullanıcı metni. Ham kod da yazılır.
function evidenceStatusText(status, reasons) {
  const s = String(status || 'missing');
  const dims = (Array.isArray(reasons) && reasons.length ? reasons : s.slice(6).split('+'))
    .map((d) => EVIDENCE_DIM_LABELS[d] || d);
  if (s === 'valid') return 'geçerli';
  if (s === 'missing') return 'kanıt yok';
  if (s.indexOf('stale:') === 0) {
    return 'ESKİ (' + (dims.length ? dims.join(', ') : 'bilinmiyor') + ': ' + s + ')';
  }
  return s;
}

// readScopeFiles — kapsam yollarını ÇALIŞMA ALANI içinden okur. Yol dışarı
// çıkıyorsa, dosya yoksa ya da 2 MB'ı aşıyorsa içerik yerine açık bir işaret
// konur: işaret, bağlanmış özetle ASLA eşleşmez (kanıt eski görünür).
const SCOPE_FILE_MAX = 2 * 1024 * 1024;
function readScopeFiles(ws, rels) {
  const out = [];
  const base = path.resolve(ws);
  for (const rel of Array.isArray(rels) ? rels : []) {
    const p = String(rel == null ? '' : rel);
    if (!p) continue;
    let content = null;
    try {
      const abs = path.resolve(base, p);
      if (abs === base || abs.startsWith(base + path.sep)) {
        const st = fs.statSync(abs);
        if (st.isFile() && st.size <= SCOPE_FILE_MAX) content = fs.readFileSync(abs, 'utf8');
      }
    } catch { content = null; }
    out.push({ path: p, content: content == null ? '\u0000eksik:' + p : content });
  }
  return out;
}

// currentHashesOf — defterdeki kapsamı BUGÜNKÜ çalışma alanıyla yeniden
// hesaplar. Çağıranın verdiği özet boyutları (digests.*) atlanır: yeniden
// hesaplanamazlar, yanlış "eski" üretmemek için denetlenmezler.
function currentHashesOf(ws, scope) {
  if (!scope || typeof scope !== 'object') return {};
  const dg = scope.digests && typeof scope.digests === 'object' ? scope.digests : {};
  const cur = {};
  if (dg.source !== true) {
    const r = evidenceLib.hashSource(readScopeFiles(ws, scope.sourcePaths));
    if (r.ok) cur.sourceHash = r.hash;
  }
  if (dg.patch !== true) {
    const r = evidenceLib.hashPatch(readScopeFiles(ws, scope.patchPaths));
    if (r.ok) cur.patchHash = r.hash;
  }
  if (dg.test !== true) {
    const r = evidenceLib.hashTest(readScopeFiles(ws, scope.testPaths));
    if (r.ok) cur.testHash = r.hash;
  }
  if (dg.environment !== true) {
    const env = Object.assign({}, scope.environment && typeof scope.environment === 'object' ? scope.environment : {});
    // Yalnız BAĞLANMIŞ ortam anahtarları güncellenir: bağlamada olmayan bir
    // anahtarı eklemek özeti nedensiz değiştirirdi.
    if (env.node !== undefined) env.node = process.version;
    if (env.platform !== undefined) env.platform = process.platform;
    if (env.arch !== undefined) env.arch = process.arch;
    const r = evidenceLib.hashEnvironment(env);
    if (r.ok) cur.environmentHash = r.hash;
  }
  return cur;
}

// artifactReader — yeniden açılan kanıtın eserini çalışma alanından okur
// (model çağrısı YOK). Yol dışına çıkan/yok/çok büyük dosya null döner.
function artifactReader(ws) {
  const base = path.resolve(ws);
  return (ref) => {
    const p = String(ref || '');
    if (!p) return null;
    try {
      const abs = path.resolve(base, p);
      if (!(abs === base || abs.startsWith(base + path.sep))) return null;
      const st = fs.statSync(abs);
      if (!st.isFile() || st.size > 64 * 1024) return null;
      return fs.readFileSync(abs, 'utf8').slice(0, 4000);
    } catch { return null; }
  };
}

// evidenceOfRun — defterdeki kanıt kayıtlarını güncel kapsamla karşılaştırır
// ve geçerli olanları yeniden açar. Durumlar `providers/evidence.js`ten;
// burada ikinci bir eskime kuralı YOKTUR.
function evidenceOfRun(ws, proj) {
  const records = Array.isArray(proj.meta && proj.meta.criteriaEvidence) ? proj.meta.criteriaEvidence : [];
  const scope = proj.meta && proj.meta.criteriaScope ? proj.meta.criteriaScope : null;
  const current = currentHashesOf(ws, scope);
  const statusList = evidenceLib.statuses(records, current);
  const statusById = {};
  const evidenceById = {};
  for (const s of statusList) statusById[s.criterionId] = { status: s.status, reasons: s.reasons };
  for (const r of records) {
    const id = String(r && r.criterionId ? r.criterionId : '');
    if (id) evidenceById[id] = r;
  }
  const reopened = evidenceLib.reopenAll(records, current, { artifacts: artifactReader(ws) });
  return { records, scope, current, statuses: statusList, statusById, evidenceById, reopened };
}

// readRun — tek koşunun okuma raporu. `replayProject` hem projeksiyonu hem
// kimlik/adım özetini döndürür; rapor alanları doğrudan oradan gelir.
function readRun(rt, ui, flags, runId, chatId) {
  const ws = workspaceDir(flags);
  const hit = runEvents.findRun(ws, runId, chatId);
  if (!hit) {
    ui.fail('koşu bulunamadı: ' + runId + ' — `remona runs` ile listeleyin');
    return 1;
  }
  const proj = runEvents.replayProject({ file: hit.file });
  const run = proj.run;
  // C02 — defterdeki kanıtlar + kapsam BUGÜNKÜ çalışma alanıyla karşılaştırılır.
  const evd = evidenceOfRun(ws, proj);
  // C01 — defterdeki normalleşmiş ölçüt kümesi + onay kaydı. Kanıt eşleştirme
  // ve sürüm kuralı providers/criteria.js'te; CLI yalnız raporu basar.
  const criteriaMeta = proj.meta && proj.meta.criteria ? proj.meta.criteria : null;
  let criteriaReport = null;
  let criteriaError = '';
  if (criteriaMeta && Array.isArray(criteriaMeta.criteria)) {
    const def = criteriaLib.defineSet(criteriaMeta.criteria, { retiredIds: criteriaMeta.retiredIds });
    if (!def.ok) {
      criteriaError = String(def.error || 'bad_criteria');
    } else {
      const rep = criteriaLib.report(def.set, evd.evidenceById, {
        approval: proj.meta.criteriaApproval || undefined,
        evidenceStatus: evd.statusById,
      });
      if (rep.ok) criteriaReport = rep;
      else criteriaError = String(rep.error || 'bad_criteria');
    }
  } else if (run.criteria) {
    // Özet var ama ham küme yok: defter yarım/eski bir yazıcıdan gelmiş.
    criteriaError = 'criteria_meta_missing';
  }
  const report = {
    runId: run.runId || hit.runId,
    chatId: run.chatId || hit.chatId,
    taskId: run.taskId,
    rootRunId: run.rootRunId,
    parentRunId: run.parentRunId,
    attempt: run.attempt,
    legacy: run.legacy,
    state: run.state,
    reason: run.reason,
    events: run.events,
    duplicates: proj.duplicates,
    skippedLines: proj.skippedLines,
    steps: run.steps,
    projection: { parts: run.parts, tools: run.tools, done: run.done, cost: run.cost },
    // C01 — kabul ölçütleri raporu (yoksa null; hata varsa açık kod).
    criteria: criteriaReport,
    // C02 — kanıt sürümü: güncel özetler, ölçüt başına durum ve yeniden
    // açılan geçerli kanıtlar (model çağrısı yok).
    evidence: {
      scope: evd.scope ? {
        criteriaVersion: evd.scope.criteriaVersion,
        sourcePaths: evd.scope.sourcePaths,
        testPaths: evd.scope.testPaths,
        patchPaths: evd.scope.patchPaths,
        environment: evd.scope.environment,
        digests: evd.scope.digests,
      } : null,
      current: evd.current,
      statuses: evd.statuses.map((s) => ({
        criterionId: s.criterionId,
        evidenceId: s.evidenceId,
        status: evidenceLib.describeStatus(s),
        reasons: s.reasons,
        error: s.error || '',
      })),
      reopened: evd.reopened.map((r) => ({
        evidenceId: r.evidenceId,
        criterionId: r.evidence && r.evidence.criterionId ? r.evidence.criterionId : '',
        status: r.status,
        artifactRef: r.artifactRef,
        artifact: r.artifact,
        modelCalled: r.modelCalled === true,
      })),
    },
    ...(criteriaError ? { criteriaError } : {}),
    error: run.error,
    file: hit.file,
  };
  if (ui.json) {
    ui.line(JSON.stringify(report));
    return 0;
  }
  ui.line('koşu: ' + report.runId);
  ui.line('sohbet: ' + (report.chatId || '—'));
  ui.line('görev: ' + report.taskId);
  ui.line('kök: ' + report.rootRunId);
  ui.line('üst: ' + (report.parentRunId || '—'));
  ui.line('deneme: ' + report.attempt + (report.legacy ? '  (v1 kayıt)' : ''));
  ui.line('durum: ' + report.state + (report.reason ? '  (' + report.reason + ')' : ''));
  ui.line('olay: ' + report.events + '  ·  tekrar: ' + report.duplicates + '  ·  bozuk: ' + report.skippedLines);
  if (report.steps.length) {
    ui.line('adımlar:');
    for (const s of report.steps) {
      ui.line('  ' + s.step + '. ' + (s.tool || 'araç') + '  [tur ' + s.turn + ']'
        + (s.status ? '  ' + s.status : ''));
    }
  } else {
    ui.line('adımlar: (araç çağrısı yok)');
  }
  const p = report.projection;
  ui.line('projeksiyon: ' + p.parts + ' parça  ·  ' + p.tools + ' araç'
    + (p.done && p.done.reason ? '  ·  sonuç: ' + p.done.reason : ''));
  if (p.cost && typeof p.cost.usd === 'number') ui.line('maliyet: $' + p.cost.usd);
  // C01 — kabul ölçütleri bölümü. Zorunlu madde yoksa durum `criteria_missing`
  // yazar: ölçütsüz koşu "kabul edildi" görünmez.
  if (report.criteria) {
    const c = report.criteria;
    const ap = c.approval;
    const apText = ap.state === 'valid' ? 'geçerli'
      : ap.state === 'invalid' ? 'GEÇERSİZ (' + criteriaReasonText(ap.reason) + ')'
        : 'yok';
    ui.line('ölçütler: ' + c.required + ' zorunlu · ' + c.optional + ' isteğe bağlı'
      + '  ·  sürüm ' + c.criteriaVersion + '  ·  onay: ' + apText
      + (ap.approvedBy ? ' (' + ap.approvedBy + ')' : ''));
    for (const it of c.items) {
      ui.line('  ' + it.criterionId + '  [' + (it.required ? 'zorunlu' : 'isteğe bağlı')
        + ' · ' + it.kind + ']'
        + '  sürüm ' + it.version
        + (it.reviewer ? '  ·  sorumlu ' + it.reviewer : '')
        + '  →  ' + criteriaStatusText(it.status)
        + (it.reason ? ' (' + criteriaReasonText(it.reason) + ')' : '')
        + '  ·  kanıt: ' + evidenceStatusText(it.evidenceStatus, it.staleReasons));
    }
    ui.line('  ölçüt durumu: ' + c.status);
    // C02 — kapsam özeti ve yeniden açılan GEÇERLİ kanıtlar. Eski kanıt
    // burada açılmaz; durumu madde satırında zaten yazıyor.
    if (report.evidence && report.evidence.scope) {
      const sc = report.evidence.scope;
      ui.hint('  kanıt kapsamı: ' + sc.sourcePaths.length + ' kaynak · '
        + sc.testPaths.length + ' test · ' + sc.patchPaths.length + ' yama dosyası');
    }
    for (const r of (report.evidence && report.evidence.reopened) || []) {
      if (r.status === 'valid' && r.artifactRef) {
        ui.line('  kanıt yeniden açıldı: ' + (r.criterionId || '?') + ' → ' + r.artifactRef
          + (r.artifact == null ? ' (eser okunamadı)' : ''));
      }
    }
  } else if (report.criteriaError) {
    ui.line('ölçütler: kayıt okunamadı (' + report.criteriaError + ')');
  }
  if (report.error) ui.line('hata: ' + report.error);
  ui.hint('dosya: ' + report.file);
  return 0;
}

// run — iki iş: runId verilirse SALT OKUNUR defter raporu; verilmezse
// etkileşimli oturum (REPL). Aynı komut adı bilinçli: `remona run <runId>`
// ile `remona runs` aynı okuma yüzeyidir.
commands.run = async (rt, ui, flags, args) => {
  const wantedRun = String(args[0] || '').trim();
  if (wantedRun) return readRun(rt, ui, flags, wantedRun, String(args[1] || '').trim());
  if (!ui.interactive) {
    ui.fail('etkileşimli oturum için terminal gerekli (pipelenmiş çıktıda `remona ask` kullanın)');
    return 2;
  }
  await rt.client.start();

  const list = await rt.client.providers();
  const provider = rt.client.pickProvider(list, flags.provider);
  const ready = rt.client.readiness(provider);
  if (!ready.ok) { ui.fail(ready.reason); return 1; }
  const models = Array.isArray(provider.models) ? provider.models : [];
  const model = models.find((m) => m && m.toolCall !== false) || models[0];
  ui.line(ui.paint(ui.CODES.bold, 'reMona') + ui.paint(ui.CODES.gray, '  ' + version()));
  ui.line(providerName(provider) + (model ? ' · ' + model.id : ui.paint(ui.CODES.yellow, ' · model yok (models --refresh)')));
  ui.hint('çalışma alanı: ' + workspaceDir(flags));
  ui.hint('  /kapat · /geçmiş · /yardım');

  // Sohbet kimliği oturum boyunca sabit: anlık görüntüler ve sıfırlama
  // sınırı tek yerde toplanır.
  const chatId = 'cli-' + crypto.randomUUID();
  const history = [];
  for (;;) {
    const lineIn = (await ui.ask('\n> ')).trim();
    if (!lineIn) continue;
    if (lineIn === '/kapat' || lineIn === '/exit' || lineIn === '/çık') { ui.info('görüşürüz'); return 0; }
    if (lineIn === '/geçmiş' || lineIn === '/history') {
      ui.line(history.map((m, i) => ui.paint(ui.CODES.gray, (i + 1) + '. ') + String(m.content || '').slice(0, 120)).join('\n') || '(boş)');
      continue;
    }
    if (lineIn === '/yardım' || lineIn === '/help' || lineIn === '?') {
      ui.hint('  /kapat   oturumu bitir');
      ui.hint('  /geçmiş  bu oturumdaki mesajlar');
      continue;
    }
    history.push({ role: 'user', content: lineIn });
    try {
      const r = await runTask(rt, ui, { ...flags, chatId }, lineIn, history.slice(0, -1));
      const final = String((r.summary && r.summary.final_text) || '');
      history.push({ role: 'assistant', content: final });
    } catch (e) {
      ui.fail(String((e && e.message) || e));
    }
  }
};

// outbound — C06 · dışa giden bağlam raporu (SALT OKUR).
//
// Defterdeki `outbound` olayları koşunun model çağrılarında NE gittiğini
// yazar: sağlayıcı(lar), gönderilen dosya yolları, eklenti/MCP kaynakları,
// reddedilen öğeler (gerekçeli), etkin/süresi geçmiş istisnalar ve politika
// sürümü. Komut ağ geçidini/Electron'u AÇMAZ; defteri `runs` ile aynı
// ayrıştırıcıdan okur.
commands.outbound = async (rt, ui, flags, args) => {
  const runId = String(args[0] || '').trim();
  if (!runId) {
    ui.fail('koşu kimliği gerekli — `remona outbound <runId> [--json]`');
    return 2;
  }
  const ws = workspaceDir(flags);
  const chatId = String(args[1] || '').trim();
  const hit = runEvents.findRun(ws, runId, chatId);
  if (!hit) {
    ui.fail('koşu bulunamadı: ' + runId + ' — `remona runs` ile listeleyin');
    return 1;
  }
  const replay = runEvents.replay({ file: hit.file });
  const report = outboundLib.reportFromEvents(replay.events);
  const out = {
    runId: hit.runId,
    chatId: hit.chatId,
    file: hit.file,
    ...report,
  };
  if (ui.json) {
    ui.line(JSON.stringify(out));
    return 0;
  }
  ui.line('dışa aktarım: ' + out.runId + (out.chatId ? '  ·  sohbet ' + out.chatId : ''));
  if (!out.calls) {
    ui.info('bu koşuda dışa aktarım kaydı yok (C06 öncesi koşu olabilir)');
    ui.hint('dosya: ' + hit.file);
    return 0;
  }
  ui.line('politika: ' + (out.policyVersion || '?')
    + (out.policyFile ? '  (' + out.policyFile + ')' : '')
    + (out.strict ? '  ·  strict' : ''));
  for (const p of out.providers) {
    ui.line('sağlayıcı: ' + (p.id || '?') + '  ·  ' + p.calls + ' çağrı');
  }
  if (out.refused) ui.line('reddedilen çağrı: ' + out.refused);
  ui.line('gönderilen dosyalar: ' + (out.sent.files.length ? out.sent.files.join(', ') : '(yok)'));
  ui.line('gönderilen kaynaklar: ' + (out.sent.sources.length ? out.sent.sources.join(', ') : '(yok)'));
  if (out.denied.length) {
    ui.line('izin verilmeyen:');
    for (const d of out.denied) {
      ui.line('  ' + (d.key || d.name || '?') + '  [' + (d.code || 'ret') + ']  ' + (d.reason || ''));
    }
  } else {
    ui.line('izin verilmeyen: (yok)');
  }
  if (out.exceptions.length) {
    ui.line('istisnalar:');
    for (const e of out.exceptions) {
      ui.line('  ' + (e.scope || '?') + '  ·  ' + (e.status || '?')
        + (e.expiresAt ? '  ·  bitiş ' + e.expiresAt : '')
        + (e.reason ? '  — ' + e.reason : '')
        + (e.error ? '  (' + e.error + ')' : ''));
    }
  }
  ui.hint('dosya: ' + hit.file);
  return 0;
};

// C09 — tarayıcı kanıtını listele.
//
// SALT OKUR: `.remona/evidence/browser/<runId>` altındaki yan dosyaları ve
// görüntüleri okur; görüntü özetleri DİSKTEN yeniden hesaplanır. Karar
// `providers/browser-evidence.js`ten gelir: oynanmış ya da eksik kayıt `pass`
// görünmez. Argüman yoksa kayıt bulunan koşular listelenir.
commands.browserevidence = async (rt, ui, flags, args) => {
  const ws = workspaceDir(flags);
  const runId = String(args[0] || '').trim();

  if (!runId) {
    const runs = browserEvidenceLib.listRuns({ workspace: ws });
    if (!runs.ok) { ui.fail('tarayıcı kanıtı okunamadı: ' + runs.error); return 1; }
    if (ui.json) { ui.line(JSON.stringify(runs)); return 0; }
    if (!runs.runs.length) {
      ui.info('tarayıcı kanıtı yok — ' + browserEvidenceLib.ROOT_REL + ' altında koşu bulunamadı');
      return 0;
    }
    ui.line('tarayıcı kanıtı olan koşular:');
    for (const id of runs.runs) ui.line('  ' + id);
    ui.hint('ayrıntı: remona browserevidence <runId> [--json]');
    return 0;
  }

  const out = browserEvidenceLib.readRun({ workspace: ws, runId });
  if (!out.ok) { ui.fail('tarayıcı kanıtı okunamadı: ' + out.error); return 1; }
  if (ui.json) { ui.line(JSON.stringify(out)); return 0; }

  ui.line('tarayıcı kanıtı: ' + out.runId + '  ·  ' + out.total + ' kayıt  ·  '
    + 'geçerli ' + out.counts.valid + '  ·  eski ' + out.counts.stale
    + '  ·  geçersiz ' + out.counts.invalid + '  ·  doğrulanmadı ' + out.counts.unverified);
  if (!out.total) {
    ui.info('bu koşuda tarayıcı kanıtı kaydı yok');
    return 0;
  }
  for (const it of out.items) {
    ui.line('  ' + it.evidenceId + '  ·  durum: ' + browserEvidenceLib.statusText(it.status)
      + '  ·  karar: ' + browserEvidenceLib.verdictText(it.verdict));
    for (const code of it.reasons) {
      ui.line('    - ' + browserEvidenceLib.describeReason(code) + '  [' + code + ']');
    }
    const rec = it.record;
    if (!rec) continue;
    const widths = (Array.isArray(rec.viewports) ? rec.viewports : [])
      .map((v) => v.width + ' px').join(' + ');
    ui.line('    görüntü: ' + (widths || '(yok)')
      + '  ·  adım: ' + rec.steps.length
      + '  ·  kaynak: ' + (rec.sourceHash || '(bağlanmamış)')
      + (rec.criterionId ? '  ·  ölçüt: ' + rec.criterionId : ''));
    for (const v of rec.viewports) {
      for (const phase of browserEvidenceLib.PHASES) {
        const shot = v[phase];
        if (shot) ui.hint('      ' + v.width + ' ' + (phase === 'before' ? 'önce' : 'sonra') + ': ' + shot.ref);
      }
    }
  }
  return 0;
};

// C07 — temiz kopyada doğrula.
//
// SALT OKUR: taban çalışma alanına yazmaz. Koşunun değişikliği geçici kopyaya
// yeniden uygulanır ve YALNIZ izinli komutlar koşar (`--command`, yinelenebilir;
// verilmezse defterdeki zorunlu ölçütlerin komut olabilen testRef'leri).
// Geçici kopya varsayılan silinir; `--keep` incelenmek üzere korur. Ağ/model
// çağrısı yoktur. Uyumsuz ortam `environment_mismatch` ile AÇIKÇA döner.
commands.verify = async (rt, ui, flags, args) => {
  const runId = String(args[0] || '').trim();
  if (!runId) {
    ui.fail('koşu kimliği gerekli — `remona verify <runId> [--command "<komut>"]`');
    return 2;
  }
  const ws = workspaceDir(flags);
  const commandsList = Array.isArray(flags.command)
    ? flags.command.slice()
    : (flags.command ? [String(flags.command)] : []);
  const timeoutMs = flags.timeout != null && String(flags.timeout).trim() !== ''
    ? Number(flags.timeout)
    : undefined;
  let report = null;
  try {
    report = verifyCleanLib.verifyClean({
      workspace: ws,
      runId,
      chatId: String(flags.chat || args[1] || '').trim(),
      commands: commandsList,
      keep: flags.keep === true,
      ...(Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
    });
  } catch (e) {
    ui.fail('doğrulama çalışmadı: ' + String((e && e.message) || e));
    return 1;
  }
  if (ui.json) {
    ui.line(JSON.stringify(report));
    return report.ok ? 0 : 1;
  }
  ui.line('temiz kopya: ' + ((report.run && report.run.runId) || runId)
    + (report.run && report.run.chatId ? ui.paint(ui.CODES.gray, '  ·  sohbet ' + report.run.chatId) : ''));
  const envText = report.environment.mismatches.length
    ? 'UYUMSUZ (' + report.environment.mismatches.length + ')'
    : 'uyumlu';
  ui.line('ortam: ' + (report.environment.digest || '—') + '  ·  ' + envText);
  for (const m of report.environment.mismatches) {
    ui.line('  ' + m.code + ': ' + m.detail);
  }
  if (report.workspace.copy) {
    ui.line('kopya: ' + (report.workspace.kept
      ? report.workspace.copy + '  (korundu)'
      : 'geçici kopya silindi'));
  }
  ui.line('değişiklik: ' + report.changes.files.length + ' dosya  ·  '
    + report.changes.ops.length + ' işlem'
    + (report.changes.snapshot === 'missing' ? '  ·  anlık görüntü yok' : ''));
  for (const e of report.changes.errors) {
    ui.line('  uygulanamadı: ' + (e.path || '?') + ' — ' + e.error);
  }
  if (report.changes.unreconstructed.length) {
    ui.line('  yeniden kurulamadı: ' + report.changes.unreconstructed.join(', '));
  }
  const runnable = report.results.filter((r) => r.command);
  ui.line('kontroller: ' + runnable.length + ' koştu' + (report.results.length !== runnable.length
    ? '  ·  ' + (report.results.length - runnable.length) + ' atlandı'
    : ''));
  for (const r of report.results) {
    if (!r.command) {
      ui.line('  ' + (r.criterionId || '?') + ' → atlandı (' + (r.reason || 'komut yok') + ')');
      continue;
    }
    const verdict = r.skipped ? 'atlandı (' + (r.reason || '?') + ')'
      : r.exitCode === 0 ? 'geçti (çıkış 0)' : 'DÜŞTÜ (çıkış ' + (r.exitCode == null ? '?' : r.exitCode) + ')';
    const test = r.testResult && r.testResult.kind === 'test'
      ? '  ·  testler: ' + r.testResult.passed + ' geçti / ' + r.testResult.failed + ' düştü'
        + ' / ' + r.testResult.skipped + ' atlandı (' + r.testResult.evidence + ')'
      : '';
    ui.line('  ' + r.command + ' → ' + verdict + test
      + '  ·  kanıt: ' + r.evidenceStatus + (r.evidenceId ? ' ' + r.evidenceId : ''));
  }
  ui.line('sonuç: ' + (report.ok ? 'TEMİZ' : 'TEMİZ DEĞİL — ' + report.reason));
  return report.ok ? 0 : 1;
};

commands.help = async (rt, ui) => {
  ui.line(help.text());
  return 0;
};

module.exports = { commands, USAGE, resolveProvider, providerName };
