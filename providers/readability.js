// reMona — sayfa gövdesini seçme (Readability-lite) ve Markdown üretimi.
//
// Neden ayrı dosya: `search.js` içindeki `htmlToText` yalnız etiket siler.
// Bir dokümantasyon sayfasında menü, çerez bandı ve "ilgili yazılar" metni de
// modele gider; `TEXT_MAX_CHARS` tavanı bu çöple dolar ve gerçek içerik
// kesilir. Crawl4AI, Jina Reader ve harici arama'ın tamamı bu adımı ayrı ve
// PUANLAMALI yapar: önce sayfanın asıl gövdesini seçer, sonra onu biçimli
// metne çevirir. Burada aynı iki iş yapılır.
//
// İki değişmez ilke:
//   1. **Bağımlılık yok.** jsdom/cheerio/readability/turndown ALINMAZ; bu
//      yüzden hoşgörülü (tolerant) küçük bir HTML ayrıştırıcı burada yaşar.
//      Ayrıştırıcı HTML5 değildir: amaç tarayıcı doğruluğu değil, gerçek
//      sayfalarda gövdeyi bulmak. Bozuk işaretleme çökmeye değil, daha az
//      bilgiye yol açar.
//   2. **İçerik asla kaybolmaz.** Puanlama emin olamazsa (SPA, az metinli
//      sayfa) tüm belgeye geri düşülür; `fallback:true` bunu dürüstçe söyler.
//
// Ayrıştırıcının bilinen sınırı: `<pre>` içinde KAÇIŞLANMAMIŞ `<` karakteri.
// Gerçek HTML'de kod blokları `&lt;` olarak gelir (aksi hâlde tarayıcı da
// bozar), o yüzden bu sınır pratikte kod bloklarını etkilemez.
'use strict';

const { URL } = require('url');

// ── varlık (entity) çözümü ────────────────────────────────────────────────
// Yalnız yaygın adlandırılmış varlıklar: tam HTML5 tablosu (~2000 girdi)
// sayfa başına kazanç sağlamaz. Sayısal varlıklar (`&#39;`, `&#x27;`) tam
// desteklidir ve pratikte kalan boşluğu kapatır.
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', minus: '−', times: '×',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bdquo: '„',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', micro: 'µ',
  laquo: '«', raquo: '»', bull: '•', middot: '·', dagger: '†',
  euro: '€', pound: '£', yen: '¥', cent: '¢', sect: '§', para: '¶',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', infin: '∞',
  ne: '≠', le: '≤', ge: '≥', frac12: '½', frac14: '¼', frac34: '¾',
  eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', uuml: 'ü', ouml: 'ö',
  auml: 'ä', szlig: 'ß', ntilde: 'ñ',
};

function decodeEntities(s) {
  return String(s == null ? '' : s).replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, code) => {
    if (code[0] === '#') {
      const hex = code[1] === 'x' || code[1] === 'X';
      const n = parseInt(hex ? code.slice(2) : code.slice(1), hex ? 16 : 10);
      // 0 ve geçersiz aralıklar atlanır: `&#0;` tarayıcıda U+FFFD'dir.
      if (Number.isFinite(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)) {
        try { return String.fromCodePoint(n); } catch { return m; }
      }
      return m;
    }
    const key = code.toLowerCase();
    return ENTITIES[key] !== undefined ? ENTITIES[key] : m;
  });
}

// ── HTML ayrıştırıcı (hoşgörülü) ──────────────────────────────────────────

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

// RAW_TEXT: içeriği HTML olarak ÇÖZÜMLENMEZ. `<script>` içindeki `a < b`
// gerçek bir etiket sanılıp ağacı bozardı. `title` ve `textarea` metni
// korunur (başlık ve form alanı metni işe yarar), diğerleri çöpe gider.
const RAW_TEXT = new Set(['script', 'style', 'noscript', 'svg', 'canvas', 'template', 'iframe', 'xmp', 'title', 'textarea']);

