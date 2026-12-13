const fs=require("fs");
const os=require("os");
const path=require("path");
const {spawn,spawnSync}=require("child_process");
const ELECTRON=require("electron");
const ROOT=process.cwd();
const PORT=9532;
const fails=[],passes=[];
function ok(l,c,d){ if(c) passes.push(l); else fails.push({l,d:String(d||"")}); console.log((c?"PASS ":"FAIL ")+l+(c?"":" — "+String(d||""))); }
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
function cdp(a){ const r=spawnSync(process.execPath,[path.join(ROOT,"tools","cdp.mjs"),...a],{cwd:ROOT,encoding:"utf8",env:{...process.env,CDP_PORT:String(PORT)},timeout:30000}); return String(r.stdout||"").trim(); }
async function waitPage(ms){ const end=Date.now()+ms; while(Date.now()<end){ try{ const x=await (await fetch("http://127.0.0.1:"+PORT+"/json")).json(); const p=x.find((t)=>t.type==="page"&&String(t.url||"").startsWith("file://")); if(p) return p; }catch(e){} await sleep(700); } return null; }
function kill(pid){ try{ spawnSync("taskkill",["/pid",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true}); }catch(e){} }
const ws=fs.mkdtempSync(path.join(os.tmpdir(),"remona-pal70-ws-"));
const ud=fs.mkdtempSync(path.join(os.tmpdir(),"remona-pal70-"));
const sd=path.join(ud,"remona-desktop"); fs.mkdirSync(sd,{recursive:true});
const now=Date.now();
fs.writeFileSync(path.join(sd,"store.json"),JSON.stringify({config:{activeScreen:"chat",theme:"dark",workspace:ws,onboarded:true},chats:[{id:"c1",mode:"chat",title:"Test",workspace:ws,messages:[],createdAt:now-1000,updatedAt:now}],projects:[]}),"utf8");
const env={...process.env,REMONA_USER_DATA:ud,REMONA_NO_UPDATE_CHECK:"1",REMONA_UI_SURFACE:"classic",REMONA_UI_LANG:"tr"}; delete env.ELECTRON_RUN_AS_NODE;
const ch=spawn(ELECTRON,[".","--remote-debugging-port="+PORT],{cwd:ROOT,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
(async()=>{
  const page=await waitPage(120000); ok("pencere açıldı",!!page,""); await sleep(1800);
  cdp(["eval","(() => { const el=document.querySelector(\".chat-item\"); if(el) el.click(); return \"ok\"; })()"]); await sleep(800);
  const vis=cdp(["eval","JSON.stringify((()=>{ const i=document.querySelector(\"#input\"); return {rects:i?i.getClientRects().length:0,active:(document.activeElement&&document.activeElement.id)||\"\"}; })())"]);
  ok("besteci görünür",/"rects":1/.test(vis),vis);
  cdp(["eval","(() => { const i=document.querySelector(\"#input\"); if(i) i.focus(); return \"ok\"; })()"]);
  cdp(["key","ctrl+p"]); await sleep(500);
  const open=cdp(["eval","String(!!(document.querySelector(\".pal-overlay\") && !document.querySelector(\".pal-overlay\").classList.contains(\"hidden\")))"]);
  ok("palet açıldı",open==="true",open);
  cdp(["key","Escape"]); await sleep(400);
  const back=cdp(["eval","String((document.activeElement&&document.activeElement.id)||\"\")"]);
  ok("odak besteciye döndü",back==="input",back);
  cdp(["shot",path.join("artifacts","palette-focus.png")]);
  kill(ch.pid); try{fs.rmSync(ud,{recursive:true,force:true});}catch(e){} try{fs.rmSync(ws,{recursive:true,force:true});}catch(e){}
  const total=passes.length+fails.length;
  if(fails.length){ console.log("palette: FAIL "+passes.length+"/"+total); process.exit(1);} else { console.log("palette: PASS "+total+"/"+total); }
})();
