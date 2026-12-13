// Kullanım istatistikleri (saf katman + Ayarlar → Kullanım istatistikleri görünümü).
//
// Veri kaynakları:
//   • Sohbet kayıtları — sağlayıcı yanıtındaki `usage` alanını taşıyan her
//     asistan mesajı (meta.usage; chat akışının son parçasında gelir).
//   • Coder koşuları — chat.usageLog (tur başına gerçek ölçüm; providers/
//     agent.js `usage` olayı yayar). Kayıt sayısı penceresi (120) olan eski
//     "coder ölçülmedi" kısıtı kalktı: her iki kaynak aynı satır şemasıyla
//     toplanır.
//   • Maliyet — modelin mağaza yayın fiyatı (remona bloğu: {in, cached, write,
//     out} $/1M) ile YEREL hesaplanır: cache-miss girdi × in + cache okuma ×
//     cached + cache yazma × write + çıktı × out. priceOf bulunamayan modeller
//     "fiyatsız" sayılır (maliyet 0 yazılmaz, satır yine token taşır).
//
// Saf dönüşümler (collectStats / statsCSV / messageCost) Electron'suz test
// edilir (tools/stats-check.mjs); render bölümü yalnız Ayarlar sekmesi açıkken
// çalışır.
(function (root) {
  'use strict';

  // ───────────────────────── saf dönüşümler ─────────────────────────

  // normalizeUsage — sağlayıcı usage bloğunu tek biçime indirir:
  //   { prompt, completion, total, cached, write, uncached }
  // Alan sözleşmeleri:
  //   Chat Completions uyumlu → prompt_tokens KAPSAR cache'i (cached_tokens alt küme);
  //                 faturalanabilir girdi = prompt − cached.
  //   Messages     → input_tokens cache'i DIŞLAR; cache_read/creation ayrı
  //                 sayılır; faturalanabilir girdi = input_tokens.
  //   akıl yürütme modeli      → prompt_cache_hit_tokens (Chat Completions gibi kapsar).
  function normalizeUsage(u) {
    if (!u || typeof u !== 'object') return null;
    const d = u.prompt_tokens_details && typeof u.prompt_tokens_details === 'object' ? u.prompt_tokens_details : {};
    const cached = Number(u.cache_read_input_tokens) || Number(u.prompt_cache_hit_tokens) || Number(d.cached_tokens) || 0;
    const write = Number(u.cache_creation_input_tokens) || Number(d.cache_write_tokens) || Number(u.cache_write_tokens) || 0;
    const prompt = Number(u.prompt_tokens) || Number(u.input_tokens) || 0;
    const completion = Number(u.completion_tokens) || Number(u.output_tokens) || 0;
    const totalRaw = Number(u.total_tokens) || 0;
    if (!(prompt > 0) && !(completion > 0) && !(cached > 0) && !(write > 0) && !(totalRaw > 0)) return null;
    const anthropicStyle = u.input_tokens != null || u.cache_read_input_tokens != null || u.cache_creation_input_tokens != null;
    const uncached = anthropicStyle ? Math.max(0, prompt) : Math.max(0, prompt - cached);
    const total = totalRaw || (prompt + completion + (anthropicStyle ? cached + write : 0));
    return { prompt, completion, total, cached, write, uncached };
  }

  // messageCost — tek kullanım kaydını fiyatlandırır (saf).
  // price: { in, cached, write, out } $/1M (mağaza remona.price) ya da null.
  // Dönüş: { costUsd, savedUsd, priced } — price yoksa priced:false, maliyet 0.
  function messageCost(n, price) {
    if (!n || typeof n !== 'object') return { costUsd: 0, savedUsd: 0, priced: false };
    const p = price && typeof price === 'object' ? price : null;
    const inR = p ? Number(p.in) || 0 : 0;
    const cachedR = p ? Number(p.cached) || 0 : 0;
    const writeR = p ? Number(p.write) || 0 : 0;
    const outR = p ? Number(p.out) || 0 : 0;
    const priced = !!(inR || cachedR || writeR || outR);
    if (!priced) return { costUsd: 0, savedUsd: 0, priced: false };
    const cost = (n.uncached / 1e6) * inR
      + (n.cached / 1e6) * cachedR
      + (n.write / 1e6) * writeR
      + (n.completion / 1e6) * outR;
    // Cache okuma normal girdiyle ücretlenseydi ödenecek fazla (yayın oranlarıyla).
    const saved = (n.cached / 1e6) * Math.max(0, inR - cachedR);
    return { costUsd: cost, savedUsd: saved, priced: true };
  }

  // newBucket — toplanabilir satır şablonu (toplam/sohbet/gün ortak alanlar).
  const newBucket = (extra) => ({
    messages: 0, prompt: 0, completion: 0, total: 0,
    uncached: 0, cached: 0, write: 0,
    costUsd: 0, savedUsd: 0, priced: 0, ...extra,
  });
  const addBucket = (b, rec) => {
    b.messages++;
    b.prompt += rec.prompt;
    b.completion += rec.completion;
    b.total += rec.total;
    b.uncached += rec.uncached;
    b.cached += rec.cached;
    b.write += rec.write;
    b.costUsd += rec.costUsd;
    b.savedUsd += rec.savedUsd;
    if (rec.priced) b.priced++;
    return b;
  };

  // collectStats — kaynak kayıtları → toplamlar, sohbet/gün kırılımı ve CSV
  // satırları. Usage bildirmeyen mesajlar sayılmaz; fiyat bulunamayan kayıt
  // token taşımaya devam eder ama maliyete katılmaz.
  //   chats      — sohbet listesi (mesaj usage'ları)
  //   priceOf    — modelId → {in, cached, write, out} | null (yerel maliyet)
  //   coderUsage — coder tur kayıtları (chat.usageLog; {model, ts?, usage?}
  //                ya da usage alanları kendisinde)
  function collectStats(chats, priceOf, coderUsage) {
    const totals = newBucket();
    const perChat = new Map();
    const perDay = new Map();
    const rows = [];
    const price = (id) => {
      if (typeof priceOf !== 'function') return null;
      try { return priceOf(id) || null; } catch { return null; }
    };
    const rowOf = (n, cost, chatId, chatName, at, model) => ({
      chatId: String(chatId || ''),
      chat: String(chatName || '').trim() || '(başlıksız)',
      date: new Date(at).toISOString().slice(0, 10),
      model: String(model || ''),
      prompt: n.prompt, completion: n.completion, total: n.total,
      uncached: n.uncached, cached: n.cached, write: n.write,
      costUsd: cost.costUsd, savedUsd: cost.savedUsd, priced: cost.priced,
    });
    for (const chat of Array.isArray(chats) ? chats : []) {
      if (!chat || typeof chat !== 'object') continue;
      const chatModel = chat.model || '';
      const msgs = Array.isArray(chat.messages) ? chat.messages : [];
      for (const m of msgs) {
        const n = normalizeUsage(m && m.meta && m.meta.usage);
        if (!n) continue;
        const at = Number(m.meta.doneAt) || Number(m.ts) || Number(chat.updatedAt) || Date.now();
        const model = (m.meta && m.meta.model) || m.model || chatModel;
        const rec = rowOf(n, messageCost(n, price(model)), chat.id, chat.title, at, model);
        addBucket(totals, rec);
        const c = perChat.get(rec.chatId) || newBucket({ id: rec.chatId, name: rec.chat });
        addBucket(c, rec);
        perChat.set(rec.chatId, c);
        const d = perDay.get(rec.date) || newBucket({ date: rec.date });
        addBucket(d, rec);
        perDay.set(rec.date, d);
        rows.push(rec);
      }
    }
    // Coder koşuları: tur bazlı gerçek ölçümler (usageLog). Kayıt ya usage
    // alanlarını kendinde taşır ya da `usage` alt nesnesinde.
    for (const entry of Array.isArray(coderUsage) ? coderUsage : []) {
      const u = entry && typeof entry === 'object' && entry.usage && typeof entry.usage === 'object'
        ? entry.usage
        : entry;
      const n = normalizeUsage(u);
      if (!n) continue;
      const at = Number(entry && (entry.ts || entry.doneAt)) || Date.now();
      const model = (entry && entry.model) || '';
      const rec = rowOf(n, messageCost(n, price(model)), '', '', at, model);
      addBucket(totals, rec);
      const d = perDay.get(rec.date) || newBucket({ date: rec.date });
      addBucket(d, rec);
      perDay.set(rec.date, d);
      rows.push(rec);
    }
    const chatList = [...perChat.values()].sort((a, b) => b.total - a.total);
    const days = [...perDay.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return { totals, chats: chatList, days, rows };
  }

  // statsCSV — noktalı virgül ayraçlı CSV (Türkçe Excel varsayılanı) + BOM;
  // değerler gerektiğinde çift tırnakla sarılır (ayraç/tırnak/satır sonu).
  // Maliyet sütunları nokta ondalıklı ham sayıdır (Excel'in kendi biçimi).
  function statsCSV(stats) {
    const q = (v) => {
      const s = String(v === undefined || v === null ? '' : v);
      return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const num = (v) => (Number(v) ? Number(v).toFixed(8) : '0');
    const lines = [['tarih', 'sohbet', 'kimlik', 'model', 'girdi_token', 'cache_okuma',
      'cache_yazma', 'çıktı_token', 'toplam_token', 'maliyet_usd', 'cache_tasarrufu'].join(';')];
    for (const r of (stats && stats.rows) || []) {
      lines.push([r.date, r.chat, r.chatId, r.model, r.prompt, r.cached, r.write,
        r.completion, r.total, num(r.costUsd), num(r.savedUsd)].map(q).join(';'));
    }
    return '\ufeff' + lines.join('\r\n');
  }

  // ───────────────────── bağlam kullanımı tahmini ─────────────────────

  function textLen(content) {
    if (typeof content === 'string') return content.length;
    let n = 0;
    for (const p of Array.isArray(content) ? content : []) {
      if (p && typeof p === 'object') n += String(p.text || '').length;
    }
    return n;
  }

  // estimateContextTokens — bestecinin altındaki "≈ bağlam" göstergesi.
  // Sağlayıcı gerçek usage bildirdiyse SON turun girdi bütçesi (prompt_tokens /
  // input_tokens + cache alanları, yoksa total_tokens) taban alınır — geçmiş
  // zaten o turda ödenmişti; yoksa tüm mesaj metni ~4 karakter/token ile
  // tahmin edilir. Taslak metin eklenir.
  function estimateContextTokens(messages, draftText) {
    let chars = 0;
    let real = 0;
    for (const m of Array.isArray(messages) ? messages : []) {
      if (!m || typeof m !== 'object') continue;
      const u = m.meta && m.meta.usage;
      if (m.role === 'assistant' && u) {
        const p = usagePrompt(u);
        real = Math.max(real, p > 0 ? p : (Number(u.total_tokens) || 0));
      }
      chars += textLen(m.content);
    }
    const base = real || Math.ceil(chars / 4);
    const draft = Math.ceil(String(draftText || '').length / 4);
    return { base, draft, total: base + draft, measured: real > 0 };
  }

  // ──────────────── bağlam pencereleri (Context windows) ────────────────
  //
  // reMona "Context windows" paneli karşılığı: bağlamın nereye gittiğini
  // kategori kategori gösterir. Sayılar iki kaynaktan gelir — (1) ÖLÇÜLEN
  // toplam (son turun prompt_tokens değeri) ve (2) istemcinin gerçekten
  // gönderdiği parçaların karakter sayımı (sistem istemi, araç şemaları,
  // geçmiş, meta notlar). Yüzdeler yalnız BİLİNEN parçaların toplamına
  // oranlanır; bilinmeyen parça uydurulmaz, satırda "—" kalır.

  const CTX_ROWS = [
    { key: 'messages', label: 'Mesajlar' },
    { key: 'tools', label: 'Sistem araçları' },
    { key: 'mcp', label: 'MCP araçları' },
    { key: 'skills', label: 'Beceriler' },
    { key: 'system', label: 'Sistem istemi' },
    { key: 'meta', label: 'Meta bağlam' },
  ];

  // fmtTok — kısa token gösterimi (Türkçe ondalık virgül): 128100 → "128,1B",
  // 1000000 → "1M", 4096 → "4,1B". B = bin (reMona "K" yerine).
  function fmtTok(n) {
    const v = Number(n) || 0;
    if (v < 1000) return String(Math.round(v));
    if (v < 1e6) return (v / 1000).toFixed(1).replace(/\.0$/, '').replace('.', ',') + 'B';
    return (v / 1e6).toFixed(1).replace(/\.0$/, '').replace('.', ',') + 'M';
  }

  // breakdownContext — parts (karakter) → satırlar + bilinen token toplamı.
  // parts[key] null/undefined → o kategori bilinmiyor ("—"); 0 → gerçekten yok.
  function breakdownContext(parts) {
    const p = parts || {};
    const rows = [];
    let sum = 0;
    for (const def of CTX_ROWS) {
      const raw = p[def.key];
      const known = raw !== null && raw !== undefined && Number.isFinite(Number(raw)) && Number(raw) >= 0;
      const chars = known ? Number(raw) : null;
      const tokens = known ? Math.ceil(chars / 4) : null;
      if (tokens) sum += tokens;
      rows.push({ key: def.key, label: def.label, chars, tokens, pct: null });
    }
    for (const r of rows) {
      r.pct = r.tokens === null ? null : (sum > 0 ? (r.tokens * 100) / sum : 0);
    }
    return { rows, tokens: sum };
  }

  // ── önbellek isabeti ──
  //
  // Sağlayıcılar farklı alanlar kullanır; hepsi tek biçime iner:
  //   Chat Completions uyumlu  → usage.prompt_tokens_details.cached_tokens
  //   akıl yürütme modeli       → usage.prompt_cache_hit_tokens
  //   Messages      → usage.cache_read_input_tokens (+ cache_creation_input_tokens)
  // Girdi toplamı Messages input_tokens'ın DIŞINDA kalan önbellek
  // alanlarını da kapsar — aksi hâlde isabet oranı şişerdi.
  function usageCached(u) {
    if (!u || typeof u !== 'object') return 0;
    const d = u.prompt_tokens_details || {};
    return Number(u.cache_read_input_tokens) || Number(u.prompt_cache_hit_tokens) || Number(d.cached_tokens) || 0;
  }

  function usagePrompt(u) {
    if (!u || typeof u !== 'object') return 0;
    const p = Number(u.prompt_tokens) || Number(u.input_tokens) || 0;
    return p + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
  }

  // cacheHitRate — usage kayıtlarından ortalama isabet: Σcached / Σgirdi.
  // Ölçüm yoksa null (satır "—" gösterir; uydurma oran yazılmaz).
  function cacheHitRate(list) {
    let cached = 0;
    let prompt = 0;
    let samples = 0;
    for (const u of Array.isArray(list) ? list : []) {
      const c = usageCached(u);
      const p = usagePrompt(u);
      if (p > 0) { samples++; cached += c; prompt += p; }
    }
    if (!samples || prompt <= 0) return null;
    return { rate: (cached * 100) / prompt, samples, cached, prompt };
  }

  // ───────────────────────── Ayarlar görünümü ─────────────────────────

  const esc = (s) => String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function fmt(n) { return (Number(n) || 0).toLocaleString('tr-TR'); }

  // usd — tek tip yayın fiyat biçimi (renderer/usd.js; mağaza fmtRate aynası).
  function usd(v) {
    if (root && root.RemonaUsd && typeof root.RemonaUsd.usd === 'function') return root.RemonaUsd.usd(v);
    return '$' + (Number(v) || 0).toFixed(4);
  }

  let lastStats = null;

  function cardHTML(title, big, sub) {
    return `<div class="stat-card"><h4>${esc(title)}</h4><div class="stat-big">${esc(big)}</div><div class="stat-sub">${esc(sub)}</div></div>`;
  }

  function tableHTML(head, rows) {
    if (!rows.length) return '';
    return `<table class="stats-table"><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }

  function render(chats, priceOf, coderUsage) {
    const box = document.getElementById('statsBox');
    if (!box) return;
    if (!Array.isArray(chats)) chats = [];
    lastStats = collectStats(chats, priceOf, coderUsage);
    const t = lastStats.totals;
    const avg = t.messages ? Math.round(t.total / t.messages) : 0;
    const cachePct = (t.uncached + t.cached) > 0
      ? Math.round((t.cached * 100) / (t.uncached + t.cached))
      : null;
    const costSub = t.priced
      ? fmt(t.priced) + ' fiyatlı kayıt' + (t.savedUsd > 0 ? ' · cache ' + usd(t.savedUsd) + ' tasarruf' : '')
      : 'fiyat bilgisi olan model kullanılmadı';
    box.innerHTML = `
      <div class="stats-grid">
        ${cardHTML('Toplam token', fmt(t.total), fmt(t.prompt) + ' girdi · ' + fmt(t.completion) + ' çıktı' +
          (cachePct != null ? ' · %' + cachePct + ' cache' : ''))}
        ${cardHTML('Yanıt', fmt(t.messages), 'token bildiren yanıt' + (avg ? ' · ort. ' + fmt(avg) + ' token' : ''))}
        ${cardHTML('Toplam harcama', usd(t.costUsd), costSub)}
      </div>
      ${tableHTML(['Sohbet', 'Yanıt', 'Girdi', 'Çıktı', 'Toplam', 'Harcama'],
        lastStats.chats.slice(0, 12).map((c) => [c.name || '(başlıksız)', fmt(c.messages), fmt(c.prompt), fmt(c.completion), fmt(c.total), usd(c.costUsd)]))}
      ${tableHTML(['Gün', 'Yanıt', 'Toplam token', 'Harcama'],
        lastStats.days.slice(-14).map((d) => [d.date, fmt(d.messages), fmt(d.total), usd(d.costUsd)]))}
      ${t.messages ? '' : '<p class="note">Henüz token bildiren yanıt yok — sohbet modunda bir mesaj gönderin.</p>'}`;
  }

  function csvFileName() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return 'kullanim-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.csv';
  }

  function wire() {
    const btn = document.getElementById('btnStatsCsv');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      if (!lastStats) render([]);
      if (!lastStats || !lastStats.rows.length) {
        window.RemonaToast ? window.RemonaToast('Dışa aktarılacak kullanım kaydı yok') : null;
        return;
      }
      const r = window.remona && window.remona.exportChat
        ? await window.remona.exportChat(statsCSV(lastStats), csvFileName(), 'csv')
        : null;
      if (r && r.ok) window.RemonaToast ? window.RemonaToast('CSV indirildi') : null;
      else if (r && !r.canceled && window.RemonaToast) window.RemonaToast('CSV yazılamadı: ' + (r.error || '?'), 'err');
    });
  }

  const api = { collectStats, statsCSV, messageCost, normalizeUsage, estimateContextTokens, render, wire,
    CTX_ROWS, fmtTok, breakdownContext, usageCached, usagePrompt, cacheHitRate };
  if (root) root.RemonaStats = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
