'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs'),vault=require('./local-data-vault.cjs'),access=require('./data-access.cjs');
const catalog={
 '.claude/cache':'Claude 缓存','.claude/statsig':'功能统计缓存','.claude/telemetry':'本地遥测队列',
 '.claude/projects':'聊天记录与项目会话','.claude/history.jsonl':'输入历史','.claude/file-history':'文件修改历史',
 '.claude/skills':'自定义技能','.claude/settings.json':'Claude 设置','.claude':'Claude 使用资料','login-browser/profile':'登录用 Firefox 的 Cookie 和网站资料','login-browser/home':'登录用 Firefox 的辅助资料','vscode/user-data':'专用 VSCode 使用资料'
};
const groups={cache:['.claude/cache','.claude/statsig','.claude/telemetry','.claude/stats-cache.json','.claude/usage-data','.claude/usage.jsonl','.claude/usage.with-fix.jsonl'],logs:['.claude/debug'],history:['.claude/projects','.claude/history.jsonl','.claude/file-history'],browser:['login-browser/profile','login-browser/home'],backup:['.claude','login-browser/profile','login-browser/home','vscode/user-data']};
Object.assign(catalog,{'.claude/stats-cache.json':'使用统计缓存','.claude/usage-data':'本地使用统计资料','.claude/usage.jsonl':'本地使用统计记录','.claude/usage.with-fix.jsonl':'本地使用统计修正记录','.claude/debug':'调试日志（可能包含对话内容）'});
groups['browser-cache']=['cache2','startupCache','shader-cache'].map(n=>'login-browser/profile/'+n);
groups['browser-sites']=['cookies.sqlite','cookies.sqlite-wal','cookies.sqlite-shm','storage/default','storage/temporary','storage.sqlite','storage.sqlite-wal','storage.sqlite-shm','webappsstore.sqlite','webappsstore.sqlite-wal','webappsstore.sqlite-shm'].map(n=>'login-browser/profile/'+n);
for(const rel of groups['browser-cache'])catalog[rel]='Firefox 缓存 · '+path.basename(rel);
for(const rel of groups['browser-sites'])catalog[rel]='Firefox 网站登录资料 · '+rel.split('/').slice(2).join('/');
const kindTitle={'portable-import':'导入的资料',logs:'清理调试日志','browser-cache':'清理 Firefox 缓存','browser-sites':'清理 Firefox 网站登录资料',purge:'永久删除所选备份',cache:'清理缓存',history:'清除聊天与输入历史',browser:'重置登录用 Firefox',backup:'备份使用资料',restore:'恢复使用资料',recover:'处理意外中断'};
function owned(c){io.safe(cfg.envDir(c.name));if(path.resolve(c.configDir)!==path.join(cfg.envDir(c.name),'.claude'))throw Error('External Claude config directory is read-only here; use a CAC-owned profile');}
function target(c,rel){if(!Object.hasOwn(catalog,rel))throw Error('Unsupported local data target');return {rel,label:catalog[rel],absolute:path.join(cfg.envDir(c.name),rel)};}
function browserOwned(c){const dir=path.join(cfg.envDir(c.name),'login-browser'),p=path.join(dir,'profile'),h=path.join(dir,'home');io.safe(dir);if(!fs.existsSync(p)&&!fs.existsSync(h))return;const marker=path.join(dir,'owner.json');io.safe(marker);const m=cfg.readJSON(marker);if(m.schema!==1||m.name!==c.name||m.profile!==p)throw Error('Unowned login browser profile; local data operation refused');}
function stopped(c){
 require('./vscode.cjs').ensureStopped(c);require('./browser.cjs').ensureStopped(c);
 // Do not reveal process arguments: OAuth URLs and credentials can be present.
 let rows;try{rows=execFileSync('/bin/ps',['-axo','pid=,command='],{encoding:'utf8',timeout:3000,maxBuffer:16*1024**2});}catch{throw Error('Cannot verify running processes; close Claude and try again');}
 const binaries=c.binary?[c.binary]:[];if(c.binary){try{binaries.push(fs.realpathSync(c.binary));}catch{}}
 const needles=[c.configDir,path.join(cfg.envDir(c.name),'vscode','user-data'),path.join(cfg.envDir(c.name),'login-browser'),...binaries];
 for(const line of rows.split('\n')){const m=line.match(/^\s*(\d+)\s+(.+)$/);if(m&&Number(m[1])!==process.pid&&(needles.some(n=>m[2].includes(n))||/(?:^|\/)claude$/i.test(m[2].match(/^\S+/)?.[0]||'')))throw Error('Close Claude, the CAC VSCode window and the login Firefox before changing local data');}
}
function summary(t){return {rel:t.rel,label:t.label,present:t.digest!==null,files:t.files,bytes:t.bytes};}
function selected(c,kind){if(!groups[kind])throw Error('Unsupported local data operation');owned(c);if(groups[kind].some(p=>p.startsWith('login-browser/')))browserOwned(c);return groups[kind].map(rel=>{const t=target(c,rel);return {...t,...io.tree(t.absolute)};});}
function backupRecord(c,id){
 const dir=backupDir(c,id);io.safe(dir);const stat=fs.lstatSync(dir);if(!stat.isDirectory())throw Error('Invalid backup directory');
 const f=path.join(dir,'record.json');io.safe(f);const recordStat=fs.lstatSync(f);if(!recordStat.isFile()||recordStat.size>1024**2)throw Error('Invalid backup record');
 const r=cfg.readJSON(f);if(r.id!==id||r.state!=='verified'||typeof r.createdAt!=='string'||!Number.isFinite(Date.parse(r.createdAt))||!Number.isSafeInteger(r.files)||r.files<0||!Number.isSafeInteger(r.bytes)||r.bytes<0||r.automatic!==undefined&&typeof r.automatic!=='boolean')throw Error('Backup is incomplete and cannot be restored or exported');return r;
}
function history(c){const root=path.join(vault.base(c),'backups');io.safe(root);if(!fs.existsSync(root))return [];return fs.readdirSync(root).filter(id=>/^\d{13}-[a-f0-9]{16}$/.test(id)).map(id=>{
 try{const dir=path.join(root,id);io.safe(dir);const stat=fs.lstatSync(dir);if(!stat.isDirectory())return null;
  try{const r=backupRecord(c,id);return {id,kind:kindTitle[r.kind]||'资料备份',backupKind:r.kind,automatic:r.automatic===true,createdAt:r.createdAt,files:r.files,bytes:r.bytes,state:'verified',usable:true,deletable:true};}
  catch{return {id,kind:'未完成的备份（仅可删除）',createdAt:stat.birthtime.toISOString(),files:0,bytes:0,state:'incomplete',usable:false,deletable:true,sizeUnknown:true};}
 }catch{return null;}
}).filter(Boolean).sort((a,b)=>b.id.localeCompare(a.id));}
function externalAudit(){const h=os.homedir(),lib=path.join(h,'Library');return [
 ['普通 Claude Code',path.join(h,'.claude')],['Claude 桌面版',path.join(lib,'Application Support','Claude')],['Chrome',path.join(lib,'Application Support','Google','Chrome')],['Edge',path.join(lib,'Application Support','Microsoft Edge')],['普通 Firefox',path.join(lib,'Application Support','Firefox')],['CC Switch',path.join(h,'.cc-switch')]
 ].map(([label,p])=>({label,present:fs.existsSync(p),scope:'仅检查目录是否存在；没有读取账号、Cookie 或数据库内容'}));}
