'use strict';
// Synthetic source and VM dependency mocks exercise immutable-copy lifecycle;
// this is not vendor binary attestation or real VSCode/Claude acceptance.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const cfg=require('../runtime/config.cjs'),realDeploy=require('../runtime/deploy.cjs');
const modulePath=require.resolve('../runtime/vscode.cjs'),moduleText=fs.readFileSync(modulePath,'utf8');
function fixture(fn) {
 const saved=process.env.CAC_HOME,home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cc-vscode-binding-')));process.env.CAC_HOME=home;
 try {
  const source=path.join(home,'source'),manifest={name:'claude-code',publisher:'Anthropic',version:'2.1.304',main:'./extension.js'};
  const payloads=[['extension.js','module.exports = {synthetic:true};','479ba61072e8fd951f891fba6585d7331077d267f0b0bd14e9fb8d808b006aa7'],['package.json',JSON.stringify(manifest),'f2393017167609d6bf282f5ce5a266cb82922f78633fce05fb57d623f2f59c90'],['webview/index.js','// synthetic webview','90995ab2ff5a51593743b708f3b38f0e05f9623ae612b468d7255ef18702722c'],['webview/index.css','/* synthetic style */','4e924f055009757f04ef2fa79a9b342b062496c91ffc3e01e75a3bdacce86f71']];
  for(const [name,text] of payloads)cfg.atomic(path.join(source,name),text);
  const binary=path.join(source,'resources/native-binary/claude');cfg.atomic(binary,'synthetic non-executable content',0o700);
  const fileHash=file=>{const text=fs.readFileSync(file,'utf8');return payloads.find(p=>p[1]===text)?.[2]||cfg.hash(text);};
  const privacy={fileHash,hookHash:()=> 'fixed-fixture-hook',inspect:()=>({verified:true})};
  const c={schema:1,name:'binding_fixture',mode:'isolated',privacy:{mode:'verified'}};
  let runtime=path.join(home,'releases/release-a/bin/cac.cjs');
  const fakeProcess={execPath:'/fixture/unchanged-node',platform:process.platform,kill:()=>{throw Error('No real process access');},env:{}};
  const quote=v=>`'${String(v).replaceAll("'", "'\\''")}'`;
  const deploy={json:realDeploy.json,target:realDeploy.target,plan(profile,options){
   const wrapper=path.join(cfg.envDir(c.name),'bin','claude-vscode');
   const wrapperText=`#!/bin/sh\nexport CAC_HOME=${quote(home)}\nexec ${quote(fakeProcess.execPath)} ${quote(runtime)} vscode-run --env ${quote(c.name)} -- "$@"\n`;
   const values={'claudeCode.claudeProcessWrapper':wrapper};
   return {environment:c.name,operations:[realDeploy.target(wrapper,wrapperText,'file',{mode:0o700}),realDeploy.target(options.settings,JSON.stringify(values),'settings',{keys:values})]};
  },apply(plan){for(const op of plan.operations)cfg.atomic(op.path,op.after,op.mode);return {changed:true,deployment:'fixture-only'};}};
  const isolated={exports:{}};
  const fakeRequire=name=>{
   if(name==='./privacy.cjs')return privacy;
   if(name==='./deploy.cjs')return deploy;
   if(name==='./release.cjs')return {runtimeEntry:()=>runtime};
   if(name==='./data-access.cjs')return {acquire:()=>()=>{}};
   if(name==='node:fs')return {...fs,readFileSync(file,...args){if(typeof file==='string'&&path.dirname(file)===path.dirname(modulePath))return Buffer.from('fixed-fixture-implementation');return fs.readFileSync(file,...args);}};
   if(name.startsWith('./'))return require(path.join(path.dirname(modulePath),name));
   if(name==='../package.json')return require('../package.json');
   return require(name);
  };
  vm.runInNewContext(moduleText,{module:isolated,exports:isolated.exports,require:fakeRequire,__dirname:path.dirname(modulePath),process:fakeProcess,Buffer,console},{filename:modulePath});
  const managed=isolated.exports;
  fn({managed,c,home,source,fakeProcess,setRuntime(value){runtime=path.join(home,`releases/${value}/bin/cac.cjs`);},get runtime(){return runtime;}});
 } finally {if(saved===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=saved;fs.rmSync(home,{recursive:true,force:true});}
}
test('runtime-only updates at the same Node path create a new immutable private extension with matching wrapper',()=>fixture(f=>{
 const first=f.managed.harden(f.c,f.source,true),old=f.managed.inspect(f.c),oldTree=f.managed.inventory(old.state.root),oldEntry=fs.readFileSync(path.join(old.state.root,'cac-entry.cjs'));
 f.setRuntime('release-b');assert.throws(()=>f.managed.inspect(f.c),/runtime binding changed/);
 const second=f.managed.harden(f.c,f.source,true),current=f.managed.inspect(f.c);
 assert.notEqual(first.id,second.id);assert.notEqual(old.state.root,current.state.root);
 assert.equal(f.managed.inventory(old.state.root),oldTree);assert.deepEqual(fs.readFileSync(path.join(old.state.root,'cac-entry.cjs')),oldEntry);
 assert.equal(current.state.runtimeEntry,f.runtime);assert.equal(current.policy.runtimeEntry,f.runtime);
 assert.equal(current.policy.wrapperHash,cfg.hash(fs.readFileSync(current.policy.wrapper)));
 assert.ok(fs.readFileSync(current.policy.wrapper,'utf8').includes(f.runtime));
 assert.ok(fs.readFileSync(path.join(current.state.root,'cac-entry.cjs'),'utf8').includes('/release-b/runtime/vscode-host.cjs'));
 assert.equal(f.managed.harden(f.c,f.source,true).id,second.id);
 // inspect also runs inside Electron, whose executable differs from external Node.
 f.fakeProcess.execPath='/fixture/Visual Studio Code';assert.doesNotThrow(()=>f.managed.inspect(f.c));
}));
test('modified immutable copies and backend wrappers remain refused after runtime rebinding',()=>fixture(f=>{
 f.managed.harden(f.c,f.source,true);const {state,policy}=f.managed.inspect(f.c),entry=path.join(state.root,'cac-entry.cjs'),original=fs.readFileSync(entry);
 fs.appendFileSync(entry,'\n// drift');assert.throws(()=>f.managed.inspect(f.c),/integrity/);assert.throws(()=>f.managed.harden(f.c,f.source,true),/Existing private extension changed/);
 cfg.atomic(entry,original);fs.appendFileSync(policy.wrapper,'\n# drift');assert.throws(()=>f.managed.inspect(f.c),/wrapper changed/);
}));
test('legacy metadata still requires exact current runtime entry content and existing seals',()=>fixture(f=>{
 f.managed.harden(f.c,f.source,true);const {state,policy}=f.managed.inspect(f.c),file=f.managed.stateFile(f.c),policyFile=path.join(state.root,'cac-policy.json');
 delete state.runtimeEntry;delete policy.runtimeEntry;cfg.writeJSON(policyFile,policy);state.treeHash=f.managed.inventory(state.root);state.policyHash=cfg.hash(fs.readFileSync(policyFile));cfg.writeJSON(file,state);
 assert.doesNotThrow(()=>f.managed.inspect(f.c));
 f.setRuntime('release-b');assert.throws(()=>f.managed.inspect(f.c),/runtime binding changed/);
}));
test('container-sealed VSCode copy strips macOS native binary execute bits and refuses native backend reuse',()=>fixture(f=>{
 const strict=require('../runtime/strict-container.cjs');
 strict.setBackend(f.c.name,'container');
 f.managed.harden(f.c,f.source,true);
 const {state,policy}=f.managed.inspect(f.c);
 assert.equal(state.containerSealed,true);
 assert.equal(policy.containerSealed,true);
 const sealedNative=path.join(state.root,'resources','native-binary','claude');
 assert.equal(fs.lstatSync(sealedNative).mode & 0o111,0);
 // Restoring +x on the sealed binary breaks integrity & execute check
 fs.chmodSync(sealedNative,0o700);
 assert.throws(()=>f.managed.inspect(f.c),/integrity|executable/);
 fs.chmodSync(sealedNative,0o600);
 assert.doesNotThrow(()=>f.managed.inspect(f.c));
 // Switching back to native must refuse the container-sealed copy
 strict.setBackend(f.c.name,'native');
 assert.throws(()=>f.managed.inspect(f.c),/container backend|runtime binding changed/);
}));
