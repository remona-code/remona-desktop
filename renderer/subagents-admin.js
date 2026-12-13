// reMona — Ayarlar → Alt ajanlar (reMona 3.16 "Subagents" eşi).
//
// Liste görünümü: kapsam sekmeleri (kullanıcı / çalışma alanı), arama, kurulu
// profiller, eklenti/seed grupları ve yerleşik profiller. Satır: renkli avatar,
// ad, model/araç çipleri, açıklama; düzenlenebilir profilde aç/kapat + sil,
// yerleşik/eklenti profilinde yalnız model geçersiz kılması.
//
// Form görünümü: kapsam, ad (3–50 [a-z0-9-]), renk, model, açıklama, araç
// modu (tümü/özel), sistem istemi ve AGENTS.md anahtarı. Dosyanın kendisi ana
// süreçte yazılır (subagentsAdmin IPC) — bu modül yol bilmez, yalnız çizer.
//
// İş bölümü: katalog/çözümleme providers/subagent-catalog.js, dosya yazımı
// providers/subagent-admin.js. Burada ikinci bir katalog tutulmaz.
'use strict';

(() => {
  let HOST = null;                 // app.js init: { workspace, toast }
  let scope = 'user';              // aktif kapsam sekmesi
  let agents = [];                 // son liste yanıtı
  let capability = { userScopeAvailable: true, workspaceAvailable: false };
  let loading = false;
  let editing = null;              // düzenlenen profil (null = yeni)
  let formScope = 'user';
  let formColor = '';
  let formToolsMode = 'all';
  let formTools = new Set();
  let formEnabled = true;
  let lastError = '';

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const COLORS = [
    ['blue', 'Mavi'], ['cyan', 'Camgöbeği'], ['green', 'Yeşil'], ['orange', 'Turuncu'],
    ['pink', 'Pembe'], ['purple', 'Mor'], ['red', 'Kırmızı'], ['yellow', 'Sarı'],
  ];

  // Araç listesi reMona yürütücüsünün adlarıdır; katalog reMona adlarını
  // (Read/Bash…) bu adlara çevirir. `subagents` alt ajana iç içe devir hakkı
  // verir (derinlik tavanı yine uygulanır).
  const TOOLS = [
    ['read_file', 'Dosya okuma'],
    ['write_file', 'Dosya yazma'],
    ['edit_file', 'Dosya düzenleme'],
    ['glob', 'Dosya arama (glob)'],
    ['grep', 'İçerik arama (grep)'],
    ['list_dir', 'Dizin listeleme'],
    ['bash', 'Kabuk komutu'],
    ['web_fetch', 'Web getirme'],
    ['web_search', 'Web arama'],
    ['todo', 'Görev listesi'],
    ['skill', 'Beceri yükleme'],
    ['memory', 'Bellek'],
    ['question', 'Kullanıcıya soru'],
    ['browser', 'Tarayıcı'],
    ['computer', 'Bilgisayar kullanımı'],
    ['generate_image', 'Görsel üretimi'],
    ['mcp_tools', 'MCP araçları'],
    ['subagents', 'Alt ajan devri'],
  ];

  function icon(name, size) {
    return (window.RemonaIcons && window.RemonaIcons.svg)
      ? window.RemonaIcons.svg(name, size)
      : '';
  }

  function toast(msg, kind) {
    if (HOST && typeof HOST.toast === 'function') HOST.toast(msg, kind);
  }

  function workspace() {
    try {
      if (HOST && typeof HOST.workspace === 'function') return String(HOST.workspace() || '').trim();
    } catch { /* yoksay */ }
    const inp = $('#inWorkspace');
    return String((inp && inp.value) || '').trim();
  }

  function models() {
    try {
      if (window.RemonaProviders && typeof window.RemonaProviders.models === 'function') {
        return window.RemonaProviders.models();
      }
    } catch { /* yoksay */ }
    return [];
  }

  async function call(name, ...args) {
    const api = window.remona;
    if (!api || typeof api[name] !== 'function') return { ok: false, error: 'yüzey yok (araç eski)' };
    try { return await api[name](...args); } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  // Tek preload yöntemi + eylem (yüzey tavanı): subagentsAdmin(action, ws, p).
  function adminCall(action, payload) {
    return call('subagentsAdmin', action, workspace(), payload || {});
  }

  function syncScopeTabs() {
    for (const b of document.querySelectorAll('[data-sa-scope]')) {
      const on = b.dataset.saScope === scope;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  }

  function setError(msg) {
    lastError = String(msg || '');
    const el = $('#saError');
    if (!el) return;
    el.textContent = lastError;
    el.hidden = !lastError;
  }

  function setNotice(msg) {
    const el = $('#saNotice');
    if (!el) return;
    el.textContent = String(msg || '');
    el.hidden = !msg;
  }

  // ── liste ──────────────────────────────────────────────────────────────

  function query() {
    return String(($('#saSearch') || {}).value || '').trim().toLowerCase();
  }

  function matches(a, term) {
    if (!term) return true;
    return [a.name, a.description, a.model, a.source, a.package, (a.allowedTools || []).join(' '),
      (a.tools || []).join(' ')].filter(Boolean).join(' ').toLowerCase().includes(term);
  }

  function shortModel(id) {
    const s = String(id || '').trim();
    if (!s) return '';
    const m = models().find((x) => x.id === s);
    if (m) return m.name || String(m.raw || s).split('::').pop();
    return s.split('::').pop().split('/').pop();
  }

  function modelOptions(selected, { compact = false } = {}) {
    const list = models();
    const want = String(selected || '').trim();
    const opts = [`<option value="">${compact ? 'devral' : 'Devral (oturum modeli)'}</option>`];
    let found = !want;
    for (const m of list) {
      const id = String(m.id || '');
      if (!id) continue;
      if (id === want) found = true;
      const label = compact ? (m.name || id.split('::').pop()) : `${m.name || id} — ${m.providerName || m.providerId || ''}`;
      opts.push(`<option value="${esc(id)}">${esc(label)}</option>`);
    }
    // Kayıtlı model listeden düşmüşse kaybolmasın: geçerli değer seçili kalır.
    if (!found) opts.push(`<option value="${esc(want)}">${esc(want)} — listede yok</option>`);
    return opts.join('');
  }

  function rowHTML(a) {
    const colorClass = a.color ? ` sa-c-${a.color}` : '';
    const letter = String(a.name || '?').trim().slice(0, 1).toUpperCase() || '?';
    const modelLabel = a.model ? shortModel(a.model) : 'model devral';
    const toolCount = a.toolsSpecified ? (a.allowedTools || a.tools || []).length : 0;
    const toolsLabel = a.toolsSpecified ? `${toolCount} araç` : 'tüm araçlar';
    const sourceBadge = a.source === 'plugin'
      ? `<span class="sa-badge">eklenti${a.package ? ': ' + esc(a.package) : ''}</span>`
      : (a.source === 'seed' ? `<span class="sa-badge seed">seed${a.package ? ': ' + esc(a.package) : ''}</span>` : '');
    const offBadge = a.enabled === false ? '<span class="sa-badge off">kapalı</span>' : '';
    const rowAttrs = a.editable ? ' tabindex="0" role="button"' : '';
    const modelSel = a.modelOverridable
      ? `<select class="model-select sa-model-row" data-sa-model aria-label="${esc(a.name)} modeli">${modelOptions(a.model, { compact: true })}</select>`
      : '';
    const toggle = a.toggleable
      ? `<span class="sw" title="${a.enabled === false ? 'Aç' : 'Kapat'}">
           <input type="checkbox" data-sa-toggle ${a.enabled !== false ? 'checked' : ''}
                  aria-label="${esc(a.name)} alt ajanını aç/kapat" />
           <span class="sw-track"></span>
         </span>`
      : '';
    const del = a.editable
      ? `<button class="icon-btn sa-del" type="button" data-sa-del title="Sil"
                 aria-label="${esc(a.name)} alt ajanını sil">${icon('trash', 14)}</button>`
      : '';
    return `<div class="sa-row${a.editable ? ' sa-clickable' : ''}"${rowAttrs} data-sa-id="${esc(a.id)}">
      <span class="sa-avatar${colorClass}" aria-hidden="true">${esc(letter)}${a.color ? '<span class="sa-color-dot"></span>' : ''}</span>
      <div class="sa-main">
        <div class="sa-line">
          <span class="sa-name">${esc(a.name)}</span>
          ${sourceBadge}${offBadge}
          <span class="sa-chip">${esc(modelLabel)}</span>
          <span class="sa-chip">${esc(toolsLabel)}</span>
        </div>
        <p class="sa-desc">${esc(a.description || 'Açıklama yok')}</p>
      </div>
      <div class="sa-actions">
        ${modelSel}${toggle}${del}
      </div>
    </div>`;
  }

  function selectHTML(a) {
    return rowHTML(a);
  }

  function render() {
    const groups = $('#saGroups');
    if (!groups) return;
    const term = query();
    const visible = agents.filter((a) => matches(a, term));
    const installed = visible.filter((a) => a.editable);
    const external = visible.filter((a) => a.source === 'plugin' || a.source === 'seed');
    const builtin = visible.filter((a) => a.source === 'builtin');

    const count = visible.length;
    if ($('#saCount')) $('#saCount').textContent = String(count);
    const listTitle = scope === 'workspace' ? 'Çalışma alanı' : 'Kurulu';
    if ($('#saInstalledTitle')) $('#saInstalledTitle').textContent = listTitle;
    if ($('#saInstalledCount')) $('#saInstalledCount').textContent = String(installed.length);
    if ($('#saBuiltinCount')) $('#saBuiltinCount').textContent = String(builtin.length);

    const installedBox = $('#saListInstalled');
    if (installedBox) {
      installedBox.innerHTML = installed.map(selectHTML).join('')
        || `<p class="sa-empty">${scope === 'workspace'
          ? 'Bu çalışma alanında alt ajan yok — ilkini oluşturun.'
          : 'Kurulu alt ajan yok — ilkini oluşturun.'}</p>`;
    }
    const builtinBox = $('#saListBuiltin');
    if (builtinBox) {
      builtinBox.innerHTML = builtin.map(selectHTML).join('');
      const grp = $('#saBuiltinGroup');
      if (grp) grp.hidden = builtin.length === 0;
    }
    // Eklenti/seed grupları: paket adına göre bölünür (reMona plugin grupları).
    const byPkg = new Map();
    for (const a of external) {
      const key = (a.source === 'plugin' ? 'Eklenti' : 'Seed') + ':' + (a.package || a.source);
      if (!byPkg.has(key)) byPkg.set(key, []);
      byPkg.get(key).push(a);
    }
    const pbox = $('#saPluginGroups');
    if (pbox) {
      const parts = [];
      for (const [key, list] of byPkg) {
        const label = key.split(':').slice(1).join(':') || key;
        parts.push(`<section class="sa-group">
          <div class="sa-group-head">
            <span>${esc(label)}</span><span class="dim">${list.length}</span>
            <span class="sa-hint">yalnız model geçersiz kılınabilir</span>
          </div>
          <div class="sa-list">${list.map(selectHTML).join('')}</div>
        </section>`);
      }
      pbox.innerHTML = parts.join('');
    }
    const empty = $('#saEmpty');
    if (empty) empty.hidden = count > 0;
    groups.hidden = false;

    // Çalışma alanı yokken oluşturma kapalıdır; sekme yine görünür ve nedenini
    // söyler (reMona workspaceScopeUnsupported notunun karşılığı).
    const canCreate = capability.workspaceAvailable !== false || scope !== 'workspace';
    const add = $('#btnSaNew');
    if (add) {
      add.disabled = !canCreate;
      add.title = canCreate ? 'Yeni alt ajan oluştur' : 'Önce bir çalışma alanı seçin';
    }
    if (scope === 'workspace' && !capability.workspaceAvailable) {
      setNotice('Çalışma alanı seçili değil — Genel → Coder çalışma alanını ayarlayın.');
    } else {
      setNotice('');
    }
  }

  async function load({ quiet = false } = {}) {
    if (loading) return;
    loading = true;
    if (!quiet) {
      const l = $('#saLoading');
      if (l) l.hidden = false;
    }
    const r = await adminCall('list', { scope });
    loading = false;
    const l = $('#saLoading');
    if (l) l.hidden = true;
    if (!r || r.ok === false) {
      agents = [];
      capability = { userScopeAvailable: true, workspaceAvailable: false };
      setError((r && r.error) || 'liste okunamadı');
      render();
      return;
    }
    agents = Array.isArray(r.agents) ? r.agents : [];
    capability = r.capability || { userScopeAvailable: true, workspaceAvailable: false };
    setError('');
    render();
  }

  // ── form ───────────────────────────────────────────────────────────────

  function clearFormErrors() {
    for (const id of ['#saNameErr', '#saDescErr', '#saPromptErr', '#saModelErr']) {
      const el = $(id);
      if (el) el.textContent = '';
    }
    setError('');
  }

  function err(id, msg) {
    const el = $(id);
    if (el) el.textContent = msg || '';
  }

  function renderColors() {
    const box = $('#saColors');
    if (!box) return;
    box.innerHTML = COLORS.map(([key, label]) => `
      <button type="button" class="sa-color sa-c-${key}${formColor === key ? ' on' : ''}"
              data-sa-color="${key}" role="radio" aria-checked="${formColor === key}"
              title="${label}" aria-label="${label}"></button>`).join('');
  }

  function renderTools() {
    const box = $('#saTools');
    if (!box) return;
    box.hidden = formToolsMode !== 'custom';
    if (formToolsMode !== 'custom') return;
    box.innerHTML = TOOLS.map(([name, label]) => `
      <label class="sa-tool">
        <input type="checkbox" data-sa-tool="${esc(name)}" ${formTools.has(name) ? 'checked' : ''} />
        <span>${esc(label)}</span>
      </label>`).join('');
  }

  function fillModelSelect(selected) {
    const sel = $('#saModel');
    if (!sel) return;
    sel.innerHTML = modelOptions(selected);
    sel.value = String(selected || '');
  }

  function openForm(agent) {
    editing = agent ? { ...agent } : null;
    formScope = agent ? agent.scope : scope;
    formColor = agent ? (agent.color || '') : '';
    formToolsMode = agent && agent.toolsSpecified ? 'custom' : 'all';
    formTools = new Set(agent ? (agent.allowedTools || []) : []);
    formEnabled = agent ? agent.enabled !== false : true;
    clearFormErrors();

    $('#saListWrap').hidden = true;
    $('#saForm').hidden = false;
    $('#saFormTitle').textContent = agent ? 'Alt ajanı düzenle' : 'Yeni alt ajan';
    $('#saFormDesc').textContent = agent
      ? 'Alt ajan yapılandırmasını değiştirin; kaydedince listeye dönün.'
      : 'Alt ajan adını, araçlarını ve sistem istemini doldurun; kaydedince listeye dönün.';
    $('#saFormName').value = agent ? agent.name : '';
    $('#saFormName').disabled = !!agent;
    $('#saFormName').title = agent ? 'Ad oluşturulduktan sonra değiştirilemez' : '';
    $('#saDesc').value = agent ? (agent.description || '') : '';
    $('#saPrompt').value = agent ? (agent.instructions || '') : '';
    $('#saAgentsMd').checked = agent ? agent.injectAgentsMd !== false : true;
    fillModelSelect(agent ? agent.model : '');
    renderColors();
    renderTools();
    // Araç modu radyoları
    if ($('#saToolsAll')) $('#saToolsAll').checked = formToolsMode === 'all';
    if ($('#saToolsCustom')) $('#saToolsCustom').checked = formToolsMode === 'custom';
    // Kapsam: düzenlemede kilitli (dosya kapsamı değişmez).
    for (const b of document.querySelectorAll('#saFormScopes [data-sa-fscope]')) {
      const on = b.dataset.saFscope === formScope;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
      b.disabled = !!agent || (b.dataset.saFscope === 'workspace' && !capability.workspaceAvailable);
    }
    $('#btnSaDelete').hidden = !agent;
    setTimeout(() => { if (!agent) $('#saFormName').focus(); }, 0);
  }

  function closeForm() {
    editing = null;
    $('#saForm').hidden = true;
    $('#saListWrap').hidden = false;
    clearFormErrors();
    load({ quiet: true });
  }

  function validateForm() {
    clearFormErrors();
    let ok = true;
    const name = String(($('#saFormName') || {}).value || '').trim().toLowerCase();
    if (!editing) {
      if (name.length < 3 || name.length > 50) {
        err('#saNameErr', 'Uzunluk 3 ile 50 arasında olmalı'); ok = false;
      } else if (!/^[a-z0-9-]+$/.test(name)) {
        err('#saNameErr', 'Yalnız harf, sayı ve tire kullanılabilir'); ok = false;
      }
    }
    const description = String(($('#saDesc') || {}).value || '').trim();
    if (!description) { err('#saDescErr', 'Açıklama zorunlu'); ok = false; }
    const instructions = String(($('#saPrompt') || {}).value || '').trim();
    if (!instructions) { err('#saPromptErr', 'Sistem istemi zorunlu'); ok = false; }
    return { ok, name, description, instructions };
  }

  async function saveForm(ev) {
    ev.preventDefault();
    const v = validateForm();
    if (!v.ok) return;
    const id = editing ? editing.id : v.name;
    const payload = {
      scope: formScope,
      id,
      description: v.description,
      instructions: v.instructions,
      model: String(($('#saModel') || {}).value || ''),
      color: formColor,
      tools: formToolsMode === 'custom' ? [...formTools] : [],
      toolsSpecified: formToolsMode === 'custom',
      injectAgentsMd: !!($('#saAgentsMd') || {}).checked,
      enabled: formEnabled,
    };
    const btn = $('#btnSaSave');
    if (btn) { btn.disabled = true; btn.dataset.label = btn.textContent; btn.textContent = 'Kaydediliyor…'; }
    const r = await adminCall(editing ? 'update' : 'create', payload);
    if (btn) { btn.disabled = false; btn.textContent = btn.dataset.label || 'Kaydet'; }
    if (!r || r.ok === false) {
      setError((r && r.error) || 'kaydedilemedi');
      return;
    }
    // Kayıt hangi kapsama yazıldıysa liste o sekmeye geçer: aksi hâlde yeni
    // oluşturulan çalışma alanı ajanı "Kullanıcı" sekmesinde görünmez olurdu.
    if (formScope !== scope) {
      scope = formScope;
      syncScopeTabs();
    }
    toast(editing ? 'Alt ajan güncellendi' : 'Alt ajan oluşturuldu');
    closeForm();
  }

  async function removeAgent(agent) {
    if (!agent) return;
    if (!window.confirm(`«${agent.name}» alt ajanını silmek istediğinize emin misiniz? Bu işlem geri alınamaz.`)) return;
    const r = await adminCall('remove', { scope: agent.scope, id: agent.id });
    if (!r || r.ok === false) { setError((r && r.error) || 'silinemedi'); return; }
    toast('Alt ajan silindi');
    if (editing && editing.id === agent.id) closeForm();
    else load({ quiet: true });
  }

  // ── olaylar ────────────────────────────────────────────────────────────

  function agentById(id) {
    return agents.find((a) => String(a.id) === String(id)) || null;
  }

  function wire() {
    document.addEventListener('click', (ev) => {
      const t = ev.target;
      if (!t || !t.closest) return;
      const scopeBtn = t.closest('[data-sa-scope]');
      if (scopeBtn) {
        scope = scopeBtn.dataset.saScope === 'workspace' ? 'workspace' : 'user';
        syncScopeTabs();
        setError('');
        agents = [];
        load();
        return;
      }
      const formScopeBtn = t.closest('[data-sa-fscope]');
      if (formScopeBtn && !formScopeBtn.disabled) {
        formScope = formScopeBtn.dataset.saFscope === 'workspace' ? 'workspace' : 'user';
        for (const b of document.querySelectorAll('#saFormScopes [data-sa-fscope]')) {
          const on = b.dataset.saFscope === formScope;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        }
        return;
      }
      if (t.closest('#btnSaRefresh')) { load(); return; }
      if (t.closest('#btnSaNew')) { openForm(null); return; }
      if (t.closest('#btnSaBack') || t.closest('#btnSaCancel')) { closeForm(); return; }
      if (t.closest('#btnSaDelete')) { removeAgent(editing); return; }
      const colorBtn = t.closest('[data-sa-color]');
      if (colorBtn) { formColor = colorBtn.dataset.saColor; renderColors(); return; }
      const del = t.closest('[data-sa-del]');
      if (del) {
        const row = del.closest('.sa-row');
        removeAgent(row ? agentById(row.dataset.saId) : null);
        return;
      }
      const row = t.closest('.sa-row');
      if (row && !t.closest('select') && !t.closest('.sw') && !t.closest('button')) {
        const a = agentById(row.dataset.saId);
        if (a && a.editable) openForm(a);
      }
    });

    document.addEventListener('keydown', (ev) => {
      const row = ev.target && ev.target.closest ? ev.target.closest('.sa-row[role="button"]') : null;
      if (row && (ev.key === 'Enter' || ev.key === ' ')) {
        ev.preventDefault();
        const a = agentById(row.dataset.saId);
        if (a && a.editable) openForm(a);
      }
    });

    document.addEventListener('change', async (ev) => {
      const t = ev.target;
      if (!t) return;
      if (t.id === 'saAgentsMd') return;
      const mode = t.closest && t.closest('input[name="saToolsMode"]');
      if (mode) {
        formToolsMode = mode.value;
        renderTools();
        return;
      }
      const tool = t.dataset && t.dataset.saTool;
      if (tool) {
        if (t.checked) formTools.add(tool); else formTools.delete(tool);
        return;
      }
      const toggle = t.dataset && t.dataset.saToggle !== undefined;
      if (toggle) {
        const row = t.closest('.sa-row');
        const a = row ? agentById(row.dataset.saId) : null;
        if (!a) return;
        t.disabled = true;
        const r = await adminCall('setEnabled', { scope: a.scope, id: a.id, enabled: t.checked });
        t.disabled = false;
        if (!r || r.ok === false) {
          t.checked = a.enabled !== false;
          setError((r && r.error) || 'aç/kapat uygulanamadı');
          return;
        }
        a.enabled = t.checked;
        render();
        return;
      }
      const modelSel = t.dataset && t.dataset.saModel !== undefined;
      if (modelSel) {
        const row = t.closest('.sa-row');
        const a = row ? agentById(row.dataset.saId) : null;
        if (!a) return;
        t.disabled = true;
        const r = await adminCall('setModel', { scope: a.scope, id: a.id, model: t.value });
        t.disabled = false;
        if (!r || r.ok === false) {
          setError((r && r.error) || 'model kaydedilemedi');
          t.value = a.model || '';
          return;
        }
        a.model = t.value;
        toast(t.value ? 'Alt ajan modeli güncellendi' : 'Alt ajan modeli devraldı');
        render();
      }
    });

    document.addEventListener('input', (ev) => {
      if (ev.target && ev.target.id === 'saSearch') render();
    });

    const form = $('#saForm');
    if (form) form.addEventListener('submit', saveForm);

    const panel = document.querySelector('section.set-panel[data-spanel="altajanlar"]');
    if (panel && typeof MutationObserver === 'function') {
      new MutationObserver(() => {
        if (!panel.hidden) {
          // Ayarlar her açılışta listeyi tazeler; form açıksa kapatılır.
          if (!$('#saForm').hidden) closeForm();
          else load({ quiet: true });
        }
      }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    }
  }

  function init(host) {
    HOST = host || null;
    wire();
  }

  window.RemonaSubagentsAdmin = { init, refresh: () => load() };
})();
