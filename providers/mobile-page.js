// Mobil uzaktan denetim — TELEFON VE WEB SAYFASI (tek dosya, dış kaynak yok).
//
// Sunucudan (providers/remote.js) bağımsız tutulur. Masaüstü uygulamasının
// (renderer/index.html + styles.css) BİREBİR görünüm, renk paleti, tipografi,
// asistan yanıt kartları, düşünce ve araç satırları dilini sunar.
//
// HANGİ KANALDA ÇALIŞIR: bu kompakt sayfa yalnız GENEL BAĞLANTIDA (relay)
// servis edilir; aynı ağdaki istemci masaüstü arayüzünün TA KENDİSİNİ alır
// (providers/remote-ui.js). Genel bağlantı canlı akış (SSE) TAŞIMAZ, bu yüzden
// sayfa durumu sunucunun UZUN YOKLAMASIYLA tazeler (/api/state?wait&rev):
// masaüstü yayınlar yayınlamaz yanıt döner — ekran olay anında güncellenir,
// boşta ise trafik dakikada birkaç isteğe iner. Uzun yoklama tutmazsa aralıklı
// yoklamaya düşer. "Canlı akış yok" demek "bağlantı yok" DEMEK DEĞİLDİR: iki
// durum ayrı gösterilir.
//
// GÜVENLİK: kullanıcı/model metni ASLA innerHTML ile yazılmaz — her yol
// textContent/DOM kurulumundan geçer (XSS kapalı).
'use strict';

const PHONE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
  '<rect width="64" height="64" rx="16" fill="#141414"/>' +
  '<path d="M18 46V18l14 18 14-18v28" fill="none" stroke="#38bdf8" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const PHONE_MANIFEST = JSON.stringify({
  name: 'reMona uzaktan',
  short_name: 'reMona',
  start_url: './',
  scope: './',
  display: 'standalone',
  background_color: '#141414',
  theme_color: '#141414',
  icons: [{ src: './icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
});

function mobilePage(token) {
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#141414">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="referrer" content="no-referrer">
<link rel="manifest" href="manifest.webmanifest">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="icon.svg">
<title>reMona</title>
<style>
/* reMona — masaüstü ile BİREBİR eşleşen tasarım tokenları */
:root {
  color-scheme: dark;
  --bg: #141414;
  --bg-2: #1c1c1c;
  --bg-3: #262626;
  --bg-4: #303030;
  --bg-input: #242424;
  --bg-code: #191919;
  --text: #ececec;
  --strong: #f5f5f5;
  --muted: #a3a3a3;
  --dim: #909090;
  --subtle: rgba(236, 236, 236, 0.66);
  --subtlest: rgba(236, 236, 236, 0.36);
  --border: rgba(255, 255, 255, 0.09);
  --border-2: rgba(255, 255, 255, 0.14);
  --hairline: rgba(255, 255, 255, 0.065);
  --hover: rgba(255, 255, 255, 0.05);
  --hover-2: rgba(255, 255, 255, 0.065);
  --hover-3: rgba(255, 255, 255, 0.085);
  --guide: rgba(255, 255, 255, 0.12);
  --accent: #0ea5e9;
  --accent-fg: #38bdf8;
  --accent-soft: rgba(14, 165, 233, 0.14);
  --ok: #22c55e;
  --ok-soft: rgba(34, 197, 94, 0.12);
  --warn: #eab308;
  --warn-soft: rgba(234, 179, 8, 0.12);
  --danger: #ef4444;
  --danger-fg: #fca5a5;
  --danger-soft: rgba(239, 68, 68, 0.1);
  --mode-plan: #7dd3fc;
  --mode-ask: #a78bfa;
  --mode-build: #fb923c;
  --mode-full: #fb923c;
  --mode-plan-bg: rgba(56, 189, 248, 0.14);
  --mode-ask-bg: rgba(167, 139, 250, 0.14);
  --mode-build-bg: rgba(251, 146, 60, 0.12);
  --mode-full-bg: rgba(251, 146, 60, 0.12);
  --mode-plan-border: rgba(56, 189, 248, 0.4);
  --mode-ask-border: rgba(167, 139, 250, 0.42);
  --mode-build-border: rgba(251, 146, 60, 0.38);
  --mode-full-border: rgba(251, 146, 60, 0.38);
  --r-1: 6px;
  --r-2: 8px;
  --r-3: 10px;
  --r-4: 12px;
  --r-5: 16px;
  --col: clamp(720px, 86%, 1200px);
  --sans: "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
  --mono: "Cascadia Code", "JetBrains Mono", Consolas, "Courier New", monospace;
  --safe-top: env(safe-area-inset-top, 0px);
  --safe-bottom: env(safe-area-inset-bottom, 0px);
}
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
html, body {
  margin: 0; padding: 0;
  background: var(--bg); color: var(--text);
  font-family: var(--sans); font-size: 14.2px; line-height: 1.55;
  height: 100dvh; overflow: hidden;
  -webkit-font-smoothing: antialiased;
}
body { display: flex; flex-direction: column; position: relative; }
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
svg.ico {
  display: inline-block; vertical-align: middle; flex: 0 0 auto;
  stroke: currentColor; fill: none; stroke-linecap: round; stroke-linejoin: round;
}

/* ── Başlık Çubuğu (#titlebar) ── */
#titlebar {
  height: calc(40px + var(--safe-top));
  padding: var(--safe-top) 12px 0;
  display: flex; align-items: center; justify-content: space-between;
  background: var(--bg); border-bottom: 1px solid var(--border);
  flex: 0 0 auto; z-index: 30; user-select: none;
}
.tb-left, .tb-right { display: flex; align-items: center; gap: 8px; min-width: 0; }
.brand {
  display: flex; align-items: center; gap: 8px; font-weight: 700;
  font-size: 14.5px; color: var(--strong); letter-spacing: -0.01em; cursor: pointer;
}
.brand-mark { color: var(--accent-fg); display: inline-flex; align-items: center; justify-content: center; }
.tb-div { width: 1px; height: 16px; background: var(--border-2); margin: 0 2px; }
.tb-chat { display: flex; align-items: center; gap: 8px; min-width: 0; }
.chat-title {
  background: none; border: 0; color: var(--text); font-family: inherit;
  font-size: 13.5px; font-weight: 600; cursor: pointer; padding: 3px 6px;
  border-radius: var(--r-1); max-width: 280px; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap;
}
.chat-title:hover { background: var(--hover); }
.mode-badge {
  font-size: 10.8px; font-weight: 600; padding: 2px 7px; border-radius: var(--r-1);
  background: var(--hover-2); color: var(--muted); border: 1px solid var(--border);
  text-transform: uppercase; letter-spacing: 0.04em;
}
.mode-badge.coder {
  background: var(--mode-ask-bg); color: var(--mode-ask); border-color: var(--mode-ask-border);
}
.icon-btn {
  width: 30px; height: 30px; border-radius: var(--r-2); border: 0;
  background: transparent; color: var(--muted); display: inline-flex;
  align-items: center; justify-content: center; cursor: pointer; padding: 0;
  transition: background 0.12s, color 0.12s;
}
.icon-btn:hover { background: var(--hover-2); color: var(--text); }
.st-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--ok); flex: 0 0 auto; }
.st-text { font-size: 11px; color: var(--dim); }

/* ── Bildirim / Hata Şeridi ── */
.banner {
  margin: 0; padding: 8px 14px; font-size: 12.5px;
  background: #3b1216; color: #fca5a5;
  border-bottom: 1px solid rgba(239, 68, 68, 0.25);
  display: none; flex: 0 0 auto; text-align: center;
}
.banner.show { display: block; }
.toast-pill {
  position: fixed; top: calc(52px + var(--safe-top)); left: 50%;
  transform: translateX(-50%) translateY(-8px);
  background: var(--bg-3); color: var(--strong);
  border: 1px solid var(--border-2); border-radius: 999px;
  padding: 6px 14px; font-size: 12px; font-weight: 500;
  z-index: 80; opacity: 0; pointer-events: none;
  transition: opacity .18s, transform .18s;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
}
.toast-pill.on { opacity: 1; transform: translateX(-50%) translateY(0); }

/* ── Çalışma Alanı (#workspace) ── */
#workspace {
  flex: 1; display: flex; min-height: 0; position: relative; overflow: hidden;
}

/* ── Yan Panel (#sidebar — Desktop) ── */
.sidebar {
  width: 250px; flex: 0 0 250px; border-right: 1px solid var(--border);
  background: var(--bg-2); display: flex; flex-direction: column; overflow: hidden;
}
.screen-switch {
  display: flex; background: var(--bg-3); border-radius: 999px;
  padding: 2px; margin: 10px 10px 8px;
}
.ss-btn {
  flex: 1; border: 0; background: none; color: var(--muted); padding: 5px 10px;
  font-size: 12px; font-weight: 500; border-radius: 999px; cursor: pointer;
  display: flex; align-items: center; justify-content: center; gap: 6px;
  transition: color .15s, background .15s; font-family: inherit;
}
.ss-btn.active, .ss-btn.on { background: var(--bg-4); color: var(--text); font-weight: 600; }
.new-row { padding: 0 10px 8px; }
.new-btn {
  width: 100%; display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 7px 12px; border-radius: var(--r-2); border: 1px solid var(--border);
  background: var(--bg-3); color: var(--text); font-size: 13px; font-weight: 500;
  cursor: pointer; font-family: inherit; transition: background .12s;
}
.new-btn:hover { background: var(--hover-2); }
.search-wrap {
  margin: 0 10px 10px; position: relative; display: flex; align-items: center;
}
.search-wrap svg.ico { position: absolute; left: 10px; color: var(--dim); pointer-events: none; }
.search-wrap input {
  width: 100%; padding: 7px 10px 7px 32px; border-radius: var(--r-2);
  border: 1px solid var(--border); background: var(--bg-input); color: var(--text);
  font-size: 12.5px; outline: none; font-family: inherit;
}
.search-wrap input:focus { border-color: var(--border-2); }
.side-nav {
  display: flex; flex-direction: column; gap: 1px; padding: 0 8px 8px;
  border-bottom: 1px solid var(--hairline);
}
.side-link {
  display: flex; align-items: center; gap: 9px; padding: 6px 8px; border: 0;
  background: none; color: var(--muted); border-radius: var(--r-1);
  font-size: 12.5px; cursor: pointer; text-align: left; font-family: inherit;
}
.side-link:hover { background: var(--hover); color: var(--text); }
.chat-list { flex: 1; overflow-y: auto; padding: 4px 6px; }
.proj-group { margin-bottom: 14px; }
.proj-head {
  display: flex; align-items: center; gap: 8px; padding: 6px 8px;
  font-size: 11px; font-weight: 700; text-transform: uppercase;
  letter-spacing: 0.05em; color: var(--dim);
}
.proj-head .pname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.proj-head .padd {
  border: 0; background: none; color: var(--dim); width: 22px; height: 22px;
  border-radius: 4px; display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer;
}
.proj-head .padd:hover { color: var(--text); background: var(--hover); }
.citem {
  display: flex; align-items: center; gap: 10px; padding: 8px 10px;
  border-radius: var(--r-2); cursor: pointer; transition: background .12s;
}
.citem:hover { background: var(--hover); }
.citem.on { background: var(--hover-3); }
.cmain { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.cmain b {
  font-size: 13.2px; font-weight: 500; color: var(--text);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.cdots { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--dim); }
.ctime { font-variant-numeric: tabular-nums; }
.dots-btn {
  border: 0; background: none; color: var(--dim); width: 22px; height: 22px;
  border-radius: 4px; display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; opacity: 0.7;
}
.dots-btn:hover { opacity: 1; color: var(--text); background: var(--hover); }
.cbadge {
  font-size: 10px; padding: 1px 6px; border-radius: 999px;
  border: 1px solid var(--border); font-weight: 600;
}
.cbadge.run { color: var(--warn); border-color: rgba(234, 179, 8, 0.4); }
.cbadge.appr { color: var(--danger-fg); border-color: rgba(239, 68, 68, 0.4); background: var(--danger-soft); }
.unread { width: 6px; height: 6px; border-radius: 50%; background: var(--accent-fg); }
.spin {
  width: 13px; height: 13px; border-radius: 50%; border: 1.6px solid rgba(255, 255, 255, 0.18);
  border-top-color: var(--accent-fg); animation: sp .8s linear infinite; display: inline-block; flex: 0 0 auto;
}
@keyframes sp { to { transform: rotate(360deg); } }
.spinner {
  width: 13px; height: 13px; border-radius: 50%; border: 1.6px solid rgba(255, 255, 255, 0.18);
  border-top-color: var(--accent-fg); animation: sp .8s linear infinite; display: inline-block;
}
.side-bottom {
  padding: 8px 10px; border-top: 1px solid var(--border); background: var(--bg-2);
}
.side-account {
  display: flex; align-items: center; gap: 9px; width: 100%; border: 0;
  background: none; color: var(--text); padding: 5px; border-radius: var(--r-2);
  cursor: pointer; text-align: left; font-family: inherit;
}
.side-account:hover { background: var(--hover); }
.avatar-mark { color: var(--accent-fg); flex: 0 0 auto; }
.sa-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.sa-name { font-size: 12.5px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-sub { font-size: 11px; color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ── Ana İçerik (#main & #view) ── */
#main {
  flex: 1; display: flex; flex-direction: column; min-width: 0;
  position: relative; overflow: hidden; background: var(--bg);
}
.messages {
  flex: 1; overflow-y: auto; padding: 20px 0 16px; min-height: 0;
  -webkit-overflow-scrolling: touch;
}
.grow { flex: 1 1 auto; min-width: 0; }

/* ── Mesaj Tasarımı (Desktop Birebir) ── */
.msg {
  width: min(var(--col), calc(100% - 32px));
  margin: 0 auto 20px;
}
.msg.user { display: flex; justify-content: flex-end; }
.msg.user .msg-body {
  max-width: 85%;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.05), rgba(255, 255, 255, 0.015)), var(--bg-3);
  border: 1px solid var(--border-2);
  border-radius: 16px 16px 4px 16px;
  padding: 11px 16px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.24);
  color: var(--text); font-size: 14.2px; line-height: 1.55;
  word-break: break-word; overflow-wrap: anywhere;
}
.msg.assistant {
  font-size: 14.2px; line-height: 1.66;
  word-break: break-word; overflow-wrap: anywhere;
}
.msg-head {
  display: flex; align-items: center; gap: 8px; margin-bottom: 8px;
  font-size: 12px; color: var(--muted);
}
.msg-head .who { font-weight: 600; font-size: 12.5px; color: var(--text); }
.msg-head .when { font-size: 11px; color: var(--dim); font-variant-numeric: tabular-nums; }
.msg-body { font-size: 14.2px; line-height: 1.66; }
.msg-body p { margin: 0 0 10px; }
.msg-body p:last-child { margin-bottom: 0; }
.msg-body h1, .msg-body h2, .msg-body h3, .msg-body h4 {
  margin: 16px 0 8px; font-weight: 650; color: var(--strong); line-height: 1.35;
}
.msg-body h3 { font-size: 16.5px; } .msg-body h4 { font-size: 15px; }
.msg-body ul, .msg-body ol { margin: 6px 0 10px; padding-left: 22px; }
.msg-body li { margin: 3px 0; }
.msg-body blockquote {
  margin: 10px 0; padding: 6px 14px; border-left: 3px solid var(--border-2);
  color: var(--muted); background: var(--hover); border-radius: 0 var(--r-2) var(--r-2) 0;
}
.msg-body code.inline {
  font-family: var(--mono); font-size: 12.4px; background: var(--hover-2);
  color: var(--text); padding: 1px 5px; border-radius: var(--r-1);
}
.js-tag {
  display: inline-block; font-size: 9.5px; font-weight: 700; color: #facc15;
  background: rgba(250, 204, 21, 0.14); padding: 0 4px; border-radius: 4px;
  margin-right: 4px; vertical-align: middle;
}

