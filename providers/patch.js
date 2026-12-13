// reMona — `patch` aracı (ANA SÜREÇ, saf metin katmanı).
//
// ajan döngüsü `tool/plugin/patch.ts` + `tool/patch.txt` eşi: model çok dosyalı
// değişikliği TEK bir yama metniyle gönderir; uygulama bağlama (context)
// eşleştirmeyle yapılır — "şu satırların arasında şunu şu yap" — birebir
// eski metin kopyalamak zorunda değildir (edit_file'ın zorlu kopyalama
// yükünü kaldırır).
//
// Biçim (ajan döngüsü ile aynı):
//
//   *** Begin Patch
//   *** Add File: yeni.js
//   +satır
//   *** Update File: mevcut.js
//   *** Move to: tasinan.js          (isteğe bağlı yeniden adlandırma)
//   @@ function adı():              (isteğe bağlı bölüm ipucu)
//    bağlam satırı
//   -silinen satır
//   +eklenen satır
//   *** Delete File: eski.js
//   *** End Patch
//
// Uygulama kuralları:
//   · ATOMİK: önce tüm bölümler doğrulanır (yol, varlık, bağlam eşleşmesi),
//     tek bir işlem tutmuyorsa HİÇBİRİ yazılmaz.
//   · Bağlam eşleştirme: eski satırlar (− ve bağlam) dosyada bulunur; bulunamazsa
//     akış halinde ilerleme denenir (bulduktan sonra bağlam kaydırılabilir),
//     o da olmazsa normalleştirme (tırnak/tire/satır sonu) denenir.
//   · Güvenlik: yollar çalışma alanı içinde olmalı (çağıran sandbox denetler),
//     dosya/ek tavanları uygulanır, anlık görüntü çağıran alır.
'use strict';

const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 100;
const MAX_HUNKS_PER_FILE = 200;
const MAX_LINES_PER_FILE = 20000;
// LCS hücre tavanı: sayım maliyeti satır SAYISIYLA değil, kırpma sonrası
// bloğun ALANIYLA büyür. Tavan aşılırsa sayım ÇAPA (patience) ayrıştırmasına
// geçer: iki tarafta da TEK kez geçen satırlar sabit nokta olur, aradaki
// bölgeler ayrı ayrı sayılır. Böylece iki uzak hunk'lı bir yama, aradaki on
// binlerce satırı "değişti" saymaz (12.664 satır sanılıyordu, gerçek 52).
const DIFF_CELL_BUDGET = 250000;
// Çapa ayrıştırmasının iniş derinliği: her adım bölgeleri küçültür; tavan
// yine aşılırsa kaba sayıma düşülsün diye sınırlı tutulur.
const DIFF_ANCHOR_DEPTH = 6;

// ── yardımcılar ────────────────────────────────────────────────────────────

const SMART_MAP = [
  [/[‘’‚‛]/g, "'"],
  [/[“”„‟]/g, '"'],
  [/[‐‑‒–—―−]/g, '-'],
  [/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' '],
];
function normalizeForMatch(v) {
  let out = String(v == null ? '' : v);
  for (const [re, to] of SMART_MAP) out = out.replace(re, to);
  return out;
}

// lines — CRLF/LF/CR ayrımı olmadan satır listesi (sonda boş satır üretmez).
function lines(text) {
  const s = String(text == null ? '' : text);
  const out = s.split(/\r\n|\n|\r/);
  if (out.length > 1 && out[out.length - 1] === '') out.pop();
  return out;
}

// splitLines — SON satır sonunu KORUYAN bölme (yama uygulaması bunu kullanır:
// dosya `…\n` ile bitiyorsa yama sonrası da bitmelidir, yoksa her yama
// gereksiz bir "dosya sonu değişti" farkı üretir).
function splitLines(text) {
  return String(text == null ? '' : text).split(/\r\n|\n|\r/);
}

function joinLines(arr) {
  return arr.length ? arr.join('\n') : '';
}

// ── ayrıştırma ─────────────────────────────────────────────────────────────

