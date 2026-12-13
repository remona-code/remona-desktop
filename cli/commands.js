// reMona — komut satırı komutları.
//
// Her komut aynı iskelete sahiptir: çalışma zamanını kur, işi yap, kapat.
// Çıkış kodları ortak sözleşmedir (makine çağırma için önemli):
//   0  başarı
//   1  çalışma hatası (ağ, anahtar, model yok…)
//   2  kullanım hatası (bilinmeyen komut/anahtar)
'use strict';

const crypto = require('crypto');
const { createRuntime, runTask, version, platformInfo, workspaceDir, MODES } = require('./runtime');
const { rendererPresets, supportsOAuth, supportsLocalAgent } = require('../providers/catalog');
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
    const presetId = String(rest[0] || '').trim();
    if (!presetId) {
      ui.hint('ön ayarlar:');
      for (const p of rendererPresets()) ui.line('  ' + p.id + ui.paint(ui.CODES.gray, '  ' + (p.label || '') + (p.hint ? ' — ' + p.hint : '')));
      return 2;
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

// run — etkileşimli oturum (REPL). Aynı sohbet kimliğiyle sürer: her tur
// önceki turları bağlam olarak taşır, anlık görüntüler tek sınır altında
// toplanır ("bu noktaya sıfırla" sözleşmesi korunur).
commands.run = async (rt, ui, flags) => {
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

commands.help = async (rt, ui) => {
  ui.line(help.text());
  return 0;
};

module.exports = { commands, USAGE, resolveProvider, providerName };
