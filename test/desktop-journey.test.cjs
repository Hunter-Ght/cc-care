'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),journey=require('../runtime/desktop-journey.cjs'),deploy=require('../runtime/deploy.cjs');
function fixture(fn) {
 const old=process.env.CAC_HOME,home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cccare-journey-')));process.env.CAC_HOME=home;
 try {
  const c=cfg.create('work',{expectedNode:'ISP fixture',expectedCountry:'US'}),script=path.join(home,'subscription.js');
  require('../runtime/desktop-settings.cjs').save(c.name,{script});
  const record=(id,operations,state='applied',environment='work')=>cfg.writeJSON(path.join(home,'deployments',id+'.json'),{id,environment,state,operations});
  return fn({home,c,script,record});
 } finally {if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});}
}
test('a saved profile or a registered hook is not a completed outlet deployment',()=>fixture(({c,script,record})=>{
 assert.equal(journey.evidence(c).deploymentCurrent,false);
 fs.writeFileSync(script,'function main(c) { return c; }\n');
 record('100-1111aaaa',[{kind:'client-registration',path:script,after:fs.readFileSync(script,'utf8')}]);
 assert.equal(journey.evidence(c).deploymentCurrent,false);
}));
test('reopening after a completed write recovers from journals and actual script; changed node, rollback and symlink require review',()=>fixture(({c,script,record})=>{
 const after='function main(c) { return c; }\n'+deploy.managedBlock(c);
 fs.writeFileSync(script,after);record('100-1111aaaa',[{kind:'script',path:script,after}]);
 const before=fs.readFileSync(script);
 assert.equal(journey.evidence(c).deploymentCurrent,true);
 assert.equal(journey.evidence({...c,expectedNode:'changed node'}).deploymentCurrent,false);
 fs.writeFileSync(script,after.replace('BEGIN CAC work','BEGIN CAC removed'));
 assert.equal(journey.evidence(c).deploymentCurrent,false);
 fs.writeFileSync(script,after);record('100-1111aaaa',[{kind:'script',path:script,after}],'rolled-back');
 assert.equal(journey.evidence(c).deploymentCurrent,false);
 record('100-1111aaaa',[{kind:'script',path:script,after}]);
 const target=script+'.real';fs.renameSync(script,target);fs.symlinkSync(target,script);
 assert.equal(journey.evidence(c).deploymentCurrent,false);
 assert.deepEqual(fs.readFileSync(target),before);
}));
test('unfinished preparation and interrupted writes are profile scoped and do not expose script bodies',()=>fixture(({home,c,record})=>{
 const workflow={id:'100-1111aaaa',environment:'work',state:'failed',index:1,steps:[{label:'保存设置'},{label:'检查程序'}],error:'fixture failed'};
 cfg.writeJSON(path.join(home,'workflows',workflow.id+'.json'),workflow);
 record('101-1111aaaa',[],'applying','other');
 let result=journey.evidence(c);assert.equal(result.workflow.id,workflow.id);assert.equal(result.workflow.next,1);assert.equal(result.interrupted,false);
 record('102-1111aaaa',[{after:'private subscription credential'}],'rollback-applying');
 result=journey.evidence(c);assert.equal(result.interrupted,true);assert.ok(!JSON.stringify(result).includes('private subscription credential'));
 cfg.writeJSON(path.join(home,'workflows',workflow.id+'.json'),{...workflow,state:'abandoned'});
 assert.equal(journey.evidence(c).workflow,null);
}));
function backgroundFixture(fn) {return fixture(({home,c,record})=>{
 const currentID='2.0.0-preview.19-1111111111111111',oldID='2.0.0-preview.18-2222222222222222';
 const entry=id=>path.join(home,'releases',id,'bin','cac.cjs');
 for(const id of [currentID,oldID]) {
  fs.mkdirSync(path.dirname(entry(id)),{recursive:true});fs.writeFileSync(entry(id),'fixture entry',{mode:0o600});
  fs.writeFileSync(path.join(home,'releases',id,'.complete'),id+'\n',{mode:0o600});
 }
 const plist=path.join(home,'Library','LaunchAgents','local.cac.guard.work.plist');
 fs.mkdirSync(path.dirname(plist),{recursive:true});fs.writeFileSync(plist,'mock plist bytes',{mode:0o600});
 const value={Label:'local.cac.guard.work',Program:'/fixture/node',ProgramArguments:['/fixture/node',entry(currentID),'guard','serve','--env','work'],EnvironmentVariables:{CAC_HOME:home,PRIVATE_TOKEN:'must not be returned'}};
 let reads=0;
 const deps={platform:'darwin',homedir:()=>home,runtimeEntry:()=>entry(currentID),readPlist:file=>{assert.equal(file,plist);reads++;return value;}};
 const profile={...c,engine:{}};
 const deployed=()=>record('200-aaaa1111',[{kind:'service',path:plist,after:'private journal payload'}]);
 fn({home,profile,deps,value,plist,entry,currentID,oldID,deployed,reads:()=>reads});
});}
test('background startup runtime comparison distinguishes current and old owned releases without changing deployment evidence',()=>backgroundFixture(f=>{
 assert.equal(journey.evidence(f.profile,f.deps).backgroundRuntimeCurrent,null);assert.equal(f.reads(),0);
 f.deployed();let result=journey.evidence(f.profile,f.deps);
 assert.equal(result.deploymentCurrent,true);assert.equal(result.backgroundRuntimeCurrent,true);
 f.value.ProgramArguments[1]=f.entry(f.oldID);result=journey.evidence(f.profile,f.deps);
 assert.equal(result.deploymentCurrent,true);assert.equal(result.backgroundRuntimeCurrent,false);
 for(const secret of [f.home,'private journal payload','must not be returned'])assert.ok(!JSON.stringify(result).includes(secret));
 assert.equal(fs.readFileSync(f.plist,'utf8'),'mock plist bytes');
}));
test('background startup runtime is unknown off macOS or when plist parsing fails',()=>backgroundFixture(f=>{
 f.deployed();assert.equal(journey.evidence(f.profile,{...f.deps,platform:'linux'}).backgroundRuntimeCurrent,null);assert.equal(f.reads(),0);
 assert.equal(journey.evidence(f.profile,{...f.deps,readPlist:()=>{throw Error('timeout');}}).backgroundRuntimeCurrent,null);
 fs.rmSync(f.plist);assert.equal(journey.evidence(f.profile,f.deps).backgroundRuntimeCurrent,null);
}));
test('unrecognized, wrong-environment and incomplete startup definitions are unknown, not old',()=>backgroundFixture(f=>{
 f.deployed();
 f.value.ProgramArguments[5]='other';assert.equal(journey.evidence(f.profile,f.deps).backgroundRuntimeCurrent,null);
 f.value.ProgramArguments[5]='work';f.value.ProgramArguments[1]='/external/bin/cac.cjs';assert.equal(journey.evidence(f.profile,f.deps).backgroundRuntimeCurrent,null);
 f.value.ProgramArguments[1]=f.entry(f.oldID);f.value.EnvironmentVariables.CAC_HOME='/wrong';assert.equal(journey.evidence(f.profile,f.deps).backgroundRuntimeCurrent,null);
 f.value.EnvironmentVariables.CAC_HOME=f.home;fs.rmSync(path.join(f.home,'releases',f.oldID,'.complete'));assert.equal(journey.evidence(f.profile,f.deps).backgroundRuntimeCurrent,null);
}));
test('symlinked or externally writable startup files cannot claim a recognized runtime',()=>backgroundFixture(f=>{
 f.deployed();fs.chmodSync(f.plist,0o622);assert.equal(journey.evidence(f.profile,f.deps).backgroundRuntimeCurrent,null);
 fs.chmodSync(f.plist,0o600);fs.renameSync(f.plist,f.plist+'.real');fs.symlinkSync(f.plist+'.real',f.plist);
 assert.equal(journey.evidence(f.profile,f.deps).backgroundRuntimeCurrent,null);
}));
test('deployment, runtime and connection-check evidence follow the installed files',()=>fixture(({home,c})=>{
 const priv={...c,engine:{}},bin=path.join(cfg.envDir(c.name),'bin'),agents=path.join(home,'Library','LaunchAgents');
 const files=[path.join(bin,'claude-vscode'),path.join(bin,'claude'),path.join(agents,'local.cac.guard.work.plist')];
 let pending=true;const deps={homedir:()=>home,plan:(_,o)=>{assert.deepEqual(o,{service:true});return {operations:pending?[{}]:[]};},runtimeIdentity:()=>'v-1'};
 // Shared mode has no file-level answer; a missing workflow says nothing about the runtime.
 let e=journey.evidence(c,deps);assert.equal(e.deploymentPending,null);assert.equal(e.preparationRuntimeCurrent,null);assert.equal(e.routeConfirmed,false);
 assert.equal(journey.evidence(priv,deps).deploymentPending,true);
 assert.equal(journey.evidence(priv,{...deps,plan:()=>{throw Error('fixture');}}).deploymentPending,null);
 // Nothing is recorded while a write is still due or the files are missing.
 assert.equal(journey.confirm(priv,deps),false);assert.ok(!fs.existsSync(path.join(cfg.envDir(c.name),'journey.json')));
 pending=false;assert.throws(()=>journey.confirm(priv,deps));
 fs.mkdirSync(bin,{recursive:true});fs.mkdirSync(agents,{recursive:true});for(const f of files)fs.writeFileSync(f,'one\n');
 assert.equal(journey.evidence(priv,deps).routeConfirmed,false);
 assert.equal(journey.confirm(priv,deps),true);
 const note=path.join(cfg.envDir(c.name),'journey.json');assert.equal(fs.statSync(note).mode&0o077,0);
 assert.ok(!fs.readFileSync(note,'utf8').includes('ISP fixture'));
 assert.equal(journey.evidence(priv,deps).routeConfirmed,true);
 // A later write, a loosened file or another environment's note is not a confirmation.
 fs.writeFileSync(files[2],'two\n');assert.equal(journey.evidence(priv,deps).routeConfirmed,false);
 fs.writeFileSync(files[2],'one\n');assert.equal(journey.evidence(priv,deps).routeConfirmed,true);
 fs.chmodSync(note,0o644);assert.equal(journey.evidence(priv,deps).routeConfirmed,false);fs.chmodSync(note,0o600);
 const saved=JSON.parse(fs.readFileSync(note,'utf8'));cfg.writeJSON(note,{...saved,environment:'other'});assert.equal(journey.evidence(priv,deps).routeConfirmed,false);
 fs.rmSync(files[1]);fs.symlinkSync(files[0],files[1]);cfg.writeJSON(note,saved);assert.equal(journey.evidence(priv,deps).routeConfirmed,false);
 // Preparation done by an older runtime is reported as such; unfinished or legacy records stay unknown.
 const flow=(id,state,runtime)=>cfg.writeJSON(path.join(home,'workflows',id+'.json'),{id,environment:'work',state,index:1,steps:[{label:'x'}],...(runtime?{runtime}:{})});
 fs.rmSync(files[1]);fs.writeFileSync(files[1],'one\n');assert.equal(journey.evidence(priv,deps).routeConfirmed,true);
 flow('100-1111aaaa','completed','v-0');assert.equal(journey.evidence(priv,deps).preparationRuntimeCurrent,false);
 assert.equal(journey.evidence(priv,deps).routeConfirmed,false); // prepared again after the check
 assert.equal(journey.confirm(priv,deps),true);assert.equal(journey.evidence(priv,deps).routeConfirmed,true);
 flow('101-1111aaaa','completed','v-1');assert.equal(journey.evidence(priv,deps).preparationRuntimeCurrent,true);
 flow('102-1111aaaa','failed','v-1');assert.equal(journey.evidence(priv,deps).preparationRuntimeCurrent,null);
 flow('103-1111aaaa','completed');assert.equal(journey.evidence(priv,deps).preparationRuntimeCurrent,null);
}));
