// reMona — i18n motoru (çok dilli arayüz).
//
// TASARIM: kaynak dil TÜRKÇE'dir ve sözlük ANAHTARI kaynak metnin kendisidir.
// Koddaki dizeler (index.html metinleri, app.js şablonları) olduğu gibi kalır;
// çeviri ÇALIŞMA ANINDA uygulanır. Gerekçe: arayüz ~1000 metin içeriyor ve her
// çağrı yerini `t('anahtar')` ile sarmalamak hem dev bir diff hem de sürekli
// bakım borcu olurdu. Kaynak-anahtarlı sözlükle yeni bir dil eklemek TEK dosya
// eklemektir (shared/locales/<kod>.js), koda dokunmadan.
//
// GERİ ZİNCİRİ: seçili dil → İngilizce → kaynak (Türkçe). Yani kısmi çevrilmiş
// bir dil bile kullanılabilir: çevrilmemiş satır İngilizce görünür, o da yoksa
// Türkçe kalır. Hiçbir zaman boş/anahtar görünmez.
//
// KULLANIM (renderer): <script src="../shared/i18n.js"> ardından locale
// dosyaları; motor DOMContentLoaded'da kendini başlatır (dili uygular, DOM'u
// çevirir, MutationObserver ile sonradan çizilen her düğümü de çevirir).
//
// KULLANIM (ana süreç): require('../shared/i18n') → menu/ileti metinleri için
// t(); dil değişince installPlatformMenu() yeniden kurulur.
'use strict';