// Otomatik kapanma: HTML'de `<li>` etiketi bir sonraki `<li>`i, `<p>` bir blok
// etiketini kendiliğinden kapatır. Bu kurallar olmadan kapanmayan etiketler
// ağacı iç içe yığar ve puanlama yanlış bloğu seçer.
const AUTO_CLOSE = {
  p: new Set(['p', 'div', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'ul', 'ol', 'dl', 'table', 'blockquote', 'pre', 'form', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'address']),
  li: new Set(['li']),
  dt: new Set(['dt', 'dd']),
  dd: new Set(['dt', 'dd']),
  td: new Set(['td', 'th', 'tr']),
  th: new Set(['td', 'th', 'tr']),
  tr: new Set(['tr', 'tbody', 'tfoot']),
  thead: new Set(['tbody', 'tfoot']),
  tbody: new Set(['tbody', 'tfoot']),
  option: new Set(['option', 'optgroup']),
  optgroup: new Set(['optgroup']),
};

/** Etiketin içindeki `>`i bulur; tırnak içindeki `>` etiket sonu DEĞİLDİR. */
function findTagEnd(src, lt) {
  let quote = '';
  for (let i = lt + 1; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '>') return i;
  }
  return -1;
}

function parseAttrs(s) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+)))?/g;
  let m;
  while ((m = re.exec(s))) {
    const name = m[1].toLowerCase();
    attrs[name] = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : '';
  }
  return attrs;
}

/**
 * parseHtml — hoşgörülü ayrıştırma. Düğümler:
 *   öğe:  { tag, attrs, children, parent }
 *   metin: { text }
 * Kök: `{ tag:'#root' }`. Bozuk işaretleme yutulur, hata fırlatılmaz.
 */
function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  const src = String(html == null ? '' : html);
  const stack = [root];
  let cur = root;
  let i = 0;

  const addText = (text) => {
    if (!text) return;
    cur.children.push({ text: decodeEntities(text) });
  };
  const open = (tag, attrs) => {
    // Otomatik kapanma zinciri (üst üste birden çok kapanabilir).
    while (stack.length > 1) {
      const top = stack[stack.length - 1];
      const set = AUTO_CLOSE[top.tag];
      if (set && set.has(tag)) { stack.pop(); cur = stack[stack.length - 1]; continue; }
      break;
    }
    const node = { tag, attrs, children: [], parent: cur };
    cur.children.push(node);
    stack.push(node);
    cur = node;
    return node;
  };
  const close = (tag) => {
    for (let k = stack.length - 1; k > 0; k--) {
      if (stack[k].tag === tag) {
        stack.length = k;
        cur = stack[stack.length - 1];
        return;
      }
    }
    // Eşleşmeyen kapanış etiketi (kapanmamış `<div>` yüzünden sık olur):
    // yok sayılır — ağacı düşürmek bilgi kaybıdır.
  };

  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { addText(src.slice(i)); break; }
    if (lt > i) addText(src.slice(i, lt));

    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      i = end < 0 ? src.length : end + 3;
      continue;
    }
    // `<!doctype html>`, `<?xml …?>`, `<![CDATA[…]]>`: içerik değil, atlanır.
    if (src.startsWith('<!', lt) || src.startsWith('<?', lt)) {
      const end = src.indexOf('>', lt);
      i = end < 0 ? src.length : end + 1;
      continue;
    }

    const gt = findTagEnd(src, lt);
    if (gt < 0) { addText(src.slice(lt)); break; } // kapanmayan `<`: metin say
    const raw = src.slice(lt + 1, gt);
    const base = raw[0] === '/' ? raw.slice(1).trimStart() : raw.trimStart();
    const nameMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(base);
    if (!nameMatch) { i = gt + 1; continue; }
    const tag = nameMatch[1].toLowerCase();

    if (raw[0] === '/') {
      close(tag);
      i = gt + 1;
      continue;
    }

    const selfClose = /\/\s*$/.test(raw);
    const attrs = parseAttrs(base.slice(nameMatch[1].length).replace(/\/\s*$/, ''));

    if (RAW_TEXT.has(tag)) {
      // Ham metin: kapanış etiketine kadar olduğu gibi alınır.
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = src.slice(gt + 1);
      const m = closeRe.exec(rest);
      const inner = m ? rest.slice(0, m.index) : rest;
      if (tag === 'title' || tag === 'textarea') addText(inner);
      i = m ? gt + 1 + m.index + m[0].length : src.length;
      continue;
    }

    if (VOID.has(tag) || selfClose) {
      const node = { tag, attrs, children: [], parent: cur };
      cur.children.push(node);
      // `<img>`: alt metni kaybolmasın (erişilebilirlik + model bağlamı).
      i = gt + 1;
      continue;
    }

    open(tag, attrs);
    i = gt + 1;
  }

  return root;
}

