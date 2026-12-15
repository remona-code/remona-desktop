// reMona — `window.remona` yüzeyinin TEK kaynağı.
//
// Neden burada: aynı API artık İKİ taşıyıcıdan sunulur —
//   • Electron preload'u (`ipcRenderer`, masaüstü penceresi),
//   • LAN uzaktan denetim köprüsü (fetch + SSE, tarayıcı; providers/remote.js).
// Yüzey iki yerde elle yazılsaydı zamanla ayrışır ve web istemcisi masaüstünün
// bir eksiği hâline gelirdi ("her şey aynı olacak" sözü tam da bu yüzden
// tutmuyordu). Yöntem adı, kanal adı ve argüman sırası burada BİR KEZ yazılır;
// iki taşıyıcı da bu tablodan üretilir.
//
//   methods: ad → { channel, mode, pack? }   mode: 'invoke' (istek/yanıt)
//                                                  'send'   (tek yön, yanıt yok)
//   events:  ad → { channel, cast? }          ikinci argüman callback'tir
//
// `pack` — taşıyıcıdan ÖNCE argüman dönüşümü (eski preload'daki elle yazılmış
// hâllerin aynısı; kaybolmasınlar diye burada adlandırıldı):
//   'pair' → [{ id, res }]        (browserCmdReply)
//   'cmd'  → [String(cmd), {…}]   (browserCall)
//   'bool' → [value === true]     (computerSetEnabled)
// `cast: 'string'` — olay yükü metne çevrilir.
// Bunlar FONKSİYON DEĞİL, dizge işaretlerdir: tablo JSON'a serileştirilebilir
// kalmalıdır (tarayıcıdaki köprü istemcisi bu tablodan üretilir).
// `cast: 'string'` — olay yükü metne çevrilir.
// Bunlar FONKSİYON DEĞİL, dizge işaretlerdir: tablo JSON'a serileştirilebilir
// kalmalıdır (tarayıcıdaki köprü istemcisi bu tablodan üretilir).
'use strict';

