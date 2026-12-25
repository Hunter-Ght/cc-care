'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),net=require('node:net'),Y=require('yaml');
const cfg=require('../runtime/config.cjs'),engine=require('../runtime/private-engine.cjs'),accel=require('../runtime/dev-acceleration.cjs'),{startGuard}=require('../runtime/guard.cjs'),{tunnel}=require('../runtime/net.cjs'),sessions=require('../runtime/environment-sessions.cjs');

function twoHopFixture(t){
 const dir=fs.mkdtempSync('/private/tmp/cc-dev-accel-'),old=process.env.CAC_HOME;
 process.env.CAC_HOME=path.join(dir,'state');
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});});
 const finalNode={name:'US VPS',type:'ss',server:'198.51.100.10',port:31561,cipher:'2022-blake3-aes-256-gcm',password:Buffer.alloc(32,3).toString('base64')};
 const transitNode={name:'JP Transit',type:'ss',server:'198.51.100.20',port:14006,cipher:'aes-256-gcm',password:'transit-pass'};
 const exitFile=path.join(dir,'exit.yaml'),transitFile=path.join(dir,'transit.yaml');
 fs.writeFileSync(exitFile,Y.stringify({proxies:[finalNode]}),{mode:0o600});
 fs.writeFileSync(transitFile,Y.stringify({proxies:[transitNode]}),{mode:0o600});
 const deps={
  interfaces:()=>['en0'],
  bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))}),
  sessions:()=>({busy:false,serviceLoaded:false,sessions:[]})
 };
 const env='devacc_'+process.pid;
 const p=engine.plan({env,source:exitFile,sourceHash:cfg.hash(fs.readFileSync(exitFile)),sourceLabel:'VPS',sourceClient:'file',node:finalNode.name,country:'US',interfaceName:'en0',port:23100,guardPort:23101,dnsPort:23102,binary:process.execPath,transit:{name:transitNode.name,source:transitFile,hash:cfg.hash(fs.readFileSync(transitFile)),label:'Airport',client:'file',mlkem:false}},deps);
 engine.apply(env,p.id,deps);
 return {env,dir,finalNode,transitNode,deps};
}
// Personal builds prepare an authenticated engine (accessPolicy private-v1). The
// fixture engine has no receipt, so mark the saved profile and issue credentials directly.
function authenticate(env){
 const file=path.join(cfg.envDir(env),'managed.json'),c=cfg.load(env);
 fs.writeFileSync(file,JSON.stringify({...c,engine:{...c.engine,accessPolicy:'private-v1'}},null,2)+'\n',{mode:0o600});
 fs.mkdirSync(path.join(cfg.envDir(env),'private-engine'),{recursive:true,mode:0o700});
}

test('dev-acceleration enforces exact public dev allowlist, never matches Anthropic/Claude/OAuth/region hosts, and configures isolated listener',t=>{
 const f=twoHopFixture(t);
 authenticate(f.env);
 assert.equal(accel.enabled(cfg.load(f.env)),false);
 const applied=accel.apply({env:f.env,categories:['github']},f.deps);
 assert.equal(applied.devAcceleration.enabled,true);
 assert.deepEqual(applied.devAcceleration.categories,['github']);
 const c=cfg.load(f.env);
 assert.equal(sessions.independent(f.env),true,'two-hop profile with devAcceleration remains an independent environment');

 // Exact allowlist matches GitHub hosts only.
 assert.ok(accel.match(c,'github.com'));
 assert.ok(accel.match(c,'CODELOAD.GITHUB.COM'));
 assert.equal(accel.match(c,'evilgithub.com'),null);
 assert.equal(accel.match(c,'sub.github.com'),null);
 assert.equal(accel.match(c,'registry.npmjs.org'),null,'disabled category must not match');

 // Protected Claude / Anthropic / region / probe hosts NEVER match even if someone tries.
 for(const host of ['api.anthropic.com','claude.ai','claude.com','console.anthropic.com','www.cloudflare.com','ipwho.is','ipapi.co']){
  assert.equal(accel.isProtectedHost(host),true);
  assert.equal(accel.match(c,host),null);
 }

 require('../runtime/engine-access.cjs').begin(c);
 // Generated Mihomo config adds second listener bound to transit while keeping MATCH,REJECT and primary listener on exit.
 const mihomoCfg=engine.configuration(c);
 assert.deepEqual(mihomoCfg.rules,['MATCH,REJECT']);
 assert.equal(mihomoCfg.listeners.length,2);
 assert.equal(mihomoCfg.listeners[0].name,'cac-'+f.env);
 assert.equal(mihomoCfg.listeners[0].proxy,c.routeRoot);
 assert.equal(mihomoCfg.listeners[1].name,'cac-'+f.env+'-dev');
 assert.equal(mihomoCfg.listeners[1].proxy,f.transitNode.name);
 assert.equal(mihomoCfg.listeners[1].port,c.engine.devAcceleration.port);
 assert.equal(mihomoCfg.listeners[1].type,'http');
 assert.equal(mihomoCfg.listeners[1].users.length,1,'the transit listener always requires Guard credentials');
 // Claude and its children are refused the listener at the kernel sandbox as well.
 assert.ok(require('../runtime/controller-sandbox.cjs').policy(c).includes('(deny network-outbound (remote tcp "localhost:'+c.engine.devAcceleration.port+'"))'));

 // Disabling removes devAcceleration cleanly.
 accel.apply({env:f.env,categories:[]},f.deps);
 const off=cfg.load(f.env);
 assert.equal(off.engine.devAcceleration,undefined);
 require('../runtime/engine-access.cjs').begin(off);
 assert.equal(engine.configuration(off).listeners.length,1);
});

