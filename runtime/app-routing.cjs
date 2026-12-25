'use strict';
// Fixed exit for other AI tools (Codex, Antigravity), 2026-11-25 user decision.
//
// These tools are started by many hosts (Cindy, T3 Code, Terminal, the Dock), so
// CC Care cannot inject a proxy at launch. Instead the user's daily Clash (TUN)
// recognises the tools by executable path and forwards their TCP connections to
// the Guard inlet of one independent CC Care environment:
//
//   tool (any launcher) -> daily Clash TUN, PROCESS-PATH-REGEX -> 127.0.0.1:<guardPort>
//   -> that environment's Guard -> private engine -> fixed exit (country/chain checked)
//
// Scope and limits (also shown in the App):
// - One managed block (BEGIN/END CC Care app routing) appended to the hook of the
//   current daily-Clash subscription, found or registered through clash-setup with
//   its own hook identity. Only this block is ever rewritten or removed; the rest of
//   the user's script is preserved byte for byte and never executed here.
// - The block prepends one UDP REJECT and one forward rule per tool, so QUIC falls
//   back to TCP and nothing reaches the network except through Guard. A stopped
//   Guard or a failed exit check leaves the tool without network.
// - Only processes inside the tool's App bundle are matched; commands the tool
//   runs (git, npm, curl) keep the user's ordinary rules.
// - Fails open when the daily Clash TUN is off, its mode is not "rule", process
//   lookup is disabled, or the subscription is switched. Status reports each case;
//   CC Care cannot enforce them.
// - Writing never reloads Clash. Registering a new hook needs the client fully
//   quit (clash-setup rule). The user reloads the subscription afterwards.
// - Plans expire after 30 minutes and bind the hashes of every file they read.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),vm=require('node:vm');
const cfg=require('./config.cjs'),YAML=require('./dependencies.cjs')('yaml');

const BEGIN='// BEGIN CC Care app routing\n',END='// END CC Care app routing\n',HOOK='apps',HOOK_LABEL='其他 AI 工具',PLAN_TTL=30*60*1000;
const APPS=[
 {id:'codex',title:'Codex',bundleIds:['com.openai.codex'],names:['ChatGPT.app','Codex.app'],cli:'codex'},
 {id:'antigravity',title:'Antigravity',bundleIds:['com.google.antigravity'],names:['Antigravity.app'],cli:null},
];
const proxyName=env=>'cccare-apps-'+env;

function root(){return path.join(cfg.home(),'app-routing');}
function deps(d={}){return {discover:d.discover||require('./proxy-clients.cjs').discover,home:d.home||os.homedir(),applications:d.applications||null,bundleId:d.bundleId||bundleId,independent:d.independent||require('./environment-sessions.cjs').independent,guards:d.guards||(()=>require('./active-environment.cjs').list()),clientRunning:d.clientRunning||require('./clash-setup.cjs').clientRunning,now:d.now||Date.now,pathDirs:d.pathDirs||null,environments:d.environments||(()=>require('./environments.cjs').list()),load:d.load||cfg.load,exits:d.exits||(()=>require('./tool-exits.cjs').ids().filter(n=>fs.existsSync(path.join(cfg.envDir(n),'managed.json')))),serviceInfo:d.serviceInfo||(n=>require('./deploy.cjs').serviceInfo(n)),snapshot:d.snapshot||require('./client-snapshot.cjs').create};}

function bundleId(app){
 const plist=path.join(app,'Contents','Info.plist');if(!fs.existsSync(plist))return null;
 try{return cp.execFileSync('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw','-o','-',plist],{encoding:'utf8',timeout:3000,stdio:['ignore','pipe','ignore']}).trim();}catch{return null;}
}
function bundleVersion(app){try{return cp.execFileSync('/usr/bin/plutil',['-extract','CFBundleShortVersionString','raw','-o','-',path.join(app,'Contents','Info.plist')],{encoding:'utf8',timeout:3000,stdio:['ignore','pipe','ignore']}).trim();}catch{return null;}}
function escapeRegex(s){return s.replace(/[\\^$.*+?()[\]{}|]/g,'\\$&');}
// The rule parser splits on commas and logic rules count parentheses, so a path
// containing either cannot be expressed safely.
function pattern(appPath){if(/[,()\n\r]/.test(appPath))throw Error('程序路径含有逗号或括号，无法写成规则：'+appPath);return '^'+escapeRegex(appPath)+'/';}

