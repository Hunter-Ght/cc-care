'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cfg=require('./config.cjs'),deploy=require('./deploy.cjs');
function isContainerBackend(env) {
 try{return require('./strict-container.cjs').backend(env)==='container';}catch{return false;}
}
function options(i) {
 require('./connection-safety.cjs').ordinarySetup(i);
 const region=i.regionLanguage===undefined?{}:{region:require('./region.cjs').validatePolicy({mode:'exit-ip',language:i.regionLanguage})};
 const pureContainer=isContainerBackend(i.env)&&!i.binary;
 if(i.backend==='private'){const c=cfg.load(i.env);if(!c.engine)throw Error('先准备专用代理');if(i.node&&i.node!==c.expectedNode)throw Error('更换节点请在专用连接页重新导入');return {...(pureContainer?{}:{binary:i.binary}),expectedCountry:String(i.country||c.expectedCountry).toUpperCase(),...region};}

 const controller=i.controllerURL?{url:i.controllerURL}:{socketPath:i.socket};if(i.secret)controller.secretFile=i.secret;
 const options={expectedNode:i.node,expectedCountry:String(i.country||'').toUpperCase(),upstream:i.upstream,guardPort:Number(i.port),...(pureContainer?{}:{binary:i.binary}),controller,...region};
 if(Object.prototype.hasOwnProperty.call(i,'nodeProvider')){if(i.nodeProvider!==''&&i.nodeProvider!==null&&i.nodeProvider!==undefined)require('./provider-nodes.cjs').providerName(i.nodeProvider);options.nodeProvider=i.nodeProvider||undefined;if(i.nodeProvider)options.routeRoot=require('./provider-nodes.cjs').groupName({name:cfg.name(i.env)});}
 if(i.proxyClient){options.proxyClient=require('./proxy-clients.cjs').id(i.proxyClient);options.proxyClientBinding=require('./proxy-clients.cjs').bind(i.proxyClient,i.script);}
 return options;
}
function plan(i) {
 require('./environments.cjs').assertUsable(i.env);
 const current=cfg.load(i.env);require('./connection-safety.cjs').ordinarySetup(i,current);const selected=options(i);
 if(current.nodeProvider&&Object.prototype.hasOwnProperty.call(selected,'nodeProvider')&&!selected.nodeProvider)selected.routeRoot=null;
 const next=cfg.validate({...current,...selected});
 let policyRebound=null;

 for(const other of cfg.profiles().filter(p=>p.name!==current.name&&p.mode==='guarded')) {
  const used=[other.guardPort,Number(new URL(other.upstream).port)];
  if([next.guardPort,Number(new URL(next.upstream).port)].some(p=>used.includes(p)))throw Error('Ports overlap another CAC environment');
 }
 const operations=[];
 const desktopSettings=require('./desktop-settings.cjs').read(current.name);
 const extensionChanged=Boolean(i.extension)&&i.extension!==desktopSettings.extension;
 if(i.extension){
  if(typeof i.extension!=='string'||!path.isAbsolute(i.extension)||/[\0\r\n]/.test(i.extension))throw Error('Choose an absolute local extension directory');
  // Persist the selected source in the same transaction as its paired backend.
  // Executable content is still independently audited before preparing it.
  desktopSettings.extension=i.extension;
 }
 if(next.proxyClientBinding)desktopSettings.script=next.proxyClientBinding.scriptPath;

 operations.push(deploy.target(path.join(cfg.envDir(current.name),'managed.json'),JSON.stringify(next,null,2)+'\n','profile'));
 if(next.proxyClientBinding||i.policy||i.extension)operations.push(deploy.target(path.join(cfg.envDir(current.name),'desktop-settings.json'),JSON.stringify(desktopSettings,null,2)+'\n','file'));
 const changes=Object.keys({...selected,...(policyRebound?{networkPolicy:next.networkPolicy}:{})}).filter(k=>JSON.stringify(current[k])!==JSON.stringify(next[k]));
 if(extensionChanged)changes.push('extension');
 const id=Date.now()+'-'+crypto.randomBytes(4).toString('hex');
 cfg.writeJSON(path.join(cfg.envDir(current.name),'profile-plans',id+'.json'),{schema:1,environment:current.name,id,operations:operations.filter(op=>op.before!==op.after),policyRebound});
 return {id,environment:current.name,changes,policyRebound,preservesIdentity:true,requiresVSCodeReharden:true,requiresDeployAndGuardRestart:true};
}
function apply(n,id) {
 return require('./environment-sessions.cjs').withLock(()=>applyUnlocked(n,id));
}
function applyUnlocked(n,id) {
 require('./environments.cjs').assertUsable(n);
 if(!/^\d+-[a-f0-9]{8}$/.test(id||''))throw Error('Invalid profile plan');
 const c=cfg.load(n),p=cfg.readJSON(path.join(cfg.envDir(n),'profile-plans',id+'.json'));
 require('./connection-safety.cjs').ordinarySetup({},c);
 for(const op of p.operations||[])if(op.kind==='profile'){
  const next=JSON.parse(op.after);require('./connection-safety.cjs').ordinarySetup({},next);
  if(JSON.stringify(next.region)!==JSON.stringify(c.region)&&require('./region.cjs').localeFor(next,next.expectedCountry)!=='en-US'){
   const trial=p.languageTrial;
   if(!trial?.passed||trial.language!==next.region.language||trial.locale!==require('./region.cjs').localeFor(next,next.expectedCountry)||!Number.isFinite(trial.measuredAt)||Date.now()<trial.measuredAt||Date.now()-trial.measuredAt>300000||trial.binaryHash!==require('./privacy.cjs').fileHash(c.browser.binary))throw Error('地区语言缺少当前 Firefox 的有效实测，请重新预览；不会按本机语言放行');
  }
 }
 if(p.environment!==n)throw Error('Profile plan environment mismatch');
 require('./vscode.cjs').ensureStopped(c);require('./browser.cjs').ensureStopped(c);
 return {...deploy.apply(p),preservesIdentity:true,requiresVSCodeReharden:true,requiresDeployAndGuardRestart:true};
}
module.exports={plan,apply,options};
