'use strict';
// Admission across independent launchers: one environment at a time, except that
// independent environments (below) may run side by side. This is a session
// coordinator, not a network firewall or a substitute for route validation.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
const nativeExec=cp.execFileSync.bind(cp);
const roles=new Set(['cli','cli-child','guard','service-start','vscode-launch','vscode-window','browser-launch','browser']);
// Claude CLI sessions (terminal or a local host such as Cindy) also hold region
// leases (`claude`, `claude-child`, `privacy-process`) when exit-IP protection
// and verified privacy are active. For maintenance runs that keep the exact same
// fixed final exit, country and Guard port (App update, transit refresh, dev
// acceleration), running `strict-container` sessions may also stay alive while
// Guard restarts (fail-closed: no external NIC, traffic pauses until Guard is
// back). Editors, browsers, Guard, private-engine and unknown sessions always block.
const cliSessionKinds=new Set(['cli','cli-child','claude','claude-child','privacy-process']);
const sameExitCliSessionKinds=new Set([...cliSessionKinds,'strict-container']);
function hasNonCliBlocker(observed,{allowContainerSessions=false}={}){
 if(!observed||observed.serviceLoaded)return true;
 if(!observed.busy)return false;
 if(!Array.isArray(observed.sessions)||!observed.sessions.length)return true;
 const allowed=allowContainerSessions?sameExitCliSessionKinds:cliSessionKinds;
 return observed.sessions.some(s=>!allowed.has(s?.kind));
}
// Names what still blocks, so a refusal never suggests closing CLI sessions
// (a terminal or Cindy) that never block.
function nonCliBlockerReasons(observed,{allowContainerSessions=false}={}){
 if(!observed)return '无法读取此环境的会话状态';
 const allowed=allowContainerSessions?sameExitCliSessionKinds:cliSessionKinds;
 const reasons=new Set();
 if(observed.serviceLoaded)reasons.add('此环境的后台仍已加载');
 for(const s of Array.isArray(observed.sessions)?observed.sessions:[])if(!allowed.has(s?.kind))reasons.add(String(s?.reason||'未知会话'));
 if(!reasons.size&&observed.busy)reasons.add('此环境的会话状态无法确认');
 return [...reasons].join('；');
}
const base=()=>path.join(cfg.home(),'environment-sessions');
// A local host (e.g. Cindy) names itself through CAC_CLIENT so blockers can say
// whose session holds the environment. Display only; never used for admission.
const clientName=v=>typeof v==='string'&&/^[A-Za-z][A-Za-z0-9 ._-]{0,31}$/.test(v)?v:undefined;
const clientReason=client=>`${client} 中仍有使用此环境的 Claude 任务。停止此环境的后台保护后，${client} 会在任务空闲时自动释放；正在执行的任务结束后释放。`;
let held=null;
function alive(pid){if(!Number.isSafeInteger(pid)||pid<=0||pid>2147483647)throw Error('Invalid environment session PID');try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw Error('无法确认环境进程是否已退出');}}
function birth(pid){return require('./region.cjs').birth(pid);}
function read(file){io.safe(file);const s=fs.lstatSync(file);if(!s.isFile()||(require('./platform/posix.cjs').mode(s)&0o077)||s.size>16384)throw Error('环境会话记录的权限或格式异常');return JSON.parse(fs.readFileSync(file,'utf8'));}
function state(record,deps={}){
 if(!record||record.schema!==1||!Number.isSafeInteger(record.pid)||record.pid<=0||typeof record.birth!=='string'||!record.birth)throw Error('环境会话记录无效');
 if(record.birth.startsWith('proc-start:')&&!/^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/.test(record.birth))throw Error('环境会话启动身份格式无效');
 const actual=(deps.birth||birth)(record.pid);
 if(actual!=null&&(typeof actual!=='string'||actual.startsWith('proc-start:')&&!/^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/.test(actual)))throw Error('环境进程启动身份无法确认');
 if(actual===record.birth)return 'alive';
 // Old source checkouts used ps lstart; distributed runtimes use libproc.
 // Different formats cannot prove that a live PID has been reused.
 if(actual&&actual.startsWith('proc-start:')===record.birth.startsWith('proc-start:'))return 'reused';
 return (deps.alive||alive)(record.pid)?'unknown':'dead';
}
function withLock(fn){
 const dir=base(),lock=path.join(dir,'mutation.lock');
 if(held){if(held!==lock)throw Error('Cannot switch CAC_HOME inside an environment transaction');return fn();}
 io.mkdir(dir);
 const token=process.pid+'-'+crypto.randomBytes(12).toString('hex'),name='owner-'+token+'.json',stage=path.join(dir,'.lock-'+token);
 const started=birth(process.pid);if(!started)throw Error('无法核验当前环境操作进程，已停止');
 fs.mkdirSync(stage,{mode:0o700});fs.writeFileSync(path.join(stage,name),JSON.stringify({schema:1,pid:process.pid,birth:started}),{mode:0o600,flag:'wx'});
 let acquired=false,waitStart=Date.now(),waitedIters=0;
 try{
  for(let i=0;i<150;i++){
   io.safe(lock);
   if(!fs.existsSync(lock)){try{fs.renameSync(stage,lock);acquired=true;waitedIters=i;break;}catch(e){if(!['EEXIST','ENOTEMPTY','ENOENT'].includes(e.code))throw e;}}
   else{
    if(!fs.lstatSync(lock).isDirectory())throw Error('环境操作锁异常，请先排查');
    const names=fs.readdirSync(lock);
    if(names.length===1&&/^owner-\d+-[a-f0-9]{24}\.json$/.test(names[0])){
     const file=path.join(lock,names[0]);let record;try{record=read(file);}catch(e){if(e.code==='ENOENT')continue;throw e;}
     const live=state(record);
     if(live==='dead'||live==='reused'){
      try{if(JSON.stringify(read(file))!==JSON.stringify(record))continue;fs.unlinkSync(file);fs.rmdirSync(lock);}catch(e){if(!['ENOENT','ENOTEMPTY'].includes(e.code))throw e;}continue;
     }
     if(live==='unknown')throw Error('无法确认环境操作锁的进程归属，请先排查');
    }else if(names.length)throw Error('环境操作锁包含无法识别的记录，请先排查');
    else{
     // A process may exit between unlinking its immutable owner and rmdir.
     // Only an empty directory can be reclaimed; a competing owner wins.
     try{fs.rmdirSync(lock);}catch(e){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(e.code))throw e;}continue;
    }
   }
   Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
  }
  const waitedMs=Date.now()-waitStart;
  if(!acquired){require('./diagnostic-timeline.cjs').record(null,{stage:'lock-wait',serviceId:'mutation-lock',durationMs:waitedMs,ok:false,code:'lock-timeout'});throw Error('另一项环境操作正在进行，请稍后重试');}
  if(waitedIters>0||waitedMs>=15)require('./diagnostic-timeline.cjs').record(null,{stage:'lock-wait',serviceId:'mutation-lock',durationMs:waitedMs,ok:true});
  held=lock;return fn();
 }finally{
  held=null;
  if(acquired){try{fs.unlinkSync(path.join(lock,name));fs.rmdirSync(lock);}catch(e){if(e.code!=='ENOENT')throw e;}}
  else if(fs.existsSync(stage)){fs.unlinkSync(path.join(stage,name));fs.rmdirSync(stage);}
 }
}
function leases(deps={}){
 const dir=path.join(base(),'leases');io.safe(dir);if(!fs.existsSync(dir))return [];
 const names=fs.readdirSync(dir);if(names.length>2048)throw Error('环境会话记录过多，请先排查');
 const result=[];
 for(const name of names){
  if(!/^\d+-[a-f0-9]{24}\.json$/.test(name))throw Error('存在无法识别的环境会话记录');
  const file=path.join(dir,name);let r;
  try{r=read(file);}catch(e){if(e.code==='ENOENT')continue;throw e;}
  cfg.name(r.environment);if(!roles.has(r.role)||!name.startsWith(r.pid+'-'))throw Error('环境会话归属无效');
  result.push({...r,file,state:state(r,deps)});
 }
 return result;
}
function names(){
 const dir=path.join(cfg.home(),'envs');io.safe(dir);if(!fs.existsSync(dir))return [];
 const all=fs.readdirSync(dir).filter(n=>/^[a-zA-Z0-9_-]{1,64}$/.test(n));if(all.length>512)throw Error('环境数量超过检查上限');return all;
}
function processes(){
 try{return nativeExec('/bin/ps',['-axo','pid=,command='],{encoding:'utf8',timeout:3000,maxBuffer:8*1024*1024,env:{PATH:'/usr/bin:/bin',TZ:'UTC',LANG:'C',LC_ALL:'C'},stdio:['ignore','pipe','pipe']}).split('\n').map(line=>{const m=line.match(/^\s*(\d+)\s+(.+)$/);return m?{pid:Number(m[1]),command:m[2]}:null;}).filter(Boolean);}catch{return null;}
}
function serviceInfo(n){
 if(process.platform==='win32'){const st=require('./platform/service.cjs').readWinServiceState(n);return {loaded:st.loaded,running:st.running,pid:st.pid};}
 if(process.platform!=='darwin')return {loaded:false,running:false,pid:null};
 const label='local.cac.guard.'+n;
 try{const out=nativeExec('/bin/launchctl',['print',`gui/${require('./platform/posix.cjs').uid()}/${label}`],{encoding:'utf8',timeout:3000,stdio:['ignore','pipe','pipe']});return {loaded:true,running:/^\s*state = running\s*$/m.test(out),pid:Number(out.match(/^\s*pid = ([0-9]+)\s*$/m)?.[1])||null};}
 catch(e){const error=String(e.stderr||'');if(e.status>0&&!e.signal&&!e.killed&&error.includes(`Could not find service "${label}" in domain for user gui: ${require('./platform/posix.cjs').uid()}`))return {loaded:false,running:false,pid:null};throw Error('无法确认此环境的后台是否已停止');}
}
function ownEditor(command,n){const user=path.join(cfg.envDir(n),'vscode','user-data');return /^\/[^\n"']+\.app\/Contents\/(?:MacOS\/(?:Code|Electron) |Frameworks\/Code Helper[^\n]*\/Contents\/MacOS\/Code Helper)/.test(command)&&!command.split('.app/Contents/')[0].includes(' -')&&(command.includes('--user-data-dir '+user+' ')||command.endsWith('--user-data-dir '+user)||command.includes('--user-data-dir='+user+' ')||command.endsWith('--user-data-dir='+user));}
function inspect(n,deps={}){
 cfg.name(n);const dir=cfg.envDir(n);io.safe(dir);const result={environment:n,busy:false,sessions:[],serviceLoaded:false};
 const add=(kind,reason,pid,extra)=>{if(!result.sessions.some(r=>r.kind===kind&&r.pid===pid&&r.action===extra?.action))result.sessions.push({kind,reason,...(pid?{pid}:{}),...(extra||{}),canClose:false});};
 const global=deps.leases||leases(deps);
 const clients=new Map();
 for(const r of global.filter(r=>r.environment===n))if(['alive','unknown'].includes(r.state)){const client=clientName(r.client);if(client)clients.set(r.pid,client);add(r.state==='unknown'?'unknown':r.role,r.state==='unknown'?'无法确认此环境会话是否已退出':client?clientReason(client):'此环境仍有专用会话运行',r.pid);}
 let c=null;
 if(fs.existsSync(path.join(dir,'managed.json'))){try{c=require('./environment-delete.cjs').state(n)?.state==='deleting'?cfg.validate(cfg.readJSON(path.join(dir,'managed.json'))):cfg.load(n);}catch{add('unknown','无法读取此环境的设置，不能确认其运行状态');}}
 if(c?.mode==='guarded'||fs.existsSync(path.join(require('node:os').homedir(),'Library','LaunchAgents','local.cac.guard.'+n+'.plist'))){
  try{const s=(deps.serviceInfo||serviceInfo)(n);result.serviceLoaded=!!s.loaded;if(s.loaded)add('guard-service','此环境的后台仍已加载，请先停止后台保护',s.pid);}catch{add('unknown','无法确认此环境的后台是否已停止');}
 }
 const ps=Object.hasOwn(deps,'processes')?deps.processes:processes();
 for(const p of ps||[])if(ownEditor(p.command,n))add('vscode','此环境的专用 VSCode 尚未退出',p.pid);
 const records=[['vscode','vscode/host-status.json'],['browser','login-browser/process.json'],['private-engine','private-engine/process.json'],['guard','guard-status.json']];
 for(const [kind,relative]of records){const file=path.join(dir,relative);if(!fs.existsSync(file))continue;
  let r;try{r=read(file);}catch{add('unknown','此环境的运行记录异常，请先排查');continue;}
  if(kind==='vscode'&&r.stopped===true)continue;
  if(!Number.isSafeInteger(r.pid)||r.pid<=0){if(kind!=='guard')add('unknown','此环境的进程记录无法确认');continue;}
  // EPERM from kill(pid, 0) is not identity evidence. Compare the recorded
  // start instant first: the PID may now belong to a protected system process.
  if(r.birth){let live;try{live=state({schema:1,pid:r.pid,birth:r.birth},deps);}catch{live='unknown';}if(live==='reused'||live==='dead')continue;add(live==='alive'?kind:'unknown',live==='alive'?'此环境仍有专用程序运行':'无法确认此环境进程的启动身份',r.pid);continue;}
  let exists;try{exists=(deps.alive||alive)(r.pid);}catch{add('unknown','无法确认此环境进程是否已退出',r.pid);continue;}if(!exists)continue;
  let proc=ps?.find(p=>p.pid===r.pid);
  // Windows has no process listing here: read this one PID's command line.
  if(!ps&&process.platform==='win32'){try{proc={pid:r.pid,command:require('./platform/process.cjs').processCommand(r.pid)};}catch{add('unknown','无法确认此环境的进程归属',r.pid);continue;}}
  else if(!ps){add('unknown','无法确认此环境的进程归属',r.pid);continue;}
  if(!proc)continue;
  const owned=kind==='vscode'?ownEditor(proc.command,n):kind==='private-engine'?proc.command.includes(' -d '+path.join(dir,'private-engine')+' '):kind==='guard'?proc.command.includes(' guard serve --env '+n):proc.command.includes(' --profile '+path.join(dir,'login-browser','profile'));
  if(owned)add(kind,'此环境仍有专用程序运行',r.pid);
 }
 // Region leases cover older compiled Claude children, including when their
 // launcher has crashed. Never delete or rewrite them during inspection.
 const regionDir=path.join(dir,'region','sessions');io.safe(regionDir);
 if(fs.existsSync(regionDir))for(const name of fs.readdirSync(regionDir)){
  try{if(!/^\d+-[a-f0-9]{24}\.json$/.test(name))throw Error();let r;try{r=read(path.join(regionDir,name));}catch(e){if(e.code==='ENOENT')continue;throw e;}const s=state(r,deps);if(['alive','unknown'].includes(s))add(s==='unknown'?'unknown':r.role||'cli',s==='unknown'?'此环境的会话启动身份无法确认':clients.has(r.pid)?clientReason(clients.get(r.pid)):'此环境仍有受管会话运行',r.pid);}catch{add('unknown','此环境的会话启动身份无法确认');}
 }
 try{for(const row of (deps.strictSessions||require('./strict-container.cjs').sessionStatus)(n))add(row.kind,row.reason,undefined,row.action?{action:row.action}:undefined);}catch{add('unknown','隔离容器状态无法核对，请打开原容器软件后检查');}
 result.busy=result.sessions.length>0;return result;
}
// Dedicated Firefox records outlive crashes. Read-only inspection ignores a
// positively reused/dead record but must never delete it; this runs only under
// the environment mutation lock (acquire) and removes exactly such records, so
// a later identity-read failure cannot turn them back into blockers. Records
// with a launch in progress, of an environment being deleted, without a native
// start instant, or that change while being checked are left untouched.
function reapBrowserRecords(deps={}){
 if(!held)throw Error('Browser record cleanup requires the environment lock');
 const reaped=[];
 for(const n of deps.names||names()){
  const dir=path.join(cfg.envDir(n),'login-browser'),file=path.join(dir,'process.json');
  try{
   io.safe(dir);if(!fs.existsSync(file)||fs.existsSync(path.join(dir,'launch.lock')))continue;
   if(require('./environment-delete.cjs').state(n))continue;
   const before=fs.readFileSync(file,'utf8'),r=read(file);
   if(typeof r.birth!=='string'||!/^proc-start:[1-9][0-9]*:(?:0|[1-9][0-9]{0,5})$/.test(r.birth))continue;
   if(!['reused','dead'].includes(state({schema:1,pid:r.pid,birth:r.birth},deps)))continue;
   if(fs.existsSync(path.join(dir,'launch.lock'))||fs.readFileSync(file,'utf8')!==before)continue;
   io.unlink(file);reaped.push(n);
  }catch{continue;}
 }
 return reaped;
}
// Independent environments own their whole network path: a private Mihomo bound
// to a physical interface with its own ports, controller socket and DNS, and no
// system TUN, Clash client binding, global DNS policy or developer bypass. Two of
// them share no route, DNS or proxy-client state, so they may run at the same
// time (2026-11, user decision for hosts such as Cindy). Anything shared or
// unreadable keeps one-environment admission.
function independent(n){
 try{const c=cfg.load(n);return c.mode==='guarded'&&c.engine?.kind==='private-mihomo'&&c.requireTun===false&&!c.networkPolicy&&!c.proxyClientBinding&&!c.rulesHostSuffixes?.length;}
 catch{return false;}
}
function switchCheck(target,deps={}){
 cfg.name(target);const toolExit=n=>require('./tool-exits.cjs').is(n);
 // Tool exits are not Claude environments: they never open Claude, so they neither wait for nor block one.
 if(toolExit(target))return {environment:target,allowed:true,blockers:[]};
 const blockers=[];const all=deps.names||names();let global;
 const parallel=deps.independent||independent,targetIndependent=parallel(target);
 const observedProcesses=Object.hasOwn(deps,'processes')?deps.processes:processes();
 try{global=deps.leases||leases(deps);}catch{global=[];blockers.push({environment:'unknown',kind:'unknown',reason:'环境会话记录无法确认，请先排查'});}
 for(const n of new Set([...all,...global.map(r=>r.environment)])){if(n===target||toolExit(n)||targetIndependent&&parallel(n))continue;try{const r=inspect(n,{...deps,leases:global,processes:observedProcesses});for(const s of r.sessions)blockers.push({environment:n,...s});}catch{blockers.push({environment:n,kind:'unknown',reason:'无法确认此环境是否已退出'});}}
 return {environment:target,allowed:blockers.length===0,blockers};
}
function acquire(c,{role='cli',pid=process.pid}={},deps={}){
 cfg.name(c.name);if(!roles.has(role))throw Error('Invalid environment session role');
 return withLock(()=>{
  require('./environments.cjs').assertUsable(c.name);
  reapBrowserRecords(deps);
  const check=switchCheck(c.name,deps);if(!check.allowed){const first=check.blockers[0];throw Error(`请先退出环境“${first.environment}”的专用窗口并停止其后台保护，再使用另一环境。${first.reason}`);}
  const started=(deps.birth||birth)(pid);if(!started)throw Error('无法核验专用会话进程，已停止启动');
  const dir=path.join(base(),'leases');io.mkdir(dir);
  // Clean only positively dead/reused immutable records while holding the lock.
  for(const r of leases(deps))if(['dead','reused'].includes(r.state))fs.unlinkSync(r.file);
  const token=pid+'-'+crypto.randomBytes(12).toString('hex'),file=path.join(dir,token+'.json'),stage=path.join(base(),'.session-'+token);
  const client=clientName(process.env.CAC_CLIENT);
  io.safe(stage);
  try{fs.writeFileSync(stage,JSON.stringify({schema:1,environment:c.name,pid,birth:started,role,...(client?{client}:{})})+'\n',{mode:0o600,flag:'wx'});io.rename(stage,file);}finally{if(fs.existsSync(stage))io.unlink(stage);}
  let released=false;return ()=>{if(released)return;withLock(()=>{if(fs.existsSync(file)){const r=read(file);if(r.environment!==c.name||r.pid!==pid||r.birth!==started||r.role!==role)throw Error('环境会话记录发生变化，已保留现场');fs.unlinkSync(file);}released=true;});};
 });
}
module.exports={inspect,switchCheck,acquire,withLock,ownEditor,reapBrowserRecords,independent,hasNonCliBlocker,nonCliBlockerReasons};
