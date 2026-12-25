'use strict';
// Tool exits (2026-11-25 user decision): a fixed exit for Codex / Antigravity that is
// NOT a Claude environment. Building a whole environment for another tool's node pulled
// Claude along: every environment Guard claims the "active environment" record that
// Cindy follows, so starting it moved Cindy's Claude to that node and login directory.
//
// A tool exit reuses the reviewed private engine and Guard (fixed node, bound physical
// interface, exit country and chain checks, fail closed) and nothing else:
// - It lives in envs/exit-<16 hex> so port allocation and the engine/Guard code keep
//   working, but the name prefix is the marker that excludes it everywhere Claude
//   environments are listed (catalog, sidebar, T3, Cindy).
// - Its Guard never claims the active-environment records, no Claude launcher or VSCode
//   adapter is written, and `cac run` refuses it.
// - It has no exit-IP region record: Guard refuses every destination except the region
//   providers while that record is missing (Codex got 503 for everything), and a tool
//   needs no Claude timezone or language.
// - It has no Claude program, plugin, Firefox, account or device identity.
// - Ports come from a separate range (18899+) so an unsaved environment draft and a new
//   exit do not pick the same ports.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('./config.cjs');

const ID=/^exit-[a-f0-9]{16}$/,PORT_BASE=18899;
function is(n){return typeof n==='string'&&ID.test(n);}
function assertId(n){if(!is(n))throw Error('专用出口编号无效');return n;}
function metaFile(n){return path.join(cfg.envDir(n),'exit.json');}
function label(value){
 if(typeof value!=='string')throw Error('请输入出口名称');
 const text=value.normalize('NFC').trim();
 if(!text||[...text].length>32||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text))throw Error('出口名称须为 1–32 个字符，不能包含控制字符');
 return text;
}
function readMeta(n){
 const f=metaFile(assertId(n));const st=fs.lstatSync(f);
 if(!st.isFile()||st.isSymbolicLink()||(require('./platform/posix.cjs').mode(st)&0o077)||st.size>4096)throw Error('专用出口记录的权限或格式异常');
 const m=JSON.parse(fs.readFileSync(f,'utf8'));
 if(!m||m.schema!==1||m.exit!==n)throw Error('专用出口记录无效');
 return {...m,label:label(m.label)};
}
function ids(){
 const base=path.join(cfg.home(),'envs');if(!fs.existsSync(base))return [];
 return fs.readdirSync(base).filter(is).filter(n=>fs.existsSync(metaFile(n))).sort();
}
function profile(n){const f=path.join(cfg.envDir(n),'managed.json');return fs.existsSync(f)?cfg.load(n):null;}
function deps(d={}){return {serviceInfo:d.serviceInfo||(n=>require('./deploy.cjs').serviceInfo(n)),guardStatus:d.guardStatus||(c=>require('./guard.cjs').status(c)),routes:d.routes||null};}

async function row(n,d){
 const m=readMeta(n),c=profile(n);
 const out={exit:n,label:m.label,createdAt:m.createdAt,configured:!!c,country:c?.expectedCountry||null,node:c?.expectedNode||null,transit:c?.engine?.transit?.name||null,interfaceName:c?.engine?.interfaceName||null,guardPort:c?.guardPort||null,service:'stopped',state:'stopped',reason:null};
 if(!c)return {...out,state:'draft'};
 let info;try{info=d.serviceInfo(n);}catch{info=null;}
 if(!info){out.service='unknown';out.state='unknown';return out;}
 out.service=info.running?'running':info.loaded?'loaded':'stopped';
 if(!info.loaded)return out;
 try{const s=await d.guardStatus(c);out.state=s?.state==='ready'&&Date.now()<s.expiresAt?'ready':(s?.state||'starting');out.reason=s?.reason||null;}catch{out.state='starting';}
 return out;
}
async function list(dd={}){const d=deps(dd);const rows=[];for(const n of ids()){try{rows.push(await row(n,d));}catch(e){rows.push({exit:n,label:n,state:'invalid',reason:e.message,configured:false});}}return {exits:rows};}