function locate(app,d){
 const dirs=d.applications||['/Applications',path.join(d.home,'Applications')];
 for(const dir of dirs)for(const name of app.names){const p=path.join(dir,name);if(!fs.existsSync(p))continue;
  let real;try{real=fs.realpathSync(p);}catch{continue;}
  if(app.bundleIds.includes(d.bundleId(real)))return {path:real,version:bundleVersion(real)};}
 return null;
}
// A tool binary outside the App bundle (npm, Homebrew) is not matched by the rule.
function strayCli(app,found,d){
 if(!app.cli)return [];
 const dirs=d.pathDirs||[...new Set([path.join(d.home,'.local','bin'),'/opt/homebrew/bin','/usr/local/bin',...String(process.env.PATH||'').split(':').filter(p=>path.isAbsolute(p))])];
 const out=[];for(const dir of dirs){const p=path.join(dir,app.cli);let real;try{real=fs.realpathSync(p);}catch{continue;}
  if(found&&real.startsWith(found.path+'/'))continue;
  // The App's own wrapper script execs the bundled binary; anything else is separate.
  try{if(found&&fs.readFileSync(real,'utf8').slice(0,4096).includes('CodexCLI.app/Contents/MacOS/codex')&&real.startsWith(found.path+'/'))continue;}catch{}
  if(!out.includes(real))out.push(real);}
 return out;
}

function apps(d){return APPS.map(a=>{const found=locate(a,d);return {id:a.id,title:a.title,installed:Boolean(found),path:found?.path||null,version:found?.version||null,pattern:found?pattern(found.path):null,unmatchedCli:strayCli(a,found,d)};});}

// ---- managed block -------------------------------------------------------
function routesFor(selection,rows){
 const out=[];
 for(const a of rows){const env=selection[a.id];if(!env)continue;if(!a.installed)throw Error(a.title+' 没有安装在“应用程序”文件夹里，无法按程序识别');
  out.push({app:a.id,env,proxy:proxyName(env),port:selection.ports[env],pattern:a.pattern});}
 return out;
}
function rules(routes){return routes.flatMap(r=>[`AND,((PROCESS-PATH-REGEX,${r.pattern}),(NETWORK,UDP)),REJECT`,`PROCESS-PATH-REGEX,${r.pattern},${r.proxy}`]);}
function proxies(routes){const seen=new Map();for(const r of routes)seen.set(r.proxy,{name:r.proxy,type:'http',server:'127.0.0.1',port:r.port,udp:false});return [...seen.values()];}
function block(routes){
 const data={schema:1,routes:routes.map(r=>({app:r.app,env:r.env,proxy:r.proxy,port:r.port,pattern:r.pattern})),proxies:proxies(routes),rules:rules(routes)};
 return BEGIN+
`const cccareAppRouting = ${JSON.stringify(data)};
const cccareAppRoutingPrevious = main;
main = function(config, profileName) {
  config = cccareAppRoutingPrevious(config, profileName);
  if (!config || typeof config !== 'object') throw new Error('CC Care app routing received no configuration');
  config.proxies = Array.isArray(config.proxies) ? config.proxies : [];
  for (const proxy of cccareAppRouting.proxies) {
    const same = config.proxies.filter(x => x && x.name === proxy.name);
    if (same.some(x => JSON.stringify(x) !== JSON.stringify(proxy))) throw new Error('CC Care app routing proxy name conflict: ' + proxy.name);
    if (!same.length) config.proxies.push(proxy);
  }
  const own = new Set(cccareAppRouting.rules);
  config.rules = cccareAppRouting.rules.concat((Array.isArray(config.rules) ? config.rules : []).filter(r => !own.has(r)));
  return config;
};
`+END;
}
function findBlock(text){
 const start=text.indexOf(BEGIN);if(start<0)return null;
 const stop=text.indexOf(END,start);if(stop<0||text.indexOf(BEGIN,start+BEGIN.length)>=0)throw Error('CC Care 应用出口规则段不完整或重复，请人工核对');
 const body=text.slice(start,stop+END.length),line=body.split('\n')[1]||'',m=/^const cccareAppRouting = (\{.*\});$/.exec(line);
 let data=null;if(m)try{data=JSON.parse(m[1]);}catch{}
 if(!data||data.schema!==1||!Array.isArray(data.routes))throw Error('CC Care 应用出口规则段无法识别，请人工核对');
 return {start,end:stop+END.length,text:body,data};
}
function withBlock(text,routes){
 const found=findBlock(text),next=routes.length?block(routes):'';
 if(found)return text.slice(0,found.start)+next+text.slice(found.end);
 if(!next)return text;
 return text+(text.endsWith('\n')?'':'\n')+next;
}
// Run only our own block against a stub main; never the user's script.
function selfTest(routes){
 const sandbox={main:c=>c,result:null};vm.createContext(sandbox);
 new vm.Script(block(routes)+'\nresult = main({proxies:[{name:"daily",type:"direct"}],rules:["MATCH,daily"]});').runInContext(sandbox,{timeout:1000});
 const out=sandbox.result,want=rules(routes);
 if(JSON.stringify(out.rules.slice(0,want.length))!==JSON.stringify(want)||out.rules[out.rules.length-1]!=='MATCH,daily')throw Error('应用出口规则自检失败');
 for(const p of proxies(routes))if(!out.proxies.some(x=>x.name===p.name&&x.port===p.port))throw Error('应用出口规则自检失败');
}

