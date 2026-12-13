const fs=require("fs");
const os=require("os");
const path=require("path");
const {spawn,spawnSync}=require("child_process");
const ELECTRON=require("electron");
const ROOT=process.cwd();
const PORT=9528;
const fails=[],passes=[];
function ok(label,cond,detail){ if(cond) passes.push(label); else fails.push({label,detail:String(detail||"")}); console.log((cond?"PASS ":"FAIL ")+label+(cond?"":" — "+String(detail||""))); }
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
function cdp(args){ const r=spawnSync(process.execPath,[path.join(ROOT,"tools","cdp.mjs"),...args],{cwd:ROOT,encoding:"utf8",env:{...process.env,CDP_PORT:String(PORT)},timeout:30000}); return {out:String(r.stdout||"").trim()}; }
async function waitPage(ms){ const end=Date.now()+ms; while(Date.now()<end){ try{ const list=await (await fetch("http://127.0.0.1:"+PORT+"/json")).json(); const p=list.find((t)=>t.type==="page"&&String(t.url||"").startsWith("file://")); if(p) return p; }catch(e){} await sleep(700); } return null; }
function killTree(pid){ try{ spawnSync("taskkill",["/pid",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true}); }catch(e){} }
const ws=fs.mkdtempSync(path.join(os.tmpdir(),"remona-acc-ws-"));
const userData=fs.mkdtempSync(path.join(os.tmpdir(),"remona-acc-"));
const storeDir=path.join(userData,"remona-desktop");
fs.mkdirSync(storeDir,{recursive:true});
const now=Date.now();
fs.writeFileSync(path.join(storeDir,"store.json"),JSON.stringify({config:{activeScreen:"chat",theme:"dark",workspace:ws,onboarded:true},chats:[],projects:[]}),"utf8");
const env={...process.env,REMONA_USER_DATA:userData,REMONA_NO_UPDATE_CHECK:"1",REMONA_UI_SURFACE:"classic",REMONA_UI_LANG:"tr"};
delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(ELECTRON,[".","--remote-debugging-port="+PORT],{cwd:ROOT,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
(async()=>{
  const page=await waitPage(120000);
  ok("pencere açıldı",!!page,"");
  await sleep(1800);
  cdp(["eval","(() => { const b=document.querySelector(\"#sideAccount\"); if(!b) return \"yok\"; b.focus(); b.click(); return \"ok\"; })()"]);
  await sleep(400);
  const open=cdp(["eval","String(!!(document.querySelector(\"#accountMenu\") && !document.querySelector(\"#accountMenu\").hidden))"]).out;
  ok("hesap menüsü açıldı",open==="true",open);
  cdp(["key","Escape"]);
  await sleep(400);
  const state=cdp(["eval","JSON.stringify({hidden:!!(document.querySelector(\"#accountMenu\")||{}).hidden, active:String((document.activeElement&&document.activeElement.id)||\"\")})"]).out;
  let st={}; try{ st=JSON.parse(state); }catch(e){}
  ok("Esc menüyü kapattı",st.hidden===true,state);
  ok("odak hesap düğmesine döndü",st.active==="sideAccount",state);
  cdp(["shot",path.join("artifacts","account-keyboard.png")]);
  ok("ekran görüntüsü",fs.existsSync(path.join(ROOT,"artifacts","account-keyboard.png")),"");
  killTree(child.pid);
  try{ fs.rmSync(userData,{recursive:true,force:true}); }catch(e){}
  try{ fs.rmSync(ws,{recursive:true,force:true}); }catch(e){}
  const total=passes.length+fails.length;
  if(fails.length){ console.log("account: FAIL "+passes.length+"/"+total); process.exit(1); } else { console.log("account: PASS "+total+"/"+total); }
})();
