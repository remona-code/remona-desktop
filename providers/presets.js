// reMona — mod → araç kümesi ön ayarları (ANA SÜREÇ, saf katman, TEK KAYNAK).
//
// NEDEN: araç kümesi bugün `agent.js`'in içindeki üçlü bir ternary'de
// yaşıyordu; izin kuralları ise `permission.js:MODE_RULES`'ta AYRI yazılmıştı.
// İki liste ayrı elle tutulduğu için sessizce ayrışıyor: bir moda araç
// eklenirken izin kuralı unutuluyor (araç sunulur ama her çağrı reddedilir)
// ya da tersi (kural var, araç hiç sunulmaz). Bu dosya ÇEKİRDEK listeyi
// buradan yayınlar; `agent.js` onu tüketir, kapı (`check:capability`) iki
// listenin kapsamını karşılaştırır.
//
// SÖZLEŞME: burada YALNIZ çekirdek araçlar vardır. Ortam/eklenti/MCP/alt-ajan
// gibi SEÇENEĞE BAĞLI araçlar `agent.js`'te kalır (varlıkları kullanıcı
// ayarına bağlı: computer, imageGen, collab, delegate, mcp, eklentiler).
// Böylece bu tablo saf ve test edilebilir kalır.

'use strict';

// ORTAK — her moda giren okuma araçları.
const READ_CORE = ['read_file', 'glob', 'grep', 'list_dir'];
// TEŞHİS — tanılama her modda okunur (salt okuma, süreç başlatır ama yazmaz).
// E09: `lsp` de salt okuma; dil sunucusu kurulu değilse açık hata döndürür.
const DIAG = ['diagnostics', 'lsp', 'debug'];
// KOD TABANI — depo haritası + yerel anlamsal arama (B16/B22). Salt okuma;
// her modda sunulur: model depoyu tanımadan plan yapmak körlemesine olur.
const CODEBASE = ['codebase'];
// YÖNETİŞİM — her modda: soru sor, yapılacaklar, MCP kaynağı oku.
const GOV = ['todo', 'question', 'list_mcp_resources', 'read_mcp_resource'];
// YAZMA — dosya değiştiren araçlar.
const WRITE_CORE = ['write_file', 'edit_file', 'patch'];
// KABUK — yalnız plan (salt-okunur komut) ve ask/full modlarında.
const SHELL = ['bash'];

const MODE_TOOLS = {
  // plan — SALT OKUNUR. Kabuk VAR ama yürütücü yalnız salt-okunur komut koşar
  // (bkz. permission.shellGate / cmd-parse.planModeDecision). Dosya yazma YOK.
  plan: [...SHELL, ...READ_CORE, ...DIAG, ...CODEBASE, ...GOV],
  // build — dosya araçları var, kabuk YOK (reMona'nın build sözleşmesi).
  build: [...READ_CORE, ...WRITE_CORE, ...DIAG, ...CODEBASE, ...GOV, 'background_process'],
  // ask — "değişiklikten önce sor": tüm araçlar var, yazma onaya düşer.
  ask: [...SHELL, ...READ_CORE, ...WRITE_CORE, ...DIAG, ...CODEBASE, ...GOV, 'background_process'],
  // guarded — "Otonom mod": tam erişim gibi çalışır, yalnız
  // TANINAN tehlikeli kabuk komutunda (yüksek risk) bir kez durup sorar.
  // Araç kümesi full ile AYNIDIR; fark izin katmanındadır (permission.js:
  // MODE_RULES.guarded kabuğu `ask` yazar, shellGate risk eşiğinin altındaki
  // komutu `allow`a indirir). Listeyi burada daraltmak yanlış olurdu: modun
  // sözleşmesi "her şey serbest, riskli komut sorar"dır.
  guarded: [...SHELL, ...READ_CORE, ...WRITE_CORE, ...DIAG, ...CODEBASE, ...GOV, 'background_process'],
  // full — tam erişim (izin katmanı yine hassas dosya kapısını uygular).
  full: [...SHELL, ...READ_CORE, ...WRITE_CORE, ...DIAG, ...CODEBASE, ...GOV, 'background_process'],
};

const MODES = Object.keys(MODE_TOOLS);

function normalizeMode(mode) {
  const m = String(mode == null ? '' : mode).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MODE_TOOLS, m) ? m : 'plan';
}

// toolsForMode — modun çekirdek araç listesi (kopya; çağıran değiştiremez).
function toolsForMode(mode) {
  return MODE_TOOLS[normalizeMode(mode)].slice();
}

// writesForMode — modun YAZAN çekirdek araçları. İzin kapısı ve "boş yama"
// denetimi (B17) bunu kullanır.
function writesForMode(mode) {
  const list = toolsForMode(mode);
  return WRITE_CORE.filter((t) => list.includes(t));
}

// toolAllowedInMode — tek araç için mod kapısı (yürütücünün son savunması).
function toolAllowedInMode(tool, mode) {
  return toolsForMode(mode).includes(String(tool || ''));
}

module.exports = {
  MODE_TOOLS,
  MODES,
  READ_CORE,
  WRITE_CORE,
  SHELL,
  normalizeMode,
  toolsForMode,
  writesForMode,
  toolAllowedInMode,
};