// ── ağaç yardımcıları ────────────────────────────────────────────────────

const isElement = (n) => !!n && !!n.tag;

/** Derinlik-öncelikli öğe listesi (kök hariç). */
function walkElements(root) {
  const out = [];
  const stack = [...root.children];
  while (stack.length) {
    const n = stack.shift();
    if (!n) continue;
    if (isElement(n)) {
      out.push(n);
      for (const c of n.children) if (isElement(c)) stack.push(c);
    }
  }
  return out;
}

const BLOCK_TAGS = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'dialog', 'dd', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul']);

// Her zaman atılan etiketler: hiçbir koşulda modele gitmez (kod/metin değil).
const NOISE_ALWAYS = new Set(['script', 'style', 'noscript', 'svg', 'canvas', 'template', 'iframe', 'object', 'embed', 'head', 'meta', 'link', 'base', 'audio', 'video', 'source', 'track', 'map', 'area']);

// Ana gövde seçilirken ek olarak atılanlar (bunlar metin taşır ama gövde
// DEĞİLDİR: menü, yan panel, alt bilgi, form, reklam çubuğu).
const NOISE_MAIN = new Set(['nav', 'aside', 'footer', 'form', 'button', 'select', 'input', 'label', 'dialog', 'menu']);

const HIDDEN_STYLE_RE = /display\s*:\s*none|visibility\s*:\s*hidden/i;

function isHidden(node) {
  const a = node.attrs || {};
  if (a.hidden !== undefined) return true;
  if (String(a['aria-hidden'] || '').toLowerCase() === 'true') return true;
  if (HIDDEN_STYLE_RE.test(String(a.style || ''))) return true;
  return false;
}

/**
 * prune — ağacı yerinde sadeleştirir. `mode:'main'` gövde seçimi öncesi
 * (menü/form da gider), `mode:'doc'` güvenli geri düşüş (yalnız kod/piksel).
 */
function prune(node, mode) {
  const dropExtra = mode === 'main' ? NOISE_MAIN : null;
  const kept = [];
  for (const child of node.children) {
    if (!isElement(child)) { kept.push(child); continue; }
    if (NOISE_ALWAYS.has(child.tag)) continue;
    if (child.tag === 'title') continue; // başlık ayrıca okunur
    if (dropExtra && dropExtra.has(child.tag)) continue;
    if (isHidden(child)) continue;
    prune(child, mode);
    kept.push(child);
  }
  node.children = kept;
}

/** Post-order uzunluk ölçümü: metin ve bağlantı metni (tek geçiş, O(n)). */
function annotate(node) {
  let text = '';
  let link = 0;
  const inLink = node.tag === 'a';
  for (const child of node.children) {
    if (isElement(child)) {
      annotate(child);
      text += child._text || '';
      link += child._link || 0;
      if (inLink) link += (child._text || '').length;
    } else {
      const t = child.text || '';
      text += t;
      if (inLink) link += t.length;
    }
  }
  if (inLink) link += text.length ? 0 : 0;
  node._text = text;
  node._link = link;
  return node;
}

const textOf = (node) => (node && (node._text !== undefined ? node._text : '')) || '';

/** Bağlantı yoğunluğu: menü/testi ayıran asıl sinyal (Readability'de de öyle). */
function linkDensity(node) {
  const total = textOf(node).replace(/\s+/g, ' ').trim().length;
  if (!total) return 0;
  const link = (node._link || 0);
  return Math.min(1, link / total);
}

