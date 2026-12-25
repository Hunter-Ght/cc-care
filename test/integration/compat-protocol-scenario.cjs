'use strict';
const {assertRouteLost}=require('./route-loss.cjs');
// All wire traffic stays on loopback. Real bundled Mihomo client AND server for node forms accepted by the
// schema-driven policy (SS plugins, legacy VMess, XHTTP, Reality Vision, smux). Production node policy and config
// generation are used; only the fixture's interface/provider/controller paths are substituted.
// This is not a physical-interface, actual TUN or real-provider acceptance test.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),https=require('node:https'),net=require('node:net'),tls=require('node:tls'),dgram=require('node:dgram'),crypto=require('node:crypto'),cp=require('node:child_process'),assert=require('node:assert/strict');
const runtime=process.env.CAC_TEST_RUNTIME||path.resolve(__dirname,'../../runtime');
const cfg=require(runtime+'/config.cjs'),engine=require(runtime+'/private-engine.cjs'),guard=require(runtime+'/guard.cjs'),{tunnel,controller}=require(runtime+'/net.cjs');
const [root,variant]=process.argv.slice(2),binary=process.env.CAC_MIHOMO,cert=fs.readFileSync(root+'/cert.pem'),key=fs.readFileSync(root+'/key.pem'),pin=crypto.createHash('sha256').update(new crypto.X509Certificate(cert).raw).digest('hex');
const password='fixture-password',uuid='63c4d21a-cd40-4706-ab98-3f9bc08b835a',wrongUUID='11111111-1111-4111-8111-111111111111';
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function tcpPort(){const s=net.createServer();await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
async function udpPort(){const s=dgram.createSocket('udp4');await new Promise(resolve=>s.bind(0,'127.0.0.1',resolve));const p=s.address().port;await new Promise(resolve=>s.close(resolve));return p;}
async function stop(child){if(!child||child.exitCode!==null||child.signalCode!==null)return;child.kill('SIGTERM');for(let i=0;i<30&&child.exitCode===null&&child.signalCode===null;i++)await pause(30);if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await new Promise(resolve=>child.once('exit',resolve));}}
function core(file,dir){try{cp.execFileSync(binary,['-t','-d',dir,'-f',file],{stdio:'pipe',timeout:8000,env:{PATH:'/usr/bin:/bin',HOME:dir}});}catch(e){throw Error('Fixture configuration rejected: '+e.stdout?.toString()+' '+e.stderr?.toString());}const child=cp.spawn(binary,['-d',dir,'-f',file],{env:{PATH:'/usr/bin:/bin',HOME:dir},stdio:['ignore','pipe','pipe']});let logs='';child.stdout.on('data',b=>logs=(logs+b).slice(-65536));child.stderr.on('data',b=>logs=(logs+b).slice(-65536));child.on('error',()=>{});return {child,logs:()=>logs};}
function realityKeys(){const out=cp.execFileSync(binary,['generate','reality-keypair'],{encoding:'utf8',timeout:8000,env:{PATH:'/usr/bin:/bin'}});return {privateKey:out.match(/PrivateKey:\s*(\S+)/)[1],publicKey:out.match(/PublicKey:\s*(\S+)/)[1]};}
// Each case returns the server listener and the client node for one phase.
// targetPort is the local TLS server used as Reality/ShadowTLS handshake destination.
const CASES={
 'ss-obfs-http':({port,bad})=>({listener:{type:'shadowsocks',port,cipher:'aes-128-gcm',password,'simple-obfs':{enable:true,mode:'http'}},node:{type:'ss',cipher:'aes-128-gcm',password:bad?'incorrect':password,plugin:'obfs','plugin-opts':{mode:'http',host:'bing.com'}}}),
 'ss-shadowtls':({port,bad,targetPort})=>({listener:{type:'shadowsocks',port,cipher:'aes-128-gcm',password,'shadow-tls':{enable:true,version:3,users:[{name:'fixture',password:'fixture-stls'}],handshake:{dest:'127.0.0.1:'+targetPort}}},node:{type:'ss',cipher:'aes-128-gcm',password,'client-fingerprint':'chrome',plugin:'shadow-tls','plugin-opts':{host:'trace.test',password:bad?'incorrect-stls':'fixture-stls',version:3,fingerprint:pin}}}),
 'ss-smux':({port,bad})=>({listener:{type:'shadowsocks',port,cipher:'aes-128-gcm',password},node:{type:'ss',cipher:'aes-128-gcm',password:bad?'incorrect':password,smux:{enabled:true,protocol:'h2mux','max-streams':8}}}),
 'vmess-legacy':({port,bad,tlsFiles})=>({listener:{type:'vmess',port,users:[{username:'fixture',uuid,alterId:64}],...tlsFiles},node:{type:'vmess',uuid:bad?wrongUUID:uuid,alterId:64,cipher:'auto',tls:true,servername:'quic.test',fingerprint:pin}}),
 'vless-xhttp':({port,bad,tlsFiles})=>({listener:{type:'vless',port,users:[{username:'fixture',uuid}],'xhttp-config':{path:'/fixture-xhttp'},...tlsFiles},node:{type:'vless',uuid:bad?wrongUUID:uuid,tls:true,servername:'quic.test',fingerprint:pin,network:'xhttp','xhttp-opts':{path:'/fixture-xhttp'}}}),
 'vless-reality-vision':({port,bad,targetPort,keys,mlkem})=>({listener:{type:'vless',port,users:[{username:'fixture',uuid,flow:'xtls-rprx-vision'}],'reality-config':{dest:'127.0.0.1:'+targetPort,'private-key':keys.privateKey,'short-id':['0123456789abcdef'],'server-names':['trace.test']}},node:{type:'vless',uuid:bad?wrongUUID:uuid,flow:'xtls-rprx-vision',tls:true,servername:'trace.test','client-fingerprint':'chrome',network:'tcp','reality-opts':{'public-key':keys.publicKey,'short-id':'0123456789abcdef',...(mlkem?{'support-x25519mlkem768':true}:{})}}})
};
CASES['vless-reality-vision-mlkem']=args=>CASES['vless-reality-vision']({...args,mlkem:true});
async function phase(mode,keys){
 const dir=path.join(root,mode);fs.mkdirSync(dir,{mode:0o700});process.env.CAC_HOME=path.join(dir,'state');
 const sockets=new Set();function track(s){sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>{});}
 let peer,client,g,stream,targetRequests=0;
 const target=https.createServer({key,cert},(req,res)=>{targetRequests++;if(req.url==='/stream'){res.writeHead(200);res.write('fixture-stream');}else res.end('ip=203.0.113.9\nloc=US\n');});target.on('connection',track);
 // Handshake destination for Reality and ShadowTLS. It must not count as an application request.
 const handshake=https.createServer({key,cert,minVersion:'TLSv1.3'},(_req,res)=>res.end('decoy'));handshake.on('connection',track);
 const destination=http.createServer();destination.on('connection',track);
 try{
  await new Promise(resolve=>target.listen(0,'127.0.0.1',resolve));await new Promise(resolve=>handshake.listen(0,'127.0.0.1',resolve));
  destination.on('connect',(_req,socket,head)=>{const remote=net.connect(target.address().port,'127.0.0.1',()=>{socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)remote.write(head);socket.pipe(remote);remote.pipe(socket);});track(remote);socket.on('close',()=>remote.destroy());remote.on('close',()=>socket.destroy());});
  await new Promise(resolve=>destination.listen(0,'127.0.0.1',resolve));
  const peerPort=await tcpPort(),peerData=path.join(dir,'peer-data');fs.mkdirSync(peerData);fs.writeFileSync(path.join(peerData,'cert.pem'),cert,{mode:0o600});fs.writeFileSync(path.join(peerData,'key.pem'),key,{mode:0o600});
  const built=CASES[variant]({port:peerPort,bad:mode==='bad-password',targetPort:handshake.address().port,keys,tlsFiles:{certificate:path.join(peerData,'cert.pem'),'private-key':path.join(peerData,'key.pem')}});
  const listener={name:'fixture-compat',listen:'127.0.0.1',...built.listener};
  const serverConfig={mode:'rule',ipv6:false,'allow-lan':false,'log-level':'info',tun:{enable:false},dns:{enable:false},proxies:[{name:'fixture-target',type:'http',server:'127.0.0.1',port:destination.address().port}],listeners:[listener],rules:['MATCH,fixture-target']};
  const serverFile=path.join(peerData,'server.json');fs.writeFileSync(serverFile,JSON.stringify(serverConfig));peer=core(serverFile,peerData);
  let peerReady=false;for(let i=0;i<160;i++){if(peer.logs().includes('proxy listening at:')){peerReady=true;break;}if(peer.child.exitCode!==null)break;await pause(30);}if(!peerReady)throw Error('Fixture server did not start: '+peer.logs());
  const value={name:'Fixture compat',server:'203.0.113.24',port:peerPort,...built.node};
  assert.deepEqual(engine.node(value),value,'policy must accept the fixture node unchanged');
  const source=path.join(dir,'source.json');fs.writeFileSync(source,JSON.stringify({proxies:[value]}),{mode:0o600});const upstream=await tcpPort(),guardPort=await tcpPort(),dnsPort=await udpPort();
  const p=engine.plan({env:'q',source,node:value.name,country:'US',interfaceName:'en0',port:upstream,guardPort,dnsPort},{interfaces:()=>['en0'],bundled:()=>({executable:binary,sha256:cfg.hash(fs.readFileSync(binary))})});engine.apply('q',p.id);const c=cfg.load('q'),generated=engine.configuration(c);
  assert.equal(generated.tun.enable,false);assert.equal(generated.listeners[0].udp,false);assert.equal(generated.ipv6,false);assert.deepEqual(generated.dns.fallback,[]);
  const clientData=path.join(dir,'client-data');fs.mkdirSync(clientData);const provider=path.join(clientData,'loopback-provider.json');fs.writeFileSync(provider,JSON.stringify({proxies:[{...engine.assertSource(c),server:'127.0.0.1'}]}),{mode:0o600});generated['interface-name']='lo0';generated['proxy-providers']['cccare-private'].path=provider;generated['external-controller-unix']=path.join(clientData,'control.sock');
  const clientFile=path.join(clientData,'client.json');fs.writeFileSync(clientFile,JSON.stringify(generated));client=core(clientFile,clientData);
  const gc={...c,controller:{socketPath:generated['external-controller-unix']}};delete gc.engine;delete gc.region;gc.probeUrl='https://trace.test/cdn-cgi/trace';gc.intervalMs=600;gc.ttlMs=1500;gc.timeoutMs=2200;
  let found=false;for(let i=0;i<100;i++){try{await guard.routeSnapshot(gc);found=true;break;}catch{await pause(30);}}if(!found)throw Error('Fixture controller did not start: '+client.logs());
  g=await guard.startGuard(gc,{persist:false});
  for(let i=0;i<3&&(g.state.state!=='ready');i++){await pause(100);await g.check();}
  if(mode!=='valid'){
   assert.equal(g.state.state,'blocked','Rejected credentials must never become ready');assert.equal(targetRequests,0,'Auth rejection must precede application forwarding');await assert.rejects(tunnel('http://127.0.0.1:'+guardPort,'trace.test',443,500));return;
  }
  if(g.state.state!=='ready'){const info=await controller(gc,'/connections');throw Error('Fixture not ready: '+g.state.reason+'; connections='+JSON.stringify(info.connections?.map(x=>({chains:x.chains,metadata:x.metadata})))+'; client='+client.logs()+'; peer='+peer.logs());}assert.ok(targetRequests>0);
  const socket=await tunnel('http://127.0.0.1:'+guardPort,'trace.test',443,2500);stream=tls.connect({socket,servername:'trace.test',ca:cert});stream.on('error',()=>{});await new Promise((resolve,reject)=>{stream.once('secureConnect',resolve);stream.once('error',reject);});stream.write('GET /stream HTTP/1.1\r\nHost: trace.test\r\n\r\n');await new Promise(resolve=>stream.once('data',resolve));
  await stop(peer.child);await assertRouteLost(g,'http://127.0.0.1:'+guardPort,tunnel);for(let i=0;i<100&&!stream.destroyed;i++)await pause(20);assert.equal(stream.destroyed,true);
 }finally{stream?.destroy();await g?.close();await stop(client?.child);await stop(peer?.child);for(const socket of sockets)socket.destroy();await Promise.all([target,handshake,destination].map(s=>new Promise(resolve=>s.close(resolve))));}
}
(async()=>{
 if(!CASES[variant])throw Error('Unknown compat case '+variant);
 const keys=variant.startsWith('vless-reality')?realityKeys():null;
 for(const mode of ['valid','bad-password'])await phase(mode,keys);
 console.log(JSON.stringify({variant,actualHTTPS:true,actualChainVerified:true,blockedAfterServerDeath:true,badCredentialRefused:true,applicationUDPEnabled:false,physicalInterfaceAcceptance:false,systemTUNTested:false,realProviderTested:false,systemNetworkModified:false,publicEndpointRequested:false,realAccountsUsed:false}));
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
