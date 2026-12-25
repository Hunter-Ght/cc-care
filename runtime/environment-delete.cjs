'use strict';
// Explicit local deletion. No account/server requests, shared software cleanup,
// secure-erasure claim, or implicit shutdown. A tombstone prevents stale launch
// requests from resurrecting a deleted environment; interrupted work is resumable.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs'),credentials=require('./environment-credentials.cjs');
const base=()=>path.join(cfg.home(),'environment-deletions');
const journal=n=>path.join(base(),cfg.name(n)+'.json');
const planRoot=n=>path.join(base(),'plans',cfg.name(n));
const planFile=(n,id)=>{if(!/^[a-f0-9]{32}$/.test(id||''))throw Error('请重新预览删除范围');return path.join(planRoot(n),id+'.json');};
const stat=f=>{try{return fs.lstatSync(f);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
function readPrivate(f){io.safe(f);const s=fs.lstatSync(f);if(!s.isFile()||(require('./platform/posix.cjs').mode(s)&0o077)||s.size>64*1024*1024)throw Error('删除记录无法安全读取');return cfg.readJSON(f);}
function state(n){const f=journal(n);if(!stat(f))return null;const j=readPrivate(f);if(j.schema!==1||j.environment!==n||!['deleting','deleted'].includes(j.state))throw Error('环境删除记录异常，请先检查');return j;}
function assertAvailable(n){if(state(n))throw Error('这个环境已删除或正在删除，不能重新启动。未完成的删除可在独立环境管理中继续');}
function deletionLock(j,remove=false){
 const f=path.join(cfg.home(),'deployment.lock');if(!stat(f))return;
 io.safe(f);const raw=fs.readFileSync(f,'utf8');
 if(!j||j.state!=='deleting'||raw!==String(j.ownerPid))throw Error('另一项部署未完成，请先在备份与恢复中处理');
 try{process.kill(j.ownerPid,0);throw Error('删除进程仍在运行，请稍后刷新');}catch(e){if(e.code!=='ESRCH')throw e;}
 if(remove){if(fs.readFileSync(f,'utf8')!==raw)throw Error('部署锁已改变，请重新预览');fs.unlinkSync(f);}
}
function idle(n,deps){const s=(deps.sessions||require('./environment-sessions.cjs')).inspect(n);if(s.busy||s.serviceLoaded)throw Error('删除前，请先退出这个环境的专用 VSCode、Firefox 和 Claude 命令行，并停止它的后台保护。可在工作台停止保护后返回');}
function ownedDir(f){io.safe(f);const s=stat(f);if(s&&(!s.isDirectory()||s.uid!==require('./platform/posix.cjs').uid()||(require('./platform/posix.cjs').mode(s)&0o022)))throw Error('环境目录归属或权限异常，未删除资料');return s;}
// Never follow a workspace link. Symlinks are inventoried and unlinked as links;
// foreign owners, devices, mount points and hard-linked files refuse deletion.
function inventory(n){
 const root=cfg.envDir(n),s=ownedDir(root);if(!s)return {digest:null,files:0,bytes:0,entries:[]};
 const entries=[];let files=0,bytes=0;const links=new Map();
 function walk(f,rel){const t=fs.lstatSync(f);if(t.uid!==require('./platform/posix.cjs').uid()||t.dev!==s.dev)throw Error('存在其他用户或挂载目录，未删除资料');
  const row={path:rel,dev:t.dev,ino:t.ino,mode:require('./platform/posix.cjs').mode(t)&0o777};
  if(t.isSymbolicLink()){row.type='link';row.target=fs.readlinkSync(f);files++;}
  else if(t.isDirectory()){row.type='dir';}
  else if(t.isFile()){if(t.nlink>1){const k=t.dev+':'+t.ino,seen=links.get(k)||{nlink:t.nlink,names:new Set(),file:f};seen.names.add(rel);links.set(k,seen);}row.type='file';row.size=t.size;row.hash=io.hashFile(f,{linkedLeaf:t.nlink>1});bytes+=t.size;files++;}
  else throw Error('存在特殊文件，未删除资料');
  entries.push(row);if(entries.length>300000||bytes>80*1024**3)throw Error('环境资料超过单次删除上限，请先清理本地备份');
  if(row.type==='dir')for(const name of fs.readdirSync(f).sort()){if(!rel&&(name==='data-access.lock'||name==='data-access.readers'))continue;walk(path.join(f,name),rel?rel+'/'+name:name);}
 }walk(root,'');
 // FileHistory hard links are deleted like files only when every name is inside this environment.
 for(const seen of links.values()){let now;try{now=fs.lstatSync(seen.file).nlink;}catch{now=-1;}if(seen.names.size!==seen.nlink||now!==seen.nlink)throw Error('存在指向环境外的硬链接，未删除资料');}
 return {digest:cfg.hash(JSON.stringify(entries)),files,bytes,entries};
}
function outside(file,n){return file!==cfg.envDir(n)&&!file.startsWith(cfg.envDir(n)+path.sep);}
function safeExternal(f){
 if(!path.isAbsolute(f)||f.includes('\0'))throw Error('启动入口路径异常');
 // Do not allow a symlink in any ancestor or a foreign/hard-linked target.
 let p=path.parse(f).root;for(const part of f.slice(p.length).split(path.sep).filter(Boolean)){p=path.join(p,part);const s=stat(p);if(s&&(s.isSymbolicLink()||(!s.isDirectory()&&!s.isFile())||s.isFile()&&(s.nlink!==1||s.uid!==require('./platform/posix.cjs').uid())))throw Error('启动入口含链接或归属异常，未修改');}
}
function externalBytes(f){safeExternal(f);const s=stat(f);if(!s)return null;if(!s.isFile()||s.size>16*1024*1024)throw Error('启动入口类型或大小异常');return fs.readFileSync(f,'utf8');}
const digest=v=>v===null?null:cfg.hash(v);
function records(n){
 const result=[];
 for(const category of ['deployments','workflows','workflow-repairs']){
  const dir=path.join(cfg.home(),category);ownedDir(dir);if(!stat(dir))continue;
  const names=fs.readdirSync(dir);if(names.length>20000)throw Error('设置记录过多，请先检查');
  for(const name of names.filter(x=>/^\d+-[a-f0-9]{8}\.json$/.test(x)).sort().reverse()){
   const f=path.join(dir,name),r=readPrivate(f);if(r.environment!==n)continue;
   if(category==='deployments'&&['applying','rollback-applying'].includes(r.state))throw Error('请先在备份与恢复中处理未完成的部署，再删除环境');
   if(category==='workflows')for(const pid of [r.ownerPid,r.childPid])if(pid){try{process.kill(pid,0);throw Error('设置流程仍在运行，请完成或停止后再删除');}catch(e){if(e.code!=='ESRCH')throw e;}}
   result.push({path:f,hash:io.hashFile(f),category,record:r});
  }
 }
 return result;
}
function externalPlan(n,rows){
 if(stat(path.join(cfg.home(),'deployment.lock')))throw Error('另一项部署未完成，请先处理后再删除');
 const virtual=new Map(),original=new Map(),modes=new Map(),kinds=new Map(),apps=new Map();let reload=false;
 for(const {record:r,category}of rows){if(category!=='deployments'||r.state!=='applied')continue;
  const operations=r.operations.filter(o=>outside(o.path,n));if(!operations.length)continue;
  for(const op of operations){if(!['service','settings','script','file','client-registration'].includes(op.kind))throw Error('存在无法确认的外部接入，请先停用接入再删除');safeExternal(op.path);for(const other of cfg.profiles())if(other.name!==n&&!outside(op.path,other.name))throw Error('接入记录指向其他环境，未修改');}
  const updates=require('./deploy.cjs').rollbackUpdates({...r,operations},f=>virtual.has(f)?virtual.get(f):externalBytes(f));
  for(const {op,text}of updates){if(!original.has(op.path))original.set(op.path,externalBytes(op.path));virtual.set(op.path,text);modes.set(op.path,op.mode||0o600);kinds.set(op.path,op.kind);if(op.clientAppPath)apps.set(op.path,op.clientAppPath);if(['script','client-registration'].includes(op.kind))reload=true;}
 }
 const plist=path.join(os.homedir(),'Library','LaunchAgents','local.cac.guard.'+n+'.plist');
 if(stat(plist)&&!virtual.has(plist))throw Error('后台启动入口没有可核对的部署记录，请先在备份与恢复中停用接入');
 return {operations:[...virtual].map(([file,text])=>({path:file,beforeHash:digest(original.get(file)),afterHash:digest(text),text,mode:modes.get(file),kind:kinds.get(file),...(apps.has(file)?{clientAppPath:apps.get(file)}:{})})),reload};
}
function view(p){return {schema:2,id:p.id,environment:p.environment,label:p.label,files:p.tree.files,bytes:p.tree.bytes,expiresAt:p.expiresAt,resuming:p.resuming,
 categories:['Claude 登录资料、对话记录和缓存','专用 Firefox 的 Cookie、登录和浏览记录','专用 VSCode 的设置、插件副本和工作区缓存','设备身份、节点副本和这个环境的本地备份',...(p.strictResources?.contexts.some(x=>x.volume||x.network||x.containers.length)?['隔离容器、内部网络，以及容器中的登录、会话和缓存']:[])],
 external:p.external.operations.map(o=>({path:o.path,action:o.text===null?'删除此环境创建的入口':'撤回此环境的改动，保留原有设置'})),
 credentials:credentials.summary(p.credentials),
 preserves:['项目文件和其他环境','共用软件、订阅来源和 Clash 日常设置','已导出到其他位置的备份和系统网络备份','其他账号及普通 Claude 的钥匙串条目',...(!p.credentials?['此环境的系统钥匙串资料未核对，仍保留']:[]),...(p.retained||[])],requiresClashReload:p.external.reload,permanent:true};}
function preview(n,deps={}){
 cfg.name(n);const sessions=deps.sessions||require('./environment-sessions.cjs');return sessions.withLock(()=>{
  const j=state(n);if(j?.state==='deleted')throw Error('这个环境已经删除');
  const row=j?{label:j.label}:require('./environments.cjs').read(n);if(!row)throw Error('找不到这个环境');idle(n,deps);
  if(j)deletionLock(j);const rows=records(n),external=j?j.external:externalPlan(n,rows);
  for(const o of external.operations){const h=digest(externalBytes(o.path));if(h!==o.beforeHash&&(!j||h!==o.afterHash))throw Error('外部接入已发生变化，请先在备份与恢复中处理冲突');}
  require('./clash-setup.cjs').assertRegistrationClientsClosed(external.operations);
  const c=!j&&stat(path.join(cfg.envDir(n),'managed.json'))?cfg.load(n):null,retained=j?.retained||((c&&outside(c.configDir,n))?['外置 Claude 资料目录（不删除）：'+c.configDir]:[]);
  const credentialPlan=j?.credentials?credentials.refresh(n,j.credentials,deps.credentials):(!j?credentials.plan(c,deps.credentials):null);
  if(credentialPlan)credentials.recheck(n,credentialPlan,{...deps.credentials,resuming:!!j});
  const strictResources=(deps.strict||require('./strict-container.cjs')).deletionPlan(n);
  const tree=inventory(n),now=Date.now(),p={schema:2,id:crypto.randomBytes(16).toString('hex'),environment:n,label:row.label,tree:{digest:tree.digest,files:tree.files,bytes:tree.bytes},records:rows.map(({path,hash})=>({path,hash})),external,retained,credentials:credentialPlan,strictResources,resuming:!!j,createdAt:now,expiresAt:now+10*60*1000};
  io.write(planFile(n,p.id),p);return view(p);
 });
}
function apply(n,id,confirmation,deps={}){
 cfg.name(n);const sessions=deps.sessions||require('./environment-sessions.cjs');return require('./t3-instances.cjs').after(()=>sessions.withLock(()=>{
  const p=readPrivate(planFile(n,id)),time=Date.now();if(p.schema!==2||p.environment!==n||p.id!==id||time<p.createdAt||time>=p.expiresAt)throw Error('删除预览已过期，请重新查看删除范围');
  if(!p.strictResources)throw Error('删除预览缺少容器隔离资料范围，请重新预览');
  if(confirmation!==p.label)throw Error('请输入完整的环境名称，确认删除');idle(n,deps);
  const previous=state(n);deletionLock(previous);if(previous?.state==='deleted')throw Error('这个环境已经删除');
  const rows=records(n);if(JSON.stringify(rows.map(({path,hash})=>({path,hash})))!==JSON.stringify(p.records))throw Error('设置记录已改变，请重新预览删除范围');
  if(inventory(n).digest!==p.tree.digest)throw Error('环境资料已改变，请重新预览删除范围');
  if(p.credentials)credentials.recheck(n,p.credentials,{...deps.credentials,resuming:!!previous});
  deletionLock(previous,true);
  const deploymentLock=path.join(cfg.home(),'deployment.lock'),lock=fs.openSync(deploymentLock,'wx',0o600);fs.writeFileSync(lock,String(process.pid));let release=()=>{},completed=false;
  try{
   release=stat(cfg.envDir(n))?require('./data-access.cjs').acquire({name:n},{recovery:true}):()=>{};
   idle(n,deps);if(inventory(n).digest!==p.tree.digest)throw Error('环境资料已改变，请重新预览删除范围');
   for(const o of p.external.operations){const h=digest(externalBytes(o.path));if(h!==o.beforeHash&&(!previous||h!==o.afterHash))throw Error('外部接入已改变，请重新预览');}
   require('./clash-setup.cjs').assertRegistrationClientsClosed(p.external.operations);
   if(p.credentials)credentials.recheck(n,p.credentials,{...deps.credentials,resuming:!!previous});
   // Publish refusal before any destructive step. On a crash the user explicitly
   // previews the remaining work again; no automatic background deletion.
   io.write(journal(n),{schema:1,environment:n,state:'deleting',label:p.label,external:p.external,retained:p.retained,credentials:p.credentials,ownerPid:process.pid});
   const strict=deps.strict||require('./strict-container.cjs');
   // Missing pre-upgrade plans must be reviewed again, never silently omit the
   // container account store. Partial Docker cleanup leaves deletion resumable.
   strict.applyDeletion(n,p.strictResources);
   if(p.credentials)credentials.remove(n,p.credentials,deps.credentials);
   for(const o of p.external.operations){if(digest(externalBytes(o.path))===o.afterHash)continue;if(o.text===null)fs.unlinkSync(o.path);else cfg.atomic(o.path,o.text,o.mode);}
   // Remove only journal files belonging to this exact environment. They can
   // contain old node credentials and must not survive a permanent deletion.
   for(const r of rows){if(io.hashFile(r.path)!==r.hash)throw Error('设置记录已改变，删除已暂停');fs.unlinkSync(r.path);}
   const tree=inventory(n);if(tree.digest!==p.tree.digest)throw Error('环境资料在删除前发生改变，已暂停，请重新预览');
   const expected=new Map(tree.entries.map(e=>[e.path,e]));
   for(const e of [...tree.entries].reverse()){if(!e.path)continue;const file=path.join(cfg.envDir(n),e.path);
    let parent='';for(const part of ['',...e.path.split('/').slice(0,-1)]){if(part)parent=parent?parent+'/'+part:part;const at=fs.lstatSync(path.join(cfg.envDir(n),parent)),was=expected.get(parent);if(!was||!at.isDirectory()||at.isSymbolicLink()||at.ino!==was.ino||at.dev!==was.dev)throw Error('删除期间目录归属改变，已暂停');}
    const s=fs.lstatSync(file);if(s.ino!==e.ino||s.dev!==e.dev)throw Error('删除期间资料归属改变，已暂停');if(e.type==='dir')fs.rmdirSync(file);else fs.unlinkSync(file);}
   const readers=path.join(cfg.envDir(n),'data-access.readers'),rs=stat(readers);
   if(rs){io.safe(readers);if(!rs.isDirectory()||rs.isSymbolicLink())throw Error('环境锁目录异常，未删除资料');fs.rmdirSync(readers);}
   completed=true;
  }finally{try{release();}finally{fs.closeSync(lock);fs.unlinkSync(deploymentLock);}}
  if(completed){if(stat(cfg.envDir(n)))fs.rmdirSync(cfg.envDir(n));if(stat(planRoot(n)))io.remove(planRoot(n),io.WORK_LIMITS);io.write(journal(n),{schema:1,environment:n,state:'deleted',completedAt:new Date().toISOString()});}
  return {environment:n,state:'deleted',permanent:true,requiresClashReload:p.external.reload,credentials:credentials.summary(p.credentials),serverAccountDeleted:false,secureErasure:false};
 }));
}
module.exports={preview,apply,state,assertAvailable,inventory};
