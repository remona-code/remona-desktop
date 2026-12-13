// reMona — coder tur bağlamı: geçmiş + "devam" üreteci.
//
// Neden ayrı modül: coder koşuları (köprü dışı sağlayıcılarda) sunucu tarafında
// oturum TUTMAZ — modelin önceki turları görmesi tamamen istemcinin gönderdiği
// geçmişe bağlıdır. Eski davranış yalnız `content` alanı dolu mesajların son
// 8'ini yolluyordu. Durdurulan ya da hata ile biten koşularda metin yalnız
// `timeline` içinde kaldığı için o turlar bağlamdan TAMAMEN düşüyordu: model
// "devam" dendiğinde ne yaptığını bilmiyor, görevi baştan koşuyordu.
//
// Bu modül her turu METİN AYNASI + ARAÇ ÖZETİ olarak taşır; pencereyi mesaj
// sayısı yerine karakter bütçesiyle sınırlar (en yeni bağlam her zaman kalır).
// Saf fonksiyonlar — DOM/ağ yok, bu yüzden tools/agentctx-check.mjs ile
// doğrudan test edilir.

(function (root) {
  'use strict';

  const HISTORY_CHARS = 96000;  // tüm geçmiş için karakter bütçesi (~24k token)
  const TURN_CHARS = 16000;     // tek mesaj tavanı
  const DIGEST_TOOLS = 40;      // ayrıntılı araç izinde en çok kart
  const DIGEST_OUT = 200;       // kart başına sonuç önizlemesi (karakter)
  const CONTINUE_CHARS = 16000; // "devam" bağlamı tavanı
  const ARG_KEYS = ['path', 'file', 'file_path', 'command', 'cmd', 'pattern', 'query', 'url', 'glob', 'name', 'task'];

  // contentText — content düz metin ya da parça dizisi olabilir (web'den
  // çekilen görselli kayıtlar); app.js'teki contentText ile aynı indirgeme.
  function textOf(c) {
    if (Array.isArray(c)) {
      return c.map((p) => (p && typeof p === 'object' ? (p.text || '') : String(p || ''))).filter(Boolean).join('\n');
    }
    return String(c == null ? '' : c);
  }

  function oneLine(s, max) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max) + '…' : t;
  }

  // clipMiddle — tek mesaj tavanı aşılırsa baş ve son korunur: cevabın girişi
  // (anlama) ve sonuç/araç özeti (yapılan iş) ikisi de bağlamda kalır.
  function clipMiddle(s, max) {
    const str = String(s == null ? '' : s);
    if (str.length <= max) return str;
    const head = Math.floor(max * 0.6);
    const tail = Math.max(0, max - head);
    return str.slice(0, head) + '\n… (orta kısım kısaltıldı) …\n' + str.slice(-tail);
  }

  // turnText — turun metin aynası: content doluysa o; değilse zaman
  // çizelgesindeki metin parçaları (durdurulan koşuda content hiç dolmaz).
  function turnText(m) {
    const direct = textOf(m && m.content).trim();
    if (direct) return direct;
    return ((m && m.timeline) || [])
      .filter((x) => x.kind === 'text' && x.text)
      .map((x) => x.text).join('\n\n').trim();
  }

  function toolItems(m) {
    return ((m && m.timeline) || []).filter((x) => x.kind === 'tool' && x.name);
  }

  // toolCountLine — eski turlar için kısa imza: hangi araç kaç kez çalıştı.
  function toolCountLine(m) {
    const tools = toolItems(m);
    if (!tools.length) return '';
    const counts = new Map();
    for (const t of tools) counts.set(t.name, (counts.get(t.name) || 0) + 1);
    return '[araçlar: ' + [...counts].map(([n, c]) => n + (c > 1 ? ' ×' + c : '')).join(', ') + ']';
  }

  // toolHint — çağrının okunur argüman özeti (path=…, command=…).
  function toolHint(item) {
    let j = item && item.args;
    if (typeof j === 'string') {
      try { j = JSON.parse(j); } catch { j = null; }
    }
    if (j && typeof j === 'object') {
      const parts = [];
      for (const k of ARG_KEYS) {
        if (typeof j[k] === 'string' && j[k]) parts.push(k + '=' + oneLine(j[k], 120));
        if (parts.length >= 2) break;
      }
      if (parts.length) return '(' + parts.join(', ') + ')';
    }
    const raw = typeof j === 'string' ? j : String((item && item.args) || '');
    return raw ? '(' + oneLine(raw, 120) + ')' : '';
  }

  // toolTrace — turda çalışan araçların ayrıntılı izi (ad + argüman + kısa
  // sonuç). "Devam" isteğinde modelin kaldığı yeri bilmesi bu izden gelir.
  function toolTrace(m, opts) {
    const o = opts || {};
    const maxTools = Number(o.maxTools) > 0 ? Number(o.maxTools) : DIGEST_TOOLS;
    const outChars = Number(o.outChars) > 0 ? Number(o.outChars) : DIGEST_OUT;
    const tools = toolItems(m).slice(-maxTools);
    if (!tools.length) return '';
    const lines = tools.map((t) => {
      const stat = t.status === 'err' ? 'HATA' : (t.status === 'ok' ? 'ok' : '');
      const head = oneLine(t.output || t.display || '', outChars);
      return '- ' + t.name + toolHint(t) + (stat ? ' → ' + stat : '') + (head ? ': ' + head : '');
    });
    return '[bu turda çalışan araçlar (eskiden yeniye):\n' + lines.join('\n') + ']';
  }

  function attachmentsNote(m) {
    const atts = Array.isArray(m && m.attachments) ? m.attachments : [];
    const names = atts.map((a) => String((a && (a.name || a.id)) || '')).filter(Boolean);
    return names.length ? '[ekler: ' + names.join(', ') + ']' : '';
  }

  // mergeSameRole — ardışık aynı-rol mesajları TEK mesaja indirir: kutular
  // arasında içeriksiz düşen turlar (ör. 429 ile boş kalan yanıt) "user user"
  // ya da "assistant assistant" dizisi bırakır; Messages gibi katı
  // roller-değişmeli uçlar bunu 400 ile reddeder. Birleşen grupta `src` EN
  // YENİ turun kaynağıdır (araç izi son turdan alınır).
  function mergeSameRole(rows) {
    const out = [];
    for (const r of rows) {
      const last = out[out.length - 1];
      if (last && last.role === r.role) {
        last.content += '\n\n' + r.content;
        if (r.src) last.src = r.src;
        continue;
      }
      out.push({ role: r.role, content: r.content, src: r.src });
    }
    return out;
  }

  // buildHistory — önceki turları görev sırasına göre bağlama çevirir.
  // Sözleşme (runAgent): son kullanıcı mesajı bu koşunun GÖREVİDİR; `task`
  // alanıyla ayrıca gider, tarihçeye konmaz. En yeni asistan turu ayrıntılı
  // araç izini de taşır; bütçe dolduğunda ESKİ turlar kırpılır.
  function buildHistory(messages, opts) {
    const o = opts || {};
    const budget = Number(o.budgetChars) > 0 ? Number(o.budgetChars) : HISTORY_CHARS;
    const turnCap = Number(o.turnChars) > 0 ? Number(o.turnChars) : TURN_CHARS;
    const rows = [];
    for (const m of Array.isArray(messages) ? messages : []) {
      if (!m || m === o.exclude) continue;
      if (m.meta && m.meta.consumed) continue; // web aynasında gösterilen kopya
      if (m.role === 'user') {
        const text = textOf(m.content).trim();
        const note = attachmentsNote(m);
        if (!text && !note) continue;
        rows.push({ role: 'user', content: text && note ? text + '\n' + note : (text || note) });
        continue;
      }
      if (m.role !== 'assistant') continue;
      const content = [turnText(m), toolCountLine(m)].filter(Boolean).join('\n\n');
      if (!content) continue;
      rows.push({ role: 'assistant', content, src: m });
    }
    if (rows.length && rows[rows.length - 1].role === 'user') rows.pop(); // görev
    const merged = mergeSameRole(rows);
    for (let i = merged.length - 1; i >= 0; i--) {
      if (merged[i].role !== 'assistant') continue;
      const trace = toolTrace(merged[i].src);
      if (trace) merged[i].content += '\n\n' + trace;
      break;
    }
    const out = [];
    let used = 0;
    for (let i = merged.length - 1; i >= 0; i--) {
      const c = clipMiddle(merged[i].content, turnCap);
      if (out.length && used + c.length > budget) break; // en az bir mesaj kalır
      used += c.length;
      out.push({ role: merged[i].role, content: c });
    }
    out.reverse();
    return out;
  }

  // continueContext — durdurulan/kesilen koşunun kısmi işini modele geri verir:
  // yazılmış metin + araç izi (sonuç önizlemeleriyle). Boş tur → ''.
  function continueContext(m, opts) {
    const o = opts || {};
    const budget = Number(o.budgetChars) > 0 ? Number(o.budgetChars) : CONTINUE_CHARS;
    const parts = [turnText(m), toolTrace(m, { maxTools: 60, outChars: 160 })].filter(Boolean);
    return parts.length ? clipMiddle(parts.join('\n\n'), budget) : '';
  }

  const api = {
    HISTORY_CHARS, TURN_CHARS, DIGEST_TOOLS, DIGEST_OUT, CONTINUE_CHARS,
    textOf, oneLine, clipMiddle, turnText, toolCountLine, toolTrace, buildHistory, continueContext,
  };
  if (root) root.RemonaAgentCtx = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
