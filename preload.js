// ÜRETİLDİ — elle düzenlemeyin. Kaynak: shared/remona-api.js
// Yenile: node tools/build-preload.mjs · Denetim: npm run check:sandboxwindow
// Kaynak özeti (sha256): 44a133641bb5b92344f8e86e0ff66938e2468a394bcb425825185622ad712979
// reMona — preload: renderer'a güvenli, küçük bir API yüzeyi açar.
//
// Ana pencere `sandbox: true` çalışır; sandbox'lı preload'da YEREL require
// YOKTUR (yalnız `electron` ve birkaç Node çekirdeği). Bu yüzden yüzey tablosu
// preload'a GÖMÜLÜR. Tablonun tek kaynağı yine shared/remona-api.js'tir:
// `node tools/build-preload.mjs` tabloyu oradan okuyup bu dosyayı üretir;
// kopyanın bayatlamasını `check:sandboxwindow` engeller.
//
// YÜZEY TANIMI BURADA DEĞİL: shared/remona-api.js. Aynı tablo LAN uzaktan
// denetim taşıyıcısını da üretir (providers/remote-ui.js), böylece web istemcisi
// masaüstü yüzeyinden ayrışamaz — "her şey aynı" sözü yöntem listesi düzeyinde
// yapısal olarak tutulur. Burada yalnız TAŞIYICI var:
//   invoke → ipcRenderer.invoke · send → ipcRenderer.send · olay → ipcRenderer.on
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// ── GÖMÜLÜ YÜZEY TABLOSU (shared/remona-api.js'ten üretildi) ──────────────
const API = {
  "methods": {
    "storeLoad": {
      "channel": "store:load",
      "mode": "invoke"
    },
    "storeSave": {
      "channel": "store:save",
      "mode": "invoke"
    },
    "storePath": {
      "channel": "store:path",
      "mode": "invoke"
    },
    "chatFork": {
      "channel": "chat:fork",
      "mode": "invoke"
    },
    "attachSave": {
      "channel": "attach:save",
      "mode": "invoke"
    },
    "attachRead": {
      "channel": "attach:read",
      "mode": "invoke"
    },
    "attachDelete": {
      "channel": "attach:delete",
      "mode": "invoke"
    },
    "searchInfo": {
      "channel": "search:info",
      "mode": "invoke"
    },
    "searchSet": {
      "channel": "search:set",
      "mode": "invoke",
      "localOnly": true
    },
    "imageGenInfo": {
      "channel": "imagegen:info",
      "mode": "invoke"
    },
    "imageGenSet": {
      "channel": "imagegen:set",
      "mode": "invoke",
      "localOnly": true
    },
    "imageGenTest": {
      "channel": "imagegen:test",
      "mode": "invoke"
    },
    "visionBridgeInfo": {
      "channel": "vision:info",
      "mode": "invoke"
    },
    "visionBridgeSet": {
      "channel": "vision:set",
      "mode": "invoke",
      "localOnly": true
    },
    "pickFolder": {
      "channel": "dialog:pickFolder",
      "mode": "invoke",
      "localOnly": true
    },
    "openExternal": {
      "channel": "shell:openExternal",
      "mode": "invoke",
      "localOnly": true
    },
    "openPath": {
      "channel": "shell:openPath",
      "mode": "invoke",
      "localOnly": true
    },
    "fileRead": {
      "channel": "file:read",
      "mode": "invoke",
      "localOnly": true
    },
    "appPaths": {
      "channel": "app:paths",
      "mode": "invoke"
    },
    "exportChat": {
      "channel": "chat:export",
      "mode": "invoke"
    },
    "exportPdf": {
      "channel": "artifact:exportPdf",
      "mode": "invoke"
    },
    "appVersion": {
      "channel": "app:version",
      "mode": "invoke"
    },
    "shellInfo": {
      "channel": "shell:info",
      "mode": "invoke"
    },
    "notify": {
      "channel": "app:notify",
      "mode": "invoke"
    },
    "clipboardReadText": {
      "channel": "clipboard:readText",
      "mode": "invoke",
      "localOnly": true
    },
    "updaterState": {
      "channel": "updater:state",
      "mode": "invoke",
      "localOnly": true
    },
    "updaterCheck": {
      "channel": "updater:check",
      "mode": "invoke",
      "localOnly": true
    },
    "updaterDownload": {
      "channel": "updater:download",
      "mode": "invoke",
      "localOnly": true
    },
    "updaterInstall": {
      "channel": "updater:install",
      "mode": "invoke",
      "localOnly": true
    },
    "updaterCancel": {
      "channel": "updater:cancel",
      "mode": "invoke",
      "localOnly": true
    },
    "updaterSkip": {
      "channel": "updater:skip",
      "mode": "invoke",
      "localOnly": true
    },
    "updaterAuto": {
      "channel": "updater:auto",
      "mode": "invoke",
      "localOnly": true
    },
    "agentSystem": {
      "channel": "agent:system",
      "mode": "invoke"
    },
    "agentCtxParts": {
      "channel": "agent:ctxParts",
      "mode": "invoke"
    },
    "permProfile": {
      "channel": "permprofile",
      "mode": "invoke",
      "localOnly": true
    },
    "gitBranch": {
      "channel": "git:branch",
      "mode": "invoke"
    },
    "gitStatus": {
      "channel": "git:status",
      "mode": "invoke"
    },
    "gitDiff": {
      "channel": "git:diff",
      "mode": "invoke"
    },
    "gitBranches": {
      "channel": "git:branches",
      "mode": "invoke"
    },
    "gitLog": {
      "channel": "git:log",
      "mode": "invoke"
    },
    "gitStage": {
      "channel": "git:stage",
      "mode": "invoke"
    },
    "gitUnstage": {
      "channel": "git:unstage",
      "mode": "invoke"
    },
    "gitCommit": {
      "channel": "git:commit",
      "mode": "invoke"
    },
    "gitSwitch": {
      "channel": "git:switch",
      "mode": "invoke"
    },
    "gitInit": {
      "channel": "git:init",
      "mode": "invoke"
    },
    "gitDiscard": {
      "channel": "git:discard",
      "mode": "invoke"
    },
    "gitStats": {
      "channel": "git:stats",
      "mode": "invoke"
    },
    "gitRemoteInfo": {
      "channel": "git:remoteInfo",
      "mode": "invoke"
    },
    "gitRemoteAdd": {
      "channel": "git:remoteAdd",
      "mode": "invoke"
    },
    "gitFetch": {
      "channel": "git:fetch",
      "mode": "invoke"
    },
    "gitPull": {
      "channel": "git:pull",
      "mode": "invoke"
    },
    "gitPush": {
      "channel": "git:push",
      "mode": "invoke"
    },
    "gitBranchDelete": {
      "channel": "git:branchDelete",
      "mode": "invoke"
    },
    "gitBranchRename": {
      "channel": "git:branchRename",
      "mode": "invoke"
    },
    "gitShow": {
      "channel": "git:show",
      "mode": "invoke"
    },
    "gitWorktreeList": {
      "channel": "git:worktreeList",
      "mode": "invoke"
    },
    "gitWorktreeCreate": {
      "channel": "git:worktreeCreate",
      "mode": "invoke"
    },
    "gitWorktreeRemove": {
      "channel": "git:worktreeRemove",
      "mode": "invoke"
    },
    "memoryRead": {
      "channel": "memory:read",
      "mode": "invoke"
    },
    "memoryWrite": {
      "channel": "memory:write",
      "mode": "invoke",
      "localOnly": true
    },
    "fsPreview": {
      "channel": "fs:preview",
      "mode": "invoke"
    },
    "fsIsDirectory": {
      "channel": "fs:is-directory",
      "mode": "invoke"
    },
    "browserSavePdf": {
      "channel": "browser:savePdf",
      "mode": "invoke"
    },
    "browserReveal": {
      "channel": "browser:reveal",
      "mode": "invoke"
    },
    "mcpList": {
      "channel": "mcp:list",
      "mode": "invoke"
    },
    "mcpSave": {
      "channel": "mcp:save",
      "mode": "invoke",
      "localOnly": true
    },
    "mcpRemove": {
      "channel": "mcp:remove",
      "mode": "invoke",
      "localOnly": true
    },
    "mcpConnect": {
      "channel": "mcp:connect",
      "mode": "invoke",
      "localOnly": true
    },
    "mcpDisconnect": {
      "channel": "mcp:disconnect",
      "mode": "invoke",
      "localOnly": true
    },
    "mcpApp": {
      "channel": "mcp:app",
      "mode": "invoke"
    },
    "pluginsList": {
      "channel": "plugins:list",
      "mode": "invoke",
      "localOnly": true
    },
    "pluginsDir": {
      "channel": "plugins:dir",
      "mode": "invoke",
      "localOnly": true
    },
    "pluginsCreateSample": {
      "channel": "plugins:createSample",
      "mode": "invoke",
      "localOnly": true
    },
    "marketBrowse": {
      "channel": "market:browse",
      "mode": "invoke",
      "localOnly": true
    },
    "marketSources": {
      "channel": "market:sources",
      "mode": "invoke",
      "localOnly": true
    },
    "marketInstall": {
      "channel": "market:install",
      "mode": "invoke",
      "localOnly": true
    },
    "marketUninstall": {
      "channel": "market:uninstall",
      "mode": "invoke",
      "localOnly": true
    },
    "marketEnabled": {
      "channel": "market:enabled",
      "mode": "invoke",
      "localOnly": true
    },
    "seedList": {
      "channel": "seed:list",
      "mode": "invoke"
    },
    "seedSetEnabled": {
      "channel": "seed:setEnabled",
      "mode": "invoke"
    },
    "skillsList": {
      "channel": "skills:list",
      "mode": "invoke"
    },
    "skillsRead": {
      "channel": "skills:read",
      "mode": "invoke"
    },
    "workspaceFiles": {
      "channel": "workspace:files",
      "mode": "invoke"
    },
    "treeList": {
      "channel": "tree:list",
      "mode": "invoke"
    },
    "teamState": {
      "channel": "team:state",
      "mode": "invoke"
    },
    "subagentsAdmin": {
      "channel": "subagents:admin",
      "mode": "invoke"
    },
    "providersList": {
      "channel": "providers:list",
      "mode": "invoke"
    },
    "providersCatalog": {
      "channel": "providers:catalog",
      "mode": "invoke",
      "localOnly": true
    },
    "providersCreate": {
      "channel": "providers:create",
      "mode": "invoke",
      "localOnly": true
    },
    "providersUpdate": {
      "channel": "providers:update",
      "mode": "invoke",
      "localOnly": true
    },
    "providersRemove": {
      "channel": "providers:remove",
      "mode": "invoke",
      "localOnly": true
    },
    "providersTest": {
      "channel": "providers:test",
      "mode": "invoke",
      "localOnly": true
    },
    "providersTestModel": {
      "channel": "providers:testModel",
      "mode": "invoke",
      "localOnly": true
    },
    "providersRefreshModels": {
      "channel": "providers:refreshModels",
      "mode": "invoke",
      "localOnly": true
    },
    "providersExport": {
      "channel": "providers:export",
      "mode": "invoke",
      "localOnly": true
    },
    "providersImport": {
      "channel": "providers:import",
      "mode": "invoke",
      "localOnly": true
    },
    "providersOAuthStart": {
      "channel": "providers:oauth:start",
      "mode": "invoke",
      "localOnly": true
    },
    "providersOAuthCancel": {
      "channel": "providers:oauth:cancel",
      "mode": "invoke",
      "localOnly": true
    },
    "providersOAuthStatus": {
      "channel": "providers:oauth:status",
      "mode": "invoke",
      "localOnly": true
    },
    "providersOAuthLogout": {
      "channel": "providers:oauth:logout",
      "mode": "invoke",
      "localOnly": true
    },
    "modelRulesGet": {
      "channel": "modelRules:get",
      "mode": "invoke"
    },
    "modelRulesSet": {
      "channel": "modelRules:set",
      "mode": "invoke"
    },
    "modelRulesReload": {
      "channel": "modelRules:reload",
      "mode": "invoke"
    },
    "appLogTail": {
      "channel": "providers:logTail",
      "mode": "invoke"
    },
    "bootState": {
      "channel": "boot:state",
      "mode": "invoke"
    },
    "bootSkip": {
      "channel": "boot:skip",
      "mode": "invoke"
    },
    "browserSaveShot": {
      "channel": "browser:saveShot",
      "mode": "invoke"
    },
    "browserPurge": {
      "channel": "browser:purge",
      "mode": "invoke"
    },
    "browserCall": {
      "channel": "browser:cmd",
      "mode": "invoke",
      "pack": "cmd"
    },
    "browserObserve": {
      "channel": "browser:observe",
      "mode": "invoke"
    },
    "elementTaskSave": {
      "channel": "elementTask:save",
      "mode": "invoke"
    },
    "browserMcpBridgeStatus": {
      "channel": "browser:mcpBridgeStatus",
      "mode": "invoke"
    },
    "browserMcpBridgeConnect": {
      "channel": "browser:mcpBridgeConnect",
      "mode": "invoke"
    },
    "browserMcpBridgeDisconnect": {
      "channel": "browser:mcpBridgeDisconnect",
      "mode": "invoke"
    },
    "browserCmdReply": {
      "channel": "browser:cmdReply",
      "mode": "send",
      "pack": "pair"
    },
    "computerState": {
      "channel": "computer:state",
      "mode": "invoke"
    },
    "computerSetEnabled": {
      "channel": "computer:setEnabled",
      "mode": "invoke",
      "pack": "bool"
    },
    "computerStatus": {
      "channel": "computer:status",
      "mode": "invoke"
    },
    "computerPanic": {
      "channel": "computer:panic",
      "mode": "invoke"
    },
    "computerPreview": {
      "channel": "computer:preview",
      "mode": "invoke"
    },
    "focusWindow": {
      "channel": "window:focus",
      "mode": "invoke"
    },
    "setChrome": {
      "channel": "chrome:set",
      "mode": "invoke"
    },
    "procList": {
      "channel": "procwatch:list",
      "mode": "invoke"
    },
    "procStart": {
      "channel": "procwatch:start",
      "mode": "invoke",
      "localOnly": true
    },
    "procStop": {
      "channel": "procwatch:stop",
      "mode": "invoke",
      "localOnly": true
    },
    "procTail": {
      "channel": "procwatch:tail",
      "mode": "invoke"
    },
    "procDescribe": {
      "channel": "procwatch:describe",
      "mode": "invoke"
    },
    "procRemove": {
      "channel": "procwatch:remove",
      "mode": "invoke",
      "localOnly": true
    },
    "procSetChats": {
      "channel": "procwatch:setChats",
      "mode": "invoke",
      "localOnly": true
    },
    "termOpen": {
      "channel": "term:open",
      "mode": "invoke",
      "localOnly": true
    },
    "termInput": {
      "channel": "term:input",
      "mode": "invoke",
      "localOnly": true
    },
    "termKill": {
      "channel": "term:kill",
      "mode": "invoke",
      "localOnly": true
    },
    "termClose": {
      "channel": "term:close",
      "mode": "invoke",
      "localOnly": true
    },
    "termRestart": {
      "channel": "term:restart",
      "mode": "invoke",
      "localOnly": true
    },
    "termList": {
      "channel": "term:list",
      "mode": "invoke",
      "localOnly": true
    },
    "termTail": {
      "channel": "term:tail",
      "mode": "invoke",
      "localOnly": true
    },
    "backgroundList": {
      "channel": "background:list",
      "mode": "invoke"
    },
    "backgroundRead": {
      "channel": "background:read",
      "mode": "invoke"
    },
    "backgroundKill": {
      "channel": "background:kill",
      "mode": "invoke",
      "localOnly": true
    },
    "collabState": {
      "channel": "collab:state",
      "mode": "invoke"
    },
    "collabLeave": {
      "channel": "collab:leave",
      "mode": "invoke"
    },
    "remoteStatus": {
      "channel": "remote:status",
      "mode": "invoke",
      "localOnly": true
    },
    "remoteStart": {
      "channel": "remote:start",
      "mode": "invoke",
      "localOnly": true
    },
    "remoteStop": {
      "channel": "remote:stop",
      "mode": "invoke",
      "localOnly": true
    },
    "remoteRefresh": {
      "channel": "remote:refresh",
      "mode": "invoke",
      "localOnly": true
    },
    "remotePublish": {
      "channel": "remote:publish",
      "mode": "send",
      "localOnly": true
    },
    "remoteAck": {
      "channel": "remote:ack",
      "mode": "send",
      "localOnly": true
    },
    "remoteQueryResult": {
      "channel": "remote:queryResult",
      "mode": "send",
      "localOnly": true
    },
    "relayStatus": {
      "channel": "relay:status",
      "mode": "invoke",
      "localOnly": true
    },
    "relayConfigure": {
      "channel": "relay:configure",
      "mode": "invoke",
      "localOnly": true
    },
    "setUiLanguage": {
      "channel": "ui:setLanguage",
      "mode": "invoke"
    },
    "uiLanguage": {
      "channel": "ui:language",
      "mode": "invoke"
    },
    "videoInfo": {
      "channel": "video:info",
      "mode": "invoke"
    },
    "videoProjects": {
      "channel": "video:projects",
      "mode": "invoke"
    },
    "videoProjectRead": {
      "channel": "video:projectRead",
      "mode": "invoke"
    },
    "videoJobs": {
      "channel": "video:jobs",
      "mode": "invoke"
    },
    "videoProjectSave": {
      "channel": "video:projectSave",
      "mode": "invoke",
      "localOnly": true
    },
    "videoProjectDelete": {
      "channel": "video:projectDelete",
      "mode": "invoke",
      "localOnly": true
    },
    "videoValidate": {
      "channel": "video:validate",
      "mode": "invoke",
      "localOnly": true
    },
    "videoPanel": {
      "channel": "video:panel",
      "mode": "invoke",
      "localOnly": true
    },
    "videoRender": {
      "channel": "video:render",
      "mode": "invoke",
      "localOnly": true
    },
    "videoStills": {
      "channel": "video:stills",
      "mode": "invoke",
      "localOnly": true
    },
    "videoCancel": {
      "channel": "video:cancel",
      "mode": "invoke",
      "localOnly": true
    },
    "videoReveal": {
      "channel": "video:reveal",
      "mode": "invoke",
      "localOnly": true
    }
  },
  "events": {
    "onUpdaterState": {
      "channel": "updater:state"
    },
    "onMcpEvent": {
      "channel": "mcp:event"
    },
    "onProvidersRefresh": {
      "channel": "providers:refresh"
    },
    "onProvidersOAuthEvent": {
      "channel": "providers:oauthEvent"
    },
    "onAppLog": {
      "channel": "app:log"
    },
    "onBootUpdate": {
      "channel": "boot:update"
    },
    "onBrowserCmd": {
      "channel": "browser:cmd"
    },
    "onBrowserShortcut": {
      "channel": "browserctl:shortcut",
      "cast": "string"
    },
    "onBrowserOpenUrl": {
      "channel": "browserctl:open-url"
    },
    "onBrowserDownload": {
      "channel": "browserctl:download"
    },
    "onProcEvent": {
      "channel": "procwatch:event"
    },
    "onTermData": {
      "channel": "term:data"
    },
    "onTermExit": {
      "channel": "term:exit"
    },
    "onBackgroundDone": {
      "channel": "background:done"
    },
    "onNotifyClick": {
      "channel": "app:notifyClick"
    },
    "onRemoteCommand": {
      "channel": "remote:command"
    },
    "onRemoteQuery": {
      "channel": "remote:query"
    },
    "onComputerActivity": {
      "channel": "computer:activity"
    },
    "onComputerState": {
      "channel": "computer:state"
    },
    "onVideoProgress": {
      "channel": "video:progress"
    },
    "onVideoDone": {
      "channel": "video:done"
    },
    "onVideoError": {
      "channel": "video:error"
    },
    "onVideoCancelled": {
      "channel": "video:cancelled"
    },
    "onVideoLog": {
      "channel": "video:log"
    }
  }
};
const { methods, events } = API;
const packArgs = function packArgs(spec, args) {
  // Dizi benzeri her değer kabul edilir: tarayıcı köprüsü argümanları
  // `arguments` nesnesiyle geçirir (dizi DEĞİL). Yalnız `Array.isArray`
  // kontrolü, argümanların sessizce düşmesine yol açıyordu.
  const a = (args && typeof args.length === 'number') ? Array.prototype.slice.call(args) : [];
  if (spec && spec.pack === 'pair') return [{ id: a[0], res: a[1] }];
  if (spec && spec.pack === 'cmd') return [String(a[0] || ''), a[1] || {}];
  if (spec && spec.pack === 'bool') return [a[0] === true];
  return a;
};