test('Guard routes allowlisted dev hosts to first-hop transit listener with chain verification while keeping Claude on full two-hop exit',async t=>{
 const sockets=new Set(),echo=net.createServer(s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));s.pipe(s);});
 await new Promise(r=>echo.listen(0,'127.0.0.1',r));
 const echoPort=echo.address().port;
 const reserve=net.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const guardPort=reserve.address().port;await new Promise(r=>reserve.close(r));
 const c={
  name:'dev-guard',mode:'guarded',expectedNode:'US VPS',expectedCountry:'US',guardPort,
  upstream:'http://127.0.0.1:24100',controller:{url:'http://127.0.0.1:1'},
  intervalMs:30000,ttlMs:60000,timeoutMs:1000,
  engine:{kind:'private-mihomo',interfaceName:'en0',transit:{name:'JP Transit'},accessPolicy:'private-v1',executableHash:'a'.repeat(64),devAcceleration:{categories:['github'],port:24105}}
 };
 const home=fs.mkdtempSync('/private/tmp/cc-dev-guard-'),oldHome=process.env.CAC_HOME;process.env.CAC_HOME=home;
 t.after(()=>{if(oldHome===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=oldHome;fs.rmSync(home,{recursive:true,force:true});});
 fs.mkdirSync(path.join(cfg.envDir(c.name),'private-engine'),{recursive:true,mode:0o700});
 require('../runtime/engine-access.cjs').begin(c);
 const seen=[];
 const g=await startGuard(c,{
  persist:false,
  networkBinding:()=>({signature:'a'.repeat(64),interfaceName:'en0',scopedRouteChecked:true}),
  snapshot:async()=>['cac-dev-guard-exit','US VPS'],
  probe:async()=>({country:'US',ip:'198.51.100.10'}),
  tunnel:async(proxy,host,port,ms,creds)=>{seen.push({kind:'dial',proxy,host,creds});const s=net.connect(echoPort,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;},
  inspect:async(_c,_s,route,opts)=>{seen.push({kind:'inspect',route,opts});}
 });
 t.after(async()=>{await g.close();for(const s of sockets)s.destroy();await new Promise(r=>echo.close(r));});

 // 1. github.com -> dev listener (24105) + verified [JP Transit] chain
 const s1=await tunnel('http://127.0.0.1:'+guardPort,'github.com',443,1000);t.after(()=>s1.destroy());
 // 2. api.anthropic.com -> primary listener (24100) + verified full two-hop exit chain
 const s2=await tunnel('http://127.0.0.1:'+guardPort,'api.anthropic.com',443,1000);t.after(()=>s2.destroy());

 const dials=seen.filter(x=>x.kind==='dial'),inspects=seen.filter(x=>x.kind==='inspect');
 assert.equal(dials[0].host,'github.com');
 assert.equal(dials[0].proxy,'http://127.0.0.1:24105');
 assert.equal(dials[0].creds?.username,'cccare-guard','the transit listener is dialled with its credential');
 assert.deepEqual(inspects[0].route,['JP Transit']);
 assert.equal(inspects[0].opts.expectedInbound,'cac-dev-guard-dev');
 assert.equal(inspects[0].opts.skipInnerVerify,true);

 assert.equal(dials[1].host,'api.anthropic.com');
 assert.equal(dials[1].proxy,'http://127.0.0.1:24100');
 assert.deepEqual(inspects[1].route,['cac-dev-guard-exit','US VPS']);
 assert.equal(inspects[1].opts,undefined);
});