const methods = {
  // ── yerel depo (sohbetler + yapılandırma) ──
  storeLoad: { channel: 'store:load', mode: 'invoke' },
  storeSave: { channel: 'store:save', mode: 'invoke' },
  storePath: { channel: 'store:path', mode: 'invoke' },
  // Sohbet dallandırma (Codex `thread/fork` eşi): SAF karar ana süreçte
  // verilir (providers/fork.js), kaydı yazmak renderer'ın işidir.
  chatFork: { channel: 'chat:fork', mode: 'invoke' },

  // ── sohbete eklenen görseller (dosya olarak saklanır) ──
  attachSave: { channel: 'attach:save', mode: 'invoke' },
  attachRead: { channel: 'attach:read', mode: 'invoke' },
  attachDelete: { channel: 'attach:delete', mode: 'invoke' },

  // ── web araması + görsel üretimi (yalnız varlık bilgisi döner) ──
  searchInfo: { channel: 'search:info', mode: 'invoke' },
  searchSet: { channel: 'search:set', mode: 'invoke', localOnly: true },
  imageGenInfo: { channel: 'imagegen:info', mode: 'invoke' },
  imageGenSet: { channel: 'imagegen:set', mode: 'invoke', localOnly: true },
  imageGenTest: { channel: 'imagegen:test', mode: 'invoke' },
  // D2 — görüntü köprüsü ayarı (varsayılan kapalı).
  visionBridgeInfo: { channel: 'vision:info', mode: 'invoke' },
  visionBridgeSet: { channel: 'vision:set', mode: 'invoke', localOnly: true },

  // ── kabuk yardımcıları ──
  pickFolder: { channel: 'dialog:pickFolder', mode: 'invoke', localOnly: true },
  openExternal: { channel: 'shell:openExternal', mode: 'invoke', localOnly: true },
  openPath: { channel: 'shell:openPath', mode: 'invoke', localOnly: true },
  fileRead: { channel: 'file:read', mode: 'invoke', localOnly: true },
  appPaths: { channel: 'app:paths', mode: 'invoke' },
  exportChat: { channel: 'chat:export', mode: 'invoke' },
  exportPdf: { channel: 'artifact:exportPdf', mode: 'invoke' },
  appVersion: { channel: 'app:version', mode: 'invoke' },
  shellInfo: { channel: 'shell:info', mode: 'invoke' },
  notify: { channel: 'app:notify', mode: 'invoke' },

  // ── pano (sağ tık menüsü "Yapıştır") ──
  //
  // Renderer'da pano OKUMAK imkânsız: uygulama `clipboard-read` iznini vermiyor
  // (bkz. main.js ALLOWED_PERMISSIONS) ve `document.execCommand('paste')`
  // Chromium tarafından reddediliyor. Bu yüzden okuma ana süreçte yapılır.
  //
  // `localOnly: true` — bu yöntem LAN uzaktan denetim köprüsüne GÖMÜLMEZ
  // (providers/remote-ui.js `localOnly`'lı satırları atar). Aksi hâlde eşleşmiş
  // bir telefon masaüstünün panosunu okuyabilirdi; pano sır (parola) taşır.
  clipboardReadText: { channel: 'clipboard:readText', mode: 'invoke', localOnly: true },

  // ── uygulama güncellemesi (yalnız yerel masaüstü — uzaktan istemciden tetiklenmez) ──
  updaterState: { channel: 'updater:state', mode: 'invoke', localOnly: true },
  updaterCheck: { channel: 'updater:check', mode: 'invoke', localOnly: true },
  updaterDownload: { channel: 'updater:download', mode: 'invoke', localOnly: true },
  updaterInstall: { channel: 'updater:install', mode: 'invoke', localOnly: true },
  updaterCancel: { channel: 'updater:cancel', mode: 'invoke', localOnly: true },
  updaterSkip: { channel: 'updater:skip', mode: 'invoke', localOnly: true },
  updaterAuto: { channel: 'updater:auto', mode: 'invoke', localOnly: true },

  // ── coder koşusunun sistem istemi + bağlam pencereleri ──
  agentSystem: { channel: 'agent:system', mode: 'invoke' },
  agentCtxParts: { channel: 'agent:ctxParts', mode: 'invoke' },

  // ── adlandırılmış izin profilleri (B04) ──
  // TEK kanal + `action` ('state' | 'set' | 'decide' | 'clamp'): yüzey sayısı
  // tavanını (164) aşmamak için alt ajan yönetimindeki desenin aynısı.
  // YerelOnly: profil değiştirmek ve karar sormak uzak köprüye açılmaz.
  permProfile: { channel: 'permprofile', mode: 'invoke', localOnly: true },

  // ── git (okuma + kullanıcı eylemleri) ──
  gitBranch: { channel: 'git:branch', mode: 'invoke' },
  gitStatus: { channel: 'git:status', mode: 'invoke' },
  gitDiff: { channel: 'git:diff', mode: 'invoke' },
  gitBranches: { channel: 'git:branches', mode: 'invoke' },
  gitLog: { channel: 'git:log', mode: 'invoke' },
  gitStage: { channel: 'git:stage', mode: 'invoke' },
  gitUnstage: { channel: 'git:unstage', mode: 'invoke' },
  gitCommit: { channel: 'git:commit', mode: 'invoke' },
  gitSwitch: { channel: 'git:switch', mode: 'invoke' },
  gitInit: { channel: 'git:init', mode: 'invoke' },
  gitDiscard: { channel: 'git:discard', mode: 'invoke' },
  gitStats: { channel: 'git:stats', mode: 'invoke' },
  gitRemoteInfo: { channel: 'git:remoteInfo', mode: 'invoke' },
  gitRemoteAdd: { channel: 'git:remoteAdd', mode: 'invoke' },
  gitFetch: { channel: 'git:fetch', mode: 'invoke' },
  gitPull: { channel: 'git:pull', mode: 'invoke' },
  gitPush: { channel: 'git:push', mode: 'invoke' },
  gitBranchDelete: { channel: 'git:branchDelete', mode: 'invoke' },
  gitBranchRename: { channel: 'git:branchRename', mode: 'invoke' },
  gitShow: { channel: 'git:show', mode: 'invoke' },
  gitWorktreeList: { channel: 'git:worktreeList', mode: 'invoke' },
  gitWorktreeCreate: { channel: 'git:worktreeCreate', mode: 'invoke' },
  gitWorktreeRemove: { channel: 'git:worktreeRemove', mode: 'invoke' },

  // ── yerel dosya katmanı (bellek paneli, dosya önizlemesi) ──
  memoryRead: { channel: 'memory:read', mode: 'invoke' },
  memoryWrite: { channel: 'memory:write', mode: 'invoke', localOnly: true },
  fsPreview: { channel: 'fs:preview', mode: 'invoke' },
  // Çalışma alanı klasörü var mı? (sohbet listesindeki "klasör bulunamadı"
  // rozeti bu yanıta bakar.) Kanallar main.js'te vardı ama tabloda YOKTU:
  // preload köprüyü üretmediği için rozet hiç çizilmiyordu — sessiz arıza.
  fsIsDirectory: { channel: 'fs:is-directory', mode: 'invoke' },

  // ── tarayıcı paneli: PDF kaydet + klasörde göster ──
  // Kanallar main.js'te vardı, tabloda yoktu → renderer'ın `typeof … ===
  // 'function'` koruması sessizce düşüyordu: "PDF indir" ve "klasörde göster"
  // hiçbir şey yapmıyordu (ölçüldü, check:sandboxwindow köprü kapsamı iddiası).
  browserSavePdf: { channel: 'browser:savePdf', mode: 'invoke' },
  browserReveal: { channel: 'browser:reveal', mode: 'invoke' },

  // ── MCP sunucuları ──
  mcpList: { channel: 'mcp:list', mode: 'invoke' },
  mcpSave: { channel: 'mcp:save', mode: 'invoke', localOnly: true },
  mcpRemove: { channel: 'mcp:remove', mode: 'invoke', localOnly: true },
  mcpConnect: { channel: 'mcp:connect', mode: 'invoke', localOnly: true },
  mcpDisconnect: { channel: 'mcp:disconnect', mode: 'invoke', localOnly: true },
  // MCP Apps yüzeyi: `ui://` kaynağını sandbox'lı yüzeye çevirir (HTML +
  // politika + sandbox niteliği ANA SÜREÇTE üretilir).
  mcpApp: { channel: 'mcp:app', mode: 'invoke' },

  // ── eklentiler (çalışma alanı .remona/plugins/*.js — providers/plugins.js) ──
  pluginsList: { channel: 'plugins:list', mode: 'invoke', localOnly: true },
  pluginsDir: { channel: 'plugins:dir', mode: 'invoke', localOnly: true },
  pluginsCreateSample: { channel: 'plugins:createSample', mode: 'invoke', localOnly: true },

  // ── eklenti pazarı (providers/market.js — yerel kurulum) ──
  marketBrowse: { channel: 'market:browse', mode: 'invoke', localOnly: true },
  marketSources: { channel: 'market:sources', mode: 'invoke', localOnly: true },
  marketInstall: { channel: 'market:install', mode: 'invoke', localOnly: true },
  marketUninstall: { channel: 'market:uninstall', mode: 'invoke', localOnly: true },
  marketEnabled: { channel: 'market:enabled', mode: 'invoke', localOnly: true },

  // ── kurulumla gelen eklentiler (paketlenmiş seed/ — providers/seedpack.js) ──
  seedList: { channel: 'seed:list', mode: 'invoke' },
  seedSetEnabled: { channel: 'seed:setEnabled', mode: 'invoke' },

  // ── beceri kitaplığı (SKILL.md paketleri — providers/skills.js; salt-okunur) ──
  skillsList: { channel: 'skills:list', mode: 'invoke' },
  skillsRead: { channel: 'skills:read', mode: 'invoke' },

  // ── ekleme paletinin dosya kaynağı (providers/workspace-files.js; bütçeli, ──
  // salt-okunur dizin taraması). app.js callCapApi(workspaceFiles) çağırıyordu
  // ama yüzeyde yoktu: paletin DOSYALAR bölümü sessizce boş kalıyordu.
  workspaceFiles: { channel: 'workspace:files', mode: 'invoke' },

  // ── çalışma tezgâhı dosya ağacı (providers/workspace-tree.js; salt-okur) ──
  // Ağaç TEK dizini listeler (tembel açılım): yol güvenliği, derinlik/sayı
  // tavanları ve git renk etiketi ANA SÜREÇTE uygulanır; renderer yalnız çizer.
  treeList: { channel: 'tree:list', mode: 'invoke' },

  // ── çalışma tezgâhı görev panosu (providers/team-board.js; salt-okur) ──
  // "Çalışma → Görevler": aktif + bitmiş görevler, write-scope çakışma
  // uyarıları ve tavanlar. YAZMA yoktur — görev değişiklikleri model
  // araçlarının (team_task_*) yetkisindedir; panel yalnız okur.
  teamState: { channel: 'team:state', mode: 'invoke' },

  // ── alt ajan yönetimi (providers/subagent-admin.js) ──
  // Tek yöntem + `action` (list/create/update/remove/setEnabled/setModel):
  // preload yüzeyi tavanı aşılmaz, geçerli eylemler ana süreçte doğrulanır.
  subagentsAdmin: { channel: 'subagents:admin', mode: 'invoke' },

  // ── sağlayıcılar (anahtar ve yapılandırma yalnız yerel masaüstünde yönetilir) ──
  providersList: { channel: 'providers:list', mode: 'invoke' },
  providersCatalog: { channel: 'providers:catalog', mode: 'invoke', localOnly: true },
  providersCreate: { channel: 'providers:create', mode: 'invoke', localOnly: true },
  providersUpdate: { channel: 'providers:update', mode: 'invoke', localOnly: true },
  providersRemove: { channel: 'providers:remove', mode: 'invoke', localOnly: true },
  providersTest: { channel: 'providers:test', mode: 'invoke', localOnly: true },
  providersTestModel: { channel: 'providers:testModel', mode: 'invoke', localOnly: true },
  providersRefreshModels: { channel: 'providers:refreshModels', mode: 'invoke', localOnly: true },
  providersExport: { channel: 'providers:export', mode: 'invoke', localOnly: true },
  providersImport: { channel: 'providers:import', mode: 'invoke', localOnly: true },
  providersOAuthStart: { channel: 'providers:oauth:start', mode: 'invoke', localOnly: true },
  providersOAuthCancel: { channel: 'providers:oauth:cancel', mode: 'invoke', localOnly: true },
  providersOAuthStatus: { channel: 'providers:oauth:status', mode: 'invoke', localOnly: true },
  providersOAuthLogout: { channel: 'providers:oauth:logout', mode: 'invoke', localOnly: true },

  // ── model kuralları — KULLANICI katmanı (~/.remona/model-rules.json) ──
  // ZCode'un `manual-provider-model` kuralının karşılığı: arayüzde yazılan
  // değerler ve elle yazılmış kurallar aynı dosyada yaşar, ana süreçte motora
  // kurulur. get: dosya + katman durumu · set: yaz + tazele · reload: store'dan
  // türetileni yeniden hesapla (sağlayıcı değişiminden sonra).
  modelRulesGet: { channel: 'modelRules:get', mode: 'invoke' },
  modelRulesSet: { channel: 'modelRules:set', mode: 'invoke' },
  modelRulesReload: { channel: 'modelRules:reload', mode: 'invoke' },

  // ── uygulama günlüğü + açılış dizisi ──
  appLogTail: { channel: 'providers:logTail', mode: 'invoke' },
  bootState: { channel: 'boot:state', mode: 'invoke' },
  bootSkip: { channel: 'boot:skip', mode: 'invoke' },

  // ── gömülü tarayıcı paneli ──
  browserSaveShot: { channel: 'browser:saveShot', mode: 'invoke' },
browserSavePdf: { channel: 'browser:savePdf', mode: 'invoke' },
browserReveal: { channel: 'browser:reveal', mode: 'invoke' },
  browserPurge: { channel: 'browser:purge', mode: 'invoke' },
  browserCall: { channel: 'browser:cmd', mode: 'invoke', pack: 'cmd' },
  browserObserve: { channel: 'browser:observe', mode: 'invoke' },
  // D14 — panelden seçilen öğeyi görev kaydına çevirir (ana süreç doğrular).
  elementTaskSave: { channel: 'elementTask:save', mode: 'invoke' },
  browserMcpBridgeStatus: { channel: 'browser:mcpBridgeStatus', mode: 'invoke' },
  browserMcpBridgeConnect: { channel: 'browser:mcpBridgeConnect', mode: 'invoke' },
  browserMcpBridgeDisconnect: { channel: 'browser:mcpBridgeDisconnect', mode: 'invoke' },
  browserCmdReply: { channel: 'browser:cmdReply', mode: 'send', pack: 'pair' },

  // ── bilgisayar kullanımı + pencere kromu ──
  computerState: { channel: 'computer:state', mode: 'invoke' },
  computerSetEnabled: { channel: 'computer:setEnabled', mode: 'invoke', pack: 'bool' },
  computerStatus: { channel: 'computer:status', mode: 'invoke' },
  // Kullanıcı denetimi anında geri alır (yardımcı ölür, koşu reddedilir).
  computerPanic: { channel: 'computer:panic', mode: 'invoke' },
  computerPreview: { channel: 'computer:preview', mode: 'invoke' },
  focusWindow: { channel: 'window:focus', mode: 'invoke' },
  setChrome: { channel: 'chrome:set', mode: 'invoke' },

  // ── terminal süreç takibi ──
  procList: { channel: 'procwatch:list', mode: 'invoke' },
  procStart: { channel: 'procwatch:start', mode: 'invoke', localOnly: true },
  procStop: { channel: 'procwatch:stop', mode: 'invoke', localOnly: true },
  procTail: { channel: 'procwatch:tail', mode: 'invoke' },
  procDescribe: { channel: 'procwatch:describe', mode: 'invoke' },
  procRemove: { channel: 'procwatch:remove', mode: 'invoke', localOnly: true },
  procSetChats: { channel: 'procwatch:setChats', mode: 'invoke', localOnly: true },

  // ── tümleşik terminal (yalnız yerel masaüstü — uzaktan RCE engeli) ──
  termOpen: { channel: 'term:open', mode: 'invoke', localOnly: true },
  termInput: { channel: 'term:input', mode: 'invoke', localOnly: true },
  termKill: { channel: 'term:kill', mode: 'invoke', localOnly: true },
  termClose: { channel: 'term:close', mode: 'invoke', localOnly: true },
  termRestart: { channel: 'term:restart', mode: 'invoke', localOnly: true },
  termList: { channel: 'term:list', mode: 'invoke', localOnly: true },
  termTail: { channel: 'term:tail', mode: 'invoke', localOnly: true },

  // ── arka plan komutları (süreç koşudan bağımsız yaşar) ──
  backgroundList: { channel: 'background:list', mode: 'invoke' },
  backgroundRead: { channel: 'background:read', mode: 'invoke' },
  backgroundKill: { channel: 'background:kill', mode: 'invoke', localOnly: true },

  // ── ajanlar arası koordinasyon defteri ──
  collabState: { channel: 'collab:state', mode: 'invoke' },
  collabLeave: { channel: 'collab:leave', mode: 'invoke' },

  // ── uzaktan denetim sunucusu + genel bağlantı (yalnız yerel masaüstü) ──
  remoteStatus: { channel: 'remote:status', mode: 'invoke', localOnly: true },
  remoteStart: { channel: 'remote:start', mode: 'invoke', localOnly: true },
  remoteStop: { channel: 'remote:stop', mode: 'invoke', localOnly: true },
  remoteRefresh: { channel: 'remote:refresh', mode: 'invoke', localOnly: true },
  remotePublish: { channel: 'remote:publish', mode: 'send', localOnly: true },
  remoteAck: { channel: 'remote:ack', mode: 'send', localOnly: true },
  remoteQueryResult: { channel: 'remote:queryResult', mode: 'send', localOnly: true },
  relayStatus: { channel: 'relay:status', mode: 'invoke', localOnly: true },
  relayConfigure: { channel: 'relay:configure', mode: 'invoke', localOnly: true },

  // ── arayüz dili (i18n) ──
  // Renderer dili kendi DOM'unda anında uygular; bu çağrı native yüzeyi
  // (macOS menü etiketleri) aynı dile getirir ve seçimi userData'ya yazar.
  setUiLanguage: { channel: 'ui:setLanguage', mode: 'invoke' },
  uiLanguage: { channel: 'ui:language', mode: 'invoke' },

  // ── video yüzeyi (Remotion — providers/video/service.js) ──
  // Okuma yöntemleri herkese açık; YAZMA yapanlar `localOnly`. Sebep: render
  // makinenin CPU'sunu dakikalarca meşgul eder ve çıktı o makinenin diskine
  // yazılır. LAN'dan bağlı bir tarayıcı bunu uzaktaki makinede başlatabilseydi
  // kullanıcı ne olduğunu anlamadan makinesi yavaşlardı (check:videsec de
  // bunu doğrular). Panel URL'i de yalnız 127.0.0.1'dir — uzaktan açılamaz.
  videoInfo: { channel: 'video:info', mode: 'invoke' },
  videoProjects: { channel: 'video:projects', mode: 'invoke' },
  videoProjectRead: { channel: 'video:projectRead', mode: 'invoke' },
  videoJobs: { channel: 'video:jobs', mode: 'invoke' },
  videoProjectSave: { channel: 'video:projectSave', mode: 'invoke', localOnly: true },
  videoProjectDelete: { channel: 'video:projectDelete', mode: 'invoke', localOnly: true },
  videoValidate: { channel: 'video:validate', mode: 'invoke', localOnly: true },
  videoPanel: { channel: 'video:panel', mode: 'invoke', localOnly: true },
  videoRender: { channel: 'video:render', mode: 'invoke', localOnly: true },
  videoStills: { channel: 'video:stills', mode: 'invoke', localOnly: true },
  videoCancel: { channel: 'video:cancel', mode: 'invoke', localOnly: true },
  videoReveal: { channel: 'video:reveal', mode: 'invoke', localOnly: true },
};

