'use strict';
// A program change owns only the paired executable/source pointers. Credentials,
// browser storage, identity, workspaces and routing never enter its history.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('./config.cjs'),io=require('./local-data-fs.cjs'),catalog=require('./program-catalog.cjs');
const base=n=>path.join(cfg.envDir(n),'program-versions');
const id=()=>Date.now()+'-'+crypto.randomBytes(8).toString('hex');
function file(n,key){cfg.name(n);if(!/^\d+-[a-f0-9]{16}$/.test(key||''))throw Error('请重新预览程序版本');return path.join(base(n),key+'.json');}
function read(n,key){const f=file(n,key);io.safe(f);const st=fs.lstatSync(f);if(!st.isFile()||(require('./platform/posix.cjs').mode(st)&0o077)||st.size>32768)throw Error('程序版本记录权限或大小异常');const j=cfg.readJSON(f);if(j.schema!==1||j.environment!==n||j.id!==key)throw Error('程序版本记录不属于这个环境');return j;}
function records(n){io.safe(base(n));if(!fs.existsSync(base(n)))return [];const names=fs.readdirSync(base(n));if(names.length>1024)throw Error('程序版本记录过多，请先查看本地资料');return names.filter(f=>/^\d+-[a-f0-9]{16}\.json$/.test(f)).sort().reverse().map(f=>read(n,f.slice(0,-5)));}
function checkedPair(extension,binary,deps={}){
 const a=(deps.audit||require('./vscode.cjs').auditSource)(extension);
 const b=(deps.inspectBinary||require('./browser-handoff.cjs').inspect)(binary);
 const bundled=(deps.inspectBinary||require('./browser-handoff.cjs').inspect)(a.binary);
 if(a.version!==b.version||b.binaryHash!==bundled.binaryHash)throw Error('插件和 CLI 不是同一套程序，请选择配套版本');
 return {extension,binary,binaryPolicy:'bundled',version:a.version,sourceHash:a.treeHash,binaryHash:b.binaryHash};
}
function current(c,deps={}){const s=require('./desktop-settings.cjs').read(c.name);return {...checkedPair(s.extension,c.binary,deps),binaryPolicy:c.binaryPolicy};}
function settingsHash(n){return cfg.hash(JSON.stringify(require('./desktop-settings.cjs').read(n)));}
function summary(j){return {id:j.id,environment:j.environment,state:j.state,fromVersion:j.from?.version||'未知',toVersion:j.to.version,direction:j.direction,createdAt:j.createdAt,endsUnfinishedPreparation:!!j.preparations?.length,preservesAccounts:true,preservesIdentity:true,preservesConversations:true,requiresStoppedSessions:true,requiresReprepare:true,clashModified:false,systemNetworkModified:false};}
function preparations(c,direction){
 const jobs=require('./desktop-workflow.cjs').list(c.name).filter(j=>!['completed','abandoned'].includes(j.state));
 if(jobs.some(j=>j.ownerRunning))throw Error('程序准备还在运行，请等待它结束，再切换版本');
 if(jobs.length&&direction!=='rollback')throw Error('请先完成或结束当前准备流程，再切换程序版本');
 const extension=require('./desktop-settings.cjs').read(c.name).extension;
 return jobs.map(j=>{const f=path.join(cfg.home(),'workflows',j.id+'.json');io.safe(f);const raw=cfg.readJSON(f);for(const pid of [raw.ownerPid,raw.childPid])if(pid){if(!Number.isSafeInteger(pid)||pid<=0)throw Error('程序准备进程记录异常，请先核对');try{process.kill(pid,0);throw Error('程序准备还在运行，请等待它结束，再切换版本');}catch(e){if(e.code!=='ESRCH')throw e;}}if(raw.environment!==c.name||raw.input?.binary!==c.binary||raw.input?.extension!==extension)throw Error('另一个未完成流程涉及不同程序，请先到设置向导结束它，再恢复版本');return {id:j.id,hash:cfg.hash(fs.readFileSync(f))};});
}
function status(n,deps={}){
 cfg.name(n);const installed=fs.existsSync(path.join(cfg.envDir(n),'managed.json'));
 const installer=require('./extension-installer.cjs');
 const available=catalog.downloadable.map(version=>({...installer.status(deps.installer||{},version),recommended:version===catalog.recommended,reviewedLocally:catalog.reviewed.includes(version)}));
 if(!installed)return {environment:n,configured:false,recommended:catalog.recommended,available,history:[],rollback:[],current:null,blockers:[]};
 const c=cfg.load(n);let selected=null,reason='';
 try{selected=current(c,deps);}catch{reason='当前插件与 CLI 的配套关系尚未确认。重新准备已验证版本即可；账号资料保留。';}
 const history=records(n),rollback=[];
 for(const j of history){
  // Also expose a crash between the deployment commit and the final receipt.
  if(j.storageRetired===true||!j.from||!['applying','saved'].includes(j.state))continue;
  if(selected&&j.from.extension===selected.extension&&j.from.binary===selected.binary&&j.from.binaryPolicy===selected.binaryPolicy)continue;
  if(rollback.some(r=>r.version===j.from.version))continue;
  try{const pair=checkedPair(j.from.extension,j.from.binary,deps);if(pair.sourceHash!==j.from.sourceHash||pair.binaryHash!==j.from.binaryHash)continue;rollback.push({id:j.id,version:j.from.version});}catch{}
 }
 const sessions=(deps.sessions||require('./environment-sessions.cjs').inspect)(n);
 return {environment:n,configured:true,recommended:catalog.recommended,available,current:selected?{extensionVersion:selected.version,cliVersion:selected.version,paired:selected.binaryPolicy==='bundled',source:selected.extension}:null,reason,history:history.slice(0,12).map(summary),rollback,blockers:sessions.sessions||[],serviceLoaded:sessions.serviceLoaded===true,automaticUpdates:false,catalogScope:'CC Care 已验证版本；不是官方最新版本列表'};
}
function plan(n,input={},deps={}){
 require('./environments.cjs').assertUsable(n);const c=cfg.load(n);require('./connection-safety.cjs').ordinarySetup({},c);
 if(!input||typeof input!=='object'||Object.keys(input).some(k=>!['version','rollback'].includes(k))||Boolean(input.version)===Boolean(input.rollback))throw Error('请选择要使用或恢复的程序版本');
 let to,direction='update';
 if(input.rollback){const old=read(n,input.rollback);if(old.storageRetired===true||!old.from||!['saved','applying'].includes(old.state))throw Error('没有可恢复的上一套程序');to=checkedPair(old.from.extension,old.from.binary,deps);if(to.sourceHash!==old.from.sourceHash||to.binaryHash!==old.from.binaryHash)throw Error('上一版安装文件已经变化，请重新下载对应的已验证版本');to.binaryPolicy=old.from.binaryPolicy;direction='rollback';}
 else{const downloaded=require('./extension-installer.cjs').status(deps.installer||{},input.version);if(!downloaded.ready)throw Error('请先下载并检查这个版本；下载不会更换正在使用的程序');to=checkedPair(downloaded.extension,downloaded.binary,deps);}
 let from=null;try{from=current(c,deps);}catch{}
 if(from&&JSON.stringify(from)===JSON.stringify(to))throw Error('当前已经使用这套插件和 CLI，无需重复切换');
 const j={schema:1,id:id(),environment:n,state:'review',direction,createdAt:Date.now(),profileHash:cfg.fingerprint(c),settingsHash:settingsHash(n),preparations:preparations(c,direction),from,to};io.write(file(n,j.id),j);return summary(j);
}
function apply(n,key,deps={}){return require('./environment-sessions.cjs').withLock(()=>{
 const c=cfg.load(n),release=require('./data-access.cjs').acquire(c,{shared:true});
 try{
  require('./environments.cjs').assertUsable(n);require('./connection-safety.cjs').ordinarySetup({},c);
  const j=read(n,key);if(j.storageRetired===true||j.state!=='review'||Date.now()<j.createdAt||Date.now()-j.createdAt>15*60*1000||j.profileHash!==cfg.fingerprint(c)||j.settingsHash!==settingsHash(n))throw Error('程序或设置已变化，请重新预览版本切换');
  const s=(deps.sessions||require('./environment-sessions.cjs').inspect)(n);if(s.busy||s.serviceLoaded)throw Error('请先保存工作，退出本环境的 CLI、VSCode 和 Firefox，并点击“停止后台保护”，再应用版本');
  if(JSON.stringify(preparations(c,j.direction))!==JSON.stringify(j.preparations||[]))throw Error('程序准备记录已变化，请重新预览版本切换');
  const to=checkedPair(j.to.extension,j.to.binary,deps);if(to.sourceHash!==j.to.sourceHash||to.binaryHash!==j.to.binaryHash)throw Error('准备好的程序文件已变化，请重新检查版本');
  if(!['managed','bundled'].includes(j.to.binaryPolicy))throw Error('程序选择策略无效');
  // Never restore an old complete managed.json: current routing must survive a
  // rollback even if the user changed nodes since installing that old version.
  const next=cfg.validate({...c,binary:to.binary,binaryPolicy:j.to.binaryPolicy});
  const settings={...require('./desktop-settings.cjs').read(n),extension:to.extension};
  const deploy=require('./deploy.cjs'),operations=[deploy.target(path.join(cfg.envDir(n),'managed.json'),JSON.stringify(next,null,2)+'\n','profile'),deploy.target(path.join(cfg.envDir(n),'desktop-settings.json'),JSON.stringify(settings,null,2)+'\n','file')].filter(op=>op.before!==op.after);
  j.state='applying';io.write(file(n,key),j);
  const result=deploy.apply({schema:1,environment:n,operations});
  // An idle failed preparation of this exact program must not trap the user
  // before rollback. Its completed writes remain, then normal preparation runs
  // afresh for the selected old code. No running or unrelated workflow is ended.
  for(const pending of j.preparations||[])require('./desktop-workflow.cjs').abandon(pending.id);
  j.state='saved';j.deployment=result.deployment;io.write(file(n,key),j);
  return {...summary(j),saved:true,ready:false,nextAction:'重新准备插件、CLI 和后台；启动后再检查连接。程序回退不回退账号、会话或节点。'};
 }finally{release();}
});}
module.exports={status,plan,apply,checkedPair};
