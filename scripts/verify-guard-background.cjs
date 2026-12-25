'use strict';
// Sustained production Guard + real loopback sockets/controller. Measurement
// failures are injected; this does not prove real ISP, browser or chat stability.
const net=require('node:net'),http=require('node:http'),assert=require('node:assert/strict');
const {startGuard,inspectConnection}=require('../runtime/guard.cjs'),{tunnel}=require('../runtime/net.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function listen(s){await new Promise(r=>s.listen(0,'127.0.0.1',r));return s.address().port;}
(async()=>{
 let g,client,echo,controller;const streams=new Set(),connections=new Map();let probes=0,refused=0,accepted=0,dials=0,heartbeats=0;
 try{
  echo=net.createServer(s=>{streams.add(s);s.on('close',()=>streams.delete(s));s.pipe(s);});const echoPort=await listen(echo);
  controller=http.createServer((_q,r)=>r.end(JSON.stringify({connections:[...connections.values()]})));const controllerPort=await listen(controller);
  const reserve=net.createServer(),port=await listen(reserve);await new Promise(r=>reserve.close(r));
  const c={name:'background-fixture',mode:'guarded',expectedNode:'Node',expectedCountry:'US',guardPort:port,upstream:'http://127.0.0.1:1',controller:{url:'http://127.0.0.1:'+controllerPort},intervalMs:500,ttlMs:15000,timeoutMs:500};
  g=await startGuard(c,{persist:false,snapshot:async()=>['Node'],probe:async()=>{probes++;if(probes%4===0)throw Object.assign(Error('injected measurement failure'),{code:probes%8===0?'CC_EXIT_PROBE_TIMEOUT':'CC_CONNECTION_UNOBSERVED'});return {country:'US'};},inspect:inspectConnection,tunnel:async()=>{
   const s=net.connect(echoPort,'127.0.0.1');await new Promise(r=>s.once('connect',r));dials++;const key=s.localPort;
   if(dials%7!==0)connections.set(key,{id:String(key),metadata:{sourcePort:key,sourceIP:'127.0.0.1',inboundName:'cac-'+c.name},chains:['Node']});
   s.on('close',()=>connections.delete(key));return s;
  }});
  client=await tunnel('http://127.0.0.1:'+port,'persistent.example',443,1000);client.resume();
  const started=Date.now(),durationMs=90000;
  while(Date.now()-started<durationMs){
   const reply=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Validated stream stalled')),2000);client.once('data',b=>{clearTimeout(timer);resolve(b.toString());});});
   client.write('heartbeat');assert.equal(await reply,'heartbeat');heartbeats++;
   await Promise.all(Array.from({length:4},async()=>{let s;try{s=await tunnel('http://127.0.0.1:'+port,'burst.example',443,1000);accepted++;}catch{refused++;}finally{s?.destroy();}}));
   assert.equal(g.state.state,'ready',g.state.reason);assert.ok(Date.now()<g.state.expiresAt);await wait(150);
  }
  assert.ok(probes>100&&accepted>100&&refused>10&&heartbeats>100);
  console.log(JSON.stringify({passed:true,durationMs:Date.now()-started,probes,accepted,refused,heartbeats,independentStreamSurvived:true,realLoopbackController:true,realLoopbackSockets:true,exitMeasurementsSynthetic:true,uiCalls:0,externalTraffic:false,actualBrowserTested:false,realChatTested:false}));
 }finally{client?.destroy();if(g)await g.close();for(const s of streams)s.destroy();controller?.closeAllConnections();if(controller)await new Promise(r=>controller.close(r));if(echo)await new Promise(r=>echo.close(r));}
})().catch(e=>{console.error(JSON.stringify({passed:false,error:e.message}));process.exitCode=1;});
