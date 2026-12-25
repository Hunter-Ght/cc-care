'use strict';
// Real Guard HTTP CONNECT, default controller snapshots/chain inspection and
// real local socket tunnelling. Only the external exit/GeoIP responses are
// synthetic; no destination DNS lookup or external network is used.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),http=require('node:http');
const cfg=require('../runtime/config.cjs'),region=require('../runtime/region.cjs'),guard=require('../runtime/guard.cjs'),{tunnel}=require('../runtime/net.cjs');
async function listen(server){await new Promise((r,j)=>{server.once('error',j);server.listen(0,'127.0.0.1',r);});return server.address().port;}
async function freePort(){const s=net.createServer();const port=await listen(s);await new Promise(r=>s.close(r));return port;}
function closed(socket){return new Promise((resolve,reject)=>{if(socket.destroyed)return resolve();const timer=setTimeout(()=>reject(Error('Guard failed to close an old stream')),1500);socket.once('close',()=>{clearTimeout(timer);resolve();});});}
async function echo(socket,text){const got=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Local echo timed out')),1000);socket.once('data',data=>{clearTimeout(timer);resolve(data.toString());});});socket.resume();socket.write(text);assert.equal(await got,text);}
test('real Guard permits only GeoIP bootstrap until evidence matches, blocks an active old IP and requires new evidence before reopening business traffic',async()=>{
 const previous=process.env.CAC_HOME,temp=fs.mkdtempSync(path.join(os.tmpdir(),'cac-region-guard-'));process.env.CAC_HOME=temp;
 const sockets=new Set(),connections=new Map(),destinations=[];let g,client,release,c,exitIP='203.0.113.21',exitCountry='US',chainValid=true,tun=true;
 function track(server){server.on('connection',s=>{sockets.add(s);s.on('error',()=>{});s.once('close',()=>sockets.delete(s));});return server;}
 const upstream=track(http.createServer((_req,res)=>{res.writeHead(405);res.end();}));
 upstream.on('connect',(req,socket,head)=>{
  destinations.push(req.url);const key=socket.remotePort;
  connections.set(key,{id:String(key),metadata:{sourcePort:key,sourceIP:'127.0.0.1',inboundName:'cac-'+c.name},chains:chainValid?['Fixture Node']:['Wrong Node']});
  socket.once('close',()=>connections.delete(key));socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)socket.write(head);socket.pipe(socket);
 });
 const controller=track(http.createServer((req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.url==='/configs')res.end(JSON.stringify({mode:'rule',tun:{enable:tun}}));
  else if(req.url==='/proxies')res.end(JSON.stringify({proxies:{'Fixture Node':{type:'Http'}}}));
  else if(req.url==='/connections')res.end(JSON.stringify({connections:[...connections.values()]}));
  else {res.writeHead(404);res.end('{}');}
 }));
 try{
  const upstreamPort=await listen(upstream),controllerPort=await listen(controller);
  c=cfg.create('region-guard',{expectedNode:'Fixture Node',expectedCountry:'US',guardPort:await freePort(),upstream:'http://127.0.0.1:'+upstreamPort,controller:{url:'http://127.0.0.1:'+controllerPort},requireTun:true,intervalMs:60000,ttlMs:120000,timeoutMs:1000,region:{mode:'exit-ip',language:'en-US'}});
  // The synthetic exit probe still uses the real CONNECT socket and invokes
  // the real Guard inspector against the local controller's source-port data.
  g=await guard.startGuard(c,{probe:async(profile,inspect)=>{const s=await tunnel(profile.upstream,'trace.example.invalid',443,profile.timeoutMs);try{await inspect(s);return {country:exitCountry,ip:exitIP};}finally{s.destroy();}}});
  assert.equal((await guard.status(c)).state,'ready');assert.equal(cfg.readJSON(path.join(cfg.envDir(c.name),'guard-status.json')).ip,exitIP);
  const connect=host=>tunnel('http://127.0.0.1:'+c.guardPort,host,443,1000),businessDials=()=>destinations.filter(x=>x==='project.example.invalid:443').length;
  for(const host of ['project.example.invalid','ipwho.is.evil.invalid','ipapi.co.evil.invalid'])await assert.rejects(connect(host),/rejected/);
  assert.equal(businessDials(),0);assert.equal(g.state.state,'ready');
  for(const host of region.HOSTS){const s=await connect(host);await echo(s,'bootstrap-'+host);s.destroy();}
  const lookup=zone=>region.ensure(c,{request:async host=>{
   assert.ok(region.HOSTS.includes(host));const s=await connect(host);try{await echo(s,'lookup-'+host);}finally{s.destroy();}
   return {success:true,ip:exitIP,country_code:exitCountry,timezone:host==='ipwho.is'?{id:zone}:zone};
  }});
  const first=await lookup('America/Los_Angeles');assert.equal(first.timezone,'America/Los_Angeles');assert.equal(region.current(c).ip,exitIP);
  client=await connect('project.example.invalid');await echo(client,'business-on-first-IP');assert.equal(businessDials(),1);
  release=region.acquire(c,first,{role:'guard-integration'});assert.equal(region.active(c).length,1);
  const oldClosed=closed(client);exitIP='203.0.113.22';await g.check();await oldClosed;
  assert.equal(g.state.state,'blocked');assert.match(g.state.reason,/active region/);assert.equal((await guard.status(c)).state,'blocked');
  await assert.rejects(connect('project.example.invalid'),/rejected/);await assert.rejects(connect(region.HOSTS[0]),/rejected/);assert.equal(businessDials(),1);
  release();release=null;await g.check();assert.equal(g.state.state,'ready');assert.equal(g.state.ip,exitIP);
  assert.throws(()=>region.current(c),/stale/);await assert.rejects(connect('project.example.invalid'),/rejected/);assert.equal(businessDials(),1);
  const second=await lookup('America/New_York');assert.equal(second.ip,exitIP);assert.equal(second.timezone,'America/New_York');
  client=await connect('project.example.invalid');await echo(client,'business-on-second-IP');assert.equal(businessDials(),2);client.destroy();
  // Expired region evidence also closes an already-open stream; keep only the
  // two provider bootstrap destinations available to refresh that evidence.
  client=await connect('project.example.invalid');await echo(client,'before-region-expiry');
  const expiredClosed=closed(client),record=cfg.readJSON(region.file(c));record.createdAt=Date.now()-region.TTL-1;record.expiresAt=record.createdAt+region.TTL;cfg.writeJSON(region.file(c),record);
  await g.check();await expiredClosed;assert.equal(g.state.state,'ready');await assert.rejects(connect('project.example.invalid'),/rejected/);
  for(const host of region.HOSTS){const s=await connect(host);await echo(s,'refresh-after-expiry');s.destroy();}
  await lookup('America/New_York');
  // Do not bypass the original checks while exercising the new region gate.
  chainValid=false;await assert.rejects(connect('project.example.invalid'),/rejected/);assert.equal(g.state.state,'blocked');
  chainValid=true;await g.check();assert.equal(g.state.state,'ready');tun=false;await g.check();assert.equal(g.state.state,'blocked');assert.match(g.state.reason,/TUN/);
 }finally{
  release?.();client?.destroy();if(g)await g.close();for(const socket of sockets)socket.destroy();if(controller.listening)await new Promise(r=>controller.close(r));if(upstream.listening)await new Promise(r=>upstream.close(r));if(previous===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=previous;fs.rmSync(temp,{recursive:true,force:true});
 }
});
