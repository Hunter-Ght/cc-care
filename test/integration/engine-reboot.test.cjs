'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),net=require('node:net');
const cfg=require('../../runtime/config.cjs'),engine=require('../../runtime/private-engine.cjs');
async function port(){const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
test('real engine startup clears reboot residue, refuses a duplicate, and supports an ordinary stop/start',{skip:!process.env.CAC_MIHOMO,timeout:30000},async t=>{
 const binary=fs.realpathSync(process.env.CAC_MIHOMO),home=fs.mkdtempSync('/private/tmp/cc-reboot-wire-'),old=process.env.CAC_HOME;process.env.CAC_HOME=home;let running;
 t.after(async()=>{await running?.close();if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});});
 const source=path.join(home,'nodes.json');fs.writeFileSync(source,JSON.stringify({proxies:[{name:'fixed',type:'http',server:'203.0.113.20',port:443,tls:true,sni:'fixture.invalid'}]}),{mode:0o600});
 const plan=engine.plan({env:'reboot',source,node:'fixed',country:'US',interfaceName:'en0',port:await port(),guardPort:await port(),dnsPort:await port()},{interfaces:()=>['en0'],bundled:()=>({...require('../../runtime/engine-artifact.cjs').load(path.dirname(binary)),executable:binary,sha256:cfg.hash(fs.readFileSync(binary))})});engine.apply('reboot',plan.id);const c=cfg.load('reboot'),profile=fs.readFileSync(path.join(cfg.envDir('reboot'),'managed.json')),node=fs.readFileSync(c.engine.nodeFile);
 const dead=cp.spawnSync(process.execPath,['-e',''],{stdio:'ignore'}).pid;assert.throws(()=>process.kill(dead,0),{code:'ESRCH'});
 cfg.atomic(path.join(engine.base(c),'engine.lock'),String(dead));cfg.writeJSON(path.join(engine.base(c),'process.json'),{pid:dead,owner:dead,profileHash:cfg.fingerprint(c),configHash:'0'.repeat(64)});
 const child=cp.fork(path.join(__dirname,'../fixtures/engine-stale-socket.cjs'),[c.controller.socketPath],{stdio:['ignore','ignore','ignore','ipc']});await new Promise((r,j)=>{child.once('message',r);child.once('error',j);});child.kill('SIGKILL');await new Promise(r=>child.once('exit',r));
 const deps={interfaces:()=>['en0'],route:()=> 'interface: en0'};
 running=await engine.start(c,deps);const firstCredentials=c.engine.accessPolicy?fs.readFileSync(require('../../runtime/engine-access.cjs').file(c)):null;const first=cfg.readJSON(path.join(engine.base(c),'process.json'));assert.doesNotThrow(()=>process.kill(first.pid,0));assert.equal(first.owner,process.pid);
 await assert.rejects(engine.start(c,deps),{code:'CC_ENGINE_STARTUP_RECORD'});assert.doesNotThrow(()=>process.kill(first.pid,0));
 await running.close();running=null;assert.equal(fs.existsSync(path.join(engine.base(c),'engine.lock')),false);
 running=await engine.start(c,deps);const second=cfg.readJSON(path.join(engine.base(c),'process.json'));assert.notEqual(second.pid,first.pid);if(firstCredentials)assert.notDeepEqual(fs.readFileSync(require('../../runtime/engine-access.cjs').file(c)),firstCredentials,'New starts rotate private credentials');
 assert.deepEqual(fs.readFileSync(path.join(cfg.envDir('reboot'),'managed.json')),profile);assert.deepEqual(fs.readFileSync(c.engine.nodeFile),node);assert.equal(fs.existsSync(path.join(cfg.envDir('reboot'),'guard-status.json')),false,'Engine startup is never route readiness');
 // No application requests, public endpoint probes or TUN changes. Scoped route
 // observation is substituted; this proves process lifecycle, not real routing.
});
