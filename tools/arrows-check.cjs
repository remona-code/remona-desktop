const fs=require("fs");
const os=require("os");
const path=require("path");
const {spawn,spawnSync}=require("child_process");
const ELECTRON=require("electron");
const ROOT=process.cwd();
const PORT=9533;
const passes=[],fails=[];
function ok(l,c,d){ if(c) passes.push(l); else fails.push(l); console.log((c?"PASS ":"FAIL ")+l+(c?"":" — "+String(d||""))); }
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
function cdp(a){ const r=spawnSync(process.execPath,[path.join(ROOT,"tools","cdp.mjs"),...a],{cwd:ROOT,encoding:"utf8",env:{...process.env,CDP_PORT:String(PORT)},timeout:30000}); return String(r.stdout||"").trim(); }
async function waitPage(ms){ const end=Date.now()+ms; while(Date.now()<end){ try{ const x=await (await fetch("http://127.0.0.1:"+PORT+"/json")).json(); const p=x.find((t)=>t.type==="page"&&String(t.url||"").startsWith("file://")); if(p) return p; }catch(e){} await sleep(700); } return null; }
function kill(pid){ try{ spawnSync("taskkill",["/pid",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true}); }catch(e){} }
const ws=fs.mkdtempSync(path.join(os.tmpdir(),"remona-arrow-ws-"));
const ud=fs.mkdtempSync(path.join(os.tmpdir(),"remona-arrow-"));
const sd=path.join(ud,"remona-desktop"); fs.mkdirSync(sd,{recursive:true});
const now=Date.now();
fs.writeFileSync(path.join(sd,"store.json"),JSON.stringify({config:{activeScreen:"agent",theme:"dark",workspace:ws,onboarded:true},chats:[{id:"a",mode:"agent",title:"A",workspace:ws,messages:[],createdAt:now-3000,updatedAt:now-3000},{id:"b",mode:"agent",title:"B",workspace:ws,messages:[],createdAt:now-2000,updatedAt:now-2000},{id:"c",mode:"agent",title:"C",workspace:ws,messages:[],createdAt:now-1000,updatedAt:now-1000}],projects:[]}),"utf8");
const env={...process.env,REMONA_USER_DATA:ud,REMONA_NO_UPDATE_CHECK:"1",REMONA_UI_SURFACE:"classic",REMONA_UI_LANG:"tr"}; delete env.ELECTRON_RUN_AS_NODE;
const ch=spawn(ELECTRON,[".","--remote-debugging-port="+PORT],{cwd:ROOT,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
(async()=>{
  const page=await waitPage(120000); ok("pencere açıldı",!!page,""); await sleep(1800);
  const ids=JSON.parse(cdp(["eval","JSON.stringify([...document.querySelectorAll(\"#chatList .chat-item\")].map((x)=>x.dataset.id))"]));
  ok("üç satır listelendi",ids.length===3,JSON.stringify(ids));
  cdp(["eval","(() => { const all=document.querySelectorAll(\"#chatList .chat-item\"); if(all[0]) all[0].focus(); return \"ok\"; })()"]);
  cdp(["key","ArrowDown"]); await sleep(250);
  const down=cdp(["eval","String((document.activeElement&&document.activeElement.dataset?document.activeElement.dataset.id:\"\"))"]);
  ok("ArrowDown sonraki satıra geçti",down===ids[1],down+" / "+ids[1]);
  cdp(["key","ArrowUp"]); await sleep(250);
  const up=cdp(["eval","String((document.activeElement&&document.activeElement.dataset?document.activeElement.dataset.id:\"\"))"]);
  ok("ArrowUp önceki satıra döndü",up===ids[0],up+" / "+ids[0]);
  cdp(["shot",path.join("artifacts","keyboard-arrows.png")]);
  ok("ekran görüntüsü",fs.existsSync(path.join(ROOT,"artifacts","keyboard-arrows.png")),"");
  kill(ch.pid); try{fs.rmSync(ud,{recursive:true,force:true});}catch(e){} try{fs.rmSync(ws,{recursive:true,force:true});}catch(e){}
  if(fails.length){ console.log("arrows: FAIL "+passes.length+"/"+(passes.length+fails.length)); process.exit(1);} else { console.log("arrows: PASS "+(passes.length)+"/"+(passes.length)); }
})();
