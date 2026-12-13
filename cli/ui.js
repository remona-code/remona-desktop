// reMona — komut satırı arayüz katmanı (TTY çıktı + onay/soru istemleri).
//
// Neden ayrı dosya: ajan döngüsünün olay akışı (düşünce, metin, araç,
// onay, soru) masaüstünde bir zaman çizelgesine çizilir; komutta aynı akış
// terminale yazılır. İki yüzey KENDİ kararını verirse "birinde düşünce
// görünür, ötekinde kaybolur" gibi ayrışmalar doğar — bu yüzden olay
// yorumlama TEK yerde (burada) durur ve komutlar yalnızca ne yazılacağını
// söyler.
//
// Platform notu: burada hiçbir işletim sistemine özgü çağrı yoktur. Renk
// kapatılabilir (NO_COLOR / --no-color / çıktı boru hattı), sorular
// readline ile sorulur (Windows PowerShell, macOS zsh, Linux bash'ta aynı).
'use strict';

const readline = require('readline');

const ESC = '\x1b[';
const RESET = ESC + '0m';
const CODES = {
  dim: ESC + '2m',
  bold: ESC + '1m',
  red: ESC + '31m',
  green: ESC + '32m',
  yellow: ESC + '33m',
  blue: ESC + '34m',
  magenta: ESC + '35m',
  cyan: ESC + '36m',
  gray: ESC + '90m',
};

