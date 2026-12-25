'use strict';
const {assertRouteLost}=require('./route-loss.cjs');
// All wire traffic stays on loopback. Production node policy/config generation
// are checked first; only the fixture's interface/provider path are substituted.
// This is not a physical-interface, actual TUN or real-provider acceptance test.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),https=require('node:https'),net=require('node:net'),tls=require('node:tls'),dgram=require('node:dgram'),crypto=require('node:crypto'),cp=require('node:child_process'),assert=require('node:assert/strict');
const runtime=process.env.CAC_TEST_RUNTIME||path.resolve(__dirname,'../../runtime');
const cfg=require(runtime+'/config.cjs'),engine=require(runtime+'/private-engine.cjs'),guard=require(runtime+'/guard.cjs'),{tunnel,controller}=require(runtime+'/net.cjs');
const [root,protocol,obfs]=process.argv.slice(2),binary=process.env.CAC_MIHOMO,cert=fs.readFileSync(root+'/cert.pem'),key=fs.readFileSync(root+'/key.pem'),pin=crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('hex');
const password='fixture-password',uuid='63c4d21a-cd40-4706-ab98-3f9bc08b835a';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function tcpPort(){const s=net.createServer();await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
async function udpPort(){const s=dgram.createSocket('udp4');await new Promise(resolve=>s.bind(0,'127.0.0.1',resolve));const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
async function stop(child){if(!child||child.exitCode!==null||child.signalCode!==null)return;child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null&&child.signalCode===null;i++)await pause(30);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await new Promise(resolve=>child.once('exit',resolve));}}
function core(file,dir){try{cp.execFileSync(binary,['-t','-d',dir,'-f',file],{stdio:'pipe',timeout:8000,env:{PATH:'/usr/bin:/bin',HOME:dir}});}catch(e){throw Error('Fixture configuration rejected: '+e.stdout?.toString()+' '+e.stderr?.toString());}const child=cp.spawn(binary,['-d',dir,'-f',file],{env:{PATH:'/usr/bin:/bin',HOME:dir},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',b=>logs=(logs+b).slice(-65536));child.stderr.on('data',b=>logs=(logs+b).slice(-65536));child.on('error',()=>{});return {child,logs:()=>logs};}
async function phase(mode){
 const dir=path.join(root,mode);fs.mkdirSync(dir,{mode:0o700});process.env.CAC_HOME=path.join(dir,'state');
 const sockets=new Set();function track(s){sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>{});}
 let peer,client,g,stream,relay,datagrams=0,targetRequests=0;
 const target=https.createServer({key,cert},(req,res)=>{targetRequests++;if(req.url==='/stream'){res.writeHead(200);res.write('fixture-stream');}else res.end('ip=203.0.113.9\nloc=US\n');});target.on('connection',track);
 const destination=http.createServer();destination.on('connection',track);
 try{
  await new Promise(resolve=>target.listen(0,'127.0.0.1',resolve));
  destination.on('connect',(_req,socket,head)=>{const remote=net.connect(target.address().port,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)remote.write(head);socket.pipe(remote);remote.pipe(socket);});track(remote);socket.on('close',()=>remote.destroy());remote.on('close',()=>socket.destroy());});
  await new Promise(resolve=>destination.listen(0,'127.0.0.1',resolve));
  const peerPort=await udpPort();relay=dgram.createSocket('udp4');let remoteClient;
  relay.on('error',()=>{});relay.on('message',(data,from)=>{try{if(from.port===peerPort){if(remoteClient)relay.send(data,remoteClient.port,'127.0.0.1');}else{datagrams++;remoteClient=from;relay.send(data,peerPort,'127.0.0.1');}}catch{}});await new Promise(resolve=>relay.bind(0,'127.0.0.1',resolve));
  const listener={name:'fixture-quic',type:protocol,listen:'127.0.0.1',port:peerPort,users:protocol==='tuic'?{[uuid]:password}:{fixture:password},certificate:path.join(root,'cert.pem'),'private-key':path.join(root,'key.pem'),...(obfs==='salamander'?{obfs:'salamander','obfs-password':'fixture-obfs'}:{})};
  const serverConfig={mode:'rule',ipv6:false,'allow-lan':false,'log-level':'info',tun:{enable:false},dns:{enable:false},proxies:[{name:'fixture-target',type:'http',server:'127.0.0.1',port:destination.address().port}],listeners:[listener],rules:['MATCH,fixture-target']};
  const peerData=path.join(dir,'peer-data');fs.mkdirSync(peerData);fs.writeFileSync(path.join(peerData,'cert.pem'),cert,{mode:0o600});fs.writeFileSync(path.join(peerData,'key.pem'),key,{mode:0o600});listener.certificate=path.join(peerData,'cert.pem');listener['private-key']=path.join(peerData,'key.pem');
  const serverFile=path.join(peerData,'server.json');fs.writeFileSync(serverFile,JSON.stringify(serverConfig));peer=core(serverFile,peerData);
  let peerReady=false;for(let i=0;i<160;i++){if(peer.logs().includes('proxy listening at:')){peerReady=true;break;}if(peer.child.exitCode!==null)break;await pause(30);}if(!peerReady)throw Error('Fixture UDP server did not start: '+peer.logs());
  const value={name:'Fixture QUIC',type:protocol,server:'203.0.113.24',port:relay.address().port,password:mode==='bad-password'?'incorrect':password,sni:'quic.test',...(mode==='untrusted-certificate'?{}:{fingerprint:mode==='bad-pin'?'ab'.repeat(32):pin}),...(protocol==='tuic'?{uuid,'reduce-rtt':false,'fast-open':false,'request-timeout':1200}:{'handshake-timeout':1,...(obfs==='salamander'?{obfs:'salamander','obfs-password':'fixture-obfs'}:{})})};
  engine.node(value);const source=path.join(dir,'source.json');fs.writeFileSync(source,JSON.stringify({proxies:[value]}),{mode:0o600});const upstream=await tcpPort(),guardPort=await tcpPort(),dnsPort=await udpPort();
  const p=engine.plan({env:'q',source,node:value.name,country:'US',interfaceName:'en0',port:upstream,guardPort,dnsPort},{interfaces:()=>['en0'],bundled:()=>({executable:binary,sha256:cfg.hash(fs.readFileSync(binary))})});engine.apply('q',p.id);const c=cfg.load('q'),generated=engine.configuration(c);
  assert.equal(generated.tun.enable,false);assert.equal(generated.listeners[0].udp,false);assert.equal(generated.ipv6,false);assert.deepEqual(generated.dns.fallback,[]);
  const clientData=path.join(dir,'client-data');fs.mkdirSync(clientData);const provider=path.join(clientData,'loopback-provider.json');fs.writeFileSync(provider,JSON.stringify({proxies:[{...value,server:'127.0.0.1'}]}),{mode:0o600});generated['interface-name']='lo0';generated['proxy-providers']['cccare-private'].path=provider;generated['external-controller-unix']=path.join(clientData,'control.sock');
  const clientFile=path.join(clientData,'client.json');fs.writeFileSync(clientFile,JSON.stringify(generated));client=core(clientFile,clientData);
  const gc={...c,controller:{socketPath:generated['external-controller-unix']}};delete gc.engine;delete gc.region;gc.probeUrl='https://trace.test/cdn-cgi/trace';gc.intervalMs=600;gc.ttlMs=1500;gc.timeoutMs=2200;
  let found=false;for(let i=0;i<100;i++){try{await guard.routeSnapshot(gc);found=true;break;}catch{await pause(30);}}if(!found)throw Error('Fixture controller did not start: '+client.logs());
  g=await guard.startGuard(gc,{persist:false});
  // A controller may be available before its first dial completes under load.
  // Wait for the same fixed route, never substitute a probe or weaken gates.
  for(let i=0;i<3&&(mode==='valid'?g.state.state!=='ready':datagrams===0);i++){await pause(100);await g.check();}
  if(mode!=='valid'){
   assert.equal(g.state.state,'blocked','Unverified UDP peer must never become ready');assert.equal(targetRequests,0,'TLS/auth rejection must precede application forwarding');await assert.rejects(tunnel('http://127.0.0.1:'+guardPort,'trace.test',443,500));assert.ok(datagrams>0,mode+' never contacted its UDP fixture: '+g.state.reason+' '+client.logs());return;
  }
  if(g.state.state!=='ready'){const info=await controller(gc,'/connections');throw Error('QUIC fixture not ready: '+g.state.reason+'; datagrams='+datagrams+'; connections='+JSON.stringify(info.connections?.map(x=>({chains:x.chains,metadata:x.metadata})))+'; client='+client.logs()+'; peer='+peer.logs());}assert.ok(datagrams>0);assert.ok(targetRequests>0);
  const socket=await tunnel('http://127.0.0.1:'+guardPort,'trace.test',443,2500);stream=tls.connect({socket,servername:'trace.test',ca:cert});stream.on('error',()=>{});await new Promise((resolve,reject)=>{stream.once('secureConnect',resolve);stream.once('error',reject);});stream.write('GET /stream HTTP/1.1\r\nHost: trace.test\r\n\r\n');await new Promise(resolve=>stream.once('data',resolve));
  await stop(peer.child);await assertRouteLost(g,'http://127.0.0.1:'+guardPort,tunnel);for(let i=0;i<100&&!stream.destroyed;i++)await pause(20);assert.equal(stream.destroyed,true);
 }finally{stream?.destroy();await g?.close();await stop(client?.child);await stop(peer?.child);if(relay)await new Promise(resolve=>relay.close(resolve));for(const socket of sockets)socket.destroy();await Promise.all([new Promise(resolve=>target.close(resolve)),new Promise(resolve=>destination.close(resolve))]);}
}
(async()=>{for(const mode of ['valid','bad-pin','untrusted-certificate','bad-password'])await phase(mode);console.log(JSON.stringify({protocol,obfs,actualUDPDatagrams:true,actualHTTPSOverQUIC:true,actualChainVerified:true,blockedAfterUDPServerDeath:true,badCertificatePinRefused:true,untrustedCertificateRefused:true,badPasswordRefused:true,applicationUDPEnabled:false,physicalInterfaceAcceptance:false,systemTUNTested:false,systemNetworkModified:false,publicEndpointRequested:false,realAccountsUsed:false}));})().catch(e=>{console.error(e.stack);process.exitCode=1;});