// ---- environments --------------------------------------------------------
function environments(d){
 const guards=(()=>{try{return d.guards();}catch{return null;}})();
 const rows=d.environments().filter(r=>r.configured&&r.state!=='archived'&&r.state!=='deleting'&&r.readable!==false).flatMap(r=>{
  const n=r.environment;let c;try{c=d.load(n);}catch{return [];}
  const eligible=d.independent(n);
  const guard=guards===null?'unknown':guards.some(g=>g.environment===n&&g.state==='active')?'running':guards.some(g=>g.environment===n&&g.state==='invalid')?'unknown':'stopped';
  return [{environment:n,kind:'environment',label:r.label||n,guardPort:c.guardPort,eligible,country:c.expectedCountry||c.region?.country||null,guard,reason:eligible?null:'只有使用内置专用连接、互相独立的环境可以给其他工具当出口'}];
 });
 // Tool exits never claim the active-environment records, so their Guard state comes
 // from the launchd service instead.
 const exits=d.exits().flatMap(n=>{
  let c,m;try{m=require('./tool-exits.cjs').readMeta(n);c=d.load(n);}catch{return [];}
  let info=null;try{info=d.serviceInfo(n);}catch{}
  return [{environment:n,kind:'exit',label:m.label,guardPort:c.guardPort,eligible:true,country:c.expectedCountry||null,guard:info===null?'unknown':info.running?'running':'stopped',reason:null}];
 });
 return [...exits,...rows];
}

