'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const cfg=require('../runtime/config.cjs'),engine=require('../runtime/private-engine.cjs'),upgrade=require('../runtime/private-engine-runtime.cjs');
function fixture(t){
 const root=fs.mkdtempSync('/private/tmp/cc-engine-upgrade-'),old=process.env.CAC_HOME;process.env.CAC_HOME=root;
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(root,{recursive:true,force:true});});
 const exe=root+'/old-mihomo',next=root+'/new-mihomo';fs.writeFileSync(exe,'old-fixture',{mode:0o700});fs.writeFileSync(next,'new-fixture',{mode:0o700});
 const source=root+'/node.json';fs.writeFileSync(source,JSON.stringify({proxies:[{name:'fixed',type:'ss',server:'8.8.8.8',port:443,cipher:'aes-128-gcm',password:'fixture'}]}),{mode:0o600});
 const p=engine.plan({env:'upgrade',source,node:'fixed',country:'US',interfaceName:'en0'},{interfaces:()=>['en0'],bundled:()=>({executable:exe,sha256:cfg.hash(fs.readFileSync(exe))})});engine.apply('upgrade',p.id);
 const c=cfg.load('upgrade'),candidate=()=>({executable:next,sha256:cfg.hash(fs.readFileSync(next))});
 return {root,exe,next,c,candidate,file:path.join(cfg.envDir(c.name),'managed.json')};
}
 test('explicit preparation replaces a changed app engine with a verified runtime while preserving node and identity',t=>{
 const f=fixture(t),before=fs.readFileSync(f.c.engine.nodeFile),id=fs.readFileSync(path.join(cfg.envDir(f.c.name),'uuid'));
 fs.writeFileSync(f.exe,'updated-app-binary');assert.throws(()=>engine.assertExecutable(f.c),e=>e.code==='CC_ENGINE_PROGRAM_CHANGED');
 const result=upgrade.prepare(f.c.name,{candidate:f.candidate,sessions:()=>({busy:true,serviceLoaded:false,sessions:[{kind:'cli',reason:'Cindy'},{kind:'cli-child'},{kind:'claude'},{kind:'claude-child'},{kind:'privacy-process'}]})});assert.equal(result.changed,true);
 const fresh=cfg.load(f.c.name);assert.deepEqual({...fresh.engine,executable:f.c.engine.executable,executableHash:f.c.engine.executableHash},f.c.engine);
 assert.equal(fresh.expectedNode,f.c.expectedNode);assert.equal(fresh.expectedCountry,f.c.expectedCountry);assert.deepEqual(fs.readFileSync(fresh.engine.nodeFile),before);assert.deepEqual(fs.readFileSync(path.join(cfg.envDir(f.c.name),'uuid')),id);assert.doesNotThrow(()=>engine.assertExecutable(fresh));
 assert.equal(upgrade.prepare(f.c.name,{candidate:f.candidate,sessions:()=>{throw Error('unchanged runtime is read-only');}}).changed,false);
});
test('busy sessions and invalid incoming engine never update the saved profile',t=>{
 const f=fixture(t),before=fs.readFileSync(f.file);
 assert.throws(()=>upgrade.prepare(f.c.name,{candidate:f.candidate,sessions:()=>({busy:true})}),/停止后台/);assert.deepEqual(fs.readFileSync(f.file),before);
 assert.throws(()=>upgrade.prepare(f.c.name,{candidate:f.candidate,sessions:()=>({busy:true,sessions:[]})}),/停止后台/);assert.deepEqual(fs.readFileSync(f.file),before);
 // Editors, browsers, a loaded Guard, private-engine and unknown sessions still refuse; same-exit CLI and strict-container sessions do not.
 for(const kind of ['vscode','vscode-window','vscode-host','vscode-launch','browser','browser-launch','guard','guard-service','private-engine','unknown'])assert.throws(()=>upgrade.prepare(f.c.name,{candidate:f.candidate,sessions:()=>({busy:true,sessions:[{kind},{kind:'cli'},{kind:'claude-child'},{kind:'privacy-process'},{kind:'strict-container'}]})}),/停止后台/);
 assert.throws(()=>upgrade.prepare(f.c.name,{candidate:f.candidate,sessions:()=>({busy:true,serviceLoaded:true,sessions:[{kind:'cli'},{kind:'claude-child'},{kind:'strict-container'}]})}),/停止后台/);assert.deepEqual(fs.readFileSync(f.file),before);
 assert.throws(()=>upgrade.prepare(f.c.name,{candidate:()=>({...f.candidate(),sha256:'0'.repeat(64)}),sessions:()=>({busy:false})}),e=>e.code==='CC_ENGINE_PROGRAM_CHANGED');assert.deepEqual(fs.readFileSync(f.file),before);
 fs.appendFileSync(f.c.engine.nodeFile,'changed');assert.throws(()=>upgrade.prepare(f.c.name,{candidate:f.candidate,sessions:()=>({busy:false})}),/节点内容/);assert.deepEqual(fs.readFileSync(f.file),before);
});
test('real on-disk Cindy/CLI, privacy and same-exit strict-container leases do not block engine preparation, while vscode-host and final-exit changes still block',t=>{
 const f=fixture(t),region=require('../runtime/region.cjs'),envSessions=require('../runtime/environment-sessions.cjs');
 const now=Date.now(),c=f.c;
 cfg.writeJSON(path.join(cfg.envDir(c.name),'guard-status.json'),{schema:1,name:c.name,configHash:cfg.fingerprint(c),state:'ready',ip:'203.0.113.10',country:'US',route:['fixed'],expiresAt:now+60000});
 const record={schema:1,profileHash:cfg.fingerprint(c),node:c.expectedNode,ip:'203.0.113.10',country:'US',timezone:'America/Los_Angeles',language:'en-US',locale:'en-US',languages:['en-US','en'],providers:['ipwho.is','ipapi.co'],createdAt:now,checkedAt:new Date(now).toISOString(),expiresAt:now+86400000};
 cfg.writeJSON(region.file(c),record);
 const releaseCli=envSessions.acquire(c,{role:'cli'}),releaseCliChild=envSessions.acquire(c,{role:'cli-child'});
 const releaseClaude=region.acquire(c,record,{role:'claude'}),releaseClaudeChild=region.acquire(c,record,{role:'claude-child'}),releasePrivacy=region.acquire(c,record,{role:'privacy-process'});
 try{
  const inspect=n=>envSessions.inspect(n,{serviceInfo:()=>({loaded:false,running:false,pid:null}),processes:[]});
  const observed=inspect(c.name);
  assert.equal(observed.busy,true);
  for(const kind of ['cli','cli-child','claude','claude-child','privacy-process'])assert.ok(observed.sessions.some(s=>s.kind===kind),'expected real lease kind '+kind);
  assert.equal(envSessions.hasNonCliBlocker(observed),false);
  const source=f.root+'/node.json';
  const source2=f.root+'/node2.json';fs.writeFileSync(source2,JSON.stringify({proxies:[{name:'fixed-other',type:'ss',server:'8.8.4.4',port:443,cipher:'aes-128-gcm',password:'fixture'}]}),{mode:0o600});
  const planSameExit=engine.plan({env:c.name,source,node:'fixed',country:'US',interfaceName:'en0'},{interfaces:()=>['en0'],bundled:()=>({executable:f.exe,sha256:cfg.hash(fs.readFileSync(f.exe))})});
  const planNewExit=engine.plan({env:c.name,source:source2,node:'fixed-other',country:'JP',interfaceName:'en0'},{interfaces:()=>['en0'],bundled:()=>({executable:f.exe,sha256:cfg.hash(fs.readFileSync(f.exe))})});

  // vscode-host always blocks both engine.apply and upgrade.prepare.
  const releaseVs=region.acquire(c,record,{role:'vscode-host'});
  try{
   assert.equal(envSessions.hasNonCliBlocker(inspect(c.name)),true);
   assert.equal(envSessions.hasNonCliBlocker(inspect(c.name),{allowContainerSessions:true}),true);
   const reasons=envSessions.nonCliBlockerReasons(inspect(c.name),{allowContainerSessions:true});
   assert.ok(reasons.length>0);assert.doesNotMatch(reasons,/Cindy/);
   assert.throws(()=>upgrade.prepare(c.name,{candidate:f.candidate,sessions:inspect}),/仍在运行：/);
   assert.throws(()=>engine.apply(c.name,planSameExit.id,{sessions:inspect}),/停止后台/);
   assert.throws(()=>upgrade.prepare(c.name,{candidate:f.candidate,sessions:inspect}),/停止后台/);
  }finally{releaseVs();}

  // strict-container still blocks default checks and final-exit changes (new node/country),
  // while allowing same-exit App update (upgrade.prepare) and same-exit private-engine apply.
  const releaseContainer=region.acquire(c,record,{role:'strict-container'});
  try{
   assert.equal(envSessions.hasNonCliBlocker(inspect(c.name)),true);
   assert.equal(envSessions.hasNonCliBlocker(inspect(c.name),{allowContainerSessions:true}),false);
   assert.throws(()=>engine.apply(c.name,planNewExit.id,{sessions:inspect}),/隔离容器.*仍在运行：/);
   // Unknown container state still blocks even with allowContainerSessions: true.
   assert.throws(()=>upgrade.prepare(c.name,{candidate:f.candidate,sessions:()=>({busy:true,serviceLoaded:false,sessions:[{kind:'strict-container'},{kind:'unknown',reason:'隔离容器尚未确认退出'}]})}),/隔离容器尚未确认退出/);
   // Same-exit engine apply & runtime binary upgrade succeed with live strict-container sessions.
   engine.apply(c.name,planSameExit.id,{sessions:inspect});
   const result=upgrade.prepare(c.name,{candidate:f.candidate,sessions:inspect});
   assert.equal(result.changed,true);
  }finally{releaseContainer();}
 }finally{releasePrivacy();releaseClaudeChild();releaseClaude();releaseCliChild();releaseCli();}
});
test('desktop preparation wakes embedded VZ and removes only verified stale session records',async t=>{
 const f=fixture(t),strict=require('../runtime/strict-container.cjs');
 const prefix=strict.names(f.c.name).workPrefix,missing={context:'embedded-vz',name:prefix+'aaaaaaaa'};
 const live={context:'embedded-vz',name:prefix+'bbbbbbbb'};
 const exited={context:'embedded-vz',name:prefix+'cccccccc'};
 const labels={'local.cac.strict.env':f.c.name,'local.cac.strict.home':cfg.hash(cfg.home())};
 const records=path.join(cfg.envDir(f.c.name),'strict','state.json');
 cfg.writeJSON(records,{schema:1,environment:f.c.name,contexts:['embedded-vz'],sessions:[missing,live,exited]});
 let running=false,wakes=0,unavailable=true;
 const deps={candidate:f.candidate,candidates:[],vzStatus:()=>({prepared:true,running}),
  vzEnsureRunning:async()=>{wakes++;running=true;},
  execFileSync:(_cmd,args)=>{
   const target=args.at(-1);
   if(unavailable)throw Error('Docker unavailable');
   if(target===missing.name)throw Object.assign(Error('missing'),{stderr:'No such container'});
   assert.ok([live.name,exited.name].includes(target));
   const active=target===live.name;
   return JSON.stringify([{Name:'/'+target,Config:{Labels:labels},State:{Running:active,Status:active?'running':'exited'}}]);
  },
  sessions:()=>({busy:true,serviceLoaded:false,sessions:[{kind:'strict-container'}]})
 };
 await assert.rejects(upgrade.prepareForDesktop(f.c.name,deps),/Docker unavailable/);
 assert.deepEqual(strict.state(f.c.name).sessions,[missing,live,exited]);
 assert.deepEqual(cfg.load(f.c.name).engine,f.c.engine);
 unavailable=false;
 assert.equal((await upgrade.prepareForDesktop(f.c.name,deps)).changed,true);
 assert.equal(wakes,1);
 assert.deepEqual(strict.state(f.c.name).sessions,[live]);
});
test('startup reports engine drift before loading a KeepAlive service or polling a nonexistent status',async t=>{
 const f=fixture(t);fs.writeFileSync(f.exe,'changed');let start=0,status=0;
 await assert.rejects(require('../runtime/desktop-launch.cjs').ready(f.c.name,{start:()=>start++,status:async()=>status++}),e=>e.code==='CC_ENGINE_PROGRAM_CHANGED'&&/重新准备/.test(e.message));assert.equal(start,0);assert.equal(status,0);
});
test('private preparation schedules engine rebinding before program privacy verification',()=>{
 const steps=require('../runtime/desktop-workflow.cjs').build({env:'fixture',backend:'private'});
 assert.equal(steps[1].args[1],'private-engine-runtime-prepare');assert.equal(steps[2].args[0],'privacy');
 assert.ok(!require('../runtime/desktop-workflow.cjs').build({env:'fixture'}).some(s=>s.args[1]==='private-engine-runtime-prepare'));
});
