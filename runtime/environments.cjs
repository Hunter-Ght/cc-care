'use strict';
// Friendly names are metadata. They never participate in a process identity,
// profile fingerprint, credential path or launchd label.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('./config.cjs');
const identityNames=['uuid','machine_id','hostname','mac_address'];
const metadataName='environment.json';
const exists=file=>{try{return fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
function directory(file,create=false,privateMode=false){
 let st=exists(file);
 if(!st&&create){fs.mkdirSync(file,{recursive:true,mode:0o700});st=fs.lstatSync(file);}
 if(!st||!st.isDirectory()||st.isSymbolicLink()||(process.getuid&&st.uid!==require('./platform/posix.cjs').uid())||(require('./platform/posix.cjs').mode(st)&(privateMode?0o077:0o022)))throw Error('环境目录归属或权限异常，已保留原资料');
 return st;
}
function privateFile(file,max=65536,singleLink=false){
 const st=exists(file);
 if(!st||!st.isFile()||st.isSymbolicLink()||(process.getuid&&st.uid!==require('./platform/posix.cjs').uid())||(require('./platform/posix.cjs').mode(st)&0o777)!==0o600||st.size>max||(singleLink&&st.nlink!==1))throw Error('环境资料归属、权限或大小异常，已保留原资料');
 return st;
}
function label(value){
 if(typeof value!=='string')throw Error('请输入环境名称');
 const text=value.normalize('NFC').trim();
 if(!text||[...text].length>48||/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text))throw Error('环境名称须为 1–48 个字符，不能包含控制字符');
 return text;
}
function fallback(n){return n==='work'?'日常工作':n;}
function root(create=false){
 const home=cfg.home(),base=path.join(home,'envs');
 if(!exists(home)&&!create)return null;
 directory(home,create);
 if(!exists(base)&&!create)return null;
 directory(base,create);
 return base;
}
function metadata(n){
 cfg.name(n);if(!root())return null;
 const dir=cfg.envDir(n);if(!exists(dir))return null;directory(dir);
 const file=path.join(dir,metadataName);if(!exists(file))return null;privateFile(file,65536,true);
 let m;try{m=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw Error('环境记录无法读取，请检查备份后恢复');}
 const keys=['schema','environment','label','kind','status','createdAt','updatedAt','identityHashes'];
 if(!m||Object.keys(m).some(k=>!keys.includes(k))||m.schema!==1||m.environment!==n||label(m.label)!==m.label||!['fresh','existing'].includes(m.kind)||!['available','archived'].includes(m.status)||!Number.isFinite(Date.parse(m.createdAt))||!Number.isFinite(Date.parse(m.updatedAt)))throw Error('环境记录与当前目录不一致，已停止操作');
 if(m.kind==='fresh'){
  directory(dir,false,true);
  if(!/^env-[a-f0-9]{16}$/.test(n)||!m.identityHashes||Object.keys(m.identityHashes).length!==identityNames.length||identityNames.some(k=>!Object.hasOwn(m.identityHashes,k)||!/^[a-f0-9]{64}$/.test(m.identityHashes[k])))throw Error('新环境的身份生成记录无效');
 }else if(m.identityHashes!==null)throw Error('已有环境不能声明全新身份');
 return m;
}
function verifyFresh(n,m){
 if(m.kind!=='fresh')return;
 directory(cfg.envDir(n),false,true);
 for(const name of identityNames){const f=path.join(cfg.envDir(n),name);privateFile(f,256,true);if(cfg.hash(fs.readFileSync(f))!==m.identityHashes[name])throw Error('新环境的设备身份已改变，请检查资料；不会复用或重新生成');}
 for(const relative of ['.claude','login-browser','login-browser/profile','login-browser/home','vscode','vscode/user-data','strict']){
  const dir=path.join(cfg.envDir(n),relative);if(exists(dir))directory(dir,false,true);
 }
 const settings=path.join(cfg.envDir(n),'.claude/settings.json');if(exists(settings))privateFile(settings,1048576,true);
}
function row(n,m){
 const file=path.join(cfg.envDir(n),'managed.json'),configured=!!exists(file);
 if(configured)privateFile(file,1048576);
 // Lazy: strict-container depends on this module. Read-only, one small file.
 let claudeBackend;try{claudeBackend=require('./strict-container.cjs').backend(n);}catch{claudeBackend='unknown';}
 return {environment:n,claudeBackend,label:m?.label||fallback(n),state:m?.status==='archived'?'archived':configured?'configured':'draft',configured,
  createdAt:m?.createdAt||null,kind:m?.kind||'existing',identity:m?.kind==='fresh'?'generated':'existing',
  identityProvenance:m?.kind==='fresh'?'fresh-at-creation':'existing',loginData:'not-inspected',browserData:'not-inspected',readable:true};
}
function read(n){
 cfg.name(n);const deletion=require('./environment-delete.cjs').state(n);if(deletion?.state==='deleted')return null;if(deletion)return {environment:n,label:deletion.label,state:'deleting',configured:false,readable:true,kind:'existing'};if(!root()||!exists(cfg.envDir(n)))return null;
 directory(cfg.envDir(n));const m=metadata(n);
 if(!m&&!exists(path.join(cfg.envDir(n),'managed.json')))return null;
 if(m)verifyFresh(n,m);
 return row(n,m);
}
function displayLabel(n){return read(n)?.label||fallback(n);}
function list(){
 const base=root();if(!base)return [];
 // Tool exits (exit-<hex>) are not Claude environments and never appear in the catalog.
 const rows=fs.readdirSync(base,{withFileTypes:true}).filter(e=>/^[a-zA-Z0-9_-]{1,64}$/.test(e.name)&&!require('./tool-exits.cjs').is(e.name)).flatMap(e=>{
  const dir=path.join(base,e.name);
  if(!e.isDirectory()&&!e.isSymbolicLink())return [];
  if(!e.isSymbolicLink()&&!exists(path.join(dir,metadataName))&&!exists(path.join(dir,'managed.json')))return [];
  try{return [read(e.name)];}catch{return [{environment:e.name,label:fallback(e.name),state:'unavailable',configured:false,kind:'unknown',identity:'unknown',loginData:'not-inspected',browserData:'not-inspected',readable:false,reason:'环境资料无法确认，请先检查备份和权限'}];}
 }).filter(Boolean);
 const deleted=path.join(cfg.home(),'environment-deletions');if(exists(deleted))for(const file of fs.readdirSync(deleted).filter(f=>/^[a-zA-Z0-9_-]{1,64}\.json$/.test(f))){const n=file.slice(0,-5);if(!rows.some(r=>r.environment===n)){const j=require('./environment-delete.cjs').state(n);if(j?.state==='deleting')rows.push(read(n));}}
 return rows.sort((a,b)=>a.environment==='work'?-1:b.environment==='work'?1:a.label.localeCompare(b.label,'zh-CN'));
}
function create(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>k!=='label'))throw Error('新建环境只接受名称；不会复制旧资料');
 const title=label(input.label),base=root(true);let dir,n;
 for(let i=0;i<16;i++){
  n='env-'+crypto.randomBytes(8).toString('hex');dir=path.join(base,n);
  try{fs.mkdirSync(dir,{mode:0o700});break;}catch(e){if(e.code!=='EEXIST'||i===15)throw e;dir=null;}
 }
 if(!dir)throw Error('无法分配新的环境目录，请重试');
 // Publish the metadata last. Until then this exclusive directory is not a
 // visible environment. Rollback only the exact files created by this call.
 const written=new Map(),directories=[];
 const write=(file,bytes)=>{fs.writeFileSync(file,bytes,{mode:0o600,flag:'wx'});written.set(file,Buffer.from(bytes));};
 try{
  const values={uuid:crypto.randomUUID(),machine_id:crypto.randomUUID().replaceAll('-',''),hostname:'cac-'+crypto.randomBytes(4).toString('hex'),mac_address:'02:'+crypto.randomBytes(5).toString('hex').match(/../g).join(':')};
  const hashes={};for(const [name,value]of Object.entries(values)){const bytes=value+'\n';write(path.join(dir,name),bytes);hashes[name]=cfg.hash(Buffer.from(bytes));}
  const claude=path.join(dir,'.claude');fs.mkdirSync(claude,{mode:0o700});directories.push(claude);write(path.join(claude,'settings.json'),'{}\n');
  const login=path.join(dir,'login-browser');
  fs.mkdirSync(login,{mode:0o700});directories.push(login);
  const policy=require('./browser-fingerprint.cjs').initialPolicy(n);
  write(path.join(login,'fingerprint.json'),JSON.stringify(policy)+'\n');
  const now=new Date().toISOString();
  // User decision (2026-12-21): fresh macOS environments default to the container
  // backend (compatible with terminal, Cindy stream-json/SDK and VSCode panel).
  // Existing/legacy environments without strict/backend.json remain native.
  if(process.platform==='darwin'){
   const strictDir=path.join(dir,'strict');
   fs.mkdirSync(strictDir,{mode:0o700});directories.push(strictDir);
   write(path.join(strictDir,'backend.json'),JSON.stringify({schema:1,backend:'container',at:now})+'\n');
  }
  const m={schema:1,environment:n,label:title,kind:'fresh',status:'available',createdAt:now,updatedAt:now,identityHashes:hashes};
  const bytes=JSON.stringify(m,null,2)+'\n',pending=path.join(dir,'.environment-'+process.pid+'-'+crypto.randomBytes(6).toString('hex')+'.pending');
  write(pending,bytes);
  // link publishes an entire record atomically and refuses an existing target.
  // rename alone could overwrite an unexpected pre-existing file on macOS.
  const committed=path.join(dir,metadataName);fs.linkSync(pending,committed);written.set(committed,Buffer.from(bytes));fs.unlinkSync(pending);written.delete(pending);
  return {...row(n,m),identity:'generated',loginData:'empty',browserData:'empty',created:true};
 }catch(error){
  for(const [file,bytes]of [...written].reverse())try{const st=exists(file);if(st?.isFile()&&!st.isSymbolicLink()&&fs.readFileSync(file).equals(bytes))fs.unlinkSync(file);}catch{}
  for(const d of [...directories].reverse())try{fs.rmdirSync(d);}catch{}
  try{fs.rmdirSync(dir);}catch{}
  throw error;
 }
}
function assertUsable(n){
 cfg.name(n);require('./environment-delete.cjs').assertAvailable(n);const m=metadata(n);
 if(m?.status==='archived')throw Error('这个环境已归档。请在独立环境管理中恢复后再使用');
 if(m)verifyFresh(n,m);
 return true;
}
function validateCreation(n,c){
 const m=metadata(n);if(!m)return;
 assertUsable(n);
 if(m.kind==='fresh'&&c.configDir!==path.join(cfg.envDir(n),'.claude'))throw Error('新环境必须使用自己的 Claude 资料目录');
}
function change(n,transform,deps={}){
 cfg.name(n);const sessions=deps.sessions||require('./environment-sessions.cjs');
 return sessions.withLock(()=>{
  const existing=read(n);if(!existing)throw Error('找不到这个环境');
  let m=metadata(n);
  if(!m){const now=new Date().toISOString();m={schema:1,environment:n,label:fallback(n),kind:'existing',status:'available',createdAt:now,updatedAt:now,identityHashes:null};}
  const next=transform(m,sessions);next.updatedAt=new Date().toISOString();
  cfg.writeJSON(path.join(cfg.envDir(n),metadataName),next);
  return read(n);
 });
}
function rename(n,value,deps){const title=label(value);return change(n,m=>({...m,label:title}),deps);}
function idle(n,sessions){const s=sessions.inspect(n);if(s.busy||s.serviceLoaded)throw Error('请先退出这个环境的专用窗口，并停止它的后台保护，再归档或恢复');}
function archive(n,deps){return require('./t3-instances.cjs').after(()=>change(n,(m,sessions)=>{idle(n,sessions);return {...m,status:'archived'};},deps));}
function restore(n,deps){return require('./t3-instances.cjs').after(()=>change(n,(m,sessions)=>{idle(n,sessions);return {...m,status:'available'};},deps));}
module.exports={create,list,read,label:displayLabel,rename,archive,restore,assertUsable,validateCreation};