// ---- daily Clash ---------------------------------------------------------
function readYaml(file){try{const st=fs.lstatSync(file);if(!st.isFile()||st.size>32*1024*1024)return null;return YAML.parse(fs.readFileSync(file,'utf8'))||{};}catch{return null;}}
function runtimeState(row,routes){
 const live=row.runtimeConfigFile?readYaml(row.runtimeConfigFile):null;
 if(!live)return {readable:false,tun:null,mode:null,findProcessMode:null,loaded:null};
 const liveRules=Array.isArray(live.rules)?live.rules.map(String):[],liveProxies=Array.isArray(live.proxies)?live.proxies:[];
 const want=rules(routes),loaded=routes.length?want.every((r,i)=>liveRules[i]===r)&&proxies(routes).every(p=>liveProxies.some(x=>x?.name===p.name&&Number(x.port)===p.port)):!liveRules.some(r=>/^(AND,\(\()?PROCESS-PATH-REGEX,.*cccare-apps-/.test(r)||/,cccare-apps-[A-Za-z0-9_-]+$/.test(r));
 return {readable:true,tun:live.tun?.enable===true,mode:typeof live.mode==='string'?live.mode.toLowerCase():'rule',findProcessMode:typeof live['find-process-mode']==='string'?live['find-process-mode']:'strict',loaded};
}
function clientsFor(d){return d.discover().filter(r=>r.installed);}
function pickClient(rows,wanted){
 if(wanted){const r=rows.find(x=>x.id===wanted);if(!r)throw Error('没有找到所选 Clash 客户端');return r;}
 const live=rows.filter(r=>r.sockets?.length);if(live.length===1)return live[0];
 if(live.length>1){
  const tunLive=live.filter(r=>runtimeState(r,[]).tun===true);
  if(tunLive.length===1)return tunLive[0];
  const hookedLive=live.filter(r=>{const h=currentHook(r);return !h.error&&h.routes.length>0;});
  if(hookedLive.length===1)return hookedLive[0];
 }
 if(rows.length===1)return rows[0];
 throw Error(rows.length?'无法确认你正在使用哪个 Clash，请先选择客户端':'没有找到 Clash Verge 或 Clash Party');
}
function currentHook(row){
 const assoc=require('./proxy-clients.cjs').associations(row.id,row.directories||[]).filter(a=>a.scope==='profile');
 for(const a of assoc){let text;try{text=fs.readFileSync(a.path,'utf8');}catch{continue;}
  let found;try{found=findBlock(text);}catch(e){return {script:a.path,error:e.message,routes:[]};}
  if(found)return {script:a.path,routes:found.data.routes};}
 return {script:assoc[0]?.path||null,routes:[]};
}

function status(input={},dd={}){
 const d=deps(dd),toolRows=apps(d),envs=environments(d),rows=clientsFor(d);
 let row=null,pickError=null;try{row=pickClient(rows,input.client);}catch(e){pickError=e.message;}
 const hook=row?currentHook(row):{script:null,routes:[]},runtime=row?runtimeState(row,hook.routes):null;
 const warnings=[];
 if(hook.routes.length&&runtime){
  if(!runtime.readable)warnings.push({code:'runtime-unreadable',text:'读不到 Clash 正在使用的配置，无法确认规则是否生效'});
  else{
   if(runtime.loaded===false)warnings.push({code:'reload',text:'规则已写入，等待在 Clash 里重新加载订阅'});
   if(runtime.tun===false)warnings.push({code:'tun-off',text:'日常 Clash 的 TUN 没有打开，这些工具会直接用你的真实网络'});
   if(runtime.mode!=='rule')warnings.push({code:'mode',text:'Clash 不是“规则”模式，按程序分流不会生效'});
   if(runtime.findProcessMode==='off')warnings.push({code:'process-off',text:'Clash 关闭了进程识别（find-process-mode: off），规则不会命中'});
  }
 }
 for(const r of hook.routes){const e=envs.find(x=>x.environment===r.env);
  if(!e)warnings.push({code:'env-missing',app:r.app,text:'绑定的环境已不存在，这个工具现在无法联网'});
  else if(e.guardPort!==r.port)warnings.push({code:'port-changed',app:r.app,text:'环境端口已变化，请重新保存'});
  else if(e.guard!=='running')warnings.push({code:'guard-stopped',app:r.app,text:(e.kind==='exit'?'专用出口“'+e.label+'”已停止':'“'+e.label+'”的后台保护没有运行')+'，'+(APPS.find(a=>a.id===r.app)?.title||r.app)+' 现在无法联网'});}
 for(const t of toolRows)if(t.unmatchedCli.length&&hook.routes.some(r=>r.app===t.id))warnings.push({code:'stray-cli',app:t.id,text:'另有 '+t.title+' 程序不在 App 里，它不会被接管：'+t.unmatchedCli.join('、')});
 if(hook.error)warnings.push({code:'hook-invalid',text:hook.error});
 return {schema:1,apps:toolRows,environments:envs,clients:rows.map(r=>({id:r.id,title:r.title,live:Boolean(r.sockets?.length)})),client:row?.id||null,clientTitle:row?.title||null,clientError:pickError,script:hook.script,routes:hook.routes,runtime,warnings,covered:hook.routes.length>0&&runtime?.readable===true&&runtime.loaded===true&&runtime.tun===true&&runtime.mode==='rule'&&runtime.findProcessMode!=='off'&&!warnings.some(w=>['env-missing','port-changed','guard-stopped','hook-invalid'].includes(w.code))};
}

// ---- plan / apply --------------------------------------------------------
function plansDir(){return path.join(root(),'plans');}
function plan(input,dd={}){
 const d=deps(dd);
 if(!input||typeof input!=='object'||typeof input.apps!=='object')throw Error('请选择要接管的工具');
 const toolRows=apps(d),envs=environments(d),selection={ports:{}};
 for(const a of APPS){const env=input.apps[a.id];if(env===undefined||env===null||env==='')continue;
  if(typeof env!=='string')throw Error('环境选择无效');const e=envs.find(x=>x.environment===env);
  if(!e)throw Error('没有找到所选环境');if(!e.eligible)throw Error('“'+e.label+'”'+e.reason);
  selection[a.id]=env;selection.ports[env]=e.guardPort;}
 const routes=routesFor(selection,toolRows);
 const row=pickClient(clientsFor(d),input.client);
 const setup=require('./clash-setup.cjs');let built;
 if(routes.length)built=setup.build({hookName:HOOK,hookLabel:HOOK_LABEL,proxyClient:row.id},[row]);
 else{const h=currentHook(row);if(!h.script||!h.routes.length)return {id:null,changed:false,message:'当前没有接管任何工具'};
  const text=fs.readFileSync(h.script,'utf8');built={script:h.script,directory:row.directories.find(dir=>h.script.startsWith(dir+path.sep)),operations:[],checks:[{file:h.script,hash:cfg.hash(text)}],requiresClientRestart:false,mode:'reuse'};}
 const scriptOp=built.operations.find(o=>o.path===built.script),before=scriptOp?scriptOp.after:fs.readFileSync(built.script,'utf8');
 const previous=findBlock(before),after=withBlock(before,routes);
 if(routes.length){selfTest(routes);new vm.Script(after);}
 const operations=built.operations.filter(o=>o.path!==built.script).map(o=>({path:o.path,kind:o.kind,before:o.before,after:o.after,beforeHash:o.beforeHash,clientAppPath:row.appPath}));
 const original=scriptOp?scriptOp.before:before;
 if(original!==after||scriptOp)operations.push({path:built.script,kind:'script',before:original,after,beforeHash:original===null?null:cfg.hash(original)});
 if(!operations.length)return {id:null,changed:false,message:'规则已经是这个设置，不需要修改'};
 const id=d.now()+'-'+crypto.randomBytes(4).toString('hex');
 const p={schema:1,id,createdAt:d.now(),client:row.id,clientTitle:row.title,clientAppPath:row.appPath,directory:built.directory,script:built.script,mode:built.mode,requiresClientRestart:built.requiresClientRestart,checks:built.checks,operations,routes,previousRoutes:previous?.data.routes||[]};
 cfg.writeJSON(path.join(plansDir(),id+'.json'),p);
 return summary(p);
}
function summary(p){
 const tools=r=>r.map(x=>(APPS.find(a=>a.id===x.app)?.title||x.app)+' → '+x.env);
 return {id:p.id,changed:true,client:p.client,clientTitle:p.clientTitle,script:p.script,mode:p.mode,requiresClientRestart:p.requiresClientRestart,requiresClashReload:true,routes:p.routes,before:tools(p.previousRoutes),after:tools(p.routes),rules:rules(p.routes),proxies:proxies(p.routes),changes:p.operations.map(o=>({path:o.path,kind:o.kind,action:o.before===null?'create':'update'})),
  message:p.routes.length?(p.requiresClientRestart?'会为当前订阅新建一个“CC Care · 其他 AI 工具”扩展，并在最前面加入应用出口规则。':'会在当前订阅已有的扩展末尾加入 CC Care 应用出口规则，原有内容保留。'):'会移除 CC Care 应用出口规则，扩展里的其他内容保留。'};
}
function apply(id,dd={}){
 const d=deps(dd);if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('请先预览应用出口规则');
 const file=path.join(plansDir(),id+'.json');if(!fs.existsSync(file))throw Error('预览已失效，请重新预览');
 const p=cfg.readJSON(file);
 if(d.now()-p.createdAt>PLAN_TTL){fs.rmSync(file,{force:true});throw Error('预览已超过 30 分钟，请重新预览');}
 const row=clientsFor(d).find(r=>r.id===p.client);if(!row||!row.directories.includes(p.directory))throw Error('Clash 安装目录已改变，请重新预览');
 for(const f of [...p.checks.map(c=>c.file),...p.operations.map(o=>o.path)]){if(!f.startsWith(p.directory+path.sep))throw Error('写入位置超出所选 Clash 目录');if(fs.existsSync(f)&&fs.lstatSync(f).isSymbolicLink())throw Error('写入位置不能是符号链接');}
 for(const c of p.checks)if(!fs.existsSync(c.file)||cfg.hash(fs.readFileSync(c.file))!==c.hash)throw Error('预览后 Clash 的文件已改变，请重新预览；没有覆盖新改动');
 for(const o of p.operations){const cur=fs.existsSync(o.path)?cfg.hash(fs.readFileSync(o.path)):null;if(cur!==o.beforeHash)throw Error('预览后 Clash 的文件已改变，请重新预览；没有覆盖新改动');}
 if(p.requiresClientRestart&&d.clientRunning({appPath:p.clientAppPath}))throw Error('第一次接入需要先从菜单栏完全退出 '+p.clientTitle+'（只关窗口不算），再点应用；应用后重新打开它');
 // A new hook registration rewrites the client's subscription records: keep the full private baseline first (clash-setup rule).
 const snapshot=p.operations.some(o=>o.kind==='client-registration')?d.snapshot(p.client,{rows:[row]}).id:null;
 const backup=path.join(root(),'backups',id+'.json');
 cfg.writeJSON(backup,{schema:1,id,at:new Date(d.now()).toISOString(),files:p.operations.map(o=>({path:o.path,before:o.before}))});
 const done=[];
 const modes=new Map(p.operations.map(o=>[o.path,fs.existsSync(o.path)?fs.statSync(o.path).mode&0o777:0o644]));
 try{for(const o of p.operations){cfg.atomic(o.path,o.after,modes.get(o.path));done.push(o);}}
 catch(e){for(const o of done.reverse()){if(o.before===null)fs.rmSync(o.path,{force:true});else cfg.atomic(o.path,o.before,modes.get(o.path));}throw e;}
 fs.rmSync(file,{force:true});
 return {...summary(p),applied:true,backup,...(snapshot?{clientSnapshot:snapshot}:{}),reload:reloadHint(p.client)};
}
function reloadHint(client){return client==='party'?'在 Clash Party 的“内核设置”里点“重启内核”':'在 Clash Verge 的“订阅”页，对当前订阅点“使用”（重新激活）';}

// Every tool route written into any installed client's current hook (used to refuse
// removing an exit that a tool still uses).
function currentRoutes(dd={}){const d=deps(dd);return clientsFor(d).flatMap(r=>{try{return currentHook(r).routes;}catch{return [];}});}
module.exports={APPS,currentRoutes,status,plan,apply,block,findBlock,withBlock,rules,proxies,pattern,reloadHint,BEGIN,END};
