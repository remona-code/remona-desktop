// Araç çağrısı zarfı çözümleyicisi (masaüstü istemcisi).
//
// Köprü, canlı akışta `<<<TOOL_CALL>>> ... <<<END_TOOL_CALL>>>` bloklarını
// ayıklayıp olaylara çevirir; ama modeller bazen BAŞKA biçimlerde de araç
// çağrısı yazar (tek açılı `<tool_call>`, `[TOOL_CALL]`, `<|tool_call|>`,
// araç-şekilli ```json çitleri, Chat Completions sarmalı `{"tool_calls":[…]}`) ve bu
// bloklar ham metin gibi görünür. Bu modül her iki durumu da kapsar:
//  - çekilen/geçmiş mesajlar ilk render'da metin + araç kartlarına ayrılır,
//  - canlı akışta da tamamlanan zarflar karta dönüşür (absorbTimeline).
// Köprüdeki Go ayrıştırıcısıyla aynı tolerans: 2-4 köşeli parantez, çitler,
// düz (flat) yükler. Ayrıştırılamayan/kapanmamış blok ham metin kalır
// (veri kaybı yok).
//
// İkinci iş: yarıda kalan (henüz kapanmamış) bir yazma komutunun argüman
// JSON'undan `path`/`content` gibi alanları İLERLEYİCİ biçimde çıkarmak —
// böylece model dosyayı yazarken içerik canlı görünebilir.

