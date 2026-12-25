'use strict';
// Reviewed native 2.1.304 / 2.1.314 / 2.1.321 production Keychain naming. Never reads a secret,
// enumerates the Keychain, invokes a shell, logs out, or touches the global service.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs');
function contract(n){
 cfg.name(n);const configDir=path.join(cfg.envDir(n),'.claude'),namespaceHash=cfg.hash(configDir.normalize('NFC'));
 const user=os.userInfo().username,account=/^[a-zA-Z0-9._-]+$/.test(user)?user:'claude-code-user';
 return {schema:1,contract:'native-2.1.304-production',environment:n,namespaceHash,account,
  services:['Claude Code-'+namespaceHash.slice(0,8),'Claude Code-credentials-'+namespaceHash.slice(0,8)]};
}
function noCollision(n){
 const expected=contract(n),root=path.join(cfg.home(),'envs');io.safe(root);
 if(!fs.existsSync(root))return;
 const names=fs.readdirSync(root);if(names.length>512)throw Error('环境数量超过凭据归属核对上限');
 for(const other of names.filter(x=>x!==n&&/^[a-zA-Z0-9_-]{1,64}$/.test(x))){
  let c;const file=path.join(root,other,'managed.json');io.safe(file);
  try{const s=fs.lstatSync(file);if(!s.isFile()||s.size>1024*1024||(require('./platform/posix.cjs').mode(s)&0o077))throw Error('unsafe');c=cfg.readJSON(file);}catch(e){if(e.code==='ENOENT')continue;throw Error('其他环境的凭据归属无法核对，未删除钥匙串资料');}
  if(typeof c.configDir!=='string')throw Error('其他环境的登录目录无法核对');
  if(cfg.hash(c.configDir.normalize('NFC')).slice(0,8)===expected.namespaceHash.slice(0,8))throw Error('凭据命名空间与另一个环境重合，未删除钥匙串资料');
 }
}
function query(action,service,account,deps={}){
 if((deps.platform||process.platform)!=='darwin')throw Error('本环境钥匙串清理需要 macOS');
 const r=(deps.spawn||cp.spawnSync)('/usr/bin/security',[action,'-a',account,'-s',service],{
  encoding:'utf8',timeout:5000,maxBuffer:65536,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'},stdio:['ignore','pipe','pipe']});
 // find without -g/-w returns metadata only. Its bytes never leave this module.
 if(r.error||r.signal||![0,44].includes(r.status))throw Error('无法核对或删除本环境的钥匙串凭据。请检查钥匙串是否可用，再重新预览；其他账号未处理');
 return {present:r.status===0,digest:r.status===0?cfg.hash(r.stdout||''):null};
}
function validate(n,p){
 const x=contract(n);
 if(!p||p.schema!==1||p.environment!==n||p.contract!==x.contract||p.namespaceHash!==x.namespaceHash||p.account!==x.account||!Array.isArray(p.items)||p.items.length!==2||
  p.items.some((item,i)=>item.service!==x.services[i]||typeof item.present!=='boolean'||(item.present?!/^[a-f0-9]{64}$/.test(item.digest):item.digest!==null)))throw Error('凭据删除预览与本环境不一致，请重新预览');
 noCollision(n);return x;
}
function plan(c,deps={}){
 if(!c||!c.binary||c.mode!=='guarded'||c.configDir!==path.join(cfg.envDir(c.name),'.claude'))return null;
 const reviewed=(deps.inspect||require('./browser-handoff.cjs').inspect)(c.binary);
 if(!require('./program-catalog.cjs').accountVersions.includes(reviewed.version))throw Error('本环境凭据清理仅支持已审阅的 Claude Code 2.1.304 / 2.1.314 / 2.1.321，请先准备受支持程序');
 const x=contract(c.name);noCollision(c.name);
 const {services,...identity}=x;
 return {...identity,items:services.map(service=>({service,...query('find-generic-password',service,x.account,deps)}))};
}
// Preview from the namespace alone, for an environment that no longer has a Mac
// program. The caller decides that no native entry can still use the items.
function planContract(n,deps={}){
 const x=contract(n);noCollision(n);
 const {services,...identity}=x;
 return {...identity,items:services.map(service=>({service,...query('find-generic-password',service,x.account,deps)}))};
}
function refresh(n,p,deps={}){
 const x=validate(n,p),{services,...identity}=x;
 return {...identity,items:services.map(service=>({service,...query('find-generic-password',service,x.account,deps)}))};
}
function recheck(n,p,{resuming=false,...deps}={}){
 const x=validate(n,p);
 for(const item of p.items){const current=query('find-generic-password',item.service,x.account,deps);
  if(current.present===item.present&&current.digest===item.digest)continue;
  if(resuming&&item.present&&!current.present)continue;
  throw Error('本环境的登录凭据在预览后发生变化，未继续删除，请重新预览');
 }
}
function remove(n,p,deps={}){
 const x=validate(n,p);recheck(n,p,{...deps,resuming:true});
 for(const item of p.items){
  const current=query('find-generic-password',item.service,x.account,deps);
  if(!current.present)continue;
  if(!item.present||current.digest!==item.digest)throw Error('本环境凭据已变化，删除已暂停');
  query('delete-generic-password',item.service,x.account,deps);
  if(query('find-generic-password',item.service,x.account,deps).present)throw Error('本环境钥匙串条目仍存在，删除已暂停，请重新预览');
 }
 return {state:'removed',itemsChecked:p.items.length,secretRead:false};
}
function summary(p){return p?{state:'scoped',present:p.items.filter(i=>i.present).length,label:'同时删除这个环境专属的 Claude Code 钥匙串条目；不创建凭据备份'}:
 {state:'not-managed',present:0,label:'没有可核对的受管凭据命名空间；系统钥匙串保留，不能据此确认所有登录资料已清除'};}
// Device keys are Linux files in the environment's owned, bind-mounted configuration.
function isDeviceKeyFile(name){
 return /^\.device-keys\.json(?:~|\.(?:tmp|temp|bak|backup)(?:[.-][\w-]+)*|(?:\.[\w-]+)+\.tmp)?$/i.test(name);
}
function deviceKeyFiles(n){
 const configDir=path.join(cfg.envDir(cfg.name(n)),'.claude'),files=[];
 for(const dir of [configDir,path.join(configDir,'backups')]){
  io.safe(dir);
  if(!fs.existsSync(dir))continue;
  for(const name of fs.readdirSync(dir).filter(isDeviceKeyFile)){
   const file=path.join(dir,name);
   io.safe(file);
   if(!fs.lstatSync(file).isFile())throw Error('旧设备密钥文件类型无法核对');
   files.push(file);
  }
 }
 return files;
}
module.exports={plan,planContract,refresh,recheck,remove,summary,contract,isDeviceKeyFile,deviceKeyFiles};
