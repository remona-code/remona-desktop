const fs=require("fs");
const os=require("os");
const path=require("path");
const {spawn,spawnSync}=require("child_process");
const ELECTRON=require("electron");
const ROOT=process.cwd();
const PORT=9527;
const fails=[],passes=[];
function ok(label,cond,detail){ if(cond) passes.push(label); else fails.push({label,detail:String(detail||"")}); console.log((cond?"PASS ":"FAIL ")+label+(cond?"":" — "+String(detail||""))); }
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
function cdp(args){ const r=spawnSync(process.execPath,[path.join(ROOT,"tools","cdp.mjs"),...args],{cwd:ROOT,encoding:"utf8",env:{...process.env,CDP_PORT:String(PORT)},timeout:30000}); return {out:String(r.stdout||"").trim()}; }
async function waitPage(ms){ const end=Date.now()+ms; while(Date.now()<end){ try{ const list=await (await fetch("http://127.0.0.1:"+PORT+"/json")).json(); const p=list.find((t)=>t.type==="page"&&String(t.url||"").startsWith("file://")); if(p) return p; }catch(e){} await sleep(700); } return null; }
function killTree(pid){ try{ spawnSync("taskkill",["/pid",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true}); }catch(e){} }
const ws=fs.mkdtempSync(path.join(os.tmpdir(),"remona-esc-ws-"));
const userData=fs.mkdtempSync(path.join(os.tmpdir(),"remona-esc-"));
const storeDir=path.join(userData,"remona-desktop");
fs.mkdirSync(storeDir,{recursive:true});
const now=Date.now();
fs.writeFileSync(path.join(storeDir,"store.json"),JSON.stringify({config:{activeScreen:"agent",theme:"dark",workspace:ws,onboarded:true},chats:[{id:"c1",mode:"agent",title:"Birinci",workspace:ws,messages:[],createdAt:now-1000,updatedAt:now}],projects:[]}),"utf8");
const env={...process.env,REMONA_USER_DATA:userData,REMONA_NO_UPDATE_CHECK:"1",REMONA_UI_SURFACE:"classic",REMONA_UI_LANG:"tr"};
delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(ELECTRON,[".","--remote-debugging-port="+PORT],{cwd:ROOT,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
(async()=>{
  const page=await waitPage(120000);
  ok("pencere açıldı",!!page,"");
  await sleep(1800);
  cdp(["eval","(() => { const el=document.querySelector(\"#searchInput\"); if(!el) return \"yok\"; el.focus(); el.value=\"klavye\"; el.dispatchEvent(new Event(\"input\",{bubbles:true})); return \"ok\"; })()"]);
  cdp(["key","Escape"]);
  await sleep(300);
  const val=cdp(["eval","String((document.querySelector(\"#searchInput\")||{}).value||\"\")"]).out;
  ok("Esc aramayı temizledi",val==="",val);
  cdp(["eval","(() => { const b=document.querySelector(\"[data-act=wsMenu]\"); if(!b) return \"yok\"; b.focus(); return \"ok\"; })()"]);
  cdp(["key","Enter"]);
  await sleep(500);
  const open=cdp(["eval","String(!!(document.querySelector(\"#modalPick\") && !document.querySelector(\"#modalPick\").classList.contains(\"hidden\")))"]).out;
  ok("menü Enter ile açıldı",open==="true",open);
  cdp(["key","Escape"]);
  await sleep(300);
  const closed=cdp(["eval","String(!!(document.querySelector(\"#modalPick\") && document.querySelector(\"#modalPick\").classList.contains(\"hidden\")))"]).out;
  ok("Esc menüyü kapattı",closed==="true",closed);
  const focusBack=cdp(["eval","String(document.activeElement && document.activeElement.getAttribute ? (document.activeElement.getAttribute(\"data-act\") || document.activeElement.id) : \"\")"]).out;
  ok("odak menü düğmesine döndü",focusBack==="wsMenu",focusBack);
  cdp(["shot",path.join("artifacts","esc-keyboard.png")]);
  ok("ekran görüntüsü",fs.existsSync(path.join(ROOT,"artifacts","esc-keyboard.png")),"");
  killTree(child.pid);
  try{ fs.rmSync(userData,{recursive:true,force:true}); }catch(e){}
  try{ fs.rmSync(ws,{recursive:true,force:true}); }catch(e){}
  const total=passes.length+fails.length;
  if(fails.length){ console.log("esc: FAIL "+passes.length+"/"+total); process.exit(1); } else { console.log("esc: PASS "+total+"/"+total); }
})();