function displaySize(t){const value=io.measure(t.absolute);return {rel:t.rel,label:t.label,present:value.present,files:value.files,bytes:value.bytes};}
function inventory(c,{summaryOnly=false}={}){owned(c);if(summaryOnly)return {environment:c.name,rows:[],backups:history(c),interrupted:fs.existsSync(access.pending(c)),external:[],keychainIncluded:false,deviceIdentityChanged:false};const rows=[];for(const [kind,rels] of Object.entries(groups).filter(([k])=>k!=='backup'))for(const rel of rels){const t=target(c,rel);try{rows.push({kind,...displaySize(t),supported:true});}catch{rows.push({kind,rel,label:t.label,supported:false,present:true,files:0,bytes:0});}}
 for(const rel of ['.claude','vscode/user-data']){const t=target(c,rel);try{rows.push({kind:'data',...displaySize(t),supported:true});}catch{rows.push({kind:'data',rel,label:t.label,supported:false,present:true,files:0,bytes:0});}}
 return {environment:c.name,rows,backups:history(c),interrupted:fs.existsSync(access.pending(c)),external:externalAudit(),keychainIncluded:false,deviceIdentityChanged:false};}
function planPath(c,id){return path.join(vault.base(c),'plans',vault.validID(id)+'.json');}
function storePlan(c,p){p.id=vault.newID();p.environment=c.name;p.configHash=cfg.fingerprint(c);p.at=Date.now();io.mkdir(path.dirname(planPath(c,p.id)));io.write(planPath(c,p.id),p);return view(p);}
function view(p){return {id:p.id,environment:p.environment,kind:p.kind,title:kindTitle[p.kind],targets:p.targets.map(t=>({rel:t.rel,label:catalog[t.rel]||(p.kind==='purge'||p.recoveryAction==='complete-backup-deletion'?'所选加密备份（删除后无法恢复）':t.rel),files:t.files||0,bytes:t.bytes||0,present:t.before!==null,willRestore:t.after!==null})),backupID:p.backupID||'',keychainIncluded:false,requiresClosedApps:true,recoveryAction:p.recoveryAction||'',permanentDeletion:p.kind==='purge'||p.recoveryAction==='complete-backup-deletion'};}
function plan(c,input){const release=access.acquire(c,{recovery:input.kind==='recover'});try{
 if(input.kind==='recover')return recoveryPlan(c);
 stopped(c);if(input.kind==='purge')return purgePlan(c,input.backup);if(input.kind==='restore'){
  owned(c);backupRecord(c,vault.validID(input.backup));const m=vault.verify(c,input.backup);if(m.targets.some(t=>t.rel.startsWith('login-browser/')))browserOwned(c);
  const targets=m.targets.map(t=>{const now=io.tree(target(c,t.rel).absolute);return {rel:t.rel,before:now.digest,after:t.digest,files:t.files,bytes:t.bytes};});
  return storePlan(c,{schema:1,kind:'restore',backupID:m.id,targets});
 }
 const ts=selected(c,input.kind);if(input.kind!=='backup'&&!ts.some(t=>t.digest!==null))throw Error('No matching local data to clear');
 return storePlan(c,{schema:1,kind:input.kind,targets:ts.map(t=>({rel:t.rel,before:t.digest,after:input.kind==='backup'?t.digest:null,files:t.files,bytes:t.bytes}))});
 }finally{release();}}
