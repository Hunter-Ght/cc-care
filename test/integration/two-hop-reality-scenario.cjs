'use strict';
const {assertRouteLost}=require('./route-loss.cjs');
// All wire traffic stays on loopback. Real bundled Mihomo for the client, the transit server and the final
// VLESS Reality Vision server: the shape of an airport SS/AnyTLS transit in front of a self-hosted Reality VPS.
// The transit forwards through a local CONNECT relay that maps the fixed final IPv4 to loopback; the client
// interface, transit address, provider path and controller socket are substituted. Not a physical-interface,
// actual TUN, real airport/VPS or OAuth acceptance test.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),https=require('node:https'),net=require('node:net'),tls=require('node:tls'),dgram=require('node:dgram'),crypto=require('node:crypto'),cp=require('node:child_process'),assert=require('node:assert/strict');
const runtime=process.env.CAC_TEST_RUNTIME||path.resolve(__dirname,'../../runtime');
const cfg=require(runtime+'/config.cjs'),engine=require(runtime+'/private-engine.cjs'),guard=require(runtime+'/guard.cjs'),route=require(runtime+'/private-route.cjs'),{tunnel,controller}=require(runtime+'/net.cjs');
const [root,transitProtocol,finalVariant]=process.argv.slice(2),mlkem=finalVariant==='mlkem',binary=process.env.CAC_MIHOMO,cert=fs.readFileSync(root+'/cert.pem'),key=fs.readFileSync(root+'/key.pem'),pin=crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('hex');
const password='fixture-password',uuid='63c4d21a-cd40-4706-ab98-3f9bc08b835a',shortId='0123456789abcdef',FINAL_IP='203.0.113.24';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function tcpPort(){const s=net.createServer();await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
async function udpPort(){const s=dgram.createSocket('udp4');await new Promise(resolve=>s.bind(0,'127.0.0.1',resolve));const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
async function stop(child){if(!child||child.exitCode!==null||child.signalCode!==null)return;child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null&&child.signalCode===null;i++)await pause(30);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await new Promise(resolve=>child.once('exit',resolve));}}
function core(file,dir){try{cp.execFileSync(binary,['-t','-d',dir,'-f',file],{stdio:'pipe',timeout:8000,env:{PATH:'/usr/bin:/bin',HOME:dir}});}catch(e){throw Error('Fixture configuration rejected: '+e.stdout?.toString()+' '+e.stderr?.toString());}const child=cp.spawn(binary,['-d',dir,'-f',file],{env:{PATH:'/usr/bin:/bin',HOME:dir},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',b=>logs=(logs+b).slice(-65536));child.stderr.on('data',b=>logs=(logs+b).slice(-65536));child.on('error',()=>{});return {child,logs:()=>logs};}
async function ready(peer,label){for(let i=0;i<160;i++){if(peer.logs().includes('proxy listening at:'))return;if(peer.child.exitCode!==null)break;await pause(30);}throw Error(label+' did not start: '+peer.logs());}
function keys(){const out=cp.execFileSync(binary,['generate','reality-keypair'],{encoding:'utf8',timeout:8000,env:{PATH:'/usr/bin:/bin'}});return {privateKey:out.match(/PrivateKey:\s*(\S+)/)[1],publicKey:out.match(/PublicKey:\s*(\S+)/)[1]};}
async function phase(mode,pair){
 const dir=path.join(root,mode);fs.mkdirSync(dir,{mode:0o700});process.env.CAC_HOME=path.join(dir,'state');
 const sockets=new Set();function track(s){sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>{});}
 let peer,transitPeer,client,g,stream,targetRequests=0,relayRequests=0;
 const target=https.createServer({key,cert},(req,res)=>{targetRequests++;if(req.url==='/stream'){res.writeHead(200);res.write('fixture-stream');}else res.end('ip=203.0.113.9\nloc=US\n');});target.on('connection',track);
 const handshake=https.createServer({key,cert,minVersion:'TLSv1.3'},(_req,res)=>res.end('decoy'));handshake.on('connection',track);
 const destination=http.createServer();destination.on('connection',track);
 const relay=http.createServer();relay.on('connection',track);
 const servers=[target,handshake,destination,relay];
 try{
  for(const s of servers)await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  destination.on('connect',(_req,socket,head)=>{const remote=net.connect(target.address().port,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)remote.write(head);socket.pipe(remote);remote.pipe(socket);});track(remote);socket.on('close',()=>remote.destroy());remote.on('close',()=>socket.destroy());});
  // Final Reality Vision server.
  const peerPort=await tcpPort(),peerData=path.join(dir,'peer-data');fs.mkdirSync(peerData);
  const finalServer={mode:'rule',ipv6:false,'allow-lan':false,'log-level':'info',tun:{enable:false},dns:{enable:false},proxies:[{name:'fixture-target',type:'http',server:'127.0.0.1',port:destination.address().port}],listeners:[{name:'fixture-reality',type:'vless',listen:'127.0.0.1',port:peerPort,users:[{username:'fixture',uuid,flow:'xtls-rprx-vision'}],'reality-config':{dest:'127.0.0.1:'+handshake.address().port,'private-key':pair.privateKey,'short-id':[shortId],'server-names':['trace.test']}}],rules:['MATCH,fixture-target']};
  fs.writeFileSync(path.join(peerData,'server.json'),JSON.stringify(finalServer));peer=core(path.join(peerData,'server.json'),peerData);await ready(peer,'Reality server');
  // The transit dials the fixed final IPv4; the relay maps it to the loopback Reality server.
  relay.on('connect',(req,socket,head)=>{relayRequests++;assert.equal(req.url,FINAL_IP+':'+peerPort);const remote=net.connect(peerPort,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)remote.write(head);socket.pipe(remote);remote.pipe(socket);});track(remote);socket.on('close',()=>remote.destroy());remote.on('close',()=>socket.destroy());});
  const transitPort=await tcpPort(),transitData=path.join(dir,'transit-data');fs.mkdirSync(transitData);fs.writeFileSync(path.join(transitData,'cert.pem'),cert,{mode:0o600});fs.writeFileSync(path.join(transitData,'key.pem'),key,{mode:0o600});
  const listener=transitProtocol==='anytls'?{name:'fixture-transit',type:'anytls',listen:'127.0.0.1',port:transitPort,users:{fixture:password},certificate:path.join(transitData,'cert.pem'),'private-key':path.join(transitData,'key.pem')}:{name:'fixture-transit',type:'shadowsocks',listen:'127.0.0.1',port:transitPort,cipher:'aes-128-gcm',password};
  const transitServer={mode:'rule',ipv6:false,'log-level':'info',tun:{enable:false},dns:{enable:false},proxies:[{name:'loopback-forward',type:'http',server:'127.0.0.1',port:relay.address().port}],listeners:[listener],rules:['MATCH,loopback-forward']};
  fs.writeFileSync(path.join(transitData,'server.json'),JSON.stringify(transitServer));transitPeer=core(path.join(transitData,'server.json'),transitData);await ready(transitPeer,'Transit server');
  const transitPassword=mode==='bad-transit-password'?'incorrect':password;
  const transitNode=transitProtocol==='anytls'?{name:'Fixture transit',type:'anytls',server:'203.0.113.25',port:transitPort,password:transitPassword,sni:'quic.test',fingerprint:pin}:{name:'Fixture transit',type:'ss',server:'203.0.113.25',port:transitPort,cipher:'aes-128-gcm',password:transitPassword};
  const value={name:'Fixture Reality VPS',type:'vless',server:FINAL_IP,port:peerPort,uuid:mode==='bad-final-uuid'?'11111111-1111-4111-8111-111111111111':uuid,flow:'xtls-rprx-vision',tls:true,servername:'trace.test','client-fingerprint':'chrome',network:'tcp','reality-opts':{'public-key':pair.publicKey,'short-id':shortId}};
  assert.deepEqual(engine.node(transitNode),transitNode);assert.deepEqual(engine.node(value),value);
  const transitFile=path.join(dir,'transit.json');fs.writeFileSync(transitFile,JSON.stringify({proxies:[transitNode]}),{mode:0o600});
  const transit={name:transitNode.name,source:transitFile,hash:cfg.hash(fs.readFileSync(transitFile)),label:'fixture',client:'file',mlkem:false};
  const source=path.join(dir,'source.json');fs.writeFileSync(source,JSON.stringify({proxies:[value]}),{mode:0o600});const upstream=await tcpPort(),guardPort=await tcpPort(),dnsPort=await udpPort();
  const p=engine.plan({env:'q',source,transit,node:value.name,country:'US',interfaceName:'en0',port:upstream,guardPort,dnsPort,mlkem},{interfaces:()=>['en0'],bundled:()=>({executable:binary,sha256:cfg.hash(fs.readFileSync(binary))})});engine.apply('q',p.id);const c=cfg.load('q'),generated=engine.configuration(c),saved=engine.assertSource(c);
  assert.equal(saved['reality-opts']['support-x25519mlkem768']===true,mlkem);assert.deepEqual(generated['proxy-providers']['cccare-private'].override,{'dialer-proxy':transitNode.name});
  assert.equal(generated.tun.enable,false);assert.equal(generated.listeners[0].udp,false);assert.equal(generated.ipv6,false);assert.deepEqual(generated.dns.fallback,[]);
  const clientData=path.join(dir,'client-data');fs.mkdirSync(clientData);const provider=path.join(clientData,'loopback-provider.json');fs.writeFileSync(provider,JSON.stringify({proxies:[saved]}),{mode:0o600});generated['interface-name']='lo0';generated.proxies[0].server='127.0.0.1';generated['proxy-providers']['cccare-private'].path=provider;generated['external-controller-unix']=c.controller.socketPath;
  const clientFile=path.join(clientData,'client.json');fs.writeFileSync(clientFile,JSON.stringify(generated));client=core(clientFile,clientData);
  const gc={...c,controller:{socketPath:generated['external-controller-unix']}};delete gc.engine;delete gc.region;gc.probeUrl='https://trace.test/cdn-cgi/trace';gc.intervalMs=600;gc.ttlMs=1500;gc.timeoutMs=2200;
  let found=false;for(let i=0;i<100;i++){try{await guard.routeSnapshot(gc);found=true;break;}catch{await pause(30);}}if(!found)throw Error('Fixture controller did not start: '+client.logs());
  g=await guard.startGuard(gc,{persist:false,snapshot:async()=>{const proxies=(await controller(gc,'/proxies')).proxies,providers=(await controller(gc,'/providers/proxies')).providers;route.verifyInventory(c,proxies,providers);return guard.routeSnapshot(gc);},inspect:(config,socket,r)=>guard.inspectConnection({...config,engine:c.engine},socket,r,{controller:(_c,url,timeout)=>controller(gc,url,timeout)})});
  for(let i=0;i<3&&(g.state.state!=='ready');i++){await pause(100);await g.check();}
  if(mode.startsWith('bad-')){
   assert.equal(g.state.state,'blocked','Rejected credentials must never become ready');assert.equal(targetRequests,0,'Auth rejection must precede application forwarding');await assert.rejects(tunnel('http://127.0.0.1:'+guardPort,'trace.test',443,500));return;
  }
  if(g.state.state!=='ready'){const info=await controller(gc,'/connections');throw Error('Two-hop Reality fixture not ready: '+g.state.reason+'; connections='+JSON.stringify(info.connections?.map(x=>({chains:x.chains,metadata:x.metadata})))+'; client='+client.logs()+'; transit='+transitPeer.logs()+'; final='+peer.logs());}
  assert.ok(targetRequests>0);assert.ok(relayRequests>0);
  const socket=await tunnel('http://127.0.0.1:'+guardPort,'trace.test',443,2500);stream=tls.connect({socket,servername:'trace.test',ca:cert});stream.on('error',()=>{});await new Promise((resolve,reject)=>{stream.once('secureConnect',resolve);stream.once('error',reject);});stream.write('GET /stream HTTP/1.1\r\nHost: trace.test\r\n\r\n');await new Promise(resolve=>stream.once('data',resolve));
  // The actual Inner connection must reach the fixed final IPv4/port through the fixed transit.
  const observed=await controller(gc,'/connections');assert.doesNotThrow(()=>route.verifyConnection(c,observed.connections));
  await stop(mode==='transit-death'?transitPeer.child:peer.child);await assertRouteLost(g,'http://127.0.0.1:'+guardPort,tunnel);for(let i=0;i<100&&!stream.destroyed;i++)await pause(20);assert.equal(stream.destroyed,true);
 }finally{stream?.destroy();await g?.close();await stop(client?.child);await stop(peer?.child);await stop(transitPeer?.child);for(const socket of sockets)socket.destroy();await Promise.all(servers.map(s=>new Promise(resolve=>s.close(resolve))));}
}
(async()=>{
 const pair=keys();
 for(const mode of ['valid','transit-death','bad-transit-password','bad-final-uuid'])await phase(mode,pair);
 console.log(JSON.stringify({transitProtocol,finalProtocol:'vless-reality-vision',mlkem,actualHTTPS:true,actualTransit:true,actualChainVerified:true,innerConnectionVerified:true,blockedAfterFinalDeath:true,blockedAfterTransitDeath:true,badTransitPasswordRefused:true,badFinalUUIDRefused:true,applicationUDPEnabled:false,physicalInterfaceAcceptance:false,systemTUNTested:false,realProviderTested:false,systemNetworkModified:false,publicEndpointRequested:false,realAccountsUsed:false}));
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