function create(input){
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>k!=='label'))throw Error('新建专用出口只需要名称');
 const title=label(input.label),base=path.join(cfg.home(),'envs');fs.mkdirSync(base,{recursive:true,mode:0o700});
 for(let i=0;i<16;i++){
  const n='exit-'+crypto.randomBytes(8).toString('hex'),dir=path.join(base,n);
  try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code==='EEXIST')continue;throw e;}
  cfg.writeJSON(metaFile(n),{schema:1,exit:n,label:title,createdAt:new Date().toISOString()});
  return {exit:n,label:title};
 }
 throw Error('无法分配专用出口编号');
}
function rename(n,value){const m=readMeta(n);cfg.writeJSON(metaFile(n),{...m,label:label(value)});return {exit:n,label:label(value)};}

// Node sources: the daily Clash clients' cached lists and CC Care subscriptions of any
// environment (read-only; nothing is downloaded here).
function sources(){
 const engine=require('./private-engine.cjs'),out=[];
 for(const row of require('./proxy-clients.cjs').discover().filter(r=>r.installed)){
  try{for(const s of engine.cachedSources(row.id))out.push({group:row.title,client:row.id,name:s.name,file:s.file,hash:s.hash,nodes:s.nodes||[],unavailable:!!s.unavailable,reason:s.reason||null});}catch{}
 }
 for(const e of require('./environments.cjs').list().filter(r=>r.state!=='archived'&&r.state!=='deleting'&&r.readable!==false)){
  try{for(const s of require('./subscriptions.cjs').list(e.environment).subscriptions)if(!s.unavailable)out.push({group:'CC Care 订阅',client:'file',name:s.name+'（'+e.label+'）',file:s.file,hash:s.hash,nodes:s.nodes||[],unavailable:false,reason:null});}catch{}
 }
 const engineInfo=engine.bundled();
 return {sources:out,interfaces:engine.interfaces(),engine:!!engineInfo};
}

async function plan(input,dd={}){
 if(!input||typeof input!=='object')throw Error('请选择节点');
 // A new exit is created by its first preview; a failed preview leaves nothing behind.
 if(!input.exit&&input.label!==undefined){
  const created=create({label:input.label});
  try{return await plan({...input,exit:created.exit,label:undefined},dd);}
  catch(e){discardDraft(created.exit);throw e;}
 }
 const n=assertId(input.exit);readMeta(n);
 const current=profile(n);
 const port=current?Number(new URL(current.upstream).port):require('./desktop-settings.cjs').freePorts(cfg.profiles(),PORT_BASE);
 const guardPort=current?current.guardPort:port+1,dnsPort=current?current.engine.dnsPort:port+2;
 if(!/^[A-Z]{2}$/.test(String(input.country||'')))throw Error('请选择出口国家或地区');
 const sourceClient=['party','verge'].includes(input.sourceClient)?input.sourceClient:'file';
 // Exits have no subscriptions of their own: CC Care subscription caches are read as files.
 const request={env:n,source:input.source,sourceHash:input.sourceHash,sourceClient,sourceLabel:typeof input.sourceLabel==='string'?input.sourceLabel.slice(0,120):undefined,node:input.node,country:input.country,interfaceName:input.interfaceName,port,guardPort,dnsPort,acknowledgeEndpointDNS:input.acknowledgeEndpointDNS===true,verifyTLS:input.verifyTLS===true,noRegion:true};
 if(current&&dd.stopForChange!==false){const loaded=require('./deploy.cjs').serviceLoaded(n);if(loaded)throw Error('请先停止这个专用出口，再更换节点');}
 const p=await (dd.resolvePlan||require('./node-endpoint.cjs').resolvePlan)(request,dd.engineDeps||{});
 return {...p,exit:n,label:readMeta(n).label,create:!current};
}