/**
 * parsePatch — yama metnini bölümlere ayırır.
 * Dönen: {ok:true, ops:[…]} | {ok:false, error:'…'}.
 * Bölüm: {type:'add'|'update'|'delete', path, movePath?, chunks:[…]}
 * add: {kind:'add', lines:[]}
 * update: {kind:'hunk', hint?, old:[], new:[]}
 */
function parsePatch(text) {
  const raw = String(text == null ? '' : text);
  if (Buffer.byteLength(raw, 'utf8') > MAX_PATCH_BYTES) {
    return { ok: false, error: `yama çok büyük (üst sınır ${MAX_PATCH_BYTES / 1024 / 1024} MiB)` };
  }
  const src = lines(raw).map((l) => l.replace(/\s+$/, ''));
  let i = 0;
  const find = (pred, from = 0) => {
    for (let k = from; k < src.length; k++) if (pred(src[k])) return k;
    return -1;
  };
  const start = find((l) => l.trim() === '*** Begin Patch');
  if (start < 0) return { ok: false, error: '*** Begin Patch başlığı eksik' };
  const end = find((l) => l.trim() === '*** End Patch', start + 1);
  if (end < 0) return { ok: false, error: '*** End Patch başlığı eksik' };
  i = start + 1;

  const ops = [];
  while (i < end) {
    const line = src[i];
    const head = /^\*\*\*\s+(Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line);
    if (!head) {
      if (!line.trim()) { i++; continue; }
      return { ok: false, error: `beklenmeyen satır ${i + 1}: ${line.slice(0, 80)}` };
    }
    const type = head[1].toLowerCase();
    const p = head[2];
    if (!p) return { ok: false, error: `dosya yolu boş (satır ${i + 1})` };
    if (ops.length >= MAX_FILES) return { ok: false, error: `çok fazla dosya (üst sınır ${MAX_FILES})` };
    i++;
    if (type === 'add') {
      const body = [];
      while (i < end && !/^\*\*\*\s+(Add|Update|Delete) File:/.test(src[i])) {
        if (!/^\*\*\*(Begin|End) Patch/.test(src[i])) {
          if (!src[i].startsWith('+')) {
            return { ok: false, error: `Add File "${p}": her satır "+" ile başlamalı (satır ${i + 1})` };
          }
          body.push(src[i].slice(1));
        }
        i++;
      }
      if (body.length > MAX_LINES_PER_FILE) return { ok: false, error: `"${p}" çok büyük` };
      ops.push({ type, path: p, chunks: [{ kind: 'add', lines: body }] });
      continue;
    }
    if (type === 'delete') {
      ops.push({ type, path: p, chunks: [] });
      continue;
    }
    // update
    let movePath = '';
    if (i < end && /^\*\*\*\s+Move to:\s*(.+?)\s*$/.test(src[i])) {
      movePath = /^\*\*\*\s+Move to:\s*(.+?)\s*$/.exec(src[i])[1];
      i++;
    }
    const chunks = [];
    let hint = '';
    let oldBuf = [];
    let newBuf = [];
    const flush = () => {
      if (oldBuf.length || newBuf.length) {
        chunks.push({ kind: 'hunk', hint, old: oldBuf, new: newBuf });
        if (chunks.length > MAX_HUNKS_PER_FILE) return false;
      }
      oldBuf = [];
      newBuf = [];
      hint = '';
      return true;
    };
    for (; i < end; i++) {
      const l = src[i];
      if (/^\*\*\*\s+(Add|Update|Delete) File:/.test(l) || /^\*\*\*\s+Move to:/.test(l)) break;
      if (/^\*\*\*(Begin|End) Patch/.test(l)) break;
      if (l.startsWith('@@')) {
        if (!flush()) return { ok: false, error: `"${p}" çok fazla hunk` };
        hint = l.slice(2).trim();
        continue;
      }
      if (l.startsWith('+')) { newBuf.push(l.slice(1)); continue; }
      if (l.startsWith('-')) { oldBuf.push(l.slice(1)); continue; }
      if (l.startsWith(' ')) { oldBuf.push(l.slice(1)); newBuf.push(l.slice(1)); continue; }
      if (!l.trim()) { oldBuf.push(''); newBuf.push(''); continue; } // boş bağlam satırı
      // Ön ek olmayan satır: bağlam olarak kabul et (ajan döngüsü `@@` ipucundan sonra
      // düz metin de yazar).
      oldBuf.push(l);
      newBuf.push(l);
    }
    if (!flush()) return { ok: false, error: `"${p}" çok fazla hunk` };
    if (!chunks.length) return { ok: false, error: `Update File "${p}": en az bir hunk gerekli` };
    ops.push({ type, path: p, movePath: movePath || undefined, chunks });
  }
  if (!ops.length) return { ok: false, error: 'yama içinde dosya işlemi yok' };
  return { ok: true, ops };
}

