'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Y=require('yaml');
const cfg=require('../runtime/config.cjs'),engine=require('../runtime/private-engine.cjs'),endpoint=require('../runtime/node-endpoint.cjs'),probe=require('../runtime/node-probe.cjs'),refresh=require('../runtime/transit-refresh.cjs'),subs=require('../runtime/subscriptions.cjs');

function setup(t){
 const dir=fs.mkdtempSync('/private/tmp/cc-transit-refresh-'),old=process.env.CAC_HOME;
 process.env.CAC_HOME=path.join(dir,'state');
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(dir,{recursive:true,force:true});});
 const finalNode={name:'US VPS Exit',type:'ss',server:'182.255.60.10',port:31561,cipher:'2022-blake3-aes-256-gcm',password:Buffer.alloc(32,7).toString('base64')};
 const transitNode={name:'JP Transit',type:'ss',server:'entry.airport.example',port:14006,cipher:'aes-256-gcm',password:'transit-secret-value'};
 const exitFile=path.join(dir,'exit.yaml'),transitFile=path.join(dir,'transit.yaml');
 fs.writeFileSync(exitFile,Y.stringify({proxies:[finalNode]}),{mode:0o600});
 fs.writeFileSync(transitFile,Y.stringify({proxies:[transitNode]}),{mode:0o600});
 const deps={
  interfaces:()=>['en0'],
  networkInterfaces:()=>({en0:[{family:'IPv4',internal:false,address:'192.168.0.109',netmask:'255.255.255.0'}]}),
  bundled:()=>({executable:process.execPath,sha256:cfg.hash(fs.readFileSync(process.execPath))}),
  sessions:()=>({busy:false,serviceLoaded:false,sessions:[]})
 };
 return {dir,finalNode,transitNode,exitFile,transitFile,deps};
}

test('resolveEndpoint prefers 0%-loss and lower-RTT candidate over lossy majority',async()=>{
 const node={name:'jp',type:'ss',server:'entry.example.com',port:14006,cipher:'aes-256-gcm',password:'x'};
 const pin=await endpoint.resolveEndpoint(node,'en0',{
  localAddress:'192.168.0.109',
  lookup:async(_h,{resolver})=>resolver.host==='1.1.1.1'?['182.255.60.2']:['182.255.60.1','182.255.60.2'],
  probeQuality:async ip=>ip==='182.255.60.1'
   ?{reachable:true,lossRate:0.25,medianMs:105,samples:4,succeeded:3}
   :{reachable:true,lossRate:0,medianMs:62,samples:4,succeeded:4}
 });
 assert.equal(pin.address,'182.255.60.2');
});

async function installedRoute(t){
 const f=setup(t),env='tr_'+process.pid;
 const transitInput={name:f.transitNode.name,source:f.transitFile,hash:cfg.hash(fs.readFileSync(f.transitFile)),label:'Airport',client:'file',mlkem:false};
 const planDeps={...f.deps,lookup:async()=>['182.255.60.51'],probeQuality:async()=>({reachable:true,lossRate:0,medianMs:80,samples:3,succeeded:3})};
 const p=await endpoint.resolvePlan({env,source:f.exitFile,sourceHash:cfg.hash(fs.readFileSync(f.exitFile)),sourceLabel:'VPS',sourceClient:'file',node:f.finalNode.name,country:'US',interfaceName:'en0',port:22100,guardPort:22101,dnsPort:22102,binary:process.execPath,transit:transitInput,acknowledgeEndpointDNS:true},planDeps);
 engine.apply(env,p.id,f.deps);
 return {f,env};
}