// Save the previewed node, write only the background service (no Claude launcher), start it
// and wait for a fresh validated route.
async function apply(input,dd={}){
 const n=assertId(input?.exit);readMeta(n);if(typeof input.id!=='string')throw Error('请先预览');
 const deploy=require('./deploy.cjs');
 if(deploy.serviceLoaded(n))throw Error('请先停止这个专用出口，再更换节点');
 const saved=(dd.engineApply||require('./private-engine.cjs').apply)(n,input.id);
 const c=cfg.load(n);
 syncService(c,dd);
 const status=await start(n,{...dd,synced:true});
 return {exit:n,saved:!!saved,started:true,state:status?.state||'ready'};
}
// The launchd job pins the program release it was written with. An exit started months
// after its last save would keep running that old release, which can no longer read newer
// Claude profiles (Guard then refused to start). Starting a stopped exit rewrites only its own
// service file to the current release; a loaded service is never touched.
function syncService(c,dd={}){
 if(dd.syncService===false)return false;
 const deploy=require('./deploy.cjs'),p=deploy.plan(c,{service:true});p.operations=p.operations.filter(o=>o.kind==='service');
 if(p.operations.length){deploy.apply(p);return true;}return false;
}
async function start(n,dd={}){
 assertId(n);readMeta(n);const c=profile(n);if(!c)throw Error('这个专用出口还没有选择节点');
 if(!dd.synced&&dd.syncService!==false&&!require('./deploy.cjs').serviceLoaded(n))syncService(c,dd);
 return (dd.ready||require('./desktop-launch.cjs').ready)(n,{prepare:x=>({c:cfg.load(x)})});
}
// An exit that never saved a node (cancelled first preview) holds no service or journal.
function discardDraft(n){assertId(n);if(profile(n))throw Error('这个专用出口已经保存过节点，请用删除');fs.rmSync(cfg.envDir(n),{recursive:true,force:true});return {exit:n,removed:true};}
function stop(n){assertId(n);readMeta(n);const c=profile(n);if(!c)return {stopped:true,changed:false};return {stopped:true,...require('./deploy.cjs').service(c,'stop')};}

// Removal: refuse while a tool still uses this exit, stop and unload its service, delete
// only our own LaunchAgent plist (checked by label and arguments) and the exit directory.
function remove(n,dd={}){
 assertId(n);readMeta(n);
 const routes=(dd.routes||(()=>require('./app-routing.cjs').currentRoutes()))();
 if(routes.some(r=>r.env===n))throw Error('还有工具在用这个出口。请先把工具改成别的出口，或点“恢复默认”');
 const c=profile(n);
 if(c){const deploy=require('./deploy.cjs');deploy.service(c,'stop');
  const plist=path.join(dd.home||os.homedir(),'Library','LaunchAgents','local.cac.guard.'+n+'.plist');
  if(fs.existsSync(plist)){const text=fs.readFileSync(plist,'utf8');if(!text.includes('<string>'+n+'</string>')||fs.lstatSync(plist).isSymbolicLink())throw Error('后台服务文件归属无法确认，已停止删除');fs.rmSync(plist);}
 }
 const dir=cfg.envDir(n);if(fs.lstatSync(dir).isSymbolicLink())throw Error('专用出口目录异常，已停止删除');
 fs.rmSync(dir,{recursive:true,force:true});
 // Its deployment journals only describe this exit's own files; drop them so storage
 // cleanup does not meet records of a profile that no longer exists.
 const journals=path.join(cfg.home(),'deployments');let dropped=0;
 if(fs.existsSync(journals))for(const f of fs.readdirSync(journals).filter(x=>/^\d+-[a-f0-9]{8}\.json$/.test(x))){
  try{const j=JSON.parse(fs.readFileSync(path.join(journals,f),'utf8'));if(j?.environment===n&&j.state!=='applying'){fs.rmSync(path.join(journals,f));dropped++;}}catch{}
 }
 return {exit:n,removed:true,journals:dropped};
}

module.exports={is,ids,list,create,rename,sources,plan,apply,start,stop,remove,discardDraft,readMeta,PORT_BASE};
