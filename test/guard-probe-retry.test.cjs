'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),net=require('node:net');
const {startGuard}=require('../runtime/guard.cjs'),{tunnel}=require('../runtime/net.cjs');
async function listen(s){await new Promise(r=>s.listen(0,'127.0.0.1',r));return s.address().port;}
async function fixture(t,initialError){
 const streams=new Set(),echo=net.createServer(s=>{streams.add(s);s.on('close',()=>streams.delete(s));s.pipe(s);}),echoPort=await listen(echo);
 const reserve=net.createServer(),port=await listen(reserve);await new Promise(r=>reserve.close(r));
 let stamp=Date.now(),failure=initialError,country='US',valid=true;
 const c={name:'retry-fixture',mode:'guarded',expectedNode:'Node',expectedCountry:'US',guardPort:port,upstream:'http://127.0.0.1:1',intervalMs:30000,ttlMs:60000,timeoutMs:150};
 const g=await startGuard(c,{persist:false,now:()=>stamp,snapshot:async()=>{if(!valid)throw Object.assign(Error('route changed'),{code:'CC_CONNECTION_UNOBSERVED'});return ['Node'];},probe:async()=>{if(failure)throw Object.assign(Error('fixture measurement failure'),{code:failure});return {country};},inspect:async()=>{},tunnel:async()=>{const s=net.connect(echoPort,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;}});
 t.after(async()=>{await g.close();for(const s of streams)s.destroy();await new Promise(r=>echo.close(r));});
 return {g,c,fail:code=>{failure=code;},advance:ms=>{stamp+=ms;},wrong:()=>{country='DE';},routeFail:()=>{valid=false;}};
}
test('transient periodic measurement failures preserve only the original fresh permit and a live tunnel; actual mismatch still closes it',async t=>{
 const f=await fixture(t),g=f.g,first=await tunnel('http://127.0.0.1:'+f.c.guardPort,'first.example',443,1000);first.resume();t.after(()=>first.destroy());
 const expiry=g.state.expiresAt,checked=g.state.checkedAt;
 for(const code of ['CC_CONNECTION_CLOSED','CC_CONNECTION_UNOBSERVED','CC_EXIT_PROBE_TIMEOUT']){
  f.fail(code);await g.check();assert.equal(g.state.state,'ready');assert.equal(g.state.expiresAt,expiry);assert.equal(g.state.checkedAt,checked);assert.equal(g.state.lastValidationFailure.retainedFreshPermit,true);assert.equal(g.state.recovery.phase,'retrying');
  const response=new Promise(r=>first.once('data',r));first.write('existing validated stream');assert.equal((await response).toString(),'existing validated stream');
 }
 f.fail('CC_ROUTE_CHAIN_MISMATCH');const closed=new Promise(r=>first.once('close',r));await g.check();await closed;assert.equal(g.state.state,'blocked');assert.equal(g.state.expiresAt,0);
});
test('transient probes never grant initial readiness, renew expiry or tolerate failure outside the probe phase',async t=>{
 const start=await fixture(t,'CC_EXIT_PROBE_TIMEOUT');assert.equal(start.g.state.state,'blocked');assert.equal(start.g.state.expiresAt,0);
 const expired=await fixture(t);expired.fail('CC_EXIT_PROBE_TIMEOUT');expired.advance(60001);await expired.g.check();assert.equal(expired.g.state.state,'blocked');assert.equal(expired.g.state.expiresAt,0);
 const route=await fixture(t);route.routeFail();await route.g.check();assert.equal(route.g.state.state,'blocked');assert.equal(route.g.state.lastValidationFailure.retainedFreshPermit,false);
 const country=await fixture(t);country.wrong();await country.g.check();assert.equal(country.g.state.state,'blocked');assert.equal(country.g.state.recovery.reasonCode,'wrong-country');
});
test('a fresh automatic retry restores readiness without any UI or status request and only after successful exit validation',async t=>{
 const f=await fixture(t);f.fail('CC_EXIT_PROBE_TIMEOUT');await f.g.check();const expiry=f.g.state.expiresAt;f.advance(1000);f.fail(null);
 const deadline=Date.now()+2500;while(f.g.state.recovery.phase!=='ready'&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
 assert.equal(f.g.state.recovery.phase,'ready');assert.equal(f.g.state.expiresAt,expiry+1000);
});

test('a hung exit check cannot occupy the background checker forever',async t=>{
 const streams=new Set(),echo=net.createServer(s=>{streams.add(s);s.on('close',()=>streams.delete(s));s.pipe(s);}),echoPort=await listen(echo);
 const reserve=net.createServer(),port=await listen(reserve);await new Promise(r=>reserve.close(r));
 let calls=0;
 const c={name:'watchdog-fixture',mode:'guarded',expectedNode:'Node',expectedCountry:'US',guardPort:port,upstream:'http://127.0.0.1:1',intervalMs:250,ttlMs:2000,timeoutMs:250};
 const g=await startGuard(c,{persist:false,snapshot:async()=>['Node'],probe:async()=>{calls++;if(calls===2)return new Promise(()=>{});return {country:'US'};},inspect:async()=>{},tunnel:async()=>{const s=net.connect(echoPort,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;}});
 t.after(async()=>{await g.close();for(const s of streams)s.destroy();await new Promise(r=>echo.close(r));});
 await g.check();
 // The hung periodic check ends at the outer budget. It keeps only the original,
 // still-fresh permit (0.28.1) and records the timeout; it never renews it.
 assert.equal(g.state.lastValidationFailure.reasonCode,'probe-timeout');
 const deadline=Date.now()+3500;
 while(calls<3&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
 assert.ok(calls>=3,'the checker must keep running after a hung probe');
 while(g.state.state!=='ready'&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));
 assert.equal(g.state.state,'ready');
 // Only CC Care's own request may ask for a check; a page-style POST is refused.
 const refused=await new Promise((resolve,reject)=>{const r=require('node:http').request({hostname:'127.0.0.1',port,path:'/_cac/check',method:'POST'},res=>{res.resume();resolve(res.statusCode);});r.on('error',reject);r.end();});
 assert.equal(refused,403);
 assert.equal((await require('../runtime/guard.cjs').requestCheck(c)).accepted,true);
});