// Platform rozeti → <html data-os="...">. Renderer CSS'i buna göre dallanır
// (renderer/mac.css: macOS'ta sol üstteki üç renkli pencere düğmesinin altına
// girmemesi için başlık çubuğu sola ötelenir). Değer ana süreçten
// `--remona-os=<platform>` argümanıyla gelir: SENKRON, ağ/IPC turu yok.
// Geç uygulanması görünmez — açılış perdesi (`.boot`, opak ve tam ekran) sayfa
// hazır olana dek arayüzün tamamını örter.
const OS_FLAG = '--remona-os=';
const osArg = process.argv.find((a) => a.startsWith(OS_FLAG));
const osName = (osArg ? osArg.slice(OS_FLAG.length) : process.platform) || process.platform;

function markOs() {
  try {
    if (document.documentElement) document.documentElement.setAttribute('data-os', osName);
  } catch { /* stil yalnız görsel; yoklaması başarısızsa sayfa yine çalışır */ }
}
if (document.documentElement) markOs();
else document.addEventListener('DOMContentLoaded', markOs, { once: true });

// Arayüz dili ipucu — YALNIZ AÇIK İSTEK İÇİN.
// Dil tercihi normalde renderer'da (localStorage) ve ana süreçte
// (userData/ui-language.json) durur; burada okunan değer yalnız bir ipucudur:
//   • REMONA_UI_LANG=tr   → arayüz denetimleri kaynak dili (Türkçe) sabitler,
//   • --remona-lang=de    → uygulama belirli bir dille açılır.
// Değişken/argüman yoksa hiçbir şey açılmaz: üretim yüzeyi değişmez.
const LANG_FLAG = '--remona-lang=';
const langArg = process.argv.find((a) => a.startsWith(LANG_FLAG));
const langHint = String(
  (langArg ? langArg.slice(LANG_FLAG.length) : '') || process.env.REMONA_UI_LANG || '',
).trim();
if (langHint) contextBridge.exposeInMainWorld('__remonaLangHint', langHint);