test('the commercial core (no engine access policy) gets its own per-start credential for the transit listener',t=>{
 const f=twoHopFixture(t);
 const applied=accel.apply({env:f.env,categories:['github']},f.deps);
 assert.equal(applied.devAcceleration.enabled,true);
 assert.equal(applied.devAcceleration.supported,true);
 const c=cfg.load(f.env);
 assert.equal(require('../runtime/engine-access.cjs').enabled(c),false);
 // No credential yet: generating the configuration refuses instead of opening an unauthenticated listener.
 assert.throws(()=>engine.configuration(c),/开发加速授权/);
 accel.beginCredentials(c);
 const file=accel.credentialFile(c),record=JSON.parse(fs.readFileSync(file,'utf8'));
 assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.match(record.password,/^[a-f0-9]{64}$/);
 const dev=engine.configuration(c).listeners.find(l=>l.name==='cac-'+f.env+'-dev');
 assert.equal(dev.type,'http');
 assert.deepEqual(dev.users,[{username:'cccare-dev',password:record.password}]);
 assert.deepEqual(accel.credentials(c),{username:'cccare-dev',password:record.password});
 // The secret never enters the saved profile.
 assert.equal(fs.readFileSync(path.join(cfg.envDir(f.env),'managed.json'),'utf8').includes(record.password),false);
 // Every start rotates it.
 accel.beginCredentials(c);
 assert.notEqual(JSON.parse(fs.readFileSync(file,'utf8')).password,record.password);
 // A credential bound to another profile, a link or loose permissions is refused.
 fs.chmodSync(file,0o644);assert.throws(()=>accel.credentials(c),/无法安全读取/);fs.chmodSync(file,0o600);
 const other={...c,expectedCountry:'JP'};assert.throws(()=>accel.credentials(other),/不匹配/);
 // Claude can neither read the credential or generated configuration nor connect to the port.
 const policy=require('../runtime/controller-sandbox.cjs').policy(c);
 for(const name of ['dev-access.json','config.yaml'])assert.ok(policy.includes(JSON.stringify(path.join(cfg.envDir(f.env),'private-engine',name))),name);
 assert.ok(policy.includes('(deny network-outbound (remote tcp "localhost:'+c.engine.devAcceleration.port+'"))'));
});

function singleHopFixture(t){
 const dir=fs.mkdtempSync('/private/tmp/cc-dev-host-'),old=process.env.CAC_HOME;
 process.env.CAC_HOME=path.join(dir,'state');
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});});
 const finalNode={name:'US VPS',type:'ss',server:'198.51.100.10',port:31561,cipher:'2022-blake3-aes-256-gcm',password:Buffer.alloc(32,3).toString('base64')};
 const exitFile=path.join(dir,'exit.yaml');
 fs.writeFileSync(exitFile,Y.stringify({proxies:[finalNode]}),{mode:0o600});
 const deps={
  interfaces:()=>['en0'],
  bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))}),
  sessions:()=>({busy:false,serviceLoaded:false,sessions:[]})
 };
 const env='devhost_'+process.pid+'_'+Math.random().toString(16).slice(2,6);
 const p=engine.plan({env,source:exitFile,sourceHash:cfg.hash(fs.readFileSync(exitFile)),sourceLabel:'VPS',sourceClient:'file',node:finalNode.name,country:'US',interfaceName:'en0',port:23200,guardPort:23201,dnsPort:23202,binary:process.execPath},deps);
 engine.apply(env,p.id,deps);
 return {env,dir,exitFile,finalNode,deps};
}