const events = {
  onUpdaterState: { channel: 'updater:state' },
  onMcpEvent: { channel: 'mcp:event' },
  onProvidersRefresh: { channel: 'providers:refresh' },
  onProvidersOAuthEvent: { channel: 'providers:oauthEvent' },
  onAppLog: { channel: 'app:log' },
  onBootUpdate: { channel: 'boot:update' },
  onBrowserCmd: { channel: 'browser:cmd' },
  onBrowserShortcut: { channel: 'browserctl:shortcut', cast: 'string' },
  onBrowserOpenUrl: { channel: 'browserctl:open-url' },
  onBrowserDownload: { channel: 'browserctl:download' },
  onProcEvent: { channel: 'procwatch:event' },
  onTermData: { channel: 'term:data' },
  onTermExit: { channel: 'term:exit' },
  onBackgroundDone: { channel: 'background:done' },
  // Bildirime tıklandı: yük `{ chatId, screen, target }`. Masaüstü bildirimi
  // kullanıcıyı İŞARET ETTİĞİ sohbete götürür; bu olay o gezinmenin taşıyıcısıdır
  // (tıklama ana süreçte olur, sohbetler renderer'da yaşar).
  onNotifyClick: { channel: 'app:notifyClick' },
  onRemoteCommand: { channel: 'remote:command' },
  onRemoteQuery: { channel: 'remote:query' },
  // Masaüstü denetimi görünürlüğü: ajanın her eylemi ve ayar durumu.
  onComputerActivity: { channel: 'computer:activity' },
  onComputerState: { channel: 'computer:state' },
  // Video render akışı: ilerleme/kare/bitti/hata. `progress` her karede değil,
  // servisin bildirdiği aralıklarla gelir (ana süreç boğulmasın diye).
  onVideoProgress: { channel: 'video:progress' },
  onVideoDone: { channel: 'video:done' },
  onVideoError: { channel: 'video:error' },
  onVideoCancelled: { channel: 'video:cancelled' },
  onVideoLog: { channel: 'video:log' },
};

