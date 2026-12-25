'use strict';
// Helpers for moving an environment to the isolated container. plan() is
// read-only: it never starts a container runtime or writes, and reports only
// names, counts and the project paths the caller passed. Removing the old Mac
// Keychain login is a separate previewed step, allowed only once the backend is
// the container so that no native entry can use that item again.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs'),strict=require('./strict-container.cjs'),credentials=require('./environment-credentials.cjs');
const TTL=15*60*1000,MAX_ITEMS=20;
// null when absent; anything that is not a bounded plain file throws.
function readPlain(file,max,check){
 let st;try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR')return null;throw e;}
 if(!st.isFile()||st.size>max||(check&&!check(st)))throw Error('unsafe file');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);try{return fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
}
const object=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
function claudeJSON(configDir,name){
 const file=path.join(configDir,name);io.safe(file);
 const text=readPlain(file,2*1024*1024,st=>st.nlink===1&&(require('./platform/posix.cjs').mode(st)&0o022)===0);
 if(text===null)return {};const value=JSON.parse(text);if(object(value)!==value)throw Error('unsafe file');return value;
}
function configImpacts(configDir){
 const names=new Set();let unknown=false,hooks=0;
 const servers=value=>{for(const [name,server]of Object.entries(object(value))){const type=object(server).type;if(type===undefined||type==='stdio')names.add(/^[A-Za-z0-9._ -]+$/.test(name)?name.slice(0,64):'(unnamed)');}};
 try{const meta=claudeJSON(configDir,'.claude.json');servers(meta.mcpServers);for(const project of Object.values(object(meta.projects)))servers(object(project).mcpServers);}catch{unknown=true;}
 try{const settings=claudeJSON(configDir,'settings.json');servers(settings.mcpServers);
  for(const groups of Object.values(object(settings.hooks)))for(const group of Array.isArray(groups)?groups:[])for(const hook of Array.isArray(group?.hooks)?group.hooks:[])if(hook?.type==='command')hooks++;
 }catch{unknown=true;}
 return [...[...names].slice(0,MAX_ITEMS).map(detail=>({kind:'mcp-stdio',detail})),...(unknown?[{kind:'mcp-unknown'}]:[]),...(hooks?[{kind:'hooks',detail:String(hooks)}]:[])];
}
// Reads only <project>/.git/config, following a one-line "gitdir:" file once.
function sshRemote(project){
 try{
  let git=path.join(project,'.git');const st=fs.lstatSync(git);
  if(st.isFile()){const m=/^gitdir: ([^\r\n]+)\r?\n?$/.exec(readPlain(git,4096)||'');if(!m)return false;git=path.resolve(project,m[1]);}
  else if(!st.isDirectory())return false;
  return /^[ \t]*url[ \t]*=[ \t]*"?(?:git@|ssh:\/\/)/m.test(readPlain(path.join(git,'config'),256*1024)||'');
 }catch{return false;}
}
function projectImpacts(projects){
 const out=[],real=p=>{try{return fs.realpathSync(p);}catch{return null;}},home=real(os.homedir())||os.homedir();
 for(const detail of [...new Set((Array.isArray(projects)?projects:[]).filter(p=>typeof p==='string'&&path.isAbsolute(p)&&!p.includes('\0')))].slice(0,MAX_ITEMS)){
  const target=real(detail);if(!target)continue;
  if(target===home){out.push({kind:'home-folder',detail});continue;}
  if(strict.forbiddenMount(target)||strict.forbiddenMount(detail)){out.push({kind:'forbidden-folder',detail});continue;}
  if(sshRemote(target))out.push({kind:'ssh-remote',detail});
 }
 return out;
}
function runtime(n,configured,deps){
 try{const s=(deps.strictStatus||strict.status)(configured?{environment:n}:{});return {available:!!s.available,imageReady:!!s.imageReady,...(s.context?{context:s.context}:{}),reason:s.reason||'',claudeVersion:s.claudeVersion,...(s.claudeBinaryReady===undefined?{}:{claudeBinaryReady:s.claudeBinaryReady})};}
 catch(e){return {available:false,imageReady:false,reason:e.message};}
}
function panel(deps){
 const version=deps.panelVersion!==undefined?deps.panelVersion:require('./program-catalog.cjs').containerPanelRecommended;
 if(!version)return null;
 try{return {version,ready:!!(deps.extensionStatus||require('./extension-installer.cjs').status)({},version).ready};}catch{return {version,ready:false};}
}
function target(n){
 cfg.name(n);if(require('./tool-exits.cjs').is(n))throw Error('专用出口不能运行 Claude');
 require('./environments.cjs').assertUsable(n);
}
function plan(n,{projects=[]}={},deps={}){
 target(n);
 const backend=strict.backend(n),configured=fs.existsSync(path.join(cfg.envDir(n),'managed.json')),c=configured?cfg.load(n):null;
 let legacyVolume=false;
 if(backend==='native')try{legacyVolume=strict.state(n).contexts.length>0;}catch{legacyVolume=null;}
 let nativeAccount=null;if(c)try{nativeAccount=require('./accounts.cjs').saved(c);}catch{}
 let vz=null;try{vz=(deps.vzStatus||require('./vz-runtime.cjs').status)({probeLive:false});}catch{}
 return {environment:n,backend,configured,runtime:runtime(n,configured,deps),vz,panel:panel(deps),
  impacts:[...configImpacts(c?.configDir||path.join(cfg.envDir(n),'.claude')),...projectImpacts(projects)],legacyVolume,nativeAccount};
}
function removable(n){
 target(n);
 if(strict.backend(n)!=='container')throw Error('这个环境仍在本机运行 Claude，请先改为隔离容器，再删除本机登录条目');
 if(!fs.existsSync(path.join(cfg.envDir(n),'managed.json')))throw Error('这个环境尚未完成设置，没有可核对的受管凭据命名空间');
 const c=cfg.load(n);
 if(c.mode!=='guarded'||c.configDir!==path.join(cfg.envDir(n),'.claude'))throw Error('这个环境没有可核对的受管凭据命名空间，系统钥匙串保留');
}
function loginRemovePlan(n,deps={}){
 removable(n);const preview=credentials.planContract(n,deps);
 return {...preview,expiresAt:(deps.now||Date.now)()+TTL,summary:{...credentials.summary(preview),label:'删除这个环境在本机钥匙串中的旧 Claude Code 登录条目；不创建凭据备份'}};
}
function loginRemoveApply(input,deps={}){
 const n=cfg.name(input?.env),preview=input.plan;
 // The same lock as backend changes and session admission.
 return (deps.withLock||require('./environment-sessions.cjs').withLock)(()=>{
  const time=(deps.now||Date.now)();
  if(!preview||!Number.isSafeInteger(preview.expiresAt)||time>=preview.expiresAt||preview.expiresAt-time>TTL)throw Error('凭据删除预览已过期，请重新预览');
  removable(n);
  // A session started before the switch may still be writing this item.
  const sessions=(deps.inspect||require('./environment-sessions.cjs').inspect)(n);
  if(sessions.sessions.some(s=>!['guard-service','guard','private-engine'].includes(s.kind)))throw Error('请先退出这个环境的 Claude 命令行、专用 VSCode 和 Firefox，再删除本机登录条目');
  return credentials.remove(n,preview,deps);
 });
}
// Move the native client's state out of the directory mounted by Linux. Keep
// project transcripts, settings and the CC Care account binding in place.
function resetNativeClient(c,n,deps){
 if(c&&c.configDir!==path.join(cfg.envDir(n),'.claude'))throw Error('升级只支持这个环境自己的 Claude 资料目录');
 const login=c&&path.join(c.configDir,'.credentials.json');
 const entries=[],deviceKeys=c?credentials.deviceKeyFiles(n):[];
 if(c){
  for(const relative of ['','backups']){
   const dir=path.join(c.configDir,relative);
   io.safe(dir);
   if(!fs.existsSync(dir))continue;
   for(const name of fs.readdirSync(dir)){
    const meta=name==='.claude.json'&&!relative||/^\.claude\.json\.(?:backup|bak)(?:\.\d+)?$/.test(name);
    if(meta)entries.push({dir,relative,name});
   }
  }
 }
 for(const file of [...entries.map(e=>path.join(e.dir,e.name)),login].filter(Boolean)){
  io.safe(file);
  if(fs.existsSync(file)&&!fs.lstatSync(file).isFile())throw Error('旧 Claude 客户端资料类型无法核对');
 }
 strict.resetForNativeUpgrade(n,{...deps,withLock:fn=>fn()});
 if(entries.length){
  const archive=path.join(cfg.envDir(n),'strict','native-client-archive');
  io.mkdir(archive);
  const target=fs.mkdtempSync(path.join(archive,'migration-'));
  for(const e of entries){
   const file=path.join(e.dir,e.name),dest=path.join(target,e.relative);
   io.mkdir(dest);
   fs.chmodSync(file,0o600);
   io.rename(file,path.join(dest,e.name));
  }
 }
 for(const file of deviceKeys)io.unlink(file);
 if(login&&fs.existsSync(login))io.unlink(login);
}
// Serialize the switch with launch admission. A scheduled task that starts
// later goes through the same launcher and sees the committed backend.
function setBackend(env,backend,deps={}){
 const n=cfg.name(env);if(require('./tool-exits.cjs').is(n))throw Error('专用出口不能运行 Claude');
 if(!['native','container'].includes(backend))throw Error('Claude 运行位置只能是 native 或 container');
 require('./environments.cjs').assertUsable(n);
 return (deps.withLock||require('./environment-sessions.cjs').withLock)(()=>{
  if(strict.backend(n)===backend)return {environment:n,backend,changed:false};
  const observed=(deps.inspect||require('./environment-sessions.cjs').inspect)(n);
  if(observed.serviceLoaded)throw Error('请先停止这个环境的后台保护，再更改 Claude 运行位置');
  if(observed.busy||observed.sessions.length)throw Error('请先结束这个环境的所有 Claude CLI 和 Cindy 任务，退出专用 VSCode 和 Firefox，再更改 Claude 运行位置');
  const c=fs.existsSync(path.join(cfg.envDir(n),'managed.json'))?cfg.load(n):null;
  if(backend==='native'&&c&&deps.desktopOneWay)throw Error('已设置的隔离容器环境不能从桌面切回旧模式');
  const release=c?require('./data-access.cjs').acquire(c):()=>{};
  try{
   if(backend==='container')resetNativeClient(c,n,deps);
   return {...(deps.setBackend||strict.setBackend)(n,backend,{withLock:fn=>fn()}),changed:true};
  }finally{release();}
 });
}
module.exports={plan,setBackend,loginRemovePlan,loginRemoveApply};