function checkedPlan(c,id){const f=planPath(c,id);io.safe(f);const p=cfg.readJSON(f);if(p.schema!==1||p.environment!==c.name||p.id!==id||p.configHash!==cfg.fingerprint(c)||!Number.isFinite(p.at)||Date.now()-p.at>30*60*1000)throw Error('Local data preview expired or config changed; preview again');if(!Array.isArray(p.targets)||p.targets.length>20)throw Error('Invalid local data preview');return p;}
function work(c,id){return path.join(vault.base(c),'work',vault.validID(id));}
function journal(c,j){io.write(access.pending(c),j);}
function checkJournal(c,j){if(j.schema!==1||j.environment!==c.name||j.configHash!==cfg.fingerprint(c)||!['applying','committed','recovering'].includes(j.state)||!Array.isArray(j.targets)||j.targets.length>20)throw Error('Invalid interrupted local data operation');vault.validID(j.id);const rels=new Set();for(const t of j.targets){target(c,t.rel);if(rels.has(t.rel))throw Error('Duplicate recovery target');rels.add(t.rel);for(const k of ['before','after'])if(t[k]!==null&&!/^[a-f0-9]{64}$/.test(t[k]))throw Error('Invalid recovery hash');}return j;}
function receipt(c,j,state){const p=path.join(vault.base(c),'receipts',j.id+'.json');io.mkdir(path.dirname(p));io.write(p,{...j,state,finishedAt:new Date().toISOString()});}
function pruneAutomatic(c,keepPerKind=1){
 const rows=history(c).filter(r=>r.automatic&&r.usable),kept=new Set(),removed=[];
 for(const row of rows){const key=row.backupKind||row.kind;if(kept.has(key)){try{const dir=backupDir(c,row.id);vault.verify(c,row.id);io.remove(dir,io.ARCHIVE_LIMITS);removed.push(row.id);}catch{}}else kept.add(key);}
 return removed;
}
function apply(c,id){const preview=checkedPlan(c,id),release=access.acquire(c,{recovery:preview.kind==='recover'});try{
 const p=checkedPlan(c,id);if(p.kind==='recover')return recover(c,p);if(p.kind==='purge')return purgeApply(c,p);
 owned(c);stopped(c);if(p.targets.some(t=>t.rel.startsWith('login-browser/')))browserOwned(c);
 for(const t of p.targets)io.same(target(c,t.rel).absolute,t.before);
 let desired;
 if(p.kind==='restore'){backupRecord(c,p.backupID);desired=vault.verify(c,p.backupID);if(JSON.stringify(p.targets.map(t=>[t.rel,t.after]))!==JSON.stringify(desired.targets.map(t=>[t.rel,t.digest])))throw Error('Backup differs from preview');}
 else if(!Object.hasOwn(groups,p.kind)||JSON.stringify(p.targets.map(t=>t.rel))!==JSON.stringify(groups[p.kind]))throw Error('Invalid local data selection');
 const backup=vault.create(c,p.targets.map(t=>target(c,t.rel)),p.kind==='restore'?'restore':p.kind,{automatic:p.kind!=='backup'});
 if(p.kind==='backup'){io.remove(planPath(c,id));return {environment:c.name,kind:p.kind,state:'completed',backupID:backup.id,changed:false};}
 // Verify the same preview again after backup; no destructive action if a writer raced it.
 stopped(c);for(const t of p.targets)io.same(target(c,t.rel).absolute,t.before);
 const j={schema:1,id:vault.newID(),environment:c.name,configHash:cfg.fingerprint(c),kind:p.kind,backupID:backup.id,state:'applying',targets:p.targets.filter(t=>t.before!==t.after)};
 io.mkdir(work(c,j.id));journal(c,j);
 // The durable pending marker blocks launchers until commit or explicit recovery.
 for(let i=0;i<j.targets.length;i++){const t=j.targets[i];if(t.after!==null){const src=desired.targets.find(v=>v.rel===t.rel);vault.extract(c,p.backupID,src,path.join(work(c,j.id),'new-'+i));}}
 stopped(c);for(const t of j.targets)io.same(target(c,t.rel).absolute,t.before);
 for(let i=0;i<j.targets.length;i++){
  const t=j.targets[i],dest=target(c,t.rel).absolute;stopped(c);io.same(dest,t.before);
  if(t.before!==null)io.rename(dest,path.join(work(c,j.id),'old-'+i));
  if(t.after!==null){io.mkdir(path.dirname(dest));io.rename(path.join(work(c,j.id),'new-'+i),dest);}
  io.same(dest,t.after);
 }
 j.state='committed';journal(c,j);receipt(c,j,'completed');io.remove(planPath(c,id));
 // Originals are temporary, private recovery files; retained if cleanup is interrupted.
 io.remove(work(c,j.id),io.WORK_LIMITS);io.unlink(access.pending(c));
 const pruned=pruneAutomatic(c);
 return {environment:c.name,kind:p.kind,state:'completed',backupID:backup.id,prunedAutomaticBackups:pruned.length,changed:j.targets.length>0,keychainChanged:false,identityChanged:false};
 }finally{release();}}
