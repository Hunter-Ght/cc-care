'use strict';
const {test,beforeEach,afterEach}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const cfg=require('../runtime/config.cjs'),sessions=require('../runtime/environment-sessions.cjs');
let temp,previous,children;
beforeEach(()=>{temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-environment-session-'));previous=process.env.CAC_HOME;process.env.CAC_HOME=temp;children=[];});
afterEach(async()=>{for(const child of children){try{child.kill('SIGKILL');}catch{}if(child.exitCode===null&&child.signalCode===null)await new Promise(r=>child.once('exit',r));}fs.rmSync(temp,{recursive:true,force:true});if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;});
const profile=n=>cfg.create(n,{mode:'isolated',binary:process.execPath});
const clean={serviceInfo:()=>({loaded:false}),processes:[]};
const leaseFiles=()=>{const dir=path.join(temp,'environment-sessions','leases');return fs.existsSync(dir)?fs.readdirSync(dir):[];};
function child(n,hold=true){
 const source=`const s=require(${JSON.stringify(require.resolve('../runtime/environment-sessions.cjs'))}),c=require(${JSON.stringify(require.resolve('../runtime/config.cjs'))}).load(${JSON.stringify(n)});try{const release=s.acquire(c,{role:'cli'});console.log('ACQUIRED');${hold?'setInterval(()=>{},1000);':"release();"}}catch(e){console.log('REFUSED');process.exitCode=2}`;
 const p=cp.spawn(process.execPath,['-e',source],{env:{...process.env,CAC_HOME:temp},stdio:['ignore','pipe','pipe']});children.push(p);let out='';const ready=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Fixture child timed out')),10000);p.stdout.on('data',b=>{out+=b;if(/ACQUIRED|REFUSED/.test(out)){clearTimeout(timer);resolve(out.trim());}});p.once('error',e=>{clearTimeout(timer);reject(e);});p.once('exit',()=>{if(!out){clearTimeout(timer);reject(Error('Fixture child exited without evidence'));}});});return {p,ready};
}
test('same-environment CLI, browser and VSCode coexist while another environment is refused',()=>{
 const a=profile('a'),b=profile('b'),releaseA=sessions.acquire(a,{role:'cli'},clean),releaseA2=sessions.acquire(a,{role:'vscode-launch'},clean);
 try{assert.equal(sessions.inspect('a',clean).busy,true);assert.equal(sessions.switchCheck('b',clean).allowed,false);assert.throws(()=>sessions.acquire(b,{role:'browser-launch'},clean),/请先退出环境/);releaseA();assert.throws(()=>sessions.acquire(b,{},clean),/请先退出环境/);}finally{releaseA2();releaseA();}
 const releaseB=sessions.acquire(b,{},clean);releaseB();assert.equal(sessions.switchCheck('a',clean).allowed,true);
});
test('inspection is read-only and a crashed owner is ignored until next acquire safely cleans its exact lease',async()=>{
 profile('a');const b=profile('b'),c=child('a');assert.equal(await c.ready,'ACQUIRED');const files=leaseFiles(),before=fs.readFileSync(path.join(temp,'environment-sessions','leases',files[0]));c.p.kill('SIGKILL');await new Promise(r=>c.p.once('exit',r));
 assert.equal(sessions.inspect('a',clean).busy,false);assert.deepEqual(leaseFiles(),files);assert.deepEqual(fs.readFileSync(path.join(temp,'environment-sessions','leases',files[0])),before);
 const release=sessions.acquire(b,{},clean);assert.equal(leaseFiles().length,1);assert.notEqual(leaseFiles()[0],files[0]);release();
});
test('inspection tolerates a global lease released after listing without inventing a blocker',t=>{
 const a=profile('a');profile('b');const release=sessions.acquire(a,{},clean),dir=path.join(temp,'environment-sessions','leases');
 const list=fs.readdirSync,unlink=fs.unlinkSync;let raced=false;
 const mock=t.mock.method(fs,'readdirSync',function(file,...args){const names=list.call(this,file,...args);if(file===dir&&!raced){raced=true;unlink(path.join(dir,names[0]));}return names;});
 try{assert.equal(sessions.switchCheck('b',clean).allowed,true);assert.equal(raced,true);}finally{mock.mock.restore();release();}
});
test('inspection tolerates a region lease released after listing',t=>{
 const a=profile('a'),dir=path.join(cfg.envDir(a.name),'region/sessions');
 const file=path.join(dir,process.pid+'-'+'a'.repeat(24)+'.json');cfg.writeJSON(file,{schema:1,pid:process.pid,birth:require('../runtime/region.cjs').birth(process.pid),role:'claude-child'});
 const list=fs.readdirSync,unlink=fs.unlinkSync;let raced=false;
 const mock=t.mock.method(fs,'readdirSync',function(target,...args){const names=list.call(this,target,...args);if(target===dir&&!raced){raced=true;unlink(file);}return names;});
 try{assert.equal(sessions.inspect('a',clean).busy,false);assert.equal(raced,true);}finally{mock.mock.restore();}
});
test('a global lease is published whole before read-only inspection can see it',t=>{
 const a=profile('a');profile('b');const write=fs.writeFileSync;let observed=false;
 const mock=t.mock.method(fs,'writeFileSync',function(file,value,...args){
  if(typeof value==='string'&&value.includes('"role":"cli"')){
   observed=true;const fd=fs.openSync(file,'wx',0o600);
   try{assert.equal(sessions.inspect('a',clean).busy,false,'a concurrent inspector must not see an incomplete record');return write.call(this,fd,value);}finally{fs.closeSync(fd);}
  }
  return write.call(this,file,value,...args);
 });
 let release;try{release=sessions.acquire(a,{},clean);assert.equal(observed,true);assert.equal(sessions.inspect('a',clean).busy,true);}finally{mock.mock.restore();release?.();}
});
test('simultaneous cross-process launches admit exactly one environment',async()=>{
 profile('a');profile('b');const a=child('a'),b=child('b');const results=await Promise.all([a.ready,b.ready]);assert.equal(results.filter(v=>v==='ACQUIRED').length,1);assert.equal(results.filter(v=>v==='REFUSED').length,1);
});
test('simultaneous processes in the same environment both retain their leases',async()=>{
 profile('a');profile('b');const a=child('a'),a2=child('a');assert.deepEqual(await Promise.all([a.ready,a2.ready]),['ACQUIRED','ACQUIRED']);assert.equal(sessions.inspect('a',clean).sessions.filter(s=>s.kind==='cli').length,2);assert.equal(sessions.switchCheck('b',clean).allowed,false);
});
test('unknown birth, malformed ownership and foreign links fail closed without deleting records',()=>{
 const a=profile('a'),b=profile('b'),release=sessions.acquire(a,{},clean);const file=path.join(temp,'environment-sessions','leases',leaseFiles()[0]),bytes=fs.readFileSync(file);
 assert.equal(sessions.switchCheck('b',{...clean,birth:()=>null,alive:()=>true}).allowed,false);assert.throws(()=>sessions.acquire(b,{}, {...clean,birth:()=>null,alive:()=>true}),/请先退出环境/);assert.deepEqual(fs.readFileSync(file),bytes);release();
 fs.writeFileSync(file,'{}',{mode:0o600});assert.equal(sessions.switchCheck('b',clean).allowed,false);assert.throws(()=>sessions.acquire(b,{},clean),/会话/);assert.equal(fs.readFileSync(file,'utf8'),'{}');
 fs.unlinkSync(file);const outside=path.join(temp,'outside');fs.writeFileSync(outside,'{}',{mode:0o600});fs.symlinkSync(outside,file);assert.equal(sessions.switchCheck('b',clean).allowed,false);assert.throws(()=>sessions.acquire(b,{},clean));assert.ok(fs.lstatSync(file).isSymbolicLink());
});
test('legacy running editor and old region leases block switching without killing or retargeting them',()=>{
 profile('a');profile('b');const dir=cfg.envDir('a'),pid=process.pid;
 const command='/Applications/Visual Studio Code.app/Contents/MacOS/Code --user-data-dir '+path.join(dir,'vscode/user-data')+' /test-project';
 assert.equal(sessions.inspect('a',{...clean,processes:[{pid,command}]}).sessions[0].kind,'vscode');
 assert.equal(sessions.ownEditor(process.execPath+' -e "'+command+'"','a'),false);
 const birth=require('../runtime/region.cjs').birth(pid);cfg.writeJSON(path.join(dir,'region/sessions',pid+'-'+ 'a'.repeat(24)+'.json'),{schema:1,pid,birth,role:'claude-child'});
 assert.equal(sessions.switchCheck('b',clean).allowed,false);assert.doesNotThrow(()=>process.kill(pid,0));
});
test('loaded legacy background and unconfirmed service observations are blockers even without a global lease',()=>{
 cfg.create('a',{expectedNode:'A',expectedCountry:'US'});profile('b');
 const loaded=sessions.switchCheck('b',{...clean,serviceInfo:()=>({loaded:true,pid:process.pid})});assert.equal(loaded.allowed,false);assert.equal(loaded.blockers[0].kind,'guard-service');
 const unknown=sessions.switchCheck('b',{...clean,serviceInfo:()=>{throw Error('permission');}});assert.equal(unknown.allowed,false);assert.equal(unknown.blockers[0].kind,'unknown');
});
test('different process birth formats never clear a live legacy lease',()=>{
 const a=profile('a');profile('b');const release=sessions.acquire(a,{},clean),file=path.join(temp,'environment-sessions','leases',leaseFiles()[0]);
 const r=JSON.parse(fs.readFileSync(file,'utf8'));const other=r.birth.startsWith('proc-start:')?'Mon Oct 26 12:00:00 2026':'proc-start:1234:0';
 assert.equal(sessions.switchCheck('b',{...clean,birth:()=>other,alive:()=>true}).allowed,false);
 assert.equal(fs.existsSync(file),true);release();
});
test('a crash leaving an empty mutation lock does not strand the next operation',()=>{
 const lock=path.join(temp,'environment-sessions','mutation.lock');fs.mkdirSync(lock,{recursive:true,mode:0o700});
 assert.equal(sessions.withLock(()=>42),42);assert.equal(fs.existsSync(lock),false);
});
test('archive and launch use the same lock and archived metadata refuses all actual entry points',async()=>{
 const env=require('../runtime/environments.cjs'),record=env.create({label:'测试环境'}),c=cfg.create(record.environment,{mode:'isolated',binary:process.execPath});
 env.archive(c.name,{inspect:()=>({busy:false,serviceLoaded:false}),withLock:sessions.withLock});
 assert.throws(()=>sessions.acquire(c,{},clean),/归档/);
 await assert.rejects(require('../runtime/launch.cjs').run(c,['--help']),/归档/);
 await assert.rejects(require('../runtime/vscode.cjs').open(c,'/usr/bin/true'),/归档/);
 await assert.rejects(require('../runtime/browser.cjs').blank({...c,mode:'guarded'}),/归档/);
});
test('CLI, editor, browser, service start and raw Guard serve all refuse a second environment before spawning it',async()=>{
 const a=profile('a'),b=profile('b'),release=sessions.acquire(a,{},clean);
 try{
  await assert.rejects(require('../runtime/launch.cjs').run(b,['--help']),/请先退出环境/);
  await assert.rejects(require('../runtime/vscode.cjs').open(b,'/usr/bin/true'),/请先退出环境/);
  await assert.rejects(require('../runtime/browser.cjs').blank({...b,mode:'guarded'}),/请先退出环境/);
  assert.throws(()=>require('../runtime/deploy.cjs').service(b,'start'),/请先退出环境/);
  const run=cp.spawnSync(process.execPath,[path.resolve(__dirname,'../bin/cac.cjs'),'guard','serve','--env','b'],{env:{...process.env,CAC_HOME:temp},encoding:'utf8',timeout:10000});assert.equal(run.status,1);assert.match(run.stderr,/请先退出环境/);assert.equal(fs.existsSync(path.join(cfg.envDir('b'),'guard-status.json')),false);
 }finally{release();}
});

test('browser records without lease schema distinguish live, reused and unknown native PID births',()=>{
 const c=profile('old'),target=profile('target');
 const file=path.join(cfg.envDir(c.name),'login-browser','process.json');
 cfg.writeJSON(file,{pid:process.pid,birth:'proc-start:100:123',executable:process.execPath});
 const bytes=fs.readFileSync(file);
 for(const [actual,blocked]of [['proc-start:100:123',true],['proc-start:200:456',false],[null,true],['legacy-time',true]]){
  const deps={...clean,birth:()=>actual,alive:()=>true};
  assert.equal(sessions.inspect(c.name,deps).busy,blocked);
  assert.equal(sessions.switchCheck(target.name,deps).allowed,!blocked);
 }
 assert.deepEqual(fs.readFileSync(file),bytes,'read-only discovery preserves stale record');
 cfg.writeJSON(file,{pid:process.pid,birth:'proc-start:malformed'});
 assert.equal(sessions.inspect(c.name,{...clean,birth:()=> 'proc-start:200:456',alive:()=>true}).busy,true);
});
test('a browser PID reused by a protected process cannot block the current environment on EPERM',()=>{
 const old=profile('old'),target=profile('target'),file=path.join(cfg.envDir(old.name),'login-browser/process.json');
 cfg.writeJSON(file,{pid:69794,birth:'proc-start:1793152915:182200',executable:'/fixture/firefox'});
 const bytes=fs.readFileSync(file),denied=()=>{throw Object.assign(Error('permission denied'),{code:'EPERM'});};
 const deps={...clean,birth:()=>'proc-start:1793932683:685578',alive:denied};
 assert.equal(sessions.inspect(old.name,deps).busy,false);
 assert.equal(sessions.switchCheck(target.name,deps).allowed,true);
 assert.deepEqual(fs.readFileSync(file),bytes,'observation never removes or rewrites old browser records');
 // An exact live identity still blocks; permissions alone cannot clear it.
 const live={...deps,birth:()=>'proc-start:1793152915:182200'};
 assert.equal(sessions.inspect(old.name,live).sessions[0].kind,'browser');
 assert.equal(sessions.switchCheck(target.name,live).allowed,false);
 for(const birth of [null,'legacy-incomparable','proc-start:malformed']){
  const unknown={...deps,birth:()=>birth},observed=sessions.inspect(old.name,unknown);
  assert.equal(observed.busy,true);
  assert.equal(observed.sessions[0].kind,'unknown');
  assert.equal(sessions.switchCheck(target.name,unknown).allowed,false);
 }
});
test('acquire removes only positively reused or dead browser records while holding the lock',()=>{
 const old=profile('old'),target=profile('target'),dir=path.join(cfg.envDir(old.name),'login-browser'),file=path.join(dir,'process.json');
 const recorded='proc-start:1793152915:182200',other='proc-start:1793932683:685578';
 const denied=()=>{throw Object.assign(Error('permission denied'),{code:'EPERM'});};
 const write=(birth='proc-start:1793152915:182200')=>cfg.writeJSON(file,{pid:69794,birth,executable:'/fixture/firefox'});
 assert.throws(()=>sessions.reapBrowserRecords(clean),/requires the environment lock/);
 // Reused by a protected process (EPERM): cleaned at the next locked acquire.
 write();sessions.acquire(target,{},{...clean,birth:()=>other,alive:denied})();
 assert.equal(fs.existsSync(file),false);
 // A launch in progress owns the record, even when it looks reused.
 write();fs.writeFileSync(path.join(dir,'launch.lock'),String(process.pid),{mode:0o600});
 sessions.acquire(target,{},{...clean,birth:()=>other,alive:denied})();
 assert.equal(fs.existsSync(file),true);fs.unlinkSync(path.join(dir,'launch.lock'));
 // Live identity and unknown identity keep the record and still block.
 assert.throws(()=>sessions.acquire(target,{},{...clean,birth:()=>recorded}),/请先退出环境/);
 assert.throws(()=>sessions.acquire(target,{},{...clean,birth:pid=>pid===69794?null:other,alive:denied}),/请先退出环境/);
 assert.equal(fs.existsSync(file),true);
 // A start instant that is not natively comparable is never cleaned.
 write('Wed Oct 28 10:00:00 2026');
 assert.throws(()=>sessions.acquire(target,{},{...clean,birth:()=>other,alive:()=>true}),/请先退出环境/);
 assert.equal(fs.existsSync(file),true);
 // Dead (no process at all) is also cleaned.
 write();sessions.acquire(target,{},{...clean,birth:pid=>pid===69794?null:other,alive:()=>false})();
 assert.equal(fs.existsSync(file),false);
});
test('a lease taken by a named local host is reported with that host in the switch blocker',()=>{
 const a=profile('a');profile('b');const deps={...clean,birth:()=>'proc-start:1:0'},previous=process.env.CAC_CLIENT;
 const take=client=>{if(client===undefined)delete process.env.CAC_CLIENT;else process.env.CAC_CLIENT=client;try{return sessions.acquire(a,{role:'cli'},deps);}finally{if(previous===undefined)delete process.env.CAC_CLIENT;else process.env.CAC_CLIENT=previous;}};
 const named=take('Cindy');
 try{const check=sessions.switchCheck('b',deps);assert.equal(check.allowed,false);assert.match(check.blockers[0].reason,/^Cindy 中仍有使用此环境的 Claude 任务/);}finally{named();}
 const invalid=take('bad\nname');
 try{assert.equal(sessions.switchCheck('b',deps).blockers[0].reason,'此环境仍有专用会话运行');}finally{invalid();}
});

test('independent environments run side by side; a shared environment still blocks and is blocked',()=>{
 const a=profile('a'),b=profile('b');profile('c');
 const both={...clean,independent:n=>n!=='c'},releaseA=sessions.acquire(a,{role:'cli'},both);
 try{
  assert.equal(sessions.switchCheck('b',both).allowed,true);
  const releaseB=sessions.acquire(b,{role:'guard'},both);
  try{const check=sessions.switchCheck('c',both);assert.equal(check.allowed,false);assert.deepEqual([...new Set(check.blockers.map(r=>r.environment))].sort(),['a','b']);}finally{releaseB();}
  assert.equal(sessions.switchCheck('b',clean).allowed,false);
 }finally{releaseA();}
 assert.equal(sessions.independent('a'),false);
});