/* ── Kod Blokları (.code — Desktop) ── */
.code {
  border: 1px solid var(--border); border-radius: var(--r-4); overflow: hidden; margin: 12px 0;
  background: var(--bg-code); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}
.code-head {
  display: flex; justify-content: space-between; align-items: center;
  padding: 6px 12px; font-size: 11px; color: var(--dim);
  background: var(--hover); border-bottom: 1px solid var(--hairline);
}
.code-lang {
  font-family: var(--mono); font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.05em; text-transform: uppercase; color: var(--dim);
}
.code-copy {
  font-size: 11px; color: var(--dim); border-radius: var(--r-1);
  padding: 0 9px; min-height: 24px; display: inline-flex; align-items: center;
  border: 1px solid transparent; background: transparent; cursor: pointer;
  transition: color .12s, background .12s;
}
.code-copy:hover { color: var(--text); background: var(--hover-3); border-color: var(--border-2); }
.code pre { margin: 0; padding: 12px 14px; overflow-x: auto; max-height: 440px; }
.code code { font-family: var(--mono); font-size: 12.5px; line-height: 1.62; color: #d0d0d0; }

/* ── Düşünce Bloğu (.reasoning — Desktop) ── */
.reasoning { margin: 2px 0; border: none; border-radius: var(--r-1); }
.reasoning-head {
  display: flex; align-items: center; gap: 8px; min-height: 26px; padding: 2px 8px;
  font-size: 13px; border-radius: var(--r-2); cursor: pointer; user-select: none;
  color: var(--subtlest); transition: background 0.12s;
}
.reasoning-head:hover { background: var(--hover); }
.reasoning-head .grow { flex: 1; }
.r-label { font-weight: 500; color: var(--subtle); }
.think-note { color: var(--dim); font-size: 11.5px; }
.r-chevron { transition: transform 0.15s; display: inline-flex; opacity: 0.7; }
.reasoning.open .r-chevron { transform: rotate(90deg); }
.reasoning-body {
  margin: 2px 0 8px 18px; padding: 0 0 2px 13px; border-left: 1px solid var(--guide);
  color: var(--subtle); font-size: 13px; line-height: 1.68;
}
.reasoning-body pre { margin: 0; white-space: pre-wrap; font-family: inherit; font-size: inherit; }
.reasoning:not(.open) .reasoning-body { display: none; }
.think-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent-fg); animation: thinkPulse 1.2s infinite; }
@keyframes thinkPulse { 0%, 100% { opacity: 0.35; transform: scale(0.8); } 50% { opacity: 1; transform: scale(1); } }

/* ── ZCode Tarzı Araç Satırı (.tool — Desktop) ── */
.tool { margin: 2px 0; border: none; border-radius: var(--r-1); }
.tool-head {
  display: flex; align-items: center; gap: 8px; min-height: 26px; padding: 3px 8px;
  font-size: 13px; line-height: 20px; border-radius: var(--r-2); cursor: pointer;
  transition: background 0.12s;
}
.tool-head:hover { background: var(--hover); }
.tool-ico { color: var(--dim); display: inline-flex; }
.tool-kind { font-weight: 500; color: var(--subtle); white-space: nowrap; flex: 0 0 auto; }
.tool-sep { color: var(--subtlest); flex: 0 0 auto; }
.tool-args {
  font-size: 13px; color: var(--subtle); overflow: hidden;
  white-space: nowrap; text-overflow: ellipsis; flex: 0 1 auto; min-width: 0;
}
.tool-file { color: var(--text); }
.tool-dir { color: var(--dim); }
.tool-diffchip { display: inline-flex; gap: 6px; font-family: var(--mono); font-size: 11.5px; flex: 0 0 auto; }
.dc-add { color: var(--ok); }
.dc-del { color: var(--danger); }
.tstatus { width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; }
.tstatus.ok { color: var(--ok); }
.tstatus.err { color: var(--danger); }
.tool-toggle {
  font-size: 11px; color: var(--dim); border: 0; background: none; border-radius: var(--r-1);
  padding: 0 4px; display: inline-flex; align-items: center; justify-content: center;
  cursor: pointer; opacity: 0.7;
}
.tool-toggle .ico { transition: transform 0.15s; }
.tool.open .tool-toggle .ico { transform: rotate(90deg); }
.tool-body {
  margin: 2px 0 8px 18px; padding-left: 13px; border-left: 1px solid var(--guide);
}
.tool-body.collapsed { display: none; }
.tool-body pre {
  margin: 0; padding: 4px 0 6px; font-family: var(--mono); font-size: 12px; line-height: 1.55;
  color: #d0d0d0; max-height: 240px; overflow-y: auto; white-space: pre-wrap; word-break: break-word;
}

/* ── Kanıt Kartı (F07) ── */
.ev-card {
  margin: 8px 0; padding: 9px 11px; border: 1px solid var(--border);
  border-radius: var(--r-3); background: var(--bg-2); font-size: 11.5px;
}
.ev-head { display: flex; align-items: center; gap: 6px; color: var(--text); margin-bottom: 4px; }
.ev-row { display: flex; gap: 8px; padding: 1px 0; }
.ev-k { color: var(--muted); flex: 0 0 42px; }
.ev-v { color: var(--text); min-width: 0; word-break: break-word; font-variant-numeric: tabular-nums; }