// ── bağlam eşleştirme ───────────────────────────────────────────────────────

// trimEdges — Baştaki/sondaki boş bağlam satırlarını at (eşleşmeyi zorlaştırır).
function trimEdges(oldLines) {
  let a = 0;
  let b = oldLines.length;
  while (a < b && !oldLines[a].trim()) a++;
  while (b > a && !oldLines[b - 1].trim()) b--;
  return { lines: oldLines.slice(a, b), skip: a };
}

// findSequence — needle dizisinin içinde geçtiği ilk indeksi döndürür;
// `strictStart` verilirse yalnız oradan sonrasına bakar.
function findSequence(hay, needle, from = 0) {
  if (!needle.length) return from;
  const limit = hay.length - needle.length;
  outer: for (let i = Math.max(0, from); i <= limit; i++) {
    for (let k = 0; k < needle.length; k++) {
      if (hay[i + k] !== needle[k]) continue outer;
    }
    return i;
  }
  return -1;
}

// applyChunks — bir dosyanın satırlarına chunk'ları uygular; döner:
// {ok:true, lines} | {ok:false, error}. `cursor` son eşleşmeden sonra ilerler
// (akış halinde ilerleme).
function applyChunks(original, chunks) {
  let cur = splitLines(original);
  let cursor = 0;
  let usedAlt = false;
  for (let ci = 0; ci < chunks.length; ci++) {
    const ch = chunks[ci];
    if (ch.kind === 'add') {
      cur = cur.concat(ch.lines);
      continue;
    }
    const { lines: needle, skip } = trimEdges(ch.old);
    if (!needle.length) { continue; }
    let at = findSequence(cur, needle, cursor);
    if (at < 0) at = findSequence(cur, needle, 0);
    if (at < 0) {
      // Normalize edilmiş eşleşme (tek tek karakter → dizinler korunur).
      const ncur = cur.map(normalizeForMatch);
      const nn = needle.map(normalizeForMatch);
      const na = findSequence(ncur, nn, cursor) >= 0 ? findSequence(ncur, nn, cursor) : findSequence(ncur, nn, 0);
      if (na >= 0) { at = na; usedAlt = true; }
    }
    if (at < 0) {
      return {
        ok: false,
        error: `hunk ${ci + 1} uyuşmadı${ch.hint ? ` (@@ ${ch.hint})` : ''} — aranan ${needle.length} satır dosyada bulunamadı`,
      };
    }
    cur = cur.slice(0, at).concat(ch.new, cur.slice(at + needle.length));
    cursor = at + ch.new.length + skip;
  }
  return { ok: true, lines: cur, usedAlt };
}

// countLines — sayım için satır listesi. Boş metin SIFIR satırdır: `lines`
// boş metni tek boş satır olarak döndürür (yama ayrıştırmasında işe yarar),
// sayımda ise yeni dosyaya sahte bir "−1" yazdırırdı.
function countLines(text) {
  const s = String(text == null ? '' : text);
  return s === '' ? [] : lines(s);
}

// diffStats — satır ekleme/silme. Ortak baş/son atılır, kalan blok LCS ile
// sayılır: iki AYRI noktadaki değişim "aradaki her satır da değişti" saymaz.
// Bu TEK sayaçtır: araç satırındaki +/− rozeti de, koşu alt bilgisindeki dosya
// başına sayı da buradan okur. Önceden iki ayrı uygulama vardı (bu dosyada
// baş/son-kırpma, revert.js'te LCS) ve aynı dosya için iki farklı sayı
// üretiyorlardı: 20 satırlık dosyada iki ayrı satır değişimi araç satırında
// +11/−11, alt bilgide +2/−2 görünüyordu.
function diffStats(before, after) {
  const a = countLines(before);
  const b = countLines(after);
  if (!a.length && !b.length) return { adds: 0, dels: 0 };
  return diffCounts(a, b, DIFF_ANCHOR_DEPTH);
}