// ── Readability-lite: gövde puanlama ────────────────────────────────────
// Yöntem Readability'yle aynı fikirdedir: bloğa yapısal ağırlık verilir,
// sonra PARAGRAF METNİ üst öğeye (ve yarısı büyük üst öğeye) taşınır. Böylece
// gerçek yazıyı saran sarmalayıcı <div> menülerden ayrışır.

const POS_SIG_RE = /article|content|main|post|docs?|document|markdown|readme|entry|prose|body|text|page|story|blog|wiki|paper|answer|question/i;
const NEG_SIG_RE = /comment|footer|sidebar|side-?bar|nav|menu|promo|share|related|cookie|consent|banner|breadcrumb|pagination|pager|advert|ads?\b|sponsor|social|subscribe|newsletter|popup|modal|login|signup|sign-?up|disqus|recommend|widget|toolbar|skip|meta|tags?|author-?box|byline|toc|table-?of-?contents/i;

function signatureWeight(node) {
  let w = 0;
  if (node.tag === 'article' || node.tag === 'main') w += 3;
  else if (node.tag === 'section' || node.tag === 'div') w += 1;
  const sig = `${(node.attrs && node.attrs.class) || ''} ${(node.attrs && node.attrs.id) || ''}`.trim();
  if (sig) {
    const pos = POS_SIG_RE.test(sig);
    const neg = NEG_SIG_RE.test(sig);
    if (pos) w += 2;
    if (neg && !pos) w -= 3;
  }
  return w;
}

function isNegativeSignature(node) {
  const sig = `${(node.attrs && node.attrs.class) || ''} ${(node.attrs && node.attrs.id) || ''}`.trim();
  if (!sig) return false;
  return NEG_SIG_RE.test(sig) && !POS_SIG_RE.test(sig);
}

const PARAGRAPH_TAGS = new Set(['p', 'pre', 'td', 'blockquote', 'li', 'dd', 'figcaption']);

function scoreNodes(root) {
  const scores = new Map();
  const bump = (node, amount) => {
    if (!node || node.tag === '#root') return;
    scores.set(node, (scores.get(node) || 0) + amount);
  };
  for (const node of walkElements(root)) {
    const w = signatureWeight(node);
    if (w) scores.set(node, (scores.get(node) || 0) + w);
  }
  for (const node of walkElements(root)) {
    if (!PARAGRAPH_TAGS.has(node.tag)) continue;
    const len = textOf(node).trim().length;
    // Çok kısa paragraf gövde kanıtı değildir (menü öğeleri, etiketler).
    if (len < 25) continue;
    const bonus = 1 + Math.min(Math.floor(len / 100), 3);
    bump(node.parent, bonus);
    if (node.parent) bump(node.parent.parent, bonus / 2);
  }
  return scores;
}

function pickMain(root) {
  const scores = scoreNodes(root);
  let best = null;
  let bestEff = 0;
  let bestLen = 0;
  for (const [node, score] of scores) {
    const len = textOf(node).replace(/\s+/g, ' ').trim().length;
    if (len < 200) continue;
    const ld = linkDensity(node);
    // Yarıdan fazlası bağlantı olan blok menüdür (Readability'nin eşiği).
    if (ld > 0.5) continue;
    if (isNegativeSignature(node)) continue;
    const eff = score * (1 - ld);
    if (eff > bestEff || (eff === bestEff && len > bestLen)) { best = node; bestEff = eff; bestLen = len; }
  }
  return best ? climbSafe(best) : null;
}

const plainLen = (node) => textOf(node).replace(/\s+/g, ' ').trim().length;

/** Bir düğümün NEGATİF imzalı doğrudan çocuklarından gelen metin uzunluğu. */
function negativeChildText(node) {
  let n = 0;
  for (const c of node.children) {
    if (isElement(c) && isNegativeSignature(c)) n += plainLen(c);
  }
  return n;
}

