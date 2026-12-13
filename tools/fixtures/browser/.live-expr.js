(() => {
    
    var ROLE_BY_TAG = {
      a: 'link', button: 'button', select: 'combobox', textarea: 'textbox',
      summary: 'disclosure', option: 'option', optgroup: 'group', label: 'text',
      img: 'img', form: 'form', fieldset: 'group', legend: 'text',
      nav: 'navigation', main: 'main', header: 'banner', footer: 'contentinfo',
      aside: 'complementary', dialog: 'dialog', table: 'table', tr: 'row',
      td: 'cell', th: 'columnheader', ul: 'list', ol: 'list', li: 'listitem',
      p: 'paragraph', h1: 'heading', h2: 'heading', h3: 'heading',
      h4: 'heading', h5: 'heading', h6: 'heading', details: 'group'
    };
    var INPUT_ROLE = {
      checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton',
      submit: 'button', button: 'button', reset: 'button', image: 'button',
      file: 'file-upload', color: 'colorpicker', search: 'searchbox',
      email: 'textbox', tel: 'textbox', url: 'textbox', password: 'textbox',
      text: 'textbox', date: 'date', 'datetime-local': 'date', month: 'date',
      week: 'date', time: 'time'
    };
    // Ağaçta ebeveyn olarak görünmesi gereken yapısal öğeler: bir form alanı
    // kökü olmadan "form > input > button" ilişkisi kurulamaz.
    var CONTAINER_SEL = 'form,fieldset,details,nav,main,header,footer,table,select,ul,ol,[role]';

    function roleFor(tag, type, explicit) {
      if (explicit) return String(explicit).trim().toLowerCase();
      var t = String(tag || '').toLowerCase();
      if (t === 'input') return INPUT_ROLE[String(type || 'text').toLowerCase()] || 'textbox';
      return ROLE_BY_TAG[t] || t;
    }

    function normName(v, max) {
      return String(v == null ? '' : v).replace(/\\s+/g, ' ').trim().slice(0, max || 120);
    }

    function marginOf(rect, vp) {
      var h = (vp && vp.h) || 0;
      if (!rect || (rect.w <= 0 && rect.h <= 0)) return 'viewport';
      if (rect.y + rect.h < 0) return 'above';
      if (rect.y > h) return 'below';
      return 'viewport';
    }

    function stateOf(r) {
      return {
        disabled: !!r.disabled,
        checked: typeof r.checked === 'boolean' ? r.checked : null,
        selected: typeof r.selected === 'boolean' ? r.selected : null,
        expanded: typeof r.expanded === 'boolean' ? r.expanded : null,
        required: !!r.required
      };
    }

    // assignRefs — ref dağıtımı TEK yerde. Bugün sıra sayacı; P4'te kararlı
    // anahtar (backend node id) geldiğinde yalnız burası değişir: aynı anahtar
    // aynı ref'i korur, kaybolan ref yeniden kullanılmaz.
    function assignRefs(nodes, prev) {
      var used = Object.create(null);
      var n = 0;
      for (var i = 0; i < nodes.length; i++) {
        var node = nodes[i];
        var key = node.key || '';
        var ref = (prev && key) ? prev[key] : '';
        if (!ref || used[ref]) {
          do { n++; ref = 'e' + n; } while (used[ref]);
        }
        used[ref] = 1;
        node.ref = ref;
      }
      return nodes;
    }

    function buildTree(raw, opts) {
      var o = opts || {};
      var list = Array.isArray(raw) ? raw : [];
      var nodes = [];
      for (var i = 0; i < list.length; i++) {
        var r = list[i] || {};
        var rect = r.rect || { x: 0, y: 0, w: 0, h: 0 };
        nodes.push({
          ref: '',
          key: r.key || '',
          role: roleFor(r.tag, r.type, r.role),
          tag: String(r.tag || '').toLowerCase(),
          name: normName(r.name != null ? r.name : r.label, 120),
          value: r.value == null ? null : String(r.value).slice(0, 80),
          depth: 0,
          parent: null,
          interactive: !!r.interactive,
          rect: rect,
          state: stateOf(r),
          flags: {
            isNew: false,
            margin: marginOf(rect, o.viewport),
            shadow: r.shadow || null,
            frame: r.frame || null,
            compound: r.compound || null
          },
          options: r.options || null,
          hint: r.hint || '',
          _parentIdx: typeof r.parentIdx === 'number' ? r.parentIdx : -1
        });
      }
      assignRefs(nodes, o.prev || null);
      for (var k = 0; k < nodes.length; k++) {
        var seen = Object.create(null);
        var p = nodes[k]._parentIdx;
        var d = 0;
        while (p >= 0 && p < nodes.length && !seen[p] && d < 64) {
          seen[p] = 1;
          d++;
          p = nodes[p]._parentIdx;
        }
        nodes[k].depth = d;
        var pi = nodes[k]._parentIdx;
        nodes[k].parent = (pi >= 0 && pi < nodes.length) ? nodes[pi].ref : null;
      }
      return nodes;
    }

    function selectorMapOf(nodes) {
      var m = Object.create(null);
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (!n.ref) continue;
        m[n.ref] = { role: n.role, tag: n.tag, path: n.key || '', backendId: 0 };
      }
      return m;
    }

    // treeLines — modele giden HTML benzeri öğe ağacı. Girinti derinliktir;
    // JSON'da 140 nesne yerine satır başına bir öğe (token bütçesi, P5'in tabanı).
    function treeLines(nodes, opts) {
      var list = Array.isArray(nodes) ? nodes : [];
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var n = list[i];
        var indent = new Array(Math.min(n.depth, 12) + 1).join('  ');
        var parts = ['id=' + n.ref];
        // input'ta ROL yerine TİP yazılır: 'type=email' hem daha kısa hem
        // modelin doldurmak için gerçekten ihtiyaç duyduğu bilgi (plan §4).
        if (n.tag === 'input' && n.type) parts.push('type=' + n.type);
        else if (n.role && n.role !== n.tag) parts.push('role=' + n.role);
        if (n.state.required) parts.push('required');
        if (n.state.disabled) parts.push('disabled');
        if (n.state.checked === true) parts.push('checked');
        if (n.state.selected === true) parts.push('selected');
        if (n.state.expanded !== null) parts.push('expanded=' + n.state.expanded);
        if (n.flags.shadow) parts.push('shadow=' + n.flags.shadow);
        if (n.flags.frame) parts.push('frame="' + n.flags.frame + '"');
        if (n.flags.margin !== 'viewport') parts.push('margin=' + n.flags.margin);
        var head = '<' + n.tag + ' ' + parts.join(' ') + '>';
        if (n.name) head += ' "' + n.name + '"';
        else if (n.value) head += ' "' + n.value + '"';
        out.push(indent + (n.flags.isNew ? '* ' : '') + head);
      }
      return out.join('\\n');
    }
    const MAX = 140;
    const MAX_CONTAINERS = 60;

    // CSS olarak gizli mi? Ekran dışı olmak gizli DEĞİLDİR: ekran dışı öğe
    // ağaca 'margin' bayrağıyla girer (kaydırınca erişilebilir).
    const styleVisible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
    };

    // Erişilebilir ad: aria-labelledby → aria-label → <label> → alt/title →
    // placeholder → görünür metin → değer.
    const accName = (el) => {
      const lb = el.getAttribute('aria-labelledby');
      if (lb) {
        const s = normName(lb.split(/\\s+/).map((id) => {
          const t = document.getElementById(id);
          return t ? (t.textContent || '') : '';
        }).join(' '));
        if (s) return s;
      }
      const al = normName(el.getAttribute('aria-label'));
      if (al) return al;
      if (el.labels && el.labels.length) {
        const s = normName(Array.from(el.labels).map((l) => l.textContent || '').join(' '));
        if (s) return s;
      }
      const at = normName(el.getAttribute('alt') || el.getAttribute('title'));
      if (at) return at;
      const ph = normName(el.getAttribute('placeholder'));
      if (ph) return ph;
      const it = normName(el.innerText || '');
      if (it) return it;
      return normName(el.value || '');
    };

    const bool = (el, attr) => {
      const v = el.getAttribute(attr);
      if (v === null) return false;
      return v !== 'false';
    };

    document.querySelectorAll('[data-remona-ref]').forEach((e) => e.removeAttribute('data-remona-ref'));

    const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=menuitem],[role=switch],[role=option],[role=combobox],[role=searchbox],[role=textbox],[contenteditable=true],[tabindex]:not([tabindex="-1"])';

    // ── Kökler: belge + AÇIK gölge kökleri + erişilebilir çerçeveler ───────
    // document.querySelectorAll gölge kökün ve çerçevenin İÇİNİ görmez.
    // Onları taramazsak ajan "form yok" sanır — oysa form gölge kökün içinde
    // olabilir. KAPALI gölge kökü API'da yoktur (host.shadowRoot null döner):
    // görüyormuş gibi yapmak yalan olurdu, o yüzden ondan söz edilmez.
    const MAX_ROOTS = 32;
    const MAX_FRAME_DEPTH = 2;
    const roots = [{ root: document, shadow: null, frame: null, depth: 0 }];
    const seenRoots = new Set([document]);
    const unreadable = [];
    const frameLabel = (fr) => String(
      fr.getAttribute('title') || fr.getAttribute('name') || fr.id ||
      fr.getAttribute('src') || 'çerçeve'
    ).slice(0, 60);
    for (let i = 0; i < roots.length && roots.length < MAX_ROOTS; i++) {
      const cur = roots[i];
      let all = [];
      try { all = Array.from(cur.root.querySelectorAll('*')); } catch (e) { all = []; }
      for (const el of all) {
        if (roots.length >= MAX_ROOTS) break;
        if (el.shadowRoot && !seenRoots.has(el.shadowRoot)) {
          seenRoots.add(el.shadowRoot);
          roots.push({ root: el.shadowRoot, shadow: 'open', frame: cur.frame, depth: cur.depth });
        }
        const tn = el.tagName;
        if (tn === 'IFRAME' || tn === 'FRAME') {
          if (cur.depth >= MAX_FRAME_DEPTH) {
            unreadable.push({ frame: frameLabel(el), reason: 'iç içe çerçeve sınırı' });
            continue;
          }
          let fdoc = null;
          try { fdoc = el.contentDocument; } catch (e) { fdoc = null; }
          if (!fdoc || !fdoc.documentElement) {
            unreadable.push({ frame: frameLabel(el), reason: 'cross-origin' });
            continue;
          }
          if (!seenRoots.has(fdoc)) {
            seenRoots.add(fdoc);
            roots.push({ root: fdoc, shadow: cur.shadow, frame: frameLabel(el), depth: cur.depth + 1 });
          }
        }
      }
    }

    // Kök içi sıra: ebeveyn/çocuk sırası ve belge sırası için. Farklı köklerin
    // öğeleri compareDocumentPosition ile KARŞILAŞTIRILAMAZ (yanlış/istisna),
    // o yüzden sıra (kök, kök içi konum) çiftinden türetilir.
    const rootIdx = new Map();
    const posOf = new Map();
    roots.forEach((cur, ri) => {
      rootIdx.set(cur.root, ri);
      let all = [];
      try { all = Array.from(cur.root.querySelectorAll('*')); } catch (e) { all = []; }
      all.forEach((el, pi) => { if (!posOf.has(el)) posOf.set(el, pi); });
    });
    const seqOf = (el) => {
      let node = el;
      let guard = 0;
      while (node && guard++ < 32) {
        const rt = node.getRootNode ? node.getRootNode() : null;
        const isRoot = rt === document || (rt && rt.host);
        if (isRoot || rootIdx.has(rt)) {
          const ri = rootIdx.has(rt) ? rootIdx.get(rt) : 0;
          const pi = posOf.has(node) ? posOf.get(node) : -1;
          return ri * 1e6 + (pi < 0 ? 999999 : pi);
        }
        node = node.parentNode;
      }
      return 1e9;
    };

    // Etkileşimli adaylar (kök sırası → belge sırası), CSS-görünür, tavan MAX.
    const keep = new Map();
    let interactive = 0;
    const ordered = [];
    for (const cur of roots) {
      if (interactive >= MAX) break;
      let els = [];
      try { els = Array.from(cur.root.querySelectorAll(SEL)); } catch (e) { els = []; }
      for (const el of els) {
        if (interactive >= MAX) break;
        if (keep.has(el)) continue;
        if (!styleVisible(el)) continue;
        keep.set(el, cur);
        ordered.push(el);
        interactive++;
      }
    }

    // Konteynerler: adayların ataları, ağacın ebeveyn zinciri için. Gölge/çerçeve
    // sınırında parentElement DURUR; sınırı geçmek için host'a / çerçeve
    // öğesine atlanır — yoksa gölge içindeki alan köksüz kalırdı.
    const CONT_SEL = CONTAINER_SEL;
    const hopUp = (node) => {
      if (!node) return null;
      if (node.parentElement) return node.parentElement;
      const rt = node.getRootNode ? node.getRootNode() : null;
      if (rt && rt.host) return rt.host;
      if (rt && rt.defaultView && rt.defaultView.frameElement) return rt.defaultView.frameElement;
      return null;
    };
    const containers = new Set();
    for (const el of Array.from(keep.keys())) {
      let p = hopUp(el);
      let guard = 0;
      while (p && guard++ < 40) {
        if (p.nodeType === 1 && p.matches(CONT_SEL)) containers.add(p);
        p = hopUp(p);
      }
    }
    for (const c of containers) if (!keep.has(c)) ordered.push(c);
    ordered.sort((a, b) => seqOf(a) - seqOf(b));
    const capped = ordered.slice(0, MAX + MAX_CONTAINERS);

    const idx = new Map();
    capped.forEach((el, i) => idx.set(el, i));

    // En yakın DAHİL edilmiş atasal dizin (-1 = kök). Gölge/çerçeve sınırı
    // parentElement'te bittiği için hopUp ile host'a geçilir: gölge içindeki
    // alan host'a bağlanmazsa ağaçta köksüz kalırdı.
    const parentIndexOf = (el) => {
      let p = hopUp(el);
      let guard = 0;
      while (p && guard++ < 40) {
        if (idx.has(p)) return idx.get(p);
        p = hopUp(p);
      }
      return -1;
    };

    const raw = capped.map((el) => {
      const rb = el.getBoundingClientRect();
      const type = el.type || '';
      const meta = keep.get(el) || null;
      const o = {
        tag: el.tagName.toLowerCase(),
        interactive: keep.has(el),
        parentIdx: parentIndexOf(el),
      };
      // Gölge/çerçeve kökeni: ajan "bu alan gölge kökün içinde" ya da "şu
      // çerçevede" bilmeli — yoksa aynı sayfada iki benzer alan karışır.
      if (meta && meta.shadow) o.shadow = meta.shadow;
      if (meta && meta.frame) o.frame = meta.frame;
      if (el.getAttribute('role')) o.role = el.getAttribute('role');
      if (type) o.type = type;
      o.name = accName(el);
      // Konum (CSS piksel, görünür alana göre): ref'li ekran görüntüsünde
      // kutuları çizmek ve modele "e7 şu noktada" diyebilmek için.
      o.rect = { x: Math.round(rb.left), y: Math.round(rb.top), w: Math.round(rb.width), h: Math.round(rb.height) };
      if (el.disabled || bool(el, 'aria-disabled')) o.disabled = true;
      if (typeof el.checked === 'boolean') o.checked = el.checked;
      else if (el.hasAttribute('aria-checked')) o.checked = el.getAttribute('aria-checked') === 'true';
      if (el.hasAttribute('aria-selected')) o.selected = el.getAttribute('aria-selected') === 'true';
      if (el.hasAttribute('aria-expanded')) o.expanded = el.getAttribute('aria-expanded') === 'true';
      if (el.required || bool(el, 'aria-required')) o.required = true;
      if (el.value && typeof el.value === 'string') o.value = el.value;
      return o;
    });

    const nodes = buildTree(raw, { viewport: { w: innerWidth, h: innerHeight } });

    // Ref niteliği yalnız ETKİLEŞİMLİ düğümlere yazılır: konteynerler
    // tıklanmaz, nitelik yazmak sayfayı gereksiz değiştirir.
    nodes.forEach((n, i) => {
      if (n.interactive && capped[i]) capped[i].setAttribute('data-remona-ref', n.ref);
    });

    // Geriye dönük uyum: 'elements' düz listesi AYNEN korunur (panel,
    // snapshotYaml, contextForChat ve dış köprü buna bağlı). Yalnız görünür
    // alandakiler — kaydırma gerektirenler ağaçta 'margin' ile duruyor.
    const elements = [];
    nodes.forEach((n, i) => {
      if (!n.interactive) return;
      if (n.flags.margin !== 'viewport') return;
      if (elements.length >= MAX) return;
      const el = capped[i];
      const o = { ref: n.ref, tag: n.tag, label: n.name };
      o.rect = n.rect;
      if (el.type) o.type = el.type;
      if (el.name) o.name = el.name;
      if (el.id) o.id = el.id;
      if (n.state.disabled) o.disabled = true;
      if (typeof n.state.checked === 'boolean') o.checked = n.state.checked;
      const href = el.getAttribute('href');
      if (href) o.href = href.slice(0, 120);
      elements.push(o);
    });

    return {
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      viewport: { w: innerWidth, h: innerHeight, scrollY: Math.round(scrollY), docH: Math.round(document.documentElement.scrollHeight) },
      mode: 'tree',
      // Kaç kök tarandı (belge + açık gölge kökleri + erişilebilir çerçeveler).
      // Ölçüm kapıları bunu okuyor: 1 ise gölge/çerçeve taraması hiç olmamıştır.
      roots: roots.length,
      // Okunamayan çerçeveler. Boş bırakmak "sayfa boş" gibi okunurdu; ajan
      // göremediği içeriği yok sayıp yanlış sonuca varır. Liste boşsa gerçekten
      // okunamayan çerçeve yoktur.
      unreadable,
      elements,
      nodes,
      tree: treeLines(nodes),
      selectorMap: selectorMapOf(nodes),
      text: String((document.body && document.body.innerText) || '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 6000),
    };
  })()