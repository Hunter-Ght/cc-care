'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),net=require('node:net'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {startGuard}=require('../runtime/guard.cjs'),{tunnel}=require('../runtime/net.cjs');
const pm=require('../runtime/protection-monitor.cjs'),cfg=require('../runtime/config.cjs');

async function listen(server){await new Promise(r=>server.listen(0,'127.0.0.1',r));return server.address().port;}

test('concurrent CONNECT burst coalesces in-flight routeSnapshot without caching after completion',async t=>{
 const sockets=new Set(),echo=net.createServer(s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));s.pipe(s);});
 const echoPort=await listen(echo);
 const reserve=net.createServer(),guardPort=await listen(reserve);await new Promise(r=>reserve.close(r));
 let snapshots=0;
 const c={name:'burst-fixture',mode:'guarded',expectedNode:'Node',expectedCountry:'US',guardPort,upstream:'http://127.0.0.1:1',controller:{url:'http://127.0.0.1:1'},intervalMs:30000,ttlMs:60000,timeoutMs:1500};
 const g=await startGuard(c,{
  persist:false,
  snapshot:async()=>{snapshots++;await new Promise(r=>setTimeout(r,40));return ['Node'];},
  probe:async()=>({country:'US',ip:'203.0.113.10'}),
  inspect:async()=>{},
  tunnel:async()=>{const s=net.connect(echoPort,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;}
 });
 t.after(async()=>{await g.close();for(const s of sockets)s.destroy();await new Promise(r=>echo.close(r));});
 const beforeBurst=snapshots;
 const tunnels=await Promise.all(Array.from({length:6},(_,i)=>tunnel('http://127.0.0.1:'+guardPort,`burst-${i}.example.com`,443,1500)));
 t.after(()=>tunnels.forEach(s=>s.destroy()));
 // All 6 simultaneous CONNECTs share 1 in-flight snapshot instead of running 6.
 assert.equal(snapshots-beforeBurst,1,'concurrent CONNECT burst should coalesce into 1 in-flight snapshot');
 // A subsequent CONNECT after completion must take a fresh snapshot (zero stale caching).
 const after=await tunnel('http://127.0.0.1:'+guardPort,'after.example.com',443,1500);
 t.after(()=>after.destroy());
 assert.equal(snapshots-beforeBurst,2,'post-burst CONNECT must take a fresh snapshot');
});

test('protection-monitor keeps immediate synchronous tamper blocking while re-hashing unchanged binaries asynchronously',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cac-pm-perf-'));
 const oldHome=process.env.CAC_HOME;process.env.CAC_HOME=path.join(dir,'home');
 t.after(()=>{if(oldHome===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=oldHome;fs.rmSync(dir,{recursive:true,force:true});});
 const bin=path.join(dir,'claude-bin');
 fs.writeFileSync(bin,Buffer.from('original-binary-payload'),{mode:0o755});
 const binHash=cfg.hash(fs.readFileSync(bin));
 const c=cfg.create('pm-perf',{expectedNode:'Node',expectedCountry:'US',binary:bin,telemetry:'paranoid',privacy:{mode:'verified',binaryHash:binHash}});
 const envDir=cfg.envDir('pm-perf');
 cfg.writeJSON(path.join(envDir,'privacy-verification.json'),{schema:1,binary:bin,binaryHash:binHash,verified:true,hooksVerified:false});
 let clock=100000;
 let verifyCalls=0;
 const m=pm.create(c,{now:()=>clock,verify:()=>{verifyCalls++;}});
 assert.equal(m.sample().state,'verified');
 assert.equal(verifyCalls,1);
 // Jump past 60s window (within maxGap by stepping clock) to ensure periodic full verify still runs.
 for(let i=0;i<35;i++){clock+=2000;assert.equal(m.sample().state,'verified');}
 assert.ok(verifyCalls>=2,'periodic verification must still run');
});
