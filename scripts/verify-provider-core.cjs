'use strict';
// Real isolated Mihomo routing, entirely loopback. No real subscription, TUN,
// system DNS, Claude, OAuth, or external probe is used. Country is a fixture.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net'),http=require('node:http'),vm=require('node:vm'),assert=require('node:assert/strict'),{spawn,execFileSync}=require('node:child_process'),YAML=require('yaml');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'cccare-provider-core-'));
const oldHome=process.env.CAC_HOME;process.env.CAC_HOME=path.join(root,'care');
const cfg=require('../runtime/config.cjs'),deploy=require('../runtime/deploy.cjs'),guard=require('../runtime/guard.cjs'),network=require('../runtime/net.cjs');
const core=process.env.CAC_MIHOMO||'/Applications/Clash Party.app/Contents/Resources/sidecar/mihomo';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function freePort(){const s=net.createServer();await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function api(socketPath,method,resource){return new Promise((resolve,reject)=>{const q=http.request({socketPath,path:resource,method},r=>{let data='';r.setEncoding('utf8');r.on('data',x=>data+=x);r.on('end',()=>r.statusCode<300?resolve(data?JSON.parse(data):null):reject(Error('Fixture API '+r.statusCode)));});q.on('error',reject);q.setTimeout(3000,()=>q.destroy(Error('Fixture API timeout')));q.end();});}
async function main(){
 const version=execFileSync(core,['-v'],{encoding:'utf8'}).split('\n')[0];
 const sockets=new Set();let connects=0,child,g;
 const echo=http.createServer((q,r)=>r.writeHead(405).end());
 echo.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));});
 echo.on('connect',(_q,s,head)=>{connects++;s.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)s.write(head);s.on('data',b=>s.write(b));});
 await new Promise((r,j)=>{echo.once('error',j);echo.listen(0,'127.0.0.1',r);});
 try{
  const inlet=await freePort(),guardPort=await freePort(),socket=path.join(root,'core.sock'),node='ISP [2].test+';
  assert.notEqual(inlet,guardPort);
  const c=cfg.create('provider_fixture',{expectedNode:node,nodeProvider:'isp_2',routeRoot:'cac-provider_fixture-exit',expectedCountry:'US',controller:{socketPath:socket},upstream:'http://127.0.0.1:'+inlet,guardPort,requireTun:false,timeoutMs:3000,intervalMs:5000,ttlMs:20000});
  const providerFile=path.join(root,'isp.yaml');
  const payload=name=>({proxies:[{name,type:'http',server:'127.0.0.1',port:echo.address().port}]});
  fs.writeFileSync(providerFile,YAML.stringify(payload(node)));
  const script=path.join(root,'original.js');fs.writeFileSync(script,'function main(c){return c;}\n');
  const plan=deploy.plan(c,{script});const operation=plan.operations.find(x=>x.kind==='script');assert.ok(operation);
  const base={mode:'rule','log-level':'silent','find-process-mode':'off',profile:{'store-selected':false,'store-fake-ip':false},tun:{enable:false},dns:{enable:false},'proxy-providers':{isp_2:{type:'file',path:providerFile,'health-check':{enable:false}}},'proxy-groups':[{name:'Airport',type:'select',proxies:['REJECT']}],rules:['MATCH,REJECT']};
  const context=vm.createContext({});new vm.Script(operation.after+'\nresult=main('+JSON.stringify(base)+');').runInContext(context,{timeout:1000});
  const final=JSON.parse(JSON.stringify(context.result));assert.deepEqual(final.rules,base.rules);assert.deepEqual(final['proxy-groups'].find(x=>x.name==='Airport'),base['proxy-groups'][0]);
  const file=path.join(root,'config.yaml');fs.writeFileSync(file,YAML.stringify(final));
  execFileSync(core,['-t','-d',root,'-f',file],{stdio:'pipe'});
  child=spawn(core,['-d',root,'-f',file,'-ext-ctl-unix',socket],{stdio:'ignore'});
  for(let i=0;i<100;i++){if(child.exitCode!==null)throw Error('Fixture core exited');if(fs.existsSync(socket))break;await sleep(40);}
  const ordinary=await network.controller(c,'/proxies'),providers=await network.controller(c,'/providers/proxies');
  assert.equal(ordinary.proxies[node],undefined);assert.equal(providers.providers.isp_2.proxies[0].name,node);
  g=await guard.startGuard(c,{persist:false,probe:async(profile,inspect)=>{const s=await network.tunnel(profile.upstream,'probe.example.invalid',443,2000);try{await inspect(s);return {country:'US',ip:'203.0.113.10'};}finally{s.destroy();}}});
  assert.equal(g.state.state,'ready');assert.deepEqual(g.state.route,['cac-provider_fixture-exit',node]);
  const application=await network.tunnel('http://127.0.0.1:'+guardPort,'application.example.invalid',443,2000);
  const echoed=new Promise((r,j)=>{application.once('data',r);application.once('error',j);});application.resume();application.write('loopback-proof');assert.equal((await echoed).toString(),'loopback-proof');
  const disconnected=new Promise(r=>application.once('close',r));
  fs.writeFileSync(providerFile,YAML.stringify(payload('Different ISP node')));
  await api(socket,'PUT','/providers/proxies/isp_2');await g.check();assert.equal(g.state.state,'blocked');
  await Promise.race([disconnected,sleep(2000).then(()=>{throw Error('Active connection was not closed');})]);
  const before=connects;await assert.rejects(network.tunnel('http://127.0.0.1:'+guardPort,'application.example.invalid',443,500));assert.equal(connects,before);
  return {passed:true,mihomo:version,providerOnlyNodeAbsentFromGlobalMap:true,generatedGroupUsesEscapedExactName:true,actualConnectionChainVerified:true,inboundNameVerified:true,loopbackDataTransferred:true,nodeRemovalBlocksAndClosesExistingConnections:true,noFallbackAfterRemoval:true,airportRulesPreserved:true,externalTraffic:false,countryIsSyntheticFixture:true,realISPTested:false,realOAuthTested:false,activeClientModified:false,systemNetworkModified:false};
 }finally{if(g)await g.close();if(child&&child.exitCode===null){child.kill('SIGTERM');await Promise.race([new Promise(r=>child.once('exit',r)),sleep(3000).then(()=>child.kill('SIGKILL'))]);}for(const s of sockets)s.destroy();await new Promise(r=>echo.close(r));}
}
main().then(report=>console.log(JSON.stringify(report,null,2))).catch(e=>{console.error(e.stack);process.exitCode=1;}).finally(()=>{if(oldHome===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=oldHome;fs.rmSync(root,{recursive:true,force:true});});
