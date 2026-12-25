'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),net=require('node:net'),crypto=require('node:crypto');
const {startGuard}=require('../runtime/guard.cjs'),{tunnel}=require('../runtime/net.cjs');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
async function port(){const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const p=server.address().port;await new Promise(r=>server.close(r));return p;}
async function setup(t,probe){
 const peers=new Set(),echo=net.createServer(s=>{peers.add(s);s.on('close',()=>peers.delete(s));s.pipe(s);});await new Promise(r=>echo.listen(0,'127.0.0.1',r));
 let binding=hash('physical-a'),offline=false,dials=0;
 const c={schema:1,name:'fixture',mode:'guarded',expectedNode:'Fixed Node',expectedCountry:'US',guardPort:await port(),upstream:'http://127.0.0.1:12345',intervalMs:30000,ttlMs:60000,timeoutMs:500,engine:{interfaceName:'en0'}};
 const guard=await startGuard(c,{persist:false,snapshot:async()=>['Fixed Node'],probe,inspect:async()=>{},networkBinding:()=>{if(offline)throw Error('private-route-details');return {signature:binding,interfaceName:'en0',scopedRouteChecked:true};},tunnel:async()=>{dials++;const s=net.connect(echo.address().port,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;}});
 t.after(async()=>{await guard.close();for(const s of peers)s.destroy();await new Promise(r=>echo.close(r));});
 return {guard,c,setBinding:value=>{binding=hash(value);},offline:value=>{offline=value;},dials:()=>dials};
}
const waitClosed=socket=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Protected tunnel was not closed promptly')),1000);socket.once('close',()=>{clearTimeout(timer);resolve();});});
test('physical network change closes active tunnels before fresh exit validation and does not dial while checking',async t=>{
 let calls=0,continueProbe;const f=await setup(t,async()=>{calls++;if(calls===2)await new Promise(r=>{continueProbe=r;});return {country:'US',ip:'203.0.113.1'};});
 const client=await tunnel('http://127.0.0.1:'+f.c.guardPort,'example.com',443,500);client.resume();t.after(()=>client.destroy());
 const closed=waitClosed(client);f.setBinding('physical-b');const checking=f.guard.check();await closed;
 assert.equal(f.guard.state.state,'blocked');assert.equal(f.guard.state.expiresAt,0);assert.equal(f.guard.state.networkObservation.kind,'network-changed');
 const before=f.dials();await assert.rejects(tunnel('http://127.0.0.1:'+f.c.guardPort,'example.com',443,500));assert.equal(f.dials(),before);
 continueProbe();await checking;assert.equal(f.guard.state.state,'ready');assert.equal(f.guard.state.networkObservation.kind,'ready');
});
test('an in-flight probe cannot restore readiness after a newer observed network generation',async t=>{
 let calls=0,continueProbe;const f=await setup(t,async()=>{calls++;if(calls===2)await new Promise(r=>{continueProbe=r;});return {country:'US',ip:'203.0.113.1'};});
 const old=f.guard.check();while(!continueProbe)await new Promise(r=>setTimeout(r,1));
 f.setBinding('different-gateway');const observed=f.guard.check();assert.equal(f.guard.state.state,'blocked');continueProbe();await old;await observed;
 assert.equal(f.guard.state.state,'blocked');assert.equal(f.guard.state.expiresAt,0);await f.guard.check();assert.equal(f.guard.state.state,'ready');assert.equal(calls,3);
});
test('a failed probe from the previous network cannot overwrite the new recovery state',async t=>{
 let calls=0,failProbe;
 const f=await setup(t,async()=>{
  if(++calls===2)await new Promise((_resolve,reject)=>{failProbe=reject;});
  return {country:'US',ip:'203.0.113.1'};
 });
 const old=f.guard.check();
 while(!failProbe)await new Promise(r=>setTimeout(r,1));
 f.offline(true);
 await f.guard.check();
 failProbe(Error('old network probe failed'));
 await old;
 assert.equal(f.guard.state.recovery.phase,'waiting-network');
 assert.equal(f.guard.state.recovery.attempt,0);
 assert.equal(f.guard.state.expiresAt,0);
 assert.doesNotMatch(f.guard.state.reason,/old network probe failed/);
});
test('unavailable original interface stops admission; same configured interface recovers only after a fresh probe',async t=>{
 let probes=0;const f=await setup(t,async()=>{probes++;return {country:'US',ip:'203.0.113.1'};});
 f.offline(true);await f.guard.check();assert.equal(f.guard.state.state,'blocked');assert.equal(f.guard.state.networkObservation.kind,'interface-unavailable');assert.equal(probes,1);
 await assert.rejects(tunnel('http://127.0.0.1:'+f.c.guardPort,'example.com',443,500));assert.equal(f.dials(),0);
 f.offline(false);await f.guard.check();assert.equal(f.guard.state.state,'ready');assert.equal(probes,2);assert.equal(f.c.engine.interfaceName,'en0');assert.equal(f.c.expectedNode,'Fixed Node');
});
test('a Guard started with no network rechecks as soon as its original interface comes back',async t=>{
 let online=false,probes=0;
 const c={name:'offline-start',mode:'guarded',expectedCountry:'US',expectedNode:'Fixed',guardPort:await port(),upstream:'http://127.0.0.1:1',intervalMs:30000,ttlMs:60000,timeoutMs:500,engine:{interfaceName:'en0'}};
 const g=await startGuard(c,{persist:false,
  networkBinding:()=>{if(!online)throw Error('offline');return {signature:hash('original'),interfaceName:'en0',scopedRouteChecked:true};},
  snapshot:async()=>['Fixed'],probe:async()=>{probes++;return {country:'US',ip:'203.0.113.1'};}
 });
 t.after(()=>g.close());
 assert.equal(g.state.recovery.phase,'waiting-network');
 online=true;
 const deadline=Date.now()+4000;
 while(g.state.state!=='ready'&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
 assert.equal(g.state.state,'ready');
 assert.equal(probes,1);
});
test('CONNECT admission independently detects changed routing before the next periodic check',async t=>{
 const f=await setup(t,async()=>({country:'US',ip:'203.0.113.1'}));
 const client=await tunnel('http://127.0.0.1:'+f.c.guardPort,'example.com',443,500);client.resume();t.after(()=>client.destroy());
 const closed=waitClosed(client),before=f.dials();f.setBinding('new-tun-scoped-route');
 await assert.rejects(tunnel('http://127.0.0.1:'+f.c.guardPort,'example.com',443,500));await closed;
 assert.equal(f.dials(),before);assert.equal(f.guard.state.state,'blocked');assert.equal(f.guard.state.networkObservation.kind,'network-changed');
});
test('failed exit validation cannot leave the network observation presenting a verified fixed exit',async t=>{
 let failure=null;
 const f=await setup(t,async()=>{if(failure==='timeout')throw Error('Fixture probe timed out');return {country:failure==='country'?'DE':'US',ip:'203.0.113.1'};});
 for(const value of ['country','timeout']){
  assert.equal(f.guard.state.networkObservation.kind,'ready');failure=value;await f.guard.check();
  assert.equal(f.guard.state.state,'blocked');assert.equal(f.guard.state.networkObservation.kind,'checking');assert.doesNotMatch(f.guard.state.networkObservation.reason,/已重新验证/);
  failure=null;await f.guard.check();assert.equal(f.guard.state.state,'ready');
 }
});
