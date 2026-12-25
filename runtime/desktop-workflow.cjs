'use strict';
// One durable step per request. Restarting the GUI never infers success from a
// previously running step. No credentials or OAuth links enter this journal.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const cfg=require('./config.cjs');
const root=()=>path.join(cfg.home(),'workflows');
const file=id=>{if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('Invalid workflow ID');return path.join(root(),id+'.json');};
const live=pid=>{if(!Number.isInteger(pid)||pid<=0)return false;try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}};
function isContainerBackend(env) {
 try{return require('./strict-container.cjs').backend(env)==='container';}catch{return false;}
}
// Container backend without a Mac Claude program: the container provides the
// device identity, so no native privacy verification runs. The dedicated VSCode
// panel is prepared when the reviewed extension is given (its backend runs in
// the container too); without it this is the pure container setup.
function noMacClaudeInput(i) {
 return isContainerBackend(i.env)&&!i.binary;
}
function isPureContainerInput(i) {
 return noMacClaudeInput(i)&&!i.extension;
}
function input(value) {
 if(!value||typeof value!=='object')throw Error('Invalid setup input');cfg.name(value.env);
 const keys=['env','backend','proxyClient','controllerURL','node','nodeProvider','country','socket','secret','upstream','port','binary','extension','script','firefox','policy'];
 const result=Object.fromEntries(keys.map(k=>[k,String(value[k]||'')]));result.country=result.country.toUpperCase();
 const saved=path.join(cfg.envDir(result.env),'managed.json');
 require('./connection-safety.cjs').ordinarySetup(result,fs.existsSync(saved)?cfg.load(result.env):null);
 const noMac=noMacClaudeInput(result);
 const required=noMac?[...(result.extension?['extension']:[]),...(result.backend==='private'?[]:['script']),'firefox']:(result.backend==='private'?['binary','extension','firefox']:['binary','extension','script','firefox']);
 for(const k of required)if(!path.isAbsolute(result[k])||!fs.existsSync(result[k]))throw Error('Setup requires installed software and an existing associated script: '+k);
 for(const k of (noMac?['firefox']:['binary','firefox']))fs.accessSync(result[k],fs.constants.X_OK);
 if(result.policy){if(!path.isAbsolute(result.policy))throw Error('Policy file must use an absolute path');require('./network-policy.cjs').validatePolicy(cfg.readJSON(result.policy));}
 if(result.backend==='private'){if(!cfg.load(result.env).engine)throw Error('先准备专用代理');result.script='';result.policy='';}else if(result.proxyClient)require('./proxy-clients.cjs').bind(result.proxyClient,result.script);
 return result;
}
function build(i) {
 require('./connection-safety.cjs').ordinarySetup(i);
 const e=['--env',i.env];
 const pureContainer=isPureContainerInput(i),noMac=noMacClaudeInput(i);
 const operations=[
  {label:'保存这套配置',args:['desktop','ensure-environment',JSON.stringify(i)]},
  ...(i.backend==='private'?[{label:'准备内置代理引擎',args:['desktop','private-engine-runtime-prepare',i.env]}]:[]),
  ...(noMac?[]:[
   {label:'检查 Claude 程序',args:['privacy','verify',...e,'--binary',i.binary]},
   {label:'启用设备信息保护',args:['privacy','enable',...e,'--binary',i.binary]},
  ]),
  {label:'设置登录用 Firefox',args:['browser','configure',...e,'--binary',i.firefox,'--apply']},
  // Default: stop Firefox from updating itself under the dedicated window (a profile preference on macOS; a first launch applies it again). Never fails the run; a user's earlier choice to keep updates is respected.
  {label:'关闭 Firefox 自动更新',args:['browser','firefox-updates','default',...e]},
 ];
 if(!pureContainer)operations.push({label:noMac?'准备专用 VSCode 面板（后台在隔离容器）':'准备专用 Claude 插件',args:['vscode','harden',...e,'--extension',i.extension,'--apply']});
 operations.push({label:i.backend==='private'?'预览专用后台服务':'预览 Clash 配置',args:['deploy','plan',...e,...(i.backend==='private'?[]:['--script',i.script]),'--service']});
 return operations;
}
function summary(j) {
 return {id:j.id,environment:j.environment,state:j.state,ownerRunning:j.state==='running'&&(live(j.ownerPid)||live(j.childPid)),next:j.index,total:j.steps.length,steps:j.steps.map((s,k)=>({label:s.label,state:k<j.index?'completed':k===j.index?j.state:'pending'})),error:j.error||null,...(j.preparedProfileHash?{preparedProfileHash:j.preparedProfileHash}:{}),...(typeof j.runtime==='string'?{runtime:j.runtime}:{}),requiresVergeReload:j.input?.backend!=='private',authenticatedAcceptance:false};
}
function load(id) {return cfg.readJSON(file(id));}
function list(n) {
 cfg.name(n);if(!fs.existsSync(root()))return [];
 return fs.readdirSync(root()).filter(n=>/^\d+-[a-f0-9]{8}\.json$/.test(n)).sort().reverse().map(n=>load(n.slice(0,-5))).filter(j=>j.environment===n).map(summary);
}
function sources(i) {
 return Object.fromEntries(['binary','firefox','script','policy'].filter(k=>i[k]).map(k=>[k,cfg.hash(fs.readFileSync(i[k]))]).concat(i.extension?[['extension',require('./vscode.cjs').auditSource(i.extension).treeHash]]:[]));
}
function start(value) {
 const i=input(value);
 if(list(i.env).some(j=>!['completed','abandoned'].includes(j.state)))throw Error('Unfinished setup exists; inspect and resume it or explicitly abandon it first');
 if(i.extension)require('./vscode.cjs').auditSource(i.extension);
 const id=Date.now()+'-'+crypto.randomBytes(4).toString('hex');
 const j={schema:1,id,environment:i.env,input:i,sourceHashes:sources(i),runtime:require('./release.cjs').identity(),state:'pending',index:0,steps:build(i),createdAt:new Date().toISOString()};
 cfg.writeJSON(file(id),j);require('./desktop-settings.cjs').save(i.env,i);return summary(j);
}
function repairCandidate(id){
 const j=load(id);requireIdle(j);
 if(!['pending','failed'].includes(j.state)||j.index!==0||j.input?.backend!=='private'||j.steps?.[0]?.args?.[1]!=='ensure-environment')throw Error('这条恢复入口只用于尚未完成保存步骤的独立连接');
 if(fs.existsSync(path.join(cfg.home(),'deployment.lock'))||require('./desktop.cjs').deploymentHistory().some(r=>['applying','rollback-applying'].includes(r.state)))throw Error('请先处理未完成的部署恢复，再修复设置');
 const i=input(j.input),c=cfg.load(j.environment);
 if(!c.engine||c.expectedNode!==i.node||c.expectedCountry!==i.country)throw Error('已保存的节点或国家发生变化，请返回第二步核对，不能用旧流程覆盖');
 if(require('./deploy.cjs').serviceLoaded(c.name))throw Error('请先停止后台保护，再修复程序设置');
 if(JSON.stringify(sources(i))!==JSON.stringify(j.sourceHashes))throw Error('准备文件已经变化，请重新选择软件并开始新的设置');
 return {j,i,c};
}
const repairFile=id=>{if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('请先预览需要补存的设置');return path.join(cfg.home(),'workflow-repairs',id+'.json');};
function repairPlan(id){
 const {j,i}=repairCandidate(id),p=require('./desktop-profile.cjs').plan(i);
 if(p.changes.some(k=>!['binary','extension'].includes(k)))throw Error('恢复方案超出程序设置范围，请重新检查');
 cfg.writeJSON(repairFile(p.id),{schema:1,id:p.id,workflowID:id,environment:j.environment,workflowHash:cfg.hash(fs.readFileSync(file(id)))});
 return {id:p.id,workflowID:id,environment:j.environment,changes:p.changes,binary:i.binary,restartsPreparation:true,clashModified:false,systemNetworkModified:false};
}
function repair(id,planID){
 const p=cfg.readJSON(repairFile(planID)),{j,i}=repairCandidate(id);
 if(p.schema!==1||p.id!==planID||p.workflowID!==id||p.environment!==j.environment||p.workflowHash!==cfg.hash(fs.readFileSync(file(id))))throw Error('设置记录已改变，请重新预览恢复方案');
 require('./desktop-profile.cjs').apply(j.environment,planID);
 j.state='abandoned';j.ownerPid=null;j.childPid=null;j.recovery='restart-after-reviewed-program-save';cfg.writeJSON(file(id),j);
 // Restart all verification with the current runtime. Never carry completed
 // checks across versions or make a stale workflow eligible for resume.
 const next=start(i);j.supersededBy=next.id;cfg.writeJSON(file(id),j);return next;
}
function requireIdle(j) {if(live(j.ownerPid)||live(j.childPid))throw Error('Workflow process is still running; do not start a second copy');}
function resume(id) {
 const j=load(id);requireIdle(j);
 if(['completed','abandoned'].includes(j.state))throw Error('Workflow cannot be resumed');
 if(j.runtime!==require('./release.cjs').identity())throw Error('CAC implementation changed; abandon the old workflow and start a freshly checked setup');
 if(JSON.stringify(sources(input(j.input)))!==JSON.stringify(j.sourceHashes))throw Error('Setup inputs changed since start; inspect and create a new workflow');
 const blocked=fs.existsSync(path.join(cfg.home(),'deployment.lock'));
 const journals=require('./desktop.cjs').deploymentHistory();
 if(blocked||journals.some(r=>['applying','rollback-applying'].includes(r.state)))throw Error('Interrupted deployment needs recovery before resuming setup');
 j.state='pending';j.error=null;j.ownerPid=null;j.childPid=null;cfg.writeJSON(file(id),j);return summary(j);
}
async function next(id,executor) {
 let j=load(id);if(j.state!=='pending')throw Error('Inspect and resume the workflow before running its next step');
 const lock=file(id)+'.lock';let fd;
 try {fd=fs.openSync(lock,'wx',0o600);}catch(e){if(e.code==='EEXIST')throw Error('Workflow lock exists; inspect and resume after its owner has exited');throw e;}
 try {
  j=load(id);if(j.state!=='pending')throw Error('Workflow step already claimed');
  const step=j.steps[j.index];j.state='running';j.ownerPid=process.pid;j.childPid=null;cfg.writeJSON(file(id),j);fs.writeFileSync(fd,String(process.pid));
  const onSpawn=pid=>{j.childPid=pid;cfg.writeJSON(file(id),j);};
  const result=await (executor||execute)(step.args,onSpawn);
  j.ownerPid=null;j.childPid=null;
  if(result.code===0){j.index++;j.state=j.index===j.steps.length?'completed':'pending';j.error=null;if(j.state==='completed')j.preparedProfileHash=cfg.fingerprint(cfg.load(j.environment));}
  else {j.state='failed';j.error=require('./desktop.cjs').redact(result.output).slice(0,6000);}
  cfg.writeJSON(file(id),j);return {...summary(j),result:require('./desktop.cjs').redact(result.output).slice(0,20000)};
 } finally {if(fd!==undefined){fs.closeSync(fd);fs.rmSync(lock,{force:true});}}
}
function execute(args,onSpawn) {
 const desktop=args[0]==='desktop';const argv=desktop?args.slice(1):args;
 return new Promise((resolve,reject)=>{
  const child=spawn(process.execPath,[path.join(__dirname,'..','bin',desktop?'desktop.cjs':'cac.cjs'),...argv],{stdio:['ignore','pipe','pipe'],env:process.env});let text='';
  child.once('spawn',()=>onSpawn(child.pid));
  for(const stream of [child.stdout,child.stderr])stream.on('data',data=>{text=(text+data.toString()).slice(-200000);});
  child.once('error',reject);child.once('close',code=>resolve({code:code??1,output:text}));
 });
}
function clearDeadLock(id) {
 const lock=file(id)+'.lock';if(!fs.existsSync(lock))return;
 if(fs.lstatSync(lock).isSymbolicLink())throw Error('Invalid workflow lock');
 const owner=Number(fs.readFileSync(lock,'utf8'));if(!Number.isInteger(owner)||owner<=0||live(owner))throw Error('Workflow lock owner is invalid or still running');
 fs.rmSync(lock);
}
function recover(id) {const j=load(id);requireIdle(j);clearDeadLock(id);return resume(id);}
function abandon(id) {const j=load(id);requireIdle(j);clearDeadLock(id);j.state='abandoned';cfg.writeJSON(file(id),j);return {...summary(j),changesReverted:false};}
module.exports={start,list,summary,resume:recover,next,abandon,build,input,repairPlan,repair};
