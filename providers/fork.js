// reMona — sohbet dallandırma (masaüstü `thread/fork` eşi; ANA SÜREÇ, saf katman).
//
// NEDEN: uzun bir sohbette "buradan farklı bir yol deneyelim" isteği bugün
// ancak sohbeti elle kopyalayarak (ya da yeni sohbet açıp geçmişi yapıştırarak)
// karşılanıyordu. masaüstü bunu `forkThread({excludeTurns:true})` ile yapar:
// AYARLAR taşınır, GEÇMİŞ taşınmaz. Bizde iki mod var:
//
//   · 'empty'    — yalnız ayarlar + kısa bir DEVİR ÖZETİ (masaüstü davranışı).
//                  Yeni sohbet sıfırdan başlar; özet, ilk göreve not olarak eklenir.
//   · 'truncate' — `fromTurn`a kadar TAM geçmiş kopyalanır ("buradan devam").
//
// SINIRLAR (bilinçli):
//   · Kuyruk (henüz gönderilmemiş mesajlar), akan koşu ve zamanlayıcılar
//     TAŞINMAZ: dal TEMİZ başlar, orijinalin işi bölünmez.
//   · Alt ajan sohbetleri dallandırılmaz (çağıran reddeder): onların kaydı ana
//     sohbetin içinde yaşar.
//   · Orijinal kayıt DEĞİŞMEZ: fonksiyon saf; yalnız yeni nesne üretir.
//
// Modül dosya/ağ/Electron bilmez → doğrudan test edilebilir.

'use strict';

const crypto = require('crypto');

// Taşınan ayarlar: sohbetin DAVRANIŞINI belirleyen alanlar (geçmiş değil).
const SETTINGS_FIELDS = [
  'mode', 'model', 'workspace', 'permMode', 'planFirst', 'effort', 'search',
  'projectId', 'allowedTools', 'goal', 'injectAgentsMd', 'surface', 'videoContext',
  'computerUse', 'computerComposer',
];

// Özet tavanı: ilk göreve not olarak eklenir; bağlamı şişirmemeli.
const SUMMARY_MAX = 1400;

function newId(now) {
  return 'f' + Number(now || Date.now()).toString(36) + crypto.randomBytes(4).toString('hex');
}

// turnsOf — sohbeti KULLANICI mesajı sınırlarına göre turlara böler.
// Tur = bir kullanıcı mesajından sonraki (hariç) kullanıcı mesajına kadar.
// Döner: [{ index, start, end, userText, assistantText }]
function turnsOf(chat) {
  const msgs = chat && Array.isArray(chat.messages) ? chat.messages : [];
  const starts = [];
  for (let i = 0; i < msgs.length; i++) {
    if (msgs[i] && msgs[i].role === 'user') starts.push(i);
  }
  const turns = [];
  for (let t = 0; t < starts.length; t++) {
    const start = starts[t];
    const end = (t + 1 < starts.length ? starts[t + 1] : msgs.length) - 1;
    const userMsg = msgs[start] || {};
    let assistantText = '';
    for (let i = start; i <= end; i++) {
      const m = msgs[i];
      if (m && m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) {
        assistantText = m.content.trim();
      }
    }
    turns.push({
      index: t + 1,
      start,
      end,
      userText: String(userMsg.content || '').trim(),
      assistantText,
    });
  }
  return turns;
}

// buildSummary — 'empty' modun devir özeti: kullanıcının istedikleri + son
// asistan yanıtının kısa izi. Uzunluk tavanı uygulanır (bağlam şişmez).
function buildSummary(turns) {
  const lines = [];
  for (const t of turns) {
    const u = t.userText.replace(/\s+/g, ' ').slice(0, 160);
    if (u) lines.push(`• ${u}`);
  }
  let out = lines.join('\n');
  const last = turns.length ? turns[turns.length - 1].assistantText : '';
  if (last) out += `\n(son yanıtın özeti: ${last.replace(/\s+/g, ' ').slice(0, 300)})`;
  if (out.length > SUMMARY_MAX) out = out.slice(0, SUMMARY_MAX) + '…';
  return out;
}

// normalizeOptions — bozuk seçenek sessizce yutulmaz: sınırlanır.
function normalizeOptions(raw, turnCount) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const total = Math.max(0, Number(turnCount) || 0);
  const mode = src.mode === 'truncate' ? 'truncate' : 'empty';
  let fromTurn = Number(src.fromTurn);
  if (!Number.isFinite(fromTurn)) fromTurn = total;
  fromTurn = Math.max(0, Math.min(total, Math.round(fromTurn)));
  return { mode, fromTurn, total };
}

// forkRecord — saf dallandırma. Orijinali DEĞİŞTİRMEZ.
//
// Döner: { ok, chat?, stats?, error? }
function forkRecord(chat, rawOpts) {
  if (!chat || typeof chat !== 'object' || !chat.id) {
    return { ok: false, error: 'sohbet kaydı geçersiz' };
  }
  if (chat.sub) {
    return { ok: false, error: 'alt ajan sohbeti dallandırılamaz' };
  }
  const turns = turnsOf(chat);
  const opts = normalizeOptions(rawOpts, turns.length);
  const now = rawOpts && Number.isFinite(Number(rawOpts.now)) ? Number(rawOpts.now) : Date.now();

  const base = {};
  for (const f of SETTINGS_FIELDS) {
    if (chat[f] !== undefined) base[f] = chat[f];
  }
  // Derin kopya: dal, orijinalin DİZİ/NESNE alanlarını paylaşmamalı.
  const clone = (v) => (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
  for (const k of Object.keys(base)) base[k] = clone(base[k]);

  let messages = [];
  let forkSummary = '';
  if (opts.mode === 'truncate' && opts.fromTurn > 0) {
    const endIdx = turns[opts.fromTurn - 1].end;
    messages = chat.messages.slice(0, endIdx + 1).map((m) => clone(m));
  } else if (opts.mode === 'empty') {
    forkSummary = buildSummary(turns.slice(0, opts.fromTurn));
  }

  const titleBase = String(chat.title || 'Sohbet').trim() || 'Sohbet';
  const record = {
    ...base,
    id: (rawOpts && typeof rawOpts.id === 'string' && rawOpts.id) ? rawOpts.id : newId(now),
    title: `${titleBase} · dal`,
    messages,
    createdAt: now,
    updatedAt: now,
    forkedFrom: { chatId: String(chat.id), turn: opts.fromTurn, at: now },
  };
  if (forkSummary) record.forkSummary = forkSummary;

  return {
    ok: true,
    chat: record,
    stats: {
      mode: opts.mode,
      fromTurn: opts.fromTurn,
      totalTurns: turns.length,
      messagesCopied: messages.length,
      summaryChars: forkSummary.length,
      queueCleared: true,
    },
  };
}

// promptNote — ilk göreve eklenecek devir notu ('' ise eklenmez).
function promptNote(chat) {
  const s = chat && typeof chat.forkSummary === 'string' ? chat.forkSummary.trim() : '';
  if (!s) return '';
  return `DEVİR NOTU (bu sohbet "${String((chat.forkedFrom && chat.forkedFrom.chatId) || 'başka bir sohbet')}" `
    + `sohbetinden ${Number((chat.forkedFrom && chat.forkedFrom.turn) || 0)}. turda dallandı; geçmiş taşınmadı):\n${s}`;
}

module.exports = {
  SETTINGS_FIELDS,
  SUMMARY_MAX,
  turnsOf,
  buildSummary,
  normalizeOptions,
  forkRecord,
  promptNote,
};
