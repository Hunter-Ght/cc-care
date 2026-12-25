'use strict';
// Read durable preparation/deployment evidence; never infer readiness from a
// saved managed.json or from a remembered GUI page. No network or file writes.
const fs=require('node:fs');
const path=require('node:path'),os=require('node:os');
const cfg=require('./config.cjs');
function backgroundRuntimeCurrent(c,records,deps) {
 // This is a read-only comparison of the installed startup definition, not
 // evidence that its process is currently running or that its route is ready.
 if((deps.platform||process.platform)!=='darwin')return null;
 try {
  cfg.name(c.name);
  const plist=path.join((deps.homedir||os.homedir)(),'Library','LaunchAgents',`local.cac.guard.${c.name}.plist`);
  if(!records.some(r=>r.state==='applied'&&r.operations?.some(o=>o.kind==='service'&&typeof o.path==='string'&&path.resolve(o.path)===plist)))return null;
  const safeFile=file=>{const stat=fs.lstatSync(file);return stat.isFile()&&!stat.isSymbolicLink()&&stat.uid===require('./platform/posix.cjs').uid()&&(require('./platform/posix.cjs').mode(stat)&0o022)===0;};
  if(!safeFile(plist))return null;
  const readPlist=deps.readPlist||(file=>JSON.parse(require('node:child_process').execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:3000,maxBuffer:1024*1024})));
  const value=readPlist(plist),args=value?.ProgramArguments;
  if(value?.Label!==`local.cac.guard.${c.name}`||!Array.isArray(args)||args.length!==6||args.some(v=>typeof v!=='string')||
     !path.isAbsolute(args[0])||value.Program!==args[0]||JSON.stringify(args.slice(2))!==JSON.stringify(['guard','serve','--env',c.name]))return null;
  if(value.EnvironmentVariables?.CAC_HOME!==cfg.home()||!path.isAbsolute(args[1])||path.normalize(args[1])!==args[1])return null;
  const releases=path.join(cfg.home(),'releases'),relative=path.relative(releases,args[1]),parts=relative.split(path.sep);
  if(parts.length!==3||!/^[A-Za-z0-9][A-Za-z0-9.+_-]*-[a-f0-9]{16}$/.test(parts[0])||parts[1]!=='bin'||parts[2]!=='cac.cjs')return null;
  // Only identify a different, complete owned release as old. Arbitrary paths,
  // symlinks or incomplete copies produce unknown, never an update claim.
  const root=path.join(releases,parts[0]),marker=path.join(root,'.complete');
  if(fs.realpathSync(root)!==root||!safeFile(args[1])||fs.realpathSync(args[1])!==args[1]||!safeFile(marker)||fs.readFileSync(marker,'utf8').trim()!==parts[0])return null;
  const expected=(deps.runtimeEntry||require('./release.cjs').runtimeEntry)();
  return args[1]===expected;
 } catch {return null;}
}
// The files a deployment owns for this environment. Their bytes, not a journal
// entry, say what is installed now.
function deployedFiles(c,deps) {
 const dir=cfg.envDir(c.name);
 return [path.join(dir,'bin','claude-vscode'),path.join(dir,'bin','claude'),path.join((deps.homedir||os.homedir)(),'Library','LaunchAgents',`local.cac.guard.${c.name}.plist`)];
}
function deployedState(c,deps) {
 return cfg.hash(JSON.stringify(deployedFiles(c,deps).map(file=>{
  const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink())throw Error('unsupported deployment file');
  return [file,cfg.hash(fs.readFileSync(file))];
 })));
}
// Private backend only: would a fresh plan still change the launchers or the
// service definition? Read-only; unknown (null) is never treated as current.
function deploymentPending(c,deps) {
 if(!c.engine)return null;
 try {return (deps.plan||require('./deploy.cjs').plan)(c,{service:true}).operations.length>0;} catch {return null;}
}
const confirmationFile=c=>path.join(cfg.envDir(c.name),'journey.json');
// A later preparation needs its own check, even when it leaves the files unchanged.
const latestPreparation=c=>require('./desktop-workflow.cjs').list(c.name).find(w=>w.state==='completed')?.id||null;
// Recorded after an explicit connection check succeeded. It only lets the setup
// page show its last step as done after a restart; it grants no launch
// permission and is ignored as soon as the deployed files change.
function confirm(c,deps={}) {
 cfg.name(c.name);
 if(deploymentPending(c,deps)===true)return false;
 cfg.writeJSON(confirmationFile(c),{schema:1,environment:c.name,deployed:deployedState(c,deps),preparation:latestPreparation(c),confirmedAt:new Date().toISOString()});
 return true;
}
function routeConfirmed(c,deps) {
 try {
  const file=confirmationFile(c),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==require('./platform/posix.cjs').uid()||(require('./platform/posix.cjs').mode(stat)&0o077)!==0)return false;
  const r=cfg.readJSON(file);
  return r?.schema===1&&r.environment===c.name&&typeof r.deployed==='string'&&r.deployed===deployedState(c,deps)&&(r.preparation??null)===latestPreparation(c);
 } catch {return false;}
}
function preparationRuntimeCurrent(latest,deps) {
 if(latest?.state!=='completed'||typeof latest.runtime!=='string')return null;
 try {return latest.runtime===(deps.runtimeIdentity||require('./release.cjs').identity)();} catch {return null;}
}
function evidence(c,deps={}) {
 const workflows=require('./desktop-workflow.cjs').list(c.name);
 const unfinished=workflows.find(w=>!['completed','abandoned'].includes(w.state));
 const records=require('./desktop-maintenance.cjs').history().filter(r=>r.environment===c.name);
 const interrupted=records.some(r=>['applying','rollback-applying'].includes(r.state));
 const settings=require('./desktop-settings.cjs').read(c.name);
 const script=c.proxyClientBinding?.scriptPath||settings.script;
 let deploymentCurrent=c.engine?records.some(r=>r.state==='applied'&&r.operations?.some(o=>o.kind==='service')):false;
 try {
  if(!c.engine && script && fs.lstatSync(script).isFile() && !fs.lstatSync(script).isSymbolicLink()) {
   const block=require('./deploy.cjs').managedBlock(c);
   const current=fs.readFileSync(script,'utf8');
   deploymentCurrent=current.includes(block) && records.some(r=>r.state==='applied' && r.operations?.some(o=>o.kind==='script' && o.path===script && o.after?.includes(block)));
  }
 } catch { /* Missing or changed scripts require a new review. */ }
 return {schema:1,deploymentCurrent,backgroundRuntimeCurrent:backgroundRuntimeCurrent(c,records,deps),interrupted,workflow:unfinished||null,preparationCurrent:workflows[0]?.state==='completed' && workflows[0]?.preparedProfileHash===cfg.fingerprint(c),preparedBrowser:c.browser?.binary||'',preparedExtension:settings.extension||'',
  deploymentPending:deploymentPending(c,deps),preparationRuntimeCurrent:preparationRuntimeCurrent(workflows[0],deps),routeConfirmed:routeConfirmed(c,deps)};
}
module.exports={evidence,confirm};
