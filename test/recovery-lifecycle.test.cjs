'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),net=require('node:net'),crypto=require('node:crypto');
const {startGuard}=require('../runtime/guard.cjs'),{tunnel}=require('../runtime/net.cjs');
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){const end=Date.now()+4500;while(!fn()){if(Date.now()>end)throw Error('Automatic recovery did not complete');await delay(30);}}
async function fixture(t){
 const sockets=new Set(),echo=net.createServer(s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));s.pipe(s);});await new Promise(r=>echo.listen(0,'127.0.0.1',r));
 const reserve=net.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));
 let offline=false,signature=hash('network-a'),country='US',probeError=false,dials=0,probes=0;
 const c={schema:1,name:'fixture',mode:'guarded',expectedNode:'Fixed Node',expectedCountry:'US',guardPort:port,upstream:'http://127.0.0.1:12345',intervalMs:30000,ttlMs:60000,timeoutMs:500,engine:{interfaceName:'en0'}};
 const g=await startGuard(c,{persist:false,snapshot:async()=>['Fixed Node'],inspect:async()=>{},networkBinding:()=>{if(offline)throw Error('private-error');return {signature,interfaceName:'en0',scopedRouteChecked:true};},probe:async()=>{probes++;if(probeError)throw Error('Fixture endpoint temporarily unavailable');return {country,ip:'203.0.113.1'};},tunnel:async()=>{dials++;const s=net.connect(echo.address().port,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;}});
 t.after(async()=>{await g.close();for(const s of sockets)s.destroy();await new Promise(r=>echo.close(r));});
 return {g,c,offline:x=>{offline=x;},change:()=>{signature=hash('network-b');},country:x=>{country=x;},probeError:x=>{probeError=x;},dials:()=>dials,probes:()=>probes};
}
test('offline recovery runs without a UI status request, closes old sockets and only admits after a fresh fixed-route probe',async t=>{
 const f=await fixture(t),s=await tunnel('http://127.0.0.1:'+f.c.guardPort,'example.com',443,500);s.resume();t.after(()=>s.destroy());
 let closed=false;s.once('close',()=>{closed=true;});f.offline(true);
 await until(()=>closed);assert.equal(f.g.state.state,'blocked');assert.equal(f.g.state.recovery.phase,'waiting-network');
 const before=f.dials();await assert.rejects(tunnel('http://127.0.0.1:'+f.c.guardPort,'example.com',443,500));assert.equal(f.dials(),before);
 f.offline(false);f.change();await until(()=>f.g.state.state==='ready');
 assert.ok(f.probes()>=2);assert.equal(f.g.state.recovery.phase,'ready');assert.equal(f.c.expectedNode,'Fixed Node');assert.equal(f.c.engine.interfaceName,'en0');
 const h=f.g.state.recovery.history;assert.ok(h.some(x=>x.phase==='waiting-network'));assert.ok(h.some(x=>x.phase==='rechecking'));
 assert.equal(h.at(-1).reasonCode,'verified-fixed-route');assert.doesNotMatch(JSON.stringify(h),/203\.0\.113|private-error|https/);
});
test('wrong country stays refused, transient endpoint failures retry, and recovery history is bounded',async t=>{
 const f=await fixture(t);
 f.country('DE');await f.g.check();assert.equal(f.g.state.state,'blocked');assert.equal(f.g.state.recovery.reasonCode,'wrong-country');assert.equal(f.g.state.recovery.phase,'blocked');
 await assert.rejects(tunnel('http://127.0.0.1:'+f.c.guardPort,'example.com',443,500));assert.equal(f.dials(),0);
 f.country('US');f.probeError(true);await f.g.check();assert.equal(f.g.state.state,'blocked');assert.equal(f.g.state.recovery.phase,'retrying');
 f.probeError(false);await f.g.check();assert.equal(f.g.state.state,'ready');
 for(let i=0;i<15;i++){f.country(i%2?'US':'DE');await f.g.check();}
 assert.ok(f.g.state.recovery.history.length<=12);
});