// createUi({ stream, input, color, autoYes, quiet })
//
//  · stream  : yazılacak akış (varsayılan process.stdout)
//  · input   : okunacak akış (varsayılan process.stdin)
//  · color   : renk kullanılsın mı (false ise düz metin)
//  · autoYes : TTY yokken onay otomatik verilsin mi (--yes)
//  · json    : makine okunur çıktı (olaylar JSON satırı olarak stdout'a)
function createUi(opts) {
  const o = opts || {};
  const stream = o.stream || process.stdout;
  const input = o.input || process.stdin;
  const color = o.color === true;
  const autoYes = o.autoYes === true;
  const json = o.json === true;
  const quiet = o.quiet === true;
  const interactive = !!input.isTTY;

  const paint = (code, text) => (color ? code + text + RESET : String(text));
  const write = (text) => { try { stream.write(text); } catch { /* boru kapandı */ } };
  const line = (text) => write((text == null ? '' : String(text)) + '\n');

  // -- basit bilgilendirme ---------------------------------------------------
  const info = (text) => { if (!json && !quiet) line(text); };
  const hint = (text) => { if (!json) line(paint(CODES.gray, text)); };
  const warn = (text) => { if (!json) line(paint(CODES.yellow, 'uyarı: ') + text); };
  const fail = (text) => line(paint(CODES.red, 'hata: ') + text);

  // -- olay akışı (tek yorumlayıcı) -----------------------------------------
  //
  // `step`/`tool_call` yeni bir adım başlatır; `assistant_text` parçaları
  // oyuncunun üstüne yazılır (yazmadan yazmaya), böylece terminalde tek bir
  // paragraf oluşur. `done` son satırı kapatır.
  let streaming = false;
  let atLineStart = true;

  function begin() {
    if (!atLineStart) { write('\n'); atLineStart = true; }
  }

  function say(text) {
    if (!text) return;
    begin();
    write(String(text));
    atLineStart = false;
    streaming = true;
  }

  function endStream() {
    if (streaming) { write('\n'); atLineStart = true; streaming = false; }
  }

  const onEvent = (event, data) => {
    const j = data || {};
    if (json) {
      line(JSON.stringify({ event, ...j }));
      return;
    }
    switch (event) {
      case 'reasoning':
        say(paint(CODES.gray, j.text || ''));
        break;
      case 'assistant_text':
        say(j.text || '');
        break;
      case 'tool_call':
        endStream();
        line(paint(CODES.cyan, '  ⚙ ') + paint(CODES.bold, toolLabel(j)) + (j.title ? ' ' + j.title : ''));
        break;
      case 'tool_result': {
        endStream();
        const ok = j.ok !== false && !j.error;
        const head = paint(ok ? CODES.green : CODES.red, ok ? '  ✓ ' : '  ✗ ') + (j.tool || j.name || 'araç');
        const body = ok ? oneLine(j.summary || j.text || j.output || '') : oneLine(j.error || j.text || '');
        line(head + (body ? ' — ' + paint(CODES.gray, body) : ''));
        break;
      }
      case 'step':
        endStream();
        if (j.text) line(paint(CODES.blue, '— ' + j.text));
        break;
      case 'retry':
        endStream();
        warn('yeniden deneniyor: ' + (j.reason || j.error || 'bilinmeyen sebep'));
        break;
      case 'compaction':
        endStream();
        info(paint(CODES.gray, '  bağlam sıkıştırıldı' + (j.summary ? ': ' + oneLine(j.summary) : '')));
        break;
      case 'subagents':
        endStream();
        if (Array.isArray(j.tasks) && j.tasks.length) {
          line(paint(CODES.magenta, '  alt ajan: ') + j.tasks.map((t) => t && t.title).filter(Boolean).join(', '));
        }
        break;
      case 'background_done':
        endStream();
        info(paint(CODES.gray, '  arka plan komutu bitti'));
        break;
      case 'sources':
        endStream();
        if (Array.isArray(j.list) && j.list.length) {
          line(paint(CODES.gray, '  kaynaklar: ') + j.list.slice(0, 8).map((s) => (typeof s === 'string' ? s : (s && s.url) || '')).filter(Boolean).join(', '));
        }
        break;
      case 'steer':
        endStream();
        info(paint(CODES.gray, '  iletilen mesaj: ' + oneLine(j.text || '')));
        break;
      case 'cost':
      case 'usage':
        break; // JSON/özet modda `done` içinde raporlanır
      case 'error':
        endStream();
        fail(String(j.message || 'bilinmeyen hata'));
        break;
      case 'done':
        endStream();
        if (!json) {
          const parts = [];
          if (Number(j.steps) > 0) parts.push(j.steps + ' adım');
          if (Number(j.tool_calls) > 0) parts.push(j.tool_calls + ' araç');
          if (Number(j.duration_ms) > 0) parts.push((Math.round(j.duration_ms / 1000)) + ' sn');
          if (j.reason && j.reason !== 'done' && j.reason !== 'error') parts.push('sonuç: ' + j.reason);
          if (parts.length) hint('  ' + parts.join(' · '));
          if (Array.isArray(j.files_changed) && j.files_changed.length) {
            line(paint(CODES.gray, '  değişen dosyalar: ' + j.files_changed.length));
          }
        }
        break;
      default:
        break;
    }
  };

  function toolLabel(j) {
    const raw = String(j.tool || j.name || 'araç');
    return raw.replace(/_/g, ' ');
  }

  function oneLine(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 400);
  }

  // -- onay kapısı -----------------------------------------------------------
  //
  // Dönen karar doğrudan `/v1/agent/approve` gövdesidir:
  //   { allow, always, scope:'always', action }
  // Hassas istekte kalıcı kural GEÇERSİzdir (gateway `save` boş döner) —
  // bu yüzden "kalıcı kaydet" seçeneği yalnız `persistable` isteklerde
  // sunulur.
  async function approval(req, auto) {
    const tool = String(req.tool || 'araç');
    const detail = oneLine(req.detail || '');
    const sensitive = req.reason === 'sensitive';
    if (json) { line(JSON.stringify({ event: 'approval_request', ...req })); }

    // TTY yok: karar politika ile verilir. --yes yoksa RET (güvenli varsayılan)
    // ve sebep yazılır — ajanın sessizce kalmasındansa açık ret iyidir.
    if (!interactive) {
      if (autoYes) {
        if (!quiet) hint('  (terminal yok — --yes: otomatik izin)');
        return { allow: true, always: !sensitive, scope: '', action: String(req.action || '') };
      }
      line(paint(CODES.yellow, '  onay bekleniyor ama terminal yok — reddedildi') +
        paint(CODES.gray, ' (etkileşimli onay için --yes kullanmayın, doğrudan çalıştırın)'));
      return { allow: false, always: false, scope: '', action: '' };
    }

    endStream();
    line('');
    line(paint(CODES.bold, '  izin isteniyor') + paint(CODES.gray, ' · ' + tool.replace(/_/g, ' ')) +
      (sensitive ? paint(CODES.red, '  (hassas dosya)') : ''));
    if (detail) line(paint(CODES.gray, '  ' + detail));
    const opts = ['e) evet', 'h) hayır'];
    if (!sensitive) opts.push('a) bu koşuda hep evet');
    if (!sensitive && req.persistable === true) opts.push('s) kalıcı kaydet');
    line(paint(CODES.gray, '  ' + opts.join('   ')));

    const answer = (await ask('  karar: ')).trim().toLowerCase();
    if (answer === 'e' || answer === 'evet' || answer === 'y' || answer === 'yes') return { allow: true, always: false, scope: '', action: String(req.action || '') };
    if (answer === 'a' || answer === 'hepsine' || answer === 'always') return { allow: true, always: true, scope: '', action: String(req.action || '') };
    if (answer === 's' || answer === 'kaydet') return { allow: true, always: true, scope: 'always', action: String(req.action || '') };
    return { allow: false, always: false, scope: '', action: '' };
  }

  // -- soru kapısı -----------------------------------------------------------
  //
  // Yanıt gövdesi `{ answers: [[...], ...] }`: sorular TEK TEK sorulur ve
  // seçimler o sorunun kendi dizisine yazılır (çoklu seçimde etiketler).
  async function questions(req, auto) {
    const list = Array.isArray(req.questions) ? req.questions : [];
    if (json) { line(JSON.stringify({ event: 'question_request', id: req.id, questions: list })); }
    if (!list.length) return { dismissed: true, message: 'soru yok' };

    // TTY yok: varsayılan seçim ilk seçenek değil — soru BOŞ bırakılır, ajana
    // "kullanıcı yanıtlamadı" döner (varsayımla devam etmesin diye).
    if (!interactive) {
      if (autoYes) {
        const answers = list.map((q) => {
          const o = Array.isArray(q.options) ? q.options[0] : null;
          return [o ? String(o.label) : ''];
        });
        if (!quiet) hint('  (terminal yok — --yes: ilk seçenek seçildi)');
        return { answers };
      }
      return { dismissed: true, message: 'terminal yok — sorular yanıtlanamadı' };
    }

    const answers = [];
    for (const q of list) {
      endStream();
      line('');
      line(paint(CODES.bold, '  ' + String(q.header || 'soru')));
      line('  ' + String(q.question || ''));
      const options = Array.isArray(q.options) ? q.options : [];
      if (!options.length) {
        const free = (await ask('  yanıt: ')).trim();
        answers.push([free]);
        continue;
      }
      options.forEach((o, i) => {
        const label = String(o.label || '');
        const desc = String(o.description || '');
        line('  ' + paint(CODES.cyan, String(i + 1)) + ') ' + label + (desc ? paint(CODES.gray, ' — ' + desc) : ''));
      });
      const multi = q.multiple === true;
      const hintText = multi ? '  seçimler (virgülle ayır, boş = atla): ' : '  seçim (1-' + options.length + ', boş = atla): ';
      const raw = (await ask(hintText)).trim();
      const picked = [];
      for (const part of raw.split(',')) {
        const n = Number(part.trim());
        if (Number.isInteger(n) && n >= 1 && n <= options.length) picked.push(String(options[n - 1].label));
      }
      answers.push(picked);
    }
    return { answers };
  }

  // -- satır okuma -----------------------------------------------------------
  const rl = readline.createInterface({ input, output: stream, terminal: !!input.isTTY });
  let closed = false;
  rl.on('close', () => { closed = true; });

  function ask(prompt) {
    if (closed) return Promise.resolve('');
    return new Promise((resolve) => {
      try { rl.question(prompt, (answer) => resolve(String(answer == null ? '' : answer))); }
      catch { resolve(''); }
    });
  }

  // askSecret — gizli girdi (API anahtarı): karakterler yankılanmaz, yıldız
  // basılır. TTY yoksa okunamaz: çağıran bu durumda açıkça hata vermelidir
  // (sessizce boş anahtar kaydedilmez).
  function askSecret(prompt) {
    if (!input.isTTY) return Promise.reject(new Error('terminal yok — anahtarı komut satırından verin'));
    return new Promise((resolve, reject) => {
      let value = '';
      const wasRaw = input.isRaw === true;
      const onKey = (_s, key) => {
        if (!key) return;
        if (key.name === 'return' || key.name === 'enter') return finish();
        if (key.name === 'backspace') {
          value = value.slice(0, -1);
          return paintBack();
        }
        if (key.name === 'escape') { value = ''; return finish(); }
        if (key.ctrl && key.name === 'c') { value = ''; return finish(new Error('iptal edildi')); }
        if (key.name && key.name.length === 1 && !key.ctrl && !key.meta) {
          value += key.name;
          write('*');
        }
      };
      const paintBack = () => {
        // geri silme: yazılan yıldızları temizle
        write('\b \b'.repeat(1));
      };
      const finish = (err) => {
        input.removeListener('keypress', onKey);
        try { input.setRawMode(wasRaw); } catch { /* desteklenmiyor */ }
        write('\n');
        atLineStart = true;
        if (err) reject(err); else resolve(value.trim());
      };
      try {
        readline.emitKeypressEvents(input);
        input.setRawMode(true);
        input.resume();
      } catch {
        return reject(new Error('terminal kipi açılamadı — anahtarı komut satırından verin'));
      }
      write(prompt);
      input.on('keypress', onKey);
    });
  }

  function close() {
    try { rl.close(); } catch { /* zaten kapalı */ }
  }

  return {
    color, json, quiet, interactive, autoYes,
    write, line, info, hint, warn, fail,
    say, endStream, begin, onEvent,
    approval, questions, ask, askSecret, close,
    paint, CODES,
  };
}

module.exports = { createUi, CODES };
