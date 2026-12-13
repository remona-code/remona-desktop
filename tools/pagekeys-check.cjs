const fs=require("fs");
const os=require("os");
const path=require("path");
const {spawn,spawnSync}=require("child_process");
const ELECTRON=require("electron");
const ROOT=process.cwd();
const PORT=9535;
const passes=[],fails=[];
function ok(l,c,d){ if(c) passes.push(l); else fails.push(l); console.log((c?"PASS ":"FAIL ")+l+(c?"":" — "+String(d||""))); }
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
function cdp(a){ const r=spawnSync(process.execPath,[path.join(ROOT,"tools","cdp.mjs"),...a],{cwd:ROOT,encoding:"utf8",env:{...process.env,CDP_PORT:String(PORT)},timeout:30000}); return String(r.stdout||"").trim(); }
async function waitPage(ms){ const end=Date.now()+ms; while(Date.now()<end){ try{ const x=await (await fetch("http://127.0.0.1:"+PORT+"/json")).json(); const p=x.find((t)=>t.type==="page"&&String(t.url||"").startsWith("file://")); if(p) return p; }catch(e){} await sleep(700); } return null; }
function kill(pid){ try{ spawnSync("taskkill",["/pid",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true}); }catch(e){} }
const ws=fs.mkdtempSync(path.join(os.tmpdir(),"remona-pg-ws-"));
const ud=fs.mkdtempSync(path.join(os.tmpdir(),"remona-pg-"));
const sd=path.join(ud,"remona-desktop"); fs.mkdirSync(sd,{recursive:true});
const now=Date.now(); const chats=[]; for(let n=0;n<25;n++) chats.push({id:"c"+n,mode:"agent",title:"T"+n,workspace:ws,messages:[],createdAt:now-25000+n*100,updatedAt:now-25000+n*100});
fs.writeFileSync(path.join(sd,"store.json"),JSON.stringify({config:{activeScreen:"agent",theme:"dark",workspace:ws,onboarded:true},chats,projects:[]}),"utf8");
const env={...process.env,REMONA_USER_DATA:ud,REMONA_NO_UPDATE_CHECK:"1",REMONA_UI_SURFACE:"classic",REMONA_UI_LANG:"tr"}; delete env.ELECTRON_RUN_AS_NODE;
const ch=spawn(ELECTRON,[".","--remote-debugging-port="+PORT],{cwd:ROOT,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
(async()=>{
  const page=await waitPage(120000); ok("pencere açıldı",!!page,""); await sleep(1800);
  const ids=JSON.parse(cdp(["eval","JSON.stringify([...document.querySelectorAll(\"#chatList .chat-item\")].map((x)=>x.dataset.id))"]));
  ok("25 satır",ids.length===25,String(ids.length));
  cdp(["eval","(() => { const a=document.querySelectorAll(\"#chatList .chat-item\"); if(a[5]) a[5].focus(); return \"ok\"; })()"]);
  cdp(["key","PageDown"]); await sleep(250);
  const down=cdp(["eval","String((document.activeElement&&document.activeElement.dataset?document.activeElement.dataset.id:\"\"))"]);
  ok("PageDown +10 satır",down===ids[15],down+" / "+ids[15]);
  cdp(["key","PageUp"]); await sleep(250);
  const up=cdp(["eval","String((document.activeElement&&document.activeElement.dataset?document.activeElement.dataset.id:\"\"))"]);
  ok("PageUp -10 satır",up===ids[5],up+" / "+ids[5]);
  cdp(["shot",path.join("artifacts","keyboard-pagekeys.png")]);
  ok("ekran görüntüsü",fs.existsSync(path.join(ROOT,"artifacts","keyboard-pagekeys.png")),"");
  kill(ch.pid); try{fs.rmSync(ud,{recursive:true,force:true});}catch(e){} try{fs.rmSync(ws,{recursive:true,force:true});}catch(e){}
  if(fails.length){ console.log("pagekeys: FAIL "+passes.length+"/"+(passes.length+fails.length)); process.exit(1);} else { console.log("pagekeys: PASS "+passes.length+"/"+passes.length); }
})();