(function (root) {
  'use strict';

  // Kanonik aile: <<<TOOL_CALL>>> … <<<END_TOOL_CALL>>> (2-4 köşeli parantez)
  const CANON_OPEN = /<{2,4}TOOL_CALL>{2,4}/;
  const CANON_CLOSE = /<{2,4}END_TOOL_CALL>{2,4}/;
  // Tek açılı XML benzeri: <tool_call …>, <tool_calls …>
  const ANGLE_OPEN = /<(tool_calls?)\b[^>]*>/i;
  // Köşeli parantez: [TOOL_CALL] … [/TOOL_CALL]
  const BRACKET_OPEN = /\[(TOOL_CALLS?)\]/i;
  // Özel-token biçimi: <|tool_call|> … <|/tool_call|>
  const PIPE_OPEN = /<\|tool_calls?\|>/i;
  // Araç-şekilli kod çiti ```json / ```tool_call / ```
  const FENCE_RE = /```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)```/;
  const XML_CHILD = /<tool_call\b[^>]*>([\s\S]*?)<\/tool_call>/gi;

  const NAME_KEYS = ['name', 'tool', 'tool_name', 'function', 'function_name'];
  const ARG_KEYS = ['arguments', 'parameters', 'args', 'params', 'input'];
  // Çit içindeki yükün araç çağrısı sayılabileceği diller.
  const TOOLISH_LANGS = ['', 'json', 'jsonc', 'tool', 'tool_call', 'tool_calls', 'tools', 'function', 'function_call'];

  // ── JSON string okuyucusu ────────────────────────────────────────────────
  // i, açılış tırnağından SONRAKİ indekstir. Yarım kalan dizilerde de
  // çalışır: tamamlanmamış \u kaçışı veya buffer sonu "complete:false" döner.
  function readJSONString(src, i) {
    let out = '';
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '\\') {
        const n = src[i + 1];
        if (n === undefined) return { value: out, complete: false, end: i };
        switch (n) {
          case 'n': out += '\n'; i += 1; break;
          case 't': out += '\t'; i += 1; break;
          case 'r': out += '\r'; i += 1; break;
          case 'b': out += '\b'; i += 1; break;
          case 'f': out += '\f'; i += 1; break;
          case '"': out += '"'; i += 1; break;
          case '\\': out += '\\'; i += 1; break;
          case '/': out += '/'; i += 1; break;
          case 'u': {
            const hex = src.slice(i + 2, i + 6);
            if (hex.length < 4) return { value: out, complete: false, end: i };
            const code = parseInt(hex, 16);
            if (isNaN(code)) { out += 'u'; i += 1; break; }
            out += String.fromCharCode(code);
            i += 5;
            break;
          }
          default: out += n; i += 1;
        }
        continue;
      }
      if (c === '"') return { value: out, complete: true, end: i };
      out += c;
    }
    return { value: out, complete: false, end: src.length };
  }

  // Dengeli { } / [ ] bloğunun kapanış indeksi; dizi/sözdizimi farkındadır.
  // Bulunamazsa -1.
  function balancedEnd(src, start) {
    const open = src[start];
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < src.length; i++) {
      const c = src[i];
      if (esc) { esc = false; continue; }
      if (inStr) {
        if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') { inStr = true; continue; }
      if (c === open) depth++;
      else if (c === close) {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  // ── Gövde çözümleme ─────────────────────────────────────────────────────

  function stripFences(s) {
    let t = String(s == null ? '' : s).trim();
    t = t.replace(/^```[a-zA-Z0-9_-]*[ \t]*\r?\n?/, '').replace(/\r?\n?```[ \t]*$/, '');
    return t.trim();
  }

  function tryJSON(s) {
    try { return JSON.parse(s); } catch { return null; }
  }

  function stringAt(src, keys) {
    for (const k of keys) {
      const re = new RegExp('"' + k + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"');
      const m = re.exec(src);
      if (m) {
        try { return JSON.parse('"' + m[1] + '"'); } catch { return m[1]; }
      }
    }
    return '';
  }

  // Argüman değerini ham JSON metni olarak çıkarır (dengeli tarama).
  function rawObjectAt(src, keys) {
    for (const k of keys) {
      const ki = src.indexOf('"' + k + '"');
      if (ki < 0) continue;
      let i = ki + k.length + 2;
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src[i] !== ':') continue;
      i++;
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src[i] === '"') {
        const r = readJSONString(src, i + 1);
        if (r.complete) {
          const parsed = tryJSON(r.value);
          if (parsed && typeof parsed === 'object') return JSON.stringify(parsed);
          return r.value;
        }
        continue;
      }
      if (src[i] === '{' || src[i] === '[') {
        const end = balancedEnd(src, i);
        if (end > i) {
          const raw = src.slice(i, end + 1);
          const parsed = tryJSON(raw);
          return parsed && typeof parsed === 'object' ? JSON.stringify(parsed) : raw;
        }
      }
    }
    return null;
  }

  // Tek bir yük nesnesini {name, args} çağrısına indirger; araç çağrısı
  // değilse null. Chat Completions sarmalı ({"type":"function","function":{…}}),
  // düz yükler ({"tool":"bash","command":"…"}) ve isim+argüman çiftleri.
  function normalizeCall(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const fn = (obj.function && typeof obj.function === 'object' && !Array.isArray(obj.function)) ? obj.function
      : (obj.tool && typeof obj.tool === 'object' && !Array.isArray(obj.tool)) ? obj.tool
      : null;
    const src = fn || obj;

    let name = '';
    for (const k of NAME_KEYS) {
      const v = src[k];
      if (typeof v === 'string' && v) { name = v; break; }
      if (v && typeof v === 'object' && typeof v.name === 'string' && v.name) { name = v.name; break; }
    }
    if (!name) return null;

    for (const k of ARG_KEYS) {
      if (!(k in src)) continue;
      const v = src[k];
      if (v && typeof v === 'object') return { name, args: JSON.stringify(v) };
      if (typeof v === 'string') {
        const parsed = tryJSON(v);
        if (parsed && typeof parsed === 'object') return { name, args: JSON.stringify(parsed) };
        return { name, args: v };
      }
    }
    // Düz (flat) yük: isim anahtarları dışındaki her şey argüman sayılır.
    const rest = {};
    for (const k of Object.keys(src)) {
      if (NAME_KEYS.indexOf(k) >= 0) continue;
      rest[k] = src[k];
    }
    return { name, args: JSON.stringify(rest) };
  }

  // Bir zarf gövdesinden 0..N araç çağrısı çıkarır. Sıra: JSON (dizi,
  // {"tool_calls":[…]} sarmalı, tekil yük) → <tool_call> çocukları → serbest
  // metin taraması (isim + dengeli argüman bloğu).
  // Katı JSON.parse düşerse: gövdenin ardındaki fazladan '}' (ya da baştaki/
  // sondaki düz metin) yüzünden reddedilen yükü ilk dengeli nesneye kırpıp
  // yeniden dene. Çevreleyen fazlalık yoksa null döner (katı yol zaten denendi).
  function salvageJSONObject(src) {
    const start = src.indexOf('{');
    if (start < 0) return null;
    const end = balancedEnd(src, start);
    if (end < 0) return null;
    if (start === 0 && end === src.length - 1) return null;
    return src.slice(start, end + 1);
  }

  function parseBodyMulti(rawBody) {
    const body = stripFences(rawBody);

    let obj = tryJSON(body);
    if (!obj) {
      // XML çocukları kurtarmadan ÖNCE gelir: <tool_calls> gövdesindeki ilk
      // {...} nesnesi tek başına geçerli olabilir, ama doğru cevap çocukların
      // tümüdür (kurtarma aksi hâlde ilk çocukta durur).
      const children = toolCallsFromXMLChildren(body);
      if (children.length) return children;
      const salvaged = salvageJSONObject(body);
      if (salvaged) obj = tryJSON(salvaged);
    }
    if (obj) {
      const list = [];
      const push = (o) => { const c = normalizeCall(o); if (c) list.push(c); };
      if (Array.isArray(obj)) obj.forEach(push);
      else {
        const tc = obj.tool_calls || obj.tool_call || obj.function_call;
        if (tc) (Array.isArray(tc) ? tc : [tc]).forEach(push);
        else push(obj);
      }
      return list;
    }

    const children = toolCallsFromXMLChildren(body);
    if (children.length) return children;

    const name = stringAt(body, NAME_KEYS);
    if (!name) return [];
    const args = rawObjectAt(body, ARG_KEYS);
    return [{ name, args: args == null ? '{}' : args, raw: body }];
  }

  // <tool_calls> gövdesindeki <tool_call>…</tool_call> çocuklarını çözer.
  function toolCallsFromXMLChildren(body) {
    const out = [];
    XML_CHILD.lastIndex = 0;
    let m;
    while ((m = XML_CHILD.exec(body))) {
      const inner = stripFences(m[1]);
      const obj = tryJSON(inner);
      if (Array.isArray(obj)) {
        obj.forEach((o) => { const c = normalizeCall(o); if (c) out.push(c); });
        continue;
      }
      if (obj) {
        const c = normalizeCall(obj);
        if (c) out.push(c);
        continue;
      }
      const name = stringAt(inner, NAME_KEYS);
      if (!name) continue;
      const args = rawObjectAt(inner, ARG_KEYS);
      out.push({ name, args: args == null ? '{}' : args, raw: inner });
    }
    return out;
  }

  // Çit gövdesi GERÇEKTEN araç çağrısına benziyor mu? (yanlış pozitif
  // savunması: normal bir örnek JSON'u karta çevirmeyelim). Güçlü sinyaller:
  // tool_calls/tool_call/function_call anahtarı, function:{name,…} sarmalı ya
  // da isim + argüman anahtarı ÇİFTİ.
  function looksToolish(obj) {
    if (Array.isArray(obj)) return obj.length > 0 && obj.every((o) => !!normalizeCall(o));
    if (!obj || typeof obj !== 'object') return false;
    if (obj.tool_calls || obj.tool_call || obj.function_call) return true;
    const src = (obj.function && typeof obj.function === 'object') ? obj.function : obj;
    const c = normalizeCall(obj);
    if (!c) return false;
    return ARG_KEYS.some((k) => k in src);
  }

  // ```json / ```tool_call çiti (zarf DIŞINDA duran yük) → araç çağrıları.
  function toolCallsFromFenced(lang, body) {
    if (TOOLISH_LANGS.indexOf(String(lang || '').toLowerCase()) < 0) return [];
    const trimmed = String(body || '').trim();
    if (!trimmed) return [];
    const obj = tryJSON(trimmed);
    if (obj) return looksToolish(obj) ? parseBodyMulti(trimmed) : [];
    const children = toolCallsFromXMLChildren(trimmed);
    return children;
  }

  // Satır BAŞINDA duran çıplak JSON yükü: model bazen araç çağrısını ne zarf
  // ne çit ile sarar, düpedüz `{"name":…,"arguments":{…}}` yazar. Yanlış
  // pozitif savunması: yalnızca (a) satırın başında başlayan, (b) dengeli ve
  // JSON'a çözülen, (c) araç-şekilli (isim + argüman çifti ya da
  // tool_calls/function sarmalı) bloklar yakalanır.
  const BARE_JSON_LINE = /^[ \t]*([\[{])/gm;
  function bareJsonCandidate(src) {
    if (src.indexOf('"name"') < 0 && src.indexOf('"tool_calls"') < 0 && src.indexOf('"arguments"') < 0 && src.indexOf('"parameters"') < 0) {
      return null;
    }
    BARE_JSON_LINE.lastIndex = 0;
    let m;
    while ((m = BARE_JSON_LINE.exec(src))) {
      const start = m.index + m[0].length - 1; // açılış karakterinin indeksi
      const end = balancedEnd(src, start);
      if (end < 0) continue; // kapanmamış (canlı akış): ham kalır
      const slice = src.slice(start, end + 1);
      const obj = tryJSON(slice);
      if (!obj || !looksToolish(obj)) continue;
      const calls = parseBodyMulti(slice);
      if (!calls.length) continue;
      return { kind: 'json', index: start, len: slice.length, calls };
    }
    return null;
  }

  // ── Genel API ────────────────────────────────────────────────────────────

  // rest içindeki EN ERKEN aday başlangıcı: kanonik zarf, XML benzeri etiket,
  // köşeli parantez, özel-token ya da araç-şekilli kod çiti.
  function nextCandidate(rest) {
    const cands = [];
    let m = CANON_OPEN.exec(rest);
    if (m) cands.push({ kind: 'canon', index: m.index, len: m[0].length });
    m = ANGLE_OPEN.exec(rest);
    if (m) cands.push({ kind: 'angle', tag: m[1], index: m.index, len: m[0].length });
    m = BRACKET_OPEN.exec(rest);
    if (m) cands.push({ kind: 'bracket', tag: m[1], index: m.index, len: m[0].length });
    m = PIPE_OPEN.exec(rest);
    if (m) cands.push({ kind: 'pipe', index: m.index, len: m[0].length });
    m = FENCE_RE.exec(rest);
    if (m) cands.push({ kind: 'fence', lang: m[1], body: m[2], index: m.index, len: m[0].length });
    const bj = bareJsonCandidate(rest);
    if (bj) cands.push(bj);
    if (!cands.length) return null;
    cands.sort((a, b) => a.index - b.index);
    return cands[0];
  }

  // Adayın kapanış işaretini arar. Döner: { index, text } — yoksa null
  // (kapanmamış blok canlı akışta hâlâ yazılıyor olabilir; ham kalır).
  function findClose(cand, afterOpen) {
    let m;
    switch (cand.kind) {
      case 'canon':
        m = CANON_CLOSE.exec(afterOpen);
        return m ? { index: m.index, text: m[0] } : null;
      case 'angle': {
        const re = new RegExp('</' + String(cand.tag).replace(/[^a-z_]/gi, '') + '\\s*>', 'i');
        m = re.exec(afterOpen);
        return m ? { index: m.index, text: m[0] } : null;
      }
      case 'bracket': {
        const re = new RegExp('\\[/' + String(cand.tag).replace(/[^a-z_]/gi, '') + '\\]', 'i');
        m = re.exec(afterOpen);
        return m ? { index: m.index, text: m[0] } : null;
      }
      case 'pipe': {
        m = /<\|\/?tool_calls?\|>/i.exec(afterOpen);
        return m ? { index: m.index, text: m[0] } : null;
      }
      default:
        return null;
    }
  }

  // ── kontrol çağrıları (finish / subagents) ──────────────────────────────
  //
  // Bu ikisi ARAÇ DEĞİLDİR: `finish` koşuyu bitirir ve `summary` alanı modelin
  // NİHAİ CEVABIDIR — araç kartı olarak değil, düz metin olarak gösterilir
  // (çekilen web kayıtlarında ham `<<<TOOL_CALL>>>{"name":"finish"…}` bloğu
  // görünüyordu ve cevap hiç okunmuyordu). `subagents` ise yerel akışta
  // kartlarla temsil edilir; çekilen kopyada yeniden çizilmez.

  function flattenValueText(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.map(flattenValueText).filter(Boolean).join('\n');
    if (typeof v === 'object') {
      return Object.keys(v).sort()
        .map((k) => { const t = flattenValueText(v[k]); return t ? k + ': ' + t : ''; })
        .filter(Boolean).join('\n');
    }
    return '';
  }

  // Bozuk JSON gövdesinden okunabilir metin kurtarır (köprüdeki
  // salvageSummaryText ile aynı fikir).
  function salvageArgsText(args) {
    let s = String(args || '');
    const i = s.indexOf('"summary"');
    if (i >= 0) s = s.slice(i + '"summary"'.length).replace(/^\s*:\s*/, '');
    s = s.replace(/[{}[\]"]/g, '\n').replace(/,/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, ' ');
    return s.split('\n')
      .map((x) => x.trim().replace(/^[:,]\s*/, ''))
      .filter(Boolean)
      .slice(0, 40)
      .join('\n');
  }

  // Kontrol çağrısını parçalara çevirir: finish → metin (özet), subagents → yok.
  // null: normal araç (kart çizilir).
  function controlSegments(call) {
    const name = String((call && call.name) || '').trim().toLowerCase();
    if (name === 'subagents') return [];
    if (name !== 'finish') return null;
    let obj = null;
    if (call.args && typeof call.args === 'object') obj = call.args;
    else { try { obj = JSON.parse(call.args); } catch { obj = null; } }
    const sum = obj ? obj.summary : null;
    if (typeof sum === 'string' && sum.trim()) return [{ kind: 'text', text: sum.trim() }];
    const flat = flattenValueText(sum);
    if (flat) return [{ kind: 'text', text: flat }];
    const salv = typeof call.args === 'string' ? salvageArgsText(call.args) : '';
    return salv ? [{ kind: 'text', text: salv }] : [];
  }

  // Kayıtlı/çekilen zaman çizelgelerinde kontrol çağrıları araç kartı olarak
  // kalmış olabilir (eski kayıtlar ya da web aynasından çekilen kopya):
  // finish → nihai cevap metni, subagents → düşürülür. Değişiklik olduysa true.
  function normalizeControlCards(timeline) {
    if (!Array.isArray(timeline) || !timeline.length) return false;
    let changed = false;
    for (let i = 0; i < timeline.length; i++) {
      const p = timeline[i];
      if (!p || p.kind !== 'tool') continue;
      const name = String(p.name || '').trim().toLowerCase();
      if (name !== 'finish' && name !== 'subagents') continue;
      changed = true;
      const seg = name === 'finish' ? controlSegments({ name, args: p.args })[0] : null;
      const summary = seg && seg.text ? seg.text : '';
      if (summary) timeline[i] = { kind: 'text', text: summary };
      else { timeline.splice(i, 1); i--; }
    }
    return changed;
  }

  // Metni sıralı parçalara böler: {kind:'text', text} | {kind:'tool', name, args, raw}.
  // Ayrıştırılamayan/kapanmamış bloklar ham metin olarak kalır.
  // Dönen dizide `controlHandled` işareti: kontrol çağrısı çözüldü ama araç
  // parçası üretmedi (çağıran "değişiklik yok" sanıp ham metni basmasın).
  function splitEnvelopes(text) {
    const src = String(text == null ? '' : text);
    const segs = [];
    let rest = src;
    let textRun = '';
    let controlHandled = false;
    const flushText = () => { if (textRun) { segs.push({ kind: 'text', text: textRun }); textRun = ''; } };
    const pushCall = (c, rawFallback) => {
      const ctrl = controlSegments(c);
      if (ctrl) {
        controlHandled = true;
        ctrl.forEach((s) => segs.push(s));
        return;
      }
      segs.push({ kind: 'tool', name: c.name, args: c.args, raw: String((c.raw || rawFallback || '')).trim() });
    };

    for (;;) {
      const cand = nextCandidate(rest);
      if (!cand) break;
      const before = rest.slice(0, cand.index);

      if (cand.kind === 'fence') {
        const calls = toolCallsFromFenced(cand.lang, cand.body);
        if (calls.length) {
          textRun += before;
          flushText();
          calls.forEach((c) => pushCall(c, ''));
          rest = rest.slice(cand.index + cand.len);
        } else {
          // Araç-şekilli değil. Burada iki şey birden doğru olmalı:
          //
          //  (a) Çitin GÖVDESİNDE gömülü bir zarf varsa bulunmaya devam et
          //      (```json içinde <<<TOOL_CALL>>> — gerçek bir kullanım).
          //  (b) Gövde zarf içermiyorsa çitin tamamını tüket ve —kritik—
          //      hemen ardından gelen düz çitleri de AYNI TURDA tüket.
          //
          // Neden (b) şart: nextCandidate(rest) her turda kalanın BAŞINDAN
          // tarıyor ve rest = rest.slice(...) kalanın tamamını kopyalıyor.
          // Kod bloklarından oluşan bir belgede her turda tam kopya + tam
          // tarama = O(n²); 1 MB düz çit ~30 sn CPU yiyordu (ölçüldü).
          // Düz çitleri toplu tüketerek tipik durumda doğrusal tarama
          // yapıyoruz. İç içe zarf taşıyan çit (a) eski yola döner.
          let consumed = 0;
          let probe = rest;
          for (;;) {
            // Çitler arasındaki boşluk/yeni satırlar da tüketilmeli, yoksa
            // bir sonraki çit 0. indiste olmaz ve toplu tüketme tek
            // çitte durur.
            const ws = /^\s*/.exec(probe)[0].length;
            const f = FENCE_RE.exec(probe.slice(ws));
            if (!f || f.index !== 0) break;
            const body = f[2] || '';
            const nested =
              CANON_OPEN.test(body) || ANGLE_OPEN.test(body) ||
              BRACKET_OPEN.test(body) || PIPE_OPEN.test(body);
            const toolish = !nested && toolCallsFromFenced(f[1], body).length > 0;
            if (nested || toolish) break; // bunu dış döngü bıraksın
            consumed += ws + f[0].length;
            probe = probe.slice(ws + f[0].length);
          }
          if (consumed > 0) {
            textRun += rest.slice(0, consumed);
            rest = rest.slice(consumed);
            continue;
          }
          const headerLen = Math.max(0, cand.len - String(cand.body || '').length - 3); // ```dil\n
          const body = String(cand.body || '');
          const hasNestedEnvelope =
            CANON_OPEN.test(body) ||
            ANGLE_OPEN.test(body) ||
            BRACKET_OPEN.test(body) ||
            PIPE_OPEN.test(body);
          const consume = hasNestedEnvelope
            ? Math.max(0, headerLen)
            : Math.max(0, Math.min(cand.len, rest.length - cand.index));
          textRun += rest.slice(0, cand.index + consume);
          rest = rest.slice(cand.index + consume);
        }
        continue;
      }

      if (cand.kind === 'json') {
        // Çıplak (zarfsız/çitsiz) araç yükü — satır başında, tam ve araç-şekilli.
        textRun += before;
        flushText();
        cand.calls.forEach((c) => pushCall(c, ''));
        rest = rest.slice(cand.index + cand.len);
        continue;
      }

      const afterOpen = rest.slice(cand.index + cand.len);
      const close = findClose(cand, afterOpen);
      if (!close) {
        // Kapanmamış blok (canlı akışta hâlâ yazılıyor olabilir): ham kalır.
        textRun += rest.slice(cand.index);
        rest = '';
        break;
      }
      const raw = afterOpen.slice(0, close.index);
      const calls = parseBodyMulti(raw);
      if (calls.length) {
        textRun += before;
        flushText();
        calls.forEach((c) => pushCall(c, raw));
      } else {
        // Köprüdeki "görünür metin olarak bırak" politikasıyla aynı.
        textRun += rest.slice(0, cand.index + cand.len) + raw + close.text;
      }
      rest = afterOpen.slice(close.index + close.text.length);
    }

    textRun += rest;
    flushText();
    const out = segs.filter((s) => s.kind === 'tool' || (s.text && s.text.trim() !== ''));
    if (controlHandled) out.controlHandled = true;
    return out;
  }

  // Canlı zaman çizelgesini "em": metin parçalarındaki tamamlanmış zarfları
  // araç kartlarına çevirir (üretim sırası korunur). Metin parçaları
  // BİRLEŞTİRİLMEZ — parça sınırları düşünce bloklarını ayırır.
  // Döner: { timeline, changed } — changed=false ise girdi değişmedi.
  let absorbSeq = 0;
  function absorbTimeline(timeline) {
    if (!Array.isArray(timeline) || !timeline.length) return { timeline, changed: false };
    let changed = false;
    const out = [];
    for (const p of timeline) {
      if (!p || p.kind !== 'text' || !p.text) { out.push(p); continue; }
      const segs = splitEnvelopes(p.text);
      if (!segs.some((s) => s.kind === 'tool') && !segs.controlHandled) { out.push(p); continue; }
      changed = true;
      segs.forEach((s) => {
        if (s.kind === 'text') { out.push({ kind: 'text', text: s.text }); return; }
        out.push({
          kind: 'tool',
          id: 'tc_' + (++absorbSeq),
          name: s.name,
          args: s.args,
          status: 'ok',
          streaming: false,
          display: 'sohbet modu',
          note: 'araç çağrısı — yerel yürütme yok',
          output: '',
          open: false,
        });
      });
    }
    return { timeline: out, changed };
  }

  // Yarıda kalan JSON metninden bir string alanı ilerleyici olarak çıkarır.
  // Döner: { value, found, complete } — complete:false ise alan hâlâ yazılıyor.
  function partialArgString(raw, key) {
    const src = String(raw == null ? '' : raw);
    const needle = '"' + key + '"';
    let from = 0;
    for (;;) {
      const ki = src.indexOf(needle, from);
      if (ki < 0) return { value: '', found: false, complete: false };
      let i = ki + needle.length;
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src[i] !== ':') { from = ki + needle.length; continue; }
      i++;
      while (i < src.length && /\s/.test(src[i])) i++;
      if (src[i] !== '"') { from = ki + needle.length; continue; }
      const r = readJSONString(src, i + 1);
      return { value: r.value, found: true, complete: r.complete };
    }
  }

  const api = { splitEnvelopes, partialArgString, absorbTimeline, normalizeControlCards };
  if (root) root.RemonaToolParse = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
