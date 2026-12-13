// D2 — Görüntü köprüsü ayar paneli (Ayarlar → Görüntü köprüsü).
//
// Neden ayrı dosya: panel teli `app.js`'in sekme dağıtıcısına tek satırla
// bağlanır (`fillVisionPanel`); böylece ayar işi ajan çekirdeğinden ve UI
// düzen kodundan ayrı kalır. Kalıcılık ana süreçtedir (`vision:info` /
// `vision:set` → store.json `config.visionBridge`); burada yalnız yüzey var.
//
// Sözleşme:
//   · okuma: window.remona.visionBridgeInfo() → {ok, enabled, provider, model, maxImages}
//   · yazma: window.remona.visionBridgeSet({enabled, provider, model, maxImages})
//   · varsayılan KAPALI; açmak için sağlayıcı+model ZORUNLU (gizlilik kapısı).
(function () {
  'use strict';

  const byId = (id) => document.getElementById(id);

  function setStatus(text) {
    const el = byId('visionStatus');
    if (el) el.textContent = text || '';
    const hint = byId('visionProviderHint');
    if (hint && !text) hint.textContent = '';
  }

  function readForm() {
    const enabled = byId('inVisionEnabled') ? byId('inVisionEnabled').checked === true : false;
    const provider = String((byId('inVisionProvider') && byId('inVisionProvider').value) || '').trim();
    const model = String((byId('inVisionModel') && byId('inVisionModel').value) || '').trim();
    const raw = Number((byId('inVisionMax') && byId('inVisionMax').value) || 4);
    const maxImages = Math.min(8, Math.max(1, Math.floor(raw) || 4));
    return { enabled, provider, model, maxImages };
  }

  // paneli doldur — sekme açıldığında app.js çağırır
  async function fillVisionPanel() {
    if (!window.remona || typeof window.remona.visionBridgeInfo !== 'function') {
      setStatus('köprü API yüzeyi yok');
      return;
    }
    try {
      const r = await window.remona.visionBridgeInfo();
      const info = r && r.info ? r.info : r;
      if (!info || info.ok === false) {
        setStatus('ayar okunamadı' + (info && info.error ? ': ' + info.error : ''));
        return;
      }
      if (byId('inVisionEnabled')) byId('inVisionEnabled').checked = info.enabled === true;
      if (byId('inVisionProvider')) byId('inVisionProvider').value = info.provider || '';
      if (byId('inVisionModel')) byId('inVisionModel').value = info.model || '';
      if (byId('inVisionMax')) byId('inVisionMax').value = String(info.maxImages || 4);
      setStatus(info.enabled ? 'açık' : 'kapalı (varsayılan)');
    } catch (e) {
      setStatus('okuma hatası: ' + String((e && e.message) || e));
    }
  }

  // kaydet — gizlilik kapısı: açıkken sağlayıcı+model zorunlu
  async function saveVisionFromPanel() {
    if (!window.remona || typeof window.remona.visionBridgeSet !== 'function') return null;
    const form = readForm();
    if (form.enabled && (!form.provider || !form.model)) {
      setStatus('açmak için sağlayıcı ve model gerekli');
      return null;
    }
    try {
      const r = await window.remona.visionBridgeSet(form);
      const info = r && r.info ? r.info : r;
      if (!r || r.ok === false || (info && info.ok === false)) {
        setStatus('kaydedilemedi' + ((r && r.error) || (info && info.error) ? ': ' + ((r && r.error) || (info && info.error)) : ''));
        return null;
      }
      if (info) {
        if (byId('inVisionEnabled')) byId('inVisionEnabled').checked = info.enabled === true;
        if (byId('inVisionProvider')) byId('inVisionProvider').value = info.provider || '';
        if (byId('inVisionModel')) byId('inVisionModel').value = info.model || '';
        if (byId('inVisionMax')) byId('inVisionMax').value = String(info.maxImages || 4);
      }
      setStatus('kaydedildi — ' + (form.enabled ? 'açık' : 'kapalı'));
      return info || null;
    } catch (e) {
      setStatus('kaydetme hatası: ' + String((e && e.message) || e));
      return null;
    }
  }

  window.fillVisionPanel = fillVisionPanel;
  window.saveVisionFromPanel = saveVisionFromPanel;

  document.addEventListener('DOMContentLoaded', () => {
    const btn = byId('btnVisionSave');
    if (btn) btn.addEventListener('click', () => { saveVisionFromPanel(); });
  });
})();
