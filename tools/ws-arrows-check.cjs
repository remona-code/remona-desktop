const fs=require("fs");
const os=require("os");
const path=require("path");
const {spawn,spawnSync}=require("child_process");
const ELECTRON=require("electron");
const ROOT=process.cwd();
const PORT=9541;
const passes=[],fails=[];
function ok(l,c,d){ if(c) passes.push(l); else fails.push(l); console.log((c?"PASS ":"FAIL ")+l+(c?"":" — "+String(d||""))); }
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
function cdp(a){ const r=spawnSync(process.execPath,[path.join(ROOT,"tools","cdp.mjs"),...a],{cwd:ROOT,encoding:"utf8",env:{...process.env,CDP_PORT:String(PORT)},timeout:30000}); return String(r.stdout||"").trim(); }
async function waitPage(ms){ const end=Date.now()+ms; while(Date.now()<end){ try{ const x=await (await fetch("http://127.0.0.1:"+PORT+"/json")).json(); const p=x.find((t)=>t.type==="page"&&String(t.url||"").startsWith("file://")); if(p) return p; }catch(e){} await sleep(700); } return null; }
function kill(pid){ try{ spawnSync("taskkill",["/pid",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true}); }catch(e){} }
const root=fs.mkdtempSync(path.join(os.tmpdir(),"remona-wsa-"));
const ws1=path.join(root,"ws1"); const ws2=path.join(root,"ws2"); fs.mkdirSync(ws1,{recursive:true}); fs.mkdirSync(ws2,{recursive:true});
const ud=path.join(root,"userData"); const sd=path.join(ud,"remona-desktop"); fs.mkdirSync(sd,{recursive:true});
const now=Date.now();
fs.writeFileSync(path.join(sd,"store.json"),JSON.stringify({config:{activeScreen:"agent",theme:"dark",workspace:ws1,onboarded:true},chats:[{id:"c1",mode:"agent",title:"Bir",workspace:ws1,messages:[],createdAt:now-2000,updatedAt:now-2000},{id:"c2",mode:"agent",title:"Iki",workspace:ws2,messages:[],createdAt:now-1000,updatedAt:now-1000}],projects:[]}),"utf8");
const env={...process.env,REMONA_USER_DATA:ud,REMONA_NO_UPDATE_CHECK:"1",REMONA_UI_SURFACE:"classic",REMONA_UI_LANG:"tr"}; delete env.ELECTRON_RUN_AS_NODE;
const ch=spawn(ELECTRON,[".","--remote-debugging-port="+PORT],{cwd:ROOT,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
(async()=>{
  const page=await waitPage(120000); ok("pencere açıldı",!!page,""); await sleep(1800);
  const keys=JSON.parse(cdp(["eval","JSON.stringify([...document.querySelectorAll(\"#chatList .ws-chev\")].map((x)=>x.dataset.ws))"]));
  ok("iki çalışma alanı",keys.length===2,JSON.stringify(keys));
  cdp(["eval","(() => { const a=document.querySelectorAll(\"#chatList .ws-chev\"); if(a[0]) a[0].focus(); return \"ok\"; })()"]);
  cdp(["key","ArrowDown"]); await sleep(250);
  const down=cdp(["eval","String((document.activeElement&&document.activeElement.dataset?document.activeElement.dataset.ws:\"\"))"]);
  ok("ArrowDown sonraki gruba geçti",down===keys[1],down+" / "+keys[1]);
  cdp(["key","ArrowUp"]); await sleep(250);
  const up=cdp(["eval","String((document.activeElement&&document.activeElement.dataset?document.activeElement.dataset.ws:\"\"))"]);
  ok("ArrowUp geri döndü",up===keys[0],up+" / "+keys[0]);
  cdp(["shot",path.join("artifacts","ws-arrows.png")]);
  ok("ekran görüntüsü",fs.existsSync(path.join(ROOT,"artifacts","ws-arrows.png")),"");
  kill(ch.pid); try{fs.rmSync(root,{recursive:true,force:true});}catch(e){}
  if(fails.length){ console.log("ws-arrows: FAIL "+passes.length+"/"+(passes.length+fails.length)); process.exit(1);} else { console.log("ws-arrows: PASS "+passes.length+"/"+passes.length); }
})();
