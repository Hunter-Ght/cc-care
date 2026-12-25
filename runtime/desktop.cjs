'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const cfg = require('./config.cjs');
function concreteNodes(proxies) {
  return Object.entries(proxies || {}).filter(([name,p]) => p && typeof p.type === 'string' && !p.all && !/^(direct|reject|rejectdrop|pass|compatible)$/i.test(p.type) && !/^(DIRECT|REJECT|PASS|GLOBAL|COMPATIBLE)$/i.test(name)).map(([name,p]) => ({name,type:p.type})).sort((a,b)=>a.name.localeCompare(b.name));
}
function redact(text) {
  return String(text).replace(/(?:https?|socks5h?):\/\/[^\s"<>]+/gi, raw => {
    try { const u = new URL(raw); return `${u.protocol}//${u.host}${u.pathname}${u.search ? '?[REDACTED]' : ''}`; } catch { return '[URL REDACTED]'; }
  }).replace(/("?(?:authorization|access_token|refresh_token|secret|password|token|code|state)"?\s*[:=]\s*)("[^"\n]*"|[^\s,}\n]+)/gi,'$1[REDACTED]').replaceAll(os.homedir(),'~');
}
function sanitize(value) {
  if (typeof value==='string') return redact(value);
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,/^(secret|token|password|authorization|access_token|refresh_token|code|state|displayEmail)$/i.test(k)?'[REDACTED]':sanitize(v)]));
  return value;
}
function profile(c) {
  const claudeBackend=(()=>{try{return require('./strict-container.cjs').backend(c.name);}catch{return 'native';}})();
  return {...require('./desktop-settings.cjs').read(c.name),label:require('./environments.cjs').label(c.name),backend:c.engine?'private':'shared',claudeBackend,...(c.engine?{connectionOrigin:JSON.stringify(c.engine.origin||{}),connectionTransit:JSON.stringify(c.engine.transit||null),connectionInterface:c.engine.interfaceName,connectionRevision:String(c.engine.expiresAt)}:{}),env:c.name,proxyClient:c.proxyClient||'verge',controllerURL:c.controller?.url||'',...(c.proxyClientBinding?{script:c.proxyClientBinding.scriptPath}:{}),node:c.expectedNode,nodeProvider:c.nodeProvider||'',country:c.expectedCountry,socket:c.controller?.socketPath||'',secret:c.controller?.secretFile||'',upstream:c.upstream,port:String(c.guardPort),binary:c.binary||'',firefox:c.browser?.binary||''};
}
function environmentRows() {
 const environments=require('./environments.cjs'),sessions=require('./environment-sessions.cjs');
 return environments.list().map(row=>{
  let observed;try{observed=sessions.inspect(row.environment);}catch{observed={busy:true,sessions:[{kind:'unverified',reason:'无法核实这个环境的会话，请先查看状态，不能直接切换。'}]};}
  let node='',country='',account=null;if(row.configured){const c=cfg.load(row.environment);node=c.expectedNode||'';country=c.expectedCountry||'';account=require('./accounts.cjs').saved(c);}
  return {...row,node,country,account,busy:observed.busy===true,running:(observed.sessions||[]).some(item=>Number.isSafeInteger(item.pid)&&item.pid>0),serviceLoaded:observed.serviceLoaded===true,sessions:observed.sessions||[]};
 });
}
function environmentSwitchCheck(n) {
 cfg.name(n);const environments=require('./environments.cjs'),record=environments.read(n);
 if(!record)return {environment:n,allowed:false,blockers:[{environment:n,label:environments.label(n),kind:'missing',reason:'找不到这个环境，请重新读取环境列表。'}]};
 if(record?.state==='archived')return {environment:n,allowed:false,blockers:[{environment:n,label:environments.label(n),kind:'archived',reason:'这个环境已归档。请先恢复，再切换使用。'}]};
 const result=require('./environment-sessions.cjs').switchCheck(n);
 return {...result,blockers:(result.blockers||[]).map(item=>({...item,label:environments.label(item.environment)}))};
}
async function dashboard(n) {
  cfg.name(n);
  const strict=require('./strict-container.cjs');
  const claudeBackend=(()=>{try{return strict.backend(n);}catch{return 'native';}})();
  const containerImagePrepared=claudeBackend==='container'?strict.hasPreparedImageReceipt():false;
  if(!fs.existsSync(path.join(cfg.envDir(n),'managed.json'))) return {environment:n,claudeBackend,pureContainer:false,vscodeOptional:false,containerImagePrepared,browserFingerprint:fs.existsSync(require('./browser-fingerprint.cjs').file({name:n}))?require('./browser-fingerprint.cjs').read({name:n}).mode:null,configured:false,privacyReady:false,vscodeReady:false,browserReady:false,checkedAt:new Date().toISOString(),guard:'unconfigured',privacy:'尚未设置',vscode:'尚未设置',browser:'尚未设置',accountAcceptance:'未验收'};
  const c=cfg.load(n), result={environment:n,label:require('./environments.cjs').label(n),claudeBackend,pureContainer:false,vscodeOptional:false,containerImagePrepared,configured:true,privacyReady:false,vscodeReady:false,browserReady:false,node:c.expectedNode,nodeProvider:c.nodeProvider||'',country:c.expectedCountry,nonessentialTraffic:require('./telemetry.cjs').nonessentialAllowed(c)?'allowed':'blocked',checkedAt:new Date().toISOString(),privacy:'未启用',vscode:'未准备',browser:'尚未设置',guard:'unknown',accountAcceptance:'未验收'};
  const live=await require('./desktop-status.cjs').snapshot(c);result.guard=live.state;result.expiresAt=live.expiresAt;result.guardPID=live.pid;result.reason=live.reason;result.recovery=live.recovery||null;result.networkObservation=live.networkObservation||null;result.transitRecovery=live.transitRecovery||null;result.checkedAt=live.checkedAt;result.observedAt=live.observedAt;
  if(claudeBackend==='container'){
    try {const privacy=require('./privacy.cjs'),p=privacy.status(c);result.privacyEvidence=p;if(p.mode==='verified'&&c.binary){privacy.inspect(c,c.binary);result.privacy='隔离容器保护（含本机预加载）';result.privacyReady=true;}else{result.pureContainer=true;result.privacyReady=true;result.privacy='由隔离容器提供设备信息隔离（无需 Mac 预加载）';}} catch {result.pureContainer=true;result.privacyReady=true;result.privacy='由隔离容器提供设备信息隔离（本机预加载未启用）';}
    const vscodeMod=require('./vscode.cjs');
    if(fs.existsSync(vscodeMod.stateFile(c))){
      try {const {state}=vscodeMod.inspect(c);result.vscode=`已准备 · ${state.version}`;result.vscodeReady=true;} catch {result.vscode='需要重新准备插件';}
    } else {
      result.vscodeOptional=true;result.vscode='纯容器模式（未配置专用 VSCode 插件）';
    }
  } else {
    try {const privacy=require('./privacy.cjs'),p=privacy.status(c);result.privacyEvidence=p;if(p.mode==='verified'&&c.binary){privacy.inspect(c,c.binary);result.privacy='已启用，当前程序检查通过';result.privacyReady=true;}else result.privacy='需要检查并启用保护';} catch {result.privacy='程序已改变，请重新检查';}
    try {const {state}=require('./vscode.cjs').inspect(c);result.vscode=`已准备 · ${state.version}`;result.vscodeReady=true;} catch {result.vscode='需要重新准备插件';}
  }
  try {result.browserFingerprint=require('./browser-fingerprint.cjs').read(c).mode;require('./browser.cjs').validate(c.browser);fs.accessSync(c.browser.binary,fs.constants.X_OK);result.browserTransport=require('./browser-transport.cjs').read(c).mode;result.browserReady=true;result.browser='已设置，真实登录待确认';}catch{result.browser='未设置或找不到 Firefox';}
  try {result.cliNetworkSandbox=require('./cli-network-sandbox.cjs').read(n).mode;}catch{result.cliNetworkSandbox='unverified';}
  try {if(c.browser?.binary)result.firefoxUpdates=require('./firefox-updates.cjs').status(c);} catch {}
  result.account=require('./accounts.cjs').refresh(c,{maxAgeMs:60000,displayEmail:true});
  result.service=live.service;result.serviceLoaded=result.service.loaded;
  result.connectionSafety=require('./connection-safety.cjs').describe(c);
  result.proxyClient=c.proxyClient||'verge';result.backend=c.engine?'private':'shared';if(c.engine){result.engine=require('./private-engine.cjs').status(c);result.devAcceleration=require('./dev-acceleration.cjs').status(c);if(c.engine.transit)result.transitPolicy=require('./transit-refresh.cjs').readPolicy(c.name);}
  result.region=require('./region.cjs').report(c);
  result.dnsMode=c.networkPolicy?.dns.mode||'not-configured';
  result.setupEvidence=require('./desktop-journey.cjs').evidence(c);
  result.protectionReport=require('./protection-report.cjs').report(c,result,live);
  return result;
}
function deploymentHistory() {return require('./desktop-maintenance.cjs').history().map(r=>({id:r.id,environment:r.environment,state:r.storageRetired===true?'retired':r.state}));}
function updatePolicy(input) {
 if(input.intent!=='reviewed-shared-network-policy')throw Error('全局网络策略需要单独审阅，不能通过普通程序准备流程写入');
 const c=cfg.load(input.env);require('./vscode.cjs').ensureStopped(c);require('./browser.cjs').ensureStopped(c);
 const value=cfg.readJSON(input.policy);require('./network-policy.cjs').validatePolicy(value);
 const next=cfg.validate({...c,networkPolicy:value});
 if(c.proxyClientBinding&&value.runtimeConfigFile!==require('./proxy-clients.cjs').bindingState(c).runtimeConfigFile)throw Error('网络策略不是当前所选客户端的运行配置');
 const deploy=require('./deploy.cjs');const op=deploy.target(path.join(cfg.envDir(c.name),'managed.json'),JSON.stringify(next,null,2)+'\n','profile');
 return deploy.apply({schema:1,environment:c.name,operations:op.before===op.after?[]:[op]});
}
function enableRegion(c){
 require('./vscode.cjs').ensureStopped(c);require('./browser.cjs').ensureStopped(c);
 if(c.region)return {enabled:true,reused:true,requiresReprepare:true};
 const next=cfg.validate({...c,region:{mode:'exit-ip',language:'en-US'}}),deploy=require('./deploy.cjs');
 const op=deploy.target(path.join(cfg.envDir(c.name),'managed.json'),JSON.stringify(next,null,2)+'\n','profile');
 return {...deploy.apply({schema:1,environment:c.name,operations:[op]}),enabled:true,requiresReprepare:true,requiresGuardRestart:true};
}
async function main(action,arg,extra) {
 // Features another platform's code would run are refused up front (runtime/platform/support.cjs).
 require('./platform/support.cjs').assertAction(action);
 if(action==='storage-scan')return require('./storage.cjs').scan({mode:arg||'normal'});
 if(action==='storage-plan')return require('./storage.cjs').plan(JSON.parse(arg));
 if(action==='storage-apply')return require('./storage.cjs').apply(arg);
 if(action==='storage-auto-prune')return require('./storage.cjs').autoPrune();
 if(action==='subscription-list')return require('./subscriptions.cjs').list(cfg.name(arg));
 if(action==='subscription-policy')return require('./subscriptions.cjs').setPolicy(JSON.parse(arg));
 if(action==='subscription-refresh-due')return require('./subscriptions.cjs').refreshDue(cfg.name(arg));
 if(action==='subscription-add'||action==='subscription-update'){
  process.stdin.setEncoding('utf8');
  let input='';for await(const chunk of process.stdin){input+=chunk;if(Buffer.byteLength(input)>16384)throw Error('订阅输入过长，请检查链接');}
  let value;try{value=JSON.parse(input);}catch{throw Error('订阅输入无法读取，请重新填写');}
  if(!value||value.env!==cfg.name(arg)||action==='subscription-add'&&value.id||action==='subscription-update'&&!value.id)throw Error('订阅操作与当前环境不符');
  return require('./subscriptions.cjs').save(value);
 }
 if(action==='account-status')return require('./accounts.cjs').refresh(cfg.load(arg),{displayEmail:true});
 if(action==='account-plan')return require('./accounts.cjs').plan(cfg.load(arg));
 if(action==='account-apply')return require('./accounts.cjs').apply(cfg.load(arg),extra);
 if(action==='account-login-terminal')return require('./desktop-terminal.cjs').prepare({...JSON.parse(arg),purpose:'login'});
 if(action==='isolation-audit'){const input=JSON.parse(arg),c=cfg.load(input.env);return {environment:c.name,project:input.project,...require('./auth-policy.cjs').inspect(c,input.project),gitGuard:(()=>{try{return require('./git-guard.cjs').inspect(input.project);}catch{return {error:'项目的 Git 目录无法读取，没有检查'};}})()};}
 if(action==='git-guard-inspect')return require('./git-guard.cjs').inspect(arg);
 if(action==='git-guard-quarantine'){const i=JSON.parse(arg);return require('./git-guard.cjs').quarantineHook(i.project,i.hook,i.env);}
 if(action==='cli-network-sandbox-status')return require('./cli-network-sandbox.cjs').read(cfg.name(arg));
 if(action==='cli-network-sandbox-set')return require('./cli-network-sandbox.cjs').set(JSON.parse(arg));
 if(action==='platform-info')return {...require('./platform/index.cjs').platformInfo(),support:require('./platform/support.cjs').report()};
 if(action==='wfp-status')return require('./platform/sandbox.cjs').wfpStatus();
 if(action==='wfp-bind'){
  const input=JSON.parse(arg),c=cfg.load(input.env);
  const exes=Array.isArray(input.executables)&&input.executables.length?input.executables:[c.binary,c.browser?.binary].filter(Boolean);
  return require('./platform/sandbox.cjs').bindEnvironmentWfp(c,exes);
 }
 if(action==='wfp-unbind')return require('./platform/sandbox.cjs').unbindEnvironmentWfp(cfg.name(arg));
 if(action==='wfp-verify')return require('./platform/sandbox.cjs').verifyEnvironmentWfp(cfg.name(arg));
 if(action==='win-autostart'){const input=JSON.parse(arg);return require('./platform/service.cjs').setWinLoginAutoStart(Boolean(input.enabled),input.executable);}
 if(action==='environments')return environmentRows();
 if(action==='environment-create')return require('./environments.cjs').create(JSON.parse(arg));
 if(action==='environment-rename'){const input=JSON.parse(arg);return require('./environments.cjs').rename(input.env,input.label);}
 if(action==='environment-archive')return require('./environments.cjs').archive(arg);
 if(action==='environment-delete-plan'){const n=cfg.name(arg),s=require('./environment-sessions.cjs').inspect(n);if(!s.busy&&!s.serviceLoaded)await require('./strict-container.cjs').wakeEmbeddedVzForEnv(n);return require('./environment-delete.cjs').preview(n);}
 if(action==='environment-delete-apply'){const i=JSON.parse(arg),n=cfg.name(i.environment),s=require('./environment-sessions.cjs').inspect(n);if(!s.busy&&!s.serviceLoaded)await require('./strict-container.cjs').wakeEmbeddedVzForEnv(n);return require('./environment-delete.cjs').apply(n,i.id,i.confirmation);}
 if(action==='environment-restore')return require('./environments.cjs').restore(arg);
 if(action==='environment-switch-check')return environmentSwitchCheck(arg);
 if(action==='client-network-audit')return require('./client-network-audit.cjs').analyze(arg);
 if(action==='party-repair-plan')return require('./client-network-audit.cjs').planParty(JSON.parse(arg));
 if(action==='party-repair-apply')return require('./client-network-audit.cjs').applyParty(arg,extra);
 if(action==='client-snapshot')return require('./client-snapshot.cjs').create(arg);
 if(action==='client-snapshot-history')return require('./client-snapshot.cjs').history();
 if(action==='client-snapshot-diff')return require('./client-snapshot.cjs').diff(arg);
 if(action==='private-engine-info'){const p=require('./private-engine.cjs');return {interfaces:p.interfaces(),bundled:!!p.bundled(),version:p.bundled()?.version||null};}
 if(action==='private-engine-runtime-prepare')return require('./private-engine-runtime.cjs').prepareForDesktop(cfg.name(arg));
 if(action==='private-engine-nodes')return require('./private-engine.cjs').sourceNodes(arg);
 if(action==='private-engine-source')return {file:arg,name:path.basename(arg),...require('./private-engine.cjs').sourceInventory(arg)};
 if(action==='private-manual-node-list')return require('./manual-nodes.cjs').list(cfg.name(arg));
 if(action==='private-manual-node-add'){
  process.stdin.setEncoding('utf8');
  let input='';for await(const chunk of process.stdin){input+=chunk;if(Buffer.byteLength(input)>8192)throw Error('静态代理输入过长，请检查后重试');}
  let value;try{value=JSON.parse(input);}catch{throw Error('静态代理输入无法读取，请重新填写');}
  if(!value||value.env!==cfg.name(arg))throw Error('静态代理操作与当前环境不符');
  return require('./manual-nodes.cjs').add(value);
 }
 if(action==='private-manual-node-remove'){
  const i=JSON.parse(arg);
  return require('./manual-nodes.cjs').remove(i.env,i.id);
 }
 if(action==='private-engine-sources')return require('./private-engine.cjs').cachedSources(arg);
 if(action==='private-engine-discover-sources')return require('./proxy-import.cjs').discoverLocalSources();
 if(action==='private-engine-import-file'){
  const file=arg;if(!file||!path.isAbsolute(file)||file.includes('\0'))throw Error('请选择要导入的本地节点文件');
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>4*1024*1024)throw Error('节点文件无效、为链接或超过 4 MB');
  const imported=require('./proxy-import.cjs').importFileContent(fs.readFileSync(file),{root:path.dirname(file)});
  const policy=require('./node-policy.cjs');
  const nodes=imported.proxies.map(n=>{const ph=policy.isInfoPlaceholder(n);let reason='';if(ph){reason='订阅信息占位节点（'+ph.label+'），不是实际代理节点';}else{try{policy.validate(n,{allowDomain:true});}catch(e){reason=e.message;}}return {name:typeof n?.name==='string'?n.name.slice(0,256):'无效节点',type:typeof n?.type==='string'?n.type:'unknown',placeholder:Boolean(ph),supported:!reason,reason};});
  return {file,name:path.basename(file),format:imported.format,nodes,warnings:imported.warnings||[],hostsCount:Object.keys(imported.hosts||{}).length};
 }
 if(action==='private-transit-sources'){const i=JSON.parse(arg);cfg.name(i.env);return {environment:i.env,client:i.client,sources:require('./private-engine.cjs').cachedSources(i.client)};}
 if(action==='private-transit-source'){const i=JSON.parse(arg);cfg.name(i.env);return {environment:i.env,file:i.file,name:path.basename(i.file),...require('./private-engine.cjs').sourceInventory(i.file)};}
 if(action==='private-engine-plan')return require('./node-endpoint.cjs').resolvePlan(JSON.parse(arg));
 if(action==='private-engine-apply')return require('./private-engine.cjs').apply(arg,extra);
 if(action==='private-engine-status')return require('./private-engine.cjs').status(cfg.load(arg));
 if(action==='private-engine-review')return require('./private-engine.cjs').review(cfg.load(arg));
 if(action==='private-engine-refresh-plan')return require('./private-engine.cjs').refreshResolved(JSON.parse(arg));
 if(action==='private-engine-recover')return require('./private-engine.cjs').recover(cfg.load(arg));
 if(action==='private-node-probe')return require('./node-probe.cjs').probeSource(JSON.parse(arg));
 if(action==='transit-health')return require('./node-probe.cjs').transitHealth(cfg.load(arg));
 if(action==='transit-policy-get')return require('./transit-refresh.cjs').readPolicy(arg);
 if(action==='transit-policy-set')return require('./transit-refresh.cjs').setPolicy(JSON.parse(arg));
 if(action==='transit-refresh-plan'){
  const plan=await require('./transit-refresh.cjs').plan(JSON.parse(arg));
  // Verify stale VM records before the desktop stops Guard for a real change.
  if(plan.changed)await require('./strict-container.cjs').reconcileEmbeddedSessions(plan.environment);
  return plan;
 }
 if(action==='transit-refresh-apply')return require('./transit-refresh.cjs').apply(arg,extra);
 if(action==='dev-acceleration-status')return require('./dev-acceleration.cjs').status(cfg.load(arg));
 if(action==='dev-acceleration-apply')return require('./dev-acceleration.cjs').apply(JSON.parse(arg));
 if(action==='program-versions')return require('./program-versions.cjs').status(arg);
 if(action==='program-review-status')return require('./program-review.cjs').status();
 if(action==='program-review-check')return await require('./program-review.cjs').check();
 if(action==='program-review-run')return await require('./program-review.cjs').review(arg);
 if(action==='program-version-plan')return require('./program-versions.cjs').plan(arg,JSON.parse(extra));
 if(action==='program-version-apply')return require('./program-versions.cjs').apply(arg,extra);
 if(action==='extension-status')return require('./extension-installer.cjs').status({},arg||undefined);
 if(action==='extension-install')return require('./extension-installer.cjs').install({version:arg||undefined});
 if(action==='extension-import')return await require('./extension-installer.cjs').importLocal(arg,{version:extra||undefined});
 if(action==='data-audit')return require('./local-data-audit.cjs').audit(cfg.load(arg));
 if(action==='data-export'||action==='data-import'){let input='';for await(const chunk of process.stdin){input+=chunk;if(Buffer.byteLength(input)>16384)throw Error('Transfer input too long');}let options;try{options=JSON.parse(input);}catch{throw Error('迁移输入格式无效，请重新选择文件与密码');}const portable=require('./local-data-portable.cjs');return action==='data-export'?portable.exportBackup(cfg.load(arg),options):portable.importBackup(cfg.load(arg),options);}
 if(action==='data-summary')return require('./local-data.cjs').inventory(cfg.load(arg),{summaryOnly:true});
 if(action==='data-inventory'){const c=cfg.load(arg);return {...require('./local-data.cjs').inventory(c),temporary:require('./local-data-portable.cjs').temporaryState(c)};}
 if(action==='data-temp-clear')return require('./local-data-portable.cjs').clearTemporary(cfg.load(arg));
 if(action==='data-plan')return require('./local-data.cjs').plan(cfg.load(arg),JSON.parse(extra));
 if(action==='data-apply')return require('./local-data.cjs').apply(cfg.load(arg),extra);
 if(action==='region-enable')return enableRegion(cfg.load(arg));
 if(action==='region-status')return require('./region.cjs').report(cfg.load(arg));
 if(action==='service-transport-check'){const i=JSON.parse(arg);if(!i||Object.keys(i).some(k=>!['env','acknowledge'].includes(k)))throw Error('传输诊断输入无效');return require('./service-diagnostic.cjs').check(cfg.load(i.env),{acknowledge:i.acknowledge});}
 if(action==='exit-profile-check'){const i=JSON.parse(arg);if(!i||Object.keys(i).some(k=>!['env','acknowledge'].includes(k)))throw Error('出口网络查询输入无效');return require('./exit-profile.cjs').check(cfg.load(i.env),{acknowledge:i.acknowledge});}
 if(action==='exit-profile')return require('./exit-profile.cjs').status(cfg.load(arg));
 if(action==='protection-repair-plan')return require('./protection-repair.cjs').plan(cfg.load(arg));
 if(action==='protection-repair-apply')return require('./protection-repair.cjs').apply(cfg.load(arg),extra);
 if(action==='protection-dns-check')return require('./protection-report.cjs').checkDNS(cfg.load(arg));
 if(action==='exit-history')return require('./exit-history.cjs').summary(cfg.load(arg));
 if(action==='exit-ip-lock-status')return require('./exit-ip-lock.cjs').status(cfg.load(arg));
 if(action==='exit-ip-lock-set'){const i=JSON.parse(arg);return require('./exit-ip-lock.cjs').setEnabled(cfg.load(cfg.name(i.env)),Boolean(i.enabled));}
 if(action==='exit-ip-lock-confirm')return require('./exit-ip-lock.cjs').confirmDrift(cfg.load(arg));
 if(action==='region-language-plan'){
  const i=JSON.parse(arg);if(!i||Object.keys(i).some(k=>!['env','language'].includes(k)))throw Error('地区语言输入无效');
  const c=cfg.load(i.env);require('./region.cjs').validatePolicy({mode:'exit-ip',language:i.language});
  const languageTrial=await require('./browser-language-trial.cjs').verify(c,i.language);
  const result=require('./desktop-profile.cjs').plan({...profile(c),regionLanguage:i.language});
  const file=path.join(cfg.envDir(c.name),'profile-plans',result.id+'.json'),plan=cfg.readJSON(file);plan.languageTrial=languageTrial;cfg.writeJSON(file,plan);
  return {...result,languageTrial};
 }
 if(action==='region-language-apply')return require('./desktop-profile.cjs').apply(arg,extra);
 if(action==='region-check'){const c=cfg.load(arg),region=require('./region.cjs');if(!region.enabled(c))throw Error('Enable exit-IP region protection and reprepare first');await require('./desktop-launch.cjs').ready(arg,{prepare:()=>({c})});await region.ensure(c);return {...region.report(c),processProbe:require('./region-probe.cjs').probe(c)};}
 if(action==='draft')return require('./desktop-settings.cjs').draft(arg);
 if(action==='deployment-plan')return require('./desktop-plans.cjs').plan(JSON.parse(arg));
 if(action==='deployment-apply')return require('./desktop-plans.cjs').apply(arg,extra);
 if(action==='terminal-open')return require('./desktop-terminal.cjs').prepare(JSON.parse(arg));
 // Strict mode (experimental). status is read-only; prepare builds the pinned
 // image only when the user asks; cleanup removes one environment's objects.
 if(action==='strict-status'){const strict=require('./strict-container.cjs'),vz=require('./vz-runtime.cjs'),s=strict.status(arg?{environment:cfg.name(arg)}:{});const vzStatus=vz.status({probeLive:false}),vzMigration=strict.embeddedVzReady({vzStatus:()=>vzStatus});const {binary,...shown}=s;return {...shown,vz:{...vzStatus,migrationReady:Boolean(vzMigration.ready),migrationReason:vzMigration.ready?'':(vzMigration.reason||'')},vzStorage:vz.storageStats(),...(arg?{environment:cfg.name(arg),backend:strict.backend(arg),sessions:strict.sessionStatus(arg),identity:strict.identityStatus(arg),hostBridge:strict.hostBridgeConfig(arg),extraMounts:strict.extraMounts(arg).mounts}:{})};}
 if(action==='strict-backend-set'){const i=JSON.parse(arg),n=cfg.name(i.env),s=require('./environment-sessions.cjs').inspect(n);if(!s.busy&&!s.serviceLoaded)await require('./strict-container.cjs').wakeEmbeddedVzForEnv(n);return require('./backend-migration.cjs').setBackend(n,i.backend,{desktopOneWay:true});}
 if(action==='backend-migrate-plan'){const i=JSON.parse(arg);return require('./backend-migration.cjs').plan(i.env,{projects:i.projects});}
 if(action==='native-login-remove-plan')return require('./backend-migration.cjs').loginRemovePlan(arg);
 if(action==='native-login-remove-apply')return require('./backend-migration.cjs').loginRemoveApply(JSON.parse(arg));
 if(action==='strict-host-bridge-set'){const i=JSON.parse(arg);const n=cfg.name(i.env);const {env:_e,...patch}=i;return require('./strict-container.cjs').setHostBridgeConfig(n,patch);}
 if(action==='strict-mounts-set'){const i=JSON.parse(arg);const n=cfg.name(i.env);return require('./strict-container.cjs').setExtraMounts(n,i.mounts||[]);}
 // Built-in Apple Virtualization VM (Phase 3 / P3-1).
 if(action==='vz-status'){const vz=require('./vz-runtime.cjs');return {...vz.status(),storage:vz.storageStats()};}
 if(action==='vz-prepare'){const vz=require('./vz-runtime.cjs'),r=await vz.prepare();return {...r,storage:vz.storageStats()};}
 if(action==='vz-rollback'){const vz=require('./vz-runtime.cjs'),r=await vz.rollbackPreparedDisk();return {...r,storage:vz.storageStats()};}
 if(action==='vz-import-image')return require('./vz-runtime.cjs').importBaseImage(arg);
 if(action==='vz-settings-set')return require('./vz-runtime.cjs').writeSettings(JSON.parse(arg));
 if(action==='vz-start')return await require('./vz-runtime.cjs').ensureRunning();
 if(action==='vz-stop')return await require('./vz-runtime.cjs').stop();
 if(action==='vz-cleanup')return await require('./vz-runtime.cjs').cleanup(arg?JSON.parse(arg):{});
 if(action==='vz-migrate-env')return require('./vz-runtime.cjs').migrateEnvironmentToEmbeddedVZ(cfg.name(arg));
 if(action==='strict-prepare'){const s=await require('./strict-container.cjs').prepare(arg?{environment:cfg.name(arg)}:{});const {binary,...shown}=s;return shown;}
 // The container's Linux Claude, stored outside the image (container-cli.cjs).
 if(action==='container-cli-status')return require('./container-cli.cjs').status(arg?cfg.name(arg):null);
 if(action==='container-cli-download')return await require('./container-cli.cjs').download(arg);
 if(action==='container-cli-import')return await require('./container-cli.cjs').importFile(arg);
 if(action==='container-cli-select'){const i=JSON.parse(arg);return require('./container-cli.cjs').select(i.env,i.version);}
 if(action==='strict-cleanup'){const n=cfg.name(arg);await require('./strict-container.cjs').wakeEmbeddedVzForEnv(n);return require('./strict-container.cjs').cleanup(n);}
 if(action==='strict-selftest')return require('./strict-container.cjs').selfTest(cfg.load(cfg.name(arg)));
 if(action==='strict-stop'){const n=cfg.name(arg);await require('./strict-container.cjs').wakeEmbeddedVzForEnv(n);return require('./strict-container.cjs').stop(n);}
 if(action==='strict-identity-status')return require('./strict-container.cjs').identityStatus(cfg.name(arg));
 if(action==='strict-identity-rotate'){const i=arg&&arg.startsWith('{')?JSON.parse(arg):{env:arg,resetVolume:false,resetClaudeState:false};const n=cfg.name(i.env);if(i.resetVolume)await require('./strict-container.cjs').wakeEmbeddedVzForEnv(n,{evenWithoutState:true});return require('./strict-container.cjs').rotateIdentity(n,{resetVolume:Boolean(i.resetVolume),resetClaudeState:Boolean(i.resetClaudeState)});}
 if(action==='strict-login-terminal')return require('./desktop-terminal.cjs').prepare({env:cfg.name(arg),purpose:'strict-login'});
 if(action==='strict-host-exec-report'){const n=cfg.name(arg);return require('./host-exec-files.cjs').readReport(n)||{schema:1,environment:n,changed:false,files:[],gitChanges:[]};}
 if(action==='strict-host-exec-policy'){const h=require('./host-exec-files.cjs');if(arg&&arg.startsWith('{')){const i=JSON.parse(arg);return h.setPolicy(cfg.name(i.env),i.disabled||[]);}const n=cfg.name(arg);return {...h.readPolicy(n),defaults:h.DEFAULTS};}
 if(action==='orca-status')return require('./orca-integration.cjs').status(arg?cfg.name(arg):null);
 if(action==='orca-apply'){const i=JSON.parse(arg);return require('./orca-integration.cjs').apply(i.env?cfg.name(i.env):null,{mode:i.mode==='active'?'active':'pinned',safePermissions:i.safePermissions!==false});}
 if(action==='orca-active-launcher')return require('./orca-integration.cjs').ensureActiveLauncher();
 if(action==='app-update-check')return require('./app-update.cjs').check(arg);
 if(action==='app-update-download')return require('./app-update.cjs').download(arg);
 if(action==='app-update-cache')return require('./app-update.cjs').cacheStatus(arg);
 if(action==='app-update-stage')return require('./app-install.cjs').stage(arg,extra);
 if(action==='app-update-sweep')return require('./app-install.cjs').sweep(arg);
 if(action==='app-update-cleanup')return require('./app-update.cjs').cleanup(arg,{mode:extra==='all'?'all':'obsolete'});
 if(action==='open-workspace')return require('./desktop-launch.cjs').open(JSON.parse(arg));
 if(action==='ready'){const s=await require('./desktop-launch.cjs').ready(arg);try{require('./desktop-journey.cjs').confirm(cfg.load(arg));}catch{/* a progress note only; the check result stands */}return {state:s.state,expiresAt:s.expiresAt,country:s.country};}
 if(action==='profile-update-plan')return require('./desktop-profile.cjs').plan(JSON.parse(arg));
 if(action==='profile-update-apply')return require('./desktop-profile.cjs').apply(arg,extra);
 if(action==='workflow-start')return require('./desktop-workflow.cjs').start(JSON.parse(arg));
 if(action==='workflow-repair-plan')return require('./desktop-workflow.cjs').repairPlan(arg);
 if(action==='workflow-repair-apply')return require('./desktop-workflow.cjs').repair(arg,extra);
 if(action==='workflow-list')return require('./desktop-workflow.cjs').list(arg);
 if(action==='workflow-next')return require('./desktop-workflow.cjs').next(arg);
 if(action==='workflow-resume')return require('./desktop-workflow.cjs').resume(arg);
 if(action==='workflow-abandon')return require('./desktop-workflow.cjs').abandon(arg);
 if(action==='profile-policy')return updatePolicy(JSON.parse(arg));
 if(action==='recovery-plan')return require('./deploy.cjs').recover(arg);
 if(action==='recovery-apply')return require('./deploy.cjs').recover(arg,true);
 if(action==='remove-plan')return require('./desktop-maintenance.cjs').plan(arg);
 if(action==='remove-apply')return require('./desktop-maintenance.cjs').apply(JSON.parse(arg));
 if(action==='discover') {
  const report=require('./discover.cjs').discover();
  report.managedExtension=require('./extension-installer.cjs').status();
  report.extensionCatalog=require('./extension-installer.cjs').catalog();
  // Container-only VSCode interface (newer plugin whose backend is the Linux Claude
  // in the container). Reported separately: it never replaces the native pin.
  {const v=require('./program-catalog.cjs').containerPanelRecommended;report.containerPanelExtension=v?require('./extension-installer.cjs').status({},v):null;}
  const dir=path.join(os.homedir(),'.vscode','extensions');
  report.extensions=fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>n.startsWith('anthropic.claude-code-')).map(n=>{const p=path.join(dir,n);let version='unknown';try{const value=cfg.readJSON(path.join(p,'package.json')).version;if(typeof value==='string'&&/^\d+\.\d+\.\d+$/.test(value))version=value;}catch{}try{const a=require('./vscode.cjs').auditSource(p);return {path:p,binary:a.binary,version:a.version,supported:true};}catch{return {path:p,version,supported:false};}}):[];
  report.firefox=['/Applications/Firefox.app/Contents/MacOS/firefox',path.join(os.homedir(),'Applications/Firefox.app/Contents/MacOS/firefox')].find(fs.existsSync)||'';
  report.code=['/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',path.join(os.homedir(),'Applications/Visual Studio Code.app/Contents/Resources/app/bin/code')].find(fs.existsSync)||'';
  report.supportedVersions=[...require('./program-catalog.cjs').versions];
  report.environments=cfg.profiles().map(c=>c.name).filter(n=>!require('./tool-exits.cjs').is(n));
  report.environmentCatalog=environmentRows();
  report.scripts=report.clashVerge.scripts;
  report.scriptAssociation=report.clashVerge.scriptAssociation;
  return report;
 }
 if(action==='browser-transport-plan')return require('./browser-transport.cjs').plan(cfg.load(arg),extra);
 if(action==='browser-transport-apply')return require('./browser-transport.cjs').apply(cfg.load(arg),extra);
 if(action==='browser-transport-status')return require('./browser-transport.cjs').read(cfg.load(arg));
 if(action==='browser-fingerprint-plan')return require('./browser-fingerprint.cjs').plan(cfg.load(arg),extra);
 if(action==='browser-fingerprint-apply')return require('./browser-fingerprint.cjs').apply(cfg.load(arg),extra);
 if(action==='browser-fingerprint-status')return require('./browser-fingerprint.cjs').read(cfg.load(arg));
 if(action==='firefox-update-status'||action==='firefox-update-disable'||action==='firefox-update-enable'){
  const c=cfg.load(arg);if(!c.browser?.binary)throw Error('这个环境还没有设置专用 Firefox');
  const updates=require('./firefox-updates.cjs');return action.endsWith('status')?updates.status(c):action.endsWith('disable')?updates.disable(c):updates.enable(c);
 }
 // Other AI tools through one environment's exit (app-routing.cjs). Global, not per environment.
 // Tool exits: fixed exits for other AI tools that are not Claude environments (tool-exits.cjs).
 if(action==='tool-exit-list')return require('./tool-exits.cjs').list();
 if(action==='tool-exit-sources')return require('./tool-exits.cjs').sources();
 if(action==='tool-exit-create')return require('./tool-exits.cjs').create(JSON.parse(arg));
 if(action==='tool-exit-rename'){const v=JSON.parse(arg);return require('./tool-exits.cjs').rename(v.exit,v.label);}
 if(action==='tool-exit-plan')return require('./tool-exits.cjs').plan(JSON.parse(arg));
 if(action==='tool-exit-apply')return require('./tool-exits.cjs').apply(JSON.parse(arg));
 if(action==='tool-exit-start')return require('./tool-exits.cjs').start(arg).then(s=>({exit:arg,state:s?.state||'ready'}));
 if(action==='tool-exit-stop')return require('./tool-exits.cjs').stop(arg);
 if(action==='tool-exit-remove')return require('./tool-exits.cjs').remove(arg);
 if(action==='tool-exit-discard')return require('./tool-exits.cjs').discardDraft(arg);
 if(action==='app-routing-status')return require('./app-routing.cjs').status(arg?JSON.parse(arg):{});
 if(action==='app-routing-plan')return require('./app-routing.cjs').plan(JSON.parse(arg));
 if(action==='app-routing-apply')return require('./app-routing.cjs').apply(arg);
 if(action==='browser-web')return require('./browser.cjs').web(cfg.load(arg));
 if(action==='browser-check')return require('./browser.cjs').check(cfg.load(arg));
 if(action==='browser-protection')return require('./browser.cjs').protection(cfg.load(arg));
 if(action==='browser-status')return require('./browser.cjs').status(cfg.load(arg));
 if(action==='browser-blank')return require('./browser.cjs').blank(cfg.load(arg));
 if(action==='browser-close')return require('./browser.cjs').close(cfg.load(arg));
 if(action==='system-plan') return require('./desktop-network.cjs').plan(JSON.parse(arg));
 if(action==='system-apply') return require('./desktop-network.cjs').apply(JSON.parse(arg));
 if(action==='system-history') return require('./desktop-network.cjs').history();
 if(action==='system-restore-plan') return require('./desktop-network.cjs').restorePlan(arg);
 if(action==='nodes') {
  let input=arg?.startsWith('{')?JSON.parse(arg):{socket:arg,secret:extra};
  if(input.autoDetect===true)return require('./desktop-nodes.cjs').read(input);
  const controller=input.controllerURL?{url:input.controllerURL}:{socketPath:input.socket};
  if(controller.url&&!require('./proxy-clients.cjs').normalizeController(controller.url))throw Error('Choose a loopback HTTP controller');
  if(!controller.url&&!path.isAbsolute(controller.socketPath||''))throw Error('Choose an absolute controller socket');
  if(input.secret){if(!path.isAbsolute(input.secret))throw Error('Secret file must use an absolute path');controller.secretFile=input.secret;}
  if(input.proxyClient){const pc=require('./proxy-clients.cjs'),row=pc.discover().find(x=>x.id===pc.id(input.proxyClient));if(controller.socketPath&&!row.sockets.includes(controller.socketPath))throw Error('控制接口不属于所选客户端，请重新读取');if(controller.url&&!row.configs.some(x=>x.controllerURL===pc.normalizeController(controller.url)))throw Error('控制接口不属于所选客户端，请重新读取');}
  const data=await require('./provider-nodes.cjs').inventory({controller,timeoutMs:4000},require('./net.cjs').controller);
  return require('./provider-nodes.cjs').rows(data.proxies,data.providers);
 }
 if(action==='isp-source-plan')return require('./isp-source.cjs').preview(JSON.parse(arg));
 if(action==='clash-setup-plan')return require('./clash-setup.cjs').plan(JSON.parse(arg));
 if(action==='clash-setup-apply')return require('./clash-setup.cjs').apply(arg,extra);
 if(action==='legacy-guard-audit')return require('./legacy-guard-audit.cjs').inspectFile(arg);
 if(action==='profile') return profile(cfg.load(arg));
 if(action==='dashboard') return dashboard(arg);
 if(action==='live-status')return require('./desktop-status.cjs').snapshot(cfg.load(arg));
 // Explicit, read-only certificate diagnosis of the checking services.
 if(action==='tls-diagnose')return require('./tls-diagnose.cjs').diagnose(cfg.load(arg));
 // The user's explicit decision about the fixed node's unverifiable certificate.
 if(action==='node-certificate-trust')return require('./proxy-certificates.cjs').trust(cfg.load(arg));
 if(action==='node-certificate-untrust')return require('./proxy-certificates.cjs').untrust(cfg.load(arg));
 if(action==='ensure-environment') {
  const input=JSON.parse(arg);cfg.name(input.env);
  require('./environments.cjs').assertUsable(input.env);
  const options=require('./desktop-profile.cjs').options(input);
  const file=path.join(cfg.envDir(input.env),'managed.json');
  if(fs.existsSync(file)) {
   const c=cfg.load(input.env);
   const differs=Object.entries(options).filter(([key,value])=>JSON.stringify(c[key])!==JSON.stringify(value)).map(([key])=>key);if(differs.length)throw Error('Existing environment differs: '+differs.join(', ')+'; preview and save these settings in setup');
   if(!c.region)enableRegion(c);
   return {environment:c.name,reused:true,regionEnabled:true};
  }
  return {environment:cfg.create(input.env,{...options,region:{mode:'exit-ip',language:'en-US'}}).name,created:true};
 }
 if(action==='history') return deploymentHistory();
 if(action==='keepawake-status') return require('./keepawake.cjs').status();
 if(action==='keepawake-set'){const k=require('./keepawake.cjs');const i=arg&&arg.startsWith('{')?JSON.parse(arg):{enabled:arg==='true'||arg==='1'};return {...k.setPolicy(Boolean(i.enabled)),battery:k.batteryStatus()};}
 if(action==='diagnostic') return sanitize(require('./diagnostic-timeline.cjs').exportBundle(arg,{schema:1,at:new Date().toISOString(),discovery:require('./discover.cjs').discover(),environment:await dashboard(arg),system:require('./system-network.cjs').inspect()}));
 throw Error('Unsupported desktop operation');
}
module.exports={main,concreteNodes,redact,sanitize,profile,dashboard,deploymentHistory,environmentRows,environmentSwitchCheck};