/**
 * climbSafe — seçilen bloğun ÜSTÜNE çıkarak bitişik anlamlı içeriği kurtarır.
 *
 * Neden gerekli: bir soru-cevap sayfasında en yüksek puanı SORUNUN gövdesi
 * alır (cevabın gövdesi kardeş bir dalda kalır) ve yanıt kaybolur. Üst öğeye
 * çıkmak bunu düzeltir; ancak blog sayfasında üst öğe yorum/ilgili-yazı
 * bloğunu da taşır. Bu yüzden tırmanma koşulludur: eklenecek metnin anlamlı
 * (negatif imzalı OLMAYAN) kısmı, üst öğenin en az %35'i ise çıkılır.
 * Ölçüm: forum fixture'ı soru+cevabı birlikte alır, blog fixture'ı yorumları
 * DIŞARIDA bırakır (bkz. check:readability).
 */
function climbSafe(best) {
  let node = best;
  for (let guard = 0; guard < 3; guard++) {
    const p = node.parent;
    if (!p || p.tag === '#root' || p.tag === 'body') break;
    if (linkDensity(p) > 0.5) break;
    const pLen = plainLen(p);
    const nLen = plainLen(node);
    const extra = pLen - nLen;
    if (extra <= 0) break;
    const noise = negativeChildText(p);
    const positiveExtra = extra - noise;
    if (positiveExtra <= 0 || positiveExtra / pLen < 0.35) break;
    node = p;
  }
  return node;
}

// ── Markdown üretimi ────────────────────────────────────────────────────

const INLINE_SKIP = new Set(['script', 'style', 'noscript', 'svg', 'canvas', 'template', 'iframe', 'head', 'meta', 'link', 'button', 'select', 'input', 'textarea']);

const collapse = (s) => String(s || '').replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').trim();

/** Satır içi içerik: metin + vurgu + bağlantı + kod + görsel. */
function renderInline(node, ctx) {
  if (!isElement(node)) return node && node.text ? node.text : '';
  const tag = node.tag;
  if (INLINE_SKIP.has(tag)) return '';
  const kids = () => node.children.map((c) => renderInline(c, ctx)).join('');

  if (tag === 'br') return '\n';
  if (tag === 'wbr') return '';
  if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'tt') {
    const t = collapse(node.children.map((c) => renderInline(c, ctx)).join(''));
    if (!t) return '';
    const ticks = /`/.test(t) ? '``' : '`';
    return `${ticks}${t}${ticks}`;
  }
  if (tag === 'strong' || tag === 'b') { const t = collapse(kids()); return t ? `**${t}**` : ''; }
  if (tag === 'em' || tag === 'i') { const t = collapse(kids()); return t ? `*${t}*` : ''; }
  if (tag === 'del' || tag === 's' || tag === 'strike') { const t = collapse(kids()); return t ? `~~${t}~~` : ''; }
  if (tag === 'a') {
    const text = collapse(kids());
    const href = resolveHref(node.attrs && node.attrs.href, ctx.baseUrl);
    if (!href) return text;
    if (!text) return href;
    return `[${text}](${href})`;
  }
  if (tag === 'img') {
    const alt = collapse(decodeEntities(String((node.attrs && node.attrs.alt) || '')));
    const src = resolveHref(node.attrs && node.attrs.src, ctx.baseUrl);
    if (!src) return alt;
    return `![${alt}](${src})`;
  }
  if (tag === 'sup' || tag === 'sub') { const t = collapse(kids()); return t; }
  if (tag === 'q') { const t = collapse(kids()); return t ? `"${t}"` : ''; }
  return kids();
}

/**
 * resolveHref — yalnız http/https bağlantılar (search.js'in `safeHttpUrl`
 * politikasıyla aynı: `javascript:`, `data:`, `mailto:` düz metne düşer).
 * Göreli adres `baseUrl` ile mutlaklaşır.
 */
