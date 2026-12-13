// reMona — alt ajan YÖNETİMİ (ANA SÜREÇ).
//
// reMona 3.16 Ayarlar → Subagents ekranının reMona karşılığı: kullanıcı/çalışma
// alanı `.remona/agents/*.md` dosyalarını listeler, oluşturur, düzenler, siler
// ve açar/kapatır; yerleşik/eklenti/seed profillerinde yalnız model geçersiz
// kılmasına izin verir. Katalog çözümü TEK kaynaktadır
// (providers/subagent-catalog.js): bu modül dosya yazımını ve kapsam
// doğrulamasını yapar, katalog bilgisini ikinci kez tutmaz.
//
// GÜVENLİK: arayüzden gelen ad yalnız [a-z0-9-]{3,50}; dosya yolu kapsam
// dizininin ALTINDA kalır (safeAgentFile). Kapsam 'user' → ~/.remona/agents,
// 'workspace' → <ws>/.remona/agents. Başka bir yol kabul edilmez.

'use strict';

const fs = require('fs');
const path = require('path');
const catalog = require('./subagent-catalog');

// Eklenti/seed ajan kimlikleri dosya adından türese de nokta/alt çizgi
// taşıyabilir; model geçersiz kılma anahtarı için daha geniş ama yine tek
// segmentlik bir kural kullanılır.
const OVERRIDE_ID_RE = /^[a-z0-9._-]{1,120}$/;

function str(v, max = 20000) {
  return String(v == null ? '' : v).trim().slice(0, max);
}

function normalizeScope(scope) {
  return String(scope || 'user').trim().toLowerCase() === 'workspace' ? 'workspace' : 'user';
}

// loadAll — katalogdan TÜM profiller (kapalılar dahil). Kapsam süzgeci
// burada değil, liste yanıtında uygulanır.
function loadAll(workspace) {
  try {
    return catalog.loadAgentProfiles(workspace, { includeDisabled: true });
  } catch { return []; }
}

function findProfile(profiles, id) {
  const want = String(id || '').trim().toLowerCase();
  return (Array.isArray(profiles) ? profiles : []).find((p) => String(p.id || '').toLowerCase() === want) || null;
}

function editable(profile, scope) {
  return !!profile && profile.scope === scope
    && (profile.source === 'user' || profile.source === 'workspace');
}

function agentView(p, scope) {
  const canEdit = editable(p, scope);
  return {
    id: p.id,
    name: p.id,
    description: p.description || '',
    source: p.source || '',
    scope: p.scope || '',
    package: p.package || '',
    pluginName: p.pluginName || '',
    path: p.path || '',
    model: p.model || '',
    mode: p.mode || '',
    effort: p.effort || '',
    color: p.color || '',
    enabled: p.enabled !== false,
    hidden: p.hidden === true,
    tools: Array.isArray(p.tools) ? p.tools : [],
    allowedTools: Array.isArray(p.allowedTools) ? p.allowedTools : [],
    toolsSpecified: p.toolsSpecified === true,
    injectAgentsMd: p.injectAgentsMd !== false,
    // Düzenleme formu gövdeyi buradan doldurur. Yerleşik/eklenti profilleri
    // düzenlenemediği için gövde gönderilmez (gereksiz katalog büyümesi).
    instructions: canEdit ? String(p.instructions || '') : '',
    editable: canEdit,
    toggleable: canEdit,
    modelOverridable: !canEdit && p.source !== 'user' && p.source !== 'workspace',
  };
}

// list — kapsam sekmesine göre profiller.
//   user      → kullanıcı + eklenti/seed + yerleşik (çalışma alanı hariç)
//   workspace → çalışma alanı + eklenti/seed + yerleşik (kullanıcı hariç)
// reMona iki sekmesiyle aynı ayrım: düzenlenebilir katman seçili kapsamdır,
// diğer katmanlar salt-okur görünür.
function list(workspace, scope) {
  const sc = normalizeScope(scope);
  const ws = str(workspace, 4000);
  if (sc === 'workspace' && !ws) {
    // Hata değil BOŞ liste: sekme açılabilir, nedenini arayüz notu söyler
    // (reMona workspaceScopeUnsupported notunun eşi).
    return {
      ok: true,
      scope: sc,
      agents: [],
      capability: { userScopeAvailable: true, workspaceAvailable: false },
    };
  }
  const all = loadAll(ws);
  const agents = all
    .filter((p) => (sc === 'user' ? p.scope !== 'workspace' : p.scope !== 'user'))
    .map((p) => agentView(p, sc))
    .sort((a, b) => {
      const rank = (x) => (x.editable ? 0 : (x.source === 'builtin' ? 2 : 1));
      return (rank(a) - rank(b)) || String(a.id).localeCompare(String(b.id), 'tr');
    });
  return {
    ok: true,
    scope: sc,
    agents,
    capability: { userScopeAvailable: true, workspaceAvailable: !!ws },
  };
}