function recoveryState(c,j){return j.targets.map((t,i)=>{
 const actual=io.tree(target(c,t.rel).absolute).digest,old=io.tree(path.join(work(c,j.id),'old-'+i)).digest;
 if(j.state==='committed'){if(actual!==t.after)throw Error('Local data changed after interrupted commit; recovery refuses to overwrite it');}
 else if(old!==null){if(old!==t.before||actual!==null&&actual!==t.after)throw Error('Local data recovery conflict; newer files are preserved');}
 else if(actual!==t.before&&!(t.before===null&&actual===t.after))throw Error('Local data recovery conflict; originals cannot be confirmed');
 return {actual,old};});}
function recoveryPlan(c){owned(c);stopped(c);io.safe(access.pending(c));const raw=cfg.readJSON(access.pending(c));if(raw.kind==='purge')return purgeRecoveryPlan(c,raw);const j=checkJournal(c,raw),state=recoveryState(c,j);return storePlan(c,{schema:1,kind:'recover',targets:j.targets,pendingHash:cfg.hash(fs.readFileSync(access.pending(c))),recoveryState:state});}
function recover(c,p){owned(c);stopped(c);const f=access.pending(c);io.safe(f);if(cfg.hash(fs.readFileSync(f))!==p.pendingHash)throw Error('Recovery changed since preview; preview again');const raw=cfg.readJSON(f);if(raw.kind==='purge')return purgeRecover(c,p,raw);const j=checkJournal(c,raw),state=recoveryState(c,j);if(JSON.stringify(state)!==JSON.stringify(p.recoveryState))throw Error('Recovery changed since preview; preview again');
 if(j.state!=='committed'){
  j.state='recovering';journal(c,j);
  for(let i=j.targets.length-1;i>=0;i--){stopped(c);const t=j.targets[i],dest=target(c,t.rel).absolute;const now=recoveryState(c,j)[i];
   if(now.old!==null){if(now.actual!==null)io.rename(dest,path.join(work(c,j.id),'discard-'+i));io.rename(path.join(work(c,j.id),'old-'+i),dest);}
   else if(t.before===null&&now.actual!==null)io.rename(dest,path.join(work(c,j.id),'discard-'+i));
  }
  for(const t of j.targets)io.same(target(c,t.rel).absolute,t.before);
 }
 receipt(c,j,j.state==='committed'?'completed':'recovered');io.remove(work(c,j.id),io.WORK_LIMITS);io.unlink(f);io.remove(planPath(c,p.id));return {environment:c.name,kind:'recover',state:'completed',backupID:j.backupID,rolledBack:j.state!=='committed'};
}