function resolveHref(raw, baseUrl) {
  const href = String(raw == null ? '' : raw).trim();
  if (!href || href.startsWith('#')) return '';
  let u;
  try { u = baseUrl ? new URL(href, baseUrl) : new URL(href); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  u.hash = '';
  return u.href;
}

/** Metinden (ağaçtan) ham metin: `<pre>` içeriğini birebir korur. */
function rawText(node) {
  if (!isElement(node)) return node && node.text ? node.text : '';
  return node.children.map(rawText).join('');
}

function fenceFor(body) {
  // Gövdede ``` geçiyorsa dört tikle sarılır: yoksa Markdown blok erken kapanır.
  return /```/.test(body) ? '````' : '```';
}

function preBlock(node, ctx) {
  // Dil etiketi: class="language-ts" / "lang-ts" / data-lang="ts".
  let lang = '';
  const codeNode = node.children.find((c) => isElement(c) && c.tag === 'code');
  for (const n of [codeNode, node]) {
    if (!n || !n.attrs) continue;
    const cls = String(n.attrs.class || '');
    const m = /(?:language|lang|highlight)[-_:]([a-zA-Z0-9+#]+)/.exec(cls);
    if (m) { lang = m[1].toLowerCase(); break; }
    if (n.attrs['data-lang']) { lang = String(n.attrs['data-lang']).trim().toLowerCase(); break; }
  }
  const body = rawText(node).replace(/^\n+|\n+$/g, '');
  if (!body.trim()) return '';
  const fence = fenceFor(body);
  return `${fence}${lang}\n${body}\n${fence}`;
}

function tableBlock(node, ctx) {
  const rows = [];
  const collect = (n) => {
    for (const c of n.children) {
      if (!isElement(c)) continue;
      if (c.tag === 'tr') rows.push(c);
      else if (c.tag === 'thead' || c.tag === 'tbody' || c.tag === 'tfoot') collect(c);
    }
  };
  collect(node);
  const grid = rows.map((tr) => tr.children.filter((c) => isElement(c) && (c.tag === 'td' || c.tag === 'th')).map((c) => {
    const t = collapse(c.children.map((x) => renderInline(x, ctx)).join(' '));
    // Hücre içi `|` tablo sınırı sanılmasın.
    return t.replace(/\|/g, '\\|').replace(/\n+/g, ' ');
  }));
  if (!grid.length) return '';
  const cols = Math.max(...grid.map((r) => r.length));
  if (!cols) return '';
  const pad = (r) => { const a = r.slice(); while (a.length < cols) a.push(''); return a; };
  const lines = [];
  // Başlık satırı: `<th>` varsa o, yoksa ilk satır (pipe tablo başlıksız olmaz).
  const headIdx = rows.findIndex((tr) => tr.children.some((c) => isElement(c) && c.tag === 'th'));
  const head = headIdx >= 0 ? grid[headIdx] : grid[0];
  lines.push(`| ${pad(head).join(' | ')} |`);
  lines.push(`| ${Array.from({ length: cols }, () => '---').join(' | ')} |`);
  for (let i = 0; i < grid.length; i++) {
    if (i === (headIdx >= 0 ? headIdx : 0)) continue;
    lines.push(`| ${pad(grid[i]).join(' | ')} |`);
  }
  return lines.join('\n');
}

function listBlock(node, ctx, depth) {
  const ordered = node.tag === 'ol';
  const items = node.children.filter((c) => isElement(c) && c.tag === 'li');
  if (!items.length) return '';
  const lines = [];
  let idx = ordered ? Number(node.attrs && node.attrs.start) || 1 : 1;
  for (const li of items) {
    const marker = ordered ? `${idx++}. ` : '- ';
    const indent = '  '.repeat(depth);
    let inline = '';
    const nested = [];
    for (const c of li.children) {
      if (isElement(c) && (c.tag === 'ul' || c.tag === 'ol')) { nested.push(listBlock(c, ctx, depth + 1)); continue; }
      if (isElement(c) && BLOCK_TAGS.has(c.tag) && c.tag !== 'p') { nested.push(blockOf(c, ctx, depth + 1)); continue; }
      inline += renderInline(c, ctx);
    }
    const text = collapse(inline).replace(/\n+/g, ' ');
    lines.push(indent + marker + text);
    for (const sub of nested) {
      if (!sub) continue;
      // İç blok, maddenin altına girintilenir.
      lines.push(sub.split('\n').map((l) => '  '.repeat(depth + 1) + l.replace(/\s+$/, '')).join('\n'));
    }
  }
  return lines.join('\n');
}

/** Tek bir ÖĞE'yi tek Markdown bloğuna çevirir (blok = boş satırla ayrılan parça). */
function blockOf(node, ctx, depth = 0) {
  if (!isElement(node)) return '';
  const tag = node.tag;
  if (NOISE_ALWAYS.has(tag) || isHidden(node)) return '';
  if (/^h[1-6]$/.test(tag)) {
    const t = collapse(node.children.map((c) => renderInline(c, ctx)).join(''));
    return t ? `${'#'.repeat(Number(tag[1]))} ${t}` : '';
  }
  if (tag === 'p') {
    return collapse(node.children.map((c) => renderInline(c, ctx)).join(''));
  }
  if (tag === 'pre') return preBlock(node, ctx);
  if (tag === 'table') return tableBlock(node, ctx);
  if (tag === 'ul' || tag === 'ol') return listBlock(node, ctx, depth);
  if (tag === 'hr') return '---';
  if (tag === 'blockquote') {
    const inner = blocksOf(node, ctx, depth).filter(Boolean);
    if (!inner.length) return '';
    return inner.join('\n\n').split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
  }
  if (tag === 'dl') return blocksOf(node, ctx, depth).filter(Boolean).join('\n\n');
  if (tag === 'figcaption') {
    const t = collapse(node.children.map((c) => renderInline(c, ctx)).join(''));
    return t ? `*${t}*` : '';
  }
  if (BLOCK_TAGS.has(tag)) {
    // Kapsayıcı (div/section/article/main/li/td…): içeriği bloklara açılır.
    return blocksOf(node, ctx, depth).filter(Boolean).join('\n\n');
  }
  return collapse(renderInline(node, ctx));
}

/**
 * blocksOf — bir düğümün çocuklarını blok listesine çevirir. HTML'de bir
 * `<div>` içinde doğrudan duran metin ("inline run") tek paragraf olur; blok
 * etiketleri kendi bloklarını üretir.
 */
function blocksOf(node, ctx, depth = 0) {
  const out = [];
  let inline = '';
  const flush = () => {
    const t = collapse(inline);
    inline = '';
    if (t) out.push(t);
  };
  for (const child of node.children) {
    if (!isElement(child)) { inline += child.text || ''; continue; }
    if (child.tag === 'br') { inline += '\n'; continue; }
    if (NOISE_ALWAYS.has(child.tag) || isHidden(child)) continue;
    if (BLOCK_TAGS.has(child.tag)) {
      flush();
      const b = blockOf(child, ctx, depth);
      if (b) out.push(b);
    } else {
      inline += renderInline(child, ctx);
    }
  }
  flush();
  return out;
}

/**
 * toMarkdown — bir düğüm ağacını Markdown'a çevirir. `baseUrl` verilirse
 * göreli bağlantılar mutlaklaşır.
 */
function toMarkdown(node, opts = {}) {
  const ctx = { baseUrl: opts.baseUrl || '' };
  return blocksOf(node, ctx).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ── kesme (truncation) güvenliği ────────────────────────────────────────
// Naif `slice(0, limit)` kod bloğunu ya da tabloyu ORTASINDAN keser; model
// yarım bir fence görür. Bloklar atomiktir: bir blok tavana sığmıyorsa
// ATLANIR, yarım bırakılmaz.

/** Markdown'ı boş satırla ayrılmış bloklara ayırır; fence'ler atomik kalır. */
function splitBlocks(md) {
  const lines = String(md || '').split('\n');
  const blocks = [];
  let buf = [];
  let fence = '';
  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      buf.push(line);
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) {
        fence = '';
        blocks.push(buf.join('\n'));
        buf = [];
      }
      continue;
    }
    if (fenceMatch) { if (buf.length) { blocks.push(buf.join('\n')); buf = []; } fence = fenceMatch[1]; buf.push(line); continue; }
    if (!line.trim()) { if (buf.length) { blocks.push(buf.join('\n')); buf = []; } continue; }
    buf.push(line);
  }
  if (buf.length) blocks.push(buf.join('\n'));
  return blocks;
}

/** Açık kalmış fence varsa kapatır: çıktıda dengesiz kod bloğu kalmaz. */
function balanceFences(md) {
  const lines = String(md || '').split('\n');
  let fence = '';
  for (const line of lines) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (!m) continue;
    if (!fence) fence = m[1];
    else if (m[1][0] === fence[0] && m[1].length >= fence.length) fence = '';
  }
  return fence ? `${md}\n${fence}` : md;
}

