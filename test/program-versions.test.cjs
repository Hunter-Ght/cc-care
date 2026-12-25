'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),versions=require('../runtime/program-versions.cjs'),catalog=require('../runtime/program-catalog.cjs'),installer=require('../runtime/extension-installer.cjs');
// launchd labels are per user, even when CAC_HOME is temporary.
// Avoid colliding with an existing user's work Guard during fixture deployment.
const testEnvironment='versions-fixture-'+process.pid;
function fixture(t){
 const old=process.env.CAC_HOME,home=fs.mkdtempSync('/private/tmp/cc-versions-');process.env.CAC_HOME=home;
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});});
 const paths={};for(const v of catalog.downloadable){const d=catalog.descriptor(v),p=installer._testing.paths(v);fs.mkdirSync(path.dirname(p.binary),{recursive:true,mode:0o700});cfg.atomic(p.binary,'fixture-'+v,0o700);cfg.atomic(path.join(p.extension,'version'),v);cfg.writeJSON(p.receipt,{schema:1,version:v,platform:d.platform,source:d.source,archiveSHA256:d.sha256,archiveBytes:d.archiveBytes,treeHash:d.treeHash});paths[v]=p;}
 const versionOf=f=>f.includes('2.1.314')?'2.1.314':'2.1.304';
 const audit=e=>{const v=versionOf(e),d=catalog.descriptor(v);return {version:v,treeHash:fs.readFileSync(path.join(e,'version'),'utf8')===v?d.treeHash:'changed',binary:path.join(e,'resources/native-binary/claude')};};
 const inspectBinary=b=>({version:versionOf(b),binaryHash:cfg.hash(fs.readFileSync(b))});
 const deps={audit,inspectBinary,sessions:()=>({busy:false,serviceLoaded:false,sessions:[]}),installer:{audit,inspectBinary:b=>({version:versionOf(b),binaryHash:catalog.descriptor(versionOf(b)).binarySHA256})}};
 const c=cfg.create(testEnvironment,{mode:'isolated',binary:paths['2.1.304'].binary,expectedNode:'original-node',expectedCountry:'US'});
 require('../runtime/desktop-settings.cjs').save(c.name,{extension:paths['2.1.304'].extension,script:'',policy:''});
 const markers=['uuid','machine_id','hostname','mac_address','.claude/account-fixture','vscode/user-data/workspaceStorage/fixture','login-browser/profile/cookies-fixture'];for(const f of markers)if(!fs.existsSync(path.join(cfg.envDir(c.name),f)))cfg.atomic(path.join(cfg.envDir(c.name),f),'preserve-'+f);
 const preserved=()=>Object.fromEntries(markers.map(f=>[f,fs.readFileSync(path.join(cfg.envDir(c.name),f),'utf8')]));
 return {home,c,deps,paths,preserved};
}
test('program catalog is explicit, versioned and contains no latest or arbitrary download URL',()=>{
 assert.equal(catalog.recommended,'2.1.321');assert.throws(()=>catalog.descriptor('latest'));assert.throws(()=>catalog.descriptor('99.0.0'));
 assert.notEqual(installer.catalog('2.1.304').sha256,installer.catalog('2.1.314').sha256);
 assert.notEqual(installer._testing.paths('2.1.304').root,installer._testing.paths('2.1.314').root);
 for(const version of catalog.downloadable){const d=catalog.descriptor(version);assert.equal(catalog.native[d.binarySHA256],version);assert.equal(catalog.supported[version].length,4);assert.equal(d.allowedURLs.length,2);}
 assert.equal(require('../runtime/launch.cjs').environment({name:'fixture',mode:'guarded',configDir:'/fixture/.claude',guardPort:17900},{DISABLE_AUTOUPDATER:'0'}).DISABLE_AUTOUPDATER,'1');
});
test('paired update and rollback change only program pointers; current node and all user data survive',t=>{
 const f=fixture(t),before=cfg.load(testEnvironment),data=f.preserved();
 const p=versions.plan(testEnvironment,{version:'2.1.314'},f.deps);assert.equal(p.fromVersion,'2.1.304');assert.equal(cfg.load(testEnvironment).binary,before.binary);
 const applied=versions.apply(testEnvironment,p.id,f.deps);assert.equal(applied.ready,false);assert.equal(applied.requiresReprepare,true);
 assert.equal(cfg.load(testEnvironment).binary,f.paths['2.1.314'].binary);assert.deepEqual(f.preserved(),data);
 const s=versions.status(testEnvironment,f.deps);assert.equal(s.current.paired,true);assert.equal(s.current.extensionVersion,'2.1.314');assert.equal(s.current.cliVersion,'2.1.314');assert.equal(s.rollback[0].version,'2.1.304');
 const changed={...cfg.load(testEnvironment),expectedNode:'user-changed-node'};cfg.writeJSON(path.join(cfg.envDir(testEnvironment),'managed.json'),changed);
 const undo=versions.plan(testEnvironment,{rollback:applied.id},f.deps);versions.apply(testEnvironment,undo.id,f.deps);
 assert.equal(cfg.load(testEnvironment).binary,before.binary);assert.equal(cfg.load(testEnvironment).expectedNode,'user-changed-node');assert.deepEqual(f.preserved(),data);
 const old=fs.readFileSync(path.join(cfg.envDir(testEnvironment),'program-versions',applied.id+'.json'),'utf8');assert.ok(!old.includes('preserve-'));assert.ok(!old.includes('original-node'));
});
test('active sessions, loaded service, stale previews and changed sources never save a new program',t=>{
 const f=fixture(t),file=path.join(cfg.envDir(testEnvironment),'managed.json'),before=fs.readFileSync(file),p=versions.plan(testEnvironment,{version:'2.1.314'},f.deps);
 for(const sessions of [{busy:true},{busy:false,serviceLoaded:true}])assert.throws(()=>versions.apply(testEnvironment,p.id,{...f.deps,sessions:()=>sessions}),/停止后台保护/);
 assert.deepEqual(fs.readFileSync(file),before);
 fs.appendFileSync(f.paths['2.1.314'].binary,'changed');assert.throws(()=>versions.apply(testEnvironment,p.id,f.deps),/已变化/);assert.deepEqual(fs.readFileSync(file),before);
 cfg.atomic(f.paths['2.1.314'].binary,'fixture-2.1.314',0o700);const c={...cfg.load(testEnvironment),expectedCountry:'JP'};cfg.writeJSON(file,c);assert.throws(()=>versions.apply(testEnvironment,p.id,f.deps),/重新预览/);
});
test('rollback refuses changed retained files and cross-environment or symlink receipts',t=>{
 const f=fixture(t),p=versions.plan(testEnvironment,{version:'2.1.314'},f.deps);versions.apply(testEnvironment,p.id,f.deps);
 fs.appendFileSync(path.join(f.paths['2.1.304'].extension,'version'),'changed');assert.equal(versions.status(testEnvironment,f.deps).rollback.length,0);assert.throws(()=>versions.plan(testEnvironment,{rollback:p.id},f.deps),/变化/);
 const file=path.join(cfg.envDir(testEnvironment),'program-versions',p.id+'.json'),j=cfg.readJSON(file);j.environment='another';cfg.writeJSON(file,j);assert.throws(()=>versions.plan(testEnvironment,{rollback:p.id},f.deps),/不属于/);
 fs.rmSync(file);fs.symlinkSync(path.join(cfg.envDir(testEnvironment),'managed.json'),file);assert.throws(()=>versions.status(testEnvironment,f.deps),/Unsafe/);
});
test('unavailable current source is repairable but never invents a rollback; account status is not an admission gate',t=>{
 const f=fixture(t);require('../runtime/desktop-settings.cjs').save(testEnvironment,{extension:'/missing/source'});
 const s=versions.status(testEnvironment,f.deps);assert.equal(s.current,null);assert.ok(s.reason);
 const p=versions.plan(testEnvironment,{version:'2.1.314'},f.deps);versions.apply(testEnvironment,p.id,f.deps);assert.equal(versions.status(testEnvironment,f.deps).rollback.length,0);
 assert.throws(()=>versions.plan(testEnvironment,{version:'9.9.9'},f.deps),/尚未提供/);
});

