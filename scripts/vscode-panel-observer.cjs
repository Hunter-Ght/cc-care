'use strict';
// Structural readings from the disposable, account-free VSCode GUI fixture only.
// Never attach this debugger to a managed user's editor or enable it in launchers.
const delay=ms=>new Promise(r=>setTimeout(r,ms));
exports.start=async function(port){
 if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid fixture debugger port');
 let info;for(let i=0;i<150;i++){try{info=await(await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1500)})).json();break;}catch{}await delay(100);}
 if(!info?.webSocketDebuggerUrl)throw Error('Disposable editor debugger unavailable');
 const endpoint=new URL(info.webSocketDebuggerUrl);if(endpoint.protocol!=='ws:'||endpoint.hostname!=='127.0.0.1'||Number(endpoint.port)!==port)throw Error('Unexpected fixture debugger endpoint');
 const ws=new WebSocket(info.webSocketDebuggerUrl),pending=new Map(),sessions=new Map();let next=0;
 await new Promise((ok,no)=>{ws.addEventListener('open',ok,{once:true});ws.addEventListener('error',no,{once:true});});
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.no(Error(m.error.message)):p.ok(m.result);}}else if(m.method==='Runtime.executionContextCreated'){const s=sessions.get(m.sessionId);if(s)s.contexts.set(m.params.context.id,m.params.context);}else if(m.method==='Runtime.executionContextsCleared'){sessions.get(m.sessionId)?.contexts.clear();}});
 function send(method,params={},sessionId){return new Promise((ok,no)=>{const id=++next,timer=setTimeout(()=>{pending.delete(id);no(Error('CDP request timeout'));},3000);pending.set(id,{ok,no,timer});ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});}
 async function scan(){const {targetInfos}=await send('Target.getTargets');for(const t of targetInfos.filter(t=>['page','iframe','webview'].includes(t.type))){if([...sessions.values()].some(s=>s.id===t.targetId))continue;try{const {sessionId}=await send('Target.attachToTarget',{targetId:t.targetId,flatten:true});sessions.set(sessionId,{id:t.targetId,contexts:new Map()});await send('Runtime.enable',{},sessionId);}catch{}}
 const rows=[];for(const [sid,s]of sessions){for(const [contextId,c]of s.contexts){if(c.auxData?.isDefault===false)continue;try{const r=await send('Runtime.evaluate',{contextId,returnByValue:true,expression:`(()=>{if(typeof document==='undefined')return null;const p=document.getElementById('cac-region-status'),root=document.getElementById('root');if(!p&&!root)return null;return {placeholder:!!p,pending:!!p&&p.textContent.includes('正在检查'),failed:!!p&&p.textContent.includes('未能启动'),root:!!root,children:root?.childElementCount||0,ready:document.readyState,bridge:typeof acquireVsCodeApi,protected:globalThis.__CAC_REGION_PROTECTION__?.ready===true,sidebar:globalThis.IS_SIDEBAR===true,moduleScripts:[...document.scripts].filter(s=>s.type==='module').length};})()`},sid);if(r.result?.value)rows.push(r.result.value);}catch{}}}return rows;}
 async function loginState(click=false){
  // This fixture has no accounts. Return booleans, never OAuth URLs or fields.
  for(const [sid,s] of sessions)for(const [contextId,c] of s.contexts){
   if(c.auxData?.isDefault===false)continue;
   try{const r=await send('Runtime.evaluate',{contextId,returnByValue:true,expression:`(()=>{if(typeof document==='undefined'||globalThis.IS_SIDEBAR!==true||!document.getElementById('root'))return null;const button=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Claude.ai Subscription');const text=document.body.textContent;let clicked=false;if(${click}&&button&&!button.disabled){button.click();clicked=true;}return {clicked,subscriptionButtonPresent:!!button,fixtureButtons:[...document.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(Boolean).slice(0,12),accountUnavailable:text.includes('CC_ACCOUNT_UNAVAILABLE'),privacyStartupFailed:text.includes('CAC privacy self-test failed'),backendExited:text.includes('Claude Code process exited with code'),oauthURLShown:[...document.querySelectorAll('input[readonly]')].some(i=>{try{const u=new URL(i.value);return u.protocol==='https:'&&['claude.ai','claude.com'].includes(u.hostname)&&/oauth|authorize/.test(u.pathname);}catch{return false;}})};})()`},sid);if(r.result?.value)return r.result.value;}catch{}
  }
  return null;
 }
 return {scan,loginState,close:()=>ws.close()};
};