function backupDir(c,id){return path.join(vault.base(c),'backups',vault.validID(id));}
function purgePlan(c,id){owned(c);id=vault.validID(id);const tree=io.tree(backupDir(c,id),io.ARCHIVE_LIMITS);if(tree.digest===null)throw Error('Selected backup no longer exists');
 return storePlan(c,{schema:1,kind:'purge',backupID:id,targets:[{rel:'backups/'+id,before:tree.digest,after:null,files:tree.files,bytes:tree.bytes}]});}
function purgeCheck(c,j){if(j.schema!==1||j.kind!=='purge'||j.environment!==c.name||j.configHash!==cfg.fingerprint(c)||!['applying','committed'].includes(j.state)||!Array.isArray(j.entries)||j.entries.length>io.ARCHIVE_LIMITS.maxEntries)throw Error('Invalid interrupted backup deletion');vault.validID(j.id);vault.validID(j.backupID);if(cfg.hash(JSON.stringify(j.entries))!==j.before)throw Error('Invalid backup deletion fingerprint');return j;}
function purgeRemaining(c,j){const source=io.tree(backupDir(c,j.backupID),io.ARCHIVE_LIMITS),held=io.tree(path.join(work(c,j.id),'purge'),io.ARCHIVE_LIMITS);if(source.digest!==null){if(source.digest!==j.before||held.digest!==null||j.state==='committed')throw Error('Backup deletion conflict; newer files are preserved');return {source:source.digest,held:held.digest};}
 // Once deletion starts it can only be completed. Refuse additions or changes in the
 // quarantine, while allowing entries already removed by an interrupted rm.
 const expected=new Map(j.entries.map(e=>[e.path,e]));for(const entry of held.entries)if(JSON.stringify(entry)!==JSON.stringify(expected.get(entry.path)))throw Error('Backup deletion conflict; newer files are preserved');
 return {source:null,held:held.digest};}
function purgeApply(c,p){owned(c);stopped(c);vault.validID(p.backupID);if(p.targets.length!==1||p.targets[0].rel!=='backups/'+p.backupID||p.targets[0].after!==null)throw Error('Invalid backup deletion preview');
 const source=backupDir(c,p.backupID);io.same(source,p.targets[0].before,io.ARCHIVE_LIMITS);const tree=io.tree(source,io.ARCHIVE_LIMITS);if(tree.digest===null)throw Error('Selected backup no longer exists');
 const j={schema:1,id:vault.newID(),environment:c.name,configHash:cfg.fingerprint(c),kind:'purge',backupID:p.backupID,state:'applying',before:tree.digest,entries:tree.entries,targets:p.targets};io.mkdir(work(c,j.id));journal(c,j);io.same(source,j.before,io.ARCHIVE_LIMITS);io.rename(source,path.join(work(c,j.id),'purge'));j.state='committed';journal(c,j);return finishPurge(c,p,j);
}
function finishPurge(c,p,j){purgeRemaining(c,j);const source=backupDir(c,j.backupID);if(fs.existsSync(source)){io.same(source,j.before,io.ARCHIVE_LIMITS);io.rename(source,path.join(work(c,j.id),'purge'));}j.state='committed';journal(c,j);purgeRemaining(c,j);io.remove(path.join(work(c,j.id),'purge'),io.ARCHIVE_LIMITS);receipt(c,{...j,entries:undefined},'completed');io.remove(work(c,j.id),io.WORK_LIMITS);io.unlink(access.pending(c));io.remove(planPath(c,p.id));return {environment:c.name,kind:p.kind,state:'completed',deletedBackupID:j.backupID,backupID:'',changed:true,rolledBack:false};}
function purgeRecoveryPlan(c,raw){const j=purgeCheck(c,raw),state=purgeRemaining(c,j);return storePlan(c,{schema:1,kind:'recover',targets:j.targets,pendingHash:cfg.hash(fs.readFileSync(access.pending(c))),recoveryState:state,recoveryAction:'complete-backup-deletion'});}
function purgeRecover(c,p,raw){const j=purgeCheck(c,raw);if(JSON.stringify(purgeRemaining(c,j))!==JSON.stringify(p.recoveryState))throw Error('Recovery changed since preview; preview again');return finishPurge(c,p,j);}

module.exports={inventory,plan,apply,history,externalAudit,kindTitle,pruneAutomatic};
