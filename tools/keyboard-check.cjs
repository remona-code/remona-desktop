const fs=require("fs");
const os=require("os");
const path=require("path");
const {spawn,spawnSync}=require("child_process");
const ELECTRON=require("electron");
const ROOT=process.cwd();
const PORT=9526;
const fails=[],passes=[];
function ok(label,cond,detail){ if(cond) passes.push(label); else fails.push({label,detail:detail===undefined?"":String(detail)}); console.log((cond?"PASS ":"FAIL ")+label+(cond?"":" — "+String(detail||""))); }
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
function cdp(args){ const r=spawnSync(process.execPath,[path.join(ROOT,"tools","cdp.mjs"),...args],{cwd:ROOT,encoding:"utf8",env:{...process.env,CDP_PORT:String(PORT)},timeout:30000}); return {out:String(r.stdout||"").trim()}; }
async function waitPage(ms){ const end=Date.now()+ms; while(Date.now()<end){ try{ const list=await (await fetch("http://127.0.0.1:"+PORT+"/json")).json(); const p=list.find((t)=>t.type==="page"&&String(t.url||"").startsWith("file://")); if(p) return p; }catch(e){} await sleep(700); } return null; }
function killTree(pid){ try{ spawnSync("taskkill",["/pid",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true}); }catch(e){} }
const ws=fs.mkdtempSync(path.join(os.tmpdir(),"remona-kbd-ws-"));
const userData=fs.mkdtempSync(path.join(os.tmpdir(),"remona-kbd-"));
const storeDir=path.join(userData,"remona-desktop");
fs.mkdirSync(storeDir,{recursive:true});
const now=Date.now();
const store={config:{activeScreen:"agent",theme:"dark",workspace:ws,onboarded:true},chats:[{id:"c1",mode:"agent",title:"Birinci",workspace:ws,messages:[],createdAt:now-3000,updatedAt:now-2000},{id:"c2",mode:"agent",title:"Ikinci",workspace:ws,messages:[],createdAt:now-2000,updatedAt:now-1000}],projects:[]};
fs.writeFileSync(path.join(storeDir,"store.json"),JSON.stringify(store),"utf8");
const env={...process.env,REMONA_USER_DATA:userData,REMONA_NO_UPDATE_CHECK:"1",REMONA_UI_SURFACE:"classic",REMONA_UI_LANG:"tr"};
delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(ELECTRON,[".","--remote-debugging-port="+PORT],{cwd:ROOT,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
let stderr=""; child.stderr.on("data",(d)=>{ stderr=(stderr+d.toString()).slice(-2000); });
(async()=>{
  const page=await waitPage(120000);
  ok("pencere açıldı",!!page,stderr.slice(-200));
  await sleep(1800);
  const info=cdp(["eval","(() => { const el=document.querySelector(\"#chatList .chat-item\"); if(!el) return \"\"; return JSON.stringify({t:el.tabIndex,role:el.getAttribute(\"role\"),label:el.getAttribute(\"aria-label\")||\"\"}); })()"]).out;
  let kb={}; try{ kb=JSON.parse(info); }catch(e){}
  ok("satır odaklanabilir",kb.t===0 && kb.role==="button",info);
  ok("satır etiketi var",/Sohbet/.test(String(kb.label||"")),info);
  cdp(["eval","(() => { const el=document.querySelector(\"[data-id=c2]\"); if(!el) return \"yok\"; el.focus(); return \"ok\"; })()"]);
  cdp(["key","Enter"]);
  await sleep(700);
  const a1=cdp(["eval","String((document.querySelector(\"#chatList .chat-item.active\")||{}).dataset?document.querySelector(\"#chatList .chat-item.active\").dataset.id:\"\")"]).out;
  ok("Enter sohbeti açtı",a1==="c2",a1);
  cdp(["eval","(() => { const el=document.querySelector(\"[data-id=c1]\"); if(!el) return \"yok\"; el.focus(); return \"ok\"; })()"]);
  cdp(["key"," "]);
  await sleep(700);
  const a2=cdp(["eval","String((document.querySelector(\"#chatList .chat-item.active\")||{}).dataset?document.querySelector(\"#chatList .chat-item.active\").dataset.id:\"\")"]).out;
  ok("Space sohbeti açtı",a2==="c1",a2);
  cdp(["shot",path.join("artifacts","keyboard-chat.png")]);
  ok("ekran görüntüsü",fs.existsSync(path.join(ROOT,"artifacts","keyboard-chat.png")));
  killTree(child.pid);
  try{ fs.rmSync(userData,{recursive:true,force:true}); }catch(e){}
  try{ fs.rmSync(ws,{recursive:true,force:true}); }catch(e){}
  const total=passes.length+fails.length;
  if(fails.length){ console.log("keyboard: FAIL "+passes.length+"/"+total); process.exit(1); } else { console.log("keyboard: PASS "+total+"/"+total); }
})();