test('transitHealth detects lossy old entry and one-click transit refresh updates only transit while keeping final VPS byte-for-byte',async t=>{
 const {f,env}=await installedRoute(t);
 const before=cfg.load(env),beforeFinal=engine.assertSource(before),identity=fs.readFileSync(path.join(cfg.envDir(env),'uuid'),'utf8');
 assert.equal(require('../runtime/private-route.cjs').outer(before).server,'182.255.60.51');

 // Airport switches transit domain to a clean 0%-loss IP while old IP starts dropping 25%.
 fs.writeFileSync(f.transitFile,Y.stringify({proxies:[{...f.transitNode,server:'entry-new.airport.example'}]}),{mode:0o600});
 const health=await probe.transitHealth(before,{
  ...f.deps,
  lookup:async()=>['182.255.60.52'],
  probeQuality:async ip=>ip==='182.255.60.51'
   ?{reachable:true,lossRate:0.25,medianMs:110,samples:4,succeeded:3}
   :{reachable:true,lossRate:0,medianMs:55,samples:4,succeeded:4}
 });
 assert.equal(health.recommendRefresh,true);
 assert.equal(health.currentLossPercent,25);
 assert.equal(health.candidateLossPercent,0);
 assert.equal(health.candidateMs,55);
 assert.equal(JSON.stringify(health).includes('transit-secret-value'),false);

 // Transit-only refresh requires DNS consent and updates ONLY the transit entry.
 await assert.rejects(refresh.plan({env},f.deps),/请先确认允许从物理网卡查询最新入口地址/);
 const rPlan=await refresh.plan({env,acknowledgeEndpointDNS:true},{...f.deps,lookup:async()=>['182.255.60.52'],probeQuality:async()=>({reachable:true,lossRate:0,medianMs:55,samples:3,succeeded:3})});
 assert.equal(rPlan.finalExitUnchanged,true);
 assert.equal(rPlan.addressChanged,true);
 assert.equal(rPlan.endpoint.address,'182.255.60.52');
 assert.equal(JSON.stringify(rPlan).includes('transit-secret-value'),false);

 refresh.apply(env,rPlan.id,f.deps);
 const after=cfg.load(env);
 assert.equal(require('../runtime/private-route.cjs').outer(after).server,'182.255.60.52');
 assert.deepEqual(engine.assertSource(after),beforeFinal,'final exit node must stay byte-for-byte identical');
 assert.equal(after.expectedNode,before.expectedNode);
 assert.equal(after.expectedCountry,before.expectedCountry);
 assert.equal(fs.readFileSync(path.join(cfg.envDir(env),'uuid'),'utf8'),identity);

 // Security downgrade refusal: transit source turning on skip-cert-verify is refused.
 fs.writeFileSync(f.transitFile,Y.stringify({proxies:[{name:f.transitNode.name,type:'anytls',server:'182.255.60.53',port:443,password:'p',sni:'a.example','skip-cert-verify':true}]}),{mode:0o600});
 await assert.rejects(refresh.plan({env,acknowledgeEndpointDNS:true},f.deps),/安全降级/);

 // Auto-follow policy persists cleanly in transit-policy.json without changing managed.json hash.
 const hashBeforePolicy=cfg.fingerprint(cfg.load(env));
 assert.equal(refresh.readPolicy(env).autoFollow,false);
 assert.equal(refresh.setPolicy({env,autoFollow:true}).autoFollow,true);
 assert.equal(refresh.readPolicy(env).autoFollow,true);
 assert.equal(cfg.fingerprint(cfg.load(env)),hashBeforePolicy);
});

test('an unreachable literal IPv4 is not offered for refresh and cannot produce a plan',async t=>{
 const {f,env}=await installedRoute(t);
 const addr='182.255.60.52',profile=path.join(cfg.envDir(env),'managed.json');
 const before=fs.readFileSync(profile),plans=path.join(cfg.envDir(env),'engine-plans');
 const beforePlans=fs.readdirSync(plans);
 fs.writeFileSync(f.transitFile,Y.stringify({proxies:[{...f.transitNode,server:addr}]}),{mode:0o600});
 const failed=async()=>({reachable:false,lossRate:1,medianMs:null,samples:3,succeeded:0});
 const health=await probe.transitHealth(cfg.load(env),{...f.deps,probeQuality:failed});
 assert.equal(health.candidateReachable,false);
 assert.equal(health.canRefresh,false);
 assert.match(health.reason,/同名入口也连不上/);
 const probes=[];
 await assert.rejects(refresh.plan({env},{...f.deps,probeQuality:async(...args)=>{probes.push(args);return failed();}}),/从 en0 连不上.*后台保护尚未停止/);
 assert.deepEqual(probes,[[addr,f.transitNode.port,'192.168.0.109']]);
 assert.deepEqual(fs.readFileSync(profile),before);
 assert.deepEqual(fs.readdirSync(plans),beforePlans);
 const ready=await refresh.plan({env},{...f.deps,probeQuality:async()=>({reachable:true,lossRate:0,medianMs:70})});
 assert.equal(ready.addressChanged,true);
});

