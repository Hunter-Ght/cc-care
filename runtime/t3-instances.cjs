'use strict';
// T3 Code integration (2026-11-24, user decision "option C"): write one Claude
// provider instance per usable CC Care environment into T3 Code's settings, so
// T3 launches Claude through that environment's own launcher.
//
// Scope and limits:
// - Only instances named `ccCare-<environment>` are touched. T3's built-in
//   `claudeAgent` instance and every other setting are left as they are (the
//   built-in one runs a bare `claude`; disabling it stays the user's choice).
// - Only `config.binaryPath` and `config.homePath` are owned. A new instance gets
//   a display name and `enabled: true`; later syncs keep the user's name, switch
//   and other fields. An instance whose environment is no longer usable is
//   disabled, never deleted, so T3 threads that reference it stay readable.
//   Only instances whose launcher lives under this CAC_HOME are disabled.
// - After one manual sync, environment changes (deploy, rollback, recovery,
//   delete, archive, restore) sync again automatically via autoSync/after.
// - homePath is informational for T3 (where it reads skills and history). The
//   environment launcher replaces CLAUDE_CONFIG_DIR with its own directory, so a
//   wrong value cannot move the login; it is still kept equal to the launcher's.
// - A missing, unreadable or malformed settings file is never created or
//   overwritten. A file that changes while syncing (T3 writes it too) is left
//   alone and the sync must be retried. The previous content is kept in
//   `settings.json.cc-care-backup` before each write.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('./config.cjs');

const PREFIX='ccCare-',DRIVER='claudeAgent',MAX_BYTES=4*1024*1024;

function settingsFile(deps={}){
 if(deps.file)return path.resolve(deps.file);
 const env=deps.env||process.env;
 const base=typeof env.T3CODE_HOME==='string'&&env.T3CODE_HOME.trim()?path.resolve(env.T3CODE_HOME.trim()):path.join(deps.home||os.homedir(),'.t3');
 return path.join(base,'userdata','settings.json');
}

// Usable = configured, not archived or being deleted, profile loads, launcher exists.
function environments(){
 const rows=[];
 for(const row of require('./environments.cjs').list()){
  const n=row.environment,launcher=path.join(cfg.envDir(n),'bin','claude');
  let usable=false,reason,configDir;
  if(row.state!=='configured')reason=row.state==='archived'?'环境已归档':row.state==='deleting'?'环境正在删除':'环境尚未配置完成';
  else{
   try{configDir=cfg.load(n).configDir;
    const st=fs.statSync(launcher);
    if(!st.isFile())reason='环境启动入口无效';else usable=true;
   }catch(e){reason=e.code==='ENOENT'?'环境尚未部署启动入口':'环境设置无法读取';}
  }
  rows.push({environment:n,label:row.label||n,usable,launcher,configDir,...(reason?{reason}:{})});
 }
 return rows;
}

