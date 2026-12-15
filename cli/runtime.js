// reMona — komut satırı çalışma zamanı.
//
// Masaüstü ana sürecinin (main.js) komuttaki karşılığı: aynı depo, aynı ağ
// geçidi, aynı OAuth istemcisi, aynı MCP yapılandırması, aynı günlük dizini.
// Tek fark: Electron bağımlılıkları yok (pencere, bildirim, dosya seçici) —
// komutta o kanalların karşılığı "yok"tur ve ajana da o şekilde bildirilir.
//
// Veri dizini providers/paths.js'ten gelir; masaüstü ile komut AYNI dosyaları
// okur. Kullanıcı anahtarı uygulamada girip komutta kullanabilir (ve tersi).
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');

const paths = require('../providers/paths');
const { ProviderStore } = require('../providers/store');
const { createOAuthClient } = require('../providers/oauth');
const { createBackgrounds } = require('../providers/background');
const { agentSystemPrompt } = require('../providers/agent');
const { createLogger } = require('../logger');
const mcp = require('../providers/mcp');
const permProfiles = require('../providers/perm-profiles');
const { createClient } = require('./client');

// openExternal — yetkilendirme adresini sistem tarayıcısında açar.
//
// Üç platform, üç komut: Windows'ta `start`, macOS'ta `open`, Linux'ta
// `xdg-open`. Electron'un shell.openExternal'ı burada KULLANILAMAZ (paket
// Electron içinde değil, düz Node'da çalışıyor).
//
// Güvenlik: yalnız http(s). Serbest şema (file:, javascript:) çalıştırılmaz —
// ana süreçteki EXTERNAL_SCHEMES kapısının aynısı.
function openExternal(url) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return false;
  const platform = process.platform;
  let cmd = null;
  let args = [];
  if (platform === 'win32') {
    // Boş başlık şart: `start` ilk tırnaklı argümanı pencere başlığı sanır.
    cmd = 'cmd';
    args = ['/c', 'start', '""', u];
  } else if (platform === 'darwin') {
    cmd = 'open';
    args = [u];
  } else {
    cmd = 'xdg-open';
    args = [u];
  }
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => { /* tarayıcı yoksa kullanıcı adresi elle açabilir */ });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// createRuntime({ ui, verbose })
function createRuntime(opts) {
  const o = opts || {};
  const ui = o.ui;

  const dir = paths.all();
  // Eski adlardan taşıma komutta da yapılır: eski kurulumun verisi CLI'da da
  // görünsün (masaüstü açılmadan önce de taşınabilmiş olur).
  let notes = [];
  try {
    fs.mkdirSync(dir.data, { recursive: true });
    notes = paths.migrate();
  } catch { /* yazılabilir değilse komut yine de denenir, hata kullanıcıya döner */ }

  const appLog = createLogger({ dir: dir.logs });
  const log = (m) => { appLog.line('cli', String(m)); if (o.verbose && ui) ui.hint('  · ' + m); };
  for (const note of notes) log('göç: ' + note);

  const store = new ProviderStore({ dir: dir.data, log });
  // MCP kullanıcı katmanı: masaüstünde tanımlı sunucular komutta da görünür.
  mcp._setUserConfigPath(dir.mcp);

  const oauth = createOAuthClient({
    store,
    log,
    openExternal,
    onInvalidate: (id, reason) => log('oturum geçersiz (' + id + ', ' + reason + ') — yeniden giriş gerekli'),
  });

  // Arka plan komutları (bash background:true): masaüstündeki yöneticinin aynısı.
  // Komut biterken kapatılır — süreç kimliği unutulup "sessizce çalışan sunucu"
  // bırakılmaz.
  const backgrounds = createBackgrounds({
    log,
    onDone: () => { /* sonuç modele koşu içinde bildirilir */ },
  });

  const client = createClient({ store, oauth, backgroundsRef: () => backgrounds, log });

  async function close() {
    try { await client.stop(); } catch { /* yoksay */ }
    try { backgrounds.shutdown(); } catch { /* yoksay */ }
    // MCP/eklenti stdio süreçleri: UÇUŞTAKİ bağlantılar beklenir, sonra hepsi
    // öldürülür. Beklemeden süpürmek, o sırada doğan eklenti sunucularını
    // (blender/cadcraft/…) yetim bırakıyor ve komut hiç çıkmıyordu.
    try { await mcp.shutdownAllAsync(); } catch { /* yoksay */ }
  }

  return { paths: dir, store, oauth, backgrounds, client, log, appLog, openExternal, close };
}

// ---- koşu gövdesi ----------------------------------------------------------

// MODES — izin modları. Değerler ajan döngüsünün araç süzgeciyle birebir aynı
// (bkz. providers/agent.js toolNamesForMode); listede olmayan mod reddedilir.
const MODES = ['plan', 'ask', 'build', 'full'];

// PROFILE_IDS — adlandırılmış izin profilleri (B04). CLI ile masaüstü AYNI
// tabloyu kullanır (providers/perm-profiles.js); burada ikinci bir liste yok.
const PROFILE_IDS = permProfiles.PROFILE_IDS;

// resolveRunProfile — `--profile` bayrağını çözer. Verilmezse BOŞ döner:
// profil ekseni kapalıdır, mevcut mod davranışı korunur. Verilirse bilinmeyen
// kimlik en dar profile (read) düşer — çağıran yine de erken doğrular.
function resolveRunProfile(flags) {
  const raw = String((flags && flags.profile) || '').trim().toLowerCase();
  return raw ? permProfiles.resolveProfile(raw) : '';
}

// clampRunProfile — profil + mod tavanı (masaüstü `permprofile:clamp` ile
// AYNI fonksiyon). CLI'nin koşu isteği bu sonucu taşır.
function clampRunProfile(input) {
  return permProfiles.clamp(input || {});
}