// Denetim kancası: gerçek uygulamayı izole userData ile koşan testler
// (tools/*-check.mjs) native klasör seçiciyi açamaz. `window.remona` contextBridge
// tarafından DONDURULDUĞU için picker'ı doğrudan ezmek sessizce başarısız olur;
// bu yüzden o dağıtım yolu değiştirilmeden, yalnız REMONA_TEST_PICK_DIRS
// tanımlıysa renderer'a ayrı bir kanca açılır. Kanca listeden sırayla yol
// döndürür, liste bitince null verir (kullanıcının iptali gibi).
// Ortam değişkeni yoksa remonaTest hiç açılmaz — üretim yüzeyi değişmez.
// Not: sandbox'lı preload'da `process.env` KISITLI bir kopyadır; bu kanca
// yalnız test koşucusunun açıkça verdiği değişkenle devreye girer.
if (process.env.REMONA_TEST_PICK_DIRS) {
  const dirs = String(process.env.REMONA_TEST_PICK_DIRS).split('|').filter(Boolean);
  let n = 0;
  contextBridge.exposeInMainWorld('remonaTest', {
    pickFolder: () => (n < dirs.length ? Promise.resolve(dirs[n++]) : Promise.resolve(null)),
  });
}

const surface = {};

for (const [name, spec] of Object.entries(methods)) {
  surface[name] = spec.mode === 'send'
    ? (...args) => ipcRenderer.send(spec.channel, ...packArgs(spec, args))
    : (...args) => ipcRenderer.invoke(spec.channel, ...args);
}

for (const [name, spec] of Object.entries(events)) {
  surface[name] = (cb) => ipcRenderer.on(spec.channel, (_e, payload) => {
    cb(spec.cast === 'string' ? String(payload) : payload);
  });
}

contextBridge.exposeInMainWorld('remona', surface);