/**
 * clipMarkdown — tavana sığdırır. Dönen `truncated` dürüsttür: true ise
 * içerik gerçekten kesilmiştir (sessiz kesme yok).
 */
function clipMarkdown(md, maxChars) {
  const text = String(md || '');
  if (text.length <= maxChars) return { text, truncated: false };
  const blocks = splitBlocks(text);
  const kept = [];
  let len = 0;
  for (const b of blocks) {
    const add = b.length + (kept.length ? 2 : 0);
    if (len + add > maxChars) break;
    kept.push(b);
    len += add;
  }
  if (kept.length) {
    // Sarkan başlık bırakma: "## Başlık" tek başına (içeriği kesildiği için)
    // modele yarım bir bölüm gösterir; başlık ancak gövdesiyle anlamlıdır.
    while (kept.length && /^#{1,6}\s/.test(kept[kept.length - 1])) kept.pop();
  }
  if (kept.length) return { text: kept.join('\n\n'), truncated: true };
  // Tek blok tavanı aşıyor (dev kod bloğu): sert kesim, sonra fence dengelenir.
  return { text: balanceFences(text.slice(0, maxChars)).trimEnd(), truncated: true };
}

// ── dışa açılan boru hattı ──────────────────────────────────────────────

/** Belge düzeyinde (geri düşüş) metin: yalnız kod/piksel etiketleri atılır. */
function documentMarkdown(html, baseUrl) {
  const root = parseHtml(html);
  prune(root, 'doc');
  return toMarkdown(root, { baseUrl });
}

/** `<title>` içeriği (başlık yedek kaynağı). */
function titleOf(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim().slice(0, 300) : '';
}

/**
 * extractContent — asıl iş: gövdeyi seç, Markdown üret.
 *   { title, markdown, fallback, chars }
 * `fallback:true` → puanlama güvenemedi, tüm belge işlendi (içerik kaybı yok).
 */
function extractContent(html, opts = {}) {
  const src = String(html == null ? '' : html);
  const baseUrl = opts.baseUrl || '';
  const root = parseHtml(src);
  prune(root, 'main');
  annotate(root);

  const best = pickMain(root);
  const bestLen = best ? textOf(best).replace(/\s+/g, ' ').trim().length : 0;

  // Güvenli geri düşüş: seçilen gövde inandırıcı biçimde kısaysa tüm belge.
  // (SPA kabuğu, az metinli sayfa, puanlamanın yanlış dalı seçtiği durum.)
  const FALLBACK_MIN = Number(opts.fallbackMin) || 400;
  let node = best;
  let fallback = false;
  if (!best || bestLen < FALLBACK_MIN) {
    node = parseHtml(src);
    prune(node, 'doc');
    annotate(node);
    fallback = true;
  }

  const markdown = toMarkdown(node, { baseUrl });
  // Başlık: içerikteki ilk h1 → yoksa <title>.
  let title = '';
  const h1 = walkElements(node).find((n) => n.tag === 'h1');
  if (h1) title = collapse(h1.children.map((c) => renderInline(c, { baseUrl })).join(''));
  if (!title) title = titleOf(src);

  return { title, markdown, fallback, chars: markdown.length };
}

module.exports = {
  decodeEntities,
  parseHtml,
  walkElements,
  textOf,
  linkDensity,
  prune,
  annotate,
  scoreNodes,
  pickMain,
  toMarkdown,
  blocksOf,
  splitBlocks,
  balanceFences,
  clipMarkdown,
  documentMarkdown,
  titleOf,
  extractContent,
  resolveHref,
  isHidden,
  NOISE_ALWAYS,
  NOISE_MAIN,
  BLOCK_TAGS,
};
