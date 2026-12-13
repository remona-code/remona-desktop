const fs=require("fs");
const os=require("os");
const path=require("path");
const {spawn,spawnSync}=require("child_process");
const ELECTRON=require("electron");
const ROOT=process.cwd();
const PORT=9537;
const passes=[],fails=[];
function ok(l,c,d){ if(c) passes.push(l); else fails.push(l); console.log((c?"PASS ":"FAIL ")+l+(c?"":" — "+String(d||""))); }
const sleep=(ms)=>new Promise((r)=>setTimeout(r,ms));
function cdp(a){ const r=spawnSync(process.execPath,[path.join(ROOT,"tools","cdp.mjs"),...a],{cwd:ROOT,encoding:"utf8",env:{...process.env,CDP_PORT:String(PORT)},timeout:30000}); return String(r.stdout||"").trim(); }
async function waitPage(ms){ const end=Date.now()+ms; while(Date.now()<end){ try{ const x=await (await fetch("http://127.0.0.1:"+PORT+"/json")).json(); const p=x.find((t)=>t.type==="page"&&String(t.url||"").startsWith("file://")); if(p) return p; }catch(e){} await sleep(700); } return null; }
function kill(pid){ try{ spawnSync("taskkill",["/pid",String(pid),"/T","/F"],{stdio:"ignore",windowsHide:true}); }catch(e){} }
const ws=fs.mkdtempSync(path.join(os.tmpdir(),"remona-motion-ws-"));
const ud=fs.mkdtempSync(path.join(os.tmpdir(),"remona-motion-"));
const sd=path.join(ud,"remona-desktop"); fs.mkdirSync(sd,{recursive:true});
fs.writeFileSync(path.join(sd,"store.json"),JSON.stringify({config:{activeScreen:"chat",theme:"dark",workspace:ws,onboarded:true},chats:[],projects:[]}),"utf8");
const env={...process.env,REMONA_USER_DATA:ud,REMONA_NO_UPDATE_CHECK:"1",REMONA_UI_SURFACE:"classic",REMONA_UI_LANG:"tr"}; delete env.ELECTRON_RUN_AS_NODE;
const ch=spawn(ELECTRON,[".","--force-prefers-reduced-motion","--remote-debugging-port="+PORT],{cwd:ROOT,env,stdio:["ignore","pipe","pipe"],windowsHide:true});
(async()=>{
  const page=await waitPage(120000); ok("pencere açıldı",!!page,""); await sleep(1800);
  const q="JSON.stringify((()=>{ const el=document.querySelector(\"#btnSend\"); return {rm:matchMedia(\"(prefers-reduced-motion: reduce)\").matches,d:el?getComputedStyle(el).transitionDuration:\"\"}; })())";
  const out=cdp(["eval",q]); let st={}; try{ st=JSON.parse(out); }catch(e){}
  ok("işletim tercihi reduce",st.rm===true,out);
  ok("geçiş süresi sıfırlandı",st.d==="1e-05s"||st.d==="0.00001s"||st.d==="0s",out);
  cdp(["shot",path.join("artifacts","reduced-motion.png")]);
  ok("ekran görüntüsü",fs.existsSync(path.join(ROOT,"artifacts","reduced-motion.png")),"");
  kill(ch.pid); try{fs.rmSync(ud,{recursive:true,force:true});}catch(e){} try{fs.rmSync(ws,{recursive:true,force:true});}catch(e){}
  if(fails.length){ console.log("motion: FAIL "+passes.length+"/"+(passes.length+fails.length)); process.exit(1);} else { console.log("motion: PASS "+passes.length+"/"+passes.length); }
})();
