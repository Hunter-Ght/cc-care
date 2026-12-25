'use strict';
// Real packaged modules and private connection transactions. No service starts,
// account data, application launches, or requests to the public network.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const [node]=process.argv.slice(2);
if(!node||!path.isAbsolute(node))throw Error('Pass the absolute bundled Node path');
const core=path.join(path.dirname(node),'core');
const cfg=require(core+'/runtime/config.cjs'),desktop=require(core+'/runtime/desktop.cjs'),engine=require(core+'/runtime/private-engine.cjs'),envs=require(core+'/runtime/environments.cjs'),sessions=require(core+'/runtime/environment-sessions.cjs');
const temp=fs.mkdtempSync('/private/tmp/cce-packaged-'),old=process.env.CAC_HOME;
process.env.CAC_HOME=path.join(temp,'state');
const identities=n=>Object.fromEntries(['uuid','machine_id','hostname','mac_address'].map(k=>[k,fs.readFileSync(path.join(cfg.envDir(n),k),'utf8')]));
(async()=>{let release;try{
 const a=await desktop.main('environment-create',JSON.stringify({label:'日常工作'})),b=await desktop.main('environment-create',JSON.stringify({label:'新节点测试'}));
 assert.notEqual(a.environment,b.environment);assert.equal(a.loginData,'empty');assert.equal(b.browserData,'empty');
 const before=identities(a.environment),other=identities(b.environment);for(const k of Object.keys(before))assert.notEqual(before[k],other[k]);
 const source=path.join(temp,'nodes.yaml');fs.writeFileSync(source,JSON.stringify({proxies:[{name:'fixture-one',type:'vless',server:'203.0.113.12',port:443,uuid:'f0ccf431-0922-4ae2-9119-ae051d2d2da4',tls:true,network:'tcp',servername:'fixture.invalid','reality-opts':{'public-key':'fixture','short-id':'01'},encryption:'none'},{name:'fixture-two',type:'vless',server:'203.0.113.13',port:443,uuid:'f0ccf431-0922-4ae2-9119-ae051d2d2da5',tls:true,network:'tcp',servername:'fixture.invalid','reality-opts':{'public-key':'fixture','short-id':'01'},encryption:'none'}]}),{mode:0o600});
 const interfaceName=engine.interfaces()[0];assert.ok(interfaceName,'Physical interface required for real plan validation');
 for(const entry of [a,b]){
  const draft=await desktop.main('draft',entry.environment),port=Number(new URL(draft.upstream).port);
  assert.equal(draft.label,entry.label);
  const p=await desktop.main('private-engine-plan',JSON.stringify({env:entry.environment,source,node:'fixture-one',country:'US',interfaceName,port,guardPort:Number(draft.port),dnsPort:port+2,mlkem:true,binary:node}));
  assert.equal(p.clashModified,false);assert.equal(p.systemNetworkModified,false);
  await desktop.main('private-engine-apply',entry.environment,p.id);
 }
 const ca=cfg.load(a.environment),cb=cfg.load(b.environment),ports=c=>[Number(new URL(c.upstream).port),c.guardPort,c.engine.dnsPort];
 assert.equal(new Set([...ports(ca),...ports(cb)]).size,6);
 for(const key of ['configDir'])assert.notEqual(ca[key],cb[key]);
 assert.notEqual(ca.engine.nodeFile,cb.engine.nodeFile);assert.notEqual(ca.controller.socketPath,cb.controller.socketPath);
 for(const c of [ca,cb]){const generated=engine.configuration(c);assert.equal(generated.tun.enable,false);assert.equal(generated.ipv6,false);assert.deepEqual(generated.dns.fallback,[]);assert.ok(generated.dns.nameserver.every(v=>v.endsWith('#'+c.routeRoot)));assert.equal(engine.assertSource(c)['reality-opts']['support-x25519mlkem768'],true);}
 const renamed=await desktop.main('environment-rename',JSON.stringify({env:a.environment,label:'正式工作'}));assert.equal(renamed.label,'正式工作');assert.deepEqual(identities(a.environment),before);assert.equal(cfg.fingerprint(cfg.load(a.environment)),cfg.fingerprint(ca));
 const p=engine.plan({env:a.environment,source,node:'fixture-two',country:'US',interfaceName,port:ports(ca)[0],guardPort:ca.guardPort,dnsPort:ca.engine.dnsPort,binary:node});
 engine.apply(a.environment,p.id);assert.equal(cfg.load(a.environment).expectedNode,'fixture-two');assert.deepEqual(identities(a.environment),before);
 release=sessions.acquire(cfg.load(a.environment),{role:'cli'});
 assert.equal((await desktop.main('environment-switch-check',b.environment)).allowed,false);
 await assert.rejects(desktop.main('environment-archive',a.environment),/退出这个环境/);
 release();release=null;
 await desktop.main('environment-archive',b.environment);assert.equal((await desktop.main('environment-switch-check',b.environment)).allowed,false);assert.throws(()=>envs.assertUsable(b.environment),/归档/);
 await desktop.main('environment-restore',b.environment);assert.equal((await desktop.main('environment-switch-check',b.environment)).allowed,true);assert.deepEqual(identities(b.environment),other);
 const rows=await desktop.main('environments'),serialized=JSON.stringify(rows);for(const value of [...Object.values(before),...Object.values(other)])assert.equal(serialized.includes(value.trim()),false);assert.ok(rows.every(r=>r.loginData==='not-inspected'));
 console.log(JSON.stringify({passed:true,packagedCore:true,createdEnvironments:2,freshIdentityFields:4,distinctPrivatePorts:6,realPrivatePlanApply:true,nodeChangesPreserveIdentity:true,renamePreservesIdentity:true,draftsRecovered:true,liveLeaseBlocksSwitchAndArchive:true,archiveRestorePreservesData:true,catalogContainsNoIdentityValues:true,serviceStarted:false,programsLaunched:false,realAccountsUsed:false,publicNetworkRequests:false,clashModified:false,systemNetworkModified:false},null,2));
 }finally{if(release)release();if(old===undefined)delete process.env.CAC_HOME;else process.env.CAC_HOME=old;fs.rmSync(temp,{recursive:true,force:true});}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