function validateConfig(input) {
  const name = catalog.validateAgentName(input.id || input.name);
  if (!name.ok) return { ok: false, error: name.error };
  const description = str(input.description, 2000);
  if (!description) return { ok: false, error: 'Açıklama zorunlu' };
  // Katalog gövdeyi PROFILE_BODY_BUDGET'ta okur; yazarken daha uzun kabul
  // etmek kullanıcıya kaydedilmiş görünen ama kırpılmış bir istem verirdi.
  const instructions = str(input.instructions, catalog.PROFILE_BODY_BUDGET);
  if (!instructions) return { ok: false, error: 'Sistem istemi zorunlu' };
  const color = catalog.AGENT_COLORS.includes(String(input.color || '')) ? String(input.color) : '';
  const toolsSpecified = input.toolsSpecified === true;
  // Arayüz reMona araç adlarını gönderir; reMona adlarıyla elle yazılmış bir
  // profili düzenleme yolu da aynı kapıdan geçsin diye adlar burada çevrilir.
  const tools = Array.isArray(input.tools)
    ? catalog.mapToolNames(input.tools.join(',')).slice(0, 200)
    : [];
  return {
    ok: true,
    value: {
      id: name.name,
      description,
      instructions,
      model: str(input.model, 200),
      mode: Object.prototype.hasOwnProperty.call(catalog.MODE_RANK, String(input.mode || '')) ? String(input.mode) : '',
      effort: str(input.effort, 40),
      color,
      enabled: input.enabled !== false,
      injectAgentsMd: input.injectAgentsMd !== false,
      hidden: input.hidden === true,
      tools,
      toolsSpecified,
    },
  };
}

function create(workspace, payload = {}) {
  const v = validateConfig({ ...payload, id: payload.id || payload.name });
  if (!v.ok) return v;
  const scope = normalizeScope(payload.scope);
  if (scope === 'workspace' && !str(workspace, 4000)) {
    return { ok: false, error: 'Çalışma alanı seçili değil' };
  }
  const existing = findProfile(loadAll(str(workspace, 4000)), v.value.id);
  // Aynı kapsamda bir kullanıcı dosyası varsa ikinci kez oluşturulmaz. Yerleşik
  // ya da eklenti adını KULLANICI dosyasıyla ezmek serbesttir (katalogda
  // workspace/user önceliği); bu, profili "düzenle" değil "ez" demektir.
  if (existing && (existing.source === 'user' || existing.source === 'workspace') && existing.scope === scope) {
    return { ok: false, error: `«${v.value.id}» adlı bir alt ajan bu kapsamda zaten var` };
  }
  return catalog.writeAgentProfile({ ...v.value, scope, workspace: str(workspace, 4000) });
}

function update(workspace, payload = {}) {
  const id = str(payload.id || payload.name, 120).toLowerCase();
  if (!id) return { ok: false, error: 'geçersiz ajan' };
  const scope = normalizeScope(payload.scope);
  const profiles = loadAll(str(workspace, 4000));
  const current = findProfile(profiles, id);
  if (!current) return { ok: false, error: 'alt ajan bulunamadı' };
  if (!editable(current, scope)) {
    return { ok: false, error: 'bu alt ajan bu kapsamda düzenlenemez' };
  }
  const merged = {
    id,
    description: payload.description !== undefined ? payload.description : current.description,
    instructions: payload.instructions !== undefined ? payload.instructions : current.instructions,
    model: payload.model !== undefined ? payload.model : current.model,
    mode: payload.mode !== undefined ? payload.mode : current.mode,
    effort: payload.effort !== undefined ? payload.effort : current.effort,
    color: payload.color !== undefined ? payload.color : current.color,
    enabled: payload.enabled !== undefined ? payload.enabled : current.enabled,
    injectAgentsMd: payload.injectAgentsMd !== undefined ? payload.injectAgentsMd : current.injectAgentsMd,
    hidden: payload.hidden !== undefined ? payload.hidden : current.hidden,
    tools: payload.tools !== undefined ? payload.tools : current.tools,
    toolsSpecified: payload.toolsSpecified !== undefined ? payload.toolsSpecified : current.toolsSpecified,
    frontmatter: current.frontmatter || {},
  };
  const v = validateConfig(merged);
  if (!v.ok) return v;
  return catalog.writeAgentProfile({ ...v.value, scope, workspace: str(workspace, 4000), frontmatter: current.frontmatter || {} });
}