function readSettings(file){
 let st;try{st=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')throw Error('没有找到 T3 Code 的设置文件，请先打开一次 T3 Code：'+file);throw e;}
 if(!st.isFile()||st.isSymbolicLink())throw Error('T3 Code 设置文件不是普通文件，已停止：'+file);
 if(st.size>MAX_BYTES)throw Error('T3 Code 设置文件过大，已停止');
 const text=fs.readFileSync(file,'utf8');let value;
 try{value=JSON.parse(text);}catch{throw Error('T3 Code 设置文件不是有效 JSON，不会改动它。请先在 T3 Code 里修复设置');}
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('T3 Code 设置文件格式无法识别，不会改动它');
 const instances=value.providerInstances;
 if(instances!==undefined&&(!instances||typeof instances!=='object'||Array.isArray(instances)))throw Error('T3 Code 的 providerInstances 格式无法识别，不会改动它');
 return {text,value,mode:require('./platform/posix.cjs').mode(st)&0o777};
}

const isObject=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
// A Claude instance launched by an environment of this CAC_HOME.
function owned(instance){
 if(!isObject(instance)||instance.driver!==DRIVER||!isObject(instance.config))return false;
 const p=instance.config.binaryPath;
 return typeof p==='string'&&path.isAbsolute(p)&&path.resolve(p).startsWith(path.join(cfg.home(),'envs')+path.sep);
}

// Pure: returns the next settings object and what changed.
function plan(settings,envs){
 const next=JSON.parse(JSON.stringify(settings));
 const instances=next.providerInstances=isObject(next.providerInstances)?next.providerInstances:{};
 const changes=[],conflicts=[],seen=new Set();
 for(const e of envs){
  const id=PREFIX+e.environment;seen.add(id);
  if(!e.usable)continue;
  const current=instances[id];
  if(current===undefined){
   instances[id]={driver:DRIVER,displayName:`Claude · ${e.label} (CC Care)`,enabled:true,config:{binaryPath:e.launcher,homePath:e.configDir}};
   changes.push({instance:id,environment:e.environment,action:'created'});continue;
  }
  if(!isObject(current)||current.driver!==DRIVER||(current.config!==undefined&&!isObject(current.config))){conflicts.push({instance:id,environment:e.environment,reason:'同名实例不是 Claude 实例或格式无法识别，未改动'});continue;}
  const config=current.config||{};
  if(config.binaryPath===e.launcher&&config.homePath===e.configDir)continue;
  current.config={...config,binaryPath:e.launcher,homePath:e.configDir};
  changes.push({instance:id,environment:e.environment,action:'updated'});
 }
 for(const [id,current]of Object.entries(instances)){
  // Instances of another CAC_HOME (or edited by hand to elsewhere) are not ours.
  if(!id.startsWith(PREFIX)||!owned(current))continue;
  const e=envs.find(r=>PREFIX+r.environment===id);
  if(e?.usable)continue;
  if(current.enabled===false)continue;
  current.enabled=false;
  changes.push({instance:id,environment:id.slice(PREFIX.length),action:'disabled',reason:e?.reason||'环境已不存在'});
 }
 return {next,changes,conflicts};
}

function summary(file,envs,result,applied){
 return {file,applied,changes:result.changes,conflicts:result.conflicts,
  environments:envs.map(e=>({environment:e.environment,label:e.label,instance:PREFIX+e.environment,usable:e.usable,...(e.reason?{reason:e.reason}:{})}))};
}

function status(deps={}){
 const file=settingsFile(deps),envs=(deps.environments||environments)();
 return summary(file,envs,plan(readSettings(file).value,envs),false);
}

function sync(deps={}){
 const file=settingsFile(deps),envs=(deps.environments||environments)();
 const before=readSettings(file),result=plan(before.value,envs);
 if(!result.changes.length)return summary(file,envs,result,false);
 const dir=path.dirname(file),tmp=path.join(dir,`.settings.json.cc-care-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
 try{
  fs.writeFileSync(tmp,JSON.stringify(result.next,null,2)+'\n',{mode:before.mode,flag:'wx'});
  deps.beforeCommit?.();
  // T3 also writes this file; never overwrite a concurrent change.
  if(fs.readFileSync(file,'utf8')!==before.text)throw Error('T3 Code 刚刚修改了设置，本次未写入，请重试');
  fs.writeFileSync(file+'.cc-care-backup',before.text,{mode:before.mode});
  fs.renameSync(tmp,file);
 }finally{try{fs.unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}
 return summary(file,envs,result,true);
}

// Called after environment changes (deploy, rollback, recovery, delete, archive,
// restore). Acts only after the user opted in with one manual `cac t3 sync`
// (an owned ccCare-* instance exists), and never fails the caller.
function autoSync(deps={}){
 try{
  const file=settingsFile(deps);if(!fs.existsSync(file))return null;
  const instances=readSettings(file).value.providerInstances||{};
  if(!Object.entries(instances).some(([id,v])=>id.startsWith(PREFIX)&&owned(v)))return null;
  return sync(deps);
 }catch(e){return {applied:false,error:String(e?.message||e)};}
}
// Runs fn, then autoSync; the caller's result or error is unchanged.
function after(fn){const r=fn();autoSync();return r;}

module.exports={settingsFile,environments,plan,status,sync,autoSync,after,PREFIX};