/* ── Onay & Plan Kartları (.approval-card, .plan-card) ── */
.approval-card {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  margin: 8px 0 8px 24px; padding: 10px 14px;
  background: var(--mode-ask-bg); border: 1px solid var(--mode-ask-border);
  border-radius: var(--r-3); box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
}
.approval-card.sensitive { background: var(--danger-soft); border-color: var(--danger); }
.approval-card .ac-ico { color: var(--mode-ask); display: inline-flex; flex: 0 0 auto; }
.approval-card.sensitive .ac-ico { color: var(--danger-fg); }
.approval-card .ac-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1 1 200px; }
.approval-card .ac-main b { font-size: 12.8px; color: var(--text); font-weight: 600; }
.approval-card .ac-main small { font-size: 11.5px; color: var(--muted); }
.approval-card .ac-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.approval-card .ac-btn {
  padding: 5px 11px; border-radius: var(--r-2); font-size: 12px; font-weight: 600;
  border: 1px solid var(--border-2); background: var(--bg-3); color: var(--text); cursor: pointer;
}
.approval-card .ac-btn.primary { background: #e9e9e9; color: #161616; border-color: transparent; }
.approval-card .ac-btn.deny { color: var(--danger-fg); }
.approval-card.done { opacity: 0.9; }
.approval-card.done .ac-actions { display: none; }
.approval-card.done.ok { background: var(--ok-soft); border-color: var(--ok); }
.approval-card.done.ok .ac-ico, .approval-card.done.ok .ac-state { color: var(--ok); }
.approval-card.done.err { background: var(--danger-soft); border-color: var(--danger); }
.approval-card.done.err .ac-ico, .approval-card.done.err .ac-state { color: var(--danger-fg); }
/* ── Soru Kartı (question aracı) ── */
.qcard { display: flex; flex-direction: column; gap: 8px; background: var(--mode-ask-soft, rgba(245,158,11,.10)); border: 1px solid var(--mode-ask, #f59e0b); border-radius: 12px; padding: 10px 12px; margin-top: 6px; }
.qcard .qcard-head { display: flex; align-items: center; gap: 7px; color: var(--mode-ask, #f59e0b); }
.qcard .qcard-head b { font-size: 12.8px; color: var(--text); }
.qcard .qcard-row { display: flex; flex-direction: column; gap: 6px; padding-top: 4px; border-top: 1px dashed rgba(128,128,128,.25); }
.qcard .qcard-row b { font-size: 12.2px; color: var(--text); }
.qcard .qcard-row p { margin: 0; font-size: 11.8px; color: var(--muted); white-space: pre-wrap; }
.qcard .qcard-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.qcard .qcard-chip { border: 1px solid var(--line, #333); background: var(--soft, #fff1); color: var(--text); border-radius: 999px; padding: 5px 11px; font-size: 12px; }
.qcard .qcard-chip.on { background: var(--mode-ask, #f59e0b); border-color: transparent; color: #111; font-weight: 700; }
.qcard .qcard-free { background: var(--soft, #fff1); border: 1px solid var(--line, #333); border-radius: 8px; color: var(--text); padding: 7px 9px; font-size: 12.4px; }
.qcard .qcard-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.qcard .qcard-note { font-size: 11.5px; color: var(--muted); }

.plan-card {
  margin: 10px 0 10px 24px; padding: 12px 14px;
  background: var(--bg-2); border: 1px solid var(--border-2);
  border-radius: var(--r-3); box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
}
.plan-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; color: var(--accent-fg); font-size: 13.5px; }
.plan-head b { color: var(--text); }
.plan-card pre {
  margin: 0 0 10px; font-family: var(--mono); font-size: 12.5px; line-height: 1.55;
  color: var(--text); max-height: 200px; overflow-y: auto; white-space: pre-wrap;
}
.plan-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.btn-primary {
  padding: 6px 14px; border-radius: var(--r-2); font-size: 12.5px; font-weight: 600;
  border: 0; background: var(--accent); color: #fff; cursor: pointer;
}
.btn-primary:hover { filter: brightness(1.1); }
.btn-ghost {
  padding: 6px 12px; border-radius: var(--r-2); font-size: 12.5px; font-weight: 500;
  border: 1px solid var(--border-2); background: transparent; color: var(--text); cursor: pointer;
}
.btn-ghost:hover { background: var(--hover); }

.queue-strip {
  display: inline-flex; align-items: center; gap: 7px; padding: 4px 10px;
  border-radius: var(--r-2); background: var(--hover-2); border: 1px solid var(--border);
  font-size: 11.5px; color: var(--dim); margin-bottom: 8px;
}
.msg-actions { margin-top: 8px; display: flex; gap: 8px; }
.msg-error {
  margin-top: 8px; padding: 8px 12px; border-radius: var(--r-2); font-size: 12.5px;
  background: var(--danger-soft); border: 1px solid rgba(239, 68, 68, 0.3); color: var(--danger-fg);
}
.msg-error.live { background: var(--warn-soft); border-color: rgba(234, 179, 8, 0.3); color: var(--warn); }

/* ── Boş Durum (#emptyState — Desktop) ── */
.empty { text-align: center; color: var(--dim); padding: 40px 16px; }
.empty-inner { max-width: 600px; margin: 0 auto; display: flex; flex-direction: column; align-items: center; gap: 14px; }
.empty-mark { color: var(--accent-fg); }
.empty-logo { font-size: 28px; font-weight: 700; color: var(--strong); letter-spacing: -0.02em; }
.empty-logo span { color: var(--accent-fg); }
.empty-sub { font-size: 13.5px; color: var(--muted); line-height: 1.55; white-space: pre-line; }
.empty-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; width: 100%; margin-top: 10px; }
.empty-card {
  display: flex; flex-direction: column; align-items: flex-start; gap: 4px; padding: 14px;
  border-radius: var(--r-3); border: 1px solid var(--border); background: var(--bg-2);
  text-align: left; cursor: pointer; transition: border-color .15s, background .15s; font-family: inherit;
}
.empty-card:hover { border-color: var(--border-2); background: var(--bg-3); }
.ec-icon { color: var(--accent-fg); margin-bottom: 4px; }
.empty-card b { font-size: 13px; color: var(--text); }
.empty-card span { font-size: 11.5px; color: var(--dim); }
.sample-row { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin-top: 8px; }
.chip.sample { border-radius: 999px; font-size: 12px; }

/* ── Besteci (#composer / form#f — Desktop) ── */
.composer-shell {
  flex: 0 0 auto; padding: 6px 12px calc(10px + var(--safe-bottom));
  background: var(--bg); position: relative; z-index: 20;
}
.composer-box {
  width: min(var(--col), 100%); margin: 0 auto;
  display: flex; flex-direction: column; gap: 6px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.045), rgba(255, 255, 255, 0.012) 46%), var(--bg-2);
  border: 1px solid var(--border-2); border-radius: var(--r-5);
  padding: 11px 13px 9px; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
  transition: border-color .15s, box-shadow .15s;
}
.composer-box:focus-within {
  border-color: rgba(56, 189, 248, 0.55);
  box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.14), 0 8px 28px rgba(0, 0, 0, 0.45);
}
textarea#t {
  width: 100%; resize: none; min-height: 26px; max-height: 180px; padding: 0;
  border: 0; background: transparent; color: var(--text); font-family: inherit;
  font-size: 14.2px; line-height: 1.5; outline: none; caret-color: var(--accent-fg);
}
textarea#t::placeholder { color: var(--dim); }
.composer-toolbar {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  padding-top: 2px;
}
.ct-left { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ct-right { display: flex; align-items: center; gap: 8px; margin-left: auto; flex: 0 0 auto; }
.chip {
  display: inline-flex; align-items: center; gap: 5px; padding: 4px 8px; border-radius: var(--r-2);
  border: 1px solid var(--border); background: var(--bg-3); color: var(--muted);
  font-size: 12px; font-family: inherit; cursor: pointer; white-space: nowrap;
}
.chip:hover { color: var(--text); border-color: var(--border-2); }
.att-chip { width: 28px; height: 28px; padding: 0; border-radius: 999px; justify-content: center; }
.perm-chip { font-weight: 600; }
.perm-chip[data-perm="full"] { color: var(--mode-full); background: var(--mode-full-bg); border-color: var(--mode-full-border); }
.perm-chip[data-perm="ask"] { color: var(--mode-ask); background: var(--mode-ask-bg); border-color: var(--mode-ask-border); }
.perm-chip[data-perm="plan"] { color: var(--mode-plan); background: var(--mode-plan-bg); border-color: var(--mode-plan-border); }
.perm-chev { font-size: 9px; opacity: 0.75; margin-left: 2px; }
.effort-chip { padding: 4px 6px; }
.eff-bar { display: inline-block; width: 3px; height: 14px; border-radius: 2px; background: var(--ok); }
.send-btn {
  width: 32px; height: 32px; border-radius: var(--r-3); border: 0;
  background: linear-gradient(180deg, #ffffff, #dcdcdc); color: #161616;
  display: grid; place-items: center; cursor: pointer;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3); transition: transform 0.1s, filter 0.15s;
}
.send-btn:hover { filter: brightness(1.08); }
.send-btn:active { transform: scale(0.96); }
.send-btn.stop {
  background: linear-gradient(180deg, #f87171, #dc2626); color: #fff;
  box-shadow: 0 4px 16px rgba(239, 68, 68, 0.4);
}
.composer-hint {
  width: min(var(--col), 100%); margin: 6px auto 0; display: flex; gap: 8px;
  font-size: 11px; color: var(--dim);
}
.task-pill-bar {
  display: flex; align-items: center; justify-content: space-between;
  width: min(var(--col), 100%); margin: 0 auto 6px;
  background: var(--bg-2); border: 1px solid var(--border-2); border-radius: var(--r-3);
  padding: 6px 12px; font-size: 12px; color: var(--muted);
}
.task-pill-bar button {
  border: 0; background: var(--danger-soft); color: var(--danger-fg); border-radius: var(--r-1);
  padding: 3px 8px; font-size: 11.5px; font-weight: 600; cursor: pointer;
}

/* ── Dosyalar & Terminal Görünümü ── */
.ws-sheet-bar {
  display: flex; align-items: center; gap: 8px; padding: 4px 0 10px;
  border-bottom: 1px solid var(--border); margin-bottom: 12px;
}
.ws-tab-btn {
  border: 0; background: var(--bg-3); color: var(--muted); padding: 6px 10px;
  border-radius: var(--r-1); font-size: 12.5px; font-family: inherit; cursor: pointer;
  display: inline-flex; align-items: center; gap: 6px;
}
.ws-tab-btn.on { background: var(--hover-3); color: var(--text); font-weight: 600; }
.crumbs { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--muted); margin-bottom: 10px; }
.fitem {
  display: flex; align-items: center; gap: 9px; padding: 8px 10px;
  border-radius: var(--r-2); cursor: pointer; transition: background .12s;
}
.fitem:hover { background: var(--hover); }
.fico { color: var(--muted); display: inline-flex; }
.fname { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fsize { font-size: 11.5px; color: var(--dim); font-variant-numeric: tabular-nums; }
.code-view {
  background: var(--bg-code); border: 1px solid var(--border); border-radius: var(--r-3);
  overflow: auto; max-height: 70vh; font-family: var(--mono); font-size: 12.5px;
}
.code-line { display: flex; padding: 1px 6px; }
.code-line.add { background: rgba(34, 197, 94, 0.14); color: #86efac; }
.code-line.del { background: rgba(239, 68, 68, 0.16); color: #fca5a5; }
.code-ln { width: 38px; color: var(--dim); flex: 0 0 auto; user-select: none; }
.code-txt { white-space: pre-wrap; word-break: break-all; }
.term {
  background: var(--bg-code); color: var(--text); font-family: var(--mono);
  font-size: 12px; border: 1px solid var(--border); border-radius: var(--r-3);
  padding: 12px; min-height: 40vh; max-height: 56vh; overflow-y: auto; white-space: pre-wrap;
}
.term-keys { display: flex; gap: 6px; overflow-x: auto; padding: 8px 0 6px; }
.term-keys button {
  border: 1px solid var(--border); background: var(--bg-3); color: var(--muted);
  border-radius: var(--r-1); padding: 4px 8px; font-size: 11.5px; font-family: var(--mono); cursor: pointer;
}
.term-bar { display: flex; gap: 6px; margin-top: 6px; }
.term-bar input {
  flex: 1; min-width: 0; padding: 8px 10px; border-radius: var(--r-2);
  border: 1px solid var(--border); background: var(--bg-input); color: var(--text);
  font-family: var(--mono); font-size: 12.5px; outline: none;
}
.term-bar button {
  border: 0; border-radius: var(--r-2); padding: 0 14px;
  background: var(--accent); color: #fff; font-weight: 600; cursor: pointer;
}

/* ── Alt Çekmece (.sheet) ── */
.sheet {
  position: fixed; inset: 0; background: rgba(0, 0, 0, .6); backdrop-filter: blur(4px);
  display: flex; align-items: flex-end; justify-content: center; z-index: 60;
}
.sheet[hidden] { display: none !important; }
.sheet .box {
  width: 100%; max-width: 520px; max-height: 82dvh; overflow-y: auto;
  background: var(--bg-2); border-radius: var(--r-4) var(--r-4) 0 0;
  padding: 10px 14px calc(16px + var(--safe-bottom));
  border-top: 1px solid var(--border-2); box-shadow: 0 -8px 32px rgba(0, 0, 0, 0.5);
}
.sheet-handle { width: 36px; height: 4px; border-radius: 99px; background: var(--bg-4); margin: 2px auto 12px; }
.sheet h3 { margin: 0 4px 10px; font-size: 14px; font-weight: 600; color: var(--text); }
.sheet .srow {
  display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--border);
  border-radius: var(--r-2); background: var(--bg-3); margin-bottom: 6px; font-size: 13.5px;
  color: var(--text); cursor: pointer;
}
.sheet .srow:hover { background: var(--hover-3); border-color: var(--border-2); }
.sheet .srow .sico { color: var(--muted); display: inline-flex; }
.sheet .srow .grow { color: var(--dim); font-size: 12px; text-align: right; }
.sheet .srow.on { border-color: var(--accent); }
.sheet .srow.danger { color: var(--danger-fg); }
.sheet input {
  width: 100%; padding: 8px 11px; border-radius: var(--r-2); border: 1px solid var(--border-2);
  background: var(--bg-input); color: var(--text); font: inherit; font-size: 13px; margin-bottom: 8px; outline: none;
}
.pill {
  display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--dim);
  padding: 2px 8px; border-radius: 6px; background: var(--bg-3); margin-top: 4px;
}
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  width: 100%; padding: 9px 14px; border-radius: var(--r-2);
  border: 1px solid var(--border-2); background: var(--bg-3); color: var(--text);
  font: 500 13px/1.2 inherit; cursor: pointer; margin-top: 8px;
}

/* ── Yetki İsteme Kartı ── */
.auth-card {
  padding: 32px 20px; border: 1px solid var(--border-2); border-radius: var(--r-4);
  background: var(--bg-2); text-align: center; margin: 40px auto; max-width: 420px;
  box-shadow: 0 10px 30px rgba(0,0,0,0.4);
}
.auth-card b { font-size: 17px; display: block; margin: 10px 0 6px; color: var(--strong); }
.auth-card p { font-size: 13px; color: var(--muted); margin: 0 0 16px; line-height: 1.5; }
.auth-card input {
  width: 100%; padding: 10px 12px; border-radius: var(--r-2); border: 1px solid var(--border-2);
  background: var(--bg-input); color: var(--text); font: inherit; margin-bottom: 10px; text-align: center; outline: none;
}
.auth-card button {
  width: 100%; padding: 10px; border-radius: var(--r-2); border: 0; background: var(--accent);
  color: #fff; font-weight: 600; font-size: 13.5px; cursor: pointer;
}

/* ── Duyarlı Tasarım: Masaüstü vs Mobil ── */
@media (max-width: 768px) {
  #sidebar.view-chat, #sidebar.view-files, #sidebar.view-term {
    display: none !important;
  }
  #main.view-list {
    display: none !important;
  }
  .sidebar { width: 100%; flex: 1; border-right: none; }
}
@media (min-width: 769px) {
  #back { display: none !important; }
}
</style></head><body>
<header id="titlebar">
  <div class="tb-left">
    <button class="icon-btn" id="back" hidden aria-label="Geri"></button>
    <div class="brand" id="brandBtn"><span class="brand-mark" id="brandMark"></span><span class="brand-name">reMona</span></div>
    <span class="tb-div"></span>
    <div class="tb-chat" id="tbChat">
      <button class="chat-title" id="btnTitle">Yeni sohbet</button>
      <span class="mode-badge" id="modeBadge">Sohbet</span>
      <button class="icon-btn" id="menu" aria-label="Menü"></button>
    </div>
    <b id="title" hidden>reMona</b>
  </div>
  <div class="tb-right">
    <button class="icon-btn" id="btnDrawer" aria-label="Dosyalar" title="Çalışma alanı dosyaları"></button>
    <button class="icon-btn" id="btnTermTop" aria-label="Terminal" title="Tümleşik terminal"></button>
    <button class="icon-btn" id="btnRefreshTop" aria-label="Yenile" title="Yenile"></button>
    <button class="icon-btn" id="btnSettingsTop" aria-label="Ayarlar" title="Ayarlar"></button>
    <span class="st-dot" id="dot"></span>
    <span class="st-text" id="st" hidden>hazır</span>
  </div>
</header>
<p class="banner" id="banner"></p>
<div class="toast-pill" id="toastPill"></div>
<div id="workspace">
  <aside id="sidebar" class="sidebar">
    <div class="side-top">
      <div class="screen-switch" id="screenSwitch" role="tablist">
        <button class="ss-btn on" id="ssChat" type="button" role="tab"><span class="ss-ico" id="ssChatIco"></span><span>Sohbet</span></button>
        <button class="ss-btn" id="ssCoder" type="button" role="tab"><span class="ss-ico" id="ssCoderIco"></span><span>Coder</span></button>
      </div>
      <div class="new-row">
        <button class="new-btn" id="btnNewChat" type="button"><span id="newChatIco"></span><span>Yeni sohbet</span></button>
      </div>
      <div class="search-wrap">
        <span id="searchIco"></span>
        <input id="searchInput" type="search" placeholder="Ara…  (pin:, proje:)" />
      </div>
      <nav class="side-nav">
        <button class="side-link" type="button" id="btnNavAuto"><span id="navAutoIco"></span><span>Automations</span></button>
        <button class="side-link" type="button" id="btnNavMarket"><span id="navMarketIco"></span><span>Plugin Marketplace</span></button>
      </nav>
    </div>
    <div id="chatList" class="chat-list">
      <div id="listItems"></div>
    </div>
    <div class="side-bottom">
      <button class="side-account" id="sideAccount" type="button">
        <span class="avatar-mark" id="saAvatar"></span>
        <span class="sa-main">
          <span class="sa-name" id="saName">reMona hesabı</span>
          <span class="sa-sub dim" id="saSub">Coder planı · hazır</span>
        </span>
        <span class="st-dot" id="saDot"></span>
      </button>
    </div>
  </aside>
  <main id="main">
    <div id="view" class="messages"></div>
    <div class="composer-shell" id="compShell">
      <div class="task-pill-bar" id="taskBar" hidden>
        <span class="spinner" id="taskSpin"></span>
        <span id="taskBarTxt">1 task running</span>
        <button type="button" id="bStop">Durdur</button>
      </div>
      <form id="f" class="composer-box">
        <textarea id="t" placeholder="reMona'ya bir şey sor…   (@ bağlam · / komutlar)" rows="1"></textarea>
        <div class="composer-toolbar">
          <div class="ct-left">
            <button type="button" class="chip att-chip" id="btnCompPlus" title="Ekle"></button>
            <button type="button" class="chip perm-chip" id="btnPerm" data-perm="full">
              <span id="permIcon"></span><span id="permLabel">Full access</span><span class="perm-chev">▾</span>
            </button>
            <button type="button" class="chip ws-chip" id="btnWs">
              <span id="wsIco"></span><span id="wsLabel">desktop</span>
            </button>
          </div>
          <div class="ct-right">
            <button type="button" class="chip runcfg-chip comp-model" id="btnCompModel">
              <span id="modelIco"></span><span id="modelLabel">model</span><span class="perm-chev">▾</span>
            </button>
            <button type="button" class="chip effort-chip" id="btnEffort" title="Düşünce eforu">
              <span id="effortIco"></span><span class="eff-bar"></span>
            </button>
            <button class="send send-btn" id="send" type="submit" title="Gönder"></button>
          </div>
        </div>
      </form>
      <div class="composer-hint" id="composerHint">
        <span id="hintMode">Coder · Full access · araçlar: desktop</span>
        <span class="grow"></span>
        <span class="dim">Enter gönder · Shift+Enter yeni satır</span>
      </div>
    </div>
  </main>
</div>
<div class="sheet" id="sheet" hidden><div class="box" id="sheetBox"></div></div>
<script>
const TOKEN = "";
const BASE = location.pathname.replace(/[^/]*$/, '') || '/';
const LS_DRAFT = 'remona.remote.draft.v1';
const LS_WAKE = 'remona.remote.wake.v1';
function lsGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* yoksay */ } }
function hashToken() {
  try {
    const m = /(?:^|[#&])t=([^&]+)/.exec(String(location.hash || ''));
    return m ? decodeURIComponent(m[1]) : '';
  } catch (e) { return ''; }
}
let T = hashToken();
try { if (location.hash && history.replaceState) history.replaceState(null, '', location.pathname + (location.search || '')); } catch (e) { /* yoksay */ }

// ── DOM & İkon Sistemi (innerHTML KULLANILMAZ) ────────────────────────────
function $(id) { return document.getElementById(id); }
function h(tag, props, kids) {
  const el = document.createElement(tag);
  if (props) for (const k in props) {
    const v = props[k];
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'value') el.value = v;
    else if (k === 'hidden') el.hidden = !!v;
    else if (k === 'disabled') el.disabled = !!v;
    else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of (kids || [])) if (kid !== null && kid !== undefined && kid !== false) el.appendChild(kid);
  return el;
}
function txt(s) { return document.createTextNode(String(s === null || s === undefined ? '' : s)); }
function clear(el) { if (el) el.textContent = ''; }

const SVG_NS = 'http:' + '//www.w3.org/2000/svg';
const ICONS = {
  mark: [
    ['rect', { x: '2', y: '2', width: '20', height: '20', rx: '5', fill: 'currentColor', opacity: '0.14' }],
    ['path', { d: 'M6.5 17.5V6.5l5.5 6.5 5.5-6.5v11', 'stroke-width': '2.2', stroke: 'currentColor' }]
  ],
  chat: [['path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }]],
  bolt: [['path', { d: 'M13 2 3 14h7l-1 8 11-14h-7l0-6z' }]],
  plus: [['line', { x1: '12', y1: '5', x2: '12', y2: '19' }], ['line', { x1: '5', y1: '12', x2: '19', y2: '12' }]],
  search: [['circle', { cx: '11', cy: '11', r: '7' }], ['line', { x1: '21', y1: '21', x2: '16.65', y2: '16.65' }]],
  clock: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 7v5l3 2' }]],
  plug: [['path', { d: 'M9 3v6M15 3v6' }], ['path', { d: 'M6 9h12v3a6 6 0 0 1-12 0z' }], ['line', { x1: '12', y1: '18', x2: '12', y2: '21' }]],
  folder: [['path', { d: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z' }]],
  gear: [['circle', { cx: '12', cy: '12', r: '3' }], ['path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z' }]],
  brain: [['path', { d: 'M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z' }], ['path', { d: 'M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z' }]],
  terminal: [['path', { d: 'm4 17 6-5-6-5' }], ['line', { x1: '12', y1: '19', x2: '20', y2: '19' }]],
  tool: [['path', { d: 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z' }]],
  file: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }], ['polyline', { points: '14 2 14 8 20 8' }]],
  diff: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }], ['line', { x1: '12', y1: '10', x2: '12', y2: '14' }], ['line', { x1: '10', y1: '12', x2: '14', y2: '12' }], ['line', { x1: '10', y1: '17', x2: '14', y2: '17' }]],
  send: [['path', { d: 'm22 2-7 20-4-9-9-4 20-7z' }], ['path', { d: 'M22 2 11 13' }]],
  stop: [['rect', { x: '6', y: '6', width: '12', height: '12', rx: '2', fill: 'currentColor' }]],
  chevron: [['polyline', { points: '9 6 15 12 9 18' }]],
  chevDown: [['polyline', { points: '6 9 12 15 18 9' }]],
  chevUp: [['polyline', { points: '18 15 12 9 6 15' }]],
  back: [['line', { x1: '19', y1: '12', x2: '5', y2: '12' }], ['polyline', { points: '12 19 5 12 12 5' }]],
  check: [['polyline', { points: '4.5 12.5 9.5 17.5 20 6.5' }]],
  x: [['line', { x1: '18', y1: '6', x2: '6', y2: '18' }], ['line', { x1: '6', y1: '6', x2: '18', y2: '18' }]],
  copy: [['rect', { x: '9', y: '9', width: '13', height: '13', rx: '2' }], ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }]],
  hand: [['path', { d: 'M18 11.5V6.5a1.5 1.5 0 0 0-3 0v5' }], ['path', { d: 'M15 11V5a1.5 1.5 0 0 0-3 0v6' }], ['path', { d: 'M12 11V6a1.5 1.5 0 0 0-3 0v7' }], ['path', { d: 'M9 13V9.5a1.5 1.5 0 0 0-3 0V14a7 7 0 0 0 7 7h1a7 7 0 0 0 7-7v-3.5' }]],
  bulb: [['path', { d: 'M9.5 18h5' }], ['path', { d: 'M10.5 21h3' }], ['path', { d: 'M12 3a6 6 0 0 1 3.6 10.8c-.6.5-.9 1.2-.9 1.9v.3h-5.4v-.3c0-.7-.3-1.4-.9-1.9A6 6 0 0 1 12 3z' }]],
  shield: [['path', { d: 'M12 3 4.5 6v6c0 4.4 3.2 7.6 7.5 9 4.3-1.4 7.5-4.6 7.5-9V6z' }]],
  globe: [['circle', { cx: '12', cy: '12', r: '9' }], ['line', { x1: '3', y1: '12', x2: '21', y2: '12' }], ['path', { d: 'M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.3-6.4 3.8-9z' }]],
  dots: [['circle', { cx: '12', cy: '5', r: '1.2', fill: 'currentColor' }], ['circle', { cx: '12', cy: '12', r: '1.2', fill: 'currentColor' }], ['circle', { cx: '12', cy: '19', r: '1.2', fill: 'currentColor' }]],
  refresh: [['path', { d: 'M20 11a8 8 0 1 0-2.3 5.7' }], ['polyline', { points: '20 5 20 11 14 11' }]],
  pin: [['path', { d: 'M12 17v5' }], ['path', { d: 'M9 3h6l1 7 2 3H6l2-3z' }]],
  archive: [['rect', { x: '2', y: '4', width: '20', height: '5', rx: '1' }], ['path', { d: 'M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9' }], ['line', { x1: '10', y1: '13', x2: '14', y2: '13' }]],
  trash: [['line', { x1: '3', y1: '6', x2: '21', y2: '6' }], ['path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6' }], ['path', { d: 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2' }]],
  lock: [['rect', { x: '4.5', y: '10.5', width: '15', height: '10', rx: '2' }], ['path', { d: 'M8 10.5V7.8a4 4 0 0 1 8 0v2.7' }]],
  up: [['polyline', { points: '9 14 4 9 9 4' }], ['path', { d: 'M20 20v-7a4 4 0 0 0-4-4H4' }]],
  close: [['line', { x1: '18', y1: '6', x2: '6', y2: '18' }], ['line', { x1: '6', y1: '6', x2: '18', y2: '18' }]],
  edit: [['path', { d: 'M12 20h9' }], ['path', { d: 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z' }]],
  warn: [['path', { d: 'M10.3 3.6 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0z' }], ['line', { x1: '12', y1: '9', x2: '12', y2: '13' }], ['line', { x1: '12', y1: '17', x2: '12.01', y2: '17' }]],
  help: [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M9.1 9a3 3 0 0 1 5.8 1c0 2-2.9 2.6-2.9 4.2' }], ['line', { x1: '12', y1: '17.4', x2: '12.01', y2: '17.4' }]],
};

const TOOL_LABELS = {
  bash: 'Terminal', shell: 'Terminal', terminal: 'Terminal',
  edit_file: 'Düzenleme', write_file: 'Yazma', read_file: 'Okuma',
  list_dir: 'Arama', glob: 'Arama', grep: 'Arama', search: 'Arama',
  browser: 'Tarayıcı', computer: 'Bilgisayar', skill: 'Beceri',
  memory: 'Bellek', todo: 'Görev', web_fetch: 'Getirme', web_search: 'Arama',
  subagents: 'Alt ajanlar', generate_image: 'Görsel',
};
const TOOL_ICONS = {
  bash: 'terminal', shell: 'terminal', terminal: 'terminal',
  edit_file: 'tool', write_file: 'file', read_file: 'file',
  list_dir: 'folder', glob: 'search', grep: 'search', search: 'search',
  browser: 'globe', computer: 'computer', skill: 'book',
  memory: 'brain', todo: 'list', web_fetch: 'globe', web_search: 'search',
  subagents: 'nodes', generate_image: 'image',
};

function ico(name, size) {
  const sz = String(size || 16);
  const mk = (t) => document.createElementNS ? document.createElementNS(SVG_NS, t) : document.createElement(t);
  const s = mk('svg');
  s.setAttribute('class', 'ico');
  s.setAttribute('width', sz);
  s.setAttribute('height', sz);
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.85');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  const shapes = ICONS[name] || ICONS.tool;
  for (const [tag, attrs] of shapes) {
    const c = mk(tag);
    for (const k in attrs) c.setAttribute(k, attrs[k]);
    s.appendChild(c);
  }
  return s;
}

// Statik DOM ikonlarını donat
if ($('back')) $('back').appendChild(ico('back', 17));
if ($('brandMark')) $('brandMark').appendChild(ico('mark', 19));
if ($('btnDrawer')) $('btnDrawer').appendChild(ico('folder', 16));
if ($('btnTermTop')) $('btnTermTop').appendChild(ico('terminal', 16));
if ($('btnRefreshTop')) $('btnRefreshTop').appendChild(ico('refresh', 16));
if ($('btnSettingsTop')) $('btnSettingsTop').appendChild(ico('gear', 16));
if ($('menu')) $('menu').appendChild(ico('dots', 16));
if ($('ssChatIco')) $('ssChatIco').appendChild(ico('chat', 13));
if ($('ssCoderIco')) $('ssCoderIco').appendChild(ico('bolt', 13));
if ($('newChatIco')) $('newChatIco').appendChild(ico('plus', 14));
if ($('searchIco')) $('searchIco').appendChild(ico('search', 13));
if ($('navAutoIco')) $('navAutoIco').appendChild(ico('clock', 14));
if ($('navMarketIco')) $('navMarketIco').appendChild(ico('plug', 14));
if ($('saAvatar')) $('saAvatar').appendChild(ico('mark', 18));
if ($('btnCompPlus')) $('btnCompPlus').appendChild(ico('plus', 14));
if ($('permIcon')) $('permIcon').appendChild(ico('bolt', 13));
if ($('wsIco')) $('wsIco').appendChild(ico('folder', 13));
if ($('modelIco')) $('modelIco').appendChild(ico('gear', 13));
if ($('effortIco')) $('effortIco').appendChild(ico('brain', 13));
if ($('send')) $('send').appendChild(ico('send', 16));

let toastTimer = null;
function toast(msg) {
  const el = $('toastPill');
  if (!el) return;
  el.textContent = String(msg || '');
  el.classList.add('on');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('on'); }, 1800);
}

function ago(ts) {
  const d = Date.now() - (Number(ts) || 0);
  if (!ts || d < 0) return 'şimdi';
  const m = Math.floor(d / 60000);
  if (m < 1) return 'şimdi';
  if (m < 60) return m + ' dk';
  const hr = Math.floor(m / 60);
  if (hr < 24) return hr + ' sa';
  return Math.floor(hr / 24) + ' g';
}
function bytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
function baseName(p) {
  const s = String(p || '').replace(/[\\\\/]+$/, '');
  if (!s) return '';
  const parts = s.split(/[\\\\/]/);
  return parts[parts.length - 1] || s;
}

// ── Durum ─────────────────────────────────────────────────────────────────
let S = null;
let view = 'list';          // list | chat | files | term
let mode = 'chat';          // chat | agent | arsiv
let q = '';
let searchOpen = false;
let deepIds = null;
let deepBusy = false;
let fsPath = '';
let fsData = null;
let fileData = null;
let termData = null;
let pending = '';
let lastRunning = false, startedAt = 0;
let es = null, esFails = 0, pollTimer = null, wakeLock = null, lastState = null;
// Bağlantı kipi: 'sse' canlı akış açık · 'live' canlı akış yok ama kanal
// SAĞLAM (uzun yoklama) · 'poll' aralıklı yoklama · 'idle' henüz kurulmadı.
let connMode = 'idle';
let liveToken = 0, liveFails = 0, wsRev = 0;
const LIVE_WAIT_MS = 12000;      // sunucunun beklediği süre (uzun yoklama)
const LIVE_ABORT_MS = 20000;     // ağ payı: yanıt gelmezse istek bırakılır
const LIVE_MAX_FAILS = 3;        // üst üste hata → aralıklı yoklamaya düş
// Yoğun akışta (masaüstü her karede yayınlar) uzun yoklama ANINDA döner;
// tur aralığına taban koymazsak istek hızı ağ gecikmesine bağlı kalır ve
// genel bağlantının dakikalık istek tavanını (240) zorlar. Taban, tazeliği
// yarım saniyenin altında tutarken istek sayısını ~100/dk'da sınırlar.
const LIVE_MIN_GAP_MS = 600;
let wantWake = lsGet(LS_WAKE) === '1';
let sheetOpen = false;
const openReasonings = new Set();
const expandedGroups = new Set();
let lastChatSig = '';

function setSt(text, color) {
  $('st').textContent = text;
  $('dot').style.background = color || 'var(--ok)';
  $('saDot').style.background = color || 'var(--ok)';
}
function banner(text) {
  $('banner').textContent = text || '';
  $('banner').classList.toggle('show', !!text);
}

// ── API ───────────────────────────────────────────────────────────────────
function apiFetch(path, opts) {
  opts = opts || {};
  const authHeaders = T ? { Authorization: 'Bearer ' + T, 'X-Remote-Token': T } : {};
  opts.headers = Object.assign(authHeaders, opts.headers || {});
  opts.credentials = 'same-origin';
  opts.cache = 'no-store';
  const url = path.charAt(0) === '/' ? BASE + path.slice(1) : path;
  return fetch(url, opts);
}
async function doAuth(tok) {
  if (!tok) return true;
  try {
    let profile = '';
    try { profile = new URLSearchParams(location.search).get('profile') || ''; } catch (e) { /* yoksay */ }
    const r = await fetch(BASE + '__auth', {
      method: 'POST',
      headers: profile ? { 'X-Remote-Token': tok, 'X-Remote-Profile': profile } : { 'X-Remote-Token': tok },
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const j = await r.json().catch(() => ({}));
    if (j && j.deviceToken) T = j.deviceToken;
    return r.ok;
  } catch (e) { return true; }
}
async function post(path, body) {
  try {
    const r = await apiFetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    if (r.status === 403) { lockOut(); return null; }
    let j = {};
    try { j = await r.json(); } catch (e) { j = {}; }
    if (!r.ok || j.ok === false) { banner('Komut uygulanamadı: ' + ((j && j.error) || ('HTTP ' + r.status))); return null; }
    banner('');
    return j;
  } catch (e) { offline(); return null; }
}
// get — okuma çağrısı. timeoutMs verilirse istek o süre sonunda bırakılır:
// uzun yoklama ağda takılırsa döngü kilitlenmesin.
async function get(path, timeoutMs) {
  let ctrl = null, timer = null;
  if (timeoutMs > 0 && typeof AbortController === 'function') {
    ctrl = new AbortController();
    timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeoutMs);
  }
  try {
    const r = await apiFetch(path, ctrl ? { signal: ctrl.signal } : undefined);
    if (r.status === 403) { lockOut(); throw new Error('403'); }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { if (timer) clearTimeout(timer); }
}

// ── Markdown Parser (Desktop Tam Eşleşme) ─────────────────────────────────
function inlineNodes(text) {
  const out = [];
  const re = /(\\*\\*[^*]+\\*\\*)|(\`[^\`]+\`)|(_[^_]+_)|(\\[[^\\]]+\\]\\([^)]+\\))/g;
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(txt(text.slice(last, m.index)));
    if (m[1]) {
      out.push(h('strong', { text: m[1].slice(2, -2) }));
    } else if (m[2]) {
      const codeStr = m[2].slice(1, -1);
      const isJs = /\\.(m?js|cjs|ts|tsx|jsx)$|\\(\\)$/.test(codeStr);
      out.push(h('code', { class: 'inline' }, [
        isJs ? h('span', { class: 'js-tag', text: 'JS' }) : null,
        txt(codeStr),
      ]));
    } else if (m[3]) {
      out.push(h('em', { text: m[3].slice(1, -1) }));
    } else if (m[4]) {
      const lm = /^\\[([^\\]]+)\\]\\(([^)]+)\\)$/.exec(m[4]);
      if (lm) out.push(h('a', { text: lm[1], href: lm[2], target: '_blank', rel: 'noreferrer' }));
      else out.push(txt(m[4]));
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(txt(text.slice(last)));
  return out;
}

function renderMarkdown(container, text) {
  const parts = String(text || '').split(String.fromCharCode(96, 96, 96));
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      let body = parts[i];
      let lang = 'kod';
      const nl = body.indexOf('\\n');
      if (nl >= 0 && /^[a-zA-Z0-9_+#.-]*$/.test(body.slice(0, nl).trim())) {
        lang = body.slice(0, nl).trim() || 'kod';
        body = body.slice(nl + 1);
      }
      const codeClean = body.replace(/\\n$/, '');
      const codeEl = h('div', { class: 'code' }, [
        h('div', { class: 'code-head' }, [
          h('span', { class: 'code-lang', text: lang }),
          h('button', {
            type: 'button', class: 'code-copy', text: 'Kopyala',
            onclick: function() {
              try {
                if (navigator.clipboard) navigator.clipboard.writeText(codeClean);
                this.textContent = 'Kopyalandı!';
                const btn = this;
                setTimeout(() => { btn.textContent = 'Kopyala'; }, 1500);
              } catch (e) {}
            }
          })
        ]),
        h('pre', null, [h('code', { text: codeClean })])
      ]);
      container.appendChild(codeEl);
      continue;
    }
    const lines = parts[i].split('\\n');
    let inList = false, listEl = null;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li].replace(/\\s+$/, '');
      if (!line) { inList = false; listEl = null; continue; }
      const hd = /^(#{1,4})\\s+(.*)$/.exec(line);
      const bullet = /^\\s*[-*]\\s+(.*)$/.exec(line);
      const numList = /^\\s*\\d+\\.\\s+(.*)$/.exec(line);
      const bq = /^>\\s*(.*)$/.exec(line);
      if (hd) {
        inList = false; listEl = null;
        const tag = 'h' + Math.min(4, hd[1].length + 2);
        container.appendChild(h(tag, null, inlineNodes(hd[2])));
      } else if (bullet || numList) {
        const itemText = (bullet && bullet[1]) || (numList && numList[1]);
        if (!inList || !listEl) {
          inList = true;
          listEl = h(numList ? 'ol' : 'ul');
          container.appendChild(listEl);
        }
        listEl.appendChild(h('li', null, inlineNodes(itemText)));
      } else if (bq) {
        inList = false; listEl = null;
        container.appendChild(h('blockquote', null, inlineNodes(bq[1])));
      } else {
        inList = false; listEl = null;
        container.appendChild(h('p', null, inlineNodes(line)));
      }
    }
  }
}

function shortModel(m) {
  const s = String(m || '');
  if (!s) return 'reMona';
  const parts = s.split('::').pop().split('/');
  return parts.length > 1 ? parts.slice(1).join('/') : parts[0];
}

// ── Başlık & Çalışma Alanı Çubuğu ──
function renderHeader() {
  const isHome = view === 'list';
  $('back').hidden = isHome;
  $('brandBtn').style.display = 'flex';
  $('tbChat').hidden = isHome;
  $('title').hidden = isHome;

  const on = S && S.chatId ? (S.title || 'Yeni sohbet') : 'Yeni sohbet';
  $('btnTitle').textContent = on;
  $('title').textContent = on;

  const isCoder = S && S.mode === 'agent';
  $('modeBadge').textContent = isCoder ? 'Coder' : 'Sohbet';
  $('modeBadge').classList.toggle('coder', isCoder);

  const running = !!(S && S.running);
  setSt(running ? 'çalışıyor…' : (S ? 'hazır' : 'bağlanıyor…'), running ? 'var(--warn)' : (S ? 'var(--ok)' : 'var(--dim)'));

  // Çalışan görev şeridi
  const tBar = $('taskBar');
  if (tBar) {
    const busyChats = S && Array.isArray(S.chats) ? S.chats.filter((c) => c.running).length : (running ? 1 : 0);
    const count = Math.max(running ? 1 : 0, busyChats);
    tBar.hidden = count === 0;
    if ($('taskBarTxt')) {
      $('taskBarTxt').textContent = running && S && S.activity
        ? String(S.activity)
        : (count + (count === 1 ? ' görev çalışıyor' : ' görev çalışıyor'));
    }
  }

  // Responsive layout sınıfları
  $('sidebar').className = 'sidebar view-' + view;
  $('main').className = 'view-' + view;
}

// ── Sohbet Listesi (#listItems & #chatList) ──
function visibleChats() {
  if (!S || !Array.isArray(S.chats)) return [];
  const wantArch = mode === 'arsiv';
  const wantMode = mode === 'agent' ? 'agent' : 'chat';
  const f = q.trim().toLowerCase();
  return S.chats.filter((c) => {
    if (mode !== 'arsiv' && c.mode !== wantMode) return false;
    if (!!c.archived !== wantArch) return false;
    if (deepIds) return deepIds.indexOf(c.id) >= 0;
    if (!f) return true;
    const blob = (c.title + ' ' + (c.preview || '') + ' ' + (c.project || '')).toLowerCase();
    return blob.indexOf(f) >= 0;
  });
}

function fillListItems(container) {
  clear(container);
  const list = visibleChats();
  if (!list.length) {
    container.appendChild(h('p', {
      class: 'empty',
      text: q ? 'Eşleşen sohbet yok' + (deepIds ? ' (mesaj içi arandı)' : ' — "derin" ile mesaj içinde ara')
              : 'Bu ekranda sohbet yok — yeni bir sohbet başlatın',
    }));
    return;
  }
  const defaultFolder = (S && S.roots && baseName(S.roots.workspace)) || 'desktop';
  const groups = new Map();
  for (const c of list) {
    const gName = c.project || baseName(c.workspace) || defaultFolder;
    if (!groups.has(gName)) groups.set(gName, []);
    groups.get(gName).push(c);
  }
  for (const [gName, items] of groups) {
    const gEl = h('div', { class: 'proj-group' });
    gEl.appendChild(h('div', { class: 'proj-head' }, [
      ico('folder', 14),
      h('span', { class: 'pname', text: gName }),
      h('button', {
        type: 'button', class: 'padd', title: 'Yeni sohbet',
        onclick: () => newChat(mode === 'agent' ? 'agent' : 'chat'),
      }, [ico('plus', 14)]),
    ]));
    for (const c of items) {
      const rightKids = [];
      if (c.pending) rightKids.push(h('span', { class: 'cbadge appr', text: c.pending + ' onay' }));
      if (c.unread) rightKids.push(h('span', { class: 'unread' }));
      if (c.running) rightKids.push(h('span', { class: 'cbadge run spin' }));
      else rightKids.push(h('span', { class: 'ctime', text: ago(c.updatedAt) }));
      rightKids.push(h('button', {
        class: 'dots-btn', type: 'button', title: 'İşlemler',
        onclick: (e) => { if (e && e.stopPropagation) e.stopPropagation(); openChatSheet(c); },
      }, [txt('⋮')]));

      const item = h('div', {
        class: 'citem' + (S && S.activeId === c.id ? ' on' : ''),
      }, [
        h('div', { class: 'cmain', onclick: () => openChat(c.id) }, [
          h('b', { text: c.title || 'Yeni sohbet' }),
          c.preview ? h('div', { class: 'cprev', text: c.preview }) : null,
        ]),
        h('div', { class: 'cdots' }, rightKids),
      ]);
      gEl.appendChild(item);
    }
    container.appendChild(gEl);
  }
}

function renderList() {
  const box = $('view');
  clear(box);
  if (!T && !S) {
    renderAuthPrompt(box);
    return;
  }
  const seg = h('div', { class: 'screen-switch seg' });
  for (const [id, ic, label] of [['chat', 'chat', 'Sohbet'], ['agent', 'bolt', 'Coder'], ['arsiv', 'archive', 'Arşiv']]) {
    seg.appendChild(h('button', {
      type: 'button', class: 'ss-btn ' + (mode === id ? 'on' : ''),
      onclick: () => {
        mode = id;
        deepIds = null;
        if ($('ssChat')) $('ssChat').classList.toggle('on', mode === 'chat');
        if ($('ssCoder')) $('ssCoder').classList.toggle('on', mode === 'agent');
        render();
      },
    }, [ico(ic, 14), txt(label)]));
  }
  box.appendChild(seg);

  const inp = h('input', { type: 'search', placeholder: 'Ara: başlık · son mesaj · proje', value: q });
  inp.addEventListener('input', () => {
    q = inp.value;
    deepIds = null;
    fillListItems(itemsBox);
    if ($('listItems') && $('listItems') !== itemsBox) fillListItems($('listItems'));
  });

  const searchRow = h('div', { class: 'searchrow' }, [
    h('div', { class: 'search-wrap' }, [ico('search', 14), inp]),
    h('button', {
      type: 'button', class: 'chip ' + (deepIds ? 'on' : ''),
      onclick: () => deepSearch(),
    }, [ico('bulb', 13), txt(deepIds ? 'derin ✓' : 'derin')]),
  ]);
  box.appendChild(searchRow);

  const itemsBox = h('div', { id: 'listItems', class: 'chat-list' });
  fillListItems(itemsBox);
  box.appendChild(itemsBox);

  if ($('listItems') && $('listItems') !== itemsBox) {
    fillListItems($('listItems'));
  }
}

function renderAuthPrompt(box) {
  const card = h('div', { class: 'auth-card' }, [
    ico('mark', 36),
    h('b', { text: 'reMona' }),
    h('p', { text: 'Masaüstünüzde Ayarlar → Mobil bölümündeki QR kodu okutun ya da bağlantı jetonunu girin:' }),
  ]);
  const inp = h('input', { type: 'text', placeholder: 'Bağlantı jetonu…' });
  const btn = h('button', { type: 'button', text: 'Bağlan' }, [txt('Bağlan')]);
  btn.onclick = () => {
    const v = inp.value.trim();
    if (!v) return;
    T = v;
    banner('');
    connect();
  };
  inp.onkeydown = (e) => { if (e.key === 'Enter') btn.click(); };
  card.appendChild(inp);
  card.appendChild(btn);
  box.appendChild(card);
}

// ── Araç Satırı (Tool Row — Desktop Birebir) ──
function calcDiff(out) {
  if (!out) return null;
  const lines = String(out).split('\\n');
  let adds = 0, dels = 0;
  for (const l of lines) {
    if (/^\\+[^+]/.test(l)) adds++;
    else if (/^-[^-]/.test(l)) dels++;
  }
  if (adds === 0 && dels === 0) return null;
  return { adds, dels };
}

function toolRow(t) {
  const rawArg = String(t.arg || t.detail || '');
  const rawName = String(t.name || t.label || 'araç');
  const label = TOOL_LABELS[rawName] || rawName;
  const iconName = TOOL_ICONS[rawName] || 'tool';
  const status = t.status || 'ok';

  let filePart = '', dirPart = '';
  if (rawArg) {
    const slash = Math.max(rawArg.lastIndexOf('/'), rawArg.lastIndexOf('\\\\'));
    if (slash >= 0) {
      filePart = rawArg.slice(slash + 1);
      dirPart = rawArg.slice(0, slash + 1);
    } else {
      filePart = rawArg;
    }
  }

  const outText = String(t.out || t.output || '');
  const diffParts = calcDiff(outText);

  const bodyEl = h('div', { class: 'tool-body' + (status === 'ok' && outText.length > 250 ? ' collapsed' : '') });
  if (outText) {
    bodyEl.appendChild(h('pre', { text: outText }));
  }

  const headKids = [
    h('span', { class: 'tool-ico' }, [ico(iconName, 14)]),
    h('span', { class: 'tool-kind', text: label }),
  ];

  if (filePart || rawArg) {
    headKids.push(h('span', { class: 'tool-sep', text: '·' }));
    headKids.push(h('span', { class: 'tool-args mono' }, [
      h('span', { class: 'tool-file', text: filePart || rawArg }),
      dirPart ? h('span', { class: 'tool-dir', text: ' ' + dirPart }) : null,
    ]));
  }

  if (diffParts) {
    headKids.push(h('span', { class: 'tool-diffchip' }, [
      diffParts.adds ? h('span', { class: 'dc-add', text: '+' + diffParts.adds }) : null,
      diffParts.dels ? h('span', { class: 'dc-del', text: '−' + diffParts.dels }) : null,
    ]));
  }

  headKids.push(h('span', { class: 'grow' }));

  if (status === 'running') {
    headKids.push(h('span', { class: 'spinner' }));
  } else if (status === 'err') {
    headKids.push(h('span', { class: 'tstatus err' }, [ico('x', 13)]));
  } else {
    headKids.push(h('span', { class: 'tstatus ok' }, [ico('check', 13)]));
  }

  headKids.push(h('button', { class: 'tool-toggle', type: 'button' }, [ico('chevron', 12)]));

  const headEl = h('div', {
    class: 'tool-head',
    onclick: () => {
      bodyEl.classList.toggle('collapsed');
      rowEl.classList.toggle('open', !bodyEl.classList.contains('collapsed'));
    }
  }, headKids);

  const rowEl = h('div', { class: 'tool ' + status + ' open', 'data-tool-name': rawName }, [
    headEl,
    bodyEl,
  ]);

  return rowEl;
}

// ── Kanıt Kartı (F07 — küçük ekranda fark · test · bütçe) ──
function evidenceCard(e) {
  if (!e || typeof e !== 'object') return null;
  const d = e.diff && typeof e.diff === 'object' ? e.diff : {};
  const t = e.test && typeof e.test === 'object' ? e.test : null;
  const b = e.budget && typeof e.budget === 'object' ? e.budget : null;
  const rows = [];
  const anyDiff = Number(d.add) || Number(d.del) || Number(d.files);
  rows.push(['Fark', anyDiff ? ('+' + (Number(d.add) || 0) + ' −' + (Number(d.del) || 0) + ' · ' + (Number(d.files) || 0) + ' dosya') : 'değişiklik yok']);
  if (t) {
    const bits = [(Number(t.passed) || 0) + '/' + (Number(t.testsRun) || 0)];
    if (Number(t.failed)) bits.push(Number(t.failed) + ' başarısız');
    else if (Number(t.skipped)) bits.push(Number(t.skipped) + ' atlandı');
    if (t.evidence === 'pass') bits.push('geçti');
    else if (t.evidence !== 'fail') bits.push('doğrulanmadı');
    if (t.runner) bits.push(t.runner);
    rows.push(['Test', bits.join(' · ')]);
  } else rows.push(['Test', 'test kaydı yok']);
  if (b) {
    const usd = Number(b.usd);
    const lim = Number(b.limitUsd);
    let s = '$' + (Number.isFinite(usd) ? usd.toFixed(2) : '0.00');
    if (lim > 0) s += ' / $' + lim.toFixed(2);
    if (Number(b.tokens) > 0) s += ' · ' + Number(b.tokens) + ' token';
    if (b.priced === false) s += ' · fiyat yok';
    rows.push(['Bütçe', s]);
  } else rows.push(['Bütçe', 'bütçe kaydı yok']);
  return h('div', { class: 'ev-card' }, [
    h('div', { class: 'ev-head' }, [ico('check', 13), h('b', { text: 'Kanıt özeti' })]),
    ...rows.map(([k, v]) => h('div', { class: 'ev-row' }, [
      h('span', { class: 'ev-k', text: k }),
      h('span', { class: 'ev-v', text: v }),
    ])),
  ]);
}

// ── Onay & Plan Kartları (Desktop Birebir) ──
function approvalCard(a) {
  if (a.status && a.status !== 'pending') {
    // Sözlük masaüstüyle (renderer/app.js) AYNI olmalı: ok → izin verildi,
    // err → reddedildi, bunların dışındaki karar → zaman aşımı. Zaman aşımına
    // düşen onay "reddedildi" DEĞİLDİR: çağrı hiç çalıştırılmadı, kart bunu
    // söyler (masaüstü de aynı metni yazar).
    const decided = a.status === 'ok' ? 'ok' : (a.status === 'err' ? 'err' : 'timeout');
    const isOk = decided === 'ok';
    const state = isOk ? 'izin verildi' : (decided === 'err' ? 'reddedildi' : 'zaman aşımı — çalıştırılmadı');
    return h('div', { class: 'approval-card done ' + (isOk ? 'ok' : 'err') }, [
      h('span', { class: 'ac-ico' }, [ico(isOk ? 'check' : (decided === 'err' ? 'x' : 'warn'), 16)]),
      h('div', { class: 'ac-main' }, [
        h('b', { text: a.tool + ' · ' }),
        h('span', { class: 'ac-state', text: state }),
      ]),
    ]);
  }
  return h('div', { class: 'approval-card' + (a.sensitive ? ' sensitive' : '') }, [
    h('span', { class: 'ac-ico' }, [ico(a.sensitive ? 'warn' : 'hand', 18)]),
    h('div', { class: 'ac-main' }, [
      h('b', { text: a.sensitive ? 'Hassas dosya — izin gerekiyor' : 'İzin gerekiyor' }),
      h('small', { text: (a.tool || '') + ' · ' + (a.detail || '') }),
    ]),
    h('div', { class: 'ac-actions' }, [
      h('button', { type: 'button', class: 'ac-btn primary', text: 'İzin ver', onclick: () => approveTool(a, true, false) }),
      a.sensitive ? null : h('button', { type: 'button', class: 'ac-btn', text: 'Her zaman', onclick: () => approveTool(a, true, true) }),
      h('button', { type: 'button', class: 'ac-btn deny', text: 'Reddet', onclick: () => approveTool(a, false, false) }),
    ]),
  ]);
}

function planCard(p) {
  return h('div', { class: 'plan-card' }, [
    h('div', { class: 'plan-head' }, [
      ico('bulb', 16),
      h('b', { text: 'Plan hazır — nasıl sürelim?' }),
    ]),
    h('pre', { text: p.text || '' }),
    h('div', { class: 'plan-actions' }, [
      h('button', { type: 'button', class: 'btn-primary', text: 'Otomatik düzenle', onclick: () => approvePlan('build') }),
      h('button', { type: 'button', class: 'btn-ghost', text: 'Tam erişim', onclick: () => { if (confirm('Tam erişimle sürülsün mü? Araçlar izin sormadan çalışır.')) approvePlan('full'); } }),
      h('button', { type: 'button', class: 'btn-ghost', text: 'Yalnız plan', onclick: () => dismissPlan() }),
    ]),
  ]);
}

// ── Soru Kartı (question aracı — masaüstündeki adım adım kartın telefona
// uyarlanmışı) ──
// Masaüstü kartlaştırması adım adım ilerler; telefonda TÜM sorular tek kartta
// listelenir (yukarı kaydırma her telefon için ucuz olduğu için bekleme
// pencerisi kısa kalmalı — tek ekranda yatarsın).
function questionCard(q) {
  if (!q || !q.id || !Array.isArray(q.questions) || !q.questions.length) return null;
  const picks = q.questions.map(() => new Set());
  const freeInputs = new Array(q.questions.length);
  const card = h('div', { class: 'qcard' });
  card.appendChild(h('div', { class: 'qcard-head' }, [
    ico('help', 16),
    h('b', { text: 'Soru — nasıl devam edelim?' }),
  ]));
  q.questions.forEach((qt, i) => {
    const row = h('div', { class: 'qcard-row' });
    row.appendChild(h('b', { text: qt.header || ('Soru ' + (i + 1)) }));
    if (qt.question) row.appendChild(h('p', { text: qt.question }));
    const opts = Array.isArray(qt.options) ? qt.options.slice(0, 6) : [];
    if (opts.length) {
      const chips = h('div', { class: 'qcard-chips' });
      const chipEls = [];
      opts.forEach((o, oi) => {
        const label = String((o && o.label) || '').slice(0, 120);
        if (!label) return;
        const chip = h('button', {
          type: 'button',
          class: 'qcard-chip',
          text: label,
          onclick: () => {
            if (qt.multiple) picks[i].has(oi) ? picks[i].delete(oi) : picks[i].add(oi);
            else { picks[i].clear(); picks[i].add(oi); }
            // Çipler DİZİDEN tazelenir: chips.children sahte DOM'da yok ve
            // gerçek DOM'da da sıra varsayımına bağlıydı (aynı kırılganlık).
            chipEls.forEach((c, ci) => c.classList.toggle('on', picks[i].has(ci)));
          },
        });
        chipEls.push(chip);
        chips.appendChild(chip);
      });
      row.appendChild(chips);
    }
    if (qt.multiple) row.appendChild(h('p', { text: 'birden fazla seçim yapabilirsin' }));
    // Serbest metin kutusu: referansı DİZİDE tutulur. collect() eskiden kutuyu
    // DOM'dan sınıfla yeniden buluyordu (querySelectorAll + sıra varsayımı);
    // kart DOM'u bir sarmalayıcıya taşınsa ya da satır sırası değişse sessizce
    // kırılıyordu (sahte DOM'da TypeError). Doğrudan referans bunu imkânsız kılar.
    const free = h('input', {
      type: 'text',
      class: 'qcard-free',
      placeholder: 'kendi yanıtını yaz…',
      autocapitalize: 'off',
      autocomplete: 'off',
    });
    freeInputs[i] = free;
    row.appendChild(free);
    card.appendChild(row);
  });
  const actions = h('div', { class: 'qcard-actions' }, []);
  const note = h('span', { class: 'qcard-note' });
  const sendBtn = h('button', { type: 'button', class: 'ac-btn primary', text: 'Gönder' });
  const dismissBtn = h('button', { type: 'button', class: 'ac-btn deny', text: 'Vazgeç' });
  actions.appendChild(sendBtn);
  actions.appendChild(dismissBtn);
  actions.appendChild(note);
  card.appendChild(actions);
  const clamp = (v) => String(v || '').trim().slice(0, 240);
  const collect = () => q.questions.map((qt, i) => {
    const free = clamp(freeInputs[i] && freeInputs[i].value);
    const out = Array.from(picks[i]).sort((a, b) => a - b)
      .map((oi) => String(qt.options[oi] && qt.options[oi].label || ''))
      .filter(Boolean);
    if (free && !out.includes(free)) out.push(free);
    return out;
  });
  const busy = (on) => {
    sendBtn.disabled = on;
    dismissBtn.disabled = on;
    freeInputs.forEach((el) => { if (el) el.disabled = on; });
  };
  sendBtn.addEventListener('click', async () => {
    busy(true);
    const answers = collect();
    if (!answers.some((a) => a.length)) {
      note.textContent = 'Yanıt boş — seç ya da yaz (kapatmak için Vazgeç)';
      busy(false);
      return;
    }
    const ok = await answerQuestion(q.id, { answers });
    if (ok) note.textContent = 'Yanıt gönderildi';
    else busy(false);
  });
  dismissBtn.addEventListener('click', async () => {
    busy(true);
    const ok = await answerQuestion(q.id, { dismissed: true });
    if (ok) note.textContent = 'Kapatıldı';
    else busy(false);
  });
  return card;
}
// answerQuestion — POST /api/answer; uç "yanıt boş" derse banner ile haber
// verir (kart pasif kalmaz, yeniden deneyebilir).
async function answerQuestion(id, body) {
  const r = await post('/api/answer', Object.assign({ id }, body || {}));
  if (!r) return false;
  const j = (typeof r === 'object') ? r : null;
  if (j && j.ok === false) { banner(String(j.error || 'yanıt iletilemedi')); return false; }
  banner('Telefondan soru yanıtlandı');
  return true;
}

// ── Mesaj DOM Oluşturucu ──
function messageEl(m, idx) {
  const isUser = m.role === 'user';
  const isAssistant = m.role === 'assistant';
  const msgClass = 'msg ' + (isUser ? 'user' : (isAssistant ? 'assistant' : 'sys')) + (m.pending ? ' pending' : '');
  const d = h('div', { class: msgClass });

  if (isUser) {
    const bubble = h('div', { class: 'msg-body' });
    bubble.appendChild(txt(m.text || ''));
    d.appendChild(bubble);
    return d;
  }

  // Asistan başlığı
  const whoText = (S && S.mode === 'agent') ? 'Coder' : 'reMona';
  const whenText = m.timestamp ? new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  d.appendChild(h('div', { class: 'msg-head' }, [
    h('span', { class: 'who', text: whoText }),
    h('span', { class: 'grow' }),
    whenText ? h('span', { class: 'when', text: whenText }) : null,
  ]));

  // Düşünce süreci (.reasoning)
  if (m.reasoning) {
    const rKey = (S && S.chatId ? S.chatId : 'd') + ':' + idx;
    const isOpen = openReasonings.has(rKey);
    const chars = m.reasoning.chars || (m.reasoning.text ? m.reasoning.text.length : 0);
    const note = chars ? chars + ' karakter' : '3 sn';
    const pre = h('pre', { text: m.reasoning.text || '', hidden: !isOpen });

    const head = h('div', {
      class: 'reasoning-head rethink',
      onclick: () => {
        pre.hidden = !pre.hidden;
        if (!pre.hidden) openReasonings.add(rKey); else openReasonings.delete(rKey);
        rEl.classList.toggle('open', !pre.hidden);
      }
    }, [
      h('span', { class: 'ico-wrap' }, [ico('brain', 14)]),
      h('span', { class: 'r-label', text: 'düşünce' }),
      h('span', { class: 'tool-sep', text: '·' }),
      h('span', { class: 'think-note', text: note }),
      h('span', { class: 'grow' }),
      h('span', { class: 'r-chevron' }, [ico('chevron', 12)]),
    ]);

    const rBody = h('div', { class: 'reasoning-body' }, [pre]);
    const rEl = h('div', { class: 'reasoning' + (isOpen ? ' open' : '') }, [head, rBody]);
    d.appendChild(rEl);
  }

  // Araç satırları (.tool)
  const tools = m.tools || [];
  for (const t of tools) {
    d.appendChild(toolRow(t));
  }

  // Markdown gövdesi
  if (m.text) {
    const body = h('div', { class: 'msg-body' });
    renderMarkdown(body, m.text);
    d.appendChild(body);
  }

  // Onay kartları
  for (const a of (m.approvals || [])) d.appendChild(approvalCard(a));

  // Soru kartı (question aracı bekliyor — yanıtlanınca SSE ile düşer)
  if (m.question) d.appendChild(questionCard(m.question));

  // Plan kartı
  if (m.plan) d.appendChild(planCard(m.plan));

  // Hata ve durum bildirimleri
  if (m.error) d.appendChild(h('div', { class: 'msg-error', text: 'hata: ' + m.error }));
  if (m.stopped) d.appendChild(h('div', { class: 'msg-error live', text: 'tur durduruldu — kısmi yanıt' }));

  // Kopyalama düğmesi
  if (m.text) {
    d.appendChild(h('div', { class: 'msg-actions' }, [
      h('button', {
        type: 'button', class: 'icon-btn', title: 'Kopyala',
        onclick: () => {
          try { if (navigator.clipboard) navigator.clipboard.writeText(m.text || ''); toast('Kopyalandı'); } catch (e) {}
        }
      }, [ico('copy', 13)])
    ]));
  }

  return d;
}

// ── Sohbet Çizimi (#view) ──
function renderChat() {
  const box = $('view');
  const stick = (box.scrollHeight - box.scrollTop - (box.clientHeight || 0)) < 80;
  clear(box);
  if (!T && !S) {
    renderAuthPrompt(box);
    return;
  }
  if (!S || !S.chatId) {
    renderEmptyState(box);
    return;
  }
  const ev = S.evidence && typeof S.evidence === 'object' ? S.evidence : null;
  if (ev && (ev.test || ev.budget || (ev.diff && (Number(ev.diff.files) || Number(ev.diff.add) || Number(ev.diff.del))))) {
    const card = evidenceCard(ev);
    if (card) box.appendChild(card);
  }
  if (S.pending && S.pending.plan) {
    box.appendChild(h('div', { class: 'queue-strip queue', text: 'Plan onayı bekleniyor — kart aşağıda.' }));
  }
  const msgs = S.messages || [];
  for (let i = 0; i < msgs.length; i++) box.appendChild(messageEl(msgs[i], i));
  if (pending) box.appendChild(messageEl({ role: 'user', text: pending, pending: true }, msgs.length));
  if (S.running) {
    box.appendChild(h('div', { class: 'msg-head' }, [h('span', { class: 'spinner' }), txt(' ' + (S.activity ? String(S.activity) : 'çalışıyor…'))]));
  }
  if (S.queueItems && S.queueItems.length) {
    box.appendChild(h('div', { class: 'queue-strip queue', text: 'kuyrukta: ' + S.queueItems.join(' · ') }));
  }
  if (S.pending && S.pending.canContinue) {
    box.appendChild(h('div', { class: 'msg-actions' }, [
      h('button', { type: 'button', class: 'btn-primary', text: 'Devam et', onclick: () => doCommand('continue') }),
    ]));
  }
  if (stick) box.scrollTop = box.scrollHeight;
}

// ── Çalışma Alanı: Dosyalar & Terminal ──
function renderWorkspaceBar(box) {
  const bar = h('div', { class: 'ws-sheet-bar' }, [
    h('button', {
      type: 'button', class: 'ws-tab-btn' + (view === 'files' && !fileData ? ' on' : ''),
      onclick: () => { fileData = null; go('files'); },
    }, [ico('file', 14), txt('Dosyalar')]),
    h('button', {
      type: 'button', class: 'ws-tab-btn' + (view === 'files' && fileData ? ' on' : ''),
      onclick: () => go('files'),
    }, [ico('diff', 14), txt('İnceleme')]),
    h('button', {
      type: 'button', class: 'ws-tab-btn' + (view === 'term' ? ' on' : ''),
      onclick: () => go('term'),
    }, [ico('terminal', 14), txt('Terminal')]),
  ]);
  bar.appendChild(h('span', { class: 'grow' }));
  bar.appendChild(h('button', {
    type: 'button', class: 'icon-btn', title: 'Kapat',
    onclick: () => go('chat'),
  }, [ico('close', 15)]));
  box.appendChild(bar);
}

function renderFiles() {
  const box = $('view');
  clear(box);
  renderWorkspaceBar(box);
  if (fileData) {
    box.appendChild(h('div', { class: 'crumbs' }, [
      h('span', { class: 'js-tag', text: 'DOSYA' }),
      h('span', { class: 'grow', text: fileData.name + (fileData.truncated ? ' (kırpıldı)' : '') }),
      h('span', { class: 'fsize', text: bytes(fileData.size) }),
    ]));
    const codeBox = h('div', { class: 'code-view' });
    const lines = String(fileData.content || '').split('\\n');
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const isAdd = /^\\+[^+]/.test(ln);
      const isDel = /^-[^-]/.test(ln);
      codeBox.appendChild(h('div', { class: 'code-line' + (isAdd ? ' add' : (isDel ? ' del' : '')) }, [
        h('span', { class: 'code-ln', text: String(i + 1) }),
        h('span', { class: 'code-txt', text: ln }),
      ]));
    }
    box.appendChild(codeBox);
    return;
  }
  const head = h('div', { class: 'crumbs' });
  head.appendChild(h('button', { type: 'button', class: 'icon-btn', onclick: () => loadFiles(fsPath, true) }, [ico('refresh', 13)]));
  head.appendChild(h('span', { class: 'grow', text: (fsData && fsData.path) || 'yükleniyor…' }));
  box.appendChild(head);
  if (!fsData) { box.appendChild(h('p', { class: 'empty', text: 'Dosyalar yükleniyor…' })); return; }
  if (fsData.parent && fsData.parent !== fsData.path) {
    box.appendChild(h('div', { class: 'fitem', onclick: () => loadFiles(fsData.parent, true) }, [
      h('span', { class: 'fico' }, [ico('up', 15)]),
      h('span', { class: 'fname', text: '..' }),
    ]));
  }
  if (!fsData.entries.length) box.appendChild(h('p', { class: 'empty', text: 'Klasör boş' }));
  for (const e of fsData.entries) {
    const isJs = !e.dir && /\\.(m?js|cjs|ts|tsx|jsx)$/.test(e.name);
    box.appendChild(h('div', {
      class: 'fitem',
      onclick: () => (e.dir ? loadFiles(e.path, true) : openFile(e.path)),
    }, [
      isJs ? h('span', { class: 'js-tag', text: 'JS' }) : h('span', { class: 'fico' }, [ico(e.dir ? 'folder' : 'file', 15)]),
      h('span', { class: 'fname', text: e.name }),
      e.dir ? h('span', { class: 'fsize', text: e.count + '' }) : h('span', { class: 'fsize', text: bytes(e.size) }),
    ]));
  }
}

function renderTerm() {
  const box = $('view');
  clear(box);
  renderWorkspaceBar(box);
  const d = termData || {};
  if (!d.open) {
    box.appendChild(h('p', { class: 'empty', text: 'Bu sohbet için masaüstünde açık kabuk yok. Terminali masaüstünde açın (Ctrl+J); oturum ana süreçte yaşar, web aynı kabuğu görür.' }));
    return;
  }
  box.appendChild(h('div', { class: 'crumbs' }, [
    ico('terminal', 14),
    h('span', { class: 'grow', text: 'kabuk: ' + (d.shell || '?') }),
    h('button', { type: 'button', class: 'icon-btn', onclick: () => loadTerm(true) }, [ico('refresh', 13)]),
  ]));
  box.appendChild(h('div', { class: 'term', id: 'termBox', text: d.tail || '(çıktı yok)' }));
  const keys = h('div', { class: 'term-keys' });
  for (const [lbl, cmd] of [['Ctrl+C', '\\x03'], ['pwd', 'pwd\\r'], ['ls', 'ls\\r'], ['git status', 'git status\\r']]) {
    keys.appendChild(h('button', {
      type: 'button', text: lbl,
      onclick: async () => {
        const r = await post('/api/term', { data: cmd });
        if (r) setTimeout(() => loadTerm(true), 250);
      },
    }));
  }
  box.appendChild(keys);
  const inp = h('input', { type: 'text', placeholder: 'komut yazıp Enter…', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
  const sendTerm = async () => {
    const data = String(inp.value || '');
    if (!data) return;
    inp.value = '';
    const r = await post('/api/term', { data: data + '\\r' });
    if (r) setTimeout(() => loadTerm(true), 250);
  };
  inp.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    await sendTerm();
  });
  box.appendChild(h('div', { class: 'term-bar' }, [
    inp,
    h('button', { type: 'button', text: 'Çalıştır', onclick: sendTerm }),
  ]));
  const tb = $('termBox');
  if (tb) tb.scrollTop = tb.scrollHeight;
}

// ── İstekler & Komutlar ──
async function loadFiles(pathArg, goFiles) {
  if (goFiles) view = 'files';
  try {
    const j = await get('/api/files' + (pathArg ? '?path=' + encodeURIComponent(pathArg) : ''));
    if (j && j.ok) { fsData = j; fsPath = j.path; }
    else banner('Dosyalar okunamadı: ' + ((j && j.error) || '?'));
  } catch (e) { if (String(e.message) !== '403') banner('Dosyalar okunamadı — ağ?'); }
  render();
}
async function openFile(pathArg) {
  try {
    const j = await get('/api/file?path=' + encodeURIComponent(pathArg));
    if (j && j.ok) fileData = j; else banner('Dosya açılamadı: ' + ((j && j.error) || '?'));
  } catch (e) {}
  renderFiles();
}
async function loadTerm(force) {
  try {
    const j = await get('/api/term' + (S && S.chatId ? '?chat=' + encodeURIComponent(S.chatId) : ''));
    if (j && j.ok) termData = j;
  } catch (e) {}
  if (force) renderTerm(); else render();
}
async function deepSearch() {
  if (deepIds) { deepIds = null; render(); return; }
  if (!q.trim() || deepBusy) return;
  deepBusy = true;
  try {
    const j = await get('/api/search?q=' + encodeURIComponent(q.trim()));
    deepIds = Array.isArray(j.ids) ? j.ids : [];
    banner(deepIds.length ? deepIds.length + ' sohbet mesaj içeriğinde eşleşti' : 'Mesaj içeriğinde eşleşme yok');
  } catch (e) {}
  deepBusy = false;
  render();
}

async function doCommand(kind, payload) {
  const r = await post('/api/' + kind, payload || {});
  if (r) redrawNow();
  return r;
}
async function openChat(id) {
  const r = await post('/api/open', { id: id });
  if (r) { view = 'chat'; lastChatSig = ''; render(); updateComposer(); }
}
function newChat(m) {
  doCommand('new', { mode: m }).then((r) => {
    if (r) {
      view = 'chat';
      lastChatSig = '';
      render();
      updateComposer();
      toast(m === 'agent' ? 'Yeni Coder görevi' : 'Yeni sohbet');
    }
  });
}
async function approveTool(a, allow, always) {
  const r = await post('/api/approve', {
    kind: 'tool', id: a.id, allow: allow, always: always,
    summaryHash: a.summaryHash || '',
  });
  if (r) banner(allow ? 'İzin verildi' : 'Reddedildi');
}
async function approvePlan(exec) {
  const ph = S && S.pending && S.pending.plan ? S.pending.plan.summaryHash : '';
  const r = await post('/api/approve', { kind: 'plan', exec: exec, summaryHash: ph || '' });
  if (r) banner('Plan onaylandı — koşu başlıyor');
}
async function dismissPlan() {
  const ph = S && S.pending && S.pending.plan ? S.pending.plan.summaryHash : '';
  const r = await post('/api/approve', { kind: 'plan', exec: '', summaryHash: ph || '' });
  if (r) banner('Plan kapatıldı');
}

// ── Alt Çekmeceler (Sheets) ──
function closeSheet() { sheetOpen = false; $('sheet').hidden = true; clear($('sheetBox')); }
function openSheet(title, rows) {
  const box = $('sheetBox');
  clear(box);
  box.appendChild(h('div', { class: 'sheet-handle' }));
  box.appendChild(h('h3', { text: title }));
  for (const r of rows) box.appendChild(r);
  box.appendChild(h('div', { class: 'srow', onclick: closeSheet }, [txt('Kapat')]));
  sheetOpen = true;
  $('sheet').hidden = false;
}
$('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) closeSheet(); });
function srow(label, sub, on, danger, iconName) {
  return h('div', { class: 'srow' + (on ? ' on' : '') + (danger ? ' danger' : ''), onclick: () => on && on() }, [
    iconName ? h('span', { class: 'sico' }, [ico(iconName, 16)]) : null,
    h('span', { class: 'grow', text: label, style: 'flex:1;text-align:left;color:inherit;font-size:inherit' }),
    sub ? h('span', { class: 'grow', text: sub }) : null,
  ]);
}
const EFFORT_LABELS = {
  none: 'kapalı', minimal: 'en az', low: 'düşük', medium: 'orta',
  high: 'yüksek', xhigh: 'çok yüksek', max: 'maks',
};
const EFFORT_FALLBACK = ['low', 'medium', 'high', 'xhigh', 'max'];
function effortPairs() {
  const models = (S && S.models) || [];
  const cur = String((S && S.model) || '');
  const hit = models.find((m) => m && m.id === cur);
  const fromEndpoint = (hit && Array.isArray(hit.effort)) ? hit.effort : [];
  const seen = new Set();
  const vals = [];
  const labels = [];
  for (const x of fromEndpoint) {
    const v = String((x && x.value) || '').trim().toLowerCase().slice(0, 24);
    if (!v || seen.has(v)) continue;
    seen.add(v);
    vals.push(v);
    labels.push(String((x && x.label) || '') || (EFFORT_LABELS[v] || v));
  }
  if (!vals.length) for (const v of EFFORT_FALLBACK) { vals.push(v); labels.push(EFFORT_LABELS[v] || v); }
  return [['', 'varsayılan']].concat(vals.map((v, i) => [v, labels[i]]));
}

function openConfigSheet() {
  const cfg = (S && S.config) || {};
  openSheet('Çalıştırma ayarları', [
    srow('Model', shortModel(S && S.model), () => openModelSheet(), false, 'gear'),
    srow('Düşünme eforu', cfg.effort || 'varsayılan', () => openPickSheet('Efor', effortPairs(), cfg.effort || '', (v) => doCommand('config', { effort: v })), false, 'brain'),
    srow('Arama', cfg.search === 'local' ? 'uygulama araması' : (cfg.search === 'native' ? 'web araması' : 'kapalı'), () => openPickSheet('Arama', [['', 'kapalı'], ['native', 'web araması'], ['local', 'uygulama araması']], cfg.search || '', (v) => doCommand('config', { search: v })), false, 'globe'),
    srow('İzin modu', cfg.perm === 'plan' ? 'plan modu' : (cfg.perm === 'ask' ? 'izin sor' : (cfg.perm === 'build' ? 'düzenle' : 'tam erişim')), () => openPermSheet(), false, 'shield'),
    srow('Dosyalar', 'çalışma alanı', () => { closeSheet(); go('files'); }, false, 'folder'),
    srow('Terminal', 'açık kabuk', () => { closeSheet(); go('term'); }, false, 'terminal'),
  ]);
}
function openPermSheet() {
  const cfg = (S && S.config) || {};
  openPickSheet('İzin modu', [
    ['plan', 'Plan modu'],
    ['ask', 'İzin sor'],
    ['build', 'Düzenle'],
    ['full', 'Tam erişim'],
  ], cfg.perm || 'full', (v) => {
    if (v === 'full' && cfg.perm !== 'full' && !confirm('Tam erişim açılsın mı? Araçlar izin sormadan çalışır.')) return;
    doCommand('config', { perm: v });
  });
}
function openModelSheet() {
  const models = (S && S.models) || [];
  const inp = h('input', { type: 'text', placeholder: 'model ara…', autocapitalize: 'off', spellcheck: 'false' });
  const listBox = h('div');
  const draw = () => {
    clear(listBox);
    const f = inp.value.trim().toLowerCase();
    const hits = models.filter((m) => !f || m.id.toLowerCase().indexOf(f) >= 0 || (m.name || '').toLowerCase().indexOf(f) >= 0);
    if (!hits.length) listBox.appendChild(h('p', { class: 'empty', text: 'Model yok' }));
    for (const m of hits.slice(0, 60)) {
      listBox.appendChild(srow(m.name || m.id, m.id === (S && S.model) ? 'seçili' : '', () => { doCommand('config', { model: m.id }); closeSheet(); }, false, 'gear'));
    }
  };
  inp.addEventListener('input', draw);
  draw();
  const box = $('sheetBox');
  clear(box);
  box.appendChild(h('div', { class: 'sheet-handle' }));
  box.appendChild(h('h3', { text: 'Model' }));
  box.appendChild(inp);
  box.appendChild(listBox);
  box.appendChild(h('div', { class: 'srow', onclick: closeSheet }, [txt('Kapat')]));
  sheetOpen = true;
  $('sheet').hidden = false;
}
function openPickSheet(title, pairs, cur, apply) {
  openSheet(title, pairs.map(([v, label]) => srow(label, v === cur ? 'seçili' : '', () => { apply(v); closeSheet(); })));
}
function openChatSheet(c) {
  const rows = [
    srow('Aç', c.title, () => { closeSheet(); openChat(c.id); }),
    srow('Yeniden adlandır', '', async () => {
      const val = prompt('Yeni ad:', c.title || '');
      if (val === null) return;
      const name = String(val).trim();
      if (!name) return;
      closeSheet();
      await doCommand('rename', { id: c.id, title: name });
    }, false, 'edit'),
    srow(c.pinned ? 'Sabitlemeyi kaldır' : 'Sabitle', '', () => { closeSheet(); doCommand('pin', { id: c.id, pinned: !c.pinned }); }, false, 'pin'),
    srow(c.unread ? 'Okundu say' : 'Okunmadı işaretle', '', () => { closeSheet(); doCommand('unread', { id: c.id, unread: !c.unread }); }),
    srow(c.archived ? 'Arşivden çıkar' : 'Arşivle', '', () => { closeSheet(); doCommand('archive', { id: c.id, archived: !c.archived }); }, false, 'archive'),
    srow('Sil', '', () => {
      if (!confirm('"' + (c.title || 'sohbet') + '" silinsin mi? Bu işlem geri alınamaz.')) return;
      closeSheet();
      doCommand('delete', { id: c.id });
    }, true, 'trash'),
  ];
  openSheet(c.title || 'Sohbet', rows);
}
function openMenuSheet() {
  const c = S && S.chatId ? (S.chats || []).find((x) => x.id === S.chatId) : null;
  const rows = [
    srow('Yeni sohbet', 'standart sohbet', () => { closeSheet(); newChat('chat'); }, false, 'plus'),
    srow('Yeni Coder görevi', 'kod yazma modu', () => { closeSheet(); newChat('agent'); }, false, 'bolt'),
    srow('Dosyalar', 'çalışma alanı gezgini', () => { closeSheet(); go('files'); }, false, 'folder'),
    srow('Terminal', 'masaüstü kabuğu', () => { closeSheet(); go('term'); }, false, 'terminal'),
    srow('Çalıştırma ayarları', 'model · efor · izin', () => { closeSheet(); openConfigSheet(); }, false, 'gear'),
    srow('Ekranı açık tut', wantWake ? 'açık ✓' : 'kapalı', () => {
      wantWake = !wantWake;
      lsSet(LS_WAKE, wantWake ? '1' : '0');
      applyWake();
      closeSheet();
    }),
    srow('Bağlantı jetonu', T ? T.slice(0, 6) + '…' + T.slice(-4) : 'jeton yok', () => {
      const val = prompt('Bağlantı jetonu:', T || '');
      if (val !== null && val.trim()) {
        T = val.trim();
        closeSheet();
        connect();
      }
    }),
  ];
  if (c) {
    rows.push(srow('Sohbeti yeniden adlandır', '', async () => {
      const val = prompt('Yeni ad:', c.title || '');
      if (val === null) return;
      const name = String(val).trim();
      if (!name) return;
      closeSheet();
      await doCommand('rename', { id: c.id, title: name });
    }, false, 'edit'));
    rows.push(srow(c.pinned ? 'Sabitlemeyi kaldır' : 'Sabitle', '', () => { closeSheet(); doCommand('pin', { id: c.id, pinned: !c.pinned }); }, false, 'pin'));
    rows.push(srow(c.unread ? 'Okundu say' : 'Okunmadı işaretle', '', () => { closeSheet(); doCommand('unread', { id: c.id, unread: !c.unread }); }));
    rows.push(srow(c.archived ? 'Arşivden çıkar' : 'Arşivle', '', () => { closeSheet(); doCommand('archive', { id: c.id, archived: !c.archived }); }, false, 'archive'));
    rows.push(srow('Sohbeti sil', 'geri alınamaz', () => {
      if (!confirm('"' + (c.title || 'sohbet') + '" silinsin mi? Bu işlem geri alınamaz.')) return;
      closeSheet();
      doCommand('delete', { id: c.id });
    }, true, 'trash'));
  }
  openSheet('Menü', rows);
}

// ── Çizim Yöneticisi ──
function render() {
  renderHeader();
  fillListItems($('listItems'));
  const showComp = view === 'chat' || view === 'list';
  $('f').hidden = !showComp;
  $('compShell').hidden = !showComp;
  $('back').onclick = () => go('list');
  if (view === 'list') renderList();
  else if (view === 'chat') renderChat();
  else if (view === 'files') renderFiles();
  else renderTerm();
}
function go(v) {
  view = v;
  lastChatSig = '';
  if (v === 'files' && !fsData) { loadFiles('', false); return; }
  if (v === 'term') { loadTerm(true); render(); return; }
  render();
  updateComposer();
}
function redrawNow() { if (lastState) { lastState = null; lastChatSig = ''; render(); } }

// ── Durum Akışı ──
function stateSignature(j) {
  if (!j || typeof j !== 'object') return '';
  const msgs = Array.isArray(j.messages) ? j.messages : [];
  const last = msgs.length ? msgs[msgs.length - 1] : null;
  const chats = Array.isArray(j.chats) ? j.chats : [];
  return [
    j.rev || 0, j.chatId || '', j.activeId || '', j.mode || '', j.running ? 1 : 0,
    j.model || '', j.activity || '', j.queued || 0,
    msgs.length, last ? (last.text || '').length : 0,
    last && last.tools ? last.tools.length : 0,
    last && last.approvals ? last.approvals.length : 0,
    chats.length, chats.map((c) => c.id + ':' + (c.updatedAt || 0) + ':' + (c.running ? 1 : 0) + ':' + (c.pinned ? 1 : 0) + ':' + (c.archived ? 1 : 0) + ':' + (c.unread ? 1 : 0)).join(','),
    JSON.stringify(j.config || {}),
    JSON.stringify(j.pending || {}),
    JSON.stringify(j.evidence || {}),
    pending,
  ].join('|');
}
function applyState(j, fromBackgroundPoll) {
  if (!j || typeof j !== 'object') return;
  S = j;
  lastState = j;
  // Uzun yoklamanın dayanağı: bir sonraki istek bu rev'den SONRASINI bekler.
  wsRev = Number(j.rev) || 0;
  startedAt = Number(j.startedAt) || 0;
  lastRunning = j.running === true;
  if (fromBackgroundPoll) {
    renderHeader();
    updateComposer();
    if (view === 'files' || view === 'term') return;
    if (view === 'list' && document.activeElement && document.activeElement.tagName === 'INPUT') {
      const box = $('listItems');
      if (box) { fillListItems(box); return; }
    }
    const sig = stateSignature(j);
    if (sig && sig === lastChatSig) return;
    lastChatSig = sig;
  } else {
    lastChatSig = stateSignature(j);
  }
  render();
  updateComposer();
}

function updateComposer() {
  const running = !!(S && S.running);
  const hasText = !!$('t').value.trim();
  const isStop = running && !hasText;
  const btn = $('send');
  btn.classList.toggle('stop', isStop);
  clear(btn);
  btn.appendChild(ico(isStop ? 'stop' : 'send', 16));
  btn.appendChild(h('span', { class: 'sr-only', text: isStop ? 'Durdur' : 'Gönder' }));

  const mBtn = $('btnCompModel');
  if (mBtn) {
    $('modelLabel').textContent = shortModel(S && S.model);
  }

  const pChip = $('btnPerm');
  if (pChip) {
    const curPerm = (S && S.config && S.config.perm) || 'full';
    pChip.setAttribute('data-perm', curPerm);
    const pLabels = { full: 'Full access', ask: 'Değişiklikten önce sor', plan: 'Plan modu', build: 'Otomatik düzenle' };
    $('permLabel').textContent = pLabels[curPerm] || curPerm;
  }

  const wsName = (S && S.roots && baseName(S.roots.workspace)) || 'desktop';
  if ($('wsLabel')) $('wsLabel').textContent = wsName;
  if ($('hintMode')) {
    const isCoder = S && S.mode === 'agent';
    $('hintMode').textContent = isCoder ? ('Coder · ' + ($('permLabel').textContent || 'Full access') + ' · araçlar: ' + wsName) : 'Sohbet';
  }

  $('t').placeholder = running ? 'Mesaj yaz — koşuya iletilir…' : (S && S.mode === 'agent' ? 'Görevi yaz…   (@ bağlam · / komutlar)' : 'reMona\\'ya bir şey sor…   (@ bağlam · / komutlar)');
  $('t').disabled = !S;
}
async function pull(fromBackgroundPoll) { applyState(await get('/api/state'), fromBackgroundPoll); }

function startPoll(fast) {
  if (pollTimer) return;
  pollTimer = setInterval(() => { pull(true).catch((e) => { if (String(e.message) === '403') lockOut(); else offline(); }); }, fast ? 1500 : 2500);
  pull(false).catch((e) => { if (String(e.message) === '403') lockOut(); else offline(); });
}
function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
function lockOut() {
  stopPoll();
  stopLive();
  if (es) { try { es.close(); } catch (e) {} es = null; }
  banner(T ? 'Bağlantı geçersiz — masaüstünde "QR\\'ı yenile" deyip yeniden okutun.'
           : 'Bağlantı adresi gerekli — masaüstünde Ayarlar → Mobil\\'den QR\\'ı okutun.');
  setSt(T ? 'jeton geçersiz' : 'jeton yok', 'var(--danger)');
}
// offline — GERÇEKTEN kopuk. "Canlı akış yok" ile karıştırılmaz: genel
// bağlantıda canlı akış hep yoktur, orası kopukluk değildir.
function offline() {
  banner(connMode === 'live' || connMode === 'poll'
    ? 'Bağlantı koptu — masaüstü kapalı ya da genel bağlantı düştü. Yeniden deneniyor…'
    : 'Bağlantı yok — sunucu kapalı ya da ağ değişti: aynı ağda mısınız?');
  setSt('bağlantı yok', 'var(--danger)');
}
function online() { banner(''); }

// ── Uzun yoklama (canlı akışın yerine geçen yol) ──────────────────────────
// Genel bağlantı SSE taşımaz; buna karşılık sunucu /api/state?wait&rev
// ile bekleyebilir: istek, masaüstü YENİ DURUM YAYINLAYANA kadar açık kalır.
// Böylece ekran "kutu gibi" tazelenmez, yayın anında güncellenir; boşta ise
// tur başına LIVE_WAIT_MS beklediği için istek sayısı dakikada birkaç olur.
function startLive() {
  if (connMode === 'live') return;
  stopPoll();
  connMode = 'live';
  liveFails = 0;
  liveToken++;
  liveLoop(liveToken).catch(() => { /* döngü kendi hatasını işler */ });
}
function stopLive() {
  liveToken++;
  if (connMode === 'live') connMode = 'idle';
}
async function liveLoop(token) {
  while (token === liveToken) {
    let j = null;
    const t0 = Date.now();
    try {
      j = await get('/api/state?rev=' + wsRev + '&wait=' + LIVE_WAIT_MS, LIVE_ABORT_MS);
    } catch (e) {
      if (String(e.message) === '403') { lockOut(); return; }
      liveFails++;
      // Uzun yoklama tutmuyorsa (vekil tamponluyor, ağ kesik…) aralıklı
      // yoklamaya düşülür: güncellik bir miktar azalır ama ekran donmaz.
      if (liveFails >= LIVE_MAX_FAILS) { connMode = 'poll'; offline(); startPoll(true); return; }
      await new Promise((r) => setTimeout(r, 1200));
      continue;
    }
    liveFails = 0;
    online();
    applyState(j, true);
    const took = Date.now() - t0;
    if (took < LIVE_MIN_GAP_MS) await new Promise((r) => setTimeout(r, LIVE_MIN_GAP_MS - took));
  }
}

async function connect() {
  stopLive();
  if (es) { try { es.close(); } catch (e) {} es = null; }
  if (T) {
    const ok = await doAuth(T);
    if (!ok) { lockOut(); return; }
  } else {
    try {
      const probe = await apiFetch('/api/state');
      if (probe.status === 403) { lockOut(); return; }
      if (probe.ok) { applyState(await probe.json(), false); online(); }
    } catch (e) { offline(); }
  }
  try { es = new EventSource(BASE + 'api/events'); } catch (e) { es = null; startLive(); return; }
  es.onopen = () => { esFails = 0; stopPoll(); stopLive(); connMode = 'sse'; online(); };
  es.onmessage = (ev) => { try { applyState(JSON.parse(ev.data), true); } catch (e) {} };
  es.onerror = () => {
    esFails++;
    if (es && es.readyState === 2) {
      // Kalıcı hata: tarayıcı bu bağlantıyı bir daha denemez. Bu, kanalın
      // ÖLÜ olduğu anlamına gelmez — genel bağlantıda canlı akış zaten
      // taşınmaz (501). Duruma sorulur: yanıt geliyorsa kopma YOKTUR.
      apiFetch('/api/state').then((r) => {
        if (r.status === 403) { lockOut(); return; }
        if (r.ok) online(); else offline();
        startLive();
      }).catch(() => { offline(); startLive(); });
    }
    if (esFails >= 3) {
      if (es) { try { es.close(); } catch (e) {} es = null; }
      startLive();
    }
  };
}

// ── Besteci & Düğme Olayları ──
function autoGrow() { const ta = $('t'); ta.style.height = 'auto'; ta.style.height = Math.min(180, ta.scrollHeight) + 'px'; }
async function send() {
  const ta = $('t');
  const text = ta.value.trim();
  if (!text) { if (lastRunning) doCommand('stop'); return; }
  ta.value = '';
  autoGrow();
  updateComposer();
  pending = text;
  lsSet(LS_DRAFT, '');
  if (view === 'list') view = 'chat';
  redrawNow();
  try {
    const r = await post('/api/send', { text: text });
    if (!r) { ta.value = text; autoGrow(); updateComposer(); }
    else { pull(false).catch(() => {}); }
  } finally {
    pending = '';
    redrawNow();
  }
}

$('f').addEventListener('submit', (e) => { e.preventDefault(); send(); });
$('t').addEventListener('input', () => { lsSet(LS_DRAFT, $('t').value); autoGrow(); updateComposer(); });
$('t').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
$('menu').addEventListener('click', () => openMenuSheet());
if ($('btnTitle')) $('btnTitle').addEventListener('click', () => {
  const c = S && S.chatId ? (S.chats || []).find((x) => x.id === S.chatId) : null;
  if (c) openChatSheet(c);
});
if ($('brandBtn')) $('brandBtn').addEventListener('click', () => go('list'));
if ($('btnSettingsTop')) $('btnSettingsTop').addEventListener('click', () => openConfigSheet());
if ($('btnRefreshTop')) $('btnRefreshTop').addEventListener('click', () => { pull(false).catch(() => {}); toast('Yenilendi'); });
if ($('btnDrawer')) $('btnDrawer').addEventListener('click', () => go(view === 'files' ? 'chat' : 'files'));
if ($('btnTermTop')) $('btnTermTop').addEventListener('click', () => go(view === 'term' ? 'chat' : 'term'));
if ($('btnCompPlus')) $('btnCompPlus').addEventListener('click', () => openMenuSheet());
if ($('btnCompModel')) $('btnCompModel').addEventListener('click', () => openConfigSheet());
if ($('btnPerm')) $('btnPerm').addEventListener('click', () => openPermSheet());
if ($('btnEffort')) $('btnEffort').addEventListener('click', () => openPickSheet('Efor', effortPairs(), (S && S.config && S.config.effort) || '', (v) => doCommand('config', { effort: v })));
if ($('bStop')) $('bStop').addEventListener('click', () => doCommand('stop'));

if ($('ssChat')) $('ssChat').addEventListener('click', () => { mode = 'chat'; $('ssChat').classList.add('on'); $('ssCoder').classList.remove('on'); deepIds = null; render(); });
if ($('ssCoder')) $('ssCoder').addEventListener('click', () => { mode = 'agent'; $('ssCoder').classList.add('on'); $('ssChat').classList.remove('on'); deepIds = null; render(); });
if ($('btnNewChat')) $('btnNewChat').addEventListener('click', () => newChat(mode === 'agent' ? 'agent' : 'chat'));
if ($('searchInput')) $('searchInput').addEventListener('input', (e) => { q = e.target.value; deepIds = null; fillListItems($('listItems')); });
if ($('sideAccount')) $('sideAccount').addEventListener('click', () => openMenuSheet());

async function applyWake() {
  try {
    if (wantWake && !wakeLock && navigator.wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!wantWake && wakeLock) {
      const w = wakeLock; wakeLock = null; await w.release();
    }
  } catch (e) {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { applyWake(); pull(true).catch(() => {}); if (view === 'term') loadTerm(true); }
  else if (wakeLock) { const w = wakeLock; wakeLock = null; w.release().catch(() => {}); }
});

$('t').value = lsGet(LS_DRAFT);
autoGrow();
render();
updateComposer();
connect();
setInterval(() => { if (view === 'chat' && lastRunning) renderHeader(); }, 1000);
setInterval(() => { if (document.visibilityState === 'visible') applyWake(); }, 30000);
</script></body></html>`;
}

module.exports = { mobilePage, PHONE_MANIFEST, PHONE_ICON };