// packArgs — `pack` işaretli yöntemlerin argümanlarını kanalın beklediği
// biçime çevirir; işaretsizler argümanlarını olduğu gibi geçirir.
function packArgs(spec, args) {
  // Dizi benzeri her değer kabul edilir: tarayıcı köprüsü argümanları
  // `arguments` nesnesiyle geçirir (dizi DEĞİL). Yalnız `Array.isArray`
  // kontrolü, argümanların sessizce düşmesine yol açıyordu.
  const a = (args && typeof args.length === 'number') ? Array.prototype.slice.call(args) : [];
  if (spec && spec.pack === 'pair') return [{ id: a[0], res: a[1] }];
  if (spec && spec.pack === 'cmd') return [String(a[0] || ''), a[1] || {}];
  if (spec && spec.pack === 'bool') return [a[0] === true];
  return a;
}

// fanoutEvents — uzak arayüzlere YANSITILAN olay kanalları.
//
// Dışarıda kalanlar masaüstü penceresinin YEREL işlerini yürütür:
//   • browser:cmd / browserctl:*  → isteği masaüstündeki <webview> paneli
//     yanıtlar; web istemcisi buna cevap veremez (verseydi masaüstünün panel
//     komutu yanlış istemciye düşerdi),
//   • remote:command / remote:query → kompakt telefon yolunun komut/okuma
//     kanalı; yanıtı masaüstü renderer'ı verir (tek yazma noktası orasıdır).
//   • app:notifyClick → tıklama MASAÜSTÜ bildiriminde olur, hedefi de masaüstü
//     penceresidir. Yansıtılsaydı ana makinede bildirime tıklamak açık telefon
//     oturumlarını da o sohbete çekerdi (kullanıcı orada değilken görünüm
//     değişirdi). Uzak istemci kendi bildirimini gösterirse tıklamasını kendi
//     İÇİNDE işler; bu kanala gerek kalmaz.
const fanoutExclude = new Set([
  'browser:cmd', 'browserctl:shortcut', 'browserctl:open-url',
  'remote:command', 'remote:query', 'app:notifyClick',
]);

function fanoutEvents() {
  return Object.values(events).map((e) => e.channel).filter((ch) => !fanoutExclude.has(ch));
}

module.exports = { methods, events, packArgs, fanoutEvents };