// decideProfile — CLI yüzeyinin karar kapısı. Masaüstü IPC'si de aynı
// `decide` fonksiyonunu çağırır (çapraz yüzey denkliği testi bunu sınar).
function decideProfile(input) {
  return permProfiles.decide(input || {});
}

// pickModel — bağlantının model listesinden çalışma modeli. Açık verilirse o
// model; verilmezse araç çağırabilen ilk model (coder için araç zorunlu).
// Liste boşsa `null` döner: çağıran `remona models` ile tazelemesini söyler.
function pickModel(provider, wanted) {
  const models = Array.isArray(provider && provider.models) ? provider.models : [];
  if (!models.length) return null;
  if (wanted) {
    const q = String(wanted).trim().toLowerCase();
    const hit = models.find((m) => String(m.id || '').toLowerCase() === q)
      || models.find((m) => String(m.id || '').toLowerCase().includes(q));
    return hit || null;
  }
  return models.find((m) => m && m.toolCall !== false) || models[0];
}

// workspaceDir — çalışma alanı: --dir, yoksa komutun çalıştığı dizin. Klasör
// YOKSA hata verilmez, ajan döngüsünün kendi hatası döner (daha anlamlı).
function workspaceDir(flags) {
  const raw = String((flags && flags.dir) || '').trim();
  const abs = path.resolve(raw || process.cwd());
  return abs;
}

// runTask(rt, ui, flags, task, history) — tek bir ajan koşusunu sürer.
//
// Gövde alanları renderer'ın /v1/agent/run'e gönderdiği gövdenin AYNISI: iki
// yüzey de aynı sözleşmeyi konuşur, alan adları ayrışamaz.
async function runTask(rt, ui, flags, task, history) {
  const list = await rt.client.providers();
  const provider = rt.client.pickProvider(list, flags.provider);
  const ready = rt.client.readiness(provider);
  if (!ready.ok) throw new Error(ready.reason);

  let model = pickModel(provider, flags.model);
  if (!model && !flags.noRefresh) {
    // Model listesi boşsa (kurulum yeni, uç hiç sorulmamış) bir kez çekilir.
    const r = await rt.client.refreshModels(provider.id);
    if (r && r.ok) {
      rt.store.setModels(provider.id, r.models || []);
      const fresh = rt.store.get(provider.id) || provider;
      provider.models = fresh.models;
      model = pickModel(fresh, flags.model);
    }
  }
  if (!model) {
    throw new Error(
      'model listesi boş — `remona models ' + (provider.name || provider.id) + ' --refresh` ile çekin ' +
      'ya da --model ile bir model adı verin'
    );
  }
  if (flags.model && !model) throw new Error('model bulunamadı: ' + flags.model);

  const workspace = workspaceDir(flags);
  const requestedMode = String(flags.mode || 'build');
  if (MODES.indexOf(requestedMode) < 0) throw new Error('geçersiz mod: ' + requestedMode + ' (geçerli: ' + MODES.join(', ') + ')');
  // Profil YALNIZ DARALTIR: `--profile read --mode full` plan moduna iner.
  // Canlı araç kümesini mod belirlediği için profil tavanı mod üzerinden
  // uygulanır (agent.js/ gateway B04 kapsamı dışında; sözleşme tek kaynaktan).
  const profile = resolveRunProfile(flags);
  const clamped = profile ? clampRunProfile({ profile, mode: requestedMode }) : { profile: '', mode: requestedMode };
  const mode = String(clamped.mode || requestedMode);
  if (MODES.indexOf(mode) < 0) throw new Error('geçersiz mod: ' + mode + ' (geçerli: ' + MODES.join(', ') + ')');

  const chatId = flags.chatId || ('cli-' + crypto.randomUUID());
  const runId = 'run-' + crypto.randomUUID();
  const payload = {
    task: String(task || ''),
    stream: true,
    model: model.id,
    workspace,
    mode,
    run_id: runId,
    chat_id: chatId,
    history: Array.isArray(history) ? history : [],
  };
  // Profil isteğe bağlıdır: verilmezse alan HİÇ gitmez (eski sözleşme korunur);
  // verilirse koşu isteği profili taşır ve sistem istemine not eklenir.
  if (profile) payload.perm_profile = profile;
  if (flags.subagents) payload.allow_subagents = true;
  if (Number(flags.budget) > 0) payload.budget_usd = Number(flags.budget);
  if (flags.effort) payload.reasoning_effort = String(flags.effort);
  // Sistem istemi ana süreçte kurulur (persona + kabuk sözleşmesi + git
  // fotoğrafı) — komut da masaüstüyle AYNI kaynaktan alır.
  let system = agentSystemPrompt(workspace, {
    provider: provider.name || provider.label || provider.id,
    model: model.id,
    baseUrl: provider.baseUrl,
  });
  if (profile) system = [system, permProfiles.systemNote(profile)].filter(Boolean).join('\n\n');
  if (system) payload.system = system;

  const summary = await rt.client.runAgent(provider.id, payload, {
    onEvent: (event, data) => ui.onEvent(event, data),
    onApproval: (req) => ui.approval(req, flags.yes),
    onQuestion: (req) => ui.questions(req, flags.yes),
  });
  return { summary, provider, model, workspace, runId, chatId, payload, profile, mode };
}

module.exports = {
  createRuntime, openExternal, runTask, pickModel, workspaceDir, MODES, PROFILE_IDS,
  resolveRunProfile, clampRunProfile, decideProfile,
  version: () => require('../package.json').version,
  platformInfo: () => `${process.platform} ${os.release()} ${os.arch()} · node ${process.versions.node}`,
};
