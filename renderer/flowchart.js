// reMona — Akış şeması (flowchart) motoru.
//
// Amaç: mermaid `flowchart` / `graph` kaynağını GERÇEK bir SVG'ye çevirmek.
// İki tüketici bu dosyayı olduğu gibi kullanır:
//   • renderer/markdown.js — sohbette ```mermaid``` bloğunu diyagram kartı yapar
//   • providers/agent.js   — `diagram` aracı .svg dosyasını diske yazar
// Bu yüzden modül ne DOM'a ne Node'a bağlıdır: yalnız string üretir ve yan
// etkisi yoktur — aynı kaynak her koşuda BYTE BYTE aynı SVG'yi verir (kapı
// check:flowchart bunu sınar).
//
// Yerleşim tek bir eksen çiftinde hesaplanır, sonra döndürülür:
//   b = kardeş ekseni (TD'de x), a = ilerleme ekseni (TD'de y, aşağı doğru).
// TD/LR/BT/RL yalnız bu iki eksenin eşlenmesidir; böylece kenar yönlendirme
// kodu dört yön için de tek yol olur.
'use strict';

(function (root, factory) {
  const api = factory();
  if (root) root.RemonaFlowchart = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null, function () {

  const VERSION = 1;

  // ── Ölçüler ──────────────────────────────────────────────────────────────
  // Tek kaynak: hem düğüm boyutu hem satır aralığı buradan türer. Kapı
  // (tools/flowchart-check.mjs) çakışma denetimini bu değerlere göre yapar.
  const C = {
    font: 13,
    lineH: 17,
    padX: 15,
    padY: 9,
    minW: 118,
    minH: 36,
    maxLabelW: 236,
    rankGap: 48,
    siblingGap: 28,
    laneGap: 72,
    subPadX: 22,
    subHead: 30,
    subPadBottom: 22,
    subMinW: 200,
    edgeFont: 11,
    edgeLabelH: 17,
    stub: 14,
    loopMargin: 26,
    slotStep: 14,
    channelGap: 30,
    margin: 40,
  };

  // ── Metin ölçümü ─────────────────────────────────────────────────────────
  // Tuval/DOM yok: Inter için yaklaşık genişlik tablosu. Amaç tipografi
  // doğruluğu değil, ÇAKIŞMAYACAK kadar doğru kutu genişliği.
  const WIDE_RE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;
  const NARROW_RE = /[ijltfrI.,:;!'`|]/;

  function charWidth(ch, size, bold) {
    let em;
    if (WIDE_RE.test(ch)) em = 1.0;
    else if (ch === ' ') em = 0.27;
    else if (ch === 'm' || ch === 'w' || ch === 'M' || ch === 'W') em = 0.86;
    else if (NARROW_RE.test(ch)) em = 0.32;
    else if (ch >= 'A' && ch <= 'Z') em = 0.64;
    else if (ch >= '0' && ch <= '9') em = 0.57;
    else if (/[\[\](){}]/.test(ch)) em = 0.36;
    else em = 0.56;
    if (bold) em *= 1.045;
    return em * size;
  }

  function textWidth(str, size, bold) {
    let w = 0;
    for (const ch of String(str == null ? '' : str)) w += charWidth(ch, size, bold);
    return w;
  }

  // Etiketi ölçüye göre sarar: elle konan satır sonları (`, <br>) korunur,
  // uzun satırlar kelime sınırında bölünür. Tek kelime sığmıyorsa taşar —
  // kelimeyi ortadan kesmek okunurluğu bozar.
  function wrapLabel(text, maxW, size, bold) {
    const out = [];
    for (const seg of String(text == null ? '' : text).split('\n')) {
      const words = seg.split(/\s+/).filter(Boolean);
      if (!words.length) { out.push(''); continue; }
      let line = '';
      for (const w of words) {
        const cand = line ? line + ' ' + w : w;
        if (line && textWidth(cand, size, bold) > maxW) { out.push(line); line = w; }
        else line = cand;
      }
      if (line) out.push(line);
    }
    return out.length ? out : [''];
  }

  function cleanLabel(raw) {
    return String(raw == null ? '' : raw)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/\\n/g, '\n')
      .trim();
  }

  function stripQuotes(s) {
    let v = String(s == null ? '' : s).trim();
    if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v[v.length - 1] === v[0]) v = v.slice(1, -1);
    return v.trim();
  }

  function escapeXml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function num(v) {
    const n = Math.round(v * 100) / 100;
    return String(Object.is(n, -0) ? 0 : n);
  }

  // ── 1. Ayrıştırma ────────────────────────────────────────────────────────

  // Düğüm ifadesi: `id{şekil}`. Sıra ÖNEMLİ — uzun/girişimli biçim önce
  // denenir ( `{{` `{{`'den, `([` `(`'ten ).
  function parseNodeExpr(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    s = s.replace(/:::[A-Za-z0-9_-]+$/, '').trim();
    const idM = s.match(/^([A-Za-z0-9_.-]+)/);
    if (!idM) return null;
    const id = idM[1];
    const rest = s.slice(id.length).trim();
    if (!rest) return { id, label: '', shape: null };
    let m;
    if ((m = rest.match(/^\{\{([\s\S]*)\}\}$/))) return { id, label: stripQuotes(m[1]), shape: 'hexagon' };
    if ((m = rest.match(/^\[\[([\s\S]*)\]\]$/))) return { id, label: stripQuotes(m[1]), shape: 'subroutine' };
    if ((m = rest.match(/^\[\(([\s\S]*)\)\]$/))) return { id, label: stripQuotes(m[1]), shape: 'cylinder' };
    if ((m = rest.match(/^\(\(([\s\S]*)\)\)$/))) return { id, label: stripQuotes(m[1]), shape: 'circle' };
    if ((m = rest.match(/^\(\[([\s\S]*)\]\)$/))) return { id, label: stripQuotes(m[1]), shape: 'stadium' };
    if ((m = rest.match(/^>([\s\S]*)\]$/))) return { id, label: stripQuotes(m[1]), shape: 'asymmetric' };
    if ((m = rest.match(/^\{([\s\S]*)\}$/))) return { id, label: stripQuotes(m[1]), shape: 'diamond' };
    if ((m = rest.match(/^\(([\s\S]*)\)$/))) return { id, label: stripQuotes(m[1]), shape: 'rounded' };
    if ((m = rest.match(/^\[([\s\S]*)\]$/))) return { id, label: stripQuotes(m[1]), shape: 'box' };
    return null;
  }

  // Satırı "kod" ve "korunmuş" parçalara ayırır; yalnız kod parçalarını
  // değiştirir. Tırnak içi ve parantez içi metin KORUNUR: `A["Adım -- 1 --> x"]`
  // etiketi kenar sözdizimi sanılıp bölünmesin diye.
  function mapCode(line, fn) {
    let out = '';
    let buf = '';
    let depth = 0;
    let inQuote = false;
    const flush = () => { if (buf) { out += fn(buf); buf = ''; } };
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const protectedCh = inQuote || depth > 0 || ch === '"' || ch === "'" || ch === '[' || ch === '(' || ch === '{';
      if (protectedCh) {
        flush();
        out += ch;
        if (ch === '"' || ch === "'") inQuote = !inQuote;
        else if (!inQuote && (ch === '[' || ch === '(' || ch === '{')) depth++;
        continue;
      }
      if (ch === ']' || ch === ')' || ch === '}') { flush(); depth = Math.max(0, depth - 1); out += ch; continue; }
      buf += ch;
    }
    flush();
    return out;
  }

  // `-- etiket -->` ve `-. etiket .->` biçimlerini `-->|etiket|`'e indirger:
  // tarayıcı böylece TEK bir kenar sözdizimi görür.
  function normalizeEdgeLabels(line) {
    return mapCode(line, (seg) => seg
      .replace(/--\s+([^|\n][^|\n]*?)\s+-->/g, (mm, lbl) => '-->|' + lbl.trim() + '|')
      .replace(/-\.\s+([^|\n][^|\n]*?)\s+\.->/g, (mm, lbl) => '-.->|' + lbl.trim() + '|'));
  }

  // Kısa içerik imzası (FNV-1a): marker kimlikleri içeriğe göre üretilir —
  // aynı kaynak her koşuda AYNI SVG'yi verir (determinizm), farklı iki diyagram
  // da aynı sayfada birbirinin ok ucunu kullanmaz.
  function hash32(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    return h.toString(36);
  }

  const ARROWS = [
    ['-->', 'solid'],
    ['---', 'open'],
    ['-.->', 'dotted'],
    ['==>', 'thick'],
    ['~~~', 'invisible'],
    ['--x', 'cross'],
    ['--o', 'circle'],
    ['--', 'open'],
  ];
  const ARROW_BY_TOKEN = new Map(ARROWS);

  // Satırı gruplara ve oklara böler. Tırnak içindeki ve parantez içindeki
  // metinde ok/köşeli ayraç ARANMAZ — `A[Adım -- 1]` yanlış bölünmesin diye.
  function lexLine(line) {
    const groups = [];
    const arrows = [];
    let buf = '';
    let depth = 0;
    let inQuote = false;
    const pushGroup = () => { groups.push(buf); buf = ''; };
    let i = 0;
    while (i < line.length) {
      const ch = line[i];
      if (ch === '"' || ch === "'") { inQuote = !inQuote; buf += ch; i++; continue; }
      if (!inQuote) {
        if (ch === '[' || ch === '(' || ch === '{') { depth++; buf += ch; i++; continue; }
        if (ch === ']' || ch === ')' || ch === '}') { depth = Math.max(0, depth - 1); buf += ch; i++; continue; }
        if (depth === 0) {
          // `&` fan-out/fan-in ayırıcısı: aynı segmentte birden çok düğüm.
          if (ch === '&') { buf += '\u0000'; i++; continue; }
          const rest = line.slice(i);
          let hit = null;
          for (const pair of ARROWS) {
            const tok = pair[0];
            if (rest.startsWith(tok)) {
              // `--` tek başına oktur ama `-.->`/`-->` içindeki `-` ile
              // karışmasın: uzun eşleşme tabloda önce gelir.
              if (!hit) hit = pair;
            }
          }
          if (hit) {
            pushGroup();
            i += hit[0].length;
            let label = '';
            const lm = line.slice(i).match(/^\s*\|([^|]*)\|/);
            if (lm) { label = cleanLabel(lm[1]); i += lm[0].length; }
            arrows.push({ type: hit[1], label });
            continue;
          }
        }
      }
      buf += ch;
      i++;
    }
    pushGroup();
    const segs = groups.map((g) => g.split('\u0000').map((x) => x.trim()).filter(Boolean));
    if (!segs.length || !segs[0].length) return null;
    // Boş segment (``A --> ``) zinciri bozar: eksik ucu at.
    const nodes = segs.filter((g) => g.length);
    if (nodes.length !== arrows.length + 1) return null;
    return { nodes, arrows };
  }

  function isFlowchart(code) {
    const first = String(code == null ? '' : code)
      .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'))[0] || '';
    return /^(?:flowchart|graph)\b/i.test(first);
  }

  // code → doc. Desteklenmeyen kaynakta null (çağıran kod bloğu olarak kalır —
  // yanlış çizilmiş bir şema, çizilmemiş olandan kötüdür).
  function parse(code) {
    const src = String(code == null ? '' : code);
    if (!isFlowchart(src)) return null;
    const lines = src.split(/\r?\n/);
    const nodes = new Map();
    const edges = [];
    const subs = [];
    const subById = new Map();
    const open = [];
    let direction = '';
    let title = '';

    const register = (expr) => {
      const info = parseNodeExpr(expr);
      if (!info) return null;
      let n = nodes.get(info.id);
      if (!n) {
        n = {
          id: info.id,
          label: info.label || info.id,
          shape: info.shape || 'box',
          sub: open.length ? open[open.length - 1] : null,
          order: nodes.size,
        };
        nodes.set(info.id, n);
      } else {
        if (info.label && n.label === n.id) n.label = info.label;
        if (info.shape && n.shape === 'box') n.shape = info.shape;
      }
      const owner = open.length ? subById.get(open[open.length - 1]) : null;
      if (owner && owner.nodeIds.indexOf(n.id) === -1) owner.nodeIds.push(n.id);
      return n;
    };

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('%%')) {
        const m = line.replace(/^%%+\s*/, '').match(/^title\s*[:=]\s*(.+)$/i);
        if (m && !title) title = m[1].trim();
        continue;
      }
      const hm = line.match(/^(?:flowchart|graph)\s+(TB|TD|BT|LR|RL)?/i);
      if (hm) { direction = (hm[1] || 'TD').toUpperCase(); continue; }
      if (/^(classDef|class|style|linkStyle|click|accTitle|accDescr|direction)\b/i.test(line)) continue;

      if (/^subgraph\b/i.test(line)) {
        const rest = line.replace(/^subgraph\s*/i, '').trim();
        let id = '';
        let subTitle = '';
        const m = rest.match(/^([A-Za-z0-9_.-]+)\s*(?:\["([\s\S]*?)"\]|\[([\s\S]*?)\])?\s*$/);
        if (m) {
          id = m[1];
          subTitle = cleanLabel(stripQuotes(m[2] != null ? m[2] : (m[3] != null ? m[3] : m[1])));
        } else {
          subTitle = cleanLabel(stripQuotes(rest));
          id = (subTitle.split(/\s+/)[0] || '').replace(/[^\w.-]/g, '') || 'sub' + (subs.length + 1);
        }
        let uniq = id;
        let k = 2;
        while (subById.has(uniq)) uniq = id + '_' + (k++);
        const sub = {
          id: uniq,
          title: subTitle || uniq,
          parent: open.length ? open[open.length - 1] : null,
          nodeIds: [],
        };
        subs.push(sub);
        subById.set(sub.id, sub);
        open.push(sub.id);
        continue;
      }
      if (/^end$/i.test(line)) { open.pop(); continue; }

      // `subgraph S1` gibi boşluklu ad: id ilk sözcük olur (üstteki kalıp
      // yakalayamadıysa buraya düşer) — yine de başlık tam metindir.
      const lex = lexLine(normalizeEdgeLabels(line));
      if (!lex) continue;
      const groups = lex.nodes.map((g) => g.map(register).filter(Boolean));
      for (let gi = 0; gi < groups.length - 1; gi++) {
        const arrow = lex.arrows[gi] || { type: 'solid', label: '' };
        if (arrow.type === 'invisible') continue;
        for (const from of groups[gi]) {
          for (const to of groups[gi + 1]) {
            if (!from || !to || from.id === to.id) continue;
            edges.push({ from: from.id, to: to.id, label: arrow.label, type: arrow.type });
          }
        }
      }
    }

    if (!direction) return null;
    if (nodes.size < 2) return null;
    return { direction, title, nodes, edges, subs, subById };
  }

  // ── 2. Yerleşim ──────────────────────────────────────────────────────────

  // Derece (rank): en uzun yol. Döngü varsa Kahn sırası tıkanır; tıkanan
  // düğümün canlı giren kenarları "geri kenar" sayılıp düşürülür (deterministik
  // seçim: kalanların ilki). Geri kenarlar sonra şerit kenarından dolandırılır.
  function rankNodes(ids, edges) {
    const idSet = new Set(ids);
    const indeg = new Map(ids.map((id) => [id, 0]));
    const live = edges.filter((e) => idSet.has(e.from) && idSet.has(e.to) && e.from !== e.to);
    for (const e of live) indeg.set(e.to, indeg.get(e.to) + 1);
    const rankOf = new Map();
    const remaining = new Set(ids);
    const removed = new Set();
    let done = 0;
    while (done < ids.length) {
      let progressed = false;
      for (const id of ids) {
        if (!remaining.has(id) || indeg.get(id) !== 0) continue;
        remaining.delete(id);
        done++;
        let r = 0;
        for (const e of live) {
          if (e.to !== id || removed.has(e) || !idSet.has(e.from)) continue;
          r = Math.max(r, (rankOf.get(e.from) || 0) + 1);
        }
        rankOf.set(id, r);
        for (const e of live) if (e.from === id && remaining.has(e.to)) indeg.set(e.to, indeg.get(e.to) - 1);
        progressed = true;
      }
      if (!progressed) {
        const id = ids.find((x) => remaining.has(x));
        for (const e of live) {
          if (e.to !== id || !remaining.has(e.from)) continue;
          removed.add(e);
          indeg.set(id, Math.max(0, indeg.get(id) - 1));
        }
        // Kendine döngü: indeg düşmez, sonsuz döngü olmasın diye zorla ilerle.
        if (indeg.get(id) !== 0) indeg.set(id, 0);
      }
    }
    for (const e of live) if (removed.has(e)) e.back = true;
    return rankOf;
  }

  function topSubId(subId, doc) {
    let cur = subId ? doc.subById.get(subId) : null;
    let last = null;
    let guard = 0;
    while (cur && guard++ < 64) { last = cur; cur = cur.parent ? doc.subById.get(cur.parent) : null; }
    return last ? last.id : '';
  }

  function measureNode(n, opts) {
    const bold = true;
    const lines = wrapLabel(n.label || n.id, (opts && opts.maxLabelW) || C.maxLabelW, C.font, bold);
    const maxLine = Math.max(...lines.map((l) => textWidth(l, C.font, bold)));
    let w = Math.max(C.minW, maxLine + C.padX * 2);
    let h = Math.max(C.minH, lines.length * C.lineH + C.padY * 2);
    if (n.shape === 'diamond') {
      // Elmasın İÇİNE yazı sığmalı: iç kutu w/2 × h/2'dir, ona göre pay bırak.
      w = Math.max(120, maxLine * 1.9 + 36);
      h = Math.max(64, lines.length * C.lineH * 1.5 + 22);
    } else if (n.shape === 'circle') {
      const d = Math.max(maxLine + 34, lines.length * C.lineH + 30);
      w = Math.max(w, d);
      h = Math.max(h, d);
    } else if (n.shape === 'hexagon') {
      w += 26;
    }
    n.lines = lines;
    n.w = Math.round(w);
    n.h = Math.round(h);
    return n;
  }

  // doc → yerleşmiş düzen. Dönen nesne SVG üretimine hazır (x/y/w/h, kutu, yol).
  function layout(doc, opts) {
    const o = opts || {};
    const dir = String(o.direction || doc.direction || 'TD').toUpperCase();
    const vertical = dir !== 'LR' && dir !== 'RL';
    const reverse = dir === 'BT' || dir === 'RL';

    const nodes = [...doc.nodes.values()];
    for (const n of nodes) measureNode(n, o);

    // Şeritler: ana şerit (hiçbir gruba girmeyenler) + üst düzey gruplar.
    const lanes = [{ id: '', sub: null, ids: [] }];
    const laneOfSub = new Map();
    for (const s of doc.subs) {
      if (s.parent) continue;
      laneOfSub.set(s.id, lanes.length);
      lanes.push({ id: s.id, sub: s, ids: [] });
    }
    for (const n of nodes) {
      const ts = n.sub ? topSubId(n.sub, doc) : '';
      const idx = ts && laneOfSub.has(ts) ? laneOfSub.get(ts) : 0;
      lanes[idx].ids.push(n.id);
    }
    const active = lanes.filter((l) => l.ids.length);
    if (!active.length) return null;

    const byId = doc.nodes;
    // İç içe grup kutuları: yapraktan köke. Kutu, üyelerin birleşimidir.
    const boxOf = (sub) => {
      let b0 = Infinity, b1 = -Infinity, a0 = Infinity, a1 = -Infinity;
      for (const id of sub.nodeIds) {
        const n = byId.get(id);
        if (!n) continue;
        b0 = Math.min(b0, n.b); b1 = Math.max(b1, n.b + n.w);
        a0 = Math.min(a0, n.a); a1 = Math.max(a1, n.a + n.h);
      }
      for (const child of doc.subs) {
        if (child.parent !== sub.id) continue;
        const cb = boxOf(child);
        if (!cb) continue;
        b0 = Math.min(b0, cb.b0); b1 = Math.max(b1, cb.b1);
        a0 = Math.min(a0, cb.a0); a1 = Math.max(a1, cb.a1);
      }
      if (!isFinite(b0)) return null;
      const box = {
        id: sub.id,
        title: sub.title,
        b0: b0 - C.subPadX, b1: b1 + C.subPadX,
        a0: a0 - C.subHead, a1: a1 + C.subPadBottom,
        depth: boxDepth(sub, doc),
      };
      sub._box = box;
      return box;
    };
    const boxDepth = (sub, d) => { let k = 0; let p = sub.parent; let g = 0; while (p && d.subById.get(p) && g++ < 64) { k++; p = d.subById.get(p).parent; } return k; };

    // Her şerit kendi içinde derecelenir.
    for (const lane of active) {
      for (const id of lane.ids) byId.get(id).lane = lane.id;
      const rankOf = rankNodes(lane.ids, doc.edges);
      const ranks = new Map();
      for (const id of lane.ids) {
        const r = rankOf.get(id) || 0;
        if (!ranks.has(r)) ranks.set(r, []);
        ranks.get(r).push(id);
      }
      const rows = [...ranks.keys()].sort((x, y) => x - y).map((r) => ranks.get(r));
      let a = lane.sub ? C.subHead + 4 : 0;
      let contentW = 0;
      const rowMeta = [];
      for (const row of rows) {
        const rowNodes = row.map((id) => byId.get(id));
        const rowW = rowNodes.reduce((s, n) => s + n.w, 0) + C.siblingGap * (rowNodes.length - 1);
        const rowH = Math.max(...rowNodes.map((n) => n.h));
        contentW = Math.max(contentW, rowW);
        rowMeta.push({ rowNodes, rowW, rowH });
      }
      // Grup şeridi başlık + kenar dolgusu ister; ana şerit yalnız içeriği kadardır.
      let laneW = lane.sub ? Math.max(contentW + C.subPadX * 2, C.subMinW) : contentW;
      for (let i = 0; i < rowMeta.length; i++) {
        const rm = rowMeta[i];
        let b = (laneW - rm.rowW) / 2;
        for (const n of rm.rowNodes) {
          n.b = b;
          n.a = a + (rm.rowH - n.h) / 2;
          b += n.w + C.siblingGap;
        }
        a += rm.rowH + C.rankGap;
      }
      lane.contentW = contentW;
      lane.h = a - C.rankGap + (lane.sub ? C.subPadBottom : 0);
      lane.w = laneW;
      // Kutular düğümlerin üstüne çıkabilir (başlık payı): şerit genişliğini
      // kutularla birlikte yeniden ölç, sonra her şeyi şerit içine ortala.
      let eb0 = Infinity, eb1 = -Infinity, ea1 = 0;
      for (const s of doc.subs) {
        if (s.parent || s.id !== lane.id) continue;
        const box = boxOf(s);
        if (!box) continue;
        eb0 = Math.min(eb0, box.b0); eb1 = Math.max(eb1, box.b1); ea1 = Math.max(ea1, box.a1);
      }
      for (const id of lane.ids) {
        const n = byId.get(id);
        eb0 = Math.min(eb0, n.b); eb1 = Math.max(eb1, n.b + n.w); ea1 = Math.max(ea1, n.a + n.h);
      }
      if (!isFinite(eb0)) { eb0 = 0; eb1 = laneW; }
      const extentW = eb1 - eb0;
      if (lane.sub) lane.w = Math.max(laneW, extentW + C.subPadX * 2);
      else lane.w = Math.max(laneW, extentW);
      const dx = (lane.w - extentW) / 2 - eb0;
      if (Math.abs(dx) > 0.001) {
        for (const id of lane.ids) byId.get(id).b += dx;
        for (const s of doc.subs) shiftBox(s, dx);
      }
      lane.h = Math.max(lane.h, ea1 + (lane.sub ? C.subPadBottom : 0));
    }
    function shiftBox(sub, dx) {
      if (sub._box) { sub._box.b0 += dx; sub._box.b1 += dx; }
      for (const child of doc.subs) if (child.parent === sub.id) shiftBox(child, dx);
    }

    // Şeritleri kardeş ekseninde yan yana diz; hepsi aynı a'dan başlar.
    let bCur = 0;
    for (const lane of active) {
      lane.b0 = bCur;
      lane.b1 = bCur + lane.w;
      bCur += lane.w + C.laneGap;
    }
    for (const lane of active) {
      lane._b0 = lane.b0;
      for (const id of lane.ids) byId.get(id).b += lane.b0;
      for (const s of doc.subs) if (!s.parent && s.id === lane.id) shiftBox(s, lane.b0);
    }

    // Yerleşim önce (b,a) uzayında; sonra x/y'ye eşlenir. TD'de b→x, a→y;
    // LR'de eksenler yer değiştirir (tek kod yolu, dört yön).
    const totalB = bCur - C.laneGap;
    const totalA = Math.max(...active.map((l) => l.h));
    const point = (b, a) => (vertical
      ? { x: C.margin + b, y: C.margin + (reverse ? totalA - a : a) }
      : { x: C.margin + (reverse ? totalA - a : a), y: C.margin + b });
    const rectOf = (b0, a0, b1, a1) => {
      const p = point(b0, a0);
      const q = point(b1, a1);
      return {
        x: Math.min(p.x, q.x), y: Math.min(p.y, q.y),
        w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y),
      };
    };
    const mapNode = (n) => {
      const r = rectOf(n.b, n.a, n.b + n.w, n.a + n.h);
      return {
        id: n.id, label: n.label, lines: n.lines, shape: n.shape, sub: n.sub,
        x: r.x, y: r.y, w: r.w, h: r.h,
        cx: r.x + r.w / 2, cy: r.y + r.h / 2,
      };
    };
    const out = { direction: dir, vertical, title: doc.title, width: 0, height: 0, nodes: [], boxes: [], edges: [] };
    for (const n of nodes) out.nodes.push(mapNode(n));
    for (const s of doc.subs) {
      if (!s._box) continue;
      const r = rectOf(s._box.b0, s._box.a0, s._box.b1, s._box.a1);
      out.boxes.push({
        id: s.id, title: s.title, depth: s._box.depth,
        x: r.x, y: r.y, w: r.w, h: r.h,
      });
    }
    out.boxes.sort((p, q) => p.depth - q.depth || p.y - q.y || p.x - q.x);

    // Kenar yönlendirme (b,a) uzayında: dört yön için TEK kod yolu.
    const laneOf = (id) => {
      const n = byId.get(id);
      const lane = active.find((l) => byId.get(n.id).lane === l.id || l.id === n.lane);
      return lane || active[0];
    };
    let slot = 0;
    const globalTop = C.margin;
    for (const e of doc.edges) {
      const A = byId.get(e.from);
      const B = byId.get(e.to);
      if (!A || !B) continue;
      const la = active.find((l) => l.id === A.lane) || active[0];
      const lb = active.find((l) => l.id === B.lane) || active[0];
      const sameLane = la === lb;
      const forward = B.a >= A.a + A.h - 0.5;
      const pts = [];
      let kind = 'solid';
      if (e.type === 'dotted' || e.type === 'thick') kind = e.type;

      if (sameLane && forward) {
        const sb = A.b + A.w / 2;
        const sa = A.a + A.h;
        const tb = B.b + B.w / 2;
        const ta = B.a;
        // Derece atlayan kenar (ör. karar → kapanış) araya giren düğümlerin
        // ÜZERİNDEN düz geçemez: şeridin sağ kanadından dolandırılır.
        const blocked = la.ids.some((id) => {
          const n = byId.get(id);
          if (!n || id === A.id || id === B.id) return false;
          const sameColumn = Math.abs((n.b + n.w / 2) - sb) < Math.max(8, A.w / 4);
          return sameColumn && n.a > sa - 0.5 && n.a + n.h < ta + 0.5;
        });
        if (blocked) {
          const spine = la.b1 + C.loopMargin + (slot++ % 4) * C.slotStep;
          pts.push(
            [sb, sa],
            [sb, sa + C.stub],
            [spine, sa + C.stub],
            [spine, ta - C.stub],
            [tb, ta - C.stub],
            [tb, ta]
          );
        } else if (Math.abs(sb - tb) < 1.5) {
          pts.push([sb, sa], [tb, ta]);
        } else {
          const mid = (sa + ta) / 2;
          pts.push([sb, sa], [sb, mid], [tb, mid], [tb, ta]);
        }
      } else if (sameLane) {
        // Geri kenar: şeridin sol kanadından dolan (kaynak → kanat → hedef üstü).
        kind = kind === 'solid' ? 'loop' : kind;
        const spine = la.b0 - (C.loopMargin + (slot++ % 4) * C.slotStep);
        const sb = A.b + A.w / 2;
        pts.push(
          [sb, A.a + A.h],
          [sb, A.a + A.h + C.stub],
          [spine, A.a + A.h + C.stub],
          [spine, B.a - C.stub],
          [B.b + B.w / 2, B.a - C.stub],
          [B.b + B.w / 2, B.a]
        );
      } else {
        const laneIdxA = active.indexOf(la);
        const laneIdxB = active.indexOf(lb);
        const ac = A.a + A.h / 2;
        const bc = B.a + B.h / 2;
        if (Math.abs(laneIdxA - laneIdxB) === 1) {
          // Komşu şerit: ara boşluktan doğrudan geç (düğüm kutusu kesilmez).
          const gut = laneIdxB > laneIdxA ? la.b1 + C.laneGap / 2 : la.b0 - C.laneGap / 2;
          const sPort = laneIdxB > laneIdxA ? A.b + A.w : A.b;
          const tPort = laneIdxB > laneIdxA ? B.b : B.b + B.w;
          pts.push([sPort, ac], [gut, ac], [gut, bc], [tPort, bc]);
        } else {
          // Uzak şerit: üstteki kanaldan dolan (örnekteki "y=40 kanalı").
          const ch = globalTop - C.channelGap - (slot++ % 6) * C.slotStep;
          const topMost = !active.some((l) => l !== lb && false) &&
            !byId.get(lb.ids[0]) ? false : B.a <= Math.min(...lb.ids.map((i) => byId.get(i).a)) + 0.5;
          const spine = topMost
            ? B.b + B.w / 2
            : (laneIdxB > laneIdxA ? lb.b0 + C.subPadX / 2 + 4 : lb.b1 - C.subPadX / 2 - 4);
          const sb = A.b + A.w / 2;
          const sPort = topMost ? B.b + B.w / 2 : spine;
          pts.push(
            [sb, A.a],
            [sb, ch],
            [sPort, ch],
            [sPort, topMost ? B.a : bc],
            topMost ? null : [tPortOf(B, spine), bc]
          );
        }
      }
      const clean = pts.filter(Boolean).map((p) => point(p[0], p[1]));
      out.edges.push({
        from: e.from, to: e.to, label: e.label || '', type: kind,
        points: clean,
        back: Boolean(e.back) || !forward,
      });
    }

    out.width = C.margin * 2 + (vertical ? totalB : totalA);
    out.height = C.margin * 2 + (vertical ? totalA : totalB);
    return out;
  }

  function tPortOf(B, spine) {
    return spine <= B.b ? B.b : B.b + B.w;
  }

  // ── 3. SVG üretimi ───────────────────────────────────────────────────────

  // İki tema TEK anahtar kümesini paylaşır: sohbet (uygulama değişkenleri) ve
  // bağımsız dosya (kendi <style>'ı ile taşınabilir).
  const THEMES = {
    app: {
      standaloneStyle: false,
      svgClass: 'md-diagram-svg',
      fontFamily: "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif",
      nodeFill: 'var(--bg-3)', nodeStroke: 'var(--border-2)', nodeStrokeW: 1.2,
      diamondStroke: 'var(--accent-2)', diamondStrokeW: 1.5,
      text: 'var(--text)', subText: 'var(--muted)',
      fontSize: 11.5, subFontSize: 10, weight: 600, subWeight: 400, hierarchy: true,
      edge: 'var(--accent-fg)', edgeW: 1.6,
      edgeDotted: 'var(--purple-fg)', edgeLoop: 'var(--warn-fg)',
      groupFill: 'var(--bg-3)', groupStroke: 'var(--accent-fg)', groupStrokeW: 1.4, groupRx: 12,
      groupOpacity: 0.4, headerFill: 'var(--accent-fg)', headerOpacity: 0.12,
      groupTitle: 'var(--accent-fg)', groupTitleSize: 11.5, groupTitleWeight: 700,
      labelFill: 'var(--bg-3)', labelStroke: 'var(--border-2)', labelText: 'var(--text)', labelSize: 10,
      rx: 8,
      marker: { w: 6, h: 6, refX: 7, refY: 5, vw: 10, vh: 10, d: 'M 0 1.5 L 8 5 L 0 8.5 z' },
    },
    standalone: {
      // Ekteki dosyanın stili: --bg/--fg/--line/--accent/--surface/--border.
      standaloneStyle: true,
      svgClass: 'fc-diagram',
      fontFamily: "'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif",
      nodeFill: 'var(--_node-fill)', nodeStroke: 'var(--_node-stroke)', nodeStrokeW: 0.75,
      diamondStroke: 'var(--_node-stroke)', diamondStrokeW: 0.75,
      text: 'var(--_text)', subText: 'var(--_text-sec)',
      fontSize: 13, subFontSize: 13, weight: 500, subWeight: 500, hierarchy: false,
      edge: 'var(--_line)', edgeW: 1,
      edgeDotted: 'var(--_line)', edgeLoop: 'var(--_arrow)',
      groupFill: 'var(--_group-fill)', groupStroke: 'var(--_node-stroke)', groupStrokeW: 1, groupRx: 0,
      groupOpacity: 1, headerFill: 'var(--_group-hdr)', headerOpacity: 1,
      groupTitle: 'var(--_text-sec)', groupTitleSize: 12, groupTitleWeight: 600,
      labelFill: 'var(--_node-fill)', labelStroke: 'var(--_node-stroke)', labelText: 'var(--_text)', labelSize: 11,
      rx: 0,
      marker: { w: 8, h: 5, refX: 7, refY: 2.5, vw: 8, vh: 5, d: 'M 0 0 L 8 2.5 L 0 5 z' },
    },
  };

  // Ekteki diyagramın <style> bloğu: kendi değişkenlerini --bg/--fg'den türetir,
  // yani kullanıcı tema değişkenlerini override ederek dosyayı yeniden
  // renklendirebilir. Aynen korundu (görsel karar kullanıcıya ait).
  function standaloneStyleBlock(fontFamily) {
    return '<style>\n' +
      "  @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&amp;display=swap');\n" +
      '  text { font-family: ' + fontFamily + '; }\n' +
      '  svg {\n' +
      '    --_text:          var(--fg);\n' +
      '    --_text-sec:      var(--muted, color-mix(in srgb, var(--fg) 60%, var(--bg)));\n' +
      '    --_text-muted:    var(--muted, color-mix(in srgb, var(--fg) 40%, var(--bg)));\n' +
      '    --_text-faint:    color-mix(in srgb, var(--fg) 25%, var(--bg));\n' +
      '    --_line:          var(--line, color-mix(in srgb, var(--fg) 50%, var(--bg)));\n' +
      '    --_arrow:         var(--accent, color-mix(in srgb, var(--fg) 85%, var(--bg)));\n' +
      '    --_node-fill:     var(--surface, color-mix(in srgb, var(--fg) 3%, var(--bg)));\n' +
      '    --_node-stroke:   var(--border, color-mix(in srgb, var(--fg) 20%, var(--bg)));\n' +
      '    --_group-fill:    var(--bg);\n' +
      '    --_group-hdr:     color-mix(in srgb, var(--fg) 5%, var(--bg));\n' +
      '    --_inner-stroke:  color-mix(in srgb, var(--fg) 12%, var(--bg));\n' +
      '    --_key-badge:     color-mix(in srgb, var(--fg) 10%, var(--bg));\n' +
      '  }\n' +
      '</style>';
  }

  let seq = 0;

  function markers(t, ns) {
    const m = t.marker;
    const mk = (name, color) =>
      '<marker id="' + ns + name + '" markerWidth="' + m.w + '" markerHeight="' + m.h + '" ' +
      'refX="' + m.refX + '" refY="' + m.refY + '" orient="auto">' +
      '<polygon points="' + m.d.replace(/([\d.]+)/g, (v) => num(Number(v) * (m.w / m.vw === 1 ? 1 : 1))) +
      '" fill="' + color + '" stroke="' + color + '" stroke-width="0.75" stroke-linejoin="round" />' +
      '</marker>';
    return '<defs>' +
      mk('arr-solid', t.edge) +
      mk('arr-dotted', t.edgeDotted) +
      mk('arr-loop', t.edgeLoop) +
      mk('arr-thick', t.edge) +
      '</defs>';
  }

  function nodeShapeSvg(n, t) {
    const strokeW = n.shape === 'diamond' ? t.diamondStrokeW : t.nodeStrokeW;
    const stroke = n.shape === 'diamond' ? t.diamondStroke : t.nodeStroke;
    const fill = t.nodeFill;
    const common = ' fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + strokeW + '"';
    const x = num(n.x), y = num(n.y), w = num(n.w), h = num(n.h);
    if (n.shape === 'diamond') {
      const pts = [x + ',' + num(n.y + n.h / 2), num(n.x + n.w / 2) + ',' + y, num(n.x + n.w) + ',' + num(n.y + n.h / 2), x + ',' + num(n.y + n.h / 2)].join(' ');
      return '<polygon points="' + pts + '"' + common + ' />';
    }
    if (n.shape === 'circle') {
      return '<ellipse cx="' + num(n.cx) + '" cy="' + num(n.cy) + '" rx="' + num(n.w / 2) + '" ry="' + num(n.h / 2) + '"' + common + ' />';
    }
    if (n.shape === 'hexagon') {
      const s = Math.min(16, n.w / 5);
      const pts = [
        num(n.x + s) + ',' + y, num(n.x + n.w - s) + ',' + y,
        num(n.x + n.w) + ',' + num(n.y + n.h / 2),
        num(n.x + n.w - s) + ',' + num(n.y + n.h),
        num(n.x + s) + ',' + num(n.y + n.h), x + ',' + num(n.y + n.h / 2),
      ].join(' ');
      return '<polygon points="' + pts + '"' + common + ' />';
    }
    if (n.shape === 'subroutine') {
      const d = Math.min(12, n.w / 6);
      return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + t.rx + '"' + common + ' />' +
        '<path d="M ' + num(n.x + d) + ' ' + y + ' V ' + num(n.y + n.h) + ' M ' + num(n.x + n.w - d) + ' ' + y + ' V ' + num(n.y + n.h) +
        '" fill="none" stroke="' + stroke + '" stroke-width="' + num(strokeW * 0.9) + '" />';
    }
    const rx = n.shape === 'stadium' ? num(n.h / 2) : (n.shape === 'rounded' ? t.rx * 2 : t.rx);
    return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + rx + '"' + common + ' />';
  }

  function nodeTextSvg(n, t) {
    const lines = n.lines.length ? n.lines : [n.label];
    const total = (lines.length - 1) * C.lineH;
    const first = n.cy - total / 2 + 0.35 * t.fontSize;
    let out = '';
    for (let i = 0; i < lines.length; i++) {
      const sub = t.hierarchy && i > 0;
      out += '<text x="' + num(n.cx) + '" y="' + num(first + i * C.lineH) + '" text-anchor="middle" ' +
        'font-size="' + (sub ? t.subFontSize : t.fontSize) + '" font-weight="' + (sub ? t.subWeight : t.weight) + '" ' +
        'fill="' + (sub ? t.subText : t.text) + '">' + escapeXml(lines[i]) + '</text>';
    }
    return out;
  }

  // Düz SVG üretir. opts.theme: 'app' (varsayılan) | 'standalone'.
  function renderLayout(L, opts) {
    const o = opts || {};
    const t = THEMES[o.theme === 'standalone' ? 'standalone' : 'app'];
    const ns = 'fc' + (o.sig != null ? o.sig : '0') + '-';
    const W = Math.round(L.width * 100) / 100;
    const H = Math.round(L.height * 100) / 100;
    const title = o.title || L.title || '';
    let svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + num(W) + ' ' + num(H) + '" ' +
      'width="' + num(W) + '" height="' + num(H) + '" class="' + t.svgClass + '" role="img"' +
      (title ? ' aria-label="' + escapeXml(title) + '"' : ' aria-label="Akış şeması"') + '>';
    svg += '<title>' + escapeXml(title || 'Akış şeması') + '</title>';
    svg += markers(t, ns);

    for (const box of L.boxes) {
      const rx = t.groupRx;
      const headH = Math.min(C.subHead, box.h);
      svg += '<g class="subgraph" data-id="' + escapeXml(box.id) + '" data-label="' + escapeXml(box.title) + '">' +
        '<rect x="' + num(box.x) + '" y="' + num(box.y) + '" width="' + num(box.w) + '" height="' + num(box.h) + '" rx="' + rx + '" ' +
        'fill="' + t.groupFill + '" stroke="' + t.groupStroke + '" stroke-width="' + t.groupStrokeW + '" stroke-opacity="' + t.groupOpacity + '" />' +
        '<rect x="' + num(box.x) + '" y="' + num(box.y) + '" width="' + num(box.w) + '" height="' + num(headH) + '" rx="' + rx + '" ' +
        'fill="' + t.headerFill + '" fill-opacity="' + t.headerOpacity + '" />' +
        '<text x="' + num(box.x + 12) + '" y="' + num(box.y + headH / 2 + t.groupTitleSize * 0.36) + '" ' +
        'font-size="' + t.groupTitleSize + '" font-weight="' + t.groupTitleWeight + '" fill="' + t.groupTitle + '">' +
        escapeXml(box.title) + '</text></g>';
    }

    for (const e of L.edges) {
      const color = e.type === 'loop' ? t.edgeLoop : (e.type === 'dotted' ? t.edgeDotted : t.edge);
      const marker = e.type === 'loop' ? 'arr-loop' : (e.type === 'dotted' ? 'arr-dotted' : (e.type === 'thick' ? 'arr-thick' : 'arr-solid'));
      // Akış yalnız kesikli (dotted) ve geri besleme (loop) kenarlarında görünür;
      // desen periyodu (7 ve 10) keyframes'in -70 adımıyla tam bölünür → dikişsiz döngü.
      const flows = e.type === 'dotted' || e.type === 'loop';
      const dash = e.type === 'dotted' ? ' stroke-dasharray="4 3"' : (e.type === 'loop' ? ' stroke-dasharray="6 4"' : (e.type === 'thick' ? ' stroke-width="' + num(t.edgeW * 1.6) + '"' : ''));
      const pts = e.points.map((p) => num(p.x) + ',' + num(p.y)).join(' ');
      svg += '<polyline class="edge' + (flows ? ' edge-flow' : '') + '" data-from="' + escapeXml(e.from) + '" data-to="' + escapeXml(e.to) + '"' +
        (e.label ? ' data-label="' + escapeXml(e.label) + '"' : '') +
        ' points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="' + t.edgeW + '"' + dash +
        ' stroke-linejoin="round" marker-end="url(#' + ns + marker + ')" />';
      if (e.label) {
        // Etiket en uzun parçanın ortasına oturur (örnekteki yerleşim).
        let best = null;
        for (let i = 0; i < e.points.length - 1; i++) {
          const p = e.points[i];
          const q = e.points[i + 1];
          const len = Math.abs(p.x - q.x) + Math.abs(p.y - q.y);
          if (!best || len > best.len) best = { len, mx: (p.x + q.x) / 2, my: (p.y + q.y) / 2 };
        }
        if (best) {
          const w = textWidth(e.label, t.labelSize, false) + 12;
          svg += '<g class="edge-label" data-label="' + escapeXml(e.label) + '">' +
            '<rect x="' + num(best.mx - w / 2) + '" y="' + num(best.my - C.edgeLabelH / 2) + '" width="' + num(w) + '" height="' + C.edgeLabelH + '" rx="4" ' +
            'fill="' + t.labelFill + '" stroke="' + t.labelStroke + '" stroke-width="0.9" />' +
            '<text x="' + num(best.mx) + '" y="' + num(best.my + t.labelSize * 0.36) + '" text-anchor="middle" ' +
            'font-size="' + t.labelSize + '" fill="' + t.labelText + '">' + escapeXml(e.label) + '</text></g>';
        }
      }
    }

    for (const n of L.nodes) {
      svg += '<g class="node" data-id="' + escapeXml(n.id) + '" data-label="' + escapeXml(String(n.label).replace(/\n/g, ' ')) + '"' +
        (n.shape ? ' data-shape="' + n.shape + '"' : '') + '>' +
        nodeShapeSvg(n, t) + nodeTextSvg(n, t) + '</g>';
    }

    svg += '</svg>';
    return svg;
  }

  // code → SVG dizesi (yok: null). opts.theme ile iki görünüm.
  function svg(code, opts) {
    try {
      const doc = code && code.nodes ? code : parse(code);
      if (!doc) return null;
      const L = layout(doc, opts);
      if (!L) return null;
      return renderLayout(L, opts);
    } catch (_) {
      return null;
    }
  }

  // Taşınabilir dosya: <style> + tema değişkenleri gövdeye gömülür, yani
  // çift tıklayıp açıldığında da sohbettekiyle aynı görünür.
  const FILE_STYLE = '--bg:#1F1F1F;--fg:#CCCCCC;--line:#CCCCCC;--accent:#0078D4;--muted:#CCCCCCCC;--surface:#181818;--border:#CCCCCC;background:var(--bg)';

  function document_(code, opts) {
    const src = String(code == null ? '' : code);
    const o = Object.assign({}, opts, { theme: 'standalone', sig: hash32(src + '|standalone') });
    const doc = code && code.nodes ? code : parse(src);
    if (!doc) return null;
    const L = layout(doc, o);
    if (!L) return null;
    const body = renderLayout(L, o);
    const t = THEMES.standalone;
    const withStyle = standaloneStyleBlock(t.fontFamily);
    // Gövdenin ilk '>' <style> öncesi gelir: stili hemen <svg ...> sonrasına koy.
    const head = body.slice(0, body.indexOf('>') + 1);
    const rest = body.slice(body.indexOf('>') + 1);
    return head.replace(/class="fc-diagram"/, 'class="fc-diagram" style="' + FILE_STYLE + '"') +
      withStyle + rest;
  }

  function titleOf(code) {
    const m = String(code == null ? '' : code).match(/^\s*%%+\s*title\s*[:=]\s*(.+)$/im);
    return m ? m[1].trim() : '';
  }

  function slug(text, fallback) {
    const s = String(text == null ? '' : text)
      .replace(/[çÇ]/g, 'c').replace(/[ğĞ]/g, 'g').replace(/[ıİi]/g, 'i')
      .replace(/[öÖ]/g, 'o').replace(/[şŞ]/g, 's').replace(/[üÜ]/g, 'u')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    return s || (fallback || 'diyagram');
  }

  return {
    VERSION,
    isFlowchart,
    parse,
    layout,
    svg,
    document: document_,
    titleOf,
    slug,
    textWidth,
    wrapLabel,
    THEMES,
    CONST: C,
  };
});
