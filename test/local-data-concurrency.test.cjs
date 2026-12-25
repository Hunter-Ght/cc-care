'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const cfg=require('../runtime/config.cjs'),access=require('../runtime/data-access.cjs'),desktop=require('../runtime/desktop.cjs');
const modules=Object.fromEntries(['config','data-access','launch','browser','browser-check','vscode'].map(n=>[n,require.resolve('../runtime/'+n+'.cjs')]));
function fixture(t){
 const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cac-data-concurrency-'))),old=process.env.CAC_HOME,children=[];
 const quote=v=>"'"+String(v).replaceAll("'","'\\''")+"'";fs.writeFileSync(path.join(temp,'fixture-browser'),'#!/bin/sh\nexec '+quote(process.execPath)+" -e 'setTimeout(()=>{},2000)' -- \"$@\"\n",{mode:0o700});
 process.env.CAC_HOME=path.join(temp,'cac');const c=cfg.create('test',{mode:'isolated'}),root=cfg.envDir(c.name);
 t.after(async()=>{for(const p of children)if(p.exitCode===null&&p.signalCode===null){p.kill('SIGTERM');await exited(p);}if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(temp,{recursive:true,force:true});});
 function child(mode){
  const code=`const fs=require('node:fs');const m=${JSON.stringify(modules)};const cfg=require(m.config),access=require(m['data-access']),c=cfg.load('test');
  const report=(value,exitCode)=>exitCode===undefined?process.send(value):process.send(value,()=>process.exit(exitCode));
  (async()=>{const mode=process.env.CAC_TEST_LEASE_MODE;
   if(mode==='cli'){
    const running=require(m.launch).run({...c,binary:process.execPath},['-e',"require('node:fs').writeFileSync(process.env.CAC_TEST_CHILD_READY,'ready');setInterval(()=>{},1000)"]);
    const wait=setInterval(()=>{if(fs.existsSync(process.env.CAC_TEST_CHILD_READY)){clearInterval(wait);report({ready:true});}},5);
    const result=await running;report({done:true,result},0);
   }else if(mode==='browser'){
    require(m.vscode).ready=async()=>{};
    // This subprocess test exercises data leases with a stand-in executable.
    require(m['browser-check']).begin=async()=>({url:'http://127.0.0.1:9/check/fixture',result:Promise.resolve({}),close(){}});
    const result=await require(m.browser).blank({...c,mode:'guarded',browser:{engine:'firefox',binary:${JSON.stringify(path.join(temp,'fixture-browser'))}}});
    process.kill(result.pid,'SIGTERM');
    report({ready:true,result},0);
   }else if(mode==='benign'){
    const documentationExample='/synthetic/path/claude --offline-example';
    report({ready:true});process.on('message',()=>process.exit(0));
   }else{
    const release=access.acquire(c,{shared:mode==='shared'});report({ready:true});
    process.on('message',()=>{release();process.exit(0);});
   }
  })().catch(e=>report({error:e.message},1));`;
  const p=spawn(process.execPath,['-e',code],{env:{...process.env,CAC_TEST_LEASE_MODE:mode,CAC_TEST_CHILD_READY:path.join(temp,'cli-ready')},stdio:['ignore','ignore','pipe','ipc']});children.push(p);return p;
 }
 return {c,root,temp,child};
}
function message(p){return new Promise((resolve,reject)=>{const onMessage=m=>{cleanup();resolve(m);},onExit=(code,signal)=>{cleanup();reject(Error('Fixture exited before message: '+code+' / '+signal));},timer=setTimeout(()=>{cleanup();reject(Error('Fixture readiness timed out'));},8000);function cleanup(){clearTimeout(timer);p.off('message',onMessage);p.off('exit',onExit);}p.once('message',onMessage);p.once('exit',onExit);});}
function exited(p){if(p.exitCode!==null||p.signalCode!==null)return Promise.resolve();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Fixture failed to exit')),8000);p.once('exit',()=>{clearTimeout(timer);resolve();});});}
function ready(p){return message(p).then(m=>{assert.equal(m.ready,true,m.error);return m;});}
test('a real CLI child stays protected while another process opens the login-browser fixture',async t=>{
 const {c,root,child}=fixture(t),cli=child('cli');await ready(cli);
 assert.equal(fs.readdirSync(path.join(root,'data-access.readers')).length,1);
 const browser=child('browser'),opened=await ready(browser);assert.equal(opened.result.launched,true);await exited(browser);
 assert.throws(()=>access.acquire(c),/Close Claude|local data/);
 cli.kill('SIGTERM');await exited(cli);const release=access.acquire(c);release();
});
test('an exclusive writer prevents shared processes and actual CLI and browser launchers',async t=>{
 const {c,child}=fixture(t),writer=child('writer');await ready(writer);
 const shared=child('shared'),blocked=await message(shared);assert.match(blocked.error,/operation|Close Claude/);await exited(shared);
 const cli=child('cli'),cliBlocked=await message(cli);assert.match(cliBlocked.error,/operation|Close Claude/);await exited(cli);
 const browser=child('browser'),browserBlocked=await message(browser);assert.match(browserBlocked.error,/operation|Close Claude/);await exited(browser);
 writer.send('release');await exited(writer);const release=access.acquire(c,{shared:true});release();
});
test('two live shared readers coexist and a killed reader leaves no permanent writer blockage',async t=>{
 const {c,root,child}=fixture(t),a=child('shared'),b=child('shared');await Promise.all([ready(a),ready(b)]);
 assert.equal(fs.readdirSync(path.join(root,'data-access.readers')).length,2);assert.throws(()=>access.acquire(c),/Close Claude/);
 a.kill('SIGKILL');await exited(a);assert.throws(()=>access.acquire(c),/Close Claude/);
 b.kill('SIGKILL');await exited(b);const release=access.acquire(c);assert.equal(fs.readdirSync(path.join(root,'data-access.readers')).length,0);release();
});
test('a killed exclusive writer can be reclaimed without retaining a permanent live lock',async t=>{
 const {c,child}=fixture(t),writer=child('writer');await ready(writer);writer.kill('SIGKILL');await exited(writer);
 const release=access.acquire(c);assert.throws(()=>access.acquire(c,{shared:true}),/operation|Close Claude/);release();
 const reader=access.acquire(c,{shared:true});reader();
});
test('competing writer processes admit exactly one owner while it remains alive',async t=>{
 const {c,child}=fixture(t),writers=Array.from({length:8},()=>child('writer')),results=await Promise.all(writers.map(message));
 assert.equal(results.filter(r=>r.ready===true).length,1,JSON.stringify(results));
 assert.equal(results.filter(r=>typeof r.error==='string').length,7);assert.throws(()=>access.acquire(c,{shared:true}),/operation|Close Claude/);
 for(let i=0;i<writers.length;i++){if(results[i].ready)writers[i].send('release');await exited(writers[i]);}
 const release=access.acquire(c);release();
});
test('a pending recovery marker rejects shared launches and ordinary writers in other processes',async t=>{
 const {c,child}=fixture(t);cfg.writeJSON(access.pending(c),{fixture:true});
 for(const mode of ['shared','writer','cli','browser']){const p=child(mode),blocked=await message(p);assert.match(blocked.error,/interrupted|recover/);await exited(p);}
 assert.throws(()=>access.acquire(c),/interrupted/);const release=access.acquire(c,{recovery:true});release();
});
test('an unrelated Node process mentioning a Claude example in its source does not block local data',async t=>{
 const {c,child}=fixture(t),benign=child('benign');await ready(benign);
 const preview=await desktop.main('data-plan',c.name,JSON.stringify({kind:'backup'}));assert.equal(preview.kind,'backup');
 benign.send('release');await exited(benign);
});
test('desktop data APIs preview, back up, clear and restore only the selected temporary profile',async t=>{
 const {c,root}=fixture(t),other=cfg.create('other',{mode:'isolated'}),cache=path.join(c.configDir,'cache','entry'),secret='temporary-private-fixture';
 fs.mkdirSync(path.dirname(cache),{recursive:true,mode:0o700});fs.writeFileSync(cache,secret,{mode:0o600});
 const otherSettings=path.join(other.configDir,'settings.json'),untouched=fs.readFileSync(otherSettings);
 const inventory=await desktop.main('data-inventory',c.name);assert.equal(inventory.environment,c.name);assert.equal(inventory.keychainIncluded,false);assert(!JSON.stringify(inventory).includes(secret));
 const preview=await desktop.main('data-plan',c.name,JSON.stringify({kind:'cache'}));assert.equal(preview.kind,'cache');assert.equal(preview.requiresClosedApps,true);assert.equal(fs.readFileSync(cache,'utf8'),secret);
 await assert.rejects(desktop.main('data-apply',other.name,preview.id));
 const result=await desktop.main('data-apply',c.name,preview.id);assert.equal(result.state,'completed');assert.equal(result.identityChanged,false);assert(!fs.existsSync(cache));assert(fs.existsSync(path.join(root,'uuid')));
 const restore=await desktop.main('data-plan',c.name,JSON.stringify({kind:'restore',backup:result.backupID}));await desktop.main('data-apply',c.name,restore.id);
 assert.equal(fs.readFileSync(cache,'utf8'),secret);assert.deepEqual(fs.readFileSync(otherSettings),untouched);
 const final=await desktop.main('data-inventory',c.name);assert.equal(final.backups.length,2);assert.equal(final.interrupted,false);assert(!JSON.stringify(final).includes(secret));
});
test('reclaims PID-reused and stale 0-byte reader leases without weakening live reader blocking',t=>{
 const {c,root}=fixture(t),readers=path.join(root,'data-access.readers');
 assert.equal(access.parseBirthMs('proc-start:1797752798:500000'),1797752798500);
 assert.equal(access.parseBirthMs('Sun Dec 20 07:46:38 2026'),Date.parse('Sun Dec 20 07:46:38 2026 UTC'));
 fs.mkdirSync(readers,{recursive:true,mode:0o700});
 const oldDate=new Date('2020-01-01T00:00:00Z');
 const put=(name,body,mtime)=>{const f=path.join(readers,name);fs.writeFileSync(f,body,{mode:0o600});if(mtime)fs.utimesSync(f,mtime,mtime);return f;};
 // 1. Legacy PID-reused file (written long before current process started)
 put(process.pid+'-aaaaaaaaaaaaaaaaaaaaaaaa',String(process.pid),oldDate);
 // 2. New-format PID-reused file (stored birth mismatches current process)
 put(process.pid+'-bbbbbbbbbbbbbbbbbbbbbbbb',process.pid+'\nproc-start:1700000000:0');
 // 3. Dead PID 0-byte stale file and PID-reused 0-byte stale file
 put('2147483646-cccccccccccccccccccccccc','',oldDate);
 put(process.pid+'-dddddddddddddddddddddddd','',oldDate);
 // 4. Dead PID staging residue
 put('.stage-2147483645-eeeeeeeeeeeeeeeeeeeeeeee',String(2147483645),oldDate);
 const release=access.acquire(c);
 assert.deepEqual(fs.readdirSync(readers),[]);
 release();

 // Fail-closed: a live legacy reader created AFTER process start still blocks.
 const liveLegacy=put(process.pid+'-111111111111111111111111',String(process.pid));
 assert.throws(()=>access.acquire(c),/Close Claude/);
 fs.unlinkSync(liveLegacy);

 // Fail-closed: a brand-new 0-byte reader file (< 5s old) is still rejected as unverifiable.
 const freshEmpty=put('2147483646-222222222222222222222222','');
 assert.throws(()=>access.acquire(c),/Unverifiable local data reader/);
 fs.unlinkSync(freshEmpty);

 // Fail-closed: a genuine live shared reader blocks until released.
 const sharedRelease=access.acquire(c,{shared:true});
 assert.throws(()=>access.acquire(c),/Close Claude/);
 sharedRelease();
 access.acquire(c)();
});
