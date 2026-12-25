'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const cfg=require('../runtime/config.cjs'),engine=require('../runtime/private-engine.cjs');
function fixture(t){
 const home=fs.mkdtempSync('/private/tmp/cc-start-'),old=process.env.CAC_HOME;process.env.CAC_HOME=home;
 const c={name:'startup',controller:{socketPath:path.join(home,'envs/startup/private-engine/control.sock')}};
 const dir=engine.base(c);fs.mkdirSync(dir,{recursive:true,mode:0o700});
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});});
 const dead=cp.spawnSync(process.execPath,['-e',''],{stdio:'ignore'}).pid;assert.throws(()=>process.kill(dead,0),{code:'ESRCH'});
 const record={pid:dead,owner:dead,profileHash:'a'.repeat(64),configHash:'b'.repeat(64)};
 const write=(name,value)=>cfg.atomic(path.join(dir,name),typeof value==='string'?value:JSON.stringify(value));
 const seed=()=>{write('engine.lock',String(dead));write('process.json',record);};
 return {c,dir,home,dead,record,write,seed};
}
test('startup reclaims a complete pre-reboot record and actual dead Unix socket, preserving configuration and credentials',async t=>{
 const f=fixture(t);f.seed();for(const n of ['node.yaml','config.yaml','access.json','dev-access.json'])f.write(n,'preserve-'+n);
 // A killed helper leaves an actual filesystem socket, like a machine reboot.
 const child=cp.fork(path.join(__dirname,'fixtures/engine-stale-socket.cjs'),[f.c.controller.socketPath],{stdio:['ignore','ignore','ignore','ipc']});
 t.after(()=>child.kill());await new Promise((r,j)=>{child.once('message',r);child.once('error',j);});child.kill('SIGKILL');await new Promise(r=>child.once('exit',r));
 const lease=engine.startupLock(f.c);assert.equal(lease.recovered,true);assert.equal(fs.existsSync(f.c.controller.socketPath),false);assert.equal(fs.existsSync(path.join(f.dir,'process.json')),false);
 for(const n of ['node.yaml','config.yaml','access.json','dev-access.json'])assert.equal(fs.readFileSync(path.join(f.dir,n),'utf8'),'preserve-'+n);
 assert.equal(fs.readFileSync(path.join(f.dir,'engine.lock'),'utf8'),String(process.pid));lease.release();assert.equal(fs.existsSync(path.join(f.dir,'engine.lock')),false);
});
test('a missing lock with complete dead process evidence also recovers after interrupted cleanup',t=>{const f=fixture(t);f.write('process.json',f.record);const lease=engine.startupLock(f.c);assert.equal(lease.recovered,true);lease.release();});
test('live manager, reused PID and orphaned live engine are all refused without changing records or sending a signal',t=>{
 const f=fixture(t);
 for(const record of [{...f.record,owner:process.pid},{...f.record,pid:process.pid}]){
  f.write('engine.lock',String(record.owner));f.write('process.json',record);
  assert.throws(()=>engine.startupLock(f.c),{code:'CC_ENGINE_STARTUP_RECORD'});assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir,'process.json'))),record);assert.doesNotThrow(()=>process.kill(process.pid,0));
 }
});
test('partial, mismatched, malformed, unsafe PID and foreign socket records preserve the entire incident',t=>{
 const f=fixture(t);
 for(const mode of ['empty','mismatch','bad-json','null-json','bad-pid','file-socket','symlink','hardlink','permissions']){
  for(const n of ['engine.lock','process.json','control.sock','alias'])fs.rmSync(path.join(f.dir,n),{force:true});f.seed();
  if(mode==='empty')f.write('engine.lock','');
  if(mode==='mismatch')f.write('engine.lock',String(f.dead+1));
  if(mode==='bad-json')f.write('process.json','{');
  if(mode==='null-json')f.write('process.json','null');
  if(mode==='bad-pid')f.write('process.json',{...f.record,pid:-1});
  if(mode==='file-socket')f.write('control.sock','foreign');
  if(mode==='symlink'){fs.unlinkSync(path.join(f.dir,'process.json'));fs.symlinkSync('/nonexistent',path.join(f.dir,'process.json'));}
  if(mode==='hardlink')fs.linkSync(path.join(f.dir,'process.json'),path.join(f.dir,'alias'));
  if(mode==='permissions')fs.chmodSync(path.join(f.dir,'process.json'),0o644);
  assert.throws(()=>engine.startupLock(f.c),{code:'CC_ENGINE_STARTUP_RECORD'},mode);assert.equal(fs.existsSync(path.join(f.dir,'engine.lock')),true,mode);
 }
});
test('a lock-only crash and socket without process evidence remain explicit recovery cases',t=>{
 const f=fixture(t);f.write('engine.lock',String(f.dead));assert.throws(()=>engine.startupLock(f.c),/记录不完整/);assert.equal(fs.existsSync(path.join(f.dir,'engine.lock')),true);
});
test('cleanup cannot unlink a replacement startup lock',t=>{
 const f=fixture(t),lease=engine.startupLock(f.c),file=path.join(f.dir,'engine.lock');fs.renameSync(file,file+'.original');f.write('engine.lock','123');assert.throws(()=>lease.release(),/已被替换/);assert.equal(fs.readFileSync(file,'utf8'),'123');
});
test('two independent startup contenders recover once and only one holds the engine slot',async t=>{
 const f=fixture(t);f.seed();const children=[];t.after(()=>children.forEach(c=>c.kill()));
 const run=()=>new Promise((resolve,reject)=>{const c=cp.fork(path.join(__dirname,'fixtures/engine-startup-contender.cjs'),[],{env:{...process.env,CAC_HOME:f.home},stdio:['ignore','ignore','ignore','ipc']});children.push(c);c.once('message',m=>resolve({child:c,...m}));c.once('error',reject);});
 const results=await Promise.all([run(),run()]);assert.equal(results.filter(x=>x.acquired).length,1);assert.equal(results.filter(x=>x.recovered).length,1);const winner=results.find(x=>x.acquired);winner.child.send('release');await new Promise(r=>winner.child.once('exit',r));assert.equal(fs.existsSync(path.join(f.dir,'engine.lock')),false);
});
test('interrupted stale cleanup retains the process evidence and the next startup finishes it',t=>{
 const f=fixture(t);f.seed();const remove=fs.unlinkSync;
 fs.unlinkSync=function(file,...args){const result=remove.call(fs,file,...args);if(file===path.join(f.dir,'engine.lock'))throw Error('injected interruption');return result;};
 try{assert.throws(()=>engine.startupLock(f.c),/injected interruption/);}finally{fs.unlinkSync=remove;}
 assert.equal(fs.existsSync(path.join(f.dir,'process.json')),true);assert.equal(fs.existsSync(path.join(f.dir,'engine.lock')),false);
 const lease=engine.startupLock(f.c);assert.equal(lease.recovered,true);lease.release();
});