test('changes during transit DNS cannot be replaced by a stale route preview',async t=>{
 const {f,env}=await installedRoute(t);
 const file=path.join(cfg.envDir(env),'managed.json'),plans=path.join(cfg.envDir(env),'engine-plans');
 const beforePlans=fs.readdirSync(plans);
 fs.writeFileSync(f.transitFile,Y.stringify({proxies:[{...f.transitNode,server:'updated.airport.example'}]}),{mode:0o600});
 const deps={...f.deps,lookup:async()=>['182.255.60.52'],probeQuality:async()=>{
  cfg.writeJSON(file,{...cfg.load(env),expectedCountry:'CA'});
  return {reachable:true,lossRate:0,medianMs:55};
 }};
 await assert.rejects(refresh.plan({env,acknowledgeEndpointDNS:true},deps),/生成中转刷新预览期间环境配置已改变/);
 assert.equal(cfg.load(env).expectedCountry,'CA');
 assert.deepEqual(fs.readdirSync(plans),beforePlans);
});

test('probeSource probes TCP nodes, skips UDP cleanly and never leaks secrets or raw IPs',async t=>{
 const f=setup(t);
 const listFile=path.join(f.dir,'list.yaml');
 fs.writeFileSync(listFile,Y.stringify({proxies:[
  f.transitNode,
  {name:'QUIC Node',type:'hysteria2',server:'182.255.60.99',port:443,password:'quic-secret',sni:'q.example'}
 ]}),{mode:0o600});
 const res=await probe.probeSource({source:listFile,interfaceName:'en0'},{
  ...f.deps,
  lookup:async()=>['182.255.60.77'],
  probeQuality:async()=>({reachable:true,lossRate:0,medianMs:48,samples:3,succeeded:3})
 });
 assert.equal(res.results.length,2);
 assert.deepEqual(res.results[0],{name:'JP Transit',status:'ok',reachable:true,medianMs:48,lossPercent:0});
 assert.equal(res.results[1].status,'udp-skip');
 const serialized=JSON.stringify(res);
 assert.equal(serialized.includes('transit-secret-value'),false);
 assert.equal(serialized.includes('quic-secret'),false);
 assert.equal(serialized.includes('182.255.60.77'),false);
});

test('subscriptions support per-subscription read-only autoRefreshHours and refreshDue',async t=>{
 const f=setup(t),env='sub_auto_'+process.pid;
 let now=10_000_000_000,downloads=0;
 const yaml1=Y.stringify({proxies:[f.finalNode]});
 const yaml2=Y.stringify({proxies:[{...f.finalNode,port:31562}]});
 const dl=async()=>{downloads++;return downloads===1?yaml1:yaml2;};
 const saved=await subs.save({env,name:'Airport',url:'https://sub.example.com/list',acknowledgeDirect:true},{download:dl,now:()=>now});
 assert.equal(saved.autoRefreshHours,0);
 const updatedPolicy=subs.setPolicy({env,id:saved.id,autoRefreshHours:6});
 assert.equal(updatedPolicy.autoRefreshHours,6);
 assert.throws(()=>subs.setPolicy({env,id:saved.id,autoRefreshHours:5}),/6、12、24/);
 // Not due yet at +3h
 const notDue=await subs.refreshDue(env,{download:dl,now:()=>now+3*3600*1000});
 assert.equal(notDue.checked,1);assert.equal(notDue.updated,0);assert.equal(downloads,1);
 // Due at +7h: updates cache only, never active connection
 const due=await subs.refreshDue(env,{download:dl,now:()=>now+7*3600*1000});
 assert.equal(due.checked,1);assert.equal(due.updated,1);assert.deepEqual(due.changedIds,[saved.id]);assert.equal(due.activeConnectionChanged,false);assert.equal(downloads,2);
});

test('pool outage refresh only downloads its already-enabled saved subscription',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const subs=require('../runtime/subscriptions.cjs'),cfg=require('../runtime/config.cjs');
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'cc-sub-outage-')));
 const old=process.env.CAC_HOME;process.env.CAC_HOME=home;
 t.after(()=>{if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(home,{recursive:true,force:true});});
 const yaml=version=>`proxies:\n  - {name: relay, type: http, server: 8.8.8.8, port: ${version}}\n`;
 const seed=async (host,autoRefreshHours)=>subs.save({env:'pool',name:host,url:'https://'+host+'/sub',autoRefreshHours,acknowledgeDirect:true},{download:async()=>yaml(443)});
 const enabled=await seed('enabled.example',6),disabled=await seed('disabled.example',0);
 await seed('unrelated.example',6);
 const attempted=[];
 const file=id=>path.join(cfg.envDir('pool'),'subscriptions',id,'nodes.yaml');
 const result=await subs.refreshTransitSources('pool',[file(enabled.id),file(disabled.id),file(enabled.id)],{
  download:async url=>{attempted.push(new URL(url).hostname);return yaml(8443);}
 });
 assert.deepEqual(attempted,['enabled.example']);
 assert.deepEqual(result,{attempted:1,changed:true});
});
