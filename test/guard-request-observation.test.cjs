'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),net=require('node:net');
const {startGuard,inspectConnection}=require('../runtime/guard.cjs'),{tunnel}=require('../runtime/net.cjs');
async function listen(server){await new Promise(r=>server.listen(0,'127.0.0.1',r));return server.address().port;}
test('a missing per-request connection observation refuses its payload, preserves independent tunnels and never renews route TTL; a proven wrong chain still closes all',async t=>{
 const sockets=new Set(),echo=net.createServer(s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));s.pipe(s);}),echoPort=await listen(echo);
 let mode='valid',sourcePort=0;
 const controller=http.createServer((_q,r)=>{r.end(JSON.stringify({connections:mode==='missing'?[]:[{id:'owned',metadata:{sourcePort,sourceIP:'127.0.0.1',inboundName:'cac-fixture'},chains:[mode==='wrong'?'Wrong':'Node']}]}));});
 const controllerPort=await listen(controller),reserve=net.createServer(),guardPort=await listen(reserve);await new Promise(r=>reserve.close(r));
 const c={name:'fixture',mode:'guarded',expectedNode:'Node',expectedCountry:'US',guardPort,upstream:'http://127.0.0.1:1',controller:{url:'http://127.0.0.1:'+controllerPort},intervalMs:30000,ttlMs:60000,timeoutMs:180};
 const g=await startGuard(c,{persist:false,snapshot:async()=>['Node'],probe:async()=>({country:'US'}),inspect:async(profile,socket,route)=>{sourcePort=socket.localPort;return inspectConnection(profile,socket,route);},tunnel:async()=>{const s=net.connect(echoPort,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;}});
 t.after(async()=>{await g.close();for(const s of sockets)s.destroy();controller.closeAllConnections();await new Promise(r=>controller.close(r));await new Promise(r=>echo.close(r));});
 const first=await tunnel('http://127.0.0.1:'+guardPort,'first.example',443,1000);first.resume();t.after(()=>first.destroy());
 const expiry=g.state.expiresAt;mode='missing';await assert.rejects(tunnel('http://127.0.0.1:'+guardPort,'second.example',443,1000));
 assert.equal(g.state.state,'ready');assert.equal(g.state.expiresAt,expiry);assert.equal(g.state.lastConnectionFailure.scope,'single-request');assert.equal(g.state.lastConnectionFailure.reasonCode,'connection-unobserved');
 const echoed=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Existing tunnel lost')),1000);first.once('data',b=>{clearTimeout(timer);resolve(b.toString());});});first.write('independent-stream');assert.equal(await echoed,'independent-stream');
 mode='wrong';const closed=new Promise(r=>first.once('close',r));await assert.rejects(tunnel('http://127.0.0.1:'+guardPort,'third.example',443,1000));await closed;
 assert.equal(g.state.state,'blocked');assert.equal(g.state.lastConnectionFailure.reasonCode,'chain-mismatch');assert.equal(g.state.lastConnectionFailure.scope,'protected-route');
});