(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else {
    root.RemonaI18N = api;
    api.autoStart();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  // ── Dil kaydı ────────────────────────────────────────────────────────────
  // Sıra seçicideki sıradır. `source: true` = çeviri gerektirmez (kaynak dil).
  // `dir` yalnız belgede `lang` özniteliği için kullanılır; YERLEŞİM ÇEVRİLMEZ
  // (başlık çubuğu, SVG simgeler ve sürükleme bölgeleri LTR varsayar).
  const LANGS = [
    { code: 'en', name: 'English', native: 'English' },
    { code: 'tr', name: 'Turkish', native: 'Türkçe', source: true },
    { code: 'de', name: 'German', native: 'Deutsch' },
    { code: 'fr', name: 'French', native: 'Français' },
    { code: 'es', name: 'Spanish', native: 'Español' },
    { code: 'it', name: 'Italian', native: 'Italiano' },
    { code: 'pt-BR', name: 'Portuguese (Brazil)', native: 'Português (Brasil)' },
    { code: 'ru', name: 'Russian', native: 'Русский' },
    { code: 'ar', name: 'Arabic', native: 'العربية' },
    { code: 'hi', name: 'Hindi', native: 'हिन्दी' },
    { code: 'zh-CN', name: 'Chinese (Simplified)', native: '简体中文' },
    { code: 'ja', name: 'Japanese', native: '日本語' },
    { code: 'ko', name: 'Korean', native: '한국어' },
    { code: 'id', name: 'Indonesian', native: 'Bahasa Indonesia' },
  ];
  const DEFAULT_LANG = 'en';
  const LS_KEY = 'remona.uiLang';

  // Sağdan sola yazılan diller. Arayüz İngilizce merkezli kurulduğu için bu
  // dillerde belgenin yönü çevrilmeli; yoksa Arapça metin sola yaslanır ve
  // sayı/parantez sırası ters görünür.
  const RTL_LANGS = ['ar', 'he', 'fa', 'ur'];

  // Sözlük deposu: locale dosyaları `I18N_DICTS[code]` altına yazar.
  // Ana süreçte `root` global'dir; require edilen sözlükler aynı nesneyi kullanır.
  const DICTS = root.I18N_DICTS || (root.I18N_DICTS = {});

  // ── Dışa aktarılan ek sözlükler (ana süreç) ──────────────────────────────
  // UMD sözlük dosyaları tarayıcıda global'e, Node'da module.exports'a yazar.
  // Ana süreçte tek bir dil yüklendiği için burada birleştirme yeterlidir.
  function merge(code, dict) {
    if (!code || !dict || typeof dict !== 'object') return;
    const cur = DICTS[code] || (DICTS[code] = {});
    const pats = Array.isArray(cur['@patterns']) ? cur['@patterns'].slice() : [];
    Object.assign(cur, dict);
    if (!Array.isArray(dict['@patterns'])) return;
    // Aynı dil birden çok dosyaya bölünebilir (en.js + en--dynamic.js). Düz
    // Object.assign son gelenin '@patterns' listesini bırakır ve öncekini
    // SESSİZCE siler — hangi kümenin kaybolduğu yükleme sırasına bağlı kalır.
    // Desenler sırayla denendiği için listeler birleştirilir; aynı kaynak
    // deseni iki kez yazılmaz.
    const seen = new Set(pats.map((p) => String(p && p[0])));
    for (const p of dict['@patterns']) {
      if (!Array.isArray(p) || p.length !== 2) continue;
      const k = String(p[0]);
      if (seen.has(k)) continue;
      seen.add(k);
      pats.push(p);
    }
    cur['@patterns'] = pats;
  }

  let LANG = DEFAULT_LANG;
  const listeners = [];

  const normLang = (code) => {
    const raw = String(code || '').trim();
    if (!raw) return '';
    const hit = LANGS.find((l) => l.code.toLowerCase() === raw.toLowerCase());
    if (hit) return hit.code;
    // Bölge eki: "pt" → "pt-BR", "zh" → "zh-CN", "en-US" → "en"
    const base = raw.split(/[-_]/)[0].toLowerCase();
    const byBase = LANGS.find((l) => l.code.toLowerCase() === base)
      || LANGS.find((l) => l.code.toLowerCase().startsWith(base + '-'));
    return byBase ? byBase.code : '';
  };

  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  function lookup(code, text) {
    const d = DICTS[code];
    if (!d || !hasOwn(d, text)) return undefined;
    const v = d[text];
    return typeof v === 'string' ? v : undefined;
  }

  // Desen çevirisi: değişken taşıyan bileşik metinler ("paket bitişi: 12.03")
  // tam eşleşmeyle yakalanamaz. Sözlükte '@patterns' anahtarı
  // [kaynakRegex, hedef] çiftleri tutar; ilk eşleşen uygulanır.
  const patternCache = new Map();
  function patternsFor(code) {
    if (patternCache.has(code)) return patternCache.get(code);
    const d = DICTS[code];
    const list = [];
    if (d && Array.isArray(d['@patterns'])) {
      for (const pair of d['@patterns']) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        try { list.push([new RegExp(pair[0]), String(pair[1])]); } catch { /* bozuk desen atlanır */ }
      }
    }
    patternCache.set(code, list);
    return list;
  }

  function applyPatterns(code, text) {
    for (const [re, to] of patternsFor(code)) {
      if (re.test(text)) return text.replace(re, to);
    }
    return null;
  }

  // translateCore — tam eşleşme → desen. Sonuç null ise "çeviri yok".
  function translateCore(text, code) {
    const hit = lookup(code, text);
    if (hit !== undefined && hit !== text) return hit;
    const pat = applyPatterns(code, text);
    if (pat !== null && pat !== text) return pat;
    return null;
  }

  // translateChain — seçili dil → İngilizce. Kaynak dilde (tr) çeviri YOKTUR.
  function translateChain(text, code) {
    const lang = code || LANG;
    if (!text) return null;
    if (lang === 'tr') return null;
    const own = translateCore(text, lang);
    if (own !== null) return own;
    if (lang !== 'en') {
      const en = translateCore(text, 'en');
      if (en !== null) return en;
    }
    return null;
  }

  const VAR_RE = /\{(\d+)\}|%(\d+)\$s|%s/g;
  function interp(str, vars) {
    if (!vars) return str;
    if (Array.isArray(vars)) {
      return String(str).replace(VAR_RE, (m, a, b) => {
        const i = a !== undefined ? Number(a) : Number(b);
        return vars[i] === undefined ? m : String(vars[i]);
      });
    }
    if (typeof vars === 'object') {
      return String(str).replace(/\{([a-zA-Z_][\w]*)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
    }
    return String(str);
  }

  // t(text, vars) — programatik çeviri. Sayısal/nesne değişken desteği vardır:
  //   t('{0} sn', [5])            → "5 s"
  //   t('Merhaba {ad}', {ad: 'A'})
  function t(text, vars) {
    const src = text == null ? '' : String(text);
    const out = translateChain(src);
    return interp(out === null ? src : out, vars);
  }

  // has — bu metnin çevirisi var mı (panel/kapı raporu için).
  function has(text, code) {
    return translateChain(String(text || ''), code) !== null;
  }

  function dictOf(code) { return DICTS[code] || {}; }

  function coverage(code) {
    const d = dictOf(code);
    let n = 0;
    for (const k of Object.keys(d)) if (k[0] !== '@') n += 1;
    return n;
  }

  // ── DOM çevirisi ────────────────────────────────────────────────────────
  // ÇEVRİLMEYEN alt ağaçlar: kod/pre, kullanıcı içeriği, terminal çıktısı,
  // düzenlenebilir alanlar. Aksi hâlde sözlükle aynı adı taşıyan bir kod
  // parçası ("Git", "Model") sohbet içeriğinde bozulurdu.
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'PRE', 'CODE', 'KBD', 'SAMP', 'TEXTAREA', 'SVG']);
  const SKIP_SEL = [
    '[contenteditable="true"]', '[contenteditable=""]', '[data-i18n-skip]',
    '.md', '.term-body', '.term-out', '.bw-console', '.bw-net', '.log', '.gl-body',
    // İÇERİK (kullanıcı/ajan metni, araç çıktısı, kod, fark): çevrilmez.
    // Aksi hâlde sözlükle aynı ada sahip bir dizge ("Git", "Model", "Terminal")
    // sohbet içeriğinde bozulurdu. Liste app.js'in içerik kaplarıyla eşlenir.
    '.msg-body', '.msg-diffs', '.msg-diff', '.mdiff-body', '.diff',
    '.tool-body', '.tool-preview', '.tg-body', '.gt-code', '.gt-diff', '.gt-diff-body',
    '.reasoning-body', '.src-text', '.qq-qtext', '.todo-text', '.run-body',
  ];
  const ATTRS = ['title', 'aria-label', 'aria-valuetext', 'placeholder', 'alt', 'data-tip', 'data-confirm', 'data-label'];

  const TEXT_SRC = new WeakMap();   // Text → kaynak metin
  const ATTR_SRC = new WeakMap();   // Element → Map(attr → kaynak)
  const LAST_WRITTEN = new WeakMap();
  // ATTR_LAST — özniteliğe BİZİM yazdığımız son değer. "Düğümde duran değer
  // bizim çevirimiz mi, yoksa app.js'in yeni kaynağı mı?" ayrımı yalnız bu
  // haritayla yapılabilir; onsuz dinamik metinde kaynak bayatlıyordu.
  const ATTR_LAST = new WeakMap();
  let applying = false;
  // forceTranslate — dil DEĞİŞİMİNDE (refresh/translateTree) düğümde duran değer
  // bizim yazdığımız çeviridir; "bizim yazdığımız değer" koruması bu turda
  // atlanır, yoksa düğüm hiç yeniden çevrilmez ve arayüz eski dilde kalır.
  let forceTranslate = false;

  function skipped(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute('data-i18n-skip')) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    for (const sel of SKIP_SEL) {
      try { if (el.matches(sel)) return true; } catch { /* seçici yok */ }
    }
    return false;
  }

  // HTML kaynağı uzun paragraflarda satır sonu + girinti bırakır; sözlük
  // anahtarı ise tek boşlukludur. Arama bu yüzden eşleşmiyordu (ölçüldü):
  // aramadan önce iç boşluklar tek boşluğa indirilir.
  const normWs = (v) => String(v).replace(/\s+/g, " ");
  const WS = /^(\s*)([\s\S]*?)(\s*)$/;
  function translateRaw(raw) {
    const m = WS.exec(raw);
    if (!m) return null;
    const core = m[2];
    if (!core || core.length > 2000) return null;
    if (!/\p{L}/u.test(core)) return null;
    const out = translateChain(normWs(core));
    if (out !== null) return m[1] + out + m[3];
    // BİLEŞİK ETİKET: "ad · durum" kalıbı (rozet, sayaç, kısayol ipucu) runtime'da
    // birleştirilir ve tam hâli sözlükte olmaz. Parçaları ayrı çevirip aynı
    // ayırıcıyla birleştir; hiçbiri çevrilmiyorsa metne DOKUNMA.
    if (core.includes(' \u00b7 ')) {
      const segs = core.split(' \u00b7 ');
      const tr = segs.map((x) => translateChain(normWs(x)));
      if (tr.some((v) => v !== null)) {
        return m[1] + segs.map((x, i) => (tr[i] === null ? x : tr[i])).join(' \u00b7 ') + m[3];
      }
    }
    return null;
  }

  function writeText(node, value) {
    LAST_WRITTEN.set(node, value);
    if (node.nodeValue !== value) node.nodeValue = value;
  }

  function translateTextNode(node) {
    const cur = node.nodeValue;
    if (!cur) return;
    if (!forceTranslate && LAST_WRITTEN.get(node) === cur) return;   // bizim yazdığımız değer
    // Aynı düğümün metni sonradan DEĞİŞEBİLİR (durum satırı "hazır" →
    // "tamamlandı", sayaç, "3 sn"…). Şu anki değer bir sözlük anahtarıysa
    // app.js'in yazdığı YENİ kaynaktır: önbelleği tazele, yoksa eski çeviri
    // yeni metnin üzerine yazılır (ölçülmüş hata: 'tamamlandı' yerine 'ready').
    // "Çevrilebilir mi" kararı translateRaw ile verilir: bileşik etiket
    // ("ad · durum") ve desen metinleri tam anahtar DEĞİLDİR ama çevrilir.
    // Yalnız bizim YAZMADIĞIMIZ değer yeni kaynak sayılır.
    const isOurs = LAST_WRITTEN.get(node) === cur;
    if (!isOurs && translateRaw(cur) !== null) TEXT_SRC.set(node, cur);
    const source = TEXT_SRC.get(node) || cur;
    if (LANG === 'tr') { if (source !== cur) writeText(node, source); return; }
    const out = translateRaw(source);
    if (out === null) { if (source !== cur) writeText(node, source); return; }
    writeText(node, out);
  }

  function translateAttr(el, attr) {
    const cur = el.getAttribute(attr);
    if (cur == null || !cur) return;
    let map = ATTR_SRC.get(el);
    if (!map) { map = new Map(); ATTR_SRC.set(el, map); }
    let last = ATTR_LAST.get(el);
    if (!last) { last = new Map(); ATTR_LAST.set(el, last); }
    // Düğümdeki değer bizim yazdığımız çeviri DEĞİLSE app.js yeni bir kaynak
    // yazmıştır: önbellek tazelenir. Eski koşul ("yeni değer çevrilemiyorsa
    // tazele") tam tersini yapıyordu — çevrilebilir yeni metin ESKİ kaynağın
    // çevirisiyle değiştiriliyordu. Ölçüldü: koşu başlayınca besteci ipucu
    // "A run is in progress…" yerine boşta ipucuna dönüyordu.
    if (last.get(attr) !== cur) map.set(attr, cur);
    const src = map.get(attr);
    const write = (v) => {
      last.set(attr, v);
      if (v !== cur) el.setAttribute(attr, v);
    };
    if (LANG === 'tr') { write(src); return; }
    const out = translateRaw(src);
    write(out === null ? src : out);
  }

  function translateElementAttrs(el) {
    for (const a of ATTRS) if (el.hasAttribute(a)) translateAttr(el, a);
    // <input type="button|submit"> ve <option> değerleri görünür metindir.
    const tag = el.tagName;
    if (tag === 'INPUT') {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'button' || t === 'submit' || t === 'reset') translateAttr(el, 'value');
    }
  }

  function walk(node) {
    if (node.nodeType === 3) { translateTextNode(node); return; }
    if (node.nodeType !== 1) return;
    if (skipped(node)) {
      // İçerik atlanır (kullanıcı/ajan metni, kod) ama placeholder görünür
      // arayüz metnidir: textarea içi korunurken ipucu çevrilmeli. Aksi hâlde
      // İngilizce arayüzde Türkçe ipucu kalıyordu (canlı ölçümle görüldü).
      if (node.tagName === 'TEXTAREA' || node.isContentEditable) translateAttr(node, 'placeholder');
      return;
    }
    translateElementAttrs(node);
    for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
  }

  // translateTree(root) — bir alt ağacı çevirir (dışa açık; yeniden çizimden
  // sonra elle çağırmak için).
  function translateTree(node) {
    if (!node) return;
    applying = true;
    forceTranslate = true;
    try { walk(node); } finally { applying = false; forceTranslate = false; }
  }

  // applyDirection — belgenin yazı yönünü dile göre ayarlar.
  function applyDirection() {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const rtl = RTL_LANGS.includes(LANG);
    const root = document.documentElement;
    root.setAttribute('dir', rtl ? 'rtl' : 'ltr');
    root.setAttribute('data-dir', rtl ? 'rtl' : 'ltr');
  }

  // refresh — dil değişiminde TÜM belgeyi kaynak metinden yeniden çevirir.
  function refresh() {
    if (typeof document === 'undefined' || !document.body) return;
    document.documentElement.lang = LANG;
    document.documentElement.setAttribute('data-lang', LANG);
    applyDirection();
    applying = true;
    forceTranslate = true;
    try {
      // Öznitelik önbelleklerini koruyoruz: kaynak metin zaten orada.
      walk(document.body);
    } finally { applying = false; forceTranslate = false; }
  }

  let observer = null;
  let pending = new Set();
  let scheduled = false;

  function flush() {
    scheduled = false;
    if (applying) return;
    const nodes = pending;
    pending = new Set();
    if (!nodes.size) return;
    applying = true;
    try {
      for (const n of nodes) {
        if (!n.isConnected) continue;
        walk(n);
      }
    } finally { applying = false; }
  }

  function schedule(node) {
    if (applying || !node) return;
    pending.add(node.nodeType === 1 ? node : (node.parentNode || document.body));
    if (scheduled) return;
    scheduled = true;
    // Çeviri, yazının yazıldığı GÖREVİN microtask kuyruğunda bitmeli.
    // requestAnimationFrame bir SONRAKİ kareyi bekler ve Türkçe metin o karede
    // boyanır; koşu sırasında saniyede onlarca güncelleme olduğu için arayüz
    // Türkçe↔çeviri arasında gidip geliyordu (ölçüldü: "Ayarlar" tam bir kare
    // görünüp sonra "Settings" oluyordu).
    const run = typeof queueMicrotask === 'function'
      ? () => queueMicrotask(flush)
      : () => setTimeout(flush, 0);
    run();
  }

  function observe() {
    if (observer || typeof MutationObserver === 'undefined' || !document.body) return;
    observer = new MutationObserver((records) => {
      if (applying) return;
      for (const r of records) {
        if (r.type === 'characterData') {
          if (LAST_WRITTEN.get(r.target) !== r.target.nodeValue) schedule(r.target.parentNode);
        } else if (r.type === 'childList') {
          for (const n of r.addedNodes) schedule(n.nodeType === 1 ? n : n.parentNode);
        } else if (r.type === 'attributes') {
          schedule(r.target);
        }
      }
      // Toplu kaydı kare beklemeden, aynı görevde uygula: ekrana Türkçe
      // boyanmadan çeviri yerleşir.
      flush();
    });
    observer.observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ATTRS.concat(['value', 'lang']),
    });
  }

  // ── Dil seçimi ──────────────────────────────────────────────────────────
  function stored() {
    try { return root.localStorage ? root.localStorage.getItem(LS_KEY) : null; } catch { return null; }
  }

  function remember(code) {
    try { if (root.localStorage) root.localStorage.setItem(LS_KEY, code); } catch { /* kilitli depo */ }
  }

  // initialLang — sıra: açık istek (--remona-lang) → kayıtlı tercih → varsayılan.
  // VARSAYILAN İNGİLİZCE'dir (ürünün ana dili); işletim sistemi diline göre
  // tahmin YAPILMAZ, çünkü kaynak dil Türkçe olduğu için tahmin yanlış tarafa
  // düşürür ve kullanıcı hiç anlamadığı bir arayüzle karşılaşır.
  function initialLang() {
    const hint = root.__remonaLangHint || root.__remonaLang || '';
    const picked = normLang(hint) || normLang(stored()) || DEFAULT_LANG;
    return picked || DEFAULT_LANG;
  }

  function setLang(code, opts) {
    const next = normLang(code) || DEFAULT_LANG;
    const changed = next !== LANG;
    LANG = next;
    if (!opts || opts.persist !== false) remember(LANG);
    if (changed) {
      refresh();
      // Ana süreç menüsü de aynı dili konuşsun (varsa).
      try {
        const api = root.remona;
        if (api && typeof api.setUiLanguage === 'function') api.setUiLanguage(LANG);
      } catch { /* köprü yok */ }
      for (const cb of listeners) { try { cb(LANG); } catch (e) { console.warn('[i18n] dinleyici:', e); } }
    }
    return LANG;
  }

  function onChange(cb) {
    if (typeof cb === 'function') listeners.push(cb);
    return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); };
  }

  let started = false;
  function start() {
    if (started) return LANG;
    started = true;
    LANG = initialLang();
    if (typeof document !== 'undefined') {
      document.documentElement.lang = LANG;
      document.documentElement.setAttribute('data-lang', LANG);
      applyDirection();
      refresh();
      observe();
      // app.js kendi DOM'unu kurarken çizilenler observer'a düşer; yine de
      // açılış perdesi kalkmadan bir kez daha tam tur atılır.
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => refresh(), { once: true });
      } else {
        setTimeout(refresh, 0);
      }
      window.addEventListener('load', () => refresh(), { once: true });
    }
    return LANG;
  }

  function autoStart() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  }

  return {
    LANGS, DEFAULT_LANG, LS_KEY,
    get lang() { return LANG; },
    normLang, setLang, start, onChange,
    t, has, coverage, dictOf, merge, refresh, translateTree, applyDirection, RTL_LANGS,
    initialLang, autoStart,
  };
});