function remove(workspace, payload = {}) {
  const id = str(payload.id || payload.name, 120).toLowerCase();
  const scope = normalizeScope(payload.scope);
  const profiles = loadAll(str(workspace, 4000));
  const current = findProfile(profiles, id);
  if (!current) return { ok: false, error: 'alt ajan bulunamadı' };
  if (!editable(current, scope)) {
    return { ok: false, error: 'bu alt ajan bu kapsamda silinemez' };
  }
  return catalog.deleteAgentProfile({ id, scope, workspace: str(workspace, 4000) });
}

// patchEnabled — yalnız `enabled:` satırını değiştirir. Dosyanın geri kalanı
// bayt bayt korunur (yorumlar, camelCase alanlar, gövde biçimi).
function patchEnabled(file, enabled) {
  const text = fs.readFileSync(file, 'utf8');
  const { head, body } = require('./skills').splitFrontmatter(text);
  const eol = head.includes('\r\n') ? '\r\n' : '\n';
  const lines = String(head || '').split(/\r?\n/);
  // `---` satırları korunur; yalnız enabled satırı çıkarılır.
  const kept = lines.filter((line) => !/^\s*enabled\s*:/i.test(line));
  if (enabled === false) {
    // Son `---` satırından önce ekle (frontmatter kapanışı).
    let close = -1;
    for (let i = kept.length - 1; i >= 0; i--) {
      if (/^---\s*$/.test(kept[i])) { close = i; break; }
    }
    if (close < 0) throw new Error('frontmatter kapanışı yok');
    kept.splice(close, 0, 'enabled: false');
  }
  const next = kept.join(eol) + (head ? '' : '') + (body || '');
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, next, 'utf8');
  fs.renameSync(tmp, file);
}

function setEnabled(workspace, payload = {}) {
  const id = str(payload.id || payload.name, 120).toLowerCase();
  const scope = normalizeScope(payload.scope);
  const profiles = loadAll(str(workspace, 4000));
  const current = findProfile(profiles, id);
  if (!current) return { ok: false, error: 'alt ajan bulunamadı' };
  if (!editable(current, scope)) return { ok: false, error: 'bu alt ajan açılıp kapatılamaz' };
  if (!current.path) return { ok: false, error: 'ajan dosyası bulunamadı' };
  try {
    patchEnabled(current.path, payload.enabled !== false);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// setModel — düzenlenebilir profilde dosyadaki `model:` alanı, yerleşik/
// eklenti/seed profilinde agents.json geçersiz kılması yazılır.
function setModel(workspace, payload = {}) {
  const id = str(payload.id || payload.name, 120).toLowerCase();
  const scope = normalizeScope(payload.scope);
  const ws = str(workspace, 4000);
  const profiles = loadAll(ws);
  const current = findProfile(profiles, id);
  if (!current) return { ok: false, error: 'alt ajan bulunamadı' };
  const model = str(payload.model, 200);
  if (editable(current, scope)) {
    try {
      const text = fs.readFileSync(current.path, 'utf8');
      const skills = require('./skills');
      const { head, body } = skills.splitFrontmatter(text);
      const eol = head.includes('\r\n') ? '\r\n' : '\n';
      const lines = String(head || '').split(/\r?\n/).filter((line) => !/^\s*model\s*:/i.test(line));
      if (model) {
        let close = -1;
        for (let i = lines.length - 1; i >= 0; i--) {
          if (/^---\s*$/.test(lines[i])) { close = i; break; }
        }
        if (close < 0) throw new Error('frontmatter kapanışı yok');
        lines.splice(close, 0, 'model: ' + model);
      }
      const tmp = current.path + '.tmp-' + process.pid + '-' + Date.now();
      fs.writeFileSync(tmp, lines.join(eol) + (body || ''), 'utf8');
      fs.renameSync(tmp, current.path);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }
  if (!OVERRIDE_ID_RE.test(id)) return { ok: false, error: 'geçersiz ajan kimliği' };
  return catalog.writeAgentOverride({ id, scope, model, workspace: ws });
}

module.exports = { list, create, update, remove, setEnabled, setModel };