test('single-hop direct VPS supports host-network dev acceleration without extra Mihomo listener or dev-access.json',t=>{
 const f=singleHopFixture(t);
 const before=accel.status(cfg.load(f.env));
 assert.equal(before.supported,true);
 assert.equal(before.hasTransit,false);
 assert.deepEqual(before.availableVias,['host']);
 assert.equal(before.via,'host');
 assert.equal(before.enabled,false);
 assert.equal(before.port,null);

 // Transit mode is refused on single-hop direct VPS.
 assert.throws(()=>accel.apply({env:f.env,categories:['github'],via:'transit'},f.deps),/直连出口/);

 // Host mode works on direct VPS without requiring a transit or allocating a port.
 const applied=accel.apply({env:f.env,categories:['github','packages']},f.deps);
 assert.equal(applied.devAcceleration.enabled,true);
 assert.equal(applied.devAcceleration.via,'host');
 assert.equal(applied.devAcceleration.port,null);
 assert.deepEqual(applied.devAcceleration.categories,['github','packages']);

 const c=cfg.load(f.env);
 assert.equal(c.engine.devAcceleration.via,'host');
 assert.equal(c.engine.devAcceleration.port,undefined);
 assert.equal(sessions.independent(f.env),true,'single-hop profile with via:host remains an independent environment');

 assert.deepEqual(accel.match(c,'github.com'),{mode:'host',host:'github.com'});
 assert.deepEqual(accel.match(c,'registry.npmjs.org'),{mode:'host',host:'registry.npmjs.org'});
 assert.equal(accel.match(c,'api.anthropic.com'),null);
 assert.equal(accel.match(c,'claude.ai'),null);

 // No extra Mihomo listener, no DIRECT outbound, no dev-access.json created.
 accel.beginCredentials(c);
 assert.equal(fs.existsSync(accel.credentialFile(c)),false);
 const mihomoCfg=engine.configuration(c);
 assert.equal(mihomoCfg.listeners.length,1);
 assert.equal(mihomoCfg.listeners[0].name,'cac-'+f.env);
 assert.equal(mihomoCfg['interface-name'],'en0');
 assert.deepEqual(mihomoCfg.rules,['MATCH,REJECT']);

 const policy=require('../runtime/controller-sandbox.cjs').policy(c);
 assert.equal(policy.includes('dev-access.json'),false);
 assert.equal(policy.includes('localhost:undefined'),false);
});

test('isAllowedHostTargetIP and dialHostDirect block private/loopback/poisoned targets while allowing public IPs and Clash TUN Fake-IPs',async()=>{
 const blocked=['0.0.0.0','10.0.0.1','100.64.0.1','127.0.0.1','169.254.169.254','172.16.0.1','192.168.1.1','192.0.0.1','192.0.2.1','198.51.100.1','203.0.113.1','224.0.0.1','240.0.0.1','::','::1','fc00::1','fe80::1','::ffff:127.0.0.1','::ffff:10.0.0.1','::ffff:198.18.0.1'];
 for(const ip of blocked)assert.equal(accel.isAllowedHostTargetIP(ip),false,ip+' must be blocked');
 const allowed=['140.82.114.4','104.16.25.34','198.18.0.1','198.19.255.254','2606:50c0:8000::153'];
 for(const ip of allowed)assert.equal(accel.isAllowedHostTargetIP(ip),true,ip+' must be allowed');

 await assert.rejects(()=>accel.dialHostDirect('github.com',80,500),/Refused host-network target/);
 await assert.rejects(()=>accel.dialHostDirect('140.82.114.4',443,500),/Refused host-network target/);
 await assert.rejects(()=>accel.dialHostDirect('api.anthropic.com',443,500),/Refused host-network target/);

 // Reject DNS poisoning (even when mixed with a public IP).
 await assert.rejects(()=>accel.dialHostDirect('github.com',443,500,{
  lookup:async()=>[{address:'140.82.114.4',family:4},{address:'127.0.0.1',family:4}],
  connect:()=>{throw new Error('must not connect');}
 }),/non-public or local/);

 // Allow Clash TUN Fake-IP 198.18.0.10.
 const dialed=[];
 const fakeSock=await accel.dialHostDirect('github.com',443,500,{
  lookup:async()=>[{address:'198.18.0.10',family:4}],
  connect:(opts)=>{
   dialed.push(opts);
   const EventEmitter=require('node:events');
   const s=new EventEmitter();
   s.destroy=()=>{};
   s.pause=()=>{};
   process.nextTick(()=>s.emit('connect'));
   return s;
  }
 });
 assert.ok(fakeSock);
 assert.deepEqual(dialed,[{host:'198.18.0.10',port:443,family:4}]);
});

