// reMona — yetenek seçimi (eklenti + beceri) SAF mantık.
//
// Bestecinin "+" paletinde seçilen eklenti/beceri çipleri (`chat.caps`) burada
// tek sözleşmeye bağlanır: normalizasyon, aç/kapat ve modele giden not metni.
// DOM'a DOKUNMAZ; app.js çizimi, tools/cappalette-check.mjs ise davranışı bu
// dosyadan sınar (kopya mantık tutulmaz).
//
// Kayıt biçimi (sohbetle birlikte store.json'a yazılır):
//   { kind: 'plugin' | 'skill', key, name, desc?, icon?, hue?, skills? }
'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RemonaCaps = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MAX = 8;
  const KIND_LABEL = { plugin: 'Eklenti', skill: 'Beceri' };

  function clip(s, max) {
    const t = String(s == null ? '' : s).trim().replace(/\s+/g, ' ');
    return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
  }

  // normalizeOne — ham kaydı güvenli, kararlı bir çipe çevirir. Geçersiz tür
  // ya da boş anahtar null döner: bozuk bir kayıt paleti kirletmez.
  function normalizeOne(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const kind = raw.kind === 'skill' ? 'skill' : raw.kind === 'plugin' ? 'plugin' : '';
    const key = clip(raw.key, 120);
    if (!kind || !key) return null;
    const name = clip(raw.name || key, 80) || key;
    return {
      kind,
      key,
      name,
      ...(raw.desc ? { desc: clip(raw.desc, 400) } : {}),
      ...(raw.icon ? { icon: clip(raw.icon, 32) } : {}),
      ...(Number.isFinite(Number(raw.hue)) ? { hue: Math.max(0, Math.min(359, Math.round(Number(raw.hue)))) } : {}),
      ...(Array.isArray(raw.skills) && raw.skills.length
        ? { skills: raw.skills.map((s) => clip(s, 60)).filter(Boolean).slice(0, 12) }
        : {}),
    };
  }

  function keyOf(cap) {
    return cap ? cap.kind + ':' + cap.key : '';
  }

  // normalize — tekrarları atar (ilk kayıt kazanır), MAX ile sınırlar.
  function normalize(list) {
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(list) ? list : []) {
      const cap = normalizeOne(raw);
      if (!cap) continue;
      const k = keyOf(cap);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(cap);
      if (out.length >= MAX) break;
    }
    return out;
  }

  function has(list, cap) {
    const k = keyOf(normalizeOne(cap));
    return !!k && normalize(list).some((c) => keyOf(c) === k);
  }

  // toggle — çip ekle/çıkar. Aynı yetenek varsa çıkar (added:false), yoksa
  // sona ekler ve MAX aşılırsa en eskiyi düşürür.
  function toggle(list, raw) {
    const cap = normalizeOne(raw);
    if (!cap) return { list: normalize(list), added: false };
    const cur = normalize(list);
    const k = keyOf(cap);
    const idx = cur.findIndex((c) => keyOf(c) === k);
    if (idx >= 0) return { list: cur.filter((c) => keyOf(c) !== k), added: false };
    const next = cur.concat(cap);
    while (next.length > MAX) next.shift();
    return { list: next, added: true };
  }

  // note — her turda görev metninin (agent) ya da sistem notunun (chat) başına
  // giren blok. Modelin hangi paketi önceliklendireceğini söyler; beceri
  // gövdesini BURADA taşımaz (gövde `skill` aracıyla, gerektiğinde yüklenir).
  function note(list) {
    const caps = normalize(list);
    if (!caps.length) return '';
    const lines = caps.map((c) => {
      const label = KIND_LABEL[c.kind] || c.kind;
      const skills = c.skills && c.skills.length
        ? ' Paketin becerileri: ' + c.skills.join(', ') + '.'
        : '';
      const desc = c.desc ? ' — ' + clip(c.desc, 220) : '';
      if (c.kind === 'skill') {
        return '- ' + label + ' «' + c.name + '»' + desc
          + ' Bu talimat paketini kullanmadan önce `skill` aracıyla yükle.';
      }
      return '- ' + label + ' «' + c.name + '»' + desc + skills
        + ' Bu eklentinin becerilerini ve araçlarını yeğle.';
    });
    return 'SEÇİLEN YETENEKLER (kullanıcının bu tur için seçtiği):\n' + lines.join('\n');
  }

  return { MAX, KIND_LABEL, normalize, normalizeOne, keyOf, has, toggle, note, clip };
});