test('failed program preparation can be rolled back without completing it; unrelated or running preparations are never ended',t=>{
 const f=fixture(t),up=versions.plan(testEnvironment,{version:'2.1.314'},f.deps);versions.apply(testEnvironment,up.id,f.deps);
 const key=Date.now()+'-abcdef12',file=path.join(cfg.home(),'workflows',key+'.json'),c=cfg.load(testEnvironment);
 const job={schema:1,id:key,environment:testEnvironment,state:'failed',index:1,steps:[{label:'save'},{label:'check'}],input:{binary:c.binary,extension:f.paths['2.1.314'].extension},ownerPid:null,childPid:null,error:'fixture'};cfg.writeJSON(file,job);
 assert.throws(()=>versions.plan(testEnvironment,{version:'2.1.304'},f.deps),/当前准备流程/);
 cfg.writeJSON(file,{...job,input:{...job.input,binary:'/other/program'}});assert.throws(()=>versions.plan(testEnvironment,{rollback:up.id},f.deps),/不同程序/);
 cfg.writeJSON(file,{...job,state:'running',ownerPid:process.pid});assert.throws(()=>versions.plan(testEnvironment,{rollback:up.id},f.deps),/还在运行/);
 cfg.writeJSON(file,job);const undo=versions.plan(testEnvironment,{rollback:up.id},f.deps);assert.equal(undo.endsUnfinishedPreparation,true);
 versions.apply(testEnvironment,undo.id,f.deps);assert.equal(cfg.readJSON(file).state,'abandoned');assert.equal(cfg.load(testEnvironment).binary,f.paths['2.1.304'].binary);
});