// diffCounts — kırpılmış iki satır bloğunun ekleme/silme sayısı. Blok alanı
// tavana sığıyorsa tam LCS, sığmıyorsa çapa ayrıştırması (patienceAnchors).
function diffCounts(a, b, depth) {
  const min = Math.min(a.length, b.length);
  let head = 0;
  while (head < min && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < min - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const ar = head || tail ? a.slice(head, a.length - tail) : a;
  const br = head || tail ? b.slice(head, b.length - tail) : b;
  if (!ar.length) return { adds: br.length, dels: 0 };
  if (!br.length) return { adds: 0, dels: ar.length };
  if (ar.length * br.length <= DIFF_CELL_BUDGET) return lcsCounts(ar, br);
  if (depth <= 0) return { adds: br.length, dels: ar.length };
  const anchors = patienceAnchors(ar, br);
  if (!anchors.length) return { adds: br.length, dels: ar.length };
  let adds = 0;
  let dels = 0;
  let pa = 0;
  let pb = 0;
  for (const [ai, bi] of anchors) {
    const part = diffCounts(ar.slice(pa, ai), br.slice(pb, bi), depth - 1);
    adds += part.adds;
    dels += part.dels;
    pa = ai + 1;
    pb = bi + 1;
  }
  const last = diffCounts(ar.slice(pa), br.slice(pb), depth - 1);
  return { adds: adds + last.adds, dels: dels + last.dels };
}

// lcsCounts — yalnız UZUNLUK gerekiyor: iki satırlık LCS — bellek satır
// sayısıyla değil satır uzunluğuyla orantılı (iki Int32Array).
function lcsCounts(ar, br) {
  let prev = new Int32Array(br.length + 1);
  let cur = new Int32Array(br.length + 1);
  for (let i = 1; i <= ar.length; i++) {
    for (let j = 1; j <= br.length; j++) {
      cur[j] = ar[i - 1] === br[j - 1]
        ? prev[j - 1] + 1
        : (prev[j] >= cur[j - 1] ? prev[j] : cur[j - 1]);
    }
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  const common = prev[br.length];
  return { adds: br.length - common, dels: ar.length - common };
}

// patienceAnchors — iki tarafta da TEK kez geçen satırlar çapadır; artan sıra
// (LIS) korunur. Çapalar arasındaki bölgeler ayrı sayılır, böylece yamadaki
// iki uzak hunk arasında kalan metin "değişmedi" olarak kalır.
function patienceAnchors(a, b) {
  const countA = new Map();
  const countB = new Map();
  for (const line of a) countA.set(line, (countA.get(line) || 0) + 1);
  for (const line of b) countB.set(line, (countB.get(line) || 0) + 1);
  const atA = new Map();
  for (let i = 0; i < a.length; i++) {
    if (countA.get(a[i]) === 1 && countB.get(a[i]) === 1) atA.set(a[i], i);
  }
  if (!atA.size) return [];
  const cand = [];
  for (let j = 0; j < b.length; j++) {
    const i = atA.get(b[j]);
    if (i !== undefined) cand.push([i, j]);
  }
  if (!cand.length) return [];
  const tails = [];
  const from = new Int32Array(cand.length).fill(-1);
  for (let k = 0; k < cand.length; k++) {
    const v = cand[k][0];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cand[tails[mid]][0] < v) lo = mid + 1; else hi = mid;
    }
    if (lo > 0) from[k] = tails[lo - 1];
    tails[lo] = k;
  }
  const out = [];
  let k = tails[tails.length - 1];
  while (k >= 0) {
    out.push(cand[k]);
    k = from[k];
  }
  out.reverse();
  return out;
}

module.exports = {
  MAX_FILES,
  MAX_LINES_PER_FILE,
  DIFF_CELL_BUDGET,
  parsePatch,
  applyChunks,
  lines,
  splitLines,
  joinLines,
  diffStats,
  countLines,
  normalizeForMatch,
  findSequence,
};