test('Guard routes via:host dev allowlist through dialHost without blocking Guard on single download failure, keeping Claude on fixed VPS',async t=>{
 const sockets=new Set(),echo=net.createServer(s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));s.pipe(s);});
 await new Promise(r=>echo.listen(0,'127.0.0.1',r));
 const echoPort=echo.address().port;
 const reserve=net.createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const guardPort=reserve.address().port;await new Promise(r=>reserve.close(r));
 const c={
  name:'dev-host-guard',mode:'guarded',expectedNode:'US VPS',expectedCountry:'US',guardPort,
  upstream:'http://127.0.0.1:24200',controller:{url:'http://127.0.0.1:1'},
  intervalMs:30000,ttlMs:60000,timeoutMs:1000,
  engine:{kind:'private-mihomo',interfaceName:'en0',devAcceleration:{categories:['github'],via:'host'}}
 };
 const seen=[];
 let failNextHost=false;
 const g=await startGuard(c,{
  persist:false,
  networkBinding:()=>({signature:'a'.repeat(64),interfaceName:'en0',scopedRouteChecked:true}),
  snapshot:async()=>['cac-dev-host-guard-exit','US VPS'],
  probe:async()=>({country:'US',ip:'198.51.100.10'}),
  dialHost:async(host,port)=>{
   seen.push({kind:'host',host,port});
   if(failNextHost){failNextHost=false;throw new Error('simulated host network timeout');}
   const s=net.connect(echoPort,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;
  },
  tunnel:async(proxy,host,port)=>{seen.push({kind:'vps',proxy,host,port});const s=net.connect(echoPort,'127.0.0.1');await new Promise(r=>s.once('connect',r));return s;},
  inspect:async(_c,_s,route)=>{seen.push({kind:'inspect',route});}
 });
 t.after(async()=>{await g.close();for(const s of sockets)s.destroy();await new Promise(r=>echo.close(r));});

 // 1. github.com:443 -> host direct (no VPS tunnel/inspect)
 const s1=await tunnel('http://127.0.0.1:'+guardPort,'github.com',443,1000);t.after(()=>s1.destroy());
 // 2. github.com:80 -> Guard always refuses non-443 ports
 await assert.rejects(()=>tunnel('http://127.0.0.1:'+guardPort,'github.com',80,1000),/rejected|503/);
 // 3. example.com:443 -> non-allowlisted host stays on fixed VPS
 const s2=await tunnel('http://127.0.0.1:'+guardPort,'example.com',443,1000);t.after(()=>s2.destroy());
 // 4. Failing host download does NOT block Guard
 failNextHost=true;
 await assert.rejects(()=>tunnel('http://127.0.0.1:'+guardPort,'github.com',443,1000),/rejected|503/);
 assert.equal(g.state.state,'ready','single host download failure must not trip Guard into blocked state');
 // 5. api.anthropic.com:443 -> still strictly locked on fixed VPS
 const s3=await tunnel('http://127.0.0.1:'+guardPort,'api.anthropic.com',443,1000);t.after(()=>s3.destroy());

 assert.deepEqual(seen.filter(x=>x.kind==='host'),[
  {kind:'host',host:'github.com',port:443},
  {kind:'host',host:'github.com',port:443}
 ]);
 assert.deepEqual(seen.filter(x=>x.kind==='vps').map(x=>x.host+':'+x.port),[
  'example.com:443',
  'api.anthropic.com:443'
 ]);
});

test('switching two-hop profile to single-hop preserves via:host and drops via:transit',t=>{
 const f=twoHopFixture(t);
 // Enable via:host on two-hop, then remove transit -> preserved.
 accel.apply({env:f.env,categories:['github'],via:'host'},f.deps);
 assert.equal(cfg.load(f.env).engine.devAcceleration.via,'host');
 const exitFile=path.join(f.dir,'exit.yaml');
 const p1=engine.plan({env:f.env,source:exitFile,sourceHash:cfg.hash(fs.readFileSync(exitFile)),sourceLabel:'VPS',sourceClient:'file',node:f.finalNode.name,country:'US',interfaceName:'en0',port:23100,guardPort:23101,dnsPort:23102,binary:process.execPath},f.deps);
 engine.apply(f.env,p1.id,f.deps);
 assert.deepEqual(cfg.load(f.env).engine.devAcceleration,{categories:['github'],via:'host'});

 // Re-add transit, switch to via:transit, then remove transit -> dropped cleanly.
 const transitFile=path.join(f.dir,'transit.yaml');
 const p2=engine.plan({env:f.env,source:exitFile,sourceHash:cfg.hash(fs.readFileSync(exitFile)),sourceLabel:'VPS',sourceClient:'file',node:f.finalNode.name,country:'US',interfaceName:'en0',port:23100,guardPort:23101,dnsPort:23102,binary:process.execPath,transit:{name:f.transitNode.name,source:transitFile,hash:cfg.hash(fs.readFileSync(transitFile)),label:'Airport',client:'file',mlkem:false}},f.deps);
 engine.apply(f.env,p2.id,f.deps);
 accel.apply({env:f.env,categories:['github'],via:'transit'},f.deps);
 assert.equal(cfg.load(f.env).engine.devAcceleration.via,'transit');
 const p3=engine.plan({env:f.env,source:exitFile,sourceHash:cfg.hash(fs.readFileSync(exitFile)),sourceLabel:'VPS',sourceClient:'file',node:f.finalNode.name,country:'US',interfaceName:'en0',port:23100,guardPort:23101,dnsPort:23102,binary:process.execPath},f.deps);
 engine.apply(f.env,p3.id,f.deps);
 assert.equal(cfg.load(f.env).engine.devAcceleration,undefined);
});
